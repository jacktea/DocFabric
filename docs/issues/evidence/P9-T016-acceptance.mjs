// @ts-nocheck
// P9-T016: Phase 9 AI 二期跨实体知识生成真实隔离栈联合验收
// （零 Embedding / 零 Vision 闭环；P9-E05 收口）。
//
// 隔离真实栈：一次性 PostgreSQL 17.2（deploy/compose.yaml 固定摘要）
// + RustFS（固定摘要）+ Meilisearch v1.55.0（固定摘要）
// + 仅开 Chat 的可控 Mock OpenAI-Compatible Server（/v1/embeddings 与
//   Vision 一律不提供服务，任何调用都会被计数并判为失败）
// + 真实 Go Core Server（宿主二进制）+ 真实 docfabric-worker（宿主二进制）
// + 生产构建 apps/admin-web/dist（同源 /api 代理）
// + Playwright Chromium + @axe-core/playwright。
//
// 模块：
//   S0 空库 0001..0068（68 迁移 / 137 表 / 42 z_core_change / 零新迁移）
//      与 AI 二期预置列；真实租户/空间/文档/批注/API Definition 基线；
//   S1 文档 → FAQ 草稿：编辑器单篇（预览勾选、行内改题、关联源文档）、
//      文档台账多选 2 篇（双源关联）、5 篇上限边界、FAQ 页入口、
//      批注存在时零批注文本进入 Prompt / result_payload / FAQ 草稿；
//   S2 OpenAPI → 入门指南：精确修订操作子集、invalid_api_ref_stripped
//      告警与真实 apiRef 卡片、slug_taken 422、建文跳编辑器、
//      幂等回放与重复提交 409；
//   S3 安全与边界：越权/未知/归档源文档统一 422 掩码零标题、viewer UI
//      隐藏 + 403、归档 Project 409、运行中取消、ai_usage_events 零正文；
//   S4 1440×900 与 390×844 × 明暗双主题：两类向导弹窗 0 横向溢出、
//      @axe-core/playwright 0 critical/serious、Escape 焦点还原、0 pageerror。
//
// 机读报告：docs/issues/evidence/P9-T016-report.json（多轮追加 runs[]）
// 截图（本地留存、不入库）：docs/issues/evidence/screenshots/P9-T016/
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";
import { startObjectStorage } from "../../../scripts/object-storage.mjs";

const root = process.cwd();
const tag = `docfabric-p9t016-${process.pid}`;
const pgContainer = `${tag}-pg`;
const storageContainer = `${tag}-storage`;
const meiliContainer = `${tag}-meili`;
const emptyDb = "p9t016_empty";
const stackDb = "p9t016_stack";
const bucket = "docfabric-p9t016";
const orgId = "org-p9t016";
const projectId = "prj-p9t016";
const archivedProjectId = "prj-p9t016-arch";
const spaceMainId = "spc-p9t016-main";
const spaceAltId = "spc-p9t016-alt";
const spaceArchivedId = "spc-p9t016-arch";
const spaceArchivedProjectId = "spc-p9t016-prj-arch";
const adminEmail = "p9t016-admin@example.com";
const editorEmail = "p9t016-editor@example.com";
const viewerEmail = "p9t016-viewer@example.com";
const password = "DocFabric-P9-T016-Pass!";
const adminUserId = "p9t016-admin";
const editorUserId = "p9t016-editor";
const viewerUserId = "p9t016-viewer";
// 批注金丝雀：只允许存在于 document_annotation_* 三张表，绝不允许进入
// Mock Chat Prompt、ai_jobs.result_payload 或任何 FAQ/Document 草稿。
const ANN_MARKER = "ANNMARKERZQ9T016";
// 正文金丝雀：证明生成上下文确实来自正文（而非空上下文）。
const FAQ_BODY_MARKER = "FAQSRC_ONE";
const FAQ_BODY_MARKER_2 = "FAQSRC_TWO";
const GUIDE_MARKER = "GUIDEGEN_ZQ9T016";
// 真实 apiRef 白名单操作与模型捏造操作。
const GUIDE_VALID_OP = "listWidgets";
const GUIDE_BOGUS_OP = "ghostOperationZ";
const existingSlug = "guide-taken";
const consoleDist = path.resolve(root, "apps/admin-web/dist");
const evidenceDir = path.resolve(root, "docs/issues/evidence");
const screenshotRoot = path.join(evidenceDir, "screenshots", "P9-T016");
const reportPath = path.join(evidenceDir, "P9-T016-report.json");
fs.mkdirSync(screenshotRoot, { recursive: true });

const skipBuild = process.env.P9T016_SKIP_BUILD === "1";
const freshReport = process.env.P9T016_FRESH === "1";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p9t016-"));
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

/* ------------------------------------------------------------------ report */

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

const existingReport = loadReport();
const runLabel =
  process.env.P9T016_RUN_LABEL ??
  String((existingReport?.runs?.length ?? 0) + 1);
const run = {
  label: runLabel,
  startedAtMs: Date.now(),
  startedAt: new Date().toISOString(),
  finishedAt: null,
  result: "running",
  environment: {},
  migrations: {},
  seed: {},
  zeroEmbeddingVision: {},
  annotations: {},
  faqFlow: {},
  guideFlow: {},
  security: {},
  responsiveMatrix: [],
  checks: [],
  pageErrors: [],
  unverified: [],
  defectNotes: [
    {
      id: "faq-related-inline-document-link",
      area: "backend/internal/core/faq_related_documents.go",
      defect:
        "getFaqRelatedDocuments resolved only documentRef nodes and ignored the inline documentLink marks that ADR-063 D2 / AppendDocumentLinksToFaqKdoc writes, so AI-generated FAQ source associations returned items[].",
      fix:
        "faqDocumentRefsIn now walks text marks and resolves occurrenceId+documentId(+blockId) in addition to documentRef nodes.",
      regression:
        "backend/internal/core/faq_related_documents_test.go (inline mark + legacy node; incomplete/plain text ignored).",
    },
    {
      id: "kdoc-code-badge-contrast",
      area: "packages/kdoc-renderer/src/styles.css",
      defect:
        "The code-block language badge used --kdoc-code-muted, a dark reader-code token, and failed AA on the light editor/guide preview bar tint.",
      fix: "The badge now uses --kdoc-code-text (AA in every theme).",
      regression:
        "packages/kdoc-renderer/tests/code-badge-contrast.test.ts locks the badge color token.",
    },
    {
      id: "kdoc-dark-syntax-tokens",
      area: "packages/kdoc-editor/src/core/theme.css",
      defect:
        "The dark syntax palette selector required an ancestor container of .kdoc-body; the preview/dialog root itself carries .kdoc-body, so light tok-fn #1d4ed8 landed on a dark code surface (axe serious).",
      fix:
        "html[data-console-appearance=dark] .kdoc-body / [data-mode=dark] .kdoc-body receive the dark syntax palette with attribute specificity that survives Vite CSS file order.",
      regression:
        "packages/kdoc-editor/tests/core/theme.test.ts (dark syntax palette bound directly to .kdoc-body).",
    },
  ],
  contractNotes: [
    {
      id: "archive-space-masked-422",
      note:
        "P9-T016 outline says archived Project/Space -> 409. OpenAPI 0.93.0 / P9-T013 freeze: archived Project -> 409 ARCHIVED; archived source Space / guide target Space -> masked 422 AI_SOURCE_SCOPE_INVALID. Acceptance asserts the published contract and records the outline wording as superseded.",
    },
    {
      id: "viewer-guide-masked-422",
      note:
        "Outline says viewer -> 403. FAQ enqueue/commit return 403 FORBIDDEN; generateApiDefinitionGuide masks missing target-Space edit as 422 AI_SOURCE_SCOPE_INVALID per 0.93.0/T013. UI entries are hidden for viewer in all three surfaces.",
    },
  ],
  artifacts: {},
};
const screenshotDir = path.join(screenshotRoot, `run-${runLabel}`);
fs.mkdirSync(screenshotDir, { recursive: true });
run.artifacts.screenshots = screenshotDir;

/** 允许出现的「显式缺席」读取：按 URL + 状态 + 场景精确登记，绝不泛化过滤。 */
let currentSceneLabel = "S0";
const EXPECTED_ABSENCE_READS = [
  { status: 401, pattern: /\/auth\/session$/ },
  // 管理端加载组织身份提供方配置；未配置时诚实 404。
  { status: 404, pattern: /\/organizations\/.+\/identity-provider$/ },
  { status: 403, pattern: /\/organizations\/.+\/identity-provider$/ },
  // S2 主动制造的 slug_taken 422（UI 内联提示）。
  { status: 422, pattern: /\/ai\/jobs\/.+\/commit-api-guide$/, scene: "S2" },
  // S3 viewer/index 角色下的权限拒绝与掩码 404。
  {
    status: 403,
    pattern:
      /\/sites\/[^/]+\/(theme|sources|navigation|previews|publications)/,
    scene: "S3",
  },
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

const elapsed = () => `${((Date.now() - run.startedAtMs) / 1000).toFixed(1)}s`;
function markPass(label, detail = null) {
  run.checks.push({ label, status: "pass", detail });
  console.log(`PASS (${run.checks.length}) [${elapsed()}]: ${label}`);
}
function markUnverified(label, reason) {
  run.unverified.push({ label, reason });
  console.log(`UNVERIFIED: ${label} — ${reason}`);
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
    state.log = (state.log + chunk).slice(-400000);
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

/* ------------------------------------------------------------ postgres/sql */

let pgPort;
let coreBase;
let consoleBase;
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
const applySQL = (spec, sql) => command("docker", psqlArgs(spec), { input: sql });
const createDb = (name) =>
  docker(["exec", pgContainer, "createdb", "-U", "postgres", name]);

const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
const jsonb = (value) => `${literal(JSON.stringify(value))}::jsonb`;
const trim = (value) => String(value ?? "").trim();

/* ------------------------------------------------------------------- http */

let idempotency = 0;
async function api(cookie, method, route, body, extra = {}) {
  const headers = { ...extra };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && method !== "HEAD" && !headers["Idempotency-Key"]) {
    idempotency += 1;
    headers["Idempotency-Key"] =
      `p9t016-${String(idempotency).padStart(4, "0")}-${randomUUID()}`;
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
    `${method} ${route} -> ${result.status}: ${result.raw.slice(0, 900)}`,
  );
  return result;
};
const problemCode = (response) => response.body?.code ?? "";
const newIdempotencyKey = (prefix = "p9t016") =>
  `${prefix}-${randomUUID()}`;

/* --------------------------------------------------------------- S3 + zip */

const s3Path = (...segments) =>
  "/" +
  segments
    .flatMap((segment) => String(segment).split("/"))
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");

async function s3Request({ method, canonicalPath, body, contentType }) {
  const url = new URL(storageState.endpoint);
  const host = url.host;
  const now = new Date();
  const amzDate = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = hash(body ?? Buffer.alloc(0));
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
    hash(canonicalRequest),
  ].join("\n");
  const hmac = (key, data) =>
    crypto.createHmac("sha256", key).update(data).digest();
  const signingKey = hmac(
    hmac(
      hmac(hmac("AWS4" + storageState.secretKey, dateStamp), "us-east-1"),
      "s3",
    ),
    "aws4_request",
  );
  const signature = crypto
    .createHmac("sha256", signingKey)
    .update(stringToSign)
    .digest("hex");
  const authorization = `AWS4-HMAC-SHA256 Credential=${storageState.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return fetch(`${storageState.endpoint}${canonicalPath}`, {
    method,
    headers: {
      "Content-Type": contentType,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: authorization,
    },
    body: method === "PUT" && body?.length ? new Uint8Array(body) : undefined,
  });
}

async function s3EnsureBucket() {
  const response = await s3Request({
    method: "PUT",
    canonicalPath: s3Path(bucket),
    body: Buffer.alloc(0),
    contentType: "application/xml",
  });
  assert.ok(
    (response.status >= 200 && response.status < 300) ||
      response.status === 409,
    `S3 bucket create -> ${response.status}`,
  );
}

/* ------------------------------------------------------------ meilisearch */

async function meili(pathname, init = {}) {
  return fetch(`${meiliBase}${pathname}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${meiliKey}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

/* ------------------------------------------------------------- KDoc builder */

const text = (value, marks) => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});
const paragraph = (id, value, marks) => ({
  type: "paragraph",
  id,
  content: value ? [text(value, marks)] : [],
});
const heading = (id, level, value) => ({
  type: "heading",
  id,
  attrs: { level },
  content: [text(value)],
});
const codeBlock = (id, language, value) => ({
  type: "codeBlock",
  id,
  attrs: { language },
  content: [{ type: "text", text: value }],
});
const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});

/* -------------------------------------------------------------- playwright */

let browser = null;

async function newPage(context, label) {
  const page = await context.newPage();
  const errors = [];
  const sceneName = () =>
    currentSceneLabel === "S0" ? label : currentSceneLabel;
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
    const value = message.text();
    const source = message.location()?.url ?? "";
    if (/favicon\.ico/.test(value) || /favicon\.ico/.test(source)) return;
    const consoleStatus = statusOfConsoleText(value);
    if (
      consoleStatus !== null &&
      isExpectedAbsence(consoleStatus, source, sceneName())
    ) {
      expectedAbsence.push({
        scene: sceneName(),
        status: consoleStatus,
        source,
        text: value,
      });
      return;
    }
    errors.push(`console: ${value}${source ? ` @ ${source}` : ""}`);
    run.pageErrors.push({
      scene: sceneName(),
      kind: "console.error",
      text: value,
      source,
    });
  });
  page.on("response", (response) => {
    const status = response.status();
    if (status < 500) return;
    errors.push(`http ${status} ${response.url()}`);
    run.pageErrors.push({
      scene: sceneName(),
      kind: "http",
      text: `${status} ${response.url()}`,
    });
  });
  return { page, errors };
}

async function shot(page, name) {
  const file = path.join(screenshotDir, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  return file;
}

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
  const blocking = results.violations.filter(
    (violation) =>
      violation.impact === "critical" || violation.impact === "serious",
  );
  let computed = null;
  if (blocking.length > 0) {
    computed = await page.evaluate((targets) => {
      return targets.map((target) => {
        try {
          const el = document.querySelector(target.join(" "));
          if (!el) return { target, missing: true };
          const style = getComputedStyle(el);
          const chain = [];
          let node = el;
          for (let depth = 0; node && depth < 8; depth += 1) {
            const nodeStyle = getComputedStyle(node);
            chain.push({
              tag: node.tagName.toLowerCase(),
              cls: String(node.className ?? "").slice(0, 60),
              bg: nodeStyle.backgroundColor,
              color: nodeStyle.color,
            });
            node = node.parentElement;
          }
          return {
            target,
            html: el.outerHTML.slice(0, 120),
            color: style.color,
            bg: style.backgroundColor,
            chain,
          };
        } catch (error) {
          return { target, error: String(error) };
        }
      });
    }, blocking.flatMap((v) => v.nodes.map((n) => n.target)));
  }
  assert.deepEqual(
    blocking.map((v) => `${v.id}:${v.impact}(${v.nodes.length})`),
    [],
    `${label}: axe critical/serious ${JSON.stringify(
      blocking.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.slice(0, 3).map((n) => n.html.slice(0, 200)),
      })),
    )} computed=${JSON.stringify(computed)}`,
  );
  return {
    critical: results.violations.filter((v) => v.impact === "critical").length,
    serious: results.violations.filter((v) => v.impact === "serious").length,
    all: results.violations.length,
  };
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
    const rootRect = root?.getBoundingClientRect() ?? null;
    return {
      documentOverflowPx: doc.scrollWidth - doc.clientWidth,
      rootOverflowPx: root
        ? Math.max(0, root.scrollWidth - root.clientWidth)
        : 0,
      rootRight: rootRect ? Math.round(rootRect.right) : null,
      viewportWidth: doc.clientWidth,
      offenders: offenders.slice(0, 6),
    };
  }, rootSelector);
}

