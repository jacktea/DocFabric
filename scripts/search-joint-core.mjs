// P4-T008: first-document closed loop and search joint acceptance. Disposable
// PostgreSQL + RustFS + real Meilisearch (compose-pinned digest) + the real
// Core server + the real Worker binary + a real Astro static export + headless
// Chrome.
//
// One narrative, executed over real HTTP: create -> WorkingCopy save -> freeze
// the exact Revision -> submit -> approve -> Site/sources/navigation -> snapshot
// + authenticated preview -> Worker build -> explicit activation -> admin
// search (WorkingCopy and editorial states) and anonymous reader search (only
// the active Publication) -> a later approval + second activation -> artifact
// rollback -> query-time permission revocation/regrant -> engine outage with
// honest 503 and non-destructive rebuild -> idempotent rebuild with stale-key
// removal -> the final reader /search page -> explicit deactivation.
//
// The four search surfaces are the delivered P4-T003/T005 operations; the
// rebuilds are the delivered P4-T002/T004 commands. This script only chains
// them into the Phase 1..4 first-document acceptance and never reimplements
// their logic.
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

/** @typedef {Record<string, any>} AnyRecord */

const root = process.cwd();
const container = `docfabric-search-joint-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-search-joint-"));
const database = "search_joint_test";
const meiliKey = "search-joint-" + crypto.randomBytes(12).toString("hex");
const projectId = "search-joint";
const orgId = "search-joint-org";
const adminUserId = "search-joint-admin";
const viewerUserId = "search-joint-viewer";
const dist = path.join(root, "apps/site-renderer/dist");
const screenshots = path.join(root, "docs/issues/evidence/screenshots");
fs.mkdirSync(screenshots, { recursive: true });
const migrationManifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
/** @type {import("node:child_process").ChildProcess[]} */
const processes = [];
/** @type {string} */
let meiliBase = "";
/** @type {import("node:http").Server | undefined} */
let frontend;
/** @type {import("playwright").Browser | undefined} */
let browser;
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
  return await fetch(meiliBase + pathAndQuery, {
    ...init,
    headers: {
      Authorization: `Bearer ${meiliKey}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}
/** @param {string} filter @param {string} index @returns {Promise<any[]>} */
async function indexDocuments(index, filter) {
  const response = await meili(
    `/indexes/${index}/documents?filter=${encodeURIComponent(filter)}&limit=100`,
  );
  if (response.status === 404) return [];
  if (response.status === 400) {
    const body = await response.text();
    // The consumer creates the index and then awaits its settings; a poll in
    // that window is "not ready yet", not a failure.
    if (body.includes("invalid_document_filter")) return [];
    assert.fail(`list ${index} documents: 400 ${body}`);
  }
  assert.equal(response.status, 200, `list ${index} documents`);
  const results = (await response.json()).results;
  return results.sort((/** @type {any} */ a, /** @type {any} */ b) =>
    String(a.indexId).localeCompare(String(b.indexId)),
  );
}
/** Wait for one Meilisearch task so an injected stale write is visible. @param {number} uid */
async function awaitMeiliTask(uid) {
  return await until(async () => {
    const response = await meili(`/tasks/${uid}`);
    assert.equal(response.status, 200, "read Meilisearch task");
    const task = await response.json();
    if (task.status === "failed")
      throw new Error(`Meilisearch task failed: ${task.error?.message}`);
    return task.status === "succeeded";
  }, `Meilisearch task ${uid}`);
}
/** @param {string} siteId @returns {Promise<any[]>} */
const readerDocuments = (siteId) =>
  indexDocuments("docfabric_reader_v1", `siteId = "${siteId}"`);
/** @returns {Promise<any[]>} */
const adminDocuments = () =>
  indexDocuments("docfabric_admin_v1", `projectId = "${projectId}"`);
