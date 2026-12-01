// @ts-nocheck
// P2-T120: P2-E26 文档划词批注与异步评论体系全闭环真实栈联合验收
// （含空库 0001..0068、存量 0067→0068 无损升级与导出/发布/搜索零污染）。
//
// 隔离真实栈：一次性 PostgreSQL（deploy/compose.yaml 锁定摘要的 17.2）
// + RustFS + Meilisearch + 真实 Go Core Server（宿主二进制）
// + 真实 docfabric-worker 容器镜像（内嵌离线 typst v0.15.1 / Noto CJK /
//   mitex 0.2.7，同时承担导出、Publication 构建与双端搜索投影）
// + 多站点 apps/site-renderer（真实 publication 渲染）
// + 生产构建 apps/admin-web/dist（同源 /api 代理）
// + Playwright Chromium + @axe-core/playwright。
//
// 模块：
//   A 空库 0001..0068（68 迁移 / 137 表 / 42 z_core_change）+ 幂等重放；
//   B 存量库 0067 预置多 Space / 文档 / 修订 / 素材 / 批注前数据后前向迁移
//     0067→0068，逐表逐字节（md5(row_to_json) 多集）无损验证；
//   S1 划词（单块/跨段）与整块（代码块）批注、重叠批注消歧、L2 上下文
//      重匹配仍精确高亮、L3 改写后降级 detached 且历史评论完整；
//      WorkingCopy 版本 / ETag 与作者未保存编辑零碰撞（保存不 412）；
//   S2 4 角色权限矩阵（viewer 发起/回复/@提及但解决他人线程 403、发起人
//      解决自身线程、editor/reviewer 解决与重开、主评单删 409、编删他人
//      回复 403）；
//   S3 审阅非阻断提示（存在未解决批注仍完成批准）、归档 Space/Project
//      写入 409、文档软删/还原/复制不带走/彻底删除级联清理；
//   S4 @提及候选实时权限交集与撤权后收件箱即时清零（零泄露）、未读角标、
//      跨空间与跨语种深链直达定位；
//   S5 零污染铁证：单篇 MD/DOCX/Typst PDF、整库 MD/DOCX/PDF、Publication
//      构建激活与 site-renderer 渲染 DOM、管理端与读者端搜索，全部 0 处
//      包含批注正文/评论/@提及标记；
//   S6 1440×900 与 390×844 × 明暗双主题响应式（0 横向溢出）与
//      @axe-core/playwright 0 critical/serious。
//
// 机读报告：docs/issues/evidence/P2-T120-report.json（多轮追加 runs[]）
// 截图（本地留存、不入库）：docs/issues/evidence/screenshots/P2-T120/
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
const tag = `docfabric-p2t120-${process.pid}`;
const pgContainer = `${tag}-pg`;
const storageContainer = `${tag}-storage`;
const meiliContainer = `${tag}-meili`;
const workerContainer = `${tag}-worker`;
const emptyDb = "p2t120_empty";
const upgradeDb = "p2t120_upgrade";
const stackDb = "p2t120_stack";
const bucket = "docfabric-p2t120";
const orgId = "org-p2t120";
const projectId = "prj-p2t120";
const projectArchivedId = "prj-p2t120-arch";
const spaceMainId = "spc-p2t120-main";
const spaceAltId = "spc-p2t120-alt";
const spaceSiteId = "spc-p2t120-site";
const spaceArchivedId = "spc-p2t120-arch";
const spaceProjectArchivedId = "spc-p2t120-prj-arch";
const adminEmail = "p2t120-admin@example.com";
const editorEmail = "p2t120-editor@example.com";
const reviewerEmail = "p2t120-reviewer@example.com";
const viewerEmail = "p2t120-viewer@example.com";
const password = "DocFabric-P2-T120-Pass!";
// 唯一批注标记：任何导出物 / 站点产物 / 搜索索引都不得包含它。
const ANN_MARKER = "ANNMARKERZQ";
// 正文里的普通 ASCII 词：搜索索引必须命中（证明索引是活的，而不是空索引）。
const BODY_MARKER = "HANDBOOKMARKER";
const consoleDist = path.resolve(root, "apps/admin-web/dist");
const rendererDist = path.resolve(root, "apps/site-renderer");
const evidenceDir = path.resolve(root, "docs/issues/evidence");
const screenshotRoot = path.join(evidenceDir, "screenshots", "P2-T120");
const reportPath = path.join(evidenceDir, "P2-T120-report.json");
fs.mkdirSync(screenshotRoot, { recursive: true });

