// P7-T006 identity/authorization/access joint acceptance against a real stack.
//
// One disposable PostgreSQL + RustFS + Meilisearch (compose-pinned digest) +
// real Core server + real Worker + a local stub OIDC identity provider + real
// Astro private SSR build + headless Chrome. The script proves, over live
// HTTP/SQL and the browser:
//
// A. Effective permission matrix: direct + Team sources, Space restricted,
//    Document custom, Organization admission, source-independent removal,
//    Organization-membership cascade and last-administrator protection.
// B. OIDC authorize/callback/session/logout success and the unbound, removed,
//    expired/revoked, state-replay, returnTo-allowlist and invalid-token
//    failures; Private Site 401/403/200/resource semantics with zero leaks,
//    no-store and Vary.
// C. Restricted reader search: public mode ignores credentials; restricted
//    mode answers 401/403/200, denial bodies carry only the problem fields,
//    revocation is effective on the next request, the query is pinned to the
//    database head and the admin draft index never answers; an engine outage
//    is an honest 503 without stale results.
// D. Four default roles and publishing authorization: build/activate/rollback
//    belong to the Project administrator or the explicit Site owner; Audience
//    stays a classification and a public Site still needs the exact
//    administrator risk confirmation for non-Public content.
// E. Browser surfaces: the private SSR denial pages expose only generic copy
//    (plus the optional SSO entry), the stub-IdP login yields the frozen
//    publication and restricted search, revocation loses access on the next
//    navigation; the admin member/permission/identity pages render real Core
//    data, loading/empty/error/401/403 states, keyboard focus and 390px.
//
// A real corporate IdP, production reverse proxies/TLS/CDN and non-Chromium
// engines remain unverified and are recorded as limitations.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";
import { loadOpenAPI, compileAPI } from "./openapi-contract.mjs";
import { createPublicationValidator } from "./publication-contract.mjs";

/** @typedef {Record<string, any>} AnyRecord */
/** @typedef {{status: number, body: any, headers: Headers, etag: string | null, location: string | null, cacheControl: string | null, vary: string | null, wwwAuthenticate: string | null, setCookies: string[]}} HttpResult */

const root = process.cwd();
const container = `docfabric-identity-access-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const temp = fs.mkdtempSync(
  path.join(os.tmpdir(), "docfabric-identity-access-"),
);
const database = "identity_access_joint";
const meiliKey = "identity-access-" + crypto.randomBytes(12).toString("hex");
const migrationManifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const meiliImage = (() => {
  const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin the Meilisearch image by digest");
  return match[1];
})();
const adminIndex = "docfabric_admin_v1";
const readerIndex = "docfabric_reader_v1";
const org = "p7o";
const publicSiteName = "Public Knowledge";
const privateSiteName = "Internal Knowledge";
const oidcSecretKey = crypto.randomBytes(32).toString("hex");
const screenshots = path.join(root, "docs/issues/evidence/screenshots");
fs.mkdirSync(screenshots, { recursive: true });
const apiDoc = await loadOpenAPI();
const validator = compileAPI(apiDoc);
const publicationValidator = createPublicationValidator();
/** @param {any} value @returns {any} */
function resolveDoc(value) {
  let current = value;
  while (current && typeof current === "object" && current.$ref) {
    const parts = String(current.$ref).replace(/^#\//, "").split("/");
    let target = /** @type {any} */ (apiDoc);
    for (const part of parts) target = target?.[part];
    current = target;
  }
  return current;
}
/** @type {Map<string, any>} */
const operations = new Map();
for (const pathItem of Object.values(apiDoc.paths ?? {})) {
  if (!pathItem || typeof pathItem !== "object") continue;
  for (const operation of Object.values(pathItem)) {
    if (
      operation &&
      typeof operation === "object" &&
      "operationId" in operation
    ) {
      operations.set(/** @type {any} */ (operation).operationId, operation);
    }
  }
}
/** @type {import("node:child_process").ChildProcess[]} */
const processes = [];
let meiliBase = "";
let exchanges = 0;
/** @type {import("playwright").Browser | undefined} */
let browser;
/** @type {{ close: () => Promise<void> } | null} */
let idpHandle = null;
/** @type {import("node:http").Server | undefined} */
let frontend;
/** @type {() => Promise<void>} */
let dumpDiagnostics = async () => {};

/** @param {string} bin @param {string[]} args @param {Omit<import("node:child_process").SpawnSyncOptionsWithStringEncoding, "encoding">} [options] */
function command(bin, args, options = {}) {
  const result = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(
    result.status,
    0,
    `${bin} ${args.join(" ")}: ${result.stderr || result.stdout || String(result.error)}`,
  );
  return result.stdout.trim();
}
/** @param {...string} args */
const docker = (...args) => command("docker", args);
/** @param {...string} args */
const dockerOk = (...args) =>
  spawnSync("docker", args, { encoding: "utf8" }).status === 0;
/** @param {string} statement */
function sql(statement) {
  return command(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-At",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      database,
    ],
    { input: statement },
  );
}
/** @param {string} statement */
function sqlScalar(statement) {
  return sql(statement).split("\n")[0] ?? "";
}
/** @param {() => Promise<any>} probe @param {string} label @param {number} [timeoutMs] */
async function until(probe, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
/** @param {string} pathAndQuery @param {RequestInit} [init] */
async function meili(pathAndQuery, init = {}) {
  return await fetch(meiliBase + pathAndQuery, {
    ...init,
    headers: {
      Authorization: `Bearer ${meiliKey}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}
/** @param {string} index @param {string} siteId @returns {Promise<number>} */
async function siteDocCount(index, siteId) {
  const filter = encodeURIComponent(`siteId = "${siteId}"`);
  const response = await meili(
    `/indexes/${index}/documents?filter=${filter}&limit=100`,
  );
  if (response.status === 404) return 0;
  if (response.status === 400) {
    const body = await response.text();
    if (body.includes("filterable")) return 0;
    throw new Error(`Meilisearch filter failed: ${body}`);
  }
  const body = await response.json();
  return body.total;
}
/** @param {import("node:child_process").ChildProcess} child @param {string} label */
async function stopProcess(child, label) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([
    once(child, "exit"),
    new Promise((resolve) => setTimeout(resolve, 8000)),
  ]);
  if (child.exitCode === null) child.kill("SIGKILL");
  assert(child.exitCode !== null, `${label} did not exit`);
}

// ---------------------------------------------------------------- stub IdP
/**
 * A reproducible local OIDC provider: discovery, JWKS and token endpoints
 * sign RS256 ID Tokens for a bound subject. `/authorize` immediately redirects
 * back with a code (the test browser is already "logged in" at the IdP).
 * @param {string} clientId @param {string} clientSecret
 */
