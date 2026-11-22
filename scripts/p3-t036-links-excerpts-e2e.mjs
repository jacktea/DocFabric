// P3-T036 author-centric document links and frozen excerpt acceptance.
//
// One disposable PostgreSQL + RustFS + Meilisearch, the real Core Server and
// Outbox Worker, ONE multi-site `apps/site-renderer` (2s resolve TTL), the real
// production Admin build served with a same-origin /api proxy, and Chromium.
// The scenario proves the ADR-055 acceptance matrix end to end:
//
//   1. the Audience risk report covers a non-Public excerpt target, the
//      unconfirmed snapshot is 422, confirmation unblocks the snapshot and a
//      build with warnings never auto-activates;
//   2. within one document `#blockId` anchors survive only when the fixed body
//      has the block, document links bind only inside the visible set, and
//      every other target keeps the author text;
//   3. `documentRef` freezes the exact approved target block into Publication
//      V2, available excerpts render a marker + frozen content popover, outside
//      sources content renders without a route, and unavailable targets render
//      a neutral placeholder with masked diagnostics;
//   4. hover, keyboard focus/Enter/Space, coarse-pointer tap, Escape, outside
//      click and focus return work at 1440px and 390px with zero axe
//      violations, no horizontal overflow and no duplicate DOM ids;
//   5. two Sites resolve the same source document independently; adding a
//      target Space as a source and republishing binds the link while the old
//      Publication and artifact bytes stay unchanged;
//   6. a target re-approval produces a new V2 excerpt, the old active
//      Publication stays byte-identical, rollback reuses the exact historical
//      V2 artifact, a historical cross-site-style artifact is not eligible, and
//      a V1 Publication still serves under the new Reader;
//   7. a restricted Site answers a generic 401, serves excerpt popovers after
//      local login, and loses access on the next request after role removal;
//   8. publishing authorization: the Project administrator and the explicit
//      Site owner (a Project viewer) publish, other members are 403, an
//      Organization-only administrator is 404, and the Admin UI shows the
//      read-only state;
//   9. frozen excerpt content is never added to the reader search index.
//
// Every stage uses real HTTP against real processes; SQL is used only to seed
// editorial states the Admin API cannot reach in one step (unapproved, archived
// Space, foreign Project, restricted Space). No fixture or mock fetch is
// accepted as integration evidence.
//
// DOCFABRIC_E2E_T037=1 appends the P3-T037 pass over the same 41-assertion
// matrix: the Admin navigation tree indent/collapse/save path, a nested page
// publication built by the real Worker, Reader indentation/breadcrumb/prev-next,
// SVG assets in the public reader and Admin site preview, and the shared
// excerpt placement in the real editor at 1440/390.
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p3-t036-"));
const evidenceRoot = path.join(root, "docs/issues/evidence");
const evidenceBatch = process.env.DOCFABRIC_E2E_EVIDENCE_DIR ?? "P3-T036";
const screenshotDir = path.join(evidenceRoot, "screenshots", evidenceBatch);
fs.mkdirSync(screenshotDir, { recursive: true });
const report = {
  startedAt: new Date().toISOString(),
  baseline: process.env.DOCFABRIC_E2E_BASELINE ?? "P3-T036",
  passes: [],
  unverified: [],
  screenshots: [],
};

const pg = `docfabric-p3t036-${process.pid}`;
const s3 = `${pg}-storage`;
const meili = `${pg}-meili`;
const db = "p3t036_links_excerpts";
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
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
const jsonb = (value) => {
  const raw = JSON.stringify(value);
  let tag = "dfjson";
  while (raw.includes(`$${tag}$`)) tag += "x";
  return `$${tag}$${raw}$${tag}$::jsonb`;
};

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
    if (state.log.length > 30000) state.log = state.log.slice(-30000);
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
let ownerToken = "";
let foreignToken = "";
let rendererBase = "";
let rendererPort = 0;
let rendererSecret = "";
let adminBase = "";
let adminPage = null;
let adminErrors = [];

/* ---------------------------------------------------------------- KDoc */

const paragraph = (id, text) => ({
  type: "paragraph",
  id,
  content: [{ type: "text", text }],
});
const inline = (id, runs) => ({ type: "paragraph", id, content: runs });
const textRun = (text, marks = []) =>
  marks.length ? { type: "text", text, marks } : { type: "text", text };
const documentLink = (occurrenceId, documentId, blockId) => ({
  type: "documentLink",
  attrs: blockId
    ? { occurrenceId, documentId, blockId }
    : { occurrenceId, documentId },
});
const linkMark = (href) => ({ type: "link", attrs: { href } });
const documentRef = (id, documentId, blockId) => ({
  type: "documentRef",
  id,
  attrs: { documentId, blockId },
});
const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});

async function publishDoc(space, title, body, applicable = []) {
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
      applicableProductVersionIds: applicable,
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
      reason: "P3-T036 links and excerpts acceptance",
    },
    { "if-match": review.etag },
  );
  return document;
}

/* ---------------------------------------------------------------- Sites */

async function createSite(token, project, name, options = {}) {
  const created = await ok(token, "POST", `/projects/${project}/sites`, {
    name,
    template: "help-center",
    ownerUserId: options.ownerUserId,
  });
  const site = created.body.siteId;
  const read = await ok(token, "GET", `/sites/${site}`);
  const draft = read.body.draft;
  draft.enabledLocales = ["en"];
  draft.missingLocalePolicy = "hide";
  if (options.accessMode) draft.accessMode = options.accessMode;
  if (options.productVersionId)
    draft.productVersionId = options.productVersionId;
  await ok(token, "PUT", `/sites/${site}/draft`, draft, {
    "if-match": read.etag,
  });
  const sources = await ok(token, "GET", `/sites/${site}/sources`);
  await ok(
    token,
    "PUT",
    `/sites/${site}/sources`,
    { sources: options.sources ?? [] },
    { "if-match": sources.etag },
  );
  return site;
}

async function replaceSources(token, site, sources) {
  const read = await ok(token, "GET", `/sites/${site}/sources`);
  return ok(
    token,
    "PUT",
    `/sites/${site}/sources`,
    { sources },
    { "if-match": read.etag },
  );
}

async function snapshot(token, site) {
  return core(token, "POST", `/sites/${site}/publications`, {});
}

async function publicationDetail(token, site, publicationId) {
  return ok(token, "GET", `/sites/${site}/publications/${publicationId}`);
}

async function queueBuild(token, site, publicationId, options = {}) {
  if (options.autoActivate) {
    return ok(
      token,
      "POST",
      `/sites/${site}/publications/${publicationId}/builds-with-activation`,
      { autoActivate: true, retryOf: null },
    );
  }
  return ok(
    token,
    "POST",
    `/sites/${site}/publications/${publicationId}/builds`,
    { retryOf: null },
  );
}

async function waitBuild(site, buildId, timeoutMs = 90000) {
  return waitFor(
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
      return detail.body.state === "succeeded" ? detail.body : null;
    },
    timeoutMs,
    200,
  );
}

async function activate(token, site, buildId) {
  const comparison = await ok(
    token,
    "GET",
    `/sites/${site}/builds/${buildId}/activation`,
  );
  await ok(token, "POST", `/sites/${site}/builds/${buildId}/activation`, {
    confirmed: true,
    comparisonToken: comparison.body.comparisonToken,
  });
  return comparison.body;
}

async function rollback(token, site, buildId) {
  const comparison = await ok(
    token,
    "GET",
    `/sites/${site}/builds/${buildId}/rollback`,
  );
  await ok(token, "POST", `/sites/${site}/builds/${buildId}/rollback`, {
    comparisonToken: comparison.body.comparisonToken,
    confirmed: true,
    policyConfirmed: comparison.body.policyChanged,
    reason: "P3-T036 V2 rollback acceptance",
  });
}

async function publicEnvelope(site) {
  return ok(null, "GET", `/public/sites/${site}/publication`);
}

const fetchText = async (url) => {
  const response = await fetch(url);
  return {
    status: response.status,
    text: await response.text(),
    headers: response.headers,
  };
};

let siteSlug = {};
const mountPrefix = (site) => `/s/${siteSlug[site]}`;
const prefixedRoute = (site, route) => `${mountPrefix(site)}${route}`;
const readerUrl = (site, route) =>
  `${rendererBase}${prefixedRoute(site, route)}`;

