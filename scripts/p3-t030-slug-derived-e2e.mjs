// P3-T030 platform default address derivation: focused real-stack evidence.
//
// One disposable PostgreSQL + RustFS + Meilisearch, the real Core Server and
// Outbox Worker and ONE multi-site `apps/site-renderer` process (2s resolve
// TTL). No Admin UI and no browser — those belong to the P3-T031 joint
// acceptance. The scenarios prove the P3-T030 acceptance points against real
// HTTP:
//
//   1. renaming a slug migrates the platform address in place: the managed row
//      keeps its id, the old address 404s and the new address serves within the
//      resolve TTL, and the renderer process never restarts;
//   2. setSiteDefaultRuntime rebinds the same row onto a subdomain runtime and
//      the new host serves through a real Host header while the old path 404s;
//   3. changing the runtime publicBaseUrl cascades the derived host without
//      restarting anything;
//   4. a second Organization sharing the renderer host gets 409
//      ENTRYPOINT_CONFLICT when renaming onto an occupied derived address;
//   5. lifecycle actions on the managed row return 409 ENTRYPOINT_MANAGED_DERIVED
//      through the real API.
// @ts-nocheck -- full-stack harness with ad-hoc docker shapes; the same
// convention as the other end-to-end evidence scripts.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p3-t030-"));

const pg = `docfabric-p3t030-${process.pid}`;
const s3 = `${pg}-storage`;
const meili = `${pg}-meili`;
const db = "p3t030_slug_e2e";
const manifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const meiliImage = (() => {
  const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin the Meilisearch image by digest");
  return match[1];
})();
const children = [];
const processStates = [];

const command = (bin, args, options = {}) => {
  const result = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(result.status, 0, `${bin} failed: ${result.stderr}`);
  return result.stdout.trim();
};
const docker = (args) => command("docker", args);
const query = (sql) =>
  command(
    "docker",
    [
      "exec",
      "-i",
      pg,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-At",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      db,
    ],
    { input: sql },
  );
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomHex = (bytes = 16) => crypto.randomBytes(bytes).toString("hex");

const freePort = async () => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  return port;
};

async function waitFor(label, condition, timeoutMs = 30000, intervalMs = 100) {
  const endedAt = Date.now() + timeoutMs;
  let last;
  while (Date.now() < endedAt) {
    try {
      last = await condition();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await wait(intervalMs);
  }
  throw new Error(
    `${label} did not become true within ${timeoutMs}ms: ${last}`,
  );
}

function startProcess(label, bin, args, options) {
  const child = spawn(bin, args, {
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
    ...options,
  });
  children.push(child);
  const state = { label, child, log: "" };
  processStates.push(state);
  const append = (chunk) => {
    state.log += chunk;
    if (state.log.length > 20000) state.log = state.log.slice(-20000);
  };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  child.on("exit", (code) => {
    state.log += `\n[${label} exited ${code}]`;
  });
  return state;
}

function markPass(label) {
  console.log(`PASS: ${label}`);
}

const coreBase = (port) => `http://127.0.0.1:${port}`;

async function core(token, method, route, body, extraHeaders = {}) {
  const headers = { accept: "application/json", ...extraHeaders };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method === "POST" || method === "PUT" || method === "PATCH") {
    if (!headers["idempotency-key"]) headers["idempotency-key"] = randomHex(16);
  }
  const response = await fetch(`${base}/api/v1${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  let decoded = {};
  if (raw) {
    try {
      decoded = JSON.parse(raw);
    } catch {
      decoded = { raw };
    }
  }
  return {
    status: response.status,
    body: decoded,
    raw,
    etag: response.headers.get("etag"),
  };
}
async function ok(token, method, route, body, headers = {}) {
  const result = await core(token, method, route, body, headers);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${route} -> ${result.status}: ${result.raw.slice(0, 500)}`,
  );
  return result;
}

let base = "";
let adminToken = "";
let foreignToken = "";
let rendererBase = "";
let rendererPort = 0;

const kdoc = (text) => ({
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
});