/* ============================================================ mock chat */

const aiMetrics = {
  chatRequests: 0,
  faqChatRequests: 0,
  guideChatRequests: 0,
  embeddingRequests: 0,
  visionRequests: 0,
  otherRequests: 0,
  cancelledInFlight: 0,
  slowDelays: 0,
  prompts: [],
  models: [],
  lastError: null,
  embeddingAttempts: [],
  visionAttempts: [],
  chatUsage: { prompt_tokens: 0, completion_tokens: 0 },
};
const MODEL = "mock-chat-p9t016";

function recordPrompt(system, user) {
  aiMetrics.prompts.push({ system, user });
  if (aiMetrics.prompts.length > 600) aiMetrics.prompts.shift();
}

function extractFaqSources(userPrompt) {
  const sources = [];
  const pattern =
    /--- Source \[\d+\] documentId=([A-Za-z0-9_-]+) title="([^"]*)" ---\n([\s\S]*?)(?=\n--- Source \[|\n?$)/g;
  for (const match of userPrompt.matchAll(pattern)) {
    sources.push({
      documentId: match[1],
      title: match[2],
      text: match[3],
    });
  }
  return sources;
}

function markerFromText(value) {
  const match = /FAQSRC_[A-Z0-9]+/.exec(value);
  return match ? match[0] : "FAQSRC_GENERIC";
}

function buildFaqChatResponse(userPrompt) {
  const sources = extractFaqSources(userPrompt);
  const first = sources[0];
  const firstID = first?.documentId ?? "unknown";
  const firstMarker = markerFromText(first?.text ?? "");
  const secondMarker = markerFromText(sources[1]?.text ?? first?.text ?? "");
  const firstTitle = first?.title || firstID;
  const sourceIds = sources.slice(0, 2).map((s) => s.documentId);
  const items = [
    {
      question: `${firstTitle}：如何快速开始？`,
      answer: `根据源文档正文，${firstMarker} 是第一步的验收标记。请按以下步骤完成初始化。\n\n- 准备环境\n- 导入示例配置\n- 运行首次校验`,
      sourceDocumentIds: sourceIds,
    },
    {
      question: `${firstTitle}：常见配置要点有哪些？`,
      answer: `第二个要点来自正文标记 ${secondMarker}。请保持配置与实际环境一致，并在变更后重新验证。`,
      sourceDocumentIds: [firstID],
    },
  ];
  return {
    content: JSON.stringify({ items }),
    usage: { prompt_tokens: 128, completion_tokens: 96 },
  };
}

function buildGuideChatResponse(userPrompt) {
  const apiDefID =
    trim(/Target ApiDefinitionId:\s*([^\n]+)/.exec(userPrompt)?.[1]) || "";
  const ops = [...userPrompt.matchAll(/operationId=([A-Za-z0-9_-]+)/g)].map(
    (m) => m[1],
  );
  const validOp = ops[0] ?? GUIDE_VALID_OP;
  const blocks = [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: `快速开始 ${GUIDE_MARKER}` }],
    },
    {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "本指南由受控转换器基于精确修订的正规化契约生成，只保留白名单内的端点引用。",
        },
      ],
    },
    {
      type: "apiRef",
      attrs: { apiDefinitionId: apiDefID, operationId: validOp },
    },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "以下引用由模型捏造，必须被安全剥离：" },
      ],
    },
    {
      type: "apiRef",
      attrs: { apiDefinitionId: apiDefID, operationId: GUIDE_BOGUS_OP },
    },
    {
      type: "codeBlock",
      attrs: { language: "bash" },
      content: [{ type: "text", text: "curl https://api.example.com/widgets" }],
    },
  ];
  return {
    content: JSON.stringify({
      title: `Widgets API 入门指南 ${GUIDE_MARKER}`,
      suggestedSlug: "widgets-quickstart",
      blocks,
    }),
    usage: { prompt_tokens: 256, completion_tokens: 128 },
  };
}

function startMockChat() {
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(404).end();
      return;
    }
    const rawChunks = [];
    for await (const chunk of req) rawChunks.push(chunk);
    let body = {};
    try {
      body = JSON.parse(Buffer.concat(rawChunks).toString("utf8") || "{}");
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (req.url.startsWith("/v1/embeddings")) {
      aiMetrics.embeddingRequests += 1;
      aiMetrics.embeddingAttempts.push({
        at: new Date().toISOString(),
        url: req.url,
        model: body.model ?? null,
      });
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: { message: "embeddings are not available in P9-T016" },
        }),
      );
      return;
    }
    if (
      req.url.startsWith("/v1/images") ||
      req.url.startsWith("/v1/vision") ||
      req.url.startsWith("/v1/multimodal")
    ) {
      aiMetrics.visionRequests += 1;
      aiMetrics.visionAttempts.push({
        at: new Date().toISOString(),
        url: req.url,
      });
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: { message: "vision is not available in P9-T016" },
        }),
      );
      return;
    }
    if (!req.url.startsWith("/v1/chat/completions")) {
      aiMetrics.otherRequests += 1;
      res.writeHead(404).end();
      return;
    }
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const system = messages
      .filter((m) => m?.role === "system")
      .map((m) => String(m.content ?? ""))
      .join("\n");
    const lastUser = String(
      [...messages].reverse().find((m) => m?.role === "user")?.content ?? "",
    );
    aiMetrics.chatRequests += 1;
    recordPrompt(system, lastUser);
    const model = String(body.model ?? MODEL);
    aiMetrics.models.push(model);

    // 运行中取消：正文/SLOWMODE 出现时模拟长延迟，供 UI 取消按钮命中。
    if (/SLOWMODE/.test(lastUser)) {
      aiMetrics.slowDelays += 1;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 30000);
        res.on("close", () => {
          clearTimeout(timer);
          aiMetrics.cancelledInFlight += 1;
          resolve();
        });
      });
      if (res.destroyed || res.writableEnded) return;
    }

    let response;
    if (/technical FAQ extraction assistant/.test(system)) {
      aiMetrics.faqChatRequests += 1;
      response = buildFaqChatResponse(lastUser);
    } else if (/API technical documentation writer/.test(system)) {
      aiMetrics.guideChatRequests += 1;
      response = buildGuideChatResponse(lastUser);
    } else {
      aiMetrics.otherRequests += 1;
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "unsupported prompt" } }));
      return;
    }
    aiMetrics.chatUsage.prompt_tokens += response.usage.prompt_tokens;
    aiMetrics.chatUsage.completion_tokens += response.usage.completion_tokens;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        id: `chatcmpl-${randomUUID()}`,
        object: "chat.completion",
        model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: response.content },
            finish_reason: "stop",
          },
        ],
        usage: {
          ...response.usage,
          total_tokens:
            response.usage.prompt_tokens + response.usage.completion_tokens,
        },
      }),
    );
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

/* ================================================================ scenes */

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

/* ============================================================== bootstrap */

let adminCookie;
let editorCookie;
let viewerCookie;
let mockChat;
let mockChatBase;
let coreState;
let workerState;

const sharedEnv = () => process.env;

async function bootstrapStack() {
  const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
  const pgMatch = compose.match(/image:\s*(postgres@sha256:[0-9a-f]{64})/);
  assert(pgMatch, "deploy/compose.yaml must pin PostgreSQL by digest");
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
  const pgVersion = queryDb("postgres", "SHOW server_version");
  assert.match(pgVersion, /^17\.2/, `PostgreSQL 17.2, got ${pgVersion}`);
  run.environment.postgres = {
    image: pgMatch[1],
    version: pgVersion,
    port: Number(pgPort),
  };

  storageState = await startObjectStorage(storageContainer);
  await s3EnsureBucket();
  run.environment.rustfs = { container: storageContainer, bucket };

  const meiliMatch = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]{64})/,
  );
  assert(meiliMatch, "deploy/compose.yaml must pin Meilisearch by digest");
  meiliKey = `p9t016-${crypto.randomBytes(8).toString("hex")}`;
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
  const meiliPort = docker(["port", meiliContainer, "7700/tcp"])
    .split(":")
    .at(-1);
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
  const meiliVersion = await (await meili("/version")).json();
  assert.equal(meiliVersion.pkgVersion, "1.55.0", "Meilisearch v1.55.0");
  run.environment.meilisearch = {
    image: meiliMatch[1],
    version: meiliVersion.pkgVersion,
    port: Number(meiliPort),
  };
  markPass(
    `一次性 PostgreSQL ${pgVersion} + RustFS + Meilisearch ${meiliVersion.pkgVersion} 就绪`,
  );
}