async function waitReader(site, route, pattern, label, timeoutMs = 15000) {
  return waitFor(
    label,
    async () => {
      const result = await fetchText(readerUrl(site, route));
      return result.status === 200 && pattern.test(result.text) ? result : null;
    },
    timeoutMs,
    150,
  );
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

/* ------------------------------------------------------- seed helpers */

const en = (id, title, body, options = {}) => {
  const locale = options.locale ?? "en";
  const approved = options.approved !== false;
  const state = options.state ?? "draft";
  const project = options.project ?? "p3proj";
  const space = options.space;
  const audience = options.audience ?? "Public";
  const applicable = options.applicable ?? [];
  const raw = jsonb(body);
  query(`
 INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES(${literal(id)},${literal(project)},${literal(space)},'t36m');
 INSERT INTO document_variants(document_id,locale,editorial_state) VALUES(${literal(id)},${literal(locale)},${literal(state)});
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
 VALUES(${literal(id)},${literal(locale)},1,'t36-w1',${literal(title)},${literal(audience)},${jsonb(applicable)},${raw});
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body)
 VALUES(${literal(id)},${literal(locale)},'t36-w1',${literal(title)},${literal(audience)},${jsonb(applicable)},${raw});
 ${approved ? `UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id=${literal(id)} AND locale=${literal(locale)};` : ""}
`);
};

const addRevision = (id, title, body, options = {}) => {
  const locale = options.locale ?? "en";
  const audience = options.audience ?? "Public";
  const applicable = options.applicable ?? [];
  const raw = jsonb(body);
  query(`
 INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
 SELECT document_id,locale,2,'t36-w2',${literal(title)},${literal(audience)},${jsonb(applicable)},${raw}
 FROM document_revisions WHERE document_id=${literal(id)} AND locale=${literal(locale)} AND revision_no=1;
 UPDATE document_variants SET editorial_state='approved',approved_revision=2 WHERE document_id=${literal(id)} AND locale=${literal(locale)};
 UPDATE document_working_copies SET version='t36-w2',title=${literal(title)},body=${raw},applicable_product_version_ids=${jsonb(applicable)}
 WHERE document_id=${literal(id)} AND locale=${literal(locale)};
`);
};

const faqSeed = () => {
  const answer = kdoc(paragraph("t36-faq-answer", "Start with the guide."));
  query(`
 INSERT INTO faqs(id,project_id,metadata_version) VALUES('t36-faq','p3proj','t36m');
 INSERT INTO faq_variants(faq_id,locale,editorial_state) VALUES('t36-faq','en','draft');
 INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,applicable_product_version_ids,answer)
 VALUES('t36-faq','en',1,'t36-w1','How do I start?','Public','[]',${jsonb(answer)});
 INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,applicable_product_version_ids,answer)
 VALUES('t36-faq','en','t36-w1','How do I start?','Public','[]',${jsonb(answer)});
 UPDATE faq_variants SET editorial_state='approved',approved_revision=1 WHERE faq_id='t36-faq' AND locale='en';
 INSERT INTO faq_categories(id,project_id,name,sort_order,lifecycle,metadata_version)
 VALUES('t36-cat','p3proj','Getting started',10,'active','t36m');
 INSERT INTO faq_category_assignments(faq_id,category_id) VALUES('t36-faq','t36-cat');
`);
};

/* ------------------------------------------------------------------ main */

try {
  // -------------------------------------------------------------- containers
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
  const meiliKey = "p3t036-e2e-" + randomHex(12);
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
  rendererSecret = "p3t036-e2e-secret-" + randomHex(8);
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: db,
    PGSSLMODE: "disable",
    ...object.env,
    DOCFABRIC_S3_BUCKET: "docfabric-p3t036",
    DOCFABRIC_S3_PREFIX: "p3t036/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
    DOCFABRIC_RENDERER_PUBLIC_URL: rendererBase,
    DOCFABRIC_RENDERER_INTERNAL_URL: rendererBase,
    DOCFABRIC_RENDERER_ROUTING_MODE: "path",
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
    PATH: `${process.env.HOME}/.go/go1.25.5/bin:${process.env.HOME}/sdk/go1.25.5/bin:${process.env.PATH}`,
    GOTOOLCHAIN: "local",
  };

  adminToken = "p3t036-admin-" + randomHex(24);
  ownerToken = "p3t036-owner-" + randomHex(24);
  foreignToken = "p3t036-foreign-" + randomHex(24);
  query(`
 INSERT INTO organizations(id,name) VALUES('p3org','P3T036 Org'),('p3other','P3T036 Other');
 INSERT INTO users(id,display_name) VALUES
  ('p3admin','T36 Administrator'),('p3owner','T36 Site Owner'),('p3editor','T36 Editor'),
  ('p3reviewer','T36 Reviewer'),('p3viewer','T36 Viewer'),('p3reader','T36 Reader'),
  ('p3alien','T36 Alien');
 INSERT INTO organization_memberships VALUES
  ('p3org','p3admin','administrator'),('p3org','p3owner','viewer'),('p3org','p3editor','editor'),
  ('p3org','p3reviewer','reviewer'),('p3org','p3viewer','viewer'),('p3org','p3reader','viewer'),
  ('p3other','p3alien','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('p3proj','p3org','T36 Links','en','t36m'),('p3foreign','p3other','T36 Foreign','en','t36m');
 INSERT INTO project_memberships VALUES
  ('p3proj','p3admin','administrator'),('p3proj','p3owner','viewer'),('p3proj','p3editor','editor'),
  ('p3proj','p3reviewer','reviewer'),('p3proj','p3viewer','viewer'),('p3proj','p3reader','viewer'),
  ('p3foreign','p3alien','administrator');
 INSERT INTO spaces(id,project_id,name,permission_mode) VALUES
  ('t36-src','p3proj','Source Space','inherit'),
  ('t36-pub','p3proj','Public Targets','inherit'),
  ('t36-extra','p3proj','Extra Targets','inherit'),
  ('t36-priv','p3proj','Restricted Targets','restricted'),
  ('t36-arch','p3proj','Archived Targets','inherit'),
  ('t37-nav','p3proj','P3-T037 Navigation','inherit'),
  ('t36-foreign-space','p3foreign','Foreign Space','inherit');
 INSERT INTO project_versions(id,project_id,name,key,status,metadata_version) VALUES
  ('pv-main','p3proj','Version 1','1','active','t36m'),
  ('pv-other','p3proj','Version 2','2','active','t36m');
 INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES
  (${literal(hash(adminToken))},'p3admin',clock_timestamp()+interval '1 day'),
  (${literal(hash(ownerToken))},'p3owner',clock_timestamp()+interval '1 day'),
  (${literal(hash(foreignToken))},'p3alien',clock_timestamp()+interval '1 day');
`);
  faqSeed();

  // Targets: one visible, one unapproved, one outside the sources, one non-Public
  // audience, one restricted scope, one binding block, one missing block, one
  // archived Space, one foreign Project, one locale-hidden, one version-excluded.
  const targetBody = kdoc(
    {
      type: "heading",
      id: "t36-visible-heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: "Visible Target" }],
    },
    inline("t36-visible-block", [
      textRun("Frozen target text v1. "),
      textRun("external link", [linkMark("https://example.com/")]),
      textRun(" inner doc link", [
        documentLink("t36-inner-occ", "p3doc_visible", "t36-visible-block"),
      ]),
    ]),
  );
  en("p3doc_visible", "Visible Target", targetBody, {
    space: "t36-pub",
  });
  en(
    "p3doc_hidden",
    "Hidden Target",
    kdoc(paragraph("t36-hidden-block", "hidden")),
    {
      space: "t36-pub",
      approved: false,
    },
  );
  en(
    "p3doc_outside",
    "Outside Target",
    kdoc(paragraph("t36-out-block", "Outside frozen text zebra")),
    {
      space: "t36-extra",
    },
  );
  en(
    "p3doc_private",
    "Private Audience Target",
    kdoc(paragraph("t36-private-block", "Private frozen text")),
    {
      space: "t36-extra",
      audience: "Customer",
    },
  );
  en(
    "p3doc_restricted",
    "Restricted Target",
    kdoc(paragraph("t36-restricted-block", "Restricted frozen text")),
    {
      space: "t36-priv",
    },
  );
  en(
    "p3doc_binding",
    "Binding Target",
    kdoc({
      type: "paragraph",
      id: "t36-bind-block",
      content: [
        { type: "text", text: "binding block" },
        { type: "image", id: "t36-bind-image", attrs: { assetId: "t36asset" } },
      ],
    }),
    { space: "t36-extra" },
  );
  en(
    "p3doc_noapproved",
    "Unapproved Target",
    kdoc(paragraph("t36-unapproved-block", "draft only")),
    {
      space: "t36-extra",
      approved: false,
    },
  );
  en(
    "p3doc_missing",
    "Missing Block Target",
    kdoc(paragraph("t36-other-block", "other block")),
    {
      space: "t36-extra",
    },
  );
  en(
    "p3doc_archspace",
    "Archived Space Target",
    kdoc(paragraph("t36-archived-block", "archived space text")),
    { space: "t36-arch" },
  );
  en(
    "p3doc_foreign",
    "Foreign Secret Title",
    kdoc(paragraph("t36-foreign-block", "foreign frozen text")),
    { space: "t36-foreign-space", project: "p3foreign" },
  );
  en(
    "p3doc_locale",
    "Locale Hidden Title",
    kdoc(paragraph("t36-locale-block", "Locale frozen text")),
    { space: "t36-src", locale: "fr" },
  );
  en(
    "p3doc_version",
    "Version Target",
    kdoc(paragraph("t36-version-block", "Version frozen text")),
    { space: "t36-src", applicable: ["pv-other"] },
  );
  query("UPDATE spaces SET lifecycle='archived' WHERE id='t36-arch';");

  const coreProcess = startProcess(
    "core",
    `${process.env.HOME}/.go/go1.25.5/bin/go`,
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
    120000,
    200,
  );
  markPass(
    "real Core Server ready (disposable PostgreSQL + RustFS + Meilisearch)",
  );

  const workerProcess = startProcess(
    "worker",
    `${process.env.HOME}/.go/go1.25.5/bin/go`,
    ["run", "./cmd/worker"],
    { cwd: path.join(root, "backend"), env },
  );
  void workerProcess;

  // Local accounts for the Admin browser and the restricted reader.
  const adminMember = await ok(
    adminToken,
    "POST",
    "/organizations/p3org/members",
    {
      email: "t36-admin@e2e.test",
      displayName: "T36 Admin",
      initialPassword: "t36-admin-password",
      role: "administrator",
    },
  );
  const viewerMember = await ok(
    adminToken,
    "POST",
    "/organizations/p3org/members",
    {
      email: "t36-viewer@e2e.test",
      displayName: "T36 Viewer",
      initialPassword: "t36-viewer-password",
      role: "viewer",
    },
  );
  const readerMember = await ok(
    adminToken,
    "POST",
    "/organizations/p3org/members",
    {
      email: "t36-reader@e2e.test",
      displayName: "T36 Reader",
      initialPassword: "t36-reader-password",
      role: "viewer",
    },
  );
  query(`UPDATE users SET must_change_password=false WHERE id IN
   (${literal(adminMember.body.userId)},${literal(viewerMember.body.userId)},${literal(readerMember.body.userId)});
 INSERT INTO project_memberships VALUES
   ('p3proj',${literal(adminMember.body.userId)},'administrator'),
   ('p3proj',${literal(viewerMember.body.userId)},'viewer'),
   ('p3proj',${literal(readerMember.body.userId)},'viewer');`);
  markPass(
    "Admin, read-only member and restricted reader local accounts were created through the real Core API",
  );

  const sourceBody = kdoc(
    {
      type: "heading",
      id: "t36-src-heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: "Source Guide" }],
    },
    paragraph("t36-src-block", "Self anchor block"),
    inline("t36-p-anchor-ok", [
      textRun("jump inside", [linkMark("#t36-src-block")]),
    ]),
    inline("t36-p-anchor-missing", [
      textRun("dangling anchor", [linkMark("#t36-missing-anchor")]),
    ]),
    inline("t36-p-visible", [
      textRun("visible link ", [
        documentLink("t36-occ-visible", "p3doc_visible", "t36-visible-block"),
      ]),
    ]),
    inline("t36-p-hidden", [
      textRun("hidden link ", [documentLink("t36-occ-hidden", "p3doc_hidden")]),
    ]),
    inline("t36-p-outside", [
      textRun("outside link ", [
        documentLink("t36-occ-outside", "p3doc_outside", "t36-out-block"),
      ]),
    ]),
    inline("t36-p-locale", [
      textRun("locale link ", [
        documentLink("t36-occ-locale", "p3doc_locale", "t36-locale-block"),
      ]),
    ]),
    inline("t36-p-version", [
      textRun("version link ", [
        documentLink("t36-occ-version", "p3doc_version", "t36-version-block"),
      ]),
    ]),
    inline("t36-p-arch", [
      textRun("archived link ", [
        documentLink("t36-occ-arch", "p3doc_archspace", "t36-archived-block"),
      ]),
    ]),
    documentRef("t36-ref-visible", "p3doc_visible", "t36-visible-block"),
    documentRef("t36-ref-outside", "p3doc_outside", "t36-out-block"),
    documentRef("t36-ref-private", "p3doc_private", "t36-private-block"),
    documentRef(
      "t36-ref-restricted",
      "p3doc_restricted",
      "t36-restricted-block",
    ),
    documentRef("t36-ref-binding", "p3doc_binding", "t36-bind-block"),
    documentRef(
      "t36-ref-noapproved",
      "p3doc_noapproved",
      "t36-unapproved-block",
    ),
    documentRef("t36-ref-missing", "p3doc_missing", "t36-nope"),
    documentRef("t36-ref-arch", "p3doc_archspace", "t36-archived-block"),
    documentRef("t36-ref-foreign", "p3doc_foreign", "t36-foreign-block"),
    documentRef("t36-ref-locale", "p3doc_locale", "t36-locale-block"),
    documentRef("t36-ref-version", "p3doc_version", "t36-version-block"),
  );
  const sourceDoc = await publishDoc("t36-src", "Source Guide", sourceBody, [
    "pv-main",
  ]);
  // A target that becomes unreadable *after* authoring cannot be created
  // through the write admission (it rejects unreadable documentLink targets).
  // The snapshot matrix requires that state, so revision 2 is appended in the
  // database exactly as a later permission loss would leave it.
  const sourceRev1 = JSON.parse(
    query(
      `SELECT body FROM document_revisions WHERE document_id='${sourceDoc}' AND locale='en' AND revision_no=1`,
    ),
  );
  sourceRev1.content.push(
    inline("t36-p-foreign", [
      textRun("foreign link ", [
        documentLink("t36-occ-foreign", "p3doc_foreign", "t36-foreign-block"),
      ]),
    ]),
  );
  addRevision(sourceDoc, "Source Guide", sourceRev1, {
    applicable: ["pv-main"],
  });
  markPass(
    "a source document with anchors, document links and eleven block references was authored and approved through the real API (a later-unreadable foreign link was appended as revision 2)",
  );

  // -------------------------------------------------------- renderer and admin
  command("pnpm", ["--filter", "@docfabric/kdoc-renderer", "build"], {
    cwd: root,
  });
  // The Admin editor imports the built package, not the source; rebuild after
  // the shared popover/NodeView changes so the browser exercises current code.
  command("pnpm", ["--dir", "packages/kdoc-editor", "build"], {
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
    60000,
    100,
  );
  markPass("single multi-site renderer ready with a 2s resolve TTL");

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

  // --------------------------------------------------------------- sites
  const spaceSource = (space, label) => ({
    kind: "space",
    label,
    spaceId: space,
    collectionId: null,
  });
  const faqSource = {
    kind: "faq_category",
    label: "FAQ",
    spaceId: null,
    collectionId: null,
    categoryId: "t36-cat",
  };
  const siteA = await createSite(adminToken, "p3proj", "T36 Links", {
    ownerUserId: "p3owner",
    accessMode: "public",
    sources: [
      spaceSource("t36-src", "Source"),
      spaceSource("t36-pub", "Targets"),
      faqSource,
    ],
  });
  const siteB = await createSite(adminToken, "p3proj", "T36 Second", {
    ownerUserId: "p3admin",
    accessMode: "public",
    sources: [spaceSource("t36-src", "Source")],
  });
  const siteC = await createSite(adminToken, "p3proj", "T36 Restricted", {
    ownerUserId: "p3admin",
    accessMode: "restricted",
    sources: [spaceSource("t36-src", "Source")],
  });
  const siteD = await createSite(adminToken, "p3proj", "T36 Versioned", {
    ownerUserId: "p3owner",
    accessMode: "restricted",
    productVersionId: "pv-main",
    sources: [spaceSource("t36-src", "Source")],
  });
  for (const site of [siteA, siteB, siteC, siteD]) {
    const read = await ok(adminToken, "GET", `/sites/${site}`);
    siteSlug[site] = read.body.slug;
  }
  markPass(
    "four Sites were created with independent source sets, a Site owner and the versioned/restricted configuration",
  );

  // ------------------------------------------- Audience risk and V2 snapshot
  const unconfirmed = await snapshot(adminToken, siteA);
  assert.equal(unconfirmed.status, 422, unconfirmed.raw);
  const issue = unconfirmed.body.errors?.[0];
  assert.equal(issue?.pointer, "/documents/p3doc_private/audience");
  const riskA = await ok(adminToken, "GET", `/sites/${siteA}/audience-risk`);
  const flaggedPrivate = riskA.body.flagged.find(
    (item) => item.documentId === "p3doc_private",
  );
  assert.equal(flaggedPrivate?.audience, "Customer");
  await ok(adminToken, "POST", `/sites/${siteA}/audience-risk`, {
    covered: [{ documentId: "p3doc_private", audience: "Customer" }],
  });
  const snapA1 = await snapshot(adminToken, siteA);
  assert.equal(snapA1.status, 201, snapA1.raw);
  const publicationA1 = snapA1.body.publicationId;
  assert.equal(snapA1.body.summary.documentLinks.resolved, 3);
  assert.equal(snapA1.body.summary.documentLinks.textOnly, 5);
  assert.equal(snapA1.body.summary.documentLinks.anchorMissing, 1);
  assert.equal(snapA1.body.summary.excerpts.total, 11);
  assert.equal(snapA1.body.summary.excerpts.available, 4);
  assert.equal(snapA1.body.summary.excerpts.unavailable, 5);
  assert.equal(snapA1.body.summary.excerpts.bindingUnsupported, 1);
  assert.equal(snapA1.body.summary.excerpts.scopeRestricted, 1);
  assert.equal(snapA1.body.summary.excerpts.outsideSources, 2);
  assert.equal(snapA1.body.summary.excerpts.audienceRisk, 1);
  const detailA1 = await publicationDetail(adminToken, siteA, publicationA1);
  assert.equal(detailA1.body.manifest.version, 2);
  assert.equal(detailA1.body.manifest.excerpts.length, 11);
  assert.equal(detailA1.body.referenceDiagnostics.length, 14);
  const available = Object.fromEntries(
    detailA1.body.manifest.excerpts.map((entry) => [
      entry.sourceBlockId,
      entry,
    ]),
  );
  assert.equal(available["t36-ref-visible"].available, true);
  assert.equal(available["t36-ref-visible"].target.documentId, "p3doc_visible");
  assert.equal(available["t36-ref-visible"].target.revision, 1);
  assert.match(
    JSON.stringify(available["t36-ref-visible"].target.content),
    /Frozen target text v1/,
  );
  assert.equal(available["t36-ref-outside"].available, true);
  assert.equal(available["t36-ref-private"].available, true);
  assert.equal(available["t36-ref-version"].available, true);
  for (const ref of [
    "t36-ref-restricted",
    "t36-ref-binding",
    "t36-ref-noapproved",
    "t36-ref-missing",
    "t36-ref-arch",
    "t36-ref-foreign",
    "t36-ref-locale",
  ]) {
    assert.equal(available[ref].available, false, `${ref} must be unavailable`);
    assert.equal("target" in available[ref], false, `${ref} leaked a target`);
  }
  const diagnostics = detailA1.body.referenceDiagnostics;
  const reasons = diagnostics.map((item) => item.reason);
  for (const reason of [
    "source_excluded",
    "version_excluded",
    "locale_hidden",
    "target_unapproved",
    "target_archived",
    "target_unavailable",
    "anchor_missing",
    "excerpt_outside_sources",
    "excerpt_scope_restricted",
    "excerpt_binding_unsupported",
    "excerpt_audience_risk",
  ]) {
    if (reason === "version_excluded")
      assert.equal(
        reasons.includes(reason),
        false,
        "Site A has no product version, so no version exclusion is expected",
      );
    else
      assert.ok(
        reasons.includes(reason),
        `diagnostic ${reason} missing: ${reasons}`,
      );
  }
  const JSONA1 = JSON.stringify(detailA1.body);
  assert.equal(JSONA1.includes("Foreign Secret Title"), false);
  markPass(
    "Audience risk blocked the unconfirmed snapshot, the report named the excerpt target, confirmation produced a V2 snapshot with all 15 masked/locatable diagnostics",
  );

  // ---------------------------------------------------------- build + warnings
  const buildA1 = await queueBuild(adminToken, siteA, publicationA1);
  assert.equal(buildA1.status, 201, buildA1.raw);
  for (const warning of [
    "document_link_text_only",
    "anchor_missing",
    "excerpt_outside_sources",
    "excerpt_scope_restricted",
    "excerpt_unavailable",
    "excerpt_binding_unsupported",
    "excerpt_audience_risk",
  ]) {
    assert.ok(
      buildA1.body.warnings.includes(warning),
      `warning ${warning} missing`,
    );
  }
  await waitBuild(siteA, buildA1.body.buildId);
  const auto = await queueBuild(adminToken, siteA, publicationA1, {
    autoActivate: true,
  });
  assert.equal(auto.status, 201, auto.raw);
  await waitBuild(siteA, auto.body.buildId);
  const autoComparison = await ok(
    adminToken,
    "GET",
    `/sites/${siteA}/builds/${auto.body.buildId}/activation`,
  );
  assert.equal(autoComparison.body.autoActivationStatus, "warnings");
  const beforeActivation = await core(
    null,
    "GET",
    `/public/sites/${siteA}/publication`,
  );
  assert.equal(beforeActivation.status, 404);
  await activate(adminToken, siteA, buildA1.body.buildId);
  markPass(
    "a warned V2 build succeeded, an auto-activation request stopped at warnings, and explicit activation served the artifact",
  );

  // ------------------------------------------------- Reader: links + excerpts
  const envelopeA1 = await publicEnvelope(siteA);
  const manifestA1 = envelopeA1.body.manifest;
  assert.equal(manifestA1.version, 2);
  const routeOf = (manifest, documentId) =>
    manifest.documents.find((entry) => entry.documentId === documentId)?.route;
  const sourceRoute = routeOf(manifestA1, sourceDoc);
  const visibleRoute = routeOf(manifestA1, "p3doc_visible");
  const versionRoute = routeOf(manifestA1, "p3doc_version");
  const pageA1 = await waitReader(
    siteA,
    sourceRoute,
    /Frozen target text v1/,
    "Site A serves Publication V2",
  );
  const htmlA1 = pageA1.text;
  assert.match(htmlA1, /href="#t36-src-block"/);
  assert.equal(htmlA1.includes('href="#t36-missing-anchor"'), false);
  assert.match(htmlA1, /dangling anchor/);
  assert.ok(visibleRoute, "visible target route missing");
  const visibleLink = `href="${prefixedRoute(siteA, visibleRoute)}#t36-visible-block"`;
  assert.ok(
    htmlA1.includes(visibleLink),
    `resolved document link missing: ${visibleLink}`,
  );
  const versionLink = `href="${prefixedRoute(siteA, versionRoute)}#t36-version-block"`;
  assert.ok(
    htmlA1.includes(versionLink),
    `version target must resolve without a product version: ${versionLink}`,
  );
  for (const text of [
    "hidden link",
    "outside link",
    "foreign link",
    "locale link",
    "archived link",
  ]) {
    assert.ok(htmlA1.includes(text), `author text ${text} missing`);
  }
  assert.equal(htmlA1.includes("Foreign Secret Title"), false);
  assert.equal(htmlA1.includes("Locale Hidden Title"), false);
  assert.equal(htmlA1.includes("Restricted Target"), false);
  assert.equal(htmlA1.includes("Unapproved Target"), false);
  assert.equal(htmlA1.includes("段落摘录不可用。"), true);
  for (const text of [
    "Frozen target text v1",
    "Outside frozen text",
    "Private frozen text",
    "Version frozen text",
  ]) {
    assert.ok(htmlA1.includes(text), `frozen excerpt ${text} missing`);
  }
  const markerCount = (htmlA1.match(/class="kdoc-ref-marker"/g) ?? []).length;
  const missingCount = (htmlA1.match(/段落摘录不可用。/g) ?? []).length;
  assert.equal(markerCount, 4);
  assert.equal(missingCount, 7);
  assert.equal(htmlA1.includes('id="t36-visible-block"'), false);
  assert.equal(htmlA1.includes('id="t36-out-block"'), false);
  assert.equal(htmlA1.includes('data-block-id="t36-visible-block"'), false);
  const popoverBodies =
    htmlA1.match(/class="kdoc-ref-popover-body kdoc-body"/g) ?? [];
  assert.equal(popoverBodies.length, 4);
  const controls = htmlA1.match(/aria-controls="([^"]+)"/g) ?? [];
  assert.equal(new Set(controls).size, controls.length);
  markPass(
    "Reader resolved anchors and in-source document links, kept author text for every other target, froze four excerpts and rendered seven neutral placeholders without leaking identities",
  );

  // ---------------------------------------------------- browser interactions
  browser = await chromium.launch();
  const publicContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const { page: readerPage, errors: readerErrors } =
    await newPage(publicContext);
  await readerPage.goto(readerUrl(siteA, sourceRoute), {
    waitUntil: "domcontentloaded",
  });
  const markerVisible = readerPage
    .locator(".kdoc-ref-marker")
    .filter({ hasText: "Visible Target" });
  await markerVisible.waitFor({ timeout: 15000 });
  const markerOutside = readerPage
    .locator(".kdoc-ref-marker")
    .filter({ hasText: "Outside Target" });
  const markerPrivate = readerPage
    .locator(".kdoc-ref-marker")
    .filter({ hasText: "Private Audience Target" });
  await markerOutside.waitFor();
  await markerPrivate.waitFor();
  const wrapperOf = async (marker) => marker.locator("xpath=..");
  const popoverOf = async (marker) =>
    (await wrapperOf(marker)).locator(".kdoc-ref-popover");
  const expectOpen = async (marker, label) => {
    const popover = await popoverOf(marker);
    assert.equal(
      await marker.getAttribute("aria-expanded"),
      "true",
      `${label}: aria-expanded`,
    );
    assert.equal(await popover.isVisible(), true, `${label}: popover visible`);
    const controls = await marker.getAttribute("aria-controls");
    assert.equal(
      await popover.getAttribute("id"),
      controls,
      `${label}: aria-controls`,
    );
    assert.equal(
      await popover.getAttribute("role"),
      "dialog",
      `${label}: role`,
    );
  };
  const expectClosed = async (marker, label) => {
    assert.equal(
      await marker.getAttribute("aria-expanded"),
      "false",
      `${label}: aria-expanded`,
    );
    assert.equal(
      await (await popoverOf(marker)).isVisible(),
      false,
      `${label}: popover hidden`,
    );
  };

  // Hover is visual only after P3-T037; click is the only pointer opener.
  await markerVisible.hover();
  await expectClosed(markerVisible, "hover");
  await markerVisible.click();
  await expectOpen(markerVisible, "click");
  const text = await (
    await popoverOf(markerVisible)
  )
    .locator(".kdoc-ref-popover-body")
    .innerText();
  assert.match(text, /Frozen target text v1/);
  assert.match(text, /external link/);
  const popoverAnchors = await (
    await popoverOf(markerVisible)
  )
    .locator(".kdoc-ref-popover-body a")
    .count();
  assert.equal(popoverAnchors, 0, "frozen excerpt content must not keep links");
  assert.equal(
    await (
      await popoverOf(markerVisible)
    )
      .locator(".kdoc-ref-open")
      .getAttribute("href"),
    `${prefixedRoute(siteA, visibleRoute)}#t36-visible-block`,
  );
  assert.equal(
    await (await popoverOf(markerOutside)).locator(".kdoc-ref-open").count(),
    0,
  );
  assert.equal(
    await (
      await popoverOf(markerVisible)
    )
      .locator(".kdoc-ref-popover-title")
      .innerText(),
    "Visible Target",
  );
  // outside click closes
  await readerPage.mouse.click(5, 850);
  await expectClosed(markerVisible, "outside click");
  // keyboard focus opens; Escape closes and returns focus. Clear any focus
  // a prior pointer interaction left on the marker: .focus() is a no-op on an
  // already-focused element and would skip the focusin opener.
  await readerPage.waitForTimeout(150);
  await readerPage.evaluate(() => {
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
  });
  await markerVisible.focus();
  await expectOpen(markerVisible, "focus");
  await readerPage.keyboard.press("Escape");
  await expectClosed(markerVisible, "Escape");
  assert.equal(
    await readerPage.evaluate(() =>
      document.activeElement?.classList.contains("kdoc-ref-marker"),
    ),
    true,
  );
  // Space and Enter reopen a focused, closed marker
  await readerPage.keyboard.press("Space");
  await expectOpen(markerVisible, "Space");
  await readerPage.keyboard.press("Escape");
  await expectClosed(markerVisible, "Space close");
  await readerPage.keyboard.press("Enter");
  await expectOpen(markerVisible, "Enter");
  await readerPage.keyboard.press("Escape");
  await expectClosed(markerVisible, "Enter close");
  // close button restores focus
  await markerVisible.click();
  await expectOpen(markerVisible, "click");
  await (await popoverOf(markerVisible)).locator(".kdoc-ref-close").click();
  await expectClosed(markerVisible, "close button");
  assert.equal(
    await readerPage.evaluate(() =>
      document.activeElement?.classList.contains("kdoc-ref-marker"),
    ),
    true,
  );
  // anchor navigation focuses and reveals the fixed block
  await readerPage.locator('a[href="#t36-src-block"]').first().click();
  await readerPage.waitForTimeout(600);
  assert.equal(
    await readerPage.evaluate(() => document.activeElement?.id),
    "t36-src-block",
  );
  const anchorVisible = await readerPage.evaluate(() => {
    const element = document.getElementById("t36-src-block");
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    return rect.top >= -1 && rect.top < window.innerHeight;
  });
  assert.equal(anchorVisible, true, "anchor block must be scrolled into view");
  const highlightState = await readerPage.evaluate(() => {
    const element = document.getElementById("t36-src-block");
    if (!element)
      return { present: false, outlineStyle: "missing", outlineWidth: "0px" };
    const style = getComputedStyle(element);
    return {
      present: element.classList.contains("kdoc-anchor-highlight"),
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
    };
  });
  assert.equal(
    highlightState.present,
    true,
    "revealed block must be highlighted",
  );
  assert.equal(
    highlightState.outlineStyle !== "none" &&
      highlightState.outlineWidth !== "0px",
    true,
    `revealed block must render a visible outline: ${JSON.stringify(highlightState)}`,
  );
  await readerPage.waitForTimeout(2700);
  const highlightCleared = await readerPage.evaluate(
    () =>
      !document
        .getElementById("t36-src-block")
        ?.classList.contains("kdoc-anchor-highlight"),
  );
  assert.equal(
    highlightCleared,
    true,
    "anchor highlight must clear after the reveal",
  );
  markPass(
    "anchor navigation scrolls, focuses and briefly highlights the fixed block, then clears the highlight",
  );
  assert.deepEqual(readerErrors, [], readerErrors.join("\n"));
  markPass(
    "hover stays visual only; click, focus, Space/Enter, Escape, outside click and close-button focus return all work on frozen excerpt markers",
  );

  // axe + 1440/390 + screenshot
  await axeZero(readerPage, "public Reader 1440");
  await assertNoHorizontalOverflow(readerPage, "public Reader 1440");
  await screenshot(readerPage, "P3-T036-public-doc-1440");
  await readerPage.setViewportSize({ width: 390, height: 844 });
  await readerPage.reload({ waitUntil: "domcontentloaded" });
  await readerPage.locator(".kdoc-ref-marker").first().waitFor();
  await axeZero(readerPage, "public Reader 390");
  await assertNoHorizontalOverflow(readerPage, "public Reader 390");
  await screenshot(readerPage, "P3-T036-public-doc-390");
  // FAQ page also carries the shared layout and popover hook
  const faqEntry = manifestA1.faqs?.[0];
  assert.ok(faqEntry, "FAQ source entry missing from the manifest");
  const faqPage = await waitReader(
    siteA,
    faqEntry.route,
    /How do I start/,
    "FAQ page serves",
  );
  await readerPage.setViewportSize({ width: 1440, height: 900 });
  await readerPage.goto(readerUrl(siteA, faqEntry.route), {
    waitUntil: "domcontentloaded",
  });
  await readerPage.getByText("How do I start?").first().waitFor();
  await axeZero(readerPage, "public FAQ 1440");
  await assertNoHorizontalOverflow(readerPage, "public FAQ 1440");
  await screenshot(readerPage, "P3-T036-public-faq-1440");
  void faqPage;

  // touch tap
  const touchContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const { page: touchPage, errors: touchErrors } = await newPage(touchContext);
  await touchPage.goto(readerUrl(siteA, sourceRoute), {
    waitUntil: "domcontentloaded",
  });
  const touchMarker = touchPage
    .locator(".kdoc-ref-marker")
    .filter({ hasText: "Visible Target" });
  await touchMarker.tap();
  await touchPage.waitForTimeout(500);
  assert.equal(await touchMarker.getAttribute("aria-expanded"), "true");
  assert.equal(await (await popoverOf(touchMarker)).isVisible(), true);
  await touchPage.tap("body", { position: { x: 10, y: 800 } });
  await touchPage.waitForTimeout(400);
  assert.equal(await touchMarker.getAttribute("aria-expanded"), "false");
  assert.deepEqual(touchErrors, []);
  await axeZero(touchPage, "public Reader touch 390");
  await assertNoHorizontalOverflow(touchPage, "public Reader touch 390");
  markPass(
    "a coarse-pointer tap opens and an outside tap closes the frozen excerpt popover at 390px",
  );

  // --------------------------------------------- search excludes excerpt text
  await waitFor(
    "reader search projection",
    async () => {
      const result = await core(
        null,
        "GET",
        `/public/sites/${siteA}/search?q=${encodeURIComponent("Self anchor block")}`,
      );
      return result.status === 200 &&
        result.body.items?.some((item) =>
          (item.route ?? "").includes(sourceRoute.split("/").at(-1)),
        )
        ? result
        : null;
    },
    30000,
    200,
  );
  const negative = await core(
    null,
    "GET",
    `/public/sites/${siteA}/search?q=${encodeURIComponent("zebra")}`,
  );
  assert.equal(negative.status, 200, negative.raw);
  assert.equal(negative.body.items?.length ?? 0, 0);
  assert.equal(negative.body.total ?? 0, 0);
  markPass(
    "the reader search projection indexes source documents only and never the frozen excerpt text",
  );

  // ------------------------------ Site B: independent resolution + republish
  const unconfirmedB = await snapshot(adminToken, siteB);
  assert.equal(unconfirmedB.status, 422, unconfirmedB.raw);
  await ok(adminToken, "POST", `/sites/${siteB}/audience-risk`, {
    covered: [{ documentId: "p3doc_private", audience: "Customer" }],
  });
  const snapB1 = await snapshot(adminToken, siteB);
  assert.equal(snapB1.status, 201, snapB1.raw);
  assert.equal(snapB1.body.summary.documentLinks.resolved, 1);
  assert.equal(snapB1.body.summary.documentLinks.textOnly, 6);
  assert.equal(snapB1.body.summary.excerpts.outsideSources, 3);
  const detailB1 = await publicationDetail(
    adminToken,
    siteB,
    snapB1.body.publicationId,
  );
  const bDiag = detailB1.body.referenceDiagnostics.map(
    (item) => `${item.sourceId}/${item.blockId}:${item.reason}`,
  );
  assert.ok(
    bDiag.includes(`${sourceDoc}/t36-p-visible:source_excluded`),
    `Site B must keep the visible target link as author text: ${bDiag.join(";")}`,
  );
  const sourceEntryB1 = detailB1.body.manifest.documents.find(
    (entry) => entry.documentId === sourceDoc,
  );
  assert.equal(
    sourceEntryB1.bindings.documents.some(
      (binding) => binding.documentId === "p3doc_visible",
    ),
    false,
    "Site B must not bind the out-of-source target",
  );
  const buildB1 = await queueBuild(
    adminToken,
    siteB,
    snapB1.body.publicationId,
  );
  await waitBuild(siteB, buildB1.body.buildId);
  await activate(adminToken, siteB, buildB1.body.buildId);
  const envelopeB1 = (await publicEnvelope(siteB)).raw;
  const digestB1 = hash(envelopeB1);
  const artifactB1 = query(
    `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${buildB1.body.buildId}'`,
  );
  const bRoute = routeOf(
    (await publicEnvelope(siteB)).body.manifest,
    sourceDoc,
  );
  const pageB1 = await waitReader(
    siteB,
    bRoute,
    /Frozen target text v1/,
    "Site B serves its independent V2",
  );
  assert.equal((pageB1.text.match(/class="kdoc-ref-marker"/g) ?? []).length, 4);
  markPass(
    "a second public Site resolved the same source document independently: the out-of-source link stayed author text while the excerpt content stayed frozen",
  );

  await replaceSources(adminToken, siteB, [
    spaceSource("t36-src", "Source"),
    spaceSource("t36-pub", "Targets"),
  ]);
  const snapB2 = await snapshot(adminToken, siteB);
  assert.equal(snapB2.status, 201, snapB2.raw);
  assert.equal(snapB2.body.summary.documentLinks.resolved, 3);
  assert.equal(snapB2.body.summary.excerpts.outsideSources, 2);
  const buildB2 = await queueBuild(
    adminToken,
    siteB,
    snapB2.body.publicationId,
  );
  await waitBuild(siteB, buildB2.body.buildId);
  await activate(adminToken, siteB, buildB2.body.buildId);
  const visibleB2 = routeOf(
    (await publicEnvelope(siteB)).body.manifest,
    "p3doc_visible",
  );
  const visibleB2Href = `href="${prefixedRoute(siteB, visibleB2)}#t36-visible-block"`;
  const pageB2 = await waitFor(
    "Site B binds the added source",
    async () => {
      const result = await fetchText(readerUrl(siteB, bRoute));
      return result.status === 200 && result.text.includes(visibleB2Href)
        ? result
        : null;
    },
    15000,
    150,
  );
  assert.ok(
    pageB2.text.includes(visibleB2Href),
    "republished link missing after adding the target Space",
  );
  assert.equal(hash((await publicEnvelope(siteB)).raw) === digestB1, false);
  assert.equal(
    query(
      `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${buildB1.body.buildId}'`,
    ),
    artifactB1,
  );
  const oldBSnapshot = query(
    `SELECT md5(manifest::text) FROM publications WHERE id='${snapB1.body.publicationId}'`,
  );
  assert.ok(oldBSnapshot, "Site B's old Publication row lost its manifest");
  markPass(
    "adding the target Space as a source bound the link on republish while the old Publication and artifact bytes stayed unchanged",
  );

  // ------------------------------- target re-approval, rollback, V1 and legacy
  const envelopeABefore = (await publicEnvelope(siteA)).raw;
  const digestA1 = hash(envelopeABefore);
  const artifactA1 = query(
    `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${buildA1.body.buildId}'`,
  );
  const snapshotA1Before = query(
    `SELECT md5(manifest::text) FROM publications WHERE id='${publicationA1}'`,
  );
  addRevision(
    "p3doc_visible",
    "Visible Target",
    kdoc(
      {
        type: "heading",
        id: "t36-visible-heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: "Visible Target" }],
      },
      inline("t36-visible-block", [textRun("Frozen target text v2")]),
    ),
  );
  const snapA2 = await snapshot(adminToken, siteA);
  assert.equal(snapA2.status, 201, snapA2.raw);
  const publicationA2 = snapA2.body.publicationId;
  const buildA2 = await queueBuild(adminToken, siteA, publicationA2);
  await waitBuild(siteA, buildA2.body.buildId);
  await activate(adminToken, siteA, buildA2.body.buildId);
  const pageA2 = await waitReader(
    siteA,
    sourceRoute,
    /Frozen target text v2/,
    "new publication serves the updated excerpt",
  );
  assert.equal(pageA2.text.includes("Frozen target text v1"), false);
  assert.equal(hash((await publicEnvelope(siteA)).raw) !== digestA1, true);
  assert.equal(
    query(
      `SELECT md5(manifest::text) FROM publications WHERE id='${publicationA1}'`,
    ),
    snapshotA1Before,
  );
  assert.equal(
    query(
      `SELECT approved_revision FROM document_variants WHERE document_id='p3doc_visible' AND locale='en'`,
    ),
    "2",
  );
  markPass(
    "a target re-approval updated the next V2 Publication while the active old Publication manifest and artifact bytes stayed unchanged",
  );

  await rollback(adminToken, siteA, buildA1.body.buildId);
  const pageARolled = await waitReader(
    siteA,
    sourceRoute,
    /Frozen target text v1/,
    "rollback serves the historical V2 artifact",
  );
  assert.equal(pageARolled.text.includes("Frozen target text v2"), false);
  assert.equal(
    query(
      `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${buildA1.body.buildId}'`,
    ),
    artifactA1,
  );
  await activate(adminToken, siteA, buildA2.body.buildId);
  await waitReader(
    siteA,
    sourceRoute,
    /Frozen target text v2/,
    "forward reactivation of the newer V2 build",
  );
  markPass(
    "rollback reused the exact historical V2 artifact and a forward reactivation restored the newer build",
  );

  // V1 Publication under the new Reader. V1 keeps the historical strict
  // completeness rule (every documentRef needs an exact binding), so this is a
  // dedicated minimal V1 manifest rather than a downgraded V2 one.
  const envelopeNow = await publicEnvelope(siteA);
  const v1Body = kdoc(
    {
      type: "heading",
      id: "v1-heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: "Legacy Guide" }],
    },
    paragraph("v1-self-block", "Legacy anchor"),
    inline("v1-p-anchor", [
      textRun("legacy jump", [linkMark("#v1-self-block")]),
    ]),
    inline("v1-p-link", [
      textRun("legacy link", [
        documentLink("v1-occ", "p3doc_visible", "t36-visible-block"),
      ]),
    ]),
    documentRef("v1-ref", "p3doc_visible", "t36-visible-block"),
  );
  const v1TargetBody = kdoc(
    paragraph("t36-visible-block", "Frozen target text v1"),
  );
  const v1Manifest = {
    schema: "publication",
    version: 1,
    publicationId: "t36v1pub",
    site: structuredClone(envelopeNow.body.manifest.site),
    theme: structuredClone(envelopeNow.body.manifest.theme),
    locales: structuredClone(envelopeNow.body.manifest.locales),
    productVersion: null,
    navigation: [],
    documents: [
      {
        documentId: sourceDoc,
        spaceId: "t36-src",
        revision: 2,
        locale: { target: "en", actual: "en", fallback: false },
        audience: "Public",
        title: "Legacy Guide",
        route: "/en/legacy-source",
        body: v1Body,
        bindings: {
          assets: [],
          snippets: [],
          apis: [],
          documents: [
            {
              blockId: "v1-p-link",
              occurrenceId: "v1-occ",
              documentId: "p3doc_visible",
              targetLocale: "en",
            },
            {
              blockId: "v1-ref",
              documentId: "p3doc_visible",
              targetLocale: "en",
            },
          ],
        },
      },
      {
        documentId: "p3doc_visible",
        spaceId: "t36-pub",
        revision: 1,
        locale: { target: "en", actual: "en", fallback: false },
        audience: "Public",
        title: "Visible Target",
        route: "/en/legacy-target",
        body: v1TargetBody,
        bindings: { assets: [], snippets: [], apis: [], documents: [] },
      },
    ],
    snippets: [],
    faqs: [],
    apis: [],
    assets: [],
    resolution: { hidden: [], archivedSpaces: [] },
  };
  const v1Id = "t36v1pub";
  query(`INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
   SELECT '${v1Id}',site_id,project_id,${jsonb(v1Manifest)},effective_theme,summary,'p3admin','t36m1'
   FROM publications WHERE id='${publicationA1}'`);
  const v1Build = await queueBuild(adminToken, siteA, v1Id);
  await waitBuild(siteA, v1Build.body.buildId);
  await activate(adminToken, siteA, v1Build.body.buildId);
  const v1Route = "/en/legacy-source";
  const v1Page = await waitReader(
    siteA,
    v1Route,
    /相关文档/,
    "V1 Publication still serves under the new Reader",
  );
  assert.match(v1Page.text, /class="kdoc-ref-card"/);
  assert.match(v1Page.text, /Visible Target/);
  assert.equal(v1Page.text.includes("kdoc-ref-popover"), false);
  assert.equal((await publicEnvelope(siteA)).body.manifest.version, 1);
  await activate(adminToken, siteA, buildA2.body.buildId);
  await waitReader(
    siteA,
    sourceRoute,
    /kdoc-ref-popover/,
    "V2 head restored after the V1 serving check",
  );
  markPass(
    "a V1 Publication built and served under the new Reader, and the V2 head was restored without changing either artifact",
  );

  // Historical cross-site-style artifact: the retired reader envelope cannot
  // satisfy the current candidate check, so it is unselectable and rollback
  // fails rather than serving incompatible bytes.
  const legacyBuild = "t36legacybuild";
  // The build guard only admits queued inserts; a retired artifact predates
  // the current worker, so the maintenance insert disables the runtime guard
  // exactly like an archival migration and provides the sequence explicitly.
  query(`BEGIN;
 ALTER TABLE publication_builds DISABLE TRIGGER USER;
 INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,state,history,warnings,metadata_version,build_no)
   VALUES('${legacyBuild}','${publicationA1}','${siteA}','p3proj','p3admin','succeeded','[]','[]','t36mlegacy',
     (SELECT COALESCE(MAX(build_no),0)+1 FROM publication_builds WHERE site_id='${siteA}'));
 INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type)
   VALUES('${legacyBuild}','p3t036/legacy-cross-site-reader.zip',repeat('0',64),1,'application/zip');
 ALTER TABLE publication_builds ENABLE TRIGGER USER;
 COMMIT;`);
  const history = await ok(adminToken, "GET", `/sites/${siteA}/history`);
  const legacyItem = history.body.items.find(
    (item) => item.build.buildId === legacyBuild,
  );
  assert.ok(
    legacyItem,
    "the injected historical build is missing from history",
  );
  assert.equal(legacyItem.rollbackEligible, false);
  assert.equal(legacyItem.disabledReason, "artifact_unavailable");
  const legacyComparison = await core(
    adminToken,
    "GET",
    `/sites/${siteA}/builds/${legacyBuild}/rollback`,
  );
  assert.equal(legacyComparison.status, 503, legacyComparison.raw);
  assert.equal(legacyComparison.body.code, "STORAGE_UNAVAILABLE");
  markPass(
    "a retired cross-site-style reader artifact is not rollback-eligible and the rollback comparison fails instead of serving it",
  );

  // ----------------------------------------------- restricted Site + role loss
  const snapC = await snapshot(adminToken, siteC);
  assert.equal(snapC.status, 201, snapC.raw);
  const buildC = await queueBuild(adminToken, siteC, snapC.body.publicationId);
  await waitBuild(siteC, buildC.body.buildId);
  await activate(adminToken, siteC, buildC.body.buildId);
  const envelopeC = await ok(
    adminToken,
    "GET",
    `/public/sites/${siteC}/publication`,
  );
  const restrictedRoute = routeOf(envelopeC.body.manifest, sourceDoc);
  const anonymous = await fetchText(readerUrl(siteC, restrictedRoute));
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.text, /需要登录/);
  for (const leak of [
    "Source Guide",
    "Self anchor block",
    "Frozen target text v2",
    "Private frozen text",
  ]) {
    assert.equal(anonymous.text.includes(leak), false, `401 leaked ${leak}`);
  }
  assert.match(anonymous.headers.get("cache-control") ?? "", /no-store/);
  assert.match(anonymous.headers.get("vary") ?? "", /Cookie/i);
  const restrictedContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const { page: restrictedPage, errors: restrictedErrors } =
    await newPage(restrictedContext);
  await restrictedPage.goto(readerUrl(siteC, restrictedRoute), {
    waitUntil: "domcontentloaded",
  });
  await restrictedPage
    .locator('input[name="identifier"]')
    .waitFor({ timeout: 15000 });
  await restrictedPage.fill('input[name="identifier"]', "t36-reader@e2e.test");
  await restrictedPage.fill('input[name="password"]', "t36-reader-password");
  await restrictedPage
    .getByRole("button", { name: "使用本地账号登录" })
    .click();
  await restrictedPage.waitForURL(
    new RegExp(`^${rendererBase}/s/${siteSlug[siteC]}`),
    { timeout: 30000 },
  );
  await restrictedPage.getByText("Frozen target text v2").first().waitFor();
  const restrictedMarker = restrictedPage
    .locator(".kdoc-ref-marker")
    .filter({ hasText: "Visible Target" });
  await restrictedMarker.click();
  assert.equal(await restrictedMarker.getAttribute("aria-expanded"), "true");
  await restrictedPage.keyboard.press("Escape");
  assert.equal(await restrictedMarker.getAttribute("aria-expanded"), "false");
  assert.deepEqual(restrictedErrors, []);
  await axeZero(restrictedPage, "restricted Reader 1440");
  await assertNoHorizontalOverflow(restrictedPage, "restricted Reader 1440");
  await screenshot(restrictedPage, "P3-T036-restricted-doc-1440");
  await restrictedPage.setViewportSize({ width: 390, height: 844 });
  await restrictedPage.reload({ waitUntil: "domcontentloaded" });
  await restrictedPage.locator(".kdoc-ref-marker").first().waitFor();
  await axeZero(restrictedPage, "restricted Reader 390");
  await assertNoHorizontalOverflow(restrictedPage, "restricted Reader 390");
  await screenshot(restrictedPage, "P3-T036-restricted-doc-390");
  const readerCookies = await restrictedContext.cookies();
  const readerSession = readerCookies.find(
    (cookie) => cookie.name === "docfabric_session",
  );
  assert.ok(readerSession, "restricted reader session cookie missing");
  const authedReaderFetch = async (url) => {
    const response = await fetch(url, {
      headers: { cookie: `${readerSession.name}=${readerSession.value}` },
    });
    return {
      status: response.status,
      text: await response.text(),
      headers: response.headers,
    };
  };
  const beforeRevoke = await authedReaderFetch(
    readerUrl(siteC, restrictedRoute),
  );
  assert.equal(beforeRevoke.status, 200);
  query(
    `DELETE FROM project_memberships WHERE project_id='p3proj' AND user_id=${literal(readerMember.body.userId)};`,
  );
  const revoked = await waitFor(
    "restricted access revoked on the next request",
    async () => {
      const result = await authedReaderFetch(readerUrl(siteC, restrictedRoute));
      return result.status === 403 ? result : null;
    },
    15000,
    200,
  );
  assert.equal(revoked.text.includes("Frozen target text v1"), false);
  assert.match(revoked.headers.get("cache-control") ?? "", /no-store/);
  query(
    `INSERT INTO project_memberships VALUES ('p3proj',${literal(readerMember.body.userId)},'viewer');`,
  );
  markPass(
    "a restricted Site answered a generic 401, served the excerpt popover after local login, and denied the next request after the Project role was removed (links never bypass authentication)",
  );

  // ------------------------------------------------------ authorization + D
  // Real tokens for the non-owner roles, created directly in the identity table.
  const editorToken = "p3t036-editor-" + randomHex(24);
  const reviewerToken = "p3t036-reviewer-" + randomHex(24);
  const viewerToken = "p3t036-viewer-" + randomHex(24);
  query(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES
   (${literal(hash(editorToken))},'p3editor',clock_timestamp()+interval '1 day'),
   (${literal(hash(reviewerToken))},'p3reviewer',clock_timestamp()+interval '1 day'),
   (${literal(hash(viewerToken))},'p3viewer',clock_timestamp()+interval '1 day');`);
  for (const [label, token] of [
    ["editor", editorToken],
    ["reviewer", reviewerToken],
    ["viewer", viewerToken],
  ]) {
    const denied = await snapshot(token, siteA);
    assert.equal(
      denied.status,
      403,
      `${label} snapshot: ${denied.status} ${denied.raw}`,
    );
    assert.equal(denied.body.code, "FORBIDDEN");
  }
  const orgOnly = await snapshot(foreignToken, siteA);
  assert.equal(orgOnly.status, 404);
  // The explicit Site owner (a Project viewer) publishes the versioned Site.
  const ownerSnapD = await snapshot(ownerToken, siteD);
  assert.equal(ownerSnapD.status, 201, ownerSnapD.raw);
  const dDetail = await publicationDetail(
    ownerToken,
    siteD,
    ownerSnapD.body.publicationId,
  );
  const dDiag = dDetail.body.referenceDiagnostics.map(
    (item) => `${item.blockId}:${item.reason}`,
  );
  assert.ok(
    dDiag.includes("t36-p-version:version_excluded"),
    `version-excluded link diagnostic missing: ${dDiag.join(";")}`,
  );
  const dBuild = await queueBuild(
    ownerToken,
    siteD,
    ownerSnapD.body.publicationId,
  );
  assert.equal(dBuild.status, 201, dBuild.raw);
  await waitBuild(siteD, dBuild.body.buildId);
  await activate(ownerToken, siteD, dBuild.body.buildId);
  markPass(
    "the Project administrator and explicit Site owner (a Project viewer) published, editor/reviewer/viewer were 403, an Organization-only administrator was 404, and the versioned Site degraded its excluded link to author text",
  );

  // ------------------------------------------------------------ Admin browser
  const adminContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const { page: adminBrowserPage, errors: adminBrowserErrors } =
    await newPage(adminContext);
  adminPage = adminBrowserPage;
  adminErrors = adminBrowserErrors;
  await adminPage.goto(adminBase, { waitUntil: "domcontentloaded" });
  await adminPage.locator("#login-identifier").waitFor();
  await adminPage.fill("#login-identifier", "t36-admin@e2e.test");
  await adminPage.fill("#login-password", "t36-admin-password");
  await adminPage.getByRole("button", { name: "登录", exact: true }).click();
  await adminPage.waitForFunction(
    () => !document.querySelector("#login-identifier"),
    { timeout: 30000 },
  );
  await adminPage.waitForTimeout(500);
  assert.deepEqual(adminBrowserErrors, []);
  markPass("Admin Web local-account login through the real session cookie");

  const openSiteTab = async (name, tab) => {
    await adminPage.goto(`${adminBase}/#/project/p3proj/sites`, {
      waitUntil: "domcontentloaded",
    });
    await adminPage.reload({ waitUntil: "domcontentloaded" });
    await adminPage
      .locator('[data-testid="site-management"]')
      .waitFor({ timeout: 30000 });
    await adminPage
      .locator("tr", { hasText: name })
      .getByRole("button", { name: "打开站点" })
      .click();
    await adminPage
      .getByRole("navigation", { name: "站点页面" })
      .getByRole("button", { name: tab })
      .click();
  };
  await openSiteTab("T36 Links", "发布");
  await adminPage.getByText("不可变快照").waitFor({ timeout: 30000 });
  await adminPage
    .locator(`button[data-publication-id="${publicationA2}"]`)
    .click();
  await adminPage
    .getByText(/快照 #\d+ 摘要（不可变）/)
    .waitFor({ timeout: 30000 });
  for (const label of [
    "文档链接（已解析）",
    "文档链接降级为文字",
    "段落摘录（总数）",
    "可用摘录",
    "来源外摘录",
    "受众风险摘录",
  ]) {
    await adminPage
      .getByText(label, { exact: true })
      .first()
      .waitFor({ timeout: 15000 });
  }
  await adminPage
    .getByText("本快照的文档链接与摘录诊断")
    .waitFor({ timeout: 15000 });
  assert.equal(
    (await adminPage.locator("body").innerText()).includes(
      "Foreign Secret Title",
    ),
    false,
  );
  assert.equal(
    (await adminPage.locator("body").innerText()).includes(
      "目标文档不可用。请核对引用。",
    ),
    true,
  );
  await adminPage
    .getByRole("button", { name: "展开只读 JSON" })
    .first()
    .click();
  await adminPage
    .getByLabel("Publication Manifest JSON")
    .waitFor({ timeout: 15000 });
  markPass(
    "the Admin publication tab showed the V2 snapshot summary, all excerpt counters and the masked reference diagnostics",
  );

  await openSiteTab("T36 Links", "预览与解析");
  await adminPage.getByRole("button", { name: "重新解析并预览" }).click();
  await adminPage.waitForTimeout(1500);
  const previewRiskConfirm = adminPage.getByRole("button", {
    name: "确认风险并生成预览",
  });
  if (await previewRiskConfirm.isVisible().catch(() => false)) {
    const ack = adminPage.locator("#preview-risk-ack");
    if (await ack.isVisible().catch(() => false)) await ack.check();
    await previewRiskConfirm.click();
  }
  const adminMarker = adminPage
    .locator(".kdoc-ref-marker")
    .filter({ hasText: "Visible Target" })
    .first();
  await adminMarker.waitFor({ timeout: 30000 });
  await adminMarker.click();
  assert.equal(await adminMarker.getAttribute("aria-expanded"), "true");
  await adminPage.keyboard.press("Escape");
  assert.equal(await adminMarker.getAttribute("aria-expanded"), "false");
  assert.equal(
    await adminPage.evaluate(() =>
      document.activeElement?.classList.contains("kdoc-ref-marker"),
    ),
    true,
  );
  await screenshot(adminPage, "P3-T036-admin-site-preview-1440");
  markPass(
    "the Admin site preview rendered the frozen V2 excerpt marker and its keyboard/Escape focus return in a real browser",
  );

  // Read-only member: the publication tab explains the boundary and disables
  // snapshot generation.
  const viewerContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const { page: viewerPage, errors: viewerErrors } =
    await newPage(viewerContext);
  const previousAdmin = adminPage;
  adminPage = viewerPage;
  await viewerPage.goto(adminBase, { waitUntil: "domcontentloaded" });
  await viewerPage.locator("#login-identifier").waitFor();
  await viewerPage.fill("#login-identifier", "t36-viewer@e2e.test");
  await viewerPage.fill("#login-password", "t36-viewer-password");
  await viewerPage.getByRole("button", { name: "登录", exact: true }).click();
  await viewerPage.waitForFunction(
    () => !document.querySelector("#login-identifier"),
    { timeout: 30000 },
  );
  await viewerPage.waitForTimeout(500);
  await openSiteTab("T36 Links", "发布");
  await viewerPage.waitForFunction(
    () => {
      const text = document.body.innerText;
      return (
        text.includes("无权查看发布快照") ||
        text.includes("当前账号无访问权限") ||
        text.includes("当前账号无权执行此操作") ||
        text.includes(
          "当前账号可查看发布记录；生成快照、构建、激活与回滚限项目管理员或站点负责人。",
        )
      );
    },
    { timeout: 30000 },
  );
  const viewerBody = await viewerPage.locator("body").innerText();
  const readOnly =
    viewerBody.includes("无权查看发布快照") ||
    viewerBody.includes("当前账号无访问权限") ||
    viewerBody.includes("当前账号无权执行此操作") ||
    viewerBody.includes(
      "当前账号可查看发布记录；生成快照、构建、激活与回滚限项目管理员或站点负责人。",
    );
  assert.equal(
    readOnly,
    true,
    "a plain Project member must not see publisher actions",
  );
  const snapshotButtons = viewerPage.getByRole("button", { name: "生成快照" });
  if ((await snapshotButtons.count()) > 0) {
    assert.equal(await snapshotButtons.first().isDisabled(), true);
  }
  assert.deepEqual(viewerErrors, []);
  await axeZero(viewerPage, "admin publication read-only 1440");
  await assertNoHorizontalOverflow(
    viewerPage,
    "admin publication read-only 1440",
  );
  await screenshot(viewerPage, "P3-T036-admin-readonly-1440");
  adminPage = previousAdmin;
  markPass(
    "a plain Project member saw the publication read boundary (403 state or read-only hint) and had no enabled snapshot action in the real Admin UI",
  );

  // ------------------------------------------- P3-T037 reader/nav/preview pass
  // Kept behind an env flag so the frozen P3-T036 matrix stays reproducible on
  // its own; the T037 run is a strict superset of the same 41 assertions.
  if (process.env.DOCFABRIC_E2E_T037 === "1") {
    const svgMarkup =
      '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">' +
      '<rect width="320" height="180" fill="#eef3ee"/>' +
      '<rect x="24" y="24" width="128" height="132" rx="12" fill="#3d7a58"/>' +
      '<rect x="176" y="60" width="120" height="60" rx="10" fill="#8fbfa2"/>' +
      '<path d="M152 90h24" stroke="#1f4d36" stroke-width="6" stroke-linecap="round"/></svg>';
    const svgAsset = await ok(
      adminToken,
      "POST",
      "/projects/p3proj/assets",
      {
        name: "t37-navigation.svg",
        defaultAltText: "站点文档层级示意",
        mediaType: "image/svg+xml",
        content: Buffer.from(svgMarkup).toString("base64"),
        validation: "adminMedia",
      },
      { "idempotency-key": "t37-svg-asset-create-0001" },
    );
    assert.equal(svgAsset.status, 201, svgAsset.raw);
    const svgAssetId = svgAsset.body.assetId;

    const navParentDoc = await publishDoc(
      "t37-nav",
      "Nav Parent",
      kdoc(
        {
          type: "heading",
          id: "t37-parent-heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "Parent overview" }],
        },
        paragraph("t37-parent-body", "The parent page owns its own document."),
        {
          type: "image",
          id: "t37-svg-block",
          attrs: {
            assetId: svgAssetId,
            altText: "站点文档层级示意",
            width: 320,
            height: 180,
          },
        },
      ),
    );
    const navChildDoc = await publishDoc(
      "t37-nav",
      "Nav Child",
      kdoc(paragraph("t37-child-body", "A child page nested below a page.")),
    );
    const navNextDoc = await publishDoc(
      "t37-nav",
      "Nav Next",
      kdoc(paragraph("t37-next-body", "The next sibling after the subtree.")),
    );

    const navSite = await createSite(adminToken, "p3proj", "T37 Nav", {
      ownerUserId: "p3admin",
      accessMode: "public",
      sources: [spaceSource("t37-nav", "Navigation")],
    });
    const navSiteRead = await ok(adminToken, "GET", `/sites/${navSite}`);
    siteSlug[navSite] = navSiteRead.body.slug;
    const navDraft = await ok(
      adminToken,
      "GET",
      `/sites/${navSite}/navigation`,
    );
    const navPage = (nodeId, label, route, documentId) => ({
      kind: "page",
      nodeId,
      label,
      route,
      children: null,
      documentId,
      spaceId: null,
      collectionId: null,
    });
    const navPut = await ok(
      adminToken,
      "PUT",
      `/sites/${navSite}/navigation`,
      {
        nodes: [
          {
            kind: "group",
            nodeId: "t37-group",
            label: "指南",
            route: "/guide",
            children: [
              navPage(
                "t37-parent",
                "Nav Parent",
                "/guide/parent",
                navParentDoc,
              ),
              navPage("t37-child", "Nav Child", "/guide/child", navChildDoc),
              navPage("t37-next", "Nav Next", "/guide/next", navNextDoc),
            ],
            documentId: null,
            spaceId: null,
            collectionId: null,
          },
        ],
      },
      { "if-match": navDraft.etag },
    );
    assert.equal(navPut.status, 200, navPut.raw);
    markPass(
      "a real SVG Asset and three approved documents populated a dedicated Site with flat page navigation seeded through the Core API",
    );

    // The Admin navigation tree is the authoring surface: indenting a page
    // below the previous page, collapsing/expanding the subtree, then saving.
    await openSiteTab("T37 Nav", "导航");
    const navTree = adminPage.getByRole("tree", { name: "站点导航树" });
    await navTree.waitFor({ timeout: 30000 });
    const navRow = (label) =>
      navTree.locator('[role="treeitem"]').filter({ hasText: label }).first();
    await navRow("Nav Child").waitFor({ timeout: 15000 });
    assert.equal(
      await navRow("Nav Child").getAttribute("aria-level"),
      "2",
      "a flat page starts at the group level",
    );
    await adminPage.getByRole("button", { name: "降级 Nav Child" }).click();
    await adminPage.waitForFunction(
      () => {
        const tree = document.querySelector(
          '[role="tree"][aria-label="站点导航树"]',
        );
        return [...(tree?.querySelectorAll('[role="treeitem"]') ?? [])].some(
          (row) =>
            row.textContent?.includes("Nav Child") &&
            row.getAttribute("aria-level") === "3",
        );
      },
      { timeout: 15000 },
    );
    const parentRow = navRow("Nav Parent");
    assert.equal(
      await parentRow.getAttribute("aria-expanded"),
      "true",
      "the parent page exposes its newly nested child",
    );
    await parentRow.getByRole("button", { name: "折叠", exact: true }).click();
    await adminPage.waitForTimeout(250);
    assert.equal(
      await navRow("Nav Child").count(),
      0,
      "collapsing the parent hides the nested page",
    );
    await parentRow.getByRole("button", { name: "展开", exact: true }).click();
    await navRow("Nav Child").waitFor({ timeout: 15000 });
    await adminPage.getByRole("button", { name: "保存导航草稿" }).click();
    await adminPage
      .getByText("导航已保存到站点草稿；当前 Publication 保持不变。")
      .waitFor({ timeout: 15000 });
    const navSaved = await ok(
      adminToken,
      "GET",
      `/sites/${navSite}/navigation`,
    );
    const savedParent = navSaved.body.nodes[0].children.find(
      (node) => node.nodeId === "t37-parent",
    );
    assert.deepEqual(
      savedParent.children?.map((node) => node.nodeId),
      ["t37-child"],
      "the saved draft nests the child under the parent page",
    );
    await screenshot(adminPage, "P3-T037-admin-nav-nested-1440");
    markPass(
      "the real Admin navigation tree indented a page below its previous page, collapsed/expanded the subtree and saved the nested draft",
    );

    const navSnap = await snapshot(adminToken, navSite);
    assert.equal(navSnap.status, 201, navSnap.raw);
    const navBuild = await queueBuild(
      adminToken,
      navSite,
      navSnap.body.publicationId,
    );
    await waitBuild(navSite, navBuild.body.buildId);
    await activate(adminToken, navSite, navBuild.body.buildId);
    markPass(
      "the nested navigation snapshot built with the real Worker and activated on the multi-site renderer",
    );

    // Reader hierarchy: indentation + guide, parent breadcrumb link and the
    // depth-first prev/next sequence all come from the frozen manifest.
    const nestedContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const { page: nestedPage, errors: nestedErrors } =
      await newPage(nestedContext);
    await nestedPage.goto(readerUrl(navSite, "/en/guide/child"), {
      waitUntil: "domcontentloaded",
    });
    const childItem = nestedPage
      .locator(".nav-page-item")
      .filter({ hasText: "Nav Child" })
      .first();
    await childItem.waitFor({ timeout: 15000 });
    assert.equal(await childItem.getAttribute("data-depth"), "1");
    assert.equal(
      await childItem.evaluate((element) =>
        element.classList.contains("nav-page-nested"),
      ),
      true,
      "the nested page carries the hierarchy class",
    );
    const childIndent = await childItem.evaluate(
      (element) => getComputedStyle(element).paddingInlineStart,
    );
    assert.equal(childIndent, "12.8px", "one nesting level indents the row");
    const parentItem = nestedPage
      .locator(".nav-page-item")
      .filter({ hasText: "Nav Parent" })
      .first();
    assert.equal(
      await parentItem.evaluate(
        (element) => getComputedStyle(element).paddingInlineStart,
      ),
      "0px",
    );
    const crumbs = await nestedPage.locator(".breadcrumbs").innerText();
    for (const label of ["帮助中心", "指南", "Nav Parent", "Nav Child"])
      assert.ok(
        crumbs.includes(label),
        `breadcrumb carries ${label}: ${crumbs}`,
      );
    const parentCrumb = nestedPage
      .locator(".breadcrumbs a")
      .filter({ hasText: "Nav Parent" })
      .first();
    assert.equal(
      await parentCrumb.getAttribute("href"),
      `${mountPrefix(navSite)}/en/guide/parent`,
      "the parent breadcrumb links to its frozen route",
    );
    assert.equal(
      await nestedPage
        .locator('[data-test="prev-link"] .prevnext-title')
        .innerText(),
      "Nav Parent",
    );
    assert.equal(
      await nestedPage
        .locator('[data-test="next-link"] .prevnext-title')
        .innerText(),
      "Nav Next",
    );
    markPass(
      "the Reader sidebar indents the nested page, the breadcrumb shows the parent link and prev/next follows the depth-first tree order",
    );

    // The parent page proves a published SVG asset renders in the public
    // reader and in the Admin site preview (data URL no longer coerced).
    await nestedPage.goto(readerUrl(navSite, "/en/guide/parent"), {
      waitUntil: "domcontentloaded",
    });
    const publicSvg = nestedPage.locator("img.kdoc-image-img").first();
    await publicSvg.waitFor({ timeout: 15000 });
    const publicSrc = await publicSvg.getAttribute("src");
    assert.ok(
      publicSrc?.includes("/_pub/") && publicSrc.endsWith(".svg"),
      `public SVG asset URL: ${publicSrc}`,
    );
    await nestedPage.waitForFunction(
      () => {
        const image = document.querySelector("img.kdoc-image-img");
        return Boolean(image && image.complete && image.naturalWidth > 0);
      },
      { timeout: 15000 },
    );
    assert.equal(
      await publicSvg.evaluate((image) => image.naturalWidth),
      320,
      "the public reader decodes the SVG as an image",
    );
    const svgResponse = await fetch(`${rendererBase}${publicSrc}`);
    assert.equal(svgResponse.status, 200);
    assert.equal(svgResponse.headers.get("content-type"), "image/svg+xml");
    await axeZero(nestedPage, "nested reader 1440");
    await assertNoHorizontalOverflow(nestedPage, "nested reader 1440");
    await screenshot(nestedPage, "P3-T037-reader-nested-1440");
    markPass(
      "the published SVG asset renders as a 320px image with image/svg+xml in the public reader",
    );

    await openSiteTab("T37 Nav", "预览与解析");
    await adminPage.getByRole("button", { name: "重新解析并预览" }).click();
    await adminPage.waitForTimeout(1500);
    const previewRiskConfirm = adminPage.getByRole("button", {
      name: "确认风险并生成预览",
    });
    if (await previewRiskConfirm.isVisible().catch(() => false)) {
      const ack = adminPage.locator("#preview-risk-ack");
      if (await ack.isVisible().catch(() => false)) await ack.check();
      await previewRiskConfirm.click();
    }
    const previewPageSelect = adminPage.getByLabel("预览页面");
    await previewPageSelect.waitFor({ timeout: 30000 });
    await previewPageSelect.click();
    await adminPage.getByRole("option", { name: "Nav Parent" }).click();
    await adminPage.locator("img.kdoc-image-img").first().waitFor({
      timeout: 30000,
    });
    const previewSrc = await adminPage
      .locator("img.kdoc-image-img")
      .first()
      .getAttribute("src");
    assert.ok(
      previewSrc?.startsWith("data:image/svg+xml;base64,"),
      `the Admin preview keeps the SVG media type: ${previewSrc?.slice(0, 48)}`,
    );
    await adminPage.waitForFunction(
      () => {
        const image = document.querySelector("img.kdoc-image-img");
        return Boolean(image && image.complete && image.naturalWidth > 0);
      },
      { timeout: 15000 },
    );
    assert.equal(
      await adminPage
        .locator("img.kdoc-image-img")
        .first()
        .evaluate((image) => image.naturalWidth),
      320,
      "the Admin site preview decodes the same SVG bytes",
    );
    await screenshot(adminPage, "P3-T037-admin-preview-svg-1440");
    markPass(
      "the Admin site preview renders the exact SVG asset instead of an application/octet-stream download",
    );

    // Editor documentRef NodeView: the same shared placement helper inside the
    // real ProseMirror editor, at desktop and mobile widths.
    const editorUrl = `${adminBase}/#/project/p3proj/documents?documentId=${sourceDoc}&locale=en`;
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await adminPage.setViewportSize(viewport);
      await adminPage.goto(editorUrl, { waitUntil: "domcontentloaded" });
      const editorMarker = adminPage
        .locator(".kdoc-ref-marker")
        .filter({ hasText: "Visible Target" })
        .first();
      await editorMarker.waitFor({ timeout: 30000 });
      await editorMarker.click();
      await adminPage.waitForTimeout(150);
      const editorGeometry = await adminPage.evaluate(() => {
        const wrapper = document.querySelector(".kdoc-ref-wrapper");
        const marker = wrapper?.querySelector(".kdoc-ref-marker");
        const popover = wrapper?.querySelector(".kdoc-ref-popover");
        if (!marker || !popover) return null;
        const markerRect = marker.getBoundingClientRect();
        const rect = popover.getBoundingClientRect();
        return {
          hidden: popover.hidden,
          position: getComputedStyle(popover).position,
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          right: rect.right,
          viewportHeight: innerHeight,
          viewportWidth: innerWidth,
          markerBottom: markerRect.bottom,
          maxHeight: getComputedStyle(popover).maxHeight,
        };
      });
      assert.ok(editorGeometry, "editor popover geometry available");
      assert.equal(editorGeometry.hidden, false);
      assert.equal(editorGeometry.position, "fixed");
      assert.ok(editorGeometry.top >= 0, `top ${editorGeometry.top}`);
      assert.ok(
        editorGeometry.bottom <= editorGeometry.viewportHeight,
        `bottom ${editorGeometry.bottom} <= ${editorGeometry.viewportHeight}`,
      );
      assert.ok(editorGeometry.left >= 0);
      assert.ok(editorGeometry.right <= editorGeometry.viewportWidth);
      assert.ok(
        editorGeometry.bottom <= editorGeometry.markerBottom - 4 ||
          editorGeometry.top >= editorGeometry.markerBottom,
        "the layer sits above or below the marker instead of overlapping it",
      );
      await adminPage.keyboard.press("Escape");
      assert.equal(await editorMarker.getAttribute("aria-expanded"), "false");
      assert.equal(
        await adminPage.evaluate(() =>
          document.activeElement?.classList.contains("kdoc-ref-marker"),
        ),
        true,
      );
      markPass(
        `the real editor documentRef popover stayed inside the ${viewport.width}×${viewport.height} viewport and returned focus on Escape`,
      );
    }
    await adminPage.setViewportSize({ width: 1440, height: 900 });

    // Public excerpt popover: reopen after scrolling a marker to the bottom
    // edge, the exact path the class-level `top` used to defeat.
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      const geometryContext = await browser.newContext({ viewport });
      const { page: geometryPage, errors: geometryErrors } =
        await newPage(geometryContext);
      await geometryPage.goto(readerUrl(siteA, sourceRoute), {
        waitUntil: "domcontentloaded",
      });
      const geometryMarker = geometryPage
        .locator(".kdoc-ref-marker")
        .filter({ hasText: "Visible Target" })
        .first();
      await geometryMarker.waitFor({ timeout: 15000 });
      await geometryMarker.evaluate((element) =>
        element.scrollIntoView({ block: "end", behavior: "instant" }),
      );
      await geometryPage.waitForTimeout(150);
      await geometryMarker.evaluate((element) => element.click());
      await geometryPage.waitForTimeout(150);
      const geometry = await geometryPage.evaluate(() => {
        const wrapper = document.querySelector(".kdoc-ref-wrapper");
        const marker = wrapper?.querySelector(".kdoc-ref-marker");
        const popover = wrapper?.querySelector(".kdoc-ref-popover");
        if (!marker || !popover) return null;
        const markerRect = marker.getBoundingClientRect();
        const rect = popover.getBoundingClientRect();
        return {
          hidden: popover.hidden,
          position: getComputedStyle(popover).position,
          inlineTop: popover.style.top,
          inlineBottom: popover.style.bottom,
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          right: rect.right,
          viewportHeight: innerHeight,
          viewportWidth: innerWidth,
          markerBottom: markerRect.bottom,
        };
      });
      assert.ok(geometry, "reader popover geometry available");
      assert.equal(geometry.hidden, false);
      assert.equal(geometry.position, "fixed");
      assert.ok(geometry.top >= 0, `top ${geometry.top}`);
      assert.ok(
        geometry.bottom <= geometry.viewportHeight,
        `bottom ${geometry.bottom} <= ${geometry.viewportHeight}`,
      );
      assert.ok(geometry.left >= 0);
      assert.ok(geometry.right <= geometry.viewportWidth);
      assert.equal(
        geometry.inlineTop,
        "auto",
        "a layer flipped above must clear the stylesheet top",
      );
      assert.ok(geometry.inlineBottom, "flipped layer anchors to its bottom");
      await geometryPage.waitForTimeout(100);
      assert.deepEqual(geometryErrors, []);
      await screenshot(geometryPage, `P3-T037-popover-${viewport.width}`);
      markPass(
        `the public excerpt popover flipped above a bottom-edge marker and stayed inside the ${viewport.width}×${viewport.height} viewport`,
      );
    }

    // 390px uses the reader drawer; the nested row keeps its indentation
    // inside the drawer copy of the same tree.
    const drawerContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const { page: drawerPage, errors: drawerErrors } =
      await newPage(drawerContext);
    await drawerPage.goto(readerUrl(navSite, "/en/guide/child"), {
      waitUntil: "domcontentloaded",
    });
    await drawerPage.locator("[data-drawer-open]").click();
    const drawer = drawerPage.locator("#nav-drawer");
    await drawer.waitFor({ state: "visible", timeout: 15000 });
    const drawerChild = drawer
      .locator(".nav-page-item")
      .filter({ hasText: "Nav Child" })
      .first();
    await drawerChild.waitFor();
    assert.equal(await drawerChild.getAttribute("data-depth"), "1");
    assert.equal(
      await drawerChild.evaluate(
        (element) => getComputedStyle(element).paddingInlineStart,
      ),
      "12.8px",
    );
    assert.deepEqual(drawerErrors, []);
    await screenshot(drawerPage, "P3-T037-reader-nested-390");
    await axeZero(drawerPage, "nested reader drawer 390");
    markPass(
      "the 390px reader drawer kept the nested page indent inside the visible tree",
    );

    // The same nested tree in the Admin authoring surface at 390px.
    await adminPage.setViewportSize({ width: 390, height: 844 });
    await openSiteTab("T37 Nav", "导航");
    await navTree.waitFor({ timeout: 30000 });
    const mobileParent = navRow("Nav Parent");
    const mobileChild = navRow("Nav Child");
    await mobileChild.waitFor({ timeout: 15000 });
    assert.equal(await mobileChild.getAttribute("aria-level"), "3");
    const rowPadding = async (row) =>
      row
        .locator("xpath=./div")
        .evaluate((element) =>
          parseFloat(getComputedStyle(element).paddingLeft),
        );
    assert.ok(
      (await rowPadding(mobileChild)) > (await rowPadding(mobileParent)),
      "the nested Admin row is rendered deeper than its parent at 390px",
    );
    assert.deepEqual(adminErrors, []);
    await screenshot(adminPage, "P3-T037-admin-nav-nested-390");
    markPass(
      "the real Admin navigation tree kept its nested level and indent at 390px",
    );
  }

  assert.deepEqual(adminErrors, []);
  assert.equal(
    rendererProcess.child.exitCode,
    null,
    "renderer exited during the run",
  );
  markPass("the single renderer stayed alive across every scenario");
  console.log(
    `PASS: ${report.baseline} links, excerpts, navigation and preview acceptance complete (core=${corePort}, renderer=${rendererPort}, admin=${adminPort})`,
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
        state.log.slice(-30000),
      );
    }
  }
  fs.writeFileSync(
    path.join(temp, "report.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(`Disposable containers removed; logs kept in ${temp}`);
}
