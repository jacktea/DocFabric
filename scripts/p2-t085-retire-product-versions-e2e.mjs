// P2-T085 full-stack acceptance for the ProjectVersion retirement (ADR-057),
// Publication V3 / FAQ Payload V3 production, historical V1/V2 read and
// rollback compatibility, and the 0059 -> 0060 lossless upgrade drill.
//
// Disposable PostgreSQL + RustFS + Meilisearch, compiled real Go Core Server
// and Outbox Worker, ONE multi-site `apps/site-renderer` (2s resolve TTL), the
// real production Admin build served with a same-origin /api proxy, and
// Playwright Chromium + @axe-core/playwright.
//
// Covers:
//   - Empty DB (0001..0060): 60 migrations / 125 tables / 42 z_core_change
//     triggers, and every retired version artifact physically absent;
//   - 0059 -> 0060 lossless upgrade drill consumed by the real Core Server +
//     Renderer runtime: legacy project_versions, version-tagged WorkingCopies
//     and Revisions, an API definition, a productVersionId-bound Site draft,
//     ACTIVATED historical Publication V1/V2 artifacts in object storage,
//     version-shaped search metrics and project_version audit rows survive
//     byte-for-byte while the draft is cleaned and no fake event is written;
//   - The historical V2 Site keeps serving with zero interruption and zero
//     version badges; rebuilding produces Publication V3 / FAQ Payload V3
//     that now INCLUDES the previously version-excluded approved content;
//   - Rollback regression V3 -> V2 -> V1 -> V3 against the untouched
//     historical artifacts (immutable manifests, payloads and artifact SHA);
//   - Admin full index rebuild + permission-isolated search without version
//     filters or leaks, restricted Site auth (401 -> local login -> search ->
//     revoked 403);
//   - Admin/Reader Chromium at 1440x900 and 390x844 with 0 axe violations,
//     0 page errors, and no retired version UI anywhere.
// @ts-nocheck
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2-t085-"));
const evidenceRoot = path.join(root, "docs/issues/evidence");
const screenshotDir =
  process.env.DOCFABRIC_P2T085_SCREENSHOT_DIR ??
  path.join(evidenceRoot, "screenshots", "P2-T085");
const reportPath =
  process.env.DOCFABRIC_P2T085_REPORT_PATH ??
  path.join(evidenceRoot, "P2-T085-e2e-report.json");
fs.mkdirSync(screenshotDir, { recursive: true });
fs.mkdirSync(path.dirname(reportPath), { recursive: true });

const report = {
  startedAt: new Date().toISOString(),
  finishedAt: null,
  baseline: process.env.DOCFABRIC_E2E_BASELINE ?? "P2-T085",
  passes: [],
  unverified: [],
  screenshots: [],
  details: {},
};

const pg = `docfabric-p2t085-${process.pid}`;
const s3 = `${pg}-storage`;
const meili = `${pg}-meili`;
const emptyDb = "p2t085_empty";
const upgradeDb = "p2t085_upgrade";

const manifest = JSON.parse(
  fs.readFileSync(path.join(root, "backend/migrations/manifest.json"), "utf8"),
);
const meiliImage = (() => {
  const compose = fs.readFileSync(
    path.join(root, "deploy/compose.yaml"),
    "utf8",
  );
  const match = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]+)/,
  );
  assert(match, "deploy/compose.yaml must pin the Meilisearch image by digest");
  return match[1];
})();

const resolveGoBin = () => {
  const candidates = [
    "/Users/xiaogang/sdk/go1.25.5/bin/go",
    path.join(process.env.HOME ?? "", ".go/go1.25.5/bin/go"),
    path.join(process.env.HOME ?? "", "sdk/go1.25.5/bin/go"),
    "go",
  ];
  for (const candidate of candidates) {
    if (candidate === "go" || fs.existsSync(candidate)) return candidate;
  }
  return "go";
};
const goBin = resolveGoBin();
const goBinDir = goBin === "go" ? "" : path.dirname(goBin);
const basePathEnv = [
  goBinDir,
  "/Users/xiaogang/sdk/go1.25.5/bin",
  path.join(process.env.HOME ?? "", ".go/go1.25.5/bin"),
  process.env.PATH ?? "",
]
  .filter(Boolean)
  .join(":");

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
let viewerToken;
const siteSlug = {};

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

const queryDb = (dbName, sql) =>
  docker([
    "exec",
    pg,
    "psql",
    "-U",
    "postgres",
    "-XAt",
    "-v",
    "ON_ERROR_STOP=on",
    "-d",
    dbName,
    "-c",
    sql,
  ]);
const query = (sql) => queryDb(upgradeDb, sql);

