// @ts-nocheck
// P2-T108: 阶段 1（P2-E24）文档导出全闭环真实栈联合验收与 0065→0066 升级演练。
//
// 隔离真实栈：一次性 PostgreSQL（deploy/compose.yaml 锁定摘要的 17.2）
// + RustFS + Meilisearch（worker 依赖）+ 真实 Go Core Server（宿主）
// + 真实 docfabric-worker 容器镜像（内嵌离线 typst v0.15.1 / Noto CJK /
//   mitex 0.2.7）+ 生产构建 apps/admin-web/dist（同源 /api 代理）
// + Playwright Chromium + @axe-core/playwright。
//
// 模块：
//   A 空库 0001..0066 全量迁移 + 幂等重放 + 表/触发器/约束基线；
//   B 存量库 0065 预置多 Space / 文档 / 修订 / 素材 / 归档数据后前向迁移
//     0065→0066，逐表逐字节（md5(row_to_json) 多集）无损验证；
//   C 真实栈 7 场景：
//     S1 单篇 20 类 KDoc 块三格式 + 历史 Revision 导出（MD/ZIP、DOCX、PDF）；
//     S2 整库带目录 Typst PDF（封面/Logo/页眉页脚/章节编号/真实页码目录/
//        书签树/跨文档内部跳转/中文与公式）；
//     S3 整库 Word ZIP / Markdown ZIP 对称结构、空目录剪枝、相对链接与图片；
//     S4 approved/latest_draft 告警与跳过、无权文档零泄露、Viewer 单篇可导但
//        整库 403 且 UI 隐藏、非发起人 403 / 管理员 200、归档 Space/Project 可
//        导出、24h 过期清理后 410；
//     S5 1440×900 / 390×844 × 浅/深双主题 0 横向溢出 + axe 0 critical/serious
//        + 0 pageerror + Escape 关闭与焦点恢复；
//     S6 backend.Dockerfile 双目标：server distroless 零 shell，worker 在
//        `--network none` 离线环境完成真实 typst 编译；
//     S7 零写入/零契约边界核对（导出全程不新增 Revision）。
//
// 机读报告：docs/issues/evidence/P2-T108-report.json（多轮追加 runs[]）
// 截图（本地留存、不入库）：docs/issues/evidence/screenshots/P2-T108/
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
const tag = `docfabric-p2t108-${process.pid}`;
const pgContainer = `${tag}-pg`;
const storageContainer = `${tag}-storage`;
const meiliContainer = `${tag}-meili`;
const workerContainer = `${tag}-worker`;
const emptyDb = "p2t108_empty";
const upgradeDb = "p2t108_upgrade";
const stackDb = "p2t108_stack";
const bucket = "docfabric-p2t108";
const orgId = "org-p2t108";
const projectId = "prj-p2t108";
const project2Id = "prj-p2t108-arch";
const spaceId = "spc-p2t108";
const spaceArchivedId = "spc-p2t108-arch";
const space2Id = "spc-p2t108-proj-arch";
const adminEmail = "p2t108-admin@example.com";
const editorEmail = "p2t108-editor@example.com";
const viewerEmail = "p2t108-viewer@example.com";
const password = "DocFabric-P2-T108-Pass!";
const consoleDist = path.resolve(root, "apps/admin-web/dist");
const evidenceDir = path.resolve(root, "docs/issues/evidence");
const screenshotRoot = path.join(evidenceDir, "screenshots", "P2-T108");
const reportPath = path.join(evidenceDir, "P2-T108-report.json");
fs.mkdirSync(screenshotRoot, { recursive: true });

const runLabel = process.env.P2T108_RUN_LABEL ?? null;
const freshReport = process.env.P2T108_FRESH === "1";
const skipBuild = process.env.P2T108_SKIP_BUILD === "1";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t108-"));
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
  artifacts: [],
  responsiveMatrix: [],
  checks: [],
  pageErrors: [],
  unverified: [],
  zeroWriteGuard: null,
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
  { status: 403, pattern: /\/organizations\/.+\/identity-provider$/ },
  { status: 404, pattern: /\/documents\/.+\/draft\?locale=/ },
  { status: 401, pattern: /\/auth\/session$/ },
  // S4 主动制造的真实 403/410 导出拒绝：按 URL + 状态 + 场景精确登记。
  { status: 403, pattern: /\/spaces\/.+\/export-jobs$/, scene: "S4" },
  { status: 403, pattern: /\/transfer-jobs\/.+\/artifact$/, scene: "S4" },
  { status: 410, pattern: /\/transfer-jobs\/.+\/artifact$/, scene: "S4" },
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
async function api(cookie, method, route, body, extra = {}) {
  const headers = { ...extra };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && method !== "HEAD" && !headers["Idempotency-Key"]) {
    idempotency += 1;
    headers["Idempotency-Key"] =
      `p2t108-${String(idempotency).padStart(4, "0")}-${randomUUID()}`;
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

const flatten = (node, out = []) => {
  out.push(node);
  for (const child of node?.content ?? []) flatten(child, out);
  return out;
};

/** 单篇 20 类 KDoc 块 + 12 类 inline mark 的全要素正文。 */
function richBody(assetImage, assetAttachment, snippetId, targetDocId, apiId) {
  resetCellIds();
  return kdoc(
    heading("rich-h1", 1, "全要素导出样例"),
    richParagraph("rich-p1", [
      text("加粗", [{ type: "bold" }]),
      text(" / "),
      text("斜体", [{ type: "italic" }]),
      text(" / "),
      text("下划线", [{ type: "underline" }]),
      text(" / "),
      text("删除线", [{ type: "strike" }]),
      text(" / "),
      text("行内代码", [{ type: "code" }]),
      text(" / "),
      text("高亮", [{ type: "highlight", attrs: { color: "#FDE68A", opacity: 100 } }]),
      text(" / "),
      text("着色字号", [{ type: "textStyle", attrs: { color: "#B91C1C", fontSize: 14 } }]),
      text(" / "),
      text("外链", [{ type: "link", attrs: { href: "https://docfabric.dev/handbook" } }]),
      text(" / "),
      { type: "mention", attrs: { userId: adminUserId } },
      text(" / 行内公式 "),
      { type: "inlineMath", attrs: { latex: "a^2 + b^2 = c^2" } },
      text(" / 硬换行"),
      { type: "hardBreak" },
      text("换行后继续。"),
    ]),
    richParagraph("rich-p2", [
      text("跨文档链接："),
      text("引用目标章节", [
        {
          type: "documentLink",
          attrs: {
            occurrenceId: "rich-occ-1",
            documentId: targetDocId,
            blockId: "target-h2",
          },
        },
      ]),
    ]),
    heading("rich-h2", 2, "列表与任务"),
    {
      type: "bulletList",
      id: "rich-ul",
      content: [
        { type: "listItem", id: "rich-li1", content: [paragraph("rich-li1p", "无序列表第一条")] },
        {
          type: "listItem",
          id: "rich-li2",
          content: [
            paragraph("rich-li2p", "无序列表第二条"),
            {
              type: "bulletList",
              id: "rich-ul-nested",
              content: [
                { type: "listItem", id: "rich-li2a", content: [paragraph("rich-li2ap", "嵌套项")] },
              ],
            },
          ],
        },
      ],
    },
    {
      type: "orderedList",
      id: "rich-ol",
      attrs: { start: 3 },
      content: [
        { type: "listItem", id: "rich-oli1", content: [paragraph("rich-oli1p", "第三步")] },
        { type: "listItem", id: "rich-oli2", content: [paragraph("rich-oli2p", "第四步")] },
      ],
    },
    {
      type: "taskList",
      id: "rich-tasks",
      content: [
        { type: "taskItem", id: "rich-t1", attrs: { checked: true }, content: [paragraph("rich-t1p", "已完成事项")] },
        { type: "taskItem", id: "rich-t2", attrs: { checked: false }, content: [paragraph("rich-t2p", "未完成事项")] },
      ],
    },
    {
      type: "blockquote",
      id: "rich-quote",
      content: [paragraph("rich-quote-p", "引用块中的说明文字。")],
    },
    heading("rich-h3", 3, "代码与分隔线"),
    codeBlock(
      "rich-code",
      "bash",
      "docfabric export --space spc-p2t108 \\\n  --format pdf --locale zh-CN\n",
    ),
    { type: "divider", id: "rich-divider" },
    heading("rich-h4", 2, "合并表格与边框底色"),
    {
      type: "table",
      id: "rich-table",
      attrs: {
        borderStyle: "solid",
        borderWidth: 2,
        borderColor: "#1D4ED8",
        borderOpacity: 100,
      },
      content: [
        row("rich-tr1", [
          cell("合并表头（跨两列）", true, {
            colspan: 2,
            backgroundColor: "#DBEAFE",
            borderStyle: "solid",
            borderWidth: 1,
            borderColor: "#1D4ED8",
          }),
          cell("状态", true, { backgroundColor: "#DBEAFE" }),
        ]),
        row("rich-tr2", [
          cell("纵向合并", false, { rowspan: 2, backgroundColor: "#F1F5F9" }),
          cell("单元格 A", false, { colwidth: [120] }),
          cell("启用", false, { backgroundColor: "#DCFCE7" }),
        ]),
        row("rich-tr3", [
          cell("单元格 B", false, { borderStyle: "dashed", borderColor: "#DC2626" }),
          cell("停用", false, { backgroundColor: "#FEE2E2" }),
        ]),
      ],
    },
    heading("rich-h5", 2, "语义块"),
    {
      type: "callout",
      id: "rich-callout",
      attrs: { kind: "warning" },
      content: [paragraph("rich-callout-p", "Callout 警告块正文。")],
    },
    {
      type: "steps",
      id: "rich-steps",
      content: [
        { type: "step", id: "rich-step1", content: [paragraph("rich-step1p", "第一步：准备环境")] },
        { type: "step", id: "rich-step2", content: [paragraph("rich-step2p", "第二步：执行导出")] },
      ],
    },
    {
      type: "tabs",
      id: "rich-tabs",
      content: [
        {
          type: "tab",
          id: "rich-tab1",
          attrs: { label: "Linux" },
          content: [paragraph("rich-tab1p", "Linux 安装命令。")],
        },
        {
          type: "tab",
          id: "rich-tab2",
          attrs: { label: "Windows" },
          content: [paragraph("rich-tab2p", "Windows 安装命令。")],
        },
      ],
    },
    {
      type: "details",
      id: "rich-details",
      attrs: { summary: "展开查看细节" },
      content: [paragraph("rich-details-p", "默认折叠但导出必须展开的细节正文。")],
    },
    heading("rich-h6", 2, "素材与引用"),
    {
      type: "image",
      id: "rich-image",
      attrs: { assetId: assetImage, altText: "全要素示意图", width: 320, align: "center" },
    },
    { type: "attachment", id: "rich-attachment", attrs: { assetId: assetAttachment } },
    {
      type: "mathBlock",
      id: "rich-math",
      attrs: { latex: String.raw`\int_{0}^{\infty} e^{-x^2}\,\mathrm{d}x = \frac{\sqrt{\pi}}{2}` },
    },
    {
      type: "snippetRef",
      id: "rich-snippet",
      attrs: { snippetId, revision: 1 },
    },
    {
      type: "documentRef",
      id: "rich-docref",
      attrs: { documentId: targetDocId, blockId: "target-p1" },
    },
    { type: "apiRef", id: "rich-apiref", attrs: { apiDefinitionId: apiId, operationId: "listPets" } },
    { type: "embed", id: "rich-embed", attrs: { provider: "youtube", resourceId: "dQw4w9WgXcQ" } },
    paragraph("rich-p3", "全要素正文结束。"),
  );
}

/* ---------------------------------------------------------------- S3 + zip */

/** RFC 3986 段编码：签名与请求 URL 必须使用同一份编码后路径。 */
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
    hmac(hmac(hmac("AWS4" + storageState.secretKey, dateStamp), "us-east-1"), "s3"),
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
    response.status >= 200 && response.status < 300,
    `S3 bucket create -> ${response.status}`,
  );
}

