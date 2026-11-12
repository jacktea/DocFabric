// Disposable PostgreSQL + RustFS + Core + Worker + production admin browser.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import {
  measureScale,
  preparePublication,
} from "./P2-T035-publication-scale.mjs";
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";
import { startObjectStorage } from "../../../scripts/object-storage.mjs";

const prefix = `docfabric-p2-t035-${process.pid}`;
const db = `${prefix}-pg`;
const rustfs = `${prefix}-rustfs`;
const meili = `${prefix}-meili`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-cleanup-"));
const root = process.cwd();
const evidence = path.join(root, "docs/issues/evidence");
const dist = path.join(root, "apps/admin-web/dist");
const children = [];
const listeners = [];
let browser;
let worker;
let failDelete = true;
let failedDeletes = 0;
const workerLines = [];

const cmd = (bin, args, options = {}) => {
  const result = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return result.stdout.trim();
};
const docker = (...args) => cmd("docker", args);
const query = (sql) =>
  cmd(
    "docker",
    [
      "exec",
      "-i",
      db,
      "psql",
      "-U",
      "postgres",
      "-d",
      "cleanup",
      "-AtXq",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    { input: sql },
  );
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const poll = async (predicate, reason, timeout = 20_000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const result = await predicate();
      if (result) return result;
    } catch {
      // A just-starting HTTP service can refuse the connection.
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${reason}`);
};
async function listen(handler) {
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  listeners.push(server);
  return new URL(`http://127.0.0.1:${server.address().port}`);
}
function proxy(req, res, upstream) {
  const request = http.request(
    new URL(req.url, upstream),
    {
      method: req.method,
      headers: req.headers,
    },
    (response) => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    },
  );
  request.on("error", () => {
    res.writeHead(502);
    res.end();
  });
  req.pipe(request);
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
  await exited;
  clearTimeout(timer);
}
const execute = (name, env) => {
  const child = spawn(path.join(temp, name), [], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  child.stdout.on("data", (chunk) => {
    if (name === "worker") workerLines.push(chunk.toString());
  });
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  return child;
};
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lVkAAAAASUVORK5CYII=";

try {
  const manifest = JSON.parse(
    fs.readFileSync("backend/migrations/manifest.json", "utf8"),
  );
  docker(
    "run",
    "-d",
    "--name",
    db,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    "POSTGRES_DB=cleanup",
    "-p",
    "127.0.0.1::5432",
    manifest.image,
  );
  await poll(
    () =>
      spawnSync(
        "docker",
        ["exec", db, "pg_isready", "-h", "127.0.0.1", "-d", "cleanup"],
        { stdio: "ignore" },
      ).status === 0,
    "isolated PostgreSQL",
  );
  const migrations = loadMigrations();
  query(migrationSQL(migrations.slice(0, -1)));
  const objects = await startObjectStorage(rustfs);
  const meiliImage = fs
    .readFileSync("deploy/compose.yaml", "utf8")
    .match(/image:\s*(getmeili\/meilisearch@sha256:[a-f0-9]+)/)[1];
  const meiliKey = "cleanup-" + randomUUID();
  docker(
    "run",
    "-d",
    "--name",
    meili,
    "-e",
    `MEILI_MASTER_KEY=${meiliKey}`,
    "-p",
    "127.0.0.1::7700",
    meiliImage,
  );
  const meiliBase =
    "http://127.0.0.1:" + docker("port", meili, "7700/tcp").split(":").at(-1);
  await poll(
    async () => (await fetch(meiliBase + "/health")).ok,
    "Meilisearch readiness",
  );
  const env = {
    ...process.env,
    ...objects.env,
    PGHOST: "127.0.0.1",
    PGPORT: docker("port", db, "5432/tcp").split(":").at(-1),
    PGUSER: "postgres",
    PGPASSWORD: "",
    PGDATABASE: "cleanup",
    PGSSLMODE: "disable",
    DOCFABRIC_S3_BUCKET: "docfabric-cleanup-browser",
    DOCFABRIC_S3_PREFIX: "isolated/",
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: randomUUID().replaceAll("-", "").repeat(2),
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_WORKER_POLL_INTERVAL: "150ms",
  };
  for (const name of ["server", "worker", "identity-bootstrap"]) {
    cmd("go", ["build", "-o", path.join(temp, name), `./cmd/${name}`], {
      env,
      cwd: "backend",
    });
  }
  const credentials = {};
  for (const role of ["admin", "viewer"]) {
    const password = `Browser cleanup test ${role} ${randomUUID()}`;
    const email = `${role}@cleanup.test`;
    const result = cmd(
      path.join(temp, "identity-bootstrap"),
      [
        "--user-id",
        role,
        "--display-name",
        role,
        "--organization-id",
        "cleanup-org",
        "--organization-name",
        "Cleanup Browser",
        "--email",
        email,
        "--password",
        password,
      ],
      { env },
    );
    credentials[role] = {
      password,
      email,
      bearer: JSON.parse(result).bearerToken,
    };
  }
  query(`UPDATE users SET must_change_password=false WHERE id IN ('admin','viewer');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
    ('cleanup-browser','cleanup-org','Cleanup Browser Project','en','p1');
    INSERT INTO project_memberships VALUES('cleanup-browser','admin','administrator'),('cleanup-browser','viewer','viewer');
    INSERT INTO spaces(id,project_id,name) VALUES ('cleanup-space','cleanup-browser','Editorial');
    INSERT INTO assets(id,project_id,name) VALUES ('legacy-protected','cleanup-browser','Legacy referenced asset');
    INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256,created_at)
    VALUES ('legacy-protected',1,'legacy-fixture/asset','image/png',1,repeat('a',64),clock_timestamp()-interval '1 day');
    INSERT INTO documents(id,project_id,space_id,metadata_version) VALUES ('legacy-doc','cleanup-browser','cleanup-space','d1');
    INSERT INTO document_variants(document_id,locale) VALUES ('legacy-doc','en');
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
    VALUES ('legacy-doc','en',1,'w1','Historical source','Internal','[]',
      '{"schema":"kdoc","version":1,"type":"document","content":[{"type":"attachment","id":"legacy-file","attrs":{"assetId":"legacy-protected"}}]}');`);
  query(migrationSQL(migrations));
  assert.equal(
    query(
      "SELECT count(*) FROM asset_content_references WHERE asset_id='legacy-protected'",
    ),
    "1",
  );
  console.log(
    "PASS: an existing history-only attachment survives the 0037 → 0038 upgrade and is indexed.",
  );

  const reserve = await listen((_, res) => res.end());
  const core = new URL(reserve);
  const reservation = listeners.pop();
  await new Promise((resolve) => reservation.close(resolve));
  const frontend = await listen((req, res) => {
    if (req.url.startsWith("/api/")) {
      proxy(req, res, core);
      return;
    }
    const pathname = new URL(req.url, "http://localhost").pathname;
    const file = path.join(dist, pathname === "/" ? "index.html" : pathname);
    const media =
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".woff2": "font/woff2",
        ".woff": "font/woff",
      }[path.extname(file)] ?? "application/octet-stream";
    if (!fs.existsSync(file)) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": media });
    fs.createReadStream(file).pipe(res);
  });
  const storageProxy = await listen(async (req, res) => {
    if (req.method === "DELETE" && failDelete) {
      failedDeletes++;
      await sleep(1200);
      res.writeHead(503, { "Content-Type": "application/xml" });
      res.end("<Error><Code>ServiceUnavailable</Code></Error>");
      return;
    }
    proxy(req, res, objects.endpoint);
  });
  execute("server", {
    ...env,
    DOCFABRIC_SERVER_ADDR: core.host,
    DOCFABRIC_CONSOLE_ORIGINS: frontend.origin,
  });
  await poll(
    async () => (await fetch(new URL("/readyz", core))).ok,
    "Core readiness",
  );
  const workerEnv = { ...env, AWS_ENDPOINT_URL_S3: storageProxy.origin };
  worker = execute("worker", workerEnv);

  const request = async (method, route, status, body, headers = {}) => {
    const res = await fetch(new URL(`/api/v1${route}`, core), {
      method,
      headers: {
        Authorization: `Bearer ${credentials.admin.bearer}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = await res.text();
    assert.equal(res.status, status, `${method} ${route}: ${raw}`);
    return {
      body: raw ? JSON.parse(raw) : null,
      etag: res.headers.get("ETag"),
    };
  };
  const key = () => ({ "Idempotency-Key": randomUUID() });
  const project = "/projects/cleanup-browser";
  const cleanup = `${project}/asset-cleanup`;
  const upload = (name) =>
    request(
      "POST",
      `${project}/assets`,
      201,
      { name, mediaType: "image/png", content: png },
      key(),
    );
  const { body: retired } = await upload("offline-reference.png");
  await request(
    "POST",
    `/assets/${retired.assetId}/versions`,
    201,
    { mediaType: "image/png", content: png },
    key(),
  );
  query(`ALTER TABLE asset_versions DISABLE TRIGGER asset_versions_immutable;
    UPDATE asset_versions SET created_at=clock_timestamp()-interval '1 day' WHERE asset_id='${retired.assetId}';
    ALTER TABLE asset_versions ENABLE TRIGGER asset_versions_immutable;`);
  const { body: live } = await upload("recent-upload.png");
  const emptyBody = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        id: "p-start",
        type: "paragraph",
        content: [{ type: "text", text: "Original paragraph" }],
      },
    ],
  };
  const { body: doc } = await request(
    "POST",
    "/spaces/cleanup-space/documents",
    201,
    {
      title: "Original draft",
      locale: "en",
      audience: "Public",
      body: emptyBody,
      membership: { collectionIds: [], primaryCollectionId: null },
    },
    key(),
  );

  const publication = await preparePublication({
    request,
    upload,
    project,
    key,
    query,
    poll,
    png,
  });

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 920 },
  });
  async function login(page, role) {
    await page.goto(frontend.origin);
    await page.getByLabel("邮箱").fill(credentials[role].email);
    await page
      .getByLabel("密码", { exact: true })
      .fill(credentials[role].password);
    const response = page.waitForResponse(
      (r) => r.url().endsWith("/auth/login") && r.status() === 200,
    );
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await response;
    await page
      .getByRole("button", { name: "登录", exact: true })
      .waitFor({ state: "hidden" });
  }
  const library = await context.newPage();
  const pageErrors = [];
  library.on("pageerror", (error) => pageErrors.push(error.message));
  await login(library, "admin");
  const libraryURL = `${frontend.origin}/#/project/cleanup-browser/assets`;
  await library.goto(libraryURL);
  const entry = library.getByRole("button", {
    name: "清理未使用素材",
    exact: true,
  });
  await entry.waitFor();
  await library
    .getByText("offline-reference.png", { exact: true })
    .first()
    .waitFor();
  const editorContext = await browser.newContext({
    storageState: await context.storageState(),
  });
  const editor = await editorContext.newPage();
  editor.on("pageerror", (error) => pageErrors.push(error.message));
  await editor.goto(
    `${frontend.origin}/#/project/cleanup-browser/documents?documentId=${doc.documentId}&locale=en`,
  );
  await editor.getByRole("textbox", { name: "文档正文" }).waitFor();
  await editor.getByRole("button", { name: "插入内容块", exact: true }).click();
  await editor.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
  const picker = editor.getByRole("dialog", { name: "从项目素材库插入" });
  await picker
    .getByText("offline-reference.png", { exact: true })
    .first()
    .click();
  await editorContext.setOffline(true);
  await picker.getByRole("button", { name: "插入图片" }).click();
  await editor
    .getByRole("textbox", { name: "文档标题" })
    .fill("Offline title retained");
  await editor.waitForFunction(
    (id) =>
      Object.values(localStorage).some(
        (value) =>
          value.includes(id) && value.includes("Offline title retained"),
      ),
    retired.assetId,
  );

  const firstRead = "**/api/v1/projects/cleanup-browser/asset-cleanup";
  await library.route(
    firstRead,
    async (route) => {
      if (route.request().method() === "GET") await sleep(400);
      await route.continue();
    },
    { times: 1 },
  );
  await entry.focus();
  await library.keyboard.press("Enter");
  const dialog = library.getByRole("dialog", { name: "清理未使用素材" });
  await dialog.getByText("正在读取清理任务…", { exact: true }).waitFor();
  assert.equal(
    await library.evaluate(() => document.activeElement.textContent),
    "关闭",
  );
  await dialog.getByRole("button", { name: "开始扫描" }).click();
  await dialog.getByText("候选已就绪，等待确认").waitFor();
  await dialog.getByText("offline-reference.png", { exact: true }).waitFor();
  assert.equal(
    await dialog.getByText("recent-upload.png", { exact: true }).count(),
    0,
  );
  assert.equal(
    await dialog.getByText("Legacy referenced asset", { exact: true }).count(),
    0,
  );
  await dialog.getByRole("button", { name: "查看永久清理说明" }).click();
  await dialog.getByRole("button", { name: "取消确认" }).click();
  await dialog.getByRole("button", { name: "查看永久清理说明" }).click();
  assert.equal(
    await library.evaluate(() => document.activeElement.textContent),
    "取消确认",
  );
  await dialog.getByRole("button", { name: "确认永久清理" }).focus();
  await library.keyboard.press("Tab");
  assert.equal(
    await library.evaluate(() => document.activeElement.textContent),
    "关闭",
  );
  await library.screenshot({
    path: path.join(evidence, "screenshots/P2-T035-confirm-desktop.png"),
  });
  const latest = (await request("GET", cleanup, 200)).body;
  await request("POST", `${cleanup}/${latest.jobId}`, 200, {
    action: "cancel",
  });
  await dialog.getByRole("button", { name: "确认永久清理" }).click();
  await dialog
    .getByRole("alert")
    .getByText("清理任务状态已变化。请刷新任务后继续。")
    .waitFor();
  await dialog.getByRole("button", { name: "重试请求" }).click();
  await dialog.getByText("本次扫描已取消").waitFor();
  await library.keyboard.press("Escape");
  assert(await entry.evaluate((element) => element === document.activeElement));

  await library.setViewportSize({ width: 768, height: 850 });
  await entry.click();
  await dialog.getByRole("button", { name: "开始扫描" }).click();
  await dialog.getByRole("button", { name: "查看永久清理说明" }).click();
  await dialog.getByRole("button", { name: "确认永久清理" }).click();
  await dialog.getByText("正在复核并回收素材").waitFor();
  await poll(() => failedDeletes > 0, "in-flight RustFS failure");
  await publication.publishSecond();
  assert.notEqual((await request("GET", cleanup, 200)).body.state, "completed");
  console.log(
    "PASS: real Worker built and activated v2 while the cleanup storage request was failing.",
  );
  await dialog
    .getByText("源文件回收失败，任务已暂停")
    .waitFor({ timeout: 20_000 });
  assert.equal(failedDeletes, 6, "two exact versions and three attempts each");
  const failed = (await request("GET", cleanup, 200)).body;
  assert.equal(failed.failedCount, 1);
  await request("GET", `/assets/${retired.assetId}/versions/1/content`, 404);
  await stop(worker);
  failDelete = false;
  worker = execute("worker", workerEnv);
  await dialog.getByRole("button", { name: "重试回收" }).click();
  await dialog.getByText("已清理 1 项，已跳过 0 项，失败 0 项").waitFor();
  assert(
    await dialog.evaluate(
      (element) =>
        element.getBoundingClientRect().right <= innerWidth &&
        element.scrollWidth <= element.clientWidth,
    ),
  );
  await library.screenshot({
    path: path.join(evidence, "screenshots/P2-T035-result-768.png"),
  });
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await library
    .getByText("offline-reference.png", { exact: true })
    .first()
    .waitFor({ state: "hidden" });
  await library
    .getByText("recent-upload.png", { exact: true })
    .first()
    .waitFor();
  const filter = library.getByPlaceholder("搜索素材名称、标签或引用路径...");
  await filter.fill("no-matching-material");
  await library
    .getByText(/暂无匹配内容/)
    .first()
    .waitFor();
  await filter.clear();
  await entry.click();
  await dialog.getByRole("button", { name: "开始扫描" }).click();
  await dialog.getByText("没有可清理的素材").waitFor();
  await library.goto(`${frontend.origin}/#/project/cleanup-browser/overview`);
  await library
    .getByTestId("overview-count-assets")
    .filter({ hasText: /^3$/ })
    .waitFor();
  console.log(
    "PASS: real admin scan, candidate check, cancel, concurrent state conflict, focus return, 768px results, HTTP 503 object failure, Worker restart/retry and empty result.",
  );

  await editorContext.setOffline(false);
  editor.on("dialog", (prompt) => prompt.accept());
  await editor.reload();
  await editor.getByText(/发现本地未保存草稿/).waitFor();
  await editor.getByRole("button", { name: "恢复并比较", exact: true }).click();
  await editor
    .getByRole("button", {
      name: "已核对，用本地内容替换服务器草稿",
      exact: true,
    })
    .click();
  await editor
    .getByRole("alert")
    .getByText(/部分图片或附件已被清理/)
    .waitFor();
  assert.equal(
    await editor.getByRole("textbox", { name: "文档标题" }).inputValue(),
    "Offline title retained",
  );
  assert(
    await editor.evaluate(
      (id) =>
        Object.values(localStorage).some(
          (value) =>
            value.includes(id) && value.includes("Offline title retained"),
        ),
      retired.assetId,
    ),
  );
  const current = (
    await request("GET", `/documents/${doc.documentId}/draft?locale=en`, 200)
  ).body;
  assert.equal(current.title, "Original draft");
  await request("GET", `/assets/${live.assetId}/versions/1/content`, 200);
  console.log(
    "PASS: actual offline image insertion and draft recovery retain title/body after server rejects the retired reference.",
  );

  const freshEditor = await context.newPage();
  await freshEditor.goto(
    `${frontend.origin}/#/project/cleanup-browser/documents?documentId=${doc.documentId}&locale=en`,
  );
  await freshEditor.getByRole("textbox", { name: "文档正文" }).waitFor();
  await freshEditor
    .getByRole("button", { name: "插入内容块", exact: true })
    .click();
  await freshEditor.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
  const freshPicker = freshEditor.getByRole("dialog", {
    name: "从项目素材库插入",
  });
  await freshPicker.getByText("recent-upload.png", { exact: true }).waitFor();
  assert.equal(
    await freshPicker
      .getByText("offline-reference.png", { exact: true })
      .count(),
    0,
  );
  await freshEditor.close();
  console.log(
    "PASS: the real editor picker reloads the current library without the retired identity.",
  );

  const viewer = await browser.newPage();
  await login(viewer, "viewer");
  await viewer.goto(libraryURL);
  await viewer.getByRole("heading", { name: "素材库", exact: true }).waitFor();
  await viewer
    .getByText("recent-upload.png", { exact: true })
    .first()
    .waitFor();
  assert.equal(
    await viewer.getByRole("button", { name: "清理未使用素材" }).count(),
    0,
  );
  assert.equal(
    await viewer.evaluate(
      async (route) => (await fetch(`/api/v1${route}`)).status,
      cleanup,
    ),
    403,
  );
  assert.deepEqual(pageErrors, []);
  await publication.verifyRollback();
  console.log(
    "PASS: the retained preview returns exact v1; rollback restores the same artifact and bytes; v2 remains readable.",
  );
  console.log(
    "PASS: real viewer session receives 403 and has no cleanup entry.",
  );
  assert.equal(
    query(
      "SELECT count(*) FROM asset_cleanup_objects WHERE deleted_at IS NOT NULL",
    ),
    "2",
  );
  await measureScale({
    request,
    key,
    query,
    poll,
    cleanup,
    doc,
    emptyBody,
    snapshot: publication.snapshot,
  });
} finally {
  await browser?.close();
  for (const child of children) await stop(child);
  for (const listener of listeners) {
    listener.closeAllConnections();
    await new Promise((resolve) => listener.close(resolve));
  }
  fs.writeFileSync(
    path.join(evidence, "logs/P2-T035/browser-worker.log"),
    workerLines.join(""),
  );
  for (const name of [db, rustfs, meili])
    spawnSync("docker", ["rm", "-fv", name], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
