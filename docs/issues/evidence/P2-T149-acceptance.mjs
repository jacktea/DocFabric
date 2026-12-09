// @ts-nocheck
// P2-T149: P2-E31（列表三级循环与重排、标题多级编号共存、分栏布局块及 WPS 导入链接修复）全闭环真实隔离栈联合验收
//
// 隔离真实栈（每轮独立创建、退出即清理）：
//   * 一次性 PostgreSQL 17.2（deploy/compose.yaml 锁定摘要；空库 0001..0002 / 140 表幂等校验 + 业务库）
//   * 一次性 RustFS（scripts/object-storage.mjs 锁定摘要）
//   * 一次性 Meilisearch v1.55（deploy/compose.yaml 锁定摘要）
//   * 真实 Go Core（内嵌生产 admin-web `/admin/`）
//   * 真实 Go Worker（本地离线 typst 0.15.1 + 缓存 mitex 包）
//   * 真实 multi-site `site-renderer`（Astro Node 生产构建产物）
//   * Playwright Chromium + `@axe-core/playwright`
//
// 七组端到端联合验收场景（S1～S7）：
//   S1 WPS 复杂域/简单域 `.docx` 真实上传预览、落盘可点击链接无多余样式、危险协议拦截告警
//   S2 列表 3 层循环（1./a./i. 与 ●/○/■）与有序列表点击序号重排（开始新列表/修改编号值/继续上一列表/Undo/Redo/Esc 焦点恢复）
//   S3 Heading 多级编号（1 / 1.1 / 1.1.1）、自定义起始值、与有序列表共存切换及编辑态/预览态/TOC 同步
//   S4 分栏布局块（2～6 栏、并排双表/三图、增删栏与删剩 1 栏解包、拖拽调宽、嵌套拦截与服务端 422）
//   S5 真实发布激活、`site-renderer` 读者端（1440×900 & 390×844 × 明暗，含单列折行与读者 TOC 一致）与 `admin-web` 双主题/无障碍矩阵
//   S6 KDoc Diff 对比分栏与标题编号变更（融合/并排/源码三视图 + 明暗双主题 + axe 0）
//   S7 四格式导出实测（DOCX / Markdown ZIP + 往返导入零 422 / EPUB / 离线 Typst PDF）
//
// 机读报告：docs/issues/evidence/P2-T149-report.json（多轮追加 runs[]）
// 截图（本地留存）：docs/issues/evidence/screenshots/P2-T149/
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
const tag = `docfabric-p2t149-${process.pid}`;
const pgContainer = `${tag}-pg`;
const storageContainer = `${tag}-storage`;
const meiliContainer = `${tag}-meili`;

const emptyDb = "p2t149_empty";
const stackDb = "p2t149_stack";
const bucket = "docfabric-p2t149";

const orgId = "org-p2t149";
const projectId = "prj-p2t149";
const spaceMainId = "spc-p2t149-main";
const spaceSiteId = "spc-p2t149-site";
const spaceImportId = "spc-p2t149-import";

const adminUserId = "p2t149-admin";
const editorUserId = "p2t149-editor";
const reviewerUserId = "p2t149-reviewer";
const viewerUserId = "p2t149-viewer";

const adminEmail = "p2t149-admin@example.com";
const editorEmail = "p2t149-editor@example.com";
const reviewerEmail = "p2t149-reviewer@example.com";
const viewerEmail = "p2t149-viewer@example.com";
const password = "DocFabric-P2-T149-Pass!";

const BODY_MARKER = "P2E31ACCEPTANCEZQ";
const WPS_MARKER = "WPSFIELDHYPERLINKZQ";

const evidenceDir = path.resolve(root, "docs/issues/evidence");
const screenshotRoot = path.join(evidenceDir, "screenshots", "P2-T149");
const reportPath = path.join(evidenceDir, "P2-T149-report.json");
const buildCacheDir = path.join(os.tmpdir(), "docfabric-p2t149-bins");
fs.mkdirSync(screenshotRoot, { recursive: true });
fs.mkdirSync(buildCacheDir, { recursive: true });

const runLabel = process.env.P2T149_RUN_LABEL ?? null;
const freshReport = process.env.P2T149_FRESH === "1";
const skipBuild = process.env.P2T149_SKIP_BUILD === "1";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t149-"));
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

const typstBin = fs.existsSync("/opt/homebrew/bin/typst")
  ? "/opt/homebrew/bin/typst"
  : "";
const typstPkgCache = [
  "/Users/xiaogang/Library/Caches/typst/packages",
  path.join(process.env.HOME ?? "", "Library/Caches/typst/packages"),
  path.join(process.env.HOME ?? "", ".cache/typst/packages"),
].find((dir) => dir && fs.existsSync(dir));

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
  scenes: [],
  wpsImport: {},
  listAndNumbering: {},
  headingNumbering: {},
  columnsLayout: {},
  siteMatrix: [],
  adminResponsiveMatrix: [],
  diffMatrix: [],
  exportRoundtrip: {},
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
    state.log = (state.log + chunk).slice(-200000);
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
      `p2t149-${String(idempotency).padStart(4, "0")}-${randomUUID()}`;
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

/* ---------------------------------------------------- ZIP & XML & PNG 构造/验真 */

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
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lfh.writeUInt16LE(0, 8); // STORE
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
const unzipText = (source, entry) => {
  const found = readZipEntries(source).get(entry);
  assert.ok(found, `zip entry not found: ${entry}`);
  return found.bytes.toString("utf8");
};