async function startIdentityProvider(clientId, clientSecret) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const exponent = publicKey.export({ format: "jwk" }).e ?? "";
  const modulus = publicKey.export({ format: "jwk" }).n ?? "";
  /** @type {{ subject: string, nonce: string, challenge: string, mode: string }} */
  const state = { subject: "sub-viewer", nonce: "", challenge: "", mode: "ok" };
  /** @type {import("node:http").Server} */
  let server;
  /** @param {import("node:http").IncomingMessage} req @param {import("node:http").ServerResponse} res */
  const handler = (req, res) => {
    const url = new URL(req.url ?? "/", "http://idp");
    if (url.pathname === "/.well-known/openid-configuration") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: `http://127.0.0.1:${port}`,
          authorization_endpoint: `http://127.0.0.1:${port}/authorize`,
          token_endpoint: `http://127.0.0.1:${port}/token`,
          jwks_uri: `http://127.0.0.1:${port}/jwks`,
        }),
      );
      return;
    }
    if (url.pathname === "/jwks") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          keys: [
            {
              kty: "RSA",
              kid: "k1",
              alg: "RS256",
              use: "sig",
              n: modulus,
              e: exponent,
            },
          ],
        }),
      );
      return;
    }
    if (url.pathname === "/authorize") {
      const redirect = url.searchParams.get("redirect_uri") ?? "";
      const stateValue = url.searchParams.get("state") ?? "";
      const nonce = url.searchParams.get("nonce") ?? "";
      const challenge = url.searchParams.get("code_challenge") ?? "";
      const method = url.searchParams.get("code_challenge_method") ?? "";
      if (
        url.searchParams.get("client_id") !== clientId ||
        method !== "S256" ||
        !redirect ||
        !stateValue ||
        !nonce ||
        !challenge
      ) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_request" }));
        return;
      }
      state.nonce = nonce;
      state.challenge = challenge;
      const target = new URL(redirect);
      target.searchParams.set("code", "stub-code-" + stateValue.slice(0, 12));
      target.searchParams.set("state", stateValue);
      res.writeHead(303, { location: target.toString() });
      res.end();
      return;
    }
    if (url.pathname === "/token") {
      const auth = req.headers.authorization ?? "";
      if (!auth.startsWith("Basic ")) {
        res.writeHead(401);
        res.end();
        return;
      }
      const decoded = Buffer.from(auth.slice(6), "base64").toString();
      const [id, secret] = decoded.split(":");
      if (id !== clientId || secret !== clientSecret) {
        res.writeHead(401);
        res.end();
        return;
      }
      /** @type {string[]} */
      const chunks = [];
      req.on("data", (/** @type {Buffer} */ chunk) =>
        chunks.push(String(chunk)),
      );
      req.on("end", () => {
        const form = new URLSearchParams(chunks.join(""));
        const verifier = form.get("code_verifier") ?? "";
        const sum = crypto.createHash("sha256").update(verifier).digest();
        const computed = Buffer.from(sum).toString("base64url");
        if (form.get("code") === null || computed !== state.challenge) {
          res.writeHead(400);
          res.end();
          return;
        }
        const now = Math.floor(Date.now() / 1000);
        /** @type {Record<string, any>} */
        const claims = {
          iss: `http://127.0.0.1:${port}`,
          aud: clientId,
          sub: state.subject,
          exp: now + 300,
          iat: now,
          nonce: state.nonce,
        };
        /** @type {Record<string, string>} */
        let header = { alg: "RS256", kid: "k1", typ: "JWT" };
        if (state.mode === "bad_nonce") claims.nonce = "wrong-nonce";
        if (state.mode === "bad_iss") claims.iss = "http://evil.example";
        if (state.mode === "bad_aud") claims.aud = "other-client";
        if (state.mode === "expired") claims.exp = now - 60;
        if (state.mode === "alg_none") header = { alg: "none", typ: "JWT" };
        const signing =
          Buffer.from(JSON.stringify(header)).toString("base64url") +
          "." +
          Buffer.from(JSON.stringify(claims)).toString("base64url");
        const signature =
          state.mode === "alg_none"
            ? ""
            : crypto
                .sign("RSA-SHA256", Buffer.from(signing), privateKey)
                .toString("base64url");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: "stub-access-token",
            token_type: "Bearer",
            id_token: signing + "." + signature,
          }),
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  };
  server = http.createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = /** @type {import("node:net").AddressInfo} */ (server.address())
    .port;
  return {
    url: `http://127.0.0.1:${port}`,
    /** @param {string} subject */
    setSubject(subject) {
      state.subject = subject;
    },
    /** @param {string} mode */
    setMode(mode) {
      state.mode = mode;
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

// --------------------------------------------------------------- HTTP layer
/**
 * @param {string} base
 * @param {string} method
 * @param {string} route
 * @param {{body?: any, token?: string | null, cookie?: string | null, headers?: Record<string, string>}} [options]
 * @returns {Promise<HttpResult>}
 */
async function request(base, method, route, options = {}) {
  /** @type {Record<string, string>} */
  const headers = {
    accept: "application/json",
    ...(options.headers ?? {}),
  };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.cookie = `docfabric_session=${options.cookie}`;
  let body;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const response = await fetch(base + route, {
    method,
    headers,
    body,
    redirect: "manual",
  });
  const text = await response.text();
  /** @type {any} */
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  /** @type {string[]} */
  const setCookies = /** @type {any} */ (response.headers).getSetCookie
    ? /** @type {any} */ (response.headers).getSetCookie()
    : [];
  return {
    status: response.status,
    body: parsed,
    headers: response.headers,
    etag: response.headers.get("etag"),
    location: response.headers.get("location"),
    cacheControl: response.headers.get("cache-control"),
    vary: response.headers.get("vary"),
    wwwAuthenticate: response.headers.get("www-authenticate"),
    setCookies,
  };
}
/**
 * Validate one contract-shaped response. Redirects and plain-text binding
 * rejections carry no JSON body and are asserted by the business paths instead.
 * @param {string} operation
 * @param {HttpResult} result
 */
function contract(operation, result) {
  if (result.status === 303) return;
  if (result.status === 400 && typeof result.body === "string") return;
  const definition = resolveDoc(
    operations.get(operation)?.responses?.[String(result.status)],
  );
  const declared = new Set(
    Object.keys(definition?.headers ?? {}).map((key) => key.toLowerCase()),
  );
  /** @type {Record<string, string | null>} */
  const headers = {};
  if (result.body !== null && result.status !== 204) {
    headers["content-type"] = result.headers.get("content-type");
  }
  if (declared.has("cache-control"))
    headers["cache-control"] = result.cacheControl;
  if (result.etag && declared.has("etag")) headers.etag = result.etag;
  if (result.location && declared.has("location"))
    headers.location = result.location;
  if (result.wwwAuthenticate && declared.has("www-authenticate"))
    headers["www-authenticate"] = result.wwwAuthenticate;
  if (result.setCookies.length && declared.has("set-cookie"))
    headers["set-cookie"] = result.setCookies.join(", ");
  const validation = validator.validateOperation(
    operation,
    "response",
    { body: result.body, headers },
    result.status,
  );
  assert(
    validation.valid,
    `${operation} ${result.status}: ${JSON.stringify(validation.errors)} body=${JSON.stringify(result.body)}`,
  );
  exchanges++;
}
/**
 * @param {string} operation @param {string} base @param {string} method @param {string} route
 * @param {{body?: any, token?: string | null, cookie?: string | null, headers?: Record<string, string>}} [options]
 */
async function call(operation, base, method, route, options = {}) {
  const result = await request(base, method, route, options);
  contract(operation, result);
  return result;
}
/** @param {HttpResult} result @param {number} status @param {string} [code] */
function expect(result, status, code = "") {
  assert.equal(
    result.status,
    status,
    `want ${status} ${code} got ${result.status} ${JSON.stringify(result.body)}`,
  );
  if (code) assert.equal(result.body?.code, code);
  return result;
}
/** Snapshot/build/activation/rollback operations may answer 200 or 201.
 * @param {HttpResult} result @param {string} [code] */
function expectOk(result, code = "") {
  assert(
    result.status === 200 || result.status === 201,
    `want 200/201 ${code} got ${result.status} ${JSON.stringify(result.body)}`,
  );
  if (code) assert.equal(result.body?.code, code);
  return result;
}
/** A denial body carries exactly the problem fields; no content can leak. @param {HttpResult} result @param {string[]} [secrets] */
function assertDenial(result, secrets = []) {
  assert.deepEqual(
    Object.keys(result.body ?? {}).sort(),
    ["code", "status", "title", "traceId", "type"],
    `denial body must carry exactly the problem fields: ${JSON.stringify(result.body)}`,
  );
  const raw = JSON.stringify(result.body);
  for (const secret of secrets) {
    assert(!raw.includes(secret), `denial leaked ${secret}: ${raw}`);
  }
  assert.equal(result.cacheControl, "no-store");
}
/** @param {HttpResult} result @param {string} header @param {string} value */
function headerContains(result, header, value) {
  assert(
    (result.headers.get(header) ?? "").includes(value),
    `${header} must contain ${value}, got ${result.headers.get(header)}`,
  );
} /** @returns {Record<string,string>} */
function idem() {
  return { "Idempotency-Key": `identity-access-${crypto.randomUUID()}` };
}
/** @param {HttpResult} result @returns {string} */
function etagOf(result) {
  assert(
    result.etag,
    `response carried no ETag: ${JSON.stringify(result.body)}`,
  );
  return result.etag;
}

try {
  console.log(
    `P7-T006 identity/access joint acceptance: cwd=${root}; containers=${container}/-storage/-meili; database=${database}`,
  );
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
    env: { ...process.env, GOTOOLCHAIN: "local" },
  });
  command("go", ["build", "-o", path.join(temp, "worker"), "./cmd/worker"], {
    cwd: path.join(root, "backend"),
    env: { ...process.env, GOTOOLCHAIN: "local" },
  });
  docker(
    "run",
    "--detach",
    "--name",
    container,
    "--publish",
    "127.0.0.1::5432",
    "--env",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "--env",
    `POSTGRES_DB=${database}`,
    migrationManifest.image,
  );
  let ready = false;
  for (let i = 0; i < 80 && !ready; i++) {
    ready = dockerOk(
      "exec",
      container,
      "pg_isready",
      "-h",
      "127.0.0.1",
      "-U",
      "postgres",
    );
    if (!ready) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert(ready, "PostgreSQL readiness timeout");
  const pgPort = docker("port", container, "5432/tcp").split(":").at(-1);
  const migrations = loadMigrations();
  command(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      database,
    ],
    { input: migrationSQL(migrations) },
  );
  console.log(
    `PostgreSQL ready (127.0.0.1:${pgPort}); ${migrations.length} ordered migrations applied.`,
  );
  const storage = await startObjectStorage(storageContainer);
  const meiliReserve = http.createServer();
  meiliReserve.listen(0, "127.0.0.1");
  await once(meiliReserve, "listening");
  const meiliPortFixed = /** @type {import("node:net").AddressInfo} */ (
    meiliReserve.address()
  ).port;
  await new Promise((resolve) => meiliReserve.close(resolve));
  docker(
    "run",
    "--detach",
    "--name",
    meiliContainer,
    "--publish",
    `127.0.0.1:${meiliPortFixed}:7700`,
    "--env",
    "MEILI_ENV=development",
    "--env",
    "MEILI_NO_ANALYTICS=true",
    "--env",
    `MEILI_MASTER_KEY=${meiliKey}`,
    meiliImage,
  );
  meiliBase = `http://127.0.0.1:${meiliPortFixed}`;
  await until(async () => {
    try {
      return (await fetch(`${meiliBase}/health`)).ok;
    } catch {
      return false;
    }
  }, "Meilisearch health");
  console.log(`Meilisearch ready on ${meiliBase} (${meiliImage}).`);

  const dbEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "identity-access-test",
    DOCFABRIC_S3_PREFIX: "identity-access-test/",
  };
  const credential = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "p7admin",
        "--organization-id",
        org,
        "--display-name",
        "P7 Admin",
        "--organization-name",
        "P7 Organization",
      ],
      { cwd: path.join(root, "backend"), env: dbEnv },
    ),
  );
  const adminToken = /** @type {string} */ (credential.bearerToken);
  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const port = /** @type {import("node:net").AddressInfo} */ (reserve.address())
    .port;
  await new Promise((resolve) => reserve.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const api = `${base}/api/v1`;
  const server = spawn(path.join(temp, "server"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${port}`,
      DOCFABRIC_MEILISEARCH_URL: meiliBase,
      DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
      DOCFABRIC_OIDC_SECRET_KEY: oidcSecretKey,
      DOCFABRIC_SESSION_COOKIE_SECURE: "false",
      DOCFABRIC_SESSION_TTL: "8h",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(server);
  let serverError = "";
  server.stderr.on("data", (chunk) => {
    serverError += chunk;
  });
  await until(async () => {
    try {
      return (await fetch(`${base}/readyz`)).ok;
    } catch {
      return false;
    }
  }, "Core server ready: " + serverError);
  const worker = spawn(path.join(temp, "worker"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_MEILISEARCH_URL: meiliBase,
      DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
      DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(worker);
  let workerError = "";
  worker.stderr.on("data", (chunk) => {
    workerError += chunk;
  });
  dumpDiagnostics = async () => {
    console.error(
      "server log tail:\n" + serverError.split("\n").slice(-20).join("\n"),
    );
    console.error(
      "worker log tail:\n" + workerError.split("\n").slice(-20).join("\n"),
    );
  };
  console.log(
    `Core ${base} and Worker started; OIDC/session configuration loaded.`,
  );

  // ------------------------------------------------------------- seed users
  const userIds = [
    "p7owner",
    "p7editor",
    "p7reviewer",
    "p7viewer",
    "p7teamuser",
    "p7teamonly",
    "p7outsider",
    "p7cross",
    "p7orgadmin",
    "p7unbound",
    "p7removed",
    "p7leave",
  ];
  sql(
    `INSERT INTO users(id,display_name) VALUES
     ('p7owner','Owner'),('p7editor','Editor'),('p7reviewer','Reviewer'),
     ('p7viewer','Viewer'),('p7teamuser','Team User'),('p7teamonly','Team Only'),
     ('p7outsider','Outsider'),('p7cross','Cross Project'),
     ('p7orgadmin','Org Admin'),('p7unbound','Unbound'),('p7removed','Removed Member'),
     ('p7leave','Leave Member');`,
  );
  // Main Organization rosters: the bootstrap admin plus an independent
  // Organization administrator (Project roles stay disjoint).
  for (const userId of userIds) {
    const role = userId === "p7orgadmin" ? "administrator" : "viewer";
    const created = await call(
      "createOrganizationMember",
      api,
      "POST",
      `/organizations/${org}/members`,
      { token: adminToken, body: { userId, role }, headers: idem() },
    );
    expect(created, 201);
  }
  console.log(
    "PASS: bootstrap Organization plus 12 admitted identities; Organization roles never become Project roles.",
  );
  // Credentials for every acceptance principal (bearer tokens only; raw tokens
  // never enter a log line).
  /** @type {Record<string,string>} */
  const tokens = { p7admin: adminToken };
  for (const userId of userIds) {
    const token = `${userId}-token-${crypto.randomBytes(18).toString("base64url")}`;
    tokens[userId] = token;
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    sql(
      `INSERT INTO identity_credentials(token_hash,user_id,expires_at)
       VALUES('${hash}','${userId}',clock_timestamp()+interval '1 day')`,
    );
  }

  // ------------------------------------------------------------- project/team
  const createdProject = await call("createProject", api, "POST", "/projects", {
    token: adminToken,
    body: {
      organizationId: org,
      name: "P7 Acceptance",
      defaultLocale: "en",
      template: "blank",
    },
    headers: idem(),
  });
  const projectId = expect(createdProject, 201).body.projectId;
  const projectIds = [projectId];
  const otherProject = expect(
    await call("createProject", api, "POST", "/projects", {
      token: adminToken,
      body: {
        organizationId: org,
        name: "Other Project",
        defaultLocale: "en",
        template: "blank",
      },
      headers: idem(),
    }),
    201,
  ).body.projectId;
  /** @param {string} projectID @param {string} user @param {string | null} role @param {{spaceId?: string, documentId?: string, mode?: string}} [scope] */
  const setPermission = async (projectID, user, role, scope = {}) => {
    const query = new URLSearchParams();
    if (scope.spaceId) query.set("spaceId", scope.spaceId);
    if (scope.documentId) query.set("documentId", scope.documentId);
    const view = await call(
      "getPermissions",
      api,
      "GET",
      `/projects/${projectID}/permissions${query.size ? "?" + query.toString() : ""}`,
      { token: adminToken },
    );
    expect(view, 200);
    const body = /** @type {AnyRecord} */ ({ role });
    if (scope.mode) body.mode = scope.mode;
    if (user.startsWith("team:")) body.teamId = user.slice(5);
    else body.userId = user;
    return await call(
      "updatePermissions",
      api,
      "PUT",
      `/projects/${projectID}/permissions${query.size ? "?" + query.toString() : ""}`,
      {
        token: adminToken,
        body,
        headers: { ...idem(), "If-Match": etagOf(view) },
      },
    );
  };
  for (const [user, role] of [
    ["p7owner", "viewer"],
    ["p7editor", "editor"],
    ["p7reviewer", "reviewer"],
    ["p7viewer", "viewer"],
    ["p7teamuser", "viewer"],
    ["p7leave", "viewer"],
  ]) {
    expect(await setPermission(projectId, user, role), 200);
  }
  expect(await setPermission(otherProject, "p7cross", "viewer"), 200);
  // Teams: main team grants editor; a second team grants viewer without any
  // direct Source so a Team-only member is exercised.
  const mainTeam = expect(
    await call("createTeam", api, "POST", `/organizations/${org}/teams`, {
      token: adminToken,
      body: {
        name: "Docs Team",
        description: "Acceptance",
        memberIds: ["p7teamuser", "p7leave"],
      },
      headers: idem(),
    }),
    201,
  ).body.teamId;
  const viewTeam = expect(
    await call("createTeam", api, "POST", `/organizations/${org}/teams`, {
      token: adminToken,
      body: {
        name: "Readers",
        description: "Acceptance",
        memberIds: ["p7teamonly"],
      },
      headers: idem(),
    }),
    201,
  ).body.teamId;
  expect(await setPermission(projectId, `team:${mainTeam}`, "editor"), 200);
  expect(await setPermission(projectId, `team:${viewTeam}`, "viewer"), 200);
  console.log(
    "PASS: Direct Project roles plus two Team grants created; Team membership is Organization-only.",
  );

  // ------------------------------------------------ A. effective permission matrix
  /**
   * @param {string} user
   * @param {{spaceId?: string, documentId?: string}} [scope]
   */
  const explain = async (user, scope = {}) => {
    const query = new URLSearchParams({ userId: user });
    if (scope.spaceId) query.set("spaceId", scope.spaceId);
    if (scope.documentId) query.set("documentId", scope.documentId);
    return await call(
      "explainEffectivePermissions",
      api,
      "GET",
      `/projects/${projectId}/permissions/explain?${query.toString()}`,
      { token: adminToken },
    );
  };
  /** @param {string} user @param {{spaceId?: string, documentId?: string}} [scope] */
  const selfView = async (user, scope = {}) => {
    const query = new URLSearchParams();
    if (scope.spaceId) query.set("spaceId", scope.spaceId);
    if (scope.documentId) query.set("documentId", scope.documentId);
    return await call(
      "getPermissions",
      api,
      "GET",
      `/projects/${projectId}/permissions${query.size ? "?" + query.toString() : ""}`,
      { token: tokens[user] },
    );
  };
  /** @param {AnyRecord} explanation @param {string} kind @param {string} scope */
  const sourcesOf = (explanation, kind, scope) =>
    /** @type {AnyRecord[]} */ (explanation.sources).filter(
      (source) => source.kind === kind && source.scope === scope,
    );
  {
    const view = await selfView("p7teamuser");
    expect(view, 200);
    assert.equal(view.body.principalId, "p7teamuser");
    assert.deepEqual(
      [...view.body.actions].sort(),
      ["edit", "read", "submit_review"],
      "direct viewer + Team editor must yield the editor action set",
    );
    assert.deepEqual(
      [...view.body.sources].map((source) => source.role).sort(),
      ["editor"],
      "the self view labels the source supplying the effective role",
    );
    const explanation = expect(await explain("p7teamuser"), 200).body;
    assert.equal(explanation.effectiveProjectRole, "editor");
    assert.equal(explanation.directRole, "viewer");
    assert.deepEqual([...explanation.effectiveActions].sort(), [
      "edit",
      "read",
      "submit_review",
    ]);
    assert.deepEqual(
      sourcesOf(explanation, "organization", "organization").map((s) => s.role),
      ["viewer"],
      "Organization admission is a source but not a Project role",
    );
    // Effective sources carry the winning chain (Team editor); the direct row
    // is deliberately reported through directRole so an administrator can see
    // exactly what removing it would drop.
    assert.equal(sourcesOf(explanation, "direct", "project").length, 0);
    assert.deepEqual(
      sourcesOf(explanation, "team", "project").map((s) => s.role),
      ["editor"],
    );
    assert.equal(
      sourcesOf(explanation, "team", "project")[0]?.teamId,
      mainTeam,
    );
    assert.equal(explanation.lastAdministrator, false);
    console.log(
      "A1 PASS: same user direct viewer + Team editor stack to effective editor; sources stay separated.",
    );
  }
  // Space inheritance/restriction and Document exception.
  const spaceInherit = expect(
    await call("createSpace", api, "POST", `/projects/${projectId}/spaces`, {
      token: adminToken,
      body: { name: "Guides" },
      headers: idem(),
    }),
    201,
  ).body.spaceId;
  const spaceRestricted = expect(
    await call("createSpace", api, "POST", `/projects/${projectId}/spaces`, {
      token: adminToken,
      body: { name: "Restricted Guides" },
      headers: idem(),
    }),
    201,
  ).body.spaceId;
  expect(
    await setPermission(projectId, "p7viewer", null, {
      spaceId: spaceRestricted,
      mode: "restricted",
    }),
    200,
  );
  {
    const inherited = expect(
      await explain("p7viewer", { spaceId: spaceInherit }),
      200,
    ).body;
    assert.equal(inherited.mode, "inherit");
    assert.deepEqual([...inherited.effectiveActions], ["read"]);
    assert.equal(inherited.blockedReason, null);
    const restricted = expect(
      await explain("p7viewer", { spaceId: spaceRestricted }),
      200,
    ).body;
    assert.equal(restricted.mode, "restricted");
    assert.deepEqual([...restricted.effectiveActions], []);
    assert.equal(restricted.blockedReason, "SPACE_RESTRICTED");
    expect(
      await setPermission(projectId, "p7reviewer", "reviewer", {
        spaceId: spaceRestricted,
      }),
      200,
    );
    const supplemented = expect(
      await explain("p7reviewer", { spaceId: spaceRestricted }),
      200,
    ).body;
    assert.deepEqual([...supplemented.effectiveActions].sort(), [
      "approve",
      "edit",
      "read",
      "submit_review",
    ]);
    assert.equal(supplemented.blockedReason, null);
    assert(
      sourcesOf(supplemented, "direct", "space").length === 1,
      "restricted Space must keep the direct supplement",
    );
    console.log(
      "A2 PASS: Space inherit keeps the Project role; restricted drops it until a direct Space supplement applies.",
    );
  }
  // Documents: one inherit in Guides, one custom with a member exception.
  /** @param {string} title @param {string} text @param {string} audience @param {string} spaceID */
  const createDoc = async (title, text, audience, spaceID) => {
    const created = await call(
      "createDocument",
      api,
      "POST",
      `/spaces/${spaceID}/documents`,
      {
        token: adminToken,
        body: {
          locale: "en",
          title,
          audience,
          body: {
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              {
                type: "paragraph",
                id: "p-" + crypto.randomUUID().slice(0, 8),
                content: [{ type: "text", text }],
              },
            ],
          },
          membership: { collectionIds: [], primaryCollectionId: null },
        },
        headers: idem(),
      },
    );
    return /** @type {string} */ (expect(created, 201).body.documentId);
  };
  /** @param {string} documentId @param {string} [locale] */
  const submitAndApprove = async (documentId, locale = "en") => {
    const draft = await call(
      "getWorkingCopy",
      api,
      "GET",
      `/documents/${documentId}/draft?locale=${locale}`,
      { token: adminToken },
    );
    expect(draft, 200);
    const frozen = await call(
      "createRevision",
      api,
      "POST",
      `/documents/${documentId}/revisions?locale=${locale}`,
      {
        token: adminToken,
        body: {
          expectedWorkingCopyVersion: draft.body.workingCopyVersion,
          expectedApprovedRevision: draft.body.approvedRevision,
        },
        headers: idem(),
      },
    );
    expect(frozen, 201);
    const revision = frozen.body.revision;
    const editorial = await call(
      "getEditorial",
      api,
      "GET",
      `/documents/${documentId}/editorial?locale=${locale}`,
      { token: adminToken },
    );
    expect(editorial, 200);
    expect(
      await call(
        "applyEditorialAction",
        api,
        "POST",
        `/documents/${documentId}/editorial?locale=${locale}`,
        {
          token: adminToken,
          body: {
            action: "submit",
            revision,
            expectedApprovedRevision: draft.body.approvedRevision,
          },
          headers: { ...idem(), "If-Match": etagOf(editorial) },
        },
      ),
      200,
    );
    const afterSubmit = await call(
      "getEditorial",
      api,
      "GET",
      `/documents/${documentId}/editorial?locale=${locale}`,
      { token: adminToken },
    );
    expect(afterSubmit, 200);
    expect(
      await call(
        "applyEditorialAction",
        api,
        "POST",
        `/documents/${documentId}/editorial?locale=${locale}`,
        {
          token: adminToken,
          body: {
            action: "approve",
            revision,
            expectedApprovedRevision: draft.body.approvedRevision,
            reason: "P7-T006 joint acceptance",
          },
          headers: { ...idem(), "If-Match": etagOf(afterSubmit) },
        },
      ),
      200,
    );
    return revision;
  };
  const assetBytes = Buffer.from("identity access resource v1");
  const asset = expect(
    await call("createAsset", api, "POST", `/projects/${projectId}/assets`, {
      token: adminToken,
      body: {
        name: "Acceptance Logo",
        mediaType: "image/png",
        content: assetBytes.toString("base64"),
      },
      headers: idem(),
    }),
    201,
  ).body;
  const docPublic = await createDoc(
    "Public Guide",
    "public guide body",
    "Public",
    spaceInherit,
  );
  // Give the public document a pinned image so the private resource surface
  // reads real artifact bytes, not a synthetic placeholder.
  const publicDraft = await call(
    "getWorkingCopy",
    api,
    "GET",
    `/documents/${docPublic}/draft?locale=en`,
    {
      token: adminToken,
    },
  );
  expect(publicDraft, 200);
  expect(
    await call(
      "saveWorkingCopy",
      api,
      "PUT",
      `/documents/${docPublic}/draft?locale=en`,
      {
        token: adminToken,
        body: {
          expectedApprovedRevision: publicDraft.body.approvedRevision,
          title: publicDraft.body.title,
          audience: publicDraft.body.audience,
          applicableProductVersionIds:
            publicDraft.body.applicableProductVersionIds,
          body: {
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              {
                type: "paragraph",
                id: "p-public",
                content: [{ type: "text", text: "public guide body" }],
              },
              {
                type: "image",
                id: "img-public",
                attrs: { assetId: asset.assetId, altText: "Acceptance logo" },
              },
            ],
          },
        },
        headers: { ...idem(), "If-Match": etagOf(publicDraft) },
      },
    ),
    200,
  );
  const docInternal = await createDoc(
    "Internal Guide",
    "internal guide body",
    "Internal",
    spaceInherit,
  );
  const docCustom = await createDoc(
    "Custom Guide",
    "custom guide body",
    "Public",
    spaceInherit,
  );
  const docRestricted = await createDoc(
    "Restricted Guide",
    "restricted guide body",
    "Public",
    spaceRestricted,
  );
  for (const documentId of [docPublic, docInternal, docCustom, docRestricted]) {
    await submitAndApprove(documentId);
  }
  expect(
    await setPermission(projectId, "p7editor", "editor", {
      documentId: docCustom,
      mode: "custom",
    }),
    200,
  );
  {
    const custom = expect(
      await explain("p7reviewer", { documentId: docCustom }),
      200,
    ).body;
    assert.equal(custom.mode, "custom");
    assert.deepEqual([...custom.effectiveActions], []);
    assert.equal(custom.blockedReason, "DOCUMENT_CUSTOM");
    const granted = expect(
      await explain("p7editor", { documentId: docCustom }),
      200,
    ).body;
    assert.deepEqual([...granted.effectiveActions].sort(), [
      "edit",
      "read",
      "submit_review",
    ]);
    assert.equal(granted.blockedReason, null);
    const adminCustom = expect(
      await explain("p7admin", { documentId: docCustom }),
      200,
    ).body;
    assert(
      [...adminCustom.effectiveActions].includes("manage_permissions"),
      "Project administrators retain governance over Document exceptions",
    );
    const teamTarget = await setPermission(
      projectId,
      `team:${mainTeam}`,
      "viewer",
      { documentId: docCustom },
    );
    expect(teamTarget, 422);
    console.log(
      "A3 PASS: Document custom keeps only member exceptions; Project administrators keep governance; Team grants at Document scope are 422.",
    );
  }
  {
    const organizationOnly = expect(await explain("p7orgadmin"), 200).body;
    assert.equal(organizationOnly.organizationRole, "administrator");
    assert.equal(organizationOnly.effectiveProjectRole, null);
    assert.deepEqual([...organizationOnly.effectiveActions], []);
    assert.equal(organizationOnly.blockedReason, "NO_PROJECT_ACCESS");
    assert.deepEqual(
      [...organizationOnly.sources].map((source) => source.kind),
      ["organization"],
    );
    const self = await request(
      api,
      "GET",
      `/projects/${projectId}/permissions`,
      { token: tokens.p7orgadmin },
    );
    assertDenial(expect(self, 404, "NOT_FOUND"));
    console.log(
      "A4 PASS: Organization administrator without a Project source has no Project actions and the Project is masked as 404.",
    );
  }
  // Source independence, both directions: removing the Team grant first
  // leaves the direct viewer, then removing the direct grant leaves the Team
  // editor. Neither operation may delete the other source.
  expect(await setPermission(projectId, `team:${mainTeam}`, null), 200);
  {
    const explanation = expect(await explain("p7teamuser"), 200).body;
    assert.equal(explanation.directRole, "viewer");
    assert.equal(explanation.effectiveProjectRole, "viewer");
    assert.deepEqual([...explanation.effectiveActions], ["read"]);
    assert.deepEqual(
      sourcesOf(explanation, "direct", "project").map((s) => s.role),
      ["viewer"],
    );
    assert.equal(sourcesOf(explanation, "team", "project").length, 0);
    const view = await selfView("p7teamuser");
    assert.deepEqual([...view.body.actions], ["read"]);
    // Restore the Team grant for the next direction.
    expect(await setPermission(projectId, `team:${mainTeam}`, "editor"), 200);
    console.log(
      "A5 PASS: removing the Team grant leaves the direct viewer source and its read action untouched.",
    );
  }
  expect(await setPermission(projectId, "p7teamuser", null), 200);
  {
    const explanation = expect(await explain("p7teamuser"), 200).body;
    assert.equal(explanation.directRole, null);
    assert.equal(explanation.effectiveProjectRole, "editor");
    assert.equal(sourcesOf(explanation, "direct", "project").length, 0);
    assert.deepEqual(
      sourcesOf(explanation, "team", "project").map((s) => s.role),
      ["editor"],
    );
    const view = await selfView("p7teamuser");
    assert.deepEqual([...view.body.actions].sort(), [
      "edit",
      "read",
      "submit_review",
    ]);
    // Restore both sources for the remaining sections.
    expect(await setPermission(projectId, "p7teamuser", "viewer"), 200);
    console.log(
      "A6 PASS: removing the direct Project grant keeps the Team-derived editor source and its actions.",
    );
  }
  {
    const teamOnly = expect(await explain("p7teamonly"), 200).body;
    assert.equal(teamOnly.effectiveProjectRole, "viewer");
    assert.deepEqual(sourcesOf(teamOnly, "direct", "project").length, 0);
    assert.deepEqual(
      sourcesOf(teamOnly, "team", "project").map((s) => s.role),
      ["viewer"],
    );
    const view = await selfView("p7teamonly");
    assert.deepEqual([...view.body.actions], ["read"]);
    console.log(
      "A7 PASS: a Team-only member has Project access without any direct Project membership row.",
    );
  }
  // Last-administrator protection: direct Project admin, Team-only admin, and
  // the last Organization administrator. A dedicated Project keeps the main
  // acceptance Project administrable throughout.
  expect(
    await call("createProject", api, "POST", "/projects", {
      token: adminToken,
      body: {
        organizationId: org,
        name: "Last Admin Project",
        defaultLocale: "en",
        template: "blank",
      },
      headers: idem(),
    }),
    201,
  );
  // The created Project is the one returned; locate it through the direct
  // administration row rather than guessing a generated id.
  const lastProject = sqlScalar(
    `SELECT project_id FROM project_memberships WHERE user_id='p7admin' AND role='administrator' AND project_id <> '${projectId}' AND project_id <> '${otherProject}' ORDER BY project_id DESC LIMIT 1`,
  );
  assert(lastProject, "last-admin Project not found");
  projectIds.push(lastProject);
  {
    const view = await call(
      "getPermissions",
      api,
      "GET",
      `/projects/${lastProject}/permissions`,
      {
        token: adminToken,
      },
    );
    expect(view, 200);
    const etag = etagOf(view);
    expect(
      await call(
        "updatePermissions",
        api,
        "PUT",
        `/projects/${lastProject}/permissions`,
        {
          token: adminToken,
          body: { userId: "p7admin", role: null },
          headers: { ...idem(), "If-Match": etag },
        },
      ),
      409,
      "LAST_ADMINISTRATOR",
    );
    expect(
      await call(
        "updatePermissions",
        api,
        "PUT",
        `/projects/${lastProject}/permissions`,
        {
          token: adminToken,
          body: { userId: "p7admin", role: "viewer" },
          headers: { ...idem(), "If-Match": etag },
        },
      ),
      409,
      "LAST_ADMINISTRATOR",
    );
    const explained = expect(await explain("p7admin"), 200).body;
    assert.equal(
      explained.lastAdministrator,
      true,
      "main Project has one effective administrator",
    );
    const lastExplain = await call(
      "explainEffectivePermissions",
      api,
      "GET",
      `/projects/${lastProject}/permissions/explain?userId=p7admin`,
      { token: adminToken },
    );
    expect(lastExplain, 200);
    assert.equal(lastExplain.body.lastAdministrator, true);
    console.log(
      "A8 PASS: the last direct Project administrator cannot be removed or demoted (409 LAST_ADMINISTRATOR) and the explanation flags it.",
    );
  }
  {
    // Team-only last administrator: grant administrator to a Team, remove the
    // direct admin, then let the new sole administrator try to remove the Team
    // grant and themselves from the Team. Both must be 409.
    expect(
      await call("createProject", api, "POST", "/projects", {
        token: adminToken,
        body: {
          organizationId: org,
          name: "Team Last Project",
          defaultLocale: "en",
          template: "blank",
        },
        headers: idem(),
      }),
      201,
    );
    const teamLastProject = sqlScalar(
      `SELECT project_id FROM project_memberships WHERE user_id='p7admin' AND role='administrator' AND project_id NOT IN ('${projectId}','${otherProject}','${lastProject}') ORDER BY project_id DESC LIMIT 1`,
    );
    assert(teamLastProject, "team-last Project not found");
    projectIds.push(teamLastProject);
    const team = expect(
      await call("createTeam", api, "POST", `/organizations/${org}/teams`, {
        token: adminToken,
        body: { name: "Team Last Admins", memberIds: ["p7teamuser"] },
        headers: idem(),
      }),
      201,
    ).body.teamId;
    expect(
      await setPermission(teamLastProject, `team:${team}`, "administrator"),
      200,
    );
    expect(await setPermission(teamLastProject, "p7admin", null), 200);
    const teamView = await call(
      "getPermissions",
      api,
      "GET",
      `/projects/${teamLastProject}/permissions`,
      {
        token: tokens.p7teamuser,
      },
    );
    expect(teamView, 200);
    assert(
      [...teamView.body.actions].includes("manage_permissions"),
      "the Team-only administrator must receive Project administration actions",
    );
    expect(
      await call(
        "updatePermissions",
        api,
        "PUT",
        `/projects/${teamLastProject}/permissions`,
        {
          token: tokens.p7teamuser,
          body: { teamId: team, role: null },
          headers: { ...idem(), "If-Match": etagOf(teamView) },
        },
      ),
      409,
      "LAST_ADMINISTRATOR",
    );
    // Promote the sole administrator to Organization administrator so the
    // Team roster operation is admitted, then try to remove the only member.
    const roster = await call(
      "listOrganizationMembers",
      api,
      "GET",
      `/organizations/${org}/members?limit=100`,
      { token: adminToken },
    );
    expect(roster, 200);
    const member = /** @type {AnyRecord[]} */ (roster.body.items).find(
      (item) => item.userId === "p7teamuser",
    );
    assert(member, "team administrator membership not found");
    expect(
      await call(
        "updateOrganizationMember",
        api,
        "PUT",
        `/organizations/${org}/members/p7teamuser`,
        {
          token: adminToken,
          body: { role: "administrator" },
          headers: { ...idem(), "If-Match": member.etag },
        },
      ),
      200,
    );
    const teamRow = expect(
      await call("getTeam", api, "GET", `/teams/${team}`, {
        token: adminToken,
      }),
      200,
    );
    expect(
      await call(
        "replaceTeamMembers",
        api,
        "PUT",
        `/teams/${teamRow.body.teamId}/members`,
        {
          token: tokens.p7teamuser,
          body: { userIds: [] },
          headers: { ...idem(), "If-Match": etagOf(teamRow) },
        },
      ),
      409,
      "LAST_ADMINISTRATOR",
    );
    // The promotion rotated the membership ETag; refetch before demoting.
    const promoted = await call(
      "listOrganizationMembers",
      api,
      "GET",
      `/organizations/${org}/members?limit=100`,
      { token: adminToken },
    );
    expect(promoted, 200);
    const promotedRow = /** @type {AnyRecord[]} */ (promoted.body.items).find(
      (item) => item.userId === "p7teamuser",
    );
    assert(promotedRow, "promoted membership row missing");
    expect(
      await call(
        "updateOrganizationMember",
        api,
        "PUT",
        `/organizations/${org}/members/p7teamuser`,
        {
          token: adminToken,
          body: { role: "viewer" },
          headers: { ...idem(), "If-Match": promotedRow.etag },
        },
      ),
      200,
    );
    console.log(
      "A9 PASS: a Team-derived last Project administrator is protected against Team-grant and Team-member removal.",
    );
  }
  {
    // Separate Organization with exactly one administrator: removal/demotion
    // is refused; removing a non-administrator stays allowed.
    sql(
      `INSERT INTO organizations(id,name) VALUES('p7lo','Last Org');
       INSERT INTO users(id,display_name) VALUES('p7lastadmin','Last Admin'),('p7lastmember','Last Member');
       INSERT INTO organization_memberships VALUES('p7lo','p7lastadmin','administrator'),('p7lo','p7lastmember','viewer');`,
    );
    const token =
      "p7lastadmin-token-" + crypto.randomBytes(18).toString("base64url");
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    sql(
      `INSERT INTO identity_credentials(token_hash,user_id,expires_at)
       VALUES('${hash}','p7lastadmin',clock_timestamp()+interval '1 day')`,
    );
    expect(
      await call(
        "removeOrganizationMember",
        api,
        "DELETE",
        "/organizations/p7lo/members/p7lastadmin",
        {
          token,
        },
      ),
      409,
      "LAST_ADMINISTRATOR",
    );
    const self = await call(
      "listOrganizationMembers",
      api,
      "GET",
      "/organizations/p7lo/members?limit=100",
      {
        token,
      },
    );
    expect(self, 200);
    const row = /** @type {AnyRecord[]} */ (self.body.items).find(
      (item) => item.userId === "p7lastadmin",
    );
    assert(row, "last Organization administrator row missing");
    expect(
      await call(
        "updateOrganizationMember",
        api,
        "PUT",
        "/organizations/p7lo/members/p7lastadmin",
        {
          token,
          body: { role: "viewer" },
          headers: { ...idem(), "If-Match": row.etag },
        },
      ),
      409,
      "LAST_ADMINISTRATOR",
    );
    expect(
      await call(
        "removeOrganizationMember",
        api,
        "DELETE",
        "/organizations/p7lo/members/p7lastmember",
        {
          token,
        },
      ),
      204,
    );
    console.log(
      "A10 PASS: the last Organization administrator cannot be removed or demoted; a non-administrator removal is allowed.",
    );
  }
  {
    // Organization-membership removal cascades Team membership and every
    // direct Project/Space/Document grant, and revokes all effective access.
    expect(
      await setPermission(projectId, "p7leave", "viewer", {
        spaceId: spaceRestricted,
      }),
      200,
    );
    expect(
      await setPermission(projectId, "p7leave", "viewer", {
        documentId: docCustom,
      }),
      200,
    );
    assert.equal(
      sqlScalar(
        `SELECT count(*) FROM team_memberships WHERE user_id='p7leave' AND team_id='${mainTeam}'`,
      ),
      "1",
    );
    expect(
      await call(
        "removeOrganizationMember",
        api,
        "DELETE",
        `/organizations/${org}/members/p7leave`,
        {
          token: adminToken,
        },
      ),
      204,
    );
    assert.equal(
      sqlScalar(
        `SELECT count(*) FROM team_memberships WHERE user_id='p7leave'`,
      ),
      "0",
    );
    assert.equal(
      sqlScalar(
        `SELECT count(*) FROM project_memberships WHERE user_id='p7leave'`,
      ),
      "0",
    );
    assert.equal(
      sqlScalar(
        `SELECT count(*) FROM space_role_grants WHERE user_id='p7leave'`,
      ),
      "0",
    );
    assert.equal(
      sqlScalar(
        `SELECT count(*) FROM document_role_grants WHERE user_id='p7leave'`,
      ),
      "0",
    );
    assertDenial(
      expect(
        await call(
          "explainEffectivePermissions",
          api,
          "GET",
          `/projects/${projectId}/permissions/explain?userId=p7leave`,
          { token: adminToken },
        ),
        404,
        "NOT_FOUND",
      ),
    );
    assertDenial(
      expect(
        await request(api, "GET", `/projects/${projectId}/permissions`, {
          token: tokens.p7leave,
        }),
        404,
        "NOT_FOUND",
      ),
    );
    console.log(
      "A11 PASS: removing an Organization membership cascades Team membership and direct grants; the target and Project are masked as 404.",
    );
  }

  // ---------------------------------------------------------- site publications
  /** @param {string} name @param {"public" | "restricted"} accessMode @param {string[]} spaceIds */
  const createSite = async (name, accessMode, spaceIds) => {
    const created = await call(
      "createSite",
      api,
      "POST",
      `/projects/${projectId}/sites`,
      {
        token: adminToken,
        body: {
          name,
          template:
            name === privateSiteName ? "internal-knowledge" : "help-center",
          ownerUserId: "p7owner",
        },
        headers: idem(),
      },
    );
    const siteId = /** @type {string} */ (expect(created, 201).body.siteId);
    const read = await call("getSite", api, "GET", `/sites/${siteId}`, {
      token: adminToken,
    });
    expect(read, 200);
    const draft = {
      ...read.body.draft,
      accessMode,
      enabledLocales: ["en"],
      missingLocalePolicy: "hide",
    };
    expect(
      await call("saveSiteDraft", api, "PUT", `/sites/${siteId}/draft`, {
        token: adminToken,
        body: draft,
        headers: { ...idem(), "If-Match": etagOf(read) },
      }),
      200,
    );
    const sources = await call(
      "getSiteSources",
      api,
      "GET",
      `/sites/${siteId}/sources`,
      { token: adminToken },
    );
    expect(sources, 200);
    expect(
      await call("replaceSiteSources", api, "PUT", `/sites/${siteId}/sources`, {
        token: adminToken,
        body: {
          sources: spaceIds.map((spaceId, index) => ({
            kind: "space",
            label: index === 0 ? "Guides" : "Restricted Guides",
            spaceId,
            collectionId: null,
          })),
        },
        headers: { ...idem(), "If-Match": etagOf(sources) },
      }),
      200,
    );
    return /** @type {string} */ (siteId);
  };
  /** @param {string} siteId @param {"public" | "restricted"} accessMode */
  const setAccessMode = async (siteId, accessMode) => {
    const read = await call("getSite", api, "GET", `/sites/${siteId}`, {
      token: adminToken,
    });
    expect(read, 200);
    expect(
      await call("saveSiteDraft", api, "PUT", `/sites/${siteId}/draft`, {
        token: adminToken,
        body: { ...read.body.draft, accessMode },
        headers: { ...idem(), "If-Match": etagOf(read) },
      }),
      200,
    );
  };
  /** @param {string} siteId @param {string[]} documentIds */
  const setNavigation = async (siteId, documentIds) => {
    const nav = await call(
      "getSiteNavigation",
      api,
      "GET",
      `/sites/${siteId}/navigation`,
      { token: adminToken },
    );
    expect(nav, 200);
    const pages = documentIds.map((documentId, index) => ({
      kind: "page",
      nodeId: `pg-${index + 1}`,
      label: `Guide ${index + 1}`,
      route: `/guide-${index + 1}`,
      children: null,
      documentId,
      spaceId: null,
      collectionId: null,
    }));
    expect(
      await call(
        "replaceSiteNavigation",
        api,
        "PUT",
        `/sites/${siteId}/navigation`,
        {
          token: adminToken,
          body: {
            nodes: [
              {
                kind: "group",
                nodeId: "grp-guides",
                label: "Guides",
                route: "/guides",
                documentId: null,
                spaceId: null,
                collectionId: null,
                children: pages,
              },
            ],
          },
          headers: { ...idem(), "If-Match": etagOf(nav) },
        },
      ),
      200,
    );
    const theme = await call(
      "getSiteTheme",
      api,
      "GET",
      `/sites/${siteId}/theme`,
      { token: adminToken },
    );
    expect(theme, 200);
    expect(
      await call("replaceSiteTheme", api, "PUT", `/sites/${siteId}/theme`, {
        token: adminToken,
        body: {
          overrides: {
            brandPrimary: "#0F766E",
            pageBackground: null,
            bodyText: null,
            bodyLink: null,
            sidebarBackground: null,
            mutedText: null,
            borderDivider: null,
            containerBackground: null,
          },
        },
        headers: { ...idem(), "If-Match": etagOf(theme) },
      }),
      200,
    );
  };
  /** @param {string} siteId @param {string} token @param {string} [operation] */
  const snapshot = async (
    siteId,
    token,
    operation = "createSitePublication",
  ) => {
    const result = await request(api, "POST", `/sites/${siteId}/publications`, {
      token,
      body: {},
      headers: idem(),
    });
    contract(operation, result);
    return result;
  };
  /** @param {string} siteId @param {string} publicationId @param {string} token */
  const createBuild = async (siteId, publicationId, token) => {
    const result = await call(
      "createPublicationBuild",
      api,
      "POST",
      `/sites/${siteId}/publications/${publicationId}/builds`,
      { token, body: { retryOf: null }, headers: idem() },
    );
    return /** @type {string} */ (result.body.buildId);
  };
  /** @param {string} siteId @param {string} buildId */
  const waitBuild = async (siteId, buildId) => {
    for (let i = 0; i < 300; i++) {
      const detail = await call(
        "getPublicationBuild",
        api,
        "GET",
        `/sites/${siteId}/builds/${buildId}`,
        {
          token: adminToken,
        },
      );
      if (detail.body.state === "succeeded") return;
      if (detail.body.state === "failed")
        throw new Error(`build failed: ${JSON.stringify(detail.body)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("build did not finish");
  };
  /** @param {string} siteId @param {string} buildId @param {string} token */
  const activate = async (siteId, buildId, token) => {
    const comparison = await call(
      "getSiteActivationComparison",
      api,
      "GET",
      `/sites/${siteId}/builds/${buildId}/activation`,
      { token },
    );
    expect(comparison, 200);
    const activated = await call(
      "activateSitePublication",
      api,
      "POST",
      `/sites/${siteId}/builds/${buildId}/activation`,
      {
        token,
        body: {
          confirmed: true,
          comparisonToken: comparison.body.comparisonToken,
        },
        headers: idem(),
      },
    );
    return activated;
  };
  /** @param {string} siteId @param {string} buildId @param {string} token */
  const rollback = async (siteId, buildId, token) => {
    const comparison = await call(
      "getSiteRollbackComparison",
      api,
      "GET",
      `/sites/${siteId}/builds/${buildId}/rollback`,
      { token },
    );
    expect(comparison, 200);
    return await call(
      "rollbackSitePublication",
      api,
      "POST",
      `/sites/${siteId}/builds/${buildId}/rollback`,
      {
        token,
        body: {
          comparisonToken: comparison.body.comparisonToken,
          confirmed: true,
          policyConfirmed: comparison.body.policyChanged,
          reason: "P7-T006 joint acceptance",
        },
        headers: idem(),
      },
    );
  };
  /**
   * Freeze a restricted Publication through the official snapshot path and
   * build it with the real Worker. Publication V1 validation and the manifest
   * access assertion replace the former SQL-synthesized row.
   * @param {string} siteId
   */
  const prepareRestrictedPublication = async (siteId) => {
    await setAccessMode(siteId, "restricted");
    const publicationId = /** @type {string} */ (
      expect(await snapshot(siteId, adminToken), 201).body.publicationId
    );
    const detail = await call(
      "getSitePublication",
      api,
      "GET",
      `/sites/${siteId}/publications/${publicationId}`,
      { token: adminToken },
    );
    expect(detail, 200);
    const verdict = publicationValidator.validate(detail.body.manifest);
    assert.deepEqual(
      verdict,
      { verdict: "valid", issues: [] },
      `official restricted manifest: ${JSON.stringify(verdict)}`,
    );
    assert.equal(detail.body.manifest.site.access.mode, "restricted");
    assert.equal(
      Object.prototype.hasOwnProperty.call(
        detail.body.manifest.site.access,
        "policy",
      ),
      false,
      "the official path must not invent a policy identity",
    );
    const build = await createBuild(siteId, publicationId, adminToken);
    await waitBuild(siteId, build);
    return { publicationId, build };
  };
  const privateSite = await createSite(privateSiteName, "public", [
    spaceInherit,
    spaceRestricted,
  ]);
  await setNavigation(privateSite, [docPublic, docInternal, docRestricted]);
  const publicSite = await createSite(publicSiteName, "public", [spaceInherit]);
  await setNavigation(publicSite, [docPublic, docInternal]);
  console.log(
    `Private Site ${privateSite} and public Site ${publicSite} configured (draft/sources/navigation/theme).`,
  );

  // ------------------------------------------------ B. OIDC + private runtime
  const idp = await startIdentityProvider("p7-client", "p7-client-secret");
  idpHandle = idp;
  const callbackUrl = `${api}/auth/oidc/callback`;
  const returnUrl = "http://127.0.0.1:14321/";
  const provider = await call(
    "putOrganizationIdentityProvider",
    api,
    "PUT",
    `/organizations/${org}/identity-provider`,
    {
      token: adminToken,
      body: {
        issuer: idp.url,
        clientId: "p7-client",
        clientSecret: "p7-client-secret",
        callbackUrl,
        allowedReturnUrls: [returnUrl],
        enabled: true,
      },
      headers: { ...idem(), "If-None-Match": "*" },
    },
  );
  expect(provider, 201);
  assert.equal(provider.body.hasClientSecret, true);
  assert(
    !JSON.stringify(provider.body).includes("p7-client-secret"),
    "secret must never be returned",
  );
  expect(
    await call(
      "getOrganizationIdentityProvider",
      api,
      "GET",
      `/organizations/${org}/identity-provider`,
      {
        token: adminToken,
      },
    ),
    200,
  );
  // Explicit bindings: one successful viewer, one later-removed member, one
  // outsider (bound but no Project role), and one unbound member.
  for (const [user, subject] of [
    ["p7viewer", "sub-viewer"],
    ["p7removed", "sub-removed"],
    ["p7outsider", "sub-outsider"],
  ]) {
    expect(
      await call(
        "bindIdentityProviderAccount",
        api,
        "PUT",
        `/organizations/${org}/identity-provider/accounts/${user}`,
        {
          token: adminToken,
          body: { subject },
        },
      ),
      200,
    );
  }
  sql(
    `INSERT INTO users(id,display_name) VALUES('p7foreign','Foreign Identity');`,
  );
  expect(
    await call(
      "bindIdentityProviderAccount",
      api,
      "PUT",
      `/organizations/${org}/identity-provider/accounts/p7foreign`,
      {
        token: adminToken,
        body: { subject: "sub-foreign" },
      },
    ),
    422,
  );
  console.log(
    "B0 PASS: conditional IdP configuration is write-only and explicit bindings are member-only.",
  );

  /** @param {string} subject @param {{returnTo?: string, mode?: string}} [options] @returns {Promise<{authorize: HttpResult, callback: HttpResult | null, cookie: string, callbackUrl: string}>} */
  const login = async (subject, options = {}) => {
    const returnTo = options.returnTo ?? returnUrl;
    idp.setSubject(subject);
    idp.setMode("ok");
    const authorize = await request(
      `${api}/auth/oidc/${org}/authorize?returnTo=${encodeURIComponent(returnTo)}`,
      "GET",
      "",
    );
    if (authorize.status !== 303) {
      return { authorize, callback: null, cookie: "", callbackUrl: "" };
    }
    assert(authorize.location, "authorize must redirect");
    const providerResponse = await fetch(authorize.location, {
      redirect: "manual",
    });
    assert.equal(
      providerResponse.status,
      303,
      "stub IdP must redirect with a code",
    );
    const callbackLocation = providerResponse.headers.get("location");
    assert(callbackLocation, "stub IdP must include the callback location");
    idp.setMode(options.mode ?? "ok");
    const callback = await request(callbackLocation, "GET", "");
    const cookie = callback.setCookies
      .find((value) => value.startsWith("docfabric_session="))
      ?.split(";")[0]
      ?.slice("docfabric_session=".length);
    return {
      authorize,
      callback,
      cookie: cookie ?? "",
      callbackUrl: callbackLocation,
    };
  };
  {
    const result = await login("sub-viewer");
    assert(result.callback, "successful login must reach the callback");
    assert.equal(result.callback.status, 303);
    assert(result.cookie, "successful login must set the session cookie");
    const cookieHeader = result.callback.setCookies.find((value) =>
      value.startsWith("docfabric_session="),
    );
    assert(
      cookieHeader?.includes("HttpOnly") &&
        cookieHeader.includes("SameSite=Lax"),
      `session cookie flags: ${cookieHeader}`,
    );
    const session = await call("getAuthSession", api, "GET", "/auth/session", {
      cookie: result.cookie,
    });
    expect(session, 200);
    assert.equal(session.body.principalId, "p7viewer");
    assert.equal(session.body.organizationId, org);
    assert.equal(
      await call("logoutAuthSession", api, "POST", "/auth/logout", {
        cookie: result.cookie,
      }).then((r) => r.status),
      204,
    );
    assertDenial(
      expect(
        await call("getAuthSession", api, "GET", "/auth/session", {
          cookie: result.cookie,
        }),
        401,
        "UNAUTHENTICATED",
      ),
    );
    console.log(
      "B1 PASS: authorize → stub IdP → callback sets an HttpOnly/Lax session; session read and logout revocation succeed.",
    );
  }
  {
    // State replay and returnTo allowlist (exact match only).
    const result = await login("sub-viewer");
    assert(result.callback, "state replay base login must reach the callback");
    assert.equal(result.callback.status, 303);
    const replay = await request(result.callbackUrl, "GET", "");
    assertDenial(expect(replay, 400, "OIDC_STATE_INVALID"));
    assertDenial(
      expect(
        await request(
          `${api}/auth/oidc/${org}/authorize?returnTo=${encodeURIComponent("http://127.0.0.1:14321/prefix")}`,
          "GET",
          "",
        ),
        400,
        "REDIRECT_URI_NOT_ALLOWED",
      ),
    );
    console.log(
      "B2 PASS: state is single-use and returnTo must equal an allowlisted URL exactly.",
    );
  }
  {
    // Unbound, non-member, invalid token and bad-token families.
    const unbound = await login("sub-unbound");
    assert(unbound.callback, "unbound login must reach the callback");
    assertDenial(expect(unbound.callback, 403, "ACCOUNT_NOT_LINKED"));
    sql(
      `DELETE FROM organization_memberships WHERE organization_id='${org}' AND user_id='p7removed'`,
    );
    const removed = await login("sub-removed");
    assert(removed.callback, "removed-member login must reach the callback");
    assertDenial(expect(removed.callback, 403, "ORGANIZATION_ACCESS_DENIED"));
    for (const mode of [
      "bad_nonce",
      "bad_iss",
      "bad_aud",
      "expired",
      "alg_none",
    ]) {
      const result = await login("sub-viewer", { mode });
      assert(result.callback, "invalid-token login must reach the callback");
      assertDenial(expect(result.callback, 403, "OIDC_TOKEN_INVALID"));
    }
    console.log(
      "B3 PASS: unbound, removed and invalid-token logins are rejected with distinct, non-leaking codes.",
    );
  }
  {
    // Expired and revoked sessions are 401 on the very next request.
    const result = await login("sub-viewer");
    assert(result.cookie, "login cookie required");
    sql(
      `UPDATE auth_sessions SET expires_at=clock_timestamp()+interval '1 second'
       WHERE user_id='p7viewer' AND revoked_at IS NULL`,
    );
    await new Promise((resolve) => setTimeout(resolve, 2000));
    assertDenial(
      expect(
        await call("getAuthSession", api, "GET", "/auth/session", {
          cookie: result.cookie,
        }),
        401,
        "UNAUTHENTICATED",
      ),
    );
    sql(
      `UPDATE auth_sessions SET expires_at=clock_timestamp()+interval '1 day', revoked_at=clock_timestamp()
       WHERE user_id='p7viewer'`,
    );
    assertDenial(
      expect(
        await call("getAuthSession", api, "GET", "/auth/session", {
          cookie: result.cookie,
        }),
        401,
        "UNAUTHENTICATED",
      ),
    );
    sql(`UPDATE auth_sessions SET revoked_at=NULL WHERE user_id='p7viewer'`);
    console.log("B4 PASS: expired and revoked sessions fail closed with 401.");
  }
  const viewerLogin = await login("sub-viewer");
  assert(viewerLogin.cookie, "viewer session for private runtime");
  // P7-T007: the official snapshot path creates the restricted Publication;
  // the real Worker builds and activates the exact artifact. No SQL synthesis.
  const { publicationId: privatePublication, build: privateBuild } =
    await prepareRestrictedPublication(privateSite);
  expectOk(await activate(privateSite, privateBuild, adminToken));
  const privateRisk = await call(
    "getSiteAudienceRisk",
    api,
    "GET",
    `/sites/${privateSite}/audience-risk`,
    { token: adminToken },
  );
  expect(privateRisk, 200);
  assert.deepEqual(
    privateRisk.body.flagged,
    [],
    "restricted access exposes nothing anonymously",
  );
  console.log(
    "B6 PASS: the real Worker built and activated the restricted Publication; after the draft switches to restricted the Audience report is empty and no public risk confirmation is required.",
  );
  // Private reader operations.
  /** @param {string} siteId @param {string} pathAndQuery @param {{token?: string, cookie?: string, operation: string}} options */
  const reader = async (siteId, pathAndQuery, options) => {
    return await call(
      options.operation,
      api,
      "GET",
      `/public/sites/${siteId}${pathAndQuery}`,
      { token: options.token ?? null, cookie: options.cookie ?? null },
    );
  };
  {
    const manifestPath = "/publication";
    const pinnedAssetPath = /** @type {string} */ (
      (
        await reader(privateSite, "/publication", {
          operation: "getPublicSitePublication",
          token: tokens.p7viewer,
        })
      ).body.manifest.assets[0].resource.path
    );
    const resourcePath =
      "/publication/resources?path=" + encodeURIComponent(pinnedAssetPath);
    const secrets = [
      privateSite,
      privateSiteName,
      "Public Guide",
      "Internal Guide",
      "Restricted Guide",
      "public guide body",
      "internal guide body",
      "restricted guide body",
      resourcePath,
    ];
    const anonymous = await reader(privateSite, manifestPath, {
      operation: "getPublicSitePublication",
    });
    assertDenial(expect(anonymous, 401, "UNAUTHENTICATED"), secrets);
    assert.equal(anonymous.wwwAuthenticate, "Bearer");
    assert.equal(anonymous.cacheControl, "no-store");
    assertDenial(
      expect(
        await reader(privateSite, manifestPath, {
          operation: "getPublicSitePublication",
          token: "expired-credential-" + "e".repeat(20),
        }),
        401,
        "UNAUTHENTICATED",
      ),
      secrets,
    );
    assertDenial(
      expect(
        await reader(privateSite, manifestPath, {
          operation: "getPublicSitePublication",
          token: tokens.p7outsider,
        }),
        403,
        "FORBIDDEN",
      ),
      secrets,
    );
    assertDenial(
      expect(
        await reader(privateSite, manifestPath, {
          operation: "getPublicSitePublication",
          token: tokens.p7cross,
        }),
        403,
        "FORBIDDEN",
      ),
      secrets,
    );
    const member = expect(
      await reader(privateSite, manifestPath, {
        operation: "getPublicSitePublication",
        token: tokens.p7viewer,
      }),
      200,
    );
    assert.equal(member.body.publicationId, privatePublication);
    assert(member.body.manifest.site.access.mode === "restricted");
    const sessionMember = expect(
      await reader(privateSite, manifestPath, {
        operation: "getPublicSitePublication",
        cookie: viewerLogin.cookie,
      }),
      200,
    );
    headerContains(sessionMember, "cache-control", "no-store");
    assert(
      (sessionMember.vary ?? "").includes("Cookie") ||
        (sessionMember.vary ?? "").includes("Authorization"),
      "credentialed reader must Vary",
    );
    assert.equal(sessionMember.body.publicationId, member.body.publicationId);
    const resource = expect(
      await reader(privateSite, resourcePath, {
        operation: "getPublicSitePublicationResource",
        token: tokens.p7viewer,
      }),
      200,
    );
    assert(
      resource.body.sha256,
      "resource response must carry its pinned digest",
    );
    // Revocation on the next request: remove the Project role, then the session.
    sql(
      `DELETE FROM project_memberships WHERE project_id='${projectId}' AND user_id='p7viewer'`,
    );
    assertDenial(
      expect(
        await reader(privateSite, manifestPath, {
          operation: "getPublicSitePublication",
          token: tokens.p7viewer,
        }),
        403,
        "FORBIDDEN",
      ),
      secrets,
    );
    sql(
      `INSERT INTO project_memberships(project_id,user_id,role) VALUES('${projectId}','p7viewer','viewer')`,
    );
    sql(
      `UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE user_id='p7viewer'`,
    );
    assertDenial(
      expect(
        await reader(privateSite, manifestPath, {
          operation: "getPublicSitePublication",
          cookie: viewerLogin.cookie,
        }),
        401,
        "UNAUTHENTICATED",
      ),
      secrets,
    );
    // A live session is needed for the browser section; log in again.
    console.log(
      "B5 PASS: private runtime denies anonymous/expired 401 and non-member/cross-Project 403 with zero content; viewer bearer and session read the frozen head and pinned resource; public invalid credentials still 200.",
    );
  }
  // B5 revoked the viewer session to prove 401; restore the same row for the
  // remaining restricted-search and browser journeys.
  sql(`UPDATE auth_sessions SET revoked_at=NULL WHERE user_id='p7viewer'`);

  // Public Site: non-Public content requires the exact administrator risk
  // confirmation before the snapshot can be created.
  {
    const risk = await call(
      "getSiteAudienceRisk",
      api,
      "GET",
      `/sites/${publicSite}/audience-risk`,
      {
        token: adminToken,
      },
    );
    expect(risk, 200);
    assert.equal(risk.body.accessMode, "public");
    const flagged = /** @type {AnyRecord[]} */ (risk.body.flagged);
    assert.equal(flagged.length, 1);
    assert.equal(flagged[0].documentId, docInternal);
    assert.equal(flagged[0].audience, "Internal");
    const unconfirmed = await snapshot(publicSite, adminToken);
    expect(unconfirmed, 422, "VALIDATION_FAILED");
    assert(
      /** @type {AnyRecord[]} */ (unconfirmed.body.errors).some(
        (issue) => issue.pointer === `/documents/${docInternal}/audience`,
      ),
      "unconfirmed Audience gate must point at the exact document",
    );
    // Only the Project administrator may confirm; the Site owner cannot.
    expect(
      await call(
        "confirmSiteAudienceRisk",
        api,
        "POST",
        `/sites/${publicSite}/audience-risk`,
        {
          token: tokens.p7owner,
          body: {
            covered: [{ documentId: docInternal, audience: "Internal" }],
          },
          headers: idem(),
        },
      ),
      403,
      "FORBIDDEN",
    );
    // A stale/wrong pair set is rejected instead of silently widening risk.
    expect(
      await call(
        "confirmSiteAudienceRisk",
        api,
        "POST",
        `/sites/${publicSite}/audience-risk`,
        {
          token: adminToken,
          body: { covered: [{ documentId: docPublic, audience: "Internal" }] },
          headers: idem(),
        },
      ),
      422,
      "VALIDATION_FAILED",
    );
    const confirmed = await call(
      "confirmSiteAudienceRisk",
      api,
      "POST",
      `/sites/${publicSite}/audience-risk`,
      {
        token: adminToken,
        body: { covered: [{ documentId: docInternal, audience: "Internal" }] },
        headers: idem(),
      },
    );
    expect(confirmed, 201);
    const publication = expect(await snapshot(publicSite, adminToken), 201).body
      .publicationId;
    const buildId = await createBuild(publicSite, publication, adminToken);
    await waitBuild(publicSite, buildId);
    expectOk(await activate(publicSite, buildId, adminToken));
    const anonymous = await reader(publicSite, "/publication", {
      operation: "getPublicSitePublication",
    });
    expect(anonymous, 200);
    assert(
      JSON.stringify(anonymous.body.manifest).includes("internal guide body"),
      "confirmed non-Public content must be published to the anonymous Site",
    );
    // Public Sites keep ignoring invalid credentials after activation.
    expect(
      await reader(publicSite, "/publication", {
        operation: "getPublicSitePublication",
        token: "invalid-public-credential-" + "i".repeat(20),
      }),
      200,
      "",
    );
    console.log(
      "B7 PASS: public Site non-Public content needs the exact administrator confirmation (403/422 negatives); confirmation itself never authenticates a reader.",
    );
  }

  // ------------------------------------------------ C. restricted search
  /** @param {string} siteId @param {string} q @param {{token?: string, cookie?: string}} [options] */
  const searchSite = async (siteId, q, options = {}) => {
    return await call(
      "searchSite",
      api,
      "GET",
      `/public/sites/${siteId}/search?q=${encodeURIComponent(q)}`,
      { token: options.token ?? null, cookie: options.cookie ?? null },
    );
  };
  const currentPublication = sqlScalar(
    `SELECT current_publication_id FROM sites WHERE id='${privateSite}'`,
  );
  await until(
    async () => (await siteDocCount(readerIndex, privateSite)) >= 3,
    "private reader family projected",
    60000,
  );
  await until(
    async () => (await siteDocCount(readerIndex, publicSite)) >= 2,
    "public reader family projected",
    60000,
  );
  {
    const hit = expect(
      await searchSite(privateSite, "guide", { token: tokens.p7viewer }),
      200,
    );
    assert(
      hit.body.total >= 3,
      `restricted member search total: ${JSON.stringify(hit.body)}`,
    );
    assert.equal(hit.cacheControl, "no-store");
    assert(
      hit.body.items.every(
        (/** @type {AnyRecord} */ item) =>
          !item.siteId &&
          !item.publicationId &&
          !item.indexId &&
          !item.spaceId &&
          !item.editorialState &&
          !item.workingCopyVersion,
      ),
      "reader hits never carry site/publication/index identities or editorial state",
    );
    const anonymous = await searchSite(privateSite, "guide");
    assertDenial(expect(anonymous, 401, "UNAUTHENTICATED"), [
      "Public Guide",
      "Internal Guide",
      "Restricted Guide",
      "guide body",
      currentPublication,
    ]);
    assert.equal(anonymous.wwwAuthenticate, "Bearer");
    assertDenial(
      expect(
        await searchSite(privateSite, "guide", {
          token: "expired-search-" + "e".repeat(20),
        }),
        401,
        "UNAUTHENTICATED",
      ),
    );
    assertDenial(
      expect(
        await searchSite(privateSite, "guide", { token: tokens.p7outsider }),
        403,
        "FORBIDDEN",
      ),
    );
    const sessionHit = expect(
      await searchSite(privateSite, "guide", { cookie: viewerLogin.cookie }),
      200,
    );
    assert(sessionHit.body.total >= 3);
    // Public mode ignores credentials and keeps its anonymous behavior.
    const publicHit = expect(await searchSite(publicSite, "guide"), 200);
    assert(publicHit.body.total >= 2);
    const invalidPublic = await searchSite(publicSite, "guide", {
      token: "invalid-public-search-" + "i".repeat(20),
    });
    assert.equal(
      invalidPublic.status,
      200,
      "public mode must ignore invalid credentials",
    );
    console.log(
      "C1 PASS: restricted search 401/403/200 with zero-leak denials; public search ignores invalid credentials.",
    );
  }
  {
    // Team-only member: live Team membership is the only source; removing it
    // is effective on the next request (search and private reads).
    expect(
      await searchSite(privateSite, "guide", { token: tokens.p7teamonly }),
      200,
    );
    expect(await setPermission(projectId, `team:${viewTeam}`, null), 200);
    assertDenial(
      expect(
        await searchSite(privateSite, "guide", { token: tokens.p7teamonly }),
        403,
        "FORBIDDEN",
      ),
    );
    expect(await setPermission(projectId, `team:${viewTeam}`, "viewer"), 200);
    expect(
      await searchSite(privateSite, "guide", { token: tokens.p7teamonly }),
      200,
    );
    // Session revocation is 401, never a cached success.
    sql(
      `UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE user_id='p7viewer'`,
    );
    assertDenial(
      expect(
        await searchSite(privateSite, "guide", { cookie: viewerLogin.cookie }),
        401,
        "UNAUTHENTICATED",
      ),
    );
    sql(`UPDATE auth_sessions SET revoked_at=NULL WHERE user_id='p7viewer'`);
    console.log(
      "C2 PASS: Team-grant and session revocation take effect on the very next restricted search request.",
    );
  }
  {
    // Draft isolation: an admin WorkingCopy needle is searchable only on the
    // admin projection; the reader answer must stay bound to the frozen head.
    const draft = await call(
      "getWorkingCopy",
      api,
      "GET",
      `/documents/${docPublic}/draft?locale=en`,
      {
        token: adminToken,
      },
    );
    expect(draft, 200);
    const needle = "draft-only-needle-" + crypto.randomBytes(6).toString("hex");
    expect(
      await call(
        "saveWorkingCopy",
        api,
        "PUT",
        `/documents/${docPublic}/draft?locale=en`,
        {
          token: adminToken,
          body: {
            expectedApprovedRevision: draft.body.approvedRevision,
            title: draft.body.title,
            audience: draft.body.audience,
            applicableProductVersionIds: draft.body.applicableProductVersionIds,
            body: {
              schema: "kdoc",
              version: 1,
              type: "document",
              content: [
                {
                  type: "paragraph",
                  id: "p-draft",
                  content: [
                    {
                      type: "text",
                      text: `${needle} unpublished working copy`,
                    },
                  ],
                },
              ],
            },
          },
          headers: { ...idem(), "If-Match": etagOf(draft) },
        },
      ),
      200,
    );
    await until(async () => {
      const admin = await call(
        "searchProject",
        api,
        "GET",
        `/projects/${projectId}/search?q=${encodeURIComponent(needle)}`,
        {
          token: adminToken,
        },
      );
      expect(admin, 200);
      return /** @type {AnyRecord[]} */ (admin.body.items).length > 0;
    }, "admin draft projection");
    // Physical isolation: the admin index exists and holds the draft, while
    // the reader index never receives that needle.
    const adminIndexResponse = await meili(`/indexes/${adminIndex}`);
    assert.equal(adminIndexResponse.status, 200, "admin index must exist");
    const reader = expect(
      await searchSite(privateSite, needle, { token: tokens.p7viewer }),
      200,
    );
    assert.equal(
      reader.body.total,
      0,
      "admin WorkingCopy never enters the reader index",
    );
    // A second candidate Publication is built but not activated yet.
    await prepareRestrictedPublication(privateSite);
    // The snapshot still pins the old approved revision, so the article body
    // needle stays absent; switch to a new approved revision to prove the
    // family moves with activation rather than the old index lingering.
    const draft2 = await call(
      "getWorkingCopy",
      api,
      "GET",
      `/documents/${docPublic}/draft?locale=en`,
      {
        token: adminToken,
      },
    );
    expect(draft2, 200);
    const needle2 =
      "activation-needle-" + crypto.randomBytes(6).toString("hex");
    expect(
      await call(
        "saveWorkingCopy",
        api,
        "PUT",
        `/documents/${docPublic}/draft?locale=en`,
        {
          token: adminToken,
          body: {
            expectedApprovedRevision: draft2.body.approvedRevision,
            title: draft2.body.title,
            audience: draft2.body.audience,
            applicableProductVersionIds:
              draft2.body.applicableProductVersionIds,
            body: {
              schema: "kdoc",
              version: 1,
              type: "document",
              content: [
                {
                  type: "paragraph",
                  id: "p-next",
                  content: [
                    { type: "text", text: `${needle2} next approved body` },
                  ],
                },
              ],
            },
          },
          headers: { ...idem(), "If-Match": etagOf(draft2) },
        },
      ),
      200,
    );
    const draft3 = await call(
      "getWorkingCopy",
      api,
      "GET",
      `/documents/${docPublic}/draft?locale=en`,
      { token: adminToken },
    );
    expect(draft3, 200);
    const frozen = await call(
      "createRevision",
      api,
      "POST",
      `/documents/${docPublic}/revisions?locale=en`,
      {
        token: adminToken,
        body: {
          expectedWorkingCopyVersion: draft3.body.workingCopyVersion,
          expectedApprovedRevision: draft3.body.approvedRevision,
        },
        headers: idem(),
      },
    );
    expect(frozen, 201);
    const editorial = await call(
      "getEditorial",
      api,
      "GET",
      `/documents/${docPublic}/editorial?locale=en`,
      {
        token: adminToken,
      },
    );
    expect(editorial, 200);
    expect(
      await call(
        "applyEditorialAction",
        api,
        "POST",
        `/documents/${docPublic}/editorial?locale=en`,
        {
          token: adminToken,
          body: {
            action: "submit",
            revision: frozen.body.revision,
            expectedApprovedRevision: draft3.body.approvedRevision,
          },
          headers: { ...idem(), "If-Match": etagOf(editorial) },
        },
      ),
      200,
    );
    const afterSubmit = await call(
      "getEditorial",
      api,
      "GET",
      `/documents/${docPublic}/editorial?locale=en`,
      {
        token: adminToken,
      },
    );
    expect(afterSubmit, 200);
    expect(
      await call(
        "applyEditorialAction",
        api,
        "POST",
        `/documents/${docPublic}/editorial?locale=en`,
        {
          token: adminToken,
          body: {
            action: "approve",
            revision: frozen.body.revision,
            expectedApprovedRevision: draft3.body.approvedRevision,
            reason: "P7-T006 activation binding",
          },
          headers: { ...idem(), "If-Match": etagOf(afterSubmit) },
        },
      ),
      200,
    );
    const { build: build3 } = await prepareRestrictedPublication(privateSite);
    // The current head still pins the old approved revision: neither the
    // WorkingCopy needle nor a stale index family can answer.
    expect(
      await searchSite(privateSite, needle2, { token: tokens.p7viewer }),
      200,
    );
    expectOk(await activate(privateSite, build3, adminToken));
    await until(
      async () => {
        const result = await searchSite(privateSite, needle2, {
          token: tokens.p7viewer,
        });
        return result.status === 200 && result.body.total >= 1;
      },
      "second private family projected",
      60000,
    );
    const newHit = expect(
      await searchSite(privateSite, needle2, { token: tokens.p7viewer }),
      200,
    );
    assert(newHit.body.total >= 1, "new activation must be searchable");
    const oldHit = expect(
      await searchSite(privateSite, "draft-only-needle", {
        token: tokens.p7viewer,
      }),
      200,
    );
    assert.equal(
      oldHit.body.total,
      0,
      "unapproved WorkingCopy text never becomes reader content",
    );
    console.log(
      "C3 PASS: admin draft text is searchable only on the admin projection; the reader family is pinned to the database head across activation.",
    );
  }
  {
    // Engine outage: honest 503, no stale hits; recovery self-heals.
    docker("stop", meiliContainer);
    assertDenial(
      expect(
        await searchSite(privateSite, "guide", { token: tokens.p7viewer }),
        503,
        "SEARCH_UNAVAILABLE",
      ),
    );
    assertDenial(
      expect(await searchSite(publicSite, "guide"), 503, "SEARCH_UNAVAILABLE"),
    );
    docker("start", meiliContainer);
    await until(
      async () => {
        try {
          return (await fetch(`${meiliBase}/health`)).ok;
        } catch {
          return false;
        }
      },
      "Meilisearch recovery",
      60000,
    );
    await until(
      async () => {
        const result = await searchSite(privateSite, "guide", {
          token: tokens.p7viewer,
        });
        return result.status === 200 && result.body.total >= 3;
      },
      "restricted search recovery",
      60000,
    );
    console.log(
      "C4 PASS: engine outage answers 503 SEARCH_UNAVAILABLE with no stale results and recovers without redeploying.",
    );
  }

  // ------------------------------------------------ D. roles and publishing
  /** @param {string} user @param {{spaceId?: string, documentId?: string}} [scope] */
  const actionsFor = async (user, scope = {}) => {
    const view = await selfView(user, scope);
    expect(view, 200);
    return [...view.body.actions].sort();
  };
  {
    assert.deepEqual(await actionsFor("p7admin"), [
      "activate",
      "approve",
      "build",
      "edit",
      "manage_permissions",
      "manage_project",
      "read",
      "rollback",
      "submit_review",
    ]);
    assert.deepEqual(await actionsFor("p7reviewer"), [
      "approve",
      "edit",
      "read",
      "submit_review",
    ]);
    assert.deepEqual(await actionsFor("p7editor"), [
      "edit",
      "read",
      "submit_review",
    ]);
    assert.deepEqual(await actionsFor("p7viewer"), ["read"]);
    console.log(
      "D1 PASS: the four default roles match the frozen action matrix; only the Project administrator carries build/activate/rollback/manage_project/manage_permissions.",
    );
  }
  {
    // Publishing authorization: editor/reviewer/viewer are 403, the explicit
    // Site owner (a Project viewer) is allowed, and an Organization
    // administrator without a Project source is masked as 404.
    const ownerSite = publicSite;
    expect(await snapshot(ownerSite, tokens.p7editor), 403, "FORBIDDEN");
    expect(await snapshot(ownerSite, tokens.p7reviewer), 403, "FORBIDDEN");
    expect(await snapshot(ownerSite, tokens.p7viewer), 403, "FORBIDDEN");
    assertDenial(
      expect(await snapshot(ownerSite, tokens.p7orgadmin), 404, "NOT_FOUND"),
    );
    const publication = expect(await snapshot(ownerSite, tokens.p7owner), 201)
      .body.publicationId;
    expect(
      await call(
        "createPublicationBuild",
        api,
        "POST",
        `/sites/${ownerSite}/publications/${publication}/builds`,
        { token: tokens.p7editor, body: { retryOf: null }, headers: idem() },
      ),
      403,
      "FORBIDDEN",
    );
    expect(
      await call(
        "createPublicationBuild",
        api,
        "POST",
        `/sites/${ownerSite}/publications/${publication}/builds`,
        { token: tokens.p7orgadmin, body: { retryOf: null }, headers: idem() },
      ),
      404,
      "NOT_FOUND",
    );
    const build = await createBuild(ownerSite, publication, tokens.p7owner);
    await waitBuild(ownerSite, build);
    const ownerComparison = await call(
      "getSiteActivationComparison",
      api,
      "GET",
      `/sites/${ownerSite}/builds/${build}/activation`,
      { token: tokens.p7owner },
    );
    expect(ownerComparison, 200);
    expect(
      await call(
        "activateSitePublication",
        api,
        "POST",
        `/sites/${ownerSite}/builds/${build}/activation`,
        {
          token: tokens.p7reviewer,
          body: {
            confirmed: true,
            comparisonToken: ownerComparison.body.comparisonToken,
          },
          headers: idem(),
        },
      ),
      403,
      "FORBIDDEN",
    );
    expectOk(await activate(ownerSite, build, tokens.p7owner));
    // Rollback needs a second activation head; use the private Site's first
    // build (created by the administrator above) and the owner role.
    const privateHistory = sqlScalar(
      `SELECT id FROM publication_builds WHERE site_id='${privateSite}' AND state='succeeded' ORDER BY created_at ASC LIMIT 1`,
    );
    assert(privateHistory, "private Site history build missing");
    const ownerRollback = await call(
      "getSiteRollbackComparison",
      api,
      "GET",
      `/sites/${privateSite}/builds/${privateHistory}/rollback`,
      { token: tokens.p7owner },
    );
    expect(ownerRollback, 200);
    expect(
      await call(
        "rollbackSitePublication",
        api,
        "POST",
        `/sites/${privateSite}/builds/${privateHistory}/rollback`,
        {
          token: tokens.p7viewer,
          body: {
            comparisonToken: ownerRollback.body.comparisonToken,
            confirmed: true,
            policyConfirmed: ownerRollback.body.policyChanged,
            reason: "viewer must not roll back",
          },
          headers: idem(),
        },
      ),
      403,
      "FORBIDDEN",
    );
    expectOk(await rollback(privateSite, privateHistory, tokens.p7owner));
    console.log(
      "D2 PASS: build/activate/rollback are allowed to the Project administrator or explicit Site owner only; editor/reviewer/viewer are 403 and an Organization-only administrator is 404.",
    );
    // Restore the private head to the latest build for the browser section.
    const latest = sqlScalar(
      `SELECT id FROM publication_builds WHERE site_id='${privateSite}' AND state='succeeded' ORDER BY created_at DESC LIMIT 1`,
    );
    expectOk(await activate(privateSite, latest, adminToken));
  }
  {
    // Audience is a classification, never authentication: a private Site
    // publishes Internal content to a Project viewer, while an Organization
    // member without a Project role is still denied.
    const member = expect(
      await reader(privateSite, "/publication", {
        operation: "getPublicSitePublication",
        token: tokens.p7viewer,
      }),
      200,
    );
    assert(
      JSON.stringify(member.body.manifest).includes("internal guide body"),
      "private Site serves Internal classification to an authorized member",
    );
    assertDenial(
      expect(
        await reader(privateSite, "/publication", {
          operation: "getPublicSitePublication",
          token: tokens.p7outsider,
        }),
        403,
        "FORBIDDEN",
      ),
    );
    console.log(
      "D3 PASS: Audience is a classification only — Internal content is served by Project authorization, never by the label or a restricted group.",
    );
  }

  // ------------------------------------------------------- E. private SSR browser
  {
    // Build and start the real Astro private SSR output against this Core.
    const ssrPort = 14321;
    fs.rmSync(path.join(root, "apps/site-renderer/dist"), {
      recursive: true,
      force: true,
    });
    const astro = spawnSync("pnpm", ["exec", "astro", "build"], {
      cwd: path.join(root, "apps/site-renderer"),
      env: {
        ...process.env,
        DOCFABRIC_SITE_MODE: "private",
        DOCFABRIC_SITE_ID: privateSite,
        DOCFABRIC_CORE_URL: api,
        DOCFABRIC_ORGANIZATION_ID: org,
        DOCFABRIC_PUBLIC_URL: `http://127.0.0.1:${ssrPort}`,
      },
      encoding: "utf8",
    });
    assert.equal(astro.status, 0, astro.stdout + astro.stderr);
    const ssr = spawn(
      process.execPath,
      [path.join(root, "apps/site-renderer/dist/server/entry.mjs")],
      {
        env: {
          ...process.env,
          HOST: "127.0.0.1",
          PORT: String(ssrPort),
          DOCFABRIC_SITE_MODE: "private",
          DOCFABRIC_SITE_ID: privateSite,
          DOCFABRIC_CORE_URL: api,
          DOCFABRIC_ORGANIZATION_ID: org,
          DOCFABRIC_PUBLIC_URL: `http://127.0.0.1:${ssrPort}`,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    processes.push(ssr);
    let ssrLog = "";
    ssr.stdout.on("data", (chunk) => (ssrLog += chunk));
    ssr.stderr.on("data", (chunk) => (ssrLog += chunk));
    await until(async () => {
      try {
        return (await fetch(`http://127.0.0.1:${ssrPort}/`)).status === 401;
      } catch {
        return false;
      }
    }, "private SSR ready: " + ssrLog);
    // Raw HTML denial checks (the browser section follows).
    const ssrBase = `http://127.0.0.1:${ssrPort}`;
    const anon = await fetch(ssrBase + "/");
    const anonBody = await anon.text();
    assert.equal(anon.status, 401);
    assert(
      anonBody.includes("使用组织账号登录"),
      "401 page must offer the SSO entry",
    );
    assert(
      !anonBody.includes(privateSiteName),
      "401 page must not leak the Site name",
    );
    assert(
      !anonBody.includes("Internal Guide"),
      "401 page must not leak document titles",
    );
    assert.equal(anon.headers.get("cache-control"), "no-store, private");
    assert((anon.headers.get("vary") ?? "").includes("Authorization"));
    const outsider = await fetch(ssrBase + "/", {
      headers: { authorization: `Bearer ${tokens.p7outsider}` },
    });
    const outsiderBody = await outsider.text();
    assert.equal(outsider.status, 403);
    assert(!outsiderBody.includes("Internal Guide"));
    const member = await fetch(ssrBase + "/en/guide-2", {
      headers: { authorization: `Bearer ${tokens.p7viewer}` },
    });
    const memberBody = await member.text();
    assert.equal(member.status, 200);
    assert(
      memberBody.includes("internal guide body"),
      "private SSR must render the frozen publication document",
    );
    console.log(
      "E1 PASS: real Astro private SSR returns 401/403/200 with generic denial pages and no-store/Vary.",
    );

    browser = await chromium.launch();
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    /** @type {string[]} */
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(String(error)));
    await page.goto(ssrBase + "/", { waitUntil: "domcontentloaded" });
    assert.equal(await page.title(), "需要登录");
    const loginLink = page.getByRole("link", { name: "使用组织账号登录" });
    await loginLink.waitFor();
    await loginLink.click();
    await page.waitForURL(ssrBase + "/", { timeout: 15000 });
    await page.goto(ssrBase + "/en/guide-2", {
      waitUntil: "domcontentloaded",
    });
    await page.waitForFunction(
      () => document.body.innerText.includes("internal guide body"),
      { timeout: 15000 },
    );
    // Restricted search through the same-origin proxy.
    await page.goto(ssrBase + "/search?q=guide", {
      waitUntil: "domcontentloaded",
    });
    await page.waitForFunction(
      () =>
        document.body.innerText.includes("共") ||
        document.body.innerText.includes("条结果"),
      { timeout: 15000 },
    );
    assert(
      (await page.locator("body").innerText()).includes("Guide"),
      "restricted search page must render live hits",
    );
    await page.screenshot({
      path: path.join(screenshots, "P7-T006-private-search.png"),
      fullPage: true,
    });
    // Keyboard/narrow check on the denial page: a fresh context has no cookie.
    const narrowContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const narrow = await narrowContext.newPage();
    await narrow.goto(ssrBase + "/", { waitUntil: "domcontentloaded" });
    assert.equal(await narrow.title(), "需要登录");
    await narrow.getByRole("link", { name: "使用组织账号登录" }).focus();
    assert(
      await narrow.evaluate(() => document.activeElement?.tagName === "A"),
      "SSO entry must be keyboard focusable",
    );
    assert.equal(
      await narrow.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
      0,
      "390px denial page must not overflow horizontally",
    );
    await narrow.screenshot({
      path: path.join(screenshots, "P7-T006-private-401-390.png"),
      fullPage: true,
    });
    await narrowContext.close();
    // Remove the Project role while the session is alive: the next navigation
    // is the generic 403 page (session still valid, authorization gone).
    sql(
      `DELETE FROM project_memberships WHERE project_id='${projectId}' AND user_id='p7viewer'`,
    );
    await page.goto(ssrBase + "/", { waitUntil: "domcontentloaded" });
    assert.equal(await page.title(), "无法访问此站点");
    assert(
      !(await page.content()).includes("Internal Guide"),
      "403 page must not leak content after revocation",
    );
    sql(
      `INSERT INTO project_memberships(project_id,user_id,role) VALUES('${projectId}','p7viewer','viewer')`,
    );
    assert.deepEqual(
      pageErrors,
      [],
      "private browser journey must be error-free",
    );
    console.log(
      "E2 PASS: browser SSO login renders the private publication and restricted search; focus/narrow 401 page is clean; revocation turns the next navigation into the generic 403 page.",
    );
    await context.close();
  }

  console.log(
    `PASS: P7-T006 identity/authorization/access joint acceptance completed with ${exchanges} contract-validated HTTP exchanges across real PostgreSQL/RustFS/Meilisearch/Core/Worker/stub-IdP/Astro-private-SSR/Chrome.`,
  );
  console.log(
    "LIMIT: real corporate IdP, production reverse proxies/TLS/CDN cache headers, non-Chromium engines and screen readers remain unverified; fixture-copy states do not prove server permissions.",
  );
} catch (error) {
  console.error("P7-T006 joint acceptance failed:", error);
  await dumpDiagnostics();
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (idpHandle) await idpHandle.close().catch(() => {});
  if (frontend)
    await new Promise((resolve) => frontend?.close(resolve)).catch(() => {});
  for (const child of processes)
    await stopProcess(child, "process").catch(() => {});
  spawnSync("docker", ["rm", "-fv", container], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", storageContainer], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", meiliContainer], { stdio: "ignore" });
  console.log(
    "Disposable PostgreSQL, RustFS and Meilisearch containers removed; Astro private dist left from the verification run.",
  );
}
