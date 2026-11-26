// P2-T090 full-stack joint acceptance for Content Two-Stage Deletion (Trash -> Purge),
// Single-Variant Deletion & Re-open, Children promote/cascade, Site Force-Unbind,
// 0062 -> 0063 lossless upgrade drill, live Site & historical rollback zero-disruption,
// orphan asset reference release, and 1440/390 + @axe-core/playwright UI verification.
//
// Disposable PostgreSQL + RustFS + Meilisearch + Mock OpenAI-Compatible Server
// + compiled real Go Core Server & Outbox Worker & search rebuild CLIs
// + ONE multi-site `apps/site-renderer` (2s resolve TTL)
// + real production `apps/admin-web` build behind same-origin /api proxy
// + Playwright Chromium + @axe-core/playwright.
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2-t090-"));
const evidenceRoot = path.join(root, "docs/issues/evidence");
const screenshotDir =
  process.env.DOCFABRIC_P2T090_SCREENSHOT_DIR ??
  path.join(evidenceRoot, "screenshots", "P2-T090");
const reportPath =
  process.env.DOCFABRIC_P2T090_REPORT_PATH ??
  path.join(evidenceRoot, "P2-T090-e2e-report.json");
fs.mkdirSync(screenshotDir, { recursive: true });
fs.mkdirSync(path.dirname(reportPath), { recursive: true });

const report = {
  startedAt: new Date().toISOString(),
  finishedAt: null,
  baseline: process.env.DOCFABRIC_E2E_BASELINE ?? "P2-T090",
  passes: [],
  unverified: [],
  screenshots: [],
  details: {},
};

const pg = `docfabric-p2t090-${process.pid}`;
const s3 = `${pg}-storage`;
const meili = `${pg}-meili`;
const emptyDb = "p2t090_empty";
const upgradeDb = "p2t090_upgrade";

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

const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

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
      `p2t090-${String(idempotencyCounter).padStart(4, "0")}-${randomHex(6)}`;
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
          if (
            page.status === 200 &&
            (!pattern || page.text.includes(pattern))
          ) {
            return page;
          }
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

async function axeZeroCriticalSerious(page, label, includeSelector = null) {
  await page.waitForTimeout(400);
  let builder = new AxeBuilder({ page }).withTags([
    "wcag2a",
    "wcag2aa",
    "wcag21a",
    "wcag21aa",
  ]);
  if (includeSelector) {
    builder = builder.include(includeSelector);
  }
  const results = await builder.analyze();
  const severe = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  assert.deepEqual(
    severe.map((v) => `${v.id}:${v.impact}(${v.nodes.length})`),
    [],
    `axe critical/serious violations on ${label}: ${JSON.stringify(
      severe.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.map((n) => n.target),
      })),
    )}`,
  );
  markPass(`axe 0 critical/serious violations — ${label}`);
}

async function assertNoHorizontalOverflow(page, label) {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.ok(
    dims.scrollWidth <= dims.innerWidth,
    `${label}: horizontal overflow ${dims.scrollWidth - dims.innerWidth}px (scrollWidth=${dims.scrollWidth} > innerWidth=${dims.innerWidth})`,
  );
  markPass(`no horizontal overflow — ${label}`);
}

async function newPage(context) {
  const page = await context.newPage();
  const errors = [];
  const notFoundUrls = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") {
      const text = message.text();
      if (text.includes("status of 404 (Not Found)")) return;
      errors.push(`console: ${text}`);
    }
  });
  page.on("response", (response) => {
    const status = response.status();
    if (status === 404) {
      notFoundUrls.push(response.url());
    } else if (status >= 400 && status !== 401) {
      errors.push(`http ${status} ${response.url()}`);
    }
  });
  return { page, errors, notFoundUrls };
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
const imageBlock = (id, assetId, altText) => ({
  type: "image",
  id,
  attrs: { assetId, altText, width: 320, height: 180 },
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
    ...(options.slug ? { slug: options.slug } : {}),
    ...(options.parentNodeId !== undefined
      ? { parentNodeId: options.parentNodeId }
      : {}),
  });
  const docId = created.body.documentId;
  if (options.approved === false) return created.body;
  await approveDocLocale(docId, locale);
  return (await ok(adminToken, "GET", `/documents/${docId}`)).body;
}

async function freezeDocRevision(documentId, locale) {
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
  return frozen.body.revision;
}

async function approveDocLocale(
  documentId,
  locale,
  reason = "P2-T090 acceptance",
) {
  const rev = await freezeDocRevision(documentId, locale);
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
      revision: rev,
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
      revision: rev,
      expectedApprovedRevision: review.body.approvedRevision,
      reason,
    },
    { "if-match": review.etag },
  );
  return rev;
}

async function createAndApproveFaq(projectId, question, answer, options = {}) {
  const locale = options.locale ?? "zh-CN";
  const created = await ok(adminToken, "POST", `/projects/${projectId}/faqs`, {
    question,
    locale,
    audience: options.audience ?? "Public",
    answer,
  });
  const faqId = created.body.faqId;
  if (options.approved === false) return created.body;
  await approveFaqLocale(faqId, locale);
  return (await ok(adminToken, "GET", `/faqs/${faqId}`)).body;
}

async function freezeFaqRevision(faqId, locale) {
  const draft = await ok(
    adminToken,
    "GET",
    `/faqs/${faqId}/draft?locale=${encodeURIComponent(locale)}`,
  );
  const frozen = await ok(
    adminToken,
    "POST",
    `/faqs/${faqId}/revisions?locale=${encodeURIComponent(locale)}`,
    {
      expectedWorkingCopyVersion: draft.body.workingCopyVersion,
      expectedApprovedRevision: draft.body.approvedRevision,
    },
  );
  return frozen.body.revision;
}

async function approveFaqLocale(
  faqId,
  locale,
  reason = "P2-T090 FAQ approval",
) {
  const rev = await freezeFaqRevision(faqId, locale);
  const editorial = await ok(
    adminToken,
    "GET",
    `/faqs/${faqId}/editorial?locale=${encodeURIComponent(locale)}`,
  );
  await ok(
    adminToken,
    "POST",
    `/faqs/${faqId}/editorial?locale=${encodeURIComponent(locale)}`,
    {
      action: "submit",
      revision: rev,
      expectedApprovedRevision: editorial.body.approvedRevision,
    },
    { "if-match": editorial.etag },
  );
  const review = await ok(
    adminToken,
    "GET",
    `/faqs/${faqId}/editorial?locale=${encodeURIComponent(locale)}`,
  );
  await ok(
    adminToken,
    "POST",
    `/faqs/${faqId}/editorial?locale=${encodeURIComponent(locale)}`,
    {
      action: "approve",
      revision: rev,
      expectedApprovedRevision: review.body.approvedRevision,
      reason,
    },
    { "if-match": review.etag },
  );
  return rev;
}

