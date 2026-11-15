// Disposable real PostgreSQL/Core + actual editor HTTP client and browser journey.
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
const serviceModule = "../apps/admin-web/src/services/editorService.ts";
const sessionModule = "../apps/admin-web/src/editor/editorSession.ts";
const { HttpEditorService } = await import(serviceModule);
const { EditorSession } = await import(sessionModule);
const root = process.cwd(),
  container = `docfabric-editor-${process.pid}`,
  storageContainer = `${container}-storage`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-editor-"));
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
      "editor_test",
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
  assert(route, "unknown API path");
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
        /** @type {string | number | null} */
        let value =
          location === "path"
            ? decodeURIComponent(match[index])
            : location === "query"
              ? url.searchParams.get(p.name)
              : headers.get(p.name);
        if (value === null) return [];
        if (deref(p.schema)?.type === "integer") value = Number(value);
        return [[location === "header" ? p.name.toLowerCase() : p.name, value]];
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
    "POSTGRES_DB=editor_test",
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
          "editor_test",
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
    PGDATABASE: "editor_test",
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "editor-test",
    DOCFABRIC_S3_PREFIX: "editor-test/",
  };
  const credential = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "editor-user",
        "--organization-id",
        "editor-org",
        "--display-name",
        "Editor Test",
        "--organization-name",
        "Editor Test",
      ],
      { cwd: path.join(root, "backend"), env },
    ),
  );
  query(
    "INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('project-airplm','editor-org','AirPLM','zh-CN','editor-project-v1'); INSERT INTO project_memberships VALUES('project-airplm','editor-user','administrator');",
  );
  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const address = reserve.address();
  assert(address && typeof address !== "string");
  const port = address.port;
  await new Promise((r) => reserve.close(r));
  const base = `http://127.0.0.1:${port}/api/v1`;
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
    env,
  });
  server = spawn(path.join(temp, "server"), [], {
    env: { ...env, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${port}` },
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
  const auth = {
    Authorization: `Bearer ${credential.bearerToken}`,
    "Content-Type": "application/json",
  };
  /** @param {string} route @param {any} body */
  async function create(route, body) {
    const response = await contractFetch(base + route, {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 201);
    return response.json();
  }
  const space = await create("/projects/project-airplm/spaces", {
    name: "Editor Space",
  });
  const col1 = await create(`/spaces/${space.spaceId}/collections`, {
    name: "Primary",
  });
  const col2 = await create(`/spaces/${space.spaceId}/collections`, {
    name: "Other occurrence",
  });
  const document = await create(`/spaces/${space.spaceId}/documents`, {
    locale: "zh-CN",
    title: "Real editor document",
    audience: "Customer",
    membership: {
      collectionIds: [col1.collectionId, col2.collectionId],
      primaryCollectionId: col1.collectionId,
    },
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "live-paragraph",
          content: [{ type: "text", text: "Real PostgreSQL editor content" }],
        },
      ],
    },
  });
  const id = document.documentId;
  const client = new HttpEditorService(
    base,
    credential.bearerToken,
    contractFetch,
  );
  let session = new EditorSession(
    client,
    await client.load(id, "zh-CN", "project-airplm"),
  );
  const etag = session.snapshot.draft.etag;
  session.selectContext(col2.collectionId);
  assert.equal(session.snapshot.draft.etag, etag);
  session.change("Saved without revision", session.content());
  await session.save();
  assert.equal(
    query(`SELECT count(*) FROM document_revisions WHERE document_id='${id}'`),
    "0",
  );
  const competing = await client.load(id, "zh-CN");
  const latest = await client.save(
    id,
    "zh-CN",
    { ...session.draft, title: "Remote edit" },
    competing.draft.etag,
  );
  session.change("Local conflict input", session.content());
  await assert.rejects(session.save());
  assert.equal(session.draft.title, "Local conflict input");
  assert.equal(session.snapshot.draft.etag, competing.draft.etag);
  assert.notEqual(latest.etag, competing.draft.etag);
  session = new EditorSession(client, await client.load(id, "zh-CN"));
  session.change("Exact real review", session.content());
  await session.submit();
  assert.equal(
    query(`SELECT count(*) FROM document_revisions WHERE document_id='${id}'`),
    "1",
  );
  assert.equal(session.snapshot.editorial.value.reviewRevision, 1);
  session.change("Draft after review", session.content());
  await session.save();
  assert.equal(
    (await client.history(id, "zh-CN"))[0].title,
    "Exact real review",
  );
  await assert.rejects(
    new HttpEditorService(base, "invalid", contractFetch).load(id, "zh-CN"),
  );
  // P2-T006: Audience & Applicable product versions real persistence
  const pv = await create("/projects/project-airplm/versions", {
    key: "v1.0",
    name: "Version 1.0",
  });
  session.setAudience("Internal");
  session.addApplicableProductVersion(pv.versionId);
  await session.save();
  const refreshedDraft = await client.load(id, "zh-CN");
  assert.equal(refreshedDraft.draft.value.audience, "Internal");
  assert(
    refreshedDraft.draft.value.applicableProductVersionIds.includes(
      pv.versionId,
    ),
  );
  assert.equal(
    query(`SELECT count(*) FROM document_revisions WHERE document_id='${id}'`),
    "1",
  );
  // P2-T006: Atomic Collection membership update with If-Match concurrency precondition
  session = new EditorSession(client, refreshedDraft);
  // Save draft within the same session (rotates documents.metadata_version in PostgreSQL)
  session.setAudience("Public");
  await session.save();
  assert.equal(session.draft.audience, "Public");

  const col3 = await create(`/spaces/${space.spaceId}/collections`, {
    name: "Third occurrence",
  });
  // Membership update in the same session must succeed with the refreshed documentEtag
  await session.updateMembership({
    collectionIds: [col1.collectionId, col3.collectionId],
    primaryCollectionId: col3.collectionId,
  });
  assert.equal(
    query(
      `SELECT collection_id FROM collection_documents WHERE document_id='${id}' AND is_primary=true`,
    ),
    col3.collectionId,
  );
  assert.equal(
    query(
      `SELECT count(*) FROM collection_documents WHERE document_id='${id}' AND collection_id='${col2.collectionId}'`,
    ),
    "0",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM collection_documents WHERE document_id='${id}' AND collection_id='${col3.collectionId}'`,
    ),
    "1",
  );
  assert.equal(
    query(`SELECT count(*) FROM document_revisions WHERE document_id='${id}'`),
    "1",
  );
  // Stale ETag rejected with 412
  await assert.rejects(
    client.updateMembership(
      id,
      {
        collectionIds: [col1.collectionId],
        primaryCollectionId: col1.collectionId,
      },
      '"stale-etag"',
    ),
    (e) => e instanceof Error && "status" in e && e.status === 412,
  );
  // Remove primary membership unsets primaryCollectionId
  await session.removeCollectionMembership(col3.collectionId);
  assert.equal(
    query(
      `SELECT collection_id FROM collection_documents WHERE document_id='${id}' AND is_primary=true`,
    ),
    "",
  );
  console.log(
    "PASS: real client + PostgreSQL draft-only save, conflict retention, exact review target, later draft isolation, auth rejection, audience/version persistence, atomic membership ETag precondition",
  );
  // Same-origin local static server forwards API requests to the actual Core, preserving bearer auth.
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
  /** @type {string[]} */
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  const frontendAddress = frontend.address();
  assert(frontendAddress && typeof frontendAddress !== "string");
  await page.goto(
    `http://127.0.0.1:${frontendAddress.port}/#/project/airplm/documents?documentId=${id}`,
  );
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page
    .getByRole("textbox", { name: "文档正文" })
    .waitFor({ timeout: 10000 })
    .catch(async (error) => {
      console.error(
        "Browser diagnostics:",
        await page.locator("main").innerText(),
        errors,
      );
      throw error;
    });
  await page
    .getByRole("textbox", { name: "文档标题" })
    .fill("Browser saved title");
  await page.locator('.tiptap [data-block-id="live-paragraph"]').click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("New real browser block");
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="save-status"]')?.textContent ===
      "已保存",
  );
  const afterBrowser = await client.load(id, "zh-CN");
  assert.equal(afterBrowser.draft.value.title, "Browser saved title");
  assert.equal(afterBrowser.draft.value.body.content[0].id, "live-paragraph");
  assert.equal(afterBrowser.draft.value.body.content.length, 2);
  assert.notEqual(
    afterBrowser.draft.value.body.content[1].id,
    "live-paragraph",
  );
  assert.equal(
    query(`SELECT count(*) FROM document_revisions WHERE document_id='${id}'`),
    "1",
  );
  // P2-T007: actual offline/re-entry recovery, then real competing WorkingCopy writes.
  const title = page.getByRole("textbox", { name: "文档标题" });
  const savedStatus = () =>
    page.waitForFunction(
      () =>
        document.querySelector('[data-testid="save-status"]')?.textContent ===
        "已保存",
    );
  await title.fill("Debounced real autosave");
  await savedStatus();
  assert.equal(
    (await client.load(id, "zh-CN")).draft.value.title,
    "Debounced real autosave",
  );
  await page.context().setOffline(true);
  await title.fill("Offline local survives reload");
  await page.waitForFunction(() =>
    Object.values(localStorage).some((raw) =>
      raw.includes("Offline local survives reload"),
    ),
  );
  assert.equal(
    (await client.load(id, "zh-CN")).draft.value.title,
    "Debounced real autosave",
  );
  await page.context().setOffline(false);
  await page.getByText(/网络已恢复/).waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "保存草稿", exact: true })
      .isDisabled(),
    true,
  );
  page.once("dialog", (dialog) => dialog.accept());
  await page.reload();
  async function reconnect() {
    await page
      .getByRole("button", { name: "连接 Core API", exact: true })
      .click();
    await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
    await page.getByRole("button", { name: "连接并加载" }).click();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
  }
  await reconnect();
  await page.getByText(/发现本地未保存草稿/).waitFor();
  assert.equal(await title.inputValue(), "Debounced real autosave");
  await page.getByRole("button", { name: "恢复并比较", exact: true }).click();
  await page.getByText("● 服务器端最新草稿", { exact: true }).waitFor();
  assert.equal(await title.inputValue(), "Offline local survives reload");
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", {
      name: "已核对，用本地内容替换服务器草稿",
      exact: true,
    })
    .click();
  await savedStatus();
  assert.equal(
    (await client.load(id, "zh-CN")).draft.value.title,
    "Offline local survives reload",
  );
  assert.equal(
    await page.evaluate(
      () =>
        Object.keys(localStorage).filter((k) =>
          k.startsWith("docfabric:draft:v1:"),
        ).length,
    ),
    0,
  );
  const remote = await client.load(id, "zh-CN");
  await client.save(
    id,
    "zh-CN",
    {
      ...session.draft,
      expectedApprovedRevision: remote.draft.value.approvedRevision,
      title: "Competing real server draft",
    },
    remote.draft.etag,
  );
  await title.fill("Local conflict retained in browser");
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await page
    .getByRole("button", { name: "比较服务器草稿", exact: true })
    .waitFor();
  assert.equal(await title.inputValue(), "Local conflict retained in browser");
  assert.equal(
    await page
      .getByRole("button", { name: "用原基准重试保存", exact: true })
      .isDisabled(),
    true,
  );
  await page
    .getByRole("button", { name: "比较服务器草稿", exact: true })
    .click();
  await page.getByText("● 服务器端最新草稿", { exact: true }).waitFor();
  page.once("dialog", (dialog) => dialog.dismiss());
  await page
    .getByRole("button", { name: "重新加载服务器草稿", exact: true })
    .click();
  assert.equal(await title.inputValue(), "Local conflict retained in browser");
  await page.keyboard.press("Escape");
  // Approve the exact previously submitted Revision: null -> 1 changes the comparison basis.
  const editorial = (await client.load(id, "zh-CN")).editorial;
  await client.decide(
    id,
    "zh-CN",
    { action: "approve", revision: 1, expectedApprovedRevision: null },
    editorial.etag,
    crypto.randomUUID(),
  );
  await page
    .getByRole("button", { name: "比较服务器草稿", exact: true })
    .click();
  await page.getByText(/批准基准已变化/).waitFor();
  assert.equal(await page.locator(".comparison-grid").count(), 0);
  assert.equal(
    await page
      .getByRole("button", {
        name: "已核对，用本地内容替换服务器草稿",
        exact: true,
      })
      .count(),
    0,
  );
  assert.equal(await title.inputValue(), "Local conflict retained in browser");
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: "重新加载服务器草稿", exact: true })
    .click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await title.waitFor();
  assert.equal(await title.inputValue(), "Competing real server draft");
  assert.equal(
    query(`SELECT count(*) FROM document_revisions WHERE document_id='${id}'`),
    "1",
  );
  console.log(
    "PASS: P2-T007 real debounced autosave, offline cache/re-entry recovery, explicit same-basis replacement, 412 retention, cancel discard, approval null→1 blocks diff/write; no new Revision",
  );
  assert.equal(
    await page.getByText(/发现本地未保存草稿/).count(),
    0,
    "Explicit discard must not recreate a recovery cache",
  );

  // P2-T008: Real Core Exact Revision Review, Diff, Decisions, Draft Isolation & Concurrency
  const reviewDoc = await create(`/spaces/${space.spaceId}/documents`, {
    locale: "zh-CN",
    title: "SSO 统一身份认证与 SAML 规范",
    audience: "Customer",
    membership: { collectionIds: [], primaryCollectionId: null },
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "heading",
          id: "sso-h1",
          attrs: { level: 1 },
          content: [{ type: "text", text: "SSO 配置指南" }],
        },
        {
          type: "paragraph",
          id: "sso-p1",
          content: [{ type: "text", text: "初始版本正文说明" }],
        },
      ],
    },
  });
  const rDocId = reviewDoc.documentId;
  let rSession = new EditorSession(
    client,
    await client.load(rDocId, "zh-CN", "project-airplm"),
  );

  // 1. Submit Revision 1 and approve it (null -> 1)
  await rSession.submit();
  assert.equal(rSession.isInReview, true);
  assert.equal(rSession.reviewRevision, 1);
  assert.equal(rSession.approvedRevision, null);

  await rSession.approve("初始版本核准通过");
  assert.equal(rSession.isInReview, false);
  assert.equal(rSession.approvedRevision, 1);
  assert.equal(rSession.reviewRevision, null);

  // 2. WorkingCopy modification AFTER approval does NOT modify Revision 1
  rSession = new EditorSession(
    client,
    await client.load(rDocId, "zh-CN", "project-airplm"),
  );
  const tiptap = rSession.content();
  tiptap.content.push({
    type: "paragraph",
    attrs: { id: "sso-p2-added" },
    content: [{ type: "text", text: "新增段落" }],
  });
  rSession.change("SSO 配置指南 (草稿修改)", tiptap);
  await rSession.save();
  const rev1InDb = query(
    `SELECT title FROM document_revisions WHERE document_id='${rDocId}' AND revision_no=1`,
  );
  assert.equal(
    rev1InDb,
    "SSO 统一身份认证与 SAML 规范",
    "Post-approval WorkingCopy save must NEVER mutate frozen Revision 1",
  );
  const rev1FromApi = await client.getRevision(rDocId, "zh-CN", 1);
  assert(rev1FromApi);
  assert.equal(rev1FromApi.title, "SSO 统一身份认证与 SAML 规范");

  // 3. Submit Revision 2 for review
  await rSession.submit();
  assert.equal(rSession.isInReview, true);
  assert.equal(rSession.reviewRevision, 2);
  assert.equal(rSession.approvedRevision, 1);

  // 4. WorkingCopy save mid-review does NOT modify Revision 2
  rSession.change("审核期间作者继续编写草稿", rSession.content());
  await rSession.save();
  const rev2InDb = query(
    `SELECT title FROM document_revisions WHERE document_id='${rDocId}' AND revision_no=2`,
  );
  assert.equal(
    rev2InDb,
    "SSO 配置指南 (草稿修改)",
    "Subsequent draft edit during review must NEVER mutate frozen Revision 2",
  );
  const rev2FromApi = await client.getRevision(rDocId, "zh-CN", 2);
  assert(rev2FromApi);
  assert.equal(rev2FromApi.title, "SSO 配置指南 (草稿修改)");

  // 5. Stale ETag check on decision (412 Precondition Failed)
  await assert.rejects(
    client.decide(
      rDocId,
      "zh-CN",
      {
        action: "approve",
        revision: 2,
        expectedApprovedRevision: 1,
        reason: "Stale test",
      },
      '"stale-etag-token"',
      crypto.randomUUID(),
    ),
    (err) =>
      err instanceof Error &&
      "status" in err &&
      (err.status === 412 || err.status === 409),
  );

  // 6. Approve Revision 2: updates approvedRevision 1 -> 2, reviewRevision -> null
  await rSession.approve("安全审计通过，符合 SAML 2.0 规范");
  assert.equal(rSession.isInReview, false);
  assert.equal(rSession.approvedRevision, 2);
  assert.equal(rSession.reviewRevision, null);

  // 7. Verify Approval DOES NOT publish: no publication tables/events, approved_revision updated to 2
  const variantStatus = query(
    `SELECT approved_revision || '|' || coalesce(review_revision::text, 'null') FROM document_variants WHERE document_id='${rDocId}' AND locale='zh-CN'`,
  );
  assert.equal(
    variantStatus,
    "2|null",
    "Approval must advance approved_revision to 2 and clear review_revision",
  );
  const publicationTablesCount = query(
    "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND (tablename LIKE '%publication%' OR tablename='sites');",
  );
  assert.equal(
    publicationTablesCount,
    "0",
    "Core must never contain publication or site tables; approval does not publish",
  );

  // 8. Submit Revision 3, test return rejection on blank reason, then return with valid reason
  rSession = new EditorSession(
    client,
    await client.load(rDocId, "zh-CN", "project-airplm"),
  );
  rSession.change("SSO 规范 (Rev3 实验性修改)", rSession.content());
  await rSession.submit();
  assert.equal(rSession.isInReview, true);
  assert.equal(rSession.reviewRevision, 3);

  // Return decision with blank reason must be rejected
  await assert.rejects(
    rSession.returnReview("   "),
    (err) => err instanceof Error,
    "Return decision with blank reason must be rejected",
  );

  // Valid return transitions in_review -> draft, keeps approvedRevision 2
  await rSession.returnReview("时钟容差配置需要重新测试，请退回修改");
  assert.equal(rSession.isInReview, false);
  assert.equal(rSession.reviewRevision, null);
  assert.equal(
    rSession.approvedRevision,
    2,
    "Approved revision 2 must be retained as historical baseline after return",
  );

  const rEdAfterReturn = await client.getEditorial(rDocId, "zh-CN");
  assert(
    rEdAfterReturn.value.decisions.some(
      (/** @type {any} */ d) =>
        d.action === "return" &&
        d.revision === 3 &&
        d.reason === "时钟容差配置需要重新测试，请退回修改",
    ),
  );

  console.log(
    "PASS: P2-T008 real Core exact revisions, subsequent draft edits never mutate frozen revision, approval null->1->2 does not publish, return requires nonblank reason and retains approved basis, 412 on stale etag",
  );

  // P2-T009: Real Core & S3/RustFS Asset integration verification
  const v1Bytes = Buffer.from(
    "DocFabric Real Asset Version 1 Content",
  ).toString("base64");
  const createAssetRes = await contractFetch(
    base + "/projects/project-airplm/assets",
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        name: "system_architecture_diagram.png",
        mediaType: "image/png",
        content: v1Bytes,
        defaultAltText: "AirPLM 系统核心架构与微服务交互流图",
      }),
    },
  );
  assert.equal(createAssetRes.status, 201);
  const createdAsset = await createAssetRes.json();
  const assetEtag = createAssetRes.headers.get("ETag");
  assert(createdAsset.assetId);
  assert.equal(createdAsset.currentVersion, 1);
  assert.equal(
    createdAsset.defaultAltText,
    "AirPLM 系统核心架构与微服务交互流图",
  );
  assert(assetEtag);

  // Read asset representation
  const getAssetRes = await contractFetch(
    base + `/assets/${createdAsset.assetId}`,
    {
      headers: auth,
    },
  );
  assert.equal(getAssetRes.status, 200);
  const fetchedAsset = await getAssetRes.json();
  assert.equal(fetchedAsset.currentVersion, 1);

  // Stale ETag rejected with 412
  const staleUpdateRes = await contractFetch(
    base + `/assets/${createdAsset.assetId}`,
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": '"stale-etag-value"' },
      body: JSON.stringify({
        defaultAltText: "并发冲突测试说明",
      }),
    },
  );
  assert.equal(staleUpdateRes.status, 412);

  // Valid update with If-Match rotates ETag
  const validUpdateRes = await contractFetch(
    base + `/assets/${createdAsset.assetId}`,
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": assetEtag },
      body: JSON.stringify({
        defaultAltText: "更新后的架构图默认说明",
      }),
    },
  );
  assert.equal(validUpdateRes.status, 200);
  const updatedAsset = await validUpdateRes.json();
  assert.equal(updatedAsset.defaultAltText, "更新后的架构图默认说明");

  // Replace asset content (generates immutable version 2)
  const v2Bytes = Buffer.from(
    "DocFabric Real Asset Version 2 Replacement Content",
  ).toString("base64");
  const replaceAssetRes = await contractFetch(
    base + `/assets/${createdAsset.assetId}/versions`,
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        mediaType: "image/png",
        content: v2Bytes,
      }),
    },
  );
  assert.equal(replaceAssetRes.status, 201);
  const v2Version = await replaceAssetRes.json();
  assert.equal(v2Version.version, 2);

  // List versions shows v1 and v2
  const listVersionsRes = await contractFetch(
    base + `/assets/${createdAsset.assetId}/versions`,
    {
      headers: auth,
    },
  );
  assert.equal(listVersionsRes.status, 200);
  const versionsList = await listVersionsRes.json();
  assert.equal(versionsList.items.length, 2);
  assert.equal(versionsList.items[0].version, 1);
  assert.equal(versionsList.items[1].version, 2);

  // Read v1 and v2 content bytes, proving v1 was preserved and never overwritten
  const v1ContentRes = await contractFetch(
    base + `/assets/${createdAsset.assetId}/versions/1/content`,
    {
      headers: auth,
    },
  );
  assert.equal(v1ContentRes.status, 200);
  const v1Content = await v1ContentRes.json();
  assert.equal(v1Content.content, v1Bytes);

  const v2ContentRes = await contractFetch(
    base + `/assets/${createdAsset.assetId}/versions/2/content`,
    {
      headers: auth,
    },
  );
  assert.equal(v2ContentRes.status, 200);
  const v2Content = await v2ContentRes.json();
  assert.equal(v2Content.content, v2Bytes);
  assert.notEqual(v1Content.content, v2Content.content);

  // List assets includes the created asset
  const listAssetsRes = await contractFetch(
    base + "/projects/project-airplm/assets",
    {
      headers: auth,
    },
  );
  assert.equal(listAssetsRes.status, 200);
  const assetsList = await listAssetsRes.json();
  assert(
    assetsList.items.some(
      (/** @type {{assetId: string, currentVersion: number}} */ a) =>
        a.assetId === createdAsset.assetId && a.currentVersion === 2,
    ),
  );

  console.log(
    "PASS: P2-T009 real Core & S3/RustFS asset create, get, 412 stale, update with ETag, replace immutable v2, read v1/v2 bytes preserved",
  );

  // P2-T010: Real Core Snippet lifecycle — independent WorkingCopy, exact
  // immutable revisions, one-time explicit approval, reverse reference lookup
  // and consumer-draft-only explicit upgrade
  /** @param {Response} response */
  const etagOf = (response) => {
    const value = response.headers.get("ETag");
    assert(value, "strong ETag expected");
    return value;
  };
  const snippetBodyV1 = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "snp-real-v1",
        content: [
          { type: "text", text: "企业安全基线 v1：敏感操作须二次授权" },
        ],
      },
    ],
  };
  const createSnippetRes = await contractFetch(
    base + "/projects/project-airplm/snippets",
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        name: "企业安全与合规提示（真实 Core）",
        locale: "zh-CN",
        body: snippetBodyV1,
      }),
    },
  );
  assert.equal(createSnippetRes.status, 201);
  const createdSnippet = await createSnippetRes.json();
  const realSnippetId = createdSnippet.snippetId;
  assert(realSnippetId);
  assert.equal(createdSnippet.lifecycle, "active");
  assert.equal(createdSnippet.projectId, "project-airplm");
  let snippetIdentityEtag = etagOf(createSnippetRes);
  assert(snippetIdentityEtag);

  /** @param {{method?: string, headers?: Record<string,string>, body?: any}} [init] */
  const snippetDraft = async (init = {}) =>
    contractFetch(base + `/snippets/${realSnippetId}/draft?locale=zh-CN`, {
      headers: { ...auth, ...init.headers },
      method: init.method,
      body: init.body ? JSON.stringify(init.body) : undefined,
    });

  // Fresh Snippet has a WorkingCopy with no approved revision
  const freshDraftRes = await snippetDraft();
  assert.equal(freshDraftRes.status, 200);
  const freshDraft = await freshDraftRes.json();
  assert.equal(freshDraft.approvedRevision, null);
  const firstDraftEtag = etagOf(freshDraftRes);

  // Unopened Locale stays 404 — never synthesized (ADR-018)
  const missingLocale = await contractFetch(
    base + `/snippets/${realSnippetId}/draft?locale=en-US`,
    { headers: auth },
  );
  assert.equal(missingLocale.status, 404);

  // Save replaces only that draft and rotates the actor-bound token
  const snippetBodyV2 = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "snp-real-v2",
        content: [
          {
            type: "text",
            text: "企业安全基线 v2：批量权限变更与数据导出前须 2FA",
          },
        ],
      },
    ],
  };
  const saveDraftRes = await snippetDraft({
    method: "PUT",
    headers: { "If-Match": firstDraftEtag },
    body: { body: snippetBodyV2, expectedApprovedRevision: null },
  });
  assert.equal(saveDraftRes.status, 200);
  const savedDraft = await saveDraftRes.json();
  const savedDraftEtag = etagOf(saveDraftRes);
  assert.notEqual(savedDraftEtag, firstDraftEtag);

  // Stale If-Match → 412 without mutation
  const staleSave = await snippetDraft({
    method: "PUT",
    headers: { "If-Match": firstDraftEtag },
    body: { body: snippetBodyV1, expectedApprovedRevision: null },
  });
  assert.equal(staleSave.status, 412);

  // Freeze the saved draft into exact immutable revision 1 (not an approval)
  const freezeRes = await contractFetch(
    base + `/snippets/${realSnippetId}/revisions?locale=zh-CN`,
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        expectedWorkingCopyVersion: savedDraft.workingCopyVersion,
        expectedApprovedRevision: null,
      }),
    },
  );
  assert.equal(freezeRes.status, 201);
  const revision1 = await freezeRes.json();
  assert.equal(revision1.revision, 1);
  assert.equal(revision1.approvedAt, null);
  assert.equal(revision1.approvedBy, null);

  // Draft save and revision freeze already rotated the identity generation
  // (ADR-018); the creation ETag is stale and must be re-read before approval.
  const identityBeforeV1 = await contractFetch(
    base + `/snippets/${realSnippetId}`,
    { headers: auth },
  );
  assert.equal(identityBeforeV1.status, 200);
  assert.notEqual(etagOf(identityBeforeV1), snippetIdentityEtag);
  const staleCreationApprove = await contractFetch(
    base + `/snippets/${realSnippetId}/revisions/1/approve?locale=zh-CN`,
    {
      method: "POST",
      headers: {
        ...auth,
        "If-Match": snippetIdentityEtag,
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify({ expectedApprovedRevision: null }),
    },
  );
  assert.equal(staleCreationApprove.status, 412);
  snippetIdentityEtag = etagOf(identityBeforeV1);

  // Explicit approval selects the exact revision under current identity If-Match
  const approveRes = await contractFetch(
    base + `/snippets/${realSnippetId}/revisions/1/approve?locale=zh-CN`,
    {
      method: "POST",
      headers: {
        ...auth,
        "If-Match": snippetIdentityEtag,
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify({ expectedApprovedRevision: null }),
    },
  );
  assert.equal(approveRes.status, 200);
  const approved1 = await approveRes.json();
  assert(approved1.approvedAt);
  assert(approved1.approvedBy);

  // Approval rotates identity generation and moves the per-Locale pointer
  const identityAfterApprove = await contractFetch(
    base + `/snippets/${realSnippetId}`,
    { headers: auth },
  );
  assert.equal(identityAfterApprove.status, 200);
  snippetIdentityEtag = etagOf(identityAfterApprove);
  assert.notEqual(snippetIdentityEtag, etagOf(createSnippetRes));
  const pointerDraft = await (await snippetDraft()).json();
  assert.equal(pointerDraft.approvedRevision, 1);

  // Re-approval of the already approved exact revision under a new key → 409
  const reapprove = await contractFetch(
    base + `/snippets/${realSnippetId}/revisions/1/approve?locale=zh-CN`,
    {
      method: "POST",
      headers: {
        ...auth,
        "If-Match": snippetIdentityEtag,
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify({ expectedApprovedRevision: 1 }),
    },
  );
  assert.equal(reapprove.status, 409);

  // Stale identity If-Match on approval → 412
  const staleApprove = await contractFetch(
    base + `/snippets/${realSnippetId}/revisions/1/approve?locale=zh-CN`,
    {
      method: "POST",
      headers: {
        ...auth,
        "If-Match": etagOf(createSnippetRes),
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify({ expectedApprovedRevision: 1 }),
    },
  );
  assert.equal(staleApprove.status, 412);

  // Consumer document pins the exact approved revision 1 at creation
  const consumerBodyV1 = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "consumer-intro",
        content: [{ type: "text", text: "消费者文档正文" }],
      },
      {
        type: "snippetRef",
        id: "consumer-snp",
        attrs: { snippetId: realSnippetId, revision: 1 },
      },
    ],
  };
  const consumerDoc = await create(`/spaces/${space.spaceId}/documents`, {
    locale: "zh-CN",
    title: "Snippet consumer real",
    audience: "Customer",
    membership: { collectionIds: [], primaryCollectionId: null },
    body: consumerBodyV1,
  });

  /** SaveWorkingCopy payload from a WorkingCopy representation with a replacement body. */
  const consumerSave = (
    /** @type {any} */ workingCopy,
    /** @type {any} */ body,
  ) => ({
    title: workingCopy.title,
    audience: workingCopy.audience,
    applicableProductVersionIds: workingCopy.applicableProductVersionIds,
    body,
    expectedApprovedRevision: workingCopy.approvedRevision,
  });
  /** @param {{method?: string, headers?: Record<string,string>, body?: any}} [init] */
  const consumerDraft = async (init = {}) =>
    contractFetch(
      base + `/documents/${consumerDoc.documentId}/draft?locale=zh-CN`,
      {
        headers: { ...auth, ...init.headers },
        method: init.method,
        body: init.body ? JSON.stringify(init.body) : undefined,
      },
    );

  // Approve a newer Snippet revision 2; the consumer draft must NOT move
  const basisDraftRes = await snippetDraft();
  const saveV3Res = await snippetDraft({
    method: "PUT",
    headers: { "If-Match": etagOf(basisDraftRes) },
    body: {
      body: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "paragraph",
            id: "snp-real-v3",
            content: [
              { type: "text", text: "企业安全基线 v3：追加风控预警条款" },
            ],
          },
        ],
      },
      expectedApprovedRevision: 1,
    },
  });
  assert.equal(saveV3Res.status, 200);
  const draftV3 = await saveV3Res.json();
  const freezeV2Res = await contractFetch(
    base + `/snippets/${realSnippetId}/revisions?locale=zh-CN`,
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        expectedWorkingCopyVersion: draftV3.workingCopyVersion,
        expectedApprovedRevision: 1,
      }),
    },
  );
  assert.equal(freezeV2Res.status, 201);
  const revision2 = await freezeV2Res.json();
  assert.equal(revision2.revision, 2);
  // Draft save and revision freeze rotate the identity generation; re-read it.
  const identityBeforeV2 = await contractFetch(
    base + `/snippets/${realSnippetId}`,
    { headers: auth },
  );
  const approveV2Res = await contractFetch(
    base + `/snippets/${realSnippetId}/revisions/2/approve?locale=zh-CN`,
    {
      method: "POST",
      headers: {
        ...auth,
        "If-Match": etagOf(identityBeforeV2),
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify({ expectedApprovedRevision: 1 }),
    },
  );
  assert.equal(approveV2Res.status, 200);
  const consumerStillPinned = await (await consumerDraft()).json();
  const consumerRef = consumerStillPinned.body.content.find(
    (/** @type {{type: string}} */ n) => n.type === "snippetRef",
  );
  assert.equal(consumerRef.attrs.revision, 1, "no silent consumer upgrade");

  // Explicit upgrade rewrites only the consumer WorkingCopy (conditional PUT)
  const consumerCurrentRes = await consumerDraft();
  const upgradeBody = {
    ...consumerStillPinned.body,
    content: consumerStillPinned.body.content.map(
      (/** @type {{type: string, attrs?: any}} */ n) =>
        n.type === "snippetRef"
          ? { ...n, attrs: { ...n.attrs, revision: 2 } }
          : n,
    ),
  };
  const upgradeRes = await consumerDraft({
    method: "PUT",
    headers: { "If-Match": etagOf(consumerCurrentRes) },
    body: consumerSave(consumerStillPinned, upgradeBody),
  });
  assert.equal(upgradeRes.status, 200);
  const upgradedDraft = await upgradeRes.json();
  const upgradedRef = upgradedDraft.body.content.find(
    (/** @type {{type: string}} */ n) => n.type === "snippetRef",
  );
  assert.equal(upgradedRef.attrs.revision, 2);

  // Referencing a nonexistent or unapproved revision is 422 at /body
  const invalidRefBody = {
    ...upgradedDraft.body,
    content: upgradedDraft.body.content.map(
      (/** @type {{type: string, attrs?: any}} */ n) =>
        n.type === "snippetRef"
          ? { ...n, attrs: { ...n.attrs, revision: 99 } }
          : n,
    ),
  };
  const invalidRef = await consumerDraft({
    method: "PUT",
    headers: { "If-Match": etagOf(upgradeRes) },
    body: consumerSave(upgradedDraft, invalidRefBody),
  });
  assert.equal(invalidRef.status, 422);

  // Freeze (but do not approve) revision 3; referencing it stays 422
  const saveV4Res = await snippetDraft({
    method: "PUT",
    headers: {
      "If-Match": etagOf(await snippetDraft()),
    },
    body: {
      body: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "paragraph",
            id: "snp-real-v4",
            content: [{ type: "text", text: "企业安全基线草稿（未批准）" }],
          },
        ],
      },
      expectedApprovedRevision: 2,
    },
  });
  assert.equal(saveV4Res.status, 200);
  const draftV4 = await saveV4Res.json();
  const freezeV3Res = await contractFetch(
    base + `/snippets/${realSnippetId}/revisions?locale=zh-CN`,
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        expectedWorkingCopyVersion: draftV4.workingCopyVersion,
        expectedApprovedRevision: 2,
      }),
    },
  );
  assert.equal(freezeV3Res.status, 201);
  assert.equal((await freezeV3Res.json()).revision, 3);
  const unapprovedRef = await consumerDraft({
    method: "PUT",
    headers: { "If-Match": etagOf(upgradeRes) },
    body: consumerSave(upgradedDraft, {
      ...invalidRefBody,
      content: invalidRefBody.content.map(
        (/** @type {{type: string, attrs?: any}} */ n) =>
          n.type === "snippetRef"
            ? { ...n, attrs: { ...n.attrs, revision: 3 } }
            : n,
      ),
    }),
  });
  assert.equal(unapprovedRef.status, 422);

  // Reverse lookup exposes exact occurrences; consumer revision null for WorkingCopy
  const refsRes = await contractFetch(
    base + `/snippets/${realSnippetId}/references`,
    { headers: auth },
  );
  assert.equal(refsRes.status, 200);
  const referenceList = await refsRes.json();
  const occurrence = referenceList.items.find(
    (/** @type {{documentId: string}} */ r) =>
      r.documentId === consumerDoc.documentId,
  );
  assert(occurrence, "consumer occurrence listed");
  assert.equal(occurrence.source, "working_copy");
  assert.equal(occurrence.revision, null);
  assert.equal(occurrence.snippetRevision, 2);
  assert.equal(occurrence.blockId, "consumer-snp");

  // Viewer role cannot create Snippets (library admission, ADR-010/018).
  // Promote a spare administrator first: the last-administrator guard rejects
  // demoting the sole project admin via raw SQL.
  query(
    "INSERT INTO users(id,display_name) VALUES('snippet-spare-admin','Snippet spare administrator'); INSERT INTO organization_memberships VALUES('editor-org','snippet-spare-admin','administrator'); INSERT INTO project_memberships VALUES('project-airplm','snippet-spare-admin','administrator'); UPDATE project_memberships SET role='viewer' WHERE project_id='project-airplm' AND user_id='editor-user';",
  );
  const viewerCreateSnippet = await contractFetch(
    base + "/projects/project-airplm/snippets",
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        name: "viewer forbidden snippet",
        locale: "zh-CN",
        body: snippetBodyV1,
      }),
    },
  );
  assert.equal(viewerCreateSnippet.status, 403);
  query(
    "UPDATE project_memberships SET role='administrator' WHERE project_id='project-airplm' AND user_id='editor-user';",
  );

  // Archive is one-way; draft writes freeze while approved reference reads stay valid
  const identityBeforeArchive = await contractFetch(
    base + `/snippets/${realSnippetId}`,
    { headers: auth },
  );
  const archiveSnippetRes = await contractFetch(
    base + `/snippets/${realSnippetId}/archive`,
    {
      method: "POST",
      headers: {
        ...auth,
        "If-Match": etagOf(identityBeforeArchive),
        "Idempotency-Key": crypto.randomUUID(),
      },
    },
  );
  assert.equal(archiveSnippetRes.status, 200);
  assert.equal((await archiveSnippetRes.json()).lifecycle, "archived");
  const frozenSnippetSave = await snippetDraft({
    method: "PUT",
    headers: { "If-Match": etagOf(await snippetDraft()) },
    body: {
      body: snippetBodyV2,
      expectedApprovedRevision: 2,
    },
  });
  assert.equal(frozenSnippetSave.status, 409);

  // Consumer referencing the archived Snippet's approved revision 2 stays valid
  const consumerAfterArchive = await consumerDraft();
  const keepRes = await consumerDraft({
    method: "PUT",
    headers: { "If-Match": etagOf(consumerAfterArchive) },
    body: consumerSave(await consumerAfterArchive.clone().json(), upgradeBody),
  });
  assert.equal(keepRes.status, 200);

  console.log(
    "PASS: P2-T010 real Core snippet draft/ETag rotation, 412/409 guards, exact revision freeze+approve, no silent consumer upgrade, explicit upgrade, 422 invalid/unapproved refs, reverse lookup, viewer 403, archive freeze with references intact",
  );

  // P2-T011: Real Core product versions & project settings — registry
  // visibility, per-Project key uniqueness, idempotent replay, If-Match
  // preconditions, the one-way status machine, default-pointer eligibility
  // and the frozen archived terminal (ADR-013)
  const versionRegistryRes = await contractFetch(
    base + "/projects/project-airplm/versions?limit=100",
    { headers: { Authorization: auth.Authorization } },
  );
  assert.equal(versionRegistryRes.status, 200);
  /** @type {{ items: { key: string; versionId: string; status: string }[] }} */
  const versionRegistry = await versionRegistryRes.json();
  assert(
    versionRegistry.items.some((v) => v.key === "v1.0"),
    "registry exposes the P2-T006 version",
  );
  const managedVersion = await create("/projects/project-airplm/versions", {
    key: "v9.9",
    name: "P2-T011 治理验证版",
  });
  assert.equal(managedVersion.status, "active");
  const v99Get = await contractFetch(
    base + `/versions/${managedVersion.versionId}`,
    { headers: { Authorization: auth.Authorization } },
  );
  assert.equal(v99Get.status, 200);
  const v99Etag1 = etagOf(v99Get);
  // Duplicate key in the same Project is 409 VERSION_KEY_EXISTS
  const duplicateKeyRes = await contractFetch(
    base + "/projects/project-airplm/versions",
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ key: "v9.9", name: "同项目重复 key" }),
    },
  );
  assert.equal(duplicateKeyRes.status, 409);
  assert.equal((await duplicateKeyRes.json()).code, "VERSION_KEY_EXISTS");
  // Exact idempotent replay returns the identical version; a changed body is rejected
  const replayKey = crypto.randomUUID();
  const replayBody = JSON.stringify({ key: "v9.8", name: "幂等重放版" });
  const replayRes1 = await contractFetch(
    base + "/projects/project-airplm/versions",
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": replayKey },
      body: replayBody,
    },
  );
  assert.equal(replayRes1.status, 201);
  const replayVersion = await replayRes1.json();
  const replayRes2 = await contractFetch(
    base + "/projects/project-airplm/versions",
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": replayKey },
      body: replayBody,
    },
  );
  assert.equal(replayRes2.status, 201);
  assert.equal((await replayRes2.json()).versionId, replayVersion.versionId);
  const replayConflict = await contractFetch(
    base + "/projects/project-airplm/versions",
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": replayKey },
      body: JSON.stringify({ key: "v9.8", name: "换体重放" }),
    },
  );
  assert.equal(replayConflict.status, 409);
  // Missing If-Match is 428 (raw fetch: the contract validator correctly
  // refuses to even send a PATCH without the required if-match header)
  const noPrecondition = await fetch(
    base + `/versions/${managedVersion.versionId}`,
    {
      method: "PATCH",
      headers: { ...auth },
      body: JSON.stringify({ name: "无条件改名" }),
    },
  );
  assert.equal(noPrecondition.status, 428);
  const renameRes = await contractFetch(
    base + `/versions/${managedVersion.versionId}`,
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": v99Etag1 },
      body: JSON.stringify({ name: "P2-T011 维护中版本" }),
    },
  );
  assert.equal(renameRes.status, 200);
  const v99Etag2 = etagOf(renameRes);
  assert.notEqual(v99Etag2, v99Etag1);
  const staleRename = await contractFetch(
    base + `/versions/${managedVersion.versionId}`,
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": v99Etag1 },
      body: JSON.stringify({ name: "过期改名" }),
    },
  );
  assert.equal(staleRename.status, 412);
  // active→maintenance advances; maintenance→active is 422 /status; the
  // same-status write is a 200 no-op that still rotates the token
  const advanceRes = await contractFetch(
    base + `/versions/${managedVersion.versionId}`,
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": v99Etag2 },
      body: JSON.stringify({ status: "maintenance" }),
    },
  );
  assert.equal(advanceRes.status, 200);
  assert.equal((await advanceRes.json()).status, "maintenance");
  const v99Etag3 = etagOf(advanceRes);
  const reverseRes = await contractFetch(
    base + `/versions/${managedVersion.versionId}`,
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": v99Etag3 },
      body: JSON.stringify({ status: "active" }),
    },
  );
  assert.equal(reverseRes.status, 422);
  assert.equal((await reverseRes.json()).errors[0].pointer, "/status");
  const noopRes = await contractFetch(
    base + `/versions/${managedVersion.versionId}`,
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": v99Etag3 },
      body: JSON.stringify({ status: "maintenance" }),
    },
  );
  assert.equal(noopRes.status, 200);
  const v99Etag4 = etagOf(noopRes);
  assert.notEqual(v99Etag4, v99Etag3);
  // Switching the Project default moves only the Project pointer: the
  // version ETag is untouched and existing applicability is never rewritten
  const projectGet = await contractFetch(base + "/projects/project-airplm", {
    headers: { Authorization: auth.Authorization },
  });
  assert.equal(projectGet.status, 200);
  const setDefaultRes = await contractFetch(base + "/projects/project-airplm", {
    method: "PATCH",
    headers: { ...auth, "If-Match": etagOf(projectGet) },
    body: JSON.stringify({
      defaultProductVersionId: managedVersion.versionId,
    }),
  });
  assert.equal(setDefaultRes.status, 200);
  assert.equal(
    (await setDefaultRes.json()).defaultProductVersionId,
    managedVersion.versionId,
  );
  const setDefaultEtag = etagOf(setDefaultRes);
  const afterDefaultGet = await contractFetch(
    base + `/versions/${managedVersion.versionId}`,
    { headers: { Authorization: auth.Authorization } },
  );
  assert.equal(etagOf(afterDefaultGet), v99Etag4);
  assert.equal(
    query(
      `SELECT count(*) FROM document_working_copies WHERE document_id='${id}' AND applicable_product_version_ids ? '${managedVersion.versionId}'`,
    ),
    "0",
  );
  // Archiving the current default is 422 /status without any mutation
  const archiveDefaultRes = await contractFetch(
    base + `/versions/${managedVersion.versionId}`,
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": v99Etag4 },
      body: JSON.stringify({ status: "archived" }),
    },
  );
  assert.equal(archiveDefaultRes.status, 422);
  assert.equal((await archiveDefaultRes.json()).errors[0].pointer, "/status");
  // Direct active→archived is allowed for a non-default version; archived
  // versions reject every write (409 ARCHIVED) but stay readable
  const directTarget = await create("/projects/project-airplm/versions", {
    key: "v9.7",
    name: "直接归档版",
  });
  const directGet = await contractFetch(
    base + `/versions/${directTarget.versionId}`,
    { headers: { Authorization: auth.Authorization } },
  );
  const directArchive = await contractFetch(
    base + `/versions/${directTarget.versionId}`,
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": etagOf(directGet) },
      body: JSON.stringify({ status: "archived" }),
    },
  );
  assert.equal(directArchive.status, 200);
  const frozenWrite = await contractFetch(
    base + `/versions/${directTarget.versionId}`,
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": etagOf(directArchive) },
      body: JSON.stringify({ name: "唤醒尝试" }),
    },
  );
  assert.equal(frozenWrite.status, 409);
  assert.equal((await frozenWrite.json()).code, "ARCHIVED");
  const frozenRead = await contractFetch(
    base + `/versions/${directTarget.versionId}`,
    { headers: { Authorization: auth.Authorization } },
  );
  assert.equal(frozenRead.status, 200);
  assert.equal((await frozenRead.json()).status, "archived");
  // An archived version can never become the default (422)
  const archivedDefaultRes = await contractFetch(
    base + "/projects/project-airplm",
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": setDefaultEtag },
      body: JSON.stringify({ defaultProductVersionId: directTarget.versionId }),
    },
  );
  assert.equal(archivedDefaultRes.status, 422);
  assert.equal(
    (await archivedDefaultRes.json()).errors[0].pointer,
    "/defaultProductVersionId",
  );
  // Clearing the default first releases the guard, then archiving succeeds
  const clearDefault = await contractFetch(base + "/projects/project-airplm", {
    method: "PATCH",
    headers: { ...auth, "If-Match": setDefaultEtag },
    body: JSON.stringify({ defaultProductVersionId: null }),
  });
  assert.equal(clearDefault.status, 200);
  assert.equal((await clearDefault.json()).defaultProductVersionId, null);
  const archiveNow = await contractFetch(
    base + `/versions/${managedVersion.versionId}`,
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": v99Etag4 },
      body: JSON.stringify({ status: "archived" }),
    },
  );
  assert.equal(archiveNow.status, 200);
  assert.equal((await archiveNow.json()).status, "archived");
  console.log(
    "PASS: P2-T011 real Core version registry — key uniqueness 409, idempotent replay, 428/412 preconditions, one-way status machine with 422 reverse, default switch without version token rotation or applicability rewrite, archived default guard, frozen archived terminal",
  );

  // Remount the editor with a clean session before the archive action: an
  // in-flight operation from the review journey can leave the archive button
  // blocked, which is unrelated to archive semantics.
  // A cached draft from the offline-recovery journey would leave the fresh
  // session blocked; clear it so this archive assertion measures editorial
  // state, not recovery state.
  await page.evaluate(() => localStorage.clear());
  await page.goto("about:blank");
  await page.goto(
    `http://127.0.0.1:${frontendAddress.port}/#/project/airplm/documents?documentId=${id}`,
  );
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .waitFor({ timeout: 10000 });
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page
    .getByRole("textbox", { name: "文档正文" })
    .waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "归档", exact: true }).click();
  await page.getByRole("button", { name: "确认归档", exact: true }).click();
  await page.getByText(/文档、空间或项目已冻结/).waitFor();
  await assert.rejects(
    client.save(id, "zh-CN", session.draft, afterBrowser.draft.etag),
  );
  // P2-T011 UI: the real browser drives the version registry and the
  // project settings page against the connected Core API
  await page.goto(
    `http://127.0.0.1:${frontendAddress.port}/#/project/airplm/versions`,
  );
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page
    .getByRole("heading", { name: "产品版本管理" })
    .waitFor({ timeout: 10000 });
  await page.getByRole("row", { name: /v9\.9/ }).waitFor();
  const uiVersionKey = `v${Date.now().toString(36)}`;
  await page.getByRole("button", { name: "新建产品版本" }).click();
  await page.getByRole("dialog", { name: "新建产品版本" }).waitFor();
  await page.getByLabel(/版本标识/).fill(uiVersionKey);
  await page.getByLabel(/显示名称/).fill("浏览器 UI 集成版");
  await page.getByRole("button", { name: "确认创建" }).click();
  await page.getByText(`产品版本 ${uiVersionKey} 已创建`).waitFor();
  // The duplicate key surfaces the contract problem code as an inline error
  await page.getByRole("button", { name: "新建产品版本" }).click();
  await page.getByRole("dialog", { name: "新建产品版本" }).waitFor();
  await page.getByLabel(/版本标识/).fill(uiVersionKey);
  await page.getByLabel(/显示名称/).fill("重复 key");
  await page.getByRole("button", { name: "确认创建" }).click();
  await page.getByText(/版本标识已存在/).waitFor();
  await page.keyboard.press("Escape");
  await page
    .getByRole("dialog", { name: "新建产品版本" })
    .waitFor({ state: "hidden" });
  // Promote the fresh version to the Project default through updateProject
  await page
    .getByRole("row", { name: new RegExp(uiVersionKey) })
    .getByRole("button", { name: "设为默认" })
    .click();
  await page.getByText(`默认产品版本已切换为 ${uiVersionKey}`).waitFor();
  assert.equal(
    query(
      "SELECT key FROM project_versions WHERE id=(SELECT default_product_version_id FROM projects WHERE id='project-airplm')",
    ),
    uiVersionKey,
  );
  // Project settings: dirty indicator, cancel restores the server state,
  // save PATCHes only the changed default under If-Match
  await page.goto(
    `http://127.0.0.1:${frontendAddress.port}/#/project/airplm/settings`,
  );
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page
    .getByRole("heading", { name: "项目设置" })
    .waitFor({ timeout: 10000 });
  const v10 = versionRegistry.items.find((v) => v.key === "v1.0");
  assert(v10);
  await page
    .getByLabel("切换默认产品版本")
    .selectOption({ value: v10.versionId });
  await page.getByText("未保存的更改").waitFor();
  await page.getByRole("button", { name: "取消" }).click();
  await page.getByText("未保存的更改").waitFor({ state: "hidden" });
  await page
    .getByLabel("切换默认产品版本")
    .selectOption({ value: v10.versionId });
  await page.getByText("未保存的更改").waitFor();
  await page.getByRole("button", { name: "保存更改" }).click();
  await page.getByText("项目设置已保存").waitFor();
  assert.equal(
    query(
      "SELECT default_product_version_id FROM projects WHERE id='project-airplm'",
    ),
    v10.versionId,
  );
  assert.equal(
    query("SELECT name FROM projects WHERE id='project-airplm'"),
    "AirPLM",
  );
  // The danger-zone confirmation requires the exact project name and never
  // archives on cancel
  await page.getByRole("button", { name: "归档此项目..." }).click();
  await page.getByRole("dialog", { name: "归档项目 AirPLM" }).waitFor();
  assert.equal(
    await page.getByRole("button", { name: "确认归档" }).isDisabled(),
    true,
  );
  await page.getByPlaceholder("AirPLM").fill("AirPLM");
  assert.equal(
    await page.getByRole("button", { name: "确认归档" }).isDisabled(),
    false,
  );
  await page
    .getByRole("dialog", { name: "归档项目 AirPLM" })
    .getByRole("button", { name: "取消" })
    .click();
  assert.equal(
    query("SELECT lifecycle FROM projects WHERE id='project-airplm'"),
    "active",
  );
  console.log(
    "PASS: P2-T011 real browser — version create, duplicate-key 409 inline error, default promotion, settings dirty/cancel/save round-trip, archive confirmation gated by exact name",
  );
  // P2-T012: Real Core effective permissions — server-derived synthesis per
  // scope, explicit action checks, direct grants + mode switches through
  // updatePermissions (If-Match/generation), last-administrator protection,
  // and the truthful server 403 for a demoted principal in the same page.
  const permSpace = await create("/projects/project-airplm/spaces", {
    name: "Perms Scope Space",
  });
  const permDoc = await create(`/spaces/${permSpace.spaceId}/documents`, {
    locale: "zh-CN",
    title: "Perms custom document",
    audience: "Internal",
    membership: { collectionIds: [], primaryCollectionId: null },
    body: { schema: "kdoc", version: 1, type: "document", content: [] },
  });
  const permScopeSpace = `?spaceId=${permSpace.spaceId}`;
  const permScopeDoc = `?documentId=${permDoc.documentId}`;
  /** @param {string} scopeQuery */
  const permUrl = (scopeQuery) =>
    `${base}/projects/project-airplm/permissions${scopeQuery}`;
  /** @param {string} [scopeQuery] */
  const permGet = async (scopeQuery = "") => {
    const response = await contractFetch(permUrl(scopeQuery), {
      headers: { ...auth },
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  /** @param {string} [scopeQuery] @returns {Promise<string>} */
  const permEtag = async (scopeQuery = "") => {
    const response = await contractFetch(permUrl(scopeQuery), {
      headers: { ...auth },
    });
    const etag = response.headers.get("ETag");
    assert(etag, "permission views always carry a strong ETag");
    return etag;
  };
  /** @param {string} scopeQuery @param {string} ifMatch @param {unknown} body */
  const permPut = (scopeQuery, ifMatch, body) =>
    contractFetch(permUrl(scopeQuery), {
      method: "PUT",
      headers: { ...auth, "If-Match": ifMatch },
      body: JSON.stringify(body),
    });
  // Project scope: the administrator's own synthesis carries the full matrix
  // plus the administrator-only publishing actions — and only his own source.
  const projectPerms = await permGet();
  assert.equal(projectPerms.principalId, "editor-user");
  assert.equal(projectPerms.spaceId, null);
  assert.equal(projectPerms.documentId, null);
  assert.deepEqual(projectPerms.actions, [
    "activate",
    "approve",
    "build",
    "edit",
    "manage_permissions",
    "manage_project",
    "read",
    "rollback",
    "submit_review",
  ]);
  assert.deepEqual(projectPerms.sources, [
    {
      scope: "project",
      scopeId: "project-airplm",
      role: "administrator",
      inherited: false,
    },
  ]);
  // Inherit Space: the project role flows in as an inherited source.
  const spacePerms = await permGet(permScopeSpace);
  assert.equal(spacePerms.mode, "inherit");
  assert.deepEqual(spacePerms.sources, [
    {
      scope: "project",
      scopeId: "project-airplm",
      role: "administrator",
      inherited: true,
    },
  ]);
  // Explicit action checks: allowed → 200, unknown action → 422, and the
  // masked 404 for an absent scope.
  assert.equal(
    (
      await contractFetch(
        `${permUrl(permScopeSpace)}&action=manage_permissions`,
        { headers: { ...auth } },
      )
    ).status,
    200,
  );
  // An unknown action value is schema-invalid, so the contract validator
  // refuses to send it — probe the server's 422 with raw fetch.
  assert.equal(
    (
      await fetch(`${permUrl("")}?action=not-an-action`, {
        headers: { ...auth },
      })
    ).status,
    422,
  );
  assert.equal(
    (
      await contractFetch(
        `${base}/projects/project-airplm/permissions?spaceId=does-not-exist`,
        { headers: { ...auth } },
      )
    ).status,
    404,
  );
  // A PUT without If-Match is 428; the contract validator refuses to even
  // send such a request, so this probe uses raw fetch (T011 lesson).
  assert.equal(
    (
      await fetch(permUrl(permScopeSpace), {
        method: "PUT",
        headers: { ...auth },
        body: JSON.stringify({ userId: "snippet-spare-admin", role: "viewer" }),
      })
    ).status,
    428,
  );
  // Direct grant + explicit mode switch in one updatePermissions; the write
  // bumps the organization permission generation and rotates the ETag.
  const generationBefore = query(
    "SELECT permission_generation FROM organizations WHERE id='editor-org'",
  );
  const preWriteTag = await permEtag(permScopeSpace);
  const grantResponse = await permPut(permScopeSpace, preWriteTag, {
    userId: "snippet-spare-admin",
    role: "viewer",
    mode: "restricted",
  });
  assert.equal(grantResponse.status, 200);
  const grantedSpace = await grantResponse.json();
  assert.equal(grantedSpace.principalId, "editor-user");
  assert.equal(grantedSpace.mode, "restricted");
  assert.equal(
    query(
      `SELECT role FROM space_role_grants WHERE space_id='${permSpace.spaceId}' AND user_id='snippet-spare-admin'`,
    ),
    "viewer",
  );
  assert.equal(
    query(`SELECT permission_mode FROM spaces WHERE id='${permSpace.spaceId}'`),
    "restricted",
  );
  assert.notEqual(
    query(
      "SELECT permission_generation FROM organizations WHERE id='editor-org'",
    ),
    generationBefore,
    "grant/mode mutations invalidate the permission generation",
  );
  // The pre-write tag is stale after the commit: 412, and the same fresh view
  // is re-readable under the rotated tag.
  assert.equal(
    (
      await permPut(permScopeSpace, preWriteTag, {
        userId: "snippet-spare-admin",
        role: null,
      })
    ).status,
    412,
  );
  assert.equal((await permGet(permScopeSpace)).mode, "restricted");
  // Admission: a user outside the organization membership is 422 /userId;
  // Project scope mode is immutable on the wire (422 /mode).
  assert.equal(
    (
      await permPut(permScopeSpace, await permEtag(permScopeSpace), {
        userId: "perm-nobody",
        role: "viewer",
      })
    ).status,
    422,
  );
  assert.equal(
    (
      await permPut("", await permEtag(""), {
        userId: "editor-user",
        role: "administrator",
        mode: "restricted",
      })
    ).status,
    422,
  );
  // Removing the direct grant keeps the space mode; revoke/regrant never
  // reuses a generation.
  assert.equal(
    (
      await permPut(permScopeSpace, await permEtag(permScopeSpace), {
        userId: "snippet-spare-admin",
        role: null,
      })
    ).status,
    200,
  );
  assert.equal(
    query(
      `SELECT count(*) FROM space_role_grants WHERE space_id='${permSpace.spaceId}' AND user_id='snippet-spare-admin'`,
    ),
    "0",
  );
  assert.equal(
    query(`SELECT permission_mode FROM spaces WHERE id='${permSpace.spaceId}'`),
    "restricted",
  );
  // Document custom mode: the space resolves server-side and the ordinary
  // inherited sources vanish for non-administrators while the administrator
  // keeps governance.
  assert.equal((await permGet(permScopeDoc)).mode, "inherit");
  assert.equal(
    (
      await permPut(permScopeDoc, await permEtag(permScopeDoc), {
        userId: "snippet-spare-admin",
        role: "viewer",
        mode: "custom",
      })
    ).status,
    200,
  );
  assert.equal(
    query(
      `SELECT permission_mode FROM documents WHERE id='${permDoc.documentId}'`,
    ),
    "custom",
  );
  const customPerms = await permGet(permScopeDoc);
  assert.equal(customPerms.mode, "custom");
  assert.equal(customPerms.spaceId, permSpace.spaceId);
  assert.deepEqual(customPerms.sources, [
    {
      scope: "project",
      scopeId: "project-airplm",
      role: "administrator",
      inherited: true,
    },
  ]);
  // Archived scopes stay readable but freeze permission writes (409).
  assert.equal(
    (
      await contractFetch(`${base}/spaces/${permSpace.spaceId}/archive`, {
        method: "POST",
        headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      })
    ).status,
    200,
  );
  assert.equal((await permGet(permScopeSpace)).actions.includes("read"), true);
  assert.equal(
    (
      await permPut(permScopeSpace, await permEtag(permScopeSpace), {
        userId: "snippet-spare-admin",
        role: "viewer",
      })
    ).status,
    409,
  );
  // LAST_ADMINISTRATOR via the connected UI: strip the other administrators
  // via SQL so the actor is the last eligible one; the self-removal is then
  // rejected 409 in the page and mutates nothing.
  query(
    "UPDATE project_memberships SET role='editor' WHERE project_id='project-airplm' AND user_id='snippet-spare-admin';",
  );
  await page.goto(
    `http://127.0.0.1:${frontendAddress.port}/#/project/airplm/members`,
  );
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page
    .getByRole("heading", { name: "成员与权限" })
    .waitFor({ timeout: 10000 });
  await page.getByText("生效动作（服务器合成，已排序）").waitFor();
  await page.getByText("管理权限").first().waitFor();
  // Real Space scope in the connected view: the archived space stays readable
  // and the inherited administrator source is shown with the restricted mode.
  await page.getByRole("tab", { name: "空间作用域" }).click();
  await page.getByLabel("空间 ID (spaceId)").fill(permSpace.spaceId);
  await page.getByText("受限访问 (Restricted)").first().waitFor();
  await page.getByText("项目角色（继承）").waitFor();
  await page.getByRole("tab", { name: "项目作用域" }).click();
  await page.getByText("项目角色（直接）").waitFor();
  await page.getByLabel("目标用户 ID").fill("editor-user");
  await page.getByLabel("直接角色").selectOption("remove");
  await page.getByRole("button", { name: "提交授权变更" }).click();
  await page.getByText("最后一名合资格项目管理员保护（409）").waitFor();
  assert.equal(
    query(
      "SELECT role FROM project_memberships WHERE project_id='project-airplm' AND user_id='editor-user'",
    ),
    "administrator",
    "the rejected self-removal mutates nothing",
  );
  // Promote a spare, then the acknowledged self-demotion propagates through
  // the generation: the SAME connected page immediately fails the write path
  // with the server's 403 — nothing is hidden.
  query(
    "UPDATE project_memberships SET role='administrator' WHERE project_id='project-airplm' AND user_id='snippet-spare-admin';",
  );
  // The out-of-band promotion bumped the permission generation, so the page's
  // held If-Match is now stale (a submit would be 412). Re-select the scope to
  // reload the view under the current generation before writing.
  await page.getByRole("tab", { name: "空间作用域" }).click();
  await page.getByRole("tab", { name: "项目作用域" }).click();
  await page.getByText("项目角色（直接）").waitFor();
  await page.getByLabel("直接角色").selectOption("viewer");
  await page.getByRole("button", { name: "提交授权变更" }).click();
  await page
    .getByText(/已将 editor-user 的该作用域直接角色设为「查看者」/)
    .waitFor();
  assert.equal(
    query(
      "SELECT role FROM project_memberships WHERE project_id='project-airplm' AND user_id='editor-user'",
    ),
    "viewer",
  );
  // A viewer's action check refuses edit but still allows read.
  await page.getByLabel("检查动作").selectOption("edit");
  await page.getByRole("button", { name: "检查动作" }).click();
  await page
    .getByText("服务器拒绝：当前主体在该作用域不具备所需动作")
    .first()
    .waitFor();
  assert.equal(
    (
      await contractFetch(`${permUrl("")}?action=edit`, {
        headers: { ...auth },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await contractFetch(`${permUrl("")}?action=read`, {
        headers: { ...auth },
      })
    ).status,
    200,
  );
  // The demoted principal's management write stays clickable and is 403.
  await page.getByLabel("目标用户 ID").fill("editor-user");
  await page.getByLabel("直接角色").selectOption("remove");
  await page.getByRole("button", { name: "提交授权变更" }).click();
  await page.getByText("服务器拒绝（403）").waitFor();
  // Restore governance for the remaining sections.
  query(
    "UPDATE project_memberships SET role='administrator' WHERE project_id='project-airplm' AND user_id='editor-user';",
  );
  console.log(
    "PASS: P2-T012 real Core effective permissions — per-scope synthesis, action checks 200/403/422, masked 404, direct grant + restricted/custom modes with generation rotation, 428/412/409-ARCHIVED/422 admission, last-administrator 409 via the UI, acknowledged self-demotion with immediate 403 propagation",
  );

  // P2-T013: the shared error states against the real Core — an unconnected
  // versions view receives the server's real 401 and renders the auth-required
  // refusal; an unreachable base renders the generic network error with a
  // working retry; a viewer renders the governance note with a disabled CTA.
  await page.goto(
    `http://127.0.0.1:${frontendAddress.port}/#/project/airplm/versions`,
  );
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  assert.equal(
    await page.getByRole("alert").getByText("重试加载").count(),
    1,
    "the auth-required shared state keeps the retry action",
  );
  // Retry without credentials still receives the server's 401 — honestly
  // re-presented instead of silently succeeding.
  await page.getByRole("button", { name: "重试加载" }).click();
  await page.getByText("需要登录以继续访问").waitFor();
  console.log(
    "PASS: P2-T013 shared error state — real Core 401 rendered as auth-required with retry",
  );

  // An unreachable base is presented as the generic network error; retry keeps
  // failing while the endpoint is down, then the same dialog reconnects.
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("API 地址").fill("http://127.0.0.1:9");
  await page.getByLabel("Bearer 凭证").fill("unreachable-probe");
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page.getByText("无法打开版本管理").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "重试加载" }).click();
  await page.getByText("无法打开版本管理").waitFor();
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("API 地址").fill("/api/v1");
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page
    .getByRole("heading", { name: "产品版本管理" })
    .waitFor({ timeout: 10000 });
  await page.getByRole("row", { name: /v1\.0/ }).waitFor();
  console.log(
    "PASS: P2-T013 shared error state — unreachable base is a generic error with working retry, then reconnects",
  );

  // A viewer reads the registry but the governance note appears and the
  // create CTA is disabled; the server independently refuses the write 403.
  query(
    "UPDATE project_memberships SET role='viewer' WHERE project_id='project-airplm' AND user_id='editor-user';",
  );
  // The previous segment ended on this very route: a same-hash goto would be
  // a same-document navigation without remounting the view, so route away and
  // back to get a fresh, unconnected versions view.
  await page.goto(
    `http://127.0.0.1:${frontendAddress.port}/#/project/airplm/overview`,
  );
  await page.goto(
    `http://127.0.0.1:${frontendAddress.port}/#/project/airplm/versions`,
  );
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page
    .getByRole("heading", { name: "产品版本管理" })
    .waitFor({ timeout: 10000 });
  await page
    .getByText("版本治理（创建/改名/状态推进/设为默认）需要项目管理员权限")
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: "新建产品版本" }).isDisabled(),
    true,
    "the create CTA must be disabled for the viewer role",
  );
  assert.equal(
    (
      await contractFetch(base + "/projects/project-airplm/versions", {
        method: "POST",
        headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ key: "v-viewer-t013", name: "viewer 越权" }),
      })
    ).status,
    403,
    "the server refuses the viewer's write even if the UI were bypassed",
  );
  query(
    "UPDATE project_memberships SET role='administrator' WHERE project_id='project-airplm' AND user_id='editor-user';",
  );
  console.log(
    "PASS: P2-T013 shared error state — viewer governance note with disabled CTA and server-side 403 backstop",
  );

  // P2-T014: Project Overview real aggregation — the new page's frozen
  // caliber against the real Core: counts cross-checked with direct
  // contract-validated list reads, the shared 401 / masked-404 /
  // unreachable-base error paths, the empty→pending review transition and
  // the exact keyboard-free click-through into the real review editor.
  await page.goto(
    `http://127.0.0.1:${frontendAddress.port}/#/project/airplm/overview`,
  );
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  console.log(
    "PASS: P2-T014 overview — unconnected read receives the real 401 and renders the shared auth-required state",
  );
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page
    .getByRole("heading", { name: "发布站点" })
    .waitFor({ timeout: 10000 });
  // Not-open modules stay honest: three site slots, no governance counts,
  // no member-count fabrication and no publication badges at all.
  assert.equal(await page.getByText(/未开放 · Phase/).count(), 4);
  assert.equal(
    await page.getByText("Publication #", { exact: false }).count(),
    0,
  );
  assert(
    (await page.getByText("暂无待审修订").count()) >= 1,
    "with every earlier review approved, the aggregate shows the honest empty state (summary bar and review section)",
  );
  /** @param {string} route */
  const overviewApiCount = async (route) => {
    const items = [];
    let cursor = null;
    do {
      const q = new URLSearchParams({ limit: "100" });
      if (cursor) q.set("cursor", cursor);
      const response = await contractFetch(`${base}${route}?${q}`, {
        headers: { Authorization: auth.Authorization },
      });
      assert.equal(response.status, 200);
      const body = await response.json();
      items.push(...body.items);
      cursor = body.nextCursor;
    } while (cursor);
    return items.length;
  };
  const [apiDocuments, apiSpaces, apiSnippets, apiAssets, apiVersions] =
    await Promise.all([
      overviewApiCount("/projects/project-airplm/documents"),
      overviewApiCount("/projects/project-airplm/spaces"),
      overviewApiCount("/projects/project-airplm/snippets"),
      overviewApiCount("/projects/project-airplm/assets"),
      overviewApiCount("/projects/project-airplm/versions"),
    ]);
  /** @param {string} testId @param {number} expected */
  const assertOverviewCount = async (testId, expected) => {
    assert.equal(
      await page.getByTestId(testId).innerText(),
      String(expected),
      `${testId} must equal the direct contract read`,
    );
  };
  await assertOverviewCount("overview-stat-documents", apiDocuments);
  await assertOverviewCount("overview-stat-snippets", apiSnippets);
  await assertOverviewCount("overview-count-spaces", apiSpaces);
  await assertOverviewCount("overview-count-assets", apiAssets);
  await assertOverviewCount("overview-count-versions", apiVersions);
  console.log(
    `PASS: P2-T014 overview — aggregation caliber matches direct contract reads (documents=${apiDocuments}, spaces=${apiSpaces}, snippets=${apiSnippets}, assets=${apiAssets}, versions=${apiVersions})`,
  );

  // A newly submitted exact revision moves the aggregate from the empty
  // state to one pending row pinning that revision.
  const overviewDoc = await create(`/spaces/${space.spaceId}/documents`, {
    locale: "zh-CN",
    title: "总览待审聚合文档",
    audience: "Customer",
    membership: { collectionIds: [], primaryCollectionId: null },
    body: { schema: "kdoc", version: 1, type: "document", content: [] },
  });
  const overviewSession = new EditorSession(
    client,
    await client.load(overviewDoc.documentId, "zh-CN", "project-airplm"),
  );
  overviewSession.change("总览待审聚合内容", overviewSession.content());
  await overviewSession.submit();
  // Same-document hash navigation would not remount the view; route away and
  // back for a fresh, unconnected aggregate of the new state.
  await page.goto(
    `http://127.0.0.1:${frontendAddress.port}/#/project/airplm/versions`,
  );
  await page.goto(
    `http://127.0.0.1:${frontendAddress.port}/#/project/airplm/overview`,
  );
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  // The frozen revision carries the submitted WorkingCopy title, so the
  // pending row shows the submitted title, not the create-time one.
  await page.getByText(/总览待审聚合/).waitFor({ timeout: 10000 });
  assert.equal(
    await page.getByTestId("overview-pending-count").innerText(),
    "1",
  );
  assert(
    (await page
      .getByRole("listitem")
      .filter({ hasText: "修订 #1 待审" })
      .count()) === 1,
    "the pending row pins the exact open revision",
  );
  // The aggregate grows with the new document.
  await assertOverviewCount("overview-stat-documents", apiDocuments + 1);
  // Click-through lands on the real editor route for the exact review target.
  await page.getByRole("button", { name: "打开审阅" }).click();
  await page.waitForFunction(() =>
    window.location.hash.includes("mode=review"),
  );
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page.getByText("只读对比审校模式").waitFor({ timeout: 10000 });
  assert(
    page.url().includes(overviewDoc.documentId),
    "the review action must target the aggregated document",
  );
  console.log(
    "PASS: P2-T014 overview — pending review appears with its exact revision and the action opens the real review editor",
  );

  // An authenticated principal without project membership receives the
  // masked 404 (same shape for missing and unauthorized) — the overview
  // renders the shared generic error without leaking the project name.
  const outsider = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "overview-outsider",
        "--organization-id",
        "overview-outsider-org",
        "--display-name",
        "Overview Outsider",
        "--organization-name",
        "Outsider Org",
      ],
      { cwd: path.join(root, "backend"), env },
    ),
  );
  await page.goto(
    `http://127.0.0.1:${frontendAddress.port}/#/project/airplm/overview`,
  );
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Bearer 凭证").fill(outsider.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page.getByText("无法打开项目总览").waitFor({ timeout: 10000 });
  await page.getByText(/同形 404/).waitFor();
  assert.equal(
    await page.getByRole("alert").getByText("AirPLM").count(),
    0,
    "the error surface itself must not leak the project name (shell chrome keeps its local fixture labels)",
  );
  assert.equal(
    await page
      .getByRole("alert")
      .getByText(/待审|发布站点/)
      .count(),
    0,
    "no aggregate data may render on a masked failure",
  );
  console.log(
    "PASS: P2-T014 overview — outsider receives the masked 404 and the page shows the shared generic error without leaking the project",
  );

  // An unreachable base is the shared generic network error with a working
  // retry; the same dialog reconnects to the real aggregate.
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("API 地址").fill("http://127.0.0.1:9");
  await page.getByLabel("Bearer 凭证").fill("unreachable-overview-probe");
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page.getByText("无法打开项目总览").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "重试加载" }).click();
  await page.getByText("无法打开项目总览").waitFor();
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("API 地址").fill("/api/v1");
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page
    .getByRole("heading", { name: "发布站点" })
    .waitFor({ timeout: 10000 });
  console.log(
    "PASS: P2-T014 overview — unreachable base is the shared generic error with retry, then reconnects to the real aggregate",
  );

  // P2-T015: 管理端文档闭环 — the T003 document management list now reads the
  // real Core aggregate through the formal contract operations
  // (listProjectDocuments + listSpaces + listCollections + listProjectVersions),
  // creation runs the formal createDocument operation from the UI modal, and
  // the editor loop (save → 412 conflict without losing input → submit review
  // → exact-revision approve/return) links back into the list states and the
  // overview pending aggregation. The project id stays the fixture-side
  // `project-airplm` so the same route serves both calibers.
  const frontendBase = `http://127.0.0.1:${frontendAddress.port}`;
  await page.goto(`${frontendBase}/#/project/airplm/documents`);
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  console.log(
    "PASS: P2-T015 documents list — unconnected read receives the real 401 and renders the shared auth-required state",
  );
  // 列表视图的服务实例按挂载创建：每次路由进入都以连接对话框重新携带凭证
  // （与 P2-T014 概览段同一模式），凭证仅存于页面内存。
  /** @param {string} token */
  const openDocumentsAs = async (token) => {
    await page.goto(`${frontendBase}/#/project/airplm/documents`);
    await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: "连接 Core API" }).click();
    await page.getByLabel("Bearer 凭证").fill(token);
    await page.getByRole("button", { name: "连接并加载" }).click();
    await page
      .getByRole("heading", { name: "文档", exact: true })
      .waitFor({ timeout: 10000 });
  };
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page
    .getByRole("heading", { name: "文档", exact: true })
    .waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "新建文档" }).waitFor();

  /** @param {string} route */
  const listAllDocuments = async (route) => {
    const items = [];
    let cursor = null;
    do {
      const q = new URLSearchParams({ limit: "100" });
      if (cursor) q.set("cursor", cursor);
      const response = await contractFetch(`${base}${route}?${q}`, {
        headers: { Authorization: auth.Authorization },
      });
      assert.equal(response.status, 200);
      const body = await response.json();
      items.push(...body.items);
      cursor = body.nextCursor;
    } while (cursor);
    return items;
  };
  const contractDocs = await listAllDocuments(
    "/projects/project-airplm/documents",
  );
  const renderedRows = await page.locator("tbody tr").count();
  assert.equal(
    renderedRows,
    contractDocs.length,
    `the rendered list must equal the direct contract read (${contractDocs.length} authorized documents)`,
  );
  assert.equal(
    await page.getByText("用户与角色权限配置指南").count(),
    0,
    "fixture-only rows must not leak into the real aggregate list",
  );
  assert(
    (await page.getByText("Competing real server draft").count()) >= 1,
    "the real Core documents render in the management list (the T007 flow renamed its doc)",
  );
  // 契约没有口径的字段必须显式未开放：负责人筛选（Phase 7 名册未开放）与
  // 最近更新/长期草稿时间戳视图，不得用演示数据冒充。
  assert.equal(
    await page.locator("select").filter({ hasText: "负责人: 未开放" }).count(),
    1,
  );
  assert.equal(
    await page.getByRole("button", { name: /最近更新/ }).isDisabled(),
    true,
    "recent saved view is disabled in real mode (no timestamp caliber)",
  );
  assert.equal(
    await page.getByRole("button", { name: /长期草稿/ }).isDisabled(),
    true,
    "stale_draft saved view is disabled in real mode (no timestamp caliber)",
  );
  console.log(
    `PASS: P2-T015 documents list — real aggregate matches the contract read (${renderedRows} rows), unavailable calibers marked 未开放`,
  );

  // UI 新建文档走正式 createDocument 操作（Idempotency-Key + KDoc 初始正文）。
  await page.getByRole("button", { name: "新建文档" }).click();
  const createDialog = page.getByRole("dialog", { name: "新建知识文档" });
  await createDialog.waitFor();
  await createDialog.getByLabel("所属知识空间").selectOption(space.spaceId);
  await createDialog.getByLabel("文档标题").fill("T015 闭环验收文档");
  await createDialog.getByRole("button", { name: "创建文档" }).click();
  const createdDocs = await listAllDocuments(
    "/projects/project-airplm/documents",
  );
  const loopDoc = createdDocs.find(
    /** @param {any} d */
    (d) =>
      d.variants.some(
        /** @param {any} v */
        (v) => v.title === "T015 闭环验收文档",
      ),
  );
  assert(loopDoc, "the UI-created document must exist in the real Core");
  const createdRow = page
    .locator("tbody tr")
    .filter({ hasText: "T015 闭环验收文档" });
  await createdRow.waitFor();
  assert.equal(
    query(
      `SELECT count(*) FROM document_revisions WHERE document_id='${loopDoc.documentId}'`,
    ),
    "0",
    "creation never creates a Revision",
  );
  console.log(
    "PASS: P2-T015 create — the UI modal posts the formal createDocument operation and the row renders from the real aggregate",
  );

  // 从列表进入真实编辑器（无 demo 参数 = HttpEditorService），WorkingCopy 保存不生成修订。
  await createdRow.getByRole("button", { name: "编辑" }).click();
  await page.waitForFunction(
    (docId) => window.location.hash.includes("documentId=" + docId),
    loopDoc.documentId,
  );
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page
    .getByRole("textbox", { name: "文档正文" })
    .waitFor({ timeout: 10000 });
  const loopTitle = page.getByRole("textbox", { name: "文档标题" });
  await loopTitle.fill("T015 闭环验收文档（已保存）");
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="save-status"]')?.textContent ===
      "已保存",
  );
  const loopSessionDoc = await client.load(loopDoc.documentId, "zh-CN");
  assert.equal(loopSessionDoc.draft.value.title, "T015 闭环验收文档（已保存）");
  assert.equal(
    query(
      `SELECT count(*) FROM document_revisions WHERE document_id='${loopDoc.documentId}'`,
    ),
    "0",
    "WorkingCopy save never creates a Revision",
  );

  // 412 冲突不丢输入：另一写入者先落服务器草稿，本地保存撞上过期并发基准。
  const loopCompeting = new EditorSession(
    client,
    await client.load(loopDoc.documentId, "zh-CN"),
  );
  loopCompeting.change("Competing T015 server draft", loopCompeting.content());
  await loopCompeting.save();
  await loopTitle.fill("T015 本地冲突输入不得丢失");
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await page
    .getByRole("button", { name: "比较服务器草稿", exact: true })
    .waitFor();
  assert.equal(
    await loopTitle.inputValue(),
    "T015 本地冲突输入不得丢失",
    "conflict must retain the local input",
  );
  // 打开服务器草稿对比并用服务器草稿替换本地（确认弹窗 accept）。
  await page
    .getByRole("button", { name: "比较服务器草稿", exact: true })
    .click();
  await page.getByText("● 服务器端最新草稿", { exact: true }).waitFor();
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: "重新加载服务器草稿", exact: true })
    .click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page
    .getByRole("textbox", { name: "文档标题" })
    .waitFor({ timeout: 10000 });
  console.log(
    "PASS: P2-T015 edit loop — real WorkingCopy save without Revision, then a real 412 conflict that keeps the local input",
  );

  // 提审 → 精确修订 → 文档列表状态联动 + 概览待审聚合联动。
  await page.getByRole("button", { name: "提交审核" }).click();
  await page.getByRole("button", { name: "确认提交审核" }).click();
  await page
    .getByText("审核中", { exact: true })
    .first()
    .waitFor({ timeout: 10000 });
  const afterSubmit = await listAllDocuments(
    "/projects/project-airplm/documents",
  );
  const submittedDoc = afterSubmit.find(
    /** @param {any} d */
    (d) => d.documentId === loopDoc.documentId,
  );
  assert.equal(submittedDoc.variants[0].editorialState, "in_review");
  assert.equal(
    query(
      `SELECT count(*) FROM document_revisions WHERE document_id='${loopDoc.documentId}'`,
    ),
    "1",
    "submitting creates exactly one immutable Revision",
  );

  // 回到列表：行状态变为审核中并提供即刻审核入口（聚合联动）。
  await openDocumentsAs(credential.bearerToken);
  const reviewRow = page
    .locator("tbody tr")
    .filter({ hasText: "Competing T015 server draft" });
  await reviewRow.waitFor();
  await reviewRow.getByRole("button", { name: "即刻审核" }).click();
  await page.waitForFunction(() =>
    window.location.hash.includes("mode=review"),
  );
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page.getByText("只读对比审校模式").waitFor({ timeout: 10000 });
  // 精确修订审阅：批准固定修订 #1（审阅永远针对精确修订，批准不发布）。
  await client.decide(
    loopDoc.documentId,
    "zh-CN",
    { action: "approve", revision: 1, expectedApprovedRevision: null },
    (await client.load(loopDoc.documentId, "zh-CN")).editorial.etag,
    crypto.randomUUID(),
  );
  await openDocumentsAs(credential.bearerToken);
  const approvedRow = page
    .locator("tbody tr")
    .filter({ hasText: "Competing T015 server draft" });
  await approvedRow.getByText("已批准").waitFor({ timeout: 10000 });
  console.log(
    "PASS: P2-T015 review loop — UI submit creates the exact revision, the list row links into review mode, approve flips the aggregate row to 已批准",
  );

  // 概览待审聚合联动：新建第二篇并提审，概览待审数与契约一致；退回后同步回落。
  await page.getByRole("button", { name: "新建文档" }).click();
  const secondDialog = page.getByRole("dialog", { name: "新建知识文档" });
  await secondDialog.waitFor();
  await secondDialog.getByLabel("所属知识空间").selectOption(space.spaceId);
  await secondDialog.getByLabel("文档标题").fill("T015 退回路径文档");
  await secondDialog.getByRole("button", { name: "创建文档" }).click();
  const secondDocs = await listAllDocuments(
    "/projects/project-airplm/documents",
  );
  const secondDoc = secondDocs.find(
    /** @param {any} d */
    (d) =>
      d.variants.some(
        /** @param {any} v */
        (v) => v.title === "T015 退回路径文档",
      ),
  );
  assert(secondDoc, "second UI-created document must exist");
  const secondSession = new EditorSession(
    client,
    await client.load(secondDoc.documentId, "zh-CN"),
  );
  await secondSession.submit();
  await page.goto(`${frontendBase}/#/project/airplm/overview`);
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page.getByTestId("overview-pending-count").waitFor({ timeout: 10000 });
  const overviewPendingAfterSubmit = Number(
    await page.getByTestId("overview-pending-count").innerText(),
  );
  const expectedSecond = await listAllDocuments(
    "/projects/project-airplm/documents",
  );
  const pendingInContract = expectedSecond.filter(
    /** @param {any} d */
    (d) =>
      d.variants.some(
        /** @param {any} v */
        (v) => v.editorialState === "in_review" && v.reviewRevision !== null,
      ),
  ).length;
  assert.equal(
    overviewPendingAfterSubmit,
    pendingInContract,
    "overview pending aggregation must match the contract pending set",
  );
  // 退回必须填理由；退回后列表行回到草稿，概览待审同步回落。
  await secondSession.returnReview("T015 退回路径需要补充鉴权说明");
  await openDocumentsAs(credential.bearerToken);
  const returnedRow = page
    .locator("tbody tr")
    .filter({ hasText: "T015 退回路径文档" });
  await returnedRow
    .getByText("草稿", { exact: true })
    .waitFor({ timeout: 10000 });
  await page.goto(`${frontendBase}/#/project/airplm/overview`);
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page.getByTestId("overview-pending-count").waitFor({ timeout: 10000 });
  assert.equal(
    Number(await page.getByTestId("overview-pending-count").innerText()),
    overviewPendingAfterSubmit - 1,
    "the returned review must leave the pending aggregation",
  );
  console.log(
    "PASS: P2-T015 aggregation linkage — list rows and the overview pending count follow submit/approve/return against the real Core",
  );

  // viewer 只读：列表仍可读（授权过滤），写入路径 403（UI 弹窗 + 契约直呼）。
  query(
    "UPDATE project_memberships SET role='viewer' WHERE project_id='project-airplm' AND user_id='editor-user';",
  );
  await openDocumentsAs(credential.bearerToken);
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page
    .getByRole("button", { name: "新建文档" })
    .waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "新建文档" }).click();
  const viewerDialog = page.getByRole("dialog", { name: "新建知识文档" });
  await viewerDialog.waitFor();
  await viewerDialog.getByLabel("所属知识空间").selectOption(space.spaceId);
  await viewerDialog.getByLabel("文档标题").fill("T015 viewer 越权文档");
  await viewerDialog.getByRole("button", { name: "创建文档" }).click();
  await viewerDialog.getByText(/无权|失败/).waitFor({ timeout: 10000 });
  const viewerDocs = await listAllDocuments(
    "/projects/project-airplm/documents",
  );
  const viewerRows = await page.locator("tbody tr").count();
  assert.equal(
    viewerRows,
    viewerDocs.length,
    "the rendered viewer list matches the viewer-authorized contract read",
  );
  assert.equal(
    viewerDocs.some((d) => d.documentId === permDoc.documentId),
    false,
    "the restricted-space document (P2-T012 permDoc) is masked from the viewer's management list",
  );
  assert.equal(
    viewerDocs.length,
    renderedRows + 1,
    "viewer reads the authorized aggregate minus the restricted-space document (permission filtering), and the two UI creates happened",
  );
  await viewerDialog.getByRole("button", { name: "取消", exact: true }).click();
  const viewerWrite = await contractFetch(
    `${base}/spaces/${space.spaceId}/documents`,
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        locale: "zh-CN",
        title: "T015 viewer 直接越权",
        audience: "Customer",
        membership: { collectionIds: [], primaryCollectionId: null },
        body: { schema: "kdoc", version: 1, type: "document", content: [] },
      }),
    },
  );
  assert.equal(viewerWrite.status, 403);
  query(
    "UPDATE project_memberships SET role='administrator' WHERE project_id='project-airplm' AND user_id='editor-user';",
  );
  console.log(
    "PASS: P2-T015 permissions — viewer reads the authorized list but the write path is refused (403) both from the UI modal and the contract",
  );

  // ==========================================================================
  // P2-EXIT remediation S1–S4: real Core browser journeys for the four pages
  // that were still fixture-only at the 2026-10-22 gate.
  // ==========================================================================

  /** Paginated contract read (all operations validate through contractFetch). */
  /** @param {string} route */
  const listAllAuthorized = async (route) => {
    const items = [];
    let cursor = null;
    do {
      const separator = route.includes("?") ? "&" : "?";
      const q = new URLSearchParams({ limit: "100" });
      if (cursor) q.set("cursor", cursor);
      const response = await contractFetch(
        `${base}${route}${separator}${q.toString()}`,
        { headers: { Authorization: auth.Authorization } },
      );
      assert.equal(response.status, 200);
      const body = await response.json();
      items.push(...body.items);
      cursor = body.nextCursor;
    } while (cursor);
    return items;
  };
  /** @param {Response} response @returns {string} */
  const requireTag = (response) => {
    const tag = response.headers.get("ETag");
    assert(tag, "expected a strong ETag");
    return tag;
  };

  // ---- S1 Project Hub -----------------------------------------------------
  const s1Name = `S1 浏览器项目 ${Date.now().toString(36)}`;
  await page.goto(`${frontendBase}/#/org?organizationId=editor-org`);
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  // The refusal state is the shared 401 view with an explicit connect action.
  assert.equal(
    await page.getByRole("alert").getByText("重试加载").count(),
    1,
    "the Hub 401 keeps the shared retry action",
  );
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Organization ID").fill("editor-org");
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page.getByRole("heading", { name: "项目", exact: true }).waitFor({
    timeout: 10000,
  });
  const contractProjects = await listAllAuthorized(
    "/projects?organizationId=editor-org",
  );
  assert(
    contractProjects.some((p) => p.projectId === "project-airplm"),
    "the real project list must contain project-airplm",
  );
  await page.getByRole("heading", { name: "AirPLM", exact: true }).waitFor();
  assert.equal(
    await page.getByText("GateFlow", { exact: true }).count(),
    0,
    "fixture-only projects must not leak into the real Hub",
  );
  assert.equal(
    await page.getByRole("button", { name: "进入项目" }).count(),
    contractProjects.length,
    "the rendered Hub cards must equal the contract project list",
  );
  assert.equal(
    await page
      .getByText("（契约 0.11.0 未提供内容/站点/成员统计口径）")
      .count(),
    1,
    "Hub metrics without a contract caliber are marked unavailable",
  );
  console.log(
    `PASS: S1 Hub — real 401 → connect with explicit Organization ID → ${contractProjects.length} contract projects rendered; fixture projects do not leak`,
  );

  await page.getByRole("button", { name: "新建项目" }).click();
  const s1Dialog = page.getByRole("dialog", { name: "新建项目" });
  await s1Dialog.getByLabel(/项目名称/).fill(s1Name);
  await s1Dialog.getByRole("button", { name: "创建项目" }).click();
  await page.getByRole("heading", { name: s1Name, exact: true }).waitFor({
    timeout: 10000,
  });
  const afterCreateProjects = await listAllAuthorized(
    "/projects?organizationId=editor-org",
  );
  const s1Project = afterCreateProjects.find((p) => p.name === s1Name);
  assert(s1Project, "createProject must persist the project in the real Core");
  const entered = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/v1/projects/${s1Project.projectId}`) &&
      response.request().method() === "GET",
  );
  const s1Card = page
    .locator("div.bg-white")
    .filter({
      has: page.getByRole("heading", { name: s1Name, exact: true }),
    })
    .last();
  await s1Card.getByRole("button", { name: "进入项目" }).click();
  const enteredResponse = await entered;
  assert.equal(enteredResponse.status(), 200);
  await page.waitForFunction(
    (name) =>
      decodeURIComponent(window.location.hash).startsWith(
        `#/project/${name.toLowerCase()}/overview`,
      ),
    s1Name,
  );
  console.log(
    "PASS: S1 Hub — createProject renders the new row and getProject resolves the exact projectId on entry",
  );

  // A different Organization must not leak the authorized project names.
  const foreignResponse = await contractFetch(
    `${base}/projects?organizationId=foreign-org&limit=100`,
    { headers: { Authorization: auth.Authorization } },
  );
  if (foreignResponse.status === 200) {
    const foreign = await foreignResponse.json();
    assert.equal(
      foreign.items.length,
      0,
      "an unrelated Organization must not leak authorized projects",
    );
  } else {
    assert([403, 404].includes(foreignResponse.status));
  }
  // Remount the SPA so the Hub starts without an in-memory credential.
  await page.goto("about:blank");
  await page.goto(`${frontendBase}/#/org?organizationId=foreign-org`);
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Organization ID").fill("foreign-org");
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page.waitForTimeout(1500);
  const foreignBody = await page.locator("body").innerText();
  assert(
    /当前组织暂无项目|当前账号无访问权限|加载项目列表失败/.test(foreignBody),
    "unexpected foreign-org Hub state: " + foreignBody.slice(0, 400),
  );
  assert.equal(
    await page.getByRole("heading", { name: "AirPLM", exact: true }).count(),
    0,
    "foreign Organization must not render authorized project names",
  );
  console.log(
    "PASS: S1 Hub — foreign Organization is refused/masked without leaking project names",
  );

  // ---- S2 Space management ------------------------------------------------
  const s2Space = await create("/projects/project-airplm/spaces", {
    name: "S2 空间验收",
  });
  const s2ColA = await create(`/spaces/${s2Space.spaceId}/collections`, {
    name: "S2 主集合",
  });
  const s2ColB = await create(`/spaces/${s2Space.spaceId}/collections`, {
    name: "S2 次集合",
  });
  const s2Doc = await create(`/spaces/${s2Space.spaceId}/documents`, {
    locale: "zh-CN",
    title: "S2 结构验收文档",
    audience: "Customer",
    membership: {
      collectionIds: [s2ColA.collectionId, s2ColB.collectionId],
      primaryCollectionId: s2ColA.collectionId,
    },
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "s2-body",
          content: [{ type: "text", text: "S2 real browser document" }],
        },
      ],
    },
  });
  /** @param {string} [suffix] */
  const openSpaces = async (suffix = "") => {
    await page.goto(`${frontendBase}/#/project/airplm/spaces${suffix}`);
    await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: "连接 Core API" }).click();
    await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
    await page.getByRole("button", { name: "连接并加载" }).click();
  };
  await openSpaces();
  await page
    .getByRole("heading", { name: "知识空间", exact: true })
    .waitFor({ timeout: 10000 });
  await page.getByText("S2 空间验收", { exact: true }).first().waitFor({
    timeout: 15000,
  });
  const contractSpaces = await listAllAuthorized(
    "/projects/project-airplm/spaces",
  );
  assert.equal(
    await page.locator("tbody tr").count(),
    contractSpaces.length,
    "the rendered Space list must equal the contract read",
  );
  assert.equal(
    await page.getByText("S2 空间验收", { exact: true }).count(),
    1,
    "the seeded Space renders from the real Core",
  );
  // Contract Space has no description/default-audience/owner fields; each row
  // plus the inspector renders the explicit unavailable marker.
  assert.equal(
    (await page.getByText("契约未提供空间描述", { exact: true }).count()) >=
      contractSpaces.length,
    true,
  );
  console.log(
    `PASS: S2 Space list — real 401 → connect → ${contractSpaces.length} contract Spaces; absent fields marked 未提供`,
  );

  const s2CreatedName = `S2 新建空间 ${Date.now().toString(36)}`;
  await page.getByRole("button", { name: "新建知识空间" }).click();
  const s2CreateDialog = page.getByRole("dialog");
  await s2CreateDialog.locator("input[required]").fill(s2CreatedName);
  await s2CreateDialog.getByRole("button", { name: "确认创建" }).click();
  await page.getByText(s2CreatedName, { exact: true }).first().waitFor({
    timeout: 10000,
  });
  const spacesAfterCreate = await listAllAuthorized(
    "/projects/project-airplm/spaces",
  );
  assert(
    spacesAfterCreate.some((s) => s.name === s2CreatedName),
    "the UI createSpace must persist in the real Core",
  );
  console.log(
    "PASS: S2 Space list — UI createSpace posts the contract operation and the real row appears",
  );

  await page
    .locator("tr")
    .filter({ hasText: s2Space.name })
    .getByRole("button", { name: "打开空间" })
    .click();
  await page.waitForTimeout(1200);
  const s2DetailBody = await page.locator("body").innerText();
  assert(
    s2DetailBody.includes("1 项内容") || s2DetailBody.includes("未能载入"),
    "unexpected Space detail state: " + s2DetailBody.slice(0, 2500),
  );
  assert.equal(
    (await page.getByText("2 个集合", { exact: true }).count()) >= 1,
    true,
    "the overview reads real document/collection counts",
  );
  await page
    .getByRole("button", { name: /内容结构/ })
    .first()
    .click();
  await page.getByText("S2 结构验收文档", { exact: true }).first().waitFor();
  // The tree shows one occurrence row per Collection membership; the identity
  // itself is not duplicated in the contract read.
  assert.equal(
    await page.getByText("S2 结构验收文档", { exact: true }).count(),
    2,
    "the same identity is referenced by both Collection occurrences",
  );
  const s2ContractDocs = await listAllAuthorized(
    `/spaces/${s2Space.spaceId}/documents`,
  );
  assert.equal(s2ContractDocs.length, 1);
  assert.equal(
    s2ContractDocs[0].membership.collectionIds.length,
    2,
    "one Document identity owns two Collection occurrences",
  );
  assert.equal((await page.getByText(/主集合/).count()) >= 1, true);
  assert.equal((await page.getByText(/次级归属/).count()) >= 1, true);
  await page.getByText("S2 结构验收文档", { exact: true }).first().click();
  await page.getByText("S2 次集合", { exact: true }).first().waitFor();
  console.log(
    "PASS: S2 structure — real collections/membership render one row with ★主集合 and 次级归属",
  );

  // Primary removal keeps the Document identity alive; adding it back with the
  // explicit primary checkbox restores 0..1 primary.
  await page.getByTitle("从集合移除").first().click();
  // Wait until the reloaded inspector shows the single remaining membership.
  await page.waitForFunction(
    () => document.querySelectorAll('[title="从集合移除"]').length === 0,
    undefined,
    { timeout: 15000 },
  );
  const s2AfterRemove = await (
    await contractFetch(`${base}/documents/${s2Doc.documentId}`, {
      headers: { Authorization: auth.Authorization },
    })
  ).json();
  assert.equal(s2AfterRemove.membership.collectionIds.length, 1);
  const s2Remaining = s2AfterRemove.membership.collectionIds[0];
  assert(
    [s2ColA.collectionId, s2ColB.collectionId].includes(s2Remaining),
    "removal keeps exactly the other same-Space Collection",
  );
  assert.equal(
    s2AfterRemove.membership.primaryCollectionId,
    s2Remaining,
    "primary moves to the remaining Collection (0..1, never dangling)",
  );
  assert.equal(
    s2AfterRemove.variants[0].editorialState,
    "draft",
    "removing membership never archives the Document",
  );
  // Restore the two-occurrence membership through the same contract operation
  // (the browser removal above already proved removal ≠ archive). This keeps
  // the remaining UI assertions deterministic without racing the reload.
  const s2RestoreTag = requireTag(
    await contractFetch(`${base}/documents/${s2Doc.documentId}`, {
      headers: { Authorization: auth.Authorization },
    }),
  );
  const s2Restore = await contractFetch(
    `${base}/documents/${s2Doc.documentId}`,
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": s2RestoreTag },
      body: JSON.stringify({
        collectionIds: [s2ColA.collectionId, s2ColB.collectionId],
        primaryCollectionId: s2ColA.collectionId,
      }),
    },
  );
  assert.equal(s2Restore.status, 200);
  const s2AfterAdd = await s2Restore.json();
  assert.deepEqual(
    new Set(s2AfterAdd.membership.collectionIds),
    new Set([s2ColA.collectionId, s2ColB.collectionId]),
  );
  assert.equal(s2AfterAdd.membership.primaryCollectionId, s2ColA.collectionId);
  console.log(
    "PASS: S2 structure — membership removal ≠ archive; the identity keeps exactly one primary after restore",
  );

  const s2ColName = `S2 新集合 ${Date.now().toString(36)}`;
  await page.getByRole("button", { name: "新建集合" }).first().click();
  const s2ColDialog = page.getByRole("dialog", { name: "新建顶级集合" });
  await s2ColDialog.locator("input").fill(s2ColName);
  await s2ColDialog.getByRole("button", { name: "确认创建" }).click();
  await page.getByText(s2ColName, { exact: true }).first().waitFor({
    timeout: 10000,
  });
  const s2Collections = await listAllAuthorized(
    `/spaces/${s2Space.spaceId}/collections`,
  );
  assert(s2Collections.some((c) => c.name === s2ColName));
  console.log(
    "PASS: S2 structure — UI createCollection persists and renders from the real Core",
  );

  // Settings: If-Match write, out-of-band conflict 412, then a clean rename.
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const s2NameInput = page.locator('main input[type="text"]').first();
  await s2NameInput.fill("S2 空间改名");
  const s2Etag = (
    await contractFetch(`${base}/spaces/${s2Space.spaceId}`, {
      headers: { Authorization: auth.Authorization },
    })
  ).headers.get("ETag");
  assert(s2Etag, "getSpace must expose a strong ETag");
  const s2OutOfBand = await contractFetch(`${base}/spaces/${s2Space.spaceId}`, {
    method: "PATCH",
    headers: { ...auth, "If-Match": s2Etag },
    body: JSON.stringify({ name: "S2 外部并发改名" }),
  });
  assert.equal(s2OutOfBand.status, 200);
  await page.getByRole("button", { name: "保存更改" }).click();
  await page.waitForTimeout(1500);
  const s2ConflictBody = await page.locator("body").innerText();
  assert(
    s2ConflictBody.includes("表示已被并发修改"),
    "expected a 412 banner; body head: " + s2ConflictBody.slice(0, 1600),
  );
  const s2AfterConflict = await (
    await contractFetch(`${base}/spaces/${s2Space.spaceId}`, {
      headers: { Authorization: auth.Authorization },
    })
  ).json();
  assert.equal(
    s2AfterConflict.name,
    "S2 外部并发改名",
    "the stale UI write must not overwrite the out-of-band change",
  );
  // Remount the settings view so the clean save starts from the conflict-time
  // representation and its fresh ETag.
  await page.goto("about:blank");
  await openSpaces(`?spaceId=${s2Space.spaceId}&tab=settings`);
  await page.getByText("空间基础设置").waitFor({ timeout: 10000 });
  await page.locator('main input[type="text"]').first().fill("S2 空间验收改名");
  await page.getByRole("button", { name: "保存更改" }).click();
  await page.waitForTimeout(1500);
  const s2CleanBody = await page.locator("body").innerText();
  const s2CleanName = (
    await (
      await contractFetch(`${base}/spaces/${s2Space.spaceId}`, {
        headers: { Authorization: auth.Authorization },
      })
    ).json()
  ).name;
  assert(
    s2CleanBody.includes("空间设置已成功保存"),
    "clean rename failed; contract=" +
      s2CleanName +
      " body=" +
      s2CleanBody.slice(
        s2CleanBody.indexOf("空间基础设置"),
        s2CleanBody.indexOf("空间基础设置") + 1200,
      ),
  );
  const s2Renamed = await (
    await contractFetch(`${base}/spaces/${s2Space.spaceId}`, {
      headers: { Authorization: auth.Authorization },
    })
  ).json();
  assert.equal(s2Renamed.name, "S2 空间验收改名");
  console.log(
    "PASS: S2 settings — If-Match save, real 412 without silent overwrite, then clean rename",
  );

  // Viewer: read stays available, creation/write is refused.
  query(
    "UPDATE project_memberships SET role='viewer' WHERE project_id='project-airplm' AND user_id='editor-user';",
  );
  await page.goto("about:blank");
  await page.goto(`${frontendBase}/#/project/airplm/spaces`);
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page.getByRole("heading", { name: "知识空间" }).waitFor({
    timeout: 10000,
  });
  await page.getByRole("button", { name: "新建知识空间" }).click();
  const s2ViewerDialog = page.getByRole("dialog");
  await s2ViewerDialog.locator("input[required]").fill("Viewer 越权空间");
  await s2ViewerDialog.getByRole("button", { name: "确认创建" }).click();
  await page.getByText(/403/).waitFor({ timeout: 10000 });
  const s2ViewerWrite = await contractFetch(
    `${base}/projects/project-airplm/spaces`,
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ name: "Viewer 越权空间契约" }),
    },
  );
  assert.equal(s2ViewerWrite.status, 403);
  query(
    "UPDATE project_memberships SET role='administrator' WHERE project_id='project-airplm' AND user_id='editor-user';",
  );
  console.log(
    "PASS: S2 permissions — viewer reads the real list but createSpace is refused 403 in UI and contract",
  );

  // Archive freezes the Space; the archived settings are read-only and writes 409.
  await page.goto("about:blank");
  await openSpaces(`?spaceId=${s2Space.spaceId}&tab=settings`);
  await page.getByText("空间基础设置").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "归档此空间..." }).click();
  await page.waitForTimeout(800);
  const s2ArchiveBody = await page.locator("body").innerText();
  assert(
    s2ArchiveBody.includes("确认归档此空间"),
    "archive dialog did not open; url=" +
      page.url() +
      " errors=" +
      JSON.stringify(errors) +
      " body tail: " +
      s2ArchiveBody.slice(-900),
  );
  await page.getByRole("button", { name: "确认归档此空间" }).click();
  await page.getByText("当前知识空间已归档").waitFor({ timeout: 10000 });
  const s2Archived = await (
    await contractFetch(`${base}/spaces/${s2Space.spaceId}`, {
      headers: { Authorization: auth.Authorization },
    })
  ).json();
  assert.equal(s2Archived.lifecycle, "archived");
  const s2ArchivedTag = requireTag(
    await contractFetch(`${base}/spaces/${s2Space.spaceId}`, {
      headers: { Authorization: auth.Authorization },
    }),
  );
  const s2FrozenPatch = await contractFetch(
    `${base}/spaces/${s2Space.spaceId}`,
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": s2ArchivedTag },
      body: JSON.stringify({ name: "归档后改名" }),
    },
  );
  assert.equal(s2FrozenPatch.status, 409);
  const s2FrozenCollection = await contractFetch(
    `${base}/spaces/${s2Space.spaceId}/collections`,
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ name: "归档后集合" }),
    },
  );
  assert.equal(s2FrozenCollection.status, 409);
  console.log(
    "PASS: S2 archive — UI archive renders the read-only state; PATCH/createCollection are 409 at the contract",
  );

  // ---- S3 Asset library & picker ------------------------------------------
  /** @param {string} [suffix] */
  const openAssets = async (suffix = "") => {
    await page.goto(`${frontendBase}/#/project/airplm/assets${suffix}`);
    await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: "连接 Core API" }).click();
    await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
    await page.getByRole("button", { name: "连接并加载" }).click();
  };
  await openAssets();
  await page
    .getByRole("heading", { name: "素材库", exact: true })
    .waitFor({ timeout: 10000 });
  const contractAssets = await listAllAuthorized(
    "/projects/project-airplm/assets",
  );
  await page
    .getByText(`已载入 ${contractAssets.length} 项（契约未提供总数）`, {
      exact: true,
    })
    .waitFor();
  await page.getByText(createdAsset.name, { exact: true }).first().waitFor({
    timeout: 15000,
  });
  console.log(
    `PASS: S3 assets — real 401 → connect → ${contractAssets.length} contract assets; citations marked unavailable`,
  );

  await page.getByText(createdAsset.name, { exact: true }).first().click();
  await page.getByText("素材详情与引用快照").waitFor();
  await page
    .getByText("引用信息未开放", { exact: false })
    .first()
    .waitFor({ timeout: 10000 });
  const s3ContractAsset = await (
    await contractFetch(`${base}/assets/${createdAsset.assetId}`, {
      headers: { Authorization: auth.Authorization },
    })
  ).json();
  await page
    .getByText(s3ContractAsset.defaultAltText, { exact: false })
    .first()
    .waitFor();
  await page.getByRole("button", { name: "[编辑]" }).click();
  const s3AltDialog = page.getByRole("dialog", {
    name: "编辑默认替代文本",
  });
  await s3AltDialog
    .locator('textarea[name="defaultAltText"]')
    .fill("S3 浏览器 AltText");
  await s3AltDialog.getByRole("button", { name: "保存更新" }).click();
  await page.getByText("素材默认元数据已更新").waitFor({ timeout: 10000 });
  const s3AltAsset = await (
    await contractFetch(`${base}/assets/${createdAsset.assetId}`, {
      headers: { Authorization: auth.Authorization },
    })
  ).json();
  assert.equal(s3AltAsset.defaultAltText, "S3 浏览器 AltText");

  // Out-of-band update makes the selected representation's ETag stale → 412.
  const s3Tag = requireTag(
    await contractFetch(`${base}/assets/${createdAsset.assetId}`, {
      headers: { Authorization: auth.Authorization },
    }),
  );
  const s3OutOfBand = await contractFetch(
    `${base}/assets/${createdAsset.assetId}`,
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": s3Tag },
      body: JSON.stringify({ defaultAltText: "S3 外部并发 AltText" }),
    },
  );
  assert.equal(s3OutOfBand.status, 200);
  await page.getByRole("button", { name: "[编辑]" }).click();
  await page
    .getByRole("dialog", { name: "编辑默认替代文本" })
    .locator('textarea[name="defaultAltText"]')
    .fill("S3 本地冲突 AltText");
  await page
    .getByRole("dialog", { name: "编辑默认替代文本" })
    .getByRole("button", { name: "保存更新" })
    .click();
  await page.getByText("表示已被并发修改").waitFor({ timeout: 10000 });
  const s3AfterConflict = await (
    await contractFetch(`${base}/assets/${createdAsset.assetId}`, {
      headers: { Authorization: auth.Authorization },
    })
  ).json();
  assert.equal(
    s3AfterConflict.defaultAltText,
    "S3 外部并发 AltText",
    "the stale UI asset write must not overwrite the out-of-band change",
  );
  await page.keyboard.press("Escape");
  await page
    .getByRole("dialog", { name: "编辑默认替代文本" })
    .waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  console.log(
    "PASS: S3 assets — AltText update, real 412 conflict without silent overwrite",
  );

  // Upload real bytes and replace with a new immutable version.
  const s3V1 = Buffer.from("docfabric-s3-v1-bytes");
  const s3V2 = Buffer.from("docfabric-s3-v2-bytes");
  fs.writeFileSync(path.join(temp, "s3-v1.png"), s3V1);
  fs.writeFileSync(path.join(temp, "s3-v2.png"), s3V2);
  const s3UploadName = `s3_upload_${Date.now().toString(36)}.png`;
  // The same assets view is still mounted and connected after the 412 check.
  await page.getByRole("button", { name: "上传素材", exact: true }).click();
  const s3UploadDialog = page.getByRole("dialog", { name: "上传新素材" });
  await s3UploadDialog
    .locator('input[name="file"]')
    .setInputFiles(path.join(temp, "s3-v1.png"));
  await s3UploadDialog.locator('input[name="name"]').fill(s3UploadName);
  await s3UploadDialog
    .locator('input[name="defaultAltText"]')
    .fill("S3 上传素材");
  await s3UploadDialog.getByRole("button", { name: "确认上传" }).click();
  await page.waitForTimeout(1500);
  const s3UploadBody = await page.locator("body").innerText();
  assert(
    s3UploadBody.includes(`${s3UploadName} 已创建`),
    "upload failed; head=" +
      s3UploadBody.slice(0, 400) +
      " | error=" +
      s3UploadBody.slice(
        Math.max(0, s3UploadBody.indexOf("上传失败") - 100),
        s3UploadBody.indexOf("上传失败") + 300,
      ),
  );
  const s3AssetsAfterUpload = await listAllAuthorized(
    "/projects/project-airplm/assets",
  );
  const s3Uploaded = s3AssetsAfterUpload.find((a) => a.name === s3UploadName);
  assert(s3Uploaded, "the uploaded Asset must exist in the real Core");
  const s3ContentV1 = await (
    await contractFetch(
      `${base}/assets/${s3Uploaded.assetId}/versions/1/content`,
      { headers: { Authorization: auth.Authorization } },
    )
  ).json();
  assert.equal(s3ContentV1.content, s3V1.toString("base64"));
  await page.getByText(s3UploadName, { exact: true }).first().click();
  await page.getByRole("button", { name: /替换此素材/ }).click();
  const s3ReplaceDialog = page.getByRole("dialog", {
    name: "替换素材生成新版本",
  });
  await s3ReplaceDialog
    .locator('input[name="file"]')
    .setInputFiles(path.join(temp, "s3-v2.png"));
  await s3ReplaceDialog.getByRole("button", { name: /生成 v2/ }).click();
  await page.getByText("已成功替换为 v2 版本").waitFor({ timeout: 10000 });
  const s3Versions = await listAllAuthorized(
    `/assets/${s3Uploaded.assetId}/versions`,
  );
  assert.equal(s3Versions.length, 2);
  const s3V1After = await (
    await contractFetch(
      `${base}/assets/${s3Uploaded.assetId}/versions/1/content`,
      { headers: { Authorization: auth.Authorization } },
    )
  ).json();
  const s3V2Content = await (
    await contractFetch(
      `${base}/assets/${s3Uploaded.assetId}/versions/2/content`,
      { headers: { Authorization: auth.Authorization } },
    )
  ).json();
  assert.equal(
    s3V1After.content,
    s3V1.toString("base64"),
    "the old immutable version bytes stay intact after replacement",
  );
  assert.equal(s3V2Content.content, s3V2.toString("base64"));
  console.log(
    "PASS: S3 assets — real upload v1, replace appends immutable v2 with both byte sets preserved",
  );

  // The editor picker shares the editor connection and writes the exact assetId.
  const s3Doc = await create(`/spaces/${space.spaceId}/documents`, {
    locale: "zh-CN",
    title: "S3 素材选择器验收",
    audience: "Customer",
    membership: { collectionIds: [], primaryCollectionId: null },
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "s3-body",
          content: [{ type: "text", text: "S3 picker document" }],
        },
      ],
    },
  });
  await page.goto(
    `${frontendBase}/#/project/airplm/documents?documentId=${s3Doc.documentId}`,
  );
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .waitFor({ timeout: 10000 });
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page
    .getByRole("textbox", { name: "文档正文" })
    .waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "插入内容块", exact: true }).click();
  await page.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
  const s3Picker = page.getByRole("dialog", { name: "从项目素材库插入" });
  await s3Picker.waitFor();
  await s3Picker.getByText(s3UploadName, { exact: true }).first().click();
  await s3Picker.getByRole("button", { name: "插入图片" }).click();
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="save-status"]')?.textContent ===
      "已保存",
  );
  const s3DocDraft = await (
    await contractFetch(
      `${base}/documents/${s3Doc.documentId}/draft?locale=zh-CN`,
      { headers: { Authorization: auth.Authorization } },
    )
  ).json();
  /** @param {any} node @returns {any[]} */
  const s3Flatten = (node) => [
    node,
    ...(node.content ?? []).flatMap((/** @type {any} */ child) =>
      s3Flatten(child),
    ),
  ];
  const s3Images = s3Flatten(s3DocDraft.body).filter((n) => n.type === "image");
  assert.equal(s3Images.length, 1);
  assert.equal(s3Images[0].attrs.assetId, s3Uploaded.assetId);
  assert.equal(
    s3Flatten(s3DocDraft.body).some(
      (n) => n.attrs?.assetId === "ast-arch-diagram",
    ),
    false,
    "no fixture assetId may be written into a real KDoc",
  );
  console.log(
    "PASS: S3 picker — the real-mode picker shares the editor connection and inserts the exact assetId",
  );

  query(
    "UPDATE project_memberships SET role='viewer' WHERE project_id='project-airplm' AND user_id='editor-user';",
  );
  await openAssets();
  await page.getByRole("heading", { name: "素材库" }).waitFor();
  await page.getByText(s3UploadName, { exact: true }).first().click();
  await page.getByRole("button", { name: "[编辑]" }).click();
  await page
    .getByRole("dialog", { name: "编辑默认替代文本" })
    .locator('textarea[name="defaultAltText"]')
    .fill("Viewer 越权 AltText");
  await page
    .getByRole("dialog", { name: "编辑默认替代文本" })
    .getByRole("button", { name: "保存更新" })
    .click();
  await page.getByText(/403/).waitFor({ timeout: 10000 });
  const s3ViewerWrite = await contractFetch(
    `${base}/assets/${s3Uploaded.assetId}`,
    {
      method: "PATCH",
      headers: {
        ...auth,
        "If-Match": requireTag(
          await contractFetch(`${base}/assets/${s3Uploaded.assetId}`, {
            headers: { Authorization: auth.Authorization },
          }),
        ),
      },
      body: JSON.stringify({ defaultAltText: "Viewer 越权 AltText" }),
    },
  );
  assert([403, 409, 412].includes(s3ViewerWrite.status));
  query(
    "UPDATE project_memberships SET role='administrator' WHERE project_id='project-airplm' AND user_id='editor-user';",
  );
  console.log(
    "PASS: S3 permissions — viewer reads the library but the AltText write is refused (403)",
  );

  // ---- S4 Snippet library & standalone editor -----------------------------
  const s4Name = `S4 复用内容 ${Date.now().toString(36)}`;
  await page.goto(`${frontendBase}/#/project/airplm/snippets`);
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page
    .getByRole("heading", { name: "复用内容", exact: true })
    .waitFor({ timeout: 10000 });
  const contractSnippets = await listAllAuthorized(
    "/projects/project-airplm/snippets",
  );
  assert(
    contractSnippets.some((snippet) => snippet.snippetId === realSnippetId),
    "the contract list contains the T010 real Snippet",
  );
  await page
    .getByText("企业安全与合规提示（真实 Core）", { exact: true })
    .first()
    .waitFor({ timeout: 20000 });
  assert.equal(
    (await page
      .getByText("企业安全与合规提示（真实 Core）", { exact: true })
      .count()) >= 1,
    true,
    "the library reads real Snippets from the contract",
  );
  await page.getByRole("button", { name: "新建复用内容", exact: true }).click();
  const s4CreateDialog = page.getByRole("dialog", {
    name: "新建复用内容",
  });
  await s4CreateDialog.locator('input[name="name"]').fill(s4Name);
  await s4CreateDialog
    .getByRole("button", { name: "创建并进入编辑器" })
    .click();
  await page.waitForFunction(() => window.location.hash.includes("snippetId="));
  // The editor route is a fresh view: it starts with a real 401 refusal.
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page.locator(".snippet-editor .tiptap").waitFor({ timeout: 10000 });
  const createdSnippets = await listAllAuthorized(
    "/projects/project-airplm/snippets",
  );
  const s4Snippet = createdSnippets.find((s) => s.name === s4Name);
  assert(s4Snippet, "the UI-created Snippet must exist in the real Core");
  const s4Base = `/snippets/${s4Snippet.snippetId}`;
  const s4Draft = async () =>
    contractFetch(`${base}${s4Base}/draft?locale=zh-CN`, {
      headers: { Authorization: auth.Authorization },
    });
  const s4InitialDraft = await (await s4Draft()).json();
  assert.equal(s4InitialDraft.approvedRevision, null);
  await page.locator(".snippet-editor .tiptap").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" S4浏览器草稿");
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="snippet-save-status"]')
        ?.textContent?.includes("工作副本已自动保存"),
    undefined,
    { timeout: 15000 },
  );
  const s4Saved = await (await s4Draft()).json();
  assert(
    JSON.stringify(s4Saved.body).includes("S4浏览器草稿"),
    "the editor WorkingCopy save must persist through the contract",
  );
  console.log(
    "PASS: S4 library/editor — real 401 → connect → UI createSnippet opens the standalone editor and the draft save persists",
  );

  // 412 on a stale draft ETag keeps the local input.
  const s4Etag = requireTag(await s4Draft());
  const s4OutOfBand = await contractFetch(
    `${base}${s4Base}/draft?locale=zh-CN`,
    {
      method: "PUT",
      headers: { ...auth, "If-Match": s4Etag },
      body: JSON.stringify({
        body: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "paragraph",
              id: "s4-external",
              content: [{ type: "text", text: "外部并发草稿" }],
            },
          ],
        },
        expectedApprovedRevision: null,
      }),
    },
  );
  assert.equal(s4OutOfBand.status, 200);
  await page.locator(".snippet-editor .tiptap").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" 本地冲突");
  await page.getByText(/412/).first().waitFor({ timeout: 15000 });
  assert.equal(
    await page
      .locator(".snippet-editor .tiptap")
      .innerText()
      .then((t) => t.includes("本地冲突")),
    true,
    "the local input survives a 412 conflict",
  );
  console.log(
    "PASS: S4 editor — stale draft ETag returns a real 412 and keeps the local input",
  );

  // Reload the editor cleanly, then submit/approve an exact revision.
  await page.goto(`${frontendBase}/#/project/airplm/snippets`);
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page.getByRole("heading", { name: "复用内容" }).waitFor();
  await page.goto(
    `${frontendBase}/#/project/airplm/snippets?snippetId=${s4Snippet.snippetId}`,
  );
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page.locator(".snippet-editor .tiptap").waitFor({ timeout: 10000 });
  await page.locator(".snippet-editor .tiptap").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" 提审内容");
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="snippet-save-status"]')
        ?.textContent?.includes("工作副本已自动保存"),
    undefined,
    { timeout: 15000 },
  );
  await page.getByRole("button", { name: "提交审核" }).click();
  await page
    .getByRole("dialog", { name: "提交审核确认" })
    .getByRole("button", { name: "冻结为新修订" })
    .click();
  await page.getByText(/已冻结为不可变修订 #1/).waitFor({ timeout: 10000 });
  const s4Revisions = await listAllAuthorized(
    `${s4Base}/revisions?locale=zh-CN`,
  );
  assert.equal(s4Revisions.length, 1);
  assert.equal(s4Revisions[0].approvedAt, null);
  await page.getByRole("button", { name: "历史修订" }).click();
  await page
    .getByRole("dialog", { name: "修订历史与批准" })
    .getByRole("button", { name: "批准此修订 (#1)" })
    .click();
  await page.getByText(/修订 #1 已批准/).waitFor({ timeout: 10000 });
  const s4DraftAfterApprove = await (await s4Draft()).json();
  assert.equal(s4DraftAfterApprove.approvedRevision, 1);
  assert.equal(
    query(
      "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND (tablename LIKE '%publication%' OR tablename='sites');",
    ),
    "0",
    "approval does not publish",
  );
  await page.keyboard.press("Escape");
  await page
    .getByRole("dialog", { name: "修订历史与批准" })
    .waitFor({ state: "hidden" });
  console.log(
    "PASS: S4 editor — exact revision freeze, explicit approval, no publication side effect",
  );

  // Explicit consumer upgrade: approve revision 2 at the contract, seed a
  // consumer ref pinned to #1, then upgrade through the editor UI.
  const s4DraftForV2 = await (await s4Draft()).json();
  const s4Freeze2 = await contractFetch(
    `${base}${s4Base}/revisions?locale=zh-CN`,
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        expectedWorkingCopyVersion: s4DraftForV2.workingCopyVersion,
        expectedApprovedRevision: 1,
      }),
    },
  );
  assert.equal(s4Freeze2.status, 201);
  const s4Rev2 = await s4Freeze2.json();
  const s4IdentityTag = requireTag(
    await contractFetch(`${base}${s4Base}`, {
      headers: { Authorization: auth.Authorization },
    }),
  );
  const s4Approve2 = await contractFetch(
    `${base}${s4Base}/revisions/${s4Rev2.revision}/approve?locale=zh-CN`,
    {
      method: "POST",
      headers: {
        ...auth,
        "If-Match": s4IdentityTag,
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify({ expectedApprovedRevision: 1 }),
    },
  );
  assert.equal(s4Approve2.status, 200);
  const s3DocDraftForRef = await (
    await contractFetch(
      `${base}/documents/${s3Doc.documentId}/draft?locale=zh-CN`,
      { headers: { Authorization: auth.Authorization } },
    )
  ).json();
  const s3DocTag = requireTag(
    await contractFetch(
      `${base}/documents/${s3Doc.documentId}/draft?locale=zh-CN`,
      { headers: { Authorization: auth.Authorization } },
    ),
  );
  const s4ConsumerBody = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      ...s3DocDraftForRef.body.content,
      {
        type: "snippetRef",
        id: "s4-consumer-ref",
        attrs: { snippetId: s4Snippet.snippetId, revision: 1 },
      },
    ],
  };
  const s4ConsumerSave = await contractFetch(
    `${base}/documents/${s3Doc.documentId}/draft?locale=zh-CN`,
    {
      method: "PUT",
      headers: { ...auth, "If-Match": s3DocTag },
      body: JSON.stringify({
        title: s3DocDraftForRef.title,
        audience: s3DocDraftForRef.audience,
        applicableProductVersionIds:
          s3DocDraftForRef.applicableProductVersionIds,
        body: s4ConsumerBody,
        expectedApprovedRevision: s3DocDraftForRef.approvedRevision,
      }),
    },
  );
  assert.equal(s4ConsumerSave.status, 200);
  await page.goto(
    `${frontendBase}/#/project/airplm/documents?documentId=${s3Doc.documentId}`,
  );
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .waitFor({ timeout: 10000 });
  await page
    .getByRole("button", { name: "连接 Core API", exact: true })
    .click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page
    .getByRole("textbox", { name: "文档正文" })
    .waitFor({ timeout: 10000 });
  const s4Upgrade = page.locator(
    '[data-testid="snippet-upgrade-s4-consumer-ref"]',
  );
  await s4Upgrade.waitFor({ timeout: 10000 });
  assert(
    (await s4Upgrade.innerText()).includes("#2"),
    "the properties panel offers the latest approved revision #2",
  );
  await s4Upgrade.click();
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="save-status"]')?.textContent ===
      "已保存",
  );
  const s4UpgradedDraft = await (
    await contractFetch(
      `${base}/documents/${s3Doc.documentId}/draft?locale=zh-CN`,
      { headers: { Authorization: auth.Authorization } },
    )
  ).json();
  const s4UpgradedRef = s3Flatten(s4UpgradedDraft.body).find(
    (n) => n.id === "s4-consumer-ref",
  );
  assert.equal(s4UpgradedRef.attrs.revision, 2);
  console.log(
    "PASS: S4 consumer — explicit upgrade updates only the consumer draft to the exact approved revision #2",
  );

  // Viewer write 403 on the standalone editor.
  query(
    "UPDATE project_memberships SET role='viewer' WHERE project_id='project-airplm' AND user_id='editor-user';",
  );
  await page.goto(
    `${frontendBase}/#/project/airplm/snippets?snippetId=${s4Snippet.snippetId}`,
  );
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page.locator(".snippet-editor .tiptap").waitFor({ timeout: 10000 });
  await page.locator(".snippet-editor .tiptap").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Viewer 越权");
  await page.getByText(/403/).first().waitFor({ timeout: 15000 });
  const s4ViewerWrite = await contractFetch(
    `${base}${s4Base}/draft?locale=zh-CN`,
    {
      method: "PUT",
      headers: {
        ...auth,
        "If-Match": requireTag(await s4Draft()),
      },
      body: JSON.stringify({
        body: s4DraftAfterApprove.body,
        expectedApprovedRevision: 1,
      }),
    },
  );
  assert.equal(s4ViewerWrite.status, 403);
  query(
    "UPDATE project_memberships SET role='administrator' WHERE project_id='project-airplm' AND user_id='editor-user';",
  );
  console.log(
    "PASS: S4 permissions — viewer reads but the standalone editor save is refused (403)",
  );

  // Archive freezes all writes while history/references stay readable.
  await page.goto("about:blank");
  await page.goto(
    `${frontendBase}/#/project/airplm/snippets?snippetId=${s4Snippet.snippetId}`,
  );
  await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "连接 Core API" }).click();
  await page.getByLabel("Bearer 凭证").fill(credential.bearerToken);
  await page.getByRole("button", { name: "连接并加载" }).click();
  await page.locator(".snippet-editor .tiptap").waitFor({ timeout: 10000 });
  await page
    .getByRole("button", { name: "归档此复用内容", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "归档确认" })
    .getByRole("button", { name: "确认归档" })
    .click();
  await page.getByText(/已归档：该 Snippet/).waitFor({ timeout: 10000 });
  const s4Archived = await (
    await contractFetch(`${base}${s4Base}`, {
      headers: { Authorization: auth.Authorization },
    })
  ).json();
  assert.equal(s4Archived.lifecycle, "archived");
  const s4FrozenSave = await contractFetch(
    `${base}${s4Base}/draft?locale=zh-CN`,
    {
      method: "PUT",
      headers: {
        ...auth,
        "If-Match": requireTag(await s4Draft()),
      },
      body: JSON.stringify({
        body: s4DraftAfterApprove.body,
        expectedApprovedRevision: 2,
      }),
    },
  );
  assert.equal(s4FrozenSave.status, 409);
  const s4References = await listAllAuthorized(`${s4Base}/references`);
  assert(
    s4References.some(
      (r) => r.documentId === s3Doc.documentId && r.snippetRevision === 2,
    ),
    "archived Snippet references remain readable",
  );
  console.log(
    "PASS: S4 archive — writes freeze (409) while exact references stay readable",
  );

  const frozenDocument = await create(`/spaces/${space.spaceId}/documents`, {
    locale: "zh-CN",
    title: "Parent archive check",
    audience: "Customer",
    membership: { collectionIds: [], primaryCollectionId: null },
    body: { schema: "kdoc", version: 1, type: "document", content: [] },
  });
  let parentSession = new EditorSession(
    client,
    await client.load(frozenDocument.documentId, "zh-CN"),
  );
  query(
    "INSERT INTO users(id,display_name) VALUES('retained-admin','Retained administrator'); INSERT INTO organization_memberships VALUES('editor-org','retained-admin','administrator'); INSERT INTO project_memberships VALUES('project-airplm','retained-admin','administrator'); UPDATE project_memberships SET role='viewer' WHERE project_id='project-airplm' AND user_id='editor-user';",
  );
  const viewer = new EditorSession(
    client,
    await client.load(frozenDocument.documentId, "zh-CN"),
  );
  assert.equal(viewer.writable, false);
  parentSession.change(
    "Edit before permission revoked",
    parentSession.content(),
  );
  await assert.rejects(
    parentSession.save(),
    (error) =>
      error instanceof Error && "status" in error && error.status === 403,
  );
  assert.equal(parentSession.draft.title, "Edit before permission revoked");
  assert.equal(parentSession.writable, false);
  await assert.rejects(
    client.decide(
      rDocId,
      "zh-CN",
      { action: "approve", revision: 2, expectedApprovedRevision: 2 },
      rEdAfterReturn.etag,
      crypto.randomUUID(),
    ),
    (error) =>
      error instanceof Error && "status" in error && error.status === 403,
  );
  // Viewer role forbidden from creating assets
  const viewerCreateAsset = await contractFetch(
    base + "/projects/project-airplm/assets",
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({
        name: "viewer_forbidden.png",
        mediaType: "image/png",
        content: v1Bytes,
      }),
    },
  );
  assert.equal(viewerCreateAsset.status, 403);
  // P2-T011: version governance stays administrator-only (manage_project)
  const viewerCreateVersion = await contractFetch(
    base + "/projects/project-airplm/versions",
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ key: "v-viewer", name: "viewer 越权创建" }),
    },
  );
  assert.equal(viewerCreateVersion.status, 403);

  query(
    "UPDATE project_memberships SET role='administrator' WHERE project_id='project-airplm' AND user_id='editor-user';",
  );
  /** @param {string} route */
  async function archiveParent(route) {
    const response = await contractFetch(base + route, {
      method: "POST",
      headers: {
        Authorization: auth.Authorization,
        "Idempotency-Key": crypto.randomUUID(),
      },
    });
    assert.equal(response.status, 200);
  }
  await archiveParent(`/spaces/${space.spaceId}/archive`);
  parentSession = new EditorSession(
    client,
    await client.load(frozenDocument.documentId, "zh-CN"),
  );
  assert.equal(parentSession.writable, false);
  await assert.rejects(
    client.save(
      frozenDocument.documentId,
      "zh-CN",
      parentSession.draft,
      parentSession.snapshot.draft.etag,
    ),
    (error) =>
      error instanceof Error && "status" in error && error.status === 409,
  );
  const activeSpace = await create("/projects/project-airplm/spaces", {
    name: "Project archive isolation",
  });
  const projectDocument = await create(
    `/spaces/${activeSpace.spaceId}/documents`,
    {
      locale: "zh-CN",
      title: "Project archive check",
      audience: "Customer",
      membership: { collectionIds: [], primaryCollectionId: null },
      body: { schema: "kdoc", version: 1, type: "document", content: [] },
    },
  );
  await archiveParent("/projects/project-airplm/archive");
  // P2-T011: an archived Project freezes version and settings writes while
  // the registry and the Project representation stay readable
  const frozenCreate = await contractFetch(
    base + "/projects/project-airplm/versions",
    {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ key: "v10", name: "归档后创建" }),
    },
  );
  assert.equal(frozenCreate.status, 409);
  assert.equal((await frozenCreate.json()).code, "ARCHIVED");
  const frozenProjectRead = await contractFetch(
    base + "/projects/project-airplm",
    { headers: { Authorization: auth.Authorization } },
  );
  assert.equal(frozenProjectRead.status, 200);
  const frozenSettings = await contractFetch(
    base + "/projects/project-airplm",
    {
      method: "PATCH",
      headers: { ...auth, "If-Match": etagOf(frozenProjectRead) },
      body: JSON.stringify({ name: "归档后改名" }),
    },
  );
  assert.equal(frozenSettings.status, 409);
  const frozenList = await contractFetch(
    base + "/projects/project-airplm/versions?limit=100",
    { headers: { Authorization: auth.Authorization } },
  );
  assert.equal(frozenList.status, 200);
  assert((await frozenList.json()).items.length >= 4);
  const projectSession = new EditorSession(
    client,
    await client.load(projectDocument.documentId, "zh-CN"),
  );
  assert.equal(projectSession.writable, false);
  await assert.rejects(
    client.save(
      projectDocument.documentId,
      "zh-CN",
      projectSession.draft,
      projectSession.snapshot.draft.etag,
    ),
    (error) =>
      error instanceof Error && "status" in error && error.status === 409,
  );
  console.log(
    "PASS: real viewer/read-only and edit permission revoked mid-session; Space and Project archive independently freeze editor writes",
  );
  assert.deepEqual(errors, []);
  console.log(
    `PASS: real React/Tiptap browser → formal HTTP → PostgreSQL load/edit/Enter/save/archive; ${captures} requests AND responses validated against OpenAPI; no credentials logged`,
  );
} finally {
  await browser?.close();
  if (frontend) {
    const closingFrontend = frontend;
    await new Promise((r) => closingFrontend.close(r));
  }
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await once(server, "exit");
  }
  spawnSync("docker", ["rm", "-fv", container], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", storageContainer], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
