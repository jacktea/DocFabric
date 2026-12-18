// P8-T034 real isolated full-stack concurrency benchmark:
//   - PostgreSQL 17.2 + PgBouncer Transaction Pooling + RustFS + Meilisearch
//   - 2 Core Server replicas (transaction pool via PgBouncer, cache_describe)
//   - 2 projection Workers (transaction pool, S3-free) + 2 heavy Workers (direct session)
//   - controllable Embedding HTTP stub (POST /v1/embeddings) for AI chunk throttling
//   - staged 100 / 500 / 1,000 concurrent editors on distinct Documents with
//     realistic debounce commits, occasional title/audience changes, tree switches,
//     continuous background ACL mutations, and reader publication/search traffic.
//
// It records machine-readable latency percentiles, status/deadlock counts,
// PgBouncer + pg_stat_activity (Lock / MultiXact*) samples, outbox peak/drain,
// Meilisearch convergence, AI Embedding throttle ratio, and reader SLA.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from "node:worker_threads";

import { startObjectStorage } from "./object-storage.mjs";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const POSTGRES_IMAGE =
  "postgres@sha256:3267c505060a0052e5aa6e5175a7b41ab6b04da2f8c4540fc6e98a37210aa2d3";
const PGBOUNCER_IMAGE =
  "edoburu/pgbouncer@sha256:377dec3c0e4a66a1077ec043e16a26ed5702a6d954011a7983a1457c2e070b1d";
const MEILI_IMAGE =
  "getmeili/meilisearch@sha256:ff546679970126f8822e15d1b6a06bfbff1f2ce2e43f810cfb5258012f92de5c";

const dbName = "docfabric_p8t034_bench";
const superUser = "postgres";
const appUser = "docfabric_app";

/**
 * @param {string[]} argv
 * @returns {Record<string, string | boolean>}
 */
function parseArgs(argv) {
  /** @type {Record<string, string | boolean>} */
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    assert.ok(token.startsWith("--"), `unexpected argument: ${token}`);
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      out[key] = true;
    } else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

/** @param {Record<string, string | boolean>} args @param {string} key @param {number} fallback */
function numArg(args, key, fallback) {
  const raw = args[key];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  assert.ok(Number.isFinite(value), `--${key} must be numeric`);
  return value;
}

/** @param {Record<string, string | boolean>} args @param {string} key @param {string} fallback */
function strArg(args, key, fallback) {
  const raw = args[key];
  return typeof raw === "string" ? raw : fallback;
}

const cli = parseArgs(process.argv.slice(2));
const config = {
  rounds: numArg(cli, "rounds", 2),
  tiers: strArg(cli, "tiers", "100,500,1000")
    .split(",")
    .map((v) => Number(v.trim()))
    .filter((v) => Number.isFinite(v) && v > 0),
  saves: numArg(cli, "saves", 3),
  debounceMs: numArg(cli, "debounce-ms", 2800),
  chunkQuietMs: numArg(cli, "chunk-quiet-ms", 4000),
  embeddingLatencyMs: numArg(cli, "embedding-latency-ms", 2),
  publishDocs: numArg(cli, "publish-docs", 20),
  seed: numArg(cli, "seed", 20261218),
  aclIntervalMs: numArg(cli, "acl-interval-ms", 180),
  monitorIntervalMs: numArg(cli, "monitor-interval-ms", 100),
  pgbMonitorIntervalMs: numArg(cli, "pgb-monitor-interval-ms", 250),
  readerLoops: numArg(cli, "reader-loops", 2),
  readerIntervalMs: numArg(cli, "reader-interval-ms", 40),
  baselineMs: numArg(cli, "baseline-ms", 2500),
  serverReplicas: numArg(cli, "server-replicas", 2),
  projectionReplicas: numArg(cli, "projection-replicas", 2),
  heavyReplicas: numArg(cli, "heavy-replicas", 2),
  output: path.resolve(
    repoRoot,
    strArg(cli, "output", "docs/issues/evidence/P8-T034-report.json"),
  ),
  thresholds: {
    putP95Ms: numArg(cli, "put-p95-ms", 1000),
    putP99Ms: numArg(cli, "put-p99-ms", 2000),
    readerP95Ms: numArg(cli, "reader-p95-ms", 500),
    readerP99Ms: numArg(cli, "reader-p99-ms", 1000),
    outboxDrainTimeoutMs: numArg(cli, "outbox-drain-timeout-ms", 60000),
    convergenceTimeoutMs: numArg(cli, "convergence-timeout-ms", 60000),
    chunkDrainTimeoutMs: numArg(cli, "chunk-drain-timeout-ms", 120000),
  },
};
assert.ok(config.tiers.length > 0, "at least one tier is required");
assert.ok(config.rounds >= 1, "rounds must be >= 1");
assert.ok(config.saves >= 2, "at least two saves per editor are required");
const maxTier = Math.max(...config.tiers);
const docCount = Math.max(maxTier, config.publishDocs);

const isMainEntry = isMainThread;
const tempDir = isMainEntry
  ? fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p8-t034-"))
  : "";
const serverBin = path.join(tempDir, "docfabric-server");
const workerBin = path.join(tempDir, "docfabric-worker");

/** @type {Record<string, any>} */
const report = {
  script: "scripts/p8-t034-scale-bench.mjs",
  generatedAt: new Date().toISOString(),
  config,
  thresholds: config.thresholds,
  cwd: repoRoot,
  git: isMainEntry ? gitSummary() : { branch: "", head: "", dirty: false },
  rounds: [],
  summary: null,
};

/** @returns {{ branch: string, head: string, dirty: boolean }} */
function gitSummary() {
  const branch = spawnSync("git", ["branch", "--show-current"], {
    cwd: repoRoot,
    encoding: "utf8",
  }).stdout.trim();
  const head = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
  }).stdout.trim();
  const dirty =
    spawnSync("git", ["status", "--porcelain"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).stdout.trim().length > 0;
  return { branch, head, dirty };
}

function writeReport() {
  fs.mkdirSync(path.dirname(config.output), { recursive: true });
  fs.writeFileSync(config.output, JSON.stringify(report, null, 2) + "\n");
}

/**
 * @typedef {{
 *   name: string,
 *   child: import("node:child_process").ChildProcess,
 *   getOutput: () => string,
 *   waitForExit: (timeoutMs?: number) => Promise<{ code: number | null, signal: NodeJS.Signals | null, output: string }>,
 * }} ManagedProcess
 */

/**
 * @typedef {{
 *   status: number,
 *   headers: import("node:http").IncomingHttpHeaders,
 *   body: any,
 *   text: string,
 *   etag: string | null,
 *   durationMs: number,
 *   error?: string,
 * }} HttpResponse
 */

/**
 * @typedef {{
 *   pgContainer: string,
 *   pgbouncerContainer: string,
 *   dbName: string,
 *   superUser: string,
 *   superPassword: string,
 *   appUser: string,
 *   appPassword: string,
 * }} DbContext
 */

/**
 * @param {string} bin
 * @param {string[]} args
 * @param {Omit<import("node:child_process").SpawnSyncOptionsWithStringEncoding, "encoding">} [options]
 * @returns {string}
 */
function command(bin, args, options = {}) {
  const result = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(
    result.status,
    0,
    `${bin} ${args.join(" ")} failed (status=${result.status}): ${result.stderr || result.stdout || String(result.error)}`,
  );
  return (result.stdout || "").trim();
}

/** @param {...string} args @returns {string} */
function docker(...args) {
  return command("docker", args);
}

/** @param {...string} args @returns {boolean} */
function dockerOk(...args) {
  return spawnSync("docker", args, { encoding: "utf8" }).status === 0;
}

/**
 * @param {string} container
 * @param {string} containerPort
 * @returns {number}
 */
function publishedPort(container, containerPort) {
  const mapping = docker("port", container, containerPort);
  const lastLine = mapping.split("\n").pop() || "";
  const match = lastLine.match(/:(\d+)$/);
  assert.ok(
    match,
    `unexpected docker port mapping for ${container}:${containerPort}: ${mapping}`,
  );
  return Number(match[1]);
}

/** @returns {Promise<number>} */
async function allocatePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      assert.ok(addr && typeof addr === "object");
      const port = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

/**
 * @template T
 * @param {string} label
 * @param {() => Promise<T | null | undefined>} fn
 * @param {number} [timeoutMs]
 * @param {number} [intervalMs]
 * @returns {Promise<T>}
 */
async function waitFor(label, fn, timeoutMs = 45000, intervalMs = 200) {
  const deadline = Date.now() + timeoutMs;
  /** @type {unknown} */
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value !== null && value !== undefined) {
        return value;
      }
      lastError = undefined;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  const suffix =
    lastError instanceof Error
      ? `: ${lastError.message}`
      : lastError
        ? `: ${String(lastError)}`
        : "";
  throw new Error(`timed out waiting for ${label}${suffix}`);
}

/** @param {string} value @returns {string} */
function sqlSafeId(value) {
  assert.match(value, /^[A-Za-z0-9_-]+$/, `unsafe SQL identifier: ${value}`);
  return value;
}

/** @param {DbContext} dbc @param {string} sqlText @returns {string} */
function pgQuery(dbc, sqlText) {
  const args = [
    "exec",
    "-i",
    "-e",
    `PGPASSWORD=${dbc.superPassword}`,
    dbc.pgContainer,
    "psql",
    "-X",
    "-t",
    "-A",
    "-v",
    "ON_ERROR_STOP=1",
    "-U",
    dbc.superUser,
    "-d",
    dbc.dbName,
    "-c",
    sqlText,
  ];
  return command("docker", args);
}

/**
 * @param {DbContext} dbc
 * @param {string} adminSQL
 * @returns {Array<Record<string, string>>}
 */
function pgbouncerAdminRows(dbc, adminSQL) {
  const out = command("docker", [
    "exec",
    "-i",
    "-e",
    `PGPASSWORD=${dbc.appPassword}`,
    dbc.pgContainer,
    "psql",
    "-X",
    "-A",
    "-F",
    "|",
    "-h",
    dbc.pgbouncerContainer,
    "-p",
    "6432",
    "-U",
    dbc.appUser,
    "-d",
    "pgbouncer",
    "-c",
    adminSQL,
  ]);
  const lines = out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.includes("|"));
  if (lines.length < 2) return [];
  const headers = lines[0].split("|");
  return lines.slice(1).map((line) => {
    const cols = line.split("|");
    /** @type {Record<string, string>} */
    const row = {};
    for (let i = 0; i < headers.length; i++) {
      row[headers[i]] = cols[i] ?? "";
    }
    return row;
  });
}

/**
 * @param {string} name
 * @param {string} bin
 * @param {string[]} args
 * @param {Record<string, string | undefined>} env
 * @returns {ManagedProcess}
 */
function startProcess(name, bin, args, env) {
  /** @type {NodeJS.ProcessEnv} */
  const cleanEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
  };
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) cleanEnv[k] = v;
  }
  const child = spawn(bin, args, {
    env: cleanEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  /** @type {string[]} */
  const chunks = [];
  const append = (/** @type {Buffer | string} */ chunk) => {
    chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  /** @type {Promise<{ code: number | null, signal: NodeJS.Signals | null, output: string }>} */
  const exitPromise = new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      resolve({ code, signal, output: chunks.join("") });
    });
  });
  /** @type {ManagedProcess} */
  const handle = {
    name,
    child,
    getOutput: () => chunks.join(""),
    waitForExit: async (timeoutMs = 15000) => {
      const winner = await Promise.race([
        exitPromise.then((res) => ({
          kind: /** @type {const} */ ("exited"),
          res,
        })),
        sleep(timeoutMs).then(() => ({
          kind: /** @type {const} */ ("timeout"),
        })),
      ]);
      if (winner.kind === "timeout") {
        child.kill("SIGKILL");
        const killed = await exitPromise;
        throw new Error(
          `${name} did not exit within ${timeoutMs}ms; killed (${killed.output.slice(-800)})`,
        );
      }
      return winner.res;
    },
  };
  return handle;
}

/**
 * @param {string} name
 * @param {string} bin
 * @param {string[]} args
 * @param {Record<string, string | undefined>} env
 * @returns {{ status: number | null, stdout: string, stderr: string }}
 */
function runOneShot(name, bin, args, env) {
  /** @type {NodeJS.ProcessEnv} */
  const cleanEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
  };
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) cleanEnv[k] = v;
  }
  const res = spawnSync(bin, args, { env: cleanEnv, encoding: "utf8" });
  assert.equal(
    res.error,
    undefined,
    `${name} spawn error: ${String(res.error)}`,
  );
  return {
    status: res.status,
    stdout: (res.stdout || "").trim(),
    stderr: (res.stderr || "").trim(),
  };
}

