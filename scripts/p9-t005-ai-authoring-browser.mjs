// @ts-nocheck
// P9-T005: 真实栈 + Playwright Chromium + @axe-core/playwright UI 验收脚本。
// 覆盖：
//  1. 共享 kdoc-editor 行内 AI 写作浮层（Bubble / Slash /ai / 知识库测试期优雅降级 / 替换保留 blockId / 插入下方 / 单步撤销 / Esc 焦点恢复 / 429 限流提示）。
//  2. Document 多语言变体结构化翻译（AddLocaleVariantModal AI 初始化缺失语种 + VariantTranslationModal 差异对比/预览/412 冲突刷新与 If-Match 应用/绝不自动提审）。
//  3. FAQ 编辑器行内 AI 写作与受限块集兼容。
//  4. Toggle（authoringEnabled=false）/ Viewer 角色 / 归档冻结门控（零 AI 入口）。
//  5. 1440x900 桌面端与 390x844 移动端零横向溢出 + @axe-core/playwright 无 critical/serious 违规 + 0 pageerrors。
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
const container = `docfabric-p9t005-${process.pid}`;
const storageContainer = `${container}-storage`;
const database = "p9_t005_browser_test";
const projectId = "project-airplm";
const adminEmail = "admin@example.com";
const viewerEmail = "viewer@example.com";
const password = "DocFabric-P9-T005-Pass!";
const consoleDist = path.resolve(root, "apps/admin-web/dist");
const evidenceDir = path.resolve(root, "logs/P9-T005/acceptance");
fs.mkdirSync(evidenceDir, { recursive: true });

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p9t005-"));
const migrations = loadMigrations();
const manifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);

const docBody = () => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "heading",
      id: "h-intro",
      attrs: { level: 1 },
      content: [{ type: "text", text: "AI 协作文档指南" }],
    },
    {
      type: "paragraph",
      id: "p-intro",
      content: [{ type: "text", text: "这是一段等待 AI 润色的原始说明。" }],
    },
    {
      type: "codeBlock",
      id: "code-cfg",
      attrs: { language: "json" },
      content: [{ type: "text", text: '{"timeoutMs": 3000}' }],
    },
    {
      type: "callout",
      id: "note-1",
      attrs: { kind: "info" },
      content: [
        {
          type: "paragraph",
          id: "note-1-p",
          content: [{ type: "text", text: "重要：应用 AI 结果只写入草稿。" }],
        },
      ],
    },
  ],
});

const faqBody = (text) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "paragraph",
      id: "faq-p1",
      content: [{ type: "text", text }],
    },
  ],
});

const processes = [];
let browser;
let frontend;
let mockOpenAI;
const passLines = [];

