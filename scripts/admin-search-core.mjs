// P4-T002: real admin search projection delivery. Disposable PostgreSQL +
// RustFS + real Meilisearch (the compose-pinned digest) + the real Core
// server and the real Worker binary with the admin projection consumer.
// Covers: all four editorial states projected from WorkingCopy truth,
// event-driven increments, schema-conformant index documents with zero
// permission fields, cross-projection rejection, permission changes that
// never re-index, archive behavior, Meilisearch-failure retry/dead-letter
// and project-located rebuild recovery (including stale index cleanup).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";
import { createSearchProjectionValidator } from "./search-projection-contract.mjs";

const root = process.cwd();
const container = `docfabric-admin-search-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-search-"));
const database = "admin_search_test";
const meiliKey = "admin-search-" + randomBytes(12).toString("hex");
const projectId = "search-plm";
const migrationManifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const schema = JSON.parse(
  fs.readFileSync(
    "packages/search-projection-schema/admin-document.schema.json",
    "utf8",
  ),
);
const schemaFields = Object.keys(schema.properties).sort();
const validator = createSearchProjectionValidator();
/** @type {import("node:child_process").ChildProcess[]} */
const processes = [];
let meiliBase = "";
/** @type {((error: unknown) => Promise<void>) | undefined} */
let dumpDiagnosticsOuter;

/** @param {string} bin @param {string[]} args @param {Omit<import("node:child_process").SpawnSyncOptionsWithStringEncoding,"encoding">} [options] */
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
  const response = await fetch(meiliBase + pathAndQuery, {
    ...init,
    headers: {
      Authorization: `Bearer ${meiliKey}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  return response;
}
/** The engine primary key: bijective encoding of the logical documentKey
 * (a Meilisearch primary-key value may not contain ':'). @param {string} key */
function engineKey(key) {
  const [namespace, project, document, locale] = key.split(":");
  return `${namespace}-${project.length}-${project}-${document.length}-${document}-${locale}`;
}
/** @param {string} key */
async function meiliDoc(key) {
  const response = await meili(
    `/indexes/docfabric_admin_v1/documents/${encodeURIComponent(engineKey(key))}`,
  );
  if (!response.ok) return null;
  return await response.json();
}
/** @param {string} key @param {(doc: any) => boolean} predicate @param {string} label */
async function waitForDoc(key, predicate, label) {
  return await until(
    async () => {
      const doc = await meiliDoc(key);
      return doc && predicate(doc) ? doc : null;
    },
    label,
    30000,
  );
}
/** Worker idleness: nothing claimable remains (dead letters with attempts at
 * the cap count as drained). @param {number} maxAttempts */
async function workerIdle(maxAttempts) {
  return await until(
    async () =>
      sql(
        `SELECT count(*) FROM outbox_events WHERE processed_at IS NULL AND attempts < ${maxAttempts};`,
      ) === "0",
    "worker queue drained",
    30000,
  );
}

const meiliImage = (() => {
  const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin the Meilisearch image by digest");
  return match[1];
})();

