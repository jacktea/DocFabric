// @ts-nocheck
// P3-T049: P3-E11（站点 SEO、实时 301 重定向与 AI-Ready 静态分发）真实隔离全栈联合验收
//
// 每轮独立创建、退出即清理的隔离真实栈：
//   * 一次性 PostgreSQL 17.2（deploy/compose.yaml 锁定摘要）
//       - 空库 0001..0003（142 表 / 42 个 z_core_change 触发器 / 幂等重放）
//       - 存量 0002（140 表）→ 0003：全部 140 张既有表 md5(row_to_json) 多集逐字节一致
//   * 一次性 RustFS（scripts/object-storage.mjs 锁定摘要）
//   * 一次性 Meilisearch v1.55（deploy/compose.yaml 锁定摘要）
//   * 真实 Go Core（内嵌最新 admin-web `/admin/` 生产产物）
//   * 真实 Go Worker（真实构建 / 激活 Publication）
//   * 单一无状态多站点 `site-renderer`（multi-site 生产产物）
//   * Playwright Chromium + `@axe-core/playwright`
//
// 场景：
//   S1 PostgreSQL 双路径演练（空库 + 0002→0003 无损升级 + 缺行默认读回）
//   S2 公开站点 SEO（robots/sitemap/canonical/OG/JSON-LD/alternate + 禁收即时切换）
//   S3 实时 301/302（Admin 新增、query 透传、环路/保留路径 422、导航改 slug 一键补 301、删除即时恢复）
//   S4 AI-Ready（llms.txt / llms-full.txt 超限截断 / 富内容 *.md / 复制为 Markdown / 开关 404）
//   S5 受限站点防泄露（robots/sitemap、401→登录 200→撤权 403、no-store/Vary/noindex）
//   S6 DOCFABRIC_RENDERER_MODE=export 静态产物（robots/sitemap/llms*/md/_redirects）
//   S7 管理端权限、归档、412 保留输入与 1440/390 × 明暗 axe 0 / 0 pageerror
//
// 机读报告：docs/issues/evidence/P3-T049-report.json（多轮追加 runs[]）
// 截图（本地留存）：docs/issues/evidence/screenshots/P3-T049/<run>/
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
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";
import { startObjectStorage } from "../../../scripts/object-storage.mjs";
import {
  buildTableDigestSql,
  freePort,
  repoRoot,
  waitFor,
} from "../../../scripts/acceptance-harness.mjs";

const root = repoRoot;
const tag = `docfabric-p3t049-${process.pid}`;
const pgContainer = `${tag}-pg`;
const storageContainer = `${tag}-storage`;
const meiliContainer = `${tag}-meili`;

const emptyDb = "p3t049_empty";
const stackDb = "p3t049_stack";
const bucket = "docfabric-p3t049";

const orgId = "org-p3t049";
const projectId = "prj-p3t049";
const spaceMainId = "spc-p3t049-main";
const spaceBigId = "spc-p3t049-big";
const spaceSecretId = "spc-p3t049-secret";

const adminUserId = "p3t049-admin";
const editorUserId = "p3t049-editor";
const viewerUserId = "p3t049-viewer";
const memberUserId = "p3t049-member";
const legacyUserId = "p3t049-legacy";

const adminEmail = "p3t049-admin@example.com";
const editorEmail = "p3t049-editor@example.com";
const viewerEmail = "p3t049-viewer@example.com";
const memberEmail = "p3t049-member@example.com";
const password = "DocFabric-P3-T049-Pass!";

const legacyOrgId = "org-p3t049-legacy";
const legacyProjectId = "prj-p3t049-legacy";
const legacySpaceId = "spc-p3t049-legacy";
const legacySiteId = "site-p3t049-legacy";

const DOC_MARKER = "P3E11DOCMARKERZQ";
const FAQ_MARKER = "P3E11FAQMARKERZQ";
const API_MARKER = "p3e11-api";
const TABLE_MARKER = "P3E11TABLEMARKER";
const MATH_MARKER = "E = mc^2 + P3E11MATH";
const COLUMN_MARKER = "P3E11COLUMNMARKER";
const NUMBER_MARKER = "P3E11NUMBERMARKER";
const DRAWING_MARKER = "P3E11DRAWINGMARKER";
const SNIPPET_MARKER = "P3E11SNIPPETMARKER";
const EXCERPT_MARKER = "P3E11EXCERPTMARKER";
const TRUNC_MARKER = "P3E11TRUNCATIONMARKER";
const SECRET_MARKER = "P3E11SECRETMARKER";
const BIG_MARKER = "P3E11BIGSITE";

const evidenceDir = path.resolve(root, "docs/issues/evidence");
const screenshotRoot = path.join(evidenceDir, "screenshots", "P3-T049");
const reportPath = path.join(evidenceDir, "P3-T049-report.json");
fs.mkdirSync(screenshotRoot, { recursive: true });

const runLabel = process.env.P3T049_RUN_LABEL ?? null;
const freshReport = process.env.P3T049_FRESH === "1";
const skipBuild = process.env.P3T049_SKIP_BUILD === "1";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p3t049-"));
const migrations = loadMigrations();

const goBin = fs.existsSync("/Users/xiaogang/sdk/go1.25.5/bin/go")
  ? "/Users/xiaogang/sdk/go1.25.5/bin/go"
  : "go";
const basePathEnv = [
  goBin === "go" ? "" : path.dirname(goBin),
  "/Users/xiaogang/sdk/go1.25.5/bin",
  "/opt/homebrew/bin",
  process.env.PATH ?? "",
]
  .filter(Boolean)
  .join(":");

/* ------------------------------------------------------------------ report */

function loadReport() {
  if (freshReport) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(reportPath, "utf8"));
    if (parsed && Array.isArray(parsed.runs)) return parsed;
  } catch {
    /* ignore missing or malformed report */
  }
  return null;
}

const run = {
  startedAtMs: Date.now(),
  label: null,
  startedAt: new Date().toISOString(),
  finishedAt: null,
  result: "running",
  baseline: null,
  environment: {},
  dbDrill: {},
  seo: {},
  redirects: {},
  aiDistribution: {},
  restricted: {},
  export: {},
  adminMatrix: [],
  checks: [],
  scenes: [],
  pageErrors: [],
  unverified: [],
};

const screenshotDir = path.join(
  screenshotRoot,
  runLabel ? `run-${runLabel}` : `run-${Date.now()}`,
);
fs.mkdirSync(screenshotDir, { recursive: true });

let currentSceneLabel = "setup";
const elapsed = () => `${((Date.now() - run.startedAtMs) / 1000).toFixed(1)}s`;
function markPass(label, detail = null) {
  run.checks.push({ label, status: "pass", detail });
  console.log(`PASS (${run.checks.length}) [${elapsed()}]: ${label}`);
}

/* --------------------------------------------------------------- processes */

const command = (bin, args, options = {}) => {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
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
  return (result.stdout ?? "").trim();
};
const docker = (args, options = {}) => command("docker", args, options);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const children = [];
function startProcess(label, bin, args, options = {}) {
  const child = spawn(bin, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state = { label, child, log: "" };
  const capture = (chunk) => {
    state.log = (state.log + chunk).slice(-300000);
  };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  children.push(state);
  return state;
}
async function stopProcess(state) {
  if (!state?.child || state.child.exitCode !== null) return;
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

/* ------------------------------------------------------------ postgres/sql */

let pgPort;
let coreOrigin;
let coreBase;
let coreToken = "";
let rendererBase;
let rendererSecret;
let storageState;
let meiliBase;
let meiliKey;

const psqlArgs = (spec) => [
  "exec",
  "-i",
  pgContainer,
  "psql",
  "-h",
  "127.0.0.1",
  "-U",
  "postgres",
  "-XAt",
  "-v",
  "ON_ERROR_STOP=on",
  "-d",
  spec,
];
const queryDb = (spec, sql) => command("docker", [...psqlArgs(spec), "-c", sql]);
const query = (sql) => queryDb(stackDb, sql);
const applySQL = (spec, sql) =>
  command("docker", psqlArgs(spec), { input: sql });
const createDb = (name) =>
  docker(["exec", pgContainer, "createdb", "-U", "postgres", name]);

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
const escapeRegExp = (value) =>
  String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* ------------------------------------------------------------------- http */

let idempotency = 0;
async function api(cookie, method, route, body, extra = {}) {
  const headers = { ...extra };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && method !== "HEAD" && !headers["Idempotency-Key"]) {
    idempotency += 1;
    headers["Idempotency-Key"] =
      `p3t049-${String(idempotency).padStart(4, "0")}-${crypto.randomUUID()}`;
  }
  const response = await fetch(`${coreBase}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  const raw = buffer.toString("utf8");
  let parsed = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  return {
    status: response.status,
    etag: response.headers.get("etag") ?? "",
    body: parsed,
    raw,
    buffer,
    headers: response.headers,
  };
}
const ok = async (cookie, method, route, body, extra = {}) => {
  const result = await api(cookie, method, route, body, extra);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${route} -> ${result.status}: ${result.raw.slice(0, 800)}`,
  );
  return result;
};
const problemCode = (response) => response.body?.code ?? "";

async function fetchText(url, init = {}) {
  const response = await fetch(url, init);
  return {
    status: response.status,
    headers: response.headers,
    text: await response.text(),
    location: response.headers.get("location") ?? "",
  };
}

/* -------------------------------------------------------------- watch pages */

const consoleAbsences = [
  { status: 401, pattern: /\/auth\/session$/ },
  { status: 404, pattern: /\/organizations\/.+\/identity-provider$/ },
  { status: 403, pattern: /\/organizations\/.+\/identity-provider$/ },
  { status: 404, pattern: /\/assets\/.*$/ },
  { status: 404, pattern: /\/favicon\.ico$/ },
  { status: 401, pattern: /\/auth\/login$/ },
  // The S7 strong If-Match conflict is an intentional, handled 412.
  { status: 412, pattern: /\/distribution-settings$/ },
  // S5 intentionally navigates to a restricted reader page before login; the
  // 401 login page is the expected dual-entry response, not a failure.
  { status: 401, pattern: /\/s\/p3e11-[^/]+\// },
];
function watchPage(page, label) {
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(`pageerror: ${String(error)}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    const source = message.location()?.url ?? "";
    if (/favicon\.ico/.test(text) || /favicon\.ico/.test(source)) return;
    const statusMatch = /status of (\d{3})/.exec(text);
    if (statusMatch) {
      const status = Number(statusMatch[1]);
      if (
        consoleAbsences.some(
          (entry) => entry.status === status && entry.pattern.test(source),
        )
      ) {
        return;
      }
    }
    errors.push(`console: ${text}${source ? ` @ ${source}` : ""}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 500) {
      errors.push(`http ${response.status()} ${response.url()}`);
    }
  });
  page.__pageLabel = label;
  return errors;
}
const pageErrorEntries = [];
function trackPage(page, label) {
  const errors = watchPage(page, label);
  pageErrorEntries.push({ page, label, errors });
  return errors;
}

async function shot(page, name) {
  try {
    await page.screenshot({
      path: path.join(screenshotDir, `${name}.png`),
      fullPage: true,
    });
  } catch {
    /* best-effort screenshot */
  }
}

async function settle(page, ms = 250) {
  await page.waitForTimeout(ms);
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
    `${label}: axe critical/serious ${JSON.stringify(
      severe.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes
          .slice(0, 3)
          .map((n) => String(n.html).slice(0, 180)),
      })),
    )}`,
  );
  return { critical: 0, serious: 0, minor: results.violations.length };
}

async function overflowMetrics(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    return {
      documentOverflowPx: doc.scrollWidth - doc.clientWidth,
      viewport: window.innerWidth,
    };
  });
}

/* ------------------------------------------------------------- KDoc builders */

const text = (value, marks = []) =>
  marks.length ? { type: "text", text: value, marks } : { type: "text", text: value };
const p = (id, value) => ({ type: "paragraph", id, content: [text(value)] });
const heading = (id, level, value, extra = {}) => ({
  type: "heading",
  id,
  attrs: { level, ...extra },
  content: [text(value)],
});
const tableCell = (id, value, header = false) => ({
  type: header ? "tableHeader" : "tableCell",
  id,
  content: [p(`${id}-p`, value)],
});
const tableRow = (id, cells) => ({ type: "tableRow", id, content: cells });
const table = (id, rows) => ({ type: "table", id, content: rows });
const bulletList = (id, values) => ({
  type: "bulletList",
  id,
  content: values.map((value, index) => ({
    type: "listItem",
    id: `${id}-li-${index + 1}`,
    content: [p(`${id}-p-${index + 1}`, value)],
  })),
});
const orderedList = (id, values) => ({
  type: "orderedList",
  id,
  attrs: { start: 1 },
  content: values.map((value, index) => ({
    type: "listItem",
    id: `${id}-li-${index + 1}`,
    content: [p(`${id}-p-${index + 1}`, value)],
  })),
});
const columns = (id, left, right) => ({
  type: "columns",
  id,
  attrs: { gap: 16 },
  content: [
    { type: "column", id: `${id}-left`, attrs: { width: 50 }, content: left },
    { type: "column", id: `${id}-right`, attrs: { width: 50 }, content: right },
  ],
});
const mathBlock = (id, latex) => ({ type: "mathBlock", id, attrs: { latex } });
const drawingBlock = (id, drawingId, version) => ({
  type: "drawingBlock",
  id,
  attrs: { drawingId, version },
});
const snippetRef = (id, snippetId, revision) => ({
  type: "snippetRef",
  id,
  attrs: { snippetId, revision },
});
const documentRef = (id, documentId, blockId) => ({
  type: "documentRef",
  id,
  attrs: { documentId, blockId },
});
const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});

/* ------------------------------------------------------- API flow helpers */

let adminCookie;
let editorCookie;
let viewerCookie;

async function documentDraft(documentId, locale = "zh-CN") {
  const response = await ok(
    adminCookie,
    "GET",
    `/documents/${documentId}/draft?locale=${locale}`,
  );
  return { ...response.body, etag: response.etag };
}

