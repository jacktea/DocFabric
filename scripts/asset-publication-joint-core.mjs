// @ts-nocheck
// P2-T040: real Core/Worker publication, rollback and asset reclamation.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd(),
  container = `docfabric-assets-${process.pid}`,
  storageContainer = `${container}-storage`,
  meiliContainer = `${container}-meili`;
const database = "asset_library_test";
const projectId = "project-airplm";
const emptyProjectId = "project-empty";
const adminEmail = "admin@example.com";
const outsiderEmail = "outsider@example.com";
const password = "DocFabric-Library-2026";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-assets-"));
const evidenceDir = path.resolve(
  process.env.DOCFABRIC_ASSET_EVIDENCE_DIR ?? "logs/P2-T040/publication",
);
fs.mkdirSync(evidenceDir, { recursive: true });
const migrations = loadMigrations();
const manifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
const meiliImage = (() => {
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]{64})/,
  );
  assert(match, "deploy/compose.yaml must pin Meilisearch by digest");
  return match[1];
})();
// 64×36 PNG（与 fixture 预览常量同源），用于派生缩略图生成。
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAIAAAC2bqvFAAAAXklEQVR42u3VsQmAQBBE0W3Gyg6syA5swnouEky0AxswOS6QgQc/HvZFW0u7oisAAAAAgCnAth+f9fMe6q+dSjkUAAAAAABgCJDyoQEAAAAA5gBtfaIDAAAAAACI7gV9L1+XEntFFgAAAABJRU5ErkJggg==",
  "base64",
);
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);

