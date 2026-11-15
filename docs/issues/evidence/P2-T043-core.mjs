// Isolated Core, PostgreSQL and the built console with its current session login.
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

const pgName = `docfabric-p2-t043-${process.pid}`;
const storageName = `${pgName}-storage`;
const backend = path.resolve("backend");
const dist = path.resolve("apps/admin-web/dist");
const output = process.env.DOCFABRIC_VISUAL_SCREENSHOTS;
const projectId = "project-airplm";
const orgId = "editor-org";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2-t043-"));
let browser, server, consoleServer;

function command(bin, args, options = {}) {
  const result = spawnSync(bin, args, { ...options, encoding: "utf8" });
  assert.equal(result.status, 0, `${bin} failed`);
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

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function until(test, label) {
  for (let attempts = 0; attempts < 120; attempts++) {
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
  };
  function bootstrap(userId) {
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
          "Editor acceptance",
          "--email",
          email,
          "--password",
          password,
        ],
        { cwd: backend, env },
      ),
    );
    return { email, password, token: credentials.bearerToken };
  }
  const author = bootstrap("editor-user");
  const viewer = bootstrap("viewer-user");
  sql(`
    UPDATE users SET must_change_password = false WHERE id IN ('editor-user', 'viewer-user');
    UPDATE organization_memberships SET role = 'viewer' WHERE user_id = 'viewer-user';
    INSERT INTO projects(id, organization_id, name, default_locale, metadata_version)
      VALUES ('project-airplm', 'editor-org', 'AirPLM', 'zh-CN', 'p2-t043-project');
    INSERT INTO project_memberships VALUES
      ('project-airplm', 'editor-user', 'administrator'), ('project-airplm', 'viewer-user', 'viewer');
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

  async function create(route, value) {
    const response = await fetch(`${core}/api/v1${route}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${author.token}`,
        "Content-Type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify(value),
    });
    assert.equal(
      response.status,
      201,
      `${route} ${await response.clone().text()}`,
    );
    return response.json();
  }
  const projectPath = `/projects/${projectId}`;
  const { spaceId } = await create(`${projectPath}/spaces`, {
    name: "Editor acceptance",
  });
  const { documentId } = await create(`/spaces/${spaceId}/documents`, {
    title: "Draft-only document",
    locale: "zh-CN",
    audience: "Customer",
    membership: { collectionIds: [], primaryCollectionId: null },
    body: seedBody("doc-paragraph", "Document body"),
  });
  const { faqId } = await create(`${projectPath}/faqs`, {
    question: "How does a draft save?",
    locale: "zh-CN",
    audience: "Customer",
    answer: seedBody("faq-paragraph", "FAQ answer"),
  });
  const { snippetId } = await create(`${projectPath}/snippets`, {
    name: "Snippet editor acceptance",
    locale: "zh-CN",
    body: seedBody("snippet-paragraph", "Snippet body"),
  });

  browser = await chromium.launch({ channel: "chrome" });
  const errors = [];
  async function openAs(account, viewport) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/#/login`);
    await page.getByLabel("邮箱").fill(account.email);
    await page.getByLabel("密码").fill(account.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.waitForURL((url) => !url.hash.startsWith("#/login"));
    assert(
      (await context.cookies()).some(
        (cookie) => cookie.name === "docfabric_session" && cookie.httpOnly,
      ),
    );
    return page;
  }
  const scenarios = [
    {
      name: "document",
      path: `/documents/${documentId}`,
      route: `documents?documentId=${documentId}`,
      textbox: "文档正文",
      field: "body",
      conflict: "比较服务器草稿",
    },
    {
      name: "faq",
      path: `/faqs/${faqId}`,
      route: `faq?faqId=${faqId}`,
      textbox: "FAQ 答案",
      field: "answer",
      conflict: "并发冲突；本地输入已保留",
    },
    {
      name: "snippet",
      path: `/snippets/${snippetId}`,
      route: `snippets?snippetId=${snippetId}`,
      textbox: "片段正文",
      field: "body",
      conflict: "草稿已被其他会话更新",
    },
  ];
  const pathTo = (route) => `${origin}/#/project/${projectId}/${route}`;
  const page = await openAs(author, { width: 1440, height: 900 });
  for (const scenario of scenarios) {
    const other = await page.context().newPage();
    const draftUrl = `${origin}/api/v1${scenario.path}/draft?locale=zh-CN`;
    const revisionsUrl = `${origin}/api/v1${scenario.path}/revisions?locale=zh-CN`;
    await page.goto(pathTo(scenario.route));
    await other.goto(pathTo(scenario.route));
    const editor = (target) =>
      target.getByRole("textbox", { name: scenario.textbox, exact: true });
    await Promise.all([editor(page).waitFor(), editor(other).waitFor()]);
    const readDraft = async () => {
      const response = await page.request.get(draftUrl);
      assert.equal(response.status(), 200);
      return { etag: response.headers().etag, value: await response.json() };
    };
    const revisions = async () => {
      const response = await page.request.get(revisionsUrl);
      assert.equal(response.status(), 200);
      return response.json();
    };
    const initial = await readDraft();
    const oldRevisions = await revisions();
    if (scenario.name === "snippet") {
      const toggle = page.getByRole("button", { name: "属性", exact: true });
      await toggle.click();
      await toggle.click();
      // Allow the existing 1.2 s autosave interval to expire without an edit.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.deepEqual(
        await readDraft(),
        initial,
        "Opening a Snippet must not write its draft",
      );
    }
    async function edit(target, text, status) {
      const pending = target.waitForResponse(
        (response) =>
          response.request().method() === "PUT" && response.url() === draftUrl,
      );
      const body = editor(target);
      await body.locator("p").first().click();
      await target.keyboard.press("End");
      await target.keyboard.insertText(text);
      if (scenario.name === "document")
        await target
          .getByRole("button", { name: "保存草稿", exact: true })
          .click();
      assert.equal((await pending).status(), status);
    }
    await edit(page, " · first browser", 200);
    const saved = await readDraft();
    assert.notEqual(saved.etag, initial.etag);
    assert.equal(
      saved.value[scenario.field].content[0].id,
      initial.value[scenario.field].content[0].id,
    );
    assert.match(JSON.stringify(saved.value[scenario.field]), /first browser/);
    await edit(other, " · second browser local input", 412);
    await other
      .getByText(scenario.conflict, { exact: scenario.name === "document" })
      .waitFor();
    assert.match(await editor(other).innerText(), /second browser local input/);
    assert.deepEqual(await readDraft(), saved);
    assert.deepEqual(await revisions(), oldRevisions);
    if (output) {
      fs.mkdirSync(output, { recursive: true });
      await other.screenshot({
        path: path.join(output, `core-${scenario.name}-412.png`),
      });
    }
    await other.close();
    console.log(
      "PASS current console + Core",
      scenario.name,
      "200 save with stable block ID, 412 local retention, unchanged server draft and revision list",
    );
  }
  const readOnly = await openAs(viewer, { width: 390, height: 844 });
  const document = scenarios[0];
  await readOnly.goto(pathTo(document.route));
  const textbox = readOnly.getByRole("textbox", {
    name: document.textbox,
    exact: true,
  });
  await textbox.waitFor();
  assert.equal(await textbox.getAttribute("contenteditable"), "false");
  assert(
    await readOnly
      .getByRole("button", { name: "保存草稿", exact: true })
      .isDisabled(),
  );
  const draftUrl = `${origin}/api/v1${document.path}/draft?locale=zh-CN`;
  const response = await readOnly.request.get(draftUrl);
  assert.equal(response.status(), 200);
  const current = await response.json();
  assert.equal(
    (
      await readOnly.request.put(draftUrl, {
        headers: { "If-Match": response.headers().etag, Origin: origin },
        data: {
          title: "Denied rewrite",
          body: current.body,
          audience: current.audience,
          applicableProductVersionIds: current.applicableProductVersionIds,
          expectedApprovedRevision: current.approvedRevision,
        },
      })
    ).status(),
    403,
  );
  assert.deepEqual(
    await (await readOnly.request.get(draftUrl)).json(),
    current,
  );
  console.log(
    "PASS real viewer read-only in Chromium and HTTP 403 on correct ETag",
  );
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  if (consoleServer)
    await new Promise((resolve) => consoleServer.close(resolve));
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await once(server, "exit");
  }
  spawnSync("docker", ["rm", "-fv", pgName, storageName], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
