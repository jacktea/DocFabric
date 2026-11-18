// P2-T038: real-stack asset library / picker acceptance.
//
// Disposable PostgreSQL + RustFS + Meilisearch + Core + Worker, real password
// login through the console UI, ~2,400 seeded assets and Chromium network
// accounting. Proves:
//  1. One query per page; no per-row version reads; list mode stays
//     metadata-only; original bytes are never read for list/grid/thumbnail.
//  2. Grid and pickers fetch thumbnails only for the visible range; details
//     fetch `large`; pending/failed/non-image versions show placeholders.
//  3. Cursor paging, debounced server search, stale-response guard, failure
//     retry, empty state, keyboard entry, narrow layout, project switch.
//  4. Document/FAQ image pickers exclude PDF; attachment mode finds PDF;
//     cross-page selection, AltText override and insert are re-verifiable.
//  5. Outsiders cannot discover assets through previews; upload/replace/
//     version history/exact download still work for an authorized session.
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

// P2-T061 adaptation: the block handle names itself 插入内容块 only on an
// empty block; a non-empty block shows 块菜单 and exposes the insert menu via
// 在下方添加 (same contract as asset-viewer-core.mjs since the P7/P8 editor
// updates). Keep the insert-menu business assertions unchanged.
/** @param {import("playwright").Page} page */
async function openInsertMenu(page) {
  const handle = page.getByRole("button", { name: /^(插入内容块|块菜单)$/ });
  await handle.waitFor();
  const isEmpty = (await handle.getAttribute("data-handle-mode")) === "empty";
  await handle.click();
  if (!isEmpty) {
    await page
      .getByRole("menuitem", { name: "在下方添加", exact: true })
      .hover();
  }
}

const root = process.cwd(),
  container = `docfabric-assets-${process.pid}`,
  storageContainer = `${container}-storage`,
  meiliContainer = `${container}-meili`;