class HttpClient {
  constructor() {
    /** @type {Map<string, import("node:http").Agent>} */
    this.agents = new Map();
    this.inFlight = 0;
    this.maxInFlight = 0;
    this.requests = 0;
  }

  resetCounters() {
    this.inFlight = 0;
    this.maxInFlight = 0;
  }

  /** @param {string} baseUrl */
  agentFor(baseUrl) {
    const origin = new URL(baseUrl).origin;
    let agent = this.agents.get(origin);
    if (!agent) {
      agent = new http.Agent({
        keepAlive: true,
        maxSockets: 4096,
        maxFreeSockets: 1024,
        timeout: 60000,
      });
      this.agents.set(origin, agent);
    }
    return agent;
  }

  /**
   * @param {string} baseUrl
   * @param {string} method
   * @param {string} apiPath
   * @param {{ token?: string, body?: unknown, headers?: Record<string, string>, timeoutMs?: number }} [opts]
   * @returns {Promise<HttpResponse>}
   */
  request(baseUrl, method, apiPath, opts = {}) {
    const started = process.hrtime.bigint();
    this.requests++;
    this.inFlight++;
    if (this.inFlight > this.maxInFlight) this.maxInFlight = this.inFlight;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (/** @type {HttpResponse} */ res) => {
        if (settled) return;
        settled = true;
        this.inFlight--;
        res.durationMs = Number(process.hrtime.bigint() - started) / 1e6;
        resolve(res);
      };
      try {
        const url = new URL(`/api/v1${apiPath}`, baseUrl);
        /** @type {import("node:http").OutgoingHttpHeaders} */
        const headers = { accept: "application/json" };
        if (opts.token) headers.authorization = `Bearer ${opts.token}`;
        if (opts.headers) {
          for (const [k, v] of Object.entries(opts.headers)) {
            headers[k.toLowerCase()] = v;
          }
        }
        if (
          (method === "POST" || method === "PUT" || method === "PATCH") &&
          !headers["idempotency-key"]
        ) {
          headers["idempotency-key"] = randomBytes(8).toString("hex");
        }
        /** @type {string | undefined} */
        let payload;
        if (opts.body !== undefined) {
          headers["content-type"] = "application/json";
          payload = JSON.stringify(opts.body);
          headers["content-length"] = Buffer.byteLength(payload);
        }
        const req = http.request(
          url,
          {
            method,
            headers,
            agent: this.agentFor(baseUrl),
            timeout: opts.timeoutMs ?? 60000,
          },
          (res) => {
            /** @type {Buffer[]} */
            const chunks = [];
            res.on("data", (chunk) => chunks.push(chunk));
            res.on("end", () => {
              const text = Buffer.concat(chunks).toString("utf8");
              /** @type {any} */
              let body = null;
              if (text.length > 0) {
                try {
                  body = JSON.parse(text);
                } catch {
                  body = text;
                }
              }
              finish({
                status: res.statusCode ?? 0,
                headers: res.headers,
                body,
                text,
                etag:
                  typeof res.headers.etag === "string"
                    ? res.headers.etag
                    : null,
                durationMs: 0,
              });
            });
            res.on("error", (err) => {
              finish({
                status: 0,
                headers: {},
                body: null,
                text: "",
                etag: null,
                durationMs: 0,
                error: err.message,
              });
            });
          },
        );
        req.on("timeout", () => {
          req.destroy(
            new Error(`request timeout after ${opts.timeoutMs ?? 60000}ms`),
          );
        });
        req.on("error", (err) => {
          finish({
            status: 0,
            headers: {},
            body: null,
            text: "",
            etag: null,
            durationMs: 0,
            error: err.message,
          });
        });
        if (payload !== undefined) req.write(payload);
        req.end();
      } catch (err) {
        finish({
          status: 0,
          headers: {},
          body: null,
          text: "",
          etag: null,
          durationMs: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  /** @param {string} baseUrl @param {string} apiPath @param {string | undefined} token */
  get(baseUrl, apiPath, token) {
    return this.request(baseUrl, "GET", apiPath, { token });
  }

  close() {
    for (const agent of this.agents.values()) agent.destroy();
    this.agents.clear();
  }
}

/**
 * @param {any} opts
 */
function createReaderWorker(opts) {
  const worker = new Worker(new URL(import.meta.url), { workerData: opts });
  let resolveReady = (/** @type {boolean} */ _v) => {};
  let rejectReady = (/** @type {Error} */ _err) => {};
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  let resolveResult = (/** @type {any} */ _v) => {};
  let rejectResult = (/** @type {Error} */ _err) => {};
  const result = new Promise((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  result.catch(() => {});
  worker.on("message", (/** @type {any} */ msg) => {
    if (msg?.type === "ready") resolveReady(true);
    else if (msg?.type === "result") resolveResult(msg.local);
    else if (msg?.type === "error") {
      const err = new Error(String(msg.error));
      rejectReady(err);
      rejectResult(err);
    }
  });
  worker.on("error", (/** @type {Error} */ err) => {
    rejectReady(err);
    rejectResult(err);
  });
  worker.on("exit", (code) => {
    if (code !== 0) {
      const err = new Error(`reader worker exited with code ${code}`);
      rejectReady(err);
      rejectResult(err);
    }
  });
  return {
    ready,
    stop: async () => {
      worker.postMessage({ type: "stop" });
      const local = await result;
      await worker.terminate();
      return local;
    },
  };
}

async function runReaderWorker() {
  const opts = workerData;
  const client = new HttpClient();
  const local = {
    requests: 0,
    non200: 0,
    networkErrors: 0,
    publication: /** @type {number[]} */ ([]),
    search: /** @type {number[]} */ ([]),
    statuses: /** @type {Record<string, number>} */ ({}),
    mismatchCount: 0,
    stalePublicationCount: 0,
  };
  const stopSignal = { stopped: false };
  parentPort?.on("message", (/** @type {any} */ msg) => {
    if (msg?.type === "stop") stopSignal.stopped = true;
  });
  parentPort?.postMessage({ type: "ready" });
  let counter = 0;
  const loops = Array.from(
    { length: Number(opts.readerLoops || 1) },
    async (_, loopId) => {
      while (!stopSignal.stopped) {
        const idx = counter++;
        const url = opts.urls[(idx + loopId) % opts.urls.length];
        const kind = idx % 2 === 0 ? "publication" : "search";
        const apiPath =
          kind === "publication"
            ? `/public/sites/${opts.siteId}/publication`
            : `/public/sites/${opts.siteId}/search?q=${encodeURIComponent(opts.publicToken)}&limit=5`;
        const res = await client.request(url, "GET", apiPath);
        local.requests++;
        const statusKey = String(res.status);
        local.statuses[statusKey] = (local.statuses[statusKey] ?? 0) + 1;
        if (res.status === 200) {
          if (kind === "publication") {
            local.publication.push(res.durationMs);
            if (
              String(res.body?.publicationId) !== opts.publicationId ||
              String(res.body?.buildId) !== opts.buildId
            ) {
              local.stalePublicationCount++;
            }
          } else {
            local.search.push(res.durationMs);
            const items = Array.isArray(res.body?.items) ? res.body.items : [];
            if (
              !items.some(
                (/** @type {any} */ item) =>
                  item.kind === "document" &&
                  item.documentId === opts.publicDocId,
              )
            ) {
              local.mismatchCount++;
            }
          }
        } else if (res.status === 0) {
          local.networkErrors++;
        } else {
          local.non200++;
        }
        await sleep(Number(opts.readerIntervalMs || 40));
      }
    },
  );
  await Promise.all(loops);
  parentPort?.postMessage({ type: "result", local });
  client.close();
  parentPort?.removeAllListeners();
}

/**
 * @param {HttpClient} client
 * @param {string} baseUrl
 * @param {string} method
 * @param {string} apiPath
 * @param {{ token?: string, body?: unknown, headers?: Record<string, string>, expectedStatus?: number | number[] }} [opts]
 * @returns {Promise<HttpResponse>}
 */
async function okJson(client, baseUrl, method, apiPath, opts = {}) {
  const res = await client.request(baseUrl, method, apiPath, opts);
  const allowed =
    opts.expectedStatus === undefined
      ? null
      : Array.isArray(opts.expectedStatus)
        ? opts.expectedStatus
        : [opts.expectedStatus];
  if (allowed) {
    assert.ok(
      allowed.includes(res.status),
      `${method} ${baseUrl}${apiPath} status=${res.status}, want ${allowed.join("/")}: ${res.text.slice(0, 800)}`,
    );
  } else {
    assert.ok(
      res.status >= 200 && res.status < 300,
      `${method} ${baseUrl}${apiPath} failed with ${res.status}: ${res.text.slice(0, 800)}`,
    );
  }
  return res;
}

/**
 * @param {string} text
 * @returns {Record<string, unknown>}
 */
function kdoc(text) {
  return {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: `h-${createHash("sha256").update(text).digest("hex").slice(0, 10)}`,
        attrs: { level: 2 },
        content: [{ type: "text", text: `Heading ${text}` }],
      },
      {
        type: "paragraph",
        id: `p-${createHash("sha256").update(text).digest("hex").slice(10, 20)}`,
        content: [{ type: "text", text: `Body ${text}` }],
      },
    ],
  };
}

/** @param {number} seed */
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @param {number[]} samples
 * @param {number} [digits]
 */
function summarize(samples, digits = 2) {
  if (!samples.length) {
    return {
      count: 0,
      min: null,
      p50: null,
      p95: null,
      p99: null,
      max: null,
      mean: null,
    };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const pct = (/** @type {number} */ p) =>
    sorted[
      Math.min(
        sorted.length - 1,
        Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
      )
    ];
  const round = (/** @type {number} */ v) => Number(v.toFixed(digits));
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    min: round(sorted[0]),
    p50: round(pct(50)),
    p95: round(pct(95)),
    p99: round(pct(99)),
    max: round(sorted[sorted.length - 1]),
    mean: round(sum / sorted.length),
  };
}

/**
 * @template T
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<void>} fn
 */
async function mapLimit(items, limit, fn) {
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      for (;;) {
        const idx = next++;
        if (idx >= items.length) return;
        await fn(items[idx], idx);
      }
    },
  );
  await Promise.all(workers);
}

/**
 * @param {string} baseUrl
 * @returns {Promise<boolean>}
 */
async function waitForServerReady(baseUrl) {
  try {
    const h = await fetch(`${baseUrl}/healthz`);
    const r = await fetch(`${baseUrl}/readyz`);
    return h.status === 200 && r.status === 200;
  } catch {
    return false;
  }
}

/**
 * @param {string} output
 * @param {string} label
 */
function assertNoProtocolErrors(output, label) {
  const lower = output.toLowerCase();
  for (const forbidden of [
    "prepared statement",
    "unsupported startup parameter",
    "incomplete core change context",
    "level=error",
    '"level":"error"',
    "sqlstate 40p01",
    "deadlock detected",
  ]) {
    assert.ok(
      !lower.includes(forbidden),
      `${label} logs contained unexpected ${JSON.stringify(forbidden)}:\n${output.slice(-3000)}`,
    );
  }
}

/**
 * @param {number} port
 * @param {number} latencyMs
 */
async function startEmbeddingStub(port, latencyMs) {
  const metrics = {
    requests: 0,
    inputs: 0,
    errors: 0,
    inFlight: 0,
    maxInFlight: 0,
    byModel: /** @type {Record<string, number>} */ ({}),
  };
  /** @param {string} text @param {number} dims @returns {number[]} */
  const vector = (text, dims) => {
    const out = new Array(dims).fill(0);
    const digest = createHash("sha256").update(text).digest();
    let norm = 0;
    for (let i = 0; i < Math.min(16, dims); i++) {
      out[i] = ((digest[i] % 200) - 100) / 100;
      norm += out[i] * out[i];
    }
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < Math.min(16, dims); i++) {
      out[i] = Number((out[i] / norm).toFixed(6));
    }
    return out;
  };
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST" || !req.url?.startsWith("/v1/embeddings")) {
      res.writeHead(404).end();
      return;
    }
    /** @type {Buffer[]} */
    const raw = [];
    for await (const chunk of req) raw.push(chunk);
    /** @type {any} */
    let body = {};
    try {
      body = JSON.parse(Buffer.concat(raw).toString("utf8") || "{}");
    } catch {
      metrics.errors++;
      res.writeHead(400).end();
      return;
    }
    const model = String(body.model ?? "p8t034-embed-384");
    const dims = Number(body.dimensions || 384);
    /** @type {string[]} */
    const inputs = Array.isArray(body.input)
      ? body.input.map((/** @type {any} */ v) => String(v))
      : [String(body.input ?? "")];
    metrics.requests++;
    metrics.inputs += inputs.length;
    metrics.byModel[model] = (metrics.byModel[model] ?? 0) + 1;
    metrics.inFlight++;
    if (metrics.inFlight > metrics.maxInFlight) {
      metrics.maxInFlight = metrics.inFlight;
    }
    if (latencyMs > 0) await sleep(latencyMs);
    const data = inputs.map((text, index) => ({
      object: "embedding",
      index,
      embedding: vector(text, dims),
    }));
    metrics.inFlight--;
    const tokens = inputs.reduce(
      (acc, text) => acc + Math.max(4, Math.ceil(text.length / 4)),
      0,
    );
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        object: "list",
        model,
        data,
        usage: { prompt_tokens: tokens, total_tokens: tokens },
      }),
    );
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(true));
  });
  return {
    url: `http://127.0.0.1:${port}/v1`,
    metrics,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve(true));
        server.closeAllConnections?.();
      }),
  };
}

