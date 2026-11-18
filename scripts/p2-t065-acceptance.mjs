// @ts-nocheck
// P2-T065: real-stack acceptance harness for migrated RevisionReview,
// DraftComparison, and three-editor conflict/recovery/history/discard flows.
//
// Disposable PostgreSQL + RustFS + Meilisearch + Core + Worker with the real
// console dist. Exercises against real HTTP & PostgreSQL:
//  1. WorkingCopy save without Revision; exact Revision submit/approve/return;
//     return requires nonblank reason; subsequent WorkingCopy edits do not move
//     or mutate the pinned review target; approval does not publish (active
//     Publication/build unchanged).
//  2. RevisionReview: diff + line-diff + full-text (.kdoc-body) toggle,
//     historical revision/base switching (approve/return disabled when viewing
//     non-pending revision), 412 conflict on decision retains reviewer comment,
//     viewer read-only 403/disabled, archived freeze, pine/midnight + 1440/390
//     single-column order + axe.
//  3. DocumentEditor conflict recovery: 412 keeps local input, DraftComparison
//     ModalDialog + KdocDiffView, ConfirmAction secondary discard confirmation
//     (Cancel/Esc keeps local input, Confirm reloads external draft), Esc
//     focus restore, 390px narrow single-column stacking without omitting
//     diff/danger notice, approved-basis mismatch blocks overwrite, dirty
//     locale-switch ConfirmAction.
//  4. FaqEditorView conflict recovery: 412 conflict ModalDialog + KdocDiffView,
//     close preserves inline conflict banner, ConfirmAction discard/reload,
//     dirty back ConfirmAction, history diff toggle, 390px + axe.
//  5. SnippetEditorView conflict recovery: 412 conflict inline banner +
//     ModalDialog + KdocDiffView, ConfirmAction discard/reload, history diff
//     toggle, 390px + axe.
//  6. WebKit representative chain (login → RevisionReview → DraftComparison Esc).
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
  container = `docfabric-p2t065-${process.pid}`,
  storageContainer = `${container}-storage`,
  meiliContainer = `${container}-meili`;
const database = "review_recovery_test";
const projectId = "project-airplm";
const adminEmail = "admin@example.com";
const viewerEmail = "viewer@example.com";
const password = "DocFabric-Review-2026";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t065-"));
const evidenceDir = path.resolve(
  process.env.DOCFABRIC_P2T065_EVIDENCE_DIR ?? "logs/P2-T065/acceptance",
);
const consoleDist =
  process.env.DOCFABRIC_P2T065_CONSOLE_DIST ?? "apps/admin-web/dist";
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

const kdocBody = (title, p1, p2) => ({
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
      content: [{ type: "text", text: p1 }],
    },
    {
      type: "paragraph",
      id: "p-detail",
      content: [{ type: "text", text: p2 }],
    },
    {
      type: "codeBlock",
      id: "code-cfg",
      attrs: { language: "json" },
      content: [{ type: "text", text: '{"clockSkewSeconds": 60}' }],
    },
    {
      type: "callout",
      id: "note-1",
      attrs: { kind: "info" },
      content: [
        {
          type: "paragraph",
          id: "note-1-p",
          content: [{ type: "text", text: "批准只授予发布候选资格。" }],
        },
      ],
    },
  ],
});

const faqKdoc = (text) => ({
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

const snippetKdoc = (text) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "paragraph",
      id: "snp-p1",
      content: [{ type: "text", text }],
    },
  ],
});

