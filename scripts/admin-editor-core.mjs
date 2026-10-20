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
  page.on("pageerror", (e) => errors.push(e.message));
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
  await page.getByRole("button", { name: "归档", exact: true }).click();
  await page.getByRole("button", { name: "确认归档", exact: true }).click();
  await page.getByText(/文档、空间或项目已冻结/).waitFor();
  await assert.rejects(
    client.save(id, "zh-CN", session.draft, afterBrowser.draft.etag),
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
