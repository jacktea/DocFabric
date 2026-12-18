// P8-T033 container smoke: validates Core multi-replica compatibility with a real
// PgBouncer Transaction Pooling proxy (zero prepared statement conflicts and
// zero cross-request actor/session state leakage) and verifies physical role
// isolation between low-latency projection Workers and heavy slow Workers.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { startObjectStorage } from "./object-storage.mjs";

const POSTGRES_IMAGE =
  "postgres@sha256:3267c505060a0052e5aa6e5175a7b41ab6b04da2f8c4540fc6e98a37210aa2d3";
const PGBOUNCER_IMAGE =
  "edoburu/pgbouncer@sha256:377dec3c0e4a66a1077ec043e16a26ed5702a6d954011a7983a1457c2e070b1d";
const MEILI_IMAGE =
  "getmeili/meilisearch@sha256:ff546679970126f8822e15d1b6a06bfbff1f2ce2e43f810cfb5258012f92de5c";

const runTag = `${process.pid}-${randomBytes(3).toString("hex")}`;
const networkName = `docfabric-p8-t033-net-${runTag}`;
const pgContainer = `docfabric-p8-t033-pg-${runTag}`;
const pgbouncerContainer = `docfabric-p8-t033-pgb-${runTag}`;
const storageContainer = `docfabric-p8-t033-s3-${runTag}`;
const meiliContainer = `docfabric-p8-t033-meili-${runTag}`;

const dbName = "docfabric_scale_smoke";
const superUser = "postgres";
const superPassword = "super_" + randomBytes(12).toString("hex");
const appUser = "docfabric_app";
const appPassword = "app_" + randomBytes(12).toString("hex");
const meiliKey = "meili_" + randomBytes(12).toString("hex");
const rendererSecret = randomBytes(24).toString("hex");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p8-t033-"));
const serverBin = path.join(tempDir, "docfabric-server");
const workerBin = path.join(tempDir, "docfabric-worker");

/**
 * @typedef {{
 *   name: string,
 *   child: import("node:child_process").ChildProcess,
 *   getOutput: () => string,
 *   waitForExit: (timeoutMs?: number) => Promise<{ code: number | null, signal: NodeJS.Signals | null, output: string }>,
 * }} ManagedProcess
 */

/** @type {ManagedProcess[]} */
const managedProcesses = [];
/** @type {(() => Promise<void>)[]} */
const cleanups = [];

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

/**
 * @param {...string} args
 * @returns {string}
 */
function docker(...args) {
  return command("docker", args);
}

/**
 * @param {...string} args
 * @returns {boolean}
 */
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

/**
 * @returns {Promise<number>}
 */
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

/**
 * Validates identifiers interpolated into smoke SQL assertions (ULID/UUID/slug).
 * @param {string} value
 * @returns {string}
 */
function sqlSafeId(value) {
  assert.match(value, /^[A-Za-z0-9_-]+$/, `unsafe SQL identifier: ${value}`);
  return value;
}

/**
 * Queries PgBouncer admin database and returns parsed rows with header lookup.
 * @param {string} adminSQL
 * @returns {Array<Record<string, string>>}
 */
function pgbouncerAdminRows(adminSQL) {
  const out = command("docker", [
    "exec",
    "-i",
    "-e",
    `PGPASSWORD=${appPassword}`,
    pgContainer,
    "psql",
    "-X",
    "-A",
    "-F",
    "|",
    "-h",
    pgbouncerContainer,
    "-p",
    "6432",
    "-U",
    appUser,
    "-d",
    "pgbouncer",
    "-c",
    adminSQL,
  ]);
  const lines = out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.includes("|"));
  if (lines.length < 2) {
    return [];
  }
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
 * @param {string} sqlText
 * @param {{ database?: string, user?: string, password?: string, host?: string, port?: string }} [opts]
 * @returns {string}
 */
function psqlQuery(sqlText, opts = {}) {
  const targetDb = opts.database || dbName;
  const targetUser = opts.user || superUser;
  const targetPassword = opts.password || superPassword;
  const targetHost = opts.host || "";
  const args = [
    "exec",
    "-i",
    "-e",
    `PGPASSWORD=${targetPassword}`,
    pgContainer,
    "psql",
    "-X",
    "-t",
    "-A",
  ];
  if (targetHost) {
    args.push("-h", targetHost, "-p", opts.port || "6432");
  }
  args.push("-U", targetUser, "-d", targetDb, "-c", sqlText);
  return command("docker", args);
}

/**
 * @param {string} name
 * @param {string} bin
 * @param {string[]} args
 * @param {Record<string, string | undefined>} env
 * @returns {ManagedProcess}
 */
function startProcess(name, bin, args, env) {
  const cleanEnv = /** @type {NodeJS.ProcessEnv} */ ({
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
  });
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) {
      cleanEnv[k] = v;
    }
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
  managedProcesses.push(handle);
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
  const cleanEnv = /** @type {NodeJS.ProcessEnv} */ ({
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
  });
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) {
      cleanEnv[k] = v;
    }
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

/**
 * @param {string} baseUrl
 * @param {string} method
 * @param {string} apiPath
 * @param {{ token?: string, body?: unknown, headers?: Record<string, string> }} [opts]
 * @returns {Promise<{ status: number, headers: Headers, body: any, etag: string | null }>}
 */