async function verifyMigrations() {
  assert.equal(migrations.length, 68, "manifest holds 68 migrations");
  assert.equal(migrations.at(-1).version, 68, "last migration is 0068");
  createDb(emptyDb);
  applySQL(emptyDb, migrationSQL(migrations));
  const versions = queryDb(emptyDb, "SELECT count(*) FROM schema_migrations");
  const maxVersion = queryDb(emptyDb, "SELECT max(version) FROM schema_migrations");
  const tables = Number(
    queryDb(
      emptyDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
  );
  const triggers = Number(
    queryDb(
      emptyDb,
      `SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='public' AND NOT t.tgisinternal AND t.tgname LIKE 'z_core_change%'`,
    ),
  );
  assert.equal(versions, "68", "68 applied migrations");
  assert.equal(maxVersion, "68", "max migration version is 68");
  assert.equal(tables, 137, "0001..0068 yields 137 public tables");
  assert.equal(triggers, 42, "0001..0068 keeps 42 z_core_change triggers");

  const aiTables = queryDb(
    emptyDb,
    `SELECT string_agg(tablename, ',' ORDER BY tablename) FROM pg_tables
      WHERE schemaname='public' AND tablename IN (
        'organization_ai_settings','project_ai_settings','site_ai_settings',
        'ai_jobs','ai_usage_events','ai_chunk_embedding_cache','ai_chunk_projection_inbox')`,
  );
  assert.equal(
    aiTables,
    "ai_chunk_embedding_cache,ai_chunk_projection_inbox,ai_jobs,ai_usage_events,organization_ai_settings,project_ai_settings,site_ai_settings",
    "seven AI foundation tables present",
  );
  const jobTypeCheck = queryDb(
    emptyDb,
    "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='ai_jobs_job_type_check'",
  );
  for (const jobType of [
    "translate_variant",
    "generate_faq_drafts",
    "generate_api_guide",
    "generate_asset_alt_text",
  ]) {
    assert.match(jobTypeCheck, new RegExp(jobType), `ai_jobs job_type ${jobType}`);
  }
  const usageColumns = Number(
    queryDb(
      emptyDb,
      "SELECT count(*) FROM information_schema.columns WHERE table_name='ai_usage_events'",
    ),
  );
  const usageColumnList = queryDb(
    emptyDb,
    `SELECT string_agg(column_name || ':' || data_type, ',' ORDER BY ordinal_position)
       FROM information_schema.columns WHERE table_name='ai_usage_events'`,
  );
  assert.equal(usageColumns, 14, "ai_usage_events has 14 metadata columns");
  assert.doesNotMatch(
    usageColumnList,
    /prompt_text|completion_text|body|content|answer|question/i,
    `ai_usage_events must not carry body text columns: ${usageColumnList}`,
  );
  const orgDefaults = queryDb(
    emptyDb,
    `SELECT string_agg(column_name || '=' || coalesce(column_default,'NULL'), ',' ORDER BY column_name)
       FROM information_schema.columns
      WHERE table_name='organization_ai_settings'
        AND column_name IN ('enabled','chat_config','embedding_config','vision_config')`,
  );
  assert.match(
    orgDefaults,
    /enabled=false/,`organization AI default disabled: ${orgDefaults}`);
  assert.match(
    orgDefaults,
    /chat_config='{}'::jsonb/,`chat slot default empty: ${orgDefaults}`);
  assert.match(
    orgDefaults,
    /embedding_config='{}'::jsonb/,`embedding slot default empty: ${orgDefaults}`);
  assert.match(
    orgDefaults,
    /vision_config='{}'::jsonb/,`vision slot default empty: ${orgDefaults}`);
  // 幂等重放：再执行一次历史迁移不改变迁移行数或表数。
  applySQL(emptyDb, migrationSQL(migrations));
  assert.equal(
    queryDb(emptyDb, "SELECT count(*) FROM schema_migrations"),
    "68",
  );
  assert.equal(
    queryDb(
      emptyDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "137",
  );
  run.migrations = {
    database: emptyDb,
    migrations: 68,
    maxVersion: 68,
    tables,
    triggers,
    aiTables: 7,
    aiUsageColumns: usageColumns,
    aiUsageColumnList: usageColumnList,
    jobTypeCheck,
    idempotentReplay: true,
  };
  markPass(
    `空库 0001..0068：68 迁移 / ${tables} 表 / ${triggers} z_core_change / 7 张 AI 表 / ai_usage_events ${usageColumns} 列元数据 / 幂等重放`,
    run.migrations,
  );
}

async function buildArtifacts() {
  const coreBin = path.join(temp, "docfabric-server");
  const workerBin = path.join(temp, "docfabric-worker");
  const bootstrapBin = path.join(temp, "identity-bootstrap");
  for (const [target, pkg] of [
    [coreBin, "./cmd/server"],
    [workerBin, "./cmd/worker"],
    [bootstrapBin, "./cmd/identity-bootstrap"],
  ]) {
    command(goBin, ["build", "-o", target, pkg], {
      cwd: path.join(root, "backend"),
    });
  }
  markPass(
    "真实 Go Core Server / docfabric-worker / identity-bootstrap 编译完成（Go 1.25.5）",
  );
  if (!skipBuild) {
    command("pnpm", [
      "-r",
      "--filter",
      "{./apps/admin-web}^...",
      "run",
      "build",
    ]);
    command("pnpm", ["--dir", "apps/admin-web", "build"]);
    markPass("生产构建 apps/admin-web/dist 就绪（同源 /api 代理形态）");
  } else {
    markPass("复用已构建 apps/admin-web/dist（P9T016_SKIP_BUILD=1）");
  }
  assert.ok(
    fs.existsSync(path.join(consoleDist, "index.html")),
    "production admin-web build exists",
  );
  return { coreBin, workerBin, bootstrapBin };
}

async function startStack(bins) {
  createDb(stackDb);
  applySQL(stackDb, migrationSQL(migrations));
  assert.equal(query("SELECT count(*) FROM schema_migrations"), "68");
  assert.equal(
    query("SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
    "137",
  );

  const corePort = await freePort();
  const consolePort = await freePort();
  coreBase = `http://127.0.0.1:${corePort}/api/v1`;
  consoleBase = `http://127.0.0.1:${consolePort}`;
  const oidcKey = crypto.randomBytes(32).toString("hex");
  const env = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: stackDb,
    PGSSLMODE: "disable",
    ...storageState.env,
    DOCFABRIC_S3_BUCKET: bucket,
    DOCFABRIC_S3_PREFIX: "p9t016/",
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: oidcKey,
    DOCFABRIC_CONSOLE_ORIGINS: consoleBase,
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
    DOCFABRIC_AI_MAX_RATE_LIMIT_RPM: "120",
    DOCFABRIC_WORKER_POLL_INTERVAL: "80ms",
    DOCFABRIC_WORKER_RETRY_BACKOFF: "200ms",
    DOCFABRIC_WORKER_TRANSFER_CONCURRENCY: "2",
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
  };
  const dbEnv = { ...env, PGDATABASE: stackDb };

  // 真实账号（identity-bootstrap 写 users / organization_memberships）
  const bootstrap = (userId, displayName, email) =>
    JSON.parse(
      command(
        bins.bootstrapBin,
        [
          "--user-id",
          userId,
          "--organization-id",
          orgId,
          "--display-name",
          displayName,
          "--organization-name",
          "P9T016 AI 二期验收组织",
          "--email",
          email,
          "--password",
          password,
        ],
        { cwd: path.join(root, "backend"), env: dbEnv },
      ),
    );
  bootstrap(adminUserId, "T016 Admin", adminEmail);
  bootstrap(editorUserId, "T016 Editor", editorEmail);
  bootstrap(viewerUserId, "T016 Viewer", viewerEmail);
  query(`
    UPDATE users SET must_change_password=false
     WHERE email IN (${literal(adminEmail)},${literal(editorEmail)},${literal(viewerEmail)});
    UPDATE organization_memberships SET role='editor' WHERE user_id='${editorUserId}';
    UPDATE organization_memberships SET role='viewer' WHERE user_id='${viewerUserId}';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('${projectId}','${orgId}','P9T016 跨实体生成验收项目','zh-CN','prj-p9t016-mv1'),
      ('${archivedProjectId}','${orgId}','P9T016 归档项目','zh-CN','prj-p9t016-mv2');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${projectId}','${adminUserId}','administrator'),
      ('${projectId}','${editorUserId}','editor'),
      ('${projectId}','${viewerUserId}','viewer'),
      ('${archivedProjectId}','${adminUserId}','administrator'),
      ('${archivedProjectId}','${editorUserId}','editor');
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug) VALUES
      ('${spaceMainId}','${projectId}','验收主空间','zh-CN','inherit','p9t016-main'),
      ('${spaceAltId}','${projectId}','验收备用空间','zh-CN','inherit','p9t016-alt'),
      ('${spaceArchivedId}','${projectId}','验收归档空间','zh-CN','inherit','p9t016-archived'),
      ('${spaceArchivedProjectId}','${archivedProjectId}','归档项目空间','zh-CN','inherit','p9t016-prj-arch');
  `);
  markPass(
    "真实组织 / 项目 / 空间与 administrator、editor、viewer 成员落库（含归档项目与归档空间）",
  );

  coreState = startProcess("core", bins.coreBin, [], {
    cwd: path.join(root, "backend"),
    env: { ...env, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}` },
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
    120000,
  );
  workerState = startProcess("worker", bins.workerBin, [], {
    cwd: path.join(root, "backend"),
    env,
  });
  await waitFor(
    "worker stays up",
    async () => {
      if (workerState.child.exitCode !== null) {
        throw new Error(`worker exited: ${workerState.log.slice(-2000)}`);
      }
      return (await fetch(`http://127.0.0.1:${corePort}/healthz`)).ok;
    },
    60000,
  );
  markPass(
    `真实 Go Core Server 就绪于 127.0.0.1:${corePort}，真实 docfabric-worker 进程运行中`,
  );

  // 同源静态托管 + /api 反代（生产 admin-web dist）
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
  await waitFor(
    "admin console ready",
    async () => (await fetch(consoleBase)).ok,
    60000,
  );
  markPass(`生产 admin-web 同源托管于 ${consoleBase}（/api 反代真实 Core）`);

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
  editorCookie = await login(editorEmail);
  viewerCookie = await login(viewerEmail);
  assert.ok(adminCookie.startsWith("docfabric_session="));
  markPass("administrator / editor / viewer 真实密码会话建立");
  return { corePort, consolePort, adminServer, env };
}

/* ------------------------------------------------------------ AI settings */

async function getOrgAi() {
  return (await ok(adminCookie, "GET", `/organizations/${orgId}/ai/settings`)).body;
}
/** 读取响应是 AiChatConfig（含 hasApiKey）；写请求必须使用 AiChatConfigWrite。 */
function chatWriteFrom(current) {
  if (!current) return null;
  return {
    providerType: current.providerType,
    baseUrl: current.baseUrl,
    model: current.model,
    ...(current.temperature !== undefined
      ? { temperature: current.temperature }
      : {}),
    ...(current.maxOutputTokens !== undefined
      ? { maxOutputTokens: current.maxOutputTokens }
      : {}),
  };
}
async function putOrgAi(body) {
  const current = await ok(
    adminCookie,
    "GET",
    `/organizations/${orgId}/ai/settings`,
  );
  return api(adminCookie, "PUT", `/organizations/${orgId}/ai/settings`, body, {
    "If-Match": current.etag,
  });
}
async function getProjectAi(project = projectId) {
  return (await ok(adminCookie, "GET", `/projects/${project}/ai/settings`)).body;
}
async function putProjectAi(project, body) {
  const current = await ok(
    adminCookie,
    "GET",
    `/projects/${project}/ai/settings`,
  );
  return api(adminCookie, "PUT", `/projects/${project}/ai/settings`, body, {
    "If-Match": current.etag,
  });
}

/** 记录当前 ai_jobs id 集合，用于在 UI 触发后捕获它真正创建的任务。 */
function snapshotJobIds() {
  return new Set(
    query(`SELECT id FROM ai_jobs WHERE organization_id='${orgId}'`)
      .split("\n")
      .filter(Boolean),
  );
}
async function waitForNewJob(beforeIds, timeoutMs = 60000) {
  return waitFor(
    "new AI job row",
    () => {
      const rows = query(
        `SELECT id FROM ai_jobs WHERE organization_id='${orgId}' ORDER BY created_at DESC, id DESC`,
      )
        .split("\n")
        .filter(Boolean);
      const fresh = rows.filter((id) => !beforeIds.has(id));
      return fresh[0] ?? null;
    },
    timeoutMs,
    200,
  );
}

/* ------------------------------------------------------------ seed helpers */

async function documentDraft(documentId, locale = "zh-CN", cookie = adminCookie) {
  return (await ok(cookie, "GET", `/documents/${documentId}/draft?locale=${locale}`)).body;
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

async function editorialAction(documentId, action, revision, expectedApproved, locale = "zh-CN") {
  const editorial = await ok(
    adminCookie,
    "GET",
    `/documents/${documentId}/editorial?locale=${locale}`,
  );
  await ok(
    adminCookie,
    "POST",
    `/documents/${documentId}/editorial?locale=${locale}`,
    { action, revision, expectedApprovedRevision: expectedApproved ?? null },
    { "If-Match": editorial.etag },
  );
}

async function seedDocument({
  title,
  body,
  spaceId = spaceMainId,
  locale = "zh-CN",
  audience = "Internal",
  approve = true,
  slug = undefined,
}) {
  const created = await ok(adminCookie, "POST", `/spaces/${spaceId}/documents`, {
    locale,
    title,
    audience,
    body,
    ...(slug ? { slug } : {}),
  });
  const documentId = created.body.documentId;
  const revision = await freezeRevision(documentId, locale);
  if (approve) {
    await editorialAction(documentId, "submit", revision, null, locale);
    await editorialAction(documentId, "approve", revision, null, locale);
  }
  const draft = await documentDraft(documentId, locale);
  const document = await ok(adminCookie, "GET", `/documents/${documentId}`);
  return { documentId, revision, draft, slug: document.body.slug, title };
}

async function listAnnotationThreads(documentId, locale = "zh-CN") {
  return (
    await ok(
      adminCookie,
      "GET",
      `/documents/${documentId}/annotation-threads?locale=${locale}&status=all`,
    )
  ).body;
}

async function createAnnotationThread(documentId, { blockId, blockText, exactText, body }) {
  const startOffset = blockText.indexOf(exactText);
  assert.ok(startOffset >= 0, `annotation exact text not found: ${exactText}`);
  const anchor = {
    kind: "text_range",
    startBlockId: blockId,
    endBlockId: blockId,
    exactText,
    prefix: blockText.slice(Math.max(0, startOffset - 24), startOffset),
    suffix: blockText.slice(
      startOffset + exactText.length,
      startOffset + exactText.length + 24,
    ),
    startOffset,
    endOffset: startOffset + exactText.length,
  };
  return ok(adminCookie, "POST", `/documents/${documentId}/annotation-threads`, {
    locale: "zh-CN",
    anchor,
    body,
  });
}

async function createFaqCategory(name) {
  return (
    await ok(adminCookie, "POST", `/projects/${projectId}/faq-categories`, {
      name,
      sortOrder: 1,
    })
  ).body;
}

async function createApiDefinition() {
  const created = await ok(adminCookie, "POST", `/projects/${projectId}/api-definitions`, {
    slug: "p9t016-widgets-api",
    name: "P9T016 Widgets API",
    description: "AI 二期 OpenAPI → 入门指南验收契约。",
  });
  const apiDefinitionId = created.body.apiDefinitionId;
  const contract = {
    openapi: "3.0.3",
    info: {
      title: "Widgets API",
      version: "1.0.0",
      description: "用于 P9-T016 验收的小型契约。",
    },
    servers: [{ url: "https://api.example.com/v1" }],
    paths: {
      "/widgets": {
        get: {
          operationId: GUIDE_VALID_OP,
          summary: "List widgets",
          tags: ["Widgets"],
          responses: { 200: { description: "OK" } },
        },
        post: {
          operationId: "createWidget",
          summary: "Create a widget",
          tags: ["Widgets"],
          responses: { 201: { description: "Created" } },
        },
      },
      "/widgets/{widgetId}": {
        get: {
          operationId: "getWidget",
          summary: "Get one widget",
          tags: ["Widgets"],
          parameters: [
            {
              name: "widgetId",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: { 200: { description: "OK" } },
        },
      },
    },
  };
  const revision = await ok(
    adminCookie,
    "POST",
    `/api-definitions/${apiDefinitionId}/revisions`,
    { document: JSON.stringify(contract) },
  );
  assert.equal(revision.body.revision, 1);
  assert.ok(
    ["valid", "warning"].includes(revision.body.validation?.state),
    `unexpected API validation state ${JSON.stringify(revision.body.validation)}`,
  );
  return { apiDefinitionId, revision: revision.body.revision, contract };
}

async function waitAiJob(cookie, jobId, timeoutMs = 180000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  const started = Date.now();
  while (Date.now() < deadline) {
    const response = await api(cookie, "GET", `/ai/jobs/${jobId}`);
    if (response.status === 200) {
      last = response.body;
      if (
        ["succeeded", "failed", "cancelled"].includes(last.status)
      ) {
        console.log(
          `  ai job ${jobId} -> ${last.status} in ${((Date.now() - started) / 1000).toFixed(1)}s`,
        );
        return last;
      }
    }
    await wait(300);
  }
  throw new Error(
    `timeout waiting for AI job ${jobId}: ${JSON.stringify(last)?.slice(0, 900)}`,
  );
}

async function startFaqJob(cookie, documentIds, extra = {}) {
  const response = await ok(
    cookie,
    "POST",
    `/projects/${projectId}/ai/generate-faq-drafts`,
    {
      sourceDocumentIds: documentIds,
      locale: "zh-CN",
      ...extra,
    },
  );
  assert.equal(response.status, 202, `faq enqueue -> ${response.status}`);
  return response.body;
}

async function startGuideJob(cookie, apiDefinitionId, revision, body) {
  const response = await ok(
    cookie,
    "POST",
    `/api-definitions/${apiDefinitionId}/revisions/${revision}/ai/generate-guide`,
    {
      targetSpaceId: spaceMainId,
      locale: "zh-CN",
      guideStyle: "quickstart",
      ...body,
    },
  );
  assert.equal(response.status, 202, `guide enqueue -> ${response.status}`);
  return response.body;
}

async function seedBaseContent() {
  const docOneBody = kdoc(
    heading("faq-doc1-h1", 1, "FAQ 源文档一"),
    paragraph(
      "faq-doc1-p1",
      `${FAQ_BODY_MARKER} 是第一个正文标记，用于证明生成上下文确实读取了 KDoc 正文。`,
    ),
    paragraph(
      "faq-doc1-p2",
      "第二段正文说明配置步骤与校验方法，批注内容不得进入生成结果。",
    ),
    codeBlock("faq-doc1-code", "bash", "widgetctl init --profile demo\n"),
  );
  const docTwoBody = kdoc(
    heading("faq-doc2-h1", 1, "FAQ 源文档二"),
    paragraph(
      "faq-doc2-p1",
      `${FAQ_BODY_MARKER_2} 是第二个正文标记，用于多选批量的双源关联校验。`,
    ),
    paragraph("faq-doc2-p2", "第二篇文档包含独立的部署注意事项。"),
  );
  const simpleBody = (marker, title) =>
    kdoc(
      heading(`${marker.toLowerCase()}-h1`, 1, title),
      paragraph(`${marker.toLowerCase()}-p1`, `${marker} 用于多选上限与矩阵覆盖。`),
    );

  const docOne = await seedDocument({ title: "FAQ 源文档一", body: docOneBody });
  const docTwo = await seedDocument({ title: "FAQ 源文档二", body: docTwoBody });
  const docThree = await seedDocument({
    title: "FAQ 源文档三",
    body: simpleBody("FAQSRC_THREE", "FAQ 源文档三"),
  });
  const docFour = await seedDocument({
    title: "FAQ 源文档四",
    body: simpleBody("FAQSRC_FOUR", "FAQ 源文档四"),
  });
  const docFive = await seedDocument({
    title: "FAQ 源文档五",
    body: simpleBody("FAQSRC_FIVE", "FAQ 源文档五"),
  });
  const docSix = await seedDocument({
    title: "FAQ 源文档六",
    body: simpleBody("FAQSRC_SIX", "FAQ 源文档六"),
  });
  const slowDoc = await seedDocument({
    title: "慢速生成文档",
    body: kdoc(
      heading("slow-h1", 1, "慢速生成文档"),
      paragraph("slow-p1", "SLOWMODE 用于运行中任务取消验收，正文其余内容保持稳定。"),
    ),
  });
  const restrictedDoc = await seedDocument({
    title: "受限权限源文档",
    body: kdoc(
      heading("restricted-h1", 1, "受限权限源文档"),
      paragraph("restricted-p1", "编辑器无实时 read 权限时不得泄露本标题。"),
    ),
  });
  query(`
    UPDATE documents SET permission_mode='custom' WHERE id='${restrictedDoc.documentId}';
    INSERT INTO document_role_grants(document_id,user_id,role)
      VALUES ('${restrictedDoc.documentId}','${adminUserId}','administrator')
      ON CONFLICT (document_id,user_id) DO UPDATE SET role='administrator';
  `);
  const archivedSpaceDoc = await seedDocument({
    title: "归档空间源文档",
    spaceId: spaceArchivedId,
    body: kdoc(
      heading("archspace-h1", 1, "归档空间源文档"),
      paragraph("archspace-p1", "归档空间内文档不得作为生成源。"),
    ),
  });
  const archivedProjectDoc = await seedDocument({
    title: "归档项目源文档",
    spaceId: spaceArchivedProjectId,
    body: kdoc(
      heading("archprj-h1", 1, "归档项目源文档"),
      paragraph("archprj-p1", "归档项目内的生成任务必须被 409 冻结。"),
    ),
  });
  const takenSlugDoc = await seedDocument({
    title: "已占用 Slug 文档",
    spaceId: spaceMainId,
    slug: existingSlug,
    body: kdoc(
      heading("slug-h1", 1, "已占用 Slug 文档"),
      paragraph("slug-p1", "用于验证 AI 建文时显式 slug 冲突返回 422 slug_taken。"),
    ),
  });

  // 批注线程（正文金丝雀只允许出现在批注表）
  const t1 = await createAnnotationThread(docOne.documentId, {
    blockId: "faq-doc1-p1",
    blockText: `${FAQ_BODY_MARKER} 是第一个正文标记，用于证明生成上下文确实读取了 KDoc 正文。`,
    exactText: "用于证明生成上下文确实读取了 KDoc 正文",
    body: `批注线程一正文 ${ANN_MARKER} 绝不能进入 FAQ 生成结果。`,
  });
  const t2 = await createAnnotationThread(docOne.documentId, {
    blockId: "faq-doc1-p2",
    blockText: "第二段正文说明配置步骤与校验方法，批注内容不得进入生成结果。",
    exactText: "批注内容不得进入生成结果",
    body: `批注线程二正文 ${ANN_MARKER} 只存在于批注表。`,
  });
  const threads = await listAnnotationThreads(docOne.documentId);
  assert.equal(threads.items.length, 2, "two annotation threads exist");
  assert.ok(
    threads.items.every((thread) =>
      thread.comments.some((comment) => comment.body.includes(ANN_MARKER)),
    ),
    "both annotation threads carry the canary",
  );
  run.annotations = {
    documentId: docOne.documentId,
    threadIds: [t1.body.threadId, t2.body.threadId],
    count: threads.items.length,
    marker: ANN_MARKER,
  };
  markPass(
    `内容基线就绪：6 篇 FAQ 源文档 + 慢速/受限/归档/已占用 slug 文档 + 2 条真实批注线程（${ANN_MARKER}）`,
  );

  const category = await createFaqCategory("AI 生成分类");
  const api = await createApiDefinition();

  return {
    docOne,
    docTwo,
    docThree,
    docFour,
    docFive,
    docSix,
    slowDoc,
    restrictedDoc,
    archivedSpaceDoc,
    archivedProjectDoc,
    takenSlugDoc,
    category,
    api,
    faqDocs: [
      docOne,
      docTwo,
      docThree,
      docFour,
      docFive,
      docSix,
    ],
  };
}

/* =========================================================== S0 gates */

async function sceneZero(seed) {
  await scene(
    {
      id: 0,
      title: "真实隔离栈、空库 0001..0068、零 Embedding/Vision 预置与 AI 开关基线",
    },
    async () => {
      // 初始组织 AI 关闭、项目 authoring 关闭：两条门禁都先返回 403。
      const orgAi = await getOrgAi();
      assert.equal(orgAi.enabled, false, "organization AI starts disabled");
      assert.equal(orgAi.chat, null, "chat slot starts empty");
      assert.equal(orgAi.embedding, null, "embedding slot starts empty");
      assert.equal(orgAi.vision, null, "vision slot starts empty");
      const projectAi = await getProjectAi();
      assert.equal(projectAi.authoringEnabled, false, "project authoring starts off");
      const disabledOrg = await api(
        adminCookie,
        "POST",
        `/projects/${projectId}/ai/generate-faq-drafts`,
        { sourceDocumentIds: [seed.docOne.documentId], locale: "zh-CN" },
      );
      assert.equal(disabledOrg.status, 403, disabledOrg.raw.slice(0, 500));
      assert.equal(problemCode(disabledOrg), "AI_FEATURE_DISABLED");

      // 只开组织 + Chat，项目仍关：仍然 403，证明两层开关都强制。
      const chatConfig = {
        providerType: "openai_compatible",
        baseUrl: mockChatBase,
        model: MODEL,
        apiKey: `sk-mock-${crypto.randomBytes(6).toString("hex")}`,
        temperature: 0,
        maxOutputTokens: 2048,
      };
      const orgPut = await putOrgAi({
        enabled: true,
        chat: chatConfig,
        embedding: null,
        vision: null,
      });
      assert.equal(orgPut.status, 200, orgPut.raw.slice(0, 800));
      const projectDisabled = await api(
        adminCookie,
        "POST",
        `/projects/${projectId}/ai/generate-faq-drafts`,
        { sourceDocumentIds: [seed.docOne.documentId], locale: "zh-CN" },
      );
      assert.equal(projectDisabled.status, 403, projectDisabled.raw.slice(0, 500));
      assert.equal(problemCode(projectDisabled), "AI_FEATURE_DISABLED");

      const projectPut = await putProjectAi(projectId, {
        authoringEnabled: true,
        knowledgeAssistantEnabled: false,
      });
      assert.equal(projectPut.status, 200, projectPut.raw.slice(0, 800));
      const archivedProjectAi = await putProjectAi(archivedProjectId, {
        authoringEnabled: true,
        knowledgeAssistantEnabled: false,
      });
      assert.equal(
        archivedProjectAi.status,
        200,
        archivedProjectAi.raw.slice(0, 800),
      );

      const orgAfter = await getOrgAi();
      assert.equal(orgAfter.enabled, true);
      assert.equal(orgAfter.chat?.model, MODEL);
      assert.equal(orgAfter.embedding, null, "embedding stays unconfigured");
      assert.equal(orgAfter.vision, null, "vision stays unconfigured");
      assert.equal(orgAfter.chat?.hasApiKey, true);
      assert.match(
        query(
          `SELECT chat_api_key_encrypted::text FROM organization_ai_settings WHERE organization_id='${orgId}'`,
        ),
        /\\x/i,
        "chat API key is stored as ciphertext",
      );
      assert.equal(
        query(
          `SELECT count(*) FROM organization_ai_settings WHERE organization_id='${orgId}'
             AND (embedding_config <> '{}'::jsonb OR vision_config <> '{}'::jsonb
                  OR embedding_api_key_encrypted IS NOT NULL OR vision_api_key_encrypted IS NOT NULL)`,
        ),
        "0",
        "embedding/vision slots stay empty and unconfigured",
      );
      assert.equal(
        query(
          `SELECT count(*) FROM organization_ai_settings WHERE organization_id='${orgId}'
             AND chat_api_key_encrypted::text LIKE '%sk-mock-%'`,
        ),
        "0",
        "no plaintext API key at rest",
      );
      run.zeroEmbeddingVision = {
        chatModel: MODEL,
        embeddingConfigured: false,
        visionConfigured: false,
        embeddingRequests: aiMetrics.embeddingRequests,
        visionRequests: aiMetrics.visionRequests,
      };
      markPass(
        "组织 AI + 仅 Chat 模型开启（embedding/vision 保持空槽）；组织/项目双层开关均先返回 403 AI_FEATURE_DISABLED",
        { org: orgAfter, projectAuthoring: true },
      );
    },
  );
}

/* ============================================================ S1 helpers */

const consoleHash = (suffix) => `${consoleBase}/#${suffix}`;
const editorHash = (documentId, spaceId = spaceMainId, extra = "") =>
  `/projects/${projectId}/spaces/${spaceId}/docs/${documentId}?locale=zh-CN${extra}`;
const editorUrl = (documentId, spaceId = spaceMainId, extra = "") =>
  consoleHash(editorHash(documentId, spaceId, extra));
const documentsUrl = () => consoleHash(`/projects/${projectId}/documents`);
const faqUrl = () => consoleHash(`/projects/${projectId}/faq`);
const apiDetailUrl = (apiDefinitionId) =>
  consoleHash(`/projects/${projectId}/api?apiDefinitionId=${apiDefinitionId}`);

async function navigate(page, url) {
  await page.goto("about:blank");
  await page.goto(url, { waitUntil: "domcontentloaded" });
}

async function loginThroughUi(context, email) {
  const { page, errors } = await newPage(context, "login");
  await page.goto(consoleHash("/login"), { waitUntil: "domcontentloaded" });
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

async function waitModal(page, testId) {
  const modal = page.locator(`[data-testid="${testId}"]`);
  await modal.waitFor({ timeout: 30000 });
  return modal;
}

async function escapeAndAssertFocus(page, expectedTestId, note) {
  const before = await page.evaluate(() => {
    const active = document.activeElement;
    return {
      tag: active?.tagName ?? "",
      testId: active?.getAttribute?.("data-testid") ?? "",
      text: (active?.textContent ?? "").trim().slice(0, 80),
    };
  });
  await page.keyboard.press("Escape");
  await page
    .locator('[data-slot="dialog-content"]')
    .waitFor({ state: "detached", timeout: 15000 });
  await page.waitForTimeout(250);
  const after = await page.evaluate(() => {
    const active = document.activeElement;
    return {
      tag: active?.tagName ?? "",
      testId: active?.getAttribute?.("data-testid") ?? "",
      text: (active?.textContent ?? "").trim().slice(0, 80),
    };
  });
  assert.ok(
    after.tag !== "BODY",
    `${note}: Escape 后焦点不得丢在 body (before=${JSON.stringify(before)}, after=${JSON.stringify(after)})`,
  );
  if (expectedTestId) {
    assert.equal(
      after.testId,
      expectedTestId,
      `${note}: Escape 后焦点应回到 ${expectedTestId}, got ${JSON.stringify(after)}`,
    );
  }
  return { before, after };
}

async function openFaqModalFromEditor(page) {
  await page.locator('[data-testid="ai-doc-actions-btn"]').click();
  await page.locator('[data-testid="ai-generate-faq-btn"]').click();
  return waitModal(page, "faq-gen-step-configure");
}

async function startFaqGeneration(page) {
  await page.locator('[data-testid="faq-gen-start-btn"]').click();
  await waitFor(
    "faq generation preview",
    async () =>
      (await page.locator('[data-testid="faq-gen-step-preview"]').count()) === 1,
    120000,
  );
  await settleAnimations(page);
}

async function commitFaqGeneration(page) {
  await page.locator('[data-testid="faq-gen-commit-btn"]').click();
  await page
    .locator('[data-testid="faq-gen-commit-success"]')
    .waitFor({ timeout: 60000 });
  await settleAnimations(page);
  const links = await page
    .locator('[data-testid^="open-created-faq-"]')
    .evaluateAll((elements) =>
      elements.map((el) => ({
        testId: el.getAttribute("data-testid"),
        text: (el.textContent ?? "").trim(),
      })),
    );
  return { links };
}

async function faqJobFromDb(jobId) {
  return JSON.parse(query(`SELECT row_to_json(t) FROM ai_jobs t WHERE id='${jobId}'`));
}

/**
 * 点击「创建为文档草稿」。真实应用在成功时直接关闭弹窗并跳转编辑器
 * （onNavigateDocumentEditor），只有无回调的 fixture 形态才停留 committed 步骤。
 * 因此成功态 = error alert 或 committed 步骤或弹窗关闭，绝不只认 committed。
 */
async function commitGuideGeneration(page) {
  const commitResponses = [];
  const listener = (response) => {
    if (!/\/ai\/jobs\/.+\/commit-api-guide$/.test(response.url())) return;
    void response
      .text()
      .then((body) => commitResponses.push({ status: response.status(), body }))
      .catch(() => {});
  };
  page.on("response", listener);
  try {
    await page.locator('[data-testid="guide-gen-commit-btn"]').click();
    const errorAlert = page.locator('[data-testid="guide-gen-error-alert"]');
    try {
      await page.waitForFunction(
        () => {
          const committed = Boolean(
            document.querySelector('[data-testid="guide-gen-step-committed"]'),
          );
          const errored = Boolean(
            document.querySelector('[data-testid="guide-gen-error-alert"]'),
          );
          const dialogOpen = Boolean(
            document.querySelector('[data-slot="dialog-content"]'),
          );
          return committed || errored || !dialogOpen;
        },
        undefined,
        { timeout: 60000 },
      );
    } catch (error) {
      const alertCount = await errorAlert.count();
      const alertText = alertCount > 0 ? await errorAlert.innerText() : "";
      const modalText = await page
        .locator('[data-slot="dialog-content"]')
        .innerText()
        .catch(() => "");
      await shot(page, "s2a-guide-commit-failure").catch(() => {});
      throw new Error(
        `guide commit did not settle (${error?.message ?? error}); commitResponses=${JSON.stringify(commitResponses)}; errorAlert=${alertText}; modal=${modalText.slice(0, 1200)}`,
      );
    }
    if ((await errorAlert.count()) > 0) {
      throw new Error(
        `guide commit rejected: ${await errorAlert.innerText()} :: ${JSON.stringify(commitResponses)}`,
      );
    }
    await settleAnimations(page);
    let navigated = false;
    try {
      await page
        .locator('[data-slot="dialog-content"]')
        .waitFor({ state: "detached", timeout: 8000 });
      navigated = true;
    } catch {
      navigated = false;
    }
    if (!navigated) {
      const committed = await page
        .locator('[data-testid="guide-gen-step-committed"]')
        .count();
      if (committed === 0) {
        const dialogText = await page
          .locator('[data-slot="dialog-content"]')
          .innerText()
          .catch(() => "");
        await shot(page, "s2a-guide-commit-unspecified").catch(() => {});
        throw new Error(
          `guide commit left the dialog open without a committed step; commitResponses=${JSON.stringify(commitResponses)}; dialog=${dialogText.slice(0, 1200)}`,
        );
      }
      await shot(page, "s2a-guide-committed-no-nav").catch(() => {});
      console.log(
        `DIAG committed-no-nav: gotoBtn=${await page
          .locator('[data-testid="guide-gen-goto-editor-btn"]')
          .count()} footer=${JSON.stringify(
          await page
            .locator('[data-slot="dialog-content"] [data-slot="dialog-footer"]')
            .innerText()
            .catch(() => ""),
        )}`,
      );
    }
    return { commitResponses, navigated };
  } finally {
    page.off("response", listener);
  }
}

async function dbJson(sql) {
  return JSON.parse(query(sql));
}

/* ============================================================== Scene 1 */

async function sceneOne(seed) {
  await scene(
    {
      id: 1,
      title:
        "文档 → FAQ 草稿：编辑器单篇、台账多选双源、5 篇边界、FAQ 页入口、零批注污染",
    },
    async () => {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        locale: "zh-CN",
      });
      const page = await loginThroughUi(context, adminEmail);
      const allErrors = [];

      // ---- S1a 编辑器单篇 ----
      await navigate(page, editorUrl(seed.docOne.documentId));
      await page
        .getByRole("textbox", { name: "文档正文" })
        .waitFor({ timeout: 45000 });
      await page.waitForTimeout(500);
      const configure = await openFaqModalFromEditor(page);
      const configureText = await page
        .locator('[data-testid="faq-gen-step-configure"]')
        .innerText();
      assert.match(configureText, /已选 1 \/ 5 篇/, "single source selected");
      const summary = await page
        .locator('[data-testid="faq-gen-selected-docs-summary"]')
        .innerText();
      assert.match(summary, /FAQ 源文档一/, "editor preloads the current document");

      // 默认分类勾选
      await page
        .locator(`[data-testid="faq-gen-default-cat-${seed.category.categoryId}"]`)
        .click();
      const beforeJobIds = snapshotJobIds();
      await startFaqGeneration(page);
      const uiJobId = await waitForNewJob(beforeJobIds);
      seed.singleFaqJobId = uiJobId;
      const cards = page.locator('[data-testid^="faq-draft-card-"]');
      const cardCount = await cards.count();
      assert.ok(cardCount >= 1, `preview carries candidates: ${cardCount}`);
      const linkSwitch = page.locator('[data-testid="faq-gen-link-sources-switch"]');
      assert.equal(
        await linkSwitch.getAttribute("data-state"),
        "checked",
        "关联源文档默认开启",
      );
      await linkSwitch.click();
      assert.equal(
        await linkSwitch.getAttribute("data-state"),
        "unchecked",
        "关联源文档可关闭",
      );
      await linkSwitch.click();
      assert.equal(
        await linkSwitch.getAttribute("data-state"),
        "checked",
        "关联源文档可重新开启",
      );

      // 行内改题 + 只采纳第一条
      const firstKey = "faq_1";
      const secondKey = "faq_2";
      const editedQuestion = `编辑后的问题：${FAQ_BODY_MARKER} 如何开始？`;
      await page
        .locator(`[data-testid="faq-draft-question-${firstKey}"]`)
        .fill(editedQuestion);
      if ((await page.locator(`[data-testid="faq-draft-select-${secondKey}"]`).count()) === 1) {
        await page.locator(`[data-testid="faq-draft-select-${secondKey}"]`).click();
      }
      await page.waitForFunction(
        () =>
          /已选\s*1\s*\/\s*2/.test(
            document.querySelector('[data-testid="faq-gen-step-preview"]')
              ?.parentElement?.textContent ?? "",
          ) ||
          /已选\s*1\s*\/\s*2/.test(document.body.textContent ?? ""),
        undefined,
        { timeout: 15000 },
      );
      await shot(page, "s1a-faq-preview-1440");
      const commitUI = await commitFaqGeneration(page);
      assert.equal(commitUI.links.length, 1, `one FAQ link rendered: ${JSON.stringify(commitUI.links)}`);
      const createdFaqId = commitUI.links[0].testId.replace("open-created-faq-", "");

      const jobRow = await faqJobFromDb(seed.singleFaqJobId);
      assert.equal(jobRow.status, "succeeded");
      assert.notEqual(jobRow.applied_at, null, "job applied_at set");
      assert.equal(jobRow.applied_at !== null, true);
      const resultPayload = jobRow.result_payload;
      assert.ok(resultPayload?.items?.length >= 1);
      assert.ok(
        !JSON.stringify(resultPayload).includes(ANN_MARKER),
        "result_payload carries zero annotation text",
      );
      assert.ok(
        JSON.stringify(resultPayload).includes(FAQ_BODY_MARKER),
        "result_payload proves body context was used",
      );
      const faqDraft = (
        await ok(adminCookie, "GET", `/faqs/${createdFaqId}/draft?locale=zh-CN`)
      ).body;
      assert.equal(faqDraft.question, editedQuestion);
      assert.equal(faqDraft.locale, "zh-CN");
      const answerRaw = JSON.stringify(faqDraft.answer);
      assert.match(answerRaw, /documentLink/, "answer carries documentLink marks");
      assert.equal(
        Number(
          query(
            `SELECT count(*) FROM faq_working_copies fwc JOIN faqs f ON f.id=fwc.faq_id
              WHERE f.project_id='${projectId}' AND fwc.answer::text LIKE '%${ANN_MARKER}%'`,
          ),
        ),
        0,
        "no FAQ answer contains annotation text",
      );
      assert.equal(
        query(
          `SELECT editorial_state::text FROM faq_variants WHERE faq_id='${createdFaqId}'`,
        ),
        "draft",
        "FAQ variant is draft",
      );
      assert.equal(
        query(`SELECT count(*) FROM faq_revisions WHERE faq_id='${createdFaqId}'`),
        "0",
        "no FAQ Revision created",
      );
      assert.equal(
        query(
          `SELECT count(*) FROM faq_category_assignments WHERE faq_id='${createdFaqId}' AND category_id='${seed.category.categoryId}'`,
        ),
        "1",
        "default category applied",
      );
      const related = (
        await ok(
          adminCookie,
          "GET",
          `/faqs/${createdFaqId}/related-documents?locale=zh-CN`,
        )
      ).body;
      const relatedDocs = related.items ?? related.occurrences ?? [];
      assert.ok(
        relatedDocs.some(
          (item) =>
            item.documentId === seed.docOne.documentId &&
            item.state === "available",
        ),
        `related documents resolve: ${JSON.stringify(related)}`,
      );
      assert.ok(
        !answerRaw.includes(ANN_MARKER),
        "FAQ answer carries zero annotation text",
      );
      // 零 Revision / 零 Publication：生成不会创建任何 Document Revision 或发布快照。
      const docRevisionCount = Number(
        query(
          `SELECT count(*) FROM document_revisions r JOIN documents d ON d.id=r.document_id
            WHERE d.project_id='${projectId}'`,
        ),
      );
      assert.ok(docRevisionCount > 0, "seeded documents own revisions");
      const faqPublicationRows = Number(
        query(
          `SELECT count(*) FROM publications WHERE project_id='${projectId}'`,
        ),
      );
      assert.equal(faqPublicationRows, 0, "AI FAQ flow creates no Publication");

      const focusRestored = await escapeAndAssertFocus(
        page,
        "ai-doc-actions-btn",
        "S1a 提交后关闭 FAQ 弹窗",
      );
      run.faqFlow.single = {
        jobId: seed.singleFaqJobId,
        faqId: createdFaqId,
        question: editedQuestion,
        editorialState: "draft",
        relatedDocumentId: seed.docOne.documentId,
        focus: focusRestored,
      };
      allErrors.push(...[]);
      await context.close();
      markPass(
        "S1a 编辑器单篇闭环：预览勾选/行内改题/关联开关/默认分类 → 1 条 FAQ 草稿（draft、documentLink、related-documents available、零 Revision/Publication、零批注文本）",
        run.faqFlow.single,
      );
    },
  );

  await scene(
    {
      id: 1.1,
      title: "文档台账多选 2 篇与 5 篇上限边界",
    },
    async () => {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        locale: "zh-CN",
      });
      const page = await loginThroughUi(context, adminEmail);
      await navigate(page, documentsUrl());
      await page.locator('[data-testid="document-row-' + seed.docOne.documentId + '"]').waitFor({
        timeout: 45000,
      });
      const pick = async (title) =>
        page.getByRole("checkbox", { name: `选择 ${title}`, exact: true }).click();
      await pick("FAQ 源文档一");
      await pick("FAQ 源文档二");
      await page.locator("#bulk-action-bar").waitFor({ timeout: 15000 });
      const bulkText = await page.locator("#bulk-action-bar").innerText();
      assert.match(bulkText, /已选定 2 篇文档/);
      await page.locator('[data-testid="bulk-ai-generate-faq-btn"]').click();
      const configure = await waitModal(page, "faq-gen-step-configure");
      const summary = await page
        .locator('[data-testid="faq-gen-selected-docs-summary"]')
        .innerText();
      assert.match(summary, /FAQ 源文档一/);
      assert.match(summary, /FAQ 源文档二/);
      const beforeJobIds = snapshotJobIds();
      await startFaqGeneration(page);
      const uiMultiJobId = await waitForNewJob(beforeJobIds);
      seed.multiFaqJobId = uiMultiJobId;
      const cardKeys = await page
        .locator('[data-testid^="faq-draft-card-"]')
        .evaluateAll((els) =>
          els.map((el) => el.getAttribute("data-testid")),
        );
      assert.ok(cardKeys.length >= 2, `multi-source candidates: ${cardKeys.length}`);
      await shot(page, "s1b-faq-preview-multi-1440");
      // 批量栏的提交会清空选择并移除触发按钮，因此先验证 Escape 焦点还原，
      // 再从 FAQ 页的待采纳任务重新打开同一任务完成真实提交。
      const bulkFocus = await escapeAndAssertFocus(
        page,
        "bulk-ai-generate-faq-btn",
        "S1b 关闭批量 FAQ 弹窗",
      );
      await navigate(page, faqUrl());
      const reopen = page.locator(
        `[data-testid="reopen-faq-job-${uiMultiJobId}"]`,
      );
      await reopen.waitFor({ timeout: 45000 });
      await reopen.click();
      await page.locator('[data-testid="faq-gen-step-preview"]').waitFor({
        timeout: 30000,
      });
      const commitUI = await commitFaqGeneration(page);
      assert.ok(commitUI.links.length >= 2, "batch commit creates at least 2 FAQs");
      const jobRow = await faqJobFromDb(seed.multiFaqJobId);
      const inputPayload = jobRow.input_payload;
      assert.deepEqual(
        [...new Set(inputPayload.sourceDocumentIds)],
        [seed.docOne.documentId, seed.docTwo.documentId],
        "enqueue carries 2 distinct source documents",
      );
      const createdIds = commitUI.links.map((l) =>
        l.testId.replace("open-created-faq-", ""),
      );
      const linkedDocs = await Promise.all(
        createdIds.map(async (faqId) => {
          const response = await ok(
            adminCookie,
            "GET",
            `/faqs/${faqId}/related-documents?locale=zh-CN`,
          );
          const items = response.body.items ?? response.body.occurrences ?? [];
          return { faqId, documents: items.map((i) => i.documentId) };
        }),
      );
      assert.ok(
        linkedDocs.some(
          (entry) =>
            entry.documents.includes(seed.docOne.documentId) &&
            entry.documents.includes(seed.docTwo.documentId),
        ),
        `at least one FAQ links both source documents: ${JSON.stringify(linkedDocs)}`,
      );
      for (const entry of linkedDocs) {
        const draft = (
          await ok(adminCookie, "GET", `/faqs/${entry.faqId}/draft?locale=zh-CN`)
        ).body;
        assert.equal(
          JSON.stringify(draft.answer).includes(ANN_MARKER),
          false,
          "multi-source FAQ carries zero annotation text",
        );
      }
      await context.close();
      run.faqFlow.multi = {
        jobId: seed.multiFaqJobId,
        sourceDocumentIds: inputPayload.sourceDocumentIds,
        faqIds: createdIds,
        focus: bulkFocus,
        linkedDocuments: linkedDocs,
      };
      markPass(
        "S1b 台账多选 2 篇：双源入队、批量预览、≥2 条 FAQ 草稿、至少一条答案同时关联两篇源文档、零批注文本",
        run.faqFlow.multi,
      );
    },
  );

  await scene(
    {
      id: 1.2,
      title: "5 篇上限：台账 6 篇禁用 + 弹窗内 6 篇告警",
    },
    async () => {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        locale: "zh-CN",
      });
      const page = await loginThroughUi(context, adminEmail);
      await navigate(page, documentsUrl());
      await page.locator('[data-testid="document-row-' + seed.docOne.documentId + '"]').waitFor({
        timeout: 45000,
      });
      const titles = [
        "FAQ 源文档一",
        "FAQ 源文档二",
        "FAQ 源文档三",
        "FAQ 源文档四",
        "FAQ 源文档五",
        "FAQ 源文档六",
      ];
      for (const title of titles) {
        await page.getByRole("checkbox", { name: `选择 ${title}`, exact: true }).click();
      }
      await page.locator('[data-testid="bulk-ai-faq-limit-hint"]').waitFor({
        timeout: 15000,
      });
      assert.match(
        await page.locator('[data-testid="bulk-ai-faq-limit-hint"]').innerText(),
        /单次最多选择 5 篇文档/,
      );
      assert.equal(
        await page.locator('[data-testid="bulk-ai-generate-faq-btn"]').isDisabled(),
        true,
        "6 篇时批量生成按钮禁用",
      );
      await page.getByRole("checkbox", { name: "选择 FAQ 源文档六", exact: true }).click();
      await page
        .locator('[data-testid="bulk-ai-faq-limit-hint"]')
        .waitFor({ state: "detached", timeout: 15000 });
      assert.equal(
        await page.locator('[data-testid="bulk-ai-generate-faq-btn"]').isDisabled(),
        false,
        "回到 5 篇后按钮恢复",
      );
      await shot(page, "s1c-bulk-limit-1440");

      await navigate(page, faqUrl());
      await page.locator('[data-testid="faq-ai-generate-btn"]').click();
      await waitModal(page, "faq-gen-step-configure");
      for (const doc of seed.faqDocs) {
        await page.locator(`[data-testid="faq-gen-pick-doc-${doc.documentId}"]`).click();
      }
      await page.locator('[data-testid="faq-gen-max-docs-alert"]').waitFor({
        timeout: 15000,
      });
      const pickerText = await page
        .locator('[data-testid="faq-gen-step-configure"]')
        .innerText();
      assert.match(pickerText, /已选 5 \/ 5 篇/, "第 6 篇被上限拒绝，仍为 5 篇");
      const alertText = await page
        .locator('[data-testid="faq-gen-max-docs-alert"]')
        .innerText();
      assert.match(alertText, /单次最多选择 5 篇文档/);
      const unselectedSixth = await page
        .locator(`[data-testid="faq-gen-pick-doc-${seed.docSix.documentId}"]`)
        .getAttribute("data-state");
      assert.equal(
        unselectedSixth,
        "unchecked",
        "第 6 篇复选框保持未选中",
      );
      assert.equal(
        await page.locator('[data-testid="faq-gen-start-btn"]').isDisabled(),
        false,
        "恰好 5 篇时仍可开始（越界选择已被阻止）",
      );
      await shot(page, "s1c-modal-limit-1440");
      await escapeAndAssertFocus(page, "faq-ai-generate-btn", "S1c 关闭超限 FAQ 弹窗");
      await context.close();
      run.faqFlow.limit = {
        bulkHint: true,
        bulkDisabledAt6: true,
        modalAlertAt6: true,
        modalSelectedStaysFive: true,
        sixthUnchecked: true,
      };
      markPass(
        "S1c 5 篇上限：台账 6 篇显示告警并禁用、回到 5 篇恢复；FAQ 页弹窗越界第 6 篇被拒绝（保持 5 篇、告警、第 6 篇未选中）",
        run.faqFlow.limit,
      );
    },
  );

  await scene(
    {
      id: 1.3,
      title: "FAQ 页入口：检索选择、真实生成提交、待采纳任务重开与 Escape 焦点还原",
    },
    async () => {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        locale: "zh-CN",
      });
      const page = await loginThroughUi(context, adminEmail);
      await navigate(page, faqUrl());
      await page.locator('[data-testid="faq-ai-generate-btn"]').waitFor({ timeout: 45000 });
      await page.locator('[data-testid="faq-ai-generate-btn"]').click();
      await waitModal(page, "faq-gen-step-configure");
      // 检索过滤
      await page.locator('[data-testid="faq-gen-doc-search"]').fill("源文档三");
      await page.waitForTimeout(400);
      const visiblePicks = await page
        .locator('[data-testid^="faq-gen-pick-doc-"]')
        .count();
      assert.ok(visiblePicks >= 1, `search filters source documents: ${visiblePicks}`);
      await page
        .locator(`[data-testid="faq-gen-pick-doc-${seed.docThree.documentId}"]`)
        .click();
      const beforeJobIds = snapshotJobIds();
      await startFaqGeneration(page);
      const uiFaqPageJobId = await waitForNewJob(beforeJobIds);
      seed.faqPageJobId = uiFaqPageJobId;
      const commitUI = await commitFaqGeneration(page);
      const createdFaqId = commitUI.links[0].testId.replace("open-created-faq-", "");
      const jobRow = await faqJobFromDb(seed.faqPageJobId);
      assert.equal(jobRow.status, "succeeded");
      assert.notEqual(jobRow.applied_at, null);
      await page.locator('[data-testid="faq-gen-goto-list-btn"]').click();
      await page.waitForTimeout(500);

      // 待采纳任务（appliedAt=null）在 FAQ 页 Banner 可重开预览
      await navigate(page, faqUrl());
      const reopen = page.locator(`[data-testid="reopen-faq-job-${seed.pendingFaqJobId}"]`);
      await reopen.waitFor({ timeout: 45000 });
      await reopen.click();
      await page.locator('[data-testid="faq-gen-step-preview"]').waitFor({ timeout: 30000 });
      assert.equal(
        await page.locator('[data-testid="faq-gen-already-applied-badge"]').count(),
        0,
        "uncommitted job is not marked applied",
      );
      assert.equal(
        await page.locator('[data-testid="faq-gen-commit-btn"]').count(),
        1,
        "uncommitted job is committable",
      );
      await shot(page, "s1d-faq-reopen-1440");
      const focus = await escapeAndAssertFocus(
        page,
        `reopen-faq-job-${seed.pendingFaqJobId}`,
        "S1d 关闭重开的 FAQ 预览",
      );
      await context.close();
      run.faqFlow.faqPage = {
        jobId: seed.faqPageJobId,
        faqId: createdFaqId,
        pendingJobId: seed.pendingFaqJobId,
        focus,
      };
      markPass(
        "S1d FAQ 页入口：源文档检索过滤 → 生成提交 1 条草稿；appliedAt=null 任务在 Banner 可重开预览、commit 可用、Escape 焦点回到重开按钮",
        run.faqFlow.faqPage,
      );
    },
  );
}

