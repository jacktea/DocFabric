// P4-T004: real reader search projection delivery. Disposable PostgreSQL +
// RustFS + real Meilisearch (the compose-pinned digest) + the real Core server
// and the real Worker binary with the reader projection consumer, plus the
// reader-search-rebuild command.
//
// Covers: non-activated snapshot/build candidates producing zero reader
// documents; activation projecting the exact Manifest revision/title/text;
// WorkingCopy edits after activation not touching the reader index; activation
// switching to a second Publication without any old-family hit; rollback to the
// historical Publication; Meilisearch-down retry/dead-letter with the previous
// family preserved and rebuild recovery; explicit Site deactivation removing
// the whole Site family.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";
import { createSearchProjectionValidator } from "./search-projection-contract.mjs";

/** @typedef {Record<string, any>} ReaderIndexDocument */

const root = process.cwd();
const container = `docfabric-reader-search-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-reader-search-"));
const database = "reader_search_test";
const meiliKey = "reader-search-" + crypto.randomBytes(12).toString("hex");
const projectId = "reader-search";
const migrationManifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const readerSchema = JSON.parse(
  fs.readFileSync(
    "packages/search-projection-schema/reader-document.schema.json",
    "utf8",
  ),
);
const schemaFields = Object.keys(readerSchema.properties).sort();
const validator = createSearchProjectionValidator();
/** @type {import("node:child_process").ChildProcess[]} */
const processes = [];
/** @type {(() => string)[]} */
const workerLogs = [];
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
  return await fetch(meiliBase + pathAndQuery, {
    ...init,
    headers: {
      Authorization: `Bearer ${meiliKey}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}
/** The engine primary key: bijective encoding of the logical documentKey.
 * @param {string} key */