async function requestJson(baseUrl, method, apiPath, opts = {}) {
  /** @type {Record<string, string>} */
  const headers = { accept: "application/json", ...(opts.headers || {}) };
  if (opts.token) {
    headers.authorization = `Bearer ${opts.token}`;
  }
  if (method === "POST" || method === "PUT" || method === "PATCH") {
    if (!headers["idempotency-key"] && !headers["Idempotency-Key"]) {
      headers["idempotency-key"] = randomBytes(16).toString("hex");
    }
  }
  /** @type {string | undefined} */
  let payload;
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(opts.body);
  }
  const response = await fetch(`${baseUrl}/api/v1${apiPath}`, {
    method,
    headers,
    body: payload,
  });
  const text = await response.text();
  /** @type {any} */
  let parsed = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  return {
    status: response.status,
    headers: response.headers,
    body: parsed,
    etag: response.headers.get("etag"),
  };
}

/**
 * @param {string} baseUrl
 * @param {string} method
 * @param {string} apiPath
 * @param {{ token?: string, body?: unknown, headers?: Record<string, string>, expectedStatus?: number }} [opts]
 * @returns {Promise<{ status: number, headers: Headers, body: any, etag: string | null }>}
 */
async function okJson(baseUrl, method, apiPath, opts = {}) {
  const res = await requestJson(baseUrl, method, apiPath, opts);
  if (opts.expectedStatus !== undefined) {
    assert.equal(
      res.status,
      opts.expectedStatus,
      `${method} ${baseUrl}${apiPath} status=${res.status}, want ${opts.expectedStatus}: ${JSON.stringify(res.body)}`,
    );
  } else {
    assert.ok(
      res.status >= 200 && res.status < 300,
      `${method} ${baseUrl}${apiPath} failed with ${res.status}: ${JSON.stringify(res.body)}`,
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
        id: "anchor-1",
        attrs: { level: 2 },
        content: [{ type: "text", text }],
      },
    ],
  };
}

/**
 * @param {string} baseUrl
 * @returns {Promise<void>}
 */
async function waitForServerReady(baseUrl) {
  await waitFor(`server ready at ${baseUrl}`, async () => {
    const h = await fetch(`${baseUrl}/healthz`);
    const r = await fetch(`${baseUrl}/readyz`);
    if (h.status === 200 && r.status === 200) {
      return true;
    }
    return null;
  });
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
  ]) {
    assert.ok(
      !lower.includes(forbidden),
      `${label} logs contained unexpected ${JSON.stringify(forbidden)}:\n${output}`,
    );
  }
}