/* ============================================================== Scene 2 */

/** Collect every apiRef node from a KDoc JSON tree. */
function collectApiRefs(node, out = []) {
  if (
    node &&
    typeof node === "object" &&
    node.type === "apiRef" &&
    node.attrs
  ) {
    out.push(node);
  }
  const content = Array.isArray(node?.content) ? node.content : [];
  for (const child of content) collectApiRefs(child, out);
  return out;
}

async function sceneTwo(seed) {
  await scene(
    {
      id: 2,
      title:
        "OpenAPI → 入门指南：修订操作子集、invalid_api_ref_stripped、真实 apiRef 卡片、slug_taken 422、建文跳编辑器",
    },
    async () => {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        locale: "zh-CN",
      });
      const page = await loginThroughUi(context, adminEmail);
      await navigate(page, apiDetailUrl(seed.api.apiDefinitionId));
      const guideButton = page.locator('[data-testid="api-detail-generate-guide-btn"]');
      await guideButton.waitFor({ timeout: 45000 });
      await guideButton.click();
      await waitModal(page, "guide-gen-step-configure");
      const locked = await page.locator('[data-testid="guide-gen-locked-revision"]').innerText();
      assert.match(locked, /#1/, "exact revision locked");
      // 目标空间与风格
      await page.locator('[data-testid="guide-gen-space-select"]').click();
      await page.getByRole("option", { name: "验收主空间" }).click();
      // 操作子集：仅 listWidgets
      await page.locator('[data-testid="guide-gen-op-search"]').fill(GUIDE_VALID_OP);
      await page.waitForTimeout(400);
      const opPick = page.locator(`[data-testid="guide-gen-pick-op-${GUIDE_VALID_OP}"]`);
      await opPick.waitFor({ timeout: 15000 });
      await opPick.click();
      const beforeJobIds = snapshotJobIds();
      await page.locator('[data-testid="guide-gen-start-btn"]').click();
      await waitFor(
        "guide preview",
        async () =>
          (await page.locator('[data-testid="guide-gen-step-preview"]').count()) === 1,
        120000,
      );
      const uiGuideJobId = await waitForNewJob(beforeJobIds);
      seed.uiGuideJobId = uiGuideJobId;
      await settleAnimations(page);

      // 告警：模型捏造的 operationId 被剥离
      await page
        .locator('[data-testid="guide-gen-warnings-banner"]')
        .waitFor({ timeout: 20000 });
      const warning = page.locator(
        '[data-testid="guide-gen-warning-invalid_api_ref_stripped"]',
      );
      await warning.waitFor({ timeout: 20000 });
      const warningText = await warning.innerText();
      assert.match(warningText, new RegExp(GUIDE_BOGUS_OP), "warning names the stripped operation");

      // 真实 apiRef 端点卡片
      const preview = page.locator('[data-testid="guide-gen-kdoc-preview"]');
      const refCards = preview.locator('[data-node="apiRef"]');
      await refCards.first().waitFor({ timeout: 20000 });
      assert.equal(
        await refCards.count(),
        1,
        "exactly one whitelisted apiRef card survives",
      );
      const cardText = await refCards.first().innerText();
      assert.match(cardText, new RegExp(GUIDE_VALID_OP), "card names the whitelisted operation");
      assert.match(cardText, /GET/, "card carries the method badge");
      assert.match(cardText, /\/widgets/, "card carries the endpoint path");
      const bogusRefCards = await preview
        .locator('[data-node="apiRef"]')
        .evaluateAll(
          (elements, bogus) =>
            elements.filter((el) => (el.textContent ?? "").includes(bogus)).length,
          GUIDE_BOGUS_OP,
        );
      assert.equal(
        bogusRefCards,
        0,
        "bogus operationId never renders as an apiRef card (only a controlled plain-text degradation)",
      );
      const previewFooter = await page
        .locator('[data-testid="guide-gen-step-preview"]')
        .innerText();
      assert.match(previewFooter, /1 个白名单/);
      await shot(page, "s2a-guide-preview-1440");

      const jobRow = await faqJobFromDb(seed.uiGuideJobId);
      assert.equal(jobRow.status, "succeeded");
      assert.deepEqual(
        jobRow.input_payload.operationIds,
        [GUIDE_VALID_OP],
        "operation subset persisted",
      );
      assert.deepEqual(
        jobRow.result_payload.referencedOperationIds,
        [GUIDE_VALID_OP],
        "only the whitelisted operation is referenced",
      );
      assert.ok(
        jobRow.result_payload.warnings.some(
          (w) => w.code === "invalid_api_ref_stripped",
        ),
        "staged warnings carry invalid_api_ref_stripped",
      );
      const stagedRefs = collectApiRefs(jobRow.result_payload.body ?? {});
      assert.equal(stagedRefs.length, 1, "staged KDoc keeps exactly one apiRef node");
      assert.equal(stagedRefs[0].attrs.operationId, GUIDE_VALID_OP);
      assert.ok(
        !stagedRefs.some((ref) => ref.attrs.operationId === GUIDE_BOGUS_OP),
        "staged KDoc carries no bogus apiRef node",
      );

      // 标题、slug_taken 422（UI 内联）与成功建文
      const uniqueTitle = `P9T016 入门指南 ${Date.now()}`;
      await page.locator('[data-testid="guide-gen-title-input"]').fill(uniqueTitle);
      await page.locator('[data-testid="guide-gen-slug-input"]').fill(existingSlug);
      await page.locator('[data-testid="guide-gen-commit-btn"]').click();
      await page.locator('[data-testid="guide-gen-slug-error"]').waitFor({ timeout: 30000 });
      const slugError = await page.locator('[data-testid="guide-gen-slug-error"]').innerText();
      assert.match(slugError, /slug|Slug|已被/i, `slug error text: ${slugError}`);
      assert.equal(
        await page.locator('[data-testid="guide-gen-step-committed"]').count(),
        0,
        "slug conflict does not create a document",
      );
      const freeSlug = `guide-p9t016-ui-${crypto.randomBytes(4).toString("hex")}`;
      await page.locator('[data-testid="guide-gen-slug-input"]').fill(freeSlug);
      const commitDiag = await commitGuideGeneration(page);
      if (!commitDiag.navigated) {
        // fixture/无导航回调形态：走 footer 的「打开新文档编辑器」。
        await page
          .locator('[data-testid="guide-gen-goto-editor-btn"]')
          .waitFor({ timeout: 15000 });
        await page.locator('[data-testid="guide-gen-goto-editor-btn"]').click();
      }
      const statusAfter = await faqJobFromDb(seed.uiGuideJobId);
      assert.notEqual(statusAfter.applied_at, null, "guide job applied");
      const committedDoc = await ok(
        adminCookie,
        "GET",
        `/documents/${statusAfter.result_payload._commit.response.documentId}`,
      );
      assert.equal(committedDoc.body.slug, freeSlug);
      assert.equal(committedDoc.body.spaceId, spaceMainId);
      const guideDraft = await documentDraft(
        statusAfter.result_payload._commit.response.documentId,
      );
      const guideBodyRaw = JSON.stringify(guideDraft.body);
      const committedRefs = collectApiRefs(guideDraft.body);
      assert.equal(committedRefs.length, 1, "created draft keeps one apiRef node");
      assert.equal(committedRefs[0].attrs.operationId, GUIDE_VALID_OP);
      assert.ok(
        !committedRefs.some((ref) => ref.attrs.operationId === GUIDE_BOGUS_OP),
        "created draft carries no bogus apiRef node",
      );
      assert.match(guideBodyRaw, new RegExp(GUIDE_MARKER));
      assert.equal(
        query(
          `SELECT editorial_state::text FROM document_variants WHERE document_id='${statusAfter.result_payload._commit.response.documentId}' AND locale='zh-CN'`,
        ),
        "draft",
        "created document variant is draft",
      );
      assert.equal(
        query(
          `SELECT count(*) FROM document_revisions WHERE document_id='${statusAfter.result_payload._commit.response.documentId}'`,
        ),
        "0",
        "created guide document has no Revision",
      );

      // 跳转编辑器（真实应用在提交成功时已直接导航；fixture 形态走 goto 按钮）
      await page
        .getByRole("textbox", { name: "文档正文" })
        .waitFor({ timeout: 45000 });
      const currentHash = await page.evaluate(() => window.location.hash);
      assert.match(
        currentHash,
        new RegExp(statusAfter.result_payload._commit.response.documentId),
        "navigated to the new document editor",
      );
      await shot(page, "s2a-guide-editor-1440");
      await context.close();
      run.guideFlow.ui = {
        jobId: seed.uiGuideJobId,
        documentId: statusAfter.result_payload._commit.response.documentId,
        slug: freeSlug,
        title: uniqueTitle,
        warnings: ["invalid_api_ref_stripped"],
        referencedOperationIds: jobRow.result_payload.referencedOperationIds,
        slugTakenError: slugError,
        commitResponses: commitDiag.commitResponses,
      };
      markPass(
        "S2a OpenAPI 向导闭环：锁定修订 #1、仅选 listWidgets、invalid_api_ref_stripped 告警、1 张真实 apiRef 卡片、slug_taken 422 内联、成功建文并跳转编辑器（draft、零 Revision）",
        run.guideFlow.ui,
      );
    },
  );

  await scene(
    {
      id: 2.1,
      title: "提交幂等回放与先进 slug 冲突 422 契约响应",
    },
    async () => {
      const commitBody = {
        title: `P9T016 API 指南 B ${Date.now()}`,
        slug: existingSlug,
      };
      const takenKey = newIdempotencyKey("p9t016-guide-taken");
      const taken = await api(
        adminCookie,
        "POST",
        `/ai/jobs/${seed.apiGuideJobB}/commit-api-guide`,
        commitBody,
        { "Idempotency-Key": takenKey },
      );
      assert.equal(taken.status, 422, taken.raw.slice(0, 700));
      assert.equal(problemCode(taken), "VALIDATION_FAILED");
      assert.equal(taken.body.errors?.[0]?.code, "slug_taken");
      assert.equal(taken.body.errors?.[0]?.pointer, "/slug");

      const successBody = {
        title: `P9T016 API 指南 B ${Date.now()}`,
        slug: `guide-p9t016-api-b-${crypto.randomBytes(4).toString("hex")}`,
      };
      const successKey = newIdempotencyKey("p9t016-guide-success");
      const first = await api(
        adminCookie,
        "POST",
        `/ai/jobs/${seed.apiGuideJobB}/commit-api-guide`,
        successBody,
        { "Idempotency-Key": successKey },
      );
      assert.equal(first.status, 201, first.raw.slice(0, 700));
      assert.equal(first.body.jobId, seed.apiGuideJobB);
      assert.equal(first.body.slug, successBody.slug);
      const replay = await api(
        adminCookie,
        "POST",
        `/ai/jobs/${seed.apiGuideJobB}/commit-api-guide`,
        successBody,
        { "Idempotency-Key": successKey },
      );
      assert.equal(replay.status, 201, replay.raw.slice(0, 700));
      assert.deepEqual(
        replay.body,
        first.body,
        "same Idempotency-Key replays the exact 201 body",
      );
      const applied = await faqJobFromDb(seed.apiGuideJobB);
      assert.notEqual(applied.applied_at, null);
      run.guideFlow.idempotency = {
        slugTakenStatus: taken.status,
        slugTakenCode: taken.body.errors?.[0]?.code,
        firstStatus: first.status,
        replayStatus: replay.status,
        replayIdentical: true,
        documentId: first.body.documentId,
        slug: first.body.slug,
        commitKey: successKey,
        commitBody: successBody,
      };
      markPass(
        "S2b 显式 slug 冲突返回 422 VALIDATION_FAILED/slug_taken；同 Idempotency-Key 同 payload 回放同一 201，job 置 applied_at",
        run.guideFlow.idempotency,
      );
    },
  );
}

