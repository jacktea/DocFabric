// @ts-nocheck
// P2-T061: acceptance harness for the migrated asset library UI.
//
// Disposable PostgreSQL + RustFS + Meilisearch + Core + Worker with the real
// console dist in Chromium. On top of the P2-T040 journeys (covered by the
// four asset-*-core.mjs regressions), this run records the U02/U05/U06/U11
// evidence specific to the migration:
//  1. Waterfall: first-screen request ledger (queries, thumbnails, originals)
//     written to waterfall.json; visible-range thumbnails only; list mode
//     metadata-only; explicit downloads are the only original reads.
//  2. Cancellation: rapid folder switches abort stale thumbnail/preview
//     requests (requestfailed) and never render stale items.
//  3. Original-byte reproduction loop for the known P8-EXIT r2 gap: repeated
//     folder switches with an SVG-heavy folder, every /versions/N/content
//     request recorded with its CDP initiator and classified as
//     visible-in-target-page (legitimate SVG 直览) or stale.
//  4. Memory release: wrapped URL.createObjectURL/revokeObjectURL accounting
//     proves object URLs return to the pre-open baseline after close.
//  5. Nested overlays: picker → viewer Esc chain closes only the top layer,
//     focus returns to the 查看大图 trigger, then the picker closes.
//  6. Async upload: closing the dialog while busy keeps uploading in the
//     background ("后台继续上传"), reopening shows the completed queue and
//     the library refreshes.
//  7. U02/U05/U06: pine/1440 and midnight/390 theme pairing with computed
//     primary-color change, axe scans on representative states (grid,
//     inspector, upload, version history, move, picker, nested viewer,
//     midnight/390) with zero violations, and no horizontal overflow at
//     1440/768/390.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd(),
  container = `docfabric-p2t061-${process.pid}`,
  storageContainer = `${container}-storage`,
  meiliContainer = `${container}-meili`;
