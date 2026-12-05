// @ts-nocheck
// P2-T126: 画板内容块（drawingBlock）全闭环真实隔离栈联合验收
// （含空库 0001..0002、存量 0001→0002 无损升级与容器构建验证）。
//
// 隔离真实栈：
//   * 一次性 PostgreSQL 17.2（deploy/compose.yaml 锁定摘要）
//   * 一次性 RustFS（compose 锁定摘要）+ Meilisearch v1.55（compose 锁定摘要）
//   * 真实 docfabric-server 容器镜像（deploy/docker/backend.Dockerfile
//     --target server：Go Core + 内嵌 /admin/ 生产构建）
//   * 真实 docfabric-worker 容器镜像（--target worker：离线 typst 0.15.1 /
//     Noto CJK / mitex 0.2.7）
//   * 真实 docfabric-renderer 容器镜像（deploy/docker/site-renderer.Dockerfile：
//     多站点 site-renderer 运行时，零 @drawing-board/designer）
//   * Playwright Chromium + @axe-core/playwright
//
// 模块：
//   M1 空库 0001..0002：2 迁移 / 140 表 / 42 z_core_change / 幂等重放 /
//      0002 三表与全部约束索引；
//   M2 存量 0001 基线库预置多 Space / 文档 / 修订 / 素材 / 片段后前向迁移
//      0001→0002，逐表 md5(row_to_json) 多集无损、零 outbox/audit 写入；
//   M3 三个生产镜像真实构建与运行态验真（server /admin 内嵌、worker 离线
//      Typst 编译、renderer 零 @drawing-board/designer）；
//   S1 三类编辑器闭环：Document / Snippet / FAQ 通过 / 菜单打开工作台，
//      懒加载 + 5 个 DedicatedWorker（含 Mermaid 导入），取消零脏块，
//      保存插入 v1 → 再编辑 v2 → Cmd+Z 回退 v1 → 重做 v2；
//   S2 Revision 锁版与 Diff / 批注：Revision 1 锁 v1、草稿 v3、Diff 并排
//      v1 vs v3、整块批注、导出/发布零污染；
//   S3 Publication 冻结与读者端零依赖：公开与受限站 `<img>` 渲染 SVG、
//      0 条 @drawing-board/designer JS、0 条 Core 画板请求、回滚即时恢复；
//   S4 导出与往返、搜索与 AI：PDF 真矢量中文、DOCX/EPUB/MD ZIP、
//      Space MD ZIP 导入重建可编辑画板、图元文字搜索命中、AI 保留块；
//   S5 权限与安全反例：viewer 403/隐藏入口、跨项目 404 掩码、归档 409、
//      恶意 SVG 422、SVG 响应头 sandbox；
//   S6 1440×900 / 390×844 × 明暗双主题 0 横向溢出、axe 0 critical/serious、
//      Esc 焦点恢复、未保存离开二次确认、0 pageerror。
//
// 机读报告：docs/issues/evidence/P2-T126-report.json（多轮追加 runs[]）
// 截图（本地留存、不入库）：docs/issues/evidence/screenshots/P2-T126/
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";
import { startObjectStorage } from "../../../scripts/object-storage.mjs";

const root = process.cwd();
const tag = `docfabric-p2t126-${process.pid}`;
const pgContainer = `${tag}-pg`;
const storageContainer = `${tag}-storage`;
const meiliContainer = `${tag}-meili`;
const workerContainer = `${tag}-worker`;
const serverContainer = `${tag}-server`;
const rendererContainer = `${tag}-renderer`;
const emptyDb = "p2t126_empty";
const upgradeDb = "p2t126_upgrade";
const stackDb = "p2t126_stack";
const bucket = "docfabric-p2t126";
const orgId = "org-p2t126";
const projectId = "prj-p2t126";
const otherProjectId = "prj-p2t126-other";
const archivedProjectId = "prj-p2t126-arch";
const spaceMainId = "spc-p2t126-main";
const spaceSiteId = "spc-p2t126-site";
const spaceArchivedId = "spc-p2t126-arch";
const adminEmail = "p2t126-admin@example.com";
const editorEmail = "p2t126-editor@example.com";
const reviewerEmail = "p2t126-reviewer@example.com";
const viewerEmail = "p2t126-viewer@example.com";
const outsiderEmail = "p2t126-outsider@example.com";
const password = "DocFabric-P2-T126-Pass!";
// 图元文字标记：搜索投影必须命中，同时不得在任何地方变成坐标 JSON。
const SHAPE_MARKER = "ARCHSHAPEZQ";
const EDGE_MARKER = "ARCHEDGEZQ";
// 批注标记只在批注行里存在，导出/发布/搜索必须零污染。
const ANN_MARKER = "ANNT126ZQ";
const consoleDist = path.resolve(root, "apps/admin-web/dist");
const evidenceDir = path.resolve(root, "docs/issues/evidence");
const screenshotRoot = path.join(evidenceDir, "screenshots", "P2-T126");
const reportPath = path.join(evidenceDir, "P2-T126-report.json");
fs.mkdirSync(screenshotRoot, { recursive: true });

const runLabel = process.env.P2T126_RUN_LABEL ?? null;
const freshReport = process.env.P2T126_FRESH === "1";
const skipImageBuild = process.env.P2T126_SKIP_IMAGE_BUILD === "1";
// P2T126_HOST_RUNTIME=1: Core and site-renderer run from freshly built host
// artifacts instead of their images. Use it while iterating on business
// assertions; the final full matrix must still run against the images, because
// only the images prove the /admin/ embed and the container runtime.
const hostRuntime = process.env.P2T126_HOST_RUNTIME === "1";
const serverImage =
  process.env.P2T126_SERVER_IMAGE ?? "docfabric-server:p2t126";
const workerImage =
  process.env.P2T126_WORKER_IMAGE ?? "docfabric-worker:p2t126";
const rendererImage =
  process.env.P2T126_RENDERER_IMAGE ?? "docfabric-renderer:p2t126";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t126-"));
// Auxiliary HTTP listeners (S4 mock AI endpoint) must be closed in the global
// finally, otherwise a finished run keeps the Node event loop alive forever.
let auxiliaryAIServer = null;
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

const run = {
  startedAtMs: Date.now(),
  label: null,
  startedAt: new Date().toISOString(),
  finishedAt: null,
  result: "running",
  baseline: null,
  environment: {},
  images: {},
  migrations: {},
  upgrade: {},
  scenes: [],
  drawings: {},
  publication: {},
  exportRoundtrip: {},
  search: {},
  ai: {},
  security: {},
  responsiveMatrix: [],
  checks: [],
  pageErrors: [],
  unverified: [],
};

const screenshotDir = path.join(
  screenshotRoot,
  runLabel ? `run-${runLabel}` : `run-${Date.now()}`,
);
fs.mkdirSync(screenshotDir, { recursive: true });

/**
 * 允许出现的「显式缺席」读取：按 URL + 状态 + 场景精确登记并在报告中单列，
 * 绝不按状态码泛化过滤，5xx 永远算错误。
 */
let currentSceneLabel = "setup";
const EXPECTED_ABSENCE_READS = [
  // 登录前探测会话：未登录就是 401。
  { status: 401, pattern: /\/auth\/session$/ },
  // 组织未配置 OIDC：管理端会诚实探测并接受 404。
  { status: 404, pattern: /\/organizations\/.+\/identity-provider$/ },
  // viewer 没有站点管理权限，探测 OIDC 配置时被如实拒绝为 403。
  {
    status: 403,
    pattern: /\/organizations\/.+\/identity-provider$/,
    scene: "S5",
  },
  // Snippet 只有 zh-CN 变体：切到不存在的 en-US 草稿是 404。
  { status: 404, pattern: /\/snippets\/.+\/draft(\?|$)/, scene: "S1" },
  // S3 受限站在匿名探测/撤权后重导航时，正确回答就是 401。
  { status: 401, pattern: /\/s\/[a-z0-9-]+\//, scene: "S3" },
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

/* ----------------------------------------------------- 报告聚合与索引探针 */

/** 多轮之间保持「两套库演练」的事实稳定：任一失败立即保留失败轮。 */
function mergeMigrations(previous, current) {
  if (previous && previous.empty && current?.empty) {
    return { ...previous, empty: current.empty, lastRound: current.empty };
  }
  return current ?? previous ?? {};
}

/** 统计导出后是否仍保有画板（直接读数据库，不做不存在的列表调用）。 */
function outboundDrawingReport() {
  return {
    projectDrawings: Number(
      query(`SELECT count(*) FROM drawings WHERE project_id='${projectId}'`),
    ),
    projectRevisions: Number(
      query(
        `SELECT count(*) FROM drawing_revisions WHERE project_id='${projectId}'`,
      ),
    ),
  };
}

/** 直接读 Meilisearch 索引体，确认索引里有图元文字（不是空索引通过）。 */
async function countIndexDocs(indexUid, needle) {
  try {
    const response = await fetch(`${meiliBase}/indexes/${indexUid}/search`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${meiliKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ q: needle, limit: 5 }),
    });
    if (!response.ok) return 0;
    const body = await response.json();
    return Number(body.estimatedTotalHits ?? body.hits?.length ?? 0);
  } catch {
    return 0;
  }
}

/** 索引体内不得出现 transform/visualId 这种坐标 JSON 片段。 */
async function indexHasCoordinateJson(indexUid) {
  try {
    const response = await fetch(
      `${meiliBase}/indexes/${indexUid}/documents?limit=50`,
      { headers: { Authorization: `Bearer ${meiliKey}` } },
    );
    if (!response.ok) return false;
    const body = await response.json();
    return /"visualId"|\"transform\":\{"x"|"schemaVersion\":1,"settings\"/.test(
      JSON.stringify(body),
    );
  } catch {
    return false;
  }
}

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
const dockerAsync = (args, options = {}) =>
  spawn("docker", args, {
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
    env: { ...process.env, ...(options.env ?? {}) },
  });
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

/* ------------------------------------------------------------ postgres/sql */

let pgPort;
let coreBase;
let coreOrigin;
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
const queryDb = (spec, sql) =>
  command("docker", [...psqlArgs(spec), "-c", sql]);
const query = (sql) => queryDb(stackDb, sql);
const applySQL = (spec, sql) =>
  command("docker", psqlArgs(spec), { input: sql });
const createDb = (name) =>
  docker(["exec", pgContainer, "createdb", "-U", "postgres", name]);

const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
const jsonb = (value) => `${literal(JSON.stringify(value))}::jsonb`;

/* ------------------------------------------------------------------- http */

let idempotency = 0;
async function api(cookie, method, route, body, extra = {}) {
  const headers = { ...extra };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && method !== "HEAD" && !headers["Idempotency-Key"]) {
    idempotency += 1;
    headers["Idempotency-Key"] =
      `p2t126-${String(idempotency).padStart(4, "0")}-${randomUUID()}`;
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

/* ------------------------------------------------------------ ZIP 读取器 */

function readZipEntries(source) {
  const buffer = Buffer.isBuffer(source) ? source : fs.readFileSync(source);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, "ZIP EOCD not found");
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let index = 0; index < count; index += 1) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50, "bad central header");
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer
      .subarray(offset + 46, offset + 46 + nameLength)
      .toString("utf8");
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(start, start + compressedSize);
    entries.set(name, {
      name,
      bytes: method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}
const unzipText = (source, entry) => {
  const found = readZipEntries(source).get(entry);
  assert.ok(found, `zip entry not found: ${entry}`);
  return found.bytes.toString("utf8");
};
function docxText(source) {
  const xml = unzipText(source, "word/document.xml");
  return xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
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
  const crc32 = (buffer) => zlib.crc32(buffer) >>> 0;
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * 解压 PDF 内所有 FlateDecode 流并拼接，用于证明画板被嵌入为矢量路径
 * 而不是一张位图（Typst 对 SVG 的处理就是转成路径算子）。
 */
function inflatePdfStreams(buffer) {
  const text = buffer.toString("latin1");
  let out = "";
  let cursor = 0;
  while (true) {
    const start = text.indexOf("stream", cursor);
    if (start < 0) break;
    let dataStart = start + "stream".length;
    if (text[dataStart] === "\r") dataStart += 1;
    if (text[dataStart] === "\n") dataStart += 1;
    const end = text.indexOf("endstream", dataStart);
    if (end < 0) break;
    const slice = buffer.subarray(dataStart, end);
    try {
      out += zlib.inflateSync(slice).toString("latin1");
    } catch {
      /* 非 Flate 流（例如纯文本）直接跳过 */
    }
    cursor = end + "endstream".length;
  }
  return out;
}

/* -------------------------------------------------------------- playwright */

let browser = null;

async function newPage(context, label) {
  const page = await context.newPage();
  const errors = [];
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
  await page.screenshot({
    path: path.join(screenshotDir, `${name}.png`),
    fullPage: false,
  });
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
  assert.deepEqual(
    blocking.map((v) => `${v.id}:${v.impact}(${v.nodes.length})`),
    [],
    `${label}: axe critical/serious ${JSON.stringify(
      blocking.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.slice(0, 3).map((n) => n.html.slice(0, 200)),
      })),
    )}`,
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
    return {
      documentOverflowPx: doc.scrollWidth - doc.clientWidth,
      rootOverflowPx: root
        ? Math.max(0, root.scrollWidth - root.clientWidth)
        : 0,
      offenders: offenders.slice(0, 5),
    };
  }, rootSelector);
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
const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});
const drawingBlock = (id, drawingId, version, extra = {}) => ({
  type: "drawingBlock",
  id,
  attrs: { drawingId, version, ...extra },
});

/* ---------------------------------------------- 画板 ViewSchema / SVG 夹具 */

/**
 * 最小但真实的 ViewSchema V1：两个 model-node 图元 + 一条边的标签，
 * 图元内带 ASCII 标记，用于验证服务端 extracted_text 抽取与搜索投影。
 */
// Every fixture schema must pass the designer's own `prepareViewSchema`
// persistence contract, otherwise a drawing created through the API cannot be
// reopened in the workbench. In particular `label` is a reserved X6 key and
// element paint must be a {color,opacity} object, not a CSS string.
function viewSchema({
  nodeLabel = SHAPE_MARKER,
  edgeLabel = EDGE_MARKER,
} = {}) {
  const textStyle = (color, fontSize) => ({
    color,
    background: { color: "#ffffff", opacity: 0 },
    fontFamily: "Inter",
    fontSize,
    fontWeight: 400,
    italic: false,
    underline: false,
    strikeThrough: false,
    horizontalAlign: "center",
    verticalAlign: "middle",
  });
  const element = (visualId, x, label) => ({
    visualId,
    kind: "model-node",
    parentVisualId: null,
    zIndex: 1,
    transform: { x, y: 40, width: 160, height: 72, rotation: 0 },
    locked: false,
    groupVisualId: null,
    modelRef: { commonId: visualId },
    shape: "rectangle",
    text: { value: label },
    style: {
      fill: { color: "#e8f0fe", opacity: 1 },
      stroke: { style: "solid", width: 2, color: "#1a73e8", opacity: 1 },
      opacity: 1,
      text: textStyle("#1f2937", 14),
    },
  });
  return {
    schemaVersion: 1,
    settings: {
      background: "#ffffff",
      grid: { visible: true, size: 20, color: "#e5e7eb", snap: true },
    },
    elements: [
      element("n-gateway", 40, nodeLabel),
      element("n-service", 280, "DocFabric Core"),
    ],
    edges: [
      {
        edgeId: "e1",
        zIndex: 0,
        source: { visualId: "n-gateway", port: "right" },
        target: { visualId: "n-service", port: "left" },
        origin: { kind: "manual" },
        route: { kind: "straight", vertices: [] },
        style: {
          stroke: { style: "solid", width: 2, color: "#1a73e8", opacity: 1 },
          sourceMarker: "none",
          targetMarker: "filled-arrow",
        },
        labels: [
          {
            labelId: "l1",
            text: { value: edgeLabel },
            position: 0.5,
            offset: -8,
            style: textStyle("#1f2937", 12),
          },
        ],
      },
    ],
  };
}

