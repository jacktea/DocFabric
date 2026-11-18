// @ts-nocheck
// P2-T069: Real Core + PostgreSQL + RustFS + Meilisearch + Worker + Chromium
// acceptance for site publication visual inversion, CopyableId integration,
// version/collection name resolution, and Chinese navigation slug fallback.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd();
const slugAcceptance = process.argv.includes("--content-slugs");
const issue = slugAcceptance ? "P2-T073" : "P2-T069";
const container = `docfabric-p2t069-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const database = "p2_t069_acceptance";
const projectId = "project-airplm";
const orgId = "org-p2t069";
const adminEmail = "admin@example.com";
const password = "DocFabric-P2T069-2026";
const siteName = "P2-T069 可读性验收站点";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t069-"));
const evidenceDir = path.resolve(
  (slugAcceptance
    ? process.env.DOCFABRIC_P2T073_EVIDENCE_DIR
    : process.env.DOCFABRIC_P2T069_EVIDENCE_DIR) ?? `logs/${issue}/acceptance`,
);
const consoleDist =
  process.env.DOCFABRIC_P2T069_CONSOLE_DIST ?? "apps/admin-web/dist";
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
        id: "h-title",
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

const processes = [];
let browser;
let frontend;
const passLines = [];
const report = {
  passed: [],
  screenshots: [],
  pageErrors: [],
  slugChecks: {},
  publicationChecks: {},
};

function markPass(line) {
  passLines.push(line);
  report.passed.push(line);
  console.log(line);
}

function command(bin, args, options = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(r.status, 0, `${bin} failed: ${r.stderr || r.stdout}`);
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

async function until(probe, label, ms = 30000) {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      if (await probe()) return;
    } catch {
      // retry until timeout
    }
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

async function waitValue(probe, label, ms = 30000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

try {
  assert(
    fs.existsSync(path.join(root, consoleDist, "index.html")),
    `Missing built console dist at ${consoleDist}`,
  );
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
  const pgPort = docker("port", container, "5432/tcp").split(":").at(-1);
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
        "-d",
        database,
      ),
    "PostgreSQL ready",
    30000,
  );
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
  const meiliKey = `p2t069-${randomUUID()}`;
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
    async () => (await fetch(`${meiliBase}/health`)).ok,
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
    DOCFABRIC_S3_BUCKET: "p2t069-bucket",
    DOCFABRIC_S3_PREFIX: "p2t069/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_OIDC_SECRET_KEY:
      "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
  };

  const adminUserId = "usr_p2t069AdminLongUserIdentifier000000000001";
  const admin = JSON.parse(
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
        "发布管理员",
        "--organization-name",
        "P2-T069 验收组织",
        "--email",
        adminEmail,
        "--password",
        password,
      ],
      { cwd: path.join(root, "backend"), env: dbEnv },
    ),
  );

  const pvId = "pv_alphaVersionKey00000000000000000000000000001";
  const spaceId = "s_alphaGuideSpace000000000000000000000000000001";
  const collectionId = "c_alphaQuickstartCol000000000000000000000000001";
  const chineseDocId = "d_alphaChineseDoc000000000000000000000000000001";
  const emojiDocId = "d_alphaEmojiTitleDoc000000000000000000000000002";

  query(
    `INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','${orgId}','AirPLM','zh-CN','p2t069-proj-v1');
     INSERT INTO project_memberships VALUES('${projectId}','${adminUserId}','administrator');
     UPDATE users SET must_change_password=false WHERE email='${adminEmail}';
     INSERT INTO project_versions(id,project_id,key,name,status) VALUES('${pvId}','${projectId}','v3.0','AirPLM 3.0 企业增强版','active');
     UPDATE projects SET default_product_version_id='${pvId}' WHERE id='${projectId}';
     INSERT INTO spaces(id,project_id,name) VALUES('${spaceId}','${projectId}','产品指南');
     INSERT INTO collections(id,space_id,name) VALUES('${collectionId}','${spaceId}','快速入门');
     INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES
       ('${chineseDocId}','${projectId}','${spaceId}','doc-v1'),
       ('${emojiDocId}','${projectId}','${spaceId}','doc-v2');
     INSERT INTO collection_documents(space_id,collection_id,document_id,is_primary) VALUES('${spaceId}','${collectionId}','${chineseDocId}',true);
     INSERT INTO document_variants(document_id,locale) VALUES('${chineseDocId}','zh-CN'),('${emojiDocId}','zh-CN');
     INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
       ('${chineseDocId}','zh-CN',1,'w1','如何创建过程','Public','["${pvId}"]','${kdoc("如何创建过程", "中文标题文档用于验证拼音路由生成与快照激活。")}'),
       ('${emojiDocId}','zh-CN',1,'w2','🚀✨','Public','["${pvId}"]','${kdoc("🚀✨", "纯表情标题文档用于验证空音译回退短占位 /page-{n}。")}');
     UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id IN ('${chineseDocId}','${emojiDocId}');`,
  );

  const reservePort = () =>
    new Promise((resolve) => {
      const s = http.createServer();
      s.listen(0, "127.0.0.1", () => {
        const { port } = s.address();
        s.close(() => resolve(port));
      });
    });

  const frontendPort = await reservePort();
  const corePort = await reservePort();
  const consoleOrigin = `http://127.0.0.1:${frontendPort}`;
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
    async () => (await fetch(`http://127.0.0.1:${corePort}/readyz`)).ok,
    `Core readiness: ${serverError}`,
    30000,
  );

  const worker = spawn(path.join(temp, "worker"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
      DOCFABRIC_WORKER_RETRY_BACKOFF: "100ms",
      DOCFABRIC_WORKER_MAX_ATTEMPTS: "3",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(worker);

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
      console.error(error);
    }
  });
  frontend.listen(frontendPort, "127.0.0.1");
  await once(frontend, "listening");

  const adminHeaders = {
    Authorization: `Bearer ${admin.bearerToken}`,
    "Content-Type": "application/json",
  };
  async function api(pathname, init = {}) {
    return fetch(coreBase + pathname, {
      ...init,
      headers: { ...adminHeaders, ...(init.headers ?? {}) },
    });
  }
  async function apiJson(pathname, init = {}) {
    const response = await api(pathname, init);
    const text = await response.text();
    assert.ok(response.ok, `${pathname}: ${response.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  }

  // Create site via Core API and configure version + space source
  const createdSite = await apiJson(`/projects/${projectId}/sites`, {
    method: "POST",
    headers: { "Idempotency-Key": "p2t069-site-create-01" },
    body: JSON.stringify({
      name: siteName,
      template: "help-center",
      ownerUserId: adminUserId,
    }),
  });
  const siteId = createdSite.siteId;
  const siteDetailRes = await api(`/sites/${siteId}`);
  const siteEtag = siteDetailRes.headers.get("etag") ?? "";
  const siteBody = await siteDetailRes.json();
  await apiJson(`/sites/${siteId}/draft`, {
    method: "PUT",
    headers: { "If-Match": siteEtag },
    body: JSON.stringify({
      ...siteBody.draft,
      defaultLocale: "zh-CN",
      enabledLocales: ["zh-CN"],
      productVersionId: pvId,
    }),
  });
  const srcRes = await api(`/sites/${siteId}/sources`);
  const srcEtag = srcRes.headers.get("etag") ?? "";
  await apiJson(`/sites/${siteId}/sources`, {
    method: "PUT",
    headers: { "If-Match": srcEtag },
    body: JSON.stringify({
      sources: [
        {
          kind: "space",
          label: "产品指南",
          spaceId,
          collectionId: null,
        },
      ],
    }),
  });

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => report.pageErrors.push(error.message));

  async function shot(name) {
    const file = path.join(evidenceDir, `${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    report.screenshots.push(path.relative(root, file));
  }

  async function axeZero(label, exclude) {
    await page.waitForTimeout(250);
    let builder = new AxeBuilder({ page }).withTags([
      "wcag2a",
      "wcag2aa",
      "wcag21a",
      "wcag21aa",
    ]);
    if (exclude) builder = builder.exclude(exclude);
    const result = await builder.analyze();
    assert.deepEqual(
      result.violations,
      [],
      `Axe violations (${label}): ${JSON.stringify(result.violations)}`,
    );
  }

  // Login via UI
  await page.goto(`${consoleOrigin}/#/login`);
  await page.getByLabel("邮箱").fill(adminEmail);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await until(() => !page.url().includes("#/login"), "login", 20000);
  await page.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "pine"),
  );

  // ---- 1. SiteOverview & SiteSourcesTab: version name resolution ----
  await page.goto(
    `${consoleOrigin}/#/project/${projectId}/sites?siteId=${siteId}&siteTab=overview`,
  );
  await page.getByRole("heading", { name: siteName, exact: true }).waitFor();
  await page.getByText("v3.0 · AirPLM 3.0 企业增强版").waitFor();
  const overviewText = await page.locator("main").innerText();
  assert.ok(
    !overviewText.includes(pvId),
    "Site overview must display readable version name, not raw pv_... ID",
  );
  assert.ok(
    !overviewText.includes(adminUserId),
    "Site overview must use truncated CopyableId instead of raw full ownerUserId",
  );
  await axeZero("site-overview");
  markPass(
    "PASS 1: SiteManagementView overview resolves readable productVersion key+name and uses CopyableId for owner/publication",
  );

  await page.getByRole("button", { name: "内容来源", exact: true }).click();
  await page.getByText(/版本上下文：v3\.0 · AirPLM 3\.0 企业增强版/).waitFor();
  const sourcesText = await page.locator("main").innerText();
  assert.ok(
    !sourcesText.includes(pvId),
    "SiteSourcesTab must resolve productVersionId to readable name",
  );
  await axeZero("site-sources");
  markPass(
    "PASS 2: SiteSourcesTab resolves version context to readable key+name with 0 axe violations",
  );

  // ---- 2. SiteNavigationTab: Chinese pinyin slug + /page-n fallback + denoised inspector ----
  await page.getByRole("button", { name: "导航", exact: true }).click();
  await page.getByRole("tree", { name: "站点导航树" }).waitFor();

  await page.getByRole("combobox", { name: "选择要链接的文档" }).click();
  await page.getByRole("option", { name: /如何创建过程/ }).click();

  await page.getByRole("combobox", { name: "选择要链接的文档" }).click();
  await page.getByRole("option", { name: /🚀✨/ }).click();

  await page.getByRole("combobox", { name: "选择要引用的集合" }).click();
  await page.getByRole("option", { name: /快速入门/ }).click();

  await page.getByRole("button", { name: "保存导航草稿", exact: true }).click();
  await page
    .getByText("导航已保存到站点草稿；当前 Publication 保持不变。")
    .waitFor({ timeout: 15000 });

  const navData = await apiJson(`/sites/${siteId}/navigation`);
  assert.equal(navData.nodes.length, 3);
  const chineseNode = navData.nodes[0];
  const emojiNode = navData.nodes[1];
  const collectionNode = navData.nodes[2];
  report.slugChecks = {
    chineseTitleRoute: chineseNode.route,
    emojiTitleRoute: emojiNode.route,
    collectionRoute: collectionNode.route,
  };
  assert.equal(chineseNode.route, "/ru-he-chuang-jian-guo-cheng-1");
  assert.ok(!chineseNode.route.includes("d_"));
  assert.equal(emojiNode.route, "/page-2");
  assert.ok(!emojiNode.route.includes("d_"));

  // Inspect collection node: must show readable Space / Collection name, no raw s_/c_/nav-
  await page
    .getByRole("treeitem")
    .filter({ hasText: /快速入门/ })
    .locator("button")
    .filter({ hasText: /快速入门/ })
    .first()
    .click();
  const inspectorAside = page.locator("aside", { hasText: "节点属性" });
  await inspectorAside.getByText("产品指南 / 快速入门").waitFor();
  const colInspectorText = await inspectorAside.innerText();
  assert.ok(!colInspectorText.includes(spaceId));
  assert.ok(!colInspectorText.includes(collectionId));
  assert.ok(!colInspectorText.includes(collectionNode.nodeId));

  // Inspect generated child node (gen_... 52-char nodeId): must not leak gen_... in regular labels
  // and must display readable document title (dynamic child route /collection-3/d_... belongs to P2-T073)
  await page
    .getByRole("tree", { name: "站点导航树" })
    .locator('ul[role="group"] button')
    .first()
    .click();
  await inspectorAside.getByText(/\/collection-3\//).waitFor();
  const genInspectorText = await inspectorAside.innerText();
  assert.ok(!genInspectorText.includes("gen_"));
  const linkedDocName = await inspectorAside.locator("dd").nth(2).innerText();
  assert.equal(linkedDocName.trim(), "如何创建过程");

  await axeZero("site-navigation");
  await shot("01-navigation-chinese-slug");
  markPass(
    "PASS 3: SiteNavigationTab generates Chinese pinyin route (/ru-he-chuang-jian-guo-cheng-1) and /page-2 fallback, resolves collection scope name, and hides gen_/s_/c_ raw IDs",
  );

  // ---- 3. SitePublicationTab / Build / Activation / History / Rollback ----
  await page.getByRole("button", { name: "发布", exact: true }).click();
  await page
    .getByRole("heading", { name: "不可变快照", exact: true })
    .waitFor();

  const createSnapshot = async () => {
    const before = (await apiJson(`/sites/${siteId}/publications`)).items.map(
      (i) => i.publicationId,
    );
    await page.getByRole("button", { name: "生成快照", exact: true }).click();
    await page.getByRole("dialog").waitFor();
    await page.getByRole("button", { name: "确认生成", exact: true }).click();
    return waitValue(async () => {
      const items = (await apiJson(`/sites/${siteId}/publications`)).items;
      return items.find((i) => !before.includes(i.publicationId))
        ?.publicationId;
    }, "snapshot creation");
  };

  const pub1 = await createSnapshot();
  await page.waitForTimeout(1100);
  const pub2 = await createSnapshot();
  await page.waitForTimeout(300);

  // Verify snapshot sequence numbers #2 (top) and #1 (second)
  const snapshotListButtons = page.locator(
    'section:has(h3:text-is("不可变快照")) ul button[aria-pressed]',
  );
  assert.equal(await snapshotListButtons.count(), 2);
  const firstBtnText = await snapshotListButtons.nth(0).innerText();
  const secondBtnText = await snapshotListButtons.nth(1).innerText();
  assert.ok(firstBtnText.includes("快照 #2"), `Got: ${firstBtnText}`);
  assert.ok(secondBtnText.includes("快照 #1"), `Got: ${secondBtnText}`);
  assert.ok(!firstBtnText.includes(pub2));
  await page.getByRole("heading", { name: "快照 #2 摘要（不可变）" }).waitFor();

  // Verify CopyableId copy & live announcement on summary card
  await page
    .locator(`[data-copyable-id-value="${pub2}"]`)
    .getByRole("button", { name: "复制 快照 ID", exact: true })
    .click();
  await page
    .locator('[role="status"][aria-live="polite"]', {
      hasText: "已复制 快照 ID",
    })
    .waitFor();
  const copiedPub2 = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(copiedPub2, pub2);

  // Build Snapshot #1 & activate
  await page.locator(`button[data-publication-id="${pub1}"]`).click();
  await page.getByRole("heading", { name: "快照 #1 摘要（不可变）" }).waitFor();
  await page.getByRole("button", { name: "构建此快照", exact: true }).click();
  await page
    .getByText("构建成功 · 请核对激活状态", { exact: true })
    .first()
    .waitFor({ timeout: 30000 });
  const build1List = await apiJson(
    `/sites/${siteId}/publications/${pub1}/builds`,
  );
  const build1 = build1List.items[0].buildId;
  const build1BtnText = await page
    .locator(`button[data-build-id="${build1}"]`)
    .innerText();
  assert.ok(build1BtnText.includes("构建 #1"), `Got: ${build1BtnText}`);
  assert.ok(!build1BtnText.includes(build1));

  // Verify SHA-256 CopyableId in build artifact card
  const shaCopyBtn = page.getByRole("button", {
    name: "复制 制品 SHA-256",
    exact: true,
  });
  assert.equal(await shaCopyBtn.count(), 1);

  await page
    .getByRole("button", { name: "比较当前与候选", exact: true })
    .click();
  await page.getByRole("button", { name: "激活此候选", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await page.getByRole("button", { name: "确认激活", exact: true }).click();
  await page
    .getByText("激活成功，线上指针已切换至精确成功候选。")
    .waitFor({ timeout: 20000 });

  // Build Snapshot #2 & activate
  await page.locator(`button[data-publication-id="${pub2}"]`).click();
  await page.getByRole("button", { name: "构建此快照", exact: true }).click();
  await page
    .getByText("构建成功 · 请核对激活状态", { exact: true })
    .first()
    .waitFor({ timeout: 30000 });
  const build2List = await apiJson(
    `/sites/${siteId}/publications/${pub2}/builds`,
  );
  const build2 = build2List.items[0].buildId;
  await page
    .getByRole("button", { name: "比较当前与候选", exact: true })
    .click();
  await page.getByRole("button", { name: "激活此候选", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await page.getByRole("button", { name: "确认激活", exact: true }).click();
  await page
    .getByText("激活成功，线上指针已切换至精确成功候选。")
    .waitFor({ timeout: 20000 });

  // Verify History Panel visual inversion & rollback to build1
  const historyRegion = page.getByRole("region", {
    name: "发布历史与回滚",
    exact: true,
  });
  const historyItem1 = historyRegion.locator(
    `article[data-build-id="${build1}"]`,
  );
  await historyItem1.waitFor();
  const historyCardHeading = await historyItem1
    .locator("p")
    .first()
    .innerText();
  assert.ok(
    historyCardHeading.startsWith("构建于 "),
    `Expected timestamp heading, got: ${historyCardHeading}`,
  );
  const buildCountBeforeRollback = Number(
    query(`SELECT count(*) FROM publication_builds WHERE site_id='${siteId}'`),
  );
  await historyItem1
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
      (await apiJson(`/sites/${siteId}`)).currentPublicationId === pub1,
    "rollback restored pub1",
    20000,
  );
  const buildCountAfterRollback = Number(
    query(`SELECT count(*) FROM publication_builds WHERE site_id='${siteId}'`),
  );
  assert.equal(buildCountAfterRollback, buildCountBeforeRollback);
  report.publicationChecks = {
    pub1,
    pub2,
    build1,
    build2,
    rollbackRestored: pub1,
  };

  await axeZero("site-publications");
  await shot("02-publications-inverted");
  markPass(
    "PASS 4: SitePublicationTab/BuildPanel/HistoryPanel display #N/time/status primary hierarchy, CopyableId + SHA-256 copy, activation, and zero-rebuild rollback with 0 axe violations",
  );

  // ---- 4. SitePreviewTab & SiteThemeTab CopyableId ----
  await page.getByRole("button", { name: "预览与解析", exact: true }).click();
  await page
    .getByRole("button", { name: "重新解析并预览", exact: true })
    .click();
  await page.getByText("解析有效 · 预览就绪").waitFor({ timeout: 20000 });
  await page
    .locator(`[data-copyable-id-value="${pub1}"]`)
    .getByRole("button", { name: "复制 当前线上快照 ID", exact: true })
    .waitFor();
  const previewCopyBtn = page.getByRole("button", {
    name: "复制 关联快照 ID",
    exact: true,
  });
  assert.equal(await previewCopyBtn.count(), 1);
  await previewCopyBtn.click();
  await page
    .locator('[role="status"][aria-live="polite"]', {
      hasText: "已复制 关联快照 ID",
    })
    .waitFor();
  await axeZero("site-preview", '[aria-label="快照正文"]');
  markPass(
    "PASS 5: SitePreviewTab replaces hand-rolled copy boxes with CopyableId and passes axe",
  );

  await page.getByRole("button", { name: "主题", exact: true }).click();
  await page.getByText("未发布差异").waitFor();
  await page
    .locator(`[data-copyable-id-value="${pub1}"]`)
    .getByRole("button", { name: "复制 当前线上快照 ID", exact: true })
    .waitFor();
  await axeZero("site-theme", '[data-testid="theme-preview-desktop"]');
  markPass(
    "PASS 6: SiteThemeTab uses CopyableId for activePublicationId diff banner with 0 axe violations",
  );

  // ---- 5. ProjectOverviewView + 4 themes x 390px responsive ----
  await page.goto(`${consoleOrigin}/#/project/${projectId}/overview`);
  await page.getByTestId("overview-site").first().waitFor();
  const overviewCardText = await page
    .getByTestId("overview-site")
    .first()
    .innerText();
  assert.ok(overviewCardText.includes("已发布"));
  assert.ok(!overviewCardText.includes(pub1));
  assert.ok(!overviewCardText.includes("Publication #"));
  await shot("03-project-overview-site-card");
  markPass(
    "PASS 7: ProjectOverviewView SiteSlotCard uses Published badge + CopyableId without raw pub_... or Publication #",
  );

  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ["pine", "slate", "warm", "midnight"]) {
    await page.evaluate(
      (t) => window.localStorage.setItem("docfabric:console-theme", t),
      theme,
    );
    await page.goto(
      `${consoleOrigin}/#/project/${projectId}/sites?siteId=${siteId}&siteTab=publications`,
    );
    await page.reload();
    await page
      .getByRole("heading", { name: "不可变快照", exact: true })
      .waitFor();
    await page.waitForTimeout(250);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    assert.equal(overflow, false, `390px overflow under theme=${theme}`);
    await axeZero(`publications-390-${theme}`);
  }
  await shot("04-publications-midnight-390");
  markPass(
    "PASS 8: Four themes (pine/slate/warm/midnight) x 390px zero horizontal overflow and 0 axe violations",
  );

  if (slugAcceptance) {
    const { verifyContentSlugs } = await import("./p2-t073-acceptance.mjs");
    report.contentSlugs = await verifyContentSlugs({
      api,
      apiJson,
      until,
      waitValue,
      command,
      page,
      axeZero,
      shot,
      markPass,
      consoleOrigin,
      coreBase,
      auth: adminHeaders,
      adminUserId,
      projectId,
      orgId,
      siteId,
      spaceId,
      chineseDocId,
      pub1,
      build1,
      evidenceDir,
      temp,
    });
  }

  assert.deepEqual(report.pageErrors, [], "Expected zero pageerror events");
  fs.writeFileSync(
    path.join(evidenceDir, `${issue.toLowerCase()}-report.json`),
    JSON.stringify(report, null, 2),
  );
  console.log(
    `${issue} acceptance complete: ${passLines.length} PASS groups; report=${path.relative(root, path.join(evidenceDir, `${issue.toLowerCase()}-report.json`))}`,
  );
} finally {
  await browser?.close().catch(() => undefined);
  for (const proc of processes) proc.kill("SIGTERM");
  if (frontend) await new Promise((resolve) => frontend.close(resolve));
  for (const name of [meiliContainer, storageContainer, container])
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