async function uploadPngAsset(projectId, name) {
  const created = await ok(
    adminToken,
    "POST",
    `/projects/${projectId}/assets`,
    {
      name,
      defaultAltText: `${name} alt`,
      mediaType: "image/png",
      content: PNG_BYTES.toString("base64"),
      validation: "adminMedia",
    },
  );
  return created.body.assetId;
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
    reason: "P2-T090 rollback zero-disruption check",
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
  // Compile Go binaries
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
    { cwd: path.join(root, "backend") },
  );
  command(
    goBin,
    ["build", "-o", readerRebuildBin, "./cmd/reader-search-rebuild"],
    { cwd: path.join(root, "backend") },
  );
  markPass(
    "compiled real Go Core Server, Outbox Worker and search rebuild CLIs (Go 1.25.5)",
  );

  // Build frontend/shared packages
  command("pnpm", ["--filter", "@docfabric/kdoc-renderer", "build"], {
    cwd: root,
  });
  command("pnpm", ["--dir", "packages/kdoc-editor", "build"], { cwd: root });
  command("pnpm", ["--dir", "apps/admin-web", "build"], { cwd: root });

  // Mock OpenAI-Compatible Server (for translate_variant cancellation test)
  const aiMock = {
    translateDelayMs: 0,
    translateCalls: 0,
  };
  const mockAiServer = http.createServer(async (req, res) => {
    if (!req.url?.startsWith("/v1/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const isProbe = (body.messages ?? []).some((m) => m?.content === "ping");
    if (isProbe) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          model: "mock-chat",
          choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
      return;
    }
    const userMsg = body.messages?.at(-1)?.content ?? "";
    let parsed = null;
    try {
      parsed = JSON.parse(userMsg);
    } catch {}
    if (Array.isArray(parsed?.items) && parsed.targetLocale) {
      if (aiMock.translateDelayMs > 0) {
        await wait(aiMock.translateDelayMs);
        if (res.writableEnded || res.destroyed) return;
      }
      aiMock.translateCalls += 1;
      const out = {};
      for (const item of parsed.items) {
        out[item.id] = `[AI-${parsed.targetLocale}] ${item.text}`;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          model: "mock-chat",
          choices: [
            {
              message: { content: JSON.stringify({ translations: out }) },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
        }),
      );
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        model: "mock-chat",
        choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
      }),
    );
  });
  mockAiServer.listen(0, "127.0.0.1");
  await once(mockAiServer, "listening");
  servers.push(mockAiServer);
  const mockAiBase = `http://127.0.0.1:${mockAiServer.address().port}/v1`;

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
  const meiliKey = "p2t090-e2e-" + randomHex(12);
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
  rendererSecret = "p2t090-e2e-secret-" + randomHex(8);

  const sharedEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGSSLMODE: "disable",
    ...object.env,
    DOCFABRIC_S3_BUCKET: "docfabric-p2t090",
    DOCFABRIC_S3_PREFIX: "p2t090/",
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
    DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
    DOCFABRIC_AI_MAX_RATE_LIMIT_RPM: "120",
    DOCFABRIC_WORKER_POLL_INTERVAL: "100ms",
    DOCFABRIC_RENDERER_PUBLIC_URL: rendererBase,
    DOCFABRIC_RENDERER_INTERNAL_URL: rendererBase,
    DOCFABRIC_RENDERER_ROUTING_MODE: "path",
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
    DOCFABRIC_CONSOLE_ORIGINS: adminBase,
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
  };

  /* =====================================================================
   * MODULE A: Empty DB 0001..0063 verification
   * =================================================================== */
  const allMigrations = loadMigrations();
  const upTo62 = allMigrations.filter((m) => m.version <= 62);
  assert.equal(allMigrations.at(-1)?.version, 63);
  assert.equal(upTo62.at(-1)?.version, 62);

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
    "63",
  );
  assert.equal(
    queryDb(emptyDb, "SELECT count(*) FROM schema_migrations"),
    "63",
  );
  assert.equal(
    queryDb(
      emptyDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "130",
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
      `SELECT count(*) FROM pg_indexes
        WHERE schemaname='public'
          AND indexname IN (
            'documents_space_slug_active_key',
            'api_definitions_project_slug_active_key',
            'documents_space_deleted_idx',
            'document_variants_deleted_idx',
            'faqs_project_deleted_idx',
            'faq_variants_deleted_idx',
            'api_definitions_project_deleted_idx'
          )`,
    ),
    "7",
  );
  markPass(
    "empty PostgreSQL 0001..0063: 63 migrations / 130 tables / 42 z_core_change triggers / 7 partial deletion & slug indexes",
  );

  /* =====================================================================
   * MODULE B: 0062 -> 0063 lossless upgrade drill with legacy V3 site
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
    { input: migrationSQL(upTo62) },
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT max(version) FROM schema_migrations"),
    "62",
  );

  const pngSha = hash(PNG_BYTES);
  const keepAssetObjectKey = "p2t090/assets/a90keep/v1.png";
  const legacyApiSpec =
    "openapi: 3.0.3\ninfo:\n  title: Legacy Orders API\n  version: 1.0.0\npaths:\n  /orders:\n    get:\n      summary: List orders\n      responses:\n        '200':\n          description: OK\n";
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
  const liveBodyV1 = kdoc(
    heading("h90_v1", 1, "核心接入指南 V1 历史快照"),
    paragraph("p90_v1", "这是 V1 历史发布版本中的稳定正文。"),
    imageBlock("img90_v1", "a90keep", "已发布素材说明"),
  );
  const liveBodyV2 = kdoc(
    heading("h90_v2", 1, "核心接入指南 V2 线上版本"),
    paragraph("p90_v2", "这是当前线上 V2 激活版本中的正文内容。"),
    imageBlock("img90_v2", "a90keep", "已发布素材说明"),
  );
  const refBody = kdoc(
    heading("h90_ref", 1, "引用索引文档"),
    {
      type: "paragraph",
      id: "p90_ref_link",
      content: [
        {
          type: "text",
          text: "查看核心接入指南",
          marks: [
            {
              type: "documentLink",
              attrs: {
                documentId: "d90live",
                spaceId: "sp90main",
                anchor: "h90_v2",
              },
            },
          ],
        },
        { type: "text", text: " 或接口 " },
        {
          type: "apiRef",
          attrs: { apiDefinitionId: "api90live", label: "Orders API" },
        },
      ],
    },
    {
      type: "documentRef",
      id: "docref90",
      attrs: { documentId: "d90live", blockId: "p90_v2" },
    },
  );
  const faqLiveAnswer = kdoc(
    paragraph("faq90_p", "线上已激活 FAQ 回答正文：支持历史版本回滚。"),
  );

  await s3EnsureBucket({
    endpoint: object.endpoint,
    accessKey: object.accessKey,
    secretKey: object.secretKey,
    bucket: "docfabric-p2t090",
  });
  await s3Put({
    endpoint: object.endpoint,
    accessKey: object.accessKey,
    secretKey: object.secretKey,
    bucket: "docfabric-p2t090",
    key: keepAssetObjectKey,
    body: PNG_BYTES,
    contentType: "image/png",
  });

  query(`
    INSERT INTO organizations(id,name) VALUES ('org90','P2T090 Org');
    INSERT INTO users(id,display_name,email,username) VALUES
      ('u90admin','T90 Admin','admin@t090.test','t90admin'),
      ('u90editor','T90 Editor','editor@t090.test','t90editor'),
      ('u90viewer','T90 Viewer','viewer@t090.test','t90viewer');
    INSERT INTO organization_memberships VALUES
      ('org90','u90admin','administrator'),
      ('org90','u90editor','editor'),
      ('org90','u90viewer','viewer');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('p90','org90','DocFabric 内容回收站验收','zh-CN','p90m1');
    INSERT INTO project_memberships VALUES
      ('p90','u90admin','administrator'),
      ('p90','u90editor','editor'),
      ('p90','u90viewer','viewer');
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode) VALUES
      ('sp90main','p90','公开主空间','zh-CN','inherit'),
      ('sp90priv','p90','受限空间','zh-CN','restricted');
    INSERT INTO space_role_grants(space_id,user_id,role) VALUES ('sp90priv','u90admin','administrator');
    INSERT INTO assets(id,project_id,name,default_alt_text) VALUES ('a90keep','p90','已发布架构图','已发布素材说明');
    INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256)
      VALUES ('a90keep',1,${literal(keepAssetObjectKey)},'image/png',${PNG_BYTES.length},${literal(pngSha)});
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version) VALUES
      ('n90_root','sp90main','folder',NULL,1,'指南目录','guides','sn90_1');
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES
      ('d90live','p90','sp90main','dm90_1','live-guide'),
      ('d90ref','p90','sp90main','dm90_2','ref-guide');
    INSERT INTO document_variants(document_id,locale,editorial_state) VALUES
      ('d90live','zh-CN','draft'),('d90ref','zh-CN','draft');
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
      ('d90live','zh-CN','w2','核心接入指南 V2 线上版本','Public',${jsonb(liveBodyV2)}),
      ('d90ref','zh-CN','w1','引用索引文档','Public',${jsonb(refBody)});
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
      ('d90live','zh-CN',1,'w1','核心接入指南 V1 历史快照','Public',${jsonb(liveBodyV1)}),
      ('d90live','zh-CN',2,'w2','核心接入指南 V2 线上版本','Public',${jsonb(liveBodyV2)}),
      ('d90ref','zh-CN',1,'w1','引用索引文档','Public',${jsonb(refBody)});
    INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id,reason) VALUES
      ('ded90_1','d90live','zh-CN',1,'submit',1,'u90admin','submit v1'),
      ('ded90_2','d90live','zh-CN',2,'approve',1,'u90admin','approve v1'),
      ('ded90_3','d90live','zh-CN',3,'submit',2,'u90admin','submit v2'),
      ('ded90_4','d90live','zh-CN',4,'approve',2,'u90admin','approve v2'),
      ('ded90_5','d90ref','zh-CN',1,'submit',1,'u90admin','submit ref'),
      ('ded90_6','d90ref','zh-CN',2,'approve',1,'u90admin','approve ref');
    UPDATE document_variants SET editorial_state='approved',approved_revision=2 WHERE document_id='d90live' AND locale='zh-CN';
    UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='d90ref' AND locale='zh-CN';
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
      ('d90live','sp90main','document','n90_root',1,'d90live','sn90_2'),
      ('d90ref','sp90main','document','n90_root',2,'d90ref','sn90_3');
    INSERT INTO faq_categories(id,project_id,name,sort_order,lifecycle,metadata_version)
      VALUES ('fc90','p90','线上常见问答',0,'active','fc90m1');
    INSERT INTO faqs(id,project_id,metadata_version) VALUES ('f90live','p90','fm90_1');
    INSERT INTO faq_variants(faq_id,locale,editorial_state) VALUES ('f90live','zh-CN','draft');
    INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer)
      VALUES ('f90live','zh-CN','fw1','线上历史 FAQ 问题？','Public',${jsonb(faqLiveAnswer)});
    INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer)
      VALUES ('f90live','zh-CN',1,'fw1','线上历史 FAQ 问题？','Public',${jsonb(faqLiveAnswer)});
    INSERT INTO faq_editorial_decisions(id,faq_id,locale,sequence_no,action,revision_no,actor_id,reason) VALUES
      ('fed90_1','f90live','zh-CN',1,'submit',1,'u90admin','submit faq'),
      ('fed90_2','f90live','zh-CN',2,'approve',1,'u90admin','faq approved');
    UPDATE faq_variants SET editorial_state='approved',approved_revision=1 WHERE faq_id='f90live' AND locale='zh-CN';
    INSERT INTO faq_category_assignments(faq_id,category_id) VALUES ('f90live','fc90');
    INSERT INTO api_definitions(id,project_id,slug,name,description,lifecycle,metadata_version)
      VALUES ('api90live','p90','orders-api','Orders 线上 API','受保护的线上已发布 API','active','am90_1');
    INSERT INTO api_definition_revisions(api_definition_id,revision_no,api_version,openapi_version,source_format,document,stats,validation,imported_by,byte_size,sha256,created_at)
      VALUES ('api90live',1,'1.0.0','3.0.3','yaml',${literal(legacyApiSpec)},'{"operations":1,"tags":0,"schemas":0}','{"state":"valid","errorCount":0,"warningCount":0,"suggestionCount":0,"diagnostics":[]}','u90admin',${legacyApiSpec.length},${literal(hash(legacyApiSpec))},clock_timestamp());
    INSERT INTO sites(id,project_id,organization_id,slug,owner_user_id,draft,metadata_version)
      VALUES ('s90legacy','p90','org90','legacy-help','u90admin','{"name":"Legacy V3 Site","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"zh-CN","enabledLocales":["zh-CN"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center"}'::jsonb,'sv90_1');
    INSERT INTO site_sources(site_id,sources,metadata_version) VALUES (
      's90legacy',
      '[{"kind":"subtree","label":"核心指南子树","spaceId":"sp90main","rootNodeId":"d90live","categoryId":null,"apiDefinitionId":null},
        {"kind":"faq_category","label":"线上常见问答","spaceId":null,"rootNodeId":null,"categoryId":"fc90","apiDefinitionId":null},
        {"kind":"api_definition","label":"Orders API","spaceId":null,"rootNodeId":null,"categoryId":null,"apiDefinitionId":"api90live"}]'::jsonb,
      'ss90_1'
    );
    INSERT INTO site_navigation(site_id,nodes,metadata_version) VALUES (
      's90legacy',
      '[{"kind":"page","nodeId":"nav90_live","label":"核心接入指南","route":"/live-guide","documentId":"d90live","children":null}]'::jsonb,
      'snv90_1'
    );
  `);

  // Seed historical V3 publications pub90_v1 & pub90_v2 with real ZIP artifacts
  const localeObj = { target: "zh-CN", actual: "zh-CN", fallback: false };
  const faqPayloadPath = "faqs/f90live/r1-zh-CN.json";
  const faqPayloadV3Bytes = Buffer.from(
    JSON.stringify({
      schema: "faq-payload",
      version: 3,
      projectId: "p90",
      faqId: "f90live",
      revision: 1,
      locale: localeObj,
      question: "线上历史 FAQ 问题？",
      audience: "Public",
      answer: faqLiveAnswer,
      bindings: { assets: [], snippets: [], documents: [], apis: [] },
      categories: [{ categoryId: "fc90", name: "线上常见问答", sortOrder: 0 }],
    }),
  );
  const faqPayloadSha = hash(faqPayloadV3Bytes);
  const apiPayloadPath = "apis/api90live/r1-zh-CN.json";
  const apiPayloadBytes = Buffer.from(
    JSON.stringify({
      schema: "api-payload",
      version: 1,
      projectId: "p90",
      apiDefinitionId: "api90live",
      definitionRevision: 1,
      apiVersion: "1.0.0",
      openapiVersion: "3.0.3",
      sourceFormat: "yaml",
      title: "Orders 线上 API",
      description: "受保护的线上已发布 API",
      locale: localeObj,
      validationState: "valid",
      document: legacyApiSpec,
      documentSha256: hash(legacyApiSpec),
      documentByteSize: Buffer.byteLength(legacyApiSpec),
      contract: {
        apiVersion: "1.0.0",
        openapiVersion: "3.0.3",
        tags: [],
        operations: [
          {
            method: "GET",
            path: "/orders",
            operationId: "listOrders",
            summary: "List orders",
            description: null,
            deprecated: false,
            tags: [],
            parameters: [],
            requestBody: null,
            responses: [
              {
                status: "200",
                description: "OK",
                contentTypes: ["application/json"],
                schema: {
                  type: "object",
                  format: null,
                  nullable: false,
                  ref: null,
                  items: null,
                },
              },
            ],
            security: [],
            securityExplicit: false,
          },
        ],
        schemas: [],
        securitySchemes: [],
        security: [],
        servers: [],
        unresolvedReferences: [],
      },
    }),
  );
  const apiPayloadSha = hash(apiPayloadBytes);
  const assetResPath = "assets/a90keep/v1.png";

  const buildV3Manifest = (publicationId, versionTag) => {
    const rev = versionTag === 1 ? 1 : 2;
    const title =
      versionTag === 1
        ? "核心接入指南 V1 历史快照"
        : "核心接入指南 V2 线上版本";
    const body = versionTag === 1 ? liveBodyV1 : liveBodyV2;
    const imgId = versionTag === 1 ? "img90_v1" : "img90_v2";
    return {
      schema: "publication",
      version: 3,
      publicationId,
      site: {
        siteId: "s90legacy",
        projectId: "p90",
        name: "Legacy V3 Site",
        access: { mode: "public" },
      },
      theme: { name: "help-center", tokens: legacyThemeTokens },
      locales: {
        default: "zh-CN",
        targets: ["zh-CN"],
        missingTranslation: "hide",
      },
      navigation: [
        {
          targetLocale: "zh-CN",
          items: [
            {
              kind: "page",
              id: "nav90_live",
              label: "核心接入指南",
              target: { kind: "document", documentId: "d90live" },
            },
          ],
        },
      ],
      documents: [
        {
          documentId: "d90live",
          spaceId: "sp90main",
          revision: rev,
          locale: localeObj,
          audience: "Public",
          title,
          route: "/zh-CN/live-guide",
          body,
          bindings: {
            assets: [
              {
                blockId: imgId,
                assetId: "a90keep",
                version: 1,
                altText: "已发布素材说明",
              },
            ],
            snippets: [],
            documents: [],
            apis: [],
          },
          excerptIds: [],
        },
      ],
      snippets: [],
      faqs: [
        {
          scope: "project",
          projectId: "p90",
          faqId: "f90live",
          revision: 1,
          locale: localeObj,
          audience: "Public",
          title: "线上历史 FAQ 问题？",
          route: "/zh-CN/faq/f90live",
          payload: {
            path: faqPayloadPath,
            sha256: faqPayloadSha,
            mediaType: "application/json",
          },
        },
      ],
      apis: [
        {
          scope: "project",
          projectId: "p90",
          apiDefinitionId: "api90live",
          definitionRevision: 1,
          apiVersion: "1.0.0",
          locale: localeObj,
          audience: "Public",
          title: "Orders 线上 API",
          route: "/zh-CN/api/orders-api",
          payload: {
            path: apiPayloadPath,
            sha256: apiPayloadSha,
            mediaType: "application/json",
          },
        },
      ],
      assets: [
        {
          assetId: "a90keep",
          version: 1,
          resource: {
            path: assetResPath,
            sha256: pngSha,
            mediaType: "image/png",
          },
        },
      ],
      resolution: { hidden: [], archivedSpaces: [] },
      excerpts: [],
    };
  };

  const v3Summary = {
    rawReferences: 1,
    dedupedCandidates: 1,
    visible: 1,
    fallback: 0,
    hidden: 0,
    hiddenMissingLocale: 0,
    hiddenNoApprovedRevision: 0,
    excludedArchivedVariant: 0,
    archivedSpaces: 0,
    navDroppedPages: 0,
    navigationTrees: 1,
    snippets: 0,
    assets: 1,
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
  };

  const seedHistoricalV3 = async (publicationId, buildId, snapshotNo) => {
    const manifestObj = buildV3Manifest(publicationId, snapshotNo);
    const files = {
      "manifest.json": Buffer.from(JSON.stringify(manifestObj)),
      "effective-theme.json": Buffer.from(JSON.stringify(legacyThemeTokens)),
      [faqPayloadPath]: faqPayloadV3Bytes,
      [apiPayloadPath]: apiPayloadBytes,
      [assetResPath]: PNG_BYTES,
    };
    const zipBytes = zipArtifact(files);
    const zipSha = hash(zipBytes);
    const objectKey = `p2t090/publications/${buildId}.zip`;
    await s3Put({
      endpoint: object.endpoint,
      accessKey: object.accessKey,
      secretKey: object.secretKey,
      bucket: "docfabric-p2t090",
      key: objectKey,
      body: zipBytes,
      contentType: "application/zip",
    });
    const faqJson = faqPayloadV3Bytes.toString("utf8").replaceAll("'", "''");
    const apiJson = apiPayloadBytes.toString("utf8").replaceAll("'", "''");
    query(`
      INSERT INTO publications(id,site_id,project_id,snapshot_no,manifest,effective_theme,summary,created_by,metadata_version)
        VALUES ('${publicationId}','s90legacy','p90',${snapshotNo},${jsonb(manifestObj)},${jsonb(legacyThemeTokens)},${jsonb(v3Summary)},'u90admin','${publicationId}-mv');
      INSERT INTO publication_faq_payloads(publication_id,faq_id,locale,path,sha256,media_type,byte_size,content)
        VALUES ('${publicationId}','f90live','zh-CN','${faqPayloadPath}','${faqPayloadSha}','application/json',${faqPayloadV3Bytes.length},convert_to('${faqJson}','UTF8'));
      INSERT INTO publication_api_payloads(publication_id,api_definition_id,definition_revision,locale,path,sha256,media_type,byte_size,content)
        VALUES ('${publicationId}','api90live',1,'zh-CN','${apiPayloadPath}','${apiPayloadSha}','application/json',${apiPayloadBytes.length},convert_to('${apiJson}','UTF8'));
      INSERT INTO publication_builds(id,publication_id,site_id,project_id,created_by,metadata_version,state,history,warnings)
        VALUES ('${buildId}','${publicationId}','s90legacy','p90','u90admin','${buildId}-mv','queued','[]','[]');
      UPDATE publication_builds SET state='resolving' WHERE id='${buildId}';
      UPDATE publication_builds SET state='validating' WHERE id='${buildId}';
      UPDATE publication_builds SET state='building' WHERE id='${buildId}';
      INSERT INTO publication_build_artifacts(build_id,object_key,sha256,byte_size,media_type)
        VALUES ('${buildId}','${objectKey}','${zipSha}',${zipBytes.length},'application/zip');
      UPDATE publication_builds SET state='succeeded' WHERE id='${buildId}';
    `);
    return { zipSha };
  };

  const hist1 = await seedHistoricalV3("pub90_v1", "bld90_v1", 1);
  const hist2 = await seedHistoricalV3("pub90_v2", "bld90_v2", 2);
  query(`
    UPDATE sites SET current_publication_id='pub90_v1' WHERE id='s90legacy';
    INSERT INTO site_activation_heads(site_id,build_id,metadata_version) VALUES ('s90legacy','bld90_v1','sah1');
    INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,previous_publication_id,previous_build_id,mode,activated_by,metadata_version)
      VALUES ('act90_v1','s90legacy','p90','pub90_v1','bld90_v1',NULL,NULL,'explicit','u90admin','act1');
    UPDATE sites SET current_publication_id='pub90_v2' WHERE id='s90legacy';
    UPDATE site_activation_heads SET build_id='bld90_v2',metadata_version='sah2' WHERE site_id='s90legacy';
    INSERT INTO publication_activations(id,site_id,project_id,publication_id,build_id,previous_publication_id,previous_build_id,mode,activated_by,metadata_version)
      VALUES ('act90_v2','s90legacy','p90','pub90_v2','bld90_v2','pub90_v1','bld90_v1','explicit','u90admin','act2');
  `);

  const baselines = {
    manifestV1: query(
      "SELECT manifest::text FROM publications WHERE id='pub90_v1'",
    ),
    manifestV2: query(
      "SELECT manifest::text FROM publications WHERE id='pub90_v2'",
    ),
    faqPayload: query(
      `SELECT encode(content,'hex') FROM publication_faq_payloads WHERE publication_id='pub90_v2' AND path='${faqPayloadPath}'`,
    ),
    apiPayload: query(
      `SELECT encode(content,'hex') FROM publication_api_payloads WHERE publication_id='pub90_v2' AND path='${apiPayloadPath}'`,
    ),
    docRevs: query("SELECT count(*) FROM document_revisions"),
    faqRevs: query("SELECT count(*) FROM faq_revisions"),
    apiRevs: query("SELECT count(*) FROM api_definition_revisions"),
    outbox: query("SELECT count(*) FROM outbox_events"),
    audit: query("SELECT count(*) FROM core_change_audit"),
  };
  assert.equal(
    query(
      "SELECT count(*) FROM asset_content_references WHERE asset_id='a90keep' AND source_kind='publications'",
    ),
    "2",
  );

  // Apply 0063 + idempotent replay
  for (let i = 0; i < 2; i++) {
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
  assert.equal(query("SELECT max(version) FROM schema_migrations"), "63");
  assert.equal(
    query("SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
    "130",
  );
  assert.equal(
    query("SELECT manifest::text FROM publications WHERE id='pub90_v1'"),
    baselines.manifestV1,
  );
  assert.equal(
    query("SELECT manifest::text FROM publications WHERE id='pub90_v2'"),
    baselines.manifestV2,
  );
  assert.equal(
    query(
      `SELECT encode(content,'hex') FROM publication_faq_payloads WHERE publication_id='pub90_v2' AND path='${faqPayloadPath}'`,
    ),
    baselines.faqPayload,
  );
  assert.equal(
    query(
      `SELECT encode(content,'hex') FROM publication_api_payloads WHERE publication_id='pub90_v2' AND path='${apiPayloadPath}'`,
    ),
    baselines.apiPayload,
  );
  assert.equal(
    query("SELECT count(*) FROM document_revisions"),
    baselines.docRevs,
  );
  assert.equal(query("SELECT count(*) FROM faq_revisions"), baselines.faqRevs);
  assert.equal(
    query("SELECT count(*) FROM api_definition_revisions"),
    baselines.apiRevs,
  );
  assert.equal(query("SELECT count(*) FROM outbox_events"), baselines.outbox);
  assert.equal(
    query("SELECT count(*) FROM core_change_audit"),
    baselines.audit,
  );
  markPass(
    "0062 -> 0063 lossless upgrade drill: 63 migrations / 130 tables, historical V3 manifests/FAQ/API payloads/revisions/audit byte-identical, idempotent replay",
  );

  /* =====================================================================
   * MODULE C: Start real Core Server, Outbox Worker, Multi-Site Renderer, Admin
   * =================================================================== */
  const env = { ...sharedEnv, PGDATABASE: upgradeDb };
  adminToken = "p2t090-admin-" + randomHex(24);
  editorToken = "p2t090-editor-" + randomHex(24);
  viewerToken = "p2t090-viewer-" + randomHex(24);
  query(`
    INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES
      (${literal(hash(adminToken))},'u90admin',clock_timestamp()+interval '1 day'),
      (${literal(hash(editorToken))},'u90editor',clock_timestamp()+interval '1 day'),
      (${literal(hash(viewerToken))},'u90viewer',clock_timestamp()+interval '1 day');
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

  // Create browser admin member via real Core API
  const browserAdmin = await ok(
    adminToken,
    "POST",
    "/organizations/org90/members",
    {
      email: "browser-admin@t090.test",
      displayName: "Browser Admin",
      initialPassword: "t090-admin-password",
      role: "administrator",
    },
  );
  query(`
    UPDATE users SET must_change_password=false WHERE id=${literal(browserAdmin.body.userId)};
    INSERT INTO project_memberships(project_id,user_id,role) VALUES ('p90',${literal(browserAdmin.body.userId)},'administrator');
  `);

  const rendererHost = new URL(rendererBase).host;
  query(`
    INSERT INTO site_entrypoints(id,site_id,runtime_id,kind,scheme,host,base_path,renderer_url,priority,verified,is_primary,state,verified_at,metadata_version)
    SELECT 'ept90legacy','s90legacy',r.id,'managed_default','http','${rendererHost}','/s/legacy-help',NULL,0,true,true,'active',clock_timestamp(),'ept90mv'
      FROM site_runtimes r
     WHERE r.organization_id='org90' AND r.is_bootstrap = true
     ORDER BY r.id COLLATE "C" LIMIT 1;
  `);
  siteSlug.s90legacy = "legacy-help";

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

  // Admin static server + /api proxy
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

  // Verify upgraded live V3 site renders doc, faq, api, asset right after upgrade
  await waitReader(
    "s90legacy",
    "/zh-CN/live-guide",
    "核心接入指南 V2 线上版本",
    "upgraded historical V3 site serves document",
  );
  await waitReader(
    "s90legacy",
    "/zh-CN/faq/f90live",
    "线上历史 FAQ 问题？",
    "upgraded historical V3 site serves FAQ",
  );
  await waitReader(
    "s90legacy",
    "/zh-CN/api/orders-api",
    "Orders 线上 API",
    "upgraded historical V3 site serves API definition",
  );
  command(adminRebuildBin, ["--project", "p90"], {
    cwd: path.join(root, "backend"),
    env,
  });
  command(readerRebuildBin, ["--site", "s90legacy"], {
    cwd: path.join(root, "backend"),
    env,
  });
  markPass(
    "real stack started on upgraded 0063 DB; live V3 site renders Document + FAQ + API with zero interruption",
  );

  /* =====================================================================
   * MODULE D: API + Worker + DB Invariants (Scenarios 1..6)
   * =================================================================== */

  // --- D1: Folder + Slug immediate release & Meilisearch convergence ---
  const tempFolder = await ok(adminToken, "POST", "/spaces/sp90main/folders", {
    name: "可清空临时目录",
    slug: "temp-dir-90",
  });
  const tempFolderId = tempFolder.body.nodeId;
  const docTemp = await createAndApproveDoc(
    "sp90main",
    "临时释放 Slug 文档-Alpha",
    kdoc(paragraph("p-temp", "用于验证一级删除释放目录与 Slug 的文档正文。")),
    { parentNodeId: tempFolderId, slug: "temp-guide" },
  );
  await waitFor(
    "Meilisearch indexes docTemp",
    async () => {
      const res = await ok(
        adminToken,
        "GET",
        `/projects/p90/search?q=${encodeURIComponent("临时释放")}`,
      );
      return res.body.items.some((i) => i.documentId === docTemp.documentId);
    },
    20000,
    250,
  );
  // Before deleting docTemp, folder cannot be deleted
  const folderBlocked = await core(
    adminToken,
    "DELETE",
    `/spaces/sp90main/nodes/${tempFolderId}`,
    undefined,
    { "if-match": tempFolder.etag },
  );
  assert.equal(folderBlocked.status, 409);

  // Trash docTemp
  const docTempRead = await ok(
    adminToken,
    "GET",
    `/documents/${docTemp.documentId}`,
  );
  await ok(
    adminToken,
    "DELETE",
    `/documents/${docTemp.documentId}`,
    { childrenStrategy: "promote", force: false },
    { "if-match": docTempRead.etag },
  );
  // Tree no longer contains docTemp; folder can now be deleted
  const treeAfterTempTrash = await ok(
    adminToken,
    "GET",
    "/spaces/sp90main/tree",
  );
  assert.equal(
    JSON.stringify(treeAfterTempTrash.body).includes(docTemp.documentId),
    false,
  );
  const folderLatest = (
    await ok(adminToken, "GET", "/spaces/sp90main/tree")
  ).body.nodes.find((n) => n.nodeId === tempFolderId);
  await ok(
    adminToken,
    "DELETE",
    `/spaces/sp90main/nodes/${tempFolderId}`,
    undefined,
    { "if-match": folderLatest.etag },
  );
  // Slug "temp-guide" is immediately reusable
  const docReusedSlug = await createAndApproveDoc(
    "sp90main",
    "新占用 Slug 文档",
    kdoc(paragraph("p-reuse", "立即复用刚释放的 slug。")),
    { slug: "temp-guide" },
  );
  assert.equal(docReusedSlug.slug, "temp-guide");
  // Meilisearch admin search converges
  await waitFor(
    "Meilisearch drops trashed docTemp",
    async () => {
      const res = await ok(
        adminToken,
        "GET",
        `/projects/p90/search?q=${encodeURIComponent("临时释放")}`,
      );
      return !res.body.items.some((i) => i.documentId === docTemp.documentId);
    },
    20000,
    250,
  );
  // Active GET /documents/{id} returns 404
  const trashedGet = await core(
    adminToken,
    "GET",
    `/documents/${docTemp.documentId}`,
  );
  assert.equal(trashedGet.status, 404);
  markPass(
    "D1: Document level-1 trash removes tree node, unlocks empty parent folder delete, immediately frees slug, converges Meilisearch admin search, and returns 404 on active GET",
  );

  // --- D2: Children strategy promote / cascade & unauthorized descendant 403 atomic rollback ---
  const promoteParent = await createAndApproveDoc(
    "sp90main",
    "上移策略父文档",
    kdoc(paragraph("p-pp", "父文档")),
  );
  const promoteChild = await createAndApproveDoc(
    "sp90main",
    "上移策略子文档",
    kdoc(paragraph("p-pc", "子文档保留完整")),
    { parentNodeId: promoteParent.documentId },
  );
  const promoteParentRes = await ok(
    adminToken,
    "DELETE",
    `/documents/${promoteParent.documentId}`,
    { childrenStrategy: "promote", force: false },
    {
      "if-match": (
        await ok(adminToken, "GET", `/documents/${promoteParent.documentId}`)
      ).etag,
    },
  );
  assert.equal(promoteParentRes.body.promotedChildCount, 1);
  const promotedChildRead = await ok(
    adminToken,
    "GET",
    `/documents/${promoteChild.documentId}`,
  );
  assert.equal(promotedChildRead.body.parentNodeId, null);

  // Cascade with unauthorized descendant -> 403 atomic rollback
  const casParent = await createAndApproveDoc(
    "sp90main",
    "级联父文档",
    kdoc(paragraph("p-cp", "级联父")),
  );
  const casOkChild = await createAndApproveDoc(
    "sp90main",
    "级联可删子文档",
    kdoc(paragraph("p-cc1", "子1")),
    { parentNodeId: casParent.documentId },
  );
  const casRestrictedChild = await createAndApproveDoc(
    "sp90main",
    "级联无权子文档",
    kdoc(paragraph("p-cc2", "子2受限")),
    { parentNodeId: casParent.documentId },
  );
  // Restrict u90editor to viewer on casRestrictedChild via document custom permissions
  const casChildPerms = await ok(
    adminToken,
    "GET",
    `/projects/p90/permissions?spaceId=sp90main&documentId=${casRestrictedChild.documentId}`,
  );
  await ok(
    adminToken,
    "PUT",
    `/projects/p90/permissions?spaceId=sp90main&documentId=${casRestrictedChild.documentId}`,
    { userId: "u90editor", role: "viewer", mode: "custom" },
    { "if-match": casChildPerms.etag },
  );
  const editorPreflightCascade = await ok(
    editorToken,
    "GET",
    `/documents/${casParent.documentId}/delete-preflight?childrenStrategy=cascade`,
  );
  assert.equal(
    editorPreflightCascade.body.hasHiddenOrUnauthorizedDescendants,
    true,
  );
  const casParentForEditor = await ok(
    editorToken,
    "GET",
    `/documents/${casParent.documentId}`,
  );
  const cascadeForbidden = await core(
    editorToken,
    "DELETE",
    `/documents/${casParent.documentId}`,
    { childrenStrategy: "cascade", force: false },
    { "if-match": casParentForEditor.etag },
  );
  assert.equal(cascadeForbidden.status, 403);
  // Assert atomic rollback: neither casParent nor casOkChild is trashed
  assert.equal(
    query(
      `SELECT count(*) FROM documents WHERE id IN (${literal(casParent.documentId)},${literal(casOkChild.documentId)},${literal(casRestrictedChild.documentId)}) AND deleted_at IS NULL`,
    ),
    "3",
  );
  // Now admin executes cascade -> all 3 enter trash
  const casAdminRes = await ok(
    adminToken,
    "DELETE",
    `/documents/${casParent.documentId}`,
    { childrenStrategy: "cascade", force: false },
    {
      "if-match": (
        await ok(adminToken, "GET", `/documents/${casParent.documentId}`)
      ).etag,
    },
  );
  assert.equal(casAdminRes.body.trashedCount, 3);
  assert.equal(
    query(
      `SELECT count(*) FROM documents WHERE id IN (${literal(casParent.documentId)},${literal(casOkChild.documentId)},${literal(casRestrictedChild.documentId)}) AND deleted_at IS NOT NULL`,
    ),
    "3",
  );
  markPass(
    "D2: promote moves child up cleanly; cascade with unauthorized descendant returns 403 and atomically rolls back; admin cascade trashes entire subtree",
  );

  // --- D3: Site binding protection (409 default, 403 force without site admin) ---
  const editorLivePreflight = await ok(
    editorToken,
    "GET",
    "/documents/d90live/delete-preflight",
  );
  assert.ok(editorLivePreflight.body.activeSiteBindings.length >= 2);
  assert.ok(editorLivePreflight.body.referencingDocumentCount >= 1);
  assert.equal(editorLivePreflight.body.canForceUnbindSites, false);
  const liveEtagForEditor = (await ok(editorToken, "GET", "/documents/d90live"))
    .etag;
  const docInUse409 = await core(
    editorToken,
    "DELETE",
    "/documents/d90live",
    { childrenStrategy: "promote", force: false },
    { "if-match": liveEtagForEditor },
  );
  assert.equal(docInUse409.status, 409);
  assert.equal(docInUse409.body?.code, "NODE_IN_USE");
  const docForce403 = await core(
    editorToken,
    "DELETE",
    "/documents/d90live",
    { childrenStrategy: "promote", force: true },
    { "if-match": liveEtagForEditor },
  );
  assert.equal(docForce403.status, 403);

  const editorApiPreflight = await ok(
    editorToken,
    "GET",
    "/api-definitions/api90live/delete-preflight",
  );
  assert.equal(editorApiPreflight.body.activeSiteBindings.length, 1);
  assert.equal(editorApiPreflight.body.canForceUnbindSites, false);
  const apiEtagForEditor = (
    await ok(editorToken, "GET", "/api-definitions/api90live")
  ).etag;
  const apiInUse409 = await core(
    editorToken,
    "DELETE",
    "/api-definitions/api90live",
    { force: false },
    { "if-match": apiEtagForEditor },
  );
  assert.equal(apiInUse409.status, 409);
  assert.equal(apiInUse409.body?.code, "NODE_IN_USE");
  const apiForce403 = await core(
    editorToken,
    "DELETE",
    "/api-definitions/api90live",
    { force: true },
    { "if-match": apiEtagForEditor },
  );
  assert.equal(apiForce403.status, 403);
  markPass(
    "D3: active site explicit bindings (subtree/page/api_definition) return 409 NODE_IN_USE by default and 403 FORBIDDEN on force:true without site management role",
  );

  // --- D4: Single-variant deletion (Document & FAQ), AI translation cancel, Restore to draft, Re-open, Purge rev #1 ---
  // Configure Org & Project AI for translate_variant test
  const orgAiGet = await ok(
    adminToken,
    "GET",
    "/organizations/org90/ai/settings",
  );
  await ok(
    adminToken,
    "PUT",
    "/organizations/org90/ai/settings",
    {
      enabled: true,
      chat: {
        providerType: "openai_compatible",
        baseUrl: mockAiBase,
        model: "mock-chat",
        apiKey: "sk-mock-p2t090",
      },
    },
    { "if-match": orgAiGet.etag },
  );
  const projAiGet = await ok(adminToken, "GET", "/projects/p90/ai/settings");
  await ok(
    adminToken,
    "PUT",
    "/projects/p90/ai/settings",
    { authoringEnabled: true, knowledgeAssistantEnabled: false },
    { "if-match": projAiGet.etag },
  );

  // Single-locale document -> 409 LAST_ACTIVE_VARIANT
  const singleLocaleDoc = await createAndApproveDoc(
    "sp90main",
    "单语种保护文档",
    kdoc(paragraph("p-s1", "仅有一个语种")),
  );
  const singleVar409 = await core(
    adminToken,
    "DELETE",
    `/documents/${singleLocaleDoc.documentId}/variants/zh-CN`,
    undefined,
    {
      "if-match": (
        await ok(adminToken, "GET", `/documents/${singleLocaleDoc.documentId}`)
      ).etag,
    },
  );
  assert.equal(singleVar409.status, 409);
  assert.equal(singleVar409.body?.code, "LAST_ACTIVE_VARIANT");

  // Multi-locale document
  const multiDoc = await createAndApproveDoc(
    "sp90main",
    "多语种删除文档-中文",
    kdoc(paragraph("p-m1", "中文主语种正文内容")),
  );
  const multiDocId = multiDoc.documentId;
  await ok(adminToken, "POST", `/documents/${multiDocId}/variants`, {
    locale: "en-US",
    title: "Multi-Locale Document EN",
    audience: "Public",
    body: kdoc(paragraph("p-m1-en", "Original English working copy text.")),
  });
  const enRev1 = await approveDocLocale(multiDocId, "en-US");
  assert.equal(enRev1, 1);

  // Start slow AI translate_variant job targeting en-US, then delete en-US mid-flight
  aiMock.translateDelayMs = 2000;
  const txJob = await ok(
    adminToken,
    "POST",
    `/documents/${multiDocId}/ai/translate-variant`,
    { sourceLocale: "zh-CN", targetLocale: "en-US", basis: "working_copy" },
  );
  const txJobId = txJob.body.jobId;
  await waitFor(
    "ai translate job claimed running",
    async () => {
      const st = query(
        `SELECT status FROM ai_jobs WHERE id=${literal(txJobId)}`,
      );
      return st === "running" || st === "queued";
    },
    10000,
    50,
  );
  // Delete en-US variant while AI translation is in flight
  await ok(
    adminToken,
    "DELETE",
    `/documents/${multiDocId}/variants/en-US`,
    undefined,
    {
      "if-match": (await ok(adminToken, "GET", `/documents/${multiDocId}`))
        .etag,
    },
  );
  // Wait beyond translateDelayMs to verify worker does NOT resurrect en-US
  await wait(2400);
  aiMock.translateDelayMs = 0;
  const aiJobStatus = query(
    `SELECT status FROM ai_jobs WHERE id=${literal(txJobId)}`,
  );
  assert.equal(aiJobStatus, "cancelled");
  assert.equal(
    query(
      `SELECT (deleted_at IS NOT NULL) FROM document_variants WHERE document_id=${literal(multiDocId)} AND locale='en-US'`,
    ),
    "t",
  );
  const wcAfterCancel = query(
    `SELECT body::text FROM document_working_copies WHERE document_id=${literal(multiDocId)} AND locale='en-US'`,
  );
  assert.equal(
    wcAfterCancel.includes("AI-en-US"),
    false,
    "in-flight AI translation must not overwrite or resurrect deleted variant",
  );

  // Restore en-US variant -> must fall back to draft (no approvedRevision/reviewRevision), preserving working copy
  const restoredEnDoc = await ok(
    adminToken,
    "POST",
    `/documents/${multiDocId}/variants/en-US/restore`,
    undefined,
    {
      "if-match": (await ok(adminToken, "GET", `/documents/${multiDocId}`))
        .etag,
    },
  );
  const restoredEnVar = restoredEnDoc.body.variants.find(
    (v) => v.locale === "en-US",
  );
  assert.equal(restoredEnVar.editorialState, "draft");
  assert.equal(restoredEnVar.approvedRevision, null);
  assert.equal(restoredEnVar.reviewRevision, null);

  // Delete en-US again -> directly recreate via POST /variants (Re-open) -> clean draft, rev #2 monotonic
  await ok(
    adminToken,
    "DELETE",
    `/documents/${multiDocId}/variants/en-US`,
    undefined,
    { "if-match": restoredEnDoc.etag },
  );
  await ok(adminToken, "POST", `/documents/${multiDocId}/variants`, {
    locale: "en-US",
    title: "Reopened EN Document",
    audience: "Public",
    body: kdoc(paragraph("p-m1-en2", "Reopened clean draft body")),
  });
  const enRev2 = await approveDocLocale(multiDocId, "en-US");
  assert.equal(enRev2, 2);

  // Delete en-US -> Purge en-US -> recreate -> starts from rev #1!
  await ok(
    adminToken,
    "DELETE",
    `/documents/${multiDocId}/variants/en-US`,
    undefined,
    {
      "if-match": (await ok(adminToken, "GET", `/documents/${multiDocId}`))
        .etag,
    },
  );
  await ok(
    adminToken,
    "DELETE",
    `/documents/${multiDocId}/variants/en-US/purge`,
    { confirm: true },
    {
      "if-match": (await ok(adminToken, "GET", `/documents/${multiDocId}`))
        .etag,
    },
  );
  assert.equal(
    query(
      `SELECT count(*) FROM document_revisions WHERE document_id=${literal(multiDocId)} AND locale='en-US'`,
    ),
    "0",
  );
  await ok(adminToken, "POST", `/documents/${multiDocId}/variants`, {
    locale: "en-US",
    title: "Fresh After Purge EN",
    audience: "Public",
    body: kdoc(paragraph("p-m1-en3", "Fresh revision 1 body")),
  });
  const enRevAfterPurge = await freezeDocRevision(multiDocId, "en-US");
  assert.equal(enRevAfterPurge, 1);

  // FAQ single-variant deletion, restore to draft, Re-open rev #2, purge rev #1
  const singleFaq = await createAndApproveFaq(
    "p90",
    "单语种 FAQ 保护？",
    kdoc(paragraph("faq-s1", "只有一个语种")),
  );
  const singleFaq409 = await core(
    adminToken,
    "DELETE",
    `/faqs/${singleFaq.faqId}/variants/zh-CN`,
    undefined,
    {
      "if-match": (await ok(adminToken, "GET", `/faqs/${singleFaq.faqId}`))
        .etag,
    },
  );
  assert.equal(singleFaq409.status, 409);
  assert.equal(singleFaq409.body?.code, "LAST_ACTIVE_VARIANT");

  const multiFaq = await createAndApproveFaq(
    "p90",
    "多语种 FAQ 问题？",
    kdoc(paragraph("faq-m1", "中文解答")),
  );
  const multiFaqId = multiFaq.faqId;
  await ok(adminToken, "POST", `/faqs/${multiFaqId}/variants`, {
    locale: "en-US",
    question: "Multi FAQ EN?",
    audience: "Public",
    answer: kdoc(paragraph("faq-m1-en", "Original English FAQ answer.")),
  });
  assert.equal(await approveFaqLocale(multiFaqId, "en-US"), 1);
  await ok(
    adminToken,
    "DELETE",
    `/faqs/${multiFaqId}/variants/en-US`,
    undefined,
    { "if-match": (await ok(adminToken, "GET", `/faqs/${multiFaqId}`)).etag },
  );
  const restoredFaqEn = await ok(
    adminToken,
    "POST",
    `/faqs/${multiFaqId}/variants/en-US/restore`,
    undefined,
    { "if-match": (await ok(adminToken, "GET", `/faqs/${multiFaqId}`)).etag },
  );
  const faqEnVar = restoredFaqEn.body.variants.find(
    (v) => v.locale === "en-US",
  );
  assert.equal(faqEnVar.editorialState, "draft");
  assert.equal(faqEnVar.approvedRevision, null);
  await ok(
    adminToken,
    "DELETE",
    `/faqs/${multiFaqId}/variants/en-US`,
    undefined,
    { "if-match": restoredFaqEn.etag },
  );
  await ok(adminToken, "POST", `/faqs/${multiFaqId}/variants`, {
    locale: "en-US",
    question: "Reopened FAQ EN?",
    audience: "Public",
    answer: kdoc(paragraph("faq-m1-en2", "Reopened clean FAQ draft.")),
  });
  assert.equal(await approveFaqLocale(multiFaqId, "en-US"), 2);
  await ok(
    adminToken,
    "DELETE",
    `/faqs/${multiFaqId}/variants/en-US`,
    undefined,
    { "if-match": (await ok(adminToken, "GET", `/faqs/${multiFaqId}`)).etag },
  );
  await ok(
    adminToken,
    "DELETE",
    `/faqs/${multiFaqId}/variants/en-US/purge`,
    { confirm: true },
    { "if-match": (await ok(adminToken, "GET", `/faqs/${multiFaqId}`)).etag },
  );
  await ok(adminToken, "POST", `/faqs/${multiFaqId}/variants`, {
    locale: "en-US",
    question: "Fresh FAQ EN?",
    audience: "Public",
    answer: kdoc(paragraph("faq-m1-en3", "Fresh after purge rev 1.")),
  });
  assert.equal(await freezeFaqRevision(multiFaqId, "en-US"), 1);
  markPass(
    "D4: Document & FAQ single-variant deletion (409 last variant, AI translate cancellation without resurrection, restore to draft, Re-open monotonic rev #2, purge restarts rev #1)",
  );

  // --- D5: FAQ & API trash, search convergence, API slugReallocated, orphan asset vs published asset ---
  const faqTemp = await createAndApproveFaq(
    "p90",
    "可检索临时 FAQ 问题-Gamma？",
    kdoc(paragraph("faq-g1", "FAQ Gamma 解答")),
  );
  await waitFor(
    "Meilisearch indexes faqTemp",
    async () => {
      const res = await ok(
        adminToken,
        "GET",
        `/projects/p90/search?q=${encodeURIComponent("Gamma")}`,
      );
      return res.body.items.some((i) => i.faqId === faqTemp.faqId);
    },
    20000,
    250,
  );
  await ok(adminToken, "DELETE", `/faqs/${faqTemp.faqId}`, undefined, {
    "if-match": (await ok(adminToken, "GET", `/faqs/${faqTemp.faqId}`)).etag,
  });
  await waitFor(
    "Meilisearch drops trashed faqTemp",
    async () => {
      const res = await ok(
        adminToken,
        "GET",
        `/projects/p90/search?q=${encodeURIComponent("Gamma")}`,
      );
      return !res.body.items.some((i) => i.faqId === faqTemp.faqId);
    },
    20000,
    250,
  );
  // Restore faqTemp via trash etag
  const faqTrashList = await ok(adminToken, "GET", "/projects/p90/faqs/trash");
  const trashedFaqEntry = faqTrashList.body.faqs.find(
    (f) => f.faqId === faqTemp.faqId,
  );
  assert.ok(trashedFaqEntry);
  await ok(adminToken, "POST", `/faqs/${faqTemp.faqId}/restore`, undefined, {
    "if-match": trashedFaqEntry.etag,
  });

  // API slug release + conflict auto-reallocation on restore
  const apiSlugOrig = await ok(
    adminToken,
    "POST",
    "/projects/p90/api-definitions",
    {
      name: "Billing API 原始",
      slug: "billing-v1",
      description: "Billing API original",
    },
  );
  const apiSlugOrigId = apiSlugOrig.body.apiDefinitionId;
  await ok(adminToken, "POST", `/api-definitions/${apiSlugOrigId}/revisions`, {
    document: legacyApiSpec,
  });
  const apiSlugOrigLatest = await ok(
    adminToken,
    "GET",
    `/api-definitions/${apiSlugOrigId}`,
  );
  await ok(
    adminToken,
    "DELETE",
    `/api-definitions/${apiSlugOrigId}`,
    { force: false },
    { "if-match": apiSlugOrigLatest.etag },
  );
  // Occupy "billing-v1" with a new API definition
  const apiSlugHolder = await ok(
    adminToken,
    "POST",
    "/projects/p90/api-definitions",
    {
      name: "Billing API 新占用",
      slug: "billing-v1",
      description: "Billing API holder",
    },
  );
  assert.equal(apiSlugHolder.body.slug, "billing-v1");

  // Upload orphan asset & create document referencing it (never published)
  const orphanAssetId = await uploadPngAsset("p90", "orphan-diagram");
  const docOrphan = await createAndApproveDoc(
    "sp90main",
    "孤儿素材文档",
    kdoc(
      paragraph("p-orph", "仅此草稿与未发布修订引用该素材。"),
      imageBlock("img-orph", orphanAssetId, "孤儿素材"),
    ),
  );
  assert.ok(
    Number(
      query(
        `SELECT count(*) FROM asset_content_references WHERE asset_id=${literal(orphanAssetId)}`,
      ),
    ) >= 2,
  );
  await ok(
    adminToken,
    "DELETE",
    `/documents/${docOrphan.documentId}`,
    { childrenStrategy: "promote", force: false },
    {
      "if-match": (
        await ok(adminToken, "GET", `/documents/${docOrphan.documentId}`)
      ).etag,
    },
  );
  const docOrphanTrashItem = (
    await ok(adminToken, "GET", "/spaces/sp90main/trash")
  ).body.documents.find((d) => d.documentId === docOrphan.documentId);
  await ok(
    adminToken,
    "DELETE",
    `/documents/${docOrphan.documentId}/purge`,
    { confirm: true },
    { "if-match": docOrphanTrashItem.etag },
  );
  // Orphan asset reference must now be 0!
  assert.equal(
    query(
      `SELECT count(*) FROM asset_content_references WHERE asset_id=${literal(orphanAssetId)}`,
    ),
    "0",
  );
  markPass(
    "D5: FAQ trash/restore search sync, API slug immediate reuse, and purging unpublished document releases orphan asset references to 0",
  );

  // --- D6: Viewer 403, Stale If-Match 412, Archived Space/Project 409, EmptySpaceTrash skippedCount ---
  const viewerGuardDoc = await createAndApproveDoc(
    "sp90main",
    "权限与冲突护栏测试文档",
    kdoc(paragraph("p-guard", "护栏测试")),
  );
  const guardEtag = (
    await ok(adminToken, "GET", `/documents/${viewerGuardDoc.documentId}`)
  ).etag;
  assert.equal(
    (
      await core(
        viewerToken,
        "DELETE",
        `/documents/${viewerGuardDoc.documentId}`,
        { childrenStrategy: "promote", force: false },
        { "if-match": guardEtag },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await core(viewerToken, "DELETE", `/faqs/${faqTemp.faqId}`, undefined, {
        "if-match": (await ok(adminToken, "GET", `/faqs/${faqTemp.faqId}`))
          .etag,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await core(
        viewerToken,
        "DELETE",
        `/api-definitions/${apiSlugHolder.body.apiDefinitionId}`,
        { force: false },
        { "if-match": apiSlugHolder.etag },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await core(
        adminToken,
        "DELETE",
        `/documents/${viewerGuardDoc.documentId}`,
        { childrenStrategy: "promote", force: false },
        { "if-match": '"stale-etag-999"' },
      )
    ).status,
    412,
  );

  // Empty space trash skippedCount zero-leakage
  const skipSpace = await ok(adminToken, "POST", "/projects/p90/spaces", {
    name: "清空跳过权限验证空间",
    defaultLocale: "zh-CN",
  });
  const skipSpaceId = skipSpace.body.spaceId;
  const skipDocEditable = await createAndApproveDoc(
    skipSpaceId,
    "编辑可清空文档",
    kdoc(paragraph("p-sk1", "可清空")),
  );
  const skipDocSecret = await createAndApproveDoc(
    skipSpaceId,
    "机密不可清空文档-SECRET-TITLE",
    kdoc(paragraph("p-sk2", "仅查看权不可清空")),
  );
  const skipSecretPerms = await ok(
    adminToken,
    "GET",
    `/projects/p90/permissions?spaceId=${skipSpaceId}&documentId=${skipDocSecret.documentId}`,
  );
  await ok(
    adminToken,
    "PUT",
    `/projects/p90/permissions?spaceId=${skipSpaceId}&documentId=${skipDocSecret.documentId}`,
    { userId: "u90editor", role: "viewer", mode: "custom" },
    { "if-match": skipSecretPerms.etag },
  );
  await ok(
    adminToken,
    "DELETE",
    `/documents/${skipDocEditable.documentId}`,
    { childrenStrategy: "promote", force: false },
    {
      "if-match": (
        await ok(adminToken, "GET", `/documents/${skipDocEditable.documentId}`)
      ).etag,
    },
  );
  await ok(
    adminToken,
    "DELETE",
    `/documents/${skipDocSecret.documentId}`,
    { childrenStrategy: "promote", force: false },
    {
      "if-match": (
        await ok(adminToken, "GET", `/documents/${skipDocSecret.documentId}`)
      ).etag,
    },
  );
  const emptySkipRes = await ok(
    editorToken,
    "POST",
    `/spaces/${skipSpaceId}/trash/empty`,
    { confirm: true },
  );
  assert.equal(emptySkipRes.body.purgedDocuments, 1);
  assert.equal(emptySkipRes.body.skippedCount, 1);
  assert.equal(
    emptySkipRes.raw.includes("机密不可清空文档-SECRET-TITLE"),
    false,
    "emptySpaceTrash must not leak skipped document titles",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM documents WHERE id=${literal(skipDocSecret.documentId)} AND deleted_at IS NOT NULL`,
    ),
    "1",
  );

  // Archived Space -> 409 ARCHIVED
  const archSpace = await ok(adminToken, "POST", "/projects/p90/spaces", {
    name: "归档冻结测试空间",
    defaultLocale: "zh-CN",
  });
  const archSpaceId = archSpace.body.spaceId;
  const archDoc = await createAndApproveDoc(
    archSpaceId,
    "归档空间内文档",
    kdoc(paragraph("p-ar", "归档测试")),
  );
  const archSpaceRead = await ok(adminToken, "GET", `/spaces/${archSpaceId}`);
  await ok(adminToken, "POST", `/spaces/${archSpaceId}/archive`, undefined, {
    "if-match": archSpaceRead.etag,
  });
  const archRes = await core(
    adminToken,
    "DELETE",
    `/documents/${archDoc.documentId}`,
    { childrenStrategy: "promote", force: false },
    {
      "if-match": (
        await ok(adminToken, "GET", `/documents/${archDoc.documentId}`)
      ).etag,
    },
  );
  assert.equal(archRes.status, 409);
  assert.equal(archRes.body?.code, "ARCHIVED");

  // Archived Project -> 409 ARCHIVED
  const archProj = await ok(adminToken, "POST", "/projects", {
    organizationId: "org90",
    name: "归档测试项目",
    defaultLocale: "zh-CN",
  });
  const archProjId = archProj.body.projectId;
  const archFaq = await createAndApproveFaq(
    archProjId,
    "归档项目 FAQ？",
    kdoc(paragraph("p-apf", "归档")),
  );
  const archProjLatest = await ok(adminToken, "GET", `/projects/${archProjId}`);
  await ok(adminToken, "POST", `/projects/${archProjId}/archive`, undefined, {
    "if-match": archProjLatest.etag,
  });
  const archFaqRes = await core(
    adminToken,
    "DELETE",
    `/faqs/${archFaq.faqId}`,
    undefined,
    {
      "if-match": (await ok(adminToken, "GET", `/faqs/${archFaq.faqId}`)).etag,
    },
  );
  assert.equal(archFaqRes.status, 409);
  assert.equal(archFaqRes.body?.code, "ARCHIVED");
  markPass(
    "D6: Viewer 403, stale If-Match 412, EmptySpaceTrash skippedCount zero-leakage, and archived Space/Project 409 ARCHIVED",
  );

  /* =====================================================================
   * MODULE E: Admin Chromium UI (force-unbind, deep-link, trash tabs,
   *           single-variant delete/restore, 1440/390, focus restore, axe)
   * =================================================================== */
  browser = await chromium.launch({ headless: true });
  const adminContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const admin = await newPage(adminContext);
  await loginAdminUi(
    admin.page,
    "browser-admin@t090.test",
    "t090-admin-password",
  );
  admin.errors.length = 0;
  admin.notFoundUrls.length = 0;

  // 1) Old deep link to trashed docTemp -> shows「该文档已移入回收站」& restore or jump
  await admin.page.goto(
    `${adminBase}/#/projects/p90/documents/${docTemp.documentId}`,
    { waitUntil: "domcontentloaded" },
  );
  await admin.page
    .getByTestId("deeplink-trashed-doc-card")
    .waitFor({ timeout: 20000 });
  await axeZeroCriticalSerious(admin.page, "Deep link trashed doc card 1440");
  await assertNoHorizontalOverflow(
    admin.page,
    "Deep link trashed doc card 1440",
  );
  await screenshot(admin.page, "P2-T090-deeplink-trashed-1440");
  // Restore from deep link card -> slugReallocated & lands at space root
  await admin.page.getByTestId("deeplink-restore-btn").click();
  await admin.page
    .locator(".ProseMirror, [contenteditable]")
    .first()
    .waitFor({ timeout: 20000 });
  const restoredTempDoc = await ok(
    adminToken,
    "GET",
    `/documents/${docTemp.documentId}`,
  );
  assert.equal(restoredTempDoc.body.parentNodeId, null);
  assert.notEqual(restoredTempDoc.body.slug, "temp-guide");
  markPass(
    "E1: Admin deep-link trashed document card renders, passes axe & overflow, and restores document with auto-reallocated slug",
  );

  // 2) DeleteDocumentModal with site bindings + force-unbind checkbox on d90live (in UI)
  await admin.page.goto(
    `${adminBase}/#/projects/p90/spaces/sp90main/docs/d90live?locale=zh-CN`,
    { waitUntil: "domcontentloaded" },
  );
  await admin.page.getByTestId("tree-node-d90live").waitFor({ timeout: 20000 });
  // Expand parent folder if needed and open tree menu for d90live
  await admin.page.getByTestId("tree-menu-d90live").click();
  await admin.page.getByTestId("tree-delete-doc-d90live").click();
  await admin.page
    .getByTestId("site-bindings-warning")
    .waitFor({ timeout: 15000 });
  await admin.page
    .getByTestId("document-soft-references-info")
    .waitFor({ timeout: 15000 });
  assert.equal(
    await admin.page.getByTestId("confirm-delete-document-btn").isDisabled(),
    true,
  );
  await axeZeroCriticalSerious(
    admin.page,
    "DeleteDocumentModal force-unbind 1440",
    '[role="dialog"]',
  );
  await assertNoHorizontalOverflow(
    admin.page,
    "DeleteDocumentModal force-unbind 1440",
  );
  await screenshot(admin.page, "P2-T090-delete-doc-force-unbind-1440");

  // 390x844 responsive check inside DeleteDocumentModal
  await admin.page.setViewportSize({ width: 390, height: 844 });
  await axeZeroCriticalSerious(
    admin.page,
    "DeleteDocumentModal force-unbind 390",
    '[role="dialog"]',
  );
  await assertNoHorizontalOverflow(
    admin.page,
    "DeleteDocumentModal force-unbind 390",
  );
  await admin.page.setViewportSize({ width: 1440, height: 900 });

  await admin.page.getByTestId("force-unbind-checkbox").click();
  assert.equal(
    await admin.page.getByTestId("confirm-delete-document-btn").isDisabled(),
    false,
  );
  await admin.page.getByTestId("confirm-delete-document-btn").click();
  await waitFor(
    "d90live removed from left tree",
    async () =>
      (await admin.page.getByTestId("tree-node-d90live").count()) === 0,
    15000,
    150,
  );

  // Verify s90legacy draft sources & navigation unbound atomically, and site draft can still save!
  const legacySourcesAfterUnbind = await ok(
    adminToken,
    "GET",
    "/sites/s90legacy/sources",
  );
  assert.equal(
    legacySourcesAfterUnbind.body.sources.some(
      (s) => s.kind === "subtree" && s.rootNodeId === "d90live",
    ),
    false,
  );
  const legacyNavAfterUnbind = await ok(
    adminToken,
    "GET",
    "/sites/s90legacy/navigation",
  );
  assert.equal(
    JSON.stringify(legacyNavAfterUnbind.body.nodes).includes("d90live"),
    false,
  );
  // Save site draft to verify no broken constraint prevents editing
  const legacySiteNow = await ok(adminToken, "GET", "/sites/s90legacy");
  await ok(
    adminToken,
    "PUT",
    "/sites/s90legacy/draft",
    {
      ...legacySiteNow.body.draft,
      description: "Forced unbind verified; draft still editable.",
    },
    { "if-match": legacySiteNow.etag },
  );
  markPass(
    "E2: Admin DeleteDocumentModal shows site-bindings-warning + soft-ref info, passes 1440/390 + axe, force-unbind removes d90live & atomically cleans site draft sources/navigation",
  );

  // 3) Single-variant delete & focus restoration in DocumentEditor (multiDocId)
  await admin.page.goto(
    `${adminBase}/#/projects/p90/spaces/sp90main/docs/${multiDocId}?locale=en-US`,
    { waitUntil: "domcontentloaded" },
  );
  await admin.page
    .getByRole("button", { name: "属性", exact: true })
    .waitFor({ timeout: 20000 });
  await admin.page.getByRole("button", { name: "属性", exact: true }).click();
  await admin.page
    .getByTestId("prop-delete-locale-en-US")
    .waitFor({ timeout: 20000 });
  // Open DeleteVariantModal, test Escape focus restoration back to trigger button
  await admin.page.getByTestId("prop-delete-locale-en-US").click();
  await admin.page
    .getByTestId("confirm-delete-variant-btn")
    .waitFor({ timeout: 10000 });
  await axeZeroCriticalSerious(
    admin.page,
    "DeleteVariantModal 1440",
    '[role="dialog"]',
  );
  await admin.page.keyboard.press("Escape");
  await waitFor(
    "DeleteVariantModal focus restores to trigger button",
    async () => {
      const testId = await admin.page.evaluate(() =>
        document.activeElement?.getAttribute("data-testid"),
      );
      return testId === "prop-delete-locale-en-US";
    },
    5000,
    100,
  );
  // Re-open and confirm delete en-US
  await admin.page.getByTestId("prop-delete-locale-en-US").click();
  await admin.page.getByTestId("confirm-delete-variant-btn").click();
  await waitFor(
    "editor switches to zh-CN and drops en-US tab",
    async () =>
      (await admin.page.getByTestId("locale-tab-en-US").count()) === 0,
    15000,
    150,
  );
  // Open Properties drawer if remounted on zh-CN
  if (
    (await admin.page.getByTestId("deleted-variants-section").count()) === 0
  ) {
    await admin.page.getByRole("button", { name: "属性", exact: true }).click();
  }
  await admin.page
    .getByTestId("deleted-variants-section")
    .waitFor({ timeout: 15000 });
  // Expand deleted variants section and restore en-US via UI
  await admin.page.getByTestId("toggle-deleted-variants-btn").click();
  await admin.page
    .getByTestId("restore-deleted-variant-en-US")
    .waitFor({ timeout: 10000 });
  await admin.page.getByTestId("restore-deleted-variant-en-US").click();
  await admin.page.getByTestId("locale-tab-en-US").waitFor({ timeout: 15000 });
  markPass(
    "E3: DocumentEditor DeleteVariantModal verifies Escape focus restoration, axe, single-variant deletion, and in-drawer restore",
  );

  // 4) SpaceTrashTab: purge d90live (which has historical approved revisions & live publication!)
  await admin.page.goto(`${adminBase}/#/projects/p90/spaces/sp90main/trash`, {
    waitUntil: "domcontentloaded",
  });
  await admin.page.getByTestId("space-trash-tab").waitFor({ timeout: 20000 });
  await admin.page.getByTestId("purge-doc-d90live").waitFor({ timeout: 15000 });
  await axeZeroCriticalSerious(admin.page, "SpaceTrashTab 1440");
  await assertNoHorizontalOverflow(admin.page, "SpaceTrashTab 1440");
  await screenshot(admin.page, "P2-T090-space-trash-1440");
  await admin.page.setViewportSize({ width: 390, height: 844 });
  await axeZeroCriticalSerious(admin.page, "SpaceTrashTab 390");
  await assertNoHorizontalOverflow(admin.page, "SpaceTrashTab 390");
  await admin.page.setViewportSize({ width: 1440, height: 900 });

  // Purge d90live through PurgeConfirmDialog
  await admin.page.getByTestId("purge-doc-d90live").click();
  await admin.page
    .getByRole("button", { name: "确认彻底删除" })
    .waitFor({ timeout: 10000 });
  await admin.page.getByRole("button", { name: "确认彻底删除" }).click();
  await waitFor(
    "d90live purged from SpaceTrashTab",
    async () =>
      (await admin.page.getByTestId("purge-doc-d90live").count()) === 0,
    15000,
    150,
  );
  // Also test EmptyTrashDialog focus restore on Cancel, then Empty Space Trash
  await admin.page.getByTestId("empty-space-trash-btn").click();
  await admin.page
    .getByTestId("empty-trash-phrase-input")
    .waitFor({ timeout: 10000 });
  await axeZeroCriticalSerious(
    admin.page,
    "EmptyTrashDialog 1440",
    '[role="dialog"]',
  );
  await admin.page.keyboard.press("Escape");
  await waitFor(
    "EmptyTrashDialog focus restores to empty-space-trash-btn",
    async () => {
      const testId = await admin.page.evaluate(() =>
        document.activeElement?.getAttribute("data-testid"),
      );
      return testId === "empty-space-trash-btn";
    },
    5000,
    100,
  );
  await admin.page.getByTestId("empty-space-trash-btn").click();
  await admin.page.getByTestId("empty-trash-phrase-input").fill("清空回收站");
  await admin.page.getByTestId("empty-trash-confirm-btn").click();
  await admin.page
    .getByText("回收站暂无已删除文档")
    .waitFor({ timeout: 15000 });
  markPass(
    "E4: SpaceTrashTab purges historical published d90live, empties remaining space trash with phrase confirmation, verifies focus restore and 1440/390 + axe",
  );

  // 5) FAQ Management & Trash Tab: trash f90live, verify FAQ trash tab, purge f90live
  await ok(adminToken, "DELETE", "/faqs/f90live", undefined, {
    "if-match": (await ok(adminToken, "GET", "/faqs/f90live")).etag,
  });
  await admin.page.goto(`${adminBase}/#/projects/p90/faq`, {
    waitUntil: "domcontentloaded",
  });
  await admin.page.getByTestId("faq-tab-trash").waitFor({ timeout: 20000 });
  await admin.page.getByTestId("faq-tab-trash").click();
  await admin.page.getByTestId("purge-faq-f90live").waitFor({ timeout: 15000 });
  await axeZeroCriticalSerious(admin.page, "FAQ Trash tab 1440");
  await assertNoHorizontalOverflow(admin.page, "FAQ Trash tab 1440");
  await screenshot(admin.page, "P2-T090-faq-trash-1440");
  await admin.page.setViewportSize({ width: 390, height: 844 });
  await axeZeroCriticalSerious(admin.page, "FAQ Trash tab 390");
  await assertNoHorizontalOverflow(admin.page, "FAQ Trash tab 390");
  await admin.page.setViewportSize({ width: 1440, height: 900 });

  await admin.page.getByTestId("purge-faq-f90live").click();
  await admin.page.getByRole("button", { name: "确认彻底删除" }).click();
  await waitFor(
    "f90live purged from FAQ trash",
    async () =>
      (await admin.page.getByTestId("purge-faq-f90live").count()) === 0,
    15000,
    150,
  );
  markPass(
    "E5: FAQ Trash tab verified at 1440/390 + axe and purges historical published f90live",
  );

  // 6) API Management: DeleteApiDefinitionModal force-unbind on api90live + restore apiSlugOrig with slugReallocated + purge api90live
  await admin.page.goto(`${adminBase}/#/projects/p90/api`, {
    waitUntil: "domcontentloaded",
  });
  await admin.page.getByTestId("api-tab-list").waitFor({ timeout: 20000 });
  // Open row actions overflow menu for api90live -> DeleteApiDefinitionModal
  await admin.page
    .getByRole("button", { name: "更多操作：Orders 线上 API" })
    .click();
  await admin.page.getByTestId("delete-api-api90live").click();
  await admin.page
    .getByTestId("site-bindings-warning")
    .waitFor({ timeout: 15000 });
  await admin.page
    .getByTestId("api-soft-references-info")
    .waitFor({ timeout: 15000 });
  await axeZeroCriticalSerious(
    admin.page,
    "DeleteApiDefinitionModal force-unbind 1440",
    '[role="dialog"]',
  );
  await screenshot(admin.page, "P2-T090-delete-api-force-unbind-1440");
  await admin.page.getByTestId("force-unbind-checkbox").click();
  await admin.page.getByTestId("confirm-delete-api-btn").click();
  await waitFor(
    "api90live moved to API trash",
    async () =>
      (await admin.page.getByTestId("delete-api-api90live").count()) === 0,
    15000,
    150,
  );

  await admin.page.getByTestId("api-tab-trash").click();
  await admin.page
    .getByTestId(`restore-api-${apiSlugOrigId}`)
    .waitFor({ timeout: 15000 });
  await axeZeroCriticalSerious(admin.page, "API Trash tab 1440");
  await assertNoHorizontalOverflow(admin.page, "API Trash tab 1440");
  await screenshot(admin.page, "P2-T090-api-trash-1440");
  await admin.page.setViewportSize({ width: 390, height: 844 });
  await axeZeroCriticalSerious(admin.page, "API Trash tab 390");
  await assertNoHorizontalOverflow(admin.page, "API Trash tab 390");
  await admin.page.setViewportSize({ width: 1440, height: 900 });

  // Restore apiSlugOrig -> slugReallocated banner shown
  await admin.page.getByTestId(`restore-api-${apiSlugOrigId}`).click();
  await admin.page
    .getByTestId("api-trash-restore-banner")
    .waitFor({ timeout: 15000 });
  const restoreBannerText = await admin.page
    .getByTestId("api-trash-restore-banner")
    .innerText();
  assert.ok(
    restoreBannerText.includes("自动分配") ||
      restoreBannerText.includes("新 slug") ||
      restoreBannerText.includes("已还原"),
    `unexpected API restore banner: ${restoreBannerText}`,
  );
  // Purge api90live via UI
  await admin.page.getByTestId("purge-api-api90live").click();
  await admin.page.getByRole("button", { name: "确认彻底删除" }).click();
  await waitFor(
    "api90live purged from API trash",
    async () =>
      (await admin.page.getByTestId("purge-api-api90live").count()) === 0,
    15000,
    150,
  );

  assert.deepEqual(
    admin.errors,
    [],
    `Admin page errors: ${admin.errors.join("; ")}`,
  );
  // Every 404 observed during the Admin UI run must be expected (trashed doc deep-link probe or static favicon/deleted-node fallback).
  for (const u of admin.notFoundUrls) {
    assert.ok(
      u.includes(`/documents/${docTemp.documentId}`) ||
        u.includes("/documents/d90live") ||
        u.endsWith("/identity-provider") ||
        u.endsWith("/favicon.ico"),
      `unexpected 404 during Admin UI journey: ${u}`,
    );
  }
  markPass(
    "E6: API DeleteApiDefinitionModal force-unbind, API Trash 1440/390 + axe, slugReallocated restore banner, and historical published api90live purge",
  );

  /* =====================================================================
   * MODULE F: Post-Purge DB, Audit, Asset Protection, Live Site & Rollback
   * =================================================================== */
  // 1. Source tables physically purged for d90live, f90live, api90live
  assert.equal(
    query(
      "SELECT count(*) FROM documents WHERE id='d90live' UNION ALL SELECT count(*) FROM document_revisions WHERE document_id='d90live' UNION ALL SELECT count(*) FROM document_editorial_decisions WHERE document_id='d90live'",
    )
      .split("\n")
      .every((v) => v === "0"),
    true,
  );
  assert.equal(
    query(
      "SELECT count(*) FROM faqs WHERE id='f90live' UNION ALL SELECT count(*) FROM faq_revisions WHERE faq_id='f90live' UNION ALL SELECT count(*) FROM faq_editorial_decisions WHERE faq_id='f90live'",
    )
      .split("\n")
      .every((v) => v === "0"),
    true,
  );
  assert.equal(
    query(
      "SELECT count(*) FROM api_definitions WHERE id='api90live' UNION ALL SELECT count(*) FROM api_definition_revisions WHERE api_definition_id='api90live'",
    )
      .split("\n")
      .every((v) => v === "0"),
    true,
  );

  // 2. Immutable core_change_audit preserved
  const purgeAuditCount = Number(
    query(
      "SELECT count(*) FROM core_change_audit WHERE operation IN ('document-delete','document-purge','faq-delete','faq-purge','api-definition-delete','api-definition-purge')",
    ),
  );
  assert.ok(
    purgeAuditCount >= 6,
    `expected >= 6 trash/purge audit rows, got ${purgeAuditCount}`,
  );

  // 3. Asset protection: published asset a90keep retains publications references; orphanAssetId has 0
  assert.equal(
    query(
      "SELECT count(*) FROM asset_content_references WHERE asset_id='a90keep' AND source_kind='publications'",
    ),
    "2",
  );
  assert.equal(
    query(
      "SELECT count(*) FROM asset_content_references WHERE asset_id='a90keep' AND source_kind='document_revisions'",
    ),
    "0",
  );
  assert.equal(
    query(
      `SELECT count(*) FROM asset_content_references WHERE asset_id=${literal(orphanAssetId)}`,
    ),
    "0",
  );

  // 4. Live site s90legacy STILL renders purged d90live, f90live, api90live with HTTP 200!
  await waitReader(
    "s90legacy",
    "/zh-CN/live-guide",
    "核心接入指南 V2 线上版本",
    "live V3 site continues serving purged document",
  );
  await waitReader(
    "s90legacy",
    "/zh-CN/faq/f90live",
    "线上历史 FAQ 问题？",
    "live V3 site continues serving purged FAQ",
  );
  await waitReader(
    "s90legacy",
    "/zh-CN/api/orders-api",
    "Orders 线上 API",
    "live V3 site continues serving purged API definition",
  );

  // 5. Historical rollback pub90_v2 -> pub90_v1 -> pub90_v2 succeeds 100% after source purge!
  await rollbackBuild(adminToken, "s90legacy", "bld90_v1");
  await waitReader(
    "s90legacy",
    "/zh-CN/live-guide",
    "核心接入指南 V1 历史快照",
    "rollback to historical V1 succeeds after source purge",
  );
  await rollbackBuild(adminToken, "s90legacy", "bld90_v2");
  await waitReader(
    "s90legacy",
    "/zh-CN/live-guide",
    "核心接入指南 V2 线上版本",
    "restore head to V2 succeeds after source purge",
  );
  assert.equal(
    query(
      "SELECT sha256 FROM publication_build_artifacts WHERE build_id='bld90_v1'",
    ),
    hist1.zipSha,
  );
  assert.equal(
    query(
      "SELECT sha256 FROM publication_build_artifacts WHERE build_id='bld90_v2'",
    ),
    hist2.zipSha,
  );
  markPass(
    "F1: Post-purge verification: source revisions/decisions cleared, core_change_audit preserved, published asset protected vs orphan released, live site 200 & historical rollback 100% intact",
  );

  report.finishedAt = new Date().toISOString();
  report.details = {
    emptyDb,
    upgradeDb,
    tablesAfter0063: 130,
    triggersAfter0063: 42,
    purgeAuditCount,
    passesCount: report.passes.length,
    unverifiedCount: report.unverified.length,
  };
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
    .filter((name) => name.startsWith("docfabric-p2t090-"));
  assert.deepEqual(
    lingering,
    [],
    `leftover temporary containers: ${lingering.join(", ")}`,
  );
  fs.rmSync(temp, { recursive: true, force: true });
}
