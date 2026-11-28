// P3-T043 full-stack acceptance for the site-template system and reader UX
// (ADR-058) plus the 0060 -> 0061 lossless upgrade drill.
// Disposable PostgreSQL 17.2 + RustFS + Meilisearch, compiled real Go Core
// Server and Outbox Worker, ONE multi-site `apps/site-renderer` (2s resolve
// TTL, never restarted during the run), the real production Admin build behind
// a same-origin /api proxy, and Playwright Chromium + @axe-core/playwright.
// Covers:
//   - Empty DB (0001..0061): 61 migrations / 125 tables / 42 z_core_change
//     triggers + the site_appearance_shape guard, closed appearance trigger;
//   - 0060 -> 0061 lossless upgrade drill consumed by the real runtime:
//     a legacy Site with an 8-token site_theme row, ACTIVATED historical
//     Publication V1 / V2 / old V3 artifacts in object storage survive
//     byte-for-byte, the activation chain stays intact, the shape triggers
//     enforce the closed appearance set, and the historical site keeps
//     serving + rolling back (V3 -> V2 -> V1 -> V3) without any rebuild;
//   - Admin UI configures the help-center site end-to-end (settings page has
//     no naked themePreset input, template switch with reset-colors modal,
//     AssetPickerModal Logo/Favicon binding, dark default, announcement,
//     header link, footer), 412 conflict preserves inputs, archived site 409;
//   - Five template Sites build/activate and the renderer switches live
//     (no restart): help-center / developer-portal / internal-knowledge /
//     partner-portal / blank(first-doc), plus a docs-only degradation Site;
//   - Logo replacement v2 does NOT rewrite the activated snapshot (v1 bytes
//     keep serving), rebuilding serves v2, rollback restores v1 byte-for-byte
//     with zero new builds and unchanged artifact SHA;
//   - Reader interactions: collapsible tree (Folder only folds / parent doc
//     opens via link + folds via separate toggle / ancestors auto-expand),
//     Cmd/Ctrl+K quick search, Scrollspy + # anchor copy, image Lightbox with
//     Esc focus restore, light/dark toggle persisted in localStorage;
//   - 5 templates x light/dark x 1440x900/390x844 over home/document/FAQ/API
//     pages: zero horizontal overflow, zero console/page errors and zero
//     critical/serious axe violations on every combination;
//   - Restricted site: anonymous 401/403 with zero leak, `Cache-Control:
//     no-store, private` + `Vary`, same-origin local login, Cmd+K authorized
//     search and instant 403 after role revocation.
// @ts-nocheck
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "./db-migrate.mjs";
import { startObjectStorage } from "./object-storage.mjs";

const root = process.cwd();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p3-t043-"));
const evidenceBatch = "P3-T043";
const screenshotDir = path.join(
  root,
  "docs/issues/evidence/screenshots",
  evidenceBatch,
);
fs.mkdirSync(screenshotDir, { recursive: true });
const report = {
  passes: [],
  unverified: [],
  screenshots: [],
  details: {},
};

const pg = `docfabric-p3t043-${process.pid}`;
const s3 = `${pg}-storage`;
const meili = `${pg}-meili`;
const emptyDb = "p3t043_empty";
const upgradeDb = "p3t043_upgrade";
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
const goBin = fs.existsSync("/Users/xiaogang/.go/go1.25.5/bin/go")
  ? "/Users/xiaogang/.go/go1.25.5/bin/go"
  : `${process.env.HOME}/sdk/go1.25.5/bin/go`;

const children = [];
const processStates = [];
const servers = [];
let browser;
let rendererPort;
let base;
let rendererBase;
let adminBase;
let rendererSecret;
let adminToken;
let editorToken;
const siteSlug = {};
const siteManifest = {};

const goBinDir = goBin === "go" ? "" : path.dirname(goBin);
const basePathEnv = [
  goBinDir,
  "/Users/xiaogang/sdk/go1.25.5/bin",
  path.join(process.env.HOME ?? "", ".go/go1.25.5/bin"),
  process.env.PATH ?? "",
]
  .filter(Boolean)
  .join(":");

const command = (bin, args, options = {}) => {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    ...options,
    env: {
      ...process.env,
      PATH: basePathEnv,
      GOTOOLCHAIN: "local",
      ...(options.env ?? {}),
    },
  });
  assert.equal(
    result.status,
    0,
    `${bin} ${args.join(" ")} failed (exit ${result.status}):\n${result.stderr || result.stdout}`,
  );
  return result.stdout.trim();
};
const docker = (args, options = {}) => command("docker", args, options);

const psql = (dbName, sql, expectSuccess = true) => {
  const result = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      pg,
      "psql",
      "-U",
      "postgres",
      "-XAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-d",
      dbName,
    ],
    { input: sql, encoding: "utf8" },
  );
  if (expectSuccess) {
    assert.equal(
      result.status,
      0,
      `psql failed on ${dbName}: ${result.stderr || result.stdout}`,
    );
    return result.stdout.trim();
  }
  assert.notEqual(
    result.status,
    0,
    `psql unexpectedly succeeded on ${dbName}: ${sql.slice(0, 120)}`,
  );
  return `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
};
const queryDb = (dbName, sql) => psql(dbName, sql, true);
const query = (sql) => queryDb(upgradeDb, sql);
const expectError = (dbName, sql, pattern) => {
  const text = psql(dbName, sql, false);
  assert.match(text, pattern, `expected ${pattern} in psql error: ${text}`);
  return text;
};

const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomHex = (bytes = 16) => crypto.randomBytes(bytes).toString("hex");
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
const jsonb = (value) =>
  `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
const freePort = async () => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
};

async function waitFor(label, condition, timeoutMs = 30000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await condition();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await wait(intervalMs);
  }
  throw new Error(
    `${label} timed out after ${timeoutMs}ms: ${lastError ?? "condition never became true"}`,
  );
}

function startProcess(label, bin, args, options) {
  const child = spawn(bin, args, {
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
    ...options,
  });
  children.push(child);
  let log = "";
  const append = (chunk) => {
    log += chunk;
    if (log.length > 24000) log = log.slice(-24000);
  };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  const state = { label, child, getLog: () => log };
  processStates.push(state);
  return state;
}

async function stopProcess(state) {
  if (!state) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(), 5000).unref();
    state.child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      process.kill(-state.child.pid, "SIGKILL");
    } catch {
      resolve();
    }
  });
}

function markPass(label) {
  report.passes.push(label);
  console.log(`PASS (${report.passes.length}): ${label}`);
}

async function screenshot(page, name, options = {}) {
  const file = path.join(screenshotDir, `${name}.png`);
  await page.screenshot({ path: file, fullPage: options.fullPage ?? false });
  report.screenshots.push(file);
  return file;
}

const coreBase = (port) => `http://127.0.0.1:${port}`;
const mountPrefix = (site) => `/s/${siteSlug[site]}`;
const prefixedRoute = (site, route) => `${mountPrefix(site)}${route}`;
const readerUrl = (site, route) =>
  `${rendererBase}${mountPrefix(site)}${route}`;

let idempotencyCounter = 0;
async function core(token, method, route, body, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && method !== "HEAD" && !headers["Idempotency-Key"]) {
    idempotencyCounter += 1;
    headers["Idempotency-Key"] =
      `p3t043-${String(idempotencyCounter).padStart(4, "0")}-${randomHex(6)}`;
  }
  const response = await fetch(`${base}/api/v1${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  let parsed = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  return {
    status: response.status,
    etag: response.headers.get("etag") ?? response.headers.get("ETag") ?? "",
    headers: response.headers,
    body: parsed,
    raw,
  };
}
const ok = async (token, method, route, body, headers = {}) => {
  const result = await core(token, method, route, body, headers);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${route} -> ${result.status}: ${result.raw.slice(0, 600)}`,
  );
  return result;
};

const fetchText = async (url, init) => {
  const response = await fetch(url, init);
  return {
    status: response.status,
    headers: response.headers,
    text: await response.text(),
  };
};

async function waitReader(site, route, pattern, label, timeoutMs = 30000) {
  let lastAttempt = "never reached";
  try {
    return await waitFor(
      label,
      async () => {
        const page = await fetchText(readerUrl(site, route));
        lastAttempt = `status=${page.status} bytes=${page.text.length} head=${page.text.slice(0, 160).replace(/\s+/g, " ")}`;
        if (page.status === 200 && page.text.includes(pattern)) return page;
        return null;
      },
      timeoutMs,
      250,
    );
  } catch (error) {
    throw new Error(`${error.message}; last reader attempt: ${lastAttempt}`);
  }
}

async function axeZero(page, label) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const severe = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  assert.deepEqual(
    severe.map((v) => `${v.id}(${v.nodes.length})`),
    [],
    `axe severe violations on ${label}: ${JSON.stringify(severe.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(" ")) })))}`,
  );
  markPass(
    `axe 0 critical/serious — ${label} (minor=${results.violations.length})`,
  );
}

async function assertNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(
    overflow <= 0,
    `${label}: horizontal overflow ${overflow}px (scrollWidth ${await page.evaluate(
      () => document.documentElement.scrollWidth,
    )} > innerWidth ${await page.evaluate(() => window.innerWidth)})`,
  );
  markPass(`no horizontal overflow — ${label}`);
}

function watchPage(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("response", (response) => {
    // Chromium asks for /favicon.ico on Sites without a configured favicon;
    // the renderer's asset miss answers 404 by design (P3-T021).
    if (response.status() >= 400 && !/\/favicon\.ico$/.test(response.url())) {
      errors.push(`http ${response.status()} ${response.url()}`);
    }
  });
  return errors;
}

/* ------------------------------------------------------------ KDoc builders */

const paragraph = (id, text) => ({
  type: "paragraph",
  id,
  content: [{ type: "text", text }],
});
const heading = (id, level, text) => ({
  type: "heading",
  id,
  attrs: { level },
  content: [{ type: "text", text }],
});
const codeBlock = (id, language, code) => ({
  type: "codeBlock",
  id,
  attrs: { language },
  content: [{ type: "text", text: code }],
});
const image = (id, assetId, altText) => ({
  type: "image",
  id,
  attrs: { assetId, altText, width: 420, height: 240 },
});
const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});

/* ------------------------------------------------------- API flow helpers */

async function approveDocLocale(
  documentId,
  locale = "zh-CN",
  reason = "P3-T043 acceptance",
) {
  const draft = await ok(
    adminToken,
    "GET",
    `/documents/${documentId}/draft?locale=${encodeURIComponent(locale)}`,
  );
  const frozen = await ok(
    adminToken,
    "POST",
    `/documents/${documentId}/revisions?locale=${encodeURIComponent(locale)}`,
    {
      expectedWorkingCopyVersion: draft.body.workingCopyVersion,
      expectedApprovedRevision: draft.body.approvedRevision,
    },
  );
  const editorial = await ok(
    adminToken,
    "GET",
    `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
  );
  await ok(
    adminToken,
    "POST",
    `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
    {
      action: "submit",
      revision: frozen.body.revision,
      expectedApprovedRevision: editorial.body.approvedRevision,
    },
    { "if-match": editorial.etag },
  );
  const review = await ok(
    adminToken,
    "GET",
    `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
  );
  await ok(
    adminToken,
    "POST",
    `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
    {
      action: "approve",
      revision: frozen.body.revision,
      expectedApprovedRevision: review.body.approvedRevision,
      reason,
    },
    { "if-match": review.etag },
  );
  return frozen.body.revision;
}

async function createDoc(spaceId, title, body, options = {}) {
  const created = await ok(adminToken, "POST", `/spaces/${spaceId}/documents`, {
    locale: options.locale ?? "zh-CN",
    title,
    audience: options.audience ?? "Public",
    body,
    ...(options.parentNodeId ? { parentNodeId: options.parentNodeId } : {}),
  });
  if (options.approved === false) return created.body;
  await approveDocLocale(created.body.documentId);
  return created.body;
}

async function createFaq(projectId, question, answer, categoryId) {
  const created = await ok(adminToken, "POST", `/projects/${projectId}/faqs`, {
    question,
    locale: "zh-CN",
    audience: "Public",
    answer,
  });
  const faqId = created.body.faqId;
  if (categoryId) {
    const assignments = await ok(
      adminToken,
      "GET",
      `/faqs/${faqId}/categories`,
    );
    await ok(
      adminToken,
      "POST",
      `/faqs/${faqId}/categories`,
      { categoryIds: [categoryId] },
      { "if-match": assignments.etag },
    );
  }
  const draft = await ok(
    adminToken,
    "GET",
    `/faqs/${faqId}/draft?locale=zh-CN`,
  );
  const frozen = await ok(
    adminToken,
    "POST",
    `/faqs/${faqId}/revisions?locale=zh-CN`,
    {
      expectedWorkingCopyVersion: draft.body.workingCopyVersion,
      expectedApprovedRevision: draft.body.approvedRevision,
    },
  );
  const editorial = await ok(
    adminToken,
    "GET",
    `/faqs/${faqId}/editorial?locale=zh-CN`,
  );
  await ok(
    adminToken,
    "POST",
    `/faqs/${faqId}/editorial?locale=zh-CN`,
    {
      action: "submit",
      revision: frozen.body.revision,
      expectedApprovedRevision: editorial.body.approvedRevision,
    },
    { "if-match": editorial.etag },
  );
  const review = await ok(
    adminToken,
    "GET",
    `/faqs/${faqId}/editorial?locale=zh-CN`,
  );
  await ok(
    adminToken,
    "POST",
    `/faqs/${faqId}/editorial?locale=zh-CN`,
    {
      action: "approve",
      revision: frozen.body.revision,
      expectedApprovedRevision: review.body.approvedRevision,
      reason: "P3-T043 FAQ acceptance",
    },
    { "if-match": review.etag },
  );
  return faqId;
}

async function uploadAsset(projectId, name, altText, mediaType, pngBuffer) {
  const created = await ok(
    adminToken,
    "POST",
    `/projects/${projectId}/assets`,
    {
      name,
      defaultAltText: altText,
      mediaType,
      content: pngBuffer.toString("base64"),
      validation: "adminMedia",
    },
  );
  const assetId = created.body.assetId;
  assert.ok(assetId, `asset ${name} created`);
  return assetId;
}

async function configureSite(token, siteId, options = {}) {
  const read = await ok(token, "GET", `/sites/${siteId}`);
  const draft = read.body.draft;
  draft.enabledLocales = options.enabledLocales ?? ["zh-CN"];
  draft.defaultLocale = options.defaultLocale ?? draft.enabledLocales[0];
  draft.missingLocalePolicy = options.missingLocalePolicy ?? "hide";
  if (options.fallbackLocale !== undefined)
    draft.fallbackLocale = options.fallbackLocale;
  if (options.accessMode) draft.accessMode = options.accessMode;
  if (options.name) draft.name = options.name;
  await ok(token, "PUT", `/sites/${siteId}/draft`, draft, {
    "if-match": read.etag,
  });
  if (options.sources) {
    const sources = await ok(token, "GET", `/sites/${siteId}/sources`);
    await ok(
      token,
      "PUT",
      `/sites/${siteId}/sources`,
      { sources: options.sources },
      { "if-match": sources.etag },
    );
  }
  const latest = await ok(token, "GET", `/sites/${siteId}`);
  siteSlug[siteId] = latest.body.slug;
  return latest.body;
}