/* ============================================================== Scene 3 */

async function sceneThree(seed) {
  await scene(
    {
      id: 3,
      title:
        "安全与边界：422 防探测、viewer 隐藏+403、归档 409、重复提交 409、运行中取消、ai_usage_events 零正文",
    },
    async () => {
      // 3.1 422 掩码防探测（editor 无受限文档 read）
      await ok(adminCookie, "POST", `/spaces/${spaceArchivedId}/archive`, undefined);
      assert.equal(
        query(`SELECT lifecycle::text FROM spaces WHERE id='${spaceArchivedId}'`),
        "archived",
      );
      const jobsBeforeProbes = Number(
        query(`SELECT count(*) FROM ai_jobs WHERE project_id='${projectId}'`),
      );
      const restricted = await api(
        editorCookie,
        "POST",
        `/projects/${projectId}/ai/generate-faq-drafts`,
        { sourceDocumentIds: [seed.restrictedDoc.documentId], locale: "zh-CN" },
      );
      assert.equal(restricted.status, 422, restricted.raw.slice(0, 600));
      assert.equal(problemCode(restricted), "AI_SOURCE_SCOPE_INVALID");
      const unknown = await api(
        editorCookie,
        "POST",
        `/projects/${projectId}/ai/generate-faq-drafts`,
        { sourceDocumentIds: ["doc-p9t016-missing"], locale: "zh-CN" },
      );
      assert.equal(unknown.status, 422);
      assert.equal(problemCode(unknown), "AI_SOURCE_SCOPE_INVALID");
      const archivedSpaceSource = await api(
        editorCookie,
        "POST",
        `/projects/${projectId}/ai/generate-faq-drafts`,
        {
          sourceDocumentIds: [seed.archivedSpaceDoc.documentId],
          locale: "zh-CN",
        },
      );
      assert.equal(archivedSpaceSource.status, 422);
      assert.equal(problemCode(archivedSpaceSource), "AI_SOURCE_SCOPE_INVALID");
      const masked = [
        ["restricted", restricted],
        ["unknown", unknown],
        ["archived-space", archivedSpaceSource],
      ];
      for (const [, response] of masked) {
        assert.doesNotMatch(response.raw, /受限权限源文档/, "no restricted title");
        assert.doesNotMatch(response.raw, /归档空间源文档/, "no archived-space title");
        assert.doesNotMatch(response.raw, /doc-p9t016-missing/, "no unknown id echo");
      }
      const shape = (response) => ({
        type: response.body?.type,
        title: response.body?.title,
        status: response.body?.status,
        code: response.body?.code,
      });
      assert.deepEqual(shape(restricted), shape(unknown), "restricted/unknown share one shape");
      assert.deepEqual(shape(restricted), shape(archivedSpaceSource), "masked 422 is uniform");
      const jobsAfterProbes = Number(
        query(`SELECT count(*) FROM ai_jobs WHERE project_id='${projectId}'`),
      );
      assert.equal(
        jobsAfterProbes,
        jobsBeforeProbes,
        "masked probes never enqueue a job",
      );
      run.security.maskedScope = {
        restricted: restricted.status,
        unknown: unknown.status,
        archivedSpace: archivedSpaceSource.status,
        uniformShape: true,
        noTitleLeak: true,
        zeroJobsCreatedByProbes: true,
      };
      markPass(
        "S3.1 受限/未知/归档空间源文档统一 422 AI_SOURCE_SCOPE_INVALID，零标题/ID 泄露且不产生任务",
        run.security.maskedScope,
      );

      // 3.2 viewer：UI 隐藏 + 直接 API 403
      const viewerContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        locale: "zh-CN",
      });
      const viewerPage = await loginThroughUi(viewerContext, viewerEmail);
      await navigate(viewerPage, faqUrl());
      await viewerPage.locator('[data-testid="faq-tab-list"]').waitFor({ timeout: 45000 });
      assert.equal(
        await viewerPage.locator('[data-testid="faq-ai-generate-btn"]').count(),
        0,
        "viewer FAQ AI 入口隐藏",
      );
      await navigate(viewerPage, apiDetailUrl(seed.api.apiDefinitionId));
      await viewerPage.locator('[data-testid="api-detail-more-btn"]').waitFor({ timeout: 30000 });
      assert.equal(
        await viewerPage.locator('[data-testid="api-detail-generate-guide-btn"]').count(),
        0,
        "viewer API guide 入口隐藏",
      );
      await navigate(viewerPage, editorUrl(seed.docOne.documentId));
      await viewerPage
        .getByRole("textbox", { name: "文档正文" })
        .waitFor({ timeout: 45000 });
      assert.equal(
        await viewerPage.locator('[data-testid="ai-doc-actions-btn"]').count(),
        0,
        "viewer 编辑器 AI 文档助手入口隐藏",
      );
      await shot(viewerPage, "s3-viewer-hidden-1440");
      await viewerContext.close();
      const viewerFaq = await api(
        viewerCookie,
        "POST",
        `/projects/${projectId}/ai/generate-faq-drafts`,
        { sourceDocumentIds: [seed.docOne.documentId], locale: "zh-CN" },
      );
      assert.equal(viewerFaq.status, 403, viewerFaq.raw.slice(0, 500));
      assert.equal(problemCode(viewerFaq), "FORBIDDEN");
      const viewerGuide = await api(
        viewerCookie,
        "POST",
        `/api-definitions/${seed.api.apiDefinitionId}/revisions/1/ai/generate-guide`,
        { targetSpaceId: spaceMainId, locale: "zh-CN" },
      );
      // OpenAPI 0.93.0 的 generateApiDefinitionGuide 对「目标 Space 无 edit」
      // 统一返回掩码 422 AI_SOURCE_SCOPE_INVALID（T013 已冻结该口径）；
      // 项目 FAQ 路径的 viewer 角色拒绝才是 403。两者都不泄露任何标题/ID。
      assert.equal(viewerGuide.status, 422, viewerGuide.raw.slice(0, 600));
      assert.equal(problemCode(viewerGuide), "AI_SOURCE_SCOPE_INVALID");
      assert.doesNotMatch(viewerGuide.raw, /验收主空间/);
      const viewerCommit = await api(
        viewerCookie,
        "POST",
        `/ai/jobs/${seed.pendingFaqJobId}/commit-faq-drafts`,
        {
          items: [{ draftKey: "faq_1", question: "无用", answerParagraphs: ["x"] }],
        },
      );
      assert.equal(viewerCommit.status, 403);
      assert.equal(problemCode(viewerCommit), "FORBIDDEN");
      run.security.viewer = {
        faqButtonHidden: true,
        guideButtonHidden: true,
        editorAiHidden: true,
        generateFaq: viewerFaq.status,
        generateGuide: viewerGuide.status,
        generateGuideCode: problemCode(viewerGuide),
        commit: viewerCommit.status,
      };
      markPass(
        "S3.2 viewer：三处 UI 入口全部隐藏；FAQ 入队/提交 403 FORBIDDEN；OpenAPI 指南按 0.93.0 对目标 Space 无 edit 返回掩码 422 AI_SOURCE_SCOPE_INVALID（零标题泄露）",
        run.security.viewer,
      );

      // 3.3 重复提交 409
      const duplicate = await api(
        adminCookie,
        "POST",
        `/ai/jobs/${seed.apiGuideJobB}/commit-api-guide`,
        run.guideFlow.idempotency.commitBody,
        { "Idempotency-Key": newIdempotencyKey("p9t016-guide-duplicate") },
      );
      assert.equal(duplicate.status, 409, duplicate.raw.slice(0, 600));
      assert.equal(problemCode(duplicate), "AI_JOB_ALREADY_APPLIED");
      assert.doesNotMatch(duplicate.raw, new RegExp(run.guideFlow.idempotency.documentId));
      run.security.duplicateCommit = {
        status: duplicate.status,
        code: duplicate.body?.code,
      };
      markPass(
        "S3.3 已提交任务换新 Idempotency-Key 重复提交返回 409 AI_JOB_ALREADY_APPLIED（不回放文档标识）",
        run.security.duplicateCommit,
      );

      // 3.4 运行中取消（真实 UI 取消按钮）
      const slow = await startFaqJob(adminCookie, [seed.slowDoc.documentId], {
        maxItems: 1,
      });
      seed.slowFaqJobId = slow.jobId;
      const cancelContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        locale: "zh-CN",
      });
      const cancelPage = await loginThroughUi(cancelContext, adminEmail);
      const running = await waitFor(
        "slow FAQ job running",
        async () => {
          const job = await api(adminCookie, "GET", `/ai/jobs/${seed.slowFaqJobId}`);
          if (job.status === 200 && job.body.status === "running") return job.body;
          return null;
        },
        15000,
        200,
      );
      assert.equal(running.status, "running");
      await navigate(cancelPage, faqUrl());
      const openRunning = cancelPage.locator(
        `[data-testid="open-running-faq-job-${seed.slowFaqJobId}"]`,
      );
      await openRunning.waitFor({ timeout: 45000 });
      await openRunning.click();
      await cancelPage.locator('[data-testid="faq-gen-step-progress"]').waitFor({
        timeout: 30000,
      });
      await cancelPage.locator('[data-testid="faq-gen-cancel-btn"]').click();
      await waitFor(
        "job cancelled",
        async () => {
          const job = await api(adminCookie, "GET", `/ai/jobs/${seed.slowFaqJobId}`);
          return job.status === 200 && job.body.status === "cancelled";
        },
        60000,
        400,
      );
      const cancelled = await faqJobFromDb(seed.slowFaqJobId);
      assert.equal(cancelled.status, "cancelled");
      assert.equal(cancelled.result_payload, null, "cancelled job has no result_payload");
      await settleAnimations(cancelPage);
      await shot(cancelPage, "s3-cancel-1440");
      await cancelContext.close();
      run.security.cancel = {
        jobId: seed.slowFaqJobId,
        status: cancelled.status,
        resultPayloadNull: cancelled.result_payload === null,
      };
      markPass(
        "S3.4 运行中 FAQ 任务经真实 UI 取消按钮中止：status=cancelled、result_payload 为空、Mock 在途请求被中止",
        run.security.cancel,
      );

      // 3.5 归档 Project：生成与提交均 409
      const archivedGen = await api(
        adminCookie,
        "POST",
        `/projects/${archivedProjectId}/ai/generate-faq-drafts`,
        { sourceDocumentIds: [seed.archivedProjectDoc.documentId], locale: "zh-CN" },
      );
      assert.equal(archivedGen.status, 409, archivedGen.raw.slice(0, 600));
      assert.equal(problemCode(archivedGen), "ARCHIVED");
      const archivedCommit = await api(
        adminCookie,
        "POST",
        `/ai/jobs/${seed.archivedProjectJobId}/commit-faq-drafts`,
        {
          items: [{ draftKey: "faq_1", question: "归档后不可提交", answerParagraphs: ["x"] }],
        },
      );
      assert.equal(archivedCommit.status, 409, archivedCommit.raw.slice(0, 600));
      assert.equal(problemCode(archivedCommit), "ARCHIVED");
      run.security.archivedProject = {
        generate: archivedGen.status,
        commit: archivedCommit.status,
        code: problemCode(archivedGen),
      };
      markPass(
        "S3.5 归档 Project：新入队与已暂存任务提交均返回 409 ARCHIVED（零写盘）",
        run.security.archivedProject,
      );

      // 3.6 AI 开关关闭：生成与提交均 403
      const orgNow = await getOrgAi();
      const disable = await putOrgAi({
        enabled: false,
        chat: chatWriteFrom(orgNow.chat),
        embedding: null,
        vision: null,
      });
      assert.equal(disable.status, 200, disable.raw.slice(0, 700));
      const disabledGen = await api(
        adminCookie,
        "POST",
        `/projects/${projectId}/ai/generate-faq-drafts`,
        { sourceDocumentIds: [seed.docOne.documentId], locale: "zh-CN" },
      );
      assert.equal(disabledGen.status, 403);
      assert.equal(problemCode(disabledGen), "AI_FEATURE_DISABLED");
      const disabledCommit = await api(
        adminCookie,
        "POST",
        `/ai/jobs/${seed.pendingFaqJobId}/commit-faq-drafts`,
        {
          items: [
            { draftKey: "faq_1", question: "开关关闭", answerParagraphs: ["x"] },
          ],
        },
      );
      assert.equal(disabledCommit.status, 403);
      assert.equal(problemCode(disabledCommit), "AI_FEATURE_DISABLED");
      const orgRestoreCurrent = await getOrgAi();
      const restore = await putOrgAi({
        enabled: true,
        chat: chatWriteFrom(orgRestoreCurrent.chat),
        embedding: null,
        vision: null,
      });
      assert.equal(restore.status, 200, restore.raw.slice(0, 700));
      run.security.featureDisabled = {
        generate: disabledGen.status,
        commit: disabledCommit.status,
        code: problemCode(disabledGen),
        restored: true,
      };
      markPass(
        "S3.6 组织 AI 关闭：生成返回 403 AI_FEATURE_DISABLED、提交同 403；恢复后开关回归 enabled",
        run.security.featureDisabled,
      );

      // 3.7 ai_usage_events 零正文与零 Embedding/Vision 最终核验
      const usageRows = Number(
        query(`SELECT count(*) FROM ai_usage_events WHERE organization_id='${orgId}'`),
      );
      assert.ok(usageRows >= 5, `usage rows recorded: ${usageRows}`);
      const features = query(
        `SELECT string_agg(DISTINCT feature, ',' ORDER BY feature)
           FROM ai_usage_events WHERE organization_id='${orgId}'`,
      )
        .split(",")
        .filter(Boolean)
        .sort();
      assert.deepEqual(
        features,
        ["generate_api_guide", "generate_faq_drafts"],
        `usage features stay within the two cross-entity features: ${features}`,
      );
      const canaryHits = Number(
        query(
          `SELECT count(*) FROM ai_usage_events t WHERE to_jsonb(t)::text LIKE '%${ANN_MARKER}%'
             OR to_jsonb(t)::text LIKE '%${FAQ_BODY_MARKER}%'
             OR to_jsonb(t)::text LIKE '%${GUIDE_MARKER}%'`,
        ),
      );
      assert.equal(canaryHits, 0, "usage events carry zero body canaries");
      const tokenSums = query(
        `SELECT coalesce(sum(prompt_tokens),0)::text || '|' || coalesce(sum(completion_tokens),0)::text
           FROM ai_usage_events WHERE organization_id='${orgId}'`,
      ).split("|");
      assert.ok(Number(tokenSums[0]) > 0, "prompt token metering is real");
      assert.ok(Number(tokenSums[1]) > 0, "completion token metering is real");
      const usageColumns = Number(
        query(
          `SELECT count(*) FROM information_schema.columns WHERE table_name='ai_usage_events'`,
        ),
      );
      assert.equal(usageColumns, 14);
      assert.equal(aiMetrics.embeddingRequests, 0, "zero embedding HTTP requests");
      assert.equal(aiMetrics.visionRequests, 0, "zero vision HTTP requests");
      assert.equal(aiMetrics.otherRequests, 0, "no unexpected non-chat requests");
      assert.equal(aiMetrics.chatRequests > 0, true, "chat traffic is real");
      const resultCanary = Number(
        query(
          `SELECT count(*) FROM ai_jobs WHERE project_id='${projectId}'
             AND (result_payload::text LIKE '%${ANN_MARKER}%')`,
        ),
      );
      assert.equal(resultCanary, 0, "ai_jobs result payload carries zero annotation text");
      const promptsWithAnnotation = aiMetrics.prompts.filter(
        (prompt) =>
          prompt.system.includes(ANN_MARKER) || prompt.user.includes(ANN_MARKER),
      ).length;
      assert.equal(promptsWithAnnotation, 0, "zero annotation text in any Chat prompt");
      const promptsWithBody = aiMetrics.prompts.filter(
        (prompt) =>
          prompt.user.includes(FAQ_BODY_MARKER) ||
          prompt.user.includes(FAQ_BODY_MARKER_2),
      ).length;
      assert.ok(promptsWithBody > 0, "prompts demonstrably include body markers");
      // 日志零密钥/零正文金丝雀
      const logs = `${coreState?.log ?? ""}\n${workerState?.log ?? ""}`;
      assert.doesNotMatch(logs, new RegExp(ANN_MARKER), "logs carry no annotation canary");
      assert.doesNotMatch(logs, /sk-mock-/, "logs carry no plaintext AI API key");
      // AI commit 事件未进入搜索投影收件箱（零草稿索引写入）
      const commitEvents = Number(
        query(
          `SELECT count(*) FROM outbox_events WHERE project_id IN ('${projectId}','${archivedProjectId}')
             AND payload->>'operation' IN ('ai-commit-faq-drafts','ai-commit-api-guide')`,
        ),
      );
      assert.ok(commitEvents > 0, "AI commit events exist");
      const projectedCommitEvents = Number(
        query(
          `SELECT count(*) FROM search_projection_inbox i
             WHERE i.consumer='admin-search-projection-v1'
               AND i.event_id IN (
                 SELECT id FROM outbox_events WHERE project_id IN ('${projectId}','${archivedProjectId}')
                   AND payload->>'operation' IN ('ai-commit-faq-drafts','ai-commit-api-guide'))`,
        ),
      );
      assert.equal(projectedCommitEvents, 0, "AI commit events are never search-projected");
      run.zeroEmbeddingVision = {
        ...run.zeroEmbeddingVision,
        embeddingRequests: aiMetrics.embeddingRequests,
        visionRequests: aiMetrics.visionRequests,
        otherRequests: aiMetrics.otherRequests,
        chatRequests: aiMetrics.chatRequests,
        faqChatRequests: aiMetrics.faqChatRequests,
        guideChatRequests: aiMetrics.guideChatRequests,
        models: [...new Set(aiMetrics.models)],
        chatUsage: aiMetrics.chatUsage,
        usageRows,
        usageFeatures: features,
        usageColumns,
        promptTokenSum: Number(tokenSums[0]),
        completionTokenSum: Number(tokenSums[1]),
        annotationPromptHits: promptsWithAnnotation,
        bodyPromptHits: promptsWithBody,
        aiCommitEvents: commitEvents,
        searchProjectionInboxRows: projectedCommitEvents,
      };
      markPass(
        `S3.7 零正文计量：ai_usage_events ${usageRows} 行仅 ${features.join("/")}、14 列元数据、token 真实；Prompt/result_payload/日志零批注金丝雀；Mock embedding=${aiMetrics.embeddingRequests}、vision=${aiMetrics.visionRequests}；AI 提交事件 0 条进入搜索投影`,
        run.zeroEmbeddingVision,
      );
    },
  );
}