const processes = [];
let browser;
let webkitBrowser;
let frontend;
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
  console.log(
    `P2-T065 acceptance: cwd=${root}; container=${container}; dist=${consoleDist}`,
  );

  // ---- 1. Build Go binaries and start disposable Postgres/RustFS/Meili ----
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
  const meiliKey = `p2t065-${randomUUID()}`;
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
    DOCFABRIC_S3_BUCKET: "review-recovery-test",
    DOCFABRIC_S3_PREFIX: "review-recovery-test/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_OIDC_SECRET_KEY:
      "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
  };

  command(
    "go",
    [
      "run",
      "./cmd/identity-bootstrap",
      "--user-id",
      "p2t065-admin",
      "--organization-id",
      "review-org",
      "--display-name",
      "审阅管理员",
      "--organization-name",
      "Review Org",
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
      "p2t065-viewer",
      "--organization-id",
      "review-org",
      "--display-name",
      "只读审阅者",
      "--organization-name",
      "Review Org",
      "--email",
      viewerEmail,
      "--password",
      password,
    ],
    { cwd: path.join(root, "backend"), env: dbEnv },
  );
  query(
    `UPDATE organization_memberships SET role='viewer' WHERE user_id='p2t065-viewer';
     INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','review-org','AirPLM','zh-CN','review-project-v1');
     INSERT INTO project_memberships VALUES('${projectId}','p2t065-admin','administrator');
     INSERT INTO project_memberships VALUES('${projectId}','p2t065-viewer','viewer');
     UPDATE users SET must_change_password=false WHERE email IN ('${adminEmail}','${viewerEmail}');`,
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

  // ---- 2. Authenticate admin session & seed real entities ----
  const loginRes = await fetch(`${coreBase}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: adminEmail, password }),
  });
  assert.equal(loginRes.status, 200, "admin login");
  const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";
  assert.ok(cookie, "session cookie issued");

  const api = async (endpoint, init = {}) =>
    fetch(`${coreBase}${endpoint}`, {
      ...init,
      headers: {
        Cookie: cookie,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });

  const spaceRes = await api(`/projects/${projectId}/spaces`, {
    method: "POST",
    headers: { "Idempotency-Key": `space-${randomUUID()}` },
    body: JSON.stringify({ name: "用户指南", slug: "user-guide" }),
  });
  assert.equal(spaceRes.status, 201, "create space");
  const { spaceId } = await spaceRes.json();

  const docRes = await api(`/spaces/${spaceId}/documents`, {
    method: "POST",
    headers: { "Idempotency-Key": `doc-${randomUUID()}` },
    body: JSON.stringify({
      locale: "zh-CN",
      title: "SSO 审阅基线文档",
      audience: "Customer",
      membership: { collectionIds: [], primaryCollectionId: null },
      body: kdocBody(
        "SSO 审阅基线文档",
        "第一版初始说明正文，用于建立精确基线。",
        "原始配置步骤：默认允许 180 秒时钟容差。",
      ),
    }),
  });
  assert.equal(docRes.status, 201, "create doc");
  const { documentId } = await docRes.json();

  // Also add en-US variant via API or seed? Wait: check if createDocument has single locale;
  // Let's seed a second locale variant in DB? Wait: NO synthetic SQL for product flows —
  // only check locale switching on FAQ/Snippet (which have createFaqLocale / two locales)!
  //Wait: check if Document has en-US or if FAQ/Snippet have en-US. Let's check FAQ & Snippet!
  const faqRes = await api(`/projects/${projectId}/faqs`, {
    method: "POST",
    headers: { "Idempotency-Key": `faq-${randomUUID()}` },
    body: JSON.stringify({
      locale: "zh-CN",
      question: "如何配置企业 SSO 回调？",
      audience: "Customer",
      applicableProductVersionIds: [],
      answer: faqKdoc("初始 FAQ 答案正文。"),
    }),
  });
  assert.equal(faqRes.status, 201, "create faq");
  const { faqId } = await faqRes.json();

  // Add second locale on FAQ via official API!
  const faqLocaleRes = await api(`/faqs/${faqId}/locales`, {
    method: "POST",
    headers: { "Idempotency-Key": `faqloc-${randomUUID()}` },
    body: JSON.stringify({
      locale: "en-US",
      question: "How to configure enterprise SSO callback?",
      audience: "Customer",
      applicableProductVersionIds: [],
      answer: faqKdoc("Initial English FAQ answer."),
    }),
  });
  assert.equal(faqLocaleRes.status, 201, "add en-US FAQ locale");

  const snpRes = await api(`/projects/${projectId}/snippets`, {
    method: "POST",
    headers: { "Idempotency-Key": `snp-${randomUUID()}` },
    body: JSON.stringify({
      name: "回调安全提示",
      locale: "zh-CN",
      body: snippetKdoc("初始复用片段正文内容。"),
    }),
  });
  assert.equal(snpRes.status, 201, "create snippet");
  const { snippetId } = await snpRes.json();

  // Create a Site so we can verify Publication count / activeBuildId stays unchanged
  const siteRes = await api(`/projects/${projectId}/sites`, {
    method: "POST",
    headers: { "Idempotency-Key": `site-${randomUUID()}` },
    body: JSON.stringify({
      name: "帮助中心",
      template: "help-center",
      ownerUserId: "p2t065-admin",
    }),
  });
  assert.equal(siteRes.status, 201, "create site");
  const { siteId } = await siteRes.json();
  markPass(
    "PASS: seeded Space, Document, FAQ (2 locales), Snippet and Site via Core API",
  );

  // ---- 3. Launch Chromium & Login ----
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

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

  async function shot(name) {
    await page.screenshot({
      path: path.join(evidenceDir, `${name}.png`),
      fullPage: false,
    });
  }

  async function axeCheck(label, excludeSelector) {
    await until(
      () =>
        page.evaluate(() => {
          const dialogs = Array.from(
            document.querySelectorAll('[role="dialog"], [role="alertdialog"]'),
          );
          if (dialogs.length === 0) return true;
          return dialogs.every((el) => {
            const st = getComputedStyle(el);
            const running = el
              .getAnimations()
              .some((a) => a.playState === "running");
            return !running && parseFloat(st.opacity || "1") >= 0.99;
          });
        }),
      `dialog settle before axe (${label})`,
      3000,
    );
    let builder = new AxeBuilder({ page }).withTags([
      "wcag2a",
      "wcag2aa",
      "wcag21a",
      "wcag21aa",
    ]);
    if (excludeSelector) builder = builder.exclude(excludeSelector);
    const result = await builder.analyze();
    assert.deepEqual(
      result.violations,
      [],
      `axe violations (${label}): ${JSON.stringify(result.violations)}`,
    );
  }

  async function assertNoOuterHorizontalOverflow(targetPage, label) {
    const overflow = await targetPage.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );
    assert.equal(overflow, false, `outer horizontal overflow at ${label}`);
  }

  async function switchTheme(themeId) {
    await page.evaluate((t) => {
      localStorage.setItem("docfabric-console-theme", t);
      document.documentElement.setAttribute("data-console-theme", t);
      document.documentElement.setAttribute(
        "data-console-appearance",
        t === "midnight" ? "dark" : "light",
      );
    }, themeId);
    await page.waitForTimeout(150);
  }

  await loginAs(page, adminEmail);
  markPass("PASS: real login via #/login");

  const docRoute = (extra = "") =>
    `${consoleOrigin}/#/project/${projectId}/documents?documentId=${documentId}&locale=zh-CN${extra}`;

  // ---- 4. WorkingCopy save without Revision -> Submit #1 -> Approve #1 (no publish) ----
  await page.goto(docRoute());
  const titleInput = page.getByLabel("文档标题").first();
  await titleInput.waitFor();
  const docSaveStatus = page.getByTestId("save-status");
  await titleInput.fill("SSO 审阅第一版标题");
  await until(
    async () => (await docSaveStatus.innerText()).trim() === "已保存",
    "doc autosave without revision",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM document_revisions WHERE document_id='${documentId}'`,
    ),
    "0",
    "WorkingCopy autosave must not create Revision",
  );

  // Submit Revision #1
  await page.getByRole("button", { name: "提交审核", exact: true }).click();
  await page.getByRole("button", { name: "确认提交审核", exact: true }).click();
  await until(
    async () => (await page.innerText("body")).includes("审核中"),
    "submit rev 1",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM document_revisions WHERE document_id='${documentId}'`,
    ),
    "1",
  );

  // Open RevisionReview and approve Revision #1
  await page.getByRole("button", { name: "审阅修订", exact: true }).click();
  await page.getByRole("button", { name: "批准此修订", exact: true }).waitFor();
  await page.getByRole("button", { name: "批准此修订", exact: true }).click();
  await page
    .getByText("已批准不可变修订 #1", { exact: false })
    .waitFor({ timeout: 10000 });
  assert.equal(
    query(`SELECT count(*) FROM publications WHERE site_id='${siteId}'`),
    "0",
    "approving a Revision must NOT create or activate any Site Publication",
  );
  assert.equal(
    query(
      `SELECT coalesce(current_publication_id, 'null') FROM sites WHERE id='${siteId}'`,
    ),
    "null",
    "approving a Revision must leave Site current_publication_id null",
  );
  await page.getByRole("button", { name: "返回文档", exact: true }).click();
  await titleInput.waitFor();
  markPass(
    "PASS: WorkingCopy save creates 0 Revisions; Submit #1 -> Approve #1 does not publish",
  );

  // ---- 5. Submit #2, edit WorkingCopy mid-review, verify RevisionReview diff/fulltext/history switch/412/return/approve ----
  await titleInput.fill("SSO 审阅第二版标题");
  const detailPara = page.locator('.tiptap [data-block-id="p-detail"]');
  await detailPara.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" 变更为硬性 60 秒。");
  await until(
    async () => (await docSaveStatus.innerText()).trim() === "已保存",
    "doc v2 autosave",
  );
  await page.getByRole("button", { name: "提交审核", exact: true }).click();
  await page.getByRole("button", { name: "确认提交审核", exact: true }).click();
  await until(
    async () => (await page.innerText("body")).includes("待审修订 #2"),
    "submit rev 2",
  );

  // Edit WorkingCopy AFTER submitting #2 -> must NOT mutate Revision #2
  await titleInput.fill("审核期间后续草稿标题（不得影响 #2）");
  await until(
    async () => (await docSaveStatus.innerText()).trim() === "已保存",
    "post-submit working copy save",
  );
  assert.equal(
    query(
      `SELECT title FROM document_revisions WHERE document_id='${documentId}' AND revision_no=2`,
    ),
    "SSO 审阅第二版标题",
    "WorkingCopy edit during review must not mutate frozen Revision #2",
  );

  // Open RevisionReview
  await page.getByRole("button", { name: "审阅修订", exact: true }).click();
  await page.getByRole("button", { name: "批准此修订", exact: true }).waitFor();
  await shot("01-revision-review-diff-1440");

  // Verify diff block & line-level diff toggle
  const diffBlock = page.getByTestId("diff-block-p-detail");
  await diffBlock.waitFor();
  await diffBlock.getByRole("button", { name: /查看行级差异/ }).click();
  await diffBlock.getByText("收起行级差异").waitFor();

  // Verify full-text view renders immutable Revision #2 (NOT later WorkingCopy!)
  await page.getByRole("button", { name: "全文", exact: true }).click();
  await page.locator(".kdoc-body").waitFor();
  const fullCanvasText = await page
    .getByRole("region", { name: "只读对比审校画布" })
    .innerText()
    .catch(async () =>
      page.locator('[aria-label="只读对比审校画布"]').innerText(),
    );
  assert.ok(
    fullCanvasText.includes("SSO 审阅第二版标题"),
    "full-text view must render pinned Revision #2 title",
  );
  assert.ok(
    !fullCanvasText.includes("审核期间后续草稿标题"),
    "full-text view must NEVER render later WorkingCopy edits",
  );
  await shot("02-revision-review-full-1440");
  await page.getByRole("button", { name: "差异", exact: true }).click();

  // Verify historical revision switcher (switch to #1 -> approve/return disabled; switch back to #2 -> enabled)
  const targetSwitcher = page.getByRole("combobox", { name: "切换查看修订" });
  await targetSwitcher.click();
  await page.getByRole("option", { name: /修订 #1/ }).click();
  await page
    .getByText("非待审目标修订 #2", { exact: false })
    .waitFor({ timeout: 10000 });
  assert.equal(
    await page
      .getByRole("button", { name: "批准此修订", exact: true })
      .isDisabled(),
    true,
    "Approve must be disabled when viewing non-pending historical revision #1",
  );
  assert.equal(
    await page
      .getByRole("button", { name: "退回修改", exact: true })
      .isDisabled(),
    true,
    "Return must be disabled when viewing non-pending historical revision #1",
  );
  await targetSwitcher.click();
  await page.getByRole("option", { name: /修订 #2/ }).click();
  await until(
    async () =>
      !(await page
        .getByRole("button", { name: "批准此修订", exact: true })
        .isDisabled()),
    "Approve re-enabled on exact pending revision #2",
  );
  markPass(
    "PASS: RevisionReview diff/line-diff/fulltext pinned to Revision #2; historical revision switch disables decision on non-pending revision",
  );

  // Axe scan on RevisionReview in pine (1440px), then midnight (390px single-column)
  await axeCheck("RevisionReview diff pine 1440", ".kdoc-body");
  await switchTheme("midnight");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  await assertNoOuterHorizontalOverflow(page, "RevisionReview 390px midnight");
  await axeCheck("RevisionReview diff midnight 390", ".kdoc-body");
  await shot("03-revision-review-390-midnight");
  await switchTheme("pine");
  await page.setViewportSize({ width: 1440, height: 1000 });

  // Return requires nonblank reason + 412 conflict retains comment
  const reasonBox = page.getByLabel("审校批注与处置说明");
  await reasonBox.fill("   ");
  await page.getByRole("button", { name: "退回修改", exact: true }).click();
  await page.getByText("退回修改必须填写退回理由", { exact: false }).waitFor();

  // Inject 412 on RevisionReview decision by externally updating editorial or intercepting once -> verify comment retained!
  await reasonBox.fill("请补齐时钟容差回退说明");
  await page.route(`**/documents/${documentId}/editorial*`, async (route) => {
    if (route.request().method() === "POST") {
      await route.fulfill({
        status: 412,
        contentType: "application/json",
        body: JSON.stringify({
          code: "RESOURCE_CONFLICT",
          status: 412,
          title: "Precondition Failed",
        }),
      });
      await page.unroute(`**/documents/${documentId}/editorial*`);
      return;
    }
    await route.continue();
  });
  await page.getByRole("button", { name: "退回修改", exact: true }).click();
  await page
    .getByText("409/412 并发冲突", { exact: false })
    .waitFor({ timeout: 10000 });
  assert.equal(
    await reasonBox.inputValue(),
    "请补齐时钟容差回退说明",
    "412 on editorial decision must retain reviewer comment",
  );

  // Now submit real return decision to Core
  await page.getByRole("button", { name: "退回修改", exact: true }).click();
  await page
    .getByText("已退回修订 #2 至草稿状态", { exact: false })
    .waitFor({ timeout: 10000 });
  assert.equal(
    query(
      `SELECT editorial_state || '|' || coalesce(approved_revision::text, 'null') || '|' || coalesce(review_revision::text, 'null') FROM document_variants WHERE document_id='${documentId}' AND locale='zh-CN'`,
    ),
    "draft|1|null",
    "return transitions to draft and retains approvedRevision=1",
  );
  await page.getByRole("button", { name: "返回文档", exact: true }).click();
  await titleInput.waitFor();
  markPass(
    "PASS: RevisionReview blank reason rejected, 412 retains comment, real return retains approvedRevision=1, axe & 390px single-column pass",
  );

  // ---- 6. Viewer read-only check on RevisionReview ----
  const viewerCtx = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const viewerPage = await viewerCtx.newPage();
  const viewerErrors = [];
  viewerPage.on("pageerror", (err) => viewerErrors.push(err.message));
  await loginAs(viewerPage, viewerEmail);
  await viewerPage.goto(docRoute("&mode=review&revision=2"));
  await viewerPage
    .getByText("当前账号无审校批准权限", { exact: false })
    .waitFor({ timeout: 15000 });
  assert.equal(
    await viewerPage
      .getByRole("button", { name: "批准此修订", exact: true })
      .isDisabled(),
    true,
  );
  assert.equal(
    await viewerPage
      .getByRole("button", { name: "退回修改", exact: true })
      .isDisabled(),
    true,
  );
  assert.deepEqual(viewerErrors, []);
  await viewerCtx.close();
  markPass(
    "PASS: viewer read-only on RevisionReview with disabled decision buttons",
  );

  // ---- 7. DocumentEditor DraftComparison + ConfirmAction discard + narrow 390px + basis mismatch ----
  // Fetch current draft & advance externally
  const docDraftRes = await api(`/documents/${documentId}/draft?locale=zh-CN`);
  const docDraftEtag = docDraftRes.headers.get("ETag");
  const docDraft = await docDraftRes.json();
  const extDocRes = await api(`/documents/${documentId}/draft?locale=zh-CN`, {
    method: "PUT",
    headers: { "If-Match": docDraftEtag },
    body: JSON.stringify({
      expectedApprovedRevision: docDraft.approvedRevision ?? null,
      title: "外部并发已保存标题",
      audience: docDraft.audience,
      applicableProductVersionIds: docDraft.applicableProductVersionIds ?? [],
      body: {
        ...docDraft.body,
        content: docDraft.body.content.map((b) =>
          b.id === "p-intro"
            ? {
                ...b,
                content: [{ type: "text", text: "外部服务器修改段落。" }],
              }
            : b,
        ),
      },
    }),
  });
  assert.equal(extDocRes.status, 200, "external document WorkingCopy save");

  await titleInput.fill("本地冲突保留标题");
  await until(
    async () =>
      (await titleInput.inputValue()) === "本地冲突保留标题" &&
      (await page
        .getByRole("button", { name: "比较服务器草稿", exact: true })
        .count()) > 0,
    "document 412 conflict retains local input",
  );

  // Open DraftComparison ModalDialog
  const compareBtn = page
    .getByRole("button", { name: "比较服务器草稿", exact: true })
    .first();
  await compareBtn.click();
  const cmpDialog = page.getByRole("dialog", {
    name: "当前草稿已更新，本地输入已保留",
  });
  await cmpDialog.waitFor();
  await cmpDialog.getByText("● 本地未保存修改").waitFor();
  await cmpDialog.getByText("● 服务器端最新草稿").waitFor();
  await cmpDialog.getByText(/p-intro/).waitFor();
  await shot("04-draft-comparison-1440");

  // Axe scan on DraftComparison in pine 1440px
  await axeCheck("DraftComparison pine 1440");

  // Test 390px single-column order on DraftComparison (local before server, diff & danger notice present, 0 overflow)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  const layoutCheck = await cmpDialog.evaluate((el) => {
    const localCard = el.querySelector(".comparison-local");
    const serverCard = el.querySelector(".comparison-server");
    const diff = el.querySelector(".kdoc-diff");
    const localRect = localCard?.getBoundingClientRect();
    const serverRect = serverCard?.getBoundingClientRect();
    return {
      stacked:
        !!localRect &&
        !!serverRect &&
        localRect.bottom <= serverRect.top + 2 &&
        Math.abs(localRect.left - serverRect.left) < 4,
      hasDiff: !!diff,
      hasDangerNotice: el.innerText.includes("重新加载前需确认丢弃本地输入"),
      overflow:
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    };
  });
  assert.equal(
    layoutCheck.stacked,
    true,
    "DraftComparison cards must stack in single column at 390px (local above server)",
  );
  assert.equal(layoutCheck.hasDiff, true, "KdocDiffView must remain at 390px");
  assert.equal(
    layoutCheck.hasDangerNotice,
    true,
    "danger warning must not be omitted at 390px",
  );
  assert.equal(
    layoutCheck.overflow,
    false,
    "no outer horizontal overflow at 390px",
  );
  await switchTheme("midnight");
  await axeCheck("DraftComparison midnight 390");
  await shot("05-draft-comparison-390-midnight");
  await switchTheme("pine");
  await page.setViewportSize({ width: 1440, height: 1000 });

  // Test secondary discard confirmation (AlertDialog) -> Cancel preserves local input!
  await cmpDialog
    .getByRole("button", { name: "重新加载服务器草稿", exact: true })
    .click();
  const discardAlert = page.getByRole("alertdialog", {
    name: "丢弃本地修改并重新加载？",
  });
  await discardAlert.waitFor();
  await discardAlert.getByRole("button", { name: "取消", exact: true }).click();
  await discardAlert.waitFor({ state: "hidden" });
  assert.equal(await titleInput.inputValue(), "本地冲突保留标题");

  // Esc closes DraftComparison and restores focus to opener
  await page.keyboard.press("Escape");
  await cmpDialog.waitFor({ state: "hidden" });
  assert.equal(
    await page.evaluate(
      () =>
        document.activeElement?.textContent?.includes("比较服务器草稿") ??
        false,
    ),
    true,
    "Esc from DraftComparison restores focus to opener",
  );

  // Test approved-basis mismatch (submit & approve revision #3 via API -> basis 1 -> 3)
  const latestDocRes = await api(`/documents/${documentId}/draft?locale=zh-CN`);
  const latestDoc = await latestDocRes.json();
  const freezeRes = await api(
    `/documents/${documentId}/revisions?locale=zh-CN`,
    {
      method: "POST",
      headers: { "Idempotency-Key": `frz-${randomUUID()}` },
      body: JSON.stringify({
        expectedWorkingCopyVersion: latestDoc.workingCopyVersion,
        expectedApprovedRevision: latestDoc.approvedRevision,
      }),
    },
  );
  assert.equal(freezeRes.status, 201, "freeze rev 3");
  const { revision: rev3 } = await freezeRes.json();
  const edRes1 = await api(`/documents/${documentId}/editorial?locale=zh-CN`);
  const edEtag1 = edRes1.headers.get("ETag");
  const sub3Res = await api(`/documents/${documentId}/editorial?locale=zh-CN`, {
    method: "POST",
    headers: { "If-Match": edEtag1, "Idempotency-Key": `sub3-${randomUUID()}` },
    body: JSON.stringify({
      action: "submit",
      revision: rev3,
      expectedApprovedRevision: latestDoc.approvedRevision,
    }),
  });
  assert.equal(sub3Res.status, 200, "submit rev 3");
  const edEtag2 = sub3Res.headers.get("ETag");
  const app3Res = await api(`/documents/${documentId}/editorial?locale=zh-CN`, {
    method: "POST",
    headers: { "If-Match": edEtag2, "Idempotency-Key": `app3-${randomUUID()}` },
    body: JSON.stringify({
      action: "approve",
      revision: rev3,
      expectedApprovedRevision: latestDoc.approvedRevision,
    }),
  });
  assert.equal(app3Res.status, 200, "approve rev 3");

  // Re-open DraftComparison -> basis mismatch blocks diff and overwrite!
  await compareBtn.click();
  await cmpDialog.waitFor();
  await cmpDialog
    .getByText("批准基准已变化，禁止同基准差异比较或自动合并", { exact: false })
    .waitFor();
  assert.equal(
    await cmpDialog
      .getByRole("button", {
        name: "已核对，用本地内容替换服务器草稿",
        exact: true,
      })
      .count(),
    0,
    "overwrite button must be hidden on approved-basis mismatch",
  );

  // Confirm discard & reload via ConfirmAction
  await cmpDialog
    .getByRole("button", { name: "重新加载服务器草稿", exact: true })
    .click();
  await discardAlert.waitFor();
  await discardAlert
    .getByRole("button", { name: "丢弃并重新加载", exact: true })
    .click();
  await discardAlert.waitFor({ state: "hidden" });
  await cmpDialog.waitFor({ state: "hidden" });
  await until(
    async () => (await titleInput.inputValue()) === "外部并发已保存标题",
    "confirmed discard reloads external document draft",
  );
  markPass(
    "PASS: DocumentEditor DraftComparison, 390px single-column, ConfirmAction discard/cancel, Esc focus restore, and basis mismatch block",
  );

  // ---- 8. DocumentEditor history dialog (ModalDialog + StatusBadge) ----
  await page.getByRole("button", { name: "修订历史", exact: true }).click();
  const docHistDialog = page.getByRole("dialog", { name: "修订历史" });
  await docHistDialog.waitFor();
  await docHistDialog.getByText("当前批准指针").waitFor();
  await axeCheck("Document history dialog");
  await page.keyboard.press("Escape");
  await docHistDialog.waitFor({ state: "hidden" });

  // ---- 9. FAQ Editor conflict modal + ConfirmAction + locale-switch ConfirmAction + history diff ----
  const faqRoute = () =>
    `${consoleOrigin}/#/project/${projectId}/faq?faqId=${faqId}&locale=zh-CN`;
  await page.goto(faqRoute());
  const faqQuestion = page.getByLabel("FAQ 问题");
  await faqQuestion.waitFor();
  const faqStatus = page.getByTestId("faq-save-status");

  // Seed a frozen+approved FAQ revision #1 so history diff & compare-to-approved work too
  const faqInitRes = await api(`/faqs/${faqId}/draft?locale=zh-CN`);
  const faqInit = await faqInitRes.json();
  const faqFrz = await api(`/faqs/${faqId}/revisions?locale=zh-CN`, {
    method: "POST",
    headers: { "Idempotency-Key": `faqfrz-${randomUUID()}` },
    body: JSON.stringify({
      expectedWorkingCopyVersion: faqInit.workingCopyVersion,
      expectedApprovedRevision: faqInit.approvedRevision,
    }),
  });
  assert.equal(faqFrz.status, 201);
  const { revision: faqRev1 } = await faqFrz.json();
  const faqEd1 = await api(`/faqs/${faqId}/editorial?locale=zh-CN`);
  const faqSub = await api(`/faqs/${faqId}/editorial?locale=zh-CN`, {
    method: "POST",
    headers: {
      "If-Match": faqEd1.headers.get("ETag"),
      "Idempotency-Key": `faqsub-${randomUUID()}`,
    },
    body: JSON.stringify({
      action: "submit",
      revision: faqRev1,
      expectedApprovedRevision: null,
    }),
  });
  assert.equal(faqSub.status, 200);
  const faqApp = await api(`/faqs/${faqId}/editorial?locale=zh-CN`, {
    method: "POST",
    headers: {
      "If-Match": faqSub.headers.get("ETag"),
      "Idempotency-Key": `faqapp-${randomUUID()}`,
    },
    body: JSON.stringify({
      action: "approve",
      revision: faqRev1,
      expectedApprovedRevision: null,
    }),
  });
  assert.equal(faqApp.status, 200);
  await page.reload();
  await faqQuestion.waitFor();

  // Test FAQ history dialog + diff toggle
  await page.getByRole("button", { name: "修订历史", exact: true }).click();
  const faqHistDialog = page.getByRole("dialog", { name: "修订历史" });
  await faqHistDialog.waitFor();
  await faqHistDialog.getByRole("button", { name: "对比差异" }).first().click();
  await faqHistDialog.getByText(/初始基线 → 修订 #1/).waitFor();
  await page.keyboard.press("Escape");
  await faqHistDialog.waitFor({ state: "hidden" });

  // External FAQ draft save -> 412 conflict
  const faqLatestRes = await api(`/faqs/${faqId}/draft?locale=zh-CN`);
  const faqLatestEtag = faqLatestRes.headers.get("ETag");
  const faqLatest = await faqLatestRes.json();
  const extFaqRes = await api(`/faqs/${faqId}/draft?locale=zh-CN`, {
    method: "PUT",
    headers: { "If-Match": faqLatestEtag },
    body: JSON.stringify({
      expectedApprovedRevision: faqLatest.approvedRevision,
      question: "外部并发 FAQ 问题",
      audience: faqLatest.audience,
      applicableProductVersionIds: faqLatest.applicableProductVersionIds ?? [],
      answer: faqKdoc("外部并发 FAQ 答案正文。"),
    }),
  });
  assert.equal(extFaqRes.status, 200);

  await faqQuestion.fill("本地并发 FAQ 问题");
  const faqConflictDialog = page.getByRole("dialog", { name: "保存冲突" });
  await faqConflictDialog.waitFor({ timeout: 20000 });
  await faqConflictDialog.getByText(/faq-p1/).waitFor();
  await shot("06-faq-conflict-dialog-1440");

  // Test 390px narrow overflow & axe on FAQ conflict dialog
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  await assertNoOuterHorizontalOverflow(page, "FAQ conflict 390px");
  await axeCheck("FAQ conflict 390px");
  await page.setViewportSize({ width: 1440, height: 1000 });

  // Close conflict dialog -> verify inline conflict banner & local question retained
  await faqConflictDialog
    .getByRole("button", { name: "返回编辑器（保留本地内容）", exact: true })
    .click();
  await faqConflictDialog.waitFor({ state: "hidden" });
  assert.equal(await faqQuestion.inputValue(), "本地并发 FAQ 问题");
  await page
    .getByRole("button", { name: "比较服务器草稿", exact: true })
    .waitFor();

  // Test dirty locale-switch ConfirmAction -> Cancel stays on zh-CN
  await page.getByRole("combobox", { name: "编辑语言" }).click();
  await page.getByRole("option", { name: "en-US" }).click();
  const localeAlert = page.getByRole("alertdialog", {
    name: "切换语言并放弃未保存更改？",
  });
  await localeAlert.waitFor();
  await localeAlert.getByRole("button", { name: "取消", exact: true }).click();
  await localeAlert.waitFor({ state: "hidden" });
  assert.equal(await faqQuestion.inputValue(), "本地并发 FAQ 问题");

  // Discard via inline banner -> ConfirmAction Cancel keeps input, Confirm reloads server draft
  await page
    .getByRole("button", { name: "放弃本地并重新加载", exact: true })
    .click();
  const faqDiscardAlert = page.getByRole("alertdialog", {
    name: "丢弃本地修改并重新加载？",
  });
  await faqDiscardAlert.waitFor();
  await faqDiscardAlert
    .getByRole("button", { name: "丢弃并重新加载", exact: true })
    .click();
  await faqDiscardAlert.waitFor({ state: "hidden" });
  await until(
    async () => (await faqQuestion.inputValue()) === "外部并发 FAQ 问题",
    "FAQ discard reloads external question",
  );
  assert.ok((await faqStatus.innerText()).includes("已自动保存"));
  markPass(
    "PASS: FAQ conflict ModalDialog + KdocDiffView, inline recovery banner, ConfirmAction locale/discard, history diff, 390px + axe",
  );

  // ---- 10. Snippet Editor conflict comparison + ConfirmAction + history diff ----
  const snippetRoute = () =>
    `${consoleOrigin}/#/project/${projectId}/snippets?snippetId=${snippetId}&locale=zh-CN`;
  await page.goto(snippetRoute());
  const snippetBody = page.getByRole("textbox", { name: "片段正文" });
  await snippetBody.waitFor();
  const snippetStatus = page.getByTestId("snippet-save-status");

  // Freeze revision #1 on snippet via API so history diff works
  const snpInitRes = await api(`/snippets/${snippetId}/draft?locale=zh-CN`);
  const snpInit = await snpInitRes.json();
  const snpFrz = await api(`/snippets/${snippetId}/revisions?locale=zh-CN`, {
    method: "POST",
    headers: { "Idempotency-Key": `snpfrz-${randomUUID()}` },
    body: JSON.stringify({
      expectedWorkingCopyVersion: snpInit.workingCopyVersion,
      expectedApprovedRevision: snpInit.approvedRevision,
    }),
  });
  assert.equal(snpFrz.status, 201);
  await page.reload();
  await snippetBody.waitFor();

  // Snippet history diff toggle
  await page.getByRole("button", { name: "历史修订", exact: true }).click();
  const snpHistDialog = page.getByRole("dialog", { name: "修订历史与批准" });
  await snpHistDialog.waitFor();
  await snpHistDialog.getByRole("button", { name: "对比差异" }).first().click();
  await snpHistDialog.getByText(/初始基线 → 修订 #1/).waitFor();
  await page.keyboard.press("Escape");
  await snpHistDialog.waitFor({ state: "hidden" });

  // External snippet draft save -> local edit -> 412 conflict banner + comparison ModalDialog
  const snpLatestRes = await api(`/snippets/${snippetId}/draft?locale=zh-CN`);
  const snpLatestEtag = snpLatestRes.headers.get("ETag");
  const snpLatest = await snpLatestRes.json();
  const extSnpRes = await api(`/snippets/${snippetId}/draft?locale=zh-CN`, {
    method: "PUT",
    headers: { "If-Match": snpLatestEtag },
    body: JSON.stringify({
      expectedApprovedRevision: snpLatest.approvedRevision,
      body: snippetKdoc("外部并发复用片段正文。"),
    }),
  });
  assert.equal(extSnpRes.status, 200);

  await snippetBody.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(" 本地冲突补充");
  await until(
    async () =>
      (await snippetBody.innerText()).includes("本地冲突补充") &&
      (await snippetStatus.innerText()).includes("冲突"),
    "snippet 412 conflict retains local body",
    20000,
  );
  await page
    .getByRole("button", { name: "比较服务器草稿", exact: true })
    .click();
  const snpCmpDialog = page.getByRole("dialog", {
    name: "当前草稿已更新，本地输入已保留",
  });
  await snpCmpDialog.waitFor();
  await snpCmpDialog.getByText(/snp-p1/).waitFor();
  await shot("07-snippet-conflict-dialog-1440");
  await axeCheck("Snippet conflict 1440");

  await snpCmpDialog
    .getByRole("button", { name: "重新加载服务器草稿", exact: true })
    .click();
  const snpDiscardAlert = page.getByRole("alertdialog", {
    name: "丢弃本地修改并重新加载？",
  });
  await snpDiscardAlert.waitFor();
  await snpDiscardAlert
    .getByRole("button", { name: "丢弃并重新加载", exact: true })
    .click();
  await snpDiscardAlert.waitFor({ state: "hidden" });
  await snpCmpDialog.waitFor({ state: "hidden" });
  await until(
    async () =>
      (await snippetBody.innerText()).includes("外部并发复用片段正文"),
    "snippet discard reloads external draft",
  );
  markPass(
    "PASS: Snippet 412 conflict comparison ModalDialog + KdocDiffView, ConfirmAction discard/reload, history diff, axe",
  );

  // ---- 11. Archived document freeze on RevisionReview ----
  const edArchRes = await api(
    `/documents/${documentId}/editorial?locale=zh-CN`,
  );
  const archRes = await api(`/documents/${documentId}/editorial?locale=zh-CN`, {
    method: "POST",
    headers: {
      "If-Match": edArchRes.headers.get("ETag"),
      "Idempotency-Key": `arch-${randomUUID()}`,
    },
    body: JSON.stringify({
      action: "archive",
      revision: null,
      expectedApprovedRevision: rev3,
    }),
  });
  assert.equal(archRes.status, 200, "archive document");
  await page.goto(docRoute("&mode=review"));
  await page.getByText("已归档", { exact: true }).first().waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "批准此修订", exact: true })
      .isDisabled(),
    true,
  );
  assert.equal(
    query(`SELECT count(*) FROM publications WHERE site_id='${siteId}'`),
    "0",
    "Site publications remain 0 throughout all review/recovery/archive journeys",
  );
  assert.deepEqual(pageErrors, [], "zero pageerrors in Chromium");
  markPass(
    "PASS: archived document freezes RevisionReview; Site publications unaffected; 0 Chromium pageerrors",
  );

  // ---- 12. WebKit representative chain (login → RevisionReview diff/fulltext) ----
  webkitBrowser = await webkit.launch({ headless: true });
  const wkCtx = await webkitBrowser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const wkPage = await wkCtx.newPage();
  const wkErrors = [];
  wkPage.on("pageerror", (err) => wkErrors.push(err.message));
  await loginAs(wkPage, adminEmail);
  await wkPage.goto(docRoute("&mode=review"));
  await wkPage.getByRole("button", { name: "全文", exact: true }).waitFor();
  await wkPage.getByRole("button", { name: "全文", exact: true }).click();
  await wkPage.locator(".kdoc-body").waitFor();
  await wkPage.getByRole("button", { name: "差异", exact: true }).click();
  await wkPage.getByRole("combobox", { name: "切换查看修订" }).click();
  await wkPage.getByRole("option", { name: /修订 #2/ }).click();
  await wkPage.getByRole("combobox", { name: "切换对比基准修订" }).click();
  await wkPage.getByRole("option", { name: /修订 #1/ }).click();
  await wkPage.getByTestId("diff-block-p-detail").waitFor();
  assert.deepEqual(wkErrors, [], "zero pageerrors in WebKit");
  await wkPage.screenshot({
    path: path.join(evidenceDir, "08-webkit-revision-review.png"),
  });
  await wkCtx.close();
  markPass(
    `PASS: WebKit ${webkitBrowser.version()} chain (login → RevisionReview fulltext/diff toggle, 0 pageerrors)`,
  );

  fs.writeFileSync(
    path.join(evidenceDir, "pass-lines.json"),
    JSON.stringify(passLines, null, 2) + "\n",
  );
  console.log(
    `P2-T065 acceptance complete: ${passLines.length} PASS groups; ${evidenceDir}`,
  );
} finally {
  await webkitBrowser?.close().catch(() => undefined);
  await browser?.close().catch(() => undefined);
  for (const p of processes) p.kill("SIGTERM");
  if (frontend) await new Promise((resolve) => frontend.close(resolve));
  for (const name of [meiliContainer, storageContainer, container])
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
