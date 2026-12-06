// @ts-nocheck
// P2-T131: 嵌套容器块（P2-E28）全闭环真实隔离栈联合验收
//
// 隔离真实栈（每轮独立创建、退出即清理）：
//   * 一次性 PostgreSQL 17.2（deploy/compose.yaml 锁定摘要）
//   * 一次性 RustFS（scripts/object-storage.mjs 锁定摘要）
//   * 一次性 Meilisearch v1.55（deploy/compose.yaml 锁定摘要）
//   * 真实 docfabric-server 容器镜像（deploy/docker/backend.Dockerfile --target server：Go Core + 内嵌 /admin/）
//   * 真实 docfabric-worker 容器镜像（--target worker：离线 typst 0.15.1 / Noto CJK / mitex 0.2.7）
//   * 真实 docfabric-renderer 容器镜像（deploy/docker/site-renderer.Dockerfile：多站点 site-renderer）
//   * Playwright Chromium + @axe-core/playwright
//
// 六组端到端联合验收场景（S1～S6）：
//   S1 写时校验与存量兼容：422（table-in-table / tabs-in-tabs / 深度 4）vs 200（合法嵌套矩阵 + 提审批准）+ 历史快照读取/Publication 回滚零受影响
//   S2 编辑器容器内可视化新增与安全删改（Document / Snippet / FAQ）：展开 details/tabs 用内层 + 插块、tableCell 隐藏表格、tabs 隐藏标签页、删 sole table 保底空段 + Cmd+Z 一步还原、粘贴嵌套表展平并保存 200
//   S3 折叠与切页零浮层泄露回归：details 折叠后鼠标移过原表格坐标区域 0 .table-insert-guide-container & 0 .table-pop-toolbar，重展开加行/加列/合并单元格，tabs 切页同步清零
//   S4 四格式导出与往返导入验真：单篇 MD ZIP、OOXML .docx（逐 <w:tc> 尾 <w:p> 与嵌套宽度）、离线 Typst PDF（多页且单元格标题不进 outline）、EPUB（合法 XHTML/CSS 且无单元格标题进 TOC）、整 Space MD ZIP 导出→导入新 Space 往返零 422
//   S5 发布激活与读者端 5 模板渲染/无障碍：5 套模板 × 明暗双主题 × 1440×900 / 390×844（20 组合）+ admin-web（4 组合）0 溢出、axe 0 critical/serious、折叠/页签/横向滚动/灯箱/锚点揭示
//   S6 既有核心链路回归与安全边界：嵌套容器文本与块级批注（13 类产物零污染）、AI 翻译结构保护、viewer 只读边界、归档 Space 409 冻结边界
//
// 机读报告：docs/issues/evidence/P2-T131-report.json（多轮追加 runs[]）
// 截图（本地留存）：docs/issues/evidence/screenshots/P2-T131/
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
const tag = `docfabric-p2t131-${process.pid}`;
const pgContainer = `${tag}-pg`;
const storageContainer = `${tag}-storage`;
const meiliContainer = `${tag}-meili`;
const workerContainer = `${tag}-worker`;
const serverContainer = `${tag}-server`;
const rendererContainer = `${tag}-renderer`;

const emptyDb = "p2t131_empty";
const stackDb = "p2t131_stack";
const bucket = "docfabric-p2t131";

const orgId = "org-p2t131";
const projectId = "prj-p2t131";
const archivedProjectId = "prj-p2t131-arch";
const spaceMainId = "spc-p2t131-main";
const spaceSiteId = "spc-p2t131-site";
const spaceLegacyId = "spc-p2t131-legacy";
const spaceArchivedId = "spc-p2t131-arch";

const adminUserId = "p2t131-admin";
const editorUserId = "p2t131-editor";
const reviewerUserId = "p2t131-reviewer";
const viewerUserId = "p2t131-viewer";
const outsiderUserId = "p2t131-outsider";

const adminEmail = "p2t131-admin@example.com";
const editorEmail = "p2t131-editor@example.com";
const reviewerEmail = "p2t131-reviewer@example.com";
const viewerEmail = "p2t131-viewer@example.com";
const outsiderEmail = "p2t131-outsider@example.com";
const password = "DocFabric-P2-T131-Pass!";

// 正文与特殊结构标记
const BODY_MARKER = "NESTEDP2T131ZQ";
const CELL_HEADING_SECRET = "CELLSECRETHEADINGNOTOC";
const ANN_MARKER = "ANNT131ZQ";
const SHAPE_MARKER = "NESTEDBOARDZQ";

const evidenceDir = path.resolve(root, "docs/issues/evidence");
const screenshotRoot = path.join(evidenceDir, "screenshots", "P2-T131");
const reportPath = path.join(evidenceDir, "P2-T131-report.json");
fs.mkdirSync(screenshotRoot, { recursive: true });

const runLabel = process.env.P2T131_RUN_LABEL ?? null;
const freshReport = process.env.P2T131_FRESH === "1";
const skipImageBuild = process.env.P2T131_SKIP_IMAGE_BUILD === "1";
const hostRuntime = process.env.P2T131_HOST_RUNTIME === "1";

const serverImage =
  process.env.P2T131_SERVER_IMAGE ?? "docfabric-server:p2t131";
const workerImage =
  process.env.P2T131_WORKER_IMAGE ?? "docfabric-worker:p2t131";
const rendererImage =
  process.env.P2T131_RENDERER_IMAGE ?? "docfabric-renderer:p2t131";

const TEMPLATES = [
  "help-center",
  "developer-portal",
  "internal-knowledge",
  "partner-portal",
  "blank",
];

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t131-"));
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
    /* first run or unreadable */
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
  scenes: [],
  validation: {},
  editorMatrix: {},
  exportRoundtrip: {},
  siteMatrix: [],
  adminResponsiveMatrix: [],
  annotations: {},
  ai: {},
  security: {},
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
  { status: 403, pattern: /\/organizations\/.+\/identity-provider$/, scene: "S6" },
  { status: 404, pattern: /\/snippets\/.+\/draft(\?|$)/ },
  { status: 404, pattern: /\/faqs\/.+\/draft(\?|$)/ },
  { status: 404, pattern: /\/assets\/.*$/ },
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
      `p2t131-${String(idempotency).padStart(4, "0")}-${randomUUID()}`;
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

/* ------------------------------------------------------------ ZIP & XML 验真 */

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

/** 轻量严格 XML 树解析器：用于 OOXML <w:tc> 尾节点/宽度核查与 EPUB XHTML 合法性验证。 */
function parseXmlTree(xmlString, sourceLabel = "xml") {
  const stack = [];
  let root = null;
  // 剔除 XML 声明、DOCTYPE 与注释
  const cleaned = xmlString
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[\s\S]*?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  const tagRe = /<(\/?)([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>/g;
  let match;
  while ((match = tagRe.exec(cleaned))) {
    const [, isClose, fullName, attrStr, selfClose] = match;
    const local = fullName.includes(":") ? fullName.split(":").at(-1) : fullName;
    if (isClose) {
      const top = stack.pop();
      assert.ok(
        top && top.fullName === fullName,
        `${sourceLabel}: mismatched XML closing tag </${fullName}> (expected </${top?.fullName}>)`,
      );
      continue;
    }
    const attrs = {};
    const attrRe = /([A-Za-z_][\w:.-]*)="([^"]*)"/g;
    let am;
    while ((am = attrRe.exec(attrStr))) {
      const aLocal = am[1].includes(":") ? am[1].split(":").at(-1) : am[1];
      attrs[aLocal] = am[2];
      attrs[am[1]] = am[2];
    }
    const node = { fullName, local, attrs, children: [] };
    if (stack.length > 0) {
      stack[stack.length - 1].children.push(node);
    } else {
      root = node;
    }
    if (!selfClose) {
      stack.push(node);
    }
  }
  assert.equal(
    stack.length,
    0,
    `${sourceLabel}: unclosed XML tags remaining: ${stack.map((n) => n.fullName).join(",")}`,
  );
  assert.ok(root, `${sourceLabel}: empty XML root`);
  return root;
}

function findAllXmlNodes(node, local) {
  const out = [];
  const walk = (cur) => {
    if (!cur) return;
    if (cur.local === local) out.push(cur);
    for (const ch of cur.children) walk(ch);
  };
  walk(node);
  return out;
}