function markPass(line) {
  passLines.push(line);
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

async function until(probe, label, ms = 25000) {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      if (await probe()) return;
    } catch {
      // retry
    }
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

try {
  // ---- 1. Mock OpenAI-Compatible Server (Chat Only; Zero Embedding) ----
  const aiState = {
    forceStatus: null,
    translateCount: 0,
  };
  mockOpenAI = http.createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));

    if (aiState.forceStatus) {
      const st = aiState.forceStatus;
      aiState.forceStatus = null;
      res.writeHead(st, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message: st === 429 ? "rate limited" : "upstream unavailable",
            code: st === 429 ? "rate_limit_exceeded" : "service_unavailable",
          },
        }),
      );
      return;
    }

    if (!body.stream) {
      const userMsg = body.messages?.[1]?.content ?? "";
      let handledTranslate = false;
      try {
        const parsed = JSON.parse(userMsg);
        if (Array.isArray(parsed?.items) && parsed.targetLocale) {
          aiState.translateCount += 1;
          const out = {};
          const suffix =
            aiState.translateCount > 1 ? ` v${aiState.translateCount}` : "";
          for (const item of parsed.items) {
            out[item.id] = `[${parsed.targetLocale}${suffix}] ${item.text}`;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              model: "mock-chat",
              choices: [
                {
                  message: { content: JSON.stringify({ translations: out }) },
                  finish_reason: "stop",
                },
              ],
              usage: {
                prompt_tokens: 18,
                completion_tokens: 14,
                total_tokens: 32,
              },
            }),
          );
          handledTranslate = true;
        }
      } catch {
        // probe request
      }
      if (!handledTranslate) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            model: "mock-chat",
            choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          }),
        );
      }
      return;
    }

    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const streamDeltas = ["AI 优化后正文：", "步骤清晰且符合编写规范。"];
    for (const delta of streamDeltas) {
      res.write(
        `data: ${JSON.stringify({
          model: "mock-chat",
          choices: [{ delta: { content: delta } }],
        })}\n\n`,
      );
    }
    res.write(
      `data: ${JSON.stringify({
        model: "mock-chat",
        choices: [{ delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 24, completion_tokens: 16, total_tokens: 40 },
      })}\n\n`,
    );
    res.end("data: [DONE]\n\n");
  });
  mockOpenAI.listen(0, "127.0.0.1");
  await once(mockOpenAI, "listening");
  const mockAiBase = `http://127.0.0.1:${mockOpenAI.address().port}/v1`;

  // ---- 2. Go binaries + Postgres + RustFS + Server + Worker ----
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
  const dbEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "p9t005-test",
    DOCFABRIC_S3_PREFIX: "p9t005-test/",
    DOCFABRIC_MEILISEARCH_URL: "http://127.0.0.1:17700",
    DOCFABRIC_MEILISEARCH_API_KEY: "p9t005-dummy-meili",
    DOCFABRIC_OIDC_SECRET_KEY:
      "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
    DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
    DOCFABRIC_AI_MAX_RATE_LIMIT_RPM: "120",
    DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
  };

  command(
    "go",
    [
      "run",
      "./cmd/identity-bootstrap",
      "--user-id",
      "p9t005-admin",
      "--organization-id",
      "org-ai",
      "--display-name",
      "AI 管理员",
      "--organization-name",
      "AI Org",
      "--email",
      adminEmail,
      "--password",
      password,
    ],
    { cwd: path.join(root, "backend"), env: dbEnv },
  );
  command(
    "go",
    [
      "run",
      "./cmd/identity-bootstrap",
      "--user-id",
      "p9t005-viewer",
      "--organization-id",
      "org-ai",
      "--display-name",
      "只读访客",
      "--organization-name",
      "AI Org",
      "--email",
      viewerEmail,
      "--password",
      password,
    ],
    { cwd: path.join(root, "backend"), env: dbEnv },
  );
  query(
    `UPDATE organization_memberships SET role='viewer' WHERE user_id='p9t005-viewer';
     INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','org-ai','AirPLM','zh-CN','p9t005-proj-v1');
     INSERT INTO project_memberships VALUES('${projectId}','p9t005-admin','administrator');
     INSERT INTO project_memberships VALUES('${projectId}','p9t005-viewer','viewer');
     UPDATE users SET must_change_password=false WHERE email IN ('${adminEmail}','${viewerEmail}');`,
  );

  const reservePort = async () => {
    const srv = http.createServer();
    srv.listen(0, "127.0.0.1");
    await once(srv, "listening");
    const port = srv.address().port;
    await new Promise((r) => srv.close(r));
    return port;
  };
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
  await until(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${corePort}/readyz`)).ok;
    } catch {
      return false;
    }
  }, `Core server readiness (${serverError})`);

  const worker = spawn(path.join(temp, "worker"), [], {
    env: dbEnv,
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(worker);
  worker.stderr.on("data", (chunk) => {
    const line = chunk.toString("utf8").trim();
    if (line && line.includes("failed")) console.error("[worker]", line);
  });
  worker.on("exit", (code) => {
    if (code && code !== 0) {
      console.error("[worker] exited unexpectedly with code", code);
    }
  });

  const mime = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".svg": "image/svg+xml",
    ".json": "application/json",
  };
  frontend = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", consoleOrigin);
    if (reqUrl.pathname.startsWith("/api/")) {
      const upstream = http.request(
        `http://127.0.0.1:${corePort}${reqUrl.pathname}${reqUrl.search}`,
        {
          method: req.method,
          headers: { ...req.headers, host: `127.0.0.1:${corePort}` },
        },
        (upRes) => {
          res.writeHead(upRes.statusCode ?? 502, upRes.headers);
          upRes.pipe(res);
        },
      );
      req.pipe(upstream);
      upstream.on("error", () => res.writeHead(502).end());
      return;
    }
    const rel = reqUrl.pathname === "/" ? "/index.html" : reqUrl.pathname;
    const file = path.resolve(consoleDist, `.${rel}`);
    if (!file.startsWith(path.resolve(consoleDist)) || !fs.existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": mime[path.extname(file)] ?? "application/octet-stream",
    });
    fs.createReadStream(file).pipe(res);
  });
  frontend.listen(frontendPort, "127.0.0.1");
  await once(frontend, "listening");

  // ---- 3. Seed Org/Project AI settings + Space + Document + FAQ + Archived Space ----
  const loginRes = await fetch(`${coreBase}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: adminEmail, password }),
  });
  assert.equal(loginRes.status, 200, "admin login");
  const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";

  const api = async (endpoint, init = {}) =>
    fetch(`${coreBase}${endpoint}`, {
      ...init,
      headers: {
        Cookie: cookie,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });

  const orgAiGet = await api("/organizations/org-ai/ai/settings");
  assert.equal(orgAiGet.status, 200);
  const orgAiEtag = orgAiGet.headers.get("etag");
  const orgAiPut = await api("/organizations/org-ai/ai/settings", {
    method: "PUT",
    headers: { "If-Match": orgAiEtag },
    body: JSON.stringify({
      enabled: true,
      chat: {
        providerType: "openai_compatible",
        baseUrl: mockAiBase,
        model: "mock-chat",
        apiKey: "mock-secret-key",
        temperature: 0.2,
        maxOutputTokens: 1024,
      },
      embedding: null,
      vision: null,
    }),
  });
  assert.equal(orgAiPut.status, 200, "configure org AI chat-only");

  const projAiGet = await api(`/projects/${projectId}/ai/settings`);
  assert.equal(projAiGet.status, 200);
  let projAiEtag = projAiGet.headers.get("etag");
  const projAiPut = await api(`/projects/${projectId}/ai/settings`, {
    method: "PUT",
    headers: { "If-Match": projAiEtag },
    body: JSON.stringify({
      authoringEnabled: true,
      knowledgeAssistantEnabled: true,
    }),
  });
  assert.equal(projAiPut.status, 200, "enable project authoring");
  projAiEtag = projAiPut.headers.get("etag");

  const spaceRes = await api(`/projects/${projectId}/spaces`, {
    method: "POST",
    headers: { "Idempotency-Key": `space-${randomUUID()}` },
    body: JSON.stringify({ name: "AI 写作指南", slug: "ai-guide" }),
  });
  assert.equal(spaceRes.status, 201);
  const { spaceId } = await spaceRes.json();

  const docRes = await api(`/spaces/${spaceId}/documents`, {
    method: "POST",
    headers: { "Idempotency-Key": `doc-${randomUUID()}` },
    body: JSON.stringify({
      locale: "zh-CN",
      title: "AI 协作文档指南",
      slug: "ai-guide-doc",
      audience: "Customer",
      body: docBody(),
    }),
  });
  assert.equal(
    docRes.status,
    201,
    `create doc failed: ${await docRes.clone().text()}`,
  );
  const { documentId } = await docRes.json();

  const archivedSpaceRes = await api(`/projects/${projectId}/spaces`, {
    method: "POST",
    headers: { "Idempotency-Key": `arc-space-${randomUUID()}` },
    body: JSON.stringify({ name: "归档空间", slug: "archived-ai-space" }),
  });
  assert.equal(archivedSpaceRes.status, 201);
  const { spaceId: archivedSpaceId } = await archivedSpaceRes.json();
  const archivedDocRes = await api(`/spaces/${archivedSpaceId}/documents`, {
    method: "POST",
    headers: { "Idempotency-Key": `arc-doc-${randomUUID()}` },
    body: JSON.stringify({
      locale: "zh-CN",
      title: "已归档文档",
      slug: "archived-ai-doc",
      audience: "Customer",
      body: docBody(),
    }),
  });
  assert.equal(
    archivedDocRes.status,
    201,
    `create archived doc failed: ${await archivedDocRes.clone().text()}`,
  );
  const { documentId: archivedDocId } = await archivedDocRes.json();
  const arcSpaceGet = await api(`/spaces/${archivedSpaceId}`);
  const arcSpaceEtag = arcSpaceGet.headers.get("etag");
  const arcSpaceDel = await api(`/spaces/${archivedSpaceId}/archive`, {
    method: "POST",
    headers: {
      "If-Match": arcSpaceEtag,
      "Idempotency-Key": `arc-${randomUUID()}`,
    },
  });
  assert.equal(arcSpaceDel.status, 200);

  const faqRes = await api(`/projects/${projectId}/faqs`, {
    method: "POST",
    headers: { "Idempotency-Key": `faq-${randomUUID()}` },
    body: JSON.stringify({
      locale: "zh-CN",
      question: "如何开启 AI 辅助写作？",
      audience: "Customer",
      answer: faqBody("初始 FAQ 答案段落。"),
    }),
  });
  assert.equal(
    faqRes.status,
    201,
    `create faq failed: ${await faqRes.clone().text()}`,
  );
  const { faqId } = await faqRes.json();

  markPass(
    "PASS: seeded Org Chat-only AI, Document, Archived Space, and FAQ on real PostgreSQL",
  );

  // ---- 4. Chromium Playwright Verification ----
  browser = await chromium.launch({
    executablePath:
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await page.route(/fonts\.(gstatic|googleapis)\.com/, (r) => r.abort());
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));

  async function loginAs(targetPage, email) {
    await targetPage.goto(`${consoleOrigin}/#/login`);
    await targetPage.getByLabel("邮箱").fill(email);
    await targetPage.getByLabel("密码").fill(password);
    await targetPage.getByRole("button", { name: "登录" }).click();
    await targetPage.waitForFunction(
      () => !window.location.hash.includes("#/login"),
      undefined,
      { timeout: 15000 },
    );
  }

  async function assertNoHorizontalOverflow(label) {
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );
    assert.equal(overflow, false, `unexpected horizontal overflow (${label})`);
  }

  async function axeCheck(label) {
    const res = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    const serious = res.violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    );
    assert.deepEqual(
      serious,
      [],
      `axe critical/serious violations (${label}): ${JSON.stringify(serious)}`,
    );
  }

  await loginAs(page, adminEmail);

  // ---- Scenario A: DocumentEditor Inline AI Authoring ----
  await page.goto(
    `${consoleOrigin}/#/project/airplm/spaces/${spaceId}/documents/${documentId}`,
  );
  await page.getByRole("textbox", { name: "文档正文" }).waitFor();

  // Select text inside p-intro to reveal BubbleMenu -> AI button
  const introP = page.locator('.tiptap [data-block-id="p-intro"]');
  await introP.waitFor();
  await introP.click({ clickCount: 3 });
  await page.getByTestId("bubble-ai-btn").waitFor();
  await page.getByTestId("bubble-ai-btn").click();
  await page.getByTestId("kdoc-ai-panel").waitFor();

  await assertNoHorizontalOverflow("DocumentEditor + AI panel desktop 1440");
  await axeCheck("DocumentEditor + AI panel desktop 1440");

  // Toggle Project Knowledge (Phase A graceful degradation notice) & stream rewrite
  await page.getByRole("switch", { name: "参考项目知识库" }).click();
  await page.getByTestId("kdoc-ai-generate").click();
  await page.getByTestId("kdoc-ai-knowledge-degraded").waitFor();
  await page.getByTestId("kdoc-ai-apply-replace").waitFor();
  await page.getByTestId("kdoc-ai-apply-replace").click();

  // Verify single block ID preserved + surrounding IDs preserved
  const afterReplace = await page.evaluate(() => {
    const p = document.querySelector('.tiptap [data-block-id="p-intro"]');
    const code = document.querySelector('.tiptap [data-block-id="code-cfg"]');
    const note = document.querySelector('.tiptap [data-block-id="note-1"]');
    return {
      pText: p?.textContent ?? "",
      hasCode: Boolean(code),
      hasNote: Boolean(note),
    };
  });
  assert.match(afterReplace.pText, /AI 优化后正文/);
  assert.equal(afterReplace.hasCode, true);
  assert.equal(afterReplace.hasNote, true);

  await page.waitForFunction(
    () => !document.querySelector('[data-testid="kdoc-ai-panel"]'),
  );
  // Ctrl/Meta+Z single-step undo restores previous block text without re-clicking editor
  await page.waitForFunction(() =>
    Boolean(document.activeElement?.closest(".ProseMirror")),
  );
  await page.keyboard.press("Meta+z");
  const revertedAfterMeta = await introP.textContent();
  if (!revertedAfterMeta?.includes("等待 AI 润色")) {
    await page.keyboard.press("Control+z");
  }
  await until(async () => {
    const txt = await introP.textContent();
    return txt?.includes("等待 AI 润色");
  }, "single-step undo after AI replace");
  markPass(
    "PASS: Document Bubble AI rewrite + Phase A knowledge degradation + blockId stability + single-step undo",
  );

  // Test /ai Slash command + Escape focus restore + Insert Below
  await introP.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/ai");
  await page
    .getByTestId("slash-menu")
    .getByRole("option", { name: /AI/ })
    .waitFor();
  await page
    .getByTestId("slash-menu")
    .getByRole("option", { name: /AI/ })
    .click();
  await page.getByTestId("kdoc-ai-panel").waitFor();

  // Esc closes without modifying document and returns focus to editor
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    () => !document.querySelector('[data-testid="kdoc-ai-panel"]'),
  );
  await page.waitForFunction(
    () => Boolean(document.activeElement?.closest(".ProseMirror")),
    undefined,
    { timeout: 5000 },
  );

  // Open via Slash again -> fill instruction -> test real 503 unavailable + 429 rate-limit alerts -> generate -> Insert Below
  await page.keyboard.press("Enter");
  await page.keyboard.type("/ai");
  await page
    .getByTestId("slash-menu")
    .getByRole("option", { name: /AI/ })
    .click();
  await page.getByTestId("kdoc-ai-panel").waitFor();
  await page
    .getByTestId("kdoc-ai-instruction")
    .fill("补充一条上线前的安全核对注意事项。");

  aiState.forceStatus = 503;
  await page.getByTestId("kdoc-ai-generate").click();
  await page
    .getByTestId("kdoc-ai-error")
    .filter({ hasText: /503|不可用/ })
    .waitFor();

  await page.route("**/ai/authoring/stream", async (route) => {
    await page.unroute("**/ai/authoring/stream");
    await route.fulfill({
      status: 429,
      contentType: "application/problem+json",
      body: JSON.stringify({
        type: "urn:docfabric:problem:ai-rate-limited",
        title: "Too Many Requests",
        status: 429,
        code: "AI_RATE_LIMITED",
        traceId: "tr-browser-429",
      }),
    });
  });
  await page.getByTestId("kdoc-ai-retry").click();
  await page.getByTestId("kdoc-ai-error").filter({ hasText: /429/ }).waitFor();

  await page.getByTestId("kdoc-ai-retry").click();
  await page.getByTestId("kdoc-ai-apply-insert").waitFor();
  await page.getByTestId("kdoc-ai-apply-insert").click();
  await until(async () => {
    const allTexts = await page
      .locator(".tiptap [data-block-id]")
      .allTextContents();
    return allTexts.some((t) => t.includes("AI 优化后正文"));
  }, "Slash /ai replaces empty placeholder paragraph with generated content");

  // Bubble Selection + Insert Below on non-empty block adds a new block with unique blockId
  const blockCountBefore = await page
    .locator(".tiptap > [data-block-id]")
    .count();
  await introP.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.getByTestId("bubble-ai-btn").waitFor();
  await page.getByTestId("bubble-ai-btn").click();
  await page.getByTestId("kdoc-ai-panel").waitFor();
  await page.getByTestId("kdoc-ai-generate").click();
  await page.getByTestId("kdoc-ai-apply-insert").waitFor();
  await page.getByTestId("kdoc-ai-apply-insert").click();
  const blockCountAfter = await page
    .locator(".tiptap > [data-block-id]")
    .count();
  assert.ok(
    blockCountAfter > blockCountBefore,
    "Insert below on non-empty block adds a new block with unique blockId",
  );
  markPass(
    "PASS: Document /ai slash trigger, Esc focus restore, 503/429 alerts, and insert-below",
  );

  // Ensure zh-CN auto-save completes cleanly before creating/switching to en-US variant
  await page.getByTestId("save-status").filter({ hasText: "已保存" }).waitFor({
    timeout: 15000,
  });

  // ---- Scenario B: Document Variant AI Translation + 412 Conflict + If-Match ----
  await page.getByTestId("header-add-locale-btn").click();
  await page.getByText("从源语言变体 AI 结构化翻译初始化").click();
  await page.getByRole("button", { name: "开始 AI 翻译并创建草稿" }).click();
  // Real worker completes translation job, closes modal, & auto-opens en-US draft
  try {
    await page.waitForFunction(
      () =>
        !document.querySelector(
          '[role="dialog"], [role="alertdialog"], [data-slot="dialog-overlay"]',
        ) && window.location.hash.includes("en-US"),
      undefined,
      { timeout: 15000 },
    );
  } catch (err) {
    const diag = await page.evaluate(() => ({
      hash: window.location.hash,
      dialogs: Array.from(
        document.querySelectorAll('[role="dialog"], [role="alertdialog"]'),
      ).map((el) => el.textContent),
      overlays: document.querySelectorAll('[data-slot="dialog-overlay"]')
        .length,
      tabs: Array.from(
        document.querySelectorAll('[data-testid^="locale-tab-"]'),
      ).map((el) => el.textContent),
    }));
    const jobsRes = await (await api(`/projects/${projectId}/ai/jobs`)).json();
    console.error(
      "DIAG Scenario B:",
      JSON.stringify({ diag, jobs: jobsRes.items.slice(0, 3) }, null, 2),
    );
    throw err;
  }
  await page.getByTestId("locale-tab-en-US").waitFor({ timeout: 15000 });
  const enRevCount = await (
    await api(`/documents/${documentId}/revisions?locale=en-US`)
  ).json();
  assert.equal(
    enRevCount.items.length,
    0,
    "Variant translation draft creation must NOT create any Revision",
  );
  markPass(
    "PASS: AddLocaleVariantModal AI structured translation created en-US WorkingCopy without Revision",
  );

  // Trigger existing-variant VariantTranslationModal & simulate 412 concurrency conflict
  await page.getByTestId("ai-translate-variant-btn").waitFor();
  await page.getByTestId("ai-translate-variant-btn").click();
  await page.getByRole("dialog").waitFor();
  await page.getByTestId("variant-translate-start-btn").click();
  await page.getByTestId("translation-apply-confirm-btn").waitFor({
    timeout: 25000,
  });

  await assertNoHorizontalOverflow("VariantTranslationModal desktop 1440");
  await axeCheck("VariantTranslationModal desktop 1440");

  // Check mobile 390x844 layout on VariantTranslationModal
  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoHorizontalOverflow("VariantTranslationModal mobile 390");
  await axeCheck("VariantTranslationModal mobile 390");
  await page.setViewportSize({ width: 1440, height: 900 });

  // External concurrent WorkingCopy save forces 412 DOCUMENT_CONFLICT
  const wcGet = await api(`/documents/${documentId}/draft?locale=en-US`);
  const wcEtag = wcGet.headers.get("etag");
  const wcVal = await wcGet.json();
  const extSave = await api(`/documents/${documentId}/draft?locale=en-US`, {
    method: "PUT",
    headers: { "If-Match": wcEtag },
    body: JSON.stringify({
      title: `${wcVal.title} (并发修改)`,
      audience: wcVal.audience,
      expectedApprovedRevision: wcVal.approvedRevision ?? null,
      body: wcVal.body,
    }),
  });
  assert.equal(extSave.status, 200);

  await page.getByTestId("translation-apply-confirm-btn").click();
  await page.getByTestId("translation-refresh-draft-btn").waitFor();
  // Staged diff/preview must remain intact!
  await page.getByTestId("translation-staged-preview").waitFor();
  await page.getByTestId("translation-refresh-draft-btn").click();
  await page
    .getByRole("status")
    .filter({ hasText: /已拉取服务器最新草稿/ })
    .waitFor();
  await page.getByTestId("translation-apply-confirm-btn").click();
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
  markPass(
    "PASS: VariantTranslationModal 412 conflict retention + refresh basis + ETag If-Match apply + 1440/390 axe",
  );

  // ---- Scenario C: FAQ Editor Inline AI Authoring + 390px Responsive ----
  await page.goto(`${consoleOrigin}/#/project/airplm/faq?faqId=${faqId}`);
  await page.getByRole("textbox", { name: "FAQ 答案" }).waitFor();
  const faqP = page.locator('.tiptap [data-block-id="faq-p1"]');
  await faqP.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.getByTestId("bubble-ai-btn").waitFor();
  await page.getByTestId("bubble-ai-btn").click();
  await page.getByTestId("kdoc-ai-panel").waitFor();
  await page.getByTestId("kdoc-ai-generate").click();
  await page.getByTestId("kdoc-ai-apply-replace").waitFor();
  await page.getByTestId("kdoc-ai-apply-replace").click();
  await until(async () => {
    const t = await faqP.textContent();
    return t?.includes("AI 优化后正文");
  }, "FAQ inline AI replace");

  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoHorizontalOverflow("FaqEditorView mobile 390");
  await axeCheck("FaqEditorView mobile 390");
  await page.setViewportSize({ width: 1440, height: 900 });
  markPass("PASS: FaqEditorView inline AI authoring + 390px responsive & axe");

  // ---- Scenario D: Role / Toggle / Archive Gating ----
  // 1) Archived space/doc hides AI
  await page.goto(
    `${consoleOrigin}/#/project/airplm/spaces/${archivedSpaceId}/documents/${archivedDocId}`,
  );
  await page.getByText("已归档 · 文档、空间或项目已冻结，只读查看").waitFor();
  assert.equal(await page.getByTestId("bubble-ai-btn").count(), 0);
  assert.equal(await page.getByTestId("ai-translate-variant-btn").count(), 0);

  // 2) Toggle authoringEnabled=false hides AI in Document & FAQ
  const projOff = await api(`/projects/${projectId}/ai/settings`, {
    method: "PUT",
    headers: { "If-Match": projAiEtag },
    body: JSON.stringify({
      authoringEnabled: false,
      knowledgeAssistantEnabled: true,
    }),
  });
  assert.equal(projOff.status, 200);
  projAiEtag = projOff.headers.get("etag");
  await page.goto(
    `${consoleOrigin}/#/project/airplm/spaces/${spaceId}/documents/${documentId}`,
  );
  await page.getByRole("textbox", { name: "文档正文" }).waitFor();
  assert.equal(await page.getByTestId("ai-translate-variant-btn").count(), 0);
  await page
    .locator('.tiptap [data-block-id="p-intro"]')
    .click({ clickCount: 3 });
  assert.equal(await page.getByTestId("bubble-ai-btn").count(), 0);

  // Restore authoringEnabled=true, verify Viewer role sees zero AI triggers
  const projOn = await api(`/projects/${projectId}/ai/settings`, {
    method: "PUT",
    headers: { "If-Match": projAiEtag },
    body: JSON.stringify({
      authoringEnabled: true,
      knowledgeAssistantEnabled: true,
    }),
  });
  assert.equal(projOn.status, 200);

  const viewerCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const viewerPage = await viewerCtx.newPage();
  await viewerPage.route(/fonts\.(gstatic|googleapis)\.com/, (r) => r.abort());
  viewerPage.on("pageerror", (e) => pageErrors.push(e.message));
  await loginAs(viewerPage, viewerEmail);
  await viewerPage.goto(
    `${consoleOrigin}/#/project/airplm/spaces/${spaceId}/documents/${documentId}`,
  );
  await viewerPage.getByText("只读 · 当前没有编辑权限").waitFor();
  assert.equal(await viewerPage.getByTestId("bubble-ai-btn").count(), 0);
  assert.equal(
    await viewerPage.getByTestId("ai-translate-variant-btn").count(),
    0,
  );
  await viewerPage.goto(`${consoleOrigin}/#/project/airplm/faq?faqId=${faqId}`);
  await viewerPage.getByRole("textbox", { name: "FAQ 答案" }).waitFor();
  assert.equal(await viewerPage.getByTestId("bubble-ai-btn").count(), 0);
  await viewerCtx.close();

  assert.deepEqual(
    pageErrors,
    [],
    `unexpected pageerrors: ${pageErrors.join("; ")}`,
  );
  markPass(
    "PASS: Archived / authoringEnabled=false / Viewer role gating + 0 pageerrors",
  );

  fs.writeFileSync(
    path.join(evidenceDir, "report.json"),
    JSON.stringify({ passed: passLines, pageErrors }, null, 2),
  );
  console.log(
    `\nALL P9-T005 BROWSER ACCEPTANCE CHECKS PASSED (${passLines.length} checks).`,
  );
} finally {
  await browser?.close().catch(() => {});
  frontend?.close();
  mockOpenAI?.close();
  for (const p of processes) {
    p.kill("SIGTERM");
  }
  if (dockerOk("ps", "-a", "-q", "-f", `name=${container}`)) {
    spawnSync("docker", ["rm", "-f", container], { stdio: "ignore" });
  }
  if (dockerOk("ps", "-a", "-q", "-f", `name=${storageContainer}`)) {
    spawnSync("docker", ["rm", "-f", storageContainer], { stdio: "ignore" });
  }
  fs.rmSync(temp, { recursive: true, force: true });
}
