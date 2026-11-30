// @ts-nocheck
// P2-T113: 阶段 2（P2-E25）文档导入全闭环与双向往返真实栈联合验收。
//
// 隔离真实栈：一次性 PostgreSQL（deploy/compose.yaml 锁定摘要的 17.2）
// + RustFS + Meilisearch（worker 依赖）+ 真实 Go Core Server（宿主）
// + 真实 docfabric-worker 容器镜像（内嵌离线 typst v0.15.1 / Noto CJK /
//   mitex 0.2.7）+ 生产构建 apps/admin-web/dist（同源 /api 代理）
// + 可控本机图片 HTTP Mock（SSRF 拦截与不可达降级靶点）
// + Playwright Chromium + @axe-core/playwright。
//
// 场景：
//   S1 单篇 .md 两步预检导入（公式/表格/代码块/外链图）API + UI 向导 +
//      编辑器打开、零 Revision、外链图 SSRF 降级不阻断；
//   S2 真实 .docx 单篇导入：真实单篇导出产物注入 Word 不受控元素（页眉/
//      文本框/修订追踪）后回导（Heading 1-3/多级列表/合并表格/内嵌图/
//      Unsupported 告警）+ 用户提供的 3.7MB 真实产研文档（15 图 / 8 表）；
//   S3 双向往返闭环：含纯 Folder、目录类文档（带子文档）、图片与跨文档
//      documentLink 的源 Space 导出整库 Markdown ZIP → 导入全新目标 Space
//      → 目录类文档对称还原、树层级一致、同包 documentLink 指向新
//      documentId 且编辑器内可弹层预览并跳转、图片入项目素材库；
//   S4 SHA-256 图片去重（二次导入 assetsUploaded=0 + image_deduplicated）、
//      外链抓图失败/SSRF 拦截/关闭开关降级均不阻断、11 层超深 ZIP 与路径
//      穿越 ZIP 预检拦截且不可提交、ZIP 暂存包过期 commit 410 重传引导；
//   S5 文档内覆盖草稿：KdocDiffView 融合/并排/源码三视图、If-Match 正常应用
//      （不生成 Revision、不改已批准版本与线上 Publication）、并发 412 进入
//      ContentConflictDialog 冲突保留与确认恢复；
//   S6 权限/归档与检索联动：Viewer/Reviewer 导入 403 且 UI 隐藏、归档
//      Space/Project 导入 409 且入口禁用、导入后管理端搜索命中新文档、
//      已激活 Publication 零变化；
//   S7 视口与无障碍矩阵（1440×900 / 390×844 × 明/暗）：0 横向溢出、
//      Escape 焦点恢复、@axe-core/playwright 0 critical/serious；
//   S8 导出回归（P2-T114）：中英文整库 PDF 目录文案/页脚、文内 #blockId
//      锚点与跨文档内部跳转链接；
//   S9 零写入与零契约边界核对（导入全程不新增 Revision/决策、Publication 不变）。
//
// 机读报告：docs/issues/evidence/P2-T113-report.json（多轮追加 runs[]）
// 截图（本地留存、不入库）：docs/issues/evidence/screenshots/P2-T113/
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
const tag = `docfabric-p2t113-${process.pid}`;
const pgContainer = `${tag}-pg`;
const storageContainer = `${tag}-storage`;
const meiliContainer = `${tag}-meili`;
const workerContainer = `${tag}-worker`;
const stackDb = "p2t113_stack";
const bucket = "docfabric-p2t113";
const orgId = "org-p2t113";
const projectId = "prj-p2t113";
const project2Id = "prj-p2t113-arch";
const spaceMainId = "spc-p2t113-main";
const spaceRtSourceId = "spc-p2t113-rt-src";
const spaceRtTargetId = "spc-p2t113-rt-target";
const spaceRtTarget2Id = "spc-p2t113-rt-target2";
const spacePdfId = "spc-p2t113-pdf";
const spaceSiteId = "spc-p2t113-site";
const spaceArchivedId = "spc-p2t113-archived";
const space2Id = "spc-p2t113-proj-arch";
const adminEmail = "p2t113-admin@example.com";
const editorEmail = "p2t113-editor@example.com";
const reviewerEmail = "p2t113-reviewer@example.com";
const viewerEmail = "p2t113-viewer@example.com";
const password = "DocFabric-P2-T113-Pass!";
const realDocxPath =
  process.env.P2T113_REAL_DOCX ??
  "/Users/xiaogang/Downloads/20251128 面向研制保证的协同组件建设项目实施方案- 产研更新.docx";
const consoleDist = path.resolve(root, "apps/admin-web/dist");
const evidenceDir = path.resolve(root, "docs/issues/evidence");
const screenshotRoot = path.join(evidenceDir, "screenshots", "P2-T113");
const reportPath = path.join(evidenceDir, "P2-T113-report.json");
fs.mkdirSync(screenshotRoot, { recursive: true });

const runLabel = process.env.P2T113_RUN_LABEL ?? null;
const freshReport = process.env.P2T113_FRESH === "1";
const skipBuild = process.env.P2T113_SKIP_BUILD === "1";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t113-"));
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
  containers: {},
  artifacts: [],
  responsiveMatrix: [],
  checks: [],
  pageErrors: [],
  unverified: [],
  zeroWriteGuard: null,
  publicationGuard: null,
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
  // S4 主动制造的导入拒绝：超深/穿越 ZIP 预检（200 blocked 不产生 console
  // error）、非法 zip 422、过期包 commit 410。
  { status: 422, pattern: /\/spaces\/.+\/import\/(preview|commit)$/, scene: "S4" },
  { status: 410, pattern: /\/spaces\/.+\/import\/commit$/, scene: "S4" },
  // S5 主动制造的 412 并发冲突。
  { status: 412, pattern: /\/documents\/.+\/import\/apply/, scene: "S5" },
  // S6 主动制造的权限/归档拒绝（API + UI 双路径）。
  { status: 403, pattern: /\/spaces\/.+\/import\/(preview|commit)$/, scene: "S6" },
  {
    status: 403,
    pattern: /\/documents\/.+\/import\/(preview|apply)/,
    scene: "S6",
  },
  { status: 409, pattern: /\/spaces\/.+\/import\/(preview|commit)$/, scene: "S6" },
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
function nextIdempotencyKey(prefix = "p2t113") {
  idempotency += 1;
  return `${prefix}-${String(idempotency).padStart(4, "0")}-${randomUUID()}`;
}
function parseResponse(response, buffer) {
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
async function api(cookie, method, route, body, extra = {}) {
  const headers = { ...extra };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && method !== "HEAD" && !headers["Idempotency-Key"]) {
    headers["Idempotency-Key"] = nextIdempotencyKey();
  }
  const response = await fetch(`${coreBase}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  return parseResponse(response, buffer);
}
const ok = async (cookie, method, route, body, extra = {}) => {
  const result = await api(cookie, method, route, body, extra);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${route} -> ${result.status}: ${result.raw.slice(0, 800)}`,
  );
  return result;
};

/** multipart/form-data：fields 为字符串字段，files 为 {name,bytes,mime}。 */
async function multipart(cookie, method, route, fields, files, extra = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    form.append(key, String(value));
  }
  for (const [key, file] of Object.entries(files)) {
    if (file === undefined || file === null) continue;
    form.append(
      key,
      new Blob([file.bytes], {
        type: file.mime ?? "application/octet-stream",
      }),
      file.name,
    );
  }
  const headers = { ...extra };
  if (cookie) headers.Cookie = cookie;
  if (method !== "GET" && !headers["Idempotency-Key"]) {
    headers["Idempotency-Key"] = nextIdempotencyKey();
  }
  const response = await fetch(`${coreBase}${route}`, {
    method,
    headers,
    body: form,
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  return parseResponse(response, buffer);
}
const okMultipart = async (cookie, method, route, fields, files, extra = {}) => {
  const result = await multipart(cookie, method, route, fields, files, extra);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${route} -> ${result.status}: ${result.raw.slice(0, 800)}`,
  );
  return result;
};

/* --------------------------------------------------------------- S3 / RustFS */

async function s3Request({ method, canonicalPath, body, contentType }) {
  const endpoint = new URL(storageState.endpoint);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const region = "us-east-1";
  const service = "s3";
  const payloadHash = hash(body ?? "");
  const headers = {
    host: endpoint.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (contentType) headers["content-type"] = contentType;
  const signedHeaders = Object.keys(headers).sort().join(";");
  const canonicalHeaders = Object.keys(headers)
    .sort()
    .map((key) => `${key}:${headers[key]}\n`)
    .join("");
  const canonicalRequest = [
    method,
    canonicalPath,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    `${dateStamp}/${region}/${service}/aws4_request`,
    hash(canonicalRequest),
  ].join("\n");
  const hmac = (key, data) =>
    crypto.createHmac("sha256", key).update(data).digest();
  const signingKey = hmac(
    hmac(
      hmac(hmac(`AWS4${storageState.secretKey}`, dateStamp), region),
      service,
    ),
    "aws4_request",
  );
  const signature = crypto
    .createHmac("sha256", signingKey)
    .update(stringToSign)
    .digest("hex");
  const authorization = `AWS4-HMAC-SHA256 Credential=${storageState.accessKey}/${dateStamp}/${region}/${service}/aws4_request, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const response = await fetch(`${storageState.endpoint}${canonicalPath}`, {
    method,
    headers: { ...headers, authorization },
    body,
  });
  return response;
}

/* ------------------------------------------------------------ zip (纯 Node) */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c;
  }
  return table;
})();
function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 极简 store 模式 ZIP 写入器（避免宿主 unzip 的 UTF-8 解码差异）。 */
function zipWrite(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 flag
    local.writeUInt16LE(0, 8); // store
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, data);
    central.push({ name, crc, size: data.length, offset });
    offset += local.length + name.length + data.length;
  }
  const centralChunks = [];
  let centralSize = 0;
  for (const entry of central) {
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(0x0800, 8);
    head.writeUInt16LE(0, 10);
    head.writeUInt16LE(0, 12);
    head.writeUInt16LE(0, 14);
    head.writeUInt32LE(entry.crc, 16);
    head.writeUInt32LE(entry.size, 20);
    head.writeUInt32LE(entry.size, 24);
    head.writeUInt16LE(entry.name.length, 28);
    head.writeUInt16LE(0, 30);
    head.writeUInt16LE(0, 32);
    head.writeUInt16LE(0, 34);
    head.writeUInt16LE(0, 36);
    head.writeUInt32LE(0, 38);
    head.writeUInt32LE(entry.offset, 42);
    centralChunks.push(head, entry.name);
    centralSize += head.length + entry.name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...centralChunks, end]);
}

/** 读取中央目录（不依赖宿主 unzip）。 */
function readZipEntries(fileOrBuffer) {
  const buffer = Buffer.isBuffer(fileOrBuffer)
    ? fileOrBuffer
    : fs.readFileSync(fileOrBuffer);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65558); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, "zip end-of-central-directory not found");
  const total = buffer.readUInt16LE(eocd + 10);
  let cursor = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < total; i += 1) {
    assert.equal(buffer.readUInt32LE(cursor), 0x02014b50, "central header");
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer
      .subarray(cursor + 46, cursor + 46 + nameLength)
      .toString("utf8");
    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      localOffset,
    });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}
function unzipList(file) {
  return readZipEntries(file).map((entry) => entry.name);
}
function unzipRead(file, wanted) {
  const buffer = Buffer.isBuffer(file) ? file : fs.readFileSync(file);
  const entry = readZipEntries(buffer).find((item) => item.name === wanted);
  assert.ok(entry, `zip entry not found: ${wanted}`);
  const nameLength = buffer.readUInt16LE(entry.localOffset + 26);
  const extraLength = buffer.readUInt16LE(entry.localOffset + 28);
  const start = entry.localOffset + 30 + nameLength + extraLength;
  const raw = buffer.subarray(start, start + entry.compressedSize);
  return entry.method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw);
}
const unzipText = (file, entry) => unzipRead(file, entry).toString("utf8");

/* ------------------------------------------------------------------ assets */

function makeSolidPng(width, height, rgb) {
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
  ihdr[9] = 2; // truecolor
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const at = row + 1 + x * 3;
      raw[at] = rgb[0];
      raw[at + 1] = rgb[1];
      raw[at + 2] = rgb[2];
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/* 可控图片 HTTP Mock：SSRF 守卫应在拨号前拦截 loopback，故命中数必须为 0。 */
const mockImageState = { hits: 0, server: null, port: null };
async function startImageMock() {
  const server = http.createServer((request, response) => {
    mockImageState.hits += 1;
    if (request.url === "/blocked.png") {
      const png = makeSolidPng(8, 8, [0x22, 0x88, 0x44]);
      response.writeHead(200, { "content-type": "image/png" });
      response.end(png);
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("missing");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  mockImageState.server = server;
  mockImageState.port = server.address().port;
}
async function stopImageMock() {
  const server = mockImageState.server;
  if (!server) return;
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(() => resolve()));
  mockImageState.server = null;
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
        // 最近的「会裁剪横向溢出」祖先（scroll 容器 / hidden / clip）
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
            tabindex: el.getAttribute("tabindex"),
          });
        }
      }
    }
    return {
      documentOverflowPx: doc.scrollWidth - doc.clientWidth,
      rootOverflowPx: root ? Math.max(0, root.scrollWidth - root.clientWidth) : 0,
      offenders: offenders.slice(0, 5),
    };
  }, rootSelector);
}

async function activeTestId(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return null;
    return el.getAttribute("data-testid") ?? el.tagName.toLowerCase();
  });
}

/* ------------------------------------------------------------- KDoc builder */

const text = (value, marks) => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});
const paragraph = (id, value, marks, attrs) => ({
  type: "paragraph",
  id,
  ...(attrs ? { attrs } : {}),
  content: value ? [text(value, marks)] : [],
});
const richParagraph = (id, nodes) => ({ type: "paragraph", id, content: nodes });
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
const bulletList = (id, ...items) => ({
  type: "bulletList",
  id,
  content: items.map((item, index) => ({
    type: "listItem",
    id: `${id}-li${index + 1}`,
    content: [typeof item === "string" ? paragraph(`${id}-p${index + 1}`, item) : item],
  })),
});
const orderedList = (id, ...items) => ({
  type: "orderedList",
  id,
  attrs: { start: 1 },
  content: items.map((item, index) => ({
    type: "listItem",
    id: `${id}-li${index + 1}`,
    content: [typeof item === "string" ? paragraph(`${id}-p${index + 1}`, item) : item],
  })),
});
const imageNode = (id, assetId, altText, width) => ({
  type: "image",
  id,
  attrs: { assetId, altText, ...(width ? { width } : {}) },
});
const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});

let cellSeq = 0;
const resetCellIds = () => {
  cellSeq = 0;
};
const cell = (value, header = false, attrs = {}) => {
  const seq = ++cellSeq;
  return {
    type: header ? "tableHeader" : "tableCell",
    id: `tc${seq}`,
    ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
    content: [paragraph(`tcp${seq}`, value)],
  };
};
const row = (id, cells) => ({ type: "tableRow", id, content: cells });
const table = (id, ...rows) => ({ type: "table", id, content: rows });

const flatten = (node, out = []) => {
  out.push(node);
  for (const child of node?.content ?? []) flatten(child, out);
  return out;
};
const textOf = (node) => {
  if (typeof node?.text === "string") return node.text;
  return (node?.content ?? []).map(textOf).join("");
};
const countBlocks = (body, type) =>
  flatten(body).filter((node) => node.type === type).length;
const collectDocumentLinks = (body) =>
  flatten(body).flatMap((node) =>
    (node.marks ?? [])
      .filter((mark) => mark.type === "documentLink")
      .map((mark) => ({ text: node.text, attrs: mark.attrs })),
  );
const warningCodes = (warnings) => (warnings ?? []).map((warning) => warning.code);

/* --------------------------------------------------------------- seeding */

/** 场景内「种子」写入计数：S9 用它把零写入断言精确到「导入以外的写入」。 */
let seededRevisions = 0;
let seededDecisions = 0;

let adminCookie;
let editorCookie;
let reviewerCookie;
let viewerCookie;
const adminUserId = "p2t113-admin";
const editorUserId = "p2t113-editor";
const reviewerUserId = "p2t113-reviewer";
const viewerUserId = "p2t113-viewer";

