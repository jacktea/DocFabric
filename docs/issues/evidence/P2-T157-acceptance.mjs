// @ts-nocheck
// P2-T157: P2-E33（DocFabric 原生无损包 .dfpkg）全闭环真实隔离栈联合验收
// + 0013→0014 存量升级演练 + CLI 往返 + Admin Web 原生包入口 E2E/a11y。
//
// 隔离真实栈（每轮独立创建、退出即清理）：
//   * 一次性 PostgreSQL 17.2（deploy/compose.yaml 锁定摘要）
//   * 一次性 RustFS（scripts/object-storage.mjs 锁定摘要）
//   * 一次性 Meilisearch v1.55（deploy/compose.yaml 锁定摘要）
//   * 真实 Go Core（内嵌生产构建 admin-web `/admin/`）
//   * 真实 Go Worker（原生包导出/导入任务执行器）
//   * Playwright Chromium + @axe-core/playwright
//   * 真实 docfabric CLI（纯 Go 标准库静态构建）
//
// 机读报告：docs/issues/evidence/P2-T157-report.json（多轮追加 runs[]）
// 截图（本地留存、不入库）：docs/issues/evidence/screenshots/P2-T157/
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
import { createKDocValidator } from "../../../scripts/kdoc-validator.mjs";

const root = process.cwd();
const tag = `docfabric-p2t157-${process.pid}`;
const pgContainer = `${tag}-pg`;
const storageContainer = `${tag}-storage`;
const meiliContainer = `${tag}-meili`;

const emptyDb = "p2t157_empty";
const upgradeDb = "p2t157_upgrade";
const stackDb = "p2t157_stack";
const bucket = "docfabric-p2t157";
const s3Prefix = "p2t157/";

const orgId = "org-p2t157";
const projectA = "prj-p2t157-a";
const projectB = "prj-p2t157-b";
const projectArch = "prj-p2t157-arch";

const spaceA = "spc-p2t157-a";
const spaceAux = "spc-p2t157-aux";
const spaceFault = "spc-p2t157-fault";
const spaceArch = "spc-p2t157-arch";
const spaceATarget = "spc-p2t157-a-target";
const spaceBExisting = "spc-p2t157-b-existing";
const spaceBSlugOccupied = "spc-p2t157-b-slug";

const folderGuides = "fld-p2t157-guides";
const folderDeep = "fld-p2t157-deep";
const folderEmpty = "fld-p2t157-empty";

const docFull = "doc-p2t157-full";
const docTarget = "doc-p2t157-target";
const docUnapproved = "doc-p2t157-draft";
const docSecret = "doc-p2t157-secret";
const docArch = "doc-p2t157-arch";
const docArchProj = "doc-p2t157-arch-proj";
const docAux = "doc-p2t157-aux";
const docDangling = "doc-p2t157-dangling";
const docEditorSnip = "doc-p2t157-editor-snip";
const docFault = "doc-p2t157-fault";
const docBMulti = "doc-b-p2t157-multi";
const docBCollideTarget = "doc-b-p2t157-collide-target";
const docBCli = "doc-b-p2t157-cli";
const docBUi = "doc-b-p2t157-ui";

const assetCover = "asset-p2t157-cover";
const assetImg = "asset-p2t157-img";
const assetPdf = "asset-p2t157-pdf";
const assetJson = "asset-p2t157-json";
const assetSnip = "asset-p2t157-snip";
const assetSecret = "asset-p2t157-secret";
const assetFault = "asset-p2t157-fault";

const drawingMain = "drw-p2t157-main";
const drawingSecret = "drw-p2t157-secret";

const snippetShared = "snip-p2t157-shared";
const snippetSecret = "snip-p2t157-secret";
const snippetUnique = "snip-p2t157-unique";

const adminUserId = "p2t157-admin";
const editorUserId = "p2t157-editor";
const reviewerUserId = "p2t157-reviewer";
const viewerUserId = "p2t157-viewer";
const outsiderUserId = "p2t157-outsider";

const adminEmail = "p2t157-admin@example.com";
const editorEmail = "p2t157-editor@example.com";
const reviewerEmail = "p2t157-reviewer@example.com";
const viewerEmail = "p2t157-viewer@example.com";
const outsiderEmail = "p2t157-outsider@example.com";
const password = "DocFabric-P2-T157-Pass!";
const adminApiToken = "p2t157-cli-token-" + "a".repeat(32);

const SECRET_DOC_MARKER = "SECRET_DOC_MARKER_P2T157";
const SECRET_ASSET_MARKER = "SECRET_ASSET_BYTES_P2T157";
const SECRET_SNIPPET_MARKER = "SECRET_SNIPPET_MARKER_P2T157";
const SECRET_DRAWING_MARKER = "SECRET_DRAWING_TEXT_MARKER_P2T157";
const FAULT_MARKER = "FAULT_ROLLBACK_MARKER_P2T157";
const FULL_MARKER = "P2E33_FULL_MARKER_ZQ";

const evidenceDir = path.resolve(root, "docs/issues/evidence");
const screenshotRoot = path.join(evidenceDir, "screenshots", "P2-T157");
const reportPath = path.join(evidenceDir, "P2-T157-report.json");
const buildCacheDir = path.join(os.tmpdir(), "docfabric-p2t157-bins");
fs.mkdirSync(screenshotRoot, { recursive: true });
fs.mkdirSync(buildCacheDir, { recursive: true });

const runLabel = process.env.P2T157_RUN_LABEL ?? null;
const freshReport = process.env.P2T157_FRESH === "1";
const skipBuild = process.env.P2T157_SKIP_BUILD === "1";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t157-"));
const migrations = loadMigrations();

const goBin = fs.existsSync("/Users/xiaogang/sdk/go1.25.5/bin/go")
  ? "/Users/xiaogang/sdk/go1.25.5/bin/go"
  : "go";
const goBinDir = goBin === "go" ? "" : path.dirname(goBin);
const basePathEnv = [
  goBinDir,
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
  migrations: {},
  upgrade: {},
  scenes: [],
  roundtrip: {},
  matrix: {},
  cli: {},
  ui: {},
  uiMatrix: [],
  checks: [],
  pageErrors: [],
  unverified: [],
};

const screenshotDir = path.join(
  screenshotRoot,
  runLabel ? `run-${runLabel}` : `run-${Date.now()}`,
);
fs.mkdirSync(screenshotDir, { recursive: true });

let currentSceneLabel = "setup";
const EXPECTED_ABSENCE_READS = [
  { status: 401, pattern: /\/auth\/session$/ },
  { status: 404, pattern: /\/organizations\/.+\/identity-provider$/ },
  { status: 403, pattern: /\/organizations\/.+\/identity-provider$/ },
  { status: 404, pattern: /\/assets\/.*$/ },
  { status: 404, pattern: /\/snippets\/.+\/draft(\?|$)/ },
  { status: 404, pattern: /\/faqs\/.+\/draft(\?|$)/ },
  { status: 404, pattern: /\/favicon\.ico$/ },
];
const statusOfConsoleText = (text) => {
  const match = /status of (\d{3})/.exec(text);
  return match ? Number(match[1]) : null;
};
const isExpectedAbsence = (status, url) =>
  EXPECTED_ABSENCE_READS.some(
    (entry) => entry.status === status && entry.pattern.test(url),
  );
