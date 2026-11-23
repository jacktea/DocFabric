// P2-T079 full-stack acceptance for the Space unified tree, duplication,
// multi-locale authoring, subtree publishing, and 0058 -> 0059 lossless upgrade.
//
// Disposable PostgreSQL + RustFS + Meilisearch, compiled real Go Core Server
// and Outbox Worker, ONE multi-site `apps/site-renderer` (2s resolve TTL), the
// real production Admin build served with a same-origin /api proxy, and
// Playwright Chromium + @axe-core/playwright.
//
// Covers:
//   - Empty DB (0001..0059) + 0058 -> 0059 lossless upgrade drill consumed by
//     the real Core Server runtime;
//   - Spec §6 T01..T08 end-to-end across Core API, Worker, Reader, Admin UI
//     at 1440x900 and 390x844 with 0 axe violations, 0 page errors, and 0
//     unverified checks.
// @ts-nocheck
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2-t079-"));
const evidenceRoot = path.join(root, "docs/issues/evidence");
const screenshotDir =
  process.env.DOCFABRIC_P2T079_SCREENSHOT_DIR ??
  path.join(evidenceRoot, "screenshots", "P2-T079");
const reportPath =
  process.env.DOCFABRIC_P2T079_REPORT_PATH ??
  path.join(evidenceRoot, "P2-T079-e2e-report.json");
fs.mkdirSync(screenshotDir, { recursive: true });
fs.mkdirSync(path.dirname(reportPath), { recursive: true });

const report = {
  startedAt: new Date().toISOString(),
  finishedAt: null,
  baseline: process.env.DOCFABRIC_E2E_BASELINE ?? "P2-T079",
  passes: [],
  unverified: [],
  screenshots: [],
  details: {},
};

const pg = `docfabric-p2t079-${process.pid}`;
const s3 = `${pg}-storage`;
const meili = `${pg}-meili`;
const upgradeDb = "p2t079_upgrade_drill";
const mainDb = "p2t079_acceptance";

const manifest = JSON.parse(
  fs.readFileSync(path.join(root, "backend/migrations/manifest.json"), "utf8"),
);
const meiliImage = (() => {
  const compose = fs.readFileSync(
    path.join(root, "deploy/compose.yaml"),
    "utf8",
  );
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin the Meilisearch image by digest");
  return match[1];
})();

const resolveGoBin = () => {
  const candidates = [
    "/Users/xiaogang/sdk/go1.25.5/bin/go",
    path.join(process.env.HOME ?? "", ".go/go1.25.5/bin/go"),
    path.join(process.env.HOME ?? "", "sdk/go1.25.5/bin/go"),
    "go",
  ];
  for (const candidate of candidates) {
    if (candidate === "go" || fs.existsSync(candidate)) return candidate;
  }
  return "go";
};
const goBin = resolveGoBin();
const goBinDir = goBin === "go" ? "" : path.dirname(goBin);
const basePathEnv = [
  goBinDir,
  "/Users/xiaogang/sdk/go1.25.5/bin",
  path.join(process.env.HOME ?? "", ".go/go1.25.5/bin"),
  process.env.PATH ?? "",
]
  .filter(Boolean)
  .join(":");

const children = [];
const processStates = [];
const servers = [];
let browser;

const command = (bin, args, options = {}) => {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    ...options,
    env: {
      ...process.env,
      PATH: basePathEnv,
      GOTOOLCHAIN: "local",
      ...(options.env ?? {}),
    },
  });
  assert.equal(
    result.status,
    0,
    `${bin} ${args.join(" ")} failed (exit ${result.status}):\n${result.stderr || result.stdout}`,
  );
  return result.stdout.trim();
};

const docker = (args, options = {}) => command("docker", args, options);

const queryDb = (dbName, sql) =>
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
      dbName,
    ],
    { input: sql },
  );

const query = (sql) => queryDb(mainDb, sql);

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

async function waitFor(label, condition, timeoutMs = 30000, intervalMs = 150) {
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
    env: {
      ...process.env,
      PATH: basePathEnv,
      GOTOOLCHAIN: "local",
      ...(options?.env ?? {}),
    },
  });
  children.push(child);
  const state = { label, child, log: "" };
  processStates.push(state);
  const append = (chunk) => {
    state.log += chunk;
    if (state.log.length > 40000) state.log = state.log.slice(-40000);
  };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  child.on("exit", (code) => {
    state.log += `\n[${label} exited ${code}]`;
  });
  return state;
}

async function stopProcess(state) {
  if (!state?.child || state.child.exitCode !== null) return;
  try {
    process.kill(-state.child.pid, "SIGTERM");
  } catch {
    /* already dead */
  }
  await Promise.race([once(state.child, "exit"), wait(4000)]).catch(() => {});
  if (state.child.exitCode === null) {
    try {
      process.kill(-state.child.pid, "SIGKILL");
    } catch {
      /* already dead */
    }
  }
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

let base = "";
let adminToken = "";
let editorToken = "";
let viewerToken = "";
let rendererBase = "";
let rendererPort = 0;
let rendererSecret = "";
let adminBase = "";
let siteSlug = {};

const coreBase = (port) => `http://127.0.0.1:${port}`;
const mountPrefix = (site) => `/s/${siteSlug[site]}`;
const prefixedRoute = (site, route) => `${mountPrefix(site)}${route}`;
const readerUrl = (site, route) =>
  `${rendererBase}${prefixedRoute(site, route)}`;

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
    `${method} ${route} -> ${result.status}: ${result.raw.slice(0, 600)}`,
  );
  return result;
}

const fetchText = async (url) => {
  const response = await fetch(url);
  return {
    status: response.status,
    text: await response.text(),
    headers: response.headers,
  };
};

async function waitReader(site, route, pattern, label, timeoutMs = 20000) {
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
  await page.waitForTimeout(350);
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

/* ---------------------------------------------------------------- KDoc / API helpers */

const paragraph = (id, text) => ({
  type: "paragraph",
  id,
  content: [{ type: "text", text }],
});
const heading = (id, level, text) => ({
  type: "heading",
  id,
  attrs: { level },
  content: [{ type: "text", text }],
});
const inline = (id, runs) => ({ type: "paragraph", id, content: runs });
const textRun = (text, marks = []) =>
  marks.length ? { type: "text", text, marks } : { type: "text", text };
const linkMark = (href) => ({ type: "link", attrs: { href } });
const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});

function collectKdocBlockIds(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.type !== "document" && typeof node.id === "string" && node.id) {
    out.push(node.id);
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) collectKdocBlockIds(child, out);
  }
  return out;
}

function collectKdocLinkHrefs(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node.marks)) {
    for (const m of node.marks) {
      if (m?.type === "link" && m.attrs?.href) out.push(m.attrs.href);
    }
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) collectKdocLinkHrefs(child, out);
  }
  return out;
}

async function createAndApproveDoc(spaceId, title, body, options = {}) {
  const locale = options.locale ?? "zh-CN";
  const created = await ok(adminToken, "POST", `/spaces/${spaceId}/documents`, {
    locale,
    title,
    audience: options.audience ?? "Public",
    body,
    ...(options.parentNodeId !== undefined
      ? { parentNodeId: options.parentNodeId }
      : {}),
    ...(options.position !== undefined ? { position: options.position } : {}),
    ...(options.slug ? { slug: options.slug } : {}),
  });
  const docId = created.body.documentId;
  if (options.approved === false) return docId;
  await approveLocale(docId, locale);
  return docId;
}

async function approveLocale(
  documentId,
  locale,
  reason = "P2-T079 acceptance",
) {
  const draft = await ok(
    adminToken,
    "GET",
    `/documents/${documentId}/draft?locale=${encodeURIComponent(locale)}`,
  );
  const frozen = await ok(
    adminToken,
    "POST",
    `/documents/${documentId}/revisions?locale=${encodeURIComponent(locale)}`,
    {
      expectedWorkingCopyVersion: draft.body.workingCopyVersion,
      expectedApprovedRevision: draft.body.approvedRevision,
    },
  );
  const editorial = await ok(
    adminToken,
    "GET",
    `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
  );
  await ok(
    adminToken,
    "POST",
    `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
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
    `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
  );
  await ok(
    adminToken,
    "POST",
    `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
    {
      action: "approve",
      revision: frozen.body.revision,
      expectedApprovedRevision: review.body.approvedRevision,
      reason,
    },
    { "if-match": review.etag },
  );
  return frozen.body.revision;
}

async function createSite(token, project, name, options = {}) {
  const created = await ok(token, "POST", `/projects/${project}/sites`, {
    name,
    template: "help-center",
    ownerUserId: options.ownerUserId,
  });
  const siteId = created.body.siteId;
  const read = await ok(token, "GET", `/sites/${siteId}`);
  const draft = read.body.draft;
  draft.enabledLocales = options.enabledLocales ?? ["zh-CN"];
  draft.defaultLocale = options.defaultLocale ?? draft.enabledLocales[0];
  draft.missingLocalePolicy = options.missingLocalePolicy ?? "hide";
  if (options.fallbackLocale !== undefined) {
    draft.fallbackLocale = options.fallbackLocale;
  }
  if (options.accessMode) draft.accessMode = options.accessMode;
  await ok(token, "PUT", `/sites/${siteId}/draft`, draft, {
    "if-match": read.etag,
  });
  if (options.sources) {
    const sources = await ok(token, "GET", `/sites/${siteId}/sources`);
    await ok(
      token,
      "PUT",
      `/sites/${siteId}/sources`,
      { sources: options.sources },
      { "if-match": sources.etag },
    );
  }
  const latest = await ok(token, "GET", `/sites/${siteId}`);
  siteSlug[siteId] = latest.body.slug;
  return siteId;
}

async function snapshotBuildActivate(token, siteId, autoActivate = false) {
  const snap = await ok(token, "POST", `/sites/${siteId}/publications`, {});
  const pubId = snap.body.publicationId;
  const build = autoActivate
    ? await ok(
        token,
        "POST",
        `/sites/${siteId}/publications/${pubId}/builds-with-activation`,
        { autoActivate: true, retryOf: null },
      )
    : await ok(token, "POST", `/sites/${siteId}/publications/${pubId}/builds`, {
        retryOf: null,
      });
  const buildId = build.body.buildId;
  const built = await waitFor(
    `build ${buildId}`,
    async () => {
      const detail = await ok(
        token,
        "GET",
        `/sites/${siteId}/builds/${buildId}`,
      );
      if (detail.body.state === "failed") {
        throw new Error(`build failed: ${JSON.stringify(detail.body)}`);
      }
      return detail.body.state === "succeeded" ? detail.body : null;
    },
    90000,
    200,
  );
  if (!autoActivate) {
    const comp = await ok(
      token,
      "GET",
      `/sites/${siteId}/builds/${buildId}/activation`,
    );
    await ok(token, "POST", `/sites/${siteId}/builds/${buildId}/activation`, {
      confirmed: true,
      comparisonToken: comp.body.comparisonToken,
    });
  }
  return { publicationId: pubId, buildId, build: built };
}

async function rollbackSite(token, siteId, buildId) {
  const comp = await ok(
    token,
    "GET",
    `/sites/${siteId}/builds/${buildId}/rollback`,
  );
  await ok(token, "POST", `/sites/${siteId}/builds/${buildId}/rollback`, {
    comparisonToken: comp.body.comparisonToken,
    confirmed: true,
    policyConfirmed: comp.body.policyChanged,
    reason: "P2-T079 subtree rollback regression",
  });
}