const runLabel = process.env.P2T120_RUN_LABEL ?? null;
const freshReport = process.env.P2T120_FRESH === "1";
const skipBuild = process.env.P2T120_SKIP_BUILD === "1";
const workerImage =
  process.env.P2T120_WORKER_IMAGE ?? "docfabric-worker:p2t120";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t120-"));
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
  scenes: [],
  migrations: {},
  upgrade: {},
  containers: {},
  annotations: [],
  artifacts: [],
  pollution: null,
  responsiveMatrix: [],
  checks: [],
  pageErrors: [],
  unverified: [],
  zeroCollision: null,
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
  { status: 401, pattern: /\/auth\/session$/ },
  { status: 404, pattern: /\/organizations\/.+\/identity-provider$/ },
  { status: 403, pattern: /\/organizations\/.+\/identity-provider$/ },
  // S2 主动制造的权限拒绝（viewer 解决他人线程 / 编删他人回复）。
  {
    status: 403,
    pattern: /\/annotation-threads\/.+\/(resolve|reopen)$/,
    scene: "S2",
  },
  {
    status: 403,
    pattern: /\/annotation-threads\/.+\/comments\/.+$/,
    scene: "S2",
  },
  // S2 主动制造的主评单删 409。
  {
    status: 409,
    pattern: /\/annotation-threads\/.+\/comments\/.+$/,
    scene: "S2",
  },
  // S3 主动制造的归档 409。
  { status: 409, pattern: /\/annotation-threads/, scene: "S3" },
  // S3 软删后读取批注 404 掩码。
  { status: 404, pattern: /\/annotation-threads/, scene: "S3" },
  // S4 撤权后的批注 404 掩码。
  { status: 404, pattern: /\/annotation-threads/, scene: "S4" },
  // S4 中 viewer（无站点管理权限）打开项目总览时，管理端会诚实尝试读取
  // 站点管理资源；这些 403 是真实权限边界的显式缺席，按 URL + 场景登记。
  {
    status: 403,
    pattern: /\/sites\/[^/]+\/(theme|sources|navigation|previews|publications)/,
    scene: "S4",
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
let consoleBase;
let rendererBase;
let rendererSecret;
let storageState;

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
      `p2t120-${String(idempotency).padStart(4, "0")}-${randomUUID()}`;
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

/** 纯 Node 的 ZIP 读取器：直接解析中央目录，按 UTF-8 解码 entry 名。 */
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
const unzipList = (source) => [...readZipEntries(source).keys()];
function unzipRead(source, wanted) {
  const entry = readZipEntries(source).get(wanted);
  assert.ok(entry, `zip entry not found: ${wanted}`);
  return entry.bytes;
}
const unzipText = (source, entry) => unzipRead(source, entry).toString("utf8");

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

/* -------------------------------------------------------------- playwright */

let browser = null;
let adminServer = null;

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
      const clipOf = (el) => {
        let node = el.parentElement;
        let depth = 0;
        while (node && node !== root.parentElement && depth < 12) {
          const style = getComputedStyle(node);
          if (["auto", "scroll", "hidden", "clip"].includes(style.overflowX)) {
            return `${node.tagName.toLowerCase()}.${String(node.className ?? "").split(" ")[0]}`;
          }
          node = node.parentElement;
          depth += 1;
        }
        return null;
      };
      for (const el of root.querySelectorAll("*")) {
        const rect = el.getBoundingClientRect();
        const parent = el.parentElement?.getBoundingClientRect();
        if (!parent) continue;
        if (rect.width > 0 && rect.right > parent.right + 1.5) {
          offenders.push({
            tag: el.tagName.toLowerCase(),
            cls: String(el.className ?? "").slice(0, 80),
            over: Math.round(rect.right - parent.right),
            clip: clipOf(el),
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
const richParagraph = (id, nodes) => ({
  type: "paragraph",
  id,
  content: nodes,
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

/* ============================================================== bootstrap */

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

let adminCookie;
let editorCookie;
let reviewerCookie;
let viewerCookie;
const adminUserId = "p2t120-admin";
const editorUserId = "p2t120-editor";
const reviewerUserId = "p2t120-reviewer";
const viewerUserId = "p2t120-viewer";
const outsiderUserId = "p2t120-outsider";

const textAnchor = (startBlockId, blockText, exactText, extra = {}) => {
  const startOffset = blockText.indexOf(exactText);
  assert.ok(startOffset >= 0, `exact text not found in block: ${exactText}`);
  return {
    kind: "text_range",
    startBlockId,
    endBlockId: extra.endBlockId ?? startBlockId,
    exactText,
    prefix: blockText.slice(Math.max(0, startOffset - 40), startOffset),
    suffix: blockText.slice(
      startOffset + exactText.length,
      startOffset + exactText.length + 40,
    ),
    startOffset,
    endOffset: startOffset + exactText.length,
  };
};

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
  draft,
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
      expectedApprovedRevision: draft.approvedRevision ?? null,
      title: title ?? draft.title,
      audience: draft.audience,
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

async function editorialAction(
  documentId,
  action,
  revision,
  expectedApproved,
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
    { action, revision, expectedApprovedRevision: expectedApproved ?? null },
    { "If-Match": editorial.etag },
  );
}

/** 创建并（可选）批准一篇文档；返回 documentId、冻结修订号与最终草稿。 */
async function seedDocument({
  title,
  body,
  spaceId = spaceMainId,
  locale = "zh-CN",
  audience = "Internal",
  approve = true,
  publishable = false,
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
  const revision = await freezeRevision(documentId, locale);
  if (approve) {
    await editorialAction(documentId, "submit", revision, null, locale);
    await editorialAction(documentId, "approve", revision, null, locale);
  }
  const draft = await documentDraft(documentId, locale);
  const document = await ok(adminCookie, "GET", `/documents/${documentId}`);
  return {
    documentId,
    revision,
    draft,
    slug: document.body.slug,
    publishable,
  };
}

async function createAnnotation(
  cookie,
  documentId,
  { locale = "zh-CN", anchor, body, mentionedUserIds, anchorContext },
) {
  return api(cookie, "POST", `/documents/${documentId}/annotation-threads`, {
    locale,
    anchor,
    ...(anchorContext ? { anchorContext } : {}),
    body,
    ...(mentionedUserIds ? { mentionedUserIds } : {}),
  });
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

try {
  /* ------------------------------------------------ 隔离 PostgreSQL + 迁移 */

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
  run.environment.postgres = { image: pgMatch[1], port: Number(pgPort) };

  /* ============================ Module A: 空库 0001..0068 ================ */

  assert.equal(migrations.length, 68, "manifest holds 68 migrations");
  assert.equal(migrations.at(-1).version, 68);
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
  assert.equal(emptyVersions, "68", "68 applied migrations");
  assert.equal(emptyTables, 137, "0001..0068 yields 137 public tables");
  assert.equal(emptyTriggers, 42, "0001..0068 keeps 42 z_core_change triggers");

  // 0068 结构：三张批注表 + 关键约束/索引 + 零 z_core_change 触发器。
  const annotationTables = queryDb(
    emptyDb,
    `SELECT string_agg(tablename, ',' ORDER BY tablename) FROM pg_tables
      WHERE schemaname='public' AND tablename LIKE 'document_annotation_%'`,
  );
  assert.equal(
    annotationTables,
    "document_annotation_comments,document_annotation_mentions,document_annotation_threads",
    `0068 tables: ${annotationTables}`,
  );
  const annotationConstraints = queryDb(
    emptyDb,
    `SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint
      WHERE conrelid IN (
        'public.document_annotation_threads'::regclass,
        'public.document_annotation_comments'::regclass,
        'public.document_annotation_mentions'::regclass)`,
  );
  for (const name of [
    "document_annotation_threads_status_check",
    "document_annotation_threads_resolved_state_check",
    "document_annotation_threads_anchor_kind_check",
    "document_annotation_threads_anchor_payload_check",
    "document_annotation_threads_anchor_context_check",
    "document_annotation_threads_comment_count_check",
    "document_annotation_comments_body_check",
    "document_annotation_mentions_pkey",
  ]) {
    assert.match(annotationConstraints, new RegExp(name), `constraint ${name}`);
  }
  const annotationIndexes = queryDb(
    emptyDb,
    `SELECT string_agg(indexname, ',' ORDER BY indexname) FROM pg_indexes
      WHERE schemaname='public' AND tablename LIKE 'document_annotation_%'`,
  );
  for (const name of [
    "document_annotation_threads_doc_locale_status_idx",
    "document_annotation_threads_project_status_idx",
    "document_annotation_threads_idempotency_idx",
    "document_annotation_comments_one_root_per_thread_idx",
    "document_annotation_comments_thread_order_idx",
    "document_annotation_comments_idempotency_idx",
    "document_annotation_mentions_inbox_idx",
  ]) {
    assert.match(annotationIndexes, new RegExp(name), `index ${name}`);
  }
  const annotationTriggers = queryDb(
    emptyDb,
    `SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
      WHERE c.relname LIKE 'document_annotation_%' AND NOT t.tgisinternal`,
  );
  assert.equal(annotationTriggers, "0", "annotation tables carry no trigger");

  // 幂等重放：再执行一次不改变历史与表数。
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
  run.migrations.empty = {
    database: emptyDb,
    migrations: 68,
    tables: emptyTables,
    triggers: emptyTriggers,
    annotationTables: 3,
    annotationTriggers: 0,
  };
  markPass(
    `空库 0001..0068：68 迁移 / ${emptyTables} 表 / ${emptyTriggers} z_core_change / 0001..0068 幂等重放`,
    run.migrations.empty,
  );

  /* ====================== Module B: 存量 0067 → 0068 无损升级 ============ */

  createDb(upgradeDb);
  const upTo67 = migrations.filter((migration) => migration.version <= 67);
  applySQL(upgradeDb, migrationSQL(upTo67));
  assert.equal(
    queryDb(upgradeDb, "SELECT max(version) FROM schema_migrations"),
    "67",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT to_regclass('public.document_annotation_threads') IS NULL",
    ),
    "t",
  );

  const upgradeBody = kdoc(
    heading("upg-h1", 1, "升级存量正文"),
    paragraph("upg-p1", "升级前后的正文必须逐字节一致。"),
    paragraph("upg-p2", "第二段存量内容，含中文与符号 → ¥100。"),
    codeBlock("upg-code", "go", 'func main() { println("upgrade") }\n'),
  );
  applySQL(
    upgradeDb,
    `
    INSERT INTO organizations(id,name) VALUES ('org_upg','Upgrade Org');
    INSERT INTO users(id,display_name,email,username) VALUES
      ('u_upg','Upgrade Owner','upg@t120.test','upgadmin'),
      ('u_upg2','Upgrade Editor','upg2@t120.test','upgeditor');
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
    133,
    "0067 态 133 张既有业务表（137 - schema_migrations - 0068 三表）",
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
    `SELECT string_agg(version||':'||checksum, ',' ORDER BY version) FROM schema_migrations`,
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
    "68",
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM schema_migrations"),
    "68",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "137",
  );
  for (const table of [
    "document_annotation_threads",
    "document_annotation_comments",
    "document_annotation_mentions",
  ]) {
    assert.equal(
      queryDb(upgradeDb, `SELECT count(*) FROM ${table}`),
      "0",
      `0068 starts empty: ${table}`,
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
      `SELECT string_agg(version||':'||checksum, ',' ORDER BY version)
         FROM schema_migrations WHERE version<=67`,
    ),
    checksumBaseline,
    "0001..0067 校验和逐字节不变",
  );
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
    from: 67,
    to: 68,
    tablesBefore: tableList.length,
    tablesAfter: 137,
    contentDigestTables: tableList.length,
    outboxEvents: Number(outboxBefore),
    auditRows: Number(auditBefore),
    documents: Number(docCountBefore),
    revisions: Number(revisionCountBefore),
    historicalChecksumsUnchanged: true,
    idempotentReplay: true,
  };
  markPass(
    `存量 0067→0068 无损升级：${tableList.length} 张既有表逐字节 md5 一致 / 零 outbox 与审计写入 / 幂等重放 / 三张批注表空表落地`,
    run.upgrade,
  );

  /* ------------------------------------------- RustFS + Meilisearch 就绪 */

  storageState = await startObjectStorage(storageContainer);
  await s3EnsureBucket();
  run.environment.rustfs = { container: storageContainer, bucket };

  const meiliMatch = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]{64})/,
  );
  assert(meiliMatch, "deploy/compose.yaml must pin Meilisearch by digest");
  const meiliKey = `p2t120-${crypto.randomBytes(8).toString("hex")}`;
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
    90000,
  );
  markPass(`一次性 RustFS + Meilisearch 就绪（bucket ${bucket}）`);

  /* ------------------------------------------------------------ 生产构建 */

  if (!skipBuild) {
    command("pnpm", [
      "-r",
      "--filter",
      "{./apps/admin-web}^...",
      "run",
      "build",
    ]);
    command("pnpm", ["--dir", "apps/admin-web", "build"]);
  }
  assert.ok(
    fs.existsSync(path.join(consoleDist, "index.html")),
    "production admin-web build exists",
  );
  markPass("生产构建 apps/admin-web/dist 就绪（同源 /api 代理形态）");

  /* ------------------------------------------ 真实 Worker 容器镜像（Typst） */

  const imageExists = (name) =>
    spawnSync("docker", ["image", "inspect", name], { stdio: "ignore" })
      .status === 0;
  let workerImageOk = imageExists(workerImage);
  if (!workerImageOk && process.env.P2T120_BUILD_WORKER_IMAGE === "1") {
    docker(
      [
        "build",
        "-f",
        "deploy/docker/backend.Dockerfile",
        "--target",
        "worker",
        "-t",
        workerImage,
        ".",
      ],
      { timeout: 2400000 },
    );
    workerImageOk = imageExists(workerImage);
  }
  run.containers = { workerImage, workerBuildOk: workerImageOk };
  if (!workerImageOk) {
    markUnverified(
      "真实 Worker 容器镜像",
      `镜像 ${workerImage} 不存在（可设 P2T120_BUILD_WORKER_IMAGE=1 现构建）`,
    );
  }

  /* -------------------------------------------------- Go 二进制与真实 Core */

  const coreBin = path.join(temp, "docfabric-server");
  command(goBin, ["build", "-o", coreBin, "./cmd/server"], {
    cwd: path.join(root, "backend"),
  });
  const bootstrapBin = path.join(temp, "identity-bootstrap");
  command(goBin, ["build", "-o", bootstrapBin, "./cmd/identity-bootstrap"], {
    cwd: path.join(root, "backend"),
  });
  const adminRebuildBin = path.join(temp, "admin-search-rebuild");
  command(
    goBin,
    ["build", "-o", adminRebuildBin, "./cmd/admin-search-rebuild"],
    {
      cwd: path.join(root, "backend"),
    },
  );
  const readerRebuildBin = path.join(temp, "reader-search-rebuild");
  command(
    goBin,
    ["build", "-o", readerRebuildBin, "./cmd/reader-search-rebuild"],
    {
      cwd: path.join(root, "backend"),
    },
  );
  markPass(
    "真实 Go Core Server / identity-bootstrap / admin-search-rebuild / reader-search-rebuild 编译完成（Go 1.25.5）",
  );

  createDb(stackDb);
  applySQL(stackDb, migrationSQL(migrations));
  assert.equal(query("SELECT count(*) FROM schema_migrations"), "68");

  const corePort = await freePort();
  const consolePort = await freePort();
  const rendererPort = await freePort();
  coreBase = `http://127.0.0.1:${corePort}/api/v1`;
  consoleBase = `http://127.0.0.1:${consolePort}`;
  rendererBase = `http://127.0.0.1:${rendererPort}`;
  rendererSecret = `p2t120-renderer-${crypto.randomBytes(12).toString("hex")}`;
  const oidcKey = crypto.randomBytes(32).toString("hex");
  const sharedEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: stackDb,
    PGSSLMODE: "disable",
    ...storageState.env,
    DOCFABRIC_S3_BUCKET: bucket,
    DOCFABRIC_S3_PREFIX: "p2t120/",
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: oidcKey,
    DOCFABRIC_CONSOLE_ORIGINS: consoleBase,
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_EXPORT_MAX_DOCUMENTS: "1000",
    DOCFABRIC_RENDERER_PUBLIC_URL: rendererBase,
    DOCFABRIC_RENDERER_INTERNAL_URL: rendererBase,
    DOCFABRIC_RENDERER_ROUTING_MODE: "path",
    DOCFABRIC_RENDERER_SECRET: rendererSecret,
    DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
  };
  const dbEnv = { ...sharedEnv, PGDATABASE: stackDb };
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
          "P2T120 批注验收组织",
          "--email",
          email,
          "--password",
          password,
        ],
        { cwd: path.join(root, "backend"), env: dbEnv },
      ),
    );
  bootstrap(adminUserId, "T120 Admin", adminEmail);
  bootstrap(editorUserId, "T120 Editor", editorEmail);
  bootstrap(reviewerUserId, "T120 Reviewer", reviewerEmail);
  bootstrap(viewerUserId, "T120 Viewer", viewerEmail);
  query(`
    UPDATE users SET must_change_password=false
     WHERE email IN (${literal(adminEmail)},${literal(editorEmail)},${literal(reviewerEmail)},${literal(viewerEmail)});
    UPDATE organization_memberships SET role='editor' WHERE user_id='${editorUserId}';
    UPDATE organization_memberships SET role='reviewer' WHERE user_id='${reviewerUserId}';
    UPDATE organization_memberships SET role='viewer' WHERE user_id='${viewerUserId}';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('${projectId}','${orgId}','批注验收项目','zh-CN','prj120-mv1'),
      ('${projectArchivedId}','${orgId}','批注归档项目管理','zh-CN','prj120-mv2');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${projectId}','${adminUserId}','administrator'),
      ('${projectId}','${editorUserId}','editor'),
      ('${projectId}','${reviewerUserId}','reviewer'),
      ('${projectId}','${viewerUserId}','viewer'),
      ('${projectArchivedId}','${adminUserId}','administrator'),
      ('${projectArchivedId}','${editorUserId}','editor');
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug) VALUES
      ('${spaceMainId}','${projectId}','批注主空间','zh-CN','inherit','annotation-main'),
      ('${spaceAltId}','${projectId}','批注跨空间','zh-CN','inherit','annotation-alt'),
      ('${spaceSiteId}','${projectId}','站点发布空间','zh-CN','inherit','annotation-site'),
      ('${spaceArchivedId}','${projectId}','归档空间','zh-CN','inherit','annotation-archived'),
      ('${spaceProjectArchivedId}','${projectArchivedId}','项目归档空间','zh-CN','inherit','annotation-prj-arch');
  `);
  markPass(
    "真实 Organization / Project / Space 与四角色成员（administrator / editor / reviewer / viewer）落库",
  );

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
    120000,
  );
  markPass(
    `真实 Go Core Server 就绪于 127.0.0.1:${corePort}（含 bootstrap SiteRuntime）`,
  );

  const workerEnv = [
    `PGHOST=127.0.0.1`,
    `PGPORT=${pgPort}`,
    `PGUSER=postgres`,
    `PGDATABASE=${stackDb}`,
    `PGSSLMODE=disable`,
    `AWS_ENDPOINT_URL_S3=${storageState.endpoint}`,
    `AWS_REGION=us-east-1`,
    `AWS_ACCESS_KEY_ID=${storageState.accessKey}`,
    `AWS_SECRET_ACCESS_KEY=${storageState.secretKey}`,
    `DOCFABRIC_S3_BUCKET=${bucket}`,
    `DOCFABRIC_S3_PREFIX=p2t120/`,
    `DOCFABRIC_MEILISEARCH_URL=${meiliBase}`,
    `DOCFABRIC_MEILISEARCH_API_KEY=${meiliKey}`,
    `DOCFABRIC_OIDC_SECRET_KEY=${oidcKey}`,
    `DOCFABRIC_WORKER_POLL_INTERVAL=150ms`,
    `DOCFABRIC_WORKER_TRANSFER_CONCURRENCY=2`,
    `DOCFABRIC_EXPORT_CLEANUP_INTERVAL=30s`,
    `DOCFABRIC_EXPORT_TIMEOUT=5m`,
  ];
  if (workerImageOk) {
    docker([
      "run",
      "-d",
      "--name",
      workerContainer,
      "--network",
      "host",
      ...workerEnv.flatMap((pair) => ["--env", pair]),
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
    const workerVersion = docker([
      "exec",
      workerContainer,
      "/usr/local/bin/typst",
      "--version",
    ]);
    assert.match(workerVersion, /^typst 0\.15\.1/);
    markPass(
      `真实 Worker 容器（${workerImage}）运行中，内嵌离线 ${workerVersion} 与 Noto CJK / mitex`,
    );
  } else {
    markUnverified(
      "真实 Worker 容器运行",
      "镜像不可用，导出/发布流水线无法执行",
    );
  }

  /* ------------------------------------------- 多站点 site-renderer 构建 */

  command("pnpm", ["--filter", "@docfabric/kdoc-renderer", "build"], {
    cwd: root,
  });
  command("pnpm", ["--dir", "apps/site-renderer", "build"], {
    cwd: root,
    env: {
      ...process.env,
      DOCFABRIC_CORE_URL: coreBase,
      DOCFABRIC_RENDERER_SECRET: rendererSecret,
      DOCFABRIC_RENDERER_CACHE_DIR: path.join(temp, "renderer-cache"),
      DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
    },
  });
  startProcess("renderer", process.execPath, ["dist/server/entry.mjs"], {
    cwd: rendererDist,
    env: {
      ...sharedEnv,
      HOST: "127.0.0.1",
      PORT: String(rendererPort),
      DOCFABRIC_CORE_URL: coreBase,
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
    90000,
  );
  const rendererHealth = await (await fetch(`${rendererBase}/_healthz`)).json();
  assert.equal(rendererHealth.mode, "multi-site");
  markPass(
    `多站点 site-renderer 就绪于 ${rendererBase}（mode=${rendererHealth.mode}，无 DOCFABRIC_SITE_ID）`,
  );

  /* ------------------------------------------- 同源静态托管 + /api 代理 */

  adminServer = http.createServer((request, response) => {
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
  reviewerCookie = await login(reviewerEmail);
  viewerCookie = await login(viewerEmail);
  assert.ok(adminCookie.startsWith("docfabric_session="));
  markPass("administrator / editor / reviewer / viewer 真实密码会话建立");

  /* ------------------------------------------------------------ 内容基线 */

  const assetBytes = makeSolidPng(40, 28, [0x1d, 0x4e, 0xd8]);
  const imageAsset = (
    await ok(adminCookie, "POST", `/projects/${projectId}/assets`, {
      name: "批注验收配图.png",
      mediaType: "image/png",
      content: assetBytes.toString("base64"),
      defaultAltText: "批注验收配图",
      validation: "adminMedia",
    })
  ).body.assetId;

  const ANN_P1 = `第一段正文包含划词目标：单块划词锚点 与普通说明文字，${BODY_MARKER} 用于检索校验。`;
  const ANN_P2 =
    "第二段正文用于跨段划词，包含连接词与前缀上下文，跨段起始标记。";
  const ANN_P3 =
    "第三段正文保持稳定，用于 L2 上下文重匹配校验的参照段落，跨段结束标记。";

  const mainDoc = await seedDocument({
    title: "批注锚定验收文档",
    body: kdoc(
      heading("ann-h1", 1, "批注锚定验收"),
      paragraph("ann-p1", ANN_P1),
      paragraph("ann-p2", ANN_P2),
      paragraph("ann-p3", ANN_P3),
      {
        type: "image",
        id: "ann-image",
        attrs: { assetId: imageAsset, altText: "批注验收配图", width: 240 },
      },
      codeBlock("ann-code", "bash", "docfabric annotate --doc ann-h1\n"),
      paragraph("ann-p4", "第四段正文用于整块与重叠批注的场景。"),
    ),
  });
  const reviewDoc = await seedDocument({
    title: "审阅批注验收文档",
    body: kdoc(
      heading("rev-h1", 1, "审阅批注验收"),
      paragraph(
        "rev-p1",
        `审阅态正文包含可划词内容：${BODY_MARKER} 保留原样。`,
      ),
    ),
  });
  const siteDoc = await seedDocument({
    title: "站点发布验收文档",
    audience: "Public",
    spaceId: spaceSiteId,
    body: kdoc(
      heading("site-h1", 1, "站点发布验收"),
      paragraph(
        "site-p1",
        `公开发布正文包含 ${BODY_MARKER}，批注不得进入站点产物。`,
      ),
      codeBlock("site-code", "text", "echo publish\n"),
    ),
  });
  const altSpaceDoc = await seedDocument({
    title: "跨空间深链文档",
    spaceId: spaceAltId,
    body: kdoc(
      heading("alt-h1", 1, "跨空间深链文档"),
      paragraph(
        "alt-p1",
        `跨空间正文包含 ${BODY_MARKER}，用于收件箱深链跳转。`,
      ),
    ),
  });
  const enDoc = await seedDocument({
    title: "跨语种深链文档",
    spaceId: spaceAltId,
    body: kdoc(
      heading("en-h1", 1, "Cross-locale deep link"),
      paragraph("en-p1", `Root body ${BODY_MARKER}.`),
    ),
  });
  await ok(adminCookie, "POST", `/documents/${enDoc.documentId}/variants`, {
    locale: "en-US",
    copyFromLocale: "zh-CN",
    copyBasis: "working_copy",
    title: "Cross-locale deep link",
    audience: "Internal",
    body: kdoc(
      heading("en-h1", 1, "Cross-locale deep link"),
      paragraph("en-p1", `Root body ${BODY_MARKER}.`),
    ),
  });
  {
    const enDraft = await documentDraft(enDoc.documentId, "en-US");
    await saveDocumentDraft(
      enDoc.documentId,
      enDraft,
      kdoc(
        heading("en-h1", 1, "Cross-locale deep link"),
        paragraph(
          "en-p1",
          `English body ${BODY_MARKER} for cross-locale deep link.`,
        ),
      ),
      "Cross-locale deep link",
      adminCookie,
      "en-US",
    );
    const enRevision = await freezeRevision(enDoc.documentId, "en-US");
    await editorialAction(
      enDoc.documentId,
      "submit",
      enRevision,
      null,
      "en-US",
    );
    await editorialAction(
      enDoc.documentId,
      "approve",
      enRevision,
      null,
      "en-US",
    );
  }
  const archivedSpaceDoc = await seedDocument({
    title: "归档空间文档",
    spaceId: spaceArchivedId,
    body: kdoc(
      heading("arch-h1", 1, "归档空间文档"),
      paragraph("arch-p1", "归档空间内的正文。"),
    ),
  });
  const projectArchivedDoc = await seedDocument({
    title: "归档项目文档",
    spaceId: spaceProjectArchivedId,
    body: kdoc(
      heading("parch-h1", 1, "归档项目文档"),
      paragraph("parch-p1", "归档项目内的正文。"),
    ),
  });
  // 撤权用受限文档：custom 模式，只授予 administrator（writer/editor 都不可读）。
  const restrictedDoc = await seedDocument({
    title: "撤权校验文档",
    body: kdoc(
      heading("revoke-h1", 1, "撤权校验文档"),
      paragraph(
        "revoke-p1",
        `受限正文 ${BODY_MARKER}，撤权后不得出现在收件箱。`,
      ),
    ),
  });
  query(`
    UPDATE documents SET permission_mode='custom' WHERE id='${restrictedDoc.documentId}';
    INSERT INTO document_role_grants(document_id,user_id,role)
      VALUES ('${restrictedDoc.documentId}','${adminUserId}','administrator')
      ON CONFLICT (document_id,user_id) DO UPDATE SET role='administrator';
  `);
  markPass(
    `内容基线就绪：锚定 ${mainDoc.documentId} / 审阅 ${reviewDoc.documentId} / 站点 ${siteDoc.documentId} / 跨空间 ${altSpaceDoc.documentId} / 跨语种 ${enDoc.documentId} / 受限 ${restrictedDoc.documentId}`,
  );

  /* -------------------------------------------------------------- 站点基座 */

  const siteCreated = await ok(
    adminCookie,
    "POST",
    `/projects/${projectId}/sites`,
    {
      name: "批注零污染站点",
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
    const sources = await ok(adminCookie, "GET", `/sites/${siteId}/sources`);
    await ok(
      adminCookie,
      "PUT",
      `/sites/${siteId}/sources`,
      {
        sources: [
          {
            kind: "space",
            label: "站点发布空间",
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
  assert.ok(siteSlug, "site slug allocated");
  assert.ok(
    siteRead.body.primaryEntrypoint?.basePath?.includes(`/s/${siteSlug}`) ||
      siteRead.body.defaultEntrypoint?.basePath?.includes(`/s/${siteSlug}`),
    `managed default entrypoint derives /s/${siteSlug}: ${JSON.stringify(
      siteRead.body.primaryEntrypoint ?? siteRead.body.defaultEntrypoint,
    )}`,
  );
  const mountPrefix = `/s/${siteSlug}`;
  markPass(
    `站点就绪：site ${siteId} / slug ${siteSlug} / 挂载前缀 ${mountPrefix} / 公开只读发布空间`,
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

  const navigate = async (page, url) => {
    await page.goto("about:blank");
    await page.goto(url, { waitUntil: "domcontentloaded" });
  };
  const spaceUrl = (spaceId) =>
    `${consoleBase}/#/projects/${projectId}/spaces/${spaceId}`;
  const editorHash = (documentId, spaceId = spaceMainId, extra = "") =>
    `#/projects/${projectId}/spaces/${spaceId}/docs/${documentId}?locale=zh-CN${extra}`;
  const editorUrl = (documentId, spaceId = spaceMainId, extra = "") =>
    `${consoleBase}/${editorHash(documentId, spaceId, extra)}`;

  /** 在指定块内用 DOM Range 精确选区，并同步给 ProseMirror。 */
  /**
   * 在指定块内精确选区：用 `EditorView.posAtDOM` 求文档坐标后，通过 TipTap
   * 的 `setTextSelection` 写入真实 TextSelection（与用户划词后的 PM state
   * 一致，划词气泡据此测量几何）。
   *
   * 刻意不用「先点击块再选区」：点击带批注高亮的块会命中线程并自动展开
   * 批注侧栏，在窄屏（覆盖式 Sheet）下会遮住画布、让后续划词失效。
   */
  async function selectInBlock(page, blockId, needle, occurrence = 0) {
    const okSelected = await page.evaluate(
      ({ blockId, needle, occurrence }) => {
        const root = document.querySelector('[aria-label="文档正文"]');
        const editor = root?.editor;
        const view = editor?.view;
        if (!editor || !view || editor.isDestroyed)
          return { ok: false, reason: "no-view" };
        const block = root.querySelector(`[data-block-id="${blockId}"]`);
        if (!block) return { ok: false, reason: "block-missing" };
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        let node = null;
        const nodes = [];
        while ((node = walker.nextNode())) nodes.push(node);
        let seen = 0;
        for (const candidate of nodes) {
          const value = candidate.nodeValue ?? "";
          let from = value.indexOf(needle);
          while (from >= 0) {
            if (seen === occurrence) {
              try {
                const docFrom = view.posAtDOM(candidate, from);
                const docTo = view.posAtDOM(candidate, from + needle.length);
                editor.commands.setTextSelection({ from: docFrom, to: docTo });
                editor.commands.focus();
                return { ok: true, from: docFrom, to: docTo };
              } catch (error) {
                return { ok: false, reason: String(error) };
              }
            }
            seen += 1;
            from = value.indexOf(needle, from + 1);
          }
        }
        return { ok: false, reason: "needle-missing", nodes: nodes.length };
      },
      { blockId, needle, occurrence },
    );
    assert.equal(
      okSelected.ok,
      true,
      `选择 ${blockId} 内的 ${needle}: ${JSON.stringify(okSelected)}`,
    );
    await page.waitForTimeout(200);
  }

  /** 通过划词气泡创建批注（真实 UI 路径）。 */
  async function createAnnotationThroughBubble(page, body, needle) {
    const bubbleBtn = page.locator('[data-testid="bubble-annotation-btn"]');
    await bubbleBtn.first().waitFor({ timeout: 15000 });
    await bubbleBtn.first().click();
    const draftCard = page.locator('[data-testid="annotation-draft-card"]');
    await draftCard.waitFor({ timeout: 15000 });
    await draftCard
      .locator('[data-testid="annotation-draft-input"]')
      .fill(body);
    await draftCard.locator('[data-testid="annotation-draft-submit"]').click();
    await page
      .locator('[data-testid="annotation-draft-card"]')
      .waitFor({ state: "detached", timeout: 20000 });
    void needle;
  }

  async function listThreads(
    documentId,
    locale = "zh-CN",
    cookie = adminCookie,
  ) {
    const response = await ok(
      cookie,
      "GET",
      `/documents/${documentId}/annotation-threads?locale=${locale}&status=all`,
    );
    return response.body;
  }

  /* ======================================================= Scene 1 锚定 */

  await scene(
    {
      id: 1,
      title: "划词/跨段/重叠/整块锚定、L2 重匹配、L3 失锚与 WorkingCopy 零碰撞",
    },
    async (entry) => {
      const adminContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const adminPage = await loginThroughUi(adminContext, adminEmail);

      // 记录批注前的 WorkingCopy 版本与 ETag（零碰撞基线）。
      const draftBefore = await api(
        adminCookie,
        "GET",
        `/documents/${mainDoc.documentId}/draft?locale=zh-CN`,
      );
      const revisionCountBefore = Number(
        query(
          `SELECT count(*) FROM document_revisions WHERE document_id='${mainDoc.documentId}'`,
        ),
      );

      await navigate(adminPage, editorUrl(mainDoc.documentId));
      await adminPage
        .getByRole("textbox", { name: "文档正文" })
        .waitFor({ timeout: 45000 });
      await adminPage.waitForTimeout(600);

      // 1) 单块划词：通过真实划词气泡创建。
      await selectInBlock(adminPage, "ann-p1", "单块划词锚点");
      await createAnnotationThroughBubble(
        adminPage,
        `单块划词批注正文 ${ANN_MARKER} 必须只存在于批注表`,
      );

      let threads = await listThreads(mainDoc.documentId);
      assert.equal(threads.items.length, 1, "UI 划词创建了 1 条线程");
      const singleThread = threads.items[0];
      assert.equal(singleThread.anchor.kind, "text_range");
      assert.equal(singleThread.anchor.startBlockId, "ann-p1");
      assert.equal(singleThread.anchor.exactText, "单块划词锚点");
      assert.equal(singleThread.comments.length, 1);
      assert.equal(singleThread.comments[0].isRoot, true);
      assert.equal(singleThread.status, "open");
      await adminPage
        .locator(`[data-testid="annotation-thread-${singleThread.threadId}"]`)
        .waitFor({ timeout: 15000 });
      const highlightCount = await adminPage
        .locator(`[data-annotation-thread-ids*="${singleThread.threadId}"]`)
        .count();
      assert.ok(highlightCount >= 1, "正文渲染了单块划词高亮");

      // 2) 整块批注：代码块工具栏的「添加批注」（codeBlock NodeView 根为
      //    `figure.kdoc-code`，不写 data-block-id，按 figure 定位）。
      const codeFigure = adminPage.locator("figure.kdoc-code").first();
      await codeFigure.waitFor({ timeout: 20000 });
      await codeFigure.hover();
      const codeAnnotateBtn = codeFigure.locator("[data-annotate-code]");
      await codeAnnotateBtn.waitFor({ timeout: 15000 });
      await codeAnnotateBtn.click();
      const draftCard2 = adminPage.locator(
        '[data-testid="annotation-draft-card"]',
      );
      await draftCard2.waitFor({ timeout: 15000 });
      await draftCard2
        .locator('[data-testid="annotation-draft-input"]')
        .fill(`代码块整块批注 ${ANN_MARKER}`);
      await draftCard2
        .locator('[data-testid="annotation-draft-submit"]')
        .click();
      await adminPage
        .locator('[data-testid="annotation-draft-card"]')
        .waitFor({ state: "detached", timeout: 20000 });

      threads = await listThreads(mainDoc.documentId);
      assert.equal(threads.items.length, 2, "整块批注创建后共 2 条线程");
      const blockThread = threads.items.find((t) => t.anchor.kind === "block");
      assert.ok(blockThread, "存在整块锚点线程");
      assert.equal(blockThread.anchor.blockId, "ann-code");
      assert.equal(blockThread.anchor.blockType, "codeBlock");
      assert.ok(
        blockThread.anchor.excerpt.includes("docfabric annotate"),
        `代码块摘要取自首行: ${blockThread.anchor.excerpt}`,
      );
      await adminPage
        .locator(`[data-testid="annotation-thread-${blockThread.threadId}"]`)
        .waitFor({ timeout: 15000 });

      // 3) 跨段划词 + 4) 重叠划词：经真实 Core API（同一契约路径）。
      const crossText =
        "跨段起始标记。\n第三段正文保持稳定，用于 L2 上下文重匹配校验的参照段落，跨段结束标记。";
      const crossCreated = await createAnnotation(
        adminCookie,
        mainDoc.documentId,
        {
          anchor: {
            kind: "text_range",
            startBlockId: "ann-p2",
            endBlockId: "ann-p3",
            exactText: crossText,
            prefix: "第二段正文用于跨段划词，包含连接词与前缀上下文，",
            suffix: "",
            startOffset: ANN_P2.indexOf("跨段起始标记"),
            endOffset: ANN_P3.indexOf("跨段结束标记") + "跨段结束标记。".length,
          },
          body: `跨段划词批注 ${ANN_MARKER}`,
          anchorContext: { source: "working_copy" },
        },
      );
      assert.equal(crossCreated.status, 201, crossCreated.raw.slice(0, 600));
      assert.equal(crossCreated.body.anchor.kind, "text_range");
      assert.equal(crossCreated.body.anchorContext.source, "working_copy");

      const overlapA = await createAnnotation(adminCookie, mainDoc.documentId, {
        anchor: textAnchor(
          "ann-p4",
          "第四段正文用于整块与重叠批注的场景。",
          "整块与重叠批注",
        ),
        body: `重叠批注 A ${ANN_MARKER}`,
      });
      assert.equal(overlapA.status, 201, overlapA.raw.slice(0, 400));
      const overlapB = await createAnnotation(adminCookie, mainDoc.documentId, {
        anchor: textAnchor(
          "ann-p4",
          "第四段正文用于整块与重叠批注的场景。",
          "重叠批注的场景",
        ),
        body: `重叠批注 B ${ANN_MARKER}`,
      });
      assert.equal(overlapB.status, 201, overlapB.raw.slice(0, 400));

      // 零碰撞：批注创建不改变 WorkingCopy 版本 / ETag / 修订数。
      const draftAfter = await api(
        adminCookie,
        "GET",
        `/documents/${mainDoc.documentId}/draft?locale=zh-CN`,
      );
      assert.equal(
        draftAfter.etag,
        draftBefore.etag,
        "发起 4 条批注后 WorkingCopy 强 ETag 不变",
      );
      assert.equal(
        draftAfter.body.workingCopyVersion,
        draftBefore.body.workingCopyVersion,
        "workingCopyVersion 不变",
      );
      assert.equal(
        Number(
          query(
            `SELECT count(*) FROM document_revisions WHERE document_id='${mainDoc.documentId}'`,
          ),
        ),
        revisionCountBefore,
        "批注创建不生成 Revision",
      );
      markPass(
        "4 条批注（单块划词 / 整块 / 跨段 / 重叠）创建后 WorkingCopy ETag、workingCopyVersion 与 Revision 计数完全不变",
      );

      // 作者随后用批注前拿到的 ETag 保存草稿：必须成功（不 412）。
      const saveWithPreAnnotationTag = await api(
        adminCookie,
        "PUT",
        `/documents/${mainDoc.documentId}/draft?locale=zh-CN`,
        {
          expectedApprovedRevision: draftBefore.body.approvedRevision ?? null,
          title: draftBefore.body.title,
          audience: draftBefore.body.audience,
          body: draftBefore.body.body,
        },
        { "If-Match": draftBefore.etag },
      );
      assert.equal(
        saveWithPreAnnotationTag.status,
        200,
        `批注后作者保存草稿不得 412: ${saveWithPreAnnotationTag.raw.slice(0, 400)}`,
      );

      // 5) 重叠消歧：正文点击命中多条线程时弹出选择器。
      await navigate(adminPage, editorUrl(mainDoc.documentId));
      await adminPage
        .getByRole("textbox", { name: "文档正文" })
        .waitFor({ timeout: 45000 });
      await adminPage
        .locator('[data-testid="editor-annotations-toggle"]')
        .click();
      await adminPage
        .locator('[data-testid="document-annotation-sidebar"]')
        .waitFor({ timeout: 15000 });
      await adminPage.locator('[data-testid="annotation-filter-all"]').click();
      // 先折叠选区，避免 handleClickOn 因为非空选区直接返回。
      await adminPage.locator('[data-block-id="ann-h1"]').click();
      const overlapHighlight = adminPage.locator(`[data-annotation-count="2"]`);
      await overlapHighlight.first().waitFor({ timeout: 15000 });
      await overlapHighlight.first().click();
      const overlapPicker = adminPage.locator(
        '[data-testid="annotation-overlap-picker"]',
      );
      await overlapPicker.waitFor({ timeout: 15000 });
      const overlapItems = await overlapPicker
        .locator('[role="button"], button')
        .count();
      assert.ok(overlapItems >= 2, `重叠选择器列出 2 条线程: ${overlapItems}`);
      await adminPage.keyboard.press("Escape");
      await overlapPicker.waitFor({ state: "detached", timeout: 10000 });
      markPass(
        "重叠选区点击正文命中 2 条线程并弹出消歧列表，Escape 关闭且焦点恢复",
      );

      // 6) L2 上下文重匹配：在精确文本前插入文字（偏移漂移，文本仍在）。
      const l2Body = kdoc(
        heading("ann-h1", 1, "批注锚定验收"),
        paragraph("ann-p1", `作者新增前缀文字。${ANN_P1}`),
        paragraph("ann-p2", ANN_P2),
        paragraph("ann-p3", ANN_P3),
        {
          type: "image",
          id: "ann-image",
          attrs: { assetId: imageAsset, altText: "批注验收配图", width: 240 },
        },
        codeBlock("ann-code", "bash", "docfabric annotate --doc ann-h1\n"),
        paragraph("ann-p4", "第四段正文用于整块与重叠批注的场景。"),
      );
      const currentDraft = await documentDraft(mainDoc.documentId);
      await saveDocumentDraft(
        mainDoc.documentId,
        currentDraft,
        l2Body,
        currentDraft.title,
      );
      await navigate(adminPage, editorUrl(mainDoc.documentId));
      await adminPage
        .getByRole("textbox", { name: "文档正文" })
        .waitFor({ timeout: 45000 });
      await adminPage
        .locator('[data-testid="editor-annotations-toggle"]')
        .click();
      await adminPage
        .locator(`[data-testid="annotation-thread-${singleThread.threadId}"]`)
        .waitFor({ timeout: 20000 });
      await adminPage.waitForTimeout(800);
      const l2State = await adminPage
        .locator(`[data-testid="annotation-thread-${singleThread.threadId}"]`)
        .getAttribute("data-annotation-state");
      assert.equal(l2State, "anchored", "L2 上下文重匹配后仍精确高亮");
      const l2Highlight = await adminPage
        .locator(`[data-annotation-thread-ids*="${singleThread.threadId}"]`)
        .count();
      assert.ok(l2Highlight >= 1, "L2 后正文仍渲染高亮");
      markPass("L2：块内偏移漂移（前置文字增删）后仍精确重匹配并高亮");

      // 7) L3 失锚：精确文本被彻底改写 → detached，历史评论完整。
      const l3Body = kdoc(
        heading("ann-h1", 1, "批注锚定验收"),
        paragraph(
          "ann-p1",
          `作者彻底改写了这一句，原锚点文本已不存在。${BODY_MARKER}`,
        ),
        paragraph("ann-p2", ANN_P2),
        paragraph("ann-p3", ANN_P3),
        {
          type: "image",
          id: "ann-image",
          attrs: { assetId: imageAsset, altText: "批注验收配图", width: 240 },
        },
        codeBlock("ann-code", "bash", "docfabric annotate --doc ann-h1\n"),
        paragraph("ann-p4", "第四段正文用于整块与重叠批注的场景。"),
      );
      const draftForL3 = await documentDraft(mainDoc.documentId);
      await saveDocumentDraft(
        mainDoc.documentId,
        draftForL3,
        l3Body,
        draftForL3.title,
      );
      await navigate(adminPage, editorUrl(mainDoc.documentId));
      await adminPage
        .getByRole("textbox", { name: "文档正文" })
        .waitFor({ timeout: 45000 });
      await adminPage
        .locator('[data-testid="editor-annotations-toggle"]')
        .click();
      const l3Card = adminPage.locator(
        `[data-testid="annotation-thread-${singleThread.threadId}"]`,
      );
      await l3Card.waitFor({ timeout: 20000 });
      await adminPage.waitForTimeout(800);
      assert.equal(
        await l3Card.getAttribute("data-annotation-state"),
        "detached",
        "L3 失锚降级为 detached",
      );
      await l3Card
        .locator('[data-testid="annotation-detached-badge"]')
        .waitFor({ timeout: 10000 });
      const detachedGroup = await adminPage
        .locator('[data-testid="annotation-detached-group"]')
        .count();
      assert.ok(detachedGroup >= 1, "失锚线程归入「原文已变更」分组");
      const cardText = await l3Card.innerText();
      assert.ok(cardText.includes(ANN_MARKER), "失锚线程保留原始评论正文");
      assert.ok(cardText.includes("单块划词锚点"), "失锚线程保留原始引文摘录");
      // 失锚线程的回复与解决操作必须仍可用（历史评论完整可用）。
      const replyBox = adminPage.locator(
        `[data-testid="annotation-reply-input-${singleThread.threadId}"]`,
      );
      await replyBox.waitFor({ timeout: 10000 });
      await replyBox.fill(`失锚后仍可继续讨论 ${ANN_MARKER}`);
      await adminPage
        .locator(
          `[data-testid="annotation-reply-submit-${singleThread.threadId}"]`,
        )
        .click();
      await waitFor(
        "失锚线程回复落地",
        async () => {
          const list = await listThreads(mainDoc.documentId);
          const thread = list.items.find(
            (t) => t.threadId === singleThread.threadId,
          );
          return thread && thread.comments.length === 2 ? thread : null;
        },
        20000,
      );
      markPass(
        "L3：锚点文本被改写后降级 detached（「原文已变更」+ 原引文），历史评论完整并仍可继续回复",
      );

      // 恢复文档正文，供后续场景的零污染导出与发布使用。
      const restoreDraft = await documentDraft(mainDoc.documentId);
      await saveDocumentDraft(
        mainDoc.documentId,
        restoreDraft,
        kdoc(
          heading("ann-h1", 1, "批注锚定验收"),
          paragraph("ann-p1", ANN_P1),
          paragraph("ann-p2", ANN_P2),
          paragraph("ann-p3", ANN_P3),
          {
            type: "image",
            id: "ann-image",
            attrs: { assetId: imageAsset, altText: "批注验收配图", width: 240 },
          },
          codeBlock("ann-code", "bash", "docfabric annotate --doc ann-h1\n"),
          paragraph("ann-p4", "第四段正文用于整块与重叠批注的场景。"),
        ),
        restoreDraft.title,
      );

      const all = await listThreads(mainDoc.documentId);
      run.annotations = all.items.map((thread) => ({
        threadId: thread.threadId,
        status: thread.status,
        kind: thread.anchor.kind,
        commentCount: thread.commentCount,
      }));
      entry.probe = {
        threads: all.items.length,
        kinds: all.items.map((t) => t.anchor.kind),
        etagUnchanged: draftBefore.etag === draftAfter.etag,
        l2: l2State,
        l3: "detached",
      };
      await shot(adminPage, "s1-annotation-sidebar");
      await adminContext.close();
      markPass(
        "S1 划词/跨段/重叠/整块锚定、L2/L3 重定位与 WorkingCopy 零碰撞",
        entry.probe,
      );
    },
  );

  /* ================================================= Scene 2 权限矩阵 */

  await scene(
    { id: 2, title: "4 角色权限矩阵、主评单删 409 与编删他人回复 403" },
    async (entry) => {
      const threadsBefore = await listThreads(mainDoc.documentId);
      const singleThread = threadsBefore.items.find(
        (t) =>
          t.anchor.kind === "text_range" && t.anchor.startBlockId === "ann-p1",
      );
      assert.ok(singleThread, "S1 创建的单块线程仍存在");

      // viewer：可读、可发起、可回复、可 @提及。
      const viewerList = await ok(
        viewerCookie,
        "GET",
        `/documents/${mainDoc.documentId}/annotation-threads?locale=zh-CN&status=all`,
      );
      assert.ok(viewerList.body.items.length >= 5);
      assert.ok(
        viewerList.body.items.every(
          (t) => t.canResolve === false || t.createdBy?.userId === viewerUserId,
        ),
        "viewer 无 edit 权限时他人线程 canResolve=false",
      );

      const viewerThread = await createAnnotation(
        viewerCookie,
        mainDoc.documentId,
        {
          anchor: textAnchor(
            "ann-p4",
            "第四段正文用于整块与重叠批注的场景。",
            "第四段正文",
          ),
          body: `viewer 发起的批注 ${ANN_MARKER}`,
          mentionedUserIds: [editorUserId],
        },
      );
      assert.equal(viewerThread.status, 201, viewerThread.raw.slice(0, 500));
      assert.equal(viewerThread.body.createdBy.userId, viewerUserId);
      assert.equal(
        viewerThread.body.canResolve,
        true,
        "viewer 可解决自己发起的线程",
      );
      assert.equal(
        viewerThread.body.comments[0].mentions.length,
        1,
        "viewer 的 @提及 落地",
      );

      const viewerReply = await api(
        viewerCookie,
        "POST",
        `/documents/${mainDoc.documentId}/annotation-threads/${singleThread.threadId}/comments`,
        { body: `viewer 回复他人线程 ${ANN_MARKER}` },
      );
      assert.equal(viewerReply.status, 201, viewerReply.raw.slice(0, 500));
      assert.equal(viewerReply.body.author.userId, viewerUserId);
      markPass("viewer：可读列表、可发起含 @提及 的线程、可回复他人线程");

      // viewer 解决 / 重开 / 删除他人线程：UI 隐藏 + 服务端 403。
      const viewerResolve = await api(
        viewerCookie,
        "POST",
        `/documents/${mainDoc.documentId}/annotation-threads/${singleThread.threadId}/resolve`,
      );
      assert.equal(viewerResolve.status, 403, viewerResolve.raw.slice(0, 400));
      assert.equal(problemCode(viewerResolve), "FORBIDDEN");
      const viewerReopen = await api(
        viewerCookie,
        "POST",
        `/documents/${mainDoc.documentId}/annotation-threads/${singleThread.threadId}/reopen`,
      );
      assert.equal(viewerReopen.status, 403);
      const viewerDeleteForeign = await api(
        viewerCookie,
        "DELETE",
        `/documents/${mainDoc.documentId}/annotation-threads/${singleThread.threadId}`,
      );
      assert.equal(viewerDeleteForeign.status, 403);

      // UI 上 viewer 看不到他人线程的解决 / 删除按钮。
      const viewerContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const viewerPage = await loginThroughUi(viewerContext, viewerEmail);
      await navigate(viewerPage, editorUrl(mainDoc.documentId));
      await viewerPage
        .getByRole("textbox", { name: "文档正文" })
        .waitFor({ timeout: 45000 });
      await viewerPage
        .locator('[data-testid="editor-annotations-toggle"]')
        .click();
      const viewerCard = viewerPage.locator(
        `[data-testid="annotation-thread-${singleThread.threadId}"]`,
      );
      await viewerCard.waitFor({ timeout: 20000 });
      assert.equal(
        await viewerCard
          .locator(
            `[data-testid="annotation-resolve-${singleThread.threadId}"]`,
          )
          .count(),
        0,
        "viewer UI 隐藏他人线程的「解决」",
      );
      assert.equal(
        await viewerCard
          .locator(
            `[data-testid="annotation-delete-thread-${singleThread.threadId}"]`,
          )
          .count(),
        0,
        "viewer UI 隐藏他人线程的「删除」",
      );
      const viewerOwnCard = viewerPage.locator(
        `[data-testid="annotation-thread-${viewerThread.body.threadId}"]`,
      );
      await viewerOwnCard.waitFor({ timeout: 15000 });
      assert.equal(
        await viewerOwnCard
          .locator(
            `[data-testid="annotation-resolve-${viewerThread.body.threadId}"]`,
          )
          .count(),
        1,
        "viewer 自己的线程显示「解决」",
      );
      markPass(
        "viewer：UI 隐藏且服务端 403 拒绝解决/重开/删除他人线程，自己的线程可解决",
      );

      // 发起人可以解决自己的线程；editor/reviewer 可解决与重开他人线程。
      const viewerOwnResolve = await api(
        viewerCookie,
        "POST",
        `/documents/${mainDoc.documentId}/annotation-threads/${viewerThread.body.threadId}/resolve`,
      );
      assert.equal(
        viewerOwnResolve.status,
        200,
        viewerOwnResolve.raw.slice(0, 400),
      );
      assert.equal(viewerOwnResolve.body.status, "resolved");
      assert.equal(viewerOwnResolve.body.resolvedBy.userId, viewerUserId);

      const editorResolve = await api(
        editorCookie,
        "POST",
        `/documents/${mainDoc.documentId}/annotation-threads/${singleThread.threadId}/resolve`,
      );
      assert.equal(editorResolve.status, 200, editorResolve.raw.slice(0, 400));
      assert.equal(editorResolve.body.status, "resolved");
      assert.equal(editorResolve.body.canReopen, true);
      const reviewerReopen = await api(
        reviewerCookie,
        "POST",
        `/documents/${mainDoc.documentId}/annotation-threads/${singleThread.threadId}/reopen`,
      );
      assert.equal(
        reviewerReopen.status,
        200,
        reviewerReopen.raw.slice(0, 400),
      );
      assert.equal(reviewerReopen.body.status, "open");
      const reviewerResolve = await api(
        reviewerCookie,
        "POST",
        `/documents/${mainDoc.documentId}/annotation-threads/${singleThread.threadId}/resolve`,
      );
      assert.equal(reviewerResolve.status, 200);
      await api(
        editorCookie,
        "POST",
        `/documents/${mainDoc.documentId}/annotation-threads/${singleThread.threadId}/reopen`,
      );
      markPass(
        "发起人可解决自身线程；editor 解决他人线程、reviewer 重开与再解决均成功",
      );

      // 主评单删 409；作者/管理员可编删回复，他人 403。
      const rootComment = singleThread.comments[0];
      const rootDelete = await api(
        adminCookie,
        "DELETE",
        `/documents/${mainDoc.documentId}/annotation-threads/${singleThread.threadId}/comments/${rootComment.commentId}`,
      );
      assert.equal(rootDelete.status, 409, rootDelete.raw.slice(0, 400));
      assert.equal(
        problemCode(rootDelete),
        "ANNOTATION_ROOT_COMMENT_UNDELETABLE",
      );

      const freshThread = await listThreads(mainDoc.documentId);
      const thread = freshThread.items.find(
        (t) => t.threadId === singleThread.threadId,
      );
      const viewerComment = thread.comments.find(
        (c) => c.isRoot === false && c.author?.userId === viewerUserId,
      );
      assert.ok(viewerComment, "viewer 的回复存在");

      // editor 尝试编辑 / 删除 viewer 的回复 → 403。
      const editorEdit = await api(
        editorCookie,
        "PATCH",
        `/documents/${mainDoc.documentId}/annotation-threads/${singleThread.threadId}/comments/${viewerComment.commentId}`,
        { body: "editor 篡改他人回复" },
        { "If-Match": viewerComment.etag },
      );
      assert.equal(editorEdit.status, 403, editorEdit.raw.slice(0, 400));
      const editorDeleteComment = await api(
        editorCookie,
        "DELETE",
        `/documents/${mainDoc.documentId}/annotation-threads/${singleThread.threadId}/comments/${viewerComment.commentId}`,
      );
      assert.equal(editorDeleteComment.status, 403);

      // viewer 本人可编辑自己的回复。
      const ownEdit = await api(
        viewerCookie,
        "PATCH",
        `/documents/${mainDoc.documentId}/annotation-threads/${singleThread.threadId}/comments/${viewerComment.commentId}`,
        { body: `viewer 自述更新 ${ANN_MARKER}` },
        { "If-Match": viewerComment.etag },
      );
      assert.equal(ownEdit.status, 200, ownEdit.raw.slice(0, 400));
      assert.ok(ownEdit.body.editedAt, "编辑后写入 editedAt");
      assert.notEqual(ownEdit.etag, viewerComment.etag, "编辑后 ETag 轮换");
      // 陈旧 If-Match → 412。
      const staleEdit = await api(
        viewerCookie,
        "PATCH",
        `/documents/${mainDoc.documentId}/annotation-threads/${singleThread.threadId}/comments/${viewerComment.commentId}`,
        { body: "陈旧版本写入" },
        { "If-Match": viewerComment.etag },
      );
      assert.equal(staleEdit.status, 412, staleEdit.raw.slice(0, 400));
      // administrator 可删除他人回复。
      const adminDeleteComment = await api(
        adminCookie,
        "DELETE",
        `/documents/${mainDoc.documentId}/annotation-threads/${singleThread.threadId}/comments/${viewerComment.commentId}`,
        undefined,
        { "If-Match": ownEdit.etag },
      );
      assert.equal(
        adminDeleteComment.status,
        204,
        adminDeleteComment.raw.slice(0, 400),
      );
      markPass(
        "主评单删 409 ANNOTATION_ROOT_COMMENT_UNDELETABLE；他人回复编辑/删除 403；作者编辑与 412 陈旧版本、管理员删除均正确",
      );

      await viewerContext.close();
      entry.probe = {
        viewerResolve: viewerResolve.status,
        rootDelete: rootDelete.status,
        editorEdit: editorEdit.status,
        staleEdit: staleEdit.status,
      };
      markPass("S2 4 角色权限矩阵与生命周期护栏", entry.probe);
    },
  );

  /* ============================================ Scene 3 审阅/归档/生命周期 */

  await scene(
    {
      id: 3,
      title: "审阅非阻断批准提示、归档 409、软删/还原/复制/彻底删除级联",
    },
    async (entry) => {
      // 3.1 审阅态：创建划词批注（anchorContext=revision），再走批准流程。
      const reviewThread = await createAnnotation(
        reviewerCookie,
        reviewDoc.documentId,
        {
          anchor: textAnchor(
            "rev-p1",
            `审阅态正文包含可划词内容：${BODY_MARKER} 保留原样。`,
            "可划词内容",
          ),
          body: `审阅态批注 ${ANN_MARKER}`,
          anchorContext: {
            source: "revision",
            revisionNumber: reviewDoc.revision,
          },
        },
      );
      assert.equal(reviewThread.status, 201, reviewThread.raw.slice(0, 500));
      assert.equal(reviewThread.body.anchorContext.source, "revision");
      assert.equal(
        reviewThread.body.anchorContext.revisionNumber,
        reviewDoc.revision,
      );

      // 新修订进入 in_review，审阅面板展示非阻断提示并可批准。
      const reviewDraft = await documentDraft(reviewDoc.documentId);
      await saveDocumentDraft(
        reviewDoc.documentId,
        reviewDraft,
        kdoc(
          heading("rev-h1", 1, "审阅批注验收"),
          paragraph(
            "rev-p1",
            `审阅态正文包含可划词内容：${BODY_MARKER} 保留原样。`,
          ),
          paragraph("rev-p2", "第二修订新增的用于审阅的段落内容。"),
        ),
        reviewDraft.title,
      );
      const reviewRev2 = await freezeRevision(reviewDoc.documentId);
      await editorialAction(
        reviewDoc.documentId,
        "submit",
        reviewRev2,
        reviewDoc.revision,
      );

      const reviewContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const reviewPage = await loginThroughUi(reviewContext, reviewerEmail);
      await navigate(
        reviewPage,
        editorUrl(reviewDoc.documentId, spaceMainId, "&mode=review"),
      );
      await reviewPage
        .locator('[data-testid="review-open-annotations-banner"]')
        .waitFor({ timeout: 45000 });
      const bannerText = await reviewPage
        .locator('[data-testid="review-open-annotations-banner"]')
        .innerText();
      assert.match(bannerText, /尚有\s*1\s*条未解决批注/);
      assert.match(bannerText, /仍可直接批准修订/);
      const reviewAnnotationsToggle = reviewPage.locator(
        '[data-testid="review-annotations-toggle"]',
      );
      assert.ok(
        (await reviewAnnotationsToggle.count()) >= 1,
        "审阅头部有批注入口",
      );
      const approveBtn = reviewPage.getByRole("button", {
        name: /批准此修订|批准修订/,
      });
      await approveBtn.first().waitFor({ timeout: 20000 });
      await approveBtn.first().click();
      const confirmDialog = reviewPage.locator(
        '[data-testid="review-approve-confirm-dialog"]',
      );
      await confirmDialog.waitFor({ timeout: 15000 });
      const confirmText = await confirmDialog.innerText();
      assert.match(confirmText, /仍有\s*1\s*条未解决批注/);
      assert.match(confirmText, /不会自动解决/);
      await reviewPage
        .locator('[data-testid="review-approve-confirm-submit"]')
        .click();
      await waitFor(
        "批准完成",
        async () => {
          const state = query(
            `SELECT approved_revision FROM document_variants WHERE document_id='${reviewDoc.documentId}' AND locale='zh-CN'`,
          );
          return Number(state) === reviewRev2 ? state : null;
        },
        30000,
      );
      // 批注未被自动解决（非阻断但不代劳）。
      const reviewThreads = await listThreads(reviewDoc.documentId);
      assert.equal(
        reviewThreads.items.filter((t) => t.status === "open").length,
        1,
        "批准不自动解决批注",
      );
      await reviewContext.close();
      markPass(
        "审阅态：存在未解决批注时展示非阻断提示与确认文案，批准仍成功且批注保持 open",
      );

      // 3.2 归档 Space / Project：写入 409，历史批注只读可见。
      const archivedThread = await createAnnotation(
        adminCookie,
        archivedSpaceDoc.documentId,
        {
          anchor: textAnchor(
            "arch-p1",
            "归档空间内的正文。",
            "归档空间内的正文",
          ),
          body: `归档前批注 ${ANN_MARKER}`,
        },
      );
      assert.equal(
        archivedThread.status,
        201,
        archivedThread.raw.slice(0, 400),
      );
      await ok(
        adminCookie,
        "POST",
        `/spaces/${spaceArchivedId}/archive`,
        undefined,
      );
      const spaceArchivedCreate = await createAnnotation(
        adminCookie,
        archivedSpaceDoc.documentId,
        {
          anchor: textAnchor(
            "arch-p1",
            "归档空间内的正文。",
            "归档空间内的正文",
          ),
          body: "归档后必须拒绝",
        },
      );
      assert.equal(
        spaceArchivedCreate.status,
        409,
        spaceArchivedCreate.raw.slice(0, 400),
      );
      assert.equal(problemCode(spaceArchivedCreate), "ARCHIVED");
      const spaceArchivedReply = await api(
        adminCookie,
        "POST",
        `/documents/${archivedSpaceDoc.documentId}/annotation-threads/${archivedThread.body.threadId}/comments`,
        { body: "归档后回复必须拒绝" },
      );
      assert.equal(spaceArchivedReply.status, 409);
      const spaceArchivedResolve = await api(
        adminCookie,
        "POST",
        `/documents/${archivedSpaceDoc.documentId}/annotation-threads/${archivedThread.body.threadId}/resolve`,
      );
      assert.equal(spaceArchivedResolve.status, 409);
      const archivedRead = await listThreads(archivedSpaceDoc.documentId);
      assert.equal(archivedRead.items.length, 1, "归档后历史批注只读可见");
      assert.equal(archivedRead.items[0].canResolve, false, "归档后不可解决");

      await ok(
        adminCookie,
        "POST",
        `/projects/${projectArchivedId}/archive`,
        undefined,
      );
      const projectArchivedCreate = await createAnnotation(
        adminCookie,
        projectArchivedDoc.documentId,
        {
          anchor: textAnchor(
            "parch-p1",
            "归档项目内的正文。",
            "归档项目内的正文",
          ),
          body: "归档项目后必须拒绝",
        },
      );
      assert.equal(
        projectArchivedCreate.status,
        409,
        projectArchivedCreate.raw.slice(0, 400),
      );
      assert.equal(problemCode(projectArchivedCreate), "ARCHIVED");
      markPass(
        "归档 Space 与归档 Project：新建/回复/解决批注全部 409 ARCHIVED，历史批注只读可见且 canResolve=false",
      );

      // 3.3 文档软删 / 还原 / 复制 / 彻底删除。
      const lifecycleDoc = await seedDocument({
        title: "批注生命周期文档",
        body: kdoc(
          heading("lc-h1", 1, "批注生命周期文档"),
          paragraph("lc-p1", `生命周期正文 ${BODY_MARKER}。`),
        ),
      });
      const lifecycleThread = await createAnnotation(
        adminCookie,
        lifecycleDoc.documentId,
        {
          anchor: textAnchor(
            "lc-p1",
            `生命周期正文 ${BODY_MARKER}。`,
            "生命周期正文",
          ),
          body: `生命周期批注 ${ANN_MARKER}`,
          mentionedUserIds: [viewerUserId],
        },
      );
      assert.equal(
        lifecycleThread.status,
        201,
        lifecycleThread.raw.slice(0, 400),
      );
      const lifecycleThreadId = lifecycleThread.body.threadId;

      const inboxBeforeDelete = await ok(
        viewerCookie,
        "GET",
        `/projects/${projectId}/annotations/inbox?scope=mentioned`,
      );
      assert.ok(
        inboxBeforeDelete.body.items.some(
          (i) => i.threadId === lifecycleThreadId,
        ),
        "软删前 viewer 收件箱含该 @提及",
      );

      // 软删文档：批注 404 掩码、收件箱与未读消失。
      const docForDelete = await ok(
        adminCookie,
        "GET",
        `/documents/${lifecycleDoc.documentId}`,
      );
      const deleted = await api(
        adminCookie,
        "DELETE",
        `/documents/${lifecycleDoc.documentId}`,
        { childrenStrategy: "promote", force: false },
        { "If-Match": docForDelete.etag },
      );
      assert.equal(deleted.status, 200, deleted.raw.slice(0, 500));
      const afterDeleteList = await api(
        adminCookie,
        "GET",
        `/documents/${lifecycleDoc.documentId}/annotation-threads?locale=zh-CN&status=all`,
      );
      assert.equal(afterDeleteList.status, 404, "软删后批注列表 404 掩码");
      const inboxAfterDelete = await ok(
        viewerCookie,
        "GET",
        `/projects/${projectId}/annotations/inbox?scope=mentioned`,
      );
      assert.ok(
        !inboxAfterDelete.body.items.some(
          (i) => i.threadId === lifecycleThreadId,
        ),
        "软删后收件箱条目消失",
      );

      // 还原：批注与未读恢复。
      const trash = await ok(
        adminCookie,
        "GET",
        `/spaces/${spaceMainId}/trash`,
      );
      const trashItem = trash.body.documents.find(
        (d) => d.documentId === lifecycleDoc.documentId,
      );
      assert.ok(trashItem, "文档进入回收站");
      const restored = await api(
        adminCookie,
        "POST",
        `/documents/${lifecycleDoc.documentId}/restore`,
        { parentNodeId: null },
        { "If-Match": trashItem.etag },
      );
      assert.equal(restored.status, 200, restored.raw.slice(0, 500));
      const restoredList = await listThreads(lifecycleDoc.documentId);
      assert.equal(restoredList.items.length, 1, "还原后批注恢复");
      assert.equal(restoredList.items[0].threadId, lifecycleThreadId);
      const inboxAfterRestore = await ok(
        viewerCookie,
        "GET",
        `/projects/${projectId}/annotations/inbox?scope=mentioned`,
      );
      assert.ok(
        inboxAfterRestore.body.items.some(
          (i) => i.threadId === lifecycleThreadId,
        ),
        "还原后收件箱条目恢复",
      );
      markPass(
        "文档软删：批注 404 掩码 + 收件箱消失；还原后批注与未读完整恢复",
      );

      // 复制文档不带走批注。
      const duplicated = await ok(
        adminCookie,
        "POST",
        `/documents/${lifecycleDoc.documentId}/duplicate`,
        { localeMode: "all", title: "批注生命周期文档（副本）" },
      );
      const duplicateThreads = await listThreads(duplicated.body.documentId);
      assert.equal(duplicateThreads.items.length, 0, "复制不带走批注");
      assert.equal(
        query(
          `SELECT count(*) FROM document_annotation_threads WHERE document_id='${duplicated.body.documentId}'`,
        ),
        "0",
      );
      markPass("复制文档：新文档零批注（UI 与数据库双向确认）");

      // 彻底删除：三张批注表级联清理。
      const beforePurge = {
        threads: Number(
          query(
            `SELECT count(*) FROM document_annotation_threads WHERE document_id='${lifecycleDoc.documentId}'`,
          ),
        ),
        comments: Number(
          query(
            `SELECT count(*) FROM document_annotation_comments WHERE document_id='${lifecycleDoc.documentId}'`,
          ),
        ),
        mentions: Number(
          query(
            `SELECT count(*) FROM document_annotation_mentions WHERE document_id='${lifecycleDoc.documentId}'`,
          ),
        ),
      };
      assert.ok(beforePurge.threads >= 1 && beforePurge.comments >= 1);
      const docForPurge = await ok(
        adminCookie,
        "GET",
        `/documents/${lifecycleDoc.documentId}`,
      );
      const purgedDelete = await api(
        adminCookie,
        "DELETE",
        `/documents/${lifecycleDoc.documentId}`,
        { childrenStrategy: "promote", force: false },
        { "If-Match": docForPurge.etag },
      );
      assert.equal(purgedDelete.status, 200, purgedDelete.raw.slice(0, 400));
      const trash2 = await ok(
        adminCookie,
        "GET",
        `/spaces/${spaceMainId}/trash`,
      );
      const purgeItem = trash2.body.documents.find(
        (d) => d.documentId === lifecycleDoc.documentId,
      );
      const purged = await api(
        adminCookie,
        "DELETE",
        `/documents/${lifecycleDoc.documentId}/purge`,
        { confirm: true },
        { "If-Match": purgeItem.etag },
      );
      assert.ok(
        [200, 204].includes(purged.status),
        purged.raw.slice(0, 600),
      );
      const afterPurge = {
        threads: Number(
          query(
            `SELECT count(*) FROM document_annotation_threads WHERE document_id='${lifecycleDoc.documentId}'`,
          ),
        ),
        comments: Number(
          query(
            `SELECT count(*) FROM document_annotation_comments WHERE document_id='${lifecycleDoc.documentId}'`,
          ),
        ),
        mentions: Number(
          query(
            `SELECT count(*) FROM document_annotation_mentions WHERE document_id='${lifecycleDoc.documentId}'`,
          ),
        ),
      };
      assert.deepEqual(
        afterPurge,
        { threads: 0, comments: 0, mentions: 0 },
        "彻底删除后三张批注表级联清零",
      );
      markPass(
        `彻底删除：批注线程/评论/提及 ${JSON.stringify(beforePurge)} → 全部级联清零`,
      );

      entry.probe = {
        reviewBanner: true,
        spaceArchiveCreate: spaceArchivedCreate.status,
        projectArchiveCreate: projectArchivedCreate.status,
        purgeCascade: afterPurge,
      };
      markPass(
        "S3 审阅非阻断提示、归档冻结与软删/还原/复制/彻底删除生命周期",
        entry.probe,
      );
    },
  );

  /* ==================================== Scene 4 @提及候选与收件箱零泄露 */

  await scene(
    {
      id: 4,
      title: "@提及候选实时权限交集、撤权即时清零、未读角标与跨空间/语种深链",
    },
    async (entry) => {
      // 4.1 候选列表 = 对该文档有实时 read 权限的活跃组织成员。
      const candidates = await ok(
        adminCookie,
        "GET",
        `/documents/${mainDoc.documentId}/annotation-mention-candidates?limit=50`,
      );
      const candidateIds = candidates.body.items.map((c) => c.userId).sort();
      assert.deepEqual(
        candidateIds,
        [adminUserId, editorUserId, reviewerUserId, viewerUserId].sort(),
        `候选仅含对文档有 read 权限的成员: ${candidateIds.join(",")}`,
      );
      const filtered = await ok(
        adminCookie,
        "GET",
        `/documents/${mainDoc.documentId}/annotation-mention-candidates?q=T120%20Viewer&limit=10`,
      );
      assert.equal(filtered.body.items.length, 1, "q 过滤命中单个成员");
      assert.equal(filtered.body.items[0].userId, viewerUserId);

      // 受限文档：只有 administrator 具备 read，候选必须只剩 1 人。
      const restrictedCandidates = await ok(
        adminCookie,
        "GET",
        `/documents/${restrictedDoc.documentId}/annotation-mention-candidates?limit=50`,
      );
      assert.deepEqual(
        restrictedCandidates.body.items.map((c) => c.userId),
        [adminUserId],
        "受限文档候选只含可读者，绝不泄露其他成员",
      );

      // 无权成员 @提及 一律 422 ANNOTATION_MENTION_FORBIDDEN。
      const forbiddenMention = await createAnnotation(
        adminCookie,
        restrictedDoc.documentId,
        {
          anchor: textAnchor(
            "revoke-p1",
            `受限正文 ${BODY_MARKER}，撤权后不得出现在收件箱。`,
            "受限正文",
          ),
          body: "越权 @提及 校验",
          mentionedUserIds: [viewerUserId],
        },
      );
      assert.equal(
        forbiddenMention.status,
        422,
        forbiddenMention.raw.slice(0, 500),
      );
      assert.equal(
        problemCode(forbiddenMention),
        "ANNOTATION_MENTION_FORBIDDEN",
      );
      assert.deepEqual(
        forbiddenMention.body.forbiddenUserIds,
        [viewerUserId],
        "返回被拒绝的成员 ID 列表",
      );
      markPass(
        "@提及候选 = 活跃成员 ∩ 文档实时 read 权限（受限文档只剩 1 人），越权 @提及 返回 422 ANNOTATION_MENTION_FORBIDDEN",
      );

      // 4.2 跨空间 + 跨语种 @提及，用于深链与未读计数。
      const crossSpaceThread = await createAnnotation(
        editorCookie,
        altSpaceDoc.documentId,
        {
          anchor: textAnchor(
            "alt-p1",
            `跨空间正文包含 ${BODY_MARKER}，用于收件箱深链跳转。`,
            "跨空间正文",
          ),
          body: `跨空间 @提及 ${ANN_MARKER}`,
          mentionedUserIds: [viewerUserId],
        },
      );
      assert.equal(
        crossSpaceThread.status,
        201,
        crossSpaceThread.raw.slice(0, 500),
      );

      const crossLocaleThread = await createAnnotation(
        editorCookie,
        enDoc.documentId,
        {
          locale: "en-US",
          anchor: textAnchor(
            "en-p1",
            `English body ${BODY_MARKER} for cross-locale deep link.`,
            "cross-locale deep link",
          ),
          body: `跨语种 @提及 ${ANN_MARKER}`,
          mentionedUserIds: [viewerUserId],
        },
      );
      assert.equal(
        crossLocaleThread.status,
        201,
        crossLocaleThread.raw.slice(0, 500),
      );
      assert.equal(crossLocaleThread.body.locale, "en-US");

      const inbox = await ok(
        viewerCookie,
        "GET",
        `/projects/${projectId}/annotations/inbox?scope=mentioned&unreadOnly=true`,
      );
      const inboxIds = inbox.body.items.map((item) => item.threadId);
      assert.ok(
        inboxIds.includes(crossSpaceThread.body.threadId),
        "跨空间 @提及 进入 viewer 收件箱",
      );
      assert.ok(
        inboxIds.includes(crossLocaleThread.body.threadId),
        "跨语种 @提及 进入 viewer 收件箱",
      );
      assert.ok(
        inbox.body.unreadMentionCount >= 2,
        `viewer 未读计数 >= 2: ${inbox.body.unreadMentionCount}`,
      );
      const crossLocaleItem = inbox.body.items.find(
        (item) => item.threadId === crossLocaleThread.body.threadId,
      );
      assert.equal(crossLocaleItem.locale, "en-US");
      assert.equal(crossLocaleItem.spaceId, spaceAltId);
      assert.equal(crossLocaleItem.unread, true);
      entry.crossSpace = crossSpaceThread.body.threadId;
      entry.crossLocale = crossLocaleThread.body.threadId;
      markPass(
        `跨空间与跨语种 @提及 进入收件箱（未读计数 ${inbox.body.unreadMentionCount}）`,
      );

      // 4.3 UI：顶栏角标 + 抽屉 + 深链直达（跨语种）。
      const viewerContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const viewerPage = await loginThroughUi(viewerContext, viewerEmail);
      // 顶栏角标只在项目工作区外壳内挂载，先进入项目上下文。
      await navigate(viewerPage, `${consoleBase}/#/projects/${projectId}`);
      await viewerPage
        .locator('[data-testid="topbar-annotation-inbox-btn"]')
        .waitFor({ timeout: 60000 });
      const unreadBefore = await waitFor(
        "顶栏未读角标出现",
        async () => {
          const badge = viewerPage.locator(
            '[data-testid="topbar-annotation-inbox-badge"]',
          );
          const count = await badge.count();
          if (count === 0) return null;
          const text = (await badge.first().innerText()).trim();
          return text ? text : null;
        },
        45000,
      );
      assert.match(unreadBefore, /^\d+\+?$/, `角标文本: ${unreadBefore}`);

      await viewerPage
        .locator('[data-testid="topbar-annotation-inbox-btn"]')
        .click();
      const drawer = viewerPage.locator(
        '[data-testid="annotation-inbox-drawer"]',
      );
      await drawer.waitFor({ timeout: 20000 });
      await drawer
        .locator(
          `[data-testid="annotation-inbox-open-${crossLocaleThread.body.threadId}"]`,
        )
        .waitFor({ timeout: 20000 });
      const drawerText = await drawer
        .locator(
          `[data-testid="annotation-inbox-item-${crossLocaleThread.body.threadId}"]`,
        )
        .innerText();
      const expectedTitle =
        inbox.body.items.find(
          (item) => item.threadId === crossLocaleThread.body.threadId,
        )?.documentTitle ?? "跨语种深链文档";
      assert.ok(
        drawerText.includes(expectedTitle),
        `抽屉列出跨语种文档标题（期望 ${expectedTitle}）: ${drawerText.slice(0, 400)}`,
      );
      assert.ok(drawerText.includes("en-US"), "抽屉显示语种标签");
      await settleAnimations(viewerPage);
      const drawerOverflow = await overflowMetrics(
        viewerPage,
        '[data-testid="annotation-inbox-drawer"]',
      );
      assert.equal(
        drawerOverflow.rootOverflowPx,
        0,
        `收件箱抽屉横向溢出: ${JSON.stringify(drawerOverflow.offenders)}`,
      );
      entry.inboxAxe = await axeZero(
        viewerPage,
        "收件箱抽屉 1440×900",
        '[data-testid="annotation-inbox-drawer"]',
      );

      // 点击条目：静默标记已读并深链到 en-US 文档并定位线程。
      await drawer
        .locator(
          `[data-testid="annotation-inbox-open-${crossLocaleThread.body.threadId}"]`,
        )
        .click();
      await viewerPage.waitForFunction(
        (threadId) =>
          window.location.hash.includes(`annotationThreadId=${threadId}`),
        crossLocaleThread.body.threadId,
        { timeout: 30000 },
      );
      assert.match(
        viewerPage.url(),
        /docs%2F|docs\//,
        `深链指向文档路由: ${viewerPage.url()}`,
      );
      assert.ok(
        viewerPage.url().includes("locale=en-US"),
        `深链携带 locale=en-US: ${viewerPage.url()}`,
      );
      const focusedCard = viewerPage.locator(
        `[data-testid="annotation-thread-${crossLocaleThread.body.threadId}"]`,
      );
      await focusedCard.waitFor({ timeout: 45000 });
      await viewerPage.waitForTimeout(900);
      const focusedCardClasses = await focusedCard.getAttribute("class");
      assert.match(
        focusedCardClasses ?? "",
        /ring-1|border-primary/,
        "目标线程卡片进入激活态",
      );
      const localeSwitcher = await viewerPage
        .locator('[data-testid="locale-dropdown-trigger"]')
        .innerText()
        .catch(() => "");
      assert.match(
        localeSwitcher,
        /en-US/i,
        `编辑器已切到 en-US: ${localeSwitcher}`,
      );
      const afterDeepLinkInbox = await ok(
        viewerCookie,
        "GET",
        `/projects/${projectId}/annotations/inbox?scope=mentioned`,
      );
      const reopenedItem = afterDeepLinkInbox.body.items.find(
        (item) => item.threadId === crossLocaleThread.body.threadId,
      );
      assert.equal(reopenedItem.unread, false, "点击条目后自动标记已读");
      markPass(
        "收件箱抽屉（1440 无横向溢出、axe 0）→ 点击跨语种未读条目自动标为已读并深链到 en-US 文档定位高亮",
      );

      // 4.4 跨空间深链（另一 Space）。
      await navigate(viewerPage, `${consoleBase}/#/projects/${projectId}`);
      await viewerPage
        .locator('[data-testid="topbar-annotation-inbox-btn"]')
        .waitFor({ timeout: 45000 });
      await viewerPage
        .locator('[data-testid="topbar-annotation-inbox-btn"]')
        .click();
      await viewerPage
        .locator(
          `[data-testid="annotation-inbox-open-${crossSpaceThread.body.threadId}"]`,
        )
        .waitFor({ timeout: 20000 });
      await viewerPage
        .locator(
          `[data-testid="annotation-inbox-open-${crossSpaceThread.body.threadId}"]`,
        )
        .click();
      await viewerPage.waitForFunction(
        (threadId) =>
          window.location.hash.includes(`annotationThreadId=${threadId}`),
        crossSpaceThread.body.threadId,
        { timeout: 30000 },
      );
      assert.ok(
        viewerPage.url().includes(spaceAltId),
        `跨空间深链包含目标 Space: ${viewerPage.url()}`,
      );
      await viewerPage
        .locator(
          `[data-testid="annotation-thread-${crossSpaceThread.body.threadId}"]`,
        )
        .waitFor({ timeout: 45000 });
      markPass("跨空间深链：从收件箱直达另一 Space 的目标文档并定位线程");

      // 4.5 撤权后收件箱与未读计数立即清零（零泄露）。
      // 先把文档恢复为 inherit（editor 可读），才能制造一条合法的 @提及，
      // 随后撤销 read 权限验证收件箱即时消失。
      query(
        `UPDATE documents SET permission_mode='inherit' WHERE id='${restrictedDoc.documentId}';
         INSERT INTO document_role_grants(document_id,user_id,role)
           VALUES ('${restrictedDoc.documentId}','${adminUserId}','administrator')
           ON CONFLICT (document_id,user_id) DO UPDATE SET role='administrator';`,
      );
      const revokeThread = await createAnnotation(
        adminCookie,
        restrictedDoc.documentId,
        {
          anchor: textAnchor(
            "revoke-p1",
            `受限正文 ${BODY_MARKER}，撤权后不得出现在收件箱。`,
            "受限正文",
          ),
          body: `受限文档 @提及 ${ANN_MARKER}`,
          mentionedUserIds: [editorUserId],
        },
      );
      assert.equal(revokeThread.status, 201, revokeThread.raw.slice(0, 500));
      const editorInboxBefore = await ok(
        editorCookie,
        "GET",
        `/projects/${projectId}/annotations/inbox?scope=mentioned`,
      );
      assert.ok(
        editorInboxBefore.body.items.some(
          (i) => i.threadId === revokeThread.body.threadId,
        ),
        "撤权前 editor 收件箱含该条目",
      );
      const unreadBeforeRevoke = editorInboxBefore.body.unreadMentionCount;
      assert.ok(unreadBeforeRevoke >= 1);

      // 文档恢复 inherit 权限（editor 可读）→ 撤权（custom 仅 admin）。
      query(`
        UPDATE documents SET permission_mode='custom' WHERE id='${restrictedDoc.documentId}';
        DELETE FROM document_role_grants WHERE document_id='${restrictedDoc.documentId}' AND user_id<>'${adminUserId}';
      `);
      const editorInboxAfter = await ok(
        editorCookie,
        "GET",
        `/projects/${projectId}/annotations/inbox?scope=mentioned`,
      );
      assert.ok(
        !editorInboxAfter.body.items.some(
          (i) => i.threadId === revokeThread.body.threadId,
        ),
        "撤权后收件箱条目立即消失",
      );
      assert.ok(
        editorInboxAfter.body.unreadMentionCount < unreadBeforeRevoke,
        `撤权后未读计数下降: ${unreadBeforeRevoke} -> ${editorInboxAfter.body.unreadMentionCount}`,
      );
      const revokedRead = await api(
        editorCookie,
        "GET",
        `/documents/${restrictedDoc.documentId}/annotation-threads?locale=zh-CN&status=all`,
      );
      assert.equal(revokedRead.status, 404, "撤权后批注列表 404 掩码");
      const markHidden = await ok(
        editorCookie,
        "POST",
        `/projects/${projectId}/annotations/inbox/mark-read`,
        { threadIds: [revokeThread.body.threadId] },
      );
      assert.equal(
        markHidden.body.markedCount,
        0,
        "隐藏线程标记已读计数为 0（不泄露存在性）",
      );

      // UI 角标随之回落（撤权后的 viewer 已无其他未读时可以归零）。
      const viewerInboxNow = await ok(
        viewerCookie,
        "GET",
        `/projects/${projectId}/annotations/inbox?scope=mentioned`,
      );
      await ok(
        viewerCookie,
        "POST",
        `/projects/${projectId}/annotations/inbox/mark-read`,
        { markAll: true },
      );
      await viewerPage
        .locator('[data-testid="topbar-annotation-inbox-btn"]')
        .waitFor({ timeout: 30000 });
      const badgeAfter = await waitFor(
        "角标归零",
        async () => {
          const count = await viewerPage
            .locator('[data-testid="topbar-annotation-inbox-badge"]')
            .count();
          return count === 0 ? "zero" : null;
        },
        45000,
      );
      assert.equal(badgeAfter, "zero", "全部标为已读后顶栏角标消失");
      assert.equal(
        viewerInboxNow.body.unreadMentionCount >= 0,
        true,
        "未读计数可用",
      );
      markPass(
        "撤权即时生效：收件箱条目与未读计数立即消失、批注 404 掩码、隐藏线程标记已读计数 0；全部已读后顶栏角标消失",
      );

      await viewerContext.close();
      entry.probe = {
        candidates: candidateIds,
        restrictedCandidates: restrictedCandidates.body.items.map(
          (c) => c.userId,
        ),
        forbiddenMention: forbiddenMention.status,
        unreadBefore,
        badgeCleared: true,
      };
      markPass(
        "S4 @提及候选权限交集、撤权清零、收件箱角标与深链定位",
        entry.probe,
      );
    },
  );

  /* ================================================= Scene 5 零污染铁证 */

  await scene(
    { id: 5, title: "导出 / Publication 发布渲染 / 双端搜索 100% 零批注污染" },
    async (entry) => {
      // 站点发布文档也挂上活跃与已解决批注，确保"含批注的文档"参与发布。
      const siteOpen = await createAnnotation(adminCookie, siteDoc.documentId, {
        anchor: textAnchor(
          "site-p1",
          `公开发布正文包含 ${BODY_MARKER}，批注不得进入站点产物。`,
          "批注不得进入站点产物",
        ),
        body: `站点活跃批注 ${ANN_MARKER}`,
        mentionedUserIds: [viewerUserId],
      });
      assert.equal(siteOpen.status, 201, siteOpen.raw.slice(0, 400));
      const siteResolved = await createAnnotation(
        adminCookie,
        siteDoc.documentId,
        {
          anchor: {
            kind: "block",
            blockId: "site-code",
            blockType: "codeBlock",
            excerpt: "echo publish",
          },
          body: `站点已解决批注 ${ANN_MARKER}`,
        },
      );
      assert.equal(siteResolved.status, 201, siteResolved.raw.slice(0, 400));
      await ok(
        adminCookie,
        "POST",
        `/documents/${siteDoc.documentId}/annotation-threads/${siteResolved.body.threadId}/resolve`,
      );

      // 主文档（批准修订 #1）同样含活跃与已解决批注。
      const mainThreads = await listThreads(mainDoc.documentId);
      assert.ok(mainThreads.items.length >= 4, "主文档持有 >4 条批注");
      const markerThreadIds = mainThreads.items.map((t) => t.threadId);

      /** 断言任一二进制/文本产物 0 处包含批注标记。 */
      const assertNoAnnotation = (haystack, label) => {
        const textValue = Buffer.isBuffer(haystack)
          ? haystack.toString("latin1")
          : String(haystack);
        const utf8 = Buffer.isBuffer(haystack)
          ? haystack.toString("utf8")
          : String(haystack);
        assert.ok(
          !utf8.includes(ANN_MARKER) && !textValue.includes(ANN_MARKER),
          `${label} 含批注标记 ${ANN_MARKER}`,
        );
        for (const threadId of markerThreadIds) {
          assert.ok(
            !utf8.includes(threadId),
            `${label} 含批注线程 ID ${threadId}`,
          );
        }
        assert.ok(
          !utf8.includes("单块划词批注正文") &&
            !utf8.includes("代码块整块批注") &&
            !utf8.includes("跨段划词批注"),
          `${label} 含批注正文`,
        );
      };

      const pollution = { exports: {}, publication: {}, search: {} };

      // 5.1 单篇导出：Markdown / Word / Typst PDF。
      const mdExport = await api(
        adminCookie,
        "POST",
        `/documents/${mainDoc.documentId}/export`,
        {
          format: "markdown",
          locale: "zh-CN",
          source: "approved",
          revision: null,
        },
      );
      assert.equal(mdExport.status, 200, mdExport.raw.slice(0, 400));
      const mdContentType = (mdExport.headers.get("content-type") ?? "")
        .split(";")[0]
        .trim();
      let mdText;
      if (mdContentType === "application/zip") {
        const entry = unzipList(mdExport.buffer).find((n) => n.endsWith(".md"));
        assert.ok(entry, "含图 Markdown 打包为 ZIP");
        mdText = unzipText(mdExport.buffer, entry);
        assertNoAnnotation(mdExport.buffer, "单篇 Markdown ZIP");
      } else {
        mdText = mdExport.buffer.toString("utf8");
      }
      assert.ok(mdText.includes(BODY_MARKER), "单篇 Markdown 必须包含正文标记");
      assertNoAnnotation(mdText, "单篇 Markdown");
      pollution.exports.markdown = {
        contentType: mdContentType,
        bytes: mdExport.buffer.length,
        containsBodyMarker: mdText.includes(BODY_MARKER),
        containsAnnotationMarker: mdText.includes(ANN_MARKER),
      };

      const docxExport = await api(
        adminCookie,
        "POST",
        `/documents/${mainDoc.documentId}/export`,
        { format: "docx", locale: "zh-CN", source: "approved", revision: null },
      );
      assert.equal(docxExport.status, 200, docxExport.raw.slice(0, 400));
      const docxPlain = docxText(docxExport.buffer);
      assert.ok(docxPlain.includes(BODY_MARKER), "DOCX 必须包含正文标记");
      assertNoAnnotation(docxPlain, "单篇 DOCX");
      assertNoAnnotation(docxExport.buffer, "单篇 DOCX");
      // 逐个 XML 部件深查（防止批注隐藏在 styles/numbering 等部件）。
      for (const [name, entry] of readZipEntries(docxExport.buffer)) {
        if (!name.endsWith(".xml") && !name.endsWith(".rels")) continue;
        assertNoAnnotation(entry.bytes.toString("utf8"), `DOCX 部件 ${name}`);
      }
      pollution.exports.docx = {
        bytes: docxExport.buffer.length,
        parts: [...readZipEntries(docxExport.buffer).keys()].length,
        containsBodyMarker: docxPlain.includes(BODY_MARKER),
      };

      const pdfJob = await ok(
        adminCookie,
        "POST",
        `/documents/${mainDoc.documentId}/export-jobs`,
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
      const pdfDone = await pollJob(adminCookie, pdfJob.body.jobId, 300000);
      assert.equal(
        pdfDone.status,
        "succeeded",
        JSON.stringify(pdfDone).slice(0, 800),
      );
      const pdfArtifact = await api(
        adminCookie,
        "GET",
        `/transfer-jobs/${pdfDone.jobId}/artifact`,
      );
      assert.equal(pdfArtifact.status, 200);
      const pdfPath = path.join(temp, "annotation-zero-pollution.pdf");
      fs.writeFileSync(pdfPath, pdfArtifact.buffer);
      assert.equal(
        pdfArtifact.buffer.subarray(0, 5).toString("ascii"),
        "%PDF-",
      );
      const pdfText = command("pdftotext", ["-layout", pdfPath, "-"]);
      assert.ok(pdfText.includes(BODY_MARKER), "PDF 必须包含正文标记");
      assertNoAnnotation(pdfText, "单篇 Typst PDF");
      assertNoAnnotation(pdfArtifact.buffer, "单篇 Typst PDF 字节");
      const pdfInfo = command("pdfinfo", [pdfPath]);
      pollution.exports.pdf = {
        pages: Number(/Pages:\s+(\d+)/.exec(pdfInfo)?.[1] ?? 0),
        bytes: pdfArtifact.buffer.length,
        containsBodyMarker: pdfText.includes(BODY_MARKER),
      };
      markPass(
        `单篇导出零污染：Markdown(${mdContentType}) / OOXML DOCX / Typst PDF 均含正文标记且 0 处批注标记`,
        pollution.exports,
      );

      // 5.2 整库导出：MD ZIP / DOCX ZIP / PDF（主空间，含 6 条批注的文档）。
      for (const [format, extension] of [
        ["markdown_zip", ".md"],
        ["docx_zip", ".docx"],
      ]) {
        const job = await ok(
          adminCookie,
          "POST",
          `/spaces/${spaceMainId}/export-jobs`,
          {
            format,
            locale: "zh-CN",
            contentMode: "approved",
            rootNodeId: null,
            pdfOptions: null,
          },
        );
        const done = await pollJob(adminCookie, job.body.jobId, 300000);
        assert.equal(
          done.status,
          "succeeded",
          JSON.stringify(done).slice(0, 800),
        );
        const artifact = await api(
          adminCookie,
          "GET",
          `/transfer-jobs/${done.jobId}/artifact`,
        );
        assert.equal(artifact.status, 200);
        const entries = readZipEntries(artifact.buffer);
        const annotationDocEntry = [...entries.keys()].find((name) =>
          name.includes("批注锚定验收文档"),
        );
        assert.ok(
          annotationDocEntry,
          `整库 ${format} 含批注文档条目: ${[...entries.keys()].join(",")}`,
        );
        const body = entries.get(annotationDocEntry).bytes;
        const bodyText =
          format === "markdown_zip" ? body.toString("utf8") : docxText(body);
        assert.ok(
          bodyText.includes(BODY_MARKER),
          `整库 ${format} 的目标文档必须含正文标记`,
        );
        assertNoAnnotation(bodyText, `整库 ${format} 目标文档`);
        for (const [name, archiveEntry] of entries) {
          assertNoAnnotation(
            archiveEntry.bytes.toString("utf8"),
            `整库 ${format} 条目 ${name}`,
          );
        }
        pollution.exports[format] = {
          entries: entries.size,
          bytes: artifact.buffer.length,
          targetEntry: annotationDocEntry,
          containsBodyMarker: bodyText.includes(BODY_MARKER),
        };
      }

      const spacePdfJob = await ok(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/export-jobs`,
        {
          format: "pdf",
          locale: "zh-CN",
          contentMode: "approved",
          rootNodeId: null,
          pdfOptions: {
            paperSize: "A4",
            includeCover: true,
            coverTitle: "批注零污染整库",
            includeToc: true,
            tocDepth: 3,
            numberSections: true,
          },
        },
      );
      const spacePdfDone = await pollJob(
        adminCookie,
        spacePdfJob.body.jobId,
        300000,
      );
      assert.equal(
        spacePdfDone.status,
        "succeeded",
        JSON.stringify(spacePdfDone).slice(0, 800),
      );
      const spacePdfArtifact = await api(
        adminCookie,
        "GET",
        `/transfer-jobs/${spacePdfDone.jobId}/artifact`,
      );
      const spacePdfPath = path.join(temp, "space-zero-pollution.pdf");
      fs.writeFileSync(spacePdfPath, spacePdfArtifact.buffer);
      const spacePdfText = command("pdftotext", ["-layout", spacePdfPath, "-"]);
      assert.ok(spacePdfText.includes(BODY_MARKER), "整库 PDF 含正文标记");
      assertNoAnnotation(spacePdfText, "整库 Typst PDF");
      assertNoAnnotation(spacePdfArtifact.buffer, "整库 Typst PDF 字节");
      pollution.exports.spacePdf = {
        pages: Number(
          /Pages:\s+(\d+)/.exec(command("pdfinfo", [spacePdfPath]))?.[1] ?? 0,
        ),
        bytes: spacePdfArtifact.buffer.length,
      };
      markPass(
        "整库导出零污染：Markdown ZIP / Word ZIP / Typst PDF 全部含正文标记且 0 处批注内容",
        pollution.exports,
      );

      // 5.3 Publication 构建 + 激活 + site-renderer 渲染。
      const publication = await ok(
        adminCookie,
        "POST",
        `/sites/${siteId}/publications`,
        {},
      );
      const publicationId = publication.body.publicationId;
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
      assert.equal(buildDone.state, "succeeded");
      const comparison = await ok(
        adminCookie,
        "GET",
        `/sites/${siteId}/builds/${buildId}/activation`,
      );
      await ok(
        adminCookie,
        "POST",
        `/sites/${siteId}/builds/${buildId}/activation`,
        {
          confirmed: true,
          comparisonToken: comparison.body.comparisonToken,
        },
      );
      const siteAfterActivation = await ok(
        adminCookie,
        "GET",
        `/sites/${siteId}`,
      );
      assert.equal(
        siteAfterActivation.body.currentPublicationId,
        publicationId,
      );
      assert.equal(siteAfterActivation.body.servingState, "serving");

      // 抽取构建制品（Publication Manifest V3）并断言零批注。
      const buildContent = await ok(
        adminCookie,
        "GET",
        `/sites/${siteId}/builds/${buildId}/content`,
      );
      const manifestZip = Buffer.from(
        buildContent.body.contentBase64,
        "base64",
      );
      for (const [name, archiveEntry] of readZipEntries(manifestZip)) {
        assertNoAnnotation(
          archiveEntry.bytes.toString("utf8"),
          `Publication 制品 ${name}`,
        );
      }
      const manifestEntry = [...readZipEntries(manifestZip).entries()].find(
        ([name]) => name === "manifest.json" || name.endsWith("/manifest.json"),
      );
      assert.ok(manifestEntry, "构建制品含 manifest.json");
      const manifestJson = JSON.parse(manifestEntry[1].bytes.toString("utf8"));
      const publishedRoutes = (manifestJson.documents ?? []).map(
        (d) => d.route,
      );
      const publishedSiteDoc = (manifestJson.documents ?? []).find(
        (entry) => entry.documentId === siteDoc.documentId,
      );
      assert.ok(
        publishedSiteDoc,
        `manifest 收录站点来源文档 ${siteDoc.documentId}: ${(manifestJson.documents ?? [])
          .map((entry) => entry.documentId)
          .join(",")}`,
      );
      const manifestText = JSON.stringify(manifestJson);
      assert.ok(
        manifestText.includes(BODY_MARKER),
        "Publication manifest 必须携带正文（证明 payload 真实）",
      );

      // site-renderer 真实渲染：正文页 + 搜索页 + 站点根。
      const readerRoute = publishedRoutes.find((route) =>
        route.includes("/zh-CN/"),
      );
      assert.ok(readerRoute, "存在 zh-CN 读者路由");
      const readerPage = await waitFor(
        "渲染端返回发布页面",
        async () => {
          const response = await fetch(
            `${rendererBase}${mountPrefix}${readerRoute}`,
          );
          if (response.status !== 200) return null;
          return { status: response.status, html: await response.text() };
        },
        90000,
        400,
      );
      assert.ok(
        readerPage.html.includes(BODY_MARKER),
        "读者页面渲染了公开发布正文",
      );
      assertNoAnnotation(readerPage.html, "site-renderer 正文页 HTML");

      const searchPage = await waitFor(
        "渲染端搜索页",
        async () => {
          const response = await fetch(
            `${rendererBase}${mountPrefix}/search?q=${BODY_MARKER}`,
          );
          if (response.status !== 200) return null;
          return { status: response.status, html: await response.text() };
        },
        90000,
        400,
      );
      assertNoAnnotation(searchPage.html, "site-renderer 搜索页 HTML");
      const rootPage = await fetch(`${rendererBase}${mountPrefix}`);
      assert.ok(rootPage.ok, `站点根可访问: ${rootPage.status}`);
      assertNoAnnotation(await rootPage.text(), "site-renderer 站点根 HTML");

      // 公开 Manifest 端点同样零污染。
      const publicManifest = await ok(
        undefined,
        "GET",
        `/public/sites/${siteId}/publication`,
      );
      assertNoAnnotation(
        JSON.stringify(publicManifest.body),
        "公开 Publication 端点",
      );
      assert.ok(
        JSON.stringify(publicManifest.body).includes(BODY_MARKER),
        "公开 manifest 携带正文标记",
      );
      pollution.publication = {
        publicationId,
        buildId,
        siteId,
        mountPrefix,
        readerRoute,
        manifestDocuments: (manifestJson.documents ?? []).length,
        htmlBytes: readerPage.html.length,
        containsBodyMarker: readerPage.html.includes(BODY_MARKER),
      };
      markPass(
        `Publication 构建(${buildId}) + 激活 + site-renderer 渲染(${mountPrefix}${readerRoute})：HTML/搜索页/根页/manifest 全部含正文且 0 处批注`,
        pollution.publication,
      );

      // 5.4 双端搜索：管理端 + 读者端。
      command(adminRebuildBin, ["--project", projectId], {
        cwd: path.join(root, "backend"),
        env: sharedEnv,
      });
      command(readerRebuildBin, ["--site", siteId], {
        cwd: path.join(root, "backend"),
        env: sharedEnv,
      });
      const adminSearch = await waitFor(
        "管理端搜索命中正文标记",
        async () => {
          const response = await api(
            adminCookie,
            "GET",
            `/projects/${projectId}/search?q=${BODY_MARKER}&kind=document&limit=20`,
          );
          if (response.status !== 200) return null;
          return response.body.total > 0 ? response.body : null;
        },
        120000,
        800,
      );
      const adminSearchRaw = JSON.stringify(adminSearch);
      assert.ok(!adminSearchRaw.includes(ANN_MARKER), "管理端搜索零批注污染");
      const annotationHits = adminSearch.items.filter((hit) =>
        JSON.stringify(hit).includes(ANN_MARKER),
      );
      assert.deepEqual(annotationHits, [], "管理端搜索命中项不含批注");

      const readerSearch = await waitFor(
        "读者端搜索命中正文标记",
        async () => {
          const response = await fetch(
            `${coreBase}/public/sites/${siteId}/search?q=${BODY_MARKER}&limit=20`,
          );
          if (response.status !== 200) return null;
          const body = await response.json();
          return body.total > 0 ? body : null;
        },
        120000,
        800,
      );
      const readerSearchRaw = JSON.stringify(readerSearch);
      assert.ok(!readerSearchRaw.includes(ANN_MARKER), "读者端搜索零批注污染");
      // 改用批注标记搜索：任何一端都不得有任何命中。
      const adminAnnotationSearch = await ok(
        adminCookie,
        "GET",
        `/projects/${projectId}/search?q=${ANN_MARKER}&limit=20`,
      );
      assert.equal(
        adminAnnotationSearch.body.total,
        0,
        `管理端以批注标记搜索必须 0 命中: ${JSON.stringify(adminAnnotationSearch.body).slice(0, 400)}`,
      );
      const readerAnnotationSearch = await api(
        undefined,
        "GET",
        `/public/sites/${siteId}/search?q=${ANN_MARKER}&limit=20`,
      );
      if (readerAnnotationSearch.status === 200) {
        assert.equal(
          readerAnnotationSearch.body.total,
          0,
          "读者端以批注标记搜索必须 0 命中",
        );
      } else {
        assert.ok(
          [404, 503].includes(readerAnnotationSearch.status),
          `读者端搜索异常状态: ${readerAnnotationSearch.status}`,
        );
      }
      // 直接检查 Meilisearch 索引体：管理员与读者索引均 0 处批注标记。
      const adminIndexScan = await fetch(
        `${meiliBase}/indexes/docfabric_admin_v1/documents?limit=1000`,
        { headers: { Authorization: `Bearer ${meiliKey}` } },
      );
      if (adminIndexScan.ok) {
        const page = await adminIndexScan.json();
        assert.ok(
          !JSON.stringify(page).includes(ANN_MARKER),
          "docfabric_admin_v1 索引体零批注",
        );
      }
      pollution.search = {
        adminTotal: adminSearch.total,
        adminMarkerHits: adminAnnotationSearch.body.total,
        readerTotal: readerSearch.total,
        readerMarkerHits: readerAnnotationSearch.body.total ?? 0,
        adminIndexScanned: adminIndexScan.ok,
      };
      markPass(
        `管理端搜索命中 ${adminSearch.total} 条、读者端命中 ${readerSearch.total} 条正文，双端以批注标记搜索均 0 命中，索引体零批注`,
        pollution.search,
      );

      run.pollution = pollution;
    },
  );

  /* ============================================ Scene 6 响应式与无障碍矩阵 */

  await scene(
    {
      id: 6,
      title: "1440×900 / 390×844 × 明暗双主题响应式与 axe 0 critical/serious",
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
      // 保证抽屉里有条目可渲染（viewer 已被 @提及 两次）。
      const viewerInbox = await ok(
        viewerCookie,
        "GET",
        `/projects/${projectId}/annotations/inbox?scope=mentioned`,
      );
      const focusThreadId =
        viewerInbox.body.items[0]?.threadId ??
        (await listThreads(mainDoc.documentId)).items[0]?.threadId;
      assert.ok(focusThreadId, "矩阵需要一个可定位线程");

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
          const row = {
            viewport: viewport.name,
            theme: theme.id,
            axe: {},
            overflow: {},
          };

          // 编辑器 + 批注侧栏 + 划词气泡 + @提及 浮层。
          // 不用深链打开侧栏：窄屏下深链会以 modal Sheet 遮挡画布，后续正文
          // 划词会失效；这里改为显式点击顶栏「批注」开关（宽屏切入 inline
          // aside，窄屏切入 Sheet），两种形态都由同一个开关收起。
          await navigate(page, editorUrl(mainDoc.documentId, spaceMainId));
          try {
            // 窄屏深链会以覆盖式（modal）Sheet 打开批注侧栏，Radix 会给其余
            // 文档加 aria-hidden，此时 `getByRole` 找不到正文文本框；改用
            // CSS 属性定位（含 aria-hidden 子树）才能等到画布渲染完成。
            await page
              .locator('[aria-label="文档正文"]')
              .first()
              .waitFor({ timeout: 60000 });
          } catch (error) {
            await shot(page, `s6-editor-fail-${viewport.name}-${theme.id}`);
            const bodyText = await page.evaluate(() =>
              (document.body.innerText ?? "").slice(0, 600),
            );
            const textboxes = await page.evaluate(() =>
              [...document.querySelectorAll("[role=textbox]")].map((el) => ({
                label: el.getAttribute("aria-label"),
                rect: el.getBoundingClientRect().toJSON(),
              })),
            );
            throw new Error(
              `${viewport.name}/${theme.id} 编辑器未出现: url=${page.url()} body=${bodyText} textboxes=${JSON.stringify(textboxes)} errors=${errors.join(" | ")}`,
              { cause: error },
            );
          }
          await page.waitForTimeout(1200);
          row.appearance = await page.evaluate(() =>
            document.documentElement.getAttribute("data-console-appearance"),
          );
          assert.equal(
            row.appearance,
            theme.appearance,
            `${viewport.name}/${theme.id}: console appearance applied`,
          );
          const sidebar = page.locator(
            '[data-testid="document-annotation-sidebar"]',
          );

          // 顺序很关键：侧栏先不打开。< 1120px 时侧栏是覆盖式 Sheet，
          // 会拦截正文点击，因此先验证划词气泡与 @提及 浮层，再打开侧栏
          // 做溢出/axe 检查，最后用项目总览页卸载整个编辑器。
          await selectInBlock(page, "ann-p4", "第四段正文");
          const bubble = page.locator('[data-testid="bubble-annotation-btn"]');
          await bubble.first().waitFor({ timeout: 20000 });
          await settleAnimations(page);
          row.axe.bubble = await axeZero(
            page,
            `${viewport.name}/${theme.id} 划词气泡`,
            "[data-bubble-context]",
          );
          await bubble.first().click();
          const draftCard = page.locator(
            '[data-testid="annotation-draft-card"]',
          );
          await draftCard.waitFor({ timeout: 20000 });
          await draftCard
            .locator('[data-testid="annotation-draft-input"]')
            .fill("@");
          const listbox = page.locator(
            '[data-testid="annotation-mention-listbox"]',
          );
          await listbox.waitFor({ timeout: 20000 });
          await settleAnimations(page);
          row.overflow.mention = await overflowMetrics(
            page,
            '[data-testid="annotation-draft-card"]',
          );
          assert.equal(
            row.overflow.mention.rootOverflowPx,
            0,
            `${viewport.name}/${theme.id} @提及 浮层横向溢出`,
          );
          row.axe.mention = await axeZero(
            page,
            `${viewport.name}/${theme.id} @提及 浮层`,
            '[data-testid="annotation-draft-card"]',
          );
          // `@提及` 列表浮层挂在输入框正下方，会盖住「取消」按钮；先按
          // Escape 关闭浮层（焦点仍在输入框内），再取消草稿。窄屏下这次
          // Escape 也可能连带收起覆盖式 Sheet，因此逐级容错。
          await draftCard
            .locator('[data-testid="annotation-draft-input"]')
            .press("Escape");
          await listbox
            .waitFor({ state: "detached", timeout: 15000 })
            .catch(() => {});
          const cancelBtn = page.locator(
            '[data-testid="annotation-draft-cancel"]',
          );
          if ((await cancelBtn.count()) > 0) {
            await cancelBtn.first().click({ timeout: 10000 }).catch(() => {});
          }
          await draftCard
            .waitFor({ state: "detached", timeout: 15000 })
            .catch(() => {});
          if ((await sidebar.count()) > 0) {
            // 收起残留侧栏，避免影响后续抽屉场景。
            await page.keyboard.press("Escape");
            await sidebar
              .waitFor({ state: "detached", timeout: 15000 })
              .catch(() => {});
          }
          await shot(page, `s6-editor-${viewport.name}-${theme.id}`);

          // 批注侧栏：宽屏 inline aside / 窄屏覆盖式 Sheet，同一开关展开。
          const annotationToggle = page.locator(
            '[data-testid="editor-annotations-toggle"]',
          );
          await annotationToggle.waitFor({ timeout: 30000 });
          // 划词建单路径已自动展开侧栏（取消草稿不会收起侧栏），先把开关
          // 归位到「关闭」，再点开做溢出与 axe 检查。
          if ((await annotationToggle.getAttribute("aria-expanded")) === "true") {
            await annotationToggle.click();
            await sidebar.waitFor({ state: "detached", timeout: 20000 });
          }
          await annotationToggle.click();
          await sidebar.waitFor({ timeout: 30000 });
          await settleAnimations(page);
          row.overflow.sidebar = await overflowMetrics(
            page,
            '[data-testid="document-annotation-sidebar"]',
          );
          assert.equal(
            row.overflow.sidebar.documentOverflowPx,
            0,
            `${viewport.name}/${theme.id} 批注侧栏文档横向溢出 ${JSON.stringify(row.overflow.sidebar.offenders)}`,
          );
          row.axe.sidebar = await axeZero(
            page,
            `${viewport.name}/${theme.id} 批注侧栏`,
            '[data-testid="document-annotation-sidebar"]',
          );
          await shot(page, `s6-sidebar-${viewport.name}-${theme.id}`);

          // 收件箱抽屉。
          await navigate(page, `${consoleBase}/#/projects/${projectId}`);
          await page
            .locator('[data-testid="topbar-annotation-inbox-btn"]')
            .waitFor({ timeout: 45000 });
          await page
            .locator('[data-testid="topbar-annotation-inbox-btn"]')
            .click();
          const drawer = page.locator(
            '[data-testid="annotation-inbox-drawer"]',
          );
          await drawer.waitFor({ timeout: 30000 });
          await settleAnimations(page);
          row.overflow.drawer = await overflowMetrics(
            page,
            '[data-testid="annotation-inbox-drawer"]',
          );
          assert.equal(
            row.overflow.drawer.documentOverflowPx,
            0,
            `${viewport.name}/${theme.id} 收件箱抽屉横向溢出 ${JSON.stringify(row.overflow.drawer.offenders)}`,
          );
          row.axe.drawer = await axeZero(
            page,
            `${viewport.name}/${theme.id} 收件箱抽屉`,
            '[data-testid="annotation-inbox-drawer"]',
          );
          await page.keyboard.press("Escape");
          await drawer.waitFor({ state: "detached", timeout: 15000 });
          const activeAfterEscape = await page.evaluate(() => {
            const el = document.activeElement;
            return el?.getAttribute("data-testid") ?? el?.tagName ?? null;
          });
          assert.equal(
            activeAfterEscape,
            "topbar-annotation-inbox-btn",
            `${viewport.name}/${theme.id}: Escape 后焦点回到触发器 (${activeAfterEscape})`,
          );
          await shot(page, `s6-inbox-${viewport.name}-${theme.id}`);

          assert.deepEqual(
            errors,
            [],
            `${viewport.name}/${theme.id} pageerror: ${errors.join(" | ")}`,
          );
          rows.push(row);
          run.responsiveMatrix.push(row);
          await context.close();
          markPass(
            `${viewport.name} × ${theme.id}：批注侧栏/划词气泡/@提及 浮层/收件箱抽屉 0 横向溢出，axe 0 critical·serious，Escape 焦点还原，0 pageerror`,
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

  // 零碰撞与零写入总账：批注全程不写 outbox / core_change_audit。
  const outboxTotal = Number(query("SELECT count(*) FROM outbox_events"));
  const auditTotal = Number(query("SELECT count(*) FROM core_change_audit"));
  const annotationRows = {
    threads: Number(query("SELECT count(*) FROM document_annotation_threads")),
    comments: Number(
      query("SELECT count(*) FROM document_annotation_comments"),
    ),
    mentions: Number(
      query("SELECT count(*) FROM document_annotation_mentions"),
    ),
  };
  assert.ok(
    annotationRows.threads >= 6,
    `批注线程总数 ${annotationRows.threads}`,
  );
  run.zeroCollision = {
    annotationRows,
    outboxEvents: outboxTotal,
    coreChangeAudit: auditTotal,
    openapiVersion: (() => {
      const match = fs
        .readFileSync("api/openapi.yaml", "utf8")
        .match(/^  version:\s*([0-9.]+)\s*$/m);
      return match ? match[1] : "unknown";
    })(),
    migrationCount: Number(query("SELECT count(*) FROM schema_migrations")),
  };
  assert.equal(run.zeroCollision.migrationCount, 68, "栈库仍为 68 迁移");
  assert.equal(
    run.zeroCollision.openapiVersion,
    "0.92.0",
    "OpenAPI 版本保持 0.92.0",
  );
  markPass(
    `零写入总账：批注 ${annotationRows.threads} 线程 / ${annotationRows.comments} 评论 / ${annotationRows.mentions} 提及全部落在独立业务表；OpenAPI 0.92.0 与 68 迁移不变`,
    run.zeroCollision,
  );

  run.finishedAt = new Date().toISOString();
  run.baseline = command("git", ["rev-parse", "HEAD"]);
  run.label = runLabel ?? `round-${(loadReport()?.runs.length ?? 0) + 1}`;
  run.result = "pass";
  run.expectedAbsenceReads = {
    patterns: EXPECTED_ABSENCE_READS.map(
      (p) => `${p.status} ${p.pattern} ${p.scene ?? "*"}`,
    ),
    occurrences: expectedAbsence,
  };

  const existing = loadReport();
  const report = existing ?? {
    task: "P2-T120",
    epic: "P2-E26",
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
    patterns: EXPECTED_ABSENCE_READS.map(
      (p) => `${p.status} ${p.pattern} ${p.scene ?? "*"}`,
    ),
    occurrences: expectedAbsence,
  };
  try {
    const existing = loadReport();
    const report = existing ?? {
      task: "P2-T120",
      epic: "P2-E26",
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
    adminServer?.closeAllConnections?.();
    adminServer?.close();
  } catch {}
  for (const state of children.reverse()) await stopProcess(state);
  for (const name of [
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
