// P3-T019 real-stack author journey: disposable PostgreSQL + RustFS +
// Meilisearch, the real Core (with the authorized KDoc V2 write switch on) and
// Worker processes, two same-name public Sites, an unreadable Document, the
// real admin console (built with the console cross-site flag) behind a
// same-origin Core proxy, three real static Astro reader builds behind the
// local managed HTTPS entrypoint, and Chromium author/reader journeys. A final
// phase restarts Core with the write switch closed to prove the stopped-write
// deployment still reads the written V2 draft and saves the explicit V1
// projection. Fixture or contract passes never substitute for this run.
// @ts-nocheck -- full-stack harness with ad-hoc docker/browser shapes; the same
// convention as the other end-to-end evidence scripts.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";
import { serveConsole } from "./admin-search-navigation-browser.mjs";

const root = process.cwd();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-author-"));
const screenshots = path.join(root, "docs/issues/evidence/screenshots");
fs.mkdirSync(screenshots, { recursive: true });
const pg = `docfabric-author-${process.pid}`;
const s3 = `${pg}-storage`;
const meili = `${pg}-meili`;
const db = "cross_site_author";
const manifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const meiliImage = (() => {
  const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin the Meilisearch image by digest");
  return match[1];
})();
const children = [];
const servers = [];
let browser;
let core;

