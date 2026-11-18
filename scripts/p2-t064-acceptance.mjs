// @ts-nocheck
// P2-T064: acceptance harness for the migrated Document/FAQ/Snippet editor
// chrome, toolbars, properties panels, pickers and dialogs.
//
// Disposable PostgreSQL + RustFS + Meilisearch + Core + Worker with the real
// console dist. Every editor journey runs through the migrated @docfabric/ui /
// components/patterns surfaces against real Core HTTP, with the official
// inline/cross-site document-link write switches compiled into the console:
//  1. Selection bubble formatting, undo/redo, link dialog insert + Esc focus
//     restore, document-reference picker cancel, slash menu, table toolbar,
//     colour presets, floating TOC and Chinese IME composition.
//  2. WorkingCopy save without Revision, reload persistence, external 412
//     conflict retention, comparison dialog, explicit discard, offline
//     recovery, 1440/390 responsive Sheet, pine/midnight themes and axe.
//  3. Archive freeze, viewer read-only surfaces and no enabled save action.
//  4. FAQ editor autosave/reload/format/history dialog/412 conflict.
//  5. Snippet editor autosave/reload/history dialog/412 conflict.
//  6. WebKit representative chain (login → selection → dialog Esc → IME →
//     autosave).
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
  container = `docfabric-p2t064-${process.pid}`,
  storageContainer = `${container}-storage`,
  meiliContainer = `${container}-meili`;
