// P6-T007: API search and exact-version joint acceptance over the real stack.
// Disposable PostgreSQL + RustFS + real Meilisearch (compose-pinned digest) +
// the real Core server + the real Outbox Worker. No browser and no screenshots:
// version correspondence and permission boundaries are asserted on real HTTP
// responses and on the two physically isolated engine indexes.
//
// One narrative: import r1 -> admin search revision 1 -> Site A publication /
// build / activation -> reader search revision 1 -> import r2 (admin advances,
// reader stays pinned) -> blocking import failure (no revision appended) ->
// second publication / activation -> reader revision 2 -> rollback to the
// retained first artifact -> reader revision 1 -> archive (admin lifecycle
// archived, active reader unaffected) -> non-member 404 with zero titles/counts
// -> a second Site proves cross-Site isolation -> direct engine inspection
// proves the admin and reader documents never share fields -> a Core server
// pointed at an unreachable engine returns honest 503.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";
import { loadOpenAPI, compileAPI } from "./openapi-contract.mjs";

const root = process.cwd();
const container = `docfabric-api-search-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const meiliKey = "api-search-" + crypto.randomBytes(12).toString("hex");
const meiliImage = (() => {
  const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin the Meilisearch image by digest");
  return match[1];
})();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-api-search-"));
const database = "api_search_test";
const projectId = "api-search-project";
const orgId = "api-search-org";
const adminUserId = "api-search-admin";
const outsiderUserId = "api-search-outsider";
let siteAId = "";
let siteBId = "";
const adminIndex = "docfabric_admin_v1";
const readerIndex = "docfabric_reader_v1";
const migrationsManifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const api = await loadOpenAPI();
const validator = compileAPI(api);
const fixturePayload = JSON.parse(
  fs.readFileSync(
    "packages/publication-schema/fixtures/airplm/api/airplm-users-r9-en.json",
    "utf8",
  ),
);
const importedDocument = fixturePayload.document;
const changedDocument = importedDocument
  .replace('version: "2026-01"', 'version: "2026-02"')
  .replace(
    "管理 AirPLM 用户与访问权限范围的示例契约。",
    "管理 AirPLM 用户与访问权限范围的示例契约（修订二）。",
  );
const billingDocument = `openapi: 3.1.0
info:
  title: AirPLM Billing API
  version: "2026-03"
  description: 查询账单与发票的独立站点契约。
paths:
  /invoices:
    get:
      operationId: listInvoices
      summary: List invoices
      responses:
        "200":
          description: Invoice list
