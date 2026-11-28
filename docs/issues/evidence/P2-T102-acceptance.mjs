// @ts-nocheck
// P2-T102: 文档差异对比重构（P2-E23）真实栈端到端验收。
//
// 隔离真实栈：一次性 PostgreSQL（0001..0065）+ RustFS + 真实 Go Core Server
// + 真实 Go Worker（AI 异步翻译作业）+ 可控 Mock OpenAI-Compatible Server
// + 生产构建 apps/admin-web/dist（同源 /api 代理）+ Playwright Chromium
// + @axe-core/playwright。
//
// 场景（Spec docs/design/document-diff-redesign-spec.md §2/§3/§4/§5）：
//   S1 RevisionReview 富组件与表格 Diff（增删行/改格/增删列/长表折叠、合并
//      单元格结构重构双表兜底、codeBlock Git Diff、列表与待办 ☐→☑、details
//      自动展开、tabs 变更页签与展开全部、图片换图/属性胶囊、纯格式与链接
//      语义胶囊零原始 JSON、删除块原位与 H1～H3 锚点、大纲与步进器）。
//   S2 三视图：融合 / 并排对齐无错位 / 源码 Markdown Git Diff（@@ 折叠）/
//      只读全文。
//   S3 RevisionReview 真·专注全屏：快捷键与按钮、壳层隐藏、右侧「审校处置」
//      Sheet 抽屉批注保留与真实批准、Esc 退出、Cmd/Ctrl+Shift+F 往返。
//   S4 退回路径：抽屉内填写退回理由并真实退回，批准基准保持不变、零发布。
//   S5 并发草稿冲突 DraftComparison（真实 412、并排差异、复制草稿、同基准
//      不变量、保存不生成 Revision）。
//   S6 AI 整篇改写 DocumentAiModal（「修改对比」Tab、相似度重写配对、内置
//      全屏分层 Esc）。
//   S7 多语言变体翻译 VariantTranslationModal（真实 Worker 作业 + 差异预览 +
//      If-Match 应用保护不自动提审）。
//   S8 FAQ 草稿对比与修订历史（FAQ_ANSWER_RESTRICTION 语义保持）。
//   S9 Snippet 草稿对比与修订历史（图片与嵌套 snippetRef 展开、ADR-018 精确
//      修订语义）。
//  S10 权限与只读红线：reviewer/viewer 只读、无行内编辑、无发布动作。
//  S11 响应式与无障碍矩阵：1440×900 / 1280×800 / 390×844（<768px 并排自动
//      安全降级）× light / dark；0 水平溢出、0 pageerror、axe 0 违规。
//
// 机读报告：docs/issues/evidence/P2-T102-report.json（支持多轮追加 runs[]）
// 截图（本地留存、不入库）：docs/issues/evidence/screenshots/P2-T102/
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import zlib from "node:zlib";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";
import { startObjectStorage } from "../../../scripts/object-storage.mjs";

const root = process.cwd();
const tag = `docfabric-p2t102-${process.pid}`;
const container = tag;
const storageContainer = `${tag}-storage`;
const database = "p2_t102_e2e_test";
const orgId = "org-diff";
const projectId = "prj-diff";
const spaceId = "spc-diff";
const adminEmail = "diff-admin@example.com";
const viewerEmail = "diff-viewer@example.com";
const password = "DocFabric-P2-T102-Pass!";
const consoleDist = path.resolve(root, "apps/admin-web/dist");
const evidenceDir = path.resolve(root, "docs/issues/evidence");
const screenshotRoot = path.join(evidenceDir, "screenshots", "P2-T102");
const reportPath = path.join(evidenceDir, "P2-T102-report.json");
fs.mkdirSync(screenshotRoot, { recursive: true });

const runLabel = process.env.P2T102_RUN_LABEL ?? null;
const freshReport = process.env.P2T102_FRESH === "1";
const skipBuildCheck = process.env.P2T102_SKIP_DIST_CHECK === "1";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t102-"));
const manifest = JSON.parse(
  fs.readFileSync("backend/migrations/manifest.json", "utf8"),
);
const migrations = loadMigrations();
const goBin = fs.existsSync("/Users/xiaogang/sdk/go1.25.5/bin/go")
  ? "/Users/xiaogang/sdk/go1.25.5/bin/go"
  : "go";
const goBinDir = goBin === "go" ? "" : path.dirname(goBin);
const basePathEnv = [
  goBinDir,
  "/Users/xiaogang/sdk/go1.25.5/bin",
  path.join(process.env.HOME ?? "", ".go/go1.25.5/bin"),
  process.env.PATH ?? "",
]
  .filter(Boolean)
  .join(":");

/** 顶层报告：多轮验收追加到 runs[]，机读判定覆盖全部轮次。 */
function loadReport() {
  if (freshReport) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(reportPath, "utf8"));
    if (parsed && Array.isArray(parsed.runs)) return parsed;
  } catch {
    /* 首次运行或旧报告不可解析：重建 */
  }
  return null;
}

const run = {
  label: null,
  startedAt: new Date().toISOString(),
  finishedAt: null,
  result: "running",
  baseline: null,
  environment: {},
  scenes: [],
  responsiveMatrix: [],
  checks: [],
  pageErrors: [],
  unverified: [],
  zeroContractGuard: null,
  expectedAbsenceReads: null,
};

const screenshotDir = path.join(
  screenshotRoot,
  runLabel ? `run-${runLabel}` : `run-${Date.now()}`,
);
fs.mkdirSync(screenshotDir, { recursive: true });

/**
 * 允许出现的「显式缺席」读取：按 URL + 状态精确登记并在报告中单列，
 * 绝不按状态码泛化过滤，5xx 永远算错误。
 */
let currentSceneLabel = "setup";
const EXPECTED_ABSENCE_READS = [
  { status: 404, pattern: /\/organizations\/.+\/identity-provider$/ },
  // 有会话的 viewer 读取身份源配置按合同返回 403（非错误、非泄露）。
  { status: 403, pattern: /\/organizations\/.+\/identity-provider$/ },
  { status: 404, pattern: /\/faqs\/.+\/draft\?locale=/ },
  { status: 404, pattern: /\/snippets\/.+\/draft\?locale=/ },
  { status: 404, pattern: /\/documents\/.+\/draft\?locale=/ },
  { status: 401, pattern: /\/auth\/session$/ },
  // S5 主动制造真实 412 并发冲突：浏览器把该响应记为 console.error，
  // 它正是场景断言目标，按 URL + 状态 + 场景精确登记（不泛化到其他场景）。
  { status: 412, pattern: /\/documents\/.+\/draft\?locale=/, scene: "S5" },
];
const statusOfConsoleText = (text) => {
  const match = /status of (\d{3})/.exec(text);
  return match ? Number(match[1]) : null;
};
const isExpectedAbsence = (status, url, sceneLabel = currentSceneLabel) =>
  EXPECTED_ABSENCE_READS.some(
    (entry) =>
      entry.status === status &&
      entry.pattern.test(url) &&
      (!entry.scene || sceneLabel.startsWith(entry.scene)),
  );
const expectedAbsence = [];

function markPass(label, detail = null) {
  run.checks.push({ label, status: "pass", detail });
  console.log(`PASS (${run.checks.length}): ${label}`);
}
function markUnverified(label, reason) {
  run.unverified.push({ label, reason });
  console.log(`UNVERIFIED: ${label} — ${reason}`);
}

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

const docker = (args) => command("docker", args);
const queryDb = (spec, sql) =>
  docker([
    "exec",
    container,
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
    "-c",
    sql,
  ]);
const query = (sql) => queryDb(database, sql);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