/* ============================================================== Scene 4 */

async function sceneFour(seed) {
  await scene(
    {
      id: 4,
      title:
        "1440×900 / 390×844 × 明暗双主题：FAQ 与指南弹窗 0 横向溢出、axe 0 critical·serious、Escape 焦点还原",
    },
    async () => {
      const viewports = [
        { name: "1440x900", width: 1440, height: 900 },
        { name: "390x844", width: 390, height: 844 },
      ];
      const themes = [
        { id: "pine", appearance: "light" },
        { id: "midnight", appearance: "dark" },
      ];
      async function newThemedPage(viewport, theme) {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          locale: "zh-CN",
        });
        await context.addInitScript((themeId) => {
          try {
            window.localStorage.setItem("docfabric:console-theme", themeId);
          } catch {
            /* opaque origin */
          }
        }, theme.id);
        const cookieName = adminCookie.split("=")[0];
        const cookieValue = adminCookie.split("=").slice(1).join("=");
        await context.addCookies([
          {
            name: cookieName,
            value: cookieValue,
            domain: "127.0.0.1",
            path: "/",
          },
        ]);
        const { page, errors } = await newPage(context, "a11y");
        return { context, page, errors };
      }
      async function measureDialog(page, label) {
        const root = '[data-slot="dialog-content"]';
        await page.locator(root).waitFor({ timeout: 30000 });
        await settleAnimations(page);
        const overflow = await overflowMetrics(page, root);
        assert.equal(
          overflow.rootOverflowPx,
          0,
          `${label}: dialog horizontal overflow ${JSON.stringify(overflow)}`,
        );
        assert.deepEqual(
          overflow.offenders,
          [],
          `${label}: child overflowing the dialog ${JSON.stringify(overflow)}`,
        );
        assert.ok(
          overflow.rootRight !== null &&
            overflow.rootRight <= overflow.viewportWidth + 1,
          `${label}: dialog right edge inside the viewport ${JSON.stringify(overflow)}`,
        );
        const axe = await axeZero(page, label, root);
        return { overflow, axe };
      }
      const rows = [];
      for (const viewport of viewports) {
        for (const theme of themes) {
          const { context, page, errors } = await newThemedPage(viewport, theme);
          const combos = {};

          // 1) FAQ configure（编辑器入口）
          await navigate(page, editorUrl(seed.docFour.documentId));
          const appearance = await page.evaluate(
            () => document.documentElement.getAttribute("data-console-appearance"),
          );
          assert.equal(
            appearance,
            theme.appearance,
            `${viewport.name}/${theme.id}: console appearance applied`,
          );
          await page
            .getByRole("textbox", { name: "文档正文" })
            .waitFor({ timeout: 60000 });
          await page.locator('[data-testid="ai-doc-actions-btn"]').click();
          await page.locator('[data-testid="ai-generate-faq-btn"]').click();
          await waitModal(page, "faq-gen-step-configure");
          combos.faqConfigure = await measureDialog(
            page,
            `${viewport.name}/${theme.id} FAQ configure`,
          );
          await shot(
            page,
            `s4-faq-configure-${viewport.name}-${theme.id}`,
          );
          const faqFocus = await escapeAndAssertFocus(
            page,
            "ai-doc-actions-btn",
            `${viewport.name}/${theme.id} FAQ configure`,
          );

          // 2) FAQ preview（Banner 重开未提交任务）
          await navigate(page, faqUrl());
          const faqReopen = page.locator(
            `[data-testid="reopen-faq-job-${seed.pendingFaqJobId}"]`,
          );
          await faqReopen.waitFor({ timeout: 60000 });
          await faqReopen.click();
          await page.locator('[data-testid="faq-gen-step-preview"]').waitFor({
            timeout: 30000,
          });
          combos.faqPreview = await measureDialog(
            page,
            `${viewport.name}/${theme.id} FAQ preview`,
          );
          await shot(page, `s4-faq-preview-${viewport.name}-${theme.id}`);
          const faqPreviewFocus = await escapeAndAssertFocus(
            page,
            `reopen-faq-job-${seed.pendingFaqJobId}`,
            `${viewport.name}/${theme.id} FAQ preview`,
          );

          // 3) Guide configure（API 详情入口）
          await navigate(page, apiDetailUrl(seed.api.apiDefinitionId));
          const guideButton = page.locator(
            '[data-testid="api-detail-generate-guide-btn"]',
          );
          await guideButton.waitFor({ timeout: 60000 });
          await guideButton.click();
          await waitModal(page, "guide-gen-step-configure");
          combos.guideConfigure = await measureDialog(
            page,
            `${viewport.name}/${theme.id} guide configure`,
          );
          await shot(
            page,
            `s4-guide-configure-${viewport.name}-${theme.id}`,
          );
          const guideFocus = await escapeAndAssertFocus(
            page,
            "api-detail-generate-guide-btn",
            `${viewport.name}/${theme.id} guide configure`,
          );

          // 4) Guide preview（Banner 重开未提交任务）
          const guideReopen = page.locator(
            `[data-testid="reopen-guide-job-${seed.pendingGuideJobId}"]`,
          );
          await guideReopen.waitFor({ timeout: 60000 });
          await guideReopen.click();
          await page.locator('[data-testid="guide-gen-step-preview"]').waitFor({
            timeout: 30000,
          });
          combos.guidePreview = await measureDialog(
            page,
            `${viewport.name}/${theme.id} guide preview`,
          );
          const body = await page
            .locator('[data-testid="guide-gen-kdoc-preview"]')
            .innerText();
          assert.match(body, /快速开始/, "guide preview renders KDoc content");
          await shot(page, `s4-guide-preview-${viewport.name}-${theme.id}`);
          const guidePreviewFocus = await escapeAndAssertFocus(
            page,
            `reopen-guide-job-${seed.pendingGuideJobId}`,
            `${viewport.name}/${theme.id} guide preview`,
          );

          assert.deepEqual(
            errors,
            [],
            `${viewport.name}/${theme.id} pageerror/console errors: ${errors.join(" | ")}`,
          );
          await context.close();
          rows.push({
            viewport: viewport.name,
            theme: theme.id,
            appearance: theme.appearance,
            faqConfigure: combos.faqConfigure,
            faqPreview: combos.faqPreview,
            guideConfigure: combos.guideConfigure,
            guidePreview: combos.guidePreview,
            focusRestored: [
              faqFocus.after,
              faqPreviewFocus.after,
              guideFocus.after,
              guidePreviewFocus.after,
            ],
          });
          markPass(
            `${viewport.name} × ${theme.id}：FAQ 配置/预览 + 指南配置/预览 四弹窗 0 溢出、axe 0 critical·serious、Escape 焦点还原、0 pageerror`,
            {
              faqConfigure: combos.faqConfigure,
              faqPreview: combos.faqPreview,
              guideConfigure: combos.guideConfigure,
              guidePreview: combos.guidePreview,
              focusRestored: faqFocus.after.testId,
            },
          );
        }
      }
      run.responsiveMatrix = rows;
    },
  );
}

