// Local capture endpoints for P3-T069: one HTTP receiver for generic Webhook
// and the four IM protocols, plus an SMTP capture server with an AUTH-failure
// mode. Everything binds to loopback on an ephemeral port and records the raw
// request so the acceptance script can independently recompute signatures.
import crypto from "node:crypto";
import http from "node:http";
import net from "node:net";
import { once } from "node:events";

import { waitFor } from "../../../../scripts/acceptance-harness.mjs";

/**
 * @param {ReturnType<typeof import("../../../../scripts/acceptance-harness.mjs").createResourceTracker>} tracker
 * @param {{port?: number}} [options]
 */
export async function startMockReceiver(tracker, options = {}) {
  /** @type {{path: string, method: string, headers: Record<string, string|string[]|undefined>, rawBody: string, body: any, query: Record<string,string>, at: string}[]} */
  const requests = [];
  /** @type {Map<string, number>} */
  const hits = new Map();
  const flakyFirstFailure = new Set(["/webhook-flaky"]);

  /** @param {http.IncomingMessage} request @param {http.ServerResponse} response @param {string} rawBody */
  const respond = (request, response, rawBody) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    const hit = (hits.get(path) ?? 0) + 1;
    hits.set(path, hit);
    let parsed = null;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      parsed = null;
    }
    requests.push({
      path,
      method: request.method ?? "",
      headers: request.headers,
      rawBody,
      body: parsed,
      query: Object.fromEntries(url.searchParams),
      at: new Date().toISOString(),
    });

    /** @param {number} status @param {string} body @param {string} [contentType] */
    const send = (status, body, contentType = "application/json") => {
      response.writeHead(status, { "Content-Type": contentType });
      response.end(body);
    };

    switch (path) {
      case "/webhook-flaky":
        if (flakyFirstFailure.has(path) && hit === 1) {
          flakyFirstFailure.delete(path);
          return send(500, JSON.stringify({ error: "synthetic first failure" }));
        }
        return send(200, JSON.stringify({ ok: true, hit }));
      case "/webhook-401":
        return send(401, JSON.stringify({ error: "unauthorized" }));
      case "/webhook-500":
        return send(500, JSON.stringify({ error: "persistent failure" }));
      case "/feishu":
        return send(200, JSON.stringify({ code: 0, msg: "ok" }));
      case "/feishu-bad":
        return send(200, JSON.stringify({ code: 99991661, msg: "signature rejected" }));
      case "/wecom":
        return send(200, JSON.stringify({ errcode: 0, errmsg: "ok" }));
      case "/wecom-bad":
        return send(200, JSON.stringify({ errcode: 93000, errmsg: "invalid webhook url" }));
      case "/dingtalk":
        return send(200, JSON.stringify({ errcode: 0, errmsg: "ok" }));
      case "/dingtalk-bad":
        return send(200, JSON.stringify({ errcode: 300001, errmsg: "sign not match" }));
      case "/slack":
        return send(200, "ok", "text/plain; charset=utf-8");
      default:
        // Every other path is a generic success endpoint used by the UI and
        // event subscriptions (/webhook-all, /webhook-ui, /webhook-expiry).
        return send(200, JSON.stringify({ ok: true, path, hit }));
    }
  };

  const server = http.createServer((request, response) => {
    let rawBody = "";
    request.on("data", (chunk) => {
      rawBody += String(chunk);
    });
    request.on("end", () => respond(request, response, rawBody));
  });
  server.listen(options.port ?? 0, "127.0.0.1");
  await once(server, "listening");
  tracker.trackServer(server);
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;

  return {
    server,
    port,
    base: `http://127.0.0.1:${port}`,
    requests,
    /** @param {string} path */
    requestsFor: (path) => requests.filter((entry) => entry.path === path),
    /** @param {string} path */
    countFor: (path) => hits.get(path) ?? 0,
    /**
     * @param {string} path
     * @param {(entry: any) => boolean} [predicate]
     * @param {number} [timeoutMs]
     */
    waitForRequest: (path, predicate, timeoutMs = 30000) =>
      waitFor(
        `mock request ${path}`,
        () => {
          const match = requests.find(
            (entry) => entry.path === path && (!predicate || predicate(entry)),
          );
          return match ?? null;
        },
        timeoutMs,
        100,
      ),
  };
}

/** @param {string} secret @param {number|string} timestamp @param {string} rawBody */
export function genericWebhookSignature(secret, timestamp, rawBody) {
  return (
    "sha256=" +
    crypto
      .createHmac("sha256", secret)
      .update(`${timestamp}.${rawBody}`)
      .digest("hex")
  );
}

/** Feishu custom-bot signature: base64(HMAC(key = timestamp+"\n"+secret, msg="")). */
export function feishuSignature(secret, timestamp) {
  return crypto
    .createHmac("sha256", `${timestamp}\n${secret}`)
    .update("")
    .digest("base64");
}