async function publishDoc(space, title, body) {
  const created = await ok(adminToken, "POST", `/spaces/${space}/documents`, {
    locale: "en",
    title,
    audience: "Public",
    body,
    membership: { collectionIds: [], primaryCollectionId: null },
  });
  const document = created.body.documentId;
  const draft = await ok(
    adminToken,
    "GET",
    `/documents/${document}/draft?locale=en`,
  );
  const saved = await ok(
    adminToken,
    "PUT",
    `/documents/${document}/draft?locale=en`,
    {
      expectedApprovedRevision: draft.body.approvedRevision,
      title,
      audience: "Public",
      applicableProductVersionIds: [],
      body,
    },
    { "if-match": draft.etag },
  );
  const frozen = await ok(
    adminToken,
    "POST",
    `/documents/${document}/revisions?locale=en`,
    {
      expectedWorkingCopyVersion: saved.body.workingCopyVersion,
      expectedApprovedRevision: saved.body.approvedRevision,
    },
  );
  const editorial = await ok(
    adminToken,
    "GET",
    `/documents/${document}/editorial?locale=en`,
  );
  await ok(
    adminToken,
    "POST",
    `/documents/${document}/editorial?locale=en`,
    {
      action: "submit",
      revision: frozen.body.revision,
      expectedApprovedRevision: editorial.body.approvedRevision,
    },
    { "if-match": editorial.etag },
  );
  const review = await ok(
    adminToken,
    "GET",
    `/documents/${document}/editorial?locale=en`,
  );
  await ok(
    adminToken,
    "POST",
    `/documents/${document}/editorial?locale=en`,
    {
      action: "approve",
      revision: frozen.body.revision,
      expectedApprovedRevision: review.body.approvedRevision,
      reason: "P3-T030 slug-derived address acceptance",
    },
    { "if-match": review.etag },
  );
  return document;
}

async function createSite(token, project, name, space = "help-space") {
  const created = await ok(token, "POST", `/projects/${project}/sites`, {
    name,
    template: "help-center",
    ownerUserId: token === adminToken ? "e2e-admin" : "e2e-foreign",
  });
  const site = created.body.siteId;
  const read = await ok(token, "GET", `/sites/${site}`);
  const draft = read.body.draft;
  draft.enabledLocales = ["en"];
  draft.missingLocalePolicy = "hide";
  await ok(token, "PUT", `/sites/${site}/draft`, draft, {
    "if-match": read.etag,
  });
  const sources = await ok(token, "GET", `/sites/${site}/sources`);
  await ok(
    token,
    "PUT",
    `/sites/${site}/sources`,
    {
      sources: [
        {
          kind: "space",
          label: "Space",
          spaceId: space,
          collectionId: null,
        },
      ],
    },
    { "if-match": sources.etag },
  );
  return site;
}

async function publish(site) {
  const snapshot = await ok(
    adminToken,
    "POST",
    `/sites/${site}/publications`,
    {},
  );
  const publicationId = snapshot.body.publicationId;
  const queued = await ok(
    adminToken,
    "POST",
    `/sites/${site}/publications/${publicationId}/builds`,
    { retryOf: null },
  );
  const buildId = queued.body.buildId;
  await waitFor(
    `build ${buildId}`,
    async () => {
      const detail = await ok(
        adminToken,
        "GET",
        `/sites/${site}/builds/${buildId}`,
      );
      if (detail.body.state === "failed") {
        throw new Error(`build failed: ${JSON.stringify(detail.body)}`);
      }
      if (detail.body.state === "succeeded") return detail.body;
      return null;
    },
    60000,
    150,
  );
  const comparison = await ok(
    adminToken,
    "GET",
    `/sites/${site}/builds/${buildId}/activation`,
  );
  await ok(adminToken, "POST", `/sites/${site}/builds/${buildId}/activation`, {
    confirmed: true,
    comparisonToken: comparison.body.comparisonToken,
  });
}

const siteFetch = async (url) => {
  const response = await fetch(url);
  return { status: response.status, text: await response.text() };
};

/** Renderer request with an explicit Host header: subdomain-mode addresses are
 * reached by Host, not DNS, on the shared renderer process. */
const hostFetch = (pathname, host) =>
  new Promise((resolve, reject) => {
    const target = new URL(`${rendererBase}${pathname}`);
    const request = http.request(
      {
        host: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        headers: { host },
      },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode, text }),
        );
      },
    );
    request.on("error", reject);
    request.end();
  });