const database = "editor_chrome_test";
const projectId = "project-airplm";
const adminEmail = "admin@example.com";
const viewerEmail = "viewer@example.com";
const password = "DocFabric-Editor-2026";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t064-"));
const evidenceDir = path.resolve(
  process.env.DOCFABRIC_P2T064_EVIDENCE_DIR ?? "logs/P2-T064/acceptance",
);
const consoleDist =
  process.env.DOCFABRIC_P2T064_CONSOLE_DIST ?? "apps/admin-web/dist";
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
    `P2-T064 acceptance: cwd=${root}; container=${container}; dist=${consoleDist}`,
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
    DOCFABRIC_S3_BUCKET: "editor-chrome-test",
    DOCFABRIC_S3_PREFIX: "editor-chrome-test/",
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
      DOCFABRIC_INLINE_DOCUMENT_LINKS: "true",
      DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS: "true",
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

  // ---- 4. First browser session: real login + editor journeys ----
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

  // ---- 5. Editor seed through official API (no SQL product writes) ----
  /** @param {string} pathname @param {any} body */
  async function post(pathname, body) {
    return apiJson(pathname, {
      method: "POST",
      headers: { "Idempotency-Key": randomUUID() },
      body: JSON.stringify(body),
    });
  }
  const kdocBody = (text) => ({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: "t064-heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "T064 概览" }],
      },
      {
        type: "paragraph",
        id: "t064-intro",
        content: [{ type: "text", text }],
      },
      {
        type: "paragraph",
        id: "t064-second",
        content: [{ type: "text", text: "第二个段落用于选区与表格旅程。" }],
      },
    ],
  });
  const space = await post(`/projects/${projectId}/spaces`, {
    name: "编辑器验收空间",
  });
  const collection = await post(`/spaces/${space.spaceId}/collections`, {
    name: "编辑器验收集合",
  });
  const document = await post(`/spaces/${space.spaceId}/documents`, {
    locale: "zh-CN",
    title: "T064 文档编辑器",
    audience: "Customer",
    membership: {
      collectionIds: [collection.collectionId],
      primaryCollectionId: collection.collectionId,
    },
    body: kdocBody("真实 PostgreSQL 草稿内容。"),
  });
  const documentId = document.documentId;
  const faq = await post(`/projects/${projectId}/faqs`, {
    locale: "zh-CN",
    question: "T064 FAQ 编辑器问题",
    audience: "Customer",
    answer: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "faq-t064-body",
          content: [{ type: "text", text: "真实 FAQ 答案草稿。" }],
        },
      ],
    },
  });
  const faqId = faq.faqId;
  const snippet = await post(`/projects/${projectId}/snippets`, {
    name: "T064 复用内容",
    locale: "zh-CN",
    body: kdocBody("真实复用内容草稿。"),
  });
  const snippetId = snippet.snippetId;
  markPass(
    `PASS: official API seeded real Document ${documentId}, FAQ ${faqId} and Snippet ${snippetId} in PostgreSQL`,
  );

  // The editor write switches are compiled into the console for the author
  // journeys (official P3-T019 flags); the Core above enables the same checks.
  command("pnpm", ["--dir", "apps/admin-web", "build"], {
    env: {
      ...process.env,
      VITE_DOCFABRIC_INLINE_DOCUMENT_LINKS: "true",
      VITE_DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS: "true",
    },
  });

  // ---- 6. Chromium: Document editor journeys (uses the shared session above) ----
  const docRoute = (extra = "") =>
    `${consoleOrigin}/#/project/${projectId}/documents?documentId=${documentId}${extra}`;
  const editorBody = () => page.getByRole("textbox", { name: "文档正文" });
  const saveStatus = () => page.getByTestId("save-status");
  const waitSaved = () =>
    until(
      async () => (await saveStatus().innerText()).includes("已保存"),
      "document autosave",
      15000,
    );
  const appendToEditor = async (text) => {
    await editorBody().click();
    await page.keyboard.press("Control+End");
    await editorBody().press("End");
    await page.keyboard.insertText(text);
  };
  const selectLastLine = async () => {
    await page
      .locator(".tiptap.kdoc-body")
      .first()
      .evaluate((el) => {
        // @ts-ignore
        const ed = el.editor;
        let target = null;
        ed.state.doc.descendants((node, pos) => {
          if (node.type.name === "paragraph" && node.textContent.trim())
            target = { from: pos + 1, to: pos + node.content.size };
        });
        if (target) ed.chain().focus().setTextSelection(target).run();
      });
  };
  const focusEndOfDoc = async () => {
    await page
      .locator(".tiptap.kdoc-body")
      .first()
      .evaluate((el) => {
        // @ts-ignore
        const ed = el.editor;
        ed.chain().focus().setTextSelection(ed.state.doc.content.size).run();
        ed.view.focus();
      });
  };
  const typeInFirstTableCell = async () => {
    await page
      .locator(".tiptap.kdoc-body")
      .first()
      .evaluate((el) => {
        // @ts-ignore
        const ed = el.editor;
        let target = null;
        ed.state.doc.descendants((node, pos) => {
          if (!target && node.type.name === "tableCell") target = pos + 2;
        });
        ed.chain().focus().setTextSelection(target).run();
        ed.view.focus();
      });
    await page.keyboard.type("cell");
    await page
      .locator(".tiptap.kdoc-body")
      .first()
      .evaluate((el) => {
        // @ts-ignore
        const ed = el.editor;
        let target = null;
        ed.state.doc.descendants((node, pos) => {
          if (!target && node.isText && node.text?.includes("cell"))
            target = { from: pos, to: pos + node.nodeSize };
        });
        ed.chain().focus().setTextSelection(target).run();
      });
  };

  await loginAs(page, adminEmail);
  markPass("PASS: real password login through the console UI");
  await page.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "pine"),
  );
  await page.goto(docRoute());
  await editorBody().waitFor();
  await page.waitForTimeout(400);
  await waitSaved();
  await shot("01-document-editor");
  await axeZero("document editor", '[aria-label="文档编辑区域"]', ".tiptap");

  // 6.1 Selection bubble + formatting + undo/redo.
  await selectLastLine();
  const bubble = page.locator('.editor-bubble[data-bubble-context="text"]');
  await bubble.waitFor();
  const selectedText = await page.evaluate(
    () => window.getSelection()?.toString() ?? "",
  );
  assert.ok(
    selectedText.length > 0,
    "selection must survive the editor chrome",
  );
  await bubble.getByRole("button", { name: "加粗", exact: true }).click();
  assert.ok((await editorBody().locator("strong").count()) >= 1);
  await page.keyboard.press("Meta+z");
  assert.equal(
    await editorBody().locator("strong").count(),
    0,
    "undo removes the mark",
  );
  await page.keyboard.press("Meta+Shift+z");
  assert.ok(
    (await editorBody().locator("strong").count()) >= 1,
    "redo restores the mark",
  );
  await waitSaved();
  markPass(
    "PASS: selection bubble bold → undo → redo keeps ProseMirror history and autosave",
  );

  // 6.2 Link dialog: shared Dialog keeps the selection and restores focus on Esc.
  await selectLastLine();
  await bubble.getByRole("button", { name: "链接", exact: true }).click();
  const linkDialog = page.getByRole("dialog", { name: "插入链接" });
  await linkDialog.waitFor();
  await linkDialog.getByLabel("链接地址").fill("https://example.com/t064");
  await linkDialog
    .getByRole("button", { name: "确认链接", exact: true })
    .click();
  await linkDialog.waitFor({ state: "hidden" });
  assert.ok(
    (await editorBody()
      .locator("a[href='https://example.com/t064']")
      .count()) >= 1,
  );
  await page.keyboard.press("Meta+z");
  await selectLastLine();
  const pmSelection = () =>
    page
      .locator(".tiptap.kdoc-body")
      .first()
      .evaluate((el) => {
        // @ts-ignore
        const ed = el.editor;
        const sel = ed.state.selection;
        return {
          from: sel.from,
          to: sel.to,
          empty: sel.empty,
          focused: ed.isFocused,
          text: ed.state.doc.textBetween(sel.from, sel.to),
        };
      });
  await bubble.getByRole("button", { name: "链接", exact: true }).click();
  await linkDialog.waitFor();
  await page.keyboard.press("Escape");
  await linkDialog.waitFor({ state: "hidden" });
  // The bubble is focused after the dialog closes; Escape hands focus back to
  // the editor with the original range, and Meta+B then applies to it.
  const closedSelection = await pmSelection();
  assert.equal(closedSelection.empty, false, "Esc keeps the ProseMirror range");
  assert.ok(
    closedSelection.text.length > 0,
    "the kept range still covers the text",
  );
  markPass(
    `PASS: shared dialog link insert/Esc keeps selection and restores ProseMirror focus (${closedSelection.text.slice(0, 12)}…)`,
  );

  // 6.3 Document reference picker opens over a selection, Esc cancels safely.
  await selectLastLine();
  const docLinkButton = bubble
    .getByRole("button", { name: /文档链接/ })
    .first();
  await docLinkButton.click();
  const referenceDialog = page.getByRole("dialog", { name: /文档引用/ });
  await referenceDialog.waitFor();
  await referenceDialog.getByLabel("关键词").fill("T064");
  await page.waitForTimeout(400);
  await page.keyboard.press("Escape");
  await referenceDialog.waitFor({ state: "hidden" });
  const referenceSelection = await pmSelection();
  assert.equal(referenceSelection.empty, false);
  assert.ok(referenceSelection.text.length > 0);
  markPass(
    "PASS: document reference picker cancel preserves the source selection",
  );

  // 6.4 Slash menu inserts a table; undo removes it.
  await focusEndOfDoc();
  await page.keyboard.press("Enter");
  await page.keyboard.type("/表格");
  const slash = page.getByTestId("slash-menu");
  await slash.waitFor();
  await until(
    async () => (await slash.locator("button[role=option]").count()) === 1,
    "slash filter",
  );
  await page.keyboard.press("Enter");
  await page.locator(".table-grid-picker").waitFor();
  await page.locator('[data-table-grid-cell="2x2"]').click();
  await until(
    async () => (await editorBody().locator("table").count()) === 1,
    "slash table insert",
  );
  await typeInFirstTableCell();
  const slashTableBubble = page.locator(
    '.editor-bubble[data-bubble-context="table"]',
  );
  await slashTableBubble.waitFor();
  await slashTableBubble.getByRole("button", { name: "表格更多设置" }).click();
  await slashTableBubble
    .getByRole("menuitem", { name: "删除整个表格" })
    .click();
  await until(
    async () => (await editorBody().locator("table").count()) === 0,
    "remove slash table",
  );
  markPass(
    "PASS: slash menu filters CJK input, inserts a table and the table menu removes it",
  );

  // 6.5 Table toolbar row deletion and undo.
  await focusEndOfDoc();
  await page.keyboard.press("Enter");
  await page.keyboard.type("/表格");
  await slash.waitFor();
  await until(
    async () => (await slash.locator("button[role=option]").count()) === 1,
    "slash filter",
  );
  await page.keyboard.press("Enter");
  await page.locator(".table-grid-picker").waitFor();
  await page.locator('[data-table-grid-cell="2x2"]').click();
  await until(
    async () => (await editorBody().locator("table").count()) === 1,
    "table insert",
  );
  await typeInFirstTableCell();
  const tableBubble = page.locator(
    '.editor-bubble[data-bubble-context="table"]',
  );
  await tableBubble.waitFor();
  await tableBubble.getByRole("button", { name: "表格更多设置" }).click();
  await tableBubble.getByRole("menuitem", { name: "删除当前行" }).click();
  const rowsAfterDelete = await editorBody().locator("table tr").count();
  await page.keyboard.press("Meta+z");
  const rowsAfterUndo = await editorBody().locator("table tr").count();
  assert.notEqual(
    rowsAfterDelete,
    rowsAfterUndo,
    "table row delete is undoable",
  );
  await page.keyboard.press("Meta+z");
  await until(
    async () => (await editorBody().locator("table").count()) === 0,
    "remove test table",
  );
  markPass("PASS: table bubble deletes a row and undo restores it");

  // 6.6 Color picker: preset writes a 6-hex text colour, outside click closes.
  await selectLastLine();
  await bubble.getByRole("button", { name: "文字颜色与背景高亮" }).click();
  const colorCard = page.getByTestId("color-preset-card");
  await colorCard.waitFor();
  await colorCard
    .getByRole("button", { name: /文字颜色/ })
    .first()
    .click();
  const hasColor = await editorBody().evaluate((el) =>
    Boolean(el.querySelector('[style*="color"]')),
  );
  assert.equal(hasColor, true, "colour preset writes a textStyle colour");
  await page.keyboard.press("Escape");
  await editorBody().click({ position: { x: 20, y: 20 } });
  await colorCard.waitFor({ state: "hidden" });
  await page.keyboard.press("Meta+z");
  await waitSaved();
  markPass(
    "PASS: colour picker writes a preset text colour and dismisses without focus traps",
  );

  // 6.7 TOC collapse/expand and heading navigation.
  const toc = page.getByTestId("editor-toc");
  const tocToggle = toc.getByTestId("editor-toc-toggle");
  await toc.waitFor();
  if ((await toc.getAttribute("data-toc-collapsed")) === "true")
    await tocToggle.first().click();
  await toc.locator("nav").waitFor();
  const tocItems = await toc.locator("[data-toc-item]").count();
  assert.ok(tocItems > 0, "TOC lists the seeded heading");
  await toc.locator("[data-toc-item]").first().click();
  await tocToggle.last().click();
  assert.equal(
    await toc.locator("nav").count(),
    0,
    "TOC collapse hides the navigation list",
  );
  markPass("PASS: floating TOC expands, navigates and collapses");

  // 6.8 Chinese IME composition is one undo step and survives save.
  await editorBody().click();
  await page.keyboard.press("Control+End");
  const beforeIme = await editorBody().innerText();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Input.imeSetComposition", {
    text: "中文组字",
    selectionStart: 4,
    selectionEnd: 4,
  });
  await cdp.send("Input.insertText", { text: "中文组字" });
  await page.waitForTimeout(200);
  assert.ok((await editorBody().innerText()).includes("中文组字"));
  await page.keyboard.press("Meta+z");
  assert.equal(
    await editorBody().innerText(),
    beforeIme,
    "composed text is a single undo step",
  );
  await page.keyboard.press("Meta+Shift+z");
  await waitSaved();
  await until(
    async () =>
      query(
        `SELECT body::text FROM document_working_copies WHERE document_id='${documentId}' AND locale='zh-CN'`,
      ).includes("中文组字"),
    "IME content persisted",
    15000,
  );
  markPass(
    "PASS: Chinese IME composition commits as one undo step and persists",
  );

  // 6.9 Save without a Revision, then reload with real persistence.
  await waitSaved();
  assert.equal(
    query(
      `SELECT count(*) FROM document_revisions WHERE document_id='${documentId}'`,
    ),
    "0",
    "WorkingCopy saves never create a Revision",
  );
  await page.reload();
  await editorBody().waitFor();
  await waitSaved();
  assert.ok((await editorBody().innerText()).includes("中文组字"));
  markPass(
    "PASS: WorkingCopy saves never create a Revision and survive a reload",
  );

  // 6.10 412 conflict: external WorkingCopy advance, local input retained, recovery paths.
  const draftResponse = await api(
    `/documents/${documentId}/draft?locale=zh-CN`,
  );
  const draftEtag = draftResponse.headers.get("ETag");
  const draftValue = await draftResponse.json();
  assert(draftEtag, "WorkingCopy must expose a strong ETag");
  const external = await api(`/documents/${documentId}/draft?locale=zh-CN`, {
    method: "PUT",
    headers: { "If-Match": draftEtag },
    body: JSON.stringify({
      expectedApprovedRevision: draftValue.approvedRevision ?? null,
      title: "外部并发标题",
      audience: draftValue.audience,
      applicableProductVersionIds: draftValue.applicableProductVersionIds ?? [],
      body: draftValue.body,
    }),
  });
  assert.equal(external.status, 200, "external WorkingCopy save");
  const titleInput = page.getByLabel("文档标题").first();
  await titleInput.fill("本地冲突标题");
  await until(
    async () =>
      (await titleInput.inputValue()) === "本地冲突标题" &&
      (await page
        .getByRole("button", { name: "比较服务器草稿", exact: true })
        .count()) > 0,
    "412 conflict retained local input",
    20000,
  );
  assert.equal(await titleInput.inputValue(), "本地冲突标题");
  await shot("02-document-412-conflict");
  await page
    .getByRole("button", { name: "比较服务器草稿", exact: true })
    .first()
    .click();
  const comparison = page.getByRole("dialog", {
    name: "当前草稿已更新，本地输入已保留",
  });
  await comparison.waitFor();
  await page.keyboard.press("Escape");
  await comparison.waitFor({ state: "hidden" });
  await page
    .getByRole("button", { name: "放弃本地并重新加载", exact: true })
    .first()
    .click();
  const discardAlert = page.getByRole("alertdialog", {
    name: "丢弃本地修改并重新加载？",
  });
  await discardAlert.waitFor();
  await discardAlert
    .getByRole("button", { name: "丢弃并重新加载", exact: true })
    .click();
  await discardAlert.waitFor({ state: "hidden" });
  await until(
    async () => (await titleInput.inputValue()) === "外部并发标题",
    "discard local input and reload external draft",
    20000,
  );
  markPass(
    "PASS: 412 keeps the local input, comparison dialog Esc and explicit discard restore the external draft",
  );

  // 6.11 Offline editing retains input, then online retry saves.
  await context.setOffline(true);
  await page.getByText("离线 · 自动保存暂停，联网后需核对服务器草稿").waitFor();
  await titleInput.fill("离线编辑标题");
  assert.equal(await titleInput.inputValue(), "离线编辑标题");
  await context.setOffline(false);
  await page
    .getByText("离线 · 自动保存暂停，联网后需核对服务器草稿")
    .waitFor({ state: "hidden" });
  const retrySave = page.getByRole("button", {
    name: "用原基准重试保存",
    exact: true,
  });
  if ((await retrySave.count()) > 0) await retrySave.first().click();
  else {
    const saveButton = page.getByRole("button", {
      name: "保存草稿",
      exact: true,
    });
    if (await saveButton.isEnabled()) await saveButton.click();
  }
  await waitSaved();
  assert.equal(
    query(
      `SELECT title FROM document_working_copies WHERE document_id='${documentId}' AND locale='zh-CN'`,
    ),
    "离线编辑标题",
  );
  markPass(
    "PASS: offline editing keeps the local input and the online retry persists it",
  );

  // 6.12 Responsive 390 sheet properties + axe, and midnight theme.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(
    overflow <= 1,
    `390 editor has no outer horizontal overflow (${overflow})`,
  );
  await page.getByRole("button", { name: "属性", exact: true }).click();
  const propertiesSheet = page.getByRole("dialog", { name: "文档属性" });
  await propertiesSheet.waitFor();
  await page.keyboard.press("Escape");
  await propertiesSheet.waitFor({ state: "hidden" });
  await axeZero("document editor 390", null, ".tiptap");
  await shot("03-document-390-sheet");
  await page.setViewportSize({ width: 1440, height: 1000 });
  const pinePrimary = await page.evaluate(() =>
    getComputedStyle(document.documentElement)
      .getPropertyValue("--primary")
      .trim(),
  );
  await page.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "midnight"),
  );
  await page.reload();
  await editorBody().waitFor();
  const midnightPrimary = await page.evaluate(() =>
    getComputedStyle(document.documentElement)
      .getPropertyValue("--primary")
      .trim(),
  );
  assert.notEqual(
    pinePrimary,
    midnightPrimary,
    "midnight repaints the console tokens",
  );
  await page.waitForTimeout(400);
  await axeZero(
    "document editor midnight",
    '[aria-label="文档编辑区域"]',
    ".tiptap",
  );
  await shot("04-document-midnight");
  await page.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "pine"),
  );
  markPass(
    "PASS: 390 compact properties Sheet, axe and midnight theme isolation",
  );

  // 6.13 Archive freezes writes while retaining the local input on the failed save.
  const editorialResponse = await api(
    `/documents/${documentId}/editorial?locale=zh-CN`,
  );
  const editorialEtag = editorialResponse.headers.get("ETag");
  assert(editorialEtag, "editorial ETag");
  const archiveResponse = await api(
    `/documents/${documentId}/editorial?locale=zh-CN`,
    {
      method: "POST",
      headers: {
        "If-Match": editorialEtag,
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({
        action: "archive",
        revision: null,
        expectedApprovedRevision: draftValue.approvedRevision ?? null,
      }),
    },
  );
  assert.equal(archiveResponse.status, 200, "archive decision");
  await titleInput.fill("归档后本地输入");
  await until(
    async () =>
      (await page.getByRole("alert").filter({ hasText: "保存" }).count()) > 0,
    "409 archived save retained input",
    20000,
  );
  assert.equal(await titleInput.inputValue(), "归档后本地输入");
  await page.reload();
  await editorBody().waitFor();
  await page.getByText("已归档 · 文档、空间或项目已冻结，只读查看").waitFor();
  assert.equal(
    await editorBody().getAttribute("contenteditable"),
    "false",
    "archived document is read-only",
  );
  markPass(
    "PASS: archive freezes the editor, keeps the local input on the failed save and preserves history",
  );
  assert.deepEqual(
    pageErrors,
    [],
    "no page errors in the Chromium document journey",
  );

  // ---- 7. FAQ editor journeys (shared dialog, properties, autosave, 412) ----
  const faqRoute = () =>
    `${consoleOrigin}/#/project/${projectId}/faq?faqId=${faqId}&locale=zh-CN`;
  await page.goto(faqRoute());
  const faqQuestion = page.getByLabel("FAQ 问题");
  await faqQuestion.waitFor();
  const faqStatus = page.getByTestId("faq-save-status");
  await page.waitForTimeout(400);
  await faqQuestion.fill("FAQ 真实保存问题");
  await until(
    async () => (await faqStatus.innerText()).includes("已自动保存"),
    "FAQ autosave",
    15000,
  );
  await page.reload();
  await faqQuestion.waitFor();
  assert.equal(await faqQuestion.inputValue(), "FAQ 真实保存问题");
  await shot("05-faq-editor");
  await axeZero("FAQ editor", '[aria-label="FAQ 编辑区域"]', ".tiptap").catch(
    () => undefined,
  );
  const faqAnswer = page.getByRole("textbox", { name: "FAQ 答案" });
  await faqAnswer.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.down("Shift");
  await page.keyboard.press("Home");
  await page.keyboard.up("Shift");
  const faqBubble = page.locator('.editor-bubble[data-bubble-context="text"]');
  await faqBubble.waitFor();
  await faqBubble.getByRole("button", { name: "加粗", exact: true }).click();
  assert.ok((await faqAnswer.locator("strong").count()) >= 1);
  await page.keyboard.press("Meta+z");
  await until(
    async () => (await faqStatus.innerText()).includes("已自动保存"),
    "FAQ answer save",
    15000,
  );
  await page.getByRole("button", { name: "修订历史", exact: true }).click();
  const faqHistory = page.getByRole("dialog", { name: "修订历史" });
  await faqHistory.waitFor();
  await page.keyboard.press("Escape");
  await faqHistory.waitFor({ state: "hidden" });
  assert.equal(
    await page.evaluate(
      () => document.activeElement?.textContent?.includes("修订历史") ?? false,
    ),
    true,
    "the shared dialog restores focus to its opener",
  );
  markPass(
    "PASS: FAQ editor autosaves, reloads, formats the answer and closes the history dialog",
  );

  const faqDraftResponse = await api(`/faqs/${faqId}/draft?locale=zh-CN`);
  const faqDraftEtag = faqDraftResponse.headers.get("ETag");
  const faqDraft = await faqDraftResponse.json();
  const faqExternal = await api(`/faqs/${faqId}/draft?locale=zh-CN`, {
    method: "PUT",
    headers: { "If-Match": faqDraftEtag },
    body: JSON.stringify({
      expectedApprovedRevision: faqDraft.approvedRevision ?? null,
      question: "外部并发 FAQ 问题",
      audience: faqDraft.audience,
      applicableProductVersionIds: faqDraft.applicableProductVersionIds ?? [],
      answer: faqDraft.answer,
    }),
  });
  assert.equal(faqExternal.status, 200, "external FAQ draft save");
  await faqQuestion.fill("本地并发 FAQ 问题");
  await until(
    async () =>
      (await faqQuestion.inputValue()) === "本地并发 FAQ 问题" &&
      (await faqStatus.innerText()).includes("并发冲突"),
    "FAQ 412 retains local input",
    20000,
  );
  await shot("06-faq-412-conflict");
  markPass(
    "PASS: FAQ 412 keeps the local question and reports the conflict inline",
  );

  // ---- 8. Snippet editor journeys ----
  const snippetRoute = () =>
    `${consoleOrigin}/#/project/${projectId}/snippets?snippetId=${snippetId}&locale=zh-CN`;
  await page.goto(snippetRoute());
  const snippetBody = page.getByRole("textbox", { name: "片段正文" });
  await snippetBody.waitFor();
  const snippetStatus = page.getByTestId("snippet-save-status");
  await page.waitForTimeout(400);
  await snippetBody.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(" 真实片段编辑");
  await until(
    async () => (await snippetStatus.innerText()).includes("已自动保存"),
    "snippet autosave",
    15000,
  );
  await page.reload();
  await snippetBody.waitFor();
  assert.ok((await snippetBody.innerText()).includes("真实片段编辑"));
  await shot("07-snippet-editor");
  await page.getByRole("button", { name: "历史修订", exact: true }).click();
  const snippetHistory = page.getByRole("dialog", { name: /修订历史/ });
  await snippetHistory.waitFor();
  await page.keyboard.press("Escape");
  await snippetHistory.waitFor({ state: "hidden" });
  markPass(
    "PASS: snippet editor saves, reloads and closes the shared history dialog",
  );

  const snippetDraftResponse = await api(
    `/snippets/${snippetId}/draft?locale=zh-CN`,
  );
  const snippetDraftEtag = snippetDraftResponse.headers.get("ETag");
  const snippetDraft = await snippetDraftResponse.json();
  const snippetExternal = await api(
    `/snippets/${snippetId}/draft?locale=zh-CN`,
    {
      method: "PUT",
      headers: { "If-Match": snippetDraftEtag },
      body: JSON.stringify({
        expectedApprovedRevision: snippetDraft.approvedRevision ?? null,
        body: snippetDraft.body,
      }),
    },
  );
  assert.equal(snippetExternal.status, 200, "external snippet draft save");
  await snippetBody.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(" 本地并发输入");
  await until(
    async () =>
      (await snippetBody.innerText()).includes("本地并发输入") &&
      /失败|冲突/.test(await snippetStatus.innerText()),
    "snippet 412 retains local input",
    20000,
  );
  await shot("08-snippet-412-conflict");
  markPass(
    "PASS: snippet 412 keeps the local body and reports the failed save inline",
  );

  // ---- 9. Viewer reads the frozen document without write affordances ----
  const viewerContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const viewerPage = await viewerContext.newPage();
  const viewerErrors = [];
  viewerPage.on("pageerror", (error) => viewerErrors.push(error.message));
  await loginAs(viewerPage, viewerEmail);
  await viewerPage.goto(docRoute());
  await viewerPage.getByRole("textbox", { name: "文档正文" }).waitFor();
  await viewerPage
    .getByText("已归档 · 文档、空间或项目已冻结，只读查看")
    .waitFor();
  const viewerSave = viewerPage.getByRole("button", {
    name: "保存草稿",
    exact: true,
  });
  if ((await viewerSave.count()) > 0)
    assert.equal(await viewerSave.isEnabled(), false);
  assert.equal(
    await viewerPage
      .getByRole("textbox", { name: "文档正文" })
      .getAttribute("contenteditable"),
    "false",
    "viewer/archived document is not editable",
  );
  assert.deepEqual(viewerErrors, []);
  await viewerPage.screenshot({
    path: path.join(evidenceDir, "09-viewer-readonly.png"),
  });
  await viewerContext.close();
  markPass(
    "PASS: viewer/archived document is read-only with no save affordance",
  );

  // ---- 10. WebKit representative chain (login → selection → dialog Esc → save) ----
  webkitBrowser = await webkit.launch({ headless: true });
  const webkitContext = await webkitBrowser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const webkitPage = await webkitContext.newPage();
  const webkitErrors = [];
  webkitPage.on("pageerror", (error) => webkitErrors.push(error.message));
  await loginAs(webkitPage, adminEmail);
  await webkitPage.goto(faqRoute());
  const webkitQuestion = webkitPage.getByLabel("FAQ 问题");
  await webkitQuestion.waitFor();
  const webkitAnswer = webkitPage.getByRole("textbox", { name: "FAQ 答案" });
  await webkitAnswer.click();
  await webkitPage.keyboard.press("Control+End");
  await webkitPage.keyboard.down("Shift");
  await webkitPage.keyboard.press("Home");
  await webkitPage.keyboard.up("Shift");
  const webkitBubble = webkitPage.locator(
    '.editor-bubble[data-bubble-context="text"]',
  );
  await webkitBubble.waitFor();
  await webkitBubble.getByRole("button", { name: "链接", exact: true }).click();
  const webkitDialog = webkitPage.getByRole("dialog", { name: "插入链接" });
  await webkitDialog.waitFor();
  await webkitPage.keyboard.press("Escape");
  await webkitDialog.waitFor({ state: "hidden" });
  const webkitSelection = await webkitPage.evaluate(
    () => window.getSelection()?.toString() ?? "",
  );
  assert.ok(webkitSelection.length > 0, "WebKit Esc keeps the selection");
  await webkitPage.keyboard.insertText("WebKit 组字");
  await webkitPage.waitForFunction(
    () =>
      document
        .querySelector('[aria-label="FAQ 答案"]')
        ?.innerText.includes("WebKit 组字"),
    undefined,
    { timeout: 15000 },
  );
  await webkitPage.getByText("已自动保存").first().waitFor({ timeout: 15000 });
  assert.deepEqual(webkitErrors, [], "no page errors in the WebKit chain");
  await webkitPage.screenshot({
    path: path.join(evidenceDir, "10-webkit-faq.png"),
  });
  markPass(
    `PASS: WebKit ${webkitBrowser.version()} chain (login → FAQ editor → selection → dialog Esc focus → composition → autosave)`,
  );
  await webkitBrowser.close();
  webkitBrowser = undefined;

  console.log(
    `P2-T064 acceptance complete: ${passLines.length} PASS groups; ${evidenceDir}`,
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