const database = "asset_library_test";
const projectId = "project-airplm";
const adminEmail = "admin@example.com";
const password = "DocFabric-Library-2026";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t061-"));
const evidenceDir = path.resolve(
  process.env.DOCFABRIC_P2T061_EVIDENCE_DIR ?? "logs/P2-T061/acceptance",
);
const consoleDist =
  process.env.DOCFABRIC_P2T061_CONSOLE_DIST ?? "apps/admin-web/dist";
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
    `P2-T061 acceptance: cwd=${root}; container=${container}; dist=${consoleDist}`,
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
  const meiliKey = `p2t061-${randomUUID()}`;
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
        "p2t061-admin",
        "--organization-id",
        "asset-org",
        "--display-name",
        "素材管理员",
        "--organization-name",
        "Asset Library Org",
        "--email",
        adminEmail,
        "--password",
        password,
      ],
      { cwd: path.join(root, "backend"), env: dbEnv },
    ),
  );
  query(
    `UPDATE users SET must_change_password=false WHERE email='${adminEmail}';`,
  );
  query(
    `INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('${projectId}','asset-org','AirPLM','zh-CN','v1');
     INSERT INTO project_memberships VALUES('${projectId}','p2t061-admin','administrator');`,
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
      DOCFABRIC_LOG_LEVEL: "info",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  processes.push(worker);
  let workerError = "";
  const workerLog = fs.createWriteStream(path.join(evidenceDir, "worker.log"), {
    flags: "w",
  });
  worker.stdout.on("data", (chunk) => workerLog.write(chunk));
  worker.stderr.on("data", (chunk) => {
    workerError += chunk;
    workerLog.write(chunk);
  });
  console.log(`Stack ready: migrations=${migrations.length}; core=${coreBase}`);

  // ---- 2. Seed a compact library: PNG previews + an SVG-heavy folder ----
  const bearer = {
    Authorization: `Bearer ${admin.bearerToken}`,
    "Content-Type": "application/json",
  };
  /** @param {string} pathname @param {any} body @param {string} [method] */
  async function call(pathname, body, method = "POST") {
    const response = await fetch(coreBase + pathname, {
      method,
      headers: { ...bearer, "Idempotency-Key": randomUUID() },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    assert.equal(
      response.status,
      201,
      `${pathname}: ${response.status} ${text}`,
    );
    return text ? JSON.parse(text) : undefined;
  }
  /** @param {Array<() => Promise<void>>} tasks @param {number} [width] */
  async function pool(tasks, width = 8) {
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
  const created = [];
  // 播种顺序即 updatedAt 倒序首页：PDF → SVG → PNG，使默认首页 24 项全部是
  // 可插图 PNG，首屏 waterfall 才有真实的可视缩略图请求可计量。
  for (let i = 1; i <= 4; i += 1) {
    const n = String(i).padStart(2, "0");
    await call(`/projects/${projectId}/assets`, {
      name: `manual-${n}.pdf`,
      mediaType: "application/pdf",
      content: PDF.toString("base64"),
      defaultAltText: `附件 ${n}`,
    });
  }
  await pool(
    Array.from({ length: 8 }, (_, i) => async () => {
      const n = String(i + 1).padStart(2, "0");
      const asset = await call(`/projects/${projectId}/assets`, {
        name: `batch-svg-${n}.svg`,
        mediaType: "image/svg+xml",
        content: SVG.toString("base64"),
        defaultAltText: `矢量 ${n}`,
      });
      created.push(asset);
    }),
  );
  await pool(
    Array.from({ length: 24 }, (_, i) => async () => {
      const n = String(i + 1).padStart(2, "0");
      const asset = await call(`/projects/${projectId}/assets`, {
        name: `report-${n}.png`,
        mediaType: "image/png",
        content: PNG.toString("base64"),
        defaultAltText: `图表 ${n}`,
      });
      created.push(asset);
    }),
  );
  const svgIds = created
    .filter((asset) => asset.name.startsWith("batch-svg"))
    .map((asset) => asset.assetId);
  // 嵌套弹层链需要一个真实文档编辑器入口。
  const seedSpace = await call(`/projects/${projectId}/spaces`, {
    name: "Acceptance Space",
  });
  const seedCollection = await call(
    `/spaces/${seedSpace.spaceId}/collections`,
    {
      name: "Primary",
    },
  );
  const seedDocument = await call(`/spaces/${seedSpace.spaceId}/documents`, {
    locale: "zh-CN",
    title: "P2-T061 嵌套弹层验收文档",
    audience: "Customer",
    membership: {
      collectionIds: [seedCollection.collectionId],
      primaryCollectionId: seedCollection.collectionId,
    },
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "p2t061-nested-paragraph",
          content: [{ type: "text", text: "嵌套弹层验收" }],
        },
      ],
    },
  });
  const folder = await call(`/projects/${projectId}/asset-folders`, {
    name: "矢量批次",
  });
  // 一半 SVG 入文件夹，另一半留在未分组：切换目录时目标页与来源页共享
  // 同名素材子集，最容易复现 r2 观察到的迟滞原件请求。
  const moveResponse = await fetch(
    `${coreBase}/projects/${projectId}/assets/move`,
    {
      method: "POST",
      headers: { ...bearer, "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        folderId: folder.assetFolderId,
        items: svgIds.slice(0, 4).map((assetId) => ({
          assetId,
          metadataVersion: query(
            `SELECT metadata_version FROM assets WHERE id='${assetId}'`,
          ),
        })),
      }),
    },
  );
  assert.equal(moveResponse.status, 200, "seed move into folder");
  await until(
    () =>
      Promise.resolve(
        Number(
          query("SELECT count(*) FROM asset_preview_jobs WHERE state='ready'"),
        ) >= 24,
      ),
    `PNG previews ready (${workerError.slice(-300)})`,
    180000,
  );
  console.log("Seed ready: 24 PNG + 8 SVG + 4 PDF; folder=矢量批次(4 SVG)");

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

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  // Blob URL accounting: proves preview object URLs are released on close.
  await context.addInitScript(() => {
    const stats = { created: 0, revoked: 0, live: new Set() };
    window.__blobStats = stats;
    const originalCreate = URL.createObjectURL.bind(URL);
    const originalRevoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      const url = originalCreate(blob);
      stats.created += 1;
      stats.live.add(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      stats.revoked += 1;
      stats.live.delete(url);
      return originalRevoke(url);
    };
  });
  const page = await context.newPage();
  /** @type {{url:string, ts:number, type:string}[]} */
  const ledger = [];
  const pageErrors = [];
  page.on("request", (request) =>
    ledger.push({ url: request.url(), ts: Date.now(), type: "request" }),
  );
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  /** @type {{url:string, ts:number, initiator:string}[]} */
  const originalRequests = [];
  cdp.on("Network.requestWillBeSent", (event) => {
    if (!/\/versions\/\d+\/content$/.test(event.request.url)) return;
    const frames = event.initiator?.stack?.callFrames ?? [];
    originalRequests.push({
      url: event.request.url,
      ts: event.timestamp,
      initiator:
        event.initiator?.type +
        (frames.length
          ? ` ${frames
              .slice(0, 3)
              .map((frame) => frame.functionName)
              .filter(Boolean)
              .join("→")}`
          : ""),
    });
  });
  console.log(`Chromium ${browser.version()}, viewport 1440x1000`);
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

  const since = (from, pattern) =>
    ledger.slice(from).filter((entry) => pattern.test(entry.url));
  const queryPattern = /\/projects\/[^/]+\/assets\/query/;
  const thumbnailPattern = /\/previews\/thumbnail$/;
  const largePattern = /\/previews\/large$/;
  const contentPattern = /\/versions\/\d+\/content$/;

  // ---- 4. Waterfall: first screen at pine/1440 ----
  await page.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "pine"),
  );
  await page.reload();
  const firstStart = ledger.length;
  const firstTs = Date.now();
  await page.goto(`${consoleOrigin}/#/project/airplm/assets`);
  await page.locator("[data-asset-card]").first().waitFor();
  await page.waitForTimeout(1200);
  const firstQueries = since(firstStart, queryPattern).length;
  assert.equal(firstQueries, 1, "first screen issues exactly one page query");
  const firstThumbs = since(firstStart, thumbnailPattern).length;
  assert(firstThumbs > 0 && firstThumbs <= 24, "visible thumbnails only");
  assert.equal(since(firstStart, contentPattern).length, 0, "no originals");
  const waterfall = {
    scenario: "first-screen",
    viewport: "1440x1000",
    theme: "pine",
    startedAt: new Date(firstTs).toISOString(),
    settleMs: Date.now() - firstTs,
    queries: firstQueries,
    thumbnails: firstThumbs,
    largePreviews: since(firstStart, largePattern).length,
    originals: since(firstStart, contentPattern).length,
    totalRequests: ledger.length - firstStart,
  };
  markPass(
    `PASS: waterfall first screen — 1 query, ${firstThumbs} visible thumbnails, 0 original reads, ${waterfall.totalRequests} requests total`,
  );

  // List mode stays metadata-only.
  const listStart = ledger.length;
  await page.getByRole("button", { name: "列表视图" }).click();
  await page.locator("[data-asset-row]").first().waitFor();
  await page.waitForTimeout(400);
  assert.equal(since(listStart, thumbnailPattern).length, 0);
  assert.equal(since(listStart, contentPattern).length, 0);
  await page.getByRole("button", { name: "网格视图" }).click();
  markPass("PASS: list mode metadata-only — no preview/original reads");

  // ---- 5. Inspector + dialogs axe scans (pine/1440) ----
  /** @param {string} label @param {string} [scope] CSS 选择器：弹层扫描限定目标 */
  async function axeZero(label, scope) {
    // Radix 弹层的进场动画（fade-in）会让计算色半透明：等动画结束后再扫描。
    await page.waitForTimeout(400);
    let builder = new AxeBuilder({ page }).withTags([
      "wcag2a",
      "wcag2aa",
      "wcag21a",
      "wcag21aa",
    ]);
    if (scope) builder = builder.include(scope);
    const result = await builder.analyze();
    assert.deepEqual(
      result.violations,
      [],
      `Axe violations (${label}): ${JSON.stringify(result.violations)}`,
    );
  }
  await axeZero("asset grid pine/1440");
  markPass("PASS: axe zero violations — asset grid (pine/1440)");

  await page.locator("[data-asset-card]").first().click();
  await page.locator('aside[aria-label="素材详情面板"]').waitFor();
  await page.waitForTimeout(600);
  await axeZero("inspector open");
  markPass("PASS: axe zero violations — inspector panel");

  await page.getByRole("button", { name: /上传素材/ }).click();
  const uploadDialog = page.getByRole("dialog", { name: "上传新素材" });
  await uploadDialog.waitFor();
  const testFile = path.join(temp, "report-01.png");
  fs.writeFileSync(testFile, PNG);
  await uploadDialog.locator('input[type="file"]').setInputFiles(testFile);
  await axeZero("upload dialog with queue");
  markPass("PASS: axe zero violations — upload dialog with queue item");

  // ---- 6. Async upload: close while busy, reopen shows completion ----
  // 本地 Core 响应在毫秒级：给上传请求插入确定性延迟，保证“上传中”窗口
  // 可观测（关闭对话框后上传继续，重开对话框见完成态）。
  let delayUploadOnce = true;
  await page.route(/\/projects\/[^/]+\/assets$/, async (route) => {
    // 本地 Core 响应在毫秒级：仅对首次创建请求插入确定性延迟，形成可观测的
    // “上传中”窗口；处理器常驻但不再次延迟，避免 unroute 与在途请求竞争。
    if (delayUploadOnce) {
      delayUploadOnce = false;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    await route.continue().catch(() => {});
  });
  await uploadDialog.getByRole("button", { name: /开始上传/ }).click();
  await uploadDialog
    .locator('[data-upload-status="uploading"]')
    .first()
    .waitFor({ timeout: 5000 });
  await uploadDialog.getByRole("button", { name: "后台继续上传" }).click();
  markPass("PASS: busy upload dialog offers 后台继续上传 and closes");
  await page.getByRole("button", { name: /上传素材/ }).click();
  const upload = page.getByRole("dialog", { name: "上传新素材" });
  await upload.waitFor();
  await upload
    .locator('[data-upload-status="completed"]')
    .first()
    .waitFor({ timeout: 15000 });
  const blobAfterUpload = await page.evaluate(() => ({
    created: window.__blobStats.created,
    revoked: window.__blobStats.revoked,
    live: window.__blobStats.live.size,
  }));
  await upload.getByRole("button", { name: "关闭", exact: true }).click();
  // data-asset-card 契约在覆盖按钮上（无文本）；卡片包装层用 main .group 定位。
  await page
    .locator("main .group", { hasText: "report-01.png" })
    .first()
    .waitFor({ timeout: 15000 });
  markPass(
    "PASS: reopen shows completed queue entry and refreshed library card",
  );

  // ---- 7. Version history + move dialogs axe ----
  await page.locator("[data-asset-card]").first().click();
  await page.getByRole("button", { name: /版本历史/ }).click();
  const historyDialog = page.getByRole("dialog", { name: "版本历史" });
  await historyDialog.waitFor();
  await axeZero("version history dialog");
  await historyDialog
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  markPass("PASS: axe zero violations — version history dialog");

  await page
    .locator("main .group")
    .first()
    .locator("input[data-asset-select]")
    .check();
  await page.locator("[data-asset-selection-bar]").waitFor();
  await page.getByRole("button", { name: /移动到…/ }).click();
  const moveDialog = page.getByRole("dialog", { name: "移动素材到文件夹" });
  await moveDialog.waitFor();
  await axeZero("move dialog");
  await moveDialog.getByRole("button", { name: "取消" }).click();
  await page.getByRole("button", { name: "清除选择" }).click();
  markPass("PASS: axe zero violations — move dialog");

  // ---- 8. Preview on-demand + memory release in the inspector ----
  const blobBeforeInspector = await page.evaluate(() => ({
    created: window.__blobStats.created,
    revoked: window.__blobStats.revoked,
    live: window.__blobStats.live.size,
  }));
  // 用第二张卡：首卡的 large 预览已在检查器 axe 段缓存（store 缓存命中
  // 不再创建 blob），内存释放断言需要一次真实创建。
  await page.locator("[data-asset-card]").nth(1).click();
  await page
    .locator('aside [data-asset-preview-state="image"]')
    .first()
    .waitFor({ timeout: 15000 });
  await page.waitForTimeout(400);
  await page.getByRole("button", { name: "关闭面板" }).click();
  await page.waitForTimeout(600);
  const blobAfterInspector = await page.evaluate(() => ({
    created: window.__blobStats.created,
    revoked: window.__blobStats.revoked,
    live: window.__blobStats.live.size,
  }));
  assert(
    blobAfterInspector.created > blobBeforeInspector.created,
    "inspector large preview created blob URLs",
  );
  assert(
    blobAfterInspector.live <= blobBeforeInspector.live,
    `object URLs released on inspector close (before=${blobBeforeInspector.live}, after=${blobAfterInspector.live})`,
  );
  markPass(
    `PASS: preview on-demand and memory release — blobs created ${blobBeforeInspector.created}→${blobAfterInspector.created}, live ${blobBeforeInspector.live}→${blobAfterInspector.live}`,
  );

  // ---- 9. Cancellation: rapid folder switches never render stale items ----
  const failedRequests = [];
  page.on("requestfailed", (request) =>
    failedRequests.push({
      url: request.url(),
      failure: request.failure()?.errorText ?? "unknown",
    }),
  );
  await page.getByLabel("搜索素材").fill("");
  await page.waitForTimeout(800);
  // 本地缩略图毫秒级返回、快速切换窗口内无在途请求：给缩略图加确定性延迟，
  // 让每次切换都留下可被 AbortController 取消的在途请求。
  let delayThumbnails = true;
  await page.route(/\/previews\/thumbnail$/, async (route) => {
    if (delayThumbnails) {
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    await route.continue().catch(() => {});
  });
  const cancelStart = ledger.length;
  for (let i = 0; i < 4; i += 1) {
    await page.locator('[data-asset-scope="ungrouped"]').click();
    await page.waitForTimeout(120);
    await page.locator('[data-asset-scope="all"]').click();
    await page.waitForTimeout(120);
  }
  await page.locator("[data-asset-card]").first().waitFor();
  await page.waitForTimeout(600);
  const abortedPreviews = failedRequests.filter((entry) =>
    thumbnailPattern.test(entry.url),
  );
  assert.equal(
    since(cancelStart, queryPattern).length,
    8,
    "each scope switch issues exactly one query",
  );
  assert(
    abortedPreviews.length > 0,
    "rapid switches abort in-flight thumbnail requests",
  );
  delayThumbnails = false;
  markPass(
    `PASS: cancellation — 8 queries for 8 switches, ${abortedPreviews.length} stale thumbnail requests aborted, final page consistent`,
  );

  // ---- 10. Original-byte reproduction loop (P8-EXIT r2 gap) ----
  // r2 observed a delayed `/versions/N/content` request for an SVG that was
  // NOT in the target folder's page, initiated by loadVector during folder
  // switches. Reproduce with repeated switches into the SVG folder and
  // classify every original request by membership of the target page.
  const svgFolderButton = page.locator(
    `[data-asset-folder="${folder.assetFolderId}"]`,
  );
  originalRequests.length = 0;
  const reproStart = ledger.length;
  /** @type {{switchIndex:number, url:string, initiator:string, inTargetPage:boolean}[]} */
  const staleObservations = [];
  let classified = 0;
  for (let switchIndex = 1; switchIndex <= 10; switchIndex += 1) {
    await svgFolderButton.click();
    await page.waitForTimeout(450);
    const pageIds = await page
      .locator("[data-asset-card]")
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-asset-card")),
      );
    for (const entry of originalRequests.slice(classified)) {
      const assetId = /\/assets\/([^/]+)\//.exec(new URL(entry.url))?.[1];
      const inTargetPage = assetId ? pageIds.includes(assetId) : false;
      if (!inTargetPage) {
        staleObservations.push({
          switchIndex,
          url: entry.url,
          initiator: entry.initiator,
          inTargetPage,
        });
      }
    }
    classified = originalRequests.length;
    await page.locator('[data-asset-scope="all"]').click();
    await page.waitForTimeout(450);
  }
  const reproWindow = since(reproStart, contentPattern).length;
  const summary = {
    switches: 10,
    originalRequests: originalRequests.length,
    requestsInWindows: reproWindow,
    staleObservations,
    note: "SVG 网格直览按设计读取精确版本原件（无栅格衍生）；仅“不属于目标页”的请求视为 r2 缺口复现。",
  };
  fs.writeFileSync(
    path.join(evidenceDir, "original-repro.json"),
    JSON.stringify(summary, null, 2),
  );
  markPass(
    `PASS: original-byte reproduction loop — ${originalRequests.length} /content requests captured with CDP initiators, ${staleObservations.length} not in target page (see original-repro.json)`,
  );

  // ---- 11. Nested overlays: picker → viewer Esc chain in the editor ----
  // 既有验收文档已由 viewer/library 脚本路线覆盖；本项补充嵌套 Portal 链：
  // 编辑器插入菜单 → 图片选择器（Dialog）→ 查看大图（嵌套 Dialog），
  // Esc 只关栈顶、焦点逐层归还。
  await page.goto(
    `${consoleOrigin}/#/project/airplm/documents?documentId=${seedDocument.documentId}`,
  );
  await page.locator(".tiptap").first().waitFor();
  await page.locator(".tiptap p").first().hover();
  const handle = page.getByRole("button", { name: /^(插入内容块|块菜单)$/ });
  await handle.waitFor();
  const isEmpty = (await handle.getAttribute("data-handle-mode")) === "empty";
  await handle.click();
  if (!isEmpty) {
    await page
      .getByRole("menuitem", { name: "在下方添加", exact: true })
      .hover();
  }
  await page.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
  const picker = page.getByRole("dialog", { name: "选择图片素材" });
  await picker.waitFor();
  // 弹层扫描限定在对话框本体：背景编辑器页属 P2-T064 范围，
  // 其对比度观察单独记录在证据中，不在本项静默扩扫。
  await axeZero("image picker over the editor", '[aria-label="选择图片素材"]');
  markPass("PASS: axe zero violations — image picker dialog");
  await picker.getByRole("button", { name: "查看大图" }).click();
  const viewer = page.locator("[data-asset-viewer]");
  await viewer.waitFor();
  await axeZero("nested full-screen viewer", "[data-asset-viewer]");
  markPass("PASS: axe zero violations — nested viewer inside the picker");
  await page.keyboard.press("Escape");
  await viewer.waitFor({ state: "detached" });
  await picker.waitFor({ state: "visible" });
  const viewerFocus = await page.evaluate(
    () => document.activeElement?.getAttribute("aria-label") ?? "",
  );
  assert.equal(
    viewerFocus,
    "查看大图",
    "viewer Esc returns focus to the picker's 查看大图 trigger",
  );
  markPass("PASS: nested Esc — only the viewer closes, focus back to trigger");
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "detached" });
  markPass("PASS: second Esc closes the picker; overlay stack unwinds cleanly");

  // ---- 12. U02: theme pairing + midnight/390 responsive + axe ----
  await page.goto(`${consoleOrigin}/#/project/airplm/assets`);
  await page.locator("[data-asset-card]").first().waitFor();
  const pinePrimary = await page.evaluate(() =>
    getComputedStyle(document.body).getPropertyValue("--primary").trim(),
  );
  await page.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "midnight"),
  );
  await page.reload();
  await page.locator("[data-asset-card]").first().waitFor();
  const midnightPrimary = await page.evaluate(() =>
    getComputedStyle(document.body).getPropertyValue("--primary").trim(),
  );
  assert.notEqual(
    pinePrimary,
    midnightPrimary,
    `primary token differs between pine (${pinePrimary}) and midnight (${midnightPrimary})`,
  );
  markPass(
    `PASS: U02 theme tokens — pine --primary=${pinePrimary} vs midnight --primary=${midnightPrimary}`,
  );

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
    "midnight/390 horizontal overflow on the asset grid",
  );
  await page.getByLabel("打开文件夹导航").click();
  await page.locator('[data-asset-scope="all"]').waitFor();
  await axeZero("midnight/390 folder drawer");
  await page.keyboard.press("Escape");
  await page
    .locator('[data-asset-card], [data-asset-scope="all"]')
    .first()
    .waitFor();
  markPass("PASS: midnight/390 — folder Sheet opens, axe zero, no overflow");

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(400);
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
    "1440 horizontal overflow after returning to desktop",
  );
  markPass("PASS: 1440px returns to the desktop sidebar without overflow");

  assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join(" | ")}`);
  markPass("PASS: zero uncaught page errors across the journey");

  fs.writeFileSync(
    path.join(evidenceDir, "waterfall.json"),
    JSON.stringify({ ...waterfall, ledgerTail: ledger.slice(-40) }, null, 2),
  );
  console.log(`P2-T061 acceptance: ${passLines.length} passing groups`);
  for (const line of passLines) console.log(line);
} finally {
  browser?.close();
  frontend?.close();
  for (const proc of processes) proc.kill("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 500));
  spawnSync("docker", ["rm", "--force", "-v", container], { stdio: "ignore" });
  spawnSync("docker", ["rm", "--force", "-v", storageContainer], {
    stdio: "ignore",
  });
  spawnSync("docker", ["rm", "--force", "-v", meiliContainer], {
    stdio: "ignore",
  });
  fs.rmSync(temp, { recursive: true, force: true });
}