/** DingTalk custom-bot signature: base64(HMAC(secret, timestamp+"\n"+secret)). */
export function dingtalkSignature(secret, timestamp) {
  return crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}\n${secret}`)
    .digest("base64");
}

/**
 * AES-256-GCM decryption matching the server's `v1.<nonce>.<ciphertext>`
 * envelope. Throws on a wrong AAD, which the acceptance script asserts.
 * @param {string} keyHex
 * @param {string} envelope
 * @param {string} aad
 */
export function decryptNotificationSecret(keyHex, envelope, aad) {
  const key = Buffer.from(keyHex, "hex");
  const parts = envelope.split(".");
  if (parts.length !== 3 || parts[0] !== "v1")
    throw new Error(`unsupported secret envelope: ${parts[0]}`);
  const nonce = Buffer.from(parts[1], "base64url");
  const sealed = Buffer.from(parts[2], "base64url");
  const tag = sealed.subarray(sealed.length - 16);
  const ciphertext = sealed.subarray(0, sealed.length - 16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString("utf8");
}

/**
 * Minimal but protocol-correct SMTP capture server. `mode` may be switched to
 * "535" to reject AUTH with 535; the server also supports AUTH PLAIN without
 * TLS on loopback (net/smtp allows it for 127.0.0.1).
 * @param {ReturnType<typeof import("../../../../scripts/acceptance-harness.mjs").createResourceTracker>} tracker
 * @param {{mode?: "ok"|"535", port?: number}} [options]
 */
export async function startSmtpCapture(tracker, options = {}) {
  let mode = options.mode ?? "ok";
  /** @type {{from: string, recipients: string[], data: string, auth: string|null, at: string}[]} */
  const messages = [];
  /** @type {string[]} */
  const transactions = [];

  const server = net.createServer((socket) => {
    let buffer = "";
    let inData = false;
    let dataLines = [];
    let current = { from: "", recipients: [], data: "", auth: null, at: "" };
    const write = (line) => {
      socket.write(line + "\r\n");
    };
    write("220 localhost DocFabric P3T069 SMTP capture");

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      while (true) {
        const newline = buffer.indexOf("\r\n");
        if (newline < 0) break;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            current.data = dataLines.join("\r\n");
            messages.push({ ...current });
            transactions.push(`DATA-END ${current.recipients.length}`);
            current = { from: "", recipients: [], data: "", auth: null, at: "" };
            dataLines = [];
            write("250 2.0.0 Message accepted");
          } else {
            dataLines.push(line.startsWith("..") ? line.slice(1) : line);
          }
          continue;
        }
        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO") || upper.startsWith("HELO")) {
          write("250-localhost");
          write("250-SIZE 10485760");
          write("250-AUTH PLAIN");
          write("250 8BITMIME");
          continue;
        }
        if (upper.startsWith("AUTH ")) {
          const mechanism = line.slice(5, 10).toUpperCase();
          current.auth = mechanism;
          if (mode === "535") {
            write("535 5.7.8 Authentication credentials invalid");
          } else {
            write("235 2.7.0 Authentication successful");
          }
          continue;
        }
        if (upper.startsWith("MAIL FROM:")) {
          current.from = line.slice(10).trim();
          write("250 2.1.0 Sender accepted");
          continue;
        }
        if (upper.startsWith("RCPT TO:")) {
          current.recipients.push(line.slice(8).trim());
          write("250 2.1.5 Recipient accepted");
          continue;
        }
        if (upper === "DATA") {
          inData = true;
          dataLines = [];
          current.at = new Date().toISOString();
          write("354 End data with <CR><LF>.<CR><LF>");
          continue;
        }
        if (upper === "QUIT") {
          write("221 2.0.0 Bye");
          socket.end();
          continue;
        }
        if (upper === "RSET" || upper === "NOOP") {
          write("250 2.0.0 OK");
          continue;
        }
        write("250 2.0.0 OK");
      }
    });
    socket.on("error", () => {});
  });
  server.listen(options.port ?? 0, "127.0.0.1");
  await once(server, "listening");
  tracker.trackServer(server);
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;

  return {
    server,
    port,
    messages,
    transactions,
    /** @param {"ok"|"535"} next */
    setMode(next) {
      mode = next;
    },
    mode: () => mode,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolveClose) => server.close(() => resolveClose(undefined)));
    },
    /** @param {number} [timeoutMs] */
    waitForMessage: (timeoutMs = 30000) =>
      waitFor("smtp message", () => messages[0] ?? null, timeoutMs, 100),
  };
}

/** Decode an RFC 2047 Q-encoded header body (UTF-8) for assertions. */
export function decodeQEncoded(value) {
  return value.replace(/=\?utf-8\?q\?([^?]*)\?=/gi, (_, encoded) =>
    Buffer.from(
      String(encoded).replace(/_/g, " ").replace(/=([0-9A-F]{2})/g, (_m, hex) =>
        String.fromCharCode(parseInt(hex, 16)),
      ),
      "binary",
    ).toString("utf8"),
  );
}
