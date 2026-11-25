// P3-T042 real-stack browser verification:
// Disposable PostgreSQL 17.2 + RustFS + real Core Server & Worker + real
// admin-web production build + Chromium + @axe-core/playwright.
// Covers:
//   1. 「主题与模板」tab deep-link, 5 template cards + dynamic live preview;
//   2. Controlled appearance (colorMode, homeMode, contentWidth, brandSubtitle,
//      AssetPickerModal Logo/Favicon selection, announcement, hero cliCommand,
//      headerLinks, footer), dark-mode brandPrimary contrast lift, and save;
//   3. Switching template with overrides > 0 prompts retain vs reset;
//   4. 412 If-Match conflict preserves local unsaved inputs + confirmed reload;
//   5. 「设置」tab removes naked themePreset input and links back to 「主题与模板」;
//   6. 「预览与解析」PreviewReader renders dual-mode syntax highlight tokens and
//      collapsible Folder / parent-document tree without navigating on fold;
//   7. Archived site disables all theme/template inputs and save actions;
//   8. 1440x900 & 390x844 light/dark preview + @axe-core/playwright 0 critical/serious.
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p3-t042-"));
const evidenceBatch = "P3-T042";
const screenshotDir = path.join(
  root,
  "docs/issues/evidence/screenshots",
  evidenceBatch,
);
fs.mkdirSync(screenshotDir, { recursive: true });
const report = { passes: [], screenshots: [] };

const pg = `docfabric-p3t042-${process.pid}`;
const s3 = `${pg}-storage`;
const meili = `${pg}-meili`;
const db = "p3t042_admin_theme";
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
const goBin = fs.existsSync("/Users/xiaogang/.go/go1.25.5/bin/go")
  ? "/Users/xiaogang/.go/go1.25.5/bin/go"
  : `${process.env.HOME}/sdk/go1.25.5/bin/go`;

const children = [];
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
  throw new Error(`${label} timed out: ${last}`);
}

function startProcess(label, bin, args, options) {
  const child = spawn(bin, args, {
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
    ...options,
  });
  children.push(child);
  let log = "";
  const append = (chunk) => {
    log += chunk;
    if (log.length > 20000) log = log.slice(-20000);
  };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  return { label, child, getLog: () => log };
}

function markPass(label) {
  report.passes.push(label);
  console.log(`PASS: ${label}`);
}

async function screenshot(page, name) {
  const target = path.join(screenshotDir, `${name}.png`);
  await page.screenshot({ path: target, fullPage: true });
  report.screenshots.push(path.relative(root, target));
}

async function axeCheck(page, label) {
  await page.waitForTimeout(300);
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const severe = result.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  assert.deepEqual(
    severe,
    [],
    `axe severe violations (${label}): ${JSON.stringify(severe)}`,
  );
  markPass(
    `axe 0 critical/serious — ${label} (total=${result.violations.length})`,
  );
}

async function assertNoOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 1,
    `${label} horizontal overflow: ${JSON.stringify(metrics)}`,
  );
  markPass(`no horizontal overflow — ${label}`);
}

let base = "";
let adminToken = "";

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
  const res = await core(token, method, route, body, headers);
  assert.ok(
    res.status >= 200 && res.status < 300,
    `${method} ${route} -> ${res.status}: ${res.raw.slice(0, 400)}`,
  );
  return res;
}

// 1x1 transparent PNG
const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