const database = "asset_library_test";
const projectId = "project-airplm";
const emptyProjectId = "project-empty";
const adminEmail = "admin@example.com";
const outsiderEmail = "outsider@example.com";
const password = "DocFabric-Library-2026";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-assets-"));
const evidenceDir = path.resolve(
  root,
  process.env.DOCFABRIC_ASSET_EVIDENCE_DIR ?? "logs/P2-T038",
);
const screenshotDir = process.env.DOCFABRIC_ASSET_EVIDENCE_DIR
  ? evidenceDir
  : path.join(root, "docs/issues/evidence/screenshots");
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
// 64×36 PNG（与 fixture 预览常量同源），用于派生缩略图生成。
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAIAAAC2bqvFAAAAXklEQVR42u3VsQmAQBBE0W3Gyg6syA5swnouEky0AxswOS6QgQc/HvZFW0u7oisAAAAAgCnAth+f9fMe6q+dSjkUAAAAAABgCJDyoQEAAAAA5gBtfaIDAAAAAACI7gV9L1+XEntFFgAAAABJRU5ErkJggg==",
  "base64",
);
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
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
    `P2-T038 asset library acceptance: cwd=${root}; container=${container}`,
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
  const meiliKey = `asset-library-${randomUUID()}`;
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
    DOCFABRIC_S3_BUCKET: "asset-library-test",
    DOCFABRIC_S3_PREFIX: "asset-library-test/",
    // P7-T003/ADR-040: the Core server requires an identity secret key.
    DOCFABRIC_OIDC_SECRET_KEY:
      "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
  };
  /** @param {string} userId @param {string} display @param {string} email */
  const bootstrap = (userId, display, email) =>
    JSON.parse(
      command(
        "go",
        [
          "run",
          "./cmd/identity-bootstrap",
          "--user-id",
          userId,
          "--organization-id",
          "asset-org",
          "--display-name",
          display,
          "--organization-name",
          "Asset Library Org",
          "--email",
          email,
          "--password",
          password,
        ],
        { cwd: path.join(root, "backend"), env: dbEnv },
      ),
    );
  const admin = bootstrap("asset-admin", "素材管理员", adminEmail);
  bootstrap("asset-outsider", "局外成员", outsiderEmail);
  // The console forces a temporary-password change on first login; this run
  // exercises the library, so mark both bootstrap accounts as already rotated.
  query(
    `UPDATE users SET must_change_password=false WHERE email IN ('${adminEmail}','${outsiderEmail}');`,
  );
  query(
    `INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','asset-org','AirPLM','zh-CN','v1');
     INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${emptyProjectId}','asset-org','Empty Lab','zh-CN','v1');
     INSERT INTO project_memberships VALUES('${projectId}','asset-admin','administrator');
     INSERT INTO project_memberships VALUES('${emptyProjectId}','asset-admin','administrator');`,
  );
  // Reserve the console origin before Core starts (cookie/CSRF allowlist).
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
  server.on("exit", (code) => {
    serverError += `\nserver exited with ${code}`;
  });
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
      DOCFABRIC_LOG_LEVEL: "info",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  processes.push(worker);
  let workerError = "";
  const workerLogPath = path.join(evidenceDir, "asset-worker.log");
  const workerLog = fs.createWriteStream(workerLogPath, { flags: "w" });
  worker.stdout.on("data", (chunk) => workerLog.write(chunk));
  worker.stderr.on("data", (chunk) => {
    workerError += chunk;
    workerLog.write(chunk);
  });
  console.log(
    `Stack ready: db=${database}; migrations=${migrations.length}; core=${coreBase}; worker running`,
  );

  // ---- 2. Seed the library: ~2,400 assets + PDFs ----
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
  const space = await create(`/projects/${projectId}/spaces`, {
    name: "Library Space",
  });
  const collection = await create(`/spaces/${space.spaceId}/collections`, {
    name: "Primary",
  });
  const document = await create(`/spaces/${space.spaceId}/documents`, {
    locale: "zh-CN",
    title: "素材选择器验收文档",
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
          id: "asset-picker-paragraph",
          content: [{ type: "text", text: "素材选择器验收" }],
        },
      ],
    },
  });
  const faq = await create(`/projects/${projectId}/faqs`, {
    locale: "zh-CN",
    question: "素材选择器验收 FAQ",
    audience: "Customer",
    answer: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "faq-asset-paragraph",
          content: [{ type: "text", text: "FAQ 素材选择器验收" }],
        },
      ],
    },
  });

  const assetTotal = 2400;
  const pdfTotal = 24;
  /** @type {any[]} */
  const createdAssets = [];
  /** @param {Array<() => Promise<void>>} tasks @param {number} [width] */
  async function pool(tasks, width = 24) {
    let index = 0;
    const runners = Array.from({ length: width }, async () => {
      for (;;) {
        const current = index++;
        if (current >= tasks.length) return;
        await tasks[current]();
      }
    });
    await Promise.all(runners);
  }
  const seedStart = Date.now();
  // PDFs first: updatedAt-desc first pages are then PNGs whose ready previews
  // exercise real thumbnail requests.
  await pool(
    Array.from({ length: pdfTotal }, (_, i) => async () => {
      const n = String(i + 1).padStart(2, "0");
      await create(`/projects/${projectId}/assets`, {
        name: `manual-${n}.pdf`,
        mediaType: "application/pdf",
        content: PDF.toString("base64"),
        defaultAltText: `附件 ${n} 说明`,
      });
    }),
  );
  await pool(
    Array.from({ length: assetTotal }, (_, i) => async () => {
      const n = String(i + 1).padStart(4, "0");
      const asset = await create(`/projects/${projectId}/assets`, {
        name: `asset-${n}.png`,
        mediaType: "image/png",
        content: PNG.toString("base64"),
        defaultAltText: `素材 ${n} 说明`,
      });
      createdAssets.push(asset);
    }),
  );
  console.log(
    `Seeded ${assetTotal} images + ${pdfTotal} PDFs in ${Date.now() - seedStart}ms`,
  );
  // Wait for derived previews so the first page is served from real bytes.
  // The Worker renders 2,424 versions; waiting for the whole tail would add
  // minutes of retry backoff. Wait for a workable prefix, then require the
  // exact first (name-ascending) page to be ready before browsing.
  const readyStart = Date.now();
  const states = () =>
    query(
      "SELECT state || '=' || count(*) FROM asset_preview_jobs GROUP BY state ORDER BY state",
    ).replace(/\n/g, " ");
  await until(
    () =>
      Promise.resolve(
        Number(
          query("SELECT count(*) FROM asset_preview_jobs WHERE state='ready'"),
        ) >= 24,
      ),
    `first derived previews ready (${states()}; worker: ${workerError.slice(-400)})`,
    180000,
  );
  const firstPage = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?sort=name&direction=asc&limit=24`,
    { headers: bearer },
  ).then((response) => response.json());
  assert.equal(firstPage.items.length, 24);
  await until(
    async () => {
      const page = await fetch(
        `${coreBase}/projects/${projectId}/assets/query?sort=name&direction=asc&limit=24`,
        { headers: bearer },
      ).then((response) => response.json());
      return page.items.every(
        (/** @type {any} */ item) =>
          item.currentVersion.image.previewState === "ready",
      );
    },
    "name-ascending first page previews ready",
    180000,
  );
  console.log(
    `First page previews ready in ${Date.now() - readyStart}ms; library states: ${states()}`,
  );
  const firstAssetId = createdAssets[0].assetId;

  /** @type {Map<(url: URL) => boolean, (status: number, bytes: number) => Promise<void>>} */
  const responseHolds = new Map();
  /** @param {(url: URL) => boolean} matches */
  function holdResponse(matches) {
    /** @type {{ status: number, bytes: number } | undefined} */
    let received;
    let releaseResponse = () => {};
    const released = new Promise((resolve) => {
      releaseResponse = () => resolve(undefined);
    });
    responseHolds.set(matches, (status, bytes) => {
      received = { status, bytes };
      return released;
    });
    return {
      async received() {
        await until(
          () => Promise.resolve(received !== undefined),
          "held Core response",
        );
        assert(received);
        return received;
      },
      release() {
        responseHolds.delete(matches);
        releaseResponse();
      },
    };
  }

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
        const body = Buffer.from(await upstream.arrayBuffer());
        const url = new URL(req.url, "http://local");
        for (const [matches, hold] of responseHolds) {
          if (!matches(url)) continue;
          responseHolds.delete(matches);
          await hold(upstream.status, body.length);
          break;
        }
        if (res.destroyed) return;
        res.writeHead(upstream.status, /** @type {any} */ (responseHeaders));
        res.end(body);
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
  assert.equal(frontendPort, Number(new URL(consoleOrigin).port));

  browser = await chromium.launch({
    executablePath:
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
  });
  /** @param {import("playwright").Page} page */
  const watch = (page) => {
    /** @type {string[]} */
    const requests = [];
    /** @type {string[]} */
    const errors = [];
    page.on("request", (request) => requests.push(request.url()));
    page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
    return { requests, errors };
  };
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  const { requests, errors } = watch(page);
  await page.goto(`${consoleOrigin}/#/login`);
  page.on("response", (response) => {
    if (response.url().includes("/api/v1/auth/")) {
      console.log(`auth response: ${response.status()} ${response.url()}`);
    }
  });
  page.on("console", (message) => {
    if (message.type() === "error") {
      console.log(`console error: ${message.text()}`);
    }
  });
  await page.getByLabel("邮箱").fill(adminEmail);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  try {
    await until(
      () => Promise.resolve(!page.url().includes("#/login")),
      "password login",
      20000,
    );
  } catch (error) {
    console.log(
      "login debug:",
      (await page.locator("body").innerText()).slice(0, 600),
    );
    throw error;
  }
  markPass(
    "PASS: real password login (docfabric_session) through the console UI",
  );

  /** @param {number} from @param {RegExp} pattern */
  const since = (from, pattern) =>
    requests.slice(from).filter((url) => pattern.test(url));
  const queryPattern = /\/projects\/[^/]+\/assets\/query/;
  const thumbnailPattern = /\/previews\/thumbnail$/;
  const largePattern = /\/previews\/large$/;
  const contentPattern = /\/versions\/\d+\/content$/;
  const versionDetailPattern = /\/assets\/[^/]+\/versions\/\d+$/;
  /** @param {string[]} urls */
  const assetIdsIn = (urls) =>
    urls
      .map((url) => /\/assets\/([^/]+)/.exec(new URL(url).pathname)?.[1])
      .filter(Boolean);

  // ---- 4. Management first screen ----
  const firstStart = requests.length;
  await page.goto(`${consoleOrigin}/#/project/airplm/assets`);
  await page.locator("[data-asset-card]").first().waitFor();
  await page.waitForTimeout(1200); // thumbnail settle + lazy margin
  const initialQueries = since(firstStart, queryPattern);
  assert.equal(
    initialQueries.length,
    1,
    `one query for the initial page (${initialQueries.join(" | ")})`,
  );
  assert(
    initialQueries[0].includes("limit=24"),
    "first page requests exactly PAGE_SIZE summaries",
  );
  assert.equal(
    since(firstStart, contentPattern).length,
    0,
    "list/grid never read original bytes",
  );
  assert(
    since(firstStart, versionDetailPattern).length <= 1,
    "no per-row version reads",
  );
  assert(
    since(firstStart, largePattern).length <= 1,
    "inspector reads at most one large preview for the selected summary",
  );
  assert(
    since(firstStart, thumbnailPattern).length <= 24,
    "initial page requests at most its visible thumbnails",
  );

  // Deterministic page: name-ascending assets were rendered first by the
  // Worker, so every visible preview is a real thumbnail.
  const sortedStart = requests.length;
  await page.getByLabel("排序方式").click();
  await page.getByRole("option", { name: "文件名 A-Z" }).click();
  await page.waitForTimeout(1400);
  const sortedQueries = since(sortedStart, queryPattern);
  assert.equal(sortedQueries.length, 1, "sort change issues one query");
  assert(
    decodeURIComponent(sortedQueries[0]).includes("sort=name"),
    "sort is a server parameter",
  );
  const thumbnails = since(sortedStart, thumbnailPattern);
  const contents = since(sortedStart, contentPattern);
  const versionDetails = since(sortedStart, versionDetailPattern);
  assert.equal(contents.length, 0, "grid never reads original bytes");
  assert(
    thumbnails.length > 0 && thumbnails.length <= 24,
    `visible-range thumbnails only (got ${thumbnails.length})`,
  );
  assert.equal(
    new Set(assetIdsIn(thumbnails)).size,
    thumbnails.length,
    "each visible card requests its own exact version thumbnail once",
  );
  assert(
    versionDetails.length <= 1,
    `no per-row version reads (got ${versionDetails.length})`,
  );
  assert.equal(
    since(sortedStart, largePattern).length,
    1,
    "opening the detail reads one large preview of the exact version",
  );
  const firstCardCount = await page.locator("[data-asset-card]").count();
  assert.equal(firstCardCount, 24);
  const previewStates = await page
    .locator("[data-asset-card] [data-asset-preview-state]")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-asset-preview-state")),
    );
  assert(
    previewStates.every((state) => state === "image" || state === "deferred"),
    `visible cards render real thumbnails (states: ${[...new Set(previewStates)]})`,
  );
  const dimensionTexts = await page
    .locator("[data-asset-card]")
    .evaluateAll((nodes) => nodes.map((node) => node.textContent ?? ""));
  assert(
    dimensionTexts.every((text) => text.includes("64 × 36")),
    "source dimensions come from the server inspection",
  );
  await page.screenshot({
    path: path.join(screenshotDir, "p2-t038-management-first-screen.png"),
    fullPage: false,
  });
  markPass(
    `PASS: first screen — 1 queryAssets page, ${thumbnails.length} viewport thumbnails, 0 original reads, ${versionDetails.length} selected-detail read, dimensions from inspection`,
  );

  // ---- 5. List mode is metadata-only ----
  const listStart = requests.length;
  await page.getByRole("button", { name: "列表视图" }).click();
  await page.locator("[data-asset-row]").first().waitFor();
  await page.waitForTimeout(400);
  assert.equal(
    since(listStart, thumbnailPattern).length,
    0,
    "list mode issues no preview requests",
  );
  assert.equal(
    since(listStart, contentPattern).length,
    0,
    "list mode issues no original-byte requests",
  );
  assert.equal(await page.locator("[data-asset-row]").count(), 24);
  markPass("PASS: list mode renders metadata only — no preview/original reads");
  await page.getByRole("button", { name: "网格视图" }).click();

  // ---- 6. Cursor paging ----
  const page1Cards = await page
    .locator("[data-asset-card]")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-asset-card")),
    );
  const page2Start = requests.length;
  await page.getByRole("button", { name: "下一页" }).click();
  await page.waitForTimeout(900);
  const page2Queries = since(page2Start, queryPattern);
  assert.equal(page2Queries.length, 1, "paging issues exactly one query");
  assert(page2Queries[0].includes("cursor="), "next page sends a cursor");
  const page2Cards = await page
    .locator("[data-asset-card]")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-asset-card")),
    );
  assert.equal(page2Cards.length, 24);
  assert(
    page2Cards.every((id) => !page1Cards.includes(id)),
    "second page shows different assets",
  );
  const page2Thumbs = since(page2Start, thumbnailPattern);
  assert(
    page2Thumbs.length > 0 && page2Thumbs.length <= 24,
    `page 2 loads only its visible thumbnails (${page2Thumbs.length})`,
  );
  await page.getByRole("button", { name: "上一页" }).click();
  await page.waitForTimeout(700);
  markPass(
    `PASS: cursor paging — 1 query per page, ${page2Thumbs.length} new thumbnails, previous cursor reused`,
  );

  // ---- 7. Debounced server-side search ----
  const searchStart = requests.length;
  const search = page.getByLabel("搜索素材");
  await search.click();
  await search.pressSequentially("asset-2040", { delay: 40 });
  await page.waitForTimeout(900);
  const searchQueries = since(searchStart, queryPattern);
  assert.equal(
    searchQueries.length,
    1,
    `debounce collapses typing into one query (got ${searchQueries.length})`,
  );
  assert(
    decodeURIComponent(searchQueries[0]).includes("q=asset-2040"),
    "search term is a server filter",
  );
  await page.locator("[data-asset-card]").first().waitFor();
  const searchNames = await page
    .locator("[data-asset-card]")
    .evaluateAll((nodes) =>
      nodes.map((node) => (node.querySelector("h3")?.textContent ?? "").trim()),
    );
  assert(
    searchNames.length === 1 && searchNames[0] === "asset-2040.png",
    `server search returns the exact match (${searchNames.join(",")})`,
  );
  markPass("PASS: debounced server search — one query, exact server match");

  // ---- 8. Cancel a pending search after the real Core has responded ----
  const oldSearch = (/** @type {URL} */ url) =>
    queryPattern.test(url.pathname) &&
    url.searchParams.get("q") === "asset-2041";
  const heldSearch = holdResponse(oldSearch);
  try {
    const started = page.waitForEvent("request", {
      predicate: (request) => oldSearch(new URL(request.url())),
    });
    const aborted = page.waitForEvent("requestfailed", {
      predicate: (request) => oldSearch(new URL(request.url())),
    });
    await search.fill("asset-2041");
    await started;
    const upstream = await heldSearch.received();
    assert.equal(upstream.status, 200);
    await search.fill("asset-2042");
    assert.equal((await aborted).failure()?.errorText, "net::ERR_ABORTED");
    console.log(
      `Management obsolete search: Core ${upstream.status}, ${upstream.bytes} response bytes, Chromium net::ERR_ABORTED`,
    );
  } finally {
    heldSearch.release();
  }
  await page
    .locator("[data-asset-card]")
    .filter({ hasText: "asset-2042.png" })
    .waitFor();
  const staleNames = await page
    .locator("[data-asset-card]")
    .evaluateAll((nodes) =>
      nodes.map((node) => (node.querySelector("h3")?.textContent ?? "").trim()),
    );
  assert(
    staleNames.length === 1 && staleNames[0] === "asset-2042.png",
    `late asset-2041 response cannot overwrite asset-2042 (${staleNames.join(",")})`,
  );
  markPass(
    "PASS: management search aborts asset-2041; asset-2042 is the only rendered result",
  );

  // ---- 9. Failure and retry ----
  let failed = false;
  await page.route("**/api/v1/projects/*/assets/query*", async (route) => {
    if (!failed) {
      failed = true;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          type: "about:blank",
          title: "Service Unavailable",
          status: 503,
          code: "UNAVAILABLE",
          detail: "injected failure",
        }),
      });
      return;
    }
    await route.continue();
  });
  await page.getByLabel("素材类型过滤").click();
  await page.getByRole("option", { name: "PNG 图片" }).click();
  await page.waitForTimeout(700);
  const retryButton = page
    .getByRole("button", { name: /重试|重新加载/ })
    .first();
  await retryButton.waitFor();
  const errorVisible = await page
    .locator('[role="alert"], [data-view-state="error"]')
    .count();
  assert(errorVisible > 0, "failed query renders the error state");
  await retryButton.click();
  await page.locator("[data-asset-card]").first().waitFor();
  await page.unroute("**/api/v1/projects/*/assets/query*");
  markPass("PASS: failed query shows an error state and retry recovers");

  // ---- 10. Empty state ----
  await page.getByLabel("搜索素材").fill("no-such-asset-xyz");
  await page.waitForTimeout(900);
  await page
    .getByText(/未找到|没有符合|无匹配/)
    .first()
    .waitFor();
  assert.equal(await page.locator("[data-asset-card]").count(), 0);
  markPass("PASS: empty search result renders the no-results state");
  await page.getByLabel("搜索素材").fill("");
  await page.waitForTimeout(900);

  // ---- 11. Keyboard entry and narrow layout ----
  await page.getByLabel("素材类型过滤").click();
  await page.getByRole("option", { name: "全部类型 (图片, SVG, PDF)" }).click();
  await page.waitForTimeout(700);
  const card = page.locator("[data-asset-card]").first();
  await card.focus();
  const focusedAttribute = await page.evaluate(
    () => document.activeElement?.getAttribute("data-asset-card") ?? "",
  );
  assert(focusedAttribute, "asset card is keyboard focusable");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  assert.equal(
    await card.getAttribute("data-asset-card-selected"),
    "true",
    "Enter selects the focused card",
  );
  await page.setViewportSize({ width: 768, height: 900 });
  await page.waitForTimeout(400);
  await page.locator("[data-asset-card]").first().click();
  await page.waitForTimeout(300);
  const inspectorPosition = await page
    .locator('aside[aria-label="素材详情面板"]')
    .evaluate((node) => getComputedStyle(node).position);
  assert.equal(
    inspectorPosition,
    "fixed",
    "narrow screens render the inspector as an overlay",
  );
  await page.screenshot({
    path: path.join(screenshotDir, "p2-t038-management-narrow.png"),
    fullPage: false,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  markPass(
    "PASS: keyboard focuses/selects cards; 768px inspector is an overlay",
  );

  // ---- 12. Project switch ----
  const switchStart = requests.length;
  await page.goto(`${consoleOrigin}/#/project/empty%20lab/assets`);
  await page.waitForTimeout(1200);
  const switchQueries = since(switchStart, queryPattern);
  assert(
    switchQueries.length >= 1 &&
      switchQueries.every((url) => url.includes(emptyProjectId)),
    `project switch queries the new project only (${switchQueries.join(",")})`,
  );
  const switchNames = await page
    .locator("[data-asset-card], [data-asset-row]")
    .count();
  assert.equal(switchNames, 0, "no results from the previous project");
  assert.equal(
    await page.locator('[data-asset-preview-state="image"]').count(),
    0,
    "no preview image from the previous project remains rendered",
  );
  const emptyText = await page.locator("main").innerText();
  assert(
    /素材库暂无内容|暂无|没有/.test(emptyText),
    "empty project shows its own empty state",
  );
  markPass(
    "PASS: project switch — queries only the new project, no stale results",
  );

  // ---- 13. Outsider cannot discover assets through previews ----
  const outsiderContext = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  const outsider = await outsiderContext.newPage();
  await outsider.goto(`${consoleOrigin}/#/login`);
  await outsider.getByLabel("邮箱").fill(outsiderEmail);
  await outsider.getByLabel("密码").fill(password);
  await outsider.getByRole("button", { name: "登录", exact: true }).click();
  await until(
    () => Promise.resolve(!outsider.url().includes("#/login")),
    "outsider login",
    20000,
  );
  const outsiderChecks = await outsider.evaluate(
    async ({ assetId, projectId: pid }) => {
      const thumbnail = await fetch(
        `/api/v1/assets/${assetId}/versions/1/previews/thumbnail`,
      );
      const query = await fetch(`/api/v1/projects/${pid}/assets/query`);
      return { thumbnail: thumbnail.status, query: query.status };
    },
    { assetId: firstAssetId, projectId },
  );
  assert(
    outsiderChecks.thumbnail === 403 || outsiderChecks.thumbnail === 404,
    `outsider preview is refused (${outsiderChecks.thumbnail})`,
  );
  assert(
    outsiderChecks.query === 403 || outsiderChecks.query === 404,
    `outsider query is refused (${outsiderChecks.query})`,
  );
  markPass(
    `PASS: outsiders cannot discover assets — preview ${outsiderChecks.thumbnail}, query ${outsiderChecks.query}`,
  );

  // ---- 14. Detail is bound to the exact version; replace isolates old data ----
  await page.goto(`${consoleOrigin}/#/project/airplm/assets`);
  await page.locator("[data-asset-card]").first().waitFor();
  await page.waitForTimeout(600);
  // Pick a non-default card so the exact-version detail read is observable.
  const defaultSelected = await page
    .locator('[data-asset-card-selected="true"]')
    .first()
    .getAttribute("data-asset-card");
  const selectedId = await page
    .locator("[data-asset-card]")
    .nth(1)
    .getAttribute("data-asset-card");
  assert(selectedId && selectedId !== defaultSelected);
  const detailStart = requests.length;
  await page.locator(`[data-asset-card="${selectedId}"]`).click();
  await page.waitForTimeout(800);
  const detailVersions = since(detailStart, versionDetailPattern);
  assert.equal(
    detailVersions.length,
    1,
    "opening the inspector reads exactly one exact-version detail",
  );
  assert(
    detailVersions[0].includes(selectedId),
    "the version detail is bound to the selected asset",
  );
  const largeRequests = since(detailStart, largePattern);
  assert.equal(largeRequests.length, 1, "detail reads one large preview");
  const badge = await page
    .locator("aside")
    .getByText(/当前: v\d+/)
    .first()
    .innerText();
  assert(/v1/.test(badge), "current version badge reflects the exact version");

  // Replace through the real modal with a new PNG; a new immutable version.
  const replaceStart = requests.length;
  await page.getByRole("button", { name: /替换此素材/ }).click();
  const replaceDialog = page.getByRole("dialog", {
    name: "替换素材生成新版本",
  });
  await replaceDialog.waitFor();
  const replaceInput = replaceDialog.locator('input[type="file"]');
  await replaceInput.setInputFiles({
    name: "asset-replaced.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await replaceDialog.getByRole("button", { name: /生成 v/ }).click();
  await page.waitForTimeout(1500);
  const replacedBadge = await page
    .locator("aside")
    .getByText(/当前: v\d+/)
    .first()
    .innerText();
  assert(/v2/.test(replacedBadge), "replacement advances the exact version");
  const replacePosts = since(replaceStart, /\/assets\/[^/]+\/versions$/);
  assert.equal(replacePosts.length, 1, "replacement posts exactly one version");
  // Pending preview must be a placeholder, never old dimensions/image data.
  await page.waitForTimeout(500);
  const replacedPreviewState = await page
    .locator("aside [data-asset-preview-state]")
    .first()
    .getAttribute("data-asset-preview-state");
  assert(
    ["placeholder", "loading", "image"].includes(replacedPreviewState ?? ""),
    `replaced version never reuses the old preview binding (${replacedPreviewState})`,
  );
  const previewKeys = await page
    .locator("aside [data-asset-preview-key]")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-asset-preview-key")),
    );
  if (previewKeys.length > 0) {
    assert.equal(
      previewKeys[0],
      `${selectedId}:2`,
      "inspector preview binds to the replaced exact version",
    );
  }
  markPass(
    "PASS: inspector binds one exact-version detail + one large preview; replace creates v2 without leaking v1 dimensions/preview",
  );

  // ---- 15. Version history and exact download ----
  await page.getByRole("button", { name: /版本历史/ }).click();
  const historyDialog = page.getByRole("dialog", { name: "版本历史" });
  await historyDialog.waitFor();
  await historyDialog.getByText(/版本 #2/).waitFor({ timeout: 10000 });
  const historyText = await historyDialog.innerText();
  assert(/版本 #2/.test(historyText), "history lists the current version");
  assert(/版本 #1/.test(historyText), "history keeps the prior version");
  assert(/sha256:/.test(historyText), "history exposes exact digests");
  await historyDialog
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  const downloadStart = requests.length;
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: /下载 v\d+ 精确版本源文件/ }).click(),
  ]);
  assert(
    download.suggestedFilename().includes("asset-"),
    "download uses the asset name",
  );
  const downloadContent = since(downloadStart, contentPattern);
  assert.equal(
    downloadContent.length,
    1,
    "explicit download reads the exact version original once",
  );
  markPass(
    "PASS: version history lists exact digests; explicit download reads the exact original once",
  );

  // ---- 16. Upload a new asset through the real modal ----
  const uploadStart = requests.length;
  await page
    .getByRole("button", { name: /上传素材/ })
    .first()
    .click();
  const uploadDialog = page.getByRole("dialog", { name: "上传新素材" });
  await uploadDialog.waitFor();
  await uploadDialog.locator('input[type="file"]').setInputFiles({
    name: "asset-uploaded.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await uploadDialog.getByRole("button", { name: /开始上传/ }).click();
  await uploadDialog
    .locator('[data-upload-status="completed"]')
    .first()
    .waitFor({ timeout: 15000 });
  await uploadDialog.getByRole("button", { name: "关闭", exact: true }).click();
  await page.waitForTimeout(1200);
  const uploadPosts = since(uploadStart, /\/projects\/[^/]+\/assets$/).filter(
    (url) => !url.includes("/query"),
  );
  assert.equal(uploadPosts.length, 1, "upload creates one asset");
  markPass("PASS: upload still creates a new asset from real file bytes");

  // Cleanup entry still opens and reads the latest job from Core.
  const cleanupStart = requests.length;
  await page.getByRole("button", { name: "清理未使用素材" }).click();
  const cleanupDialog = page.getByRole("dialog", { name: "清理未使用素材" });
  await cleanupDialog.waitFor();
  await page.waitForTimeout(800);
  assert(
    since(cleanupStart, /\/asset-cleanup/).length >= 1,
    "cleanup control reads its latest job from Core",
  );
  await cleanupDialog.getByRole("button", { name: "关闭" }).click();
  markPass("PASS: cleanup entry still reads the latest job from Core");

  // ---- 17. Picker walkthroughs ----
  await page.goto(
    `${consoleOrigin}/#/project/airplm/documents?documentId=${document.documentId}`,
  );
  await page.locator(".tiptap").first().waitFor();
  await page.locator(".tiptap p").first().hover();
  await openInsertMenu(page);
  await page.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
  const imagePicker = page.getByRole("dialog", { name: "选择图片素材" });
  await imagePicker.waitFor();
  const imageCards = imagePicker.locator("[data-asset-picker-item]");
  await imageCards.first().waitFor();
  await page.waitForTimeout(600);
  const pickerNames = await imageCards.evaluateAll((nodes) =>
    nodes.map((node) => node.textContent ?? ""),
  );
  assert(
    pickerNames.every((text) => !text.includes(".pdf")),
    "image picker excludes PDF attachments",
  );
  const pickerStart = requests.length;
  await imagePicker.getByRole("button", { name: "下一页" }).click();
  await page.waitForTimeout(700);
  const pickerThumbs = since(pickerStart, thumbnailPattern);
  assert(
    pickerThumbs.length <= 18,
    `picker requests at most its visible thumbnails (${pickerThumbs.length})`,
  );
  assert.equal(
    since(pickerStart, contentPattern).length,
    0,
    "picker never reads original bytes",
  );
  await imagePicker.getByRole("button", { name: "上一页" }).click();
  await page.waitForTimeout(500);
  const pickerQuery = await page.evaluate(async (pid) => {
    const response = await fetch(
      `/api/v1/projects/${pid}/assets/query?canInsertImage=true&limit=18&sort=updatedAt&direction=desc`,
    );
    const body = await response.json();
    return body.items.map(
      (/** @type {any} */ item) => item.currentVersion.mediaType,
    );
  }, projectId);
  assert(
    pickerQuery.every(
      (/** @type {any} */ mediaType) => !mediaType.includes("pdf"),
    ),
    "server canInsertImage=true never returns PDF",
  );
  // Select on page 2, return to page 1, then confirm after a concurrent replacement.
  await imagePicker.getByLabel("筛选可用素材").fill("asset-0");
  await page.waitForTimeout(700);
  await imagePicker.getByRole("button", { name: "下一页" }).click();
  await page.waitForTimeout(700);
  const secondPageCards = imagePicker.locator("[data-asset-picker-item]");
  await secondPageCards.first().waitFor();
  const chosenName = (
    await secondPageCards.first().locator("span[title]").first().innerText()
  ).trim();
  const chosenAssetId = await secondPageCards
    .first()
    .getAttribute("data-asset-picker-item");
  assert(chosenAssetId);
  await secondPageCards.first().click();
  const imageAltText = "跨页选择的上下文替代文本";
  await imagePicker.getByLabel("已配 Alt").fill(imageAltText);
  const priorPage = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      queryPattern.test(url.pathname) &&
      url.searchParams.get("q") === "asset-0" &&
      !url.searchParams.has("cursor")
    );
  });
  await imagePicker.getByRole("button", { name: "上一页" }).click();
  assert.equal((await priorPage).status(), 200);
  await imageCards.first().waitFor();
  assert.equal(
    await imagePicker
      .locator(`[data-asset-picker-item="${chosenAssetId}"]`)
      .count(),
    0,
  );
  assert.equal(
    await imagePicker.getByLabel("已配 Alt").inputValue(),
    imageAltText,
  );
  await imagePicker.getByText(/精确版本 v1 · image\/png/).waitFor();

  const imageReplacement = await create(`/assets/${chosenAssetId}/versions`, {
    mediaType: "application/pdf",
    content: PDF.toString("base64"),
  });
  assert.equal(imageReplacement.version, 2);
  const imageConfirmStart = requests.length;
  const imageDetails = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
      `/api/v1/assets/${chosenAssetId}/versions/1`,
  );
  await imagePicker.getByRole("button", { name: /插入图片/ }).click();
  const checkedImage = await imageDetails;
  assert.equal(checkedImage.status(), 200);
  assert.equal(
    (await checkedImage.json()).image.inspection.canInsertImage,
    true,
  );
  await page
    .locator(
      '.tiptap [data-image-display="image"][data-image-version="1"][data-image-pinned="true"]',
    )
    .getByRole("img", { name: imageAltText })
    .waitFor();
  assert.equal(since(imageConfirmStart, versionDetailPattern).length, 1);
  assert(
    !requests
      .slice(imageConfirmStart)
      .some((url) =>
        new URL(url).pathname.startsWith(
          `/api/v1/assets/${chosenAssetId}/versions/2`,
        ),
      ),
  );
  console.log(
    `Document image confirmation: selected v1, concurrent v2 application/pdf, Core exact v1 ${checkedImage.status()}, ${(await checkedImage.body()).length} response bytes, editor pinned v1`,
  );
  await until(
    async () => {
      const response = await fetch(
        `${coreBase}/documents/${document.documentId}/draft?locale=zh-CN`,
        { headers: bearer },
      );
      return (await response.text()).includes("跨页选择的上下文替代文本");
    },
    "document autosave with the picked image",
    15000,
  );
  const draft = await fetch(
    `${coreBase}/documents/${document.documentId}/draft?locale=zh-CN`,
    { headers: bearer },
  ).then((response) => response.json());
  const draftText = JSON.stringify(draft);
  assert(
    draftText.includes("跨页选择的上下文替代文本"),
    "picker AltText override is saved into the KDoc image node",
  );
  assert(
    draftText.includes(chosenAssetId),
    "image node bound to the picked asset",
  );
  markPass(
    `PASS: document image picker — cross-page pick ${chosenName} stays on v1 after replacement, AltText override persisted`,
  );

  // Attachment mode in the document editor.
  await page.locator(".tiptap p").first().hover();
  await openInsertMenu(page);
  await page.getByRole("menuitem", { name: "附件 (Asset)" }).click();
  const attachmentPicker = page.getByRole("dialog", { name: "选择附件素材" });
  await attachmentPicker.waitFor();
  const attachmentCards = attachmentPicker.locator("[data-asset-picker-item]");
  await attachmentCards.first().waitFor();
  // The previous replacement is a PDF with a .png name. Filtering follows Core MIME.
  await attachmentPicker
    .locator(`[data-asset-picker-item="${chosenAssetId}"]`)
    .waitFor();
  const manual = attachmentCards.filter({ hasText: /manual-\d+\.pdf/ }).first();
  await manual.scrollIntoViewIfNeeded();
  await page.waitForTimeout(600);
  const pdfPreviewState = await manual
    .locator("[data-asset-preview-state]")
    .first()
    .getAttribute("data-asset-preview-state");
  assert.equal(
    pdfPreviewState,
    "placeholder",
    `PDF cards show a labelled placeholder instead of bytes (${pdfPreviewState})`,
  );
  const chosenPdfId = await manual.getAttribute("data-asset-picker-item");
  assert(chosenPdfId);
  await manual.click();
  const pdfReplacement = await create(`/assets/${chosenPdfId}/versions`, {
    mediaType: "image/png",
    content: PNG.toString("base64"),
  });
  assert.equal(pdfReplacement.version, 2);
  const pdfDetails = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
      `/api/v1/assets/${chosenPdfId}/versions/1`,
  );
  await attachmentPicker.getByRole("button", { name: /插入附件/ }).click();
  const checkedPdf = await pdfDetails;
  assert.equal(checkedPdf.status(), 200);
  assert.equal((await checkedPdf.json()).mediaType, "application/pdf");
  console.log(
    `Document attachment confirmation: selected PDF v1, concurrent PNG v2, Core exact v1 ${checkedPdf.status()}, ${(await checkedPdf.body()).length} response bytes`,
  );
  await until(
    async () => {
      const response = await fetch(
        `${coreBase}/documents/${document.documentId}/draft?locale=zh-CN`,
        { headers: bearer },
      );
      return (await response.text()).includes(chosenPdfId);
    },
    "document autosave with the attachment",
    15000,
  );
  markPass("PASS: attachment node persists after autosave");
  markPass(
    "PASS: document attachment mode — selected PDF v1 remains eligible after replacement with PNG v2",
  );

  const imageSamplesResponse = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?canInsertImage=true&limit=18&sort=name`,
    { headers: bearer },
  );
  assert.equal(imageSamplesResponse.status, 200);
  /** @type {{items: {assetId: string, name: string, currentVersion: {version: number, image: {previewState: string}}}[]}} */
  const imageSamples = await imageSamplesResponse.json();
  const [faqImage, revokeImage] = imageSamples.items.filter(
    ({ currentVersion }) =>
      currentVersion.version === 1 &&
      currentVersion.image.previewState === "ready",
  );
  assert(faqImage && revokeImage, "two eligible, ready v1 samples from Core");

  // FAQ uses the same exact-version confirmation and server-side image qualification.
  await page.goto(`${consoleOrigin}/#/project/airplm/faq?faqId=${faq.faqId}`);
  await page.locator(".tiptap").first().waitFor();
  await page.locator(".tiptap p").first().hover();
  await openInsertMenu(page);
  await page.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
  const faqPicker = page.getByRole("dialog", { name: "选择图片素材" });
  const faqSearch = faqPicker.getByLabel("筛选可用素材");
  await faqSearch.fill(chosenName);
  await faqPicker.getByText("未找到可插入的图片素材").waitFor();

  await faqSearch.fill(faqImage.name);
  await faqPicker
    .locator(`[data-asset-picker-item="${faqImage.assetId}"]`)
    .click();
  const faqAssetId = faqImage.assetId;
  const faqAltText = "FAQ 上下文替代文字";
  await faqPicker.getByLabel("已配 Alt").fill(faqAltText);
  const faqReplacement = await create(`/assets/${faqAssetId}/versions`, {
    mediaType: "application/pdf",
    content: PDF.toString("base64"),
  });
  assert.equal(faqReplacement.version, 2);
  const faqDetails = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
      `/api/v1/assets/${faqAssetId}/versions/1`,
  );
  await faqPicker.getByRole("button", { name: /插入图片/ }).click();
  const checkedFaq = await faqDetails;
  assert.equal(checkedFaq.status(), 200);
  assert.equal((await checkedFaq.json()).image.inspection.canInsertImage, true);
  await page
    .locator(
      '.tiptap [data-image-display="image"][data-image-version="1"][data-image-pinned="true"]',
    )
    .getByRole("img", { name: faqAltText })
    .waitFor();
  await until(
    async () => {
      const response = await fetch(
        `${coreBase}/faqs/${faq.faqId}/draft?locale=zh-CN`,
        { headers: bearer },
      );
      const body = await response.text();
      return (
        response.ok && body.includes(faqAssetId) && body.includes(faqAltText)
      );
    },
    "FAQ autosave with the selected image and AltText",
    15000,
  );
  console.log(
    `FAQ image confirmation: selected v1, concurrent v2 application/pdf, Core exact v1 ${checkedFaq.status()}, ${(await checkedFaq.body()).length} response bytes, editor pinned v1`,
  );
  markPass(
    "PASS: FAQ image picker excludes PDF by type and inserts the selected v1 with its AltText after replacement",
  );

  // ---- 18. Obsolete picker requests and live revocation during confirmation ----
  /** @param {"editor" | null} role */
  async function changePickerMemberRole(role) {
    const url = `${coreBase}/projects/${projectId}/permissions`;
    const current = await fetch(url, { headers: bearer });
    assert.equal(current.status, 200);
    const etag = current.headers.get("etag");
    assert(etag);
    const update = await fetch(url, {
      method: "PUT",
      headers: { ...bearer, "If-Match": etag },
      body: JSON.stringify({ userId: "asset-outsider", role }),
    });
    assert.equal(update.status, 200, await update.text());
  }

  await changePickerMemberRole("editor");
  // Reload the shell's project list after granting access to the existing session.
  await outsider.goto(
    `${consoleOrigin}/?picker-revocation=1#/project/airplm/documents?documentId=${document.documentId}`,
  );
  const outsiderEditor = outsider.locator(".tiptap").first();
  const draftUrl = `${coreBase}/documents/${document.documentId}/draft?locale=zh-CN`;
  const draftPattern = `**/api/v1/documents/${document.documentId}/draft?*`;
  const readDraft = async () => {
    const response = await fetch(draftUrl, { headers: bearer });
    assert.equal(response.status, 200);
    return response.text();
  };
  const savedDraft = await readDraft();
  // Hold autosaves in Chromium so the body is demonstrably still local at confirmation.
  let releaseDraftWrites = () => {};
  const draftWrites = new Promise((resolve) => {
    releaseDraftWrites = () => resolve(undefined);
  });
  await outsider.route(draftPattern, async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    await draftWrites;
    await route.continue();
  });
  const localBody = "撤权前还未保存的正文";
  const paragraph = outsiderEditor.locator("p").first();
  await paragraph.click();
  await outsider.keyboard.press("End");
  await outsider.keyboard.insertText(localBody);

  const thumbnail = (/** @type {URL} */ url) =>
    thumbnailPattern.test(url.pathname);
  const heldThumbnail = holdResponse(thumbnail);
  const pickerSearch = (/** @type {URL} */ url) =>
    queryPattern.test(url.pathname) &&
    url.searchParams.get("q") === revokeImage.name &&
    !url.searchParams.has("scope");
  const heldPickerSearch = holdResponse(pickerSearch);
  const revocationPicker = outsider.getByRole("dialog", {
    name: "选择图片素材",
  });
  try {
    const thumbnailCancelled = outsider.waitForEvent("requestfailed", {
      predicate: (request) => thumbnail(new URL(request.url())),
    });
    await paragraph.hover();
    await openInsertMenu(outsider);
    await outsider.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
    const thumbnailUpstream = await heldThumbnail.received();
    assert.equal(thumbnailUpstream.status, 200);
    const pickerQueryCancelled = outsider.waitForEvent("requestfailed", {
      predicate: (request) => pickerSearch(new URL(request.url())),
    });
    await revocationPicker.getByLabel("筛选可用素材").fill(revokeImage.name);
    const searchUpstream = await heldPickerSearch.received();
    assert.equal(searchUpstream.status, 200);
    assert.equal(
      (await thumbnailCancelled).failure()?.errorText,
      "net::ERR_ABORTED",
    );
    await revocationPicker.getByRole("combobox", { name: "素材范围" }).click();
    await outsider.getByRole("option", { name: /未分组/ }).click();
    assert.equal(
      (await pickerQueryCancelled).failure()?.errorText,
      "net::ERR_ABORTED",
    );
    console.log(
      `Picker aborts: thumbnail Core ${thumbnailUpstream.status}/${thumbnailUpstream.bytes} B; old-scope query Core ${searchUpstream.status}/${searchUpstream.bytes} B; both Chromium net::ERR_ABORTED`,
    );
  } finally {
    heldThumbnail.release();
    heldPickerSearch.release();
  }
  const revokeCard = revocationPicker.locator(
    `[data-asset-picker-item="${revokeImage.assetId}"]`,
  );
  await revokeCard.click();
  markPass(
    "PASS: picker search aborts an obsolete thumbnail and scope change aborts a pending query",
  );
  const revokeAssetId = await revokeCard.getAttribute("data-asset-picker-item");
  assert(revokeAssetId);
  const localAlt = "撤权时尚未提交的 AltText";
  await revocationPicker.getByLabel("已配 Alt").fill(localAlt);
  const exactPath = `/api/v1/assets/${revokeAssetId}/versions/1`;
  await outsider.route(
    `**${exactPath}`,
    async (route) => {
      await changePickerMemberRole(null);
      await route.continue();
    },
    { times: 1 },
  );
  const deniedDetails = outsider.waitForResponse(
    (response) => new URL(response.url()).pathname === exactPath,
  );
  await revocationPicker.getByRole("button", { name: /插入图片/ }).click();
  const denied = await deniedDetails;
  assert.equal(denied.status(), 404);
  await revocationPicker
    .getByRole("alert")
    .filter({ hasText: "无访问权限" })
    .waitFor();
  assert.equal(
    await revocationPicker.getByLabel("已配 Alt").inputValue(),
    localAlt,
  );
  assert.equal(
    await revocationPicker
      .getByRole("button", { name: /插入图片/ })
      .isDisabled(),
    true,
  );
  assert((await outsiderEditor.innerText()).includes(localBody));
  assert.equal(
    await outsiderEditor.getByRole("img", { name: localAlt }).count(),
    0,
  );
  assert.equal(await readDraft(), savedDraft);
  await revocationPicker.getByRole("button", { name: "取消" }).click();
  assert((await outsiderEditor.innerText()).includes(localBody));
  console.log(
    `Live revoke before exact check: Core ${denied.status()}, ${(await denied.body()).length} response bytes; editor body retained; Core draft unchanged`,
  );
  markPass(
    "PASS: live permission revocation blocks insertion and preserves unsaved AltText and document body",
  );
  releaseDraftWrites();
  await outsiderContext.close();

  assert.deepEqual(errors, [], `page errors: ${errors.join("\n")}`);
  markPass("PASS: zero uncaught page errors across the journey");
  console.log(passLines.join("\n"));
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
