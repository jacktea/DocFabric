// @ts-nocheck
// P2-T063: acceptance harness for the migrated site configuration, build,
// activation and rollback UI.
//
// Disposable PostgreSQL + RustFS + Meilisearch + Core + Worker with the real
// console dist. Every site journey runs through the migrated @docfabric/ui /
// components/patterns surfaces against real Core HTTP:
//  1. UI site creation (dialog), settings save, source configuration with a
//     retained 412 conflict, locale hide/fallback funnel, navigation editing.
//  2. Public-site Audience risk gate: an unconfirmed snapshot is rejected with
//     the per-document pointer; the administrator confirmation through the
//     Access tab relaxes exactly that gate without publishing.
//  3. Preview: real approved content, stale-preview detection after a new
//     approval, and site-theme isolation from console tokens/themes.
//  4. Publication chain: snapshot A build → explicit activation; a failed build
//     (broken artifact storage) keeps the current active pointer; retry with
//     pre-queued auto-activation reaches B; history rollback reuses A's retained
//     artifact without creating a new build.
//  5. Exact candidate: a selected snapshot survives a refresh (never silently
//     replaced by the newest snapshot).
//  6. Permissions: real viewer read-only/frozen surfaces and API 403; axe
//     scans; Esc focus restoration; 1440/390 and pine/midnight checks; a WebKit
//     representative chain on the same stack.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { chromium, webkit } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd(),
  container = `docfabric-p2t063-${process.pid}`,
  storageContainer = `${container}-storage`,
  meiliContainer = `${container}-meili`;
const database = "site_config_test";
const projectId = "project-airplm";
const adminEmail = "admin@example.com";
const viewerEmail = "viewer@example.com";
const password = "DocFabric-Site-2026";
const siteName = "P2-T063 帮助中心";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t063-"));
const evidenceDir = path.resolve(
  process.env.DOCFABRIC_P2T063_EVIDENCE_DIR ?? "logs/P2-T063/acceptance",
);
const consoleDist =
  process.env.DOCFABRIC_P2T063_CONSOLE_DIST ?? "apps/admin-web/dist";
fs.mkdirSync(evidenceDir, { recursive: true });
const migrations = loadMigrations();
const manifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
const meiliImage = (() => {
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]{64})/,
  );
  assert(match, "deploy/compose.yaml must pin Meilisearch by digest");
  return match[1];
})();

const kdoc = (title, text) =>
  JSON.stringify({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: "title",
        attrs: { level: 1 },
        content: [{ type: "text", text: title }],
      },
      {
        type: "paragraph",
        id: "intro",
        content: [{ type: "text", text }],
      },
      {
        type: "callout",
        id: "note",
        attrs: { kind: "tip" },
        content: [
          {
            type: "paragraph",
            id: "note-body",
            content: [
              {
                type: "text",
                text: "站点配置按草稿保存，激活前线上内容不变。",
              },
            ],
          },
        ],
      },
    ],
  });