async function saveDocumentDraft(documentId, body, title, locale = "zh-CN") {
  const current = await documentDraft(documentId, locale);
  return ok(
    adminCookie,
    "PUT",
    `/documents/${documentId}/draft?locale=${locale}`,
    {
      expectedApprovedRevision: current.approvedRevision ?? null,
      title: title ?? current.title,
      audience: current.audience,
      body,
    },
    { "If-Match": current.etag },
  );
}

async function freezeRevision(documentId, locale = "zh-CN") {
  const draft = await documentDraft(documentId, locale);
  const frozen = await ok(
    adminCookie,
    "POST",
    `/documents/${documentId}/revisions?locale=${locale}`,
    {
      expectedWorkingCopyVersion: draft.workingCopyVersion,
      expectedApprovedRevision: draft.approvedRevision ?? null,
    },
  );
  return frozen.body.revision;
}

async function editorialAction(documentId, action, revision, locale = "zh-CN") {
  const editorial = await ok(
    adminCookie,
    "GET",
    `/documents/${documentId}/editorial?locale=${locale}`,
  );
  await ok(
    adminCookie,
    "POST",
    `/documents/${documentId}/editorial?locale=${locale}`,
    {
      action,
      revision,
      expectedApprovedRevision:
        editorial.body.approvedRevision ?? editorial.body.approved_revision ?? null,
    },
    { "If-Match": editorial.etag },
  );
}

async function createDocument({
  title,
  body,
  spaceId = spaceMainId,
  locale = "zh-CN",
  audience = "Public",
  approve = true,
}) {
  const created = await ok(
    adminCookie,
    "POST",
    `/spaces/${spaceId}/documents`,
    { locale, title, audience, body },
  );
  const documentId = created.body.documentId;
  let revision = null;
  if (approve) {
    revision = await freezeRevision(documentId, locale);
    await editorialAction(documentId, "submit", revision, locale);
    await editorialAction(documentId, "approve", revision, locale);
  }
  return { documentId, revision };
}

async function createSnippet(name, body) {
  const created = await ok(adminCookie, "POST", `/projects/${projectId}/snippets`, {
    name,
    locale: "zh-CN",
    body,
  });
  const snippetId = created.body.snippetId;
  const draft = await ok(
    adminCookie,
    "GET",
    `/snippets/${snippetId}/draft?locale=zh-CN`,
  );
  const frozen = await ok(
    adminCookie,
    "POST",
    `/snippets/${snippetId}/revisions?locale=zh-CN`,
    {
      expectedWorkingCopyVersion: draft.body.workingCopyVersion,
      expectedApprovedRevision: draft.body.approvedRevision ?? null,
    },
  );
  const identity = await ok(adminCookie, "GET", `/snippets/${snippetId}`);
  await ok(
    adminCookie,
    "POST",
    `/snippets/${snippetId}/revisions/${frozen.body.revision}/approve?locale=zh-CN`,
    { expectedApprovedRevision: draft.body.approvedRevision ?? null },
    { "If-Match": identity.etag },
  );
  return { snippetId, revision: frozen.body.revision };
}

async function createFaq({ question, answer, categoryId }) {
  const created = await ok(adminCookie, "POST", `/projects/${projectId}/faqs`, {
    question,
    locale: "zh-CN",
    audience: "Public",
    answer,
  });
  const faqId = created.body.faqId;
  const assignments = await ok(adminCookie, "GET", `/faqs/${faqId}/categories`);
  await ok(
    adminCookie,
    "POST",
    `/faqs/${faqId}/categories`,
    { categoryIds: [categoryId] },
    { "If-Match": assignments.etag },
  );
  const draft = await ok(
    adminCookie,
    "GET",
    `/faqs/${faqId}/draft?locale=zh-CN`,
  );
  const frozen = await ok(
    adminCookie,
    "POST",
    `/faqs/${faqId}/revisions?locale=zh-CN`,
    {
      expectedWorkingCopyVersion: draft.body.workingCopyVersion,
      expectedApprovedRevision: draft.body.approvedRevision ?? null,
    },
  );
  const editorial = await ok(
    adminCookie,
    "GET",
    `/faqs/${faqId}/editorial?locale=zh-CN`,
  );
  await ok(
    adminCookie,
    "POST",
    `/faqs/${faqId}/editorial?locale=zh-CN`,
    {
      action: "submit",
      revision: frozen.body.revision,
      expectedApprovedRevision: editorial.body.approvedRevision ?? null,
    },
    { "If-Match": editorial.etag },
  );
  const review = await ok(
    adminCookie,
    "GET",
    `/faqs/${faqId}/editorial?locale=zh-CN`,
  );
  await ok(
    adminCookie,
    "POST",
    `/faqs/${faqId}/editorial?locale=zh-CN`,
    {
      action: "approve",
      revision: frozen.body.revision,
      expectedApprovedRevision: review.body.approvedRevision ?? null,
      reason: "P3-T049 SEO/AI acceptance",
    },
    { "If-Match": review.etag },
  );
  return { faqId, revision: frozen.body.revision };
}

async function createApiDefinition() {
  const created = await ok(
    adminCookie,
    "POST",
    `/projects/${projectId}/api-definitions`,
    {
      slug: API_MARKER,
      name: "P3E11 平台 API",
      description: "P3-E11 SEO/AI 联合验收 API 定义。",
    },
  );
  const apiDefinitionId = created.body.apiDefinitionId;
  const document = [
    "openapi: 3.0.3",
    "info:",
    "  title: P3E11 Platform API",
    "  version: 1.0.0",
    "  description: P3E11APIDESCRIPTION",
    "paths:",
    "  /users:",
    "    get:",
    "      operationId: listUsers",
    "      summary: 列出用户 P3E11APISUMMARY",
    "      responses:",
    "        '200':",
    "          description: OK",
    "",
  ].join("\n");
  const revision = await ok(
    adminCookie,
    "POST",
    `/api-definitions/${apiDefinitionId}/revisions`,
    { document },
  );
  assert.ok(
    ["valid", "warning"].includes(revision.body.validation?.state),
    `API revision validation: ${JSON.stringify(revision.body.validation)}`,
  );
  return { apiDefinitionId };
}

