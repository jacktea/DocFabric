// P2-T044: isolated PostgreSQL/RustFS/Core/Worker with the built console.
// Exact Revision review, explicit approval/return, snapshot generation,
// candidate build, explicit activation, failed build and retained-artifact
// rollback are all driven through the real HTTP contract and the browser.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";
import { startObjectStorage } from "../../../scripts/object-storage.mjs";

const pgName = `docfabric-p2-t044-${process.pid}`;
const storageName = `${pgName}-storage`;
const backend = path.resolve("backend");
const dist = path.resolve("apps/admin-web/dist");
const output = process.env.DOCFABRIC_VISUAL_SCREENSHOTS;
const projectId = "project-airplm";
const orgId = "editor-org";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2-t044-"));
let browser, server, consoleServer, worker;

function command(bin, args, options) {
  const result = spawnSync(bin, args, { ...options, encoding: "utf8" });
  assert.equal(result.status, 0, `${bin} failed: ${result.stderr}`);
  return result.stdout.trim();
}
function sql(input) {
  return command(
    "docker",
    [
      "exec",
      "-i",
      pgName,
      "psql",
      "-U",
      "postgres",
      "-d",
      "editor_test",
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-At",
    ],
    { input },
  );
}
async function listen(target) {
  target.listen(0, "127.0.0.1");
  await once(target, "listening");
  return target.address().port;
}
async function until(test, label, attempts = 160) {
  for (let index = 0; index < attempts; index++) {
    if (await test()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.fail(`Timed out waiting for ${label}`);
}
function seedBody(id, text) {
  return {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [{ type: "paragraph", id, content: [{ type: "text", text }] }],
  };
}

try {
  assert(fs.existsSync(path.join(dist, "index.html")), "Build admin-web first");
  const manifest = JSON.parse(
    fs.readFileSync("backend/migrations/manifest.json", "utf8"),
  );
  command("docker", [
    "run",
    "-d",
    "--name",
    pgName,
    "-p",
    "127.0.0.1::5432",
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    "POSTGRES_DB=editor_test",
    manifest.image,
  ]);
  await until(
    () =>
      spawnSync(
        "docker",
        [
          "exec",
          pgName,
          "psql",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
          "-d",
          "editor_test",
          "-c",
          "SELECT 1",
        ],
        { stdio: "ignore" },
      ).status === 0,
    "PostgreSQL",
  );
  sql(migrationSQL(loadMigrations()));
  const storage = await startObjectStorage(storageName);
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: command("docker", ["port", pgName, "5432/tcp"]).split(":").at(-1),
    PGUSER: "postgres",
    PGDATABASE: "editor_test",
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "editor-test",
    DOCFABRIC_S3_PREFIX: "editor-test/",
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    // Search indexing is outside this Issue; the Worker still requires the
    // variables to be present. An unreachable endpoint keeps build evidence
    // independent of Meilisearch, matching the existing P3 harness.
    DOCFABRIC_MEILISEARCH_URL:
      process.env.DOCFABRIC_MEILISEARCH_URL ?? "http://127.0.0.1:1",
    DOCFABRIC_MEILISEARCH_API_KEY:
      process.env.DOCFABRIC_MEILISEARCH_API_KEY ?? "p2-t044-harness",
  };
  function bootstrap(userId, role = "administrator") {
    const email = `${userId}@example.test`;
    const password = crypto.randomUUID();
    const credentials = JSON.parse(
      command(
        "go",
        [
          "run",
          "./cmd/identity-bootstrap",
          "--user-id",
          userId,
          "--display-name",
          userId,
          "--organization-id",
          orgId,
          "--organization-name",
          "Review acceptance",
          "--email",
          email,
          "--password",
          password,
        ],
        { cwd: backend, env },
      ),
    );
    if (role !== "administrator") sql(`
      UPDATE organization_memberships SET role = '${role}' WHERE user_id = '${userId}';
    `);
    return { email, password, token: credentials.bearerToken, userId };
  }
  const admin = bootstrap("review-admin");
  const editor = bootstrap("review-editor", "viewer");
  const viewer = bootstrap("review-viewer", "viewer");
  sql(`
    UPDATE users SET must_change_password = false WHERE id IN ('review-admin', 'review-editor', 'review-viewer');
    INSERT INTO projects(id, organization_id, name, default_locale, metadata_version)
      VALUES ('${projectId}', '${orgId}', 'AirPLM', 'zh-CN', 'p2-t044-project');
    INSERT INTO project_memberships VALUES
      ('${projectId}', 'review-admin', 'administrator'),
      ('${projectId}', 'review-editor', 'editor'),
      ('${projectId}', 'review-viewer', 'viewer');
  `);

  const reservation = http.createServer();
  const corePort = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));
  const core = `http://127.0.0.1:${corePort}`;
  const mime = {
    ".html": "text/html",
    ".js": "application/javascript",
    ".css": "text/css",
    ".woff2": "font/woff2",
  };
  consoleServer = http.createServer((request, response) => {
    const url = new URL(request.url, core);
    if (url.pathname.startsWith("/api/")) {
      const upstream = http.request(
        url,
        { method: request.method, headers: request.headers },
        (result) => {
          response.writeHead(result.statusCode, result.headers);
          result.pipe(response);
        },
      );
      upstream.on("error", () => response.writeHead(502).end());
      request.pipe(upstream);
      return;
    }
    const file = path.join(
      dist,
      url.pathname === "/" ? "index.html" : url.pathname,
    );
    if (!fs.existsSync(file)) return response.writeHead(404).end();
    response.setHeader(
      "Content-Type",
      mime[path.extname(file)] ?? "application/octet-stream",
    );
    fs.createReadStream(file).pipe(response);
  });
  const origin = `http://127.0.0.1:${await listen(consoleServer)}`;
  const binary = path.join(temp, "server");
  command("go", ["build", "-o", binary, "./cmd/server"], { cwd: backend, env });
  server = spawn(binary, [], {
    env: {
      ...env,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}`,
      DOCFABRIC_CONSOLE_ORIGINS: origin,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  await until(
    async () => (await fetch(`${core}/readyz`).catch(() => null))?.ok,
    "Core",
  );

  async function call(token, method, route, body, extra = {}) {
    const response = await fetch(`${core}/api/v1${route}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...extra,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return response;
  }
  async function ok(token, method, route, body, extra = {}) {
    const response = await call(token, method, route, body, extra);
    assert(
      response.status >= 200 && response.status < 300,
      `${method} ${route} -> ${response.status} ${await response.clone().text()}`,
    );
    return response;
  }
  const projectPath = `/projects/${projectId}`;
  const { spaceId } = await (
    await ok(
      admin.token,
      "POST",
      `${projectPath}/spaces`,
      { name: "Review acceptance" },
      { "Idempotency-Key": crypto.randomUUID() },
    )
  ).json();
  const site = await (
    await ok(
      admin.token,
      "POST",
      `${projectPath}/sites`,
      { name: "发布验收站点", template: "blank", ownerUserId: admin.userId },
      { "Idempotency-Key": crypto.randomUUID() },
    )
  ).json();

  // --- Exact revision review seeding -------------------------------------
  const { documentId } = await (
    await ok(
      admin.token,
      "POST",
      `/spaces/${spaceId}/documents`,
      {
        title: "审阅与发布验收文档",
        locale: "zh-CN",
        audience: "Customer",
        membership: { collectionIds: [], primaryCollectionId: null },
        body: seedBody("rev-1", "第一版正文，用于建立已批准基准。"),
      },
      { "Idempotency-Key": crypto.randomUUID() },
    )
  ).json();
  const docPath = `/documents/${documentId}`;
  const draftPath = `${docPath}/draft?locale=zh-CN`;
  async function saveDraft(text, expectedApprovedRevision) {
    const current = await ok(admin.token, "GET", draftPath);
    const etag = current.headers.get("etag");
    const body = await current.json();
    const response = await ok(admin.token, "PUT", draftPath, {
      title: "审阅与发布验收文档",
      body: seedBody("rev-body", text),
      audience: "Customer",
      applicableProductVersionIds: [],
      expectedApprovedRevision,
    }, { "If-Match": etag, Origin: origin });
    return (await response.json()).workingCopyVersion;
  }
  async function freezeRevision(version, expectedApprovedRevision) {
    const response = await ok(
      admin.token,
      "POST",
      `${docPath}/revisions?locale=zh-CN`,
      { expectedWorkingCopyVersion: version, expectedApprovedRevision },
      { "Idempotency-Key": crypto.randomUUID() },
    );
    return (await response.json()).revision;
  }
  async function editorial() {
    const response = await ok(admin.token, "GET", `${docPath}/editorial?locale=zh-CN`);
    return { etag: response.headers.get("etag"), value: await response.json() };
  }
  async function decide(token, action, revision, expectedApprovedRevision, reason) {
    const current = await ok(token, "GET", `${docPath}/editorial?locale=zh-CN`);
    return call(token, "POST", `${docPath}/editorial?locale=zh-CN`, {
      action,
      revision,
      expectedApprovedRevision,
      ...(reason ? { reason } : {}),
    }, {
      "If-Match": current.headers.get("etag"),
      "Idempotency-Key": crypto.randomUUID(),
    });
  }
  const rev1 = await freezeRevision(await saveDraft("第一版正文，用于建立已批准基准。", null), null);
  assert.equal((await decide(admin.token, "submit", rev1, null)).status, 200);
  assert.equal((await decide(admin.token, "approve", rev1, null)).status, 200);
  const rev2 = await freezeRevision(await saveDraft("第二版正文：补充审批隔离说明与回滚口径。", rev1), rev1);
  assert.equal((await decide(admin.token, "submit", rev2, rev1)).status, 200);
  let state = await editorial();
  assert.equal(state.value.editorialState, "in_review");
  assert.equal(state.value.reviewRevision, rev2);
  assert.equal(state.value.approvedRevision, rev1);

  browser = await chromium.launch({ channel: "chrome" });
  const pageErrors = [];
  async function openAs(account, viewport) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto(`${origin}/#/login`);
    await page.getByLabel("邮箱").fill(account.email);
    await page.getByLabel("密码").fill(account.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.waitForURL((url) => !url.hash.startsWith("#/login"));
    return page;
  }
  function shot(page, name) {
    if (!output) return Promise.resolve();
    fs.mkdirSync(output, { recursive: true });
    return page.screenshot({
      path: path.join(output, `${name}.png`),
      animations: "disabled",
    });
  }
  const pathTo = (route) => `${origin}/#/project/${projectId}/${route}`;
  const reviewPath = (revision, base) =>
    pathTo(
      `documents?documentId=${documentId}&locale=zh-CN&mode=review&revision=${revision}&baseRevision=${base}`,
    );
  // A hash-only change does not remount the workspace; reload so each deep
  // link is resolved from the exact revision the URL names.
  async function gotoReview(target, revision, base) {
    await target.goto(reviewPath(revision, base));
    await target.reload();
  }
  const adminPage = await openAs(admin, { width: 1440, height: 1000 });

  // Viewer sees the pending exact revision but cannot decide it.
  const viewerPage = await openAs(viewer, { width: 1440, height: 1000 });
  await gotoReview(viewerPage, rev2, rev1);
  await viewerPage.getByRole("region", { name: "隔离保护提示" }).waitFor();
  assert(
    await viewerPage.getByRole("button", { name: "批准此修订", exact: true }).isDisabled(),
  );
  assert(
    await viewerPage.getByRole("button", { name: "退回修改", exact: true }).isDisabled(),
  );
  await viewerPage.getByText("当前账号无审校批准权限", { exact: false }).waitFor();
  await shot(viewerPage, "review-viewer-1440");
  const viewerEditorial = await ok(viewer.token, "GET", `${docPath}/editorial?locale=zh-CN`);
  const denied = await call(viewer.token, "POST", `${docPath}/editorial?locale=zh-CN`, {
    action: "approve",
    revision: rev2,
    expectedApprovedRevision: rev1,
  }, {
    "If-Match": viewerEditorial.headers.get("etag"),
    "Idempotency-Key": crypto.randomUUID(),
  });
  assert.equal(denied.status, 403);
  assert.equal((await editorial()).value.approvedRevision, rev1);
  await viewerPage.close();

  // Admin reviews the exact diff and returns with a required reason.
  await gotoReview(adminPage, rev2, rev1);
  await adminPage.getByRole("region", { name: "隔离保护提示" }).waitFor();
  await adminPage.getByText("审核中 (待审修订 #" + rev2 + ")", { exact: false }).waitFor();
  assert(
    (await adminPage.locator('[data-testid^="diff-block-"]').count()) > 0,
    "diff blocks",
  );
  const returnButton = adminPage.getByRole("button", { name: "退回修改", exact: true });
  await returnButton.click();
  await adminPage.getByText("退回修改必须填写退回理由", { exact: false }).waitFor();
  await adminPage.getByLabel("审校批注与处置说明").fill("请补充回滚口径后重新提审。");
  await returnButton.focus();
  await adminPage.keyboard.press("Enter");
  await adminPage.getByText(`已退回修订 #${rev2}`, { exact: false }).waitFor();
  state = await editorial();
  assert.equal(state.value.editorialState, "draft");
  assert.equal(state.value.reviewRevision, null);
  assert.equal(state.value.approvedRevision, rev1);
  await shot(adminPage, "review-returned-1440");

  // Fresh pending revision (rev3) is approved from the keyboard.
  const rev3 = await freezeRevision(await saveDraft("第三版正文：批准后作为发布候选。", rev1), rev1);
  const submitted = await decide(admin.token, "submit", rev3, rev1);
  assert.equal(submitted.status, 200);
  await gotoReview(adminPage, rev3, rev1);
  await adminPage.getByRole("region", { name: "隔离保护提示" }).waitFor();
  const approveButton = adminPage.getByRole("button", { name: "批准此修订", exact: true });
  await approveButton.focus();
  await adminPage.keyboard.press("Enter");
  await adminPage.getByText(`已批准不可变修订 #${rev3}`, { exact: false }).waitFor();
  state = await editorial();
  assert.equal(state.value.editorialState, "approved");
  assert.equal(state.value.approvedRevision, rev3);
  assert.equal(state.value.reviewRevision, null);
  assert.equal(
    sql(`SELECT current_publication_id FROM sites WHERE id='${site.siteId}'`),
    "",
    "approval must not switch the live pointer",
  );
  await shot(adminPage, "review-approved-1440");
  for (const width of [1024, 768, 390]) {
    await adminPage.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await gotoReview(adminPage, rev3, rev1);
    await adminPage.getByRole("region", { name: "隔离保护提示" }).waitFor();
    assert(
      await adminPage.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      `review overflow at ${width}`,
    );
    await shot(adminPage, `review-approved-${width}`);
  }
  await adminPage.setViewportSize({ width: 1440, height: 1000 });
  console.log("PASS exact revision review: viewer denied, return reason enforced, keyboard approval, active pointer unchanged");

  // --- Publication snapshot, build, activation ---------------------------
  await adminPage.goto(pathTo(`sites?siteId=${site.siteId}`));
  await adminPage.getByRole("button", { name: "发布", exact: true }).click();
  await adminPage.getByText("尚无快照", { exact: false }).waitFor();
  await shot(adminPage, "publication-empty-1440");

  async function generateSnapshot() {
    await adminPage.getByRole("button", { name: "生成快照", exact: true }).click();
    const dialog = adminPage.getByRole("dialog", { name: "确认生成发布快照", exact: true });
    await dialog.waitFor();
    await shot(adminPage, "publication-generate-dialog-1440");
    await adminPage.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await adminPage.getByRole("button", { name: "生成快照", exact: true }).click();
    await adminPage.getByRole("button", { name: "确认生成", exact: true }).click();
    await adminPage.getByText("快照摘要（不可变）", { exact: true }).waitFor();
  }
  let workerError = "";
  function startWorker(extraEnv = {}) {
    assert(worker === undefined || worker.exitCode !== null, "worker already running");
    const workerPath = path.join(temp, "worker");
    if (!fs.existsSync(workerPath))
      command("go", ["build", "-o", workerPath, "./cmd/worker"], { cwd: backend, env });
    workerError = "";
    worker = spawn(workerPath, [], {
      env: {
        ...env,
        DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
        DOCFABRIC_WORKER_RETRY_BACKOFF: "100ms",
        DOCFABRIC_WORKER_MAX_ATTEMPTS: "3",
        ...extraEnv,
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    worker.stderr?.on("data", (chunk) => {
      workerError += chunk;
    });
  }
  async function stopWorker() {
    if (!worker || worker.exitCode !== null) return;
    worker.kill("SIGTERM");
    await once(worker, "exit");
  }
  async function buildCurrent(label) {
    await adminPage.getByRole("button", { name: "构建此快照", exact: true }).click();
    await adminPage.getByRole("status").filter({ hasText: "排队中" }).waitFor();
    if (!worker || worker.exitCode !== null) startWorker();
    const outcome = await Promise.race([
      adminPage
        .getByRole("status")
        .filter({ hasText: "构建成功 · 请核对激活状态" })
        .waitFor({ timeout: 30000 })
        .then(() => "built"),
      adminPage
        .getByRole("status")
        .filter({ hasText: "构建失败" })
        .waitFor({ timeout: 30000 })
        .then(() => "failed"),
      once(worker, "exit").then(([code]) => "worker exit " + code),
    ]);
    assert.equal(
      outcome,
      "built",
      `${workerError}\n${sql(`SELECT state, error FROM publication_builds WHERE site_id='${site.siteId}' ORDER BY created_at DESC LIMIT 1`)}`,
    );
    await shot(adminPage, `${label}-build-success`);
  }
  await generateSnapshot();
  await shot(adminPage, "publication-snapshot-1440");
  await buildCurrent("publication");
  const firstBuild = sql(
    `SELECT id FROM publication_builds WHERE site_id='${site.siteId}' AND state='succeeded' ORDER BY created_at LIMIT 1`,
  );
  await adminPage.getByRole("button", { name: "比较当前与候选", exact: true }).click();
  await adminPage.getByText("尚无线上 Publication", { exact: false }).waitFor();
  await shot(adminPage, "publication-compare-first-1440");
  await adminPage.getByRole("button", { name: "激活此候选", exact: true }).click();
  const activationDialog = adminPage.getByRole("dialog", { name: "确认激活 Publication", exact: true });
  await activationDialog.waitFor();
  await shot(adminPage, "publication-activate-dialog-1440");
  await activationDialog.getByRole("button", { name: "确认激活", exact: true }).click();
  await adminPage.getByText("激活成功，线上指针已切换至精确成功候选。", { exact: true }).waitFor();
  assert.equal(
    sql(`SELECT build_id FROM site_activation_heads WHERE site_id='${site.siteId}'`),
    firstBuild,
  );
  await shot(adminPage, "publication-activated-1440");

  // A second snapshot/build becomes the next candidate; then a failed build
  // proves the UI surfaces a real failure before retry succeeds.
  await generateSnapshot();
  await buildCurrent("publication-second");
  const twoBuilds = sql(
    `SELECT string_agg(id, ',' ORDER BY created_at) FROM publication_builds WHERE site_id='${site.siteId}' AND state='succeeded'`,
  )
    .split(",")
    .filter(Boolean);
  assert.equal(twoBuilds.length, 2);
  const secondBuild = twoBuilds[1];
  await adminPage.getByRole("button", { name: "比较当前与候选", exact: true }).click();
  await adminPage.getByText("当前线上", { exact: true }).waitFor();
  await shot(adminPage, "publication-compare-1440");
  await adminPage.getByRole("button", { name: "激活此候选", exact: true }).click();
  await adminPage.getByRole("dialog", { name: "确认激活 Publication", exact: true })
    .getByRole("button", { name: "确认激活", exact: true })
    .click();
  await adminPage.getByText("激活成功，线上指针已切换至精确成功候选。", { exact: true }).waitFor();
  assert.equal(
    sql(`SELECT build_id FROM site_activation_heads WHERE site_id='${site.siteId}'`),
    secondBuild,
  );

  await stopWorker();
  await adminPage.getByRole("button", { name: "刷新构建", exact: true }).click();
  await adminPage.getByRole("button", { name: "构建此快照", exact: true }).click();
  await adminPage.getByRole("status").filter({ hasText: "排队中" }).waitFor();
  startWorker({ AWS_ENDPOINT_URL_S3: "http://127.0.0.1:1" });
  await adminPage
    .getByRole("status")
    .filter({ hasText: "构建失败" })
    .waitFor({ timeout: 40000 });
  await adminPage.getByRole("alert").waitFor();
  await shot(adminPage, "publication-build-failed-1440");
  await stopWorker();
  startWorker();
  await adminPage.getByRole("button", { name: "重试此构建", exact: true }).click();
  await adminPage
    .getByRole("status")
    .filter({ hasText: "构建成功 · 请核对激活状态" })
    .waitFor({ timeout: 40000 });
  await shot(adminPage, "publication-build-retried-1440");
  assert.equal(
    sql(`SELECT build_id FROM site_activation_heads WHERE site_id='${site.siteId}'`),
    secondBuild,
    "failed/retried builds must not change the live pointer",
  );

  // Retained history artifact rollback (artifact reuse, no rebuild).
  const historyPanel = adminPage.getByRole("region", { name: "发布历史与回滚", exact: true });
  await historyPanel.getByRole("button", { name: "刷新发布历史", exact: true }).click();
  const firstEntry = historyPanel.getByRole("article", {
    name: `历史制品 ${firstBuild}`,
    exact: true,
  });
  await firstEntry.scrollIntoViewIfNeeded();
  await firstEntry.getByRole("button", { name: "比较并回滚此制品", exact: true }).click();
  try {
    await historyPanel.getByRole("heading", { name: "回滚快照差异审查", exact: true }).waitFor({ timeout: 10000 });
  } catch (error) {
    await shot(adminPage, "publication-rollback-debug");
    console.log("HISTORY PANEL:", await historyPanel.innerText());
    console.log("PAGE ERRORS:", pageErrors);
    throw error;
  }
  if (output) {
    fs.mkdirSync(output, { recursive: true });
    await historyPanel
      .getByRole("heading", { name: "回滚快照差异审查", exact: true })
      .locator("..")
      .screenshot({
        path: path.join(output, "publication-rollback-compare-1440.png"),
        animations: "disabled",
      });
  }
  await historyPanel.getByRole("button", { name: "重新激活历史制品", exact: true }).click();
  const rollbackDialog = adminPage.getByRole("dialog", { name: "确认回滚历史制品", exact: true });
  await rollbackDialog.waitFor();
  await rollbackDialog.getByLabel("回滚原因（选填，最多 500 字）").fill("恢复首份候选用于验收");
  await rollbackDialog.getByRole("button", { name: "确认回滚", exact: true }).click();
  await historyPanel.getByText("回滚成功，已复用历史制品并追加切换记录。", { exact: true }).waitFor();
  assert.equal(
    sql(`SELECT build_id FROM site_activation_heads WHERE site_id='${site.siteId}'`),
    firstBuild,
  );
  assert.equal(
    sql(`SELECT count(*) FROM publication_rollbacks WHERE site_id='${site.siteId}'`),
    "1",
  );
  await shot(adminPage, "publication-rollback-done-1440");
  console.log("PASS snapshot/build/activation/failure/retry/rollback with real Core and Worker");

  // Responsive publication layouts. Reset the inner scroll and wait for two
  // frames so the screenshot never captures a half-reflowed shell.
  for (const width of [1024, 768, 390]) {
    await adminPage.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await adminPage.goto(pathTo(`sites?siteId=${site.siteId}&siteTab=publications`));
    await adminPage.getByRole("heading", { name: "发布记录", exact: true }).waitFor();
    await adminPage
      .locator('main[aria-label="发布站点管理"]')
      .evaluate((el) => {
        el.scrollTop = 0;
      });
    await adminPage.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    assert(
      await adminPage.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      `publication overflow at ${width}`,
    );
    await shot(adminPage, `publication-${width}`);
  }
  await adminPage.setViewportSize({ width: 1440, height: 1000 });

  // A non-owner editor cannot read release records at all: the server masks
  // publication content, so the console must show a permission state without
  // names, counts, publication IDs or build IDs.
  const deniedPage = await openAs(editor, { width: 1440, height: 1000 });
  await deniedPage.goto(
    pathTo(`sites?siteId=${site.siteId}&siteTab=publications`),
  );
  await deniedPage.getByText("当前账号无访问权限", { exact: true }).waitFor();
  const deniedText = await deniedPage.locator("body").innerText();
  assert(!/pub_|bld_/.test(deniedText), "release IDs must not leak");
  await shot(deniedPage, "publication-denied-1440");
  await deniedPage.close();

  // The Site owner (editor role, not Project administrator) may create the
  // snapshot, build and activate its own Site; the administrator seeded that
  // ownership through the formal createSite contract.
  const ownerSite = await (
    await ok(
      admin.token,
      "POST",
      `${projectPath}/sites`,
      {
        name: "站点负责人验收",
        template: "blank",
        ownerUserId: editor.userId,
      },
      { "Idempotency-Key": crypto.randomUUID() },
    )
  ).json();
  const ownerPage = await openAs(editor, { width: 1440, height: 1000 });
  await ownerPage.goto(
    pathTo(`sites?siteId=${ownerSite.siteId}&siteTab=publications`),
  );
  await ownerPage
    .getByRole("heading", { name: "发布记录", exact: true })
    .waitFor();
  assert.equal(
    await ownerPage.getByRole("button", { name: "生成快照", exact: true }).isEnabled(),
    true,
  );
  await ownerPage.getByRole("button", { name: "生成快照", exact: true }).click();
  await ownerPage.getByRole("button", { name: "确认生成", exact: true }).click();
  await ownerPage.getByText("快照摘要（不可变）", { exact: true }).waitFor();
  await ownerPage.getByRole("button", { name: "构建此快照", exact: true }).click();
  await ownerPage.getByRole("status").filter({ hasText: "排队中" }).waitFor();
  await ownerPage
    .getByRole("status")
    .filter({ hasText: "构建成功 · 请核对激活状态" })
    .waitFor({ timeout: 30000 });
  await ownerPage.getByRole("button", { name: "比较当前与候选", exact: true }).click();
  await ownerPage.getByText("尚无线上 Publication", { exact: false }).waitFor();
  await ownerPage.getByRole("button", { name: "激活此候选", exact: true }).click();
  await ownerPage
    .getByRole("dialog", { name: "确认激活 Publication", exact: true })
    .getByRole("button", { name: "确认激活", exact: true })
    .click();
  await ownerPage
    .getByText("激活成功，线上指针已切换至精确成功候选。", { exact: true })
    .waitFor();
  const ownerBuild = sql(
    `SELECT build_id FROM site_activation_heads WHERE site_id='${ownerSite.siteId}'`,
  );
  assert(/^bld_/.test(ownerBuild));
  // Activation remounts the history panel so its live pointer is not stale.
  const ownerHistory = ownerPage.getByRole("region", {
    name: "发布历史与回滚",
    exact: true,
  });
  await ownerHistory.getByText("当前激活", { exact: true }).first().waitFor();
  await ownerHistory
    .getByText(ownerBuild, { exact: false })
    .first()
    .waitFor();
  assert(
    !(await ownerHistory.innerText()).includes("当前激活\nPublication 无"),
    "history must reflect the activated pointer without a manual refresh",
  );
  if (output) {
    fs.mkdirSync(output, { recursive: true });
    await ownerHistory.screenshot({
      path: path.join(output, "publication-owner-activated-1440.png"),
      animations: "disabled",
    });
  }
  await ownerPage.setViewportSize({ width: 390, height: 844 });
  assert(
    await ownerPage.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    "owner publication overflow",
  );
  await shot(ownerPage, "publication-owner-390");
  await ownerPage.close();
  assert.deepEqual(pageErrors, []);
  console.log("PASS responsive review/publication, denied non-owner read, and Site-owner build/activation (real Core)");
} finally {
  await browser?.close();
  if (worker && worker.exitCode === null) {
    worker.kill("SIGTERM");
    await once(worker, "exit");
  }
  if (consoleServer)
    await new Promise((resolve) => consoleServer.close(resolve));
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await once(server, "exit");
  }
  spawnSync("docker", ["rm", "-fv", pgName, storageName], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