async function pollStatus(pathname, want, label, timeoutMs = 12000) {
  const startedAt = Date.now();
  let last = null;
  await waitFor(
    label,
    async () => {
      const result = await siteFetch(`${rendererBase}${pathname}`);
      last = result;
      return result.status === want ? result : null;
    },
    timeoutMs,
    100,
  );
  const elapsedMs = Date.now() - startedAt;
  console.log(`      ${label}: settled in ${elapsedMs}ms`);
  return { result: last, elapsedMs };
}

async function pollHostStatus(pathname, host, want, label, timeoutMs = 12000) {
  const startedAt = Date.now();
  let last = null;
  const hit = await waitFor(
    label,
    async () => {
      const result = await hostFetch(pathname, host);
      last = `${result.status} ${result.text.slice(0, 160)}`;
      return result.status === want ? result : null;
    },
    timeoutMs,
    100,
  ).catch((error) => {
    throw new Error(`${error.message}; last response: ${last}`);
  });
  const elapsedMs = Date.now() - startedAt;
  console.log(`      ${label}: settled in ${elapsedMs}ms`);
  return { result: hit, elapsedMs };
}

const managedRowOf = async (site) => {
  const list = await ok(adminToken, "GET", `/sites/${site}/entrypoints`);
  return list.body.items.find((item) => item.kind === "managed_default");
};

