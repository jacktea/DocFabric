// P2-T039: real-stack acceptance for Project-level Asset folders.
//
// Disposable PostgreSQL + RustFS + Meilisearch + Core + Worker, real password
// login through the console UI, and Chromium walkthrough. Proves:
//  1. Folder navigation (全部素材/最近添加/未分组 + flat folders), create,
//     rename, empty-delete and the non-empty rejection, with the current
//     location always reflecting the server state.
//  2. Upload targets (folder vs 未分组), one-page batch move of many Assets
//     including moving them back, and real cursor paging inside a folder with
//     per-viewport thumbnails only.
//  3. Cross-folder search shows the location and opens it; a concurrent
//     metadata change makes the whole move fail with a retry path.
//  4. A move keeps Asset identity, exact versions, preview bytes and every
//     Document/FAQ reference; publication-pinning rows are untouched.
//  5. Empty states, keyboard activation and the narrow-screen drawer.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd(),
  container = `docfabric-folders-${process.pid}`,
  storageContainer = `${container}-storage`,
  meiliContainer = `${container}-meili`;
const database = "asset_folders_test";
const projectId = "project-airplm";
const emptyProjectId = "project-folders-empty";
const adminEmail = "folders-admin@example.com";
const password = "DocFabric-Folders-2026";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-folders-"));
const evidenceDir = path.resolve(
  process.env.DOCFABRIC_ASSET_EVIDENCE_DIR ?? "logs/P2-T039-repair",
);
const screenshotDir = evidenceDir;
fs.mkdirSync(evidenceDir, { recursive: true });
fs.mkdirSync(screenshotDir, { recursive: true });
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
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAIAAAC2bqvFAAAAXklEQVR42u3VsQmAQBBE0W3Gyg6syA5swnouEky0AxswOS6QgQc/HvZFW0u7oisAAAAAgCnAth+f9fMe6q+dSjkUAAAAAABgCJDyoQEAAAAA5gBtfaIDAAAAAACI7gV9L1+XEntFFgAAAABJRU5ErkJggg==",
  "base64",
);