function parseXmlTree(xmlString, sourceLabel = "xml") {
  const stack = [];
  let rootNode = null;
  const cleaned = xmlString
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[\s\S]*?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  const tagRe = /<(\/?)([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>/g;
  let match;
  while ((match = tagRe.exec(cleaned))) {
    const [, isClose, fullName, attrStr, selfClose] = match;
    const local = fullName.includes(":")
      ? fullName.split(":").at(-1)
      : fullName;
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
      rootNode = node;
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
  assert.ok(rootNode, `${sourceLabel}: empty XML root`);
  return rootNode;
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
  const docRoot = parseXmlTree(docXml, "word/document.xml");
  const allTc = findAllXmlNodes(docRoot, "tc");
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

function buildWpsSampleDocx({ valid }) {
  const stylesXML = `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="character" w:styleId="11">
    <w:name w:val="FollowedHyperlink"/>
    <w:rPr><w:color w:val="800080"/><w:u w:val="single"/></w:rPr>
  </w:style>
  <w:style w:type="character" w:styleId="12">
    <w:name w:val="Hyperlink"/>
    <w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr>
  </w:style>
</w:styles>`;

  const relsXML = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;

  const documentXML = valid
    ? `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p>
      <w:r><w:t>${WPS_MARKER} 请访问</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> HYPER</w:instrText></w:r>
      <w:r><w:instrText xml:space="preserve">LINK "https://www.baidu.com" </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:rPr><w:rStyle w:val="11"/></w:rPr><w:t>百</w:t></w:r>
      <w:bookmarkStart w:id="1" w:name="_GoBack"/>
      <w:bookmarkEnd w:id="1"/>
      <w:r><w:rPr><w:rStyle w:val="11"/></w:rPr><w:t>度</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
      <w:r><w:t>或查阅</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> HYPERLINK "https://docs.example.com" </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:rPr><w:rStyle w:val="12"/><w:b/></w:rPr><w:t>官方文档</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
    </w:p>
    <w:p>
      <w:fldSimple w:instr=' HYPERLINK "  www.example.org/hello world  " '>
        <w:r><w:rPr><w:rStyle w:val="12"/></w:rPr><w:t>简单域规范化链接</w:t></w:r>
      </w:fldSimple>
      <w:r><w:t> 与 </w:t></w:r>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> HYPERLINK "https://outer.example/guide" </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:t>第</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> PAGEREF _Toc99 \h </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:t>3</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
      <w:r><w:t>节</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
    </w:p>
  </w:body>
</w:document>`
    : `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> HYPERLINK "javascript:alert(1)" </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:t>危险JS</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
      <w:fldSimple w:instr=' HYPERLINK "file:///etc/passwd" '><w:r><w:t>危险File</w:t></w:r></w:fldSimple>
      <w:fldSimple w:instr=' HYPERLINK "data:text/html,xss" '><w:r><w:t>危险Data</w:t></w:r></w:fldSimple>
      <w:fldSimple w:instr=' HYPERLINK \\l "_bad_anchor" '><w:r><w:t>非法锚点</w:t></w:r></w:fldSimple>
    </w:p>
  </w:body>
</w:document>`;

  return writeZipStore({
    "word/document.xml": documentXML,
    "word/styles.xml": stylesXML,
    "word/_rels/document.xml.rels": relsXML,
  });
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
const paragraph = (id, value, marks) => ({
  type: "paragraph",
  id,
  content: value ? [text(value, marks)] : [],
});
const heading = (id, level, value, extraAttrs = {}) => ({
  type: "heading",
  id,
  attrs: { level, ...extraAttrs },
  content: value ? [text(value)] : [],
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
const listItem = (id, ...content) => ({
  type: "listItem",
  id,
  content,
});
const orderedList = (id, items, start = 1) => ({
  type: "orderedList",
  id,
  attrs: { start },
  content: items,
});
const bulletList = (id, items) => ({
  type: "bulletList",
  id,
  content: items,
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

function buildFourLayerNestedLists(prefix) {
  const ol4 = orderedList(`${prefix}-ol4`, [
    listItem(
      `${prefix}-oli4`,
      paragraph(`${prefix}-olp4`, "四层循环回阿拉伯 1."),
    ),
  ]);
  const ol3 = orderedList(`${prefix}-ol3`, [
    listItem(
      `${prefix}-oli3`,
      paragraph(`${prefix}-olp3`, "三层小写罗马 i."),
      ol4,
    ),
  ]);
  const ol2 = orderedList(`${prefix}-ol2`, [
    listItem(
      `${prefix}-oli2`,
      paragraph(`${prefix}-olp2`, "二层小写字母 a."),
      ol3,
    ),
  ]);
  const ol1 = orderedList(`${prefix}-ol1`, [
    listItem(
      `${prefix}-oli1`,
      paragraph(`${prefix}-olp1`, "一层阿拉伯数字 1."),
      ol2,
    ),
  ]);

  const ul4 = bulletList(`${prefix}-ul4`, [
    listItem(
      `${prefix}-uli4`,
      paragraph(`${prefix}-ulp4`, "四层循环回实心圆点"),
    ),
  ]);
  const ul3 = bulletList(`${prefix}-ul3`, [
    listItem(
      `${prefix}-uli3`,
      paragraph(`${prefix}-ulp3`, "三层实心方块"),
      ul4,
    ),
  ]);
  const ul2 = bulletList(`${prefix}-ul2`, [
    listItem(
      `${prefix}-uli2`,
      paragraph(`${prefix}-ulp2`, "二层空心圆点"),
      ul3,
    ),
  ]);
  const ul1 = bulletList(`${prefix}-ul1`, [
    listItem(
      `${prefix}-uli1`,
      paragraph(`${prefix}-ulp1`, "一层实心圆点"),
      ul2,
    ),
  ]);
  return { ol1, ul1 };
}

function buildShowcaseKDoc({
  assetIds,
  headingStartSecondH1 = 4,
  colLeftWidth,
  colRightWidth,
  rightColCellNote = "右侧并排表内容",
}) {
  const lists = buildFourLayerNestedLists("sc");
  const fiveItemList = [
    orderedList(
      "sc-ol-split-a",
      [
        listItem("sc-si1", paragraph("sc-sp1", "步骤一")),
        listItem("sc-si2", paragraph("sc-sp2", "步骤二")),
      ],
      1,
    ),
    paragraph("sc-ol-sep", "从 5 起始的独立有序列表："),
    orderedList(
      "sc-ol-split-b",
      [
        listItem("sc-si3", paragraph("sc-sp3", "步骤三从五起始")),
        listItem("sc-si4", paragraph("sc-sp4", "步骤四顺延六")),
      ],
      5,
    ),
  ];

  const parallelTables = columnsNode(
    "sc-cols-tables",
    [
      columnNode(
        "sc-col-tbl-1",
        [
          heading("sc-col-h", 3, "左栏子标题", { numbering: true }),
          {
            type: "table",
            id: "sc-tbl-left",
            content: [
              row(
                "sc-tl-r1",
                th("sc-tl-h1", paragraph("sc-tl-hp1", "指标")),
                th("sc-tl-h2", paragraph("sc-tl-hp2", "基线")),
              ),
              row(
                "sc-tl-r2",
                cell("sc-tl-c1", paragraph("sc-tl-cp1", "左侧并排表内容")),
                cell("sc-tl-c2", paragraph("sc-tl-cp2", "100%")),
              ),
            ],
          },
        ],
        colLeftWidth,
      ),
      columnNode(
        "sc-col-tbl-2",
        [
          {
            type: "table",
            id: "sc-tbl-right",
            content: [
              row(
                "sc-tr-r1",
                th("sc-tr-h1", paragraph("sc-tr-hp1", "区域")),
                th("sc-tr-h2", paragraph("sc-tr-hp2", "结果")),
              ),
              row(
                "sc-tr-r2",
                cell("sc-tr-c1", paragraph("sc-tr-cp1", rightColCellNote)),
                cell("sc-tr-c2", paragraph("sc-tr-cp2", "PASS")),
              ),
            ],
          },
        ],
        colRightWidth,
      ),
    ],
    16,
  );

  const parallelThreeImages = columnsNode(
    "sc-cols-images",
    assetIds.map((assetId, idx) =>
      columnNode(`sc-col-img-${idx + 1}`, [
        {
          type: "image",
          id: `sc-img-${idx + 1}`,
          attrs: { assetId, altText: `并排图片 ${idx + 1}`, width: 320 },
        },
        paragraph(`sc-img-cap-${idx + 1}`, `三图并排第 ${idx + 1} 栏说明`),
      ]),
    ),
    12,
  );

  return kdoc(
    heading("sc-h1-a", 1, `第一章 总体架构 ${BODY_MARKER}`, {
      numbering: true,
    }),
    heading("sc-h2-a", 2, "核心概念", { numbering: true }),
    heading("sc-h2-b", 2, "接口规范", { numbering: true }),
    heading("sc-h1-b", 1, "第二章 部署与运维", {
      numbering: true,
      numberingStart: headingStartSecondH1,
    }),
    heading("sc-h2-c", 2, "双栏并排表演示", { numbering: true }),
    parallelTables,
    heading("sc-h3-c", 3, "三图并排演示", { numbering: true }),
    parallelThreeImages,
    heading("sc-h2-unnum", 2, "不编号附注章节"),
    paragraph("sc-link-p", "参考文档：", undefined),
    {
      type: "paragraph",
      id: "sc-wps-link-p",
      content: [
        text("外部链接 "),
        text("百度搜索", [
          { type: "link", attrs: { href: "https://www.baidu.com" } },
        ]),
        text(" 校验"),
      ],
    },
    lists.ol1,
    lists.ul1,
    ...fiveItemList,
  );
}

/* =========================================================== build helpers */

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

/* ================================================= 隔离基础设施与验收执行 */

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

const compose = fs.readFileSync(path.join(root, "deploy/compose.yaml"), "utf8");
run.environment.startedAt = new Date().toISOString();
run.baseline = command("git", ["rev-parse", "HEAD"]);

try {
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

  createDb(emptyDb);
  applySQL(emptyDb, migrationSQL(migrations));
  const emptyTables = Number(
    queryDb(
      emptyDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
  );
  assert.equal(emptyTables, 140, "0001..0002 yields 140 public tables");
  applySQL(emptyDb, migrationSQL(migrations));
  run.migrations.empty = {
    database: emptyDb,
    migrations: 2,
    tables: emptyTables,
  };
  markPass(
    `一次性 PostgreSQL 17.2 就绪，空库 0001..0002 / ${emptyTables} 表 / 幂等重放通过`,
  );

  // 2. 一次性 RustFS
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
    (bucketRes.status >= 200 && bucketRes.status < 300) ||
      bucketRes.status === 409,
    `S3 bucket create -> ${bucketRes.status}`,
  );
  run.environment.rustfs = { container: storageContainer, bucket };
  markPass("一次性 RustFS 就绪（S3 兼容 + 一次性 bucket）");

  // 3. 一次性 Meilisearch v1.55
  const meiliMatch = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]{64})/,
  );
  assert(meiliMatch, "deploy/compose.yaml must pin Meilisearch by digest");
  meiliKey = `p2t149-${crypto.randomBytes(8).toString("hex")}`;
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

  // 4. 初始化业务栈库 & 编译运行真实 Core / Worker / Renderer
  createDb(stackDb);
  applySQL(stackDb, migrationSQL(migrations));

  coreOrigin = `http://127.0.0.1:${await freePort()}`;
  coreBase = `${coreOrigin}/api/v1`;
  rendererBase = `http://127.0.0.1:${await freePort()}`;
  rendererSecret = `p2t149-renderer-${crypto.randomBytes(12).toString("hex")}`;
  const oidcKey = crypto.randomBytes(32).toString("hex");
  const sharedEnv = {
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: stackDb,
    PGSSLMODE: "disable",
    ...storageState.env,
    DOCFABRIC_S3_BUCKET: bucket,
    DOCFABRIC_S3_PREFIX: "p2t149/",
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

  let serverBin = path.join(buildCacheDir, "docfabric-server");
  let workerBin = path.join(buildCacheDir, "docfabric-worker");
  let bootstrapBin = path.join(buildCacheDir, "identity-bootstrap");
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
    run.environment.builds = built.steps.map((s) => ({
      label: s.label,
      exitCode: s.exitCode,
      seconds: s.seconds,
    }));
  }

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
          "P2T149 联合验收组织",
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
  bootstrap(adminUserId, "T149 Admin", adminEmail);
  bootstrap(editorUserId, "T149 Editor", editorEmail);
  bootstrap(reviewerUserId, "T149 Reviewer", reviewerEmail);
  bootstrap(viewerUserId, "T149 Viewer", viewerEmail);

  query(`
    UPDATE users SET must_change_password=false
     WHERE email IN (${literal(adminEmail)},${literal(editorEmail)},${literal(reviewerEmail)},${literal(viewerEmail)});
    UPDATE organization_memberships SET role='editor' WHERE user_id='${editorUserId}';
    UPDATE organization_memberships SET role='reviewer' WHERE user_id='${reviewerUserId}';
    UPDATE organization_memberships SET role='viewer' WHERE user_id='${viewerUserId}';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('${projectId}','${orgId}','P2-E31 联合验收项目','zh-CN','prj149-mv1');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${projectId}','${adminUserId}','administrator'),
      ('${projectId}','${editorUserId}','editor'),
      ('${projectId}','${reviewerUserId}','reviewer'),
      ('${projectId}','${viewerUserId}','viewer');
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug) VALUES
      ('${spaceMainId}','${projectId}','编校主空间','zh-CN','inherit','p2e31-main'),
      ('${spaceSiteId}','${projectId}','发布站点空间','zh-CN','inherit','p2e31-site'),
      ('${spaceImportId}','${projectId}','往返导入空间','zh-CN','inherit','p2e31-import');
  `);

  const serverEnvPairs = Object.entries(sharedEnv);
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

  const workerEnv = { ...process.env, PATH: basePathEnv, GOTOOLCHAIN: "local" };
  for (const [k, v] of serverEnvPairs) workerEnv[k] = v;
  workerEnv.DOCFABRIC_WORKER_POLL_INTERVAL = "150ms";
  workerEnv.DOCFABRIC_WORKER_TRANSFER_CONCURRENCY = "2";
  workerEnv.DOCFABRIC_EXPORT_CLEANUP_INTERVAL = "30s";
  workerEnv.DOCFABRIC_EXPORT_TIMEOUT = "5m";
  if (typstBin) workerEnv.DOCFABRIC_TYPST_BIN = typstBin;
  if (typstPkgCache) workerEnv.DOCFABRIC_TYPST_PACKAGE_CACHE = typstPkgCache;
  startProcess("worker", workerBin, [], {
    cwd: path.join(root, "backend"),
    env: workerEnv,
  });
  markPass(`真实 Go Worker 启动（poll 150ms，typst ${typstBin || "absent"}）`);

  startProcess("renderer", process.execPath, ["dist/server/entry.mjs"], {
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
  markPass(`真实 site-renderer 就绪（${rendererBase}，multi-site）`);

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

  // 上传 3 张真实 PNG 图片素材供三图并排验证
  const assetIds = [];
  for (const [idx, rgb] of [
    [1, [37, 99, 235]],
    [2, [16, 185, 129]],
    [3, [245, 158, 11]],
  ]) {
    const pngBytes = makeSolidPng(280, 140, rgb);
    const createdAsset = await ok(
      adminCookie,
      "POST",
      `/projects/${projectId}/assets`,
      {
        name: `并排图片-${idx}`,
        defaultAltText: `并排示意图 ${idx}`,
        mediaType: "image/png",
        content: pngBytes.toString("base64"),
      },
    );
    assetIds.push(createdAsset.body.assetId);
  }
  assert.equal(assetIds.length, 3);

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
    adminHash(
      `/projects/${projectId}/spaces/${spaceId}/docs/${documentId}?locale=zh-CN${extra}`,
    );

  async function waitEditor(page, label = "文档正文") {
    await page
      .locator(`[aria-label="${label}"]`)
      .first()
      .waitFor({ timeout: 60000 });
    await page.waitForTimeout(450);
  }

  async function saveDraftThroughUi(page) {
    const button = page
      .getByRole("button", { name: "保存草稿", exact: true })
      .first();
    await button.waitFor({ timeout: 30000 });
    await button.click();
    await page.waitForFunction(
      () => {
        const btn = Array.from(document.querySelectorAll("button")).find(
          (b) => b.textContent?.trim() === "保存草稿",
        );
        return btn && btn.disabled;
      },
      undefined,
      { timeout: 15000 },
    );
  }

  /* ======================================== S1: WPS 复杂域 .docx 导入与安全拦截 */

  await scene(
    {
      id: 1,
      title:
        "WPS 复杂域/简单域 .docx 真实上传预览、落盘可点击链接无多余样式与危险协议拦截",
    },
    async (entry) => {
      const validDocxPath = path.join(temp, "wps-valid-sample.docx");
      const validDocxBytes = buildWpsSampleDocx({ valid: true });
      fs.writeFileSync(validDocxPath, validDocxBytes);

      const badDocxBytes = buildWpsSampleDocx({ valid: false });

      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      await loginThroughUi(context, adminEmail);
      const { page, errors } = await newPage(context, "S1");

      await navigate(
        page,
        adminHash(`/projects/${projectId}/spaces/${spaceMainId}`),
      );
      await page
        .locator('[data-testid="space-import-btn"]')
        .waitFor({ timeout: 30000 });
      await page.locator('[data-testid="space-import-btn"]').click();
      await page
        .locator('[data-testid="import-space-step-1"]')
        .waitFor({ timeout: 10000 });

      await page
        .locator('[data-testid="import-space-upload-input"]')
        .setInputFiles(validDocxPath);
      await page
        .locator('[data-testid="import-single-preview"]')
        .waitFor({ timeout: 20000 });

      const previewPanelText = await page
        .locator('[data-testid="import-single-preview"]')
        .innerText();
      assert.ok(
        !previewPanelText.includes("未解析") &&
          !previewPanelText.includes("link_target_unresolved"),
        `WPS valid sample preview must not report unresolved link warning: ${previewPanelText}`,
      );

      await page.locator('[data-testid="import-space-submit-btn"]').click();
      await page
        .locator('[data-testid="import-space-done"]')
        .waitFor({ timeout: 20000 });

      // 解析新文档 ID 后点击「打开新建文档」进入编辑器
      await page.locator('[data-testid="import-space-jump-doc-btn"]').click();
      await waitEditor(page, "文档正文");
      await page.waitForTimeout(300);

      // 提取当前 URL 的 documentId
      const currentHash = await page.evaluate(() => window.location.hash);
      const docMatch = /\/docs\/([^/?#]+)/.exec(currentHash);
      assert.ok(
        docMatch,
        `expected editor URL with documentId, got ${currentHash}`,
      );
      const importedDocId = docMatch[1];

      // 检查编辑器 DOM 内真实可点击链接与文本完整性
      const domLinks = await page.evaluate(() => {
        const pm = document.querySelector(".ProseMirror");
        const anchors = Array.from(pm?.querySelectorAll("a[href]") ?? []);
        return anchors.map((a) => {
          const inlineStyledParent = a.closest('[style*="color"]');
          return {
            href: a.getAttribute("href"),
            text: a.textContent ?? "",
            hasStrong: Boolean(
              a.closest("strong") || a.querySelector("strong"),
            ),
            hasUnderlineTag: Boolean(a.closest("u") || a.querySelector("u")),
            hasInlineColorStyle: Boolean(
              a.getAttribute("style")?.includes("color") ||
              a.querySelector('[style*="color"]') ||
              (inlineStyledParent && pm?.contains(inlineStyledParent)),
            ),
          };
        });
      });
      const baiduText = domLinks
        .filter((l) => l.href === "https://www.baidu.com")
        .map((l) => l.text)
        .join("");
      assert.equal(
        baiduText,
        "百度",
        `expected Baidu link text across _GoBack bookmark, got ${JSON.stringify(domLinks)}`,
      );
      const docsLink = domLinks.find(
        (l) => l.href === "https://docs.example.com",
      );
      assert.ok(
        docsLink && docsLink.text === "官方文档" && docsLink.hasStrong,
        `expected bold docs link: ${JSON.stringify(domLinks)}`,
      );
      assert.ok(
        domLinks.some(
          (l) =>
            l.href === "https://www.example.org/hello%20world" &&
            l.text === "简单域规范化链接",
        ),
        `expected normalized fldSimple link: ${JSON.stringify(domLinks)}`,
      );
      const nestedText = domLinks
        .filter((l) => l.href === "https://outer.example/guide")
        .map((l) => l.text)
        .join("");
      assert.equal(
        nestedText,
        "第3节",
        `expected outer HYPERLINK enclosing PAGEREF: ${JSON.stringify(domLinks)}`,
      );
      for (const l of domLinks) {
        assert.equal(
          l.hasUnderlineTag,
          false,
          `link ${l.text} must not have redundant <u> mark`,
        );
        assert.equal(
          l.hasInlineColorStyle,
          false,
          `link ${l.text} must not have redundant inline color mark`,
        );
      }

      // 校验落盘 Draft KDoc JSON
      const savedDraft = await documentDraft(importedDocId);
      const textNodes = [];
      const collectText = (node) => {
        if (!node) return;
        if (node.type === "text") textNodes.push(node);
        for (const ch of node.content ?? []) collectText(ch);
      };
      collectText(savedDraft.body);
      const linkedNodes = textNodes.filter((n) =>
        (n.marks ?? []).some((m) => m.type === "link"),
      );
      assert.ok(
        linkedNodes.length >= 4,
        "persisted KDoc contains all parsed WPS links",
      );
      for (const ln of linkedNodes) {
        const markTypes = (ln.marks ?? []).map((m) => m.type);
        assert.equal(
          markTypes.includes("textStyle"),
          false,
          `persisted WPS link ${ln.text} must have zero textStyle mark`,
        );
        assert.equal(
          markTypes.includes("underline"),
          false,
          `persisted WPS link ${ln.text} must have zero underline mark`,
        );
      }

      await shot(page, "s1-wps-imported-editor");

      // 安全测试：危险协议 .docx 预览告警 + 落盘 0 link mark
      const boundary = `----p2t149wps${crypto.randomBytes(8).toString("hex")}`;
      const makeMultipart = (fields, fileField) => {
        const chunks = [];
        for (const [k, v] of Object.entries(fields)) {
          chunks.push(
            Buffer.from(
              `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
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
      const badPrevRes = await fetch(
        `${coreBase}/spaces/${spaceMainId}/import/preview`,
        {
          method: "POST",
          headers: {
            Cookie: adminCookie,
            "Content-Type": `multipart/form-data; boundary=${boundary}`,
            "Idempotency-Key": `p2t149-wps-bad-prev-${randomUUID()}`,
          },
          body: makeMultipart(
            {},
            {
              fileName: "wps-dangerous-links.docx",
              contentType:
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              bytes: badDocxBytes,
            },
          ),
        },
      );
      const badPrev = await badPrevRes.json();
      assert.equal(badPrevRes.status, 200, JSON.stringify(badPrev));
      const badWarnCodes = (badPrev.warnings ?? []).map((w) => w.code);
      assert.ok(
        badWarnCodes.includes("link_target_unresolved"),
        `dangerous schemes must trigger link_target_unresolved warning, got ${JSON.stringify(badPrev.warnings)}`,
      );

      // 提交危险文档并核对 0 link mark
      const badCommitRes = await fetch(
        `${coreBase}/spaces/${spaceMainId}/import/commit`,
        {
          method: "POST",
          headers: {
            Cookie: adminCookie,
            "Content-Type": `multipart/form-data; boundary=${boundary}`,
            "Idempotency-Key": `p2t149-wps-bad-comm-${randomUUID()}`,
          },
          body: makeMultipart(
            {
              source: "single_file",
              fileName: "wps-dangerous-links.docx",
              sourceSha256: badPrev.sourceSha256,
              locale: "zh-CN",
              audience: "Internal",
              title: "危险链接阻断测试",
              slug: `wps-danger-${Date.now()}`,
              importExternalImages: "false",
            },
            {
              fileName: "wps-dangerous-links.docx",
              contentType:
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              bytes: badDocxBytes,
            },
          ),
        },
      );
      const badCommit = await badCommitRes.json();
      assert.equal(badCommitRes.status, 201, JSON.stringify(badCommit));
      const badDraft = await documentDraft(badCommit.documentId);
      const badTextNodes = [];
      const walkBad = (n) => {
        if (!n) return;
        if (n.type === "text") badTextNodes.push(n);
        for (const c of n.content ?? []) walkBad(c);
      };
      walkBad(badDraft.body);
      const badLinkCount = badTextNodes.filter((n) =>
        (n.marks ?? []).some((m) => m.type === "link"),
      ).length;
      assert.equal(
        badLinkCount,
        0,
        "dangerous schemes must yield 0 link marks",
      );
      const allBadText = badTextNodes.map((n) => n.text).join("");
      assert.ok(
        allBadText.includes("危险JS") && allBadText.includes("危险File"),
        "plain text preserved when link stripped",
      );

      assert.deepEqual(errors, [], `S1 page errors: ${errors.join(" | ")}`);
      await context.close();

      entry.importedDocId = importedDocId;
      entry.domLinks = domLinks;
      entry.dangerousWarningCodes = badWarnCodes;
      run.wpsImport = entry;
    },
  );

  /* ======================================== S2: 列表 3 层循环 & 有序列表重排 */

  await scene(
    {
      id: 2,
      title:
        "列表 3 层循环（1./a./i. 与 ●/○/■）、点击序号重排/修改编号值/继续上一列表/Undo/Redo/焦点恢复与预览一致",
    },
    async (entry) => {
      const { ol1, ul1 } = buildFourLayerNestedLists("s2");
      const fiveItemsList = orderedList(
        "s2-ol-main",
        [
          listItem("s2-i1", paragraph("s2-p1", "有序条目一")),
          listItem("s2-i2", paragraph("s2-p2", "有序条目二")),
          listItem("s2-i3", paragraph("s2-p3", "有序条目三")),
          listItem("s2-i4", paragraph("s2-p4", "有序条目四")),
          listItem("s2-i5", paragraph("s2-p5", "有序条目五")),
        ],
        1,
      );
      const s2Doc = await seedDocument({
        title: "S2 列表循环与点击重排验收",
        spaceId: spaceMainId,
        approve: false,
        body: kdoc(
          heading("s2-h1", 1, "列表循环与重排"),
          ol1,
          ul1,
          fiveItemsList,
        ),
      });

      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      await loginThroughUi(context, adminEmail);
      const { page, errors } = await newPage(context, "S2");
      await navigate(page, editorUrl(s2Doc.documentId));
      await waitEditor(page, "文档正文");

      // 1. 4 层有序列表与 4 层无序列表循环检验
      const readOlMarkers = async () =>
        page.evaluate(() =>
          Array.from(
            document.querySelectorAll(".ProseMirror .kdoc-ol-marker-btn"),
          ).map((btn) => btn.textContent?.trim()),
        );
      const initialMarkers = await readOlMarkers();
      assert.deepEqual(
        initialMarkers,
        ["1.", "a.", "i.", "1.", "1.", "2.", "3.", "4.", "5."],
        `unexpected initial OL markers: ${JSON.stringify(initialMarkers)}`,
      );

      const ulCycle = await page.evaluate(() => {
        const uls = Array.from(
          document.querySelectorAll(
            ".ProseMirror ul.kdoc-list:not(.kdoc-list-ordered)",
          ),
        );
        return uls.map((ul) => getComputedStyle(ul).listStyleType);
      });
      assert.deepEqual(
        ulCycle,
        ["disc", "circle", "square", "disc"],
        `unexpected 4-level UL cycle: ${JSON.stringify(ulCycle)}`,
      );

      // 2. 点击五项列表第 3 项（索引 6，即 "3."）-> Esc 焦点恢复
      const targetMarkerSelector = ".ProseMirror .kdoc-ol-marker-btn";
      await page.locator(targetMarkerSelector).nth(6).click();
      await page.locator(".kdoc-numbering-popover").waitFor({ timeout: 5000 });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(100);
      assert.equal(await page.locator(".kdoc-numbering-popover").count(), 0);
      const focusRestored = await page.evaluate(() => {
        const active = document.activeElement;
        const buttons = Array.from(
          document.querySelectorAll(".ProseMirror .kdoc-ol-marker-btn"),
        );
        return active === buttons[6];
      });
      assert.equal(
        focusRestored,
        true,
        "Esc must restore focus back to marker button",
      );

      // 3. 点击第 3 项 "3." -> 「开始新列表」 -> 验证后五项变为 1., 2., 1., 2., 3.
      await page.locator(targetMarkerSelector).nth(6).click();
      await page.locator('[data-numbering-action="restart"]').click();
      await page.waitForTimeout(120);
      assert.deepEqual(
        (await readOlMarkers()).slice(4),
        ["1.", "2.", "1.", "2.", "3."],
        "restartOrderedListAtItem must split into 1, 2, 1, 2, 3",
      );

      // 4. 点击第 3 项（现为 "1."） -> 验证「继续上一列表」出现 -> 修改编号值为 5 -> 5., 6., 7.
      await page.locator(targetMarkerSelector).nth(6).click();
      await page
        .locator('[data-numbering-action="continue"]')
        .waitFor({ timeout: 5000 });
      await page.locator("[data-numbering-input]").fill("5");
      assert.equal(
        await page.locator("[data-numbering-preview]").innerText(),
        "5.",
      );
      await page.locator("[data-numbering-submit]").click();
      await page.waitForTimeout(120);
      assert.deepEqual(
        (await readOlMarkers()).slice(4),
        ["1.", "2.", "5.", "6.", "7."],
        "custom number 5 must update sequence to 1, 2, 5, 6, 7",
      );

      // 5. 点击第 3 项（现为 "5."） -> 点击「继续上一列表」 -> 恢复 1., 2., 3., 4., 5.
      await page.locator(targetMarkerSelector).nth(6).click();
      await page.locator('[data-numbering-action="continue"]').click();
      await page.waitForTimeout(120);
      assert.deepEqual(
        (await readOlMarkers()).slice(4),
        ["1.", "2.", "3.", "4.", "5."],
        "continuePreviousOrderedList must merge back to 1, 2, 3, 4, 5",
      );

      // 6. Undo / Redo 校验：Meta+z 返回 1,2,5,6,7，再 Meta+z 返回 1,2,1,2,3，Meta+Shift+z 再返回
      await page.locator(".ProseMirror").click();
      await page.keyboard.press("Meta+z");
      await page.waitForTimeout(100);
      assert.deepEqual((await readOlMarkers()).slice(4), [
        "1.",
        "2.",
        "5.",
        "6.",
        "7.",
      ]);
      await page.keyboard.press("Meta+z");
      await page.waitForTimeout(100);
      assert.deepEqual((await readOlMarkers()).slice(4), [
        "1.",
        "2.",
        "1.",
        "2.",
        "3.",
      ]);
      await page.keyboard.press("Meta+Shift+z");
      await page.waitForTimeout(100);
      assert.deepEqual((await readOlMarkers()).slice(4), [
        "1.",
        "2.",
        "5.",
        "6.",
        "7.",
      ]);

      await saveDraftThroughUi(page);
      const savedS2 = await documentDraft(s2Doc.documentId);
      const olBlocks = savedS2.body.content.filter(
        (b) => b.type === "orderedList",
      );
      assert.equal(
        olBlocks.length,
        3,
        "persisted doc splits five-item list into two orderedLists",
      );
      assert.equal(
        olBlocks[2].attrs?.start,
        5,
        "second split orderedList keeps start=5",
      );

      // 7. 切换到只读预览态验证 CSS list-style-type 3 层循环
      await page.locator('[data-testid="editor-preview-toggle"]').click();
      await page
        .locator('[data-testid="preview-banner"]')
        .waitFor({ timeout: 10000 });
      const previewCycles = await page.evaluate(() => {
        const ols = Array.from(
          document.querySelectorAll(".ProseMirror ol.kdoc-list-ordered"),
        );
        const uls = Array.from(
          document.querySelectorAll(
            ".ProseMirror ul.kdoc-list:not(.kdoc-list-ordered)",
          ),
        );
        return {
          olFirstFour: ols
            .slice(0, 4)
            .map((el) => getComputedStyle(el).listStyleType),
          ulFirstFour: uls
            .slice(0, 4)
            .map((el) => getComputedStyle(el).listStyleType),
        };
      });
      assert.deepEqual(previewCycles.olFirstFour, [
        "decimal",
        "lower-alpha",
        "lower-roman",
        "decimal",
      ]);
      assert.deepEqual(previewCycles.ulFirstFour, [
        "disc",
        "circle",
        "square",
        "disc",
      ]);

      await shot(page, "s2-lists-preview");
      assert.deepEqual(errors, [], `S2 page errors: ${errors.join(" | ")}`);
      await context.close();

      entry.ulCycle = ulCycle;
      entry.previewCycles = previewCycles;
      run.listAndNumbering = entry;
    },
  );

  /* ======================================== S3: Heading 多级编号 & 共存 & TOC */

  await scene(
    {
      id: 3,
      title:
        "Heading 多级编号（1 / 1.1 / 1.1.1）、自定义起始值、与有序列表共存切换及编辑器/预览态/TOC 同步",
    },
    async (entry) => {
      const s3Doc = await seedDocument({
        title: "S3 标题多级编号验收",
        spaceId: spaceMainId,
        approve: false,
        body: kdoc(
          heading("s3-h1-1", 1, "系统总览"),
          heading("s3-h2-1", 2, "核心概念"),
          heading("s3-h2-2", 2, "快速接入"),
          heading("s3-h1-2", 1, "高级配置"),
          heading("s3-h2-3", 2, "集群拓扑"),
          heading("s3-h3-1", 3, "节点容灾"),
          heading("s3-h2-unnum", 2, "不参与编号附注"),
          orderedList(
            "s3-ol-convert",
            [
              listItem(
                "s3-ol-li",
                paragraph("s3-ol-p", "待转标题的有序列表项"),
              ),
            ],
            1,
          ),
        ),
      });

      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      await loginThroughUi(context, adminEmail);
      const { page, errors } = await newPage(context, "S3");
      await navigate(page, editorUrl(s3Doc.documentId));
      await waitEditor(page, "文档正文");

      // 1. 切换至传统模式验证 Heading 上点击「有序列表」开关启用标题编号（而非降级为列表）
      await page.locator('[data-testid="editor-variant-toggle"]').click();
      await page
        .locator('[data-testid="editor-variant-option-classic"]')
        .click();
      await page
        .locator('[data-classic-action="orderedList"]')
        .waitFor({ timeout: 10000 });

      const headingIdsToEnable = [
        "s3-h1-1",
        "s3-h2-1",
        "s3-h2-2",
        "s3-h1-2",
        "s3-h2-3",
        "s3-h3-1",
      ];
      for (const hid of headingIdsToEnable) {
        await page.locator(`[data-block-id="${hid}"]`).click();
        await page.waitForTimeout(60);
        await page.locator('[data-classic-action="orderedList"]').click();
        await page.waitForTimeout(60);
      }

      const readHeadingNumbers = async () =>
        page.evaluate(() =>
          Array.from(
            document.querySelectorAll(".ProseMirror .kdoc-heading-number-btn"),
          ).map((b) => b.textContent?.trim()),
        );
      assert.deepEqual(
        await readHeadingNumbers(),
        ["1", "1.1", "1.2", "2", "2.1", "2.1.1"],
        "six numbered headings must output 1, 1.1, 1.2, 2, 2.1, 2.1.1",
      );
      assert.equal(
        await page
          .locator('[data-block-id="s3-h2-unnum"] .kdoc-heading-number-btn')
          .count(),
        0,
        "unnumbered heading must have no heading number button",
      );

      // 2. 共存验证：在单项有序列表项行首输入 `# ` -> 转为带 numbering=true 的 heading
      const olPara = page.locator('[data-block-id="s3-ol-p"]');
      await olPara.click();
      await page.keyboard.press("Home");
      await page.keyboard.type("# ", { delay: 20 });
      await page.waitForTimeout(150);
      const afterConvertNums = await readHeadingNumbers();
      assert.deepEqual(
        afterConvertNums,
        ["1", "1.1", "1.2", "2", "2.1", "2.1.1", "3"],
        "typing '# ' inside orderedList item converts to numbered H1 ('3')",
      );
      // 撤销回普通有序列表，保持 6 个目标标题干净展示
      await page.keyboard.press("Meta+z");
      await page.waitForTimeout(100);
      await page.keyboard.press("Meta+z");
      await page.waitForTimeout(100);

      // 切回块式模式以对齐后续 TOC 与块交互
      await page.locator('[data-testid="editor-variant-toggle"]').click();
      await page.locator('[data-testid="editor-variant-option-block"]').click();
      await page.waitForTimeout(150);

      // 3. 点击第 2 个 H1（"2"） -> Esc 焦点恢复 -> 再点击改自定义起始值 4 -> 验证下游联动 4 / 4.1 / 4.1.1
      await page
        .locator(".ProseMirror .kdoc-heading-number-btn")
        .nth(3)
        .click();
      await page.locator(".kdoc-numbering-popover").waitFor({ timeout: 5000 });
      await page.keyboard.press("Escape");
      const headingFocusRestored = await page.evaluate(() => {
        const btns = document.querySelectorAll(
          ".ProseMirror .kdoc-heading-number-btn",
        );
        return document.activeElement === btns[3];
      });
      assert.equal(
        headingFocusRestored,
        true,
        "Esc restores focus to heading number button",
      );

      await page
        .locator(".ProseMirror .kdoc-heading-number-btn")
        .nth(3)
        .click();
      await page.locator("[data-numbering-input]").fill("4");
      assert.equal(
        await page.locator("[data-numbering-preview]").innerText(),
        "4",
      );
      await page.locator("[data-numbering-submit]").click();
      await page.waitForTimeout(120);
      assert.deepEqual(await readHeadingNumbers(), [
        "1",
        "1.1",
        "1.2",
        "4",
        "4.1",
        "4.1.1",
      ]);

      // 验证「恢复自动续编」按钮可用并恢复为 2 / 2.1 / 2.1.1，随后设回 4 并保存
      await page
        .locator(".ProseMirror .kdoc-heading-number-btn")
        .nth(3)
        .click();
      await page.locator('[data-numbering-action="auto"]').click();
      await page.waitForTimeout(100);
      assert.deepEqual(await readHeadingNumbers(), [
        "1",
        "1.1",
        "1.2",
        "2",
        "2.1",
        "2.1.1",
      ]);
      await page
        .locator(".ProseMirror .kdoc-heading-number-btn")
        .nth(3)
        .click();
      await page.locator("[data-numbering-input]").fill("4");
      await page.locator("[data-numbering-submit]").click();
      await page.waitForTimeout(100);

      await saveDraftThroughUi(page);

      // 4. 展开编辑态 TOC 并校验全部序号与预览态一致
      await page.locator('[data-testid="editor-toc-toggle"]').click();
      await page.locator(".editor-toc-panel").waitFor({ timeout: 5000 });
      const readTocEntries = async () =>
        page.evaluate(() =>
          Array.from(document.querySelectorAll("[data-toc-item]")).map(
            (el) => ({
              text:
                el.querySelector(".editor-toc-text")?.textContent?.trim() ?? "",
              number:
                el.querySelector(".editor-toc-number")?.textContent?.trim() ??
                null,
            }),
          ),
        );
      const editToc = await readTocEntries();
      assert.deepEqual(editToc, [
        { text: "系统总览", number: "1" },
        { text: "核心概念", number: "1.1" },
        { text: "快速接入", number: "1.2" },
        { text: "高级配置", number: "4" },
        { text: "集群拓扑", number: "4.1" },
        { text: "节点容灾", number: "4.1.1" },
        { text: "不参与编号附注", number: null },
      ]);

      await page.locator('[data-testid="editor-preview-toggle"]').click();
      await page
        .locator('[data-testid="preview-banner"]')
        .waitFor({ timeout: 10000 });
      assert.deepEqual(await readHeadingNumbers(), [
        "1",
        "1.1",
        "1.2",
        "4",
        "4.1",
        "4.1.1",
      ]);
      if ((await page.locator(".editor-toc-panel").count()) === 0) {
        await page.locator('[data-testid="editor-toc-toggle"]').click();
        await page.locator(".editor-toc-panel").waitFor({ timeout: 5000 });
      }
      assert.deepEqual(await readTocEntries(), editToc);

      await shot(page, "s3-heading-numbering-toc");
      assert.deepEqual(errors, [], `S3 page errors: ${errors.join(" | ")}`);
      await context.close();

      entry.editToc = editToc;
      run.headingNumbering = entry;
    },
  );

  /* ======================================== S4: 分栏块交互/拖拽/解包/嵌套拦截 */

  await scene(
    {
      id: 4,
      title:
        "分栏块（2～6 栏、并排双表/三图、增删栏与删剩 1 栏解包、拖拽调宽、嵌套拦截与写时 422）",
    },
    async (entry) => {
      // 1. 服务端写时校验 422 矩阵
      const s4InvalidBase = await seedDocument({
        title: "S4 分栏写时校验基准",
        spaceId: spaceMainId,
        approve: false,
        body: kdoc(paragraph("s4-inv-p", "初始段落")),
      });
      const simpleTable = (pfx) => ({
        type: "table",
        id: `${pfx}-tbl`,
        content: [
          row(`${pfx}-r1`, cell(`${pfx}-c1`, paragraph(`${pfx}-p1`, "cell"))),
        ],
      });
      const invalidColumnsDocs = {
        nested_columns: kdoc(
          columnsNode("inv-c-outer", [
            columnNode("inv-c-o1", [
              columnsNode("inv-c-inner", [
                columnNode("inv-c-i1", [paragraph("inv-c-ip1", "x")]),
                columnNode("inv-c-i2", [paragraph("inv-c-ip2", "y")]),
              ]),
            ]),
            columnNode("inv-c-o2", [paragraph("inv-c-op2", "z")]),
          ]),
        ),
        columns_in_table: kdoc({
          type: "table",
          id: "inv-ct-tbl",
          content: [
            row(
              "inv-ct-r1",
              cell(
                "inv-ct-c1",
                columnsNode("inv-ct-cols", [
                  columnNode("inv-ct-k1", [paragraph("inv-ct-kp1", "a")]),
                  columnNode("inv-ct-k2", [paragraph("inv-ct-kp2", "b")]),
                ]),
              ),
            ),
          ],
        }),
        columns_min_1: kdoc(
          columnsNode("inv-c1", [
            columnNode("inv-c1-k1", [paragraph("inv-c1-p1", "only one")]),
          ]),
        ),
        columns_max_7: kdoc(
          columnsNode(
            "inv-c7",
            Array.from({ length: 7 }, (_, i) =>
              columnNode(`inv-c7-k${i}`, [
                paragraph(`inv-c7-p${i}`, `col ${i}`),
              ]),
            ),
          ),
        ),
        columns_depth_4: kdoc({
          type: "details",
          id: "inv-d1",
          attrs: { summary: "L1" },
          content: [
            {
              type: "tabs",
              id: "inv-d2",
              content: [
                {
                  type: "tab",
                  id: "inv-d2t",
                  attrs: { label: "T" },
                  content: [
                    {
                      type: "callout",
                      id: "inv-d3",
                      attrs: { kind: "info" },
                      content: [
                        columnsNode("inv-d4", [
                          columnNode("inv-d4-k1", [
                            paragraph("inv-d4-p1", "L4"),
                          ]),
                          columnNode("inv-d4-k2", [
                            paragraph("inv-d4-p2", "L4b"),
                          ]),
                        ]),
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }),
      };

      const rejected = {};
      for (const [caseName, body] of Object.entries(invalidColumnsDocs)) {
        const res = await api(
          adminCookie,
          "PUT",
          `/documents/${s4InvalidBase.documentId}/draft?locale=zh-CN`,
          {
            expectedApprovedRevision: null,
            title: "S4 分栏写时校验基准",
            audience: "Internal",
            body,
          },
          { "If-Match": s4InvalidBase.draft.etag },
        );
        assert.equal(
          res.status,
          422,
          `${caseName} must return 422, got ${res.status}: ${res.raw.slice(0, 400)}`,
        );
        rejected[caseName] = res.status;
      }

      // 2. 真实浏览器分栏布局、并排双表/三图、增删栏、拖拽调宽、解包与嵌套拦截
      const s4Doc = await seedDocument({
        title: "S4 分栏交互与嵌套验收",
        spaceId: spaceMainId,
        approve: false,
        body: kdoc(
          heading("s4-h1", 1, "分栏并排验证"),
          columnsNode("s4-cols-tables", [
            columnNode("s4-ct1", [simpleTable("s4-t1")]),
            columnNode("s4-ct2", [simpleTable("s4-t2")]),
          ]),
          columnsNode(
            "s4-cols-images",
            assetIds.map((assetId, idx) =>
              columnNode(`s4-ci-${idx}`, [
                {
                  type: "image",
                  id: `s4-img-${idx}`,
                  attrs: { assetId, altText: `三栏图 ${idx + 1}`, width: 280 },
                },
              ]),
            ),
          ),
          columnsNode("s4-cols-sandbox", [
            columnNode("s4-sb-1", [paragraph("s4-sb-p1", "沙盒第一栏内容")]),
            columnNode("s4-sb-2", [paragraph("s4-sb-p2", "沙盒第二栏内容")]),
          ]),
          simpleTable("s4-plain"),
        ),
      });

      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      await loginThroughUi(context, adminEmail);
      const { page, errors } = await newPage(context, "S4");
      await navigate(page, editorUrl(s4Doc.documentId));
      await waitEditor(page, "文档正文");

      // 验证并排双表与三图在同一水平行展示
      const layoutMetrics = await page.evaluate(() => {
        const measureCols = (selector) => {
          const wrap = document.querySelector(selector);
          const cols = Array.from(
            wrap.querySelectorAll(":scope > .kdoc-columns > .kdoc-column"),
          );
          return cols.map((c) => {
            const r = c.getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, width: r.width };
          });
        };
        const imgs = Array.from(
          document.querySelectorAll(
            '[data-block-id="s4-cols-images"] img.image-block-img',
          ),
        ).map((img) => ({
          complete: img.complete,
          naturalWidth: img.naturalWidth,
        }));
        return {
          tablesCols: measureCols('[data-block-id="s4-cols-tables"]'),
          imagesCols: measureCols('[data-block-id="s4-cols-images"]'),
          imgs,
        };
      });
      assert.equal(layoutMetrics.tablesCols.length, 2);
      assert.ok(
        layoutMetrics.tablesCols[1].left >
          layoutMetrics.tablesCols[0].right - 2,
        `two tables must render side-by-side: ${JSON.stringify(layoutMetrics.tablesCols)}`,
      );
      assert.equal(layoutMetrics.imagesCols.length, 3);
      assert.ok(
        layoutMetrics.imagesCols[1].left >
          layoutMetrics.imagesCols[0].right - 2 &&
          layoutMetrics.imagesCols[2].left >
            layoutMetrics.imagesCols[1].right - 2,
        `three images must render side-by-side: ${JSON.stringify(layoutMetrics.imagesCols)}`,
      );
      for (const im of layoutMetrics.imgs) {
        assert.ok(
          im.complete && im.naturalWidth > 0,
          `image must load in column: ${JSON.stringify(im)}`,
        );
      }

      // 聚焦沙盒分栏 -> ColumnPopToolbar 出现 -> 增至 6 栏上限 -> 删回 2 栏
      const sandboxWrap = page.locator('[data-block-id="s4-cols-sandbox"]');
      await sandboxWrap.locator('[data-block-id="s4-sb-p1"]').click();
      const popToolbar = page.locator('[data-testid="column-pop-toolbar"]');
      await popToolbar.waitFor({ timeout: 5000 });

      for (let count = 2; count < 6; count += 1) {
        await popToolbar
          .getByRole("button", { name: "右侧加栏", exact: true })
          .click();
        await page.waitForTimeout(80);
      }
      assert.equal(
        await sandboxWrap.getAttribute("data-columns-count"),
        "6",
        "columns expanded to 6",
      );
      assert.equal(
        await popToolbar
          .getByRole("button", { name: "右侧加栏", exact: true })
          .isDisabled(),
        true,
      );
      assert.equal(
        await popToolbar
          .getByRole("button", { name: "左侧加栏", exact: true })
          .isDisabled(),
        true,
      );

      await sandboxWrap
        .locator(".kdoc-column")
        .nth(1)
        .locator("p")
        .first()
        .click();
      await page.waitForTimeout(80);
      for (let count = 6; count > 2; count -= 1) {
        await popToolbar
          .getByRole("button", { name: "删除当前栏", exact: true })
          .click();
        await page.waitForTimeout(80);
      }
      assert.equal(
        await sandboxWrap.getAttribute("data-columns-count"),
        "2",
        "columns reduced back to 2",
      );

      // 鼠标拖拽分隔线调宽
      const resizer = sandboxWrap.locator(".kdoc-columns-resizer").first();
      const resBox = await resizer.boundingBox();
      assert.ok(resBox, "columns resizer bounding box present");
      const startX = resBox.x + resBox.width / 2;
      const startY = resBox.y + resBox.height / 2;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX + 80, startY, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(150);

      const draggedTemplate = await sandboxWrap.evaluate((el) =>
        el.style.getPropertyValue("--kdoc-cols-template"),
      );
      assert.match(
        draggedTemplate,
        /minmax\(0,\s*\d+fr\)\s+minmax\(0,\s*\d+fr\)/,
        `drag resize must commit fr weights, got ${draggedTemplate}`,
      );
      assert.notEqual(
        draggedTemplate.replace(/\s+/g, " ").trim(),
        "minmax(0, 50fr) minmax(0, 50fr)",
        "drag resize changed column weights from 50/50",
      );

      // 预设 1:2 与等宽
      await popToolbar
        .getByRole("button", { name: "1:2", exact: true })
        .click();
      await page.waitForTimeout(80);
      assert.match(
        await sandboxWrap.evaluate((el) =>
          el.style.getPropertyValue("--kdoc-cols-template"),
        ),
        /33fr[\s\S]*67fr/,
      );
      await popToolbar
        .getByRole("button", { name: "等宽", exact: true })
        .click();
      await page.waitForTimeout(80);

      // 2 栏状态下点击「删除当前栏」 -> 解包为普通段落 -> Meta+z 恢复
      await sandboxWrap.locator('[data-block-id="s4-sb-p1"]').click();
      await popToolbar
        .getByRole("button", { name: "删除当前栏", exact: true })
        .click();
      await page.waitForTimeout(150);
      assert.equal(
        await page.locator('[data-block-id="s4-cols-sandbox"]').count(),
        0,
        "deleting 2nd-to-last column unwraps columns container",
      );
      assert.ok(
        (await page.locator(".ProseMirror").innerText()).includes(
          "沙盒第二栏内容",
        ),
        "remaining column content stays in document after unwrap",
      );
      await page.keyboard.press("Meta+z");
      await page.waitForTimeout(150);
      assert.equal(
        await page.locator('[data-block-id="s4-cols-sandbox"]').count(),
        1,
        "Meta+z restores unwrapped 2-column block",
      );

      // 嵌套拦截：列内粘贴嵌套 columns HTML 自动展平（0 nested .kdoc-columns）；表格单元格与分栏内均禁用分栏插入
      await page.locator('[data-block-id="s4-sb-p1"]').click();
      await page.evaluate(() => {
        const el = document.querySelector(".ProseMirror");
        const dt = new DataTransfer();
        dt.setData(
          "text/html",
          '<div class="kdoc-columns" data-columns-count="2"><div class="kdoc-column"><p>PASTED_COL_1</p></div><div class="kdoc-column"><p>PASTED_COL_2</p></div></div>',
        );
        dt.setData("text/plain", "PASTED_COL_1 PASTED_COL_2");
        el.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData: dt,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await page.waitForTimeout(200);
      assert.equal(
        await page.locator(".ProseMirror .kdoc-columns .kdoc-columns").count(),
        0,
        "nested columns paste must be flattened",
      );
      assert.ok(
        (await sandboxWrap.innerText()).includes("PASTED_COL_1"),
        "flattened paste inside column keeps text",
      );

      // 切换传统模式校验在分栏与表格单元格内「分栏布局」插入按钮被禁用
      await page.locator('[data-testid="editor-variant-toggle"]').click();
      await page
        .locator('[data-testid="editor-variant-option-classic"]')
        .click();
      await page.waitForTimeout(150);

      await sandboxWrap.locator("p").first().click();
      await page
        .locator('[data-testid="classic-insert-components-trigger"]')
        .click();
      const colInColGate = await page
        .locator('[data-classic-insert-kind="columns"]')
        .evaluate((el) => ({ disabled: el.disabled, title: el.title }));
      assert.equal(
        colInColGate.disabled,
        true,
        "columns insert disabled inside column",
      );
      await page.keyboard.press("Escape");

      await page.locator('[data-block-id="s4-plain-tbl"] td').first().click();
      await page
        .locator('[data-testid="classic-insert-components-trigger"]')
        .click();
      const colInTblGate = await page
        .locator('[data-classic-insert-kind="columns"]')
        .evaluate((el) => ({ disabled: el.disabled, title: el.title }));
      assert.equal(
        colInTblGate.disabled,
        true,
        "columns insert disabled inside table cell",
      );
      await page.keyboard.press("Escape");

      await page.locator('[data-testid="editor-variant-toggle"]').click();
      await page.locator('[data-testid="editor-variant-option-block"]').click();

      await saveDraftThroughUi(page);
      await shot(page, "s4-columns-editor");
      assert.deepEqual(errors, [], `S4 page errors: ${errors.join(" | ")}`);
      await context.close();

      entry.rejected422 = rejected;
      entry.draggedTemplate = draggedTemplate;
      entry.gates = { colInColGate, colInTblGate };
      run.columnsLayout = entry;
    },
  );

  /* ======================================== S5: 站点发布激活 & 双端响应/明暗/axe */

  let showcaseSiteDoc;
  let showcaseSiteUrl;

  await scene(
    {
      id: 5,
      title:
        "Publication V3 发布激活、Site-Renderer（1440/390 × 明暗 + 单列折行 + TOC 同步）与 Admin-Web 双主题/axe 0",
    },
    async (entry) => {
      const showcaseBody = buildShowcaseKDoc({
        assetIds,
        headingStartSecondH1: 4,
        colLeftWidth: 40,
        colRightWidth: 60,
      });
      showcaseSiteDoc = await seedDocument({
        title: "P2-E31 全能力综合展示",
        spaceId: spaceSiteId,
        audience: "Public",
        body: showcaseBody,
        approve: true,
      });

      const createdSite = await ok(
        adminCookie,
        "POST",
        `/projects/${projectId}/sites`,
        {
          name: "P2-E31 联合验收公开站点",
          template: "help-center",
          ownerUserId: adminUserId,
        },
      );
      const siteId = createdSite.body.siteId;
      const readSite = await ok(adminCookie, "GET", `/sites/${siteId}`);
      const siteDraft = readSite.body.draft;
      siteDraft.enabledLocales = ["zh-CN"];
      siteDraft.missingLocalePolicy = "hide";
      siteDraft.accessMode = "public";
      await ok(adminCookie, "PUT", `/sites/${siteId}/draft`, siteDraft, {
        "If-Match": readSite.etag,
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
              label: "发布站点空间",
              spaceId: spaceSiteId,
              rootNodeId: null,
            },
          ],
        },
        { "If-Match": sources.etag },
      );

      const snap = await ok(
        adminCookie,
        "POST",
        `/sites/${siteId}/publications`,
        {},
      );
      const pubId = snap.body.publicationId;
      const bld = await ok(
        adminCookie,
        "POST",
        `/sites/${siteId}/publications/${pubId}/builds`,
        { retryOf: null },
      );
      const buildId = bld.body.buildId;
      await waitFor(
        `site build ${buildId}`,
        async () => {
          const det = await ok(
            adminCookie,
            "GET",
            `/sites/${siteId}/builds/${buildId}`,
          );
          if (det.body.state === "failed") {
            throw new Error(JSON.stringify(det.body));
          }
          return det.body.state === "succeeded" ? det.body : null;
        },
        300000,
        400,
      );
      const cmp = await ok(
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
          comparisonToken: cmp.body.comparisonToken,
        },
      );
      const siteAfter = await ok(adminCookie, "GET", `/sites/${siteId}`);
      const pubRes = await ok(
        undefined,
        "GET",
        `/public/sites/${siteId}/publication`,
      );
      const pubDoc = pubRes.body.manifest.documents.find(
        (d) => d.documentId === showcaseSiteDoc.documentId,
      );
      assert.ok(pubDoc, "publication manifest contains showcase document");
      showcaseSiteUrl = `${rendererBase}/s/${siteAfter.body.slug}${pubDoc.route}`;

      await waitFor(
        "site-renderer serves showcase doc",
        async () => (await fetch(showcaseSiteUrl)).status === 200,
        90000,
        300,
      );

      // 1. Site-Renderer 4 组合矩阵：1440×900 / 390×844 × light / dark
      for (const vp of [
        { name: "desktop-1440", width: 1440, height: 900 },
        { name: "mobile-390", width: 390, height: 844 },
      ]) {
        for (const mode of ["light", "dark"]) {
          const context = await browser.newContext({
            viewport: { width: vp.width, height: vp.height },
          });
          await context.addInitScript(
            ({ prefix, colorMode }) => {
              try {
                window.localStorage.setItem(
                  `docfabric:reader:color-mode:${prefix}`,
                  colorMode,
                );
              } catch {
                /* ignore */
              }
            },
            { prefix: `/s/${siteAfter.body.slug}`, colorMode: mode },
          );
          const { page, errors } = await newPage(
            context,
            `S5-reader-${vp.name}-${mode}`,
          );
          await navigate(page, showcaseSiteUrl);
          await page.locator(".kdoc-body").waitFor({ timeout: 20000 });
          await settleAnimations(page);

          const metrics = await page.evaluate(() => {
            const modeAttr = document.documentElement.getAttribute("data-mode");
            const overflowPx =
              document.documentElement.scrollWidth -
              document.documentElement.clientWidth;
            const tableCols = Array.from(
              document.querySelectorAll(
                '[data-block-id="sc-cols-tables"] .kdoc-column',
              ),
            ).map((el) => el.getBoundingClientRect());
            const imgCols = Array.from(
              document.querySelectorAll(
                '[data-block-id="sc-cols-images"] .kdoc-column',
              ),
            ).map((el) => el.getBoundingClientRect());
            const imgsOk = Array.from(
              document.querySelectorAll(
                '[data-block-id="sc-cols-images"] img.kdoc-image-img',
              ),
            ).every((im) => im.complete && im.naturalWidth > 0);
            const headingNumbers = Array.from(
              document.querySelectorAll(".kdoc-body .kdoc-heading-number"),
            ).map((s) => s.textContent?.trim());
            const tocNumbers = Array.from(
              document.querySelectorAll(
                "aside.sidebar-right.toc-aside .toc-list .toc-number",
              ),
            ).map((s) => s.textContent?.trim());
            const olStyles = Array.from(
              document.querySelectorAll(".kdoc-body ol.kdoc-list-ordered"),
            )
              .slice(0, 4)
              .map((el) => getComputedStyle(el).listStyleType);
            const ulStyles = Array.from(
              document.querySelectorAll(
                ".kdoc-body ul.kdoc-list:not(.kdoc-list-ordered)",
              ),
            )
              .slice(0, 4)
              .map((el) => getComputedStyle(el).listStyleType);
            return {
              modeAttr,
              overflowPx,
              tableCols: tableCols.map((r) => ({
                left: r.left,
                right: r.right,
                top: r.top,
                bottom: r.bottom,
              })),
              imgCols: imgCols.map((r) => ({
                left: r.left,
                right: r.right,
                top: r.top,
                bottom: r.bottom,
              })),
              imgsOk,
              headingNumbers,
              tocNumbers,
              olStyles,
              ulStyles,
            };
          });

          assert.equal(metrics.modeAttr, mode);
          assert.equal(
            metrics.overflowPx,
            0,
            `site-renderer ${vp.name} ${mode} overflowPx=${metrics.overflowPx}`,
          );
          assert.equal(metrics.imgsOk, true, "all 3 column images loaded");
          assert.deepEqual(metrics.olStyles, [
            "decimal",
            "lower-alpha",
            "lower-roman",
            "decimal",
          ]);
          assert.deepEqual(metrics.ulStyles, [
            "disc",
            "circle",
            "square",
            "disc",
          ]);
          assert.deepEqual(
            metrics.headingNumbers,
            ["1", "1.1", "1.2", "4", "4.1", "4.1.1", "4.1.2"],
            "reader heading numbers must match author numbers (including inside column H3 -> 4.1.1)",
          );
          assert.deepEqual(
            metrics.tocNumbers,
            ["1.1", "1.2", "4.1", "4.1.1", "4.1.2"],
            "reader aside TOC (H2-H4) must match body heading numbers",
          );

          if (vp.name === "desktop-1440") {
            assert.ok(
              metrics.tableCols[1].left > metrics.tableCols[0].right - 2,
              `desktop reader 2-col tables side-by-side: ${JSON.stringify(metrics.tableCols)}`,
            );
            assert.ok(
              metrics.imgCols[1].left > metrics.imgCols[0].right - 2 &&
                metrics.imgCols[2].left > metrics.imgCols[1].right - 2,
              `desktop reader 3-col images side-by-side: ${JSON.stringify(metrics.imgCols)}`,
            );
          } else {
            assert.ok(
              metrics.tableCols[1].top >= metrics.tableCols[0].bottom - 2,
              `mobile 390px reader 2-col tables must stack in single column: ${JSON.stringify(metrics.tableCols)}`,
            );
            assert.ok(
              metrics.imgCols[1].top >= metrics.imgCols[0].bottom - 2 &&
                metrics.imgCols[2].top >= metrics.imgCols[1].bottom - 2,
              `mobile 390px reader 3-col images must stack in single column: ${JSON.stringify(metrics.imgCols)}`,
            );
          }

          const axe = await axeZero(page, `site-renderer ${vp.name} ${mode}`);
          assert.deepEqual(errors, [], `reader errors: ${errors.join(" | ")}`);
          await shot(page, `s5-reader-${vp.name}-${mode}`);
          run.siteMatrix.push({
            viewport: vp.name,
            mode,
            overflowPx: metrics.overflowPx,
            axeCritical: axe.critical,
            axeSerious: axe.serious,
          });
          await context.close();
        }
      }

      // 2. Admin-Web 编辑器 4 组合矩阵（1440×900 & 390×844 × pine 浅色 & midnight 深色）
      for (const vp of [
        { name: "1440x900", width: 1440, height: 900 },
        { name: "390x844", width: 390, height: 844 },
      ]) {
        for (const theme of [
          { id: "pine", mode: "light" },
          { id: "midnight", mode: "dark" },
        ]) {
          const context = await browser.newContext({
            viewport: { width: vp.width, height: vp.height },
          });
          await context.addInitScript((id) => {
            try {
              window.localStorage.setItem("docfabric:console-theme", id);
            } catch {
              /* ignore */
            }
          }, theme.id);
          await loginThroughUi(context, adminEmail);
          const { page, errors } = await newPage(
            context,
            `S5-admin-${vp.name}-${theme.mode}`,
          );
          await navigate(
            page,
            editorUrl(showcaseSiteDoc.documentId, spaceSiteId),
          );
          await waitEditor(page, "文档正文");
          await settleAnimations(page);
          const ov = await overflowMetrics(page);
          assert.equal(
            ov.documentOverflowPx,
            0,
            `admin-web ${vp.name} ${theme.mode} overflow=${ov.documentOverflowPx}`,
          );
          const axe = await axeZero(
            page,
            `admin-web ${vp.name} ${theme.mode}`,
            ".editor-page",
          );
          assert.deepEqual(
            errors,
            [],
            `admin-web ${vp.name} ${theme.mode} errors: ${errors.join(" | ")}`,
          );
          await shot(page, `s5-admin-${vp.name}-${theme.mode}`);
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

      entry.showcaseUrl = showcaseSiteUrl;
      entry.siteCombinations = run.siteMatrix.length;
      entry.adminCombinations = run.adminResponsiveMatrix.length;
    },
  );

  /* ======================================== S6: KDoc Diff 对比分栏与标题编号 */

  await scene(
    {
      id: 6,
      title:
        "KDoc Diff 对比分栏与标题编号变更（融合/并排/源码三视图 + 明暗双主题 + axe 0）",
    },
    async (entry) => {
      const baseBody = buildShowcaseKDoc({
        assetIds,
        headingStartSecondH1: 4,
        colLeftWidth: 40,
        colRightWidth: 60,
        rightColCellNote: "修订前右栏单元格",
      });
      const diffDoc = await seedDocument({
        title: "S6 分栏与编号 Diff 对比文档",
        spaceId: spaceMainId,
        audience: "Internal",
        body: baseBody,
        approve: true,
      });

      const nextBody = buildShowcaseKDoc({
        assetIds,
        headingStartSecondH1: 6,
        colLeftWidth: 33,
        colRightWidth: 67,
        rightColCellNote: "修订后右栏单元格（已调整宽幅 33/67）",
      });
      // 把原本不编号的 sc-h2-unnum 开启编号
      const unnumNode = nextBody.content.find((b) => b.id === "sc-h2-unnum");
      unnumNode.attrs = { level: 2, numbering: true };

      await saveDocumentDraft(
        diffDoc.documentId,
        nextBody,
        diffDoc.draft.title,
      );
      const rev2 = await freezeRevision(diffDoc.documentId, "zh-CN");
      await editorialAction(diffDoc.documentId, "submit", rev2, "zh-CN");

      const reviewUrl = adminHash(
        `/projects/${projectId}/spaces/${spaceMainId}/docs/${diffDoc.documentId}/review?locale=zh-CN`,
      );

      for (const theme of [
        { id: "pine", mode: "light" },
        { id: "midnight", mode: "dark" },
      ]) {
        const context = await browser.newContext({
          viewport: { width: 1440, height: 900 },
        });
        await context.addInitScript((id) => {
          try {
            window.localStorage.setItem("docfabric:console-theme", id);
          } catch {
            /* ignore */
          }
        }, theme.id);
        await loginThroughUi(context, reviewerEmail);
        const { page, errors } = await newPage(context, `S6-${theme.mode}`);
        await navigate(page, reviewUrl);
        await page.locator("[data-kdoc-diff]").waitFor({ timeout: 30000 });
        await settleAnimations(page);

        // 1. Unified 视图验证标题编号与分栏差异元素
        const unifiedMetrics = await page.evaluate(() => ({
          numCount: document.querySelectorAll(
            "[data-kdoc-diff] .kdoc-heading-number",
          ).length,
          colsCount: document.querySelectorAll(
            "[data-kdoc-diff] .kdoc-diff-columns",
          ).length,
          text: document.querySelector("[data-kdoc-diff]")?.textContent ?? "",
        }));
        assert.ok(
          unifiedMetrics.numCount >= 1,
          "Diff unified view renders .kdoc-heading-number",
        );
        assert.ok(
          unifiedMetrics.colsCount >= 1,
          "Diff unified view renders .kdoc-diff-columns",
        );
        assert.ok(
          unifiedMetrics.text.includes("已调整宽幅 33/67") &&
            unifiedMetrics.text.includes("栏宽：40% → 33%") &&
            unifiedMetrics.text.includes("栏宽：60% → 67%"),
          "Diff renders modified column width badges and modified cell text",
        );

        // 2. Split 并排视图
        await page.locator('[data-diff-view-tab="split"]').click();
        await page.waitForTimeout(150);
        assert.ok(
          (await page.locator("[data-kdoc-diff] .kdoc-diff-columns").count()) >=
            1,
          "Diff split view renders .kdoc-diff-columns",
        );

        // 3. Source 源码 Markdown Diff 视图
        await page.locator('[data-diff-view-tab="source"]').click();
        await page.waitForTimeout(150);
        const sourceText = await page.locator("[data-kdoc-diff]").innerText();
        assert.ok(
          sourceText.includes("<!-- numbering=true") &&
            sourceText.includes(":::columns"),
          `Diff source view must render heading numbering metadata & :::columns syntax, got:\n${sourceText.slice(0, 600)}`,
        );

        const ov = await overflowMetrics(page);
        assert.equal(ov.documentOverflowPx, 0);
        const axe = await axeZero(page, `S6 review diff ${theme.mode}`);
        assert.deepEqual(errors, [], `S6 errors: ${errors.join(" | ")}`);
        await shot(page, `s6-diff-${theme.mode}`);
        run.diffMatrix.push({
          theme: theme.id,
          mode: theme.mode,
          overflowPx: ov.documentOverflowPx,
          axeCritical: axe.critical,
          axeSerious: axe.serious,
        });
        await context.close();
      }
      entry.reviewDocId = diffDoc.documentId;
      entry.reviewRevision = rev2;
    },
  );

  /* ======================================== S7: 四格式导出 & MD ZIP 往返 */

  await scene(
    {
      id: 7,
      title:
        "四格式导出实测（DOCX / Markdown ZIP + 往返导入零 422 / EPUB / 离线 Typst PDF）",
    },
    async (entry) => {
      // 7a. 单篇 DOCX
      const docxRes = await ok(
        adminCookie,
        "POST",
        `/documents/${showcaseSiteDoc.documentId}/export`,
        {
          format: "docx",
          locale: "zh-CN",
          source: "approved",
          revision: null,
        },
      );
      const docxAudit = inspectDocxOoxmlInvariants(docxRes.buffer);
      const docXml = unzipText(docxRes.buffer, "word/document.xml");
      const numXml = unzipText(docxRes.buffer, "word/numbering.xml");
      assert.ok(
        docXml.includes(`>1 </w:t>`) && docXml.includes(`>4.1.1 </w:t>`),
        "DOCX includes multi-level heading numbers",
      );
      for (const bullet of [`w:val="●"`, `w:val="○"`, `w:val="■"`]) {
        assert.ok(
          numXml.includes(bullet),
          `DOCX numbering.xml includes ${bullet}`,
        );
      }
      for (const ord of [
        `w:val="decimal"`,
        `w:val="lowerLetter"`,
        `w:val="lowerRoman"`,
        `<w:startOverride w:val="5"/>`,
      ]) {
        assert.ok(numXml.includes(ord), `DOCX numbering.xml includes ${ord}`);
      }
      assert.ok(
        docXml.includes(`<w:tblLayout w:type="fixed"/>`),
        "DOCX exports fixed layout table for columns",
      );

      // 7b. 整 Space Markdown ZIP -> 核对容器语法并往返导入新 Space（零 422）
      const mdZipJob = await ok(
        adminCookie,
        "POST",
        `/spaces/${spaceSiteId}/export-jobs`,
        {
          format: "markdown_zip",
          locale: "zh-CN",
          contentMode: "approved",
          rootNodeId: null,
          pdfOptions: null,
        },
      );
      const mdZipDone = await pollJob(adminCookie, mdZipJob.body.jobId, 300000);
      assert.equal(mdZipDone.status, "succeeded", JSON.stringify(mdZipDone));
      const mdZipArt = await ok(
        adminCookie,
        "GET",
        `/transfer-jobs/${mdZipDone.jobId}/artifact`,
      );
      const mdEntries = readZipEntries(mdZipArt.buffer);
      const mdFile = [...mdEntries.entries()].find(([n]) => n.endsWith(".md"));
      assert.ok(mdFile, "Space MD ZIP contains .md file");
      const mdContent = mdFile[1].bytes.toString("utf8");
      for (const needle of [
        `<!-- docfabric:heading {"numbering":true} -->`,
        `<!-- docfabric:heading {"numbering":true,"numberingStart":4} -->`,
        `:::columns{gap=16}`,
        `:::column{width=40}`,
        `5. 步骤三从五起始`,
      ]) {
        assert.ok(mdContent.includes(needle), `Space MD missing ${needle}`);
      }

      const boundary = `----p2t149md${crypto.randomBytes(8).toString("hex")}`;
      const multipart = (fields, fileField) => {
        const chunks = [];
        for (const [k, v] of Object.entries(fields)) {
          chunks.push(
            Buffer.from(
              `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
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
      const prevRes = await fetch(
        `${coreBase}/spaces/${spaceImportId}/import/preview`,
        {
          method: "POST",
          headers: {
            Cookie: adminCookie,
            "Content-Type": `multipart/form-data; boundary=${boundary}`,
            "Idempotency-Key": `p2t149-md-prev-${randomUUID()}`,
          },
          body: multipart(
            {},
            {
              fileName: "p2e31-space.zip",
              contentType: "application/zip",
              bytes: mdZipArt.buffer,
            },
          ),
        },
      );
      const prevBody = await prevRes.json();
      assert.equal(prevRes.status, 200, JSON.stringify(prevBody));
      assert.equal(
        prevBody.state,
        "ready",
        JSON.stringify(prevBody.blockingErrors),
      );
      const commitRes = await fetch(
        `${coreBase}/spaces/${spaceImportId}/import/commit`,
        {
          method: "POST",
          headers: {
            Cookie: adminCookie,
            "Content-Type": `multipart/form-data; boundary=${boundary}`,
            "Idempotency-Key": `p2t149-md-comm-${randomUUID()}`,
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
        },
      );
      const commitBody = await commitRes.json();
      assert.equal(commitRes.status, 202, JSON.stringify(commitBody));
      const impDone = await pollJob(adminCookie, commitBody.jobId, 300000);
      assert.equal(impDone.status, "succeeded", JSON.stringify(impDone));

      const importedDocIds = query(
        `SELECT id FROM documents WHERE space_id='${spaceImportId}' ORDER BY id`,
      )
        .split("\n")
        .filter(Boolean);
      assert.equal(importedDocIds.length, 1);
      const impDraft = await documentDraft(importedDocIds[0]);
      const impJson = JSON.stringify(impDraft.body);
      assert.ok(
        impJson.includes('"numbering":true') &&
          impJson.includes('"numberingStart":4'),
      );
      assert.ok(
        impJson.includes('"type":"columns"') && impJson.includes('"width":40'),
      );
      assert.ok(impJson.includes('"start":5'));
      const reSave = await saveDocumentDraft(
        importedDocIds[0],
        impDraft.body,
        impDraft.title,
      );
      assert.equal(
        reSave.status,
        200,
        "roundtrip imported doc re-saves 200 (zero 422)",
      );

      // 7c. 整 Space EPUB
      const epubJob = await ok(
        adminCookie,
        "POST",
        `/spaces/${spaceSiteId}/export-jobs`,
        {
          format: "epub",
          locale: "zh-CN",
          contentMode: "approved",
          rootNodeId: null,
          pdfOptions: null,
          epubOptions: null,
        },
      );
      const epubDone = await pollJob(adminCookie, epubJob.body.jobId, 300000);
      assert.equal(epubDone.status, "succeeded", JSON.stringify(epubDone));
      const epubArt = await ok(
        adminCookie,
        "GET",
        `/transfer-jobs/${epubDone.jobId}/artifact`,
      );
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
      const epubCss =
        epubEntries.get("OEBPS/styles/book.css")?.bytes.toString("utf8") ?? "";
      for (const cssRule of [
        "div.df-columns",
        "@media (max-width: 720px)",
        "lower-roman",
        "square",
        ".df-heading-number",
      ]) {
        assert.ok(epubCss.includes(cssRule), `EPUB CSS missing ${cssRule}`);
      }
      assert.ok(
        chaptersXhtml.includes("df-columns") &&
          chaptersXhtml.includes("df-heading-number"),
      );
      const navXhtml =
        epubEntries.get("OEBPS/nav.xhtml")?.bytes.toString("utf8") ?? "";
      assert.ok(
        navXhtml.includes("4.1 双栏并排表演示"),
        "EPUB nav.xhtml syncs numbered headings",
      );

      // 7d. 整 Space 离线 Typst PDF
      const pdfJob = await ok(
        adminCookie,
        "POST",
        `/spaces/${spaceSiteId}/export-jobs`,
        {
          format: "pdf",
          locale: "zh-CN",
          contentMode: "approved",
          rootNodeId: null,
          pdfOptions: {
            paperSize: "A4",
            includeCover: true,
            includeToc: true,
            numberSections: true,
          },
        },
      );
      const pdfDone = await pollJob(adminCookie, pdfJob.body.jobId, 300000);
      assert.equal(pdfDone.status, "succeeded", JSON.stringify(pdfDone));
      const pdfArt = await ok(
        adminCookie,
        "GET",
        `/transfer-jobs/${pdfDone.jobId}/artifact`,
      );
      assert.equal(pdfArt.buffer.subarray(0, 5).toString("ascii"), "%PDF-");
      const pdfPath = path.join(temp, "p2t149-space.pdf");
      fs.writeFileSync(pdfPath, pdfArt.buffer);
      const pdfInfo = command("pdfinfo", [pdfPath]);
      const pdfPages = Number(/Pages:\s+(\d+)/.exec(pdfInfo)?.[1] ?? 0);
      assert.ok(
        pdfPages >= 2,
        `expected multi-page Typst PDF (>=2 pages), got ${pdfPages}`,
      );
      const pdfText = command("pdftotext", ["-layout", pdfPath, "-"]);
      for (const needle of [
        BODY_MARKER,
        "左侧并排表内容",
        "步骤三从五起始",
        "4.1",
      ]) {
        assert.ok(pdfText.includes(needle), `Typst PDF missing ${needle}`);
      }

      entry.docx = docxAudit;
      entry.mdZipBytes = mdZipArt.buffer.length;
      entry.roundtripDocs = importedDocIds.length;
      entry.epub = { bytes: epubArt.buffer.length, xmlChecked: epubXmlChecked };
      entry.pdf = { bytes: pdfArt.buffer.length, pages: pdfPages };
      run.exportRoundtrip = entry;
    },
  );

  /* ================================================================ 收尾报告 */

  run.finishedAt = new Date().toISOString();
  run.label = runLabel ?? `round-${(loadReport()?.runs.length ?? 0) + 1}`;
  run.result = "pass";
  run.expectedAbsenceReads = {
    patterns: EXPECTED_ABSENCE_READS.map((i) => `${i.status} ${i.pattern}`),
    occurrences: expectedAbsence,
  };

  const existing = loadReport();
  const report = existing ?? {
    task: "P2-T149",
    epic: "P2-E31",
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
  try {
    const existing = loadReport();
    const report = existing ?? {
      task: "P2-T149",
      epic: "P2-E31",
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
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  } catch {
    /* ignore report write failure */
  }
  console.error(error);
  process.exitCode = 1;
} finally {
  try {
    if (browser) await browser.close();
  } catch {}
  for (const state of children.reverse()) await stopProcess(state);
  if (process.env.P2T149_KEEP_STACK === "1") {
    console.error(`keeping stack containers for diagnosis: tag=${tag}`);
  } else {
    for (const name of [meiliContainer, storageContainer, pgContainer]) {
      spawnSync("docker", ["rm", "--force", "--volumes", name], {
        stdio: "ignore",
      });
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