/** @type {import("node:child_process").ChildProcess[]} */
const processes = [];
/** @type {import("playwright").Browser | undefined} */
let browser;
/** @type {import("node:http").Server | undefined} */
let frontend;
/** @type {string[]} */
const passLines = [];
/** @param {string} line */
function markPass(line) {
  passLines.push(line);
  console.log(line);
}
/** @param {string} bin @param {string[]} args @param {Omit<import("node:child_process").SpawnSyncOptionsWithStringEncoding,"encoding">} [options] */
function command(bin, args, options = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(r.status, 0, `${bin} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}
/** @type {(...args: string[]) => string} */
const docker = (...args) => command("docker", args);
/** @param {...string} args */
function dockerOk(...args) {
  return spawnSync("docker", args, { stdio: "ignore" }).status === 0;
}
/** @param {string} sql */
const query = (sql) =>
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
      "-At",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      database,
    ],
    { input: sql },
  );
/** @param {() => Promise<boolean>} probe @param {string} label @param {number} [ms] */
async function until(probe, label, ms = 20000) {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      if (await probe()) return;
    } catch {
      // not ready
    }
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

try {
  console.log(
    `P2-T040 publication and cleanup acceptance: cwd=${root}; container=${container}`,
  );

  // ---- 1. Build binaries, start disposable infrastructure ----
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
  });
  command("go", ["build", "-o", path.join(temp, "worker"), "./cmd/worker"], {
    cwd: path.join(root, "backend"),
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
    manifest.image,
  );
  await until(
    () =>
      Promise.resolve(
        dockerOk(
          "exec",
          container,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
        ),
      ),
    "PostgreSQL readiness",
    30000,
  );
  const pgPort = docker("port", container, "5432/tcp").split(":").at(-1);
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
  const storage = await startObjectStorage(storageContainer);
  const meiliKey = `asset-library-${randomUUID()}`;
  docker(
    "run",
    "--detach",
    "--name",
    meiliContainer,
    "--publish",
    "127.0.0.1::7700",
    "--env",
    "MEILI_ENV=development",
    "--env",
    "MEILI_NO_ANALYTICS=true",
    "--env",
    `MEILI_MASTER_KEY=${meiliKey}`,
    meiliImage,
  );
  const meiliPort = docker("port", meiliContainer, "7700/tcp")
    .split(":")
    .at(-1);
  const meiliBase = `http://127.0.0.1:${meiliPort}`;
  await until(
    async () => {
      try {
        return (await fetch(`${meiliBase}/health`)).ok;
      } catch {
        return false;
      }
    },
    "Meilisearch health",
    30000,
  );
  const dbEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "asset-library-test",
    DOCFABRIC_S3_PREFIX: "asset-library-test/",
    // P7-T003/ADR-040: the Core server requires an identity secret key.
    DOCFABRIC_OIDC_SECRET_KEY:
      "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
  };
  /** @param {string} userId @param {string} display @param {string} email */
  const bootstrap = (userId, display, email) =>
    JSON.parse(
      command(
        "go",
        [
          "run",
          "./cmd/identity-bootstrap",
          "--user-id",
          userId,
          "--organization-id",
          "asset-org",
          "--display-name",
          display,
          "--organization-name",
          "Asset Library Org",
          "--email",
          email,
          "--password",
          password,
        ],
        { cwd: path.join(root, "backend"), env: dbEnv },
      ),
    );
  const admin = bootstrap("asset-admin", "素材管理员", adminEmail);
  bootstrap("asset-outsider", "局外成员", outsiderEmail);
  // The console forces a temporary-password change on first login; this run
  // exercises the library, so mark both bootstrap accounts as already rotated.
  query(
    `UPDATE users SET must_change_password=false WHERE email IN ('${adminEmail}','${outsiderEmail}');`,
  );
  query(
    `INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','asset-org','AirPLM','zh-CN','v1');
     INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${emptyProjectId}','asset-org','Empty Lab','zh-CN','v1');
     INSERT INTO project_memberships VALUES('${projectId}','asset-admin','administrator');
     INSERT INTO project_memberships VALUES('${emptyProjectId}','asset-admin','administrator');`,
  );
  // Reserve the console origin before Core starts (cookie/CSRF allowlist).
  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const reserveAddress = reserve.address();
  assert(reserveAddress && typeof reserveAddress !== "string");
  const frontendPort = reserveAddress.port;
  await new Promise((resolve) => reserve.close(resolve));
  const consoleOrigin = `http://127.0.0.1:${frontendPort}`;
  const coreReserve = http.createServer();
  coreReserve.listen(0, "127.0.0.1");
  await once(coreReserve, "listening");
  const coreAddress = coreReserve.address();
  assert(coreAddress && typeof coreAddress !== "string");
  const corePort = coreAddress.port;
  await new Promise((resolve) => coreReserve.close(resolve));
  const coreBase = `http://127.0.0.1:${corePort}/api/v1`;
  const server = spawn(path.join(temp, "server"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}`,
      DOCFABRIC_MEILISEARCH_URL: meiliBase,
      DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
      DOCFABRIC_CONSOLE_ORIGINS: consoleOrigin,
      DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(server);
  let serverError = "";
  server.stderr.on("data", (chunk) => (serverError += chunk));
  server.on("exit", (code) => {
    serverError += `\nserver exited with ${code}`;
  });
  await until(
    async () => {
      try {
        return (await fetch(`http://127.0.0.1:${corePort}/readyz`)).ok;
      } catch {
        return false;
      }
    },
    "Core readiness: " + serverError,
    30000,
  );
  const worker = spawn(path.join(temp, "worker"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_MEILISEARCH_URL: meiliBase,
      DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
      DOCFABRIC_WORKER_POLL_INTERVAL: "50ms",
      DOCFABRIC_WORKER_MAX_ATTEMPTS: "5",
      DOCFABRIC_WORKER_RETRY_BACKOFF: "50ms",
      DOCFABRIC_LOG_LEVEL: "info",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  processes.push(worker);
  let workerError = "";
  const workerLogPath = path.join(evidenceDir, "asset-worker.log");
  const workerLog = fs.createWriteStream(workerLogPath, { flags: "w" });
  worker.stdout.on("data", (chunk) => workerLog.write(chunk));
  worker.stderr.on("data", (chunk) => {
    workerError += chunk;
    workerLog.write(chunk);
  });
  console.log(
    `Stack ready: db=${database}; migrations=${migrations.length}; core=${coreBase}; worker running`,
  );

  // ---- 2. Seed the publication project ----
  const bearer = {
    Authorization: `Bearer ${admin.bearerToken}`,
    "Content-Type": "application/json",
  };
  const request = async (method, pathname, status, payload, headers = {}) => {
    const response = await fetch(coreBase + pathname, {
      method,
      headers: { ...bearer, ...headers },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const raw = await response.text();
    assert.equal(response.status, status, `${method} ${pathname}: ${raw}`);
    return {
      body: raw ? JSON.parse(raw) : null,
      etag: response.headers.get("ETag"),
    };
  };
  const key = () => ({ "Idempotency-Key": randomUUID() });
  query(`INSERT INTO users(id,display_name) VALUES ('admin','Admin') ON CONFLICT DO NOTHING;
 INSERT INTO organization_memberships VALUES ('asset-org','admin','administrator') ON CONFLICT DO NOTHING;
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
 VALUES ('cleanup-browser','asset-org','Cleanup Browser Project','en','p1');
 INSERT INTO project_memberships VALUES ('cleanup-browser','admin','administrator'),
 ('cleanup-browser','asset-admin','administrator');`);
  const poll = async (predicate, label, timeout = 30000) => {
    const deadline = Date.now() + timeout;
    for (;;) {
      if (await predicate()) return;
      if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const project = "/projects/cleanup-browser";
  const cleanup = `${project}/asset-cleanup`;
  const pngBase64 = PNG.toString("base64");
  const helperPath = path.join(
    root,
    "docs/issues/evidence/P2-T035-publication-scale.mjs",
  );
  const { preparePublication } = await import(helperPath);
  const publication = await preparePublication({
    request,
    upload: (name) =>
      request(
        "POST",
        `${project}/assets`,
        201,
        { name, mediaType: "image/png", content: pngBase64 },
        key(),
      ),
    project,
    key,
    query,
    poll,
    png: pngBase64,
  });
  markPass(
    "PASS: real Worker built and activated the first Publication; the manifest pins the image at v1",
  );
  await publication.publishSecond();
  markPass("PASS: a second build/activation pins the replaced image at v2");
  await publication.verifyRollback();
  markPass(
    "PASS: rollback restores the first artifact byte-for-byte; the reader serves the locked v1 bytes while v2 stays readable",
  );

  // ---- 3. Cleanup removes an unreferenced Asset and its derived objects ----
  const { body: unused } = await request(
    "POST",
    `${project}/assets`,
    201,
    { name: "unused-joint.png", mediaType: "image/png", content: pngBase64 },
    key(),
  );
  query(`ALTER TABLE asset_versions DISABLE TRIGGER asset_versions_immutable;
 UPDATE asset_versions SET created_at=clock_timestamp()-interval '1 day' WHERE asset_id='${unused.assetId}';
 ALTER TABLE asset_versions ENABLE TRIGGER asset_versions_immutable;`);
  await poll(
    async () =>
      (await request("GET", `/assets/${unused.assetId}/versions/1`, 200)).body
        .image.previewState === "ready",
    "both derived previews ready before retirement",
  );
  const objectKeys =
    query(`SELECT v.object_key || E'\\n' || a.thumbnail_key || E'\\n' || a.large_key
    FROM asset_versions v
    JOIN asset_preview_jobs j USING (asset_id, version)
    JOIN asset_preview_attempts a ON a.asset_id=j.asset_id AND a.version=j.version AND a.attempt=j.attempts
    WHERE v.asset_id='${unused.assetId}' AND j.state='ready'`).split("\n");
  assert.equal(
    new Set(objectKeys).size,
    3,
    "original, thumbnail and large have distinct keys",
  );
  const objectStatus = (key) =>
    command("curl", [
      "--silent",
      "--show-error",
      "--head",
      "--output",
      "/dev/null",
      "--write-out",
      "%{http_code}",
      "--max-time",
      "10",
      "--aws-sigv4",
      "aws:amz:us-east-1:s3",
      "--user",
      `${storage.accessKey}:${storage.secretKey}`,
      `${storage.endpoint}/${dbEnv.DOCFABRIC_S3_BUCKET}/${key.split("/").map(encodeURIComponent).join("/")}`,
    ]);
  for (const object of objectKeys) assert.equal(objectStatus(object), "200");
  for (const variant of ["thumbnail", "large"]) {
    const preview = await request(
      "GET",
      `/assets/${unused.assetId}/versions/1/previews/${variant}`,
      200,
    );
    assert.equal(preview.body.image.previewState, "ready");
    assert(preview.body.preview.content);
  }
  const started = await request("POST", cleanup, 202, undefined, key());
  const jobId = started.body.jobId;
  await poll(async () => {
    const state = (await request("GET", `${cleanup}/${jobId}`, 200)).body;
    return state.state === "awaiting_confirmation";
  }, "cleanup scan awaiting confirmation");
  const scanned = (await request("GET", `${cleanup}/${jobId}`, 200)).body;
  const candidateIds = scanned.candidates.map((candidate) => candidate.assetId);
  assert(
    candidateIds.includes(unused.assetId),
    "the unreferenced Asset is a cleanup candidate",
  );
  assert(
    !candidateIds.includes(publication.asset.assetId),
    "the Publication-referenced Asset is protected",
  );
  await request(
    "POST",
    `${cleanup}/${jobId}`,
    200,
    { action: "confirm" },
    key(),
  );
  await poll(
    async () => {
      const state = (await request("GET", `${cleanup}/${jobId}`, 200)).body;
      return state.state === "completed";
    },
    "real Worker cleanup completion",
    60000,
  );
  const done = (await request("GET", `${cleanup}/${jobId}`, 200)).body;
  assert.equal(done.deletedCount, 1);
  assert.equal(done.failedCount, 0);
  await request("GET", `/assets/${unused.assetId}/versions/1/content`, 404);
  for (const variant of ["thumbnail", "large"]) {
    await request(
      "GET",
      `/assets/${unused.assetId}/versions/1/previews/${variant}`,
      404,
    );
  }
  await request("GET", `/assets/${unused.assetId}`, 404);
  assert.equal(
    query(
      `SELECT count(*) FROM asset_versions WHERE asset_id='${unused.assetId}'`,
    ),
    "0",
  );
  const reclaimed = query(
    `SELECT object_key FROM asset_cleanup_objects WHERE job_id='${jobId}' AND asset_id='${unused.assetId}' AND deleted_at IS NOT NULL ORDER BY object_key`,
  ).split("\n");
  assert.deepEqual(reclaimed, [...objectKeys].sort());
  for (const object of objectKeys) assert.equal(objectStatus(object), "404");
  await request(
    "GET",
    `/assets/${publication.asset.assetId}/versions/1/content`,
    200,
  );
  await request(
    "GET",
    `/assets/${publication.asset.assetId}/versions/2/content`,
    200,
  );
  markPass(
    "PASS: cleanup retires the unreferenced Asset (Core content/both previews/metadata 404; all three RustFS keys changed from 200 to 404) while the locked v1 and v2 originals stay readable",
  );

  assert.deepEqual(workerError, "", `worker errors: ${workerError}`);
} finally {
  await browser?.close().catch(() => {});
  if (frontend) {
    frontend.closeAllConnections?.();
    await new Promise((resolve) => {
      if (!frontend) resolve(undefined);
      else frontend.close(() => resolve(undefined));
    });
  }
  for (const child of processes) child.kill("SIGTERM");
  spawnSync("docker", ["rm", "-fv", container], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", storageContainer], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", meiliContainer], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