async function putNavigation(token, siteId, nodes) {
  const nav = await ok(token, "GET", `/sites/${siteId}/navigation`);
  await ok(
    token,
    "PUT",
    `/sites/${siteId}/navigation`,
    { nodes },
    { "if-match": nav.etag },
  );
}

async function getTheme(token, siteId) {
  return ok(token, "GET", `/sites/${siteId}/theme`);
}

async function putTheme(token, siteId, body, etag) {
  return ok(token, "PUT", `/sites/${siteId}/theme`, body, {
    "if-match": etag,
  });
}

async function waitBuildSucceeded(token, siteId, buildId) {
  return waitFor(
    `build ${buildId} succeeded`,
    async () => {
      const detail = await core(
        token,
        "GET",
        `/sites/${siteId}/builds/${buildId}`,
      );
      if (detail.status === 200 && detail.body.state === "failed") {
        throw new Error(
          `build failed: ${JSON.stringify(detail.body).slice(0, 900)}`,
        );
      }
      return detail.status === 200 && detail.body.state === "succeeded"
        ? detail.body
        : null;
    },
    90000,
    250,
  );
}

async function snapshotBuildActivate(token, siteId) {
  const snap = await ok(token, "POST", `/sites/${siteId}/publications`, {});
  const publicationId = snap.body.publicationId;
  const build = await ok(
    token,
    "POST",
    `/sites/${siteId}/publications/${publicationId}/builds`,
    { retryOf: null },
  );
  const buildId = build.body.buildId;
  await waitBuildSucceeded(token, siteId, buildId);
  const comp = await ok(
    token,
    "GET",
    `/sites/${siteId}/builds/${buildId}/activation`,
  );
  await ok(token, "POST", `/sites/${siteId}/builds/${buildId}/activation`, {
    confirmed: true,
    comparisonToken: comp.body.comparisonToken,
  });
  const head = await waitFor(
    `activation head ${publicationId} visible`,
    async () => {
      const pub = await core(
        token,
        "GET",
        `/public/sites/${siteId}/publication`,
      );
      return pub.status === 200 && pub.body.publicationId === publicationId
        ? pub
        : null;
    },
    20000,
    250,
  );
  siteManifest[siteId] = head.body.manifest;
  return { publicationId, buildId, manifest: head.body.manifest };
}

async function rollbackBuild(token, siteId, buildId) {
  const comp = await ok(
    token,
    "GET",
    `/sites/${siteId}/builds/${buildId}/rollback`,
  );
  await ok(token, "POST", `/sites/${siteId}/builds/${buildId}/rollback`, {
    comparisonToken: comp.body.comparisonToken,
    confirmed: true,
    policyConfirmed: comp.body.policyChanged ?? false,
    reason: "P3-T043 rollback acceptance",
  });
}

async function waitHead(token, siteId, publicationId, version) {
  return waitFor(
    `public head switches to ${publicationId}`,
    async () => {
      const head = await core(
        token,
        "GET",
        `/public/sites/${siteId}/publication`,
      );
      return head.status === 200 &&
        head.body.publicationId === publicationId &&
        head.body.manifest.version === version
        ? head
        : null;
    },
    20000,
    250,
  );
}

async function loginAdminUi(page, identifier, password) {
  await page.goto(adminBase, { waitUntil: "domcontentloaded" });
  await page.locator("#login-identifier").waitFor({ timeout: 30000 });
  await page.fill("#login-identifier", identifier);
  await page.fill("#login-password", password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.waitForFunction(
    () => !document.querySelector("#login-identifier"),
    { timeout: 30000 },
  );
  await page.waitForTimeout(300);
}

/* ------------------------------------------------ ZIP (store) + S3 SigV4 */

const zipArtifact = (files) => {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, "utf8");
    const crc = zlib.crc32(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBytes, content);
    central.push({ nameBytes, crc, size: content.length, offset });
    offset += 30 + nameBytes.length + content.length;
  }
  const centralStart = offset;
  let centralSize = 0;
  for (const entry of central) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(0, 12);
    header.writeUInt16LE(0, 14);
    header.writeUInt32LE(entry.crc, 16);
    header.writeUInt32LE(entry.size, 20);
    header.writeUInt32LE(entry.size, 24);
    header.writeUInt16LE(entry.nameBytes.length, 28);
    header.writeUInt32LE(entry.offset, 42);
    chunks.push(header, entry.nameBytes);
    centralSize += 46 + entry.nameBytes.length;
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt32LE(central.length, 8);
  eocd.writeUInt32LE(central.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralStart, 16);
  chunks.push(eocd);
  return Buffer.concat(chunks);
};

const s3Request = async ({
  endpoint,
  accessKey,
  secretKey,
  method,
  canonicalPath,
  body,
  contentType,
}) => {
  const url = new URL(endpoint);
  const host = url.host;
  const now = new Date();
  const amzDate = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = crypto.createHash("sha256").update(body).digest("hex");
  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [
    method,
    canonicalPath,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const scope = `${dateStamp}/us-east-1/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    crypto.createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  const hmac = (keyMaterial, data) =>
    crypto.createHmac("sha256", keyMaterial).update(data).digest();
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${secretKey}`, dateStamp), "us-east-1"), "s3"),
    "aws4_request",
  );
  const signature = crypto
    .createHmac("sha256", signingKey)
    .update(stringToSign)
    .digest("hex");
  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const response = await fetch(`${endpoint}${canonicalPath}`, {
    method,
    headers: {
      "Content-Type": contentType,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: authorization,
    },
    body:
      method === "PUT" && body.length > 0 ? new Uint8Array(body) : undefined,
  });
  assert.ok(
    response.status >= 200 && response.status < 300,
    `S3 ${method} ${canonicalPath} -> ${response.status}: ${await response.text()}`,
  );
  return response;
};

const s3EnsureBucket = async ({ endpoint, accessKey, secretKey, bucket }) =>
  s3Request({
    endpoint,
    accessKey,
    secretKey,
    method: "PUT",
    canonicalPath: `/${bucket}`,
    body: Buffer.alloc(0),
    contentType: "application/xml",
  });

const s3Put = async ({
  endpoint,
  accessKey,
  secretKey,
  bucket,
  key,
  body,
  contentType,
}) =>
  s3Request({
    endpoint,
    accessKey,
    secretKey,
    method: "PUT",
    canonicalPath: `/${bucket}/${key}`,
    body,
    contentType,
  });

/* ----------------------------------------------------------------- main */

