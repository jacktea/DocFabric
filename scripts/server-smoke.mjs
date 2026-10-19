// Real server and real PostgreSQL only. Unlike db:smoke/db:constraints,
// which exec inside a network-less container, the server process must reach
// PostgreSQL over TCP, so the disposable container publishes one port on
// 127.0.0.1 only (random host port, anonymous volume, removed in finally).
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import net from "node:net";
import {
  loadMigrations,
  migrationSQL,
  migrationDirectory,
  psql,
} from "./db-migrate.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(
  readFileSync(join(migrationDirectory, "manifest.json"), "utf8"),
);
const container = `docfabric-p0-t014-${process.pid}`;
const database = "docfabric_server_smoke";
const buildDir = mkdtempSync(join(tmpdir(), "docfabric-server-smoke-"));
const binary = join(buildDir, "docfabric-server");
/** @param {string[]} args */
function run(args, options = {}) {
  const result = spawnSync(args[0], args.slice(1), {
    encoding: "utf8",
    ...options,
  });
  return result;
}
/** @param {string[]} args */
function mustRun(args, options = {}) {
  const result = run(args, options);
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return result.stdout.trim();
}
/** Minimal environment: no inherited PG* or DOCFABRIC* variables. */
function serverEnv(/** @type {{[name: string]: string}} */ overrides = {}) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    ...overrides,
  };
}
async function freePort() {
  return new Promise((resolvePort) => {
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = /** @type {net.AddressInfo} */ (probe.address());
      probe.close(() => resolvePort(port));
    });
  });
}
/**
 * @param {import("node:stream").Readable} readable
 * @param {string} needle
 * @param {number} timeoutMs
 * @returns {Promise<string>} everything captured once needle appears
 */
async function waitFor(readable, needle, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let buffer = "";
  return new Promise((resolveWait, reject) => {
    const timer = setInterval(() => {
      const found = buffer.indexOf(needle);
      if (found >= 0) {
        clearInterval(timer);
        resolveWait(buffer);
      } else if (Date.now() > deadline) {
        clearInterval(timer);
        reject(new Error(`timeout waiting for ${needle}; captured: ${buffer}`));
      }
    }, 100);
    readable.on("data", (chunk) => {
      buffer += chunk;
    });
  });
}
/**
 * @param {string} url
 * @param {RequestInit} [init]
 * @returns {Promise<{status: number, body: string}>}
 */
async function fetchStatus(url, init) {
  const response = await fetch(url, init);
  const body = await response.text();
  return { status: response.status, body };
}