function readerEngineKey(key) {
  const [namespace, site, publication, document, locale] = key.split(":");
  return `${namespace}-${site.length}-${site}-${publication.length}-${publication}-${document.length}-${document}-${locale}`;
}
/** @param {string} siteId @returns {Promise<any[]>} */
async function siteDocs(siteId) {
  const filter = encodeURIComponent(`siteId = "${siteId}"`);
  const response = await meili(
    `/indexes/docfabric_reader_v1/documents?filter=${filter}&limit=100`,
  );
  if (response.status === 404) return [];
  if (response.status !== 200) {
    assert.fail(
      `list reader docs: ${response.status} ${await response.text()}`,
    );
  }
  return (await response.json()).results;
}
/** @param {string} siteId @param {(docs: any[]) => boolean} predicate @param {string} label */
async function waitForSite(siteId, predicate, label) {
  return await until(
    async () => {
      const docs = await siteDocs(siteId);
      return predicate(docs) ? docs : null;
    },
    label,
    30000,
  );
}
/** Worker idleness: nothing claimable remains (dead letters at the cap count
 * as drained). @param {number} maxAttempts */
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
    `Reader search projection integration: cwd=${root}; containers=${container}/-storage/-meili; database=${database}`,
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
    ["build", "-o", path.join(temp, "rebuild"), "./cmd/reader-search-rebuild"],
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
    "reader index must not exist before the first gate write",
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
    DOCFABRIC_S3_BUCKET: "reader-search-test",
    DOCFABRIC_S3_PREFIX: "reader-search-test/",
  };
  const credential = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "reader-search-admin",
        "--organization-id",
        "reader-search-org",
        "--display-name",
        "Reader Search Admin",
        "--organization-name",
        "Reader Search Org",
      ],
      { cwd: path.join(root, "backend"), env: dbEnv },
    ),
  );
  sql(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','reader-search-org','Reader Search','en','v1');
       INSERT INTO project_memberships VALUES('${projectId}','reader-search-admin','administrator');`);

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

  /** @param {string} method @param {string} route @param {any} [body] @param {Record<string,string>} [headers] */
  const op = async (method, route, body, headers = {}) => {
    const response = await fetch(base + route, {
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
    };
  };
  const idem = () => ({
    "Idempotency-Key": `reader-search-${crypto.randomUUID()}`,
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
    workerLogs.push(output);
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
        "meili tasks tail: " + JSON.stringify(tasks.results?.slice(-10)),
      );
    } catch {
      console.error("engine diagnostics unavailable");
    }
  };
  dumpDiagnosticsOuter = dumpDiagnostics;

  // ------------------------------------------------------------- content
  const goodWorker = startWorker(meiliBase, 5, "300ms");
  const space = ok(
    await op(
      "POST",
      `/projects/${projectId}/spaces`,
      { name: "Reader Guide" },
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
          reason: "reader search projection acceptance",
        },
        { ...idem(), "If-Match": etagOf(editorial) },
      ),
      `approve ${documentId}`,
    );
    return revision;
  };
  const alphaTextV1 = "alpha v1 needle activation";
  const betaTextV1 = "beta v1 needle activation";
  const docAlpha = await createDoc("Alpha Guide v1", alphaTextV1);
  const docBeta = await createDoc("Beta Guide v1", betaTextV1);
  await submitAndApprove(docAlpha, null);
  await submitAndApprove(docBeta, null);
  console.log("PASS: two documents approved with exact revisions.");

  // ------------------------------------------------------------- site setup
  const site = ok(
    await op(
      "POST",
      `/projects/${projectId}/sites`,
      {
        name: "Reader Search Center",
        template: "help-center",
        ownerUserId: "reader-search-admin",
      },
      idem(),
    ),
    "site created",
  ).siteId;
  const siteBase = `/sites/${site}`;
  const siteRead = await op("GET", siteBase);
  ok(siteRead, "read site");
  const siteDraft = siteRead.body.draft;
  siteDraft.enabledLocales = ["en"];
  siteDraft.missingLocalePolicy = "fallback";
  siteDraft.fallbackLocale = "en";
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
            label: "Reader Guide",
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
        nodeId: "grp-docs",
        label: "Guides",
        route: "/guides",
        documentId: null,
        spaceId: null,
        collectionId: null,
        children: [
          {
            kind: "page",
            nodeId: "pg-alpha",
            label: "Alpha Guide",
            route: "/alpha",
            children: null,
            documentId: docAlpha,
            spaceId: null,
            collectionId: null,
          },
          {
            kind: "page",
            nodeId: "pg-beta",
            label: "Beta Guide",
            route: "/beta",
            children: null,
            documentId: docBeta,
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
  console.log("PASS: site draft, sources, navigation and theme configured.");

  // ------------------------------------------------------- publish helpers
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
        reason: "reader search projection acceptance",
      },
      idem(),
    );
    assert(
      rolled.status === 200 || rolled.status === 201,
      `rollback: ${rolled.status} ${JSON.stringify(rolled.body)}`,
    );
  };

  // -------------------------------------------------- candidate zero writes
  const cycle1 = await publish();
  await workerIdle(5);
  assert.equal(
    (await siteDocs(site)).length,
    0,
    "an unactivated snapshot/build must not create reader documents",
  );
  console.log("PASS: non-activated candidates produced zero reader documents");

  // ------------------------------------------------------- activation write
  await activate(cycle1.buildId);
  const docs1 = await waitForSite(
    site,
    (docs) =>
      docs.length === 2 &&
      docs.every(
        (/** @type {ReaderIndexDocument} */ doc) =>
          doc.publicationId === cycle1.publicationId &&
          doc.revision === 1 &&
          doc.locale === "en" &&
          doc.actualLocale === "en" &&
          doc.localeFallback === false,
      ),
    "activated publication projected",
  );
  const alpha1 = docs1.find(
    (/** @type {ReaderIndexDocument} */ doc) => doc.documentId === docAlpha,
  );
  const beta1 = docs1.find(
    (/** @type {ReaderIndexDocument} */ doc) => doc.documentId === docBeta,
  );
  assert(alpha1 && beta1, "both documents projected");
  assert.equal(alpha1.title, "Alpha Guide v1");
  assert.equal(beta1.title, "Beta Guide v1");
  assert.match(alpha1.bodyText, /alpha v1 needle activation/);
  assert.match(beta1.bodyText, /beta v1 needle activation/);
  for (const doc of docs1) {
    assert.deepEqual(
      Object.keys(doc).sort(),
      schemaFields,
      "index document field set must equal the closed reader schema",
    );
    assert.equal(doc.indexId, readerEngineKey(doc.documentKey));
    assert.equal(
      doc.documentKey,
      `rdr:${site}:${cycle1.publicationId}:${doc.documentId}:en`,
    );
    const asReader = validator.validate(doc, "reader");
    assert.equal(asReader.verdict, "valid", JSON.stringify(asReader.issues));
    const asAdmin = validator.validate(doc, "admin");
    assert.equal(asAdmin.verdict, "invalid");
    assert.deepEqual(
      asAdmin.issues.map((issue) => issue.path),
      ["/projection"],
    );
    for (const forbidden of [
      "spaceId",
      "projectId",
      "editorialState",
      "workingCopyVersion",
    ]) {
      assert(!(forbidden in doc), `reader index leaked ${forbidden}`);
    }
  }
  console.log(
    "PASS: activation projected the exact Manifest revision and text",
  );

  // -------------------------------------- WorkingCopy edits do not leak
  const alphaDraft = await op("GET", `/documents/${docAlpha}/draft?locale=en`);
  ok(alphaDraft, "read alpha draft");
  const workingCopyEdit = await op(
    "PUT",
    `/documents/${docAlpha}/draft?locale=en`,
    {
      title: "Alpha Guide v1",
      audience: "Public",
      applicableProductVersionIds: [],
      body: kdoc("working copy only needle never searchable"),
      expectedApprovedRevision: 1,
    },
    { "If-Match": etagOf(alphaDraft) },
  );
  ok(workingCopyEdit, "save alpha draft");
  await workerIdle(5);
  const afterDraft = await waitForSite(
    site,
    (docs) =>
      docs.length === 2 &&
      docs.every(
        (/** @type {ReaderIndexDocument} */ doc) =>
          doc.publicationId === cycle1.publicationId && doc.revision === 1,
      ),
    "reader family unchanged by WorkingCopy edit",
  );
  assert.match(
    afterDraft.find(
      (/** @type {ReaderIndexDocument} */ doc) => doc.documentId === docAlpha,
    ).bodyText,
    /alpha v1 needle activation/,
  );
  assert(
    afterDraft.every(
      (/** @type {ReaderIndexDocument} */ doc) =>
        !/working copy only needle/.test(doc.bodyText),
    ),
    "WorkingCopy text must never enter the reader index",
  );
  console.log(
    "PASS: WorkingCopy edits after activation did not change reader documents",
  );

  // ------------------------------------------- second publication switch
  const alphaV2 = await op("GET", `/documents/${docAlpha}/draft?locale=en`);
  ok(alphaV2, "read alpha draft v2");
  const alphaV2Save = await op(
    "PUT",
    `/documents/${docAlpha}/draft?locale=en`,
    {
      title: "Alpha Guide v2",
      audience: "Public",
      applicableProductVersionIds: [],
      body: kdoc("alpha v2 needle switched publication"),
      expectedApprovedRevision: 1,
    },
    { "If-Match": etagOf(alphaV2) },
  );
  ok(alphaV2Save, "save alpha v2 draft");
  const revision2 = await submitAndApprove(docAlpha, 1);
  assert.equal(revision2, 2, "second approved revision");
  const cycle2 = await publish();
  await workerIdle(5);
  // The second snapshot/build is a candidate: the served family is untouched.
  const beforeSwitch = await siteDocs(site);
  assert(
    beforeSwitch.length === 2 &&
      beforeSwitch.every(
        (/** @type {ReaderIndexDocument} */ doc) =>
          doc.publicationId === cycle1.publicationId && doc.revision === 1,
      ),
    "an unactivated second build must not change the served family",
  );
  await activate(cycle2.buildId);
  const docs2 = await waitForSite(
    site,
    (docs) =>
      docs.length === 2 &&
      docs.every(
        (/** @type {ReaderIndexDocument} */ doc) =>
          doc.publicationId === cycle2.publicationId,
      ) &&
      docs.find(
        (/** @type {ReaderIndexDocument} */ doc) => doc.documentId === docAlpha,
      )?.revision === 2,
    "second publication switched atomically",
  );
  assert(
    docs2.every(
      (/** @type {ReaderIndexDocument} */ doc) =>
        !doc.documentKey.includes(cycle1.publicationId),
    ),
    "the previous publication family must be gone after the switch",
  );
  assert.match(
    docs2.find(
      (/** @type {ReaderIndexDocument} */ doc) => doc.documentId === docAlpha,
    ).bodyText,
    /alpha v2 needle/,
  );
  assert.equal(
    docs2.find(
      (/** @type {ReaderIndexDocument} */ doc) => doc.documentId === docAlpha,
    ).title,
    "Alpha Guide v2",
  );
  console.log("PASS: activation switch left only the new publication family");

  // ------------------------------------------------------------- rollback
  await rollback(cycle1.buildId);
  const docs3 = await waitForSite(
    site,
    (docs) =>
      docs.length === 2 &&
      docs.every(
        (/** @type {ReaderIndexDocument} */ doc) =>
          doc.publicationId === cycle1.publicationId,
      ) &&
      docs.find(
        (/** @type {ReaderIndexDocument} */ doc) => doc.documentId === docAlpha,
      )?.revision === 1,
    "rollback restored the historical publication",
  );
  assert(
    docs3.every(
      (/** @type {ReaderIndexDocument} */ doc) =>
        !doc.documentKey.includes(cycle2.publicationId),
    ),
    "the rolled-back publication family must be gone",
  );
  assert.match(
    docs3.find(
      (/** @type {ReaderIndexDocument} */ doc) => doc.documentId === docAlpha,
    ).bodyText,
    /alpha v1 needle/,
  );
  console.log("PASS: rollback restored the previous publication family");

  // ---------------------------------------- engine-down retry / dead letter
  const cycle3 = await publish();
  await workerIdle(5);
  await stopProcess(goodWorker.child, "good worker");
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
  await activate(cycle3.buildId);
  const failingWorker = startWorker(meiliBase, 1, "100ms");
  await until(
    async () =>
      sql(
        `SELECT count(*) FROM outbox_events WHERE processed_at IS NULL AND attempts >= 1
         AND payload->'target'->>'kind' = 'publication_activation';`,
      ) !== "0",
    "activation event dead-lettered after engine failure",
    30000,
  );
  const deadLetter = sql(
    `SELECT coalesce(last_error,'') FROM outbox_events WHERE processed_at IS NULL AND attempts >= 1
     AND payload->'target'->>'kind' = 'publication_activation' ORDER BY occurred_at DESC LIMIT 1;`,
  );
  assert(
    /meili/i.test(deadLetter) || /connection|refused|dial/i.test(deadLetter),
    "dead-letter must record the engine failure: " + deadLetter,
  );
  await stopProcess(failingWorker.child, "failing worker");
  docker("start", meiliContainer);
  // Docker may reassign the ephemeral host port on start; re-read it before
  // polling health and before any later worker/rebuild uses meiliBase.
  meiliBase = `http://127.0.0.1:${docker("port", meiliContainer, "7700/tcp").split(":").at(-1)}`;
  await until(async () => {
    try {
      return (await fetch(`${meiliBase}/health`)).ok;
    } catch {
      return false;
    }
  }, "Meilisearch restart health");
  const afterOutage = await siteDocs(site);
  assert(
    afterOutage.length === 2 &&
      afterOutage.every(
        (/** @type {ReaderIndexDocument} */ doc) =>
          doc.publicationId === cycle1.publicationId,
      ),
    "a failed switch must leave the previous family intact",
  );
  console.log(
    "PASS: engine-down event retried and preserved the previous family",
  );

  // ------------------------------------------------------------- rebuild
  // Meilisearch restarts may reassign the host port, so the rebuild
  // environment is rebuilt per invocation instead of captured once.
  const rebuildEnv = () => ({
    ...workerEnv(meiliBase, 5, "300ms"),
    PGDATABASE: database,
  });
  // Cross-projection isolation: the reader rebuild must never touch the
  // admin index (it may be absent in a reader-only run, and then stays absent).
  const adminProjectionSnapshot = async () => {
    const response = await meili(
      "/indexes/docfabric_admin_v1/documents?limit=100",
    );
    if (response.status === 404) return "absent";
    if (response.status !== 200) {
      assert.fail(
        `admin index snapshot: ${response.status} ${await response.text()}`,
      );
    }
    return JSON.stringify((await response.json()).results);
  };
  const adminProjectionBefore = await adminProjectionSnapshot();
  const rebuilt = command(path.join(temp, "rebuild"), ["--site", site], {
    cwd: root,
    env: rebuildEnv(),
  });
  assert.match(
    rebuilt,
    new RegExp(
      `reader-search-rebuild ${site}: publication=${cycle3.publicationId} written=2 deleted=2`,
    ),
    rebuilt,
  );
  const docs4 = await waitForSite(
    site,
    (docs) =>
      docs.length === 2 &&
      docs.every(
        (/** @type {ReaderIndexDocument} */ doc) =>
          doc.publicationId === cycle3.publicationId,
      ) &&
      docs.find(
        (/** @type {ReaderIndexDocument} */ doc) => doc.documentId === docAlpha,
      )?.revision === 2,
    "rebuild converged to the current head",
  );
  assert(
    docs4.every(
      (/** @type {ReaderIndexDocument} */ doc) =>
        !doc.documentKey.includes(cycle1.publicationId),
    ),
    "rebuild must delete the old publication family",
  );
  console.log("PASS: reader-search-rebuild converged the site");

  // ------------------------------------------- rebuild matrix (P4-T007)
  // A truthless reader key (another Publication family) must be deleted by
  // the site rebuild; the next run then writes the same keys and deletes
  // nothing. The serving head is the only allowed truth for the reader index.
  const staleLogical = `rdr:${site}:stale-publication-x:stale-document-x:en`;
  const staleDoc = {
    ...docs4[0],
    documentKey: staleLogical,
    indexId: readerEngineKey(staleLogical),
    publicationId: "stale-publication-x",
    documentId: "stale-document-x",
    title: "Stale Ghost",
    bodyText: "stale ghost needle",
    revision: 1,
    route: "/stale",
  };
  const staleTask = await meili("/indexes/docfabric_reader_v1/documents", {
    method: "POST",
    body: JSON.stringify([staleDoc]),
  });
  assert.equal(staleTask.status, 202);
  await until(
    async () =>
      (await siteDocs(site)).some((doc) => doc.documentKey === staleLogical),
    "stale reader key indexed",
  );
  const staleRun = command(path.join(temp, "rebuild"), ["--site", site], {
    cwd: root,
    env: rebuildEnv(),
  });
  assert.match(
    staleRun,
    new RegExp(
      `reader-search-rebuild ${site}: publication=${cycle3.publicationId} written=2 deleted=1`,
    ),
    staleRun,
  );
  const docs5 = await waitForSite(
    site,
    (docs) =>
      docs.length === 2 &&
      docs.every(
        (/** @type {ReaderIndexDocument} */ doc) =>
          doc.publicationId === cycle3.publicationId,
      ),
    "stale reader key removed",
  );
  assert(
    docs5.every(
      (/** @type {ReaderIndexDocument} */ doc) =>
        doc.documentKey !== staleLogical,
    ),
    "the injected stale key must be gone",
  );
  const idempotentRun = command(path.join(temp, "rebuild"), ["--site", site], {
    cwd: root,
    env: rebuildEnv(),
  });
  assert.match(
    idempotentRun,
    new RegExp(
      `reader-search-rebuild ${site}: publication=${cycle3.publicationId} written=2 deleted=0`,
    ),
    idempotentRun,
  );
  console.log(
    "PASS: reader rebuild is idempotent — second run wrote the same keys and deleted no stale key",
  );

  // A candidate snapshot/build exists but is not activated: the rebuild must
  // stay on the serving head and never index the candidate family.
  const goodWorker3 = startWorker(meiliBase, 5, "300ms");
  await workerIdle(5);
  const cycle4 = await publish();
  await workerIdle(5);
  const candidateRun = command(path.join(temp, "rebuild"), ["--site", site], {
    cwd: root,
    env: rebuildEnv(),
  });
  assert.match(
    candidateRun,
    new RegExp(
      `reader-search-rebuild ${site}: publication=${cycle3.publicationId} written=2 deleted=0`,
    ),
    candidateRun,
  );
  const docs6 = await siteDocs(site);
  assert(
    docs6.every(
      (/** @type {ReaderIndexDocument} */ doc) =>
        doc.publicationId === cycle3.publicationId &&
        !doc.documentKey.includes(cycle4.publicationId),
    ),
    "rebuild must never admit the unactivated candidate",
  );
  console.log(
    "PASS: reader rebuild removed an injected stale family key and never admitted the unactivated candidate",
  );
  assert.equal(
    await adminProjectionSnapshot(),
    adminProjectionBefore,
    "the reader rebuild left the admin projection index untouched",
  );
  console.log("PASS: reader rebuild left the admin projection index untouched");

  // An unreachable engine must fail the rebuild honestly and never delete the
  // serving family; the existing family stays servable for recovery.
  await stopProcess(goodWorker3.child, "third good worker");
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
    ["--site", site],
    { cwd: root, env: rebuildEnv(), encoding: "utf8" },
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
  const docs7 = await siteDocs(site);
  assert(
    docs7.length === 2 &&
      docs7.every(
        (/** @type {ReaderIndexDocument} */ doc) =>
          doc.publicationId === cycle3.publicationId,
      ),
    "a failed rebuild must leave the serving family intact",
  );
  console.log(
    "PASS: reader rebuild failed honestly with the engine down and left the serving family intact",
  );

  // ------------------------------------------- duplicate delivery (P4-T007)
  // An already-projected event is acknowledged from the inbox without any
  // engine task; the crash window (index written, inbox not committed)
  // replays into the current head, never duplicates.
  const deliveryWorker = startWorker(meiliBase, 5, "300ms");
  await workerIdle(5);
  const taskTotal = async () =>
    (await (await meili("/tasks?limit=1")).json()).total;
  const delivered = sql(
    `SELECT e.id FROM outbox_events e
     JOIN search_projection_inbox i ON i.event_id=e.id AND i.consumer='reader-search-projection-v1'
     WHERE e.payload->'target'->>'kind' IN ('publication_activation','publication_rollback','site_deactivation')
       AND e.processed_at IS NOT NULL
     ORDER BY e.occurred_at DESC;`,
  )
    .split("\n")
    .filter(Boolean);
  assert(delivered.length >= 1, "a delivered reader trigger event is required");
  /** @param {string} eventId @param {boolean} inboxKept */
  const readerRedeliver = async (eventId, inboxKept) => {
    if (!inboxKept)
      sql(
        `DELETE FROM search_projection_inbox WHERE consumer='reader-search-projection-v1' AND event_id='${eventId}';`,
      );
    sql(
      `UPDATE outbox_events SET processed_at=NULL, attempts=0, last_error=NULL, available_at=now() WHERE id='${eventId}';`,
    );
    await until(
      async () =>
        sql(
          `SELECT processed_at IS NOT NULL FROM outbox_events WHERE id='${eventId}';`,
        ) === "t",
      "redelivered reader event processed",
      30000,
    );
  };
  const deliveryBefore = JSON.stringify(await siteDocs(site));
  const tasksBefore = await taskTotal();
  await readerRedeliver(delivered[0], true);
  assert.equal(
    await taskTotal(),
    tasksBefore,
    "inbox-hit redelivery must not submit an engine task",
  );
  assert.equal(
    sql(
      `SELECT count(*) FROM search_projection_inbox WHERE consumer='reader-search-projection-v1' AND event_id='${delivered[0]}';`,
    ),
    "1",
    "duplicate delivery keeps exactly one inbox row",
  );
  assert.equal(
    JSON.stringify(await siteDocs(site)),
    deliveryBefore,
    "inbox-hit redelivery must not rewrite the index",
  );
  console.log(
    "PASS: duplicate reader delivery was acknowledged by the inbox without any index write",
  );

  const tasksBeforeReplay = await taskTotal();
  await readerRedeliver(delivered[0], false);
  assert(
    (await taskTotal()) > tasksBeforeReplay,
    "crash-window replay must rewrite the documents",
  );
  assert.equal(
    sql(
      `SELECT count(*) FROM search_projection_inbox WHERE consumer='reader-search-projection-v1' AND event_id='${delivered[0]}';`,
    ),
    "1",
    "replayed event restored exactly one inbox row",
  );
  const replayed = await siteDocs(site);
  assert.equal(replayed.length, 2, "replay must not add documents");
  assert.equal(
    new Set(replayed.map((doc) => doc.documentKey)).size,
    replayed.length,
    "replay must not duplicate document keys",
  );
  assert.equal(
    JSON.stringify(replayed),
    deliveryBefore,
    "replay converges to the current head",
  );
  await stopProcess(deliveryWorker.child, "reader delivery worker");
  console.log(
    "PASS: crash-window redelivery converged the reader index without duplicate documents",
  );

  // ----------------------- deactivation vs stale index (P4-T007)
  // With the worker stopped, deactivation must deny at query time immediately
  // while the old family is still physically indexed; the site rebuild then
  // removes the family without any consumer, and a late worker only confirms.
  /** @param {string} route */
  const anonymousGet = async (route) => {
    const response = await fetch(base + route);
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
  const familyBeforeDeactivation = await siteDocs(site);
  assert.equal(familyBeforeDeactivation.length, 2);
  assert.equal(
    Number(
      sql(`SELECT count(*) FROM search_query_metrics WHERE site_id='${site}';`),
    ),
    0,
  );
  const deactivated = await op(
    "POST",
    siteBase + "/deactivate",
    { confirmed: true, reason: "reader rebuild matrix acceptance" },
    idem(),
  );
  assert(
    deactivated.status === 200 || deactivated.status === 201,
    `deactivate: ${deactivated.status} ${JSON.stringify(deactivated.body)}`,
  );
  const denied = await anonymousGet(
    `/public/sites/${site}/search?q=${encodeURIComponent("alpha needle")}`,
  );
  assert.equal(
    denied.status,
    404,
    "deactivation must deny at query time immediately",
  );
  assert.deepEqual(
    Object.keys(denied.body).sort(),
    ["code", "status", "title", "traceId", "type"],
    "denial body must carry exactly the problem fields",
  );
  for (const forbidden of ["items", "total", "facets", "hits", "count"])
    assert(!(forbidden in denied.body), `denial leaked ${forbidden}`);
  assert.equal(
    Number(
      sql(`SELECT count(*) FROM search_query_metrics WHERE site_id='${site}';`),
    ),
    0,
    "a denied reader search must not write metric detail",
  );
  assert.equal(
    (await siteDocs(site)).length,
    2,
    "the stale family is still physically indexed",
  );
  const deactivateRun = command(path.join(temp, "rebuild"), ["--site", site], {
    cwd: root,
    env: rebuildEnv(),
  });
  assert.match(
    deactivateRun,
    new RegExp(
      `reader-search-rebuild ${site}: publication= written=0 deleted=2`,
    ),
    deactivateRun,
  );
  await waitForSite(
    site,
    (docs) => docs.length === 0,
    "rebuild removed the deactivated family",
  );
  assert.equal(
    sql(`SELECT serving_state FROM sites WHERE id='${site}';`),
    "deactivated",
  );
  const deactivationWorker = startWorker(meiliBase, 5, "300ms");
  await workerIdle(5);
  await until(
    async () =>
      sql(
        `SELECT count(*) FROM search_projection_inbox WHERE consumer='reader-search-projection-v1'
         AND event_id IN (SELECT id FROM outbox_events WHERE payload->'target'->>'kind'='site_deactivation');`,
      ) === "1",
    "deactivation event acknowledged by the inbox",
  );
  assert.equal(
    (await siteDocs(site)).length,
    0,
    "the family stays empty after the worker catches up",
  );
  await stopProcess(deactivationWorker.child, "deactivation worker");
  console.log(
    "PASS: deactivation took effect at query time while the stale reader family was still indexed, and rebuild removed it",
  );

  console.log(
    "PASS: P4-T004 reader projection delivered against real PostgreSQL + RustFS + Meilisearch + Core server + Worker — candidates never searchable, exact activation projection, WorkingCopy isolation, atomic activation switch, rollback, engine-down retry/dead-letter with preserved context, site-scoped rebuild and deactivation removal.",
  );
  console.log(
    "LIMIT: reader search HTTP/UI, query-time head binding and permission/gating behavior remain P4-T005; metrics P4-T006; the systematic rebuild/retry matrix P4-T007. No tokenization or ranking behavior is claimed here.",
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