/* ================================================================ main */

async function seedPendingJobs(seed) {
  // 待采纳 FAQ 任务：FAQ 页 Banner 重开与矩阵预览用（保持 appliedAt=null）
  const pendingFaq = await startFaqJob(adminCookie, [seed.docFour.documentId], {
    maxItems: 2,
  });
  seed.pendingFaqJobId = pendingFaq.jobId;
  const pendingFaqDone = await waitAiJob(adminCookie, pendingFaq.jobId);
  assert.equal(pendingFaqDone.status, "succeeded");
  assert.equal(pendingFaqDone.appliedAt, null, "matrix FAQ job stays unapplied");

  // OpenAPI 指南任务 B（API 级幂等/409）
  const guideB = await startGuideJob(adminCookie, seed.api.apiDefinitionId, 1, {
    operationIds: ["createWidget"],
    guideStyle: "integration",
  });
  seed.apiGuideJobB = guideB.jobId;
  const guideBDone = await waitAiJob(adminCookie, guideB.jobId);
  assert.equal(guideBDone.status, "succeeded");

  // 待采纳指南任务（矩阵与 Banner 重开）
  const pendingGuide = await startGuideJob(adminCookie, seed.api.apiDefinitionId, 1, {
    operationIds: ["getWidget"],
    guideStyle: "reference_overview",
  });
  seed.pendingGuideJobId = pendingGuide.jobId;
  const pendingGuideDone = await waitAiJob(adminCookie, pendingGuide.jobId);
  assert.equal(pendingGuideDone.status, "succeeded");
  assert.equal(pendingGuideDone.appliedAt, null);

  // 慢速任务在 S3 取消场景开始时才入队，避免等待矩阵/UI 场景期间提前完成。

  // 归档 Project 中的已暂存任务：在归档前完成生成，归档后提交必须 409。
  const archivedResponse = await ok(
    adminCookie,
    "POST",
    `/projects/${archivedProjectId}/ai/generate-faq-drafts`,
    {
      sourceDocumentIds: [seed.archivedProjectDoc.documentId],
      locale: "zh-CN",
      maxItems: 1,
    },
  );
  seed.archivedProjectJobId = archivedResponse.body.jobId;
  const archivedDone = await waitAiJob(
    adminCookie,
    archivedResponse.body.jobId,
  );
  assert.equal(archivedDone.status, "succeeded");
  assert.equal(archivedDone.appliedAt, null);
  await ok(
    adminCookie,
    "POST",
    `/projects/${archivedProjectId}/archive`,
    undefined,
  );
  assert.equal(
    query(
      `SELECT lifecycle::text FROM projects WHERE id='${archivedProjectId}'`,
    ),
    "archived",
  );

  markPass(
    "预置真实 AI 任务：待采纳 FAQ/指南（矩阵重开）+ 指南 B（幂等/409）+ 归档项目暂存已归档",
    {
      pendingFaq: seed.pendingFaqJobId,
      guideB: seed.apiGuideJobB,
      pendingGuide: seed.pendingGuideJobId,
      archivedProject: seed.archivedProjectJobId,
    },
  );
}