`;
/** @type {import("node:child_process").ChildProcess | undefined} */
let server;
/** @type {import("node:child_process").ChildProcess | undefined} */
let worker;
/** @type {string} */
let meiliBase = "";
let captures = 0;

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
/** @param {string} statement */
const query = (statement) =>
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
    { input: statement },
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
  assert(route, `unknown API path ${method} ${url.pathname}`);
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
/** @param {() => Promise<any>} probe @param {string} label @param {number} [timeoutMs] */
async function until(probe, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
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
/** @param {string} index @param {string} filter @returns {Promise<any[]>} */
async function indexDocuments(index, filter) {
  const response = await meili(
    `/indexes/${index}/documents?filter=${encodeURIComponent(filter)}&limit=100`,
  );
  if (response.status === 404) return [];
  if (response.status === 400) {
    const body = await response.text();
    if (body.includes("invalid_document_filter")) return [];
    assert.fail(`list ${index} documents: 400 ${body}`);
  }
  assert.equal(response.status, 200, `list ${index} documents`);
  const results = (await response.json()).results;
  return results.sort((/** @type {any} */ a, /** @type {any} */ b) =>
    String(a.indexId).localeCompare(String(b.indexId)),
  );
}
/** @param {any} response @returns {any} */
const json = (response) => response.body;

try {
  docker(
    "run",
    "-d",
    "--name",
    container,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    `POSTGRES_DB=${database}`,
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
          database,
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
  meiliBase = `http://127.0.0.1:${docker("port", meiliContainer, "7700/tcp").split(":").at(-1)}`;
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
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: docker("port", container, "5432/tcp").split(":").at(-1),
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "api-search-test",
    DOCFABRIC_S3_PREFIX: "api-search-test/",
    // P7-T003/ADR-040 made the OIDC secret key mandatory for the Core server.
    DOCFABRIC_OIDC_SECRET_KEY:
      "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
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
        "API Search Admin",
        "--organization-name",
        "API Search Org",
      ],
      { cwd: path.join(root, "backend"), env },
    ),
  );
  const outsider = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        outsiderUserId,
        "--organization-id",
        orgId,
        "--display-name",
        "API Search Outsider",
        "--organization-name",
        "API Search Org",
      ],
      { cwd: path.join(root, "backend"), env },
    ),
  );
  query(
    `INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','${orgId}','API Search Demo','en','${projectId}-v1'); INSERT INTO project_memberships VALUES('${projectId}','${adminUserId}','administrator');`,
  );
  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const address = reserve.address();
  assert(address && typeof address !== "string");
  const port = address.port;
  await new Promise((r) => reserve.close(r));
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
  const outsiderAuth = {
    Authorization: `Bearer ${outsider.bearerToken}`,
    "Content-Type": "application/json",
  };
  /** @param {Record<string,string>} [extra] */
  const idempotent = (extra = {}) => ({
    ...auth,
    "Idempotency-Key": `api-search-${crypto.randomUUID()}`,
    ...extra,
  });
  /** @param {string} qs @param {Record<string,string>} [headers] */
  const adminSearch = (qs, headers = auth) =>
    contractFetch(`${base}/projects/${projectId}/search?${qs}`, { headers });
  /** @param {string} site @param {string} qs */
  const readerSearch = (site, qs) =>
    contractFetch(`${base}/public/sites/${site}/search?${qs}`, {
      headers: { accept: "application/json" },
    });
  const adminUsersQuery = "q=Users&kind=api_contract";
  /** @param {(body:any)=>boolean} predicate @param {string} [label] */
  const waitAdmin = (predicate, label = "admin search") =>
    until(async () => {
      const response = await adminSearch(adminUsersQuery);
      if (response.status !== 200 || !Array.isArray(response.body.items)) {
        return null;
      }
      return predicate(json(response)) ? response : null;
    }, label);
  /** @param {string} site @param {string} qs @param {(body:any)=>boolean} predicate @param {string} [label] */
  const waitReader = (site, qs, predicate, label = "reader search") =>
    until(async () => {
      const response = await readerSearch(site, qs);
      if (response.status !== 200 || !Array.isArray(response.body.items)) {
        return null;
      }
      return predicate(json(response)) ? response : null;
    }, label);

  // ---- Immutable revisions: r1 and r2 ------------------------------------
  const definition = json(
    await contractFetch(base + `/projects/${projectId}/api-definitions`, {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        slug: "search-users",
        name: "AirPLM Users API",
        description: "管理 AirPLM 用户与访问权限范围的示例契约。",
        applicableProductVersionIds: [],
      }),
    }),
  );
  const definitionId = definition.apiDefinitionId;
  assert(definitionId, "API definition created");
  const revision1 = json(
    await contractFetch(base + `/api-definitions/${definitionId}/revisions`, {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({ document: importedDocument }),
    }),
  );
  assert.equal(revision1.revision, 1);
  const adminR1 = json(await waitAdmin((body) => body.items.length === 1));
  const hitR1 = adminR1.items[0];
  assert.equal(hitR1.kind, "api_contract");
  assert.equal(hitR1.apiDefinitionId, definitionId);
  assert.equal(hitR1.definitionRevision, 1);
  assert.equal(hitR1.apiVersion, "2026-01");
  assert.equal(hitR1.openapiVersion, "3.1.0");
  assert.ok(["valid", "warning"].includes(hitR1.validationState));
  assert.equal(hitR1.lifecycle, "active");
  assert.equal(hitR1.title, "AirPLM Users API");
  assert.equal(hitR1.spaceId, undefined);
  assert.equal(hitR1.locale, undefined);
  assert.equal(hitR1.editorialState, undefined);
  assert.equal(hitR1.audience, undefined);
  assert.equal(adminR1.facets.kinds.api_contract, 1);
  console.log("PASS: admin search projects definition r1 only.");

  // ---- Site A: one api_definition source, snapshot/build/activation -----
  const siteAResponse = json(
    await contractFetch(base + `/projects/${projectId}/sites`, {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        name: "API Search Alpha",
        template: "developer-portal",
        ownerUserId: adminUserId,
      }),
    }),
  );
  siteAId = siteAResponse.siteId;
  assert(siteAId, "Site A created");
  const siteABase = `/sites/${siteAId}`;
  const siteARead = await contractFetch(base + siteABase, { headers: auth });
  const draftA = siteARead.body.draft;
  draftA.basePath = "/v1";
  draftA.defaultLocale = "en";
  draftA.enabledLocales = ["en", "zh-CN"];
  draftA.missingLocalePolicy = "hide";
  draftA.fallbackLocale = null;
  draftA.accessMode = "public";
  await contractFetch(base + siteABase + "/draft", {
    method: "PUT",
    headers: idempotent({ "If-Match": siteARead.headers.get("etag") ?? "" }),
    body: JSON.stringify(draftA),
  });
  const sourcesA = await contractFetch(base + siteABase + "/sources", {
    headers: auth,
  });
  await contractFetch(base + siteABase + "/sources", {
    method: "PUT",
    headers: idempotent({ "If-Match": sourcesA.headers.get("etag") ?? "" }),
    body: JSON.stringify({
      sources: [
        {
          kind: "api_definition",
          label: "Users API",
          spaceId: null,
          collectionId: null,
          categoryId: null,
          apiDefinitionId: definitionId,
        },
      ],
    }),
  });
  /** @param {string} siteBase */
  const publish = async (siteBase) => {
    const snapshot = json(
      await contractFetch(base + siteBase + "/publications", {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({}),
      }),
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
    await until(async () => {
      const detail = json(
        await contractFetch(base + siteBase + `/builds/${buildId}`, {
          headers: auth,
        }),
      );
      if (detail.state === "failed") {
        throw new Error(`build failed: ${JSON.stringify(detail)}`);
      }
      return detail.state === "succeeded";
    }, `build ${buildId}`);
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
    return { publicationId, buildId };
  };
  const first = await publish(siteABase);
  const readerR1 = json(
    await waitReader(
      siteAId,
      "q=AirPLM&kind=api_contract&locale=en",
      (body) => body.items.length === 1,
      "reader r1",
    ),
  );
  const hitReaderR1 = readerR1.items[0];
  assert.equal(hitReaderR1.kind, "api_contract");
  assert.equal(hitReaderR1.apiDefinitionId, definitionId);
  assert.equal(hitReaderR1.revision, 1);
  assert.equal(hitReaderR1.title, "AirPLM Users API");
  assert.equal(hitReaderR1.locale, "en");
  const publicA = json(
    await contractFetch(base + `/public/sites/${siteAId}/publication`, {
      headers: { accept: "application/json" },
    }),
  );
  assert.equal(publicA.publicationId, first.publicationId);
  const manifestA = publicA.manifest;
  const manifestEntry = manifestA.apis.find(
    (/** @type {any} */ entry) =>
      entry.locale.target === "en" && entry.apiDefinitionId === definitionId,
  );
  assert(manifestEntry);
  assert.equal(hitReaderR1.route, manifestEntry.route);
  assert.equal(hitReaderR1.audience, manifestEntry.audience);
  assert.equal(manifestEntry.definitionRevision, 1);
  console.log(
    `PASS: reader search pins definitionRevision 1 and manifest route ${manifestEntry.route}.`,
  );

  // ---- Site B: a different definition proves cross-Site isolation --------
  const billing = json(
    await contractFetch(base + `/projects/${projectId}/api-definitions`, {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        slug: "search-billing",
        name: "AirPLM Billing API",
        description: "查询账单与发票的独立站点契约。",
        applicableProductVersionIds: [],
      }),
    }),
  );
  const billingId = billing.apiDefinitionId;
  await contractFetch(base + `/api-definitions/${billingId}/revisions`, {
    method: "POST",
    headers: idempotent(),
    body: JSON.stringify({ document: billingDocument }),
  });
  const siteBResponse = json(
    await contractFetch(base + `/projects/${projectId}/sites`, {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({
        name: "API Search Beta",
        template: "developer-portal",
        ownerUserId: adminUserId,
      }),
    }),
  );
  siteBId = siteBResponse.siteId;
  assert(siteBId, "Site B created");
  const siteBBase = `/sites/${siteBId}`;
  const siteBRead = await contractFetch(base + siteBBase, { headers: auth });
  const draftB = siteBRead.body.draft;
  draftB.basePath = "/b";
  draftB.defaultLocale = "en";
  draftB.enabledLocales = ["en"];
  draftB.missingLocalePolicy = "hide";
  draftB.fallbackLocale = null;
  draftB.accessMode = "public";
  await contractFetch(base + siteBBase + "/draft", {
    method: "PUT",
    headers: idempotent({ "If-Match": siteBRead.headers.get("etag") ?? "" }),
    body: JSON.stringify(draftB),
  });
  const sourcesB = await contractFetch(base + siteBBase + "/sources", {
    headers: auth,
  });
  await contractFetch(base + siteBBase + "/sources", {
    method: "PUT",
    headers: idempotent({ "If-Match": sourcesB.headers.get("etag") ?? "" }),
    body: JSON.stringify({
      sources: [
        {
          kind: "api_definition",
          label: "Billing API",
          spaceId: null,
          collectionId: null,
          categoryId: null,
          apiDefinitionId: billingId,
        },
      ],
    }),
  });
  const second = await publish(siteBBase);
  const readerB = json(
    await waitReader(
      siteBId,
      "q=Billing&kind=api_contract",
      (body) => body.items.length === 1,
      "reader site B",
    ),
  );
  assert.equal(readerB.items[0].apiDefinitionId, billingId);
  const crossSite = json(
    await readerSearch(siteBId, "q=访问权限&kind=api_contract"),
  );
  assert.equal(crossSite.total, 0, "site B never sees Site A entries");
  assert.equal(crossSite.facets.kinds.api_contract, 0);
  assert.ok(
    !JSON.stringify(crossSite).includes("AirPLM Users API"),
    "no title leak across Sites",
  );
  const empty = await readerSearch(
    siteAId,
    "q=NoSuchApiTerm&kind=api_contract",
  );
  assert.equal(empty.status, 200);
  assert.equal(empty.body.total, 0);
  assert.equal(empty.body.facets.kinds.api_contract, 0);
  assert.equal(empty.body.items.length, 0);
  console.log(
    `PASS: Site B (${second.publicationId}) exposes only its own API; empty query returns 200/total 0 and Site A entries are absent.`,
  );

  // ---- Import r2: admin advances, reader stays pinned --------------------
  const revision2 = json(
    await contractFetch(base + `/api-definitions/${definitionId}/revisions`, {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({ document: changedDocument }),
    }),
  );
  assert.equal(revision2.revision, 2);
  const adminR2 = json(
    await waitAdmin(
      (body) =>
        body.items.length === 1 && body.items[0].definitionRevision === 2,
    ),
  );
  assert.equal(adminR2.items[0].apiVersion, "2026-02");
  assert.equal(adminR2.items[0].lifecycle, "active");
  const stillR1 = json(
    await readerSearch(siteAId, "q=AirPLM&kind=api_contract&locale=en"),
  );
  assert.equal(stillR1.items[0].revision, 1, "reader stays pinned to r1");
  assert.equal(
    stillR1.items[0].title,
    "AirPLM Users API",
    "reader title comes from the frozen payload",
  );
  console.log(
    "PASS: admin r2 advanced while the active reader remains pinned to r1.",
  );

  // ---- Blocking import failure appends no revision ----------------------
  const failed = await contractFetch(
    base + `/api-definitions/${definitionId}/revisions`,
    {
      method: "POST",
      headers: idempotent(),
      body: JSON.stringify({ document: "openapi: 3.1.0\ninfo: [" }),
    },
  );
  assert.equal(failed.status, 422);
  // The list endpoint is newest-first by contract; assert the authoritative
  // row count directly instead of re-paging an intentionally descending list.
  assert.equal(
    query(
      `SELECT count(*) FROM api_definition_revisions WHERE api_definition_id='${definitionId}';`,
    ),
    "2",
  );
  const adminAfterFailure = json(await adminSearch(adminUsersQuery));
  assert.equal(adminAfterFailure.items[0].definitionRevision, 2);
  assert.equal(adminAfterFailure.total, 1);
  console.log("PASS: blocking import 422 never advanced the admin entry.");

  // ---- Second publication/activation -> reader r2 -----------------------
  const third = await publish(siteABase);
  const readerR2 = json(
    await waitReader(
      siteAId,
      "q=AirPLM&kind=api_contract&locale=en",
      (body) => body.items.length === 1 && body.items[0].revision === 2,
      "reader r2",
    ),
  );
  assert.equal(readerR2.items[0].apiVersion === undefined, true);
  assert.equal(readerR2.items[0].revision, 2);
  console.log(
    `PASS: publication ${third.publicationId} activated; reader search moved to revision 2.`,
  );

  // ---- Rollback to the retained first artifact -> reader r1 -------------
  const comparison = json(
    await contractFetch(
      base + siteABase + `/builds/${first.buildId}/rollback`,
      {
        headers: auth,
      },
    ),
  );
  await contractFetch(base + siteABase + `/builds/${first.buildId}/rollback`, {
    method: "POST",
    headers: idempotent(),
    body: JSON.stringify({
      confirmed: true,
      comparisonToken: comparison.comparisonToken,
      policyConfirmed: false,
      reason: "P6-T007 rollback verification",
    }),
  });
  const rollbackReader = json(
    await waitReader(
      siteAId,
      "q=AirPLM&kind=api_contract&locale=en",
      (body) => body.items.length === 1 && body.items[0].revision === 1,
      "reader rollback",
    ),
  );
  assert.equal(rollbackReader.items[0].revision, 1);
  assert.equal(rollbackReader.items[0].route, manifestEntry.route);
  const adminDuringRollback = json(await adminSearch(adminUsersQuery));
  assert.equal(
    adminDuringRollback.items[0].definitionRevision,
    2,
    "admin always follows the latest revision",
  );
  console.log(
    "PASS: rollback to the first artifact returned the reader to r1 while admin stayed at r2.",
  );

  // ---- Definition metadata update: reader stays on the frozen payload ----
  const definitionRead = await contractFetch(
    base + `/api-definitions/${definitionId}`,
    { headers: auth },
  );
  await contractFetch(base + `/api-definitions/${definitionId}`, {
    method: "PATCH",
    headers: idempotent({
      "If-Match": definitionRead.headers.get("etag") ?? "",
    }),
    body: JSON.stringify({
      name: "AirPLM Users API（重命名）",
      description: "重命名后的定义描述。",
    }),
  });
  const renamed = json(
    await waitAdmin(
      (body) =>
        body.items.length === 1 &&
        body.items[0].title === "AirPLM Users API（重命名）",
    ),
  );
  assert.equal(renamed.items[0].title, "AirPLM Users API（重命名）");
  const frozenReader = json(
    await readerSearch(siteAId, "q=AirPLM&kind=api_contract&locale=en"),
  );
  assert.equal(
    frozenReader.items[0].title,
    "AirPLM Users API",
    "reader title comes from the frozen payload, never the live definition",
  );
  console.log(
    "PASS: definition rename reached admin only; the active reader kept its frozen title.",
  );

  // ---- Archive: lifecycle in admin, active reader untouched -------------
  await contractFetch(base + `/api-definitions/${definitionId}/archive`, {
    method: "POST",
    headers: idempotent(),
  });
  const archived = json(
    await waitAdmin(
      (body) =>
        body.items.length === 1 && body.items[0].lifecycle === "archived",
    ),
  );
  assert.equal(archived.items[0].lifecycle, "archived");
  assert.equal(archived.items[0].definitionRevision, 2);
  const afterArchive = json(
    await readerSearch(siteAId, "q=AirPLM&kind=api_contract&locale=en"),
  );
  assert.equal(afterArchive.items[0].revision, 1);
  console.log(
    "PASS: archive is visible only on the admin lifecycle; the active reader keeps serving r1.",
  );

  // ---- Permission and invalid-combination boundaries --------------------
  const outsiderResponse = await adminSearch(adminUsersQuery, outsiderAuth);
  assert.equal(outsiderResponse.status, 404);
  assert.equal(
    JSON.stringify(outsiderResponse.body).includes("AirPLM"),
    false,
    "denial body carries no title",
  );
  assert.equal(
    JSON.stringify(outsiderResponse.body).includes("total"),
    false,
    "denial body carries no counts",
  );
  const invalidSpace = await adminSearch("kind=api_contract&spaceId=space-1");
  assert.equal(invalidSpace.status, 422);
  const invalidLocale = await adminSearch("kind=api_contract&locale=zh-CN");
  assert.equal(invalidLocale.status, 422);
  const invalidState = await adminSearch(
    "kind=api_contract&editorialState=approved",
  );
  assert.equal(invalidState.status, 422);
  const invalidCategory = await readerSearch(
    siteAId,
    "q=AirPLM&kind=api_contract&category=cat-0123456789ab",
  );
  assert.equal(invalidCategory.status, 400);
  const unknownSite = await readerSearch(
    "missing-site",
    "q=AirPLM&kind=api_contract",
  );
  assert.equal(unknownSite.status, 404);
  assert.equal(
    JSON.stringify(unknownSite.body).includes("AirPLM"),
    false,
    "unknown Site never leaks a title",
  );
  console.log(
    "PASS: non-member 404 with zero leak, admin 422 invalid combinations, reader 400 malformed, unknown Site 404.",
  );

  // ---- Direct engine isolation ------------------------------------------
  const adminDocs = await indexDocuments(
    adminIndex,
    `apiDefinitionId = '${definitionId}'`,
  );
  const readerDocs = await indexDocuments(
    readerIndex,
    `siteId = '${siteAId}' AND kind = 'api_contract'`,
  );
  assert.equal(adminDocs.length, 1, "one locale-neutral admin document");
  assert.equal(
    readerDocs.length >= 1,
    true,
    "reader documents per payload locale",
  );
  const adminDoc = adminDocs[0];
  for (const key of [
    "spaceId",
    "locale",
    "localeFallback",
    "actualLocale",
    "editorialState",
    "workingCopyVersion",
    "approvedRevision",
    "reviewRevision",
    "audience",
    "route",
    "siteId",
    "publicationId",
    "contract",
    "operations",
    "schemas",
  ]) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(adminDoc, key),
      false,
      `admin API document must not carry ${key}`,
    );
  }
  for (const key of [
    "editorialState",
    "workingCopyVersion",
    "approvedRevision",
    "reviewRevision",
    "ownerUserId",
    "lifecycle",
    "validationState",
  ]) {
    for (const document of readerDocs) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(document, key),
        false,
        `reader API document must not carry ${key}`,
      );
    }
  }
  assert.equal(adminDoc.indexId.startsWith("adma-"), true);
  for (const document of readerDocs) {
    assert.equal(document.indexId.startsWith("rdra-"), true);
    assert.equal(document.revision, 1);
    // The one locale that still serves after the rollback is either pinned r1
    // or a pre-rollback stale key removed by the family replacement.
    assert.ok([1].includes(document.revision));
  }
  const adminUid = (
    await (
      await meili(`/indexes/${adminIndex}`, {
        headers: { Authorization: `Bearer ${meiliKey}` },
      })
    ).json()
  ).uid;
  const readerUid = (
    await (
      await meili(`/indexes/${readerIndex}`, {
        headers: { Authorization: `Bearer ${meiliKey}` },
      })
    ).json()
  ).uid;
  assert.equal(adminUid, adminIndex);
  assert.equal(readerUid, readerIndex);
  console.log(
    `PASS: physical isolation verified (${adminDocs.length} admin / ${readerDocs.length} reader documents, no cross fields).`,
  );

  // ---- Engine outage -> honest 503 --------------------------------------
  const deadPortReserve = http.createServer();
  deadPortReserve.listen(0, "127.0.0.1");
  await once(deadPortReserve, "listening");
  const deadAddress = deadPortReserve.address();
  assert(deadAddress && typeof deadAddress !== "string");
  const deadPort = deadAddress.port;
  await new Promise((r) => deadPortReserve.close(r));
  const outageServer = spawn(path.join(temp, "server"), [], {
    env: {
      ...env,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${deadPort}`,
      DOCFABRIC_MEILISEARCH_URL: "http://127.0.0.1:1",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  try {
    let outageReady = false;
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(`http://127.0.0.1:${deadPort}/readyz`)).ok) {
          outageReady = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert(outageReady, "outage Core server did not become ready");
    const outage = await contractFetch(
      `http://127.0.0.1:${deadPort}/api/v1/public/sites/${siteAId}/search?q=AirPLM&kind=api_contract`,
      { headers: { accept: "application/json" } },
    );
    assert.equal(outage.status, 503);
    assert.equal(outage.body.code, "SEARCH_UNAVAILABLE");
  } finally {
    outageServer.kill("SIGTERM");
  }
  console.log(
    "PASS: an unreachable engine answers an honest 503 SEARCH_UNAVAILABLE.",
  );

  console.log(
    `PASS: P6-T007 API search and exact-version joint acceptance; ${captures} contract-validated HTTP exchanges.`,
  );
} finally {
  worker?.kill("SIGTERM");
  server?.kill("SIGTERM");
  spawnSync("docker", ["rm", "-fv", container], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", storageContainer], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", meiliContainer], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