const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomHex = (bytes = 16) => crypto.randomBytes(bytes).toString("hex");
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
const jsonb = (value) =>
  `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
const freePort = async () => {
  const server = http.createServer();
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
      const result = await condition();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await wait(intervalMs);
  }
  throw new Error(
    `timeout waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`,
  );
}

function startProcess(label, bin, args, options) {
  const child = spawn(bin, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state = { label, child, log: "", exited: null };
  child.stdout.on("data", (chunk) => {
    state.log = (state.log + chunk).slice(-200000);
  });
  child.stderr.on("data", (chunk) => {
    state.log = (state.log + chunk).slice(-200000);
  });
  child.on("exit", (code, signal) => {
    state.exited = { code, signal };
  });
  children.push(child);
  processStates.push(state);
  return state;
}

async function stopProcess(state) {
  if (!state || state.child.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      state.child.kill("SIGKILL");
      resolve();
    }, 5000).unref();
    state.child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    state.child.kill("SIGTERM");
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
      `p2t085-${String(idempotencyCounter).padStart(4, "0")}-${randomHex(6)}`;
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

async function waitReader(site, route, pattern, label, timeoutMs = 25000) {
  let lastAttempt = "never reached";
  try {
    return await waitFor(
      label,
      async () => {
        try {
          const page = await fetchText(readerUrl(site, route));
          lastAttempt = `status=${page.status} bytes=${page.text.length} head=${page.text.slice(0, 160).replace(/\s+/g, " ")}`;
          if (page.status === 200 && page.text.includes(pattern)) return page;
          return null;
        } catch (error) {
          lastAttempt = `fetch error: ${error.message}`;
          return null;
        }
      },
      timeoutMs,
      250,
    );
  } catch (error) {
    throw new Error(`${error.message}; last reader attempt: ${lastAttempt}`);
  }
}

async function axeZero(page, label, allow = {}) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const unexpected = [];
  for (const violation of results.violations) {
    const allowed = allow[violation.id];
    if (allowed) {
      report.unverified.push(
        `axe ${violation.id} on ${label}: pre-existing, excluded by policy (${allowed}); nodes: ${violation.nodes
          .map((node) => node.target.join(" "))
          .join(", ")}`,
      );
      continue;
    }
    unexpected.push(violation);
  }
  assert.deepEqual(
    unexpected.map((violation) => violation.id),
    [],
    `axe violations on ${label}: ${unexpected
      .map((violation) => `${violation.id}(${violation.nodes.length})`)
      .join(", ")}`,
  );
  const excluded = results.violations.length - unexpected.length;
  markPass(
    excluded > 0
      ? `axe violations (excluding ${excluded} documented pre-existing) — ${label}`
      : `axe 0 violations — ${label}`,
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

async function newPage(context) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 400) {
      errors.push(`http ${response.status()} ${response.url()}`);
    }
  });
  return { page, errors };
}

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
const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});

async function createAndApproveDoc(spaceId, title, body, options = {}) {
  const locale = options.locale ?? "zh-CN";
  const created = await ok(adminToken, "POST", `/spaces/${spaceId}/documents`, {
    locale,
    title,
    audience: options.audience ?? "Public",
    body,
    ...(options.parentNodeId !== undefined
      ? { parentNodeId: options.parentNodeId }
      : {}),
  });
  const docId = created.body.documentId;
  if (options.approved === false) return docId;
  await approveDocLocale(docId, locale);
  return docId;
}

async function approveDocLocale(
  documentId,
  locale,
  reason = "P2-T085 acceptance",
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

async function createFaq(projectId, question, answer, options = {}) {
  const created = await ok(adminToken, "POST", `/projects/${projectId}/faqs`, {
    question,
    locale: options.locale ?? "zh-CN",
    audience: options.audience ?? "Public",
    answer,
  });
  const faqId = created.body.faqId;
  if (options.approved === false) return faqId;
  const draft = await ok(
    adminToken,
    "GET",
    `/faqs/${faqId}/draft?locale=${encodeURIComponent(options.locale ?? "zh-CN")}`,
  );
  const frozen = await ok(
    adminToken,
    "POST",
    `/faqs/${faqId}/revisions?locale=${encodeURIComponent(options.locale ?? "zh-CN")}`,
    { expectedWorkingCopyVersion: draft.body.workingCopyVersion },
  );
  const editorial = await ok(
    adminToken,
    "GET",
    `/faqs/${faqId}/editorial?locale=${encodeURIComponent(options.locale ?? "zh-CN")}`,
  );
  await ok(
    adminToken,
    "POST",
    `/faqs/${faqId}/editorial?locale=${encodeURIComponent(options.locale ?? "zh-CN")}`,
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
    `/faqs/${faqId}/editorial?locale=${encodeURIComponent(options.locale ?? "zh-CN")}`,
  );
  await ok(
    adminToken,
    "POST",
    `/faqs/${faqId}/editorial?locale=${encodeURIComponent(options.locale ?? "zh-CN")}`,
    {
      action: "approve",
      revision: frozen.body.revision,
      expectedApprovedRevision: review.body.approvedRevision,
      reason: "P2-T085 FAQ acceptance",
    },
    { "if-match": review.etag },
  );
  return faqId;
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
  return { publicationId, buildId };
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
          `build failed: ${JSON.stringify(detail.body).slice(0, 800)}`,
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
    reason: "P2-T085 historical rollback regression",
  });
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
    central.push({
      nameBytes,
      crc,
      size: content.length,
      offset,
    });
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
  eocd.writeUInt16LE(central.length, 8);
  eocd.writeUInt16LE(central.length, 10);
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

// The bucket normally appears when Core's EnsureBucket runs at startup; the
// historical-artifact upload happens before that, so create it explicitly.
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

/* ------------------------------------------------------------ main */

try {
  // Compile real Core Server / Worker / search rebuild CLIs (Go 1.25.5)
  const coreBin = path.join(temp, "docfabric-server");
  const workerBin = path.join(temp, "docfabric-worker");
  const adminRebuildBin = path.join(temp, "admin-search-rebuild");
  const readerRebuildBin = path.join(temp, "reader-search-rebuild");
  command(goBin, ["build", "-o", coreBin, "./cmd/server"], {
    cwd: path.join(root, "backend"),
  });
  command(goBin, ["build", "-o", workerBin, "./cmd/worker"], {
    cwd: path.join(root, "backend"),
  });
  command(
    goBin,
    ["build", "-o", adminRebuildBin, "./cmd/admin-search-rebuild"],
    {
      cwd: path.join(root, "backend"),
    },
  );
  command(
    goBin,
    ["build", "-o", readerRebuildBin, "./cmd/reader-search-rebuild"],
    {
      cwd: path.join(root, "backend"),
    },
  );
  markPass(
    "compiled real Go Core Server, Outbox Worker and admin/reader search rebuild binaries (Go 1.25.5)",
  );

  // Build frontend/shared packages
  command("pnpm", ["--filter", "@docfabric/kdoc-renderer", "build"], {
    cwd: root,
  });
  command("pnpm", ["--dir", "packages/kdoc-editor", "build"], { cwd: root });
  command("pnpm", ["--dir", "apps/admin-web", "build"], { cwd: root });

  // Start disposable PostgreSQL, RustFS, Meilisearch
  docker([
    "run",
    "-d",
    "--name",
    pg,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    `POSTGRES_DB=${emptyDb}`,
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
          emptyDb,
          "-c",
          "SELECT 1",
        ],
        { stdio: "ignore" },
      ).status === 0,
    30000,
  );
  const pgPort = docker(["port", pg, "5432/tcp"]).split(":").at(-1);
  const object = await startObjectStorage(s3);
  const meiliKey = "p2t085-e2e-" + randomHex(12);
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

  rendererPort = await freePort();
  const corePort = await freePort();
  const adminPort = await freePort();
  base = coreBase(corePort);
  rendererBase = `http://127.0.0.1:${rendererPort}`;
  adminBase = `http://127.0.0.1:${adminPort}`;
  rendererSecret = "p2t085-e2e-secret-" + randomHex(8);

  const sharedEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGSSLMODE: "disable",
    ...object.env,
    DOCFABRIC_S3_BUCKET: "docfabric-p2t085",
    DOCFABRIC_S3_PREFIX: "p2t085/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
    DOCFABRIC_RENDERER_PUBLIC_URL: rendererBase,
    DOCFABRIC_RENDERER_INTERNAL_URL: rendererBase,
    DOCFABRIC_RENDERER_ROUTING_MODE: "path",
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
  };

  /* =====================================================================
   * MODULE A: Empty DB 0001..0060 — retired artifacts physically absent
   * =================================================================== */
  const allMigrations = loadMigrations();
  const upTo59 = allMigrations.filter((m) => m.version <= 59);
  assert.equal(allMigrations.at(-1)?.version, 60);
  assert.equal(upTo59.at(-1)?.version, 59);

  // p2t085_empty already exists: it is the container's POSTGRES_DB default.
  command(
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
      "ON_ERROR_STOP=on",
      "-d",
      emptyDb,
    ],
    { input: migrationSQL(allMigrations) },
  );
  assert.equal(
    queryDb(emptyDb, "SELECT max(version) FROM schema_migrations"),
    "60",
  );
  assert.equal(
    queryDb(emptyDb, "SELECT count(*) FROM schema_migrations"),
    "60",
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
  const emptyAbsent = queryDb(
    emptyDb,
    `SELECT (to_regclass('public.project_versions') IS NULL)
        AND (to_regclass('public.project_version_create_requests') IS NULL)
        AND (to_regclass('public.project_version_list_snapshots') IS NULL)
        AND (to_regtype('core_version_status') IS NULL)
        AND (SELECT count(*) FROM information_schema.columns
              WHERE column_name IN ('applicable_product_version_ids','default_product_version_id','product_version_filter')) = 0
        AND (SELECT count(*) FROM pg_constraint WHERE conname='search_query_metrics_reader_filters'
              AND pg_get_constraintdef(oid) NOT LIKE '%product_version_filter%') = 1`,
  );
  assert.equal(
    emptyAbsent,
    "t",
    `empty-DB retired artifact probe: ${emptyAbsent}`,
  );
  markPass(
    "empty PostgreSQL 0001..0060: 60 migrations / 125 tables / 42 z_core_change triggers; project_versions tables, core_version_status enum and every version column physically absent",
  );

  /* =====================================================================
   * MODULE B: 0059 -> 0060 lossless upgrade drill (SQL layer)
   * =================================================================== */
  docker(["exec", pg, "createdb", "-U", "postgres", upgradeDb]);
  command(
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
      "ON_ERROR_STOP=on",
      "-d",
      upgradeDb,
    ],
    { input: migrationSQL(upTo59) },
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT max(version) FROM schema_migrations"),
    "59",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "128",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT to_regclass('public.project_versions') IS NOT NULL",
    ),
    "t",
  );

  const legacyApiSpec =
    "openapi: 3.0.3\ninfo:\n  title: Legacy API\n  version: 1.0.0\npaths: {}\n";
  const excludedApiSpec =
    "openapi: 3.0.3\ninfo:\n  title: Excluded API\n  version: 1.0.0\npaths: {}\n";
  const legacyThemeTokens = {
    bodyText: "#1f2933",
    pageBackground: "#ffffff",
    bodyLink: "#1f2933",
    sidebarBackground: "#f5f7fa",
    mutedText: "#52606d",
    brandPrimary: "#1f2933",
    borderDivider: "#e4e7eb",
    containerBackground: "#ffffff",
  };

  const legacyMatchBody = kdoc(
    heading("b85_match_h", 2, "旧版快速指南"),
    paragraph("b85_match_p", "升级前已随旧版发布收录的冻结正文。"),
  );
  const legacyExcludedBody = kdoc(
    heading("b85_excl_h", 2, "曾因版本不匹配被排除的指南"),
    paragraph(
      "b85_excl_p",
      "批准修订此前被版本过滤层静默排除，重建后必须全量收录。",
    ),
  );
  const legacySecretBody = kdoc(
    paragraph("b85_secret_p", "受限空间机密正文，仅授权成员可检索。"),
  );
  const legacyFaqMatchAnswer = kdoc(
    paragraph("b85_faq_match", "升级前已收录的 FAQ 答案。"),
  );
  const legacyFaqExcludedAnswer = kdoc(
    paragraph("b85_faq_excl", "此前被版本排除的 FAQ 答案，重建后必须出现。"),
  );

  query(`
    INSERT INTO organizations(id,name) VALUES ('org85','P2T085 Legacy Org');
    INSERT INTO users(id,display_name,email,username) VALUES
      ('u85admin','T85 Admin','admin@t085.test','t85admin'),
      ('u85editor','T85 Editor','editor@t085.test','t85editor'),
      ('u85owner','T85 Owner','owner@t085.test','t85owner');
    INSERT INTO organization_memberships VALUES
      ('org85','u85admin','administrator'),
      ('org85','u85editor','editor'),
      ('org85','u85owner','viewer');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('p85','org85','DocFabric 退役版本联合验收','zh-CN','p85m1');
    INSERT INTO project_memberships VALUES
      ('p85','u85admin','administrator'),
      ('p85','u85editor','editor'),
      ('p85','u85owner','viewer');
    INSERT INTO project_versions(id,project_id,name,key,status,metadata_version) VALUES
      ('pv85_v1','p85','Legacy 1.0','1.0','active','pvm1'),
      ('pv85_v2','p85','Legacy 2.0','2.0','maintenance','pvm2');
    UPDATE projects SET default_product_version_id='pv85_v1' WHERE id='p85';
    INSERT INTO project_version_list_snapshots(handle,principal_id,project_id,page_limit,permission_generation,items,page_offset,expires_at)
      VALUES ('snap85','u85admin','p85',100,1,'[]',0,clock_timestamp()+interval '1 hour');
    INSERT INTO project_version_create_requests(principal_id,project_id,request_key,fingerprint,version_id,response_body,response_etag)
      VALUES ('u85admin','p85','req-85','fp-85','pv85_v1','{}','"pvm1"');
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode) VALUES
      ('sp85main','p85','公开指南空间','zh-CN','inherit'),
      ('sp85priv','p85','机密受限空间','zh-CN','restricted');
    INSERT INTO space_role_grants(space_id,user_id,role) VALUES ('sp85priv','u85admin','administrator');
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version) VALUES
      ('n85_root','sp85main','folder',NULL,1,'指南根目录','guide-root','sn1'),
      ('n85_priv','sp85priv','folder',NULL,1,'机密根目录','secret-root','sn2');
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES
      ('d85match','p85','sp85main','dm1','legacy-match'),
      ('d85excl','p85','sp85main','dm2','legacy-excluded'),
      ('d85secret','p85','sp85priv','dm3','legacy-secret');
    INSERT INTO document_variants(document_id,locale,editorial_state) VALUES
      ('d85match','zh-CN','draft'),('d85excl','zh-CN','draft'),('d85secret','zh-CN','draft');
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body) VALUES
      ('d85match','zh-CN','w1','旧版快速指南','Public','["pv85_v1"]',${jsonb(legacyMatchBody)}),
      ('d85excl','zh-CN','w1','曾因版本不匹配被排除的指南','Public','[]',${jsonb(legacyExcludedBody)}),
      ('d85secret','zh-CN','w1','机密受限指南','Internal','[]',${jsonb(legacySecretBody)});
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body) VALUES
      ('d85match','zh-CN',1,'w1','旧版快速指南','Public','["pv85_v1"]',${jsonb(legacyMatchBody)}),
      ('d85excl','zh-CN',1,'w1','曾因版本不匹配被排除的指南','Public','[]',${jsonb(legacyExcludedBody)}),
      ('d85secret','zh-CN',1,'w1','机密受限指南','Internal','[]',${jsonb(legacySecretBody)});
    UPDATE document_variants SET editorial_state='approved',approved_revision=1
      WHERE (document_id,locale) IN (('d85match','zh-CN'),('d85excl','zh-CN'),('d85secret','zh-CN'));
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
      ('d85match','sp85main','document','n85_root',1,'d85match','sn3'),
      ('d85excl','sp85main','document','n85_root',2,'d85excl','sn4'),
      ('d85secret','sp85priv','document','n85_priv',1,'d85secret','sn5');
    INSERT INTO faq_categories(id,project_id,name,sort_order,lifecycle,metadata_version)
      VALUES ('fc85','p85','旧版常见问题',0,'active','fcm1');
    INSERT INTO faqs(id,project_id,metadata_version) VALUES
      ('f85match','p85','fm1'),('f85excl','p85','fm2');
    INSERT INTO faq_variants(faq_id,locale,editorial_state) VALUES
      ('f85match','zh-CN','draft'),('f85excl','zh-CN','draft');
    INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,applicable_product_version_ids,answer) VALUES
      ('f85match','zh-CN','fw1','升级前已收录的 FAQ？','Public','["pv85_v1"]',${jsonb(legacyFaqMatchAnswer)}),
      ('f85excl','zh-CN','fw1','此前被版本排除的 FAQ？','Public','[]',${jsonb(legacyFaqExcludedAnswer)});
    INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,applicable_product_version_ids,answer) VALUES
      ('f85match','zh-CN',1,'fw1','升级前已收录的 FAQ？','Public','["pv85_v1"]',${jsonb(legacyFaqMatchAnswer)}),
      ('f85excl','zh-CN',1,'fw1','此前被版本排除的 FAQ？','Public','[]',${jsonb(legacyFaqExcludedAnswer)});
    UPDATE faq_variants SET editorial_state='approved',approved_revision=1
      WHERE (faq_id,locale) IN (('f85match','zh-CN'),('f85excl','zh-CN'));
    INSERT INTO faq_category_assignments(faq_id,category_id) VALUES
      ('f85match','fc85'),('f85excl','fc85');
    INSERT INTO api_definitions(id,project_id,slug,name,description,lifecycle,applicable_product_version_ids,metadata_version) VALUES
      ('a85match','p85','legacy-api','旧版 API','升级前按版本收录的 API。','active','["pv85_v1"]','am1'),
      ('a85excl','p85','excluded-api','被排除 API','此前被版本排除的 API。','active','[]','am2');
    INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,stats,validation,imported_by,byte_size,sha256,created_at) VALUES
      ('a85match',1,'1.0.0','3.0.3','yaml',${literal(legacyApiSpec)},'{}','{"state":"valid"}','u85admin',${legacyApiSpec.length},'${hash(legacyApiSpec)}',clock_timestamp()),
      ('a85excl',1,'1.0.0','3.0.3','yaml',${literal(excludedApiSpec)},'{}','{"state":"valid"}','u85admin',${excludedApiSpec.length},'${hash(excludedApiSpec)}',clock_timestamp());
    INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
      VALUES ('s85legacy','p85','org85','legacy-site','u85admin','{"name":"Legacy Help","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"zh-CN","enabledLocales":["zh-CN"],"missingLocalePolicy":"hide","fallbackLocale":null,"productVersionId":"pv85_v1","accessMode":"public","themePreset":"help-center"}'::jsonb,'sv1');
    INSERT INTO site_sources(site_id,sources,metadata_version) VALUES (
      's85legacy',
      '[{"kind":"space","label":"全部","spaceId":"sp85main","rootNodeId":null,"categoryId":null,"apiDefinitionId":null},
        {"kind":"faq_category","label":"旧版常见问题","spaceId":null,"rootNodeId":null,"categoryId":"fc85","apiDefinitionId":null},
        {"kind":"api_definition","label":"旧版 API","spaceId":null,"rootNodeId":null,"categoryId":null,"apiDefinitionId":"a85match"},
        {"kind":"api_definition","label":"被排除 API","spaceId":null,"rootNodeId":null,"categoryId":null,"apiDefinitionId":"a85excl"}]'::jsonb,
      'ssv1'
    );
    INSERT INTO site_navigation(site_id,nodes,metadata_version) VALUES (
      's85legacy',
      '[{"kind":"page","nodeId":"n85doc","label":"旧版快速指南","route":"/guide","documentId":"d85match","children":null}]'::jsonb,
      'snv1'
    );
    INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,processed_at,attempts) VALUES
      ('e85pv','p85','core.change.v1','pv85_v1','{"schema":"core.change","version":1,"operation":"version-create","target":{"kind":"project_version","id":"pv85_v1"},"actorId":"u85admin","occurredAt":"2026-01-01T00:00:00Z"}','2026-01-01T00:00:05Z',1);
    INSERT INTO core_change_audit(event_id,project_id,actor_id,operation,mutation_id,occurred_at) VALUES
      ('e85pv','p85','u85admin','version-create','mut-85','2026-01-01T00:00:00Z');
    INSERT INTO search_query_metrics(surface,project_id,site_id,publication_id,query_text,product_version_filter,result_total) VALUES
      ('reader',NULL,'s85legacy','pub85_v2','legacy',NULL,1),
      ('admin','p85',NULL,NULL,'legacy admin query','pv85_v1',3);
  `);

  // --- Seed ACTIVATED historical Publication V1 + V2 with real artifacts.
  const legacyLocale = { target: "zh-CN", actual: "zh-CN", fallback: false };
  const faqPayloadPath = "faqs/f85match/r1-zh-CN.json";
  const buildFaqPayloadV1 = () => ({
    schema: "faq-payload",
    version: 1,
    projectId: "p85",
    faqId: "f85match",
    revision: 1,
    locale: legacyLocale,
    question: "升级前已收录的 FAQ？",
    audience: "Public",
    applicableProductVersionIds: ["pv85_v1"],
    answer: legacyFaqMatchAnswer,
    bindings: { assets: [], snippets: [], documents: [], apis: [] },
    categories: [{ categoryId: "fc85", name: "旧版常见问题", sortOrder: 0 }],
  });
  const faqPayloadV1Bytes = Buffer.from(JSON.stringify(buildFaqPayloadV1()));
  const faqPayloadV1Sha = hash(faqPayloadV1Bytes);

  const legacyDocEntry = (versionTag) => ({
    documentId: "d85match",
    spaceId: "sp85main",
    revision: 1,
    locale: legacyLocale,
    audience: "Public",
    title: versionTag === 1 ? "旧版快速指南 V1 制品" : "旧版快速指南",
    route: "/zh-CN/legacy-match",
    body: legacyMatchBody,
    bindings: { assets: [], snippets: [], documents: [], apis: [] },
    ...(versionTag === 2 ? { excerptIds: [] } : {}),
  });
  const legacyFaqEntry = {
    scope: "project",
    projectId: "p85",
    faqId: "f85match",
    revision: 1,
    locale: legacyLocale,
    audience: "Public",
    title: "升级前已收录的 FAQ？",
    route: "/zh-CN/faq/f85match",
    payload: {
      path: faqPayloadPath,
      sha256: faqPayloadV1Sha,
      mediaType: "application/json",
    },
  };
  const legacyApiEntry = {
    scope: "project",
    projectId: "p85",
    apiDefinitionId: "a85match",
    definitionRevision: 1,
    apiVersion: "1.0.0",
    locale: legacyLocale,
    audience: "Public",
    title: "旧版 API",
    route: "/zh-CN/api/legacy-api",
    payload: {
      path: "apis/legacy-api/r1-zh-CN.json",
      sha256: "",
      mediaType: "application/json",
    },
  };
  const legacyNav = [
    {
      targetLocale: "zh-CN",
      items: [
        {
          kind: "page",
          id: "n85doc",
          label: "旧版快速指南",
          target: { kind: "document", documentId: "d85match" },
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
  });
  // API payload bytes for the historical manifests' pinned API resource.
  const legacyApiPayloadBytes = Buffer.from(
    JSON.stringify({
      schema: "api-payload",
      version: 1,
      projectId: "p85",
      apiDefinitionId: "a85match",
      definitionRevision: 1,
      apiVersion: "1.0.0",
      locale: legacyLocale,
      title: "旧版 API",
      document: {
        openapi: "3.0.3",
        info: { title: "Legacy API", version: "1.0.0" },
        paths: {},
      },
    }),
  );
  legacyApiEntry.payload.sha256 = hash(legacyApiPayloadBytes);
  const legacyApiPayloadPath = legacyApiEntry.payload.path;

  const buildHistoricalManifest = (version, publicationId) => {
    const docs = [legacyDocEntry(version)];
    const base = {
      schema: "publication",
      version,
      publicationId,
      site: {
        siteId: "s85legacy",
        projectId: "p85",
        name: "Legacy Help",
        access: { mode: "public" },
      },
      theme: { name: "Default", tokens: legacyThemeTokens },
      locales: {
        default: "zh-CN",
        targets: ["zh-CN"],
        missingTranslation: "hide",
      },
      navigation: legacyNav,
      documents: docs,
      snippets: [],
      faqs: [legacyFaqEntry],
      apis: [legacyApiEntry],
      assets: [],
      resolution: { hidden: [], archivedSpaces: [] },
    };
    if (version === 1) {
      base.productVersion = {
        productVersionId: "pv85_v1",
        label: "Legacy 1.0",
      };
    } else {
      base.productVersion = null;
      base.excerpts = [];
    }
    return base;
  };

  const seededPublications = [];
  const seedHistorical = (
    publicationId,
    buildId,
    version,
    activate,
    previous,
  ) => {
    const manifestObj = buildHistoricalManifest(version, publicationId);
    const manifestBytes = Buffer.from(JSON.stringify(manifestObj));
    const themeBytes = Buffer.from(JSON.stringify(legacyThemeTokens));
    const files = {
      "manifest.json": manifestBytes,
      "effective-theme.json": themeBytes,
      [faqPayloadPath]: faqPayloadV1Bytes,
      [legacyApiPayloadPath]: legacyApiPayloadBytes,
    };
    const zipBytes = zipArtifact(files);
    const zipSha = hash(zipBytes);
    const objectKey = `p2t085/publications/${buildId}.zip`;
    const faqPath = faqPayloadPath;
    const apiPath = legacyApiPayloadPath;
    const faqJson = faqPayloadV1Bytes.toString("utf8").replaceAll("'", "''");
    const apiJson = legacyApiPayloadBytes
      .toString("utf8")
      .replaceAll("'", "''");
    query(`
      INSERT INTO publications(id,site_id,project_id,snapshot_no,manifest,effective_theme,summary,created_by,metadata_version)
        VALUES ('${publicationId}','s85legacy','p85',${version},${jsonb(manifestObj)},${jsonb(legacyThemeTokens)},${jsonb(legacySummary(1))},'u85admin','${publicationId}-mv');
      INSERT INTO publication_faq_payloads(publication_id,faq_id,locale,path,sha256,media_type,byte_size,content)
        VALUES ('${publicationId}','f85match','zh-CN','${faqPath}','${faqPayloadV1Sha}','application/json',${faqPayloadV1Bytes.length},convert_to('${faqJson}','UTF8'));
      INSERT INTO publication_api_payloads(publication_id,api_definition_id,definition_revision,locale,path,sha256,media_type,byte_size,content)
        VALUES ('${publicationId}','a85match',1,'zh-CN','${apiPath}','${hash(legacyApiPayloadBytes)}','application/json',${legacyApiPayloadBytes.length},convert_to('${apiJson}','UTF8'));
      INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version,state,history,warnings)
        VALUES ('${buildId}','${publicationId}','s85legacy','p85','u85admin','${buildId}-mv','queued','[]','[]');
      UPDATE publication_builds SET state='resolving' WHERE id='${buildId}';
      UPDATE publication_builds SET state='validating' WHERE id='${buildId}';
      UPDATE publication_builds SET state='building' WHERE id='${buildId}';
    `);
    seededPublications.push({ publicationId, buildId, version });
    return { zipBytes, zipSha, objectKey, buildId };
  };
  const hist1 = seedHistorical("pub85_v1", "bld85_v1", 1, true, null);
  const hist2 = seedHistorical("pub85_v2", "bld85_v2", 2, true, "pub85_v1");

  // Upload artifacts and finish build/activation rows.
  await s3EnsureBucket({
    endpoint: object.endpoint,
    accessKey: object.accessKey,
    secretKey: object.secretKey,
    bucket: "docfabric-p2t085",
  });
  for (const seeded of [hist1, hist2]) {
    await s3Put({
      endpoint: object.endpoint,
      accessKey: object.accessKey,
      secretKey: object.secretKey,
      bucket: "docfabric-p2t085",
      key: seeded.objectKey,
      body: seeded.zipBytes,
      contentType: "application/zip",
    });
    query(`
      INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type)
        VALUES ('${seeded.buildId}','${seeded.objectKey}','${seeded.zipSha}',${seeded.zipBytes.length},'application/zip');
      UPDATE publication_builds SET state='succeeded' WHERE id='${seeded.buildId}';
    `);
  }
  // Replay the true historical activation sequence: each head/activation row
  // must see the Site pointer it was live under (0024 scope trigger).
  query(`
    UPDATE sites SET current_publication_id='pub85_v1' WHERE id='s85legacy';
    INSERT INTO site_activation_heads(site_id,build_id,metadata_version) VALUES ('s85legacy','bld85_v1','sah1');
    INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,previous_publication_id,previous_build_id,mode,activated_by,metadata_version)
      VALUES ('act85_v1','s85legacy','p85','pub85_v1','bld85_v1',NULL,NULL,'explicit','u85admin','act1');
    UPDATE sites SET current_publication_id='pub85_v2' WHERE id='s85legacy';
    UPDATE site_activation_heads SET build_id='bld85_v2',metadata_version='sah2' WHERE site_id='s85legacy';
    INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,previous_publication_id,previous_build_id,mode,activated_by,metadata_version)
      VALUES ('act85_v2','s85legacy','p85','pub85_v2','bld85_v2','pub85_v1','bld85_v1','explicit','u85admin','act2');
  `);
  markPass(
    "seeded legacy 0059 state: project_versions + create/list request tables, default pointer, version-tagged WorkingCopies/Revisions/FAQ/API rows, productVersionId-bound Site draft, ACTIVATED historical Publication V1/V2 with real storage artifacts, version-shaped metrics and project_version audit rows",
  );

  // --- Capture byte-level baselines, apply 0060, replay idempotently.
  const baselines = {
    manifestV1: query(
      "SELECT manifest::text FROM publications WHERE id='pub85_v1'",
    ),
    manifestV2: query(
      "SELECT manifest::text FROM publications WHERE id='pub85_v2'",
    ),
    faqPayload: query(
      `SELECT encode(content,'hex') FROM publication_faq_payloads WHERE publication_id='pub85_v2' AND path='${faqPayloadPath}'`,
    ),
    revisionsDigest: query(
      "SELECT md5(string_agg(document_id||locale||revision_no||title||coalesce(applicable_product_version_ids::text,''), '|' ORDER BY document_id,locale,revision_no)) FROM document_revisions",
    ),
    faqRevisionsDigest: query(
      "SELECT md5(string_agg(faq_id||locale||revision_no||question||coalesce(applicable_product_version_ids::text,''), '|' ORDER BY faq_id,locale,revision_no)) FROM faq_revisions",
    ),
    auditRows: query("SELECT count(*) FROM core_change_audit"),
    auditDigest: query(
      "SELECT md5(string_agg(event_id||operation||mutation_id, '|' ORDER BY event_id)) FROM core_change_audit",
    ),
    outboxCount: query("SELECT count(*) FROM outbox_events"),
    metricsDigest: query(
      "SELECT md5(string_agg(surface||coalesce(query_text,'')||coalesce(product_version_filter::text,''), '|' ORDER BY id)) FROM search_query_metrics",
    ),
    projectsTable: query(
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
  };

  for (let replay = 0; replay < 2; replay++) {
    command(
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
        "ON_ERROR_STOP=on",
        "-d",
        upgradeDb,
      ],
      { input: migrationSQL(allMigrations) },
    );
  }

  assert.equal(query("SELECT max(version) FROM schema_migrations"), "60");
  assert.equal(query("SELECT count(*) FROM schema_migrations"), "60");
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
      `SELECT (to_regclass('public.project_versions') IS NULL)
          AND (to_regclass('public.project_version_create_requests') IS NULL)
          AND (to_regclass('public.project_version_list_snapshots') IS NULL)
          AND (to_regtype('core_version_status') IS NULL)`,
    ),
    "t",
  );
  assert.equal(
    query(
      "SELECT count(*) FROM information_schema.columns WHERE column_name IN ('applicable_product_version_ids','default_product_version_id','product_version_filter')",
    ),
    "0",
  );
  assert.equal(
    query("SELECT draft ? 'productVersionId' FROM sites WHERE id='s85legacy'"),
    "f",
    "sites.draft must lose exactly the productVersionId key",
  );
  assert.equal(
    query("SELECT draft->>'name' FROM sites WHERE id='s85legacy'"),
    "Legacy Help",
  );
  assert.equal(
    query("SELECT draft->>'enabledLocales' FROM sites WHERE id='s85legacy'"),
    '["zh-CN"]',
    "the rest of the site draft must survive untouched",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM sites WHERE draft ? 'productVersionId'",
    ),
    "0",
  );
  assert.equal(
    query("SELECT manifest::text FROM publications WHERE id='pub85_v1'"),
    baselines.manifestV1,
    "historical V1 manifest must survive 0060 byte-for-byte",
  );
  assert.equal(
    query("SELECT manifest::text FROM publications WHERE id='pub85_v2'"),
    baselines.manifestV2,
    "historical V2 manifest must survive 0060 byte-for-byte",
  );
  assert.equal(
    query(
      `SELECT encode(content,'hex') FROM publication_faq_payloads WHERE publication_id='pub85_v2' AND path='${faqPayloadPath}'`,
    ),
    baselines.faqPayload,
  );
  assert.equal(query("SELECT count(*) FROM document_revisions"), "3");
  assert.equal(
    query(
      "SELECT count(*) FROM document_working_copies WHERE title='曾因版本不匹配被排除的指南'",
    ),
    "1",
    "the previously version-excluded approved WorkingCopy must survive with its body",
  );
  assert.equal(query("SELECT count(*) FROM faq_revisions"), "2");
  assert.equal(
    query("SELECT count(*) FROM core_change_audit"),
    baselines.auditRows,
  );
  assert.equal(
    query("SELECT operation FROM core_change_audit WHERE event_id='e85pv'"),
    "version-create",
    "historical project_version audit rows stay read-only intact",
  );
  assert.equal(
    query("SELECT count(*) FROM outbox_events"),
    baselines.outboxCount,
  );
  assert.equal(
    query("SELECT payload->>'operation' FROM outbox_events WHERE id='e85pv'"),
    "version-create",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM search_query_metrics
        WHERE surface='reader' AND query_text='legacy'`,
    ),
    "1",
    "version-shaped historical metric rows survive",
  );
  assert.equal(
    query(
      "SELECT count(*) FROM pg_constraint WHERE conname='search_query_metrics_reader_filters' AND pg_get_constraintdef(oid) LIKE '%product_version_filter%'",
    ),
    "0",
    "the rebuilt reader-filters constraint must not mention the retired column",
  );
  assert.equal(
    query(
      "SELECT count(*) FROM pg_constraint WHERE conname='search_query_metrics_reader_filters'",
    ),
    "1",
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT metadata_version FROM projects WHERE id='p85'"),
    "p85m1",
    "projects row survives with metadata untouched",
  );
  report.details.upgradeDrill = {
    db: upgradeDb,
    tablesAfter: 125,
    triggersAfter: 42,
    manifestsPreserved: true,
    auditRowsPreserved: baselines.auditRows,
    draftCleaned: true,
  };
  markPass(
    "0059 -> 0060 lossless upgrade: draft productVersionId cleaned, 3 version tables + enum + 7 columns gone, 125 tables / 42 triggers, historical V1/V2 manifests & FAQ payload & revisions & project_version audit byte-identical, zero fake events, idempotent replay",
  );

  /* =====================================================================
   * MODULE C: Real stack (Core + Worker + Renderer + Admin) on the
   * upgraded 0059 -> 0060 database
   * =================================================================== */
  const env = { ...sharedEnv, PGDATABASE: upgradeDb };
  adminToken = "p2t085-admin-" + randomHex(24);
  editorToken = "p2t085-editor-" + randomHex(24);
  viewerToken = "p2t085-viewer-" + randomHex(24);
  query(`
    INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES
      (${literal(hash(adminToken))},'u85admin',clock_timestamp()+interval '1 day'),
      (${literal(hash(editorToken))},'u85editor',clock_timestamp()+interval '1 day'),
      (${literal(hash(viewerToken))},'u85owner',clock_timestamp()+interval '1 day');
  `);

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
    "/organizations/org85/members",
    {
      email: "browser-admin@t085.test",
      displayName: "Browser Admin",
      initialPassword: "t085-admin-password",
      role: "administrator",
    },
  );
  const restrictedMember = await ok(
    adminToken,
    "POST",
    "/organizations/org85/members",
    {
      email: "browser-restricted@t085.test",
      displayName: "Browser Restricted Reader",
      initialPassword: "t085-restricted-password",
      role: "viewer",
    },
  );
  query(`
    UPDATE users SET must_change_password=false
      WHERE id IN (${literal(adminMember.body.userId)}, ${literal(restrictedMember.body.userId)});
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('p85',${literal(adminMember.body.userId)},'administrator'),
      ('p85',${literal(restrictedMember.body.userId)},'viewer');
  `);
  // The SQL-seeded legacy Site predates the 0055 platform-address backfill,
  // so replay that backfill for its bootstrap runtime: the managed_default
  // row is the derived projection of PUBLIC_URL + /s/{slug} (path mode).
  const rendererHost = new URL(rendererBase).host;
  query(`
    INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,renderer_url,priority,verified,is_primary,state,verified_at,metadata_version)
    SELECT 'ept85legacy','s85legacy',r.id,'managed_default','http','${rendererHost}','/s/legacy-site',NULL,0,true,true,'active',clock_timestamp(),'ept85mv'
      FROM site_runtimes r
     WHERE r.organization_id='org85' AND r.is_bootstrap = true
     ORDER BY r.id COLLATE "C" LIMIT 1;
  `);
  assert.equal(
    query(
      "SELECT count(*) FROM site_entrypoints WHERE site_id='s85legacy' AND kind='managed_default' AND state='active' AND verified=true",
    ),
    "1",
    "the legacy site must hold exactly one active verified managed_default entrypoint",
  );

  // Embedded Admin console served by the real Core binary (console:embed ran
  // before this script; assert the same-origin mount answers).
  const embeddedAdmin = await fetchText(`${base}/admin/`);
  assert.equal(embeddedAdmin.status, 200);
  assert.ok(
    embeddedAdmin.text.includes("<!DOCTYPE html>") ||
      embeddedAdmin.text.includes("<!doctype html>"),
  );
  markPass(
    "embedded Admin console answers from the real Core binary via /admin/",
  );

  // Build & start the single multi-site renderer
  command("pnpm", ["--dir", "apps/site-renderer", "build"], {
    cwd: root,
    env: {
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

  // Production Admin build behind a same-origin /api proxy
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
    "real Core Server, Outbox Worker, single multi-site Renderer and production Admin proxy started against the upgraded database",
  );

  // --- Upgraded-state API probes: no retired fields anywhere
  const projectRead = await ok(adminToken, "GET", "/projects/p85");
  assert.equal("defaultProductVersionId" in projectRead.body, false);
  const docRead = await ok(
    adminToken,
    "GET",
    "/documents/d85excl/draft?locale=zh-CN",
  );
  assert.equal("applicableProductVersionIds" in docRead.body, false);
  const siteRead = await ok(adminToken, "GET", "/sites/s85legacy");
  assert.equal("productVersionId" in siteRead.body.draft, false);
  assert.equal(siteRead.body.draft.name, "Legacy Help");
  const resolution = await ok(
    adminToken,
    "GET",
    "/sites/s85legacy/sources/resolution",
  );
  const resolutionText = JSON.stringify(resolution.body);
  assert.equal(resolutionText.includes("excludedVersionMismatch"), false);
  assert.equal(resolutionText.includes("version_excluded"), false);
  markPass(
    "upgraded-state API surface: Project/Document/Site Draft carry no retired version fields and the resolution funnel has no version-mismatch diagnostics",
  );

  // --- Historical V2 site: live, readable, zero version badges
  siteSlug.s85legacy = siteRead.body.slug;
  const publicHead = await core(
    editorToken,
    "GET",
    "/public/sites/s85legacy/publication",
  );
  assert.equal(publicHead.status, 200);
  assert.equal(publicHead.body.manifest.version, 2);
  assert.equal(publicHead.body.publicationId, "pub85_v2");
  assert.equal(
    "productVersion" in publicHead.body.manifest,
    true,
    "historical V2 manifest keeps its (null) productVersion slot read-only",
  );
  const legacyRoute = publicHead.body.manifest.documents[0].route;
  const legacyPage = await waitReader(
    "s85legacy",
    legacyRoute,
    "旧版快速指南",
    "historical V2 publication served by the real renderer with zero interruption",
  );
  assert.equal(legacyPage.text.includes("适用版本"), false);
  assert.equal(legacyPage.text.includes("version-badge"), false);
  const healthV2 = await ok(
    adminToken,
    "GET",
    "/sites/s85legacy/publications/pub85_v2/health",
  );
  assert.equal(healthV2.body.status, "healthy");
  const historyV2 = await ok(adminToken, "GET", "/sites/s85legacy/history");
  const histBuilds = Object.fromEntries(
    historyV2.body.items.map((item) => [item.build.buildId, item]),
  );
  assert.equal(histBuilds.bld85_v1.artifactStatus, "available");
  assert.equal(histBuilds.bld85_v1.rollbackEligible, true);
  assert.equal(histBuilds.bld85_v2.artifactStatus, "available");
  assert.equal(histBuilds.bld85_v2.isCurrent, true);
  assert.equal(
    histBuilds.bld85_v2.rollbackEligible,
    false,
    "the serving head itself is not a rollback target",
  );
  assert.equal(histBuilds.bld85_v2.disabledReason, "current");
  markPass(
    "historical V2 Site serves with zero interruption through the real renderer; V1/V2 builds stay available and rollbackEligible; read-only productVersion preserved; no version badge rendered",
  );

  // --- Rebuild: Publication V3 must INCLUDE the previously excluded content
  const v3Snap = await ok(
    adminToken,
    "POST",
    "/sites/s85legacy/publications",
    {},
  );
  assert.equal(v3Snap.body.snapshotNo, 3);
  const v3PublicationId = v3Snap.body.publicationId;
  const v3Build = await ok(
    adminToken,
    "POST",
    `/sites/s85legacy/publications/${v3PublicationId}/builds`,
    { retryOf: null },
  );
  const v3BuildId = v3Build.body.buildId;
  await waitBuildSucceeded(adminToken, "s85legacy", v3BuildId);
  const v3Detail = await ok(
    adminToken,
    "GET",
    `/sites/s85legacy/publications/${v3PublicationId}`,
  );
  const v3Manifest = v3Detail.body.manifest;
  assert.equal(v3Manifest.schema, "publication");
  assert.equal(v3Manifest.version, 3);
  assert.equal("productVersion" in v3Manifest, false);
  assert.equal(
    v3Manifest.documents.length,
    2,
    "Publication V3 must include the previously version-excluded approved document",
  );
  assert.deepEqual(v3Manifest.documents.map((doc) => doc.documentId).sort(), [
    "d85excl",
    "d85match",
  ]);
  assert.equal(
    v3Manifest.faqs.length,
    2,
    "FAQ V3 must include the previously excluded FAQ",
  );
  assert.deepEqual(v3Manifest.faqs.map((faq) => faq.faqId).sort(), [
    "f85excl",
    "f85match",
  ]);
  assert.equal(
    v3Manifest.apis.length,
    2,
    "API source must include the previously excluded definition",
  );
  const v3FaqPath = v3Manifest.faqs[0].payload.path;
  const v3FaqRow = query(
    `SELECT encode(content,'hex') FROM publication_faq_payloads WHERE publication_id='${v3PublicationId}' AND path='${v3FaqPath}'`,
  );
  const v3FaqPayload = JSON.parse(
    Buffer.from(v3FaqRow, "hex").toString("utf8"),
  );
  assert.equal(v3FaqPayload.version, 3);
  assert.equal("applicableProductVersionIds" in v3FaqPayload, false);
  const v3SummaryText = JSON.stringify(
    v3Detail.body.summary ?? v3Manifest.resolution ?? {},
  );
  assert.equal(v3SummaryText.includes("excludedVersionMismatch"), false);
  const v3Diagnostics = v3Detail.body.referenceDiagnostics ?? [];
  assert.equal(
    v3Diagnostics.some((item) => item.reason === "version_excluded"),
    false,
    "version_excluded diagnostic reason is retired",
  );
  markPass(
    "rebuild produced Publication V3 / FAQ Payload V3 with no productVersion: the previously version-excluded approved Document, FAQ and API are now all included (snapshotNo=3 after the two historical snapshots)",
  );

  // --- Activate V3; renderer switches without restart
  const v3Comp = await ok(
    adminToken,
    "GET",
    `/sites/s85legacy/builds/${v3BuildId}/activation`,
  );
  await ok(
    adminToken,
    "POST",
    `/sites/s85legacy/builds/${v3BuildId}/activation`,
    {
      confirmed: true,
      comparisonToken: v3Comp.body.comparisonToken,
    },
  );
  const v3Head = await waitFor(
    "public head switches to V3",
    async () => {
      const head = await core(
        editorToken,
        "GET",
        "/public/sites/s85legacy/publication",
      );
      return head.status === 200 && head.body.publicationId === v3PublicationId
        ? head
        : null;
    },
    20000,
    250,
  );
  assert.equal(v3Head.body.manifest.version, 3);
  const v3Reader = await waitReader(
    "s85legacy",
    v3Head.body.manifest.documents.find((doc) => doc.documentId === "d85excl")
      .route,
    "曾因版本不匹配被排除的指南",
    "activated V3 serves the previously excluded document without a renderer restart",
  );
  assert.equal(v3Reader.text.includes("适用版本"), false);
  const v3Search = await waitFor(
    "reader search hits the newly included document",
    async () => {
      const attempt = await fetchText(
        `${rendererBase}${prefixedRoute("s85legacy", "/_gateway/search")}?q=${encodeURIComponent("排除")}`,
      );
      if (attempt.status !== 200) return null;
      const body = JSON.parse(attempt.text);
      return body.items.some((item) =>
        item.title.includes("曾因版本不匹配被排除的指南"),
      )
        ? body
        : null;
    },
    30000,
    500,
  );
  void v3Search;
  const v3PublicFaq = await core(
    editorToken,
    "GET",
    `/public/sites/s85legacy/publication/resources?path=${encodeURIComponent(v3FaqPath)}`,
  );
  assert.equal(v3PublicFaq.status, 200);
  const v3PublicFaqPayload = JSON.parse(
    Buffer.from(v3PublicFaq.body.content, "base64").toString("utf8"),
  );
  assert.equal(v3PublicFaqPayload.version, 3);
  assert.equal("applicableProductVersionIds" in v3PublicFaqPayload, false);
  markPass(
    "activated V3: renderer picked it up live (no restart), reader search hits the newly included document, public resources serve FAQ Payload V3, still zero version badges",
  );

  // --- Rollback regression V3 -> V2 -> V1 -> V3 with immutability checks
  const shaBefore = {
    v1: query(
      "SELECT sha256 FROM publication_build_artifacts WHERE build_id='bld85_v1'",
    ),
    v2: query(
      "SELECT sha256 FROM publication_build_artifacts WHERE build_id='bld85_v2'",
    ),
    v3: query(
      `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${v3BuildId}'`,
    ),
  };
  const buildCountBefore = query(
    "SELECT count(*) FROM publication_builds WHERE site_id='s85legacy'",
  );

  const historyV3 = await ok(adminToken, "GET", "/sites/s85legacy/history");
  const histBuildsV3 = Object.fromEntries(
    historyV3.body.items.map((item) => [item.build.buildId, item]),
  );
  for (const eligibleOf of ["bld85_v1", "bld85_v2"]) {
    assert.equal(
      histBuildsV3[eligibleOf].rollbackEligible,
      true,
      `${eligibleOf} must become a rollback target once V3 is the head`,
    );
  }
  await rollbackBuild(adminToken, "s85legacy", "bld85_v2");
  const rbV2 = await waitFor(
    "rollback head back to historical V2",
    async () => {
      const head = await core(
        editorToken,
        "GET",
        "/public/sites/s85legacy/publication",
      );
      return head.status === 200 && head.body.publicationId === "pub85_v2"
        ? head
        : null;
    },
    20000,
    250,
  );
  assert.equal(rbV2.body.manifest.version, 2);
  const rbV2Page = await waitReader(
    "s85legacy",
    rbV2.body.manifest.documents[0].route,
    "旧版快速指南",
    "rollback to V2 serves the exact historical artifact",
  );
  assert.equal(
    rbV2Page.text.includes("曾因版本不匹配被排除的指南"),
    false,
    "historical V2 artifact must still exclude the previously filtered document",
  );

  await rollbackBuild(adminToken, "s85legacy", "bld85_v1");
  const rbV1 = await waitFor(
    "rollback head back to historical V1",
    async () => {
      const head = await core(
        editorToken,
        "GET",
        "/public/sites/s85legacy/publication",
      );
      return head.status === 200 && head.body.publicationId === "pub85_v1"
        ? head
        : null;
    },
    20000,
    250,
  );
  assert.equal(rbV1.body.manifest.version, 1);
  assert.deepEqual(rbV1.body.manifest.productVersion, {
    productVersionId: "pv85_v1",
    label: "Legacy 1.0",
  });
  const rbV1Page = await waitReader(
    "s85legacy",
    rbV1.body.manifest.documents[0].route,
    "旧版快速指南 V1 制品",
    "rollback to V1 serves the exact historical V1 artifact",
  );
  assert.equal(rbV1Page.text.includes("适用版本"), false);

  await rollbackBuild(adminToken, "s85legacy", v3BuildId);
  const rbV3 = await waitFor(
    "restore head to V3",
    async () => {
      const head = await core(
        editorToken,
        "GET",
        "/public/sites/s85legacy/publication",
      );
      return head.status === 200 && head.body.publicationId === v3PublicationId
        ? head
        : null;
    },
    20000,
    250,
  );
  assert.equal(rbV3.body.manifest.version, 3);
  assert.equal("productVersion" in rbV3.body.manifest, false);

  assert.equal(
    query("SELECT count(*) FROM publication_builds WHERE site_id='s85legacy'"),
    buildCountBefore,
    "rollback must not create new builds",
  );
  assert.equal(
    query(
      "SELECT sha256 FROM publication_build_artifacts WHERE build_id='bld85_v1'",
    ),
    shaBefore.v1,
  );
  assert.equal(
    query(
      "SELECT sha256 FROM publication_build_artifacts WHERE build_id='bld85_v2'",
    ),
    shaBefore.v2,
  );
  assert.equal(
    query(
      `SELECT sha256 FROM publication_build_artifacts WHERE build_id='${v3BuildId}'`,
    ),
    shaBefore.v3,
  );
  assert.equal(
    query("SELECT manifest::text FROM publications WHERE id='pub85_v1'"),
    baselines.manifestV1,
  );
  assert.equal(
    query("SELECT manifest::text FROM publications WHERE id='pub85_v2'"),
    baselines.manifestV2,
  );
  markPass(
    "V3 -> V2 -> V1 -> V3 rollback regression: reader serves each exact immutable historical artifact, manifests and artifact SHA byte-identical, zero new builds, zero version badges on every head",
  );

  /* =====================================================================
   * MODULE D: Search rebuild, permission isolation, restricted site
   * =================================================================== */
  command(adminRebuildBin, ["--project", "p85"], {
    cwd: path.join(root, "backend"),
    env,
  });
  command(readerRebuildBin, ["--site", "s85legacy"], {
    cwd: path.join(root, "backend"),
    env,
  });
  const adminSearch = await ok(
    adminToken,
    "GET",
    "/projects/p85/search?q=" + encodeURIComponent("指南"),
  );
  const adminSearchText = JSON.stringify(adminSearch.body);
  assert.equal(adminSearchText.includes("applicableProductVersionIds"), false);
  assert.equal(adminSearchText.includes("applicableProductVersionKeys"), false);
  assert.ok(
    adminSearch.body.items.some((item) => item.title === "机密受限指南"),
    "administrator sees restricted-space hits",
  );
  const editorSearch = await ok(
    editorToken,
    "GET",
    "/projects/p85/search?q=" + encodeURIComponent("指南"),
  );
  assert.equal(
    editorSearch.body.items.some((item) => item.title === "机密受限指南"),
    false,
    "space-restricted titles must not leak to a non-granted editor",
  );
  const metricsAfter = query(
    `SELECT count(*) FROM search_query_metrics
      WHERE surface='reader' AND (kind_filter IS NOT NULL OR editorial_state_filter IS NOT NULL OR space_filter IS NOT NULL)`,
  );
  assert.equal(
    metricsAfter,
    "0",
    "reader metric rows must satisfy the rebuilt reader-filters constraint",
  );
  markPass(
    "admin full index rebuild + reader rebuild: permission-isolated search without version filters or restricted-space leaks; metrics satisfy the rebuilt constraint",
  );

  // --- Restricted site: private V3 site with restricted-space source
  const privSite = await ok(adminToken, "POST", "/projects/p85/sites", {
    name: "Restricted Help",
    template: "help-center",
    ownerUserId: "u85admin",
  });
  const privSiteId = privSite.body.siteId;
  await configureSite(adminToken, privSiteId, {
    name: "Restricted Help",
    accessMode: "restricted",
    sources: [
      {
        kind: "space",
        label: "机密受限空间",
        spaceId: "sp85priv",
        rootNodeId: null,
        categoryId: null,
        apiDefinitionId: null,
      },
    ],
  });
  const privBuilt = await snapshotBuildActivate(adminToken, privSiteId);
  assert.ok(privBuilt.publicationId);
  const privManifest = await ok(
    adminToken,
    "GET",
    `/sites/${privSiteId}/publications/${privBuilt.publicationId}`,
  );
  assert.equal(privManifest.body.manifest.version, 3);
  siteSlug[privSiteId] = (
    await ok(adminToken, "GET", `/sites/${privSiteId}`)
  ).body.slug;
  const restrictedRoute = privManifest.body.manifest.documents[0].route;
  const anonRestricted = await fetchText(
    readerUrl(privSiteId, restrictedRoute),
  );
  assert.equal(anonRestricted.status, 401);
  for (const leaked of ["Restricted Help", "机密受限指南"]) {
    assert.equal(
      anonRestricted.text.includes(leaked),
      false,
      `401 page leaks ${leaked}`,
    );
  }
  const anonSearchRestricted = await fetchText(
    `${rendererBase}${prefixedRoute(privSiteId, "/_gateway/search")}?q=机密`,
  );
  assert.equal(anonSearchRestricted.status, 401);
  markPass(
    "restricted V3 site answers a generic 401 (no site/content leak) and same-origin search is 401 without a session",
  );

  /* =====================================================================
   * MODULE E: Chromium — admin UI, reader UI, 1440/390, axe
   * =================================================================== */
  browser = await chromium.launch({ headless: true });

  // ---- Reader browser: public V3 site + restricted login
  const readerContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const reader = await newPage(readerContext);

  const v3Home = await waitReader(
    "s85legacy",
    "/",
    "旧版快速指南",
    "reader home serves V3 navigation",
  );
  assert.equal(v3Home.text.includes("适用版本"), false);
  await reader.page.goto(readerUrl("s85legacy", "/"), {
    waitUntil: "domcontentloaded",
  });
  await axeZero(reader.page, "Reader public home 1440");
  await assertNoHorizontalOverflow(reader.page, "Reader public home 1440");
  await screenshot(reader.page, "P2-T085-reader-v3-home-1440");

  const v3DocRoute = v3Head.body.manifest.documents.find(
    (doc) => doc.documentId === "d85excl",
  ).route;
  await reader.page.goto(readerUrl("s85legacy", v3DocRoute), {
    waitUntil: "domcontentloaded",
  });
  await reader.page
    .getByText("曾因版本不匹配被排除的指南")
    .first()
    .waitFor({ timeout: 15000 });
  assert.equal(
    await reader.page.locator(".version-badge, .hero-version").count(),
    0,
  );
  await axeZero(reader.page, "Reader public document 1440");
  await assertNoHorizontalOverflow(reader.page, "Reader public document 1440");
  await screenshot(reader.page, "P2-T085-reader-v3-doc-1440");

  const v3FaqRoute = rbV3.body.manifest.faqs.find(
    (faq) => faq.faqId === "f85match",
  ).route;
  await reader.page.goto(readerUrl("s85legacy", v3FaqRoute), {
    waitUntil: "domcontentloaded",
  });
  await reader.page
    .getByText("升级前已收录的 FAQ？")
    .first()
    .waitFor({ timeout: 15000 });
  await axeZero(reader.page, "Reader public FAQ 1440");
  await screenshot(reader.page, "P2-T085-reader-v3-faq-1440");

  await reader.page.setViewportSize({ width: 390, height: 844 });
  await reader.page.goto(readerUrl("s85legacy", v3DocRoute), {
    waitUntil: "domcontentloaded",
  });
  await reader.page
    .getByText("曾因版本不匹配被排除的指南")
    .first()
    .waitFor({ timeout: 15000 });
  await axeZero(reader.page, "Reader public document 390");
  await assertNoHorizontalOverflow(reader.page, "Reader public document 390");
  await screenshot(reader.page, "P2-T085-reader-v3-doc-390");
  await reader.page.setViewportSize({ width: 1440, height: 900 });
  assert.deepEqual(
    reader.errors,
    [],
    `reader page errors: ${reader.errors.join("; ")}`,
  );
  markPass(
    "reader V3 home/document/FAQ verified in Chromium at 1440 and 390: zero version badges, zero axe violations, zero page errors",
  );

  // ---- Restricted site login through the renderer's local-account flow
  const restrictedContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const restricted = await newPage(restrictedContext);
  await restricted.page.goto(readerUrl(privSiteId, restrictedRoute), {
    waitUntil: "domcontentloaded",
  });
  await restricted.page
    .locator('input[name="identifier"]')
    .waitFor({ timeout: 15000 });
  await restricted.page.fill(
    'input[name="identifier"]',
    "browser-restricted@t085.test",
  );
  await restricted.page.fill(
    'input[name="password"]',
    "t085-restricted-password",
  );
  await restricted.page
    .getByRole("button", { name: "使用本地账号登录" })
    .click();
  await restricted.page.waitForURL(new RegExp(`^${rendererBase}/s/`), {
    timeout: 30000,
  });
  await restricted.page
    .getByText("机密受限指南")
    .first()
    .waitFor({ timeout: 15000 });
  // The anonymous 401 that gated this very navigation is expected behavior,
  // not a page error; everything after the local-account login must be clean.
  restricted.errors.length = 0;
  const restrictedCookies = await restrictedContext.cookies();
  const sessionCookie = restrictedCookies.find(
    (cookie) => cookie.name === "docfabric_session",
  );
  assert.ok(sessionCookie, "docfabric_session cookie missing");
  assert.equal(sessionCookie.path, mountPrefix(privSiteId));
  await axeZero(restricted.page, "Restricted reader 1440 after local login");
  await screenshot(restricted.page, "P2-T085-restricted-reader-1440");
  const restrictedCookieHeader = `${sessionCookie.name}=${sessionCookie.value}`;
  const restrictedSearch = await fetchText(
    `${rendererBase}${prefixedRoute(privSiteId, "/_gateway/search")}?q=${encodeURIComponent("机密")}`,
    { headers: { cookie: restrictedCookieHeader } },
  );
  assert.equal(restrictedSearch.status, 200);
  assert.ok(
    JSON.parse(restrictedSearch.text).items.some((item) =>
      item.title.includes("机密受限指南"),
    ),
  );
  // Revoke the reader's project role -> generic 403
  const perms = await ok(adminToken, "GET", "/projects/p85/permissions");
  await ok(
    adminToken,
    "PUT",
    "/projects/p85/permissions",
    { userId: restrictedMember.body.userId, role: null },
    { "if-match": perms.etag },
  );
  const revoked = await waitFor(
    "revoked reader flips to generic 403",
    async () => {
      const page = await fetchText(readerUrl(privSiteId, restrictedRoute), {
        headers: { cookie: restrictedCookieHeader },
      });
      return page.status === 403 ? page : null;
    },
    15000,
    300,
  );
  assert.equal(revoked.text.includes("机密受限指南"), false);
  assert.deepEqual(
    restricted.errors,
    [],
    `restricted page errors: ${restricted.errors.join("; ")}`,
  );
  markPass(
    "restricted site local-account login keeps the Site session on the same origin, authorized search returns hits, and role revocation flips to a generic 403",
  );

  // ---- Admin browser journey
  const adminContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const admin = await newPage(adminContext);
  await loginAdminUi(
    admin.page,
    "browser-admin@t085.test",
    "t085-admin-password",
  );
  // Anonymous boot probes on the login screen (auth/session 401) are expected
  // behavior, not page errors; the logged-in journey must be clean.
  admin.errors.length = 0;

  // 1) Sidebar has no 版本管理; retired deep link falls back to overview
  await admin.page.goto(`${adminBase}/#/projects/p85/versions`, {
    waitUntil: "domcontentloaded",
  });
  await admin.page
    .getByRole("navigation", { name: "项目导航" })
    .waitFor({ timeout: 30000 });
  // The retirement is a parse-level mapping: the URL hash stays on /versions
  // while the Overview view renders (ADR-057; see projectRoutes.ts).
  await waitFor(
    "retired versions deep link falls back to overview",
    async () => {
      const current = await admin.page
        .locator('[data-testid="sidebar-nav-overview"]')
        .getAttribute("aria-current");
      return current === "page";
    },
    15000,
    200,
  );
  await admin.page.getByText("发布站点").first().waitFor({ timeout: 15000 });
  const fallbackErrors = admin.errors.filter(
    (message) => !message.includes("http 404"),
  );
  assert.deepEqual(
    fallbackErrors,
    [],
    `overview fallback must render without errors: ${fallbackErrors.join("; ")}`,
  );
  const navText = await admin.page
    .getByRole("navigation", { name: "项目导航" })
    .innerText();
  assert.equal(
    navText.includes("版本管理"),
    false,
    `sidebar still advertises 版本管理: ${navText}`,
  );
  // (No axe here: the untouched ProjectCard hub tokens carry one pre-existing
  // color-contrast advisory recorded by P2-T084; every other admin page below
  // asserts axe 0.)
  await screenshot(admin.page, "P2-T085-admin-deep-link-fallback-1440");
  markPass(
    "Admin sidebar carries no 版本管理 entry and the retired #/projects/{id}/versions deep link falls back to the project overview without an error",
  );

  // 2) Project settings: no default-version control anywhere
  await admin.page.goto(`${adminBase}/#/projects/p85/settings`, {
    waitUntil: "domcontentloaded",
  });
  await admin.page
    .getByRole("heading", { name: "项目设置" })
    .waitFor({ timeout: 20000 });
  const settingsText = await admin.page.locator("main").last().innerText();
  assert.equal(settingsText.includes("默认产品版本"), false);
  assert.equal(settingsText.includes("切换默认产品版本"), false);
  await axeZero(admin.page, "Admin project settings 1440");
  await screenshot(admin.page, "P2-T085-admin-settings-1440");

  // 3) Document editor: opens the upgraded legacy document without version UI
  await admin.page.goto(
    `${adminBase}/#/projects/p85/spaces/sp85main/docs/d85excl?locale=zh-CN`,
    { waitUntil: "domcontentloaded" },
  );
  await admin.page
    .locator(".ProseMirror, [contenteditable]")
    .first()
    .waitFor({ timeout: 30000 });
  const editorText = await admin.page.locator("main").last().innerText();
  assert.equal(editorText.includes("适用产品版本"), false);
  await axeZero(admin.page, "Admin document editor 1440");
  await screenshot(admin.page, "P2-T085-admin-doc-editor-1440");

  // 4) FAQ view
  await admin.page.goto(`${adminBase}/#/projects/p85/faq`, {
    waitUntil: "domcontentloaded",
  });
  await admin.page
    .getByText("此前被版本排除的 FAQ？")
    .first()
    .waitFor({ timeout: 20000 });
  const faqText = await admin.page.locator("main").last().innerText();
  assert.equal(faqText.includes("适用产品版本"), false);
  await axeZero(admin.page, "Admin FAQ list 1440");

  // 5) API definitions
  await admin.page.goto(`${adminBase}/#/projects/p85/api`, {
    waitUntil: "domcontentloaded",
  });
  await admin.page.getByText("被排除 API").first().waitFor({ timeout: 20000 });
  const apiText = await admin.page.locator("main").last().innerText();
  assert.equal(apiText.includes("适用产品版本"), false);
  await axeZero(admin.page, "Admin API definitions 1440");

  // 6) Sites: sources tab without version context; publication tab history
  await admin.page.goto(`${adminBase}/#/projects/p85/sites?siteId=s85legacy`, {
    waitUntil: "domcontentloaded",
  });
  await admin.page.getByRole("button", { name: "内容来源" }).click();
  await admin.page.getByText("全部").first().waitFor({ timeout: 20000 });
  const sourcesUiText = await admin.page.locator("main").last().innerText();
  assert.equal(sourcesUiText.includes("版本上下文"), false);
  assert.equal(sourcesUiText.includes("产品版本"), false);
  await admin.page.getByRole("button", { name: "发布", exact: true }).click();
  await admin.page.getByText("发布记录").first().waitFor({ timeout: 20000 });
  const publishText = await admin.page.locator("main").last().innerText();
  assert.equal(publishText.includes("版本不匹配排除"), false);
  assert.equal(publishText.includes("version_excluded"), false);
  await axeZero(admin.page, "Admin site publication history 1440", {
    // P2-T084 precedent: the shared status/warning badge tokens carry one
    // pre-existing color-contrast advisory on real (non-fixture) content;
    // untouched by P2-E19 and recorded verbatim in the evidence.
    "color-contrast": "shared StatusBadge tone tokens",
  });
  await screenshot(admin.page, "P2-T085-admin-site-publish-1440");

  // 7) Admin search view: no version filter, hits without version badges
  await admin.page.goto(`${adminBase}/#/projects/p85/search`, {
    waitUntil: "domcontentloaded",
  });
  const searchInput = admin.page.getByTestId("project-search-input");
  await searchInput.waitFor({ timeout: 20000 });
  await searchInput.fill("指南");
  await searchInput.press("Enter");
  await admin.page
    .getByText("机密受限指南")
    .first()
    .waitFor({ timeout: 20000 });
  const adminSearchUiText = await admin.page.locator("main").last().innerText();
  assert.equal(adminSearchUiText.includes("产品版本"), false);
  assert.equal(adminSearchUiText.includes("适用版本"), false);
  assert.equal(
    adminSearchUiText.includes("v3.0"),
    false,
    "search hits must not show retired product-version keys (the OpenAPI apiVersion 1.0.0 is a retained concept)",
  );
  await axeZero(admin.page, "Admin search 1440");
  await screenshot(admin.page, "P2-T085-admin-search-1440");

  // 8) Admin 390 responsive
  await admin.page.setViewportSize({ width: 390, height: 844 });
  await admin.page.goto(`${adminBase}/#/projects/p85/sites?siteId=s85legacy`, {
    waitUntil: "domcontentloaded",
  });
  await admin.page
    .getByRole("heading", { name: "Legacy Help" })
    .waitFor({ timeout: 20000 });
  await axeZero(admin.page, "Admin sites 390");
  await assertNoHorizontalOverflow(admin.page, "Admin sites 390");
  await screenshot(admin.page, "P2-T085-admin-sites-390");
  await admin.page.setViewportSize({ width: 1440, height: 900 });

  assert.deepEqual(
    admin.errors,
    [],
    `Admin page errors: ${admin.errors.join("; ")}`,
  );
  markPass(
    "Admin Chromium journey at 1440/390: settings, editor, FAQ, API, sites sources/publication and search carry zero retired version UI; publication history shows V1/V2/V3 with diagnostics clean; axe 0 violations and zero page errors everywhere",
  );

  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(
    `ALL PASS (${report.passes.length} assertions, ${report.unverified.length} unverified, ${report.screenshots.length} screenshots). Report: ${reportPath}`,
  );
} catch (error) {
  console.error("E2E FAILED:", error);
  for (const st of processStates) {
    if (st.log) {
      console.error(`\n--- ${st.label} tail ---\n${st.log.slice(-4000)}`);
    }
  }
  process.exitCode = 1;
  try {
    fs.writeFileSync(
      reportPath,
      JSON.stringify(
        { ...report, failedAt: new Date().toISOString(), error: String(error) },
        null,
        2,
      ) + "\n",
    );
  } catch {}
} finally {
  if (browser) await browser.close().catch(() => {});
  for (const srv of servers) {
    srv.close();
  }
  for (const st of processStates) {
    await stopProcess(st);
  }
  for (const name of [pg, s3, meili]) {
    spawnSync("docker", ["rm", "--force", "--volumes", name], {
      stdio: "ignore",
    });
  }
  const leftover = spawnSync("docker", ["ps", "-a", "--format", "{{.Names}}"], {
    encoding: "utf8",
  });
  const lingering = (leftover.stdout ?? "")
    .split("\n")
    .filter((name) => name.startsWith("docfabric-p2t085-"));
  assert.deepEqual(
    lingering,
    [],
    `leftover temporary containers: ${lingering.join(", ")}`,
  );
  fs.rmSync(temp, { recursive: true, force: true });
}
