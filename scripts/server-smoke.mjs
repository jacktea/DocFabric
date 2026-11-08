// Real server and real PostgreSQL only. Unlike db:smoke/db:constraints,
// which exec inside a network-less container, the server process must reach
// PostgreSQL over TCP, so the disposable container publishes one port on
// 127.0.0.1 only (random host port, anonymous volume, removed in finally).
// P1-T007 adds a disposable RustFS container: the server requires its object
// store at startup and reports it in /readyz.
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
import { startObjectStorage } from "./object-storage.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(
  readFileSync(join(migrationDirectory, "manifest.json"), "utf8"),
);
const container = `docfabric-p0-t014-${process.pid}`;
const objectContainer = `docfabric-p0-t014-rustfs-${process.pid}`;
const database = "docfabric_server_smoke";
const bucket = "docfabric-server-smoke";
// 32-byte AES-256-GCM key for write-only identity secrets (P7-T003/ADR-040).
// A smoke-only value; deployments must supply their own.
const identityKey =
  "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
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
    DOCFABRIC_OIDC_SECRET_KEY: identityKey,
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
  const databaseOnly = {
    PGHOST: "127.0.0.1",
    PGPORT: "5432",
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
  };
  const missingStorage = run([binary], {
    encoding: "utf8",
    env: serverEnv(databaseOnly),
  });
  assert.notEqual(missingStorage.status, 0);
  assert.match(
    missingStorage.stderr,
    /AWS_ENDPOINT_URL_S3.*AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, DOCFABRIC_S3_BUCKET/,
  );
  console.log(
    `PASS: unset object storage variables rejected with exit ${missingStorage.status} and a named-variable diagnostic`,
  );

  // Syntactically valid storage settings pointing nowhere: the database is
  // connected first, so an unreachable database is still the first failure.
  const unreachableStoragePort = await freePort();
  const placeholderStorage = {
    AWS_ENDPOINT_URL_S3: `http://127.0.0.1:${unreachableStoragePort}`,
    AWS_ACCESS_KEY_ID: "smoke",
    AWS_SECRET_ACCESS_KEY: "smoke-placeholder",
    DOCFABRIC_S3_BUCKET: bucket,
  };
  /** @type {Record<string, string | undefined>} */
  const withoutIdentityKey = serverEnv({
    ...databaseOnly,
    ...placeholderStorage,
  });
  delete withoutIdentityKey.DOCFABRIC_OIDC_SECRET_KEY;

  const missingIdentity = run([binary], {
    encoding: "utf8",
    env: withoutIdentityKey,
  });
  assert.notEqual(missingIdentity.status, 0);
  assert.match(missingIdentity.stderr, /DOCFABRIC_OIDC_SECRET_KEY/);
  console.log(
    `PASS: unset identity encryption key rejected with exit ${missingIdentity.status} and a named-variable diagnostic`,
  );
  const unreachablePort = await freePort();
  const unreachable = run([binary], {
    encoding: "utf8",
    env: serverEnv({
      ...databaseOnly,
      PGPORT: String(unreachablePort),
      ...placeholderStorage,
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

  // Database reachable, object store not: startup names the store and exits
  // non-zero before listening, so no server runs without its Asset bucket.
  const noStore = run([binary], {
    encoding: "utf8",
    env: serverEnv({
      ...databaseOnly,
      PGPORT: port,
      ...placeholderStorage,
      DOCFABRIC_S3_TIMEOUT: "2s",
    }),
  });
  assert.notEqual(noStore.status, 0);
  assert.match(
    noStore.stdout,
    new RegExp(
      `connect to object storage http://127\\.0\\.0\\.1:${unreachableStoragePort} bucket ${bucket}`,
    ),
  );
  console.log(
    `PASS: unreachable object storage rejected with exit ${noStore.status} naming endpoint and bucket`,
  );

  const objectStorage = await startObjectStorage(objectContainer);
  console.log(
    `RustFS (pinned digest) healthy at ${objectStorage.endpoint}; bucket ${bucket} is created on demand by the server`,
  );

  const server = spawn(binary, [], {
    env: serverEnv({
      DOCFABRIC_SERVER_ADDR: "127.0.0.1:0",
      ...databaseOnly,
      PGPORT: port,
      ...objectStorage.env,
      DOCFABRIC_S3_BUCKET: bucket,
      DOCFABRIC_S3_PREFIX: "server-smoke/",
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverStderr = "";
  server.stderr.on("data", (chunk) => {
    serverStderr += chunk;
  });
  const startup = await waitFor(
    server.stdout,
    "http server listening",
    15000,
  ).catch((error) => {
    const logs = spawnSync("docker", ["logs", objectContainer], {
      encoding: "utf8",
    });
    throw new Error(
      `${error.message}; stderr: ${serverStderr}; rustfs: ${logs.stdout}${logs.stderr}`,
    );
  });
  assert.match(startup, /object storage bucket ready/);
  assert.doesNotMatch(startup, new RegExp(objectStorage.secretKey));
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
    storage: "up",
  });
  console.log(
    "PASS: /healthz 200 ok; /readyz 200 ready with database and object storage up; secret never logged",
  );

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
  const assets = await fetchStatus(
    `http://${address}/api/v1/projects/org-1/assets`,
  );
  assert.equal(assets.status, 401);
  assert.equal(JSON.parse(assets.body).code, "UNAUTHENTICATED");
  console.log(
    "PASS: implemented Project routes require identity (401); Document and Asset boundaries also require identity (401)",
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
    "PASS: configuration diagnostics (database and object storage), startup ping and bucket readiness, health/readiness, unauthenticated business routes rejected, graceful SIGTERM exit 0 and zero leaked connections.",
  );
  console.log(
    "LIMIT: startup/identity smoke only — effective permission combinations, Asset byte round trips and transaction behavior are verified separately by core:integration; no publication behavior is claimed.",
  );
} finally {
  spawnSync("docker", ["rm", "--force", "--volumes", container]);
  spawnSync("docker", ["rm", "--force", "--volumes", objectContainer]);
  rmSync(buildDir, { recursive: true, force: true });
  console.log(
    "Disposable PostgreSQL/RustFS containers and server build directory removed.",
  );
}
