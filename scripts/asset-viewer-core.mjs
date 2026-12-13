// @ts-nocheck
// P2-T040: real-stack full-screen viewer, upload validation and joint acceptance.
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
  process.env.DOCFABRIC_ASSET_EVIDENCE_DIR ?? "logs/P2-T040",
);
const screenshotDir = evidenceDir;
const consoleDist =
  process.env.DOCFABRIC_ASSET_CONSOLE_DIST ?? "apps/admin-web/dist";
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
const SVG = Buffer.from(
  '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="24" height="12"><rect width="24" height="12"/></svg>',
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
    `P2-T040 asset viewer acceptance: cwd=${root}; container=${container}`,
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
  // ADR-056: Collections are retired; a document created at the Space root
  // takes its single parent position from the unified tree.
  const space = await create(`/projects/${projectId}/spaces`, {
    name: "Library Space",
  });
  const document = await create(`/spaces/${space.spaceId}/documents`, {
    locale: "zh-CN",
    title: "素材选择器验收文档",
    audience: "Customer",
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
          // fetch() already decoded the gzip body and dropped its
          // content-encoding; the upstream content-length describes the
          // compressed bytes and would truncate the decoded body.
          if (
            key === "set-cookie" ||
            key === "content-encoding" ||
            key === "content-length"
          )
            return;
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
  const acceptanceFailures = [];
  console.log(`Chromium ${browser.version()}, viewport 1440x1000`);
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
  // P2-T141: the right rail stays collapsed until a card is opened, so the
  // "opening the detail" read below needs that explicit open.
  const sortedFirstCard = page.locator("[data-asset-card]").first();
  await sortedFirstCard.waitFor();
  await sortedFirstCard.click();
  await page.waitForTimeout(1400);
  assert.equal(
    await sortedFirstCard.getAttribute("data-asset-card-selected"),
    "true",
    "opening the first sorted card selects it",
  );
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
    path: path.join(screenshotDir, "p2-t040-management-first-screen.png"),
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
      nodes.map((node) => (node.querySelector("h2")?.textContent ?? "").trim()),
    );
  assert(
    searchNames.length === 1 && searchNames[0] === "asset-2040.png",
    `server search returns the exact match (${searchNames.join(",")})`,
  );
  markPass("PASS: debounced server search — one query, exact server match");

  // ---- 8. Stale response guard (out-of-order) ----
  let delayed = false;
  await page.route("**/api/v1/projects/*/assets/query*", async (route) => {
    const url = route.request().url();
    if (!delayed && decodeURIComponent(url).includes("q=asset-2041")) {
      delayed = true;
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    await route.continue();
  });
  await search.fill("asset-2041");
  await page.waitForTimeout(500); // first (delayed) query is in flight
  await search.fill("asset-2042");
  await page.waitForTimeout(2000);
  await page.unroute("**/api/v1/projects/*/assets/query*");
  const staleNames = await page
    .locator("[data-asset-card]")
    .evaluateAll((nodes) =>
      nodes.map((node) => (node.querySelector("h2")?.textContent ?? "").trim()),
    );
  assert(
    staleNames.length === 1 && staleNames[0] === "asset-2042.png",
    `late asset-2041 response cannot overwrite asset-2042 (${staleNames.join(",")})`,
  );
  markPass(
    "PASS: out-of-order responses — the delayed asset-2041 result never replaces asset-2042",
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
  await page.getByRole("option", { name: "全部类型" }).click();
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
  // P2-T141: below the inline-rail breakpoint the inspector is the right-hand
  // drawer instead of an <aside>; it must be that drawer and an overlay.
  const narrowInspector = page.getByTestId("asset-inspector-drawer");
  await narrowInspector.waitFor();
  assert.equal(
    await narrowInspector.getAttribute("aria-label"),
    "素材详情面板",
    "narrow screens render the inspector drawer",
  );
  assert.equal(
    await narrowInspector.evaluate((node) => getComputedStyle(node).position),
    "fixed",
    "narrow screens render the inspector as an overlay",
  );
  assert.equal(
    await page.locator('aside[aria-label="素材详情面板"]').count(),
    0,
    "narrow screens do not render the inline inspector rail",
  );
  await page.screenshot({
    path: path.join(screenshotDir, "p2-t040-management-narrow.png"),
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
      const original = await fetch(
        `/api/v1/assets/${assetId}/versions/1/content`,
      );
      return {
        thumbnail: thumbnail.status,
        query: query.status,
        original: original.status,
      };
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
  assert.equal(
    outsiderChecks.original,
    404,
    "outsider exact original is masked",
  );
  await outsiderContext.close();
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
  // Radix names a dialog by its visible title, so these dialogs are matched
  // on the title text rather than the aria-label.
  const replaceDialog = page.getByRole("dialog", {
    name: /^替换素材 · 生成 v\d+ 版本$/,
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
  const historyDialog = page.getByRole("dialog", {
    name: /^不可变版本历史 · \S+$/,
  });
  await historyDialog.waitFor();
  await historyDialog.getByText(/版本 #2/).waitFor({ timeout: 10000 });
  const historyText = await historyDialog.innerText();
  assert(/版本 #2/.test(historyText), "history lists the current version");
  assert(/版本 #1/.test(historyText), "history keeps the prior version");
  assert(/sha256:/.test(historyText), "history exposes exact digests");
  // The shared dialog chrome adds a header close button named "关闭" after
  // the body; the footer button is still the first match.
  await historyDialog
    .getByRole("button", { name: "关闭", exact: true })
    .first()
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
  await uploadDialog
    .getByRole("button", { name: /开始上传|重试失败项/ })
    .click();
  await uploadDialog
    .locator('[data-upload-status="completed"]')
    .first()
    .waitFor({ timeout: 15000 });
  await uploadDialog
    .getByRole("button", { name: "关闭", exact: true })
    .first()
    .click();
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
  await cleanupDialog.getByRole("button", { name: "关闭" }).first().click();
  markPass("PASS: cleanup entry still reads the latest job from Core");

  // ---- 17. Picker walkthroughs ----
  await page.goto(
    `${consoleOrigin}/#/project/airplm/documents?documentId=${document.documentId}`,
  );
  await page.locator(".tiptap").first().waitFor();
  await page.locator(".tiptap p").first().hover();
  await openInsertMenu(page);
  await page.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
  const imagePicker = page.getByRole("dialog", {
    name: "从项目素材库插入图片",
    exact: true,
  });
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
  // Cross-page selection: pick on page 2, then confirm.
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
  await imagePicker.getByLabel("已配 Alt").fill("跨页选择的上下文替代文本");
  await imagePicker.getByRole("button", { name: /插入图片/ }).click();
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
    `PASS: document image picker — no PDF, cross-page pick ${chosenName}, AltText override persisted`,
  );

  // Attachment mode in the document editor.
  await page.locator(".tiptap p").first().hover();
  await openInsertMenu(page);
  await page.getByRole("menuitem", { name: "附件 (Asset)" }).click();
  const attachmentPicker = page.getByRole("dialog", {
    name: "从项目素材库插入PDF 附件",
    exact: true,
  });
  await attachmentPicker.waitFor();
  const attachmentCards = attachmentPicker.locator("[data-asset-picker-item]");
  await attachmentCards.first().waitFor();
  const attachmentNames = await attachmentCards.evaluateAll((nodes) =>
    nodes.map((node) => node.textContent ?? ""),
  );
  assert(
    attachmentNames.length > 0 &&
      attachmentNames.every((text) => text.includes(".pdf")),
    "attachment picker finds PDFs only",
  );
  await attachmentCards.first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(600);
  const pdfPreviewState = await attachmentCards
    .first()
    .locator("[data-asset-preview-state]")
    .first()
    .getAttribute("data-asset-preview-state");
  assert.equal(
    pdfPreviewState,
    "placeholder",
    `PDF cards show a labelled placeholder instead of bytes (${pdfPreviewState})`,
  );
  const chosenPdfId = await attachmentCards
    .first()
    .getAttribute("data-asset-picker-item");
  assert(chosenPdfId);
  await attachmentCards.first().click();
  await attachmentPicker.getByRole("button", { name: /插入附件/ }).click();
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
  markPass("PASS: document attachment mode — PDF filter and attachment insert");

  const pasteImage = async (name, bytes) => {
    const posted = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(`/projects/${projectId}/assets`),
    );
    await page
      .locator(".tiptap")
      .first()
      .evaluate(
        (editor, { name, bytes }) => {
          const data = new DataTransfer();
          data.items.add(
            new File([Uint8Array.from(bytes)], name, { type: "image/png" }),
          );
          editor.dispatchEvent(
            new ClipboardEvent("paste", {
              clipboardData: data,
              bubbles: true,
              cancelable: true,
            }),
          );
        },
        { name, bytes: [...bytes] },
      );
    return posted;
  };
  const corruptPaste = await pasteImage(
    "direct-corrupt.png",
    PNG.subarray(0, 24),
  );
  if (corruptPaste.status() !== 422) {
    acceptanceFailures.push(
      `document paste bypasses strict validation (Core ${corruptPaste.status()})`,
    );
    console.log("REPRO:", acceptanceFailures.at(-1));
  } else {
    assert.equal((await corruptPaste.json()).errors[0].code, "content_corrupt");
    await page.getByTestId("upload-error").waitFor();
    assert.equal(
      query("SELECT count(*) FROM assets WHERE name='direct-corrupt.png'"),
      "0",
    );
    markPass(
      "PASS: corrupt direct upload returns Core 422 without creating an Asset",
    );
  }

  // FAQ image picker excludes PDF as well.
  await page.goto(`${consoleOrigin}/#/project/airplm/faq?faqId=${faq.faqId}`);
  await page.locator(".tiptap").first().waitFor();
  await page.locator(".tiptap p").first().hover();
  await openInsertMenu(page);
  await page.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
  const faqPicker = page.getByRole("dialog", {
    name: "从项目素材库插入图片",
    exact: true,
  });
  await faqPicker.waitFor();
  const faqCards = faqPicker.locator("[data-asset-picker-item]");
  await faqCards.first().waitFor();
  const faqNames = await faqCards.evaluateAll((nodes) =>
    nodes.map((node) => node.textContent ?? ""),
  );
  assert(
    faqNames.every((text) => !text.includes(".pdf")),
    "FAQ image picker excludes PDF",
  );
  await faqCards.first().click();
  const faqImageId = await faqCards
    .first()
    .getAttribute("data-asset-picker-item");
  await faqPicker.getByLabel("已配 Alt").fill("FAQ 验收替代文本");
  await faqPicker.getByRole("button", { name: /插入图片/ }).click();
  const faqPaste = await pasteImage("faq-direct-valid.png", PNG);
  assert.equal(faqPaste.status(), 201);
  assert.equal(faqPaste.request().postDataJSON().validation, "adminMedia");
  const directFaqId = (await faqPaste.json()).assetId;
  await until(async () => {
    const response = await fetch(
      `${coreBase}/faqs/${faq.faqId}/draft?locale=zh-CN`,
      { headers: bearer },
    );
    const draft = await response.text();
    return (
      draft.includes(faqImageId) &&
      draft.includes(directFaqId) &&
      draft.includes("FAQ 验收替代文本")
    );
  }, "FAQ WorkingCopy persists picked and directly uploaded images");
  markPass(
    "PASS: FAQ persists the picked image with AltText and the strict directly uploaded image",
  );

  // ---- 18. Explicit full-screen viewer: preview-only, zoom/pan/reset, focus ----
  await page.goto(`${consoleOrigin}/#/project/airplm/assets`);
  await page.locator("[data-asset-card]").first().waitFor();
  await page.getByLabel("排序方式").click();
  await page.getByRole("option", { name: "文件名 A-Z" }).click();
  await page.waitForTimeout(1000);
  // Pick a still-v1 Asset (an earlier section replaced another card to v2).
  const viewerPage = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?sort=name&direction=asc&limit=24`,
    { headers: bearer },
  ).then((response) => response.json());
  const viewerItem = viewerPage.items.find(
    (item) => item.currentVersion.version === 1,
  );
  assert(viewerItem, "a v1 Asset is available for the viewer walkthrough");
  const viewerAssetId = viewerItem.assetId;
  const viewerVersion = viewerItem.currentVersion.version;
  await page.locator(`[data-asset-card="${viewerAssetId}"]`).click();
  await page.waitForTimeout(900);
  const viewerStart = requests.length;
  await page.getByRole("button", { name: "查看大图" }).click();
  const viewer = page.locator("[data-asset-viewer]");
  await viewer.waitFor();
  await page.waitForTimeout(600);
  assert.equal(
    await viewer.getAttribute("data-asset-viewer-version"),
    String(viewerVersion),
    "viewer captures the selected exact version",
  );
  assert.equal(
    await viewer.getAttribute("data-asset-viewer-mode"),
    "preview",
    "viewer opens in derived-preview mode",
  );
  // The inspector may already hold the exact-version large preview in the
  // shared store; the viewer reuses it or reads at most one more.
  assert(
    since(viewerStart, largePattern).length <= 1,
    "the viewer reads at most one large preview",
  );
  assert.equal(
    await page
      .locator('[data-asset-viewer] [data-asset-preview-state="image"]')
      .count(),
    1,
    "the viewer renders the derived large preview",
  );
  assert.equal(
    since(viewerStart, contentPattern).length,
    0,
    "opening the viewer never reads original bytes",
  );

  await viewer.getByRole("button", { name: "放大" }).click();
  await viewer.getByRole("button", { name: "放大" }).click();
  await page.waitForTimeout(150);
  const zoomedScale = Number(
    await viewer.getAttribute("data-asset-viewer-scale"),
  );
  assert(zoomedScale > 1, `zoom in changes scale (${zoomedScale})`);
  const stage = page.locator("[data-asset-viewer-stage]");
  const stageBox = await stage.boundingBox();
  assert(stageBox);
  await page.mouse.move(
    stageBox.x + stageBox.width / 2,
    stageBox.y + stageBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    stageBox.x + stageBox.width / 2 + 90,
    stageBox.y + stageBox.height / 2 + 45,
    { steps: 6 },
  );
  await page.mouse.up();
  const draggedTransform = await stage
    .locator(":scope > div")
    .first()
    .evaluate((node) => /** @type {HTMLElement} */ (node).style.transform);
  assert(
    /translate\((?!0px, 0px)/.test(draggedTransform),
    `pointer drag pans the image (${draggedTransform})`,
  );
  await page.keyboard.press("0");
  await page.waitForTimeout(100);
  assert.equal(
    await viewer.getAttribute("data-asset-viewer-scale"),
    "1.00",
    "0 resets to fit",
  );
  await page.keyboard.press("+");
  await page.waitForTimeout(100);
  assert(
    Number(await viewer.getAttribute("data-asset-viewer-scale")) > 1,
    "+ zooms in",
  );
  await page.keyboard.press("-");
  await page.keyboard.press("0");
  await page.waitForTimeout(100);
  await page.screenshot({
    path: path.join(screenshotDir, "p2-t040-fullscreen-viewer.png"),
  });
  await page.keyboard.press("Escape");
  await viewer.waitFor({ state: "detached" });
  assert.equal(
    await page.evaluate(
      () => document.activeElement?.getAttribute("aria-label") ?? "",
    ),
    "查看大图",
    "Esc closes the viewer and restores focus to the trigger",
  );
  markPass(
    "PASS: full-screen viewer fits/zooms/pans/resets with mouse and keyboard; Esc restores focus; preview reads no original",
  );

  // Explicit original/download, then a concurrent replacement while open.
  const originalStart = requests.length;
  await page.getByRole("button", { name: "查看大图" }).click();
  await viewer.waitFor();
  await viewer.getByRole("button", { name: "查看原图" }).click();
  await page.waitForTimeout(900);
  assert.equal(
    since(originalStart, contentPattern).length,
    1,
    "only the explicit view-original action reads the exact original once",
  );
  assert(
    since(originalStart, contentPattern)[0].includes(
      `/assets/${viewerAssetId}/versions/${viewerVersion}/content`,
    ),
    "original read is bound to the captured version",
  );
  assert.equal(await viewer.getAttribute("data-asset-viewer-mode"), "original");
  const viewerDownloadStart = requests.length;
  const [viewerDownload] = await Promise.all([
    page.waitForEvent("download"),
    viewer.getByRole("button", { name: "下载", exact: true }).click(),
  ]);
  assert(viewerDownload.suggestedFilename().includes("asset-"));
  assert.equal(
    since(viewerDownloadStart, contentPattern).length,
    1,
    "explicit download reads the exact original once",
  );

  // Another session replaces the Asset while this viewer stays open.
  const concurrent = await fetch(
    `${coreBase}/assets/${viewerAssetId}/versions`,
    {
      method: "POST",
      headers: { ...bearer, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        mediaType: "image/svg+xml",
        content: SVG.toString("base64"),
        validation: "adminMedia",
      }),
    },
  );
  assert.equal(concurrent.status, 201, await concurrent.text());
  await page.waitForTimeout(400);
  assert.equal(
    await viewer.getAttribute("data-asset-viewer-version"),
    String(viewerVersion),
    "a concurrent replacement does not retarget the open viewer",
  );
  const afterReplaceStart = requests.length;
  const [downloadAfterReplace] = await Promise.all([
    page.waitForEvent("download"),
    viewer.getByRole("button", { name: "下载", exact: true }).click(),
  ]);
  assert.deepEqual(fs.readFileSync(await downloadAfterReplace.path()), PNG);
  assert(
    since(afterReplaceStart, contentPattern)[0].includes(
      `/assets/${viewerAssetId}/versions/${viewerVersion}/content`,
    ),
    "download still uses the version captured at open time",
  );
  await viewer.getByRole("button", { name: "关闭大图" }).click();
  await viewer.waitFor({ state: "detached" });
  markPass(
    "PASS: explicit original/download read exact bytes; concurrent replacement keeps the open viewer on v1",
  );

  // ---- 19. Version history selection drives preview, metadata and download ----
  await page.reload();
  await page.locator(`[data-asset-card="${viewerAssetId}"]`).waitFor();
  await page.locator(`[data-asset-card="${viewerAssetId}"]`).click();
  await page.waitForTimeout(800);
  const historyStart = requests.length;
  await page.getByRole("button", { name: /版本历史/ }).click();
  const viewerHistory = page.getByRole("dialog", {
    name: /^不可变版本历史 · \S+$/,
  });
  await viewerHistory.waitFor();
  const exactHistoryPath = `**/api/v1/assets/${viewerAssetId}/versions/${viewerVersion}`;
  const historyGate = Promise.withResolvers();
  await page.route(
    exactHistoryPath,
    async (route) => {
      const response = await route.fetch();
      await historyGate.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await viewerHistory
    .getByRole("button", { name: `查看版本 ${viewerVersion}` })
    .click();
  const historicalInspector = page.getByRole("complementary", {
    name: "素材详情面板",
  });
  try {
    const historicalMetadata = await historicalInspector.innerText();
    assert.match(historicalMetadata, /image\/png/);
    assert.doesNotMatch(historicalMetadata, /image\/svg\+xml/);
  } finally {
    historyGate.resolve();
  }
  await historicalInspector
    .locator('[data-asset-preview-state="image"]')
    .waitFor();
  assert(
    since(historyStart, new RegExp(`/assets/[^/]+/versions/${viewerVersion}$`))
      .length >= 1,
    "selecting a history version reads that exact version metadata",
  );
  assert(
    new RegExp(`查看: v${viewerVersion}`).test(
      await page
        .getByRole("complementary", { name: "素材详情面板" })
        .innerText(),
    ),
    "inspector marks the explicitly selected historical version",
  );
  const historicalDownloadStart = requests.length;
  const [historicalDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: /下载 v1 精确版本源文件/ }).click(),
  ]);
  assert(historicalDownload.suggestedFilename().includes("asset-"));
  assert.deepEqual(fs.readFileSync(await historicalDownload.path()), PNG);
  assert(
    since(historicalDownloadStart, contentPattern)[0].includes(
      `/assets/${viewerAssetId}/versions/${viewerVersion}/content`,
    ),
    "download follows the explicitly selected version",
  );
  await page.getByRole("button", { name: /回到当前版本/ }).click();
  await page.waitForTimeout(400);
  assert(
    !new RegExp(`查看: v${viewerVersion}`).test(
      await page
        .getByRole("complementary", { name: "素材详情面板" })
        .innerText(),
    ),
    "returning follows the current version again",
  );
  markPass(
    "PASS: version history selection switches preview/metadata/download to the exact version",
  );

  // ---- 20. Batch upload: strict types, failure reasons, duplicate and retry ----
  await page
    .getByRole("button", { name: /上传素材/ })
    .first()
    .click();
  const strictUpload = page.getByRole("dialog", { name: "上传新素材" });
  await strictUpload.waitFor();
  const JPEG_1X1 = Buffer.from(
    "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
    "base64",
  );

  // Ambiguous response first: the server commits, the browser sees a failure,
  // and the retry must replay the same idempotency key instead of duplicating.
  let droppedOnce = false;
  const uploadRoute = async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (
      request.method() === "POST" &&
      /^\/api\/v1\/projects\/[^/]+\/assets$/.test(pathname)
    ) {
      const body = JSON.parse(request.postData() ?? "{}");
      if (body.name === "retry-ambiguous.png" && !droppedOnce) {
        droppedOnce = true;
        await route.fetch();
        await route.abort("failed");
        return;
      }
    }
    await route.continue();
  };
  await page.route("**/api/v1/**", uploadRoute);
  await strictUpload.getByLabel("选择上传文件").setInputFiles({
    name: "retry-ambiguous.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await strictUpload.getByPlaceholder("留空时使用文件名").fill("原始替代文字");
  await strictUpload
    .getByRole("button", { name: /开始上传|重试失败项/ })
    .click();
  await strictUpload
    .locator('[data-upload-queue-item="retry-ambiguous.png"]')
    .and(page.locator('[data-upload-status="failed"]'))
    .waitFor({ timeout: 15000 });
  droppedOnce = false;
  await page.unroute("**/api/v1/**", uploadRoute);
  await strictUpload.getByPlaceholder("留空时使用文件名").fill("重试时已修改");
  await strictUpload.getByRole("button", { name: "只重试此项" }).click();
  await strictUpload
    .locator('[data-upload-queue-item="retry-ambiguous.png"]')
    .and(page.locator('[data-upload-status="completed"]'))
    .waitFor({ timeout: 4000 })
    .catch(async () => {
      const message = await strictUpload
        .locator('[data-upload-queue-item="retry-ambiguous.png"]')
        .innerText();
      acceptanceFailures.push(
        "upload retry changed the original payload: " + message,
      );
      console.log("REPRO:", acceptanceFailures.at(-1));
    });
  const retryRows = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?q=retry-ambiguous&limit=10`,
    { headers: bearer },
  ).then((response) => response.json());
  assert.equal(
    retryRows.items.filter((item) => item.name === "retry-ambiguous.png")
      .length,
    1,
    "retry after an ambiguous response reuses the same identity",
  );
  assert.equal(retryRows.items[0].defaultAltText, "原始替代文字");
  if (!acceptanceFailures.length)
    markPass(
      "PASS: ambiguous upload retries the same idempotency key and original AltText even after the form changes",
    );
  if (acceptanceFailures.length)
    await strictUpload.getByRole("button", { name: "移除" }).click();

  const crossCategoryTarget = viewerPage.items.find(
    (item) => item.assetId !== viewerAssetId,
  );
  assert(crossCategoryTarget);
  await strictUpload.getByLabel("选择上传文件").setInputFiles({
    name: crossCategoryTarget.name,
    mimeType: "application/pdf",
    buffer: PDF,
  });
  const crossCategory = strictUpload
    .locator("[data-upload-queue-item]")
    .filter({
      hasText: crossCategoryTarget.name,
    })
    .filter({ hasText: /PDF ·/ });
  await crossCategory.getByText(/同一位置已有同名素材/).waitFor();
  if (
    await crossCategory
      .getByRole("button", { name: /替换已有素材/ })
      .isEnabled()
      .catch(() => false)
  ) {
    acceptanceFailures.push(
      "same-name PDF offers to replace an existing image",
    );
    console.log("REPRO:", acceptanceFailures.at(-1));
  } else {
    markPass(
      "PASS: a same-name PDF can be kept independently and cannot replace the image",
    );
  }
  await strictUpload
    .getByRole("button", { name: /开始上传|重试失败项/ })
    .click();
  await strictUpload.getByText(/本批完成/).waitFor();
  const sameNamePdf = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?q=${crossCategoryTarget.name}&mediaType=application%2Fpdf&limit=10`,
    { headers: bearer },
  ).then((response) => response.json());
  assert(
    sameNamePdf.items.some(
      (item) =>
        item.assetId !== crossCategoryTarget.assetId &&
        item.name === crossCategoryTarget.name,
    ),
  );

  // Strict batch: valid, MIME mismatch, oversize, corrupt, same-name.
  await strictUpload.getByLabel("选择上传文件").setInputFiles([
    { name: "batch-good.png", mimeType: "image/png", buffer: PNG },
    { name: "batch-svg.svg", mimeType: "image/svg+xml", buffer: SVG },
    { name: "batch-mismatch.png", mimeType: "image/png", buffer: JPEG_1X1 },
    {
      name: "batch-oversize.png",
      mimeType: "image/png",
      buffer: Buffer.alloc(8 * 1024 * 1024 + 1),
    },
    {
      name: "batch-corrupt.png",
      mimeType: "image/png",
      buffer: PNG.subarray(0, 24),
    },
    { name: viewerItem.name, mimeType: "image/png", buffer: PNG },
  ]);
  await strictUpload
    .getByText(/同一位置已有同名素材/)
    .waitFor({ timeout: 15000 });
  const duplicateRow = strictUpload
    .locator(`[data-upload-queue-item="${viewerItem.name}"]`)
    .filter({ hasText: /PNG ·/ });
  assert.match(
    await duplicateRow.innerText(),
    /替换已有素材（绑定 ID）/,
    "same-name upload offers an explicit replace binding",
  );
  await duplicateRow
    .filter({ has: page.getByRole("button", { name: /替换已有素材/ }) })
    .getByRole("button", { name: /替换已有素材/ })
    .click();
  assert.match(
    await duplicateRow.innerText(),
    /将替换既有素材 ID: a_/,
    "replacement binds an existing asset id",
  );
  await strictUpload
    .getByRole("button", { name: /开始上传|重试失败项/ })
    .click();
  await strictUpload.getByText(/本批完成/).waitFor({ timeout: 30000 });
  const statuses = await strictUpload
    .locator("[data-upload-queue-item]")
    .evaluateAll((nodes) =>
      Object.fromEntries(
        nodes.map((node) => [
          node.getAttribute("data-upload-queue-item"),
          node.getAttribute("data-upload-status"),
        ]),
      ),
    );
  assert.equal(statuses["batch-good.png"], "completed");
  assert.equal(statuses["batch-svg.svg"], "completed");
  assert.equal(statuses["batch-mismatch.png"], "failed");
  assert.equal(statuses["batch-oversize.png"], "failed");
  assert.equal(statuses["batch-corrupt.png"], "failed");
  assert.equal(statuses[viewerItem.name], "completed");
  assert.match(
    await strictUpload
      .locator('[data-upload-queue-item="batch-mismatch.png"]')
      .innerText(),
    /媒体类型不符/,
  );
  assert.match(
    await strictUpload
      .locator('[data-upload-queue-item="batch-oversize.png"]')
      .innerText(),
    /8 MiB/,
  );
  assert.match(
    await strictUpload
      .locator('[data-upload-queue-item="batch-corrupt.png"]')
      .innerText(),
    /无法解码或已损坏/,
  );
  const duplicateRows = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?q=${viewerItem.name}&limit=10`,
    { headers: bearer },
  ).then((response) => response.json());
  const sameName = duplicateRows.items.filter(
    (item) =>
      item.name === viewerItem.name &&
      item.currentVersion.mediaType === "image/png",
  );
  assert.equal(
    sameName.length,
    1,
    "same-name replacement creates no second Asset",
  );
  assert(
    sameName[0].currentVersion.version >= 3,
    "explicit replacement appends to the bound Asset",
  );
  await strictUpload.getByRole("button", { name: /关闭/ }).first().click();
  markPass(
    "PASS: strict batch reports per-file progress and failure reasons; same-name replace binds the existing ID",
  );

  // Existing other media types and the legacy generic contract still work.
  const legacyOther = await fetch(`${coreBase}/projects/${projectId}/assets`, {
    method: "POST",
    headers: { ...bearer, "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      name: "legacy-note.csv",
      mediaType: "text/csv",
      content: Buffer.from("id,value\n1,legacy\n").toString("base64"),
      defaultAltText: "旧客户端其他类型",
    }),
  });
  assert.equal(legacyOther.status, 201, await legacyOther.text());
  const legacyMismatch = await fetch(
    `${coreBase}/projects/${projectId}/assets`,
    {
      method: "POST",
      headers: { ...bearer, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        name: "legacy-mismatch.png",
        mediaType: "image/png",
        content: JPEG_1X1.toString("base64"),
      }),
    },
  );
  assert.equal(legacyMismatch.status, 201, await legacyMismatch.text());
  markPass(
    "PASS: legacy clients keep the generic upload contract; existing other media types remain readable",
  );

  // ---- 21. PDF is an attachment: information, download, never an image ----
  await page.goto(
    `${consoleOrigin}/#/project/airplm/documents?documentId=${document.documentId}`,
  );
  await page.locator(".tiptap").first().waitFor();
  worker.kill("SIGSTOP");
  try {
    const response = await fetch(`${coreBase}/projects/${projectId}/assets`, {
      method: "POST",
      headers: { ...bearer, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        name: "viewer-pending.png",
        mediaType: "image/png",
        content: PNG.toString("base64"),
        validation: "adminMedia",
      }),
    });
    assert.equal(response.status, 201);
    const { assetId } = await response.json();
    query(
      `UPDATE asset_preview_jobs SET available_at=clock_timestamp()-interval '1 day' WHERE asset_id='${assetId}'`,
    );
    await page.goto(`${consoleOrigin}/#/project/airplm/assets`);
    await page.getByLabel("搜索素材").fill("viewer-pending.png");
    await page
      .locator(`[data-asset-card="${assetId}"], [data-asset-row="${assetId}"]`)
      .click();
    const pendingStart = requests.length;
    await page.getByRole("button", { name: "查看大图" }).click();
    const viewer = page.locator("[data-asset-viewer]");
    await viewer.getByText(/预览生成中/).waitFor();
    worker.kill("SIGCONT");
    await until(async () => {
      const response = await fetch(`${coreBase}/assets/${assetId}/versions/1`, {
        headers: bearer,
      });
      return (await response.json()).image.previewState === "ready";
    }, "Worker produces the pending viewer derivative");
    try {
      await viewer
        .locator('[data-asset-preview-state="image"]')
        .waitFor({ timeout: 6000 });
      markPass(
        "PASS: open pending viewer renders the same v1 derivative as soon as the Worker finishes",
      );
    } catch {
      acceptanceFailures.push(
        "an open viewer stays pending after the real derivative is ready",
      );
      console.log("REPRO:", acceptanceFailures.at(-1));
    }
    assert.equal(await viewer.getAttribute("data-asset-viewer-version"), "1");
    assert.equal(since(pendingStart, contentPattern).length, 0);
    await viewer.getByRole("button", { name: "关闭大图" }).click();
    await viewer.waitFor({ state: "detached" });
    await page.getByRole("button", { name: /替换此素材/ }).click();
    const retryReplacement = page.getByRole("dialog", {
      name: /^替换素材 · 生成 v\d+ 版本$/,
    });
    const replaceRoute = `**/api/v1/assets/${assetId}/versions`;
    const keys = [];
    const dropReplaceResponse = async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      keys.push(route.request().headers()["idempotency-key"]);
      const response = await route.fetch();
      assert.equal(response.status(), 201);
      if (keys.length === 1) await route.abort("failed");
      else await route.fulfill({ response });
    };
    await page.route(replaceRoute, dropReplaceResponse);
    try {
      await retryReplacement.locator('input[type="file"]').setInputFiles({
        name: "replace-retry.png",
        mimeType: "image/png",
        buffer: PNG,
      });
      await retryReplacement.getByRole("button", { name: /生成 v/ }).click();
      await retryReplacement.getByRole("alert").waitFor();
      await retryReplacement.getByRole("button", { name: /生成 v/ }).click();
      await retryReplacement.waitFor({ state: "detached" });
      assert.equal(keys.length, 2);
      assert.equal(
        keys[1],
        keys[0],
        "an ambiguous replacement must retry with its original key",
      );
      assert.equal(
        query(
          `SELECT count(*) FROM asset_versions WHERE asset_id='${assetId}'`,
        ),
        "2",
      );
      markPass(
        "PASS: replacement after a dropped 201 replays the same key and appends exactly one version",
      );
    } finally {
      await page.unroute(replaceRoute, dropReplaceResponse);
    }
    await page.goto(
      `${consoleOrigin}/#/project/airplm/documents?documentId=${document.documentId}`,
    );
    await page.locator(".tiptap").first().waitFor();
  } finally {
    worker.kill("SIGCONT");
  }

  const draftPath = `/documents/${document.documentId}/draft?locale=zh-CN`;
  const getCoreDraft = async () => {
    const response = await fetch(coreBase + draftPath, { headers: bearer });
    assert.equal(response.status, 200);
    return response.text();
  };
  const serverDraft = await getCoreDraft();
  const draftRoute = `**/api/v1/documents/${document.documentId}/draft?*`;
  const blockDraftSave = (route) =>
    route.request().method() === "PUT"
      ? route.abort("failed")
      : route.continue();
  await page.route(draftRoute, blockDraftSave);
  const p2t040DraftText = `未提交正文-P2T040-${Date.now()}`;
  const editableBody = page.locator('.tiptap[contenteditable="true"]').first();
  await editableBody.evaluate((editor) => {
    editor.focus();
    const range = document.createRange();
    const paragraph = editor.querySelector(":scope > p");
    if (!paragraph) throw new Error("missing draft paragraph");
    range.selectNodeContents(paragraph);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.insertText(p2t040DraftText);
  assert(
    (await page.locator(".tiptap").first().innerText()).includes(
      p2t040DraftText,
    ),
    "typed body is present before any library refresh",
  );
  await page.locator(".tiptap p").first().hover();
  await openInsertMenu(page);
  await page.getByRole("menuitem", { name: "附件 (Asset)" }).click();
  const pdfPicker = page.getByRole("dialog", {
    name: "从项目素材库插入PDF 附件",
    exact: true,
  });
  await pdfPicker.waitFor();
  await pdfPicker.getByLabel("筛选可用素材").fill("manual-");
  const pdfCards = pdfPicker
    .locator("[data-asset-picker-item]")
    .filter({ hasText: "manual-" });
  await pdfCards.first().waitFor();
  await pdfCards.first().click();
  const pdfInfo = await pdfPicker
    .locator("div")
    .filter({ hasText: /精确版本 v1 · application\/pdf/ })
    .first()
    .innerText();
  assert.match(pdfInfo, /精确版本 v1 · application\/pdf ·/);
  const pdfDownloadStart = requests.length;
  const [pdfDownload] = await Promise.all([
    page.waitForEvent("download"),
    pdfPicker.getByRole("button", { name: "下载附件" }).click(),
  ]);
  assert(pdfDownload.suggestedFilename().endsWith(".pdf"));
  assert.deepEqual(fs.readFileSync(await pdfDownload.path()), PDF);
  assert.equal(
    since(pdfDownloadStart, contentPattern).length,
    1,
    "PDF download reads the exact original once",
  );
  await pdfPicker.getByRole("button", { name: /插入附件/ }).click();
  await page.waitForTimeout(1200);
  assert(
    (await page.locator(".tiptap").first().innerText()).includes(
      p2t040DraftText,
    ),
    "opening the picker and refreshing its list keeps the uncommitted body",
  );
  markPass(
    "PASS: PDF attachment shows exact-version information, downloads once and inserts; typed body survives the picker",
  );

  // AltText override in the picker survives a list refresh and search change.
  await page.locator(".tiptap p").first().hover();
  await openInsertMenu(page);
  await page.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
  const altPicker = page.getByRole("dialog", {
    name: "从项目素材库插入图片",
    exact: true,
  });
  await altPicker.waitFor();
  await altPicker.locator("[data-asset-picker-item]").first().waitFor();
  const altValue = `草稿替代文本-P2T040-${Date.now()}`;
  await altPicker.getByLabel("已配 Alt").fill(altValue);
  await altPicker.getByLabel("筛选可用素材").fill("asset-0");
  await page.waitForTimeout(800);
  assert.equal(
    await altPicker.getByLabel("已配 Alt").inputValue(),
    altValue,
    "unsubmitted AltText override survives a server-side list refresh",
  );
  const smallViewport = { width: 390, height: 844 };
  await page.setViewportSize(smallViewport);
  await altPicker.locator("[data-asset-picker-item]").first().click();
  const pickerTrigger = altPicker.getByRole("button", { name: "查看大图" });
  const nestedViewerStart = requests.length;
  await pickerTrigger.focus();
  await page.keyboard.press("Enter");
  await viewer.waitFor();
  assert(
    await viewer.evaluate((dialog) => dialog.contains(document.activeElement)),
  );
  await page.keyboard.press("+");
  assert(Number(await viewer.getAttribute("data-asset-viewer-scale")) > 1);
  await page.keyboard.press("0");
  assert.equal(await viewer.getAttribute("data-asset-viewer-scale"), "1.00");
  await viewer.screenshot({
    path: path.join(screenshotDir, "p2-t040-picker-viewer-390.png"),
  });
  await page.keyboard.press("Escape");
  await viewer.waitFor({ state: "detached" });
  assert(
    await pickerTrigger.evaluate(
      (trigger) => trigger === document.activeElement,
    ),
  );
  assert.equal(await altPicker.getByLabel("已配 Alt").inputValue(), altValue);
  assert.equal(since(nestedViewerStart, contentPattern).length, 0);
  await page.setViewportSize({ width: 1440, height: 1000 });
  markPass(
    "PASS: nested picker viewer traps keyboard at 390px and restores focus and unsaved AltText without reading originals",
  );
  await altPicker.getByRole("button", { name: "取消" }).click();
  markPass(
    "PASS: unsubmitted AltText override survives search/list refresh; editor body remains",
  );

  await page.reload();
  await page.getByRole("button", { name: "恢复并比较" }).click();
  const restoredDraft = page.getByRole("dialog", {
    name: "当前草稿已更新，本地输入已保留",
  });
  await restoredDraft.waitFor();
  await restoredDraft
    .getByRole("button", { name: "返回编辑器（保留本地内容）" })
    .click();
  await until(
    async () =>
      (await page.locator(".tiptap").first().innerText()).includes(
        p2t040DraftText,
      ),
    "restored body reappears in the editor",
  );
  assert.equal(await getCoreDraft(), serverDraft);
  await page.unroute(draftRoute, blockDraftSave);
  markPass(
    "PASS: after failed autosave and reload, local draft recovery retains the edited body and leaves Core WorkingCopy unchanged",
  );

  // ---- 22. ~2,400 Assets: cross-folder lookup and visible thumbnails ----
  const folderResponse = await fetch(
    `${coreBase}/projects/${projectId}/asset-folders`,
    {
      method: "POST",
      headers: { ...bearer, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({ name: "P2T040 目录" }),
    },
  );
  const folderText = await folderResponse.text();
  assert.equal(folderResponse.status, 201, folderText);
  const folder = JSON.parse(folderText);
  const movePage = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?sort=name&direction=asc&limit=24`,
    { headers: bearer },
  ).then((response) => response.json());
  const moveResponse = await fetch(
    `${coreBase}/projects/${projectId}/assets/move`,
    {
      method: "POST",
      headers: { ...bearer, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        folderId: folder.assetFolderId,
        items: movePage.items.map((item) => ({
          assetId: item.assetId,
          metadataVersion: item.metadataVersion,
        })),
      }),
    },
  );
  const moveText = await moveResponse.text();
  assert.equal(moveResponse.status, 200, moveText);
  const folderPage = await fetch(
    `${coreBase}/projects/${projectId}/assets/query?folderId=${folder.assetFolderId}&limit=24`,
    { headers: bearer },
  ).then((response) => response.json());
  assert.equal(folderPage.items.length, 24);
  const knownDimensions = folderPage.items.filter(
    (item) =>
      item.currentVersion.image.inspection.width === 64 &&
      item.currentVersion.image.inspection.height === 36,
  );
  assert(
    knownDimensions.length >= 20,
    `source dimensions come from server inspection for a folder page (${knownDimensions.length}/24; pending replacements may not be inspected yet)`,
  );
  // Start a new document so requests from the recovered editor cannot be
  // counted in the folder view's network assertions.
  await page.goto("about:blank");
  await page.goto(`${consoleOrigin}/#/project/airplm/assets`);
  await page.locator("[data-asset-folder]").first().waitFor();
  const folderViewStart = requests.length;
  await page.locator(`[data-asset-folder="${folder.assetFolderId}"]`).click();
  await page.locator("[data-asset-card]").first().waitFor();
  await page.waitForTimeout(1000);
  assert.equal(
    since(folderViewStart, contentPattern).length,
    0,
    `folder page never reads originals: ${since(folderViewStart, contentPattern).join(", ")}`,
  );
  assert(
    since(folderViewStart, thumbnailPattern).length <= 24,
    "folder page loads only visible thumbnails",
  );
  markPass(
    "PASS: 2,400-Asset library keeps one-page folder paging, server dimensions and visible-only thumbnails",
  );

  // Retire an unused version through the normal console and check both readers.
  const cleanupTarget = await create(`/projects/${projectId}/assets`, {
    name: "joint-retire.png",
    mediaType: "image/png",
    content: PNG.toString("base64"),
    validation: "adminMedia",
  });
  query(`ALTER TABLE asset_versions DISABLE TRIGGER asset_versions_immutable;
    UPDATE asset_versions SET created_at=clock_timestamp()-interval '1 day' WHERE asset_id='${cleanupTarget.assetId}';
    ALTER TABLE asset_versions ENABLE TRIGGER asset_versions_immutable;
    UPDATE asset_preview_jobs SET available_at=clock_timestamp()-interval '1 day' WHERE asset_id='${cleanupTarget.assetId}';`);
  await until(async () => {
    const response = await fetch(
      `${coreBase}/assets/${cleanupTarget.assetId}/versions/1`,
      { headers: bearer },
    );
    return (await response.json()).image.inspection.canInsertImage;
  }, "retirement target ready to select");
  const pickerPage = await context.newPage();
  try {
    await pickerPage.goto(
      `${consoleOrigin}/#/project/airplm/faq?faqId=${faq.faqId}`,
    );
    await pickerPage.locator(".tiptap p").first().hover();
    await openInsertMenu(pickerPage);
    await pickerPage
      .getByRole("menuitem", { name: "图片引用 (Asset)" })
      .click();
    const retiringPicker = pickerPage.getByRole("dialog", {
      name: "从项目素材库插入图片",
      exact: true,
    });
    await retiringPicker.getByLabel("筛选可用素材").fill("joint-retire.png");
    const retiringCard = retiringPicker.locator(
      `[data-asset-picker-item="${cleanupTarget.assetId}"]`,
    );
    await retiringCard.click();
    await retiringPicker
      .getByLabel("已配 Alt")
      .fill("清理期间未提交的替代文字");

    await page.locator('[data-asset-scope="all"]').click();
    await page.getByLabel("搜索素材").fill("joint-retire.png");
    const managementTarget = page.locator(
      `[data-asset-card="${cleanupTarget.assetId}"]`,
    );
    await managementTarget.click();
    await page.getByRole("button", { name: "清理未使用素材" }).click();
    const realCleanupDialog = page.getByRole("dialog", {
      name: "清理未使用素材",
    });
    await realCleanupDialog.getByRole("button", { name: "开始扫描" }).click();
    await realCleanupDialog.getByText("joint-retire.png").waitFor();
    await realCleanupDialog
      .getByRole("button", { name: "查看永久清理说明" })
      .click();
    await realCleanupDialog
      .getByRole("button", { name: "确认永久清理" })
      .click();
    await realCleanupDialog.getByText("清理已完成").waitFor({ timeout: 30000 });
    await realCleanupDialog
      .getByRole("button", { name: "关闭", exact: true })
      .first()
      .click();
    await managementTarget.waitFor({ state: "detached" });
    const retiredInspector = page.getByRole("complementary", {
      name: "素材详情面板",
    });
    await retiredInspector
      .getByText("joint-retire.png", { exact: true })
      .waitFor({ state: "detached", timeout: 5000 });

    await retiringPicker.getByRole("button", { name: /插入图片/ }).click();
    await retiringPicker
      .getByRole("alert")
      .filter({ hasText: /已不可用/ })
      .waitFor();
    assert.equal(
      await retiringPicker.getByLabel("已配 Alt").inputValue(),
      "清理期间未提交的替代文字",
    );
    const refreshedPicker = pickerPage.waitForResponse(
      (response) =>
        new URL(response.url()).searchParams.get("q") === "joint-retire" &&
        response.status() === 200,
    );
    await retiringPicker.getByLabel("筛选可用素材").fill("joint-retire");
    assert.deepEqual((await (await refreshedPicker).json()).items, []);
    await retiringCard.waitFor({ state: "detached" });
    markPass(
      "PASS: real console cleanup refreshes the library and picker; stale confirmation is rejected and AltText is retained",
    );
  } finally {
    await pickerPage.close();
  }

  assert.deepEqual(errors, [], `page errors: ${errors.join("\n")}`);
  markPass("PASS: zero uncaught page errors across the journey");
  console.log(`P2-T040: ${passLines.length} passing groups`);
  assert.deepEqual(acceptanceFailures, [], "P2-T040 acceptance probes");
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