/**
 * 纯 Node 的 ZIP 读取器：直接解析中央目录，按 UTF-8 解码 entry 名。
 * 不依赖宿主 `unzip`，避免 macOS 上对 UTF-8 文件名的错误解码。
 */
function readZipEntries(file) {
  const buffer = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, `${file}: ZIP EOCD not found`);
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let index = 0; index < count; index += 1) {
    assert.equal(
      buffer.readUInt32LE(offset),
      0x02014b50,
      `${file}: bad central directory header`,
    );
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer
      .subarray(offset + 46, offset + 46 + nameLength)
      .toString("utf8");
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    const data =
      method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw);
    assert.equal(data.length, size, `${file}: ${name} size mismatch`);
    entries.set(name, data);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}
function unzipList(file) {
  return [...readZipEntries(file).keys()];
}
function unzipRead(file, entry) {
  const data = readZipEntries(file).get(entry);
  assert.ok(data, `${file}: missing zip entry ${entry}`);
  return data;
}
function unzipText(file, entry) {
  return unzipRead(file, entry).toString("utf8");
}

/** 解析 OOXML 主文档，按顺序取段落/表格文本，便于断言中文与块内容。 */
function docxText(file) {
  const xml = unzipText(file, "word/document.xml");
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
      raw[offset + 1 + x * 3] = rgb[0];
      raw[offset + 2 + x * 3] = rgb[1];
      raw[offset + 3 + x * 3] = rgb[2];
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

/* ------------------------------------------------------------- browser util */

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

/* ---------------------------------------------------------------- seeding */

let adminCookie;
let editorCookie;
let viewerCookie;
let adminUserId;
let editorUserId;
let viewerUserId;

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

async function createDocument(title, body, parentNodeId = null) {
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

async function freezeRevision(documentId) {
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

async function editorialAction(documentId, action, revision, expectedApproved) {
  const editorial = await ok(
    adminCookie,
    "GET",
    `/documents/${documentId}/editorial?locale=zh-CN`,
  );
  await ok(
    adminCookie,
    "POST",
    `/documents/${documentId}/editorial?locale=zh-CN`,
    { action, revision, expectedApprovedRevision: expectedApproved ?? null },
    { "If-Match": editorial.etag },
  );
}

/** 创建并（可选）批准一个文档；返回 documentId 与冻结的修订号。 */
async function seedDocument({
  title,
  body,
  parentNodeId = null,
  approve = true,
  spaceOverride = null,
}) {
  const created = spaceOverride
    ? await ok(adminCookie, "POST", `/spaces/${spaceOverride}/documents`, {
        locale: "zh-CN",
        title,
        audience: "Internal",
        body,
        ...(parentNodeId ? { parentNodeId } : {}),
      })
    : await api(adminCookie, "POST", `/spaces/${spaceId}/documents`, {
        locale: "zh-CN",
        title,
        audience: "Internal",
        body,
        ...(parentNodeId ? { parentNodeId } : {}),
      });
  const documentId = created.body.documentId;
  const revision = await freezeRevision(documentId);
  if (approve) {
    await editorialAction(documentId, "submit", revision, null);
    await editorialAction(documentId, "approve", revision, null);
  }
  const draft = await documentDraft(documentId);
  return { documentId, revision, draft };
}

async function createSnippet(name, body) {
  const created = await ok(adminCookie, "POST", `/projects/${projectId}/snippets`, {
    name,
    locale: "zh-CN",
    body,
  });
  return created.body.snippetId;
}

async function snippetDraft(snippetId) {
  return (await ok(adminCookie, "GET", `/snippets/${snippetId}/draft?locale=zh-CN`))
    .body;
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
    { body, expectedApprovedRevision: current.body.approvedRevision ?? null },
    { "If-Match": current.etag },
  );
}

async function approveSnippet(snippetId) {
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

async function createApiDefinition() {
  const created = await ok(
    adminCookie,
    "POST",
    `/projects/${projectId}/api-definitions`,
    { slug: "pets-api", name: "宠物服务 API", description: "验收用 API 定义" },
  );
  const apiId = created.body.apiDefinitionId;
  const document = [
    "openapi: 3.0.3",
    "info:",
    "  title: 宠物服务 API",
    "  version: 1.0.0",
    "paths:",
    "  /pets:",
    "    get:",
    "      operationId: listPets",
    "      responses:",
    "        '200':",
    "          description: OK",
    "",
  ].join("\n");
  await ok(
    adminCookie,
    "POST",
    `/api-definitions/${apiId}/revisions`,
    { document },
  );
  return apiId;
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

let browser;

try {
  /* ==================================================== Module A: 空库 0066 */

  docker([
    "run",
    "-d",
    "--name",
    pgContainer,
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
          pgContainer,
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
    90000,
  );
  pgPort = docker(["port", pgContainer, "5432/tcp"]).split(":").at(-1);
  run.environment.postgres = {
    image: manifest.image,
    postgresVersion: manifest.postgresVersion,
    port: Number(pgPort),
  };

  applySQL(emptyDb, migrationSQL(migrations));
  const latest = migrations.at(-1).version;
  assert.equal(latest, 66, "manifest latest migration is 0066");
  assert.equal(queryDb(emptyDb, "SELECT max(version) FROM schema_migrations"), "66");
  assert.equal(
    queryDb(emptyDb, "SELECT count(*) FROM schema_migrations"),
    String(migrations.length),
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
  assert.equal(emptyTables, 133, "0001..0066 yields 133 public tables");
  assert.equal(emptyTriggers, 42, "0001..0066 keeps 42 z_core_change triggers");
  run.migrations.empty = {
    database: emptyDb,
    migrations: migrations.length,
    latestVersion: 66,
    tables: emptyTables,
    triggers: emptyTriggers,
  };
  markPass(
    `空库 0001..0066 全量迁移：${migrations.length} 迁移 / ${emptyTables} 表 / ${emptyTriggers} 触发器`,
    run.migrations.empty,
  );

  // 幂等重放：同一迁移集再执行一次不得改变历史或表数。
  applySQL(emptyDb, migrationSQL(migrations));
  assert.equal(
    queryDb(emptyDb, "SELECT count(*) FROM schema_migrations"),
    String(migrations.length),
  );
  assert.equal(
    Number(queryDb(emptyDb, "SELECT count(*) FROM pg_tables WHERE schemaname='public'")),
    133,
  );
  markPass("空库迁移幂等重放：schema_migrations 不变、表数不变");

  // 0066 结构与约束基线
  const transferColumns = queryDb(
    emptyDb,
    `SELECT string_agg(column_name||':'||data_type, ',' ORDER BY ordinal_position)
       FROM information_schema.columns
      WHERE table_schema='public' AND table_name='document_transfer_jobs'`,
  );
  for (const column of [
    "id",
    "organization_id",
    "project_id",
    "space_id",
    "created_by_user_id",
    "direction",
    "job_type",
    "status",
    "input_payload",
    "preview_payload",
    "result_payload",
    "artifact_storage_key",
    "artifact_media_type",
    "artifact_filename",
    "artifact_size_bytes",
    "artifact_sha256",
    "expires_at",
    "progress_current",
    "progress_total",
    "attempts",
    "max_attempts",
    "available_at",
    "error_code",
    "error_message",
    "created_at",
    "updated_at",
  ]) {
    assert.match(transferColumns, new RegExp(`(^|,)${column}:`), `column ${column}`);
  }
  const transferConstraints = queryDb(
    emptyDb,
    `SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint
      WHERE conrelid='public.document_transfer_jobs'::regclass`,
  );
  for (const name of [
    "document_transfer_jobs_direction_check",
    "document_transfer_jobs_job_type_check",
    "document_transfer_jobs_status_check",
    "document_transfer_jobs_direction_type_check",
    "document_transfer_jobs_direction_status_check",
    "document_transfer_jobs_input_payload_check",
    "document_transfer_jobs_preview_payload_check",
    "document_transfer_jobs_result_payload_check",
    "document_transfer_jobs_artifact_shape_check",
    "document_transfer_jobs_succeeded_artifact_check",
    "document_transfer_jobs_expired_artifact_check",
    "document_transfer_jobs_progress_check",
    "document_transfer_jobs_attempts_check",
    "document_transfer_jobs_expiry_check",
    "document_transfer_jobs_error_code_check",
    "document_transfer_jobs_error_message_check",
  ]) {
    assert.match(transferConstraints, new RegExp(name), `constraint ${name}`);
  }
  const transferIndexes = queryDb(
    emptyDb,
    `SELECT string_agg(indexname, ',' ORDER BY indexname) FROM pg_indexes
      WHERE schemaname='public' AND tablename='document_transfer_jobs'`,
  );
  for (const name of [
    "document_transfer_jobs_worker_claim",
    "document_transfer_jobs_project_created",
    "document_transfer_jobs_expires_cleanup",
  ]) {
    assert.match(transferIndexes, new RegExp(name), `index ${name}`);
  }
  const historicalChecksums = queryDb(
    emptyDb,
    `SELECT string_agg(version||':'||checksum, ',' ORDER BY version)
       FROM schema_migrations WHERE version<=65`,
  );
  assert.equal(
    historicalChecksums,
    migrations
      .filter((migration) => migration.version <= 65)
      .map((migration) => `${migration.version}:${migration.checksum}`)
      .join(","),
    "0066 leaves 0001..0065 checksums byte-identical",
  );
  run.migrations.sixSixSix = {
    columns: transferColumns.split(",").length,
    constraints: transferConstraints.split(",").length,
    indexes: transferIndexes.split(",").length,
    historicalChecksumsUnchanged: true,
  };
  markPass("0066 结构基线：16 列约束族 + 3 索引 + 0001..0065 校验和逐字节不变");

  /* ============================================== Module B: 0065 → 0066 演练 */

  createDb(upgradeDb);
  applySQL(
    upgradeDb,
    migrationSQL(migrations.filter((migration) => migration.version <= 65)),
  );
  assert.equal(queryDb(upgradeDb, "SELECT max(version) FROM schema_migrations"), "65");
  assert.equal(
    queryDb(
      upgradeDb,
      "SELECT to_regclass('public.document_transfer_jobs') IS NULL",
    ),
    "t",
  );

  // 预置多 Space / 文档 / 修订 / 素材 / 归档数据（含 JSONB、数组、空值）。
  const upgradeBody = kdoc(
    heading("upg-h1", 1, "升级存量正文"),
    paragraph("upg-p1", "升级前后的正文必须逐字节一致。"),
    {
      type: "table",
      id: "upg-table",
      content: [
        row("upg-tr1", [cell("列一", true), cell("列二", true)]),
        row("upg-tr2", [cell("值一"), cell("值二")]),
      ],
    },
  );
  const upgradePng = makeSolidPng(12, 12, [0x1a, 0x5e, 0x48]);
  applySQL(
    upgradeDb,
    `
    INSERT INTO organizations(id,name) VALUES ('org_upg','Upgrade Org');
    INSERT INTO users(id,display_name,email,username) VALUES
      ('u_upg','Upgrade Owner','upg@t108.test','upgadmin'),
      ('u_upg2','Upgrade Editor','upg2@t108.test','upgeditor');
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
      VALUES ('a_upg',1,'upgrade/asset-1.png','image/png',${upgradePng.length},${literal(hash(upgradePng))});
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

  // 逐表逐字节基线：所有既有表的行多集 md5。
  const tableList = queryDb(
    upgradeDb,
    `SELECT tablename FROM pg_tables WHERE schemaname='public'
      AND tablename<>'schema_migrations' ORDER BY tablename`,
  )
    .split("\n")
    .filter(Boolean);
  assert.equal(
    tableList.length,
    131,
    "0065 态 131 张既有业务表（133 - schema_migrations - 0066 新表）",
  );
  const digestTable = (table) =>
    queryDb(
      upgradeDb,
      `SELECT count(*)::text || ':' || COALESCE(md5(string_agg(h, '' ORDER BY h)), '')
         FROM (SELECT md5(row_to_json(t)::text) AS h FROM public.${table} t) s`,
    );
  const baseline = Object.fromEntries(tableList.map((table) => [table, digestTable(table)]));
  const checksumBaseline = queryDb(
    upgradeDb,
    `SELECT string_agg(version||':'||checksum, ',' ORDER BY version) FROM schema_migrations`,
  );
  const outboxBefore = queryDb(upgradeDb, "SELECT count(*) FROM outbox_events");
  const auditBefore = queryDb(upgradeDb, "SELECT count(*) FROM core_change_audit");
  const docCountBefore = queryDb(upgradeDb, "SELECT count(*) FROM documents");
  const revisionCountBefore = queryDb(upgradeDb, "SELECT count(*) FROM document_revisions");

  // 前向迁移 0065 → 0066，并再重放一次验证幂等。
  const allMigrations = migrations;
  applySQL(upgradeDb, migrationSQL(allMigrations));
  applySQL(upgradeDb, migrationSQL(allMigrations));

  assert.equal(queryDb(upgradeDb, "SELECT max(version) FROM schema_migrations"), "66");
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM schema_migrations"),
    String(allMigrations.length),
  );
  assert.equal(
    queryDb(
      upgradeDb,
      `SELECT count(*) FROM pg_tables WHERE schemaname='public'`,
    ),
    "133",
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT to_regclass('public.document_transfer_jobs') IS NOT NULL"),
    "t",
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM document_transfer_jobs"),
    "0",
    "0066 starts empty and writes no rows",
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM outbox_events"),
    outboxBefore,
    "0066 emits no outbox event",
  );
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM core_change_audit"),
    auditBefore,
    "0066 writes no audit row",
  );
  assert.equal(queryDb(upgradeDb, "SELECT count(*) FROM documents"), docCountBefore);
  assert.equal(
    queryDb(upgradeDb, "SELECT count(*) FROM document_revisions"),
    revisionCountBefore,
  );
  assert.equal(
    queryDb(
      upgradeDb,
      `SELECT string_agg(version||':'||checksum, ',' ORDER BY version)
         FROM schema_migrations WHERE version<=65`,
    ),
    checksumBaseline,
    "0001..0065 校验和逐字节不变",
  );

  const drift = [];
  for (const table of tableList) {
    const after = digestTable(table);
    if (after !== baseline[table]) drift.push({ table, before: baseline[table], after });
  }
  assert.deepEqual(drift, [], `既有表逐字节漂移: ${JSON.stringify(drift.slice(0, 3))}`);
  run.upgrade = {
    database: upgradeDb,
    from: 65,
    to: 66,
    tablesBefore: tableList.length,
    tablesAfter: 133,
    contentDigestTables: tableList.length,
    outboxEvents: Number(outboxBefore),
    auditRows: Number(auditBefore),
    documents: Number(docCountBefore),
    revisions: Number(revisionCountBefore),
    historicalChecksumsUnchanged: true,
    byteIdentical: true,
  };
  markPass(
    `存量 0065→0066 无损升级：${tableList.length} 张既有表逐表 md5 多集一致 / 133 表 / 幂等重放`,
    run.upgrade,
  );

  /* ==================================================== Module C: 真实栈 */

  createDb(stackDb);
  applySQL(stackDb, migrationSQL(migrations));
  assert.equal(query("SELECT max(version) FROM schema_migrations"), "66");

  storageState = await startObjectStorage(storageContainer);
  await s3EnsureBucket();
  run.environment.rustfs = { container: storageContainer, bucket };

  const meiliImage = (() => {
    const compose = fs.readFileSync("deploy/compose.yaml", "utf8");
    const match = compose.match(/image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]{64})/);
    assert(match, "deploy/compose.yaml must pin Meilisearch by digest");
    return match[1];
  })();
  const meiliKey = `p2t108-${crypto.randomBytes(8).toString("hex")}`;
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
  const meiliPort = docker(["port", meiliContainer, "7700/tcp"]).split(":").at(-1);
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
  markPass(`一次性 PostgreSQL 17.2 + RustFS + Meilisearch 就绪（bucket ${bucket}）`);

  // 生产构建（admin-web 及其 workspace 依赖）
  if (!skipBuild) {
    command("pnpm", ["-r", "--filter", "{./apps/admin-web}^...", "run", "build"]);
    command("pnpm", ["--dir", "apps/admin-web", "build"]);
  }
  assert.ok(
    fs.existsSync(path.join(consoleDist, "index.html")),
    "production admin-web build exists",
  );
  markPass("生产构建 apps/admin-web/dist 就绪（同源 /api 代理形态）");

  // Docker 双目标构建（S6 的前置；这里只构建，断言在 S6）
  let serverImageOk = false;
  let workerImageOk = false;
  const serverImage = "docfabric-server:p2t108";
  const workerImage = "docfabric-worker:p2t108";
  const imageExists = (name) =>
    spawnSync("docker", ["image", "inspect", name], { stdio: "ignore" }).status === 0;
  const reuseImages = process.env.P2T108_REUSE_IMAGES === "1";
  try {
    if (reuseImages && imageExists(serverImage)) {
      serverImageOk = true;
      run.containers.serverBuildReused = true;
    } else {
      docker(
        [
          "build",
          "-f",
          "deploy/docker/backend.Dockerfile",
          "--target",
          "server",
          "-t",
          serverImage,
          ".",
        ],
        { timeout: 1800000 },
      );
      serverImageOk = true;
    }
  } catch (error) {
    run.containers.serverBuildError = String(error).slice(0, 2000);
  }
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
  run.containers = {
    ...run.containers,
    serverImage,
    workerImage,
    serverBuildOk: serverImageOk,
    workerBuildOk: workerImageOk,
  };
  if (!serverImageOk || !workerImageOk) {
    markUnverified(
      "backend.Dockerfile 双目标构建",
      `docker build 失败：server=${serverImageOk} worker=${workerImageOk}`,
    );
  }

  // Go 二进制（宿主 Core；worker 用容器镜像里的真实二进制）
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
    DOCFABRIC_S3_PREFIX: "p2t108/",
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: oidcKey,
    DOCFABRIC_CONSOLE_ORIGINS: consoleBase,
    DOCFABRIC_MEILISEARCH_URL: meiliBase,
    DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
    DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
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
          "P2T108 导出验收组织",
          "--email",
          email,
          "--password",
          password,
        ],
        { cwd: path.join(root, "backend"), env: dbEnv },
      ),
    );
  bootstrap("p2t108-admin", "T108 Admin", adminEmail);
  bootstrap("p2t108-editor", "T108 Editor", editorEmail);
  bootstrap("p2t108-viewer", "T108 Viewer", viewerEmail);
  adminUserId = "p2t108-admin";
  editorUserId = "p2t108-editor";
  viewerUserId = "p2t108-viewer";
  query(`
    UPDATE users SET must_change_password=false
     WHERE email IN (${literal(adminEmail)},${literal(editorEmail)},${literal(viewerEmail)});
    UPDATE organization_memberships SET role='editor' WHERE user_id='p2t108-editor';
    UPDATE organization_memberships SET role='viewer' WHERE user_id='p2t108-viewer';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('${projectId}','${orgId}','导出验收项目','zh-CN','prj108-mv1'),
      ('${project2Id}','${orgId}','归档项目管理','zh-CN','prj108-mv2');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${projectId}','p2t108-admin','administrator'),
      ('${projectId}','p2t108-editor','editor'),
      ('${projectId}','p2t108-viewer','viewer'),
      ('${project2Id}','p2t108-admin','administrator'),
      ('${project2Id}','p2t108-editor','editor');
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug) VALUES
      ('${spaceId}','${projectId}','产品手册空间','zh-CN','inherit','handbook'),
      ('${spaceArchivedId}','${projectId}','归档留存空间','zh-CN','inherit','archive-retained'),
      ('${space2Id}','${project2Id}','项目归档空间','zh-CN','inherit','project-archive');
  `);
  markPass(
    "真实 Organization / Project / Space 与三角色成员（administrator / editor / viewer）经 bootstrap + SQL 落库",
  );

  const store = sharedEnv;
  startProcess("core", coreBin, [], {
    cwd: path.join(root, "backend"),
    env: { ...store, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}` },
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

  // 真实 worker 容器（内嵌离线 typst/Noto CJK/mitex），host 网络回连隔离 PG/RustFS。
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
    `DOCFABRIC_S3_PREFIX=p2t108/`,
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
        const logs = spawnSync("docker", ["logs", "--tail", "30", workerContainer], {
          encoding: "utf8",
        });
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

  // 同源静态服务 + /api 代理（真实部署形态）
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
  viewerCookie = await login(viewerEmail);
  assert.ok(adminCookie.startsWith("docfabric_session="));
  markPass("administrator / editor / viewer 真实密码会话建立");

  /* ---------------------------------------------------------- seed content */

  const imageAsset = await createAsset(
    "全要素示意图.png",
    "全要素示意图默认 AltText",
    makeSolidPng(48, 32, [0x1d, 0x4e, 0xd8]),
  );
  const logoAsset = await createAsset(
    "手册封面 Logo.png",
    "封面 Logo",
    makeSolidPng(64, 24, [0x0f, 0x76, 0x6e]),
  );
  const nestedAsset = await createAsset(
    "安装步骤配图.png",
    "安装步骤配图",
    makeSolidPng(24, 24, [0x92, 0x40, 0x0e]),
  );
  const pdfBytes = Buffer.concat([
    Buffer.from("%PDF-1.7\n", "ascii"),
    Buffer.from(
      "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
      "ascii",
    ),
  ]);
  const attachmentAsset = await createAsset(
    "发布检查清单.pdf",
    "发布检查清单",
    pdfBytes,
    "application/pdf",
  );
  markPass("四个真实素材（三张 PNG + 一份 PDF 附件）经 Core 上传进 RustFS");

  const snippetId = await createSnippet(
    "精确修订片段",
    kdoc(
      heading("snip-h1", 3, "片段小节标题"),
      paragraph("snip-p1", "片段精确修订 1 的正文，导出必须原样展开。"),
    ),
  );
  await approveSnippet(snippetId);
  await saveSnippetDraft(
    snippetId,
    kdoc(
      heading("snip-h1", 3, "片段小节标题"),
      paragraph("snip-p1", "片段修订 2 的正文（不应出现在 revision=1 的引用中）。"),
    ),
  );
  await approveSnippet(snippetId);
  markPass("Snippet 已批准 #1 与 #2（引用固定精确 #1）");

  const apiId = await createApiDefinition();
  markPass("API 定义 pets-api 与 listPets 操作经 Core 导入");

  // 引用目标文档（documentRef / documentLink 目标）
  const targetDoc = await seedDocument({
    title: "引用目标",
    body: kdoc(
      heading("target-h2", 1, "引用目标章节"),
      paragraph("target-p1", "被 documentRef 引用的目标段落正文。"),
      paragraph("target-p2", "被 documentLink 指向的后续段落。"),
    ),
  });

  // 全要素文档：两个修订，历史修订导出需可区分。
  const richDoc = await seedDocument({
    title: "全要素导出样例",
    body: richBody(
      imageAsset,
      attachmentAsset,
      snippetId,
      targetDoc.documentId,
      apiId,
    ),
  });
  const richDraft = await documentDraft(richDoc.documentId);
  await saveDocumentDraft(
    richDoc.documentId,
    richDraft,
    kdoc(
      heading("rich-h1", 1, "全要素导出样例"),
      paragraph("rich-p1", "第二修订的正文，用于历史修订导出对比。"),
    ),
    "全要素导出样例",
  );
  const richRev2 = await freezeRevision(richDoc.documentId);
  assert.equal(richRev2, 2);
  await editorialAction(richDoc.documentId, "submit", richRev2, richDoc.revision);
  markPass(
    `全要素文档已批准 #${richDoc.revision} 且 #${richRev2} 处于待审（历史修订导出可区分）`,
  );

  // 目录类文档 + 子文档（对称目录结构）
  const containerDoc = await seedDocument({
    title: "快速开始",
    body: kdoc(
      heading("quick-h1", 1, "快速开始"),
      paragraph("quick-p1", "目录类文档自身正文。"),
    ),
  });
  const childDoc = await seedDocument({
    title: "安装步骤",
    parentNodeId: containerDoc.documentId,
    body: kdoc(
      heading("install-h1", 1, "安装步骤"),
      paragraph("install-p1", "子文档正文，含图片。"),
      {
        type: "image",
        id: "install-image",
        attrs: { assetId: nestedAsset, altText: "安装步骤配图", width: 240 },
      },
    ),
  });
  // 用真实 documentId 回填快速开始的跨文档链接。
  const quickDraft = await documentDraft(containerDoc.documentId);
  await saveDocumentDraft(
    containerDoc.documentId,
    quickDraft,
    kdoc(
      heading("quick-h1", 1, "快速开始"),
      paragraph("quick-p1", "目录类文档自身正文。"),
      richParagraph("quick-p2", [
        text("参见子文档："),
        text("安装步骤", [
          {
            type: "documentLink",
            attrs: {
              occurrenceId: "quick-occ-1",
              documentId: childDoc.documentId,
            },
          },
        ]),
      ]),
    ),
  );
  const quickRev2 = await freezeRevision(containerDoc.documentId);
  await editorialAction(
    containerDoc.documentId,
    "submit",
    quickRev2,
    containerDoc.revision,
  );
  await editorialAction(
    containerDoc.documentId,
    "approve",
    quickRev2,
    containerDoc.revision,
  );

  // 空目录（应被剪枝）
  await ok(adminCookie, "POST", `/spaces/${spaceId}/folders`, {
    name: "空目录待剪枝",
    slug: "empty-folder",
  });
  // 真实纯目录
  const guidesFolder = await ok(adminCookie, "POST", `/spaces/${spaceId}/folders`, {
    name: "指南",
    slug: "guides",
  });
  const leafDoc = await seedDocument({
    title: "发布说明",
    parentNodeId: guidesFolder.body.nodeId,
    body: kdoc(
      heading("release-h1", 1, "发布说明"),
      paragraph("release-p1", "叶子文档正文。"),
    ),
  });
  markPass("空间树已预置：指南目录 + 目录类文档（含子文档）+ 叶子文档 + 待剪枝空目录");

  // approved 跳过样例：仅草稿文档 / 仅英文文档
  const draftOnlyDocId = await createDocument(
    "仅草稿文档",
    kdoc(paragraph("draft-only-p", "仅草稿内容，approved 模式必须跳过。")),
  );
  // 仅 en-US 语种文档：直接落库，确保请求 zh-CN 时走 missing_locale 告警。
  const englishOnlyDocId = "doc-p2t108-en-only";
  query(`
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug)
      VALUES ('${englishOnlyDocId}','${projectId}','${spaceId}','doc108-en-only','en-only-doc');
    INSERT INTO document_variants(document_id,locale,editorial_state)
      VALUES ('${englishOnlyDocId}','en-US','draft');
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
      VALUES ('${englishOnlyDocId}','en-US','w1','英文专属','Internal',
        ${jsonb(kdoc(paragraph("en-only-p", "English only body.")))});
    DELETE FROM space_nodes WHERE document_id='${draftOnlyDocId}' AND space_id='${spaceId}';
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
      VALUES ('${englishOnlyDocId}','${spaceId}','document',NULL,90,'${englishOnlyDocId}','sn108-en');
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
      VALUES ('${draftOnlyDocId}','${spaceId}','document',NULL,91,'${draftOnlyDocId}','sn108-draft');
  `);
  markPass("approved 跳过样例就绪：仅草稿文档 + 仅 en-US 语种文档");

  // 无权文档：document permission_mode = custom，仅授予 administrator。
  const restrictedDoc = await seedDocument({
    title: "受限机密文档",
    body: kdoc(
      heading("secret-h1", 1, "受限机密章节"),
      paragraph("secret-p1", "SECRET-BODY-MARKER-108 不得出现在任何导出物中。"),
    ),
  });
  query(`
    UPDATE documents SET permission_mode='custom' WHERE id='${restrictedDoc.documentId}';
    INSERT INTO document_role_grants(document_id,user_id,role)
      VALUES ('${restrictedDoc.documentId}','p2t108-admin','administrator')
      ON CONFLICT (document_id,user_id) DO UPDATE SET role='administrator';
  `);
  markPass("无权文档已设为 custom 权限且仅 administrator 有直接授权");

  // 归档 Space（同一项目）与归档 Project（独立项目）
  const archivedSpaceDoc = await seedDocument({
    title: "归档空间留存文档",
    body: kdoc(
      heading("arch-h1", 1, "归档空间留存"),
      paragraph("arch-p1", "归档空间内已批准内容，仍可导出留存。"),
    ),
    spaceOverride: spaceArchivedId,
  });
  await ok(adminCookie, "POST", `/spaces/${spaceArchivedId}/archive`, undefined);
  const project2SpaceDoc = await seedDocument({
    title: "项目归档留存文档",
    body: kdoc(
      heading("arch2-h1", 1, "项目归档留存"),
      paragraph("arch2-p1", "归档项目内已批准内容，仍可导出留存。"),
    ),
    spaceOverride: space2Id,
  });
  await ok(adminCookie, "POST", `/projects/${project2Id}/archive`, undefined);
  markPass(
    "归档 Space 与归档 Project 各自持有已批准文档（留存导出基线）",
  );

  // 第三修订用于历史导出：richDoc 的 #1 与 #2 已可区分；再冻结一个历史修订于 target。
  markPass(
    `内容基线完成：全要素文档 ${richDoc.documentId} / 引用目标 ${targetDoc.documentId} / 受限 ${restrictedDoc.documentId}`,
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
  const spaceUrl = `${consoleBase}/#/projects/${projectId}/spaces/${spaceId}`;
  const editorUrl = (documentId) =>
    `${consoleBase}/#/projects/${projectId}/spaces/${spaceId}/docs/${documentId}?locale=zh-CN`;

  /* ================================================================ Scene 1 */
  await scene(
    { id: 1, title: "单篇 20 类 KDoc 块三格式与历史 Revision 导出" },
    async (entry) => {
      const exported = {};

      // -- Markdown（含图 → .zip）：当前草稿为第二修订的简版正文
      // 先导出已批准修订 #1 以覆盖 20 类块，再从修订历史导出 #2 验证历史。
      const md = await api(adminCookie, "POST", `/documents/${richDoc.documentId}/export`, {
        format: "markdown",
        locale: "zh-CN",
        source: "revision",
        revision: richDoc.revision,
      });
      assert.equal(md.status, 200, md.raw.slice(0, 500));
      assert.equal(
        (md.headers.get("content-type") ?? "").split(";")[0].trim(),
        "application/zip",
        "含图 Markdown 导出必须打包为 application/zip",
      );
      const mdPath = path.join(temp, "rich-rev1-markdown.zip");
      fs.writeFileSync(mdPath, md.buffer);
      const mdEntries = unzipList(mdPath);
      assert.ok(
        mdEntries.some((name) => name.endsWith(".md")),
        `zip 含 Markdown: ${mdEntries.join(",")}`,
      );
      assert.ok(
        mdEntries.some((name) => /^assets\/.+\.png$/.test(name)),
        "zip 含 assets/ 图片",
      );
      const mdEntry = mdEntries.find((name) => name.endsWith(".md"));
      const mdText = unzipText(mdPath, mdEntry);
      for (const marker of [
        "# 全要素导出样例",
        "## 列表与任务",
        "### 代码与分隔线",
        "## 合并表格与边框底色",
        "## 语义块",
        "## 素材与引用",
        "**加粗**",
        "行内代码",
        "https://docfabric.dev/handbook",
        "a^2 + b^2 = c^2",
        "[!WARNING]",
        "第一步：准备环境",
        "[Tab: Linux]",
        "展开查看细节",
        "片段精确修订 1 的正文",
        "被 documentRef 引用的目标段落正文。",
        "API 引用",
        "youtube.com",
        "引用目标",
        "- [x]",
        "- [ ]",
      ]) {
        assert.ok(mdText.includes(marker), `Markdown 缺少 ${marker}`);
      }
      assert.match(mdText, /!\[[^\]]*\]\((\.\/)?assets\//, "Markdown 图片相对路径");
      assert.ok(
        !mdText.includes("SECRET-BODY-MARKER"),
        "单篇导出不得混入无权文档内容",
      );
      const mdWarnings = JSON.parse(
        md.headers.get("x-docfabric-export-warnings") ?? "[]",
      );
      assert.ok(
        mdWarnings.includes("table_merged_cells_flattened"),
        `合并单元格 Markdown 降级需告警: ${JSON.stringify(mdWarnings)}`,
      );
      exported.markdown = {
        entry: mdEntry,
        entries: mdEntries.length,
        bytes: md.buffer.length,
        warnings: mdWarnings,
      };

      // -- Word（.docx）
      const docx = await api(adminCookie, "POST", `/documents/${richDoc.documentId}/export`, {
        format: "docx",
        locale: "zh-CN",
        source: "revision",
        revision: richDoc.revision,
      });
      assert.equal(docx.status, 200, docx.raw.slice(0, 500));
      assert.equal(
        docx.headers.get("content-type"),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      );
      const docxPath = path.join(temp, "rich-rev1.docx");
      fs.writeFileSync(docxPath, docx.buffer);
      const docxEntries = unzipList(docxPath);
      for (const part of [
        "[Content_Types].xml",
        "_rels/.rels",
        "word/document.xml",
        "word/styles.xml",
        "word/numbering.xml",
        "word/_rels/document.xml.rels",
      ]) {
        assert.ok(docxEntries.includes(part), `docx 缺少部件 ${part}`);
      }
      assert.ok(
        docxEntries.some((name) => /^word\/media\/.+\.png$/.test(name)),
        "docx 必须内嵌图片二进制",
      );
      const documentXml = unzipText(docxPath, "word/document.xml");
      for (const marker of [
        "<w:tbl>",
        "w:gridSpan",
        "w:vMerge",
        "<w:shd",
        "<m:oMath",
        "<w:drawing>",
        "<w:bookmarkStart",
        'w:pStyle w:val="Heading1"',
        'w:pStyle w:val="Heading3"',
        "<w:numPr>",
      ]) {
        assert.ok(documentXml.includes(marker), `docx document.xml 缺少 ${marker}`);
      }
      const docxPlain = docxText(docxPath);
      for (const marker of [
        "全要素导出样例",
        "合并表头（跨两列）",
        "片段精确修订 1 的正文",
        "被 documentRef 引用的目标段落正文。",
        "第一步：准备环境",
        "展开查看细节",
      ]) {
        assert.ok(docxPlain.includes(marker), `docx 正文缺少 ${marker}`);
      }
      const docxWarnings = JSON.parse(
        docx.headers.get("x-docfabric-export-warnings") ?? "[]",
      );
      exported.docx = {
        entries: docxEntries.length,
        bytes: docx.buffer.length,
        warnings: docxWarnings,
      };

      // -- PDF（异步 worker + 真实 typst）
      const created = await ok(
        adminCookie,
        "POST",
        `/documents/${richDoc.documentId}/export-jobs`,
        {
          locale: "zh-CN",
          source: "revision",
          revision: richDoc.revision,
          pdfOptions: {
            paperSize: "A4",
            includeCover: false,
            includeToc: false,
            numberSections: false,
          },
        },
      );
      assert.equal(created.body.jobType, "export_document_pdf");
      const job = await pollJob(adminCookie, created.body.jobId, 240000);
      assert.equal(job.status, "succeeded", JSON.stringify(job).slice(0, 800));
      const artifact = await api(
        adminCookie,
        "GET",
        `/transfer-jobs/${job.jobId}/artifact`,
      );
      assert.equal(artifact.status, 200);
      assert.equal(artifact.headers.get("content-type"), "application/pdf");
      const pdfPath = path.join(temp, "rich-rev1.pdf");
      fs.writeFileSync(pdfPath, artifact.buffer);
      assert.equal(artifact.buffer.subarray(0, 5).toString("ascii"), "%PDF-");
      const pdfInfo = command("pdfinfo", [pdfPath]);
      assert.match(pdfInfo, /Pages:\s+[1-9]/);
      const pdfText = command("pdftotext", ["-layout", pdfPath, "-"]);
      for (const marker of [
        "全要素导出样例",
        "合并表头（跨两列）",
        "片段精确修订 1 的正文",
        "被 documentRef 引用的目标段落正文。",
        "第一步：准备环境",
        "展开查看细节",
      ]) {
        assert.ok(pdfText.includes(marker), `PDF 文本缺少 ${marker}`);
      }
      assert.ok(
        !pdfText.includes("SECRET-BODY-MARKER"),
        "PDF 不得混入无权文档内容",
      );
      exported.pdf = {
        pages: Number(/Pages:\s+(\d+)/.exec(pdfInfo)?.[1] ?? 0),
        bytes: artifact.buffer.length,
        mediaType: artifact.headers.get("content-type"),
      };

      // -- 历史 Revision：#2（简版）三格式必须与 #1 内容不同
      const historyMd = await api(
        adminCookie,
        "POST",
        `/documents/${richDoc.documentId}/export`,
        { format: "markdown", locale: "zh-CN", source: "revision", revision: richRev2 },
      );
      assert.equal(historyMd.status, 200);
      assert.equal(
        (historyMd.headers.get("content-type") ?? "").split(";")[0].trim(),
        "text/markdown",
        "无图历史修订 Markdown 直出 .md",
      );
      const historyText = historyMd.buffer.toString("utf8");
      assert.ok(historyText.includes("第二修订的正文"));
      assert.ok(
        !historyText.includes("合并表头（跨两列）"),
        "历史修订 #2 不得包含 #1 的正文",
      );

      const historyDocx = await api(
        adminCookie,
        "POST",
        `/documents/${richDoc.documentId}/export`,
        { format: "docx", locale: "zh-CN", source: "revision", revision: richRev2 },
      );
      assert.equal(historyDocx.status, 200);
      const historyDocxPath = path.join(temp, "rich-rev2.docx");
      fs.writeFileSync(historyDocxPath, historyDocx.buffer);
      assert.ok(
        docxText(historyDocxPath).includes("第二修订的正文"),
        "历史修订 DOCX 内容必须来自 #2",
      );

      // 已批准 / 当前草稿来源同样可用
      const approvedMd = await api(
        adminCookie,
        "POST",
        `/documents/${richDoc.documentId}/export`,
        { format: "markdown", locale: "zh-CN", source: "approved", revision: null },
      );
      assert.equal(approvedMd.status, 200);
      const draftExport = await api(
        adminCookie,
        "POST",
        `/documents/${richDoc.documentId}/export`,
        { format: "markdown", locale: "zh-CN", source: "working_copy", revision: null },
      );
      assert.equal(draftExport.status, 200, "working_copy 来源导出成功");
      assert.equal(
        (draftExport.headers.get("content-type") ?? "").split(";")[0].trim(),
        "text/markdown",
        "无图草稿直出 .md（当前草稿为第二修订简版正文）",
      );
      assert.ok(draftExport.raw.includes("第二修订的正文"));

      entry.probe = exported;
      run.artifacts.push({ scene: 1, ...exported });
      markPass(
        "S1 单篇 20 类块：Markdown/ZIP + OOXML DOCX（OMML/合并单元格/图片）+ 真实 Typst PDF + 历史修订 #2 三格式",
        exported,
      );
    },
  );

  /* ================================================================ Scene 2 */
  await scene(
    { id: 2, title: "整库带目录 Typst PDF（封面/页眉页脚/编号/目录/书签/跨文档跳转）" },
    async (entry) => {
      // 用 editor 发起：editor 对「受限机密文档」无读权限，因此同一份产物
      // 同时验证出版质量与「无权文档 100% 零泄露」。
      const created = await ok(editorCookie, "POST", `/spaces/${spaceId}/export-jobs`, {
        format: "pdf",
        locale: "zh-CN",
        contentMode: "approved",
        rootNodeId: null,
        pdfOptions: {
          paperSize: "A4",
          includeCover: true,
          coverTitle: "DocFabric 产品手册",
          coverSubtitle: "阶段 1 导出联合验收",
          coverLogoAssetId: logoAsset,
          includeToc: true,
          tocDepth: 3,
          numberSections: true,
          headerText: "内部技术参考文档",
          footerText: "机密等级：内部公开",
        },
      });
      assert.equal(created.body.jobType, "export_space_pdf");
      const job = await pollJob(editorCookie, created.body.jobId, 300000);
      assert.equal(job.status, "succeeded", JSON.stringify(job).slice(0, 1200));
      assert.equal(job.progressTotal >= 4, true, `progressTotal=${job.progressTotal}`);
      const artifact = await api(
        editorCookie,
        "GET",
        `/transfer-jobs/${job.jobId}/artifact`,
      );
      assert.equal(artifact.status, 200);
      const pdfPath = path.join(temp, "handbook.pdf");
      fs.writeFileSync(pdfPath, artifact.buffer);
      const pdfInfo = command("pdfinfo", [pdfPath]);
      const pages = Number(/Pages:\s+(\d+)/.exec(pdfInfo)?.[1] ?? 0);
      assert.ok(pages >= 4, `整库 PDF 页数 ${pages} 应 ≥ 4`);

      const text = command("pdftotext", ["-layout", pdfPath, "-"]);
      assert.ok(text.includes("DocFabric 产品手册"), "封面主标题");
      assert.ok(text.includes("阶段 1 导出联合验收"), "封面副标题");
      assert.ok(text.includes("目录"), "必须含目录页");
      assert.match(
        text,
        /指南[^\n]{0,600}?[0-9]+/,
        "目录必须带真实页码",
      );
      assert.ok(text.includes("内部技术参考文档"), "页眉文案");
      assert.ok(text.includes("机密等级：内部公开"), "页脚文案");
      assert.match(text, /第\s*\d+\s*页\s*\/\s*共\s*\d+\s*页/, "页脚页码");
      assert.ok(text.includes("安装步骤"), "子文档标题");
      assert.ok(text.includes("全要素示意图") || text.includes("全要素"), "全要素文档");
      assert.ok(
        !text.includes("SECRET-BODY-MARKER") && !text.includes("受限机密"),
        "整库 PDF 零泄露无权文档",
      );

      // 书签树
      const outline = command("mutool", ["show", pdfPath, "outline"]);
      const outlineLines = outline.split("\n").filter(Boolean);
      assert.ok(outlineLines.length >= 4, `书签条目 ${outlineLines.length}`);
      assert.ok(/指南/.test(outline), outline);
      assert.ok(/快速开始/.test(outline), outline);
      // 章节编号：编号写入标题文本（如 "1 指南"、"1.1 快速开始"）。
      assert.match(outline, /\b1(\.\d+)*\s+\S/, `章节自动编号: ${outline}`);
      const levels = new Set(
        outlineLines.map((line) => (line.match(/^[+|]*\t*/)?.[0] ?? "").length),
      );
      assert.ok(
        outlineLines.some((line) => line.includes("安装步骤")),
        "书签包含子文档",
      );

      // 内部跳转注解
      const qdf = path.join(temp, "handbook.qdf.pdf");
      command("qpdf", ["--qdf", "--object-streams=disable", pdfPath, qdf]);
      const qdfBytes = fs.readFileSync(qdf);
      const linkCount = (qdfBytes.toString("latin1").match(/\/Subtype \/Link/g) ?? [])
        .length;
      assert.ok(linkCount >= 2, `PDF 内部跳转注解 ${linkCount}`);
      const dests = [
        ...qdfBytes.toString("latin1").matchAll(/\((blk-[A-Za-z0-9_-]+|doc-[A-Za-z0-9_-]+)\)/g),
      ].map((match) => match[1]);
      assert.ok(dests.length >= 2, `书签目标 ${dests.join(",")}`);

      // 中文与公式渲染（字体嵌入 + 文本可提取）
      const fonts = command("pdffonts", [pdfPath]);
      assert.match(fonts, /NotoSansCJK|Noto Serif CJK|NotoSans/i, fonts);
      entry.probe = {
        pages,
        bytes: artifact.buffer.length,
        outlineEntries: outlineLines.length,
        outlineLevels: levels.size,
        links: linkCount,
        dests: dests.slice(0, 6),
        jobId: job.jobId,
      };
      run.artifacts.push({ scene: 2, ...entry.probe });
      markPass(
        `S2 整库 PDF：${pages} 页 / 封面+Logo+页眉页脚+章节编号+真实页码目录+${outlineLines.length} 书签+${linkCount} 内部跳转 / 中文字体嵌入`,
        entry.probe,
      );
    },
  );

  /* ================================================================ Scene 3 */
  await scene(
    { id: 3, title: "整库 Word ZIP / Markdown ZIP 对称结构与相对链接" },
    async (entry) => {
      const probes = {};
      for (const [format, ext] of [
        ["markdown_zip", ".md"],
        ["docx_zip", ".docx"],
      ]) {
        // 以 editor 身份导出：其不可读的「受限机密文档」必须零泄露。
        const created = await ok(editorCookie, "POST", `/spaces/${spaceId}/export-jobs`, {
          format,
          locale: "zh-CN",
          contentMode: "approved",
          rootNodeId: null,
          pdfOptions: null,
        });
        const job = await pollJob(editorCookie, created.body.jobId, 300000);
        assert.equal(job.status, "succeeded", JSON.stringify(job).slice(0, 800));
        const artifact = await api(
          editorCookie,
          "GET",
          `/transfer-jobs/${job.jobId}/artifact`,
        );
        assert.equal(artifact.status, 200);
        assert.equal(artifact.headers.get("content-type"), "application/zip");
        const zipPath = path.join(temp, `handbook-${format}.zip`);
        fs.writeFileSync(zipPath, artifact.buffer);
        const entries = unzipList(zipPath);
        probes[format] = { entries, bytes: artifact.buffer.length, jobId: job.jobId };

        // 目录类文档：<name>/<name>.ext 对称结构
        assert.ok(
          entries.includes(`快速开始/快速开始${ext}`),
          `${format} 缺少目录类文档对称路径: ${entries.join(",")}`,
        );
        assert.ok(
          entries.includes(`快速开始/安装步骤${ext}`),
          `${format} 缺少子文档路径`,
        );
        assert.ok(entries.includes(`指南/发布说明${ext}`), `${format} 缺少叶子文档`);
        assert.ok(entries.includes(`全要素导出样例${ext}`), `${format} 缺少全要素文档`);
        assert.ok(entries.includes(`引用目标${ext}`), `${format} 缺少引用目标`);
        // 空目录剪枝
        assert.ok(
          !entries.some((name) => name.startsWith("空目录待剪枝")),
          `${format} 未剪枝空目录`,
        );
        // 零泄露
        assert.ok(
          !entries.some(
            (name) => name.includes("受限机密") || name.includes("SECRET-BODY"),
          ),
          `${format} 泄露受限文档`,
        );
        // approved 跳过项
        assert.ok(
          !entries.some(
            (name) => name.includes("仅草稿文档") || name.includes("英文专属"),
          ),
          `${format} 不应包含 approved 模式跳过项`,
        );

        if (format === "markdown_zip") {
          assert.ok(
            entries.some((name) => /^assets\/.+\.png$/.test(name)),
            "Markdown ZIP 必须含 assets/ 图片",
          );
          const quick = unzipText(zipPath, "快速开始/快速开始.md");
          // 目录类文档与其子文档正文各自是独立修订：容器文档的 #2 修订
          // 已回填真实 documentLink，因此必须渲染为同目录相对链接。
          assert.match(
            quick,
            /\]\((?:\.[/])?安装步骤\.md(?:#[^)]+)?\)/,
            `目录类文档跨文档链接应为同目录相对路径: ${quick.slice(0, 600)}`,
          );
          const install = unzipText(zipPath, "快速开始/安装步骤.md");
          // 容器文档目录层数为 1（快速开始/），图片位于导出根 assets/：
          // 子文档引用必须是 ../assets/ 相对路径。
          assert.match(
            install,
            /!\[[^\]]*\]\(\.\.\/assets\//,
            `子文档图片应为 ../assets/ 相对路径: ${install}`,
          );
          const rich = unzipText(zipPath, "全要素导出样例.md");
          assert.match(
            rich,
            /\]\((?:\.[/])?引用目标\.md(?:#[^)]+)?\)/,
            `跨文档链接为同层相对路径: ${rich.slice(0, 800)}`,
          );
        } else {
          for (const docPath of [
            "快速开始/快速开始.docx",
            "全要素导出样例.docx",
          ]) {
            const local = path.join(temp, "docx-check.docx");
            fs.writeFileSync(local, unzipRead(zipPath, docPath));
            const parts = unzipList(local);
            for (const part of [
              "[Content_Types].xml",
              "word/document.xml",
              "word/styles.xml",
            ]) {
              assert.ok(parts.includes(part), `${docPath} 缺少 ${part}`);
            }
          }
        }
      }
      entry.probe = {
        markdown: probes.markdown_zip.entries.length,
        docx: probes.docx_zip.entries.length,
        markdownEntries: probes.markdown_zip.entries,
      };
      run.artifacts.push({
        scene: 3,
        markdownEntries: probes.markdown_zip.entries.length,
        docxEntries: probes.docx_zip.entries.length,
      });
      markPass(
        "S3 整库 ZIP 对称：<name>/<name>.ext、空目录剪枝、相对链接与 assets/、approved 跳过项零混入",
        { markdown: probes.markdown_zip.entries.length, docx: probes.docx_zip.entries.length },
      );
    },
  );

  /* ================================================================ Scene 4 */
  await scene(
    { id: 4, title: "版本/权限/归档/留存矩阵" },
    async (entry) => {
      const matrix = {};

      // -- approved 告警与跳过（editor 视角，无受限文档）
      const approvedJob = await ok(editorCookie, "POST", `/spaces/${spaceId}/export-jobs`, {
        format: "markdown_zip",
        locale: "zh-CN",
        contentMode: "approved",
        rootNodeId: null,
        pdfOptions: null,
      });
      const approvedDone = await pollJob(editorCookie, approvedJob.body.jobId, 300000);
      assert.equal(approvedDone.status, "succeeded");
      const warningCodes = approvedDone.warnings.map((w) => w.code);
      assert.ok(
        warningCodes.includes("no_approved_revision"),
        `approved 模式需 no_approved_revision: ${JSON.stringify(warningCodes)}`,
      );
      assert.ok(
        warningCodes.includes("missing_locale"),
        `approved 模式需 missing_locale: ${JSON.stringify(warningCodes)}`,
      );
      const warnedIds = approvedDone.warnings.flatMap((w) => w.documentIds);
      assert.ok(
        warnedIds.includes(draftOnlyDocId),
        "仅草稿文档需进入结构化告警",
      );
      assert.ok(
        warnedIds.includes(englishOnlyDocId),
        "缺语种文档需进入结构化告警",
      );
      assert.ok(
        !warnedIds.includes(restrictedDoc.documentId),
        "无权文档绝不进入告警清单",
      );
      assert.ok(
        !JSON.stringify(approvedDone).includes(restrictedDoc.documentId),
        "任务视图不得出现无权文档 ID",
      );
      assert.ok(
        !JSON.stringify(approvedDone).includes("受限机密"),
        "任务视图不得出现无权文档标题",
      );
      matrix.approved = {
        warnings: warningCodes,
        progressTotal: approvedDone.progressTotal,
        warnedIds: warnedIds.length,
      };

      // -- latest_draft 收录仅草稿文档
      const draftJob = await ok(adminCookie, "POST", `/spaces/${spaceId}/export-jobs`, {
        format: "markdown_zip",
        locale: "zh-CN",
        contentMode: "latest_draft",
        rootNodeId: null,
        pdfOptions: null,
      });
      const draftDone = await pollJob(adminCookie, draftJob.body.jobId, 300000);
      assert.equal(draftDone.status, "succeeded");
      assert.ok(
        draftDone.progressTotal > approvedDone.progressTotal,
        `latest_draft 应多收录草稿文档（${draftDone.progressTotal} > ${approvedDone.progressTotal}）`,
      );
      const draftZip = path.join(temp, "latest-draft.zip");
      const draftArtifact = await api(
        adminCookie,
        "GET",
        `/transfer-jobs/${draftJob.body.jobId}/artifact`,
      );
      fs.writeFileSync(draftZip, draftArtifact.buffer);
      const draftEntries = unzipList(draftZip);
      assert.ok(
        draftEntries.some((name) => name.includes("仅草稿文档")),
        `latest_draft 应包含仅草稿文档: ${draftEntries.join(",")}`,
      );
      // 管理员可见受限文档（其自身有直接授予），但内容仍按可见范围导出
      const draftText = draftEntries
        .filter((name) => name.endsWith(".md"))
        .map((name) => unzipText(draftZip, name))
        .join("\n");
      assert.ok(
        draftText.includes("SECRET-BODY-MARKER-108"),
        "administrator 自身有直接授权，latest_draft 应包含受限文档",
      );
      matrix.latestDraft = {
        progressTotal: draftDone.progressTotal,
        entries: draftEntries.length,
      };

      // -- 无权文档零泄露：editor 的 latest_draft 也不得出现受限文档
      const editorDraftJob = await ok(
        editorCookie,
        "POST",
        `/spaces/${spaceId}/export-jobs`,
        {
          format: "markdown_zip",
          locale: "zh-CN",
          contentMode: "latest_draft",
          rootNodeId: null,
          pdfOptions: null,
        },
      );
      const editorDraftDone = await pollJob(
        editorCookie,
        editorDraftJob.body.jobId,
        300000,
      );
      assert.equal(editorDraftDone.status, "succeeded");
      assert.equal(
        editorDraftDone.progressTotal,
        approvedDone.progressTotal + 1,
        "editor 只多收录仅草稿文档，不含受限文档",
      );
      assert.ok(
        !JSON.stringify(editorDraftDone).includes(restrictedDoc.documentId),
        "editor 任务视图零泄露受限文档",
      );
      const editorZip = path.join(temp, "editor-draft.zip");
      const editorArtifact = await api(
        editorCookie,
        "GET",
        `/transfer-jobs/${editorDraftJob.body.jobId}/artifact`,
      );
      fs.writeFileSync(editorZip, editorArtifact.buffer);
      const editorText = unzipList(editorZip)
        .filter((name) => name.endsWith(".md"))
        .map((name) => unzipText(editorZip, name))
        .join("\n");
      assert.ok(
        !editorText.includes("SECRET-BODY-MARKER-108") &&
          !editorText.includes("受限机密"),
        "editor 产物零泄露受限文档正文与标题",
      );
      matrix.permissionTrim = {
        editorProgressTotal: editorDraftDone.progressTotal,
        adminProgressTotal: draftDone.progressTotal,
        restrictedLeak: false,
      };

      // -- 单篇无权限：editor 读取受限文档导出 → 404（掩码）
      const deniedSingle = await api(
        editorCookie,
        "POST",
        `/documents/${restrictedDoc.documentId}/export`,
        { format: "markdown", locale: "zh-CN", source: "approved", revision: null },
      );
      assert.equal(deniedSingle.status, 404, "无权单篇导出按合同掩码 404");
      matrix.singleDenied = deniedSingle.status;

      // -- Viewer：单篇可导出、整库 403
      const viewerSingle = await api(
        viewerCookie,
        "POST",
        `/documents/${targetDoc.documentId}/export`,
        { format: "markdown", locale: "zh-CN", source: "approved", revision: null },
      );
      assert.equal(viewerSingle.status, 200, "Viewer 单篇导出必须允许");
      const viewerBulk = await api(viewerCookie, "POST", `/spaces/${spaceId}/export-jobs`, {
        format: "pdf",
        locale: "zh-CN",
        contentMode: "approved",
        rootNodeId: null,
        pdfOptions: null,
      });
      assert.equal(viewerBulk.status, 403, "Viewer 整库导出必须 403");
      matrix.viewer = {
        single: viewerSingle.status,
        bulk: viewerBulk.status,
      };

      // -- 非发起人下载 403 / 管理员 200 / 发起人 200
      const viewerJob = await ok(viewerCookie, "POST", `/documents/${targetDoc.documentId}/export-jobs`, {
        locale: "zh-CN",
        source: "approved",
        revision: null,
        pdfOptions: { paperSize: "A4", includeCover: false, includeToc: false, numberSections: false },
      });
      const viewerDone = await pollJob(viewerCookie, viewerJob.body.jobId, 240000);
      assert.equal(viewerDone.status, "succeeded");
      const byEditor = await api(
        editorCookie,
        "GET",
        `/transfer-jobs/${viewerJob.body.jobId}/artifact`,
      );
      assert.equal(byEditor.status, 403, "非发起人（editor）下载必须 403");
      const byAdmin = await api(
        adminCookie,
        "GET",
        `/transfer-jobs/${viewerJob.body.jobId}/artifact`,
      );
      assert.equal(byAdmin.status, 200, "项目管理员下载必须 200");
      const byViewer = await api(
        viewerCookie,
        "GET",
        `/transfer-jobs/${viewerJob.body.jobId}/artifact`,
      );
      assert.equal(byViewer.status, 200, "发起人下载必须 200");
      // 其他项目成员不可见该任务（跨项目 404）
      matrix.download = { editor: byEditor.status, admin: byAdmin.status, viewer: byViewer.status };

      // -- 已归档 Space / 已归档 Project 仍可导出
      const archivedSpaceJob = await ok(
        adminCookie,
        "POST",
        `/spaces/${spaceArchivedId}/export-jobs`,
        {
          format: "pdf",
          locale: "zh-CN",
          contentMode: "approved",
          rootNodeId: null,
          pdfOptions: {
            paperSize: "A4",
            includeCover: true,
            coverTitle: "归档留存手册",
            includeToc: true,
            numberSections: true,
            headerText: "归档留存",
            footerText: "归档留存",
          },
        },
      );
      const archivedSpaceDone = await pollJob(
        adminCookie,
        archivedSpaceJob.body.jobId,
        300000,
      );
      assert.equal(
        archivedSpaceDone.status,
        "succeeded",
        `归档 Space 导出失败: ${JSON.stringify(archivedSpaceDone.errorCode)}`,
      );
      const archivedSpaceZipJob = await ok(
        adminCookie,
        "POST",
        `/spaces/${spaceArchivedId}/export-jobs`,
        {
          format: "markdown_zip",
          locale: "zh-CN",
          contentMode: "approved",
          rootNodeId: null,
          pdfOptions: null,
        },
      );
      const archivedSpaceZipDone = await pollJob(
        adminCookie,
        archivedSpaceZipJob.body.jobId,
        300000,
      );
      assert.equal(archivedSpaceZipDone.status, "succeeded");
      const archivedZipPath = path.join(temp, "archived-space.zip");
      const archivedZipBytes = await api(
        adminCookie,
        "GET",
        `/transfer-jobs/${archivedSpaceZipJob.body.jobId}/artifact`,
      );
      fs.writeFileSync(archivedZipPath, archivedZipBytes.buffer);
      assert.ok(
        unzipList(archivedZipPath).some((name) => name.includes("归档空间留存文档")),
        "归档 Space 产物需含留存文档",
      );

      const project2Job = await ok(adminCookie, "POST", `/spaces/${space2Id}/export-jobs`, {
        format: "markdown_zip",
        locale: "zh-CN",
        contentMode: "approved",
        rootNodeId: null,
        pdfOptions: null,
      });
      const project2Done = await pollJob(adminCookie, project2Job.body.jobId, 300000);
      assert.equal(
        project2Done.status,
        "succeeded",
        `归档 Project 导出失败: ${project2Done.errorCode}`,
      );
      matrix.archived = {
        spacePdf: archivedSpaceDone.status,
        spaceZip: archivedSpaceZipDone.status,
        projectZip: project2Done.status,
      };

      // -- 24h 留存过期：真实 worker 清理 → 410 GONE
      const expireTarget = structuredClone(draftDone);
      query(`
        UPDATE document_transfer_jobs SET expires_at=clock_timestamp()
         WHERE id='${expireTarget.jobId}';
      `);
      const expired = await waitFor(
        "worker retention sweep marks expired",
        async () => {
          const row = await api(
            adminCookie,
            "GET",
            `/transfer-jobs/${expireTarget.jobId}`,
          );
          return row.body?.status === "expired" ? row.body : null;
        },
        60000,
        500,
      );
      assert.equal(expired.artifact?.downloadAvailable, false);
      const gone = await api(
        adminCookie,
        "GET",
        `/transfer-jobs/${expireTarget.jobId}/artifact`,
      );
      assert.equal(gone.status, 410, "过期制品下载必须 410");
      assert.equal(gone.body?.code, "TRANSFER_ARTIFACT_EXPIRED");
      const storageKey = query(
        `SELECT artifact_storage_key FROM document_transfer_jobs WHERE id='${expireTarget.jobId}'`,
      );
      assert.ok(storageKey.startsWith("p2t108/transfer/exports/"));
      const objectResponse = await s3Request({
        method: "GET",
        canonicalPath: s3Path(bucket, storageKey),
        body: Buffer.alloc(0),
        contentType: "application/octet-stream",
      });
      assert.equal(
        objectResponse.status,
        404,
        `清理后 RustFS 对象必须已删除（实际 ${objectResponse.status}）`,
      );
      matrix.retention = {
        status: expired.status,
        downloadAvailable: expired.artifact?.downloadAvailable,
        download: gone.status,
        objectStatus: objectResponse.status,
      };

      entry.probe = matrix;
      run.artifacts.push({ scene: 4, matrix });
      markPass(
        "S4 版本/权限/归档/留存矩阵全绿：approved 告警+跳过、无权零泄露、Viewer 403、下载鉴权、归档可导出、过期 410 + 对象删除",
        matrix,
      );
    },
  );

  /* ================================================================ Scene 5 */
  await scene(
    { id: 5, title: "视口与无障碍矩阵（1440/390 × 浅/深）+ 键盘焦点" },
    async (entry) => {
      const viewports = [
        { name: "1440x900", width: 1440, height: 900 },
        { name: "390x844", width: 390, height: 844 },
      ];
      const themes = [
        { id: "pine", appearance: "light" },
        { id: "midnight", appearance: "dark" },
      ];

      // Viewer 的整库入口必须隐藏（UI 与服务端一致）
      {
        const context = await browser.newContext({
          viewport: { width: 1440, height: 900 },
        });
        const page = await loginThroughUi(context, viewerEmail);
        await navigate(page, spaceUrl);
        await page.waitForTimeout(1500);
        const hidden = await page.evaluate(() => ({
          compact: document.querySelectorAll('[data-testid="space-export-btn"]').length,
          detail: document.querySelectorAll('[data-testid="space-detail-export-btn"]').length,
          subtree: document.querySelectorAll('[data-testid^="tree-export-subtree-"]').length,
        }));
        assert.equal(hidden.compact, 0, "Viewer 不显示空间紧凑顶栏导出入口");
        assert.equal(hidden.detail, 0, "Viewer 不显示空间详情导出入口");
        assert.equal(hidden.subtree, 0, "Viewer 不显示目录树导出子树入口");
        await context.close();
      }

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
            modal: null,
            drawer: null,
            axe: {},
            focusRestored: false,
            escapeClosed: false,
            errors,
          };
          await navigate(page, spaceUrl);
          // 目录树在 <lg 断点滑入抽屉，移动端锚定紧凑顶栏（始终可见）。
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

          // 打开整库导出弹窗（紧凑顶栏入口在 390 下可能触发移动抽屉，退化为详情入口）
          // 窄视口用紧凑顶栏入口（详情页头在该断点折叠），宽视口用详情页头。
          let opener = page.locator('[data-testid="space-export-btn"]');
          if ((await opener.count()) === 0 || viewport.width >= 1024) {
            const detail = page.locator('[data-testid="space-detail-export-btn"]');
            if ((await detail.count()) > 0) opener = detail;
          }
          assert.ok((await opener.count()) > 0, "整库导出入口存在");
          await opener.first().click();
          const openedFrom = await opener.first().getAttribute("data-testid");
          await page
            .locator('[data-testid="export-space-form"]')
            .waitFor({ timeout: 20000 });
          await settleAnimations(page);
          row.modal = await overflowMetrics(page, '[data-testid="export-space-form"]');
          assert.equal(
            row.modal.documentOverflowPx,
            0,
            `${viewport.name}/${theme.id}: 导出弹窗无页面级横向溢出 (${JSON.stringify(row.modal.offenders)})`,
          );
          row.axe.modal = await axeZero(
            page,
            `${viewport.name}/${theme.id} export modal`,
            '[role="dialog"]',
          );

          // Escape 关闭 + 焦点恢复
          await page.keyboard.press("Escape");
          await page
            .locator('[data-testid="export-space-form"]')
            .waitFor({ state: "detached", timeout: 15000 });
          await page.waitForTimeout(300);
          row.escapeClosed = true;
          row.focusRestored = await page.evaluate(
            () => document.activeElement?.getAttribute("data-testid") ?? null,
          );
          assert.equal(
            String(row.focusRestored),
            String(openedFrom),
            `${viewport.name}/${theme.id}: Escape 关闭后焦点恢复到导出入口 (${row.focusRestored})`,
          );

          // 任务抽屉
          await page.locator('[data-testid="topbar-transfer-jobs-btn"]').click();
          await page
            .locator('[data-testid="transfer-jobs-drawer"]')
            .waitFor({ timeout: 20000 });
          await page.waitForTimeout(800);
          row.drawer = await overflowMetrics(
            page,
            '[data-testid="transfer-jobs-drawer"]',
          );
          assert.equal(
            row.drawer.documentOverflowPx,
            0,
            `${viewport.name}/${theme.id}: 任务抽屉无页面级横向溢出 (${JSON.stringify(row.drawer.offenders)})`,
          );
          assert.equal(
            row.drawer.rootOverflowPx,
            0,
            `${viewport.name}/${theme.id}: 任务抽屉内部无横向溢出`,
          );
          row.axe.drawer = await axeZero(
            page,
            `${viewport.name}/${theme.id} transfer drawer`,
            '[data-testid="transfer-jobs-drawer"]',
          );
          await page.keyboard.press("Escape");
          await page
            .locator('[data-testid="transfer-jobs-drawer"]')
            .waitFor({ state: "detached", timeout: 15000 });
          await page.waitForTimeout(300);
          row.drawerFocusRestored = await page.evaluate(
            () => document.activeElement?.getAttribute("data-testid") ?? null,
          );
          assert.equal(
            row.drawerFocusRestored,
            "topbar-transfer-jobs-btn",
            `${viewport.name}/${theme.id}: 抽屉关闭后焦点回到顶栏入口`,
          );

          assert.deepEqual(
            errors,
            [],
            `${viewport.name}/${theme.id}: 0 pageerror / 0 console.error (${errors.join(" | ")})`,
          );
          row.passed =
            row.modal.documentOverflowPx === 0 &&
            row.drawer.documentOverflowPx === 0 &&
            row.axe.modal.critical === 0 &&
            row.axe.modal.serious === 0 &&
            row.axe.drawer.critical === 0 &&
            row.axe.drawer.serious === 0 &&
            row.escapeClosed &&
            errors.length === 0;
          run.responsiveMatrix.push(row);
          await shot(page, `P2-T108-s5-${viewport.name}-${theme.id}`);
          markPass(
            `S5 ${viewport.name}/${theme.id}: 0 横向溢出 + axe 0 critical/serious + 0 pageerror + Escape 关闭与焦点恢复`,
            {
              appearance: row.appearance,
              focus: row.focusRestored,
              drawerFocus: row.drawerFocusRestored,
            },
          );
          await context.close();
        }
      }
      assert.equal(
        run.responsiveMatrix.every((row) => row.passed),
        true,
        "全部视口 × 主题组合通过",
      );
      entry.rows = run.responsiveMatrix.length;
    },
  );

  /* ================================================================ Scene 6 */
  await scene(
    { id: 6, title: "backend.Dockerfile 双目标与离线 Typst 编译" },
    async (entry) => {
      if (!serverImageOk || !workerImageOk) {
        markUnverified(
          "S6 容器双目标",
          `镜像未构建成功 server=${serverImageOk} worker=${workerImageOk}`,
        );
        return;
      }
      // server：distroless 零 shell
      const shellProbe = spawnSync(
        "docker",
        ["run", "--rm", "--entrypoint", "/bin/sh", serverImage, "-c", "true"],
        { encoding: "utf8" },
      );
      assert.notEqual(shellProbe.status, 0, "server 镜像不得含 /bin/sh");
      assert.match(
        `${shellProbe.stderr}${shellProbe.stdout}`,
        /no such file or directory|executable file not found/i,
        "server 镜像必须报告无 shell",
      );
      const serverUser = docker([
        "image",
        "inspect",
        "--format",
        "{{.Config.User}}",
        serverImage,
      ]);
      assert.match(
        serverUser,
        /^(65532|nonroot)$/,
        `server 镜像必须非 root 运行，实际 ${serverUser}`,
      );
      entry.server = { user: serverUser, hasShell: false };

      // worker：离线 typst 编译（--network none + 真实生成器产物）
      const workerUser = docker([
        "image",
        "inspect",
        "--format",
        "{{.Config.User}}",
        workerImage,
      ]);
      assert.equal(workerUser, "65532:65532", "worker 镜像以 65532 非 root 运行");

      // 用生产生成器的官方 dump 钩子产出单篇 + 整库 .typ 包，再在同镜像
      // `--network none` 下真实 compile（真实 DB 路径已由 S1-S3 的 Worker 覆盖）。
      const dumpDir = path.join(temp, "typst-dump");
      command(
        goBin,
        [
          "test",
          "-count=1",
          "-run",
          "TestRealTypstCompileIfAvailable",
          "./internal/transfer/typst/",
        ],
        {
          cwd: path.join(root, "backend"),
          env: { ...process.env, DOCFABRIC_TYPST_DUMP_DIR: dumpDir },
        },
      );
      assert.ok(fs.existsSync(path.join(dumpDir, "book", "main.typ")));
      assert.ok(fs.existsSync(path.join(dumpDir, "single", "main.typ")));
      const offlineOut = path.join(temp, "typst-offline");
      fs.mkdirSync(offlineOut, { recursive: true });
      const offline = command("docker", [
        "run",
        "--rm",
        "--network",
        "none",
        "--entrypoint",
        "/bin/sh",
        "-v",
        `${dumpDir}:/dump:ro`,
        "-v",
        `${offlineOut}:/out`,
        workerImage,
        "-c",
        [
          "set -e",
          "cp -r /dump/book /tmp/book",
          "cp -r /dump/single /tmp/single",
          "/usr/local/bin/typst compile --root /tmp/book /tmp/book/main.typ /out/book.pdf",
          "/usr/local/bin/typst compile --root /tmp/single /tmp/single/main.typ /out/single.pdf",
          "/usr/local/bin/typst --version",
        ].join(" && "),
      ]);
      const bookPdf = path.join(offlineOut, "book.pdf");
      const singlePdf = path.join(offlineOut, "single.pdf");
      assert.ok(fs.existsSync(bookPdf), "离线整库 PDF 未生成");
      assert.ok(fs.existsSync(singlePdf), "离线单篇 PDF 未生成");
      const bookInfo = command("pdfinfo", [bookPdf]);
      assert.match(bookInfo, /Pages:\s+[1-9]/);
      const bookOutline = command("mutool", ["show", bookPdf, "outline"]);
      assert.ok(bookOutline.trim().length > 0, "离线整库 PDF 书签树为空");
      const bookText = command("pdftotext", ["-layout", bookPdf, "-"]);
      assert.ok(bookText.includes("目录"), "离线 PDF 缺少目录");
      assert.match(bookText, /第\s*\d+\s*页\s*\/\s*共\s*\d+\s*页/, "离线 PDF 缺少页码");
      entry.worker = {
        user: workerUser,
        image: workerImage,
        typst: /typst 0\.15\.1/.exec(offline)?.[0] ?? null,
        bookPages: Number(/Pages:\s+(\d+)/.exec(bookInfo)?.[1] ?? 0),
        bookOutline: bookOutline.split("\n").filter(Boolean).length,
        mediaType: "application/pdf",
        networkMode: "none",
      };
      run.containers.workerOffline = entry.worker;
      markPass(
        `S6 双目标：server ${serverUser} distroless 零 shell；worker ${workerUser} 在 --network none 下真实 typst 0.15.1 编译整库/单篇 PDF`,
        entry.worker,
      );
    },
  );

  /* ================================================================ Scene 7 */
  await scene({ id: 7, title: "零写入与零契约边界核对" }, async (entry) => {
    // 导出全程不得生成 Revision / Editorial 决策。
    const revisionsAfter = query(
      `SELECT count(*) FROM document_revisions WHERE document_id IN ('${richDoc.documentId}','${targetDoc.documentId}')`,
    );
    assert.equal(revisionsAfter, "3", "导出不得新增 Revision（2 + 1）");
    const decisions = query(
      `SELECT count(*) FROM document_editorial_decisions WHERE document_id='${richDoc.documentId}'`,
    );
    assert.equal(decisions, "3", "导出不得新增提审/批准决策（submit+approve+submit）");
    // 契约事实不变
    const contractVersion = command("node", [
      "-e",
      "const y=require('node:fs').readFileSync('api/openapi.yaml','utf8');const m=/^\\s*version:\\s*([0-9.]+)/m.exec(y);process.stdout.write(m?m[1]:'')",
    ]);
    assert.equal(contractVersion, "0.88.0", "OpenAPI 版本保持 0.88.0");
    const migrationCount = query(
      "SELECT count(*) FROM schema_migrations",
    );
    assert.equal(migrationCount, "66");
    run.zeroWriteGuard = {
      revisions: Number(revisionsAfter),
      editorialDecisions: Number(decisions),
      openapiVersion: contractVersion,
      migrations: Number(migrationCount),
    };
    markPass(
      "S7 零写入：导出不生成 Revision / 决策；OpenAPI 仍为 0.88.0 / 迁移仍 66",
      run.zeroWriteGuard,
    );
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
    task: "P2-T108",
    epic: "P2-E24",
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
      task: "P2-T108",
      epic: "P2-E24",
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