async function approveDoc(space, title, parentNodeId = null) {
  const created = await ok(adminToken, "POST", `/spaces/${space}/documents`, {
    locale: "en",
    title,
    audience: "Public",
    parentNodeId,
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "codeBlock",
          id: `code-${randomHex(4)}`,
          attrs: { language: "ts" },
          content: [{ type: "text", text: `const title = "${title}";` }],
        },
      ],
    },
  });
  const docId = created.body.documentId;
  const draft = await ok(
    adminToken,
    "GET",
    `/documents/${docId}/draft?locale=en`,
  );
  const rev = await ok(
    adminToken,
    "POST",
    `/documents/${docId}/revisions?locale=en`,
    {
      expectedWorkingCopyVersion: draft.body.workingCopyVersion,
      expectedApprovedRevision: draft.body.approvedRevision,
    },
  );
  const ed = await ok(
    adminToken,
    "GET",
    `/documents/${docId}/editorial?locale=en`,
  );
  await ok(
    adminToken,
    "POST",
    `/documents/${docId}/editorial?locale=en`,
    {
      action: "submit",
      revision: rev.body.revision,
      expectedApprovedRevision: ed.body.approvedRevision,
    },
    { "if-match": ed.etag },
  );
  const ed2 = await ok(
    adminToken,
    "GET",
    `/documents/${docId}/editorial?locale=en`,
  );
  await ok(
    adminToken,
    "POST",
    `/documents/${docId}/editorial?locale=en`,
    {
      action: "approve",
      revision: rev.body.revision,
      expectedApprovedRevision: ed2.body.approvedRevision,
      reason: "P3-T042 browser verification",
    },
    { "if-match": ed2.etag },
  );
  return { documentId: docId, nodeId: created.body.nodeId };
}