const children = [];
function startProcess(label, bin, args, options) {
  const child = spawn(bin, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state = { label, child, log: "" };
  const capture = (chunk) => {
    state.log = (state.log + chunk).slice(-200000);
  };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  children.push(state);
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

async function freePort() {
  const server = http.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

let browser;
let coreBase;
let consoleBase;
let adminCookie;
let viewerCookie;
let idempotency = 0;
let mockAiBase;
const servers = [];

async function api(cookie, method, route, body, extra = {}) {
  const headers = { ...extra };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && method !== "HEAD" && !headers["Idempotency-Key"]) {
    idempotency += 1;
    headers["Idempotency-Key"] =
      `p2t102-${String(idempotency).padStart(4, "0")}-${randomUUID()}`;
  }
  const response = await fetch(`${coreBase}${route}`, {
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
    etag: response.headers.get("etag") ?? "",
    body: parsed,
    raw,
    headers: response.headers,
  };
}
const ok = async (cookie, method, route, body, extra = {}) => {
  const result = await api(cookie, method, route, body, extra);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${route} -> ${result.status}: ${result.raw.slice(0, 600)}`,
  );
  return result;
};

/* ------------------------------------------------------------ KDoc builders */

const paragraph = (id, text, marks) => ({
  type: "paragraph",
  id,
  content: text ? [{ type: "text", text, ...(marks ? { marks } : {}) }] : [],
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
// 表格单元格同时需要自身 `id` 与内部段落 `id`（KDoc V1 要求所有块都有稳定 ID）。
let cellSeq = 0;
const resetCellIds = () => {
  cellSeq = 0;
};
const cell = (text, header = false, attrs = {}) => {
  const seq = ++cellSeq;
  return {
    type: header ? "tableHeader" : "tableCell",
    id: `tc-${seq}`,
    ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
    content: [
      {
        type: "paragraph",
        id: `tcp-${seq}`,
        content: text ? [{ type: "text", text }] : [],
      },
    ],
  };
};
const row = (id, cells) => ({ type: "tableRow", id, content: cells });
const codeBlock = (id, language, text) => ({
  type: "codeBlock",
  id,
  attrs: { language },
  content: [{ type: "text", text }],
});
const flatten = (node, out = []) => {
  out.push(node);
  for (const child of node?.content ?? []) flatten(child, out);
  return out;
};
const allParagraphText = (body) =>
  flatten(body)
    .filter((node) => node.type === "paragraph")
    .map((node) => (node.content ?? []).map((c) => c.text ?? "").join(""))
    .join("\n");

/* ------------------------------------------------------- scenario scaffolding */

async function newPage(context, label) {
  const page = await context.newPage();
  const errors = [];
  // 事件归属当前场景（而非打开页面时的标签），白名单才能按场景收窄。
  const sceneName = () =>
    currentSceneLabel === "setup" ? label : currentSceneLabel;
  page.on("pageerror", (error) => {
    errors.push(`pageerror: ${error}`);
    run.pageErrors.push({
      scene: sceneName(),
      kind: "pageerror",
      text: String(error),
    });
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    const source = message.location()?.url ?? "";
    // 已知无害噪音：浏览器对未注册 favicon 的自动探测。
    if (/favicon\.ico/.test(text) || /favicon\.ico/.test(source)) return;
    const consoleStatus = statusOfConsoleText(text);
    if (
      consoleStatus !== null &&
      isExpectedAbsence(consoleStatus, source, sceneName())
    ) {
      expectedAbsence.push({
        scene: sceneName(),
        status: consoleStatus,
        source,
        text,
      });
      return;
    }
    errors.push(`console: ${text}${source ? ` @ ${source}` : ""}`);
    run.pageErrors.push({
      scene: sceneName(),
      kind: "console.error",
      text,
      source,
    });
  });
  page.on("response", (response) => {
    const status = response.status();
    if (status >= 500) {
      errors.push(`http ${status} ${response.url()}`);
      run.pageErrors.push({
        scene: sceneName(),
        kind: "http",
        text: `${status} ${response.url()}`,
      });
    }
  });
  return { page, errors };
}

async function shot(page, name) {
  const file = path.join(screenshotDir, `${name}.png`);
  await page.screenshot({ path: file });
  return file;
}

/**
 * 等待入场/退场动画全部结束后再做视觉与 axe 断言：Radix 弹窗 fade-in 会临时
 * 压低祖先不透明度，导致 color-contrast 假阳性；真实用户看到的是稳定态。
 */
async function settleAnimations(page) {
  await page
    .waitForFunction(
      () => document.getAnimations().every((a) => a.playState !== "running"),
      undefined,
      { timeout: 15000 },
    )
    .catch(() => {});
  await page.waitForTimeout(150);
}

async function axeZero(page, label, includeSelector = null) {
  let builder = new AxeBuilder({ page }).withTags([
    "wcag2a",
    "wcag2aa",
    "wcag21a",
    "wcag21aa",
  ]);
  if (includeSelector) builder = builder.include(includeSelector);
  const results = await builder.analyze();
  assert.deepEqual(
    results.violations.map((v) => `${v.id}:${v.impact}(${v.nodes.length})`),
    [],
    `${label}: axe violations ${JSON.stringify(
      results.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.slice(0, 3).map((n) => n.html.slice(0, 200)),
      })),
    )}`,
  );
  return results.violations.length;
}

async function overflowMetrics(page, rootSelector) {
  return page.evaluate((selector) => {
    const doc = document.documentElement;
    const root = selector ? document.querySelector(selector) : null;
    const offenders = [];
    if (root) {
      for (const el of root.querySelectorAll("*")) {
        const rect = el.getBoundingClientRect();
        const parent = el.parentElement?.getBoundingClientRect();
        if (!parent) continue;
        if (rect.width > 0 && rect.right > parent.right + 1.5) {
          offenders.push({
            tag: el.tagName.toLowerCase(),
            cls: String(el.className ?? "").slice(0, 80),
            over: Math.round(rect.right - parent.right),
          });
        }
      }
    }
    return {
      documentOverflowPx: doc.scrollWidth - doc.clientWidth,
      rootOverflowPx: root
        ? Math.max(0, root.scrollWidth - root.clientWidth)
        : 0,
      offenders: offenders.slice(0, 5),
    };
  }, rootSelector);
}

/** 差异视图内严禁退化为原始 JSON：正文文本中不得出现序列化对象片段。 */
async function assertNoRawJson(page, label) {
  const text = await page.evaluate(() => {
    const root = document.querySelector("[data-kdoc-diff]");
    return root ? root.innerText : "";
  });
  assert.ok(text.length > 0, `${label}: diff view rendered text`);
  assert.ok(
    !/\{"type":/.test(text) && !/"schema"\s*:\s*"kdoc"/.test(text),
    `${label}: diff view must never print raw KDoc JSON`,
  );
  return text.length;
}

/* ------------------------------------------------------------------ seeding */

async function createAsset(name, defaultAltText, bytes) {
  const created = await ok(
    adminCookie,
    "POST",
    `/projects/${projectId}/assets`,
    {
      name,
      mediaType: "image/png",
      content: bytes.toString("base64"),
      defaultAltText,
    },
  );
  return created.body.assetId;
}

async function createDocument(title, body) {
  const created = await ok(
    adminCookie,
    "POST",
    `/spaces/${spaceId}/documents`,
    {
      locale: "zh-CN",
      title,
      audience: "Internal",
      body,
    },
  );
  return created.body.documentId;
}

async function documentDraft(documentId, locale = "zh-CN") {
  return (
    await ok(
      adminCookie,
      "GET",
      `/documents/${documentId}/draft?locale=${locale}`,
    )
  ).body;
}

async function saveDocumentDraft(documentId, draft, body, title) {
  const current = await api(
    adminCookie,
    "GET",
    `/documents/${documentId}/draft?locale=zh-CN`,
  );
  return ok(
    adminCookie,
    "PUT",
    `/documents/${documentId}/draft?locale=zh-CN`,
    {
      expectedApprovedRevision: draft.approvedRevision ?? null,
      title: title ?? draft.title,
      audience: draft.audience,
      body,
    },
    { "If-Match": current.etag },
  );
}

async function freezeDocumentRevision(documentId) {
  const draft = await documentDraft(documentId);
  const frozen = await ok(
    adminCookie,
    "POST",
    `/documents/${documentId}/revisions?locale=zh-CN`,
    {
      expectedWorkingCopyVersion: draft.workingCopyVersion,
      expectedApprovedRevision: draft.approvedRevision ?? null,
    },
  );
  return frozen.body.revision;
}

async function submitDocument(documentId, revision, expectedApproved) {
  const editorial = await ok(
    adminCookie,
    "GET",
    `/documents/${documentId}/editorial?locale=zh-CN`,
  );
  await ok(
    adminCookie,
    "POST",
    `/documents/${documentId}/editorial?locale=zh-CN`,
    {
      action: "submit",
      revision,
      expectedApprovedRevision: expectedApproved ?? null,
    },
    { "If-Match": editorial.etag },
  );
}

async function approveDocumentViaApi(documentId, revision, expectedApproved) {
  const editorial = await ok(
    adminCookie,
    "GET",
    `/documents/${documentId}/editorial?locale=zh-CN`,
  );
  await ok(
    adminCookie,
    "POST",
    `/documents/${documentId}/editorial?locale=zh-CN`,
    {
      action: "approve",
      revision,
      expectedApprovedRevision: expectedApproved ?? null,
    },
    { "If-Match": editorial.etag },
  );
}

async function createFaq(question, answer) {
  const created = await ok(adminCookie, "POST", `/projects/${projectId}/faqs`, {
    locale: "zh-CN",
    question,
    audience: "Internal",
    answer,
  });
  return created.body.faqId;
}

async function faqDraft(faqId) {
  return (await ok(adminCookie, "GET", `/faqs/${faqId}/draft?locale=zh-CN`))
    .body;
}

async function saveFaqDraft(faqId, body) {
  const current = await ok(
    adminCookie,
    "GET",
    `/faqs/${faqId}/draft?locale=zh-CN`,
  );
  return ok(
    adminCookie,
    "PUT",
    `/faqs/${faqId}/draft?locale=zh-CN`,
    {
      expectedApprovedRevision: current.body.approvedRevision ?? null,
      question: current.body.question,
      audience: current.body.audience,
      answer: body,
    },
    { "If-Match": current.etag },
  );
}

async function submitAndApproveFaq(faqId) {
  const draft = await faqDraft(faqId);
  const frozen = await ok(
    adminCookie,
    "POST",
    `/faqs/${faqId}/revisions?locale=zh-CN`,
    {
      expectedWorkingCopyVersion: draft.workingCopyVersion,
      expectedApprovedRevision: draft.approvedRevision ?? null,
    },
  );
  const revision = frozen.body.revision;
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
      revision,
      expectedApprovedRevision: draft.approvedRevision ?? null,
    },
    { "If-Match": editorial.etag },
  );
  const submitted = await ok(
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
      revision,
      expectedApprovedRevision: draft.approvedRevision ?? null,
    },
    { "If-Match": submitted.etag },
  );
  return revision;
}

async function createSnippet(name, body) {
  const created = await ok(
    adminCookie,
    "POST",
    `/projects/${projectId}/snippets`,
    { name, locale: "zh-CN", body },
  );
  return created.body.snippetId;
}

async function snippetDraft(snippetId) {
  return (
    await ok(adminCookie, "GET", `/snippets/${snippetId}/draft?locale=zh-CN`)
  ).body;
}

async function saveSnippetDraft(snippetId, body) {
  const current = await ok(
    adminCookie,
    "GET",
    `/snippets/${snippetId}/draft?locale=zh-CN`,
  );
  return ok(
    adminCookie,
    "PUT",
    `/snippets/${snippetId}/draft?locale=zh-CN`,
    {
      body,
      expectedApprovedRevision: current.body.approvedRevision ?? null,
    },
    { "If-Match": current.etag },
  );
}

async function submitAndApproveSnippet(snippetId) {
  const draft = await snippetDraft(snippetId);
  const frozen = await ok(
    adminCookie,
    "POST",
    `/snippets/${snippetId}/revisions?locale=zh-CN`,
    {
      expectedWorkingCopyVersion: draft.workingCopyVersion,
      expectedApprovedRevision: draft.approvedRevision ?? null,
    },
  );
  const revision = frozen.body.revision;
  const identity = await ok(adminCookie, "GET", `/snippets/${snippetId}`);
  await ok(
    adminCookie,
    "POST",
    `/snippets/${snippetId}/revisions/${revision}/approve?locale=zh-CN`,
    { expectedApprovedRevision: draft.approvedRevision ?? null },
    { "If-Match": identity.etag },
  );
  return revision;
}

/* ------------------------------------------------------------------ PNG 素材 */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(buffer) {
  let c = -1;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}
function makeSolidPng(width, height, rgb) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rowBytes = 1 + width * 3;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * rowBytes;
    raw[rowOff] = 0;
    for (let x = 0; x < width; x += 1) {
      raw[rowOff + 1 + x * 3] = rgb[0];
      raw[rowOff + 2 + x * 3] = rgb[1];
      raw[rowOff + 3 + x * 3] = rgb[2];
    }
  }
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------- 富组件对比夹具正文 */

const CODE_LEFT_LINES = [
  "# deploy",
  "set -e",
  "cd /srv/app",
  "echo preparing",
  "echo checking",
  "echo packing",
  "echo uploading",
  "echo verifying",
  "echo done",
  "kubectl apply -f deploy.yaml",
  "kubectl rollout status deploy/api",
  "kubectl get pods",
  "kubectl logs deploy/api",
  "kubectl describe svc api",
  "echo finished",
  "echo exit",
];
const CODE_RIGHT_LINES = CODE_LEFT_LINES.map((line, index) =>
  index === 1
    ? "set -euo pipefail"
    : index === 10
      ? "kubectl rollout status deploy/api --timeout=5m"
      : line,
);

const TABLE_HEAD = ["字段", "类型", "说明"];
const TABLE_ROWS = [
  ["id", "string", "主键 ID"],
  ["status", "enum", "当前状态为草稿"],
  ["createdAt", "datetime", "创建时间"],
  ["updatedAt", "datetime", "更新时间"],
  ["owner", "string", "负责人"],
  ["team", "string", "所属团队"],
  ["region", "string", "部署区域"],
  ["quota", "number", "配额上限"],
  ["tier", "enum", "服务等级"],
  ["note", "string", "备注信息"],
];

/**
 * 常规表格改动：左表 4 列（含一个废弃列），右表 5 列（废弃列被删除，
 * 新增「必填」与「负责人」两列），并插入 / 删除整行、修改单元格文本。
 */
function tableMain(side) {
  const legacy = side === "left";
  if (legacy) {
    return {
      type: "table",
      id: "tbl-main",
      content: [
        row("m-head", [
          cell("字段", true),
          cell("类型", true),
          cell("废弃列", true),
          cell("说明", true),
        ]),
        row("m1", [
          cell("id"),
          cell("string"),
          cell("legacy"),
          cell("主键 ID"),
        ]),
        row("m-del", [
          cell("obsolete"),
          cell("boolean"),
          cell("legacy"),
          cell("即将移除"),
        ]),
        row("m2", [
          cell("status"),
          cell("enum"),
          cell("legacy"),
          cell("当前状态为草稿"),
        ]),
      ],
    };
  }
  return {
    type: "table",
    id: "tbl-main",
    content: [
      row("m-head", [
        cell("字段", true),
        cell("类型", true),
        cell("说明", true),
        cell("必填", true),
        cell("负责人", true),
      ]),
      row("m1", [
        cell("id"),
        cell("string"),
        cell("主键 ID"),
        cell("是"),
        cell("平台组"),
      ]),
      row("m-ins", [
        cell("title"),
        cell("string"),
        cell("标题"),
        cell("是"),
        cell("文档组"),
      ]),
      row("m2", [
        cell("status"),
        cell("enum"),
        cell("当前状态为草稿或审核中"),
        cell("是"),
        cell("平台组"),
      ]),
    ],
  };
}

/** 长表：连续超过 6 行未变更时折叠中间未变行（末行改动保持可见）。 */
function tableLong(side) {
  const rows = [
    row("l-head", [cell("字段", true), cell("类型", true), cell("说明", true)]),
  ];
  for (let i = 0; i < 12; i += 1) {
    rows.push(
      row(`l-${i}`, [
        cell(`f${i}`),
        cell("string"),
        cell(i === 11 && side === "right" ? "末行说明已更新" : `说明${i}`),
      ]),
    );
  }
  return { type: "table", id: "tbl-long", content: rows };
}

function tableMerged(side) {
  const header =
    side === "left"
      ? [cell("合并表头", true, { colspan: 2 })]
      : [cell("合并表头（左）", true), cell("合并表头（右）", true)];
  return {
    type: "table",
    id: "tbl-merge",
    content: [row("mr-head", header), row("mr1", [cell("A1"), cell("B1")])],
  };
}

function revisionLeftBody(assetA, assetB) {
  resetCellIds();
  return kdoc(
    heading("h1", 1, "发布基线指南"),
    paragraph("p-intro", "本文说明发布基线的准备步骤与注意事项。"),
    heading("h2-table", 2, "配置表"),
    tableMain("left"),
    heading("h2-long", 2, "长表折叠演示"),
    tableLong("left"),
    heading("h2-merge", 2, "结构重构表"),
    tableMerged("left"),
    heading("h2-code", 2, "部署代码"),
    codeBlock("code", "bash", CODE_LEFT_LINES.join("\n")),
    heading("h2-list", 2, "任务与列表"),
    {
      type: "taskList",
      id: "tasks",
      content: [
        {
          type: "taskItem",
          id: "t1",
          attrs: { checked: false },
          content: [paragraph("t1p", "完成单测")],
        },
        {
          type: "taskItem",
          id: "t2",
          attrs: { checked: true },
          content: [paragraph("t2p", "补充文档")],
        },
      ],
    },
    {
      type: "bulletList",
      id: "bullets",
      content: [
        { type: "listItem", id: "li1", content: [paragraph("li1p", "第一步")] },
        { type: "listItem", id: "li2", content: [paragraph("li2p", "第二步")] },
      ],
    },
    {
      type: "orderedList",
      id: "ol",
      attrs: { start: 1 },
      content: [
        {
          type: "listItem",
          id: "oli1",
          content: [paragraph("oli1p", "初始化")],
        },
      ],
    },
    heading("h2-containers", 2, "折叠与页签"),
    {
      type: "details",
      id: "details",
      attrs: { summary: "高级配置" },
      content: [paragraph("dp", "旧配置说明")],
    },
    {
      type: "tabs",
      id: "tabs",
      content: [
        {
          type: "tab",
          id: "tab1",
          attrs: { label: "Node.js" },
          content: [paragraph("tab1p", "npm install")],
        },
        {
          type: "tab",
          id: "tab2",
          attrs: { label: "Go" },
          content: [paragraph("tab2p", "go get old")],
        },
      ],
    },
    heading("h2-image", 2, "图片"),
    {
      type: "image",
      id: "img-swap",
      attrs: { assetId: assetA, altText: "旧流程图", width: 240 },
    },
    {
      type: "image",
      id: "img-alt",
      attrs: { assetId: assetB, altText: "旧图注", width: 240 },
    },
    heading("h2-format", 2, "格式"),
    paragraph("p-format", "统一术语说明"),
    paragraph("p-link", "参见部署文档", [
      { type: "link", attrs: { href: "https://example.com/old" } },
    ]),
    heading("h2-del", 2, "待删除章节"),
    paragraph("p-to-delete", "这段内容将被删除。"),
    heading("h2-outro", 2, "结语"),
    paragraph("p-outro", "结语：以上为全部基线。"),
  );
}

function revisionRightBody(assetC, assetB) {
  resetCellIds();
  return kdoc(
    heading("h1", 1, "发布基线指南"),
    paragraph(
      "p-intro",
      "本文说明发布基线的准备步骤与注意事项，并补充回滚与演练要求。",
    ),
    heading("h2-table", 2, "配置表"),
    tableMain("right"),
    heading("h2-long", 2, "长表折叠演示"),
    tableLong("right"),
    heading("h2-merge", 2, "结构重构表"),
    tableMerged("right"),
    heading("h2-code", 2, "部署代码"),
    codeBlock("code", "bash", CODE_RIGHT_LINES.join("\n")),
    heading("h2-list", 2, "任务与列表"),
    {
      type: "taskList",
      id: "tasks",
      content: [
        {
          type: "taskItem",
          id: "t1",
          attrs: { checked: true },
          content: [paragraph("t1p", "完成单测")],
        },
        {
          type: "taskItem",
          id: "t2",
          attrs: { checked: true },
          content: [paragraph("t2p", "补充文档")],
        },
      ],
    },
    {
      type: "bulletList",
      id: "bullets",
      content: [
        { type: "listItem", id: "li1", content: [paragraph("li1p", "第一步")] },
        {
          type: "listItem",
          id: "li2",
          content: [paragraph("li2p", "第二步：补充回滚")],
        },
      ],
    },
    {
      type: "orderedList",
      id: "ol",
      attrs: { start: 4 },
      content: [
        {
          type: "listItem",
          id: "oli1",
          content: [paragraph("oli1p", "初始化")],
        },
      ],
    },
    heading("h2-containers", 2, "折叠与页签"),
    {
      type: "details",
      id: "details",
      attrs: { summary: "高级生产配置" },
      content: [paragraph("dp", "新配置说明")],
    },
    {
      type: "tabs",
      id: "tabs",
      content: [
        {
          type: "tab",
          id: "tab1",
          attrs: { label: "Node.js" },
          content: [paragraph("tab1p", "npm install")],
        },
        {
          type: "tab",
          id: "tab2",
          attrs: { label: "Go" },
          content: [paragraph("tab2p", "go get new")],
        },
        {
          type: "tab",
          id: "tab3",
          attrs: { label: "Python" },
          content: [paragraph("tab3p", "pip install")],
        },
      ],
    },
    heading("h2-image", 2, "图片"),
    {
      type: "image",
      id: "img-swap",
      attrs: { assetId: assetC, altText: "新流程图", width: 240 },
    },
    {
      type: "image",
      id: "img-alt",
      attrs: { assetId: assetB, altText: "新图注", width: 320 },
    },
    heading("h2-format", 2, "格式"),
    paragraph("p-format", "统一术语说明", [{ type: "bold" }]),
    paragraph("p-link", "参见部署文档", [
      { type: "link", attrs: { href: "https://example.com/new" } },
    ]),
    heading("h2-del", 2, "待删除章节"),
    heading("h2-outro", 2, "结语"),
    paragraph("p-outro", "结语：以上为全部基线。"),
  );
}

/* --------------------------------------------------------- mock AI 服务 */

function startMockAi() {
  const state = { authoring: 0, translate: 0 };
  const server = http.createServer(async (request, response) => {
    if (!request.url?.startsWith("/v1/chat/completions")) {
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const userContent = body.messages?.at(-1)?.content ?? "";
    let translatePayload = null;
    try {
      const parsed = JSON.parse(userContent);
      if (Array.isArray(parsed?.items) && parsed.targetLocale)
        translatePayload = parsed;
    } catch {
      /* 非 JSON 用户消息：整篇写作请求 */
    }
    if (translatePayload) {
      state.translate += 1;
      const translations = {};
      for (const item of translatePayload.items) {
        translations[item.id] =
          `[${translatePayload.targetLocale} v${state.translate}] ${item.text}`;
      }
      const payload = JSON.stringify({ translations });
      if (!body.stream) {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(
          JSON.stringify({
            model: "mock-chat",
            choices: [
              {
                message: { content: payload },
                finish_reason: "stop",
              },
            ],
            usage: {
              prompt_tokens: 20,
              completion_tokens: 20,
              total_tokens: 40,
            },
          }),
        );
        return;
      }
      response.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
      });
      response.write(
        `data: ${JSON.stringify({
          model: "mock-chat",
          choices: [{ delta: { content: payload } }],
        })}\n\n`,
      );
      response.write(
        `data: ${JSON.stringify({
          model: "mock-chat",
          choices: [{ delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 20, completion_tokens: 20, total_tokens: 40 },
        })}\n\n`,
      );
      response.end("data: [DONE]\n\n");
      return;
    }

    state.authoring += 1;
    // 整篇写作：返回与原文结构相近但带新块 ID 的 Markdown，触发相似度重写配对。
    const markdown = [
      "# 发布基线指南",
      "",
      "本文说明发布基线的准备步骤与注意事项，并补充回滚与演练要求（AI 改写）。",
      "",
      "## 配置表",
      "",
      "| 字段 | 类型 | 必填 | 说明 |",
      "| --- | --- | --- | --- |",
      "| id | string | 是 | 主键 ID |",
      "| status | enum | 是 | 当前状态为草稿或审核中 |",
      "| title | string | 是 | 标题 |",
      "",
      "## 任务与列表",
      "",
      "- [x] 完成单测",
      "- [x] 补充文档",
      "",
      "## 折叠与页签",
      "",
      ":::details[高级生产配置]",
      "新配置说明（AI 润色）。",
      ":::",
      "",
      ":::tabs",
      ":::tab[Go]",
      "go get new",
      ":::",
      ":::",
      "",
      "## 结语",
      "",
      "结语：以上为全部基线（AI 校订）。",
    ].join("\n");
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
    });
    const parts = markdown.match(/[\s\S]{1,48}/g) ?? [];
    for (const part of parts) {
      response.write(
        `data: ${JSON.stringify({
          model: "mock-chat",
          choices: [{ delta: { content: part } }],
        })}\n\n`,
      );
    }
    response.write(
      `data: ${JSON.stringify({
        model: "mock-chat",
        choices: [{ delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 60, completion_tokens: 90, total_tokens: 150 },
      })}\n\n`,
    );
    response.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  return once(server, "listening").then(() => {
    mockAiBase = `http://127.0.0.1:${server.address().port}/v1`;
    return { server, state };
  });
}

