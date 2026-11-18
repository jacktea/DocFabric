// @ts-nocheck
// P2-T068: Real Core + PostgreSQL + RustFS + Meilisearch + Chromium acceptance
// for <CopyableId /> and UI ID denoising across TeamsHub, MembersPermissionsView,
// SpaceContentStructureTab, SnippetManagementView, DocumentReferencePicker,
// DocumentEditor, ApiDefinitionDetailView, IdentityIntegration,
// ProjectSettingsView, OrganizationSettings, VersionManagementView, AssetManagementView.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import zlib from "node:zlib";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd();
const container = `docfabric-p2t068-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const database = "p2_t068_acceptance";
const projectId = "project-airplm";
const orgAlpha = "org-alpha-long-identifier-check";
const adminEmail = "admin@example.com";
const dupAEmail = "dup-a@example.com";
const dupBEmail = "dup-b@example.com";
const viewerEmail = "viewer@example.com";
const password = "DocFabric-P2T068-2026";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t068-"));
const evidenceDir = path.resolve(
  process.env.DOCFABRIC_P2T068_EVIDENCE_DIR ?? "logs/P2-T068/acceptance",
);
const consoleDist =
  process.env.DOCFABRIC_P2T068_CONSOLE_DIST ?? "apps/admin-web/dist";
fs.mkdirSync(evidenceDir, { recursive: true });

const migrations = loadMigrations();
const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
const meiliImage = (() => {
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin Meilisearch by digest");
  return match[1];
})();

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(zlib.crc32(Buffer.concat([typeBuf, data])) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeSolidPng(width, height) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rowBytes = 1 + width * 3;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowBytes;
    raw[rowOff] = 0;
    for (let x = 0; x < width; x++) {
      raw[rowOff + 1 + x * 3] = 0x1a;
      raw[rowOff + 2 + x * 3] = 0x5e;
      raw[rowOff + 3 + x * 3] = 0x48;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    sig,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", idat),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const PNG_64 = makeSolidPng(64, 64);

const kdocBody = (title, text) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "heading",
      id: "h-main",
      attrs: { level: 1 },
      content: [{ type: "text", text: title }],
    },
    {
      type: "paragraph",
      id: "p-intro",
      content: [{ type: "text", text }],
    },
  ],
});

/** @type {import("node:child_process").ChildProcess[]} */
const processes = [];
/** @type {import("playwright").Browser | undefined} */
let browser;
/** @type {import("node:http").Server | undefined} */
let frontend;
const passLines = [];

function markPass(line) {
  passLines.push(line);
  console.log(line);
}

function command(bin, args, options = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(
    r.status,
    0,
    `${bin} ${args.join(" ")} failed: ${r.stderr || r.stdout}`,
  );
  return r.stdout.trim();
}

const docker = (...args) => command("docker", args);
function dockerOk(...args) {
  return spawnSync("docker", args, { stdio: "ignore" }).status === 0;
}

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

async function until(probe, label, ms = 25000) {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      const value = await probe();
      if (value) return value;
    } catch {
      // retry
    }
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

try {
  console.log(
    `P2-T068 real-stack acceptance: cwd=${root}; container=${container}; dist=${consoleDist}`,
  );
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
    env: { ...process.env, GOTOOLCHAIN: "local" },
  });
  command("go", ["build", "-o", path.join(temp, "worker"), "./cmd/worker"], {
    cwd: path.join(root, "backend"),
    env: { ...process.env, GOTOOLCHAIN: "local" },
  });
  const manifest = JSON.parse(
    fs.readFileSync("backend/migrations/manifest.json", "utf8"),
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
    manifest.image,
  );
  await until(
    () =>
      dockerOk(
        "exec",
        container,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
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
  const meiliKey = `p2t068-${randomUUID()}`;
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
  await until(async () => {
    try {
      return (await fetch(`${meiliBase}/health`)).ok;
    } catch {
      return false;
    }
  }, "Meilisearch health");

  const dbEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "p2t068-acceptance",
    DOCFABRIC_S3_PREFIX: "p2t068-acceptance/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_OIDC_SECRET_KEY:
      "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
  };

  const bootstrapUser = (userId, displayName, email) => {
    const parsed = JSON.parse(
      command(
        "go",
        [
          "run",
          "./cmd/identity-bootstrap",
          "--user-id",
          userId,
          "--organization-id",
          orgAlpha,
          "--display-name",
          displayName,
          "--organization-name",
          "Alpha 组织",
          "--email",
          email,
          "--password",
          password,
        ],
        { cwd: path.join(root, "backend"), env: dbEnv },
      ),
    );
    return { ...parsed, userId };
  };

  const admin = bootstrapUser("usr_p2t068_admin_001", "唯一管理员", adminEmail);
  const dupUserA = bootstrapUser(
    "usr_p2t068_dup_aaaa11",
    "同名成员",
    dupAEmail,
  );
  const dupUserB = bootstrapUser(
    "usr_p2t068_dup_bbbb22",
    "同名成员",
    dupBEmail,
  );
  const viewer = bootstrapUser(
    "usr_p2t068_viewer_001",
    "只读观察者",
    viewerEmail,
  );

  query(`
    UPDATE organization_memberships SET role='viewer' WHERE organization_id='${orgAlpha}' AND user_id='${viewer.userId}';
    UPDATE users SET must_change_password=false;
    INSERT INTO projects(id, organization_id, name, default_locale, metadata_version) VALUES('${projectId}', '${orgAlpha}', 'AirPLM', 'zh-CN', 'v1');
    INSERT INTO project_memberships(project_id, user_id, role) VALUES
      ('${projectId}', '${admin.userId}', 'administrator'),
      ('${projectId}', '${dupUserA.userId}', 'editor'),
      ('${projectId}', '${dupUserB.userId}', 'reviewer'),
      ('${projectId}', '${viewer.userId}', 'viewer');
  `);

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
  let serverErr = "";
  server.stderr.on("data", (d) => (serverErr += d));
  await until(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${corePort}/readyz`)).ok;
    } catch {
      return false;
    }
  }, "Core readiness: " + serverErr);

  frontend = http.createServer(async (req, res) => {
    try {
      if (req.url?.startsWith("/api/")) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const headers = Object.fromEntries(
          Object.entries(req.headers).flatMap(([k, v]) =>
            v === undefined ? [] : [[k, Array.isArray(v) ? v.join(",") : v]],
          ),
        );
        const upstream = await fetch(`http://127.0.0.1:${corePort}${req.url}`, {
          method: req.method,
          headers,
          redirect: "manual",
          ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
        });
        const responseHeaders = {};
        upstream.headers.forEach((value, key) => {
          if (key === "set-cookie" || key === "content-encoding") return;
          responseHeaders[key] = value;
        });
        const cookies = upstream.headers.getSetCookie?.() ?? [];
        if (cookies.length) responseHeaders["set-cookie"] = cookies;
        res.writeHead(upstream.status, responseHeaders);
        res.end(Buffer.from(await upstream.arrayBuffer()));
        return;
      }
      const pathname = new URL(req.url ?? "/", "http://local").pathname;
      const file = path.join(
        root,
        consoleDist,
        pathname === "/" ? "index.html" : pathname,
      );
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404).end();
        return;
      }
      const ext = path.extname(file);
      res.setHeader(
        "Content-Type",
        ext === ".js"
          ? "application/javascript"
          : ext === ".css"
            ? "text/css"
            : ext === ".woff2"
              ? "font/woff2"
              : ext === ".woff"
                ? "font/woff"
                : ext === ".json"
                  ? "application/json"
                  : ext === ".svg"
                    ? "image/svg+xml"
                    : ext === ".png"
                      ? "image/png"
                      : "text/html",
      );
      res.end(fs.readFileSync(file));
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
  });
  frontend.listen(frontendPort, "127.0.0.1");
  await once(frontend, "listening");

  const api = async (pathname, init = {}, token = admin.bearerToken) =>
    fetch(coreBase + pathname, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });
  const apiJson = async (pathname, init = {}, token = admin.bearerToken) => {
    const r = await api(pathname, init, token);
    const t = await r.text();
    assert.ok(r.ok, `${pathname} -> ${r.status}: ${t}`);
    return t ? JSON.parse(t) : undefined;
  };

  // Seed real 45+ char entities via Core HTTP APIs
  const team1 = await apiJson(`/organizations/${orgAlpha}/teams`, {
    method: "POST",
    headers: { "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      name: "文档工程团队",
      description: "负责知识架构",
      memberIds: [admin.userId],
    }),
  });
  const team2 = await apiJson(`/organizations/${orgAlpha}/teams`, {
    method: "POST",
    headers: { "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      name: "质量保障团队",
      description: "负责审校质量",
      memberIds: [dupUserA.userId],
    }),
  });
  const space = await apiJson(`/projects/${projectId}/spaces`, {
    method: "POST",
    headers: { "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      name: "安装指南空间",
      slug: "install-guide",
      defaultLocale: "zh-CN",
      defaultAudience: "Public",
    }),
  });
  const restrictedSpace = await apiJson(`/projects/${projectId}/spaces`, {
    method: "POST",
    headers: { "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      name: "内部受限空间",
      slug: "internal-restricted",
      defaultLocale: "zh-CN",
      defaultAudience: "Internal",
    }),
  });
  // Make restrictedSpace restricted so viewer cannot see its documents
  const restrictedPerm = await api(
    `/projects/${projectId}/permissions?spaceId=${encodeURIComponent(restrictedSpace.spaceId)}`,
  );
  await apiJson(
    `/projects/${projectId}/permissions?spaceId=${encodeURIComponent(restrictedSpace.spaceId)}`,
    {
      method: "PUT",
      headers: { "If-Match": restrictedPerm.headers.get("ETag") },
      body: JSON.stringify({
        userId: admin.userId,
        role: "administrator",
        mode: "restricted",
      }),
    },
  );
  const collection = await apiJson(`/spaces/${space.spaceId}/collections`, {
    method: "POST",
    headers: { "Idempotency-Key": randomUUID() },
    body: JSON.stringify({ name: "快速开始集合", parentId: null }),
  });
  const doc = await apiJson(`/spaces/${space.spaceId}/documents`, {
    method: "POST",
    headers: { "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      title: "部署架构说明文档",
      locale: "zh-CN",
      audience: "Public",
      membership: {
        collectionIds: [collection.collectionId],
        primaryCollectionId: collection.collectionId,
      },
      body: kdocBody("部署架构说明文档", "第一段正文。"),
    }),
  });
  const hiddenDoc = await apiJson(
    `/spaces/${restrictedSpace.spaceId}/documents`,
    {
      method: "POST",
      headers: { "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        title: "机密内部文档",
        locale: "zh-CN",
        audience: "Internal",
        membership: { collectionIds: [], primaryCollectionId: null },
        body: kdocBody("机密内部文档", "受限正文。"),
      }),
    },
  );
  const snippet = await apiJson(`/projects/${projectId}/snippets`, {
    method: "POST",
    headers: { "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      name: "通用安全警告片段",
      locale: "zh-CN",
      body: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "paragraph",
            id: "sn-p1",
            content: [{ type: "text", text: "请勿在日志中输出密钥。" }],
          },
        ],
      },
    }),
  });
  const version1 = await apiJson(`/projects/${projectId}/versions`, {
    method: "POST",
    headers: { "Idempotency-Key": randomUUID() },
    body: JSON.stringify({ key: "v1.0", name: "初始稳定版" }),
  });
  const v1Get = await api(`/versions/${version1.versionId}`);
  await apiJson(`/versions/${version1.versionId}`, {
    method: "PATCH",
    headers: { "If-Match": v1Get.headers.get("ETag") },
    body: JSON.stringify({ status: "archived" }),
  });
  const asset = await apiJson(`/projects/${projectId}/assets`, {
    method: "POST",
    headers: { "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      name: "架构配图",
      mediaType: "image/png",
      defaultAltText: "架构示意图",
      content: PNG_64.toString("base64"),
    }),
  });
  const apiDef = await apiJson(`/projects/${projectId}/api-definitions`, {
    method: "POST",
    headers: { "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      name: "订单开放接口",
      slug: "orders-api",
      description: "订单服务 API 定义",
      ownerUserId: admin.userId,
    }),
  });
  const oidcPut = await api(`/organizations/${orgAlpha}/identity-provider`, {
    method: "PUT",
    headers: { "If-None-Match": "*" },
    body: JSON.stringify({
      issuer: "https://idp.example.test",
      clientId: "docfabric-p2t068",
      clientSecret: "oidc-test-secret",
      callbackUrl: `${consoleOrigin}/auth/oidc/callback`,
      allowedReturnUrls: [`${consoleOrigin}/`],
      enabled: true,
    }),
  });
  assert.equal(oidcPut.status, 201);
  await apiJson(
    `/organizations/${orgAlpha}/identity-provider/accounts/${encodeURIComponent(admin.userId)}`,
    {
      method: "PUT",
      body: JSON.stringify({
        subject: "oidc-sub-admin-001",
      }),
    },
  );

  async function assertAxeZero(page, label, includeSelector = null) {
    await page.waitForTimeout(250);
    let builder = new AxeBuilder({ page }).withTags([
      "wcag2a",
      "wcag2aa",
      "wcag21a",
      "wcag21aa",
    ]);
    if (includeSelector) builder = builder.include(includeSelector);
    const result = await builder.analyze();
    assert.deepEqual(
      result.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.map((n) => ({
          html: n.html.slice(0, 120),
          failureSummary: n.failureSummary,
        })),
      })),
      [],
      `axe violations on ${label}`,
    );
  }

  async function assertNoOverflow(page, label) {
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    assert.ok(overflow <= 1, `Horizontal overflow on ${label}: ${overflow}`);
  }

  async function assertCopyableIdWorks(
    page,
    containerLocator,
    expectedValue,
    label,
  ) {
    const rootEl = containerLocator
      .locator(`[data-copyable-id][data-copyable-id-value="${expectedValue}"]`)
      .first();
    await rootEl.waitFor();
    const codeEl = rootEl.locator("code");
    const visibleText = (await codeEl.innerText()).trim();
    if (expectedValue.length > 19) {
      assert.ok(
        visibleText.includes("…") && visibleText.length < expectedValue.length,
        `${label} truncates long ID (${visibleText})`,
      );
    }
    assert.equal(await codeEl.getAttribute("title"), expectedValue);
    // Hover code element to verify Tooltip renders full value without hijacking Dialog autofocus
    await codeEl.hover();
    const tooltip = page.getByRole("tooltip");
    await tooltip.waitFor();
    assert.ok((await tooltip.innerText()).includes(expectedValue));
    // Click copy button and verify real clipboard + status announcement
    const copyBtn = rootEl.getByRole("button");
    await copyBtn.click();
    await tooltip.waitFor({ state: "hidden" }).catch(() => {});
    await rootEl
      .getByRole("status")
      .filter({ hasText: /已复制/ })
      .waitFor();
    const clipboardValue = await page.evaluate(() =>
      navigator.clipboard.readText(),
    );
    assert.equal(
      clipboardValue,
      expectedValue,
      `${label} copies exact full value to clipboard`,
    );
  }

  const chromePath =
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  browser = await chromium.launch({
    executablePath: fs.existsSync(chromePath) ? chromePath : undefined,
    headless: true,
  });
  console.log(`Chromium ${browser.version()} ready`);

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: consoleOrigin,
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.setDefaultTimeout(12000);

  // Login as admin
  await page.goto(`${consoleOrigin}/#/org`);
  await page.getByLabel("邮箱").fill(adminEmail);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.getByRole("heading", { name: "项目", exact: true }).waitFor();

  // 1. OrganizationSettings: CopyableId (truncation + Tooltip + clipboard copy + live status + axe)
  await page.goto(`${consoleOrigin}/#/org/settings`);
  await page.getByRole("heading", { name: "组织设置", exact: true }).waitFor();
  await assertCopyableIdWorks(
    page,
    page.locator("main"),
    orgAlpha,
    "OrganizationSettings",
  );
  await assertAxeZero(page, "org-settings-pine-1440");
  markPass(
    "PASS 1: OrganizationSettings <CopyableId /> truncation/Tooltip/clipboard/status & axe",
  );

  // 2. TeamsHub: no tm_... on team cards, disambiguated member list, CopyableId in team detail
  await page.goto(`${consoleOrigin}/#/org/teams`);
  await page.getByRole("heading", { name: "团队", exact: true }).waitFor();
  const teamCardBtn = page.getByRole("button", { name: /文档工程团队/ });
  await teamCardBtn.waitFor();
  const teamCardText = await teamCardBtn.innerText();
  assert.ok(
    !teamCardText.includes(team1.teamId),
    `Team card must not show raw teamId (${teamCardText})`,
  );
  await teamCardBtn.click();
  await assertCopyableIdWorks(
    page,
    page.locator("main"),
    team1.teamId,
    "TeamsHub detail",
  );
  const memberListText = await page
    .locator("main")
    .getByText("唯一管理员")
    .locator("..")
    .innerText();
  assert.ok(
    !memberListText.includes(admin.userId),
    `Unique member row must not expose raw userId (${memberListText})`,
  );
  // Duplicate-named members show 6-char short ID hint (last 6 chars: aaaa11 / bbbb22)
  const mainTextTeams = await page.locator("main").innerText();
  assert.ok(
    mainTextTeams.includes("aaaa11") && mainTextTeams.includes("bbbb22"),
  );
  assert.ok(!mainTextTeams.includes(dupUserA.userId));
  await assertAxeZero(page, "teams-hub-pine-1440");
  markPass(
    "PASS 2: TeamsHub card denoised, disambiguated members, detail <CopyableId /> & axe",
  );

  // 3. IdentityIntegration: bound accounts list hides raw userId
  await page.goto(`${consoleOrigin}/#/org/integrations`);
  await page.getByRole("heading", { name: "身份集成" }).waitFor();
  await page.getByText("oidc-sub-admin-001").waitFor();
  const bindingsCardText = await page
    .getByText("oidc-sub-admin-001")
    .locator("..")
    .innerText();
  assert.ok(
    !bindingsCardText.includes(admin.userId),
    `IdentityIntegration binding row must not show raw userId (${bindingsCardText})`,
  );
  await assertAxeZero(page, "identity-integration-pine-1440");
  markPass("PASS 3: IdentityIntegration binding list denoised & axe");

  // 4. MembersPermissionsView: no manual 45-char inputs, searchable Combobox, 409 LAST_ADMINISTRATOR, 404/403
  await page.goto(`${consoleOrigin}/#/project/${projectId}/members`);
  await page.getByRole("heading", { name: "成员与权限" }).waitFor();
  assert.equal(
    await page.getByPlaceholder("输入文档 ID").count(),
    0,
    "Manual 45-char documentId input removed",
  );
  assert.equal(
    await page.getByPlaceholder("输入空间 ID").count(),
    0,
    "Manual spaceId input removed",
  );
  // Team select should NOT have (tm_...)
  await page.getByRole("radio", { name: "团队" }).click();
  await page.locator("#perm-grant-team").click();
  const teamOptionText = await page
    .getByRole("option", { name: /文档工程团队/ })
    .innerText();
  assert.ok(
    !teamOptionText.includes(team1.teamId),
    `Team dropdown must not append raw teamId (${teamOptionText})`,
  );
  await page.keyboard.press("Escape");

  // Document scope via searchable Combobox
  await page.getByRole("tab", { name: "文档作用域" }).click();
  const docCombo = page.locator("#perm-document-id");
  await docCombo.waitFor();
  await docCombo.click();
  const docSearchInput = page.getByPlaceholder("按文档标题搜索…");
  await docSearchInput.waitFor();
  await docSearchInput.fill("部署架构");
  const docOpt = page.getByRole("option", { name: /部署架构说明文档/ });
  const permGetPromise = page.waitForResponse(
    (res) =>
      res.url().includes(`/projects/${projectId}/permissions`) &&
      res.url().includes(`documentId=${encodeURIComponent(doc.documentId)}`) &&
      res.request().method() === "GET",
  );
  await docOpt.click();
  const permGetRes = await permGetPromise;
  assert.equal(permGetRes.status(), 200);
  // Scope header displays document title + CopyableId
  await page.getByText("文档作用域").first().waitFor();
  await assertCopyableIdWorks(
    page,
    page.locator("main"),
    doc.documentId,
    "MembersPermissionsView document scope",
  );
  // Grant dupUserA editor role on this document
  await page.locator("#perm-grant-user").click();
  const dupOptA = page.getByRole("option", {
    name: /同名成员（dup-a@example\.com/,
  });
  await dupOptA.waitFor();
  await dupOptA.click();
  const grantPut = page.waitForResponse(
    (res) =>
      res.url().includes(`/projects/${projectId}/permissions`) &&
      res.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "提交授权变更" }).click();
  assert.equal((await grantPut).status(), 200);
  await page
    .getByRole("status")
    .filter({ hasText: /已将同名成员/ })
    .waitFor();

  // Verify 409 LAST_ADMINISTRATOR on project scope
  await page.getByRole("tab", { name: "项目作用域" }).click();
  await page.locator("#perm-grant-user").click();
  await page.getByRole("option", { name: /唯一管理员/ }).click();
  await page.locator("#perm-grant-role").click();
  await page.getByRole("option", { name: /移除直接授权/ }).click();
  const lastAdminPut = page.waitForResponse(
    (res) =>
      res.url().includes(`/projects/${projectId}/permissions`) &&
      res.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "提交授权变更" }).click();
  assert.equal((await lastAdminPut).status(), 409);
  await page
    .getByRole("alert")
    .filter({ hasText: "最后一名合资格项目管理员保护（409）" })
    .waitFor();
  await assertAxeZero(page, "members-permissions-pine-1440");

  // Verify viewer 403/404 boundary in a fresh context
  const viewerCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const viewerPage = await viewerCtx.newPage();
  await viewerPage.goto(`${consoleOrigin}/#/project/${projectId}/members`);
  await viewerPage.getByLabel("邮箱").fill(viewerEmail);
  await viewerPage.getByLabel("密码").fill(password);
  await viewerPage.getByRole("button", { name: "登录", exact: true }).click();
  await viewerPage.getByRole("heading", { name: "成员与权限" }).waitFor();
  const hiddenDocRes = await viewerPage.evaluate(
    async ({ pid, hiddenId }) =>
      (
        await fetch(
          `/api/v1/projects/${pid}/permissions?documentId=${encodeURIComponent(hiddenId)}`,
        )
      ).status,
    { pid: projectId, hiddenId: hiddenDoc.documentId },
  );
  assert.equal(hiddenDocRes, 404, "Cross-scope hidden document returns 404");
  const viewerGrantRes = await viewerPage.evaluate(
    async ({ pid, uid }) => {
      const g = await fetch(`/api/v1/projects/${pid}/permissions`);
      const etag = g.headers.get("ETag") ?? "";
      return (
        await fetch(`/api/v1/projects/${pid}/permissions`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            "If-Match": etag,
          },
          body: JSON.stringify({ userId: uid, role: "administrator" }),
        })
      ).status;
    },
    { pid: projectId, uid: viewer.userId },
  );
  assert.equal(viewerGrantRes, 403, "Viewer grant mutation returns 403");
  await viewerCtx.close();
  markPass(
    "PASS 4: MembersPermissionsView searchable Combobox, 200/409/404/403 & axe",
  );

  // 5. SpaceContentStructureTab: remove ID: d_... / ID: c_...
  await page.goto(`${consoleOrigin}/#/project/${projectId}/spaces`);
  const spaceRow = page.locator("tr", { hasText: "安装指南空间" });
  await spaceRow.waitFor();
  await spaceRow.click();
  await page.getByRole("button", { name: "进入空间目录" }).click();
  await page.getByText("快速开始集合").first().waitFor();
  await page.getByText("快速开始集合").first().click();
  const colAside = await page.locator("aside").last().innerText();
  assert.ok(!colAside.includes(`ID: ${collection.collectionId}`));
  await page.getByText("部署架构说明文档").first().click();
  const docAside = await page.locator("aside").last().innerText();
  assert.ok(!docAside.includes(`ID: ${doc.documentId}`));
  await assertAxeZero(page, "space-structure-pine-1440");
  markPass("PASS 5: SpaceContentStructureTab inspector denoised & axe");

  // 6. SnippetManagementView: remove raw sn_... under list item name
  await page.goto(`${consoleOrigin}/#/project/${projectId}/snippets`);
  await page.getByRole("heading", { name: "复用内容", exact: true }).waitFor();
  await page.getByRole("button", { name: "通用安全警告片段" }).waitFor();
  const tableText = await page.locator("table").innerText();
  assert.ok(
    !tableText.includes(snippet.snippetId),
    `Snippet list table must not expose raw snippetId (${tableText})`,
  );
  await assertAxeZero(page, "snippets-pine-1440");
  markPass("PASS 6: SnippetManagementView list denoised & axe");

  // 7. ProjectSettingsView: prioritize org name + CopyableId
  await page.goto(`${consoleOrigin}/#/project/${projectId}/settings`);
  await page.getByRole("heading", { name: "项目设置", exact: true }).waitFor();
  await page.getByText("Alpha 组织").first().waitFor();
  await assertCopyableIdWorks(
    page,
    page.locator("main"),
    orgAlpha,
    "ProjectSettingsView organization",
  );
  await assertAxeZero(page, "project-settings-pine-1440");
  markPass("PASS 7: ProjectSettingsView org name + <CopyableId /> & axe");

  // 8. VersionManagementView: archived detail modal CopyableId
  await page.goto(`${consoleOrigin}/#/project/${projectId}/versions`);
  await page
    .getByRole("heading", { name: "产品版本管理", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "查看详情" }).first().click();
  const verDialog = page.getByRole("dialog", { name: "版本详情 · v1.0" });
  await verDialog.waitFor();
  await assertCopyableIdWorks(
    page,
    verDialog,
    version1.versionId,
    "VersionManagementView detail",
  );
  await page.keyboard.press("Escape");
  await verDialog.waitFor({ state: "hidden" });
  await assertAxeZero(page, "versions-pine-1440");
  markPass(
    "PASS 8: VersionManagementView archived detail <CopyableId /> & axe",
  );

  // 9. AssetManagementView: inspector & version history SHA-256 CopyableId
  await page.goto(`${consoleOrigin}/#/project/${projectId}/assets`);
  await page.getByRole("heading", { name: "素材库", exact: true }).waitFor();
  await page.locator(`[data-asset-card="${asset.assetId}"]`).click();
  const assetSha = createHash("sha256").update(PNG_64).digest("hex");
  await assertCopyableIdWorks(
    page,
    page.locator("aside").last(),
    assetSha,
    "AssetManagementView inspector sha256",
  );
  await page.getByRole("button", { name: /版本历史/ }).click();
  const histDialog = page.getByRole("dialog", { name: "版本历史" });
  await histDialog.waitFor();
  await assertCopyableIdWorks(
    page,
    histDialog,
    assetSha,
    "AssetManagementView history sha256",
  );
  await page.keyboard.press("Escape");
  await histDialog.waitFor({ state: "hidden" });
  await assertAxeZero(page, "assets-pine-1440");
  markPass("PASS 9: AssetManagementView SHA-256 <CopyableId /> & axe");

  // 10. ApiDefinitionDetailView owner select + DocumentEditor owner select + DocumentReferencePicker
  await page.goto(
    `${consoleOrigin}/#/project/${projectId}/api?apiDefinitionId=${encodeURIComponent(apiDef.apiDefinitionId)}&apiTab=settings`,
  );
  await page.getByRole("heading", { name: "订单开放接口" }).waitFor();
  await page.getByLabel("负责人 / 团队").click();
  const apiOwnerOpt = await page
    .getByRole("option", { name: /成员：唯一管理员/ })
    .innerText();
  assert.ok(!apiOwnerOpt.includes(admin.userId));
  const apiTeamOpt = await page
    .getByRole("option", { name: /团队：文档工程团队/ })
    .innerText();
  assert.ok(!apiTeamOpt.includes(team1.teamId));
  await page.keyboard.press("Escape");
  await assertAxeZero(page, "api-detail-settings-pine-1440");

  await page.goto(
    `${consoleOrigin}/#/project/${projectId}/documents?documentId=${encodeURIComponent(doc.documentId)}&locale=zh-CN`,
  );
  await page.getByLabel("文档负责人").waitFor();
  await page.getByLabel("文档负责人").click();
  const uniqueOwnerOpt = await page
    .getByRole("option", { name: /唯一管理员/ })
    .innerText();
  assert.ok(!uniqueOwnerOpt.includes(admin.userId));
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    () =>
      document.querySelector(".tiptap")?.getAttribute("contenteditable") ===
      "true",
  );
  await page
    .locator(".tiptap.kdoc-body")
    .first()
    .evaluate((el) => {
      const ed = el.editor;
      ed.chain().focus().setTextSelection(ed.state.doc.content.size).run();
      ed.view.focus();
    });
  await page.keyboard.press("Enter");
  await page.keyboard.type("/文档引用");
  await page.getByTestId("slash-menu").waitFor();
  await page
    .getByTestId("slash-menu")
    .locator("button[role=option]")
    .first()
    .click();
  const refDialog = page.getByRole("dialog", { name: "插入文档引用" });
  await refDialog.waitFor();
  const refBtn = refDialog.getByRole("button", { name: /部署架构说明文档/ });
  await refBtn.waitFor();
  assert.ok(!(await refBtn.innerText()).includes(doc.documentId));
  await page.keyboard.press("Escape");
  await refDialog.waitFor({ state: "hidden" });
  // Save draft so leaving DocumentEditor has no unsaved leave prompt
  await page
    .getByRole("button", { name: "保存", exact: true })
    .click()
    .catch(() => {});
  await page.waitForTimeout(300);
  markPass(
    "PASS 10: DocumentEditor, DocumentReferencePicker & ApiDefinitionDetailView denoised & axe",
  );

  // 11. 4 themes + 390px responsive check on CopyableId & MembersPermissionsView
  for (const theme of ["pine", "slate", "warm", "midnight"]) {
    await page.evaluate(
      (t) => window.localStorage.setItem("docfabric:console-theme", t),
      theme,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${consoleOrigin}/#/org/settings`);
    await page
      .getByRole("heading", { name: "组织设置", exact: true })
      .waitFor();
    await assertNoOverflow(page, `org-settings-${theme}-390`);
    await assertAxeZero(page, `org-settings-${theme}-390`);
    await page.goto(`${consoleOrigin}/#/project/${projectId}/members`);
    await page.getByRole("heading", { name: "成员与权限" }).waitFor();
    await assertNoOverflow(page, `members-${theme}-390`);
    await assertAxeZero(page, `members-${theme}-390`);
  }
  markPass(
    "PASS 11: 4 themes (pine/slate/warm/midnight) x 390px overflow=0 & axe=0",
  );

  assert.deepEqual(
    pageErrors,
    [],
    `Unexpected pageerror: ${pageErrors.join("; ")}`,
  );

  const report = {
    date: new Date().toISOString(),
    chromium: browser.version(),
    passes: passLines,
    pageErrors,
  };
  fs.writeFileSync(
    path.join(evidenceDir, "p2-t068-report.json"),
    JSON.stringify(report, null, 2),
  );
  console.log("ALL P2-T068 REAL-STACK ACCEPTANCE CHECKS PASSED");
} finally {
  await browser?.close().catch(() => {});
  if (frontend) {
    await new Promise((resolve) => frontend.close(resolve)).catch(() => {});
  }
  for (const p of processes) {
    try {
      p.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  dockerOk("rm", "-f", container);
  dockerOk("rm", "-f", storageContainer);
  dockerOk("rm", "-f", meiliContainer);
  fs.rmSync(temp, { recursive: true, force: true });
}