try {
  // Compile real Core Server / Worker / reader search rebuild (Go 1.25.5)
  const coreBin = path.join(temp, "docfabric-server");
  const workerBin = path.join(temp, "docfabric-worker");
  const readerRebuildBin = path.join(temp, "reader-search-rebuild");
  command(goBin, ["build", "-o", coreBin, "./cmd/server"], {
    cwd: path.join(root, "backend"),
  });
  command(goBin, ["build", "-o", workerBin, "./cmd/worker"], {
    cwd: path.join(root, "backend"),
  });
  command(
    goBin,
    ["build", "-o", readerRebuildBin, "./cmd/reader-search-rebuild"],
    {
      cwd: path.join(root, "backend"),
    },
  );
  markPass(
    "compiled real Go Core Server, Outbox Worker and reader-search-rebuild binaries (Go 1.25.5)",
  );

  command("pnpm", ["--filter", "@docfabric/kdoc-renderer", "build"], {
    cwd: root,
  });
  command("pnpm", ["--dir", "packages/kdoc-editor", "build"], { cwd: root });
  command("pnpm", ["--dir", "apps/admin-web", "build"], { cwd: root });
  markPass("built kdoc-renderer, kdoc-editor and production admin-web");

  // Start disposable PostgreSQL (main DB = upgrade drill DB), RustFS, Meili
  docker([
    "run",
    "-d",
    "--name",
    pg,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    `POSTGRES_DB=${upgradeDb}`,
    "-p",
    "127.0.0.1::5432",
    manifest.image,
  ]);
  await waitFor(
    "postgres ready",
    () =>
      spawnSync(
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
          upgradeDb,
          "-c",
          "SELECT 1",
        ],
        { stdio: "ignore" },
      ).status === 0,
    30000,
  );
  const object = await startObjectStorage(s3);
  const meiliKey = "p3t043-e2e-" + randomHex(12);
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
  await waitFor(
    "meilisearch ready",
    async () => {
      try {
        return (await fetch(`${meiliBase}/health`)).ok;
      } catch {
        return false;
      }
    },
    30000,
    100,
  );

  const allMigrations = loadMigrations();
  const upTo60 = allMigrations.filter((m) => m.version <= 60);
  assert.equal(allMigrations.at(-1)?.version, 61);
  assert.equal(upTo60.at(-1)?.version, 60);

  /* =====================================================================
   * MODULE A: Empty DB 0001..0061 — appearance column + closed trigger
   * =================================================================== */
  docker(["exec", pg, "createdb", "-U", "postgres", emptyDb]);
  psql(emptyDb, migrationSQL(allMigrations));
  assert.equal(
    queryDb(emptyDb, "SELECT max(version) FROM schema_migrations"),
    "61",
  );
  assert.equal(
    queryDb(emptyDb, "SELECT count(*) FROM schema_migrations"),
    "61",
  );
  assert.equal(
    queryDb(
      emptyDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "125",
  );
  assert.equal(
    queryDb(
      emptyDb,
      "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
    ),
    "42",
  );
  assert.equal(
    queryDb(
      emptyDb,
      `SELECT count(*) FROM pg_trigger
        WHERE tgname IN ('site_theme_shape','site_appearance_shape') AND NOT tgisinternal`,
    ),
    "2",
  );
  assert.equal(
    queryDb(
      emptyDb,
      `SELECT is_nullable = 'NO' AND column_default = '''{}''::jsonb'
         FROM information_schema.columns
        WHERE table_name='site_theme' AND column_name='appearance'`,
    ),
    "t",
  );
  // Closed appearance trigger enforces enums / safe URLs / unknown keys.
  const withActor = (sql) =>
    `BEGIN;
     SELECT set_config('docfabric.actor_id','uA',true),
            set_config('docfabric.operation','site-theme-replace',true),
            set_config('docfabric.mutation_id','mut43_empty_${randomHex(8)}',true);
     ${sql}
     COMMIT;`;
  queryDb(
    emptyDb,
    `INSERT INTO organizations(id,name) VALUES ('orgA','Empty DB Org');
     INSERT INTO users(id,display_name) VALUES ('uA','Empty DB Owner');
     INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
       VALUES ('projA','orgA','Empty DB Project','zh-CN','pmA');
     INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
       VALUES ('siteA','projA','orgA','empty-site','uA','{"name":"Empty","themePreset":"help-center"}'::jsonb,'smA');`,
  );
  expectError(
    emptyDb,
    withActor(
      `INSERT INTO site_theme(site_id,overrides,metadata_version,appearance) VALUES
         ('siteA','{"brandPrimary":"#2563EB","pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null}'::jsonb,'thmA1','{"colorMode":"neon"}'::jsonb);`,
    ),
    /Invalid Site appearance colorMode/,
  );
  expectError(
    emptyDb,
    withActor(
      `INSERT INTO site_theme(site_id,overrides,metadata_version,appearance) VALUES
         ('siteA','{"brandPrimary":"#2563EB","pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null}'::jsonb,'thmA2','{"customCss":"body{}"}'::jsonb);`,
    ),
    /closed set/,
  );
  expectError(
    emptyDb,
    withActor(
      `INSERT INTO site_theme(site_id,overrides,metadata_version,appearance) VALUES
         ('siteA','{"brandPrimary":"#2563EB","pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null}'::jsonb,'thmA3','{"headerLinks":[{"label":"X","url":"javascript:alert(1)"}]}'::jsonb);`,
    ),
    /safe relative or http\(s\) URL/,
  );
  queryDb(
    emptyDb,
    withActor(
      `INSERT INTO site_theme(site_id,overrides,metadata_version,appearance) VALUES
         ('siteA','{"brandPrimary":"#2563EB","pageBackground":null,"bodyText":null,"bodyLink":null,"sidebarBackground":null,"mutedText":null,"borderDivider":null,"containerBackground":null}'::jsonb,'thmA4','{"colorMode":"dark","homeMode":"first-doc","contentWidth":"wide",
           "announcement":{"enabled":true,"text":"上线"},
           "headerLinks":[{"label":"Docs","url":"https://example.com/docs"}],
           "footer":{"copyright":"© 2026","columns":[{"title":"资源","links":[{"label":"FAQ","url":"/zh-CN/faq"}]}]}}'::jsonb);`,
    ),
  );
  markPass(
    "empty PostgreSQL 0001..0061: 61 migrations / 125 tables / 42 z_core_change triggers + site_theme_shape + site_appearance_shape; appearance column NOT NULL DEFAULT '{}'; closed-set trigger rejects bad enums, unknown keys and javascript: URLs while accepting a full safe appearance",
  );

  /* =====================================================================
   * MODULE B: 0060 -> 0061 lossless upgrade drill (SQL layer, seeded with
   * historical V1/V2/old-V3 publications + real artifacts)
   * =================================================================== */
  psql(upgradeDb, migrationSQL(upTo60));
  assert.equal(
    queryDb(upgradeDb, "SELECT max(version) FROM schema_migrations"),
    "60",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "125",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM information_schema.columns WHERE table_name='site_theme' AND column_name='appearance'",
    ),
    "0",
    "the appearance column must not exist at the 0060 baseline",
  );

  const legacyThemeTokens = {
    bodyText: "#1f2933",
    pageBackground: "#ffffff",
    bodyLink: "#1f2933",
    sidebarBackground: "#f5f7fa",
    mutedText: "#52606d",
    brandPrimary: "#4338CA",
    borderDivider: "#e4e7eb",
    containerBackground: "#ffffff",
  };
  const legacyOverrides = {
    brandPrimary: "#1f2933",
    pageBackground: null,
    bodyText: null,
    bodyLink: null,
    sidebarBackground: null,
    mutedText: null,
    borderDivider: null,
    containerBackground: null,
  };
  const legacyGuideBody = kdoc(
    heading("b43_guide_h1", 2, "旧版快速指南"),
    paragraph("b43_guide_p1", "升级演练前已随历史快照冻结的正文。"),
    codeBlock("b43_guide_code", "ts", 'const legacy = "v1 artifact";\n'),
  );
  const legacySecretBody = kdoc(
    heading("b43_secret_h", 2, "机密受限指南"),
    paragraph("b43_secret_p", "受限空间的机密正文，升级后必须原样保留。"),
  );
  const legacyFaqAnswer = kdoc(
    paragraph("b43_faq_a", "升级前已收录的 FAQ 答案。"),
  );
  const legacyApiSpec =
    'openapi: 3.0.3\ninfo:\n  title: Legacy API\n  version: 1.0.0\npaths:\n  /ping:\n    get:\n      operationId: ping\n      summary: Ping\n      responses:\n        "204":\n          description: No content\n';

  const mutationId = `mut43_${randomHex(16)}`;
  queryDb(
    upgradeDb,
    `BEGIN;
     SELECT set_config('docfabric.actor_id','u43admin',true),
            set_config('docfabric.operation','p3-t043-upgrade-drill-seed',true),
            set_config('docfabric.mutation_id','${mutationId}',true);
     INSERT INTO organizations(id,name) VALUES ('org43','P3T043 Legacy Org');
     INSERT INTO users(id,display_name,email,username) VALUES
       ('u43admin','T43 Admin','admin@t043.test','t43admin'),
       ('u43editor','T43 Editor','editor@t043.test','t43editor'),
       ('u43owner','T43 Owner','owner@t043.test','t43owner');
     INSERT INTO organization_memberships VALUES
       ('org43','u43admin','administrator'),
       ('org43','u43editor','editor'),
       ('org43','u43owner','viewer');
     INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
       VALUES ('p43','org43','站点模板联合验收','zh-CN','p43m1');
     INSERT INTO projects(id,organization_id,name,default_locale,lifecycle,metadata_version)
       VALUES ('p43arch','org43','已归档模板项目','zh-CN','archived','p43am');
     INSERT INTO project_memberships VALUES
       ('p43','u43admin','administrator'),
       ('p43','u43editor','editor'),
       ('p43','u43owner','viewer'),
       ('p43arch','u43admin','administrator');
     INSERT INTO spaces(id,project_id,name,default_locale,permission_mode) VALUES
       ('sp43main','p43','产品指南空间','zh-CN','inherit'),
       ('sp43priv','p43','机密受限空间','zh-CN','restricted');
     INSERT INTO space_role_grants(space_id,user_id,role) VALUES
       ('sp43priv','u43admin','administrator'),
       ('sp43priv','u43owner','viewer');
     INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version) VALUES
       ('n43_root','sp43main','folder',NULL,1,'指南根目录','guide-root','sn1'),
       ('n43_priv','sp43priv','folder',NULL,1,'机密根目录','secret-root','sn2');
     INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES
       ('d43guide','p43','sp43main','dm1','legacy-match'),
       ('d43secret','p43','sp43priv','dm2','legacy-secret');
     INSERT INTO document_variants(document_id,locale,editorial_state) VALUES
       ('d43guide','zh-CN','draft'),('d43secret','zh-CN','draft');
     INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
       ('d43guide','zh-CN','w1','旧版快速指南','Public',${jsonb(legacyGuideBody)}),
       ('d43secret','zh-CN','w1','机密受限指南','Internal',${jsonb(legacySecretBody)});
     INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
       ('d43guide','zh-CN',1,'w1','旧版快速指南','Public',${jsonb(legacyGuideBody)}),
       ('d43secret','zh-CN',1,'w1','机密受限指南','Internal',${jsonb(legacySecretBody)});
     UPDATE document_variants SET editorial_state='approved',approved_revision=1
       WHERE (document_id,locale) IN (('d43guide','zh-CN'),('d43secret','zh-CN'));
     INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
       ('d43guide','sp43main','document','n43_root',1,'d43guide','sn3'),
       ('d43secret','sp43priv','document','n43_priv',1,'d43secret','sn4');
     INSERT INTO faq_categories(id,project_id,name,sort_order,lifecycle,metadata_version)
       VALUES ('fc43','p43','旧版常见问题',0,'active','fcm1');
     INSERT INTO faqs(id,project_id,metadata_version) VALUES ('f43guide','p43','fm1');
     INSERT INTO faq_variants(faq_id,locale,editorial_state) VALUES ('f43guide','zh-CN','draft');
     INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer) VALUES
       ('f43guide','zh-CN','fw1','升级前已收录的 FAQ？','Public',${jsonb(legacyFaqAnswer)});
     INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer) VALUES
       ('f43guide','zh-CN',1,'fw1','升级前已收录的 FAQ？','Public',${jsonb(legacyFaqAnswer)});
     UPDATE faq_variants SET editorial_state='approved',approved_revision=1 WHERE faq_id='f43guide';
     INSERT INTO faq_category_assignments(faq_id,category_id) VALUES ('f43guide','fc43');
     INSERT INTO api_definitions(id,project_id,slug,name,description,lifecycle,metadata_version) VALUES
       ('a43legacy','p43','legacy-api','旧版 API','升级演练的示例契约。','active','am1');
     INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,stats,validation,imported_by,byte_size,sha256,created_at) VALUES
       ('a43legacy',1,'1.0.0','3.0.3','yaml',${literal(legacyApiSpec)},'{}','{"state":"valid"}','u43admin',${legacyApiSpec.length},'${hash(legacyApiSpec)}',clock_timestamp());
     INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version) VALUES
       ('s43legacy','p43','org43','legacy-site','u43admin','{"name":"Legacy Help","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"zh-CN","enabledLocales":["zh-CN"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center"}'::jsonb,'sv1');
     INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version) VALUES
       ('s43arch','p43arch','org43','archived-site','u43admin','{"name":"Archived Help","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"zh-CN","enabledLocales":["zh-CN"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center"}'::jsonb,'sv2');
     INSERT INTO site_theme(site_id,overrides,metadata_version) VALUES
       ('s43legacy',${jsonb(legacyOverrides)},'thm43_1');
     INSERT INTO site_sources(site_id,sources,metadata_version) VALUES (
       's43legacy',
       '[{"kind":"space","label":"全部","spaceId":"sp43main","rootNodeId":null,"categoryId":null,"apiDefinitionId":null},
         {"kind":"faq_category","label":"旧版常见问题","spaceId":null,"rootNodeId":null,"categoryId":"fc43","apiDefinitionId":null},
         {"kind":"api_definition","label":"旧版 API","spaceId":null,"rootNodeId":null,"categoryId":null,"apiDefinitionId":"a43legacy"}]'::jsonb,
       'ssv1'
     );
     INSERT INTO site_navigation(site_id,nodes,metadata_version) VALUES (
       's43legacy',
       '[{"kind":"page","nodeId":"n43doc","label":"旧版快速指南","route":"/guide","documentId":"d43guide","children":null}]'::jsonb,
       'snv1'
     );
     COMMIT;`,
  );

  // --- Seed ACTIVATED historical Publication V1 + V2 + old V3 with real
  // artifacts. The old V3 carries NO theme.presetKey/darkTokens/appearance.
  const legacyLocale = { target: "zh-CN", actual: "zh-CN", fallback: false };
  const faqPayloadPath = "faqs/f43guide/r1-zh-CN.json";
  const buildFaqPayload = () => ({
    schema: "faq-payload",
    version: 1,
    projectId: "p43",
    faqId: "f43guide",
    revision: 1,
    locale: legacyLocale,
    question: "升级前已收录的 FAQ？",
    audience: "Public",
    answer: legacyFaqAnswer,
    bindings: { assets: [], snippets: [], documents: [], apis: [] },
    categories: [{ categoryId: "fc43", name: "旧版常见问题", sortOrder: 0 }],
  });
  const faqPayloadBytes = Buffer.from(JSON.stringify(buildFaqPayload()));
  const faqPayloadSha = hash(faqPayloadBytes);

  const legacyDocEntry = (versionTag) => ({
    documentId: "d43guide",
    spaceId: "sp43main",
    revision: 1,
    locale: legacyLocale,
    audience: "Public",
    title: versionTag === 1 ? "旧版快速指南 V1 制品" : "旧版快速指南",
    route: "/zh-CN/legacy-match",
    body:
      versionTag === 3
        ? kdoc(
            heading("b43_guide_h1", 2, "旧版快速指南"),
            paragraph("b43_guide_p1", "升级演练前已随历史快照冻结的正文。"),
            paragraph("b43_guide_v3", "V3 增补章节：旧 V3 快照的独有正文。"),
            codeBlock(
              "b43_guide_code",
              "ts",
              'const legacy = "v1 artifact";\n',
            ),
          )
        : legacyGuideBody,
    bindings: { assets: [], snippets: [], documents: [], apis: [] },
  });
  const legacyFaqEntry = {
    scope: "project",
    projectId: "p43",
    faqId: "f43guide",
    revision: 1,
    locale: legacyLocale,
    audience: "Public",
    title: "升级前已收录的 FAQ？",
    route: "/zh-CN/faq/f43guide",
    payload: {
      path: faqPayloadPath,
      sha256: faqPayloadSha,
      mediaType: "application/json",
    },
  };
  const legacyApiPayloadBytes = Buffer.from(
    JSON.stringify({
      schema: "api-payload",
      version: 1,
      projectId: "p43",
      apiDefinitionId: "a43legacy",
      definitionRevision: 1,
      apiVersion: "1.0.0",
      locale: legacyLocale,
      title: "旧版 API",
      document: {
        openapi: "3.0.3",
        info: { title: "Legacy API", version: "1.0.0" },
        paths: {
          "/ping": {
            get: {
              operationId: "ping",
              summary: "Ping",
              responses: { 204: { description: "No content" } },
            },
          },
        },
      },
    }),
  );
  const legacyApiEntry = {
    scope: "project",
    projectId: "p43",
    apiDefinitionId: "a43legacy",
    definitionRevision: 1,
    apiVersion: "1.0.0",
    locale: legacyLocale,
    audience: "Public",
    title: "旧版 API",
    route: "/zh-CN/api/legacy-api",
    payload: {
      path: "apis/legacy-api/r1-zh-CN.json",
      sha256: hash(legacyApiPayloadBytes),
      mediaType: "application/json",
    },
  };
  const legacyNav = [
    {
      targetLocale: "zh-CN",
      items: [
        {
          kind: "page",
          id: "n43doc",
          label: "旧版快速指南",
          target: { kind: "document", documentId: "d43guide" },
        },
      ],
    },
  ];
  const legacySummary = (docsVisible) => ({
    rawReferences: docsVisible,
    dedupedCandidates: docsVisible,
    visible: docsVisible,
    fallback: 0,
    hidden: 0,
    hiddenMissingLocale: 0,
    hiddenNoApprovedRevision: 0,
    excludedArchivedVariant: 0,
    archivedSpaces: 0,
    navDroppedPages: 0,
    navigationTrees: 1,
    snippets: 0,
    assets: 0,
    faqs: {
      rawReferences: 1,
      dedupedCandidates: 1,
      visible: 1,
      fallback: 0,
      hidden: 0,
      hiddenMissingLocale: 0,
      hiddenNoApprovedRevision: 0,
      excludedArchivedVariant: 0,
      archivedCategories: [],
    },
    apis: {
      rawReferences: 1,
      dedupedCandidates: 1,
      visible: 1,
      fallback: 0,
      hidden: 0,
      hiddenMissingLocale: 0,
      hiddenNoApprovedRevision: 0,
      excludedArchivedVariant: 0,
    },
  });

  const buildHistoricalManifest = (version, publicationId) => {
    const base = {
      schema: "publication",
      version,
      publicationId,
      site: {
        siteId: "s43legacy",
        projectId: "p43",
        name: "Legacy Help",
        access: { mode: "public" },
      },
      theme: { name: "help-center", tokens: legacyThemeTokens },
      locales: {
        default: "zh-CN",
        targets: ["zh-CN"],
        missingTranslation: "hide",
      },
      navigation: legacyNav,
      documents: [legacyDocEntry(version)],
      snippets: [],
      faqs: [legacyFaqEntry],
      apis: [legacyApiEntry],
      assets: [],
      resolution: { hidden: [], archivedSpaces: [] },
    };
    if (version === 1) {
      // V1 requires the (nullable) productVersion slot.
      base.productVersion = null;
    } else if (version === 2) {
      base.productVersion = null;
      base.excerpts = [];
    } else {
      // Old V3: excerpts required, productVersion key must be absent
      // (ValidateV3 rejects even a null slot), and no theme appearance.
      base.excerpts = [];
    }
    return base;
  };

  const seedHistorical = (publicationId, buildId, version) => {
    const manifestObj = buildHistoricalManifest(version, publicationId);
    const manifestBytes = Buffer.from(JSON.stringify(manifestObj));
    const themeBytes = Buffer.from(JSON.stringify(legacyThemeTokens));
    const files = {
      "manifest.json": manifestBytes,
      "effective-theme.json": themeBytes,
      [faqPayloadPath]: faqPayloadBytes,
      "apis/legacy-api/r1-zh-CN.json": legacyApiPayloadBytes,
    };
    const zipBytes = zipArtifact(files);
    const zipSha = hash(zipBytes);
    const objectKey = `p3t043/publications/${buildId}.zip`;
    const faqJson = faqPayloadBytes.toString("utf8").replaceAll("'", "''");
    const apiJson = legacyApiPayloadBytes
      .toString("utf8")
      .replaceAll("'", "''");
    queryDb(
      upgradeDb,
      `BEGIN;
       SELECT set_config('docfabric.actor_id','u43admin',true),
              set_config('docfabric.operation','publication-create',true),
              set_config('docfabric.mutation_id','${mutationId}-${publicationId}',true);
       INSERT INTO publications(id,site_id,project_id,snapshot_no,manifest,effective_theme,summary,created_by,metadata_version)
         VALUES ('${publicationId}','s43legacy','p43',${version},${jsonb(manifestObj)},${jsonb(legacyThemeTokens)},${jsonb(legacySummary(1))},'u43admin','${publicationId}-mv');
       INSERT INTO publication_faq_payloads(publication_id,faq_id,locale,path,sha256,media_type,byte_size,content)
         VALUES ('${publicationId}','f43guide','zh-CN','${faqPayloadPath}','${faqPayloadSha}','application/json',${faqPayloadBytes.length},convert_to('${faqJson}','UTF8'));
       INSERT INTO publication_api_payloads(publication_id,api_definition_id,definition_revision,locale,path,sha256,media_type,byte_size,content)
         VALUES ('${publicationId}','a43legacy',1,'zh-CN','apis/legacy-api/r1-zh-CN.json','${hash(legacyApiPayloadBytes)}','application/json',${legacyApiPayloadBytes.length},convert_to('${apiJson}','UTF8'));
       INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version,state,history,warnings)
         VALUES ('${buildId}','${publicationId}','s43legacy','p43','u43admin','${buildId}-mv','queued','[]','[]');
       UPDATE publication_builds SET state='resolving' WHERE id='${buildId}';
       UPDATE publication_builds SET state='validating' WHERE id='${buildId}';
       UPDATE publication_builds SET state='building' WHERE id='${buildId}';
       COMMIT;`,
    );
    return { zipBytes, zipSha, objectKey, buildId, version, publicationId };
  };
  const hist1 = seedHistorical("pub43_v1", "bld43_v1", 1);
  const hist2 = seedHistorical("pub43_v2", "bld43_v2", 2);
  const hist3 = seedHistorical("pub43_v3", "bld43_v3", 3);

  await s3EnsureBucket({
    endpoint: object.endpoint,
    accessKey: object.accessKey,
    secretKey: object.secretKey,
    bucket: "docfabric-p3t043",
  });
  for (const seeded of [hist1, hist2, hist3]) {
    await s3Put({
      endpoint: object.endpoint,
      accessKey: object.accessKey,
      secretKey: object.secretKey,
      bucket: "docfabric-p3t043",
      key: seeded.objectKey,
      body: seeded.zipBytes,
      contentType: "application/zip",
    });
    queryDb(
      upgradeDb,
      `INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type)
         VALUES ('${seeded.buildId}','${seeded.objectKey}','${seeded.zipSha}',${seeded.zipBytes.length},'application/zip');
       UPDATE publication_builds SET state='succeeded' WHERE id='${seeded.buildId}';`,
    );
  }
  // Replay the true historical activation sequence V1 -> V2 -> V3.
  queryDb(
    upgradeDb,
    `UPDATE sites SET current_publication_id='pub43_v1' WHERE id='s43legacy';
     INSERT INTO site_activation_heads(site_id,build_id,metadata_version) VALUES ('s43legacy','bld43_v1','sah1');
     INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,previous_publication_id,previous_build_id,mode,activated_by,metadata_version)
       VALUES ('act43_v1','s43legacy','p43','pub43_v1','bld43_v1',NULL,NULL,'explicit','u43admin','act1');
     UPDATE sites SET current_publication_id='pub43_v2' WHERE id='s43legacy';
     UPDATE site_activation_heads SET build_id='bld43_v2',metadata_version='sah2' WHERE site_id='s43legacy';
     INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,previous_publication_id,previous_build_id,mode,activated_by,metadata_version)
       VALUES ('act43_v2','s43legacy','p43','pub43_v2','bld43_v2','pub43_v1','bld43_v1','explicit','u43admin','act2');
     UPDATE sites SET current_publication_id='pub43_v3' WHERE id='s43legacy';
     UPDATE site_activation_heads SET build_id='bld43_v3',metadata_version='sah3' WHERE site_id='s43legacy';
     INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,previous_publication_id,previous_build_id,mode,activated_by,metadata_version)
       VALUES ('act43_v3','s43legacy','p43','pub43_v3','bld43_v3','pub43_v2','bld43_v2','explicit','u43admin','act3');`,
  );
  markPass(
    "seeded legacy 0060 state: 8-token site_theme row, approved documents/FAQ/API revisions, historical ACTIVATED Publication V1 + V2 + old V3 (no theme.appearance) with real storage artifacts and a replayed activation chain",
  );

  // --- Capture byte-level baselines, apply 0061, replay idempotently.
  const baselines = {
    manifestV1: query(
      "SELECT manifest::text FROM publications WHERE id='pub43_v1'",
    ),
    manifestV2: query(
      "SELECT manifest::text FROM publications WHERE id='pub43_v2'",
    ),
    manifestV3: query(
      "SELECT manifest::text FROM publications WHERE id='pub43_v3'",
    ),
    overrides: query(
      "SELECT overrides::text FROM site_theme WHERE site_id='s43legacy'",
    ),
    draft: query("SELECT draft::text FROM sites WHERE id='s43legacy'"),
    faqPayload: query(
      `SELECT encode(content,'hex') FROM publication_faq_payloads WHERE publication_id='pub43_v3' AND path='${faqPayloadPath}'`,
    ),
    revisionsDigest: query(
      "SELECT md5(string_agg(document_id||locale||revision_no||title||body::text, '|' ORDER BY document_id,locale,revision_no)) FROM document_revisions",
    ),
    auditRows: query("SELECT count(*) FROM core_change_audit"),
    outboxCount: query("SELECT count(*) FROM outbox_events"),
    activations: query(
      "SELECT count(*) FROM publication_activations WHERE site_id='s43legacy'",
    ),
  };

  for (let replay = 0; replay < 2; replay++) {
    psql(upgradeDb, migrationSQL(allMigrations));
  }
  assert.equal(query("SELECT max(version) FROM schema_migrations"), "61");
  assert.equal(query("SELECT count(*) FROM schema_migrations"), "61");
  assert.equal(
    query("SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
    "125",
  );
  assert.equal(
    query(
      "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
    ),
    "42",
  );
  assert.equal(
    query(
      `SELECT (overrides::text = '${baselines.overrides.replaceAll("'", "''")}')
          AND (appearance = '{}'::jsonb)
          AND (metadata_version = 'thm43_1')
        FROM site_theme WHERE site_id='s43legacy'`,
    ),
    "t",
    "the existing site_theme row must keep its overrides byte-identical and gain appearance='{}'",
  );
  assert.equal(
    query("SELECT draft::text FROM sites WHERE id='s43legacy'"),
    baselines.draft,
    "the site draft must survive untouched",
  );
  assert.equal(
    query("SELECT manifest::text FROM publications WHERE id='pub43_v1'"),
    baselines.manifestV1,
    "historical V1 manifest must survive 0061 byte-for-byte",
  );
  assert.equal(
    query("SELECT manifest::text FROM publications WHERE id='pub43_v2'"),
    baselines.manifestV2,
    "historical V2 manifest must survive 0061 byte-for-byte",
  );
  assert.equal(
    query("SELECT manifest::text FROM publications WHERE id='pub43_v3'"),
    baselines.manifestV3,
    "historical old-V3 manifest must survive 0061 byte-for-byte",
  );
  assert.equal(
    query(
      `SELECT encode(content,'hex') FROM publication_faq_payloads WHERE publication_id='pub43_v3' AND path='${faqPayloadPath}'`,
    ),
    baselines.faqPayload,
  );
  assert.equal(
    query(
      "SELECT md5(string_agg(document_id||locale||revision_no||title||body::text, '|' ORDER BY document_id,locale,revision_no)) FROM document_revisions",
    ),
    baselines.revisionsDigest,
  );
  assert.equal(
    query("SELECT count(*) FROM core_change_audit"),
    baselines.auditRows,
  );
  assert.equal(
    query("SELECT count(*) FROM outbox_events"),
    baselines.outboxCount,
    "the migration must not synthesize outbox events",
  );
  assert.equal(
    query(
      "SELECT count(*) FROM publication_activations WHERE site_id='s43legacy'",
    ),
    baselines.activations,
    "the activation chain must stay intact",
  );
  assert.equal(
    query(
      "SELECT build_id FROM site_activation_heads WHERE site_id='s43legacy'",
    ),
    "bld43_v3",
  );
  // Post-upgrade trigger enforcement on the upgraded database.
  expectError(
    upgradeDb,
    `UPDATE site_theme SET appearance='{"colorMode":"neon"}'::jsonb WHERE site_id='s43legacy';`,
    /Invalid Site appearance colorMode/,
  );
  expectError(
    upgradeDb,
    `UPDATE site_theme SET appearance='{"evil":"1"}'::jsonb WHERE site_id='s43legacy';`,
    /closed set/,
  );
  queryDb(
    upgradeDb,
    `UPDATE site_theme SET appearance='{"colorMode":"system"}'::jsonb WHERE site_id='s43legacy';`,
  );
  queryDb(
    upgradeDb,
    `UPDATE site_theme SET appearance='{}'::jsonb WHERE site_id='s43legacy';`,
  );
  assert.equal(
    query("SELECT appearance FROM site_theme WHERE site_id='s43legacy'"),
    "{}",
  );
  report.details.upgradeDrill = {
    db: upgradeDb,
    tablesAfter: 125,
    triggersAfter: 42,
    manifestsPreserved: true,
    siteThemePreserved: true,
    auditRowsPreserved: baselines.auditRows,
    activationsPreserved: baselines.activations,
  };
  markPass(
    "0060 -> 0061 lossless upgrade: 61 migrations / 125 tables / 42 triggers, site_theme overrides byte-identical + appearance='{}', V1/V2/old-V3 manifests & FAQ payload & revisions byte-identical, activation chain intact, zero synthetic events, closed-set trigger enforced post-upgrade, idempotent replay",
  );

  /* =====================================================================
   * MODULE C: Real stack (Core + Worker + Renderer + Admin) on the
   * upgraded database; historical V3 keeps serving + rollback regression
   * =================================================================== */
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: docker(["port", pg, "5432/tcp"]).split(":").at(-1),
    PGUSER: "postgres",
    PGDATABASE: upgradeDb,
    PGSSLMODE: "disable",
    ...object.env,
    DOCFABRIC_S3_BUCKET: "docfabric-p3t043",
    DOCFABRIC_S3_PREFIX: "p3t043/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
    DOCFABRIC_RENDERER_PUBLIC_URL: "",
    DOCFABRIC_RENDERER_INTERNAL_URL: "",
    DOCFABRIC_RENDERER_ROUTING_MODE: "path",
    DOCFABRIC_RENDERER_SECRET: "",
    DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
  };

  rendererPort = await freePort();
  const corePort = await freePort();
  const adminPort = await freePort();
  base = coreBase(corePort);
  rendererBase = `http://127.0.0.1:${rendererPort}`;
  adminBase = `http://127.0.0.1:${adminPort}`;
  rendererSecret = "p3t043-e2e-secret-" + randomHex(8);
  env.DOCFABRIC_RENDERER_PUBLIC_URL = rendererBase;
  env.DOCFABRIC_RENDERER_INTERNAL_URL = rendererBase;
  env.DOCFABRIC_RENDERER_SECRET = rendererSecret;

  adminToken = "p3t043-admin-" + randomHex(24);
  editorToken = "p3t043-editor-" + randomHex(24);
  queryDb(
    upgradeDb,
    `INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES
       ('${hash(adminToken)}','u43admin',clock_timestamp()+interval '1 day'),
       ('${hash(editorToken)}','u43editor',clock_timestamp()+interval '1 day');`,
  );

  startProcess("core", coreBin, [], {
    cwd: path.join(root, "backend"),
    env: { ...env, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}` },
  });
  await waitFor(
    "core ready",
    async () => {
      try {
        return (await fetch(`${base}/readyz`)).ok;
      } catch {
        return false;
      }
    },
    60000,
    150,
  );
  startProcess("worker", workerBin, [], {
    cwd: path.join(root, "backend"),
    env,
  });

  // Browser-login local members through the real Core API
  const adminMember = await ok(
    adminToken,
    "POST",
    "/organizations/org43/members",
    {
      email: "browser-admin@t043.test",
      displayName: "T43 Browser Admin",
      initialPassword: "t043-admin-password",
      role: "administrator",
    },
  );
  const restrictedMember = await ok(
    adminToken,
    "POST",
    "/organizations/org43/members",
    {
      email: "browser-restricted@t043.test",
      displayName: "T43 Restricted Reader",
      initialPassword: "t043-restricted-password",
      role: "viewer",
    },
  );
  queryDb(
    upgradeDb,
    `UPDATE users SET must_change_password=false
       WHERE id IN (${literal(adminMember.body.userId)}, ${literal(restrictedMember.body.userId)});
     INSERT INTO project_memberships(project_id,user_id,role) VALUES
       ('p43',${literal(adminMember.body.userId)},'administrator'),
       ('p43',${literal(restrictedMember.body.userId)},'viewer'),
       ('p43arch',${literal(adminMember.body.userId)},'administrator');
     INSERT INTO space_role_grants(space_id,user_id,role) VALUES
       ('sp43priv',${literal(restrictedMember.body.userId)},'viewer');`,
  );

  // The SQL-seeded legacy Site predates the bootstrap runtime backfill;
  // replay the managed_default entrypoint projection (path mode).
  const rendererHost = new URL(rendererBase).host;
  queryDb(
    upgradeDb,
    `INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,renderer_url,priority,verified,is_primary,state,verified_at,metadata_version)
     SELECT 'ept43legacy','s43legacy',r.id,'managed_default','http','${rendererHost}','/s/legacy-site',NULL,0,true,true,'active',clock_timestamp(),'ept43mv'
       FROM site_runtimes r
      WHERE r.organization_id='org43' AND r.is_bootstrap = true
      ORDER BY r.id COLLATE "C" LIMIT 1;`,
  );
  assert.equal(
    query(
      "SELECT count(*) FROM site_entrypoints WHERE site_id='s43legacy' AND kind='managed_default' AND state='active' AND verified=true",
    ),
    "1",
  );

  const embeddedAdmin = await fetchText(`${base}/admin/`);
  assert.equal(embeddedAdmin.status, 200);
  markPass(
    "real Core Server, Outbox Worker started against the upgraded 0061 database; embedded Admin console answers via /admin/",
  );

  // Build & start the single multi-site renderer (never restarted below)
  command("pnpm", ["--dir", "apps/site-renderer", "build"], {
    cwd: root,
    env: {
      ...process.env,
      PATH: basePathEnv,
      DOCFABRIC_CORE_URL: `${base}/api/v1`,
      DOCFABRIC_RENDERER_SECRET: rendererSecret,
      DOCFABRIC_RENDERER_CACHE_DIR: path.join(temp, "renderer-cache"),
      DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
    },
  });
  startProcess("renderer", process.execPath, ["dist/server/entry.mjs"], {
    cwd: path.join(root, "apps/site-renderer"),
    env: {
      ...env,
      HOST: "127.0.0.1",
      PORT: String(rendererPort),
      DOCFABRIC_CORE_URL: `${base}/api/v1`,
      DOCFABRIC_RENDERER_SECRET: rendererSecret,
      DOCFABRIC_RENDERER_CACHE_DIR: path.join(temp, "renderer-cache"),
      DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
    },
  });
  await waitFor(
    "renderer ready",
    async () => {
      try {
        return (await fetch(`${rendererBase}/_healthz`)).ok;
      } catch {
        return false;
      }
    },
    60000,
    100,
  );

  const adminDist = path.join(root, "apps/admin-web/dist");
  const adminServer = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname.startsWith("/api/")) {
      const upstream = http.request(
        {
          host: "127.0.0.1",
          port: corePort,
          method: request.method,
          path: request.url,
          headers: { ...request.headers },
        },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        },
      );
      upstream.on("error", () => {
        response.writeHead(502, { "cache-control": "no-store" });
        response.end();
      });
      request.pipe(upstream);
      return;
    }
    let file = path.join(adminDist, decodeURIComponent(url.pathname));
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(adminDist, "index.html");
    }
    const type =
      {
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".svg": "image/svg+xml",
        ".woff2": "font/woff2",
        ".png": "image/png",
      }[path.extname(file)] ?? "application/octet-stream";
    response.writeHead(200, {
      "content-type": type,
      "cache-control": "no-store",
    });
    fs.createReadStream(file).pipe(response);
  });
  adminServer.listen(adminPort, "127.0.0.1");
  await once(adminServer, "listening");
  servers.push(adminServer);
  markPass(
    "single multi-site Renderer (2s resolve TTL) and production Admin proxy started; renderer will NOT be restarted for the rest of the run",
  );

  // --- Historical old-V3 site: live, readable, template derived by name
  siteSlug.s43legacy = (
    await ok(adminToken, "GET", "/sites/s43legacy")
  ).body.slug;
  const legacyHead = await ok(
    editorToken,
    "GET",
    "/public/sites/s43legacy/publication",
  );
  assert.equal(legacyHead.body.manifest.version, 3);
  assert.equal("appearance" in legacyHead.body.manifest.theme, false);
  assert.equal("presetKey" in legacyHead.body.manifest.theme, false);
  assert.equal("darkTokens" in legacyHead.body.manifest.theme, false);
  const legacyDocRoute = legacyHead.body.manifest.documents[0].route;
  const legacyPage = await waitReader(
    "s43legacy",
    legacyDocRoute,
    "V3 增补章节",
    "historical old-V3 site serves through the real renderer on the upgraded database",
  );
  assert.equal(
    /data-template="help-center"/.test(legacyPage.text),
    true,
    "renderer must derive the default appearance from manifest.theme.name for an old V3 snapshot",
  );
  const healthV3 = await ok(
    adminToken,
    "GET",
    "/sites/s43legacy/publications/pub43_v3/health",
  );
  assert.equal(healthV3.body.status, "healthy");
  markPass(
    "historical old-V3 (no theme.appearance) keeps serving with derived help-center appearance and healthy artifacts on the upgraded database",
  );

  // --- Rollback regression V3 -> V2 -> V1 -> V3 with immutability checks
  const shaBefore = {
    v1: query(
      "SELECT sha256 FROM publication_build_artifacts WHERE build_id='bld43_v1'",
    ),
    v2: query(
      "SELECT sha256 FROM publication_build_artifacts WHERE build_id='bld43_v2'",
    ),
    v3: query(
      "SELECT sha256 FROM publication_build_artifacts WHERE build_id='bld43_v3'",
    ),
  };
  const buildCountBefore = query(
    "SELECT count(*) FROM publication_builds WHERE site_id='s43legacy'",
  );
  await rollbackBuild(adminToken, "s43legacy", "bld43_v2");
  const rbV2 = await waitHead(editorToken, "s43legacy", "pub43_v2", 2);
  const rbV2Page = await waitReader(
    "s43legacy",
    rbV2.body.manifest.documents[0].route,
    "旧版快速指南",
    "rollback to historical V2 serves the exact V2 artifact",
  );
  assert.equal(rbV2Page.text.includes("V3 增补章节"), false);
  assert.equal(
    /data-template="help-center"/.test(rbV2Page.text),
    true,
    "historical V2 also derives the default appearance",
  );
  await rollbackBuild(adminToken, "s43legacy", "bld43_v1");
  const rbV1 = await waitHead(editorToken, "s43legacy", "pub43_v1", 1);
  await waitReader(
    "s43legacy",
    rbV1.body.manifest.documents[0].route,
    "旧版快速指南 V1 制品",
    "rollback to historical V1 serves the exact V1 artifact",
  );
  await rollbackBuild(adminToken, "s43legacy", "bld43_v3");
  await waitHead(editorToken, "s43legacy", "pub43_v3", 3);
  assert.equal(
    query("SELECT count(*) FROM publication_builds WHERE site_id='s43legacy'"),
    buildCountBefore,
    "rollback must not create new builds",
  );
  assert.equal(
    query(
      "SELECT sha256 FROM publication_build_artifacts WHERE build_id='bld43_v1'",
    ),
    shaBefore.v1,
  );
  assert.equal(
    query(
      "SELECT sha256 FROM publication_build_artifacts WHERE build_id='bld43_v2'",
    ),
    shaBefore.v2,
  );
  assert.equal(
    query(
      "SELECT sha256 FROM publication_build_artifacts WHERE build_id='bld43_v3'",
    ),
    shaBefore.v3,
  );
  assert.equal(
    query("SELECT manifest::text FROM publications WHERE id='pub43_v1'"),
    baselines.manifestV1,
  );
  assert.equal(
    query("SELECT manifest::text FROM publications WHERE id='pub43_v3'"),
    baselines.manifestV3,
  );
  markPass(
    "historical V3 -> V2 -> V1 -> V3 rollback regression on the upgraded DB: every head re-serves its immutable artifact (V1 title distinct, V3 增补章节 only in V3), artifact SHA and manifests byte-identical, zero new builds",
  );

  /* =====================================================================
   * MODULE D: Content + 5 template Sites built & activated live; Admin UI
   * configures the help-center site; Logo v2 freeze; archived 409
   * =================================================================== */
  // Real PNG bytes for Logo/Favicon/inline images (valid 48x24 RGB PNG).
  const PNG_BRAND = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAADAAAAAYCAIAAAAzn+mLAAAAMUlEQVR4nO3OMREAMAgEMGSx476q6oJnyF0EpKbfKRUfCAkJCaUHQkJCQumBkJDQsg9ihLbMz00FqgAAAABJRU5ErkJggg==",
    "base64",
  );
  const logoAssetId = await uploadAsset(
    "p43",
    "brand-logo.png",
    "AirPLM 品牌标识",
    "image/png",
    PNG_BRAND,
  );
  const faviconAssetId = await uploadAsset(
    "p43",
    "brand-favicon.png",
    "AirPLM 站点图标",
    "image/png",
    PNG_BRAND,
  );
  const docImageAssetId = await uploadAsset(
    "p43",
    "architecture.png",
    "部署架构示意图",
    "image/png",
    PNG_BRAND,
  );
  await waitFor(
    "worker image inspection for AssetPicker",
    async () => {
      const res = await ok(
        adminToken,
        "GET",
        "/projects/p43/assets/query?canInsertImage=true",
      );
      return (res.body.items?.length ?? 0) >= 3;
    },
    30000,
    150,
  );
  markPass(
    "uploaded Logo/Favicon/inline image assets and Worker inspected them",
  );

  // Live documents shared by all matrix sites (parent/child/grandchild + leafs)
  const tocDocBody = kdoc(
    paragraph(
      "p43_intro",
      "本指南演示目录联动、代码高亮、图片灯箱与折叠文档树。",
    ),
    heading("p43_h_arch", 2, "架构总览"),
    paragraph(
      "p43_arch_1",
      "平台由管理端、知识内核与站点渲染器三部分组成，各自独立部署。",
    ),
    paragraph(
      "p43_arch_2",
      "渲染器按发布物快照逐字节物化资源，并在激活头切换时即时刷新。",
    ),
    paragraph(
      "p43_arch_3",
      "管理端保存的只是站点草稿，只有显式触发快照构建并激活后，线上读者站才会切换。",
    ),
    paragraph(
      "p43_arch_4",
      "历史 V1/V2/V3 快照保持 100% 可读，并支持逐字节复用制品回滚。",
    ),
    image("p43_img_arch", docImageAssetId, "部署架构示意图"),
    heading("p43_h_deploy", 2, "部署步骤"),
    paragraph(
      "p43_deploy_1",
      "首先配置站点渲染器运行时与平台默认地址，然后绑定入口。",
    ),
    heading("p43_h_deploy_check", 3, "部署检查清单"),
    paragraph(
      "p43_deploy_2",
      "确认入口验证状态、渲染器健康探针与平台地址解析全部通过。",
    ),
    paragraph(
      "p43_deploy_3",
      "平台地址由系统自动派生，受管入口始终保持唯一 active 登记并持续服务流量。",
    ),
    paragraph(
      "p43_deploy_4",
      "自定义域名与外部入口需要显式验证后才能成为主入口。",
    ),
    paragraph(
      "p43_deploy_5",
      "构建与激活是两个独立步骤，可选的自动激活仅在事前勾选且无告警时发生。",
    ),
    heading("p43_h_ops", 2, "运维与回滚"),
    paragraph(
      "p43_ops_1",
      "回滚会复用历史成功制品，不触发新的构建，也不改写任何快照字节。",
    ),
    paragraph(
      "p43_ops_2",
      "制品按精确 SHA-256 校验物化，激活头切换时渲染器保持不中断。",
    ),
    paragraph(
      "p43_ops_3",
      "素材替换产生新版本，既有发布物固定旧版本字节，绝不追写。",
    ),
    codeBlock(
      "p43_code_deploy",
      "bash",
      "# 拉起渲染器并验证健康探针\ndocker compose up -d renderer\ncurl -fsS http://127.0.0.1:8080/_healthz\n",
    ),
    heading("p43_h_wrap", 2, "小结"),
    paragraph("p43_wrap_1", "以上覆盖了从配置到发布再到回滚的完整闭环。"),
    paragraph(
      "p43_wrap_2",
      "阅读体验演示还包括目录联动、锚点复制、图片灯箱与代码高亮。",
    ),
  );
  const guideBody = kdoc(
    paragraph(
      "p43_guide_intro",
      "产品快速指南：从空间结构到站点发布的完整路径。",
    ),
    heading("p43_gh_1", 2, "空间与文档树"),
    paragraph(
      "p43_gh_1a",
      "空间内通过文件夹组织文档，站点导航可引用任意子树。",
    ),
    heading("p43_gh_2", 2, "批准与发布"),
    paragraph(
      "p43_gh_2a",
      "只有批准修订才会进入发布解析漏斗，快照构建冻结精确修订。",
    ),
  );
  const childBody = kdoc(
    paragraph("p43_child_intro", "进阶配置指南：外观、导航与来源的组合。"),
    heading("p43_ch_1", 2, "受控外观"),
    paragraph(
      "p43_ch_1a",
      "站点外观是封闭配置对象，禁止任何自定义 CSS 或脚本注入。",
    ),
  );
  const grandBody = kdoc(
    paragraph("p43_grand_intro", "高级调试手册：诊断与快照完整性。"),
    heading("p43_gr_h", 2, "快照诊断"),
    paragraph("p43_gr_1", "发布详情页提供引用诊断与构建告警的只读视图。"),
  );
  const checklistBody = kdoc(
    paragraph(
      "p43_ck_1",
      "发布前请核对来源解析、导航与 FAQ/API 入口的动态显隐。",
    ),
  );
  const glossaryBody = kdoc(
    paragraph("p43_gl_1", "术语表：发布物、激活头、平台地址与受限站点访问。"),
  );

  const guide = await createDoc("sp43main", "产品快速指南", guideBody);
  const child = await createDoc("sp43main", "进阶配置指南", childBody, {
    parentNodeId: guide.nodeId,
  });
  const grand = await createDoc("sp43main", "高级调试手册", grandBody, {
    parentNodeId: child.nodeId,
  });
  const tocDoc = await createDoc("sp43main", "阅读体验演示", tocDocBody);
  const checklist = await createDoc("sp43main", "发布清单", checklistBody);
  const glossary = await createDoc("sp43main", "术语表", glossaryBody);
  const secretDoc = await createDoc(
    "sp43priv",
    "机密受限指南",
    legacySecretBody,
  );
  const faqCategory = await ok(
    adminToken,
    "POST",
    "/projects/p43/faq-categories",
    { name: "常见问题" },
  );
  await createFaq(
    "p43",
    "如何切换站点模板？",
    kdoc(
      paragraph(
        "p43_faq1_a",
        "在管理端「主题与模板」页签选择模板卡片并保存草稿。",
      ),
    ),
    faqCategory.body.categoryId,
  );
  await createFaq(
    "p43",
    "替换 Logo 会影响已发布站点吗？",
    kdoc(
      paragraph(
        "p43_faq2_a",
        "不会。已构建发布物冻结精确素材版本，替换只影响后续快照。",
      ),
    ),
    faqCategory.body.categoryId,
  );
  await createFaq(
    "p43",
    "受限站点如何访问？",
    kdoc(
      paragraph(
        "p43_faq3_a",
        "受限站点复用项目级授权，未登录读者只会看到通用 401 页。",
      ),
    ),
    faqCategory.body.categoryId,
  );
  const apiDocument = `openapi: 3.0.3
info:
  title: AirPLM Platform API
  version: 1.0.0
paths:
  /users:
    get:
      operationId: listUsers
      summary: 列出用户
      responses:
        "200":
          description: 用户列表
`;
  const apiDef = await ok(adminToken, "POST", "/projects/p43/api-definitions", {
    slug: "platform-api",
    name: "平台 API",
    description: "站点模板联合验收使用的示例契约。",
  });
  const apiRevision = await ok(
    adminToken,
    "POST",
    `/api-definitions/${apiDef.body.apiDefinitionId}/revisions`,
    { document: apiDocument },
  );
  assert.ok(
    ["valid", "warning"].includes(apiRevision.body.validation.state),
    `API revision validation ${apiRevision.body.validation.state}`,
  );
  markPass(
    "created shared live content via real API: 3-level doc tree + leafs, restricted-space doc, FAQ category + 3 approved FAQs, API definition revision",
  );

  // Navigation template shared by matrix sites
  const navNodes = (docs) => [
    {
      nodeId: "grp43core",
      kind: "group",
      label: "产品指南",
      route: "/core",
      documentId: null,
      spaceId: null,
      rootNodeId: null,
      children: [
        {
          nodeId: "pg43guide",
          kind: "page",
          label: "产品快速指南",
          route: "/quick-start",
          documentId: docs.guide,
          spaceId: null,
          rootNodeId: null,
          children: [
            {
              nodeId: "pg43child",
              kind: "page",
              label: "进阶配置指南",
              route: "/advanced",
              documentId: docs.child,
              spaceId: null,
              rootNodeId: null,
              children: [
                {
                  nodeId: "pg43grand",
                  kind: "page",
                  label: "高级调试手册",
                  route: "/debug",
                  documentId: docs.grand,
                  spaceId: null,
                  rootNodeId: null,
                  children: [],
                },
              ],
            },
          ],
        },
        {
          nodeId: "pg43toc",
          kind: "page",
          label: "阅读体验演示",
          route: "/reading-experience",
          documentId: docs.toc,
          spaceId: null,
          rootNodeId: null,
          children: [],
        },
      ],
    },
    {
      nodeId: "grp43ref",
      kind: "group",
      label: "资源",
      route: "/resources",
      documentId: null,
      spaceId: null,
      rootNodeId: null,
      children: [
        {
          nodeId: "pg43checklist",
          kind: "page",
          label: "发布清单",
          route: "/checklist",
          documentId: docs.checklist,
          spaceId: null,
          rootNodeId: null,
          children: [],
        },
        {
          nodeId: "pg43glossary",
          kind: "page",
          label: "术语表",
          route: "/glossary",
          documentId: docs.glossary,
          spaceId: null,
          rootNodeId: null,
          children: [],
        },
      ],
    },
  ];
  const fullSources = [
    {
      kind: "space",
      label: "产品指南空间",
      spaceId: "sp43main",
      rootNodeId: null,
      categoryId: null,
      apiDefinitionId: null,
    },
    {
      kind: "faq_category",
      label: "常见问题",
      spaceId: null,
      rootNodeId: null,
      categoryId: faqCategory.body.categoryId,
      apiDefinitionId: null,
    },
    {
      kind: "api_definition",
      label: "平台 API",
      spaceId: null,
      rootNodeId: null,
      categoryId: null,
      apiDefinitionId: apiDef.body.apiDefinitionId,
    },
  ];
  const docs = {
    guide: guide.documentId,
    child: child.documentId,
    grand: grand.documentId,
    toc: tocDoc.documentId,
    checklist: checklist.documentId,
    glossary: glossary.documentId,
  };

  // Create the 5 template sites + degradation site via API (Core assigns ids)
  const templateSites = {};
  const templateSpecs = [
    ["help-center", "AirPLM 帮助中心"],
    ["developer-portal", "AirPLM 开发者门户"],
    ["internal-knowledge", "AirPLM 内部知识库"],
    ["partner-portal", "AirPLM 合作伙伴门户"],
    ["blank", "AirPLM 极简手册"],
  ];
  for (const [template, name] of templateSpecs) {
    const created = await ok(adminToken, "POST", "/projects/p43/sites", {
      name,
      template,
      ownerUserId: adminMember.body.userId,
    });
    const siteId = created.body.siteId;
    assert.ok(siteId, `site ${template} created`);
    await configureSite(adminToken, siteId, {
      name,
      // internal-knowledge / partner-portal Sites are created restricted by
      // default (sensible product semantics); the public rendering matrix
      // needs them explicit public, restricted behavior is covered by the
      // dedicated restricted Site below.
      accessMode: "public",
      sources: fullSources,
    });
    await putNavigation(adminToken, siteId, navNodes(docs));
    templateSites[template] = siteId;
  }
  // blank resolves its recommended homeMode=first-doc from the preset spec
  // (no site_theme row yet) — the live check below proves the derivation.
  const blankResolution = await ok(
    adminToken,
    "GET",
    `/sites/${templateSites.blank}/theme/resolution-v2`,
  );
  assert.equal(blankResolution.body.appearance?.homeMode, "first-doc");
  // Degradation site: space-only sources (no FAQ / no API)
  const degradeCreated = await ok(adminToken, "POST", "/projects/p43/sites", {
    name: "AirPLM 纯文档站",
    template: "help-center",
    ownerUserId: adminMember.body.userId,
  });
  const degradeSiteId = degradeCreated.body.siteId;
  await configureSite(adminToken, degradeSiteId, {
    name: "AirPLM 纯文档站",
    sources: [fullSources[0]],
  });
  await putNavigation(adminToken, degradeSiteId, navNodes(docs));
  templateSites.degrade = degradeSiteId;

  // --- Admin UI configures the help-center site end-to-end
  const browser_ = await chromium.launch({ headless: true });
  browser = browser_;
  const adminContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const adminPage = await adminContext.newPage();
  const adminErrors = watchPage(adminPage);
  await loginAdminUi(
    adminPage,
    "browser-admin@t043.test",
    "t043-admin-password",
  );

  const helpSiteId = templateSites["help-center"];
  const themeTabUrl = `${adminBase}/#/project/p43/sites?siteId=${helpSiteId}&siteTab=theme`;
  await adminPage.goto(themeTabUrl);
  await adminPage.waitForSelector('[data-testid="site-theme-tab"]', {
    timeout: 20000,
  });
  markPass("Admin UI logged in and opened the「主题与模板」tab via deep link");

  // Settings tab: naked themePreset input removed
  const siteTabsNav = adminPage.getByRole("navigation", { name: "站点页面" });
  await siteTabsNav.getByRole("button", { name: "设置" }).click();
  await adminPage.getByTestId("settings-readonly-template").waitFor();
  assert.equal(await adminPage.locator("#site-theme-preset").count(), 0);
  markPass(
    "「设置」tab exposes no naked themePreset input (read-only badge + jump)",
  );

  // Seed an override so switching templates raises the retain/reset modal
  const seededTheme = await getTheme(adminToken, helpSiteId);
  await putTheme(
    adminToken,
    helpSiteId,
    {
      presetKey: "help-center",
      overrides: { ...legacyOverrides },
      appearance: seededTheme.body.appearance ?? {},
    },
    seededTheme.etag,
  );
  // The SPA keeps the previously mounted tab when only the siteTab query
  // changes inside the same hash route; force a full reload to re-read it.
  await adminPage.goto(themeTabUrl);
  await adminPage.reload({ waitUntil: "domcontentloaded" });
  await adminPage.waitForSelector('[data-testid="site-theme-tab"]', {
    timeout: 30000,
  });
  await adminPage.getByTestId("template-card-developer-portal").click();
  await adminPage.getByText("切换模板并处理现有自定义配色").waitFor();
  await adminPage.getByRole("button", { name: "重置为新模板默认色板" }).click();
  assert.equal(
    await adminPage
      .locator('[data-preview-template="developer-portal"]')
      .count(),
    1,
  );
  await adminPage.waitForSelector(
    '[data-testid="appearance-cli-command-field"]',
  );
  markPass(
    "template switch with overrides > 0 shows the Retain/Reset modal; Reset clears colors and reveals the developer-portal CLI field",
  );

  // Controlled appearance: dark default, announcement, header link, footer
  await adminPage
    .getByRole("group", { name: "默认明暗模式" })
    .getByRole("button", { name: "深色" })
    .click();
  await adminPage.fill("#appearance-hero-cli", "npx @docfabric/cli dev");
  await adminPage.fill("#appearance-brand-subtitle", "开发者首选文档门户");
  await adminPage.locator("#appearance-announcement-enabled").click();
  await adminPage.fill("#appearance-announcement-text", "站点模板系统已上线");
  await adminPage.fill("#appearance-announcement-link-label", "查看公告");
  await adminPage.fill("#appearance-announcement-link-url", "/zh-CN/checklist");
  await adminPage.getByRole("button", { name: "添加外链" }).click();
  await adminPage.getByLabel("顶栏外链 1 名称").fill("状态页");
  await adminPage
    .getByLabel("顶栏外链 1 地址")
    .fill("https://status.example.com");
  // The footer is opt-in now: enable it before editing its content.
  await adminPage.locator("#appearance-footer-enabled").click();
  await adminPage.fill(
    "#appearance-footer-copyright",
    "© 2026 AirPLM 联合验收",
  );
  await adminPage.getByRole("button", { name: "添加链接组" }).click();
  await adminPage.getByLabel("页脚列 1 标题").fill("资源");

  // Logo + Favicon via AssetPickerModal (select the exact asset, then confirm)
  const pickAsset = async (assetName, slot) => {
    await slot.getByRole("button", { name: "选择素材" }).click();
    await adminPage.waitForSelector("[data-asset-picker-item]", {
      timeout: 15000,
    });
    await adminPage
      .locator("[data-asset-picker-item]")
      .filter({ hasText: assetName })
      .first()
      .click();
    await adminPage.getByRole("button", { name: "使用此素材" }).click();
    await slot.getByText(assetName).waitFor({ timeout: 10000 });
  };
  const logoSlot = adminPage.getByTestId("appearance-asset-logoAssetId");
  await pickAsset("brand-logo.png", logoSlot);
  const faviconSlot = adminPage.getByTestId("appearance-asset-faviconAssetId");
  await pickAsset("brand-favicon.png", faviconSlot);
  markPass("AssetPickerModal bound project Logo and Favicon assets");

  await adminPage.getByRole("button", { name: "保存主题与模板" }).click();
  await adminPage.getByText(/主题与模板草稿已保存/).waitFor({ timeout: 15000 });
  markPass("saved template + appearance + Logo/Favicon via PUT /theme");

  // 412 conflict: server-side write then local save keeps inputs
  const conflictTheme = await getTheme(adminToken, helpSiteId);
  await putTheme(
    adminToken,
    helpSiteId,
    {
      presetKey: "developer-portal",
      overrides: conflictTheme.body.overrides ?? {},
      appearance: conflictTheme.body.appearance ?? {},
    },
    conflictTheme.etag,
  );
  await adminPage.fill("#appearance-brand-subtitle", "未保存本地输入-保留验证");
  await adminPage.getByRole("button", { name: "保存主题与模板" }).click();
  await adminPage
    .getByTestId("theme-conflict-banner")
    .waitFor({ timeout: 15000 });
  assert.equal(
    await adminPage.locator("#appearance-brand-subtitle").inputValue(),
    "未保存本地输入-保留验证",
    "412 conflict must preserve every local input",
  );
  await adminPage
    .getByTestId("theme-conflict-banner")
    .getByRole("button", { name: "重新加载" })
    .click();
  await adminPage.getByRole("button", { name: "确认重新加载" }).click();
  await adminPage
    .locator('[data-preview-template="developer-portal"]')
    .waitFor({ timeout: 15000 });
  markPass(
    "412 If-Match conflict preserved local inputs and reloaded after confirm",
  );

  // Switch back to help-center for the live template matrix
  await adminPage.getByTestId("template-card-help-center").click();
  await adminPage
    .locator('[data-preview-template="help-center"]')
    .waitFor({ timeout: 15000 });
  await adminPage.fill("#appearance-brand-subtitle", "开发者首选文档门户");
  await adminPage.getByRole("button", { name: "保存主题与模板" }).click();
  await adminPage.getByText(/主题与模板草稿已保存/).waitFor({ timeout: 15000 });
  await adminPage.screenshot({
    path: path.join(screenshotDir, "01-admin-theme-tab-final.png"),
    fullPage: true,
  });
  report.screenshots.push(
    "docs/issues/evidence/screenshots/P3-T043/01-admin-theme-tab-final.png",
  );
  const persistedTheme = await getTheme(adminToken, helpSiteId);
  assert.equal(persistedTheme.body.presetKey, "help-center");
  assert.equal(persistedTheme.body.appearance.colorMode, "dark");
  assert.equal(persistedTheme.body.appearance.logoAssetId, logoAssetId);
  assert.equal(persistedTheme.body.appearance.faviconAssetId, faviconAssetId);
  assert.ok(
    (persistedTheme.body.appearance.headerLinks ?? []).length === 1,
    "header link persisted",
  );
  assert.equal(
    persistedTheme.body.appearance.footer?.copyright,
    "© 2026 AirPLM 联合验收",
  );
  markPass(
    "switched back to help-center and persisted dark default, subtitle, announcement, header link, footer, Logo and Favicon",
  );

  // Archived project rejects theme writes with 409
  const archTheme = await core(adminToken, "GET", "/sites/s43arch/theme");
  const archPut = await core(
    adminToken,
    "PUT",
    "/sites/s43arch/theme",
    {
      presetKey: "help-center",
      overrides: {},
      appearance: {},
    },
    { "if-match": archTheme.etag ?? '"av1"' },
  );
  assert.equal(
    archPut.status,
    409,
    `archived site theme PUT -> ${archPut.status}`,
  );
  markPass("archived project site rejects theme writes with 409");

  // Build & activate help-center (dark default + frozen Logo v1)
  const helpBuild1 = await snapshotBuildActivate(adminToken, helpSiteId);
  const helpManifest1 = helpBuild1.manifest;
  assert.equal(helpManifest1.version, 3);
  assert.equal(helpManifest1.theme.presetKey, "help-center");
  assert.equal(helpManifest1.theme.appearance.colorMode, "dark");
  assert.equal(helpManifest1.theme.appearance.logo.assetId, logoAssetId);
  assert.equal(helpManifest1.theme.appearance.logo.version, 1);
  assert.equal(helpManifest1.theme.appearance.favicon.version, 1);
  const v1LogoBytes = PNG_BRAND;
  const helpLogoResource = helpManifest1.theme.appearance.logo.resourcePath;
  assert.match(helpLogoResource, /assets\/[^/]+\/v1\.png$/);
  const resolutionV2 = await ok(
    adminToken,
    "GET",
    `/sites/${helpSiteId}/theme/resolution-v2`,
  );
  assert.equal(resolutionV2.body.activeAppearance?.logoAssetId, logoAssetId);
  markPass(
    "help-center build froze Logo/Favicon at exact (assetId, version=1) into the V3 manifest theme.appearance; resolution-v2 reports the active appearance",
  );

  // Renderer picks up the activation live (no restart): dark + announcement
  const helpHomeDark = await waitReader(
    helpSiteId,
    "/",
    "站点模板系统已上线",
    "renderer serves the activated help-center site without restart (dark default + announcement)",
  );
  assert.equal(/data-template="help-center"/.test(helpHomeDark.text), true);
  assert.equal(/data-mode="dark"/.test(helpHomeDark.text), true);
  assert.equal(/data-test="site-announcement"/.test(helpHomeDark.text), true);
  // Logo v1 bytes served under the frozen resource path
  const logoV1Response = await fetch(
    readerUrl(helpSiteId, `/_pub/${helpBuild1.buildId}/${helpLogoResource}`),
  );
  assert.equal(logoV1Response.status, 200);
  assert.deepEqual(
    Buffer.from(await logoV1Response.arrayBuffer()),
    v1LogoBytes,
    "the activated publication must serve the frozen v1 Logo bytes",
  );
  markPass(
    "live renderer serves dark help-center with announcement + frozen Logo v1 bytes under /_pub/{buildId}/",
  );

  // Replace Logo with v2: activated snapshot must keep serving v1 bytes
  const PNG_BRAND_V2 = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAQklEQVR4nO3OQQ0AIAwAsRnANwIQjAuOR5MK6KyzvzL5QEhISKgeCAkJCdUDISEhoXogJCQkVA+EhISE6oGQkNBjFzF8cZdo1t7wAAAAAElFTkSuQmCC",
    "base64",
  );
  await ok(adminToken, "POST", `/assets/${logoAssetId}/versions`, {
    content: PNG_BRAND_V2.toString("base64"),
    mediaType: "image/png",
  });
  const logoV1AfterReplace = await fetch(
    readerUrl(helpSiteId, `/_pub/${helpBuild1.buildId}/${helpLogoResource}`),
  );
  assert.equal(logoV1AfterReplace.status, 200);
  assert.deepEqual(
    Buffer.from(await logoV1AfterReplace.arrayBuffer()),
    v1LogoBytes,
    "replacing the asset must NOT rewrite the activated snapshot (still v1 bytes)",
  );
  const helpBuild2 = await snapshotBuildActivate(adminToken, helpSiteId);
  assert.equal(helpBuild2.manifest.theme.appearance.logo.version, 2);
  const logoV2Response = await fetch(
    readerUrl(
      helpSiteId,
      `/_pub/${helpBuild2.buildId}/${helpBuild2.manifest.theme.appearance.logo.resourcePath}`,
    ),
  );
  assert.deepEqual(
    Buffer.from(await logoV2Response.arrayBuffer()),
    PNG_BRAND_V2,
    "the rebuilt head serves the new v2 Logo bytes",
  );
  markPass(
    "Logo replacement v2: activated snapshot kept serving v1 bytes; rebuild+activate now serves v2; snapshots never rewrite",
  );

  // Build the remaining template sites + degradation site
  const builtSites = { [helpSiteId]: helpBuild2 };
  for (const template of [
    "developer-portal",
    "internal-knowledge",
    "partner-portal",
    "blank",
  ]) {
    const siteId = templateSites[template];
    builtSites[siteId] = await snapshotBuildActivate(adminToken, siteId);
  }
  builtSites[degradeSiteId] = await snapshotBuildActivate(
    adminToken,
    degradeSiteId,
  );
  markPass(
    "built & activated 5 template sites + the docs-only degradation site (renderer still never restarted)",
  );

  // Template live-render probes
  const templateProbes = [
    [
      "developer-portal",
      'data-test="template-home-developer-portal"',
      "AirPLM 开发者门户",
    ],
    [
      "internal-knowledge",
      'data-test="template-home-internal-knowledge"',
      "AirPLM 内部知识库",
    ],
    [
      "partner-portal",
      'data-test="template-home-partner-portal"',
      "AirPLM 合作伙伴门户",
    ],
  ];
  for (const [template, marker, siteName] of templateProbes) {
    const siteId = templateSites[template];
    const home = await waitReader(
      siteId,
      "/",
      marker,
      `${template} home renders its own template skeleton`,
    );
    assert.equal(
      new RegExp(`data-template="${template}"`).test(home.text),
      true,
      `${template} html data-template`,
    );
    assert.equal(home.text.includes(siteName), true);
  }
  const blankHome = await waitReader(
    templateSites.blank,
    "/",
    "产品快速指南",
    "blank first-doc home renders the first document directly",
  );
  assert.equal(/data-template="blank"/.test(blankHome.text), true);
  assert.equal(/data-test="template-home-blank"/.test(blankHome.text), false);
  const degradeHome = await waitReader(
    degradeSiteId,
    "/",
    'data-test="template-home-help-center"',
    "degradation site renders help-center home without FAQ block",
  );
  assert.equal(/data-test="home-faq-section"/.test(degradeHome.text), false);
  assert.equal(/data-test="faq-entry"/.test(degradeHome.text), false);
  // Header/footer/drawer navigation must carry no FAQ/API entries at all
  // (checked by link href, since copy such as the search placeholder may
  // legitimately mention both words).
  assert.equal(/href="\/zh-CN\/faq"/.test(degradeHome.text), false);
  assert.equal(/href="\/zh-CN\/api"/.test(degradeHome.text), false);
  assert.equal(/API 参考/.test(degradeHome.text), false);
  markPass(
    "5 templates render distinct live skeletons (blank first-doc jumps straight into the first document); the docs-only site hides the FAQ block and every FAQ/API nav entry",
  );

  /* =====================================================================
   * MODULE E: Chromium reader interactions on the help-center site
   * =================================================================== */
  const readerContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const readerPage = await readerContext.newPage();
  const readerErrors = watchPage(readerPage);
  const helpSlug = siteSlug[helpSiteId];
  const helpDocRoute = siteManifest[helpSiteId].documents.find(
    (d) => d.documentId === docs.toc,
  ).route;

  await readerPage.goto(readerUrl(helpSiteId, helpDocRoute), {
    waitUntil: "domcontentloaded",
  });
  await readerPage
    .getByText("阅读体验演示")
    .first()
    .waitFor({ timeout: 20000 });
  // The site default is dark; the toggle cycles the stored preference, so
  // click until the *preference* itself is the target (a "system" preference
  // also resolves to light in headless Chromium, which would mask the cycle).
  const setReaderMode = async (page, target) => {
    for (let i = 0; i < 4; i++) {
      if (
        (await page.locator("html").getAttribute("data-color-pref")) === target
      ) {
        return;
      }
      await page.locator('[data-test="color-mode-toggle"]').click();
      await page.waitForTimeout(150);
    }
    assert.equal(
      await page.locator("html").getAttribute("data-color-pref"),
      target,
      `color toggle must reach the ${target} preference within three clicks`,
    );
  };
  assert.equal(
    await readerPage.locator("html").getAttribute("data-mode"),
    "dark",
  );
  await setReaderMode(readerPage, "light");
  const storedPref = await readerPage.evaluate(
    (key) => localStorage.getItem(key),
    `docfabric:reader:color-mode:/s/${helpSlug}`,
  );
  assert.equal(storedPref, "light");
  await readerPage.reload({ waitUntil: "domcontentloaded" });
  await readerPage
    .getByText("阅读体验演示")
    .first()
    .waitFor({ timeout: 20000 });
  assert.equal(
    await readerPage.locator("html").getAttribute("data-mode"),
    "light",
    "reader color preference must persist across reloads via localStorage",
  );
  await setReaderMode(readerPage, "dark");
  assert.equal(
    await readerPage.locator("html").getAttribute("data-mode"),
    "dark",
  );
  await setReaderMode(readerPage, "light");
  assert.equal(
    await readerPage.locator("html").getAttribute("data-mode"),
    "light",
  );
  markPass(
    "reader color mode toggle cycles through the three states and persists the choice in localStorage across reloads",
  );

  // Syntax highlight tokens render in the document body
  assert.ok(
    (await readerPage.locator(".kdoc-body .tok-kw").count()) > 0,
    "kdoc-renderer syntax highlight tokens must render in the reader body",
  );
  markPass("reader document body renders dual-mode syntax highlight tokens");

  // Collapsible tree: Folder only folds; parent doc link opens, toggle folds
  const groupToggle = readerPage
    .locator('[data-nav-node="grp43core"] .nav-group-toggle')
    .first();
  await groupToggle.waitFor({ timeout: 15000 });
  assert.equal(await groupToggle.getAttribute("aria-expanded"), "true");
  const urlBeforeFold = readerPage.url();
  await groupToggle.click();
  assert.equal(await groupToggle.getAttribute("aria-expanded"), "false");
  assert.equal(
    readerPage.url(),
    urlBeforeFold,
    "folding a Folder must never navigate",
  );
  await groupToggle.click();
  assert.equal(await groupToggle.getAttribute("aria-expanded"), "true");
  const branchToggle = readerPage
    .locator('[data-nav-node="pg43guide"] .nav-branch-toggle')
    .first();
  await branchToggle.waitFor();
  await branchToggle.click();
  assert.equal(await branchToggle.getAttribute("aria-expanded"), "false");
  assert.equal(
    readerPage.url(),
    urlBeforeFold,
    "folding a parent document must never navigate",
  );
  assert.equal(
    await branchToggle.evaluate((el) => document.activeElement === el),
    true,
    "the fold toggle must keep focus",
  );
  await readerPage
    .locator('[data-nav-node="pg43guide"] a.nav-link')
    .first()
    .click();
  await readerPage
    .getByText("产品快速指南")
    .first()
    .waitFor({ timeout: 20000 });
  assert.notEqual(
    readerPage.url(),
    urlBeforeFold,
    "the parent doc link must open the document",
  );
  markPass(
    "document tree: Folder rows only fold; parent documents open via the title link and fold via the separate toggle without navigation or focus loss",
  );

  // Entering the grandchild auto-expands every ancestor
  await readerPage.goto(
    readerUrl(
      helpSiteId,
      siteManifest[helpSiteId].documents.find(
        (d) => d.documentId === docs.grand,
      ).route,
    ),
    { waitUntil: "domcontentloaded" },
  );
  await readerPage
    .getByText("高级调试手册")
    .first()
    .waitFor({ timeout: 20000 });
  assert.equal(
    await readerPage
      .locator('[data-nav-node="pg43guide"] .nav-branch-toggle')
      .first()
      .getAttribute("aria-expanded"),
    "true",
    "active page ancestors must auto-expand",
  );
  assert.equal(
    await readerPage
      .locator('[data-nav-node="pg43child"] .nav-branch-toggle')
      .first()
      .getAttribute("aria-expanded"),
    "true",
  );
  // Leaf pages render as plain links without data-nav-node; locate by label.
  assert.equal(
    await readerPage
      .getByRole("link", { name: "高级调试手册" })
      .first()
      .getAttribute("aria-current"),
    "page",
  );
  markPass("entering a grandchild document auto-expands all ancestor nodes");

  // sessionStorage keeps manual folds across navigations
  await readerPage
    .locator('[data-nav-node="grp43ref"] .nav-group-toggle')
    .first()
    .click();
  assert.equal(
    await readerPage
      .locator('[data-nav-node="grp43ref"] .nav-group-toggle')
      .first()
      .getAttribute("aria-expanded"),
    "false",
  );
  await readerPage.goto(readerUrl(helpSiteId, helpDocRoute), {
    waitUntil: "domcontentloaded",
  });
  await readerPage
    .getByText("阅读体验演示")
    .first()
    .waitFor({ timeout: 20000 });
  assert.equal(
    await readerPage
      .locator('[data-nav-node="grp43ref"] .nav-group-toggle')
      .first()
      .getAttribute("aria-expanded"),
    "false",
    "manual fold state must survive navigation within the session",
  );
  markPass("manual fold state persists across navigations (sessionStorage)");

  // Scrollspy: crossing a heading's activation line turns that section on;
  // the intro before the first heading legitimately activates nothing.
  const firstToc = readerPage.locator("aside [data-toc-id]").first();
  await firstToc.waitFor({ timeout: 15000 });
  await readerPage.evaluate(() => {
    document.getElementById("p43_h_arch")?.scrollIntoView({ block: "start" });
  });
  await readerPage.waitForTimeout(500);
  const activeTop = await readerPage
    .locator("aside [data-toc-id].is-active")
    .first()
    .getAttribute("data-toc-id");
  assert.equal(
    activeTop,
    "p43_h_arch",
    `scrolling to the first heading must activate it (got ${activeTop})`,
  );
  await readerPage.evaluate(() => {
    const heading = document.getElementById("p43_h_wrap");
    heading?.scrollIntoView({ block: "start" });
  });
  await readerPage.waitForTimeout(600);
  const activeBottom = await readerPage
    .locator("aside [data-toc-id].is-active")
    .first()
    .getAttribute("data-toc-id");
  assert.equal(
    activeBottom,
    "p43_h_wrap",
    `scrolling to the last heading must move the spy (got ${activeBottom})`,
  );
  markPass(
    "TOC Scrollspy tracks the reading position (first section on approach, last section at the end)",
  );

  // Heading anchor copy (button lives inside the heading, named after it)
  await readerPage.evaluate(() => {
    document.getElementById("p43_h_ops")?.scrollIntoView({ block: "center" });
  });
  const anchorButton = readerPage
    .locator("#p43_h_ops [data-copy-anchor]")
    .first();
  await anchorButton.waitFor({ timeout: 10000 });
  await anchorButton.click();
  await readerPage.waitForTimeout(300);
  const toast = await readerPage.locator("#reader-toast").textContent();
  assert.ok(
    toast && toast.length > 0,
    "anchor copy must announce a status toast",
  );
  let clipboardText = "";
  try {
    clipboardText = await readerPage.evaluate(() =>
      navigator.clipboard.readText(),
    );
  } catch {
    report.unverified.push(
      "clipboard read unavailable in this browser context; anchor copy verified via the status toast only",
    );
  }
  if (clipboardText) {
    assert.ok(
      clipboardText.includes("#p43_h_ops"),
      `clipboard must carry the #blockId URL, got ${clipboardText}`,
    );
  }
  assert.equal(
    new URL(readerPage.url()).hash,
    "",
    "copying an anchor must not navigate or change the hash",
  );
  markPass(
    "heading # anchor copy announces a toast and copies the URL without navigation",
  );

  // Image Lightbox: open, AltText visible, Esc restores focus
  const lightboxTrigger = readerPage.locator("[data-lightbox-open]").first();
  await lightboxTrigger.waitFor({ timeout: 15000 });
  await lightboxTrigger.click();
  const lightboxDialog = readerPage.locator("dialog[open]");
  await lightboxDialog.waitFor({ timeout: 5000 });
  const lightboxText = await lightboxDialog.textContent();
  assert.ok(
    lightboxText.includes("部署架构示意图"),
    "lightbox must show the AltText caption",
  );
  await readerPage.screenshot({
    path: path.join(screenshotDir, "02-reader-lightbox-open.png"),
  });
  report.screenshots.push(
    "docs/issues/evidence/screenshots/P3-T043/02-reader-lightbox-open.png",
  );
  await readerPage.keyboard.press("Escape");
  await readerPage.waitForTimeout(300);
  assert.equal(
    await readerPage.locator("dialog[open]").count(),
    0,
    "Esc closes the lightbox",
  );
  assert.equal(
    await readerPage.evaluate(
      () => document.activeElement?.hasAttribute("data-lightbox-open") ?? false,
    ),
    true,
    "Esc must restore focus to the original image trigger",
  );
  markPass(
    "image Lightbox opens with AltText and Esc restores focus to the trigger",
  );

  // Cmd/Ctrl+K quick search on the public site (managed gateway search needs
  // the reader index rebuilt for this site first)
  command(readerRebuildBin, ["--site", helpSiteId], {
    cwd: path.join(root, "backend"),
    env,
  });
  await readerPage.keyboard.press("ControlOrMeta+k");
  const quickInput = readerPage.locator("[data-quick-search-input]");
  await quickInput.waitFor({ timeout: 5000 });
  await quickInput.fill("进阶");
  await readerPage
    .locator("[data-quick-index]")
    .first()
    .waitFor({ timeout: 15000 });
  await readerPage.screenshot({
    path: path.join(screenshotDir, "03-reader-quick-search.png"),
  });
  report.screenshots.push(
    "docs/issues/evidence/screenshots/P3-T043/03-reader-quick-search.png",
  );
  await readerPage.keyboard.press("Escape");
  await readerPage.waitForTimeout(200);
  // Keyboard-invoked palettes have no opener element; Esc must close the
  // palette and move focus out of it (back to the page).
  assert.equal(
    await readerPage.evaluate(
      () =>
        !document.activeElement?.closest("[data-quick-search-input]") &&
        !document.querySelector("dialog[open]"),
    ),
    true,
    "Esc must close the palette and release focus from it",
  );
  // Opening through the header trigger must restore focus to that trigger.
  await readerPage.locator("[data-quick-search-open]").first().click();
  await quickInput.waitFor({ timeout: 5000 });
  await readerPage.keyboard.press("Escape");
  await readerPage.waitForTimeout(200);
  assert.equal(
    await readerPage.evaluate(
      () =>
        document.activeElement?.hasAttribute("data-quick-search-open") ?? false,
    ),
    true,
    "Esc must restore focus to the quick-search opener button",
  );
  await readerPage.keyboard.press("ControlOrMeta+k");
  await quickInput.waitFor({ timeout: 5000 });
  await quickInput.fill("进阶");
  await readerPage
    .locator("[data-quick-index]")
    .first()
    .waitFor({ timeout: 15000 });
  await readerPage.keyboard.press("ArrowDown");
  await readerPage.keyboard.press("Enter");
  await readerPage.waitForURL(/advanced/, { timeout: 15000 });
  markPass(
    "Cmd/Ctrl+K quick search: results grouped, keyboard navigation, Enter jumps to the document",
  );

  const publicGatewaySearch = await fetchText(
    `${rendererBase}${prefixedRoute(helpSiteId, "/_gateway/search")}?q=${encodeURIComponent("进阶")}`,
  );
  assert.equal(publicGatewaySearch.status, 200);
  assert.ok(
    JSON.parse(publicGatewaySearch.text).items.some((item) =>
      item.title.includes("进阶配置指南"),
    ),
    "same-origin gateway search must return the approved document",
  );
  markPass("same-origin gateway search returns real reader index hits");

  await axeZero(readerPage, "Reader help-center document 1440 light");
  await assertNoHorizontalOverflow(
    readerPage,
    "Reader help-center document 1440 light",
  );
  await screenshot(readerPage, "04-reader-help-doc-1440");
  assert.deepEqual(
    readerErrors,
    [],
    `reader page errors: ${readerErrors.join("; ")}`,
  );
  markPass("reader interactions verified with zero console/page errors");
  await readerContext.close();

  /* =====================================================================
   * MODULE F: Matrix — 5 templates x light/dark x 1440/390 x 4 pages
   * =================================================================== */
  const matrixSites = [
    ["help-center", templateSites["help-center"]],
    ["developer-portal", templateSites["developer-portal"]],
    ["internal-knowledge", templateSites["internal-knowledge"]],
    ["partner-portal", templateSites["partner-portal"]],
    ["blank", templateSites.blank],
  ];
  const matrixPagesFor = (siteId) => {
    const m = siteManifest[siteId];
    const docRoute = m.documents.find((d) => d.documentId === docs.toc).route;
    const faqRoute = m.faqs[0].route.replace(/\/[^/]+$/, "");
    const apiRoute = m.apis[0].route.replace(/\/[^/]+$/, "");
    return [
      ["/", "[data-template]", "home"],
      [docRoute, ".kdoc-body", "document"],
      [faqRoute, '[data-test="faq-view"]', "faq"],
      [apiRoute, '[data-test="api-catalog"]', "api"],
    ];
  };
  let matrixCombos = 0;
  for (const [template, siteId] of matrixSites) {
    for (const [width, height, vpLabel] of [
      [1440, 900, "1440"],
      [390, 844, "390"],
    ]) {
      for (const mode of ["light", "dark"]) {
        const context = await browser.newContext({
          viewport: { width, height },
        });
        // Pin the reader preference explicitly so both passes are
        // deterministic even for the dark-default help-center site.
        const mountKey = `docfabric:reader:color-mode:${mountPrefix(siteId)}`;
        await context.addInitScript(
          ([key, value]) => localStorage.setItem(key, value),
          [mountKey, mode],
        );
        const page = await context.newPage();
        const errors = watchPage(page);
        for (const [route, selector, pageLabel] of matrixPagesFor(siteId)) {
          const response = await page.goto(readerUrl(siteId, route), {
            waitUntil: "domcontentloaded",
          });
          await page
            .waitForSelector(selector, { timeout: 20000 })
            .catch(async () => {
              console.error(
                `MATRIX DEBUG ${template} ${vpLabel} ${mode} ${pageLabel}: url=${page.url()} status=${response?.status()} body=${(
                  await page
                    .locator("body")
                    .textContent()
                    .catch(() => "")
                )
                  ?.slice(0, 300)
                  .replace(/\s+/g, " ")}`,
              );
              throw new Error(`matrix selector ${selector} never appeared`);
            });
          const resolvedMode = await page
            .locator("html")
            .getAttribute("data-mode");
          assert.equal(
            resolvedMode,
            mode,
            `${template} ${vpLabel} ${pageLabel} must render in ${mode}`,
          );
          await assertNoHorizontalOverflow(
            page,
            `${template} ${vpLabel} ${mode} ${pageLabel}`,
          );
          await axeZero(page, `${template} ${vpLabel} ${mode} ${pageLabel}`);
          matrixCombos += 1;
        }
        if (
          vpLabel === "1440" &&
          mode === "light" &&
          template === "help-center"
        ) {
          await screenshot(page, "05-matrix-help-home-1440-light");
        }
        if (
          vpLabel === "390" &&
          mode === "dark" &&
          template === "developer-portal"
        ) {
          await screenshot(page, "06-matrix-dev-doc-390-dark");
        }
        assert.deepEqual(
          errors,
          [],
          `${template} ${vpLabel} ${mode} page errors: ${errors.join("; ")}`,
        );
        await context.close();
      }
    }
  }
  report.details.matrixCombos = matrixCombos;
  markPass(
    `template matrix complete: ${matrixCombos} combos (5 templates x light/dark x 1440x900/390x844 x home/document/faq/api) all zero-overflow, zero-axe-severe, zero page errors`,
  );

  /* =====================================================================
   * MODULE G: Restricted site — 401/403 zero leak, headers, login, Cmd+K
   * =================================================================== */
  const privCreated = await ok(adminToken, "POST", "/projects/p43/sites", {
    name: "AirPLM 受限站",
    template: "help-center",
    ownerUserId: adminMember.body.userId,
  });
  const privSiteId = privCreated.body.siteId;
  await configureSite(adminToken, privSiteId, {
    name: "AirPLM 受限站",
    accessMode: "restricted",
    sources: [
      {
        kind: "space",
        label: "机密受限空间",
        spaceId: "sp43priv",
        rootNodeId: null,
        categoryId: null,
        apiDefinitionId: null,
      },
    ],
  });
  await putNavigation(adminToken, privSiteId, [
    {
      nodeId: "pg43secret",
      kind: "page",
      label: "机密受限指南",
      route: "/secret-guide",
      documentId: secretDoc.documentId,
      spaceId: null,
      rootNodeId: null,
      children: [],
    },
  ]);
  const privBuilt = await snapshotBuildActivate(adminToken, privSiteId);
  const privRoute = privBuilt.manifest.documents[0].route;
  command(readerRebuildBin, ["--site", privSiteId], {
    cwd: path.join(root, "backend"),
    env,
  });

  const anonPage = await fetchText(readerUrl(privSiteId, privRoute));
  assert.equal(anonPage.status, 401);
  for (const leaked of ["AirPLM 受限站", "机密受限指南", "siteId"]) {
    assert.equal(
      anonPage.text.includes(leaked),
      false,
      `anonymous 401 page leaks ${leaked}`,
    );
  }
  const anonCacheControl = anonPage.headers.get("cache-control") ?? "";
  assert.ok(
    anonCacheControl.includes("no-store") &&
      anonCacheControl.includes("private"),
    `restricted 401 Cache-Control must be no-store, private (got ${anonCacheControl})`,
  );
  const anonVary = anonPage.headers.get("vary") ?? "";
  assert.ok(
    /cookie/i.test(anonVary),
    `restricted responses must Vary on Cookie (got ${anonVary})`,
  );
  const anonSearch = await fetchText(
    `${rendererBase}${prefixedRoute(privSiteId, "/_gateway/search")}?q=${encodeURIComponent("机密")}`,
  );
  assert.equal(anonSearch.status, 401);
  assert.equal(anonSearch.text.includes("机密受限指南"), false);
  markPass(
    "restricted site: anonymous page + gateway search answer generic 401 with zero title/content/siteId leak and `Cache-Control: no-store, private` + `Vary: Cookie`",
  );

  const restrictedContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const restrictedPage = await restrictedContext.newPage();
  const restrictedErrors = watchPage(restrictedPage);
  await restrictedPage.goto(readerUrl(privSiteId, privRoute), {
    waitUntil: "domcontentloaded",
  });
  await restrictedPage
    .locator('input[name="identifier"]')
    .waitFor({ timeout: 15000 });
  await restrictedPage.fill(
    'input[name="identifier"]',
    "browser-restricted@t043.test",
  );
  await restrictedPage.fill(
    'input[name="password"]',
    "t043-restricted-password",
  );
  await restrictedPage
    .getByRole("button", { name: "使用本地账号登录" })
    .click();
  await restrictedPage.waitForURL(new RegExp(`^${rendererBase}/s/`), {
    timeout: 30000,
  });
  await restrictedPage
    .getByText("机密受限指南")
    .first()
    .waitFor({ timeout: 20000 });
  const restrictedCookies = await restrictedContext.cookies();
  const sessionCookie = restrictedCookies.find(
    (cookie) => cookie.name === "docfabric_session",
  );
  assert.ok(sessionCookie, "docfabric_session cookie missing");
  assert.equal(sessionCookie.path, mountPrefix(privSiteId));
  restrictedErrors.length = 0;
  const restrictedHtml = await fetchText(readerUrl(privSiteId, privRoute), {
    headers: { cookie: `${sessionCookie.name}=${sessionCookie.value}` },
  });
  assert.equal(restrictedHtml.status, 200);
  assert.ok(
    (restrictedHtml.headers.get("cache-control") ?? "").includes("no-store"),
    "authorized restricted pages must stay no-store",
  );
  assert.equal(/coreBaseUrl/.test(restrictedHtml.text), false);
  assert.equal(/"siteId"/.test(restrictedHtml.text), false);
  markPass(
    "restricted login keeps the Site session same-origin (docfabric_session Path=/s/{slug}) and the authorized HTML carries no siteId/coreBaseUrl",
  );

  // Cmd+K inside the restricted site: authorized search returns hits
  await restrictedPage.keyboard.press("ControlOrMeta+k");
  const restrictedInput = restrictedPage.locator("[data-quick-search-input]");
  await restrictedInput.waitFor({ timeout: 5000 });
  await restrictedInput.fill("机密");
  await restrictedPage
    .locator("[data-quick-index]")
    .first()
    .waitFor({ timeout: 15000 });
  await axeZero(restrictedPage, "Restricted reader quick search 1440");
  await screenshot(restrictedPage, "07-restricted-quick-search");
  await restrictedPage.keyboard.press("Escape");
  const restrictedSearch = await fetchText(
    `${rendererBase}${prefixedRoute(privSiteId, "/_gateway/search")}?q=${encodeURIComponent("机密")}`,
    { headers: { cookie: `${sessionCookie.name}=${sessionCookie.value}` } },
  );
  assert.equal(restrictedSearch.status, 200);
  assert.ok(
    JSON.parse(restrictedSearch.text).items.some((item) =>
      item.title.includes("机密受限指南"),
    ),
  );
  markPass(
    "authorized Cmd+K quick search returns restricted hits in the browser",
  );

  // Revoke the reader's project role -> instant generic 403
  const perms = await ok(adminToken, "GET", "/projects/p43/permissions");
  await ok(
    adminToken,
    "PUT",
    "/projects/p43/permissions",
    { userId: restrictedMember.body.userId, role: null },
    { "if-match": perms.etag },
  );
  const revoked = await waitFor(
    "revoked restricted reader flips to generic 403",
    async () => {
      const page = await fetchText(readerUrl(privSiteId, privRoute), {
        headers: { cookie: `${sessionCookie.name}=${sessionCookie.value}` },
      });
      return page.status === 403 ? page : null;
    },
    20000,
    300,
  );
  assert.equal(revoked.text.includes("机密受限指南"), false);
  const revokedSearch = await fetchText(
    `${rendererBase}${prefixedRoute(privSiteId, "/_gateway/search")}?q=${encodeURIComponent("机密")}`,
    { headers: { cookie: `${sessionCookie.name}=${sessionCookie.value}` } },
  );
  assert.equal(revokedSearch.status, 403);
  assert.equal(revokedSearch.text.includes("机密受限指南"), false);
  // The revocation itself is the assertion under test; its 403 response is
  // expected, not a page error, so stop tracking before this navigation.
  restrictedErrors.length = 0;
  await restrictedPage.goto(readerUrl(privSiteId, privRoute), {
    waitUntil: "domcontentloaded",
  });
  await restrictedPage
    .getByText("没有访问此站点的权限")
    .first()
    .waitFor({ timeout: 15000 });
  assert.equal(
    await restrictedPage.getByText("机密受限指南").count(),
    0,
    "the revoked session must never see restricted content",
  );
  // The revocation 403 on this very navigation is the expected outcome under
  // test (both its http record and the paired console message); anything
  // else must stay absent.
  const unexpectedRestricted = restrictedErrors.filter(
    (entry) =>
      !/^http 403 .*\/zh-CN\/legacy-secret/.test(entry) &&
      entry !==
        "console: Failed to load resource: the server responded with a status of 403 (Forbidden)",
  );
  assert.deepEqual(
    unexpectedRestricted,
    [],
    `restricted page errors: ${unexpectedRestricted.join("; ")}`,
  );
  await restrictedContext.close();
  markPass(
    "role revocation flips the restricted session to a generic 403 instantly: page, gateway search and browser all leak nothing",
  );

  await browser_.close();
  browser = null;
  // The Admin journey deliberately triggers expected non-2xx API probes:
  // the logged-out session probe (401), the OIDC provider lookup on an org
  // without one (404), and the engineered If-Match conflict (412). Their
  // console pairings share the same status text. Anything else must stay
  // absent.
  const expectedAdmin = (entry) =>
    /\/api\/v1\/auth\/session/.test(entry) ||
    /\/api\/v1\/organizations\/org43\/identity-provider/.test(entry) ||
    /\/api\/v1\/sites\/[^/]+\/theme/.test(entry) ||
    entry ===
      "console: Failed to load resource: the server responded with a status of 401 (Unauthorized)" ||
    entry ===
      "console: Failed to load resource: the server responded with a status of 404 (Not Found)" ||
    entry ===
      "console: Failed to load resource: the server responded with a status of 412 (Precondition Failed)";
  const unexpectedAdmin = adminErrors.filter((entry) => !expectedAdmin(entry));
  assert.deepEqual(
    unexpectedAdmin,
    [],
    `admin page errors: ${unexpectedAdmin.join("; ")}`,
  );
  markPass("Admin UI journey completed with zero console/page errors");

  fs.writeFileSync(
    path.join(root, "docs/issues/evidence/P3-T043-e2e-report.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(
    `\nALL P3-T043 CHECKS PASSED (${report.passes.length} checks, ${report.unverified.length} documented unverified).`,
  );
} catch (error) {
  const coreState = processStates.find((s) => s.label === "core");
  const rendererState = processStates.find((s) => s.label === "renderer");
  if (coreState)
    console.error(`--- core log tail ---\n${coreState.getLog().slice(-3000)}`);
  if (rendererState)
    console.error(
      `--- renderer log tail ---\n${rendererState.getLog().slice(-3000)}`,
    );
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  for (const server of servers) server.close();
  for (const state of processStates) {
    await stopProcess(state).catch(() => {});
  }
  spawnSync("docker", ["rm", "-f", pg, s3, meili], { stdio: "ignore" });
  fs.rmSync(temp, { recursive: true, force: true });
}