/* =============================================================== bootstrap */

const scenes = [];
async function scene(meta, body) {
  const entry = { id: meta.id, title: meta.title };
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

let mockAi;

try {
  // ---- 0. 生产构建前提 ----
  if (!skipBuildCheck) {
    assert(
      fs.existsSync(path.join(consoleDist, "index.html")),
      "production admin-web build exists (apps/admin-web/dist/index.html)",
    );
    markPass("production admin-web build present (apps/admin-web/dist)");
  }

  // ---- 1. 一次性隔离真实栈：PostgreSQL + RustFS + Core + Worker ----
  docker([
    "run",
    "-d",
    "--name",
    container,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    `POSTGRES_DB=${database}`,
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
          container,
          "psql",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
          "-d",
          database,
          "-c",
          "SELECT 1",
        ],
        { stdio: "ignore" },
      ).status === 0,
    60000,
  );
  const pgPort = docker(["port", container, "5432/tcp"]).split(":").at(-1);
  command(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-h",
      "127.0.0.1",
      "-U",
      "postgres",
      "-XAt",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      database,
    ],
    { input: migrationSQL(migrations) },
  );
  const latestVersion = migrations.at(-1).version;
  assert.equal(
    query("SELECT max(version) FROM schema_migrations"),
    String(latestVersion),
  );
  const tableCount = query(
    "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
  );
  run.environment.postgres = {
    image: manifest.image,
    migrations: latestVersion,
    tables: Number(tableCount),
  };
  markPass(
    `disposable PostgreSQL ${manifest.postgresVersion}: 0001..${String(latestVersion).padStart(4, "0")} / ${tableCount} tables`,
    { migrations: latestVersion, tables: Number(tableCount) },
  );

  const storage = await startObjectStorage(storageContainer);
  run.environment.rustfs = { container: storageContainer };
  markPass("disposable RustFS (pinned digest from deploy/compose.yaml) ready");

  const mock = await startMockAi();
  mockAi = mock;
  run.environment.mockAi = { baseUrl: mockAiBase };
  markPass("controllable Mock OpenAI-compatible server ready (chat only)");

  const corePort = await freePort();
  const consolePort = await freePort();
  coreBase = `http://127.0.0.1:${corePort}/api/v1`;
  consoleBase = `http://127.0.0.1:${consolePort}`;
  const oidcKey = randomBytes(32).toString("hex");
  const sharedEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "docfabric-p2t102",
    DOCFABRIC_S3_PREFIX: "p2t102/",
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: oidcKey,
    DOCFABRIC_CONSOLE_ORIGINS: consoleBase,
    DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
    DOCFABRIC_AI_MAX_RATE_LIMIT_RPM: "120",
    DOCFABRIC_MEILISEARCH_URL: "http://127.0.0.1:17700",
    DOCFABRIC_MEILISEARCH_API_KEY: "p2t102-dummy-meili",
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
  };

  const dbEnv = { ...sharedEnv, PGDATABASE: database };
  const bootstrap = (userId, displayName, email) =>
    JSON.parse(
      command(
        goBin,
        [
          "run",
          "./cmd/identity-bootstrap",
          "--user-id",
          userId,
          "--organization-id",
          orgId,
          "--display-name",
          displayName,
          "--organization-name",
          "Diff Redesign Org",
          "--email",
          email,
          "--password",
          password,
        ],
        { cwd: path.join(root, "backend"), env: dbEnv },
      ),
    );
  bootstrap("p2t102-admin", "Diff Admin", adminEmail);
  bootstrap("p2t102-viewer", "Diff Viewer", viewerEmail);
  query(`
    UPDATE users SET must_change_password=false WHERE email IN ('${adminEmail}','${viewerEmail}');
    UPDATE organization_memberships SET role='viewer' WHERE user_id='p2t102-viewer';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES('${projectId}','${orgId}','Diff Redesign Acceptance','zh-CN','prj102-mv1');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${projectId}','p2t102-admin','administrator'),
      ('${projectId}','p2t102-viewer','viewer');
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode)
      VALUES('${spaceId}','${projectId}','差异验收空间','zh-CN','inherit');
  `);
  markPass(
    "real Organization/Project/Space seeded through Core bootstrap CLI + SQL identity rows",
  );

  const coreBin = path.join(temp, "docfabric-server");
  command(goBin, ["build", "-o", coreBin, "./cmd/server"], {
    cwd: path.join(root, "backend"),
  });
  startProcess("core", coreBin, [], {
    cwd: path.join(root, "backend"),
    env: { ...sharedEnv, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}` },
  });
  await waitFor(
    "core ready",
    async () => {
      try {
        return (await fetch(`http://127.0.0.1:${corePort}/readyz`)).ok;
      } catch {
        return false;
      }
    },
    60000,
  );
  markPass(`real Go Core Server (Go 1.25.5) ready on 127.0.0.1:${corePort}`);

  const workerBin = path.join(temp, "docfabric-worker");
  command(goBin, ["build", "-o", workerBin, "./cmd/worker"], {
    cwd: path.join(root, "backend"),
  });
  startProcess("worker", workerBin, [], {
    cwd: path.join(root, "backend"),
    env: { ...sharedEnv, DOCFABRIC_WORKER_POLL_INTERVAL: "100ms" },
  });
  markPass(
    "real Go Worker (AI async jobs) started against the disposable stack",
  );

  // 同源静态服务 + /api 代理：生产 admin-web 产物按真实部署形态运行。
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
    let file = path.join(consoleDist, decodeURIComponent(url.pathname));
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(consoleDist, "index.html");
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
  adminServer.listen(consolePort, "127.0.0.1");
  await once(adminServer, "listening");
  servers.push(adminServer);
  await waitFor(
    "production admin console ready",
    async () => (await fetch(consoleBase)).ok,
    30000,
  );
  markPass(`production admin-web build served same-origin on ${consoleBase}`);

  const login = async (email) => {
    const response = await fetch(`${coreBase}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(response.status, 200, `${email} password login`);
    return response.headers.get("set-cookie")?.split(";")[0] ?? "";
  };
  adminCookie = await login(adminEmail);
  assert(adminCookie.startsWith("docfabric_session="));
  viewerCookie = await login(viewerEmail);
  markPass("real password sessions for administrator and viewer");

  /* ------------------------------------------------------------ seed content */
  const assetSwap = await createAsset(
    "旧流程图.png",
    "旧流程图素材默认 AltText",
    makeSolidPng(32, 32, [0x1a, 0x5e, 0x48]),
  );
  const assetAlt = await createAsset(
    "图注示例.png",
    "图注示例素材默认 AltText",
    makeSolidPng(24, 24, [0x25, 0x63, 0xeb]),
  );
  const assetNew = await createAsset(
    "新流程图.png",
    "新流程图素材默认 AltText",
    makeSolidPng(40, 40, [0x92, 0x40, 0x0e]),
  );
  markPass("three real Assets uploaded through Core into RustFS");

  const reviewDocId = await createDocument(
    "发布基线指南（差异验收）",
    revisionLeftBody(assetSwap, assetAlt),
  );
  const revision1 = await freezeDocumentRevision(reviewDocId);
  await submitDocument(reviewDocId, revision1, null);
  await approveDocumentViaApi(reviewDocId, revision1, null);
  const draftAfterApprove = await documentDraft(reviewDocId);
  assert.equal(draftAfterApprove.approvedRevision, revision1);
  await saveDocumentDraft(
    reviewDocId,
    draftAfterApprove,
    revisionRightBody(assetNew, assetAlt),
  );
  const revision2 = await freezeDocumentRevision(reviewDocId);
  await submitDocument(reviewDocId, revision2, revision1);
  markPass(
    `rich review Document seeded: approved revision #${revision1} vs pending review revision #${revision2}`,
  );

  const returnDocId = await createDocument(
    "退回路径验收文档",
    kdoc(
      heading("rh1", 1, "退回路径"),
      paragraph("rp1", "退回路径的初始正文。"),
    ),
  );
  const returnRev1 = await freezeDocumentRevision(returnDocId);
  await submitDocument(returnDocId, returnRev1, null);
  await approveDocumentViaApi(returnDocId, returnRev1, null);
  const returnDraft = await documentDraft(returnDocId);
  await saveDocumentDraft(
    returnDocId,
    returnDraft,
    kdoc(
      heading("rh1", 1, "退回路径"),
      paragraph("rp1", "退回路径的修订正文，需要被退回修改。"),
      paragraph("rp2", "新增一段用于差异。"),
    ),
  );
  const returnRev2 = await freezeDocumentRevision(returnDocId);
  await submitDocument(returnDocId, returnRev2, returnRev1);
  markPass(
    `return-path Document seeded: approved #${returnRev1} vs pending #${returnRev2}`,
  );

  const draftCompareDocId = await createDocument(
    "并发草稿冲突验收文档",
    kdoc(
      heading("dh1", 1, "并发草稿冲突"),
      paragraph("dp1", "服务器上已持久化的草稿正文。"),
    ),
  );
  await ok(adminCookie, "POST", `/documents/${draftCompareDocId}/variants`, {
    locale: "en-US",
    copyFromLocale: "zh-CN",
    copyBasis: "working_copy",
  });
  markPass(
    "DraftComparison Document seeded with a second locale variant (en-US)",
  );

  const aiDocId = await createDocument(
    "AI 整篇改写验收文档",
    kdoc(
      heading("ah1", 1, "发布基线指南"),
      paragraph("ap1", "本文说明发布基线的准备步骤与注意事项。"),
      heading("ah2", 2, "任务与列表"),
      {
        type: "taskList",
        id: "atasks",
        content: [
          {
            type: "taskItem",
            id: "at1",
            attrs: { checked: false },
            content: [paragraph("at1p", "完成单测")],
          },
        ],
      },
    ),
  );

  const faqId = await createFaq(
    "差异对比在 FAQ 中如何使用？",
    kdoc(paragraph("fp1", "FAQ 答案的初始正文。"), {
      type: "bulletList",
      id: "flist",
      content: [
        {
          type: "listItem",
          id: "fli1",
          content: [paragraph("fli1p", "第一条要点")],
        },
      ],
    }),
  );
  const faqRev1 = await submitAndApproveFaq(faqId);
  await saveFaqDraft(
    faqId,
    kdoc(
      paragraph("fp1", "FAQ 答案的修订正文，需要展示差异。"),
      {
        type: "bulletList",
        id: "flist",
        content: [
          {
            type: "listItem",
            id: "fli1",
            content: [paragraph("fli1p", "第一条要点（已更新）")],
          },
          {
            type: "listItem",
            id: "fli2",
            content: [paragraph("fli2p", "第二条新增要点")],
          },
        ],
      },
      codeBlock("fcode", "bash", "docfabric diff --help"),
    ),
  );
  markPass(
    `FAQ seeded with approved revision #${faqRev1} and pending draft edits`,
  );

  const nestedSnippetId = await createSnippet(
    "嵌套引用的目标片段",
    kdoc(paragraph("nsnp1", "嵌套片段被引用时展开的正文。")),
  );
  await submitAndApproveSnippet(nestedSnippetId);
  const historySnippetId = await createSnippet(
    "带图片与嵌套引用的片段",
    kdoc(
      heading("sh1", 2, "片段标题"),
      paragraph("sp1", "片段初始正文。"),
      {
        type: "image",
        id: "simg",
        attrs: { assetId: assetSwap, altText: "片段图片", width: 200 },
      },
      {
        type: "snippetRef",
        id: "sref",
        attrs: { snippetId: nestedSnippetId, revision: 1 },
      },
    ),
  );
  await submitAndApproveSnippet(historySnippetId);
  await saveSnippetDraft(
    historySnippetId,
    kdoc(
      heading("sh1", 2, "片段标题"),
      paragraph("sp1", "片段修订后的正文。"),
      {
        type: "image",
        id: "simg",
        attrs: { assetId: assetSwap, altText: "片段图片", width: 200 },
      },
      {
        type: "snippetRef",
        id: "sref",
        attrs: { snippetId: nestedSnippetId, revision: 1 },
      },
    ),
  );
  await ok(
    adminCookie,
    "POST",
    `/snippets/${historySnippetId}/revisions?locale=zh-CN`,
    {
      expectedWorkingCopyVersion: (await snippetDraft(historySnippetId))
        .workingCopyVersion,
      expectedApprovedRevision: 1,
    },
  );
  markPass(
    "Snippet seeded with approved #1 / pending #2, an image and a nested snippetRef",
  );

  // AI 配置：组织 Chat 指向 Mock，项目开启写作（Embedding 保持未配置）。
  const orgAi = await ok(
    adminCookie,
    "GET",
    `/organizations/${orgId}/ai/settings`,
  );
  await ok(
    adminCookie,
    "PUT",
    `/organizations/${orgId}/ai/settings`,
    {
      enabled: true,
      chat: {
        providerType: "openai_compatible",
        baseUrl: mockAiBase,
        model: "mock-chat",
        apiKey: "mock-secret-key",
        temperature: 0.2,
        maxOutputTokens: 2048,
      },
      embedding: null,
      vision: null,
    },
    { "If-Match": orgAi.etag },
  );
  const projAi = await ok(
    adminCookie,
    "GET",
    `/projects/${projectId}/ai/settings`,
  );
  await ok(
    adminCookie,
    "PUT",
    `/projects/${projectId}/ai/settings`,
    { authoringEnabled: true, knowledgeAssistantEnabled: false },
    { "If-Match": projAi.etag },
  );
  markPass(
    "Organization chat + project authoring AI settings enabled through Core",
  );

  /* -------------------------------------------------------------- browser */
  browser = await chromium.launch({ headless: true });

  async function loginThroughUi(context, email) {
    const { page, errors } = await newPage(context, "login");
    await page.goto(`${consoleBase}/#/login`, {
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
    errors.length = 0;
    return page;
  }

  const adminContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const adminPage = await loginThroughUi(adminContext, adminEmail);

  /**
   * 真实路由跳转必须整页重载：仅改 hash 时编辑器的未保存修改守卫会拦截
   * hashchange 并保留原文档（产品正确行为），因此每次都先离开页面。
   */
  const navigate = async (page, url) => {
    await page.goto("about:blank");
    await page.goto(url, { waitUntil: "domcontentloaded" });
  };

  const reviewUrl = (documentId) =>
    `${consoleBase}/#/projects/${projectId}/spaces/${spaceId}/docs/${documentId}?locale=zh-CN&mode=review`;

  const openReview = async (documentId, page = adminPage) => {
    await navigate(page, reviewUrl(documentId));
    await page.locator("[data-kdoc-diff]").first().waitFor({ timeout: 40000 });
    await page.waitForTimeout(400);
  };

  const switchView = async (page, mode) => {
    await page.locator(`[data-diff-view-tab="${mode}"]`).click();
    await page.waitForTimeout(250);
  };

  /* ================================================================ Scene 1 */
  await scene(
    { id: 1, title: "RevisionReview 富组件与表格 Diff" },
    async (entry) => {
      await openReview(reviewDocId);
      assert.equal(
        await adminPage
          .locator("[data-kdoc-diff]")
          .getAttribute("data-view-mode"),
        "unified",
        "RevisionReview defaults to the unified diff view",
      );
      const stats = await adminPage.evaluate(() =>
        [...document.querySelectorAll("[data-diff-stat]")].map(
          (el) => el.textContent?.trim() ?? "",
        ),
      );
      assert.ok(
        stats.some((s) => /新增/.test(s)) || stats.some((s) => /修改/.test(s)),
        `diff stats render change counters (${stats.join(" | ")})`,
      );
      entry.stats = stats;

      // 表格：行/列/单元格差异 + 长表折叠
      const tableAnchor = adminPage.locator(
        '[data-diff-anchor="blk-tbl-main"]',
      );
      await tableAnchor.first().waitFor({ timeout: 15000 });
      const tableProbe = await adminPage.evaluate(() => {
        const root = document.querySelector(
          '[data-diff-anchor="blk-tbl-main"]',
        );
        return {
          rows: root.querySelectorAll("tr.kdoc-diff-row").length,
          removedRows: root.querySelectorAll(".kdoc-diff-row-removed").length,
          addedRows: root.querySelectorAll(".kdoc-diff-row-added").length,
          removedCols: root.querySelectorAll(".kdoc-diff-col-removed").length,
          addedCols: root.querySelectorAll(".kdoc-diff-col-added").length,
          modifiedCells: root.querySelectorAll(".kdoc-diff-cell-modified")
            .length,
          fold: Boolean(root.querySelector("[data-diff-expand-table-rows]")),
          gutters: [...root.querySelectorAll(".kdoc-diff-table-gutter")].map(
            (el) => el.textContent?.trim(),
          ),
        };
      });
      assert.equal(
        tableProbe.fold,
        false,
        "the regular 4-row table has no fold row (only long tables collapse)",
      );
      assert.ok(tableProbe.removedRows >= 1, "table shows a removed row");
      assert.ok(tableProbe.addedRows >= 1, "table shows an added row");
      assert.ok(tableProbe.removedCols >= 1, "table shows a removed column");
      assert.ok(tableProbe.addedCols >= 1, "table shows an added column");
      assert.ok(
        tableProbe.modifiedCells >= 1,
        "table highlights modified cells with inline word-level diff",
      );
      assert.ok(
        tableProbe.gutters.some((g) => g === "+") &&
          tableProbe.gutters.some((g) => g === "-"),
        `table row gutters carry + / - text markers (${tableProbe.gutters.join(",")})`,
      );
      // 长表折叠：tbl-long 的连续未变行独立成折叠组
      const longAnchor = adminPage.locator('[data-diff-anchor="blk-tbl-long"]');
      await longAnchor.first().waitFor({ timeout: 15000 });
      const longProbe = await adminPage.evaluate(() => {
        const root = document.querySelector(
          '[data-diff-anchor="blk-tbl-long"]',
        );
        return {
          rows: root.querySelectorAll("tr.kdoc-diff-row").length,
          fold: Boolean(root.querySelector("[data-diff-expand-table-rows]")),
          foldText: root
            .querySelector("[data-diff-expand-table-rows]")
            ?.textContent?.trim(),
          modifiedCells: root.querySelectorAll(".kdoc-diff-cell-modified")
            .length,
        };
      });
      assert.equal(
        longProbe.fold,
        true,
        "long unchanged table run collapses into a fold row",
      );
      assert.match(
        String(longProbe.foldText),
        /\d+ 行/,
        `long table fold label names the hidden row count (${longProbe.foldText})`,
      );
      await longAnchor.locator("[data-diff-expand-table-rows]").first().click();
      await adminPage.waitForTimeout(200);
      const rowsAfter = await longAnchor.locator("tr.kdoc-diff-row").count();
      assert.ok(
        rowsAfter > longProbe.rows,
        `table fold expands more unchanged rows (${longProbe.rows} -> ${rowsAfter})`,
      );
      entry.table = { ...tableProbe, long: { ...longProbe, rowsAfter } };

      // 合并单元格结构重构：旧表 / 新表双表兜底
      const rebuilt = await adminPage.evaluate(() => {
        const root = document.querySelector(
          '[data-diff-anchor="blk-tbl-merge"]',
        );
        return {
          banner: Boolean(
            root.querySelector(".kdoc-diff-table-rebuilt-banner"),
          ),
          tables: root.querySelectorAll(".kdoc-diff-table-rebuilt table")
            .length,
          paneTitles: [
            ...root.querySelectorAll(".kdoc-diff-table-pane-title"),
          ].map((el) => el.textContent?.trim() ?? ""),
          spans: [...root.querySelectorAll("[colspan]")].map((el) =>
            el.getAttribute("colspan"),
          ),
        };
      });
      assert.equal(
        rebuilt.banner,
        true,
        "merged-structure change shows the rebuilt banner",
      );
      assert.ok(
        rebuilt.tables >= 2,
        "rebuilt table renders both the old and the new HTML table",
      );
      assert.ok(
        rebuilt.paneTitles.some((t) => t.includes("旧版表格")) &&
          rebuilt.paneTitles.some((t) => t.includes("新版表格")),
        `rebuilt table names both panes (${rebuilt.paneTitles.join(" | ")})`,
      );
      entry.rebuiltTable = rebuilt;

      // codeBlock Git Diff：双列行号 + 词级高亮 + 未变行折叠
      const codeProbe = await adminPage.evaluate(() => {
        const root = document.querySelector('[data-diff-anchor="blk-code"]');
        const rows = [...root.querySelectorAll("tr.kdoc-diff-code-line")];
        return {
          removed: rows.filter((r) =>
            r.classList.contains("kdoc-diff-code-line-removed"),
          ).length,
          added: rows.filter((r) =>
            r.classList.contains("kdoc-diff-code-line-added"),
          ).length,
          dualLineNumbers:
            rows[0]?.querySelectorAll(".kdoc-diff-code-ln").length ?? 0,
          inlineWord: root.querySelectorAll(
            ".kdoc-diff-code-src del, .kdoc-diff-code-src ins",
          ).length,
          fold: Boolean(root.querySelector("[data-diff-expand-code-lines]")),
          foldText: root
            .querySelector("[data-diff-expand-code-lines]")
            ?.textContent?.trim(),
          rowsVisible: rows.length,
        };
      });
      assert.ok(
        codeProbe.removed >= 1 && codeProbe.added >= 1,
        "code block shows - / + lines",
      );
      assert.equal(
        codeProbe.dualLineNumbers,
        2,
        "code block renders dual old/new line-number columns",
      );
      assert.ok(
        codeProbe.inlineWord >= 1,
        "adjacent removed/added code lines carry word-level highlights",
      );
      assert.equal(codeProbe.fold, true, "long unchanged code run collapses");
      assert.match(
        String(codeProbe.foldText),
        /展开 \d+ 行未变更代码/,
        `code fold label names the hidden line count (${codeProbe.foldText})`,
      );
      await adminPage
        .locator('[data-diff-anchor="blk-code"] [data-diff-expand-code-lines]')
        .first()
        .click();
      await adminPage.waitForTimeout(200);
      const codeRowsAfter = await adminPage
        .locator('[data-diff-anchor="blk-code"] tr.kdoc-diff-code-line')
        .count();
      assert.ok(
        codeRowsAfter > codeProbe.rowsVisible,
        "code fold expands hidden lines",
      );
      entry.code = { ...codeProbe, rowsAfter: codeRowsAfter };

      // 列表 / 待办 ☐→☑ / 有序列表起始编号
      const taskBadge = await adminPage.evaluate(() => {
        const root = document.querySelector('[data-diff-anchor="blk-tasks"]');
        return {
          badges: [...root.querySelectorAll(".kdoc-diff-badge")].map(
            (el) => el.textContent?.trim() ?? "",
          ),
          checked: [...root.querySelectorAll(".kdoc-task-checkbox")].map((el) =>
            el.hasAttribute("checked"),
          ),
        };
      });
      assert.ok(
        taskBadge.badges.some((b) => /☐ 未完成 → ☑ 已完成/.test(b)),
        `task item diff states the checkbox transition (${taskBadge.badges.join(" | ")})`,
      );
      assert.ok(
        taskBadge.checked.includes(true),
        "task item renders the checked state",
      );
      const orderedBadges = await adminPage.evaluate(() =>
        [
          ...document.querySelectorAll(
            '[data-diff-anchor="blk-ol"] .kdoc-diff-badge',
          ),
        ].map((el) => el.textContent?.trim() ?? ""),
      );
      assert.ok(
        orderedBadges.some((b) => /起始编号：1 → 4/.test(b)),
        `ordered list start change is a semantic capsule (${orderedBadges.join(" | ")})`,
      );
      entry.lists = { taskBadge, orderedBadges };

      // details 变更自动展开 + tabs 变更页签与展开全部
      const detailsOpen = await adminPage.evaluate(() => {
        const details = document.querySelector(
          '[data-diff-anchor="blk-details"] details',
        );
        return {
          open: details?.hasAttribute("open") ?? false,
          summary: details?.querySelector("summary")?.textContent?.trim() ?? "",
          badges: [
            ...document.querySelectorAll(
              '[data-diff-anchor="blk-details"] .kdoc-diff-badge',
            ),
          ].map((el) => el.textContent?.trim() ?? ""),
        };
      });
      assert.equal(
        detailsOpen.open,
        true,
        "changed details block is force-opened in the diff view",
      );
      assert.ok(
        detailsOpen.badges.length > 0,
        "details summary change renders a capsule",
      );
      const tabsProbe = await adminPage.evaluate(() => {
        const root = document.querySelector('[data-diff-anchor="blk-tabs"]');
        return {
          markers: [...root.querySelectorAll(".kdoc-diff-tab-marker")].map(
            (el) => el.textContent?.trim() ?? "",
          ),
          expandAll: Boolean(root.querySelector("[data-diff-tabs-expand-all]")),
        };
      });
      assert.ok(
        tabsProbe.markers.includes("•") && tabsProbe.markers.includes("+"),
        `tabs show • modified / + added markers (${tabsProbe.markers.join(",")})`,
      );
      assert.equal(tabsProbe.expandAll, true, "tabs offer 展开全部变更页签");
      await adminPage
        .locator('[data-diff-anchor="blk-tabs"] [data-diff-tabs-expand-all]')
        .click();
      await adminPage.waitForTimeout(250);
      const tabPanels = await adminPage.evaluate(() => {
        const root = document.querySelector('[data-diff-anchor="blk-tabs"]');
        const panels = [...root.querySelectorAll(".kdoc-diff-tab-panel")];
        return {
          visible: panels.filter((p) => !p.hasAttribute("hidden")).length,
          pressed: root
            .querySelector("[data-diff-tabs-expand-all]")
            ?.getAttribute("aria-pressed"),
        };
      });
      assert.ok(
        tabPanels.visible >= 2,
        `expanded tabs render every changed tab panel (${tabPanels.visible})`,
      );
      assert.equal(tabPanels.pressed, "true");
      entry.containers = { detailsOpen, tabsProbe, tabPanels };

      // 图片：换图双图对照 vs 仅属性变更单图胶囊
      const imageProbe = await adminPage.evaluate(() => {
        const swap = document.querySelector(
          '[data-diff-anchor="blk-img-swap"]',
        );
        const alt = document.querySelector('[data-diff-anchor="blk-img-alt"]');
        return {
          swapPair: swap.querySelectorAll(".kdoc-diff-image-pair img").length,
          swapRoles: [...swap.querySelectorAll(".kdoc-diff-image-role")].map(
            (el) => el.textContent?.trim() ?? "",
          ),
          altImages: alt.querySelectorAll("img").length,
          altBadges: [...alt.querySelectorAll(".kdoc-diff-badge")].map(
            (el) => el.textContent?.trim() ?? "",
          ),
        };
      });
      assert.equal(
        imageProbe.swapPair,
        2,
        "assetId change renders 原图 vs 新图",
      );
      assert.ok(
        imageProbe.swapRoles.some((r) => r.includes("原图")) &&
          imageProbe.swapRoles.some((r) => r.includes("新图")),
        `image swap labels both roles (${imageProbe.swapRoles.join(" | ")})`,
      );
      assert.equal(imageProbe.altImages, 1, "same asset keeps a single image");
      assert.ok(
        imageProbe.altBadges.some((b) => /替代文本：旧图注 → 新图注/.test(b)) &&
          imageProbe.altBadges.some((b) => /尺寸：/.test(b)),
        `image attribute changes render capsules (${imageProbe.altBadges.join(" | ")})`,
      );
      entry.images = imageProbe;

      // 纯格式 / 链接变更语义胶囊，零原始 JSON
      const formatProbe = await adminPage.evaluate(() => ({
        format: [
          ...document.querySelectorAll(
            '[data-diff-anchor="blk-p-format"] .kdoc-diff-badge',
          ),
        ].map((el) => el.textContent?.trim() ?? ""),
        link: [
          ...document.querySelectorAll(
            '[data-diff-anchor="blk-p-link"] .kdoc-diff-badge',
          ),
        ].map((el) => el.textContent?.trim() ?? ""),
        boldRendered: Boolean(
          document.querySelector(
            '[data-diff-anchor="blk-p-format"] ins strong, [data-diff-anchor="blk-p-format"] strong, [data-diff-anchor="blk-p-format"] ins b',
          ),
        ),
      }));
      assert.ok(
        formatProbe.format.some((b) => /样式：\+加粗/.test(b)),
        `format-only change renders 样式：+加粗 (${formatProbe.format.join(" | ")})`,
      );
      assert.ok(
        formatProbe.link.some((b) =>
          /链接：https:\/\/example\.com\/old → /.test(b),
        ),
        `link change renders a human-readable capsule (${formatProbe.link.join(" | ")})`,
      );
      const diffTextLength = await assertNoRawJson(
        adminPage,
        "S1 unified diff",
      );
      entry.format = { ...formatProbe, diffTextLength };

      // 删除块原位 + H1～H3 章节锚点
      const orderProbe = await adminPage.evaluate(() => {
        const anchors = [
          ...document.querySelectorAll("[data-diff-anchor]"),
        ].map((el) => el.getAttribute("data-diff-anchor"));
        const idx = (id) => anchors.indexOf(id);
        const removed = document.querySelector(
          '[data-diff-anchor="blk-p-to-delete"]',
        );
        const removedInner = removed?.querySelector("[data-diff-status]");
        return {
          delHeading: idx("blk-h2-del"),
          removedBlock: idx("blk-p-to-delete"),
          outroHeading: idx("blk-h2-outro"),
          removedStatus: removedInner?.getAttribute("data-diff-status"),
          struck: Boolean(removed?.querySelector("del")),
          headings: anchors.filter(
            (a) => a && /h1|h2|h3/.test(a) && a.startsWith("blk-"),
          ).length,
          collapsedGroups: document.querySelectorAll(
            "[data-diff-collapse-group]",
          ).length,
        };
      });
      assert.equal(orderProbe.removedStatus, "removed");
      assert.ok(
        orderProbe.delHeading < orderProbe.removedBlock &&
          orderProbe.removedBlock < orderProbe.outroHeading,
        `removed block stays in its original chapter position (${orderProbe.delHeading} < ${orderProbe.removedBlock} < ${orderProbe.outroHeading})`,
      );
      assert.equal(
        orderProbe.struck,
        true,
        "removed block uses <del> (color-blind dual channel)",
      );
      assert.ok(
        orderProbe.headings >= 9,
        `H1～H3 ancestor headings stay anchored (${orderProbe.headings} heading anchors)`,
      );
      entry.deletedBlock = orderProbe;

      // 变更目录（大纲）跳转
      await adminPage.locator("[data-diff-outline-toggle]").click();
      await adminPage
        .locator("[data-diff-outline-panel]")
        .first()
        .waitFor({ timeout: 15000 });
      const outlineProbe = await adminPage.evaluate(() => ({
        items: document.querySelectorAll("[data-diff-toc-anchor]").length,
        texts: [
          ...document.querySelectorAll(
            "[data-diff-toc-anchor] .kdoc-diff-toc-text",
          ),
        ].map((el) => el.textContent?.trim() ?? ""),
        badges: document.querySelectorAll("[data-diff-toc-anchor] .badge")
          .length,
      }));
      assert.ok(
        outlineProbe.items >= 9,
        `outline lists H1～H3 sections (${outlineProbe.items})`,
      );
      assert.ok(
        outlineProbe.texts.includes("配置表") &&
          outlineProbe.texts.includes("待删除章节"),
        `outline names the changed chapters (${outlineProbe.texts.join(" | ")})`,
      );
      await adminPage
        .locator('[data-diff-toc-anchor="blk-h2-code"]')
        .first()
        .click();
      await adminPage.waitForTimeout(400);
      const focused = await adminPage.evaluate(
        () =>
          document.querySelector('[data-diff-anchor="blk-h2-code"]')?.className,
      );
      assert.match(
        String(focused),
        /is-diff-focused/,
        "outline click focuses the target heading anchor",
      );
      entry.outline = outlineProbe;

      // 步进器：按钮 + j / k
      const readCounter = () =>
        adminPage.locator("[data-diff-step-counter]").first().innerText();
      const counterBefore = await readCounter();
      await adminPage.locator('[data-diff-step="next"]').first().click();
      await adminPage.waitForTimeout(200);
      const counterAfterClick = await readCounter();
      assert.notEqual(
        counterAfterClick,
        counterBefore,
        "next button steps the counter",
      );
      await adminPage
        .locator('[role="region"][aria-label="文档差异内容"]')
        .first()
        .focus();
      await adminPage.keyboard.press("j");
      await adminPage.waitForTimeout(200);
      const counterAfterJ = await readCounter();
      assert.notEqual(
        counterAfterJ,
        counterAfterClick,
        "j steps to the next change",
      );
      await adminPage.keyboard.press("k");
      await adminPage.waitForTimeout(200);
      const counterAfterK = await readCounter();
      assert.notEqual(
        counterAfterK,
        counterAfterJ,
        "k steps to the previous change",
      );
      entry.stepper = {
        counterBefore,
        counterAfterClick,
        counterAfterJ,
        counterAfterK,
      };

      await shot(adminPage, "P2-T102-s1-unified-1440-light");
      markPass(
        "S1 富组件与表格 Diff：增删行/改格/增删列/长表折叠、合并重构双表、codeBlock Git Diff、列表/待办、details 自动展开、tabs 标记与展开全部、图片换图/属性胶囊、纯格式/链接胶囊零 JSON、删除块原位 + H1～H3 锚点、大纲与步进器",
        {
          stats,
          table: entry.table,
          rebuilt: rebuilt.tables,
          code: entry.code,
          images: imageProbe,
          format: formatProbe.format,
          stepper: entry.stepper,
        },
      );
    },
  );

  /* ================================================================ Scene 2 */
  await scene(
    { id: 2, title: "三视图（融合/并排/源码/只读全文）" },
    async (entry) => {
      await openReview(reviewDocId);

      // 1440 审核页右侧常驻检查器让画布净宽 < 768px，此时并排会自动安全降级；
      // 三视图的并排/源码断言在真·专注全屏（全宽画布）中考量，窄容器降级矩阵在 S11 覆盖。
      await adminPage.keyboard.press("Control+Shift+F");
      await adminPage
        .locator('[data-testid="revision-zen-bar"]')
        .waitFor({ timeout: 15000 });
      await adminPage.waitForTimeout(400);

      // 并排：对齐行网格，两列同行无错位，缺失侧斜线占位
      await switchView(adminPage, "split");
      await adminPage
        .locator("[data-diff-split-view]")
        .waitFor({ timeout: 15000 });
      const splitProbe = await adminPage.evaluate(() => {
        const rows = [...document.querySelectorAll(".kdoc-diff-split-row")];
        const columns = getComputedStyle(
          document.querySelector(".kdoc-diff-split-row"),
        ).gridTemplateColumns;
        const sample = rows.slice(0, 12).map((row) => {
          const cells = [...row.children];
          const left = cells[0]?.getBoundingClientRect();
          const right = cells[1]?.getBoundingClientRect();
          return {
            cells: cells.length,
            sameTop:
              left && right ? Math.abs(left.top - right.top) <= 1.5 : false,
            ordered: left && right ? right.left >= left.right - 1.5 : false,
            rowOverflow: row.scrollWidth - row.clientWidth,
          };
        });
        return {
          rows: rows.length,
          columns,
          empties: document.querySelectorAll(".kdoc-diff-split-empty").length,
          headerTitles: [
            ...document.querySelectorAll(".kdoc-diff-split-col-title"),
          ].map((el) => el.textContent?.trim() ?? ""),
          sample,
          overflow:
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        };
      });
      assert.ok(
        splitProbe.rows >= 20,
        "split view renders one aligned row per block",
      );
      assert.equal(
        splitProbe.columns.split(" ").length,
        2,
        "split grid has exactly two columns",
      );
      assert.ok(
        splitProbe.sample.every(
          (row) => row.cells === 2 && row.sameTop && row.ordered,
        ),
        `every split row pairs left/right cells on the same line (${JSON.stringify(splitProbe.sample.slice(0, 3))})`,
      );
      assert.ok(
        splitProbe.sample.every((row) => row.rowOverflow <= 1),
        "split rows never overflow their own grid track",
      );
      assert.ok(
        splitProbe.empties >= 1,
        "removed/added blocks get the dashed empty slot",
      );
      assert.equal(
        splitProbe.overflow,
        0,
        "split view has no page-level horizontal overflow",
      );
      entry.split = splitProbe;

      // 源码：规范 Markdown + Git 双列行号 + @@ 折叠
      await switchView(adminPage, "source");
      await adminPage
        .locator("[data-diff-source-view]")
        .waitFor({ timeout: 15000 });
      const sourceProbe = await adminPage.evaluate(() => {
        const root = document.querySelector("[data-diff-source-view]");
        const rows = [...root.querySelectorAll("tr.kdoc-diff-code-line")];
        return {
          rows: rows.length,
          dualLineNumbers:
            rows[0]?.querySelectorAll(".kdoc-diff-code-ln").length ?? 0,
          hunk: root
            .querySelector("[data-diff-expand-source-hunk]")
            ?.textContent?.trim(),
          added: root.querySelectorAll(".kdoc-diff-code-line-added").length,
          removed: root.querySelectorAll(".kdoc-diff-code-line-removed").length,
          text: root.innerText,
        };
      });
      assert.ok(sourceProbe.rows > 0, "source diff renders Markdown lines");
      assert.equal(
        sourceProbe.dualLineNumbers,
        2,
        "source diff keeps dual line numbers",
      );
      assert.match(
        String(sourceProbe.hunk),
        /^@@ -\d+,\d+ \+\d+,\d+ @@/,
        `source diff folds unchanged hunks (${sourceProbe.hunk})`,
      );
      assert.ok(
        sourceProbe.added >= 1 && sourceProbe.removed >= 1,
        "source diff shows + / - Markdown lines",
      );
      assert.match(
        sourceProbe.text,
        /# 发布基线指南/,
        "source diff serializes the H1 heading",
      );
      assert.match(
        sourceProbe.text,
        /```bash/,
        "source diff serializes the fenced code block",
      );
      assert.match(
        sourceProbe.text,
        /\| 字段 \| 类型 \|/,
        "source diff serializes the GFM table",
      );
      await adminPage.locator("[data-diff-expand-source-hunk]").first().click();
      await adminPage.waitForTimeout(250);
      const sourceRowsAfter = await adminPage
        .locator("[data-diff-source-view] tr.kdoc-diff-code-line")
        .count();
      assert.ok(
        sourceRowsAfter > sourceProbe.rows,
        `source hunk expands hidden Markdown lines (${sourceProbe.rows} -> ${sourceRowsAfter})`,
      );
      entry.source = {
        ...sourceProbe,
        text: undefined,
        rowsAfter: sourceRowsAfter,
      };

      // 只读全文：额外第 4 态
      await switchView(adminPage, "full");
      await adminPage
        .locator('[data-diff-extra-view="full"]')
        .waitFor({ timeout: 15000 });
      const fullProbe = await adminPage.evaluate(() => {
        const root = document.querySelector('[data-diff-extra-view="full"]');
        return {
          text: root.innerText,
          editable: root.querySelectorAll('[contenteditable="true"]').length,
          headings: root.querySelectorAll("h1, h2, h3").length,
        };
      });
      assert.match(
        fullProbe.text,
        /结语：以上为全部基线。/,
        "read-only full text shows the target revision body",
      );
      assert.ok(
        fullProbe.headings >= 8,
        "read-only full text keeps heading structure",
      );
      assert.equal(
        fullProbe.editable,
        0,
        "read-only full text has no editable canvas",
      );
      entry.full = {
        headings: fullProbe.headings,
        editable: fullProbe.editable,
      };

      // 回到融合视图（后续场景默认态）
      await switchView(adminPage, "unified");
      await assertNoRawJson(adminPage, "S2 unified");
      await shot(adminPage, "P2-T102-s2-split-1440-light");

      await settleAnimations(adminPage);
      const axeSource = await (async () => {
        await switchView(adminPage, "source");
        await settleAnimations(adminPage);
        return axeZero(adminPage, "S2 source view");
      })();
      await switchView(adminPage, "unified");
      await adminPage.keyboard.press("Escape");
      await adminPage
        .locator('[data-testid="revision-zen-bar"]')
        .waitFor({ state: "detached", timeout: 15000 });
      entry.axe = { source: axeSource };
      markPass(
        "S2 三视图：并排对齐行网格无错位/缺失占位、源码规范 Markdown Git Diff（双列行号 + @@ 折叠可展开）、只读全文无编辑画布",
        {
          splitRows: splitProbe.rows,
          sourceRows: sourceProbe.rows,
          headings: fullProbe.headings,
        },
      );
    },
  );

  /* ================================================================ Scene 3 */
  await scene(
    { id: 3, title: "RevisionReview 真·专注全屏 + 审校处置抽屉批准" },
    async (entry) => {
      await openReview(reviewDocId);
      assert.equal(
        await adminPage.locator("[data-testid='revision-zen-bar']").count(),
        0,
        "zen bar is absent before entering fullscreen",
      );
      // 按钮进入全屏
      await adminPage.locator("[data-diff-fullscreen-toggle]").first().click();
      await adminPage
        .locator('[data-testid="revision-zen-bar"]')
        .waitFor({ timeout: 15000 });
      await adminPage.waitForTimeout(300);
      const zenProbe = await adminPage.evaluate(() => ({
        topBar: document.querySelectorAll("header.console-palette").length,
        sidebar: document.querySelectorAll(
          '[data-testid="sidebar-collapse-toggle"]',
        ).length,
        inspector: document.querySelectorAll(
          'aside[aria-label="审校处置与属性检查器"]',
        ).length,
        drawerToggle: document.querySelectorAll(
          '[data-testid="revision-review-drawer-toggle"]',
        ).length,
        diffFullscreen: document
          .querySelector("[data-kdoc-diff]")
          ?.getAttribute("data-fullscreen"),
        width:
          document.querySelector("[data-kdoc-diff]")?.getBoundingClientRect()
            .width ?? 0,
        viewport: window.innerWidth,
      }));
      assert.equal(zenProbe.topBar, 0, "zen hides the global top bar");
      assert.equal(zenProbe.sidebar, 0, "zen hides the project sidebar");
      assert.equal(
        zenProbe.inspector,
        0,
        "zen hides the 384px right inspector",
      );
      assert.equal(
        zenProbe.drawerToggle,
        1,
        "zen exposes the 审校处置 drawer trigger",
      );
      assert.equal(zenProbe.diffFullscreen, "true");
      assert.ok(
        zenProbe.width > zenProbe.viewport * 0.75,
        `zen diff canvas uses the full width (${Math.round(zenProbe.width)} / ${zenProbe.viewport})`,
      );
      entry.zenProbe = zenProbe;

      // 抽屉批注保留 + 真实批准
      await adminPage
        .locator('[data-testid="revision-review-drawer-toggle"]')
        .click();
      await adminPage
        .locator('[data-testid="revision-review-drawer"]')
        .waitFor({ timeout: 15000 });
      const comment = "验收：全屏审校批注，批准只影响后续快照候选。";
      await adminPage.locator("#review-reason-input").fill(comment);
      await adminPage
        .locator('[data-testid="revision-review-drawer-close"]')
        .click();
      await adminPage
        .locator('[data-testid="revision-review-drawer"]')
        .waitFor({ state: "detached" });
      await adminPage
        .locator('[data-testid="revision-review-drawer-toggle"]')
        .click();
      await adminPage
        .locator('[data-testid="revision-review-drawer"]')
        .waitFor({ timeout: 15000 });
      assert.equal(
        await adminPage.locator("#review-reason-input").inputValue(),
        comment,
        "closing and reopening the drawer keeps the review comment draft",
      );
      await adminPage
        .getByRole("button", { name: "批准此修订", exact: true })
        .click();
      await adminPage
        .locator('[role="status"]')
        .filter({ hasText: /已批准不可变修订 #2/ })
        .first()
        .waitFor({ timeout: 20000 });
      const editorialAfter = await ok(
        adminCookie,
        "GET",
        `/documents/${reviewDocId}/editorial?locale=zh-CN`,
      );
      assert.equal(
        editorialAfter.body.approvedRevision,
        2,
        "approval moved the approved pointer to #2",
      );
      assert.equal(
        editorialAfter.body.reviewRevision,
        null,
        "approval consumes the pending review target",
      );
      assert.equal(
        query("SELECT count(*) FROM publications"),
        "0",
        "approval never publishes (zero Publication rows)",
      );
      entry.approval = {
        approvedRevision: editorialAfter.body.approvedRevision,
        publications: 0,
      };

      // Esc 退出全屏（抽屉关闭后）
      await adminPage
        .locator('[data-testid="revision-review-drawer-close"]')
        .click();
      await adminPage
        .locator('[data-testid="revision-review-drawer"]')
        .waitFor({ state: "detached" });
      await adminPage.keyboard.press("Escape");
      await adminPage
        .locator('[data-testid="revision-zen-bar"]')
        .waitFor({ state: "detached", timeout: 15000 });
      assert.ok(
        (await adminPage
          .locator("[data-testid='sidebar-collapse-toggle']")
          .count()) >= 1,
        "Esc restores the shell chrome after zen",
      );

      // Cmd/Ctrl + Shift + F 往返
      await adminPage.keyboard.press("Control+Shift+F");
      await adminPage
        .locator('[data-testid="revision-zen-bar"]')
        .waitFor({ timeout: 15000 });
      await adminPage.keyboard.press("Escape");
      await adminPage
        .locator('[data-testid="revision-zen-bar"]')
        .waitFor({ state: "detached", timeout: 15000 });
      entry.shortcutRoundTrip = true;

      await settleAnimations(adminPage);
      entry.axe = await axeZero(adminPage, "S3 review page after approval");
      await shot(adminPage, "P2-T102-s3-zen-approved-1440-light");
      markPass(
        "S3 真·专注全屏：按钮/快捷键进入、壳层隐藏、全宽画布、审校处置 Sheet 批注保留 + 真实批准（批准不发布）、Esc 分层退出与往返",
        entry.zenProbe,
      );
    },
  );

  /* ================================================================ Scene 4 */
  await scene({ id: 4, title: "退回路径与批准基准守恒" }, async (entry) => {
    await openReview(returnDocId);
    await adminPage.keyboard.press("Control+Shift+F");
    await adminPage
      .locator('[data-testid="revision-zen-bar"]')
      .waitFor({ timeout: 15000 });
    await adminPage
      .locator('[data-testid="revision-review-drawer-toggle"]')
      .click();
    await adminPage
      .locator('[data-testid="revision-review-drawer"]')
      .waitFor({ timeout: 15000 });
    await adminPage
      .locator("#review-reason-input")
      .fill("验收：退回理由——请补充回滚章节。");
    await adminPage
      .getByRole("button", { name: "退回修改", exact: true })
      .click();
    await adminPage
      .locator('[role="status"]')
      .filter({ hasText: /已退回修订 #2/ })
      .first()
      .waitFor({ timeout: 20000 });
    const editorial = await ok(
      adminCookie,
      "GET",
      `/documents/${returnDocId}/editorial?locale=zh-CN`,
    );
    assert.equal(
      editorial.body.editorialState,
      "draft",
      "return drops the revision back to draft",
    );
    assert.equal(
      editorial.body.reviewRevision,
      null,
      "return clears the review target",
    );
    assert.equal(
      editorial.body.approvedRevision,
      1,
      "return keeps the last approved basis",
    );
    const decisions = query(
      `SELECT action FROM document_editorial_decisions WHERE document_id='${returnDocId}' ORDER BY sequence_no`,
    );
    assert.match(
      String(decisions),
      /return/,
      "a real editorial return decision was recorded",
    );
    assert.equal(
      query("SELECT count(*) FROM publications"),
      "0",
      "return never publishes",
    );
    entry.editorial = editorial.body;
    await shot(adminPage, "P2-T102-s4-return-1440-light");
    markPass(
      "S4 抽屉退回真实落库：editorialState=draft、审核目标清空、已批准基准 #1 保持、零发布",
      {
        state: editorial.body.editorialState,
        approved: editorial.body.approvedRevision,
      },
    );
  });

  /* ================================================================ Scene 5 */
  await scene(
    { id: 5, title: "并发草稿冲突 DraftComparison" },
    async (entry) => {
      await navigate(
        adminPage,
        `${consoleBase}/#/projects/${projectId}/spaces/${spaceId}/docs/${draftCompareDocId}?locale=zh-CN`,
      );
      const body = adminPage.getByRole("textbox", { name: "文档正文" });
      await body.waitFor({ timeout: 40000 });
      await adminPage.waitForTimeout(500);
      const before = await ok(
        adminCookie,
        "GET",
        `/documents/${draftCompareDocId}/draft?locale=zh-CN`,
      );
      const revisionsBefore = (
        await ok(
          adminCookie,
          "GET",
          `/documents/${draftCompareDocId}/revisions?locale=zh-CN`,
        )
      ).body.items.length;
      // 外部会话先提交：本地 ETag 随即过期，下一次自动保存必然 412。
      await ok(
        adminCookie,
        "PUT",
        `/documents/${draftCompareDocId}/draft?locale=zh-CN`,
        {
          expectedApprovedRevision: before.body.approvedRevision ?? null,
          title: before.body.title,
          audience: before.body.audience,
          body: kdoc(
            heading("dh1", 1, "并发草稿冲突"),
            paragraph("dp1", "服务器上已持久化的草稿正文。"),
            paragraph("dp2", "另一会话刚刚写入的服务器段落。"),
          ),
        },
        { "If-Match": before.etag },
      );
      // 本地输入
      const lastParagraph = adminPage.locator(".tiptap > .kdoc-p").last();
      await lastParagraph.click();
      await adminPage.keyboard.press("End");
      await adminPage.keyboard.type("（本地未保存修改）");
      await adminPage
        .getByRole("button", { name: "比较服务器草稿", exact: true })
        .first()
        .waitFor({ timeout: 30000 });
      await adminPage
        .getByRole("button", { name: "比较服务器草稿", exact: true })
        .first()
        .click();
      const dialog = adminPage.getByRole("dialog", {
        name: "当前草稿已更新，本地输入已保留",
      });
      await dialog.waitFor({ timeout: 20000 });
      await dialog.locator("[data-kdoc-diff]").waitFor({ timeout: 20000 });
      assert.equal(
        await dialog.locator("[data-kdoc-diff]").getAttribute("data-view-mode"),
        "split",
        "DraftComparison defaults to the side-by-side view",
      );
      const splitRows = await dialog.locator(".kdoc-diff-split-row").count();
      assert.ok(
        splitRows >= 2,
        `DraftComparison renders aligned split rows (${splitRows})`,
      );
      const basisText = await dialog.innerText();
      assert.match(
        basisText,
        /同一文档 · 语言 zh-CN/,
        "same-document/same-locale basis is stated",
      );
      assert.match(
        basisText,
        /保存不会生成 Revision/,
        "no-Revision invariant is stated",
      );
      // 复制本地完整草稿（clipboard 不可用时降级为只读文本域）
      await dialog
        .getByRole("button", { name: "复制本地内容", exact: true })
        .click();
      await adminPage.waitForTimeout(300);
      const copyProbe = await dialog.evaluate((root) => ({
        statuses: [...root.querySelectorAll('[role="status"]')].map(
          (el) => el.textContent?.trim() ?? "",
        ),
        fallback: Boolean(
          root.querySelector('textarea[aria-label="手动复制完整本地草稿"]'),
        ),
      }));
      assert.ok(
        copyProbe.statuses.some((text) => /已复制|手动复制/.test(text)) ||
          copyProbe.fallback,
        `copy keeps a real path (${JSON.stringify(copyProbe)})`,
      );
      assert.equal(
        copyProbe.fallback,
        true,
        "headless Chromium denies the clipboard permission, so the documented read-only fallback textarea is shown",
      );
      // 保存不生成 Revision：直接走 API 断言编辑器未冻结任何修订
      const revisionsAfter = (
        await ok(
          adminCookie,
          "GET",
          `/documents/${draftCompareDocId}/revisions?locale=zh-CN`,
        )
      ).body.items.length;
      assert.equal(
        revisionsAfter,
        revisionsBefore,
        "comparison does not create a Revision",
      );
      await settleAnimations(adminPage);
      const axe = await axeZero(
        adminPage,
        "S5 DraftComparison",
        '[role="dialog"]',
      );
      // 内置全屏分层 Esc：先退全屏、再关弹窗
      await dialog.locator("[data-diff-fullscreen-toggle]").click();
      await adminPage
        .locator('[role="dialog"][aria-label="全屏差异对比"]')
        .waitFor({ timeout: 15000 });
      await settleAnimations(adminPage);
      await adminPage.keyboard.press("Escape");
      await adminPage
        .locator('[role="dialog"][aria-label="全屏差异对比"]')
        .waitFor({ state: "detached", timeout: 15000 });
      assert.equal(
        await dialog
          .locator("[data-kdoc-diff]")
          .getAttribute("data-fullscreen"),
        "false",
        "first Esc only leaves the built-in fullscreen",
      );
      assert.equal(
        await dialog.isVisible(),
        true,
        "host dialog stays open after the first Esc",
      );
      await adminPage.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached", timeout: 15000 });
      entry.probe = {
        splitRows,
        revisionsBefore,
        revisionsAfter,
        axe,
        copyProbe,
      };
      await shot(adminPage, "P2-T102-s5-draft-comparison-1440-light");
      markPass(
        "S5 DraftComparison：真实 412 冲突 → 默认并排差异（同文档/同语言/同基准）→ 复制本地草稿 → 保存不生成 Revision → 内置全屏分层 Esc + axe 0",
        entry.probe,
      );
    },
  );

  /* ================================================================ Scene 6 */
  await scene(
    { id: 6, title: "AI 整篇改写 DocumentAiModal 差异对比" },
    async (entry) => {
      await navigate(
        adminPage,
        `${consoleBase}/#/projects/${projectId}/spaces/${spaceId}/docs/${aiDocId}?locale=zh-CN`,
      );
      await adminPage
        .getByRole("textbox", { name: "文档正文" })
        .waitFor({ timeout: 40000 });
      await adminPage.waitForTimeout(400);
      const revisionsBefore = (
        await ok(
          adminCookie,
          "GET",
          `/documents/${aiDocId}/revisions?locale=zh-CN`,
        )
      ).body.items.length;
      await adminPage.locator('[data-testid="ai-doc-actions-btn"]').click();
      await adminPage.locator('[data-testid="ai-doc-menu-rewrite"]').click();
      const dialog = adminPage.getByRole("dialog", {
        name: /AI 整篇文档/,
      });
      await dialog.waitFor({ timeout: 20000 });
      await dialog.locator('[data-testid="doc-ai-generate-btn"]').click();
      await dialog
        .locator('[data-testid="doc-ai-ready-preview"]')
        .waitFor({ timeout: 60000 });
      await dialog.getByRole("tab", { name: "修改对比" }).click();
      await dialog.locator("[data-kdoc-diff]").waitFor({ timeout: 20000 });
      assert.equal(
        await dialog.locator("[data-kdoc-diff]").getAttribute("data-view-mode"),
        "unified",
        "DocumentAiModal defaults to the unified diff view",
      );
      const badges = await dialog.evaluate((root) =>
        [...root.querySelectorAll(".kdoc-diff-badge")].map(
          (el) => el.textContent?.trim() ?? "",
        ),
      );
      assert.ok(
        badges.some((b) => b === "重写配对"),
        `two-stage similarity pairing labels AI rewrites (${badges.join(" | ")})`,
      );
      const diffText = await dialog.evaluate(
        (root) => root.querySelector("[data-kdoc-diff]").innerText,
      );
      assert.ok(!/\{"type":/.test(diffText), "AI diff never prints raw JSON");
      assert.match(diffText, /配置表/, "AI diff renders the table block");
      // 内置全屏分层 Esc（弹窗场景）
      await dialog.locator("[data-diff-fullscreen-toggle]").click();
      await adminPage
        .locator('[role="dialog"][aria-label="全屏差异对比"]')
        .waitFor({ timeout: 15000 });
      await adminPage.keyboard.press("Escape");
      await adminPage
        .locator('[role="dialog"][aria-label="全屏差异对比"]')
        .waitFor({ state: "detached", timeout: 15000 });
      assert.equal(
        await dialog.isVisible(),
        true,
        "first Esc leaves only the built-in fullscreen",
      );
      await adminPage.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached", timeout: 15000 });
      const revisionsAfter = (
        await ok(
          adminCookie,
          "GET",
          `/documents/${aiDocId}/revisions?locale=zh-CN`,
        )
      ).body.items.length;
      assert.equal(
        revisionsAfter,
        revisionsBefore,
        "closing the AI diff creates no Revision",
      );
      assert.equal(
        (await documentDraft(aiDocId)).body.content.length,
        4,
        "closing without applying leaves the draft body untouched",
      );
      entry.probe = {
        badges: badges.filter((b) => b === "重写配对"),
        revisionsBefore,
        revisionsAfter,
      };
      await shot(adminPage, "P2-T102-s6-ai-diff-1440-light");
      markPass(
        "S6 DocumentAiModal：真实 Mock Chat 生成 → 「修改对比」融合差异 + 相似度「重写配对」徽标 → 内置全屏分层 Esc → 关闭不改草稿/不生成 Revision",
        entry.probe,
      );
    },
  );

  /* ================================================================ Scene 7 */
  await scene(
    { id: 7, title: "多语言变体翻译 VariantTranslationModal" },
    async (entry) => {
      await navigate(
        adminPage,
        `${consoleBase}/#/projects/${projectId}/spaces/${spaceId}/docs/${draftCompareDocId}?locale=en-US`,
      );
      await adminPage
        .getByRole("textbox", { name: "文档正文" })
        .waitFor({ timeout: 40000 });
      await adminPage.waitForTimeout(500);
      // 「AI 文档助手」下拉里的「从其他语言 AI 译入」是唯一入口（P9-T005 契约）。
      await adminPage.locator('[data-testid="ai-doc-actions-btn"]').click();
      const startButton = adminPage.locator(
        '[data-testid="ai-translate-variant-btn"]',
      );
      await startButton.first().waitFor({ timeout: 20000 });
      await startButton.first().click();
      const dialog = adminPage.getByRole("dialog", { name: /AI/ }).first();
      await dialog.waitFor({ timeout: 20000 });
      await adminPage
        .locator('[data-testid="variant-translate-start-btn"]')
        .click();
      await adminPage
        .locator('[data-testid="translation-staged-preview"]')
        .waitFor({
          timeout: 60000,
        });
      await dialog.getByRole("tab", { name: "块级对比" }).click();
      await dialog.locator("[data-kdoc-diff]").waitFor({ timeout: 20000 });
      assert.equal(
        await dialog.locator("[data-kdoc-diff]").getAttribute("data-view-mode"),
        "split",
        "VariantTranslationModal defaults to the side-by-side view",
      );
      const splitRows = await dialog.locator(".kdoc-diff-split-row").count();
      assert.ok(
        splitRows >= 2,
        `translation diff renders aligned rows (${splitRows})`,
      );
      const text = await dialog.evaluate((root) => root.innerText);
      assert.match(
        text,
        /仅更新草稿 · 不自动提审\/发布/,
        "no auto-submit/no publish invariant is visible",
      );
      const revisionsBefore = (
        await ok(
          adminCookie,
          "GET",
          `/documents/${draftCompareDocId}/revisions?locale=en-US`,
        )
      ).body.items.length;
      assert.equal(
        revisionsBefore,
        0,
        "translation staged result is not a Revision",
      );
      const jobs = await ok(
        adminCookie,
        "GET",
        `/projects/${projectId}/ai/jobs?jobType=translate_variant&limit=10`,
      );
      const succeeded = jobs.body.items.filter(
        (job) => job.status === "succeeded",
      );
      assert.ok(
        succeeded.length >= 1,
        "the real Worker completed the translation job",
      );
      await settleAnimations(adminPage);
      const axe = await axeZero(
        adminPage,
        "S7 VariantTranslationModal",
        '[role="dialog"]',
      );
      await adminPage.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached", timeout: 15000 });
      entry.probe = { splitRows, axe, succeededJobs: succeeded.length };
      await shot(adminPage, "P2-T102-s7-translation-1440-light");
      markPass(
        "S7 VariantTranslationModal：真实 Worker 完成 translate_variant 作业 → 暂存差异（并排）→ 不生成 Revision、不自动提审/发布 + axe 0",
        entry.probe,
      );
    },
  );

  /* ================================================================ Scene 8 */
  await scene({ id: 8, title: "FAQ 草稿对比与修订历史" }, async (entry) => {
    await navigate(
      adminPage,
      `${consoleBase}/#/projects/${projectId}/faq?faqId=${faqId}&locale=zh-CN`,
    );
    await adminPage
      .getByRole("textbox", { name: "FAQ 答案" })
      .waitFor({ timeout: 40000 });
    await adminPage.waitForTimeout(600);
    await adminPage
      .getByRole("button", { name: "对比差异", exact: true })
      .first()
      .click();
    const compareDialog = adminPage.getByRole("dialog", {
      name: /与已批准修订对比|当前草稿 vs 已批准修订/,
    });
    await compareDialog.waitFor({ timeout: 20000 });
    await compareDialog.locator("[data-kdoc-diff]").waitFor({ timeout: 20000 });
    assert.equal(
      await compareDialog
        .locator("[data-kdoc-diff]")
        .getAttribute("data-view-mode"),
      "unified",
      "FAQ draft comparison uses the unified view",
    );
    const compareText = await compareDialog.evaluate((root) => root.innerText);
    assert.match(
      compareText,
      /第二条新增要点/,
      "FAQ diff shows the added list item",
    );
    assert.match(
      compareText,
      /docfabric diff --help/,
      "FAQ draft diff renders the newly added code block",
    );
    assert.ok(!/\{"type":/.test(compareText), "FAQ diff never prints raw JSON");
    await settleAnimations(adminPage);
    const axeCompare = await axeZero(
      adminPage,
      "S8 FAQ compare",
      '[role="dialog"]',
    );
    await adminPage.keyboard.press("Escape");
    await compareDialog.waitFor({ state: "detached", timeout: 15000 });

    await adminPage
      .getByRole("button", { name: "修订历史", exact: true })
      .click();
    const historyDialog = adminPage.getByRole("dialog", { name: /修订历史/ });
    await historyDialog.waitFor({ timeout: 20000 });
    await historyDialog
      .getByRole("button", { name: "对比差异", exact: true })
      .first()
      .click();
    await historyDialog.locator("[data-kdoc-diff]").waitFor({ timeout: 20000 });
    const historyText = await historyDialog.evaluate((root) => root.innerText);
    assert.match(
      historyText,
      /修订 #1/,
      "FAQ history diff labels the compared revision",
    );
    assert.match(
      historyText,
      /FAQ 答案的初始正文/,
      "FAQ history diff renders the exact approved revision #1 body",
    );
    assert.ok(
      !/FAQ 答案的修订正文/.test(historyText),
      "FAQ history diff never leaks the unapproved draft into revision #1",
    );
    const editable = await historyDialog.evaluate(
      (root) => root.querySelectorAll('[contenteditable="true"]').length,
    );
    assert.equal(editable, 0, "FAQ history diff is read-only");
    await adminPage.keyboard.press("Escape");
    await historyDialog.waitFor({ state: "detached", timeout: 15000 });
    entry.probe = { axeCompare, editable };
    await shot(adminPage, "P2-T102-s8-faq-diff-1440-light");
    markPass(
      "S8 FaqEditorView：草稿 vs 已批准修订统一差异 + 修订历史差异（只读、保留 FAQ_ANSWER_RESTRICTION 无 snippetRef）+ axe 0",
      entry.probe,
    );
  });

  /* ================================================================ Scene 9 */
  await scene(
    { id: 9, title: "Snippet 草稿对比与修订历史（图片 + 嵌套引用）" },
    async (entry) => {
      await navigate(
        adminPage,
        `${consoleBase}/#/projects/${projectId}/snippets?snippetId=${historySnippetId}&locale=zh-CN`,
      );
      await adminPage
        .getByRole("textbox", { name: "片段正文" })
        .waitFor({ timeout: 40000 });
      await adminPage.waitForTimeout(600);
      // 工具栏「历史修订」直接打开修订历史与批准面板（零中间导航）。
      await adminPage
        .getByRole("button", { name: "历史修订", exact: true })
        .click();
      const dialog = adminPage.getByRole("dialog", { name: /修订历史与批准/ });
      await dialog.waitFor({ timeout: 20000 });
      await dialog
        .getByRole("button", { name: "对比差异", exact: true })
        .first()
        .click();
      await dialog.locator("[data-kdoc-diff]").waitFor({ timeout: 20000 });
      // 未变更块默认折叠：先展开全部，才能核对片段正文内的图片与引用卡片。
      const expandAll = dialog.locator("[data-diff-toggle-collapse]");
      if (await expandAll.count()) {
        if ((await expandAll.first().getAttribute("aria-pressed")) !== "true") {
          await expandAll.first().click();
          await adminPage.waitForTimeout(400);
        }
      }
      await adminPage.waitForTimeout(400);
      const probe = await dialog.evaluate((root) => ({
        versionLabels: [
          ...root.querySelectorAll(".kdoc-diff-version-label"),
        ].map((el) => el.textContent?.trim() ?? ""),
        snippetCard: root.querySelectorAll(".kdoc-snippet").length,
        snippetToggle: root.querySelectorAll("[data-diff-toggle-snippet]")
          .length,
        images: root.querySelectorAll(".kdoc-diff-image-card img").length,
        imageLoaded: [
          ...root.querySelectorAll(".kdoc-diff-image-card img"),
        ].some((img) => img.complete && img.naturalWidth > 0),
        editable: root.querySelectorAll('[contenteditable="true"]').length,
      }));
      assert.ok(
        probe.versionLabels.some((l) => /修订 #1/.test(l)) &&
          probe.versionLabels.some((l) => /修订 #2/.test(l)),
        `snippet history diff pins exact revisions (${probe.versionLabels.join(" | ")})`,
      );
      assert.ok(
        probe.snippetCard >= 1,
        "snippetRef renders as a precise revision card",
      );
      assert.ok(
        probe.images >= 1,
        "snippet body image renders through previewHost",
      );
      assert.equal(
        probe.imageLoaded,
        true,
        "the snippet image bytes really resolve from RustFS through previewHost",
      );
      assert.equal(probe.editable, 0, "snippet history diff is read-only");
      await dialog.locator("[data-diff-toggle-snippet]").first().click();
      await dialog
        .locator(".kdoc-diff-snippet-body")
        .first()
        .waitFor({ timeout: 15000 });
      const nestedText = await dialog
        .locator(".kdoc-diff-snippet-body")
        .first()
        .innerText();
      assert.match(
        nestedText,
        /嵌套片段被引用时展开的正文/,
        "nested snippetRef body expands the resolved revision content",
      );
      await settleAnimations(adminPage);
      const axe = await axeZero(
        adminPage,
        "S9 snippet history diff",
        '[role="dialog"]',
      );
      await adminPage.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached", timeout: 15000 });
      entry.probe = { ...probe, axe };
      await shot(adminPage, "P2-T102-s9-snippet-diff-1440-light");
      markPass(
        "S9 SnippetEditorView：修订历史精确 #1→#2 差异 + 图片真实解析 + 嵌套 snippetRef 正文展开（ADR-018 语义不变）+ axe 0",
        { versions: probe.versionLabels, images: probe.images, axe },
      );
    },
  );

  /* =============================================================== S10 */
  await scene({ id: 10, title: "权限与只读红线" }, async (entry) => {
    await openReview(reviewDocId);
    const readOnlyProbe = await adminPage.evaluate(() => ({
      editable: document.querySelectorAll(
        '[data-kdoc-diff] [contenteditable="true"], .editor-workspace [contenteditable="true"]',
      ).length,
      publish: [...document.querySelectorAll("button")].filter((btn) =>
        /^(发布|立即发布|发布站点)$/.test(btn.textContent?.trim() ?? ""),
      ).length,
      saveDraft: [...document.querySelectorAll("button")].filter((btn) =>
        /^保存草稿$/.test(btn.textContent?.trim() ?? ""),
      ).length,
      isolation: document.querySelectorAll('[aria-label="隔离保护提示"]')
        .length,
    }));
    assert.equal(
      readOnlyProbe.editable,
      0,
      "review page exposes no inline-editable canvas",
    );
    assert.equal(
      readOnlyProbe.publish,
      0,
      "review page exposes no publish action",
    );
    assert.equal(
      readOnlyProbe.saveDraft,
      0,
      "review page exposes no draft save action",
    );
    assert.equal(readOnlyProbe.isolation, 1, "isolation banner stays visible");

    const viewerContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    await viewerContext.addCookies([
      {
        name: viewerCookie.split("=")[0],
        value: viewerCookie.split("=").slice(1).join("="),
        domain: "127.0.0.1",
        path: "/",
        httpOnly: true,
      },
    ]);
    const viewerPage = await loginThroughUi(viewerContext, viewerEmail).catch(
      async () => {
        const { page } = await newPage(viewerContext, "viewer");
        await navigate(page, reviewUrl(reviewDocId));
        return page;
      },
    );
    await navigate(viewerPage, reviewUrl(reviewDocId));
    await viewerPage
      .locator("[data-kdoc-diff]")
      .first()
      .waitFor({ timeout: 40000 });
    await viewerPage.keyboard.press("Control+Shift+F");
    await viewerPage
      .locator('[data-testid="revision-zen-bar"]')
      .waitFor({ timeout: 15000 });
    await viewerPage
      .locator('[data-testid="revision-review-drawer-toggle"]')
      .click();
    await viewerPage
      .locator('[data-testid="revision-review-drawer"]')
      .waitFor({ timeout: 15000 });
    const viewerProbe = await viewerPage.evaluate(() => {
      const approve = [...document.querySelectorAll("button")].find((btn) =>
        /批准此修订/.test(btn.textContent ?? ""),
      );
      return {
        approveDisabled: approve ? approve.disabled : null,
        hint: document.body.innerText.includes("当前账号无审校批准权限"),
        editable: document.querySelectorAll('[contenteditable="true"]').length,
      };
    });
    assert.equal(
      viewerProbe.approveDisabled,
      true,
      "viewer cannot approve the revision",
    );
    assert.equal(
      viewerProbe.hint,
      true,
      "viewer sees the read-only permission hint",
    );
    assert.equal(
      viewerProbe.editable,
      0,
      "viewer diff has no editable surface",
    );
    await viewerContext.close();
    entry.probe = { readOnlyProbe, viewerProbe };
    markPass(
      "S10 权限与只读红线：review 页零行内编辑/零保存/零发布 + 隔离横幅；viewer 批准按钮禁用、只读提示可见",
      entry.probe,
    );
  });

  /* =============================================================== S11 */
  await scene(
    { id: 11, title: "响应式与无障碍矩阵（3 视口 × 2 主题）" },
    async (entry) => {
      const viewports = [
        { name: "1440x900", width: 1440, height: 900 },
        { name: "1280x800", width: 1280, height: 800 },
        { name: "390x844", width: 390, height: 844 },
      ];
      const themes = ["pine", "midnight"];
      for (const viewport of viewports) {
        for (const theme of themes) {
          const context = await browser.newContext({
            viewport: { width: viewport.width, height: viewport.height },
          });
          await context.addInitScript((themeId) => {
            try {
              window.localStorage.setItem("docfabric:console-theme", themeId);
            } catch {
              /* about:blank / opaque origin */
            }
          }, theme);
          await context.addCookies([
            {
              name: adminCookie.split("=")[0],
              value: adminCookie.split("=").slice(1).join("="),
              domain: "127.0.0.1",
              path: "/",
              httpOnly: true,
            },
          ]);
          const { page, errors } = await newPage(
            context,
            `matrix-${viewport.name}-${theme}`,
          );
          const row = {
            viewport: viewport.name,
            theme,
            appearance: null,
            unified: null,
            split: null,
            source: null,
            narrowFallback: false,
            axe: {},
            errors,
          };
          await navigate(page, reviewUrl(reviewDocId));
          await page
            .locator("[data-kdoc-diff]")
            .first()
            .waitFor({ timeout: 40000 });
          await page.waitForTimeout(500);
          row.appearance = await page.evaluate(() =>
            document.documentElement.getAttribute("data-console-appearance"),
          );
          assert.equal(
            row.appearance,
            theme === "midnight" ? "dark" : "light",
            `${viewport.name}/${theme}: console appearance applied`,
          );
          await settleAnimations(page);
          row.unified = await overflowMetrics(page, "[data-kdoc-diff]");
          assert.equal(
            row.unified.documentOverflowPx,
            0,
            `${viewport.name}/${theme}: unified diff has no page-level horizontal overflow (${JSON.stringify(row.unified.offenders)})`,
          );
          row.axe.unified = await axeZero(
            page,
            `${viewport.name}/${theme} unified review`,
          );

          // 审核页右侧常驻 384px 检查器，1440/1280 下画布净宽仍 < 768px：
          // Spec §4.2 要求此时并排自动安全降级（不是浏览器视口宽度阈值）。
          await page.locator('[data-diff-view-tab="split"]').click();
          await page.waitForTimeout(400);
          const splitState = await page.evaluate(() => {
            const root = document.querySelector("[data-kdoc-diff]");
            return {
              containerWidth: Math.round(
                root?.getBoundingClientRect().width ?? 0,
              ),
              mode: root?.getAttribute("data-view-mode"),
              narrowFallback: Boolean(
                document.querySelector("[data-diff-narrow-fallback]"),
              ),
              splitRows: document.querySelectorAll(".kdoc-diff-split-row")
                .length,
            };
          });
          row.splitState = splitState;
          row.narrowFallback = splitState.narrowFallback;
          if (splitState.containerWidth < 768) {
            assert.equal(
              splitState.narrowFallback,
              true,
              `${viewport.name}/${theme}: container < 768px degrades split with a notice`,
            );
            assert.equal(
              splitState.mode,
              "unified",
              `${viewport.name}/${theme}: degraded state really renders the unified mode`,
            );
          } else {
            assert.equal(
              splitState.mode,
              "split",
              `${viewport.name}/${theme}: wide container keeps the split mode`,
            );
            assert.ok(
              splitState.splitRows >= 20,
              `${viewport.name}/${theme}: split rows render (${splitState.splitRows})`,
            );
          }
          row.split = await overflowMetrics(page, "[data-kdoc-diff]");
          assert.equal(
            row.split.documentOverflowPx,
            0,
            `${viewport.name}/${theme}: split/narrow fallback has no horizontal overflow`,
          );

          // 宽视口在真·专注全屏下的全宽并排：容器 ≈ 视口宽度，双栏各行仍对齐零溢出。
          if (viewport.width >= 768) {
            await page.keyboard.press("Control+Shift+F");
            await page
              .locator('[data-testid="revision-zen-bar"]')
              .waitFor({ timeout: 15000 });
            await page.waitForTimeout(500);
            await page.locator('[data-diff-view-tab="split"]').click();
            await page.waitForTimeout(400);
            const zenSplit = await page.evaluate(() => {
              const rows = [
                ...document.querySelectorAll(".kdoc-diff-split-row"),
              ];
              return {
                mode: document
                  .querySelector("[data-kdoc-diff]")
                  ?.getAttribute("data-view-mode"),
                width: Math.round(
                  document
                    .querySelector("[data-kdoc-diff]")
                    ?.getBoundingClientRect().width ?? 0,
                ),
                rows: rows.length,
                aligned: rows.slice(0, 12).every((row) => {
                  const [left, right] = [...row.children];
                  const l = left?.getBoundingClientRect();
                  const r = right?.getBoundingClientRect();
                  return Boolean(l && r && Math.abs(l.top - r.top) <= 1.5);
                }),
                overflow:
                  document.documentElement.scrollWidth -
                  document.documentElement.clientWidth,
              };
            });
            row.zenSplit = zenSplit;
            assert.equal(
              zenSplit.mode,
              "split",
              `${viewport.name}/${theme}: fullscreen split stays active at full width`,
            );
            assert.ok(
              zenSplit.width > viewport.width * 0.8,
              `${viewport.name}/${theme}: fullscreen diff really uses the viewport width (${zenSplit.width})`,
            );
            assert.ok(
              zenSplit.rows >= 20 && zenSplit.aligned,
              `${viewport.name}/${theme}: fullscreen split rows stay aligned (${zenSplit.rows})`,
            );
            assert.equal(
              zenSplit.overflow,
              0,
              `${viewport.name}/${theme}: fullscreen split has no horizontal overflow`,
            );
            row.axe.zenSplit = await axeZero(
              page,
              `${viewport.name}/${theme} fullscreen split`,
            );
            await page.keyboard.press("Escape");
            await page
              .locator('[data-testid="revision-zen-bar"]')
              .waitFor({ state: "detached", timeout: 15000 });
            await page.waitForTimeout(300);
          }

          await page.locator('[data-diff-view-tab="source"]').click();
          await page.waitForTimeout(400);
          row.source = await overflowMetrics(page, "[data-diff-source-view]");
          assert.equal(
            row.source.rootOverflowPx,
            0,
            `${viewport.name}/${theme}: source diff scrolls inside its own container`,
          );
          assert.equal(
            row.source.documentOverflowPx,
            0,
            `${viewport.name}/${theme}: source view has no page-level overflow`,
          );
          row.axe.source = await axeZero(
            page,
            `${viewport.name}/${theme} source review`,
          );

          assert.deepEqual(
            errors,
            [],
            `${viewport.name}/${theme}: zero pageerror/console.error (${errors.join(" | ")})`,
          );
          row.passed =
            row.unified.documentOverflowPx === 0 &&
            row.split.documentOverflowPx === 0 &&
            row.source.documentOverflowPx === 0 &&
            row.axe.unified === 0 &&
            row.axe.source === 0 &&
            (row.axe.zenSplit ?? 0) === 0 &&
            errors.length === 0;
          run.responsiveMatrix.push(row);
          await shot(page, `P2-T102-s11-${viewport.name}-${theme}`);
          markPass(
            `S11 ${viewport.name}/${theme}: 0 溢出 + axe 0 + 0 pageerror${viewport.width < 768 ? " + <768px 安全降级" : ""}`,
            { appearance: row.appearance, narrowFallback: row.narrowFallback },
          );
          await context.close();
        }
      }
      assert.equal(
        run.responsiveMatrix.every((row) => row.passed),
        true,
        "every viewport × theme combination passed",
      );
      entry.rows = run.responsiveMatrix.length;
    },
  );

  /* ---------------------------------------------- 零后端/零契约边界核对 */
  const guardedPaths = [
    "api/openapi.yaml",
    "packages/kdoc-schema",
    "packages/publication-schema",
    "packages/kdoc-renderer",
    "backend",
    "apps/site-renderer",
  ];
  const gitDiffNames = command("git", [
    "diff",
    "--name-only",
    "--",
    ...guardedPaths,
  ]);
  const gitStatusNames = command("git", [
    "status",
    "--porcelain",
    "--",
    ...guardedPaths,
  ]);
  assert.equal(gitDiffNames, "", "no tracked change under zero-change zones");
  assert.equal(
    gitStatusNames,
    "",
    "no untracked change under zero-change zones",
  );
  run.zeroContractGuard = { paths: guardedPaths, workingTreeClean: true };
  markPass(
    "零后端 / 零契约 / 零 kdoc-renderer：受保护路径 git diff 与 status 全为空",
  );

  run.finishedAt = new Date().toISOString();
  run.baseline = command("git", ["rev-parse", "HEAD"]);
  run.label = runLabel ?? `round-${(loadReport()?.runs.length ?? 0) + 1}`;
  run.result = "pass";
  run.expectedAbsenceReads = {
    patterns: EXPECTED_ABSENCE_READS.map((p) => `${p.status} ${p.pattern}`),
    occurrences: expectedAbsence,
  };

  const existing = loadReport();
  const report = existing ?? {
    task: "P2-T102",
    epic: "P2-E23",
    generatedAt: new Date().toISOString(),
    baseline: run.baseline,
    environment: run.environment,
    runs: [],
    totalChecks: 0,
    pageErrors: [],
    unverified: [],
  };
  report.runs.push(run);
  report.totalChecks = report.runs.reduce((sum, r) => sum + r.checks.length, 0);
  report.pageErrors = report.runs.flatMap((r) => r.pageErrors);
  report.unverified = report.runs.flatMap((r) => r.unverified);
  report.passed =
    report.runs.every((r) => r.result === "pass") &&
    report.pageErrors.length === 0 &&
    report.unverified.length === 0;
  report.rounds = report.runs.length;
  report.generatedAt = new Date().toISOString();
  report.baseline = run.baseline;
  report.environment = run.environment;
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(
    `\nrun ${report.runs.length} (${run.label}): ${run.checks.length} checks passed, ${run.unverified.length} unverified, ${run.pageErrors.length} pageErrors`,
  );
  console.log(`report written to ${reportPath}`);
  if (!report.passed) process.exitCode = 1;
} catch (error) {
  run.finishedAt = new Date().toISOString();
  run.result = "fail";
  run.error = String(error?.stack ?? error);
  run.label = runLabel ?? `round-${(loadReport()?.runs.length ?? 0) + 1}`;
  run.scenes = scenes;
  run.baseline = spawnSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).stdout.trim();
  run.expectedAbsenceReads = {
    patterns: EXPECTED_ABSENCE_READS.map((p) => `${p.status} ${p.pattern}`),
    occurrences: expectedAbsence,
  };
  try {
    const existing = loadReport();
    const report = existing ?? {
      task: "P2-T102",
      epic: "P2-E23",
      generatedAt: new Date().toISOString(),
      baseline: run.baseline,
      environment: run.environment,
      runs: [],
      totalChecks: 0,
      pageErrors: [],
      unverified: [],
    };
    report.runs.push(run);
    report.totalChecks = report.runs.reduce(
      (sum, r) => sum + r.checks.length,
      0,
    );
    report.pageErrors = report.runs.flatMap((r) => r.pageErrors);
    report.unverified = report.runs.flatMap((r) => r.unverified);
    report.passed = false;
    report.rounds = report.runs.length;
    report.generatedAt = new Date().toISOString();
    report.environment = run.environment;
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  } catch {
    /* 报告写入失败不掩盖原始错误 */
  }
  console.error(error);
  process.exitCode = 1;
} finally {
  try {
    if (browser) await browser.close();
  } catch {}
  try {
    mockAi?.server?.close();
  } catch {}
  for (const server of servers) {
    await new Promise((resolve) => server.close(resolve));
  }
  for (const state of children.reverse()) await stopProcess(state);
  spawnSync("docker", ["rm", "--force", "--volumes", storageContainer], {
    stdio: "ignore",
  });
  spawnSync("docker", ["rm", "--force", "--volumes", container], {
    stdio: "ignore",
  });
}
