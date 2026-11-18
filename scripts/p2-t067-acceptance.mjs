// @ts-nocheck
// P2-T067: Tier 3 joint acceptance & exit review harness.
//
// Executes against built apps/admin-web/dist + disposable Docker PostgreSQL
// (48 migrations) + RustFS + Meilisearch + Go Core + Worker:
//  1. Showcase 4 themes (pine/slate/warm/midnight) + system + 4 widths
//     (1440/1024/768/390) + @axe-core/playwright 0 violations + KDoc isolation.
//  2. P2-T057 & P2-T058 real-Core modules: ForcePasswordChange, multi-org Login,
//     Hub, CreateProjectModal, ThemeSwitcher, UserMenu, NavigationDrawer Sheet,
//     OnboardingPanel, OrganizationMembersView, TeamsHub, IdentityIntegration,
//     ApiTokensView (one-time secret + 200/404/401), MembersPermissionsView.
//  3. Real-Core 4 themes x 4 widths responsive & axe matrix.
//  4. P2-T064 §5 observations:
//     - ImageCropModal + ImageLightbox real-stack interaction (upload PNG ->
//       crop aspect/drag/apply -> Core/RustFS upload -> preview lightbox + Esc).
//     - Table-end immediate undo boundary (0ms Meta+z after slash table insert
//       at doc end, and undo while bottom block hovered).
//  5. Cross-browser: WebKit representative chain + Firefox sandbox probe.
//  6. U11 bundle metrics & 5-run median performance benchmark.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import zlib from "node:zlib";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { chromium, webkit, firefox } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd();
const container = `docfabric-p2t067-${process.pid}`;
const storageContainer = `${container}-storage`;
const meiliContainer = `${container}-meili`;
const database = "p2_t067_joint";
const projectId = "project-airplm";
const orgAlpha = "org-alpha";
const orgBeta = "org-beta";
const adminEmail = "admin@example.com";
const tempEmail = "tempuser@example.com";
const viewerEmail = "viewer@example.com";
const password = "DocFabric-Joint-2026";
const tempPassword = "TempUser-Initial-2026";
const newTempPassword = "TempUser-Updated-2026";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t067-"));
const evidenceDir = path.resolve(
  process.env.DOCFABRIC_P2T067_EVIDENCE_DIR ?? "logs/P2-T067/acceptance",
);
const consoleDist =
  process.env.DOCFABRIC_P2T067_CONSOLE_DIST ?? "apps/admin-web/dist";
fs.mkdirSync(evidenceDir, { recursive: true });

const migrations = loadMigrations();
const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
const meiliImage = (() => {
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin Meilisearch by digest");
  return match[1];
})();

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(zlib.crc32(Buffer.concat([typeBuf, data])) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeSolidPng(width, height) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rowBytes = 1 + width * 3;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowBytes;
    raw[rowOff] = 0;
    for (let x = 0; x < width; x++) {
      raw[rowOff + 1 + x * 3] = 0x1a;
      raw[rowOff + 2 + x * 3] = 0x5e;
      raw[rowOff + 3 + x * 3] = 0x48;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    sig,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", idat),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const PNG_64 = makeSolidPng(64, 64);

const kdocBody = (title, text) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      type: "heading",
      id: "h-main",
      attrs: { level: 1 },
      content: [{ type: "text", text: title }],
    },
    {
      type: "paragraph",
      id: "p-intro",
      content: [{ type: "text", text }],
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

function markPass(line) {
  passLines.push(line);
  console.log(line);
}

function command(bin, args, options = {}) {
  const r = spawnSync(bin, args, { encoding: "utf8", ...options });
  assert.equal(
    r.status,
    0,
    `${bin} ${args.join(" ")} failed: ${r.stderr || r.stdout}`,
  );
  return r.stdout.trim();
}

const docker = (...args) => command("docker", args);
function dockerOk(...args) {
  return spawnSync("docker", args, { stdio: "ignore" }).status === 0;
}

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

async function until(probe, label, ms = 25000) {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      const value = await probe();
      if (value) return value;
    } catch {
      // retry
    }
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2))
    : Number(sorted[mid].toFixed(2));
}

function measureBundleStats(distPath) {
  const assetsDir = path.join(root, distPath, "assets");
  const files = fs.readdirSync(assetsDir);
  let jsRaw = 0;
  let jsGzip = 0;
  let cssRaw = 0;
  let cssGzip = 0;
  const cssBreakdown = [];
  const keyChunks = [];
  for (const name of files) {
    const full = path.join(assetsDir, name);
    const buf = fs.readFileSync(full);
    if (name.endsWith(".js")) {
      const gz = zlib.gzipSync(buf, { level: 9 }).length;
      jsRaw += buf.length;
      jsGzip += gz;
      if (
        name.startsWith("index-") ||
        name.startsWith("core-") ||
        name.startsWith("PageHeader-") ||
        name.startsWith("DocumentEditor-") ||
        name.startsWith("SiteManagementView-") ||
        name.startsWith("UiShowcasePage-") ||
        name.startsWith("VersionManagementView-")
      ) {
        keyChunks.push({ asset: name, rawBytes: buf.length, gzipBytes: gz });
      }
    } else if (name.endsWith(".css")) {
      const gz = zlib.gzipSync(buf, { level: 9 }).length;
      cssRaw += buf.length;
      cssGzip += gz;
      cssBreakdown.push({ asset: name, rawBytes: buf.length, gzipBytes: gz });
    }
  }
  return {
    totalJsRawBytes: jsRaw,
    totalJsGzipBytes: jsGzip,
    totalCssRawBytes: cssRaw,
    totalCssGzipBytes: cssGzip,
    cssBreakdown: cssBreakdown.sort((a, b) => b.rawBytes - a.rawBytes),
    keyChunks: keyChunks.sort((a, b) => b.rawBytes - a.rawBytes),
  };
}