async function loginAdminUi(page, identifier, password) {
  await page.goto(adminBase, { waitUntil: "domcontentloaded" });
  await page.locator("#login-identifier").waitFor({ timeout: 30000 });
  await page.fill("#login-identifier", identifier);
  await page.fill("#login-password", password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.waitForFunction(
    () => !document.querySelector("#login-identifier"),
    { timeout: 30000 },
  );
  await page.waitForTimeout(300);
}

async function selectRadixOption(page, triggerLocator, optionMatcher) {
  await triggerLocator.click();
  const listbox = page.locator('[role="listbox"]').last();
  await listbox.waitFor({ timeout: 10000 });
  await listbox
    .locator('[role="option"]')
    .filter({ hasText: optionMatcher })
    .first()
    .click();
}

async function clickTreeMenuItem(page, nodeId, itemName) {
  await page.waitForTimeout(350);
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = page.locator(`[data-testid="tree-node-${nodeId}"]`);
    await row.waitFor({ state: "visible", timeout: 10000 });
    await row.scrollIntoViewIfNeeded();
    await row.hover();
    const trigger = page.locator(`[data-testid="tree-menu-${nodeId}"]`);
    await trigger.focus();
    if (attempt % 2 === 0) {
      await trigger.click();
    } else {
      await page.keyboard.press("Enter");
    }
    const menu = page.locator('[role="menu"]');
    const opened = await menu
      .waitFor({ state: "visible", timeout: 2500 })
      .then(() => true)
      .catch(() => false);
    if (opened) {
      await menu.getByRole("menuitem", { name: itemName }).click();
      return;
    }
    await page.waitForTimeout(300);
  }
  throw new Error(
    `Failed to open tree menu for ${nodeId} and click ${itemName}`,
  );
}

/* ------------------------------------------------------------------- main */