async function createAsset(name, defaultAltText, bytes, mediaType = "image/png") {
  const created = await ok(adminCookie, "POST", `/projects/${projectId}/assets`, {
    name,
    mediaType,
    content: bytes.toString("base64"),
    defaultAltText,
    validation: "adminMedia",
  });
  return created.body.assetId;
}

async function createAssetFolder(name) {
  const created = await ok(
    adminCookie,
    "POST",
    `/projects/${projectId}/asset-folders`,
    { name },
  );
  return created.body.assetFolderId;
}

async function assetFolderSummary(assetFolderId) {
  const list = await ok(adminCookie, "GET", `/projects/${projectId}/asset-folders`);
  return (list.body.items ?? []).find(
    (folder) => folder.assetFolderId === assetFolderId,
  );
}

async function createDocument(title, body, parentNodeId = null, spaceId = spaceMainId) {
  const created = await ok(adminCookie, "POST", `/spaces/${spaceId}/documents`, {
    locale: "zh-CN",
    title,
    audience: "Internal",
    body,
    ...(parentNodeId ? { parentNodeId } : {}),
  });
  return created.body.documentId;
}

const documentDraft = async (documentId, locale = "zh-CN") =>
  (await ok(adminCookie, "GET", `/documents/${documentId}/draft?locale=${locale}`))
    .body;

