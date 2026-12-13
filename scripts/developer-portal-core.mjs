// P6-T006: real Developer Portal API Reference acceptance. Disposable
// PostgreSQL + RustFS + real Core server + real Outbox Worker, an API
// Definition imported through the formal contract, a Site with an
// `api_definition` source, snapshot/build/activation, anonymous public read,
// the default Multi-Site runtime (ADR-053 §5.1), a real remote-mode Astro
// export and headless Chrome journeys.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";
import { loadOpenAPI, compileAPI } from "./openapi-contract.mjs";
import { createPublicationValidator } from "./publication-contract.mjs";

const root = process.cwd();
const container = `docfabric-developer-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const meiliKey = "developer-portal-" + crypto.randomBytes(12).toString("hex");
const meiliImage = (() => {
  const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin the Meilisearch image by digest");
  return match[1];
})();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-developer-run-"));
const screenshots = path.join(root, "docs/issues/evidence/screenshots");
fs.mkdirSync(screenshots, { recursive: true });
const migrationsManifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const api = await loadOpenAPI();
const validator = compileAPI(api);
const publication = createPublicationValidator();
const fixturePayload = JSON.parse(
  fs.readFileSync(
    "packages/publication-schema/fixtures/airplm/api/airplm-users-r9-en.json",
    "utf8",
  ),
);
const importedDocument = fixturePayload.document;
// A second, intentionally minimal contract exercises the reader's honest
// empty schemas/security/server states without inventing content.
const emptyDocument = `openapi: 3.1.0
info:
  title: Empty API
  version: "2026-00"
paths:
  /ping:
    get:
      operationId: ping
      summary: Ping
      responses:
        "204":
          description: No content