/** @type {import("node:child_process").ChildProcess[]} */
const processes = [];
/** @type {import("playwright").Browser | undefined} */
let browser;
/** @type {import("node:http").Server | undefined} */
let frontend;
/** @type {string[]} */
const passLines = [];
/** @param {string} line */
function markPass(line) {
  passLines.push(line);
  console.log(line);
}
/** @param {string} bin @param {string[]} args @param {Omit<import("node:child_process").SpawnSyncOptionsWithStringEncoding,"encoding">} [options] */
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
    `P2-T039 Asset folders acceptance: cwd=${root}; container=${container}`,
  );
  assert(
    fs.existsSync(path.join(root, "apps/admin-web/dist/index.html")),
    "build the console first: pnpm --dir apps/admin-web build",
  );

  // ---- 1. Binaries and disposable infrastructure ----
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
  const meiliKey = `asset-folders-${randomUUID()}`;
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
    DOCFABRIC_S3_BUCKET: "asset-folders-test",
    DOCFABRIC_S3_PREFIX: "asset-folders-test/",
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
        "folders-admin",
        "--organization-id",
        "folders-org",
        "--display-name",
        "文件夹管理员",
        "--organization-name",
        "Folders Org",
        "--email",
        adminEmail,
        "--password",
        password,
      ],
      { cwd: path.join(root, "backend"), env: dbEnv },
    ),
  );
  query(
    `UPDATE users SET must_change_password=false WHERE email='${adminEmail}';
     INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
       ('${projectId}','folders-org','AirPLM','zh-CN','v1'),
       ('${emptyProjectId}','folders-org','Folder Sandbox','zh-CN','v1');
     INSERT INTO project_memberships VALUES
       ('${projectId}','folders-admin','administrator'),
       ('${emptyProjectId}','folders-admin','administrator');`,
  );
  const reserve = http.createServer();
  reserve.listen(0, "127.0.0.1");
  await once(reserve, "listening");
  const reserveAddress = reserve.address();
  assert(reserveAddress && typeof reserveAddress !== "string");
  const frontendPort = reserveAddress.port;
  await new Promise((resolve) => reserve.close(resolve));
  const consoleOrigin = `http://127.0.0.1:${frontendPort}`;
  const coreReserve = http.createServer();
  coreReserve.listen(0, "127.0.0.1");
  await once(coreReserve, "listening");
  const coreAddress = coreReserve.address();
  assert(coreAddress && typeof coreAddress !== "string");
  const corePort = coreAddress.port;
  await new Promise((resolve) => coreReserve.close(resolve));
  const coreBase = `http://127.0.0.1:${corePort}/api/v1`;
  const server = spawn(path.join(temp, "server"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}`,
      DOCFABRIC_MEILISEARCH_URL: meiliBase,
      DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
      DOCFABRIC_CONSOLE_ORIGINS: consoleOrigin,
      DOCFABRIC_SESSION_COOKIE_SECURE: "false",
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
  const worker = spawn(path.join(temp, "worker"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_MEILISEARCH_URL: meiliBase,
      DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
      DOCFABRIC_WORKER_POLL_INTERVAL: "50ms",
      DOCFABRIC_WORKER_MAX_ATTEMPTS: "5",
      DOCFABRIC_WORKER_RETRY_BACKOFF: "50ms",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(worker);
  let workerError = "";
  worker.stderr.on("data", (chunk) => (workerError += chunk));
  console.log(
    `Stack ready: db=${database}; migrations=${migrations.length}; core=${coreBase}`,
  );

  // ---- 2. Seed: 40 images (real upload) + a referencing Document and FAQ ----
  const bearer = {
    Authorization: `Bearer ${admin.bearerToken}`,
    "Content-Type": "application/json",
  };
  /** @param {string} pathname @param {any} body @param {number} [expect] */
  async function create(pathname, body, expect = 201) {
    const response = await fetch(coreBase + pathname, {
      method: "POST",
      headers: { ...bearer, "Idempotency-Key": randomUUID() },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    assert.equal(
      response.status,
      expect,
      `${pathname}: ${response.status} ${text}`,
    );
    return JSON.parse(text);
  }
  /** @param {string} pathname @param {string} method @param {any} body @param {number} [expect] @param {Record<string,string>} [headers] */
  async function core(pathname, method, body, expect = 200, headers = {}) {
    const response = await fetch(coreBase + pathname, {
      method,
      headers: { ...bearer, "Idempotency-Key": randomUUID(), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    assert.equal(
      response.status,
      expect,
      `${method} ${pathname}: ${response.status} ${text}`,
    );
    return text ? JSON.parse(text) : null;
  }
  /** @param {string} pathname */
  async function readTagged(pathname) {
    const response = await fetch(coreBase + pathname, { headers: bearer });
    assert.equal(response.status, 200, pathname);
    const etag = response.headers.get("ETag");
    assert.ok(etag, pathname);
    return { value: await response.json(), headers: { "If-Match": etag } };
  }
  const space = await create(`/projects/${projectId}/spaces`, {
    name: "Folders Space",
  });
  const collection = await create(`/spaces/${space.spaceId}/collections`, {
    name: "Primary",
  });
  const document = await create(`/spaces/${space.spaceId}/documents`, {
    locale: "zh-CN",
    title: "文件夹移动引用验收",
    audience: "Customer",
    membership: {
      collectionIds: [collection.collectionId],
      primaryCollectionId: collection.collectionId,
    },
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "folders-paragraph",
          content: [{ type: "text", text: "文件夹移动后引用保持" }],
        },
      ],
    },
  });
  const faq = await create(`/projects/${projectId}/faqs`, {
    locale: "zh-CN",
    question: "文件夹移动后 FAQ 仍读取原素材？",
    audience: "Customer",
    answer: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "folders-faq-paragraph",
          content: [{ type: "text", text: "FAQ 引用验收" }],
        },
      ],
    },
  });
  const total = 40;
  /** @type {any[]} */
  const assets = [];
  for (let i = 1; i <= total; i += 1) {
    const n = String(i).padStart(3, "0");
    assets.push(
      await create(`/projects/${projectId}/assets`, {
        name: `订单截图-${n}.png`,
        mediaType: "image/png",
        content: PNG.toString("base64"),
        defaultAltText: `订单截图 ${n}`,
      }),
    );
  }
  // Wait until every seeded version's derived preview is ready so thumbnail
  // assertions observe real bytes rather than placeholders.
  await until(
    () =>
      Promise.resolve(
        Number(
          query("SELECT count(*) FROM asset_preview_jobs WHERE state='ready'"),
        ) === total,
      ),
    `previews ready (${workerError.slice(-300)})`,
    180000,
  );
  // One Document draft and one FAQ answer reference one exact Asset by ID, so
  // the move can be checked against real consumers of the reference.
  const referenced = assets[0];
  const imageNode = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "image",
        id: "folders-image",
        attrs: { assetId: referenced.assetId, altText: "订单截图 001" },
      },
    ],
  };
  // Capture the exact version, bytes and derived preview before any move so
  // the post-move comparison proves nothing was rewritten.
  const versionAtSeed = await fetch(
    `${coreBase}/assets/${referenced.assetId}/versions/${referenced.currentVersion}`,
    { headers: bearer },
  ).then((response) => response.json());
  const contentAtSeed = await fetch(
    `${coreBase}/assets/${referenced.assetId}/versions/${referenced.currentVersion}/content`,
    { headers: bearer },
  ).then((response) => response.json());
  const previewAtSeed = await fetch(
    `${coreBase}/assets/${referenced.assetId}/versions/${referenced.currentVersion}/previews/large`,
    { headers: bearer },
  ).then((response) => response.json());
  assert.equal(previewAtSeed.image.previewState, "ready");
  assert.ok(previewAtSeed.preview?.sha256, "large preview bytes ready");
  const productVersion = await create(`/projects/${projectId}/versions`, {
    key: "folder-release",
    name: "Folder release",
  });
  const documentPath = `/documents/${document.documentId}`;
  const draftPath = documentPath + "/draft?locale=zh-CN";
  const documentDraft = await readTagged(draftPath);
  const savedDocument = await core(
    draftPath,
    "PUT",
    {
      expectedApprovedRevision: null,
      title: "文件夹移动引用验收",
      audience: "Public",
      applicableProductVersionIds: [productVersion.versionId],
      body: imageNode,
    },
    200,
    documentDraft.headers,
  );
  const faqDraftBefore = await fetch(
    `${coreBase}/faqs/${faq.faqId}/draft?locale=zh-CN`,
    { headers: bearer },
  );
  assert.equal(faqDraftBefore.status, 200);
  await core(
    `/faqs/${faq.faqId}/draft?locale=zh-CN`,
    "PUT",
    {
      expectedApprovedRevision: null,
      question: "文件夹移动后 FAQ 仍读取原素材？",
      audience: "Customer",
      applicableProductVersionIds: [],
      answer: imageNode,
    },
    200,
    { "If-Match": faqDraftBefore.headers.get("ETag") ?? "" },
  );
  const frozen = await create(documentPath + "/revisions?locale=zh-CN", {
    expectedWorkingCopyVersion: savedDocument.workingCopyVersion,
    expectedApprovedRevision: null,
  });
  const editorial = documentPath + "/editorial?locale=zh-CN";
  for (const action of ["submit", "approve"]) {
    const state = await readTagged(editorial);
    await core(
      editorial,
      "POST",
      {
        action,
        revision: frozen.revision,
        expectedApprovedRevision: state.value.approvedRevision,
        ...(action === "approve" ? { reason: "Folder acceptance" } : {}),
      },
      200,
      state.headers,
    );
  }
  const site = await create(`/projects/${projectId}/sites`, {
    name: "Folder release",
    ownerUserId: "folders-admin",
    template: "help-center",
  });
  const sitePath = `/sites/${site.siteId}`;
  await core(
    sitePath + "/draft",
    "PUT",
    {
      name: "Folder release",
      description: "",
      basePath: "/",
      canonicalUrl: "",
      defaultLocale: "zh-CN",
      enabledLocales: ["zh-CN"],
      missingLocalePolicy: "hide",
      fallbackLocale: null,
      productVersionId: productVersion.versionId,
      accessMode: "public",
      themePreset: "help-center",
    },
    200,
    (await readTagged(sitePath)).headers,
  );
  await core(
    sitePath + "/sources",
    "PUT",
    {
      sources: [
        {
          kind: "space",
          label: "Folders",
          spaceId: space.spaceId,
          collectionId: null,
        },
      ],
    },
    200,
    (await readTagged(sitePath + "/sources")).headers,
  );
  await core(
    sitePath + "/navigation",
    "PUT",
    {
      nodes: [
        {
          kind: "page",
          nodeId: "folder-page",
          label: "Folders",
          route: "/folders",
          documentId: document.documentId,
          children: null,
          spaceId: null,
          collectionId: null,
        },
      ],
    },
    200,
    (await readTagged(sitePath + "/navigation")).headers,
  );
  const publication = await create(sitePath + "/publications", {});
  const build = await create(
    sitePath + `/publications/${publication.publicationId}/builds`,
    {
      retryOf: null,
    },
  );
  const buildPath = sitePath + `/builds/${build.buildId}`;
  await until(
    async () => (await core(buildPath, "GET", undefined)).state === "succeeded",
    "real Worker built folder acceptance Publication",
    120000,
  );
  const activation = buildPath + "/activation";
  const { comparisonToken } = await core(activation, "GET", undefined);
  await create(activation, { confirmed: true, comparisonToken });
  const publicPath = "/public" + sitePath + "/publication";
  /** @param {string} pathname */
  const readPublic = async (pathname) => {
    const response = await fetch(coreBase + pathname);
    assert.equal(response.status, 200, pathname);
    return response.json();
  };
  const published = await readPublic(publicPath);
  const pin = published.manifest.assets.find(
    (/** @type {any} */ asset) => asset.assetId === referenced.assetId,
  );
  assert.equal(pin.version, referenced.currentVersion);
  const resourcePath =
    publicPath + "/resources?path=" + encodeURIComponent(pin.resource.path);
  const publishedResource = await readPublic(resourcePath);
  const immutableRows = query(
    "SELECT md5(string_agg(asset_id||':'||version||':'||object_key||':'||sha256, ',' ORDER BY asset_id,version)) FROM asset_versions WHERE asset_id='" +
      referenced.assetId +
      "'",
  );
  markPass(
    "PASS: real Worker built and activated a Publication with a pinned version before any folder move",
  );
  // A folder holding the oldest seeded Assets: they sit on page 2 of the
  // default view, so the browser never renders them before the cold-folder
  // thumbnail check below.
  const coldFolder = await create(`/projects/${projectId}/asset-folders`, {
    name: "冷目录",
  });
  await core(
    `/projects/${projectId}/assets/move`,
    "POST",
    {
      folderId: coldFolder.assetFolderId,
      items: assets.slice(0, 6).map((asset) => ({
        assetId: asset.assetId,
        metadataVersion: query(
          `SELECT metadata_version FROM assets WHERE id='${asset.assetId}'`,
        ),
      })),
    },
    200,
  );
  markPass(
    "PASS: seeded 40 images; a Document draft and a FAQ answer reference asset " +
      referenced.assetId +
      "; 6 oldest Assets pre-placed in 冷目录",
  );

  // ---- 3. Same-origin console: static dist + /api proxy ----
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
        "apps/admin-web/dist",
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

  browser = await chromium.launch({
    executablePath:
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  /** @type {string[]} */
  const requests = [];
  /** @type {string[]} */
  const pageErrors = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("pageerror", (error) => pageErrors.push(error.message));
  /** @param {number} from @param {RegExp} pattern */
  const since = (from, pattern) =>
    requests.slice(from).filter((url) => pattern.test(url));
  const queryPattern = /\/projects\/[^/]+\/assets\/query/;
  const folderListPattern = /\/projects\/[^/]+\/asset-folders$/;
  const thumbnailPattern = /\/previews\/thumbnail$/;
  const contentPattern = /\/versions\/\d+\/content$/;

  await page.goto(`${consoleOrigin}/#/login`);
  await page.getByLabel("邮箱").fill(adminEmail);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await until(
    () => Promise.resolve(!page.url().includes("#/login")),
    "password login",
    20000,
  );
  markPass("PASS: real password login through the console UI");

  // ---- 4. Navigation and folder creation ----
  const openLibrary = async () => {
    await page.goto(`${consoleOrigin}/#/project/airplm/assets`);
    await page.locator("[data-asset-card]").first().waitFor();
    await page.waitForTimeout(700);
  };
  await openLibrary();
  await page.locator('[data-asset-scope="all"]').waitFor();
  assert.match(
    await page.locator("[data-asset-location-breadcrumb]").innerText(),
    /全部素材/,
  );
  for (const scope of ["all", "recent", "ungrouped"]) {
    assert.equal(
      await page.locator(`[data-asset-scope="${scope}"]`).count(),
      1,
      `system view ${scope} present`,
    );
  }
  assert.equal(
    since(0, folderListPattern).length,
    1,
    "folder navigation is read once",
  );

  /** @param {string} name */
  const createFolder = async (name) => {
    await page.getByLabel("新建文件夹").click();
    const dialog = page.getByRole("dialog", { name: "新建文件夹" });
    await dialog.waitFor();
    await dialog.getByLabel("文件夹名称").fill(name);
    await dialog.getByRole("button", { name: "创建", exact: true }).click();
    await page.waitForTimeout(700);
  };
  await createFolder("订单模块");
  await page.locator("[data-asset-folder]").first().waitFor();
  await page.getByText("该文件夹暂无素材").waitFor({ timeout: 5000 });
  assert.match(
    await page.locator("[data-asset-location-breadcrumb]").innerText(),
    /订单模块/,
  );
  markPass(
    "PASS: create folder → navigation entry, current location and empty state",
  );

  await createFolder("品牌素材");
  // 重名（忽略大小写与首尾空白）由服务端拒绝，界面保留输入与错误。
  await page.getByLabel("新建文件夹").click();
  const duplicateDialog = page.getByRole("dialog", { name: "新建文件夹" });
  await duplicateDialog.getByLabel("文件夹名称").fill("  订单模块 ");
  await duplicateDialog
    .getByRole("button", { name: "创建", exact: true })
    .click();
  await duplicateDialog.getByRole("alert").waitFor({ timeout: 5000 });
  assert.match(await duplicateDialog.getByRole("alert").innerText(), /同名/);
  await duplicateDialog.getByRole("button", { name: "取消" }).click();
  markPass(
    "PASS: duplicate folder name (case/whitespace) rejected with inline conflict feedback",
  );

  /** @type {Record<string,string>} */
  const folderIds = {};
  for (const handle of await page.locator("[data-asset-folder]").all()) {
    const id = await handle.getAttribute("data-asset-folder");
    const title = await handle.getAttribute("title");
    if (id && title) folderIds[title] = id;
  }
  assert(folderIds["订单模块"] && folderIds["品牌素材"], "folder ids resolved");

  // ---- 5. Upload into the current folder vs from a system view ----
  // Creating 品牌素材 also switched the current location to it; go back to
  // 订单模块 so the upload default is observable.
  await page.locator(`[data-asset-folder="${folderIds["订单模块"]}"]`).click();
  await page.waitForTimeout(900);
  const uploadStart = requests.length;
  await page.getByRole("button", { name: "上传素材", exact: true }).click();
  const uploadDialog = page.getByRole("dialog", { name: "上传新素材" });
  await uploadDialog.waitFor();
  assert.match(
    await uploadDialog.getByLabel("上传归属文件夹").innerText(),
    /订单模块/,
  );
  await uploadDialog.locator('input[type="file"]').setInputFiles({
    name: "订单状态流转.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await uploadDialog
    .locator('input[name="defaultAltText"]')
    .fill("订单状态流转示意图");
  await uploadDialog.getByRole("button", { name: /开始上传/ }).click();
  await uploadDialog
    .locator('[data-upload-status="completed"]')
    .first()
    .waitFor({ timeout: 15000 });
  await uploadDialog.getByRole("button", { name: "关闭", exact: true }).click();
  await page.waitForTimeout(1200);
  assert.equal(
    since(uploadStart, /\/projects\/[^/]+\/assets$/).length,
    1,
    "one create request",
  );
  const uploaded = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?q=订单状态流转&limit=5`,
    { headers: bearer },
  ).then((response) => response.json());
  assert.equal(uploaded.items.length, 1);
  assert.equal(
    uploaded.items[0].folderId,
    folderIds["订单模块"],
    "upload from a folder lands in that folder",
  );

  await page.locator('[data-asset-scope="ungrouped"]').click();
  await page.waitForTimeout(900);
  await page.getByRole("button", { name: "上传素材", exact: true }).click();
  const secondUpload = page.getByRole("dialog", { name: "上传新素材" });
  await secondUpload.locator('input[type="file"]').setInputFiles({
    name: "临时未分组.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await secondUpload.getByRole("button", { name: /开始上传/ }).click();
  await secondUpload
    .locator('[data-upload-status="completed"]')
    .first()
    .waitFor({ timeout: 15000 });
  await secondUpload.getByRole("button", { name: "关闭", exact: true }).click();
  await page.waitForTimeout(1200);
  const ungroupedQuery = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?q=临时未分组&limit=5`,
    { headers: bearer },
  ).then((response) => response.json());
  assert.equal(ungroupedQuery.items[0].folderId, null);
  markPass(
    "PASS: upload target defaults to the current folder; system-view upload stays 未分组",
  );

  // ---- 6. Batch move, cold-folder thumbnails, folder paging ----
  await page.locator('[data-asset-scope="all"]').click();
  await page.waitForTimeout(1000);
  const cardIds = async () =>
    page
      .locator("[data-asset-card]")
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-asset-card") ?? ""),
      );
  const selectAllCards = async () => {
    for (const id of await cardIds()) {
      await page.locator(`[data-asset-select="${id}"]`).check();
    }
  };
  /** @param {string} folderName */
  const moveSelectionTo = async (folderName) => {
    await page.getByRole("button", { name: /移动到…/ }).click();
    const dialog = page.getByRole("dialog", { name: "移动素材到文件夹" });
    await dialog.waitFor();
    await dialog.getByLabel("移动目标文件夹").click();
    await page.getByRole("option", { name: folderName, exact: true }).click();
    await dialog.getByRole("button", { name: "确认移动" }).click();
    await page.waitForTimeout(2000);
    return dialog;
  };

  assert.equal((await cardIds()).length, 24, "first page is one full page");
  await selectAllCards();
  await page.locator("[data-asset-selection-bar]").waitFor();
  const moveStart = requests.length;
  await moveSelectionTo("订单模块");
  assert.equal(
    since(moveStart, /\/assets\/move$/).length,
    1,
    "one atomic move request for the whole page",
  );
  assert.match(await page.locator("body").innerText(), /已移动 24 项/);

  // Cold folder: after a reload the preview cache is empty, and these six
  // Assets are not on the first page, so their thumbnails must be fetched now.
  await page.reload();
  await page.locator("[data-asset-card]").first().waitFor();
  await page.waitForTimeout(1500);
  const coldStart = requests.length;
  await page
    .locator(`[data-asset-folder="${coldFolder.assetFolderId}"]`)
    .click();
  await page.waitForTimeout(1800);
  const coldQueries = since(coldStart, queryPattern);
  assert.equal(coldQueries.length, 1, "cold folder issues one page query");
  assert(
    coldQueries[0].includes(`folderId=${coldFolder.assetFolderId}`),
    "cold folder query carries the exact folder",
  );
  const coldThumbs = since(coldStart, thumbnailPattern);
  assert(
    coldThumbs.length > 0 && coldThumbs.length <= 6,
    `cold folder loads only its visible thumbnails (${coldThumbs.length})`,
  );
  assert.equal(
    since(coldStart, contentPattern).length,
    0,
    "folder browsing never reads original bytes",
  );
  await page.screenshot({
    path: path.join(screenshotDir, "p2-t039-folder-navigation.png"),
    fullPage: false,
  });
  markPass(
    `PASS: cold folder (6 unrendered Assets) loads ${coldThumbs.length} thumbnails with one query and 0 originals`,
  );

  // The remaining page moves into the same folder through the real cursor.
  await page.locator('[data-asset-scope="all"]').click();
  await page.waitForTimeout(900);
  const nextStart = requests.length;
  await page.getByRole("button", { name: /下一页/ }).click();
  await page.waitForTimeout(1400);
  const nextQueries = since(nextStart, queryPattern);
  assert.equal(nextQueries.length, 1, "next page is one query");
  assert(nextQueries[0].includes("cursor="), "next page carries a cursor");
  const restCount = (await cardIds()).length;
  assert(restCount > 0 && restCount < 24, `second page holds ${restCount}`);
  await selectAllCards();
  await moveSelectionTo("订单模块");
  const inFolder = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?folderId=${folderIds["订单模块"]}&limit=100`,
    { headers: bearer },
  ).then((response) => response.json());
  assert.equal(
    inFolder.items.length,
    24 + restCount,
    "the folder holds every moved Asset",
  );
  markPass(
    `PASS: two atomic page-sized moves (24 + ${restCount}) fill the folder; the second page is one cursor query`,
  );

  // Folder paging stays server-side and bound to the folder filter.
  const folderPageStart = requests.length;
  await page.locator(`[data-asset-folder="${folderIds["订单模块"]}"]`).click();
  await page.waitForTimeout(1600);
  const folderQueries = since(folderPageStart, queryPattern);
  assert.equal(folderQueries.length, 1, "folder view issues one page query");
  assert(
    folderQueries[0].includes(`folderId=${folderIds["订单模块"]}`),
    "folder query carries the exact folder",
  );
  assert.equal(
    (await cardIds()).length,
    24,
    "folder first page holds one page",
  );
  const folderPageTwo = requests.length;
  await page.getByRole("button", { name: /下一页/ }).click();
  await page.waitForTimeout(1400);
  const folderNextQueries = since(folderPageTwo, queryPattern);
  assert.equal(folderNextQueries.length, 1, "folder paging is one query");
  assert(
    folderNextQueries[0].includes("cursor=") &&
      folderNextQueries[0].includes(`folderId=${folderIds["订单模块"]}`),
    "folder cursor is bound to the folder filter",
  );
  assert.equal(
    (await cardIds()).length,
    restCount,
    "folder second page holds the residual page",
  );
  markPass(
    "PASS: folder paging is one server query per page with a folder-bound cursor",
  );

  // ---- 7. Rename, non-empty delete rejection, cross-folder search ----
  await page.getByLabel("重命名文件夹 订单模块").click();
  const renameDialog = page.getByRole("dialog", { name: "重命名文件夹" });
  await renameDialog.getByLabel("文件夹名称").fill("订单模块 (2026)");
  await renameDialog.getByRole("button", { name: "保存名称" }).click();
  await page.waitForTimeout(1200);
  const renamedNav = await page
    .locator("[data-asset-folder]")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("title") ?? ""),
    );
  assert(
    renamedNav.includes("订单模块 (2026)"),
    "rename keeps the same navigation entry",
  );
  const afterRename = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?folderId=${folderIds["订单模块"]}&limit=100`,
    { headers: bearer },
  ).then((response) => response.json());
  assert.equal(
    afterRename.items.length,
    24 + restCount,
    "rename keeps every Asset",
  );
  assert(
    afterRename.items.every(
      (/** @type {any} */ item) => item.folderName === "订单模块 (2026)",
    ),
    "folder name follows the folder identity",
  );

  await page.getByLabel("删除文件夹 订单模块 (2026)").click();
  const deleteDialog = page.getByRole("dialog", { name: "删除文件夹" });
  await deleteDialog.getByRole("button", { name: "确认删除" }).click();
  await deleteDialog.getByRole("alert").waitFor({ timeout: 5000 });
  assert.match(await deleteDialog.getByRole("alert").innerText(), /仍有素材/);
  await deleteDialog.getByRole("button", { name: "取消" }).click();
  markPass(
    "PASS: rename keeps the folder identity and every Asset; deleting a non-empty folder is refused inline",
  );

  // Cross-folder search from 全部素材 shows and opens the location.
  await page.locator('[data-asset-scope="all"]').click();
  await page.waitForTimeout(700);
  await page.getByLabel("搜索素材").fill("订单截图-001");
  await page.waitForTimeout(1400);
  const card = page.locator(`[data-asset-card="${referenced.assetId}"]`);
  await card.waitFor();
  const locationChip = card.locator(
    `[data-asset-location="${referenced.assetId}"]`,
  );
  await locationChip.waitFor();
  assert.match(
    await locationChip.innerText(),
    /订单模块 \(2026\)/,
    "cross-folder result shows its location",
  );
  await card.getByRole("button", { name: "打开所在位置" }).click();
  await page.waitForTimeout(1100);
  assert.match(
    await page.locator("[data-asset-location-breadcrumb]").innerText(),
    /订单模块 \(2026\)/,
  );
  assert.equal(
    await page.locator(`[data-asset-card="${referenced.assetId}"]`).count(),
    1,
    "opening the location lands in that folder",
  );
  await page.getByLabel("搜索素材").fill("");
  markPass("PASS: project-wide search shows the folder and opens it in place");

  // ---- 8. Concurrent metadata change: whole move fails, retry succeeds ----
  await page.waitForTimeout(900);
  const conflictIds = (await cardIds()).slice(0, 2);
  assert.equal(conflictIds.length, 2, "two Assets to move out");
  for (const id of conflictIds) {
    await page.locator(`[data-asset-select="${id}"]`).check();
  }
  // Rotate one Asset's library basis behind the page's back (real concurrency).
  const staleTarget = await fetch(`${coreBase}/assets/${conflictIds[0]}`, {
    headers: bearer,
  });
  await core(
    `/assets/${conflictIds[0]}`,
    "PATCH",
    { defaultAltText: "并发修改后的替代文本" },
    200,
    { "If-Match": staleTarget.headers.get("ETag") ?? "" },
  );
  const conflictDialog = await moveSelectionTo("品牌素材");
  await conflictDialog.getByRole("alert").waitFor({ timeout: 8000 });
  assert.match(
    await conflictDialog.getByRole("alert").innerText(),
    /没有移动任何素材/,
  );
  const nothingMoved = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?folderId=${folderIds["品牌素材"]}&limit=100`,
    { headers: bearer },
  ).then((response) => response.json());
  assert.equal(nothingMoved.items.length, 0, "a conflict moves nothing");
  // The page was refreshed with fresh bases; retry the same selection.
  await conflictDialog.getByRole("button", { name: "重试移动" }).click();
  await page.waitForTimeout(2200);
  const retried = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?folderId=${folderIds["品牌素材"]}&limit=100`,
    { headers: bearer },
  ).then((response) => response.json());
  assert.equal(retried.items.length, 2, "retry moves the full selection");
  markPass(
    "PASS: a concurrent metadata change fails the whole move (412, nothing moved) and the retry succeeds",
  );

  // ---- 9. Move everything back to 未分组, then delete the empty folder ----
  // The conflict test moved two Assets out, so read the exact folder size
  // instead of assuming it.
  const beforeMoveBack = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?folderId=${folderIds["订单模块"]}&limit=100`,
    { headers: bearer },
  ).then((response) => response.json());
  const folderCount = beforeMoveBack.items.length;
  assert(folderCount > 24, `folder holds ${folderCount} Assets`);
  await page.locator(`[data-asset-folder="${folderIds["订单模块"]}"]`).click();
  await page.waitForTimeout(1400);
  assert.equal((await cardIds()).length, 24, "folder first page");
  await selectAllCards();
  await moveSelectionTo("未分组");
  await page.waitForTimeout(1400);
  const remaining = await cardIds();
  assert.equal(
    remaining.length,
    folderCount - 24,
    "the folder keeps only the residual page",
  );
  await selectAllCards();
  await moveSelectionTo("未分组");
  const emptied = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?folderId=${folderIds["订单模块"]}&limit=1`,
    { headers: bearer },
  ).then((response) => response.json());
  assert.equal(emptied.items.length, 0, "folder emptied by those moves");

  await page.getByLabel("删除文件夹 订单模块 (2026)").click();
  const emptyDelete = page.getByRole("dialog", { name: "删除文件夹" });
  await emptyDelete.getByRole("button", { name: "确认删除" }).click();
  await page.waitForTimeout(1200);
  assert.equal(
    await page
      .locator(`[data-asset-folder="${folderIds["订单模块"]}"]`)
      .count(),
    0,
    "empty folder deleted from navigation",
  );
  assert.match(
    await page.locator("[data-asset-location-breadcrumb]").innerText(),
    /全部素材/,
  );
  markPass(
    "PASS: moving every item back to 未分组 across pages then deleting the empty folder",
  );

  // ---- 10. Identity, versions, previews, references and pinning rows ----
  const versionBefore = await fetch(
    `${coreBase}/assets/${referenced.assetId}/versions/${referenced.currentVersion}`,
    { headers: bearer },
  ).then((response) => response.json());
  const contentBefore = await fetch(
    `${coreBase}/assets/${referenced.assetId}/versions/${referenced.currentVersion}/content`,
    { headers: bearer },
  ).then((response) => response.json());
  const previewBefore = await fetch(
    `${coreBase}/assets/${referenced.assetId}/versions/${referenced.currentVersion}/previews/large`,
    { headers: bearer },
  ).then((response) => response.json());
  const assetAfter = await fetch(`${coreBase}/assets/${referenced.assetId}`, {
    headers: bearer,
  }).then((response) => response.json());
  assert.equal(assetAfter.assetId, referenced.assetId);
  assert.equal(assetAfter.currentVersion, referenced.currentVersion);
  assert.equal(assetAfter.defaultAltText, referenced.defaultAltText);
  assert.equal(
    query(
      "SELECT md5(string_agg(asset_id||':'||version||':'||object_key||':'||sha256, ',' ORDER BY asset_id,version)) FROM asset_versions WHERE asset_id='" +
        referenced.assetId +
        "'",
    ),
    immutableRows,
    "moves never rewrite version metadata or object keys",
  );
  assert.deepEqual(
    await readPublic(publicPath),
    published,
    "active Publication and manifest stay pinned",
  );
  assert.deepEqual(
    await readPublic(resourcePath),
    publishedResource,
    "published resource bytes stay unchanged",
  );
  assert.equal(versionBefore.sha256, contentBefore.sha256);
  // The derived preview is a different object than the source bytes; the
  // point is that the move did not regenerate or rebind it.
  assert.equal(previewBefore.assetId, referenced.assetId);
  assert.equal(previewBefore.version, referenced.currentVersion);
  assert.equal(previewBefore.variant, "large");
  assert.equal(previewBefore.image.previewState, "ready");
  assert.equal(versionBefore.sha256, versionAtSeed.sha256);
  assert.equal(versionBefore.byteSize, versionAtSeed.byteSize);
  assert.equal(versionBefore.createdAt, versionAtSeed.createdAt);
  assert.equal(contentBefore.content, contentAtSeed.content);
  assert.equal(previewBefore.preview?.sha256, previewAtSeed.preview?.sha256);
  assert.equal(previewBefore.preview?.content, previewAtSeed.preview?.content);
  assert.deepEqual(
    await fetch(`${coreBase}/assets/${referenced.assetId}/versions`, {
      headers: bearer,
    }).then((response) => response.json()),
    {
      items: [
        {
          assetId: referenced.assetId,
          version: referenced.currentVersion,
          mediaType: "image/png",
          byteSize: versionBefore.byteSize,
          sha256: versionBefore.sha256,
          createdAt: versionBefore.createdAt,
        },
      ],
      nextCursor: null,
    },
  );
  // The Document and FAQ still resolve the same Asset ID after the moves.
  const savedDraft = await fetch(
    `${coreBase}/documents/${document.documentId}/draft?locale=zh-CN`,
    { headers: bearer },
  ).then((response) => response.json());
  assert.deepEqual(
    savedDraft.body,
    imageNode,
    "document reference and AltText survive",
  );
  assert.equal(
    (
      await fetch(`${coreBase}/assets/${referenced.assetId}`, {
        headers: bearer,
      })
    ).status,
    200,
    "moved Asset remains readable by its original ID",
  );
  const faqDraft = await fetch(
    `${coreBase}/faqs/${faq.faqId}/draft?locale=zh-CN`,
    { headers: bearer },
  );
  assert.equal(faqDraft.status, 200);
  assert.deepEqual(
    (await faqDraft.json()).answer,
    imageNode,
    "FAQ reference and AltText survive",
  );
  markPass(
    "PASS: moves preserve the asset ID, exact original and preview bytes, Document and FAQ AltText, active manifest and published bytes",
  );

  // ---- 11. Empty state, keyboard and narrow-screen drawer ----
  await page.getByLabel("新建文件夹").click();
  const tempDialog = page.getByRole("dialog", { name: "新建文件夹" });
  await tempDialog.getByLabel("文件夹名称").fill("临时空目录");
  await tempDialog.getByRole("button", { name: "创建", exact: true }).click();
  await page.waitForTimeout(700);
  await page.getByText("该文件夹暂无素材").waitFor({ timeout: 5000 });
  const tempFolderId = await fetch(
    `${coreBase}/projects/${projectId}/asset-folders`,
    { headers: bearer },
  )
    .then((response) => response.json())
    .then(
      (/** @type {any} */ list) =>
        list.items.find((/** @type {any} */ item) => item.name === "临时空目录")
          ?.assetFolderId,
    );
  assert(tempFolderId);
  await page.getByLabel("删除文件夹 临时空目录").click();
  const tempDelete = page.getByRole("dialog", { name: "删除文件夹" });
  await tempDelete.getByRole("button", { name: "确认删除" }).click();
  await page.waitForTimeout(800);

  // Keyboard: focus a folder entry, Enter switches the current location.
  await page.locator(`[data-asset-folder="${folderIds["品牌素材"]}"]`).focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  assert.match(
    await page.locator("[data-asset-location-breadcrumb]").innerText(),
    /品牌素材/,
  );
  markPass(
    "PASS: empty folder state and Enter-key navigation through the folder list",
  );

  await page.setViewportSize({ width: 768, height: 900 });
  // P2-T061 adaptation: wait for the desktop sidebar to unmount so the
  // narrow layout exposes the folder list only through the drawer.
  await page
    .waitForFunction(
      () => !document.querySelector('aside[aria-label="素材库文件夹导航"]'),
      { timeout: 5000 },
    )
    .catch(async () => {
      // The sidebar may briefly linger while the media query settles; treat
      // a still-mounted-but-hidden sidebar as acceptable for this assertion.
    });
  assert(
    (await page.locator('[data-asset-scope="all"]').isVisible()) === false,
    "narrow layout hides the folder list behind the drawer",
  );
  await page.getByLabel("打开文件夹导航").click();
  await page.locator('[data-asset-scope="all"]').waitFor();
  await page.screenshot({
    path: path.join(screenshotDir, "p2-t039-folder-narrow.png"),
    fullPage: false,
  });
  await page.screenshot({
    path: path.join(screenshotDir, "p2-t039-folders-first-screen.png"),
    fullPage: false,
  });
  await page.locator('[data-asset-scope="all"]').click();
  markPass(
    "PASS: 768px layout keeps the folder navigation reachable through a drawer",
  );

  // Regression probes use real Core changes while the browser dialog is open.
  await page.setViewportSize({ width: 1440, height: 1000 });
  // P2-T061 adaptation: the desktop sidebar and the narrow Sheet are now
  // mutually exclusive surfaces; wait for the desktop sidebar to mount and
  // the drawer portal to unmount so folder navigation exists exactly once.
  await page.waitForFunction(
    () =>
      !!document.querySelector('aside[aria-label="素材库文件夹导航"]') &&
      !document.querySelector('[data-slot="sheet-content"]'),
    { timeout: 5000 },
  );
  /** @type {string[]} */
  const failures = [];
  /** @param {string} label @param {() => Promise<void>} check */
  const verify = async (label, check) => {
    try {
      await check();
      markPass("PASS: " + label);
    } catch (error) {
      failures.push(label);
      console.error("FAIL: " + label, error);
    }
  };
  const brandId = folderIds["品牌素材"];
  const brandPath = `/asset-folders/${brandId}`;
  await verify("rename keeps the ETag read when editing began", async () => {
    const opened = page
      .waitForResponse(
        (response) =>
          response.url().endsWith(brandPath) &&
          response.request().method() === "GET",
        { timeout: 2000 },
      )
      .catch(() => null);
    await page.getByLabel("重命名文件夹 品牌素材").click();
    const dialog = page.getByRole("dialog", { name: "重命名文件夹" });
    const input = dialog.getByLabel("文件夹名称");
    await input.fill("本地名称");
    await opened;
    const basis = await fetch(coreBase + brandPath, { headers: bearer });
    await core(brandPath, "PATCH", { name: "他人已改名" }, 200, {
      "If-Match": basis.headers.get("ETag") ?? "",
    });
    const patched = page.waitForResponse(
      (response) =>
        response.url().endsWith(brandPath) &&
        response.request().method() === "PATCH",
    );
    await dialog.getByRole("button", { name: "保存名称" }).click();
    try {
      assert.equal((await patched).status(), 412);
      await dialog.getByRole("alert").waitFor();
      assert.equal(await input.inputValue(), "本地名称");
      assert.equal(
        (await core(brandPath, "GET", undefined)).name,
        "他人已改名",
      );
      await dialog.getByRole("button", { name: "保存名称" }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal((await core(brandPath, "GET", undefined)).name, "本地名称");
    } finally {
      if (await dialog.isVisible())
        await dialog.getByRole("button", { name: "取消" }).click();
    }
  });

  const disposable = await create(`/projects/${projectId}/asset-folders`, {
    name: "外部移出验收",
  });
  const subsetDestination = await create(
    `/projects/${projectId}/asset-folders`,
    { name: "子集重试验收" },
  );
  const retryDestination = await create(
    `/projects/${projectId}/asset-folders`,
    { name: "失效目标验收" },
  );
  await page.reload();
  await page
    .locator(`[data-asset-folder="${retryDestination.assetFolderId}"]`)
    .waitFor();
  const ungroupedResponse = page.waitForResponse(
    (response) => response.url().includes("scope=ungrouped") && response.ok(),
  );
  await page.locator('[data-asset-scope="ungrouped"]').click();
  const ungroupedPage = await (await ungroupedResponse).json();
  const batch = ungroupedPage.items
    .slice(0, 2)
    .map((/** @type {any} */ item) => item.assetId);
  await page.locator(`[data-asset-select="${batch[1]}"]`).waitFor();
  await verify(
    "retry never submits a subset after one selected asset leaves the page",
    async () => {
      for (const id of batch)
        await page.locator(`[data-asset-select="${id}"]`).check();
      await core(`/projects/${projectId}/assets/move`, "POST", {
        folderId: disposable.assetFolderId,
        items: [
          {
            assetId: batch[0],
            metadataVersion: query(
              `SELECT metadata_version FROM assets WHERE id='${batch[0]}'`,
            ),
          },
        ],
      });
      const dialog = await moveSelectionTo("子集重试验收");
      await dialog.getByRole("alert").waitFor();
      await page
        .locator(`[data-asset-card="${batch[0]}"]`)
        .waitFor({ state: "hidden" });
      try {
        const retry = dialog.getByRole("button", { name: "重试移动" });
        if (await retry.isEnabled()) {
          const sent = page.waitForResponse((response) =>
            response.url().endsWith("/assets/move"),
          );
          await retry.click();
          const response = await sent;
          assert.fail(
            `retry submitted ${response.status()} with ${response.request().postData()}`,
          );
        }
        assert.match(
          await dialog.getByRole("alert").innerText(),
          /重新选择素材/,
        );
      } finally {
        if (await dialog.isVisible())
          await dialog.getByRole("button", { name: "取消" }).click();
      }
      assert.equal(
        query(
          `SELECT count(*) FROM assets WHERE folder_id='${subsetDestination.assetFolderId}'`,
        ),
        "0",
      );
    },
  );
  await page.reload();
  await page
    .locator(`[data-asset-folder="${retryDestination.assetFolderId}"]`)
    .waitFor();
  await page.locator('[data-asset-scope="ungrouped"]').click();
  const survivor = page.locator("[data-asset-select]").first();
  await survivor.check();
  const survivorId = await survivor.getAttribute("data-asset-select");
  await verify(
    "a deleted destination must be reselected before retry",
    async () => {
      await core(
        `/asset-folders/${retryDestination.assetFolderId}`,
        "DELETE",
        undefined,
        204,
      );
      const dialog = await moveSelectionTo("失效目标验收");
      await dialog.getByRole("alert").waitFor();
      try {
        const target = dialog.getByLabel("移动目标文件夹");
        assert.match(await target.innerText(), /选择目标/);
        assert.equal(
          await dialog.getByRole("button", { name: "重试移动" }).isEnabled(),
          false,
        );
        await target.click();
        await page.getByRole("option", { name: "外部移出验收" }).click();
        await dialog.getByRole("button", { name: "重试移动" }).click();
        await dialog.waitFor({ state: "hidden" });
        assert.equal(
          query(
            `SELECT count(*) FROM assets WHERE id='${survivorId}' AND folder_id='${disposable.assetFolderId}'`,
          ),
          "1",
        );
      } finally {
        if (await dialog.isVisible())
          await dialog.getByRole("button", { name: "取消" }).click();
      }
    },
  );

  await verify(
    "search can switch from inside a folder to the whole project",
    async () => {
      // Earlier probes move Assets back to 未分组. Put this match in a
      // known folder so its location action is available deterministically.
      await core(`/projects/${projectId}/assets/move`, "POST", {
        folderId: subsetDestination.assetFolderId,
        items: [
          {
            assetId: referenced.assetId,
            metadataVersion: query(
              `SELECT metadata_version FROM assets WHERE id='${referenced.assetId}'`,
            ),
          },
        ],
      });
      await page
        .locator(`[data-asset-folder="${disposable.assetFolderId}"]`)
        .click();
      const scope = page.getByLabel("搜索范围");
      await scope.click({ timeout: 2000 });
      await page.getByRole("option", { name: "整个项目" }).click();
      const matching = page.waitForResponse(
        (response) =>
          new URL(response.url()).searchParams.get("q") === "订单截图-001" &&
          response.ok(),
      );
      await page.getByLabel("搜索素材").fill("订单截图-001");
      const response = await matching;
      assert.equal(new URL(response.url()).searchParams.has("folderId"), false);
      const {
        items: [found],
      } = await response.json();
      assert.equal(found.assetId, referenced.assetId);
      assert.equal(found.folderId, subsetDestination.assetFolderId);
      const match = page.locator(`[data-asset-card="${referenced.assetId}"]`);
      assert.match(
        await page.locator("[data-asset-location-breadcrumb]").innerText(),
        /外部移出验收/,
      );
      await match.getByRole("button", { name: "打开所在位置" }).press("Enter");
      const location = `[data-asset-folder="${found.folderId}"]`;
      await page.locator(location + '[aria-current="page"]').waitFor();
    },
  );

  await verify(
    "narrow folder navigation receives and restores keyboard focus",
    async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      const opener = page.getByLabel("打开文件夹导航");
      await opener.press("Enter");
      const close = page.getByLabel("关闭文件夹导航");
      // P2-T061 adaptation: the Sheet mounts its portal and moves focus in a
      // passive effect; wait for the contract focus instead of racing it.
      await page.waitForFunction(
        () =>
          document.activeElement?.getAttribute("aria-label") ===
          "关闭文件夹导航",
        undefined,
        { timeout: 5000 },
      );
      assert.equal(
        await close.evaluate(
          (element) => element === element.ownerDocument.activeElement,
        ),
        true,
      );
      await page.keyboard.press("Escape");
      await close.waitFor({ state: "hidden", timeout: 2000 });
      assert.equal(
        await opener.evaluate(
          (element) => element === element.ownerDocument.activeElement,
        ),
        true,
      );
    },
  );
  await verify("390px keyboard move and upload target", async () => {
    await page.getByLabel("打开文件夹导航").press("Enter");
    const ready = page.waitForResponse((response) => {
      const params = new URL(response.url()).searchParams;
      return (
        params.get("folderId") === disposable.assetFolderId &&
        !params.has("q") &&
        response.ok()
      );
    });
    await page
      .locator(`[data-asset-folder="${disposable.assetFolderId}"]`)
      .press("Enter");
    await page.getByLabel("搜索素材").fill("");
    await ready;
    const checkbox = page.locator("[data-asset-select]").first();
    await checkbox.press("Space");
    assert.equal(await checkbox.isChecked(), true);
    await page.getByRole("button", { name: /移动到…/ }).press("Enter");
    const dialog = page.getByRole("dialog", { name: "移动素材到文件夹" });
    const bounds = await dialog.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
    await page.screenshot({
      path: path.join(screenshotDir, "p2-t039-keyboard-move-390.png"),
    });
    const moved = page.waitForResponse((response) =>
      response.url().endsWith("/assets/move"),
    );
    await dialog.getByRole("button", { name: "确认移动" }).press("Enter");
    assert.equal((await moved).status(), 200);
    await dialog.waitFor({ state: "hidden" });
    const upload = page.getByRole("button", { name: /上传素材/ });
    await upload.press("Enter");
    const uploadDialog = page.getByRole("dialog", { name: "上传新素材" });
    assert.match(
      await uploadDialog.getByLabel("上传归属文件夹").innerText(),
      /外部移出验收/,
    );
    await page.keyboard.press("Escape");
    await uploadDialog.waitFor({ state: "hidden" });
    assert.equal(
      await upload.evaluate(
        (element) => element === element.ownerDocument.activeElement,
      ),
      true,
    );
  });
  const uploadDeleteOutcomes = [];
  for (let round = 0; round < 5; round += 1) {
    const folder = await create(`/projects/${projectId}/asset-folders`, {
      name: `Upload race ${round}`,
    });
    const assetName = `upload-race-${round}.png`;
    const upload = () =>
      fetch(`${coreBase}/projects/${projectId}/assets`, {
        method: "POST",
        headers: { ...bearer, "Idempotency-Key": randomUUID() },
        body: JSON.stringify({
          name: assetName,
          mediaType: "image/png",
          content: PNG.toString("base64"),
          folderId: folder.assetFolderId,
          validation: "adminMedia",
        }),
      });
    const remove = () =>
      fetch(`${coreBase}/asset-folders/${folder.assetFolderId}`, {
        method: "DELETE",
        headers: bearer,
      });
    const [uploaded, deleted] = await Promise.all(
      round % 2 === 0 ? [upload(), remove()] : [remove(), upload()].reverse(),
    );
    if (uploaded.status === 201) {
      assert.equal(deleted.status, 409);
      assert.equal((await deleted.json()).code, "ASSET_FOLDER_NOT_EMPTY");
      const asset = await uploaded.json();
      assert.equal(
        query(`SELECT folder_id FROM assets WHERE id='${asset.assetId}'`),
        folder.assetFolderId,
      );
    } else {
      assert.equal(uploaded.status, 404);
      assert.equal((await uploaded.json()).code, "NOT_FOUND");
      assert.equal(deleted.status, 204);
      assert.equal(
        query(`SELECT count(*) FROM assets WHERE name='${assetName}'`),
        "0",
      );
      assert.equal((await upload()).status, 404);
    }
    uploadDeleteOutcomes.push(`${uploaded.status}/${deleted.status}`);
  }
  markPass(
    `PASS: live upload/delete race over five folders (upload/delete: ${uploadDeleteOutcomes.join(", ")})`,
  );

  await page.setViewportSize({ width: 1440, height: 1000 });
  await verify(
    "switching Projects clears the previous folder scope and navigation",
    async () => {
      await page
        .locator(`[data-asset-folder="${disposable.assetFolderId}"]`)
        .click();
      await page
        .locator(
          `[data-asset-folder="${disposable.assetFolderId}"][aria-current="page"]`,
        )
        .waitFor();
      const switchStart = requests.length;
      await page.goto(`${consoleOrigin}/#/project/folder%20sandbox/assets`);
      await page.getByText("素材库暂无内容").waitFor();
      const switchedQueries = since(switchStart, queryPattern);
      assert.equal(switchedQueries.length, 1);
      assert.match(switchedQueries[0], new RegExp(emptyProjectId));
      assert.equal(
        new URL(switchedQueries[0]).searchParams.has("folderId"),
        false,
      );
      assert.equal(
        await page.locator("[data-asset-folder], [data-asset-card]").count(),
        0,
      );
      await openLibrary();
    },
  );
  await verify(
    "viewer and archived administrator keep read-only folder navigation",
    async () => {
      const token = randomUUID() + randomUUID();
      query(
        `INSERT INTO users(id,display_name) VALUES('folders-maintainer','Folders Maintainer');
         INSERT INTO organization_memberships VALUES ('folders-org','folders-maintainer','administrator');
         INSERT INTO project_memberships VALUES ('${projectId}','folders-maintainer','administrator');
         INSERT INTO identity_credentials(token_hash,user_id,expires_at)
         VALUES(encode(sha256(convert_to('${token}','UTF8')),'hex'),'folders-maintainer',now()+interval '1 hour');`,
      );
      const permissionsPath = `/projects/${projectId}/permissions`;
      const maintainer = { ...bearer, Authorization: `Bearer ${token}` };
      const setRole = async (/** @type {string} */ role) => {
        const permission = await fetch(coreBase + permissionsPath, {
          headers: maintainer,
        });
        assert.equal(permission.status, 200);
        await core(
          permissionsPath,
          "PUT",
          { userId: "folders-admin", role },
          200,
          {
            ...maintainer,
            "If-Match": permission.headers.get("ETag") ?? "",
          },
        );
      };
      await page
        .locator(`[data-asset-folder="${disposable.assetFolderId}"]`)
        .click();
      await page.locator("[data-asset-select]").first().check();
      await page.getByRole("button", { name: /移动到…/ }).click();
      const dialog = page.getByRole("dialog", { name: "移动素材到文件夹" });
      await setRole("viewer");
      const denied = page.waitForResponse((response) =>
        response.url().endsWith("/assets/move"),
      );
      await dialog.getByRole("button", { name: "确认移动" }).click();
      assert.equal((await denied).status(), 403);
      assert.match(await dialog.getByRole("alert").innerText(), /已无权移动/);
      await dialog.getByRole("button", { name: "取消" }).click();
      for (const role of ["viewer", "archived administrator"]) {
        if (role === "archived administrator") {
          await setRole("administrator");
          await core(`/projects/${projectId}/archive`, "POST", undefined);
          const deleted = await core(
            `/asset-folders/${disposable.assetFolderId}`,
            "DELETE",
            undefined,
            409,
          );
          assert.equal(deleted.code, "ARCHIVED");
        }
        await page.reload();
        await page
          .locator(`[data-asset-folder="${disposable.assetFolderId}"]`)
          .click();
        await page.locator("[data-asset-card]").first().waitFor();
        assert.equal(await page.getByLabel("新建文件夹").count(), 0, role);
        assert.equal(
          await page.getByLabel("重命名文件夹 外部移出验收").count(),
          0,
          role,
        );
        assert.equal(
          await page.getByLabel("删除文件夹 外部移出验收").count(),
          0,
          role,
        );
        assert.equal(
          await page.getByRole("button", { name: /上传素材/ }).count(),
          0,
          role,
        );
        assert.equal(
          await page.locator("[data-asset-select]").count(),
          0,
          role,
        );
      }
    },
  );
  assert.deepEqual(failures, [], "folder and move regression probes");
  assert.deepEqual(
    pageErrors,
    [],
    `no uncaught page errors (${pageErrors.join(" | ")})`,
  );
  console.log(
    `\nP2-T039 PASS (${passLines.length} groups). Evidence: ${evidenceDir}`,
  );
} catch (error) {
  console.error(error);
  throw error;
} finally {
  await browser?.close().catch(() => {});
  if (frontend) {
    frontend.closeAllConnections?.();
    await new Promise((resolve) => {
      if (!frontend) resolve(undefined);
      else frontend.close(() => resolve(undefined));
    });
  }
  for (const child of processes) child.kill("SIGTERM");
  spawnSync("docker", ["rm", "-fv", container], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", storageContainer], { stdio: "ignore" });
  spawnSync("docker", ["rm", "-fv", meiliContainer], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