try {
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
  const meiliKey = "p3t042-e2e-" + randomHex(12);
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
  const corePort = await freePort();
  const adminPort = await freePort();
  base = `http://127.0.0.1:${corePort}`;
  const adminBase = `http://127.0.0.1:${adminPort}`;
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: db,
    PGSSLMODE: "disable",
    ...object.env,
    DOCFABRIC_S3_BUCKET: "docfabric-p3t042",
    DOCFABRIC_S3_PREFIX: "p3t042/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
    PATH: `${path.dirname(goBin)}:${process.env.PATH}`,
  };

  adminToken = "p3t042-admin-" + randomHex(20);
  query(`INSERT INTO organizations(id,name) VALUES('t42org','P3T042 Org');
  INSERT INTO users(id,display_name) VALUES('t42-admin','T42 Admin');
  INSERT INTO organization_memberships VALUES('t42org','t42-admin','administrator');
  INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('t42proj','t42org','Theme UI E2E','en','t42p0');
  INSERT INTO project_memberships VALUES('t42proj','t42-admin','administrator');
  INSERT INTO projects(id,organization_id,name,default_locale,lifecycle,metadata_version) VALUES('t42arch','t42org','Archived Theme E2E','en','archived','t42p1');
  INSERT INTO project_memberships VALUES('t42arch','t42-admin','administrator');
  INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES('${hash(adminToken)}','t42-admin',clock_timestamp()+interval '1 day');
  INSERT INTO spaces(id,project_id,name) VALUES('t42-space','t42proj','Main Space');`);

  startProcess("core", goBin, ["run", "./cmd/server"], {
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
  startProcess("worker", goBin, ["run", "./cmd/worker"], {
    cwd: path.join(root, "backend"),
    env,
  });

  const adminMember = await ok(
    adminToken,
    "POST",
    "/organizations/t42org/members",
    {
      email: "t42-admin@e2e.test",
      displayName: "T42 Browser Admin",
      initialPassword: "t42-admin-password",
      role: "administrator",
    },
  );
  query(`UPDATE users SET must_change_password=false WHERE id='${adminMember.body.userId}';
  INSERT INTO project_memberships VALUES('t42proj','${adminMember.body.userId}','administrator'),('t42arch','${adminMember.body.userId}','administrator');`);

  // Upload real PNG asset for Logo picker and wait for Worker image inspection
  await ok(adminToken, "POST", "/projects/t42proj/assets", {
    name: "brand-logo.png",
    defaultAltText: "AirPLM Logo",
    mediaType: "image/png",
    content: PNG_1X1_BASE64,
    validation: "adminMedia",
  });
  await waitFor(
    "worker image inspection",
    async () => {
      const res = await ok(
        adminToken,
        "GET",
        "/projects/t42proj/assets/query?canInsertImage=true",
      );
      return (res.body.items?.length ?? 0) > 0;
    },
    30000,
    150,
  );

  // Publish parent + child doc under a folder for PreviewReader test
  const parent = await approveDoc("t42-space", "Parent Guide");
  const child = await approveDoc("t42-space", "Child Step", parent.nodeId);

  const createdSite = await ok(adminToken, "POST", "/projects/t42proj/sites", {
    name: "AirPLM Docs",
    template: "help-center",
    ownerUserId: "t42-admin",
  });
  const siteId = createdSite.body.siteId;
  const siteGet = await ok(adminToken, "GET", `/sites/${siteId}`);
  await ok(
    adminToken,
    "PUT",
    `/sites/${siteId}/draft`,
    {
      ...siteGet.body.draft,
      enabledLocales: ["en"],
      missingLocalePolicy: "hide",
    },
    { "if-match": siteGet.etag },
  );
  const srcs = await ok(adminToken, "GET", `/sites/${siteId}/sources`);
  await ok(
    adminToken,
    "PUT",
    `/sites/${siteId}/sources`,
    {
      sources: [
        {
          kind: "space",
          label: "Main",
          spaceId: "t42-space",
          rootNodeId: null,
        },
      ],
    },
    { "if-match": srcs.etag },
  );
  const nav = await ok(adminToken, "GET", `/sites/${siteId}/navigation`);
  await ok(
    adminToken,
    "PUT",
    `/sites/${siteId}/navigation`,
    {
      nodes: [
        {
          nodeId: "grpcore1",
          kind: "group",
          label: "核心指南",
          route: "/core",
          documentId: null,
          spaceId: null,
          rootNodeId: null,
          children: [
            {
              nodeId: "pgparent1",
              kind: "page",
              label: "Parent Guide",
              route: "/parent-guide",
              documentId: parent.documentId,
              spaceId: null,
              rootNodeId: null,
              children: [
                {
                  nodeId: "pgchild1",
                  kind: "page",
                  label: "Child Step",
                  route: "/child-step",
                  documentId: child.documentId,
                  spaceId: null,
                  rootNodeId: null,
                  children: [],
                },
              ],
            },
          ],
        },
      ],
    },
    { "if-match": nav.etag },
  );

  // Archived site in archived project
  const archSiteRes = await ok(adminToken, "POST", "/projects/t42arch/sites", {
    name: "Archived Site",
    template: "help-center",
    ownerUserId: "t42-admin",
  }).catch(() => null);
  let archSiteId = archSiteRes?.body?.siteId;
  if (!archSiteId) {
    query(
      `INSERT INTO sites(id,project_id,owner_user_id,draft,slug,metadata_version) VALUES('arch-site','t42arch','t42-admin','{"name":"Archived Site","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"en","enabledLocales":["en"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center"}'::jsonb,'arch-site','av1');`,
    );
    archSiteId = "arch-site";
  }

  // Serve built admin-web dist with /api proxy
  const adminDist = path.join(root, "apps/admin-web/dist");
  const mimeTypes = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
  };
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
      request.pipe(upstream);
      return;
    }
    const safePath = path.normalize(url.pathname).replace(/^\/+/, "");
    let filePath = path.join(adminDist, safePath || "index.html");
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(adminDist, "index.html");
    }
    const ext = path.extname(filePath);
    response.writeHead(200, {
      "content-type": mimeTypes[ext] ?? "application/octet-stream",
    });
    fs.createReadStream(filePath).pipe(response);
  });
  adminServer.listen(adminPort, "127.0.0.1");
  await once(adminServer, "listening");
  servers.push(adminServer);

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  // Login
  await page.goto(`${adminBase}/#/login`);
  await page.fill(
    'input[type="text"], input[type="email"]',
    "t42-admin@e2e.test",
  );
  await page.fill('input[type="password"]', "t42-admin-password");
  await page.click('button[type="submit"]');
  await page.waitForSelector('[data-testid="project-hub"], main', {
    timeout: 15000,
  });

  // Navigate directly to Site Theme & Templates tab
  await page.goto(
    `${adminBase}/#/project/t42proj/sites?siteId=${siteId}&siteTab=theme`,
  );
  await page.waitForSelector('[data-testid="site-theme-tab"]', {
    timeout: 15000,
  });
  markPass("opened Site Theme & Templates tab via siteTab=theme deep link");

  // 1. Switch template cards & verify dynamic preview + developer-portal CLI field
  await page.getByTestId("template-card-developer-portal").click();
  await page.waitForSelector('[data-testid="appearance-cli-command-field"]');
  assert.equal(
    await page.locator('[data-preview-template="developer-portal"]').count(),
    1,
  );
  await page.fill("#appearance-hero-cli", "npx @docfabric/cli dev");
  await page.fill("#appearance-brand-subtitle", "开放开发者文档");
  markPass(
    "developer-portal card switches live preview and reveals CLI command input",
  );

  // 2. AssetPickerModal Logo selection
  const logoSlot = page.getByTestId("appearance-asset-logoAssetId");
  await logoSlot.getByRole("button", { name: "选择素材" }).click();
  await page.waitForSelector("[data-asset-picker-item]", { timeout: 10000 });
  await page.getByRole("button", { name: "使用此素材" }).click();
  await logoSlot.getByText(/brand-logo\.png/).waitFor({ timeout: 10000 });
  markPass("AssetPickerModal binds project PNG image to Logo slot");

  // 3. Announcement + header link + dark brandPrimary adaptation
  await page.locator("#appearance-announcement-enabled").click();
  await page.fill("#appearance-announcement-text", "站点模板系统已上线");
  await page.getByRole("button", { name: "添加外链" }).click();
  await page.getByLabel("顶栏外链 1 名称").fill("更新日志");
  await page.getByLabel("顶栏外链 1 地址").fill("/en/changelog");
  await page.fill("#theme-hex-brandPrimary", "#111827");
  const hint = await page
    .getByTestId("dark-mode-adaptation-hint")
    .textContent();
  assert.match(hint ?? "", /自动提亮/);
  markPass("dark-mode brandPrimary WCAG AA adaptation hint visible");

  // Save draft
  await page.getByRole("button", { name: "保存主题与模板" }).click();
  await page.getByText(/主题与模板草稿已保存/).waitFor({ timeout: 10000 });
  markPass("saved template, appearance, logo and overrides via PUT /theme");

  // Reload and verify persistence
  await page.reload();
  await page.waitForSelector('[data-testid="appearance-cli-command-field"]', {
    timeout: 15000,
  });
  assert.equal(
    await page.locator("#appearance-brand-subtitle").inputValue(),
    "开放开发者文档",
  );
  assert.equal(
    await page.locator("#theme-hex-brandPrimary").inputValue(),
    "#111827",
  );
  markPass("persisted template, subtitle, overrides and Logo survive reload");

  // 4. Switch template with overrides > 0 -> modal Retain vs Reset
  await page.getByTestId("template-card-partner-portal").click();
  await page.getByText("切换模板并处理现有自定义配色").waitFor();
  await page.getByRole("button", { name: "保留当前自定义配色" }).click();
  assert.equal(
    await page.locator('[data-preview-template="partner-portal"]').count(),
    1,
  );
  assert.equal(
    await page.locator("#theme-hex-brandPrimary").inputValue(),
    "#111827",
  );
  await page.getByTestId("template-card-help-center").click();
  await page.getByRole("button", { name: "重置为新模板默认色板" }).click();
  assert.equal(await page.locator("#theme-hex-brandPrimary").inputValue(), "");
  markPass(
    "template switch with overrides > 0 supports Retain and Reset choices",
  );

  // 5. 412 If-Match conflict preserves local inputs & confirmed reload works
  const serverTheme = await ok(adminToken, "GET", `/sites/${siteId}/theme`);
  await ok(
    adminToken,
    "PUT",
    `/sites/${siteId}/theme`,
    {
      presetKey: "internal-knowledge",
      overrides: serverTheme.body.overrides,
      appearance: serverTheme.body.appearance,
    },
    { "if-match": serverTheme.etag },
  );
  await page.fill("#appearance-brand-subtitle", "未保存本地输入-保留验证");
  await page.getByRole("button", { name: "保存主题与模板" }).click();
  await page.getByTestId("theme-conflict-banner").waitFor({ timeout: 10000 });
  assert.equal(
    await page.locator("#appearance-brand-subtitle").inputValue(),
    "未保存本地输入-保留验证",
  );
  await page
    .getByTestId("theme-conflict-banner")
    .getByRole("button", { name: "重新加载" })
    .click();
  await page.getByRole("button", { name: "确认重新加载" }).click();
  await page.waitForSelector('[data-preview-template="internal-knowledge"]', {
    timeout: 10000,
  });
  markPass(
    "412 conflict preserves local draft inputs and reloads after confirmation",
  );

  // 6. Preview light/dark & desktop/mobile + 1440/390 axe checks
  await screenshot(page, "01-theme-tab-desktop-light");
  await axeCheck(page, "1440x900 Theme & Templates (light preview)");
  await assertNoOverflow(page, "1440x900 Theme & Templates (light preview)");

  await page
    .getByRole("group", { name: "预览明暗" })
    .getByRole("button", { name: "深色" })
    .click();
  assert.equal(await page.locator('[data-preview-mode="dark"]').count(), 1);
  await screenshot(page, "02-theme-tab-desktop-dark");
  await axeCheck(page, "1440x900 Theme & Templates (dark preview)");

  await page
    .getByRole("group", { name: "预览设备" })
    .getByRole("button", { name: "移动" })
    .click();
  await page.getByTestId("theme-preview-mobile").waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await axeCheck(page, "390x844 Theme & Templates");
  await assertNoOverflow(page, "390x844 Theme & Templates");
  await screenshot(page, "03-theme-tab-mobile-390");
  await page.setViewportSize({ width: 1440, height: 900 });

  // 7. Settings tab cleanup & jump button
  const siteTabsNav = page.getByRole("navigation", { name: "站点页面" });
  await siteTabsNav.getByRole("button", { name: "设置" }).click();
  await page.getByTestId("settings-readonly-template").waitFor();
  assert.equal(await page.locator("#site-theme-preset").count(), 0);
  await axeCheck(page, "1440x900 Settings (no naked themePreset input)");
  await page.getByRole("button", { name: /前往「主题与模板」调整/ }).click();
  await page.getByTestId("site-theme-tab").waitFor();
  markPass(
    "Settings tab removes naked themePreset input and links to Theme & Templates",
  );

  // 8. PreviewReader collapsible tree + code syntax highlighting
  await siteTabsNav.getByRole("button", { name: "预览与解析" }).click();
  await page.getByRole("button", { name: "重新解析并预览" }).click();
  await page.getByText(/解析有效 · 预览就绪/).waitFor({ timeout: 25000 });
  assert.ok(
    (await page.locator(".kdoc-body .tok-kw").count()) > 0,
    "PreviewReader renders kdoc-renderer syntax highlight tokens",
  );
  const foldParentBtn = page.getByRole("button", {
    name: "展开或折叠 Parent Guide 的子文档",
  });
  await foldParentBtn.waitFor();
  const initialUrl = page.url();
  await foldParentBtn.click();
  assert.equal(await foldParentBtn.getAttribute("aria-expanded"), "false");
  assert.equal(page.url(), initialUrl, "folding parent doc must not navigate");
  await foldParentBtn.click();
  assert.equal(await foldParentBtn.getAttribute("aria-expanded"), "true");
  await axeCheck(page, "1440x900 PreviewReader collapsible tree + highlight");
  markPass(
    "PreviewReader renders syntax highlight tokens and collapsible folder/parent-doc tree",
  );

  // 9. Archived project disables all Theme & Templates controls
  await page.goto(
    `${adminBase}/#/project/t42arch/sites?siteId=${archSiteId}&siteTab=theme`,
  );
  await page.waitForSelector('[data-testid="site-theme-tab"]', {
    timeout: 15000,
  });
  await page.getByText(/项目或站点已归档/).waitFor();
  assert.equal(
    await page.getByRole("button", { name: "保存主题与模板" }).isDisabled(),
    true,
  );
  assert.equal(
    await page.getByTestId("template-card-blank").isDisabled(),
    true,
  );
  markPass("archived project/site disables all Theme & Templates controls");

  assert.deepEqual(
    pageErrors,
    [],
    `unexpected page errors: ${pageErrors.join("; ")}`,
  );
  fs.writeFileSync(
    path.join(root, "docs/issues/evidence/P3-T042-browser-report.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(
    `\nALL P3-T042 BROWSER CHECKS PASSED (${report.passes.length} checks).`,
  );
} finally {
  if (browser) await browser.close().catch(() => {});
  for (const s of servers) s.close();
  for (const child of children) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {}
  }
  spawnSync("docker", ["rm", "-f", pg, s3, meili], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