try {
  console.log(
    `Server smoke: container=${container}; database=${database}; loopback-only published port; cwd=${process.cwd()}`,
  );
  mustRun(["go", "build", "-o", binary, "./cmd/server"], {
    cwd: join(repository, "backend"),
    env: { ...process.env, GOTOOLCHAIN: "local" },
  });
  console.log(`Server binary built: ${binary}`);

  // Configuration failure must be diagnosable and exit non-zero.
  const missing = run([binary], { encoding: "utf8", env: serverEnv() });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /PGHOST, PGUSER, PGDATABASE/);
  console.log(
    `PASS: unset database variables rejected with exit ${missing.status} and a named-variable diagnostic`,
  );

  const unreachablePort = await freePort();
  const unreachable = run([binary], {
    encoding: "utf8",
    env: serverEnv({
      PGHOST: "127.0.0.1",
      PGPORT: String(unreachablePort),
      PGUSER: "postgres",
      PGDATABASE: database,
      PGSSLMODE: "disable",
    }),
  });
  assert.notEqual(unreachable.status, 0);
  assert.match(
    unreachable.stdout,
    /connect to PostgreSQL postgres@127\.0\.0\.1:\d+/,
  );
  assert.match(unreachable.stdout, /connection refused|timed out|timeout/i);
  console.log(
    `PASS: unreachable database rejected with exit ${unreachable.status} naming the target host:port/database`,
  );

  mustRun([
    "docker",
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
    manifest.image,
  ]);
  let ready = false;
  for (let i = 0; i < 60; i++) {
    if (
      run([
        "docker",
        "exec",
        container,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
      ]).status === 0
    ) {
      ready = true;
      break;
    }
    await new Promise((resolveReady) => setTimeout(resolveReady, 250));
  }
  assert(ready, "PostgreSQL readiness timeout");
  const published = mustRun(["docker", "port", container, "5432/tcp"]).split(
    "\n",
  )[0];
  assert.match(published, /^127\.0\.0\.1:\d+$/);
  const port = published.split(":")[1];
  console.log(`PostgreSQL 17.2 ready on ${published} (${manifest.image})`);

  process.env.PGDATABASE = database;
  const migrations = loadMigrations();
  const migrated = psql(migrationSQL(migrations), container);
  assert.equal(migrated.status, 0, migrated.stderr);
  assert.match(migrated.stdout, new RegExp(`\\b${migrations.length}\\b`));
  console.log(
    `Migrations applied through ${migrations.length} ordered versions`,
  );

  const server = spawn(binary, [], {
    env: serverEnv({
      DOCFABRIC_SERVER_ADDR: "127.0.0.1:0",
      PGHOST: "127.0.0.1",
      PGPORT: port,
      PGUSER: "postgres",
      PGDATABASE: database,
      PGSSLMODE: "disable",
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const startup = await waitFor(server.stdout, "http server listening", 15000);
  const listening = startup
    .split("\n")
    .find((line) => line.includes("http server listening"));
  assert(listening, "server did not log its listening address");
  const address = JSON.parse(listening).addr;
  console.log(`Server listening on ${address}`);

  const healthz = await fetchStatus(`http://${address}/healthz`);
  assert.equal(healthz.status, 200);
  assert.equal(JSON.parse(healthz.body).status, "ok");
  const readyz = await fetchStatus(`http://${address}/readyz`);
  assert.equal(readyz.status, 200);
  assert.deepEqual(JSON.parse(readyz.body), {
    status: "ready",
    database: "up",
  });
  console.log("PASS: /healthz 200 ok; /readyz 200 ready with database up");

  const business = await fetchStatus(
    `http://${address}/api/v1/projects?organizationId=org-1`,
  );
  assert.equal(business.status, 401);
  assert.equal(JSON.parse(business.body).code, "UNAUTHENTICATED");
  const unbound = await fetchStatus(`http://${address}/api/v1/projects`);
  assert.equal(unbound.status, 401);
  const remaining = await fetchStatus(
    `http://${address}/api/v1/documents/not-implemented`,
  );
  assert.equal(remaining.status, 401);
  assert.equal(JSON.parse(remaining.body).code, "UNAUTHENTICATED");
  console.log(
    "PASS: implemented Project routes require identity (401); Document permission boundary also requires identity (401)",
  );

  const connections = psql(
    "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'docfabric-server' AND datname = current_database();",
    container,
  );
  assert.equal(connections.status, 0, connections.stderr);
  assert.notEqual(connections.stdout.trim(), "0");
  console.log(
    `PASS: server holds real PostgreSQL connections (${connections.stdout.trim()})`,
  );

  server.kill("SIGTERM");
  const exited = new Promise((resolveExit) => server.on("exit", resolveExit));
  const timer = setTimeout(() => server.kill("SIGKILL"), 15000);
  const code = await exited;
  clearTimeout(timer);
  assert.equal(code, 0, `graceful shutdown must exit 0, got ${code}`);
  console.log(
    "PASS: SIGTERM drained the HTTP server, closed the pool and exited 0",
  );

  const leaked = psql(
    "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'docfabric-server' AND datname = current_database();",
    container,
  );
  assert.equal(leaked.status, 0, leaked.stderr);
  assert.equal(leaked.stdout.trim(), "0");
  console.log(
    "PASS: no server connections remain in pg_stat_activity after exit",
  );

  console.log(
    "PASS: configuration diagnostics, startup ping, health/readiness, unauthenticated business routes rejected, graceful SIGTERM exit 0 and zero leaked connections.",
  );
  console.log(
    "LIMIT: startup/identity smoke only — effective permission combinations and transaction behavior are verified separately by core:integration; no publication behavior is claimed.",
  );
} finally {
  spawnSync("docker", ["rm", "--force", "--volumes", container]);
  rmSync(buildDir, { recursive: true, force: true });
  console.log(
    "Disposable PostgreSQL container and server build directory removed.",
  );
}
