// P3-T031 「slug 即地址」 Admin interaction and joint acceptance.
//
// One disposable PostgreSQL + RustFS + Meilisearch, the real Core Server and
// Outbox Worker, ONE multi-site `apps/site-renderer` (2s resolve TTL), the real
// production Admin build served with a same-origin /api proxy, and Chromium.
// The scenario proves the P3-T031 acceptance points end to end:
//
//   1. the slug card previews the derived address and saving migrates it in
//      place (old 404 / new 200 within the TTL, renderer never restarted);
//   2. the platform row is read-only in the Admin (copy + set-primary only),
//      while the tenant row keeps the full lifecycle;
//   3. SITE_SLUG_EXISTS and the cross-Organization ENTRYPOINT_CONFLICT expose
//      the 「换 slug 或换运行时」 exits; 412 keeps the local draft and the
//      confirmed reload restores the server version;
//   4. the runtime switch uses setSiteDefaultRuntime and migrates the platform
//      address in place, a publicBaseUrl cascade moves every derived host and a
//      conflicting cascade rolls back with 409 ENTRYPOINT_CONFLICT;
//   5. with no explicit primary, open/share uses primaryEntrypoint ??
//      defaultEntrypoint (revoking the custom primary falls back to the
//      platform address);
//   6. axe reports 0 violations at 1440px/390px with no horizontal overflow and
//      dialog focus returns to the triggering control.
// @ts-nocheck -- full-stack harness with ad-hoc docker/browser shapes; the same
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
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p3-t031-"));
const evidenceBatch = "P3-T031";
const screenshotDir = path.join(
  root,
  "docs/issues/evidence/screenshots",
  evidenceBatch,
);
fs.mkdirSync(screenshotDir, { recursive: true });
const report = { passes: [], screenshots: [] };

const pg = `docfabric-p3t031-${process.pid}`;
const s3 = `${pg}-storage`;
const meili = `${pg}-meili`;
const db = "p3t031_slug_address";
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
const servers = [];
let browser;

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
  report.passes.push(label);
  console.log(`PASS: ${label}`);
}

async function screenshot(page, name, options = {}) {
  const target = path.join(screenshotDir, `${name}.png`);
  await page.screenshot({ path: target, fullPage: true, ...options });
  report.screenshots.push(path.relative(root, target));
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
    headers: response.headers,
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
let rendererSecret = "";
let adminBase = "";
let adminPage = null;
let adminErrors = [];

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
      reason: "P3-T031 slug-derived address acceptance",
    },
    { "if-match": review.etag },
  );
  return document;
}

async function createSite(token, project, name, space) {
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

async function axeZero(page, label) {
  await page.waitForTimeout(400);
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  assert.deepEqual(
    result.violations,
    [],
    `axe violations (${label}): ${JSON.stringify(result.violations)}`,
  );
  markPass(`axe 0 violations — ${label}`);
}

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    bodyScrollWidth: document.body?.scrollWidth ?? 0,
  }));
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 1,
    `${label} has horizontal overflow: ${JSON.stringify(metrics)}`,
  );
  markPass(`no horizontal overflow — ${label}`);
}

async function newPage(context) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  return { page, errors };
}

const managedRowOf = async (site) => {
  const list = await ok(adminToken, "GET", `/sites/${site}/entrypoints`);
  return list.body.items.find((item) => item.kind === "managed_default");
};