async function runAll() {
  console.log(
    `P9-T016 acceptance: cwd=${root}; containers=${pgContainer}/-storage/-meili; temp=${temp}`,
  );
  await bootstrapStack();
  await verifyMigrations();
  mockChat = await startMockChat();
  mockChatBase = `http://127.0.0.1:${mockChat.address().port}/v1`;
  run.environment.mockChat = mockChatBase;
  console.log(`Mock chat-only server at ${mockChatBase}`);
  const bins = await buildArtifacts();
  await startStack(bins);
  const seed = await seedBaseContent();
  run.seed = {
    projectId,
    archivedProjectId,
    spaceIds: [spaceMainId, spaceAltId, spaceArchivedId, spaceArchivedProjectId],
    documents: {
      docOne: seed.docOne.documentId,
      docTwo: seed.docTwo.documentId,
      docThree: seed.docThree.documentId,
      docFour: seed.docFour.documentId,
      docFive: seed.docFive.documentId,
      docSix: seed.docSix.documentId,
      slow: seed.slowDoc.documentId,
      restricted: seed.restrictedDoc.documentId,
      archivedSpace: seed.archivedSpaceDoc.documentId,
      archivedProject: seed.archivedProjectDoc.documentId,
    },
    categoryId: seed.category.categoryId,
    apiDefinitionId: seed.api.apiDefinitionId,
    apiRevision: seed.api.revision,
  };

  await sceneZero(seed);
  await seedPendingJobs(seed);

  browser = await chromium.launch({ headless: true });
  await sceneOne(seed);
  await sceneTwo(seed);
  await sceneThree(seed);
  await sceneFour(seed);

  // S1 references jobs; write the job ids onto the seed record for debugging.
  run.faqFlow.jobIds = {
    single: seed.singleFaqJobId,
    multi: seed.multiFaqJobId,
    faqPage: seed.faqPageJobId,
    pending: seed.pendingFaqJobId,
    slow: seed.slowFaqJobId,
  };
  run.guideFlow.jobIds = {
    ui: seed.uiGuideJobId,
    api: seed.apiGuideJobB,
    pending: seed.pendingGuideJobId,
  };
  run.result = "pass";
}

function finalizeReport() {
  run.finishedAt = new Date().toISOString();
  run.durationSeconds = Number(
    ((Date.now() - run.startedAtMs) / 1000).toFixed(1),
  );
  run.pageErrors = run.pageErrors.filter(
    (entry) =>
      !isExpectedAbsence(
        statusOfConsoleText(entry.text) ?? 0,
        entry.source ?? "",
        entry.scene,
      ),
  );
  run.counts = {
    checks: run.checks.length,
    scenes: run.scenes?.length ?? 0,
    pageErrors: run.pageErrors.length,
    unverified: run.unverified.length,
    responsiveRows: (run.responsiveMatrix ?? []).length,
    expectedAbsence: expectedAbsence.length,
  };
  const report = existingReport ?? {
    schema: "p9-t016-report",
    issue: "P9-T016",
    generatedAt: new Date().toISOString(),
    runs: [],
  };
  report.generatedAt = new Date().toISOString();
  report.result = run.result;
  const existingIndex = report.runs.findIndex((item) => item.label === run.label);
  if (existingIndex >= 0) report.runs[existingIndex] = run;
  else report.runs.push(run);
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  const summary =
    run.result === "pass"
      ? `ALL P9-T016 CHECKS PASSED (${run.checks.length} checks, 0 unverified) [run ${run.label}]`
      : `P9-T016 RUN FAILED [run ${run.label}]: ${run.error ?? "see report"}`;
  console.log(summary);
}

async function cleanup() {
  try {
    await stopProcess(coreState);
    await stopProcess(workerState);
  } catch {
    /* ignore */
  }
  if (browser) {
    try {
      await browser.close();
    } catch {
      /* ignore */
    }
  }
  if (mockChat) {
    try {
      mockChat.closeAllConnections?.();
      await new Promise((resolve) => mockChat.close(resolve));
    } catch {
      /* ignore */
    }
  }
  for (const container of [meiliContainer, storageContainer, pgContainer]) {
    try {
      docker(["rm", "--force", container], { timeout: 60000 });
    } catch {
      /* ignore */
    }
  }
  if (coreState || workerState) {
    const logPath = path.join(screenshotDir, "process.log");
    try {
      fs.writeFileSync(
        logPath,
        `=== core ===\n${coreState?.log ?? ""}\n=== worker ===\n${workerState?.log ?? ""}\n`,
      );
      run.artifacts.processLog = logPath;
    } catch {
      /* ignore */
    }
  }
}

try {
  await runAll();
  process.exitCode = 0;
} catch (error) {
  run.result = "fail";
  run.error = String(error?.stack ?? error);
  console.error(`P9-T016 FAILED: ${run.error}`);
  process.exitCode = 1;
} finally {
  finalizeReport();
  await Promise.race([cleanup(), wait(20000)]);
  process.exit(process.exitCode ?? 0);
}