/** @type {import("node:child_process").ChildProcess[]} */
const processes = [];
/** @type {import("playwright").Browser | undefined} */
let browser;
/** @type {import("playwright").Browser | undefined} */
let webkitBrowser;
/** @type {import("node:http").Server | undefined} */
let frontend;
const passLines = [];
/** @param {string} line */
function markPass(line) {
  passLines.push(line);
  console.log(line);
}
/** @param {string} bin @param {string[]} args @param {object} [options] */
function command(bin, args, options = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(r.status, 0, `${bin} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}
/** @type {(...args: string[]) => string} */
const docker = (...args) => command("docker", args);
/** @param {...string} args */
function dockerOk(...args) {
  return spawnSync("docker", args, { stdio: "ignore" }).status === 0;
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
      database,
    ],
    { input: sql },
  );
/** @param {() => Promise<boolean>} probe @param {string} label @param {number} [ms] */
async function waitValue(probe, label, ms = 30000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
/** @param {() => Promise<boolean>} probe @param {string} label @param {number} [ms] */
async function until(probe, label, ms = 20000) {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      if (await probe()) return;
    } catch {
      // not ready
    }
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

try {
  console.log(
    `P2-T063 acceptance: cwd=${root}; container=${container}; dist=${consoleDist}`,
  );

  // ---- 1. Build binaries, start disposable infrastructure ----
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
  });
  command("go", ["build", "-o", path.join(temp, "worker"), "./cmd/worker"], {
    cwd: path.join(root, "backend"),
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
    manifest.image,
  );
  await until(
    () =>
      Promise.resolve(
        dockerOk(
          "exec",
          container,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
        ),
      ),
    "PostgreSQL readiness",
    30000,
  );
  const pgPort = docker("port", container, "5432/tcp").split(":").at(-1);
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
  const storage = await startObjectStorage(storageContainer);
  const meiliKey = `p2t063-${randomUUID()}`;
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
    "--env",
    `MEILI_MASTER_KEY=${meiliKey}`,
    meiliImage,
  );
  const meiliPort = docker("port", meiliContainer, "7700/tcp")
    .split(":")
    .at(-1);
  const meiliBase = `http://127.0.0.1:${meiliPort}`;
  await until(
    async () => {
      try {
        return (await fetch(`${meiliBase}/health`)).ok;
      } catch {
        return false;
      }
    },
    "Meilisearch health",
    30000,
  );
  const dbEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "site-config-test",
    DOCFABRIC_S3_PREFIX: "site-config-test/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_OIDC_SECRET_KEY:
      "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
  };
  const admin = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "p2t063-admin",
        "--organization-id",
        "site-org",
        "--display-name",
        "站点管理员",
        "--organization-name",
        "Site Org",
        "--email",
        adminEmail,
        "--password",
        password,
      ],
      { cwd: path.join(root, "backend"), env: dbEnv },
    ),
  );
  command(
    "go",
    [
      "run",
      "./cmd/identity-bootstrap",
      "--user-id",
      "p2t063-viewer",
      "--organization-id",
      "site-org",
      "--display-name",
      "只读成员",
      "--organization-name",
      "Site Org",
      "--email",
      viewerEmail,
      "--password",
      password,
    ],
    { cwd: path.join(root, "backend"), env: dbEnv },
  );
  query(
    `UPDATE organization_memberships SET role='viewer' WHERE user_id='p2t063-viewer';
     INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','site-org','AirPLM','zh-CN','site-project-v1');
     INSERT INTO project_memberships VALUES('${projectId}','p2t063-admin','administrator');
     INSERT INTO project_memberships VALUES('${projectId}','p2t063-viewer','viewer');
     UPDATE users SET must_change_password=false WHERE email IN ('${adminEmail}','${viewerEmail}');`,
  );
  // Approved content: a Public guide (v1) and an Internal document that
  // triggers the public-site Audience risk gate.
  query(
    `INSERT INTO spaces(id,project_id,name) VALUES('space-guides','${projectId}','用户指南空间');
     INSERT INTO collections(id,space_id,name) VALUES('col-guides','space-guides','管理员指南');
     INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES
       ('doc-guide','${projectId}','space-guides','guide-v1'),
       ('doc-internal','${projectId}','space-guides','internal-v1');
     INSERT INTO collection_documents(space_id,collection_id,document_id,is_primary) VALUES('space-guides','col-guides','doc-guide',true);
     INSERT INTO document_variants(document_id,locale) VALUES('doc-guide','zh-CN'),('doc-internal','zh-CN');
     INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
       ('doc-guide','zh-CN',1,'w1','快速上手指南 v1','Public','[]','${kdoc("快速上手指南 v1", "本指南说明如何配置站点来源、导航与主题。")}'),
       ('doc-internal','zh-CN',1,'w2','内部运维手册','Internal','[]','${kdoc("内部运维手册", "内部内容在公开站点需要管理员显式风险确认。")}');
     UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('doc-guide','doc-internal');`,
  );
  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const frontendPort = reserve.address().port;
  await new Promise((resolve) => reserve.close(resolve));
  const consoleOrigin = `http://127.0.0.1:${frontendPort}`;
  const coreReserve = http.createServer();
  coreReserve.listen(0, "127.0.0.1");
  await once(coreReserve, "listening");
  const corePort = coreReserve.address().port;
  await new Promise((resolve) => coreReserve.close(resolve));
  const coreBase = `http://127.0.0.1:${corePort}/api/v1`;
  const server = spawn(path.join(temp, "server"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}`,
      DOCFABRIC_CONSOLE_ORIGINS: consoleOrigin,
      DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(server);
  let serverError = "";
  server.stderr.on("data", (chunk) => (serverError += chunk));
  await until(
    async () => {
      try {
        return (await fetch(`http://127.0.0.1:${corePort}/readyz`)).ok;
      } catch {
        return false;
      }
    },
    "Core readiness: " + serverError,
    30000,
  );
  let worker = spawn(path.join(temp, "worker"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
      DOCFABRIC_WORKER_RETRY_BACKOFF: "100ms",
      DOCFABRIC_WORKER_MAX_ATTEMPTS: "3",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(worker);
  console.log(`Stack ready: migrations=${migrations.length}; core=${coreBase}`);

  // ---- 2. Same-origin console: static dist + /api proxy ----
  frontend = http.createServer(async (req, res) => {
    try {
      assert(req.url);
      if (req.url.startsWith("/api/")) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const headers = Object.fromEntries(
          Object.entries(req.headers).flatMap(([key, value]) =>
            value === undefined
              ? []
              : [[key, Array.isArray(value) ? value.join(",") : value]],
          ),
        );
        const upstream = await fetch(`http://127.0.0.1:${corePort}${req.url}`, {
          method: req.method,
          headers,
          redirect: "manual",
          ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
        });
        /** @type {Record<string, string | string[]>} */
        const responseHeaders = {};
        upstream.headers.forEach((value, key) => {
          if (key === "set-cookie" || key === "content-encoding") return;
          responseHeaders[key] = value;
        });
        const cookies = upstream.headers.getSetCookie?.() ?? [];
        if (cookies.length) responseHeaders["set-cookie"] = cookies;
        res.writeHead(upstream.status, /** @type {any} */ (responseHeaders));
        res.end(Buffer.from(await upstream.arrayBuffer()));
        return;
      }
      const pathname = new URL(req.url, "http://local").pathname;
      const file = path.join(
        root,
        consoleDist,
        pathname === "/" ? "index.html" : pathname,
      );
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end();
        return;
      }
      const extension = path.extname(file);
      res.setHeader(
        "Content-Type",
        extension === ".js"
          ? "application/javascript"
          : extension === ".css"
            ? "text/css"
            : extension === ".woff2"
              ? "font/woff2"
              : extension === ".svg"
                ? "image/svg+xml"
                : "text/html",
      );
      res.end(fs.readFileSync(file));
    } catch (error) {
      res.writeHead(500);
      res.end("local proxy failure");
      console.error(error instanceof Error ? error.message : String(error));
    }
  });
  frontend.listen(frontendPort, "127.0.0.1");
  await once(frontend, "listening");

  // ---- 3. Admin API helpers (official bearer token, never SQL for product) ----
  const adminHeaders = {
    Authorization: `Bearer ${admin.bearerToken}`,
    "Content-Type": "application/json",
  };
  /** @param {string} pathname @param {RequestInit} [init] */
  async function api(pathname, init = {}) {
    return fetch(coreBase + pathname, {
      ...init,
      headers: { ...adminHeaders, ...(init.headers ?? {}) },
    });
  }
  /** @param {string} pathname */
  async function apiJson(pathname, init = {}) {
    const response = await api(pathname, init);
    const text = await response.text();
    assert.ok(response.ok, `${pathname}: ${response.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  }

  // ---- 4. First browser session: real login + UI site creation ----
  const siteRoute = (extra = "") =>
    `${consoleOrigin}/#/project/${projectId}/sites${extra}`;
  browser = await chromium.launch({ headless: true });
  console.log(`Chromium ${browser.version()}, viewport 1440x1000`);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const shot = async (name) =>
    page.screenshot({
      path: path.join(evidenceDir, `${name}.png`),
      fullPage: false,
    });
  /** @param {import("playwright").Page} browserPage @param {string} email */
  async function loginAs(browserPage, email) {
    await browserPage.goto(`${consoleOrigin}/#/login`);
    await browserPage.getByLabel("邮箱").fill(email);
    await browserPage.getByLabel("密码").fill(password);
    await browserPage
      .getByRole("button", { name: "登录", exact: true })
      .click();
    await until(
      () => Promise.resolve(!browserPage.url().includes("#/login")),
      `password login ${email}`,
      20000,
    );
  }
  /** @param {string} label @param {string} [scope] @param {string} [exclude] */
  async function axeZero(label, scope, exclude) {
    await page.waitForTimeout(300);
    let builder = new AxeBuilder({ page }).withTags([
      "wcag2a",
      "wcag2aa",
      "wcag21a",
      "wcag21aa",
    ]);
    if (scope) builder = builder.include(scope);
    // The site-theme preview is a user-authored reader surface with its own
    // advisory contrast report; it is not an admin control and must not be
    // restyled to satisfy the console's contrast scan.
    if (exclude) builder = builder.exclude(exclude);
    const result = await builder.analyze();
    assert.deepEqual(
      result.violations,
      [],
      `Axe violations (${label}): ${JSON.stringify(result.violations)}`,
    );
  }
  await loginAs(page, adminEmail);
  markPass("PASS: real password login through the console UI");
  await page.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "pine"),
  );
  await page.goto(siteRoute());
  await page.getByRole("heading", { name: "发布站点", exact: true }).waitFor();
  await page.waitForTimeout(400);
  await axeZero("sites empty list");
  await shot("01-list-empty");

  // Create one site through the migrated dialog (idempotency key + template).
  await page.getByRole("button", { name: "新建站点", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await page.getByLabel("站点名称").fill(siteName);
  await shot("02-create-dialog");
  await page.getByRole("button", { name: "创建站点", exact: true }).click();
  await page.getByRole("heading", { name: siteName, exact: true }).waitFor();
  const siteId = query(
    `SELECT id FROM sites WHERE project_id='${projectId}' AND draft->>'name'='${siteName}'`,
  );
  assert.match(siteId, /^site_/);
  markPass("PASS: UI create dialog creates a Site and opens its exact detail");
  await page.waitForTimeout(300);
  await axeZero("site overview");
  await shot("03-site-overview");

  const gotoDetail = async (tab = "") => {
    await page.goto(
      siteRoute(`?siteId=${siteId}${tab ? `&siteTab=${tab}` : ""}`),
    );
    await page.getByRole("heading", { name: siteName, exact: true }).waitFor();
  };
  const openTab = async (label) => {
    await page.getByRole("button", { name: label, exact: true }).click();
    await page.waitForTimeout(250);
  };
  const saveSettings = async () => {
    await page
      .getByRole("button", { name: "保存站点草稿", exact: true })
      .click();
    await page
      .getByText("已保存到站点草稿；当前 Publication 保持不变。")
      .first()
      .waitFor();
  };

  // ---- 5. Settings: locale policy + hide/fallback funnel ----
  await gotoDetail("settings");
  await page.getByLabel("启用语言（逗号分隔）").fill("zh-CN,en");
  await saveSettings();
  markPass(
    "PASS: settings save writes only the Site draft (current Publication unchanged)",
  );
  const sourcesEtag = async () =>
    (await api(`/sites/${siteId}/sources`)).headers.get("etag") ?? "";
  assert.equal(
    (await apiJson(`/sites/${siteId}`)).draft.enabledLocales.join(","),
    "zh-CN,en",
  );
  await axeZero("site settings");
  await shot("04-site-settings");

  // ---- 6. Sources: UI configuration, hide warnings, retained 412 conflict ----
  await openTab("内容来源");
  await page
    .getByRole("button", { name: "＋ 添加内容来源", exact: true })
    .click();
  await page.getByRole("button", { name: "保存来源草稿", exact: true }).click();
  await page
    .getByText("内容来源已保存到站点草稿；当前 Publication 保持不变。")
    .waitFor();
  const resolution = await apiJson(`/sites/${siteId}/sources/resolution`);
  const en = resolution.locales.find((l) => l.target === "en");
  assert.ok(en, "en target locale resolution exists");
  assert.ok(
    en.hiddenMissingLocale >= 1,
    "hide policy warns and hides missing en translations",
  );
  markPass(
    "PASS: source draft saved through the UI; missing Locale warns and hides (hide policy)",
  );
  await shot("05-sources-hide");

  // 412: edit locally, let another writer advance the row ETag, then save.
  await page.getByLabel("来源名称").first().fill("本地未保存名称");
  const currentSources = await apiJson(`/sites/${siteId}/sources`);
  const rowsForExternal = currentSources.sources;
  const externalEtag = (await api(`/sites/${siteId}/sources`)).headers.get(
    "etag",
  );
  assert.ok(externalEtag);
  const externalResponse = await api(`/sites/${siteId}/sources`, {
    method: "PUT",
    headers: { "If-Match": externalEtag },
    body: JSON.stringify({
      sources: rowsForExternal.map((row) => ({
        ...row,
        label: "外部保存名称",
      })),
    }),
  });
  assert.equal(externalResponse.status, 200);
  await page.getByRole("button", { name: "保存来源草稿", exact: true }).click();
  await page.getByText(/服务器上的来源配置已变化，本地输入已保留/).waitFor();
  assert.equal(
    await page.getByLabel("来源名称").first().inputValue(),
    "本地未保存名称",
  );
  markPass(
    "PASS: source 412 retains local input and offers an explicit reload",
  );
  await page.getByRole("button", { name: "重新加载", exact: true }).click();
  await page.getByLabel("来源名称").first().waitFor();
  await page.waitForFunction(
    () => !document.body.textContent?.includes("服务器上的来源配置已变化"),
  );
  assert.equal(
    await page.getByLabel("来源名称").first().inputValue(),
    "外部保存名称",
  );

  // Fallback policy surfaces every fallback count instead of masquerading.
  await openTab("设置");
  await page.getByLabel("缺失语言策略").click();
  await page.getByRole("option", { name: "显式回退", exact: true }).click();
  await page.getByLabel("回退语言").fill("zh-CN");
  await saveSettings();
  const fallbackResolution = await apiJson(
    `/sites/${siteId}/sources/resolution`,
  );
  const enFallback = fallbackResolution.locales.find((l) => l.target === "en");
  assert.ok(
    enFallback.fallback >= 1,
    "fallback policy counts explicit fallback use",
  );
  markPass(
    "PASS: explicit fallback policy is saved and each fallback is counted (never silent)",
  );
  await openTab("内容来源");
  await page
    .getByText(/显式回退/)
    .first()
    .waitFor();
  await axeZero("site sources");
  await shot("06-sources-fallback");
  // Reduce to the default locale so later snapshots are warning-free.
  await openTab("设置");
  await page.getByLabel("启用语言（逗号分隔）").fill("zh-CN");
  await saveSettings();

  // ---- 7. Audience risk gate: rejection then administrator confirmation ----
  await openTab("发布");
  await page.getByRole("button", { name: "生成快照", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await page.getByRole("button", { name: "确认生成", exact: true }).click();
  await page
    .getByText(/Audience 需管理员风险确认/)
    .first()
    .waitFor();
  assert.match(
    await page
      .getByText(/Audience 需管理员风险确认/)
      .first()
      .innerText(),
    /doc-internal/,
  );
  markPass(
    "PASS: unconfirmed public-site Audience risk rejects the snapshot with the exact document pointer",
  );
  await shot("07-risk-rejected");
  await openTab("访问与鉴权");
  await page.getByText(/待确认的匿名可读范围/).waitFor();
  await page.getByRole("button", { name: "确认公开风险", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "确认公开风险", exact: true })
      .last()
      .isDisabled(),
    true,
  );
  await page.getByRole("checkbox").check();
  await shot("08-risk-dialog");
  await page
    .getByRole("button", { name: "确认公开风险", exact: true })
    .last()
    .click();
  await page.getByText(/公开风险确认已记录/).waitFor();
  await page.getByText(/已确认当前匿名可读范围/).waitFor();
  markPass(
    "PASS: administrator Audience confirmation is explicit, stored and does not publish",
  );
  await axeZero("site access");

  // ---- 8. Navigation: UI page node from the real resolution palette ----
  await openTab("导航");
  await page.getByRole("combobox", { name: "选择要链接的文档" }).click();
  await page.getByRole("option", { name: /快速上手指南/ }).click();
  await page.getByRole("button", { name: "保存导航草稿", exact: true }).click();
  await page
    .getByText("导航已保存到站点草稿；当前 Publication 保持不变。")
    .waitFor();
  const navigation = await apiJson(`/sites/${siteId}/navigation`);
  assert.equal(navigation.nodes.length, 1);
  assert.equal(navigation.nodes[0].documentId, "doc-guide");
  markPass(
    "PASS: navigation draft saves a manual page for the exact document identity",
  );
  await axeZero("site navigation");
  await shot("09-navigation");

  // ---- 9. Theme: closed token override + isolated preview ----
  await openTab("主题");
  await page.getByLabel("品牌主色十六进制值").fill("#0F5B78");
  await page.waitForTimeout(200);
  const themePreviewBg = () =>
    page.evaluate(() => {
      const root = document.querySelector(
        '[data-testid="theme-preview-desktop"] > div',
      );
      return root ? getComputedStyle(root).backgroundColor : null;
    });
  const previewBrand = () =>
    page.evaluate(() => {
      const root = document.querySelector(
        '[data-testid="theme-preview-desktop"] > div',
      );
      const logo = root?.querySelector("span");
      return logo ? getComputedStyle(logo).backgroundColor : null;
    });
  assert.equal(
    await previewBrand(),
    "rgb(15, 91, 120)",
    "local token edit updates the isolated preview immediately",
  );
  await page.getByRole("button", { name: "保存主题草稿", exact: true }).click();
  await page
    .getByText("主题已保存到站点草稿；当前 Publication 保持不变。")
    .waitFor();
  const siteConsolePrimary = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--primary"),
  );
  await page.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "midnight"),
  );
  await page.reload();
  await page.getByRole("heading", { name: siteName, exact: true }).waitFor();
  await page.waitForTimeout(300);
  await openTab("主题");
  assert.equal(
    await previewBrand(),
    "rgb(15, 91, 120)",
    "site theme preview keeps its own token after console theme switch",
  );
  const midnightPrimary = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--primary"),
  );
  assert.notEqual(
    midnightPrimary,
    siteConsolePrimary,
    "console theme actually switched to midnight",
  );
  markPass(
    "PASS: theme preview is isolated from console tokens and Preflight/theme switch",
  );
  await axeZero(
    "site theme (midnight)",
    undefined,
    '[data-testid="theme-preview-desktop"]',
  );
  await shot("10-theme-midnight");

  // ---- 10. Preview: real content, style isolation, stale detection ----
  await openTab("预览与解析");
  await page
    .getByRole("button", { name: "重新解析并预览", exact: true })
    .click();
  await page.getByText("解析有效 · 预览就绪").waitFor({ timeout: 20000 });
  await page
    .getByRole("heading", { name: "快速上手指南 v1", exact: true })
    .first()
    .waitFor();
  const previewAreaBackground = await page.evaluate(() => {
    const article = document.querySelector('[aria-label="快照正文"]');
    let element = article?.parentElement ?? null;
    while (element) {
      if (element.style?.backgroundColor)
        return getComputedStyle(element).backgroundColor;
      element = element.parentElement;
    }
    return null;
  });
  assert.equal(
    previewAreaBackground,
    "rgb(255, 255, 255)",
    "preview background is the exact site theme token, not the console theme",
  );
  markPass(
    "PASS: preview renders the exact approved content with the site theme isolated from the console",
  );
  await axeZero("site preview", undefined, '[aria-label="快照正文"]');
  await shot("11-preview");

  // ---- 11. Snapshot A + explicit activation ----
  await openTab("发布");
  const publicationIds = async () =>
    (await apiJson(`/sites/${siteId}/publications`)).items.map(
      (item) => item.publicationId,
    );
  const beforeA = await publicationIds();
  await page.getByRole("button", { name: "生成快照", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await page.getByRole("button", { name: "确认生成", exact: true }).click();
  const snapshotA = await waitValue(async () => {
    const ids = await publicationIds();
    return ids.find((id) => !beforeA.includes(id));
  }, "snapshot A generation");
  await page.waitForTimeout(300);
  markPass(
    "PASS: snapshot generation succeeds only after the risk confirmation",
  );
  const buildButton = () =>
    page.getByRole("button", { name: "构建此快照", exact: true });
  await buildButton().click();
  await page
    .getByText("构建成功 · 请核对激活状态", { exact: true })
    .first()
    .waitFor({ timeout: 30000 });
  const buildListA = await apiJson(
    `/sites/${siteId}/publications/${snapshotA}/builds`,
  );
  const buildA = buildListA.items[0].buildId;
  markPass(
    "PASS: real Worker builds the exact snapshot candidate (success waits for activation)",
  );
  await page
    .getByRole("button", { name: "比较当前与候选", exact: true })
    .click();
  await page.getByText("发布详情与激活", { exact: true }).waitFor();
  await page.getByRole("button", { name: "激活此候选", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await page.getByRole("button", { name: "确认激活", exact: true }).click();
  await page
    .getByText("激活成功，线上指针已切换至精确成功候选。")
    .waitFor({ timeout: 20000 });
  const siteAfterActivate = await apiJson(`/sites/${siteId}`);
  assert.equal(siteAfterActivate.currentPublicationId, snapshotA);
  const historyA = await apiJson(`/sites/${siteId}/history`);
  assert.equal(historyA.currentBuildId, buildA);
  markPass(
    "PASS: explicit activation switches the atomic live pointer to the exact build (build ≠ activate)",
  );
  await shot("12-activation");

  // ---- 12. New approval makes the preview stale ----
  query(
    `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
       ('doc-guide','zh-CN',2,'w3','快速上手指南 v2','Public','[]','${kdoc("快速上手指南 v2", "v2 修订改写了指南内容，旧预览必须过期。")}');
     UPDATE document_variants SET approved_revision=2 WHERE document_id='doc-guide' AND locale='zh-CN';`,
  );
  await openTab("预览与解析");
  await page.getByRole("button", { name: "检查预览状态", exact: true }).click();
  await page
    .getByText("草稿预览已过期，请重新解析", { exact: true })
    .waitFor({ timeout: 20000 });
  markPass(
    "PASS: a new approval makes the existing preview stale; the old preview cannot be used",
  );

  // ---- 13. Snapshot B: failed build keeps A active; retry + auto-activate ----
  await openTab("发布");
  const beforeB = await publicationIds();
  await page.getByRole("button", { name: "生成快照", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await page.getByRole("button", { name: "确认生成", exact: true }).click();
  let snapshotB;
  try {
    snapshotB = await waitValue(
      async () => {
        const ids = await publicationIds();
        return ids.find((id) => !beforeB.includes(id));
      },
      "snapshot B generation",
      15000,
    );
  } catch (error) {
    throw error;
  }
  await page.waitForTimeout(300);
  // Fault injection: artifact storage is unreachable for the Worker only.
  worker.kill("SIGTERM");
  await once(worker, "exit");
  worker = spawn(path.join(temp, "worker"), [], {
    env: {
      ...dbEnv,
      AWS_ENDPOINT_URL_S3: "http://127.0.0.1:1",
      DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
      DOCFABRIC_WORKER_RETRY_BACKOFF: "100ms",
      DOCFABRIC_WORKER_MAX_ATTEMPTS: "1",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(worker);
  await buildButton().click();
  await page
    .getByText("构建失败", { exact: true })
    .first()
    .waitFor({ timeout: 30000 });
  const activeAfterFailure = await apiJson(`/sites/${siteId}`);
  assert.equal(
    activeAfterFailure.currentPublicationId,
    snapshotA,
    "failed build never changes the current active pointer",
  );
  markPass(
    "PASS: failed build preserves the current Active Publication and is retryable",
  );
  await shot("13-build-failed");
  worker.kill("SIGTERM");
  await once(worker, "exit");
  worker = spawn(path.join(temp, "worker"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
      DOCFABRIC_WORKER_RETRY_BACKOFF: "100ms",
      DOCFABRIC_WORKER_MAX_ATTEMPTS: "3",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(worker);
  // Auto-activation is chosen before queueing; the retry uses that exact intent.
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "重试此构建", exact: true }).click();
  await page
    .getByText("构建成功 · 请核对激活状态", { exact: true })
    .first()
    .waitFor({ timeout: 30000 });
  await until(
    async () =>
      (await apiJson(`/sites/${siteId}`)).currentPublicationId !== snapshotA,
    "auto activation switches the live pointer",
    20000,
  );
  const siteAfterAuto = await apiJson(`/sites/${siteId}`);
  assert.equal(siteAfterAuto.currentPublicationId, snapshotB);
  markPass(
    "PASS: pre-queued auto-activation activates only a warning-free successful build",
  );

  // ---- 14. Selected snapshot survives refresh (exact candidate) ----
  const snapshotButtons = page.locator(
    'section h3:text("不可变快照") ~ ul button[aria-pressed]',
  );
  await page.locator(`button[data-publication-id="${snapshotA}"]`).click();
  await page.waitForTimeout(150);
  const pressedBefore = await page
    .locator('button[aria-pressed="true"]')
    .first()
    .getAttribute("data-publication-id");
  assert.equal(pressedBefore, snapshotA);
  await page.getByRole("button", { name: "刷新发布记录", exact: true }).click();
  await page.waitForTimeout(600);
  const pressedAfter = await page
    .locator('button[aria-pressed="true"]')
    .first()
    .getAttribute("data-publication-id");
  assert.equal(
    pressedAfter,
    snapshotA,
    "a refresh must not replace the user-selected snapshot with the newest one",
  );
  markPass(
    "PASS: refetching publication candidates never replaces the user-confirmed exact snapshot",
  );

  // ---- 15. History rollback: reuse A's retained artifact, no rebuild ----
  const buildCountBefore = Number(
    query(`SELECT count(*) FROM publication_builds WHERE site_id='${siteId}'`),
  );
  await page.getByText("发布历史与回滚", { exact: true }).waitFor();
  const historyItem = page.locator(`article[data-build-id="${buildA}"]`);
  await historyItem
    .getByRole("button", { name: "比较并回滚此制品", exact: true })
    .click();
  await page.getByText("回滚快照差异审查").waitFor();
  await page
    .getByRole("button", { name: "重新激活历史制品", exact: true })
    .click();
  await page.getByRole("dialog").waitFor();
  await page.getByRole("button", { name: "确认回滚", exact: true }).click();
  await page
    .getByText("回滚成功，已复用历史制品并追加切换记录。")
    .waitFor({ timeout: 20000 });
  await until(
    async () =>
      (await apiJson(`/sites/${siteId}`)).currentPublicationId === snapshotA,
    "rollback restores snapshot A",
    20000,
  );
  const buildCountAfter = Number(
    query(`SELECT count(*) FROM publication_builds WHERE site_id='${siteId}'`),
  );
  assert.equal(buildCountAfter, buildCountBefore, "rollback must not build");
  const historyAfter = await apiJson(`/sites/${siteId}/history`);
  assert.equal(historyAfter.currentBuildId, buildA);
  markPass(
    "PASS: rollback reuses the retained successful artifact without rebuilding and restores the exact build pointer",
  );
  await axeZero("publication workspace");
  await shot("14-rollback");

  // ---- 15. Explicit deactivation keeps every Publication/build record ----
  await openTab("设置");
  const beforeDeactivate = await apiJson(`/sites/${siteId}`);
  const publicationsBeforeDeactivate = (await publicationIds()).length;
  const buildsBeforeDeactivate = Number(
    query(`SELECT count(*) FROM publication_builds WHERE site_id='${siteId}'`),
  );
  await page
    .getByRole("button", { name: "停用线上服务…", exact: true })
    .click();
  await page.getByRole("dialog").waitFor();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "确认停用", exact: true }).click();
  await page
    .getByText(/线上访问服务已停用/)
    .first()
    .waitFor();
  const afterDeactivate = await apiJson(`/sites/${siteId}`);
  assert.equal(afterDeactivate.servingState, "deactivated");
  assert.equal(
    afterDeactivate.currentPublicationId,
    beforeDeactivate.currentPublicationId,
    "deactivation does not drop the Active Publication pointer",
  );
  assert.equal((await publicationIds()).length, publicationsBeforeDeactivate);
  assert.equal(
    Number(
      query(
        `SELECT count(*) FROM publication_builds WHERE site_id='${siteId}'`,
      ),
    ),
    buildsBeforeDeactivate,
    "deactivation removes no build record",
  );
  await page
    .getByText(/已停用 \(Deactivated\)/)
    .first()
    .waitFor();
  markPass(
    "PASS: explicit deactivation stops serving but retains the Active Publication, snapshots and builds (one-way, no silent recovery)",
  );
  await axeZero("site settings after deactivation");

  // ---- 16. Keyboard: dialogs Esc and focus restoration ----
  await openTab("发布");
  await page.getByRole("button", { name: "生成快照", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() =>
    document.activeElement?.textContent?.includes("生成快照"),
  );
  markPass(
    "PASS: Esc closes the publish confirmation and restores focus (U05)",
  );

  // Discard confirmation on leaving the dirty settings tab.
  await openTab("设置");
  await page.getByLabel("站点名称").fill(`${siteName} dirty`);
  await page
    .getByRole("button", { name: "返回发布站点列表", exact: true })
    .click();
  await page.getByRole("alertdialog").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() =>
    document.activeElement?.textContent?.includes("返回发布站点列表"),
  );
  assert.equal(
    await page.getByLabel("站点名称").inputValue(),
    `${siteName} dirty`,
  );
  await page
    .getByRole("button", { name: "返回发布站点列表", exact: true })
    .click();
  await page
    .getByRole("button", { name: "放弃更改并返回", exact: true })
    .click();
  await page.getByRole("heading", { name: "发布站点", exact: true }).waitFor();
  await page.waitForFunction(() =>
    document.activeElement?.textContent?.includes("新建站点"),
  );
  markPass(
    "PASS: dirty draft discard requires explicit confirmation; cancel keeps input, confirm returns to the list with focus (U04)",
  );

  // Create dialog Esc focus restoration.
  await page.getByRole("button", { name: "新建站点", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() =>
    document.activeElement?.textContent?.includes("新建站点"),
  );
  markPass("PASS: Esc closes the create dialog and restores focus (U05)");

  // ---- 17. Viewer: no write surface, masked 403, API denial ----
  const viewerContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const viewerPage = await viewerContext.newPage();
  const viewerErrors = [];
  viewerPage.on("pageerror", (error) => viewerErrors.push(error.message));
  await loginAs(viewerPage, viewerEmail);
  await viewerPage.goto(siteRoute(`?siteId=${siteId}&siteTab=publications`));
  await viewerPage
    .getByRole("heading", { name: siteName, exact: true })
    .waitFor();
  await viewerPage
    .getByText("当前账号无访问权限", { exact: true })
    .first()
    .waitFor({ timeout: 15000 });
  assert.equal(
    await viewerPage
      .getByRole("button", { name: "构建此快照", exact: true })
      .count(),
    0,
    "viewer must not see the build action",
  );
  await viewerPage.goto(siteRoute(`?siteId=${siteId}&siteTab=sources`));
  await viewerPage
    .getByRole("heading", { name: siteName, exact: true })
    .waitFor();
  await viewerPage
    .getByText("当前账号无访问权限", { exact: true })
    .first()
    .waitFor();
  assert.equal(
    await viewerPage
      .getByRole("button", { name: "保存来源草稿", exact: true })
      .count(),
    0,
    "viewer must not see the source save action",
  );
  await viewerPage.goto(siteRoute(`?siteId=${siteId}&siteTab=settings`));
  await viewerPage
    .getByRole("heading", { name: siteName, exact: true })
    .waitFor();
  assert.equal(
    await viewerPage.getByLabel("站点名称").isDisabled(),
    true,
    "viewer settings are read-only",
  );
  // The real viewer denial is exercised through its own session cookie by
  // hitting the same-origin console proxy.
  const viewerDenial = await viewerPage.evaluate(async (url) => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "denied-viewer-activation",
      },
      body: JSON.stringify({ comparisonToken: "token-denied" }),
    });
    return response.status;
  }, `${consoleOrigin}/api/v1/sites/${siteId}/builds/build-denied/activation`);
  assert.ok(
    [401, 403].includes(viewerDenial),
    `viewer activation must be denied, got ${viewerDenial}`,
  );
  markPass(
    "PASS: real viewer gets read-only surfaces, masked 403 states and API denial (U07)",
  );
  await viewerContext.close();

  // ---- 18. U02/U06: pine/midnight + 1440/390 zero outer overflow ----
  await page.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "pine"),
  );
  await page.reload();
  await page.getByRole("heading", { name: siteName, exact: true }).waitFor();
  await openTab("设置");
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
    "1440 layout has no page-level horizontal overflow",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole("heading", { name: siteName, exact: true }).waitFor();
  await page.waitForTimeout(300);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
    "390 layout has no page-level horizontal overflow",
  );
  await axeZero("site settings @390");
  await shot("15-responsive-390");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.reload();
  await page.getByRole("heading", { name: siteName, exact: true }).waitFor();

  assert.deepEqual(pageErrors, [], "no page errors in the Chromium journey");
  markPass("PASS: zero pageerror across the Chromium journey");

  // ---- 19. WebKit representative chain ----
  try {
    webkitBrowser = await webkit.launch({ headless: true });
    const webkitContext = await webkitBrowser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    const webkitPage = await webkitContext.newPage();
    const webkitErrors = [];
    webkitPage.on("pageerror", (error) => webkitErrors.push(error.message));
    await loginAs(webkitPage, adminEmail);
    await webkitPage.goto(siteRoute(`?siteId=${siteId}&siteTab=theme`));
    await webkitPage
      .getByRole("heading", { name: siteName, exact: true })
      .waitFor();
    const previewBrand = await webkitPage.evaluate(() => {
      const root = document.querySelector(
        '[data-testid="theme-preview-desktop"] > div',
      );
      const logo = root?.querySelector("span");
      return logo ? getComputedStyle(logo).backgroundColor : null;
    });
    assert.equal(previewBrand, "rgb(15, 91, 120)");
    await webkitPage.goto(siteRoute(`?siteId=${siteId}&siteTab=publications`));
    await webkitPage
      .getByRole("heading", { name: siteName, exact: true })
      .waitFor();
    await webkitPage
      .locator(`button[data-publication-id="${snapshotA}"]`)
      .first()
      .waitFor();
    await webkitPage
      .getByRole("button", { name: "生成快照", exact: true })
      .click();
    await webkitPage.getByRole("dialog").waitFor();
    await webkitPage.keyboard.press("Escape");
    await webkitPage.waitForFunction(() =>
      document.activeElement?.textContent?.includes("生成快照"),
    );
    assert.deepEqual(webkitErrors, [], "no page errors in the WebKit chain");
    markPass(
      `PASS: WebKit ${webkitBrowser.version()} representative chain (login → theme isolation → publication pointer → Esc focus)`,
    );
    await webkitBrowser.close();
    webkitBrowser = undefined;
  } catch (error) {
    console.error("WebKit representative chain failed:", error);
    throw error;
  }

  console.log(
    `P2-T063 acceptance complete: ${passLines.length} PASS groups; ${evidenceDir}`,
  );
  fs.writeFileSync(
    path.join(evidenceDir, "pass-lines.json"),
    JSON.stringify(passLines, null, 2),
  );
} finally {
  await webkitBrowser?.close().catch(() => undefined);
  await browser?.close().catch(() => undefined);
  for (const process of processes) process.kill("SIGTERM");
  if (frontend) await new Promise((resolve) => frontend.close(resolve));
  for (const name of [meiliContainer, storageContainer, container])
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
}
