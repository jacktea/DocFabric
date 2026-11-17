import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const AxeBuilder = require("@axe-core/playwright").default;
const { chromium } = require("playwright");
import { serveConsole } from "../../../scripts/admin-search-navigation-browser.mjs";
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";
import { startObjectStorage } from "../../../scripts/object-storage.mjs";

const root = process.cwd();
const container = `docfabric-p2-t059-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2-t059-"));
const database = "p2_t059_verify";
const meiliKey = "p2-t059-" + crypto.randomBytes(12).toString("hex");
const screenshotsDir = path.join(root, ".work/P2-T059/screenshots");
fs.mkdirSync(screenshotsDir, { recursive: true });

const migrationManifest = JSON.parse(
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
  assert(match, "deploy/compose.yaml must pin Meilisearch image digest");
  return match[1];
})();

function command(bin, args, options = {}) {
  const result = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(
    result.status,
    0,
    `${bin} ${args.join(" ")}: ${result.stderr || result.stdout || String(result.error)}`,
  );
  return result.stdout.trim();
}

const docker = (...args) => command("docker", args);
const dockerOk = (...args) =>
  spawnSync("docker", args, { encoding: "utf8" }).status === 0;

function sql(statement) {
  return command(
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
}

async function until(probe, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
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

async function stopProcess(child) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([
    once(child, "exit"),
    new Promise((resolve) => setTimeout(resolve, 5000)),
  ]);
  if (child.exitCode === null) child.kill("SIGKILL");
}

async function runAxe(page, label) {
  await page.evaluate(async () => {
    const running = [
      ...document.querySelectorAll(
        '[data-slot$="-content"], [data-slot$="-overlay"]',
      ),
    ].flatMap((node) => node.getAnimations());
    await Promise.allSettled(running.map((animation) => animation.finished));
  });
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  assert.equal(
    result.violations.length,
    0,
    `${label} axe violations: ${JSON.stringify(
      result.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.map((n) => ({ html: n.html, reason: n.failureSummary })),
      })),
      null,
      2,
    )}`,
  );
}

async function assertZeroOverflow(page, label) {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  assert.equal(overflow, 0, `${label} horizontal overflow: ${overflow}px`);
}

async function capture(page, name) {
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await page.screenshot({
    path: path.join(screenshotsDir, name),
    animations: "disabled",
  });
}

const processes = [];
let browser;
let frontend;

try {
  console.log(`P2-T059 real Core/PostgreSQL/Chromium verify: cwd=${root}`);
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
    env: { ...process.env, GOTOOLCHAIN: "local" },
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
    migrationManifest.image,
  );
  await until(
    async () =>
      dockerOk(
        "exec",
        container,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
      ),
    "postgres ready",
  );
  const pgPort = docker("port", container, "5432/tcp").split(":").at(-1);
  const migrations = loadMigrations();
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

  const meiliReserve = http.createServer();
  meiliReserve.listen(0, "127.0.0.1");
  await once(meiliReserve, "listening");
  const meiliPortFixed = meiliReserve.address().port;
  await new Promise((resolve) => meiliReserve.close(resolve));
  docker(
    "run",
    "--detach",
    "--name",
    meiliContainer,
    "--publish",
    `127.0.0.1:${meiliPortFixed}:7700`,
    "--env",
    "MEILI_ENV=development",
    "--env",
    "MEILI_NO_ANALYTICS=true",
    "--env",
    `MEILI_MASTER_KEY=${meiliKey}`,
    meiliImage,
  );
  const meiliBase = `http://127.0.0.1:${meiliPortFixed}`;
  await until(
    async () => (await fetch(`${meiliBase}/health`)).ok,
    "meili ready",
  );

  const dbEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "p2-t059-test",
    DOCFABRIC_S3_PREFIX: "p2-t059-test/",
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
  };

  const adminPassword = "AdminPass!2026Secure";
  const orgId = "p2t059-org";
  const projectId = "airplm";

  const adminCred = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "user-admin",
        "--organization-id",
        orgId,
        "--display-name",
        "组织管理员",
        "--organization-name",
        "P2-T059 测试组织",
        "--email",
        "admin@example.test",
        "--password",
        adminPassword,
      ],
      { cwd: path.join(root, "backend"), env: dbEnv },
    ),
  );
  const roles = ["editor", "reviewer", "viewer"];
  sql(`
    UPDATE users SET must_change_password=false WHERE id='user-admin';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('${projectId}','${orgId}','AirPLM','zh-CN','v1'),
      ('second','${orgId}','Second','zh-CN','v1'), ('empty','${orgId}','Empty','zh-CN','v1');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${projectId}','user-admin','administrator'), ('second','user-admin','administrator'), ('empty','user-admin','administrator');
    ${roles
      .map(
        (role) => `
      INSERT INTO users(id,display_name,email,password_hash)
      SELECT 'user-${role}', '${role}', '${role}@example.test', password_hash FROM users WHERE id='user-admin';
      INSERT INTO organization_memberships(organization_id,user_id,role) VALUES ('${orgId}','user-${role}','viewer');
      INSERT INTO project_memberships(project_id,user_id,role) VALUES ('${projectId}','user-${role}','${role}');
    `,
      )
      .join("\n")}
  `);

  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const corePort = reserve.address().port;
  await new Promise((resolve) => reserve.close(resolve));
  const coreBase = `http://127.0.0.1:${corePort}`;
  const coreApi = `${coreBase}/api/v1`;

  const server = spawn(path.join(temp, "server"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}`,
      DOCFABRIC_MEILISEARCH_URL: meiliBase,
      DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
      DOCFABRIC_SESSION_COOKIE_SECURE: "false",
      DOCFABRIC_SESSION_TTL: "8h",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  processes.push(server);
  let serverErr = "";
  server.stderr.on("data", (c) => (serverErr += c));
  await until(
    async () => (await fetch(`${coreBase}/readyz`)).ok,
    `core ready: ${serverErr}`,
  );

  const body = (value) => ({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "intro",
        content: [{ type: "text", text: value }],
      },
    ],
  });
  async function request(
    endpoint,
    {
      method = "GET",
      data,
      status = method === "POST" ? 201 : 200,
      headers = {},
    } = {},
  ) {
    const res = await fetch(coreApi + endpoint, {
      method,
      headers: {
        Authorization: `Bearer ${adminCred.bearerToken}`,
        ...(method === "POST" && { "Idempotency-Key": crypto.randomUUID() }),
        ...(data && { "Content-Type": "application/json" }),
        ...headers,
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    const raw = await res.text();
    assert.equal(res.status, status, `${method} ${endpoint}: ${raw}`);
    return { result: JSON.parse(raw), etag: res.headers.get("ETag") };
  }
  const post = async (endpoint, data) =>
    (await request(endpoint, { method: "POST", data })).result;
  const projectBase = `/projects/${projectId}`;
  const version = await post(`${projectBase}/versions`, {
    key: "v1",
    name: "Version 1",
  });
  sql(
    `UPDATE projects SET default_product_version_id='${version.versionId}' WHERE id='${projectId}';`,
  );
  const { spaceId } = await post(`${projectBase}/spaces`, { name: "Guide A" });
  const { spaceId: archiveSpaceId } = await post(`${projectBase}/spaces`, {
    name: "Guide B",
  });
  const { spaceId: isolatedSpaceId } = await post(`${projectBase}/spaces`, {
    name: "Restricted",
  });
  const { spaceId: secondSpaceId } = await post("/projects/second/spaces", {
    name: "Second guide",
  });
  const { collectionId } = await post(`/spaces/${spaceId}/collections`, {
    name: "Only in A",
  });
  await post(`/spaces/${archiveSpaceId}/collections`, { name: "Only in B" });
  const category = await post(`${projectBase}/faq-categories`, {
    name: "Real category",
  });
  const documentInput = (title) => ({
    title,
    locale: "zh-CN",
    audience: "Customer",
    body: body(title),
    membership: { collectionIds: [], primaryCollectionId: null },
  });
  const createDocument = (space, title) =>
    post(`/spaces/${space}/documents`, documentInput(title));
  const faqInput = (question) => ({
    question,
    locale: "zh-CN",
    audience: "Customer",
    answer: body(question),
  });
  const snippetInput = (name) => ({ name, locale: "zh-CN", body: body(name) });
  const kept = await createDocument(spaceId, "Batch success");
  const failing = await createDocument(archiveSpaceId, "Batch failure");
  await createDocument(isolatedSpaceId, "Hidden ACL title");
  await createDocument(secondSpaceId, "Second project document");
  sql(
    `UPDATE spaces SET permission_mode='restricted' WHERE id='${isolatedSpaceId}';`,
  );
  // Persist a non-empty governance date so the true batch update must preserve it.
  const governancePath = (id) => `/documents/${id}/governance`;
  const initial = await request(governancePath(kept.documentId));
  await request(governancePath(kept.documentId), {
    method: "PUT",
    headers: { "If-Match": initial.etag },
    data: { ownerUserId: null, reviewDate: "2029-01-02", expirationDate: null },
  });
  const faqItems = await Promise.all(
    Array.from({ length: 51 }, (_, index) =>
      post(`${projectBase}/faqs`, faqInput(`Dense FAQ ${index}`)),
    ),
  );
  const assignment = `/faqs/${faqItems[0].faqId}/categories`;
  const assignmentState = await request(assignment);
  await request(assignment, {
    method: "POST",
    status: 200,
    headers: { "If-Match": assignmentState.etag },
    data: { categoryIds: [category.categoryId] },
  });
  await Promise.all(
    Array.from({ length: 21 }, (_, index) =>
      createDocument(spaceId, `Dense document ${index}`),
    ),
  );
  await Promise.all(
    Array.from({ length: 7 }, (_, index) =>
      post(`${projectBase}/snippets`, snippetInput(`Dense snippet ${index}`)),
    ),
  );
  await post("/projects/second/faqs", faqInput("Second project FAQ"));
  await post(
    "/projects/second/snippets",
    snippetInput("Second project snippet"),
  );
  const exactSnippet = await post(
    `${projectBase}/snippets`,
    snippetInput("Exact immutable preview"),
  );
  const exactBase = `/snippets/${exactSnippet.snippetId}`;
  const exactDraft = (await request(`${exactBase}/draft?locale=zh-CN`)).result;
  const frozen = await post(`${exactBase}/revisions?locale=zh-CN`, {
    expectedWorkingCopyVersion: exactDraft.workingCopyVersion,
    expectedApprovedRevision: null,
  });
  const exactIdentity = await request(exactBase);
  await request(
    `${exactBase}/revisions/${frozen.revision}/approve?locale=zh-CN`,
    {
      method: "POST",
      status: 200,
      headers: { "If-Match": exactIdentity.etag },
      data: { expectedApprovedRevision: null },
    },
  );
  console.log(
    command(
      "go",
      ["run", "./cmd/admin-search-rebuild", "--project", projectId],
      {
        cwd: path.join(root, "backend"),
        env: {
          ...dbEnv,
          DOCFABRIC_MEILISEARCH_URL: meiliBase,
          DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
        },
      },
    ),
  );
  console.log(
    "PASS: real Core writes and fixture setup; 21 documents, 51 FAQs, 7 Snippets plus controls",
  );

  const served = await serveConsole(coreApi);
  frontend = served.server;
  const origin = served.origin;
  browser = await chromium.launch();
  console.log(`Chromium ${browser.version()}`);
  const pageErrors = [];
  const allRoutes = [
    ["documents", "文档", "文档表格", "新建文档"],
    ["faq", "FAQ", "FAQ 表格", "新建 FAQ"],
    ["snippets", "复用内容", "复用内容表格", "新建复用内容"],
  ];

  async function login(role, route = "documents", theme = "pine") {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    await context.addInitScript(
      (value) => localStorage.setItem("docfabric:console-theme", value),
      theme,
    );
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on("pageerror", (error) => pageErrors.push(String(error)));
    await page.goto(`${origin}/#/project/${projectId}/${route}`);
    await page.getByRole("heading", { name: "登录" }).waitFor();
    await page.getByLabel("邮箱").fill(`${role}@example.test`);
    await page.getByLabel("密码").fill(adminPassword);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page
      .getByRole("heading", {
        name: allRoutes.find(([tab]) => tab === route)[1],
        exact: true,
      })
      .waitFor();
    return { page, context };
  }
  async function open(page, tab, project = projectId, reload = false) {
    const hash = `#/project/${project}/${tab}`;
    await page.evaluate((hash) => {
      location.hash = hash;
    }, hash);
    if (reload) await page.reload();
    const [, heading, table] = allRoutes.find(([route]) => route === tab);
    await page.getByRole("heading", { name: heading, exact: true }).waitFor();
    await page.getByRole("region", { name: table, exact: true }).waitFor();
  }
  const main = (page) => page.getByRole("main");
  const filter = async (page, name, option) => {
    await page.getByRole("combobox", { name, exact: true }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  async function focusRoundTrip(page, label, dialogName, field) {
    const button = main(page)
      .getByRole("button", { name: label, exact: true })
      .first();
    await button.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: dialogName, exact: true });
    await dialog.waitFor();
    await dialog.getByRole("textbox", { name: field, exact: true }).waitFor();
    assert(
      await dialog
        .getByRole("textbox", { name: field, exact: true })
        .evaluate((node) => node === document.activeElement),
    );
    await runAxe(page, dialogName);
    for (let index = 0; index < 9; index++) {
      await page.keyboard.press(index % 3 === 0 ? "Shift+Tab" : "Tab");
      assert(
        await dialog.evaluate((node) => node.contains(document.activeElement)),
      );
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await until(
      () => button.evaluate((node) => node === document.activeElement),
      `${label} focus return`,
    );
  }

  const { page, context } = await login("admin");
  for (const [tab, , , create] of allRoutes) {
    await open(page, tab);
    if (tab === "documents") await filter(page, "每页文档数", "20 条/页");
    const label = tab === "documents" ? "新建知识文档" : create;
    const field = {
      documents: "文档标题",
      faq: "FAQ 问题",
      snippets: "复用内容名称",
    }[tab];
    await focusRoundTrip(page, create, label, field);
    await main(page)
      .getByRole("button", { name: "下一页", exact: true })
      .click();
    await until(
      () =>
        main(page)
          .getByRole("button", { name: "上一页", exact: true })
          .isEnabled(),
      `${tab} pagination`,
    );
    await main(page)
      .getByRole("button", { name: "上一页", exact: true })
      .click();
  }
  console.log(
    "PASS: three list paginations and create dialogs Tab/Shift+Tab/Esc focus",
  );

  await open(page, "documents");
  await main(page)
    .getByRole("button", { name: "新建文档", exact: true })
    .click();
  const docDialog = page.getByRole("dialog", { name: "新建知识文档" });
  await docDialog.getByRole("combobox", { name: "所属知识空间" }).click();
  await page.getByRole("option", { name: "Guide A", exact: true }).click();
  await docDialog.getByRole("checkbox", { name: "Only in A" }).check();
  await docDialog.getByRole("button", { name: "取消主集合" }).click();
  const docTitle = `LongDocument${"MixedNarrowTitle".repeat(12)}`;
  await docDialog.getByRole("textbox", { name: "文档标题" }).fill(docTitle);
  await docDialog.getByLabel("首选语言").fill("en-US");
  await docDialog.getByRole("combobox", { name: "受众分类" }).click();
  await page.getByRole("option").filter({ hasText: "Internal" }).click();
  const documentCreateRoute = `**/api/v1/spaces/${spaceId}/documents`;
  const documentKeys = [];
  await page.route(documentCreateRoute, async (intercepted) => {
    if (intercepted.request().method() !== "POST")
      return intercepted.continue();
    documentKeys.push(intercepted.request().headers()["idempotency-key"]);
    const res = await intercepted.fetch();
    assert.equal(res.status(), 201);
    if (documentKeys.length === 1) await intercepted.abort();
    else await intercepted.fulfill({ response: res });
  });
  const docSubmit = docDialog.getByRole("button", {
    name: "创建文档",
    exact: true,
  });
  await docSubmit.evaluate((button) => {
    button.click();
    button.click();
  });
  await docDialog.getByRole("alert").waitFor();
  assert.equal(
    await docDialog.getByRole("textbox", { name: "文档标题" }).inputValue(),
    docTitle,
  );
  await docSubmit.click();
  await docDialog.waitFor({ state: "hidden" });
  await page.unroute(documentCreateRoute);
  assert.equal(documentKeys.length, 2);
  assert.equal(documentKeys[0], documentKeys[1]);
  await main(page).getByRole("textbox", { name: "搜索文档" }).fill(docTitle);
  await main(page)
    .getByRole("button", { name: docTitle, exact: true })
    .waitFor();
  const created = (
    await request(`${projectBase}/documents?limit=100`)
  ).result.items.find((doc) => doc.variants[0].title === docTitle);
  assert.equal(created.spaceId, spaceId);
  assert.deepEqual(created.membership, {
    collectionIds: [collectionId],
    primaryCollectionId: null,
  });
  assert.equal(created.variants[0].locale, "en-US");
  assert.equal(created.variants[0].audience, "Internal");
  assert.deepEqual(created.variants[0].applicableProductVersionIds, [
    version.versionId,
  ]);
  await main(page).getByRole("textbox", { name: "搜索文档" }).fill("Batch");
  await main(page).getByRole("checkbox", { name: "全选当前页文档" }).check();
  await main(page).getByRole("button", { name: "更改负责人" }).click();
  const bulk = page.getByRole("alertdialog", { name: "更改文档负责人" });
  await bulk
    .getByRole("textbox", { name: "项目成员用户 ID" })
    .fill("user-admin");
  await request(`/spaces/${archiveSpaceId}/archive`, {
    method: "POST",
    status: 200,
  });
  let writeAttempts = 0;
  page.on("request", (req) => {
    if (req.method() === "PUT" && req.url().endsWith("/governance"))
      writeAttempts++;
  });
  await bulk.getByRole("button", { name: "应用更改" }).evaluate((button) => {
    button.click();
    button.click();
  });
  await main(page).getByText("已更新 1 篇，失败 1 篇。").waitFor();
  const partial = await main(page)
    .getByText(/Batch failure · HTTP 409/)
    .innerText();
  assert.match(partial, /ARCHIVED/);
  assert.equal(writeAttempts, 2, "one governance PUT per selected document");
  const keptGovernance = (await request(governancePath(kept.documentId)))
    .result;
  assert.equal(keptGovernance.ownerUserId, "user-admin");
  assert.equal(keptGovernance.reviewDate, "2029-01-02");
  assert.notEqual(
    (await request(governancePath(failing.documentId))).result.ownerUserId,
    "user-admin",
  );
  assert(
    await main(page)
      .getByRole("checkbox", { name: "选择 Batch failure" })
      .isDisabled(),
  );
  await main(page)
    .getByRole("button", { name: /我的文档/ })
    .click();
  await main(page)
    .getByRole("button", { name: "Batch success", exact: true })
    .waitFor();
  assert.equal(
    await main(page)
      .getByRole("button", { name: "Batch failure", exact: true })
      .count(),
    0,
  );

  // Hold an actual network response for the old Space while switching to a new
  // filter. The second request completes before the first is released.
  let enterOld;
  let releaseOld;
  const oldStarted = new Promise((resolve) => {
    enterOld = resolve;
  });
  const oldRelease = new Promise((resolve) => {
    releaseOld = resolve;
  });
  const docRoute = `**/api/v1${projectBase}/documents?*`;
  await page.route(docRoute, async (route) => {
    await page.unroute(docRoute);
    const res = await route.fetch();
    enterOld();
    await oldRelease;
    await route.fulfill({ response: res }).catch(() => {});
  });
  await main(page).getByRole("textbox", { name: "搜索文档" }).fill("Dense");
  await oldStarted;
  await main(page)
    .getByRole("textbox", { name: "搜索文档" })
    .fill("Batch success");
  await main(page)
    .getByRole("button", { name: "Batch success", exact: true })
    .waitFor();
  releaseOld();
  await page.waitForTimeout(150);
  assert.equal(
    await main(page)
      .getByRole("button", { name: "Batch success", exact: true })
      .count(),
    1,
  );
  console.log(
    `PASS: Document creation and nullable primary, view/filter race, batch one success + ${partial}`,
  );

  async function createThenReturn(tab, label, fields, submit, name) {
    await open(page, tab);
    await main(page)
      .getByRole("button", { name: label, exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: label, exact: true });
    for (const [field, value] of fields)
      await dialog
        .getByRole("textbox", { name: field, exact: true })
        .fill(value);
    const route = `**/api/v1${projectBase}/${tab === "faq" ? "faqs" : "snippets"}`;
    // A transport failure after the real write lets the retry prove idempotency.
    const keys = [];
    await page.route(route, async (intercepted) => {
      if (intercepted.request().method() !== "POST")
        return intercepted.continue();
      keys.push(intercepted.request().headers()["idempotency-key"]);
      const res = await intercepted.fetch();
      assert.equal(res.status(), 201);
      if (keys.length === 1) await intercepted.abort();
      else await intercepted.fulfill({ response: res });
    });
    await dialog
      .getByRole("button", { name: submit, exact: true })
      .evaluate((button) => {
        button.click();
        button.click();
      });
    await dialog.getByRole("alert").waitFor();
    await page.keyboard.press("Escape");
    const discard = page.getByRole("alertdialog", { name: "放弃此次输入？" });
    await discard.waitFor();
    await discard.getByRole("button", { name: "取消", exact: true }).click();
    await discard.waitFor({ state: "hidden" });
    for (const [field, value] of fields)
      assert.equal(
        await dialog
          .getByRole("textbox", { name: field, exact: true })
          .inputValue(),
        value,
      );
    await dialog.getByRole("button", { name: submit, exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(keys.length, 2);
    assert.equal(keys[0], keys[1]);
    await page.unroute(route);
    const { result } = await request(
      `${projectBase}/${tab === "faq" ? "faqs" : "snippets"}?limit=100`,
    );
    const matches = result.items.filter(
      (record) => (record.name ?? record.variants[0].question) === name,
    );
    assert.equal(matches.length, 1);
    await open(page, tab);
  }
  const faqTitle = "Long FAQ " + "DenseText".repeat(17);
  await createThenReturn(
    "faq",
    "新建 FAQ",
    [
      ["FAQ 问题", faqTitle],
      ["答案首段", "Persistent real answer"],
    ],
    "创建 FAQ",
    faqTitle,
  );
  await filter(page, "分类过滤", "Real category");
  await main(page)
    .getByRole("button", { name: "Q: Dense FAQ 0", exact: true })
    .waitFor();
  assert.equal(
    await main(page)
      .getByRole("button", { name: /Q: Dense FAQ [1-9]/ })
      .count(),
    0,
  );
  await main(page)
    .getByRole("button", { name: "重置筛选", exact: true })
    .click();
  await main(page).getByRole("textbox", { name: "搜索问题" }).fill("Dense FAQ");
  await main(page).getByRole("button", { name: "检索", exact: true }).click();
  await main(page).getByRole("region", { name: "FAQ 检索结果表格" }).waitFor();
  await main(page).getByRole("button", { name: "下一页", exact: true }).click();
  await until(
    () =>
      main(page)
        .getByRole("button", { name: "上一页", exact: true })
        .isEnabled(),
    "FAQ search offset pagination",
  );
  await main(page).getByRole("textbox", { name: "搜索问题" }).press("Escape");
  await main(page)
    .getByRole("region", { name: "FAQ 表格", exact: true })
    .waitFor();

  await main(page)
    .getByRole("button", { name: "分类管理", exact: true })
    .click();
  const categoriesDialog = page.getByRole("dialog", { name: "FAQ 分类管理" });
  await categoriesDialog.getByText("Real category", { exact: true }).waitFor();
  await runAxe(page, "FAQ category dialog");
  await categoriesDialog
    .getByRole("button", { name: "归档", exact: true })
    .click();
  const categoryConfirm = page.getByRole("alertdialog", { name: /归档分类/ });
  await categoryConfirm
    .getByRole("button", { name: "确认归档并解除关联" })
    .click();
  await categoryConfirm.waitFor({ state: "hidden" });
  assert.deepEqual((await request(assignment)).result.categories, []);
  await page.keyboard.press("Escape");
  await categoriesDialog.waitFor({ state: "hidden" });

  const snippetTitle = "Long Snippet " + "DenseText".repeat(9);
  await createThenReturn(
    "snippets",
    "新建复用内容",
    [["复用内容名称", snippetTitle]],
    "创建并进入编辑器",
    snippetTitle,
  );
  await main(page)
    .getByRole("textbox", { name: "搜索复用内容" })
    .fill(snippetTitle);
  await main(page)
    .getByRole("button", { name: snippetTitle, exact: true })
    .waitFor();
  await filter(page, "编校状态过滤", "草稿");
  await filter(page, "引用情况过滤", "未被引用");
  await main(page)
    .getByRole("button", { name: snippetTitle, exact: true })
    .waitFor();
  await main(page)
    .getByRole("button", { name: "重置筛选", exact: true })
    .click();
  const pinnedRead = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname.endsWith(`${exactBase}/revisions`) &&
      url.searchParams.get("revision") === String(frozen.revision)
    );
  });
  await main(page)
    .getByRole("textbox", { name: "搜索复用内容" })
    .fill("Exact immutable preview");
  await main(page)
    .getByRole("button", { name: "Exact immutable preview", exact: true })
    .click();
  await pinnedRead;
  await page
    .getByRole("complementary", { name: "片段详情与内容预览" })
    .getByText(/不可变修订 #1/)
    .waitFor();
  await page
    .getByRole("article", { name: "片段内容预览" })
    .getByText("Exact immutable preview")
    .waitFor();
  console.log(
    "PASS: FAQ real search offset paging and category archive, exact Snippet revision preview",
  );
  console.log(
    "PASS: FAQ and Snippet real idempotent retry after lost response, retained inputs, classification and conjunctive filters",
  );

  for (const [tab, , ,] of allRoutes) {
    await open(page, tab);
    let started;
    let release;
    const captured = new Promise((resolve) => {
      started = resolve;
    });
    const resume = new Promise((resolve) => {
      release = resolve;
    });
    const route = `**/api/v1${projectBase}/${{ documents: "documents", faq: "faqs", snippets: "snippets" }[tab]}?*`;
    const pending = page.route(route, async (intercepted) => {
      await page.unroute(route);
      const response = await intercepted.fetch();
      started();
      await resume;
      await intercepted.fulfill({ response }).catch(() => {});
    });
    await pending;
    await page.reload();
    await captured;
    await open(page, tab, "second");
    release();
    await page.waitForTimeout(150);
    assert.match(await main(page).innerText(), /Second project/);
    assert.doesNotMatch(
      await main(page).innerText(),
      /Dense (FAQ|document|snippet)|Hidden ACL title/,
    );
  }
  console.log(
    "PASS: switching projects while all three old list responses are in flight",
  );

  for (const role of ["editor", "reviewer", "viewer"]) {
    const { page: actor, context: actorContext } = await login(role);
    for (const [tab, , , create] of allRoutes) {
      await open(actor, tab);
      assert.equal(
        (await main(actor)
          .getByRole("button", { name: create, exact: true })
          .count()) > 0,
        role !== "viewer",
        `${role}/${tab} create affordance`,
      );
      assert.doesNotMatch(await main(actor).innerText(), /Hidden ACL title/);
      if (tab === "documents") {
        await main(actor)
          .getByRole("textbox", { name: "搜索文档" })
          .fill("Batch success");
        await main(actor)
          .getByRole("checkbox", { name: "选择 Batch success" })
          .waitFor();
        assert.equal(
          await main(actor)
            .getByRole("checkbox", { name: "选择 Batch success" })
            .isEnabled(),
          role !== "viewer",
        );
      }
    }
    const denied = await actor.request.get(
      `${origin}/api/v1/projects/second/documents`,
    );
    assert([403, 404].includes(denied.status()));
    assert.doesNotMatch(await denied.text(), /Second project document/);
    await actorContext.close();
  }
  console.log(
    "PASS: administrator/editor/reviewer/viewer UI and masked unauthorized Project/Space",
  );

  for (const [index, theme] of ["pine", "midnight"].entries()) {
    const width = index === 0 ? 1440 : 390;
    const { page: themed, context: themedContext } = await login(
      "admin",
      "documents",
      theme,
    );
    await themed.setViewportSize({ width, height: 900 });
    for (const [tab] of allRoutes) {
      await open(themed, tab);
      await themed.waitForFunction(
        (value) => document.documentElement.dataset.consoleTheme === value,
        theme,
      );
      await assertZeroOverflow(themed, `${tab}/${width}/${theme}`);
      await runAxe(themed, `${tab}/${width}/${theme}`);
      if (width === 390) {
        const table = themed.getByRole("region", {
          name: allRoutes.find(([route]) => route === tab)[2],
          exact: true,
        });
        assert(
          await table
            .locator('[data-slot="table-container"]')
            .evaluate((node) => {
              node.scrollLeft = node.scrollWidth;
              const reached = node.scrollLeft > 0;
              node.scrollLeft = 0;
              return reached;
            }),
          `${tab} should scroll inside the table at 390px`,
        );
        if (tab === "snippets") {
          const trigger = table.getByRole("button").first();
          await trigger.click();
          const sheet = themed.getByRole("dialog", { name: "片段详情" });
          await sheet.waitFor();
          await themed.keyboard.press("Escape");
          await sheet.waitFor({ state: "hidden" });
          await until(
            () => trigger.evaluate((node) => node === document.activeElement),
            "snippet Sheet focus return",
          );
        }
      }
      await capture(themed, `${tab}-${theme}-${width}.png`);
    }
    await themedContext.close();
  }
  console.log(
    "PASS: three dense tables and zero axe violations in pine/1440 and midnight/390",
  );

  for (const [tab, heading, table] of allRoutes) {
    await page.evaluate((value) => {
      location.hash = value;
    }, `#/project/empty/${tab}`);
    await main(page)
      .getByRole("heading", { name: heading, exact: true })
      .waitFor();
    const emptyTitle = {
      documents: "暂无知识文档",
      faq: "尚无 FAQ",
      snippets: "尚无复用内容",
    }[tab];
    await main(page).getByText(emptyTitle, { exact: true }).waitFor();
    const apiPath = {
      documents: "documents",
      faq: "faqs",
      snippets: "snippets",
    }[tab];
    const broken = `**/api/v1/projects/second/${apiPath}?*`;
    await page.route(broken, (intercepted) => intercepted.abort(), {
      times: 1,
    });
    await page.evaluate((value) => {
      location.hash = value;
    }, `#/project/second/${tab}`);
    const retry = main(page).getByRole("button", {
      name: "重试加载",
      exact: true,
    });
    await retry.click();
    await main(page)
      .getByRole("region", { name: table, exact: true })
      .waitFor();
  }
  console.log(
    "PASS: empty project states plus transport failure and real retry in each list",
  );

  await request(`${projectBase}/archive`, { method: "POST", status: 200 });
  for (const [tab, , , create] of allRoutes) {
    await open(page, tab, projectId, true);
    await main(page).getByText("项目已归档，只读。").waitFor();
    assert.equal(
      await main(page)
        .getByRole("button", { name: create, exact: true })
        .count(),
      0,
    );
  }
  assert.deepEqual(pageErrors, []);
  console.log(
    "PASS: archived project lists remain visible, writes absent; zero pageerror",
  );
  await context.close();
} finally {
  if (browser) await browser.close().catch(() => {});
  if (frontend) await new Promise((r) => frontend.close(r)).catch(() => {});
  for (const p of processes) await stopProcess(p).catch(() => {});
  spawnSync("docker", ["rm", "-fv", container], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", storageContainer], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", meiliContainer], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
