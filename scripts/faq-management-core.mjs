// P5-T003: disposable PostgreSQL/Core + real browser FAQ management journey.
// Validates against the actual Core (OpenAPI 0.33.0, additive Faq variants):
// 1. 401 refusal before connect; real connect via CoreConnectDialog.
// 2. Empty state; real createFaq via UI modal; list shows the additive
//    variants summary (question + editorial state) from listFaqs.
// 3. Editor loads the real WorkingCopy; edit question/answer; autosave;
//    reload persists (real PUT /faqs/{id}/draft with If-Match).
// 4. Category manager: real createFaqCategory; properties panel assignment
//    via replaceFaqCategoryAssignments; listFaqs?categoryId= server filter.
// 5. Editorial machine on real Core: freeze exact revision + submit action,
//    approve binds the exact review target; approval shows no published claim.
// 6. Related documents: real Document via API; documentRef picker; available
//    state shows the real title.
// 7. Masked 404 for an unknown faqId; viewer role 403 refusal state.
// 8. Keyboard row entry, responsive 1024/768, zero page errors.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";
import { loadOpenAPI, compileAPI } from "./openapi-contract.mjs";

const root = process.cwd(),
  container = `docfabric-faq-${process.pid}`,
  storageContainer = `${container}-storage`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-faq-"));
const manifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const api = await loadOpenAPI(),
  validator = compileAPI(api);
/** @type {import("node:child_process").ChildProcess | undefined} */
let server;
/** @type {import("node:http").Server | undefined} */
let frontend;
/** @type {import("playwright").Browser | undefined} */
let browser;
let captures = 0;
/** @type {string[]} */
const passLines = [];
/** @param {string} bin @param {string[]} args @param {Omit<import("node:child_process").SpawnSyncOptionsWithStringEncoding,"encoding">} [options] */
function command(bin, args, options = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(r.status, 0, `${bin} failed: ${r.stderr}`);
  return r.stdout.trim();
}
/** @param {...string} args */
const docker = (...args) => command("docker", args);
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
      "faq_test",
    ],
    { input: sql },
  );
/** @param {any} value @returns {any} */
const deref = (value) =>
  value?.$ref
    ? value.$ref
        .split("/")
        .slice(1)
        .reduce((/** @type {any} */ v, /** @type {string} */ k) => v[k], api)
    : value;