const optionLabel = (runtime) =>
  `${runtime.name} · ${runtime.routingMode === "subdomain" ? "子域名" : "路径"}`;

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
  const meiliKey = "p3t031-e2e-" + randomHex(12);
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
  const adminPort = await freePort();
  base = coreBase(corePort);
  rendererBase = `http://127.0.0.1:${rendererPort}`;
  adminBase = `http://127.0.0.1:${adminPort}`;
  rendererSecret = "p3t031-e2e-secret-" + randomHex(8);
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: db,
    PGSSLMODE: "disable",
    ...object.env,
    DOCFABRIC_S3_BUCKET: "docfabric-p3t031",
    DOCFABRIC_S3_PREFIX: "p3t031/",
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

  // Two Organizations receive a bootstrap runtime on the SAME renderer host so
  // the cross-Organization address conflict is real.
  adminToken = "p3t031-admin-" + randomHex(24);
  foreignToken = "p3t031-foreign-" + randomHex(24);
  query(`INSERT INTO organizations(id,name) VALUES('p3org','P3T031 Org'),('p3org2','P3T031 Org 2');
 INSERT INTO users(id,display_name) VALUES('e2e-admin','E2E Administrator'),('e2e-foreign','E2E Foreign');
 INSERT INTO organization_memberships VALUES('p3org','e2e-admin','administrator'),('p3org2','e2e-foreign','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('p3proj','p3org','Slug Address E2E','en','p3e0'),('p3proj2','p3org2','Foreign E2E','en','p3e1');
 INSERT INTO project_memberships VALUES('p3proj','e2e-admin','administrator'),('p3proj2','e2e-foreign','administrator');
 INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES
  ('${hash(adminToken)}','e2e-admin',clock_timestamp()+interval '1 day'),
  ('${hash(foreignToken)}','e2e-foreign',clock_timestamp()+interval '1 day');
 INSERT INTO spaces(id,project_id,name) VALUES('help-space','p3proj','Help Space'),('foreign-space','p3proj2','Foreign Space');`);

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

  // Local Admin account through the real API; the disposable DB clears the
  // forced first password change so the browser journey starts at login.
  const adminMember = await ok(
    adminToken,
    "POST",
    "/organizations/p3org/members",
    {
      email: "slug-admin@e2e.test",
      displayName: "Slug Admin",
      initialPassword: "slug-admin-password",
      role: "administrator",
    },
  );
  query(`UPDATE users SET must_change_password=false WHERE id='${adminMember.body.userId}';
 INSERT INTO project_memberships VALUES('p3proj','${adminMember.body.userId}','administrator');`);
  markPass("local Admin account created through the real Core API");

  // -------------------------------------------------------- renderer and admin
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

  // Adapter-owned asset misses must be clean 404s: passing them to the
  // [...slug] reader catch-all renders a page without publication props and
  // answers a 500 (the dev server broadcasts that as an error overlay on every
  // open reader tab).
  const faviconMiss = await fetch(`${rendererBase}/favicon.ico`);
  assert.equal(
    faviconMiss.status,
    404,
    "a missing /favicon.ico must be a clean 404, never the reader catch-all error",
  );
  const astroAssetMiss = await fetch(`${rendererBase}/_astro/missing-asset.js`);
  assert.equal(
    astroAssetMiss.status,
    404,
    "a missing /_astro asset must be a clean 404, never the reader catch-all error",
  );
  markPass("missing /favicon.ico and /_astro assets answer a clean 404");

  command("pnpm", ["--dir", "apps/admin-web", "build"], { cwd: root });
  const adminDist = path.join(root, "apps/admin-web/dist");
  const adminServer = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname.startsWith("/api/")) {
      const upstream = http.request(
        {
          host: "127.0.0.1",
          port: corePort,
          method: request.method,
          path: request.url,
          headers: { ...request.headers },
        },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        },
      );
      upstream.on("error", () => {
        response.writeHead(502, { "cache-control": "no-store" });
        response.end();
      });
      request.pipe(upstream);
      return;
    }
    let file = path.join(adminDist, decodeURIComponent(url.pathname));
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(adminDist, "index.html");
    }
    const type =
      {
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".svg": "image/svg+xml",
        ".woff2": "font/woff2",
        ".png": "image/png",
      }[path.extname(file)] ?? "application/octet-stream";
    response.writeHead(200, {
      "content-type": type,
      "cache-control": "no-store",
    });
    fs.createReadStream(file).pipe(response);
  });
  adminServer.listen(adminPort, "127.0.0.1");
  await once(adminServer, "listening");
  servers.push(adminServer);
  markPass(
    "real production Admin Web build served with a same-origin /api proxy",
  );

  // ------------------------------------------------------------- content + sites
  await publishDoc(
    "help-space",
    "Installing DocFabric",
    kdoc("Slug address v1"),
  );
  const site = await createSite(
    adminToken,
    "p3proj",
    "Help Center",
    "help-space",
  );
  const siteRead = await ok(adminToken, "GET", `/sites/${site}`);
  assert.equal(siteRead.body.slug, "help-center");
  assert.equal(
    siteRead.body.defaultEntrypoint.host,
    `127.0.0.1:${rendererPort}`,
  );
  assert.equal(siteRead.body.defaultEntrypoint.basePath, "/s/help-center");
  await publish(site);
  const envelope = (
    await ok(adminToken, "GET", `/public/sites/${site}/publication`)
  ).body;
  const route = envelope.manifest.documents[0].route;

  const secondSite = await createSite(
    adminToken,
    "p3proj",
    "Docs Center",
    "help-space",
  );
  const secondRead = await ok(adminToken, "GET", `/sites/${secondSite}`);
  assert.equal(secondRead.body.slug, "docs-center");
  const foreignSite = await createSite(
    foreignToken,
    "p3proj2",
    "Foreign Docs",
    "foreign-space",
  );
  const foreignRead = await ok(foreignToken, "GET", `/sites/${foreignSite}`);
  assert.equal(foreignRead.body.slug, "foreign-docs");
  const managed = await managedRowOf(site);
  assert.equal(managed.state, "active");
  assert.equal(managed.verified, true);
  assert.equal(managed.url, `${rendererBase}/s/help-center`);
  const managedVersionBefore = query(
    `SELECT metadata_version FROM site_entrypoints WHERE id='${managed.entrypointId}'`,
  );
  const siteEtagBefore = (await ok(adminToken, "GET", `/sites/${site}`)).etag;
  const auditBefore = Number(
    query(
      `SELECT count(*) FROM core_change_audit WHERE operation='site-slug-update'`,
    ),
  );
  const first = await pollStatus(
    `/s/help-center${route}`,
    200,
    "initial platform address serves",
  );
  assert.ok(first.result.text.includes("Slug address v1"));
  markPass(
    "three Sites seeded; the platform address is derived from the bootstrap path runtime and serves",
  );

  const subdomainRuntime = await ok(
    adminToken,
    "POST",
    "/organizations/p3org/site-runtimes",
    {
      name: "Subdomain Renderer",
      kind: "managed_multi_site",
      publicBaseUrl: `http://docs.example.test:${rendererPort}`,
      routingMode: "subdomain",
      internalUrl: rendererBase,
    },
  );
  assert.equal(subdomainRuntime.body.routingMode, "subdomain");
  const subdomainRuntimeId = subdomainRuntime.body.runtimeId;
  markPass(
    "an organization subdomain runtime was created against the same renderer process",
  );

  // ------------------------------------------------------------------- browser
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const { page, errors } = await newPage(context);
  adminPage = page;
  adminErrors = errors;
  await adminPage.goto(adminBase, { waitUntil: "domcontentloaded" });
  await adminPage.locator("#login-identifier").waitFor();
  await adminPage.fill("#login-identifier", "slug-admin@e2e.test");
  await adminPage.fill("#login-password", "slug-admin-password");
  await adminPage.getByRole("button", { name: "登录", exact: true }).click();
  await adminPage.waitForFunction(() => !location.hash.includes("#/login"), {
    timeout: 30000,
  });
  await adminPage.waitForTimeout(500);
  assert.equal(adminErrors.length, 0, adminErrors.join("\n"));
  markPass("Admin Web local-account login through the real session cookie");

  const openEntrypoints = async () => {
    await adminPage.goto(`${adminBase}/#/project/p3proj/sites`, {
      waitUntil: "domcontentloaded",
    });
    // Site selection/tab are component state, so when the hash is already the
    // project route a reload is the only way back to a fresh list + read model.
    await adminPage.reload({ waitUntil: "domcontentloaded" });
    await adminPage
      .locator('[data-testid="site-management"]')
      .waitFor({ timeout: 30000 })
      .catch(async (error) => {
        await screenshot(adminPage, "debug-open-entrypoints-failed");
        console.error(
          "openEntrypoints debug:",
          await adminPage.evaluate(() => ({
            url: location.href,
            text: document.body?.innerText?.slice(0, 400),
          })),
        );
        throw error;
      });
    await adminPage
      .locator("tr", { hasText: "Help Center" })
      .getByRole("button", { name: "打开站点" })
      .click();
    await adminPage
      .getByRole("navigation", { name: "站点页面" })
      .getByRole("button", { name: "域名与入口" })
      .click();
    await adminPage.locator("#site-entrypoint-slug").waitFor({
      timeout: 30000,
    });
    await adminPage
      .locator('[data-testid="site-platform-address-preview"]')
      .waitFor({ timeout: 30000 });
  };

  const waitPreview = async (expected) => {
    await waitFor(
      `preview ${expected}`,
      async () => {
        const text = await adminPage
          .locator('[data-testid="site-platform-address-preview"]')
          .innerText();
        return text.trim() === expected;
      },
      10000,
      100,
    );
  };

  const liveHref = () =>
    adminPage
      .locator('[data-testid="entrypoints-live-site"] a')
      .getAttribute("href");
  const waitLiveHref = async (expected) => {
    await waitFor(
      `live href ${expected}`,
      async () => (await liveHref()) === expected,
      15000,
      100,
    );
  };

  await openEntrypoints();
  await waitPreview(`${rendererBase}/s/help-center`);
  await adminPage
    .getByText("保存 slug 即迁移平台地址，旧地址立即失效")
    .waitFor();
  await adminPage.getByText("保存后的平台地址预览").waitFor();
  await waitLiveHref(`${rendererBase}/s/help-center`);

  const platformRow = adminPage
    .locator("article")
    .filter({ hasText: "由 slug 派生" });
  await platformRow.waitFor({ timeout: 30000 });
  assert.equal(
    await platformRow.innerText().then((t) => t.includes("/s/help-center")),
    true,
  );
  assert.equal(
    await platformRow.getByRole("button", { name: /撤销…/ }).count(),
    0,
    "the platform row must not expose revoke",
  );
  assert.equal(
    await platformRow.getByRole("button", { name: /还原…/ }).count(),
    0,
    "the platform row must not expose restore",
  );
  assert.equal(
    await platformRow.getByRole("button", { name: /彻底删除…/ }).count(),
    0,
    "the platform row must not expose release",
  );
  assert.equal(
    await platformRow
      .getByRole("button", { name: /HTTP 校验|管理员确认/ })
      .count(),
    0,
    "the platform row is born verified and cannot be verified",
  );
  assert.equal(
    await platformRow.getByRole("button", { name: "复制" }).count(),
    1,
    "the platform row keeps copy",
  );
  markPass(
    "Admin shows the derived address preview and renders the platform row read-only (copy only, no lifecycle actions)",
  );

  // Live preview follows the slug input without a request.
  await adminPage.fill("#site-entrypoint-slug", "help-docs");
  await waitPreview(`${rendererBase}/s/help-docs`);
  await adminPage
    .getByText(`旧地址 ${rendererBase}/s/help-center 将在保存后立即失效。`)
    .waitFor();
  markPass(
    "slug input live-previews the migrated address and warns the old one expires",
  );

  // Save = in-place migration.
  await adminPage.getByRole("button", { name: "保存 slug" }).click();
  await adminPage.getByText(/平台地址已原地迁移/).waitFor({ timeout: 30000 });
  await adminPage
    .locator('[data-testid="site-platform-address-preview"]')
    .waitFor();
  await waitPreview(`${rendererBase}/s/help-docs`);
  const renamed = await ok(adminToken, "GET", `/sites/${site}`);
  assert.equal(renamed.body.slug, "help-docs");
  assert.equal(
    renamed.body.defaultEntrypoint.entrypointId,
    managed.entrypointId,
    "the managed row id must not change",
  );
  assert.equal(renamed.body.defaultEntrypoint.basePath, "/s/help-docs");
  assert.notEqual(renamed.etag, siteEtagBefore, "strong ETag must advance");
  const fresh = await pollStatus(
    `/s/help-docs${route}`,
    200,
    "new platform address serves",
  );
  assert.ok(fresh.elapsedMs <= 6000, `new address took ${fresh.elapsedMs}ms`);
  assert.ok(fresh.result.text.includes("Slug address v1"));
  const stale = await pollStatus(
    `/s/help-center${route}`,
    404,
    "old platform address 404s",
  );
  assert.ok(stale.elapsedMs <= 6000, `old address took ${stale.elapsedMs}ms`);
  assert.ok(
    rendererProcess.child.exitCode === null,
    "renderer restarted during the slug rename",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM site_entrypoints WHERE site_id='${site}' AND kind='managed_default' AND state<>'released'`,
    ),
    "1",
    "the rename must not create or revoke managed rows",
  );
  assert.notEqual(
    query(
      `SELECT metadata_version FROM site_entrypoints WHERE id='${managed.entrypointId}'`,
    ),
    managedVersionBefore,
    "the managed row must advance metadata_version",
  );
  const auditAfter = Number(
    query(
      `SELECT count(*) FROM core_change_audit WHERE operation='site-slug-update'`,
    ),
  );
  // The frozen core.change.v1 envelope records a row event per table: the
  // `sites` row plus the `site_entrypoints` row share one mutation id, so the
  // old/new address is reconstructable from the pair (T030 decision 11).
  assert.equal(
    auditAfter,
    auditBefore + 2,
    "missing site + entrypoint site-slug-update audit pair",
  );
  const latestMutation = query(
    `SELECT mutation_id FROM core_change_audit
 WHERE operation='site-slug-update'
 ORDER BY occurred_at DESC, event_id DESC LIMIT 1`,
  );
  assert.equal(
    query(
      `SELECT count(*) FROM core_change_audit WHERE operation='site-slug-update' AND mutation_id='${latestMutation}'`,
    ),
    "2",
    "the mutation must contain exactly the sites + site_entrypoints row events",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM core_change_audit
 WHERE operation='site-slug-update' AND mutation_id='${latestMutation}'
   AND actor_id='${adminMember.body.userId}'`,
    ),
    "2",
    "the Admin session account must be the audit actor",
  );
  for (const [label, condition] of [
    [
      "Site",
      `e.payload->'target'->>'kind'='site' AND e.payload->'target'->>'id'='${site}'`,
    ],
    [
      "managed entrypoint",
      `e.payload->'target'->>'kind'='site_entrypoint' AND e.payload->'target'->>'relatedId'='${managed.entrypointId}'`,
    ],
  ]) {
    assert.equal(
      query(
        `SELECT count(*) FROM outbox_events e
 JOIN core_change_audit a ON a.event_id=e.id
 WHERE a.operation='site-slug-update' AND a.mutation_id='${latestMutation}'
   AND ${condition}`,
      ),
      "1",
      `the mutation must record the ${label} row event`,
    );
  }
  markPass(
    `Admin save migrated the platform address in place (same row ${managed.entrypointId}, old 404 in ${stale.elapsedMs}ms, new 200 in ${fresh.elapsedMs}ms, audit site-slug-update, renderer alive)`,
  );

  // ------------------------------------------------- 409 exits inside the Admin
  await adminPage.fill("#site-entrypoint-slug", "docs-center");
  await adminPage.getByRole("button", { name: "保存 slug" }).click();
  await adminPage
    .getByText("同一组织内已有站点使用该 slug，请更换后重试。")
    .waitFor({ timeout: 30000 });
  assert.equal(
    await adminPage.locator("#site-entrypoint-slug").inputValue(),
    "docs-center",
    "a 409 SITE_SLUG_EXISTS must keep the local input",
  );
  await adminPage.getByRole("button", { name: "取消更改" }).click();
  await waitPreview(`${rendererBase}/s/help-docs`);

  await adminPage.fill("#site-entrypoint-slug", "foreign-docs");
  await adminPage.getByRole("button", { name: "保存 slug" }).click();
  await adminPage
    .getByText(
      /该地址已被其他入口占用（含跨组织共享同一渲染器 host 的同名 slug）/,
    )
    .waitFor({ timeout: 30000 });
  const conflictCopy = await adminPage
    .getByText(/该地址已被其他入口占用/)
    .innerText();
  assert.match(conflictCopy, /换一个 slug/);
  assert.match(conflictCopy, /切换到其他运行时/);
  assert.equal(
    await adminPage.locator("#site-entrypoint-slug").inputValue(),
    "foreign-docs",
    "a cross-Organization 409 must keep the local input",
  );
  await adminPage.getByRole("button", { name: "取消更改" }).click();
  await waitPreview(`${rendererBase}/s/help-docs`);
  markPass(
    "SITE_SLUG_EXISTS and the cross-Organization ENTRYPOINT_CONFLICT keep the draft and show 「换 slug 或换运行时」",
  );

  // ------------------------------------------------------ 412 keep + reload
  const staleBase = await ok(adminToken, "GET", `/sites/${site}`);
  await ok(
    adminToken,
    "PATCH",
    `/sites/${site}/slug`,
    { slug: "help-docs-v2" },
    { "if-match": staleBase.etag },
  );
  await adminPage.fill("#site-entrypoint-slug", "help-docs-v3");
  await adminPage.getByRole("button", { name: "保存 slug" }).click();
  await adminPage.getByText(/站点版本已变化/).waitFor({ timeout: 30000 });
  assert.equal(
    await adminPage.locator("#site-entrypoint-slug").inputValue(),
    "help-docs-v3",
    "a 412 must preserve the local slug input",
  );
  await adminPage.getByRole("button", { name: "查看最新版本" }).click();
  await adminPage.getByText(/服务器最新 slug：/).waitFor({ timeout: 30000 });
  await adminPage.getByText("help-docs-v2", { exact: true }).first().waitFor();
  await adminPage
    .getByRole("button", { name: "重新载入最新版本（丢弃本地输入）" })
    .click();
  await adminPage.getByRole("button", { name: "确认重载" }).click();
  await adminPage.locator("#site-entrypoint-slug").waitFor({ timeout: 30000 });
  await waitFor(
    "reloaded slug",
    async () =>
      (await adminPage.locator("#site-entrypoint-slug").inputValue()) ===
      "help-docs-v2",
    10000,
    100,
  );
  await waitFor(
    "focus returned to the slug input",
    async () =>
      (await adminPage.evaluate(() => document.activeElement?.id)) ===
      "site-entrypoint-slug",
    5000,
    100,
  ).catch(async (error) => {
    console.error(
      "focus debug:",
      await adminPage.evaluate(() => ({
        id: document.activeElement?.id,
        tag: document.activeElement?.tagName,
        text: document.activeElement?.textContent?.slice(0, 60),
      })),
    );
    throw error;
  });
  markPass(
    "412 preserves the draft, the confirmed reload installs the server slug and focus returns to the input",
  );

  // ---------------------------------------- runtime switch via setSiteDefaultRuntime
  await adminPage.locator("#entrypoint-switch-runtime").click();
  await adminPage.getByRole("option", { name: /Subdomain Renderer/ }).click();
  await adminPage.getByRole("button", { name: "切换默认运行时" }).click();
  await adminPage.getByText(/默认运行时已切换/).waitFor({ timeout: 30000 });
  const subdomainHost = `help-docs-v2.docs.example.test:${rendererPort}`;
  const rebound = await ok(adminToken, "GET", `/sites/${site}`);
  assert.equal(
    rebound.body.defaultEntrypoint.entrypointId,
    managed.entrypointId,
    "the runtime switch must reuse the managed row",
  );
  assert.equal(rebound.body.defaultEntrypoint.host, subdomainHost);
  assert.equal(rebound.body.defaultEntrypoint.basePath, "");
  const subFresh = await pollHostStatus(
    route,
    subdomainHost,
    200,
    "subdomain platform address serves",
  );
  assert.ok(subFresh.elapsedMs <= 6000);
  const subStale = await pollStatus(
    `/s/help-docs-v2${route}`,
    404,
    "previous path 404s after the runtime switch",
  );
  assert.ok(subStale.elapsedMs <= 6000);
  assert.ok(
    rendererProcess.child.exitCode === null,
    "renderer restarted during the runtime switch",
  );
  await openEntrypoints();
  await waitPreview(`http://${subdomainHost}`);
  markPass(
    `Admin runtime switch rebound the same row (subdomain serves in ${subFresh.elapsedMs}ms, old path 404 in ${subStale.elapsedMs}ms)`,
  );

  // -------------------------------------------- runtime publicBaseUrl cascade
  const runtimeRead = await ok(
    adminToken,
    "GET",
    `/organizations/p3org/site-runtimes/${subdomainRuntimeId}`,
  );
  await ok(
    adminToken,
    "PATCH",
    `/organizations/p3org/site-runtimes/${subdomainRuntimeId}`,
    { publicBaseUrl: `http://docs2.example.test:${rendererPort}` },
    { "if-match": runtimeRead.etag },
  );
  const cascadedHost = `help-docs-v2.docs2.example.test:${rendererPort}`;
  const cascRead = await ok(adminToken, "GET", `/sites/${site}`);
  assert.equal(cascRead.body.defaultEntrypoint.host, cascadedHost);
  const cascFresh = await pollHostStatus(
    route,
    cascadedHost,
    200,
    "cascaded platform host serves",
  );
  assert.ok(cascFresh.elapsedMs <= 6000);
  const cascStale = await pollHostStatus(
    route,
    subdomainHost,
    404,
    "previous subdomain host 404s after the cascade",
  );
  assert.ok(cascStale.elapsedMs <= 6000);
  assert.ok(
    rendererProcess.child.exitCode === null,
    "renderer restarted during the runtime cascade",
  );
  await openEntrypoints();
  await waitPreview(`http://${cascadedHost}`);
  markPass(
    `runtime publicBaseUrl cascade moved the derived host (new 200 in ${cascFresh.elapsedMs}ms, previous 404 in ${cascStale.elapsedMs}ms)`,
  );

  // --------------------------------------------- tenant lifecycle in the Admin
  const tenantHost = "tenant.example.test";
  await openEntrypoints();
  await adminPage
    .getByRole("button", { name: "添加自定义域名/外部地址" })
    .click();
  await adminPage.getByText("添加访问入口", { exact: true }).waitFor();
  await adminPage.fill("#entrypoint-host", tenantHost);
  await adminPage.fill("#entrypoint-base-path", "/kb");
  await adminPage.getByRole("button", { name: "创建入口" }).click();
  await adminPage.getByText(/访问入口已创建/).waitFor({ timeout: 30000 });
  const tenantRow = adminPage
    .locator("article")
    .filter({ hasText: tenantHost });
  await tenantRow.waitFor({ timeout: 30000 });
  await tenantRow.getByRole("button", { name: "管理员确认" }).click();
  await adminPage
    .getByText(/已由管理员显式确认该入口/)
    .waitFor({ timeout: 30000 });
  await tenantRow.getByRole("button", { name: "设为主入口" }).click();
  await adminPage.getByText(/已切换唯一主入口/).waitFor({ timeout: 30000 });
  await waitLiveHref(`https://${tenantHost}/kb`);
  const tenantPath = `/kb${route}`;
  await pollHostStatus(
    tenantPath,
    tenantHost,
    200,
    "the verified custom domain serves through the renderer",
  );
  markPass(
    "Admin creates, verifies and promotes a custom domain; open/share uses the explicit primary",
  );

  // Switch back to the path runtime while the custom domain stays primary.
  await openEntrypoints();
  await adminPage.locator("#entrypoint-switch-runtime").click();
  await adminPage
    .getByRole("option", { name: /Default Site Renderer/ })
    .click();
  await adminPage.getByRole("button", { name: "切换默认运行时" }).click();
  await adminPage.getByText(/默认运行时已切换/).waitFor({ timeout: 30000 });
  const backPath = await ok(adminToken, "GET", `/sites/${site}`);
  assert.equal(backPath.body.defaultEntrypoint.basePath, "/s/help-docs-v2");
  assert.equal(
    backPath.body.primaryEntrypoint.url,
    `https://${tenantHost}/kb`,
    "the explicit primary must survive the platform runtime switch",
  );
  await openEntrypoints();
  await waitLiveHref(`https://${tenantHost}/kb`);
  await adminPage
    .locator("article")
    .filter({ hasText: tenantHost })
    .getByText("主入口", { exact: true })
    .waitFor();
  markPass(
    "switching the platform runtime keeps the explicit primary and only migrates the platform address",
  );

  // Revoke the primary custom domain -> open/share falls back to the platform.
  await adminPage
    .locator("article")
    .filter({ hasText: tenantHost })
    .getByRole("button", { name: /撤销…/ })
    .click();
  await adminPage.getByText("撤销此访问入口？").waitFor({ timeout: 30000 });
  await adminPage.getByRole("button", { name: "确认撤销" }).click();
  await adminPage.getByText(/入口已撤销/).waitFor({ timeout: 30000 });
  const platformNow = await ok(adminToken, "GET", `/sites/${site}`);
  assert.equal(platformNow.body.primaryEntrypoint, null);
  assert.equal(
    platformNow.body.defaultEntrypoint.url,
    `${rendererBase}/s/help-docs-v2`,
  );
  await waitLiveHref(`${rendererBase}/s/help-docs-v2`);
  markPass(
    "revoking the explicit primary makes open/share fall back to primaryEntrypoint ?? defaultEntrypoint",
  );

  // Restore / re-verify / revoke / release the tenant row in the Admin.
  await adminPage.getByRole("button", { name: /查看已撤销历史/ }).click();
  const revokedTenant = adminPage.locator("#entrypoint-revoked-history li", {
    hasText: tenantHost,
  });
  await revokedTenant.getByRole("button", { name: "还原…" }).click();
  await adminPage.getByText(/会回到「待验证」/).waitFor({ timeout: 30000 });
  await adminPage.getByRole("button", { name: "确认还原" }).click();
  await adminPage.getByText(/入口已还原为待验证/).waitFor({ timeout: 30000 });
  const restoredTenant = adminPage
    .locator("article")
    .filter({ hasText: tenantHost });
  await restoredTenant.getByText("待验证", { exact: true }).waitFor();
  await restoredTenant.getByRole("button", { name: "管理员确认" }).click();
  await adminPage
    .getByText(/已由管理员显式确认该入口/)
    .waitFor({ timeout: 30000 });
  await restoredTenant.getByRole("button", { name: /撤销…/ }).click();
  await adminPage.getByText("撤销此访问入口？").waitFor({ timeout: 30000 });
  await adminPage.getByRole("button", { name: "确认撤销" }).click();
  await adminPage.getByText(/入口已撤销/).waitFor({ timeout: 30000 });

  const releaseTrigger = adminPage
    .locator("#entrypoint-revoked-history li", { hasText: tenantHost })
    .getByRole("button", { name: "彻底删除…" });
  await releaseTrigger.click();
  await adminPage
    .getByText("彻底删除并释放此地址？")
    .waitFor({ timeout: 30000 });
  await adminPage.keyboard.press("Escape");
  await adminPage
    .getByText("彻底删除并释放此地址？")
    .waitFor({ state: "hidden" });
  assert.equal(
    await adminPage.evaluate(() =>
      document.activeElement?.textContent?.includes("彻底删除…"),
    ),
    true,
    "cancelling the release dialog must restore focus to its trigger",
  );
  await releaseTrigger.click();
  await adminPage
    .getByText("彻底删除并释放此地址？")
    .waitFor({ timeout: 30000 });
  const releaseConfirm = adminPage.getByLabel(
    /输入 tenant\.example\.test\/kb 以确认/,
  );
  const releaseButton = adminPage.getByRole("button", {
    name: "彻底删除并释放地址",
  });
  assert.equal(await releaseButton.isDisabled(), true);
  await releaseConfirm.fill("tenant.example.test");
  assert.equal(await releaseButton.isDisabled(), true);
  await releaseConfirm.fill("tenant.example.test/kb");
  await releaseButton.click();
  await adminPage
    .getByText(/入口已彻底删除：地址已释放/)
    .waitFor({ timeout: 30000 });
  assert.equal(
    await adminPage.evaluate(() =>
      document.activeElement?.textContent?.includes("添加自定义域名/外部地址"),
    ),
    true,
    "releasing must return focus to the add-entry control",
  );
  await adminPage
    .getByRole("button", { name: /查看已释放（不可恢复）/ })
    .click();
  const releasedTenant = adminPage.locator("#entrypoint-released-history li", {
    hasText: tenantHost,
  });
  await releasedTenant.waitFor({ timeout: 30000 });
  assert.equal(
    await adminPage.locator("#entrypoint-released-history li").count(),
    1,
    "the released history area must only show tenant rows",
  );
  assert.equal(
    await adminPage
      .locator("#entrypoint-released-history")
      .innerText()
      .then((text) => text.includes("由 slug 派生")),
    false,
    "platform rows never enter the released history",
  );
  await adminPage
    .locator("article")
    .filter({ hasText: "由 slug 派生" })
    .waitFor({ timeout: 30000 });
  markPass(
    "Admin restores re-verification, then terminally releases the tenant row; platform history stays tenant-only with focus restored",
  );

  // ------------------------------------------------------ axe + responsive
  await axeZero(adminPage, "entrypoints 1440");
  await assertNoHorizontalOverflow(adminPage, "entrypoints 1440");
  await screenshot(adminPage, "P3-T031-admin-entrypoints-1440");
  await adminPage.setViewportSize({ width: 390, height: 844 });
  await axeZero(adminPage, "entrypoints 390");
  await assertNoHorizontalOverflow(adminPage, "entrypoints 390");
  await screenshot(adminPage, "P3-T031-admin-entrypoints-390");
  await adminPage.setViewportSize({ width: 1440, height: 900 });
  markPass("entrypoints tab is axe-clean and overflow-free at 1440px/390px");

  // ----------------------------------------- cascade conflict: all-or-nothing
  const secondNow = await ok(adminToken, "GET", `/sites/${secondSite}`);
  await ok(
    adminToken,
    "PUT",
    `/sites/${secondSite}/default-runtime`,
    { runtimeId: subdomainRuntimeId },
    { "if-match": secondNow.etag },
  );
  const secondBound = await ok(adminToken, "GET", `/sites/${secondSite}`);
  assert.equal(
    secondBound.body.defaultEntrypoint.host,
    `docs-center.docs2.example.test:${rendererPort}`,
  );
  const blocker = await ok(adminToken, "POST", `/sites/${site}/entrypoints`, {
    kind: "custom_domain",
    scheme: "http",
    host: `docs-center.docs3.example.test:${rendererPort}`,
    basePath: "",
    setAsPrimary: false,
  });
  await ok(
    adminToken,
    "POST",
    `/sites/${site}/entrypoints/${blocker.body.entrypointId}/verify`,
    { mode: "manual_attest" },
  );
  const runtimeBeforeConflict = await ok(
    adminToken,
    "GET",
    `/organizations/p3org/site-runtimes/${subdomainRuntimeId}`,
  );
  const cascadeConflict = await core(
    adminToken,
    "PATCH",
    `/organizations/p3org/site-runtimes/${subdomainRuntimeId}`,
    { publicBaseUrl: `http://docs3.example.test:${rendererPort}` },
    { "if-match": runtimeBeforeConflict.etag },
  );
  assert.equal(cascadeConflict.status, 409, cascadeConflict.raw);
  assert.equal(cascadeConflict.body.code, "ENTRYPOINT_CONFLICT");
  const runtimeAfterConflict = await ok(
    adminToken,
    "GET",
    `/organizations/p3org/site-runtimes/${subdomainRuntimeId}`,
  );
  assert.equal(
    runtimeAfterConflict.body.publicBaseUrl,
    `http://docs2.example.test:${rendererPort}`,
    "a failed cascade must roll back the runtime base URL",
  );
  const secondAfterConflict = await ok(
    adminToken,
    "GET",
    `/sites/${secondSite}`,
  );
  assert.equal(
    secondAfterConflict.body.defaultEntrypoint.host,
    `docs-center.docs2.example.test:${rendererPort}`,
    "a failed cascade must not partially move any platform address",
  );
  markPass(
    "a conflicting runtime cascade returns 409 ENTRYPOINT_CONFLICT and leaves every derived address untouched",
  );

  // ------------------------------------------- managed lifecycle is rejected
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
  assert.equal(managedStill.entrypointId, managed.entrypointId);
  markPass(
    "managed revoke/restore/release/verify all return 409 ENTRYPOINT_MANAGED_DERIVED and the row stays active",
  );

  assert.equal(adminErrors.length, 0, adminErrors.join("\n"));
  assert.ok(
    rendererProcess.child.exitCode === null,
    "renderer exited during the run",
  );
  markPass("the single renderer stayed alive across every scenario");
  console.log(
    `PASS: P3-T031 slug-as-address joint acceptance complete (core=${corePort}, renderer=${rendererPort}, admin=${adminPort})`,
  );
} finally {
  if (browser) {
    try {
      await browser.close();
    } catch {
      /* already closed */
    }
  }
  for (const child of children) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
  for (const server of servers) {
    try {
      server.close();
    } catch {
      /* already closed */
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
  fs.writeFileSync(
    path.join(temp, "report.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(`Disposable containers removed; logs kept in ${temp}`);
}