function inspectDocxOoxmlInvariants(docxBuffer) {
  const entries = readZipEntries(docxBuffer);
  for (const [name, entry] of entries) {
    if (name.endsWith(".xml") || name.endsWith(".rels")) {
      parseXmlTree(entry.bytes.toString("utf8"), name);
    }
  }
  const docXml = unzipText(docxBuffer, "word/document.xml");
  const root = parseXmlTree(docXml, "word/document.xml");
  const allTc = findAllXmlNodes(root, "tc");
  assert.ok(allTc.length > 0, "DOCX must contain <w:tc> elements");

  let checkedNestedTables = 0;
  let checkedExtents = 0;
  for (let i = 0; i < allTc.length; i += 1) {
    const tc = allTc[i];
    assert.ok(tc.children.length > 0, `tc[${i}] must not be empty`);
    const last = tc.children[tc.children.length - 1];
    assert.equal(
      last.local,
      "p",
      `tc[${i}] must end with <w:p>, got <w:${last.local}>`,
    );
    const tcPr = tc.children.find((c) => c.local === "tcPr");
    const tcWNode = tcPr?.children.find((c) => c.local === "tcW");
    const tcWidthTwips = Number(tcWNode?.attrs?.w ?? 0);
    if (tcWidthTwips <= 0) continue;

    for (const ch of tc.children) {
      if (ch.local === "tbl") {
        const tblPr = ch.children.find((c) => c.local === "tblPr");
        const tblW = Number(
          tblPr?.children.find((c) => c.local === "tblW")?.attrs?.w ?? 0,
        );
        const tblInd = Number(
          tblPr?.children.find((c) => c.local === "tblInd")?.attrs?.w ?? 0,
        );
        checkedNestedTables += 1;
        assert.ok(
          tblW <= tcWidthTwips,
          `tc[${i}] nested tblW (${tblW}) <= tcWidth (${tcWidthTwips})`,
        );
        assert.ok(
          tblW + tblInd <= tcWidthTwips,
          `tc[${i}] nested tblW+tblInd (${tblW}+${tblInd}) <= tcWidth (${tcWidthTwips})`,
        );
      }
    }
    for (const ext of findAllXmlNodes(tc, "extent")) {
      const cx = Number(ext.attrs.cx ?? 0);
      if (cx > 0) {
        checkedExtents += 1;
        assert.ok(
          cx <= tcWidthTwips * 635,
          `tc[${i}] image extent cx (${cx}) <= tcWidth*635 (${tcWidthTwips * 635})`,
        );
      }
    }
  }
  return {
    xmlParts: [...entries.keys()].filter(
      (n) => n.endsWith(".xml") || n.endsWith(".rels"),
    ).length,
    tcCount: allTc.length,
    checkedNestedTables,
    checkedExtents,
  };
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

function drawingViewSchema() {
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
  return {
    schemaVersion: 1,
    settings: {
      background: "#ffffff",
      grid: { visible: true, size: 20, color: "#e5e7eb", snap: true },
    },
    elements: [
      {
        visualId: "n-1",
        kind: "model-node",
        parentVisualId: null,
        zIndex: 1,
        transform: { x: 40, y: 40, width: 160, height: 72, rotation: 0 },
        locked: false,
        groupVisualId: null,
        modelRef: { commonId: "n-1" },
        shape: "rectangle",
        text: { value: SHAPE_MARKER },
        style: {
          fill: { color: "#e8f0fe", opacity: 1 },
          stroke: { style: "solid", width: 2, color: "#1a73e8", opacity: 1 },
          opacity: 1,
          text: textStyle("#1f2937", 14),
        },
      },
    ],
    edges: [],
  };
}

function drawingSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="152" viewBox="0 0 480 152"><rect x="0" y="0" width="480" height="152" fill="#ffffff"/><rect x="40" y="40" width="160" height="72" rx="8" fill="#e8f0fe" stroke="#1a73e8" stroke-width="2"/><text x="120" y="82" font-family="Noto Sans CJK SC, sans-serif" font-size="14" text-anchor="middle" fill="#1f2937">${SHAPE_MARKER}</text></svg>`;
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

async function axeZero(page, label, includeSelector = null, ignoreSelectors = []) {
  let builder = new AxeBuilder({ page }).withTags([
    "wcag2a",
    "wcag2aa",
    "wcag21a",
    "wcag21aa",
  ]);
  if (includeSelector) builder = builder.include(includeSelector);
  const results = await builder.analyze();
  const blocking = results.violations.filter((violation) => {
    if (violation.impact !== "critical" && violation.impact !== "serious") {
      return false;
    }
    if (ignoreSelectors.length === 0) return true;
    return violation.nodes.some(
      (n) =>
        !n.target.some((sel) =>
          ignoreSelectors.some((ig) => String(sel).includes(ig)),
        ),
    );
  });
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
const cell = (id, ...content) => ({
  type: "tableCell",
  id,
  content,
});
const th = (id, ...content) => ({
  type: "tableHeader",
  id,
  content,
});
const row = (id, ...cells) => ({
  type: "tableRow",
  id,
  content: cells,
});

function buildInvalidFixtures() {
  const simpleTable = (prefix) => ({
    type: "table",
    id: `${prefix}-t`,
    content: [
      row(
        `${prefix}-r1`,
        cell(`${prefix}-c1`, paragraph(`${prefix}-p1`, "A")),
        cell(`${prefix}-c2`, paragraph(`${prefix}-p2`, "B")),
      ),
    ],
  });
  return {
    nestedTableDirect: kdoc({
      type: "table",
      id: "inv-ntd-outer",
      content: [
        row(
          "inv-ntd-r1",
          cell("inv-ntd-c1", simpleTable("inv-ntd-inner")),
          cell("inv-ntd-c2", paragraph("inv-ntd-p2", "OK")),
        ),
      ],
    }),
    nestedTableIndirect: kdoc({
      type: "table",
      id: "inv-nti-outer",
      content: [
        row(
          "inv-nti-r1",
          cell("inv-nti-c1", {
            type: "details",
            id: "inv-nti-det",
            attrs: { summary: "折叠内嵌表" },
            content: [simpleTable("inv-nti-inner")],
          }),
          cell("inv-nti-c2", paragraph("inv-nti-p2", "OK")),
        ),
      ],
    }),
    nestedTabsDirect: kdoc({
      type: "tabs",
      id: "inv-tabs-outer",
      content: [
        {
          type: "tab",
          id: "inv-tab-1",
          attrs: { label: "Outer" },
          content: [
            {
              type: "tabs",
              id: "inv-tabs-inner",
              content: [
                {
                  type: "tab",
                  id: "inv-tab-inner-1",
                  attrs: { label: "Inner" },
                  content: [paragraph("inv-tabs-p", "illegal")],
                },
              ],
            },
          ],
        },
      ],
    }),
    depthFour: kdoc({
      type: "details",
      id: "inv-d4-det",
      attrs: { summary: "L1" },
      content: [
        {
          type: "tabs",
          id: "inv-d4-tabs",
          content: [
            {
              type: "tab",
              id: "inv-d4-tab1",
              attrs: { label: "L2" },
              content: [
                {
                  type: "callout",
                  id: "inv-d4-callout",
                  attrs: { kind: "info" },
                  content: [simpleTable("inv-d4-l4")],
                },
              ],
            },
          ],
        },
      ],
    }),
  };
}

/** 构造完整合法嵌套矩阵文档（S1/S4/S5/S6 共用基座，100% 满足 R1/R2/R3）。 */
function buildFullNestedMatrixKDoc({ assetId, drawingId, longRows = 32 }) {
  const longTableRows = [
    row(
      "mx-long-hdr",
      th("mx-lh1", paragraph("mx-lh1-p", "序号")),
      th("mx-lh2", paragraph("mx-lh2-p", "嵌套分页验证项")),
      th("mx-lh3", paragraph("mx-lh3-p", "约束结果")),
    ),
  ];
  for (let i = 1; i <= longRows; i += 1) {
    longTableRows.push(
      row(
        `mx-lr-${i}`,
        cell(`mx-lc1-${i}`, paragraph(`mx-lp1-${i}`, `ROW_${i}`)),
        cell(
          `mx-lc2-${i}`,
          paragraph(`mx-lp2-${i}`, `折叠容器跨页长表测试行 ${i}（${BODY_MARKER}）`),
        ),
        cell(`mx-lc3-${i}`, paragraph(`mx-lp3-${i}`, "PASS")),
      ),
    );
  }
  return kdoc(
    heading("mx-h1", 1, `嵌套容器矩阵总览 ${BODY_MARKER}`),
    paragraph(
      "mx-intro",
      `本文验证嵌套容器全闭环：details→table、tabs→table、tableCell 复杂块、深度 3（details→callout→table）与导出版面（${BODY_MARKER}）。`,
    ),
    {
      type: "details",
      id: "mx-details-main",
      attrs: { summary: "展开查看嵌套表格与多块单元格" },
      content: [
        paragraph("mx-det-p1", "折叠块内部嵌套表格与复杂单元格："),
        {
          type: "table",
          id: "mx-det-table",
          content: [
            row(
              "mx-dt-r1",
              th("mx-dt-h1", paragraph("mx-dt-h1-p", "复合单元格 A")),
              th("mx-dt-h2", paragraph("mx-dt-h2-p", "复合单元格 B")),
            ),
            row(
              "mx-dt-r2",
              cell(
                "mx-dt-c1",
                heading("mx-cell-secret-h", 3, CELL_HEADING_SECRET),
                {
                  type: "bulletList",
                  id: "mx-cell-list",
                  content: [
                    {
                      type: "listItem",
                      id: "mx-cell-li1",
                      content: [paragraph("mx-cell-li1-p", "单元格列表项 1")],
                    },
                    {
                      type: "listItem",
                      id: "mx-cell-li2",
                      content: [paragraph("mx-cell-li2-p", "单元格列表项 2")],
                    },
                  ],
                },
                {
                  type: "codeBlock",
                  id: "mx-cell-code",
                  attrs: { language: "ts" },
                  content: [text("const nestedOk = true;")],
                },
                {
                  type: "callout",
                  id: "mx-cell-callout",
                  attrs: { kind: "warning" },
                  content: [
                    paragraph("mx-cell-co-p", "单元格内提示框应按 tcWidth 收缩。"),
                  ],
                },
              ),
              cell(
                "mx-dt-c2",
                paragraph("mx-dt-c2-p", "单元格内图片与数学公式："),
                {
                  type: "image",
                  id: "mx-cell-img",
                  attrs: {
                    assetId,
                    altText: "嵌套单元格示意图",
                    width: 240,
                  },
                },
                ...(drawingId
                  ? [
                      {
                        type: "drawingBlock",
                        id: "mx-cell-drw",
                        attrs: {
                          drawingId,
                          version: 1,
                          title: "嵌套画板",
                          width: 320,
                        },
                      },
                    ]
                  : []),
              ),
            ),
          ],
        },
        {
          type: "callout",
          id: "mx-det-callout-l2",
          attrs: { kind: "info" },
          content: [
            paragraph("mx-d2-p", "以下表格位于 details(1) → callout(2) → table(3)："),
            {
              type: "table",
              id: "mx-d3-table",
              content: [
                row(
                  "mx-d3-r1",
                  th("mx-d3-h1", paragraph("mx-d3-h1-p", "层级")),
                  th("mx-d3-h2", paragraph("mx-d3-h2-p", "状态")),
                ),
                row(
                  "mx-d3-r2",
                  cell("mx-d3-c1", paragraph("mx-d3-c1-p", "Depth 3")),
                  cell("mx-d3-c2", paragraph("mx-d3-c2-p", "Valid")),
                ),
              ],
            },
          ],
        },
      ],
    },
    {
      type: "tabs",
      id: "mx-tabs-main",
      content: [
        {
          type: "tab",
          id: "mx-tab-0",
          attrs: { label: "页签一：表格与折叠块" },
          content: [
            paragraph("mx-t0-p", "TAB_ZERO_CONTENT_MARKER"),
            {
              type: "table",
              id: "mx-tab0-table",
              content: [
                row(
                  "mx-t0-r1",
                  th("mx-t0-h1", paragraph("mx-t0-h1-p", "指标")),
                  th("mx-t0-h2", paragraph("mx-t0-h2-p", "期望")),
                ),
                row(
                  "mx-t0-r2",
                  cell("mx-t0-c1", paragraph("mx-t0-c1-p", "横向溢出")),
                  cell("mx-t0-c2", paragraph("mx-t0-c2-p", "0px")),
                ),
              ],
            },
            {
              type: "details",
              id: "mx-tab0-details",
              attrs: { summary: "页签一内嵌折叠块（深度 2）" },
              content: [
                paragraph("mx-t0-det-p", "Tabs(1) → Details(2) → Callout(3) 合法。"),
              ],
            },
          ],
        },
        {
          type: "tab",
          id: "mx-tab-1",
          attrs: { label: "页签二：深层锚点" },
          content: [
            paragraph("mx-t1-p", "TAB_ONE_CONTENT_MARKER"),
            {
              type: "details",
              id: "mx-tab1-details",
              attrs: { summary: "隐藏在页签二折叠块内的目标标题" },
              content: [
                heading("deep-target-heading", 2, "深层锚点目标标题"),
                paragraph("mx-t1-det-p", "跳转 #deep-target-heading 应自动切页签并展开折叠块。"),
              ],
            },
          ],
        },
      ],
    },
    {
      type: "callout",
      id: "mx-callout-wide",
      attrs: { kind: "tip" },
      content: [
        paragraph("mx-cw-p", "7 列宽表在桌面与 390px 移动视口下通过 .kdoc-table-scroll 横向滚动，不撑破外层页面。"),
        {
          type: "table",
          id: "mx-wide-table",
          content: [
            row(
              "mx-wt-r1",
              ...Array.from({ length: 7 }, (_, i) =>
                th(`mx-wt-h${i}`, paragraph(`mx-wt-hp${i}`, `Col_Header_${i + 1}_Wide`)),
              ),
            ),
            row(
              "mx-wt-r2",
              ...Array.from({ length: 7 }, (_, i) =>
                cell(`mx-wt-c${i}`, paragraph(`mx-wt-cp${i}`, `LongUnbrokenToken_Col${i + 1}_ABCDEFGHIJKLMNOPQRSTUVWXYZ`)),
              ),
            ),
          ],
        },
      ],
    },
    {
      type: "details",
      id: "mx-details-paginated",
      attrs: { summary: "跨页多行长表" },
      content: [
        {
          type: "table",
          id: "mx-long-table",
          content: longTableRows,
        },
      ],
    },
  );
}

/* ============================================================== bootstrap */

const scenes = [];
const onlyScenes = new Set(
  (process.env.P2T131_SCENES ?? "")
    .split(",")
    .map((name) => name.trim().toUpperCase())
    .filter(Boolean),
);
const sceneEnabled = (id) => onlyScenes.size === 0 || onlyScenes.has(`S${id}`);

async function scene(meta, body) {
  const entry = { id: meta.id, title: meta.title };
  if (!sceneEnabled(meta.id)) {
    entry.status = "skipped";
    entry.skippedReason = "P2T131_SCENES filter";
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

async function documentDraft(documentId, locale = "zh-CN") {
  const res = await ok(
    adminCookie,
    "GET",
    `/documents/${documentId}/draft?locale=${locale}`,
  );
  return { ...res.body, etag: res.etag };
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
    await wait(350);
  }
  throw new Error(
    `timeout waiting for transfer job ${jobId}: ${JSON.stringify(last)?.slice(0, 800)}`,
  );
}

/* ================================================= 隔离基础设施启动 */

const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
run.environment.startedAt = new Date().toISOString();
run.baseline = command("git", ["rev-parse", "HEAD"]);

try {
  // 1. PostgreSQL 17.2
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

  // 空库迁移自检
  createDb(emptyDb);
  applySQL(emptyDb, migrationSQL(migrations));
  const emptyTables = Number(
    queryDb(emptyDb, "SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
  );
  assert.equal(emptyTables, 140, "0001..0002 yields 140 public tables");
  applySQL(emptyDb, migrationSQL(migrations));
  run.migrations.empty = { database: emptyDb, migrations: 2, tables: emptyTables };
  markPass(`一次性 PostgreSQL 17.2 就绪，空库 0001..0002 / ${emptyTables} 表 / 幂等重放通过`);

  // 2. 构建并验证三端生产镜像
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
  if (!skipImageBuild && !hostRuntime) {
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
    for (const [label, image] of [
      ["server", serverImage],
      ["worker", workerImage],
      ["renderer", rendererImage],
    ]) {
      assert.equal(images[label].exitCode, 0, `${label} image build exit 0:\n${images[label].tail}`);
      assert.ok(imageExists(image), `${label} image exists: ${image}`);
    }
  } else if (!skipImageBuild && hostRuntime) {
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
    assert.equal(images.worker.exitCode, 0, images.worker.tail);
  }
  run.images = images;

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
  markPass(`生产镜像就绪（离线 ${workerTypst} / --network none）`, images);

  // 3. RustFS + Meilisearch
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
    const payloadHash = hash(body ?? Buffer.alloc(0));
    const canonicalHeaders = `content-type:${contentType}\nhost:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
    const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date";
    const canonicalRequest = [method, canonicalPath, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
    const scope = `${dateStamp}/us-east-1/s3/aws4_request`;
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, hash(canonicalRequest)].join("\n");
    const hmac = (key, data) => crypto.createHmac("sha256", key).update(data).digest();
    const signingKey = hmac(hmac(hmac(hmac("AWS4" + storageState.secretKey, dateStamp), "us-east-1"), "s3"), "aws4_request");
    const signature = crypto.createHmac("sha256", signingKey).update(stringToSign).digest("hex");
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
  const bucketRes = await s3Request({
    method: "PUT",
    canonicalPath: s3Path(bucket),
    body: Buffer.alloc(0),
    contentType: "application/xml",
  });
  assert.ok(
    (bucketRes.status >= 200 && bucketRes.status < 300) || bucketRes.status === 409,
    `S3 bucket create -> ${bucketRes.status}`,
  );
  run.environment.rustfs = { container: storageContainer, bucket };

  const meiliMatch = compose.match(/image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]{64})/);
  assert(meiliMatch, "deploy/compose.yaml must pin Meilisearch by digest");
  meiliKey = `p2t131-${crypto.randomBytes(8).toString("hex")}`;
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

  // 4. 初始化业务栈库 & 启动 Core / Worker / Renderer
  createDb(stackDb);
  applySQL(stackDb, migrationSQL(migrations));

  coreOrigin = `http://127.0.0.1:${await freePort()}`;
  coreBase = `${coreOrigin}/api/v1`;
  rendererBase = `http://127.0.0.1:${await freePort()}`;
  rendererSecret = `p2t131-renderer-${crypto.randomBytes(12).toString("hex")}`;
  const oidcKey = crypto.randomBytes(32).toString("hex");
  const sharedEnv = {
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: stackDb,
    PGSSLMODE: "disable",
    ...storageState.env,
    DOCFABRIC_S3_BUCKET: bucket,
    DOCFABRIC_S3_PREFIX: "p2t131/",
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
    DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
    DOCFABRIC_AI_ALLOW_PRIVATE: "true",
  };
  const dbEnv = {
    ...process.env,
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
    ...sharedEnv,
  };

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
          "P2T131 嵌套容器验收组织",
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
  bootstrap(adminUserId, "T131 Admin", adminEmail);
  bootstrap(editorUserId, "T131 Editor", editorEmail);
  bootstrap(reviewerUserId, "T131 Reviewer", reviewerEmail);
  bootstrap(viewerUserId, "T131 Viewer", viewerEmail);
  bootstrap(outsiderUserId, "T131 Outsider", outsiderEmail);

  const archivedSeedBody = kdoc(
    heading("arch-h1", 1, "归档嵌套文档"),
    {
      type: "details",
      id: "arch-det",
      attrs: { summary: "归档折叠块" },
      content: [paragraph("arch-det-p", "归档空间可导出但禁止编辑。")],
    },
  );
  query(`
    UPDATE users SET must_change_password=false
     WHERE email IN (${literal(adminEmail)},${literal(editorEmail)},${literal(reviewerEmail)},${literal(viewerEmail)},${literal(outsiderEmail)});
    UPDATE organization_memberships SET role='editor' WHERE user_id='${editorUserId}';
    UPDATE organization_memberships SET role='reviewer' WHERE user_id='${reviewerUserId}';
    UPDATE organization_memberships SET role='viewer' WHERE user_id='${viewerUserId}';
    UPDATE organization_memberships SET role='viewer' WHERE user_id='${outsiderUserId}';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('${projectId}','${orgId}','嵌套容器验收项目','zh-CN','prj131-mv1'),
      ('${archivedProjectId}','${orgId}','归档项目','zh-CN','prj131-mv2');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${projectId}','${adminUserId}','administrator'),
      ('${projectId}','${editorUserId}','editor'),
      ('${projectId}','${reviewerUserId}','reviewer'),
      ('${projectId}','${viewerUserId}','viewer'),
      ('${archivedProjectId}','${adminUserId}','administrator');
    UPDATE projects SET lifecycle='archived' WHERE id='${archivedProjectId}';
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug) VALUES
      ('${spaceMainId}','${projectId}','嵌套主空间','zh-CN','inherit','nested-main'),
      ('${spaceSiteId}','${projectId}','嵌套站点空间','zh-CN','inherit','nested-site'),
      ('${spaceLegacyId}','${projectId}','历史兼容空间','zh-CN','inherit','nested-legacy'),
      ('${spaceArchivedId}','${projectId}','归档嵌套空间','zh-CN','inherit','nested-archived');
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES
      ('p2t131-archdoc','${projectId}','${spaceArchivedId}','p2t131-arch-mv','nested-archived-doc');
    INSERT INTO document_variants(document_id,locale,editorial_state) VALUES
      ('p2t131-archdoc','zh-CN','draft');
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
      ('p2t131-archdoc','zh-CN','w1','归档嵌套文档','Internal',${jsonb(archivedSeedBody)});
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
      ('p2t131-archdoc','zh-CN',1,'w1','归档嵌套文档','Internal',${jsonb(archivedSeedBody)});
    UPDATE document_variants SET editorial_state='approved', approved_revision=1 WHERE document_id='p2t131-archdoc' AND locale='zh-CN';
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
      ('p2t131-archdoc','${spaceArchivedId}','document',NULL,1,'p2t131-archdoc','sn131-arch');
    UPDATE spaces SET lifecycle='archived' WHERE id='${spaceArchivedId}';
  `);

  const serverEnvPairs = Object.entries(sharedEnv);
  if (hostRuntime) {
    command("pnpm", ["console:embed", "--skip-go"], { cwd: root });
    const coreBin = path.join(temp, "docfabric-server");
    command(goBin, ["build", "-o", coreBin, "./cmd/server"], {
      cwd: path.join(root, "backend"),
    });
    const env = { ...process.env, PATH: basePathEnv, GOTOOLCHAIN: "local" };
    for (const [k, v] of serverEnvPairs) env[k] = v;
    env.DOCFABRIC_SERVER_ADDR = `127.0.0.1:${new URL(coreOrigin).port}`;
    startProcess("core", coreBin, [], { cwd: path.join(root, "backend"), env });
  } else {
    docker([
      "run",
      "-d",
      "--name",
      serverContainer,
      "--network",
      "host",
      ...serverEnvPairs.flatMap(([k, v]) => ["--env", `${k}=${v}`]),
      "--env",
      `DOCFABRIC_SERVER_ADDR=127.0.0.1:${new URL(coreOrigin).port}`,
      serverImage,
    ]);
  }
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

  const workerEnv = serverEnvPairs
    .filter(([k]) => !k.startsWith("DOCFABRIC_SERVER"))
    .flatMap(([k, v]) => ["--env", `${k}=${v}`])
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

  if (hostRuntime) {
    command("pnpm", ["--filter", "@docfabric/kdoc-renderer", "build"], { cwd: root });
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
    `隔离全栈就绪（Core ${coreOrigin} + Worker ${workerImage} + Renderer ${rendererBase} + RustFS + Meilisearch）`,
  );

  // 登录所有角色会话
  const login = async (email) => {
    const response = await fetch(`${coreBase}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(response.status, 200, `${email} login`);
    return response.headers.get("set-cookie")?.split(";")[0] ?? "";
  };
  adminCookie = await login(adminEmail);
  editorCookie = await login(editorEmail);
  reviewerCookie = await login(reviewerEmail);
  viewerCookie = await login(viewerEmail);
  outsiderCookie = await login(outsiderEmail);

  // 上传真实 PNG 素材 & 创建真实画板供嵌套文档使用
  const samplePngBytes = makeSolidPng(280, 140, [37, 99, 235]);
  const samplePngFile = path.join(temp, "nested-sample.png");
  fs.writeFileSync(samplePngFile, samplePngBytes);

  const assetCreated = await ok(
    adminCookie,
    "POST",
    `/projects/${projectId}/assets`,
    {
      name: "嵌套单元格示意图",
      defaultAltText: "嵌套单元格默认图片说明",
      mediaType: "image/png",
      content: samplePngBytes.toString("base64"),
    },
  );
  const sharedAssetId = assetCreated.body.assetId;
  assert.ok(sharedAssetId, "assetId created");

  const drawingCreated = await ok(
    adminCookie,
    "POST",
    `/projects/${projectId}/drawings`,
    {
      title: "嵌套画板示例",
      schemaJson: JSON.stringify(drawingViewSchema()),
      svgContent: drawingSvg(),
      pngBase64: makeSolidPng(160, 52, [232, 240, 254]).toString("base64"),
      widthPx: 480,
      heightPx: 152,
    },
  );
  const sharedDrawingId = drawingCreated.body.drawingId;
  assert.ok(sharedDrawingId, "drawingId created");

  const fullMatrixBody = buildFullNestedMatrixKDoc({
    assetId: sharedAssetId,
    drawingId: sharedDrawingId,
    longRows: 32,
  });

  // 初始化主空间/站点空间核心嵌套文档
  const nestedDoc = await seedDocument({
    title: "嵌套容器全矩阵文档",
    spaceId: spaceMainId,
    audience: "Internal",
    body: fullMatrixBody,
    approve: true,
  });
  const siteNestedDoc = await seedDocument({
    title: "读者端嵌套容器全矩阵",
    spaceId: spaceSiteId,
    audience: "Public",
    body: fullMatrixBody,
    approve: true,
  });

  /* ------------------------------------------------------------- Playwright */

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

  const adminHash = (hashPath) => `${coreOrigin}/admin/#${hashPath}`;
  const editorUrl = (documentId, spaceId = spaceMainId, extra = "") =>
    adminHash(`/projects/${projectId}/spaces/${spaceId}/docs/${documentId}?locale=zh-CN${extra}`);

  async function waitEditor(page, label = "文档正文") {
    await page.locator(`[aria-label="${label}"]`).first().waitFor({ timeout: 60000 });
    await page.waitForTimeout(500);
  }

  async function saveDraftThroughUi(page) {
    const button = page
      .getByRole("button", { name: "保存草稿", exact: true })
      .first();
    await button.waitFor({ timeout: 30000 });
    await button.click();
    await page.waitForTimeout(400);
  }

  /* ======================================== S1: 写时校验与存量兼容 */

  await scene(
    {
      id: 1,
      title: "写时校验（非法 422 / 合法 200 提审批准）与历史快照读取/Publication 回滚兼容",
    },
    async (entry) => {
      const invalid = buildInvalidFixtures();
      const scratchDoc = await seedDocument({
        title: "写时校验测试文档",
        spaceId: spaceMainId,
        body: kdoc(paragraph("sc-p1", "初始内容")),
        approve: false,
      });

      const rejected = {};
      for (const [caseName, body] of [
        ["nested_table_direct", invalid.nestedTableDirect],
        ["nested_table_indirect", invalid.nestedTableIndirect],
        ["nested_tabs_direct", invalid.nestedTabsDirect],
        ["max_nesting_depth_4", invalid.depthFour],
      ]) {
        const res = await api(
          adminCookie,
          "PUT",
          `/documents/${scratchDoc.documentId}/draft?locale=zh-CN`,
          {
            expectedApprovedRevision: null,
            title: "写时校验测试文档",
            audience: "Internal",
            body,
          },
          { "If-Match": scratchDoc.draft.etag },
        );
        assert.equal(
          res.status,
          422,
          `${caseName} must return 422, got ${res.status}: ${res.raw.slice(0, 400)}`,
        );
        rejected[caseName] = res.status;
      }
      // 验证 Snippet 与 FAQ 写时校验同样拒绝嵌套表格
      const badSnippet = await api(
        adminCookie,
        "POST",
        `/projects/${projectId}/snippets`,
        {
          name: "非法嵌套片段",
          locale: "zh-CN",
          body: invalid.nestedTableDirect,
        },
      );
      assert.equal(badSnippet.status, 422, `Snippet invalid nesting must return 422, got ${badSnippet.status}`);
      const faqDepthFour = kdoc({
        type: "tabs",
        id: "faq-d4-tabs",
        content: [
          {
            type: "tab",
            id: "faq-d4-tab",
            attrs: { label: "L1" },
            content: [
              {
                type: "callout",
                id: "faq-d4-callout",
                attrs: { kind: "info" },
                content: [
                  {
                    type: "blockquote",
                    id: "faq-d4-bq",
                    content: [
                      {
                        type: "table",
                        id: "faq-d4-tbl",
                        content: [
                          row("faq-d4-r1", cell("faq-d4-c1", paragraph("faq-d4-p", "L4"))),
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      });
      const badFaq = await api(
        adminCookie,
        "POST",
        `/projects/${projectId}/faqs`,
        {
          locale: "zh-CN",
          question: "非法嵌套 FAQ",
          audience: "Internal",
          answer: faqDepthFour,
        },
      );
      assert.equal(badFaq.status, 422, `FAQ invalid depth 4 must return 422, got ${badFaq.status}`);

      // 保存合法全矩阵文档并提审批准（200）
      const validSave = await saveDocumentDraft(
        scratchDoc.documentId,
        fullMatrixBody,
        "写时校验测试文档（合法全矩阵）",
      );
      assert.equal(validSave.status, 200);
      const rev = await freezeRevision(scratchDoc.documentId);
      await editorialAction(scratchDoc.documentId, "submit", rev);
      await editorialAction(scratchDoc.documentId, "approve", rev);

      // 存量历史快照兼容（ValidateIntegrity 不阻断历史已冻结核准 Revision 读取与 Publication 回滚）
      const legacyDoc = await seedDocument({
        title: "历史存量嵌套兼容文档",
        spaceId: spaceLegacyId,
        audience: "Public",
        body: kdoc(paragraph("leg-init", "占位文本")),
        approve: false,
      });
      const legacyNestedTableBody = invalid.nestedTableDirect;
      query(`
        INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
          VALUES ('${legacyDoc.documentId}','zh-CN',1,'w0','历史存量嵌套兼容文档','Public',${jsonb(legacyNestedTableBody)});
        UPDATE document_variants SET editorial_state='approved', approved_revision=1
          WHERE document_id='${legacyDoc.documentId}' AND locale='zh-CN';
      `);
      const legacyRead = await ok(
        adminCookie,
        "GET",
        `/documents/${legacyDoc.documentId}/revisions?locale=zh-CN&revision=1`,
      );
      assert.equal(legacyRead.body.items?.[0]?.body?.content?.[0]?.type, "table");
      // 对同文档尝试把历史嵌套表格当草稿新保存 -> 必须被写时校验 422 拦截
      const legacyResave = await api(
        adminCookie,
        "PUT",
        `/documents/${legacyDoc.documentId}/draft?locale=zh-CN`,
        {
          expectedApprovedRevision: 1,
          title: "历史存量嵌套兼容文档",
          audience: "Public",
          body: legacyNestedTableBody,
        },
        { "If-Match": (await documentDraft(legacyDoc.documentId)).etag },
      );
      assert.equal(legacyResave.status, 422, "re-saving legacy nested_table as draft must be 422");

      // 用历史 Revision 1 构建激活 Publication Build 1 → 升级合法 Rev 2 Build 2 → 回滚回 Build 1
      const legacySite = await ok(
        adminCookie,
        "POST",
        `/projects/${projectId}/sites`,
        { name: "历史兼容回滚站", template: "help-center", ownerUserId: adminUserId },
      );
      const legacySiteId = legacySite.body.siteId;
      {
        const sr = await ok(adminCookie, "GET", `/sites/${legacySiteId}`);
        const d = sr.body.draft;
        d.enabledLocales = ["zh-CN"];
        d.missingLocalePolicy = "hide";
        d.accessMode = "public";
        await ok(adminCookie, "PUT", `/sites/${legacySiteId}/draft`, d, { "If-Match": sr.etag });
        const srcs = await ok(adminCookie, "GET", `/sites/${legacySiteId}/sources`);
        await ok(
          adminCookie,
          "PUT",
          `/sites/${legacySiteId}/sources`,
          { sources: [{ kind: "space", label: "历史空间", spaceId: spaceLegacyId, rootNodeId: null }] },
          { "If-Match": srcs.etag },
        );
      }
      const buildAndActivate = async () => {
        const snap = await ok(adminCookie, "POST", `/sites/${legacySiteId}/publications`, {});
        const b = await ok(adminCookie, "POST", `/sites/${legacySiteId}/publications/${snap.body.publicationId}/builds`, { retryOf: null });
        await waitFor(
          `legacy site build ${b.body.buildId}`,
          async () => {
            const det = await ok(adminCookie, "GET", `/sites/${legacySiteId}/builds/${b.body.buildId}`);
            if (det.body.state === "failed") throw new Error(JSON.stringify(det.body));
            return det.body.state === "succeeded" ? det.body : null;
          },
          300000,
          400,
        );
        const cmp = await ok(adminCookie, "GET", `/sites/${legacySiteId}/builds/${b.body.buildId}/activation`);
        await ok(adminCookie, "POST", `/sites/${legacySiteId}/builds/${b.body.buildId}/activation`, {
          confirmed: true,
          comparisonToken: cmp.body.comparisonToken,
        });
        return b.body.buildId;
      };
      const legacyBuild1 = await buildAndActivate();

      await saveDocumentDraft(
        legacyDoc.documentId,
        kdoc(paragraph("leg-v2", "LEG_V2_COMPLIANT")),
        "历史存量嵌套兼容文档 v2",
      );
      const legacyRev2 = await freezeRevision(legacyDoc.documentId);
      await editorialAction(legacyDoc.documentId, "submit", legacyRev2);
      await editorialAction(legacyDoc.documentId, "approve", legacyRev2);
      const legacyBuild2 = await buildAndActivate();

      const rbCmp = await ok(adminCookie, "GET", `/sites/${legacySiteId}/builds/${legacyBuild1}/rollback`);
      const rbRes = await ok(adminCookie, "POST", `/sites/${legacySiteId}/builds/${legacyBuild1}/rollback`, {
        comparisonToken: rbCmp.body.comparisonToken,
        confirmed: true,
        policyConfirmed: rbCmp.body.policyChanged,
        reason: "P2-T131 历史快照兼容回滚验收",
      });
      assert.ok([200, 201].includes(rbRes.status), `rollback status ${rbRes.status}`);

      // 真实浏览器查看历史 Revision 1 详情（确认 UI 无崩溃）
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await loginThroughUi(ctx, adminEmail);
      await navigate(page, editorUrl(legacyDoc.documentId, spaceLegacyId));
      await waitEditor(page);
      const histBtn = page.getByRole("button", { name: /历史|修订记录/ }).first();
      if (await histBtn.isVisible().catch(() => false)) {
        await histBtn.click();
        await page.waitForTimeout(300);
      }
      await ctx.close();

      entry.rejected = rejected;
      entry.legacy = {
        legacyRevisionRead: legacyRead.status,
        legacyDraftResaveStatus: legacyResave.status,
        build1: legacyBuild1,
        build2: legacyBuild2,
        rollbackStatus: rbRes.status,
      };
      run.validation = entry;
    },
  );

  /* ======================================== S2: 编辑器容器内可视化新增与安全删改 */

  await scene(
    {
      id: 2,
      title: "Document / Snippet / FAQ 容器内局部 + 插块、白名单过滤、删 sole table 保底 + Cmd+Z 一步还原、粘贴展平保存 200",
    },
    async (entry) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const { page, errors } = await newPage(context, "S2");
      await loginThroughUi(context, adminEmail);

      // 2a. Document 编辑器交互闭环
      const s2Doc = await seedDocument({
        title: "S2 容器内交互编辑文档",
        spaceId: spaceMainId,
        approve: false,
        body: kdoc(
          {
            type: "details",
            id: "s2-det-main",
            attrs: { summary: "主折叠容器" },
            content: [paragraph("s2-det-empty", "")],
          },
          {
            type: "tabs",
            id: "s2-tabs-main",
            content: [
              {
                type: "tab",
                id: "s2-tab-0",
                attrs: { label: "页签 0" },
                content: [paragraph("s2-tab0-empty", "")],
              },
              {
                type: "tab",
                id: "s2-tab-1",
                attrs: { label: "页签 1" },
                content: [paragraph("s2-tab1-p", "页签一文本")],
              },
            ],
          },
          {
            type: "details",
            id: "s2-det-sole",
            attrs: { summary: "唯一表格删除与撤销测试容器" },
            content: [
              {
                type: "table",
                id: "s2-sole-table",
                content: [
                  row(
                    "s2-st-r1",
                    cell("s2-st-c1", paragraph("s2-st-p1", "S2_SOLE_CELL_1")),
                    cell("s2-st-c2", paragraph("s2-st-p2", "S2_SOLE_CELL_2")),
                  ),
                ],
              },
            ],
          },
        ),
      });

      await navigate(page, editorUrl(s2Doc.documentId));
      await waitEditor(page, "文档正文");

      // 展开主 details
      const mainDet = page.locator('details.kdoc-details[data-block-id="s2-det-main"]');
      await mainDet.locator(":scope > summary").click();
      await page.waitForTimeout(150);
      assert.equal(await mainDet.evaluate((el) => el.hasAttribute("open")), true);

      // 点击内层空段落 → 弹出内层 + 手柄 → 验证 .kdoc-insert-anchor-active → 插入 列表 / 代码块 / 图片 / 表格
      const clickInnerPlusOn = async (paraLocator) => {
        await paraLocator.click();
        await page.waitForTimeout(150);
        const plusBtn = page.locator(
          '[data-testid="nested-block-handle"] .block-handle-btn[data-handle-mode="empty"]',
        );
        await plusBtn.waitFor({ timeout: 10000 });
        await plusBtn.click();
        await page.locator(".editor-block-menu").waitFor({ timeout: 10000 });
        assert.ok(
          (await page.locator(".kdoc-insert-anchor-active").count()) >= 1,
          "insert anchor highlight active while menu open",
        );
      };

      // 插无序列表
      await clickInnerPlusOn(mainDet.locator('p[data-block-id="s2-det-empty"]'));
      await page.locator('.editor-block-menu button[aria-label="无序列表"]').click();
      await page.waitForTimeout(150);
      await page.keyboard.type("列表项一");
      assert.ok((await mainDet.locator("ul li").count()) >= 1, "bulletList inserted inside details");

      // 按两次 Enter 跳出列表至 details 内新空段落 → 用内层 + 插代码块
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(150);
      await clickInnerPlusOn(mainDet.locator(".kdoc-details-body > p").last());
      await page.locator('.editor-block-menu button[aria-label="代码块"]').click();
      await page.waitForTimeout(150);
      await page.keyboard.type("const insideDetails = true;");
      assert.ok((await mainDet.locator("pre code").count()) >= 1, "codeBlock inserted inside details");

      // 在代码块下通过编辑器末空段或后接空段插图片（真实上传）
      await mainDet.evaluate((det) => {
        const editor = document.querySelector('[aria-label="文档正文"]')?.editor;
        const detNode = det;
        // 找到 details 末尾位置插入一个空段落以模拟按 Shift+Enter / 点击下方添加
        const body = detNode.querySelector(".kdoc-details-body");
        void body;
        void editor;
      });
      // 用代码块内层手柄「在下方添加」插上传图片
      const codeEl = mainDet.locator("pre").first();
      await codeEl.click();
      await page.waitForTimeout(150);
      const codeInnerBlockHandle = page.locator(
        '[data-testid="nested-block-handle"] .block-handle-btn[data-handle-mode="block"]',
      );
      await codeInnerBlockHandle.waitFor({ timeout: 10000 });
      await codeInnerBlockHandle.click();
      await page.locator(".editor-block-menu").waitFor({ timeout: 10000 });
      const insertBelowBtn = page
        .locator(".editor-block-menu button")
        .filter({ hasText: "在下方添加" })
        .first();
      await insertBelowBtn.hover();
      await page.locator('[data-submenu="insert-below"]').waitFor({ timeout: 10000 });
      const uploadImgBtn = page
        .locator('[data-submenu="insert-below"] button')
        .filter({ hasText: "上传图片" })
        .first();
      await uploadImgBtn.waitFor({ timeout: 10000 });
      const [fileChooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        uploadImgBtn.click(),
      ]);
      await fileChooser.setFiles(samplePngFile);
      await mainDet.locator(".kdoc-image img.kdoc-image-img").waitFor({ timeout: 25000 });

      // 原子块（图片）末尾自动补齐同级空段落：用它的内层 + 插入表格
      await clickInnerPlusOn(mainDet.locator(".kdoc-details-body > p").last());
      const tableMenuBtn = page
        .locator(".editor-block-menu .editor-menu-list-btn")
        .filter({ hasText: "表格" })
        .first();
      await tableMenuBtn.scrollIntoViewIfNeeded();
      await tableMenuBtn.hover();
      await tableMenuBtn.click();
      await page.locator('.editor-submenu-table button[data-table-grid-cell="2x3"]').waitFor({ timeout: 10000 });
      await page.locator('.editor-submenu-table button[data-table-grid-cell="2x3"]').click();
      await mainDet.locator("table").first().waitFor({ timeout: 10000 });

      // 在 tableCell 内打开内层 +：验证「表格」项不可见，插入「无序列表」「代码块」「提示 Callout」
      const tableRow1 = mainDet.locator("table tr").nth(1);
      await clickInnerPlusOn(tableRow1.locator(":scope > td").nth(0).locator(":scope > p"));
      assert.equal(
        await page
          .locator(".editor-block-menu .editor-menu-list-btn")
          .filter({ hasText: "表格" })
          .count(),
        0,
        "tableCell inner + menu must hide 表格",
      );
      await page.locator('.editor-block-menu button[aria-label="无序列表"]').click();
      await page.waitForTimeout(150);
      await page.keyboard.type("CELL_LIST_ITEM");

      await clickInnerPlusOn(tableRow1.locator(":scope > td").nth(1).locator(":scope > p"));
      await page.locator('.editor-block-menu button[aria-label="代码块"]').click();
      await page.waitForTimeout(150);
      await page.keyboard.type("CELL_CODE_SNIPPET");

      await clickInnerPlusOn(tableRow1.locator(":scope > td").nth(2).locator(":scope > p"));
      await page.locator('.editor-block-menu button[aria-label="提示 Callout"]').click();
      await page.waitForTimeout(150);
      await page.keyboard.type("CELL_CALLOUT_TEXT");

      // 2b. tabs 内打开内层 +：验证「标签页 Tabs」不可见，插入表格
      const tabsMain = page.locator('[data-block-id="s2-tabs-main"]');
      await clickInnerPlusOn(tabsMain.locator('p[data-block-id="s2-tab0-empty"]'));
      assert.equal(
        await page
          .locator(".editor-block-menu .editor-menu-list-btn")
          .filter({ hasText: /标签页/ })
          .count(),
        0,
        "tabs inner + menu must hide 标签页",
      );
      const tabsTblBtn = page
        .locator(".editor-block-menu .editor-menu-list-btn")
        .filter({ hasText: "表格" })
        .first();
      await tabsTblBtn.scrollIntoViewIfNeeded();
      await tabsTblBtn.hover();
      await tabsTblBtn.click();
      await page.locator(".editor-submenu-table button").nth(5).waitFor({ timeout: 10000 });
      await page.locator(".editor-submenu-table button").nth(5).click();
      await tabsMain.locator("table").first().waitFor({ timeout: 10000 });

      // 2c. 删掉 soleDet 内唯一表格 → details 完好且落焦空段落 → Cmd+Z 一步还原整张表格
      const soleDet = page.locator('details.kdoc-details[data-block-id="s2-det-sole"]');
      await soleDet.locator(":scope > summary").click();
      await page.waitForTimeout(150);
      const soleCell = soleDet.locator("table td").first();
      await soleCell.scrollIntoViewIfNeeded();
      await soleCell.click();
      await page.waitForTimeout(150);
      // 选中整张表（选中第 1 行 → 删除整个表格，或通过表内块菜单删除）
      await page.locator('.table-insert-guide-container [title*="选中第 1 行"]').first().click();
      await page.locator(".table-pop-toolbar").waitFor({ timeout: 10000 });
      await page.locator('button[aria-label="表格更多设置"]').click();
      await page.locator('[role="menuitem"]').filter({ hasText: "删除整个表格" }).first().click();
      await page.waitForTimeout(200);
      assert.equal(await soleDet.count(), 1, "sole details wrapper stays intact");
      assert.equal(await soleDet.locator("table").count(), 0, "sole table deleted");
      assert.equal(await soleDet.locator(".kdoc-details-body > p").count(), 1, "fallback empty paragraph created");

      // Cmd+Z 一步还原整张表格
      await page.keyboard.press("Meta+z");
      await page.waitForTimeout(300);
      assert.equal(await soleDet.locator("table").count(), 1, "Meta+z restores entire table in 1 step");
      assert.ok(
        (await soleDet.innerText()).includes("S2_SOLE_CELL_1"),
        "restored table keeps original cell text",
      );

      // 2d. 粘贴非法嵌套表格 HTML 到单元格 → 自动展平、保留内容且保存 200
      const pasteTargetCell = soleDet.locator("table td p").last();
      await pasteTargetCell.click();
      await page.evaluate(() => {
        const el = document.querySelector(".ProseMirror");
        const dt = new DataTransfer();
        dt.setData(
          "text/html",
          "<table><tbody><tr><td>PASTED_OUTER<table><tbody><tr><td>PASTED_INNER_FLATTENED</td></tr></tbody></table></td></tr></tbody></table>",
        );
        dt.setData("text/plain", "PASTED_OUTER PASTED_INNER_FLATTENED");
        const ev = new ClipboardEvent("paste", {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        });
        el.dispatchEvent(ev);
      });
      await page.waitForTimeout(300);
      assert.equal(
        await soleDet.locator("table table").count(),
        0,
        "pasted nested table must be flattened (0 table inside table)",
      );
      assert.ok(
        (await soleDet.innerText()).includes("PASTED_INNER_FLATTENED"),
        "flattened paste preserves inner cell text",
      );

      await saveDraftThroughUi(page);
      const savedS2 = await documentDraft(s2Doc.documentId);
      assert.ok(
        JSON.stringify(savedS2.body).includes("PASTED_INNER_FLATTENED"),
        "Document saved 200 with flattened nested paste",
      );

      // 2e. Snippet 编辑器内容器局部 + 插表格并保存 200
      const snipCreated = await ok(adminCookie, "POST", `/projects/${projectId}/snippets`, {
        name: "S2 嵌套容器片段",
        locale: "zh-CN",
        body: kdoc({
          type: "details",
          id: "snip-det",
          attrs: { summary: "片段折叠容器" },
          content: [paragraph("snip-det-empty", "")],
        }),
      });
      const snippetId = snipCreated.body.snippetId;
      await navigate(page, adminHash(`/project/${projectId}/snippets?snippetId=${snippetId}&locale=zh-CN`));
      await waitEditor(page, "片段正文");
      const snipDet = page.locator('details.kdoc-details[data-block-id="snip-det"]');
      await snipDet.locator(":scope > summary").click();
      await page.waitForTimeout(150);
      await clickInnerPlusOn(snipDet.locator('p[data-block-id="snip-det-empty"]'));
      const snipTblBtn = page
        .locator(".editor-block-menu .editor-menu-list-btn")
        .filter({ hasText: "表格" })
        .first();
      await snipTblBtn.scrollIntoViewIfNeeded();
      await snipTblBtn.hover();
      await snipTblBtn.click();
      await page.locator(".editor-submenu-table button").nth(5).waitFor({ timeout: 10000 });
      await page.locator(".editor-submenu-table button").nth(5).click();
      await snipDet.locator("table").first().waitFor({ timeout: 10000 });
      await saveDraftThroughUi(page);
      const snipDraft = (await ok(adminCookie, "GET", `/snippets/${snippetId}/draft?locale=zh-CN`)).body;
      assert.equal(snipDraft.body.content[0].content[0].type, "table");

      // 2f. FAQ 编辑器（tabs 容器内局部 + 过滤标签页与 Snippet、插入表格并保存 200）
      const faqCreated = await ok(adminCookie, "POST", `/projects/${projectId}/faqs`, {
        locale: "zh-CN",
        question: "S2 嵌套容器 FAQ",
        audience: "Internal",
        answer: kdoc({
          type: "tabs",
          id: "faq-tabs",
          content: [
            {
              type: "tab",
              id: "faq-tab-0",
              attrs: { label: "方案 A" },
              content: [paragraph("faq-tab0-empty", "")],
            },
          ],
        }),
      });
      const faqId = faqCreated.body.faqId;
      await navigate(page, adminHash(`/project/${projectId}/faq?faqId=${faqId}&locale=zh-CN`));
      await waitEditor(page, "FAQ 答案");
      await clickInnerPlusOn(page.locator('p[data-block-id="faq-tab0-empty"]'));
      assert.equal(
        await page.locator(".editor-block-menu .editor-menu-list-btn").filter({ hasText: /标签页/ }).count(),
        0,
        "FAQ tabs inner + hides 标签页",
      );
      assert.equal(
        await page.locator(".editor-block-menu .editor-menu-list-btn").filter({ hasText: /复用内容/ }).count(),
        0,
        "FAQ inner + keeps FAQ restriction (hides snippetRef)",
      );
      const faqTblBtn = page
        .locator(".editor-block-menu .editor-menu-list-btn")
        .filter({ hasText: "表格" })
        .first();
      await faqTblBtn.scrollIntoViewIfNeeded();
      await faqTblBtn.hover();
      await faqTblBtn.click();
      await page.locator(".editor-submenu-table button").nth(5).waitFor({ timeout: 10000 });
      await page.locator(".editor-submenu-table button").nth(5).click();
      await page.locator('.kdoc-tabs table').first().waitFor({ timeout: 10000 });
      await saveDraftThroughUi(page);
      const faqDraft = (await ok(adminCookie, "GET", `/faqs/${faqId}/draft?locale=zh-CN`)).body;
      assert.equal(faqDraft.answer.content[0].content[0].content[0].type, "table");

      assert.deepEqual(errors, [], `S2 pageerror/console: ${errors.join(" | ")}`);
      await shot(page, "s2-nested-editors");
      await context.close();

      entry.documentId = s2Doc.documentId;
      entry.snippetId = snippetId;
      entry.faqId = faqId;
      run.editorMatrix.s2 = entry;
    },
  );

  /* ======================================== S3: 折叠与切页零浮层泄露回归 */

  await scene(
    {
      id: 3,
      title: "折叠 details 与切换 tabs 零浮层泄露、重展开加行/加列/合并单元格",
    },
    async (entry) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const { page, errors } = await newPage(context, "S3");
      await loginThroughUi(context, adminEmail);

      const s3Doc = await seedDocument({
        title: "S3 浮层可见性隔离文档",
        spaceId: spaceMainId,
        approve: false,
        body: kdoc(
          {
            type: "details",
            id: "s3-det",
            attrs: { summary: "折叠导轨隔离测试" },
            content: [
              {
                type: "table",
                id: "s3-det-table",
                content: [
                  row(
                    "s3-r1",
                    th("s3-h1", paragraph("s3-h1p", "H1")),
                    th("s3-h2", paragraph("s3-h2p", "H2")),
                  ),
                  row(
                    "s3-r2",
                    cell("s3-c1", paragraph("s3-c1p", "R2C1")),
                    cell("s3-c2", paragraph("s3-c2p", "R2C2")),
                  ),
                ],
              },
            ],
          },
          paragraph("s3-mid-p", "折叠块与页签之间的正文段落。"),
          {
            type: "tabs",
            id: "s3-tabs",
            content: [
              {
                type: "tab",
                id: "s3-tab0",
                attrs: { label: "含表页签" },
                content: [
                  {
                    type: "table",
                    id: "s3-tab-table",
                    content: [
                      row(
                        "s3-tr1",
                        cell("s3-tc1", paragraph("s3-tp1", "T0C1")),
                        cell("s3-tc2", paragraph("s3-tp2", "T0C2")),
                      ),
                    ],
                  },
                ],
              },
              {
                type: "tab",
                id: "s3-tab1",
                attrs: { label: "空白页签" },
                content: [paragraph("s3-t1-p", "切换后的页签内容")],
              },
            ],
          },
        ),
      });

      await navigate(page, editorUrl(s3Doc.documentId));
      await waitEditor(page, "文档正文");

      const det = page.locator('details.kdoc-details[data-block-id="s3-det"]');
      const summary = det.locator(":scope > summary");
      await summary.click();
      await page.waitForTimeout(150);

      const nestedTable = det.locator("table").first();
      const firstCell = nestedTable.locator("th, td").first();
      const tableBox = await nestedTable.boundingBox();
      const cellBox = await firstCell.boundingBox();
      assert.ok(tableBox && cellBox, "nested table boundingBox required");

      await firstCell.click();
      await page.mouse.move(cellBox.x + 12, cellBox.y + 12);
      await page.waitForTimeout(200);
      assert.ok((await page.locator(".table-insert-guide-container").count()) >= 1, "guides visible in open details");

      // 选中第 1 列激活 TablePopToolbar
      await page.locator('.table-insert-guide-container [title*="选中第 1 列"]').first().click();
      await page.waitForTimeout(150);
      assert.ok((await page.locator(".table-pop-toolbar").count()) >= 1, "TablePopToolbar visible in open details");

      // 折叠 <details>（点击左侧折叠箭头/标题区，避开居中悬浮的表格操作气泡）并把鼠标扫过折叠条与原表格坐标区域
      await summary.click({ position: { x: 24, y: 14 } });
      await page.waitForTimeout(120);
      assert.equal(await det.evaluate((el) => el.open), false, "details must be collapsed");
      const sumBox = await summary.boundingBox();
      await page.mouse.move(sumBox.x + sumBox.width / 2, sumBox.y + sumBox.height / 2);
      await page.mouse.move(tableBox.x + 24, tableBox.y + 24);
      await page.mouse.move(tableBox.x + tableBox.width / 2, tableBox.y + tableBox.height / 2);
      await page.waitForTimeout(150);
      assert.equal(await page.locator(".table-insert-guide-container").count(), 0, "0 guides after collapsing details");
      assert.equal(await page.locator(".table-pop-toolbar").count(), 0, "0 popToolbar after collapsing details");

      // 重展开 → 验证导轨恢复、+ col、+ row 与合并单元格
      await summary.click({ position: { x: 24, y: 14 } });
      await page.waitForTimeout(150);
      await firstCell.click();
      const cellBox2 = await firstCell.boundingBox();
      await page.mouse.move(cellBox2.x + 12, cellBox2.y + 12);
      await page.waitForTimeout(150);
      assert.ok((await page.locator(".table-insert-guide-container").count()) >= 1, "guides restored after re-expand");

      const colDotWrap = page.locator('.table-insert-guide-container > div[style*="top: -24px"]').last();
      await colDotWrap.hover();
      await page.locator('.table-insert-guide-container button[title="在此处插入列"]').first().click();
      await page.waitForTimeout(200);

      await page.mouse.move(cellBox2.x + 12, cellBox2.y + 12);
      await page.waitForTimeout(150);
      const rowDotWrap = page.locator('.table-insert-guide-container > div[style*="left: -24px"]').last();
      await rowDotWrap.hover();
      await page.locator('.table-insert-guide-container button[title="在此处插入行"]').first().click();
      await page.waitForTimeout(200);

      const dimsAfterAdd = await nestedTable.evaluate((t) => ({
        rows: t.querySelectorAll("tr").length,
        cols: t.querySelector("tr")?.children.length ?? 0,
      }));
      assert.equal(dimsAfterAdd.rows, 3, "row added inside re-expanded details");
      assert.equal(dimsAfterAdd.cols, 3, "col added inside re-expanded details");

      // 选中第 2 行 → 点击「合并单元格」
      await page.locator('.table-insert-guide-container [title*="选中第 2 行"]').first().click();
      await page.waitForTimeout(150);
      const mergeBtn = page.locator('.table-pop-toolbar button[title="合并单元格"]');
      await mergeBtn.waitFor({ timeout: 5000 });
      await mergeBtn.click();
      await page.waitForTimeout(200);
      const mergedColspan = await nestedTable.evaluate((t) =>
        Number(t.querySelectorAll("tr")[1]?.querySelector("td, th")?.getAttribute("colspan") ?? 1),
      );
      assert.equal(mergedColspan, 3, "merged row 2 cells into colspan=3 inside details");

      // Tabs 切页：先激活页签 0 表格导轨与气泡，切到页签 1 后同步清零
      const s3Tabs = page.locator('[data-block-id="s3-tabs"]');
      await s3Tabs.scrollIntoViewIfNeeded();
      const tabCell = s3Tabs.locator("table td").first();
      const tabCellBox = await tabCell.boundingBox();
      await tabCell.click();
      await page.mouse.move(tabCellBox.x + 12, tabCellBox.y + 12);
      await page.waitForTimeout(150);
      assert.ok((await page.locator(".table-insert-guide-container").count()) >= 1);
      await page.locator('.table-insert-guide-container [title*="选中第 1 列"]').first().click();
      await page.waitForTimeout(150);
      assert.ok((await page.locator(".table-pop-toolbar").count()) >= 1);

      await s3Tabs.locator(":scope > .kdoc-tabs-bar > .kdoc-tab-btn").nth(1).click();
      await page.waitForTimeout(100);
      assert.equal(await page.locator(".table-insert-guide-container").count(), 0, "0 guides after switching tab");
      assert.equal(await page.locator(".table-pop-toolbar").count(), 0, "0 popToolbar after switching tab");

      assert.deepEqual(errors, [], `S3 pageerror/console: ${errors.join(" | ")}`);
      await shot(page, "s3-visibility-isolation");
      await context.close();

      entry.dimsAfterAdd = dimsAfterAdd;
      entry.mergedColspan = mergedColspan;
      run.editorMatrix.s3 = entry;
    },
  );

  /* ======================================== S4: 四格式导出与往返导入验真 */

  await scene(
    {
      id: 4,
      title: "单篇 MD ZIP / OOXML .docx / 离线 Typst PDF / EPUB 四格式导出与整 Space MD ZIP 往返导入零 422",
    },
    async (entry) => {
      // 4a. 单篇 Markdown ZIP
      const mdRes = await ok(adminCookie, "POST", `/documents/${nestedDoc.documentId}/export`, {
        format: "markdown",
        locale: "zh-CN",
        source: "approved",
        revision: null,
      });
      assert.match(mdRes.headers.get("content-type") ?? "", /application\/zip/);
      const mdEntries = readZipEntries(mdRes.buffer);
      const mdFileEntry = [...mdEntries.entries()].find(([name]) => name.endsWith(".md"));
      assert.ok(mdFileEntry, "single-doc markdown ZIP contains .md");
      const mdText = mdFileEntry[1].bytes.toString("utf8");
      assert.ok(mdText.includes(BODY_MARKER), "markdown retains body marker");
      assert.ok(
        mdText.includes("**摘要**") && mdText.includes("展开查看嵌套表格与多块单元格"),
        "markdown exports details block with summary",
      );

      // 4b. 单篇 DOCX（逐 <w:tc> 尾 <w:p> + 宽度边界 + 全部 XML 合法性）
      const docxRes = await ok(adminCookie, "POST", `/documents/${nestedDoc.documentId}/export`, {
        format: "docx",
        locale: "zh-CN",
        source: "approved",
        revision: null,
      });
      const ooxmlAudit = inspectDocxOoxmlInvariants(docxRes.buffer);
      assert.ok(ooxmlAudit.checkedNestedTables >= 1, "DOCX checked nested callout/codeBlock widths inside <w:tc>");
      assert.ok(ooxmlAudit.checkedExtents >= 1, "DOCX checked nested image/drawing EMU widths inside <w:tc>");
      assert.ok(docxText(docxRes.buffer).includes(BODY_MARKER), "DOCX contains body marker");

      // 4c. 离线 Typst PDF（includeToc: true，验证多页有效 PDF 且单元格标题不入 outline/目录）
      const pdfJob = await ok(adminCookie, "POST", `/documents/${nestedDoc.documentId}/export-jobs`, {
        locale: "zh-CN",
        source: "approved",
        revision: null,
        pdfOptions: {
          paperSize: "A4",
          includeCover: true,
          includeToc: true,
          numberSections: true,
        },
      });
      const pdfDone = await pollJob(adminCookie, pdfJob.body.jobId, 300000);
      assert.equal(pdfDone.status, "succeeded", JSON.stringify(pdfDone));
      const pdfArt = await ok(adminCookie, "GET", `/transfer-jobs/${pdfDone.jobId}/artifact`);
      assert.equal(pdfArt.buffer.subarray(0, 5).toString("ascii"), "%PDF-");
      const pdfPath = path.join(temp, "p2t131-nested.pdf");
      fs.writeFileSync(pdfPath, pdfArt.buffer);
      const pdfInfo = command("pdfinfo", [pdfPath]);
      const pdfPages = Number(/Pages:\s+(\d+)/.exec(pdfInfo)?.[1] ?? 0);
      assert.ok(pdfPages >= 2, `expected multi-page PDF (>=2 pages), got ${pdfPages}`);
      const pdfText = command("pdftotext", ["-layout", pdfPath, "-"]);
      assert.ok(pdfText.includes(BODY_MARKER), "PDF contains body marker");
      // 顶层标题在 TOC 与正文均出现（>=2 次），单元格标题只出现在单元格正文（===1 次，不入目录）
      const cellHeadingHits = pdfText.split(CELL_HEADING_SECRET).length - 1;
      assert.equal(
        cellHeadingHits,
        1,
        `tableCell heading must appear once in table body and ZERO times in Typst TOC/outline (got ${cellHeadingHits})`,
      );

      // 4d. Space EPUB（逐 XML/XHTML 校验、嵌套 CSS 选择器、单元格标题不入 nav/toc）
      const epubJob = await ok(adminCookie, "POST", `/spaces/${spaceMainId}/export-jobs`, {
        format: "epub",
        locale: "zh-CN",
        contentMode: "approved",
        rootNodeId: null,
        pdfOptions: null,
        epubOptions: null,
      });
      const epubDone = await pollJob(adminCookie, epubJob.body.jobId, 300000);
      assert.equal(epubDone.status, "succeeded", JSON.stringify(epubDone));
      const epubArt = await ok(adminCookie, "GET", `/transfer-jobs/${epubDone.jobId}/artifact`);
      const epubEntries = readZipEntries(epubArt.buffer);
      let epubXmlChecked = 0;
      let chaptersXhtml = "";
      for (const [name, item] of epubEntries) {
        if (/\.(xhtml|opf|ncx|xml)$/.test(name)) {
          parseXmlTree(item.bytes.toString("utf8"), `epub:${name}`);
          epubXmlChecked += 1;
        }
        if (name.startsWith("OEBPS/chapters/") && name.endsWith(".xhtml")) {
          chaptersXhtml += item.bytes.toString("utf8");
        }
      }
      const epubCss = epubEntries.get("OEBPS/styles/book.css")?.bytes.toString("utf8") ?? "";
      for (const sel of [".df-details table", ".df-tabs table", "td .df-callout", "td pre", "td img", "p.df-cell-heading"]) {
        assert.ok(epubCss.includes(sel), `EPUB CSS missing ${sel}`);
      }
      assert.ok(chaptersXhtml.includes("df-cell-heading") && chaptersXhtml.includes(CELL_HEADING_SECRET));
      const navXhtml = epubEntries.get("OEBPS/nav.xhtml")?.bytes.toString("utf8") ?? "";
      const tocNcx = epubEntries.get("OEBPS/toc.ncx")?.bytes.toString("utf8") ?? "";
      assert.ok(!navXhtml.includes(CELL_HEADING_SECRET), "nav.xhtml excludes cell heading");
      assert.ok(!tocNcx.includes(CELL_HEADING_SECRET), "toc.ncx excludes cell heading");

      // 4e. 整 Space MD ZIP 导出 → 导入新 Space 往返（零 422）
      const mdZipJob = await ok(adminCookie, "POST", `/spaces/${spaceMainId}/export-jobs`, {
        format: "markdown_zip",
        locale: "zh-CN",
        contentMode: "approved",
        rootNodeId: null,
        pdfOptions: null,
      });
      const mdZipDone = await pollJob(adminCookie, mdZipJob.body.jobId, 300000);
      assert.equal(mdZipDone.status, "succeeded", JSON.stringify(mdZipDone));
      const mdZipArt = await ok(adminCookie, "GET", `/transfer-jobs/${mdZipDone.jobId}/artifact`);
      const importSpace = await ok(adminCookie, "POST", `/projects/${projectId}/spaces`, {
        name: "S4 嵌套往返导入空间",
        defaultLocale: "zh-CN",
      });
      const importSpaceId = importSpace.body.spaceId;
      const boundary = `----p2t131${crypto.randomBytes(8).toString("hex")}`;
      const multipart = (fields, fileField) => {
        const chunks = [];
        for (const [k, v] of Object.entries(fields)) {
          chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
        }
        if (fileField) {
          chunks.push(
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileField.fileName}"\r\nContent-Type: ${fileField.contentType}\r\n\r\n`),
            fileField.bytes,
            Buffer.from("\r\n"),
          );
        }
        chunks.push(Buffer.from(`--${boundary}--\r\n`));
        return Buffer.concat(chunks);
      };
      const prevRes = await fetch(`${coreBase}/spaces/${importSpaceId}/import/preview`, {
        method: "POST",
        headers: {
          Cookie: adminCookie,
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "Idempotency-Key": `p2t131-imp-prev-${randomUUID()}`,
        },
        body: multipart({}, { fileName: "nested-space.zip", contentType: "application/zip", bytes: mdZipArt.buffer }),
      });
      const prevBody = await prevRes.json();
      assert.equal(prevRes.status, 200, JSON.stringify(prevBody));
      assert.equal(prevBody.state, "ready", JSON.stringify(prevBody.blockingErrors));
      const commitRes = await fetch(`${coreBase}/spaces/${importSpaceId}/import/commit`, {
        method: "POST",
        headers: {
          Cookie: adminCookie,
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "Idempotency-Key": `p2t131-imp-comm-${randomUUID()}`,
        },
        body: multipart({
          source: "archive_preview",
          locale: "zh-CN",
          audience: "Internal",
          previewJobId: prevBody.previewJobId,
          parentNodeId: "",
          position: "",
          importExternalImages: "true",
        }),
      });
      const commitBody = await commitRes.json();
      assert.equal(commitRes.status, 202, JSON.stringify(commitBody));
      const importDone = await pollJob(adminCookie, commitBody.jobId, 300000);
      assert.equal(importDone.status, "succeeded", JSON.stringify(importDone));
      const importedDocIds = query(
        `SELECT id FROM documents WHERE space_id='${importSpaceId}' ORDER BY id`,
      )
        .split("\n")
        .filter(Boolean);
      assert.ok(importedDocIds.length >= 1, "imported Space contains persisted documents");
      for (const id of importedDocIds) {
        const dr = await documentDraft(id);
        const reSave = await saveDocumentDraft(id, dr.body, dr.title);
        assert.equal(reSave.status, 200, `imported doc ${id} re-saves 200 (zero 422)`);
      }

      // 供 S6 复用的空间级导出制品（与批注创建后的零污染对照基线）
      entry.singleMdBytes = mdRes.buffer.length;
      entry.docxAudit = ooxmlAudit;
      entry.pdf = { bytes: pdfArt.buffer.length, pages: pdfPages, cellHeadingHits };
      entry.epub = { bytes: epubArt.buffer.length, xmlChecked: epubXmlChecked };
      entry.roundtrip = { importSpaceId, importedDocs: importedDocIds.length };
      run.exportRoundtrip = entry;
    },
  );

  /* ======================================== S5: 5 模板 × 明暗 × 1440/390 渲染与无障碍 */

  const publishedSites = [];
  await scene(
    {
      id: 5,
      title: "Publication V3 构建激活、真实 site-renderer 5 模板 × 明暗 × 1440/390（20 组合）与 admin-web 响应式/axe 0",
    },
    async (entry) => {
      // 1. 创建并构建激活 5 套模板站点
      for (const template of TEMPLATES) {
        const created = await ok(adminCookie, "POST", `/projects/${projectId}/sites`, {
          name: `嵌套站点-${template}`,
          template,
          ownerUserId: adminUserId,
        });
        const siteId = created.body.siteId;
        const read = await ok(adminCookie, "GET", `/sites/${siteId}`);
        const draft = read.body.draft;
        draft.enabledLocales = ["zh-CN"];
        draft.missingLocalePolicy = "hide";
        draft.accessMode = "public";
        await ok(adminCookie, "PUT", `/sites/${siteId}/draft`, draft, { "If-Match": read.etag });
        const sources = await ok(adminCookie, "GET", `/sites/${siteId}/sources`);
        await ok(
          adminCookie,
          "PUT",
          `/sites/${siteId}/sources`,
          { sources: [{ kind: "space", label: "嵌套站点空间", spaceId: spaceSiteId, rootNodeId: null }] },
          { "If-Match": sources.etag },
        );
        const snap = await ok(adminCookie, "POST", `/sites/${siteId}/publications`, {});
        const pubId = snap.body.publicationId;
        const bld = await ok(adminCookie, "POST", `/sites/${siteId}/publications/${pubId}/builds`, { retryOf: null });
        const buildId = bld.body.buildId;
        await waitFor(
          `site ${template} build ${buildId}`,
          async () => {
            const det = await ok(adminCookie, "GET", `/sites/${siteId}/builds/${buildId}`);
            if (det.body.state === "failed") throw new Error(JSON.stringify(det.body));
            return det.body.state === "succeeded" ? det.body : null;
          },
          300000,
          400,
        );
        const cmp = await ok(adminCookie, "GET", `/sites/${siteId}/builds/${buildId}/activation`);
        await ok(adminCookie, "POST", `/sites/${siteId}/builds/${buildId}/activation`, {
          confirmed: true,
          comparisonToken: cmp.body.comparisonToken,
        });
        const siteAfter = await ok(adminCookie, "GET", `/sites/${siteId}`);
        const pubRes = await ok(undefined, "GET", `/public/sites/${siteId}/publication`);
        assert.equal(pubRes.body.manifest.version, 3);
        const pubDoc = pubRes.body.manifest.documents.find((d) => d.documentId === siteNestedDoc.documentId);
        assert.ok(pubDoc, `${template} manifest contains siteNestedDoc`);
        publishedSites.push({
          template,
          siteId,
          publicationId: pubId,
          buildId,
          mountPrefix: `/s/${siteAfter.body.slug}`,
          route: pubDoc.route,
        });
      }

      // 2. 遍历 5 模板 × 明暗双主题 × 1440×900 / 390×844
      for (const site of publishedSites) {
        const targetUrl = `${rendererBase}${site.mountPrefix}${site.route}`;
        await waitFor(
          `site-renderer serves ${site.template}`,
          async () => (await fetch(targetUrl)).status === 200,
          90000,
          300,
        );
        for (const vp of [
          { name: "desktop-1440", width: 1440, height: 900 },
          { name: "mobile-390", width: 390, height: 844 },
        ]) {
          for (const mode of ["light", "dark"]) {
            const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
            await context.addInitScript(
              ({ prefix, colorMode }) => {
                try {
                  window.localStorage.setItem(`docfabric:reader:color-mode:${prefix}`, colorMode);
                } catch {
                  /* opaque origin such as about:blank */
                }
              },
              { prefix: site.mountPrefix, colorMode: mode },
            );
            const { page, errors } = await newPage(context, `S5-${site.template}`);
            await navigate(page, targetUrl);
            await page.locator(".kdoc-body").waitFor({ timeout: 20000 });
            await settleAnimations(page);

            const domCheck = await page.evaluate(() => {
              const modeAttr = document.documentElement.getAttribute("data-mode");
              const overflowPx = document.documentElement.scrollWidth - document.documentElement.clientWidth;
              const wideScroll = document.querySelector("#mx-callout-wide .kdoc-table-scroll, .kdoc-callout .kdoc-table-scroll");
              return {
                modeAttr,
                overflowPx,
                wideTabIndex: wideScroll?.getAttribute("tabindex") ?? null,
                wideScrollable: wideScroll ? wideScroll.scrollWidth >= wideScroll.clientWidth : false,
              };
            });
            assert.equal(domCheck.modeAttr, mode, `${site.template} ${vp.name} ${mode}: data-mode mismatch`);
            assert.equal(domCheck.overflowPx, 0, `${site.template} ${vp.name} ${mode}: horizontal overflow=${domCheck.overflowPx}`);
            assert.equal(domCheck.wideTabIndex, "0", "wide .kdoc-table-scroll must carry tabindex=0");

            const axe = await axeZero(page, `site-renderer ${site.template} ${vp.name} ${mode}`);

            // 桌面浅色：验证折叠块展开收起、Tabs 切换、图片灯箱、#deep-target-heading 锚点揭示
            let interactive = null;
            if (vp.name === "desktop-1440" && mode === "light") {
              // 折叠块展开收起
              const mainDet = page.locator('[data-block-id="mx-details-main"]');
              await mainDet.locator(":scope > summary").click();
              await page.waitForTimeout(100);
              const detOpened = await mainDet.evaluate((el) => el.hasAttribute("open"));
              assert.equal(detOpened, true, `${site.template}: details opens on click`);

              // 灯箱：点击嵌套在 tableCell 内的图片
              const nestedImg = mainDet.locator("figure.kdoc-image img.kdoc-image-img").first();
              await nestedImg.scrollIntoViewIfNeeded();
              await nestedImg.click();
              const lightbox = page.locator("#reader-lightbox[open]");
              await lightbox.waitFor({ timeout: 10000 });
              const lightboxImgOk = await lightbox.locator("img.reader-lightbox-image").evaluate((im) => im.complete && im.naturalWidth > 0);
              assert.equal(lightboxImgOk, true, `${site.template}: lightbox renders nested image`);
              await page.locator("#reader-lightbox [data-lightbox-close]").click();
              await page.waitForTimeout(100);

              // 页签切换
              const tabsEl = page.locator('[data-block-id="mx-tabs-main"]');
              await tabsEl.locator(":scope > .kdoc-tabs-bar > .kdoc-tab-btn").nth(1).click();
              await page.waitForTimeout(80);
              const tab1Visible = await tabsEl
                .locator(":scope > .kdoc-tabs-panels > .kdoc-tab")
                .nth(1)
                .evaluate((el) => !el.hasAttribute("hidden"));
              assert.equal(tab1Visible, true, `${site.template}: tab 1 active`);

              // 锚点跳转：重开带 #deep-target-heading（位于 tab 1 内折叠 details 中）
              await navigate(page, `${targetUrl}#deep-target-heading`);
              await page.locator(".kdoc-body").waitFor({ timeout: 20000 });
              await page.waitForTimeout(200);
              const revealed = await page.evaluate(() => {
                const detEl = document.querySelector('[data-block-id="mx-tab1-details"]');
                const h = document.querySelector("#deep-target-heading");
                const tabEl = h?.closest(".kdoc-tab");
                return {
                  detailsOpen: detEl?.hasAttribute("open") ?? false,
                  tabHidden: tabEl?.hasAttribute("hidden") ?? true,
                };
              });
              assert.equal(revealed.detailsOpen, true, `${site.template}: anchor reveals enclosing details`);
              assert.equal(revealed.tabHidden, false, `${site.template}: anchor activates enclosing tab`);
              interactive = { detOpened, lightboxImgOk, tab1Visible, revealed };

              if (site.template === "help-center") {
                await shot(page, "s5-reader-help-center-1440-light");
              }
            }

            // 移动端 390px：验证宽表实际可横向滚动
            if (vp.name === "mobile-390" && mode === "dark") {
              const scrolled = await page.evaluate(() => {
                const sc = document.querySelector("#mx-callout-wide .kdoc-table-scroll, .kdoc-callout .kdoc-table-scroll");
                if (!sc) return { scrollWidth: 0, clientWidth: 0, scrollLeft: 0 };
                sc.scrollLeft = 80;
                return { scrollWidth: sc.scrollWidth, clientWidth: sc.clientWidth, scrollLeft: sc.scrollLeft };
              });
              assert.ok(scrolled.scrollWidth > scrolled.clientWidth && scrolled.scrollLeft > 0, "wide table scrolls horizontally on 390px");
            }

            assert.deepEqual(errors, [], `S5 ${site.template} ${vp.name} ${mode} errors: ${errors.join(" | ")}`);
            run.siteMatrix.push({
              template: site.template,
              viewport: vp.name,
              mode,
              overflowPx: domCheck.overflowPx,
              axeCritical: axe.critical,
              axeSerious: axe.serious,
              interactive,
            });
            await context.close();
          }
        }
      }

      // 3. admin-web DocumentEditor 在 1440x900 & 390x844 x pine/midnight 零溢出与 axe 0
      for (const vp of [
        { name: "1440x900", width: 1440, height: 900 },
        { name: "390x844", width: 390, height: 844 },
      ]) {
        for (const theme of [
          { id: "pine", mode: "light" },
          { id: "midnight", mode: "dark" },
        ]) {
          const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
          await context.addInitScript((id) => {
            try {
              window.localStorage.setItem("docfabric:console-theme", id);
            } catch {
              /* opaque origin such as about:blank */
            }
          }, theme.id);
          const page = await loginThroughUi(context, adminEmail);
          const { page: edPage, errors } = await newPage(context, `S5-admin-${vp.name}`);
          void page;
          await navigate(edPage, editorUrl(nestedDoc.documentId));
          await waitEditor(edPage, "文档正文");
          await settleAnimations(edPage);
          const ov = await overflowMetrics(edPage);
          assert.equal(ov.documentOverflowPx, 0, `admin-web ${vp.name} ${theme.mode} overflow=${ov.documentOverflowPx}`);
          const axe = await axeZero(edPage, `admin-web ${vp.name} ${theme.mode}`, ".editor-page");
          assert.deepEqual(errors, [], `admin-web ${vp.name} ${theme.mode} errors: ${errors.join(" | ")}`);
          run.adminResponsiveMatrix.push({
            viewport: vp.name,
            theme: theme.id,
            overflowPx: ov.documentOverflowPx,
            axeCritical: axe.critical,
            axeSerious: axe.serious,
          });
          await context.close();
        }
      }

      entry.siteCombinations = run.siteMatrix.length;
      entry.adminCombinations = run.adminResponsiveMatrix.length;
    },
  );

  /* ======================================== S6: 批注零污染 / AI / 权限与归档 */

  const rebuildBins = {};
  for (const cmd of ["admin-search-rebuild", "reader-search-rebuild"]) {
    const bin = path.join(temp, cmd);
    command(goBin, ["build", "-o", bin, `./cmd/${cmd}`], { cwd: path.join(root, "backend") });
    rebuildBins[cmd] = bin;
  }

  const aiMock = { translateBatches: 0, prompts: [] };
  const aiServer = (auxiliaryAIServer = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      let parsed = {};
      try {
        parsed = JSON.parse(body || "{}");
      } catch {
        parsed = {};
      }
      const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
      const lastUser = String([...messages].reverse().find((m) => m?.role === "user")?.content ?? "");
      aiMock.prompts.push({ user: lastUser, stream: Boolean(parsed.stream) });
      if (!request.url.startsWith("/v1/chat/completions")) {
        response.writeHead(404).end();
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
      if (!parsed.stream) {
        if (translated) aiMock.translateBatches += 1;
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(
          JSON.stringify({
            model: "mock-chat",
            choices: [
              {
                message: {
                  content: translated ? JSON.stringify({ translations: translated }) : "ok",
                },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
          }),
        );
        return;
      }
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      if (translated) {
        aiMock.translateBatches += 1;
        const json = JSON.stringify({ translations: translated });
        for (let i = 0; i < json.length; i += 64) {
          response.write(`data: ${JSON.stringify({ model: "mock-chat", choices: [{ delta: { content: json.slice(i, i + 64) } }] })}\n\n`);
        }
        response.write(`data: ${JSON.stringify({ model: "mock-chat", choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
        response.end("data: [DONE]\n\n");
        return;
      }
      response.write(`data: ${JSON.stringify({ model: "mock-chat", choices: [{ delta: { content: "ok" } }] })}\n\n`);
      response.end("data: [DONE]\n\n");
    });
  }));
  const aiPort = await freePort();
  aiServer.listen(aiPort, "127.0.0.1");
  await once(aiServer, "listening");
  const aiBase = `http://127.0.0.1:${aiPort}/v1`;

  await scene(
    {
      id: 6,
      title: "嵌套批注与 13 类产物零污染、AI 翻译结构保护、viewer 只读与归档 Space 冻结边界",
    },
    async (entry) => {
      // 6a. 在嵌套容器文本与嵌套块上发起批注（保持 WorkingCopy ETag 不变）
      const draftBeforeAnn = await documentDraft(siteNestedDoc.documentId);
      const inlineAnn = await ok(
        adminCookie,
        "POST",
        `/documents/${siteNestedDoc.documentId}/annotation-threads`,
        {
          locale: "zh-CN",
          anchor: {
            kind: "text_range",
            startBlockId: "mx-d3-c1-p",
            endBlockId: "mx-d3-c1-p",
            startOffset: 0,
            endOffset: 7,
            exactText: "Depth 3",
            prefix: "",
            suffix: "",
          },
          anchorContext: { source: "working_copy", revisionNumber: null },
          body: `嵌套深度3表格文本批注 ${ANN_MARKER}`,
          mentionedUserIds: [],
        },
      );
      const blockAnn = await ok(
        adminCookie,
        "POST",
        `/documents/${siteNestedDoc.documentId}/annotation-threads`,
        {
          locale: "zh-CN",
          anchor: {
            kind: "block",
            blockId: "mx-det-table",
            blockType: "table",
            excerpt: "折叠块内嵌表格",
          },
          anchorContext: { source: "working_copy", revisionNumber: null },
          body: `嵌套表格整块批注 ${ANN_MARKER}`,
          mentionedUserIds: [],
        },
      );
      assert.equal(inlineAnn.status, 201);
      assert.equal(blockAnn.status, 201);
      const draftAfterAnn = await documentDraft(siteNestedDoc.documentId);
      assert.equal(draftAfterAnn.etag, draftBeforeAnn.etag, "annotations never alter WorkingCopy ETag");

      // 在真实编辑器里打开，展开嵌套 details 后划词发起 UI 批注并校验侧栏渲染（WorkingCopy ETag 仍不变）
      const annCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await loginThroughUi(annCtx, adminEmail);
      const { page: annEdPage, errors: annErrors } = await newPage(annCtx, "S6-ann");
      await navigate(annEdPage, editorUrl(siteNestedDoc.documentId, spaceSiteId));
      await waitEditor(annEdPage, "文档正文");
      const detMain = annEdPage.locator('details.kdoc-details[data-block-id="mx-details-main"]');
      await detMain.locator(":scope > summary").click({ position: { x: 24, y: 14 } });
      await annEdPage.waitForTimeout(150);
      await annEdPage.evaluate(() => {
        const root = document.querySelector('[aria-label="文档正文"]');
        const editor = root?.editor;
        const view = editor?.view;
        const block = root?.querySelector('[data-block-id="mx-det-p1"]');
        if (!editor || !view || !block) throw new Error("editor/block missing");
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        const textNode = walker.nextNode();
        if (!textNode) throw new Error("mx-det-p1 text node missing");
        const docFrom = view.posAtDOM(textNode, 0);
        const docTo = view.posAtDOM(textNode, Math.min(6, textNode.nodeValue?.length ?? 6));
        editor.commands.setTextSelection({ from: docFrom, to: docTo });
        editor.commands.focus();
      });
      const bubbleAnnBtn = annEdPage.locator('[data-testid="bubble-annotation-btn"]').first();
      await bubbleAnnBtn.waitFor({ timeout: 15000 });
      await bubbleAnnBtn.click();
      const draftCard = annEdPage.locator('[data-testid="annotation-draft-card"]');
      await draftCard.waitFor({ timeout: 15000 });
      await draftCard.locator('[data-testid="annotation-draft-input"]').fill(`UI 嵌套划词批注 ${ANN_MARKER}`);
      await draftCard.locator('[data-testid="annotation-draft-submit"]').click();
      await draftCard.waitFor({ state: "detached", timeout: 20000 });
      await annEdPage.getByText(ANN_MARKER).first().waitFor({ timeout: 15000 });
      assert.deepEqual(annErrors, [], `S6 annotation UI errors: ${annErrors.join(" | ")}`);
      await annCtx.close();
      const draftAfterUiAnn = await documentDraft(siteNestedDoc.documentId);
      assert.equal(draftAfterUiAnn.etag, draftBeforeAnn.etag, "UI nested annotation never alters WorkingCopy ETag");

      // 重建搜索索引并构建 13 类产物零污染核验（正文标记存在 + 批注标记 0 处）
      command(rebuildBins["admin-search-rebuild"], ["--project", projectId], { cwd: path.join(root, "backend"), env: dbEnv });
      const firstSite = publishedSites[0];
      command(rebuildBins["reader-search-rebuild"], ["--site", firstSite.siteId], { cwd: path.join(root, "backend"), env: dbEnv });

      const siteExportPoll = async (format) => {
        const j = await ok(adminCookie, "POST", `/spaces/${spaceSiteId}/export-jobs`, {
          format,
          locale: "zh-CN",
          contentMode: "approved",
          rootNodeId: null,
          pdfOptions: format === "pdf" ? { paperSize: "A4", includeCover: false, includeToc: true, numberSections: true } : null,
        });
        const done = await pollJob(adminCookie, j.body.jobId, 300000);
        assert.equal(done.status, "succeeded", JSON.stringify(done));
        return (await ok(adminCookie, "GET", `/transfer-jobs/${done.jobId}/artifact`)).buffer;
      };

      const sMd = (await ok(adminCookie, "POST", `/documents/${siteNestedDoc.documentId}/export`, { format: "markdown", locale: "zh-CN", source: "approved", revision: null })).buffer;
      const sDocx = (await ok(adminCookie, "POST", `/documents/${siteNestedDoc.documentId}/export`, { format: "docx", locale: "zh-CN", source: "approved", revision: null })).buffer;
      const sPdfJob = await ok(adminCookie, "POST", `/documents/${siteNestedDoc.documentId}/export-jobs`, { locale: "zh-CN", source: "approved", revision: null, pdfOptions: { paperSize: "A4", includeCover: false, includeToc: false, numberSections: false } });
      const sPdfDone = await pollJob(adminCookie, sPdfJob.body.jobId, 300000);
      const sPdf = (await ok(adminCookie, "GET", `/transfer-jobs/${sPdfDone.jobId}/artifact`)).buffer;
      const spaceMdZip = await siteExportPoll("markdown_zip");
      const spaceDocxZip = await siteExportPoll("docx_zip");
      const spacePdf = await siteExportPoll("pdf");
      const pubArt = (await ok(adminCookie, "GET", `/sites/${firstSite.siteId}/builds/${firstSite.buildId}/content`)).body.contentBase64;
      const pubZip = Buffer.from(pubArt, "base64");
      const readerPageHtml = await (await fetch(`${rendererBase}${firstSite.mountPrefix}${firstSite.route}`)).text();
      const readerRootHtml = await (await fetch(`${rendererBase}${firstSite.mountPrefix}/zh-CN/`)).text();
      const pubEndpointRaw = (await ok(undefined, "GET", `/public/sites/${firstSite.siteId}/publication`)).raw;
      const adminSearchBody = await waitFor(
        "admin search hits BODY_MARKER",
        async () => {
          const r = await api(adminCookie, "GET", `/projects/${projectId}/search?q=${BODY_MARKER}&kind=document&limit=20`);
          return r.status === 200 && r.body.total > 0 ? r.body : null;
        },
        120000,
        500,
      );
      const readerSearchBody = await waitFor(
        "reader search hits BODY_MARKER",
        async () => {
          const r = await fetch(`${coreBase}/public/sites/${firstSite.siteId}/search?q=${BODY_MARKER}&limit=20`);
          if (!r.ok) return null;
          const b = await r.json();
          return b.total > 0 ? b : null;
        },
        120000,
        500,
      );
      const adminAnnSearch = await ok(adminCookie, "GET", `/projects/${projectId}/search?q=${ANN_MARKER}&kind=document&limit=20`);
      const readerAnnSearch = await (await fetch(`${coreBase}/public/sites/${firstSite.siteId}/search?q=${ANN_MARKER}&limit=20`)).json();
      const meiliDocsRes = await fetch(`${meiliBase}/indexes/docfabric_admin_v1/documents?limit=200`, {
        headers: { Authorization: `Bearer ${meiliKey}` },
      });
      const meiliDocsRaw = await meiliDocsRes.text();

      const sPdfPath = path.join(temp, "s6-single.pdf");
      const spacePdfPath = path.join(temp, "s6-space.pdf");
      fs.writeFileSync(sPdfPath, sPdf);
      fs.writeFileSync(spacePdfPath, spacePdf);

      const zeroPollutionChecks = {
        singleMarkdown: !readZipEntries(sMd).get([...readZipEntries(sMd).keys()].find((n) => n.endsWith(".md"))).bytes.toString("utf8").includes(ANN_MARKER),
        singleDocx: !docxText(sDocx).includes(ANN_MARKER),
        singlePdf: !command("pdftotext", ["-layout", sPdfPath, "-"]).includes(ANN_MARKER) && !sPdf.includes(ANN_MARKER),
        spaceMdZip: ![...readZipEntries(spaceMdZip).values()].some((e) => e.bytes.toString("utf8").includes(ANN_MARKER)),
        spaceDocxZip: ![...readZipEntries(spaceDocxZip).values()].some((e) => e.bytes.toString("latin1").includes(ANN_MARKER)),
        spacePdf: !command("pdftotext", ["-layout", spacePdfPath, "-"]).includes(ANN_MARKER) && !spacePdf.includes(ANN_MARKER),
        publicationZip: ![...readZipEntries(pubZip).values()].some((e) => e.bytes.toString("utf8").includes(ANN_MARKER)),
        readerPageHtml: readerPageHtml.includes(BODY_MARKER) && !readerPageHtml.includes(ANN_MARKER),
        readerRootHtml: !readerRootHtml.includes(ANN_MARKER),
        publicPublicationApi: pubEndpointRaw.includes(BODY_MARKER) && !pubEndpointRaw.includes(ANN_MARKER),
        adminSearch: adminSearchBody.total >= 1 && adminAnnSearch.body.total === 0,
        readerSearch: readerSearchBody.total >= 1 && readerAnnSearch.total === 0,
        meiliAdminIndex: !meiliDocsRaw.includes(ANN_MARKER),
      };
      for (const [k, v] of Object.entries(zeroPollutionChecks)) {
        assert.equal(v, true, `13-artifact zero pollution failed on ${k}`);
      }
      entry.annotations = { threads: 2, zeroPollution13: zeroPollutionChecks };
      run.annotations = entry.annotations;

      // 6b. AI 结构化翻译保护嵌套容器结构
      const orgAi = await ok(adminCookie, "GET", `/organizations/${orgId}/ai/settings`);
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
            maxOutputTokens: 1024,
          },
          embedding: null,
          vision: null,
        },
        { "If-Match": orgAi.etag },
      );
      const prjAi = await ok(adminCookie, "GET", `/projects/${projectId}/ai/settings`);
      await ok(
        adminCookie,
        "PUT",
        `/projects/${projectId}/ai/settings`,
        { authoringEnabled: true, knowledgeAssistantEnabled: false },
        { "If-Match": prjAi.etag },
      );
      const enVariant = await ok(adminCookie, "POST", `/documents/${nestedDoc.documentId}/variants`, {
        locale: "en-US",
        copyFromLocale: "zh-CN",
        copyBasis: "working_copy",
        title: "Nested container matrix",
        audience: "Internal",
        body: (await documentDraft(nestedDoc.documentId)).body,
      });
      void enVariant;
      const trJob = await ok(adminCookie, "POST", `/documents/${nestedDoc.documentId}/ai/translate-variant`, {
        sourceLocale: "zh-CN",
        targetLocale: "en-US",
        basis: "working_copy",
      });
      const trDone = await waitFor(
        "AI translate_variant",
        async () => {
          const d = await ok(adminCookie, "GET", `/ai/jobs/${trJob.body.jobId}`);
          if (d.body.status === "failed") throw new Error(JSON.stringify(d.body));
          return d.body.status === "succeeded" ? d.body : null;
        },
        300000,
        400,
      );
      const targetDraft = await ok(adminCookie, "GET", `/documents/${nestedDoc.documentId}/draft?locale=en-US`);
      await ok(
        adminCookie,
        "POST",
        `/ai/jobs/${trDone.jobId}/apply`,
        { expectedApprovedRevision: targetDraft.body.approvedRevision ?? null },
        { "If-Match": targetDraft.etag },
      );
      const appliedEn = await documentDraft(nestedDoc.documentId, "en-US");
      const appliedJson = JSON.stringify(appliedEn.body);
      assert.ok(appliedJson.includes("[en-US]"), "AI translated text inside nested containers");
      assert.ok(!appliedJson.includes(ANN_MARKER), "AI translation carries 0 annotation markers");
      assert.ok(appliedJson.includes(sharedAssetId), "AI preserves nested image assetId");
      assert.ok(appliedJson.includes(sharedDrawingId), "AI preserves nested drawingBlock");
      assert.ok(appliedJson.includes("mx-d3-table"), "AI preserves depth-3 block ID");
      run.ai = { batches: aiMock.translateBatches, preservedNestedIds: true };

      // 6c. viewer 只读与归档 Space 冻结边界
      const viewerPut = await api(
        viewerCookie,
        "PUT",
        `/documents/${nestedDoc.documentId}/draft?locale=zh-CN`,
        {
          expectedApprovedRevision: nestedDoc.revision,
          title: "越权修改",
          audience: "Internal",
          body: fullMatrixBody,
        },
        { "If-Match": (await documentDraft(nestedDoc.documentId)).etag },
      );
      assert.equal(viewerPut.status, 403, `viewer draft PUT must be 403, got ${viewerPut.status}`);
      assert.equal(problemCode(viewerPut), "FORBIDDEN");

      const viewerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await loginThroughUi(viewerCtx, viewerEmail);
      const { page: viewerPage, errors: viewerErrors } = await newPage(viewerCtx, "S6-viewer");
      await navigate(viewerPage, editorUrl(nestedDoc.documentId));
      await waitEditor(viewerPage, "文档正文");
      const viewerEditable = await viewerPage.locator(".ProseMirror").getAttribute("contenteditable");
      assert.equal(viewerEditable, "false", "viewer editor must be contenteditable=false");
      assert.equal(
        await viewerPage.getByRole("button", { name: "保存草稿", exact: true }).isDisabled(),
        true,
        "viewer save button must be disabled",
      );
      assert.equal(
        await viewerPage.locator('[data-testid="nested-block-handle"]').count(),
        0,
        "viewer editor must not expose nested block handles",
      );
      assert.deepEqual(viewerErrors, [], `S6 viewer errors: ${viewerErrors.join(" | ")}`);
      await viewerCtx.close();

      // 归档 Space 写入 409 ARCHIVED，读取与导出保持 200
      const archDraft = await documentDraft("p2t131-archdoc", "zh-CN");
      const archPut = await api(
        adminCookie,
        "PUT",
        `/documents/p2t131-archdoc/draft?locale=zh-CN`,
        {
          expectedApprovedRevision: 1,
          title: "尝试修改归档文档",
          audience: "Internal",
          body: archivedSeedBody,
        },
        { "If-Match": archDraft.etag },
      );
      assert.equal(archPut.status, 409, `archived Space draft PUT must be 409, got ${archPut.status}`);
      assert.equal(problemCode(archPut), "ARCHIVED");
      const archExport = await ok(adminCookie, "POST", `/documents/p2t131-archdoc/export`, {
        format: "docx",
        locale: "zh-CN",
        source: "approved",
        revision: null,
      });
      assert.equal(archExport.status, 200, "archived Space remains exportable");

      entry.security = {
        viewerWriteStatus: viewerPut.status,
        viewerEditable,
        archivedPutStatus: archPut.status,
        archivedExportStatus: archExport.status,
      };
      run.security = entry.security;
    },
  );

  /* ================================================================ 收尾报告 */

  run.finishedAt = new Date().toISOString();
  run.label = runLabel ?? `round-${(loadReport()?.runs.length ?? 0) + 1}`;
  run.result = "pass";
  run.expectedAbsenceReads = {
    patterns: EXPECTED_ABSENCE_READS.map((i) => `${i.status} ${i.pattern} ${i.scene ?? "*"}`),
    occurrences: expectedAbsence,
  };

  const existing = loadReport();
  const report = existing ?? {
    task: "P2-T131",
    epic: "P2-E28",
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
  try {
    const existing = loadReport();
    const report = existing ?? {
      task: "P2-T131",
      epic: "P2-E28",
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
  if (process.env.P2T131_KEEP_STACK === "1") {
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
      spawnSync("docker", ["rm", "--force", "--volumes", name], { stdio: "ignore" });
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