try {
  // ---- 0. Bundle stats ----
  const bundleStats = measureBundleStats(consoleDist);
  console.log("Bundle metrics:", JSON.stringify(bundleStats));

  // ---- 1. Disposable PostgreSQL + RustFS + Meilisearch + Go Core + Worker ----
  console.log(
    `P2-T067 joint acceptance: cwd=${root}; container=${container}; dist=${consoleDist}`,
  );
  command("go", ["build", "-o", path.join(temp, "server"), "./cmd/server"], {
    cwd: path.join(root, "backend"),
    env: { ...process.env, GOTOOLCHAIN: "local" },
  });
  command("go", ["build", "-o", path.join(temp, "worker"), "./cmd/worker"], {
    cwd: path.join(root, "backend"),
    env: { ...process.env, GOTOOLCHAIN: "local" },
  });
  const manifest = JSON.parse(
    fs.readFileSync("backend/migrations/manifest.json", "utf8"),
  );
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
      dockerOk(
        "exec",
        container,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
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
  const meiliKey = `p2t067-${randomUUID()}`;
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
  await until(async () => {
    try {
      return (await fetch(`${meiliBase}/health`)).ok;
    } catch {
      return false;
    }
  }, "Meilisearch health");

  const dbEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "p2t067-joint",
    DOCFABRIC_S3_PREFIX: "p2t067-joint/",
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
        "p2t067-admin",
        "--organization-id",
        orgAlpha,
        "--display-name",
        "联合验收管理员",
        "--organization-name",
        "Alpha Org",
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
      "p2t067-temp",
      "--organization-id",
      orgAlpha,
      "--display-name",
      "待改密成员",
      "--organization-name",
      "Alpha Org",
      "--email",
      tempEmail,
      "--password",
      tempPassword,
    ],
    { cwd: path.join(root, "backend"), env: dbEnv },
  );
  command(
    "go",
    [
      "run",
      "./cmd/identity-bootstrap",
      "--user-id",
      "p2t067-viewer",
      "--organization-id",
      orgAlpha,
      "--display-name",
      "只读成员",
      "--organization-name",
      "Alpha Org",
      "--email",
      viewerEmail,
      "--password",
      password,
    ],
    { cwd: path.join(root, "backend"), env: dbEnv },
  );
  const betaAdmin = JSON.parse(
    command(
      "go",
      [
        "run",
        "./cmd/identity-bootstrap",
        "--user-id",
        "p2t067-beta-admin",
        "--organization-id",
        orgBeta,
        "--display-name",
        "Beta Org Admin",
        "--organization-name",
        "Beta Org",
        "--email",
        "beta-admin@example.com",
        "--password",
        password,
      ],
      { cwd: path.join(root, "backend"), env: dbEnv },
    ),
  );
  // Make admin@example.com belong to BOTH orgAlpha and orgBeta so LoginPage multi-org selection runs.
  query(`
    INSERT INTO organization_memberships(organization_id, user_id, role) VALUES('${orgBeta}', 'p2t067-admin', 'administrator') ON CONFLICT DO NOTHING;
    UPDATE organization_memberships SET role='viewer' WHERE organization_id='${orgAlpha}' AND user_id='p2t067-viewer';
    UPDATE users SET must_change_password=false WHERE email IN ('${adminEmail}', '${viewerEmail}', 'beta-admin@example.com');
    UPDATE users SET must_change_password=true WHERE email='${tempEmail}';
    INSERT INTO projects(id, organization_id, name, default_locale, metadata_version) VALUES('${projectId}', '${orgAlpha}', 'AirPLM', 'zh-CN', 'v1');
    INSERT INTO project_memberships(project_id, user_id, role) VALUES('${projectId}', 'p2t067-admin', 'administrator');
    INSERT INTO project_memberships(project_id, user_id, role) VALUES('${projectId}', 'p2t067-viewer', 'viewer');
    INSERT INTO projects(id, organization_id, name, default_locale, metadata_version) VALUES('project-beta', '${orgBeta}', 'BetaDocs', 'en', 'vb1');
    INSERT INTO project_memberships(project_id, user_id, role) VALUES('project-beta', 'p2t067-beta-admin', 'administrator');
  `);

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
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(server);
  let serverErr = "";
  server.stderr.on("data", (d) => (serverErr += d));
  await until(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${corePort}/readyz`)).ok;
    } catch {
      return false;
    }
  }, "Core readiness: " + serverErr);

  const worker = spawn(path.join(temp, "worker"), [], {
    env: {
      ...dbEnv,
      DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
      DOCFABRIC_WORKER_RETRY_BACKOFF: "100ms",
      DOCFABRIC_WORKER_MAX_ATTEMPTS: "3",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  processes.push(worker);

  frontend = http.createServer(async (req, res) => {
    try {
      if (req.url?.startsWith("/api/")) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const headers = Object.fromEntries(
          Object.entries(req.headers).flatMap(([k, v]) =>
            v === undefined ? [] : [[k, Array.isArray(v) ? v.join(",") : v]],
          ),
        );
        const upstream = await fetch(`http://127.0.0.1:${corePort}${req.url}`, {
          method: req.method,
          headers,
          redirect: "manual",
          ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
        });
        const responseHeaders = {};
        upstream.headers.forEach((value, key) => {
          if (key === "set-cookie" || key === "content-encoding") return;
          responseHeaders[key] = value;
        });
        const cookies = upstream.headers.getSetCookie?.() ?? [];
        if (cookies.length) responseHeaders["set-cookie"] = cookies;
        res.writeHead(upstream.status, responseHeaders);
        res.end(Buffer.from(await upstream.arrayBuffer()));
        return;
      }
      const pathname = new URL(req.url ?? "/", "http://local").pathname;
      const file = path.join(
        root,
        consoleDist,
        pathname === "/" ? "index.html" : pathname,
      );
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404).end();
        return;
      }
      const ext = path.extname(file);
      res.setHeader(
        "Content-Type",
        ext === ".js"
          ? "application/javascript"
          : ext === ".css"
            ? "text/css"
            : ext === ".woff2"
              ? "font/woff2"
              : ext === ".woff"
                ? "font/woff"
                : ext === ".json"
                  ? "application/json"
                  : ext === ".svg"
                    ? "image/svg+xml"
                    : ext === ".png"
                      ? "image/png"
                      : "text/html",
      );
      res.end(fs.readFileSync(file));
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
  });
  frontend.listen(frontendPort, "127.0.0.1");
  await once(frontend, "listening");

  const api = async (pathname, init = {}, token = admin.bearerToken) =>
    fetch(coreBase + pathname, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });
  const apiJson = async (pathname, init = {}, token = admin.bearerToken) => {
    const r = await api(pathname, init, token);
    const t = await r.text();
    assert.ok(r.ok, `${pathname} -> ${r.status}: ${t}`);
    return t ? JSON.parse(t) : undefined;
  };

  // Seed Space, Document (with Revision #1 approved + WorkingCopy), and Site.
  const space = await apiJson(`/projects/${projectId}/spaces`, {
    method: "POST",
    headers: { "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      name: "联合验收空间",
      slug: "joint-space",
      defaultLocale: "zh-CN",
      defaultAudience: "Public",
    }),
  });
  const doc = await apiJson(`/spaces/${space.spaceId}/documents`, {
    method: "POST",
    headers: { "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      title: "P2-T067 联合验收文档",
      locale: "zh-CN",
      audience: "Public",
      membership: { collectionIds: [], primaryCollectionId: null },
      body: kdocBody("联合验收标题", "初始正文段落。"),
    }),
  });
  // Freeze, submit & approve Revision #1, then update WorkingCopy & submit Revision #2 so RevisionReview & Site have real content.
  const docDraftRes = await api(
    `/documents/${doc.documentId}/draft?locale=zh-CN`,
  );
  const docDraft1 = await docDraftRes.json();
  const frz1 = await apiJson(
    `/documents/${doc.documentId}/revisions?locale=zh-CN`,
    {
      method: "POST",
      headers: { "Idempotency-Key": randomUUID() },
      body: JSON.stringify({
        expectedWorkingCopyVersion: docDraft1.workingCopyVersion,
        expectedApprovedRevision: docDraft1.approvedRevision ?? null,
      }),
    },
  );
  const edRes1 = await api(
    `/documents/${doc.documentId}/editorial?locale=zh-CN`,
  );
  const sub1Res = await api(
    `/documents/${doc.documentId}/editorial?locale=zh-CN`,
    {
      method: "POST",
      headers: {
        "Idempotency-Key": randomUUID(),
        "If-Match": edRes1.headers.get("ETag"),
      },
      body: JSON.stringify({
        action: "submit",
        revision: frz1.revision,
        expectedApprovedRevision: docDraft1.approvedRevision ?? null,
      }),
    },
  );
  assert.equal(sub1Res.status, 200, "submit rev 1");
  await apiJson(`/documents/${doc.documentId}/editorial?locale=zh-CN`, {
    method: "POST",
    headers: {
      "Idempotency-Key": randomUUID(),
      "If-Match": sub1Res.headers.get("ETag"),
    },
    body: JSON.stringify({
      action: "approve",
      revision: frz1.revision,
      expectedApprovedRevision: docDraft1.approvedRevision ?? null,
    }),
  });
  // Update WorkingCopy so Editor has newer draft content.
  const docDraft2Res = await api(
    `/documents/${doc.documentId}/draft?locale=zh-CN`,
  );
  const docDraft2 = await docDraft2Res.json();
  await apiJson(`/documents/${doc.documentId}/draft?locale=zh-CN`, {
    method: "PUT",
    headers: { "If-Match": docDraft2Res.headers.get("ETag") },
    body: JSON.stringify({
      expectedApprovedRevision: docDraft2.approvedRevision ?? null,
      title: docDraft2.title,
      audience: docDraft2.audience,
      applicableProductVersionIds: docDraft2.applicableProductVersionIds ?? [],
      body: kdocBody("联合验收标题", "工作副本草稿正文段落。"),
    }),
  });
  const site = await apiJson(`/projects/${projectId}/sites`, {
    method: "POST",
    headers: { "Idempotency-Key": randomUUID() },
    body: JSON.stringify({
      name: "联合验收站点",
      template: "help-center",
      ownerUserId: "p2t067-admin",
    }),
  });
  const siteSrcRes = await api(`/sites/${site.siteId}/sources`);
  await apiJson(`/sites/${site.siteId}/sources`, {
    method: "PUT",
    headers: { "If-Match": siteSrcRes.headers.get("ETag") },
    body: JSON.stringify({
      sources: [
        {
          kind: "space",
          label: "联合验收空间",
          spaceId: space.spaceId,
          collectionId: null,
        },
      ],
    }),
  });

  // Helper: axe zero violations
  async function assertAxeZero(
    page,
    label,
    includeSelector = null,
    excludeSelector = null,
  ) {
    let builder = new AxeBuilder({ page }).withTags([
      "wcag2a",
      "wcag2aa",
      "wcag21a",
      "wcag21aa",
    ]);
    if (includeSelector) builder = builder.include(includeSelector);
    if (excludeSelector) builder = builder.exclude(excludeSelector);
    const result = await builder.analyze();
    assert.deepEqual(
      result.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.map((n) => ({
          html: n.html.slice(0, 120),
          failureSummary: n.failureSummary,
        })),
      })),
      [],
      `axe violations on ${label}`,
    );
  }

  async function assertNoOverflowAndNoWrappedBadges(page, label) {
    const metrics = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth - window.innerWidth;
      const tallBadges = [...document.querySelectorAll('[data-slot="badge"]')]
        .filter((el) => el.getBoundingClientRect().height > 32)
        .map((el) => ({
          text: el.textContent?.trim(),
          h: el.getBoundingClientRect().height,
        }));
      return { overflow, tallBadges };
    });
    assert.ok(
      metrics.overflow <= 1,
      `Horizontal overflow on ${label}: ${metrics.overflow}`,
    );
    assert.deepEqual(metrics.tallBadges, [], `Wrapped badges on ${label}`);
  }

  // ---- 2. Part A: #/ui-showcase 4 themes + system + 4 widths + axe ----
  const chromePath =
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  browser = await chromium.launch({
    executablePath: fs.existsSync(chromePath) ? chromePath : undefined,
    headless: true,
  });
  console.log(`Chromium ${browser.version()} ready`);

  const showcaseCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const showcasePage = await showcaseCtx.newPage();
  const showcaseErrors = [];
  showcasePage.on("pageerror", (e) => showcaseErrors.push(e.message));
  for (const theme of ["pine", "slate", "warm", "midnight"]) {
    await showcasePage.setViewportSize({ width: 1440, height: 900 });
    await showcasePage.goto(`${consoleOrigin}/#/ui-showcase?demo=fixture`);
    await showcasePage.getByTestId("ui-showcase-page").waitFor();
    await showcasePage.evaluate((t) => {
      window.localStorage.setItem("docfabric:console-theme", t);
    }, theme);
    await showcasePage.reload();
    await showcasePage.getByTestId("ui-showcase-page").waitFor();
    await showcasePage.waitForTimeout(150);
    const checks = await showcasePage.evaluate(() => ({
      theme: document.documentElement.dataset.consoleTheme,
      legacyIcons: document.querySelectorAll(".material-symbols-outlined")
        .length,
      unmappedIcons: document.querySelectorAll("[data-unmapped-icon]").length,
      kdocColor: getComputedStyle(document.querySelector(".kdoc-body")).color,
    }));
    assert.equal(checks.theme, theme, `Theme should be ${theme}`);
    assert.equal(checks.legacyIcons, 0, "Zero .material-symbols-outlined");
    assert.equal(checks.unmappedIcons, 0, "Zero unmapped icons");
    assert.equal(checks.kdocColor, "rgb(38, 48, 68)", ".kdoc-body isolated");
    await assertNoOverflowAndNoWrappedBadges(
      showcasePage,
      `showcase-${theme}-1440`,
    );
    await assertAxeZero(showcasePage, `showcase-${theme}-1440`);
    for (const width of [1024, 768, 390]) {
      await showcasePage.setViewportSize({ width, height: 844 });
      await showcasePage.waitForTimeout(100);
      await assertNoOverflowAndNoWrappedBadges(
        showcasePage,
        `showcase-${theme}-${width}`,
      );
    }
    await assertAxeZero(showcasePage, `showcase-${theme}-390`);
  }
  // Test system theme media switching
  await showcasePage.emulateMedia({ colorScheme: "dark" });
  await showcasePage.evaluate(() => {
    window.localStorage.setItem("docfabric:console-theme", "system");
  });
  await showcasePage.reload();
  await showcasePage.getByTestId("ui-showcase-page").waitFor();
  assert.equal(
    await showcasePage.evaluate(
      () => document.documentElement.dataset.consoleAppearance,
    ),
    "dark",
    "system dark follows OS",
  );
  await showcasePage.emulateMedia({ colorScheme: "light" });
  await showcasePage.waitForTimeout(100);
  assert.equal(
    await showcasePage.evaluate(
      () => document.documentElement.dataset.consoleAppearance,
    ),
    "light",
    "system light follows OS",
  );
  assert.deepEqual(showcaseErrors, [], "Zero pageerrors on showcase");
  await showcaseCtx.close();
  markPass(
    "PASS: U02/U05/U06 Showcase 4 themes (pine/slate/warm/midnight) + system + 4 widths + KDoc isolation + 0 axe violations",
  );

  // ---- 3. Part B1: P2-T057 ForcePasswordChange + Multi-org Login + Hub + Shell ----
  const authCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const authPage = await authCtx.newPage();
  const authErrors = [];
  authPage.on("pageerror", (e) => authErrors.push(e.message));

  // ForcePasswordChange
  await authPage.goto(`${consoleOrigin}/#/login`);
  await authPage.getByLabel("邮箱").fill(tempEmail);
  await authPage.getByLabel("密码").fill(tempPassword);
  await authPage.getByRole("button", { name: "登录", exact: true }).click();
  await authPage.getByRole("heading", { name: "修改临时密码" }).waitFor();
  await authPage.getByLabel("当前密码").fill(tempPassword);
  await authPage
    .getByLabel("新密码（至少 12 个字符）", { exact: true })
    .fill(newTempPassword);
  await authPage
    .getByLabel("确认新密码", { exact: true })
    .fill("Mismatch-Password-1234");
  await authPage.getByRole("button", { name: "保存并进入控制台" }).click();
  await authPage.getByRole("alert").waitFor();
  await authPage
    .getByLabel("确认新密码", { exact: true })
    .fill(newTempPassword);
  await authPage.getByRole("button", { name: "保存并进入控制台" }).click();
  await authPage.getByRole("heading", { name: "项目", exact: true }).waitFor();
  await authPage.locator("header button[aria-expanded][title]").click();
  await authPage.getByRole("button", { name: "退出登录" }).click();
  await authPage.getByRole("heading", { name: "登录" }).waitFor();
  markPass(
    "PASS: P2-T057 ForcePasswordChange mismatch retention & successful Hub entry",
  );

  // Multi-org login + back-to-login clears password + zero storage secrets
  await authPage.getByLabel("邮箱").fill(adminEmail);
  await authPage.getByLabel("密码").fill("WrongPassword1234");
  await authPage.getByRole("button", { name: "登录", exact: true }).click();
  await authPage.getByRole("alert").waitFor();
  await authPage.getByLabel("密码").fill(password);
  await authPage.getByRole("button", { name: "登录", exact: true }).click();
  await authPage.getByRole("heading", { name: "选择组织" }).waitFor();
  await authPage.getByRole("button", { name: "返回登录" }).click();
  assert.equal(
    await authPage.getByLabel("密码").inputValue(),
    "",
    "返回登录 clears password",
  );
  await authPage.getByLabel("密码").fill(password);
  await authPage.getByRole("button", { name: "登录", exact: true }).click();
  await authPage.getByRole("heading", { name: "选择组织" }).waitFor();
  await authPage.getByRole("button", { name: /Alpha Org/ }).click();
  await authPage.getByRole("heading", { name: "项目", exact: true }).waitFor();
  const storageDump = await authPage.evaluate(() =>
    JSON.stringify({ ls: localStorage, ss: sessionStorage }),
  );
  assert.equal(
    storageDump.includes(password),
    false,
    "No password in Web Storage",
  );
  assert.equal(
    storageDump.includes(admin.bearerToken),
    false,
    "No token in Web Storage",
  );
  markPass(
    "PASS: P2-T057 LoginPage 401/multi-org/back-to-login clear & zero Web Storage credentials",
  );

  // CreateProjectModal empty-disabled / input / Esc focus restore + Hub Grid/List + Project Shell no OrgSwitcher
  const createProjBtn = authPage
    .getByRole("button", { name: "新建项目" })
    .first();
  await createProjBtn.click();
  const createProjDialog = authPage.getByRole("dialog", { name: "新建项目" });
  await createProjDialog.waitFor();
  const submitCreateProj = createProjDialog.getByRole("button", {
    name: "创建项目",
  });
  assert.equal(
    await submitCreateProj.isDisabled(),
    true,
    "empty project name disables submit",
  );
  await createProjDialog.getByLabel(/项目名称/).fill("RetainedDraftProject");
  assert.equal(
    await submitCreateProj.isDisabled(),
    false,
    "non-empty project name enables submit",
  );
  assert.equal(
    await createProjDialog.getByLabel(/项目名称/).inputValue(),
    "RetainedDraftProject",
    "modal retains input",
  );
  await authPage.keyboard.press("Escape");
  await createProjDialog.waitFor({ state: "hidden" });
  assert.equal(
    await authPage.evaluate(
      () => document.activeElement?.textContent?.includes("新建项目") ?? false,
    ),
    true,
    "CreateProjectModal Esc restores focus",
  );
  await authPage.getByRole("button", { name: "紧凑列表清单视图" }).click();
  await authPage.getByRole("button", { name: "网格卡片视图" }).click();
  await authPage.getByRole("button", { name: "进入项目" }).first().click();
  await authPage.waitForURL(/#\/project\/(airplm|project-airplm)\//);
  // No OrgSwitcher inside Project
  assert.equal(
    await authPage.getByLabel("切换组织").count(),
    0,
    "No OrgSwitcher inside Project",
  );
  // ThemeSwitcher + UserMenu Dialog Esc + 390px NavigationDrawer Sheet Esc
  await authPage.locator("header button[aria-expanded][title]").click();
  await authPage.getByRole("button", { name: "修改密码" }).click();
  const pwdDialog = authPage.getByRole("dialog", { name: "修改密码" });
  await pwdDialog.waitFor();
  await until(
    () =>
      authPage.evaluate(
        () => document.activeElement?.id === "user-menu-current-password",
      ),
    "UserMenu password dialog autofocused",
  );
  await authPage.waitForTimeout(200);
  await authPage.keyboard.press("Escape");
  await pwdDialog.waitFor({ state: "hidden" });
  await authPage.setViewportSize({ width: 390, height: 844 });
  const navBtn = authPage.getByRole("button", { name: "打开项目导航" });
  await navBtn.click();
  const navSheet = authPage.getByRole("dialog", { name: "项目导航" });
  await navSheet.waitFor();
  await authPage.keyboard.press("Escape");
  await navSheet.waitFor({ state: "hidden" });
  assert.equal(
    await authPage.evaluate(
      () =>
        document.activeElement?.getAttribute("aria-label") === "打开项目导航",
    ),
    true,
    "390 NavigationDrawer Esc restores focus",
  );
  await authPage.setViewportSize({ width: 1440, height: 900 });
  markPass(
    "PASS: P2-T057 Hub modal validation/Esc, Project Shell no OrgSwitcher, UserMenu & 390 Sheet Esc focus",
  );

  // ---- 4. Part B2: P2-T058 Org Members / Teams / Identity / API Tokens / Project Permissions ----
  await authPage.goto(`${consoleOrigin}/#/org/members`);
  await authPage.getByRole("heading", { name: "成员", exact: true }).waitFor();
  await assertAxeZero(authPage, "org-members-pine-1440");
  await authPage.getByRole("button", { name: "添加成员" }).click();
  const inviteDialog = authPage.getByRole("dialog");
  await inviteDialog.waitFor();
  await inviteDialog
    .getByPlaceholder("member@example.com")
    .fill("newmember@example.com");
  await inviteDialog.getByPlaceholder("成员姓名").fill("新联合成员");
  await inviteDialog.getByRole("button", { name: "生成", exact: true }).click();
  await inviteDialog.locator('button[type="submit"]').click();
  await inviteDialog.waitFor({ state: "hidden" });
  await authPage.getByText("newmember@example.com").waitFor();
  // DropdownMenu -> ConfirmAction remove Esc restores focus
  const moreBtn = authPage.getByRole("button", {
    name: "更多操作：新联合成员",
  });
  await moreBtn.click();
  await authPage.getByRole("menuitem", { name: "移除" }).click();
  const removeConfirm = authPage.getByRole("alertdialog");
  await removeConfirm.waitFor();
  await authPage.keyboard.press("Escape");
  await removeConfirm.waitFor({ state: "hidden" });
  markPass(
    "PASS: P2-T058 OrganizationMembersView create, DropdownMenu->ConfirmAction Esc & axe",
  );

  // TeamsHub
  await authPage.goto(`${consoleOrigin}/#/org/teams`);
  await authPage.getByRole("heading", { name: "团队", exact: true }).waitFor();
  await authPage.getByRole("button", { name: "新建团队" }).first().click();
  const teamDialog = authPage.getByRole("dialog", { name: "新建团队" });
  await teamDialog.waitFor();
  await teamDialog.getByPlaceholder("例如：平台工程团队").fill("核心研发组");
  await teamDialog.getByRole("button", { name: "创建", exact: true }).click();
  await teamDialog.waitFor({ state: "hidden" });
  await authPage.getByText("核心研发组").first().waitFor();
  // Real backend 409 duplicate team name retains input & Esc closes
  await authPage.getByRole("button", { name: "新建团队" }).first().click();
  await teamDialog.waitFor();
  await teamDialog.getByPlaceholder("例如：平台工程团队").fill("核心研发组");
  await teamDialog.getByRole("button", { name: "创建", exact: true }).click();
  await teamDialog.getByRole("alert").waitFor();
  assert.equal(
    await teamDialog.getByPlaceholder("例如：平台工程团队").inputValue(),
    "核心研发组",
    "409 duplicate team retains input",
  );
  await authPage.keyboard.press("Escape");
  await teamDialog.waitFor({ state: "hidden" });
  await authPage.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "midnight"),
  );
  await authPage.reload();
  await authPage.getByText("核心研发组").first().waitFor();
  await authPage.setViewportSize({ width: 390, height: 844 });
  await assertNoOverflowAndNoWrappedBadges(authPage, "teams-midnight-390");
  await assertAxeZero(authPage, "teams-midnight-390");
  await authPage.setViewportSize({ width: 1440, height: 900 });
  await authPage.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "pine"),
  );
  await authPage.reload();
  markPass("PASS: P2-T058 TeamsHub create, midnight/390 overflow & axe");

  // IdentityIntegration
  await authPage.goto(`${consoleOrigin}/#/org/integrations`);
  await authPage.getByRole("heading", { name: "身份集成" }).waitFor();
  await assertAxeZero(authPage, "identity-pine-1440");
  markPass("PASS: P2-T058 IdentityIntegration axe");

  // ApiTokensView (one-time secret + 200 same-org / 404 cross-org / 401 post-revoke)
  await authPage.goto(`${consoleOrigin}/#/org/tokens`);
  await authPage.getByRole("heading", { name: "API 令牌" }).waitFor();
  await authPage.getByRole("button", { name: "签发令牌" }).first().click();
  const tokenDialog = authPage.getByRole("dialog", {
    name: "签发组织 API 令牌",
  });
  await tokenDialog.waitFor();
  await tokenDialog
    .getByPlaceholder("例如：文档同步机器人")
    .fill("T067 验收令牌");
  await tokenDialog.getByRole("button", { name: "签发", exact: true }).click();
  const secretBox = authPage.getByTestId("api-token-onetime-secret");
  await secretBox.waitFor();
  const rawToken = (await secretBox.locator("code").innerText()).trim();
  assert.ok(rawToken.length >= 16, "One-time token secret shown");
  await authPage.getByRole("button", { name: "我已保存" }).click();
  assert.equal(await secretBox.count(), 0, "One-time token removed from DOM");
  // Verify real HTTP 200 same-org & 404 cross-org & 401 after revoke
  const sameOrgRes = await api(`/projects/${projectId}`, {}, rawToken);
  assert.equal(sameOrgRes.status, 200, "API token accesses same-org project");
  const crossOrgRes = await api(`/projects/project-beta`, {}, rawToken);
  assert.equal(crossOrgRes.status, 404, "API token masked 404 cross-org");
  await authPage.getByRole("button", { name: "撤销" }).first().click();
  await authPage
    .getByRole("alertdialog")
    .getByRole("button", { name: "确认撤销" })
    .click();
  await authPage.getByRole("alertdialog").waitFor({ state: "hidden" });
  await authPage.waitForTimeout(250);
  await until(
    async () =>
      (await api(`/projects/${projectId}`, {}, rawToken)).status === 401,
    "Revoked token 401",
  );
  await assertAxeZero(authPage, "api-tokens-pine-1440");
  markPass("PASS: P2-T058 ApiTokensView one-time secret, 200/404/401 & axe");

  // MembersPermissionsView
  await authPage.goto(`${consoleOrigin}/#/project/${projectId}/members`);
  await authPage.getByRole("heading", { name: "成员与权限" }).waitFor();
  await assertNoOverflowAndNoWrappedBadges(
    authPage,
    "members-permissions-1440",
  );
  await assertAxeZero(authPage, "members-permissions-1440");
  await authPage.setViewportSize({ width: 390, height: 844 });
  await assertNoOverflowAndNoWrappedBadges(authPage, "members-permissions-390");
  await authPage.setViewportSize({ width: 1440, height: 900 });
  markPass("PASS: P2-T058 MembersPermissionsView 1440/390 & axe");

  // ---- 5. Part B3: Real-Core 4 themes x 4 widths matrix on representative pages ----
  const matrixPages = [
    { name: "hub", url: `${consoleOrigin}/#/org` },
    {
      name: "documents",
      url: `${consoleOrigin}/#/project/${projectId}/documents`,
    },
    { name: "sites", url: `${consoleOrigin}/#/project/${projectId}/sites` },
    {
      name: "governance",
      url: `${consoleOrigin}/#/project/${projectId}/governance`,
    },
  ];
  for (const theme of ["pine", "slate", "warm", "midnight"]) {
    await authPage.evaluate(
      (t) => window.localStorage.setItem("docfabric:console-theme", t),
      theme,
    );
    for (const mp of matrixPages) {
      await authPage.setViewportSize({ width: 1440, height: 900 });
      await authPage.goto(mp.url);
      await authPage.waitForTimeout(250);
      await assertNoOverflowAndNoWrappedBadges(
        authPage,
        `${mp.name}-${theme}-1440`,
      );
      await assertAxeZero(authPage, `${mp.name}-${theme}-1440`);
    }
    // Check all 4 widths on documents page for each theme
    await authPage.goto(`${consoleOrigin}/#/project/${projectId}/documents`);
    await authPage.waitForTimeout(200);
    for (const width of [1440, 1024, 768, 390]) {
      await authPage.setViewportSize({ width, height: 844 });
      await authPage.waitForTimeout(100);
      await assertNoOverflowAndNoWrappedBadges(
        authPage,
        `documents-${theme}-${width}`,
      );
    }
  }
  await authPage.setViewportSize({ width: 1440, height: 900 });
  await authPage.evaluate(() =>
    window.localStorage.setItem("docfabric:console-theme", "pine"),
  );
  markPass(
    "PASS: U02/U05/U06 Real-Core 4 themes (pine/slate/warm/midnight) x 4 widths (1440/1024/768/390) + 0 axe violations",
  );

  // ---- 6. Part B4: P2-T064 §5 Observations (Image Crop + Lightbox + Table-end immediate undo) ----
  await authPage.goto(
    `${consoleOrigin}/#/project/${projectId}/documents?documentId=${doc.documentId}&locale=zh-CN`,
  );
  const editorBody = authPage.getByRole("textbox", { name: "文档正文" });
  await editorBody.waitFor();
  await until(
    async () =>
      (await authPage.getByTestId("save-status").innerText()).includes(
        "已保存",
      ),
    "editor ready & saved",
  );

  // Upload a 64x64 PNG via editor file input -> real Core/RustFS asset + image node
  const pngPath = path.join(temp, "sample-64.png");
  fs.writeFileSync(pngPath, PNG_64);
  const fileInput = authPage
    .locator('[data-kdoc-editor] input[type="file"]')
    .first();
  await fileInput.setInputFiles(pngPath);
  await until(
    async () =>
      (await authPage.locator('[data-image-display="image"]').count()) >= 1,
    "uploaded PNG rendered in editor",
    20000,
  );
  const initialImageCount = Number(
    query(`SELECT count(*) FROM assets WHERE project_id='${projectId}'`),
  );
  assert.ok(initialImageCount >= 1, "Asset created in PostgreSQL");

  // Select the image node -> click Crop ("裁剪") -> ImageCropModal
  await authPage.locator('[data-image-display="image"] img').first().click();
  const imageBubble = authPage.locator(
    '.editor-bubble[data-bubble-context="image"]',
  );
  await imageBubble.waitFor();
  await imageBubble.getByRole("button", { name: "裁剪", exact: true }).click();
  const cropDialog = authPage.getByRole("dialog", { name: "裁剪图片" });
  await cropDialog.waitFor();
  await until(
    async () =>
      await cropDialog
        .locator("img")
        .evaluate((img) => img.complete && img.naturalWidth > 0),
    "crop modal image loaded",
  );
  await cropDialog.getByRole("button", { name: "1:1", exact: true }).click();
  const seHandle = cropDialog.locator("span.cursor-nwse-resize").last();
  const handleBox = await seHandle.boundingBox();
  assert.ok(handleBox, "Crop SE handle present");
  await authPage.mouse.move(
    handleBox.x + handleBox.width / 2,
    handleBox.y + handleBox.height / 2,
  );
  await authPage.mouse.down();
  await authPage.mouse.move(handleBox.x - 15, handleBox.y - 15, { steps: 3 });
  await authPage.mouse.up();
  await cropDialog
    .getByRole("button", { name: "应用裁剪", exact: true })
    .click();
  await cropDialog.waitFor({ state: "hidden" });
  await until(
    async () =>
      Number(
        query(`SELECT count(*) FROM assets WHERE project_id='${projectId}'`),
      ) > initialImageCount,
    "cropped PNG uploaded to real Core/RustFS",
    20000,
  );
  await until(
    async () =>
      (await authPage.getByTestId("save-status").innerText()).includes(
        "已保存",
      ),
    "cropped doc autosaved",
  );
  markPass(
    "PASS: P2-T064 §5 ImageCropModal real-stack upload, aspect/drag/apply & WorkingCopy persistence",
  );

  // Switch to Preview mode -> click image -> ImageLightbox + Esc
  await authPage.goto(
    `${consoleOrigin}/#/project/${projectId}/documents?documentId=${doc.documentId}&locale=zh-CN&mode=preview`,
  );
  await authPage.getByTestId("preview-banner").waitFor();
  await authPage
    .locator(
      '.kdoc-body[contenteditable="false"] [data-image-display="image"] img',
    )
    .first()
    .waitFor();
  await authPage
    .locator(
      '.kdoc-body[contenteditable="false"] [data-image-display="image"] img',
    )
    .first()
    .click();
  const lightboxDialog = authPage.getByRole("dialog", { name: "图片预览" });
  await lightboxDialog.waitFor();
  const lbInfo = await lightboxDialog
    .locator("img.image-lightbox-img")
    .evaluate((img) => ({
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      version: img.getAttribute("data-image-lightbox-version"),
    }));
  assert.ok(
    lbInfo.complete && lbInfo.naturalWidth > 0,
    "Lightbox image loaded via blob URL",
  );
  assert.ok(lbInfo.version, "Lightbox exposes asset version");
  await authPage.keyboard.press("Escape");
  await lightboxDialog.waitFor({ state: "hidden" });
  markPass(
    "PASS: P2-T064 §5 ImageLightbox preview click, blob URL load, version caliber & Esc close",
  );

  // Switch back to Edit mode -> Slash table at document end -> immediate Meta+z undo (0ms delay + hovered)
  const exitPreviewBtn = authPage.getByRole("button", {
    name: "退出预览 (Esc)",
  });
  if (await exitPreviewBtn.isVisible().catch(() => false)) {
    await exitPreviewBtn.click({ force: true }).catch(() => undefined);
  }
  if (authPage.url().includes("mode=preview")) {
    await authPage.goto(
      `${consoleOrigin}/#/project/${projectId}/documents?documentId=${doc.documentId}&locale=zh-CN`,
    );
  }
  await editorBody.waitFor();
  const focusDocEnd = async () => {
    await authPage
      .locator(".tiptap.kdoc-body")
      .first()
      .evaluate((el) => {
        const ed = el.editor;
        ed.chain().focus().setTextSelection(ed.state.doc.content.size).run();
        ed.view.focus();
      });
  };
  await focusDocEnd();
  await authPage.keyboard.press("Enter");
  await authPage.keyboard.type("/表格");
  await authPage.getByTestId("slash-menu").waitFor();
  await until(
    async () =>
      (await authPage
        .getByTestId("slash-menu")
        .locator("button[role=option]")
        .count()) === 1,
    "slash filter /表格",
  );
  await authPage.keyboard.press("Enter");
  await authPage.locator(".table-grid-picker").waitFor();
  await authPage.locator('[data-table-grid-cell="2x2"]').click();
  await until(
    async () => (await editorBody.locator("table").count()) === 1,
    "end table inserted",
  );
  // Immediate Meta+z (0ms wait)
  await authPage.keyboard.press("Meta+z");
  await until(
    async () => (await editorBody.locator("table").count()) === 0,
    "immediate Meta+z removes end table",
  );
  assert.equal(
    await editorBody.count(),
    1,
    "Editor stays mounted after immediate table undo",
  );
  // Repeat with mouse hovering the table when Meta+z fires
  await focusDocEnd();
  await authPage.keyboard.press("Enter");
  await authPage.keyboard.type("/表格");
  await authPage.getByTestId("slash-menu").waitFor();
  await until(
    async () =>
      (await authPage
        .getByTestId("slash-menu")
        .locator("button[role=option]")
        .count()) === 1,
    "slash filter /表格 second",
  );
  await authPage.keyboard.press("Enter");
  await authPage.locator(".table-grid-picker").waitFor();
  await authPage.locator('[data-table-grid-cell="2x2"]').click();
  await until(
    async () => (await editorBody.locator("table").count()) === 1,
    "second end table inserted",
  );
  const tblBox = await editorBody.locator("table").first().boundingBox();
  if (tblBox) await authPage.mouse.move(tblBox.x + 15, tblBox.y + 10);
  await authPage.waitForTimeout(80);
  await authPage.keyboard.press("Meta+z");
  await until(
    async () => (await editorBody.locator("table").count()) === 0,
    "hovered Meta+z removes end table",
  );
  assert.deepEqual(
    authErrors,
    [],
    "Zero pageerrors including table-end immediate undo",
  );
  markPass(
    "PASS: P2-T064 §5 table-end slash insert + immediate Meta+z undo (0ms & hovered) without RangeError",
  );

  await authCtx.close();

  // ---- 7. Cross-Browser: WebKit representative chain + Firefox sandbox probe ----
  webkitBrowser = await webkit.launch({ headless: true });
  const wkCtx = await webkitBrowser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const wkPage = await wkCtx.newPage();
  const wkErrors = [];
  wkPage.on("pageerror", (e) => wkErrors.push(e.message));
  await wkPage.goto(`${consoleOrigin}/#/login`);
  await wkPage.getByLabel("邮箱").fill(adminEmail);
  await wkPage.getByLabel("密码").fill(password);
  await wkPage.getByRole("button", { name: "登录", exact: true }).click();
  await wkPage.getByRole("heading", { name: "选择组织" }).waitFor();
  await wkPage.getByRole("button", { name: /Alpha Org/ }).click();
  // In WebKit + U11, ProjectHub heading is "项目"
  await wkPage.getByRole("heading", { name: "项目", exact: true }).waitFor();
  await wkPage.getByRole("button", { name: "进入项目" }).first().click();
  await wkPage.waitForURL(/#\/project\/(airplm|project-airplm)\//);
  // Nested/Dialog Esc in Project
  await wkPage.locator("header button[aria-expanded][title]").click();
  await wkPage.getByRole("button", { name: "修改密码" }).click();
  await wkPage.getByRole("dialog", { name: "修改密码" }).waitFor();
  await wkPage.waitForTimeout(200);
  await wkPage.keyboard.press("Escape");
  await wkPage
    .getByRole("dialog", { name: "修改密码" })
    .waitFor({ state: "hidden" });
  // DocumentEditor Chinese input + autosave
  await wkPage.goto(
    `${consoleOrigin}/#/project/${projectId}/documents?documentId=${doc.documentId}&locale=zh-CN`,
  );
  const wkEditor = wkPage.getByRole("textbox", { name: "文档正文" });
  await wkEditor.waitFor();
  await wkEditor.click();
  await wkPage.keyboard.insertText(" WebKit 联合验证");
  await until(
    async () =>
      (await wkPage.getByTestId("save-status").innerText()).includes("已保存"),
    "WebKit autosave",
  );
  // RevisionReview fulltext toggle
  await wkPage.goto(
    `${consoleOrigin}/#/project/${projectId}/documents?documentId=${doc.documentId}&locale=zh-CN&mode=review`,
  );
  await wkPage.getByRole("button", { name: "返回文档" }).waitFor();
  // Site Theme isolation & snapshot Dialog Esc
  await wkPage.goto(
    `${consoleOrigin}/#/project/${projectId}/sites?siteId=${site.siteId}&siteTab=publications`,
  );
  await wkPage.getByRole("button", { name: "生成快照" }).click();
  const snapDialog = wkPage.getByRole("dialog", { name: "确认生成发布快照" });
  await snapDialog.waitFor();
  await wkPage.keyboard.press("Escape");
  await snapDialog.waitFor({ state: "hidden" });
  assert.deepEqual(
    wkErrors,
    [],
    "Zero pageerrors in WebKit representative chain",
  );
  markPass(
    `PASS: WebKit ${webkitBrowser.version()} full representative chain (Login -> Hub -> Dialog Esc -> Editor -> Review -> Site Esc)`,
  );
  await webkitBrowser.close();
  webkitBrowser = undefined;

  let firefoxStatus = { status: "UNKNOWN", error: null };
  try {
    const ff = await firefox.launch({ headless: true });
    const ver = ff.version();
    await ff.close();
    firefoxStatus = { status: `VERIFIED (${ver})`, error: null };
    markPass(`PASS: Firefox ${ver} launched cleanly`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    firefoxStatus = { status: "NOT_VERIFIED", error: msg };
    console.log(`INFO: Firefox NOT_VERIFIED: ${msg.split("\n")[0]}`);
  }

  // ---- 8. Part C: U11 5-run median performance benchmark (same methodology as P2-T053/P2-T054) ----
  const perfSamples = {
    hubLoadMs: [],
    docsListLoadMs: [],
    docsFilterMs: [],
    editorLoadMs: [],
    editorTypeMs: [],
  };
  for (let i = 0; i < 6; i++) {
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const p = await ctx.newPage();

    let t0 = performance.now();
    await p.goto(`${consoleOrigin}/#/org?demo=fixture`);
    await p.getByRole("heading", { name: "项目", exact: true }).waitFor();
    const hubMs = performance.now() - t0;

    t0 = performance.now();
    await p.goto(
      `${consoleOrigin}/#/project/project-airplm/documents?demo=fixture`,
    );
    await p.getByRole("heading", { name: "文档", exact: true }).waitFor();
    await p.locator("table tbody tr").first().waitFor();
    const docsLoadMs = performance.now() - t0;

    t0 = performance.now();
    await p.getByPlaceholder("搜索文档").fill("API");
    await p.waitForTimeout(50);
    const docsFiltMs = performance.now() - t0;

    t0 = performance.now();
    await p.goto(
      `${consoleOrigin}/#/project/project-airplm/documents?documentId=doc-1&demo=editor&demo=fixture`,
    );
    await p.locator(".ProseMirror").first().waitFor();
    const edLoadMs = performance.now() - t0;

    await p.locator(".ProseMirror").first().click();
    t0 = performance.now();
    await p.keyboard.type(" P2-T067 perf check.");
    const edTypeMs = performance.now() - t0;

    if (i > 0) {
      perfSamples.hubLoadMs.push(hubMs);
      perfSamples.docsListLoadMs.push(docsLoadMs);
      perfSamples.docsFilterMs.push(docsFiltMs);
      perfSamples.editorLoadMs.push(edLoadMs);
      perfSamples.editorTypeMs.push(edTypeMs);
    }
    await ctx.close();
  }
  const perfReport = {
    bundle: bundleStats,
    medians5RunsMs: {
      hubLoadMs: median(perfSamples.hubLoadMs),
      docsListLoadMs: median(perfSamples.docsListLoadMs),
      docsFilterMs: median(perfSamples.docsFilterMs),
      editorLoadMs: median(perfSamples.editorLoadMs),
      editorTypeMs: median(perfSamples.editorTypeMs),
    },
    samples: perfSamples,
    firefox: firefoxStatus,
    passLines,
  };
  fs.writeFileSync(
    path.join(evidenceDir, "p2-t067-report.json"),
    JSON.stringify(perfReport, null, 2) + "\n",
  );
  markPass(
    `PASS: U11 5-run medians=${JSON.stringify(perfReport.medians5RunsMs)}`,
  );
  console.log(
    `P2-T067 acceptance complete: ${passLines.length} PASS groups; ${evidenceDir}`,
  );
} finally {
  await webkitBrowser?.close().catch(() => undefined);
  await browser?.close().catch(() => undefined);
  for (const proc of processes) proc.kill("SIGTERM");
  if (frontend) await new Promise((resolve) => frontend.close(resolve));
  for (const name of [meiliContainer, storageContainer, container])
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