async function main() {
  console.log(
    "1. Validating compose.scale.yaml overlay & building Go binaries...",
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
  const goBuildOpts = {
    env: { ...process.env, GOTOOLCHAIN: "local" },
  };
  command(
    "go",
    ["build", "-C", "backend", "-o", serverBin, "./cmd/server"],
    goBuildOpts,
  );
  command(
    "go",
    ["build", "-C", "backend", "-o", workerBin, "./cmd/worker"],
    goBuildOpts,
  );

  const oidcSecret = runOneShot(
    "gen-secret",
    serverBin,
    ["gen-secret"],
    {},
  ).stdout;
  assert.ok(oidcSecret.length > 0, "gen-secret must emit a key");

  console.log("2. Verifying fail-fast DB pool / role validation...");
  const dummyEnv = {
    PGHOST: "127.0.0.1",
    PGPORT: "5432",
    PGUSER: appUser,
    PGPASSWORD: appPassword,
    PGDATABASE: dbName,
    AWS_ENDPOINT_URL_S3: "http://127.0.0.1:9000",
    AWS_ACCESS_KEY_ID: "docfabric",
    AWS_SECRET_ACCESS_KEY: "secret",
    DOCFABRIC_S3_BUCKET: "docfabric",
    DOCFABRIC_MEILISEARCH_URL: "http://127.0.0.1:7700",
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_OIDC_SECRET_KEY: oidcSecret,
  };
  const failStmt = runOneShot("server-tx-cache-stmt", serverBin, [], {
    ...dummyEnv,
    DOCFABRIC_DB_POOL_MODE: "transaction",
    DOCFABRIC_DB_QUERY_EXEC_MODE: "cache_statement",
  });
  assert.notEqual(failStmt.status, 0);
  assert.match(failStmt.stderr, /cache_statement/i);

  const failAutoMig = runOneShot("server-tx-auto-migrate", serverBin, [], {
    ...dummyEnv,
    DOCFABRIC_DB_POOL_MODE: "transaction",
    DOCFABRIC_AUTO_MIGRATE: "true",
  });
  assert.notEqual(failAutoMig.status, 0);
  assert.match(failAutoMig.stderr, /DOCFABRIC_AUTO_MIGRATE/i);

  const failHeavyWorker = runOneShot("worker-heavy-tx", workerBin, [], {
    ...dummyEnv,
    DOCFABRIC_WORKER_ROLES: "heavy",
    DOCFABRIC_DB_POOL_MODE: "transaction",
  });
  assert.notEqual(failHeavyWorker.status, 0);
  assert.match(failHeavyWorker.stderr, /advisory|transaction/i);

  console.log(
    "3. Starting isolated PostgreSQL, PgBouncer, RustFS, and Meilisearch containers...",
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
    "max_connections=120",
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
  const pgHostPort = String(publishedPort(pgContainer, "5432/tcp"));

  console.log(
    "4. Applying forward migrations 0001..0013 and role-level PgBouncer timeouts...",
  );
  const migOut = runOneShot(
    "migrate",
    serverBin,
    ["migrate", "--ensure-app-role"],
    {
      PGHOST: "127.0.0.1",
      PGPORT: pgHostPort,
      PGUSER: superUser,
      PGPASSWORD: superPassword,
      PGDATABASE: dbName,
      POSTGRES_APP_USER: appUser,
      POSTGRES_APP_PASSWORD: appPassword,
    },
  );
  assert.equal(migOut.status, 0, `migrate failed: ${migOut.stderr}`);

  psqlQuery(`
    ALTER ROLE ${appUser} SET statement_timeout = '30s';
    ALTER ROLE ${appUser} SET lock_timeout = '10s';
    ALTER ROLE ${appUser} SET idle_in_transaction_session_timeout = '30s';
  `);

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
    "DEFAULT_POOL_SIZE=4",
    "-e",
    "MIN_POOL_SIZE=1",
    "-e",
    "RESERVE_POOL_SIZE=0",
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

  const pgbConfig = psqlQuery("SHOW CONFIG;", {
    database: "pgbouncer",
    user: appUser,
    password: appPassword,
    host: pgbouncerContainer,
    port: "6432",
  });
  assert.match(pgbConfig, /^pool_mode\|transaction\|/m);
  assert.match(pgbConfig, /^max_prepared_statements\|0\|/m);
  assert.match(pgbConfig, /^default_pool_size\|4\|/m);
  assert.match(pgbConfig, /^reserve_pool_size\|0\|/m);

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
    const res = await fetch(`${meiliUrl}/health`);
    return res.ok ? true : null;
  });

  const s3Env = {
    ...objectStorage.env,
    DOCFABRIC_S3_BUCKET: "docfabric-scale-smoke",
  };

  /** @type {Record<string, string>} */
  const sharedServerEnv = {
    PGUSER: appUser,
    PGPASSWORD: appPassword,
    PGDATABASE: dbName,
    ...s3Env,
    DOCFABRIC_MEILISEARCH_URL: meiliUrl,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_OIDC_SECRET_KEY: oidcSecret,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_RENDERER_PUBLIC_URL: "http://127.0.0.1:4321",
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
    DOCFABRIC_EXPORT_RETENTION: "24h",
  };

  console.log(
    "5. Verifying real-PgBouncer negative control & Worker role healthchecks...",
  );
  const negControlPort = await allocatePort();
  const negControl = runOneShot("server-session-vs-pgbouncer", serverBin, [], {
    ...sharedServerEnv,
    DOCFABRIC_SERVER_ADDR: `127.0.0.1:${negControlPort}`,
    PGHOST: "127.0.0.1",
    PGPORT: pgbouncerPort,
    DOCFABRIC_DB_POOL_MODE: "session",
  });
  assert.notEqual(
    negControl.status,
    0,
    "session-mode server against PgBouncer must fail fast",
  );
  assert.match(
    negControl.stderr + negControl.stdout,
    /statement_timeout|unsupported startup parameter/i,
  );

  const projHc = runOneShot(
    "worker-projection-hc",
    workerBin,
    ["healthcheck"],
    {
      DOCFABRIC_WORKER_ROLES: "projection",
      DOCFABRIC_DB_POOL_MODE: "transaction",
      DOCFABRIC_DB_QUERY_EXEC_MODE: "cache_describe",
      DOCFABRIC_DB_MIN_CONNS: "2",
      PGHOST: "127.0.0.1",
      PGPORT: pgbouncerPort,
      PGUSER: appUser,
      PGPASSWORD: appPassword,
      PGDATABASE: dbName,
      DOCFABRIC_MEILISEARCH_URL: meiliUrl,
      DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    },
  );
  assert.equal(
    projHc.status,
    0,
    `projection healthcheck failed: ${projHc.stderr}`,
  );

  const heavyHc = runOneShot("worker-heavy-hc", workerBin, ["healthcheck"], {
    DOCFABRIC_WORKER_ROLES: "heavy",
    DOCFABRIC_DB_POOL_MODE: "session",
    PGHOST: "127.0.0.1",
    PGPORT: pgHostPort,
    PGUSER: appUser,
    PGPASSWORD: appPassword,
    PGDATABASE: dbName,
    ...s3Env,
    DOCFABRIC_MEILISEARCH_URL: meiliUrl,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_OIDC_SECRET_KEY: oidcSecret,
  });
  assert.equal(
    heavyHc.status,
    0,
    `heavy healthcheck failed: ${heavyHc.stderr}`,
  );

  console.log(
    "6. Launching 2 Core replicas + PgBouncer + projection Worker (no S3) + heavy Worker...",
  );
  const port1 = await allocatePort();
  const port2 = await allocatePort();
  const server1Url = `http://127.0.0.1:${port1}`;
  const server2Url = `http://127.0.0.1:${port2}`;

  const server1 = startProcess("server-1", serverBin, [], {
    ...sharedServerEnv,
    DOCFABRIC_SERVER_ADDR: `127.0.0.1:${port1}`,
    PGHOST: "127.0.0.1",
    PGPORT: pgbouncerPort,
    DOCFABRIC_DB_POOL_MODE: "transaction",
    DOCFABRIC_DB_QUERY_EXEC_MODE: "cache_describe",
    DOCFABRIC_DB_MAX_CONNS: "12",
    DOCFABRIC_DB_MIN_CONNS: "2",
    DOCFABRIC_DB_MAX_CONN_LIFETIME_JITTER: "30s",
  });
  const server2 = startProcess("server-2", serverBin, [], {
    ...sharedServerEnv,
    DOCFABRIC_SERVER_ADDR: `127.0.0.1:${port2}`,
    PGHOST: "127.0.0.1",
    PGPORT: pgbouncerPort,
    DOCFABRIC_DB_POOL_MODE: "transaction",
    DOCFABRIC_DB_QUERY_EXEC_MODE: "cache_describe",
    DOCFABRIC_DB_MAX_CONNS: "12",
    DOCFABRIC_DB_MIN_CONNS: "2",
    DOCFABRIC_DB_MAX_CONN_LIFETIME_JITTER: "30s",
  });

  // Note: intentionally omit AWS_* / DOCFABRIC_S3_BUCKET to prove projection worker runs S3-free.
  const workerProjection = startProcess("worker-projection", workerBin, [], {
    DOCFABRIC_WORKER_ROLES: "projection",
    DOCFABRIC_DB_POOL_MODE: "transaction",
    DOCFABRIC_DB_QUERY_EXEC_MODE: "cache_describe",
    DOCFABRIC_DB_MAX_CONNS: "6",
    DOCFABRIC_DB_MIN_CONNS: "1",
    DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
    DOCFABRIC_WORKER_CONCURRENCY: "4",
    DOCFABRIC_WORKER_SEARCH_COALESCE_WINDOW: "100ms",
    PGHOST: "127.0.0.1",
    PGPORT: pgbouncerPort,
    PGUSER: appUser,
    PGPASSWORD: appPassword,
    PGDATABASE: dbName,
    PGAPPNAME: "docfabric-worker-projection",
    DOCFABRIC_MEILISEARCH_URL: meiliUrl,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
  });

  const workerHeavy = startProcess("worker-heavy", workerBin, [], {
    DOCFABRIC_WORKER_ROLES: "heavy",
    DOCFABRIC_DB_POOL_MODE: "session",
    DOCFABRIC_DB_MAX_CONNS: "8",
    DOCFABRIC_WORKER_POLL_INTERVAL: "150ms",
    DOCFABRIC_WORKER_CONCURRENCY: "2",
    PGHOST: "127.0.0.1",
    PGPORT: pgHostPort,
    PGUSER: appUser,
    PGPASSWORD: appPassword,
    PGDATABASE: dbName,
    PGAPPNAME: "docfabric-worker-heavy",
    ...s3Env,
    DOCFABRIC_MEILISEARCH_URL: meiliUrl,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_OIDC_SECRET_KEY: oidcSecret,
  });

  await Promise.all([
    waitForServerReady(server1Url),
    waitForServerReady(server2Url),
  ]);
  await waitFor("worker startup logs", async () => {
    const pOut = workerProjection.getOutput();
    const hOut = workerHeavy.getOutput();
    return pOut.includes("worker started") && hOut.includes("worker started")
      ? true
      : null;
  });

  assert.match(
    workerProjection.getOutput(),
    /roles=\[projection\]|"roles":\["projection"\]/,
  );
  assert.match(
    workerProjection.getOutput(),
    /"db_pool_mode":"transaction"|db_pool_mode=transaction/,
  );
  assert.match(
    workerHeavy.getOutput(),
    /"db_pool_mode":"session"|db_pool_mode=session/,
  );

  console.log("7. Bootstrapping multi-actor RBAC fixture across PgBouncer...");
  const bootRaw = runOneShot(
    "bootstrap-admin",
    serverBin,
    [
      "bootstrap-admin",
      "--user-id",
      "u_admin_a",
      "--organization-id",
      "org_scale_smoke",
      "--display-name",
      "Scale Admin A",
      "--organization-name",
      "Scale Smoke Org",
    ],
    {
      PGHOST: "127.0.0.1",
      PGPORT: pgbouncerPort,
      PGUSER: appUser,
      PGPASSWORD: appPassword,
      PGDATABASE: dbName,
    },
  );
  assert.equal(bootRaw.status, 0, `bootstrap-admin failed: ${bootRaw.stderr}`);
  const bootJson = JSON.parse(bootRaw.stdout);
  /** @type {string} */
  const orgId = bootJson.organizationId;
  /** @type {string} */
  const adminUserId = bootJson.principalId;
  /** @type {string} */
  const adminToken = bootJson.bearerToken;

  const editorMember = await okJson(
    server1Url,
    "POST",
    `/organizations/${orgId}/members`,
    {
      token: adminToken,
      expectedStatus: 201,
      body: {
        email: "editor-b@example.invalid",
        displayName: "Scale Editor B",
        initialPassword: "P8T033EditorPass!",
        role: "viewer",
      },
    },
  );
  /** @type {string} */
  const editorUserId = editorMember.body.userId;
  const editorTokRes = await okJson(
    server2Url,
    "POST",
    `/organizations/${orgId}/api-tokens`,
    {
      token: adminToken,
      expectedStatus: 201,
      body: { name: "editor-b-token", userId: editorUserId, expiresInDays: 7 },
    },
  );
  /** @type {string} */
  const editorToken = editorTokRes.body.token;

  const viewerMember = await okJson(
    server2Url,
    "POST",
    `/organizations/${orgId}/members`,
    {
      token: adminToken,
      expectedStatus: 201,
      body: {
        email: "viewer-c@example.invalid",
        displayName: "Scale Viewer C",
        initialPassword: "P8T033ViewerPass!",
        role: "viewer",
      },
    },
  );
  /** @type {string} */
  const viewerUserId = viewerMember.body.userId;
  const viewerTokRes = await okJson(
    server1Url,
    "POST",
    `/organizations/${orgId}/api-tokens`,
    {
      token: adminToken,
      expectedStatus: 201,
      body: { name: "viewer-c-token", userId: viewerUserId, expiresInDays: 7 },
    },
  );
  /** @type {string} */
  const viewerToken = viewerTokRes.body.token;

  const projectRes = await okJson(server1Url, "POST", "/projects", {
    token: adminToken,
    expectedStatus: 201,
    body: {
      organizationId: orgId,
      name: "Scale Smoke Project",
      defaultLocale: "en",
    },
  });
  /** @type {string} */
  const projectId = projectRes.body.projectId;

  const perms1 = await okJson(
    server2Url,
    "GET",
    `/projects/${projectId}/permissions`,
    {
      token: adminToken,
    },
  );
  assert.ok(perms1.etag);
  const perms2 = await okJson(
    server1Url,
    "PUT",
    `/projects/${projectId}/permissions`,
    {
      token: adminToken,
      headers: { "if-match": perms1.etag },
      body: { userId: editorUserId, role: "editor" },
    },
  );
  assert.ok(perms2.etag);
  await okJson(server2Url, "PUT", `/projects/${projectId}/permissions`, {
    token: adminToken,
    headers: { "if-match": perms2.etag },
    body: { userId: viewerUserId, role: "viewer" },
  });

  const spaceRes = await okJson(
    server2Url,
    "POST",
    `/projects/${projectId}/spaces`,
    {
      token: adminToken,
      expectedStatus: 201,
      body: { name: "Scale Smoke Space" },
    },
  );
  /** @type {string} */
  const spaceId = spaceRes.body.spaceId;

  /** @type {string[]} */
  const docIds = [];
  for (let i = 0; i < 16; i++) {
    const targetUrl = i % 2 === 0 ? server1Url : server2Url;
    const docRes = await okJson(
      targetUrl,
      "POST",
      `/spaces/${spaceId}/documents`,
      {
        token: adminToken,
        expectedStatus: 201,
        body: {
          locale: "en",
          title: `Scale Doc ${i} Seed`,
          audience: "Public",
          body: kdoc(`Initial seed body ${i}`),
        },
      },
    );
    docIds.push(docRes.body.documentId);
  }

  const siteRes = await okJson(
    server1Url,
    "POST",
    `/projects/${projectId}/sites`,
    {
      token: adminToken,
      expectedStatus: 201,
      body: {
        name: "Scale Smoke Site",
        template: "help-center",
        ownerUserId: adminUserId,
      },
    },
  );
  /** @type {string} */
  const siteId = siteRes.body.siteId;
  const siteRead = await okJson(server2Url, "GET", `/sites/${siteId}`, {
    token: adminToken,
  });
  assert.ok(siteRead.etag);
  const siteDraft = {
    ...siteRead.body.draft,
    accessMode: "public",
    enabledLocales: ["en"],
    missingLocalePolicy: "hide",
  };
  await okJson(server1Url, "PUT", `/sites/${siteId}/draft`, {
    token: adminToken,
    headers: { "if-match": siteRead.etag },
    body: siteDraft,
  });
  const siteSources = await okJson(
    server2Url,
    "GET",
    `/sites/${siteId}/sources`,
    {
      token: adminToken,
    },
  );
  assert.ok(siteSources.etag);
  await okJson(server1Url, "PUT", `/sites/${siteId}/sources`, {
    token: adminToken,
    headers: { "if-match": siteSources.etag },
    body: {
      sources: [{ kind: "space", label: "Space", spaceId, rootNodeId: null }],
    },
  });

  const safeProjectId = sqlSafeId(projectId);
  const seedEventRaw = psqlQuery(
    `SELECT event_id FROM core_change_audit WHERE project_id = '${safeProjectId}';`,
  );
  const seedEventIds = seedEventRaw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map(sqlSafeId);

  console.log(
    "8. Running 16 concurrent multi-replica draft+governance+auth workers over PgBouncer...",
  );
  let stopMonitoring = false;
  let maxPgBouncerBackendConns = 0;
  let samples = 0;

  const monitorPromise = (async () => {
    while (!stopMonitoring) {
      const pgbConnsStr = psqlQuery(`
        SELECT count(*)::int FROM pg_stat_activity
        WHERE usename = '${appUser}'
          AND COALESCE(application_name, '') <> 'docfabric-worker-heavy';
      `);
      const pgbConns = Number(pgbConnsStr);
      assert.ok(
        Number.isFinite(pgbConns),
        `invalid pgbouncer count: ${pgbConnsStr}`,
      );
      if (pgbConns > maxPgBouncerBackendConns) {
        maxPgBouncerBackendConns = pgbConns;
      }
      samples++;
      await sleep(40);
    }
  })();

  /** @type {string[]} */
  const finalSearchTokens = new Array(docIds.length);
  const urls = [server1Url, server2Url];

  try {
    await Promise.all(
      docIds.map(async (docId, docIdx) => {
        const isAdminGroup = docIdx < 8;
        const actorToken = isAdminGroup ? adminToken : editorToken;
        const actorUserId = isAdminGroup ? adminUserId : editorUserId;

        for (let round = 0; round < 4; round++) {
          const baseUrl = urls[(docIdx + round) % 2];
          const altUrl = urls[(docIdx + round + 1) % 2];

          const draft = await okJson(
            baseUrl,
            "GET",
            `/documents/${docId}/draft?locale=en`,
            {
              token: actorToken,
            },
          );
          assert.ok(draft.etag, `missing ETag on draft GET ${docId}`);

          const token = `p8t033d${docIdx}r${round}x${randomBytes(3).toString("hex")}`;
          const saved = await okJson(
            altUrl,
            "PUT",
            `/documents/${docId}/draft?locale=en`,
            {
              token: actorToken,
              headers: { "if-match": draft.etag },
              body: {
                expectedApprovedRevision: draft.body.approvedRevision,
                title: `Scale Doc ${docIdx} ${token}`,
                audience: "Public",
                body: kdoc(`Round ${round} content token ${token}`),
              },
            },
          );
          if (round === 3) {
            finalSearchTokens[docIdx] = token;
          }

          const govEtag = saved.headers.get("x-document-governance-etag");
          assert.ok(
            govEtag,
            `missing X-Document-Governance-ETag on draft PUT ${docId}`,
          );

          const reviewDate = round % 2 === 0 ? "2027-03-01" : "2027-03-02";
          await okJson(baseUrl, "PUT", `/documents/${docId}/governance`, {
            token: actorToken,
            headers: { "if-match": govEtag },
            body: {
              ownerUserId: actorUserId,
              reviewDate,
              expirationDate: null,
            },
          });

          // Interleave unauthenticated (401) and insufficient-permission (403) traffic across replicas.
          const anon = await requestJson(
            altUrl,
            "GET",
            `/projects/${projectId}`,
          );
          assert.equal(
            anon.status,
            401,
            `expected 401 for anonymous request, got ${anon.status}`,
          );

          const forbidden = await requestJson(
            baseUrl,
            "PUT",
            `/documents/${docId}/draft?locale=en`,
            {
              token: viewerToken,
              headers: { "if-match": saved.etag || draft.etag },
              body: {
                expectedApprovedRevision: saved.body.approvedRevision,
                title: "Unauthorized Edit",
                audience: "Public",
                body: kdoc("Should be forbidden"),
              },
            },
          );
          assert.equal(
            forbidden.status,
            403,
            `expected 403 for viewer PUT /draft, got ${forbidden.status}`,
          );
        }
      }),
    );
  } finally {
    stopMonitoring = true;
    await monitorPromise;
  }

  const statsRows = pgbouncerAdminRows("SHOW STATS;");
  const appStats = statsRows.find((row) => row.database === dbName);
  assert.ok(appStats, `expected SHOW STATS row for ${dbName}`);
  const totalXacts = Number(appStats.total_xact_count || "0");
  console.log(
    `   sampled=${samples} maxPgBouncerBackendConns=${maxPgBouncerBackendConns} pgbouncerTotalXacts=${totalXacts}`,
  );
  assert.ok(
    maxPgBouncerBackendConns >= 1,
    "expected active PgBouncer backend connections",
  );
  assert.ok(
    maxPgBouncerBackendConns <= 4,
    `PgBouncer DEFAULT_POOL_SIZE=4 exceeded: observed ${maxPgBouncerBackendConns}`,
  );
  assert.ok(
    totalXacts >= 192,
    `expected >= 192 PgBouncer transactions processed, got ${totalXacts}`,
  );

  // Check zero cross-request actor leakage via core_change_audit joined with outbox_events.
  const seedListSQL =
    seedEventIds.length > 0
      ? `AND cca.event_id NOT IN (${seedEventIds.map((id) => `'${id}'`).join(",")})`
      : "";
  const auditRowsRaw = psqlQuery(`
    SELECT oe.aggregate_id || '|' || cca.actor_id || '|' || cca.operation
    FROM core_change_audit cca
    JOIN outbox_events oe ON oe.id = cca.event_id
    WHERE cca.project_id = '${safeProjectId}'
      ${seedListSQL};
  `);
  const auditRows = auditRowsRaw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [aggregateId, actorId, operation] = line.split("|");
      return { aggregateId, actorId, operation };
    });

  const stormDocSet = new Set(docIds);
  const stormAuditRows = auditRows.filter((row) =>
    stormDocSet.has(row.aggregateId),
  );
  assert.equal(
    stormAuditRows.length,
    192,
    `expected 192 storm audit rows (16 docs * 4 rounds * 3 trigger events), got ${stormAuditRows.length}`,
  );
  for (const row of stormAuditRows) {
    const idx = docIds.indexOf(row.aggregateId);
    const wantActor = idx < 8 ? adminUserId : editorUserId;
    assert.equal(
      row.actorId,
      wantActor,
      `actor leak on doc=${row.aggregateId} op=${row.operation}: got ${row.actorId}, want ${wantActor}`,
    );
    assert.notEqual(
      row.actorId,
      viewerUserId,
      "rejected viewer must never appear in audit",
    );
  }

  console.log(
    "9. Verifying fast projection convergence & heavy Publication/Export worker isolation...",
  );
  await Promise.all(
    docIds.map((docId, idx) =>
      waitFor(
        `search convergence doc ${idx}`,
        async () => {
          const url = idx % 2 === 0 ? server1Url : server2Url;
          const res = await okJson(
            url,
            "GET",
            `/projects/${projectId}/search?q=${encodeURIComponent(finalSearchTokens[idx])}`,
            { token: adminToken },
          );
          const items =
            /** @type {Array<{ kind?: string, documentId?: string }>} */ (
              res.body.items || []
            );
          const matched = items.find(
            (item) => item.kind === "document" && item.documentId === docId,
          );
          return matched ? true : null;
        },
        30000,
        200,
      ),
    ),
  );

  // Freeze -> submit -> approve doc 0, then trigger Publication Build (handled by worker-heavy).
  const doc0Draft = await okJson(
    server1Url,
    "GET",
    `/documents/${docIds[0]}/draft?locale=en`,
    {
      token: adminToken,
    },
  );
  const frozen = await okJson(
    server2Url,
    "POST",
    `/documents/${docIds[0]}/revisions?locale=en`,
    {
      token: adminToken,
      expectedStatus: 201,
      body: {
        expectedWorkingCopyVersion: doc0Draft.body.workingCopyVersion,
        expectedApprovedRevision: doc0Draft.body.approvedRevision,
      },
    },
  );
  const ed1 = await okJson(
    server1Url,
    "GET",
    `/documents/${docIds[0]}/editorial?locale=en`,
    {
      token: adminToken,
    },
  );
  assert.ok(ed1.etag);
  await okJson(
    server2Url,
    "POST",
    `/documents/${docIds[0]}/editorial?locale=en`,
    {
      token: adminToken,
      headers: { "if-match": ed1.etag },
      body: {
        action: "submit",
        revision: frozen.body.revision,
        expectedApprovedRevision: ed1.body.approvedRevision,
      },
    },
  );
  const ed2 = await okJson(
    server1Url,
    "GET",
    `/documents/${docIds[0]}/editorial?locale=en`,
    {
      token: adminToken,
    },
  );
  assert.ok(ed2.etag);
  await okJson(
    server2Url,
    "POST",
    `/documents/${docIds[0]}/editorial?locale=en`,
    {
      token: adminToken,
      headers: { "if-match": ed2.etag },
      body: {
        action: "approve",
        revision: frozen.body.revision,
        expectedApprovedRevision: ed2.body.approvedRevision,
        reason: "P8-T033 heavy worker publication smoke",
      },
    },
  );

  const pubRes = await okJson(
    server1Url,
    "POST",
    `/sites/${siteId}/publications`,
    {
      token: adminToken,
      expectedStatus: 201,
      body: {},
    },
  );
  const buildQueued = await okJson(
    server2Url,
    "POST",
    `/sites/${siteId}/publications/${pubRes.body.publicationId}/builds`,
    { token: adminToken, expectedStatus: 201, body: { retryOf: null } },
  );
  /** @type {string} */
  const buildId = buildQueued.body.buildId;
  await waitFor(
    `publication build ${buildId}`,
    async () => {
      const detail = await okJson(
        server1Url,
        "GET",
        `/sites/${siteId}/builds/${buildId}`,
        {
          token: adminToken,
        },
      );
      assert.notEqual(
        detail.body.state,
        "failed",
        `publication build failed: ${JSON.stringify(detail.body)}`,
      );
      return detail.body.state === "succeeded" ? detail.body : null;
    },
    45000,
    250,
  );

  // Trigger Space markdown_zip export job (handled by worker-heavy with RustFS).
  const exportQueued = await okJson(
    server2Url,
    "POST",
    `/spaces/${spaceId}/export-jobs`,
    {
      token: adminToken,
      expectedStatus: 202,
      body: {
        format: "markdown_zip",
        locale: "en",
        contentMode: "latest_draft",
        rootNodeId: null,
        pdfOptions: null,
      },
    },
  );
  /** @type {string} */
  const jobId = exportQueued.body.jobId;
  await waitFor(
    `export job ${jobId}`,
    async () => {
      const detail = await okJson(
        server1Url,
        "GET",
        `/transfer-jobs/${jobId}`,
        {
          token: adminToken,
        },
      );
      assert.notEqual(
        detail.body.status,
        "failed",
        `export job failed: ${JSON.stringify(detail.body)}`,
      );
      return detail.body.status === "succeeded" ? detail.body : null;
    },
    45000,
    250,
  );

  await waitFor("all outbox events processed", async () => {
    const remaining = Number(
      psqlQuery(
        `SELECT count(*)::int FROM outbox_events WHERE project_id = '${safeProjectId}' AND processed_at IS NULL;`,
      ),
    );
    return remaining === 0 ? true : null;
  });
  const errorEvents = Number(
    psqlQuery(
      `SELECT count(*)::int FROM outbox_events WHERE project_id = '${safeProjectId}' AND last_error IS NOT NULL;`,
    ),
  );
  assert.equal(errorEvents, 0, `expected 0 outbox errors, got ${errorEvents}`);

  // Query exact outbox event IDs for publication_build and transfer.job.v1 and
  // confirm fast projection worker never claimed them while worker-heavy did.
  const heavyEventRows = psqlQuery(`
    SELECT id || '|' || event_type || '|' || COALESCE(payload->'target'->>'kind', '')
    FROM outbox_events
    WHERE project_id = '${safeProjectId}'
      AND (
        event_type = 'transfer.job.v1'
        OR (
          event_type = 'core.change.v1'
          AND payload->'target'->>'kind' = 'publication_build'
          AND payload->>'operation' = 'publication-build-create'
          AND payload->>'change' = 'created'
        )
      );
  `)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [id, eventType, targetKind] = line.split("|");
      return { id, eventType, targetKind };
    });

  const pubBuildEvent = heavyEventRows.find(
    (row) => row.targetKind === "publication_build",
  );
  const transferEvent = heavyEventRows.find(
    (row) => row.eventType === "transfer.job.v1",
  );
  assert.ok(pubBuildEvent, "expected publication_build outbox event");
  assert.ok(transferEvent, "expected transfer.job.v1 outbox event");

  const projOut = workerProjection.getOutput();
  const heavyOut = workerHeavy.getOutput();
  assert.ok(
    !projOut.includes(pubBuildEvent.id) &&
      !projOut.includes(transferEvent.id) &&
      !projOut.includes("publication_build") &&
      !projOut.includes("transfer.job.v1"),
    `worker-projection touched heavy events:\n${projOut}`,
  );
  assert.ok(
    heavyOut.includes(pubBuildEvent.id) && heavyOut.includes("event processed"),
    `worker-heavy did not log processing publication_build ${pubBuildEvent.id}:\n${heavyOut}`,
  );
  assert.match(heavyOut, /transfer job succeeded/i);

  assertNoProtocolErrors(server1.getOutput(), "server-1");
  assertNoProtocolErrors(server2.getOutput(), "server-2");
  assertNoProtocolErrors(projOut, "worker-projection");
  assertNoProtocolErrors(heavyOut, "worker-heavy");

  const pgbLogs = docker("logs", pgbouncerContainer);
  assert.ok(
    !/prepared statement|unsupported startup parameter/i.test(pgbLogs),
    `PgBouncer logs contained protocol errors:\n${pgbLogs}`,
  );

  console.log(
    "10. Verifying graceful SIGTERM shutdown and zero leaked DB connections...",
  );
  for (const proc of [server1, server2, workerProjection, workerHeavy]) {
    proc.child.kill("SIGTERM");
  }
  const exits = await Promise.all(
    [server1, server2, workerProjection, workerHeavy].map((proc) =>
      proc.waitForExit(15000),
    ),
  );
  for (let i = 0; i < exits.length; i++) {
    assert.equal(
      exits[i].code,
      0,
      `process ${[server1, server2, workerProjection, workerHeavy][i].name} exited ${exits[i].code} (${exits[i].output.slice(-600)})`,
    );
  }

  // Direct worker-heavy connection must be completely gone, zero active
  // docfabric_app queries may remain, and PgBouncer SHOW POOLS must report
  // 0 active/waiting clients and 0 active server transactions.
  await waitFor(
    "zero leaked client/server DB sessions after shutdown",
    async () => {
      const counts = psqlQuery(`
      SELECT (
        SELECT count(*)::int FROM pg_stat_activity
        WHERE usename = '${appUser}'
          AND application_name = 'docfabric-worker-heavy'
      )::text || '|' || (
        SELECT count(*)::int FROM pg_stat_activity
        WHERE usename = '${appUser}'
          AND state IS DISTINCT FROM 'idle'
      )::text;
    `);
      const [heavySessions, activeAppQueries] = counts.split("|").map(Number);
      if (heavySessions !== 0 || activeAppQueries !== 0) {
        return null;
      }
      const poolRows = pgbouncerAdminRows("SHOW POOLS;");
      const appPoolRow = poolRows.find(
        (row) => row.database === dbName && row.user === appUser,
      );
      if (!appPoolRow) {
        return null;
      }
      return appPoolRow.cl_active === "0" &&
        appPoolRow.cl_waiting === "0" &&
        appPoolRow.sv_active === "0"
        ? true
        : null;
    },
  );

  console.log("P8-T033 scale smoke PASSED.");
}

main()
  .catch((err) => {
    console.error("P8-T033 scale smoke FAILED:", err);
    for (const proc of managedProcesses) {
      const tail = proc.getOutput().slice(-1500);
      if (tail) {
        console.error(`--- ${proc.name} tail ---\n${tail}`);
      }
    }
    if (dockerOk("inspect", pgbouncerContainer)) {
      console.error(
        "--- pgbouncer logs ---\n" +
          docker("logs", "--tail", "60", pgbouncerContainer),
      );
    }
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const proc of managedProcesses) {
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
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