const command = (bin, args, options = {}) => {
  const result = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(result.status, 0, `${bin} failed: ${result.stderr}`);
  return result.stdout.trim();
};
const docker = (args) => command("docker", args);
const query = (sql) =>
  command(
    "docker",
    [
      "exec",
      "-i",
      pg,
      "psql",
      "-U",
      "postgres",
      "-X",
      "-At",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      db,
    ],
    { input: sql },
  );
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const freePort = async () => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  server.close();
  return port;
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {string} base @param {string} token */
async function api(base, token, method, route, body, extraHeaders = {}) {
  const headers = { accept: "application/json", ...extraHeaders };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method === "POST" || method === "PUT") {
    headers["idempotency-key"] = crypto.randomBytes(16).toString("hex");
  }
  const response = await fetch(`${base}/api/v1${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  const decoded = raw ? JSON.parse(raw) : {};
  return {
    status: response.status,
    body: decoded,
    etag: response.headers.get("etag"),
    raw,
  };
}
const expect = (result, status, label = "") => {
  assert.equal(
    result.status,
    status,
    `${label} -> ${result.status}: ${result.raw.slice(0, 300)}`,
  );
  return result;
};
const kdocV1 = (text) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "heading",
      id: "anchor-1",
      attrs: { level: 2 },
      content: [{ type: "text", text: "Section " + text }],
    },
    { type: "paragraph", id: "p-1", content: [{ type: "text", text }] },
  ],
});
const v2Body = (targetSite, targetDocument, blockId, label) => ({
  schema: "kdoc",
  version: 2,
  type: "document",
  content: [
    {
      type: "heading",
      id: "anchor-1",
      attrs: { level: 2 },
      content: [{ type: "text", text: "Author source guide" }],
    },
    {
      type: "paragraph",
      id: "cs-p1",
      content: [
        {
          type: "text",
          text: "Source introduction paragraph",
        },
      ],
    },
    {
      type: "paragraph",
      id: "cs-p2",
      content: [{ type: "text", text: "Cross-site body paragraph." }],
    },
    {
      type: "crossSiteDocumentRef",
      id: "cs-ref",
      attrs: {
        siteId: targetSite,
        documentId: targetDocument,
        ...(blockId ? { blockId } : {}),
        label,
      },
    },
  ],
});

async function publishDocViaApi(base, token, space, title, body) {
  const created = expect(
    await api(base, token, "POST", `/spaces/${space}/documents`, {
      locale: "en",
      title,
      audience: "Public",
      body,
      membership: { collectionIds: [], primaryCollectionId: null },
    }),
    201,
    "createDocument",
  );
  const document = created.body.documentId;
  const draft = await api(
    base,
    token,
    "GET",
    `/documents/${document}/draft?locale=en`,
  );
  const saved = expect(
    await api(
      base,
      token,
      "PUT",
      `/documents/${document}/draft?locale=en`,
      {
        expectedApprovedRevision: draft.body.approvedRevision,
        title,
        audience: "Public",
        applicableProductVersionIds: [],
        body,
      },
      { "if-match": draft.etag },
    ),
    200,
    "saveWorkingCopy",
  );
  const frozen = expect(
    await api(
      base,
      token,
      "POST",
      `/documents/${document}/revisions?locale=en`,
      {
        expectedWorkingCopyVersion: saved.body.workingCopyVersion,
        expectedApprovedRevision: saved.body.approvedRevision,
      },
    ),
    201,
    "createRevision",
  );
  const revision = frozen.body.revision;
  const editorial = await api(
    base,
    token,
    "GET",
    `/documents/${document}/editorial?locale=en`,
  );
  expect(
    await api(
      base,
      token,
      "POST",
      `/documents/${document}/editorial?locale=en`,
      {
        action: "submit",
        revision,
        expectedApprovedRevision: editorial.body.approvedRevision,
      },
      { "if-match": editorial.etag },
    ),
    200,
    "submit",
  );
  const review = await api(
    base,
    token,
    "GET",
    `/documents/${document}/editorial?locale=en`,
  );
  expect(
    await api(
      base,
      token,
      "POST",
      `/documents/${document}/editorial?locale=en`,
      {
        action: "approve",
        revision,
        expectedApprovedRevision: review.body.approvedRevision,
        reason: "cross-site author acceptance",
      },
      { "if-match": review.etag },
    ),
    200,
    "approve",
  );
  return document;
}

async function createSite(base, token, name, space) {
  const created = expect(
    await api(base, token, "POST", "/projects/xaproj/sites", {
      name,
      template: "help-center",
      ownerUserId: "xaadmin",
    }),
    201,
    "createSite",
  );
  const site = created.body.siteId;
  const read = await api(base, token, "GET", `/sites/${site}`);
  const draft = read.body.draft;
  draft.accessMode = "public";
  draft.enabledLocales = ["en"];
  draft.missingLocalePolicy = "hide";
  expect(
    await api(base, token, "PUT", `/sites/${site}/draft`, draft, {
      "if-match": read.etag,
    }),
    200,
    "saveSiteDraft",
  );
  const sources = await api(base, token, "GET", `/sites/${site}/sources`);
  expect(
    await api(
      base,
      token,
      "PUT",
      `/sites/${site}/sources`,
      {
        sources: [
          { kind: "space", label: "Space", spaceId: space, collectionId: null },
        ],
      },
      { "if-match": sources.etag },
    ),
    200,
    "replaceSiteSources",
  );
  return site;
}

async function publishSite(base, token, site) {
  const snapshot = expect(
    await api(base, token, "POST", `/sites/${site}/publications`, {}),
    201,
    "createSitePublication",
  );
  const publication = snapshot.body.publicationId;
  const queued = expect(
    await api(
      base,
      token,
      "POST",
      `/sites/${site}/publications/${publication}/builds`,
      { retryOf: null },
    ),
    201,
    "createPublicationBuild",
  );
  const build = queued.body.buildId;
  for (let i = 0; i < 300; i++) {
    const state = query(
      `SELECT state FROM publication_builds WHERE id='${build}'`,
    );
    if (state === "succeeded" || state === "failed") break;
    await wait(100);
  }
  const state = query(
    `SELECT state FROM publication_builds WHERE id='${build}'`,
  );
  const error = query(
    `SELECT coalesce(error,'') FROM publication_builds WHERE id='${build}'`,
  );
  assert.equal(state, "succeeded", `build ${build} is ${state} (${error})`);
  const comparison = await api(
    base,
    token,
    "GET",
    `/sites/${site}/builds/${build}/activation`,
  );
  expect(
    await api(
      base,
      token,
      "POST",
      `/sites/${site}/builds/${build}/activation`,
      {
        confirmed: true,
        comparisonToken: comparison.body.comparisonToken,
      },
    ),
    201,
    "activateSitePublication",
  );
  return { publication, build };
}

const staticServerFor = (directory) =>
  http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    let file = path.join(
      directory,
      decodeURIComponent(url.pathname).replace(/\/+$/, ""),
    );
    if (fs.existsSync(file) && fs.statSync(file).isDirectory())
      file = path.join(file, "index.html");
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory())
      file = path.join(directory, "404.html");
    const type =
      {
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".svg": "image/svg+xml",
        ".png": "image/png",
      }[path.extname(file)] ?? "application/octet-stream";
    response.writeHead(200, { "content-type": type });
    fs.createReadStream(file).pipe(response);
  });

try {
  docker([
    "run",
    "-d",
    "--name",
    pg,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    `POSTGRES_DB=${db}`,
    "-p",
    "127.0.0.1::5432",
    manifest.image,
  ]);
  for (let i = 0; i < 200; i++) {
    const probe = spawnSync(
      "docker",
      [
        "exec",
        pg,
        "psql",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-d",
        db,
        "-c",
        "SELECT 1",
      ],
      { stdio: "ignore" },
    );
    if (probe.status === 0) break;
    await wait(100);
  }
  query(migrationSQL(loadMigrations()));
  const object = await startObjectStorage(s3);
  const meiliKey =
    "cross-site-author-" + crypto.randomBytes(12).toString("hex");
  docker([
    "run",
    "-d",
    "--name",
    meili,
    "--publish",
    "127.0.0.1::7700",
    "--env",
    "MEILI_ENV=development",
    "--env",
    "MEILI_NO_ANALYTICS=true",
    "--env",
    `MEILI_MASTER_KEY=${meiliKey}`,
    meiliImage,
  ]);
  const meiliPort = docker(["port", meili, "7700/tcp"]).split(":").at(-1);
  const meiliBase = `http://127.0.0.1:${meiliPort}`;
  let meiliReady = false;
  for (let i = 0; i < 200; i++) {
    try {
      if ((await fetch(`${meiliBase}/health`)).ok) {
        meiliReady = true;
        break;
      }
    } catch {
      /* not ready */
    }
    await wait(100);
  }
  assert.ok(meiliReady, "meilisearch did not become ready");
  const pgPort = docker(["port", pg, "5432/tcp"]).split(":").at(-1);
  const corePort = await freePort();
  const ports = {
    source: await freePort(),
    targetA: await freePort(),
    targetB: await freePort(),
    proxy: 8443,
  };
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: db,
    PGSSLMODE: "disable",
    ...object.env,
    DOCFABRIC_S3_BUCKET: "docfabric-author",
    DOCFABRIC_S3_PREFIX: "cross-site-author/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
    DOCFABRIC_NAVIGATION_DEBUG: "1",
    PATH: `${process.env.HOME}/.go/go1.25.5/bin:${process.env.PATH}`,
  };
  const adminToken = "xa-admin-" + crypto.randomBytes(24).toString("hex");
  const editorToken = "xa-editor-" + crypto.randomBytes(24).toString("hex");
  const consoleToken = "xa-console-" + crypto.randomBytes(24).toString("hex");
  query(`INSERT INTO organizations(id,name) VALUES('xaorg','X Site Authors');
 INSERT INTO users(id,display_name) VALUES('xaadmin','Author Admin'),('xaedit','Author Editor');
 INSERT INTO organization_memberships VALUES('xaorg','xaadmin','administrator'),('xaorg','xaedit','editor');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('xaproj','xaorg','X Site Project','en','xa0');
 INSERT INTO project_memberships VALUES('xaproj','xaadmin','administrator'),('xaproj','xaedit','editor');
 INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES
  ('${hash(adminToken)}','xaadmin',clock_timestamp()+interval '1 day'),
  ('${hash(editorToken)}','xaedit',clock_timestamp()+interval '1 day');
 INSERT INTO auth_sessions(id,organization_id,user_id,provider_id,auth_method,token_hash,expires_at) VALUES
  ('sess_xaadmin','xaorg','xaadmin',NULL,'password','${hash(consoleToken)}',clock_timestamp()+interval '1 day');
 INSERT INTO spaces(id,project_id,name) VALUES
  ('xasrc','xaproj','Source'),('xatgt','xaproj','Target'),('xatgt2','xaproj','Target Two'),('xasecret','xaproj','Secret');`);

  const startCore = async (crossSiteWrites) => {
    const child = spawn(
      `${process.env.HOME}/.go/go1.25.5/bin/go`,
      ["run", "./cmd/server"],
      {
        cwd: path.join(root, "backend"),
        env: {
          ...env,
          DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}`,
          ...(crossSiteWrites
            ? {
                DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS: "true",
                DOCFABRIC_INLINE_DOCUMENT_LINKS: "true",
              }
            : {
                DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS: "false",
                DOCFABRIC_INLINE_DOCUMENT_LINKS: "false",
              }),
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      },
    );
    children.push(child);
    core = child;
    let log = "";
    child.stdout.on("data", (chunk) => (log += chunk));
    child.stderr.on("data", (chunk) => {
      log += chunk;
      if (process.env.DOCFABRIC_AUTHOR_DEBUG === "1")
        process.stderr.write(chunk);
    });
    const base = `http://127.0.0.1:${corePort}`;
    let ready = false;
    for (let i = 0; i < 400; i++) {
      try {
        if ((await fetch(`${base}/readyz`)).ok) {
          ready = true;
          break;
        }
      } catch {
        /* not ready */
      }
      await wait(100);
    }
    assert.ok(ready, `core failed to start: ${log.slice(-2000)}`);
    return base;
  };
  let base = await startCore(true);
  const worker = spawn(
    `${process.env.HOME}/.go/go1.25.5/bin/go`,
    ["run", "./cmd/worker"],
    {
      cwd: path.join(root, "backend"),
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  children.push(worker);
  let workerLog = "";
  worker.stdout.on("data", (chunk) => (workerLog += chunk));
  worker.stderr.on("data", (chunk) => (workerLog += chunk));

  // ---- Target heads: two same-name Sites, one unreadable Document ----------
  const probe = "P3T019-PROBE-" + crypto.randomBytes(8).toString("hex");
  const targetBody = (text) => ({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: "anchor-1",
        attrs: { level: 2 },
        content: [{ type: "text", text: "目标小节 " + text }],
      },
      {
        type: "paragraph",
        id: "p-1",
        content: [{ type: "text", text: text + " " + probe }],
      },
    ],
  });
  const targetA = await publishDocViaApi(
    base,
    adminToken,
    "xatgt",
    "P3T019-TARGET-ALPHA",
    targetBody("Alpha"),
  );
  const targetB = await publishDocViaApi(
    base,
    adminToken,
    "xatgt2",
    "P3T019-TARGET-BETA",
    targetBody("Beta"),
  );
  const secretDoc = await publishDocViaApi(
    base,
    adminToken,
    "xasecret",
    "P3T019-SECRET-ROADMAP",
    targetBody("Secret"),
  );
  const permissions = await api(
    base,
    adminToken,
    "GET",
    `/projects/xaproj/permissions?spaceId=xasecret&documentId=${secretDoc}`,
  );
  expect(
    await api(
      base,
      adminToken,
      "PUT",
      `/projects/xaproj/permissions?spaceId=xasecret&documentId=${secretDoc}`,
      { userId: "xaedit", role: null, mode: "custom" },
      { "if-match": permissions.etag },
    ),
    200,
    "updatePermissions",
  );
  const siteA = await createSite(base, adminToken, "XA 帮助中心", "xatgt");
  const siteB = await createSite(base, adminToken, "XA 帮助中心", "xatgt2");
  const siteS = await createSite(base, adminToken, "XA 来源站", "xasrc");
  await publishSite(base, adminToken, siteA);
  await publishSite(base, adminToken, siteB);
  const rendererUrlFor = (site) => {
    if (site === siteA) return `http://127.0.0.1:${ports.targetA}`;
    if (site === siteB) return `http://127.0.0.1:${ports.targetB}`;
    return `http://127.0.0.1:${ports.source}`;
  };
  const entrypoint = (site, host) => {
    const id = "xa_ept_" + hash(site + host).slice(0, 24);
    query(`INSERT INTO site_entrypoints(id,site_id,host,base_path,renderer_url,priority,verified,verified_at,metadata_version)
 VALUES('${id}','${site}','${host}','','${rendererUrlFor(site)}',0,true,now(),'tok_${id}')`);
    return id;
  };
  entrypoint(siteA, "target-a.xa.test:8443");
  entrypoint(siteB, "target-b.xa.test:8443");
  entrypoint(siteS, "source-xa.test:8443");

  // ---- Author write path through the real API ------------------------------
  const sourceDoc = await publishDocViaApi(
    base,
    adminToken,
    "xasrc",
    "P3T019 来源文档",
    kdocV1("Source introduction paragraph"),
  );

  const sourceDraft = await api(
    base,
    editorToken,
    "GET",
    `/documents/${sourceDoc}/draft?locale=en`,
  );
  const secretAttempt = await api(
    base,
    editorToken,
    "PUT",
    `/documents/${sourceDoc}/draft?locale=en`,
    {
      expectedApprovedRevision: sourceDraft.body.approvedRevision,
      title: "P3T019 来源文档",
      audience: "Public",
      applicableProductVersionIds: [],
      body: v2Body(siteA, secretDoc, "anchor-1", "Secret card"),
    },
    { "if-match": sourceDraft.etag },
  );
  expect(secretAttempt, 422, "unreadable target rejected");
  assert.equal(secretAttempt.body.code, "VALIDATION_FAILED");
  assert(
    !secretAttempt.raw.includes(secretDoc) &&
      !secretAttempt.raw.includes("SECRET-ROADMAP"),
    "masked rejection must not echo the target identity",
  );
  // The working-copy ETag is principal-bound, so the administrator fetches its
  // own current draft before the probe.
  const adminDraft = await api(
    base,
    adminToken,
    "GET",
    `/documents/${sourceDoc}/draft?locale=en`,
  );
  const foreign = await api(
    base,
    adminToken,
    "PUT",
    `/documents/${sourceDoc}/draft?locale=en`,
    {
      expectedApprovedRevision: adminDraft.body.approvedRevision,
      title: "P3T019 来源文档",
      audience: "Public",
      applicableProductVersionIds: [],
      body: v2Body("missing-site", targetA, "anchor-1", "Missing"),
    },
    { "if-match": adminDraft.etag },
  );
  expect(foreign, 422, "foreign/missing target rejected");
  const targetsEditor = expect(
    await api(
      base,
      editorToken,
      "GET",
      "/projects/xaproj/cross-site-document-targets?locale=en&limit=100",
    ),
    200,
    "listCrossSiteDocumentTargets",
  );
  const pairs = targetsEditor.body.items.map(
    (item) => `${item.siteId}|${item.documentId}`,
  );
  assert(pairs.includes(`${siteA}|${targetA}`), "target A pair missing");
  assert(pairs.includes(`${siteB}|${targetB}`), "target B pair missing");
  assert(
    !pairs.some((pair) => pair.endsWith("|" + secretDoc)),
    "unreadable target listed",
  );
  assert(
    !JSON.stringify(targetsEditor.body).includes("SECRET-ROADMAP"),
    "read must not disclose the hidden title",
  );
  const targetsAdmin = expect(
    await api(
      base,
      adminToken,
      "GET",
      "/projects/xaproj/cross-site-document-targets?locale=en&limit=100",
    ),
    200,
    "listCrossSiteDocumentTargets(admin)",
  );
  assert(
    targetsAdmin.body.items.some((item) => item.documentId === secretDoc),
    "administrator must see the readable Secret Document",
  );
  const bounded = expect(
    await api(
      base,
      editorToken,
      "GET",
      "/projects/xaproj/cross-site-document-targets?locale=en&limit=1",
    ),
    200,
    "listCrossSiteDocumentTargets(limit=1)",
  );
  assert(bounded.body.nextCursor, "cursor expected");
  const staleCursor = await api(
    base,
    editorToken,
    "GET",
    `/projects/xaproj/cross-site-document-targets?locale=en&limit=1&cursor=${encodeURIComponent(bounded.body.nextCursor)}&query=zzz`,
  );
  expect(staleCursor, 400, "scope-changed cursor rejected");
  assert.equal(staleCursor.body.code, "INVALID_CURSOR");

  // ---- Real console: author entry, editing and save flows ------------------
  command("pnpm", ["--dir", "apps/admin-web", "build"], {
    env: { ...process.env, VITE_DOCFABRIC_CROSS_SITE_DOCUMENT_LINKS: "true" },
  });
  const { server: consoleServer, origin } = await serveConsole(
    `http://127.0.0.1:${corePort}`,
  );
  servers.push(consoleServer);
  browser = await chromium.launch({
    args: [
      "--host-resolver-rules=MAP source-xa.test 127.0.0.1,MAP target-a.xa.test 127.0.0.1,MAP target-b.xa.test 127.0.0.1",
    ],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
  });
  await context.addCookies([
    {
      name: "docfabric_session",
      value: consoleToken,
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
      secure: false,
    },
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const pickerResponses = [];
  page.on("response", (response) => {
    if (response.url().includes("cross-site-document-targets"))
      pickerResponses.push(`${response.status()} ${response.url()}`);
  });
  const shot = (name) =>
    page.screenshot({
      path: path.join(screenshots, name + ".png"),
      animations: "disabled",
    });
  const route = (id) =>
    `${origin}/#/project/xaproj/documents?documentId=${id}&locale=en`;
  const editor = page.getByRole("textbox", { name: "文档正文" });
  const dialog = page.getByRole("dialog", {
    name: /插入跨站点文档引用|更换跨站点文档引用/,
  });
  const keyword = dialog.getByRole("searchbox", { name: "关键词" });
  const blockCard = (id) =>
    editor.locator(`.kdoc-cross-site-ref[data-block-id="${id}"]`);
  const labelInput = dialog.getByRole("textbox", { name: /作者文字/ });
  const waitForSave = async () => {
    // The offline banner clears asynchronously after the online event; retry
    // the explicit save once before failing.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = page
        .waitForResponse(
          (r) =>
            r.url().includes(`/documents/${sourceDoc}/draft`) &&
            r.request().method() === "PUT",
          { timeout: 10_000 },
        )
        .catch(() => null);
      await page.keyboard.press("Control+s");
      const result = await response;
      if (result && result.status() === 200) {
        await page.getByText("已保存", { exact: true }).first().waitFor();
        return;
      }
      await wait(500);
    }
    throw new Error("draft save did not succeed");
  };
  const openPicker = async () => {
    await page.waitForFunction(
      () =>
        document.querySelector(".tiptap")?.getAttribute("contenteditable") ===
        "true",
    );
    // Ensure an empty trailing paragraph, select it, and use the block-rail
    // insert menu (the same pointer path a keyboard user reaches with "/").
    const target = editor.locator("p").last();
    await target.scrollIntoViewIfNeeded();
    await target.click();
    await page.waitForFunction(() =>
      Boolean(document.activeElement?.closest?.(".tiptap")),
    );
    if ((await target.innerText()).trim() !== "") {
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
    }
    const emptyBlock = editor.locator("p").last();
    await emptyBlock.click();
    const handle = page.getByRole("button", {
      name: "插入内容块",
      exact: true,
    });
    await handle.waitFor();
    await handle.click();
    await page
      .getByRole("menuitem", { name: "跨站点文档引用", exact: true })
      .click();
    await keyword.waitFor();
  };
  const latestCardId = async () =>
    await editor
      .locator(".kdoc-cross-site-ref")
      .last()
      .getAttribute("data-block-id");

  await page.goto(route(sourceDoc));
  await editor.waitFor();

  // X01: same-name Sites are distinguished; only the explicit target is saved.
  await openPicker();
  await keyword.fill("TARGET-ALPHA");
  // The published hint distinguishes the pair served by the requested Locale;
  // every row is a (Site, Document) pair, so two same-name Sites both appear.
  const alphaRow = dialog
    .locator("li button")
    .filter({ hasText: "已上线" })
    .first();
  try {
    await alphaRow.waitFor();
  } catch (error) {
    console.error(
      "PICKER DIAG",
      JSON.stringify(pickerResponses),
      await dialog.locator("button").count(),
      JSON.stringify(await dialog.locator("button").allInnerTexts()),
    );
    throw error;
  }
  const alphaText = await alphaRow.innerText();
  assert(
    alphaText.includes("XA 帮助中心"),
    "site name missing in row: " + alphaText,
  );
  await shot("P3-T019-picker-1440");
  await alphaRow.click();
  // The section radio carries the target heading's own title.
  await dialog.getByRole("radio", { name: /目标小节 Alpha/ }).waitFor();
  await dialog.getByRole("radio", { name: /目标小节 Alpha/ }).check();
  assert.equal(await labelInput.inputValue(), "P3T019-TARGET-ALPHA");
  await labelInput.fill("Author card for Alpha");
  await dialog.getByRole("button", { name: "插入引用", exact: true }).click();
  const refBlockId = await latestCardId();
  assert(refBlockId, "cross-site block id missing");
  await blockCard(refBlockId).getByText("Author card for Alpha").waitFor();
  await waitForSave();
  await page.reload();
  await editor.waitFor();
  await blockCard(refBlockId).getByText("Author card for Alpha").waitFor();
  // 更换目标 reads the current identity; cancel keeps everything unchanged.
  await blockCard(refBlockId).getByRole("button", { name: "更换目标" }).click();
  await labelInput.waitFor();
  assert.equal(await labelInput.inputValue(), "Author card for Alpha");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });

  // X01 inline: select author text, insert a cross-site link, read it back.
  const paragraph = editor.locator("p", {
    hasText: "Source introduction paragraph",
  });
  await paragraph.click();
  await page.keyboard.press("Home");
  for (let i = 0; i < "Source introduction".length; i += 1)
    await page.keyboard.press("Shift+ArrowRight");
  await page
    .getByRole("button", { name: "插入跨站点文档链接", exact: true })
    .click();
  await keyword.waitFor();
  await keyword.fill("TARGET-BETA");
  await dialog
    .locator("li button")
    .filter({ hasText: "已上线" })
    .first()
    .click();
  await dialog.getByRole("radio", { name: "整篇文档" }).check();
  await labelInput.fill("Beta inline label");
  await dialog.getByRole("button", { name: "插入引用", exact: true }).click();
  await waitForSave();
  const draftAfterInline = await api(
    base,
    editorToken,
    "GET",
    `/documents/${sourceDoc}/draft?locale=en`,
  );
  expect(draftAfterInline, 200, "draft after inline");
  assert.equal(draftAfterInline.body.body.version, 2, "V2 written with refs");
  assert(
    JSON.stringify(draftAfterInline.body.body).includes(
      "crossSiteDocumentLink",
    ),
    "inline mark persisted",
  );
  assert(
    JSON.stringify(draftAfterInline.body.body).includes(targetB),
    "explicit target saved",
  );
  await page.reload();
  await editor.waitFor();
  await blockCard(refBlockId).waitFor();
  assert.equal(
    await editor.locator(".kdoc-cross-site-ref").count(),
    1,
    "only one explicit cross-site block",
  );
  await shot("P3-T019-editor-cross-site");

  // X13: 390px picker stays usable without horizontal overflow; Escape closes
  // and the dialog restores focus.
  await page.setViewportSize({ width: 390, height: 844 });
  await openPicker();
  await keyword.fill("TARGET-ALPHA");
  await dialog
    .locator("li button")
    .filter({ hasText: "已上线" })
    .first()
    .waitFor();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert(overflow <= 1, `horizontal overflow ${overflow}px at 390px`);
  await shot("P3-T019-picker-390");
  await keyword.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1440, height: 950 });

  // X13: offline keeps the input and blocks silent writes.
  await context.setOffline(true);
  await editor.locator("p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" offline");
  await page.getByText("离线", { exact: false }).first().waitFor();
  await page.waitForFunction(
    () => document.querySelector(".tiptap")?.textContent?.includes("offline"),
    undefined,
    { timeout: 5_000 },
  );
  // Reconnecting keeps the local input and asks for an explicit retry with the
  // original basis (the offline episode pauses autosave by design).
  await context.setOffline(false);
  const retrySave = page.getByRole("button", { name: "用原基准重试保存" });
  await retrySave.waitFor();
  const retryResponse = page.waitForResponse(
    (r) =>
      r.url().includes(`/documents/${sourceDoc}/draft`) &&
      r.request().method() === "PUT",
  );
  await retrySave.click();
  assert.equal((await retryResponse).status(), 200, "offline retry save");
  await page.getByText("已保存", { exact: true }).first().waitFor();

  // X13: a 412 conflict preserves the local input and stops autosave.
  const second = await context.newPage();
  await second.goto(route(sourceDoc));
  const secondEditor = second.getByRole("textbox", { name: "文档正文" });
  await secondEditor.waitFor();
  await editor.locator("p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" first");
  await waitForSave();
  await secondEditor.locator("p").first().click();
  await second.keyboard.press("End");
  await second.keyboard.type(" stale");
  const conflict = second.waitForResponse(
    (r) =>
      r.url().includes(`/documents/${sourceDoc}/draft`) &&
      r.request().method() === "PUT",
  );
  await second.keyboard.press("Control+s");
  assert.equal((await conflict).status(), 412, "stale save must conflict");
  await second.getByText("本地输入已保留", { exact: false }).first().waitFor();
  assert(
    (await secondEditor.innerText()).includes("stale"),
    "local input must be preserved",
  );
  await shot("P3-T019-conflict-retained");
  await second.close();
  assert.deepEqual(pageErrors, [], "console page errors");

  // ---- Approval path: the editor submits, the administrator approves ------
  const draftForApproval = await api(
    base,
    editorToken,
    "GET",
    `/documents/${sourceDoc}/draft?locale=en`,
  );
  const frozen = expect(
    await api(
      base,
      editorToken,
      "POST",
      `/documents/${sourceDoc}/revisions?locale=en`,
      {
        expectedWorkingCopyVersion: draftForApproval.body.workingCopyVersion,
        expectedApprovedRevision: draftForApproval.body.approvedRevision,
      },
    ),
    201,
    "cross-site revision",
  );
  const revision = frozen.body.revision;
  const editorial = await api(
    base,
    editorToken,
    "GET",
    `/documents/${sourceDoc}/editorial?locale=en`,
  );
  expect(
    await api(
      base,
      editorToken,
      "POST",
      `/documents/${sourceDoc}/editorial?locale=en`,
      {
        action: "submit",
        revision,
        expectedApprovedRevision: editorial.body.approvedRevision,
      },
      { "if-match": editorial.etag },
    ),
    200,
    "cross-site submit",
  );
  const review = await api(
    base,
    adminToken,
    "GET",
    `/documents/${sourceDoc}/editorial?locale=en`,
  );
  expect(
    await api(
      base,
      adminToken,
      "POST",
      `/documents/${sourceDoc}/editorial?locale=en`,
      {
        action: "approve",
        revision,
        expectedApprovedRevision: review.body.approvedRevision,
        reason: "cross-site author acceptance",
      },
      { "if-match": review.etag },
    ),
    200,
    "cross-site approve",
  );

  // ---- Preview: exact source projection, opaque links, stale on edit -------
  const preview = expect(
    await api(base, adminToken, "POST", `/sites/${siteS}/previews`, {}),
    201,
    "createSitePreview",
  );
  const previewPublication = preview.body.publicationId;
  const previewBuild = expect(
    await api(
      base,
      adminToken,
      "POST",
      `/sites/${siteS}/previews/${preview.body.previewId}/builds`,
      {},
    ),
    201,
    "createSitePreviewBuild",
  );
  for (let i = 0; i < 300; i++) {
    if (
      query(
        `SELECT state FROM publication_builds WHERE id='${previewBuild.body.buildId}'`,
      ) === "succeeded"
    )
      break;
    await wait(100);
  }
  const previewManifest = query(
    `SELECT manifest::text FROM publications WHERE id='${previewPublication}'`,
  );
  for (const forbidden of [targetA, targetB, "P3T019-TARGET-ALPHA", probe]) {
    assert(
      !previewManifest.includes(forbidden),
      `preview projection leaks ${forbidden}`,
    );
  }
  assert(
    previewManifest.includes("Author card for Alpha"),
    "preview keeps the author label",
  );
  const previewReader = query(
    `SELECT encode(reader,'escape') FROM publication_cross_site_candidates WHERE publication_id='${previewPublication}'`,
  );
  assert(
    /[a-f0-9]{64}/.test(previewReader),
    "preview keeps at least one opaque handle",
  );
  assert(
    !previewReader.includes("_docfabric/arrive/") &&
      !previewReader.includes(probe),
    "preview must not leak handoff tickets or target content",
  );
  // Source drift flips the derived staleness; the frozen preview publication
  // itself stays untouched. The drift is written through the same public draft
  // API the editor uses.
  const driftDraft = await api(
    base,
    editorToken,
    "GET",
    `/documents/${sourceDoc}/draft?locale=en`,
  );
  const driftBody = JSON.parse(JSON.stringify(driftDraft.body.body));
  driftBody.content.push({
    type: "paragraph",
    id: "drift-1",
    content: [{ type: "text", text: "preview drift" }],
  });
  expect(
    await api(
      base,
      editorToken,
      "PUT",
      `/documents/${sourceDoc}/draft?locale=en`,
      {
        expectedApprovedRevision: driftDraft.body.approvedRevision,
        title: "P3T019 来源文档",
        audience: "Public",
        applicableProductVersionIds: [],
        body: driftBody,
      },
      { "if-match": driftDraft.etag },
    ),
    200,
    "preview drift save",
  );
  const previews = await api(
    base,
    adminToken,
    "GET",
    `/sites/${siteS}/previews`,
  );
  const summary = previews.body.items.find(
    (item) => item.previewId === preview.body.previewId,
  );
  assert(summary?.stale === true, "preview must report source drift");
  assert.equal(
    query(
      `SELECT manifest::text FROM publications WHERE id='${previewPublication}'`,
    ),
    previewManifest,
    "frozen preview bytes must not change",
  );

  // ---- Freeze, real Worker build, activation, public reader navigation ----
  const draftForBuild = await api(
    base,
    editorToken,
    "GET",
    `/documents/${sourceDoc}/draft?locale=en`,
  );
  const buildRevision = expect(
    await api(
      base,
      editorToken,
      "POST",
      `/documents/${sourceDoc}/revisions?locale=en`,
      {
        expectedWorkingCopyVersion: draftForBuild.body.workingCopyVersion,
        expectedApprovedRevision: draftForBuild.body.approvedRevision,
      },
    ),
    201,
    "final revision",
  );
  const finalRevision = buildRevision.body.revision;
  const finalEditorial = await api(
    base,
    adminToken,
    "GET",
    `/documents/${sourceDoc}/editorial?locale=en`,
  );
  expect(
    await api(
      base,
      adminToken,
      "POST",
      `/documents/${sourceDoc}/editorial?locale=en`,
      {
        action: "submit",
        revision: finalRevision,
        expectedApprovedRevision: finalEditorial.body.approvedRevision,
      },
      { "if-match": finalEditorial.etag },
    ),
    200,
    "final submit",
  );
  const finalReview = await api(
    base,
    adminToken,
    "GET",
    `/documents/${sourceDoc}/editorial?locale=en`,
  );
  expect(
    await api(
      base,
      adminToken,
      "POST",
      `/documents/${sourceDoc}/editorial?locale=en`,
      {
        action: "approve",
        revision: finalRevision,
        expectedApprovedRevision: finalReview.body.approvedRevision,
        reason: "cross-site author acceptance",
      },
      { "if-match": finalReview.etag },
    ),
    200,
    "final approve",
  );
  const { publication: sourcePublication, build: sourceBuild } =
    await publishSite(base, adminToken, siteS);
  const warnings = query(
    `SELECT warnings::text FROM publication_builds WHERE id='${sourceBuild}'`,
  );
  const sourceManifest = query(
    `SELECT manifest::text FROM publications WHERE id='${sourcePublication}'`,
  );
  const candidateReader = query(
    `SELECT encode(reader,'escape') FROM publication_cross_site_candidates WHERE publication_id='${sourcePublication}'`,
  );
  for (const forbidden of [targetA, targetB, "P3T019-TARGET-ALPHA", probe]) {
    assert(
      !sourceManifest.includes(forbidden),
      `reader manifest leaks ${forbidden}`,
    );
    assert(
      !candidateReader.includes(forbidden),
      `reader bytes leak ${forbidden}`,
    );
  }
  assert(
    sourceManifest.includes("Author card for Alpha"),
    "author label in manifest",
  );
  assert(
    !warnings.includes("cross_site_text_only"),
    "every reference resolved to navigate: " + warnings,
  );
  const publicEnvelope = expect(
    await api(base, "", "GET", `/public/sites/${siteS}/publication`),
    200,
    "getPublicSitePublication",
  );
  const envelopeJson = JSON.stringify(publicEnvelope.body);
  for (const forbidden of [targetA, targetB, "P3T019-TARGET-ALPHA", probe]) {
    assert(
      !envelopeJson.includes(forbidden),
      `public envelope leaks ${forbidden}`,
    );
  }
  const handle = publicEnvelope.body.links[0].handle;
  assert.match(handle, /^[a-f0-9]{64}$/);

  // ---- Real static reader builds and the managed HTTPS entrypoint ---------
  command("pnpm", ["--filter", "@docfabric/kdoc-renderer", "build"]);
  const renderer = path.join(root, "apps/site-renderer");
  const buildStatic = (site, destination) => {
    fs.rmSync(path.join(renderer, "dist"), { recursive: true, force: true });
    fs.rmSync(path.join(renderer, "public", "publication"), {
      recursive: true,
      force: true,
    });
    command("pnpm", ["exec", "astro", "build"], {
      cwd: renderer,
      env: {
        ...process.env,
        DOCFABRIC_SITE_ID: site,
        DOCFABRIC_CORE_URL: `http://127.0.0.1:${corePort}/api/v1`,
      },
    });
    fs.cpSync(path.join(renderer, "dist"), destination, { recursive: true });
  };
  const startServer = async (server, port) => {
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    servers.push(server);
  };
  buildStatic(siteS, path.join(temp, "source-static"));
  buildStatic(siteA, path.join(temp, "target-a-static"));
  buildStatic(siteB, path.join(temp, "target-b-static"));
  await startServer(
    staticServerFor(path.join(temp, "source-static")),
    ports.source,
  );
  await startServer(
    staticServerFor(path.join(temp, "target-a-static")),
    ports.targetA,
  );
  await startServer(
    staticServerFor(path.join(temp, "target-b-static")),
    ports.targetB,
  );
  const sourceRoute = (() => {
    const parsed = JSON.parse(sourceManifest);
    const entry = parsed.documents.find(
      (document) => document.documentId === sourceDoc,
    );
    assert(entry, "source document must be part of the active publication");
    return entry.route;
  })();
  const sourceHtml = await fetch(
    `http://127.0.0.1:${ports.source}${sourceRoute}`,
  ).then((response) => response.text());
  assert(
    sourceHtml.includes("Author card for Alpha"),
    "static page keeps author label",
  );
  assert(
    sourceHtml.includes("data-kdoc-cross-site"),
    "static page renders the entry",
  );
  for (const forbidden of [targetA, targetB, "P3T019-TARGET-ALPHA", probe]) {
    assert(!sourceHtml.includes(forbidden), `static page leaks ${forbidden}`);
  }
  const certDir = path.join(temp, "cert");
  fs.mkdirSync(certDir);
  command("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=docfabric-managed-entry",
    "-addext",
    "subjectAltName=DNS:source-xa.test,DNS:target-a.xa.test,DNS:target-b.xa.test",
    "-keyout",
    path.join(certDir, "key.pem"),
    "-out",
    path.join(certDir, "cert.pem"),
  ]);
  const upstream = (host) => {
    if (host === "source-xa.test") return ports.source;
    if (host === "target-a.xa.test") return ports.targetA;
    if (host === "target-b.xa.test") return ports.targetB;
    return null;
  };
  const proxy = https.createServer(
    {
      key: fs.readFileSync(path.join(certDir, "key.pem")),
      cert: fs.readFileSync(path.join(certDir, "cert.pem")),
    },
    (request, response) => {
      const host = (request.headers.host ?? "").split(":")[0].toLowerCase();
      const managed = (request.url ?? "").includes("/_docfabric/");
      const port = managed ? corePort : upstream(host);
      if (!port) {
        response.writeHead(404, { "cache-control": "no-store" });
        response.end();
        return;
      }
      const forwarded = http.request(
        {
          host: "127.0.0.1",
          port,
          method: request.method,
          path: request.url,
          headers: { ...request.headers, host: request.headers.host },
        },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        },
      );
      forwarded.on("error", () => {
        response.writeHead(502, { "cache-control": "no-store" });
        response.end();
      });
      request.pipe(forwarded);
    },
  );
  await startServer(proxy, ports.proxy);

  const reader = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: 900 },
  });
  await reader.addInitScript(() => undefined);
  const readerPage = await reader.newPage();
  readerPage.setDefaultTimeout(15_000);
  const readerErrors = [];
  readerPage.on("pageerror", (error) => readerErrors.push(error.message));
  await readerPage.goto(`https://source-xa.test:8443${sourceRoute}`);
  // The first anchor is the inline occurrence (target B); the block card's
  // anchor carries the site-A target.
  await readerPage
    .locator("a.kdoc-cross-site", { hasText: "Author card for Alpha" })
    .waitFor();
  await readerPage.screenshot({
    path: path.join(screenshots, "P3-T019-reader-source.png"),
    animations: "disabled",
  });
  await readerPage
    .locator("a.kdoc-cross-site", { hasText: "Author card for Alpha" })
    .click();
  await readerPage.waitForURL(/target-a\.xa\.test/);
  assert(
    (await readerPage.content()).includes(probe),
    "target page must serve the exact target content",
  );
  await readerPage.screenshot({
    path: path.join(screenshots, "P3-T019-reader-target.png"),
    animations: "disabled",
  });
  assert.deepEqual(readerErrors, [], "reader page errors");
  await reader.close();

  // ---- X11: stopped-write deployment reads V2 and saves the V1 projection --
  // The launcher is detached in its own process group; kill the group so the
  // real server child releases the port before the stopped-write instance starts.
  process.kill(-core.pid, "SIGKILL");
  await wait(1500);
  base = await startCore(false);
  const readOnlyDraft = await api(
    base,
    editorToken,
    "GET",
    `/documents/${sourceDoc}/draft?locale=en`,
  );
  expect(readOnlyDraft, 200, "stopped-write read");
  assert.equal(readOnlyDraft.body.body.version, 2, "written V2 stays readable");
  const blockedSave = await api(
    base,
    editorToken,
    "PUT",
    `/documents/${sourceDoc}/draft?locale=en`,
    {
      expectedApprovedRevision: readOnlyDraft.body.approvedRevision,
      title: "P3T019 来源文档",
      audience: "Public",
      applicableProductVersionIds: [],
      body: readOnlyDraft.body.body,
    },
    { "if-match": readOnlyDraft.etag },
  );
  expect(blockedSave, 422, "V2 write blocked after stop-write");
  const closedRevision = await api(
    base,
    editorToken,
    "POST",
    `/documents/${sourceDoc}/revisions?locale=en`,
    {
      expectedWorkingCopyVersion: readOnlyDraft.body.workingCopyVersion,
      expectedApprovedRevision: readOnlyDraft.body.approvedRevision,
    },
  );
  expect(closedRevision, 422, "V2 revision blocked after stop-write");
  // The frozen approved revision bytes are unchanged and still readable.
  const frozenRevision = query(
    `SELECT body::text FROM document_revisions WHERE document_id='${sourceDoc}' AND locale='en' ORDER BY revision_no DESC LIMIT 1`,
  );
  assert(
    /"version"\s*:\s*2/.test(frozenRevision),
    "frozen revision must be V2: " + frozenRevision.slice(0, 200),
  );
  const projectionBody = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: readOnlyDraft.body.body.content.map((node) =>
      node.type === "crossSiteDocumentRef"
        ? {
            type: "paragraph",
            id: node.id,
            content: [{ type: "text", text: node.attrs.label }],
          }
        : {
            ...node,
            content: (node.content ?? []).map((child) =>
              child.marks
                ? {
                    ...child,
                    marks: child.marks.filter(
                      (mark) => mark.type !== "crossSiteDocumentLink",
                    ),
                  }
                : child,
            ),
          },
    ),
  };
  const projectionSave = await api(
    base,
    editorToken,
    "PUT",
    `/documents/${sourceDoc}/draft?locale=en`,
    {
      expectedApprovedRevision: readOnlyDraft.body.approvedRevision,
      title: "P3T019 来源文档",
      audience: "Public",
      applicableProductVersionIds: [],
      body: projectionBody,
    },
    { "if-match": readOnlyDraft.etag },
  );
  expect(projectionSave, 200, "explicit V1 projection save");
  assert.equal(projectionSave.body.body.version, 1);
  const afterProjection = query(
    `SELECT body::text FROM document_revisions WHERE document_id='${sourceDoc}' AND locale='en' ORDER BY revision_no DESC LIMIT 1`,
  );
  assert.equal(
    afterProjection,
    frozenRevision,
    "historical revision bytes changed",
  );
  assert(workerLog.length >= 0, "worker log readable");

  console.log(
    "PASS: author picker lists jointly readable same-name Sites and masks unreadable targets.",
  );
  console.log(
    "PASS: block writes, inline writes, read-back, target change and label edit use the real API.",
  );
  console.log(
    "PASS: approval, freeze, real Worker build, activation and the public reader carry the author handles.",
  );
  console.log(
    "PASS: source bytes, static pages, envelope and preview projection expose no target identity (probe).",
  );
  console.log(
    "PASS: preview keeps the exact source projection and reports source drift.",
  );
  console.log(
    "PASS: the stopped-write deployment reads V2 and saves the explicit V1 projection.",
  );
  console.log(
    `PASS: P3-T019 real-stack author journey complete; core=${corePort}; console=${origin}; handle=${handle.slice(0, 12)}…`,
  );
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const child of children) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
  for (const server of servers) server.close();
  if (browser) await browser.close();
  spawnSync("docker", ["rm", "-f", pg, s3, meili], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