function makeSolidPng(width, height, rgb) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const offset = y * (width * 3 + 1);
    raw[offset] = 0;
    for (let x = 0; x < width; x += 1) {
      const at = offset + 1 + x * 3;
      raw[at] = rgb[0];
      raw[at + 1] = rgb[1];
      raw[at + 2] = rgb[2];
    }
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0, 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function createDrawing() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="152" viewBox="0 0 480 152"><rect width="480" height="152" fill="#ffffff"/><rect x="40" y="40" width="160" height="72" rx="8" fill="#e8f0fe" stroke="#1a73e8" stroke-width="2"/><text x="120" y="82" font-family="sans-serif" font-size="14" text-anchor="middle" fill="#1f2937">${DRAWING_MARKER}</text><rect x="280" y="40" width="160" height="72" rx="8" fill="#e8f0fe" stroke="#1a73e8" stroke-width="2"/><text x="360" y="82" font-family="sans-serif" font-size="14" text-anchor="middle" fill="#1f2937">DocFabric</text><line x1="200" y1="76" x2="280" y2="76" stroke="#1a73e8" stroke-width="2"/></svg>`;
  const created = await ok(adminCookie, "POST", `/projects/${projectId}/drawings`, {
    title: "P3E11 架构画板",
    schemaJson: JSON.stringify({
      schemaVersion: 1,
      elements: [
        { id: "p3e11-el-1", shape: "rect", text: DRAWING_MARKER },
        { id: "p3e11-el-2", shape: "rect", text: "DocFabric" },
      ],
      edges: [{ id: "p3e11-edge-1", source: "p3e11-el-1", target: "p3e11-el-2" }],
    }),
    svgContent: svg,
    pngBase64: makeSolidPng(96, 32, [232, 240, 254]).toString("base64"),
    widthPx: 480,
    heightPx: 152,
  });
  return { drawingId: created.body.drawingId, version: created.body.version };
}

/* ---------------------------------------------------------- site/publication */

const siteSlug = {};
let adminBearer = "";
let guideRouteAfterSlugChange = "";

async function siteSlugFor(siteId) {
  if (siteSlug[siteId]) return siteSlug[siteId];
  const site = await ok(adminCookie, "GET", `/sites/${siteId}`);
  siteSlug[siteId] = site.body.slug;
  return siteSlug[siteId];
}

async function createSite(name, template = "help-center") {
  const created = await ok(adminCookie, "POST", `/projects/${projectId}/sites`, {
    name,
    template,
    ownerUserId: adminUserId,
  });
  const siteId = created.body.siteId;
  await siteSlugFor(siteId);
  return siteId;
}

async function configureSite(siteId, { name, accessMode, sources } = {}) {
  const read = await ok(adminCookie, "GET", `/sites/${siteId}`);
  const draft = { ...read.body.draft };
  draft.enabledLocales = ["zh-CN"];
  draft.defaultLocale = "zh-CN";
  draft.missingLocalePolicy = "hide";
  draft.fallbackLocale = null;
  if (name) draft.name = name;
  if (accessMode) draft.accessMode = accessMode;
  await ok(adminCookie, "PUT", `/sites/${siteId}/draft`, draft, {
    "If-Match": read.etag,
  });
  if (sources) {
    const current = await ok(adminCookie, "GET", `/sites/${siteId}/sources`);
    await ok(
      adminCookie,
      "PUT",
      `/sites/${siteId}/sources`,
      { sources },
      { "If-Match": current.etag },
    );
  }
  return (await ok(adminCookie, "GET", `/sites/${siteId}`)).body;
}

async function putNavigation(siteId, nodes) {
  const navigation = await ok(adminCookie, "GET", `/sites/${siteId}/navigation`);
  await ok(
    adminCookie,
    "PUT",
    `/sites/${siteId}/navigation`,
    { nodes },
    { "If-Match": navigation.etag },
  );
}

const navigationPage = (nodeId, label, route, documentId) => ({
  nodeId,
  kind: "page",
  label,
  route,
  documentId,
  spaceId: null,
  rootNodeId: null,
  children: [],
});

async function waitBuildSucceeded(siteId, buildId) {
  return waitFor(
    `build ${buildId} succeeded`,
    async () => {
      const detail = await api(
        adminCookie,
        "GET",
        `/sites/${siteId}/builds/${buildId}`,
      );
      if (detail.status === 200 && detail.body.state === "failed") {
        throw new Error(`build failed: ${JSON.stringify(detail.body).slice(0, 1200)}`);
      }
      return detail.status === 200 && detail.body.state === "succeeded"
        ? detail.body
        : null;
    },
    180000,
    300,
  );
}

async function publishSite(siteId) {
  const snapshot = await ok(adminCookie, "POST", `/sites/${siteId}/publications`, {});
  const publicationId = snapshot.body.publicationId;
  const build = await ok(
    adminCookie,
    "POST",
    `/sites/${siteId}/publications/${publicationId}/builds`,
    { retryOf: null },
  );
  const buildId = build.body.buildId;
  await waitBuildSucceeded(siteId, buildId);
  const comparison = await ok(
    adminCookie,
    "GET",
    `/sites/${siteId}/builds/${buildId}/activation`,
  );
  await ok(adminCookie, "POST", `/sites/${siteId}/builds/${buildId}/activation`, {
    confirmed: true,
    comparisonToken: comparison.body.comparisonToken,
  });
  const head = await waitFor(
    `active head ${publicationId} visible`,
    async () => {
      const response = await api(
        adminCookie,
        "GET",
        `/public/sites/${siteId}/publication`,
      );
      return response.status === 200 && response.body.publicationId === publicationId
        ? response
        : null;
    },
    30000,
    300,
  );
  return {
    publicationId,
    buildId,
    manifest: head.body.manifest,
  };
}

async function waitSiteRoute(siteId, innerPath, predicate, label, timeoutMs = 30000) {
  const slug = await siteSlugFor(siteId);
  let last = null;
  try {
    return await waitFor(
      label,
      async () => {
        const response = await fetchText(`${rendererBase}/s/${slug}${innerPath}`, {
          redirect: "manual",
        });
        last = response;
        return predicate(response) ? response : null;
      },
      timeoutMs,
      300,
    );
  } catch (error) {
    throw new Error(
      `${error.message}; last=${last ? `${last.status} ${last.text.slice(0, 200)}` : "none"}`,
    );
  }
}

async function getDistribution(siteId) {
  return ok(adminCookie, "GET", `/sites/${siteId}/distribution-settings`);
}

async function replaceDistribution(siteId, patch) {
  const current = await getDistribution(siteId);
  const body = {
    robotsDisallowAll: current.body.robotsDisallowAll,
    robotsExtraRules: current.body.robotsExtraRules,
    llmsTxtEnabled: current.body.llmsTxtEnabled,
    llmsFullTxtEnabled: current.body.llmsFullTxtEnabled,
    llmsFullMaxBytes: current.body.llmsFullMaxBytes,
    markdownEndpointsEnabled: current.body.markdownEndpointsEnabled,
    ...patch,
  };
  return ok(
    adminCookie,
    "PUT",
    `/sites/${siteId}/distribution-settings`,
    body,
    { "If-Match": current.etag },
  );
}

function routeFromManifest(manifest, kind, predicate = () => true) {
  const list =
    kind === "document"
      ? manifest.documents
      : kind === "faq"
        ? manifest.faqs
        : manifest.apis;
  return (list ?? []).find(predicate)?.route ?? "";
}

/* --------------------------------------------------------------- build helpers */

function buildWorkspaceArtifacts() {
  const steps = [];
  const execStep = (label, cmd, args, opts = {}) => {
    const started = Date.now();
    const result = spawnSync(cmd, args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      ...opts,
      env: {
        ...process.env,
        PATH: basePathEnv,
        GOTOOLCHAIN: "local",
        ...(opts.env ?? {}),
      },
    });
    steps.push({
      label,
      exitCode: result.status,
      seconds: Math.round((Date.now() - started) / 1000),
    });
    assert.equal(
      result.status,
      0,
      `${label} failed (exit ${result.status}):\n${(result.stderr || result.stdout).slice(-4000)}`,
    );
  };

  for (const pkg of [
    "@docfabric/kdoc-renderer",
    "@docfabric/kdoc-tiptap",
    "@docfabric/kdoc-diff",
    "@docfabric/kdoc-editor",
  ]) {
    execStep(pkg, "pnpm", ["--filter", pkg, "build"]);
  }
  execStep("admin-embed", "pnpm", ["console:embed", "--skip-go"]);

  const serverBin = path.join(temp, "docfabric-server");
  const workerBin = path.join(temp, "docfabric-worker");
  const bootstrapBin = path.join(temp, "identity-bootstrap");
  execStep("go-server", goBin, ["build", "-o", serverBin, "./cmd/server"], {
    cwd: path.join(root, "backend"),
  });
  execStep("go-worker", goBin, ["build", "-o", workerBin, "./cmd/worker"], {
    cwd: path.join(root, "backend"),
  });
  execStep(
    "go-bootstrap",
    goBin,
    ["build", "-o", bootstrapBin, "./cmd/identity-bootstrap"],
    { cwd: path.join(root, "backend") },
  );
  execStep("site-renderer", "pnpm", ["--dir", "apps/site-renderer", "build"], {
    env: {
      DOCFABRIC_RENDERER_MODE: "multi-site",
      DOCFABRIC_CORE_URL: coreBase,
      DOCFABRIC_RENDERER_SECRET: rendererSecret,
    },
  });
  return { steps, serverBin, workerBin, bootstrapBin };
}

/* ------------------------------------------------------------------ scenes */

const scenes = [];
const onlyScenes = new Set(
  (process.env.P3T049_SCENES ?? "")
    .split(",")
    .map((value) => value.trim().toUpperCase())
    .filter(Boolean),
);
const sceneEnabled = (id) => onlyScenes.size === 0 || onlyScenes.has(`S${id}`);

async function scene(meta, body) {
  const entry = { id: meta.id, title: meta.title };
  if (!sceneEnabled(meta.id)) {
    entry.status = "skipped";
    entry.skippedReason = "P3T049_SCENES filter";
    scenes.push(entry);
    run.scenes = scenes;
    console.log(`SKIP: S${meta.id} ${meta.title}`);
    return;
  }
  currentSceneLabel = `S${meta.id} ${meta.title}`;
  try {
    await body(entry);
    entry.status = "pass";
    markPass(`S${meta.id} ${meta.title}`);
  } catch (error) {
    entry.status = "fail";
    entry.error = String(error?.stack ?? error);
    throw error;
  } finally {
    scenes.push(entry);
    run.scenes = scenes;
  }
}

/* ==================================================================== main */

let browser;
const rendererState = { process: null };

try {
  run.baseline = command("git", ["rev-parse", "HEAD"]);
  const compose = fs.readFileSync(path.join(root, "deploy/compose.yaml"), "utf8");
  const pgMatch = compose.match(/image:\s*(postgres@sha256:[0-9a-f]{64})/);
  const meiliMatch = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]{64})/,
  );
  assert(pgMatch, "deploy/compose.yaml must pin PostgreSQL by digest");
  assert(meiliMatch, "deploy/compose.yaml must pin Meilisearch by digest");

  /* ============================================== S1: PostgreSQL 双路径演练 */

  await scene(
    {
      id: 1,
      title:
        "PostgreSQL 双路径演练：空库 0001..0003（142 表/42 触发器）与存量 0002→0003 逐字节无损升级、缺行默认读回",
    },
    async (entry) => {
      assert.equal(migrations.length, 3);
      assert.deepEqual(
        migrations.map((migration) => migration.version),
        [1, 2, 3],
      );

      docker([
        "run",
        "-d",
        "--name",
        pgContainer,
        "--publish",
        "127.0.0.1::5432",
        "--env",
        "POSTGRES_HOST_AUTH_METHOD=trust",
        pgMatch[1],
      ]);
      pgPort = docker(["port", pgContainer, "5432/tcp"]).split(":").at(-1);
      await waitFor(
        "postgres ready",
        () => queryDb("postgres", "SELECT 1") === "1",
        90000,
      );
      run.environment.postgres = { image: pgMatch[1], port: Number(pgPort) };

      // ---- A. 空库 0001..0003
      createDb(emptyDb);
      applySQL(emptyDb, migrationSQL(migrations));
      assert.equal(
        queryDb(emptyDb, "SELECT max(version) FROM schema_migrations"),
        "3",
      );
      assert.equal(
        queryDb(emptyDb, "SELECT count(*) FROM schema_migrations"),
        "3",
      );
      const emptyTables = Number(
        queryDb(
          emptyDb,
          "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
        ),
      );
      assert.equal(emptyTables, 142, "0001..0003 yields 142 public tables");
      const emptyTriggers = Number(
        queryDb(
          emptyDb,
          "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
        ),
      );
      assert.equal(emptyTriggers, 42, "42 z_core_change triggers stay unchanged");
      const newTables = queryDb(
        emptyDb,
        `SELECT string_agg(tablename, ',' ORDER BY tablename)
           FROM pg_tables
          WHERE schemaname='public' AND tablename IN ('site_distribution_settings','site_redirects')`,
      );
      assert.equal(newTables, "site_distribution_settings,site_redirects");
      const newConstraints = Number(
        queryDb(
          emptyDb,
          `SELECT count(*) FROM pg_constraint
            WHERE conrelid IN ('public.site_distribution_settings'::regclass,'public.site_redirects'::regclass)`,
        ),
      );
      assert.equal(newConstraints, 13, "0003 owns 13 constraints");
      const newIndexes = queryDb(
        emptyDb,
        `SELECT string_agg(indexname, ',' ORDER BY indexname)
           FROM pg_indexes
          WHERE schemaname='public'
            AND tablename IN ('site_distribution_settings','site_redirects')
            AND indexname='site_redirects_site_updated_idx'`,
      );
      assert.equal(newIndexes, "site_redirects_site_updated_idx");
      const emptyChecksums = queryDb(
        emptyDb,
        "SELECT string_agg(version::text||':'||checksum,',' ORDER BY version) FROM schema_migrations",
      );
      applySQL(emptyDb, migrationSQL(migrations));
      assert.equal(
        queryDb(emptyDb, "SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
        String(emptyTables),
      );
      assert.equal(
        queryDb(
          emptyDb,
          "SELECT string_agg(version::text||':'||checksum,',' ORDER BY version) FROM schema_migrations",
        ),
        emptyChecksums,
        "idempotent replay keeps historical checksums byte-identical",
      );
      entry.empty = {
        migrations: 3,
        tables: emptyTables,
        triggers: emptyTriggers,
        constraints0003: newConstraints,
        idempotentReplay: true,
      };
      markPass(
        `S1 空库 0001..0003：${emptyTables} 表 / ${emptyTriggers} 个 z_core_change 触发器 / 0003 新增 2 表 13 约束 1 索引 / 幂等重放通过`,
      );

      // ---- B. 存量 0002 -> 0003
      createDb(stackDb);
      applySQL(stackDb, migrationSQL(migrations.slice(0, 2)));
      assert.equal(
        queryDb(stackDb, "SELECT max(version) FROM schema_migrations"),
        "2",
      );
      const beforeTables = queryDb(
        stackDb,
        `SELECT count(*) FROM pg_tables WHERE schemaname='public'`,
      );
      assert.equal(beforeTables, "140", "0001..0002 yields 140 public tables");
      assert.equal(
        queryDb(
          stackDb,
          "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
        ),
        "42",
      );
      applySQL(
        stackDb,
        `BEGIN;
         INSERT INTO organizations(id,name) VALUES ('${orgId}','P3E11 联合验收组织');
         INSERT INTO users(id,display_name) VALUES ('${legacyUserId}','P3E11 存量负责人');
         INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
           VALUES ('${legacyProjectId}','${orgId}','P3E11 存量项目','zh-CN','legacy-prj-mv');
         INSERT INTO project_memberships(project_id,user_id,role)
           VALUES ('${legacyProjectId}','${legacyUserId}','administrator');
         INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug)
           VALUES ('${legacySpaceId}','${legacyProjectId}','存量空间','zh-CN','inherit','legacy-space');
         INSERT INTO sites(id,project_id,owner_user_id,lifecycle,current_publication_id,draft,metadata_version,serving_state,organization_id,slug)
           VALUES ('${legacySiteId}','${legacyProjectId}','${legacyUserId}','active',NULL,
             '{"name":"存量 SEO 站点","description":"0002 存量站点","basePath":"/s/legacy-seo","canonicalUrl":"","defaultLocale":"zh-CN","enabledLocales":["zh-CN"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center"}'::jsonb,
             'legacy-site-mv','serving','${orgId}','legacy-seo');
         COMMIT;`,
      );
      const existingTables = queryDb(
        stackDb,
        `SELECT tablename FROM pg_tables
          WHERE schemaname='public'
          ORDER BY tablename`,
      )
        .split("\n")
        .filter(Boolean);
      assert.equal(existingTables.length, 140);
      // schema_migrations necessarily gains version 3 when 0003 is applied, so
      // its pre-upgrade prefix (version <= 2) is compared byte-for-byte; the
      // other 139 business tables are compared in full.
      const digestFor = (tableName) =>
        tableName === "schema_migrations"
          ? queryDb(
              stackDb,
              `SELECT count(*)::text || ':' || COALESCE(md5(string_agg(h, '' ORDER BY h)), '')
                 FROM (SELECT md5(row_to_json(t)::text) AS h FROM public.schema_migrations t WHERE version <= 2) s`,
            )
          : queryDb(stackDb, buildTableDigestSql(tableName));
      const baselineDigests = Object.fromEntries(
        existingTables.map((tableName) => [tableName, digestFor(tableName)]),
      );
      const checksumsBefore = queryDb(
        stackDb,
        `SELECT string_agg(version::text||':'||checksum,',' ORDER BY version)
           FROM schema_migrations WHERE version <= 2`,
      );
      const outboxBefore = queryDb(stackDb, "SELECT count(*) FROM outbox_events");
      const auditBefore = queryDb(stackDb, "SELECT count(*) FROM core_change_audit");
      const seededRows = Number(
        queryDb(
          stackDb,
          `SELECT (SELECT count(*) FROM organizations) + (SELECT count(*) FROM users) +
                  (SELECT count(*) FROM projects) + (SELECT count(*) FROM project_memberships) +
                  (SELECT count(*) FROM spaces) + (SELECT count(*) FROM sites)`,
        ),
      );
      assert.ok(seededRows >= 6, `stocked rows ${seededRows}`);

      applySQL(stackDb, migrationSQL(migrations));
      applySQL(stackDb, migrationSQL(migrations));
      assert.equal(
        queryDb(stackDb, "SELECT max(version) FROM schema_migrations"),
        "3",
      );
      assert.equal(
        queryDb(stackDb, "SELECT count(*) FROM schema_migrations"),
        "3",
      );
      assert.equal(
        queryDb(
          stackDb,
          `SELECT string_agg(version::text||':'||checksum,',' ORDER BY version)
             FROM schema_migrations WHERE version <= 2`,
        ),
        checksumsBefore,
        "0001/0002 historical checksums stay byte-identical",
      );
      assert.equal(
        queryDb(stackDb, "SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
        "142",
      );
      assert.equal(
        queryDb(
          stackDb,
          "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
        ),
        "42",
      );
      assert.equal(
        queryDb(stackDb, "SELECT count(*) FROM outbox_events"),
        outboxBefore,
        "forward migration must not synthesize outbox_events",
      );
      assert.equal(
        queryDb(stackDb, "SELECT count(*) FROM core_change_audit"),
        auditBefore,
        "forward migration must not synthesize core_change_audit",
      );
      assert.equal(
        queryDb(stackDb, "SELECT count(*) FROM site_distribution_settings"),
        "0",
        "0003 must not backfill distribution rows",
      );
      assert.equal(
        queryDb(stackDb, "SELECT count(*) FROM site_redirects"),
        "0",
        "0003 must not synthesize redirects",
      );
      const drift = [];
      for (const tableName of existingTables) {
        const after = digestFor(tableName);
        if (after !== baselineDigests[tableName]) {
          drift.push({ table: tableName, before: baselineDigests[tableName], after });
        }
      }
      assert.deepEqual(drift, [], `existing table drift: ${JSON.stringify(drift)}`);
      entry.upgrade = {
        from: 2,
        to: 3,
        tablesBefore: existingTables.length,
        businessTablesCompared: existingTables.length - 1,
        schemaMigrationPrefixCompared: true,
        tablesAfter: 142,
        driftedTables: 0,
        idempotentReplay: true,
        outboxEvents: Number(outboxBefore),
        auditRows: Number(auditBefore),
      };
      markPass(
        `S1 存量 0002→0003：全部 ${existingTables.length} 张既有表（139 业务表 + schema_migrations 的 ≤2 前缀）md5(row_to_json) 多集逐字节一致（零漂移）、历史校验和一致、零伪造 outbox/审计、0003 新表保持空、幂等重放通过`,
      );
    },
  );

  /* ------------------------------------------------------- isolated services */

  storageState = await startObjectStorage(storageContainer);
  const s3Path = (...segments) =>
    "/" +
    segments
      .flatMap((segment) => String(segment).split("/"))
      .filter((segment) => segment.length > 0)
      .map((segment) => encodeURIComponent(segment))
      .join("/");
  const s3Request = async ({ method, canonicalPath, body, contentType }) => {
    const url = new URL(storageState.endpoint);
    const host = url.host;
    const now = new Date();
    const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = sha256(body ?? Buffer.alloc(0));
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
      sha256(canonicalRequest),
    ].join("\n");
    const hmac = (key, data) =>
      crypto.createHmac("sha256", key).update(data).digest();
    const signingKey = hmac(
      hmac(hmac(hmac("AWS4" + storageState.secretKey, dateStamp), "us-east-1"), "s3"),
      "aws4_request",
    );
    const signature = crypto
      .createHmac("sha256", signingKey)
      .update(stringToSign)
      .digest("hex");
    return fetch(`${storageState.endpoint}${canonicalPath}`, {
      method,
      headers: {
        "Content-Type": contentType,
        "x-amz-content-sha256": payloadHash,
        "x-amz-date": amzDate,
        Authorization: `AWS4-HMAC-SHA256 Credential=${storageState.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      },
      body: method === "PUT" && body?.length ? new Uint8Array(body) : undefined,
    });
  };
  const bucketResponse = await s3Request({
    method: "PUT",
    canonicalPath: s3Path(bucket),
    body: Buffer.alloc(0),
    contentType: "application/xml",
  });
  assert.ok(
    (bucketResponse.status >= 200 && bucketResponse.status < 300) ||
      bucketResponse.status === 409,
    `S3 bucket create -> ${bucketResponse.status}`,
  );
  run.environment.rustfs = { container: storageContainer, bucket };
  markPass("一次性 RustFS 就绪（S3 兼容 + 一次性 bucket）");

  meiliKey = `p3t049-${crypto.randomBytes(8).toString("hex")}`;
  docker([
    "run",
    "-d",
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
    meiliMatch[1],
  ]);
  const meiliPort = docker(["port", meiliContainer, "7700/tcp"]).split(":").at(-1);
  meiliBase = `http://127.0.0.1:${meiliPort}`;
  await waitFor(
    "meilisearch ready",
    async () => {
      try {
        return (await fetch(`${meiliBase}/health`)).ok;
      } catch {
        return false;
      }
    },
    90000,
  );
  run.environment.meilisearch = { image: meiliMatch[1], port: Number(meiliPort) };
  markPass("一次性 Meilisearch v1.55 就绪");

  /* --------------------------------------------------- real Core/Worker/Renderer */

  coreOrigin = `http://127.0.0.1:${await freePort()}`;
  coreBase = `${coreOrigin}/api/v1`;
  rendererBase = `http://127.0.0.1:${await freePort()}`;
  rendererSecret = `p3t049-renderer-${crypto.randomBytes(12).toString("hex")}`;
  const sharedEnv = {
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: stackDb,
    PGSSLMODE: "disable",
    ...storageState.env,
    DOCFABRIC_S3_BUCKET: bucket,
    DOCFABRIC_S3_PREFIX: "p3t049/",
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
    DOCFABRIC_CONSOLE_ORIGINS: coreOrigin,
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_EXPORT_MAX_DOCUMENTS: "1000",
    DOCFABRIC_RENDERER_PUBLIC_URL: rendererBase,
    DOCFABRIC_RENDERER_INTERNAL_URL: rendererBase,
    DOCFABRIC_RENDERER_ROUTING_MODE: "path",
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
    DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
    DOCFABRIC_AI_ALLOW_PRIVATE: "true",
  };
  const dbEnv = {
    ...process.env,
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
    ...sharedEnv,
  };

  let serverBin = path.join(temp, "docfabric-server");
  let workerBin = path.join(temp, "docfabric-worker");
  let bootstrapBin = path.join(temp, "identity-bootstrap");
  if (
    !skipBuild ||
    !fs.existsSync(serverBin) ||
    !fs.existsSync(workerBin) ||
    !fs.existsSync(bootstrapBin)
  ) {
    const built = buildWorkspaceArtifacts();
    serverBin = built.serverBin;
    workerBin = built.workerBin;
    bootstrapBin = built.bootstrapBin;
    run.environment.builds = built.steps;
  }
  markPass("kdoc-renderer/kdoc-editor/admin-web 生产构建 + 真实 Go Core/Worker 编译完成");

  const bootstrap = (userId, displayName, email) =>
    JSON.parse(
      command(
        bootstrapBin,
        [
          "--user-id",
          userId,
          "--organization-id",
          orgId,
          "--display-name",
          displayName,
          "--organization-name",
          "P3E11 联合验收组织",
          "--email",
          email,
          "--password",
          password,
          "--expires-in",
          "2h",
        ],
        { cwd: path.join(root, "backend"), env: dbEnv },
      ),
    );
  const adminBootstrap = bootstrap(adminUserId, "P3T049 Admin", adminEmail);
  adminBearer = adminBootstrap.bearerToken;
  bootstrap(editorUserId, "P3T049 Editor", editorEmail);
  bootstrap(viewerUserId, "P3T049 Viewer", viewerEmail);
  bootstrap(memberUserId, "P3T049 Member", memberEmail);

  query(`
    UPDATE users SET must_change_password=false
     WHERE email IN (${literal(adminEmail)},${literal(editorEmail)},${literal(viewerEmail)},${literal(memberEmail)});
    UPDATE organization_memberships SET role='editor' WHERE user_id='${editorUserId}';
    UPDATE organization_memberships SET role='viewer' WHERE user_id IN ('${viewerUserId}','${memberUserId}');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('${projectId}','${orgId}','P3-E11 联合验收项目','zh-CN','p3t049-prj-mv');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${projectId}','${adminUserId}','administrator'),
      ('${projectId}','${editorUserId}','editor'),
      ('${projectId}','${viewerUserId}','viewer'),
      ('${projectId}','${memberUserId}','viewer');
    INSERT INTO project_memberships(project_id,user_id,role)
      VALUES ('${legacyProjectId}','${adminUserId}','administrator');
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug) VALUES
      ('${spaceMainId}','${projectId}','公开内容空间','zh-CN','inherit','p3e11-main'),
      ('${spaceBigId}','${projectId}','超限内容空间','zh-CN','inherit','p3e11-big'),
      ('${spaceSecretId}','${projectId}','受限内容空间','zh-CN','inherit','p3e11-secret');
  `);

  startProcess("core", serverBin, [], {
    cwd: path.join(root, "backend"),
    env: {
      ...process.env,
      PATH: basePathEnv,
      GOTOOLCHAIN: "local",
      ...sharedEnv,
      DOCFABRIC_SERVER_ADDR: `127.0.0.1:${new URL(coreOrigin).port}`,
    },
  });
  await waitFor(
    "core ready",
    async () => {
      try {
        return (await fetch(`${coreOrigin}/readyz`)).ok;
      } catch {
        return false;
      }
    },
    120000,
  );
  const adminIndex = await fetch(`${coreOrigin}/admin/`);
  assert.equal(adminIndex.status, 200);
  const adminIndexHtml = await adminIndex.text();
  assert.match(adminIndexHtml, /\/admin\/assets\//);
  assert.ok(!/管理端产物未嵌入/.test(adminIndexHtml));
  markPass("真实 Go Core 启动，最新 admin-web 已 go:embed 到 /admin/");

  const workerEnv = {
    ...process.env,
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
    ...sharedEnv,
    DOCFABRIC_WORKER_POLL_INTERVAL: "150ms",
    DOCFABRIC_WORKER_TRANSFER_CONCURRENCY: "2",
    DOCFABRIC_EXPORT_CLEANUP_INTERVAL: "30s",
    DOCFABRIC_EXPORT_TIMEOUT: "5m",
  };
  startProcess("worker", workerBin, [], {
    cwd: path.join(root, "backend"),
    env: workerEnv,
  });
  markPass("真实 Go Worker 启动（poll 150ms）");

  rendererState.process = startProcess(
    "renderer",
    process.execPath,
    ["dist/server/entry.mjs"],
    {
      cwd: path.join(root, "apps/site-renderer"),
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(new URL(rendererBase).port),
        DOCFABRIC_CORE_URL: coreBase,
        DOCFABRIC_RENDERER_SECRET: rendererSecret,
        DOCFABRIC_RENDERER_MODE: "multi-site",
        DOCFABRIC_RENDERER_CACHE_DIR: path.join(temp, "renderer-cache"),
        DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
      },
    },
  );
  await waitFor(
    "renderer ready",
    async () => {
      try {
        return (await fetch(`${rendererBase}/_healthz`)).ok;
      } catch {
        return false;
      }
    },
    90000,
  );
  const rendererHealth = await (await fetch(`${rendererBase}/_healthz`)).json();
  assert.equal(rendererHealth.mode, "multi-site");
  markPass(`真实 site-renderer 就绪（${rendererBase}，multi-site）`);

  const login = async (email) => {
    const response = await fetch(`${coreBase}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(response.status, 200, `${email} login`);
    const rawCookies = response.headers.getSetCookie?.() ?? [];
    const sessionCookie = rawCookies
      .map((cookie) => cookie.split(";")[0])
      .find((pair) => pair.startsWith("docfabric_session="));
    assert.ok(sessionCookie, `${email} login returned no docfabric_session cookie`);
    return sessionCookie;
  };
  adminCookie = await login(adminEmail);
  editorCookie = await login(editorEmail);
  viewerCookie = await login(viewerEmail);
  markPass("四个本地账号登录（admin/editor/viewer/member）");

  // S1 缺行默认读回：0002 存量站点在 0003 上还没有 settings 行。
  const legacySettings = await getDistribution(legacySiteId);
  assert.equal(legacySettings.status, 200);
  assert.deepEqual(
    {
      robotsDisallowAll: legacySettings.body.robotsDisallowAll,
      robotsExtraRules: legacySettings.body.robotsExtraRules,
      llmsTxtEnabled: legacySettings.body.llmsTxtEnabled,
      llmsFullTxtEnabled: legacySettings.body.llmsFullTxtEnabled,
      llmsFullMaxBytes: legacySettings.body.llmsFullMaxBytes,
      markdownEndpointsEnabled: legacySettings.body.markdownEndpointsEnabled,
    },
    {
      robotsDisallowAll: false,
      robotsExtraRules: "",
      llmsTxtEnabled: true,
      llmsFullTxtEnabled: true,
      llmsFullMaxBytes: 2097152,
      markdownEndpointsEnabled: true,
    },
  );
  assert.equal(
    query(`SELECT count(*) FROM site_distribution_settings WHERE site_id='${legacySiteId}'`),
    "0",
    "GET must not create a distribution row",
  );
  run.dbDrill.defaultReadback = {
    siteId: legacySiteId,
    defaults: legacySettings.body,
    rowCreatedByRead: false,
  };
  markPass(
    "S1 存量站点缺行默认读回：GET distribution-settings 返回默认值且不写行（robotsDisallowAll=false / 2 MiB / 全开关 true）",
  );

  /* --------------------------------------------------------- shared content */

  const richBody = kdoc(
    heading("p3e11-h1", 1, "SEO 验收指南", { numbering: true }),
    p("p3e11-p-marker", `${DOC_MARKER} 这是公开站点的富内容正文。`),
    heading("p3e11-h2-table", 2, "表格与公式", { numbering: true }),
    table("p3e11-table", [
      tableRow("p3e11-tr-head", [
        tableCell("p3e11-th-1", "项目", true),
        tableCell("p3e11-th-2", "数值", true),
      ]),
      tableRow("p3e11-tr-1", [
        tableCell("p3e11-td-1", TABLE_MARKER),
        tableCell("p3e11-td-2", "42"),
      ]),
    ]),
    mathBlock("p3e11-math", MATH_MARKER),
    heading("p3e11-h2-columns", 2, "分栏布局", { numbering: true }),
    columns(
      "p3e11-columns",
      [p("p3e11-col-left", `${COLUMN_MARKER}-LEFT`)],
      [p("p3e11-col-right", `${COLUMN_MARKER}-RIGHT`)],
    ),
    heading("p3e11-h2-list", 2, "编号列表", { numbering: true }),
    orderedList("p3e11-ol", [`${NUMBER_MARKER}-ONE`, `${NUMBER_MARKER}-TWO`]),
    bulletList("p3e11-ul", ["公开 SEO 检查", "AI-Ready 分发检查"]),
  );
  // The drawing / snippet / excerpt blocks are appended after their resources exist.
  const targetDocument = await createDocument({
    title: "SEO 摘录目标",
    body: kdoc(
      heading("excerpt-block", 1, "冻结摘录来源", { numbering: true }),
      p("p3e11-excerpt-source", `${EXCERPT_MARKER} 这是被冻结进发布物的目标段落。`),
      p("p3e11-excerpt-extra", "目标文档其余内容不应出现在摘录中。"),
    ),
  });
  const snippet = await createSnippet(
    "P3E11 复用片段",
    kdoc(p("p3e11-snippet-p", `${SNIPPET_MARKER} 冻结片段正文。`)),
  );
  const drawing = await createDrawing();

  const richDocument = await createDocument({
    title: "SEO 验收指南",
    body: kdoc(
      ...richBody.content,
      drawingBlock("p3e11-drawing", drawing.drawingId, drawing.version),
      snippetRef("p3e11-snippet", snippet.snippetId, snippet.revision),
      documentRef("p3e11-excerpt", targetDocument.documentId, "p3e11-excerpt-source"),
    ),
  });
  const referenceDocument = await createDocument({
    title: "SEO 参考手册",
    body: kdoc(
      heading("p3e11-ref-h1", 1, "参考手册", { numbering: true }),
      p("p3e11-ref-p", "REFERENCE_MARKERZQ 公开参考手册正文。"),
    ),
  });
  const faqCategory = await ok(
    adminCookie,
    "POST",
    `/projects/${projectId}/faq-categories`,
    { name: "P3E11 常见问题" },
  );
  const faq = await createFaq({
    question: "P3E11 如何验证 AI-Ready 分发？",
    answer: kdoc(
      p("p3e11-faq-a", `${FAQ_MARKER} 通过 /llms.txt、/llms-full.txt 与单页 Markdown 验证。`),
    ),
    categoryId: faqCategory.body.categoryId,
  });
  const apiDefinition = await createApiDefinition();
  markPass(
    "真实 API 创建并批准富内容文档（表格/公式/分栏/编号/画板/片段/摘录）、参考文档、FAQ 与 OpenAPI API 定义",
  );

  /* ------------------------------------------------------ public site build */

  const publicSiteId = await createSite("P3E11 公开 SEO 站点", "help-center");
  const publicSlug = await siteSlugFor(publicSiteId);
  await configureSite(publicSiteId, {
    name: "P3E11 公开 SEO 站点",
    accessMode: "public",
    sources: [
      {
        kind: "space",
        label: "公开内容空间",
        spaceId: spaceMainId,
        rootNodeId: null,
        categoryId: null,
        apiDefinitionId: null,
      },
      {
        kind: "faq_category",
        label: "P3E11 常见问题",
        spaceId: null,
        rootNodeId: null,
        categoryId: faqCategory.body.categoryId,
        apiDefinitionId: null,
      },
      {
        kind: "api_definition",
        label: "P3E11 平台 API",
        spaceId: null,
        rootNodeId: null,
        categoryId: null,
        apiDefinitionId: apiDefinition.apiDefinitionId,
      },
    ],
  });
  await putNavigation(publicSiteId, [
    navigationPage("p3e11-nav-guide", "SEO 验收指南", "/quick-start", richDocument.documentId),
    navigationPage("p3e11-nav-ref", "SEO 参考手册", "/reference", referenceDocument.documentId),
    navigationPage("p3e11-nav-target", "SEO 摘录目标", "/excerpt-target", targetDocument.documentId),
  ]);
  const publicPublication = await publishSite(publicSiteId);
  const publicManifest = publicPublication.manifest;
  const guideRoute = routeFromManifest(
    publicManifest,
    "document",
    (document) => document.title === "SEO 验收指南",
  );
  const referenceRoute = routeFromManifest(
    publicManifest,
    "document",
    (document) => document.title === "SEO 参考手册",
  );
  const targetRoute = routeFromManifest(
    publicManifest,
    "document",
    (document) => document.title === "SEO 摘录目标",
  );
  const faqRoute = routeFromManifest(publicManifest, "faq");
  const apiRoute = routeFromManifest(publicManifest, "api");
  assert.ok(guideRoute, "guide route missing from manifest");
  assert.ok(referenceRoute, "reference route missing from manifest");
  assert.ok(faqRoute, "faq route missing from manifest");
  assert.ok(apiRoute, "api route missing from manifest");
  markPass(
    `公开站点发布激活：Documents=${publicManifest.documents.length} / FAQs=${publicManifest.faqs.length} / APIs=${publicManifest.apis.length}（guide=${guideRoute} / faq=${faqRoute} / api=${apiRoute}）`,
  );

  /* ------------------------------------------------------------- Playwright */

  browser = await chromium.launch({ headless: true });

  async function loginThroughUi(context, email) {
    const page = await context.newPage();
    trackPage(page, "admin-login");
    await page.goto(`${coreOrigin}/admin/#/login`, {
      waitUntil: "domcontentloaded",
    });
    await page.locator("#login-identifier").waitFor({ timeout: 30000 });
    await page.fill("#login-identifier", email);
    await page.fill("#login-password", password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.waitForFunction(
      () => !document.querySelector("#login-identifier"),
      undefined,
      { timeout: 30000 },
    );
    await settle(page, 300);
    return page;
  }

  function adminUrl(siteId, siteTab) {
    return `${coreOrigin}/admin/#/project/${projectId}/sites?siteId=${encodeURIComponent(
      siteId,
    )}&siteTab=${siteTab}`;
  }

  async function newAdminContext({ width = 1440, height = 900, dark = false } = {}) {
    const context = await browser.newContext({
      viewport: { width, height },
      colorScheme: dark ? "dark" : "light",
      permissions: ["clipboard-read", "clipboard-write"],
    });
    await context.addInitScript(
      ([key, value]) => {
        try {
          window.localStorage.setItem(key, value);
        } catch {
          /* ignore */
        }
      },
      ["docfabric:console-theme", dark ? "midnight" : "pine"],
    );
    return context;
  }

  async function openDistributionTab(page, siteId) {
    await page.goto(adminUrl(siteId, "settings"), {
      waitUntil: "domcontentloaded",
    });
    const tab = page.locator('[data-testid="site-settings-tab-distribution"]');
    await tab.waitFor({ timeout: 45000 });
    if ((await tab.getAttribute("data-state")) !== "active") {
      await tab.click();
    }
    await page
      .locator("#site-distribution-settings-heading")
      .waitFor({ timeout: 45000 });
    await page
      .locator("#site-dist-robots-disallow")
      .waitFor({ timeout: 30000 });
    await settle(page, 350);
  }

  async function openEntrypointsTab(page, siteId, { writable = true } = {}) {
    await page.goto(adminUrl(siteId, "entrypoints"), {
      waitUntil: "domcontentloaded",
    });
    if (writable) {
      await page
        .locator('[data-testid="redirects-add-btn"]')
        .waitFor({ timeout: 45000 });
    } else {
      await page
        .locator('[data-testid="redirects-search-input"]')
        .waitFor({ timeout: 45000 });
    }
    await page
      .locator('[data-testid^="redirect-row-"]')
      .first()
      .or(page.getByText("暂未配置路径重定向", { exact: false }))
      .first()
      .waitFor({ timeout: 45000 });
    await settle(page, 300);
  }

  /* ================================================================= S2 SEO */

  await scene(
    {
      id: 2,
      title:
        "公开站点 SEO：robots.txt / sitemap.xml（Document+FAQ+API+lastmod）/ canonical+OG+JSON-LD+alternate Markdown / robotsDisallowAll 不重启即时切换",
    },
    async (entry) => {
      const rules = "User-agent: GPTBot\nDisallow: /private-bot";
      await replaceDistribution(publicSiteId, { robotsExtraRules: rules });
      const robots = await waitSiteRoute(
        publicSiteId,
        "/robots.txt",
        (response) => response.status === 200 && response.text.includes("GPTBot"),
        "public robots.txt reflects distribution settings",
      );
      assert.match(robots.text, /^User-agent: \*/m);
      assert.match(robots.text, /^Allow: \/$/m);
      assert.match(robots.text, /^Disallow: \/_auth\/$/m);
      assert.match(robots.text, /^Disallow: \/_gateway\/$/m);
      assert.match(robots.text, /^Disallow: \/search$/m);
      assert.match(robots.text, /^User-agent: GPTBot$/m);
      assert.match(
        robots.text,
        new RegExp(
          `^Sitemap: http://127\\.0\\.0\\.1:${new URL(rendererBase).port}/s/${publicSlug}/sitemap\\.xml$`,
          "m",
        ),
      );
      assert.match(String(robots.headers.get("content-type")), /text\/plain/);

      const sitemap = await fetchText(
        `${rendererBase}/s/${publicSlug}/sitemap.xml`,
      );
      assert.equal(sitemap.status, 200);
      assert.match(String(sitemap.headers.get("content-type")), /application\/xml/);
      assert.match(sitemap.text, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
      const canonicalBase = `http://127.0.0.1:${new URL(rendererBase).port}/s/${publicSlug}`;
      for (const route of [guideRoute, referenceRoute, faqRoute, apiRoute]) {
        assert.ok(
          sitemap.text.includes(`<loc>${canonicalBase}${route}</loc>`),
          `sitemap missing ${route}: ${sitemap.text.slice(0, 1200)}`,
        );
      }
      assert.ok(sitemap.text.includes(`<loc>${canonicalBase}/</loc>`));
      assert.ok(sitemap.text.includes(`<lastmod>${publicManifest.generatedAt}</lastmod>`));
      assert.ok(!/llms|search|404|\.md</.test(sitemap.text));

      const guideHtml = await fetchText(`${rendererBase}/s/${publicSlug}${guideRoute}`);
      assert.equal(guideHtml.status, 200);
      const head = guideHtml.text;
      assert.match(
        head,
        new RegExp(
          `<link rel="canonical" href="${escapeRegExp(canonicalBase + guideRoute)}"\\s*/?>`,
        ),
        "canonical link missing",
      );
      assert.match(head, /<meta name="description" content="[^"]{1,160}">/);
      assert.match(head, /<meta property="og:title" content="[^"]+">/);
      assert.match(head, /<meta property="og:type" content="article">/);
      assert.ok(
        head.includes(`<meta property="og:url" content="${canonicalBase}${guideRoute}">`),
      );
      assert.ok(head.includes('<meta property="og:site_name" content="P3E11 公开 SEO 站点">'));
      assert.match(head, /<meta name="twitter:card" content="summary(_large_image)?">/);
      assert.match(
        head,
        new RegExp(
          `<link rel="alternate" type="text/markdown" title="Markdown" href="${escapeRegExp(canonicalBase + guideRoute + ".md")}"\\s*/?>`,
        ),
        "markdown alternate missing",
      );
      const jsonLdBlocks = [
        ...head.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g),
      ].map((match) => match[1]);
      assert.ok(jsonLdBlocks.length >= 1, `json-ld blocks ${jsonLdBlocks.length}`);
      const jsonLd = jsonLdBlocks.join("\n");
      assert.ok(jsonLd.includes('"@type":"TechArticle"'), "TechArticle JSON-LD missing");
      assert.ok(jsonLd.includes('"@type":"BreadcrumbList"'), "BreadcrumbList JSON-LD missing");
      assert.ok(!/<\/script>/i.test(jsonLd));

      const faqHtml = await fetchText(`${rendererBase}/s/${publicSlug}${faqRoute}`);
      assert.equal(faqHtml.status, 200);
      assert.ok(
        faqHtml.text.includes('"@type":"FAQPage"'),
        "FAQPage JSON-LD missing on FAQ route",
      );
      const apiHtml = await fetchText(`${rendererBase}/s/${publicSlug}${apiRoute}`);
      assert.equal(apiHtml.status, 200);
      assert.match(
        apiHtml.text,
        new RegExp(
          `<link rel="canonical" href="${escapeRegExp(canonicalBase + apiRoute)}"\\s*/?>`,
        ),
      );
      assert.ok(apiHtml.text.includes('<meta property="og:type" content="article">'));

      // 不重启即时禁收：robots -> Disallow: / + 无 Sitemap，sitemap -> 404
      const rendererPidBefore = rendererState.process.child.pid;
      assert.ok(rendererPidBefore && rendererState.process.child.exitCode === null);
      await replaceDistribution(publicSiteId, { robotsDisallowAll: true });
      const disallowRobots = await waitSiteRoute(
        publicSiteId,
        "/robots.txt",
        (response) => response.status === 200 && !response.text.includes("Sitemap:"),
        "robotsDisallowAll takes effect without restart",
      );
      assert.equal(disallowRobots.text, "User-agent: *\nDisallow: /\n");
      const noSitemap = await waitSiteRoute(
        publicSiteId,
        "/sitemap.xml",
        (response) => response.status === 404,
        "sitemap 404 under robotsDisallowAll",
      );
      assert.equal(noSitemap.status, 404);
      assert.equal(rendererState.process.child.pid, rendererPidBefore);
      assert.equal(rendererState.process.child.exitCode, null);
      await replaceDistribution(publicSiteId, { robotsDisallowAll: false });
      const restoredSitemap = await waitSiteRoute(
        publicSiteId,
        "/sitemap.xml",
        (response) => response.status === 200,
        "sitemap returns after clearing robotsDisallowAll",
      );
      assert.equal(restoredSitemap.status, 200);

      entry.publicSlug = publicSlug;
      entry.canonicalBase = canonicalBase;
      entry.jsonLdBlocks = jsonLdBlocks.length;
      entry.robots = robots.text;
      entry.sitemapBytes = Buffer.byteLength(sitemap.text);
      entry.instantDisallowWithoutRestart = true;
      run.seo = {
        guideRoute,
        referenceRoute,
        faqRoute,
        apiRoute,
        canonicalBase,
        robots: robots.text,
        sitemapEntries: [guideRoute, referenceRoute, faqRoute, apiRoute],
        jsonLdBlocks: jsonLdBlocks.length,
        instantDisallowWithoutRestart: true,
      };
    },
  );

  /* ========================================================= S3 redirects */

  await scene(
    {
      id: 3,
      title:
        "实时 301/302：Admin 新增规则秒级生效、query 透传、环路/保留路径 422、导航改 slug 一键补 301 并真实跳转、删除即时恢复",
    },
    async (entry) => {
      const context = await newAdminContext();
      const page = await loginThroughUi(context, adminEmail);
      await openEntrypointsTab(page, publicSiteId);
      await shot(page, "s3-entrypoints-before");

      await page.locator('[data-testid="redirects-add-btn"]').click();
      await page.locator("#redirect-source-path").fill("/legacy-guide");
      await page.locator("#redirect-target-path").fill(guideRoute);
      await page.locator("#redirect-note").fill("P3T049 实时 301 验收");
      await page.locator('[data-testid="redirect-submit-btn"]').click();
      await waitFor(
        "admin redirect list via API",
        async () => {
          const list = await ok(
            adminCookie,
            "GET",
            `/sites/${publicSiteId}/redirects?limit=100`,
          );
          return list.body.items.some((item) => item.sourcePath === "/legacy-guide")
            ? list
            : null;
        },
        20000,
        300,
      );

      const redirectResponse = await waitSiteRoute(
        publicSiteId,
        "/legacy-guide?utm_source=p3t049",
        (response) => response.status === 301,
        "real 301 for /legacy-guide",
      );
      assert.equal(redirectResponse.location, `/s/${publicSlug}${guideRoute}?utm_source=p3t049`);
      assert.match(String(redirectResponse.headers.get("cache-control")), /public, max-age=300/);
      const headResponse = await fetchText(`${rendererBase}/s/${publicSlug}/legacy-guide`, {
        method: "HEAD",
        redirect: "manual",
      });
      assert.equal(headResponse.status, 301);
      markPass("Admin 新增 301 秒级生效、query 参数透传、HEAD 同样返回 301（短缓存）");

      // 环路 / 保留路径 / 自环：API 422 精确字段
      const cycleA = await ok(adminCookie, "POST", `/sites/${publicSiteId}/redirects`, {
        sourcePath: "/loop-a",
        targetPath: "/loop-b",
      });
      const cycle = await api(
        adminCookie,
        "POST",
        `/sites/${publicSiteId}/redirects`,
        { sourcePath: "/loop-b", targetPath: "/loop-a" },
      );
      assert.equal(cycle.status, 422);
      assert.equal(problemCode(cycle), "SITE_REDIRECT_CYCLE");
      assert.ok(
        JSON.stringify(cycle.body.errors ?? []).includes("/targetPath"),
        `cycle error pointer: ${cycle.raw.slice(0, 500)}`,
      );
      for (const reserved of ["/robots.txt", "/sitemap.xml", "/llms.txt", "/search", "/"]) {
        const rejected = await api(
          adminCookie,
          "POST",
          `/sites/${publicSiteId}/redirects`,
          { sourcePath: reserved, targetPath: "/reference" },
        );
        assert.equal(rejected.status, 422, `reserved ${reserved} -> ${rejected.status}`);
        assert.equal(problemCode(rejected), "VALIDATION_FAILED");
        assert.ok(
          JSON.stringify(rejected.body.errors ?? []).includes("/sourcePath"),
          `reserved ${reserved} pointer`,
        );
      }
      const selfCycle = await api(
        adminCookie,
        "POST",
        `/sites/${publicSiteId}/redirects`,
        { sourcePath: "/self-loop", targetPath: "/self-loop" },
      );
      assert.equal(selfCycle.status, 422);
      const external = await ok(
        adminCookie,
        "POST",
        `/sites/${publicSiteId}/redirects`,
        {
          sourcePath: "/external-docs",
          targetPath: "https://example.com/docs",
          statusCode: 302,
        },
      );
      assert.equal(external.body.statusCode, 302);
      const externalResponse = await waitSiteRoute(
        publicSiteId,
        "/external-docs?from=p3t049",
        (response) => response.status === 302,
        "external 302 available",
      );
      assert.equal(
        externalResponse.location,
        "https://example.com/docs?from=p3t049",
      );
      markPass(
        "环路 / 自环 / 保留路径（/、/search、/robots.txt、/sitemap.xml、/llms.txt）全部 422 并定位字段；外部 302 与 query 透传正确",
      );

      // 导航改 slug -> 一键补 301（真实 Admin UI）
      await page.goto(adminUrl(publicSiteId, "navigation"), {
        waitUntil: "domcontentloaded",
      });
      await page.locator('[data-testid="site-nav-tree-pane"]').waitFor({ timeout: 45000 });
      await page
        .locator('[data-testid="site-nav-tree-pane"] button')
        .filter({ hasText: "SEO 验收指南" })
        .first()
        .click();
      const routeInput = page.locator("#navigation-node-route");
      await routeInput.waitFor({ timeout: 15000 });
      await routeInput.fill("/quick-start-v2");
      await page
        .getByRole("button", { name: "保存导航草稿", exact: true })
        .click();
      await page
        .locator('[data-testid="nav-slug-redirect-suggestion"]')
        .waitFor({ timeout: 30000 });
      const suggestionText = await page
        .locator('[data-testid="nav-slug-redirect-suggestion"]')
        .innerText();
      assert.ok(suggestionText.includes("/quick-start"), suggestionText);
      assert.ok(suggestionText.includes("/quick-start-v2"), suggestionText);
      await page.locator('[data-testid="nav-slug-redirect-create-btn"]').click();
      await page
        .locator('[data-testid="nav-slug-redirect-suggestion"]')
        .waitFor({ state: "detached", timeout: 30000 })
        .catch(() => {});
      const slugRedirect = await waitFor(
        "navigation slug redirect created",
        async () => {
          const list = await ok(
            adminCookie,
            "GET",
            `/sites/${publicSiteId}/redirects?limit=100`,
          );
          const found = list.body.items.find(
            (item) =>
              item.sourcePath === "/zh-CN/quick-start" &&
              item.targetPath === "/zh-CN/quick-start-v2",
          );
          return found ?? null;
        },
        30000,
        300,
      );
      assert.equal(slugRedirect.statusCode, 301);
      markPass(
        "Admin 导航改 slug 后非阻断建议流按启用 Locale 一键创建 /zh-CN/quick-start → /zh-CN/quick-start-v2 的 301",
      );

      // 新导航需要重新构建并激活后目标页才存在；旧路径立即 301 到新路径。
      const rebuilt = await publishSite(publicSiteId);
      const newGuideRoute = routeFromManifest(
        rebuilt.manifest,
        "document",
        (document) => document.title === "SEO 验收指南",
      );
      assert.equal(newGuideRoute, "/zh-CN/quick-start-v2");
      guideRouteAfterSlugChange = newGuideRoute;
      const navRedirect = await waitSiteRoute(
        publicSiteId,
        "/zh-CN/quick-start",
        (response) => response.status === 301,
        "old slug 301 after navigation change",
      );
      assert.equal(navRedirect.location, `/s/${publicSlug}/zh-CN/quick-start-v2`);
      const targetPage = await fetchText(
        `${rendererBase}/s/${publicSlug}/zh-CN/quick-start-v2`,
      );
      assert.equal(targetPage.status, 200);
      assert.ok(targetPage.text.includes(DOC_MARKER));
      markPass("重新构建激活后：旧语言路径 301 → 新语言路径 200（内容标记命中）");

      // 删除 /legacy-guide 规则即时恢复（Admin UI + 强 If-Match）
      await openEntrypointsTab(page, publicSiteId);
      const list = await ok(
        adminCookie,
        "GET",
        `/sites/${publicSiteId}/redirects?limit=100`,
      );
      const legacyRule = list.body.items.find((item) => item.sourcePath === "/legacy-guide");
      assert.ok(legacyRule, "legacy redirect rule missing");
      await page.locator(`[data-testid="redirect-delete-${legacyRule.redirectId}"]`).click();
      await page.getByRole("button", { name: "确认删除", exact: true }).click();
      const deleted = await waitSiteRoute(
        publicSiteId,
        "/legacy-guide",
        (response) => response.status === 404,
        "deleted redirect stops applying immediately",
      );
      assert.equal(deleted.status, 404);
      markPass("Admin 删除重定向后即时恢复 404（无需重启 renderer）");

      entry.uiCreated = "/legacy-guide";
      entry.navSlugRedirect = {
        sourcePath: "/zh-CN/quick-start",
        targetPath: "/zh-CN/quick-start-v2",
        statusCode: 301,
        rebuiltPublicationId: rebuilt.publicationId,
      };
      run.redirects = {
        sourcePath: "/zh-CN/quick-start",
        targetPath: "/zh-CN/quick-start-v2",
        statusCode: 301,
        legacyDeleted: true,
        external302Passthrough: true,
        reservedPaths422: 5,
        cycle422: true,
      };
      await context.close();
    },
  );

  /* ====================================================== S4 AI-Ready */

  await scene(
    {
      id: 4,
      title:
        "AI-Ready：/llms.txt、/llms-full.txt 全量与超限截断、富内容 *.md（表格/公式/分栏/编号/摘录/画板/片段/FAQ/API）、复制为 Markdown、开关关闭即时 404",
    },
    async (entry) => {
      const llms = await fetchText(`${rendererBase}/s/${publicSlug}/llms.txt`);
      assert.equal(llms.status, 200);
      assert.match(String(llms.headers.get("content-type")), /text\/plain/);
      assert.ok(llms.text.includes("# P3E11 公开 SEO 站点"));
      assert.ok(llms.text.includes("## Documents"));
      assert.ok(llms.text.includes("## FAQs"));
      assert.ok(llms.text.includes("## API Reference"));
      assert.ok(llms.text.includes(`/quick-start-v2.md`), llms.text.slice(0, 800));
      assert.ok(llms.text.includes(`/reference.md`));
      assert.ok(llms.text.includes(`${faqRoute}.md`));
      assert.ok(llms.text.includes(`${apiRoute}.md`));

      const full = await fetchText(`${rendererBase}/s/${publicSlug}/llms-full.txt`);
      assert.equal(full.status, 200);
      assert.equal(full.headers.get("x-docfabric-truncated"), "false");
      assert.ok(Number(full.headers.get("x-docfabric-included-pages")) >= 3);
      assert.equal(
        full.headers.get("x-docfabric-included-pages"),
        full.headers.get("x-docfabric-total-pages"),
      );
      for (const marker of [
        DOC_MARKER,
        TABLE_MARKER,
        COLUMN_MARKER,
        "P3E11 架构画板",
        SNIPPET_MARKER,
        EXCERPT_MARKER,
        FAQ_MARKER,
        "listUsers",
      ]) {
        assert.ok(full.text.includes(marker), `llms-full.txt missing ${marker}`);
      }

      const guideMd = await fetchText(
        `${rendererBase}/s/${publicSlug}${guideRouteAfterSlugChange}.md`,
      );
      assert.equal(guideMd.status, 200);
      assert.match(String(guideMd.headers.get("content-type")), /text\/markdown/);
      assert.ok(guideMd.text.startsWith("---\n"));
      assert.ok(guideMd.text.includes('title: "SEO 验收指南"'));
      assert.ok(
        guideMd.text.includes(`route: "${guideRouteAfterSlugChange}"`),
      );
      assert.ok(guideMd.text.includes('locale: "zh-CN"'));
      assert.ok(guideMd.text.includes('updatedAt: "'));
      assert.ok(guideMd.text.includes('url: "'));
      assert.ok(guideMd.text.includes("1 SEO 验收指南"), "heading numbering missing");
      assert.ok(guideMd.text.includes("1.1 表格与公式"), "heading numbering missing");
      assert.ok(guideMd.text.includes(TABLE_MARKER));
      assert.ok(guideMd.text.includes("| 项目 | 数值 |"), "table markdown missing");
      assert.ok(guideMd.text.includes("$$"));
      assert.ok(guideMd.text.includes(MATH_MARKER));
      assert.ok(guideMd.text.includes(`${COLUMN_MARKER}-LEFT`));
      assert.ok(guideMd.text.includes(`${COLUMN_MARKER}-RIGHT`));
      assert.ok(guideMd.text.includes(`${NUMBER_MARKER}-ONE`));
      assert.ok(guideMd.text.includes(DRAWING_MARKER) || guideMd.text.includes("P3E11 架构画板"));
      assert.ok(guideMd.text.includes(SNIPPET_MARKER));
      assert.ok(guideMd.text.includes(EXCERPT_MARKER));
      assert.equal(
        guideMd.text.includes("目标文档其余内容不应出现在摘录中"),
        false,
        "frozen excerpt must contain only the referenced block",
      );
      for (const leak of ["documentId", "siteId", "projectId", "publicationId", "apiDefinitionId"]) {
        assert.equal(guideMd.text.includes(leak), false, `*.md leaks ${leak}`);
      }

      const faqMd = await fetchText(`${rendererBase}/s/${publicSlug}${faqRoute}.md`);
      assert.equal(faqMd.status, 200);
      assert.ok(faqMd.text.includes("P3E11 如何验证 AI-Ready 分发？"));
      assert.ok(faqMd.text.includes(FAQ_MARKER));
      const apiMd = await fetchText(`${rendererBase}/s/${publicSlug}${apiRoute}.md`);
      assert.equal(apiMd.status, 200);
      assert.ok(
        apiMd.text.includes("P3E11 平台 API") ||
          apiMd.text.includes("P3E11 Platform API"),
      );
      assert.ok(apiMd.text.includes("listUsers"));
      assert.ok(apiMd.text.includes("/users"));
      markPass(
        "llms.txt 目录、llms-full.txt 全量、富内容单页 Markdown（表格/公式/分栏/编号/画板/片段/冻结摘录）、FAQ 与 API Markdown 全部命中且零内部 ID 泄露",
      );

      // 复制为 Markdown（真实剪贴板 + aria-live）
      const copyContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        permissions: ["clipboard-read", "clipboard-write"],
      });
      const copyPage = await copyContext.newPage();
      trackPage(copyPage, "reader-copy-markdown");
      await copyPage.goto(
        `${rendererBase}/s/${publicSlug}${guideRouteAfterSlugChange}`,
        { waitUntil: "domcontentloaded" },
      );
      const copyButton = copyPage.locator("[data-copy-markdown]");
      await copyButton.waitFor({ timeout: 30000 });
      await copyButton.scrollIntoViewIfNeeded();
      await copyButton.click();
      await copyPage.waitForFunction(
        () =>
          (document.querySelector("[data-copy-markdown-status]")?.textContent ?? "")
            .trim().length > 0,
        undefined,
        { timeout: 10000 },
      );
      const clipboardText = await copyPage.evaluate(() =>
        navigator.clipboard.readText(),
      );
      assert.ok(clipboardText.includes(SNIPPET_MARKER), "clipboard missing document body");
      assert.ok(clipboardText.startsWith("---\n"));
      const statusText = await copyPage
        .locator("[data-copy-markdown-status]")
        .textContent();
      assert.ok(
        (statusText ?? "").includes("已复制") ||
          (statusText ?? "").toLowerCase().includes("copied"),
        `copy status: ${statusText}`,
      );
      await axeZero(copyPage, "reader copy markdown 1440 light");
      await shot(copyPage, "s4-copy-markdown");
      await copyContext.close();
      markPass(
        "阅读页「复制为 Markdown」写入真实剪贴板、内容与 *.md 端点一致、aria-live 状态播报且 axe 0",
      );

      // 开关关闭后即时 404
      await replaceDistribution(publicSiteId, { markdownEndpointsEnabled: false });
      const disabledMd = await waitSiteRoute(
        publicSiteId,
        `${guideRouteAfterSlugChange}.md`,
        (response) => response.status === 404,
        "markdown endpoint 404 when disabled",
      );
      assert.equal(disabledMd.status, 404);
      const disabledLlms = await fetchText(`${rendererBase}/s/${publicSlug}/llms.txt`);
      assert.equal(disabledLlms.status, 200);
      await replaceDistribution(publicSiteId, {
        markdownEndpointsEnabled: true,
        llmsTxtEnabled: false,
        llmsFullTxtEnabled: false,
      });
      await waitSiteRoute(
        publicSiteId,
        "/llms.txt",
        (response) => response.status === 404,
        "llms.txt 404 when disabled",
      );
      await waitSiteRoute(
        publicSiteId,
        "/llms-full.txt",
        (response) => response.status === 404,
        "llms-full.txt 404 when disabled",
      );
      await replaceDistribution(publicSiteId, {
        markdownEndpointsEnabled: true,
        llmsTxtEnabled: true,
        llmsFullTxtEnabled: true,
      });
      markPass("关闭 *.md / llms.txt / llms-full.txt 开关后端点即时 404，重新开启恢复");

      // 大站超限截断（64 KiB）
      const bigDocuments = [];
      for (let index = 1; index <= 4; index += 1) {
        const filler = `${BIG_MARKER}-DOC${index}-`.repeat(2000);
        const doc = await createDocument({
          title: `P3E11 大站文档 ${index}`,
          spaceId: spaceBigId,
          body: kdoc(
            heading(`p3e11-big-h-${index}`, 1, `大站文档 ${index}`, { numbering: true }),
            p(`p3e11-big-p-${index}`, filler),
            p(`p3e11-big-tail-${index}`, `TAILMARKER-DOC${index}`),
          ),
        });
        bigDocuments.push(doc);
      }
      const bigSiteId = await createSite("P3E11 超限站点", "help-center");
      await configureSite(bigSiteId, {
        name: "P3E11 超限站点",
        accessMode: "public",
        sources: [
          {
            kind: "space",
            label: "超限内容空间",
            spaceId: spaceBigId,
            rootNodeId: null,
            categoryId: null,
            apiDefinitionId: null,
          },
        ],
      });
      await putNavigation(
        bigSiteId,
        bigDocuments.map((doc, index) =>
          navigationPage(
            `p3e11-big-nav-${index + 1}`,
            `大站文档 ${index + 1}`,
            `/big-${index + 1}`,
            doc.documentId,
          ),
        ),
      );
      const bigPublication = await publishSite(bigSiteId);
      await replaceDistribution(bigSiteId, { llmsFullMaxBytes: 65536 });
      const bigSlug = await siteSlugFor(bigSiteId);
      const truncated = await waitFor(
        "llms-full.txt truncation",
        async () => {
          const response = await fetchText(`${rendererBase}/s/${bigSlug}/llms-full.txt`);
          return response.status === 200 &&
            response.headers.get("x-docfabric-truncated") === "true"
            ? response
            : null;
        },
        30000,
        300,
      );
      const included = Number(truncated.headers.get("x-docfabric-included-pages"));
      const total = Number(truncated.headers.get("x-docfabric-total-pages"));
      assert.equal(total, 4);
      assert.ok(included >= 1 && included < total, `included ${included}/${total}`);
      assert.ok(Buffer.byteLength(truncated.text, "utf8") <= 65536);
      assert.ok(truncated.text.includes(`${BIG_MARKER}-DOC1-`));
      assert.ok(truncated.text.includes(`${BIG_MARKER}-DOC${included}-`));
      assert.ok(!truncated.text.includes(`${BIG_MARKER}-DOC${included + 1}-`));
      assert.match(truncated.text, /\/big-4\.md|未收录|truncat/i);
      assert.equal(
        truncated.headers.get("x-docfabric-total-pages"),
        String(bigPublication.manifest.documents.length),
      );
      markPass(
        `大站 /llms-full.txt 在文档边界安全截断：${included}/${total} 篇，UTF-8 ${Buffer.byteLength(truncated.text, "utf8")} ≤ 65536 字节，附截断索引尾注`,
      );

      entry.copyMarkdown = true;
      entry.truncation = { included, total, maxBytes: 65536 };
      entry.richMarkdownMarkers = [
        DOC_MARKER,
        TABLE_MARKER,
        MATH_MARKER,
        COLUMN_MARKER,
        NUMBER_MARKER,
        "P3E11 架构画板",
        SNIPPET_MARKER,
        EXCERPT_MARKER,
        FAQ_MARKER,
        "listUsers",
      ];
      run.aiDistribution = {
        llmsTxt: true,
        llmsFull: true,
        truncation: entry.truncation,
        copyMarkdown: true,
        toggles404: true,
      };
    },
  );

  /* ================================================= S5 restricted site */

  await scene(
    {
      id: 5,
      title:
        "受限站点防泄露：robots 固定 Disallow / sitemap 404、未登录 301 源路径与 AI 端点 401 零泄露、登录后 200（no-store/Vary/noindex）、撤权 403",
    },
    async (entry) => {
      const secretDocument = await createDocument({
        title: "P3E11 机密受限指南",
        spaceId: spaceSecretId,
        body: kdoc(
          heading("p3e11-secret-h", 1, "机密受限指南", { numbering: true }),
          p("p3e11-secret-p", `${SECRET_MARKER} 该正文绝不能泄露给未授权读者。`),
        ),
      });
      const secretSiteId = await createSite("P3E11 受限站点", "help-center");
      await configureSite(secretSiteId, {
        name: "P3E11 受限站点",
        accessMode: "restricted",
        sources: [
          {
            kind: "space",
            label: "受限内容空间",
            spaceId: spaceSecretId,
            rootNodeId: null,
            categoryId: null,
            apiDefinitionId: null,
          },
        ],
      });
      await putNavigation(secretSiteId, [
        navigationPage(
          "p3e11-secret-nav",
          "机密受限指南",
          "/secret-guide",
          secretDocument.documentId,
        ),
      ]);
      const secretPublication = await publishSite(secretSiteId);
      const secretSlug = await siteSlugFor(secretSiteId);
      const secretRoute = routeFromManifest(secretPublication.manifest, "document");
      assert.ok(secretRoute, "restricted route missing");
      await ok(adminCookie, "POST", `/sites/${secretSiteId}/redirects`, {
        sourcePath: "/secret-old",
        targetPath: secretRoute,
      });

      const secretBase = `${rendererBase}/s/${secretSlug}`;
      const robots = await fetchText(`${secretBase}/robots.txt`);
      assert.equal(robots.status, 200);
      assert.equal(robots.text, "User-agent: *\nDisallow: /\n");
      assert.match(String(robots.headers.get("cache-control")), /no-store/);
      assert.match(String(robots.headers.get("vary")), /Cookie/i);
      const sitemap = await fetchText(`${secretBase}/sitemap.xml`);
      assert.equal(sitemap.status, 404);
      assert.equal(sitemap.text.includes(SECRET_MARKER), false);

      for (const pathname of [
        secretRoute,
        "/secret-old",
        "/llms.txt",
        "/llms-full.txt",
        `${secretRoute}.md`,
      ]) {
        const response = await fetchText(`${secretBase}${pathname}`, {
          redirect: "manual",
        });
        assert.equal(response.status, 401, `${pathname} must be 401`);
        assert.equal(response.location, "", `${pathname} must not leak a redirect target`);
        for (const leak of [SECRET_MARKER, "P3E11 机密受限指南", secretSiteId]) {
          assert.equal(
            response.text.includes(leak),
            false,
            `${pathname} anonymous 401 leaks ${leak}`,
          );
        }
        assert.match(String(response.headers.get("cache-control")), /no-store, private/);
        assert.match(String(response.headers.get("vary")), /Cookie/);
        assert.match(String(response.headers.get("vary")), /Authorization/);
      }
      markPass(
        "受限站未登录：robots 固定 Disallow / sitemap 404；301 源路径、llms*.txt、*.md 与页面一律 401，零目标路径/正文泄露且 no-store, private + Vary",
      );

      // 读者本地账号登录（同源挂载路径 Cookie）
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      trackPage(page, "restricted-login");
      await page.goto(`${secretBase}${secretRoute}`, { waitUntil: "domcontentloaded" });
      await page.locator('input[name="identifier"]').waitFor({ timeout: 20000 });
      await page.fill('input[name="identifier"]', memberEmail);
      await page.fill('input[name="password"]', password);
      await page.getByRole("button", { name: "使用本地账号登录" }).click();
      await page.waitForURL(new RegExp(`^${rendererBase}/s/`), { timeout: 30000 });
      await page.getByText("机密受限指南").first().waitFor({ timeout: 20000 });
      const cookies = await context.cookies();
      const sessionCookie = cookies.find((cookie) => cookie.name === "docfabric_session");
      assert.ok(sessionCookie, "docfabric_session cookie missing");
      assert.equal(sessionCookie.path, `/s/${secretSlug}`);
      const cookieHeader = `${sessionCookie.name}=${sessionCookie.value}`;
      const authorizedPage = await fetchText(`${secretBase}${secretRoute}`, {
        headers: { cookie: cookieHeader },
      });
      assert.equal(authorizedPage.status, 200);
      assert.ok(authorizedPage.text.includes(SECRET_MARKER));
      assert.equal(/coreBaseUrl/.test(authorizedPage.text), false);
      assert.equal(/"siteId"/.test(authorizedPage.text), false);
      assert.match(
        authorizedPage.text,
        /<meta name="robots" content="noindex, nofollow">/,
      );
      for (const pathname of ["/llms.txt", "/llms-full.txt", `${secretRoute}.md`]) {
        const response = await fetchText(`${secretBase}${pathname}`, {
          headers: { cookie: cookieHeader },
        });
        assert.equal(response.status, 200, `${pathname} authorized`);
        assert.match(String(response.headers.get("cache-control")), /no-store, private/);
        assert.match(String(response.headers.get("vary")), /Cookie/);
        assert.match(String(response.headers.get("vary")), /Authorization/);
        assert.match(String(response.headers.get("x-robots-tag")), /noindex, nofollow/);
        assert.ok(response.text.includes(SECRET_MARKER), `${pathname} body`);
      }
      const authorizedRedirect = await fetchText(`${secretBase}/secret-old`, {
        headers: { cookie: cookieHeader },
        redirect: "manual",
      });
      assert.equal(authorizedRedirect.status, 301);
      assert.equal(authorizedRedirect.location, `/s/${secretSlug}${secretRoute}`);
      markPass(
        "受限站本地账号登录 200：页面与 AI 端点均带 no-store, private + Vary(Cookie,Authorization) + X-Robots-Tag noindex；301 仅在鉴权后下发",
      );
      await axeZero(page, "restricted reader 1440 light");
      await shot(page, "s5-restricted-authorized");
      await context.close();

      // 撤权：删除项目成员资格后同一会话立即 403
      query(`DELETE FROM project_memberships WHERE project_id='${projectId}' AND user_id='${memberUserId}'`);
      for (const pathname of [secretRoute, "/llms.txt", "/llms-full.txt", `${secretRoute}.md`, "/secret-old"]) {
        const response = await fetchText(`${secretBase}${pathname}`, {
          headers: { cookie: cookieHeader },
          redirect: "manual",
        });
        assert.equal(response.status, 403, `${pathname} after revocation`);
        assert.equal(response.location, "");
        for (const leak of [SECRET_MARKER, "P3E11 机密受限指南", secretSiteId]) {
          assert.equal(response.text.includes(leak), false, `${pathname} 403 leaks ${leak}`);
        }
      }
      markPass("撤销项目成员资格后同一受限站会话即时 403，页面 / 301 源路径 / AI 端点零泄露");

      entry.anonymous401 = 5;
      entry.authorized = ["page", "llms.txt", "llms-full.txt", "page.md", "redirect"];
      entry.revoked403 = 5;
      run.restricted = {
        robotsDisallow: true,
        sitemap404: true,
        anonymous401: 5,
        authorized200: 5,
        revoked403: 5,
      };
    },
  );

  /* ============================================== S6 static export */

  await scene(
    {
      id: 6,
      title:
        "DOCFABRIC_RENDERER_MODE=export 静态导出：robots.txt / sitemap.xml / llms.txt / llms-full.txt / *.md / _redirects",
    },
    async (entry) => {
      // 先停止多站点运行时，避免覆盖 Astro dist 时影响后续；S7 只依赖 Core/Admin。
      await stopProcess(rendererState.process);
      const outDir = path.join(root, "apps/site-renderer/dist");
      fs.rmSync(outDir, { recursive: true, force: true });
      const exportBase = "https://seo-acceptance.example.com";
      const result = spawnSync(
        "pnpm",
        ["--dir", "apps/site-renderer", "build"],
        {
          cwd: root,
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
          env: {
            ...process.env,
            PATH: basePathEnv,
            GOTOOLCHAIN: "local",
            DOCFABRIC_RENDERER_MODE: "export",
            DOCFABRIC_SITE_ID: publicSiteId,
            DOCFABRIC_CORE_URL: coreBase,
            DOCFABRIC_CORE_TOKEN: adminBearer,
            DOCFABRIC_SITE_BASE_URL: exportBase,
          },
        },
      );
      assert.equal(
        result.status,
        0,
        `export build failed:\n${(result.stderr || result.stdout).slice(-6000)}`,
      );
      const read = (relative) => {
        const file = path.join(outDir, relative);
        assert.ok(fs.existsSync(file), `export missing ${relative}`);
        return fs.readFileSync(file, "utf8");
      };
      const robots = read("robots.txt");
      assert.match(robots, /^User-agent: \*/m);
      assert.match(robots, /^Allow: \/$/m);
      assert.match(robots, /^Sitemap: https:\/\/seo-acceptance\.example\.com\/sitemap\.xml$/m);
      const sitemap = read("sitemap.xml");
      assert.ok(
        sitemap.includes(
          "<loc>https://seo-acceptance.example.com/zh-CN/quick-start-v2</loc>",
        ),
      );
      assert.ok(
        sitemap.includes("<loc>https://seo-acceptance.example.com/zh-CN/reference</loc>"),
      );
      assert.ok(
        sitemap.includes(
          "<loc>https://seo-acceptance.example.com/zh-CN/excerpt-target</loc>",
        ),
      );
      assert.ok(
        !sitemap.includes(
          "<loc>https://seo-acceptance.example.com/zh-CN/quick-start</loc>",
        ),
      );
      assert.ok(!sitemap.includes("llms"));
      const llms = read("llms.txt");
      assert.ok(llms.includes("# P3E11 公开 SEO 站点"));
      assert.ok(llms.includes("/quick-start-v2.md"));
      const llmsFull = read("llms-full.txt");
      assert.ok(llmsFull.includes(DOC_MARKER));
      assert.ok(llmsFull.includes(FAQ_MARKER));
      const mdFiles = fs
        .readdirSync(outDir, { recursive: true })
        .filter((name) => String(name).endsWith(".md"));
      assert.ok(mdFiles.includes("index.md"), `export md files: ${mdFiles}`);
      assert.ok(
        mdFiles.includes(path.join("zh-CN", "quick-start-v2.md")),
        `export md files: ${mdFiles}`,
      );
      assert.ok(
        mdFiles.includes(path.join("zh-CN", "reference.md")),
        `export md files: ${mdFiles}`,
      );
      const guideMd = read(path.join("zh-CN", "quick-start-v2.md"));
      assert.ok(guideMd.includes(TABLE_MARKER));
      assert.ok(guideMd.includes(SNIPPET_MARKER));
      assert.ok(guideMd.includes(EXCERPT_MARKER));
      const redirects = read("_redirects");
      assert.match(
        redirects,
        /^\/zh-CN\/quick-start \/zh-CN\/quick-start-v2 301$/m,
      );
      assert.ok(!redirects.includes("/legacy-guide"), "deleted redirect must not be exported");
      entry.files = fs
        .readdirSync(outDir, { recursive: true })
        .map(String)
        .filter((name) => /^(robots\.txt|sitemap\.xml|llms.*\.txt|.*\.md|_redirects)$/.test(name))
        .sort();
      entry.sitemapEntries = [
        "/zh-CN/quick-start-v2",
        "/zh-CN/reference",
        "/zh-CN/excerpt-target",
      ];
      entry.redirectsFile = redirects.trim();
      run.export = {
        mode: "export",
        files: entry.files,
        redirectsFile: entry.redirectsFile,
        sitemapBase: exportBase,
      };
      markPass(
        `静态导出产物齐全：robots.txt/sitemap.xml/llms.txt/llms-full.txt/${entry.files.filter((f) => f.endsWith(".md")).length} 个 *.md/_redirects（排除已删除规则）`,
      );
    },
  );

  /* ================================================= S7 admin matrix */

  await scene(
    {
      id: 7,
      title:
        "管理端权限/归档/412 保留输入：viewer 与非负责人只读（403）、归档 409、强 If-Match 412 保留输入、1440/390 × 明暗 axe 0 与 0 横向溢出",
    },
    async (entry) => {
      const matrix = [];

      // Admin：双视口 × 明暗 axe / overflow（分发设置 + 重定向分区）
      for (const viewport of [
        { name: "1440x900", width: 1440, height: 900 },
        { name: "390x844", width: 390, height: 844 },
      ]) {
        for (const dark of [false, true]) {
          const context = await newAdminContext({
            width: viewport.width,
            height: viewport.height,
            dark,
          });
          const page = await loginThroughUi(context, adminEmail);
          await openDistributionTab(page, publicSiteId);
          assert.equal(
            await page.locator('[data-testid="dist-disallow-warning"]').count(),
            0,
          );
          const overflow = await overflowMetrics(page);
          assert.equal(
            overflow.documentOverflowPx,
            0,
            `${viewport.name}/${dark ? "dark" : "light"} distribution overflow`,
          );
          const axe = await axeZero(
            page,
            `admin distribution ${viewport.name} ${dark ? "dark" : "light"}`,
          );
          await shot(page, `s7-distribution-${viewport.name}-${dark ? "dark" : "light"}`);
          await openEntrypointsTab(page, publicSiteId);
          const entryOverflow = await overflowMetrics(page);
          assert.equal(entryOverflow.documentOverflowPx, 0);
          const entryAxe = await axeZero(
            page,
            `admin redirects ${viewport.name} ${dark ? "dark" : "light"}`,
          );
          await shot(page, `s7-redirects-${viewport.name}-${dark ? "dark" : "light"}`);
          matrix.push({
            viewport: viewport.name,
            scheme: dark ? "dark" : "light",
            distributionOverflow: overflow.documentOverflowPx,
            redirectsOverflow: entryOverflow.documentOverflowPx,
            axe: { distribution: axe, redirects: entryAxe },
          });
          await context.close();
        }
      }
      markPass(
        "管理端「SEO 与 AI 分发」与「路径重定向」在 1440×900 / 390×844 × 明暗双主题：0 横向溢出、axe 0 critical/serious",
      );

      // viewer / 非负责人只读
      const viewerContext = await newAdminContext();
      const viewerPage = await loginThroughUi(viewerContext, viewerEmail);
      await openDistributionTab(viewerPage, publicSiteId);
      const viewerAlert = await viewerPage
        .getByText("当前账号仅可查看 SEO 与 AI 分发设置", { exact: false })
        .count();
      assert.ok(viewerAlert > 0, "viewer read-only alert missing");
      assert.equal(
        await viewerPage.getByRole("button", { name: "保存分发设置" }).count(),
        0,
        "viewer must not see the save action",
      );
      await openEntrypointsTab(viewerPage, publicSiteId, { writable: false });
      assert.equal(
        await viewerPage.locator('[data-testid="redirects-add-btn"]').count(),
        0,
        "viewer must not see the add-redirect action",
      );
      const viewerPut = await api(
        viewerCookie,
        "PUT",
        `/sites/${publicSiteId}/distribution-settings`,
        {
          robotsDisallowAll: false,
          robotsExtraRules: "",
          llmsTxtEnabled: true,
          llmsFullTxtEnabled: true,
          llmsFullMaxBytes: 2097152,
          markdownEndpointsEnabled: true,
        },
        { "If-Match": (await getDistribution(publicSiteId)).etag },
      );
      assert.equal(viewerPut.status, 403);
      assert.equal(problemCode(viewerPut), "FORBIDDEN");
      const viewerCreate = await api(viewerCookie, "POST", `/sites/${publicSiteId}/redirects`, {
        sourcePath: "/viewer-denied",
        targetPath: "/reference",
      });
      assert.equal(viewerCreate.status, 403);
      await viewerContext.close();

      const editorContext = await newAdminContext();
      const editorPage = await loginThroughUi(editorContext, editorEmail);
      await openDistributionTab(editorPage, publicSiteId);
      assert.ok(
        (await editorPage
          .getByText("当前账号仅可查看 SEO 与 AI 分发设置", { exact: false })
          .count()) > 0,
        "non-owner editor read-only alert missing",
      );
      assert.equal(
        await editorPage.getByRole("button", { name: "保存分发设置" }).count(),
        0,
      );
      await editorContext.close();
      markPass(
        "viewer 与非负责人 editor：分发设置/重定向只读 UI，写 API 返回 403 FORBIDDEN",
      );

      // 412 保留输入
      const conflictContext = await newAdminContext();
      const conflictPage = await loginThroughUi(conflictContext, adminEmail);
      await openDistributionTab(conflictPage, publicSiteId);
      const current = await getDistribution(publicSiteId);
      await replaceDistribution(publicSiteId, {
        robotsExtraRules: `${current.body.robotsExtraRules}\n# p3t049 bump`,
      });
      const switchControl = conflictPage.locator("#site-dist-robots-disallow");
      await switchControl.scrollIntoViewIfNeeded();
      await switchControl.click();
      await conflictPage.getByRole("button", { name: "保存分发设置" }).click();
      await conflictPage
        .getByText("重新载入最新设置", { exact: false })
        .waitFor({ timeout: 20000 });
      assert.equal(await switchControl.getAttribute("data-state"), "checked");
      assert.ok(
        (await conflictPage
          .getByText("服务器配置已变化", { exact: false })
          .count()) > 0 ||
          (await conflictPage
            .getByText("本地输入已保留", { exact: false })
            .count()) > 0,
        "412 conflict message missing",
      );
      await conflictPage
        .getByRole("button", { name: "重新载入最新设置", exact: true })
        .click();
      await conflictPage.getByRole("button", { name: "确认重新载入", exact: true }).click();
      await waitFor(
        "settings reload clears checked state",
        async () =>
          (await switchControl.getAttribute("data-state")) === "unchecked",
        15000,
        250,
      );
      markPass(
        "强 If-Match 412：设置保存冲突保留本地输入（开关仍为 checked）并可确认重载最新设置",
      );
      await conflictContext.close();

      // 归档 409 与只读 UI（最后执行，归档会冻结项目）
      await ok(adminCookie, "POST", `/projects/${projectId}/archive`, undefined);
      const archivedDistribution = await getDistribution(publicSiteId);
      const archivedPut = await api(
        adminCookie,
        "PUT",
        `/sites/${publicSiteId}/distribution-settings`,
        {
          robotsDisallowAll: false,
          robotsExtraRules: "",
          llmsTxtEnabled: true,
          llmsFullTxtEnabled: true,
          llmsFullMaxBytes: 2097152,
          markdownEndpointsEnabled: true,
        },
        { "If-Match": archivedDistribution.etag },
      );
      assert.equal(archivedPut.status, 409);
      assert.equal(problemCode(archivedPut), "ARCHIVED");
      const archivedCreate = await api(
        adminCookie,
        "POST",
        `/sites/${publicSiteId}/redirects`,
        { sourcePath: "/archived-denied", targetPath: "/reference" },
      );
      assert.equal(archivedCreate.status, 409);
      assert.equal(problemCode(archivedCreate), "ARCHIVED");

      const archivedContext = await newAdminContext();
      const archivedPage = await loginThroughUi(archivedContext, adminEmail);
      await openDistributionTab(archivedPage, publicSiteId);
      assert.ok(
        (await archivedPage
          .getByText("项目或站点已归档", { exact: false })
          .count()) > 0,
        "archived read-only copy missing",
      );
      assert.equal(
        await archivedPage.getByRole("button", { name: "保存分发设置" }).count(),
        0,
      );
      await openEntrypointsTab(archivedPage, publicSiteId, { writable: false });
      assert.equal(
        await archivedPage.locator('[data-testid="redirects-add-btn"]').count(),
        0,
      );
      await shot(archivedPage, "s7-archived-readonly");
      await archivedContext.close();
      markPass(
        "归档项目：分发设置与重定向写 API 返回 409 ARCHIVED，管理端只读 UI 隐藏保存/添加操作",
      );

      entry.matrix = matrix;
      entry.viewerForbidden = true;
      entry.editorReadonly = true;
      entry.conflict412Retained = true;
      entry.archived409 = true;
      run.adminMatrix = matrix;
    },
  );

  /* ================================================================= 收尾 */

  run.finishedAt = new Date().toISOString();
  run.label = runLabel ?? `round-${(loadReport()?.runs.length ?? 0) + 1}`;
  run.pageErrors = pageErrorEntries.flatMap(({ label, errors }) =>
    errors.map((error) => ({ label, error })),
  );
  run.result = run.pageErrors.length === 0 ? "pass" : "fail";
  assert.deepEqual(run.pageErrors, [], "zero pageerror / console.error expected");

  const existing = loadReport();
  const report = existing ?? {
    task: "P3-T049",
    epic: "P3-E11",
    generatedAt: new Date().toISOString(),
    baseline: run.baseline,
    environment: run.environment,
    runs: [],
    totalChecks: 0,
    pageErrors: [],
    unverified: [],
  };
  report.runs.push(run);
  report.totalChecks = report.runs.reduce((sum, item) => sum + item.checks.length, 0);
  report.pageErrors = report.runs.flatMap((item) => item.pageErrors ?? []);
  report.unverified = report.runs.flatMap((item) => item.unverified ?? []);
  report.passed =
    report.runs.every((item) => item.result === "pass") &&
    report.pageErrors.length === 0 &&
    report.unverified.length === 0;
  report.rounds = report.runs.length;
  report.generatedAt = new Date().toISOString();
  report.baseline = run.baseline;
  report.environment = run.environment;
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(
    `\nrun ${report.runs.length} (${run.label}): ${run.checks.length} checks passed, ${report.unverified.length} unverified, ${run.pageErrors.length} pageErrors`,
  );
  console.log(`report written to ${reportPath}`);
  if (!report.passed) process.exitCode = 1;
} catch (error) {
  run.finishedAt = new Date().toISOString();
  run.result = "fail";
  run.error = String(error?.stack ?? error);
  run.label = runLabel ?? `round-${(loadReport()?.runs.length ?? 0) + 1}`;
  run.scenes = scenes;
  run.pageErrors = pageErrorEntries.flatMap(({ label, errors }) =>
    errors.map((pageError) => ({ label, error: pageError })),
  );
  try {
    const existing = loadReport();
    const report = existing ?? {
      task: "P3-T049",
      epic: "P3-E11",
      generatedAt: new Date().toISOString(),
      baseline: run.baseline,
      environment: run.environment,
      runs: [],
      totalChecks: 0,
      pageErrors: [],
      unverified: [],
    };
    report.runs.push(run);
    report.totalChecks = report.runs.reduce((sum, item) => sum + item.checks.length, 0);
    report.pageErrors = report.runs.flatMap((item) => item.pageErrors ?? []);
    report.unverified = report.runs.flatMap((item) => item.unverified ?? []);
    report.passed = false;
    report.rounds = report.runs.length;
    report.generatedAt = new Date().toISOString();
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  } catch {
    /* ignore report write failure */
  }
  console.error(error);
  process.exitCode = 1;
} finally {
  try {
    if (browser) await browser.close();
  } catch {
    /* ignore */
  }
  for (const state of children.reverse()) await stopProcess(state);
  if (process.env.P3T049_KEEP_STACK === "1") {
    console.error(`keeping stack containers for diagnosis: tag=${tag}`);
  } else {
    for (const name of [meiliContainer, storageContainer, pgContainer]) {
      spawnSync("docker", ["rm", "--force", "--volumes", name], { stdio: "ignore" });
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