/**
 * @param {DbContext} dbc
 * @param {string} safeProjectId
 * @param {string} appUser
 * @param {{ monitorIntervalMs: number, pgbMonitorIntervalMs: number }} cfg
 */
function startMonitor(dbc, safeProjectId, appUser, cfg) {
  const state = {
    phase: "load",
    stopped: false,
    samples: /** @type {any[]} */ ([]),
    pgbSamples: /** @type {any[]} */ ([]),
  };
  const sql = `
SELECT
  (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND usename='${appUser}' AND state='active' AND wait_event_type='Lock')::text || '|' ||
  (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND usename='${appUser}' AND (COALESCE(wait_event,'') ILIKE '%multi%' OR COALESCE(wait_event_type,'') ILIKE '%multi%'))::text || '|' ||
  (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND usename='${appUser}' AND state='active' AND wait_event='transactionid')::text || '|' ||
  (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND usename='${appUser}' AND state='active')::text || '|' ||
  (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND usename='${appUser}' AND COALESCE(application_name,'') NOT LIKE 'docfabric-worker-heavy%')::text || '|' ||
  (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND usename='${appUser}' AND state='active' AND wait_event_type IN ('Lock','LWLock'))::text || '|' ||
  (SELECT COALESCE(string_agg(wait_event_type || ':' || wait_event, ',' ORDER BY wait_event_type, wait_event), '') FROM pg_stat_activity WHERE datname=current_database() AND usename='${appUser}' AND wait_event IS NOT NULL AND wait_event_type NOT IN ('Client','Activity')) || '|' ||
  (SELECT COALESCE(string_agg(locktype || ':' || mode, ',' ORDER BY locktype, mode), '') FROM pg_locks WHERE NOT granted) || '|' ||
  (SELECT count(*)::int FROM outbox_events WHERE project_id='${safeProjectId}' AND processed_at IS NULL)::text || '|' ||
  (SELECT count(*)::int FROM outbox_events WHERE project_id='${safeProjectId}' AND processed_at IS NULL AND attempts >= 5)::text || '|' ||
  (SELECT count(*)::int FROM admin_chunk_projection_queue WHERE project_id='${safeProjectId}')::text || '|' ||
  (SELECT deadlocks FROM pg_stat_database WHERE datname=current_database())::text || '|' ||
  (SELECT count(*)::int FROM ai_chunk_projection_inbox WHERE project_id='${safeProjectId}' AND processed_at IS NULL)::text
`;
  /** @param {string} hist */
  const parseHist = (hist) => {
    /** @type {Record<string, number>} */
    const out = {};
    for (const part of hist.split(",").filter(Boolean)) {
      out[part] = (out[part] ?? 0) + 1;
    }
    return out;
  };
  const dbLoop = (async () => {
    while (!state.stopped) {
      const started = Date.now();
      try {
        const raw = pgQuery(dbc, sql).trim();
        const cols = raw.split("|");
        if (cols.length >= 13) {
          state.samples.push({
            at: new Date().toISOString(),
            phase: state.phase,
            lockWaiters: Number(cols[0]),
            multiXactWaiters: Number(cols[1]),
            transactionIdWaiters: Number(cols[2]),
            activeSessions: Number(cols[3]),
            pgbouncerBackendConns: Number(cols[4]),
            lockAndLwLockWaiters: Number(cols[5]),
            waitEvents: parseHist(cols[6]),
            waitingLockModes: parseHist(cols[7]),
            outboxPending: Number(cols[8]),
            outboxDead: Number(cols[9]),
            chunkQueue: Number(cols[10]),
            deadlocks: Number(cols[11]),
            readerChunkInboxPending: Number(cols[12]),
          });
        }
      } catch (err) {
        state.samples.push({
          at: new Date().toISOString(),
          phase: state.phase,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      const elapsed = Date.now() - started;
      await sleep(Math.max(10, cfg.monitorIntervalMs - elapsed));
    }
  })();
  const pgbLoop = (async () => {
    while (!state.stopped) {
      const started = Date.now();
      try {
        const rows = pgbouncerAdminRows(dbc, "SHOW POOLS;");
        const row = rows.find(
          (r) => r.database === dbc.dbName && r.user === dbc.appUser,
        );
        if (row) {
          state.pgbSamples.push({
            at: new Date().toISOString(),
            phase: state.phase,
            clActive: Number(row.cl_active || "0"),
            clWaiting: Number(row.cl_waiting || "0"),
            svActive: Number(row.sv_active || "0"),
            svIdle: Number(row.sv_idle || "0"),
            maxWaitUs: Number(row.maxwait_us || "0"),
            poolMode: row.pool_mode,
          });
        }
      } catch (err) {
        state.pgbSamples.push({
          at: new Date().toISOString(),
          phase: state.phase,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      const elapsed = Date.now() - started;
      await sleep(Math.max(10, cfg.pgbMonitorIntervalMs - elapsed));
    }
  })();
  return {
    state,
    stop: async () => {
      state.stopped = true;
      await Promise.all([dbLoop, pgbLoop]);
    },
  };
}

/**
 * @param {any[]} samples
 * @param {string} phase
 */
function summarizeMonitorSamples(samples, phase) {
  const selected = samples.filter((s) => s.phase === phase && !s.error);
  const all = samples.filter((s) => !s.error);
  const max = (/** @type {string} */ key) =>
    selected.reduce((m, s) => Math.max(m, Number(s[key] || 0)), 0);
  const lockSamples = samples.filter(
    (s) =>
      !s.error &&
      (Number(s.lockWaiters || 0) > 0 ||
        Number(s.multiXactWaiters || 0) > 0 ||
        Number(s.transactionIdWaiters || 0) > 0),
  );
  /** @type {Record<string, number>} */
  const waitEventCounts = {};
  /** @type {Record<string, number>} */
  const lockModeCounts = {};
  for (const sample of selected) {
    for (const [k, v] of Object.entries(sample.waitEvents || {})) {
      waitEventCounts[k] = (waitEventCounts[k] ?? 0) + Number(v);
    }
    for (const [k, v] of Object.entries(sample.waitingLockModes || {})) {
      lockModeCounts[k] = (lockModeCounts[k] ?? 0) + Number(v);
    }
  }
  return {
    phase,
    sampleCount: selected.length,
    lockWaitSampleCount: selected.filter((s) => Number(s.lockWaiters || 0) > 0)
      .length,
    multiXactWaitSampleCount: selected.filter(
      (s) => Number(s.multiXactWaiters || 0) > 0,
    ).length,
    transactionIdWaitSampleCount: selected.filter(
      (s) => Number(s.transactionIdWaiters || 0) > 0,
    ).length,
    maxLockWaiters: max("lockWaiters"),
    maxMultiXactWaiters: max("multiXactWaiters"),
    maxTransactionIdWaiters: max("transactionIdWaiters"),
    maxActiveSessions: max("activeSessions"),
    maxPgbouncerBackendConns: max("pgbouncerBackendConns"),
    maxOutboxPending: all.reduce(
      (m, s) => Math.max(m, Number(s.outboxPending || 0)),
      0,
    ),
    maxOutboxDead: all.reduce(
      (m, s) => Math.max(m, Number(s.outboxDead || 0)),
      0,
    ),
    maxChunkQueue: all.reduce(
      (m, s) => Math.max(m, Number(s.chunkQueue || 0)),
      0,
    ),
    maxReaderChunkInboxPending: all.reduce(
      (m, s) => Math.max(m, Number(s.readerChunkInboxPending || 0)),
      0,
    ),
    maxDeadlocks: all.reduce(
      (m, s) => Math.max(m, Number(s.deadlocks || 0)),
      0,
    ),
    waitEventCounts,
    lockModeCounts,
    lockSampleDetails: lockSamples.slice(0, 40).map((s) => ({
      at: s.at,
      phase: s.phase,
      lockWaiters: s.lockWaiters,
      multiXactWaiters: s.multiXactWaiters,
      transactionIdWaiters: s.transactionIdWaiters,
      waitEvents: s.waitEvents,
      waitingLockModes: s.waitingLockModes,
      outboxPending: s.outboxPending,
    })),
  };
}

/**
 * @param {any[]} pgbSamples
 * @param {string} phase
 */
function summarizePgbouncer(pgbSamples, phase) {
  const selected = pgbSamples.filter((s) => s.phase === phase && !s.error);
  return {
    phase,
    sampleCount: selected.length,
    maxClActive: selected.reduce(
      (m, s) => Math.max(m, Number(s.clActive || 0)),
      0,
    ),
    maxClWaiting: selected.reduce(
      (m, s) => Math.max(m, Number(s.clWaiting || 0)),
      0,
    ),
    maxSvActive: selected.reduce(
      (m, s) => Math.max(m, Number(s.svActive || 0)),
      0,
    ),
    maxSvIdle: selected.reduce((m, s) => Math.max(m, Number(s.svIdle || 0)), 0),
    maxWaitUs: selected.reduce(
      (m, s) => Math.max(m, Number(s.maxWaitUs || 0)),
      0,
    ),
    clWaitingSamples: selected.filter((s) => Number(s.clWaiting || 0) > 0)
      .length,
  };
}

/** @param {DbContext} dbc @param {string} safeProjectId */
function outboxCounts(dbc, safeProjectId) {
  const raw = pgQuery(
    dbc,
    `SELECT count(*) FILTER (WHERE processed_at IS NULL)::int || '|' ||
            count(*) FILTER (WHERE processed_at IS NULL AND attempts >= 5)::int || '|' ||
            count(*) FILTER (WHERE processed_at IS NULL AND last_error IS NOT NULL)::int
     FROM outbox_events WHERE project_id='${safeProjectId}';`,
  );
  const [pending, dead, errored] = raw.split("|").map(Number);
  return { pending, dead, errored };
}

/**
 * @param {DbContext} dbc
 */
function deadlockCount(dbc) {
  return Number(
    pgQuery(
      dbc,
      `SELECT deadlocks FROM pg_stat_database WHERE datname=current_database();`,
    ),
  );
}

/**
 * @param {{
 *   dbc: DbContext,
 *   safeProjectId: string,
 *   loadEndAt: number,
 *   timeoutMs: number,
 * }} opts
 */
async function waitOutboxDrain(opts) {
  const started = Date.now();
  let last = { pending: -1, dead: 0, errored: 0 };
  while (Date.now() - started < opts.timeoutMs) {
    last = outboxCounts(opts.dbc, opts.safeProjectId);
    if (last.dead > 0) {
      throw new Error(
        `outbox dead-lettered ${last.dead} events during drain (pending=${last.pending})`,
      );
    }
    if (last.pending === 0 && last.errored === 0) {
      return {
        drained: true,
        drainMs: Date.now() - opts.loadEndAt,
        deadLetters: 0,
        pending: 0,
      };
    }
    await sleep(50);
  }
  throw new Error(
    `outbox did not drain within ${opts.timeoutMs}ms (pending=${last.pending}, dead=${last.dead}, errored=${last.errored})`,
  );
}

/**
 * @param {{
 *   client: HttpClient,
 *   urls: string[],
 *   token: string,
 *   projectId: string,
 *   docIds: string[],
 *   finalTokens: string[],
 *   expectedTitles: string[],
 *   expectedAudiences: string[],
 *   loadEndAt: number,
 *   timeoutMs: number,
 * }} opts
 */
async function waitSearchConvergence(opts) {
  const pending = new Map();
  for (let i = 0; i < opts.docIds.length; i++) {
    pending.set(i, {
      docId: opts.docIds[i],
      token: opts.finalTokens[i],
      title: opts.expectedTitles[i],
      audience: opts.expectedAudiences[i],
    });
  }
  let attempts = 0;
  let queries = 0;
  /** @type {any[]} */
  let lastMismatch = [];
  while (Date.now() - opts.loadEndAt < opts.timeoutMs) {
    attempts++;
    const batch = [...pending.values()];
    /** @type {any[]} */
    const failures = [];
    await mapLimit(batch, 24, async (item, idx) => {
      const url = opts.urls[(idx + attempts) % opts.urls.length];
      queries++;
      const res = await opts.client.get(
        url,
        `/projects/${opts.projectId}/search?q=${encodeURIComponent(item.token)}&limit=5`,
        opts.token,
      );
      if (res.status !== 200) {
        failures.push({
          docId: item.docId,
          reason: `status ${res.status}`,
          error: res.error,
        });
        return;
      }
      const items = Array.isArray(res.body?.items) ? res.body.items : [];
      const hit = items.find(
        (/** @type {any} */ entry) =>
          entry.kind === "document" && entry.documentId === item.docId,
      );
      if (!hit) {
        failures.push({
          docId: item.docId,
          reason: "latest token not searchable",
        });
        return;
      }
      if (hit.title !== item.title) {
        failures.push({
          docId: item.docId,
          reason: `title mismatch: got ${hit.title}, want ${item.title}`,
        });
        return;
      }
      if (hit.audience !== item.audience) {
        failures.push({
          docId: item.docId,
          reason: `audience mismatch: got ${hit.audience}, want ${item.audience}`,
        });
        return;
      }
      for (const [key, value] of pending.entries()) {
        if (value.docId === item.docId) {
          pending.delete(key);
          break;
        }
      }
    });
    if (pending.size === 0) {
      return {
        converged: opts.docIds.length,
        attempts,
        queries,
        convergenceMs: Date.now() - opts.loadEndAt,
      };
    }
    lastMismatch = failures.slice(0, 10);
    await sleep(200);
  }
  throw new Error(
    `search convergence did not finish within ${opts.timeoutMs}ms: remaining ${pending.size}, sample=${JSON.stringify(lastMismatch)}`,
  );
}

/** @param {DbContext} dbc @param {string} safeProjectId */
function chunkQueueCounts(dbc, safeProjectId) {
  const raw = pgQuery(
    dbc,
    `SELECT count(*)::int || '|' ||
            COALESCE(sum(attempts),0)::int || '|' ||
            count(*) FILTER (WHERE last_error IS NOT NULL)::int
     FROM admin_chunk_projection_queue WHERE project_id='${safeProjectId}';`,
  );
  const [rows, attempts, errored] = raw.split("|").map(Number);
  const inboxPending = Number(
    pgQuery(
      dbc,
      `SELECT count(*)::int FROM ai_chunk_projection_inbox WHERE project_id='${safeProjectId}' AND processed_at IS NULL;`,
    ),
  );
  return { rows, attempts, errored, inboxPending };
}

/**
 * @param {{
 *   dbc: DbContext,
 *   safeProjectId: string,
 *   loadEndAt: number,
 *   timeoutMs: number,
 * }} opts
 */
async function waitChunkQueueDrain(opts) {
  const started = Date.now();
  let last = { rows: -1, attempts: 0, errored: 0, inboxPending: 0 };
  while (Date.now() - started < opts.timeoutMs) {
    last = chunkQueueCounts(opts.dbc, opts.safeProjectId);
    if (last.errored > 0) {
      const sampleError = pgQuery(
        opts.dbc,
        `SELECT COALESCE(MAX(last_error), '') FROM admin_chunk_projection_queue WHERE project_id='${opts.safeProjectId}';`,
      );
      throw new Error(
        `admin_chunk_projection_queue recorded ${last.errored} failed rows (rows=${last.rows}): ${sampleError}`,
      );
    }
    if (last.rows === 0) {
      return {
        drained: true,
        chunkDrainMs: Date.now() - opts.loadEndAt,
        remainingQueueRows: 0,
        readerChunkInboxPending: last.inboxPending,
      };
    }
    await sleep(100);
  }
  throw new Error(
    `admin_chunk_projection_queue did not drain within ${opts.timeoutMs}ms (rows=${last.rows}, attempts=${last.attempts}, errored=${last.errored})`,
  );
}

/**
 * @param {number} round
 * @param {{
 *   serverBin: string,
 *   workerBin: string,
 *   config: typeof config,
 * }} opts
 */
async function runRound(round, opts) {
  const cfg = opts.config;
  const runTag = `${round}-${process.pid}-${randomBytes(3).toString("hex")}`;
  const networkName = `docfabric-p8-t034-net-${runTag}`;
  const pgContainer = `docfabric-p8-t034-pg-${runTag}`;
  const pgbouncerContainer = `docfabric-p8-t034-pgb-${runTag}`;
  const storageContainer = `docfabric-p8-t034-s3-${runTag}`;
  const meiliContainer = `docfabric-p8-t034-meili-${runTag}`;
  const superPassword = "super_" + randomBytes(12).toString("hex");
  const appPassword = "app_" + randomBytes(12).toString("hex");
  const meiliKey = "meili_" + randomBytes(12).toString("hex");
  const rendererSecret = randomBytes(24).toString("hex");
  const embeddingPort = await allocatePort();
  const embeddingStub = await startEmbeddingStub(
    embeddingPort,
    cfg.embeddingLatencyMs,
  );

  /** @type {(() => Promise<void> | void)[]} */
  const cleanups = [async () => embeddingStub.close()];
  /** @type {ManagedProcess[]} */
  const processes = [];
  const client = new HttpClient();
  const startedAt = Date.now();
  /** @type {any} */
  const roundReport = {
    round,
    startedAt: new Date().toISOString(),
    durationMs: 0,
    environment: {
      postgresImage: POSTGRES_IMAGE,
      pgbouncerImage: PGBOUNCER_IMAGE,
      meiliImage: MEILI_IMAGE,
      network: networkName,
      containers: {
        postgres: pgContainer,
        pgbouncer: pgbouncerContainer,
        storage: storageContainer,
        meilisearch: meiliContainer,
      },
      topology: {
        serverReplicas: cfg.serverReplicas,
        projectionWorkers: cfg.projectionReplicas,
        heavyWorkers: cfg.heavyReplicas,
        pgbouncerPoolMode: "transaction",
        pgbouncerDefaultPoolSize: 40,
        pgbouncerMaxPreparedStatements: 0,
        embeddingStub: embeddingStub.url,
      },
    },
    dataset: {},
    baselineReader: null,
    tiers: [],
    assertions: [],
    passed: false,
  };

  try {
    console.log(
      `[round ${round}] 1. Starting isolated PostgreSQL/PgBouncer/RustFS/Meilisearch/Embedding stub...`,
    );
    docker("network", "create", networkName);
    cleanups.push(async () => {
      if (dockerOk("network", "inspect", networkName)) {
        dockerOk("network", "rm", networkName);
      }
    });
    docker(
      "run",
      "-d",
      "--name",
      pgContainer,
      "--network",
      networkName,
      "-p",
      "127.0.0.1::5432",
      "-e",
      `POSTGRES_USER=${superUser}`,
      "-e",
      `POSTGRES_PASSWORD=${superPassword}`,
      "-e",
      `POSTGRES_DB=${dbName}`,
      "-e",
      "POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=scram-sha-256",
      POSTGRES_IMAGE,
      "postgres",
      "-c",
      "max_connections=200",
      "-c",
      "shared_buffers=256MB",
      "-c",
      "max_wal_size=2GB",
    );
    cleanups.push(async () => {
      dockerOk("rm", "-f", "-v", pgContainer);
    });
    await waitFor("PostgreSQL ready", async () =>
      dockerOk(
        "exec",
        pgContainer,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        superUser,
        "-d",
        dbName,
      )
        ? true
        : null,
    );
    const pgPort = String(publishedPort(pgContainer, "5432/tcp"));
    const migrateEnv = {
      PGHOST: "127.0.0.1",
      PGPORT: pgPort,
      PGUSER: superUser,
      PGPASSWORD: superPassword,
      PGDATABASE: dbName,
      POSTGRES_APP_USER: appUser,
      POSTGRES_APP_PASSWORD: appPassword,
    };
    const migOut = runOneShot(
      "migrate",
      opts.serverBin,
      ["migrate", "--ensure-app-role"],
      migrateEnv,
    );
    assert.equal(migOut.status, 0, `migrate failed: ${migOut.stderr}`);
    /** @type {DbContext} */
    const dbc = {
      pgContainer,
      pgbouncerContainer,
      dbName,
      superUser,
      superPassword,
      appUser,
      appPassword,
    };
    pgQuery(
      dbc,
      `ALTER ROLE ${appUser} SET statement_timeout = '30s';
       ALTER ROLE ${appUser} SET lock_timeout = '10s';
       ALTER ROLE ${appUser} SET idle_in_transaction_session_timeout = '30s';`,
    );
    const migrationCount = Number(
      pgQuery(dbc, "SELECT count(*)::int FROM schema_migrations;"),
    );
    const tableCount = Number(
      pgQuery(
        dbc,
        "SELECT count(*)::int FROM pg_tables WHERE schemaname='public';",
      ),
    );
    const triggerCount = Number(
      pgQuery(
        dbc,
        "SELECT count(*)::int FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal;",
      ),
    );
    assert.equal(migrationCount, 13, "forward migrations must be 0001..0013");
    assert.equal(tableCount, 149, "baseline table count must be 149");
    assert.equal(triggerCount, 42, "z_core_change trigger count must be 42");
    console.log(
      `[round ${round}]    schema verified: migrations=${migrationCount} tables=${tableCount} triggers=${triggerCount}`,
    );

    docker(
      "run",
      "-d",
      "--name",
      pgbouncerContainer,
      "--network",
      networkName,
      "-p",
      "127.0.0.1::6432",
      "-e",
      `DB_HOST=${pgContainer}`,
      "-e",
      "DB_PORT=5432",
      "-e",
      `DB_USER=${appUser}`,
      "-e",
      `DB_PASSWORD=${appPassword}`,
      "-e",
      `DB_NAME=${dbName}`,
      "-e",
      "LISTEN_ADDR=0.0.0.0",
      "-e",
      "LISTEN_PORT=6432",
      "-e",
      "AUTH_TYPE=scram-sha-256",
      "-e",
      "POOL_MODE=transaction",
      "-e",
      "MAX_PREPARED_STATEMENTS=0",
      "-e",
      "DEFAULT_POOL_SIZE=40",
      "-e",
      "MIN_POOL_SIZE=5",
      "-e",
      "RESERVE_POOL_SIZE=10",
      "-e",
      "MAX_CLIENT_CONN=500",
      "-e",
      "SERVER_ROUND_ROBIN=1",
      "-e",
      "QUERY_TIMEOUT=30",
      "-e",
      "IDLE_TRANSACTION_TIMEOUT=30",
      "-e",
      "IGNORE_STARTUP_PARAMETERS=extra_float_digits",
      "-e",
      "LOG_POOLER_ERRORS=1",
      "-e",
      `ADMIN_USERS=${appUser}`,
      "-e",
      `STATS_USERS=${appUser}`,
      PGBOUNCER_IMAGE,
    );
    cleanups.push(async () => {
      dockerOk("rm", "-f", "-v", pgbouncerContainer);
    });
    await waitFor("PgBouncer ready", async () =>
      dockerOk(
        "exec",
        pgbouncerContainer,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-p",
        "6432",
        "-U",
        appUser,
        "-d",
        dbName,
      )
        ? true
        : null,
    );
    const pgbouncerPort = String(publishedPort(pgbouncerContainer, "6432/tcp"));
    const pgbConfigRows = pgbouncerAdminRows(dbc, "SHOW CONFIG;");
    const pgbConfigValue = (/** @type {string} */ key) =>
      pgbConfigRows.find((row) => row.key === key)?.value ?? "";
    assert.equal(pgbConfigValue("pool_mode"), "transaction");
    assert.equal(pgbConfigValue("max_prepared_statements"), "0");
    assert.equal(pgbConfigValue("default_pool_size"), "40");

    const objectStorage = await startObjectStorage(storageContainer);
    cleanups.push(async () => {
      dockerOk("rm", "-f", "-v", storageContainer);
    });
    docker(
      "run",
      "-d",
      "--name",
      meiliContainer,
      "--network",
      networkName,
      "-p",
      "127.0.0.1::7700",
      "-e",
      "MEILI_ENV=development",
      "-e",
      "MEILI_NO_ANALYTICS=true",
      "-e",
      `MEILI_MASTER_KEY=${meiliKey}`,
      MEILI_IMAGE,
    );
    cleanups.push(async () => {
      dockerOk("rm", "-f", "-v", meiliContainer);
    });
    const meiliPort = publishedPort(meiliContainer, "7700/tcp");
    const meiliUrl = `http://127.0.0.1:${meiliPort}`;
    await waitFor("Meilisearch ready", async () => {
      try {
        const res = await fetch(`${meiliUrl}/health`);
        return res.ok ? true : null;
      } catch {
        return null;
      }
    });

    const oidcSecret = runOneShot(
      "gen-secret",
      opts.serverBin,
      ["gen-secret"],
      {},
    ).stdout;
    assert.ok(oidcSecret.length > 0, "gen-secret must emit a key");
    const s3Env = {
      ...objectStorage.env,
      DOCFABRIC_S3_BUCKET: `docfabric-p8t034-r${round}`,
    };

    console.log(
      `[round ${round}] 2. Launching ${cfg.serverReplicas} Core + ${cfg.projectionReplicas} projection + ${cfg.heavyReplicas} heavy Workers...`,
    );
    /** @type {string[]} */
    const serverUrls = [];
    for (let i = 0; i < cfg.serverReplicas; i++) {
      const port = await allocatePort();
      const baseUrl = `http://127.0.0.1:${port}`;
      serverUrls.push(baseUrl);
      const proc = startProcess(`server-${i + 1}`, opts.serverBin, [], {
        PGUSER: appUser,
        PGPASSWORD: appPassword,
        PGDATABASE: dbName,
        PGHOST: "127.0.0.1",
        PGPORT: pgbouncerPort,
        PGAPPNAME: `docfabric-server-${i + 1}`,
        DOCFABRIC_SERVER_ADDR: `127.0.0.1:${port}`,
        DOCFABRIC_DB_POOL_MODE: "transaction",
        DOCFABRIC_DB_QUERY_EXEC_MODE: "cache_describe",
        DOCFABRIC_DB_MAX_CONNS: "20",
        DOCFABRIC_DB_MIN_CONNS: "2",
        DOCFABRIC_DB_MAX_CONN_LIFETIME_JITTER: "30s",
        ...s3Env,
        DOCFABRIC_MEILISEARCH_URL: meiliUrl,
        DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
        DOCFABRIC_OIDC_SECRET_KEY: oidcSecret,
        DOCFABRIC_SESSION_COOKIE_SECURE: "false",
        DOCFABRIC_RENDERER_PUBLIC_URL: "http://127.0.0.1:4321",
        DOCFABRIC_RENDERER_SECRET: rendererSecret,
        DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
        DOCFABRIC_EXPORT_RETENTION: "24h",
        DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
        DOCFABRIC_AI_ALLOW_PRIVATE: "true",
      });
      processes.push(proc);
    }
    const durationString = (/** @type {number} */ ms) => `${ms}ms`;
    for (let i = 0; i < cfg.projectionReplicas; i++) {
      const proc = startProcess(
        `worker-projection-${i + 1}`,
        opts.workerBin,
        [],
        {
          DOCFABRIC_WORKER_ROLES: "projection",
          DOCFABRIC_DB_POOL_MODE: "transaction",
          DOCFABRIC_DB_QUERY_EXEC_MODE: "cache_describe",
          DOCFABRIC_DB_MAX_CONNS: "10",
          DOCFABRIC_DB_MIN_CONNS: "1",
          DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
          DOCFABRIC_WORKER_CONCURRENCY: "4",
          DOCFABRIC_WORKER_OUTBOX_BATCH_SIZE: "200",
          DOCFABRIC_WORKER_SEARCH_COALESCE_WINDOW: "200ms",
          DOCFABRIC_WORKER_CHUNK_QUIET_WINDOW: durationString(cfg.chunkQuietMs),
          DOCFABRIC_WORKER_CHUNK_MAX_DELAY: durationString(
            Math.max(30000, cfg.chunkQuietMs * 5),
          ),
          PGHOST: "127.0.0.1",
          PGPORT: pgbouncerPort,
          PGUSER: appUser,
          PGPASSWORD: appPassword,
          PGDATABASE: dbName,
          PGAPPNAME: `docfabric-worker-projection-${i + 1}`,
          DOCFABRIC_MEILISEARCH_URL: meiliUrl,
          DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
        },
      );
      processes.push(proc);
    }
    for (let i = 0; i < cfg.heavyReplicas; i++) {
      const proc = startProcess(`worker-heavy-${i + 1}`, opts.workerBin, [], {
        DOCFABRIC_WORKER_ROLES: "heavy",
        DOCFABRIC_DB_POOL_MODE: "session",
        DOCFABRIC_DB_MAX_CONNS: "12",
        DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
        DOCFABRIC_WORKER_CONCURRENCY: "2",
        DOCFABRIC_WORKER_AI_CONCURRENCY: "2",
        DOCFABRIC_WORKER_CHUNK_QUIET_WINDOW: durationString(cfg.chunkQuietMs),
        DOCFABRIC_WORKER_CHUNK_MAX_DELAY: durationString(
          Math.max(30000, cfg.chunkQuietMs * 5),
        ),
        DOCFABRIC_WORKER_CHUNK_BATCH_SIZE: "32",
        PGHOST: "127.0.0.1",
        PGPORT: pgPort,
        PGUSER: appUser,
        PGPASSWORD: appPassword,
        PGDATABASE: dbName,
        PGAPPNAME: `docfabric-worker-heavy-${i + 1}`,
        ...s3Env,
        DOCFABRIC_MEILISEARCH_URL: meiliUrl,
        DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
        DOCFABRIC_OIDC_SECRET_KEY: oidcSecret,
        DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
        DOCFABRIC_AI_ALLOW_PRIVATE: "true",
      });
      processes.push(proc);
    }
    await Promise.all(serverUrls.map((url) => waitForServerReady(url)));
    await waitFor(
      "worker startup logs",
      async () => {
        return processes
          .filter((p) => p.name.startsWith("worker-"))
          .every((p) => p.getOutput().includes("worker started"))
          ? true
          : null;
      },
      30000,
    );
    for (const proc of processes) {
      assert.ok(
        !proc.getOutput().includes("level=ERROR"),
        `${proc.name} failed at startup: ${proc.getOutput().slice(-1200)}`,
      );
    }

    console.log(
      `[round ${round}] 3. Bootstrapping Organization, editors, project, space, ${docCount} documents...`,
    );
    const bootRaw = runOneShot(
      "bootstrap-admin",
      opts.serverBin,
      [
        "bootstrap-admin",
        "--user-id",
        "u_p8t034_admin",
        "--organization-id",
        "org_p8t034",
        "--display-name",
        "P8T034 Admin",
        "--organization-name",
        "P8T034 Scale Org",
      ],
      {
        PGHOST: "127.0.0.1",
        PGPORT: pgbouncerPort,
        PGUSER: appUser,
        PGPASSWORD: appPassword,
        PGDATABASE: dbName,
      },
    );
    assert.equal(
      bootRaw.status,
      0,
      `bootstrap-admin failed: ${bootRaw.stderr}`,
    );
    const bootJson = JSON.parse(bootRaw.stdout);
    const orgId = String(bootJson.organizationId);
    const adminUserId = String(bootJson.principalId);
    const adminToken = String(bootJson.bearerToken);
    const primaryUrl = serverUrls[0];
    const pickUrl = (/** @type {number} */ idx) =>
      serverUrls[idx % serverUrls.length];

    /** @type {string[]} */
    const editorTokens = [];
    /** @type {string[]} */
    const editorUserIds = [];
    for (let i = 0; i < 4; i++) {
      const member = await okJson(
        client,
        pickUrl(i),
        "POST",
        `/organizations/${orgId}/members`,
        {
          token: adminToken,
          expectedStatus: 201,
          body: {
            email: `p8t034-editor-${i}@example.invalid`,
            displayName: `P8T034 Editor ${i}`,
            initialPassword: `P8T034EditorPass${i}!`,
            role: "viewer",
          },
        },
      );
      const userId = String(member.body.userId);
      editorUserIds.push(userId);
      const tokenRes = await okJson(
        client,
        pickUrl(i + 1),
        "POST",
        `/organizations/${orgId}/api-tokens`,
        {
          token: adminToken,
          expectedStatus: 201,
          body: { name: `p8t034-editor-${i}`, userId, expiresInDays: 7 },
        },
      );
      editorTokens.push(String(tokenRes.body.token));
    }
    const aclMember = await okJson(
      client,
      primaryUrl,
      "POST",
      `/organizations/${orgId}/members`,
      {
        token: adminToken,
        expectedStatus: 201,
        body: {
          email: "p8t034-acl-viewer@example.invalid",
          displayName: "P8T034 ACL Viewer",
          initialPassword: "P8T034AclPass!",
          role: "viewer",
        },
      },
    );
    const aclUserId = String(aclMember.body.userId);

    const projectRes = await okJson(client, primaryUrl, "POST", "/projects", {
      token: adminToken,
      expectedStatus: 201,
      body: {
        organizationId: orgId,
        name: "P8T034 Scale Project",
        defaultLocale: "en",
      },
    });
    const projectId = String(projectRes.body.projectId);
    const safeProjectId = sqlSafeId(projectId);
    const setProjectRole = async (
      /** @type {number} */ attempt,
      /** @type {string} */ userId,
      /** @type {string} */ role,
    ) => {
      const perms = await okJson(
        client,
        pickUrl(attempt),
        "GET",
        `/projects/${projectId}/permissions`,
        { token: adminToken },
      );
      assert.ok(perms.etag, "missing permissions ETag");
      return okJson(
        client,
        pickUrl(attempt + 1),
        "PUT",
        `/projects/${projectId}/permissions`,
        {
          token: adminToken,
          headers: { "if-match": perms.etag },
          body: { userId, role },
        },
      );
    };
    for (let i = 0; i < editorUserIds.length; i++) {
      await setProjectRole(i, editorUserIds[i], "editor");
    }
    await setProjectRole(editorUserIds.length, aclUserId, "viewer");

    const publishCount = Math.min(cfg.publishDocs, docCount);
    const publicSpaceRes = await okJson(
      client,
      primaryUrl,
      "POST",
      `/projects/${projectId}/spaces`,
      {
        token: adminToken,
        expectedStatus: 201,
        body: { name: "P8T034 Public Space" },
      },
    );
    const publicSpaceId = String(publicSpaceRes.body.spaceId);
    const extraSpaceCount = Math.ceil(
      Math.max(0, docCount - publishCount) / 100,
    );
    /** @type {string[]} */
    const extraSpaceIds = [];
    for (let i = 0; i < extraSpaceCount; i++) {
      const spaceRes = await okJson(
        client,
        pickUrl(i),
        "POST",
        `/projects/${projectId}/spaces`,
        {
          token: adminToken,
          expectedStatus: 201,
          body: { name: `P8T034 Scale Space ${i + 1}` },
        },
      );
      extraSpaceIds.push(String(spaceRes.body.spaceId));
    }
    const spaceForDoc = (/** @type {number} */ idx) =>
      idx < publishCount
        ? publicSpaceId
        : extraSpaceIds[Math.floor((idx - publishCount) / 100)];

    const docIds = new Array(docCount);
    const setupStart = Date.now();
    await mapLimit(
      Array.from({ length: docCount }, (_, i) => i),
      32,
      async (idx) => {
        const token = `p8t034r${round}seed${idx}`;
        const title = `P8T034 R${round} Doc ${idx} Seed`;
        const res = await okJson(
          client,
          pickUrl(idx),
          "POST",
          `/spaces/${spaceForDoc(idx)}/documents`,
          {
            token: adminToken,
            expectedStatus: 201,
            body: {
              locale: "en",
              title,
              audience: "Public",
              body: kdoc(token),
            },
          },
        );
        docIds[idx] = String(res.body.documentId);
      },
    );
    console.log(
      `[round ${round}]    created ${docCount} documents in ${Date.now() - setupStart}ms across ${1 + extraSpaceIds.length} spaces`,
    );

    // Approve and publish the first N documents as an active public Site so
    // reader traffic has a stable immutable publication during the load.
    await mapLimit(
      Array.from({ length: publishCount }, (_, i) => i),
      4,
      async (idx) => {
        const docId = docIds[idx];
        const draft = await okJson(
          client,
          pickUrl(idx),
          "GET",
          `/documents/${docId}/draft?locale=en`,
          { token: adminToken },
        );
        const rev = await okJson(
          client,
          pickUrl(idx + 1),
          "POST",
          `/documents/${docId}/revisions?locale=en`,
          {
            token: adminToken,
            expectedStatus: 201,
            body: {
              expectedWorkingCopyVersion: draft.body.workingCopyVersion,
              expectedApprovedRevision: draft.body.approvedRevision,
            },
          },
        );
        const ed0 = await okJson(
          client,
          pickUrl(idx),
          "GET",
          `/documents/${docId}/editorial?locale=en`,
          { token: adminToken },
        );
        await okJson(
          client,
          pickUrl(idx + 1),
          "POST",
          `/documents/${docId}/editorial?locale=en`,
          {
            token: adminToken,
            headers: { "if-match": ed0.etag ?? "" },
            body: {
              action: "submit",
              revision: rev.body.revision,
              expectedApprovedRevision: ed0.body.approvedRevision,
            },
          },
        );
        const ed1 = await okJson(
          client,
          pickUrl(idx),
          "GET",
          `/documents/${docId}/editorial?locale=en`,
          { token: adminToken },
        );
        await okJson(
          client,
          pickUrl(idx + 1),
          "POST",
          `/documents/${docId}/editorial?locale=en`,
          {
            token: adminToken,
            headers: { "if-match": ed1.etag ?? "" },
            body: {
              action: "approve",
              revision: rev.body.revision,
              expectedApprovedRevision: ed1.body.approvedRevision,
              reason: "P8-T034 reader SLA baseline",
            },
          },
        );
      },
    );

    const siteRes = await okJson(
      client,
      primaryUrl,
      "POST",
      `/projects/${projectId}/sites`,
      {
        token: adminToken,
        expectedStatus: 201,
        body: {
          name: `P8T034 R${round} Site`,
          template: "help-center",
          ownerUserId: adminUserId,
        },
      },
    );
    const siteId = String(siteRes.body.siteId);
    const siteRead = await okJson(
      client,
      pickUrl(1),
      "GET",
      `/sites/${siteId}`,
      { token: adminToken },
    );
    const siteDraft = {
      ...siteRead.body.draft,
      accessMode: "public",
      enabledLocales: ["en"],
      missingLocalePolicy: "hide",
    };
    await okJson(client, primaryUrl, "PUT", `/sites/${siteId}/draft`, {
      token: adminToken,
      headers: { "if-match": siteRead.etag ?? "" },
      body: siteDraft,
    });
    const siteSources = await okJson(
      client,
      pickUrl(1),
      "GET",
      `/sites/${siteId}/sources`,
      { token: adminToken },
    );
    await okJson(client, primaryUrl, "PUT", `/sites/${siteId}/sources`, {
      token: adminToken,
      headers: { "if-match": siteSources.etag ?? "" },
      body: {
        sources: [
          {
            kind: "space",
            label: "P8T034 Public Space",
            spaceId: publicSpaceId,
            rootNodeId: null,
          },
        ],
      },
    });
    const snapshot = await okJson(
      client,
      primaryUrl,
      "POST",
      `/sites/${siteId}/publications`,
      {
        token: adminToken,
        expectedStatus: [200, 201],
        body: {},
      },
    );
    const publicationId = String(snapshot.body.publicationId);
    const buildQueued = await okJson(
      client,
      pickUrl(1),
      "POST",
      `/sites/${siteId}/publications/${publicationId}/builds`,
      {
        token: adminToken,
        expectedStatus: [200, 201],
        body: { retryOf: null },
      },
    );
    const buildId = String(buildQueued.body.buildId);
    await waitFor(
      `publication build ${buildId}`,
      async () => {
        const detail = await okJson(
          client,
          pickUrl(2),
          "GET",
          `/sites/${siteId}/builds/${buildId}`,
          { token: adminToken },
        );
        assert.notEqual(
          detail.body.state,
          "failed",
          `publication build failed: ${JSON.stringify(detail.body)}`,
        );
        return detail.body.state === "succeeded" ? detail.body : null;
      },
      60000,
      200,
    );
    const activationCmp = await okJson(
      client,
      primaryUrl,
      "GET",
      `/sites/${siteId}/builds/${buildId}/activation`,
      { token: adminToken },
    );
    await okJson(
      client,
      pickUrl(1),
      "POST",
      `/sites/${siteId}/builds/${buildId}/activation`,
      {
        token: adminToken,
        expectedStatus: [200, 201],
        body: {
          confirmed: true,
          comparisonToken: activationCmp.body.comparisonToken,
        },
      },
    );
    const publicToken = `p8t034r${round}seed0`;
    await waitFor(
      "reader search projection for public site",
      async () => {
        const res = await client.request(
          pickUrl(2),
          "GET",
          `/public/sites/${siteId}/search?q=${encodeURIComponent(publicToken)}&limit=5`,
        );
        if (res.status !== 200) return null;
        const items = Array.isArray(res.body?.items) ? res.body.items : [];
        return items.some(
          (/** @type {any} */ item) =>
            item.kind === "document" && item.documentId === docIds[0],
        )
          ? true
          : null;
      },
      45000,
      250,
    );
    const publicPubCheck = await okJson(
      client,
      pickUrl(2),
      "GET",
      `/public/sites/${siteId}/publication`,
    );
    assert.equal(
      String(publicPubCheck.body.publicationId),
      publicationId,
      "active publication mismatch",
    );
    assert.equal(
      String(publicPubCheck.body.buildId),
      buildId,
      "active build mismatch",
    );

    // Configure controllable Embedding endpoint and wait for all setup outbox
    // traffic to drain before cleaning the AI chunk queue baseline.
    await waitFor(
      "setup outbox drain",
      async () => {
        const counts = outboxCounts(dbc, safeProjectId);
        return counts.pending === 0 ? true : null;
      },
      60000,
      150,
    );
    const aiCurrent = await okJson(
      client,
      primaryUrl,
      "GET",
      `/organizations/${orgId}/ai/settings`,
      { token: adminToken },
    );
    assert.ok(aiCurrent.etag, "missing org AI settings ETag");
    await okJson(
      client,
      pickUrl(1),
      "PUT",
      `/organizations/${orgId}/ai/settings`,
      {
        token: adminToken,
        headers: { "if-match": aiCurrent.etag },
        body: {
          enabled: true,
          chat: null,
          vision: null,
          embedding: {
            providerType: "openai_compatible",
            baseUrl: embeddingStub.url,
            model: "p8t034-embed-384",
            dimensions: 384,
            apiKey: "sk-stub-" + randomBytes(6).toString("hex"),
          },
        },
      },
    );
    const chunkBaseline = chunkQueueCounts(dbc, safeProjectId);
    assert.equal(
      chunkBaseline.rows,
      0,
      `admin chunk queue not empty before load: ${JSON.stringify(chunkBaseline)}`,
    );

    roundReport.dataset = {
      documents: docCount,
      publishedDocuments: publishCount,
      spaces: 1 + extraSpaceIds.length,
      siteId,
      publicationId,
      buildId,
      publicSearchToken: publicToken,
      editors: editorTokens.length,
      editorActorPool: editorTokens.length,
      aclViewerUserId: aclUserId,
      debounceMs: cfg.debounceMs,
      savesPerEditor: cfg.saves,
      chunkQuietWindowMs: cfg.chunkQuietMs,
      embeddingDimensions: 384,
      setupDurationMs: Date.now() - startedAt,
    };

    const readerWorkerOpts = {
      urls: serverUrls,
      siteId,
      publicationId,
      buildId,
      publicToken,
      publicDocId: docIds[0],
      readerLoops: cfg.readerLoops,
      readerIntervalMs: cfg.readerIntervalMs,
    };
    const baselineReaders = createReaderWorker(readerWorkerOpts);
    await baselineReaders.ready;
    await sleep(cfg.baselineMs);
    const baselineLocal = await baselineReaders.stop();
    roundReport.baselineReader = {
      requests: baselineLocal.requests,
      non200: baselineLocal.non200,
      networkErrors: baselineLocal.networkErrors,
      mismatches: baselineLocal.mismatchCount,
      stalePublications: baselineLocal.stalePublicationCount,
      publicationLatency: summarize(baselineLocal.publication),
      searchLatency: summarize(baselineLocal.search),
      combinedLatency: summarize([
        ...baselineLocal.publication,
        ...baselineLocal.search,
      ]),
    };
    assert.equal(baselineLocal.non200, 0, "baseline reader non-200");
    assert.equal(
      baselineLocal.mismatchCount,
      0,
      "baseline reader search mismatch",
    );
    assert.equal(
      baselineLocal.stalePublicationCount,
      0,
      "baseline reader publication drift",
    );
    const baselineReaderP95 = Number(
      roundReport.baselineReader.combinedLatency.p95 ?? 0,
    );

    for (const tier of cfg.tiers) {
      const tierDocs = docIds.slice(0, tier);
      console.log(
        `[round ${round}] 4. Running tier ${tier} concurrent editors (${tier * cfg.saves} debounced PUTs)...`,
      );
      const tierStart = Date.now();
      const finalTokens = new Array(tier);
      const expectedTitles = new Array(tier);
      const expectedAudiences = new Array(tier);
      /** @type {number[]} */
      const putDurations = [];
      /** @type {number[]} */
      const getDurations = [];
      /** @type {Record<string, number>} */
      const putStatusCounts = {};
      /** @type {Record<string, number>} */
      const getStatusCounts = {};
      /** @type {any[]} */
      const editorErrors = [];
      const metadataChangeSaves = { count: 0 };
      const metadataHeaderChecks = { ok: 0, failed: 0 };
      let debounceMin = Number.POSITIVE_INFINITY;
      let debounceMax = 0;
      let debounceSum = 0;
      const aclStats = {
        getAttempts: 0,
        mutations: 0,
        errors: 0,
        getDurations: /** @type {number[]} */ ([]),
        putDurations: /** @type {number[]} */ ([]),
        statuses: /** @type {Record<string, number>} */ ({}),
      };
      /** @type {{ signal: { stopped: boolean }, local: any }} */
      const readerRun = {
        signal: { stopped: false },
        local: null,
      };
      const deadlocksBefore = deadlockCount(dbc);
      const pgbStatsBefore = pgbouncerAdminRows(dbc, "SHOW STATS;").find(
        (/** @type {Record<string, string>} */ r) => r.database === dbName,
      );
      const embedBefore = {
        requests: embeddingStub.metrics.requests,
        inputs: embeddingStub.metrics.inputs,
      };

      const monitor = startMonitor(dbc, safeProjectId, appUser, cfg);
      const tierReader = createReaderWorker(readerWorkerOpts);
      await tierReader.ready;

      const aclLoop = (async () => {
        let toggle = false;
        let step = 0;
        while (!readerRun.signal.stopped) {
          const getUrl = pickUrl(step++);
          const putUrl = pickUrl(step++);
          aclStats.getAttempts++;
          const getRes = await client.get(
            getUrl,
            `/projects/${projectId}/permissions`,
            adminToken,
          );
          aclStats.statuses[String(getRes.status)] =
            (aclStats.statuses[String(getRes.status)] ?? 0) + 1;
          if (getRes.status !== 200 || !getRes.etag) {
            aclStats.errors++;
          } else {
            aclStats.getDurations.push(getRes.durationMs);
            const role = toggle ? "viewer" : "editor";
            const putRes = await client.request(
              putUrl,
              "PUT",
              `/projects/${projectId}/permissions`,
              {
                token: adminToken,
                headers: { "if-match": getRes.etag },
                body: { userId: aclUserId, role },
              },
            );
            aclStats.statuses[String(putRes.status)] =
              (aclStats.statuses[String(putRes.status)] ?? 0) + 1;
            if (putRes.status !== 200) {
              aclStats.errors++;
            } else {
              aclStats.mutations++;
              aclStats.putDurations.push(putRes.durationMs);
              toggle = !toggle;
            }
          }
          await sleep(cfg.aclIntervalMs);
        }
      })();

      const runEditor = async (
        /** @type {string} */ docId,
        /** @type {number} */ idx,
      ) => {
        const token = editorTokens[idx % editorTokens.length];
        const rng = mulberry32(
          cfg.seed + round * 100003 + tier * 7919 + idx * 2654435761,
        );
        const jitter = 0.85 + 0.3 * rng();
        const debounceWait = Math.max(20, Math.round(cfg.debounceMs * jitter));
        debounceMin = Math.min(debounceMin, debounceWait);
        debounceMax = Math.max(debounceMax, debounceWait);
        debounceSum += debounceWait;
        let step = 0;
        const nextUrl = () => pickUrl(idx + step++);
        const neighborDocId = tierDocs[(idx + 1) % tierDocs.length];
        const recordStatus = (
          /** @type {number} */ status,
          /** @type {"get" | "put"} */ kind,
        ) => {
          const key = String(status);
          if (kind === "put") {
            putStatusCounts[key] = (putStatusCounts[key] ?? 0) + 1;
          } else {
            getStatusCounts[key] = (getStatusCounts[key] ?? 0) + 1;
          }
        };
        const initial = await client.get(
          nextUrl(),
          `/documents/${docId}/draft?locale=en`,
          token,
        );
        recordStatus(initial.status, "get");
        if (initial.status !== 200) {
          throw new Error(
            `initial GET draft ${docId} -> ${initial.status} ${initial.text.slice(0, 200)}`,
          );
        }
        getDurations.push(initial.durationMs);
        let etag = initial.etag;
        assert.ok(etag, `missing ETag on initial draft GET for ${docId}`);
        let current = initial.body;
        let approved = current.approvedRevision ?? null;
        let lastToken = "";
        for (let saveIdx = 0; saveIdx < cfg.saves; saveIdx++) {
          await sleep(debounceWait);
          if (saveIdx === 1) {
            // Tree switch: leave for a neighbour draft and return to the
            // assigned Document before continuing to edit.
            const neighbor = await client.get(
              nextUrl(),
              `/documents/${neighborDocId}/draft?locale=en`,
              token,
            );
            recordStatus(neighbor.status, "get");
            if (neighbor.status !== 200) {
              throw new Error(
                `switch neighbor GET ${neighborDocId} -> ${neighbor.status}`,
              );
            }
            getDurations.push(neighbor.durationMs);
            const own = await client.get(
              nextUrl(),
              `/documents/${docId}/draft?locale=en`,
              token,
            );
            recordStatus(own.status, "get");
            if (own.status !== 200) {
              throw new Error(`switch return GET ${docId} -> ${own.status}`);
            }
            getDurations.push(own.durationMs);
            etag = own.etag;
            assert.ok(etag, `missing ETag on switch return for ${docId}`);
            current = own.body;
            approved = current.approvedRevision ?? null;
          }
          const tokenStr = `p8t034r${round}t${tier}e${idx}s${saveIdx}x${cfg.seed.toString(36)}`;
          const changeMeta =
            (saveIdx === 1 && idx % 3 === 0) ||
            (saveIdx === cfg.saves - 1 && idx % 4 === 1);
          if (changeMeta) metadataChangeSaves.count++;
          const newTitle = changeMeta
            ? `P8T034 R${round} T${tier} D${idx} ${tokenStr}`
            : current.title;
          const newAudience = changeMeta
            ? current.audience === "Public"
              ? "Customer"
              : "Public"
            : current.audience;
          const put = await client.request(
            nextUrl(),
            "PUT",
            `/documents/${docId}/draft?locale=en`,
            {
              token,
              headers: { "if-match": etag },
              body: {
                expectedApprovedRevision: approved,
                title: newTitle,
                audience: newAudience,
                body: kdoc(tokenStr),
              },
            },
          );
          recordStatus(put.status, "put");
          putDurations.push(put.durationMs);
          if (put.status !== 200) {
            throw new Error(
              `PUT draft ${docId} save=${saveIdx} -> ${put.status} ${put.text.slice(0, 300)}`,
            );
          }
          const govEtag = put.headers["x-document-governance-etag"];
          assert.ok(
            govEtag,
            `missing X-Document-Governance-ETag on PUT ${docId}`,
          );
          const docEtag = put.headers["x-document-etag"];
          if (changeMeta) {
            if (docEtag) metadataHeaderChecks.ok++;
            else metadataHeaderChecks.failed++;
          }
          etag = put.etag;
          assert.ok(etag, `missing ETag on PUT response for ${docId}`);
          current = put.body;
          approved = put.body.approvedRevision ?? approved;
          lastToken = tokenStr;
        }
        finalTokens[idx] = lastToken;
        expectedTitles[idx] = current.title;
        expectedAudiences[idx] = current.audience;
      };

      await Promise.all(
        tierDocs.map(async (docId, idx) => {
          try {
            await runEditor(docId, idx);
          } catch (err) {
            editorErrors.push({
              idx,
              docId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }),
      );

      readerRun.signal.stopped = true;
      const [readerLocal] = await Promise.all([tierReader.stop(), aclLoop]);
      readerRun.local = readerLocal;
      const loadEndAt = Date.now();
      monitor.state.phase = "drain";

      const editorErrorCount = editorErrors.length;
      const non200Puts = Object.entries(putStatusCounts)
        .filter(([k]) => k !== "200")
        .reduce((acc, [, v]) => acc + v, 0);
      const non200Gets = Object.entries(getStatusCounts)
        .filter(([k]) => k !== "200")
        .reduce((acc, [, v]) => acc + v, 0);
      const count5xx = (/** @type {Record<string, number>} */ map) =>
        Object.entries(map)
          .filter(([k]) => Number(k) >= 500 || k === "0")
          .reduce((acc, [, v]) => acc + v, 0);
      const unexpected5xx =
        count5xx(putStatusCounts) +
        count5xx(getStatusCounts) +
        count5xx(aclStats.statuses) +
        count5xx(readerRun.local.statuses);

      let outbox;
      let convergence;
      let chunk;
      /** @type {any[]} */
      const tierFailures = [];
      try {
        outbox = await waitOutboxDrain({
          dbc,
          safeProjectId,
          loadEndAt,
          timeoutMs: cfg.thresholds.outboxDrainTimeoutMs,
        });
        convergence = await waitSearchConvergence({
          client,
          urls: serverUrls,
          token: adminToken,
          projectId,
          docIds: tierDocs,
          finalTokens,
          expectedTitles,
          expectedAudiences,
          loadEndAt,
          timeoutMs: cfg.thresholds.convergenceTimeoutMs,
        });
      } catch (err) {
        tierFailures.push({
          name: "outbox-or-search-convergence",
          ok: false,
          detail: err instanceof Error ? err.message : String(err),
        });
        outbox = outbox ?? {
          drained: false,
          drainMs: null,
          deadLetters: -1,
          pending: -1,
        };
        convergence = convergence ?? {
          converged: 0,
          attempts: 0,
          queries: 0,
          convergenceMs: null,
        };
      }
      const deadlocksAfter = deadlockCount(dbc);
      await monitor.stop();
      const monitorLoad = summarizeMonitorSamples(
        monitor.state.samples,
        "load",
      );
      const monitorDrain = summarizeMonitorSamples(
        monitor.state.samples,
        "drain",
      );
      const pgbLoad = summarizePgbouncer(monitor.state.pgbSamples, "load");
      const pgbDrain = summarizePgbouncer(monitor.state.pgbSamples, "drain");
      const pgbStatsAfter = pgbouncerAdminRows(dbc, "SHOW STATS;").find(
        (/** @type {Record<string, string>} */ r) => r.database === dbName,
      );
      const pgbDelta = {
        totalXactCount:
          Number(pgbStatsAfter?.total_xact_count || "0") -
          Number(pgbStatsBefore?.total_xact_count || "0"),
        totalQueryCount:
          Number(pgbStatsAfter?.total_query_count || "0") -
          Number(pgbStatsBefore?.total_query_count || "0"),
        totalXactTimeUs:
          Number(pgbStatsAfter?.total_xact_time || "0") -
          Number(pgbStatsBefore?.total_xact_time || "0"),
        totalWaitTimeUs:
          Number(pgbStatsAfter?.total_wait_time || "0") -
          Number(pgbStatsBefore?.total_wait_time || "0"),
      };
      try {
        chunk = await waitChunkQueueDrain({
          dbc,
          safeProjectId,
          loadEndAt,
          timeoutMs: cfg.thresholds.chunkDrainTimeoutMs,
        });
      } catch (err) {
        tierFailures.push({
          name: "chunk-queue-drain",
          ok: false,
          detail: err instanceof Error ? err.message : String(err),
        });
        chunk = {
          drained: false,
          chunkDrainMs: null,
          remainingQueueRows: -1,
          readerChunkInboxPending: -1,
        };
      }
      const embedAfter = {
        requests: embeddingStub.metrics.requests,
        inputs: embeddingStub.metrics.inputs,
      };

      const saves = tier * cfg.saves;
      const embedding = {
        requests: embedAfter.requests - embedBefore.requests,
        inputs: embedAfter.inputs - embedBefore.inputs,
        saves,
        throttleRatio: Number(
          (
            (embedAfter.requests - embedBefore.requests) /
            Math.max(1, saves)
          ).toFixed(4),
        ),
      };
      const readerLatency = summarize([
        ...readerRun.local.publication,
        ...readerRun.local.search,
      ]);
      // Post-tier reader isolation and immutability probe.
      /** @type {any} */
      let readerIsolation = {
        publicationHeadUnchanged: false,
        publicSearchHit: false,
        draftTextAbsent: false,
      };
      try {
        const pub = await okJson(
          client,
          pickUrl(tier),
          "GET",
          `/public/sites/${siteId}/publication`,
        );
        readerIsolation.publicationHeadUnchanged =
          String(pub.body.publicationId) === publicationId &&
          String(pub.body.buildId) === buildId;
        const hitRes = await okJson(
          client,
          pickUrl(tier + 1),
          "GET",
          `/public/sites/${siteId}/search?q=${encodeURIComponent(publicToken)}&limit=5`,
        );
        const items = Array.isArray(hitRes.body?.items)
          ? hitRes.body.items
          : [];
        readerIsolation.publicSearchHit = items.some(
          (/** @type {any} */ item) =>
            item.kind === "document" && item.documentId === docIds[0],
        );
        const draftRes = await client.request(
          pickUrl(tier + 2),
          "GET",
          `/public/sites/${siteId}/search?q=${encodeURIComponent(finalTokens[0])}&limit=5`,
        );
        const draftItems = Array.isArray(draftRes.body?.items)
          ? draftRes.body.items
          : [];
        readerIsolation.draftTextAbsent = !draftItems.some(
          (/** @type {any} */ item) =>
            item.kind === "document" && item.documentId === docIds[0],
        );
      } catch (err) {
        readerIsolation = {
          publicationHeadUnchanged: false,
          publicSearchHit: false,
          draftTextAbsent: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }

      const putSummary = summarize(putDurations);
      const getSummary = summarize(getDurations);
      const readerP95Limit = Math.max(
        cfg.thresholds.readerP95Ms,
        baselineReaderP95 * 5,
      );
      const deadlocksDelta = deadlocksAfter - deadlocksBefore;
      const checks = [
        {
          name: "editor-zero-errors",
          ok:
            editorErrorCount === 0 &&
            non200Puts === 0 &&
            non200Gets === 0 &&
            Object.keys(putStatusCounts).every((k) => k === "200") &&
            Object.keys(getStatusCounts).every((k) => k === "200"),
          detail: `errors=${editorErrorCount} put=${JSON.stringify(putStatusCounts)} get=${JSON.stringify(getStatusCounts)}`,
        },
        {
          name: "zero-unexpected-5xx",
          ok: unexpected5xx === 0,
          detail: `unexpected5xx=${unexpected5xx} put=${JSON.stringify(putStatusCounts)} get=${JSON.stringify(getStatusCounts)} acl=${JSON.stringify(aclStats.statuses)} reader=${JSON.stringify(readerRun.local.statuses)}`,
        },
        {
          name: "zero-40p01-deadlocks",
          ok: deadlocksDelta === 0 && monitorLoad.maxDeadlocks === 0,
          detail: `pg_stat_database.deadlocks delta=${deadlocksDelta}, monitor max=${monitorLoad.maxDeadlocks}`,
        },
        {
          name: "lock-no-pileup",
          ok:
            monitorLoad.maxMultiXactWaiters === 0 &&
            monitorLoad.maxLockWaiters <= 5,
          detail: `samples=${monitorLoad.lockWaitSampleCount}/${monitorLoad.sampleCount} maxLockWaiters=${monitorLoad.maxLockWaiters} maxMultiXactWaiters=${monitorLoad.maxMultiXactWaiters} maxTransactionIdWaiters=${monitorLoad.maxTransactionIdWaiters} waitEvents=${JSON.stringify(monitorLoad.waitEventCounts)}`,
        },
        {
          name: "put-latency-sla",
          ok:
            Number(putSummary.p95) <= cfg.thresholds.putP95Ms &&
            Number(putSummary.p99) <= cfg.thresholds.putP99Ms,
          detail: `p95=${putSummary.p95}ms (limit ${cfg.thresholds.putP95Ms}), p99=${putSummary.p99}ms (limit ${cfg.thresholds.putP99Ms})`,
        },
        {
          name: "outbox-drained",
          ok: Boolean(outbox.drained) && outbox.deadLetters === 0,
          detail: `drained=${outbox.drained} drainMs=${outbox.drainMs} dead=${outbox.deadLetters}`,
        },
        {
          name: "search-converged",
          ok: convergence.converged === tier,
          detail: `converged=${convergence.converged}/${tier} convergenceMs=${convergence.convergenceMs}`,
        },
        {
          name: "chunk-queue-drained",
          ok: Boolean(chunk.drained) && chunk.remainingQueueRows === 0,
          detail: `drained=${chunk.drained} chunkDrainMs=${chunk.chunkDrainMs} remaining=${chunk.remainingQueueRows}`,
        },
        {
          name: "embedding-throttled",
          ok:
            embeddingStub.metrics.errors === 0 &&
            embedding.requests > 0 &&
            embedding.requests < saves,
          detail: `requests=${embedding.requests}, saves=${saves}, ratio=${embedding.throttleRatio}, stubErrors=${embeddingStub.metrics.errors}`,
        },
        {
          name: "reader-sla",
          ok:
            readerRun.local.non200 === 0 &&
            readerRun.local.networkErrors === 0 &&
            readerRun.local.mismatchCount === 0 &&
            readerRun.local.stalePublicationCount === 0 &&
            Number(readerLatency.p95) <= readerP95Limit &&
            Number(readerLatency.p99) <= cfg.thresholds.readerP99Ms,
          detail: `non200=${readerRun.local.non200} mismatches=${readerRun.local.mismatchCount} stale=${readerRun.local.stalePublicationCount} p95=${readerLatency.p95}ms (limit ${readerP95Limit}), p99=${readerLatency.p99}ms (limit ${cfg.thresholds.readerP99Ms})`,
        },
        {
          name: "reader-isolation",
          ok:
            readerIsolation.publicationHeadUnchanged &&
            readerIsolation.publicSearchHit &&
            readerIsolation.draftTextAbsent,
          detail: JSON.stringify(readerIsolation),
        },
        {
          name: "acl-writes-ok",
          ok: aclStats.errors === 0 && aclStats.mutations > 0,
          detail: `mutations=${aclStats.mutations} errors=${aclStats.errors} statuses=${JSON.stringify(aclStats.statuses)}`,
        },
        {
          name: "metadata-rotation-headers",
          ok:
            metadataChangeSaves.count > 0 && metadataHeaderChecks.failed === 0,
          detail: `metadataSaves=${metadataChangeSaves.count} ok=${metadataHeaderChecks.ok} failed=${metadataHeaderChecks.failed}`,
        },
        {
          name: "pgbouncer-protocol-and-pool",
          ok:
            monitorLoad.maxPgbouncerBackendConns > 0 &&
            monitorLoad.maxPgbouncerBackendConns <= 50 &&
            pgbDelta.totalXactCount > 0,
          detail: `maxBackendConns=${monitorLoad.maxPgbouncerBackendConns} xacts=${pgbDelta.totalXactCount} maxClWaiting=${pgbLoad.maxClWaiting}`,
        },
      ];
      for (const check of checks) {
        if (!check.ok) {
          tierFailures.push({
            name: `${check.name}`,
            ok: false,
            detail: check.detail,
          });
        }
      }
      const tierReport = {
        tier,
        durationMs: loadEndAt - tierStart,
        loadWindowMs: loadEndAt - tierStart,
        saves,
        editor: {
          putStatuses: putStatusCounts,
          getStatuses: getStatusCounts,
          unexpected5xx,
          errors: editorErrors.slice(0, 20),
          errorCount: editorErrorCount,
          non200Puts,
          non200Gets,
          debounceMs: {
            min: debounceMin === Number.POSITIVE_INFINITY ? 0 : debounceMin,
            max: debounceMax,
            mean: Number((debounceSum / Math.max(1, tier)).toFixed(2)),
          },
          metadataChangeSaves: metadataChangeSaves.count,
          metadataHeaderChecks,
          maxConcurrentHttpRequests: client.maxInFlight,
        },
        putLatency: putSummary,
        getLatency: getSummary,
        acl: {
          getAttempts: aclStats.getAttempts,
          mutations: aclStats.mutations,
          errors: aclStats.errors,
          statuses: aclStats.statuses,
          getLatency: summarize(aclStats.getDurations),
          putLatency: summarize(aclStats.putDurations),
        },
        outbox: {
          ...outbox,
          peakPending: monitorLoad.maxOutboxPending,
          peakDead: monitorLoad.maxOutboxDead,
        },
        lockSampling: {
          load: monitorLoad,
          drain: monitorDrain,
          deadlocksBefore,
          deadlocksAfter,
          deadlocksDelta,
        },
        pgbouncer: {
          load: pgbLoad,
          drain: pgbDrain,
          statsDelta: pgbDelta,
        },
        meilisearch: {
          converged: convergence.converged,
          convergenceMs: convergence.convergenceMs,
          attempts: convergence.attempts,
          queries: convergence.queries,
        },
        embedding: {
          ...embedding,
          chunkDrainMs: chunk.chunkDrainMs,
          queuePeak: monitorLoad.maxChunkQueue,
          remainingQueueRows: chunk.remainingQueueRows,
          readerChunkInboxPending: chunk.readerChunkInboxPending,
          stubTotalRequests: embedAfter.requests,
          stubTotalInputs: embedAfter.inputs,
          stubErrors: embeddingStub.metrics.errors,
        },
        reader: {
          requests: readerRun.local.requests,
          non200: readerRun.local.non200,
          networkErrors: readerRun.local.networkErrors,
          statuses: readerRun.local.statuses,
          mismatchCount: readerRun.local.mismatchCount,
          stalePublicationCount: readerRun.local.stalePublicationCount,
          publicationLatency: summarize(readerRun.local.publication),
          searchLatency: summarize(readerRun.local.search),
          combinedLatency: readerLatency,
          baselineP95: baselineReaderP95,
          p95Limit: readerP95Limit,
          p99Limit: cfg.thresholds.readerP99Ms,
          isolation: readerIsolation,
        },
        checks,
        failures: tierFailures,
        passed: tierFailures.length === 0,
      };
      roundReport.tiers.push(tierReport);
      report.rounds = report.rounds.filter(
        (/** @type {any} */ r) => r.round !== round,
      );
      report.rounds.push(roundReport);
      writeReport();
      console.log(
        `[round ${round}] tier ${tier}: PUT p50=${putSummary.p50}ms p95=${putSummary.p95}ms p99=${putSummary.p99}ms | ` +
          `GET p95=${getSummary.p95}ms | 5xx=${unexpected5xx} err=${editorErrorCount} | deadlocks=${deadlocksDelta} | ` +
          `lockSamples=${monitorLoad.lockWaitSampleCount}/${monitorLoad.sampleCount} maxLockWaiters=${monitorLoad.maxLockWaiters} maxMulti=${monitorLoad.maxMultiXactWaiters} | ` +
          `outboxPeak=${monitorLoad.maxOutboxPending} drain=${outbox.drainMs}ms | convergence=${convergence.convergenceMs}ms | ` +
          `embedding=${embedding.requests}/${saves} (${embedding.throttleRatio}) chunkDrain=${chunk.chunkDrainMs}ms | ` +
          `reader p95=${readerLatency.p95}ms p99=${readerLatency.p99}ms req=${readerRun.local.requests} | passed=${tierReport.passed}`,
      );
      if (tierFailures.length > 0) {
        throw new Error(
          `round ${round} tier ${tier} failed checks: ${JSON.stringify(tierFailures)}`,
        );
      }
    }

    console.log(
      `[round ${round}] 5. Scanning logs, verifying zero protocol drift and graceful shutdown...`,
    );
    for (const proc of processes) {
      assertNoProtocolErrors(proc.getOutput(), proc.name);
    }
    const pgbLogs = docker("logs", pgbouncerContainer);
    assert.ok(
      !/prepared statement|unsupported startup parameter/i.test(pgbLogs),
      `PgBouncer logs contained protocol errors:\n${pgbLogs}`,
    );
    for (const proc of processes) {
      proc.child.kill("SIGTERM");
    }
    const exits = await Promise.all(
      processes.map((proc) => proc.waitForExit(20000)),
    );
    for (let i = 0; i < exits.length; i++) {
      assert.equal(
        exits[i].code,
        0,
        `process ${processes[i].name} exited ${exits[i].code} (${exits[i].output.slice(-800)})`,
      );
    }
    roundReport.assertions = [
      {
        name: "zero-protocol-errors",
        ok: true,
        detail: "server/worker/pgbouncer logs clean",
      },
      {
        name: "graceful-sigterm",
        ok: true,
        detail: `${processes.length} processes exited 0`,
      },
    ];
    roundReport.passed = true;
    roundReport.durationMs = Date.now() - startedAt;
    report.rounds = report.rounds.filter(
      (/** @type {any} */ r) => r.round !== round,
    );
    report.rounds.push(roundReport);
    writeReport();
    console.log(
      `[round ${round}] PASSED in ${(roundReport.durationMs / 1000).toFixed(1)}s`,
    );
    return roundReport;
  } catch (err) {
    roundReport.durationMs = Date.now() - startedAt;
    roundReport.passed = false;
    roundReport.error = err instanceof Error ? err.message : String(err);
    report.rounds = report.rounds.filter(
      (/** @type {any} */ r) => r.round !== round,
    );
    report.rounds.push(roundReport);
    writeReport();
    throw err;
  } finally {
    client.close();
    for (const proc of processes) {
      if (proc.child.exitCode === null && proc.child.signalCode === null) {
        proc.child.kill("SIGKILL");
      }
    }
    for (let i = cleanups.length - 1; i >= 0; i--) {
      try {
        await cleanups[i]();
      } catch (cleanupErr) {
        console.error("cleanup warning:", cleanupErr);
      }
    }
  }
}

async function main() {
  console.log(
    `P8-T034 scale bench: rounds=${config.rounds} tiers=${config.tiers.join("/")} docs=${docCount} saves=${config.saves} debounce=${config.debounceMs}ms`,
  );
  console.log(
    "0. Validating compose.scale.yaml overlay & building Go binaries...",
  );
  command("docker", [
    "compose",
    "-f",
    "deploy/compose.prod.yaml",
    "-f",
    "deploy/compose.scale.yaml",
    "--env-file",
    "deploy/.env.example",
    "config",
    "--quiet",
  ]);
  const goPath = `${path.join(os.homedir(), "sdk/go1.25.5/bin")}:${process.env.PATH ?? ""}`;
  const goEnv = {
    ...process.env,
    PATH: goPath,
    GOTOOLCHAIN: "local",
  };
  command("go", ["build", "-C", "backend", "-o", serverBin, "./cmd/server"], {
    env: goEnv,
  });
  command("go", ["build", "-C", "backend", "-o", workerBin, "./cmd/worker"], {
    env: goEnv,
  });

  for (let round = 1; round <= config.rounds; round++) {
    await runRound(round, {
      serverBin,
      workerBin,
      config,
    });
  }

  const allPassed = report.rounds.every((/** @type {any} */ r) => r.passed);
  report.summary = {
    rounds: report.rounds.length,
    passed: allPassed,
    tiersPerRound: config.tiers,
    allTierChecks: report.rounds.flatMap((/** @type {any} */ r) =>
      r.tiers.map((/** @type {any} */ t) => ({
        round: r.round,
        tier: t.tier,
        passed: t.passed,
        putP50: t.putLatency.p50,
        putP95: t.putLatency.p95,
        putP99: t.putLatency.p99,
        lockWaitSamples: t.lockSampling.load.lockWaitSampleCount,
        maxLockWaiters: t.lockSampling.load.maxLockWaiters,
        maxMultiXactWaiters: t.lockSampling.load.maxMultiXactWaiters,
        maxOutboxPending: t.outbox.peakPending,
        outboxDrainMs: t.outbox.drainMs,
        searchConvergenceMs: t.meilisearch.convergenceMs,
        embeddingThrottleRatio: t.embedding.throttleRatio,
        readerP95: t.reader.combinedLatency.p95,
      })),
    ),
  };
  writeReport();
  console.log(`P8-T034 scale bench finished: passed=${allPassed}`);
  assert.ok(allPassed, "one or more benchmark rounds failed");
  console.log(`Report written to ${config.output}`);
}

if (isMainEntry) {
  main()
    .catch((err) => {
      console.error("P8-T034 scale bench FAILED:", err);
      process.exitCode = 1;
    })
    .finally(() => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    });
} else {
  runReaderWorker().catch((err) => {
    parentPort?.postMessage({
      type: "error",
      error: err instanceof Error ? err.message : String(err),
    });
    process.exitCode = 1;
  });
}