// ---------------------------------------------------------------- bootstrap
try {
  console.log(
    `Admin search projection integration: cwd=${root}; containers=${container}/-storage/-meili; database=${database}`,
  );
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
    env: { ...process.env, GOTOOLCHAIN: "local" },
  });
  command("go", ["build", "-o", path.join(temp, "worker"), "./cmd/worker"], {
    cwd: path.join(root, "backend"),
    env: { ...process.env, GOTOOLCHAIN: "local" },
  });
  command(
    "go",
    ["build", "-o", path.join(temp, "rebuild"), "./cmd/admin-search-rebuild"],
    {
      cwd: path.join(root, "backend"),
      env: { ...process.env, GOTOOLCHAIN: "local" },
    },
  );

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
  for (let i = 0; i < 60 && !ready; i++) {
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
    `PostgreSQL ready (127.0.0.1:${pgPort}); migrations applied: ${migrations.length}`,
  );

  const storage = await startObjectStorage(storageContainer);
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
    `--env`,
    `MEILI_MASTER_KEY=${meiliKey}`,
    meiliImage,
  );
  const meiliPort = docker("port", meiliContainer, "7700/tcp")
    .split(":")
    .at(-1);
  meiliBase = `http://127.0.0.1:${meiliPort}`;
  await until(async () => {
    try {
      return (await fetch(`${meiliBase}/health`)).ok;
    } catch {
      return false;
    }
  }, "Meilisearch health");
  assert.equal(
    (await meili("/indexes/docfabric_reader_v1")).status,
    404,
    "reader index must not exist yet (P4-T004)",
  );
  console.log(`Meilisearch ready on ${meiliBase} (${meiliImage})`);

  const dbEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "admin-search-test",
    DOCFABRIC_S3_PREFIX: "admin-search-test/",
  };
  /** @param {string} userId */
  const bootstrap = (userId) =>
    JSON.parse(
      command(
        "go",
        [
          "run",
          "./cmd/identity-bootstrap",
          "--user-id",
          userId,
          "--organization-id",
          "search-org",
          "--display-name",
          userId,
          "--organization-name",
          "Search Org",
        ],
        { cwd: path.join(root, "backend"), env: dbEnv },
      ),
    );
  const admin = bootstrap("search-admin");
  const writer = bootstrap("search-writer");
  bootstrap("search-viewer");
  sql(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','search-org','Search PLM','en','v1');
       INSERT INTO project_memberships VALUES('${projectId}','search-admin','administrator');
       INSERT INTO project_memberships VALUES('${projectId}','search-writer','editor');
       INSERT INTO project_memberships VALUES('${projectId}','search-viewer','viewer');`);

  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const address = reserve.address();
  assert(address && typeof address !== "string");
  const port = address.port;
  await new Promise((resolve) => reserve.close(resolve));
  const base = `http://127.0.0.1:${port}/api/v1`;
  const server = spawn(path.join(temp, "server"), [], {
    env: { ...dbEnv, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${port}` },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(server);
  let serverError = "";
  server.stderr.on("data", (chunk) => {
    serverError += chunk;
  });
  await until(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${port}/readyz`)).ok;
    } catch {
      return false;
    }
  }, "Core server ready: " + serverError);

  /** @param {string} method @param {string} route @param {string} token @param {any} [body] @param {Record<string,string>} [headers] */
  const op = async (method, route, token, body, headers = {}) => {
    const response = await fetch(base + route, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    /** @type {any} */
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return {
      status: response.status,
      body: parsed,
      etag: response.headers.get("etag"),
    };
  };
  const idem = () => ({
    "Idempotency-Key": `search-${crypto.randomUUID()}`,
  });
  /** @param {{status: number, body: any, etag: string | null}} result @returns {string} */
  const etagOf = (result) => {
    assert(
      result.etag,
      `response carried no ETag: ${JSON.stringify(result.body)}`,
    );
    return result.etag;
  };

  /** @type {{output: () => string, child: import("node:child_process").ChildProcess}[]} */
  const workerProbes = [];
  /** @param {string} meiliUrl @param {number} attempts @param {string} backoff */
  const workerEnv = (meiliUrl, attempts, backoff) => ({
    ...dbEnv,
    DOCFABRIC_MEILISEARCH_URL: meiliUrl,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
    DOCFABRIC_WORKER_MAX_ATTEMPTS: String(attempts),
    DOCFABRIC_WORKER_RETRY_BACKOFF: backoff,
    DOCFABRIC_LOG_LEVEL: "info",
  });
  /** @param {string} meiliUrl @param {number} attempts @param {string} backoff */
  const startWorker = (meiliUrl, attempts, backoff) => {
    const child = spawn(path.join(temp, "worker"), [], {
      env: workerEnv(meiliUrl, attempts, backoff),
      stdio: ["ignore", "pipe", "pipe"],
    });
    processes.push(child);
    /** @type {string[]} */
    const chunks = [];
    /** @param {import("node:stream").Readable | null | undefined} stream */
    const capture = (stream) =>
      stream?.on("data", (chunk) => chunks.push(String(chunk)));
    capture(child.stderr);
    capture(child.stdout);
    const probe = { child, output: () => chunks.join("") };
    workerProbes.push(probe);
    return probe;
  };
  /** @param {import("node:child_process").ChildProcess} child @param {string} label */
  const stopProcess = async (child, label) => {
    if (child.exitCode !== null) return;
    child.kill("SIGTERM");
    await Promise.race([
      once(child, "exit"),
      new Promise((resolve) => setTimeout(resolve, 8000)),
    ]);
    if (child.exitCode === null) child.kill("SIGKILL");
    assert(child.exitCode !== null, `${label} did not exit`);
  };
  /** Failure diagnostics: worker logs, outbox state and engine tasks. @param {unknown} error */
  const dumpDiagnostics = async (error) => {
    console.error(`--- diagnostics for: ${error}`);
    for (const probe of workerProbes)
      console.error(
        "worker log tail:\n" + probe.output().split("\n").slice(-25).join("\n"),
      );
    try {
      console.error(
        "outbox tail:\n" +
          sql(
            `SELECT e.id, e.payload->'target'->>'kind' AS kind, e.payload->>'operation' AS op,
                    e.attempts, e.processed_at IS NOT NULL AS processed, coalesce(e.last_error,'')
             FROM outbox_events e ORDER BY e.occurred_at DESC LIMIT 20;`,
          ),
      );
      console.error(
        "inbox:\n" +
          sql(
            "SELECT consumer, event_id, project_id FROM search_projection_inbox ORDER BY projected_at DESC LIMIT 10;",
          ),
      );
    } catch {
      console.error("database diagnostics unavailable");
    }
    try {
      const tasks = await (await meili("/tasks?limit=10")).json();
      console.error(
        "meili tasks tail: " +
          JSON.stringify(
            tasks.results?.map((/** @type {any} */ t) => ({
              uid: t.uid,
              kind: t.type?.name ?? t.type,
              status: t.status,
              error: t.error,
            })),
          ),
      );
      const indexes = await (await meili("/indexes")).json();
      console.error("meili indexes: " + JSON.stringify(indexes));
    } catch {
      console.error("engine diagnostics unavailable");
    }
  };

  dumpDiagnosticsOuter = dumpDiagnostics;

  // ------------------------------------------------------------- scenario 1
  // Four editorial states projected from WorkingCopy truth.
  const goodWorker = startWorker(meiliBase, 5, "300ms");
  const space = (
    await op(
      "POST",
      `/projects/${projectId}/spaces`,
      admin.bearerToken,
      { name: "产品指南" },
      idem(),
    )
  ).body.spaceId;
  assert(space, "space created");
  const collection = await op(
    "POST",
    `/spaces/${space}/collections`,
    admin.bearerToken,
    { name: "入门" },
    idem(),
  );
  assert.equal(collection.status, 201, "collection created");
  const collectionId = collection.body.collectionId;

  /** @param {string} text */
  const kdoc = (text) => ({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: "h1",
        attrs: { level: 2 },
        content: [{ type: "text", text: "快速入门" }],
      },
      { type: "paragraph", id: "p1", content: [{ type: "text", text }] },
      {
        type: "codeBlock",
        id: "c1",
        attrs: { language: "sh" },
        content: [{ type: "text", text: "docfabric search rebuild" }],
      },
    ],
  });
  const created = await op(
    "POST",
    `/spaces/${space}/documents`,
    writer.bearerToken,
    {
      locale: "en",
      title: "Search Draft Guide",
      audience: "Public",
      body: kdoc("zebra draft onboarding needle v1"),
      membership: {
        collectionIds: [collectionId],
        primaryCollectionId: collectionId,
      },
      applicableProductVersionIds: [],
    },
    idem(),
  );
  assert.equal(
    created.status,
    201,
    `document created: ${JSON.stringify(created.body)}`,
  );
  const documentId = created.body.documentId;
  const key = `adm:${projectId}:${documentId}:en`;

  const draft1 = await waitForDoc(
    key,
    (doc) => doc.editorialState === "draft",
    "draft projected",
  );
  assert.match(draft1.bodyText, /zebra draft onboarding needle v1/);
  assert.match(draft1.bodyText, /快速入门/);
  assert.match(draft1.bodyText, /docfabric search rebuild/);
  assert.equal(draft1.title, "Search Draft Guide");
  assert.equal(draft1.audience, "Public");
  assert.equal(draft1.locale, "en");
  assert.equal(draft1.spaceId, space);
  assert.equal(draft1.approvedRevision, null);
  assert.ok(draft1.workingCopyVersion && draft1.updatedAt);

  // draft-save changes the searchable text immediately.
  const draft = await op(
    "GET",
    `/documents/${documentId}/draft?locale=en`,
    writer.bearerToken,
  );
  assert.equal(draft.status, 200);
  const saved = await op(
    "PUT",
    `/documents/${documentId}/draft?locale=en`,
    writer.bearerToken,
    {
      title: "Search Draft Guide",
      audience: "Public",
      applicableProductVersionIds: [],
      body: kdoc("draft save needle v2 lobster"),
      expectedApprovedRevision: null,
    },
    { "If-Match": etagOf(draft) },
  );
  assert.equal(saved.status, 200, `draft saved: ${JSON.stringify(saved.body)}`);
  const draft2 = await waitForDoc(
    key,
    (doc) => /lobster/.test(doc.bodyText),
    "draft save reprojected",
  );
  assert.match(draft2.bodyText, /draft save needle v2 lobster/);

  // revision + submit → in_review with the exact review target.
  const revision = await op(
    "POST",
    `/documents/${documentId}/revisions?locale=en`,
    writer.bearerToken,
    {
      expectedWorkingCopyVersion: saved.body.workingCopyVersion,
      expectedApprovedRevision: null,
    },
    idem(),
  );
  assert.equal(
    revision.status,
    201,
    `revision: ${JSON.stringify(revision.body)}`,
  );
  const revisionNo = revision.body.revision;
  let editorial = await op(
    "GET",
    `/documents/${documentId}/editorial?locale=en`,
    writer.bearerToken,
  );
  const submitted = await op(
    "POST",
    `/documents/${documentId}/editorial?locale=en`,
    writer.bearerToken,
    { action: "submit", revision: revisionNo, expectedApprovedRevision: null },
    { ...idem(), "If-Match": etagOf(editorial) },
  );
  assert.equal(
    submitted.status,
    200,
    `submit: ${JSON.stringify(submitted.body)}`,
  );
  const inReview = await waitForDoc(
    key,
    (doc) => doc.editorialState === "in_review",
    "in_review projected",
  );
  assert.equal(inReview.reviewRevision, revisionNo);
  assert.equal(inReview.approvedRevision, null);

  // approve → approved with the exact approved revision. Editorial ETags are
  // principal+role bound, so the approving administrator reads its own ETag.
  editorial = await op(
    "GET",
    `/documents/${documentId}/editorial?locale=en`,
    admin.bearerToken,
  );
  const approvedAction = await op(
    "POST",
    `/documents/${documentId}/editorial?locale=en`,
    admin.bearerToken,
    { action: "approve", revision: revisionNo, expectedApprovedRevision: null },
    { ...idem(), "If-Match": etagOf(editorial) },
  );
  assert.equal(
    approvedAction.status,
    200,
    `approve: ${JSON.stringify(approvedAction.body)}`,
  );
  const approvedDoc = await waitForDoc(
    key,
    (doc) => doc.editorialState === "approved",
    "approved projected",
  );
  assert.equal(approvedDoc.approvedRevision, revisionNo);

  // The searchable text is the WorkingCopy, never the approved revision:
  // a post-approval draft save must change bodyText while the pointer stays.
  const approvedDraft = await op(
    "GET",
    `/documents/${documentId}/draft?locale=en`,
    writer.bearerToken,
  );
  const afterApproval = await op(
    "PUT",
    `/documents/${documentId}/draft?locale=en`,
    writer.bearerToken,
    {
      title: "Search Draft Guide",
      audience: "Public",
      applicableProductVersionIds: [],
      body: kdoc("post-approval working copy needle v3 quokka"),
      expectedApprovedRevision: revisionNo,
    },
    { "If-Match": etagOf(approvedDraft) },
  );
  assert.equal(
    afterApproval.status,
    200,
    `post-approval save: ${JSON.stringify(afterApproval.body)}`,
  );
  const postApproval = await waitForDoc(
    key,
    (doc) => /quokka/.test(doc.bodyText),
    "post-approval draft reprojected",
  );
  assert.equal(postApproval.approvedRevision, revisionNo);
  assert.match(
    postApproval.bodyText,
    /post-approval working copy needle v3 quokka/,
  );

  // archive → archived stays searchable.
  editorial = await op(
    "GET",
    `/documents/${documentId}/editorial?locale=en`,
    admin.bearerToken,
  );
  const archived = await op(
    "POST",
    `/documents/${documentId}/editorial?locale=en`,
    admin.bearerToken,
    { action: "archive", revision: null, expectedApprovedRevision: revisionNo },
    { ...idem(), "If-Match": etagOf(editorial) },
  );
  assert.equal(
    archived.status,
    200,
    `archive: ${JSON.stringify(archived.body)}`,
  );
  await waitForDoc(
    key,
    (doc) => doc.editorialState === "archived",
    "archived projected",
  );
  await workerIdle(5);
  console.log(
    "PASS: all four editorial states projected from WorkingCopy truth; draft/approval pointers exact",
  );

  // ------------------------------------------------------------- scenario 2
  // Closed field set, Node validator conformance, cross-projection rejection.
  const listResponse = await meili(
    `/indexes/docfabric_admin_v1/documents?filter=${encodeURIComponent(`projectId = "${projectId}"`)}&limit=100`,
  );
  assert.equal(listResponse.status, 200);
  const indexed = (await listResponse.json()).results;
  assert(indexed.length >= 1, "project documents indexed");
  for (const doc of indexed) {
    assert.deepEqual(
      Object.keys(doc).sort(),
      schemaFields,
      `index document field set drifted: ${Object.keys(doc).sort()}`,
    );
    const adminVerdict = validator.validate(doc, "admin");
    assert.equal(
      adminVerdict.verdict,
      "valid",
      `Node admin schema: ${JSON.stringify(adminVerdict.issues)}`,
    );
    const readerVerdict = validator.validate(doc, "reader");
    assert.equal(readerVerdict.verdict, "invalid");
    assert.deepEqual(readerVerdict.issues, [
      {
        path: "/projection",
        code: "isolation",
        message:
          "document declares projection 'admin' but is validated as 'reader'",
      },
    ]);
  }
  console.log(
    `PASS: ${indexed.length} indexed documents carry exactly the closed schema field set (no ACL), validate as admin and are rejected by the reader schema`,
  );

  // ------------------------------------------------------------- scenario 3
  // Permission changes are acknowledged but never re-index:
  // space_grant grant + revoke, document_grant + custom mode, project_membership.
  const permissionFreeze = JSON.stringify(await meiliDoc(key));
  let permissionView = await op(
    "GET",
    `/projects/${projectId}/permissions?spaceId=${space}`,
    admin.bearerToken,
  );
  assert.equal(permissionView.status, 200);
  let update = await op(
    "PUT",
    `/projects/${projectId}/permissions?spaceId=${space}`,
    admin.bearerToken,
    { userId: "search-viewer", role: "editor" },
    { "If-Match": etagOf(permissionView) },
  );
  assert.equal(
    update.status,
    200,
    `space grant: ${JSON.stringify(update.body)}`,
  );
  permissionView = await op(
    "GET",
    `/projects/${projectId}/permissions?spaceId=${space}`,
    admin.bearerToken,
  );
  update = await op(
    "PUT",
    `/projects/${projectId}/permissions?spaceId=${space}`,
    admin.bearerToken,
    { userId: "search-viewer", role: null },
    { "If-Match": etagOf(permissionView) },
  );
  assert.equal(
    update.status,
    200,
    `space revoke: ${JSON.stringify(update.body)}`,
  );
  permissionView = await op(
    "GET",
    `/projects/${projectId}/permissions?documentId=${documentId}`,
    admin.bearerToken,
  );
  update = await op(
    "PUT",
    `/projects/${projectId}/permissions?documentId=${documentId}`,
    admin.bearerToken,
    { userId: "search-writer", role: "viewer", mode: "custom" },
    { "If-Match": etagOf(permissionView) },
  );
  assert.equal(
    update.status,
    200,
    `document grant + custom mode: ${JSON.stringify(update.body)}`,
  );
  permissionView = await op(
    "GET",
    `/projects/${projectId}/permissions?documentId=${documentId}`,
    admin.bearerToken,
  );
  update = await op(
    "PUT",
    `/projects/${projectId}/permissions?documentId=${documentId}`,
    admin.bearerToken,
    { userId: "search-writer", role: null, mode: "inherit" },
    { "If-Match": etagOf(permissionView) },
  );
  assert.equal(
    update.status,
    200,
    `document grant revoke: ${JSON.stringify(update.body)}`,
  );
  permissionView = await op(
    "GET",
    `/projects/${projectId}/permissions`,
    admin.bearerToken,
  );
  update = await op(
    "PUT",
    `/projects/${projectId}/permissions`,
    admin.bearerToken,
    { userId: "search-viewer", role: "administrator" },
    { "If-Match": etagOf(permissionView) },
  );
  assert.equal(
    update.status,
    200,
    `project membership grant: ${JSON.stringify(update.body)}`,
  );
  permissionView = await op(
    "GET",
    `/projects/${projectId}/permissions`,
    admin.bearerToken,
  );
  update = await op(
    "PUT",
    `/projects/${projectId}/permissions`,
    admin.bearerToken,
    { userId: "search-viewer", role: "viewer" },
    { "If-Match": etagOf(permissionView) },
  );
  assert.equal(
    update.status,
    200,
    `project membership revoke: ${JSON.stringify(update.body)}`,
  );
  await workerIdle(5);
  const permissionEvents = sql(
    `SELECT count(*) FROM outbox_events e
     WHERE e.payload->'target'->>'kind' IN ('project_membership','space_grant','document_grant')
       AND e.processed_at IS NOT NULL;`,
  );
  assert(
    Number(permissionEvents) >= 6,
    `permission events processed: ${permissionEvents}`,
  );
  const permissionInbox = sql(
    `SELECT count(*) FROM search_projection_inbox i
     JOIN outbox_events e ON e.id = i.event_id
     WHERE e.payload->'target'->>'kind' IN ('project_membership','space_grant','document_grant');`,
  );
  assert.equal(permissionInbox, "0", "permission events must never re-index");
  assert.equal(
    JSON.stringify(await meiliDoc(key)),
    permissionFreeze,
    "index document unchanged by permission changes",
  );
  console.log(
    "PASS: 6 grant/revoke/custom-mode permission events processed with zero projection writes; index byte-identical",
  );

  // ------------------------------------------------------------- scenario 4
  // Archive scope: Space archive keeps admin searchability; document_grant
  // exceptions are not baked in (already asserted by the frozen field set).
  const archivedSpace = await op(
    "POST",
    `/spaces/${space}/archive`,
    admin.bearerToken,
    undefined,
    idem(),
  );
  assert.equal(
    archivedSpace.status,
    200,
    `space archive: ${JSON.stringify(archivedSpace.body)}`,
  );
  assert.equal(archivedSpace.body.lifecycle, "archived");
  await workerIdle(5);
  await waitForDoc(
    key,
    (doc) => doc.editorialState === "archived",
    "archived document still indexed after space archive",
  );
  assert.equal(
    JSON.stringify(await meiliDoc(key)),
    permissionFreeze,
    "space archive re-projects identical content (visibility is query-time)",
  );
  console.log(
    "PASS: archived Space documents remain projected; space-archive trigger changed no projection field",
  );

  // ------------------------------------------------------------- scenario 5
  // Meilisearch failure: honest retry, dead letter, rebuild recovery.
  await stopProcess(goodWorker.child, "good worker");
  const recoverySpaceResponse = await op(
    "POST",
    `/projects/${projectId}/spaces`,
    admin.bearerToken,
    { name: "恢复" },
    idem(),
  );
  assert.equal(recoverySpaceResponse.status, 201);
  const recoverySpace = recoverySpaceResponse.body.spaceId;
  // The second project is created through the real API by the administrator
  // and stays document-free: its rebuild must write exactly nothing.
  const secondProjectResponse = await op(
    "POST",
    "/projects",
    admin.bearerToken,
    {
      name: "Search Recovery",
      organizationId: "search-org",
      defaultLocale: "en",
    },
    idem(),
  );
  assert.equal(
    secondProjectResponse.status,
    201,
    `project created: ${JSON.stringify(secondProjectResponse.body)}`,
  );
  const recoveryProjectId = secondProjectResponse.body.projectId;
  const brokenWorker = startWorker("http://127.0.0.1:1", 2, "200ms");
  const recoveryDoc = await op(
    "POST",
    `/spaces/${recoverySpace}/documents`,
    admin.bearerToken,
    {
      locale: "en",
      title: "Recovery Document",
      audience: "Internal",
      body: kdoc("recovery needle porcupine"),
      membership: { collectionIds: [], primaryCollectionId: null },
    },
    idem(),
  );
  // The document belongs to the FIRST project (space owner); the second
  // project stays empty to prove rebuild writes exactly the truth set.
  assert.equal(
    recoveryDoc.status,
    201,
    `recovery document: ${JSON.stringify(recoveryDoc.body)}`,
  );
  const recoveryDocumentId = recoveryDoc.body.documentId;
  const recoveryKey = `adm:${projectId}:${recoveryDocumentId}:en`;
  await until(
    async () =>
      sql(
        `SELECT count(*) FROM outbox_events WHERE aggregate_id='${recoveryDocumentId}' AND attempts >= 2 AND processed_at IS NULL;`,
      ) !== "0",
    "document events dead-lettered with the engine unreachable",
    30000,
  );
  const deadLetter = sql(
    `SELECT last_error FROM outbox_events WHERE aggregate_id='${recoveryDocumentId}' AND last_error IS NOT NULL LIMIT 1;`,
  );
  assert.match(
    deadLetter,
    /admin search projection/,
    `dead-letter reason: ${deadLetter}`,
  );
  assert.equal(
    await meiliDoc(recoveryKey),
    null,
    "nothing reached the index while the engine was down",
  );
  await stopProcess(brokenWorker.child, "broken worker");

  // Rebuild from truth recovers what the dead letters missed.
  command(path.join(temp, "rebuild"), ["--project", projectId], {
    cwd: root,
    env: {
      ...workerEnv(meiliBase, 5, "300ms"),
      PGDATABASE: database,
    },
  });
  const recovered = await waitForDoc(
    recoveryKey,
    (doc) => doc.editorialState === "draft" && /porcupine/.test(doc.bodyText),
    "rebuild recovered the dead-lettered document",
  );
  assert.equal(recovered.audience, "Internal");
  const emptyRebuild = command(
    path.join(temp, "rebuild"),
    ["--project", recoveryProjectId],
    {
      cwd: root,
      env: { ...workerEnv(meiliBase, 5, "300ms"), PGDATABASE: database },
    },
  );
  assert.match(emptyRebuild, /written=0 deleted=0/);
  console.log(
    "PASS: engine-down events retried then dead-lettered in place; project rebuild recovered the exact truth; empty project rebuilt to zero",
  );

  // Stale index content is removed by rebuild (no lingering visibility).
  const staleKey = `adm:${projectId}:stale-document-x:en`;
  const staleTask = await meili(`/indexes/docfabric_admin_v1/documents`, {
    method: "POST",
    body: JSON.stringify([
      {
        schema: "search-projection",
        version: 1,
        projection: "admin",
        documentKey: staleKey,
        indexId: engineKey(staleKey),
        kind: "document",
        projectId,
        spaceId: space,
        documentId: "stale-document-x",
        locale: "en",
        editorialState: "draft",
        workingCopyVersion: "stale",
        approvedRevision: null,
        reviewRevision: null,
        title: "Stale Ghost",
        bodyText: "ghost",
        audience: "Public",
        applicableProductVersionIds: [],
        ownerUserId: null,
        updatedAt: "2026-11-02T00:00:00.000000Z",
      },
    ]),
  });
  assert.equal(staleTask.status, 202);
  await until(
    async () => (await meiliDoc(staleKey)) !== null,
    "stale document indexed",
  );
  command(path.join(temp, "rebuild"), ["--project", projectId], {
    cwd: root,
    env: { ...workerEnv(meiliBase, 5, "300ms"), PGDATABASE: database },
  });
  await until(
    async () => (await meiliDoc(staleKey)) === null,
    "stale document deleted by rebuild",
  );
  console.log(
    "PASS: rebuild removed an injected stale key — removed content cannot linger in the index",
  );

  // Incremental delivery resumes after recovery.
  const goodWorker2 = startWorker(meiliBase, 5, "300ms");
  const recoveryDraft = await op(
    "GET",
    `/documents/${recoveryDocumentId}/draft?locale=en`,
    admin.bearerToken,
  );
  const recoverySave = await op(
    "PUT",
    `/documents/${recoveryDocumentId}/draft?locale=en`,
    admin.bearerToken,
    {
      title: "Recovery Document",
      audience: "Internal",
      applicableProductVersionIds: [],
      body: kdoc("recovery resumed needle wallaby"),
      expectedApprovedRevision: null,
    },
    { "If-Match": etagOf(recoveryDraft) },
  );
  assert.equal(
    recoverySave.status,
    200,
    `recovery save: ${JSON.stringify(recoverySave.body)}`,
  );
  await waitForDoc(
    recoveryKey,
    (doc) => /wallaby/.test(doc.bodyText),
    "incremental delivery resumed after dead-letter recovery",
  );

  // ------------------------------------------------------------- scenario 6
  // Event-driven increments and rebuild converge on the same documents.
  await workerIdle(5);
  const projectFilter = encodeURIComponent(`projectId = "${projectId}"`);
  /** @param {string} query @returns {Promise<any[]>} */
  const listIndex = async (query) =>
    (
      await (
        await meili(`/indexes/docfabric_admin_v1/documents?${query}`)
      ).json()
    ).results;
  /** @type {Record<string, string>} */
  const before = {};
  const beforeList = await listIndex(`filter=${projectFilter}&limit=100`);
  for (const doc of beforeList) before[doc.documentKey] = JSON.stringify(doc);
  command(path.join(temp, "rebuild"), ["--project", projectId], {
    cwd: root,
    env: { ...workerEnv(meiliBase, 5, "300ms"), PGDATABASE: database },
  });
  await until(async () => {
    const afterList = await listIndex(`filter=${projectFilter}&limit=100`);
    return (
      afterList.length === beforeList.length &&
      afterList.every((doc) => before[doc.documentKey] === JSON.stringify(doc))
    );
  }, "rebuild equals event-driven index content");
  const truthKeys = sql(
    `SELECT coalesce(string_agg('adm:' || d.project_id || ':' || d.id || ':' || v.locale, ',' ORDER BY d.id, v.locale), '')
     FROM documents d JOIN document_variants v ON v.document_id = d.id WHERE d.project_id = '${projectId}';`,
  );
  const indexKeys = (
    await listIndex(`filter=${projectFilter}&limit=100&fields=documentKey`)
  )
    .map((doc) => doc.documentKey)
    .sort()
    .join(",");
  assert.equal(
    indexKeys,
    truthKeys.split(",").filter(Boolean).sort().join(","),
    "index keys equal the truth keys exactly",
  );
  await stopProcess(goodWorker2.child, "second good worker");
  console.log(
    "PASS: rebuild and event-driven increments converge; index keys equal the truth keys",
  );

  // ------------------------------------------------------------- scenario 7
  // Rebuild matrix (P4-T007): convergence is idempotent, an unreachable
  // engine fails the rebuild without deleting anything, and the admin
  // rebuild never touches the reader index.
  const rebuildEnv = {
    ...workerEnv(meiliBase, 5, "300ms"),
    PGDATABASE: database,
  };
  /** @type {() => Promise<any[]>} */
  const listProjectDocs = async () => {
    for (;;) {
      const response = await meili(
        `/indexes/docfabric_admin_v1/documents?filter=${projectFilter}&limit=100`,
      );
      if (response.status === 400) {
        // Settings tasks (filterable attributes) can briefly race a filter
        // query after the worker ensures the index; that is "not ready yet".
        const body = await response.text();
        if (body.includes("invalid_document_filter")) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          continue;
        }
        assert.fail(`list project docs: 400 ${body}`);
      }
      if (response.status !== 200) {
        assert.fail(
          `list project docs: ${response.status} ${await response.text()}`,
        );
      }
      const parsed = await response.json();
      assert(Array.isArray(parsed.results), "list project docs: no results");
      return parsed.results;
    }
  };
  const idempotentBefore = JSON.stringify(await listProjectDocs());
  const idempotentRun = command(
    path.join(temp, "rebuild"),
    ["--project", projectId],
    { cwd: root, env: rebuildEnv },
  );
  assert.match(idempotentRun, /deleted=0/, idempotentRun);
  await until(
    async () => JSON.stringify(await listProjectDocs()) === idempotentBefore,
    "idempotent admin rebuild",
  );
  assert.equal(
    (await meili("/indexes/docfabric_reader_v1")).status,
    404,
    "admin rebuild never creates the reader index",
  );
  console.log(
    "PASS: admin rebuild is idempotent — second run wrote the same keys and deleted nothing",
  );

  // An unreachable engine must fail the rebuild honestly: exit 1 and no
  // deletion. The previously indexed content stays intact for recovery.
  docker("stop", meiliContainer);
  let rebuildEngineDown = false;
  for (let i = 0; i < 100 && !rebuildEngineDown; i++) {
    try {
      await fetch(`${meiliBase}/health`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    } catch {
      rebuildEngineDown = true;
    }
  }
  assert(rebuildEngineDown, "Meilisearch did not stop for the rebuild matrix");
  const failedRebuild = spawnSync(
    path.join(temp, "rebuild"),
    ["--project", projectId],
    { cwd: root, env: rebuildEnv, encoding: "utf8" },
  );
  assert.equal(
    failedRebuild.status,
    1,
    `rebuild must exit 1 without the engine: ${failedRebuild.stderr}`,
  );
  docker("start", meiliContainer);
  // Docker may reassign the ephemeral host port on start.
  meiliBase = `http://127.0.0.1:${docker("port", meiliContainer, "7700/tcp").split(":").at(-1)}`;
  await until(async () => {
    try {
      return (await fetch(`${meiliBase}/health`)).ok;
    } catch {
      return false;
    }
  }, "Meilisearch restart health for the rebuild matrix");
  assert.equal(
    JSON.stringify(await listProjectDocs()),
    idempotentBefore,
    "a failed rebuild must not delete or rewrite the previous index",
  );
  console.log(
    "PASS: admin rebuild failed honestly with the engine down and left the index intact",
  );

  // ------------------------------------------------------------- scenario 8
  // Duplicate delivery (P4-T007): an already-projected event is acknowledged
  // from the inbox without any engine task; the crash window (index written,
  // inbox not committed) replays into the same documents, never duplicates.
  const deliveryWorker = startWorker(meiliBase, 5, "300ms");
  const taskTotal = async () =>
    (await (await meili("/tasks?limit=1")).json()).total;
  const delivered = sql(
    `SELECT e.id FROM outbox_events e
     JOIN search_projection_inbox i ON i.event_id=e.id AND i.consumer='admin-search-projection-v1'
     WHERE e.project_id='${projectId}' AND e.payload->'target'->>'kind'='document'
       AND e.payload->>'operation' IN ('document-create','document-update')
       AND e.processed_at IS NOT NULL
     ORDER BY e.occurred_at DESC;`,
  )
    .split("\n")
    .filter(Boolean);
  assert(delivered.length >= 2, "two delivered document events required");
  /** @param {string} eventId @param {boolean} inboxKept */
  const redeliver = async (eventId, inboxKept) => {
    if (!inboxKept)
      sql(
        `DELETE FROM search_projection_inbox WHERE consumer='admin-search-projection-v1' AND event_id='${eventId}';`,
      );
    sql(
      `UPDATE outbox_events SET processed_at=NULL, attempts=0, last_error=NULL, available_at=now() WHERE id='${eventId}';`,
    );
    await until(
      async () =>
        sql(
          `SELECT processed_at IS NOT NULL FROM outbox_events WHERE id='${eventId}';`,
        ) === "t",
      "redelivered event processed",
      30000,
    );
  };
  const deliveryBefore = JSON.stringify(await listProjectDocs());
  const tasksBefore = await taskTotal();
  await redeliver(delivered[0], true);
  assert.equal(
    await taskTotal(),
    tasksBefore,
    "inbox-hit redelivery must not submit an engine task",
  );
  assert.equal(
    sql(
      `SELECT count(*) FROM search_projection_inbox WHERE consumer='admin-search-projection-v1' AND event_id='${delivered[0]}';`,
    ),
    "1",
    "duplicate delivery keeps exactly one inbox row",
  );
  assert.equal(
    JSON.stringify(await listProjectDocs()),
    deliveryBefore,
    "inbox-hit redelivery must not rewrite the index",
  );
  console.log(
    "PASS: duplicate admin delivery was acknowledged by the inbox without any index write",
  );

  const tasksBeforeReplay = await taskTotal();
  await redeliver(delivered[1], false);
  assert(
    (await taskTotal()) > tasksBeforeReplay,
    "crash-window replay must rewrite the documents",
  );
  assert.equal(
    sql(
      `SELECT count(*) FROM search_projection_inbox WHERE consumer='admin-search-projection-v1' AND event_id='${delivered[1]}';`,
    ),
    "1",
    "replayed event restored exactly one inbox row",
  );
  const replayedDocs = await listProjectDocs();
  assert.equal(
    replayedDocs.length,
    JSON.parse(deliveryBefore).length,
    "replay must not add documents",
  );
  assert.equal(
    new Set(replayedDocs.map((doc) => doc.documentKey)).size,
    replayedDocs.length,
    "replay must not duplicate document keys",
  );
  assert.equal(
    JSON.stringify(replayedDocs),
    deliveryBefore,
    "replay converges to identical documents",
  );
  await stopProcess(deliveryWorker.child, "delivery worker");
  console.log(
    "PASS: crash-window redelivery converged the admin index without duplicate documents",
  );

  console.log(
    "PASS: P4-T002 admin projection delivered against real PostgreSQL + RustFS + Meilisearch + Core server + Worker — four editorial states from WorkingCopy truth, exact review/approval pointers, zero permission fields, cross-projection rejection, permission changes without re-index, archive semantics, engine-failure retry/dead-letter, project-located rebuild recovery and stale cleanup.",
  );
  console.log(
    "LIMIT: query-time permission filtering (title/snippet/highlight/pagination/count denial leakage), the admin search HTTP API and pages remain P4-T003 scope; reader indexing is P4-T004; no Chinese tokenization, metrics or retry matrix is claimed here.",
  );
} catch (error) {
  if (dumpDiagnosticsOuter) await dumpDiagnosticsOuter(error);
  throw error;
} finally {
  for (const child of processes)
    if (child.exitCode === null) child.kill("SIGKILL");
  docker("rm", "--force", "--volumes", container);
  docker("rm", "--force", "--volumes", storageContainer);
  docker("rm", "--force", "--volumes", meiliContainer);
  fs.rmSync(temp, { recursive: true, force: true });
  console.log(
    "Disposable PostgreSQL, RustFS and Meilisearch containers removed.",
  );
}
