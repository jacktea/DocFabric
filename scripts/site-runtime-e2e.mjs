// P3-T025 unified site runtime full-stack joint acceptance.
//
// One disposable PostgreSQL + RustFS + Meilisearch, the real Core Server and
// Outbox Worker, a single multi-site `apps/site-renderer` process, the real
// built Admin Web (served + `/api` proxied to Core) and Chromium. The script
// proves the P3-E05 acceptance matrix without any manual `site-entrypoint`
// CLI, per-Site renderer process or environment copy:
//
//   1. three Sites (two public, one restricted) on one renderer instance and
//      the Admin Web 「访问真实站点 ↗」 direct-open loop + runtime health;
//   2. public HTML/scripts carry no siteId/coreBaseUrl and reader search, page
//      views and feedback work through the same-origin `/_gateway/*`;
//   3. activation, rollback and deactivation take effect without restarting
//      or rebuilding the renderer, while artifact digests stay immutable;
//   4. restricted Sites answer a generic 401, log in with a local account on
//      the same origin, serve restricted search, and flip to a generic 403 on
//      the next request after Project role revocation (no-store + Vary);
//   5. cross-Site links follow through `/_docfabric/follow|arrive/*` with no
//      manual reverse proxy, for public and restricted sources;
//   6. slug/custom-domain revocation keeps old entrypoints unclaimable by other
//      Sites while the same Site can restore a revoked custom domain (P3-T026:
//      back to 待验证 with a fresh token, audit recorded), explicit
//      export/fixture modes still build and serve, and Admin/Reader pages have
//      zero axe violations at 1440px/390px with no horizontal overflow;
//   7. P3-E06 joins both lifecycles on this live stack: a revoked
//      managed_default is restored and serves again without restarting the
//      renderer, a restored custom domain stays 404 until re-verified, a
//      released address is terminal for the old Site (DELETE still rejected)
//      but re-registrable by another Site, and a released /s/{slug} is
//      reallocated while revoked rows keep reserving theirs.
//
// Every stage uses real HTTP against real processes; no fixture or mock fetch
// is accepted as integration evidence.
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-site-runtime-"));
const evidenceRoot = path.join(root, "docs/issues/evidence");
// P3-T026 reuses this harness; the default stays the frozen P3-T025 evidence
// directory, and later tasks point the env at their own screenshot folder so
// historical evidence is never overwritten.
const evidenceBatch = process.env.DOCFABRIC_E2E_EVIDENCE_DIR ?? "P3-T025";
const evidenceBaseline = process.env.DOCFABRIC_E2E_BASELINE ?? "P3-T025";
const screenshotDir = path.join(evidenceRoot, "screenshots", evidenceBatch);
fs.mkdirSync(screenshotDir, { recursive: true });
const report = {
  startedAt: new Date().toISOString(),
  baseline: evidenceBaseline,
  passes: [],
  unverified: [],
  screenshots: [],
};

const pg = `docfabric-site-runtime-${process.pid}`;
const s3 = `${pg}-storage`;
const meili = `${pg}-meili`;
const db = "site_runtime_e2e";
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

/** Core API call with the real admin bearer. Returns the raw result so
 * negative paths can assert their exact status without throwing. */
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
let rendererBase = "";
let rendererPort = 0;
let adminBase = "";

const kdoc = (text, extra = []) => ({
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
    ...extra,
  ],
});

async function publishDoc(space, title, body, audience = "Public") {
  const created = await ok(adminToken, "POST", `/spaces/${space}/documents`, {
    locale: "en",
    title,
    audience,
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
      audience,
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
      reason: "P3-T025 site runtime joint acceptance",
    },
    { "if-match": review.etag },
  );
  return document;
}

/** Seed one exact fresh revision with a V2 editorial body. The cross-site
 * reader evidence scripts use the same seeding technique: the V2 write switch
 * is independent from this acceptance surface, and building the candidate
 * still goes through the real snapshot/Build/activation contract. */
function seedRevision(document, body, title, audience = "Public") {
  const latest = query(
    `SELECT source_working_copy_version||E'\\x01'||title||E'\\x01'||audience||E'\\x01'||revision_no||E'\\x01'||applicable_product_version_ids::text
 FROM document_revisions WHERE document_id='${document}' AND locale='en' ORDER BY revision_no DESC LIMIT 1`,
  ).split("\x01");
  const [wc, previousTitle, previousAudience, revision, applicable] = latest;
  query(
    `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
 VALUES('${document}','en',${Number(revision) + 1},'${wc}','${(title ?? previousTitle).replaceAll("'", "''")}','${audience ?? previousAudience}','${applicable}',$json$${JSON.stringify(body)}$json$);
 UPDATE document_variants SET approved_revision=${Number(revision) + 1} WHERE document_id='${document}' AND locale='en';`,
  );
  return Number(revision) + 1;
}

async function createSite(name, space, access) {
  const created = await ok(adminToken, "POST", "/projects/p3proj/sites", {
    name,
    template: "help-center",
    ownerUserId: "e2e-admin",
  });
  const site = created.body.siteId;
  const read = await ok(adminToken, "GET", `/sites/${site}`);
  const draft = read.body.draft;
  draft.accessMode = access;
  draft.enabledLocales = ["en"];
  draft.missingLocalePolicy = "hide";
  await ok(adminToken, "PUT", `/sites/${site}/draft`, draft, {
    "if-match": read.etag,
  });
  const sources = await ok(adminToken, "GET", `/sites/${site}/sources`);
  await ok(
    adminToken,
    "PUT",
    `/sites/${site}/sources`,
    {
      sources: [
        { kind: "space", label: "Space", spaceId: space, collectionId: null },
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
  const build = await waitFor(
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
  return { publicationId, buildId, build };
}

async function rollback(site, buildId) {
  const comparison = await ok(
    adminToken,
    "GET",
    `/sites/${site}/builds/${buildId}/rollback`,
  );
  await ok(adminToken, "POST", `/sites/${site}/builds/${buildId}/rollback`, {
    comparisonToken: comparison.body.comparisonToken,
    confirmed: true,
    policyConfirmed: comparison.body.policyChanged,
    reason: "P3-T025 activation/rollback acceptance",
  });
}

const publicEnvelope = async (site, token = null) =>
  (await ok(token, "GET", `/public/sites/${site}/publication`)).body;

async function routeOf(site) {
  const envelope = await publicEnvelope(site, adminToken);
  return { route: envelope.manifest.documents[0].route, envelope };
}

const siteFetch = async (url, options = {}) => {
  const response = await fetch(url, options);
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    text,
  };
};

async function pollSite(pathname, predicate, label, timeoutMs = 12000) {
  let last = null;
  await waitFor(
    label,
    async () => {
      const result = await siteFetch(`${rendererBase}${pathname}`);
      last = result;
      return predicate(result) ? result : null;
    },
    timeoutMs,
    200,
  );
  return last;
}

/** Renderer request with an explicit Host header. A real custom-domain visitor
 * never sends the loopback authority, and fetch() always overwrites Host with
 * the connection authority, so node:http is the honest transport here. */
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
          resolve({
            status: response.statusCode,
            headers: response.headers,
            text,
          }),
        );
      },
    );
    request.on("error", reject);
    request.end();
  });

async function pollHost(pathname, host, predicate, label, timeoutMs = 12000) {
  let last = null;
  await waitFor(
    label,
    async () => {
      const result = await hostFetch(pathname, host);
      last = result;
      return predicate(result) ? result : null;
    },
    timeoutMs,
    200,
  );
  return last;
}