const expectedAbsence = [];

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
const commandResult = (bin, args, options = {}) =>
  spawnSync(bin, args, {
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
const docker = (args, options = {}) => command("docker", args, options);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
const queryJSON = (sql) => JSON.parse(query(sql));
const applySQL = (spec, sql) =>
  command("docker", psqlArgs(spec), { input: sql });
const createDb = (name) =>
  docker(["exec", pgContainer, "createdb", "-U", "postgres", name]);
const trySQL = (spec, sql) =>
  spawnSync("docker", psqlArgs(spec), { input: sql, encoding: "utf8" });

const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
const jsonb = (value) => `${literal(JSON.stringify(value))}::jsonb`;
const nullable = (value) => (value === null || value === undefined ? "NULL" : value);

function sha256Hex(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

const runSync = (bin, args, options = {}) => command(bin, args, options);

/* ------------------------------------------------------------------- http */

let idempotency = 0;
async function api(cookie, method, route, body, extra = {}) {
  const headers = { ...extra };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && method !== "HEAD" && !headers["Idempotency-Key"]) {
    idempotency += 1;
    headers["Idempotency-Key"] =
      `p2t157-${String(idempotency).padStart(4, "0")}-${randomUUID()}`;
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

function multipartBody(fields, fileField, boundary) {
  const chunks = [];
  for (const [key, value] of Object.entries(fields)) {
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${item}\r\n`,
        ),
      );
    }
  }
  if (fileField) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${fileField.fieldName ?? "file"}"; filename="${fileField.fileName}"\r\nContent-Type: ${fileField.contentType}\r\n\r\n`,
      ),
      fileField.bytes,
      Buffer.from("\r\n"),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(chunks);
}

async function uploadApi(cookie, route, { fields = {}, file, extraHeaders = {} }) {
  const boundary = `----p2t157${crypto.randomBytes(8).toString("hex")}`;
  const headers = {
    ...extraHeaders,
    "Content-Type": `multipart/form-data; boundary=${boundary}`,
  };
  if (cookie) headers.Cookie = cookie;
  if (!headers["Idempotency-Key"]) {
    idempotency += 1;
    headers["Idempotency-Key"] =
      `p2t157-up-${String(idempotency).padStart(4, "0")}-${randomUUID()}`;
  }
  const response = await fetch(`${coreBase}${route}`, {
    method: "POST",
    headers,
    body: multipartBody(fields, file, boundary),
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

/* --------------------------------------------------------- ZIP / PNG / S3 */

function writeZipStore(entriesMap) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entriesMap)) {
    const nameBuf = Buffer.from(name, "utf8");
    const dataBuf = Buffer.isBuffer(content)
      ? content
      : Buffer.from(content, "utf8");
    const crc = zlib.crc32(dataBuf) >>> 0;
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(0, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(dataBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    localParts.push(lfh, nameBuf, dataBuf);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(0, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(dataBuf.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);
    centralParts.push(cdh, nameBuf);
    offset += 30 + nameBuf.length + dataBuf.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const count = Object.keys(entriesMap).length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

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
const readZipJson = (source, entry) => {
  const found = readZipEntries(source).get(entry);
  assert.ok(found, `zip entry not found: ${entry}`);
  return JSON.parse(found.bytes.toString("utf8"));
};
const zipEntriesObject = (source) => {
  const out = {};
  for (const [name, { bytes }] of readZipEntries(source)) out[name] = bytes;
  return out;
};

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

let s3SignedRequest;
const s3Path = (...segments) =>
  "/" +
  segments
    .flatMap((segment) => String(segment).split("/"))
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");

async function s3PutObject(key, bytes, contentType) {
  const response = await s3SignedRequest({
    method: "PUT",
    canonicalPath: s3Path(bucket, key),
    body: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes),
    contentType,
  });
  assert.ok(
    response.status >= 200 && response.status < 300,
    `S3 PUT ${key} -> ${response.status}: ${await response.text()}`,
  );
}
async function s3GetObject(key) {
  const response = await s3SignedRequest({
    method: "GET",
    canonicalPath: s3Path(bucket, key),
    body: Buffer.alloc(0),
    contentType: "application/octet-stream",
  });
  assert.equal(response.status, 200, `S3 GET ${key} -> ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}
async function s3ListKeys(prefix) {
  const keys = [];
  let continuation = "";
  while (true) {
    const params = [
      ["list-type", "2"],
      ["prefix", prefix],
      ["max-keys", "1000"],
      ...(continuation ? [["continuation-token", continuation]] : []),
    ]
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .sort()
      .join("&");
    const response = await s3SignedRequest({
      method: "GET",
      canonicalPath: s3Path(bucket),
      canonicalQuery: params,
      body: Buffer.alloc(0),
      contentType: "application/octet-stream",
    });
    const text = await response.text();
    assert.equal(response.status, 200, `S3 list ${prefix} -> ${response.status}: ${text.slice(0, 300)}`);
    const decode = (s) =>
      s
        .replaceAll("&amp;", "&")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&apos;", "'");
    for (const match of text.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) {
      keys.push(decode(match[1]));
    }
    if (!/<IsTruncated>true<\/IsTruncated>/.test(text)) break;
    const tokenMatch = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(
      text,
    );
    assert.ok(tokenMatch, "truncated S3 list missing continuation token");
    continuation = decode(tokenMatch[1]);
  }
  return keys.sort();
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
    if (consoleStatus !== null && isExpectedAbsence(consoleStatus, source)) {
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
    (v) => v.impact === "critical" || v.impact === "serious",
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
    critical: blocking.filter((v) => v.impact === "critical").length,
    serious: blocking.filter((v) => v.impact === "serious").length,
    all: results.violations.length,
  };
}

async function overflowMetrics(page) {
  return page.evaluate(() => ({
    documentOverflowPx:
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  }));
}

/* ------------------------------------------------------------- KDoc helpers */

const text = (value, marks) => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});
const paragraph = (id, content = [], attrs) => ({
  type: "paragraph",
  id,
  ...(attrs ? { attrs } : {}),
  content,
});
const heading = (id, level, content, attrs = {}) => ({
  type: "heading",
  id,
  attrs: { level, ...attrs },
  content,
});
const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});
const cell = (id, content, attrs) => ({
  type: "tableCell",
  id,
  ...(attrs ? { attrs } : {}),
  content,
});
const th = (id, content, attrs) => ({
  type: "tableHeader",
  id,
  ...(attrs ? { attrs } : {}),
  content,
});
const row = (id, cells) => ({
  type: "tableRow",
  id,
  content: cells,
});
const listItem = (id, content) => ({
  type: "listItem",
  id,
  content,
});
const bulletList = (id, items) => ({
  type: "bulletList",
  id,
  content: items,
});
const orderedList = (id, items, start = 1) => ({
  type: "orderedList",
  id,
  attrs: { start },
  content: items,
});
const taskList = (id, items) => ({
  type: "taskList",
  id,
  content: items,
});
const taskItem = (id, checked, content) => ({
  type: "taskItem",
  id,
  attrs: { checked },
  content,
});
const columnNode = (id, content, width) => ({
  type: "column",
  id,
  ...(width !== undefined ? { attrs: { width } } : {}),
  content,
});
const columnsNode = (id, cols, gap) => ({
  type: "columns",
  id,
  ...(gap !== undefined ? { attrs: { gap } } : {}),
  content: cols,
});

function buildAll23BlocksKDoc() {
  const mark = (type, attrs) => (attrs ? { type, attrs } : { type });
  const paraText = (id, value) =>
    paragraph(id, [text(value)]);
  return kdoc(
    heading("blk_heading_1", 1, [
      text("Title "),
      { type: "inlineMath", attrs: { latex: "E=mc^2" } },
    ], { align: "left", indent: 1, numbering: true, numberingStart: 3 }),
    paragraph(
      "blk_para_marks",
      [
        text("Styled", [
          mark("bold"),
          mark("italic"),
          mark("underline"),
          mark("strike"),
          mark("code"),
          mark("highlight", { color: "#FFEE00", opacity: 80 }),
          mark("textStyle", { color: "#112233", fontSize: 16 }),
        ]),
        { type: "hardBreak" },
        text("External", [
          mark("link", { href: "https://example.com/docs" }),
        ]),
        text(" "),
        text("InternalDoc", [
          mark("documentLink", {
            occurrenceId: "occ_101",
            documentId: docTarget,
            blockId: "blk_target_2",
          }),
        ]),
        text(" "),
        { type: "mention", attrs: { userId: adminUserId } },
        text(" " + FULL_MARKER),
      ],
      { align: "justify", indent: 2 },
    ),
    {
      type: "blockquote",
      id: "blk_quote_1",
      content: [paraText("blk_quote_para", "Quoted text")],
    },
    {
      type: "codeBlock",
      id: "blk_code_1",
      attrs: { language: "go", wrap: true },
      content: [{ type: "text", text: 'fmt.Println("ok")' }],
    },
    { type: "divider", id: "blk_div_1" },
    bulletList("blk_blist_1", [
      listItem("blk_bli_1", [paraText("blk_bli_p1", "Bullet item")]),
    ]),
    orderedList(
      "blk_olist_1",
      [listItem("blk_oli_1", [paraText("blk_oli_p1", "Ordered item")])],
      5,
    ),
    taskList("blk_tlist_1", [
      taskItem("blk_ti_1", true, [paraText("blk_ti_p1", "Task done")]),
    ]),
    {
      type: "image",
      id: "blk_img_1",
      attrs: {
        assetId: assetImg,
        altText: "Diagram",
        width: 640,
        height: 480,
        align: "center",
      },
    },
    {
      type: "attachment",
      id: "blk_att_pdf",
      attrs: { assetId: assetPdf },
    },
    {
      type: "attachment",
      id: "blk_att_json",
      attrs: { assetId: assetJson },
    },
    {
      type: "table",
      id: "blk_tbl_1",
      attrs: {
        borderStyle: "dashed",
        borderWidth: 2,
        borderColor: "#334455",
        borderOpacity: 75,
      },
      content: [
        row("blk_tr_1", [
          th("blk_th_1", [paraText("blk_th_p1", "Header")], {
            colspan: 2,
            colwidth: [120, 180],
            backgroundColor: "#F0F4F8",
            backgroundOpacity: 90,
            borderStyle: "solid",
            borderWidth: 1,
            borderColor: "#CCCCCC",
            borderOpacity: 100,
          }),
          th("blk_th_2", [paraText("blk_th_p2", "Rowspan Header")], {
            rowspan: 2,
            colwidth: [200],
          }),
        ]),
        row("blk_tr_2", [
          cell("blk_td_1", [paraText("blk_td_p1", "Cell A")], {
            colspan: 1,
            rowspan: 1,
            colwidth: [120],
            borderStyle: "dotted",
            borderWidth: 1,
            borderColor: "#112233",
            borderOpacity: 50,
          }),
          cell("blk_td_2", [paraText("blk_td_p2", "Cell B")], {
            colwidth: [180],
            backgroundColor: "#FAFAFA",
            backgroundOpacity: 80,
          }),
        ]),
        row("blk_tr_3", [
          cell("blk_td_3", [paraText("blk_td_p3", "Full width merged footer")], {
            colspan: 3,
            colwidth: [120, 180, 200],
          }),
        ]),
      ],
    },
    {
      type: "callout",
      id: "blk_callout_1",
      attrs: { kind: "tip" },
      content: [
        paraText("blk_callout_p1", "Pro tip"),
        bulletList("blk_callout_list", [
          listItem("blk_callout_li", [
            paraText("blk_callout_li_p", "Nested list"),
          ]),
        ]),
      ],
    },
    {
      type: "steps",
      id: "blk_steps_1",
      content: [
        {
          type: "step",
          id: "blk_step_1",
          content: [paraText("blk_step_p1", "Step 1")],
        },
        {
          type: "step",
          id: "blk_step_2",
          content: [
            {
              type: "details",
              id: "blk_step_details",
              attrs: { summary: "Step detail" },
              content: [paraText("blk_step_details_p", "Nested details")],
            },
          ],
        },
      ],
    },
    {
      type: "tabs",
      id: "blk_tabs_1",
      content: [
        {
          type: "tab",
          id: "blk_tab_1",
          attrs: { label: "Go" },
          content: [
            paraText("blk_tab_p1", "Go SDK"),
            {
              type: "table",
              id: "blk_tab_table",
              content: [
                row("blk_tab_tr_1", [
                  th("blk_tab_th_1", [paraText("blk_tab_th_p1", "Tab Header")]),
                ]),
                row("blk_tab_tr_2", [
                  cell("blk_tab_td_1", [paraText("blk_tab_td_p1", "Tab Cell")]),
                ]),
              ],
            },
          ],
        },
        {
          type: "tab",
          id: "blk_tab_2",
          attrs: { label: "Python" },
          content: [paraText("blk_tab_p2", "Python SDK")],
        },
      ],
    },
    {
      type: "details",
      id: "blk_details_1",
      attrs: { summary: "More info" },
      content: [
        paraText("blk_details_p1", "Hidden details"),
        {
          type: "callout",
          id: "blk_details_callout",
          attrs: { kind: "info" },
          content: [paraText("blk_details_callout_p", "Nested callout")],
        },
      ],
    },
    {
      type: "snippetRef",
      id: "blk_snip_1",
      attrs: { snippetId: snippetShared, revision: 2 },
    },
    {
      type: "documentRef",
      id: "blk_docref_1",
      attrs: { documentId: docTarget, blockId: "blk_target_2" },
    },
    {
      type: "apiRef",
      id: "blk_apiref_1",
      attrs: { apiDefinitionId: "api-p2t157", operationId: "getUser" },
    },
    {
      type: "embed",
      id: "blk_embed_1",
      attrs: { provider: "youtube", resourceId: "dQw4w9WgXcQ" },
    },
    {
      type: "mathBlock",
      id: "blk_math_1",
      attrs: { latex: "\\int_0^1 x^2 dx", align: "center" },
    },
    {
      type: "mermaidBlock",
      id: "blk_mermaid_1",
      attrs: { code: "graph TD; A-->B;", align: "left" },
    },
    {
      type: "drawingBlock",
      id: "blk_draw_1",
      attrs: {
        drawingId: drawingMain,
        version: 2,
        title: "Arch Diagram",
        width: 800,
        align: "center",
      },
    },
    columnsNode(
      "blk_cols_1",
      [
        columnNode(
          "blk_col_1",
          [
            paraText("blk_col_p1", "Left"),
            {
              type: "table",
              id: "blk_col_tbl",
              attrs: { borderStyle: "solid", borderWidth: 1 },
              content: [
                row("blk_col_tr_1", [
                  cell("blk_col_td_1", [paraText("blk_col_td_p1", "Col Cell A")]),
                  cell("blk_col_td_2", [paraText("blk_col_td_p2", "Col Cell B")]),
                ]),
              ],
            },
          ],
          40,
        ),
        columnNode(
          "blk_col_2",
          [
            paraText("blk_col_p2", "Right"),
            {
              type: "callout",
              id: "blk_col_callout",
              attrs: { kind: "warning" },
              content: [paraText("blk_col_callout_p", "Nested warning")],
            },
          ],
          60,
        ),
      ],
      16,
    ),
  );
}

function buildTargetKDoc() {
  return kdoc(
    heading("blk_target_2", 2, [text("Target heading")]),
    paragraph("blk_target_p", [text("TARGET_DOC_MARKER_P2T157")]),
    {
      type: "embed",
      id: "blk_embed_vimeo",
      attrs: { provider: "vimeo", resourceId: "123456789" },
    },
  );
}

function buildSecretKDoc() {
  return kdoc(
    heading("secret_h", 1, [text("Secret")]),
    paragraph("secret_p", [text(SECRET_DOC_MARKER)]),
    { type: "image", id: "secret_img", attrs: { assetId: assetSecret } },
    {
      type: "drawingBlock",
      id: "secret_draw",
      attrs: { drawingId: drawingSecret, version: 1, title: "Secret Diagram" },
    },
    {
      type: "snippetRef",
      id: "secret_snip",
      attrs: { snippetId: snippetSecret, revision: 1 },
    },
  );
}

function buildAuxDocBody(locale) {
  if (locale === "en") {
    return kdoc(
      heading("aux_h", 1, [text("Aux Source Title")]),
      paragraph("aux_p", [text("AUX_SOURCE_EN_MARKER")]),
    );
  }
  return kdoc(
    heading("aux_h", 1, [text("辅助源文标题")]),
    paragraph("aux_p", [text("AUX_SOURCE_ZH_MARKER")]),
  );
}

function buildDanglingKDoc() {
  const mark = (type, attrs) => ({ type, attrs });
  return kdoc(
    heading("dangling_h", 1, [text("Dangling Source")]),
    paragraph("dangling_p", [
      text("DanglingLink", [
        mark("documentLink", {
          occurrenceId: "occ_dangling",
          documentId: docTarget,
          blockId: "blk_target_2",
        }),
      ]),
      text(" "),
      { type: "mention", attrs: { userId: "ghost-mention-p2t157" } },
    ]),
    {
      type: "documentRef",
      id: "dangling_ref",
      attrs: { documentId: docTarget, blockId: "blk_target_2" },
    },
    {
      type: "apiRef",
      id: "dangling_api",
      attrs: { apiDefinitionId: "api-missing-p2t157", operationId: "getFoo" },
    },
  );
}

function buildEditorSnipKDoc() {
  return kdoc(
    heading("editor_snip_h", 1, [text("Unique Snippet Doc")]),
    paragraph("editor_snip_p", [text("SNIPPET_DOC_MARKER_P2T157")]),
    {
      type: "snippetRef",
      id: "editor_snip_ref",
      attrs: { snippetId: snippetUnique, revision: 1 },
    },
  );
}

function buildFaultKDoc() {
  return kdoc(
    heading("fault_h", 1, [text("Fault Doc")]),
    paragraph("fault_p", [text(FAULT_MARKER)]),
    {
      type: "image",
      id: "fault_img",
      attrs: { assetId: assetFault, altText: "Fault image" },
    },
  );
}

const kdocValidator = createKDocValidator();
const fullKDocSample = buildAll23BlocksKDoc();
{
  const verdict = kdocValidator.validate(fullKDocSample);
  assert.equal(
    verdict.verdict,
    "valid",
    `full 23-block fixture invalid: ${JSON.stringify(verdict.issues)}`,
  );
}

/* ------------------------------------------------------- fixture binaries */

const coverBytes = makeSolidPng(96, 64, [26, 94, 72]);
const imageBytes = makeSolidPng(160, 90, [37, 99, 235]);
const snipImageBytes = makeSolidPng(64, 64, [245, 158, 11]);
const faultImageBytes = makeSolidPng(32, 32, [220, 38, 38]);
const pdfBytes = Buffer.from(
  "%PDF-1.4\n% P2T157 PDF attachment marker\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
  "utf8",
);
const jsonBytes = Buffer.from(
  JSON.stringify({ marker: "P2T157 JSON attachment", items: [1, 2, 3] }, null, 2),
  "utf8",
);
const secretBytes = Buffer.from(SECRET_ASSET_MARKER, "utf8");

const drawingSchemaV1 = Buffer.from(
  JSON.stringify({
    schemaVersion: 1,
    elements: [{ id: "old", type: "rectangle", text: "OLD_DRAWING_VERSION_1" }],
    edges: [],
  }),
  "utf8",
);
const drawingSvgV1 = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><text x="4" y="20">OLD DRAWING V1</text></svg>',
  "utf8",
);
const drawingPngV1 = makeSolidPng(60, 40, [100, 100, 100]);
const drawingSchemaV2 = Buffer.from(
  JSON.stringify({
    schemaVersion: 1,
    elements: [
      { id: "box1", type: "rectangle", text: "Flow" },
      { id: "box2", type: "rectangle", text: "Service B" },
    ],
    edges: [],
  }),
  "utf8",
);
const drawingSvgV2 = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#2563EB"/><text x="10" y="40">Flow</text></svg>',
  "utf8",
);
const drawingPngV2 = makeSolidPng(120, 80, [37, 99, 235]);
const secretSchema = Buffer.from(
  JSON.stringify({
    schemaVersion: 1,
    elements: [{ id: "sec1", type: "rectangle", text: SECRET_DRAWING_MARKER }],
    edges: [],
  }),
  "utf8",
);
const secretSvg = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><text x="2" y="20">${SECRET_DRAWING_MARKER}</text></svg>`,
  "utf8",
);

const seedKeys = {
  cover: `${s3Prefix}seed/assets/cover.png`,
  img: `${s3Prefix}seed/assets/img.png`,
  pdf: `${s3Prefix}seed/assets/spec.pdf`,
  json: `${s3Prefix}seed/assets/data.json`,
  snip: `${s3Prefix}seed/assets/snip.png`,
  secret: `${s3Prefix}seed/assets/secret.bin`,
  fault: `${s3Prefix}seed/assets/fault.png`,
  drwV1Schema: `${s3Prefix}seed/drw/v1.schema.json`,
  drwV1Svg: `${s3Prefix}seed/drw/v1.svg`,
  drwV1Png: `${s3Prefix}seed/drw/v1.png`,
  drwV2Schema: `${s3Prefix}seed/drw/v2.schema.json`,
  drwV2Svg: `${s3Prefix}seed/drw/v2.svg`,
  drwV2Png: `${s3Prefix}seed/drw/v2.png`,
  drwSecretSchema: `${s3Prefix}seed/drw/secret.schema.json`,
  drwSecretSvg: `${s3Prefix}seed/drw/secret.svg`,
};

const snippetOldBody = kdoc(
  paragraph("snip_old_p", [text("OLD SNIPPET REV1 MUST NOT EXPORT")]),
);
const snippetSharedBody = kdoc(
  paragraph("snip_p1", [text("Shared Disclaimer Rev2")]),
  paragraph("snip_p2", [text("Transitive asset follows")]),
  {
    type: "image",
    id: "snip_img",
    attrs: { assetId: assetSnip, altText: "Snippet image" },
  },
);
const snippetSecretBody = kdoc(
  paragraph("snip_sec_p", [text(SECRET_SNIPPET_MARKER)]),
);
const snippetUniqueBody = kdoc(
  paragraph("snip_unique_p", [text("UNIQUE_EDITOR_SNIPPET_MARKER")]),
);

/* ------------------------------------------------------------ seed helpers */

async function setupS3Signer() {
  s3SignedRequest = async ({
    method,
    canonicalPath,
    canonicalQuery = "",
    body,
    contentType,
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
      canonicalQuery,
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
    const target = `${storageState.endpoint}${canonicalPath}${
      canonicalQuery ? `?${canonicalQuery}` : ""
    }`;
    return fetch(target, {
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
}

async function uploadSeedObjects() {
  await s3PutObject(seedKeys.cover, coverBytes, "image/png");
  await s3PutObject(seedKeys.img, imageBytes, "image/png");
  await s3PutObject(seedKeys.pdf, pdfBytes, "application/pdf");
  await s3PutObject(seedKeys.json, jsonBytes, "application/json");
  await s3PutObject(seedKeys.snip, snipImageBytes, "image/png");
  await s3PutObject(seedKeys.secret, secretBytes, "application/octet-stream");
  await s3PutObject(seedKeys.fault, faultImageBytes, "image/png");
  await s3PutObject(seedKeys.drwV1Schema, drawingSchemaV1, "application/json");
  await s3PutObject(seedKeys.drwV1Svg, drawingSvgV1, "image/svg+xml");
  await s3PutObject(seedKeys.drwV1Png, drawingPngV1, "image/png");
  await s3PutObject(seedKeys.drwV2Schema, drawingSchemaV2, "application/json");
  await s3PutObject(seedKeys.drwV2Svg, drawingSvgV2, "image/svg+xml");
  await s3PutObject(seedKeys.drwV2Png, drawingPngV2, "image/png");
  await s3PutObject(seedKeys.drwSecretSchema, secretSchema, "application/json");
  await s3PutObject(seedKeys.drwSecretSvg, secretSvg, "image/svg+xml");
}

const fullBody = buildAll23BlocksKDoc();
const targetBody = buildTargetKDoc();
const secretBody = buildSecretKDoc();
const danglingBody = buildDanglingKDoc();
const editorSnipBody = buildEditorSnipKDoc();
const faultBody = buildFaultKDoc();
const unapprovedBody = kdoc(
  paragraph("unapproved_p", [text("UNAPPROVED_DOC_MARKER_P2T157")]),
);
const archivedBody = kdoc(
  paragraph("arch_p", [text("ARCHIVED_DOC_MARKER_P2T157")]),
);
const archivedProjectBody = kdoc(
  paragraph("arch_proj_p", [text("ARCHIVED_PROJECT_DOC_MARKER_P2T157")]),
);

function seedStackData() {
  // 1. Projects and memberships
  applySQL(
    stackDb,
    `INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      (${literal(projectA)}, ${literal(orgId)}, 'P2-T157 源项目', 'zh-CN', 'mv_p2t157_a'),
      (${literal(projectB)}, ${literal(orgId)}, 'P2-T157 目标项目', 'zh-CN', 'mv_p2t157_b'),
      (${literal(projectArch)}, ${literal(orgId)}, 'P2-T157 归档项目', 'zh-CN', 'mv_p2t157_arch');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      (${literal(projectA)}, ${literal(adminUserId)}, 'administrator'),
      (${literal(projectA)}, ${literal(editorUserId)}, 'editor'),
      (${literal(projectA)}, ${literal(reviewerUserId)}, 'reviewer'),
      (${literal(projectA)}, ${literal(viewerUserId)}, 'viewer'),
      (${literal(projectB)}, ${literal(adminUserId)}, 'administrator'),
      (${literal(projectB)}, ${literal(editorUserId)}, 'editor'),
      (${literal(projectB)}, ${literal(reviewerUserId)}, 'reviewer'),
      (${literal(projectB)}, ${literal(viewerUserId)}, 'viewer'),
      (${literal(projectArch)}, ${literal(adminUserId)}, 'administrator'),
      (${literal(projectArch)}, ${literal(editorUserId)}, 'editor'),
      (${literal(projectArch)}, ${literal(viewerUserId)}, 'viewer');
    INSERT INTO identity_credentials(id,token_hash,user_id,expires_at) VALUES
      ('cred-p2t157-admin', ${literal(sha256Hex(Buffer.from(adminApiToken)))}, ${literal(adminUserId)}, now() + interval '2 days');
    UPDATE users SET must_change_password=false
      WHERE id IN (${[adminUserId, editorUserId, reviewerUserId, viewerUserId, outsiderUserId].map(literal).join(",")});`,
  );

  // 2. Asset folders/assets/versions
  applySQL(
    stackDb,
    `INSERT INTO asset_folders(id,project_id,name,metadata_version) VALUES
      ('af-p2t157-arch', ${literal(projectA)}, 'Architecture', 'af_p2t157_1'),
      ('af-p2t157-att', ${literal(projectA)}, 'Attachments', 'af_p2t157_2'),
      ('af-p2t157-brand', ${literal(projectA)}, 'Brand', 'af_p2t157_3'),
      ('af-p2t157-snip', ${literal(projectA)}, 'Snippets', 'af_p2t157_4'),
      ('af-p2t157-fault', ${literal(projectA)}, 'Fault', 'af_p2t157_5');
    INSERT INTO assets(id,project_id,name,default_alt_text,folder_id) VALUES
      (${literal(assetCover)}, ${literal(projectA)}, 'cover.png', 'Space Cover', 'af-p2t157-brand'),
      (${literal(assetImg)}, ${literal(projectA)}, 'diagram.png', '架构示意图', 'af-p2t157-arch'),
      (${literal(assetPdf)}, ${literal(projectA)}, 'spec.pdf', '规格说明', 'af-p2t157-att'),
      (${literal(assetJson)}, ${literal(projectA)}, 'data.json', '数据样例', 'af-p2t157-att'),
      (${literal(assetSnip)}, ${literal(projectA)}, 'snippet-image.png', '片段配图', 'af-p2t157-snip'),
      (${literal(assetSecret)}, ${literal(projectA)}, 'secret.bin', 'Secret', NULL),
      (${literal(assetFault)}, ${literal(projectA)}, 'fault-asset.png', '故障素材', 'af-p2t157-fault');
    INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES
      (${literal(assetCover)}, 1, ${literal(seedKeys.cover)}, 'image/png', ${coverBytes.length}, ${literal(sha256Hex(coverBytes))}),
      (${literal(assetImg)}, 1, ${literal(seedKeys.img)}, 'image/png', ${imageBytes.length}, ${literal(sha256Hex(imageBytes))}),
      (${literal(assetPdf)}, 1, ${literal(seedKeys.pdf)}, 'application/pdf', ${pdfBytes.length}, ${literal(sha256Hex(pdfBytes))}),
      (${literal(assetJson)}, 1, ${literal(seedKeys.json)}, 'application/json', ${jsonBytes.length}, ${literal(sha256Hex(jsonBytes))}),
      (${literal(assetSnip)}, 1, ${literal(seedKeys.snip)}, 'image/png', ${snipImageBytes.length}, ${literal(sha256Hex(snipImageBytes))}),
      (${literal(assetSecret)}, 1, ${literal(seedKeys.secret)}, 'application/octet-stream', ${secretBytes.length}, ${literal(sha256Hex(secretBytes))}),
      (${literal(assetFault)}, 1, ${literal(seedKeys.fault)}, 'image/png', ${faultImageBytes.length}, ${literal(sha256Hex(faultImageBytes))});`,
  );

  // 3. Drawings & immutable revisions (exact version 2 referenced for main)
  applySQL(
    stackDb,
    `INSERT INTO drawings(id,project_id,title,current_version) VALUES
      (${literal(drawingMain)}, ${literal(projectA)}, 'Arch Diagram', 2),
      (${literal(drawingSecret)}, ${literal(projectA)}, 'Secret Diagram', 1);
    INSERT INTO drawing_revisions(
      drawing_id,version,project_id,
      schema_object_key,schema_sha256,schema_byte_size,
      svg_object_key,svg_sha256,svg_byte_size,
      png_object_key,png_sha256,png_byte_size,
      width_px,height_px,extracted_text
    ) VALUES
      (${literal(drawingMain)}, 1, ${literal(projectA)},
       ${literal(seedKeys.drwV1Schema)}, ${literal(sha256Hex(drawingSchemaV1))}, ${drawingSchemaV1.length},
       ${literal(seedKeys.drwV1Svg)}, ${literal(sha256Hex(drawingSvgV1))}, ${drawingSvgV1.length},
       ${literal(seedKeys.drwV1Png)}, ${literal(sha256Hex(drawingPngV1))}, ${drawingPngV1.length},
       60, 40, 'OLD_DRAWING_VERSION_1'),
      (${literal(drawingMain)}, 2, ${literal(projectA)},
       ${literal(seedKeys.drwV2Schema)}, ${literal(sha256Hex(drawingSchemaV2))}, ${drawingSchemaV2.length},
       ${literal(seedKeys.drwV2Svg)}, ${literal(sha256Hex(drawingSvgV2))}, ${drawingSvgV2.length},
       ${literal(seedKeys.drwV2Png)}, ${literal(sha256Hex(drawingPngV2))}, ${drawingPngV2.length},
       120, 80, 'Arch Diagram Flow'),
      (${literal(drawingSecret)}, 1, ${literal(projectA)},
       ${literal(seedKeys.drwSecretSchema)}, ${literal(sha256Hex(secretSchema))}, ${secretSchema.length},
       ${literal(seedKeys.drwSecretSvg)}, ${literal(sha256Hex(secretSvg))}, ${secretSvg.length},
       NULL, NULL, NULL,
       40, 40, ${literal(SECRET_DRAWING_MARKER)});`,
  );

  // 4. Snippets & approved revisions
  applySQL(
    stackDb,
    `INSERT INTO snippets(id,project_id,name,lifecycle,metadata_version) VALUES
      (${literal(snippetShared)}, ${literal(projectA)}, 'Shared Disclaimer', 'active', 'sn_p2t157_1'),
      (${literal(snippetSecret)}, ${literal(projectA)}, 'Secret Snippet', 'active', 'sn_p2t157_2'),
      (${literal(snippetUnique)}, ${literal(projectA)}, 'Unique Editor Snippet', 'active', 'sn_p2t157_3');
    INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body,approved_at,approved_by) VALUES
      (${literal(snippetShared)}, 1, 'zh-CN', ${jsonb(snippetOldBody)}, now(), ${literal(adminUserId)}),
      (${literal(snippetShared)}, 2, 'zh-CN', ${jsonb(snippetSharedBody)}, now(), ${literal(adminUserId)}),
      (${literal(snippetShared)}, 2, 'en', ${jsonb(snippetSharedBody)}, now(), ${literal(adminUserId)}),
      (${literal(snippetSecret)}, 1, 'zh-CN', ${jsonb(snippetSecretBody)}, now(), ${literal(adminUserId)}),
      (${literal(snippetUnique)}, 1, 'zh-CN', ${jsonb(snippetUniqueBody)}, now(), ${literal(adminUserId)});`,
  );

  // 5. Spaces
  applySQL(
    stackDb,
    `INSERT INTO spaces(id,project_id,name,slug,description,default_audience,default_locale,cover_image_asset_id,permission_mode,lifecycle,owner_user_id,metadata_version) VALUES
      (${literal(spaceA)}, ${literal(projectA)}, '全家桶知识空间', 'full-space', 'P2-T157 全要素无损往返空间', 'Internal', 'zh-CN', ${literal(assetCover)}, 'inherit', 'active', ${literal(adminUserId)}, 'mv_sp_a'),
      (${literal(spaceAux)}, ${literal(projectA)}, '辅助导出空间', 'aux-space', '辅助导出文档', 'Internal', 'zh-CN', NULL, 'inherit', 'active', ${literal(adminUserId)}, 'mv_sp_aux'),
      (${literal(spaceFault)}, ${literal(projectA)}, '故障回滚源空间', 'fault-space', '事务失败回滚验证', 'Internal', 'zh-CN', NULL, 'inherit', 'active', ${literal(adminUserId)}, 'mv_sp_fault'),
      (${literal(spaceArch)}, ${literal(projectA)}, '归档导出空间', 'archived-export-space', '归档空间仍可导出', 'Internal', 'zh-CN', NULL, 'inherit', 'active', ${literal(adminUserId)}, 'mv_sp_arch'),
      (${literal(spaceATarget)}, ${literal(projectA)}, '同项目已有目标空间', 'a-target-space', '资源去重与 slug 避让', 'Internal', 'zh-CN', NULL, 'inherit', 'active', ${literal(adminUserId)}, 'mv_sp_atarget'),
      (${literal(spaceBSlugOccupied)}, ${literal(projectB)}, '已占用路径空间', 'full-space', '用于触发新空间 slug -2 避让', 'Internal', 'zh-CN', NULL, 'inherit', 'active', ${literal(adminUserId)}, 'mv_sp_bslug'),
      (${literal(spaceBExisting)}, ${literal(projectB)}, '目标已有空间', 'existing-space', '单文档覆盖与现有空间导入', 'Internal', 'zh-CN', NULL, 'inherit', 'active', ${literal(adminUserId)}, 'mv_sp_bexist'),
      ('spc-p2t157-arch-proj', ${literal(projectArch)}, '归档项目空间', 'archived-project-space', '归档项目导出与导入拦截', 'Internal', 'zh-CN', NULL, 'inherit', 'active', ${literal(adminUserId)}, 'mv_sp_archp');`,
  );

  // 6. Documents
  applySQL(
    stackDb,
    `INSERT INTO documents(id,project_id,space_id,owner_user_id,metadata_version,permission_mode,review_date,expiration_date,slug) VALUES
      (${literal(docFull)}, ${literal(projectA)}, ${literal(spaceA)}, ${literal(adminUserId)}, 'mv_doc_full', 'inherit', '2027-01-15', '2027-12-31', 'all-blocks'),
      (${literal(docTarget)}, ${literal(projectA)}, ${literal(spaceA)}, ${literal(adminUserId)}, 'mv_doc_target', 'inherit', NULL, NULL, 'target-doc'),
      (${literal(docUnapproved)}, ${literal(projectA)}, ${literal(spaceA)}, ${literal(adminUserId)}, 'mv_doc_unappr', 'inherit', NULL, NULL, 'draft-only'),
      (${literal(docSecret)}, ${literal(projectA)}, ${literal(spaceA)}, ${literal(adminUserId)}, 'mv_doc_secret', 'custom', NULL, NULL, 'secret-doc'),
      (${literal(docArch)}, ${literal(projectA)}, ${literal(spaceArch)}, ${literal(adminUserId)}, 'mv_doc_arch', 'inherit', NULL, NULL, 'archived-doc'),
      (${literal(docArchProj)}, ${literal(projectArch)}, 'spc-p2t157-arch-proj', ${literal(adminUserId)}, 'mv_doc_archp', 'inherit', NULL, NULL, 'archived-project-doc'),
      (${literal(docAux)}, ${literal(projectA)}, ${literal(spaceAux)}, ${literal(adminUserId)}, 'mv_doc_aux', 'inherit', NULL, NULL, 'aux-source'),
      (${literal(docDangling)}, ${literal(projectA)}, ${literal(spaceAux)}, ${literal(outsiderUserId)}, 'mv_doc_dang', 'inherit', NULL, NULL, 'dangling-source'),
      (${literal(docEditorSnip)}, ${literal(projectA)}, ${literal(spaceAux)}, ${literal(adminUserId)}, 'mv_doc_edsnip', 'inherit', NULL, NULL, 'editor-snippet-source'),
      (${literal(docFault)}, ${literal(projectA)}, ${literal(spaceFault)}, ${literal(adminUserId)}, 'mv_doc_fault', 'inherit', NULL, NULL, 'fault-rollback-doc'),
      (${literal(docBMulti)}, ${literal(projectB)}, ${literal(spaceBExisting)}, ${literal(adminUserId)}, 'mv_doc_bmulti', 'inherit', NULL, NULL, 'all-blocks'),
      (${literal(docBCollideTarget)}, ${literal(projectB)}, ${literal(spaceBExisting)}, ${literal(adminUserId)}, 'mv_doc_bcoll', 'inherit', NULL, NULL, 'target-doc'),
      (${literal(docBCli)}, ${literal(projectB)}, ${literal(spaceBExisting)}, ${literal(adminUserId)}, 'mv_doc_bcli', 'inherit', NULL, NULL, 'cli-target'),
      (${literal(docBUi)}, ${literal(projectB)}, ${literal(spaceBExisting)}, ${literal(adminUserId)}, 'mv_doc_bui', 'inherit', NULL, NULL, 'ui-target'),
      ('doc-a-occ-all', ${literal(projectA)}, ${literal(spaceATarget)}, ${literal(adminUserId)}, 'mv_doc_aocc1', 'inherit', NULL, NULL, 'all-blocks'),
      ('doc-a-occ-target', ${literal(projectA)}, ${literal(spaceATarget)}, ${literal(adminUserId)}, 'mv_doc_aocc2', 'inherit', NULL, NULL, 'target-doc');`,
  );

  // 7. Space nodes / folder labels
  const nodeRows = [
    `(${literal(folderGuides)},${literal(spaceA)},'folder',NULL,1,'指南','guides','{"zh-CN":"指南","en":"Guides"}'::jsonb,NULL,'mn_1')`,
    `(${literal(folderDeep)},${literal(spaceA)},'folder',${literal(folderGuides)},1,'深入','deep','{"zh-CN":"深入","en":"Deep"}'::jsonb,NULL,'mn_2')`,
    `(${literal(folderEmpty)},${literal(spaceA)},'folder',NULL,2,'空目录','empty-folder','{"zh-CN":"空目录","en":"Empty"}'::jsonb,NULL,'mn_3')`,
    `(${literal(docFull)},${literal(spaceA)},'document',${literal(folderDeep)},1,NULL,NULL,'{}'::jsonb,${literal(docFull)},'mn_4')`,
    `(${literal(docTarget)},${literal(spaceA)},'document',${literal(folderGuides)},2,NULL,NULL,'{}'::jsonb,${literal(docTarget)},'mn_5')`,
    `(${literal(docSecret)},${literal(spaceA)},'document',${literal(folderGuides)},3,NULL,NULL,'{}'::jsonb,${literal(docSecret)},'mn_6')`,
    `(${literal(docUnapproved)},${literal(spaceA)},'document',${literal(folderEmpty)},1,NULL,NULL,'{}'::jsonb,${literal(docUnapproved)},'mn_7')`,
    `(${literal(docAux)},${literal(spaceAux)},'document',NULL,1,NULL,NULL,'{}'::jsonb,${literal(docAux)},'mn_8')`,
    `(${literal(docDangling)},${literal(spaceAux)},'document',NULL,2,NULL,NULL,'{}'::jsonb,${literal(docDangling)},'mn_9')`,
    `(${literal(docEditorSnip)},${literal(spaceAux)},'document',NULL,3,NULL,NULL,'{}'::jsonb,${literal(docEditorSnip)},'mn_10')`,
    `(${literal(docFault)},${literal(spaceFault)},'document',NULL,1,NULL,NULL,'{}'::jsonb,${literal(docFault)},'mn_11')`,
    `(${literal(docArch)},${literal(spaceArch)},'document',NULL,1,NULL,NULL,'{}'::jsonb,${literal(docArch)},'mn_12')`,
    `(${literal(docArchProj)},'spc-p2t157-arch-proj','document',NULL,1,NULL,NULL,'{}'::jsonb,${literal(docArchProj)},'mn_13')`,
    `('fld-a-occ-guides',${literal(spaceATarget)},'folder',NULL,1,'现有指南','guides','{}'::jsonb,NULL,'mn_14')`,
    `('doc-a-occ-all',${literal(spaceATarget)},'document','fld-a-occ-guides',1,NULL,NULL,'{}'::jsonb,'doc-a-occ-all','mn_15')`,
    `('doc-a-occ-target',${literal(spaceATarget)},'document','fld-a-occ-guides',2,NULL,NULL,'{}'::jsonb,'doc-a-occ-target','mn_16')`,
    `(${literal(docBMulti)},${literal(spaceBExisting)},'document',NULL,1,NULL,NULL,'{}'::jsonb,${literal(docBMulti)},'mn_17')`,
    `(${literal(docBCollideTarget)},${literal(spaceBExisting)},'document',NULL,2,NULL,NULL,'{}'::jsonb,${literal(docBCollideTarget)},'mn_18')`,
    `(${literal(docBCli)},${literal(spaceBExisting)},'document',NULL,3,NULL,NULL,'{}'::jsonb,${literal(docBCli)},'mn_19')`,
    `(${literal(docBUi)},${literal(spaceBExisting)},'document',NULL,4,NULL,NULL,'{}'::jsonb,${literal(docBUi)},'mn_20')`,
  ];
  applySQL(
    stackDb,
    `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,labels,document_id,metadata_version) VALUES\n${nodeRows.join(",\n")};`,
  );

  // 8. Document variants + working copies
  const variantRows = [
    [docFull, "zh-CN", "wc_full_zh", "全部 23 块文档", "Internal", fullBody],
    [docFull, "en", "wc_full_en", "All 23 Blocks", "Public", fullBody],
    [docTarget, "zh-CN", "wc_target_zh", "目标文档", "Internal", targetBody],
    [docUnapproved, "zh-CN", "wc_unappr_zh", "未批准草稿", "Internal", unapprovedBody],
    [docSecret, "zh-CN", "wc_secret_zh", "秘密文档", "Private", secretBody],
    [docArch, "zh-CN", "wc_arch_zh", "归档文档", "Internal", archivedBody],
    [docArchProj, "zh-CN", "wc_archp_zh", "归档项目文档", "Internal", archivedProjectBody],
    [docAux, "zh-CN", "wc_aux_zh", "辅助源文", "Internal", buildAuxDocBody("zh-CN")],
    [docAux, "en", "wc_aux_en", "Aux Source", "Public", buildAuxDocBody("en")],
    [docDangling, "zh-CN", "wc_dang_zh", "断链文档", "Internal", danglingBody],
    [docEditorSnip, "zh-CN", "wc_edsnip_zh", "片段来源文档", "Internal", editorSnipBody],
    [docFault, "zh-CN", "wc_fault_zh", "故障回滚文档", "Internal", faultBody],
    [docBMulti, "zh-CN", "wc_bmulti_zh", "多语言覆盖目标", "Internal", kdoc(paragraph("bmulti_p", [text("TARGET_ZH_OLD")]))],
    [docBMulti, "en", "wc_bmulti_en", "Target Multi EN", "Public", kdoc(paragraph("bmulti_p", [text("TARGET_EN_OLD")]))],
    [docBCollideTarget, "zh-CN", "wc_bcoll_zh", "现有目标文档", "Internal", kdoc(paragraph("bcoll_p", [text("COLLIDE_TARGET_OLD")]))],
    [docBCli, "zh-CN", "wc_bcli_zh", "CLI 覆盖目标", "Internal", kdoc(paragraph("bcli_p", [text("CLI_ZH_OLD")]))],
    [docBCli, "en", "wc_bcli_en", "CLI Target EN", "Public", kdoc(paragraph("bcli_p", [text("CLI_EN_OLD")]))],
    [docBUi, "zh-CN", "wc_bui_zh", "界面覆盖目标", "Internal", kdoc(paragraph("bui_p", [text("UI_ZH_OLD")]))],
    [docBUi, "en", "wc_bui_en", "UI Target EN", "Public", kdoc(paragraph("bui_p", [text("UI_EN_OLD")]))],
  ];
  const variantSQL = variantRows
    .map(
      ([doc, locale]) =>
        `(${literal(doc)}, ${literal(locale)})`,
    )
    .join(",\n");
  const wcSQL = variantRows
    .map(
      ([doc, locale, version, title, audience, body]) =>
        `(${literal(doc)}, ${literal(locale)}, ${literal(version)}, ${literal(title)}, ${literal(audience)}, ${jsonb(body)})`,
    )
    .join(",\n");
  applySQL(
    stackDb,
    `INSERT INTO document_variants(document_id,locale) VALUES\n${variantSQL};\nINSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES\n${wcSQL};`,
  );

  // 9. Approved revisions for approved-filter and approved export scenarios
  const revisionRows = [
    [docFull, "zh-CN", "wc_full_zh", "全部 23 块文档", "Internal", fullBody],
    [docTarget, "zh-CN", "wc_target_zh", "目标文档", "Internal", targetBody],
    [docArch, "zh-CN", "wc_arch_zh", "归档文档", "Internal", archivedBody],
    [docArchProj, "zh-CN", "wc_archp_zh", "归档项目文档", "Internal", archivedProjectBody],
  ];
  const revisionSQL = revisionRows
    .map(
      ([doc, locale, wcVersion, title, audience, body], idx) =>
        `(${literal(doc)}, ${literal(locale)}, 1, ${literal(wcVersion)}, ${literal(title)}, ${literal(audience)}, ${jsonb(body)})`,
    )
    .join(",\n");
  applySQL(
    stackDb,
    `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES\n${revisionSQL};\nUPDATE document_variants SET editorial_state='approved', approved_revision=1\n WHERE document_id IN (${[docFull, docTarget, docArch, docArchProj].map(literal).join(",")}) AND locale='zh-CN';`,
  );

  // 10. Archive lifecycles after seeding
  applySQL(
    stackDb,
    `UPDATE spaces SET lifecycle='archived' WHERE id=${literal(spaceArch)};\nUPDATE projects SET lifecycle='archived' WHERE id=${literal(projectArch)};`,
  );
}

/* --------------------------------------------------------- build & flows */

function buildWorkspaceArtifacts() {
  const steps = [];
  const execStep = (label, cmd, args, opts = {}) => {
    const t0 = Date.now();
    const res = spawnSync(cmd, args, {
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
    const seconds = Math.round((Date.now() - t0) / 1000);
    steps.push({
      label,
      exitCode: res.status,
      seconds,
      tail: `${res.stdout ?? ""}${res.stderr ?? ""}`.slice(-2000),
    });
    assert.equal(
      res.status,
      0,
      `${label} failed (exit ${res.status}):\n${res.stderr || res.stdout}`,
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
  const serverBin = path.join(buildCacheDir, "docfabric-server");
  const workerBin = path.join(buildCacheDir, "docfabric-worker");
  const bootstrapBin = path.join(buildCacheDir, "identity-bootstrap");
  const cliBin = path.join(buildCacheDir, "docfabric-cli");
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
  execStep("go-cli", goBin, ["build", "-o", cliBin, "./cmd/docfabric"], {
    cwd: path.join(root, "backend"),
    env: { ...process.env, CGO_ENABLED: "0" },
  });
  return { steps, serverBin, workerBin, bootstrapBin, cliBin };
}

async function pollJob(cookie, jobId, timeoutMs = 180000) {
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
    await wait(300);
  }
  throw new Error(
    `timeout waiting for transfer job ${jobId}: ${JSON.stringify(last)?.slice(0, 800)}`,
  );
}

const collectNodeIds = (value, out = []) => {
  if (Array.isArray(value)) {
    for (const item of value) collectNodeIds(item, out);
    return out;
  }
  if (!value || typeof value !== "object") return out;
  if (typeof value.id === "string") out.push(value.id);
  if (Array.isArray(value.content)) collectNodeIds(value.content, out);
  return out;
};

function collectKDocNodeCoverage(doc) {
  const blocks = new Set();
  const inlines = new Set();
  const marks = new Set();
  const inlineTypes = new Set(["text", "hardBreak", "mention", "inlineMath"]);
  const subContainers = new Set([
    "listItem",
    "taskItem",
    "tableRow",
    "tableCell",
    "tableHeader",
    "step",
    "tab",
    "column",
  ]);
  const walk = (value, inCodeBlock) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item, inCodeBlock);
      return;
    }
    if (!value || typeof value !== "object") return;
    const typ = value.type;
    if (typ && typ !== "document") {
      if (inlineTypes.has(typ)) {
        if (!inCodeBlock) inlines.add(typ);
      } else if (!subContainers.has(typ)) {
        blocks.add(typ);
      }
    }
    if (Array.isArray(value.marks)) {
      for (const mark of value.marks) {
        if (mark?.type) marks.add(mark.type);
      }
    }
    if (Array.isArray(value.content)) {
      const nextCode = inCodeBlock || typ === "codeBlock";
      for (const child of value.content) walk(child, nextCode);
    }
  };
  walk(doc, false);
  return {
    blocks: [...blocks].sort(),
    inlines: [...inlines].sort(),
    marks: [...marks].sort(),
  };
}

function remapExpectedBody(body, maps) {
  const cloned = structuredClone(body);
  const walk = (node) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!node || typeof node !== "object") return;
    const attrs = node.attrs;
    if (attrs && typeof attrs === "object") {
      if (node.type === "documentLink" || node.type === "documentRef") {
        if (maps.docs && attrs.documentId && maps.docs[attrs.documentId]) {
          attrs.documentId = maps.docs[attrs.documentId];
        }
      }
      if (node.type === "image" || node.type === "attachment") {
        if (maps.assets && attrs.assetId && maps.assets[attrs.assetId]) {
          attrs.assetId = maps.assets[attrs.assetId];
        }
      }
      if (node.type === "drawingBlock" && maps.drawings) {
        const mapped = maps.drawings[
          `${attrs.drawingId}@${attrs.version}`
        ];
        if (mapped) {
          attrs.drawingId = mapped.drawingId;
          attrs.version = mapped.version;
        }
      }
      if (node.type === "snippetRef" && maps.snippets) {
        const mapped = maps.snippets[`${attrs.snippetId}@${attrs.revision}`];
        if (mapped) {
          attrs.snippetId = mapped.snippetId;
          attrs.revision = mapped.revision;
        }
      }
    }
    if (Array.isArray(node.marks)) walk(node.marks);
    if (Array.isArray(node.content)) walk(node.content);
  };
  walk(cloned);
  return cloned;
}

const zipEntriesEqual = (a, b) =>
  JSON.stringify(a.map((x) => x.originalId).sort()) ===
  JSON.stringify(b.map((x) => x.originalId).sort());

function tamperPackageEntry(pkgBytes, entryName, transform) {
  const entries = zipEntriesObject(pkgBytes);
  assert.ok(entries[entryName], `tamper target missing: ${entryName}`);
  entries[entryName] = transform(entries[entryName]);
  return writeZipStore(entries);
}

function tableMultisetDigestSQL(db) {
  const tables = queryDb(
    db,
    "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> 'schema_migrations' ORDER BY tablename",
  )
    .split("\n")
    .filter(Boolean);
  const parts = tables.map((tbl) => {
    const q = `"${tbl.replaceAll('"', '""')}"`;
    return `SELECT ${literal(tbl)} AS tbl, (
      SELECT count(*)::text || ':' || md5(COALESCE(string_agg(h, ',' ORDER BY h), ''))
      FROM (SELECT md5(row_to_json(t)::text) AS h FROM public.${q} t) s
    ) AS digest`;
  });
  const raw = queryDb(
    db,
    `SELECT json_object_agg(tbl, digest) FROM (${parts.join(" UNION ALL ")}) x`,
  );
  return JSON.parse(raw);
}

const scenes = [];
async function scene(meta, body) {
  const entry = { id: meta.id, title: meta.title };
  currentSceneLabel = `S${meta.id} ${meta.title}`;
  try {
    await body(entry);
    entry.status = "pass";
  } catch (error) {
    entry.status = "fail";
    entry.error = String(error?.stack ?? error);
    throw error;
  } finally {
    scenes.push(entry);
    run.scenes = scenes;
  }
}

const compose = fs.readFileSync(path.join(root, "deploy/compose.yaml"), "utf8");
run.environment.startedAt = new Date().toISOString();
run.baseline = command("git", ["rev-parse", "HEAD"]);

async function main() {
  // 1. 一次性 PostgreSQL 17.2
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

  // 2. 空库 0001..0014 + 幂等重放
  createDb(emptyDb);
  applySQL(emptyDb, migrationSQL(migrations));
  const emptyMigCount = Number(
    queryDb(emptyDb, "SELECT count(*) FROM schema_migrations"),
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
      "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
    ),
  );
  assert.equal(emptyMigCount, 14, "empty DB applies 0001..0014");
  assert.equal(emptyTables, 149, "0001..0014 keeps 149 public tables");
  assert.equal(emptyTriggers, 42, "42 z_core_change triggers");
  const emptyChecksums = queryDb(
    emptyDb,
    "SELECT json_object_agg(version, checksum) FROM schema_migrations",
  );
  assert.deepEqual(
    JSON.parse(emptyChecksums),
    Object.fromEntries(migrations.map((m) => [String(m.version), m.checksum])),
  );
  applySQL(emptyDb, migrationSQL(migrations));
  assert.equal(
    queryDb(emptyDb, "SELECT count(*) FROM schema_migrations"),
    "14",
    "idempotent replay keeps 14 migrations",
  );
  run.migrations.empty = {
    database: emptyDb,
    migrations: emptyMigCount,
    tables: emptyTables,
    triggers: emptyTriggers,
    idempotentReplay: true,
    checksumsMatchFiles: true,
  };
  markPass(
    `一次性 PostgreSQL 17.2 空库 0001..0014 / ${emptyTables} 表 / 42 触发 / 幂等重放通过`,
  );

  // 3. 存量 0013 → 0014 升级演练（历史 transfer_jobs 零丢失）
  createDb(upgradeDb);
  applySQL(upgradeDb, migrationSQL(migrations.slice(0, 13)));
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM schema_migrations"),
    "13",
  );
  const upgradeSimpleBody = JSON.stringify(
    kdoc(paragraph("upg_p", [text("UPGRADE_STOCK_MARKER")])),
  ).replaceAll("'", "''");
  applySQL(
    upgradeDb,
    `INSERT INTO organizations(id,name) VALUES ('upg-org','Upgrade Org');
    INSERT INTO users(id,display_name) VALUES ('upg-user','Upgrade User');
    INSERT INTO organization_memberships(organization_id,user_id,role) VALUES ('upg-org','upg-user','administrator');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES ('upg-prj','upg-org','Upgrade Project','zh-CN','upg_mv');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES ('upg-prj','upg-user','administrator');
    INSERT INTO spaces(id,project_id,name,slug,metadata_version) VALUES ('upg-spc','upg-prj','Upgrade Space','upgrade-space','upg_sp');
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES ('upg-doc','upg-prj','upg-spc','upg_doc','upgrade-doc');
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES ('upg-doc','upg-spc','document',NULL,1,'upg-doc','upg_node');
    INSERT INTO document_variants(document_id,locale) VALUES ('upg-doc','zh-CN');
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES ('upg-doc','zh-CN','upg_wc','Upgrade Doc','Internal','${upgradeSimpleBody}'::jsonb);
    INSERT INTO document_transfer_jobs(
      id,organization_id,project_id,space_id,created_by_user_id,direction,job_type,status,input_payload,
      artifact_storage_key,artifact_media_type,artifact_filename,artifact_size_bytes,artifact_sha256,
      expires_at,error_code,error_message
    ) VALUES
      ('legacy-export-pdf-1','upg-org','upg-prj','upg-spc','upg-user','export','export_document_pdf','succeeded','{"documentId":"upg-doc"}'::jsonb,
       'upg/artifacts/1.pdf','application/pdf','upgrade-1.pdf',1024,repeat('a',64),now()+interval '2 days',NULL,NULL),
      ('legacy-export-pdf-2','upg-org','upg-prj','upg-spc','upg-user','export','export_space_pdf','expired','{"spaceId":"upg-spc"}'::jsonb,
       'upg/artifacts/2.pdf','application/pdf','upgrade-2.pdf',2048,repeat('b',64),now()+interval '2 days',NULL,NULL),
      ('legacy-export-docx-1','upg-org','upg-prj','upg-spc','upg-user','export','export_space_docx_zip','failed','{"spaceId":"upg-spc"}'::jsonb,
       NULL,NULL,NULL,NULL,NULL,now()+interval '2 days','EXPORT_FAILED','legacy docx failure'),
      ('legacy-export-md-1','upg-org','upg-prj','upg-spc','upg-user','export','export_space_markdown_zip','queued','{"spaceId":"upg-spc"}'::jsonb,
       NULL,NULL,NULL,NULL,NULL,now()+interval '2 days',NULL,NULL),
      ('legacy-export-epub-1','upg-org','upg-prj','upg-spc','upg-user','export','export_space_epub','cancelled','{"spaceId":"upg-spc"}'::jsonb,
       NULL,NULL,NULL,NULL,NULL,now()+interval '2 days',NULL,NULL),
      ('legacy-import-md-1','upg-org','upg-prj','upg-spc','upg-user','import','import_markdown_zip','succeeded','{"spaceId":"upg-spc"}'::jsonb,
       NULL,NULL,NULL,NULL,NULL,now()+interval '2 days',NULL,NULL);`,
  );
  const digestBefore = tableMultisetDigestSQL(upgradeDb);
  const jobsBefore = queryDb(
    upgradeDb,
    "SELECT COALESCE(json_agg(to_jsonb(j) ORDER BY j.id),'[]'::json) FROM document_transfer_jobs j",
  );
  assert.equal(JSON.parse(jobsBefore).length, 6);
  applySQL(upgradeDb, migrationSQL(migrations));
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM schema_migrations"),
    "14",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
    "149",
  );
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
    ),
    "42",
  );
  const digestAfter = tableMultisetDigestSQL(upgradeDb);
  assert.deepEqual(
    digestAfter,
    digestBefore,
    "0013→0014 must leave every pre-existing table byte-identical",
  );
  const jobsAfter = queryDb(
    upgradeDb,
    "SELECT COALESCE(json_agg(to_jsonb(j) ORDER BY j.id),'[]'::json) FROM document_transfer_jobs j",
  );
  assert.equal(
    jobsAfter,
    jobsBefore,
    "historical document_transfer_jobs rows must remain byte-identical",
  );
  const allowedProbe = trySQL(
    upgradeDb,
    `BEGIN;
     INSERT INTO document_transfer_jobs(id,organization_id,project_id,space_id,direction,job_type,status,expires_at)
       VALUES ('probe-export-native','upg-org','upg-prj','upg-spc','export','export_space_native','queued',now()+interval '1 day');
     INSERT INTO document_transfer_jobs(id,organization_id,project_id,space_id,direction,job_type,status,expires_at)
       VALUES ('probe-import-native','upg-org','upg-prj',NULL,'import','import_new_space_native','queued',now()+interval '1 day');
     INSERT INTO document_transfer_jobs(id,organization_id,project_id,space_id,direction,job_type,status,expires_at)
       VALUES ('probe-import-existing','upg-org','upg-prj','upg-spc','import','import_space_native','queued',now()+interval '1 day');
     ROLLBACK;`,
  );
  assert.equal(allowedProbe.status, 0, allowedProbe.stderr);
  for (const [probeId, direction, jobType] of [
    ["bad-export-import", "export", "import_space_native"],
    ["bad-import-export", "import", "export_space_native"],
    ["bad-job-type", "export", "export_unknown_native"],
  ]) {
    const rejected = trySQL(
      upgradeDb,
      `INSERT INTO document_transfer_jobs(id,organization_id,project_id,direction,job_type,status,expires_at)
       VALUES (${literal(probeId)},'upg-org','upg-prj',${literal(direction)},${literal(jobType)},'queued',now()+interval '1 day');`,
    );
    assert.notEqual(rejected.status, 0, `${probeId} must be rejected`);
    assert.match(rejected.stderr, /check constraint|violates/i);
  }
  applySQL(upgradeDb, migrationSQL(migrations));
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM schema_migrations"),
    "14",
    "upgrade idempotent replay keeps 14 migrations",
  );
  assert.deepEqual(tableMultisetDigestSQL(upgradeDb), digestBefore);
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT checksum FROM schema_migrations WHERE version=14",
    ),
    migrations[13].checksum,
  );
  run.migrations.upgrade = {
    database: upgradeDb,
    from: 13,
    to: 14,
    tablesBefore: 149,
    tablesAfter: 149,
    triggers: 42,
    historicalJobs: JSON.parse(jobsAfter).length,
    historicalJobsDigest: sha256Hex(Buffer.from(jobsAfter)),
    allPreexistingTablesByteIdentical: true,
    newJobTypesAccepted: true,
    invalidCombinationsRejected: true,
    idempotentReplay: true,
  };
  markPass(
    "存量 0013→0014 升级：149 表逐表行集摘要一致，6 条历史 transfer_jobs 零丢失，新约束正反例通过",
  );

  // 4. 一次性 RustFS
  storageState = await startObjectStorage(storageContainer);
  await setupS3Signer();
  const bucketRes = await s3SignedRequest({
    method: "PUT",
    canonicalPath: s3Path(bucket),
    body: Buffer.alloc(0),
    contentType: "application/xml",
  });
  assert.ok(
    (bucketRes.status >= 200 && bucketRes.status < 300) ||
      bucketRes.status === 409,
    `S3 bucket create -> ${bucketRes.status}`,
  );
  await uploadSeedObjects();
  run.environment.rustfs = { container: storageContainer, bucket, prefix: s3Prefix };
  markPass("一次性 RustFS 就绪，种子资产/画板对象已流式写入");

  // 5. 一次性 Meilisearch v1.55
  const meiliMatch = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]{64})/,
  );
  assert(meiliMatch, "deploy/compose.yaml must pin Meilisearch by digest");
  meiliKey = `p2t157-${crypto.randomBytes(8).toString("hex")}`;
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
  markPass("一次性 Meilisearch v1.55 就绪");

  // 6. 构建真实二进制（含内嵌 admin-web）
  createDb(stackDb);
  applySQL(stackDb, migrationSQL(migrations));
  let serverBin = path.join(buildCacheDir, "docfabric-server");
  let workerBin = path.join(buildCacheDir, "docfabric-worker");
  let bootstrapBin = path.join(buildCacheDir, "identity-bootstrap");
  let cliBin = path.join(buildCacheDir, "docfabric-cli");
  if (
    !skipBuild ||
    !fs.existsSync(serverBin) ||
    !fs.existsSync(workerBin) ||
    !fs.existsSync(bootstrapBin) ||
    !fs.existsSync(cliBin)
  ) {
    const built = buildWorkspaceArtifacts();
    serverBin = built.serverBin;
    workerBin = built.workerBin;
    bootstrapBin = built.bootstrapBin;
    cliBin = built.cliBin;
    run.environment.builds = built.steps.map((s) => ({
      label: s.label,
      exitCode: s.exitCode,
      seconds: s.seconds,
    }));
  }

  // 7. 启动真实 Core + Worker（先启动后登录，worker 轮询 150ms）
  coreOrigin = `http://127.0.0.1:${await freePort()}`;
  coreBase = `${coreOrigin}/api/v1`;
  const oidcKey = crypto.randomBytes(32).toString("hex");
  const sharedEnv = {
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: stackDb,
    PGSSLMODE: "disable",
    ...storageState.env,
    DOCFABRIC_S3_BUCKET: bucket,
    DOCFABRIC_S3_PREFIX: s3Prefix,
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: oidcKey,
    DOCFABRIC_CONSOLE_ORIGINS: coreOrigin,
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_EXPORT_MAX_DOCUMENTS: "1000",
    DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
    DOCFABRIC_AI_ALLOW_PRIVATE: "true",
  };
  const dbEnv = {
    ...process.env,
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
    ...sharedEnv,
  };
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
          "P2-T157 联合验收组织",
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
  bootstrap(adminUserId, "T157 Admin", adminEmail);
  bootstrap(editorUserId, "T157 Editor", editorEmail);
  bootstrap(reviewerUserId, "T157 Reviewer", reviewerEmail);
  bootstrap(viewerUserId, "T157 Viewer", viewerEmail);
  bootstrap(outsiderUserId, "T157 Outsider", outsiderEmail);
  applySQL(
    stackDb,
    `UPDATE organization_memberships SET role='administrator' WHERE organization_id=${literal(orgId)} AND user_id=${literal(adminUserId)};
     UPDATE organization_memberships SET role='editor' WHERE organization_id=${literal(orgId)} AND user_id=${literal(editorUserId)};
     UPDATE organization_memberships SET role='reviewer' WHERE organization_id=${literal(orgId)} AND user_id=${literal(reviewerUserId)};
     UPDATE organization_memberships SET role='viewer' WHERE organization_id=${literal(orgId)} AND user_id=${literal(viewerUserId)};
     UPDATE organization_memberships SET role='viewer' WHERE organization_id=${literal(orgId)} AND user_id=${literal(outsiderUserId)};`,
  );
  seedStackData();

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
  const adminIndexRes = await fetch(`${coreOrigin}/admin/`);
  assert.equal(adminIndexRes.status, 200);
  const adminIndexHtml = await adminIndexRes.text();
  assert.match(adminIndexHtml, /\/admin\/assets\//);
  assert.ok(!/管理端产物未嵌入/.test(adminIndexHtml));
  markPass("真实 Go Core 启动，built admin-web 已 go:embed 到 /admin/");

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
  markPass("真实 Go Worker 启动（原生导出/导入任务轮询 150ms）");

  const login = async (email) => {
    const response = await fetch(`${coreBase}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(response.status, 200, `${email} login -> ${response.status}`);
    return response.headers.get("set-cookie")?.split(";")[0] ?? "";
  };
  const adminCookie = await login(adminEmail);
  const editorCookie = await login(editorEmail);
  const reviewerCookie = await login(reviewerEmail);
  const viewerCookie = await login(viewerEmail);
  markPass("Admin / Editor / Reviewer / Viewer 真实会话登录就绪");

  const tokenFile = path.join(temp, "admin.token");
  fs.writeFileSync(tokenFile, `${adminApiToken}\n`, { mode: 0o600 });
  const runCli = (args, extra = {}) => {
    const res = commandResult(
      cliBin,
      ["--base-url", coreBase, "--token-file", tokenFile, "--json", ...args],
      { cwd: root, ...extra },
    );
    let json = null;
    try {
      json = JSON.parse((res.stdout ?? "").trim());
    } catch {
      json = null;
    }
    return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "", json };
  };

  const documentDraft = async (cookie, documentId, locale = "zh-CN") => {
    const res = await ok(
      cookie,
      "GET",
      `/documents/${documentId}/draft?locale=${locale}`,
    );
    return { ...res.body, etag: res.etag };
  };
  const saveDocumentDraft = async (
    cookie,
    documentId,
    body,
    title,
    locale = "zh-CN",
  ) => {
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
  };
  const freezeRevision = async (cookie, documentId, locale = "zh-CN") => {
    const draft = await documentDraft(cookie, documentId, locale);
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
  };
  const editorialAction = async (
    cookie,
    documentId,
    action,
    revision,
    locale = "zh-CN",
  ) => {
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
  };
  const exportDocumentPackage = async (
    cookie,
    documentId,
    payload = {
      format: "native_package",
      source: "working_copy",
      revision: null,
    },
  ) => {
    const res = await ok(
      cookie,
      "POST",
      `/documents/${documentId}/export`,
      payload,
    );
    assert.equal(res.headers.get("content-type"), "application/vnd.docfabric.package+zip");
    return res;
  };
  const exportSpacePackage = async (cookie, spaceId, payload) => {
    const enqueued = await ok(
      cookie,
      "POST",
      `/spaces/${spaceId}/export-jobs`,
      payload,
    );
    const job = await pollJob(cookie, enqueued.body.jobId);
    assert.equal(job.status, "succeeded", JSON.stringify(job));
    const artifact = await ok(
      cookie,
      "GET",
      `/transfer-jobs/${job.jobId}/artifact`,
    );
    return { job, artifact, manifest: readZipJson(artifact.buffer, "manifest.json") };
  };

  /* =====================================================================
   * S1: 全要素无损往返（Project A 全家桶 Space → .dfpkg → Project B 新 Space）
   * ===================================================================== */
  const mainExport = await exportSpacePackage(adminCookie, spaceA, {
    format: "native_package",
    locale: null,
    locales: null,
    contentMode: "latest_draft",
    rootNodeId: null,
    pdfOptions: null,
  });
  const mainPackageBytes = mainExport.artifact.buffer;
  const mainPackagePath = path.join(temp, "full-space.dfpkg");
  fs.writeFileSync(mainPackagePath, mainPackageBytes);
  const mainManifest = mainExport.manifest;
  assert.equal(mainManifest.format, "docfabric.package");
  assert.equal(mainManifest.formatVersion, 1);
  assert.equal(mainManifest.kind, "space");
  assert.equal(mainManifest.scope, "full");
  assert.equal(mainManifest.contentMode, "working_copy");
  assert.deepEqual(mainManifest.locales, ["en", "zh-CN"]);
  assert.deepEqual(mainManifest.stats, {
    documentCount: 4,
    variantCount: 5,
    folderCount: 3,
    assetCount: 6,
    drawingCount: 2,
    snippetCount: 2,
    blobCount: 11,
    skippedUnapprovedCount: 0,
  });
  // Verify manifest files[] covers every non-manifest ZIP entry byte-for-byte.
  const mainEntries = readZipEntries(mainPackageBytes);
  const nonManifest = [...mainEntries.keys()].filter((n) => n !== "manifest.json").sort();
  assert.deepEqual(
    mainManifest.files.map((f) => f.path).sort(),
    nonManifest,
    "manifest.files must match ZIP entries 1:1",
  );
  for (const file of mainManifest.files) {
    const entry = mainEntries.get(file.path);
    assert.ok(entry, `missing ZIP entry ${file.path}`);
    assert.equal(entry.bytes.length, file.bytes, `${file.path} bytes`);
    assert.equal(sha256Hex(entry.bytes), file.sha256, `${file.path} sha256`);
  }
  const pkgSpace = readZipJson(mainPackageBytes, "space.json");
  assert.equal(pkgSpace.space.originalId, spaceA);
  assert.equal(pkgSpace.space.name, "全家桶知识空间");
  assert.equal(pkgSpace.space.slug, "full-space");
  assert.equal(pkgSpace.space.description, "P2-T157 全要素无损往返空间");
  assert.equal(pkgSpace.space.defaultAudience, "Internal");
  assert.equal(pkgSpace.space.defaultLocale, "zh-CN");
  assert.equal(pkgSpace.space.coverImageAssetId, assetCover);
  const pkgFolderGuides = pkgSpace.nodes.find((n) => n.originalId === folderGuides);
  assert.equal(pkgFolderGuides.kind, "folder");
  assert.deepEqual(pkgFolderGuides.labels, { "zh-CN": "指南", en: "Guides" });
  assert.equal(pkgFolderGuides.slug, "guides");
  const pkgFolderDeep = pkgSpace.nodes.find((n) => n.originalId === folderDeep);
  assert.deepEqual(pkgFolderDeep.labels, { "zh-CN": "深入", en: "Deep" });
  assert.equal(pkgFolderDeep.parentOriginalId, folderGuides);
  assert.equal(
    pkgSpace.nodes.find((n) => n.originalId === docFull).parentOriginalId,
    folderDeep,
  );
  const pkgDocFullMeta = readZipJson(
    mainPackageBytes,
    `documents/${docFull}/document.json`,
  );
  assert.equal(pkgDocFullMeta.slug, "all-blocks");
  assert.equal(pkgDocFullMeta.reviewDate, "2027-01-15");
  assert.equal(pkgDocFullMeta.expirationDate, "2027-12-31");
  assert.equal(pkgDocFullMeta.ownerUserId, adminUserId);
  const pkgFullZh = readZipJson(
    mainPackageBytes,
    `documents/${docFull}/variants/zh-CN.json`,
  );
  const pkgFullEn = readZipJson(
    mainPackageBytes,
    `documents/${docFull}/variants/en.json`,
  );
  assert.equal(pkgFullZh.title, "全部 23 块文档");
  assert.equal(pkgFullZh.audience, "Internal");
  assert.equal(pkgFullEn.title, "All 23 Blocks");
  assert.equal(pkgFullEn.audience, "Public");
  assert.deepEqual(pkgFullZh.body, fullBody);
  assert.deepEqual(pkgFullEn.body, fullBody);
  const pkgAssets = readZipJson(mainPackageBytes, "resources/assets.json");
  const pkgDrawings = readZipJson(mainPackageBytes, "resources/drawings.json");
  const pkgSnippets = readZipJson(mainPackageBytes, "resources/snippets.json");
  assert.equal(pkgAssets.length, 6);
  assert.equal(pkgDrawings.length, 2);
  assert.equal(pkgSnippets.length, 2);
  const pkgMainDrawing = pkgDrawings.find((d) => d.originalId === drawingMain);
  assert.equal(pkgMainDrawing.version, 2, "only exact drawing version 2 is packaged");
  assert.equal(pkgMainDrawing.schemaSha256, sha256Hex(drawingSchemaV2));
  assert.equal(pkgMainDrawing.svgSha256, sha256Hex(drawingSvgV2));
  assert.equal(pkgMainDrawing.pngSha256, sha256Hex(drawingPngV2));
  assert.ok(!pkgDrawings.some((d) => d.originalId === drawingMain && d.version === 1));
  const pkgSharedSnippet = pkgSnippets.find((s) => s.originalId === snippetShared);
  assert.equal(pkgSharedSnippet.revision, 2, "exact approved snippet revision 2");
  assert.ok(
    pkgSharedSnippet.variants.some((v) =>
      JSON.stringify(v.body).includes("Shared Disclaimer Rev2"),
    ),
  );
  assert.ok(
    !JSON.stringify(pkgSharedSnippet).includes("OLD SNIPPET REV1"),
    "snippet rev1 must not leak into package",
  );
  assert.ok(
    pkgAssets.some((a) => a.originalId === assetSnip),
    "transitive snippet image asset must be packaged",
  );
  assert.ok(
    pkgAssets.some(
      (a) => a.originalId === assetImg && a.folderName === "Architecture",
    ),
  );
  assert.ok(
    pkgAssets.some((a) => a.originalId === assetPdf && a.folderName === "Attachments"),
  );
  assert.ok(
    pkgAssets.some((a) => a.originalId === assetJson && a.folderName === "Attachments"),
  );
  assert.ok(
    pkgAssets.some(
      (a) => a.originalId === assetCover && a.defaultAltText === "Space Cover",
    ),
  );
  markPass(
    "源空间原生包结构/统计/清单 SHA-256/全 23 块/精确版本/多语种/Folder labels/封面图核验通过",
  );

  // Project B 级预检 + 提交新建 Space（slug 撞车触发 -2 避让）
  const mainPreview = await uploadApi(
    adminCookie,
    `/projects/${projectB}/spaces/import/preview`,
    {
      fields: {
        fileName: "full-space.dfpkg",
        contentSha256: sha256Hex(mainPackageBytes),
      },
      file: {
        fileName: "full-space.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: mainPackageBytes,
      },
    },
  );
  assert.equal(mainPreview.status, 200, mainPreview.raw.slice(0, 800));
  const mainPreviewBody = mainPreview.body;
  assert.equal(mainPreviewBody.state, "ready");
  assert.equal(mainPreviewBody.format, "native_package");
  assert.equal(mainPreviewBody.kind, "space");
  assert.equal(mainPreviewBody.scope, "full");
  assert.equal(mainPreviewBody.contentMode, "working_copy");
  assert.deepEqual(mainPreviewBody.locales, ["en", "zh-CN"]);
  assert.equal(mainPreviewBody.documentCount, 4);
  assert.equal(mainPreviewBody.variantCount, 5);
  assert.equal(mainPreviewBody.folderCount, 3);
  assert.equal(mainPreviewBody.resources.assetsCreated, 6);
  assert.equal(mainPreviewBody.resources.assetsReused, 0);
  assert.equal(mainPreviewBody.resources.drawingsCreated, 2);
  assert.equal(mainPreviewBody.resources.snippetsCreated, 2);
  assert.equal(mainPreviewBody.resources.snippetsReused, 0);
  assert.equal(mainPreviewBody.missingSnippets.length, 2);
  assert.equal(mainPreviewBody.requiresReviewerForSnippets, false);
  assert.deepEqual(mainPreviewBody.blockingErrors, []);
  assert.equal(mainPreviewBody.spaceSummary.resolvedSlug, "full-space-2");
  assert.ok(
    mainPreviewBody.slugAdjustments.some(
      (a) =>
        a.kind === "space" &&
        a.originalSlug === "full-space" &&
        a.resolvedSlug === "full-space-2",
    ),
  );
  assert.ok(
    mainPreviewBody.warnings.some((w) => w.code === "slug_disambiguated"),
  );
  assert.ok(mainPreviewBody.previewJobId);
  const mainCommit = await ok(
    adminCookie,
    "POST",
    `/projects/${projectB}/spaces/import/commit`,
    { previewJobId: mainPreviewBody.previewJobId },
  );
  assert.equal(mainCommit.status, 202);
  const mainJob = await pollJob(adminCookie, mainCommit.body.jobId);
  assert.equal(mainJob.status, "succeeded", JSON.stringify(mainJob));
  assert.equal(mainJob.jobType, "import_new_space_native");
  const mainResult = mainJob.importResult;
  assert.ok(mainResult?.createdSpaceId, "createdSpaceId missing");
  assert.equal(mainResult.documentsCreated, 4);
  assert.equal(mainResult.foldersCreated, 3);
  assert.equal(mainResult.variantsCreated, 5);
  assert.equal(mainResult.assetsUploaded, 6);
  assert.equal(mainResult.assetsReused, 0);
  assert.equal(mainResult.drawingsCreated, 2);
  assert.equal(mainResult.snippetsCreated, 2);
  assert.ok(mainResult.linksResolved >= 2);
  assert.equal(mainResult.linksUnresolved, 0);
  const mainSpaceId = mainResult.createdSpaceId;
  const mainSpaceRow = queryJSON(
    `SELECT json_build_object('id',id,'name',name,'slug',slug,'description',description,
      'defaultAudience',default_audience,'defaultLocale',default_locale,
      'coverImageAssetId',cover_image_asset_id,'lifecycle',lifecycle)
     FROM spaces WHERE id=${literal(mainSpaceId)}`,
  );
  assert.equal(mainSpaceRow.name, "全家桶知识空间");
  assert.equal(mainSpaceRow.slug, "full-space-2");
  assert.equal(mainSpaceRow.description, "P2-T157 全要素无损往返空间");
  assert.equal(mainSpaceRow.defaultAudience, "Internal");
  assert.equal(mainSpaceRow.defaultLocale, "zh-CN");
  assert.equal(mainSpaceRow.lifecycle, "active");
  markPass(
    "Project B 级原生包预检（4 文档/5 变体/3 目录/6 素材/2 画板/2 片段 + slug -2 避让）与 Worker 原子落库成功",
  );

  // 读取导入后的文档、变体与资源映射
  const targetDocRows = queryJSON(
    `SELECT COALESCE(json_agg(json_build_object(
      'id',d.id,'slug',d.slug,'ownerUserId',d.owner_user_id,
      'reviewDate',to_char(d.review_date,'YYYY-MM-DD'),'expirationDate',to_char(d.expiration_date,'YYYY-MM-DD'))), '[]'::json)
     FROM documents d WHERE d.space_id=${literal(mainSpaceId)} AND d.deleted_at IS NULL`,
  );
  const targetDocBySlug = Object.fromEntries(targetDocRows.map((d) => [d.slug, d]));
  for (const slug of ["all-blocks", "target-doc", "draft-only", "secret-doc"]) {
    assert.ok(targetDocBySlug[slug], `imported document missing: ${slug}`);
  }
  const newDocFull = targetDocBySlug["all-blocks"];
  const newDocTarget = targetDocBySlug["target-doc"];
  const newDocDraft = targetDocBySlug["draft-only"];
  const newDocSecret = targetDocBySlug["secret-doc"];
  assert.equal(newDocFull.reviewDate, "2027-01-15");
  assert.equal(newDocFull.expirationDate, "2027-12-31");
  assert.equal(newDocFull.ownerUserId, adminUserId);
  assert.notEqual(newDocFull.id, docFull);
  assert.notEqual(newDocTarget.id, docTarget);
  assert.equal(
    Number(
      query(
        `SELECT count(*) FROM document_revisions dr JOIN documents d ON d.id=dr.document_id WHERE d.space_id=${literal(mainSpaceId)}`,
      ),
    ),
    0,
    "native import must never create document_revisions",
  );
  const variantStates = queryJSON(
    `SELECT json_agg(json_build_object('documentId',v.document_id,'locale',v.locale,
       'editorialState',v.editorial_state,'approvedRevision',v.approved_revision)) AS rows
     FROM document_variants v JOIN documents d ON d.id=v.document_id
     WHERE d.space_id=${literal(mainSpaceId)} AND v.deleted_at IS NULL`,
  );
  assert.ok(variantStates.length === 5);
  assert.ok(
    variantStates.every(
      (v) => v.editorialState === "draft" && v.approvedRevision === null,
    ),
    "all imported variants must be draft working copies",
  );

  // Asset dedup/creation mapping + byte verification from real RustFS
  const targetAssets = queryJSON(
    `SELECT COALESCE(json_agg(json_build_object(
       'id',a.id,'name',a.name,'defaultAltText',a.default_alt_text,
       'folderName',f.name,'mediaType',v.media_type,'byteSize',v.byte_size,
       'sha256',v.sha256,'objectKey',v.object_key)), '[]'::json)
     FROM assets a JOIN asset_versions v ON v.asset_id=a.id AND v.version=1
     LEFT JOIN asset_folders f ON f.id=a.folder_id
     WHERE a.project_id=${literal(projectB)}`,
  );
  const targetAssetByName = Object.fromEntries(targetAssets.map((a) => [a.name, a]));
  const assetSpec = {
    [assetCover]: { name: "cover.png", bytes: coverBytes, media: "image/png", alt: "Space Cover", folder: "Brand" },
    [assetImg]: { name: "diagram.png", bytes: imageBytes, media: "image/png", alt: "架构示意图", folder: "Architecture" },
    [assetPdf]: { name: "spec.pdf", bytes: pdfBytes, media: "application/pdf", alt: "规格说明", folder: "Attachments" },
    [assetJson]: { name: "data.json", bytes: jsonBytes, media: "application/json", alt: "数据样例", folder: "Attachments" },
    [assetSnip]: { name: "snippet-image.png", bytes: snipImageBytes, media: "image/png", alt: "片段配图", folder: "Snippets" },
    [assetSecret]: { name: "secret.bin", bytes: secretBytes, media: "application/octet-stream", alt: "Secret", folder: null },
  };
  const assetMap = {};
  for (const [srcId, spec] of Object.entries(assetSpec)) {
    const row = targetAssetByName[spec.name];
    assert.ok(row, `imported asset missing: ${spec.name}`);
    assert.notEqual(row.id, srcId);
    assert.equal(row.mediaType, spec.media);
    assert.equal(row.byteSize, spec.bytes.length);
    assert.equal(row.sha256, sha256Hex(spec.bytes));
    assert.equal(row.defaultAltText, spec.alt);
    assert.equal(row.folderName, spec.folder);
    const actual = await s3GetObject(row.objectKey);
    assert.equal(actual.length, spec.bytes.length);
    assert.ok(actual.equals(spec.bytes), `asset bytes mismatch: ${spec.name}`);
    assetMap[srcId] = row.id;
  }
  assert.equal(mainSpaceRow.coverImageAssetId, assetMap[assetCover]);
  markPass(
    "导入后 6 项资产全部新建且字节/SHA-256/默认替代文本/素材目录与源完全一致，封面图正确重映射",
  );

  // Drawing exact-version -> new v1 remap + byte verification
  const targetDrawings = queryJSON(
    `SELECT COALESCE(json_agg(json_build_object(
       'id',d.id,'title',d.title,'version',r.version,
       'schemaKey',r.schema_object_key,'schemaSha',r.schema_sha256,
       'svgKey',r.svg_object_key,'svgSha',r.svg_sha256,
       'pngKey',r.png_object_key,'pngSha',r.png_sha256,
       'widthPx',r.width_px,'heightPx',r.height_px,'extractedText',r.extracted_text)), '[]'::json)
     FROM drawings d JOIN drawing_revisions r ON r.drawing_id=d.id AND r.version=d.current_version
     WHERE d.project_id=${literal(projectB)}`,
  );
  const targetDrawingByTitle = Object.fromEntries(
    targetDrawings.map((d) => [d.title, d]),
  );
  const expectedDrawings = [
    {
      title: "Arch Diagram",
      width: 120,
      height: 80,
      extracted: "Arch Diagram Flow",
      schema: drawingSchemaV2,
      svg: drawingSvgV2,
      png: drawingPngV2,
    },
    {
      title: "Secret Diagram",
      width: 40,
      height: 40,
      extracted: SECRET_DRAWING_MARKER,
      schema: secretSchema,
      svg: secretSvg,
      png: null,
    },
  ];
  const drawingMap = {};
  for (const expected of expectedDrawings) {
    const row = targetDrawingByTitle[expected.title];
    assert.ok(row, `imported drawing missing: ${expected.title}`);
    assert.equal(row.version, 1);
    assert.equal(row.widthPx, expected.width);
    assert.equal(row.heightPx, expected.height);
    assert.equal(row.extractedText, expected.extracted);
    assert.equal(row.schemaSha, sha256Hex(expected.schema));
    assert.equal(row.svgSha, sha256Hex(expected.svg));
    assert.ok((await s3GetObject(row.schemaKey)).equals(expected.schema));
    assert.ok((await s3GetObject(row.svgKey)).equals(expected.svg));
    if (expected.png) {
      assert.equal(row.pngSha, sha256Hex(expected.png));
      assert.ok((await s3GetObject(row.pngKey)).equals(expected.png));
    } else {
      assert.equal(row.pngSha, null);
    }
  }
  drawingMap[`${drawingMain}@2`] = {
    drawingId: targetDrawingByTitle["Arch Diagram"].id,
    version: 1,
  };
  drawingMap[`${drawingSecret}@1`] = {
    drawingId: targetDrawingByTitle["Secret Diagram"].id,
    version: 1,
  };
  markPass(
    "精确版本 drawingBlock 导出仅含 v2，导入新建 v1 并完成 Schema/SVG/PNG 字节与引用重映射",
  );

  // Snippets: admin auto-create & approve revision 1, remap exact snippetRef
  const targetSnippets = queryJSON(
    `SELECT COALESCE(json_agg(json_build_object(
      'id',s.id,'name',s.name,
      'revisions',(SELECT json_agg(json_build_object(
         'revision',r.revision_no,'locale',r.locale,'body',r.body,
         'approvedAt',r.approved_at IS NOT NULL,'approvedBy',r.approved_by))
       FROM snippet_revisions r WHERE r.snippet_id=s.id))), '[]'::json)
     FROM snippets s WHERE s.project_id=${literal(projectB)}`,
  );
  const targetSnippetByName = Object.fromEntries(
    targetSnippets.map((s) => [s.name, s]),
  );
  const expectedSnippetShared = remapExpectedBody(snippetSharedBody, {
    assets: assetMap,
  });
  const expectedSnippetSecret = snippetSecretBody;
  for (const [name, expectedBody] of [
    ["Shared Disclaimer", expectedSnippetShared],
    ["Secret Snippet", expectedSnippetSecret],
  ]) {
    const row = targetSnippetByName[name];
    assert.ok(row, `imported snippet missing: ${name}`);
    assert.ok(row.revisions.length >= 1);
    assert.ok(row.revisions.every((r) => r.revision === 1));
    assert.ok(row.revisions.every((r) => r.approvedAt && r.approvedBy === adminUserId));
    for (const rev of row.revisions) {
      assert.deepEqual(rev.body, expectedBody, `snippet ${name} ${rev.locale} body`);
    }
  }
  assert.equal(targetSnippetByName["Shared Disclaimer"].revisions.length, 2);
  const snippetMap = {
    [`${snippetShared}@2`]: {
      snippetId: targetSnippetByName["Shared Disclaimer"].id,
      revision: 1,
    },
    [`${snippetSecret}@1`]: {
      snippetId: targetSnippetByName["Secret Snippet"].id,
      revision: 1,
    },
  };
  assert.ok(
    !JSON.stringify(targetSnippets).includes("OLD SNIPPET REV1"),
    "snippet rev1 old body must not be imported",
  );
  markPass(
    "精确已批准 snippetRef 重映射：管理员自动新建并批准 Snippet revision 1，多语种正文与传递资源无损",
  );

  // Verify every imported document body, block ID list, metadata and ghost refs
  const importedDocs = queryJSON(
    `SELECT COALESCE(json_agg(json_build_object(
      'id',d.id,'slug',d.slug,'ownerUserId',d.owner_user_id,
      'variants',(SELECT json_agg(json_build_object(
         'locale',w.locale,'title',w.title,'audience',w.audience,'body',w.body))
       FROM document_working_copies w WHERE w.document_id=d.id)
    )), '[]'::json) FROM documents d WHERE d.space_id=${literal(mainSpaceId)}`,
  );
  const importedDocBySlug = Object.fromEntries(importedDocs.map((d) => [d.slug, d]));
  const maps = {
    docs: {
      [docTarget]: newDocTarget.id,
    },
    assets: assetMap,
    drawings: drawingMap,
    snippets: snippetMap,
  };
  const expectedFullBody = remapExpectedBody(fullBody, maps);
  const expectedSecretBody = remapExpectedBody(secretBody, maps);
  const expectedDocs = {
    "all-blocks": {
      zh: expectedFullBody,
      en: expectedFullBody,
      titles: { "zh-CN": "全部 23 块文档", en: "All 23 Blocks" },
      audiences: { "zh-CN": "Internal", en: "Public" },
    },
    "target-doc": {
      zh: targetBody,
      titles: { "zh-CN": "目标文档" },
      audiences: { "zh-CN": "Internal" },
    },
    "draft-only": {
      zh: unapprovedBody,
      titles: { "zh-CN": "未批准草稿" },
      audiences: { "zh-CN": "Internal" },
    },
    "secret-doc": {
      zh: expectedSecretBody,
      titles: { "zh-CN": "秘密文档" },
      audiences: { "zh-CN": "Private" },
    },
  };
  const coverage = collectKDocNodeCoverage(fullBody);
  assert.equal(coverage.blocks.length, 23, `KDoc block coverage: ${coverage.blocks}`);
  assert.equal(coverage.inlines.length, 4, `KDoc inline coverage: ${coverage.inlines}`);
  assert.equal(coverage.marks.length, 9, `KDoc mark coverage: ${coverage.marks}`);
  const sourceBlockIds = collectNodeIds(fullBody);
  for (const [slug, spec] of Object.entries(expectedDocs)) {
    const row = importedDocBySlug[slug];
    assert.ok(row, `imported doc missing ${slug}`);
    const byLocale = Object.fromEntries(row.variants.map((v) => [v.locale, v]));
    for (const [locale, title] of Object.entries(spec.titles)) {
      const variant = byLocale[locale];
      assert.ok(variant, `missing variant ${slug}/${locale}`);
      assert.equal(variant.title, title);
      assert.equal(variant.audience, spec.audiences[locale]);
      const expected = locale === "en" ? spec.en ?? spec.zh : spec.zh;
      assert.deepEqual(variant.body, expected, `${slug}/${locale} body mismatch`);
      if (slug === "all-blocks") {
        assert.deepEqual(
          collectNodeIds(variant.body),
          sourceBlockIds,
          `${slug}/${locale} block IDs must be preserved exactly`,
        );
      }
    }
  }
  const fullZh = importedDocBySlug["all-blocks"].variants.find((v) => v.locale === "zh-CN").body;
  const flatFull = [];
  const walkBody = (node) => {
    if (Array.isArray(node)) {
      node.forEach(walkBody);
      return;
    }
    if (!node || typeof node !== "object") return;
    flatFull.push(node);
    if (Array.isArray(node.marks)) walkBody(node.marks);
    if (Array.isArray(node.content)) walkBody(node.content);
  };
  walkBody(fullZh);
  const docLink = flatFull.find((n) => n.type === "documentLink");
  assert.ok(docLink);
  assert.equal(docLink.attrs.documentId, newDocTarget.id);
  assert.equal(docLink.attrs.blockId, "blk_target_2");
  assert.equal(docLink.attrs.occurrenceId, "occ_101");
  const docRef = flatFull.find((n) => n.type === "documentRef");
  assert.equal(docRef.attrs.documentId, newDocTarget.id);
  assert.equal(docRef.attrs.blockId, "blk_target_2");
  const snippetRefNode = flatFull.find((n) => n.type === "snippetRef");
  assert.equal(snippetRefNode.attrs.snippetId, snippetMap[`${snippetShared}@2`].snippetId);
  assert.equal(snippetRefNode.attrs.revision, 1);
  const drawingNode = flatFull.find((n) => n.type === "drawingBlock");
  assert.equal(drawingNode.attrs.drawingId, drawingMap[`${drawingMain}@2`].drawingId);
  assert.equal(drawingNode.attrs.version, 1);
  const imageNode = flatFull.find((n) => n.type === "image");
  assert.equal(imageNode.attrs.assetId, assetMap[assetImg]);
  const attachmentNodes = flatFull.filter((n) => n.type === "attachment");
  assert.deepEqual(
    attachmentNodes.map((n) => n.attrs.assetId).sort(),
    [assetMap[assetJson], assetMap[assetPdf]].sort(),
  );
  const apiRefNode = flatFull.find((n) => n.type === "apiRef");
  assert.deepEqual(apiRefNode.attrs, {
    apiDefinitionId: "api-p2t157",
    operationId: "getUser",
  });
  const mentionNode = flatFull.find((n) => n.type === "mention");
  assert.equal(mentionNode.attrs.userId, adminUserId);
  markPass(
    "全 23 类 KDoc 块 + 4 Inline + 9 Mark + 嵌套容器 + 复杂表格 + 互链重映射：导入正文逐字段与源等价、Block ID 全保留",
  );

  // Tree shape / folder labels compare source vs target
  const treeSnapshot = (spaceId) => {
    const rows = queryJSON(
      `SELECT COALESCE(json_agg(json_build_object(
        'id',n.id,'kind',n.kind,'parent',n.parent_node_id,'position',n.position,
        'name',n.name,'slug',n.slug,'labels',n.labels,'docSlug',d.slug)), '[]'::json)
       FROM space_nodes n LEFT JOIN documents d ON d.id=n.document_id
       WHERE n.space_id=${literal(spaceId)}`,
    );
    const byParent = new Map();
    for (const row of rows) {
      const key = row.parent ?? "root";
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key).push(row);
    }
    for (const list of byParent.values()) {
      list.sort((a, b) => a.position - b.position || String(a.id).localeCompare(String(b.id)));
    }
    const out = [];
    const visit = (parentKey) => {
      for (const row of byParent.get(parentKey) ?? []) {
        out.push({
          kind: row.kind,
          name: row.name,
          slug: row.kind === "folder" ? row.slug : null,
          labels: row.kind === "folder" ? row.labels : {},
          docSlug: row.docSlug,
          position: row.position,
        });
        visit(row.id);
      }
    };
    visit("root");
    return out;
  };
  const sourceTree = treeSnapshot(spaceA);
  const targetTree = treeSnapshot(mainSpaceId);
  assert.deepEqual(targetTree, sourceTree, "imported tree shape/labels/slugs mismatch");
  assert.equal(targetTree.find((n) => n.kind === "folder" && n.slug === "empty-folder").labels["zh-CN"], "空目录");
  assert.equal(targetTree.find((n) => n.kind === "folder" && n.slug === "deep").labels.en, "Deep");
  markPass(
    "导入后目录树/位置/文件夹 slug/Folder 多语言 labels 与源 100% 一致",
  );

  // Imported doc can save + freeze + submit + approve through real APIs
  const reSave = await saveDocumentDraft(
    adminCookie,
    newDocFull.id,
    expectedFullBody,
    "全部 23 块文档",
    "zh-CN",
  );
  assert.equal(reSave.status, 200, `imported doc re-save failed: ${reSave.raw}`);
  assert.equal(
    query(`SELECT count(*) FROM document_revisions WHERE document_id=${literal(newDocFull.id)}`),
    "0",
  );
  const frozen = await freezeRevision(adminCookie, newDocFull.id, "zh-CN");
  await editorialAction(adminCookie, newDocFull.id, "submit", frozen, "zh-CN");
  await editorialAction(adminCookie, newDocFull.id, "approve", frozen, "zh-CN");
  const approvedDraft = await documentDraft(adminCookie, newDocFull.id, "zh-CN");
  assert.equal(approvedDraft.approvedRevision, 1);
  assert.deepEqual(approvedDraft.body, expectedFullBody);
  assert.equal(
    query(`SELECT editorial_state FROM document_variants WHERE document_id=${literal(newDocFull.id)} AND locale='zh-CN'`),
    "approved",
  );
  markPass(
    "导入文档再次保存 200、冻结修订、提交审核并批准通过（编辑状态 approved，零 422；未自动生成历史修订前为 draft）",
  );
  run.roundtrip = {
    packageBytes: mainPackageBytes.length,
    packageSha256: sha256Hex(mainPackageBytes),
    sourceSpaceId: spaceA,
    importedSpaceId: mainSpaceId,
    importedSpaceSlug: mainSpaceRow.slug,
    importedDocumentId: newDocFull.id,
    documentsCreated: mainResult.documentsCreated,
    variantsCreated: mainResult.variantsCreated,
    foldersCreated: mainResult.foldersCreated,
    assetsUploaded: mainResult.assetsUploaded,
    drawingsCreated: mainResult.drawingsCreated,
    snippetsCreated: mainResult.snippetsCreated,
    linksResolved: mainResult.linksResolved,
    blockIdsPreserved: sourceBlockIds.length,
    all23Blocks: true,
    blockKinds: coverage.blocks,
    inlines: coverage.inlines.length,
    inlineKinds: coverage.inlines,
    marks: coverage.marks.length,
    markKinds: coverage.marks,
    folderLabels: true,
    exactDrawingVersion: 2,
    exactSnippetRevision: 2,
    governanceMetadata: true,
    coverImageRemapped: true,
    draftOnlyOnImport: true,
    reSavedAndApproved: true,
  };

  /* =====================================================================
   * S2: 子树导出/导入已有 Space + 资源去重 + slug 避让 + approved 过滤
   * ===================================================================== */
  const subtreeExport = await exportSpacePackage(editorCookie, spaceA, {
    format: "native_package",
    locale: null,
    locales: null,
    contentMode: "latest_draft",
    rootNodeId: folderGuides,
    pdfOptions: null,
  });
  const subtreePackageBytes = subtreeExport.artifact.buffer;
  const subtreePackagePath = path.join(temp, "subtree.dfpkg");
  fs.writeFileSync(subtreePackagePath, subtreePackageBytes);
  const subtreeManifest = subtreeExport.manifest;
  assert.equal(subtreeManifest.scope, "subtree");
  assert.equal(subtreeManifest.source.rootNodeId, folderGuides);
  assert.equal(subtreeManifest.stats.documentCount, 2);
  assert.equal(subtreeManifest.stats.variantCount, 3);
  assert.equal(subtreeManifest.stats.folderCount, 2);
  assert.equal(subtreeManifest.stats.assetCount, 5);
  assert.equal(subtreeManifest.stats.drawingCount, 1);
  assert.equal(subtreeManifest.stats.snippetCount, 1);
  const subSpaceJson = readZipJson(subtreePackageBytes, "space.json");
  assert.equal(subSpaceJson.nodes[0].originalId, folderGuides);
  assert.equal(subSpaceJson.nodes[0].parentOriginalId, null, "subtree root must be re-rooted");
  assert.deepEqual(subSpaceJson.nodes[0].labels, { "zh-CN": "指南", en: "Guides" });
  assert.ok(
    !readZipEntries(subtreePackageBytes).has(`documents/${docSecret}/document.json`),
    "editor subtree must not include secret document",
  );
  assert.ok(
    !readZipEntries(subtreePackageBytes).has(`documents/${docUnapproved}/document.json`),
    "subtree must exclude out-of-scope document",
  );

  // 导入到 Project A 已有目标 Space：资源/画板/Snippet 全部复用，且 slug 撞车避让
  const subtreePreview = await uploadApi(
    adminCookie,
    `/spaces/${spaceATarget}/import/preview`,
    {
      fields: {
        fileName: "subtree.dfpkg",
        contentSha256: sha256Hex(subtreePackageBytes),
      },
      file: {
        fileName: "subtree.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: subtreePackageBytes,
      },
    },
  );
  assert.equal(subtreePreview.status, 200, subtreePreview.raw.slice(0, 800));
  const subtreePrev = subtreePreview.body;
  assert.equal(subtreePrev.state, "ready");
  assert.equal(subtreePrev.documentCount, 2);
  assert.equal(subtreePrev.variantCount, 3);
  assert.equal(subtreePrev.folderCount, 2);
  assert.equal(subtreePrev.resources.assetsReused, 5);
  assert.equal(subtreePrev.resources.assetsCreated, 0);
  assert.equal(subtreePrev.resources.drawingsReused, 1);
  assert.equal(subtreePrev.resources.drawingsCreated, 0);
  assert.equal(subtreePrev.resources.snippetsReused, 1);
  assert.equal(subtreePrev.resources.snippetsCreated, 0);
  assert.equal(subtreePrev.missingSnippets.length, 0);
  const subAdjust = Object.fromEntries(
    subtreePrev.slugAdjustments.map((a) => [`${a.kind}:${a.originalSlug}`, a.resolvedSlug]),
  );
  assert.equal(subAdjust["folder:guides"], "guides-2");
  assert.equal(subAdjust["document:all-blocks"], "all-blocks-2");
  assert.equal(subAdjust["document:target-doc"], "target-doc-2");
  assert.ok(subtreePrev.warnings.some((w) => w.code === "slug_disambiguated"));
  const subCommit = await uploadApi(
    adminCookie,
    `/spaces/${spaceATarget}/import/commit`,
    {
      fields: {
        source: "native_package_preview",
        previewJobId: subtreePrev.previewJobId,
      },
    },
  );
  assert.equal(subCommit.status, 202, subCommit.raw.slice(0, 800));
  const subJob = await pollJob(adminCookie, subCommit.body.jobId);
  assert.equal(subJob.status, "succeeded", JSON.stringify(subJob));
  assert.equal(subJob.importResult.documentsCreated, 2);
  assert.equal(subJob.importResult.foldersCreated, 2);
  assert.equal(subJob.importResult.variantsCreated, 3);
  assert.equal(subJob.importResult.assetsReused, 5);
  assert.equal(subJob.importResult.assetsUploaded, 0);
  assert.equal(subJob.importResult.drawingsReused, 1);
  assert.equal(subJob.importResult.drawingsCreated, 0);
  assert.equal(subJob.importResult.snippetsReused, 1);
  assert.equal(subJob.importResult.snippetsCreated, 0);
  const subDocs = queryJSON(
    `SELECT COALESCE(json_agg(json_build_object('id',id,'slug',slug)), '[]'::json)
     FROM documents WHERE space_id=${literal(spaceATarget)} AND deleted_at IS NULL`,
  );
  const subDocBySlug = Object.fromEntries(subDocs.map((d) => [d.slug, d]));
  assert.ok(subDocBySlug["all-blocks-2"]);
  assert.ok(subDocBySlug["target-doc-2"]);
  const subImportedFull = queryJSON(
    `SELECT json_build_object('body',w.body,'title',w.title,'audience',w.audience)
     FROM document_working_copies w WHERE w.document_id=${literal(subDocBySlug["all-blocks-2"].id)} AND w.locale='zh-CN'`,
  );
  const subExpectedBody = remapExpectedBody(fullBody, {
    docs: { [docTarget]: subDocBySlug["target-doc-2"].id },
    assets: {
      [assetCover]: assetCover,
      [assetImg]: assetImg,
      [assetPdf]: assetPdf,
      [assetJson]: assetJson,
      [assetSnip]: assetSnip,
    },
    drawings: {
      [`${drawingMain}@2`]: { drawingId: drawingMain, version: 2 },
    },
    snippets: {
      [`${snippetShared}@2`]: { snippetId: snippetShared, revision: 2 },
    },
  });
  assert.deepEqual(subImportedFull.body, subExpectedBody);
  assert.deepEqual(collectNodeIds(subImportedFull.body), collectNodeIds(fullBody));
  const subFolderRows = queryJSON(
    `SELECT COALESCE(json_agg(json_build_object('id',id,'name',name,'slug',slug,'parent',parent_node_id,'labels',labels)), '[]'::json)
     FROM space_nodes WHERE space_id=${literal(spaceATarget)} AND kind='folder'`,
  );
  const subRootFolder = subFolderRows.find((f) => f.slug === "guides-2");
  assert.ok(subRootFolder);
  assert.equal(subRootFolder.parent, null);
  assert.deepEqual(subRootFolder.labels, { "zh-CN": "指南", en: "Guides" });
  const subDeepFolder = subFolderRows.find((f) => f.slug === "deep");
  assert.ok(subDeepFolder);
  assert.equal(subDeepFolder.parent, subRootFolder.id);
  assert.deepEqual(subDeepFolder.labels, { "zh-CN": "深入", en: "Deep" });
  const preexistingCounts = queryJSON(
    `SELECT json_build_object(
      'assets',(SELECT count(*) FROM assets WHERE project_id=${literal(projectA)}),
      'drawings',(SELECT count(*) FROM drawings WHERE project_id=${literal(projectA)}),
      'snippets',(SELECT count(*) FROM snippets WHERE project_id=${literal(projectA)}))`,
  );
  assert.equal(preexistingCounts.assets, 7);
  assert.equal(preexistingCounts.drawings, 2);
  assert.equal(preexistingCounts.snippets, 3);
  markPass(
    "子树导出重根 + 已有 Space 导入：Asset/Drawing/Snippet 全部复用零新增，folder/doc slug -2 避让与重映射正文等价",
  );

  // contentMode=approved 过滤未批准变体 + 保留空目录骨架（editor）
  const approvedExport = await exportSpacePackage(editorCookie, spaceA, {
    format: "native_package",
    locale: null,
    locales: null,
    contentMode: "approved",
    rootNodeId: null,
    pdfOptions: null,
  });
  const approvedPackageBytes = approvedExport.artifact.buffer;
  const approvedPackagePath = path.join(temp, "approved.dfpkg");
  fs.writeFileSync(approvedPackagePath, approvedPackageBytes);
  const approvedManifest = approvedExport.manifest;
  assert.equal(approvedManifest.contentMode, "approved");
  assert.deepEqual(approvedManifest.locales, ["zh-CN"]);
  assert.equal(approvedManifest.stats.documentCount, 2);
  assert.equal(approvedManifest.stats.variantCount, 2);
  assert.equal(approvedManifest.stats.folderCount, 3);
  assert.equal(approvedManifest.stats.skippedUnapprovedCount, 2);
  assert.equal(approvedManifest.stats.drawingCount, 1);
  assert.equal(approvedManifest.stats.snippetCount, 1);
  const approvedSpaceJson = readZipJson(approvedPackageBytes, "space.json");
  const approvedEmptyFolder = approvedSpaceJson.nodes.find(
    (n) => n.originalId === folderEmpty,
  );
  assert.ok(approvedEmptyFolder, "approved filter must keep empty folder skeleton");
  assert.deepEqual(approvedEmptyFolder.labels, { "zh-CN": "空目录", en: "Empty" });
  assert.ok(
    !approvedSpaceJson.nodes.some((n) => n.originalId === docUnapproved),
    "unapproved-only document must be skipped",
  );
  assert.ok(
    !approvedSpaceJson.nodes.some((n) => n.originalId === docSecret),
    "editor approved export must not leak secret doc",
  );
  const approvedDocEntries = [...readZipEntries(approvedPackageBytes).keys()].filter((n) =>
    n.startsWith("documents/") && n.endsWith("/document.json"),
  );
  assert.equal(approvedDocEntries.length, 2);
  const approvedFullZh = readZipJson(
    approvedPackageBytes,
    `documents/${docFull}/variants/zh-CN.json`,
  );
  assert.equal(approvedFullZh.sourceState, "approved");
  assert.equal(approvedFullZh.sourceRevisionNo, 1);
  assert.ok(
    !readZipEntries(approvedPackageBytes).has(`documents/${docFull}/variants/en.json`),
    "unapproved en variant must be skipped in approved mode",
  );
  assert.ok(
    approvedExport.job.warnings.some((w) => w.code === "no_approved_revision"),
    "approved export must report no_approved_revision warning",
  );

  const approvedPreview = await uploadApi(
    adminCookie,
    `/projects/${projectB}/spaces/import/preview`,
    {
      fields: {
        fileName: "approved.dfpkg",
        contentSha256: sha256Hex(approvedPackageBytes),
      },
      file: {
        fileName: "approved.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: approvedPackageBytes,
      },
    },
  );
  assert.equal(approvedPreview.status, 200, approvedPreview.raw.slice(0, 800));
  const approvedPrev = approvedPreview.body;
  assert.equal(approvedPrev.state, "ready");
  assert.equal(approvedPrev.contentMode, "approved");
  assert.equal(approvedPrev.documentCount, 2);
  assert.equal(approvedPrev.variantCount, 2);
  assert.equal(approvedPrev.folderCount, 3);
  const approvedCommit = await ok(
    adminCookie,
    "POST",
    `/projects/${projectB}/spaces/import/commit`,
    {
      previewJobId: approvedPrev.previewJobId,
      name: "已批准导入空间",
      slug: "approved-import-space",
    },
  );
  const approvedJob = await pollJob(adminCookie, approvedCommit.body.jobId);
  assert.equal(approvedJob.status, "succeeded", JSON.stringify(approvedJob));
  const approvedSpaceId = approvedJob.importResult.createdSpaceId;
  assert.ok(approvedSpaceId);
  assert.equal(approvedJob.importResult.documentsCreated, 2);
  assert.equal(approvedJob.importResult.variantsCreated, 2);
  assert.equal(approvedJob.importResult.foldersCreated, 3);
  assert.equal(
    query(
      `SELECT count(*) FROM document_revisions dr JOIN documents d ON d.id=dr.document_id WHERE d.space_id=${literal(approvedSpaceId)}`,
    ),
    "0",
  );
  const approvedStates = queryJSON(
    `SELECT COALESCE(json_agg(json_build_object('state',v.editorial_state,'approved',v.approved_revision)),'[]'::json)
     FROM document_variants v JOIN documents d ON d.id=v.document_id WHERE d.space_id=${literal(approvedSpaceId)}`,
  );
  assert.ok(approvedStates.length === 2);
  assert.ok(
    approvedStates.every((s) => s.state === "draft" && s.approved === null),
    "approved package import still lands as drafts only",
  );
  const approvedFolderRows = queryJSON(
    `SELECT COALESCE(json_agg(json_build_object('id',id,'name',name,'slug',slug,'labels',labels)), '[]'::json)
     FROM space_nodes WHERE space_id=${literal(approvedSpaceId)} AND kind='folder'`,
  );
  const approvedEmptyRow = approvedFolderRows.find((f) => f.name === "空目录");
  assert.ok(approvedEmptyRow);
  assert.deepEqual(approvedEmptyRow.labels, { "zh-CN": "空目录", en: "Empty" });
  assert.equal(
    query(
      `SELECT count(*) FROM space_nodes WHERE space_id=${literal(approvedSpaceId)} AND parent_node_id=${literal(approvedEmptyRow.id)}`,
    ),
    "0",
    "empty folder must stay empty after approved filter",
  );
  markPass(
    "contentMode=approved 过滤未批准变体（skipped=2 + 告警）并保留 Folder labels 空目录骨架；导入仍只落 draft 零 Revision",
  );

  /* =====================================================================
   * S3: 单文档多语种覆盖（selectedLocales / If-Match 428/412 / Space 包拦截）
   * ===================================================================== */
  const auxExport = await exportDocumentPackage(adminCookie, docAux, {
    format: "native_package",
    source: "working_copy",
    revision: null,
    locales: ["zh-CN", "en"],
  });
  const auxPackageBytes = auxExport.buffer;
  const auxPackagePath = path.join(temp, "aux-doc.dfpkg");
  fs.writeFileSync(auxPackagePath, auxPackageBytes);
  const auxManifest = readZipJson(auxPackageBytes, "manifest.json");
  assert.equal(auxManifest.kind, "document");
  assert.equal(auxManifest.scope, "document");
  assert.deepEqual(auxManifest.locales, ["en", "zh-CN"]);
  assert.equal(auxManifest.stats.documentCount, 1);
  assert.equal(auxManifest.stats.variantCount, 2);
  assert.equal(auxExport.headers.get("content-type"), "application/vnd.docfabric.package+zip");
  assert.ok(auxExport.headers.get("content-disposition")?.includes(".dfpkg"));

  // Space 包在单文档编辑器入口与新建 Space 入口均被语义拦截
  const spaceOnDoc = await uploadApi(
    adminCookie,
    `/documents/${docBMulti}/import/preview?locale=zh-CN`,
    {
      fields: { fileName: "full-space.dfpkg" },
      file: {
        fileName: "full-space.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: mainPackageBytes,
      },
    },
  );
  assert.equal(spaceOnDoc.status, 422);
  assert.equal(problemCode(spaceOnDoc), "INVALID_PACKAGE_KIND");
  const docOnProjectNewSpace = await uploadApi(
    adminCookie,
    `/projects/${projectB}/spaces/import/preview`,
    {
      fields: { fileName: "aux-doc.dfpkg" },
      file: {
        fileName: "aux-doc.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: auxPackageBytes,
      },
    },
  );
  assert.equal(docOnProjectNewSpace.status, 422);
  assert.equal(problemCode(docOnProjectNewSpace), "INVALID_PACKAGE_KIND");

  const docPreview1 = await uploadApi(
    adminCookie,
    `/documents/${docBMulti}/import/preview?locale=zh-CN`,
    {
      fields: {
        fileName: "aux-doc.dfpkg",
      },
      file: {
        fileName: "aux-doc.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: auxPackageBytes,
      },
    },
  );
  assert.equal(docPreview1.status, 200, docPreview1.raw.slice(0, 800));
  assert.ok(docPreview1.etag, "native doc preview must return strong ETag");
  assert.equal(docPreview1.body.format, "native_package");
  assert.equal(docPreview1.body.documentId, docBMulti);
  assert.equal(docPreview1.body.nativeVariants.length, 2);
  assert.ok(docPreview1.body.nativeVariants.every((v) => v.existsInTarget));
  assert.equal(docPreview1.body.requiresReviewerForSnippets, false);

  const applyNoMatch = await uploadApi(
    adminCookie,
    `/documents/${docBMulti}/import/apply?locale=zh-CN`,
    {
      fields: {
        fileName: "aux-doc.dfpkg",
        sourceSha256: sha256Hex(auxPackageBytes),
        selectedLocales: "en",
      },
      file: {
        fileName: "aux-doc.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: auxPackageBytes,
      },
    },
  );
  assert.equal(applyNoMatch.status, 428, applyNoMatch.raw.slice(0, 400));

  // 模拟并发编辑：预览后修改目标草稿，旧 ETag 应用必须 412
  const concurrentBody = kdoc(paragraph("bmulti_p", [text("CONCURRENT_EDIT_AFTER_PREVIEW")]));
  await saveDocumentDraft(
    adminCookie,
    docBMulti,
    concurrentBody,
    "多语言覆盖目标",
    "zh-CN",
  );
  const applyStale = await uploadApi(
    adminCookie,
    `/documents/${docBMulti}/import/apply?locale=zh-CN`,
    {
      fields: {
        fileName: "aux-doc.dfpkg",
        sourceSha256: sha256Hex(auxPackageBytes),
        selectedLocales: "en",
      },
      file: {
        fileName: "aux-doc.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: auxPackageBytes,
      },
      extraHeaders: { "If-Match": docPreview1.etag },
    },
  );
  assert.equal(applyStale.status, 412, applyStale.raw.slice(0, 400));
  assert.equal(problemCode(applyStale), "DOCUMENT_CONFLICT");

  const previewForEn = await uploadApi(
    adminCookie,
    `/documents/${docBMulti}/import/preview?locale=zh-CN`,
    {
      fields: { fileName: "aux-doc.dfpkg" },
      file: {
        fileName: "aux-doc.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: auxPackageBytes,
      },
    },
  );
  assert.equal(previewForEn.status, 200);
  const applyEn = await uploadApi(
    adminCookie,
    `/documents/${docBMulti}/import/apply?locale=zh-CN`,
    {
      fields: {
        fileName: "aux-doc.dfpkg",
        sourceSha256: sha256Hex(auxPackageBytes),
        selectedLocales: "en",
      },
      file: {
        fileName: "aux-doc.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: auxPackageBytes,
      },
      extraHeaders: { "If-Match": previewForEn.etag },
    },
  );
  assert.equal(applyEn.status, 200, applyEn.raw.slice(0, 800));
  const afterEn = queryJSON(
    `SELECT json_build_object(
      'zh', (SELECT json_build_object('title',title,'audience',audience,'body',body) FROM document_working_copies WHERE document_id=${literal(docBMulti)} AND locale='zh-CN'),
      'en', (SELECT json_build_object('title',title,'audience',audience,'body',body) FROM document_working_copies WHERE document_id=${literal(docBMulti)} AND locale='en'))`,
  );
  assert.deepEqual(afterEn.en.body, buildAuxDocBody("en"));
  assert.equal(afterEn.en.title, "Target Multi EN", "existing en title preserved");
  assert.equal(afterEn.en.audience, "Public");
  assert.deepEqual(
    afterEn.zh.body,
    concurrentBody,
    "unselected zh-CN locale must stay untouched",
  );
  assert.equal(
    query(`SELECT count(*) FROM document_revisions WHERE document_id=${literal(docBMulti)}`),
    "0",
  );

  const previewForZh = await uploadApi(
    adminCookie,
    `/documents/${docBMulti}/import/preview?locale=zh-CN`,
    {
      fields: { fileName: "aux-doc.dfpkg" },
      file: {
        fileName: "aux-doc.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: auxPackageBytes,
      },
    },
  );
  assert.equal(previewForZh.status, 200);
  const applyZh = await uploadApi(
    adminCookie,
    `/documents/${docBMulti}/import/apply?locale=zh-CN`,
    {
      fields: {
        fileName: "aux-doc.dfpkg",
        sourceSha256: sha256Hex(auxPackageBytes),
        selectedLocales: "zh-CN",
      },
      file: {
        fileName: "aux-doc.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: auxPackageBytes,
      },
      extraHeaders: { "If-Match": previewForZh.etag },
    },
  );
  assert.equal(applyZh.status, 200, applyZh.raw.slice(0, 800));
  const afterZh = queryJSON(
    `SELECT json_build_object(
      'zh', (SELECT json_build_object('title',title,'audience',audience,'body',body) FROM document_working_copies WHERE document_id=${literal(docBMulti)} AND locale='zh-CN'),
      'en', (SELECT json_build_object('title',title,'audience',audience,'body',body) FROM document_working_copies WHERE document_id=${literal(docBMulti)} AND locale='en'))`,
  );
  assert.deepEqual(afterZh.zh.body, buildAuxDocBody("zh-CN"));
  assert.equal(afterZh.zh.title, "多语言覆盖目标");
  assert.equal(afterZh.zh.audience, "Internal");
  assert.deepEqual(afterZh.en.body, buildAuxDocBody("en"));
  assert.equal(
    query(`SELECT count(*) FROM document_revisions WHERE document_id=${literal(docBMulti)}`),
    "0",
    "document overwrite must never create document_revisions",
  );
  markPass(
    "单文档多语种原生包按 selectedLocales 精准覆盖（en 不影响 zh-CN，反之亦然），If-Match 428/412 与 Space 包 422 INVALID_PACKAGE_KIND 拦截通过",
  );

  /* =====================================================================
   * S4: 断链/引用/owner 告警与降级（单文档包导入已有 Space）
   * ===================================================================== */
  const danglingExport = await exportDocumentPackage(adminCookie, docDangling);
  const danglingPackageBytes = danglingExport.buffer;
  const danglingManifest = readZipJson(danglingPackageBytes, "manifest.json");
  assert.equal(danglingManifest.kind, "document");
  assert.equal(
    readZipJson(danglingPackageBytes, `documents/${docDangling}/document.json`).ownerUserId,
    outsiderUserId,
  );
  const danglingPreview = await uploadApi(
    adminCookie,
    `/spaces/${spaceBExisting}/import/preview`,
    {
      fields: { fileName: "dangling.dfpkg" },
      file: {
        fileName: "dangling.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: danglingPackageBytes,
      },
    },
  );
  assert.equal(danglingPreview.status, 200, danglingPreview.raw.slice(0, 800));
  const dangPrev = danglingPreview.body;
  const dangWarningCodes = new Set(dangPrev.warnings.map((w) => w.code));
  for (const code of [
    "dangling_document_link_flattened",
    "unresolved_document_ref",
    "unresolved_api_ref",
    "unresolved_mention",
    "unresolved_owner_cleared",
  ]) {
    assert.ok(dangWarningCodes.has(code), `missing warning ${code}: ${JSON.stringify(dangPrev.warnings)}`);
  }
  const beforeDangDocs = Number(
    query(`SELECT count(*) FROM documents WHERE space_id=${literal(spaceBExisting)} AND deleted_at IS NULL`),
  );
  const danglingCommit = await uploadApi(
    adminCookie,
    `/spaces/${spaceBExisting}/import/commit`,
    {
      fields: {
        source: "native_package_preview",
        previewJobId: dangPrev.previewJobId,
      },
    },
  );
  assert.equal(danglingCommit.status, 201, danglingCommit.raw.slice(0, 800));
  const danglingDocId = danglingCommit.body?.documentId ?? danglingCommit.body?.document?.documentId;
  assert.ok(danglingDocId, `dangling sync commit missing documentId: ${danglingCommit.raw.slice(0, 400)}`);
  const danglingRow = queryJSON(
    `SELECT json_build_object(
      'ownerUserId',d.owner_user_id,
      'body',(SELECT body FROM document_working_copies WHERE document_id=d.id AND locale='zh-CN'))
     FROM documents d WHERE d.id=${literal(danglingDocId)}`,
  );
  assert.equal(danglingRow.ownerUserId, null, "ineligible owner must be cleared");
  const flatDang = [];
  const walkDang = (node) => {
    if (Array.isArray(node)) {
      node.forEach(walkDang);
      return;
    }
    if (!node || typeof node !== "object") return;
    flatDang.push(node);
    if (Array.isArray(node.marks)) walkDang(node.marks);
    if (Array.isArray(node.content)) walkDang(node.content);
  };
  walkDang(danglingRow.body);
  assert.ok(!flatDang.some((n) => n.type === "documentLink"), "dangling documentLink mark must be flattened");
  assert.ok(
    flatDang.some((n) => n.type === "text" && n.text === "DanglingLink"),
    "dangling link display text must be preserved",
  );
  const dangRef = flatDang.find((n) => n.type === "documentRef");
  assert.deepEqual(dangRef.attrs, { documentId: docTarget, blockId: "blk_target_2" });
  const dangApi = flatDang.find((n) => n.type === "apiRef");
  assert.deepEqual(dangApi.attrs, {
    apiDefinitionId: "api-missing-p2t157",
    operationId: "getFoo",
  });
  assert.ok(
    flatDang.some(
      (n) => n.type === "mention" && n.attrs?.userId === "ghost-mention-p2t157",
    ),
    "unresolved mention node must remain as KDoc",
  );
  assert.equal(
    query(`SELECT count(*) FROM documents WHERE space_id=${literal(spaceBExisting)} AND deleted_at IS NULL`),
    String(beforeDangDocs + 1),
  );
  const dangSave = await saveDocumentDraft(
    adminCookie,
    danglingDocId,
    danglingRow.body,
    "断链文档",
    "zh-CN",
  );
  assert.equal(dangSave.status, 200, `flattened dangling body must save: ${dangSave.raw.slice(0, 400)}`);
  markPass(
    "包外断链 documentLink 降级纯文本 + documentRef/apiRef/mention 原样保留 + owner 置空，五类告警全部命中",
  );

  /* =====================================================================
   * S5: 权限与零泄露矩阵（Viewer/Editor/Snippet RBAC）
   * ===================================================================== */
  const viewerSpaceExport = await api(viewerCookie, "POST", `/spaces/${spaceA}/export-jobs`, {
    format: "native_package",
    locale: null,
    locales: null,
    contentMode: "latest_draft",
    rootNodeId: null,
    pdfOptions: null,
  });
  assert.equal(viewerSpaceExport.status, 403);
  const viewerProjectImport = await uploadApi(
    viewerCookie,
    `/projects/${projectB}/spaces/import/preview`,
    {
      fields: { fileName: "subtree.dfpkg" },
      file: {
        fileName: "subtree.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: subtreePackageBytes,
      },
    },
  );
  assert.equal(viewerProjectImport.status, 403);
  const viewerSpaceImport = await uploadApi(
    viewerCookie,
    `/spaces/${spaceBExisting}/import/preview`,
    {
      fields: { fileName: "aux-doc.dfpkg" },
      file: {
        fileName: "aux-doc.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: auxPackageBytes,
      },
    },
  );
  assert.equal(viewerSpaceImport.status, 403);
  const viewerDocExport = await exportDocumentPackage(viewerCookie, docFull);
  const viewerDocManifest = readZipJson(viewerDocExport.buffer, "manifest.json");
  assert.equal(viewerDocManifest.kind, "document");
  assert.equal(viewerDocManifest.stats.documentCount, 1);
  const viewerPkgText = [...readZipEntries(viewerDocExport.buffer).values()]
    .map((e) => e.bytes.toString("utf8"))
    .join("\n");
  for (const forbidden of [
    docSecret,
    assetSecret,
    drawingSecret,
    snippetSecret,
    SECRET_DOC_MARKER,
    SECRET_SNIPPET_MARKER,
    SECRET_DRAWING_MARKER,
    SECRET_ASSET_MARKER,
  ]) {
    assert.ok(!viewerPkgText.includes(forbidden), `viewer doc export leaked ${forbidden}`);
  }
  const viewerSecretExport = await api(
    viewerCookie,
    "POST",
    `/documents/${docSecret}/export`,
    { format: "native_package", source: "working_copy", revision: null },
  );
  assert.equal(viewerSecretExport.status, 404, "custom unreadable document must mask as 404");

  const editorLeakExport = await exportSpacePackage(editorCookie, spaceA, {
    format: "native_package",
    locale: null,
    locales: null,
    contentMode: "latest_draft",
    rootNodeId: null,
    pdfOptions: null,
  });
  const editorLeakManifest = editorLeakExport.manifest;
  assert.equal(editorLeakManifest.stats.documentCount, 3);
  assert.equal(editorLeakManifest.stats.variantCount, 4);
  assert.equal(editorLeakManifest.stats.folderCount, 3);
  assert.equal(editorLeakManifest.stats.assetCount, 5);
  assert.equal(editorLeakManifest.stats.drawingCount, 1);
  assert.equal(editorLeakManifest.stats.snippetCount, 1);
  const editorLeakEntries = readZipEntries(editorLeakExport.artifact.buffer);
  assert.ok(!editorLeakEntries.has(`documents/${docSecret}/document.json`));
  const editorPkgText = [...editorLeakEntries.values()]
    .map((e) => e.bytes.toString("utf8"))
    .join("\n");
  const editorJobText = JSON.stringify(editorLeakExport.job);
  for (const forbidden of [
    docSecret,
    assetSecret,
    drawingSecret,
    snippetSecret,
    SECRET_DOC_MARKER,
    SECRET_SNIPPET_MARKER,
    SECRET_DRAWING_MARKER,
    SECRET_ASSET_MARKER,
  ]) {
    assert.ok(!editorPkgText.includes(forbidden), `editor space export leaked ${forbidden}`);
    assert.ok(!editorJobText.includes(forbidden), `editor export job leaked ${forbidden}`);
  }
  const editorLeakTree = readZipJson(editorLeakExport.artifact.buffer, "space.json");
  assert.ok(!editorLeakTree.nodes.some((n) => n.originalId === docSecret));
  assert.deepEqual(
    editorLeakTree.nodes.filter((n) => n.kind === "document").map((n) => n.originalId).sort(),
    [docFull, docTarget, docUnapproved].sort(),
  );

  const editorProjectImport = await uploadApi(
    editorCookie,
    `/projects/${projectB}/spaces/import/preview`,
    {
      fields: { fileName: "subtree.dfpkg" },
      file: {
        fileName: "subtree.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: subtreePackageBytes,
      },
    },
  );
  assert.equal(editorProjectImport.status, 403);
  const editorProjectCommit = await api(
    editorCookie,
    "POST",
    `/projects/${projectB}/spaces/import/commit`,
    { previewJobId: "not-allowed" },
  );
  assert.equal(editorProjectCommit.status, 403);

  // Editor 缺失 Snippet：strict 403 SNIPPET_APPROVAL_FORBIDDEN；显式 inline_expand 成功
  const editorSnipExport = await exportDocumentPackage(adminCookie, docEditorSnip);
  const editorSnipBytes = editorSnipExport.buffer;
  const editorSnipText = [...readZipEntries(editorSnipBytes).values()]
    .map((e) => e.bytes.toString("utf8"))
    .join("\n");
  assert.ok(editorSnipText.includes("UNIQUE_EDITOR_SNIPPET_MARKER"));
  const editorSnipPreview = await uploadApi(
    editorCookie,
    `/spaces/${spaceBExisting}/import/preview`,
    {
      fields: { fileName: "editor-snip.dfpkg" },
      file: {
        fileName: "editor-snip.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: editorSnipBytes,
      },
    },
  );
  assert.equal(editorSnipPreview.status, 200, editorSnipPreview.raw.slice(0, 800));
  const editorSnipPrev = editorSnipPreview.body;
  assert.equal(editorSnipPrev.requiresReviewerForSnippets, true);
  assert.equal(editorSnipPrev.missingSnippets.length, 1);
  assert.equal(editorSnipPrev.missingSnippets[0].originalId, snippetUnique);
  const docsBeforeEditorSnip = Number(
    query(`SELECT count(*) FROM documents WHERE space_id=${literal(spaceBExisting)} AND deleted_at IS NULL`),
  );
  const snippetsBeforeEditorSnip = Number(
    query(`SELECT count(*) FROM snippets WHERE project_id=${literal(projectB)}`),
  );
  const editorStrict = await uploadApi(
    editorCookie,
    `/spaces/${spaceBExisting}/import/commit`,
    {
      fields: {
        source: "native_package_preview",
        previewJobId: editorSnipPrev.previewJobId,
      },
    },
  );
  assert.equal(editorStrict.status, 403, editorStrict.raw.slice(0, 400));
  assert.equal(problemCode(editorStrict), "SNIPPET_APPROVAL_FORBIDDEN");
  assert.equal(
    query(`SELECT count(*) FROM documents WHERE space_id=${literal(spaceBExisting)} AND deleted_at IS NULL`),
    String(docsBeforeEditorSnip),
  );
  const editorExpanded = await uploadApi(
    editorCookie,
    `/spaces/${spaceBExisting}/import/commit`,
    {
      fields: {
        source: "native_package_preview",
        previewJobId: editorSnipPrev.previewJobId,
        snippetFallbackMode: "inline_expand",
      },
    },
  );
  assert.equal(editorExpanded.status, 201, editorExpanded.raw.slice(0, 800));
  const expandedDocId = editorExpanded.body?.documentId ?? editorExpanded.body?.document?.documentId;
  assert.ok(expandedDocId);
  const expandedBody = queryJSON(
    `SELECT body FROM document_working_copies WHERE document_id=${literal(expandedDocId)} AND locale='zh-CN'`,
  );
  const flatExpanded = [];
  const walkExpanded = (node) => {
    if (Array.isArray(node)) {
      node.forEach(walkExpanded);
      return;
    }
    if (!node || typeof node !== "object") return;
    flatExpanded.push(node);
    if (Array.isArray(node.marks)) walkExpanded(node.marks);
    if (Array.isArray(node.content)) walkExpanded(node.content);
  };
  walkExpanded(expandedBody);
  assert.ok(!flatExpanded.some((n) => n.type === "snippetRef"), "inline_expand must remove snippetRef");
  assert.ok(
    flatExpanded.some(
      (n) => n.type === "text" && n.text.includes("UNIQUE_EDITOR_SNIPPET_MARKER"),
    ),
    "inline_expand must expand snippet body text",
  );
  const expandedIds = collectNodeIds(expandedBody);
  assert.equal(new Set(expandedIds).size, expandedIds.length, "expanded block IDs must be unique");
  assert.equal(
    query(`SELECT count(*) FROM snippets WHERE project_id=${literal(projectB)}`),
    String(snippetsBeforeEditorSnip),
    "editor inline_expand must not create a Snippet entity",
  );
  assert.equal(
    query(`SELECT count(*) FROM snippets WHERE project_id=${literal(projectB)} AND name='Unique Editor Snippet'`),
    "0",
  );
  const expandedSave = await saveDocumentDraft(
    adminCookie,
    expandedDocId,
    expandedBody,
    "片段来源文档",
    "zh-CN",
  );
  assert.equal(expandedSave.status, 200, "expanded body must save with zero 422");
  markPass(
    "权限矩阵：Viewer/Editor 导入导出 403/404 与隐藏文档零泄露；Editor 缺失 Snippet strict 403 + inline_expand 展开唯一 Block ID 成功",
  );
  run.matrix = {
    viewerSpaceExport: viewerSpaceExport.status,
    viewerProjectImport: viewerProjectImport.status,
    viewerSpaceImport: viewerSpaceImport.status,
    viewerSecretDocExport: viewerSecretExport.status,
    editorProjectImport: editorProjectImport.status,
    editorProjectCommit: editorProjectCommit.status,
    editorLeakDocuments: editorLeakManifest.stats.documentCount,
    editorLeakAssets: editorLeakManifest.stats.assetCount,
    editorStrictSnippet: editorStrict.status,
    editorInlineExpand: editorExpanded.status,
    danglingWarnings: [...dangWarningCodes].sort(),
  };

  /* =====================================================================
   * S6: 归档允许导出/禁止导入 + 篡改包拦截 + 事务失败零残留
   * ===================================================================== */
  const archivedExport = await exportSpacePackage(editorCookie, spaceArch, {
    format: "native_package",
    locale: null,
    locales: null,
    contentMode: "approved",
    rootNodeId: null,
    pdfOptions: null,
  });
  assert.equal(archivedExport.manifest.stats.documentCount, 1);
  assert.equal(archivedExport.manifest.stats.variantCount, 1);
  assert.equal(archivedExport.manifest.contentMode, "approved");
  assert.ok(archivedExport.manifest.files.length > 0);
  const archivedDocExport = await exportDocumentPackage(viewerCookie, docArchProj);
  assert.equal(readZipJson(archivedDocExport.buffer, "manifest.json").kind, "document");
  const archivedSpaceImport = await uploadApi(
    adminCookie,
    `/spaces/${spaceArch}/import/preview`,
    {
      fields: { fileName: "aux-doc.dfpkg" },
      file: {
        fileName: "aux-doc.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: auxPackageBytes,
      },
    },
  );
  assert.equal(archivedSpaceImport.status, 409, archivedSpaceImport.raw.slice(0, 400));
  assert.equal(problemCode(archivedSpaceImport), "ARCHIVED");
  const archivedSpaceCommit = await uploadApi(
    adminCookie,
    `/spaces/${spaceArch}/import/commit`,
    {
      fields: { source: "native_package_preview", previewJobId: "expired-or-archived" },
      file: {
        fileName: "aux-doc.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: auxPackageBytes,
      },
    },
  );
  assert.equal(archivedSpaceCommit.status, 409, archivedSpaceCommit.raw.slice(0, 400));
  assert.equal(problemCode(archivedSpaceCommit), "ARCHIVED");
  const archivedProjectImport = await uploadApi(
    adminCookie,
    `/projects/${projectArch}/spaces/import/preview`,
    {
      fields: { fileName: "subtree.dfpkg" },
      file: {
        fileName: "subtree.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: subtreePackageBytes,
      },
    },
  );
  assert.equal(archivedProjectImport.status, 409, archivedProjectImport.raw.slice(0, 400));
  assert.equal(problemCode(archivedProjectImport), "ARCHIVED");
  const archivedDocImport = await uploadApi(
    adminCookie,
    `/documents/${docArch}/import/preview?locale=zh-CN`,
    {
      fields: { fileName: "aux-doc.dfpkg" },
      file: {
        fileName: "aux-doc.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: auxPackageBytes,
      },
    },
  );
  assert.equal(archivedDocImport.status, 409, archivedDocImport.raw.slice(0, 400));
  assert.equal(problemCode(archivedDocImport), "ARCHIVED");
  markPass(
    "归档 Space/Project 仍可整空间与单文档原生导出；归档空间/项目/文档导入与覆盖全部 409 ARCHIVED",
  );

  // 篡改包：内容 SHA-256 不符 -> 422 PACKAGE_INTEGRITY_FAILED；版本过高 -> 422 UNSUPPORTED_PACKAGE_VERSION
  const spacesBeforeTamper = Number(
    query(`SELECT count(*) FROM spaces WHERE project_id=${literal(projectB)}`),
  );
  const tamperedEntries = zipEntriesObject(mainPackageBytes);
  const blobEntryName = Object.keys(tamperedEntries).find((name) =>
    name.startsWith("blobs/"),
  );
  assert.ok(blobEntryName, "exported package must contain blob entries");
  const tamperedBlob = Buffer.from(tamperedEntries[blobEntryName]);
  tamperedBlob[0] ^= 0xff;
  tamperedEntries[blobEntryName] = tamperedBlob;
  const tamperedPackageBytes = writeZipStore(tamperedEntries);
  const tamperedPreview = await uploadApi(
    adminCookie,
    `/projects/${projectB}/spaces/import/preview`,
    {
      fields: { fileName: "tampered.dfpkg" },
      file: {
        fileName: "tampered.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: tamperedPackageBytes,
      },
    },
  );
  assert.equal(tamperedPreview.status, 422, tamperedPreview.raw.slice(0, 400));
  assert.equal(problemCode(tamperedPreview), "PACKAGE_INTEGRITY_FAILED");
  const tamperedEntriesV2 = zipEntriesObject(mainPackageBytes);
  const manifestV2 = JSON.parse(tamperedEntriesV2["manifest.json"].toString("utf8"));
  manifestV2.formatVersion = 2;
  tamperedEntriesV2["manifest.json"] = Buffer.from(JSON.stringify(manifestV2), "utf8");
  const version2PackageBytes = writeZipStore(tamperedEntriesV2);
  const version2Preview = await uploadApi(
    adminCookie,
    `/projects/${projectB}/spaces/import/preview`,
    {
      fields: { fileName: "future.dfpkg" },
      file: {
        fileName: "future.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: version2PackageBytes,
      },
    },
  );
  assert.equal(version2Preview.status, 422, version2Preview.raw.slice(0, 400));
  assert.equal(problemCode(version2Preview), "UNSUPPORTED_PACKAGE_VERSION");
  assert.equal(
    query(`SELECT count(*) FROM spaces WHERE project_id=${literal(projectB)}`),
    String(spacesBeforeTamper),
    "rejected packages must not write any Space",
  );
  markPass(
    "SHA-256 字节篡改包被 422 PACKAGE_INTEGRITY_FAILED 拦截，formatVersion=2 被 422 UNSUPPORTED_PACKAGE_VERSION 拦截且零写入",
  );

  // 事务失败零残留：注入 documents BEFORE INSERT 失败，校验 DB 全回滚 + 新上传对象清理
  const faultExport = await exportSpacePackage(adminCookie, spaceFault, {
    format: "native_package",
    locale: null,
    locales: null,
    contentMode: "latest_draft",
    rootNodeId: null,
    pdfOptions: null,
  });
  const faultPackageBytes = faultExport.artifact.buffer;
  assert.equal(faultExport.manifest.stats.documentCount, 1);
  assert.equal(faultExport.manifest.stats.assetCount, 1);
  const faultPreview = await uploadApi(
    adminCookie,
    `/projects/${projectB}/spaces/import/preview`,
    {
      fields: { fileName: "fault.dfpkg" },
      file: {
        fileName: "fault.dfpkg",
        contentType: "application/vnd.docfabric.package+zip",
        bytes: faultPackageBytes,
      },
    },
  );
  assert.equal(faultPreview.status, 200, faultPreview.raw.slice(0, 800));
  const faultPrev = faultPreview.body;
  assert.equal(faultPrev.state, "ready");
  assert.equal(faultPrev.resources.assetsCreated, 1);

  const projectCounts = () =>
    queryJSON(
      `SELECT json_build_object(
        'spaces',(SELECT count(*) FROM spaces WHERE project_id=${literal(projectB)}),
        'documents',(SELECT count(*) FROM documents WHERE project_id=${literal(projectB)}),
        'nodes',(SELECT count(*) FROM space_nodes n JOIN spaces s ON s.id=n.space_id WHERE s.project_id=${literal(projectB)}),
        'assets',(SELECT count(*) FROM assets WHERE project_id=${literal(projectB)}),
        'assetVersions',(SELECT count(*) FROM asset_versions v JOIN assets a ON a.id=v.asset_id WHERE a.project_id=${literal(projectB)}),
        'drawings',(SELECT count(*) FROM drawings WHERE project_id=${literal(projectB)}),
        'drawingRevisions',(SELECT count(*) FROM drawing_revisions WHERE project_id=${literal(projectB)}),
        'snippets',(SELECT count(*) FROM snippets WHERE project_id=${literal(projectB)}),
        'snippetRevisions',(SELECT count(*) FROM snippet_revisions r JOIN snippets s ON s.id=r.snippet_id WHERE s.project_id=${literal(projectB)}))`,
    );
  const countsBeforeFault = projectCounts();
  const nonTransferKeysBefore = (await s3ListKeys(s3Prefix)).filter(
    (key) => !key.includes("/transfer/"),
  );
  applySQL(
    stackDb,
    `CREATE OR REPLACE FUNCTION public.p2t157_fail_doc_insert() RETURNS trigger LANGUAGE plpgsql AS $fn$
     BEGIN
       IF NEW.project_id = ${literal(projectB)} AND NEW.slug = 'fault-rollback-doc' THEN
         RAISE EXCEPTION 'p2t157 injected commit failure';
       END IF;
       RETURN NEW;
     END $fn$;
     CREATE TRIGGER p2t157_fail_doc_insert BEFORE INSERT ON public.documents
       FOR EACH ROW EXECUTE FUNCTION public.p2t157_fail_doc_insert();`,
  );
  try {
    const faultCommit = await ok(
      adminCookie,
      "POST",
      `/projects/${projectB}/spaces/import/commit`,
      { previewJobId: faultPrev.previewJobId },
    );
    const faultJob = await pollJob(adminCookie, faultCommit.body.jobId, 60000);
    assert.equal(faultJob.status, "failed", JSON.stringify(faultJob));
    assert.equal(
      query(
        `SELECT count(*) FROM spaces WHERE project_id=${literal(projectB)} AND name='故障回滚源空间'`,
      ),
      "0",
    );
    assert.equal(
      query(
        `SELECT count(*) FROM documents WHERE project_id=${literal(projectB)} AND slug='fault-rollback-doc'`,
      ),
      "0",
    );
    assert.equal(
      query(
        `SELECT count(*) FROM assets WHERE project_id=${literal(projectB)} AND name='fault-asset.png'`,
      ),
      "0",
    );
    assert.deepEqual(
      projectCounts(),
      countsBeforeFault,
      "failed import must leave zero DB residue in target Project",
    );
    const nonTransferKeysAfter = (await s3ListKeys(s3Prefix)).filter(
      (key) => !key.includes("/transfer/"),
    );
    assert.deepEqual(
      nonTransferKeysAfter,
      nonTransferKeysBefore,
      "failed import must clean up newly uploaded asset/drawing objects",
    );
    run.matrix.failureRollback = {
      jobStatus: faultJob.status,
      errorCode: faultJob.errorCode,
      dbCountsUnchanged: true,
      orphanObjectsCleaned: true,
    };
  } finally {
    applySQL(
      stackDb,
      `DROP TRIGGER IF EXISTS p2t157_fail_doc_insert ON public.documents;
       DROP FUNCTION IF EXISTS public.p2t157_fail_doc_insert();`,
    );
  }
  markPass(
    "Worker 导入事务末尾约束失败：目标 Project 全部计数零变化、无孤儿 Space/Document/Asset，新上传 RustFS 对象键全部清理",
  );

  /* =====================================================================
   * S7: docfabric CLI 原生流式往返实操
   * ===================================================================== */
  const cliSpaceExportPath = path.join(temp, "cli-space.dfpkg");
  const cliSpaceExport = runCli([
    "space",
    "export",
    "--space",
    spaceA,
    "--format",
    "native",
    "--output",
    cliSpaceExportPath,
    "--mode",
    "working_copy",
    "--wait",
    "--timeout",
    "2m",
    "--interval",
    "200ms",
  ]);
  assert.equal(cliSpaceExport.status, 0, cliSpaceExport.stderr);
  assert.ok(fs.existsSync(cliSpaceExportPath));
  const cliSpaceBytes = fs.readFileSync(cliSpaceExportPath);
  const cliSpaceManifest = readZipJson(cliSpaceBytes, "manifest.json");
  assert.equal(cliSpaceManifest.kind, "space");
  assert.equal(cliSpaceManifest.scope, "full");
  assert.equal(cliSpaceManifest.stats.documentCount, 4);
  assert.equal(cliSpaceManifest.stats.assetCount, 6);
  assert.ok(cliSpaceExport.json?.ok === true);
  assert.equal(cliSpaceExport.json?.command, "space.export");
  assert.equal(cliSpaceExport.json?.waited, true);

  const cliSpaceImport = runCli([
    "space",
    "import",
    "--project",
    projectB,
    "--file",
    cliSpaceExportPath,
    "--new-space",
    "--name",
    "CLI 原生导入空间",
    "--slug",
    "cli-native-import",
    "--yes",
    "--wait",
    "--timeout",
    "2m",
    "--interval",
    "200ms",
  ]);
  assert.equal(cliSpaceImport.status, 0, cliSpaceImport.stderr);
  assert.equal(cliSpaceImport.json?.ok, true);
  assert.equal(cliSpaceImport.json?.command, "space.import");
  assert.equal(cliSpaceImport.json?.waited, true);
  const cliCreatedSpaceId = cliSpaceImport.json?.importResult?.createdSpaceId ??
    cliSpaceImport.json?.job?.importResult?.createdSpaceId;
  const cliSpaceRow = queryJSON(
    cliCreatedSpaceId
      ? `SELECT json_build_object('id',id,'name',name,'slug',slug) FROM spaces WHERE id=${literal(cliCreatedSpaceId)}`
      : `SELECT json_build_object('id',id,'name',name,'slug',slug) FROM spaces WHERE project_id=${literal(projectB)} AND slug='cli-native-import'`,
  );
  assert.equal(cliSpaceRow.name, "CLI 原生导入空间");
  assert.equal(cliSpaceRow.slug, "cli-native-import");
  assert.equal(
    query(`SELECT count(*) FROM documents WHERE space_id=${literal(cliSpaceRow.id)} AND deleted_at IS NULL`),
    "4",
  );
  assert.equal(
    query(`SELECT count(*) FROM space_nodes WHERE space_id=${literal(cliSpaceRow.id)} AND kind='folder'`),
    "3",
  );
  const cliImportResult = cliSpaceImport.json?.importResult ??
    cliSpaceImport.json?.job?.importResult;
  assert.equal(cliImportResult?.documentsCreated, 4);
  assert.equal(cliImportResult?.assetsReused, 6);
  assert.equal(cliImportResult?.assetsUploaded, 0);

  const cliDocPath = path.join(temp, "cli-doc.dfpkg");
  const cliDocExport = runCli([
    "doc",
    "export",
    "--doc",
    docTarget,
    "--format",
    "native",
    "--output",
    cliDocPath,
    "--locale",
    "zh-CN",
    "--source",
    "working_copy",
  ]);
  assert.equal(cliDocExport.status, 0, cliDocExport.stderr);
  const cliDocManifest = readZipJson(fs.readFileSync(cliDocPath), "manifest.json");
  assert.equal(cliDocManifest.kind, "document");
  assert.deepEqual(cliDocManifest.locales, ["zh-CN"]);
  const cliDocImport = runCli([
    "doc",
    "import",
    "--doc",
    docBCli,
    "--file",
    cliDocPath,
    "--locales",
    "zh-CN",
    "--yes",
  ]);
  assert.equal(cliDocImport.status, 0, cliDocImport.stderr);
  assert.equal(cliDocImport.json?.ok, true);
  assert.equal(cliDocImport.json?.command, "doc.import");
  const cliDocAfter = queryJSON(
    `SELECT json_build_object(
      'zh',(SELECT json_build_object('title',title,'body',body) FROM document_working_copies WHERE document_id=${literal(docBCli)} AND locale='zh-CN'),
      'en',(SELECT json_build_object('title',title,'body',body) FROM document_working_copies WHERE document_id=${literal(docBCli)} AND locale='en'))`,
  );
  assert.deepEqual(cliDocAfter.zh.body, targetBody);
  assert.equal(cliDocAfter.zh.title, "CLI 覆盖目标");
  assert.deepEqual(
    cliDocAfter.en.body,
    kdoc(paragraph("bcli_p", [text("CLI_EN_OLD")])),
    "CLI doc import with --locales zh-CN must not touch en",
  );
  assert.equal(
    query(`SELECT count(*) FROM document_revisions WHERE document_id=${literal(docBCli)}`),
    "0",
  );
  const cliTamperedPath = path.join(temp, "cli-tampered.dfpkg");
  fs.writeFileSync(cliTamperedPath, tamperedPackageBytes);
  const cliTampered = runCli([
    "space",
    "import",
    "--project",
    projectB,
    "--file",
    cliTamperedPath,
    "--new-space",
    "--yes",
  ]);
  assert.equal(cliTampered.status, 3, `tampered CLI import exit=${cliTampered.status} stderr=${cliTampered.stderr}`);
  assert.equal(
    cliTampered.json?.ok,
    false,
  );
  markPass(
    "docfabric CLI 空间导出/新建空间导入 --wait、单文档导出/按语种导入及篡改包退出码 3 实操全部通过",
  );
  run.cli = {
    spaceExportExit: cliSpaceExport.status,
    spaceExportBytes: cliSpaceBytes.length,
    spaceImportExit: cliSpaceImport.status,
    createdSpaceId: cliSpaceRow.id,
    docExportExit: cliDocExport.status,
    docImportExit: cliDocImport.status,
    tamperedExit: cliTampered.status,
  };

  /* =====================================================================
   * S8: Admin Web 原生包入口真实浏览器 E2E / axe / 响应式 / 键盘焦点
   * ===================================================================== */
  browser = await chromium.launch({ headless: true });
  const adminHash = (hashPath) => `${coreOrigin}/admin/#${hashPath}`;
  const editorUrl = (documentId, spaceId, extra = "") =>
    adminHash(
      `/projects/${projectB}/spaces/${spaceId}/docs/${documentId}?locale=zh-CN${extra}`,
    );
  const navigate = async (page, url) => {
    await page.goto("about:blank");
    await page.goto(url, { waitUntil: "domcontentloaded" });
  };
  const loginThroughUi = async (context, email) => {
    const { page, errors } = await newPage(context, "ui-login");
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
  };
  const waitEditor = async (page) => {
    await page
      .locator('[aria-label="文档正文"]')
      .first()
      .waitFor({ timeout: 60000 });
    await page.waitForTimeout(600);
  };
  const focusTestId = async (page, expected) => {
    await page.waitForFunction(
      (id) => document.activeElement?.getAttribute("data-testid") === id,
      expected,
      { timeout: 5000 },
    );
  };
  await scene(
    {
      id: 1,
      title:
        "Admin Web 原生包导出/导入覆盖/整库导出任务/导入新空间 + 1440/390 × pine/midnight + axe 0",
    },
    async (entry) => {
      // 主流程：1440×900 pine (light)
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      await context.addInitScript(() => {
        try {
          window.localStorage.setItem("docfabric:console-theme", "pine");
        } catch {}
      });
      const page = await loginThroughUi(context, adminEmail);
      // Re-bind page error tracking after login cleared errors: loginThroughUi already
      // attached listeners on this page, errors array was cleared.
      await navigate(page, editorUrl(docBUi, spaceBExisting));
      await waitEditor(page);

      // 1) 编辑器原生导出菜单：默认全选语种、键盘 Escape 焦点恢复、真实下载 .dfpkg
      const exportTrigger = page.locator('[data-testid="document-export-menu"]');
      await exportTrigger.click();
      await page.locator('[data-testid="document-export-menu-native"]').click();
      await page.locator('[data-testid="document-native-export-form"]').waitFor({ timeout: 15000 });
      await page.locator('[data-slot="dropdown-menu-content"]').waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
      await settleAnimations(page);
      assert.equal(
        await page.locator('[data-testid="document-native-locale-checkbox-zh-CN"]').getAttribute("aria-checked"),
        "true",
      );
      assert.equal(
        await page.locator('[data-testid="document-native-locale-checkbox-en"]').getAttribute("aria-checked"),
        "true",
      );
      await settleAnimations(page);
      const ovExport = await overflowMetrics(page);
      assert.equal(ovExport.documentOverflowPx, 0, "DocumentExportMenu native modal 1440 pine overflow");
      const axeExport = await axeZero(page, "DocumentExportMenu native modal 1440 pine");
      await shot(page, "ui-document-native-export-1440-pine");
      await page.keyboard.press("Escape");
      await page.locator('[data-testid="document-native-export-form"]').waitFor({ state: "hidden", timeout: 10000 });
      await focusTestId(page, "document-export-menu");
      await exportTrigger.click();
      await page.locator('[data-testid="document-export-menu-native"]').click();
      await page.locator('[data-testid="document-native-export-form"]').waitFor({ timeout: 15000 });
      const uiDocDownloadPath = path.join(temp, "ui-doc-export.dfpkg");
      const downloadPromise = page.waitForEvent("download", { timeout: 30000 });
      await page.locator('[data-testid="document-native-export-submit"]').click();
      const download = await downloadPromise;
      await download.saveAs(uiDocDownloadPath);
      const uiExportedManifest = readZipJson(
        fs.readFileSync(uiDocDownloadPath),
        "manifest.json",
      );
      assert.equal(uiExportedManifest.kind, "document");
      assert.equal(uiExportedManifest.stats.documentCount, 1);
      assert.deepEqual(uiExportedManifest.locales, ["en", "zh-CN"]);

      // 2) 编辑器「导入覆盖草稿」：上传 .dfpkg、默认只勾当前语种、应用覆盖
      await page.locator('[data-testid="editor-more-menu"]').click();
      await page.locator('[data-testid="editor-import-overwrite-item"]').click();
      await page.locator('[data-testid="import-overwrite-step-1"]').waitFor({ timeout: 15000 });
      await page
        .locator('[data-testid="import-overwrite-upload-input"]')
        .setInputFiles(auxPackagePath);
      await page.locator('[data-testid="import-overwrite-step-2"]').waitFor({ timeout: 30000 });
      await page.locator('[data-testid="import-overwrite-native-section"]').waitFor({ timeout: 10000 });
      assert.equal(
        await page.locator('[data-testid="import-overwrite-locale-checkbox-zh-CN"]').getAttribute("aria-checked"),
        "true",
      );
      assert.equal(
        await page.locator('[data-testid="import-overwrite-locale-checkbox-en"]').getAttribute("aria-checked"),
        "false",
      );
      await settleAnimations(page);
      const ovOverwrite = await overflowMetrics(page);
      assert.equal(ovOverwrite.documentOverflowPx, 0, "ImportOverwriteModal native 1440 pine overflow");
      const axeOverwrite = await axeZero(page, "ImportOverwriteModal native 1440 pine");
      await shot(page, "ui-import-overwrite-1440-pine");
      await page.locator('[data-testid="import-overwrite-apply-btn"]').click();
      await page.locator('[data-testid="import-overwrite-step-2"]').waitFor({ state: "hidden", timeout: 30000 });
      await waitFor(
        "UI overwrite applied zh-CN",
        () => {
          const body = query(
            `SELECT body->'content'->0->'content'->0->>'text' FROM document_working_copies WHERE document_id=${literal(docBUi)} AND locale='zh-CN'`,
          );
          return body.includes("辅助源文标题");
        },
        15000,
        250,
      );
      const uiOverwriteCheck = queryJSON(
        `SELECT json_build_object(
          'zh',(SELECT json_build_object('title',title,'body',body) FROM document_working_copies WHERE document_id=${literal(docBUi)} AND locale='zh-CN'),
          'en',(SELECT json_build_object('body',body) FROM document_working_copies WHERE document_id=${literal(docBUi)} AND locale='en'))`,
      );
      assert.deepEqual(uiOverwriteCheck.zh.body, buildAuxDocBody("zh-CN"));
      assert.equal(uiOverwriteCheck.zh.title, "界面覆盖目标");
      assert.deepEqual(
        uiOverwriteCheck.en.body,
        kdoc(paragraph("bui_p", [text("UI_EN_OLD")])),
      );

      // 3) 空间工作区：整库原生导出模态框（真实提交 -> TransferJobsDrawer 成功）
      await navigate(page, adminHash(`/projects/${projectB}/spaces/${mainSpaceId}`));
      await page.locator('[data-testid="space-export-btn"]').waitFor({ timeout: 30000 });
      await page.locator('[data-testid="space-export-btn"]').click();
      await page.locator('[data-testid="export-space-form"]').waitFor({ timeout: 15000 });
      await page.locator('[data-testid="export-space-format-native_package"]').click();
      await page.locator('[data-testid="export-space-native-locales"]').waitFor({ timeout: 10000 });
      await settleAnimations(page);
      const ovSpaceExport = await overflowMetrics(page);
      assert.equal(ovSpaceExport.documentOverflowPx, 0, "ExportSpaceModal native 1440 pine overflow");
      const axeSpaceExport = await axeZero(page, "ExportSpaceModal native 1440 pine");
      await shot(page, "ui-space-native-export-1440-pine");
      await page.locator('[data-testid="export-space-submit-btn"]').click();
      await page.locator('[data-testid="transfer-jobs-drawer"]').waitFor({ timeout: 30000 });
      await waitFor(
        "UI space export job succeeded",
        () =>
          query(
            `SELECT status FROM document_transfer_jobs WHERE project_id=${literal(projectB)} AND job_type='export_space_native' ORDER BY created_at DESC LIMIT 1`,
          ) === "succeeded",
        90000,
        300,
      );
      await settleAnimations(page);
      const axeDrawer = await axeZero(page, "TransferJobsDrawer native export 1440 pine");
      await shot(page, "ui-transfer-jobs-drawer-1440-pine");
      await page.locator('[data-testid="transfer-drawer-close"]').click();
      await page.locator('[data-testid="transfer-jobs-drawer"]').waitFor({ state: "hidden", timeout: 10000 });

      // 4) 空间工作区：导入向导弹窗原生包预检（子树包）
      await page.locator('[data-testid="space-import-btn"]').click();
      await page.locator('[data-testid="import-space-step-1"]').waitFor({ timeout: 15000 });
      await page
        .locator('[data-testid="import-space-upload-input"]')
        .setInputFiles(subtreePackagePath);
      await page.locator('[data-testid="import-native-preview"]').waitFor({ timeout: 30000 });
      await settleAnimations(page);
      const ovImportWizard = await overflowMetrics(page);
      assert.equal(ovImportWizard.documentOverflowPx, 0, "ImportSpaceWizardModal native 1440 pine overflow");
      const axeImportWizard = await axeZero(page, "ImportSpaceWizardModal native 1440 pine");
      await shot(page, "ui-space-import-wizard-1440-pine");
      await page.keyboard.press("Escape");
      await page.locator('[data-testid="import-space-step-2"]').waitFor({ state: "hidden", timeout: 15000 });
      await focusTestId(page, "space-import-btn");

      // 5) Project 空间列表：导入为新知识空间（管理员入口 + 提交 + 抽屉）
      await navigate(page, adminHash(`/projects/${projectB}/spaces`));
      await page.locator('[data-testid="space-import-new-btn"]').waitFor({ timeout: 30000 });
      await page.locator('[data-testid="space-import-new-btn"]').click();
      await page.locator('[data-testid="import-new-space-step-1"]').waitFor({ timeout: 15000 });
      await page
        .locator('[data-testid="import-new-space-upload-input"]')
        .setInputFiles(approvedPackagePath);
      await page.locator('[data-testid="import-new-space-step-2"]').waitFor({ timeout: 30000 });
      assert.ok(
        (await page.locator('[data-testid="import-new-space-step-2"]').innerText()).includes(
          "DocFabric 原生包",
        ),
      );
      await page.fill('[data-testid="import-new-space-name-input"]', "界面导入空间");
      await page.fill('[data-testid="import-new-space-slug-input"]', "ui-imported-space");
      await settleAnimations(page);
      const ovImportNew = await overflowMetrics(page);
      assert.equal(ovImportNew.documentOverflowPx, 0, "ImportNewSpaceModal preview 1440 pine overflow");
      const axeImportNew = await axeZero(page, "ImportNewSpaceModal preview 1440 pine");
      await shot(page, "ui-import-new-space-1440-pine");
      await page.locator('[data-testid="import-new-space-submit-btn"]').click();
      await page.locator('[data-testid="transfer-jobs-drawer"]').waitFor({ timeout: 30000 });
      await waitFor(
        "UI import new space completed",
        () =>
          Number(
            query(
              `SELECT count(*) FROM spaces WHERE project_id=${literal(projectB)} AND slug='ui-imported-space'`,
            ),
          ) === 1,
        90000,
        300,
      );
      const uiSpaceRow = queryJSON(
        `SELECT json_build_object('id',id,'name',name,'slug',slug) FROM spaces WHERE project_id=${literal(projectB)} AND slug='ui-imported-space'`,
      );
      assert.equal(uiSpaceRow.name, "界面导入空间");
      assert.equal(
        query(`SELECT count(*) FROM documents WHERE space_id=${literal(uiSpaceRow.id)}`),
        "2",
      );
      await page.locator('[data-testid="transfer-drawer-close"]').click();
      await page.locator('[data-testid="transfer-jobs-drawer"]').waitFor({ state: "hidden", timeout: 10000 });
      entry.mainFlow = {
        downloaded: fs.statSync(uiDocDownloadPath).size,
        overwriteZhBody: true,
        overwrittenEnUntouched: true,
        spaceExportJob: "succeeded",
        importWizardPreview: true,
        importedSpaceId: uiSpaceRow.id,
      };
      run.ui.modals = {
        documentNativeExport: axeExport,
        importOverwrite: axeOverwrite,
        exportSpace: axeSpaceExport,
        transferDrawer: axeDrawer,
        importWizard: axeImportWizard,
        importNewSpace: axeImportNew,
      };
      run.uiMatrix.push({
        viewport: "1440x900",
        theme: "pine",
        mode: "light",
        overflowPx: Math.max(
          ovExport.documentOverflowPx,
          ovOverwrite.documentOverflowPx,
          ovSpaceExport.documentOverflowPx,
          ovImportWizard.documentOverflowPx,
          ovImportNew.documentOverflowPx,
        ),
        axeCritical: Math.max(
          axeExport.critical,
          axeOverwrite.critical,
          axeSpaceExport.critical,
          axeDrawer.critical,
          axeImportWizard.critical,
          axeImportNew.critical,
        ),
        axeSerious: Math.max(
          axeExport.serious,
          axeOverwrite.serious,
          axeSpaceExport.serious,
          axeDrawer.serious,
          axeImportWizard.serious,
          axeImportNew.serious,
        ),
        screenshots: [
          "ui-document-native-export-1440-pine.png",
          "ui-import-overwrite-1440-pine.png",
          "ui-space-native-export-1440-pine.png",
          "ui-transfer-jobs-drawer-1440-pine.png",
          "ui-space-import-wizard-1440-pine.png",
          "ui-import-new-space-1440-pine.png",
        ],
        pageErrors: 0,
      });
      await context.close();

      // 其余 3 组合矩阵：1440 midnight / 390 pine / 390 midnight
      for (const combo of [
        { viewport: "1440x900", width: 1440, height: 900, theme: "midnight", mode: "dark" },
        { viewport: "390x844", width: 390, height: 844, theme: "pine", mode: "light" },
        { viewport: "390x844", width: 390, height: 844, theme: "midnight", mode: "dark" },
      ]) {
        const ctx = await browser.newContext({
          viewport: { width: combo.width, height: combo.height },
        });
        await ctx.addInitScript((id) => {
          try {
            window.localStorage.setItem("docfabric:console-theme", id);
          } catch {}
        }, combo.theme);
        const p = await loginThroughUi(ctx, adminEmail);
        await navigate(p, editorUrl(docBUi, spaceBExisting));
        await waitEditor(p);
        await p.locator('[data-testid="document-export-menu"]').click();
        await p.locator('[data-testid="document-export-menu-native"]').click();
        await p.locator('[data-testid="document-native-export-form"]').waitFor({ timeout: 15000 });
        await p.locator('[data-slot="dropdown-menu-content"]').waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
        await settleAnimations(p);
        const ov1 = await overflowMetrics(p);
        assert.equal(ov1.documentOverflowPx, 0, `document-native-export overflow ${combo.viewport} ${combo.mode}`);
        const axe1 = await axeZero(p, `document-native-export ${combo.viewport} ${combo.mode}`);
        await shot(p, `ui-document-native-export-${combo.viewport}-${combo.mode}`);
        await p.keyboard.press("Escape");
        await p.locator('[data-testid="document-native-export-form"]').waitFor({ state: "hidden", timeout: 10000 });
        await focusTestId(p, "document-export-menu");
        await navigate(p, adminHash(`/projects/${projectB}/spaces`));
        await p.locator('[data-testid="space-import-new-btn"]').waitFor({ timeout: 30000 });
        await p.locator('[data-testid="space-import-new-btn"]').click();
        await p.locator('[data-testid="import-new-space-step-1"]').waitFor({ timeout: 15000 });
        await p
          .locator('[data-testid="import-new-space-upload-input"]')
          .setInputFiles(approvedPackagePath);
        await p.locator('[data-testid="import-new-space-step-2"]').waitFor({ timeout: 30000 });
        await settleAnimations(p);
        const ov2 = await overflowMetrics(p);
        assert.equal(ov2.documentOverflowPx, 0, `import-new-space overflow ${combo.viewport} ${combo.mode}`);
        const axe2 = await axeZero(p, `import-new-space ${combo.viewport} ${combo.mode}`);
        await shot(p, `ui-import-new-space-${combo.viewport}-${combo.mode}`);
        await p.keyboard.press("Escape");
        await p.locator('[data-testid="import-new-space-step-2"]').waitFor({ state: "hidden", timeout: 10000 });
        await focusTestId(p, "space-import-new-btn");
        run.uiMatrix.push({
          viewport: combo.viewport,
          theme: combo.theme,
          mode: combo.mode,
          overflowPx: Math.max(ov1.documentOverflowPx, ov2.documentOverflowPx),
          axeCritical: Math.max(axe1.critical, axe2.critical),
          axeSerious: Math.max(axe1.serious, axe2.serious),
          screenshots: [
            `ui-document-native-export-${combo.viewport}-${combo.mode}.png`,
            `ui-import-new-space-${combo.viewport}-${combo.mode}.png`,
          ],
          pageErrors: 0,
        });
        await ctx.close();
      }
      run.ui.combinations = run.uiMatrix.length;
      markPass(
        "Admin Web 原生包五大入口真实浏览器主流程 + 1440/390 × pine/midnight 四组合 axe 0 critical/serious + 0 横向溢出 + Escape 焦点恢复通过",
      );
    },
  );

  // Re-scan global pageErrors (newPage listeners) for this round
  assert.deepEqual(
    run.pageErrors,
    [],
    `unexpected pageErrors: ${JSON.stringify(run.pageErrors.slice(0, 5))}`,
  );

  const PART1_END = true;
}

main().then(async () => {
  run.finishedAt = new Date().toISOString();
  run.label = runLabel ?? `round-${(loadReport()?.runs.length ?? 0) + 1}`;
  run.result = "pass";
  run.expectedAbsenceReads = {
    patterns: EXPECTED_ABSENCE_READS.map((i) => `${i.status} ${i.pattern}`),
    occurrences: expectedAbsence,
  };
  const existing = loadReport();
  const report = existing ?? {
    task: "P2-T157",
    epic: "P2-E33",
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
})
.catch((error) => {
  run.finishedAt = new Date().toISOString();
  run.result = "fail";
  run.error = String(error?.stack ?? error);
  run.label = runLabel ?? `round-${(loadReport()?.runs.length ?? 0) + 1}`;
  try {
    const existing = loadReport();
    const report = existing ?? {
      task: "P2-T157",
      epic: "P2-E33",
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
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  } catch {
    /* ignore report write failure */
  }
  console.error(error);
  process.exitCode = 1;
})
.finally(async () => {
  try {
    if (browser) await browser.close();
  } catch {}
  for (const state of children.reverse()) await stopProcess(state);
  if (process.env.P2T157_KEEP_STACK === "1") {
    console.error(`keeping stack containers for diagnosis: tag=${tag}`);
  } else {
    for (const name of [meiliContainer, storageContainer, pgContainer]) {
      spawnSync("docker", ["rm", "--force", "--volumes", name], {
        stdio: "ignore",
      });
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

const PART1_END = true;