async function saveDocumentDraft(documentId, draft, body, title, cookie = adminCookie) {
  const current = await api(
    cookie,
    "GET",
    `/documents/${documentId}/draft?locale=zh-CN`,
  );
  return ok(
    cookie,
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
) {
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

/** 创建并（可选）批准一个文档；返回 documentId、冻结修订号与最终草稿。 */
async function seedDocument({
  title,
  body,
  parentNodeId = null,
  approve = true,
  spaceId = spaceMainId,
  locale = "zh-CN",
  audience = "Internal",
}) {
  const created = await ok(adminCookie, "POST", `/spaces/${spaceId}/documents`, {
    locale,
    title,
    audience,
    body,
    ...(parentNodeId ? { parentNodeId } : {}),
  });
  const documentId = created.body.documentId;
  const revision = await freezeRevision(documentId, locale);
  seededRevisions += 1;
  if (approve) {
    await editorialAction(documentId, "submit", revision, null, locale);
    await editorialAction(documentId, "approve", revision, null, locale);
    seededDecisions += 2;
  }
  const draft = await documentDraft(documentId, locale);
  return { documentId, revision, draft };
}

async function spaceTree(spaceId) {
  const response = await ok(adminCookie, "GET", `/spaces/${spaceId}/tree`);
  return response.body.nodes ?? [];
}

/** 归一化树：(title, kind, parentTitle) 多集，用于源/目标对称比较。 */
function normalizeTree(nodes) {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const titleOf = (node) =>
    node.kind === "folder" ? (node.name ?? "") : (node.displayTitle ?? "");
  return nodes
    .map((node) => {
      const parent = node.parentNodeId ? byId.get(node.parentNodeId) : null;
      return `${node.kind === "folder" ? "F" : "D"}:${titleOf(node)}<-${parent ? titleOf(parent) : "(root)"}`;
    })
    .sort();
}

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

try {
  /* ------------------------------------------------- 隔离 PostgreSQL 与迁移 */

  const pgImage = (() => {
    const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
    const match = compose.match(/image:\s*(postgres@sha256:[0-9a-f]{64})/);
    assert(match, "deploy/compose.yaml must pin PostgreSQL by digest");
    return match[1];
  })();
  docker([
    "run",
    "-d",
    "--name",
    pgContainer,
    "--publish",
    "127.0.0.1::5432",
    "--env",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    pgImage,
  ]);
  pgPort = docker(["port", pgContainer, "5432/tcp"]).split(":").at(-1);
  await waitFor(
    "postgres ready",
    () => queryDb("postgres", "SELECT 1") === "1",
    90000,
  );
  createDb(stackDb);
  applySQL(stackDb, migrationSQL(migrations));
  const migrationCount = query("SELECT count(*) FROM schema_migrations");
  const tableCount = query(
    "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
  );
  assert.equal(migrationCount, "66", "迁移基线保持 66");
  assert.equal(tableCount, "133", "public 表基线保持 133");
  run.migrations = { applied: Number(migrationCount), tables: Number(tableCount) };
  markPass(`隔离 PostgreSQL 就绪：66 迁移 / 133 表（${stackDb}）`);

  /* -------------------------------------------------- RustFS + Meilisearch */

  storageState = await startObjectStorage(storageContainer);
  const s3BucketPath = `/${bucket}`;
  {
    const response = await s3Request({
      method: "PUT",
      canonicalPath: s3BucketPath,
    });
    assert.ok(
      response.status === 200 || response.status === 409,
      `ensure bucket: ${response.status}`,
    );
  }
  run.environment.rustfs = { container: storageContainer, bucket };

  const meiliImage = (() => {
    const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
    const match = compose.match(
      /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]{64})/,
    );
    assert(match, "deploy/compose.yaml must pin Meilisearch by digest");
    return match[1];
  })();
  const meiliKey = `p2t113-${crypto.randomBytes(8).toString("hex")}`;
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
    meiliImage,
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
    command("pnpm", ["-r", "--filter", "{./apps/admin-web}^...", "run", "build"]);
    command("pnpm", ["--dir", "apps/admin-web", "build"]);
  }
  assert.ok(
    fs.existsSync(path.join(consoleDist, "index.html")),
    "production admin-web build exists",
  );
  markPass("生产构建 apps/admin-web/dist 就绪（同源 /api 代理形态）");

  /* ------------------------------------------------------- worker 容器镜像 */

  const workerImage = "docfabric-worker:p2t113";
  const imageExists = (name) =>
    spawnSync("docker", ["image", "inspect", name], { stdio: "ignore" })
      .status === 0;
  const reuseImages = process.env.P2T113_REUSE_IMAGES === "1";
  let workerImageOk = false;
  try {
    if (reuseImages && imageExists(workerImage)) {
      workerImageOk = true;
      run.containers.workerBuildReused = true;
    } else {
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
        { timeout: 1800000 },
      );
      workerImageOk = true;
    }
  } catch (error) {
    run.containers.workerBuildError = String(error).slice(0, 2000);
  }
  run.containers = { ...run.containers, workerImage, workerBuildOk: workerImageOk };
  if (!workerImageOk) {
    markUnverified("backend.Dockerfile worker 目标构建", "docker build 失败");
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
  markPass("真实 Go Core Server 与 identity-bootstrap 编译完成（Go 1.25.5）");

  const corePort = await freePort();
  const consolePort = await freePort();
  coreBase = `http://127.0.0.1:${corePort}/api/v1`;
  consoleBase = `http://127.0.0.1:${consolePort}`;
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
    DOCFABRIC_S3_PREFIX: "p2t113/",
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: oidcKey,
    DOCFABRIC_CONSOLE_ORIGINS: consoleBase,
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_EXPORT_MAX_DOCUMENTS: "1000",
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
          "P2T113 导入验收组织",
          "--email",
          email,
          "--password",
          password,
        ],
        { cwd: path.join(root, "backend"), env: dbEnv },
      ),
    );
  bootstrap(adminUserId, "T113 Admin", adminEmail);
  bootstrap(editorUserId, "T113 Editor", editorEmail);
  bootstrap(reviewerUserId, "T113 Reviewer", reviewerEmail);
  bootstrap(viewerUserId, "T113 Viewer", viewerEmail);
  query(`
    UPDATE users SET must_change_password=false
     WHERE email IN (${literal(adminEmail)},${literal(editorEmail)},${literal(reviewerEmail)},${literal(viewerEmail)});
    UPDATE organization_memberships SET role='editor' WHERE user_id='${editorUserId}';
    UPDATE organization_memberships SET role='reviewer' WHERE user_id='${reviewerUserId}';
    UPDATE organization_memberships SET role='viewer' WHERE user_id='${viewerUserId}';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('${projectId}','${orgId}','导入验收项目','zh-CN','prj113-mv1'),
      ('${project2Id}','${orgId}','归档项目管理','zh-CN','prj113-mv2');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${projectId}','${adminUserId}','administrator'),
      ('${projectId}','${editorUserId}','editor'),
      ('${projectId}','${reviewerUserId}','reviewer'),
      ('${projectId}','${viewerUserId}','viewer'),
      ('${project2Id}','${adminUserId}','administrator'),
      ('${project2Id}','${editorUserId}','editor');
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug) VALUES
      ('${spaceMainId}','${projectId}','导入验收主空间','zh-CN','inherit','import-main'),
      ('${spaceRtSourceId}','${projectId}','往返源空间','zh-CN','inherit','roundtrip-source'),
      ('${spaceRtTargetId}','${projectId}','往返目标空间','zh-CN','inherit','roundtrip-target'),
      ('${spaceRtTarget2Id}','${projectId}','往返目标空间二','zh-CN','inherit','roundtrip-target-2'),
      ('${spacePdfId}','${projectId}','PDF 回归空间','zh-CN','inherit','pdf-regression'),
      ('${spaceSiteId}','${projectId}','站点发布空间','zh-CN','inherit','site-publish'),
      ('${spaceArchivedId}','${projectId}','归档空间','zh-CN','inherit','archived-space'),
      ('${space2Id}','${project2Id}','项目归档空间','zh-CN','inherit','project-archive-space');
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
    90000,
  );
  markPass(`真实 Go Core Server 就绪于 127.0.0.1:${corePort}`);

  if (workerImageOk) {
    docker([
      "run",
      "-d",
      "--name",
      workerContainer,
      "--network",
      "host",
      "--env",
      `PGHOST=127.0.0.1`,
      "--env",
      `PGPORT=${pgPort}`,
      "--env",
      `PGUSER=postgres`,
      "--env",
      `PGDATABASE=${stackDb}`,
      "--env",
      `PGSSLMODE=disable`,
      "--env",
      `AWS_ENDPOINT_URL_S3=${storageState.endpoint}`,
      "--env",
      `AWS_REGION=us-east-1`,
      "--env",
      `AWS_ACCESS_KEY_ID=${storageState.accessKey}`,
      "--env",
      `AWS_SECRET_ACCESS_KEY=${storageState.secretKey}`,
      "--env",
      `DOCFABRIC_S3_BUCKET=${bucket}`,
      "--env",
      `DOCFABRIC_S3_PREFIX=p2t113/`,
      "--env",
      `DOCFABRIC_MEILISEARCH_URL=${meiliBase}`,
      "--env",
      `DOCFABRIC_MEILISEARCH_API_KEY=${meiliKey}`,
      "--env",
      `DOCFABRIC_OIDC_SECRET_KEY=${oidcKey}`,
      "--env",
      `DOCFABRIC_WORKER_POLL_INTERVAL=200ms`,
      "--env",
      `DOCFABRIC_WORKER_TRANSFER_CONCURRENCY=2`,
      "--env",
      `DOCFABRIC_EXPORT_CLEANUP_INTERVAL=1s`,
      "--env",
      `DOCFABRIC_EXPORT_TIMEOUT=5m`,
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
      60000,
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
    markUnverified("真实 Worker 容器", "worker 镜像不可用，导入/导出异步链路未运行");
  }

  /* ------------------------------------------- 同源静态服务 + /api 代理 */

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
    response.writeHead(200, { "content-type": type, "cache-control": "no-store" });
    fs.createReadStream(file).pipe(response);
  });
  adminServer.listen(consolePort, "127.0.0.1");
  await once(adminServer, "listening");
  await waitFor(
    "admin console ready",
    async () => (await fetch(consoleBase)).ok,
    30000,
  );
  markPass(`生产 admin-web 同源托管于 ${consoleBase}`);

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

  await startImageMock();
  markPass(
    `可控图片 HTTP Mock 就绪于 127.0.0.1:${mockImageState.port}（SSRF 应在拨号前拦截，命中数须为 0）`,
  );

  /* ------------------------------------------------------------ 内容基线 */

  const rtImageBytes = makeSolidPng(40, 28, [0x1d, 0x4e, 0xd8]);
  const rtImage = await createAsset(
    "往返闭环配图.png",
    "往返闭环配图默认 AltText",
    rtImageBytes,
  );
  const docxImageBytes = makeSolidPng(36, 24, [0x0f, 0x76, 0x6e]);
  const docxImage = await createAsset(
    "Word 样例配图.png",
    "Word 样例配图",
    docxImageBytes,
  );
  const dedupFolderId = await createAssetFolder("批量导入素材");
  markPass("三个真实素材与一个目标素材目录就绪（Core → RustFS / PostgreSQL）");

  resetCellIds();
  const docxFixtureBody = kdoc(
    heading("wf-h1", 1, "Word 导入样例"),
    paragraph("wf-p1", "用于 Word 往返导入保真的正文段落。"),
    heading("wf-h2", 2, "二级章节"),
    heading("wf-h3", 3, "三级小节"),
    {
      type: "bulletList",
      id: "wf-bl",
      content: [
        {
          type: "listItem",
          id: "wf-bl-i1",
          content: [paragraph("wf-bl-p1", "一级列表项一")],
        },
        {
          type: "listItem",
          id: "wf-bl-i2",
          content: [
            paragraph("wf-bl-p2", "一级列表项二"),
            {
              type: "bulletList",
              id: "wf-bl-sub",
              content: [
                {
                  type: "listItem",
                  id: "wf-bl-si1",
                  content: [paragraph("wf-bl-sp1", "二级嵌套列表项")],
                },
              ],
            },
          ],
        },
      ],
    },
    orderedList("wf-ol", "有序步骤一", "有序步骤二"),
    {
      type: "table",
      id: "wf-table",
      content: [
        row("wf-tr1", [
          cell("合并表头（跨两列）", true, { colspan: 2, backgroundColor: "#DBEAFE" }),
          cell("状态", true, { backgroundColor: "#DBEAFE" }),
        ]),
        row("wf-tr2", [
          cell("纵向合并", false, { rowspan: 2, backgroundColor: "#F1F5F9" }),
          cell("单元格 A", false, { colwidth: [120] }),
          cell("启用", false, { backgroundColor: "#DCFCE7" }),
        ]),
        row("wf-tr3", [
          cell("单元格 B", false, { borderStyle: "dashed", borderColor: "#DC2626" }),
          cell("停用", false, { backgroundColor: "#FEE2E2" }),
        ]),
      ],
    },
    imageNode("wf-img", docxImage, "Word 样例配图", 200),
  );
  const docxSourceDocId = await createDocument("Word 导入样例", docxFixtureBody);
  markPass("Word 保真源文档就绪（Heading 1-3 / 多级列表 / 合并表格 / 内嵌图）");

  const pdfDocA = await seedDocument({
    spaceId: spacePdfId,
    title: "PDF 回归总览",
    body: kdoc(
      heading("pdfa-h1", 1, "PDF 回归总览"),
      richParagraph("pdfa-p1", [
        text("文内锚点："),
        text("跳转到文内锚点章节", [
          { type: "link", attrs: { href: "#pdfa-h2" } },
        ]),
      ]),
      heading("pdfa-h2", 2, "文内锚点章节"),
      paragraph("pdfa-p2", "跨文档链接目标在后续步骤回填（作者校验要求目标真实存在）。"),
    ),
  });
  const pdfDocB = await seedDocument({
    spaceId: spacePdfId,
    title: "PDF 回归附录",
    body: kdoc(
      heading("pdfb-h1", 1, "PDF 回归附录"),
      paragraph("pdfb-p1", "附录正文。"),
    ),
  });
  {
    // 回填真实跨文档链接目标。
    const draft = await documentDraft(pdfDocA.documentId);
    const body = kdoc(
      heading("pdfa-h1", 1, "PDF 回归总览"),
      richParagraph("pdfa-p1", [
        text("文内锚点："),
        text("跳转到文内锚点章节", [
          { type: "link", attrs: { href: "#pdfa-h2" } },
        ]),
      ]),
      heading("pdfa-h2", 2, "文内锚点章节"),
      richParagraph("pdfa-p2", [
        text("跨文档链接："),
        text("PDF 回归附录", [
          {
            type: "documentLink",
            attrs: {
              occurrenceId: "pdfa-occ-1",
              documentId: pdfDocB.documentId,
              blockId: "pdfb-h1",
            },
          },
        ]),
      ]),
    );
    await saveDocumentDraft(pdfDocA.documentId, draft, body, "PDF 回归总览");
    const rev = await freezeRevision(pdfDocA.documentId);
    seededRevisions += 1;
    await editorialAction(pdfDocA.documentId, "submit", rev, pdfDocA.revision);
    await editorialAction(pdfDocA.documentId, "approve", rev, pdfDocA.revision);
    seededDecisions += 2;
  }
  const pdfDocC = await seedDocument({
    spaceId: spacePdfId,
    locale: "en-US",
    title: "English PDF Regression",
    body: kdoc(
      heading("pdfc-h1", 1, "English PDF Regression"),
      richParagraph("pdfc-p1", [
        text("Internal anchor: "),
        text("jump to the appendix", [
          { type: "link", attrs: { href: "#pdfc-h2" } },
        ]),
      ]),
      heading("pdfc-h2", 2, "English Appendix"),
      paragraph("pdfc-p2", "English body paragraph for the PDF regression."),
    ),
  });
  markPass("PDF 回归空间：中英双语已批准文档 + 文内锚点 + 跨文档链接就绪");

  const mainBaselineDoc = await seedDocument({
    title: "发布基线文档",
    body: kdoc(
      heading("base-h1", 1, "发布基线文档"),
      paragraph("base-p1", "站点发布快照的已批准基线正文。"),
    ),
  });
  // 站点发布空间：公开站点要求来源文档 Audience=Public（非 Public 来源需管理员风险确认）。
  const siteDoc = await seedDocument({
    spaceId: spaceSiteId,
    audience: "Public",
    title: "站点发布基线",
    body: kdoc(
      heading("site-h1", 1, "站点发布基线"),
      paragraph("site-p1", "已激活 Publication 的公开来源正文。"),
    ),
  });
  markPass("主空间发布基线文档与站点发布空间（Public 来源）就绪");

  // 归档 Space 预置一篇已批准文档（归档冻结导入但保留内容）。
  await seedDocument({
    spaceId: spaceArchivedId,
    title: "归档空间文档",
    body: kdoc(paragraph("arch-p1", "归档空间内的文档。")),
  });
  await ok(adminCookie, "POST", `/spaces/${spaceArchivedId}/archive`, undefined);

  // 站点 + 发布快照 + 构建 + 激活（导入全程必须零变化）。
  const siteCreated = await ok(adminCookie, "POST", `/projects/${projectId}/sites`, {
    name: "导入验收站点",
    template: "help-center",
    ownerUserId: adminUserId,
  });
  const siteId = siteCreated.body.siteId;
  {
    const read = await ok(adminCookie, "GET", `/sites/${siteId}`);
    const draft = read.body.draft;
    draft.enabledLocales = ["zh-CN"];
    draft.missingLocalePolicy = "hide";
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
  const publicationCreated = await ok(
    adminCookie,
    "POST",
    `/sites/${siteId}/publications`,
    {},
  );
  const publicationId = publicationCreated.body.publicationId;
  const buildQueued = await ok(
    adminCookie,
    "POST",
    `/sites/${siteId}/publications/${publicationId}/builds`,
    { retryOf: null },
  );
  const buildId = buildQueued.body.buildId;
  const buildState = await waitFor(
    `publication build ${buildId}`,
    async () => {
      const detail = await ok(adminCookie, "GET", `/sites/${siteId}/builds/${buildId}`);
      if (detail.body.state === "failed") {
        throw new Error(`publication build failed: ${detail.body.state}`);
      }
      return detail.body.state === "succeeded" ? detail.body : null;
    },
    300000,
    400,
  );
  assert.equal(buildState.state, "succeeded");
  const activationComparison = await ok(
    adminCookie,
    "GET",
    `/sites/${siteId}/builds/${buildId}/activation`,
  );
  await ok(adminCookie, "POST", `/sites/${siteId}/builds/${buildId}/activation`, {
    confirmed: true,
    comparisonToken: activationComparison.body.comparisonToken,
  });
  const publicationRead = await ok(
    adminCookie,
    "GET",
    `/sites/${siteId}/publications/${publicationId}`,
  );
  const siteRead = await ok(adminCookie, "GET", `/sites/${siteId}`);
  assert.equal(siteRead.body.currentPublicationId, publicationId);
  const publicationBaseline = {
    siteId,
    publicationId,
    etag: publicationRead.etag,
    bodySha256: hash(publicationRead.raw),
    currentPublicationId: siteRead.body.currentPublicationId,
    activations: Number(
      query(`SELECT count(*) FROM publication_activations WHERE site_id='${siteId}'`),
    ),
    activationHeadVersion: query(
      `SELECT metadata_version FROM site_activation_heads WHERE site_id='${siteId}'`,
    ),
    approvedRevision: query(
      `SELECT approved_revision FROM document_variants WHERE document_id='${siteDoc.documentId}' AND locale='zh-CN'`,
    ),
  };
  run.publicationGuard = { baseline: publicationBaseline };
  markPass(
    `已激活 Publication 基线就绪（site ${siteId} / publication ${publicationId} / build ${buildId}）`,
  );

  const revisionsBaseline = Number(
    query(`SELECT count(*) FROM document_revisions`),
  );
  const decisionsBaseline = Number(
    query(`SELECT count(*) FROM document_editorial_decisions`),
  );
  // 基线已包含 setup 阶段的全部种子写入：计数从此刻起只统计场景内新增种子。
  seededRevisions = 0;
  seededDecisions = 0;
  markPass(
    `零写入基线：document_revisions=${revisionsBaseline} / document_editorial_decisions=${decisionsBaseline}`,
  );

  /* -------------------------------------------------------------- browser */

  browser = await chromium.launch({ headless: true });

  async function loginThroughUi(context, email) {
    const { page, errors } = await newPage(context, "login");
    await page.goto(`${consoleBase}/#/login`, { waitUntil: "domcontentloaded" });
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
  const navigate = async (page, url) => {
    await page.goto("about:blank");
    await page.goto(url, { waitUntil: "domcontentloaded" });
  };
  const spaceUrl = (spaceId) =>
    `${consoleBase}/#/projects/${projectId}/spaces/${spaceId}`;
  const editorUrl = (documentId, spaceId = spaceMainId, locale = "zh-CN") =>
    `${consoleBase}/#/projects/${projectId}/spaces/${spaceId}/docs/${documentId}?locale=${locale}`;

  /** 通过两步向导导入单篇文件；返回 step-2 快照。 */
  async function openWizard(page, spaceId) {
    await navigate(page, spaceUrl(spaceId));
    const opener = page.locator('[data-testid="space-import-btn"]');
    await opener.first().waitFor({ timeout: 40000 });
    await opener.first().click();
    await page
      .locator('[data-testid="import-space-step-1"]')
      .waitFor({ timeout: 20000 });
    return opener.first();
  }

  async function uploadInWizard(page, { name, mime, bytes }) {
    await page
      .locator('[data-testid="import-space-upload-input"]')
      .setInputFiles({ name, mimeType: mime, buffer: bytes });
    await page
      .locator('[data-testid="import-space-step-2"]')
      .waitFor({ timeout: 60000 });
  }

  const mdSingle = [
    "# 单篇导入验收",
    "",
    "正文段落包含行内公式 $a^2+b^2=c^2$ 与行内代码 `pnpm build`。",
    "",
    "$$",
    "\\int_0^1 x^2\\,dx = \\frac{1}{3}",
    "$$",
    "",
    "| 名称 | 状态 |",
    "| --- | --- |",
    "| 安装 | 完成 |",
    "| 发布 | 待定 |",
    "",
    "```bash",
    "pnpm db:migrate",
    "```",
    "",
    `![外链图](http://127.0.0.1:${mockImageState.port}/blocked.png)`,
    "",
    "外链图应安全降级为普通链接，不阻断导入。",
    "",
  ].join("\n");
  const mdSingleBytes = Buffer.from(mdSingle, "utf8");

  /* =============================================================== Scene 1 */
  await scene(
    { id: 1, title: "单篇 Markdown 两步预检导入（API + UI 向导 + 编辑器）" },
    async (entry) => {
      const docsBeforePreview = Number(
        query(`SELECT count(*) FROM documents WHERE space_id='${spaceMainId}'`),
      );
      const assetsBeforePreview = Number(
        query(`SELECT count(*) FROM assets WHERE project_id='${projectId}'`),
      );
      const preview = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/preview`,
        {},
        { file: { name: "单篇导入验收.md", mime: "text/markdown", bytes: mdSingleBytes } },
      );
      const pv = preview.body;
      assert.equal(pv.mode, "single", "单篇预检 mode=single");
      assert.equal(pv.format, "markdown");
      assert.equal(pv.suggestedTitle, "单篇导入验收");
      assert.equal(pv.sourceSha256, hash(mdSingleBytes), "sourceSha256 与上传字节一致");
      assert.equal(pv.byteSize, mdSingleBytes.length);
      const previewBlocks = flatten(pv.body);
      assert.ok(
        previewBlocks.some((node) => node.type === "inlineMath"),
        "预检正文含 inlineMath",
      );
      assert.ok(
        previewBlocks.some((node) => node.type === "mathBlock"),
        "预检正文含 mathBlock",
      );
      assert.ok(previewBlocks.some((node) => node.type === "table"), "预检正文含 table");
      assert.ok(
        previewBlocks.some((node) => node.type === "codeBlock"),
        "预检正文含 codeBlock",
      );
      assert.equal(pv.images.length, 1, "预检报告 1 张外链图");
      assert.equal(pv.images[0].kind, "external");
      // 预检零写入：预览前后文档数与素材数都不变。
      assert.equal(
        query(`SELECT count(*) FROM documents WHERE space_id='${spaceMainId}'`),
        String(docsBeforePreview),
        "单篇预检不得写库（文档数不变）",
      );
      assert.equal(
        query(`SELECT count(*) FROM assets WHERE project_id='${projectId}'`),
        String(assetsBeforePreview),
        "单篇预检不得上传素材",
      );

      const committed = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/commit`,
        {
          source: "single_file",
          locale: "zh-CN",
          audience: "Internal",
          title: "单篇 MD 导入验收",
          fileName: "单篇导入验收.md",
          sourceSha256: pv.sourceSha256,
        },
        { file: { name: "单篇导入验收.md", mime: "text/markdown", bytes: mdSingleBytes } },
      );
      assert.equal(committed.status, 201);
      const doc = committed.body;
      assert.equal(doc.title, "单篇 MD 导入验收");
      assert.equal(doc.locale, "zh-CN");
      assert.equal(doc.parentNodeId, null);
      assert.match(doc.workingCopyVersion ?? "", /^\S+$/);
      assert.match(
        committed.etag,
        new RegExp(`"?${doc.workingCopyVersion}"?`),
        "ETag 引用 workingCopyVersion",
      );
      const codes = warningCodes(doc.warnings);
      assert.ok(
        codes.includes("external_image_fetch_failed"),
        `外链图 SSRF 拦截应记 external_image_fetch_failed: ${JSON.stringify(codes)}`,
      );
      assert.equal(mockImageState.hits, 0, "SSRF 守卫必须在拨号前拦截 loopback");
      const draft = await documentDraft(doc.documentId);
      assert.equal(draft.approvedRevision ?? null, null, "导入只创建草稿");
      assert.equal(
        query(
          `SELECT count(*) FROM document_revisions WHERE document_id='${doc.documentId}'`,
        ),
        "0",
        "导入不得生成 Revision",
      );
      const draftBlocks = flatten(draft.body);
      assert.ok(
        draftBlocks.some(
          (node) =>
            node.type === "text" &&
            (node.marks ?? []).some(
              (mark) =>
                mark.type === "link" &&
                String(mark.attrs?.href ?? "").includes("/blocked.png"),
            ),
        ),
        "外链图降级为普通链接",
      );
      assert.ok(
        !draftBlocks.some((node) => node.type === "image"),
        "降级后不存在 image 节点",
      );
      markPass(
        `S1 API：预检→确认 201（${doc.documentId}），外链图 SSRF 降级不阻断、零 Revision`,
      );

      /* ---- UI 向导 ---- */
      const opener = await openWizard(adminPage, spaceMainId);
      await uploadInWizard(adminPage, {
        name: "单篇导入验收.md",
        mime: "text/markdown",
        bytes: mdSingleBytes,
      });
      await adminPage.locator('[data-testid="import-single-preview"]').waitFor();
      const suggested = await adminPage
        .locator('[data-testid="import-commit-title-input"]')
        .inputValue();
      assert.equal(suggested, "单篇导入验收", "向导默认标题=建议标题");
      await adminPage.fill(
        '[data-testid="import-commit-title-input"]',
        "单篇 MD 导入验收（UI）",
      );
      await adminPage.click('[data-testid="import-space-submit-btn"]');
      await adminPage
        .locator('[data-testid="import-space-done"]')
        .waitFor({ timeout: 60000 });
      const doneText = await adminPage
        .locator('[data-testid="import-space-done"]')
        .innerText();
      assert.match(doneText, /单篇 MD 导入验收（UI）/);
      await adminPage.click('[data-testid="import-space-jump-doc-btn"]');
      await adminPage.waitForFunction(
        () => {
          const el = document.querySelector("[data-kdoc-editor] .tiptap");
          return Boolean(el) && (el.textContent ?? "").includes("单篇导入验收");
        },
        undefined,
        { timeout: 60000 },
      );
      const editorText = await adminPage.locator("[data-kdoc-editor] .tiptap").innerText();
      assert.match(editorText, /单篇导入验收/, "编辑器打开导入了 MD 正文");
      assert.ok(
        (await adminPage.locator("[data-kdoc-editor] .tiptap table").count()) >= 1,
        "编辑器渲染导入的表格",
      );
      assert.ok(
        (await adminPage.locator("[data-kdoc-editor] .tiptap pre").count()) >= 1,
        "编辑器渲染代码块",
      );
      const uiDocId = /docs\/([^?]+)\?/.exec(adminPage.url())?.[1] ?? "";
      assert.ok(uiDocId, "跳转后 URL 应含新建文档 ID");
      const uiDraft = await documentDraft(uiDocId);
      assert.equal(uiDraft.title, "单篇 MD 导入验收（UI）", "跳转目标应为向导新建文档");
      entry.uiDocumentId = uiDocId;
      await shot(adminPage, "s1-editor-md-import");
      markPass(`S1 UI：两步向导 → 落库 → 编辑器打开（${uiDocId || "unknown"}）`);
      void opener;
    },
  );

  /* =============================================================== Scene 2 */
  await scene(
    { id: 2, title: "真实 .docx 单篇导入（Word 不受控元素 + 用户真实文档）" },
    async (entry) => {
      /* ---- 2a. 真实单篇导出 → 注入 Word 不受控元素 → 回导 ---- */
      const exported = await ok(
        adminCookie,
        "POST",
        `/documents/${docxSourceDocId}/export`,
        { format: "docx", locale: "zh-CN", source: "working_copy", revision: null },
      );
      assert.equal(
        exported.headers.get("content-type"),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      );
      const originalDocx = exported.buffer;
      const originalParts = unzipList(originalDocx);
      for (const part of [
        "[Content_Types].xml",
        "_rels/.rels",
        "word/document.xml",
        "word/styles.xml",
        "word/numbering.xml",
      ]) {
        assert.ok(originalParts.includes(part), `导出 docx 缺少 ${part}`);
      }
      const originalXml = unzipText(originalDocx, "word/document.xml");
      for (const marker of [
        "<w:tbl>",
        "gridSpan",
        "vMerge",
        "<w:numPr>",
        "<w:drawing>",
        'w:val="Heading1"',
        'w:val="Heading3"',
      ]) {
        assert.ok(originalXml.includes(marker), `导出 docx 正文应含 ${marker}`);
      }

      const injectedXml = originalXml.replace(
        "</w:body>",
        [
          '<w:p><w:ins w:id="901" w:author="DocFabric" w:date="2026-11-30T00:00:00Z"><w:r><w:t>修订插入文本</w:t></w:r></w:ins>',
          '<w:del w:id="902" w:author="DocFabric" w:date="2026-11-30T00:00:00Z"><w:r><w:delText>修订删除文本</w:delText></w:r></w:del></w:p>',
          '<w:p><w:r><w:pict xmlns:v="urn:schemas-microsoft-com:vml"><v:shape id="tb1" style="width:120pt;height:40pt"><v:textbox><w:txbxContent><w:p><w:r><w:t>文本框降级正文</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>',
          "</w:body>",
        ].join(""),
      );
      assert.notEqual(injectedXml, originalXml, "注入必须命中 </w:body>");
      const injectedEntries = readZipEntries(originalDocx).map((part) => ({
        name: part.name,
        data: unzipRead(originalDocx, part.name),
      }));
      const docXmlIndex = injectedEntries.findIndex(
        (part) => part.name === "word/document.xml",
      );
      injectedEntries[docXmlIndex] = {
        name: "word/document.xml",
        data: Buffer.from(injectedXml, "utf8"),
      };
      const ctIndex = injectedEntries.findIndex(
        (part) => part.name === "[Content_Types].xml",
      );
      injectedEntries[ctIndex] = {
        name: "[Content_Types].xml",
        data: Buffer.from(
          injectedEntries[ctIndex].data
            .toString("utf8")
            .replace(
              "</Types>",
              '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>',
            ),
          "utf8",
        ),
      };
      injectedEntries.push({
        name: "word/header1.xml",
        data: Buffer.from(
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>页眉：内部资料</w:t></w:r></w:p></w:hdr>',
          "utf8",
        ),
      });
      const injectedDocx = zipWrite(injectedEntries);

      const docxOpener = await openWizard(adminPage, spaceMainId);
      await uploadInWizard(adminPage, {
        name: "Word 导入样例（含不受控元素）.docx",
        mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        bytes: injectedDocx,
      });
      await adminPage.locator('[data-testid="import-single-preview"]').waitFor();
      const previewPanel = adminPage.locator(
        '[data-testid="import-single-preview-panel"]',
      );
      for (const code of [
        "header_footer_ignored",
        "text_box_flattened",
        "tracked_changes_flattened",
      ]) {
        assert.ok(
          (await previewPanel
            .locator(`[data-testid="import-single-preview-panel-warning-${code}"]`)
            .count()) >= 1,
          `docx 预检应展示 ${code} 降级告警`,
        );
      }
      assert.ok(
        (await adminPage
          .locator('[data-testid="import-single-preview-panel-images"]')
          .count()) >= 1,
        "docx 预检应展示内嵌图片引用",
      );
      await shot(adminPage, "s2-docx-preview-warnings");
      await adminPage.fill(
        '[data-testid="import-commit-title-input"]',
        "Word 不受控元素导入",
      );
      await adminPage.click('[data-testid="import-space-submit-btn"]');
      await adminPage
        .locator('[data-testid="import-space-done"]')
        .waitFor({ timeout: 60000 });
      await adminPage.click('[data-testid="import-space-jump-doc-btn"]');
      await adminPage.waitForFunction(
        () => {
          const el = document.querySelector("[data-kdoc-editor] .tiptap");
          return Boolean(el) && (el.textContent ?? "").includes("文本框降级正文");
        },
        undefined,
        { timeout: 60000 },
      );
      const docxEditor = adminPage.locator("[data-kdoc-editor] .tiptap");
      assert.match(await docxEditor.innerText(), /Word 导入样例/);
      assert.ok((await docxEditor.locator("h1").count()) >= 1, "编辑器渲染 Heading 1");
      assert.ok((await docxEditor.locator("h3").count()) >= 1, "编辑器渲染 Heading 3");
      assert.ok((await docxEditor.locator("table").count()) >= 1, "编辑器渲染合并表格");
      await adminPage
        .waitForFunction(
          () =>
            document.querySelectorAll("[data-kdoc-editor] .tiptap img").length >= 1,
          undefined,
          { timeout: 45000 },
        )
        .catch(() => {});
      assert.ok(
        (await docxEditor.locator(".kdoc-image img, img").count()) >= 1,
        "编辑器渲染内嵌图片",
      );
      const docxUiDocId = /docs\/([^?]+)\?/.exec(adminPage.url())?.[1] ?? "";
      assert.ok(docxUiDocId, "docx 跳转后 URL 应含新建文档 ID");
      const docxUiDraft = await documentDraft(docxUiDocId);
      assert.equal(docxUiDraft.title, "Word 不受控元素导入", "跳转目标应为向导新建文档");
      await shot(adminPage, "s2-editor-docx-import");

      const docxDraft = docxUiDraft;
      const docxRevisionCount = query(
        `SELECT count(*) FROM document_revisions WHERE document_id='${docxUiDocId}'`,
      );
      assert.equal(docxRevisionCount, "0", "docx 导入不生成 Revision");
      const docxBlocks = flatten(docxDraft.body);
      const headingLevels = docxBlocks
        .filter((node) => node.type === "heading")
        .map((node) => node.attrs?.level);
      for (const level of [1, 2, 3]) {
        assert.ok(headingLevels.includes(level), `回导后保留 Heading ${level}`);
      }
      assert.ok(
        docxBlocks.some((node) => node.type === "bulletList"),
        "回导后保留项目符号列表",
      );
      assert.ok(
        docxBlocks.some((node) => node.type === "orderedList"),
        "回导后保留有序列表",
      );
      const mergedCells = docxBlocks.filter(
        (node) =>
          (node.type === "tableCell" || node.type === "tableHeader") &&
          (Number(node.attrs?.colspan ?? 1) > 1 || Number(node.attrs?.rowspan ?? 1) > 1),
      );
      assert.ok(mergedCells.length >= 2, "回导后保留合并单元格（colspan/rowspan）");
      const imageNodes = docxBlocks.filter((node) => node.type === "image");
      assert.equal(imageNodes.length, 1, "回导后保留内嵌图片");
      assert.match(String(imageNodes[0].attrs?.assetId ?? ""), /^a_/);
      assert.equal(imageNodes[0].attrs?.altText, "Word 样例配图");
      const docxText = textOf(docxDraft.body);
      assert.match(docxText, /文本框降级正文/, "文本框内容平铺进入正文流");
      assert.match(docxText, /修订插入文本/, "修订插入内容被接受为正文");
      assert.ok(!docxText.includes("修订删除文本"), "修订删除内容不进入正文");
      markPass(
        "S2a UI：Word 不受控元素（页眉/文本框/修订追踪）预检告警 → 回导保真（Heading/多级列表/合并表格/内嵌图）",
      );
      void docxOpener;

      /* ---- 2b. 用户提供的真实 .docx（3.7MB 产研文档）---- */
      assert.ok(fs.existsSync(realDocxPath), `真实 docx 输入存在：${realDocxPath}`);
      const realDocxBytes = fs.readFileSync(realDocxPath);
      const realSha = hash(realDocxBytes);
      const realPreview = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/preview`,
        {},
        {
          file: {
            name: "产研实施方案.docx",
            mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            bytes: realDocxBytes,
          },
        },
      );
      assert.equal(realPreview.body.mode, "single");
      assert.equal(realPreview.body.format, "docx");
      assert.equal(realPreview.body.sourceSha256, realSha);
      assert.equal(realPreview.body.byteSize, realDocxBytes.length);
      assert.ok(realPreview.body.images.length >= 10, "真实 docx 预检应报告内嵌图片");
      assert.ok(
        warningCodes(realPreview.body.warnings).includes("header_footer_ignored"),
        "真实 docx 页眉页脚应被如实告警",
      );
      const assetsBefore = Number(
        query(`SELECT count(*) FROM assets WHERE project_id='${projectId}'`),
      );
      const realCommit = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/commit`,
        {
          source: "single_file",
          locale: "zh-CN",
          audience: "Internal",
          title: "产研实施方案（真实 Word）",
          fileName: "产研实施方案.docx",
          sourceSha256: realSha,
        },
        {
          file: {
            name: "产研实施方案.docx",
            mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            bytes: realDocxBytes,
          },
        },
      );
      assert.equal(realCommit.status, 201);
      const realDocId = realCommit.body.documentId;
      const realDraft = await documentDraft(realDocId);
      const realBlocks = flatten(realDraft.body);
      const realImages = realBlocks.filter(
        (node) =>
          node.type === "image" &&
          String(node.attrs?.assetId ?? "").startsWith("a_"),
      );
      assert.ok(realImages.length >= 10, "真实 docx 图片全部转存为素材引用");
      assert.ok(
        realBlocks.filter((node) => node.type === "table").length >= 5,
        "真实 docx 表格进入 KDoc",
      );
      const assetsAfter = Number(
        query(`SELECT count(*) FROM assets WHERE project_id='${projectId}'`),
      );
      assert.ok(
        assetsAfter - assetsBefore === realPreview.body.images.length,
        `首次导入应上传 ${realPreview.body.images.length} 个素材（${assetsBefore}→${assetsAfter}）`,
      );
      // 二次导入同图：SHA-256 去重，不产生新素材。
      const realPreview2 = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/preview`,
        {},
        {
          file: {
            name: "产研实施方案.docx",
            mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            bytes: realDocxBytes,
          },
        },
      );
      const realCommit2 = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/commit`,
        {
          source: "single_file",
          locale: "zh-CN",
          audience: "Internal",
          title: "产研实施方案（真实 Word 二次导入）",
          fileName: "产研实施方案.docx",
          sourceSha256: realPreview2.body.sourceSha256,
        },
        {
          file: {
            name: "产研实施方案.docx",
            mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            bytes: realDocxBytes,
          },
        },
      );
      assert.equal(realCommit2.status, 201);
      const dedupCodes = warningCodes(realCommit2.body.warnings);
      assert.ok(
        dedupCodes.includes("image_deduplicated"),
        `二次导入应记 image_deduplicated: ${JSON.stringify(dedupCodes)}`,
      );
      const assetsAfter2 = Number(
        query(`SELECT count(*) FROM assets WHERE project_id='${projectId}'`),
      );
      assert.equal(assetsAfter2, assetsAfter, "二次导入不新增素材（SHA-256 去重）");

      // 编辑器打开真实文档（抽检表格/图片/正文字符串）
      const realEditorPage = await newPage(adminContext, "real-docx-editor");
      await navigate(realEditorPage.page, editorUrl(realDocId));
      await realEditorPage.page
        .locator("[data-kdoc-editor] .tiptap")
        .waitFor({ timeout: 90000 });
      const realEditor = realEditorPage.page.locator("[data-kdoc-editor] .tiptap");
      const realEditorText = await realEditor.innerText();
      const firstTextNode = flatten(realDraft.body).find(
        (node) => node.type === "text" && (node.text ?? "").trim().length >= 8,
      );
      if (firstTextNode) {
        assert.ok(
          realEditorText.includes(firstTextNode.text.slice(0, 12)),
          "编辑器应渲染真实文档正文",
        );
      }
      assert.ok((await realEditor.locator("table").count()) >= 1, "真实文档表格渲染");
      await realEditorPage.page
        .waitForFunction(
          () =>
            document.querySelectorAll("[data-kdoc-editor] .tiptap img").length >= 1,
          undefined,
          { timeout: 45000 },
        )
        .catch(() => {});
      assert.ok(
        (await realEditor.locator(".kdoc-image img, img").count()) >= 1,
        "真实文档图片渲染",
      );
      await shot(realEditorPage.page, "s2-editor-real-docx");
      entry.realDocx = {
        path: realDocxPath,
        sha256: realSha,
        byteSize: realDocxBytes.length,
        images: realPreview.body.images.length,
        tables: realBlocks.filter((node) => node.type === "table").length,
        warnings: warningCodes(realPreview.body.warnings),
        documentId: realDocId,
        dedupWarning: dedupCodes.includes("image_deduplicated"),
      };
      run.artifacts.push({ scene: 2, ...entry.realDocx });
      markPass(
        `S2b API+UI：用户真实 Word（${(realDocxBytes.length / 1024 / 1024).toFixed(2)}MB / ${realPreview.body.images.length} 图 / ${entry.realDocx.tables} 表）导入、二次导入去重、编辑器打开`,
      );
    },
  );

  /* =============================================================== Scene 3 */
  await scene(
    { id: 3, title: "Space → Markdown ZIP → 新 Space 双向往返闭环" },
    async (entry) => {
      // 源空间：纯 Folder（含叶子文档）+ 目录类文档（带子文档与图片）+ 跨文档链接。
      const folder = await ok(adminCookie, "POST", `/spaces/${spaceRtSourceId}/folders`, {
        name: "手册目录",
        slug: "manual-toc",
      });
      const leafDoc = await seedDocument({
        spaceId: spaceRtSourceId,
        title: "入门指南",
        parentNodeId: folder.body.nodeId,
        body: kdoc(
          heading("leaf-h1", 1, "入门指南"),
          paragraph("leaf-p1", "纯文件夹下的叶子文档正文。"),
        ),
      });
      resetCellIds();
      const quickStart = await seedDocument({
        spaceId: spaceRtSourceId,
        title: "快速开始",
        body: kdoc(
          heading("qs-h1", 1, "快速开始"),
          paragraph("qs-p1", "目录类文档自身正文。"),
          heading("qs-h2", 2, "快速开始 · 子章节"),
          paragraph("qs-p2", "跨文档链接指向本小节。"),
        ),
      });
      const installDoc = await seedDocument({
        spaceId: spaceRtSourceId,
        title: "安装步骤",
        parentNodeId: quickStart.documentId,
        body: kdoc(
          heading("inst-h1", 1, "安装步骤"),
          paragraph("inst-p1", "子文档正文，含图片。"),
          imageNode("inst-img", rtImage, "往返闭环配图", 240),
        ),
      });
      const overviewDoc = await seedDocument({
        spaceId: spaceRtSourceId,
        title: "架构总览",
        body: kdoc(
          heading("ov-h1", 1, "架构总览"),
          richParagraph("ov-p1", [
            text("参见目录类文档："),
            text("快速开始", [
              {
                type: "documentLink",
                attrs: {
                  occurrenceId: "ov-occ-1",
                  documentId: quickStart.documentId,
                  blockId: "qs-h2",
                },
              },
            ]),
          ]),
        ),
      });
      markPass("往返源空间就绪：纯 Folder + 目录类文档（带子文档/图片）+ 跨文档链接");

      // 整库导出 Markdown ZIP
      const exportJob = await ok(
        adminCookie,
        "POST",
        `/spaces/${spaceRtSourceId}/export-jobs`,
        {
          format: "markdown_zip",
          locale: "zh-CN",
          contentMode: "approved",
          rootNodeId: null,
          pdfOptions: null,
        },
      );
      const exportDone = await pollJob(adminCookie, exportJob.body.jobId, 300000);
      assert.equal(exportDone.status, "succeeded", JSON.stringify(exportDone).slice(0, 600));
      const artifact = await api(
        adminCookie,
        "GET",
        `/transfer-jobs/${exportDone.jobId}/artifact`,
      );
      assert.equal(artifact.status, 200);
      assert.equal(artifact.headers.get("content-type"), "application/zip");
      const zipPath = path.join(temp, "roundtrip-source.zip");
      fs.writeFileSync(zipPath, artifact.buffer);
      const entries = unzipList(zipPath);
      for (const expected of [
        "快速开始/快速开始.md",
        "快速开始/安装步骤.md",
        "手册目录/入门指南.md",
        "架构总览.md",
      ]) {
        assert.ok(entries.includes(expected), `导出 ZIP 缺少 ${expected}: ${entries.join(",")}`);
      }
      assert.ok(
        entries.some((name) => /^assets\/.+\.png$/.test(name)),
        "导出 ZIP 应含 assets/ 图片",
      );

      // 全新目标 Space：两步向导导入
      const opener = await openWizard(adminPage, spaceRtTargetId);
      await uploadInWizard(adminPage, {
        name: "roundtrip-source.zip",
        mime: "application/zip",
        bytes: artifact.buffer,
      });
      await adminPage.locator('[data-testid="import-archive-preview"]').waitFor();
      await adminPage.locator('[data-testid="import-archive-tree"]').waitFor();
      assert.ok(
        (await adminPage.locator('[data-testid="import-tree-folded-快速开始"]').count()) >= 1,
        "目录树预览应标注「快速开始」为目录文档折叠",
      );
      const linkStatsText = await adminPage
        .locator('[data-testid="import-archive-link-stats"]')
        .innerText();
      assert.match(linkStatsText, /可重写 1/, `同包内链应解析 1 条：${linkStatsText}`);
      const previewText = await adminPage
        .locator('[data-testid="import-archive-preview"]')
        .innerText();
      assert.match(previewText, /待建文档\s*4\s*篇/s);
      assert.match(previewText, /引用图片\s*1\s*张/s);
      await shot(adminPage, "s3-archive-tree-preview");
      await adminPage.click('[data-testid="import-space-submit-btn"]');
      await adminPage
        .locator('[data-testid="transfer-jobs-drawer"]')
        .waitFor({ timeout: 30000 });
      const importJobId = await waitFor(
        "newest import_markdown_zip job",
        async () => {
          const list = await api(
            adminCookie,
            "GET",
            `/projects/${projectId}/transfer-jobs?direction=import&limit=5`,
          );
          if (list.status !== 200) return null;
          const job = (list.body.items ?? []).find(
            (item) => item.jobType === "import_markdown_zip",
          );
          return job?.jobId ?? null;
        },
        30000,
        300,
      );
      const importJob = await pollJob(adminCookie, importJobId, 300000);
      assert.equal(importJob.status, "succeeded", JSON.stringify(importJob).slice(0, 800));
      assert.ok(importJob.importResult, "导入任务应有 importResult");
      assert.equal(importJob.importResult.documentsCreated, 4);
      assert.equal(importJob.importResult.foldersCreated, 1);
      // 同项目内往返：源文档引用的素材内容已存在，导入按项目级 SHA-256 去重复用。
      assert.equal(
        importJob.importResult.assetsUploaded + (importJob.importResult.assetsReused ?? 0),
        1,
        "往返包内 1 张图片应落为一个素材（上传或复用）",
      );
      assert.equal(importJob.importResult.assetsReused, 1, "同项目往返应命中素材去重");
      assert.ok(
        warningCodes(importJob.importResult.warnings).includes("image_deduplicated"),
        `往返去重应记 image_deduplicated: ${JSON.stringify(importJob.importResult.warnings)}`,
      );
      assert.equal(importJob.importResult.linksResolved, 1);
      assert.equal(importJob.importResult.linksUnresolved ?? 0, 0);
      await adminPage
        .locator(`[data-testid="transfer-job-import-result-${importJobId}"]`)
        .waitFor({ timeout: 60000 });
      await shot(adminPage, "s3-import-result-drawer");

      // 树层级一致
      const sourceTree = normalizeTree(await spaceTree(spaceRtSourceId));
      const targetTree = normalizeTree(await spaceTree(spaceRtTargetId));
      assert.deepEqual(targetTree, sourceTree, "导入后目标空间树与源空间对称一致");

      // 同包 documentLink → 新 Space 新 documentId 且锚点可解析
      const targetNodes = await spaceTree(spaceRtTargetId);
      const targetByName = new Map(
        targetNodes
          .filter((node) => node.kind === "document")
          .map((node) => [node.displayTitle, node.documentId]),
      );
      const newQuickStartId = targetByName.get("快速开始");
      const newOverviewId = targetByName.get("架构总览");
      assert.ok(newQuickStartId && newOverviewId, "目标空间应含导入的目录类文档与总览");
      assert.notEqual(newQuickStartId, quickStart.documentId, "导入生成新 documentId");
      const overviewDraft = await documentDraft(newOverviewId);
      const links = collectDocumentLinks(overviewDraft.body);
      assert.equal(links.length, 1, "导入后应保留一条 documentLink");
      assert.equal(links[0].attrs.documentId, newQuickStartId, "链接指向新 Space 新 documentId");
      assert.equal(links[0].text, "快速开始", "链接文字保持作者文字");
      const quickDraft = await documentDraft(newQuickStartId);
      const quickHeadingIds = flatten(quickDraft.body)
        .filter((node) => node.type === "heading" && textOf(node).includes("子章节"))
        .map((node) => node.id);
      assert.ok(quickHeadingIds.length >= 1, "目标快速开始应含子章节标题");
      assert.ok(
        quickHeadingIds.includes(links[0].attrs.blockId),
        `documentLink blockId 应指向新文档真实块（${links[0].attrs.blockId} vs ${quickHeadingIds.join(",")}）`,
      );

      // 编辑器内浮层预览 + 打开目标（可跳转）
      const jumpPage = await newPage(adminContext, "roundtrip-jump");
      await navigate(jumpPage.page, editorUrl(newOverviewId, spaceRtTargetId));
      await jumpPage.page
        .locator("[data-kdoc-editor] .tiptap")
        .waitFor({ timeout: 60000 });
      const linkSpan = jumpPage.page.locator(
        `[data-kdoc-editor] .tiptap .kdoc-link[data-kdoc-document-id="${newQuickStartId}"]`,
      );
      await linkSpan.first().waitFor({ timeout: 30000 });
      assert.equal((await linkSpan.first().innerText()).trim(), "快速开始");
      await linkSpan.first().click();
      const popover = jumpPage.page.locator(".kdoc-link-popover");
      await popover.waitFor({ timeout: 30000 });
      await jumpPage.page.waitForFunction(
        () => {
          const card = document.querySelector(".kdoc-link-popover");
          return Boolean(card) && (card.textContent ?? "").includes("快速开始");
        },
        undefined,
        { timeout: 45000 },
      );
      assert.match(await popover.innerText(), /快速开始/, "浮层显示目标文档标题");
      await shot(jumpPage.page, "s3-link-popover");
      await popover.getByRole("button", { name: "打开目标" }).click();
      await jumpPage.page.waitForFunction(
        (documentId) => window.location.hash.includes(documentId),
        newQuickStartId,
        { timeout: 30000 },
      );
      markPass("S3 UI：documentLink 浮层预览 → 打开目标跳转到新文档");

      // 图片入目标素材库（内容 SHA-256 一致）
      const importedAssetRows = query(
        `SELECT count(*) FROM assets a JOIN asset_versions v ON v.asset_id=a.id
          WHERE a.project_id='${projectId}' AND v.sha256='${hash(rtImageBytes)}'`,
      );
      assert.equal(importedAssetRows, "1", "图片按内容 SHA-256 精确入库一个素材");
      const installDraft = await documentDraft(targetByName.get("安装步骤"));
      const installImage = flatten(installDraft.body).find(
        (node) => node.type === "image",
      );
      assert.ok(installImage, "子文档保留图片节点");
      const installAssetSha = query(
        `SELECT v.sha256 FROM assets a JOIN asset_versions v ON v.asset_id=a.id
          WHERE a.id=${literal(installImage.attrs.assetId)} AND v.version=(SELECT max(version) FROM asset_versions WHERE asset_id=a.id)`,
      );
      assert.equal(installAssetSha, hash(rtImageBytes), "往返图片字节级一致");
      entry.roundtrip = {
        sourceSpace: spaceRtSourceId,
        targetSpace: spaceRtTargetId,
        entries: entries.length,
        documentsCreated: importJob.importResult.documentsCreated,
        foldersCreated: importJob.importResult.foldersCreated,
        linkTarget: newQuickStartId,
        assetSha256: installAssetSha,
        sourceDocs: {
          quickStart: quickStart.documentId,
          install: installDoc.documentId,
          overview: overviewDoc.documentId,
          leaf: leafDoc.documentId,
        },
      };
      run.artifacts.push({ scene: 3, zipEntries: entries.length, ...entry.roundtrip });
      void opener;
    },
  );

  /* =============================================================== Scene 4 */
  await scene(
    { id: 4, title: "图片去重/外链降级/恶意归档拦截/暂存过期 410" },
    async (entry) => {
      const zipPath = path.join(temp, "roundtrip-source.zip");
      const zipBytes = fs.readFileSync(zipPath);
      const assetsBefore = Number(
        query(`SELECT count(*) FROM assets WHERE project_id='${projectId}'`),
      );

      // 4a-1 指定素材目录的新图片 ZIP：上传图片落入目标素材目录
      const freshImageBytes = makeSolidPng(30, 20, [0x7c, 0x3a, 0xed]);
      const folderZip = zipWrite([
        {
          name: "目录素材样例.md",
          data: [
            "# 目录素材样例",
            "",
            "![目录素材图](./assets/folder-image.png)",
            "",
          ].join("\n"),
        },
        { name: "assets/folder-image.png", data: freshImageBytes },
      ]);
      const folderPreview = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceRtTarget2Id}/import/preview`,
        {},
        { file: { name: "folder-assets.zip", mime: "application/zip", bytes: folderZip } },
      );
      assert.equal(folderPreview.body.state, "ready");
      assert.equal(folderPreview.body.imageCount, 1);
      const folderCommit = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceRtTarget2Id}/import/commit`,
        {
          source: "archive_preview",
          locale: "zh-CN",
          audience: "Internal",
          previewJobId: folderPreview.body.previewJobId,
          assetFolderId: dedupFolderId,
        },
        {},
      );
      assert.equal(folderCommit.status, 202);
      const folderJob = await pollJob(adminCookie, folderCommit.body.jobId, 300000);
      assert.equal(folderJob.status, "succeeded", JSON.stringify(folderJob).slice(0, 800));
      assert.equal(folderJob.importResult.assetsUploaded, 1, "新图片应上传 1 个素材");
      const folderSummaryFresh = await assetFolderSummary(dedupFolderId);
      assert.equal(
        folderSummaryFresh.assetCount,
        1,
        "指定素材目录后新上传图片应落入该目录",
      );
      const folderAssetSha = query(
        `SELECT v.sha256 FROM assets a JOIN asset_versions v ON v.asset_id=a.id
          WHERE a.project_id='${projectId}' AND a.folder_id='${dedupFolderId}' AND v.sha256='${hash(freshImageBytes)}'`,
      );
      assert.equal(folderAssetSha, hash(freshImageBytes), "目录内素材内容 SHA-256 一致");
      markPass(
        `S4a-1 目标素材目录：新图片上传 1 个素材并落入目录（assetCount=${folderSummaryFresh.assetCount}，项目素材 ${assetsBefore}→${Number(
          query(`SELECT count(*) FROM assets WHERE project_id='${projectId}'`),
        )}）`,
      );

      // 4a-2 二次导入同一 ZIP → 项目级 SHA-256 去重，全部复用不新增素材
      const assetsBeforeDedup = Number(
        query(`SELECT count(*) FROM assets WHERE project_id='${projectId}'`),
      );
      const preview2 = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceRtTarget2Id}/import/preview`,
        {},
        { file: { name: "roundtrip-source.zip", mime: "application/zip", bytes: zipBytes } },
      );
      assert.equal(preview2.body.mode, "archive");
      assert.equal(preview2.body.state, "ready");
      const commit2 = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceRtTarget2Id}/import/commit`,
        {
          source: "archive_preview",
          locale: "zh-CN",
          audience: "Internal",
          previewJobId: preview2.body.previewJobId,
          assetFolderId: dedupFolderId,
          importExternalImages: true,
        },
        {},
      );
      assert.equal(commit2.status, 202);
      const dedupJob = await pollJob(adminCookie, commit2.body.jobId, 300000);
      assert.equal(dedupJob.status, "succeeded", JSON.stringify(dedupJob).slice(0, 800));
      assert.equal(dedupJob.importResult.assetsUploaded, 0, "去重导入不应新上传素材");
      assert.equal(dedupJob.importResult.assetsReused, 1, "应复用 1 个既有素材");
      assert.ok(
        warningCodes(dedupJob.importResult.warnings).includes("image_deduplicated"),
        `去重导入应记 image_deduplicated: ${JSON.stringify(dedupJob.importResult.warnings)}`,
      );
      const assetsAfter = Number(
        query(`SELECT count(*) FROM assets WHERE project_id='${projectId}'`),
      );
      assert.equal(
        assetsAfter,
        assetsBeforeDedup,
        "去重导入不新增素材行（以去重导入前的即时基线为准）",
      );
      // 去重命中的复用素材 = 往返导入 #1 建立的内容 SHA-256 素材。
      const reusedAssetId = query(
        `SELECT a.id FROM assets a JOIN asset_versions v ON v.asset_id=a.id
          WHERE a.project_id='${projectId}' AND v.sha256='${hash(rtImageBytes)}' LIMIT 1`,
      );
      const dedupTargetNodes = await spaceTree(spaceRtTarget2Id);
      const dedupInstallNode = dedupTargetNodes.find(
        (node) => node.kind === "document" && node.displayTitle === "安装步骤",
      );
      assert.ok(dedupInstallNode, "去重导入后应存在安装步骤文档");
      const dedupInstallDraft = await documentDraft(dedupInstallNode.documentId);
      const dedupImage = flatten(dedupInstallDraft.body).find(
        (node) => node.type === "image",
      );
      assert.equal(
        dedupImage?.attrs?.assetId,
        reusedAssetId,
        "去重导入的图片应复用既有素材 ID",
      );
      entry.dedup = { reusedAssetId, assetsUploaded: dedupJob.importResult.assetsUploaded };
      markPass(
        `S4a-2 SHA-256 去重：assetsUploaded=0 / assetsReused=1 / image_deduplicated / 复用素材 ${reusedAssetId}`,
      );

      // 4b 外链抓图：SSRF/不可达降级不阻断（ZIP 内）
      const externalZip = zipWrite([
        {
          name: "index.md",
          data: [
            "# 外链降级样例",
            "",
            `![本机图片](http://127.0.0.1:${mockImageState.port}/blocked.png)`,
            "",
            "![元数据靶点](http://169.254.169.254/latest/meta-data/iam.png)",
            "",
            "![私网靶点](http://10.1.2.3/internal.png)",
            "",
          ].join("\n"),
        },
      ]);
      const hitsBefore = mockImageState.hits;
      const extPreview = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceRtTarget2Id}/import/preview`,
        {},
        { file: { name: "external-images.zip", mime: "application/zip", bytes: externalZip } },
      );
      assert.equal(extPreview.body.state, "ready");
      assert.equal(extPreview.body.imageCount, 3, "预检应统计 3 张外链图");
      const extCommit = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceRtTarget2Id}/import/commit`,
        {
          source: "archive_preview",
          locale: "zh-CN",
          audience: "Internal",
          previewJobId: extPreview.body.previewJobId,
          importExternalImages: true,
        },
        {},
      );
      assert.equal(extCommit.status, 202);
      const extJob = await pollJob(adminCookie, extCommit.body.jobId, 300000);
      assert.equal(extJob.status, "succeeded", "外链失败不得阻断导入");
      assert.equal(extJob.importResult.documentsCreated, 1);
      const extCodes = warningCodes(extJob.importResult.warnings);
      assert.ok(
        extCodes.filter((code) => code === "external_image_fetch_failed").length >= 3,
        `三张外链图都应记 external_image_fetch_failed: ${JSON.stringify(extCodes)}`,
      );
      assert.equal(
        mockImageState.hits,
        hitsBefore,
        "loopback 外链必须在拨号前被 SSRF 拦截（Mock 零命中）",
      );
      const extDocId = query(
        `SELECT document_id FROM space_nodes WHERE space_id='${spaceRtTarget2Id}' AND kind='document' ORDER BY created_at DESC LIMIT 1`,
      );
      const extDraft = await documentDraft(extDocId);
      assert.ok(
        !flatten(extDraft.body).some((node) => node.type === "image"),
        "外链降级后不应有 image 节点",
      );
      assert.ok(
        flatten(extDraft.body).some(
          (node) =>
            node.type === "text" &&
            (node.marks ?? []).some((mark) => mark.type === "link"),
        ),
        "外链应降级为普通链接",
      );
      markPass(
        "S4b 外链降级：SSRF 拦截（含 metadata/私网靶点）+ 抓取失败均不阻断导入并降级为链接",
      );

      // 4c 关闭抓图开关 → external_image_skipped
      const offPreview = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/preview`,
        {},
        {
          file: {
            name: "外链关闭开关.md",
            mime: "text/markdown",
            bytes: Buffer.from(
              `# 关闭抓图开关\n\n![外链图](http://127.0.0.1:${mockImageState.port}/blocked.png)\n`,
              "utf8",
            ),
          },
        },
      );
      const offCommit = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/commit`,
        {
          source: "single_file",
          locale: "zh-CN",
          audience: "Internal",
          title: "外链关闭开关导入",
          fileName: "外链关闭开关.md",
          sourceSha256: offPreview.body.sourceSha256,
          importExternalImages: false,
        },
        {
          file: {
            name: "外链关闭开关.md",
            mime: "text/markdown",
            bytes: Buffer.from(
              `# 关闭抓图开关\n\n![外链图](http://127.0.0.1:${mockImageState.port}/blocked.png)\n`,
              "utf8",
            ),
          },
        },
      );
      assert.equal(offCommit.status, 201);
      assert.ok(
        warningCodes(offCommit.body.warnings).includes("external_image_skipped"),
        `关闭开关应记 external_image_skipped: ${JSON.stringify(offCommit.body.warnings)}`,
      );
      markPass("S4c 关闭抓图开关：external_image_skipped 降级为链接、导入成功");

      // 4d 11 层超深 ZIP：预检 blocked 且不可提交
      const deepEntries = [];
      let deepPath = "";
      for (let level = 1; level <= 11; level += 1) {
        deepPath = deepPath ? `${deepPath}/l${level}` : `l${level}`;
      }
      deepEntries.push({ name: `${deepPath}/deep.md`, data: "# 超深文档\n\n正文。\n" });
      const deepZip = zipWrite(deepEntries);
      const deepPreview = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/preview`,
        {},
        { file: { name: "deep.zip", mime: "application/zip", bytes: deepZip } },
      );
      assert.equal(deepPreview.body.state, "blocked", "11 层超深 ZIP 应预检阻断");
      assert.equal(deepPreview.body.previewJobId, null);
      assert.equal(deepPreview.body.expiresAt, null);
      assert.ok(
        deepPreview.body.blockingErrors.some(
          (error) => error.code === "IMPORT_TREE_DEPTH_EXCEEDED",
        ),
        `阻断码应为 IMPORT_TREE_DEPTH_EXCEEDED: ${JSON.stringify(deepPreview.body.blockingErrors)}`,
      );
      const blockedCommit = await multipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/commit`,
        {
          source: "archive_preview",
          locale: "zh-CN",
          audience: "Internal",
          previewJobId: "trj_p2t113_blocked",
        },
        {},
      );
      assert.ok(
        [410, 422].includes(blockedCommit.status),
        `阻断包不可提交（${blockedCommit.status}）`,
      );
      // UI 侧：阻断态可见且提交按钮禁用
      await openWizard(adminPage, spaceMainId);
      await uploadInWizard(adminPage, {
        name: "deep.zip",
        mime: "application/zip",
        bytes: deepZip,
      });
      await adminPage
        .locator('[data-testid="import-blocking-errors"]')
        .waitFor({ timeout: 30000 });
      assert.ok(
        await adminPage.locator('[data-testid="import-space-submit-btn"]').isDisabled(),
        "阻断态提交按钮必须禁用",
      );
      await shot(adminPage, "s4-deep-zip-blocked");
      await adminPage.keyboard.press("Escape");
      await adminPage
        .locator('[data-testid="import-space-step-2"]')
        .waitFor({ state: "detached", timeout: 20000 });
      markPass("S4d 11 层超深 ZIP：预检 blocked + 提交禁用 + API 不可提交");

      // 4e 路径穿越 / 绝对路径 / 非法 ZIP
      const traversalZip = zipWrite([
        { name: "../evil.md", data: "# 逃逸\n" },
        { name: "good.md", data: "# 正常\n" },
      ]);
      const traversalPreview = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/preview`,
        {},
        { file: { name: "traversal.zip", mime: "application/zip", bytes: traversalZip } },
      );
      assert.equal(traversalPreview.body.state, "blocked", "路径穿越 ZIP 应预检阻断");
      assert.equal(traversalPreview.body.previewJobId, null);
      assert.ok(
        traversalPreview.body.blockingErrors.some(
          (error) => error.code === "IMPORT_ARCHIVE_UNSAFE",
        ),
        `阻断码应为 IMPORT_ARCHIVE_UNSAFE: ${JSON.stringify(traversalPreview.body.blockingErrors)}`,
      );
      const absoluteZip = zipWrite([{ name: "/abs/evil.md", data: "# 绝对路径\n" }]);
      const absolutePreview = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/preview`,
        {},
        { file: { name: "absolute.zip", mime: "application/zip", bytes: absoluteZip } },
      );
      assert.equal(absolutePreview.body.state, "blocked", "绝对路径 ZIP 应预检阻断");
      const garbage = await multipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/preview`,
        {},
        {
          file: {
            name: "garbage.zip",
            mime: "application/zip",
            bytes: Buffer.from("this is not a zip archive at all", "utf8"),
          },
        },
      );
      assert.equal(garbage.status, 422, "非法 ZIP 应 422");
      assert.equal(garbage.body.code, "IMPORT_UNSUPPORTED_FORMAT");
      markPass("S4e 路径穿越/绝对路径/非法 ZIP 全部预检拦截");

      // 4f ZIP 暂存包过期：commit 410 + UI 重传引导
      const expireReadyZip = zipWrite([
        { name: "expire/index.md", data: "# 过期样例\n\n正文。\n" },
      ]);
      const expireReady = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/preview`,
        {},
        { file: { name: "expire.zip", mime: "application/zip", bytes: expireReadyZip } },
      );
      assert.equal(expireReady.body.state, "ready");
      const expireJobId = expireReady.body.previewJobId;
      // 压缩时间：expires_at 必须 > created_at（表约束），把到期时刻压到当前。
      query(
        `UPDATE document_transfer_jobs SET expires_at = clock_timestamp() WHERE id='${expireJobId}'`,
      );
      const expiredJob = await waitFor(
        `expired preview job ${expireJobId}`,
        async () => {
          const detail = await api(adminCookie, "GET", `/transfer-jobs/${expireJobId}`);
          if (detail.status !== 200) return null;
          return ["failed", "expired", "cancelled"].includes(detail.body.status)
            ? detail.body
            : null;
        },
        120000,
        500,
      );
      const expiredCommit = await multipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/commit`,
        {
          source: "archive_preview",
          locale: "zh-CN",
          audience: "Internal",
          previewJobId: expireJobId,
        },
        {},
      );
      assert.equal(expiredCommit.status, 410, "过期暂存包 commit 应 410");
      assert.equal(expiredCommit.body.code, "IMPORT_PREVIEW_EXPIRED");

      // UI：再取一个新预检包 → 过期 → 提交 → 410 重传引导
      await openWizard(adminPage, spaceMainId);
      await uploadInWizard(adminPage, {
        name: "expire.zip",
        mime: "application/zip",
        bytes: expireReadyZip,
      });
      const uiPreviewJobId = await query(
        `SELECT id FROM document_transfer_jobs WHERE direction='import' AND status='pending_confirm' ORDER BY created_at DESC LIMIT 1`,
      );
      assert.ok(uiPreviewJobId, "UI 预检应产生 pending_confirm 任务");
      query(
        `UPDATE document_transfer_jobs SET expires_at = clock_timestamp() WHERE id='${uiPreviewJobId}'`,
      );
      await waitFor(
        `ui preview job expired ${uiPreviewJobId}`,
        async () => {
          const detail = await api(adminCookie, "GET", `/transfer-jobs/${uiPreviewJobId}`);
          return detail.status === 200 &&
            ["failed", "expired", "cancelled"].includes(detail.body.status)
            ? true
            : null;
        },
        120000,
        500,
      );
      await adminPage.click('[data-testid="import-space-submit-btn"]');
      await adminPage
        .locator('[data-testid="import-space-commit-error"]')
        .waitFor({ timeout: 30000 });
      const expireErrorText = await adminPage
        .locator('[data-testid="import-space-commit-error"]')
        .innerText();
      assert.ok(
        (await adminPage.locator('[data-testid="import-space-reupload-btn"]').count()) >= 1,
        `410 应提供重新上传引导：${expireErrorText}`,
      );
      await shot(adminPage, "s4-expired-reupload");
      await adminPage.click('[data-testid="import-space-reupload-btn"]');
      await adminPage
        .locator('[data-testid="import-space-step-1"]')
        .waitFor({ timeout: 20000 });
      await adminPage.keyboard.press("Escape");
      entry.expired = { jobId: expireJobId, status: expiredJob.status };
      markPass("S4f 暂存包过期：commit 410 + UI 重传引导回到上传步骤");
    },
  );

  /* =============================================================== Scene 5 */
  await scene(
    { id: 5, title: "覆盖草稿：KdocDiffView 三视图 + If-Match + 412 冲突保留恢复" },
    async (entry) => {
      const targetDoc = await seedDocument({
        title: "覆盖目标文档",
        body: kdoc(
          heading("ovt-h1", 1, "覆盖目标文档"),
          paragraph("ovt-p1", "覆盖目标原始正文 ORIGINAL-A。"),
        ),
      });
      const conflictDoc = await seedDocument({
        title: "覆盖冲突文档",
        body: kdoc(
          heading("ovc-h1", 1, "覆盖冲突文档"),
          paragraph("ovc-p1", "并发冲突原始正文 ORIGINAL-B。"),
        ),
      });
      const apiDoc = await seedDocument({
        title: "覆盖接口文档",
        body: kdoc(
          heading("ova-h1", 1, "覆盖接口文档"),
          paragraph("ova-p1", "接口覆盖原始正文 ORIGINAL-C。"),
        ),
      });
      const revisionsBefore = Number(
        query(
          `SELECT count(*) FROM document_revisions WHERE document_id IN
             ('${targetDoc.documentId}','${conflictDoc.documentId}','${apiDoc.documentId}')`,
        ),
      );
      const decisionsBefore = Number(
        query(`SELECT count(*) FROM document_editorial_decisions`),
      );
      const pubBefore = await ok(
        adminCookie,
        "GET",
        `/sites/${run.publicationGuard.baseline.siteId}/publications/${run.publicationGuard.baseline.publicationId}`,
      );

      /* ---- 5a API 覆盖：If-Match 语义 + revisionCreated=false ---- */
      const apiMd = Buffer.from(
        "# 覆盖接口文档\n\n接口覆盖后的新正文 MARKER-API。\n",
        "utf8",
      );
      const apiPreview = await okMultipart(
        adminCookie,
        "POST",
        `/documents/${apiDoc.documentId}/import/preview?locale=zh-CN`,
        {},
        { file: { name: "api-overwrite.md", mime: "text/markdown", bytes: apiMd } },
      );
      assert.equal(apiPreview.body.documentId, apiDoc.documentId);
      assert.equal(apiPreview.body.workingCopyVersion, apiDoc.draft.workingCopyVersion);
      assert.match(apiPreview.etag, /"/, "预检返回强 ETag 供 If-Match");
      const missingMatch = await multipart(
        adminCookie,
        "POST",
        `/documents/${apiDoc.documentId}/import/apply?locale=zh-CN`,
        { fileName: "api-overwrite.md", sourceSha256: apiPreview.body.sourceSha256 },
        { file: { name: "api-overwrite.md", mime: "text/markdown", bytes: apiMd } },
      );
      assert.equal(missingMatch.status, 428, "缺失 If-Match 应 428");
      const apiApply = await okMultipart(
        adminCookie,
        "POST",
        `/documents/${apiDoc.documentId}/import/apply?locale=zh-CN`,
        {
          fileName: "api-overwrite.md",
          sourceSha256: apiPreview.body.sourceSha256,
          importExternalImages: true,
        },
        { file: { name: "api-overwrite.md", mime: "text/markdown", bytes: apiMd } },
        { "If-Match": apiPreview.etag },
      );
      assert.equal(apiApply.body.revisionCreated, false, "覆盖不生成 Revision");
      assert.match(textOf(apiApply.body.workingCopy.body), /MARKER-API/);
      assert.equal(apiApply.body.workingCopy.title, "覆盖接口文档", "标题不被覆盖修改");
      const staleApply = await multipart(
        adminCookie,
        "POST",
        `/documents/${apiDoc.documentId}/import/apply?locale=zh-CN`,
        { fileName: "api-overwrite.md", sourceSha256: apiPreview.body.sourceSha256 },
        { file: { name: "api-overwrite.md", mime: "text/markdown", bytes: apiMd } },
        { "If-Match": apiPreview.etag },
      );
      assert.equal(staleApply.status, 412, "旧 ETag 再次覆盖应 412");
      const apiDraft = await documentDraft(apiDoc.documentId);
      assert.equal(apiDraft.approvedRevision, apiDoc.revision, "已批准版本不变");
      markPass("S5a API：预检强 ETag → 428/412 语义 → 应用只改草稿（revisionCreated=false）");

      /* ---- 5b UI 正常覆盖：三视图 + 应用 ---- */
      const mdA = Buffer.from(
        "# 覆盖目标文档\n\n导入覆盖后的新正文 MARKER-COVER-A。\n\n新增段落说明。\n",
        "utf8",
      );
      await navigate(adminPage, editorUrl(targetDoc.documentId));
      await adminPage.locator("[data-kdoc-editor] .tiptap").waitFor({ timeout: 60000 });
      await adminPage.click('[data-testid="editor-more-menu"]');
      await adminPage.click('[data-testid="editor-import-overwrite-item"]');
      await adminPage
        .locator('[data-testid="import-overwrite-step-1"]')
        .waitFor({ timeout: 20000 });
      await adminPage
        .locator('[data-testid="import-overwrite-upload-input"]')
        .setInputFiles({ name: "overwrite-a.md", mimeType: "text/markdown", buffer: mdA });
      await adminPage
        .locator('[data-testid="import-overwrite-step-2"]')
        .waitFor({ timeout: 60000 });
      const diffContainer = adminPage.locator(
        '[data-testid="import-overwrite-diff-container"]',
      );
      await diffContainer.waitFor({ timeout: 30000 });
      const views = { unified: null, split: null, source: null };
      for (const view of ["unified", "split", "source"]) {
        const tab = diffContainer.locator(`[data-diff-view-tab="${view}"]`);
        await tab.click();
        await adminPage.waitForTimeout(120);
        views[view] = await tab.getAttribute("aria-selected");
        assert.equal(views[view], "true", `${view} 视图切换应选中`);
        const containerText = await diffContainer.innerText();
        assert.match(containerText, /MARKER-COVER-A/, `${view} 视图应渲染导入内容`);
      }
      assert.ok(
        (await diffContainer.locator('[data-diff-stat="added"]').count()) >= 1,
        "差异统计应显示新增块",
      );
      await shot(adminPage, "s5-diff-three-views");
      await adminPage.click('[data-testid="import-overwrite-apply-btn"]');
      await adminPage
        .locator('[data-testid="import-overwrite-step-2"]')
        .waitFor({ state: "detached", timeout: 60000 });
      const coveredDraft = await documentDraft(targetDoc.documentId);
      assert.match(textOf(coveredDraft.body), /MARKER-COVER-A/, "草稿被导入正文替换");
      assert.equal(coveredDraft.approvedRevision, targetDoc.revision, "已批准版本不变");
      assert.equal(coveredDraft.title, "覆盖目标文档", "标题不变");
      markPass("S5b UI：融合/并排/源码三视图 → If-Match 应用只替换草稿正文");

      /* ---- 5c 412 并发冲突：ContentConflictDialog 保留与确认恢复 ---- */
      const mdB = Buffer.from(
        "# 覆盖冲突文档\n\n导入预览正文 MARKER-COVER-B。\n",
        "utf8",
      );
      await navigate(adminPage, editorUrl(conflictDoc.documentId));
      await adminPage.locator("[data-kdoc-editor] .tiptap").waitFor({ timeout: 60000 });
      await adminPage.click('[data-testid="editor-more-menu"]');
      await adminPage.click('[data-testid="editor-import-overwrite-item"]');
      await adminPage
        .locator('[data-testid="import-overwrite-step-1"]')
        .waitFor({ timeout: 20000 });
      await adminPage
        .locator('[data-testid="import-overwrite-upload-input"]')
        .setInputFiles({ name: "overwrite-b.md", mimeType: "text/markdown", buffer: mdB });
      await adminPage
        .locator('[data-testid="import-overwrite-step-2"]')
        .waitFor({ timeout: 60000 });
      // 并发修改：他人会话在预检之后保存了草稿。
      const concurrentDraft = await documentDraft(conflictDoc.documentId);
      await saveDocumentDraft(
        conflictDoc.documentId,
        concurrentDraft,
        kdoc(
          heading("ovc-h1", 1, "覆盖冲突文档"),
          paragraph("ovc-p2", "并发会话修改标记 CONCURRENT-MARKER。"),
        ),
        "覆盖冲突文档",
      );
      await adminPage.click('[data-testid="import-overwrite-apply-btn"]');
      await adminPage
        .locator(".comparison-grid")
        .waitFor({ timeout: 30000 });
      const dialogText = await adminPage.locator('[role="dialog"]').innerText();
      assert.match(dialogText, /并发冲突/, "应进入 ContentConflictDialog 冲突保留");
      assert.match(dialogText, /已保留/, "冲突对话框应声明本地与预览内容已保留");
      assert.match(
        dialogText,
        /待应用导入/,
        "冲突对话框应标明待应用的导入内容仍被保留",
      );
      const basisText = await adminPage.locator(".comparison-basis").innerText();
      assert.match(basisText, /批准基准/, `基准徽标应展示：${basisText}`);
      // 此刻服务器草稿仍是并发写入内容（没有被静默覆盖）
      const duringConflict = await documentDraft(conflictDoc.documentId);
      assert.match(textOf(duringConflict.body), /CONCURRENT-MARKER/);
      assert.ok(!textOf(duringConflict.body).includes("MARKER-COVER-B"));
      await shot(adminPage, "s5-412-conflict-dialog");
      await adminPage
        .getByRole("button", { name: "已核对，用本地内容替换服务器草稿" })
        .click();
      await adminPage
        .locator(".comparison-grid")
        .waitFor({ state: "detached", timeout: 30000 });
      const recovered = await documentDraft(conflictDoc.documentId);
      assert.match(
        textOf(recovered.body),
        /MARKER-COVER-B/,
        "确认恢复：显式以导入内容替换服务器草稿",
      );
      assert.equal(recovered.approvedRevision, conflictDoc.revision, "已批准版本不变");
      markPass("S5c UI：412 → 冲突保留 → 显式确认恢复（本地导入内容替换服务器草稿）");

      /* ---- 5d 不变量：零 Revision / 零决策 / Publication 零变化 ---- */
      const revisionsAfter = Number(
        query(
          `SELECT count(*) FROM document_revisions WHERE document_id IN
             ('${targetDoc.documentId}','${conflictDoc.documentId}','${apiDoc.documentId}')`,
        ),
      );
      assert.equal(revisionsAfter, revisionsBefore, "覆盖全程不新增 Revision");
      const decisionsAfter = Number(
        query(`SELECT count(*) FROM document_editorial_decisions`),
      );
      assert.equal(decisionsAfter, decisionsBefore, "覆盖全程不新增编辑决策");
      const pubAfter = await ok(
        adminCookie,
        "GET",
        `/sites/${run.publicationGuard.baseline.siteId}/publications/${run.publicationGuard.baseline.publicationId}`,
      );
      assert.equal(pubAfter.etag, pubBefore.etag, "覆盖后已激活 Publication 不变");
      entry.coverage = {
        threeViews: views,
        normalApply: true,
        conflictRecovered: true,
        revisionsAdded: revisionsAfter - revisionsBefore,
        decisionsAdded: decisionsAfter - decisionsBefore,
      };
      markPass("S5d 零写入不变量：覆盖不生成 Revision/决策，Publication 字节不变");
    },
  );

  /* =============================================================== Scene 6 */
  await scene(
    { id: 6, title: "权限/归档与检索联动：403/409、搜索命中、Publication 零变化" },
    async (entry) => {
      const probeDoc = await seedDocument({
        title: "权限探测文档",
        body: kdoc(
          heading("probe-h1", 1, "权限探测文档"),
          paragraph("probe-p1", "权限与覆盖入口探测正文。"),
        ),
      });
      const probeMd = Buffer.from("# 权限探测\n\n正文。\n", "utf8");
      const probeFiles = {
        file: { name: "probe.md", mime: "text/markdown", bytes: probeMd },
      };
      const probePreview = await okMultipart(
        adminCookie,
        "POST",
        `/spaces/${spaceMainId}/import/preview`,
        {},
        probeFiles,
      );

      /* ---- 6a Viewer / Reviewer 403（API） + UI 隐藏 ---- */
      for (const [role, cookie] of [
        ["viewer", viewerCookie],
        ["reviewer", reviewerCookie],
      ]) {
        const preview = await multipart(
          cookie,
          "POST",
          `/spaces/${spaceMainId}/import/preview`,
          {},
          probeFiles,
        );
        assert.equal(preview.status, 403, `${role} 空间导入预检 403`);
        const commit = await multipart(
          cookie,
          "POST",
          `/spaces/${spaceMainId}/import/commit`,
          {
            source: "single_file",
            locale: "zh-CN",
            audience: "Internal",
            title: `${role} 越权导入`,
            fileName: "probe.md",
            sourceSha256: probePreview.body.sourceSha256,
          },
          probeFiles,
        );
        assert.equal(commit.status, 403, `${role} 空间导入提交 403`);
        const docPreview = await multipart(
          cookie,
          "POST",
          `/documents/${probeDoc.documentId}/import/preview?locale=zh-CN`,
          {},
          probeFiles,
        );
        assert.equal(docPreview.status, 403, `${role} 文档覆盖预检 403`);
        const docApply = await multipart(
          cookie,
          "POST",
          `/documents/${probeDoc.documentId}/import/apply?locale=zh-CN`,
          { fileName: "probe.md", sourceSha256: probePreview.body.sourceSha256 },
          probeFiles,
          { "If-Match": '"p2t113-forbidden"' },
        );
        assert.equal(docApply.status, 403, `${role} 文档覆盖应用 403`);
      }
      const forbiddenPreview = await multipart(
        viewerCookie,
        "POST",
        `/spaces/${spaceMainId}/import/preview`,
        {},
        probeFiles,
      );
      assert.equal(forbiddenPreview.status, 403);
      assert.equal(
        query(
          `SELECT count(*) FROM documents d
             JOIN document_working_copies w ON w.document_id=d.id
            WHERE d.space_id='${spaceMainId}' AND w.title IN ('viewer 越权导入','reviewer 越权导入')`,
        ),
        "0",
        "越权导入零写入",
      );

      for (const [role, email] of [
        ["viewer", viewerEmail],
        ["reviewer", reviewerEmail],
      ]) {
        const context = await browser.newContext({
          viewport: { width: 1440, height: 900 },
        });
        const page = await loginThroughUi(context, email);
        await navigate(page, spaceUrl(spaceMainId));
        await page.locator('[data-testid="space-compact-header"]').waitFor({
          timeout: 40000,
        });
        await page.waitForTimeout(800);
        const hidden = await page.evaluate(() => ({
          importBtn: document.querySelectorAll('[data-testid="space-import-btn"]').length,
          treeImport: document.querySelectorAll('[data-testid^="tree-import-node-"]').length,
        }));
        assert.equal(hidden.importBtn, 0, `${role} 不显示空间导入入口`);
        assert.equal(hidden.treeImport, 0, `${role} 不显示目录树导入入口`);
        await navigate(page, `${consoleBase}/#/projects/${projectId}/documents`);
        await page
          .locator('[data-testid="doc-import-dropdown-btn"]')
          .waitFor({ state: "attached", timeout: 30000 })
          .catch(() => {});
        await page.waitForTimeout(500);
        assert.equal(
          await page.locator('[data-testid="doc-import-dropdown-btn"]').count(),
          0,
          `${role} 不显示文档台账导入入口`,
        );
        // 编辑器「导入覆盖草稿」对越权角色隐藏（只读打开时入口同样不得出现）
        await navigate(page, editorUrl(probeDoc.documentId));
        const editorLoaded = await page
          .locator("[data-kdoc-editor]")
          .waitFor({ timeout: 60000 })
          .then(() => true)
          .catch(() => false);
        const editorEntryCount = await page.evaluate(() =>
          document.querySelectorAll('[data-testid="editor-import-overwrite-item"]')
            .length,
        );
        assert.equal(editorEntryCount, 0, `${role} DOM 中不得存在「导入覆盖草稿」入口`);
        if (editorLoaded && (await page.locator('[data-testid="editor-more-menu"]').count()) > 0) {
          await page.locator('[data-testid="editor-more-menu"]').first().click();
          await page.waitForTimeout(200);
          assert.equal(
            await page.locator('[data-testid="editor-import-overwrite-item"]').count(),
            0,
            `${role} 不显示「导入覆盖草稿」菜单项`,
          );
          await page.keyboard.press("Escape");
        }
        entry[`${role}EditorReadable`] = editorLoaded;
        await context.close();
        markPass(`S6a ${role}：4 个导入端点 403 + 全部导入入口隐藏`);
      }

      /* ---- 6b 归档 Space / Project：409 + 入口禁用 ---- */
      for (const spaceId of [spaceArchivedId]) {
        const preview = await multipart(
          adminCookie,
          "POST",
          `/spaces/${spaceId}/import/preview`,
          {},
          probeFiles,
        );
        assert.equal(preview.status, 409, "归档 Space 导入预检 409");
        assert.equal(preview.body.code, "ARCHIVED");
        const commit = await multipart(
          adminCookie,
          "POST",
          `/spaces/${spaceId}/import/commit`,
          {
            source: "single_file",
            locale: "zh-CN",
            audience: "Internal",
            title: "归档越权导入",
            fileName: "probe.md",
            sourceSha256: probePreview.body.sourceSha256,
          },
          probeFiles,
        );
        assert.equal(commit.status, 409, "归档 Space 导入提交 409");
      }
      await ok(adminCookie, "POST", `/projects/${project2Id}/archive`, undefined);
      const archivedProjectPreview = await multipart(
        adminCookie,
        "POST",
        `/spaces/${space2Id}/import/preview`,
        {},
        probeFiles,
      );
      assert.equal(archivedProjectPreview.status, 409, "归档 Project 导入预检 409");
      assert.equal(archivedProjectPreview.body.code, "ARCHIVED");

      for (const [label, spaceId, ownerProjectId, expectArchiveBadge] of [
        ["归档 Space", spaceArchivedId, projectId, true],
        ["归档 Project 空间", space2Id, project2Id, false],
      ]) {
        // 归档 Project 内的空间必须用其所属项目构造路由，否则权限请求会打到错误项目。
        await navigate(
          adminPage,
          `${consoleBase}/#/projects/${ownerProjectId}/spaces/${spaceId}`,
        );
        const btn = adminPage.locator('[data-testid="space-import-btn"]');
        await btn.first().waitFor({ timeout: 20000 }).catch(() => {});
        // 入口必须不可用：或渲染为 disabled（带归档原因），或完全隐藏。
        const count = await btn.count();
        if (count === 0) {
          if (expectArchiveBadge) {
            const bodyText = await adminPage.locator("body").innerText();
            assert.match(bodyText, /已归档/, "归档空间页面应渲染归档标识");
          }
          entry[`${label}Entry`] = "hidden";
          continue;
        }
        assert.ok(await btn.first().isDisabled(), `${label} 导入入口应禁用`);
        const title = await btn.first().getAttribute("title");
        assert.match(String(title), /归档/, `${label} 禁用原因应说明归档：${title}`);
        entry[`${label}Entry`] = "disabled";
      }
      markPass("S6b 归档 Space/Project：导入 409 ARCHIVED + UI 入口禁用并说明原因");

      /* ---- 6c 搜索/治理联动：命中新导入文档 + Publication 零变化 ---- */
      const searchTitle = "单篇 MD 导入验收（UI）";
      const searchHit = await waitFor(
        `admin search hits ${searchTitle}`,
        async () => {
          const result = await api(
            adminCookie,
            "GET",
            `/projects/${projectId}/search?q=${encodeURIComponent(searchTitle)}&kind=document&limit=10`,
          );
          if (result.status !== 200) return null;
          const hits = result.body.items ?? [];
          return hits.find((hit) => (hit.title ?? "").includes(searchTitle)) ?? null;
        },
        90000,
        1000,
      );
      assert.ok(searchHit.documentId, "搜索命中新导入文档");
      const searchPage = await newPage(adminContext, "admin-search");
      await navigate(
        searchPage.page,
        `${consoleBase}/#/projects/${projectId}/search?q=${encodeURIComponent(searchTitle)}`,
      );
      await searchPage.page.locator('[data-testid="project-search-view"]').waitFor({
        timeout: 40000,
      });
      await searchPage.page.locator('[data-testid="search-hit-card"]').first().waitFor({
        timeout: 40000,
      });
      assert.match(
        await searchPage.page.locator('[data-testid="search-hit-card"]').first().innerText(),
        /单篇 MD 导入验收/,
      );
      await shot(searchPage.page, "s6-admin-search-hit");

      const pubBaseline = run.publicationGuard.baseline;
      const pubNow = await ok(
        adminCookie,
        "GET",
        `/sites/${pubBaseline.siteId}/publications/${pubBaseline.publicationId}`,
      );
      const siteNow = await ok(adminCookie, "GET", `/sites/${pubBaseline.siteId}`);
      const activationsNow = Number(
        query(
          `SELECT count(*) FROM publication_activations WHERE site_id='${pubBaseline.siteId}'`,
        ),
      );
      const headVersionNow = query(
        `SELECT metadata_version FROM site_activation_heads WHERE site_id='${pubBaseline.siteId}'`,
      );
      assert.equal(pubNow.etag, pubBaseline.etag, "Publication ETag 不变");
      assert.equal(hash(pubNow.raw), pubBaseline.bodySha256, "Publication 字节不变");
      assert.equal(siteNow.body.currentPublicationId, pubBaseline.currentPublicationId);
      assert.equal(activationsNow, pubBaseline.activations, "激活记录数不变");
      assert.equal(headVersionNow, pubBaseline.activationHeadVersion, "激活头版本不变");
      run.publicationGuard.afterScene6 = {
        etag: pubNow.etag,
        bodySha256: hash(pubNow.raw),
        currentPublicationId: siteNow.body.currentPublicationId,
        activations: activationsNow,
      };
      entry.search = { title: searchTitle, documentId: searchHit.documentId };
      markPass(
        "S6c 导入后管理端搜索命中新文档；已激活 Publication（ETag/字节/激活头）零变化",
      );
    },
  );

  /* =============================================================== Scene 7 */
  await scene(
    { id: 7, title: "视口与无障碍矩阵（1440/390 × 明/暗）+ 键盘焦点" },
    async (entry) => {
      const overwriteDoc = await seedDocument({
        title: "无障碍覆盖文档",
        body: kdoc(
          heading("a11y-h1", 1, "无障碍覆盖文档"),
          paragraph("a11y-p1", "用于视口与无障碍矩阵的覆盖目标正文。"),
        ),
      });
      const viewports = [
        { name: "1440x900", width: 1440, height: 900 },
        { name: "390x844", width: 390, height: 844 },
      ];
      const themes = [
        { id: "pine", appearance: "light" },
        { id: "midnight", appearance: "dark" },
      ];
      const mdSmall = Buffer.from(
        "# 无障碍矩阵\n\n用于矩阵校验的导入正文 A11Y-MARKER。\n",
        "utf8",
      );
      const deepEntries = (() => {
        let deepPath = "";
        for (let level = 1; level <= 11; level += 1) {
          deepPath = deepPath ? `${deepPath}/l${level}` : `l${level}`;
        }
        return [{ name: `${deepPath}/deep.md`, data: "# 超深\n" }];
      })();
      const deepZip = zipWrite(deepEntries);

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
          }, theme.id);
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
            `matrix-${viewport.name}-${theme.id}`,
          );
          const row = {
            viewport: viewport.name,
            theme: theme.id,
            appearance: null,
            wizardSingle: null,
            wizardBlocked: null,
            overwrite: null,
            drawer: null,
            axe: {},
            focusRestored: {},
            escapeClosed: {},
            errors,
          };
          // 先入报告：任何断言失败也能保留该组合的溢出/axe 诊断现场。
          run.responsiveMatrix.push(row);
          await navigate(page, spaceUrl(spaceMainId));
          const anchor =
            viewport.width >= 1024
              ? '[data-testid="space-tree-panel"]'
              : '[data-testid="space-compact-header"]';
          await page.locator(anchor).waitFor({ timeout: 40000 });
          await page.waitForTimeout(900);
          row.appearance = await page.evaluate(() =>
            document.documentElement.getAttribute("data-console-appearance"),
          );
          assert.equal(
            row.appearance,
            theme.appearance,
            `${viewport.name}/${theme.id}: console appearance applied`,
          );

          // 1) 导入向导：单篇预检
          const opener = page.locator('[data-testid="space-import-btn"]').first();
          await opener.waitFor({ timeout: 30000 });
          await opener.click();
          await page
            .locator('[data-testid="import-space-step-1"]')
            .waitFor({ timeout: 20000 });
          await settleAnimations(page);
          row.wizardSingle = await overflowMetrics(
            page,
            '[data-testid="import-space-step-1"]',
          );
          assert.equal(
            row.wizardSingle.documentOverflowPx,
            0,
            `${viewport.name}/${theme.id} wizard step1 ${JSON.stringify(row.wizardSingle.offenders)}`,
          );
          row.axe.wizardStep1 = await axeZero(
            page,
            `${viewport.name}/${theme.id} 导入步骤 1`,
            '[role="dialog"]',
          );
          await page
            .locator('[data-testid="import-space-upload-input"]')
            .setInputFiles({ name: "a11y.md", mimeType: "text/markdown", buffer: mdSmall });
          await page
            .locator('[data-testid="import-space-step-2"]')
            .waitFor({ timeout: 60000 });
          await settleAnimations(page);
          row.wizardSingle.step2 = await overflowMetrics(
            page,
            '[data-testid="import-space-step-2"]',
          );
          assert.equal(
            row.wizardSingle.step2.rootOverflowPx,
            0,
            `${viewport.name}/${theme.id} wizard step2 ${JSON.stringify(row.wizardSingle.step2.offenders)}`,
          );
          row.axe.wizardStep2 = await axeZero(
            page,
            `${viewport.name}/${theme.id} 导入步骤 2`,
            '[role="dialog"]',
          );
          await page.keyboard.press("Escape");
          await page
            .locator('[data-testid="import-space-step-2"]')
            .waitFor({ state: "detached", timeout: 20000 });
          row.escapeClosed.wizard = true;
          row.focusRestored.wizard = await activeTestId(page);
          assert.equal(
            row.focusRestored.wizard,
            "space-import-btn",
            `${viewport.name}/${theme.id}: 向导 Escape 后焦点回到导入入口`,
          );

          // 2) 导入向导：阻断态（11 层超深）
          await opener.click();
          await page
            .locator('[data-testid="import-space-step-1"]')
            .waitFor({ timeout: 20000 });
          await page
            .locator('[data-testid="import-space-upload-input"]')
            .setInputFiles({ name: "deep.zip", mimeType: "application/zip", buffer: deepZip });
          await page
            .locator('[data-testid="import-blocking-errors"]')
            .waitFor({ timeout: 60000 });
          await settleAnimations(page);
          row.wizardBlocked = await overflowMetrics(
            page,
            '[data-testid="import-space-step-2"]',
          );
          assert.equal(
            row.wizardBlocked.rootOverflowPx,
            0,
            `${viewport.name}/${theme.id} blocked ${JSON.stringify(row.wizardBlocked.offenders)}`,
          );
          row.axe.wizardBlocked = await axeZero(
            page,
            `${viewport.name}/${theme.id} 阻断态`,
            '[role="dialog"]',
          );
          await page.keyboard.press("Escape");
          await page
            .locator('[data-testid="import-space-step-2"]')
            .waitFor({ state: "detached", timeout: 20000 });

          // 3) 覆盖弹窗（KdocDiffView）
          await navigate(page, editorUrl(overwriteDoc.documentId));
          await page.locator("[data-kdoc-editor] .tiptap").waitFor({ timeout: 60000 });
          await page.click('[data-testid="editor-more-menu"]');
          await page.click('[data-testid="editor-import-overwrite-item"]');
          await page
            .locator('[data-testid="import-overwrite-step-1"]')
            .waitFor({ timeout: 20000 });
          await page
            .locator('[data-testid="import-overwrite-upload-input"]')
            .setInputFiles({ name: "a11y.md", mimeType: "text/markdown", buffer: mdSmall });
          await page
            .locator('[data-testid="import-overwrite-step-2"]')
            .waitFor({ timeout: 60000 });
          await settleAnimations(page);
          row.overwrite = await overflowMetrics(
            page,
            '[data-testid="import-overwrite-step-2"]',
          );
          assert.equal(
            row.overwrite.rootOverflowPx,
            0,
            `${viewport.name}/${theme.id} overwrite ${JSON.stringify(row.overwrite.offenders)}`,
          );
          row.axe.overwrite = await axeZero(
            page,
            `${viewport.name}/${theme.id} 覆盖弹窗`,
            '[role="dialog"]',
          );
          assert.ok(
            (await page.locator('[data-testid="import-overwrite-diff-container"]').count()) >= 1,
          );
          await page.keyboard.press("Escape");
          await page
            .locator('[data-testid="import-overwrite-step-2"]')
            .waitFor({ state: "detached", timeout: 20000 });
          row.escapeClosed.overwrite = true;
          row.focusRestored.overwrite = await activeTestId(page);
          assert.equal(
            row.focusRestored.overwrite,
            "editor-more-menu",
            `${viewport.name}/${theme.id}: 覆盖弹窗 Escape 后焦点回到更多菜单`,
          );

          // 4) 任务抽屉
          const drawerButton = page.locator('[data-testid="topbar-transfer-jobs-btn"]');
          await drawerButton.click();
          await page
            .locator('[data-testid="transfer-jobs-drawer"]')
            .waitFor({ timeout: 20000 });
          await settleAnimations(page);
          row.drawer = await overflowMetrics(
            page,
            '[data-testid="transfer-jobs-drawer"]',
          );
          assert.equal(
            row.drawer.rootOverflowPx,
            0,
            `${viewport.name}/${theme.id} drawer ${JSON.stringify(row.drawer.offenders)}`,
          );
          row.axe.drawer = await axeZero(
            page,
            `${viewport.name}/${theme.id} 任务抽屉`,
            '[data-testid="transfer-jobs-drawer"]',
          );
          await page.keyboard.press("Escape");
          await page
            .locator('[data-testid="transfer-jobs-drawer"]')
            .waitFor({ state: "detached", timeout: 20000 });
          row.escapeClosed.drawer = true;
          row.focusRestored.drawer = await activeTestId(page);
          assert.equal(
            row.focusRestored.drawer,
            "topbar-transfer-jobs-btn",
            `${viewport.name}/${theme.id}: 抽屉 Escape 后焦点回到任务入口`,
          );
          await shot(page, `s7-${viewport.name}-${theme.id}`);
          assert.equal(errors.length, 0, `${viewport.name}/${theme.id}: 0 console/pageerror`);
          await context.close();
        }
      }
      entry.matrix = run.responsiveMatrix.map((row) => ({
        viewport: row.viewport,
        theme: row.theme,
        axe: row.axe,
      }));
      markPass("S7 4 组合 × 4 表面：0 横向溢出 / axe 0 / Escape 焦点恢复 / 0 pageerror");
    },
  );

  /* =============================================================== Scene 8 */
  await scene(
    { id: 8, title: "导出回归（P2-T114）：中英 PDF 目录/页脚 + 文内锚点内链" },
    async (entry) => {
      const pdfOptionsFor = (locale, title) => ({
        paperSize: "A4",
        includeCover: true,
        coverTitle: title,
        coverSubtitle: "P2-T113 联合验收",
        coverLogoAssetId: null,
        includeToc: true,
        tocDepth: 3,
        numberSections: true,
        headerText: null,
        footerText: null,
      });
      const exportBook = async (locale, title) => {
        const created = await ok(adminCookie, "POST", `/spaces/${spacePdfId}/export-jobs`, {
          format: "pdf",
          locale,
          contentMode: "approved",
          rootNodeId: null,
          pdfOptions: pdfOptionsFor(locale, title),
        });
        const job = await pollJob(adminCookie, created.body.jobId, 300000);
        assert.equal(job.status, "succeeded", JSON.stringify(job).slice(0, 800));
        const artifact = await api(
          adminCookie,
          "GET",
          `/transfer-jobs/${job.jobId}/artifact`,
        );
        assert.equal(artifact.status, 200);
        assert.equal(artifact.headers.get("content-type"), "application/pdf");
        assert.equal(artifact.buffer.subarray(0, 5).toString("ascii"), "%PDF-");
        const file = path.join(temp, `book-${locale}.pdf`);
        fs.writeFileSync(file, artifact.buffer);
        return { file, job, bytes: artifact.buffer.length };
      };

      const zh = await exportBook("zh-CN", "PDF 回归手册");
      const zhText = command("pdftotext", ["-layout", zh.file, "-"]);
      assert.match(zhText, /目录/, "中文整库 PDF 应含「目录」");
      assert.match(
        zhText,
        /第\s*\d+\s*页\s*\/\s*共\s*\d+\s*页/,
        "中文页脚应为「第 X 页 / 共 Y 页」（封面无页脚，首个页脚从第 2 页开始）",
      );
      assert.match(zhText, /PDF 回归总览/);
      assert.match(zhText, /PDF 回归附录/);
      const zhQdf = path.join(temp, "book-zh-qdf.pdf");
      command("qpdf", ["--qdf", "--object-streams=disable", zh.file, zhQdf]);
      const zhQdfText = fs.readFileSync(zhQdf, "latin1");
      const zhLinkCount = (zhQdfText.match(/\/Subtype\s*\/Link/g) ?? []).length;
      assert.ok(zhLinkCount >= 2, `中文整库 PDF 内部跳转链接应 ≥2（${zhLinkCount}）`);
      // 内部锚点 label 形如 blk-<documentId>-<blockId>（文档作用域前缀）。
      assert.match(
        zhQdfText,
        /blk-[A-Za-z0-9_-]+-pdfa-h2/,
        "文内 #blockId 锚点应映射为内部 blk-<docId>-<blockId> 目标",
      );
      assert.ok(zhQdfText.includes("doc-"), "跨文档链接应重写为内部 doc- 目标");
      const zhOutline = command("mutool", ["show", zh.file, "outline"]);
      const zhOutlineLines = zhOutline.split("\n").filter(Boolean);
      assert.ok(zhOutlineLines.length >= 2, `中文整库 PDF 书签树应 ≥2 条：${zhOutline.slice(0, 400)}`);
      assert.match(zhOutline, /PDF 回归总览/, "书签树应含文档标题");
      const zhFonts = command("pdffonts", [zh.file]);
      assert.match(zhFonts, /Noto\s*Sans\s*CJK/i, "中文字体栈应为 Noto Sans CJK");

      const en = await exportBook("en-US", "English Regression Handbook");
      const enText = command("pdftotext", ["-layout", en.file, "-"]);
      assert.match(enText, /Contents/, "英文整库 PDF 应含 Contents");
      assert.match(enText, /Page\s+\d+\s+of\s+\d+/, "英文页脚应为 Page X of Y");
      assert.ok(!/目录/.test(enText), "英文 PDF 不应泄露中文目录文案");
      assert.ok(!/第\s*\d+\s*页/.test(enText), "英文 PDF 不应泄露中文页脚文案");
      const enQdf = path.join(temp, "book-en-qdf.pdf");
      command("qpdf", ["--qdf", "--object-streams=disable", en.file, enQdf]);
      const enQdfText = fs.readFileSync(enQdf, "latin1");
      const enLinkCount = (enQdfText.match(/\/Subtype\s*\/Link/g) ?? []).length;
      assert.ok(enLinkCount >= 1, `英文整库 PDF 文内锚点链接应 ≥1（${enLinkCount}）`);
      assert.match(
        enQdfText,
        /blk-[A-Za-z0-9_-]+-pdfc-h2/,
        "英文文内 #blockId 锚点应映射内部目标",
      );
      entry.pdf = {
        zh: {
          bytes: zh.bytes,
          links: zhLinkCount,
          // 记录实际匹配到的页脚文案（注意 pdftotext 不含空格：第2页/共4页）。
          footer: (zhText.match(/第\s*\d+\s*页\s*\/\s*共\s*\d+\s*页/) ?? [])[0] ?? null,
        },
        en: {
          bytes: en.bytes,
          links: enLinkCount,
          footer: (enText.match(/Page\s+\d+\s+of\s+\d+/) ?? [])[0] ?? null,
        },
      };
      run.artifacts.push({ scene: 8, ...entry.pdf });
      markPass(
        `S8 中英整库 PDF：目录/页脚 locale 文案、文内锚点与跨文档内部跳转、Noto CJK（zh ${zh.bytes}B / en ${en.bytes}B）`,
      );
    },
  );

  /* =============================================================== Scene 9 */
  await scene({ id: 9, title: "零写入与零契约边界核对" }, async (entry) => {
    const revisionsNow = Number(query(`SELECT count(*) FROM document_revisions`));
    const decisionsNow = Number(
      query(`SELECT count(*) FROM document_editorial_decisions`),
    );
    assert.equal(
      revisionsNow,
      revisionsBaseline + seededRevisions,
      "导入全程不得新增 Revision（仅种子内容持有修订）",
    );
    assert.equal(
      decisionsNow,
      decisionsBaseline + seededDecisions,
      "导入全程不得新增编辑决策",
    );
    const contractVersion = command("node", [
      "-e",
      "const y=require('node:fs').readFileSync('api/openapi.yaml','utf8');const m=/^\\s*version:\\s*([0-9.]+)/m.exec(y);process.stdout.write(m?m[1]:'')",
    ]);
    assert.equal(contractVersion, "0.89.0", "OpenAPI 版本保持 0.89.0");
    const migrationsNow = query("SELECT count(*) FROM schema_migrations");
    assert.equal(migrationsNow, "66");
    const tablesNow = query(
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    );
    assert.equal(tablesNow, "133");

    const pubBaseline = run.publicationGuard.baseline;
    const pubFinal = await ok(
      adminCookie,
      "GET",
      `/sites/${pubBaseline.siteId}/publications/${pubBaseline.publicationId}`,
    );
    const siteFinal = await ok(adminCookie, "GET", `/sites/${pubBaseline.siteId}`);
    const activationsFinal = Number(
      query(
        `SELECT count(*) FROM publication_activations WHERE site_id='${pubBaseline.siteId}'`,
      ),
    );
    assert.equal(pubFinal.etag, pubBaseline.etag, "最终 Publication ETag 不变");
    assert.equal(hash(pubFinal.raw), pubBaseline.bodySha256, "最终 Publication 字节不变");
    assert.equal(siteFinal.body.currentPublicationId, pubBaseline.currentPublicationId);
    assert.equal(activationsFinal, pubBaseline.activations);
    const approvedFinal = query(
      `SELECT approved_revision FROM document_variants WHERE document_id='${siteDoc.documentId}' AND locale='zh-CN'`,
    );
    assert.equal(approvedFinal, pubBaseline.approvedRevision, "已批准版本不变");

    const jobStats = query(
      `SELECT direction || ':' || status || '=' || count(*) FROM document_transfer_jobs GROUP BY direction, status ORDER BY 1`,
    )
      .split("\n")
      .filter(Boolean);
    const importJobs = Number(
      query(`SELECT count(*) FROM document_transfer_jobs WHERE direction='import'`),
    );
    assert.ok(importJobs >= 6, `应存在多条导入任务：${importJobs}`);
    const documentsNow = Number(query(`SELECT count(*) FROM documents`));
    const assetsNow = Number(query(`SELECT count(*) FROM assets`));
    run.zeroWriteGuard = {
      revisions: revisionsNow,
      revisionsBaseline,
      editorialDecisions: decisionsNow,
      decisionsBaseline,
      openapiVersion: contractVersion,
      migrations: Number(migrationsNow),
      tables: Number(tablesNow),
      documents: documentsNow,
      assets: assetsNow,
      transferJobs: jobStats,
      publicationUnchanged: true,
    };
    markPass(
      "S9 零写入：导入不生成 Revision/决策；OpenAPI 0.89.0 / 迁移 66 / 133 表 / Publication 不变",
      run.zeroWriteGuard,
    );
    void entry;
  });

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
    task: "P2-T113",
    epic: "P2-E25",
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
      task: "P2-T113",
      epic: "P2-E25",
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
    await stopImageMock();
  } catch {}
  try {
    adminServer?.closeAllConnections?.();
    adminServer?.close();
    adminServer = null;
  } catch {}
  for (const state of children.reverse()) await stopProcess(state);
  for (const name of [workerContainer, meiliContainer, storageContainer, pgContainer]) {
    spawnSync("docker", ["rm", "--force", "--volumes", name], { stdio: "ignore" });
  }
}

/** 轮询 transfer job 直到终态（succeeded / failed / cancelled / expired）。 */
async function pollJob(cookie, jobId, timeoutMs = 240000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  const started = Date.now();
  while (Date.now() < deadline) {
    const response = await api(cookie, "GET", `/transfer-jobs/${jobId}`);
    if (response.status === 200) {
      last = response.body;
      if (["succeeded", "failed", "cancelled", "expired"].includes(last.status)) {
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