const cookieFrom = (setCookies, name = "docfabric_session") => {
  for (const value of setCookies ?? []) {
    const pair = value.split(";")[0].trim();
    if (pair.startsWith(`${name}=`)) return pair;
  }
  return null;
};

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
  const consoleErrors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    // Auth bootstrap legitimately logs failed 401/403 resource loads before
    // the session is established; page-level script errors stay fatal.
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  return { page, errors, consoleErrors };
}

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
  const meiliKey = "site-runtime-e2e-" + randomHex(12);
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
  const rendererSecret = "site-runtime-e2e-secret-" + randomHex(8);
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: db,
    PGSSLMODE: "disable",
    ...object.env,
    DOCFABRIC_S3_BUCKET: "docfabric-site-runtime",
    DOCFABRIC_S3_PREFIX: "site-runtime/",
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

  // -------------------------------------------------------------- seed identity
  adminToken = "site-runtime-admin-" + randomHex(24);
  query(`INSERT INTO organizations(id,name) VALUES('p3e2e','P3 E2E Organization');
 INSERT INTO users(id,display_name) VALUES('e2e-admin','E2E Administrator');
 INSERT INTO organization_memberships VALUES('p3e2e','e2e-admin','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('p3proj','p3e2e','Runtime E2E','en','p3e0');
 INSERT INTO project_memberships VALUES('p3proj','e2e-admin','administrator');
 INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES('${hash(adminToken)}','e2e-admin',clock_timestamp()+interval '1 day');
 INSERT INTO spaces(id,project_id,name) VALUES
  ('help-space','p3proj','Help Space'),('portal-space','p3proj','Portal Space'),('internal-space','p3proj','Internal Space');`);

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
  markPass("real Core Server ready (disposable PostgreSQL + RustFS)");

  const workerProcess = startProcess(
    "worker",
    `${process.env.HOME}/sdk/go1.25.5/bin/go`,
    ["run", "./cmd/worker"],
    { cwd: path.join(root, "backend"), env },
  );
  void workerProcess;

  // Local accounts through the real API; the disposable DB then clears the
  // forced first password change so the journey can focus on Site acceptance.
  const adminMember = await ok(
    adminToken,
    "POST",
    "/organizations/p3e2e/members",
    {
      email: "runtime-admin@e2e.test",
      displayName: "Runtime Admin",
      initialPassword: "runtime-admin-password",
      role: "administrator",
    },
  );
  const readerMember = await ok(
    adminToken,
    "POST",
    "/organizations/p3e2e/members",
    {
      email: "runtime-reader@e2e.test",
      displayName: "Runtime Reader",
      initialPassword: "runtime-reader-password",
      role: "viewer",
    },
  );
  const adminUserId = adminMember.body.userId;
  const readerUserId = readerMember.body.userId;
  query(`UPDATE users SET must_change_password=false WHERE id IN ('${adminUserId}','${readerUserId}');
 INSERT INTO project_memberships VALUES('p3proj','${adminUserId}','administrator'),('p3proj','${readerUserId}','viewer');`);
  markPass("local admin and reader accounts created through the real Core API");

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
        const health = await fetch(`${rendererBase}/_healthz`);
        return health.ok;
      } catch {
        return false;
      }
    },
    30000,
    100,
  );
  const healthBody = await (await fetch(`${rendererBase}/_healthz`)).json();
  assert.equal(healthBody.mode, "multi-site");
  markPass("single multi-site renderer is ready (no DOCFABRIC_SITE_ID)");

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
    "real production Admin Web build is served with a same-origin /api proxy",
  );

  // ------------------------------------------------------------- site contents
  const helpDoc = await publishDoc(
    "help-space",
    "Installing DocFabric",
    kdoc("Install guide v1"),
  );
  const portalDoc = await publishDoc(
    "portal-space",
    "API Quickstart",
    kdoc("Developer portal target page"),
  );
  const internalDoc = await publishDoc(
    "internal-space",
    "Operations Runbook",
    kdoc("Restricted runbook v1"),
    "Internal",
  );
  const helpSite = await createSite("Help Center", "help-space", "public");
  const portalSite = await createSite(
    "Developer Portal",
    "portal-space",
    "public",
  );
  const internalSite = await createSite(
    "Internal Knowledge",
    "internal-space",
    "restricted",
  );
  const helpRead = await ok(adminToken, "GET", `/sites/${helpSite}`);
  assert.equal(helpRead.body.slug, "help-center");
  assert.ok(
    helpRead.body.primaryEntrypoint,
    "managed default entrypoint missing",
  );
  for (const site of [helpSite, portalSite, internalSite]) {
    const read = await ok(adminToken, "GET", `/sites/${site}`);
    assert.equal(
      read.body.primaryEntrypoint.url,
      `${rendererBase}/s/${read.body.slug}`,
    );
    assert.equal(read.body.primaryEntrypoint.verified, true);
  }
  markPass(
    "three Sites share one renderer; each has a verified managed_default entrypoint",
  );

  const helpCycle1 = await publish(helpSite);
  const portalCycle1 = await publish(portalSite);
  const internalCycle1 = await publish(internalSite);
  for (const [site, cycle] of [
    [helpSite, helpCycle1],
    [portalSite, portalCycle1],
    [internalSite, internalCycle1],
  ]) {
    await pollSite(
      `/s/${(await ok(adminToken, "GET", `/sites/${site}`)).body.slug}`,
      (result) => result.status === (site === internalSite ? 401 : 200),
      `site ${site} serving after activation`,
    );
    assert.equal(
      query(
        `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${cycle.buildId}'`,
      ).length,
      64,
    );
  }
  markPass(
    "real Worker built and activated all three Publications; artifact digests frozen",
  );
  const helpRoute = (await routeOf(helpSite)).route;
  const portalRoute = (await routeOf(portalSite)).route;
  const internalRoute = (await routeOf(internalSite)).route;
  console.log(
    `STEP: help route=${helpRoute} portal=${portalRoute} internal=${internalRoute}`,
  );

  // P3-T026: seed a revoked custom entrypoint so the Admin 「已撤销历史」 restore
  // action and re-verification state are exercised against the real Core.
  const uiRestore = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints`,
    {
      kind: "custom_domain",
      scheme: "http",
      host: "restore.t026.test",
      basePath: "/",
      setAsPrimary: false,
    },
  );
  const uiRestoreId = uiRestore.body.entrypointId;
  await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${uiRestoreId}/verify`,
    { mode: "manual_attest" },
  );
  const uiRevoked = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${uiRestoreId}/revoke`,
    { confirmed: true },
  );
  assert.equal(uiRevoked.body.state, "revoked");
  markPass(
    "P3-T026 seeded a verified-then-revoked custom entrypoint for the Admin restore interaction",
  );

  // P3-T027: seed a revoked custom entrypoint for the terminal release flow.
  const uiRelease = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints`,
    {
      kind: "custom_domain",
      scheme: "http",
      host: "release.t027.test",
      basePath: "/kb",
      setAsPrimary: false,
    },
  );
  const uiReleaseId = uiRelease.body.entrypointId;
  await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${uiReleaseId}/verify`,
    { mode: "manual_attest" },
  );
  const uiRevokedForRelease = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${uiReleaseId}/revoke`,
    { confirmed: true },
  );
  assert.equal(uiRevokedForRelease.body.state, "revoked");
  markPass(
    "P3-T027 seeded a verified-then-revoked custom entrypoint for the Admin release interaction",
  );

  // ------------------------------------------------- admin direct-open loop (1)
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const { page: adminPage, errors: adminErrors } = await newPage(context);
  await adminPage.goto(adminBase, { waitUntil: "domcontentloaded" });
  await adminPage.locator("#login-identifier").waitFor();
  await adminPage.fill("#login-identifier", "runtime-admin@e2e.test");
  await adminPage.fill("#login-password", "runtime-admin-password");
  await adminPage.getByRole("button", { name: "登录", exact: true }).click();
  await adminPage.waitForFunction(() => !location.hash.includes("#/login"), {
    timeout: 30000,
  });
  await adminPage.waitForTimeout(500);
  assert.equal(adminErrors.length, 0, adminErrors.join("\n"));
  markPass("Admin Web local-account login through the real session cookie");

  await adminPage.goto(`${adminBase}/#/org/runtimes`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage.getByText("组织默认", { exact: true }).waitFor({
    timeout: 30000,
  });
  await adminPage.getByRole("button", { name: "测试连通性" }).click();
  await adminPage.getByText(/在线/).first().waitFor({ timeout: 30000 });
  markPass(
    "organization SiteRuntime page shows the bootstrap default and Core-side health check is healthy",
  );
  await axeZero(adminPage, "org runtimes 1440");
  await assertNoHorizontalOverflow(adminPage, "org runtimes 1440");
  await screenshot(adminPage, "P3-T025-admin-runtimes-1440");
  await adminPage.setViewportSize({ width: 390, height: 844 });
  await adminPage.reload({ waitUntil: "domcontentloaded" });
  await adminPage.getByText("组织默认", { exact: true }).waitFor({
    timeout: 30000,
  });
  await axeZero(adminPage, "org runtimes 390");
  await assertNoHorizontalOverflow(adminPage, "org runtimes 390");
  await screenshot(adminPage, "P3-T025-admin-runtimes-390");
  await adminPage.setViewportSize({ width: 1440, height: 900 });

  await adminPage.goto(`${adminBase}/#/project/p3proj/sites`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage.locator('[data-testid="site-management"]').waitFor({
    timeout: 30000,
  });
  await adminPage.waitForTimeout(700);
  const liveHelp = adminPage.locator(
    `a[data-testid="site-row-live-${helpSite}"]`,
  );
  await liveHelp.waitFor({ timeout: 30000 });
  assert.ok(
    (await liveHelp.evaluate((element) => element.tagName)) === "A",
    "the live-site control is not an anchor",
  );
  const [popup] = await Promise.all([
    context.waitForEvent("page"),
    liveHelp.click(),
  ]);
  await popup.waitForLoadState("domcontentloaded");
  assert.match(popup.url(), new RegExp(`^${rendererBase}/s/help-center`));
  assert.match(await popup.content(), /Help Center/);
  const openedDoc = await siteFetch(
    `${rendererBase}/s/help-center${helpRoute}`,
  );
  assert.equal(openedDoc.status, 200);
  assert.match(openedDoc.text, /Install guide v1/);
  await popup.close();
  markPass(
    "Admin Web 「访问真实站点 ↗」 opens the real primaryEntrypoint URL of Site #1",
  );
  await axeZero(adminPage, "admin sites 1440");
  await assertNoHorizontalOverflow(adminPage, "admin sites 1440");
  await screenshot(adminPage, "P3-T025-admin-sites-1440");
  await adminPage
    .locator(`a[data-testid="site-row-live-${portalSite}"]`)
    .waitFor({ timeout: 30000 });
  await adminPage
    .locator(`a[data-testid="site-row-live-${internalSite}"]`)
    .waitFor({ timeout: 30000 });
  markPass(
    "all three Sites expose the live-site control on the same Admin list",
  );

  for (const [siteId, slug, expected] of [
    [portalSite, "developer-portal", /Developer Portal/],
    [internalSite, "internal-knowledge", /Internal Knowledge/],
  ]) {
    const [sitePopup] = await Promise.all([
      context.waitForEvent("page"),
      adminPage.locator(`a[data-testid="site-row-live-${siteId}"]`).click(),
    ]);
    await sitePopup.waitForLoadState("domcontentloaded");
    assert.match(sitePopup.url(), new RegExp(`^${rendererBase}/s/${slug}`));
    assert.match(await sitePopup.content(), expected);
    await sitePopup.close();
  }
  markPass(
    "the Admin direct-open control resolves each Site to its own managed entrypoint",
  );

  // P3-T026: restore a revoked entrypoint from 「已撤销历史」 (custom domain must
  // return to 待验证) and re-check the entrypoints tab at both viewports.
  await adminPage.goto(`${adminBase}/#/project/p3proj/sites`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage.locator('[data-testid="site-management"]').waitFor({
    timeout: 30000,
  });
  const portalRow = adminPage.locator("tr", { hasText: "Developer Portal" });
  await portalRow.getByRole("button", { name: "打开站点" }).click();
  await adminPage
    .getByRole("navigation", { name: "站点页面" })
    .getByRole("button", { name: "域名与入口" })
    .click();
  await adminPage.getByRole("button", { name: /查看已撤销历史/ }).click();
  const restoreRow = adminPage.locator("li", { hasText: "restore.t026.test" });
  await restoreRow.getByRole("button", { name: "还原…" }).click();
  await adminPage.getByText(/会回到「待验证」/).waitFor({ timeout: 30000 });
  await adminPage.getByRole("button", { name: "确认还原" }).click();
  await adminPage.getByText(/入口已还原为待验证/).waitFor({ timeout: 30000 });
  await adminPage.getByText("待验证", { exact: true }).first().waitFor();
  assert.equal(adminErrors.length, 0, adminErrors.join("\n"));
  await axeZero(adminPage, "admin entrypoints restore 1440");
  await assertNoHorizontalOverflow(adminPage, "admin entrypoints restore 1440");
  await screenshot(adminPage, "P3-T026-admin-entrypoints-restore-1440");
  await adminPage.setViewportSize({ width: 390, height: 844 });
  await axeZero(adminPage, "admin entrypoints restore 390");
  await assertNoHorizontalOverflow(adminPage, "admin entrypoints restore 390");
  await screenshot(adminPage, "P3-T026-admin-entrypoints-restore-390");
  await adminPage.setViewportSize({ width: 1440, height: 900 });
  markPass(
    "Admin 「已撤销历史」 restores the same-Site custom entrypoint into 待验证 at 1440/390 with 0 axe violations",
  );
  const restoredUi = await ok(
    adminToken,
    "GET",
    `/sites/${portalSite}/entrypoints`,
  );
  const restoredUiEntry = restoredUi.body.items.find(
    (item) => item.entrypointId === uiRestoreId,
  );
  assert.equal(restoredUiEntry.state, "active");
  assert.equal(restoredUiEntry.verified, false);
  assert.match(restoredUiEntry.verificationToken ?? "", /^dfv_/);
  const idempotentRestore = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${uiRestoreId}/restore`,
    {},
  );
  assert.equal(idempotentRestore.body.state, "active");
  assert.equal(idempotentRestore.body.verified, false);
  const restoreAudit = query(
    `SELECT count(*) FROM core_change_audit WHERE operation='site-entrypoint-restore'`,
  );
  assert.ok(Number(restoreAudit) >= 1, "missing restore audit event");
  markPass(
    "restore keeps a fresh dfv_ token, stays unverified until re-verification and records the audit event",
  );

  // P3-T027: release a revoked entrypoint from 「已撤销历史」 with a typed target
  // and verify the read-only released history at both viewports.
  const releaseRow = adminPage.locator("li", { hasText: "release.t027.test" });
  const releaseTrigger = releaseRow.getByRole("button", { name: "彻底删除…" });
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
    "cancelling release must restore focus to the triggering control",
  );
  await releaseTrigger.click();
  await adminPage
    .getByText("彻底删除并释放此地址？")
    .waitFor({ timeout: 30000 });
  const releaseConfirm = adminPage.getByLabel(
    /输入 release\.t027\.test\/kb 以确认/,
  );
  const releaseConfirmButton = adminPage.getByRole("button", {
    name: "彻底删除并释放地址",
  });
  assert.equal(
    await releaseConfirmButton.isDisabled(),
    true,
    "release must stay disabled until the exact address is typed",
  );
  await releaseConfirm.fill("release.t027.test");
  assert.equal(
    await releaseConfirmButton.isDisabled(),
    true,
    "a partial host/basePath must not enable release",
  );
  await axeZero(adminPage, "admin entrypoints release dialog 1440");
  await screenshot(adminPage, "P3-T027-admin-entrypoints-release-dialog-1440");
  await releaseConfirm.fill("release.t027.test/kb");
  await releaseConfirmButton.click();
  await adminPage
    .getByText(/入口已彻底删除：地址已释放/)
    .waitFor({ timeout: 30000 });
  assert.equal(
    await adminPage.evaluate(() =>
      document.activeElement?.textContent?.includes("添加自定义域名/外部地址"),
    ),
    true,
    "releasing must return focus to the add-entry control after the row leaves the revoked list",
  );
  await adminPage
    .getByRole("button", { name: /查看已释放（不可恢复）/ })
    .click();
  const releasedRow = adminPage.locator("#entrypoint-released-history li", {
    hasText: "release.t027.test",
  });
  await releasedRow.waitFor({ timeout: 30000 });
  assert.match(await releasedRow.innerText(), /已释放/);
  assert.match(await releasedRow.innerText(), /该地址已释放，可被其他站点绑定/);
  assert.equal(adminErrors.length, 0, adminErrors.join("\n"));
  await axeZero(adminPage, "admin entrypoints released history 1440");
  await assertNoHorizontalOverflow(
    adminPage,
    "admin entrypoints released history 1440",
  );
  await screenshot(adminPage, "P3-T027-admin-entrypoints-released-1440");
  await adminPage.setViewportSize({ width: 390, height: 844 });
  await axeZero(adminPage, "admin entrypoints released history 390");
  await assertNoHorizontalOverflow(
    adminPage,
    "admin entrypoints released history 390",
  );
  await screenshot(adminPage, "P3-T027-admin-entrypoints-released-390");
  await adminPage.setViewportSize({ width: 1440, height: 900 });
  markPass(
    "Admin 「彻底删除」 requires the typed host + basePath and shows the read-only released history at 1440/390 with 0 axe violations",
  );

  const releasedList = await ok(
    adminToken,
    "GET",
    `/sites/${portalSite}/entrypoints`,
  );
  const releasedEntry = releasedList.body.items.find(
    (item) => item.entrypointId === uiReleaseId,
  );
  assert.equal(releasedEntry.state, "released");
  assert.ok(releasedEntry.releasedAt, "missing releasedAt on a released row");
  assert.equal(releasedEntry.revokedAt, null);
  assert.equal(releasedEntry.verified, false);
  assert.equal(releasedEntry.verificationToken, null);
  assert.equal(releasedEntry.isPrimary, false);
  const releasedTerminal = await core(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${uiReleaseId}/restore`,
    {},
  );
  assert.equal(releasedTerminal.status, 409);
  assert.equal(releasedTerminal.body.code, "ENTRYPOINT_RELEASED");
  const reclaimed = await ok(
    adminToken,
    "POST",
    `/sites/${helpSite}/entrypoints`,
    {
      kind: "custom_domain",
      scheme: "http",
      host: "release.t027.test",
      basePath: "/kb",
      setAsPrimary: false,
    },
  );
  assert.equal(reclaimed.body.verified, false);
  const reclaimedVerified = await ok(
    adminToken,
    "POST",
    `/sites/${helpSite}/entrypoints/${reclaimed.body.entrypointId}/verify`,
    { mode: "manual_attest" },
  );
  assert.equal(reclaimedVerified.body.verified, true);
  const releaseAudit = query(
    `SELECT count(*) FROM core_change_audit WHERE operation='site-entrypoint-release'`,
  );
  assert.ok(Number(releaseAudit) >= 1, "missing release audit event");
  markPass(
    "a released address is terminal for the original Site, re-registrable by another Site after verification, and audited",
  );

  // ------------------------------------- public HTML zero identity + gateway (2)
  for (const [site, slug, expected] of [
    [helpSite, "help-center", /Install guide v1/],
    [portalSite, "developer-portal", /Developer portal target page/],
  ]) {
    const published = await ok(
      null,
      "GET",
      `/public/sites/${site}/publication`,
    );
    const siteId = published.body.siteId;
    const coreOrigin = base;
    const queue = [`${rendererBase}/s/${slug}`];
    const seen = new Set();
    const pages = [];
    while (queue.length && pages.length < 40) {
      const url = queue.shift();
      if (seen.has(url)) continue;
      seen.add(url);
      const result = await siteFetch(url);
      if (result.status !== 200) continue;
      pages.push({ url, text: result.text });
      for (const match of result.text.matchAll(/href="([^"]+)"/gi)) {
        const href = match[1];
        if (
          href.startsWith("#") ||
          href.startsWith("mailto:") ||
          href.startsWith("javascript:")
        )
          continue;
        const resolved = new URL(href, url);
        if (resolved.origin !== rendererBase) continue;
        if (!resolved.pathname.startsWith(`/s/${slug}`)) continue;
        if (resolved.pathname.startsWith(`/s/${slug}/_pub/`)) continue;
        if (/\.[A-Za-z0-9]+$/.test(resolved.pathname)) continue;
        queue.push(resolved.toString());
      }
    }
    assert.ok(
      pages.length >= 3,
      `${slug} crawl found only ${pages.length} pages`,
    );
    const javascript = [];
    for (const page of pages) {
      assert.ok(
        !/siteId/i.test(page.text),
        `${slug} ${page.url} leaks the siteId token`,
      );
      assert.ok(
        !/coreBaseUrl/i.test(page.text),
        `${slug} ${page.url} leaks the coreBaseUrl token`,
      );
      assert.ok(
        !page.text.includes(siteId),
        `${slug} ${page.url} leaks the real Site id`,
      );
      assert.ok(
        !page.text.includes(coreOrigin),
        `${slug} ${page.url} leaks the Core origin`,
      );
      for (const match of page.text.matchAll(/<script[^>]+src="([^"]+)"/gi)) {
        const source = new URL(match[1], page.url).toString();
        if (new URL(source).origin !== rendererBase) continue;
        if (javascript.some((item) => item.url === source)) continue;
        const result = await siteFetch(source);
        javascript.push({ url: source, text: result.text });
      }
    }
    for (const asset of javascript) {
      assert.ok(
        !asset.text.includes(siteId),
        `${slug} script ${asset.url} leaks the real Site id`,
      );
      assert.ok(
        !asset.text.includes(coreOrigin),
        `${slug} script ${asset.url} leaks the Core origin`,
      );
    }
    assert.ok(
      pages.some((page) => expected.test(page.text)),
      `${slug} crawl never served the activated document text`,
    );
    markPass(
      `public ${slug}: ${pages.length} HTML pages and ${javascript.length} scripts carry no siteId/coreBaseUrl`,
    );
  }

  const search = await siteFetch(
    `${rendererBase}/s/help-center/_gateway/search?q=install`,
  );
  assert.equal(search.status, 200);
  const searchBody = JSON.parse(search.text);
  assert.ok(
    searchBody.items.some((item) =>
      item.title.includes("Installing DocFabric"),
    ),
    `search misses the activated document: ${search.text.slice(0, 300)}`,
  );
  assert.match(search.headers.get("cache-control") ?? "", /no-store/);
  markPass("same-origin /_gateway/search answers from the active Publication");

  const visitor = "p3t025" + randomHex(16);
  const pageView = await fetch(
    `${rendererBase}/s/help-center/_gateway/analytics/page-views`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ route: helpRoute, anonymousSessionId: visitor }),
    },
  );
  assert.equal(pageView.status, 204);
  const tallyRead = await siteFetch(
    `${rendererBase}/s/help-center/_gateway/analytics/feedback?route=${encodeURIComponent(helpRoute)}`,
  );
  assert.equal(tallyRead.status, 200);
  const vote = await fetch(
    `${rendererBase}/s/help-center/_gateway/analytics/feedback`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        route: helpRoute,
        vote: "helpful",
        anonymousSessionId: visitor,
      }),
    },
  );
  assert.equal(vote.status, 200);
  const votedTally = await vote.json();
  assert.ok(votedTally.totalVotes >= 1, JSON.stringify(votedTally));
  assert.equal(
    query(
      `SELECT count(*) FROM analytics_page_views WHERE site_id='${helpSite}'`,
    ),
    "1",
  );
  markPass(
    "same-origin /_gateway/analytics page-view and feedback vote reached Core",
  );
  for (const slug of ["help-center", "developer-portal"]) {
    const home = await siteFetch(`${rendererBase}/s/${slug}`);
    assert.match(home.headers.get("etag") ?? "", /^"/);
    const revalidated = await fetch(`${rendererBase}/s/${slug}`, {
      headers: { "if-none-match": home.headers.get("etag") },
    });
    assert.equal(revalidated.status, 304);
  }
  markPass(
    "public HTML carries a strong ETag and revalidates with 304 for both Sites",
  );

  // ---------------------------- activation / rollback / immutable artifacts (3)
  const helpFirstDigest = query(
    `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${helpCycle1.buildId}'`,
  );
  const helpPublicDoc = helpDoc;
  seedRevision(
    helpPublicDoc,
    {
      schema: "kdoc",
      version: 2,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "v2-line",
          content: [{ type: "text", text: "Install guide v2 runtime" }],
        },
        {
          type: "paragraph",
          id: "v2-link",
          content: [
            { type: "text", text: "Open " },
            {
              type: "text",
              text: "the Developer Portal quickstart",
              marks: [
                {
                  type: "crossSiteDocumentLink",
                  attrs: {
                    occurrenceId: "occ-t025-public",
                    siteId: portalSite,
                    documentId: portalDoc,
                  },
                },
              ],
            },
          ],
        },
      ],
    },
    "Installing DocFabric",
  );
  const helpCycle2 = await publish(helpSite);
  const helpSecondDigest = query(
    `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${helpCycle2.buildId}'`,
  );
  assert.notEqual(helpFirstDigest, helpSecondDigest);
  await pollSite(
    `/s/help-center${helpRoute}`,
    (result) => /Install guide v2 runtime/.test(result.text),
    "activation of the new build takes effect without restart",
  );
  const rendererPid = rendererProcess.child.pid;
  assert.ok(rendererPid, "renderer process lost");
  markPass(
    "activation switched the live Site to the new build with no renderer restart or rebuild",
  );

  await rollback(helpSite, helpCycle1.buildId);
  await pollSite(
    `/s/help-center${helpRoute}`,
    (result) => /Install guide v1/.test(result.text),
    "rollback takes effect without restart",
  );
  assert.equal(
    query(
      `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${helpCycle1.buildId}'`,
    ),
    helpFirstDigest,
  );
  assert.equal(
    query(
      `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${helpCycle2.buildId}'`,
    ),
    helpSecondDigest,
  );
  markPass(
    "rollback restored the historical build and both artifact digests are unchanged",
  );

  await ok(
    adminToken,
    "POST",
    `/sites/${helpSite}/builds/${helpCycle2.buildId}/activation`,
    {
      confirmed: true,
      comparisonToken: (
        await ok(
          adminToken,
          "GET",
          `/sites/${helpSite}/builds/${helpCycle2.buildId}/activation`,
        )
      ).body.comparisonToken,
    },
  );
  await pollSite(
    `/s/help-center${helpRoute}`,
    (result) => /Install guide v2 runtime/.test(result.text),
    "forward reactivation of the second build",
  );
  markPass(
    "forward re-activation of the historical build keeps serving exact content",
  );

  // ------------------------------------------- cross-site follow/arrive (5)
  const helpCandidates = query(
    `SELECT reader::text FROM publication_cross_site_candidates WHERE publication_id='${helpCycle2.publicationId}'`,
  );
  const publicLinks = JSON.parse(
    helpCandidates.startsWith("\\x")
      ? Buffer.from(helpCandidates.slice(2), "hex").toString("utf8")
      : helpCandidates,
  ).links;
  assert.equal(publicLinks.length, 1);
  const publicHandle = publicLinks[0].handle;
  const follow = await fetch(
    `${rendererBase}/s/help-center/_docfabric/follow/${publicHandle}`,
    { redirect: "manual" },
  );
  assert.equal(follow.status, 303);
  assert.match(follow.headers.get("cache-control") ?? "", /no-store/);
  assert.match(follow.headers.get("referrer-policy") ?? "", /no-referrer/);
  const arrivalUrl = follow.headers.get("location");
  assert.match(
    arrivalUrl,
    new RegExp(
      `^${rendererBase}/s/developer-portal/_docfabric/arrive/[a-f0-9]{64}$`,
    ),
  );
  assert.ok(!arrivalUrl.includes(publicHandle));
  const arrival = await fetch(arrivalUrl, { redirect: "manual" });
  const arrivalText = await arrival.text();
  assert.equal(arrival.status, 200);
  assert.match(arrivalText, /Developer portal target page/);
  const replay = await fetch(arrivalUrl, { redirect: "manual" });
  assert.equal(replay.status, 404);
  markPass(
    "public cross-site link followed through the managed renderer gateway; ticket is single-use",
  );

  const publicLinkPage = await newPage(context);
  await publicLinkPage.page.goto(`${rendererBase}/s/help-center${helpRoute}`, {
    waitUntil: "domcontentloaded",
  });
  const crossLink = publicLinkPage.page.locator("a.kdoc-cross-site").first();
  await crossLink.waitFor({ timeout: 15000 });
  await crossLink.click();
  await publicLinkPage.page.waitForURL(/\/s\/developer-portal/, {
    timeout: 20000,
  });
  assert.match(
    await publicLinkPage.page.content(),
    /Developer portal target page/,
  );
  assert.deepEqual(publicLinkPage.errors, []);
  await screenshot(publicLinkPage.page, "P3-T025-cross-site-public-1440");
  markPass(
    "Chromium followed the public cross-site handoff without a manual proxy",
  );

  // --------------------------------- restricted login, search, revoke 403 (4)
  const restrictedUrl = `${rendererBase}/s/internal-knowledge${internalRoute}`;
  const anonymous = await siteFetch(restrictedUrl);
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.text, /需要登录/);
  for (const forbidden of [
    "Internal Knowledge",
    "Operations Runbook",
    "Restricted runbook v1",
  ]) {
    assert.ok(
      !anonymous.text.includes(forbidden),
      `401 page leaks ${forbidden}`,
    );
  }
  assert.match(anonymous.headers.get("cache-control") ?? "", /no-store/);
  assert.match(anonymous.headers.get("vary") ?? "", /Cookie/i);
  assert.match(anonymous.headers.get("vary") ?? "", /Authorization/i);
  markPass(
    "restricted 401 is generic: no site name, route list, title or count",
  );

  // The admin console session is host-wide (cookies ignore ports, and this
  // harness puts Admin/Core/Renderer on 127.0.0.1). A separate cookie-free
  // context is the honest anonymous reader.
  const readerContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const loginPage = await newPage(readerContext);
  await loginPage.page.goto(restrictedUrl, { waitUntil: "domcontentloaded" });
  await loginPage.page.locator('input[name="identifier"]').waitFor({
    timeout: 15000,
  });
  await loginPage.page.fill(
    'input[name="identifier"]',
    "runtime-reader@e2e.test",
  );
  await loginPage.page.fill(
    'input[name="password"]',
    "runtime-reader-password",
  );
  await loginPage.page
    .getByRole("button", { name: "使用本地账号登录" })
    .click();
  await loginPage.page.waitForURL(
    new RegExp(`^${rendererBase}/s/internal-knowledge`),
    {
      timeout: 30000,
    },
  );
  await loginPage.page.waitForLoadState("domcontentloaded");
  assert.match(await loginPage.page.content(), /Restricted runbook v1/);
  assert.deepEqual(loginPage.errors, []);
  const cookies = await readerContext.cookies();
  const session = cookies.find((cookie) => cookie.name === "docfabric_session");
  assert.ok(session, "docfabric_session cookie missing");
  assert.equal(session.path, "/s/internal-knowledge");
  markPass(
    "restricted Site local-account login stays on the Site origin and restores the original page",
  );
  await screenshot(loginPage.page, "P3-T025-restricted-content-1440");
  await axeZero(loginPage.page, "restricted reader 1440");
  await assertNoHorizontalOverflow(loginPage.page, "restricted reader 1440");
  await loginPage.page.setViewportSize({ width: 390, height: 844 });
  await loginPage.page.reload({ waitUntil: "domcontentloaded" });
  await axeZero(loginPage.page, "restricted reader 390");
  await assertNoHorizontalOverflow(loginPage.page, "restricted reader 390");
  await screenshot(loginPage.page, "P3-T025-restricted-content-390");
  await loginPage.page.setViewportSize({ width: 1440, height: 900 });

  const restrictedCookie = cookieFrom([`${session.name}=${session.value}`]);
  const restrictedSearchUnauth = await siteFetch(
    `${rendererBase}/s/internal-knowledge/_gateway/search?q=runbook`,
  );
  assert.equal(restrictedSearchUnauth.status, 401);
  const restrictedSearch = await siteFetch(
    `${rendererBase}/s/internal-knowledge/_gateway/search?q=runbook`,
    { headers: { cookie: restrictedCookie } },
  );
  assert.equal(restrictedSearch.status, 200);
  assert.ok(
    JSON.parse(restrictedSearch.text).items.some((item) =>
      item.title.includes("Operations Runbook"),
    ),
  );
  markPass(
    "restricted same-origin search requires the Site session and returns its hits",
  );

  // Seed a restricted -> public cross-site revision and activate it.
  seedRevision(
    internalDoc,
    {
      schema: "kdoc",
      version: 2,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "internal-v2",
          content: [{ type: "text", text: "Restricted runbook v2" }],
        },
        {
          type: "paragraph",
          id: "internal-link",
          content: [
            { type: "text", text: "Open " },
            {
              type: "text",
              text: "the public Developer Portal quickstart",
              marks: [
                {
                  type: "crossSiteDocumentLink",
                  attrs: {
                    occurrenceId: "occ-t025-internal",
                    siteId: portalSite,
                    documentId: portalDoc,
                  },
                },
              ],
            },
          ],
        },
      ],
    },
    "Operations Runbook",
    "Internal",
  );
  const internalCycle2 = await publish(internalSite);
  const internalCandidates = query(
    `SELECT reader::text FROM publication_cross_site_candidates WHERE publication_id='${internalCycle2.publicationId}'`,
  );
  const internalLinks = JSON.parse(
    internalCandidates.startsWith("\\x")
      ? Buffer.from(internalCandidates.slice(2), "hex").toString("utf8")
      : internalCandidates,
  ).links;
  const internalHandle = internalLinks[0].handle;
  const internalFollowUnauth = await fetch(
    `${rendererBase}/s/internal-knowledge/_docfabric/follow/${internalHandle}`,
    { redirect: "manual" },
  );
  assert.equal(internalFollowUnauth.status, 401);
  const internalFollow = await fetch(
    `${rendererBase}/s/internal-knowledge/_docfabric/follow/${internalHandle}`,
    { redirect: "manual", headers: { cookie: restrictedCookie } },
  );
  assert.equal(internalFollow.status, 303);
  const internalArrival = internalFollow.headers.get("location");
  assert.match(
    internalArrival,
    new RegExp(
      `^${rendererBase}/s/developer-portal/_docfabric/arrive/[a-f0-9]{64}$`,
    ),
  );
  const publicArrival = await siteFetch(internalArrival);
  assert.equal(publicArrival.status, 200);
  assert.match(publicArrival.text, /Developer portal target page/);
  markPass(
    "restricted source -> public target follows only with the source session; the public arrival needs none",
  );

  // Revoke the reader's direct Project role through the real permission API.
  const permissions = await ok(
    adminToken,
    "GET",
    "/projects/p3proj/permissions",
  );
  const revoked = await ok(
    adminToken,
    "PUT",
    "/projects/p3proj/permissions",
    { userId: readerUserId, role: null },
    { "if-match": permissions.etag },
  );
  void revoked;
  assert.equal(
    query(
      `SELECT count(*) FROM project_memberships WHERE project_id='p3proj' AND user_id='${readerUserId}'`,
    ),
    "0",
  );
  const afterRevoke = await siteFetch(restrictedUrl, {
    headers: { cookie: restrictedCookie },
  });
  assert.equal(afterRevoke.status, 403);
  for (const forbidden of [
    "Internal Knowledge",
    "Operations Runbook",
    "Restricted runbook v1",
  ]) {
    assert.ok(
      !afterRevoke.text.includes(forbidden),
      `403 page leaks ${forbidden}`,
    );
  }
  const searchAfterRevoke = await siteFetch(
    `${rendererBase}/s/internal-knowledge/_gateway/search?q=runbook`,
    { headers: { cookie: restrictedCookie } },
  );
  assert.equal(searchAfterRevoke.status, 403);
  assert.match(afterRevoke.headers.get("cache-control") ?? "", /no-store/);
  assert.match(afterRevoke.headers.get("vary") ?? "", /Cookie/i);
  markPass(
    "Project role revocation takes effect on the next request (generic 403, no title/count leak)",
  );

  // ------------------------------------- entry takeover + custom domain (6)
  const helpCurrent = await ok(adminToken, "GET", `/sites/${helpSite}`);
  const renamed = await ok(
    adminToken,
    "PATCH",
    `/sites/${helpSite}/slug`,
    { slug: "help-center-archive", syncDefaultEntrypoint: true },
    { "if-match": helpCurrent.etag },
  );
  assert.equal(renamed.body.slug, "help-center-archive");
  assert.equal(
    renamed.body.primaryEntrypoint.url,
    `${rendererBase}/s/help-center-archive`,
  );
  const oldSlug = await siteFetch(`${rendererBase}/s/help-center`);
  assert.equal(oldSlug.status, 404);
  await pollSite(
    "/s/help-center-archive",
    (result) => result.status === 200,
    "new slug entrypoint serves",
  );
  const takeover = await core(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints`,
    {
      kind: "custom_domain",
      scheme: "http",
      host: `127.0.0.1:${rendererPort}`,
      basePath: "/s/help-center",
    },
  );
  assert.equal(takeover.status, 409, takeover.raw);
  markPass(
    "old managed_default path stays 404 and cannot be re-registered by another Site (409)",
  );

  const custom = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints`,
    {
      kind: "custom_domain",
      scheme: "http",
      host: "docs.t025.test",
      basePath: "/",
      setAsPrimary: false,
    },
  );
  const customId = custom.body.entrypointId;
  assert.equal(custom.body.state, "active");
  const verified = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${customId}/verify`,
    { mode: "manual_attest" },
  );
  assert.equal(verified.body.verified, true);
  const revokedEntry = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${customId}/revoke`,
    { confirmed: true },
  );
  assert.equal(revokedEntry.body.state, "revoked");
  const reclaim = await core(
    adminToken,
    "POST",
    `/sites/${helpSite}/entrypoints`,
    {
      kind: "custom_domain",
      scheme: "http",
      host: "docs.t025.test",
      basePath: "/",
      setAsPrimary: false,
    },
  );
  assert.equal(reclaim.status, 409, reclaim.raw);
  markPass(
    "a revoked custom domain keeps its (host, basePath) lock and cannot be claimed later",
  );

  // ------------------------------------- explicit export and fixture modes (6)
  const exportDir = path.join(temp, "export-dist");
  const fixtureDir = path.join(temp, "fixture-dist");
  const rendererApp = path.join(root, "apps/site-renderer");
  command("pnpm", ["exec", "astro", "build", "--outDir", exportDir], {
    cwd: rendererApp,
    env: {
      ...process.env,
      DOCFABRIC_RENDERER_MODE: "export",
      DOCFABRIC_SITE_ID: portalSite,
      DOCFABRIC_CORE_URL: `${base}/api/v1`,
      DOCFABRIC_RENDERER_SECRET: "",
    },
  });
  command("pnpm", ["exec", "astro", "build", "--outDir", fixtureDir], {
    cwd: rendererApp,
    env: {
      ...process.env,
      DOCFABRIC_RENDERER_MODE: "fixture",
      DOCFABRIC_CORE_URL: "",
      DOCFABRIC_RENDERER_SECRET: "",
      DOCFABRIC_SITE_ID: "",
    },
  });
  const staticServer = (directory) =>
    http.createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://localhost");
      let file = path.join(
        directory,
        decodeURIComponent(url.pathname).replace(/\/+$/, ""),
      );
      if (fs.existsSync(file) && fs.statSync(file).isDirectory())
        file = path.join(file, "index.html");
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory())
        file = path.join(directory, "404.html");
      if (!fs.existsSync(file)) {
        response.writeHead(404, { "content-type": "text/html; charset=utf-8" });
        response.end("404");
        return;
      }
      const type =
        {
          ".html": "text/html; charset=utf-8",
          ".css": "text/css; charset=utf-8",
          ".js": "text/javascript; charset=utf-8",
          ".svg": "image/svg+xml",
          ".png": "image/png",
        }[path.extname(file)] ?? "application/octet-stream";
      response.writeHead(200, { "content-type": type });
      fs.createReadStream(file).pipe(response);
    });
  const exportPort = await freePort();
  const fixturePort = await freePort();
  const exportServer = staticServer(exportDir);
  exportServer.listen(exportPort, "127.0.0.1");
  await once(exportServer, "listening");
  servers.push(exportServer);
  const fixtureServer = staticServer(fixtureDir);
  fixtureServer.listen(fixturePort, "127.0.0.1");
  await once(fixtureServer, "listening");
  servers.push(fixtureServer);
  const exported = await siteFetch(
    `http://127.0.0.1:${exportPort}${portalRoute}`,
  );
  assert.equal(exported.status, 200);
  assert.match(exported.text, /Developer portal target page/);
  const fixtureHome = await siteFetch(`http://127.0.0.1:${fixturePort}/`);
  assert.equal(fixtureHome.status, 200);
  assert.match(fixtureHome.text, /AirPLM/i);
  markPass(
    "DOCFABRIC_RENDERER_MODE=export and =fixture still build and serve their real artifacts",
  );

  // ------------------------------------------------ deactivation instant 404 (3)
  await ok(adminToken, "POST", `/sites/${helpSite}/deactivate`, {
    confirmed: true,
    reason: "P3-T025 deactivation acceptance",
  });
  await pollSite(
    "/s/help-center-archive",
    (result) => result.status === 404,
    "deactivation takes effect without restart",
  );
  assert.equal(
    query(
      `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${helpCycle2.buildId}'`,
    ),
    helpSecondDigest,
  );
  assert.equal(
    query(
      `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${helpCycle1.buildId}'`,
    ),
    helpFirstDigest,
  );
  const siteAfterDeactivate = await ok(adminToken, "GET", `/sites/${helpSite}`);
  assert.equal(siteAfterDeactivate.body.servingState, "deactivated");
  markPass(
    "explicit deactivation served the generic 404 on the next request and left artifacts immutable",
  );

  // Admin reflects the deactivated state on the next read. The hash is
  // already on the sites route, so a real reload is required (goto to the
  // same URL is a no-op and would keep the stale client context).
  await adminPage.reload({ waitUntil: "domcontentloaded" });
  await adminPage.locator('[data-testid="site-management"]').waitFor({
    timeout: 30000,
  });
  await adminPage.waitForTimeout(700);
  const deactivatedWrapper = adminPage.locator(
    `[data-testid="site-row-live-${helpSite}"][data-live-site-state="deactivated"]`,
  );
  await deactivatedWrapper.waitFor({ timeout: 30000 });
  assert.ok(
    await deactivatedWrapper.locator("button").first().isDisabled(),
    "deactivated Site still offers an enabled live link",
  );
  markPass("Admin Web disables 「访问真实站点 ↗」 for the deactivated Site");

  // -------------------------------------------------- responsive + axe sweep
  await adminPage.setViewportSize({ width: 390, height: 844 });
  await adminPage.reload({ waitUntil: "domcontentloaded" });
  await adminPage.locator('[data-testid="site-management"]').waitFor({
    timeout: 30000,
  });
  await adminPage.waitForTimeout(700);
  await axeZero(adminPage, "admin sites 390");
  await assertNoHorizontalOverflow(adminPage, "admin sites 390");
  await screenshot(adminPage, "P3-T025-admin-sites-390");

  const readerPage = await context.newPage();
  await readerPage.goto(`${rendererBase}/s/developer-portal`, {
    waitUntil: "domcontentloaded",
  });
  await axeZero(readerPage, "public reader 1440");
  await assertNoHorizontalOverflow(readerPage, "public reader 1440");
  await readerPage.setViewportSize({ width: 390, height: 844 });
  await readerPage.reload({ waitUntil: "domcontentloaded" });
  await axeZero(readerPage, "public reader 390");
  await assertNoHorizontalOverflow(readerPage, "public reader 390");
  await screenshot(readerPage, "P3-T025-public-reader-390");

  await readerPage.goto(
    `${rendererBase}/s/developer-portal/search?q=quickstart`,
    {
      waitUntil: "domcontentloaded",
    },
  );
  await axeZero(readerPage, "public search 1440");
  await assertNoHorizontalOverflow(readerPage, "public search 1440");
  await readerPage.setViewportSize({ width: 390, height: 844 });
  await readerPage.reload({ waitUntil: "domcontentloaded" });
  await axeZero(readerPage, "public search 390");
  await assertNoHorizontalOverflow(readerPage, "public search 390");
  await screenshot(readerPage, "P3-T025-public-search-390");
  await readerPage.setViewportSize({ width: 1440, height: 900 });

  const loginAxePage = await context.newPage();
  await loginAxePage.goto(`${rendererBase}/s/developer-portal/does-not-exist`, {
    waitUntil: "domcontentloaded",
  });
  await axeZero(loginAxePage, "public 404 1440");

  // 401 login page at 1440 and 390 (use the restricted site in a fresh,
  // cookie-free context so the page is the actual login surface).
  const anonymousContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const anonymousPage = await anonymousContext.newPage();
  await anonymousPage.goto(restrictedUrl, { waitUntil: "domcontentloaded" });
  await anonymousPage.locator('input[name="identifier"]').waitFor({
    timeout: 15000,
  });
  await axeZero(anonymousPage, "restricted login 1440");
  await anonymousPage.setViewportSize({ width: 390, height: 844 });
  await anonymousPage.reload({ waitUntil: "domcontentloaded" });
  await anonymousPage.locator('input[name="identifier"]').waitFor({
    timeout: 15000,
  });
  await axeZero(anonymousPage, "restricted login 390");
  await assertNoHorizontalOverflow(anonymousPage, "restricted login 390");
  await screenshot(anonymousPage, "P3-T025-restricted-login-390");
  await anonymousContext.close();

  await readerPage.goto(`${rendererBase}/s/developer-portal${portalRoute}`, {
    waitUntil: "domcontentloaded",
  });
  await readerPage.setViewportSize({ width: 1440, height: 900 });
  await readerPage.reload({ waitUntil: "domcontentloaded" });
  await screenshot(readerPage, "P3-T025-public-reader-1440");

  // ------------------- P3-E06 joint entrypoint lifecycle: restore + release (7)
  // P3-T026 (restore) and P3-T027 (release) shipped separately. This block
  // joins them against the same live stack: the renderer process is never
  // restarted, every transition is observed through real HTTP, and a released
  // (host, basePath) slot is re-registered by another Site.
  const portalSlug = (await ok(adminToken, "GET", `/sites/${portalSite}`)).body
    .slug;
  assert.equal(portalSlug, "developer-portal");
  const resolveRuntime = async (host, pathname) => {
    const response = await fetch(
      `${base}/api/v1/internal/runtime/resolve?host=${encodeURIComponent(host)}&path=${encodeURIComponent(pathname)}`,
      { headers: { "x-docfabric-renderer-token": rendererSecret } },
    );
    const text = await response.text();
    let decoded = {};
    try {
      decoded = JSON.parse(text);
    } catch {
      decoded = { raw: text };
    }
    return { status: response.status, body: decoded, text };
  };
  const restoreAuditCount = () =>
    Number(
      query(
        `SELECT count(*) FROM core_change_audit WHERE operation='site-entrypoint-restore'`,
      ),
    );
  const releaseAuditCount = () =>
    Number(
      query(
        `SELECT count(*) FROM core_change_audit WHERE operation='site-entrypoint-release'`,
      ),
    );
  const restoresBeforeJoint = restoreAuditCount();
  const releasesBeforeJoint = releaseAuditCount();

  // A. managed_default: revoke -> live renderer 404 -> same-Site restore ->
  // live renderer 200, while the restored row must not auto-promote itself.
  const portalEntries = await ok(
    adminToken,
    "GET",
    `/sites/${portalSite}/entrypoints`,
  );
  const portalManaged = portalEntries.body.items.find(
    (item) => item.kind === "managed_default" && item.state === "active",
  );
  assert.ok(
    portalManaged,
    "Developer Portal managed_default entrypoint missing",
  );
  const managedVersionBefore = query(
    `SELECT metadata_version FROM site_entrypoints WHERE id='${portalManaged.entrypointId}'`,
  );
  const revokedManaged = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${portalManaged.entrypointId}/revoke`,
    { confirmed: true },
  );
  assert.equal(revokedManaged.body.state, "revoked");
  assert.equal(revokedManaged.body.isPrimary, false);
  const managedGone = await pollSite(
    `/s/${portalSlug}`,
    (result) => result.status === 404,
    "managed_default revocation reaches the live renderer",
  );
  assert.ok(!managedGone.text.includes("Developer Portal"));
  const restoredManaged = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${portalManaged.entrypointId}/restore`,
    {},
  );
  assert.equal(restoredManaged.body.state, "active");
  assert.equal(restoredManaged.body.verified, true);
  assert.equal(
    restoredManaged.body.isPrimary,
    false,
    "restore must not promote the entrypoint",
  );
  assert.match(restoredManaged.etag ?? "", /^"[0-9a-f]{64}"$/);
  assert.notEqual(
    query(
      `SELECT metadata_version FROM site_entrypoints WHERE id='${portalManaged.entrypointId}'`,
    ),
    managedVersionBefore,
    "restore must issue a new metadata_version",
  );
  const managedServed = await pollSite(
    `/s/${portalSlug}${portalRoute}`,
    (result) =>
      result.status === 200 &&
      result.text.includes("Developer portal target page"),
    "managed_default restore resumes serving without a renderer restart",
  );
  assert.ok(managedServed.text.includes("Developer portal target page"));
  const idempotentManaged = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${portalManaged.entrypointId}/restore`,
    {},
  );
  assert.equal(
    idempotentManaged.etag,
    restoredManaged.etag,
    "idempotent restore must keep the same strong ETag",
  );
  assert.equal(
    restoreAuditCount(),
    restoresBeforeJoint + 1,
    "the idempotent replay must not record a second restore event",
  );
  assert.equal(
    query(
      `SELECT e.payload->'target'->>'relatedId'||'|'||a.actor_id
 FROM outbox_events e JOIN core_change_audit a ON a.event_id=e.id
 WHERE a.operation='site-entrypoint-restore' ORDER BY a.occurred_at DESC LIMIT 1`,
    ),
    `${portalManaged.entrypointId}|e2e-admin`,
  );
  // set-primary is a body-less POST in the Core transport (a JSON body is
  // rejected as MALFORMED_REQUEST), so the request must carry no payload.
  const promotedManaged = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${portalManaged.entrypointId}/set-primary`,
  );
  assert.equal(promotedManaged.body.isPrimary, true);
  assert.ok(
    rendererProcess.child.exitCode === null,
    "renderer exited during the P3-E06 managed_default restore",
  );
  markPass(
    "P3-E06 managed_default revoke -> same-Site restore -> explicit set-primary serves again without restarting the renderer",
  );

  // B. custom_domain: restore must re-issue a dfv_ token, stay out of
  // resolution until re-verified and only then serve through the renderer.
  const jointCustom = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints`,
    {
      kind: "custom_domain",
      scheme: "http",
      host: "joint.t026.test",
      basePath: "/kb",
      setAsPrimary: false,
    },
  );
  const jointCustomId = jointCustom.body.entrypointId;
  const firstCustomToken = jointCustom.body.verificationToken;
  assert.match(firstCustomToken ?? "", /^dfv_/);
  await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${jointCustomId}/verify`,
    { mode: "manual_attest" },
  );
  const customPath = `/kb${portalRoute}`;
  await pollHost(
    customPath,
    "joint.t026.test",
    (result) =>
      result.status === 200 &&
      result.text.includes("Developer portal target page"),
    "verified custom domain serves through the renderer",
  );
  await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${jointCustomId}/revoke`,
    { confirmed: true },
  );
  await pollHost(
    customPath,
    "joint.t026.test",
    (result) => result.status === 404,
    "revoked custom domain stops serving",
  );
  const restoredCustom = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${jointCustomId}/restore`,
    {},
  );
  assert.equal(restoredCustom.body.state, "active");
  assert.equal(restoredCustom.body.verified, false);
  assert.match(restoredCustom.body.verificationToken ?? "", /^dfv_/);
  assert.notEqual(
    restoredCustom.body.verificationToken,
    firstCustomToken,
    "restore must issue a fresh verification token",
  );
  const unverifiedCustom = await pollHost(
    customPath,
    "joint.t026.test",
    (result) => result.status === 404,
    "a restored custom domain stays out of resolution until re-verified",
  );
  assert.ok(!unverifiedCustom.text.includes("Developer portal target page"));
  await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${jointCustomId}/verify`,
    { mode: "manual_attest" },
  );
  await pollHost(
    customPath,
    "joint.t026.test",
    (result) =>
      result.status === 200 &&
      result.text.includes("Developer portal target page"),
    "re-verified custom domain serves again",
  );
  markPass(
    "P3-E06 custom-domain revoke -> restore re-issues dfv_, stays 404 until re-verified, then serves through the same renderer",
  );

  // C. release: only from revoked, exact confirmTarget, terminal for every
  // write path, idempotent replay, and the audit row survives DELETE.
  const releaseable = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints`,
    {
      kind: "custom_domain",
      scheme: "http",
      host: "joint.t027.test",
      basePath: "/kb2",
      setAsPrimary: false,
    },
  );
  const releaseableId = releaseable.body.entrypointId;
  const activeRelease = await core(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${releaseableId}/release`,
    { confirmed: true, confirmTarget: "joint.t027.test/kb2" },
  );
  assert.equal(activeRelease.status, 409, activeRelease.raw);
  assert.equal(activeRelease.body.code, "ENTRYPOINT_NOT_REVOKED");
  await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${releaseableId}/verify`,
    { mode: "manual_attest" },
  );
  await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${releaseableId}/revoke`,
    { confirmed: true },
  );
  const mistyped = await core(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${releaseableId}/release`,
    { confirmed: true, confirmTarget: "joint.t027.test" },
  );
  assert.equal(mistyped.status, 422, mistyped.raw);
  const jointReleased = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${releaseableId}/release`,
    { confirmed: true, confirmTarget: "joint.t027.test/kb2" },
  );
  assert.equal(jointReleased.body.state, "released");
  assert.ok(jointReleased.body.releasedAt);
  assert.equal(jointReleased.body.revokedAt, null);
  assert.equal(jointReleased.body.verified, false);
  assert.equal(jointReleased.body.verificationToken, null);
  assert.equal(jointReleased.body.isPrimary, false);
  assert.match(jointReleased.etag ?? "", /^"[0-9a-f]{64}"$/);
  for (const [suffix, body] of [
    ["restore", {}],
    ["revoke", { confirmed: true }],
    ["verify", { mode: "manual_attest" }],
    ["set-primary", undefined],
  ]) {
    const rejected = await core(
      adminToken,
      "POST",
      `/sites/${portalSite}/entrypoints/${releaseableId}/${suffix}`,
      body,
    );
    assert.equal(rejected.status, 409, `${suffix} -> ${rejected.status}`);
    assert.equal(
      rejected.body.code,
      "ENTRYPOINT_RELEASED",
      `${suffix} problem code`,
    );
  }
  const replayedRelease = await ok(
    adminToken,
    "POST",
    `/sites/${portalSite}/entrypoints/${releaseableId}/release`,
    { confirmed: true, confirmTarget: "joint.t027.test/kb2" },
  );
  assert.equal(
    replayedRelease.etag,
    jointReleased.etag,
    "idempotent release must keep the same strong ETag",
  );
  assert.equal(
    releaseAuditCount(),
    releasesBeforeJoint + 1,
    "the idempotent replay must not record a second release event",
  );
  assert.equal(
    query(
      `SELECT e.payload->'target'->>'relatedId'||'|'||a.actor_id
 FROM outbox_events e JOIN core_change_audit a ON a.event_id=e.id
 WHERE a.operation='site-entrypoint-release' ORDER BY a.occurred_at DESC LIMIT 1`,
    ),
    `${releaseableId}|e2e-admin`,
  );
  assert.equal(
    query(`SELECT state FROM site_entrypoints WHERE id='${releaseableId}'`),
    "released",
  );
  const deletedRelease = spawnSync(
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
    {
      input: `DELETE FROM site_entrypoints WHERE id='${releaseableId}';`,
      encoding: "utf8",
    },
  );
  assert.notEqual(deletedRelease.status, 0, "released rows must reject DELETE");
  assert.match(
    deletedRelease.stderr,
    /Site entrypoints are retained; revoke instead/,
  );
  markPass(
    "P3-E06 active release is 409, a mistyped confirmTarget is 422, released is terminal for restore/revoke/verify/set-primary and DELETE is still rejected",
  );

  // D. the released slot is claimable by another Site, still verification-gated.
  const reclaimedForInternal = await ok(
    adminToken,
    "POST",
    `/sites/${internalSite}/entrypoints`,
    {
      kind: "custom_domain",
      scheme: "http",
      host: "joint.t027.test",
      basePath: "/kb2",
      setAsPrimary: false,
    },
  );
  assert.equal(reclaimedForInternal.body.state, "active");
  assert.equal(reclaimedForInternal.body.verified, false);
  const internalCustomPath = `/kb2${internalRoute}`;
  const stillHidden = await pollHost(
    internalCustomPath,
    "joint.t027.test",
    (result) => result.status === 404,
    "the re-registered address stays 404 until the new Site verifies it",
  );
  assert.ok(!stillHidden.text.includes("Operations Runbook"));
  await ok(
    adminToken,
    "POST",
    `/sites/${internalSite}/entrypoints/${reclaimedForInternal.body.entrypointId}/verify`,
    { mode: "manual_attest" },
  );
  const restrictedNow = await pollHost(
    internalCustomPath,
    "joint.t027.test",
    (result) => result.status === 401,
    "the verified re-registration reaches the restricted Site",
  );
  assert.ok(
    !restrictedNow.text.includes("Operations Runbook"),
    "the 401 page must not leak restricted titles",
  );
  markPass(
    "P3-E06 a released (host, basePath) is re-registered by another Site and only serves after that Site re-verifies",
  );

  // E. a revoked managed_default keeps /s/{slug} reserved; releasing it frees
  // the slug for a new Site while the released row keeps its audit trail.
  const helpEntries = await ok(
    adminToken,
    "GET",
    `/sites/${helpSite}/entrypoints`,
  );
  const oldManaged = helpEntries.body.items.find(
    (item) =>
      item.kind === "managed_default" &&
      item.state === "revoked" &&
      item.basePath === "/s/help-center",
  );
  assert.ok(
    oldManaged,
    "the renamed Site should still hold the revoked /s/help-center slot",
  );
  const reservedSite = await createSite(
    "Help Center",
    "portal-space",
    "public",
  );
  const reservedSlug = (await ok(adminToken, "GET", `/sites/${reservedSite}`))
    .body.slug;
  assert.equal(reservedSlug, "help-center-2");
  const reservedResolve = await resolveRuntime(
    `127.0.0.1:${rendererPort}`,
    "/s/help-center-2",
  );
  assert.equal(reservedResolve.status, 200, reservedResolve.text);
  assert.equal(reservedResolve.body.siteId, reservedSite);
  const releasedManaged = await ok(
    adminToken,
    "POST",
    `/sites/${helpSite}/entrypoints/${oldManaged.entrypointId}/release`,
    {
      confirmed: true,
      confirmTarget: `127.0.0.1:${rendererPort}/s/help-center`,
    },
  );
  assert.equal(releasedManaged.body.state, "released");
  const freedSite = await createSite("Help Center", "portal-space", "public");
  const freedSlug = (await ok(adminToken, "GET", `/sites/${freedSite}`)).body
    .slug;
  assert.equal(freedSlug, "help-center");
  const freedResolve = await resolveRuntime(
    `127.0.0.1:${rendererPort}`,
    "/s/help-center",
  );
  assert.equal(freedResolve.status, 200, freedResolve.text);
  assert.equal(freedResolve.body.siteId, freedSite);
  const freedManaged = (
    await ok(adminToken, "GET", `/sites/${freedSite}/entrypoints`)
  ).body.items.find((item) => item.kind === "managed_default");
  assert.equal(freedManaged.basePath, "/s/help-center");
  assert.equal(freedManaged.state, "active");
  markPass(
    "P3-E06 releasing a managed_default frees /s/{slug} for a new Site while a revoked row still reserves it",
  );

  // The joined state is visible in the real Admin build: the portal keeps the
  // restored managed_default plus the read-only released history.
  await adminPage.setViewportSize({ width: 1440, height: 900 });
  await adminPage.goto(`${adminBase}/#/project/p3proj/sites`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage.locator('[data-testid="site-management"]').waitFor({
    timeout: 30000,
  });
  await adminPage
    .locator("tr", { hasText: "Developer Portal" })
    .getByRole("button", { name: "打开站点" })
    .click();
  await adminPage
    .getByRole("navigation", { name: "站点页面" })
    .getByRole("button", { name: "域名与入口" })
    .click();
  await adminPage
    .getByRole("button", { name: /查看已释放（不可恢复）/ })
    .click();
  await adminPage
    .locator("#entrypoint-released-history li", { hasText: "joint.t027.test" })
    .waitFor({ timeout: 30000 });
  assert.equal(adminErrors.length, 0, adminErrors.join("\n"));
  await axeZero(adminPage, "P3-E06 joint entrypoints 1440");
  await assertNoHorizontalOverflow(adminPage, "P3-E06 joint entrypoints 1440");
  await screenshot(adminPage, "P3-E06-admin-entrypoints-joint-1440");
  markPass(
    "P3-E06 joint entrypoint state (restored managed_default + released history) is visible in the real Admin build",
  );

  assert.ok(
    rendererProcess.child.exitCode === null,
    "renderer exited during the run",
  );
  markPass(
    "the single renderer stayed alive across activation, rollback, cross-site and deactivation",
  );

  // The documented local command (`pnpm --dir apps/site-renderer dev`) must
  // also enter the same multi-site runtime without DOCFABRIC_SITE_ID.
  try {
    process.kill(-rendererPid, "SIGKILL");
  } catch {
    rendererProcess.child.kill("SIGKILL");
  }
  await waitFor(
    "built renderer released the port",
    async () => {
      try {
        await fetch(`${rendererBase}/_healthz`);
        return false;
      } catch {
        return true;
      }
    },
    15000,
    100,
  );
  startProcess(
    "renderer-dev",
    "pnpm",
    [
      "--dir",
      "apps/site-renderer",
      "dev",
      "--host",
      "127.0.0.1",
      "--port",
      String(rendererPort),
    ],
    {
      cwd: root,
      env: {
        ...env,
        DOCFABRIC_CORE_URL: `${base}/api/v1`,
        DOCFABRIC_RENDERER_SECRET: rendererSecret,
        DOCFABRIC_RENDERER_CACHE_DIR: path.join(temp, "renderer-dev-cache"),
        DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
      },
    },
  );
  await waitFor(
    "documented renderer dev command ready",
    async () => {
      try {
        const health = await (await fetch(`${rendererBase}/_healthz`)).json();
        return health.mode === "multi-site";
      } catch {
        return false;
      }
    },
    60000,
    200,
  );
  const devSite = await siteFetch(
    `${rendererBase}/s/developer-portal${portalRoute}`,
  );
  assert.equal(devSite.status, 200);
  assert.match(devSite.text, /Developer portal target page/);
  markPass(
    "documented pnpm site-renderer dev command serves all Sites without DOCFABRIC_SITE_ID",
  );

  report.finishedAt = new Date().toISOString();
  report.rendererBase = rendererBase;
  report.coreBase = base;
  report.adminBase = adminBase;
  report.sites = {
    helpSite,
    portalSite,
    internalSite,
    helpSlug: "help-center-archive",
  };
  console.log(
    `PASS: ${evidenceBaseline} full-stack joint acceptance complete (core=${corePort}, renderer=${rendererPort}, admin=${adminPort})`,
  );
} catch (error) {
  console.error(error);
  for (const state of processStates) {
    console.error(`--- ${state.label} log tail ---\n${state.log.slice(-3000)}`);
  }
  report.error = String(error?.stack ?? error);
  process.exitCode = 1;
} finally {
  report.finishedAt = report.finishedAt ?? new Date().toISOString();
  fs.writeFileSync(
    path.join(screenshotDir, "report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  if (browser) await browser.close().catch(() => {});
  for (const server of servers) {
    server.closeAllConnections?.();
    server.close();
  }
  for (const child of children) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }
  spawnSync("docker", ["rm", "-f", pg, s3, meili], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
  process.exit(process.exitCode ?? 0);
}