try {
  // ---------------------------------------------------------------- containers
  docker([
    "run",
    "-d",
    "--name",
    pg,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    `POSTGRES_DB=${db}`,
    "-p",
    "127.0.0.1::5432",
    manifest.image,
  ]);
  await waitFor(
    "postgres ready",
    () =>
      spawnSync(
        "docker",
        [
          "exec",
          pg,
          "psql",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
          "-d",
          db,
          "-c",
          "SELECT 1",
        ],
        { stdio: "ignore" },
      ).status === 0,
    30000,
  );
  query(migrationSQL(loadMigrations()));
  const object = await startObjectStorage(s3);
  const meiliKey = "p3t030-e2e-" + randomHex(12);
  docker([
    "run",
    "-d",
    "--name",
    meili,
    "--publish",
    "127.0.0.1::7700",
    "--env",
    "MEILI_ENV=development",
    "--env",
    "MEILI_NO_ANALYTICS=true",
    "--env",
    `MEILI_MASTER_KEY=${meiliKey}`,
    meiliImage,
  ]);
  const meiliPort = docker(["port", meili, "7700/tcp"]).split(":").at(-1);
  const meiliBase = `http://127.0.0.1:${meiliPort}`;
  await waitFor(
    "meilisearch ready",
    async () => {
      try {
        return (await fetch(`${meiliBase}/health`)).ok;
      } catch {
        return false;
      }
    },
    30000,
    100,
  );
  const pgPort = docker(["port", pg, "5432/tcp"]).split(":").at(-1);
  rendererPort = await freePort();
  const corePort = await freePort();
  base = coreBase(corePort);
  rendererBase = `http://127.0.0.1:${rendererPort}`;
  const rendererSecret = "p3t030-e2e-secret-" + randomHex(8);
  const rendererHost = `127.0.0.1:${rendererPort}`;
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: db,
    PGSSLMODE: "disable",
    ...object.env,
    DOCFABRIC_S3_BUCKET: "docfabric-p3t030",
    DOCFABRIC_S3_PREFIX: "p3t030/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
    DOCFABRIC_RENDERER_PUBLIC_URL: rendererBase,
    DOCFABRIC_RENDERER_INTERNAL_URL: rendererBase,
    DOCFABRIC_RENDERER_ROUTING_MODE: "path",
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
    PATH: `${process.env.HOME}/sdk/go1.25.5/bin:${process.env.PATH}`,
  };

  // Two Organizations up front so both receive a bootstrap runtime bound to
  // the SAME renderer host: the cross-Organization address conflict is real.
  adminToken = "p3t030-admin-" + randomHex(24);
  foreignToken = "p3t030-foreign-" + randomHex(24);
  query(`INSERT INTO organizations(id,name) VALUES('p3org','P3T030 Org'),('p3org2','P3T030 Org 2');
 INSERT INTO users(id,display_name) VALUES('e2e-admin','E2E Administrator'),('e2e-foreign','E2E Foreign');
 INSERT INTO organization_memberships VALUES('p3org','e2e-admin','administrator'),('p3org2','e2e-foreign','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('p3proj','p3org','Slug E2E','en','p3e0'),('p3proj2','p3org2','Slug E2E 2','en','p3e1');
 INSERT INTO project_memberships VALUES('p3proj','e2e-admin','administrator'),('p3proj2','e2e-foreign','administrator');
 INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES
  ('${hash(adminToken)}','e2e-admin',clock_timestamp()+interval '1 day'),
  ('${hash(foreignToken)}','e2e-foreign',clock_timestamp()+interval '1 day');
 INSERT INTO spaces(id,project_id,name) VALUES('help-space','p3proj','Help Space'),('help-space-2','p3proj2','Help Space 2');`);

  const coreProcess = startProcess(
    "core",
    `${process.env.HOME}/sdk/go1.25.5/bin/go`,
    ["run", "./cmd/server"],
    {
      cwd: path.join(root, "backend"),
      env: { ...env, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}` },
    },
  );
  await waitFor(
    "core ready",
    async () => {
      try {
        return (await fetch(`${base}/readyz`)).ok;
      } catch {
        return false;
      }
    },
    60000,
    150,
  );
  markPass(
    "real Core Server ready (disposable PostgreSQL + RustFS + Meilisearch)",
  );

  const workerProcess = startProcess(
    "worker",
    `${process.env.HOME}/sdk/go1.25.5/bin/go`,
    ["run", "./cmd/worker"],
    { cwd: path.join(root, "backend"), env },
  );
  void workerProcess;

  command("pnpm", ["--filter", "@docfabric/kdoc-renderer", "build"], {
    cwd: root,
  });
  command("pnpm", ["--dir", "apps/site-renderer", "build"], {
    cwd: root,
    env: {
      ...process.env,
      DOCFABRIC_CORE_URL: `${base}/api/v1`,
      DOCFABRIC_RENDERER_SECRET: rendererSecret,
      DOCFABRIC_RENDERER_CACHE_DIR: path.join(temp, "renderer-cache"),
      DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
    },
  });
  const rendererProcess = startProcess(
    "renderer",
    process.execPath,
    ["dist/server/entry.mjs"],
    {
      cwd: path.join(root, "apps/site-renderer"),
      env: {
        ...env,
        HOST: "127.0.0.1",
        PORT: String(rendererPort),
        DOCFABRIC_CORE_URL: `${base}/api/v1`,
        DOCFABRIC_RENDERER_SECRET: rendererSecret,
        DOCFABRIC_RENDERER_CACHE_DIR: path.join(temp, "renderer-cache"),
        DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
      },
    },
  );
  await waitFor(
    "renderer ready",
    async () => {
      try {
        return (await fetch(`${rendererBase}/_healthz`)).ok;
      } catch {
        return false;
      }
    },
    30000,
    100,
  );
  markPass("single multi-site renderer ready with a 2s resolve TTL");

  // ------------------------------------------------------------- content + site
  await publishDoc(
    "help-space",
    "Installing DocFabric",
    kdoc("Install guide v1"),
  );
  const site = await createSite(adminToken, "p3proj", "Help Center");
  const siteRead = await ok(adminToken, "GET", `/sites/${site}`);
  assert.equal(siteRead.body.slug, "help-center");
  await publish(site);
  const envelope = (
    await ok(adminToken, "GET", `/public/sites/${site}/publication`)
  ).body;
  const route = envelope.manifest.documents[0].route;
  const before = await managedRowOf(site);
  assert.equal(before.basePath, "/s/help-center");
  assert.equal(before.state, "active");
  const first = await pollStatus(
    `/s/help-center${route}`,
    200,
    "initial address serves",
  );
  assert.ok(first.result.text.includes("Install guide v1"));

  // 1. Slug rename = in-place platform address migration. Activation changed
  // the Site row, so the strong ETag must be re-read first.
  const renameBase = await ok(adminToken, "GET", `/sites/${site}`);
  const rename = await ok(
    adminToken,
    "PATCH",
    `/sites/${site}/slug`,
    { slug: "help-docs" },
    { "if-match": renameBase.etag },
  );
  assert.equal(rename.body.slug, "help-docs");
  assert.equal(rename.body.defaultEntrypoint.entrypointId, before.entrypointId);
  assert.equal(rename.body.defaultEntrypoint.basePath, "/s/help-docs");
  const after = await managedRowOf(site);
  assert.equal(after.entrypointId, before.entrypointId);
  assert.equal(after.state, "active");
  assert.equal(after.verified, true);
  assert.equal(
    query(
      `SELECT count(*) FROM site_entrypoints WHERE site_id='${site}' AND kind='managed_default' AND state<>'released'`,
    ),
    "1",
    "the rename must not create or revoke managed rows",
  );
  const fresh = await pollStatus(
    `/s/help-docs${route}`,
    200,
    "new address serves",
  );
  assert.ok(fresh.elapsedMs <= 6000, `new address took ${fresh.elapsedMs}ms`);
  assert.ok(fresh.result.text.includes("Install guide v1"));
  const stale = await pollStatus(
    `/s/help-center${route}`,
    404,
    "old address 404s",
  );
  assert.ok(stale.elapsedMs <= 6000, `old address took ${stale.elapsedMs}ms`);
  assert.ok(
    rendererProcess.child.exitCode === null,
    "renderer restarted during the rename",
  );
  assert.ok(
    query(
      `SELECT count(*) FROM core_change_audit WHERE operation='site-slug-update'`,
    ) !== "0",
    "site-slug-update audit missing",
  );
  markPass(
    `slug rename migrated the platform address in place (same row ${before.entrypointId}, old 404 in ${stale.elapsedMs}ms, new 200 in ${fresh.elapsedMs}ms, renderer never restarted)`,
  );

  // 2. Cross-Organization shared renderer host: the freed help-center slug is
  // reusable by Org 2 immediately, while the occupied derived address 409s.
  const foreignSite = await createSite(
    foreignToken,
    "p3proj2",
    "Help Center",
    "help-space-2",
  );
  const foreignRead = await ok(foreignToken, "GET", `/sites/${foreignSite}`);
  assert.equal(
    foreignRead.body.slug,
    "help-center",
    "Org 2 must reuse the slug freed by the Org 1 rename immediately",
  );
  const conflict = await core(
    foreignToken,
    "PATCH",
    `/sites/${foreignSite}/slug`,
    { slug: "help-docs" },
    { "if-match": foreignRead.etag },
  );
  assert.equal(conflict.status, 409, conflict.raw);
  assert.equal(conflict.body.code, "ENTRYPOINT_CONFLICT");
  const otherSlug = await ok(
    foreignToken,
    "PATCH",
    `/sites/${foreignSite}/slug`,
    { slug: "help-center-2" },
    { "if-match": foreignRead.etag },
  );
  assert.equal(otherSlug.body.slug, "help-center-2");
  markPass(
    "cross-Organization shared renderer host: freed slug immediately reusable, occupied derived address 409 ENTRYPOINT_CONFLICT, other slugs still work",
  );

  // 3. setSiteDefaultRuntime rebinds the same row onto a subdomain runtime.
  const subdomainRuntime = await ok(
    adminToken,
    "POST",
    "/organizations/p3org/site-runtimes",
    {
      name: "Subdomain Renderer",
      kind: "managed_multi_site",
      // A normal domain keeps the derived host a legal URL authority
      // (`slug.127.0.0.1:port` is rejected by undici's Request parser); the
      // port still routes to the same local renderer process.
      publicBaseUrl: `http://docs.example.test:${rendererPort}`,
      routingMode: "subdomain",
    },
  );
  const siteNow = await ok(adminToken, "GET", `/sites/${site}`);
  const rebind = await ok(
    adminToken,
    "PUT",
    `/sites/${site}/default-runtime`,
    { runtimeId: subdomainRuntime.body.runtimeId },
    { "if-match": siteNow.etag },
  );
  assert.equal(
    rebind.body.defaultEntrypoint.entrypointId,
    before.entrypointId,
    "rebinding must reuse the same managed row",
  );
  const subdomainHost = `help-docs.docs.example.test:${rendererPort}`;
  assert.equal(rebind.body.defaultEntrypoint.host, subdomainHost);
  assert.equal(rebind.body.defaultEntrypoint.basePath, "");
  const subFresh = await pollHostStatus(
    route,
    subdomainHost,
    200,
    "subdomain address serves",
  );
  assert.ok(subFresh.elapsedMs <= 6000);
  assert.ok(subFresh.result.text.includes("Install guide v1"));
  const subStale = await pollStatus(
    `/s/help-docs${route}`,
    404,
    "old path 404s after rebind",
  );
  assert.ok(subStale.elapsedMs <= 6000);
  assert.ok(
    rendererProcess.child.exitCode === null,
    "renderer restarted during the rebind",
  );
  markPass(
    `setSiteDefaultRuntime rebound the same row in place (subdomain host serves in ${subFresh.elapsedMs}ms, old path 404 in ${subStale.elapsedMs}ms)`,
  );

  // 4. Runtime publicBaseUrl change cascades the derived host.
  const runtimeRead = await ok(
    adminToken,
    "GET",
    `/organizations/p3org/site-runtimes/${subdomainRuntime.body.runtimeId}`,
  );
  const cascade = await ok(
    adminToken,
    "PATCH",
    `/organizations/p3org/site-runtimes/${subdomainRuntime.body.runtimeId}`,
    { publicBaseUrl: "https://docs.example.test" },
    { "if-match": runtimeRead.etag },
  );
  assert.equal(cascade.status, 200);
  const cascadedHost = "help-docs.docs.example.test";
  const cascRead = await ok(adminToken, "GET", `/sites/${site}`);
  assert.equal(cascRead.body.defaultEntrypoint.host, cascadedHost);
  const cascFresh = await pollHostStatus(
    route,
    cascadedHost,
    200,
    "cascaded host serves",
  );
  assert.ok(cascFresh.elapsedMs <= 6000);
  assert.ok(cascFresh.result.text.includes("Install guide v1"));
  const cascStale = await pollHostStatus(
    route,
    subdomainHost,
    404,
    "previous host 404s",
  );
  assert.ok(cascStale.elapsedMs <= 6000);
  assert.ok(
    rendererProcess.child.exitCode === null,
    "renderer restarted during the cascade",
  );
  markPass(
    `runtime publicBaseUrl change cascaded the derived host (new host 200 in ${cascFresh.elapsedMs}ms, previous host 404 in ${cascStale.elapsedMs}ms)`,
  );

  // 5. Lifecycle actions on the managed row are rejected through the real API.
  const managedNow = await managedRowOf(site);
  for (const [action, body] of [
    ["revoke", { confirmed: true }],
    ["restore", {}],
    [
      "release",
      {
        confirmed: true,
        confirmTarget: `${managedNow.host}${managedNow.basePath}`,
      },
    ],
    ["verify", { mode: "manual_attest" }],
  ]) {
    const rejected = await core(
      adminToken,
      "POST",
      `/sites/${site}/entrypoints/${managedNow.entrypointId}/${action}`,
      body,
    );
    assert.equal(rejected.status, 409, `${action} -> ${rejected.raw}`);
    assert.equal(rejected.body.code, "ENTRYPOINT_MANAGED_DERIVED");
  }
  const managedStill = await managedRowOf(site);
  assert.equal(managedStill.state, "active");
  assert.equal(managedStill.entrypointId, before.entrypointId);
  markPass(
    "revoke/restore/release/verify on the managed row all return 409 ENTRYPOINT_MANAGED_DERIVED and the row stays active",
  );

  assert.ok(
    rendererProcess.child.exitCode === null,
    "renderer exited during the run",
  );
  markPass("the single renderer stayed alive across every scenario");
  console.log(
    `PASS: P3-T030 slug-derived address real-stack acceptance complete (core=${corePort}, renderer=${rendererPort})`,
  );
} finally {
  for (const child of children) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
  for (const name of [pg, s3, meili]) {
    try {
      docker(["rm", "--force", "--volumes", name]);
    } catch {
      /* already gone */
    }
  }
  for (const state of processStates) {
    if (state.log.trim()) {
      fs.writeFileSync(
        path.join(temp, `${state.label}.log`),
        state.log.slice(-20000),
      );
    }
  }
  console.log(`Disposable containers removed; logs kept in ${temp}`);
}