try {
  // Compile Core Server & Worker binaries once for clean startup
  const coreBin = path.join(temp, "docfabric-server");
  const workerBin = path.join(temp, "docfabric-worker");
  command(goBin, ["build", "-o", coreBin, "./cmd/server"], {
    cwd: path.join(root, "backend"),
  });
  command(goBin, ["build", "-o", workerBin, "./cmd/worker"], {
    cwd: path.join(root, "backend"),
  });
  markPass("compiled real Go Core Server and Worker binaries (Go 1.25.5)");

  // Build frontend/shared packages
  command("pnpm", ["--filter", "@docfabric/kdoc-renderer", "build"], {
    cwd: root,
  });
  command("pnpm", ["--dir", "packages/kdoc-editor", "build"], { cwd: root });
  command("pnpm", ["--dir", "apps/admin-web", "build"], { cwd: root });

  // Start disposable PostgreSQL, RustFS, Meilisearch
  docker([
    "run",
    "-d",
    "--name",
    pg,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    `POSTGRES_DB=${mainDb}`,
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
          mainDb,
          "-c",
          "SELECT 1",
        ],
        { stdio: "ignore" },
      ).status === 0,
    30000,
  );
  const pgPort = docker(["port", pg, "5432/tcp"]).split(":").at(-1);
  const object = await startObjectStorage(s3);
  const meiliKey = "p2t079-e2e-" + randomHex(12);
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

  rendererPort = await freePort();
  const corePort = await freePort();
  const adminPort = await freePort();
  base = coreBase(corePort);
  rendererBase = `http://127.0.0.1:${rendererPort}`;
  adminBase = `http://127.0.0.1:${adminPort}`;
  rendererSecret = "p2t079-e2e-secret-" + randomHex(8);

  const sharedEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGSSLMODE: "disable",
    ...object.env,
    DOCFABRIC_S3_BUCKET: "docfabric-p2t079",
    DOCFABRIC_S3_PREFIX: "p2t079/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
    DOCFABRIC_RENDERER_PUBLIC_URL: rendererBase,
    DOCFABRIC_RENDERER_INTERNAL_URL: rendererBase,
    DOCFABRIC_RENDERER_ROUTING_MODE: "path",
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
  };

  // =========================================================================
  // MODULE A: Empty DB (0001..0059) + 0058 -> 0059 Lossless Upgrade & Runtime
  // =========================================================================
  const allMigrations = loadMigrations();
  const upTo58 = allMigrations.filter((m) => m.version <= 58);
  assert.equal(allMigrations.at(-1)?.version, 59);
  assert.equal(upTo58.at(-1)?.version, 58);

  docker(["exec", pg, "createdb", "-U", "postgres", upgradeDb]);
  command(
    "docker",
    [
      "exec",
      "-i",
      pg,
      "psql",
      "-U",
      "postgres",
      "-XAt",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      upgradeDb,
    ],
    { input: migrationSQL(upTo58) },
  );

  const upgradeToken = "p2t079-upg-" + randomHex(20);
  const upgBody = kdoc(paragraph("b_upg_1", "Legacy upgraded body content"));
  queryDb(
    upgradeDb,
    `
    INSERT INTO organizations(id,name) VALUES ('org_upg','Upgrade Org');
    INSERT INTO users(id,display_name,email,username) VALUES ('u_upg','Upgrade Owner','upg@t079.test','upgadmin');
    INSERT INTO organization_memberships VALUES ('org_upg','u_upg','administrator');
    INSERT INTO identity_credentials(token_hash,user_id,expires_at)
      VALUES (${literal(hash(upgradeToken))},'u_upg',clock_timestamp()+interval '1 day');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('proj_upg','org_upg','Upgrade Project','zh-CN','upgm1');
    INSERT INTO project_memberships VALUES ('proj_upg','u_upg','administrator');
    INSERT INTO spaces(id,project_id,name,default_locale) VALUES ('sp_upg','proj_upg','Legacy Space','zh-CN');
    INSERT INTO collections(id,space_id,parent_id,name,slug,position,metadata_version) VALUES
      ('col_root','sp_upg',NULL,'引导目录','guide-root',1,'cv1'),
      ('col_child','sp_upg','col_root','安装子目录','install-child',1,'cv2'),
      ('col_second','sp_upg',NULL,'进阶目录','advanced-root',2,'cv3'),
      ('col_empty','sp_upg',NULL,'空遗留目录','empty-legacy',3,'cv4');
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES
      ('d_upg_primary','proj_upg','sp_upg','dm1','primary-doc'),
      ('d_upg_tie','proj_upg','sp_upg','dm2','tie-doc'),
      ('d_upg_root','proj_upg','sp_upg','dm3','root-doc'),
      ('d_upg_single','proj_upg','sp_upg','dm4','single-doc');
    INSERT INTO document_variants(document_id,locale,editorial_state) VALUES
      ('d_upg_primary','zh-CN','draft'),
      ('d_upg_tie','zh-CN','draft'),
      ('d_upg_root','zh-CN','draft'),
      ('d_upg_single','zh-CN','draft');
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
      ('d_upg_primary','zh-CN',1,'w1','主挂载文档','Public','[]',${jsonb(upgBody)}),
      ('d_upg_single','zh-CN',1,'w1','单挂载文档','Public','[]',${jsonb(upgBody)});
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES
      ('d_upg_primary','zh-CN','w1','主挂载文档','Public','[]',${jsonb(upgBody)}),
      ('d_upg_tie','zh-CN','w1','双次级挂载文档','Public','[]',${jsonb(upgBody)}),
      ('d_upg_root','zh-CN','w1','未挂载文档','Public','[]',${jsonb(upgBody)}),
      ('d_upg_single','zh-CN','w1','单挂载文档','Public','[]',${jsonb(upgBody)});
    UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('d_upg_primary','d_upg_single') AND locale='zh-CN';
    INSERT INTO collection_documents(space_id,collection_id,document_id,is_primary) VALUES
      ('sp_upg','col_root','d_upg_primary',false),
      ('sp_upg','col_child','d_upg_primary',true),
      ('sp_upg','col_second','d_upg_tie',false),
      ('sp_upg','col_root','d_upg_tie',false),
      ('sp_upg','col_root','d_upg_single',true);
    INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
      VALUES ('site_upg','proj_upg','org_upg','site-upg','u_upg','{"name":"Legacy Site","enabledLocales":["zh-CN"],"defaultLocale":"zh-CN","missingLocalePolicy":"hide","accessMode":"public"}'::jsonb,'sv1');
    INSERT INTO site_sources(site_id,sources,metadata_version) VALUES (
      'site_upg',
      '[{"kind":"space","label":"全部","spaceId":"sp_upg","collectionId":null},{"kind":"collection","label":"子目录","spaceId":"sp_upg","collectionId":"col_child"}]'::jsonb,
      'ssv1'
    );
    INSERT INTO site_navigation(site_id,nodes,metadata_version) VALUES (
      'site_upg',
      '[
        {"kind":"group","nodeId":"g_upg","label":"组","route":"/g","documentId":null,"spaceId":null,"collectionId":null,"children":[
          {"kind":"collection","nodeId":"nc_root","label":"根集合","route":"/g/root","children":null,"documentId":null,"spaceId":"sp_upg","collectionId":"col_root"}
        ]},
        {"kind":"page","nodeId":"p_upg","label":"独立页","route":"/p","documentId":"d_upg_root","spaceId":null,"collectionId":null,"children":[
          {"kind":"collection","nodeId":"nc_child","label":"子集合","route":"/p/child","children":null,"documentId":null,"spaceId":"sp_upg","collectionId":"col_child"}
        ]}
      ]'::jsonb,
      'snv1'
    );
  `,
  );

  const outboxBefore = queryDb(upgradeDb, "SELECT count(*) FROM outbox_events");
  const auditBefore = queryDb(
    upgradeDb,
    "SELECT count(*) FROM core_change_audit",
  );

  // Apply 0059 and replay once idempotently
  for (let i = 0; i < 2; i++) {
    command(
      "docker",
      [
        "exec",
        "-i",
        pg,
        "psql",
        "-U",
        "postgres",
        "-XAt",
        "-v",
        "ON_ERROR_STOP=on",
        "-d",
        upgradeDb,
      ],
      { input: migrationSQL(allMigrations) },
    );
  }

  assert.equal(
    queryDb(upgradeDb, "SELECT max(version) FROM schema_migrations"),
    "59",
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM outbox_events"),
    outboxBefore,
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM core_change_audit"),
    auditBefore,
  );
  assert.equal(
    queryDb(
      upgradeDb,
      `SELECT (SELECT count(*) FROM documents) = 4
          AND (SELECT count(*) FROM space_nodes WHERE kind='document') = 4
          AND to_regclass('public.collections') IS NULL
          AND to_regclass('public.collection_documents') IS NULL
          AND to_regclass('public.collection_create_requests') IS NULL
          AND to_regclass('public.collection_list_snapshots') IS NULL`,
    ),
    "t",
  );

  // Verify exact deterministic parent mapping & dense 1-based positions
  const upgNodesSummary = queryDb(
    upgradeDb,
    `SELECT string_agg(id||':'||kind||':'||coalesce(parent_node_id,'ROOT')||':'||position, ',' ORDER BY id COLLATE "C")
     FROM space_nodes WHERE space_id='sp_upg'`,
  );
  assert.equal(
    upgNodesSummary,
    "col_child:folder:col_root:1,col_empty:folder:ROOT:3,col_root:folder:ROOT:1,col_second:folder:ROOT:2,d_upg_primary:document:col_child:1,d_upg_root:document:ROOT:4,d_upg_single:document:col_root:2,d_upg_tie:document:col_root:3",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      `SELECT (sources->1->>'kind')||':'||(sources->1->>'rootNodeId')||':'||(sources->1 ? 'collectionId')
       FROM site_sources WHERE site_id='site_upg'`,
    ),
    "subtree:col_child:false",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      `SELECT (nodes->0->'children'->0->>'kind')||':'||(nodes->0->'children'->0->>'rootNodeId')||':'||(nodes->0->'children'->0 ? 'collectionId')
        ||'|'||(nodes->1->'children'->0->>'kind')||':'||(nodes->1->'children'->0->>'rootNodeId')||':'||(nodes->1->'children'->0 ? 'collectionId')
       FROM site_navigation WHERE site_id='site_upg'`,
    ),
    "subtree:col_root:false|subtree:col_child:false",
  );

  // Start temporary Core Server against upgraded 0058->0059 DB to prove runtime compatibility
  const upgCorePort = await freePort();
  const upgCoreState = startProcess("core-upgrade-probe", coreBin, [], {
    cwd: path.join(root, "backend"),
    env: {
      ...sharedEnv,
      PGDATABASE: upgradeDb,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${upgCorePort}`,
    },
  });
  await waitFor(
    "upgrade probe core ready",
    async () => {
      try {
        return (await fetch(`http://127.0.0.1:${upgCorePort}/readyz`)).ok;
      } catch {
        return false;
      }
    },
    30000,
    100,
  );
  base = coreBase(upgCorePort);
  const upgTree = await ok(
    upgradeToken,
    "GET",
    "/spaces/sp_upg/tree?locale=zh-CN",
  );
  assert.equal(upgTree.body.nodes.length, 8);
  const upgDoc = await ok(upgradeToken, "GET", "/documents/d_upg_primary");
  assert.equal(upgDoc.body.parentNodeId, "col_child");
  assert.deepEqual(
    upgDoc.body.ancestorPath.map((a) => a.nodeId),
    ["col_root", "col_child"],
  );
  const upgSources = await ok(upgradeToken, "GET", "/sites/site_upg/sources");
  assert.equal(upgSources.body.sources[1].kind, "subtree");
  assert.equal(upgSources.body.sources[1].rootNodeId, "col_child");
  const upgNav = await ok(upgradeToken, "GET", "/sites/site_upg/navigation");
  assert.equal(upgNav.body.nodes[0].children[0].kind, "subtree");
  assert.equal(upgNav.body.nodes[0].children[0].rootNodeId, "col_root");
  assert.equal(upgNav.body.nodes[1].children[0].kind, "subtree");
  assert.equal(upgNav.body.nodes[1].children[0].rootNodeId, "col_child");
  await stopProcess(upgCoreState);
  report.details.upgradeDrill = {
    sourceDb: upgradeDb,
    documentsBefore: 4,
    documentsAfter: 4,
    nodesAfter: 8,
    summary: upgNodesSummary,
  };
  markPass(
    "0058 -> 0059 lossless upgrade (nested folders, primary+tie placement, subtree sources/navigation, old tables dropped) verified and served by real Core runtime",
  );

  // =========================================================================
  // MODULE B: Fresh Empty DB (0001..0059) + Real Core/Worker/Renderer/Admin
  // =========================================================================
  command(
    "docker",
    [
      "exec",
      "-i",
      pg,
      "psql",
      "-U",
      "postgres",
      "-XAt",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      mainDb,
    ],
    { input: migrationSQL(allMigrations) },
  );
  assert.equal(query("SELECT max(version) FROM schema_migrations"), "59");
  assert.equal(
    query("SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
    "128",
  );
  assert.equal(
    query(
      `SELECT to_regclass('public.collections') IS NULL
          AND to_regclass('public.collection_documents') IS NULL
          AND to_regclass('public.collection_create_requests') IS NULL
          AND to_regclass('public.collection_list_snapshots') IS NULL`,
    ),
    "t",
  );
  markPass(
    "fresh empty PostgreSQL initialized with 0001..0059 (128 tables, zero legacy collection tables)",
  );

  base = coreBase(corePort);
  const env = { ...sharedEnv, PGDATABASE: mainDb };
  adminToken = "p2t079-admin-" + randomHex(24);
  editorToken = "p2t079-editor-" + randomHex(24);
  viewerToken = "p2t079-viewer-" + randomHex(24);

  query(`
    INSERT INTO organizations(id,name) VALUES ('org_t79','P2T079 Org');
    INSERT INTO users(id,display_name,email,username) VALUES
      ('u_admin','T79 Admin','admin@t079.test','t79admin'),
      ('u_editor','T79 Editor','editor@t079.test','t79editor'),
      ('u_viewer','T79 Viewer','viewer@t079.test','t79viewer');
    INSERT INTO organization_memberships VALUES
      ('org_t79','u_admin','administrator'),
      ('org_t79','u_editor','editor'),
      ('org_t79','u_viewer','viewer');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('proj_t79','org_t79','DocFabric Space Tree Acceptance','zh-CN','pt79m');
    INSERT INTO project_memberships VALUES
      ('proj_t79','u_admin','administrator'),
      ('proj_t79','u_editor','editor'),
      ('proj_t79','u_viewer','viewer');
    INSERT INTO project_versions(id,project_id,name,key,status,metadata_version) VALUES
      ('pv_t79_v1','proj_t79','v1.0','v1','active','pvm1');
    UPDATE projects SET default_product_version_id='pv_t79_v1' WHERE id='proj_t79';
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode) VALUES
      ('sp_main','proj_t79','核心知识空间','zh-CN','inherit'),
      ('sp_target','proj_t79','跨空间副本库','zh-CN','inherit'),
      ('sp_restricted','proj_t79','机密受限空间','zh-CN','restricted'),
      ('sp_archived','proj_t79','归档冻结空间','zh-CN','inherit');
    INSERT INTO space_role_grants(space_id,user_id,role)
      VALUES ('sp_restricted','u_admin','administrator');
    INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES
      (${literal(hash(adminToken))},'u_admin',clock_timestamp()+interval '1 day'),
      (${literal(hash(editorToken))},'u_editor',clock_timestamp()+interval '1 day'),
      (${literal(hash(viewerToken))},'u_viewer',clock_timestamp()+interval '1 day');
  `);

  // Set real passwords via member creation or credential update? Better: create
  // loginable local accounts via Core API after Core starts so password hashing
  // uses exact production argon2id/scrypt verifier.
  startProcess("core", coreBin, [], {
    cwd: path.join(root, "backend"),
    env: { ...env, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}` },
  });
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
  startProcess("worker", workerBin, [], {
    cwd: path.join(root, "backend"),
    env,
  });

  // Create browser-login local members through real Core API
  const adminMember = await ok(
    adminToken,
    "POST",
    "/organizations/org_t79/members",
    {
      email: "browser-admin@t079.test",
      displayName: "Browser Admin",
      initialPassword: "t79-admin-password",
      role: "administrator",
    },
  );
  const viewerMember = await ok(
    adminToken,
    "POST",
    "/organizations/org_t79/members",
    {
      email: "browser-viewer@t079.test",
      displayName: "Browser Viewer",
      initialPassword: "t79-viewer-password",
      role: "viewer",
    },
  );
  query(`
    UPDATE users SET must_change_password=false
      WHERE id IN (${literal(adminMember.body.userId)}, ${literal(viewerMember.body.userId)});
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('proj_t79',${literal(adminMember.body.userId)},'administrator'),
      ('proj_t79',${literal(viewerMember.body.userId)},'viewer');
  `);

  // Archive sp_archived after seeding 1 archived doc inside it
  const archivedDocId = await createAndApproveDoc(
    "sp_archived",
    "已归档空间文档",
    kdoc(paragraph("b_arch_space_1", "归档空间内的不可变正文")),
  );
  await ok(adminToken, "POST", "/spaces/sp_archived/archive");

  // Build & start single multi-site renderer
  command("pnpm", ["--dir", "apps/site-renderer", "build"], {
    cwd: root,
    env: {
      DOCFABRIC_CORE_URL: `${base}/api/v1`,
      DOCFABRIC_RENDERER_SECRET: rendererSecret,
      DOCFABRIC_RENDERER_CACHE_DIR: path.join(temp, "renderer-cache"),
      DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
    },
  });
  startProcess("renderer", process.execPath, ["dist/server/entry.mjs"], {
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
  });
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

  // Serve real production apps/admin-web/dist behind same-origin /api proxy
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
    "real Core Server, Outbox Worker, single multi-site Renderer, and production Admin Web proxy started",
  );

  // Launch Playwright Chromium
  browser = await chromium.launch({ headless: true });

  // =========================================================================
  // MODULE C: T01..T08 End-to-End Verification
  // =========================================================================

  // Pre-seed one clean site referencing folderC (created below) for NODE_IN_USE,
  // and let Admin browser drive T01 directly.
  const adminContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const { page: adminPage, errors: adminErrors } = await newPage(adminContext);
  await loginAdminUi(
    adminPage,
    "browser-admin@t079.test",
    "t79-admin-password",
  );

  // ------------------- T01 + T08 sidebar direct entry & downgrade check
  // a3788500 simplified the sidebar: the per-space entries (sidebar-space-*)
  // were merged into the single 知识空间 nav item (sidebar-nav-spaces); the
  // workspace is now reached through the space list row.
  await adminPage.goto(`${adminBase}/#/projects/proj_t79/overview`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage
    .locator('[data-testid="sidebar-nav-spaces"]')
    .waitFor({ timeout: 30000 });
  const sidebarNavText = await adminPage
    .getByRole("navigation", { name: "项目导航" })
    .innerText();
  assert.ok(
    sidebarNavText.includes("知识空间") && sidebarNavText.includes("全部文档"),
    `sidebar missing 知识空间/全部文档: ${sidebarNavText}`,
  );
  assert.equal(sidebarNavText.includes("Primary Collection"), false);

  await adminPage.locator('[data-testid="sidebar-nav-spaces"]').click();
  await adminPage
    .getByRole("button", { name: "核心知识空间", exact: true })
    .first()
    .click();
  await adminPage
    .locator('[data-testid="space-tree-panel"]')
    .waitFor({ timeout: 30000 });
  assert.ok(adminPage.url().includes("#/projects/proj_t79/spaces/sp_main"));

  // Create Folder A ("快速上手") via UI
  await adminPage.locator('[data-testid="tree-new-folder"]').click();
  await adminPage.fill("#create-folder-name", "快速上手");
  await adminPage.getByRole("button", { name: "创建文件夹" }).click();
  await adminPage
    .locator('[data-testid="space-folder-view"]')
    .waitFor({ timeout: 15000 });

  // Create Folder B ("待删空目录") via UI
  await adminPage.locator('[data-testid="tree-new-folder"]').click();
  await adminPage.fill("#create-folder-name", "待删空目录");
  await adminPage.getByRole("button", { name: "创建文件夹" }).click();
  await adminPage
    .locator('[data-testid="space-folder-view"]')
    .getByRole("heading", { name: "待删空目录" })
    .waitFor({ timeout: 15000 });

  // Create Folder C via API (will be referenced by a Site to verify 409 NODE_IN_USE)
  const folderCCreated = await ok(
    adminToken,
    "POST",
    "/spaces/sp_main/folders",
    {
      name: "站点占用空目录",
      slug: "in-use-empty",
    },
  );
  const folderCId = folderCCreated.body.nodeId;

  // Read tree to grab Folder A & Folder B IDs
  const tree1 = await ok(
    adminToken,
    "GET",
    "/spaces/sp_main/tree?locale=zh-CN",
  );
  const folderA = tree1.body.nodes.find((n) => n.name === "快速上手");
  const folderB = tree1.body.nodes.find((n) => n.name === "待删空目录");
  assert.ok(folderA && folderB, "UI created folders missing in Core tree");

  // Create Doc Root ("空间根文档") via UI
  await adminPage.locator('[data-testid="tree-new-document"]').click();
  await adminPage.fill("#doc-title-input", "空间根文档");
  await adminPage.waitForFunction(
    () => {
      const btn = [...document.querySelectorAll("button")].find(
        (el) => el.textContent?.trim() === "创建文档",
      );
      return Boolean(btn && !btn.disabled);
    },
    { timeout: 15000 },
  );
  await adminPage
    .getByRole("button", { name: "创建文档", exact: true })
    .click();
  await adminPage
    .locator('input[aria-label="文档标题"]')
    .waitFor({ timeout: 15000 });
  assert.equal(
    await adminPage.locator('input[aria-label="文档标题"]').inputValue(),
    "空间根文档",
  );

  // Refresh tree and verify Folder A -> Doc In Folder -> Sub-Document
  await adminPage
    .locator(
      `[data-testid="tree-node-${folderA.nodeId}"] button:has(.truncate)`,
    )
    .click();
  await adminPage
    .locator('[data-testid="space-folder-view"]')
    .getByRole("heading", { name: "快速上手" })
    .waitFor({ timeout: 15000 });

  // Create Doc inside Folder A via SpaceFolderView button "在此新建文档"
  await adminPage.getByRole("button", { name: "在此新建文档" }).first().click();
  await adminPage.fill("#doc-title-input", "父文档章节");
  await adminPage.waitForFunction(
    () => {
      const btn = [...document.querySelectorAll("button")].find(
        (el) => el.textContent?.trim() === "创建文档",
      );
      return Boolean(btn && !btn.disabled);
    },
    { timeout: 15000 },
  );
  await adminPage
    .getByRole("button", { name: "创建文档", exact: true })
    .click();
  await adminPage.waitForFunction(
    () =>
      document.querySelector('input[aria-label="文档标题"]')?.value ===
      "父文档章节",
    { timeout: 15000 },
  );

  const tree2 = await ok(
    adminToken,
    "GET",
    "/spaces/sp_main/tree?locale=zh-CN",
  );
  const docRoot = tree2.body.nodes.find((n) => n.displayTitle === "空间根文档");
  const docParent = tree2.body.nodes.find(
    (n) => n.displayTitle === "父文档章节",
  );
  assert.ok(docRoot && docParent);
  assert.equal(docParent.parentNodeId, folderA.nodeId);

  // Create Child Document directly under docParent via tree menu
  await clickTreeMenuItem(adminPage, docParent.nodeId, "新建子文档");
  await adminPage.fill("#doc-title-input", "子文档细则");
  await adminPage.waitForFunction(
    () => {
      const btn = [...document.querySelectorAll("button")].find(
        (el) => el.textContent?.trim() === "创建文档",
      );
      return Boolean(btn && !btn.disabled);
    },
    { timeout: 15000 },
  );
  await adminPage
    .getByRole("button", { name: "创建文档", exact: true })
    .click();
  await adminPage.waitForFunction(
    () =>
      document.querySelector('input[aria-label="文档标题"]')?.value ===
      "子文档细则",
    { timeout: 15000 },
  );

  const tree3 = await ok(
    adminToken,
    "GET",
    "/spaces/sp_main/tree?locale=zh-CN",
  );
  const docChild = tree3.body.nodes.find(
    (n) => n.displayTitle === "子文档细则",
  );
  assert.ok(docChild);
  assert.equal(docChild.parentNodeId, docParent.nodeId);

  // 1440px screenshot of Space Workspace with nested folder -> doc -> child doc
  await screenshot(adminPage, "P2-T079-space-workspace-doc-1440");

  // Pointer Drag-and-Drop: move docRoot inside docParent using real Playwright pointer dragTo
  const srcDragRow = adminPage.locator(
    `[data-testid="tree-node-${docRoot.nodeId}"] [draggable="true"]`,
  );
  const tgtDragRow = adminPage.locator(
    `[data-testid="tree-node-${docParent.nodeId}"] [draggable="true"]`,
  );
  const tgtBox = await tgtDragRow.boundingBox();
  assert.ok(tgtBox);
  await srcDragRow.dragTo(tgtDragRow, {
    targetPosition: { x: tgtBox.width / 2, y: tgtBox.height * 0.5 },
  });
  await waitFor(
    "drag move persisted in Core tree",
    async () => {
      const t = await ok(
        adminToken,
        "GET",
        "/spaces/sp_main/tree?locale=zh-CN",
      );
      const moved = t.body.nodes.find((n) => n.nodeId === docRoot.nodeId);
      return moved?.parentNodeId === docParent.nodeId ? t : null;
    },
    10000,
    150,
  );

  // Keyboard accessible menu operations: up / outdent
  await clickTreeMenuItem(adminPage, docRoot.nodeId, "上移");
  await waitFor(
    "keyboard menu move up persisted",
    async () => {
      const t = await ok(
        adminToken,
        "GET",
        "/spaces/sp_main/tree?locale=zh-CN",
      );
      const moved = t.body.nodes.find((n) => n.nodeId === docRoot.nodeId);
      return moved?.parentNodeId === docParent.nodeId && moved.position === 1
        ? t
        : null;
    },
    10000,
    150,
  );
  // Outdent back to folderA, then move back to Space root via "移动到…" modal
  await clickTreeMenuItem(adminPage, docRoot.nodeId, "提升一级");
  await waitFor(
    "keyboard menu outdent persisted",
    async () => {
      const t = await ok(
        adminToken,
        "GET",
        "/spaces/sp_main/tree?locale=zh-CN",
      );
      const moved = t.body.nodes.find((n) => n.nodeId === docRoot.nodeId);
      return moved?.parentNodeId === folderA.nodeId ? t : null;
    },
    10000,
    150,
  );

  // Forbid Folder under Document (API 422 + UI MoveModal filters out Document + Drag rejects inside)
  const folderUnderDocCreate = await core(
    adminToken,
    "POST",
    "/spaces/sp_main/folders",
    {
      name: "非法子目录",
      parentNodeId: docParent.nodeId,
    },
  );
  assert.equal(folderUnderDocCreate.status, 422);
  assert.equal(folderUnderDocCreate.body.errors?.[0]?.pointer, "/parentNodeId");

  const folderUnderDocPatch = await core(
    adminToken,
    "PATCH",
    `/spaces/sp_main/nodes/${folderB.nodeId}`,
    { parentNodeId: docParent.nodeId, position: 1 },
    { "if-match": folderB.etag },
  );
  assert.equal(folderUnderDocPatch.status, 422);
  assert.equal(folderUnderDocPatch.body.errors?.[0]?.pointer, "/parentNodeId");

  // Cycle rejection
  const folderA1Created = await ok(
    adminToken,
    "POST",
    "/spaces/sp_main/folders",
    {
      name: "子目录A1",
      parentNodeId: folderA.nodeId,
    },
  );
  const folderARefresh = (
    await ok(adminToken, "GET", "/spaces/sp_main/tree")
  ).body.nodes.find((n) => n.nodeId === folderA.nodeId);
  const cycleMove = await core(
    adminToken,
    "PATCH",
    `/spaces/sp_main/nodes/${folderA.nodeId}`,
    { parentNodeId: folderA1Created.body.nodeId, position: 1 },
    { "if-match": folderARefresh.etag },
  );
  assert.equal(cycleMove.status, 422);
  assert.equal(cycleMove.body.errors?.[0]?.pointer, "/parentNodeId");

  // UI MoveNodeModal on Folder B must NOT list any Document
  await clickTreeMenuItem(adminPage, folderB.nodeId, "移动到…");
  await adminPage.locator("#move-node-parent").click();
  const moveOptionsText = await adminPage
    .locator('[role="listbox"]')
    .last()
    .innerText();
  assert.equal(
    moveOptionsText.includes("父文档章节"),
    false,
    "MoveFolderModal leaked Document option",
  );
  assert.equal(
    moveOptionsText.includes("空间根文档"),
    false,
    "MoveFolderModal leaked Document option",
  );
  await adminPage.keyboard.press("Escape"); // close select
  await adminPage.getByRole("button", { name: "取消" }).click();

  // Dragging Folder B over Document center must NOT nest it inside Document
  const folderBSrcRow = adminPage.locator(
    `[data-testid="tree-node-${folderB.nodeId}"] [draggable="true"]`,
  );
  const docParentTgtRow = adminPage.locator(
    `[data-testid="tree-node-${docParent.nodeId}"] [draggable="true"]`,
  );
  const docParentTgtBox = await docParentTgtRow.boundingBox();
  assert.ok(docParentTgtBox);
  await folderBSrcRow.dragTo(docParentTgtRow, {
    targetPosition: {
      x: docParentTgtBox.width / 2,
      y: docParentTgtBox.height * 0.5,
    },
  });
  await adminPage.waitForTimeout(400);
  const afterDragFolderOverDoc = await ok(
    adminToken,
    "GET",
    "/spaces/sp_main/tree",
  );
  assert.notEqual(
    afterDragFolderOverDoc.body.nodes.find((n) => n.nodeId === folderB.nodeId)
      ?.parentNodeId,
    docParent.nodeId,
  );

  // Delete empty Folder B via UI (204), reject non-empty Folder A (409 FOLDER_NOT_EMPTY),
  // and reject in-use Folder C (409 NODE_IN_USE)
  const inUseSiteId = await createSite(
    adminToken,
    "proj_t79",
    "T79 InUse Guard",
    {
      ownerUserId: "u_admin",
      sources: [
        {
          kind: "subtree",
          label: "占用子树",
          spaceId: "sp_main",
          rootNodeId: folderCId,
        },
      ],
    },
  );
  const folderCRefresh = afterDragFolderOverDoc.body.nodes.find(
    (n) => n.nodeId === folderCId,
  );
  const delInUse = await core(
    adminToken,
    "DELETE",
    `/spaces/sp_main/nodes/${folderCId}`,
    undefined,
    { "if-match": folderCRefresh.etag },
  );
  assert.equal(delInUse.status, 409);
  assert.equal(delInUse.body.code, "NODE_IN_USE");

  const folderANonEmpty = afterDragFolderOverDoc.body.nodes.find(
    (n) => n.nodeId === folderA.nodeId,
  );
  const delNonEmpty = await core(
    adminToken,
    "DELETE",
    `/spaces/sp_main/nodes/${folderA.nodeId}`,
    undefined,
    { "if-match": folderANonEmpty.etag },
  );
  assert.equal(delNonEmpty.status, 409);
  assert.equal(delNonEmpty.body.code, "FOLDER_NOT_EMPTY");

  // UI delete Folder B
  await clickTreeMenuItem(adminPage, folderB.nodeId, "删除空文件夹");
  await adminPage.getByRole("button", { name: "确认删除" }).click();
  await waitFor(
    "Folder B removed from UI and Core tree",
    async () => {
      const t = await ok(adminToken, "GET", "/spaces/sp_main/tree");
      return t.body.nodes.every((n) => n.nodeId !== folderB.nodeId) ? t : null;
    },
    10000,
    150,
  );
  markPass(
    "T01: Space unified tree CRUD, pointer drag & keyboard reorder/outdent, strict Folder-under-Document 422/UI prevention, cycle 422, and delete 204/409 FOLDER_NOT_EMPTY/409 NODE_IN_USE",
  );

  // ------------------- T02: Single parent & retired Collection endpoints
  const legacyCollections = await core(
    adminToken,
    "GET",
    "/spaces/sp_main/collections",
  );
  assert.equal(legacyCollections.status, 404);
  const legacyCollectionSingle = await core(
    adminToken,
    "GET",
    "/collections/col_1",
  );
  assert.equal(legacyCollectionSingle.status, 404);
  assert.equal(
    query(
      "SELECT count(*) FROM space_nodes WHERE kind='document' GROUP BY document_id HAVING count(*) > 1",
    ),
    "",
  );
  await adminPage
    .locator(
      `[data-testid="tree-node-${docChild.nodeId}"] button:has(.truncate)`,
    )
    .click();
  await adminPage
    .locator('[data-testid="editor-properties-location"]')
    .waitFor({ timeout: 15000 });
  const propsLocationText = await adminPage
    .locator('[data-testid="editor-properties-location"]')
    .innerText();
  assert.ok(propsLocationText.includes("核心知识空间"));
  assert.ok(propsLocationText.includes("快速上手 / 父文档章节"));
  assert.equal(propsLocationText.includes("主集合"), false);
  markPass(
    "T02: single-parent uniqueness enforced, retired Collection endpoints return 404, and Editor Properties shows Space + breadcrumb without Collection remnants",
  );

  // ------------------- T03: Role boundaries & masked restricted parent document floating
  const viewerWriteTree = await core(
    viewerToken,
    "POST",
    "/spaces/sp_main/folders",
    {
      name: "无权新建",
    },
  );
  assert.equal(viewerWriteTree.status, 403);
  const viewerRestrictedSpace = await core(
    viewerToken,
    "GET",
    "/spaces/sp_restricted/tree",
  );
  assert.equal(viewerRestrictedSpace.status, 404);

  const editorFolder = await ok(
    editorToken,
    "POST",
    "/spaces/sp_main/folders",
    {
      name: "编辑者可写目录",
    },
  );
  await ok(
    editorToken,
    "DELETE",
    `/spaces/sp_main/nodes/${editorFolder.body.nodeId}`,
    undefined,
    { "if-match": editorFolder.etag },
  );

  // Restricted parent document + readable child document
  const secretParentId = await createAndApproveDoc(
    "sp_main",
    "机密受限父文档标题_SECRET_PARENT",
    kdoc(paragraph("b_secret_parent", "机密父文档正文")),
    { parentNodeId: folderA.nodeId },
  );
  // Set document permission_mode = 'custom' granted only to u_admin (and browser-admin)
  query(`
    UPDATE documents SET permission_mode='custom' WHERE id=${literal(secretParentId)};
    INSERT INTO document_role_grants(document_id,user_id,role) VALUES
      (${literal(secretParentId)},'u_admin','administrator'),
      (${literal(secretParentId)},${literal(adminMember.body.userId)},'administrator');
  `);
  const visibleChildId = await createAndApproveDoc(
    "sp_main",
    "可读上浮子文档",
    kdoc(paragraph("b_visible_child", "任何空间读者都能阅读的子文档")),
    { parentNodeId: secretParentId },
  );

  const viewerTreeRes = await ok(
    viewerToken,
    "GET",
    "/spaces/sp_main/tree?locale=zh-CN",
  );
  assert.equal(
    viewerTreeRes.raw.includes("机密受限父文档标题_SECRET_PARENT") ||
      viewerTreeRes.raw.includes(secretParentId),
    false,
    "viewer tree leaked secret parent document",
  );
  const floatedChild = viewerTreeRes.body.nodes.find(
    (n) => n.documentId === visibleChildId,
  );
  assert.ok(floatedChild, "readable child document missing from masked tree");
  assert.equal(
    floatedChild.parentNodeId,
    folderA.nodeId,
    "readable child must float to nearest visible ancestor (folderA)",
  );

  // Also verify viewer browser context
  const viewerContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const { page: viewerPage, errors: viewerErrors } =
    await newPage(viewerContext);
  await loginAdminUi(
    viewerPage,
    "browser-viewer@t079.test",
    "t79-viewer-password",
  );
  await viewerPage.goto(`${adminBase}/#/projects/proj_t79/spaces/sp_main`, {
    waitUntil: "domcontentloaded",
  });
  await viewerPage
    .locator('[data-testid="space-tree-panel"]')
    .waitFor({ timeout: 20000 });
  const viewerTreeText = await viewerPage
    .locator('[data-testid="space-tree-panel"]')
    .innerText();
  assert.equal(
    viewerTreeText.includes("机密受限父文档标题_SECRET_PARENT"),
    false,
  );
  assert.equal(viewerTreeText.includes("可读上浮子文档"), true);
  assert.equal(
    await viewerPage.locator('[data-testid="tree-new-document"]').isDisabled(),
    true,
  );
  assert.equal(
    await viewerPage.locator('[data-testid="tree-new-folder"]').isDisabled(),
    true,
  );
  assert.deepEqual(viewerErrors, []);
  await viewerContext.close();
  markPass(
    "T03: Space editor write / viewer read-only / restricted Space 404 / restricted parent Document masked with zero leak and readable child auto-floated in both API and browser",
  );

  // ------------------- T04: 412 conflict recovery, Archive 409, Archived parent decoupling, Dirty Guard
  // Refresh adminPage tree so etags are current, then concurrently reorder via Core API
  await adminPage.locator('button[aria-label="刷新目录树"]').click();
  await adminPage.waitForTimeout(400);
  const preConflictTree = await ok(
    adminToken,
    "GET",
    "/spaces/sp_main/tree?locale=zh-CN",
  );
  const rootSiblings = preConflictTree.body.nodes.filter(
    (n) => n.parentNodeId === null,
  );
  assert.ok(rootSiblings.length >= 2);
  const firstRoot = rootSiblings[0];
  const lastRoot = rootSiblings[rootSiblings.length - 1];
  // Concurrent move via API rotates sibling etags
  await ok(
    adminToken,
    "PATCH",
    `/spaces/sp_main/nodes/${lastRoot.nodeId}`,
    { parentNodeId: null, position: 1 },
    { "if-match": lastRoot.etag },
  );
  // Stale browser attempts to move firstRoot -> triggers 412 with preserved intent
  await clickTreeMenuItem(adminPage, firstRoot.nodeId, "下移");
  await adminPage
    .locator('[data-testid="tree-conflict-alert"]')
    .waitFor({ timeout: 15000 });
  const conflictText = await adminPage
    .locator('[data-testid="tree-conflict-alert"]')
    .innerText();
  assert.ok(conflictText.includes("已保留操作意图"), conflictText);
  await adminPage
    .locator('[data-testid="tree-conflict-alert"]')
    .getByRole("button", { name: "刷新最新目录树" })
    .click();
  await waitFor(
    "412 alert cleared after refresh",
    async () =>
      (await adminPage
        .locator('[data-testid="tree-conflict-alert"]')
        .count()) === 0,
    10000,
    100,
  );

  // Archive freeze 409 checks
  assert.equal(
    (
      await core(adminToken, "POST", "/spaces/sp_archived/folders", {
        name: "Blocked",
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await core(adminToken, "POST", "/spaces/sp_archived/documents", {
        locale: "zh-CN",
        title: "Blocked",
        audience: "Public",
        body: kdoc(paragraph("b_x", "x")),
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await core(adminToken, "POST", `/documents/${archivedDocId}/duplicate`, {
        title: "Blocked dup",
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await core(adminToken, "POST", `/documents/${archivedDocId}/variants`, {
        locale: "en-US",
        copyFromLocale: "zh-CN",
      })
    ).status,
    409,
  );

  // Archive a parent document's variant and verify child stays editable & in tree
  const parentArchDoc = await createAndApproveDoc(
    "sp_main",
    "待归档父文档",
    kdoc(paragraph("b_pa_1", "parent text")),
  );
  const childStayDoc = await createAndApproveDoc(
    "sp_main",
    "独立演进子文档",
    kdoc(paragraph("b_cs_1", "child draft text")),
    { parentNodeId: parentArchDoc, approved: false },
  );
  const paEd = await ok(
    adminToken,
    "GET",
    `/documents/${parentArchDoc}/editorial?locale=zh-CN`,
  );
  await ok(
    adminToken,
    "POST",
    `/documents/${parentArchDoc}/editorial?locale=zh-CN`,
    {
      action: "archive",
      revision: null,
      expectedApprovedRevision: paEd.body.approvedRevision,
      reason: "Archive parent only",
    },
    { "if-match": paEd.etag },
  );
  const childDraftCheck = await ok(
    adminToken,
    "GET",
    `/documents/${childStayDoc}/draft?locale=zh-CN`,
  );
  assert.ok(
    childDraftCheck.body.workingCopyVersion,
    "child draft broken after parent archive",
  );

  // Dirty Guard: edit title -> switch node before 1200ms autosave -> Cancel / Save & Switch / Discard & Switch
  await adminPage.goto(
    `${adminBase}/#/projects/proj_t79/spaces/sp_main/docs/${docChild.documentId}?locale=zh-CN`,
    { waitUntil: "domcontentloaded" },
  );
  await adminPage
    .locator('input[aria-label="文档标题"]')
    .waitFor({ timeout: 15000 });
  const titleInput = adminPage.locator('input[aria-label="文档标题"]');

  // 1) Cancel
  await titleInput.fill("子文档细则-未保存1");
  assert.equal(
    await adminPage.locator('[data-testid="save-status"]').innerText(),
    "未保存",
  );
  await adminPage
    .locator(
      `[data-testid="tree-node-${docParent.nodeId}"] button:has(.truncate)`,
    )
    .click();
  await adminPage
    .locator('[data-testid="dirty-guard-save-btn"]')
    .waitFor({ timeout: 5000 });
  await adminPage.getByRole("button", { name: "取消", exact: true }).click();
  assert.ok(adminPage.url().includes(docChild.documentId));

  // 2) Save and switch
  await titleInput.fill("子文档细则-已保留保存");
  await adminPage
    .locator(
      `[data-testid="tree-node-${docParent.nodeId}"] button:has(.truncate)`,
    )
    .click();
  await adminPage
    .locator('[data-testid="dirty-guard-save-btn"]')
    .waitFor({ timeout: 5000 });
  await adminPage.locator('[data-testid="dirty-guard-save-btn"]').click();
  await waitFor(
    "Dirty Guard saved and switched to docParent",
    async () => {
      const val = await adminPage
        .locator('input[aria-label="文档标题"]')
        .inputValue()
        .catch(() => "");
      return val === "父文档章节";
    },
    15000,
    100,
  );
  const savedChildDraft = await ok(
    adminToken,
    "GET",
    `/documents/${docChild.documentId}/draft?locale=zh-CN`,
  );
  assert.equal(savedChildDraft.body.title, "子文档细则-已保留保存");

  // 3) Discard and switch
  await titleInput.fill("父文档章节-将被丢弃");
  assert.equal(
    await adminPage.locator('[data-testid="save-status"]').innerText(),
    "未保存",
  );
  await adminPage
    .locator(
      `[data-testid="tree-node-${docChild.nodeId}"] button:has(.truncate)`,
    )
    .click();
  await adminPage
    .locator('[data-testid="dirty-guard-discard-btn"]')
    .waitFor({ timeout: 5000 });
  await adminPage.locator('[data-testid="dirty-guard-discard-btn"]').click();
  await waitFor(
    "Dirty Guard discarded and switched back to docChild",
    async () => {
      const val = await adminPage
        .locator('input[aria-label="文档标题"]')
        .inputValue()
        .catch(() => "");
      return val === "子文档细则-已保留保存";
    },
    15000,
    100,
  );
  const parentDraftAfterDiscard = await ok(
    adminToken,
    "GET",
    `/documents/${docParent.documentId}/draft?locale=zh-CN`,
  );
  assert.equal(parentDraftAfterDiscard.body.title, "父文档章节");
  markPass(
    "T04: 412 concurrent reorder recovery with intent preservation, archive 409 freeze, archived parent decoupling, and 3-way Dirty Guard verified",
  );

  // ------------------- T05: Document Duplicate (same-space all-locale + cross-space single-locale + blockId/#anchor + zero inheritance + idempotency)
  const dupSourceBody = kdoc(
    heading("b_dup_h1", 2, "复制源章节"),
    inline("b_dup_anchor_link", [
      textRun("跳转到目标锚点 ", []),
      textRun("锚点段落", [linkMark("#b_dup_target_p")]),
    ]),
    paragraph("b_dup_target_p", "这是被文内锚点引用的目标段落正文"),
  );
  const dupSourceId = await createAndApproveDoc(
    "sp_main",
    "待复制双语源文档",
    dupSourceBody,
    { parentNodeId: folderA.nodeId },
  );
  // Add en-US variant & custom document_role_grant to prove zero inheritance
  await ok(adminToken, "POST", `/documents/${dupSourceId}/variants`, {
    locale: "en-US",
    copyFromLocale: "zh-CN",
    title: "Duplicate Source EN",
  });
  query(`
    UPDATE documents SET permission_mode='custom' WHERE id=${literal(dupSourceId)};
    INSERT INTO document_role_grants(document_id,user_id,role) VALUES
      (${literal(dupSourceId)},'u_admin','administrator'),
      (${literal(dupSourceId)},${literal(adminMember.body.userId)},'administrator'),
      (${literal(dupSourceId)},'u_viewer','viewer');
  `);

  // Open dupSourceId in Admin browser & click "更多 -> 复制文档"
  await adminPage.goto(
    `${adminBase}/#/projects/proj_t79/spaces/sp_main/docs/${dupSourceId}?locale=zh-CN`,
    { waitUntil: "domcontentloaded" },
  );
  await adminPage
    .locator('[data-testid="editor-more-menu"]')
    .waitFor({ timeout: 15000 });
  await adminPage.locator('[data-testid="editor-more-menu"]').click();
  await adminPage
    .getByRole("menuitem", { name: "复制文档", exact: true })
    .click();
  await adminPage.fill("#duplicate-doc-title", "同空间全语言副本");
  await adminPage.getByRole("button", { name: "确认复制" }).click();

  await waitFor(
    "UI duplicate opened newly created duplicate document",
    async () => {
      const u = adminPage.url();
      return u.includes("/spaces/sp_main/docs/") && !u.includes(dupSourceId);
    },
    15000,
    100,
  );
  const dupSameId = adminPage.url().match(/\/docs\/([^/?]+)/)?.[1];
  assert.ok(dupSameId && dupSameId.startsWith("d_"));
  const dupSameDoc = await ok(adminToken, "GET", `/documents/${dupSameId}`);
  assert.equal(dupSameDoc.body.spaceId, "sp_main");
  assert.equal(dupSameDoc.body.parentNodeId, folderA.nodeId);
  assert.deepEqual(dupSameDoc.body.variants.map((v) => v.locale).sort(), [
    "en-US",
    "zh-CN",
  ]);
  assert.ok(
    dupSameDoc.body.variants.every((v) => v.editorialState === "draft"),
  );

  // Check block IDs disjoint & #blockId remapped accurately
  const srcDraft = await ok(
    adminToken,
    "GET",
    `/documents/${dupSourceId}/draft?locale=zh-CN`,
  );
  const dupDraft = await ok(
    adminToken,
    "GET",
    `/documents/${dupSameId}/draft?locale=zh-CN`,
  );
  const srcIds = new Set(collectKdocBlockIds(srcDraft.body.body));
  const dupIds = collectKdocBlockIds(dupDraft.body.body);
  assert.equal(dupIds.length, srcIds.size);
  for (const id of dupIds) {
    assert.equal(srcIds.has(id), false, `block id collided with source: ${id}`);
  }
  const dupHrefs = collectKdocLinkHrefs(dupDraft.body.body);
  assert.equal(dupHrefs.length, 1);
  const remappedAnchorId = dupHrefs[0].slice(1);
  assert.ok(
    dupIds.includes(remappedAnchorId) && remappedAnchorId !== "b_dup_target_p",
    `#blockId anchor was not remapped to new block id: ${dupHrefs[0]}`,
  );

  // Verify DB zero inheritance (0 revisions, inherit permission_mode, 0 grants)
  assert.equal(
    query(
      `SELECT count(*) FROM document_revisions WHERE document_id=${literal(dupSameId)}`,
    ),
    "0",
  );
  assert.equal(
    query(
      `SELECT permission_mode FROM documents WHERE id=${literal(dupSameId)}`,
    ),
    "inherit",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM document_role_grants WHERE document_id=${literal(dupSameId)}`,
    ),
    "0",
  );

  // Verify preview mode #blockId jump highlights remapped target block
  await adminPage.goto(
    `${adminBase}/#/projects/proj_t79/spaces/sp_main/docs/${dupSameId}?locale=zh-CN&mode=preview`,
    { waitUntil: "domcontentloaded" },
  );
  await adminPage
    .locator('[data-testid="preview-banner"]')
    .waitFor({ timeout: 10000 });
  await adminPage.locator(`a[href="#${remappedAnchorId}"]`).click();
  await waitFor(
    "preview #blockId click highlighted target block",
    async () =>
      (await adminPage
        .locator(`.block-highlight[data-block-id="${remappedAnchorId}"]`)
        .count()) > 0,
    5000,
    100,
  );
  await adminPage.getByRole("button", { name: "退出预览 (Esc)" }).click();

  // Cross-space + single-locale duplicate & idempotency replay
  const idemKey = "t079-dup-cross-" + randomHex(8);
  const crossDup1 = await ok(
    adminToken,
    "POST",
    `/documents/${dupSourceId}/duplicate`,
    {
      targetSpaceId: "sp_target",
      title: "跨空间单语言副本",
      localeMode: "single",
      sourceLocale: "en-US",
    },
    { "idempotency-key": idemKey },
  );
  const crossDup2 = await ok(
    adminToken,
    "POST",
    `/documents/${dupSourceId}/duplicate`,
    {
      targetSpaceId: "sp_target",
      title: "跨空间单语言副本",
      localeMode: "single",
      sourceLocale: "en-US",
    },
    { "idempotency-key": idemKey },
  );
  assert.equal(crossDup1.body.documentId, crossDup2.body.documentId);
  assert.equal(crossDup1.body.spaceId, "sp_target");
  assert.deepEqual(
    crossDup1.body.variants.map((v) => v.locale),
    ["en-US"],
  );
  markPass(
    "T05: same-space/all-locale & cross-space/single-locale duplicate, KDoc blockId & #blockId remapping + preview jump, zero revisions/grants inheritance, and 24h idempotency verified",
  );

  // ------------------- T06: Add locale variant (copy/blank/409/missing-locale placeholder + Reader locale switch/hide/fallback)
  const multiDocId = await createAndApproveDoc(
    "sp_main",
    "多语言核心文档",
    kdoc(
      heading("b_ml_h", 2, "多语言指南"),
      paragraph("b_ml_p", "这是简体中文正文的正式发布内容。"),
    ),
    { parentNodeId: folderA.nodeId },
  );
  const zhOnlyDocId = await createAndApproveDoc(
    "sp_main",
    "仅中文未译文档",
    kdoc(paragraph("b_zhonly_p", "此文档暂未创建英文翻译版本。")),
    { parentNodeId: folderA.nodeId },
  );

  await adminPage.goto(
    `${adminBase}/#/projects/proj_t79/spaces/sp_main/docs/${multiDocId}?locale=zh-CN`,
    { waitUntil: "domcontentloaded" },
  );
  await adminPage
    .locator('[data-testid="header-add-locale-btn"]')
    .waitFor({ timeout: 15000 });
  await adminPage.locator('[data-testid="header-add-locale-btn"]').click();
  // Select en-US (copy from zh-CN)
  await selectRadixOption(
    adminPage,
    adminPage.locator("#add-variant-locale"),
    "en-US",
  );
  await adminPage.fill("#add-variant-title", "Multilingual Core Guide");
  await adminPage.getByRole("button", { name: "创建语言变体" }).click();

  await waitFor(
    "switched to newly created en-US locale variant",
    async () => adminPage.url().includes("locale=en-US"),
    15000,
    100,
  );
  // Approve en-US variant so it publishes in both locales
  await ok(
    adminToken,
    "PUT",
    `/documents/${multiDocId}/draft?locale=en-US`,
    {
      expectedApprovedRevision: null,
      title: "Multilingual Core Guide",
      audience: "Public",
      applicableProductVersionIds: ["pv_t79_v1"],
      body: kdoc(
        heading("b_ml_h", 2, "Multilingual Guide"),
        paragraph("b_ml_p", "Official published English translation body."),
      ),
    },
    {
      "if-match": (
        await ok(
          adminToken,
          "GET",
          `/documents/${multiDocId}/draft?locale=en-US`,
        )
      ).etag,
    },
  );
  await approveLocale(multiDocId, "en-US", "Approve EN translation");

  // Blank variant creation (ja-JP) & duplicate 409 check
  await adminPage.locator('[data-testid="header-add-locale-btn"]').click();
  // Verify en-US is disabled in the select list
  await adminPage.locator("#add-variant-locale").click();
  const enOptionDisabled = await adminPage
    .locator('[role="listbox"] [role="option"]')
    .filter({ hasText: "en-US" })
    .first()
    .getAttribute("data-disabled");
  assert.notEqual(
    enOptionDisabled,
    null,
    "existing en-US option must be disabled",
  );
  await adminPage
    .locator('[role="listbox"] [role="option"]')
    .filter({ hasText: "ja-JP" })
    .first()
    .click();
  await adminPage.locator("#variant-mode-blank").click();
  await adminPage.fill("#add-variant-title", "多言語空白下書き");
  await adminPage.getByRole("button", { name: "创建语言变体" }).click();
  await waitFor(
    "switched to blank ja-JP locale variant",
    async () => adminPage.url().includes("locale=ja-JP"),
    15000,
    100,
  );

  const dupVariant409 = await core(
    adminToken,
    "POST",
    `/documents/${multiDocId}/variants`,
    {
      locale: "en-US",
      copyFromLocale: "zh-CN",
    },
  );
  assert.equal(dupVariant409.status, 409);
  assert.equal(dupVariant409.body.code, "VARIANT_ALREADY_EXISTS");

  // Missing-locale placeholder card on zhOnlyDocId?locale=en-US
  await adminPage.goto(
    `${adminBase}/#/projects/proj_t79/spaces/sp_main/docs/${zhOnlyDocId}?locale=en-US`,
    { waitUntil: "domcontentloaded" },
  );
  await adminPage
    .locator('[data-testid="missing-locale-card"]')
    .waitFor({ timeout: 15000 });
  await adminPage
    .locator('[data-testid="create-missing-locale-btn"]')
    .waitFor({ timeout: 10000 });

  // Multi-locale Sites: hide vs explicit fallback
  const siteHide = await createSite(adminToken, "proj_t79", "T79 Hide Locale", {
    ownerUserId: "u_admin",
    enabledLocales: ["zh-CN", "en-US"],
    defaultLocale: "zh-CN",
    missingLocalePolicy: "hide",
    sources: [
      {
        kind: "subtree",
        label: "多语言子树",
        spaceId: "sp_main",
        rootNodeId: folderA.nodeId,
      },
    ],
  });
  const navHideRead = await ok(
    adminToken,
    "GET",
    `/sites/${siteHide}/navigation`,
  );
  await ok(
    adminToken,
    "PUT",
    `/sites/${siteHide}/navigation`,
    {
      nodes: [
        {
          kind: "subtree",
          nodeId: "nav_hide_sub",
          label: "快速上手",
          route: "/quick",
          spaceId: "sp_main",
          rootNodeId: folderA.nodeId,
          children: null,
          documentId: null,
        },
      ],
    },
    { "if-match": navHideRead.etag },
  );
  const pubHide = await snapshotBuildActivate(adminToken, siteHide, false);
  const pubHideDetail = await ok(
    adminToken,
    "GET",
    `/sites/${siteHide}/publications/${pubHide.publicationId}`,
  );
  assert.ok(
    pubHideDetail.body.summary.hiddenMissingLocale >= 1,
    "hide policy snapshot summary should record hiddenMissingLocale >= 1",
  );
  assert.ok(
    pubHideDetail.body.manifest.resolution.hidden.some(
      (h) =>
        h.documentId === zhOnlyDocId &&
        h.targetLocale === "en-US" &&
        h.reason === "missing_approved_translation",
    ),
    "hide policy manifest.resolution.hidden should include missing_approved_translation for zhOnlyDocId en-US",
  );
  const envHide = await ok(
    adminToken,
    "GET",
    `/public/sites/${siteHide}/publication`,
  );
  const multiZhEntry = envHide.body.manifest.documents.find(
    (d) => d.documentId === multiDocId && d.locale.target === "zh-CN",
  );
  const multiEnEntry = envHide.body.manifest.documents.find(
    (d) => d.documentId === multiDocId && d.locale.target === "en-US",
  );
  const zhOnlyEnEntry = envHide.body.manifest.documents.find(
    (d) => d.documentId === zhOnlyDocId && d.locale.target === "en-US",
  );
  assert.ok(multiZhEntry && multiEnEntry);
  assert.equal(
    zhOnlyEnEntry,
    undefined,
    "missing en-US doc must be hidden under hide policy",
  );

  // Verify Reader locale switch between zh-CN and en-US
  const readerPage = await adminContext.newPage();
  await readerPage.goto(readerUrl(siteHide, multiZhEntry.route), {
    waitUntil: "domcontentloaded",
  });
  await readerPage
    .getByText("这是简体中文正文的正式发布内容。")
    .first()
    .waitFor({ timeout: 20000 });
  await readerPage.locator(".locale-switcher a", { hasText: "en-US" }).click();
  await readerPage
    .getByText("Official published English translation body.")
    .first()
    .waitFor({ timeout: 20000 });

  // Site with explicit fallback policy
  const siteFallback = await createSite(
    adminToken,
    "proj_t79",
    "T79 Fallback Locale",
    {
      ownerUserId: "u_admin",
      enabledLocales: ["zh-CN", "en-US"],
      defaultLocale: "zh-CN",
      missingLocalePolicy: "fallback",
      fallbackLocale: "zh-CN",
      sources: [
        {
          kind: "subtree",
          label: "回退子树",
          spaceId: "sp_main",
          rootNodeId: folderA.nodeId,
        },
      ],
    },
  );
  await snapshotBuildActivate(adminToken, siteFallback, false);
  const envFallback = await ok(
    adminToken,
    "GET",
    `/public/sites/${siteFallback}/publication`,
  );
  const fallbackEntry = envFallback.body.manifest.documents.find(
    (d) => d.documentId === zhOnlyDocId && d.locale.target === "en-US",
  );
  assert.ok(fallbackEntry && fallbackEntry.locale.fallback === true);
  await readerPage.goto(readerUrl(siteFallback, fallbackEntry.route), {
    waitUntil: "domcontentloaded",
  });
  await readerPage
    .locator('[data-test="fallback-alert"]')
    .waitFor({ timeout: 15000 });
  await readerPage
    .getByText("此文档暂未创建英文翻译版本。")
    .first()
    .waitFor({ timeout: 15000 });
  markPass(
    "T06: add locale variant (copy/blank/disabled+409), missing-locale placeholder card, missing_locale warning, Reader locale switch, and hide/explicit fallback policies verified",
  );

  // ------------------- T07: Subtree Site Sources & Dynamic Navigation + Empty Pruning + Unapproved Parent Float + Rollback + V1 regression
  const pubRootFolder = (
    await ok(adminToken, "POST", "/spaces/sp_main/folders", {
      name: "产品手册子树",
      slug: "manual-subtree",
    })
  ).body.nodeId;
  const nestedSubFolder = (
    await ok(adminToken, "POST", "/spaces/sp_main/folders", {
      name: "深度目录",
      slug: "deep-folder",
      parentNodeId: pubRootFolder,
    })
  ).body.nodeId;
  await ok(adminToken, "POST", "/spaces/sp_main/folders", {
    name: "纯空剪枝目录",
    slug: "empty-pruned",
    parentNodeId: pubRootFolder,
  });
  const draftOnlyFolder = (
    await ok(adminToken, "POST", "/spaces/sp_main/folders", {
      name: "仅草稿剪枝目录",
      slug: "draft-pruned",
      parentNodeId: pubRootFolder,
    })
  ).body.nodeId;
  await createAndApproveDoc(
    "sp_main",
    "仅草稿占位文档",
    kdoc(paragraph("b_draft_only", "不应出现的草稿")),
    { parentNodeId: draftOnlyFolder, approved: false },
  );

  const subParentApproved = await createAndApproveDoc(
    "sp_main",
    "子树已批准父文档",
    kdoc(paragraph("b_sub_p", "子树父文档 v1 正文")),
    { parentNodeId: nestedSubFolder, slug: "subtree-parent" },
  );
  const subChildApproved = await createAndApproveDoc(
    "sp_main",
    "子树已批准子文档",
    kdoc(paragraph("b_sub_c", "子树子文档 v1 正文")),
    { parentNodeId: subParentApproved, slug: "subtree-child" },
  );
  const subDraftParent = await createAndApproveDoc(
    "sp_main",
    "子树未批准父文档",
    kdoc(paragraph("b_sub_dp", "草稿父文档不可见")),
    { parentNodeId: pubRootFolder, approved: false },
  );
  const subPromotedChild = await createAndApproveDoc(
    "sp_main",
    "上浮已批准子文档",
    kdoc(paragraph("b_sub_pc", "未批准父文档下的已批准子文档应正常发布")),
    { parentNodeId: subDraftParent, slug: "promoted-child" },
  );

  // Create Site in Core API, then configure Sources (subtree) & Navigation (subtree) via real Admin UI
  const siteSub = await createSite(adminToken, "proj_t79", "T79 Subtree Pub", {
    ownerUserId: "u_admin",
    enabledLocales: ["zh-CN"],
    defaultLocale: "zh-CN",
    missingLocalePolicy: "hide",
  });

  await adminPage.goto(`${adminBase}/#/projects/proj_t79/sites`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage.reload({ waitUntil: "domcontentloaded" });
  await adminPage
    .locator('[data-testid="site-management"]')
    .waitFor({ timeout: 20000 });
  // 2026-11-23 list redesign: the 站点/地址 cell renders a copy-address icon
  // instead of the raw URL, the 当前 Publication cell keeps only the badge and
  // snapshot number (no pub_ id), and the 负责人 cell drops the id chip.
  const siteListRegion = adminPage.locator('[data-testid="site-management"]');
  const subtreeRow = adminPage.locator("tr", { hasText: "T79 Subtree Pub" });
  await subtreeRow
    .getByRole("button", { name: "复制 T79 Subtree Pub 站点地址" })
    .waitFor({ timeout: 10000 });
  assert.equal(
    await siteListRegion.getByText("http://").count(),
    0,
    "site list must not render raw entry URLs",
  );
  assert.equal(
    await siteListRegion.getByText("pub_").count(),
    0,
    "site list must not render raw publication ids",
  );
  assert.equal(
    await siteListRegion.getByText("u_admin").count(),
    0,
    "site list must not render raw owner user ids",
  );
  assert.ok(
    (await siteListRegion.getByText(/快照 #\d/).count()) >= 1,
    "activated publication must surface its snapshot number",
  );
  await screenshot(adminPage, "P2-T079-site-list-redesign-1440");
  await adminPage
    .locator("tr", { hasText: "T79 Subtree Pub" })
    .getByRole("button", { name: "打开站点" })
    .click();
  // Header redesign (2026-11-23 round 2): no raw-URL line under the header
  // actions; the primary entry lives in the meta row as a copy-address icon.
  await adminPage
    .getByRole("navigation", { name: "站点页面" })
    .waitFor({ timeout: 20000 });
  assert.equal(
    await adminPage.locator("p", { hasText: "主入口" }).count(),
    0,
    "site header must not render the raw primary-entry URL line",
  );
  assert.equal(
    await adminPage.getByText("pub_").count(),
    0,
    "site header meta must not render raw publication ids",
  );
  assert.equal(
    await adminPage.getByRole("button", { name: "复制链接" }).count(),
    0,
    "site header must not duplicate the copy-link control (meta icon owns it)",
  );
  await screenshot(adminPage, "P2-T079-site-header-redesign-1440");

  // Configure Site Sources Tab via UI -> add "目录子树" pointing to pubRootFolder
  await adminPage
    .getByRole("navigation", { name: "站点页面" })
    .getByRole("button", { name: "内容来源" })
    .click();
  await adminPage.getByRole("button", { name: "＋ 添加内容来源" }).click();
  await selectRadixOption(
    adminPage,
    adminPage.locator("#source-kind-0"),
    "目录子树",
  );
  await selectRadixOption(
    adminPage,
    adminPage.locator("#source-space-0"),
    "核心知识空间",
  );
  await waitFor(
    "subtree root options populated in SiteSourcesTab",
    async () => {
      await adminPage.locator("#source-subtree-0").click();
      const opts = await adminPage
        .locator('[role="listbox"] [role="option"]')
        .count();
      await adminPage.keyboard.press("Escape");
      return opts > 1;
    },
    10000,
    200,
  );
  await selectRadixOption(
    adminPage,
    adminPage.locator("#source-subtree-0"),
    "产品手册子树",
  );
  await adminPage.getByRole("button", { name: "保存来源草稿" }).click();
  await adminPage
    .getByText("内容来源已保存到站点草稿；当前 Publication 保持不变。")
    .waitFor({ timeout: 15000 });
  // Verify dedup: add overlapping subtree source via API (same subParentApproved) -> rawReferences > dedupedCandidates
  const savedSubSources = await ok(
    adminToken,
    "GET",
    `/sites/${siteSub}/sources`,
  );
  await ok(
    adminToken,
    "PUT",
    `/sites/${siteSub}/sources`,
    {
      sources: [
        ...savedSubSources.body.sources,
        {
          kind: "subtree",
          label: "重叠子文档",
          spaceId: "sp_main",
          rootNodeId: subParentApproved,
        },
      ],
    },
    { "if-match": savedSubSources.etag },
  );
  const resPreview = await ok(
    adminToken,
    "GET",
    `/sites/${siteSub}/sources/resolution`,
  );
  assert.ok(resPreview.body.rawReferences > resPreview.body.dedupedCandidates);

  // Configure Site Navigation Tab via UI -> add subtree node for pubRootFolder
  await adminPage
    .getByRole("navigation", { name: "站点页面" })
    .getByRole("button", { name: "导航" })
    .click();
  const navSubTrigger = adminPage.locator(
    'button[aria-label="选择要引用的目录子树"]',
  );
  await navSubTrigger.waitFor({ timeout: 15000 });
  await selectRadixOption(adminPage, navSubTrigger, "产品手册子树");
  await adminPage.getByRole("button", { name: "保存导航草稿" }).click();
  await adminPage
    .getByText("导航已保存到站点草稿；当前 Publication 保持不变。")
    .waitFor({ timeout: 15000 });
  await screenshot(adminPage, "P2-T079-site-navigation-subtree-1440");

  // Build & Activate Publication #1 (V2)
  const pub1 = await snapshotBuildActivate(adminToken, siteSub, false);
  const pub1ArtifactSha = query(
    `SELECT sha256 FROM publication_build_artifacts WHERE build_id=${literal(pub1.buildId)}`,
  );
  const envSub1 = await ok(
    adminToken,
    "GET",
    `/public/sites/${siteSub}/publication`,
  );
  const subParentRoute = envSub1.body.manifest.documents.find(
    (d) => d.documentId === subParentApproved,
  )?.route;
  const subChildRoute = envSub1.body.manifest.documents.find(
    (d) => d.documentId === subChildApproved,
  )?.route;
  const subPromotedRoute = envSub1.body.manifest.documents.find(
    (d) => d.documentId === subPromotedChild,
  )?.route;
  assert.ok(subParentRoute && subChildRoute && subPromotedRoute);

  const subReaderPage1 = await waitReader(
    siteSub,
    subChildRoute,
    /子树子文档 v1 正文/,
    "Reader serves Publication #1 nested subtree child",
  );
  assert.equal(
    subReaderPage1.text.includes("纯空剪枝目录"),
    false,
    "empty folder was not pruned",
  );
  assert.equal(
    subReaderPage1.text.includes("仅草稿剪枝目录"),
    false,
    "draft-only folder was not pruned",
  );
  assert.equal(
    subReaderPage1.text.includes("子树未批准父文档"),
    false,
    "unapproved parent leaked",
  );
  assert.ok(
    subReaderPage1.text.includes("上浮已批准子文档"),
    "promoted child missing from nav",
  );
  assert.ok(
    subReaderPage1.text.includes("子树已批准父文档"),
    "nested parent missing from nav",
  );

  // Update subParentApproved -> Build & Activate Publication #2 -> Rollback to #1
  const subParentDraft = await ok(
    adminToken,
    "GET",
    `/documents/${subParentApproved}/draft?locale=zh-CN`,
  );
  await ok(
    adminToken,
    "PUT",
    `/documents/${subParentApproved}/draft?locale=zh-CN`,
    {
      expectedApprovedRevision: subParentDraft.body.approvedRevision,
      title: "子树已批准父文档",
      audience: "Public",
      applicableProductVersionIds:
        subParentDraft.body.applicableProductVersionIds,
      body: kdoc(paragraph("b_sub_p", "子树父文档 v2 更新正文")),
    },
    { "if-match": subParentDraft.etag },
  );
  await approveLocale(
    subParentApproved,
    "zh-CN",
    "Approve v2 for rollback test",
  );
  const pub2 = await snapshotBuildActivate(adminToken, siteSub, false);
  await waitReader(
    siteSub,
    subParentRoute,
    /子树父文档 v2 更新正文/,
    "Reader updated to Publication #2",
  );
  await rollbackSite(adminToken, siteSub, pub1.buildId);
  await waitReader(
    siteSub,
    subParentRoute,
    /子树父文档 v1 正文/,
    "Reader rolled back to Publication #1 without restart",
  );
  assert.equal(
    query(
      `SELECT sha256 FROM publication_build_artifacts WHERE build_id=${literal(pub1.buildId)}`,
    ),
    pub1ArtifactSha,
  );

  // V1 Manifest zero-regression under current Reader
  const v1Manifest = {
    schema: "publication",
    version: 1,
    publicationId: "t79v1pub",
    site: structuredClone(envSub1.body.manifest.site),
    theme: structuredClone(envSub1.body.manifest.theme),
    locales: structuredClone(envSub1.body.manifest.locales),
    productVersion: null,
    navigation: [],
    documents: [
      {
        documentId: subParentApproved,
        spaceId: "sp_main",
        revision: 1,
        locale: { target: "zh-CN", actual: "zh-CN", fallback: false },
        audience: "Public",
        title: "历史 V1 冻结文档",
        route: "/zh-CN/legacy-v1-check",
        body: kdoc(paragraph("b_v1_p", "不可变历史 V1 正文零回归")),
        bindings: { assets: [], snippets: [], apis: [], documents: [] },
      },
    ],
    snippets: [],
    faqs: [],
    apis: [],
    assets: [],
    resolution: { hidden: [], archivedSpaces: [] },
  };
  query(`INSERT INTO publications(id,site_id,project_id,manifest,effective_theme,summary,created_by,metadata_version)
    SELECT 't79v1pub',site_id,project_id,${jsonb(v1Manifest)},effective_theme,summary,'u_admin','t79v1m'
    FROM publications WHERE id=${literal(pub1.publicationId)}`);
  const v1Build = await ok(
    adminToken,
    "POST",
    `/sites/${siteSub}/publications/t79v1pub/builds`,
    {
      retryOf: null,
    },
  );
  await waitFor(
    "v1 build succeeded",
    async () => {
      const b = await ok(
        adminToken,
        "GET",
        `/sites/${siteSub}/builds/${v1Build.body.buildId}`,
      );
      return b.body.state === "succeeded" ? b.body : null;
    },
    60000,
    200,
  );
  const v1Comp = await ok(
    adminToken,
    "GET",
    `/sites/${siteSub}/builds/${v1Build.body.buildId}/activation`,
  );
  await ok(
    adminToken,
    "POST",
    `/sites/${siteSub}/builds/${v1Build.body.buildId}/activation`,
    {
      confirmed: true,
      comparisonToken: v1Comp.body.comparisonToken,
    },
  );
  await waitReader(
    siteSub,
    "/zh-CN/legacy-v1-check",
    /不可变历史 V1 正文零回归/,
    "Historical V1 Publication renders cleanly",
  );
  // Restore Pub #2 head for final screenshots & Reader responsive checks
  await rollbackSite(adminToken, siteSub, pub2.buildId);
  await waitReader(
    siteSub,
    subChildRoute,
    /子树子文档 v1 正文/,
    "Reader restored to V2 Pub #2",
  );
  markPass(
    "T07: Admin subtree Sources & Navigation UI, nested Reader tree, empty/draft folder pruning, unapproved parent skipping/child promotion, V2 rollback artifact reuse, and V1 zero-regression verified",
  );

  // ------------------- T08: "全部文档" cross-space jump, Search jump, Legacy Deep Link + P8-T008 Governance locate, 1440/390 & axe 0
  // 1) "全部文档" table & cross-space jump into Space Workspace
  await adminPage.goto(`${adminBase}/#/projects/proj_t79/documents`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage.getByText("空间 / 位置路径").waitFor({ timeout: 20000 });
  assert.equal(
    (await adminPage.locator("body").innerText()).includes("Collection"),
    false,
  );
  await adminPage
    .locator(`[data-testid="document-title-${subChildApproved}"]`)
    .click();
  await waitFor(
    "clicking document from 全部文档 opens Space Workspace canonical route",
    async () =>
      adminPage.url().includes(`/spaces/sp_main/docs/${subChildApproved}`),
    15000,
    100,
  );
  await adminPage
    .locator('[data-testid="space-tree-panel"]')
    .waitFor({ timeout: 15000 });
  await axeZero(adminPage, "Admin Space Workspace Document 1440");
  await assertNoHorizontalOverflow(
    adminPage,
    "Admin Space Workspace Document 1440",
  );

  // Desktop tree collapse & expand
  await adminPage.locator('[data-testid="workspace-toggle-tree-btn"]').click();
  assert.equal(
    await adminPage
      .locator('[data-testid="space-tree-panel"]')
      .isVisible()
      .catch(() => false),
    false,
  );
  await adminPage.locator('[data-testid="workspace-toggle-tree-btn"]').click();
  await adminPage
    .locator('[data-testid="space-tree-panel"]')
    .waitFor({ state: "visible" });

  // Also check Folder View 1440 axe & overflow
  await adminPage.goto(
    `${adminBase}/#/projects/proj_t79/spaces/sp_main/folders/${folderA.nodeId}`,
    { waitUntil: "domcontentloaded" },
  );
  await adminPage
    .locator('[data-testid="space-folder-view"]')
    .waitFor({ timeout: 15000 });
  await axeZero(adminPage, "Admin Space Folder View 1440");
  await assertNoHorizontalOverflow(adminPage, "Admin Space Folder View 1440");
  await screenshot(adminPage, "P2-T079-space-folder-1440");

  // 2) Full-site Admin Search hit -> Space Workspace
  const searchDocTitle = "搜索唯一命中标题_UNIFIED_SEARCH_HIT";
  const searchDocId = await createAndApproveDoc(
    "sp_target",
    searchDocTitle,
    kdoc(paragraph("b_search_1", "独特检索词_MEILISEARCH_ZIRCON_998")),
    { approved: false },
  );
  await waitFor(
    "admin search projection indexed new document",
    async () => {
      const s = await core(
        adminToken,
        "GET",
        `/projects/proj_t79/search?q=${encodeURIComponent("MEILISEARCH_ZIRCON_998")}`,
      );
      return s.status === 200 &&
        s.body.items?.some((it) => it.documentId === searchDocId)
        ? s
        : null;
    },
    30000,
    250,
  );
  await adminPage.goto(`${adminBase}/#/projects/proj_t79/search`, {
    waitUntil: "domcontentloaded",
  });
  await adminPage
    .locator('[data-testid="project-search-input"]')
    .fill("MEILISEARCH_ZIRCON_998");
  await adminPage
    .locator('[data-testid="project-search-view"]')
    .getByRole("button", { name: "搜索", exact: true })
    .click();
  await adminPage
    .locator('[data-testid="search-hit-card"]')
    .first()
    .waitFor({ timeout: 15000 });
  await adminPage.locator('[data-testid="search-hit-card"] a').first().click();
  await waitFor(
    "Admin search hit lands directly in target Space Workspace",
    async () =>
      adminPage.url().includes(`/spaces/sp_target/docs/${searchDocId}`),
    15000,
    100,
  );

  // 3) Legacy deep link + P8-T008 Governance inline highlight
  const brokenAnchorDocId = await createAndApproveDoc(
    "sp_main",
    "治理行内高亮测试文档",
    kdoc(
      inline("b_gov_broken", [
        textRun("请查阅 "),
        textRun("缺失脚注九", [linkMark("#missing-foot-9")]),
        textRun(" 获取更多细节。"),
      ]),
    ),
    { parentNodeId: folderA.nodeId, approved: false },
  );

  // Test legacy deep link #/projects/{id}/documents/{docId}?...
  await adminPage.goto(
    `${adminBase}/#/projects/proj_t79/documents/${brokenAnchorDocId}?locale=zh-CN&blockId=b_gov_broken&referenceType=block_link&targetId=missing-foot-9`,
    { waitUntil: "domcontentloaded" },
  );
  await waitFor(
    "legacy deep link resolved to canonical space route and highlighted inline text",
    async () => {
      const u = adminPage.url();
      const inlineCount = await adminPage
        .locator(".block-inline-highlight")
        .count();
      const blockCount = await adminPage
        .locator('.block-highlight[data-block-id="b_gov_broken"]')
        .count();
      return (
        u.includes(`/spaces/sp_main/docs/${brokenAnchorDocId}`) &&
        blockCount === 1 &&
        inlineCount === 1
      );
    },
    20000,
    150,
  );

  // Test Governance Dashboard "定位" button -> Space Workspace + inline highlight
  await adminPage.goto(`${adminBase}/#/projects/proj_t79/governance`, {
    waitUntil: "domcontentloaded",
  });
  const govRow = adminPage.locator(
    `[data-testid="governance-row-${brokenAnchorDocId}"]`,
  );
  await govRow.waitFor({ timeout: 20000 });
  await govRow.getByRole("button", { name: "隐患详情" }).click();
  await govRow
    .getByRole("button", { name: "定位" })
    .waitFor({ timeout: 15000 });
  await govRow.getByRole("button", { name: "定位" }).click();
  await waitFor(
    "Governance 定位 opened Space Workspace with block & inline highlight",
    async () => {
      const u = adminPage.url();
      const inlineText = await adminPage
        .locator(".block-inline-highlight")
        .first()
        .textContent()
        .catch(() => null);
      return (
        u.includes(`/spaces/sp_main/docs/${brokenAnchorDocId}`) &&
        inlineText === "缺失脚注九"
      );
    },
    20000,
    150,
  );
  await screenshot(adminPage, "P2-T079-governance-locate-inline-1440");

  // 4) Reader 1440x900 & 390x844 + Admin 390x844 Sheet Drawer + axe 0
  await readerPage.setViewportSize({ width: 1440, height: 900 });
  await readerPage.goto(readerUrl(siteSub, subChildRoute), {
    waitUntil: "domcontentloaded",
  });
  await readerPage
    .getByText("子树子文档 v1 正文")
    .first()
    .waitFor({ timeout: 15000 });
  await axeZero(readerPage, "Reader nested subtree 1440");
  await assertNoHorizontalOverflow(readerPage, "Reader nested subtree 1440");
  await screenshot(readerPage, "P2-T079-reader-subtree-1440");

  await readerPage.setViewportSize({ width: 390, height: 844 });
  await readerPage.reload({ waitUntil: "domcontentloaded" });
  await readerPage.locator("[data-drawer-open]").click();
  await readerPage.locator("#nav-drawer").waitFor({ state: "visible" });
  await axeZero(readerPage, "Reader nested subtree drawer 390");
  await assertNoHorizontalOverflow(
    readerPage,
    "Reader nested subtree drawer 390",
  );
  await screenshot(readerPage, "P2-T079-reader-subtree-390");

  // Admin 390x844 responsive Space Workspace mobile drawer
  await adminPage.setViewportSize({ width: 390, height: 844 });
  await adminPage.goto(
    `${adminBase}/#/projects/proj_t79/spaces/sp_main/docs/${subChildApproved}?locale=zh-CN`,
    { waitUntil: "domcontentloaded" },
  );
  await adminPage
    .locator('[data-testid="workspace-mobile-tree-btn"]')
    .waitFor({ timeout: 15000 });
  await adminPage.locator('[data-testid="workspace-mobile-tree-btn"]').click();
  await adminPage
    .getByRole("dialog", { name: "空间文档目录树" })
    .waitFor({ state: "visible" });
  await axeZero(adminPage, "Admin Space Workspace mobile drawer 390");
  await screenshot(adminPage, "P2-T079-admin-mobile-drawer-390");
  // Select a node inside drawer -> switches doc & auto-closes drawer
  await adminPage
    .getByRole("dialog", { name: "空间文档目录树" })
    .locator(
      `[data-testid="tree-node-${subParentApproved}"] button:has(.truncate)`,
    )
    .click();
  await waitFor(
    "mobile drawer auto-closed after node selection",
    async () =>
      (await adminPage
        .getByRole("dialog", { name: "空间文档目录树" })
        .count()) === 0 && adminPage.url().includes(subParentApproved),
    15000,
    100,
  );
  await assertNoHorizontalOverflow(
    adminPage,
    "Admin Space Workspace mobile 390",
  );
  await axeZero(adminPage, "Admin Space Workspace mobile 390");

  assert.deepEqual(
    adminErrors,
    [],
    `Admin browser pageerror: ${adminErrors.join("; ")}`,
  );
  markPass(
    "T08: 全部文档 jump, Search jump, legacy deep link & P8-T008 Governance inline highlight, 1440/390 responsive drawer/collapse & axe 0 violations verified with zero page errors",
  );

  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(
    `ALL PASS (${report.passes.length} assertions, ${report.unverified.length} unverified, ${report.screenshots.length} screenshots). Report: ${reportPath}`,
  );
} catch (error) {
  console.error("E2E FAILED:", error);
  for (const st of processStates) {
    if (st.log) {
      console.error(`\n--- ${st.label} tail ---\n${st.log.slice(-4000)}`);
    }
  }
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  for (const srv of servers) {
    srv.close();
  }
  for (const st of processStates) {
    await stopProcess(st);
  }
  for (const name of [pg, s3, meili]) {
    spawnSync("docker", ["rm", "--force", "--volumes", name], {
      stdio: "ignore",
    });
  }
  fs.rmSync(temp, { recursive: true, force: true });
}