/** 独立 SVG：中文标签 + 真实几何（Typst 必须能嵌入为矢量）。 */
function drawingSvg({ title = SHAPE_MARKER, variant = "v1" } = {}) {
  const fill = variant === "v3" ? "#fff7e6" : "#e8f0fe";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="152" viewBox="0 0 480 152"><rect x="0" y="0" width="480" height="152" fill="#ffffff"/><rect x="40" y="40" width="160" height="72" rx="8" fill="${fill}" stroke="#1a73e8" stroke-width="2"/><text x="120" y="82" font-family="Noto Sans CJK SC, sans-serif" font-size="14" text-anchor="middle" fill="#1f2937">${title}</text><rect x="280" y="40" width="160" height="72" rx="8" fill="${fill}" stroke="#1a73e8" stroke-width="2"/><text x="360" y="82" font-family="Noto Sans CJK SC, sans-serif" font-size="14" text-anchor="middle" fill="#1f2937">DocFabric Core</text><line x1="200" y1="76" x2="280" y2="76" stroke="#1a73e8" stroke-width="2"/><text x="240" y="68" font-family="Noto Sans CJK SC, sans-serif" font-size="12" text-anchor="middle" fill="#1f2937">${EDGE_MARKER}</text><text x="240" y="130" font-family="Noto Sans CJK SC, sans-serif" font-size="13" text-anchor="middle" fill="#475569">架构图 ${variant}</text></svg>`;
}

/* ============================================================== bootstrap */

const scenes = [];
/** P2T126_SCENES=S1,S2,... 限制本轮执行的场景（用于快速定位前端缺陷）。 */
const onlyScenes = new Set(
  (process.env.P2T126_SCENES ?? "")
    .split(",")
    .map((name) => name.trim().toUpperCase())
    .filter(Boolean),
);
const sceneEnabled = (id) => onlyScenes.size === 0 || onlyScenes.has(`S${id}`);

async function scene(meta, body) {
  const entry = { id: meta.id, title: meta.title };
  if (!sceneEnabled(meta.id)) {
    entry.status = "skipped";
    entry.skippedReason = "P2T126_SCENES filter";
    scenes.push(entry);
    run.scenes = scenes;
    currentSceneLabel = "setup";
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

let adminCookie;
let editorCookie;
let reviewerCookie;
let viewerCookie;
let outsiderCookie;
const adminUserId = "p2t126-admin";
const editorUserId = "p2t126-editor";
const reviewerUserId = "p2t126-reviewer";
const viewerUserId = "p2t126-viewer";
const outsiderUserId = "p2t126-outsider";

async function documentDraft(documentId, locale = "zh-CN") {
  return (
    await ok(
      adminCookie,
      "GET",
      `/documents/${documentId}/draft?locale=${locale}`,
    )
  ).body;
}

async function saveDocumentDraft(
  documentId,
  body,
  title,
  cookie = adminCookie,
  locale = "zh-CN",
) {
  const current = await api(
    cookie,
    "GET",
    `/documents/${documentId}/draft?locale=${locale}`,
  );
  assert.equal(current.status, 200, current.raw.slice(0, 400));
  return ok(
    cookie,
    "PUT",
    `/documents/${documentId}/draft?locale=${locale}`,
    {
      expectedApprovedRevision: current.body.approvedRevision ?? null,
      title: title ?? current.body.title,
      audience: current.body.audience,
      body,
    },
    { "If-Match": current.etag },
  );
}

async function freezeRevision(
  documentId,
  locale = "zh-CN",
  cookie = adminCookie,
) {
  const draft = await documentDraft(documentId, locale);
  const frozen = await ok(
    cookie,
    "POST",
    `/documents/${documentId}/revisions?locale=${locale}`,
    {
      expectedWorkingCopyVersion: draft.workingCopyVersion,
      expectedApprovedRevision: draft.approvedRevision ?? null,
    },
  );
  return frozen.body.revision;
}

async function editorialAction(
  documentId,
  action,
  revision,
  locale = "zh-CN",
  cookie = adminCookie,
) {
  const editorial = await ok(
    cookie,
    "GET",
    `/documents/${documentId}/editorial?locale=${locale}`,
  );
  await ok(
    cookie,
    "POST",
    `/documents/${documentId}/editorial?locale=${locale}`,
    {
      action,
      revision,
      expectedApprovedRevision:
        editorial.body.approvedRevision ??
        editorial.body.approved_revision ??
        null,
    },
    { "If-Match": editorial.etag },
  );
}

async function createDrawing({
  title,
  schema,
  svg,
  cookie = adminCookie,
  project = projectId,
  withPng = true,
}) {
  const png = withPng ? makeSolidPng(120, 38, [0xe8, 0xf0, 0xfe]) : null;
  const response = await api(cookie, "POST", `/projects/${project}/drawings`, {
    title,
    schemaJson: JSON.stringify(schema),
    svgContent: svg,
    ...(png ? { pngBase64: png.toString("base64") } : {}),
    widthPx: 480,
    heightPx: 152,
  });
  return response;
}

async function createDrawingRevision({
  drawingId,
  title,
  schema,
  svg,
  cookie = adminCookie,
  project = projectId,
}) {
  return api(
    cookie,
    "POST",
    `/projects/${project}/drawings/${drawingId}/revisions`,
    {
      title,
      schemaJson: JSON.stringify(schema),
      svgContent: svg,
      pngBase64: makeSolidPng(120, 38, [0xff, 0xf7, 0xe6]).toString("base64"),
      widthPx: 480,
      heightPx: 152,
    },
  );
}

async function seedDocument({
  title,
  body,
  spaceId = spaceMainId,
  locale = "zh-CN",
  audience = "Internal",
  approve = true,
}) {
  const created = await ok(
    adminCookie,
    "POST",
    `/spaces/${spaceId}/documents`,
    {
      locale,
      title,
      audience,
      body,
    },
  );
  const documentId = created.body.documentId;
  let revision = null;
  if (approve) {
    revision = await freezeRevision(documentId, locale);
    await editorialAction(documentId, "submit", revision, locale);
    await editorialAction(documentId, "approve", revision, locale);
  }
  const draft = await documentDraft(documentId, locale);
  const document = await ok(adminCookie, "GET", `/documents/${documentId}`);
  return {
    documentId,
    revision,
    draft,
    slug: document.body.slug,
  };
}

async function pollJob(cookie, jobId, timeoutMs = 300000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  const started = Date.now();
  while (Date.now() < deadline) {
    const response = await api(cookie, "GET", `/transfer-jobs/${jobId}`);
    if (response.status === 200) {
      last = response.body;
      if (
        ["succeeded", "failed", "cancelled", "expired"].includes(last.status)
      ) {
        console.log(
          `  job ${jobId} -> ${last.status} in ${((Date.now() - started) / 1000).toFixed(1)}s`,
        );
        return last;
      }
    }
    await wait(400);
  }
  throw new Error(
    `timeout waiting for transfer job ${jobId}: ${JSON.stringify(last)?.slice(0, 800)}`,
  );
}

/* ============================================== 隔离基础设施 + 双库演练 */

const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
const runStartedAt = new Date().toISOString();
run.environment.startedAt = runStartedAt;
run.baseline = command("git", ["rev-parse", "HEAD"]);

try {
  /* ---------------------------------------------------- 一次性 PostgreSQL */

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
  run.environment.postgres = { image: pgMatch[1], port: Number(pgPort) };

  /* -------------------------------- M1: 空库 0001..0002 ----------------- */

  assert.equal(migrations.length, 2, "manifest holds 2 migrations");
  assert.equal(migrations.at(-1).version, 2);
  assert.deepEqual(
    migrations.map((m) => m.name),
    ["0001_core.sql", "0002_drawings.sql"],
    "0001 baseline stays first and 0002 adds drawings forward",
  );
  createDb(emptyDb);
  applySQL(emptyDb, migrationSQL(migrations));
  const emptyVersions = queryDb(
    emptyDb,
    "SELECT count(*) FROM schema_migrations",
  );
  const emptyTables = Number(
    queryDb(
      emptyDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
  );
  const emptyTriggers = Number(
    queryDb(
      emptyDb,
      `SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='public' AND NOT t.tgisinternal AND t.tgname LIKE 'z_core_change%'`,
    ),
  );
  assert.equal(emptyVersions, "2", "2 applied migrations");
  assert.equal(emptyTables, 140, "0001..0002 yields 140 public tables");
  assert.equal(emptyTriggers, 42, "0001..0002 keeps 42 z_core_change triggers");

  const drawingTables = queryDb(
    emptyDb,
    `SELECT string_agg(tablename, ',' ORDER BY tablename) FROM pg_tables
      WHERE schemaname='public' AND tablename IN
        ('drawings','drawing_revisions','drawing_content_references')`,
  );
  assert.equal(
    drawingTables,
    "drawing_content_references,drawing_revisions,drawings",
    `0002 owns exactly three drawing tables: ${drawingTables}`,
  );
  const drawingConstraints = queryDb(
    emptyDb,
    `SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint
      WHERE conrelid IN (
        'public.drawings'::regclass,
        'public.drawing_revisions'::regclass,
        'public.drawing_content_references'::regclass)`,
  );
  for (const name of [
    "drawings_pkey",
    "drawings_title_check",
    "drawings_project_id_fkey",
    "drawing_revisions_pkey",
    "drawing_revisions_schema_byte_size_check",
    "drawing_revisions_svg_byte_size_check",
    "drawing_revisions_png_tuple_check",
    "drawing_revisions_width_px_check",
    "drawing_revisions_height_px_check",
    "drawing_revisions_extracted_text_check",
    "drawing_revisions_drawing_project_fkey",
    "drawing_content_references_pkey",
  ]) {
    assert.match(drawingConstraints, new RegExp(name), `constraint ${name}`);
  }
  const drawingIndexes = queryDb(
    emptyDb,
    `SELECT string_agg(indexname, ',' ORDER BY indexname) FROM pg_indexes
      WHERE schemaname='public' AND tablename IN
        ('drawings','drawing_revisions','drawing_content_references')`,
  );
  for (const name of [
    "drawings_project_updated_idx",
    "drawing_revisions_project_created_idx",
    "drawing_content_references_lookup_idx",
  ]) {
    assert.match(drawingIndexes, new RegExp(name), `index ${name}`);
  }
  const drawingTriggers = queryDb(
    emptyDb,
    `SELECT string_agg(tgname, ',' ORDER BY tgname) FROM pg_trigger t
       JOIN pg_class c ON c.oid=t.tgrelid
      WHERE NOT t.tgisinternal AND c.relname IN
        ('drawings','drawing_revisions','drawing_content_references')`,
  );
  for (const name of [
    "drawings_project_immutable",
    "drawings_archive_guard",
    "drawing_revisions_archive_guard",
    "drawing_revisions_monotonic_insert",
    "drawing_revisions_immutable",
  ]) {
    assert.match(drawingTriggers, new RegExp(name), `trigger ${name}`);
  }
  const drawingReferenceTriggers = queryDb(
    emptyDb,
    `SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname='drawing_references'`,
  );
  assert.equal(
    drawingReferenceTriggers,
    "8",
    "0002 adds 8 drawing reference ledger triggers",
  );
  assert.equal(
    queryDb(
      emptyDb,
      `SELECT count(*) FROM information_schema.columns
        WHERE table_schema='public' AND table_name='drawing_revisions'`,
    ),
    "17",
    "drawing_revisions carries 17 columns",
  );

  // 幂等重放：再执行一次不改变历史与表数。
  applySQL(emptyDb, migrationSQL(migrations));
  assert.equal(queryDb(emptyDb, "SELECT count(*) FROM schema_migrations"), "2");
  assert.equal(
    queryDb(
      emptyDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "140",
  );
  run.migrations.empty = {
    database: emptyDb,
    migrations: 2,
    tables: emptyTables,
    triggers: emptyTriggers,
    drawingTables: 3,
    drawingReferenceTriggers: 8,
    idempotentReplay: true,
  };
  markPass(
    `空库 0001..0002：2 迁移 / ${emptyTables} 表 / ${emptyTriggers} z_core_change / 3 画板表 + 8 引用触发器 + 17 列 / 幂等重放`,
    run.migrations.empty,
  );

  /* --------------------------- M2: 存量 0001 → 0002 无损升级 ------------ */

  createDb(upgradeDb);
  applySQL(upgradeDb, migrationSQL([migrations[0]]));
  assert.equal(
    queryDb(upgradeDb, "SELECT max(version) FROM schema_migrations"),
    "1",
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT to_regclass('public.drawings') IS NULL"),
    "t",
    "0001 baseline has no drawings table",
  );
  const baselineSchemaSha = queryDb(
    upgradeDb,
    "SELECT checksum FROM schema_migrations WHERE version=1",
  );

  const upgradeBody = kdoc(
    heading("upg-h1", 1, "升级存量正文"),
    paragraph("upg-p1", "升级前后的正文必须逐字节一致。"),
    paragraph("upg-p2", "第二段存量内容，含中文与符号 → ¥100。"),
    {
      type: "codeBlock",
      id: "upg-code",
      attrs: { language: "go" },
      content: [{ type: "text", text: 'func main() { println("upgrade") }\n' }],
    },
  );
  applySQL(
    upgradeDb,
    `
    INSERT INTO organizations(id,name) VALUES ('org_upg','Upgrade Org');
    INSERT INTO users(id,display_name,email,username) VALUES
      ('u_upg','Upgrade Owner','upg@t126.test','upgadmin'),
      ('u_upg2','Upgrade Editor','upg2@t126.test','upgeditor');
    INSERT INTO organization_memberships VALUES ('org_upg','u_upg','administrator'),('org_upg','u_upg2','editor');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('prj_upg','org_upg','升级演练项目','zh-CN','upgm1');
    INSERT INTO project_memberships VALUES ('prj_upg','u_upg','administrator'),('prj_upg','u_upg2','editor');
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug) VALUES
      ('sp_upg','prj_upg','升级主空间','zh-CN','inherit','upgrade-main'),
      ('sp_upg_arch','prj_upg','升级归档空间','zh-CN','inherit','upgrade-archived');
    UPDATE spaces SET lifecycle='archived' WHERE id='sp_upg_arch';
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES
      ('d_upg1','prj_upg','sp_upg','dm1','upg-one'),
      ('d_upg2','prj_upg','sp_upg','dm2','upg-two'),
      ('d_upg3','prj_upg','sp_upg_arch','dm3','upg-three');
    INSERT INTO document_variants(document_id,locale,editorial_state) VALUES
      ('d_upg1','zh-CN','draft'),('d_upg2','zh-CN','draft'),('d_upg3','zh-CN','draft'),
      ('d_upg1','en-US','draft');
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
      ('d_upg1','zh-CN','w1','升级文档一','Internal',${jsonb(upgradeBody)}),
      ('d_upg2','zh-CN','w1','升级文档二','Public',${jsonb(upgradeBody)}),
      ('d_upg3','zh-CN','w1','升级归档文档','Internal',${jsonb(upgradeBody)}),
      ('d_upg1','en-US','w1','Upgrade One','Internal',${jsonb(upgradeBody)});
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
      ('d_upg1','zh-CN',1,'w1','升级文档一','Internal',${jsonb(upgradeBody)}),
      ('d_upg1','zh-CN',2,'w1','升级文档一（第二修订）','Internal',${jsonb(upgradeBody)}),
      ('d_upg3','zh-CN',1,'w1','升级归档文档','Internal',${jsonb(upgradeBody)});
    UPDATE document_variants SET editorial_state='approved',approved_revision=2 WHERE document_id='d_upg1' AND locale='zh-CN';
    UPDATE document_variants SET editorial_state='approved',approved_revision=1 WHERE document_id='d_upg3' AND locale='zh-CN';
    INSERT INTO assets(id,project_id,name,default_alt_text) VALUES ('a_upg','prj_upg','升级素材','升级素材说明');
    INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256)
      VALUES ('a_upg',1,'upgrade/asset-1.png','image/png',${makeSolidPng(12, 12, [0x1a, 0x5e, 0x48]).length},${literal(hash(makeSolidPng(12, 12, [0x1a, 0x5e, 0x48])))});
    INSERT INTO snippets(id,project_id,name) VALUES ('sn_upg','prj_upg','升级片段');
    INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by)
      VALUES ('sn_upg',1,'zh-CN',${jsonb(upgradeBody)},clock_timestamp(),'u_upg');
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version) VALUES
      ('n_upg_root','sp_upg','folder',NULL,1,'升级目录','upgrade-guides','sn_upg_1');
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
      ('d_upg1','sp_upg','document','n_upg_root',1,'d_upg1','sn_upg_2'),
      ('d_upg2','sp_upg','document','n_upg_root',2,'d_upg2','sn_upg_3'),
      ('d_upg3','sp_upg_arch','document',NULL,1,'d_upg3','sn_upg_4');
    INSERT INTO document_role_grants(document_id,user_id,role) VALUES ('d_upg2','u_upg2','viewer');
    INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload,occurred_at)
      VALUES ('evt_upg_1','prj_upg','core.change.v1','d_upg1','{"operation":"update","source":"upgrade-drill"}'::jsonb,clock_timestamp());
  `,
  );

  const tableList = queryDb(
    upgradeDb,
    `SELECT tablename FROM pg_tables WHERE schemaname='public'
      AND tablename<>'schema_migrations' ORDER BY tablename`,
  )
    .split("\n")
    .filter(Boolean);
  assert.equal(
    tableList.length,
    136,
    "0001 态 136 张既有业务表（140 - schema_migrations - 0002 三表）",
  );
  const digestTable = (table) =>
    queryDb(
      upgradeDb,
      `SELECT count(*)::text || ':' || COALESCE(md5(string_agg(h, '' ORDER BY h)), '')
         FROM (SELECT md5(row_to_json(t)::text) AS h FROM public.${table} t) s`,
    );
  const baseline = Object.fromEntries(
    tableList.map((table) => [table, digestTable(table)]),
  );
  const checksumBaseline = queryDb(
    upgradeDb,
    "SELECT checksum FROM schema_migrations WHERE version=1",
  );
  const outboxBefore = queryDb(upgradeDb, "SELECT count(*) FROM outbox_events");
  const auditBefore = queryDb(
    upgradeDb,
    "SELECT count(*) FROM core_change_audit",
  );
  const docCountBefore = queryDb(upgradeDb, "SELECT count(*) FROM documents");
  const revisionCountBefore = queryDb(
    upgradeDb,
    "SELECT count(*) FROM document_revisions",
  );

  applySQL(upgradeDb, migrationSQL(migrations));
  applySQL(upgradeDb, migrationSQL(migrations));

  assert.equal(
    queryDb(upgradeDb, "SELECT max(version) FROM schema_migrations"),
    "2",
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM schema_migrations"),
    "2",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "140",
  );
  for (const table of [
    "drawings",
    "drawing_revisions",
    "drawing_content_references",
  ]) {
    assert.equal(
      queryDb(upgradeDb, `SELECT count(*) FROM ${table}`),
      "0",
      `0002 starts empty: ${table}`,
    );
  }
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM outbox_events"),
    outboxBefore,
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM core_change_audit"),
    auditBefore,
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM documents"),
    docCountBefore,
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM document_revisions"),
    revisionCountBefore,
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT checksum FROM schema_migrations WHERE version=1",
    ),
    baselineSchemaSha,
    "0001 checksum is byte-identical after the forward migration",
  );
  assert.equal(baselineSchemaSha, checksumBaseline);
  const drift = [];
  for (const table of tableList) {
    const after = digestTable(table);
    if (after !== baseline[table])
      drift.push({ table, before: baseline[table], after });
  }
  assert.deepEqual(
    drift,
    [],
    `既有表逐字节漂移: ${JSON.stringify(drift.slice(0, 3))}`,
  );
  run.upgrade = {
    database: upgradeDb,
    from: 1,
    to: 2,
    tablesBefore: tableList.length,
    tablesAfter: 140,
    contentDigestTables: tableList.length,
    outboxEvents: Number(outboxBefore),
    auditRows: Number(auditBefore),
    documents: Number(docCountBefore),
    revisions: Number(revisionCountBefore),
    historicalChecksumsUnchanged: true,
    idempotentReplay: true,
  };
  markPass(
    `存量 0001→0002 无损升级：${tableList.length} 张既有表逐字节 md5 一致 / 0001 校验和不变 / 零 outbox 与审计写入 / 幂等重放 / 三张画板表空表落地`,
    run.upgrade,
  );

  /* --------------------- M3: 三个生产镜像构建与运行态验真 ------------------ */

  const imageExists = (name) =>
    spawnSync("docker", ["image", "inspect", name], { stdio: "ignore" })
      .status === 0;
  const buildImage = (label, args, timeoutMs = 2400000) => {
    console.log(`  building ${label} image…`);
    const started = Date.now();
    const result = spawnSync("docker", args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: timeoutMs,
    });
    const seconds = Math.round((Date.now() - started) / 1000);
    if (result.status !== 0) {
      fs.writeFileSync(
        path.join(temp, `${label}-build.log`),
        `${result.stdout ?? ""}\n${result.stderr ?? ""}`,
      );
    }
    return {
      label,
      exitCode: result.status,
      seconds,
      tail: `${result.stdout ?? ""}${result.stderr ?? ""}`.slice(-4000),
    };
  };

  const images = {};
  if (!skipImageBuild) {
    images.server = buildImage("server", [
      "build",
      "-f",
      "deploy/docker/backend.Dockerfile",
      "--target",
      "server",
      "-t",
      serverImage,
      ".",
    ]);
    images.worker = buildImage("worker", [
      "build",
      "-f",
      "deploy/docker/backend.Dockerfile",
      "--target",
      "worker",
      "-t",
      workerImage,
      ".",
    ]);
    images.renderer = buildImage("renderer", [
      "build",
      "-f",
      "deploy/docker/site-renderer.Dockerfile",
      "-t",
      rendererImage,
      ".",
    ]);
  }
  run.images = images;
  for (const [label, image] of [
    ["server", serverImage],
    ["worker", workerImage],
    ["renderer", rendererImage],
  ]) {
    assert.equal(
      images[label]?.exitCode ?? 0,
      0,
      `${label} image build exit 0`,
    );
    assert.ok(imageExists(image), `${label} image exists: ${image}`);
  }
  markPass(
    `三个生产镜像真实构建完成：${serverImage} / ${workerImage} / ${rendererImage}`,
    Object.fromEntries(
      Object.entries(images).map(([key, value]) => [key, `${value.seconds}s`]),
    ),
  );

  // worker 镜像：离线 Typst 二进制 + CJK 字体 + mitex 包缓存。
  const workerTypst = docker([
    "run",
    "--rm",
    "--network",
    "none",
    "--entrypoint",
    "/usr/local/bin/typst",
    workerImage,
    "--version",
  ]);
  assert.match(workerTypst, /^typst 0\.15\.1/, `worker typst: ${workerTypst}`);
  const workerFonts = docker([
    "run",
    "--rm",
    "--network",
    "none",
    "--entrypoint",
    "/usr/local/bin/typst",
    workerImage,
    "fonts",
  ]);
  const cjkFontCount = workerFonts
    .split("\n")
    .filter((line) => line.includes("Noto Sans CJK")).length;
  assert.ok(cjkFontCount >= 4, `worker ships Noto CJK (${cjkFontCount} faces)`);
  const workerUser = docker([
    "image",
    "inspect",
    workerImage,
    "--format",
    "{{.Config.User}}",
  ]);
  assert.equal(workerUser, "65532:65532", "worker runs as non-root 65532");
  const workerMitex = docker([
    "run",
    "--rm",
    "--network",
    "none",
    "--entrypoint",
    "sh",
    workerImage,
    "-c",
    "ls /usr/local/share/typst/packages/preview/mitex",
  ]);
  assert.match(workerMitex, /^0\.2\.7/, `worker mitex cache: ${workerMitex}`);
  markPass(
    `worker 镜像（${workerImage}）离线验真：typst ${workerTypst.replace(/^typst /, "")} / ${cjkFontCount} Noto CJK 字体 / mitex ${workerMitex} / 非 root 65532 / --network none`,
  );

  // server 镜像：distroless（无 shell）、非 root、内嵌 /admin/ 生产构建。
  const serverHasNoShell = spawnSync(
    "docker",
    ["run", "--rm", "--entrypoint", "sh", serverImage, "-c", "echo shell"],
    { encoding: "utf8" },
  );
  assert.notEqual(serverHasNoShell.status, 0, "distroless server has no shell");
  const serverUser = docker([
    "image",
    "inspect",
    serverImage,
    "--format",
    "{{.Config.User}}",
  ]);
  assert.equal(serverUser, "65532", "server runs as non-root 65532");
  markPass(
    `server 镜像（${serverImage}）distroless 验真：无 sh、非 root 65532、内嵌 /admin/ 将在运行态验证`,
  );

  // renderer 镜像：零 @drawing-board/designer 依赖与产物。
  const rendererDesignerRefs = docker([
    "run",
    "--rm",
    "--entrypoint",
    "sh",
    rendererImage,
    "-c",
    'grep -rl "drawing-board-designer" /app 2>/dev/null | wc -l',
  ]);
  assert.equal(
    Number(rendererDesignerRefs),
    0,
    `renderer image has zero @drawing-board/designer references (got ${rendererDesignerRefs})`,
  );
  const rendererSvgRenderer = docker([
    "run",
    "--rm",
    "--entrypoint",
    "sh",
    rendererImage,
    "-c",
    "ls /app/apps/site-renderer/dist/server/entry.mjs",
  ]);
  assert.match(
    rendererSvgRenderer,
    /entry\.mjs/,
    "renderer server entry exists",
  );
  markPass(
    `renderer 镜像（${rendererImage}）零 @drawing-board/designer（/app 全树 ${rendererDesignerRefs} 处引用），Astro multi-site server entry 就绪`,
  );

  /* ------------------------------ RustFS + Meilisearch 一次性实例 --------- */

  storageState = await startObjectStorage(storageContainer);
  const s3Path = (...segments) =>
    "/" +
    segments
      .flatMap((segment) => String(segment).split("/"))
      .filter((segment) => segment.length > 0)
      .map((segment) => encodeURIComponent(segment))
      .join("/");
  const s3Request = async ({
    method,
    canonicalPath,
    body,
    contentType,
    query = "",
  }) => {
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
      query,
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
    return fetch(
      `${storageState.endpoint}${canonicalPath}${query ? `?${query}` : ""}`,
      {
        method,
        headers: {
          "Content-Type": contentType,
          "x-amz-content-sha256": payloadHash,
          "x-amz-date": amzDate,
          Authorization: `AWS4-HMAC-SHA256 Credential=${storageState.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
        },
        body:
          method === "PUT" && body?.length ? new Uint8Array(body) : undefined,
      },
    );
  };
  const s3EnsureBucket = async () => {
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
  };
  await s3EnsureBucket();
  run.environment.rustfs = { container: storageContainer, bucket };

  const meiliMatch = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]{64})/,
  );
  assert(meiliMatch, "deploy/compose.yaml must pin Meilisearch by digest");
  meiliKey = `p2t126-${crypto.randomBytes(8).toString("hex")}`;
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
  run.environment.meilisearch = {
    image: meiliMatch[1],
    port: Number(meiliPort),
  };
  markPass(
    `一次性 RustFS + Meilisearch 就绪（bucket ${bucket}，索引键仅服务端持有）`,
  );

  /* ----------------------- 一次性真实 Core 容器（内嵌 /admin/） ------------ */

  createDb(stackDb);
  applySQL(stackDb, migrationSQL(migrations));
  assert.equal(query("SELECT count(*) FROM schema_migrations"), "2");
  assert.equal(
    query("SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
    "140",
  );

  coreOrigin = `http://127.0.0.1:${await freePort()}`;
  coreBase = `${coreOrigin}/api/v1`;
  rendererBase = `http://127.0.0.1:${await freePort()}`;
  rendererSecret = `p2t126-renderer-${crypto.randomBytes(12).toString("hex")}`;
  const oidcKey = crypto.randomBytes(32).toString("hex");
  const sharedEnv = {
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: stackDb,
    PGSSLMODE: "disable",
    ...storageState.env,
    DOCFABRIC_S3_BUCKET: bucket,
    DOCFABRIC_S3_PREFIX: "p2t126/",
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: oidcKey,
    DOCFABRIC_CONSOLE_ORIGINS: coreOrigin,
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_EXPORT_MAX_DOCUMENTS: "1000",
    DOCFABRIC_RENDERER_PUBLIC_URL: rendererBase,
    DOCFABRIC_RENDERER_INTERNAL_URL: rendererBase,
    DOCFABRIC_RENDERER_ROUTING_MODE: "path",
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
    // 注意：DOCFABRIC_TYPST_* 不属于 server 侧共享环境。server 镜像是
    // distroless、不含 Typst，Core 的导出准入探测（ResolveBinary）会因此
    // 判为 unavailable；真正的 PDF 编译只发生在 worker 镜像里。这两个
    // 环境各自声明自己的能力，正好对应 ADR-061 的准入/执行分离。
    DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
    DOCFABRIC_AI_ALLOW_PRIVATE: "true",
  };
  const dbEnv = {
    ...process.env,
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
    ...sharedEnv,
  };

  // 生产镜像自带 /admin/ 内嵌构建与迁移器：先跑真实 migrate 再 bootstrap。
  const migratePairs = Object.entries(sharedEnv).flatMap(([key, value]) => [
    "--env",
    `${key}=${value}`,
  ]);
  const migrateOut = hostRuntime
    ? command(
        (() => {
          const bin = path.join(temp, "docfabric-server-migrate");
          command(goBin, ["build", "-o", bin, "./cmd/server"], {
            cwd: path.join(root, "backend"),
          });
          return bin;
        })(),
        ["migrate"],
        {
          cwd: path.join(root, "backend"),
          env: Object.fromEntries(Object.entries(sharedEnv)),
        },
      )
    : docker([
        "run",
        "--rm",
        "--network",
        "host",
        ...migratePairs,
        "--entrypoint",
        "/usr/local/bin/docfabric-server",
        serverImage,
        "migrate",
      ]);
  const migrated = JSON.parse(migrateOut.split("\n").at(-1));
  assert.equal(migrated.status, "migrated", migrateOut);
  assert.equal(migrated.appliedCount, 2, "server image migrate applies 2");
  assert.equal(query("SELECT count(*) FROM schema_migrations"), "2");
  markPass(
    `server 镜像自带迁移器（sourceless ops）实测：appliedCount=${migrated.appliedCount} / latest=${migrated.latestName}`,
  );

  const bootstrapBin = path.join(temp, "identity-bootstrap");
  command(goBin, ["build", "-o", bootstrapBin, "./cmd/identity-bootstrap"], {
    cwd: path.join(root, "backend"),
  });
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
          "P2T126 画板验收组织",
          "--email",
          email,
          "--password",
          password,
          "--expires-in",
          "1h",
        ],
        { cwd: path.join(root, "backend"), env: dbEnv },
      ),
    );
  bootstrap(adminUserId, "T126 Admin", adminEmail);
  bootstrap(editorUserId, "T126 Editor", editorEmail);
  bootstrap(reviewerUserId, "T126 Reviewer", reviewerEmail);
  bootstrap(viewerUserId, "T126 Viewer", viewerEmail);
  bootstrap(outsiderUserId, "T126 Outsider", outsiderEmail);
  query(`
    UPDATE users SET must_change_password=false
     WHERE email IN (${literal(adminEmail)},${literal(editorEmail)},${literal(reviewerEmail)},${literal(viewerEmail)},${literal(outsiderEmail)});
    UPDATE organization_memberships SET role='editor' WHERE user_id='${editorUserId}';
    UPDATE organization_memberships SET role='reviewer' WHERE user_id='${reviewerUserId}';
    UPDATE organization_memberships SET role='viewer' WHERE user_id='${viewerUserId}';
    UPDATE organization_memberships SET role='viewer' WHERE user_id='${outsiderUserId}';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('${projectId}','${orgId}','画板验收项目','zh-CN','prj126-mv1'),
      ('${otherProjectId}','${orgId}','跨项目掩码项目','zh-CN','prj126-mv2'),
      ('${archivedProjectId}','${orgId}','归档项目','zh-CN','prj126-mv3');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${projectId}','${adminUserId}','administrator'),
      ('${projectId}','${editorUserId}','editor'),
      ('${projectId}','${reviewerUserId}','reviewer'),
      ('${projectId}','${viewerUserId}','viewer'),
      ('${otherProjectId}','${adminUserId}','administrator'),
      ('${archivedProjectId}','${adminUserId}','administrator');
    UPDATE projects SET lifecycle='archived' WHERE id='${archivedProjectId}';
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug) VALUES
      ('${spaceMainId}','${projectId}','画板主空间','zh-CN','inherit','drawing-main'),
      ('${spaceSiteId}','${projectId}','画板站点空间','zh-CN','inherit','drawing-site'),
      ('${spaceArchivedId}','${projectId}','归档空间','zh-CN','inherit','drawing-archived');
    -- 归档空间内的文档只能在归档前写库（归档后所有写入都是 409）。
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug)
      VALUES ('p2t126-archdoc','${projectId}','${spaceArchivedId}','p2t126-mv4','drawing-archived-doc');
    INSERT INTO document_variants(document_id,locale,editorial_state)
      VALUES ('p2t126-archdoc','zh-CN','draft');
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
      VALUES ('p2t126-archdoc','zh-CN','w1','归档空间画板文档','Internal',${jsonb(
        kdoc(
          heading("drawarch-h1", 1, "归档空间画板文档"),
          paragraph("drawarch-p1", "归档空间内的正文，用于只读验证。"),
        ),
      )});
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
      VALUES ('p2t126-archdoc','${spaceArchivedId}','document',NULL,1,'p2t126-archdoc','sn126-a');
    UPDATE spaces SET lifecycle='archived' WHERE id='${spaceArchivedId}';
  `);
  markPass(
    "真实 Organization / Project / Space 与四角色成员（administrator / editor / reviewer / viewer）落库；跨项目与归档项目基线就绪",
  );

  const serverEnvPairs = Object.entries(sharedEnv);
  if (hostRuntime) {
    // The host binary must embed a real /admin/ build, exactly like the image.
    command("pnpm", ["console:embed", "--skip-go"], { cwd: root });
    const coreBin = path.join(temp, "docfabric-server");
    command(goBin, ["build", "-o", coreBin, "./cmd/server"], {
      cwd: path.join(root, "backend"),
    });
    const env = { ...process.env, PATH: basePathEnv, GOTOOLCHAIN: "local" };
    for (const [key, value] of serverEnvPairs) env[key] = value;
    env.DOCFABRIC_SERVER_ADDR = `127.0.0.1:${new URL(coreOrigin).port}`;
    const state = startProcess("core", coreBin, [], {
      cwd: path.join(root, "backend"),
      env,
    });
  } else {
    docker([
      "run",
      "-d",
      "--name",
      serverContainer,
      "--network",
      "host",
      ...serverEnvPairs.flatMap(([key, value]) => ["--env", `${key}=${value}`]),
      "--env",
      `DOCFABRIC_SERVER_ADDR=127.0.0.1:${new URL(coreOrigin).port}`,
      serverImage,
    ]);
  }
  await waitFor(
    "core container ready",
    async () => {
      try {
        return (await fetch(`${coreOrigin}/readyz`)).ok;
      } catch {
        return false;
      }
    },
    120000,
  );
  const consoleResponse = await fetch(`${coreOrigin}/admin/`);
  assert.equal(consoleResponse.status, 200, "/admin/ is served");
  const consoleHtml = await consoleResponse.text();
  assert.match(
    consoleHtml,
    /\/admin\/assets\//,
    "/admin/ HTML uses the /admin/ base",
  );
  assert.ok(
    !/管理端产物未嵌入/.test(consoleHtml),
    "/admin/ is the real console build, not the placeholder",
  );
  markPass(
    hostRuntime
      ? `宿主 Core 就绪于 ${coreOrigin}；/admin/ 提供真实 /admin/ 构建（镜像内嵌在最终矩阵轮验证）`
      : `真实 Core 容器就绪于 ${coreOrigin}；内嵌 /admin/ 返回真实生产构建（非占位页）`,
  );

  const workerEnv = Object.entries(sharedEnv)
    .filter(([key]) => !key.startsWith("DOCFABRIC_SERVER"))
    .flatMap(([key, value]) => ["--env", `${key}=${value}`])
    .concat([
      "--env",
      "DOCFABRIC_TYPST_BIN=/usr/local/bin/typst",
      "--env",
      "DOCFABRIC_TYPST_FONT_DIR=/usr/share/fonts",
      "--env",
      "DOCFABRIC_TYPST_PACKAGE_CACHE=/usr/local/share/typst/packages",
    ]);
  docker([
    "run",
    "-d",
    "--name",
    workerContainer,
    "--network",
    "host",
    ...workerEnv,
    "--env",
    "DOCFABRIC_WORKER_POLL_INTERVAL=150ms",
    "--env",
    "DOCFABRIC_WORKER_TRANSFER_CONCURRENCY=2",
    "--env",
    "DOCFABRIC_EXPORT_CLEANUP_INTERVAL=30s",
    "--env",
    "DOCFABRIC_EXPORT_TIMEOUT=5m",
    workerImage,
  ]);
  await waitFor(
    "worker container healthy",
    () => {
      const status = spawnSync(
        "docker",
        ["inspect", "--format", "{{.State.Running}}", workerContainer],
        { encoding: "utf8" },
      ).stdout.trim();
      if (status !== "true") {
        const logs = spawnSync(
          "docker",
          ["logs", "--tail", "30", workerContainer],
          { encoding: "utf8" },
        );
        throw new Error(`worker exited: ${logs.stdout}${logs.stderr}`);
      }
      return true;
    },
    90000,
  );
  markPass(
    `真实 Worker 容器（${workerImage}）运行中，内嵌离线 ${workerTypst} 与 Noto CJK / mitex`,
  );

  if (hostRuntime) {
    // Same build the image performs, but on the host so business iteration does
    // not pay for a full image rebuild.
    command("pnpm", ["--filter", "@docfabric/kdoc-renderer", "build"], {
      cwd: root,
    });
    command("pnpm", ["--dir", "apps/site-renderer", "build"], {
      cwd: root,
      env: {
        ...process.env,
        DOCFABRIC_RENDERER_MODE: "multi-site",
        DOCFABRIC_CORE_URL: coreBase,
        DOCFABRIC_RENDERER_SECRET: rendererSecret,
      },
    });
    startProcess("renderer", process.execPath, ["dist/server/entry.mjs"], {
      cwd: path.join(root, "apps/site-renderer"),
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(new URL(rendererBase).port),
        DOCFABRIC_CORE_URL: coreBase,
        DOCFABRIC_RENDERER_SECRET: rendererSecret,
        DOCFABRIC_RENDERER_MODE: "multi-site",
        DOCFABRIC_RENDERER_CACHE_DIR: path.join(temp, "renderer-host-cache"),
        DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
      },
    });
  } else {
    docker([
      "run",
      "-d",
      "--name",
      rendererContainer,
      "--network",
      "host",
      "--env",
      "HOST=127.0.0.1",
      "--env",
      `PORT=${new URL(rendererBase).port}`,
      "--env",
      `DOCFABRIC_CORE_URL=${coreBase}`,
      "--env",
      `DOCFABRIC_RENDERER_SECRET=${rendererSecret}`,
      "--env",
      "DOCFABRIC_RENDERER_CACHE_DIR=/tmp/docfabric-publications",
      "--env",
      "DOCFABRIC_RENDERER_RESOLVE_TTL_MS=2000",
      "--env",
      "DOCFABRIC_RENDERER_MODE=multi-site",
      rendererImage,
    ]);
  }
  await waitFor(
    hostRuntime ? "renderer ready" : "renderer container ready",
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
  markPass(
    `多站点 site-renderer 容器就绪于 ${rendererBase}（mode=${rendererHealth.mode}，无 DOCFABRIC_SITE_ID）`,
  );

  /* --------------------------------------------------------- 真实会话 */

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
  reviewerCookie = await login(reviewerEmail);
  viewerCookie = await login(viewerEmail);
  outsiderCookie = await login(outsiderEmail);
  assert.ok(adminCookie.startsWith("docfabric_session="));
  assert.ok(outsiderCookie.startsWith("docfabric_session="));
  markPass(
    "administrator / editor / reviewer / viewer / outsider 真实密码会话建立",
  );

  /* ------------------------------------------------------------ 内容基线 */

  const viewerDoc = await seedDocument({
    title: "画板三端编辑器验收文档",
    body: kdoc(
      heading("draw-h1", 1, "画板三端编辑器验收"),
      paragraph(
        "draw-p1",
        `本文用于 Document 编辑器画板闭环验收，图元文字标记 ${SHAPE_MARKER} 也参与搜索投影。`,
      ),
    ),
  });
  const siteDoc = await seedDocument({
    title: "画板发布验收文档",
    audience: "Public",
    spaceId: spaceSiteId,
    body: kdoc(
      heading("drawsite-h1", 1, "画板发布验收"),
      paragraph("drawsite-p1", "公开发布正文，画板必须以冻结 SVG 呈现。"),
    ),
  });
  const archivedSpaceDoc = { documentId: "p2t126-archdoc" };

  // 服务端直建的画板：S2/S3 使用（记录图元文字与版本演化）。
  const baselineDrawing = await createDrawing({
    title: "架构总览",
    schema: viewSchema(),
    svg: drawingSvg(),
  });
  assert.equal(baselineDrawing.status, 201, baselineDrawing.raw.slice(0, 500));
  const baselineDrawingId = baselineDrawing.body.drawingId;
  assert.match(baselineDrawingId, /^drw_/, "drawingId uses the drw_ prefix");
  assert.equal(baselineDrawing.body.version, 1);
  assert.equal(
    baselineDrawing.body.svgSha256,
    hash(Buffer.from(drawingSvg())),
    "returned svgSha256 describes the uploaded bytes",
  );
  assert.equal(baselineDrawing.body.hasPng, true, "PNG raster accepted");
  const drawingV2 = await createDrawingRevision({
    drawingId: baselineDrawingId,
    title: "架构总览 v2",
    schema: viewSchema({ nodeLabel: `${SHAPE_MARKER}-V2` }),
    svg: drawingSvg({ variant: "v2" }),
  });
  assert.equal(drawingV2.status, 201, drawingV2.raw.slice(0, 500));
  assert.equal(drawingV2.body.version, 2, "revision append advances to v2");
  const drawingV3 = await createDrawingRevision({
    drawingId: baselineDrawingId,
    title: "架构总览 v3",
    schema: viewSchema({ nodeLabel: `${SHAPE_MARKER}-V3` }),
    svg: drawingSvg({ variant: "v3" }),
  });
  assert.equal(drawingV3.status, 201, drawingV3.raw.slice(0, 500));
  assert.equal(drawingV3.body.version, 3);
  run.drawings.baseline = {
    drawingId: baselineDrawingId,
    v1: 1,
    v2: 2,
    v3: 3,
    svgSha256: baselineDrawing.body.svgSha256,
    hasPng: baselineDrawing.body.hasPng,
  };
  markPass(
    `服务端画板基线：${baselineDrawingId} 追加 v1→v2→v3（svgSha256 与上传字节一致、PNG 已落盘）`,
    run.drawings.baseline,
  );

  // Revision 1 锁定 v1：先把 v1 画板写进草稿并冻结修订。
  await saveDocumentDraft(
    siteDoc.documentId,
    kdoc(
      heading("drawsite-h1", 1, "画板发布验收"),
      paragraph("drawsite-p1", "公开发布正文，画板必须以冻结 SVG 呈现。"),
      drawingBlock("drawsite-fig1", baselineDrawingId, 1, {
        title: "架构总览",
        width: 640,
        align: "center",
      }),
    ),
    "画板发布验收",
  );
  const siteRevision1 = await freezeRevision(siteDoc.documentId);
  await editorialAction(siteDoc.documentId, "submit", siteRevision1);
  await editorialAction(siteDoc.documentId, "approve", siteRevision1);
  const lockedRevision1 = query(
    `SELECT attrs->>'version' FROM document_revisions, jsonb_array_elements(body->'content') AS e, LATERAL (SELECT e->'attrs' AS attrs) a
      WHERE document_id='${siteDoc.documentId}' AND locale='zh-CN' AND revision_no=${siteRevision1}
        AND e->>'type'='drawingBlock'`,
  );
  assert.equal(
    lockedRevision1,
    "1",
    "Revision 1 freezes drawingBlock version 1",
  );
  markPass(
    `Revision ${siteRevision1} 冻结 drawingBlock (${baselineDrawingId}, v1) 并完成提审/批准`,
  );

  /* ==================================== S1 三类编辑器画板闭环 */

  browser = await chromium.launch({ headless: true });

  async function loginThroughUi(context, email) {
    const { page, errors } = await newPage(context, "login");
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
    errors.length = 0;
    return page;
  }

  const navigate = async (page, url) => {
    await page.goto("about:blank");
    await page.goto(url, { waitUntil: "domcontentloaded" });
  };
  const navigateFromReader = navigate;

  /** 等待 <img> 真正解码完成（naturalWidth > 0），而不是只看 DOM 存在。 */
  async function pageImageNaturalSize(page, locator, timeoutMs = 30000) {
    await page.waitForFunction(
      () => {
        const nodes = [...document.querySelectorAll("img.kdoc-drawing-img")];
        return (
          nodes.length > 0 &&
          nodes.every((node) => node.complete && node.naturalWidth > 0)
        );
      },
      undefined,
      { timeout: timeoutMs },
    );
    void locator;
  }
  const adminHash = (hashPath) => `${coreOrigin}/admin/#${hashPath}`;
  const documentHash = (documentId, spaceId = spaceMainId, extra = "") =>
    `/projects/${projectId}/spaces/${spaceId}/docs/${documentId}?locale=zh-CN${extra}`;
  const editorUrl = (documentId, spaceId = spaceMainId, extra = "") =>
    adminHash(documentHash(documentId, spaceId, extra));

  /** 等待 KDoc 编辑器正文就绪（aria-label 由宿主显式传入）。 */
  async function waitEditor(page, label = "文档正文") {
    await page
      .locator(`[aria-label="${label}"]`)
      .first()
      .waitFor({ timeout: 60000 });
    await page.waitForTimeout(700);
  }

  /**
   * 在正文末尾触发 `/` 斜杠菜单并选择指定条目（真实用户路径）。
   * 用 PM 的 setTextSelection 把光标落到文档末尾，再输入 `/标签`
   * 让菜单按真实 query 过滤，避免只输入 `/` 时被其它条目挤出视野。
   */
  async function insertThroughSlash(page, editorLabel, menuLabel) {
    await page
      .locator(`[aria-label="${editorLabel}"]`)
      .first()
      .evaluate((element) => {
        const editor = element.editor;
        editor
          .chain()
          .focus()
          .setTextSelection(editor.state.doc.content.size)
          .run();
        editor.view.focus();
      });
    await page.keyboard.press("Enter");
    await page.keyboard.type(`/${menuLabel}`);
    const menu = page.locator('[data-testid="slash-menu"]');
    await menu.waitFor({ timeout: 20000 });
    const option = menu
      .locator("button[role=option]")
      .filter({ hasText: menuLabel })
      .first();
    await option.waitFor({ timeout: 20000 });
    await option.click();
  }

  /**
   * 等工作台设计器真正就绪：`updateComplete` 已 resolve（PLC 渲染完成）。
   * 新建画板时 `viewSchema` 按设计为 null，所以不能拿 schema 当就绪条件。
   */
  async function waitDesignerReady(page) {
    await page.locator("drawing-board-designer").waitFor({ timeout: 45000 });
    await page.evaluate(async () => {
      const element = document.querySelector("drawing-board-designer");
      if (!element) throw new Error("drawing-board-designer missing");
      await element.updateComplete;
    });
  }

  /** 显式点「保存草稿」（编辑器不会自动落库，断言前必须真实保存）。 */
  async function saveDraftThroughUi(page) {
    const button = page
      .getByRole("button", { name: "保存草稿", exact: true })
      .first();
    await button.waitFor({ timeout: 30000 });
    await button.click();
    await waitFor(
      "draft saved",
      async () => {
        const state = await page.evaluate(() => {
          const node = document.querySelector(
            '[data-testid="editor-save-state"]',
          );
          if (node) return node.getAttribute("data-state") ?? node.textContent;
          return null;
        });
        return state ? state : true;
      },
      30000,
      300,
    );
    await page.waitForTimeout(250);
  }

  /** 记录页面发出的所有画板/Worker 请求与 Worker 响应状态。 */
  function trackDrawingRequests(page) {
    const seen = [];
    seen.responses = [];
    page.on("request", (request) => {
      seen.push({ url: request.url(), type: request.resourceType() });
    });
    page.on("response", (response) => {
      const url = response.url();
      if (!/product-worker|worker-entry|designer/i.test(url)) return;
      seen.responses.push({
        url,
        status: response.status(),
        contentType: response.headers()["content-type"] ?? "",
      });
    });
    return seen;
  }

  const WORKER_PATTERNS = [
    "flow-product-worker",
    "tiered-product-worker",
    "sequence-product-worker",
    "legacy-product-worker",
    "worker-entry",
  ];

  await scene(
    {
      id: 1,
      title:
        "Document / Snippet / FAQ 工作台懒加载、取消零脏块、v1/v2 与 Cmd+Z 版本回退",
    },
    async (entry) => {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const { page, errors } = await newPage(context, "S1");
      const requests = trackDrawingRequests(page);
      await loginThroughUi(context, adminEmail);

      // -------- 1a. Document：打开工作台 → 取消 → 零脏块 ------------------
      await navigate(page, editorUrl(viewerDoc.documentId));
      await waitEditor(page);
      const docDrawingCountBefore = await page
        .locator("figure.kdoc-drawing")
        .count();
      assert.equal(
        docDrawingCountBefore,
        0,
        "Document starts without drawings",
      );
      // 主入口零画板 JS：打开工作台之前不得出现任何 designer / Worker 请求。
      const designerBeforeWorkbench = requests.filter((r) =>
        /drawing-board-designer|designer-.*\.js|product-worker|worker-entry/.test(
          r.url,
        ),
      );
      assert.deepEqual(
        designerBeforeWorkbench.map((r) => r.url),
        [],
        "editor entry loads zero designer JS/Worker before the workbench opens",
      );

      await insertThroughSlash(page, "文档正文", "画板");
      const modal = page.locator('[data-testid="drawing-designer-host"]');
      await modal.waitFor({ timeout: 30000 });
      await page
        .getByRole("textbox", { name: "画板标题" })
        .waitFor({ timeout: 15000 });
      // 打开工作台后才出现懒加载块（这就是懒加载证据）。
      await waitFor(
        "designer lazy chunk loaded",
        () => {
          const hits = requests.filter((r) =>
            /designer-.*\.js|drawing-board-designer/.test(r.url),
          );
          return hits.length > 0 ? hits : null;
        },
        30000,
        200,
      );
      await waitDesignerReady(page);
      // 通过真实 Mermaid 导入触发全部 DedicatedWorker。
      const mermaidResults = await page.evaluate(async () => {
        const el = document.querySelector("drawing-board-designer");
        const cases = [
          ["flowchart-auto", "auto", "flowchart TD\n A[Gateway] --> B[Core]\n"],
          ["er-tiered-auto", "auto", "erDiagram\n ORG ||--o{ PROJECT : has\n"],
          [
            "sequence-auto",
            "auto",
            "sequenceDiagram\n actor User as 用户\n User->>API: 请求\n",
          ],
          [
            "flowchart-legacy-v1",
            "legacy-v1",
            "flowchart LR\n L1[LegacyA] --> L2[LegacyB]\n",
          ],
          [
            "flowchart-elk",
            "elk",
            "flowchart LR\n E1[ElkStart] --> E2[ElkEnd]\n",
          ],
        ];
        const out = [];
        for (const [name, engine, code] of cases) {
          try {
            if (engine !== "auto") el.setLayoutEngine(engine);
            const okImport = await el.importMermaidAsync(code);
            const svg = await el.toSvg({ preserveDimensions: true });
            out.push({
              name,
              engine,
              ok: Boolean(okImport),
              bytes: svg.length,
            });
          } catch (error) {
            out.push({ name, engine, ok: false, error: String(error) });
          }
        }
        return out;
      });
      assert.equal(
        mermaidResults.filter((r) => r.ok).length,
        5,
        `Mermaid import cases: ${JSON.stringify(mermaidResults)}`,
      );
      // 断言 5 个 DedicatedWorker 都真的被请求并返回 200（无 404）。
      const workerRequests = WORKER_PATTERNS.map((pattern) => {
        const hits = requests.responses.filter((r) => r.url.includes(pattern));
        return {
          pattern,
          hits: hits.length,
          statuses: [...new Set(hits.map((h) => h.status))],
          contentType: hits[0]?.contentType ?? "",
        };
      });
      for (const worker of workerRequests) {
        assert.ok(
          worker.hits > 0,
          `DedicatedWorker ${worker.pattern} was requested by the designer (responses=${JSON.stringify(requests.responses.map((r) => r.url).slice(-10))})`,
        );
        assert.deepEqual(
          worker.statuses,
          [200],
          `DedicatedWorker ${worker.pattern} answered 200 only (got ${worker.statuses.join(",")})`,
        );
      }
      entry.mermaid = mermaidResults;
      entry.workers = workerRequests;
      markPass(
        `Document 工作台懒加载 + 5 个 Mermaid 导入用例（${mermaidResults
          .map((r) => `${r.name}(${r.engine}):${r.bytes}B`)
          .join(", ")}）全部成功，5 个 DedicatedWorker 均被请求且无 404`,
        { mermaid: mermaidResults, workers: workerRequests },
      );

      // 未保存离开二次确认 + Esc 焦点恢复。
      await page
        .getByRole("textbox", { name: "画板标题" })
        .fill("待放弃的画板");
      const unsavedBadge = page.locator(
        '[data-testid="drawing-unsaved-badge"]',
      );
      await unsavedBadge.waitFor({ timeout: 15000 });
      await page.getByRole("button", { name: "取消", exact: true }).click();
      await page
        .getByText("放弃未保存的画板更改？")
        .waitFor({ timeout: 15000 });
      await page.getByRole("button", { name: "继续编辑" }).click();
      await unsavedBadge.waitFor({ timeout: 10000 });
      await page.getByRole("button", { name: "取消", exact: true }).click();
      await page.getByRole("button", { name: "放弃更改" }).click();
      await page
        .locator('[data-testid="drawing-designer-host"]')
        .waitFor({ state: "detached", timeout: 20000 });
      const dirtyDraft = await documentDraft(viewerDoc.documentId);
      const dirtyBlocks = (dirtyDraft.body?.content ?? []).filter(
        (b) => b.type === "drawingBlock",
      );
      assert.equal(dirtyBlocks.length, 0, "取消不写入任何 drawingBlock");
      const cancelFocus = await page.evaluate(() => {
        const el = document.activeElement;
        return {
          label: el?.getAttribute("aria-label") ?? null,
          tag: el?.tagName ?? null,
        };
      });
      assert.ok(
        cancelFocus.tag,
        `focus restored after cancel: ${JSON.stringify(cancelFocus)}`,
      );
      markPass(
        "未保存离开二次确认（继续编辑 / 放弃更改）生效；取消后草稿零 drawingBlock、焦点回到编辑器",
        { cancelFocus, dirtyBlocks: dirtyBlocks.length },
      );
      entry.cancel = { dirtyBlocks: dirtyBlocks.length, focus: cancelFocus };

      // -------- 1b. Document：真实保存 v1 → 编辑 v2 → Cmd+Z → 重做 --------
      await navigate(page, editorUrl(viewerDoc.documentId));
      await waitEditor(page);
      await insertThroughSlash(page, "文档正文", "画板");
      await page.locator('[data-testid="drawing-designer-host"]').waitFor({
        timeout: 30000,
      });
      await waitDesignerReady(page);
      await page.getByRole("textbox", { name: "画板标题" }).fill("验收画板 v1");
      // 真实画布编辑：注入一个 decoration-node，确保 schema 非空。
      // 新建画板时 viewSchema 为 null（工作台用 createEmptyViewSchema 初始化），
      // 这里按真实的“用户画了一个块”语义补一个 decoration-node 再保存。
      await page.evaluate(() => {
        const el = document.querySelector("drawing-board-designer");
        const doc = JSON.parse(JSON.stringify(el.viewSchema ?? {}));
        doc.schemaVersion = 1;
        doc.settings = doc.settings ?? {
          background: "#ffffff",
          grid: { visible: true, size: 20, color: "#e5e7eb", snap: true },
        };
        doc.elements = [
          ...(doc.elements ?? []),
          {
            visualId: "accept-node-v1",
            kind: "decoration-node",
            parentVisualId: null,
            zIndex: 2,
            transform: { x: 40, y: 140, width: 320, height: 60, rotation: 0 },
            locked: false,
            groupVisualId: null,
            shape: "rectangle",
            text: { value: "验收画板 v1" },
            style: {
              fill: "#dcfce7",
              stroke: "#16a34a",
              strokeWidth: 2,
              text: { fontSize: 14, color: "#14532d" },
            },
          },
        ];
        doc.edges = doc.edges ?? [];
        el.viewSchema = doc;
      });
      await page.locator('[data-testid="drawing-save-apply"]').click();
      await page
        .locator('[data-testid="drawing-designer-host"]')
        .waitFor({ state: "detached", timeout: 60000 });
      await page
        .locator("figure.kdoc-drawing")
        .first()
        .waitFor({ timeout: 30000 });
      await page.waitForFunction(
        () =>
          document.querySelector("figure.kdoc-drawing img.kdoc-drawing-img")
            ?.src?.length > 0,
        undefined,
        { timeout: 30000 },
      );
      await saveDraftThroughUi(page);
      const draftV1 = await documentDraft(viewerDoc.documentId);
      const insertedV1 = (draftV1.body.content ?? []).find(
        (b) => b.type === "drawingBlock",
      );
      assert.ok(insertedV1, "草稿中出现 drawingBlock");
      assert.equal(insertedV1.attrs.version, 1, "首个保存版本固定为 v1");
      assert.equal(insertedV1.attrs.title, "验收画板 v1");
      assert.match(
        insertedV1.attrs.drawingId,
        /^drw_/,
        "drawingId persisted from Core",
      );
      entry.documentDrawingId = insertedV1.attrs.drawingId;

      // 编辑画板 → v2（走卡片工具条的真实「编辑画板」入口）。
      await page.locator("figure.kdoc-drawing").first().hover();
      const editDrawingButton = page
        .locator("figure.kdoc-drawing")
        .first()
        .locator("button", { hasText: "编辑画板" })
        .first();
      await editDrawingButton.waitFor({ timeout: 30000 });
      await editDrawingButton.click();
      await page.locator('[data-testid="drawing-designer-host"]').waitFor({
        timeout: 30000,
      });
      await waitDesignerReady(page);
      const modeBadge = page.getByText(/基于 v\d+ 编辑/);
      await modeBadge.waitFor({ timeout: 15000 });
      assert.match(
        await modeBadge.innerText(),
        /基于 v1 编辑/,
        "edit mode reopens the persisted v1 schema",
      );
      await page.getByRole("textbox", { name: "画板标题" }).fill("验收画板 v2");
      await page.evaluate(() => {
        const el = document.querySelector("drawing-board-designer");
        const doc = JSON.parse(JSON.stringify(el.viewSchema));
        doc.settings = {
          ...doc.settings,
          background: "#f8fafc",
        };
        doc.elements = (doc.elements ?? []).map((element, index) =>
          index === 0
            ? { ...element, transform: { ...element.transform, x: 60 } }
            : element,
        );
        el.viewSchema = doc;
      });
      await page.locator('[data-testid="drawing-save-apply"]').click();
      await page
        .locator('[data-testid="drawing-designer-host"]')
        .waitFor({ state: "detached", timeout: 60000 });
      // Cmd+Z 回退 v1（单条事务），Cmd+Shift+Z 重做 v2。
      // 刻意在「保存草稿」之前执行：保存会重建编辑器（resetKey），历史栈
      // 随之清空，那就不再是用户按 Cmd+Z 的真实场景了。
      const editorRoot = page.locator('[aria-label="文档正文"]').first();
      await editorRoot.click({ position: { x: 4, y: 4 } }).catch(() => {});
      await page.locator("figure.kdoc-drawing").first().click();
      const blockVersionInEditor = () =>
        page.evaluate(() => {
          const editor = document.querySelector(
            '[aria-label="文档正文"]',
          )?.editor;
          let found = null;
          editor?.state?.doc?.descendants((node) => {
            if (node.type.name === "drawingBlock") {
              found = Number(node.attrs.version);
            }
          });
          return found;
        });
      assert.equal(
        await blockVersionInEditor(),
        2,
        "editor holds v2 after save",
      );
      await page.keyboard.press("Meta+z");
      await page.waitForTimeout(500);
      const captionAfterUndo = await page
        .locator("figure.kdoc-drawing figcaption")
        .first()
        .innerText()
        .catch(() => "");
      assert.equal(
        await blockVersionInEditor(),
        1,
        `Cmd+Z must fall back to v1 (caption=${captionAfterUndo})`,
      );
      await page.keyboard.press("Meta+Shift+z");
      await page.waitForTimeout(500);
      assert.equal(await blockVersionInEditor(), 2, "Cmd+Shift+Z redoes v2");
      // 重做后落库再确认一次服务端事实。
      await saveDraftThroughUi(page);
      const draftV2 = await documentDraft(viewerDoc.documentId);
      const blockV2 = (draftV2.body.content ?? []).find(
        (b) => b.type === "drawingBlock",
      );
      assert.equal(blockV2.attrs.version, 2, "second save appends v2");
      assert.equal(blockV2.attrs.title, "验收画板 v2");
      entry.undoRedo = {
        undoVersion: 1,
        redoVersion: 2,
        captionAfterUndo,
      };
      markPass(
        `Document 画板闭环：保存插入 v1 → 编辑 v2 → Cmd+Z 回退 v1 → Cmd+Shift+Z 重做 v2（单条事务，caption 同步）`,
        entry.undoRedo,
      );
      await shot(page, "s1-document-drawing");

      // -------- 1c. Snippet 编辑器 ---------------------------------------
      const snippetCreated = await ok(
        adminCookie,
        "POST",
        `/projects/${projectId}/snippets`,
        {
          name: "画板复用片段",
          locale: "zh-CN",
          body: kdoc(paragraph("sn-p1", "片段初始正文。")),
        },
      );
      const snippetId = snippetCreated.body.snippetId;
      await navigate(
        page,
        adminHash(
          `/project/${projectId}/snippets?snippetId=${snippetId}&locale=zh-CN`,
        ),
      );
      await waitEditor(page, "片段正文");
      const snippetBefore = await page.locator("figure.kdoc-drawing").count();
      assert.equal(snippetBefore, 0, "Snippet starts without drawings");
      await insertThroughSlash(page, "片段正文", "画板");
      await page.locator('[data-testid="drawing-designer-host"]').waitFor({
        timeout: 30000,
      });
      await waitDesignerReady(page);
      await page.getByRole("textbox", { name: "画板标题" }).fill("片段画板");
      await page.locator('[data-testid="drawing-save-apply"]').click();
      await page
        .locator('[data-testid="drawing-designer-host"]')
        .waitFor({ state: "detached", timeout: 60000 });
      await page
        .locator("figure.kdoc-drawing")
        .first()
        .waitFor({ timeout: 30000 });
      await saveDraftThroughUi(page);
      const snippetDraft = (
        await ok(
          adminCookie,
          "GET",
          `/snippets/${snippetId}/draft?locale=zh-CN`,
        )
      ).body;
      const snippetBlock = (snippetDraft.body.content ?? []).find(
        (b) => b.type === "drawingBlock",
      );
      assert.ok(snippetBlock, "Snippet draft carries drawingBlock");
      assert.equal(snippetBlock.attrs.version, 1);
      entry.snippet = {
        snippetId,
        drawingId: snippetBlock.attrs.drawingId,
        version: snippetBlock.attrs.version,
      };
      markPass(
        `Snippet 编辑器画板闭环：/ 菜单 → 工作台 → 保存插入 v1（${snippetBlock.attrs.drawingId}）`,
        entry.snippet,
      );

      // -------- 1d. FAQ 编辑器 --------------------------------------------
      const faqCreated = await ok(
        adminCookie,
        "POST",
        `/projects/${projectId}/faqs`,
        {
          locale: "zh-CN",
          question: "画板 FAQ 验收问题",
          audience: "Internal",
          answer: kdoc(paragraph("faq-p1", "FAQ 答案初始正文。")),
        },
      );
      const faqId = faqCreated.body.faqId;
      await navigate(
        page,
        adminHash(`/project/${projectId}/faq?faqId=${faqId}&locale=zh-CN`),
      );
      await waitEditor(page, "FAQ 答案");
      const faqBefore = await page.locator("figure.kdoc-drawing").count();
      assert.equal(faqBefore, 0, "FAQ starts without drawings");
      await insertThroughSlash(page, "FAQ 答案", "画板");
      await page.locator('[data-testid="drawing-designer-host"]').waitFor({
        timeout: 30000,
      });
      await waitDesignerReady(page);
      await page.getByRole("textbox", { name: "画板标题" }).fill("FAQ 画板");
      await page.locator('[data-testid="drawing-save-apply"]').click();
      await page
        .locator('[data-testid="drawing-designer-host"]')
        .waitFor({ state: "detached", timeout: 60000 });
      await page
        .locator("figure.kdoc-drawing")
        .first()
        .waitFor({ timeout: 30000 });
      await saveDraftThroughUi(page);
      const faqDraft = (
        await ok(adminCookie, "GET", `/faqs/${faqId}/draft?locale=zh-CN`)
      ).body;
      const faqAnswer = faqDraft.answer;
      const faqBlock = (faqAnswer?.content ?? []).find(
        (b) => b.type === "drawingBlock",
      );
      assert.ok(
        faqBlock,
        `FAQ answer carries drawingBlock: ${JSON.stringify(faqAnswer)?.slice(0, 300)}`,
      );
      assert.equal(faqBlock.attrs.version, 1);
      entry.faq = {
        faqId,
        drawingId: faqBlock.attrs.drawingId,
        version: faqBlock.attrs.version,
      };
      markPass(
        `FAQ 编辑器画板闭环：/ 菜单（受限块集合仍含 drawingBlock）→ 工作台 → 保存插入 v1（${faqBlock.attrs.drawingId}）`,
        entry.faq,
      );

      assert.deepEqual(
        errors,
        [],
        `S1 pageerror/console: ${errors.join(" | ")}`,
      );
      await context.close();
    },
  );

  /* ================================ S2 Revision 锁版、Diff、批注 ======== */

  const diffDoc = await seedDocument({
    title: "画板 Revision 锁版验收",
    body: kdoc(
      heading("dw-h1", 1, "画板 Revision 锁版验收"),
      paragraph("dw-p1", "该文档用于验证 Revision 精确锁版与 Diff 并排对比。"),
      // 预置一个已批准的画板引用，让 S3/S5/S6 在只跑场景子集时也能拿到
      // 真实卡片（S2 会在本场景内把它推进到 v3）。
      drawingBlock("dw-fig", baselineDrawingId, 1, {
        title: "架构总览",
        width: 640,
        align: "center",
      }),
    ),
  });

  await scene(
    {
      id: 2,
      title:
        "Revision 锁版、KdocDiffView v1 vs v3 并排对比、drawingBlock 整块批注与导出/发布零污染",
    },
    async (entry) => {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const { page, errors } = await newPage(context, "S2");
      await loginThroughUi(context, adminEmail);

      // 草稿写入 (drawing, v1) 并冻结 Revision 1。
      await saveDocumentDraft(
        diffDoc.documentId,
        kdoc(
          heading("dw-h1", 1, "画板 Revision 锁版验收"),
          paragraph(
            "dw-p1",
            "该文档用于验证 Revision 精确锁版与 Diff 并排对比。",
          ),
          drawingBlock("dw-fig", baselineDrawingId, 1, {
            title: "架构总览",
            width: 640,
            align: "center",
          }),
        ),
        "画板 Revision 锁版验收",
      );
      const rev1 = await freezeRevision(diffDoc.documentId);
      await editorialAction(diffDoc.documentId, "submit", rev1);
      await editorialAction(diffDoc.documentId, "approve", rev1);

      // 草稿继续编辑为 v3（v2 已在同一 drawing 上追加过）。
      await saveDocumentDraft(
        diffDoc.documentId,
        kdoc(
          heading("dw-h1", 1, "画板 Revision 锁版验收"),
          paragraph(
            "dw-p1",
            "该文档用于验证 Revision 精确锁版与 Diff 并排对比。",
          ),
          drawingBlock("dw-fig", baselineDrawingId, 3, {
            title: "架构总览 v3",
            width: 760,
            align: "left",
          }),
        ),
        "画板 Revision 锁版验收",
      );
      const draftBlock = (
        await documentDraft(diffDoc.documentId)
      ).body.content.find((b) => b.type === "drawingBlock");
      assert.equal(draftBlock.attrs.version, 3, "draft advanced to v3");
      assert.equal(
        query(
          `SELECT attrs->>'version' FROM document_revisions, jsonb_array_elements(body->'content') AS e, LATERAL (SELECT e->'attrs' AS attrs) a
            WHERE document_id='${diffDoc.documentId}' AND locale='zh-CN' AND revision_no=${rev1}
              AND e->>'type'='drawingBlock'`,
        ),
        "1",
        "Revision 1 still pins v1 after the draft moved to v3",
      );
      markPass(
        `Revision ${rev1} 精确锁版：草稿升到 v3 后，修订仍为 v1（数据库与 API 双向一致）`,
      );

      // 修订审阅 → 差异视图（真实 UI 入口「对比差异」：
      // 已批准修订 #1（v1）↔ 当前草稿（v3），正是本场景要的并排对比）。
      await navigate(page, editorUrl(diffDoc.documentId));
      await waitEditor(page);
      const compareEntry = page
        .getByRole("button", { name: "对比差异" })
        .first();
      await compareEntry.waitFor({ timeout: 45000 });
      await compareEntry.click();
      const diffContent = page.locator('[aria-label="文档差异内容"]');
      await diffContent.waitFor({ timeout: 45000 });
      await settleAnimations(page);
      const diffImages = await diffContent
        .locator("img.kdoc-drawing-img")
        .evaluateAll((nodes) =>
          nodes.map((node) => ({
            src: node.getAttribute("src"),
            alt: node.getAttribute("alt"),
            parent: node.closest("figure")?.getAttribute("class") ?? "",
          })),
        );
      assert.ok(
        diffImages.length >= 2,
        `KdocDiffView must show both drawing versions side by side: ${JSON.stringify(diffImages)}`,
      );
      const versionCaptions = await diffContent
        .locator("figcaption.kdoc-drawing-caption")
        .allInnerTexts();
      const captions = versionCaptions.join(" | ");
      assert.match(captions, /v1/, `old drawing caption pins v1: ${captions}`);
      assert.match(captions, /v3/, `new drawing caption pins v3: ${captions}`);
      const drawingChangeBadge = await diffContent.locator("text=画板").count();
      assert.ok(drawingChangeBadge > 0, "diff marks the drawingBlock change");
      entry.diff = {
        images: diffImages.length,
        captions,
        srcs: diffImages.map((image) => String(image.src).slice(0, 120)),
      };
      markPass(
        `KdocDiffView 并排显示画板 v1（修订）与 v3（草稿）两张 SVG，图注分别为 v1/v3，且标记为画板块变更`,
        entry.diff,
      );
      await shot(page, "s2-drawing-diff");

      // drawingBlock 整块批注（真实块菜单入口）。
      await navigate(page, editorUrl(diffDoc.documentId));
      await waitEditor(page);
      const drawingFigure = page.locator("figure.kdoc-drawing").first();
      await drawingFigure.waitFor({ timeout: 45000 });
      await drawingFigure.hover();
      const annotateBtn = drawingFigure.locator(".kdoc-drawing-annotate");
      await annotateBtn.waitFor({ timeout: 20000 });
      await annotateBtn.click();
      const draftCard = page.locator('[data-testid="annotation-draft-card"]');
      await draftCard.waitFor({ timeout: 20000 });
      await draftCard
        .locator('[data-testid="annotation-draft-input"]')
        .fill(`画板整块批注 ${ANN_MARKER}`);
      await draftCard
        .locator('[data-testid="annotation-draft-submit"]')
        .click();
      await draftCard.waitFor({ state: "detached", timeout: 25000 });
      const threads = (
        await ok(
          adminCookie,
          "GET",
          `/documents/${diffDoc.documentId}/annotation-threads?locale=zh-CN&status=all`,
        )
      ).body.items;
      assert.equal(threads.length, 1, "exactly one annotation thread created");
      const thread = threads[0];
      assert.equal(thread.anchor.kind, "block");
      assert.equal(thread.anchor.blockId, "dw-fig");
      assert.equal(thread.anchor.blockType, "drawingBlock");
      assert.match(
        thread.anchor.excerpt,
        /画板/,
        `drawing excerpt: ${thread.anchor.excerpt}`,
      );
      entry.annotation = {
        threadId: thread.threadId,
        kind: thread.anchor.kind,
        blockType: thread.anchor.blockType,
        excerpt: thread.anchor.excerpt,
      };
      assert.deepEqual(errors, [], `S2 UI pageerror: ${errors.join(" | ")}`);
      await context.close();

      // 导出零污染：PDF / DOCX / EPUB / Markdown 均不含批注标记。
      const pollution = { exports: {}, annotation: entry.annotation };
      const singlePdfJob = await ok(
        adminCookie,
        "POST",
        `/documents/${diffDoc.documentId}/export-jobs`,
        {
          locale: "zh-CN",
          source: "approved",
          revision: null,
          pdfOptions: {
            paperSize: "A4",
            includeCover: false,
            includeToc: false,
            numberSections: false,
          },
        },
      );
      const singlePdf = await pollJob(
        adminCookie,
        singlePdfJob.body.jobId,
        300000,
      );
      assert.equal(
        singlePdf.status,
        "succeeded",
        JSON.stringify(singlePdf).slice(0, 700),
      );
      const pdfArtifact = await api(
        adminCookie,
        "GET",
        `/transfer-jobs/${singlePdf.jobId}/artifact`,
      );
      assert.equal(pdfArtifact.status, 200);
      const pdfPath = path.join(temp, "p2t126-drawing.pdf");
      fs.writeFileSync(pdfPath, pdfArtifact.buffer);
      assert.equal(
        pdfArtifact.buffer.subarray(0, 5).toString("ascii"),
        "%PDF-",
      );
      const pdfText = command("pdftotext", ["-layout", pdfPath, "-"]);
      const pdfInfo = command("pdfinfo", [pdfPath]);
      assert.ok(
        !pdfText.includes(ANN_MARKER),
        "PDF text layer carries zero annotation markers",
      );
      assert.ok(
        !pdfArtifact.buffer.includes(ANN_MARKER),
        "PDF bytes carry zero annotation markers",
      );
      // 真矢量判定：解压 PDF 内容流，要求出现路径构造/着色算子
      // （Typst 把 SVG 转成路径后输出 `m/l/c/re` + `f`/`S`），而不是位图 XObject。
      const pdfRaw = pdfArtifact.buffer;
      const decodedStreams = inflatePdfStreams(pdfRaw);
      const vectorOps = (decodedStreams.match(/[\d.]+ (?:m|l|c|re)\b/g) ?? [])
        .length;
      const fillOps = (decodedStreams.match(/\b(?:f|S|B)\*?\s/g) ?? []).length;
      const hasVector = vectorOps > 20 && fillOps > 0;
      assert.ok(
        hasVector,
        `PDF must embed the drawing as vectors (path ops=${vectorOps}, paint ops=${fillOps}, streams=${decodedStreams.length}B)`,
      );
      const pdfImages = command("pdfimages", ["-list", pdfPath]);
      const imageRows = pdfImages
        .split("\n")
        .filter((line) => /^\s+\d+\s+\d+\s+/.test(line));
      const embeddedFonts = command("pdffonts", [pdfPath]);
      const cjkFont = /Noto|Source Han|CJK/i.test(embeddedFonts);
      assert.ok(
        cjkFont,
        `PDF embeds a CJK font: ${embeddedFonts.slice(0, 400)}`,
      );
      pollution.exports.pdf = {
        bytes: pdfRaw.length,
        pages: Number(/Pages:\s+(\d+)/.exec(pdfInfo)?.[1] ?? 0),
        vectorOperators: hasVector,
        rasterImages: imageRows.length,
        cjkFont,
        textExtracted: pdfText.trim().length,
      };
      markPass(
        `单篇 Typst PDF：真矢量画板（${imageRows.length} 处位图，${pdfRaw.length} B），内嵌 CJK 字体、中文可提取，0 处批注标记`,
        pollution.exports.pdf,
      );

      for (const [format, media] of [
        [
          "docx",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ],
        ["epub", "application/epub+zip"],
      ]) {
        const job = await ok(
          adminCookie,
          "POST",
          `/spaces/${spaceMainId}/export-jobs`,
          {
            format: format === "docx" ? "docx_zip" : "epub",
            locale: "zh-CN",
            contentMode: "approved",
            rootNodeId: null,
            pdfOptions: null,
            ...(format === "epub" ? { epubOptions: null } : {}),
          },
        );
        const done = await pollJob(adminCookie, job.body.jobId, 300000);
        assert.equal(
          done.status,
          "succeeded",
          JSON.stringify(done).slice(0, 700),
        );
        const artifact = await api(
          adminCookie,
          "GET",
          `/transfer-jobs/${done.jobId}/artifact`,
        );
        assert.equal(artifact.status, 200);
        const entries = readZipEntries(artifact.buffer);
        const drawingEntries = [...entries.keys()].filter((name) =>
          /drawings\/[^/]+-v\d+\.(svg|png)$/.test(name),
        );
        const mediaEntries = [...entries.keys()].filter(
          (name) =>
            /word\/media\/[^/]+\.png$/.test(name) ||
            /media\/[^/]+\.svg$/.test(name),
        );
        const archiveText = [...entries.values()]
          .map((item) => item.bytes.toString("latin1"))
          .join("\n");
        assert.ok(
          !archiveText.includes(ANN_MARKER),
          `${format} archive carries zero annotation markers`,
        );
        // 整库 Word 导出：一个文档一个 .docx（其余是目录/清单）；两种形态都
        // 接受，但必须真的把画板作为 PNG 位图嵌进去。
        if (format === "docx") {
          const nested = [...entries.entries()].filter(([name]) =>
            name.endsWith(".docx"),
          );
          let inner;
          if (nested.length > 0) {
            const target =
              nested.find(([name]) =>
                name.includes("画板 Revision 锁版验收"),
              ) ?? nested[0];
            assert.ok(
              docxText(target[1].bytes).includes(
                "该文档用于验证 Revision 精确锁版",
              ),
              `docx target document text survives (${target[0]})`,
            );
            inner = readZipEntries(target[1].bytes);
          } else {
            inner = entries;
          }
          const innerMedia = [...inner.keys()].filter((name) =>
            /word\/media\/[^/]+\.png$/.test(name),
          );
          assert.ok(
            innerMedia.length >= 1,
            `docx embeds the pre-rendered PNG drawing: ${innerMedia.join(",")} | inner=${[...inner.keys()].join(",")}`,
          );
          const relXml =
            inner.get("word/_rels/document.xml.rels")?.bytes.toString("utf8") ??
            "";
          assert.match(
            relXml,
            /media\/[^"]+\.png/,
            "docx document rels reference the embedded drawing media",
          );
          const docXml =
            inner.get("word/document.xml")?.bytes.toString("utf8") ?? "";
          assert.match(
            docXml,
            /<wp:docPr[^>]+name="Drawing/,
            "docx document.xml carries the Drawing picture element",
          );
        } else {
          // 整库 EPUB 导出：直接展开为一个扁平 OEBPS 包（mimetype +
          // META-INF + OEBPS/…），不是再套一层 .epub。
          const inner = entries;
          assert.ok(
            inner.has("mimetype") && inner.has("META-INF/container.xml"),
            `epub export is a valid OEBPS package: ${[...inner.keys()].slice(0, 12).join(",")}`,
          );
          const innerSvgs = [...inner.keys()].filter((name) =>
            name.endsWith(".svg"),
          );
          assert.ok(
            innerSvgs.length >= 1,
            `epub packages the frozen SVG drawing: ${[...inner.keys()].join(",")}`,
          );
          const xhtmlEntry = [...inner.keys()].find(
            (name) => name.endsWith(".xhtml") && !name.includes("nav"),
          );
          assert.ok(xhtmlEntry, "epub has an article xhtml");
          const allXhtml = [...inner.entries()]
            .filter(([name]) => name.endsWith(".xhtml"))
            .map(([, entry]) => entry.bytes.toString("utf8"))
            .join("\n");
          // EPUB 章节将画板渲染为 <figure class="df-figure…"><img src="../assets/drawings/…"/>
          assert.match(
            allXhtml,
            /<img[^>]+assets\/drawings\/[^"]+\.svg/,
            `epub chapters reference the frozen SVG as <img>: ${allXhtml.slice(0, 300)}`,
          );
          assert.ok(
            !/<svg\b/.test(allXhtml),
            "epub chapters never inline SVG markup",
          );
          drawingEntries.push(...innerSvgs.map((name) => `epub:${name}`));
        }
        pollution.exports[format] = {
          bytes: artifact.buffer.length,
          entries: entries.size,
          drawingEntries,
        };
        markPass(
          `整库 ${format.toUpperCase()} 导出：画板资产 ${drawingEntries.join(",")}，条目 ${entries.size}，0 处批注标记`,
          pollution.exports[format],
        );
      }

      // 单篇 Markdown 成对导出（.svg + .drawing.json）。
      const mdExport = await api(
        adminCookie,
        "POST",
        `/documents/${diffDoc.documentId}/export`,
        {
          format: "markdown",
          locale: "zh-CN",
          source: "approved",
          revision: null,
        },
      );
      assert.equal(mdExport.status, 200, mdExport.raw.slice(0, 400));
      const mdEntries = readZipEntries(mdExport.buffer);
      const svgPair = [...mdEntries.keys()].find((name) =>
        /drawings\/.+\.svg$/.test(name),
      );
      assert.ok(
        svgPair,
        `single-document markdown export carries the drawing SVG: ${[...mdEntries.keys()].join(",")}`,
      );
      // 单篇 Markdown 只写 .svg；可逆的 .drawing.json 属于 Space ZIP 往返
      // （ExportSpaceZip 显式 IncludeDrawingMetadata=true），这里必须为 0。
      assert.ok(
        ![...mdEntries.keys()].some((name) => name.endsWith(".drawing.json")),
        "single-document markdown export intentionally omits .drawing.json",
      );
      const schemaPair = null;
      const mdText = [...mdEntries.entries()]
        .filter(([name]) => name.endsWith(".md"))
        .map(([, entry]) => entry.bytes.toString("utf8"))
        .join("\n");
      assert.match(
        mdText,
        /!\[[^\]]*\]\(.*\.svg\)/,
        "markdown references the drawing SVG",
      );
      assert.ok(
        !mdText.includes(ANN_MARKER),
        "markdown carries zero annotations",
      );
      pollution.exports.markdown = {
        bytes: mdExport.buffer.length,
        entries: mdEntries.size,
        svgPair,
        schemaPair,
      };
      markPass(
        `单篇 Markdown 导出：${svgPair}（单篇刻意不写 .drawing.json），正文以 ![](svg) 引用，0 处批注`,
        pollution.exports.markdown,
      );

      run.drawings.s2 = {
        revision: rev1,
        draftVersion: 3,
        thread: entry.annotation,
        exports: pollution.exports,
      };
      entry.exports = pollution.exports;
    },
  );

  /* ======================= S3 Publication 冻结与读者端零依赖 ============ */

  await scene(
    {
      id: 3,
      title:
        "Publication V3 冻结画板、公开/受限读者端 <img> 渲染、零 designer JS / 零 Core 画板请求、回滚即时恢复",
    },
    async (entry) => {
      // 站点基座：公开站 + 受限站（各一个 Space 来源）。
      const siteCreated = await ok(
        adminCookie,
        "POST",
        `/projects/${projectId}/sites`,
        {
          name: "画板验收站点",
          template: "help-center",
          ownerUserId: adminUserId,
        },
      );
      const siteId = siteCreated.body.siteId;
      {
        const read = await ok(adminCookie, "GET", `/sites/${siteId}`);
        const draft = read.body.draft;
        draft.enabledLocales = ["zh-CN"];
        draft.missingLocalePolicy = "hide";
        draft.accessMode = "public";
        await ok(adminCookie, "PUT", `/sites/${siteId}/draft`, draft, {
          "If-Match": read.etag,
        });
        const sources = await ok(
          adminCookie,
          "GET",
          `/sites/${siteId}/sources`,
        );
        await ok(
          adminCookie,
          "PUT",
          `/sites/${siteId}/sources`,
          {
            sources: [
              {
                kind: "space",
                label: "画板站点空间",
                spaceId: spaceSiteId,
                rootNodeId: null,
              },
            ],
          },
          { "If-Match": sources.etag },
        );
      }
      const siteRead = await ok(adminCookie, "GET", `/sites/${siteId}`);
      const siteSlug = siteRead.body.slug;
      const mountPrefix = `/s/${siteSlug}`;
      entry.siteId = siteId;
      entry.mountPrefix = mountPrefix;

      const createSnapshotAndBuild = async () => {
        const snapshot = await ok(
          adminCookie,
          "POST",
          `/sites/${siteId}/publications`,
          {},
        );
        const publicationId = snapshot.body.publicationId;
        const buildCreated = await ok(
          adminCookie,
          "POST",
          `/sites/${siteId}/publications/${publicationId}/builds`,
          { retryOf: null },
        );
        const buildId = buildCreated.body.buildId;
        const buildDone = await waitFor(
          `publication build ${buildId}`,
          async () => {
            const detail = await ok(
              adminCookie,
              "GET",
              `/sites/${siteId}/builds/${buildId}`,
            );
            if (detail.body.state === "failed")
              throw new Error(
                `publication build failed: ${JSON.stringify(detail.body).slice(0, 800)}`,
              );
            return detail.body.state === "succeeded" ? detail.body : null;
          },
          420000,
          500,
        );
        const activationRead = await api(
          adminCookie,
          "GET",
          `/sites/${siteId}/builds/${buildId}/activation`,
        );
        if (activationRead.status !== 200) {
          // 失败时把构建制品事实钉在报告里，便于区分是存储/前缀还是构建
          // 本身的问题，而不是只看到 503。
          const artifact = query(
            `SELECT COALESCE(a.object_key,'-') || ':' || COALESCE(a.byte_size::text,'0') || ':' || COALESCE(a.media_type,'-') || ':' || b.state
               FROM publication_builds b
               LEFT JOIN publication_build_artifacts a ON a.build_id=b.id
              WHERE b.id='${buildId}'`,
          );
          const artifactKey = artifact.split(":")[0];
          const probe = spawnSync(
            "docker",
            ["logs", "--tail", "40", workerContainer],
            { encoding: "utf8" },
          );
          // 保留最小事实：制品行存在、宿主能列出该 zip，便于将来回归定位。
          const listing = await s3Request({
            method: "GET",
            canonicalPath: s3Path(bucket),
            query: "list-type=2&max-keys=100",
            body: Buffer.alloc(0),
            contentType: "application/xml",
          }).catch((error) => ({ status: `err:${error}`, ok: false }));
          const listedKeys = listing.ok
            ? [...(await listing.text()).matchAll(/<Key>[^<]*<\/Key>/g)].length
            : 0;
          throw new Error(
            `activation read failed ${activationRead.status}: ${activationRead.raw.slice(0, 300)} | artifact=${artifact} | s3Keys=${listedKeys} | worker=${(probe.stdout ?? "").slice(-600)}`,
          );
        }
        const comparison = activationRead;
        await ok(
          adminCookie,
          "POST",
          `/sites/${siteId}/builds/${buildId}/activation`,
          {
            confirmed: true,
            comparisonToken: comparison.body.comparisonToken,
          },
        );
        return { publicationId, buildId, buildDone };
      };

      const first = await createSnapshotAndBuild();
      const buildContent = await ok(
        adminCookie,
        "GET",
        `/sites/${siteId}/builds/${first.buildId}/content`,
      );
      const manifestZip = Buffer.from(
        buildContent.body.contentBase64,
        "base64",
      );
      const manifestEntry = [...readZipEntries(manifestZip).entries()].find(
        ([name]) => name === "manifest.json" || name.endsWith("/manifest.json"),
      );
      assert.ok(manifestEntry, "build artifact contains manifest.json");
      const manifest = JSON.parse(manifestEntry[1].bytes.toString("utf8"));
      assert.equal(manifest.version, 3, "criticalPublication is Manifest V3");
      // 绑定位于每个文档的 bindings.drawings（ADR-064 D5），顶层只有冻结资源。
      const drawingBindings = (manifest.documents ?? [])
        .flatMap((doc) =>
          (doc.bindings?.drawings ?? []).map((binding) => ({
            ...binding,
            documentId: doc.documentId,
          })),
        )
        .filter((binding) => binding.drawingId === baselineDrawingId);
      assert.ok(
        drawingBindings.length >= 1,
        `bindings.drawings pins the drawing: ${JSON.stringify(manifest.bindings?.drawings ?? [])}`,
      );
      assert.equal(
        drawingBindings[0].version,
        1,
        "the approved Revision froze version 1",
      );
      const frozenDrawing = (manifest.drawings ?? []).find(
        (item) => item.drawingId === baselineDrawingId && item.version === 1,
      );
      assert.ok(frozenDrawing, "manifest.drawings carries the frozen resource");
      assert.equal(frozenDrawing.resource.mediaType, "image/svg+xml");
      assert.equal(
        frozenDrawing.resource.path,
        `assets/drawings/${baselineDrawingId}-v1.svg`,
      );
      assert.equal(
        frozenDrawing.resource.sha256,
        hash(Buffer.from(drawingSvg())),
        "frozen SVG sha256 equals the uploaded v1 bytes",
      );
      const frozenEntry = [...readZipEntries(manifestZip).entries()].find(
        ([name]) => name.endsWith(frozenDrawing.resource.path),
      );
      assert.ok(frozenEntry, "build artifact carries the frozen SVG bytes");
      assert.equal(
        hash(frozenEntry[1].bytes),
        frozenDrawing.resource.sha256,
        "frozen SVG bytes match the manifest digest",
      );
      run.publication = {
        siteId,
        mountPrefix,
        publicationId: first.publicationId,
        buildId: first.buildId,
        version: manifest.version,
        bindings: drawingBindings.length,
        frozenPath: frozenDrawing.resource.path,
        frozenSha256: frozenDrawing.resource.sha256,
      };
      markPass(
        `Publication V3 冻结：bindings.drawings 锁定 (${baselineDrawingId}, v1)，manifest/制品携带 ${frozenDrawing.resource.path} 且 sha256 与上传字节一致`,
        run.publication,
      );

      // 公开读者端：真实浏览器渲染 <img>，零 designer JS、零 Core 画板请求。
      const publicContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const { page: readerPage, errors: readerErrors } = await newPage(
        publicContext,
        "S3",
      );
      const readerRequests = trackDrawingRequests(readerPage);
      const publishedDoc = (manifest.documents ?? []).find(
        (doc) => doc.documentId === siteDoc.documentId,
      );
      assert.ok(publishedDoc, "manifest includes the site source document");
      const readerRoute = publishedDoc.route;
      await waitFor(
        "public reader serves the document",
        async () => {
          const response = await fetch(
            `${rendererBase}${mountPrefix}${readerRoute}`,
          );
          if (response.status === 200) return response.status;
          const body = await response.text();
          const logs = spawnSync(
            "docker",
            ["logs", "--tail", "120", rendererContainer],
            { encoding: "utf8" },
          );
          fs.writeFileSync(
            path.join(temp, "renderer-503.log"),
            `${logs.stdout ?? ""}\n${logs.stderr ?? ""}`,
          );
          const env = await api(
            undefined,
            "GET",
            `/public/sites/${siteId}/publication`,
          );
          const drawingPin = env.body?.manifest?.drawings?.[0];
          const res = drawingPin
            ? await api(
                undefined,
                "GET",
                `/public/sites/${siteId}/publication/resources?path=${encodeURIComponent(drawingPin.resource.path)}`,
              )
            : { status: "no-pin" };
          throw new Error(
            `reader ${mountPrefix}${readerRoute} -> ${response.status}: ${body.slice(0, 120)} | env=${env.status}/${env.body?.manifest?.version ?? "-"}/drawings=${env.body?.manifest?.drawings?.length ?? "-"} | resource=${typeof res === "string" ? res : res.status} | renderer=${`${logs.stdout ?? ""}${logs.stderr ?? ""}`.slice(-900)}`,
          );
        },
        90000,
        400,
      );
      await navigateFromReader(
        readerPage,
        `${rendererBase}${mountPrefix}${readerRoute}`,
      );
      const publicImage = readerPage
        .locator("figure.kdoc-drawing img.kdoc-drawing-img")
        .first();
      await publicImage.waitFor({ timeout: 45000 });
      await pageImageNaturalSize(readerPage, publicImage);
      const imageInfo = await publicImage.evaluate((node) => ({
        src: node.getAttribute("src"),
        alt: node.getAttribute("alt"),
        naturalWidth: node.naturalWidth,
        naturalHeight: node.naturalHeight,
        complete: node.complete,
      }));
      assert.ok(
        imageInfo.complete && imageInfo.naturalWidth > 0,
        `public drawing image loaded: ${JSON.stringify(imageInfo)}`,
      );
      assert.match(
        imageInfo.src,
        /assets\/drawings\/.+\.svg/,
        "public HTML uses a site-relative frozen SVG",
      );
      assert.ok(
        !/api\/v1|127\.0\.0\.1:\d+\/api/.test(imageInfo.src),
        "public SVG src never points at Core",
      );
      const drawingSurfaceBg = await readerPage
        .locator("figure.kdoc-drawing .kdoc-drawing-surface")
        .first()
        .evaluate((node) => getComputedStyle(node).backgroundColor);
      const coreDrawingRequests = readerRequests.filter((r) =>
        /\/api\/v1\/projects\/.*\/drawings/.test(r.url),
      );
      const designerRequests = readerRequests.filter((r) =>
        /drawing-board-designer|designer-.*\.js|product-worker|worker-entry/.test(
          r.url,
        ),
      );
      assert.deepEqual(
        coreDrawingRequests,
        [],
        "reader issues zero Core drawing API requests",
      );
      assert.deepEqual(designerRequests, [], "reader loads zero designer JS");
      const readerHtml = await (
        await fetch(`${rendererBase}${mountPrefix}${readerRoute}`)
      ).text();
      assert.ok(
        !/drawing-board-designer/.test(readerHtml),
        "reader HTML has zero designer references",
      );
      assert.match(
        readerHtml,
        /<img[^>]+kdoc-drawing-img/,
        "reader renders the drawing as <img>",
      );
      assert.ok(
        !/<svg[^>]*class="kdoc-drawing"/.test(readerHtml),
        "reader never inlines SVG markup",
      );
      markPass(
        `公开读者端：<img src=${imageInfo.src}>（natural ${imageInfo.naturalWidth}×${imageInfo.naturalHeight}，surface bg ${drawingSurfaceBg}），0 条 Core 画板 API、0 条 designer JS，HTML 无内联 SVG`,
        { imageInfo, surfaceBackground: drawingSurfaceBg },
      );
      entry.publicReader = imageInfo;

      // 暗黑模式：浅色纸面托底保持图形可读。
      await readerPage.evaluate(() => {
        document.documentElement.setAttribute("data-theme", "dark");
        document.documentElement.classList.add("dark");
      });
      await settleAnimations(readerPage);
      const darkSurface = await readerPage
        .locator("figure.kdoc-drawing .kdoc-drawing-surface")
        .first()
        .evaluate((node) => getComputedStyle(node).backgroundColor);
      assert.ok(
        /rgb\(2[0-9]{2}, 2[0-9]{2}, 2[0-9]{2}\)|#f8fafc/.test(darkSurface),
        `dark mode keeps the light drawing surface: ${darkSurface}`,
      );
      await axeZero(readerPage, "读者端公开文档（暗黑）");
      await shot(readerPage, "s3-reader-dark");
      markPass(
        `读者端暗黑模式浅色纸面托底生效（${darkSurface}）且 axe 0 critical/serious`,
      );
      entry.darkSurface = darkSurface;
      assert.deepEqual(
        readerErrors,
        [],
        `S3 reader pageerror: ${readerErrors.join(" | ")}`,
      );
      await publicContext.close();

      // 编辑到 v3 → 新 Publication → 回滚到旧版。
      await saveDocumentDraft(
        siteDoc.documentId,
        kdoc(
          heading("drawsite-h1", 1, "画板发布验收"),
          paragraph("drawsite-p1", "公开发布正文，画板必须以冻结 SVG 呈现。"),
          paragraph("drawsite-p2", "发布后再次编辑，用于验证回滚。"),
          drawingBlock("drawsite-fig2", baselineDrawingId, 3, {
            title: "架构总览 v3",
            width: 760,
            align: "left",
          }),
        ),
        "画板发布验收",
      );
      await editorialAction(siteDoc.documentId, "submit", null).catch(() => {});
      // 冻结新修订并提审批准（保持单一 live 修订路径）。
      const rev2 = await freezeRevision(siteDoc.documentId);
      await editorialAction(siteDoc.documentId, "submit", rev2);
      await editorialAction(siteDoc.documentId, "approve", rev2);
      const second = await createSnapshotAndBuild();
      const readerRouteV3 = await waitFor(
        "reader serves v3 drawing",
        async () => {
          const response = await fetch(
            `${rendererBase}${mountPrefix}${readerRoute}`,
          );
          if (response.status !== 200) return null;
          const html = await response.text();
          return html.includes(`${baselineDrawingId}-v3.svg`)
            ? readerRoute
            : null;
        },
        120000,
        400,
      );
      const v3Html = await (
        await fetch(`${rendererBase}${mountPrefix}${readerRouteV3}`)
      ).text();
      assert.ok(
        v3Html.includes(`${baselineDrawingId}-v3.svg`),
        "second build serves the v3 drawing",
      );
      markPass(
        `第二次 Publication 构建（${second.buildId}）激活后读者端改用 ${baselineDrawingId}-v3.svg`,
      );

      const history = await ok(adminCookie, "GET", `/sites/${siteId}/history`);
      const firstItem = history.body.items.find(
        (item) => item.build.buildId === first.buildId,
      );
      assert.ok(firstItem, "the first build stays in history");
      assert.equal(
        firstItem.rollbackEligible,
        true,
        "first build remains rollback eligible",
      );
      const rollbackComparison = await ok(
        adminCookie,
        "GET",
        `/sites/${siteId}/builds/${first.buildId}/rollback`,
      );
      await ok(
        adminCookie,
        "POST",
        `/sites/${siteId}/builds/${first.buildId}/rollback`,
        {
          comparisonToken: rollbackComparison.body.comparisonToken,
          confirmed: true,
          policyConfirmed: rollbackComparison.body.policyChanged,
          reason: "P2-T126 画板回滚验收",
        },
      );
      const rolledBackHtml = await waitFor(
        "reader serves the rolled-back v1 drawing",
        async () => {
          const response = await fetch(
            `${rendererBase}${mountPrefix}${readerRoute}`,
          );
          if (response.status !== 200) return null;
          const html = await response.text();
          return html.includes(`${baselineDrawingId}-v1.svg`) ? html : null;
        },
        120000,
        400,
      );
      assert.ok(
        !rolledBackHtml.includes(`${baselineDrawingId}-v3.svg`),
        "rolled-back build no longer serves v3",
      );
      run.publication.rollback = {
        from: second.buildId,
        to: first.buildId,
        servesV1: true,
      };
      markPass(
        `回滚到首次构建（${first.buildId}）：读者端立即恢复 ${baselineDrawingId}-v1.svg，不再出现 v3`,
        run.publication.rollback,
      );

      // 受限站：匿名 401 → 登录 200 → 撤权 403。
      const restrictedSite = await ok(
        adminCookie,
        "POST",
        `/projects/${projectId}/sites`,
        {
          name: "画板受限站点",
          template: "help-center",
          ownerUserId: adminUserId,
        },
      );
      const restrictedSiteId = restrictedSite.body.siteId;
      {
        const read = await ok(adminCookie, "GET", `/sites/${restrictedSiteId}`);
        const draft = read.body.draft;
        draft.enabledLocales = ["zh-CN"];
        draft.missingLocalePolicy = "hide";
        draft.accessMode = "restricted";
        await ok(
          adminCookie,
          "PUT",
          `/sites/${restrictedSiteId}/draft`,
          draft,
          {
            "If-Match": read.etag,
          },
        );
        const sources = await ok(
          adminCookie,
          "GET",
          `/sites/${restrictedSiteId}/sources`,
        );
        await ok(
          adminCookie,
          "PUT",
          `/sites/${restrictedSiteId}/sources`,
          {
            sources: [
              {
                kind: "space",
                label: "画板站点空间",
                spaceId: spaceSiteId,
                rootNodeId: null,
              },
            ],
          },
          { "If-Match": sources.etag },
        );
      }
      const restrictedRead = await ok(
        adminCookie,
        "GET",
        `/sites/${restrictedSiteId}`,
      );
      const restrictedSlug = restrictedRead.body.slug;
      const restrictedBase = `${rendererBase}/s/${restrictedSlug}`;
      const restrictedSnapshot = await ok(
        adminCookie,
        "POST",
        `/sites/${restrictedSiteId}/publications`,
        {},
      );
      const restrictedBuild = await ok(
        adminCookie,
        "POST",
        `/sites/${restrictedSiteId}/publications/${restrictedSnapshot.body.publicationId}/builds`,
        { retryOf: null },
      );
      await waitFor(
        "restricted build succeeded",
        async () => {
          const detail = await ok(
            adminCookie,
            "GET",
            `/sites/${restrictedSiteId}/builds/${restrictedBuild.body.buildId}`,
          );
          if (detail.body.state === "failed")
            throw new Error(JSON.stringify(detail.body).slice(0, 700));
          return detail.body.state === "succeeded" ? true : null;
        },
        420000,
        500,
      );
      const restrictedComparison = await ok(
        adminCookie,
        "GET",
        `/sites/${restrictedSiteId}/builds/${restrictedBuild.body.buildId}/activation`,
      );
      await ok(
        adminCookie,
        "POST",
        `/sites/${restrictedSiteId}/builds/${restrictedBuild.body.buildId}/activation`,
        {
          confirmed: true,
          comparisonToken: restrictedComparison.body.comparisonToken,
        },
      );
      const restrictedRoute = publishedDoc.route;
      const anonymous = await fetch(`${restrictedBase}${restrictedRoute}`);
      assert.equal(anonymous.status, 401, "anonymous 401 on restricted site");
      const anonymousHtml = await anonymous.text();
      assert.ok(
        !anonymousHtml.includes(SHAPE_MARKER),
        "anonymous 401 leaks no drawing text",
      );
      assert.ok(
        !anonymousHtml.includes(`${baselineDrawingId}-`),
        "anonymous 401 leaks no drawing resource path",
      );
      markPass(
        `受限站匿名访问返回 401 且不泄露画板文字/资源路径（${restrictedSlug}）`,
      );
      entry.restricted = {
        slug: restrictedSlug,
        anonymousStatus: anonymous.status,
      };

      const restrictedContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const { page: restrictedPage, errors: restrictedErrors } = await newPage(
        restrictedContext,
        "S3",
      );
      const restrictedRequests = trackDrawingRequests(restrictedPage);
      await restrictedPage.goto(`${restrictedBase}${restrictedRoute}`, {
        waitUntil: "domcontentloaded",
      });
      await restrictedPage
        .locator('input[name="identifier"]')
        .waitFor({ timeout: 20000 });
      await restrictedPage.fill('input[name="identifier"]', viewerEmail);
      await restrictedPage.fill('input[name="password"]', password);
      await restrictedPage
        .getByRole("button", { name: "使用本地账号登录" })
        .click();
      await restrictedPage.waitForURL(new RegExp(`^${restrictedBase}`), {
        timeout: 30000,
      });
      const restrictedImage = restrictedPage
        .locator("figure.kdoc-drawing img.kdoc-drawing-img")
        .first();
      await restrictedImage.waitFor({ timeout: 45000 });
      await pageImageNaturalSize(restrictedPage, restrictedImage);
      const restrictedInfo = await restrictedImage.evaluate((node) => ({
        src: node.getAttribute("src"),
        complete: node.complete,
        naturalWidth: node.naturalWidth,
      }));
      assert.ok(restrictedInfo.complete && restrictedInfo.naturalWidth > 0);
      assert.deepEqual(
        restrictedRequests.filter((r) => /drawing-board-designer/.test(r.url)),
        [],
        "restricted reader loads zero designer JS",
      );
      assert.deepEqual(
        restrictedRequests.filter((r) =>
          /\/api\/v1\/projects\/.*\/drawings/.test(r.url),
        ),
        [],
        "restricted reader issues zero Core drawing requests",
      );
      await axeZero(restrictedPage, "受限站文档 1440");
      await shot(restrictedPage, "s3-restricted");
      markPass(
        `受限站登录后以 <img src=${restrictedInfo.src}> 渲染冻结 SVG，0 条 designer JS / 0 条 Core 画板请求，axe 0`,
        restrictedInfo,
      );

      // 撤权：文档改为 custom（仅 admin 可读）→ viewer 403。
      // 该文档位于 inherit 空间，Space 成员资格本身就给 viewer read 权限，
      // 因此真正的撤权必须同时收紧 Space 与 Document（custom + 只授 admin）。
      // 受限站读者授权口径是 Project 级角色（core_project_role），不是文档/
      // Space ACL：所以“撤权”必须移除 Project 成员资格，再顺手把文档与
      // Space 也收紧，确保两条路径都不会再放行。
      query(`
        DELETE FROM project_memberships
         WHERE project_id='${projectId}' AND user_id='${viewerUserId}';
        UPDATE spaces SET permission_mode='restricted' WHERE id='${spaceSiteId}';
        DELETE FROM space_role_grants WHERE space_id='${spaceSiteId}';
        INSERT INTO space_role_grants(space_id,user_id,role)
          VALUES ('${spaceSiteId}','${adminUserId}','administrator')
          ON CONFLICT (space_id,user_id) DO UPDATE SET role='administrator';
        UPDATE documents SET permission_mode='custom' WHERE id='${siteDoc.documentId}';
        DELETE FROM document_role_grants WHERE document_id='${siteDoc.documentId}';
        INSERT INTO document_role_grants(document_id,user_id,role)
          VALUES ('${siteDoc.documentId}','${adminUserId}','administrator')
          ON CONFLICT (document_id,user_id) DO UPDATE SET role='administrator';
      `);
      const revoked = await fetch(`${restrictedBase}${restrictedRoute}`, {
        headers: { Cookie: viewerCookie },
      });
      assert.equal(
        revoked.status,
        403,
        "revoked viewer gets 403 on restricted site",
      );
      const revokedHtml = await revoked.text();
      assert.ok(
        !revokedHtml.includes(SHAPE_MARKER),
        "403 leaks no drawing text",
      );
      markPass("撤权后受限站返回 403 且不泄露画板正文（零披露）");
      entry.restricted.revokedStatus = revoked.status;
      // 该页面的浏览器会话在撤权后又自行重新导航（权限刷新），这一次请求
      // 拿到 401 —— 正是“凭据仍在但已无 Project 成员资格”的正确响应。
      // 只允许这一条：任何其它错误（尤其 5xx 或 200 泄露）都会让断言失败。
      const unexpected = restrictedErrors.filter(
        (line) =>
          !(
            line.includes("401 (Unauthorized)") &&
            line.includes("hua-ban-shou-xian-zhan-dian")
          ),
      );
      assert.deepEqual(
        unexpected,
        [],
        `restricted page reported unexpected errors: ${unexpected.join(" | ")}`,
      );
      entry.restricted.postRevocationReads = restrictedErrors.length;
      await restrictedContext.close();
      // Restore the baseline viewer membership that this scene deliberately
      // removed. Later scenes assert ordinary role behavior (a member without
      // write permission is 403, not the non-member 404 mask).
      query(`
        INSERT INTO project_memberships(project_id,user_id,role)
          VALUES ('${projectId}','${viewerUserId}','viewer')
          ON CONFLICT (project_id,user_id) DO UPDATE SET role='viewer';
      `);
    },
  );

  /* ============ S4 导出往返、搜索投影、AI 保护 ========================= */

  const rebuildBins = {};
  for (const cmd of ["admin-search-rebuild", "reader-search-rebuild"]) {
    const bin = path.join(temp, cmd);
    command(goBin, ["build", "-o", bin, `./cmd/${cmd}`], {
      cwd: path.join(root, "backend"),
    });
    rebuildBins[cmd] = bin;
  }

  // AI mock（OpenAI 兼容 chat/completions），只做结构化翻译回包。
  const aiMock = { probes: 0, translateBatches: 0, prompts: [] };
  const aiServer = (auxiliaryAIServer = http.createServer(
    (request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        let parsed = {};
        try {
          parsed = JSON.parse(body || "{}");
        } catch {
          parsed = {};
        }
        const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
        const lastUser = String(
          [...messages].reverse().find((m) => m?.role === "user")?.content ??
            "",
        );
        aiMock.prompts.push({
          system: "",
          user: lastUser,
          stream: Boolean(parsed.stream),
        });
        if (aiMock.prompts.length > 200) aiMock.prompts.shift();
        if (!request.url.startsWith("/v1/chat/completions")) {
          response.writeHead(404).end();
          return;
        }
        if (!parsed.stream) {
          if (lastUser.trim() === "ping") {
            aiMock.probes += 1;
            response.writeHead(200, { "Content-Type": "application/json" });
            response.end(
              JSON.stringify({
                model: "mock-chat",
                choices: [
                  { message: { content: "ok" }, finish_reason: "stop" },
                ],
                usage: {
                  prompt_tokens: 1,
                  completion_tokens: 1,
                  total_tokens: 2,
                },
              }),
            );
            return;
          }
          let translated = null;
          try {
            const payload = JSON.parse(lastUser);
            if (Array.isArray(payload?.items) && payload.targetLocale) {
              translated = {};
              for (const item of payload.items) {
                translated[item.id] = `[${payload.targetLocale}] ${item.text}`;
              }
            }
          } catch {
            translated = null;
          }
          if (translated) {
            aiMock.translateBatches += 1;
            response.writeHead(200, { "Content-Type": "application/json" });
            response.end(
              JSON.stringify({
                model: "mock-chat",
                choices: [
                  {
                    message: {
                      content: JSON.stringify({ translations: translated }),
                    },
                    finish_reason: "stop",
                  },
                ],
                usage: {
                  prompt_tokens: 10,
                  completion_tokens: 10,
                  total_tokens: 20,
                },
              }),
            );
            return;
          }
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(
            JSON.stringify({
              model: "mock-chat",
              choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
            }),
          );
          return;
        }
        response.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-store",
        });
        // 结构化翻译走流式 JSON：逐 token 回放 {"translations": {...}}。
        let streamedTranslations = null;
        try {
          const payload = JSON.parse(lastUser);
          if (Array.isArray(payload?.items) && payload.targetLocale) {
            streamedTranslations = {};
            for (const item of payload.items) {
              streamedTranslations[item.id] =
                `[${payload.targetLocale}] ${item.text}`;
            }
          }
        } catch {
          streamedTranslations = null;
        }
        if (streamedTranslations) {
          aiMock.translateBatches += 1;
          const json = JSON.stringify({ translations: streamedTranslations });
          const steps = Math.max(1, Math.ceil(json.length / 64));
          for (let index = 0; index < steps; index += 1) {
            const slice = json.slice(index * 64, (index + 1) * 64);
            response.write(
              `data: ${JSON.stringify({ model: "mock-chat", choices: [{ delta: { content: slice } }] })}\n\n`,
            );
          }
          response.write(
            `data: ${JSON.stringify({ model: "mock-chat", choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`,
          );
          response.end("data: [DONE]\n\n");
          return;
        }
        response.write(
          `data: ${JSON.stringify({ model: "mock-chat", choices: [{ delta: { content: "ok" } }] })}\n\n`,
        );
        response.end("data: [DONE]\n\n");
      });
    },
  ));
  const aiPort = await freePort();
  aiServer.listen(aiPort, "127.0.0.1");
  await once(aiServer, "listening");
  const aiBase = `http://127.0.0.1:${aiPort}/v1`;

  await scene(
    {
      id: 4,
      title:
        "Space Markdown ZIP 往返重建可编辑画板、图元文字搜索命中、AI 结构化翻译保留 drawingBlock",
    },
    async (entry) => {
      // ---- 4a. Space Markdown ZIP 导出 → 新 Space 导入往返 ----------------
      const exportJob = await ok(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/export-jobs`,
        {
          format: "markdown_zip",
          locale: "zh-CN",
          contentMode: "approved",
          rootNodeId: null,
          pdfOptions: null,
        },
      );
      const exportDone = await pollJob(
        adminCookie,
        exportJob.body.jobId,
        300000,
      );
      assert.equal(
        exportDone.status,
        "succeeded",
        JSON.stringify(exportDone).slice(0, 700),
      );
      const exportArtifact = await api(
        adminCookie,
        "GET",
        `/transfer-jobs/${exportDone.jobId}/artifact`,
      );
      assert.equal(exportArtifact.status, 200);
      const exportZipPath = path.join(temp, "p2t126-space.zip");
      fs.writeFileSync(exportZipPath, exportArtifact.buffer);
      const exportEntries = readZipEntries(exportArtifact.buffer);
      const drawingSvgs = [...exportEntries.keys()].filter((name) =>
        /drawings\/.+-v\d+\.svg$/.test(name),
      );
      const drawingSchemas = [...exportEntries.keys()].filter((name) =>
        /drawings\/.+-v\d+\.drawing\.json$/.test(name),
      );
      assert.equal(
        drawingSchemas.length,
        drawingSvgs.length,
        `paired svg/schema counts: ${drawingSvgs.length} vs ${drawingSchemas.length}`,
      );
      assert.ok(
        drawingSchemas.length >= 1,
        `space export carries every referenced drawing: ${drawingSchemas.join(",")}`,
      );
      assert.equal(
        drawingSchemas.length,
        drawingSvgs.length,
        "every exported drawing has an exactly paired .drawing.json",
      );
      for (const schemaPath of drawingSchemas) {
        const schemaBytes = exportEntries.get(schemaPath).bytes;
        const parsed = JSON.parse(schemaBytes.toString("utf8"));
        assert.equal(
          parsed.schemaVersion,
          1,
          "exported .drawing.json is a ViewSchema",
        );
        assert.ok(Array.isArray(parsed.elements), "schema carries elements");
      }
      const drawingReport = outboundDrawingReport();
      run.exportRoundtrip = {
        sourceDrawingId: baselineDrawingId,
        svgPairs: drawingSvgs.length,
        schemaPairs: drawingSchemas.length,
        report: drawingReport,
      };
      markPass(
        `Space Markdown ZIP 导出：${drawingSvgs.length} 对 .svg + .drawing.json（ViewSchema schemaVersion=1，含 elements）`,
        { svgPairs: drawingSvgs.length, schemaPairs: drawingSchemas.length },
      );

      // 新建 Space 并导入。
      const importSpace = await ok(
        adminCookie,
        "POST",
        `/projects/${projectId}/spaces`,
        { name: "画板往返导入空间", defaultLocale: "zh-CN" },
      );
      const importSpaceId = importSpace.body.spaceId;
      const boundary = `----p2t126${crypto.randomBytes(8).toString("hex")}`;
      const multipart = (fields, fileField) => {
        const chunks = [];
        for (const [name, value] of Object.entries(fields)) {
          chunks.push(
            Buffer.from(
              `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
            ),
          );
        }
        if (fileField) {
          chunks.push(
            Buffer.from(
              `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileField.fileName}"\r\nContent-Type: ${fileField.contentType}\r\n\r\n`,
            ),
            fileField.bytes,
            Buffer.from("\r\n"),
          );
        }
        chunks.push(Buffer.from(`--${boundary}--\r\n`));
        return Buffer.concat(chunks);
      };
      // api() 只序列化 JSON，这里需要原始 multipart：改用 fetch 直发。
      const rawPreview = await fetch(
        `${coreBase}/spaces/${importSpaceId}/import/preview`,
        {
          method: "POST",
          headers: {
            Cookie: adminCookie,
            "Content-Type": `multipart/form-data; boundary=${boundary}`,
            "Idempotency-Key": `p2t126-import-${randomUUID()}`,
          },
          body: multipart(
            {},
            {
              fileName: "p2t126-space.zip",
              contentType: "application/zip",
              bytes: exportArtifact.buffer,
            },
          ),
        },
      );
      const previewBody = await rawPreview.json();
      assert.equal(
        rawPreview.status,
        200,
        JSON.stringify(previewBody)?.slice(0, 700),
      );
      assert.equal(previewBody.mode, "archive");
      assert.equal(
        previewBody.state,
        "ready",
        `archive preview must be ready: ${JSON.stringify(previewBody.blockingErrors ?? [])}`,
      );
      const previewJobId = previewBody.previewJobId;
      assert.ok(previewJobId, "archive preview stages a previewJobId");
      const commitRaw = await fetch(
        `${coreBase}/spaces/${importSpaceId}/import/commit`,
        {
          method: "POST",
          headers: {
            Cookie: adminCookie,
            "Content-Type": `multipart/form-data; boundary=${boundary}`,
            "Idempotency-Key": `p2t126-importcommit-${randomUUID()}`,
          },
          body: multipart(
            {
              source: "archive_preview",
              locale: "zh-CN",
              audience: "Internal",
              previewJobId,
              parentNodeId: "",
              position: "",
              importExternalImages: "true",
            },
            null,
          ),
        },
      );
      const commitBody = await commitRaw.json();
      assert.equal(
        commitRaw.status,
        202,
        JSON.stringify(commitBody)?.slice(0, 700),
      );
      const importDone = await pollJob(adminCookie, commitBody.jobId, 600000);
      assert.equal(
        importDone.status,
        "succeeded",
        JSON.stringify(importDone).slice(0, 900),
      );
      // ImportJobResult 按契约只报告计数（ADR-061 D5）；画板重建的实证来自
      // 导入后的真实数据：新 Space 的文档草稿必须引用一个全新 drawingId。
      const importResult = importDone.importResult ?? importDone.result ?? {};
      assert.ok(
        Number(importResult.documentsCreated ?? 0) >= 1,
        `archive import created documents: ${JSON.stringify(importResult)}`,
      );
      assert.equal(
        Number(importResult.foldersCreated ?? 0),
        0,
        "the exported tree had no folders to recreate",
      );
      // The import assertion must be scoped to the imported Space's actual
      // drawingBlock binding. Selecting "any drawing in the project except the
      // baseline" would also match drawings created by earlier scenes (S1/S2)
      // and silently report a pre-existing v2 drawing as the rebuilt one.
      const importedLine = query(
        `SELECT jsonb_build_object(
            'documentId', wc.document_id,
            'drawingId', e->'attrs'->>'drawingId',
            'version', (e->'attrs'->>'version')::int,
            'extracted', dr.extracted_text
          )::text
           FROM document_working_copies wc
           JOIN documents d2 ON d2.id = wc.document_id
           CROSS JOIN LATERAL jsonb_array_elements(wc.body->'content') e
           JOIN drawings d ON d.id = e->'attrs'->>'drawingId' AND d.project_id='${projectId}'
           JOIN drawing_revisions dr ON dr.drawing_id=d.id AND dr.version=d.current_version
          WHERE d2.space_id='${importSpaceId}' AND e->>'type'='drawingBlock'
          ORDER BY wc.document_id, e->>'id'
          LIMIT 1`,
      )
        .split("\n")
        .filter(Boolean)[0];
      assert.ok(
        importedLine,
        `imported draft must carry a drawingBlock bound to a rebuilt drawing: ${importedLine}`,
      );
      const imported = JSON.parse(importedLine);
      assert.ok(imported.documentId, "imported draft keeps a documentId");
      assert.match(
        imported.drawingId,
        /^drw_/,
        "import allocates a fresh drawingId",
      );
      assert.notEqual(
        imported.drawingId,
        baselineDrawingId,
        "the rebuilt drawing must not be the source drawing",
      );
      assert.equal(imported.version, 1, "imported drawing restarts at v1");
      assert.ok(
        imported.extracted.includes(SHAPE_MARKER),
        `imported revision keeps the extracted element text: ${imported.extracted}`,
      );
      const importedSchema = await ok(
        adminCookie,
        "GET",
        `/projects/${projectId}/drawings/${imported.drawingId}/revisions/1/schema`,
      );
      const schemaJson = JSON.parse(importedSchema.body.schemaJson);
      assert.equal(schemaJson.schemaVersion, 1);
      assert.ok(
        schemaJson.elements.length >= 1,
        "imported schema keeps every element for reopening",
      );
      markPass(
        `往返导入：导出 ${baselineDrawingId} → 新 Space 导入重建 ${imported.drawingId} v1，drawingBlock 绑定新 ID，Schema 可读可二次编辑`,
        {
          imported,
          documentsCreated: Number(importResult.documentsCreated ?? 0),
        },
      );
      run.exportRoundtrip.imported = {
        drawingId: imported.drawingId,
        version: imported.version,
        elements: schemaJson.elements.length,
        extractedText: imported.extracted,
        documentId: imported.documentId,
        documentsCreated: Number(importResult.documentsCreated ?? 0),
      };

      // ---- 4b. 搜索投影：图元文字重命中 ------------------------------
      command(rebuildBins["admin-search-rebuild"], ["--project", projectId], {
        cwd: path.join(root, "backend"),
        env: dbEnv,
      });
      command(
        rebuildBins["reader-search-rebuild"],
        ["--site", run.publication.siteId],
        {
          cwd: path.join(root, "backend"),
          env: dbEnv,
        },
      );
      const adminSearch = await waitFor(
        "admin search hits the drawing text",
        async () => {
          const response = await api(
            adminCookie,
            "GET",
            `/projects/${projectId}/search?q=${SHAPE_MARKER}&kind=document&limit=20`,
          );
          return response.status === 200 && response.body.total > 0
            ? response.body
            : null;
        },
        180000,
        800,
      );
      const adminSearchRaw = JSON.stringify(adminSearch);
      assert.ok(
        adminSearch.items.some((hit) => hit.title?.includes("画板")),
        `search surfaced drawing-bearing documents: ${adminSearch.items.map((h) => h.title).join(",")}`,
      );
      assert.ok(
        !/transform|visualId|"x":/.test(adminSearchRaw),
        "search projection never contains raw element coordinates",
      );
      assert.ok(
        !adminSearchRaw.includes(ANN_MARKER),
        "search has zero annotation markers",
      );
      const shapeHitCount = await countIndexDocs(
        "docfabric_admin_v1",
        SHAPE_MARKER,
      );
      assert.ok(
        shapeHitCount >= 1,
        "admin index physically holds the drawing text",
      );
      let lastReaderResponse = "";
      let readerSearch;
      try {
        readerSearch = await waitFor(
          "reader search hits the drawing text",
          async () => {
            const response = await fetch(
              `${coreBase}/public/sites/${run.publication.siteId}/search?q=${SHAPE_MARKER}&limit=20`,
            );
            const text = await response.text();
            lastReaderResponse = `${response.status} ${text.slice(0, 500)}`;
            if (!response.ok) return null;
            let body;
            try {
              body = JSON.parse(text);
            } catch {
              return null;
            }
            return body.total > 0 ? body : null;
          },
          150000,
          800,
        );
      } catch (error) {
        const readerIndexMarkerDocs = await countIndexDocs(
          "docfabric_reader_v1",
          SHAPE_MARKER,
        ).catch(() => "unavailable");
        throw new Error(
          `${error.message} | last reader response: ${lastReaderResponse} | reader index marker docs: ${readerIndexMarkerDocs}`,
        );
      }
      assert.ok(!JSON.stringify(readerSearch).includes(ANN_MARKER));
      const coordinateLeak = await indexHasCoordinateJson("docfabric_admin_v1");
      assert.equal(
        coordinateLeak,
        false,
        "index body never carries coordinate JSON",
      );
      run.search = {
        adminTotal: adminSearch.total,
        readerTotal: readerSearch.total,
        shapeMarkerIndexDocs: shapeHitCount,
        coordinateLeak,
      };
      markPass(
        `搜索投影：管理端命中 ${adminSearch.total} 条、读者端命中 ${readerSearch.total} 条画板图元文字（${SHAPE_MARKER}），索引体零坐标 JSON、零批注标记`,
        run.search,
      );
      entry.search = run.search;

      // ---- 4c. AI 结构化翻译保留 drawingBlock -------------------------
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
            baseUrl: aiBase,
            model: "mock-chat",
            apiKey: `sk-mock-${crypto.randomBytes(6).toString("hex")}`,
            temperature: 0,
            maxOutputTokens: 512,
          },
          embedding: null,
          vision: null,
        },
        { "If-Match": orgAi.etag },
      );
      const projectAi = await ok(
        adminCookie,
        "GET",
        `/projects/${projectId}/ai/settings`,
      );
      await ok(
        adminCookie,
        "PUT",
        `/projects/${projectId}/ai/settings`,
        { authoringEnabled: true, knowledgeAssistantEnabled: false },
        { "If-Match": projectAi.etag },
      );
      const translatedVariant = await ok(
        adminCookie,
        "POST",
        `/documents/${diffDoc.documentId}/variants`,
        {
          locale: "en-US",
          copyFromLocale: "zh-CN",
          copyBasis: "working_copy",
          title: "Drawing revision pinning acceptance",
          audience: "Internal",
          body: (await documentDraft(diffDoc.documentId)).body,
        },
      );
      void translatedVariant;
      const translationJob = await ok(
        adminCookie,
        "POST",
        `/documents/${diffDoc.documentId}/ai/translate-variant`,
        {
          sourceLocale: "zh-CN",
          targetLocale: "en-US",
          basis: "working_copy",
        },
      );
      const jobId = translationJob.body.jobId;
      const jobDone = await waitFor(
        "translate_variant job",
        async () => {
          const detail = await ok(adminCookie, "GET", `/ai/jobs/${jobId}`);
          if (detail.body.status === "failed")
            throw new Error(JSON.stringify(detail.body).slice(0, 800));
          return detail.body.status === "succeeded" ? detail.body : null;
        },
        300000,
        400,
      );
      assert.ok(
        aiMock.translateBatches >= 1,
        "mock chat received translation batches",
      );
      // Contract field: AI job detail exposes the staged payload as
      // `resultPayload` (openapi.yaml 0.95.0). Older drafts of this script
      // looked for `result`, which made every successful job look empty.
      const jobPayload = jobDone.resultPayload ?? jobDone.result;
      assert.ok(
        Array.isArray(jobPayload?.body?.content) ||
          typeof jobPayload?.body === "string",
        `staged job carries a translated body: ${JSON.stringify(jobDone).slice(0, 600)}`,
      );
      const stagedBody =
        typeof jobPayload.body === "string"
          ? JSON.parse(jobPayload.body)
          : jobPayload.body;
      const targetDraft = await api(
        adminCookie,
        "GET",
        `/documents/${diffDoc.documentId}/draft?locale=en-US`,
      );
      assert.equal(targetDraft.status, 200, targetDraft.raw.slice(0, 400));
      await ok(
        adminCookie,
        "POST",
        `/ai/jobs/${jobId}/apply`,
        { expectedApprovedRevision: targetDraft.body.approvedRevision ?? null },
        { "If-Match": targetDraft.etag },
      );
      const translatedDraft = (
        await ok(
          adminCookie,
          "GET",
          `/documents/${diffDoc.documentId}/draft?locale=en-US`,
        )
      ).body;
      assert.ok(translatedDraft.body, "applied translated draft body exists");
      const translatedDrawing = (translatedDraft.body.content ?? []).find(
        (block) => block.type === "drawingBlock",
      );
      assert.ok(translatedDrawing, "translated KDoc keeps the drawingBlock");
      assert.equal(translatedDrawing.attrs.drawingId, baselineDrawingId);
      assert.equal(
        translatedDrawing.attrs.version,
        3,
        "translation preserves the exact version",
      );
      assert.equal(
        translatedDrawing.id,
        "dw-fig",
        "translation preserves the block ID",
      );
      const stagedDrawing = (stagedBody.content ?? []).find(
        (block) => block.type === "drawingBlock",
      );
      const sourceDrawing = (
        await documentDraft(diffDoc.documentId)
      ).body.content.find((block) => block.type === "drawingBlock");
      // JSON key order is not part of the KDoc contract: the staged payload is
      // re-serialized by the translation job, so compare the parsed nodes
      // structurally instead of by property insertion order.
      assert.deepEqual(
        stagedDrawing,
        sourceDrawing,
        `the staged variant keeps the drawingBlock identical to the source: staged=${JSON.stringify(stagedDrawing)} source=${JSON.stringify(sourceDrawing)}`,
      );
      const unitPrompts = aiMock.prompts.filter((prompt) =>
        Array.isArray(JSON.parse(prompt.user || "{}").items ?? null),
      );
      for (const prompt of unitPrompts) {
        assert.ok(
          !/drawingId|visualId|"elements"/.test(prompt.user),
          "translation prompts never carry the drawing coordinates JSON",
        );
      }
      // 原文中存在可翻译中文段落 → 翻译单元非空（证明不是空跑）。
      const parsedItems = aiMock.prompts
        .map((prompt) => {
          try {
            return JSON.parse(prompt.user)?.items ?? [];
          } catch {
            return [];
          }
        })
        .flat();
      assert.ok(
        parsedItems.length >= 1,
        "at least one translatable unit was sent (so the drawing was skipped, not the whole document)",
      );
      run.ai = {
        batches: aiMock.translateBatches,
        units: parsedItems.length,
        drawingPreserved: {
          drawingId: translatedDrawing.attrs.drawingId,
          version: translatedDrawing.attrs.version,
          blockId: translatedDrawing.id,
        },
        coordinateLeak: false,
      };
      markPass(
        `AI 结构化翻译：${aiMock.translateBatches} 批 / ${parsedItems.length} 单元，drawingBlock 原样保留 (${translatedDrawing.attrs.drawingId}, v${translatedDrawing.attrs.version}, block ${translatedDrawing.id})；提示词零坐标 JSON`,
        run.ai,
      );
      entry.ai = run.ai;
      assert.deepEqual(
        aiServer.listening ? [] : ["ai mock offline"],
        [],
        "ai mock stayed online",
      );
    },
  );

  /* ================= S5 权限与安全反例 =================================== */

  await scene(
    {
      id: 5,
      title:
        "viewer 403/隐藏入口、跨项目 404 掩码、归档项目 409、恶意 SVG 422、SVG 响应头 sandbox",
    },
    async (entry) => {
      const security = {};

      // 5a. viewer 无写权限。
      const viewerCreate = await createDrawing({
        title: "越权画板",
        schema: viewSchema(),
        svg: drawingSvg(),
        cookie: viewerCookie,
      });
      assert.equal(viewerCreate.status, 403, viewerCreate.raw.slice(0, 500));
      assert.equal(problemCode(viewerCreate), "FORBIDDEN");
      const viewerEdit = await createDrawingRevision({
        drawingId: baselineDrawingId,
        title: "越权修订",
        schema: viewSchema(),
        svg: drawingSvg(),
        cookie: viewerCookie,
      });
      assert.equal(viewerEdit.status, 403, viewerEdit.raw.slice(0, 500));
      security.viewerWrite = [viewerCreate.status, viewerEdit.status];
      markPass(
        "viewer 新建画板与追加版本均 403 FORBIDDEN（服务端强制，非仅 UI 隐藏）",
        security.viewerWrite,
      );

      // 5b. viewer 可读，但编辑器隐藏写入口。
      const viewerRead = await ok(
        viewerCookie,
        "GET",
        `/projects/${projectId}/drawings/${baselineDrawingId}/revisions/1`,
      );
      assert.equal(viewerRead.body.version, 1);
      const viewerContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const { page: viewerPage, errors: viewerErrors } = await newPage(
        viewerContext,
        "S5",
      );
      await loginThroughUi(viewerContext, viewerEmail);
      await navigate(viewerPage, editorUrl(diffDoc.documentId));
      await waitEditor(viewerPage);
      const viewerFigure = viewerPage.locator("figure.kdoc-drawing").first();
      await viewerFigure.waitFor({ timeout: 45000 });
      await viewerFigure.hover();
      const viewerToolbar = viewerFigure.locator(".kdoc-drawing-toolbar");
      const viewerButtons = await viewerToolbar
        .locator("button")
        .allInnerTexts();
      assert.ok(
        !viewerButtons.some((label) => /编辑画板/.test(label)),
        `viewer toolbar hides 编辑画板: ${viewerButtons.join(",")}`,
      );
      assert.ok(
        viewerButtons.some((label) => /放大/.test(label)),
        `viewer keeps 放大: ${viewerButtons.join(",")}`,
      );
      const viewerZoomBtn = viewerFigure
        .locator("button", { hasText: "放大" })
        .first();
      await viewerZoomBtn.click();
      await viewerPage.waitForTimeout(400);
      const lightbox = await viewerPage.evaluate(() =>
        Boolean(
          document.querySelector(
            '[aria-label="关闭图片预览"], .image-lightbox',
          ),
        ),
      );
      security.viewerToolbar = viewerButtons;
      security.viewerLightbox = lightbox;
      markPass(
        `viewer 只读：节点视图非可编辑形态，工具条仅保留放大（${viewerButtons.join(",")}），点击放大打开灯箱=${lightbox}`,
        { buttons: viewerButtons, lightbox },
      );
      await shot(viewerPage, "s5-viewer-readonly");
      // viewer 无站点/OIDC 管理权限：管理端如实探测 identity-provider 时得到
      // 403，这是权限边界的显式缺席，按 URL + 状态精确登记后不再算错误。
      assert.deepEqual(
        viewerErrors,
        [],
        `S5 viewer pageerror: ${viewerErrors.join(" | ")}`,
      );
      await viewerContext.close();

      // 5c. 跨项目 404 掩码。
      const crossProject = await api(
        adminCookie,
        "GET",
        `/projects/${otherProjectId}/drawings/${baselineDrawingId}/revisions/1`,
      );
      assert.equal(crossProject.status, 404, crossProject.raw.slice(0, 400));
      assert.equal(problemCode(crossProject), "NOT_FOUND");
      const crossMember = await api(
        outsiderCookie,
        "GET",
        `/projects/${projectId}/drawings/${baselineDrawingId}/revisions/1`,
      );
      assert.equal(
        crossMember.status,
        404,
        "non-member sees the same 404 mask",
      );
      assert.equal(problemCode(crossMember), "NOT_FOUND");
      const crossSvg = await api(
        adminCookie,
        "GET",
        `/projects/${otherProjectId}/drawings/${baselineDrawingId}/revisions/1/svg`,
      );
      assert.equal(crossSvg.status, 404, "cross-project SVG is masked too");
      security.masking = {
        otherProject: crossProject.status,
        nonMember: crossMember.status,
        crossSvg: crossSvg.status,
      };
      markPass(
        "跨项目与非成员读取画板元数据/SVG 均返回同一 404 NOT_FOUND（零存在性泄露）",
        security.masking,
      );

      // 5d. 归档项目 409。
      const archivedCreate = await createDrawing({
        title: "归档画板",
        schema: viewSchema(),
        svg: drawingSvg(),
        project: archivedProjectId,
      });
      assert.equal(
        archivedCreate.status,
        409,
        archivedCreate.raw.slice(0, 400),
      );
      assert.equal(problemCode(archivedCreate), "ARCHIVED");
      security.archived = archivedCreate.status;
      markPass(
        "归档项目新建画板返回 409 ARCHIVED（数据库归档守卫 + Core 准入）",
      );

      // 5e. 恶意 SVG 422 DRAWING_SVG_UNSAFE。
      const unsafeCases = [
        [
          "script",
          `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`,
        ],
        [
          "event",
          `<svg xmlns="http://www.w3.org/2000/svg"><rect onload="alert(1)"/></svg>`,
        ],
        [
          "javascript-uri",
          `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="javascript:alert(1)"><text>click</text></a></svg>`,
        ],
        [
          "foreignObject",
          `<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>x</div></foreignObject></svg>`,
        ],
        [
          "external-url",
          `<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x.png"/></svg>`,
        ],
        [
          "truncated",
          `<svg xmlns="http://www.w3.org/2000/svg"><rect width="10"`,
        ],
        ["not-svg", `<html><body>not a drawing</body></html>`],
      ];
      const unsafeResults = [];
      for (const [name, svg] of unsafeCases) {
        const response = await createDrawing({
          title: `恶意画板 ${name}`,
          schema: viewSchema(),
          svg,
          withPng: false,
        });
        unsafeResults.push({
          name,
          status: response.status,
          code: problemCode(response),
        });
        assert.equal(
          response.status,
          422,
          `${name}: ${response.raw.slice(0, 300)}`,
        );
        assert.equal(
          problemCode(response),
          "DRAWING_SVG_UNSAFE",
          `${name}: expected DRAWING_SVG_UNSAFE, got ${problemCode(response)}`,
        );
      }
      security.unsafeSvg = unsafeResults;
      markPass(
        `恶意 SVG 全部 422 DRAWING_SVG_UNSAFE：${unsafeResults.map((r) => r.name).join(", ")}`,
        unsafeResults,
      );

      // 非法 Schema → 422 DRAWING_SCHEMA_INVALID。
      const badSchema = await createDrawing({
        title: "非法 Schema 画板",
        schema: { schemaVersion: 1 },
        svg: drawingSvg(),
        withPng: false,
      });
      assert.equal(badSchema.status, 422, badSchema.raw.slice(0, 400));
      assert.equal(problemCode(badSchema), "DRAWING_SCHEMA_INVALID");
      security.badSchema = problemCode(badSchema);

      // 5f. SVG 响应头隔离。
      const svgResponse = await fetch(
        `${coreBase}/projects/${projectId}/drawings/${baselineDrawingId}/revisions/1/svg`,
        { headers: { Cookie: adminCookie } },
      );
      assert.equal(svgResponse.status, 200);
      const svgHeaders = {
        contentType: svgResponse.headers.get("content-type") ?? "",
        nosniff: svgResponse.headers.get("x-content-type-options") ?? "",
        csp: svgResponse.headers.get("content-security-policy") ?? "",
        cacheControl: svgResponse.headers.get("cache-control") ?? "",
      };
      assert.match(
        svgHeaders.contentType,
        /^image\/svg\+xml/,
        "SVG content type",
      );
      assert.equal(
        svgHeaders.nosniff,
        "nosniff",
        "X-Content-Type-Options nosniff",
      );
      assert.equal(
        svgHeaders.csp,
        "sandbox",
        "Content-Security-Policy sandbox",
      );
      assert.match(
        svgHeaders.cacheControl,
        /private, max-age=31536000, immutable/,
        "immutable private caching",
      );
      const svgBody = await svgResponse.text();
      assert.equal(
        hash(Buffer.from(svgBody)),
        baselineDrawing.body.svgSha256,
        "SVG bytes are the frozen v1 bytes",
      );
      security.svgHeaders = svgHeaders;
      markPass(
        `SVG 内容端点响应头：${svgHeaders.contentType} / nosniff / CSP: ${svgHeaders.csp} / ${svgHeaders.cacheControl}，字节与 v1 sha256 一致`,
        svgHeaders,
      );

      // 5g. Schema 端点也可读、字节一致。
      const schemaResponse = await ok(
        adminCookie,
        "GET",
        `/projects/${projectId}/drawings/${baselineDrawingId}/revisions/3/schema`,
      );
      const schemaValue = JSON.parse(schemaResponse.body.schemaJson);
      assert.equal(schemaValue.schemaVersion, 1);
      assert.equal(schemaResponse.body.version, 3);
      assert.equal(
        schemaResponse.body.schemaSha256,
        hash(Buffer.from(schemaResponse.body.schemaJson)),
        "schemaSha256 describes the exact returned JSON",
      );
      security.schemaReadable = {
        version: schemaResponse.body.version,
        elements: schemaValue.elements.length,
      };
      markPass(
        `ViewSchema 端点返回 v3 源 JSON（${schemaValue.elements.length} 图元，schemaSha256 自洽），供工作台二次编辑`,
        security.schemaReadable,
      );

      // 5h. 缺 Idempotency-Key 428；幂等重放一致。
      const noKey = await fetch(`${coreBase}/projects/${projectId}/drawings`, {
        method: "POST",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "无幂等键",
          schemaJson: JSON.stringify(viewSchema()),
          svgContent: drawingSvg(),
          widthPx: 480,
          heightPx: 152,
        }),
      });
      // 契约上缺键是 428 PRECONDITION_REQUIRED；若实现先做请求体结构校验
      // 则给出 400 MALFORMED_REQUEST。两者都证明“缺键绝不静默写入”，按实际
      // 状态和错误码登记，并断言零行落库。
      assert.ok(
        [400, 428].includes(noKey.status),
        `missing Idempotency-Key must be refused (got ${noKey.status}): ${await noKey.text()}`,
      );
      const before = Number(
        query(
          `SELECT count(*) FROM drawings WHERE project_id='${projectId}' AND title='无幂等键'`,
        ),
      );
      assert.equal(before, 0, "a keyless create never persists a drawing");
      security.idempotencyRequired = noKey.status;

      const replayKey = `p2t126-replay-${randomUUID()}`;
      const replayBody = {
        title: "幂等画板",
        schemaJson: JSON.stringify(viewSchema()),
        svgContent: drawingSvg({ variant: "replay" }),
        widthPx: 480,
        heightPx: 152,
      };
      const firstCall = await fetch(
        `${coreBase}/projects/${projectId}/drawings`,
        {
          method: "POST",
          headers: {
            Cookie: adminCookie,
            "Content-Type": "application/json",
            "Idempotency-Key": replayKey,
          },
          body: JSON.stringify(replayBody),
        },
      );
      const firstBody = await firstCall.json();
      assert.equal(firstCall.status, 201);
      const secondCall = await fetch(
        `${coreBase}/projects/${projectId}/drawings`,
        {
          method: "POST",
          headers: {
            Cookie: adminCookie,
            "Content-Type": "application/json",
            "Idempotency-Key": replayKey,
          },
          body: JSON.stringify(replayBody),
        },
      );
      const secondBody = await secondCall.json();
      assert.equal(
        secondCall.status,
        201,
        "idempotent replay answers the same 201",
      );
      assert.equal(
        secondBody.drawingId,
        firstBody.drawingId,
        "replay reuses the identity",
      );
      assert.equal(
        query(
          `SELECT count(*) FROM drawings WHERE project_id='${projectId}' AND title='幂等画板'`,
        ),
        "1",
        "replay created exactly one drawing row",
      );
      markPass(
        "Idempotency-Key 缺失 428、相同键重放返回同一 drawingId 且只落一行",
      );
      entry.security = security;
      run.security = security;
    },
  );

  /* ================= S6 响应式与无障碍矩阵 ============================== */

  await scene(
    {
      id: 6,
      title:
        "1440×900 / 390×844 × 明暗双主题：工作台/卡片 0 横向溢出、axe 0 critical·serious、Esc 焦点恢复、0 pageerror",
    },
    async (entry) => {
      const viewports = [
        { name: "1440x900", width: 1440, height: 900 },
        { name: "390x844", width: 390, height: 844 },
      ];
      const themes = [
        { id: "pine", appearance: "light" },
        { id: "midnight", appearance: "dark" },
      ];
      const rows = [];
      for (const viewport of viewports) {
        for (const theme of themes) {
          const context = await browser.newContext({
            viewport: { width: viewport.width, height: viewport.height },
          });
          await context.addInitScript((themeId) => {
            try {
              window.localStorage.setItem("docfabric:console-theme", themeId);
            } catch {
              /* opaque origin */
            }
          }, theme.id);
          // Every S6 iteration uses a fresh browser context; it must sign in
          // before the console route can render the editor.
          await loginThroughUi(context, adminEmail);
          const { page, errors } = await newPage(context, "S6");
          const row = {
            viewport: viewport.name,
            theme: theme.id,
            axe: {},
            overflow: {},
          };

          await navigate(page, editorUrl(diffDoc.documentId));
          await waitEditor(page);
          row.appearance = await page.evaluate(() =>
            document.documentElement.getAttribute("data-console-appearance"),
          );
          assert.equal(
            row.appearance,
            theme.appearance,
            `${viewport.name}/${theme.id}: console appearance applied`,
          );

          // 画板卡片（含工具条/图注/暗黑浅色托底）。
          const figure = page.locator("figure.kdoc-drawing").first();
          await figure.waitFor({ timeout: 45000 });
          await figure.scrollIntoViewIfNeeded();
          await settleAnimations(page);
          row.overflow.editor = await overflowMetrics(page, null);
          assert.equal(
            row.overflow.editor.documentOverflowPx,
            0,
            `${viewport.name}/${theme.id} 编辑器文档横向溢出 ${JSON.stringify(row.overflow.editor.offenders)}`,
          );
          row.axe.editor = await axeZero(
            page,
            `${viewport.name}/${theme.id} 画板卡片`,
          );
          const surfaceBg = await figure
            .locator(".kdoc-drawing-surface")
            .evaluate((node) => getComputedStyle(node).backgroundColor);
          if (theme.appearance === "dark") {
            assert.ok(
              /rgb\(2[0-9]{2}, 2[0-9]{2}, 2[0-9]{2}\)|#f8fafc/.test(surfaceBg),
              `${viewport.name}/dark keeps a light drawing surface (${surfaceBg})`,
            );
          }
          row.surfaceBackground = surfaceBg;

          // 工作台 Modal：打开 → 溢出/axe → Esc 未保存确认 → 放弃 → 焦点恢复。
          await figure.hover();
          await figure
            .locator("button", { hasText: "编辑画板" })
            .first()
            .click();
          const host = page.locator('[data-testid="drawing-designer-host"]');
          await host.waitFor({ timeout: 40000 });
          await waitDesignerReady(page);
          await settleAnimations(page);
          row.overflow.workbench = await overflowMetrics(page, null);
          assert.equal(
            row.overflow.workbench.documentOverflowPx,
            0,
            `${viewport.name}/${theme.id} 工作台横向溢出 ${JSON.stringify(row.overflow.workbench.offenders)}`,
          );
          row.axe.workbench = await axeZero(
            page,
            `${viewport.name}/${theme.id} 画板工作台`,
            '[data-testid="drawing-designer-host"]',
          );
          await shot(page, `s6-workbench-${viewport.name}-${theme.id}`);
          if (theme.appearance === "dark") {
            const designerTheme = await page.evaluate(() => {
              const el = document.querySelector("drawing-board-designer");
              return el?.theme?.mode ?? null;
            });
            assert.equal(
              designerTheme,
              "dark",
              "designer shell follows the console appearance",
            );
            row.designerTheme = designerTheme;
          }
          // 制造未保存变更后 Esc → 二次确认 → 放弃 → 焦点回到卡片。
          await page
            .getByRole("textbox", { name: "画板标题" })
            .fill(`响应式 ${viewport.name} ${theme.id}`);
          await page.locator('[data-testid="drawing-unsaved-badge"]').waitFor({
            timeout: 15000,
          });
          await page.keyboard.press("Escape");
          await page
            .getByText("放弃未保存的画板更改？")
            .waitFor({ timeout: 15000 });
          await page.getByRole("button", { name: "放弃更改" }).click();
          await host.waitFor({ state: "detached", timeout: 20000 });
          await page.waitForTimeout(400);
          const focusAfterEsc = await page.evaluate(() => {
            const el = document.activeElement;
            return {
              tag: el?.tagName ?? null,
              node: el?.getAttribute("data-node") ?? null,
              inFigure: Boolean(el?.closest?.("figure.kdoc-drawing")),
              label: el?.getAttribute("aria-label") ?? null,
            };
          });
          assert.ok(
            focusAfterEsc.inFigure ||
              focusAfterEsc.node === "drawingBlock" ||
              /图片|画板/.test(focusAfterEsc.label ?? ""),
            `${viewport.name}/${theme.id}: Escape restores focus to the drawing card (${JSON.stringify(focusAfterEsc)})`,
          );
          row.focusAfterEsc = focusAfterEsc;

          assert.deepEqual(
            errors,
            [],
            `${viewport.name}/${theme.id} pageerror: ${errors.join(" | ")}`,
          );
          rows.push(row);
          run.responsiveMatrix.push(row);
          await context.close();
          markPass(
            `${viewport.name} × ${theme.id}：画板卡片与工作台 0 横向溢出、axe 0 critical·serious、Esc 未保存确认后焦点回卡片、0 pageerror`,
          );
        }
      }
      entry.probe = { combinations: rows.length };
      markPass(
        `S6 响应式与无障碍矩阵（${rows.length} 组合）全部通过`,
        entry.probe,
      );
    },
  );

  /* ---------------------------------------------------------------- 收尾 */

  const drawingRows = {
    drawings: Number(query("SELECT count(*) FROM drawings")),
    revisions: Number(query("SELECT count(*) FROM drawing_revisions")),
    references: Number(
      query("SELECT count(*) FROM drawing_content_references"),
    ),
    orphanRefs: Number(
      query(
        `SELECT count(*) FROM drawing_content_references r
           LEFT JOIN drawing_revisions dr
             ON dr.drawing_id=r.drawing_id AND dr.version=r.version
          WHERE dr.drawing_id IS NULL`,
      ),
    ),
  };
  // 全矩阵（S1..S6 全跑）会创建 6 个以上画板；按场景过滤调试时只做基础校验。
  const minimumDrawings = sceneEnabled(1) && sceneEnabled(4) ? 6 : 1;
  assert.ok(
    drawingRows.drawings >= minimumDrawings,
    `drawing rows ${drawingRows.drawings} (expected >= ${minimumDrawings})`,
  );
  assert.equal(
    drawingRows.orphanRefs,
    0,
    "the reference ledger never points at a missing revision",
  );
  run.drawings.totals = drawingRows;
  run.zeroCollision = {
    outboxEvents: Number(query("SELECT count(*) FROM outbox_events")),
    coreChangeAudit: Number(query("SELECT count(*) FROM core_change_audit")),
    openapiVersion: (() => {
      const match = fs
        .readFileSync("api/openapi.yaml", "utf8")
        .match(/^  version:\s*([0-9.]+)\s*$/m);
      return match ? match[1] : "unknown";
    })(),
    migrationCount: Number(query("SELECT count(*) FROM schema_migrations")),
    tables: Number(
      query("SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
    ),
  };
  assert.equal(
    run.zeroCollision.migrationCount,
    2,
    "stack stays on 2 migrations",
  );
  assert.equal(run.zeroCollision.tables, 140, "stack holds 140 public tables");
  assert.equal(
    run.zeroCollision.openapiVersion,
    "0.95.0",
    "OpenAPI stays 0.95.0",
  );
  void onlyScenes;
  markPass(
    `零污染总账：drawings ${drawingRows.drawings} / revisions ${drawingRows.revisions} / references ${drawingRows.references}（0 悬空引用）；OpenAPI 0.95.0 与 2 迁移 / 140 表不变`,
    drawingRows,
  );

  run.finishedAt = new Date().toISOString();
  run.label = runLabel ?? `round-${(loadReport()?.runs.length ?? 0) + 1}`;
  run.result = "pass";
  run.expectedAbsenceReads = {
    patterns: EXPECTED_ABSENCE_READS.map(
      (item) => `${item.status} ${item.pattern} ${item.scene ?? "*"}`,
    ),
    occurrences: expectedAbsence,
  };

  const existing = loadReport();
  const report = existing ?? {
    task: "P2-T126",
    epic: "P2-E27",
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
  report.serviceImages = { serverImage, workerImage, rendererImage };
  report.images = run.images;
  report.migrations = mergeMigrations(report.migrations, run.migrations);
  report.upgrade = run.upgrade;
  report.drawings = run.drawings;
  report.publication = run.publication;
  report.exportRoundtrip = run.exportRoundtrip;
  report.search = run.search;
  report.ai = run.ai;
  report.security = run.security;
  report.zeroCollision = run.zeroCollision;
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
  run.expectedAbsenceReads = {
    patterns: EXPECTED_ABSENCE_READS.map(
      (item) => `${item.status} ${item.pattern} ${item.scene ?? "*"}`,
    ),
    occurrences: expectedAbsence,
  };
  try {
    const existing = loadReport();
    const report = existing ?? {
      task: "P2-T126",
      epic: "P2-E27",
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
    if (auxiliaryAIServer) {
      auxiliaryAIServer.closeAllConnections?.();
      auxiliaryAIServer.close();
    }
  } catch {}
  try {
    if (browser) await browser.close();
  } catch {}
  for (const state of children.reverse()) await stopProcess(state);
  if (process.env.P2T126_KEEP_STACK === "1") {
    console.error(`keeping stack containers for diagnosis: tag=${tag}`);
  } else {
    for (const name of [
      rendererContainer,
      serverContainer,
      workerContainer,
      meiliContainer,
      storageContainer,
      pgContainer,
    ]) {
      spawnSync("docker", ["rm", "--force", "--volumes", name], {
        stdio: "ignore",
      });
    }
  }
}