`;
/** @type {import("node:child_process").ChildProcess | undefined} */
let server;
/** @type {import("node:child_process").ChildProcess | undefined} */
let worker;
/** @type {import("node:http").Server | undefined} */
let frontend;
/** @type {import("node:child_process").ChildProcess | undefined} */
let renderer;
/** @type {import("playwright").Browser | undefined} */
let browser;
let captures = 0;

/** @param {string} bin @param {string[]} args @param {Omit<import("node:child_process").SpawnSyncOptionsWithStringEncoding,"encoding">} [options] */
function command(bin, args, options = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(r.status, 0, `${bin} failed: ${r.stderr}`);
  return r.stdout.trim();
}
/** @param {...string} args */
const docker = (...args) => command("docker", args);
/** Reserve and release a loopback port for a child server. */
async function freePort() {
  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const address = reserve.address();
  assert(address && typeof address !== "string");
  await new Promise((r) => reserve.close(r));
  return address.port;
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
      "developer_test",
    ],
    { input: sql },
  );

/** @param {any} value @returns {any} */
const deref = (value) =>
  value?.$ref
    ? value.$ref
        .split("/")
        .slice(1)
        .reduce((/** @type {any} */ v, /** @type {string} */ k) => v[k], api)
    : value;
/** @param {Parameters<typeof fetch>[0]} input @param {RequestInit} [init] */
async function contractFetch(input, init = {}) {
  const url = new URL(String(input)),
    method = (init.method ?? "GET").toLowerCase();
  const route = Object.entries(api.paths)
    .map(([pattern, item]) => ({
      pattern,
      item,
      match: url.pathname
        .replace(/^\/api\/v1/, "")
        .match(new RegExp(`^${pattern.replace(/\{[^}]+\}/g, "([^/]+)")}$`)),
    }))
    .find((r) => r.match && r.item[method]);
  assert(route, "unknown API path");
  assert(route.match);
  const match = route.match;
  const op = route.item[method];
  const parameters = [
    ...(route.item.parameters ?? []),
    ...(op.parameters ?? []),
  ].map(deref);
  /** @type {Record<string,any>} */
  const req = {};
  const headers = new Headers(init.headers);
  for (const location of ["path", "query", "header"]) {
    const selected = parameters.filter((p) => p.in === location);
    if (!selected.length) continue;
    req[location === "header" ? "headers" : location] = Object.fromEntries(
      selected.flatMap((p) => {
        const index =
          [...route.pattern.matchAll(/\{([^}]+)\}/g)].findIndex(
            (m) => m[1] === p.name,
          ) + 1;
        /** @type {string | number | null} */
        let value =
          location === "path"
            ? decodeURIComponent(match[index])
            : location === "query"
              ? url.searchParams.get(p.name)
              : headers.get(p.name);
        if (value === null) return [];
        if (deref(p.schema)?.type === "integer") value = Number(value);
        return [[location === "header" ? p.name.toLowerCase() : p.name, value]];
      }),
    );
  }
  if (init.body) req.body = JSON.parse(String(init.body));
  const validRequest = validator.validateOperation(
    op.operationId,
    "request",
    req,
  );
  assert(
    validRequest.valid,
    `${op.operationId} request: ${JSON.stringify(validRequest.errors)}`,
  );
  const response = await fetch(input, init);
  const body = await response.clone().json();
  const definition = deref(op.responses[String(response.status)]);
  assert(definition, `${op.operationId} unexpected status ${response.status}`);
  const expectedHeaders = [
    "content-type",
    "cache-control",
    ...Object.keys(definition.headers ?? {}).map((k) => k.toLowerCase()),
  ];
  const actualHeaders = Object.fromEntries(
    expectedHeaders.map((k) => [k, response.headers.get(k)]),
  );
  const valid = validator.validateOperation(
    op.operationId,
    "response",
    { body, headers: actualHeaders },
    response.status,
  );
  assert(
    valid.valid,
    `${op.operationId} response: ${JSON.stringify(valid.errors)}`,
  );
  captures++;
  return { status: response.status, body, headers: response.headers };
}

try {
  docker(
    "run",
    "-d",
    "--name",
    container,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    "POSTGRES_DB=developer_test",
    "-p",
    "127.0.0.1::5432",
    migrationsManifest.image,
  );
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (
      spawnSync(
        "docker",
        [
          "exec",
          container,
          "psql",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
          "-d",
          "developer_test",
          "-c",
          "SELECT 1",
        ],
        { stdio: "ignore" },
      ).status === 0
    ) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert(ready, "PostgreSQL did not become ready");
  query(migrationSQL(loadMigrations()));
  const storage = await startObjectStorage(storageContainer);
  docker(
    "run",
    "-d",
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
  const meiliBase = `http://127.0.0.1:${docker("port", meiliContainer, "7700/tcp").split(":").at(-1)}`;
  let meiliReady = false;
  for (let i = 0; i < 200; i++) {
    try {
      if ((await fetch(`${meiliBase}/health`)).ok) {
        meiliReady = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert(meiliReady, "Meilisearch did not become ready");
  console.log(
    `PASS: disposable PostgreSQL + RustFS + Meilisearch ready (${storage.endpoint}).`,
  );
  // The default Multi-Site runtime (ADR-053 §5.1) gets its own loopback port.
  const rendererPort = await freePort();
  const rendererBase = `http://127.0.0.1:${rendererPort}`;
  const rendererSecret = crypto.randomBytes(24).toString("hex");
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: docker("port", container, "5432/tcp").split(":").at(-1),
    PGUSER: "postgres",
    PGDATABASE: "developer_test",
    PGSSLMODE: "disable",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "developer-test",
    DOCFABRIC_S3_PREFIX: "developer-test/",
    // P7-T003/ADR-040: Core requires an identity secret key; the disposable
    // stack provisions its own.
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
    // Path-routed Multi-Site runtime, reached over loopback only.
    DOCFABRIC_RENDERER_PUBLIC_URL: rendererBase,
    DOCFABRIC_RENDERER_INTERNAL_URL: rendererBase,
    DOCFABRIC_RENDERER_ROUTING_MODE: "path",
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
  };
  const credential = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "dev-user",
        "--organization-id",
        "dev-org",
        "--display-name",
        "Developer Admin",
        "--organization-name",
        "Developer Org",
      ],
      { cwd: path.join(root, "backend"), env },
    ),
  );
  query(
    "INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('developer-project','dev-org','Developer Demo','en','developer-project-v1'); INSERT INTO project_memberships VALUES('developer-project','dev-user','administrator');",
  );
  const port = await freePort();
  const base = `http://127.0.0.1:${port}/api/v1`;
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
    env,
  });
  command("go", ["build", "-o", path.join(temp, "worker"), "./cmd/worker"], {
    cwd: path.join(root, "backend"),
    env,
  });
  server = spawn(path.join(temp, "server"), [], {
    env: { ...env, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${port}` },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let serverError = "";
  assert(server.stderr);
  server.stderr.on("data", (chunk) => {
    serverError += chunk;
  });
  ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/readyz`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {}
    if (server.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert(ready, "Core not ready: " + serverError);
  worker = spawn(path.join(temp, "worker"), [], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let workerError = "";
  assert(worker.stderr);
  worker.stderr.on("data", (chunk) => {
    workerError += chunk;
  });
  await new Promise((r) => setTimeout(r, 500));
  assert(worker.exitCode === null, "worker exited: " + workerError);
  console.log("PASS: real Core server and Outbox Worker running.");

  const auth = {
    Authorization: `Bearer ${credential.bearerToken}`,
    "Content-Type": "application/json",
  };
  const idempotent = (extra = {}) => ({
    ...auth,
    "Idempotency-Key": `developer-${crypto.randomUUID()}`,
    ...extra,
  });
  /** @param {{body: any}} response @returns {any} */
  const json = (response) => response.body;

  // ---- API Definition and immutable revision ----------------------------
  const definition = json(
    await contractFetch(base + "/projects/developer-project/api-definitions", {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        slug: "airplm-users",
        name: "AirPLM Users API",
        description: "管理 AirPLM 用户与访问权限范围的示例契约。",
      }),
    }),
  );
  const definitionId = definition.apiDefinitionId;
  assert(definitionId, "API definition created");
  const revision = json(
    await contractFetch(base + `/api-definitions/${definitionId}/revisions`, {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({ document: importedDocument }),
    }),
  );
  assert.equal(revision.revision, 1);
  assert.equal(revision.apiVersion, "2026-01");
  assert.equal(revision.openapiVersion, "3.1.0");
  assert.ok(
    ["valid", "warning"].includes(revision.validation.state),
    `unexpected validation state ${revision.validation.state}`,
  );
  const emptyDefinition = json(
    await contractFetch(base + "/projects/developer-project/api-definitions", {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        slug: "empty-api",
        name: "Empty API",
        description: "无模型、无安全声明、无 server 的最小契约。",
      }),
    }),
  );
  const emptyDefinitionId = emptyDefinition.apiDefinitionId;
  const emptyRevision = json(
    await contractFetch(
      base + `/api-definitions/${emptyDefinitionId}/revisions`,
      {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({ document: emptyDocument }),
      },
    ),
  );
  assert.equal(emptyRevision.revision, 1);
  console.log("PASS: API definition r1 imported and validated.");

  // ---- Developer Portal Site with only an api_definition source ---------
  const site = json(
    await contractFetch(base + "/projects/developer-project/sites", {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        name: "AirPLM Developer Portal",
        template: "developer-portal",
        ownerUserId: "dev-user",
      }),
    }),
  ).siteId;
  assert(site, "site created");
  const siteBase = `/sites/${site}`;
  const siteRead = await contractFetch(base + siteBase, { headers: auth });
  const draft = siteRead.body.draft;
  draft.basePath = "/v1";
  draft.defaultLocale = "en";
  draft.enabledLocales = ["en", "zh-CN"];
  draft.missingLocalePolicy = "hide";
  draft.fallbackLocale = null;
  draft.accessMode = "public";
  await contractFetch(base + siteBase + "/draft", {
    method: "PUT",
    headers: idempotent({ "If-Match": siteRead.headers.get("etag") ?? "" }),
    body: JSON.stringify(draft),
  });
  const sourcesRead = await contractFetch(base + siteBase + "/sources", {
    headers: auth,
  });
  await contractFetch(base + siteBase + "/sources", {
    method: "PUT",
    headers: idempotent({ "If-Match": sourcesRead.headers.get("etag") ?? "" }),
    body: JSON.stringify({
      sources: [
        {
          kind: "api_definition",
          label: "Users API",
          spaceId: null,
          rootNodeId: null,
          categoryId: null,
          apiDefinitionId: definitionId,
        },
        {
          kind: "api_definition",
          label: "Empty API",
          spaceId: null,
          rootNodeId: null,
          categoryId: null,
          apiDefinitionId: emptyDefinitionId,
        },
      ],
    }),
  });
  console.log("PASS: Developer Portal draft and API source configured.");

  // ---- Snapshot, build, activation --------------------------------------
  const snapshot = json(
    await contractFetch(base + siteBase + "/publications", {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({}),
    }),
  );
  assert.equal(
    snapshot.summary.apis.entries,
    4,
    "two definitions × two enabled locales",
  );
  const publicationId = snapshot.publicationId;
  const build = json(
    await contractFetch(
      base + siteBase + `/publications/${publicationId}/builds`,
      {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({ retryOf: null }),
      },
    ),
  );
  const buildId = build.buildId;
  for (let i = 0; i < 150; i++) {
    const detail = json(
      await contractFetch(base + siteBase + `/builds/${buildId}`, {
        headers: auth,
      }),
    );
    if (detail.state === "succeeded" || detail.state === "failed") {
      assert.equal(detail.state, "succeeded", JSON.stringify(detail));
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  const comparison = json(
    await contractFetch(base + siteBase + `/builds/${buildId}/activation`, {
      headers: auth,
    }),
  );
  await contractFetch(base + siteBase + `/builds/${buildId}/activation`, {
    method: "POST",
    headers: idempotent(),
    body: JSON.stringify({
      confirmed: true,
      comparisonToken: comparison.comparisonToken,
    }),
  });
  console.log(
    `PASS: publication ${publicationId} built and activated (build ${buildId}).`,
  );

  // ---- Anonymous public head and pinned payload bytes -------------------
  const publicPublication = json(
    await contractFetch(base + `/public/sites/${site}/publication`, {
      headers: { accept: "application/json" },
    }),
  );
  assert.equal(publicPublication.publicationId, publicationId);
  const verdict = publication.validate(publicPublication.manifest);
  assert.equal(verdict.verdict, "valid", JSON.stringify(verdict.issues));
  const manifest = publicPublication.manifest;
  assert.equal(manifest.apis.length, 4);
  const apiEntry = manifest.apis.find(
    (/** @type {any} */ entry) =>
      entry.locale.target === "en" && entry.apiDefinitionId === definitionId,
  );
  assert(apiEntry);
  assert.equal(apiEntry.route, "/v1/en/api/airplm-users");
  assert.equal(apiEntry.payload.mediaType, "application/json");
  const payloadResource = json(
    await contractFetch(
      base +
        `/public/sites/${site}/publication/resources?path=${encodeURIComponent(apiEntry.payload.path)}`,
      { headers: { accept: "application/json" } },
    ),
  );
  const payloadBytes = Buffer.from(payloadResource.content, "base64");
  assert.equal(
    crypto.createHash("sha256").update(payloadBytes).digest("hex"),
    apiEntry.payload.sha256,
  );
  const pinnedPayload = JSON.parse(payloadBytes.toString("utf8"));
  assert.equal(pinnedPayload.schema, "api-payload");
  assert.equal(pinnedPayload.definitionRevision, 1);
  assert.equal(pinnedPayload.contract.operations.length, 6);
  console.log(
    "PASS: anonymous head pins the exact Revision 1 payload and contract.",
  );

  // ---- Default Multi-Site Runtime: zero siteId / coreBaseUrl ------------
  // ADR-047 / ADR-053 §5.1: the default delivery mode reports analytics
  // through the same-origin gateway, so public HTML and its client scripts
  // carry neither the Site id nor the Core base URL.
  const portalRoutes = [
    "/v1/en/api",
    "/v1/en/api/airplm-users",
    "/v1/en/api/empty-api",
    "/v1/zh-CN/api",
    "/v1/zh-CN/api/airplm-users",
    "/v1/zh-CN/api/empty-api",
  ];
  const identities = [
    definitionId,
    emptyDefinitionId,
    publicationId,
    site,
    "developer-project",
    "definitionRevision",
  ];
  const coreOrigin = `http://127.0.0.1:${port}`;
  const analyticsIsland =
    /<script\b[^>]*\bdata-reader-analytics-config\b[^>]*>([\s\S]*?)<\/script>/g;
  const siteSlug = siteRead.body.slug;
  assert(siteSlug, "site slug for the managed entrypoint");
  const mountPrefix = `/s/${siteSlug}`;
  const dist = path.join(root, "apps/site-renderer/dist");
  const rendererEnv = {
    DOCFABRIC_CORE_URL: base,
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_RENDERER_CACHE_DIR: path.join(temp, "renderer-cache"),
    DOCFABRIC_RENDERER_MODE: "multi-site",
  };
  const buildRenderer = (/** @type {NodeJS.ProcessEnv} */ extra) => {
    fs.rmSync(dist, { recursive: true, force: true });
    const astro = spawnSync("pnpm", ["exec", "astro", "build"], {
      cwd: path.join(root, "apps/site-renderer"),
      encoding: "utf8",
      env: { ...process.env, ...extra },
    });
    assert.equal(astro.status, 0, astro.stdout + astro.stderr);
  };
  buildRenderer(rendererEnv);
  renderer = spawn(process.execPath, [path.join(dist, "server", "entry.mjs")], {
    cwd: path.join(root, "apps/site-renderer"),
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(rendererPort),
      ...rendererEnv,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let rendererError = "";
  assert(renderer.stderr);
  renderer.stderr.on("data", (chunk) => {
    rendererError += chunk;
  });
  ready = false;
  for (let i = 0; i < 300; i++) {
    try {
      if ((await fetch(`${rendererBase}/_healthz`)).ok) {
        ready = true;
        break;
      }
    } catch {}
    if (renderer.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert(ready, "Multi-Site renderer not ready: " + rendererError);
  const scriptUrls = new Set();
  for (const route of portalRoutes) {
    const response = await fetch(`${rendererBase}${mountPrefix}${route}`);
    assert.equal(
      response.status,
      200,
      `Multi-Site ${route} -> ${response.status}`,
    );
    const html = await response.text();
    // One analytics island per page, and it names only the same-origin gateway.
    const islands = [...html.matchAll(analyticsIsland)];
    assert.equal(
      islands.length,
      1,
      `Multi-Site ${route}: one analytics config island`,
    );
    assert.deepEqual(JSON.parse(islands[0][1]), {
      analyticsEndpoint: `${mountPrefix}/_gateway/analytics`,
    });
    for (const internal of [
      ...identities,
      coreOrigin,
      "siteId",
      "coreBaseUrl",
    ]) {
      assert.ok(
        !html.includes(internal),
        `Multi-Site ${route} leaks ${internal}`,
      );
    }
    for (const match of html.matchAll(/<script[^>]+src="([^"]+)"/g)) {
      scriptUrls.add(
        new URL(match[1], `${rendererBase}${mountPrefix}/`).toString(),
      );
    }
  }
  assert.ok(scriptUrls.size > 0, "Multi-Site pages reference client scripts");
  for (const url of scriptUrls) {
    const script = await (await fetch(url)).text();
    for (const internal of [site, coreOrigin]) {
      assert.ok(
        !script.includes(internal),
        `Multi-Site script leaks ${internal}: ${url}`,
      );
    }
  }
  // The gateway reports for a page that never learned the Site id.
  const pageView = await fetch(
    `${rendererBase}${mountPrefix}/_gateway/analytics/page-views`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        route: portalRoutes[1],
        anonymousSessionId: crypto.randomBytes(16).toString("hex"),
      }),
    },
  );
  assert.equal(
    pageView.status,
    204,
    `Multi-Site gateway page view -> ${pageView.status}`,
  );
  assert.equal(
    query(`SELECT count(*) FROM analytics_page_views WHERE site_id='${site}'`),
    "1",
    "the same-origin gateway records the page view against the resolved Site",
  );
  renderer.kill("SIGTERM");
  console.log(
    `PASS: Multi-Site Developer Portal (${portalRoutes.length} routes + ${scriptUrls.size} scripts) has 0 siteId/coreBaseUrl and reports through the same-origin gateway.`,
  );

  // ---- Real remote Astro export -----------------------------------------
  const buildSite = () =>
    buildRenderer({ DOCFABRIC_SITE_ID: site, DOCFABRIC_CORE_URL: base });
  buildSite();
  for (const route of [
    "/v1/en/api",
    "/v1/en/api/airplm-users",
    "/v1/en/api/empty-api",
    "/v1/zh-CN/api",
    "/v1/zh-CN/api/empty-api",
  ]) {
    assert.ok(
      fs.existsSync(path.join(dist, route.replace(/^\//, ""), "index.html")),
      `missing export ${route}`,
    );
  }
  // The anonymous search page legitimately carries its gateway siteId; the
  // Developer Portal surfaces under test must not expose any platform identity.
  // ADR-047: a static export has no same-origin gateway, so each page carries
  // exactly one analytics island with { siteId, coreBaseUrl }. That island is
  // the whole exception: it is verified and removed narrowly, and the strict
  // zero-leak rule below applies to everything else on the page.
  let exported = "";
  for (const route of portalRoutes) {
    const html = fs.readFileSync(
      path.join(dist, route.replace(/^\//, ""), "index.html"),
      "utf8",
    );
    const islands = [...html.matchAll(analyticsIsland)];
    assert.equal(
      islands.length,
      1,
      `${route}: exactly one analytics config island`,
    );
    assert.deepEqual(
      JSON.parse(islands[0][1]),
      { siteId: site, coreBaseUrl: coreOrigin },
      `${route}: the analytics island binds only this Site and Core origin`,
    );
    exported += html.replace(analyticsIsland, "");
  }
  for (const internal of [...identities, coreOrigin]) {
    assert.ok(
      !exported.includes(internal),
      `exported pages leak internal identity ${internal}`,
    );
  }
  console.log(
    "PASS: remote Astro export contains API detail/catalog and no internal ids outside the ADR-047 analytics island.",
  );

  // ---- Browser journeys --------------------------------------------------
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
        ".json": "application/json",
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
  /** @param {any} page @param {string} name */
  const shot = async (page, name) => {
    await page.screenshot({
      path: path.join(screenshots, `P6-T006-${name}.png`),
      fullPage: name.includes("full"),
    });
  };
  /** @param {{width:number,height:number}} viewport */
  const newPage = async (viewport) => {
    const context = await activeBrowser.newContext({
      viewport,
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const page = await context.newPage();
    page.on("console", (/** @type {any} */ message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => consoleErrors.push(String(error)));
    return { context, page };
  };

  const detailRoute = apiEntry.route;
  {
    const { context, page } = await newPage({ width: 1440, height: 900 });
    await page.goto(siteUrl + detailRoute);
    await page.locator('[data-test="api-reference"]').waitFor();
    await page
      .getByRole("heading", { name: "AirPLM Users API", level: 1 })
      .waitFor();
    await page.getByText("API version 2026-01").waitFor();
    await page.getByText("OpenAPI 3.1.0").first().waitFor();
    assert.equal(await page.locator("[data-api-operation]").count(), 6);
    assert.equal(await page.locator("[data-api-schema]").count(), 4);
    await page.getByText("CreateUserRequest").first().waitFor();
    await page.getByText("users.write").first().waitFor();
    await page.locator("[data-api-lang='curl']").first().waitFor();
    await page.getByText("Python (Requests)").first().waitFor();
    // Header nav is a real API link and marks this page current.
    const nav = page.locator('.site-header a[href="/v1/en/api"]');
    await nav.waitFor();
    assert.equal(await nav.getAttribute("aria-current"), "page");

    // Filter by tag then by text; counts come from the same contract.
    await page.locator("[data-api-tag='访问权限']").click();
    await page.getByText("Showing 1 operations · 4 schemas").waitFor();
    await page.locator("[data-api-tag='']").click();
    await page.locator("[data-api-filter]").fill("createUser");
    await page.getByText("Showing 1 operations · 1 schemas").waitFor();
    await page.locator("[data-api-filter]").fill("not-a-real-endpoint");
    await page.locator("[data-api-nav-empty]").waitFor();
    await page.locator("[data-api-filter]").fill("");

    // Language tabs and copy feedback.
    const pythonTab = page.locator("[data-api-lang='python']").first();
    await pythonTab.click();
    assert.equal(await pythonTab.getAttribute("aria-selected"), "true");
    assert.equal(
      await page.locator("[data-api-code='python']").first().isVisible(),
      true,
    );
    await page.locator("[data-api-copy]").first().click();
    await page.getByText("Copied").first().waitFor();
    await page.locator("[data-api-lang='curl']").first().click();
    const curlTab = page.locator("[data-api-lang='curl']").first();
    await curlTab.focus();
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(100);
    assert.equal(
      await page
        .locator("[data-api-lang='javascript']")
        .first()
        .getAttribute("aria-selected"),
      "true",
    );

    // Response statuses are collapsible with the success one open.
    const createOp = page.locator("#op-2-post-users");
    await createOp.scrollIntoViewIfNeeded();
    assert.equal(
      await createOp
        .locator("details.api-response")
        .first()
        .getAttribute("open"),
      "",
    );
    assert.ok(
      (await createOp.locator("details.api-response").count()) >= 4,
      "all responses listed",
    );
    await shot(page, "api-detail-1440");

    // Catalog page lists the pinned API and links it.
    await page.goto(siteUrl + "/v1/en/api");
    await page.locator('[data-test="api-catalog"]').waitFor();
    await page
      .getByRole("heading", { name: "API Reference", level: 1 })
      .waitFor();
    assert.equal(await page.locator(".api-catalog-card").count(), 2);
    await page
      .getByRole("link", { name: /Open API reference/ })
      .first()
      .waitFor();
    await shot(page, "api-catalog-1440");

    // Honest empty states: no schemas, no security schemes, no servers.
    await page.goto(siteUrl + "/v1/en/api/empty-api");
    await page.locator('[data-test="api-reference"]').waitFor();
    await page.getByRole("heading", { name: "Empty API", level: 1 }).waitFor();
    await page.locator('[data-test="api-schemas-empty"]').waitFor();
    await page.locator('[data-test="api-security-empty"]').waitFor();
    await page.getByText("The contract declares no servers").first().waitFor();
    await page.getByText("Not declared (anonymous)").first().waitFor();
    assert.equal(await page.locator("[data-api-operation]").count(), 1);
    const emptyCurl = await page
      .locator("[data-api-code='curl']")
      .first()
      .textContent();
    assert.ok(emptyCurl?.includes("{BASE_URL}/ping"));
    assert.ok(!emptyCurl?.includes("Authorization"));
    await shot(page, "api-empty-1440");

    // Locale switch keeps the same API definition.
    await page.goto(siteUrl + detailRoute);
    await page
      .locator(".locale-switcher [data-locale-select]")
      .selectOption("/v1/zh-CN/api/airplm-users");
    await page.waitForURL("**/v1/zh-CN/api/airplm-users");
    await page.locator('[data-test="api-reference"]').waitFor();
    await page
      .getByRole("heading", { name: "AirPLM Users API", level: 1 })
      .waitFor();
    await context.close();
  }
  console.log(
    "PASS: desktop API detail, filters, code tabs, copy and catalog.",
  );

  // ---- Responsive + keyboard/focus states -------------------------------
  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 768, height: 1024 },
    { width: 375, height: 812 },
  ]) {
    const { context, page } = await newPage(viewport);
    await page.goto(siteUrl + detailRoute);
    await page.locator('[data-test="api-reference"]').waitFor();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    assert.ok(
      overflow <= 1,
      `${viewport.width}px has horizontal overflow ${overflow}`,
    );
    const tableScroll = await page
      .locator(".api-table-scroll")
      .first()
      .evaluate(
        /** @param {any} node */ (node) => ({
          client: node.clientWidth,
          scroll: node.scrollWidth,
        }),
      );
    assert.ok(
      tableScroll.scroll >= tableScroll.client,
      "table scroll container",
    );
    if (viewport.width <= 1024) {
      assert.equal(
        await page.locator("[data-api-sidebar]").isVisible(),
        false,
        "sidebar collapsed",
      );
      await page.locator("[data-api-nav-toggle]").click();
      assert.equal(
        await page.locator("[data-api-sidebar]").isVisible(),
        true,
        "sidebar opens",
      );
      assert.equal(
        await page
          .locator("[data-api-nav-toggle]")
          .getAttribute("aria-expanded"),
        "true",
      );
    }
    await shot(
      page,
      viewport.width === 768
        ? "api-detail-768"
        : `api-detail-${viewport.width}`,
    );
    await context.close();
  }
  console.log(
    "PASS: 1024/768/375 responsive API reference without page overflow.",
  );

  // ---- Later revision never rewrites the fixed publication --------------
  const changed = importedDocument.replace(
    'version: "2026-01"',
    'version: "2026-02"',
  );
  const revision2 = json(
    await contractFetch(base + `/api-definitions/${definitionId}/revisions`, {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({ document: changed }),
    }),
  );
  assert.equal(revision2.revision, 2);
  assert.equal(revision2.apiVersion, "2026-02");
  // No new snapshot/build/activation: the remote reader still consumes the
  // activated publication, so r2 must not appear on the page.
  buildSite();
  {
    const { context, page } = await newPage({ width: 1440, height: 900 });
    await page.goto(siteUrl + detailRoute);
    await page.locator('[data-test="api-reference"]').waitFor();
    await page.getByText("API version 2026-01").waitFor();
    assert.equal(
      await page.getByText("API version 2026-02").count(),
      0,
      "newer revision must not rewrite the fixed page",
    );
    await shot(page, "api-detail-pinned-revision");
    await context.close();
  }
  console.log("PASS: r2 import does not rewrite the activated r1 reader.");

  assert.equal(
    consoleErrors.length,
    0,
    `console errors: ${consoleErrors.join("; ")}`,
  );
  console.log(
    `PASS: P6-T006 Developer Portal API Reference; ${captures} contract-validated HTTP exchanges.`,
  );
} finally {
  await browser?.close().catch(() => {});
  await /** @type {Promise<void>} */ (
    new Promise((/** @type {() => void} */ r) =>
      frontend ? frontend.close(r) : r(),
    )
  );
  worker?.kill("SIGTERM");
  server?.kill("SIGTERM");
  renderer?.kill("SIGTERM");
  spawnSync("docker", ["rm", "-fv", container], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", storageContainer], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", meiliContainer], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
