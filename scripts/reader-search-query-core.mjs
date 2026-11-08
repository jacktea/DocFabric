// P4-T005: real reader search query API + reader search page. Disposable
// PostgreSQL + RustFS + real Meilisearch (the compose-pinned digest) + the
// real Core server + the real Worker + a real Astro static export (remote
// mode) + headless Chrome search journeys.
//
// Covers: the anonymous searchSite operation returning exact manifest content
// with <mark> highlights, facets and pagination; zero-leak empty queries;
// query-time head binding (a stale index family can never be served while the
// database head has moved — the definitive no-mixing proof); WorkingCopy edits
// after activation never changing results; unknown/deactivated Sites sharing
// one 404 body with the public reader reads and carrying no content fields;
// P7-T005 restricted mode answering 401/403 without content and serving the
// live member from the same frozen reader family; honest 503
// SEARCH_UNAVAILABLE on engine outage with
// recovery; and the browser journey over the /search page (results,
// highlights, locale filter, pagination, empty reset, error retry, keyboard,
// 768px responsive).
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
const container = `docfabric-reader-query-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-reader-query-"));
const database = "reader_query_test";
const meiliKey = "reader-query-" + crypto.randomBytes(12).toString("hex");
const projectId = "reader-query";
const screenshots = path.join(root, "docs/issues/evidence/screenshots");
fs.mkdirSync(screenshots, { recursive: true });
const migrationManifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const dist = path.join(root, "apps/site-renderer/dist");
/** @type {import("node:child_process").ChildProcess[]} */
const processes = [];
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
/** @param {string} siteId @returns {Promise<number>} */
async function siteDocCount(siteId) {
  const filter = encodeURIComponent(`siteId = "${siteId}"`);
  const response = await meili(
    `/indexes/docfabric_reader_v1/documents?filter=${filter}&limit=100`,
  );
  if (response.status === 404) return 0;
  if (response.status === 400) {
    // Transient settings window: the worker creates the index and then
    // awaits the filterable/searchable settings tasks. A poll that lands
    // between creation and settings application answers
    // invalid_document_filter; that is "not ready yet", not a failure — the
    // convergence predicate below keeps polling for the real document count.
    const body = await response.text();
    if (body.includes("invalid_document_filter")) return 0;
    assert.fail(`list reader docs: 400 ${body}`);
  }
  if (response.status !== 200) {
    assert.fail(
      `list reader docs: ${response.status} ${await response.text()}`,
    );
  }
  return (await response.json()).results.length;
}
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
    `Reader search query integration: cwd=${root}; containers=${container}/-storage/-meili; database=${database}`,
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
  // The Meilisearch host port is pinned (not Docker-assigned): docker restart
  // reassigns ephemeral `--publish host::` ports (P4-T004 lesson) and the Core
  // server must reach the same endpoint across the outage/recovery segment.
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
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "reader-query-test",
    DOCFABRIC_S3_PREFIX: "reader-query-test/",
  };
  const credential = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "reader-query-admin",
        "--organization-id",
        "reader-query-org",
        "--display-name",
        "Reader Query Admin",
        "--organization-name",
        "Reader Query Org",
      ],
      { cwd: path.join(root, "backend"), env: dbEnv },
    ),
  );
  sql(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','reader-query-org','Reader Query','en','v1');
       INSERT INTO project_memberships VALUES('${projectId}','reader-query-admin','administrator');`);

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
      DOCFABRIC_MEILISEARCH_URL: meiliBase,
      DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
      // P7-T003/ADR-040 made the OIDC secret key mandatory; the Core refuses
      // to start without it even when no provider is configured.
      DOCFABRIC_OIDC_SECRET_KEY:
        "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
      DOCFABRIC_SESSION_COOKIE_SECURE: "false",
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
  const op = async (method, route, body, headers = {}) => {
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
  const idem = () => ({
    "Idempotency-Key": `reader-query-${crypto.randomUUID()}`,
  });
  /** @param {{status: number, body: any, etag: string | null}} result @returns {string} */
  const etagOf = (result) => {
    assert(
      result.etag,
      `response carried no ETag: ${JSON.stringify(result.body)}`,
    );
    return result.etag;
  };
  /** @param {{status: number, body: any}} result @param {string} label */
  const ok = (result, label) => {
    assert(
      result.status >= 200 && result.status < 300,
      `${label}: HTTP ${result.status} ${JSON.stringify(result.body)}`,
    );
    return result.body;
  };

  // Anonymous reader search over the Core gateway.
  /** @param {string} siteId @param {{q: string, locale?: string, offset?: number, limit?: number, headers?: Record<string,string>}} params */
  const searchSite = async (siteId, params) => {
    const query = new URLSearchParams({ q: params.q });
    if (params.locale) query.set("locale", params.locale);
    if (params.offset !== undefined) query.set("offset", String(params.offset));
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    const response = await fetch(
      `${api}/public/sites/${siteId}/search?${query.toString()}`,
      {
        headers: { accept: "application/json", ...(params.headers ?? {}) },
      },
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
      wwwAuthenticate: response.headers.get("www-authenticate"),
      vary: response.headers.get("vary"),
    };
  };
  /** A denial body carries only the problem shape: no titles, snippets,
   * highlights, facets or counts can ever ride a deny path. */
  /** @param {any} body */
  const assertDenialShape = (body) => {
    assert(
      body && typeof body === "object" && !Array.isArray(body),
      "denial body must be an object",
    );
    assert.deepEqual(
      Object.keys(body).sort(),
      ["code", "status", "title", "traceId", "type"],
      "denial body must carry exactly the problem fields",
    );
    for (const forbidden of ["items", "total", "facets", "hits", "count"]) {
      assert(!(forbidden in body), `denial body leaked ${forbidden}`);
    }
  };

  /** @param {string} where */
  const metricCount = (where) =>
    Number(sql(`SELECT count(*) FROM search_query_metrics WHERE ${where};`));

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

  // ------------------------------------------------------------- content
  const goodWorker = startWorker(meiliBase, 5, "300ms");
  const space = ok(
    await op(
      "POST",
      `/projects/${projectId}/spaces`,
      { name: "Guides" },
      idem(),
    ),
    "space created",
  ).spaceId;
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
        content: [{ type: "text", text: "Guide" }],
      },
      { type: "paragraph", id: "p1", content: [{ type: "text", text }] },
    ],
  });
  /** @param {string} title @param {string} text @param {string} locale */
  const createDoc = async (title, text, locale) => {
    const created = await op(
      "POST",
      `/spaces/${space}/documents`,
      {
        locale,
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
  /** @param {string} documentId @param {number | null} expectedApproved @param {string} locale */
  const submitAndApprove = async (documentId, expectedApproved, locale) => {
    const draft = await op(
      "GET",
      `/documents/${documentId}/draft?locale=${locale}`,
    );
    ok(draft, "read draft");
    const frozen = await op(
      "POST",
      `/documents/${documentId}/revisions?locale=${locale}`,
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
      `/documents/${documentId}/editorial?locale=${locale}`,
    );
    ok(review, "read editorial");
    ok(
      await op(
        "POST",
        `/documents/${documentId}/editorial?locale=${locale}`,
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
      `/documents/${documentId}/editorial?locale=${locale}`,
    );
    ok(editorial, "read editorial after submit");
    ok(
      await op(
        "POST",
        `/documents/${documentId}/editorial?locale=${locale}`,
        {
          action: "approve",
          revision,
          expectedApprovedRevision: expectedApproved,
          reason: "reader search query acceptance",
        },
        { ...idem(), "If-Match": etagOf(editorial) },
      ),
      `approve ${documentId}`,
    );
    return revision;
  };

  const enCount = 11;
  const zhCount = 2;
  /** @type {string[]} */
  const enDocs = [];
  /** @type {string[]} */
  const zhDocs = [];
  for (let i = 1; i <= enCount; i++) {
    const id = await createDoc(
      `Deploy Guide ${i}`,
      `deploy guide ${i} explains the checklist for release ${i}`,
      "en",
    );
    await submitAndApprove(id, null, "en");
    enDocs.push(id);
  }
  for (let i = 1; i <= zhCount; i++) {
    const id = await createDoc(
      `部署指南 Deploy Guide ${i}`,
      `部署指南 ${i} guide checklist 部署清单`,
      "zh-CN",
    );
    await submitAndApprove(id, null, "zh-CN");
    zhDocs.push(id);
  }
  console.log(
    `PASS: ${enDocs.length} English and ${zhDocs.length} Chinese documents approved with exact revisions.`,
  );

  // ------------------------------------------------------------- site setup
  const site = ok(
    await op(
      "POST",
      `/projects/${projectId}/sites`,
      {
        name: "Reader Query Center",
        template: "help-center",
        ownerUserId: "reader-query-admin",
      },
      idem(),
    ),
    "site created",
  ).siteId;
  const siteBase = `/sites/${site}`;
  const siteRead = await op("GET", siteBase);
  ok(siteRead, "read site");
  const siteDraft = siteRead.body.draft;
  // hide policy: locales without an approved variant are hidden, and the
  // fallback pointer stays null (the P4-T004 vocabulary lesson).
  siteDraft.enabledLocales = ["en", "zh-CN"];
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
  const navChildren = [...enDocs, ...zhDocs].map((documentId, index) => ({
    kind: "page",
    nodeId: `pg-${index + 1}`,
    label: `Guide ${index + 1}`,
    route: `/guide-${index + 1}`,
    children: null,
    documentId,
    spaceId: null,
    collectionId: null,
  }));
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
        children: navChildren,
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
  const themeRead = await op("GET", siteBase + "/theme");
  ok(themeRead, "read theme");
  ok(
    await op(
      "PUT",
      siteBase + "/theme",
      {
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
      { ...idem(), "If-Match": etagOf(themeRead) },
    ),
    "theme updated",
  );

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
    for (let i = 0; i < 200; i++) {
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
      await new Promise((resolve) => setTimeout(resolve, 150));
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
        reason: "reader search query acceptance",
      },
      idem(),
    );
    assert(
      rolled.status === 200 || rolled.status === 201,
      `rollback: ${rolled.status} ${JSON.stringify(rolled.body)}`,
    );
  };

  // ------------------------------------------------------- unknown site 404
  {
    const unknown = await searchSite("rs-unknown-site", { q: "guide" });
    assert.equal(unknown.status, 404, "unknown site must be 404");
    assertDenialShape(unknown.body);
    assert.equal(unknown.cacheControl, "no-store");
    var unknownBody = unknown.body;
  }

  // ------------------------------------------------- cycle1: the 200 family
  const cycle1 = await publish();
  await workerIdle(5);
  assert.equal(
    await siteDocCount(site),
    0,
    "unactivated candidates must not be searchable",
  );
  await activate(cycle1.buildId);
  await until(
    async () => (await siteDocCount(site)) === enDocs.length + zhDocs.length,
    "cycle1 family projected",
  );

  {
    const result = await searchSite(site, { q: "guide" });
    assert.equal(result.status, 200, `search: ${JSON.stringify(result.body)}`);
    assert.equal(result.cacheControl, "no-store");
    assert.equal(result.body.total, enDocs.length + zhDocs.length);
    // Default limit is 20: one full page for 13 hits.
    assert.equal(result.body.items.length, enDocs.length + zhDocs.length);
    for (const hit of result.body.items) {
      assert.deepEqual(
        Object.keys(hit).sort(),
        [
          "actualLocale",
          "audience",
          "bodySnippet",
          "documentId",
          "highlights",
          "kind",
          "locale",
          "localeFallback",
          "revision",
          "route",
          "title",
        ],
        "hit field set must equal the contract",
      );
      assert.equal(hit.kind, "document");
      // Routes carry the locale basePath segment (Manifest V1 navigation rule);
      // only the navigation route suffix is identity-stable across locales.
      assert.match(hit.route, /guide-[0-9]+$/);
      assert.ok(
        !("siteId" in hit) &&
          !("publicationId" in hit) &&
          !("indexId" in hit) &&
          !("documentKey" in hit),
        "hit must not carry internal identity",
      );
    }
    const highlighted = result.body.items.find((/** @type {any} */ hit) =>
      hit.highlights.bodyText.includes("<mark>"),
    );
    assert(highlighted, "at least one hit must carry a bodyText highlight");
    assert.match(
      highlighted.highlights.bodyText,
      /<mark>guide<\/mark>/i,
      "highlight must wrap the matched term",
    );
    // Raw title/snippet stay plain text.
    assert.ok(!highlighted.title.includes("<mark>"));
    // P5-T005/P6-T007: the frozen kinds facet always names all three kinds,
    // with zero counts for the kinds this Publication does not contain.
    assert.deepEqual(result.body.facets.kinds, {
      document: enDocs.length + zhDocs.length,
      faq: 0,
      api_contract: 0,
    });
    assert.deepEqual(result.body.facets.locales, {
      en: enDocs.length,
      "zh-CN": zhDocs.length,
    });
  }
  console.log(
    "PASS: reader search hit the exact manifest content with highlights",
  );

  {
    // Locale filter: only the zh-CN family survives, facets follow the exact
    // queried family.
    const filtered = await searchSite(site, { q: "guide", locale: "zh-CN" });
    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.total, zhDocs.length);
    assert.ok(
      filtered.body.items.every(
        (/** @type {any} */ hit) =>
          hit.locale === "zh-CN" && hit.actualLocale === "zh-CN",
      ),
    );
    assert.ok(
      filtered.body.items.every(
        (/** @type {any} */ hit) => hit.localeFallback === false,
      ),
    );
    assert.deepEqual(filtered.body.facets.locales, { "zh-CN": zhDocs.length });
    // Pagination over the exact family: limit/offset window.
    const page2 = await searchSite(site, {
      q: "guide",
      offset: enDocs.length,
      limit: 5,
    });
    assert.equal(page2.status, 200);
    assert.equal(page2.body.items.length, zhDocs.length);
    assert.equal(page2.body.offset, enDocs.length);
    // Empty query: zero leaks, zero titles, honest zero counts.
    const empty = await searchSite(site, { q: "zzz-no-such-needle" });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body, {
      total: 0,
      offset: 0,
      limit: 20,
      items: [],
      facets: {
        kinds: { document: 0, faq: 0, api_contract: 0 },
        locales: {},
        faqCategories: {},
      },
    });
    // Parameter violations are contract 400s.
    const badLimit = await searchSite(site, { q: "guide", limit: 0 });
    assert.equal(badLimit.status, 400, "limit 0 must be 400");
    const badLocale = await searchSite(site, {
      q: "guide",
      locale: "notalocale",
    });
    assert.equal(badLocale.status, 400, "invalid locale must be 400");
  }
  console.log("PASS: locale filter and facets matched the indexed truth");
  console.log("PASS: no-match query returned zero leaks");
  // P4-T006/ADR-031: only the served 200 answers above wrote reader detail.
  // The unknown-Site 404 and the two parameter 400s wrote nothing, every row
  // before the head moves is bound to cycle1, and the zero query is the one
  // zero-result row.
  const cycle1FamilyTotal = enDocs.length + zhDocs.length;
  assert.equal(
    metricCount(`surface='reader' AND site_id='rs-unknown-site'`),
    0,
    "denied reader requests must not write metric detail",
  );
  assert.equal(
    metricCount(
      `surface='reader' AND site_id='${site}' AND query_text='zzz-no-such-needle' AND zero_result`,
    ),
    1,
    "the no-match query is the one zero-result row",
  );
  assert.ok(
    metricCount(
      `surface='reader' AND site_id='${site}' AND query_text='guide' AND result_total=${cycle1FamilyTotal} AND zero_result=false`,
    ) >= 1,
    "the exact hit recorded its response total",
  );
  assert.equal(
    metricCount(
      `surface='reader' AND site_id='${site}' AND query_text='guide' AND locale_filter='zh-CN'`,
    ),
    1,
    "the locale filter is part of the detail",
  );
  assert.equal(
    metricCount(`surface='reader' AND project_id IS NOT NULL`),
    0,
    "reader detail never carries a project or editorial scope",
  );
  assert.equal(
    metricCount(
      `surface='reader' AND site_id='${site}' AND publication_id <> '${cycle1.publicationId}'`,
    ),
    0,
    "every cycle1 row binds the database head observed at query time",
  );
  console.log(
    "PASS: reader search metrics recorded only served queries bound to the database head",
  );

  // ----------------------------- query-time head binding (the no-mix proof)
  // Update one document, publish cycle2. While the worker is stopped the
  // database head is cycle2 but the index still holds only the cycle1 family:
  // the query must pin the head and return zero hits, never cycle1 content.
  const alphaId = enDocs[0];
  const alphaDraft = await op("GET", `/documents/${alphaId}/draft?locale=en`);
  ok(alphaDraft, "read alpha draft");
  ok(
    await op(
      "PUT",
      `/documents/${alphaId}/draft?locale=en`,
      {
        title: "Deploy Guide 1 v2",
        audience: "Public",
        applicableProductVersionIds: [],
        body: kdoc("deploy guide 1 v2 switched publication needle"),
        expectedApprovedRevision: 1,
      },
      { "If-Match": etagOf(alphaDraft) },
    ),
    "save alpha v2 draft",
  );
  const revision2 = await submitAndApprove(alphaId, 1, "en");
  assert.equal(revision2, 2, "second approved revision");
  const cycle2 = await publish();
  await workerIdle(5);
  await stopProcess(goodWorker.child, "good worker");
  await activate(cycle2.buildId);
  {
    // The definitive head-binding proof: DB head = cycle2, index = cycle1
    // family only. The query must return zero hits — stale families can never
    // be authorized, not even while the index still holds them.
    const head = sql(
      `SELECT current_publication_id FROM sites WHERE id='${site}';`,
    );
    assert.equal(head, cycle2.publicationId, "head must be cycle2");
    const indexed = await siteDocCount(site);
    assert.equal(
      indexed,
      enDocs.length + zhDocs.length,
      "stale family present",
    );
    const result = await searchSite(site, { q: "guide" });
    assert.equal(result.status, 200);
    assert.deepEqual(
      result.body.items,
      [],
      "no stale-family content may be served while the head has moved",
    );
    assert.equal(result.body.total, 0);
  }
  // The worker converges; the query now serves exactly cycle2.
  const convergedWorker = startWorker(meiliBase, 5, "300ms");
  await until(
    async () => {
      const result = await searchSite(site, { q: "guide" });
      return result.status === 200 &&
        result.body.total === enDocs.length + zhDocs.length &&
        result.body.items.every(
          (/** @type {any} */ hit) => hit.revision >= 1,
        ) &&
        result.body.items.some(
          (/** @type {any} */ hit) => hit.title === "Deploy Guide 1 v2",
        )
        ? result.body
        : null;
    },
    "cycle2 family projected and queryable",
    30000,
  );
  console.log(
    "PASS: query stayed bound to the database head while the index lagged",
  );

  // ------------------------------------------ WorkingCopy edits never leak
  {
    const draft = await op("GET", `/documents/${alphaId}/draft?locale=en`);
    ok(draft, "read alpha draft for WorkingCopy needle");
    ok(
      await op(
        "PUT",
        `/documents/${alphaId}/draft?locale=en`,
        {
          title: "Deploy Guide 1 v2",
          audience: "Public",
          applicableProductVersionIds: [],
          body: kdoc("working copy only needle never searchable"),
          expectedApprovedRevision: 2,
        },
        { "If-Match": etagOf(draft) },
      ),
      "save WorkingCopy needle draft",
    );
    await workerIdle(5);
    const result = await searchSite(site, { q: "working copy only needle" });
    assert.equal(result.status, 200);
    assert.deepEqual(
      result.body.items,
      [],
      "WorkingCopy text must never become searchable",
    );
  }
  console.log("PASS: WorkingCopy edits after activation never changed results");

  // ------------------------------------------------------------- rollback
  await rollback(cycle1.buildId);
  // First wait for the worker to reproject the rollback family, then assert
  // cycle2-only content became unsearchable. "v2" is a non-last token here,
  // so Meili's default "last" matching makes it REQUIRED: cycle1 content
  // cannot partially match the way a trailing optional token would.
  await until(
    async () => {
      const result = await searchSite(site, { q: "checklist" });
      return result.status === 200 &&
        result.body.total === enDocs.length + zhDocs.length
        ? result.body
        : null;
    },
    "rollback reprojected the cycle1 family",
    60000,
  );
  const staleCycle2 = await searchSite(site, { q: "v2 switched" });
  assert.equal(
    staleCycle2.body.total,
    0,
    "cycle2-only content must be unsearchable after rollback: " +
      JSON.stringify(
        staleCycle2.body.items.map((/** @type {any} */ i) => [
          i.title,
          i.locale,
          i.revision,
        ]),
      ),
  );
  {
    const result = await searchSite(site, { q: "checklist" });
    const alpha = result.body.items.find(
      (/** @type {any} */ hit) => hit.documentId === alphaId,
    );
    assert(alpha, "alpha must be searchable after rollback");
    assert.equal(alpha.title, "Deploy Guide 1");
    assert.equal(alpha.revision, 1);
  }
  console.log("PASS: rollback moved the query context back to cycle1");

  // -------------------------------------------------- engine outage = 503
  const metricsBeforeOutage = metricCount(
    `surface='reader' AND site_id='${site}'`,
  );
  await stopProcess(convergedWorker.child, "converged worker");
  docker("stop", meiliContainer);
  let engineDown = false;
  for (let i = 0; i < 100 && !engineDown; i++) {
    try {
      await fetch(`${meiliBase}/health`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    } catch {
      engineDown = true;
    }
  }
  assert(engineDown, "Meilisearch did not stop");
  {
    const result = await searchSite(site, { q: "checklist" });
    assert.equal(result.status, 503, "engine outage must be an honest 503");
    assert.equal(result.body.code, "SEARCH_UNAVAILABLE");
    assertDenialShape(result.body);
    assert.equal(result.cacheControl, "no-store");
    assert.equal(
      metricCount(`surface='reader' AND site_id='${site}'`),
      metricsBeforeOutage,
      "a 503 is not a search and must not write metric detail",
    );
  }
  docker("start", meiliContainer);
  await until(async () => {
    try {
      return (await fetch(`${meiliBase}/health`)).ok;
    } catch {
      return false;
    }
  }, "Meilisearch restart health");
  {
    const result = await searchSite(site, { q: "checklist" });
    assert.equal(result.status, 200, "query must recover with the engine");
    assert.equal(result.body.total, enDocs.length + zhDocs.length);
    assert.equal(
      metricCount(`surface='reader' AND site_id='${site}'`),
      metricsBeforeOutage + 1,
      "the recovered 200 is the one new detail row",
    );
  }
  console.log("PASS: engine outage answered an honest 503 and recovered");

  // ------------------------ metric write failure = search stays 200 -----------------
  // ADR-031 §4: the detail write is best-effort. Removing the table makes the
  // insert fail; the served query must still be the same honest 200 answer.
  sql(
    `ALTER TABLE search_query_metrics RENAME TO search_query_metrics_offline`,
  );
  {
    const result = await searchSite(site, { q: "metric resilience needle" });
    assert.equal(
      result.status,
      200,
      `metric failure must not change the search: ${JSON.stringify(result.body)}`,
    );
    assert.equal(result.body.total, 0);
    assert.deepEqual(result.body.items, []);
  }
  sql(
    `ALTER TABLE search_query_metrics_offline RENAME TO search_query_metrics`,
  );
  assert.equal(
    metricCount(`site_id='${site}' AND query_text='metric resilience needle'`),
    0,
    "the failed insert left no partial detail row",
  );
  console.log(
    "PASS: search metric write failure left the search response intact",
  );

  // ------------------------------------ restricted mode = live reader gate
  {
    // Synthetic restricted head (same recipe as the public reader suite). The
    // publication snapshots are immutable by trigger, so this inserts a new
    // frozen publication whose reader family has no indexed documents. P7-T005:
    // anonymous and unknown credentials are 401, a live Project member is
    // authorized and searches only that head's family (zero hits — the public
    // family never leaks across the publication binding), and denial bodies
    // stay content-free.
    sql(`INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
 SELECT 'rqpubrestricted',site_id,project_id,jsonb_set(jsonb_set(manifest,'{publicationId}','"rqpubrestricted"'),'{site,access}','{"mode":"restricted"}'), effective_theme, summary, created_by, 'rqX9' FROM publications WHERE id='${cycle1.publicationId}'`);
    sql(`INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version,state,history)
 VALUES('rqbuildrestricted','rqpubrestricted','${site}','${projectId}','reader-query-admin','rqX9','queued',jsonb_build_array(jsonb_build_object('state','queued','at',clock_timestamp())))`);
    sql(
      `INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type) SELECT 'rqbuildrestricted',object_key,sha256,byte_size,media_type FROM publication_build_artifacts WHERE build_id='${cycle1.buildId}'`,
    );
    for (const state of ["resolving", "validating", "building", "succeeded"]) {
      sql(
        `UPDATE publication_builds SET state='${state}' WHERE id='rqbuildrestricted'`,
      );
    }
    sql(
      `UPDATE sites SET current_publication_id='rqpubrestricted' WHERE id='${site}'`,
    );
    sql(
      `UPDATE site_activation_heads SET build_id='rqbuildrestricted' WHERE site_id='${site}'`,
    );
    const restricted = await searchSite(site, { q: "checklist" });
    assert.equal(
      restricted.status,
      401,
      "anonymous restricted search must be 401",
    );
    assertDenialShape(restricted.body);
    assert.equal(
      restricted.body.type,
      "urn:docfabric:problem:unauthenticated",
      "restricted denial must be the shared unauthenticated problem",
    );
    assert.equal(restricted.body.code, "UNAUTHENTICATED");
    assert.equal(restricted.wwwAuthenticate, "Bearer");
    assert.equal(restricted.cacheControl, "no-store");
    const invalid = await searchSite(site, {
      q: "checklist",
      headers: { authorization: `Bearer ${"x".repeat(40)}` },
    });
    assert.equal(invalid.status, 401, "an unknown credential must be 401");
    assertDenialShape(invalid.body);
    assert.match(
      String(invalid.vary ?? ""),
      /Authorization/i,
      "credentialed search must vary on Authorization",
    );
    const member = await searchSite(site, {
      q: "checklist",
      headers: { authorization: `Bearer ${credential.bearerToken}` },
    });
    assert.equal(
      member.status,
      200,
      `a live Project member must search the frozen family: ${JSON.stringify(member.body)}`,
    );
    // The restricted head has no indexed family of its own, so an authorized
    // member sees exactly zero hits. The 13 public hits must not leak across
    // the publicationId binding.
    assert.equal(member.body.total, 0);
    assert.deepEqual(member.body.items, []);
    assert.equal(member.cacheControl, "no-store");
    // Restore the public head.
    sql(
      `UPDATE sites SET current_publication_id='${cycle1.publicationId}' WHERE id='${site}'`,
    );
    sql(
      `UPDATE site_activation_heads SET build_id='${cycle1.buildId}' WHERE site_id='${site}'`,
    );
    const restored = await searchSite(site, { q: "checklist" });
    assert.equal(restored.status, 200);
  }
  console.log(
    "PASS: restricted search denied anonymous/invalid credentials with 401 and served the live member",
  );

  // ------------------------------------ Astro remote export + browser journey
  fs.rmSync(dist, { recursive: true, force: true });
  const astro = spawnSync("pnpm", ["exec", "astro", "build"], {
    cwd: path.join(root, "apps/site-renderer"),
    encoding: "utf8",
    env: {
      ...process.env,
      DOCFABRIC_SITE_ID: site,
      // The reader-loader convention includes the /api/v1 prefix; the search
      // page normalizes it back to the gateway root before baking.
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
      path: path.join(screenshots, `P4-T005-${name}.png`),
      fullPage: name.includes("full"),
    });
  };

  const restartEngineForBrowser = async () => {
    // The journey's error-retry segment stopped the engine; bring it back on
    // the same pinned host port.
    docker("start", meiliContainer);
    await until(async () => {
      try {
        return (await fetch(`${meiliBase}/health`)).ok;
      } catch {
        return false;
      }
    }, "Meilisearch health for browser retry");
  };

  {
    const { context, page } = await newPage({ width: 1440, height: 900 });
    // The reader home links the search page (header + hero entry).
    await page.goto(siteUrl + "/");
    assert.equal(
      await page.locator('[data-test="search-entry"]').count(),
      2,
      "header and hero must both link the search page",
    );
    await page.goto(`${siteUrl}/search?q=guide`);
    try {
      await page.waitForSelector('[data-test="search-hit"]', {
        timeout: 15000,
      });
    } catch (error) {
      // Journey diagnostics: dump the exact page state before failing so a
      // client-side defect is observable from the log alone.
      console.error("--- journey diagnostics on hit timeout");
      console.error(
        "config island: " +
          (await page.evaluate(
            () =>
              document.querySelector("[data-search-config]")?.textContent ??
              "MISSING",
          )),
      );
      console.error(
        "visible states: " +
          JSON.stringify(
            await page.evaluate(() =>
              ["loading", "empty", "error", "offline", "live"].filter(
                (name) => {
                  const element = /** @type {HTMLElement | null} */ (
                    document.querySelector(`[data-state="${name}"]`)
                  );
                  return element !== null && element.hidden === false;
                },
              ),
            ),
          ),
      );
      console.error("console errors: " + JSON.stringify(consoleErrors));
      console.error(
        "status text: " +
          (await page.locator("[data-search-status]").textContent()),
      );
      throw error;
    }
    const hits = await page.locator('[data-test="search-hit"]').count();
    assert.equal(hits, 10, "the reader page size is 10");
    const caption = await page
      .locator("[data-pagination-caption]")
      .textContent();
    assert.match(
      caption ?? "",
      /显示第 1 至 10 条 \/ 共 13 条结果/,
      "pagination caption must state the exact window",
    );
    const markCount = await page.locator(".search-hit-snippet mark").count();
    assert(markCount > 0, "highlights must render as <mark> elements");
    // The rendered page never shows internal identities.
    const rendered = await page.content();
    for (const banned of [
      cycle1.publicationId,
      `"${alphaId}"`,
      "publicationId",
    ])
      assert.ok(
        !rendered.includes(banned),
        `rendered page leaks internal identity ${banned}`,
      );
    await shot(page, "search-results");

    // Pagination: page 2 shows the remaining 3 hits.
    await page
      .locator("[data-pagination-pages] a", { hasText: "下一页" })
      .click();
    await page.waitForFunction(
      () => document.querySelectorAll('[data-test="search-hit"]').length === 3,
    );
    const caption2 = await page
      .locator("[data-pagination-caption]")
      .textContent();
    assert.match(caption2 ?? "", /显示第 11 至 13 条/);
    await shot(page, "search-pagination");

    // Locale filter: zh-CN narrows the exact family.
    await page.goto(`${siteUrl}/search?q=guide`);
    await page.waitForSelector('[data-test="search-hit"]');
    await page.locator("[data-filter-locales] a", { hasText: "zh-CN" }).click();
    // waitForFunction evaluates in the page: pass the expected count as an
    // argument instead of closing over a Node-side variable.
    await page.waitForFunction(
      (expected) =>
        document.querySelectorAll('[data-test="search-hit"]').length ===
        expected,
      zhDocs.length,
    );
    const zhRouteLocales = await page
      .locator(".search-hit-locale")
      .allTextContents();
    assert(
      zhRouteLocales.every((text) => text.includes("zh-CN")),
      "filtered hits must carry the zh-CN locale",
    );
    await shot(page, "search-locale-filter");

    // Empty state + reset.
    await page.goto(`${siteUrl}/search?q=zzz-no-such-needle`);
    await page.waitForSelector("[data-search-empty]:not([hidden])");
    await shot(page, "search-empty");
    await page.locator("[data-search-empty] [data-search-reset]").click();
    await page.waitForFunction(() => window.location.search === "");
    assert.ok(
      await page.locator("[data-search-empty]").isHidden(),
      "reset must leave the empty state",
    );

    // Error state + retry with a real engine outage.
    docker("stop", meiliContainer);
    await page.goto(`${siteUrl}/search?q=checklist`);
    await page.waitForSelector("[data-search-error]:not([hidden])", {
      timeout: 15000,
    });
    const retryFocused = await page.evaluate(
      () =>
        document.activeElement ===
        document.querySelector("[data-search-retry]"),
    );
    assert(retryFocused, "the retry button must receive focus on error");
    await shot(page, "search-error");
    await restartEngineForBrowser();
    await page.locator("[data-search-retry]").click();
    await page.waitForSelector('[data-test="search-hit"]', { timeout: 15000 });
    const recovered = await page.locator('[data-test="search-hit"]').count();
    assert(recovered > 0, "retry must recover once the engine is back");

    // Keyboard: type and submit with Enter only.
    await page.goto(`${siteUrl}/search`);
    await page.locator("[data-search-input]").focus();
    await page.keyboard.type("deploy");
    await page.keyboard.press("Enter");
    await page.waitForSelector('[data-test="search-hit"]', { timeout: 15000 });
    const keyboardHits = await page.locator('[data-test="search-hit"]').count();
    assert(keyboardHits > 0, "Enter submit must run the search");
    await context.close();
  }

  {
    // Responsive: single column at 768px.
    const { context, page } = await newPage({ width: 768, height: 900 });
    await page.goto(`${siteUrl}/search?q=guide`);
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
  // The engine-down segment deliberately exercises the honest 503 path; the
  // browser logs that failed fetch as a resource error. That entry IS the
  // expected evidence — anything else is a defect.
  const unexpectedConsoleErrors = consoleErrors.filter(
    (message) => !message.includes("503"),
  );
  assert.deepEqual(
    unexpectedConsoleErrors,
    [],
    "browser journey must be error-free beyond the exercised 503",
  );
  assert(
    consoleErrors.some((message) => message.includes("503")),
    "the exercised engine outage must be visible as the honest 503 fetch failure",
  );
  console.log("PASS: reader search browser journey passed");

  // --------------------------------------------------------- deactivation
  // All workers were stopped during the outage/journey segments; the
  // deactivation event needs a live consumer to clear the index family.
  startWorker(meiliBase, 5, "300ms");
  const deactivated = await op(
    "POST",
    siteBase + "/deactivate",
    { confirmed: true, reason: "reader search query acceptance" },
    idem(),
  );
  assert(
    deactivated.status === 200 || deactivated.status === 201,
    `deactivate: ${deactivated.status} ${JSON.stringify(deactivated.body)}`,
  );
  {
    const result = await searchSite(site, { q: "checklist" });
    assert.equal(result.status, 404, "deactivated site must be 404");
    assertDenialShape(result.body);
    assert.equal(result.body.type, unknownBody.type);
    assert.equal(result.body.title, unknownBody.title);
    assert.equal(result.body.code, unknownBody.code);
    await until(
      async () => (await siteDocCount(site)) === 0,
      "deactivation removed the site family",
    );
  }
  console.log("PASS: unknown and deactivated sites shared one 404 body");
  console.log("PASS: denial bodies carried no content fields");

  // ------------------------------------ 90-day raw detail retention (P4-T006)
  // Two rows outside the frozen window and two inside it. The purge command
  // must delete exactly the old pair, leave the fresh pair, and be safe to
  // inspect first with --dry-run.
  sql(`INSERT INTO search_query_metrics(surface,site_id,publication_id,query_text,result_total,occurred_at)
VALUES('reader','${site}','${cycle1.publicationId}','metric-old-a',0,now()-interval '91 days'),
       ('reader','${site}','${cycle1.publicationId}','metric-old-b',3,now()-interval '100 days'),
       ('reader','${site}','${cycle1.publicationId}','metric-fresh-a',0,now()-interval '89 days'),
       ('reader','${site}','${cycle1.publicationId}','metric-fresh-b',3,now()-interval '1 hour')`);
  const purgeCwd = path.join(root, "backend");
  const dryRun = command(
    "go",
    ["run", "./cmd/search-metrics-purge", "--dry-run"],
    {
      cwd: purgeCwd,
      env: dbEnv,
    },
  );
  assert.match(
    dryRun,
    /deleted=2/,
    `dry-run must report only the old rows: ${dryRun}`,
  );
  assert.equal(
    metricCount(`site_id='${site}' AND query_text LIKE 'metric-old-%'`),
    2,
    "dry-run must not delete",
  );
  const purged = command("go", ["run", "./cmd/search-metrics-purge"], {
    cwd: purgeCwd,
    env: dbEnv,
  });
  assert.match(
    purged,
    /deleted=2/,
    `purge must delete the old rows: ${purged}`,
  );
  assert.equal(
    metricCount(`site_id='${site}' AND query_text LIKE 'metric-old-%'`),
    0,
    "91+ day rows must leave the retained detail",
  );
  assert.equal(
    metricCount(`site_id='${site}' AND query_text LIKE 'metric-fresh-%'`),
    2,
    "rows inside the window must survive",
  );
  console.log(
    "PASS: search metrics retained 90 days and purged older detail only",
  );

  console.log(
    "PASS: P4-T005 reader search delivered against real PostgreSQL + RustFS + Meilisearch + Core server + Worker + Astro remote export + Chrome — exact manifest hits with highlights/facets/pagination, zero-leak denials, query-time head binding with no mixed or stale content, honest 503 with recovery, and the full /search browser journey.",
  );
  console.log(
    "LIMIT: metrics aggregation/PV-UV/helpfulness (Phase 8), systematic rebuild/retry matrix (P4-T007) and joint acceptance (P4-T008) remain undelivered; P7-T005 restricted runtime authorization is covered here for anonymous/invalid/member paths and by the Core integration suite for member-without-role/revocation paths. P4-T006 records raw search detail and the 90-day purge command only.",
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