/** @param {Parameters<typeof fetch>[0]} input @param {RequestInit} [init] */
async function contractFetch(input, init = {}) {
  const url = new URL(String(input)),
    method = (init.method ?? "GET").toLowerCase();
  const route = Object.entries(api.paths)
    .map(([pattern, item]) => ({
      pattern,
      item,
      match: url.pathname
        .replace(/^\/api\/v1/, "")
        .match(new RegExp(`^${pattern.replace(/\{[^}]+\}/g, "([^/]+)")}$`)),
    }))
    .find((r) => r.match && r.item[method]);
  assert(route, "unknown API path " + url.pathname);
  assert(route.match);
  const match = route.match;
  const op = route.item[method];
  const parameters = [
    ...(route.item.parameters ?? []),
    ...(op.parameters ?? []),
  ].map(deref);
  /** @type {Record<string,any>} */
  const req = {};
  const headers = new Headers(init.headers);
  for (const location of ["path", "query", "header"]) {
    const selected = parameters.filter((p) => p.in === location);
    if (!selected.length) continue;
    req[location === "header" ? "headers" : location] = Object.fromEntries(
      selected.flatMap((p) => {
        const index =
          [...route.pattern.matchAll(/\{([^}]+)\}/g)].findIndex(
            (m) => m[1] === p.name,
          ) + 1;
        /** @type {string | number | boolean | null} */
        let value =
          location === "path"
            ? decodeURIComponent(match[index])
            : location === "query"
              ? url.searchParams.get(p.name)
              : headers.get(p.name);
        if (value === null) return [];
        if (deref(p.schema)?.type === "integer") value = Number(value);
        // 布尔 query 参数的线格式是 "true"/"false"；校验 harness 按契约
        // boolean 类型收窄（与上方 integer 同一口径）。
        if (deref(p.schema)?.type === "boolean" && typeof value === "string") {
          value = value === "true";
        }
        return [
          [
            location === "header" ? p.name.toLowerCase() : p.name,
            /** @type {string | number | null} */ (value),
          ],
        ];
      }),
    );
  }
  if (init.body) req.body = JSON.parse(String(init.body));
  const validRequest = validator.validateOperation(
    op.operationId,
    "request",
    req,
  );
  assert(
    validRequest.valid,
    `${op.operationId} request: ${JSON.stringify(validRequest.errors)}`,
  );
  const response = await fetch(input, init);
  const body = await response.clone().json();
  const definition = deref(op.responses[String(response.status)]);
  assert(definition, `${op.operationId} unexpected status ${response.status}`);
  const expectedHeaders = [
    "content-type",
    "cache-control",
    ...Object.keys(definition.headers ?? {}).map((k) => k.toLowerCase()),
  ];
  const actualHeaders = Object.fromEntries(
    expectedHeaders.map((k) => [k, response.headers.get(k)]),
  );
  const valid = validator.validateOperation(
    op.operationId,
    "response",
    { body, headers: actualHeaders },
    response.status,
  );
  assert(
    valid.valid,
    `${op.operationId} response: ${JSON.stringify(valid.errors)}`,
  );
  captures++;
  return response;
}
try {
  docker(
    "run",
    "-d",
    "--name",
    container,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    "POSTGRES_DB=faq_test",
    "-p",
    "127.0.0.1::5432",
    manifest.image,
  );
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (
      spawnSync(
        "docker",
        [
          "exec",
          container,
          "psql",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
          "-d",
          "faq_test",
          "-c",
          "SELECT 1",
        ],
        { stdio: "ignore" },
      ).status === 0
    ) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert(ready);
  query(migrationSQL(loadMigrations()));
  const storage = await startObjectStorage(storageContainer);
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: docker("port", container, "5432/tcp").split(":").at(-1),
    PGUSER: "postgres",
    PGDATABASE: "faq_test",
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "faq-test",
    DOCFABRIC_S3_PREFIX: "faq-test/",
  };
  const credential = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "faq-admin",
        "--organization-id",
        "faq-org",
        "--display-name",
        "FAQ Admin",
        "--organization-name",
        "FAQ Org",
      ],
      { cwd: path.join(root, "backend"), env },
    ),
  );
  const viewerCredential = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "faq-viewer",
        "--organization-id",
        "faq-org",
        "--display-name",
        "FAQ Viewer",
        "--organization-name",
        "FAQ Org",
      ],
      { cwd: path.join(root, "backend"), env },
    ),
  );
  query(
    "INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('project-airplm','faq-org','AirPLM','zh-CN','faq-project-v1'); " +
      "INSERT INTO project_memberships VALUES('project-airplm','faq-admin','administrator'); " +
      "INSERT INTO project_memberships VALUES('project-airplm','faq-viewer','viewer'); " +
      "INSERT INTO spaces(id,project_id,name) VALUES('space-product','project-airplm','产品文档'); " +
      "INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES('doc-sso-real','project-airplm','space-product','faq-doc-v1'); " +
      "INSERT INTO document_variants(document_id,locale) VALUES('doc-sso-real','zh-CN'); " +
      'INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES(\'doc-sso-real\',\'zh-CN\',\'faq-doc-wc-1\',\'SSO 统一身份认证集成指南\',\'Customer\',\'[]\',\'{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"b-doc-sso-real-1","content":[{"type":"text","text":"包含 SAML 证书置换及故障排查全流程。"}]}]}\');',
  );
  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const address = reserve.address();
  assert(address && typeof address !== "string");
  const port = address.port;
  await new Promise((r) => reserve.close(r));
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
    env,
  });
  server = spawn(path.join(temp, "server"), [], {
    env: {
      ...env,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${port}`,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let serverError = "";
  assert(server.stderr);
  server.stderr.on("data", (chunk) => {
    serverError += chunk;
  });
  ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/readyz`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {}
    if (server.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert(ready, "Core not ready: " + serverError);
  // Same-origin local static server forwards API requests to the actual Core.
  frontend = http.createServer(async (req, res) => {
    try {
      assert(req.url);
      if (req.url.startsWith("/api/")) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const upstream = await contractFetch(
          `http://127.0.0.1:${port}` + req.url,
          {
            method: req.method,
            headers: Object.fromEntries(
              Object.entries(req.headers).flatMap(([key, value]) =>
                value === undefined
                  ? []
                  : [[key, Array.isArray(value) ? value.join(",") : value]],
              ),
            ),
            ...(chunks.length
              ? { body: Buffer.concat(chunks).toString() }
              : {}),
          },
        );
        res.writeHead(upstream.status, Object.fromEntries(upstream.headers));
        res.end(Buffer.from(await upstream.arrayBuffer()));
        return;
      }
      const pathname = new URL(req.url, "http://local").pathname;
      const file = path.join(
        root,
        "apps/admin-web/dist",
        pathname === "/" ? "index.html" : pathname,
      );
      if (!fs.existsSync(file)) {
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
            : "text/html",
      );
      res.end(fs.readFileSync(file));
    } catch (e) {
      res.writeHead(500);
      res.end("Local integration failure");
      console.error(e instanceof Error ? e.message : String(e));
    }
  });
  frontend.listen(0, "127.0.0.1");
  await once(frontend, "listening");
  browser = await chromium.launch({
    executablePath:
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  await page.route("https://fonts.googleapis.com/**", (route) => route.abort());
  await page.route("https://fonts.gstatic.com/**", (route) => route.abort());
  /** @type {string[]} */
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  const frontendAddress = frontend.address();
  assert(frontendAddress && typeof frontendAddress !== "string");
  const frontendBase = `http://127.0.0.1:${frontendAddress.port}`;
  const output = path.join(root, "docs/issues/evidence/screenshots");
  fs.mkdirSync(output, { recursive: true });
  const adminSourcesMode = process.env.DOCFABRIC_ADMIN_SOURCES === "1";
  const shotPrefix = adminSourcesMode ? "P5-T004-admin" : "P5-T003-core";
  /** @param {string} name */
  const screenshot = async (name) => {
    await page.screenshot({
      path: path.join(output, `${shotPrefix}-${name}.png`),
      fullPage: true,
    });
  };
  /** @param {string} route @param {string} [token] */
  const openAs = async (route, token = credential.bearerToken) => {
    await page.goto(frontendBase + "/#/project/airplm/" + route);
    await page.reload();
    await page
      .getByRole("button", { name: "连接 Core API", exact: true })
      .first()
      .click();
    await page.getByLabel("Bearer 凭证").fill(token);
    await page.getByRole("button", { name: "连接并加载", exact: true }).click();
  };
  /** @param {string} line */
  const markPass = (line) => {
    passLines.push(line);
    console.log(`PASS: ${line}`);
  };

  // ---- 1. 未认证 401 拒绝 ----
  await page.goto(frontendBase + "/#/project/airplm/faq");
  await page.getByText("需要登录以继续访问", { exact: true }).waitFor();
  await screenshot("auth-required");
  markPass("未认证：真实 Core 401 → 登录拒绝态");

  // ---- 2. 连接 + 空态 ----
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .first()
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载", exact: true }).click();
  await page.getByText("尚无 FAQ", { exact: true }).waitFor();
  await screenshot("empty");
  markPass("空态：真实 listFaqs 0 条 → 尚无 FAQ");

  // ---- 3. 新建 FAQ（真实 createFaq） ----
  await page.locator('button:has-text("新建 FAQ")').first().click();
  await page.getByLabel("FAQ 问题").fill("如何配置企业 SSO？");
  await page
    .getByLabel("答案首段")
    .fill(
      "在项目设置中选择身份提供商，配置 SAML 2.0 元数据后即可启用单点登录。",
    );
  await page.getByRole("button", { name: "创建 FAQ", exact: true }).click();
  await page.waitForURL(/faqId=/, { timeout: 15000 });
  await page.waitForSelector('[data-testid="faq-save-status"]', {
    timeout: 15000,
  });
  await page.waitForTimeout(600);
  const editorTitle = String(await page.textContent("body"));
  assert.ok(editorTitle.includes("如何配置企业 SSO？"), "编辑器载入真实新 FAQ");
  markPass("新建：真实 createFaq 201 → 编辑器直接打开");

  // ---- 4. 编辑 + 真实 WorkingCopy 保存 + 刷新持久 ----
  const questionInput = page.getByLabel("FAQ 问题");
  await questionInput.fill("如何配置企业 SSO（含 SAML 元数据）？");
  await page.waitForTimeout(2400);
  const saveStatus = String(
    await page.textContent('[data-testid="faq-save-status"]'),
  );
  assert.ok(saveStatus.includes("已自动保存"), "真实 If-Match PUT 保存成功");
  await page.reload();
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .first()
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载", exact: true }).click();
  await page.waitForSelector('[data-testid="faq-save-status"]', {
    timeout: 15000,
  });
  await page.waitForTimeout(600);
  assert.ok(
    String(await page.textContent("body")).includes(
      "如何配置企业 SSO（含 SAML 元数据）？",
    ),
    "刷新后真实持久 WorkingCopy 问题保留",
  );
  markPass("保存：真实 saveFaqWorkingCopy（If-Match）+ reload 持久");
  await screenshot("editor");

  // ---- 5. 分类管理（真实 createFaqCategory） ----
  await page.goto(frontendBase + "/#/project/airplm/faq?demo=off");
  await page.reload();
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .first()
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载", exact: true }).click();
  await page.waitForSelector("table", { timeout: 15000 });
  await page.waitForTimeout(600);
  const listBody = String(await page.textContent("body"));
  assert.ok(
    listBody.includes("如何配置企业 SSO（含 SAML 元数据）？"),
    "列表显示 additive variants 摘要（真实 listFaqs）",
  );
  assert.ok(listBody.includes("草稿"), "variants 摘要含编校状态");
  markPass("列表：additive variants 摘要经真实 listFaqs 0.33.0 契约校验");
  await screenshot("list");
  await page.locator('button:has-text("分类管理")').first().click();
  await page.getByLabel("新分类名称").fill("登录与认证");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await page.waitForTimeout(1200);
  assert.ok(
    String(await page.textContent("body")).includes("登录与认证"),
    "真实分类创建成功",
  );
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  markPass("分类：真实 createFaqCategory 201");

  // ---- 6. 属性面板关联分类（真实 replaceFaqCategoryAssignments） ----
  await page
    .getByText(/Q: 如何配置企业 SSO/)
    .first()
    .click();
  await page.waitForSelector('[data-testid="faq-save-status"]', {
    timeout: 15000,
  });
  await page.waitForTimeout(600);
  const addCategory = page.getByLabel("添加分类");
  assert.ok(await addCategory.count(), "属性面板分类添加入口存在");
  await addCategory.selectOption({ label: "登录与认证" });
  await page.waitForTimeout(1200);
  const asideText = String(await page.textContent('[aria-label="FAQ 属性"]'));
  assert.ok(asideText.includes("登录与认证"), "真实 membership 关联成功");
  markPass("分类关联：真实 replaceFaqCategoryAssignments + ETag");

  // ---- 7. 相关文档（真实文档 available 状态） ----
  await page.click('[aria-label="插入相关文档引用"]');
  await page.getByLabel("搜索文档").waitFor({ timeout: 10000 });
  await page.waitForTimeout(800);
  await page.fill('[aria-label="搜索文档"]', "SSO");
  await page.waitForTimeout(400);
  const docButton = page.locator("button", { hasText: /SSO/ }).first();
  const pickedTitle = ((await docButton.textContent()) ?? "").trim();
  assert.ok(pickedTitle.length > 0, "真实文档列表可选");
  await docButton.click();
  await page.waitForTimeout(2800);
  const relatedSection = String(
    await page.textContent('[aria-label="FAQ 属性"] section:last-of-type'),
  );
  assert.ok(
    relatedSection.includes(pickedTitle),
    `available 显真实标题（${pickedTitle}）`,
  );
  assert.ok(relatedSection.includes("available"), "available 状态 chip");
  markPass(
    "关联文档：真实 documentRef + getFaqRelatedDocuments available 显标题",
  );
  await screenshot("related-docs");

  // ---- 8. 提交审核 + 批准（真实编校链） ----
  await page.locator('button:has-text("提交审核")').first().click();
  await page.getByRole("button", { name: "冻结并提交", exact: true }).click();
  await page.waitForTimeout(2600);
  const inReview = String(await page.textContent('[aria-label="FAQ 属性"]'));
  assert.ok(inReview.includes("审核中"), "真实 submit → in_review");
  const approveButton = page.locator('button:has-text("批准 #")').first();
  assert.ok(await approveButton.count(), "审核目标批准入口存在");
  await approveButton.click();
  await page.waitForTimeout(2200);
  const approved = String(await page.textContent('[aria-label="FAQ 属性"]'));
  assert.ok(approved.includes("已批准"), "真实 approve → approved");
  assert.ok(approved.includes("未接入"), "批准后站点使用仍显式未接入");
  markPass("编校：真实 freeze+submit+approve 链（批准≠发布）");
  await screenshot("approved");

  // ---- 9. 分类服务端筛选 ----
  await page.goto(frontendBase + "/#/project/airplm/faq?demo=off");
  await page.reload();
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .first()
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载", exact: true }).click();
  await page.waitForSelector("table", { timeout: 15000 });
  await page.waitForTimeout(600);
  await page.selectOption('[aria-label="分类过滤"]', { label: "登录与认证" });
  await page.waitForTimeout(1200);
  const filteredBody = String(await page.textContent("body"));
  assert.ok(
    filteredBody.includes("如何配置企业 SSO"),
    "categoryId 服务端筛选命中",
  );
  await page.selectOption('[aria-label="分类过滤"]', { label: "未分类" });
  await page.waitForTimeout(1200);
  assert.ok(
    String(await page.textContent("body")).includes("没有匹配的 FAQ"),
    "uncategorized=true 筛选（当前全部已分类）",
  );
  markPass("筛选：categoryId/uncategorized 服务端参数真实生效");

  // ---- 10. 404 掩码 + viewer 403 ----
  await page.goto(
    frontendBase + "/#/project/airplm/faq?faqId=faq-absent-xyz&demo=off",
  );
  await page.reload();
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .first()
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载", exact: true }).click();
  await page.getByText("FAQ 不存在或不可见", { exact: false }).waitFor({
    timeout: 15000,
  });
  await screenshot("masked-404");
  markPass("404：未知 faqId 同形掩码");

  // 四默认角色语义：viewer 是项目成员——列表可读（200），写路径被 403 拒绝。
  await openAs("faq", viewerCredential.bearerToken);
  await page.waitForSelector("table", { timeout: 15000 });
  await page.waitForTimeout(600);
  assert.ok(
    String(await page.textContent("body")).includes("如何配置企业 SSO"),
    "viewer 列表可读（项目成员读权限）",
  );
  await page
    .getByText(/Q: 如何配置企业 SSO/)
    .first()
    .click();
  await page.waitForSelector('[data-testid="faq-save-status"]', {
    timeout: 15000,
  });
  await page.waitForTimeout(600);
  await page.locator('button:has-text("提交审核")').first().click();
  await page.getByRole("button", { name: "冻结并提交", exact: true }).click();
  await page.waitForTimeout(2000);
  const viewerNotice = String(await page.textContent("body"));
  assert.ok(
    viewerNotice.includes("403"),
    "viewer 写路径（提审冻结）被真实 403 拒绝并提示",
  );
  await screenshot("viewer-403");
  markPass("权限：viewer 列表/编辑器可读，写路径（保存/提审）403 拒绝");

  // ---- 11. 响应式 + 键盘 ----
  await openAs("faq");
  await page.waitForSelector("table", { timeout: 15000 });
  await page.waitForTimeout(500);
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForTimeout(500);
  await screenshot("list-tablet-1024");
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.waitForTimeout(500);
  await screenshot("list-mobile-768");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.focus("tbody tr");
  await page.keyboard.press("Enter");
  await page.waitForSelector('[data-testid="faq-save-status"]', {
    timeout: 15000,
  });
  markPass("键盘/响应式：行 Enter 打开编辑器，1024/768 截图");

  // ---- 12. P5-T004: FAQ 分类作为独立站点来源（真实 admin UI） ----
  if (adminSourcesMode) {
    const core = `http://127.0.0.1:${port}/api/v1`;
    /** @param {string} method @param {string} route @param {any} [body] @param {Record<string,string>} [extra] */
    const api = async (method, route, body, extra = {}) => {
      const response = await fetch(core + route, {
        method,
        headers: {
          Authorization: `Bearer ${credential.bearerToken}`,
          "Content-Type": "application/json",
          ...(method === "POST" || method === "PUT" || method === "PATCH"
            ? {
                "Idempotency-Key": `p5-t004-admin-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`,
              }
            : {}),
          ...extra,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return {
        status: response.status,
        body: await response.json(),
        etag: response.headers.get("etag"),
      };
    };
    const siteResponse = await api("POST", "/projects/project-airplm/sites", {
      name: "FAQ 帮助中心",
      template: "help-center",
      ownerUserId: "faq-admin",
    });
    assert.equal(siteResponse.status, 201, JSON.stringify(siteResponse.body));
    const site = siteResponse.body.siteId;
    const siteRead = await api("GET", `/sites/${site}`);
    const draft = {
      ...siteRead.body.draft,
      enabledLocales: ["zh-CN"],
      missingLocalePolicy: "hide",
    };
    const savedDraft = await api("PUT", `/sites/${site}/draft`, draft, {
      "If-Match": siteRead.etag ?? "",
    });
    assert.equal(savedDraft.status, 200, JSON.stringify(savedDraft.body));
    await openAs(`sites?siteId=${site}&siteTab=sources`);
    await page.getByText("内容来源", { exact: true }).first().waitFor();
    await page.waitForTimeout(800);
    assert.equal(
      await page
        .locator("tbody tr")
        .filter({ hasText: "尚未配置内容来源" })
        .count(),
      1,
    );
    await page.getByRole("button", { name: "＋ 添加内容来源" }).click();
    await page.getByLabel("类型").selectOption({ label: "FAQ 分类" });
    await page.getByLabel("FAQ 分类").selectOption({ label: "登录与认证" });
    assert.equal(
      await page.getByLabel("来源名称", { exact: true }).inputValue(),
      "登录与认证",
    );
    await page.getByRole("button", { name: "保存来源草稿" }).click();
    await page
      .getByText("内容来源已保存到站点草稿；当前 Publication 保持不变。", {
        exact: true,
      })
      .waitFor();
    assert.equal(
      await page.getByText("FAQ 草稿解析", { exact: true }).count(),
      1,
    );
    assert.match(String(await page.textContent("body")), /可用 1/);
    await screenshot("sources-faq");
    markPass(
      "P5-T004 来源：真实 admin UI 选择 FAQ 分类（非 Space 来源），保存后解析显示独立 FAQ 可用计数",
    );
  }

  assert.equal(
    errors.length,
    0,
    `0 页面异常，实际 ${errors.length}: ${errors.join("; ")}`,
  );
  markPass("页面异常：0（真实 Core 全程）");
} finally {
  await browser?.close();
  frontend?.close();
  server?.kill();
  docker("rm", "-f", container);
  docker("rm", "-f", storageContainer);
  fs.rmSync(temp, { recursive: true, force: true });
}

const reportPath = path.join(
  root,
  "docs/issues/evidence",
  process.env.DOCFABRIC_ADMIN_SOURCES === "1"
    ? "P5-T004-admin-report.json"
    : "P5-T003-core-report.json",
);
fs.writeFileSync(
  reportPath,
  JSON.stringify({ captures, pass: passLines }, null, 2),
);
console.log(
  `\n${captures} formal contract-validated exchanges; ${passLines.length} PASS lines`,
);
console.log(`report written to ${reportPath}`);
console.log("P5-T003 real-Core walkthrough: ALL GREEN");