/** Worker idleness: nothing claimable remains. @param {number} maxAttempts */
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
    `Search joint acceptance: cwd=${root}; containers=${container}/-storage/-meili; database=${database}`,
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
  // Pinned host port: docker restart reassigns ephemeral `--publish host::`
  // ports (P4-T004 lesson) and the outage/recovery segment restarts the engine.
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
    `--env`,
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
  console.log(`Meilisearch ready on ${meiliBase} (${meiliImage})`);

  const dbEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "search-joint-test",
    DOCFABRIC_S3_PREFIX: "search-joint-test/",
  };
  const credential = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        adminUserId,
        "--organization-id",
        orgId,
        "--display-name",
        "Search Joint Admin",
        "--organization-name",
        "Search Joint Org",
      ],
      { cwd: path.join(root, "backend"), env: dbEnv },
    ),
  );
  sql(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','${orgId}','Search Joint','en','sj1');
       INSERT INTO project_memberships VALUES('${projectId}','${adminUserId}','administrator');`);

  // A plain Project viewer whose Space access is decided at query time. Its
  // credential is created directly because the bootstrap CLI is a one-shot
  // operator tool, not a user-management API.
  const viewerToken =
    "search-joint-viewer-" + crypto.randomBytes(20).toString("hex");
  const viewerHash = crypto
    .createHash("sha256")
    .update(viewerToken)
    .digest("hex");
  sql(`INSERT INTO users(id,display_name) VALUES('${viewerUserId}','Viewer');
       INSERT INTO organization_memberships VALUES('${orgId}','${viewerUserId}','viewer');
       INSERT INTO project_memberships VALUES('${projectId}','${viewerUserId}','viewer');
       INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES('${viewerHash}','${viewerUserId}',clock_timestamp()+interval '1 day');`);

  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const address = reserve.address();
  assert(address && typeof address !== "string");
  const port = address.port;
  await new Promise((resolve) => reserve.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const api = `${base}/api/v1`;
  const server = spawn(path.join(temp, "server"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${port}`,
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

  /** @param {string} method @param {string} route @param {any} [body] @param {Record<string,string>} [headers] */
  const request = async (method, route, body, headers = {}) => {
    const response = await fetch(api + route, {
      method,
      headers: {
        Authorization: `Bearer ${credential.bearerToken}`,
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
      cacheControl: response.headers.get("cache-control"),
    };
  };
  const op = request;
  const idem = () => ({
    "Idempotency-Key": `search-joint-${crypto.randomUUID()}`,
  });
  /** @param {any} result @returns {string} */
  const etagOf = (result) => {
    assert(
      result.etag,
      `response carried no ETag: ${JSON.stringify(result.body)}`,
    );
    return result.etag;
  };
  /** @param {any} result @param {string} label */
  const ok = (result, label) => {
    assert(
      result.status >= 200 && result.status < 300,
      `${label}: HTTP ${result.status} ${JSON.stringify(result.body)}`,
    );
    return result.body;
  };
  /** @param {string} token @param {string} method @param {string} route */
  const requestAs = async (token, method, route) => {
    const response = await fetch(api + route, {
      method,
      headers: { Authorization: `Bearer ${token}`, accept: "application/json" },
    });
    const text = await response.text();
    /** @type {any} */
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { status: response.status, body: parsed };
  };
  /** Anonymous reader search over the Core gateway. @param {string} siteId @param {{q: string, locale?: string, limit?: number}} params */
  const searchSite = async (siteId, params) => {
    const query = new URLSearchParams({ q: params.q });
    if (params.locale) query.set("locale", params.locale);
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    const response = await fetch(
      `${api}/public/sites/${siteId}/search?${query.toString()}`,
      { headers: { accept: "application/json" } },
    );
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
      cacheControl: response.headers.get("cache-control"),
    };
  };
  /** Denial bodies carry only the five problem fields. @param {any} body */
  const assertDenialShape = (body) => {
    assert(body && typeof body === "object" && !Array.isArray(body));
    assert.deepEqual(
      Object.keys(body).sort(),
      ["code", "status", "title", "traceId", "type"],
      "denial body must carry exactly the problem fields",
    );
    for (const forbidden of ["items", "total", "facets", "hits", "count"])
      assert(!(forbidden in body), `denial body leaked ${forbidden}`);
  };
  /** @param {string} surface */
  const metricCount = (surface) =>
    Number(
      sql(
        `SELECT count(*) FROM search_query_metrics WHERE surface='${surface}';`,
      ),
    );
  /** @param {string} text */
  const kdoc = (text) => ({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: "sj-h1",
        attrs: { level: 2 },
        content: [{ type: "text", text: "Closed Loop" }],
      },
      { type: "paragraph", id: "sj-p1", content: [{ type: "text", text }] },
    ],
  });

  /** @type {{child: import("node:child_process").ChildProcess, output: () => string}[]} */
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
    const output = () => chunks.join("");
    workerProbes.push({ child, output });
    return { child, output };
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
  /** @param {unknown} error */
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
            `SELECT e.id, e.payload->'target'->>'kind' AS kind, e.attempts,
                    e.processed_at IS NOT NULL AS processed, coalesce(e.last_error,'')
             FROM outbox_events e ORDER BY e.occurred_at DESC LIMIT 20;`,
          ),
      );
    } catch {
      console.error("database diagnostics unavailable");
    }
  };
  dumpDiagnosticsOuter = dumpDiagnostics;

  const worker = startWorker(meiliBase, 5, "300ms");

  // -------------------------------------------------------------- content
  const space = ok(
    await op(
      "POST",
      `/projects/${projectId}/spaces`,
      { name: "Guides" },
      idem(),
    ),
    "space created",
  ).spaceId;
  /** @param {string} title @param {string} text */
  const createDoc = async (title, text) => {
    const created = await op(
      "POST",
      `/spaces/${space}/documents`,
      {
        locale: "en",
        title,
        audience: "Public",
        body: kdoc(text),
        membership: { collectionIds: [], primaryCollectionId: null },
      },
      idem(),
    );
    assert.equal(
      created.status,
      201,
      `create ${title}: ${JSON.stringify(created.body)}`,
    );
    return created.body.documentId;
  };
  /** @param {string} documentId @param {number | null} expectedApproved */
  const submitAndApprove = async (documentId, expectedApproved) => {
    const draft = await op("GET", `/documents/${documentId}/draft?locale=en`);
    ok(draft, "read draft");
    const frozen = await op(
      "POST",
      `/documents/${documentId}/revisions?locale=en`,
      {
        expectedWorkingCopyVersion: draft.body.workingCopyVersion,
        expectedApprovedRevision: expectedApproved,
      },
      idem(),
    );
    assert.equal(
      frozen.status,
      201,
      `freeze ${documentId}: ${JSON.stringify(frozen.body)}`,
    );
    const revision = frozen.body.revision;
    const review = await op(
      "GET",
      `/documents/${documentId}/editorial?locale=en`,
    );
    ok(review, "read editorial");
    ok(
      await op(
        "POST",
        `/documents/${documentId}/editorial?locale=en`,
        {
          action: "submit",
          revision,
          expectedApprovedRevision: expectedApproved,
        },
        { ...idem(), "If-Match": etagOf(review) },
      ),
      `submit ${documentId}`,
    );
    const editorial = await op(
      "GET",
      `/documents/${documentId}/editorial?locale=en`,
    );
    ok(editorial, "read editorial after submit");
    ok(
      await op(
        "POST",
        `/documents/${documentId}/editorial?locale=en`,
        {
          action: "approve",
          revision,
          expectedApprovedRevision: expectedApproved,
          reason: "search joint acceptance",
        },
        { ...idem(), "If-Match": etagOf(editorial) },
      ),
      `approve ${documentId}`,
    );
    return revision;
  };
  const documentId = await createDoc(
    "Closed Loop Guide",
    "closed-loop-needle-v1 quartz lantern marks the first revision",
  );
  await workerIdle(5);
  // The authenticated management query (`searchProject`) is the admin surface.
  /** @param {string} q */
  const adminSearch = async (q) => {
    const result = await op(
      "GET",
      `/projects/${projectId}/search?q=${encodeURIComponent(q)}`,
    );
    assert.equal(
      result.status,
      200,
      `admin search: ${JSON.stringify(result.body)}`,
    );
    return result.body;
  };
  /** @param {any} body @param {number} expected @param {string} label */
  const assertTotal = (body, expected, label) => {
    assert.equal(body.total, expected, `${label}: ${JSON.stringify(body)}`);
  };
  {
    const body = await adminSearch("quartz lantern");
    assertTotal(body, 1, "admin draft before approval");
    assert.equal(body.items[0].editorialState, "draft");
  }
  // Edit save: the management index follows the WorkingCopy text.
  {
    const draft = await op("GET", `/documents/${documentId}/draft?locale=en`);
    ok(draft, "read draft for edit");
    ok(
      await op(
        "PUT",
        `/documents/${documentId}/draft?locale=en`,
        {
          expectedApprovedRevision: draft.body.approvedRevision,
          title: "Closed Loop Guide",
          audience: "Public",
          applicableProductVersionIds: draft.body.applicableProductVersionIds,
          body: kdoc(
            "closed-loop-needle-v1 quartz lantern marks the first revision edited by the author before review",
          ),
        },
        { ...idem(), "If-Match": etagOf(draft) },
      ),
      "save WorkingCopy edit",
    );
    await workerIdle(5);
    const body = await adminSearch("quartz lantern");
    assertTotal(body, 1, "admin edited draft");
    assert.match(
      body.items[0].bodySnippet,
      /edited by the author/,
      "admin index did not follow the WorkingCopy edit",
    );
  }
  await submitAndApprove(documentId, null);
  await workerIdle(5);
  {
    const body = await adminSearch("quartz lantern");
    assertTotal(body, 1, "admin approved revision");
    assert.equal(body.items[0].editorialState, "approved");
    assert.equal(body.items[0].approvedRevision, 1);
  }
  // An unpublished WorkingCopy edit is management-only from now on.
  {
    const draft = await op("GET", `/documents/${documentId}/draft?locale=en`);
    ok(draft, "read draft after approval");
    ok(
      await op(
        "PUT",
        `/documents/${documentId}/draft?locale=en`,
        {
          expectedApprovedRevision: draft.body.approvedRevision,
          title: "Closed Loop Guide",
          audience: "Public",
          applicableProductVersionIds: draft.body.applicableProductVersionIds,
          body: kdoc(
            "unpublished-draft-needle ember drift stays in the editing room",
          ),
        },
        { ...idem(), "If-Match": etagOf(draft) },
      ),
      "save unpublished draft edit",
    );
    await workerIdle(5);
    assertTotal(await adminSearch("ember drift"), 1, "admin unpublished draft");
  }
  console.log(
    "PASS: joint closed loop created, saved, submitted, approved and snapshotted the exact first document",
  );

  // ------------------------------------------------------------- site setup
  const site = ok(
    await op(
      "POST",
      `/projects/${projectId}/sites`,
      {
        name: "Search Joint Center",
        template: "help-center",
        ownerUserId: adminUserId,
      },
      idem(),
    ),
    "site created",
  ).siteId;
  const siteBase = `/sites/${site}`;
  {
    const siteRead = await op("GET", siteBase);
    ok(siteRead, "read site");
    const siteDraft = siteRead.body.draft;
    siteDraft.enabledLocales = ["en"];
    siteDraft.missingLocalePolicy = "hide";
    siteDraft.fallbackLocale = null;
    siteDraft.themePreset = "help-center";
    ok(
      await op("PUT", siteBase + "/draft", siteDraft, {
        ...idem(),
        "If-Match": etagOf(siteRead),
      }),
      "site draft updated",
    );
    const sourcesRead = await op("GET", siteBase + "/sources");
    ok(sourcesRead, "read sources");
    ok(
      await op(
        "PUT",
        siteBase + "/sources",
        {
          sources: [
            {
              kind: "space",
              label: "Guides",
              spaceId: space,
              collectionId: null,
            },
          ],
        },
        { ...idem(), "If-Match": etagOf(sourcesRead) },
      ),
      "sources updated",
    );
    const navigation = {
      nodes: [
        {
          kind: "group",
          nodeId: "grp-guides",
          label: "Guides",
          route: "/guides",
          documentId: null,
          spaceId: null,
          collectionId: null,
          children: [
            {
              kind: "page",
              nodeId: "pg-1",
              label: "Closed Loop Guide",
              route: "/guide",
              children: null,
              documentId,
              spaceId: null,
              collectionId: null,
            },
          ],
        },
      ],
    };
    const navRead = await op("GET", siteBase + "/navigation");
    ok(navRead, "read navigation");
    ok(
      await op("PUT", siteBase + "/navigation", navigation, {
        ...idem(),
        "If-Match": etagOf(navRead),
      }),
      "navigation updated",
    );
    console.log("PASS: site draft, sources and navigation configured.");
  }
  /** @returns {Promise<{publicationId: string, buildId: string}>} */
  const publish = async () => {
    const snapshot = await op("POST", siteBase + "/publications", {}, idem());
    assert(
      snapshot.status === 200 || snapshot.status === 201,
      `snapshot: ${snapshot.status} ${JSON.stringify(snapshot.body)}`,
    );
    const publicationId = snapshot.body.publicationId;
    const build = await op(
      "POST",
      `${siteBase}/publications/${publicationId}/builds`,
      { retryOf: null },
      idem(),
    );
    assert(
      build.status === 200 || build.status === 201,
      `build: ${build.status} ${JSON.stringify(build.body)}`,
    );
    const buildId = build.body.buildId;
    for (let i = 0; i < 300; i++) {
      const detail = await op("GET", `${siteBase}/builds/${buildId}`);
      ok(detail, "read build");
      if (detail.body.state === "succeeded" || detail.body.state === "failed") {
        assert.equal(
          detail.body.state,
          "succeeded",
          `build failed: ${JSON.stringify(detail.body)}`,
        );
        return { publicationId, buildId };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("build did not finish");
  };
  /** @param {string} buildId */
  const activate = async (buildId) => {
    const comparison = await op(
      "GET",
      `${siteBase}/builds/${buildId}/activation`,
    );
    ok(comparison, "read activation comparison");
    const activated = await op(
      "POST",
      `${siteBase}/builds/${buildId}/activation`,
      { confirmed: true, comparisonToken: comparison.body.comparisonToken },
      idem(),
    );
    assert(
      activated.status === 200 || activated.status === 201,
      `activate: ${activated.status} ${JSON.stringify(activated.body)}`,
    );
  };
  /** @param {string} buildId */
  const rollback = async (buildId) => {
    const comparison = await op(
      "GET",
      `${siteBase}/builds/${buildId}/rollback`,
    );
    ok(comparison, "read rollback comparison");
    const rolled = await op(
      "POST",
      `${siteBase}/builds/${buildId}/rollback`,
      {
        comparisonToken: comparison.body.comparisonToken,
        confirmed: true,
        policyConfirmed: comparison.body.policyChanged,
        reason: "search joint acceptance",
      },
      idem(),
    );
    assert(
      rolled.status === 200 || rolled.status === 201,
      `rollback: ${rolled.status} ${JSON.stringify(rolled.body)}`,
    );
  };

  const cycle1 = await publish();
  await workerIdle(5);
  assert.equal(
    (await readerDocuments(site)).length,
    0,
    "unactivated candidates must not be searchable",
  );
  {
    const before = await searchSite(site, { q: "quartz lantern" });
    assert.equal(before.status, 404, "unactivated reader search must be 404");
    assertDenialShape(before.body);
  }
  // Authenticated preview of the same frozen funnel already carries the exact
  // revision and never the unpublished draft.
  {
    const preview = await op("POST", siteBase + "/previews", {}, idem());
    assert(
      preview.status === 200 || preview.status === 201,
      `preview: ${preview.status} ${JSON.stringify(preview.body)}`,
    );
    const documents = preview.body.snapshot.manifest.documents;
    const entry = documents.find(
      (/** @type {any} */ item) => item.documentId === documentId,
    );
    assert(entry, "preview lost the first document");
    assert.equal(entry.revision, 1);
    assert.equal(entry.title, "Closed Loop Guide");
    assert.ok(
      !JSON.stringify(documents).includes("ember drift"),
      "preview leaked the unpublished draft",
    );
  }
  await activate(cycle1.buildId);
  await workerIdle(5);
  assert.equal(
    (await readerDocuments(site)).length,
    1,
    "activation must project exactly the serving family",
  );
  {
    const result = await searchSite(site, { q: "quartz lantern" });
    assert.equal(
      result.status,
      200,
      `reader search: ${JSON.stringify(result.body)}`,
    );
    assert.equal(result.cacheControl, "no-store");
    assertTotal(result.body, 1, "reader first revision");
    const hit = result.body.items[0];
    assert.equal(hit.documentId, documentId);
    assert.equal(hit.revision, 1);
    assert.equal(hit.title, "Closed Loop Guide");
    assert.match(hit.highlights.bodyText, /<mark>quartz<\/mark>/);
    for (const forbidden of [
      "siteId",
      "publicationId",
      "documentKey",
      "indexId",
      "editorialState",
    ])
      assert.ok(!(forbidden in hit), `reader hit leaked ${forbidden}`);
  }
  {
    const draft = await searchSite(site, { q: "ember drift" });
    assert.equal(draft.status, 200);
    assertTotal(draft.body, 0, "reader unpublished draft");
    assertTotal(await adminSearch("ember drift"), 1, "admin unpublished draft");
  }
  console.log(
    "PASS: joint closed loop built and activated the exact publication; unactivated candidates were never searchable",
  );
  console.log(
    "PASS: admin search saw the WorkingCopy needle while reader search saw only the activated revision",
  );
  console.log(
    "PASS: joint closed loop reader search returned the exact manifest title and body with highlights",
  );

  // --------------------------------------- second revision + second cycle
  {
    const draft = await op("GET", `/documents/${documentId}/draft?locale=en`);
    ok(draft, "read draft for revision two");
    ok(
      await op(
        "PUT",
        `/documents/${documentId}/draft?locale=en`,
        {
          expectedApprovedRevision: draft.body.approvedRevision,
          title: "Closed Loop Guide v2",
          audience: "Public",
          applicableProductVersionIds: draft.body.applicableProductVersionIds,
          body: kdoc(
            "closed-loop-needle-v2 saffron beacon marks the second revision",
          ),
        },
        { ...idem(), "If-Match": etagOf(draft) },
      ),
      "save revision two",
    );
  }
  await submitAndApprove(documentId, 1);
  await workerIdle(5);
  assertTotal(await adminSearch("saffron beacon"), 1, "admin revision two");
  assertTotal(
    await adminSearch("quartz lantern"),
    0,
    "admin revision one gone",
  );
  const cycle2 = await publish();
  await workerIdle(5);
  {
    const before = await searchSite(site, { q: "saffron beacon" });
    assert.equal(before.status, 200, "reader search before cycle2 activation");
    assertTotal(before.body, 0, "reader revision two before activation");
    const old = await searchSite(site, { q: "quartz lantern" });
    assert.equal(old.status, 200);
    assertTotal(old.body, 1, "reader revision one before activation");
  }
  await activate(cycle2.buildId);
  await workerIdle(5);
  {
    const result = await searchSite(site, { q: "saffron beacon" });
    assert.equal(result.status, 200);
    assertTotal(result.body, 1, "reader revision two");
    assert.equal(result.body.items[0].revision, 2);
    assert.equal(result.body.items[0].title, "Closed Loop Guide v2");
    const gone = await searchSite(site, { q: "quartz lantern" });
    assert.equal(gone.status, 200);
    assertTotal(gone.body, 0, "reader revision one after switch");
    assertTotal(await adminSearch("saffron beacon"), 1, "admin after switch");
  }
  console.log(
    "PASS: joint closed loop second approval and activation switched both surfaces without mixing revisions",
  );

  // ------------------------------------------------------------- rollback
  await rollback(cycle1.buildId);
  await workerIdle(5);
  {
    const rolled = await searchSite(site, { q: "quartz lantern" });
    assert.equal(rolled.status, 200);
    assertTotal(rolled.body, 1, "reader rolled back revision");
    assert.equal(rolled.body.items[0].revision, 1);
    const gone = await searchSite(site, { q: "saffron beacon" });
    assert.equal(gone.status, 200);
    assertTotal(gone.body, 0, "reader revision two after rollback");
    // Management indexes editorial truth, not the serving head.
    assertTotal(await adminSearch("saffron beacon"), 1, "admin after rollback");
  }
  console.log(
    "PASS: joint closed loop rollback restored the historical publication on both surfaces",
  );

  // ----------------------------------- permission changes at query time
  const adminIndexBeforeRevocation = JSON.stringify(await adminDocuments());
  {
    const viewer = await requestAs(
      viewerToken,
      "GET",
      `/projects/${projectId}/search?q=${encodeURIComponent("saffron beacon")}`,
    );
    assert.equal(viewer.status, 200);
    assertTotal(viewer.body, 1, "viewer with inherited Space access");
    await stopProcess(worker.child, "worker");
    // Mode restriction is query-time state, not projection content: no Core
    // event is emitted for it (0006 listens to grant rows), so a worker
    // catch-up cannot be the reason the next query is trimmed.
    sql(`UPDATE spaces SET permission_mode='restricted' WHERE id='${space}';`);
    const denied = await requestAs(
      viewerToken,
      "GET",
      `/projects/${projectId}/search?q=${encodeURIComponent("saffron beacon")}`,
    );
    assert.equal(denied.status, 200);
    assertTotal(denied.body, 0, "viewer after restriction");
    for (const name of ["kinds", "editorialStates", "locales", "spaces"])
      for (const value of Object.values(denied.body.facets[name]))
        assert.equal(value, 0, `facet ${name} leaked ${value}`);
    assert.equal(
      JSON.stringify(await adminDocuments()),
      adminIndexBeforeRevocation,
      "restriction must not touch the index",
    );
    // Regrant restores visibility with the same index bytes.
    sql(
      `INSERT INTO space_role_grants(space_id,user_id,role) VALUES('${space}','${viewerUserId}','editor');`,
    );
    const restored = await requestAs(
      viewerToken,
      "GET",
      `/projects/${projectId}/search?q=${encodeURIComponent("saffron beacon")}`,
    );
    assert.equal(restored.status, 200);
    assertTotal(restored.body, 1, "viewer after regrant");
    assert.equal(
      JSON.stringify(await adminDocuments()),
      adminIndexBeforeRevocation,
      "regrant must not touch the index",
    );
  }
  startWorker(meiliBase, 5, "300ms");
  await workerIdle(5);

  // ------------------------------------------------ engine outage + rebuild
  const adminIndexBeforeOutage = JSON.stringify(await adminDocuments());
  const readerIndexBeforeOutage = JSON.stringify(await readerDocuments(site));
  const readerDenialsBefore = metricCount("reader");
  const adminDenialsBefore = metricCount("admin");
  docker("stop", meiliContainer);
  {
    const reader = await searchSite(site, { q: "quartz lantern" });
    assert.equal(reader.status, 503, "engine-down reader search must be 503");
    assert.equal(reader.body.code, "SEARCH_UNAVAILABLE");
    const admin = await op(
      "GET",
      `/projects/${projectId}/search?q=${encodeURIComponent("saffron beacon")}`,
    );
    assert.equal(admin.status, 503, "engine-down admin search must be 503");
    assert.equal(admin.body.code, "SEARCH_UNAVAILABLE");
    assert.equal(
      metricCount("reader"),
      readerDenialsBefore,
      "503 must not record a reader metric",
    );
    assert.equal(
      metricCount("admin"),
      adminDenialsBefore,
      "503 must not record an admin metric",
    );
  }
  {
    const rebuild = spawnSync(
      "go",
      ["run", "./cmd/admin-search-rebuild", "--project", projectId],
      { cwd: path.join(root, "backend"), env: dbEnv, encoding: "utf8" },
    );
    assert.equal(
      rebuild.status,
      1,
      "admin rebuild must fail honestly with the engine down",
    );
    const readerRebuild = spawnSync(
      "go",
      ["run", "./cmd/reader-search-rebuild", "--site", site],
      { cwd: path.join(root, "backend"), env: dbEnv, encoding: "utf8" },
    );
    assert.equal(
      readerRebuild.status,
      1,
      "reader rebuild must fail honestly with the engine down",
    );
  }
  docker("start", meiliContainer);
  await until(async () => {
    try {
      return (await fetch(`${meiliBase}/health`)).ok;
    } catch {
      return false;
    }
  }, "Meilisearch health after restart");
  await workerIdle(5);
  {
    const reader = await searchSite(site, { q: "quartz lantern" });
    assert.equal(reader.status, 200, "reader search must recover");
    assertTotal(reader.body, 1, "reader after engine recovery");
    assert.equal(
      JSON.stringify(await adminDocuments()),
      adminIndexBeforeOutage,
      "engine-down rebuild must not delete the admin index",
    );
    assert.equal(
      JSON.stringify(await readerDocuments(site)),
      readerIndexBeforeOutage,
      "engine-down rebuild must not delete the reader family",
    );
  }
  console.log(
    "PASS: joint closed loop engine outage answered honestly and rebuild preserved then converged the indexes",
  );

  // --------------------------- rebuild: stale keys, idempotency, preserved content
  {
    const staleReader = {
      schema: "search-projection",
      version: 1,
      projection: "reader",
      documentKey: `rdr:${site}:${cycle2.publicationId}:${documentId}:en`,
      indexId: `rdr-${site.length}-${site}-${cycle2.publicationId.length}-${cycle2.publicationId}-${documentId.length}-${documentId}-en`,
      kind: "document",
      siteId: site,
      publicationId: cycle2.publicationId,
      documentId,
      revision: 2,
      locale: "en",
      actualLocale: "en",
      localeFallback: false,
      title: "stale second revision",
      bodyText: "saffron beacon stale",
      route: "/stale",
      audience: "Public",
    };
    const add = await meili("/indexes/docfabric_reader_v1/documents", {
      method: "POST",
      body: JSON.stringify([staleReader]),
    });
    assert.equal(add.status, 202, `inject stale reader key: ${add.status}`);
    await awaitMeiliTask((await add.json()).taskUid);
    const readerRebuild = command(
      "go",
      ["run", "./cmd/reader-search-rebuild", "--site", site],
      { cwd: path.join(root, "backend"), env: dbEnv },
    );
    assert.match(
      readerRebuild,
      /deleted=1/,
      `reader rebuild must delete the stale family: ${readerRebuild}`,
    );
    const again = command(
      "go",
      ["run", "./cmd/reader-search-rebuild", "--site", site],
      { cwd: path.join(root, "backend"), env: dbEnv },
    );
    assert.match(
      again,
      /deleted=0/,
      `reader rebuild must be idempotent: ${again}`,
    );
    assert.equal((await readerDocuments(site)).length, 1);

    const staleAdmin = {
      schema: "search-projection",
      version: 1,
      projection: "admin",
      documentKey: `adm:${projectId}:${documentId}:zz`,
      indexId: `adm-${projectId.length}-${projectId}-${documentId.length}-${documentId}-zz`,
      kind: "document",
      projectId,
      spaceId: space,
      documentId,
      locale: "zz",
      editorialState: "draft",
      workingCopyVersion: "stale",
      approvedRevision: null,
      reviewRevision: null,
      title: "stale admin key",
      bodyText: "stale",
      audience: "Public",
      applicableProductVersionIds: [],
      ownerUserId: null,
      updatedAt: "2026-11-07T00:00:00.000000Z",
    };
    const addAdmin = await meili("/indexes/docfabric_admin_v1/documents", {
      method: "POST",
      body: JSON.stringify([staleAdmin]),
    });
    assert.equal(
      addAdmin.status,
      202,
      `inject stale admin key: ${addAdmin.status}`,
    );
    await awaitMeiliTask((await addAdmin.json()).taskUid);
    const adminRebuild = command(
      "go",
      ["run", "./cmd/admin-search-rebuild", "--project", projectId],
      { cwd: path.join(root, "backend"), env: dbEnv },
    );
    assert.match(
      adminRebuild,
      /deleted=1/,
      `admin rebuild must delete the stale key: ${adminRebuild}`,
    );
    const adminAgain = command(
      "go",
      ["run", "./cmd/admin-search-rebuild", "--project", projectId],
      { cwd: path.join(root, "backend"), env: dbEnv },
    );
    assert.match(
      adminAgain,
      /deleted=0/,
      `admin rebuild must be idempotent: ${adminAgain}`,
    );
    assertTotal(await adminSearch("saffron beacon"), 1, "admin after rebuild");
    const reader = await searchSite(site, { q: "quartz lantern" });
    assert.equal(reader.status, 200);
    assertTotal(reader.body, 1, "reader after rebuild");
  }
  console.log(
    "PASS: joint closed loop rebuilds were idempotent, removed stale family keys and preserved the closed-loop content",
  );

  // --------------------------------------------- final reader page (browser)
  fs.rmSync(dist, { recursive: true, force: true });
  const astro = spawnSync("pnpm", ["exec", "astro", "build"], {
    cwd: path.join(root, "apps/site-renderer"),
    encoding: "utf8",
    env: {
      ...process.env,
      DOCFABRIC_SITE_ID: site,
      DOCFABRIC_CORE_URL: api,
    },
  });
  assert.equal(astro.status, 0, astro.stdout + astro.stderr);
  assert.ok(
    fs.existsSync(path.join(dist, "search", "index.html")),
    "search page must be exported",
  );
  const staticServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    let file = path.join(
      dist,
      decodeURIComponent(url.pathname).replace(/\/+$/, ""),
    );
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      file = path.join(file, "index.html");
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(dist, "404.html");
    }
    const media =
      {
        ".png": "image/png",
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".svg": "image/svg+xml",
      }[path.extname(file)] ?? "application/octet-stream";
    res.writeHead(200, { "content-type": media });
    fs.createReadStream(file).pipe(res);
  });
  frontend = staticServer.listen(0, "127.0.0.1");
  await once(frontend, "listening");
  const frontendAddress = /** @type {import("node:net").AddressInfo} */ (
    frontend.address()
  );
  const siteUrl = `http://127.0.0.1:${frontendAddress.port}`;
  browser = await chromium.launch();
  const activeBrowser = /** @type {import("playwright").Browser} */ (browser);
  /** @type {string[]} */
  const consoleErrors = [];
  /** @param {{width:number,height:number}} viewport */
  const newPage = async (viewport) => {
    const context = await activeBrowser.newContext({ viewport });
    const page = await context.newPage();
    page.on("console", (/** @type {any} */ message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => consoleErrors.push(String(error)));
    return { context, page };
  };
  /** @param {any} page @param {string} name */
  const shot = async (page, name) => {
    await page.screenshot({
      path: path.join(screenshots, `P4-T008-${name}.png`),
      fullPage: name.includes("full"),
    });
  };
  {
    const { context, page } = await newPage({ width: 1440, height: 900 });
    await page.goto(
      `${siteUrl}/search?q=${encodeURIComponent("quartz lantern")}`,
    );
    await page.waitForSelector('[data-test="search-hit"]');
    const titles = await page
      .locator('[data-test="search-hit"] .search-hit-title')
      .allTextContents();
    assert(
      titles.some((title) => title.includes("Closed Loop Guide")),
      `search page lost the first document: ${titles.join("|")}`,
    );
    const hitText = await page
      .locator('[data-test="search-hit"]')
      .first()
      .textContent();
    assert.match(hitText ?? "", /quartz/, "highlighted term missing");
    await shot(page, "search-first-document");
    await context.close();
  }
  {
    // Keyboard-only submit and the existing 768px single-column state.
    const { context, page } = await newPage({ width: 768, height: 900 });
    await page.goto(`${siteUrl}/search`);
    await page.locator("[data-search-input]").focus();
    await page.keyboard.type("saffron beacon");
    await page.keyboard.press("Enter");
    // The current head is cycle one after rollback: the v2 needle is not in
    // the serving family, so the honest answer is the empty state. The
    // keyboard path proves submission, not v2 content.
    await page.waitForSelector("[data-search-empty]:not([hidden])", {
      timeout: 15000,
    });
    const count = await page.locator('[data-test="search-hit"]').count();
    assert.equal(
      count,
      0,
      "rolled-back head must not serve v2 through the page",
    );
    await page.goto(
      `${siteUrl}/search?q=${encodeURIComponent("quartz lantern")}`,
    );
    await page.waitForSelector('[data-test="search-hit"]');
    const filtersBox = await page.locator(".search-filters").boundingBox();
    const resultsBox = await page.locator(".search-results").boundingBox();
    assert(filtersBox && resultsBox);
    assert.equal(
      filtersBox.y + filtersBox.height <= resultsBox.y + 2,
      true,
      "filters must stack above results at 768px",
    );
    await shot(page, "search-responsive-768");
    await context.close();
  }
  assert.deepEqual(consoleErrors, [], "reader page must be error-free");
  console.log(
    "PASS: joint closed loop reader /search page served the first document to the final reader",
  );

  // --------------------------------------------------------- deactivation
  const readerMetricsBeforeDenial = metricCount("reader");
  const deactivated = await op(
    "POST",
    siteBase + "/deactivate",
    { confirmed: true, reason: "search joint acceptance shutdown" },
    idem(),
  );
  assert(
    deactivated.status === 200 || deactivated.status === 201,
    `deactivate: ${deactivated.status} ${JSON.stringify(deactivated.body)}`,
  );
  await workerIdle(5);
  {
    const denied = await searchSite(site, { q: "quartz lantern" });
    assert.equal(denied.status, 404, "deactivated site must be 404");
    assertDenialShape(denied.body);
    assert.equal(
      metricCount("reader"),
      readerMetricsBeforeDenial,
      "deactivation denial must not record a metric",
    );
    assert.equal(
      (await readerDocuments(site)).length,
      0,
      "deactivation must remove the family",
    );
    assertTotal(
      await adminSearch("saffron beacon"),
      1,
      "admin after deactivation",
    );
  }
  console.log(
    "PASS: joint closed loop permission revocation and deactivation denied at query time with zero index writes and zero leaks",
  );
  console.log(
    "PASS: P4-T008 first-document closed loop and search joint acceptance delivered against real PostgreSQL + RustFS + Meilisearch + Core server + Worker + Astro export + Chrome.",
  );
} catch (error) {
  if (dumpDiagnosticsOuter) await dumpDiagnosticsOuter(error);
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (frontend) frontend.close();
  for (const child of processes)
    if (child.exitCode === null) child.kill("SIGKILL");
  docker("rm", "--force", "--volumes", container);
  docker("rm", "--force", "--volumes", storageContainer);
  docker("rm", "--force", "--volumes", meiliContainer);
  fs.rmSync(temp, { recursive: true, force: true });
  fs.rmSync(dist, { recursive: true, force: true });
  console.log(
    "Disposable PostgreSQL, RustFS and Meilisearch containers removed; astro dist reset.",
  );
}
