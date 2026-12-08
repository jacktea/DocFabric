// @ts-nocheck
// P2-T137: 传统富文本模式、可嵌入编辑器与独立文档对比 —— 全链路联合验收
//
// 两大部分：
//   A. 独立外部宿主（零 Tailwind / 零 @docfabric/ui，故意注入冲突全局 CSS）
//      S1 React / Vanilla(mountKdocEditor) / <kdoc-editor> Shadow DOM 经典模式
//      S2 整篇 HTML 导入、XSS 剥离、结构化告警与导出回填
//      S3 统一 KdocResourceAdapter 三类图片策略（外部 URL / Base64 / 宿主上传）
//      S4 React / Vanilla(mountKdocDiff) / <kdoc-diff> 三形态对比
//   B. 一次性真实隔离 DocFabric 全栈
//      PostgreSQL 17.2 + RustFS + Meilisearch + 真实 Go Core/Worker +
//      built admin-web（go:embed /admin/）+ site-renderer + Chromium
//      S5 编辑模式切换/偏好/约束/批注/AI/viewer/归档/asset-only/SSRF/导出往返/
//         全站对比入口/Publication 构建与 site-renderer 渲染
//      S6 契约冻结与隔离边界复核
//
// 机读报告：docs/issues/evidence/P2-T137-report.json（多轮追加 runs[]）
// 截图：docs/issues/evidence/screenshots/P2-T137/run-*/
//
// 常用环境变量：
//   P2T137_RUN_LABEL=round-1    指定本轮标签
//   P2T137_FRESH=1              重建报告
//   P2T137_SCENES=S1,S2         仅跑指定场景（诊断用）
//   P2T137_SKIP_BUILD=1         复用已构建的包/管理端/Go 二进制（诊断用）
//   P2T137_KEEP_STACK=1         失败时保留容器与临时目录（诊断用）
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";
import { loadOpenAPI } from "../../../scripts/openapi-contract.mjs";
import { startObjectStorage } from "../../../scripts/object-storage.mjs";

const root = process.cwd();
const tag = `docfabric-p2t137-${process.pid}`;
const pgContainer = `${tag}-pg`;
const storageContainer = `${tag}-storage`;
const meiliContainer = `${tag}-meili`;

const stackDb = "p2t137_stack";
const emptyDb = "p2t137_empty";
const bucket = "docfabric-p2t137";

const orgId = "org-p2t137";
const projectId = "prj-p2t137";
const archivedProjectId = "prj-p2t137-arch";
const spaceMainId = "spc-p2t137-main";
const spaceSiteId = "spc-p2t137-site";
const spaceArchivedId = "spc-p2t137-arch";

const adminUserId = "p2t137-admin";
const editorUserId = "p2t137-editor";
const reviewerUserId = "p2t137-reviewer";
const viewerUserId = "p2t137-viewer";
const outsiderUserId = "p2t137-outsider";
const adminEmail = "p2t137-admin@example.com";
const editorEmail = "p2t137-editor@example.com";
const reviewerEmail = "p2t137-reviewer@example.com";
const viewerEmail = "p2t137-viewer@example.com";
const outsiderEmail = "p2t137-outsider@example.com";
const password = "DocFabric-P2-T137-Pass!";

const BODY_MARKER = "EMBEDP2T137ZQ";
const CLASSIC_MARKER = "CLASSICP2T137ZQ";
const AI_MARKER = "AIP2T137ZQ";
const ANN_MARKER = "ANNP2T137ZQ";
const IMPORT_MARKER = "IMPORTP2T137ZQ";

const evidenceDir = path.resolve(root, "docs/issues/evidence");
const screenshotRoot = path.join(evidenceDir, "screenshots", "P2-T137");
const reportPath = path.join(evidenceDir, "P2-T137-report.json");
fs.mkdirSync(screenshotRoot, { recursive: true });

const runLabel = process.env.P2T137_RUN_LABEL ?? null;
const freshReport = process.env.P2T137_FRESH === "1";
const skipBuild = process.env.P2T137_SKIP_BUILD === "1";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t137-"));
const buildDir =
  process.env.P2T137_BUILD_DIR ??
  path.join(root, "node_modules/.cache/p2t137-build");
fs.mkdirSync(buildDir, { recursive: true });
const migrations = loadMigrations();
const goBin = fs.existsSync("/Users/xiaogang/sdk/go1.25.5/bin/go")
  ? "/Users/xiaogang/sdk/go1.25.5/bin/go"
  : fs.existsSync(path.join(process.env.HOME ?? "", ".go/go1.25.5/bin/go"))
    ? path.join(process.env.HOME ?? "", ".go/go1.25.5/bin/go")
    : "go";
const goBinDir = goBin === "go" ? "" : path.dirname(goBin);
const basePathEnv = [
  goBinDir,
  path.join(process.env.HOME ?? "", ".go/go1.25.5/bin"),
  process.env.PATH ?? "",
]
  .filter(Boolean)
  .join(":");
const typstBin = ["/opt/homebrew/bin/typst", "/usr/local/bin/typst"].find(
  (candidate) => fs.existsSync(candidate),
);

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
  migrations: {},
  host: {},
  scenes: [],
  checks: [],
  pageErrors: [],
  unverified: [],
  s1: {},
  s2: {},
  s3: {},
  s4: {},
  s5: {},
  s6: {},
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
  { status: 412, pattern: /\/documents\/.+\/draft(\?|$)/ },
  { status: 422, pattern: /\/assets\/import-url$/ },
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
  const check = { label, detail, at: new Date().toISOString() };
  run.checks.push(check);
  console.log(`PASS [${elapsed()}] ${label}`);
  if (detail !== null) {
    const rendered =
      typeof detail === "string" ? detail : JSON.stringify(detail);
    console.log(`     ${rendered.slice(0, 500)}`);
  }
}

function markUnverified(label, reason) {
  run.unverified.push({ label, reason, scene: currentSceneLabel });
  console.log(`UNVERIFIED [${elapsed()}] ${label}: ${reason}`);
}

/* ----------------------------------------------------------- process & env */

const command = (bin, args, options = {}) => {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(
      `command failed (${result.status}): ${bin} ${args.join(" ")}\n${result.stdout ?? ""}\n${result.stderr ?? ""}`,
    );
  }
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
    `timeout waiting for ${label}${lastError ? `: ${lastError}` : ""}`,
  );
}

const children = [];
function startProcess(label, bin, args, options) {
  const child = spawn(bin, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state = { label, child, output: "" };
  const capture = (chunk) => {
    state.output += chunk.toString();
    if (state.output.length > 128 * 1024) {
      state.output = state.output.slice(-128 * 1024);
    }
  };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  child.on("exit", (code, signal) => {
    if (code !== 0 && code !== null) {
      state.exitCode = code;
      state.signal = signal;
    }
  });
  children.push(state);
  return state;
}

async function stopProcess(state) {
  if (!state?.child || state.child.exitCode !== null) return;
  state.child.kill("SIGTERM");
  try {
    await Promise.race([
      once(state.child, "exit"),
      wait(5000).then(() => state.child.kill("SIGKILL")),
    ]);
  } catch {
    /* already gone */
  }
}

async function freePort() {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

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
      `p2t137-${String(idempotency).padStart(4, "0")}-${crypto.randomUUID()}`;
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

/* ------------------------------------------------------------ KDoc helpers */

const text = (value, marks) => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});
const paragraph = (id, value, marks) => ({
  type: "paragraph",
  id,
  content: value === "" ? [] : [text(value, marks)],
});
const heading = (id, level, value) => ({
  type: "heading",
  id,
  attrs: { level },
  content: value === "" ? [] : [text(value)],
});
const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});
const tableCell = (id, value) => ({
  type: "tableCell",
  id,
  content: [paragraph(`${id}_p`, value)],
});
const tableRow = (id, ...cells) => ({
  type: "tableRow",
  id,
  content: cells,
});
const imageBlock = (id, assetId, altText, width = 480) => ({
  type: "image",
  id,
  attrs: { assetId, altText, width },
});

const CLASSIC_BODY = kdoc(
  heading("p2t137-h1", 1, `经典模式验收文档 ${CLASSIC_MARKER}`),
  paragraph("p2t137-p1", `${BODY_MARKER} 这是一段用于经典工具栏编辑的正文。`),
  {
    type: "bulletList",
    id: "p2t137-list",
    content: [
      {
        type: "listItem",
        id: "p2t137-li1",
        content: [paragraph("p2t137-li1-p", "列表条目一")],
      },
      {
        type: "listItem",
        id: "p2t137-li2",
        content: [paragraph("p2t137-li2-p", "列表条目二")],
      },
    ],
  },
  {
    type: "table",
    id: "p2t137-table",
    content: [
      tableRow(
        "p2t137-tr1",
        tableCell("p2t137-c1", "参数"),
        tableCell("p2t137-c2", "默认值"),
      ),
      tableRow(
        "p2t137-tr2",
        tableCell("p2t137-c3", "端口"),
        tableCell("p2t137-c4", "8080"),
      ),
    ],
  },
);

function siteBody(assetId) {
  return kdoc(
    heading("p2t137-site-h1", 1, `可嵌入编辑器发布文档 ${BODY_MARKER}`),
    paragraph("p2t137-site-p1", "该文档由经典富文本模式保存，并用于 Publication 渲染。"),
    {
      type: "callout",
      id: "p2t137-site-callout",
      attrs: { kind: "info" },
      content: [paragraph("p2t137-site-callout-p", "发布链路同时覆盖普通块与资产图片。")],
    },
    imageBlock("p2t137-site-img", assetId, "发布验收图片", 320),
    {
      type: "table",
      id: "p2t137-site-table",
      content: [
        tableRow(
          "p2t137-site-tr1",
          tableCell("p2t137-site-c1", "字段"),
          tableCell("p2t137-site-c2", "值"),
        ),
        tableRow(
          "p2t137-site-tr2",
          tableCell("p2t137-site-c3", "模式"),
          tableCell("p2t137-site-c4", "classic-full"),
        ),
      ],
    },
  );
}

const AI_BODY = kdoc(
  heading("p2t137-ai-h1", 1, `AI 对比验收文档 ${AI_MARKER}`),
  paragraph("p2t137-ai-p1", "这是一段等待 AI 润色的正文内容。"),
  {
    type: "bulletList",
    id: "p2t137-ai-list",
    content: [
      {
        type: "listItem",
        id: "p2t137-ai-li1",
        content: [paragraph("p2t137-ai-li1-p", "要点一")],
      },
    ],
  },
);

const IMPORT_BODY = kdoc(
  heading("p2t137-import-h1", 1, `导入覆盖验收文档 ${IMPORT_MARKER}`),
  paragraph("p2t137-import-p1", "原始正文内容，用于导入覆盖差异对比。"),
);

/* --------------------------------------------------------------- Playwright */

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
    // 独立宿主页故意加载 example.com 图片以验证外部 URL 轨；DNS 失败是宿主
    // 网络策略，不是产品 pageerror。
    if (
      /cdn\.example\.com/.test(value) ||
      /cdn\.example\.com/.test(source) ||
      /ERR_NAME_NOT_RESOLVED/.test(value) ||
      /net::ERR_FAILED/.test(value)
    ) {
      return;
    }
    const consoleStatus = statusOfConsoleText(value);
    if (
      consoleStatus !== null &&
      isExpectedAbsence(consoleStatus, source)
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
    const url = response.url();
    if (/cdn\.example\.com/.test(url)) return;
    errors.push(`http ${status} ${url}`);
    run.pageErrors.push({
      scene: sceneName(),
      kind: "http",
      text: `${status} ${url}`,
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
  await page.waitForTimeout(120);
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
        nodes: v.nodes.slice(0, 3).map((n) => ({
          html: n.html.slice(0, 180),
          target: n.target,
          data: n.any?.[0]?.data,
        })),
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

async function assertNoOverflow(page, label, tolerance = 1) {
  const metrics = await overflowMetrics(page);
  assert.ok(
    metrics.documentOverflowPx <= tolerance,
    `${label}: horizontal overflow ${metrics.documentOverflowPx}px`,
  );
  return metrics;
}

/* -------------------------------------------------------------- scene glue */

const scenes = [];
const onlyScenes = new Set(
  (process.env.P2T137_SCENES ?? "")
    .split(",")
    .map((name) => name.trim().toUpperCase())
    .filter(Boolean),
);
const sceneEnabled = (id) => onlyScenes.size === 0 || onlyScenes.has(`S${id}`);

async function scene(meta, body) {
  const entry = { id: meta.id, title: meta.title };
  if (!sceneEnabled(meta.id)) {
    entry.status = "skipped";
    entry.skippedReason = "P2T137_SCENES filter";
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
    currentSceneLabel = "setup";
  }
}

/* ------------------------------------------------ independent host (S1-S4) */

async function resolveEsbuild() {
  const pnpmDir = path.join(root, "node_modules/.pnpm");
  const candidates = fs
    .readdirSync(pnpmDir)
    .filter((name) => /^esbuild@\d/.test(name))
    .sort();
  assert.ok(candidates.length > 0, "esbuild must be installed (vite dependency)");
  return path.join(
    pnpmDir,
    candidates[candidates.length - 1],
    "node_modules/esbuild/lib/main.js",
  );
}

const HOST_CONFLICT_CSS = `
* { margin: 0; font-size: 10px; }
table { border: 5px solid red; }
h1, h2, h3 { color: magenta; }
button { background: rgb(255, 165, 0); padding: 14px; border: 3px solid rgb(220, 38, 38); margin: 8px; }
`;

function hostCss() {
  const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
  return [
    read("packages/kdoc-renderer/src/styles.css"),
    read("packages/kdoc-editor/src/core/styles.css"),
    read("packages/kdoc-editor/src/core/theme.css"),
    read("packages/kdoc-diff/src/styles.css"),
  ].join("\n");
}

async function buildHostBundle() {
  const esbuildEntry = await resolveEsbuild();
  const esbuildModule = await import(pathToFileURL(esbuildEntry).href);
  const esbuild = esbuildModule.default ?? esbuildModule;
  const outfile = path.join(temp, "host.js");
  const started = Date.now();
  await esbuild.build({
    entryPoints: [path.join(root, "docs/issues/evidence/P2-T137-host.tsx")],
    bundle: true,
    outfile,
    format: "esm",
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    nodePaths: [path.join(root, "apps/admin-web/node_modules")],
    logLevel: "silent",
  });
  return {
    outfile,
    bytes: fs.statSync(outfile).size,
    seconds: Math.round((Date.now() - started) / 100) / 10,
  };
}

let hostState = null;

async function startHostServer(bundlePath) {
  const css = hostCss();
  const conflict = HOST_CONFLICT_CSS;
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname === "/host.js") {
      response.writeHead(200, { "Content-Type": "text/javascript" });
      response.end(fs.readFileSync(bundlePath));
      return;
    }
    if (url.pathname === "/host.css") {
      response.writeHead(200, { "Content-Type": "text/css" });
      response.end(css);
      return;
    }
    if (url.pathname.startsWith("/katex/dist/")) {
      const relative = url.pathname.slice("/katex/dist/".length);
      const katexRoot = path.join(
        root,
        "packages/kdoc-renderer/node_modules/katex/dist",
      );
      const target = path.resolve(katexRoot, relative);
      if (target.startsWith(katexRoot) && fs.existsSync(target) && fs.statSync(target).isFile()) {
        const extension = path.extname(target);
        const type =
          extension === ".css"
            ? "text/css"
            : extension === ".js"
              ? "text/javascript"
              : extension === ".woff2"
                ? "font/woff2"
                : extension === ".woff"
                  ? "font/woff"
                  : "application/octet-stream";
        response.writeHead(200, { "Content-Type": type });
        response.end(fs.readFileSync(target));
        return;
      }
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>P2-T137 Independent Host</title>
  <style>${css}</style>
  <style>${conflict}</style>
</head>
<body>
  <div id="host"></div>
  <script type="module" src="./host.js"></script>
</body>
</html>`;
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(html);
      return;
    }
    response.writeHead(404);
    response.end("not found");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}` };
}

function hostUrl(scene, theme) {
  return `${hostState.base}/?scene=${scene}&theme=${theme}`;
}

async function openHost(context, scene, theme, label) {
  const { page, errors } = await newPage(context, label);
  await page.goto(hostUrl(scene, theme), { waitUntil: "commit", timeout: 30000 });
  try {
    await waitFor(
      `${label} host ready`,
      async () =>
        (await page.evaluate(() => window.__p2t137?.ready === true)) === true,
      60000,
      100,
    );
  } catch (error) {
    console.error(
      `${label} host did not become ready: ${errors.join(" | ")}; state=${await page.evaluate(() => document.readyState).catch(() => "?")}`,
    );
    throw error;
  }
  await settleAnimations(page);
  return { page, errors };
}

/* ------------------------------------------------------------------ S1 data */

function kdocTypes(doc) {
  return (doc?.content ?? []).map((block) => block.type);
}

function assertKdocDocument(doc, label) {
  assert.equal(doc?.schema, "kdoc", `${label}: schema`);
  assert.equal(doc?.version, 1, `${label}: version`);
  assert.equal(doc?.type, "document", `${label}: type`);
  assert.ok(Array.isArray(doc.content), `${label}: content array`);
}

/* ================================================================ S1 scene */

async function sceneS1() {
  await scene(
    {
      id: 1,
      title:
        "独立外部宿主：React / Vanilla / <kdoc-editor> 经典模式三形态、预设差异、工具栏动作、嵌套禁令与 Shadow DOM 免疫",
    },
    async (entry) => {
      const viewports = [
        { name: "1440x900", width: 1440, height: 900 },
        { name: "390x844", width: 390, height: 844 },
      ];
      const matrix = [];
      for (const theme of ["light", "dark"]) {
        for (const viewport of viewports) {
          const context = await browser.newContext({
            viewport: { width: viewport.width, height: viewport.height },
          });
          const { page, errors } = await openHost(
            context,
            "s1",
            theme,
            `S1-${theme}-${viewport.name}`,
          );

          assert.equal(
            await page.locator("#section-react-standard [data-kdoc-editor]").getAttribute("data-variant"),
            "classic",
            "React classic-standard variant",
          );
          assert.equal(
            await page.locator("#section-react-standard [data-testid=classic-toolbar]").getAttribute("data-preset"),
            "classic-standard",
          );
          assert.equal(
            await page.locator("#section-react-standard [data-testid=classic-insert-components-trigger]").count(),
            0,
            "classic-standard hides insert-components",
          );
          assert.equal(
            await page.locator("#section-react-full [data-testid=classic-toolbar]").getAttribute("data-preset"),
            "classic-full",
          );
          if (viewport.width >= 520) {
            assert.equal(
              await page.locator("#section-react-full [data-testid=classic-insert-components-trigger]").count(),
              1,
              "classic-full exposes insert-components",
            );
          }

          // 工具栏基础/高级动作完备性：三形态均渲染 20 个以上动作控件
          for (const section of ["react-full", "vanilla", "wc"]) {
            const scope =
              section === "wc"
                ? page.locator("#section-wc kdoc-editor")
                : page.locator(`#section-${section}`);
            const actions = await scope
              .locator("[data-classic-action]")
              .evaluateAll((nodes) =>
                [...new Set(nodes.map((n) => n.getAttribute("data-classic-action")))],
              );
            const requiredActions =
              viewport.width >= 960
                ? [
                    "undo",
                    "redo",
                    "block-style",
                    "bold",
                    "italic",
                    "underline",
                    "strike",
                    "code",
                    "font-size",
                    "clear-format",
                    "align",
                    "indent-decrease",
                    "indent-increase",
                    "bulletList",
                    "orderedList",
                    "taskList",
                    "blockquote",
                    "horizontalRule",
                    "link",
                    "image",
                    "table",
                    "insert-components",
                  ]
                : ["undo", "redo", "block-style", "bold", "more"];
            for (const required of requiredActions) {
              assert.ok(
                actions.includes(required),
                `${section} classic toolbar exposes ${required}`,
              );
            }
            if (viewport.width < 520) {
              const moreButton = scope.locator(
                '[data-testid="classic-toolbar-more"]',
              );
              assert.ok(
                (await moreButton.count()) >= 1,
                `${section} narrow breakpoint exposes 更多 menu`,
              );
              await moreButton.click();
              const moreMenu = scope.locator(
                '[data-testid="classic-toolbar-more-menu"]',
              );
              await moreMenu.waitFor({ timeout: 10000 });
              const moreText = (await moreMenu.textContent()) ?? "";
              for (const label of ["删除线", "引用", "分割线"]) {
                assert.match(
                  moreText,
                  new RegExp(label),
                  `${section} narrow 更多 menu contains ${label}`,
                );
              }
              await page.keyboard.press("Escape");
            }
          }

          // 传统模式默认恢复浮动交互：选区气泡 / 表格导轨与弹层 / 组件块浮条 / 图片气泡
          const classicFloat = page.locator("#section-react-full");
          assert.equal(
            await classicFloat.locator(".block-handle").count(),
            0,
            "classic mode keeps block rail/handles disabled",
          );

          await page.evaluate(() =>
            window.__p2t137.s1.handles["react-full"].focus(),
          );
          await page.waitForTimeout(200);
          await page.evaluate(() =>
            window.__p2t137.s1.selectText("react-full", "p", 0, 4),
          );
          await classicFloat
            .locator('.editor-bubble[data-bubble-context="text"]')
            .waitFor({ timeout: 10000 });
          assert.ok(
            (await classicFloat
              .locator('.editor-bubble[data-bubble-context="text"]')
              .count()) >= 1,
            "classic text selection bubble visible",
          );

          await classicFloat
            .locator("td")
            .first()
            .evaluate((el) => el.scrollIntoView({ block: "center" }));
          await page.waitForTimeout(100);
          await classicFloat.locator("td").first().click();
          await classicFloat
            .locator(".table-insert-guide-container")
            .waitFor({ timeout: 10000 });
          assert.equal(
            await classicFloat
              .locator('[data-testid="classic-table-bar"]')
              .count(),
            0,
            "classic top table context bar hidden when floating table guide is enabled",
          );
          const colRail = classicFloat
            .locator('[title*="选中第 1 列"]')
            .first();
          await colRail.dispatchEvent("pointerdown", { button: 0 });
          await page.evaluate(() =>
            window.dispatchEvent(
              new PointerEvent("pointerup", { bubbles: true, button: 0 }),
            ),
          );
          await classicFloat
            .locator(
              '.editor-bubble[data-bubble-context="table"] .table-pop-toolbar',
            )
            .waitFor({ timeout: 10000 });
          assert.ok(
            (await classicFloat.locator(".table-pop-toolbar").count()) >= 1,
            "classic table column selection opens floating TablePopToolbar",
          );

          await classicFloat
            .locator("details")
            .first()
            .evaluate((el) => el.scrollIntoView({ block: "center" }));
          await page.waitForTimeout(100);
          await page.evaluate(() => {
            const details = document.querySelector(
              "#section-react-full details",
            );
            if (details) details.open = true;
          });
          await page.evaluate(() =>
            window.__p2t137.s1.handles["react-full"].focus(),
          );
          await page.waitForTimeout(200);
          await page.evaluate(() =>
            window.__p2t137.s1.selectText("react-full", "details p", 0, 4),
          );
          await classicFloat
            .locator('.block-toolbar [data-testid="details-toolbar"]')
            .waitFor({ timeout: 10000 });
          assert.equal(
            await classicFloat.locator(".kdoc-classic-contextual-slot").count(),
            0,
            "classic floating block toolbar replaces duplicate contextual slot",
          );

          await classicFloat
            .locator("img.image-block-img")
            .first()
            .evaluate((el) => el.scrollIntoView({ block: "center" }));
          await page.waitForTimeout(100);
          await classicFloat.locator("img.image-block-img").first().click();
          await classicFloat
            .locator('.editor-bubble[data-bubble-context="image"]')
            .waitFor({ timeout: 10000 });
          assert.equal(
            await classicFloat
              .locator('[data-testid="classic-image-bar"]')
              .count(),
            0,
            "classic floating image bubble replaces duplicate classic-image-bar",
          );

          // Shadow DOM 样式免疫（冲突 CSS 不穿透）
          const isolation = await page.evaluate(() =>
            window.__p2t137.s1.isolationProbe(),
          );
          assert.equal(isolation.shadow, true);
          assert.equal(isolation.styleInjected, true);
          assert.equal(isolation.portalContainer, true);
          assert.equal(
            isolation.h1FontSize,
            "16px",
            "shadow h1 keeps self-contained font-size",
          );
          assert.ok(
            Number.parseFloat(isolation.h1MarginTop) > 0,
            "shadow h1 keeps self-contained margin",
          );
          assert.equal(
            isolation.tdBorderTopWidth,
            "0px",
            "host table border reset does not pierce Shadow DOM",
          );

          // <kdoc-editor> 事件与编辑能力
          const wcState = await page.evaluate(() => ({
            ready: window.__p2t137.s1.events.wc?.ready,
            changes: window.__p2t137.s1.events.wc?.changes,
          }));
          assert.equal(wcState.ready, true, "kdoc-ready emitted");
          await page.evaluate(() => window.__p2t137.s1.handles.wc.focus());
          await page.waitForTimeout(100);
          await page.keyboard.type("WC");
          await waitFor(
            "kdoc-change after typing",
            async () =>
              (await page.evaluate(
                () => window.__p2t137.s1.events.wc?.changes ?? 0,
              )) >= 1,
            5000,
            100,
          );

          // 非 @layer 全局冲突 button 规则免疫：.kdoc-ui-btn 自持盒模型与外观，不被橙色填充/3px 红框/14px 内边距/8px 外边距污染
          const btnStyle = await page
            .locator('#section-react-full [data-classic-action="bold"]')
            .first()
            .evaluate((el) => {
              const cs = getComputedStyle(el);
              return {
                bg: cs.backgroundColor,
                padTop: cs.paddingTop,
                marginTop: cs.marginTop,
                borderTop: cs.borderTopColor,
              };
            });
          assert.notEqual(
            btnStyle.bg,
            "rgb(255, 165, 0)",
            "editor button resists host global button background",
          );
          assert.notEqual(
            btnStyle.padTop,
            "14px",
            "editor button resists host global button padding",
          );
          assert.equal(
            btnStyle.marginTop,
            "0px",
            "editor button resets host global button margin",
          );

          // 独立无 .editor-page 的 block 形态三载体：自动左侧轨留白、首块表格外置与第 1 列子块手柄不被裁切
          const expectedGutter = viewport.width <= 640 ? "52px" : "64px";
          for (const blockSec of [
            "block-react",
            "block-vanilla",
            "block-wc",
          ]) {
            const shellMetrics = await page.evaluate((id) => {
              const hostEl = document.querySelector(`#section-${id}`);
              const root =
                id === "block-wc"
                  ? hostEl?.querySelector("kdoc-editor")?.shadowRoot
                  : hostEl;
              const shell = root?.querySelector(".kdoc-editor-shell");
              const body = root?.querySelector(".editor-body");
              return {
                hasRail: shell?.getAttribute("data-has-rail"),
                paddingLeft: body ? getComputedStyle(body).paddingLeft : null,
                katexCount: root?.querySelectorAll(".katex").length ?? 0,
                katexErrors: root?.querySelectorAll(".katex-error").length ?? 0,
              };
            }, blockSec);
            assert.equal(
              shellMetrics.hasRail,
              "true",
              `${blockSec} sets data-has-rail=true`,
            );
            assert.equal(
              shellMetrics.paddingLeft,
              expectedGutter,
              `${blockSec} standalone block applies ${expectedGutter} rail gutter`,
            );
            assert.ok(
              shellMetrics.katexCount >= 2 && shellMetrics.katexErrors === 0,
              `${blockSec} renders inline + block KaTeX without errors (count=${shellMetrics.katexCount})`,
            );

            // 悬停首块表格单元格并检查外置手柄 + 第 1 列内嵌子块手柄坐标均 >= 0
            if (blockSec === "block-wc") {
              const wcCell = page.locator("#section-block-wc kdoc-editor td").first();
              await wcCell.scrollIntoViewIfNeeded();
              await wcCell.hover();
              await page.waitForTimeout(250);
              const handleRects = await page.evaluate(() => {
                const sr = document.querySelector("#section-block-wc kdoc-editor")?.shadowRoot;
                const outer = sr?.querySelector(".block-handle--outer");
                const inner = sr?.querySelector('[data-testid="nested-block-handle"]');
                const editorRect = sr?.querySelector(".kdoc-editor-shell")?.getBoundingClientRect();
                const oRect = outer?.getBoundingClientRect();
                const iRect = inner?.getBoundingClientRect();
                return {
                  editorLeft: editorRect?.left ?? -1,
                  editorTop: editorRect?.top ?? -1,
                  outer: oRect ? { left: oRect.left, top: oRect.top, width: oRect.width } : null,
                  inner: iRect ? { left: iRect.left, top: iRect.top, width: iRect.width } : null,
                };
              });
              assert.ok(handleRects.outer && handleRects.outer.width > 0, "WC first-table outer handle visible");
              assert.ok(handleRects.inner && handleRects.inner.width > 0, "WC first-table col-0 inner handle visible");
              assert.ok(
                handleRects.outer.left >= handleRects.editorLeft - 1 &&
                  handleRects.outer.top >= 0 &&
                  handleRects.inner.left >= handleRects.editorLeft - 1 &&
                  handleRects.inner.top >= 0,
                `WC first-table handles not clipped: ${JSON.stringify(handleRects)}`,
              );
            } else {
              const sec = page.locator(`#section-${blockSec}`);
              const cell = sec.locator("td").first();
              await cell.scrollIntoViewIfNeeded();
              await cell.hover();
              await page.waitForTimeout(250);
              const handleRects = await sec.evaluate((root) => {
                const shell = root.querySelector(".kdoc-editor-shell");
                const outer = root.querySelector(".block-handle--outer");
                const inner = root.querySelector('[data-testid="nested-block-handle"]');
                const sRect = shell?.getBoundingClientRect();
                const oRect = outer?.getBoundingClientRect();
                const iRect = inner?.getBoundingClientRect();
                return {
                  editorLeft: sRect?.left ?? -1,
                  outer: oRect ? { left: oRect.left, top: oRect.top, width: oRect.width } : null,
                  inner: iRect ? { left: iRect.left, top: iRect.top, width: iRect.width } : null,
                };
              });
              assert.ok(handleRects.outer && handleRects.outer.width > 0, `${blockSec} first-table outer handle visible`);
              assert.ok(handleRects.inner && handleRects.inner.width > 0, `${blockSec} first-table col-0 inner handle visible`);
              assert.ok(
                handleRects.outer.left >= handleRects.editorLeft - 1 &&
                  handleRects.outer.top >= 0 &&
                  handleRects.inner.left >= handleRects.editorLeft - 1 &&
                  handleRects.inner.top >= 0,
                `${blockSec} first-table handles not clipped: ${JSON.stringify(handleRects)}`,
              );
            }
          }

          // 独立 block 只读模式不留轨道空白
          const readonlyMetrics = await page.locator("#section-block-readonly").evaluate((root) => {
            const shell = root.querySelector(".kdoc-editor-shell");
            const body = root.querySelector(".editor-body");
            return {
              hasRail: shell?.getAttribute("data-has-rail"),
              paddingLeft: body ? getComputedStyle(body).paddingLeft : null,
            };
          });
          assert.equal(readonlyMetrics.hasRail, "false", "standalone readonly block sets data-has-rail=false");
          assert.equal(readonlyMetrics.paddingLeft, "0px", "standalone readonly block has zero left gutter");

          // DocumentToc 在无 .editor-page 时进入 overlay 浮层形态，可展开与收起
          const toc = page.locator('#section-block-react [data-testid="editor-toc"]');
          assert.equal(await toc.getAttribute("data-toc-overlay"), "true", "standalone DocumentToc uses overlay mode");
          await toc.locator('[data-testid="editor-toc-toggle"]').click();
          await page.waitForTimeout(150);
          assert.equal(await toc.getAttribute("data-toc-collapsed"), "false", "standalone DocumentToc expands");
          await toc.locator('[data-testid="editor-toc-toggle"]').click();
          await page.waitForTimeout(150);
          assert.equal(await toc.getAttribute("data-toc-collapsed"), "true", "standalone DocumentToc collapses");

          // 功能动作：仅桌面宽度执行完整工具条与浮层/Portal/主题三态验收
          if (viewport.width === 1440) {
            // 独立 block 下 TableInsertGuide 8px 托盘 + TablePopToolbar 水平排布 + AI 面板控件样式
            const blockReact = page.locator("#section-block-react");
            await blockReact.locator("td").first().scrollIntoViewIfNeeded();
            await blockReact.locator("td").first().click();
            await blockReact.locator(".table-insert-guide-container").waitFor({ timeout: 10000 });
            const traySizes = await blockReact.locator(".table-insert-guide-container").evaluate((root) => {
              const colTray = root.querySelector('[title*="选中第 1 列"]')?.parentElement;
              const rowTray = root.querySelector('[title*="选中第 1 行"]')?.parentElement;
              return {
                topTrayHeight: colTray ? Math.round(colTray.getBoundingClientRect().height) : 0,
                leftTrayWidth: rowTray ? Math.round(rowTray.getBoundingClientRect().width) : 0,
              };
            });
            assert.equal(traySizes.topTrayHeight, 8, "TableInsertGuide top tray height 8px");
            assert.equal(traySizes.leftTrayWidth, 8, "TableInsertGuide left tray width 8px");

            const blkColRail = blockReact.locator('[title*="选中第 1 列"]').first();
            await blkColRail.dispatchEvent("pointerdown", { button: 0 });
            await page.evaluate(() =>
              window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 })),
            );
            await blockReact.locator(".table-pop-toolbar").waitFor({ timeout: 10000 });
            const popRowCheck = await blockReact.locator(".table-pop-toolbar").evaluate((bar) => {
              const buttons = Array.from(bar.querySelectorAll('button[data-slot="button"]'))
                .map((b) => b.getBoundingClientRect())
                .filter((r) => r.width > 0 && r.height > 0);
              const tops = buttons.map((r) => r.top);
              return {
                count: buttons.length,
                topSpread: tops.length ? Math.max(...tops) - Math.min(...tops) : 999,
              };
            });
            assert.ok(
              popRowCheck.count >= 6 && popRowCheck.topSpread <= 6,
              `TablePopToolbar buttons stay in one horizontal row: ${JSON.stringify(popRowCheck)}`,
            );

            // AI 写作面板（Switch 与 Textarea 可见边框和底色）
            const aiPara = blockReact.locator('[data-block-id="s1_blk_ai_p"]');
            await aiPara.scrollIntoViewIfNeeded();
            await aiPara.hover();
            await page.waitForTimeout(200);
            await blockReact.locator(".block-handle--outer button").first().click({ force: true });
            const aiMenuBtn = blockReact.locator('[data-testid="block-menu-ai-btn"]');
            await aiMenuBtn.waitFor({ timeout: 10000 });
            await aiMenuBtn.click();
            const aiPanel = page.locator('[data-testid="kdoc-ai-panel"]').first();
            await aiPanel.waitFor({ timeout: 10000 });
            const aiControlStyles = await aiPanel.evaluate((panel) => {
              const sw = panel.querySelector('[role="switch"]');
              const ta = panel.querySelector('[data-testid="kdoc-ai-instruction"]');
              return {
                switchBg: sw ? getComputedStyle(sw).backgroundColor : null,
                textareaBorder: ta ? getComputedStyle(ta).borderTopWidth : null,
                textareaBg: ta ? getComputedStyle(ta).backgroundColor : null,
              };
            });
            assert.ok(
              aiControlStyles.switchBg && aiControlStyles.switchBg !== "rgba(0, 0, 0, 0)",
              `AI Switch has non-transparent background: ${aiControlStyles.switchBg}`,
            );
            assert.ok(
              aiControlStyles.textareaBorder && aiControlStyles.textareaBorder !== "0px",
              `AI Textarea has visible border: ${aiControlStyles.textareaBorder}`,
            );
            await aiPanel.locator('[data-testid="kdoc-ai-close"]').click();

            // Light DOM theme="dark" 浮动卡片（TextColorControl + BorderControl）接收暗色 Portal 主题
            const darkSec = page.locator("#section-lightdom-dark");
            await darkSec.locator("p").first().scrollIntoViewIfNeeded();
            await page.evaluate(() => {
              window.__p2t137.s1.handles["lightdom-dark"].focus();
              window.__p2t137.s1.selectText("lightdom-dark", "p", 0, 4);
            });
            await page.waitForTimeout(150);
            await darkSec.locator('button[aria-label="文字颜色与背景高亮"]').click();
            const darkColorPortal = page
              .locator('.kdoc-floating-cards[data-kdoc-editor-portal][data-kdoc-editor-theme="dark"]')
              .first();
            await darkColorPortal.waitFor({ timeout: 10000 });
            const darkColorCardBg = await darkColorPortal
              .locator('[data-testid="color-preset-card"]')
              .evaluate((el) => getComputedStyle(el).backgroundColor);
            assert.notEqual(
              darkColorCardBg,
              "rgb(255, 255, 255)",
              `Light DOM theme=dark ColorPicker uses dark card background (got ${darkColorCardBg})`,
            );
            if (theme === "light") {
              await shot(page, `s1-lightdom-dark-picker-${viewport.name}`);
            }
            await page.keyboard.press("Escape");

            await darkSec.locator("td").first().click();
            await darkSec.locator(".table-insert-guide-container").waitFor({ timeout: 10000 });
            await darkSec.locator('[title*="选中第 1 列"]').first().dispatchEvent("pointerdown", { button: 0 });
            await page.evaluate(() =>
              window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 })),
            );
            await darkSec.locator(".table-pop-toolbar").waitFor({ timeout: 10000 });
            await darkSec.locator('button[aria-label="单元格边框"]').click();
            const darkBorderPortal = page
              .locator('.kdoc-floating-cards[data-kdoc-editor-portal][data-kdoc-editor-theme="dark"]')
              .first();
            await darkBorderPortal.waitFor({ timeout: 10000 });
            const darkBorderBg = await darkBorderPortal
              .locator('[data-testid="border-panel"]')
              .evaluate((el) => getComputedStyle(el).backgroundColor);
            assert.notEqual(
              darkBorderBg,
              "rgb(255, 255, 255)",
              `Light DOM theme=dark BorderPanel uses dark background (got ${darkBorderBg})`,
            );
            await page.keyboard.press("Escape");

            // 暗黑宿主内显式 theme="light" 浅色复位（编辑器表面 + 弹窗）
            const explicitLightSec = page.locator("#section-darkhost-explicit-light");
            await explicitLightSec.scrollIntoViewIfNeeded();
            const explicitLightShellBg = await explicitLightSec
              .locator(".kdoc-editor-shell")
              .evaluate((el) => getComputedStyle(el).backgroundColor);
            assert.equal(
              explicitLightShellBg,
              "rgb(255, 255, 255)",
              "dark-host explicit theme=light editor resets to pure light surface",
            );
            await explicitLightSec.locator('button[data-classic-action="image"]').click();
            const explicitLightDialog = page
              .locator('.kdoc-ui-dialog-overlay[data-kdoc-editor-portal][data-kdoc-editor-theme="light"]')
              .first();
            await explicitLightDialog.waitFor({ timeout: 10000 });
            const explicitLightDialogBg = await explicitLightDialog
              .locator(".kdoc-ui-dialog-content")
              .evaluate((el) => getComputedStyle(el).backgroundColor);
            assert.equal(
              explicitLightDialogBg,
              "rgb(255, 255, 255)",
              "dark-host explicit theme=light dialog resets to pure light background",
            );
            await page.keyboard.press("Escape");

            // Shadow DOM <kdoc-editor> 内部触发按钮打开弹窗 -> Esc 后焦点精准归还内部触发按钮
            await page.locator("#section-wc kdoc-editor").scrollIntoViewIfNeeded();
            await page.evaluate(() => {
              const wc = document.querySelector("#section-wc kdoc-editor");
              const imgBtn = wc?.shadowRoot?.querySelector('button[data-classic-action="image"]');
              imgBtn?.focus();
              imgBtn?.click();
            });
            await page.waitForFunction(() => {
              const wc = document.querySelector("#section-wc kdoc-editor");
              return Boolean(wc?.shadowRoot?.querySelector('[data-kdoc-editor-portals] [role="dialog"]'));
            });
            const bodyPortalLeakCount = await page.locator("body > [data-kdoc-editor-portal]").count();
            assert.equal(
              bodyPortalLeakCount,
              0,
              "Shadow DOM dialog portal must not leak into document.body",
            );
            await page.keyboard.press("Escape");
            await page.waitForTimeout(150);
            const focusRestored = await page.evaluate(() => {
              const wc = document.querySelector("#section-wc kdoc-editor");
              const imgBtn = wc?.shadowRoot?.querySelector('button[data-classic-action="image"]');
              return wc?.shadowRoot?.activeElement === imgBtn;
            });
            assert.equal(
              focusRestored,
              true,
              "Shadow DOM dialog Escape restores shadowRoot.activeElement to internal image trigger",
            );

            const vanilla = page.locator("#section-vanilla");
            const kdocState = () =>
              page.evaluate(() => window.__p2t137.s1.getKdoc("vanilla"));
            const inspect = () =>
              page.evaluate(() => {
                const doc = window.__p2t137.s1.getKdoc("vanilla");
                const json = JSON.stringify(doc);
                return {
                  json,
                  types: (doc.content ?? []).map((b) => b.type),
                  paragraphMarks: (doc.content ?? [])
                    .filter((b) => b.type === "paragraph")
                    .flatMap((b) => b.content ?? [])
                    .flatMap((n) => (n.marks ?? []).map((m) => m.type)),
                  textAlign: (doc.content ?? []).find(
                    (b) => b.attrs?.align,
                  )?.attrs?.align,
                  textStyle: (doc.content ?? [])
                    .flatMap((b) => b.content ?? [])
                    .flatMap((n) =>
                      (n.marks ?? [])
                        .filter((m) => m.type === "textStyle")
                        .map((m) => m.attrs ?? {}),
                    ),
                };
              });

            // 段落内联格式（每个动作前重新选择同一文本）
            for (const action of ["bold", "italic", "underline", "strike", "code"]) {
              await page.evaluate(() =>
                window.__p2t137.s1.selectText("vanilla", "p", 0, 4),
              );
              await vanilla.locator(`[data-classic-action="${action}"]`).click();
              await page.waitForTimeout(120);
            }
            let state = await inspect();
            for (const mark of ["bold", "italic", "underline", "strike", "code"]) {
              assert.ok(
                state.paragraphMarks.includes(mark),
                `inline action ${mark} applied`,
              );
            }

            // 字号、颜色、高亮、对齐、缩进
            await page.locator('#section-vanilla [data-classic-action="font-size"]').click();
            await page
              .locator('#section-vanilla [role="menu"][aria-label="字号"]')
              .getByRole("menuitem", { name: "20px" })
              .click();
            await page.locator('#section-vanilla [data-classic-action="align"]').click();
            await page
              .locator('#section-vanilla [role="menu"][aria-label="对齐方式"]')
              .getByRole("menuitem", { name: "居中" })
              .click();
            await page.locator('#section-vanilla [data-classic-action="indent-increase"]').click();
            await page.locator('#section-vanilla [data-classic-action="indent-decrease"]').click();
            state = await inspect();
            assert.ok(
              state.textStyle.some((attrs) => String(attrs.fontSize) === "20"),
              "font size applied via toolbar",
            );
            assert.equal(state.textAlign, "center", "alignment applied");

            // 块级样式（标题 1）
            await page.locator('#section-vanilla [data-classic-action="block-style"]').click();
            await page
              .locator('#section-vanilla [role="menu"][aria-label="段落与标题样式"]')
              .getByRole("menuitem", { name: "标题 1" })
              .click();
            state = await inspect();
            assert.ok(state.types.includes("heading"), "heading applied");

            // 列表 / 引用 / 分割线
            await page.evaluate(() =>
              window.__p2t137.s1.selectText("vanilla", "p", 0, 4),
            );
            await page.locator('#section-vanilla [data-classic-action="bulletList"]').click();
            await page.locator('#section-vanilla [data-classic-action="orderedList"]').click();
            await page.locator('#section-vanilla [data-classic-action="taskList"]').click();
            state = await inspect();
            assert.ok(
              state.types.some((type) => type.endsWith("List")),
              "list action applied",
            );

            // 撤销 / 重做
            await page.locator('#section-vanilla [data-classic-action="undo"]').click();
            await page.locator('#section-vanilla [data-classic-action="redo"]').click();

            // 链接对话框
            await page.evaluate(() =>
              window.__p2t137.s1.selectText("vanilla", "p", 0, 4),
            );
            await page.locator('#section-vanilla [data-classic-action="link"]').click();
            await page.locator("#kdoc-insert-link-href").fill("https://example.com/docs");
            await page.getByRole("button", { name: "确认链接", exact: true }).click();
            state = await inspect();
            assert.ok(
              state.json.includes("https://example.com/docs"),
              "link applied through dialog",
            );

            // 表格网格插入
            await page.locator('#section-vanilla [data-classic-action="table"]').click();
            await page
              .locator('#section-vanilla [data-table-grid-cell="2x2"]')
              .click();
            state = await inspect();
            assert.ok(state.types.includes("table"), "table inserted via grid");
            await page.waitForTimeout(200);
            assert.ok(
              (await vanilla.locator(".table-insert-guide-container").count()) >= 1,
              "floating table guide appears after table insertion",
            );
            assert.equal(
              await vanilla.locator('[data-testid="classic-table-bar"]').count(),
              0,
              "duplicate classic table context bar stays hidden",
            );

            // 清除格式
            await page.evaluate(() =>
              window.__p2t137.s1.selectText("vanilla", "p", 0, 4),
            );
            await page.locator('#section-vanilla [data-classic-action="clear-format"]').click();

            // classic-full 插入组件菜单：高级块齐备
            await page
              .locator('#section-vanilla [data-testid="classic-insert-components-trigger"]')
              .click();
            const kinds = await page
              .locator('#section-vanilla [data-classic-insert-kind]')
              .evaluateAll((nodes) =>
                nodes.map((n) => n.getAttribute("data-classic-insert-kind")),
              );
            for (const kind of [
              "callout",
              "details",
              "tabs",
              "steps",
              "codeBlock",
              "mathBlock",
              "mermaidBlock",
            ]) {
              assert.ok(kinds.includes(kind), `classic-full menu exposes ${kind}`);
            }
            await page.keyboard.press("Escape");

            // 嵌套禁令：表格内禁表格
            await page.evaluate(() =>
              window.__p2t137.s1.setValue(
                "vanilla",
                window.__p2t137.s1.tableDoc,
                "kdoc",
              ),
            );
            await page.waitForTimeout(300);
            await vanilla.locator("td").first().click();
            const tableGate = await vanilla
              .locator('[data-classic-action="table"]')
              .evaluate((el) => ({
                disabled: el.disabled,
                aria: el.getAttribute("aria-disabled"),
                title: el.title,
              }));
            assert.equal(tableGate.disabled, true, "table disabled in table");
            assert.equal(tableGate.aria, "true");
            assert.match(tableGate.title, /表格单元格内不可再插入表格/);

            // tabs 内禁 tabs
            await page.evaluate(() =>
              window.__p2t137.s1.setValue(
                "vanilla",
                window.__p2t137.s1.tabsDoc,
                "kdoc",
              ),
            );
            await page.waitForTimeout(400);
            await vanilla.getByText("标签一正文内容", { exact: true }).click();
            await vanilla
              .locator('[data-testid="classic-insert-components-trigger"]')
              .click();
            const tabsGate = await vanilla
              .locator('[data-classic-insert-kind="tabs"]')
              .evaluate((el) => ({
                disabled: el.disabled,
                aria: el.getAttribute("aria-disabled"),
                title: el.title,
              }));
            assert.equal(tabsGate.disabled, true, "tabs disabled in tabs");
            assert.match(tabsGate.title, /标签页内不可再嵌套标签页/);
            await page.keyboard.press("Escape");

            // 深度 3 禁全部结构容器
            await page.evaluate(() =>
              window.__p2t137.s1.setValue(
                "vanilla",
                window.__p2t137.s1.depth3Doc,
                "kdoc",
              ),
            );
            await page.waitForTimeout(500);
            await vanilla.locator("details summary").first().click();
            await page.waitForTimeout(250);
            await vanilla.getByText("深度三正文", { exact: true }).click();
            await vanilla
              .locator('[data-testid="classic-insert-components-trigger"]')
              .click();
            for (const kind of ["callout", "details", "tabs", "steps"]) {
              const gate = await vanilla
                .locator(`[data-classic-insert-kind="${kind}"]`)
                .evaluate((el) => ({
                  disabled: el.disabled,
                  title: el.title,
                }));
              assert.equal(gate.disabled, true, `depth3 disables ${kind}`);
              assert.match(
                gate.title,
                kind === "tabs"
                  ? /标签页内不可再嵌套标签页|已达最大容器嵌套深度/
                  : /已达最大容器嵌套深度（3 层）/,
                `depth3 reason for ${kind}`,
              );
            }
            await page.keyboard.press("Escape");
          }

          await assertNoOverflow(page, `S1 ${theme} ${viewport.name}`);
          const axe = await axeZero(page, `S1 ${theme} ${viewport.name}`);
          await shot(page, `s1-${theme}-${viewport.name}`);
          assert.deepEqual(errors, [], `S1 page errors: ${errors.join(" | ")}`);
          matrix.push({
            theme,
            viewport: viewport.name,
            axe,
            overflow: 0,
          });
          await context.close();
        }
      }
      entry.matrix = matrix;
      entry.forms = ["react-standard", "react-full", "vanilla", "wc"];
      run.s1 = entry;
    },
  );
}

/* ================================================================ S2 scene */

async function sceneS2() {
  await scene(
    {
      id: 2,
      title:
        "独立外部宿主：整篇 HTML 导入 XSS 剥离、结构化 KdocHtmlImportWarning、{kdoc, html} 输出与导出回填零告警",
    },
    async (entry) => {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const { page, errors } = await openHost(context, "s2", "light", "S2");
      const state = await page.evaluate(() => {
        const warnings = window.__p2t137.s2.warnings ?? [];
        const direct = window.__p2t137.s2.direct;
        return {
          warnings,
          warningCodes: [...new Set(warnings.map((w) => w.code))],
          value: window.__p2t137.s2.getValue(),
          directDocument: direct.document,
          directWarnings: direct.warnings,
          exported: direct.exported,
          roundtrip: direct.roundtrip,
        };
      });

      for (const code of [
        "unsafe_element_stripped",
        "unsafe_href_stripped",
        "unsupported_style_dropped",
        "image_src_rejected",
        "image_dropped_asset_only",
      ]) {
        assert.ok(
          state.warningCodes.includes(code),
          `S2 warning ${code} present: ${state.warningCodes.join(",")}`,
        );
      }
      const kdocJson = JSON.stringify(state.value.kdoc);
      assert.doesNotMatch(kdocJson, /<script|javascript:|onclick|srcdoc/i);
      assert.equal(state.value.kdoc.schema, "kdoc");
      assert.equal(state.value.kdoc.version, 1);
      assert.ok(typeof state.value.html === "string" && state.value.html.length > 0);
      assert.match(state.value.html, /导入标题/);
      assert.doesNotMatch(state.value.html, /<script|onclick|javascript:/i);

      assertKdocDocument(state.directDocument, "S2 direct htmlToKdoc");
      assert.equal(state.roundtrip.warnings.length, 0, "S2 roundtrip zero warnings");
      const v1 = JSON.stringify(
        state.directDocument.content.map((block) => ({
          type: block.type,
          text: JSON.stringify(block.content ?? []),
        })),
      );
      const v2 = JSON.stringify(
        state.roundtrip.document.content.map((block) => ({
          type: block.type,
          text: JSON.stringify(block.content ?? []),
        })),
      );
      assert.equal(v1, v2, "S2 exported HTML re-imports with equivalent block structure");

      // setHtml(导出 HTML) 不产生新告警且保留结构
      const reimport = await page.evaluate(
        (exported) => {
          const before = window.__p2t137.s2.warnings.length;
          window.__p2t137.s2.setHtml(exported);
          return {
            added: window.__p2t137.s2.warnings.length - before,
            value: window.__p2t137.s2.getValue(),
          };
        },
        state.exported,
      );
      assert.equal(reimport.added, 0, "S2 setHtml(exported) adds zero warnings");
      assert.match(JSON.stringify(reimport.value.kdoc), /导入标题/);

      await assertNoOverflow(page, "S2");
      const axe = await axeZero(page, "S2");
      await shot(page, "s2-import");
      assert.deepEqual(errors, [], `S2 page errors: ${errors.join(" | ")}`);
      entry.warningCodes = state.warningCodes;
      entry.roundtripWarnings = state.roundtrip.warnings.length;
      entry.axe = axe;
      run.s2 = entry;
      await context.close();
    },
  );
}

/* ================================================================ S3 scene */

async function sceneS3() {
  await scene(
    {
      id: 3,
      title:
        "独立外部宿主：统一 KdocResourceAdapter 三类图片策略（外部 URL / Base64 / 宿主上传）与非法协议/超限/SVG 拒绝",
    },
    async (entry) => {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const { page, errors } = await openHost(context, "s3", "light", "S3");
      const probes = await page.evaluate(async () => {
        const s3 = window.__p2t137.s3;
        const externalHttps = await s3.probeExternal("https://cdn.example.com/a.png");
        const externalJs = await s3.probeExternal("javascript:alert(1)");
        const externalHttp = await s3.probeExternal("http://cdn.example.com/a.png");
        const base64Small = await s3.probeBase64Upload(s3.makePng());
        const base64Svg = await s3.probeBase64Upload(s3.makeSvg());
        const base64Oversize = await s3.probeBase64Upload(s3.makeOversize());
        const hostUpload = await s3.probeUpload(s3.makePng());
        s3.insertExternal("https://cdn.example.com/inserted.png", "外部插入图");
        const base64Src = await s3.insertBase64File(s3.makePng());
        s3.insertHostImage();
        return {
          externalHttps,
          externalJs,
          externalHttp,
          base64Small,
          base64Svg,
          base64Oversize,
          hostUpload,
          base64Src,
          externalKdoc: s3.getExternalKdoc(),
          uploadKdoc: s3.getUploadKdoc(),
          base64Kdoc: s3.getBase64Kdoc(),
          hostUploads: s3.hostUploads,
        };
      });

      assert.equal(probes.externalHttps.status, "ready");
      assert.equal(probes.externalJs.status, "denied", "javascript: denied");
      assert.equal(probes.externalHttp.status, "denied", "http: denied by default");
      assert.equal(probes.base64Small.ok, true);
      assert.match(
        probes.base64Small.value.src,
        /^data:image\/png;base64,/,
        "base64 adapter returns data URL",
      );
      assert.equal(probes.base64Svg.ok, false, "SVG rejected");
      assert.match(probes.base64Svg.error, /svg/i);
      assert.equal(probes.base64Oversize.ok, false, "oversize rejected");
      assert.match(probes.base64Oversize.error, /exceeds limit/i);
      assert.equal(probes.hostUpload.ok, true);
      assert.ok(probes.hostUpload.value.assetId, "host upload returns assetId");
      assert.equal(probes.hostUploads.length >= 1, true, "host upload callback invoked");

      const externalJson = JSON.stringify(probes.externalKdoc);
      assert.match(externalJson, /https:\/\/cdn\.example\.com\/inserted\.png/);
      const base64Json = JSON.stringify(probes.base64Kdoc);
      assert.match(base64Json, /data:image\/png;base64/);
      const uploadJson = JSON.stringify(probes.uploadKdoc);
      assert.match(uploadJson, /asset-host-upload-1/);

      // 非法协议 HTML 导入：asset-only / external-allowed 均不产生可渲染 src
      const invalid = await page.evaluate(() => {
        const html =
          '<p>x</p><img src="javascript:alert(1)" alt="bad" /><img src="file:///etc/passwd" alt="file" />';
        return window.__p2t137.s3.probeHtml
          ? window.__p2t137.s3.probeHtml(html)
          : null;
      });
      if (invalid) {
        assert.ok(
          invalid.warnings.some((warning) => warning.code === "image_src_rejected"),
          "invalid image protocols rejected with warnings",
        );
      } else {
        markUnverified(
          "S3 invalid image protocol HTML import",
          "host probeHtml helper unavailable (covered by S2 image_src_rejected)",
        );
      }

      await assertNoOverflow(page, "S3");
      const axe = await axeZero(page, "S3");
      await shot(page, "s3-images");
      assert.deepEqual(errors, [], `S3 page errors: ${errors.join(" | ")}`);
      entry.probes = {
        externalHttps: probes.externalHttps.status,
        externalJs: probes.externalJs.status,
        externalHttp: probes.externalHttp.status,
        base64: probes.base64Small.ok,
        base64Svg: probes.base64Svg.ok,
        base64Oversize: probes.base64Oversize.ok,
        hostUpload: probes.hostUpload.value,
      };
      entry.axe = axe;
      run.s3 = entry;
      await context.close();
    },
  );
}

/* ================================================================ S4 scene */

async function sceneS4() {
  await scene(
    {
      id: 4,
      title:
        "独立外部宿主：@docfabric/kdoc-diff React / Vanilla / <kdoc-diff> 三形态、三视图、大纲、j/k、折叠、全屏与明暗/1440/390",
    },
    async (entry) => {
      const matrix = [];
      for (const theme of ["light", "dark"]) {
        for (const viewport of [
          { name: "1440x900", width: 1440, height: 900 },
          { name: "390x844", width: 390, height: 844 },
        ]) {
          const context = await browser.newContext({
            viewport: { width: viewport.width, height: viewport.height },
          });
          const { page, errors } = await openHost(
            context,
            "s4",
            theme,
            `S4-${theme}-${viewport.name}`,
          );

          const forms = [
            {
              name: "react",
              root: page.locator("#section-s4-react [data-kdoc-diff]"),
              shadow: false,
            },
            {
              name: "vanilla",
              root: page.locator("#section-s4-vanilla [data-kdoc-diff]"),
              shadow: false,
            },
            {
              name: "wc",
              root: page.locator("kdoc-diff [data-kdoc-diff]"),
              shadow: true,
            },
          ];
          for (const form of forms) {
            assert.equal(await form.root.count(), 1, `${form.name} diff root`);
            assert.ok(
              (await form.root.locator("img").count()) >= 1,
              `${form.name} renders external/base64 image`,
            );
            const stats = await form.root
              .locator("[data-diff-stat]")
              .evaluateAll((nodes) =>
                nodes.map((n) => n.getAttribute("data-diff-stat")),
              );
            assert.ok(stats.length > 0, `${form.name} diff stats rendered`);

            // 三视图切换
            for (const mode of ["split", "source", "unified"]) {
              await form.root.locator(`[data-diff-view-tab="${mode}"]`).click();
              await page.waitForTimeout(180);
              if (viewport.width < 768 && mode === "split") {
                assert.equal(
                  await form.root.getAttribute("data-view-mode"),
                  "unified",
                  `${form.name} narrow split falls back to unified`,
                );
                assert.equal(
                  await form.root.locator("[data-diff-narrow-fallback]").count(),
                  1,
                  `${form.name} narrow fallback notice`,
                );
              } else {
                assert.equal(
                  await form.root.getAttribute("data-view-mode"),
                  mode,
                  `${form.name} view mode ${mode}`,
                );
                const selector =
                  mode === "split"
                    ? "[data-diff-split-view]"
                    : mode === "source"
                      ? "[data-diff-source-view]"
                      : "[data-diff-unified-view]";
                assert.equal(
                  await form.root.locator(selector).count(),
                  1,
                  `${form.name} ${mode} container`,
                );
              }
            }

            // 变更步进 j/k 与上下文折叠
            const counter = form.root.locator("[data-diff-step-counter]");
            const initial = (await counter.textContent())?.trim();
            assert.match(initial, /^\d+ \/ \d+$/);
            await form.root.locator("[data-diff-step=next]").click();
            await page.waitForTimeout(180);
            const afterNext = (await counter.textContent())?.trim();
            assert.notEqual(afterNext, initial, `${form.name} next change advances`);

            const collapse = form.root.locator("[data-diff-toggle-collapse]");
            assert.equal(await collapse.count(), 1, `${form.name} collapse toggle`);
            const beforeCollapse = await collapse.getAttribute("aria-pressed");
            await collapse.click();
            await page.waitForTimeout(180);
            assert.notEqual(
              await collapse.getAttribute("aria-pressed"),
              beforeCollapse,
              `${form.name} collapse toggle flips`,
            );

            // 大纲
            await form.root.locator("[data-diff-outline-toggle]").click();
            await page.waitForTimeout(180);
            assert.equal(
              await form.root.locator("[data-diff-outline-panel]").count(),
              1,
              `${form.name} outline panel`,
            );
            const outlineItems = form.root.locator("[data-diff-toc-anchor]");
            assert.ok(
              (await outlineItems.count()) >= 1,
              `${form.name} outline items`,
            );
            await outlineItems.first().click();
            await page.waitForTimeout(250);
            assert.ok(
              (await form.root.locator('[data-diff-toc-anchor][aria-current="location"]').count()) >= 1 ||
                (await form.root.locator(".is-diff-focused").count()) >= 1,
              `${form.name} outline selection focuses the target block`,
            );

            // 内置全屏 + Escape（窄屏也验证）
            await form.root.locator("[data-diff-fullscreen-toggle]").click();
            await page.waitForTimeout(250);
            assert.equal(
              await form.root.getAttribute("data-fullscreen"),
              "true",
              `${form.name} fullscreen opens`,
            );
            await page.keyboard.press("Escape");
            await page.waitForTimeout(250);
            assert.equal(
              await form.root.getAttribute("data-fullscreen"),
              "false",
              `${form.name} Escape exits fullscreen`,
            );

            if (viewport.width === 1440) {
              await form.root.locator("[data-diff-view-tab=split]").click();
              await page.waitForTimeout(150);
              await shot(page, `s4-${form.name}-${theme}`);
            }
          }

          // HTML 输入的 XSS 降级告警（Vanilla/WC）
          const warnings = await page.evaluate(
            () => window.__p2t137.s4.warnings,
          );
          assert.ok(
            warnings.vanilla?.some((item) =>
              item.items.some((w) => w.code === "unsafe_element_stripped"),
            ),
            "vanilla HTML diff reports unsafe_element_stripped",
          );
          assert.ok(
            warnings.wc?.some((item) =>
              (item.warnings ?? []).some(
                (w) => w.code === "unsafe_element_stripped",
              ),
            ),
            "web component HTML diff reports unsafe_element_stripped",
          );

          await assertNoOverflow(page, `S4 ${theme} ${viewport.name}`);
          const axe = await axeZero(page, `S4 ${theme} ${viewport.name}`);
          assert.deepEqual(errors, [], `S4 page errors: ${errors.join(" | ")}`);
          matrix.push({ theme, viewport: viewport.name, axe, overflow: 0 });
          await context.close();
        }
      }
      // 多实例同页时全局 j/k 只由首个监听器处理（浏览器 preventDefault 语义）；
      // 每个形态在独立页面中用真实键盘验证快捷键。
      for (const [name, rootSelector] of [
        ["react", "#section-s4-react [data-kdoc-diff]"],
        ["vanilla", "#section-s4-vanilla [data-kdoc-diff]"],
        ["wc", "kdoc-diff [data-kdoc-diff]"],
      ]) {
        const context = await browser.newContext({
          viewport: { width: 1440, height: 900 },
        });
        const { page, errors } = await newPage(context, `S4-keyboard-${name}`);
        await page.goto(`${hostState.base}/?scene=s4&theme=light&form=${name}`, {
          waitUntil: "commit",
        });
        await waitFor(
          `${name} isolated diff ready`,
          async () =>
            (await page.evaluate(() => window.__p2t137?.ready === true)) === true,
          30000,
          100,
        );
        const root = page.locator(rootSelector);
        const counter = root.locator("[data-diff-step-counter]");
        const start = (await counter.textContent())?.trim();
        await page.locator("body").click({ position: { x: 4, y: 4 } });
        await page.keyboard.press("j");
        await page.waitForTimeout(200);
        const afterJ = (await counter.textContent())?.trim();
        assert.notEqual(afterJ, start, `${name} j shortcut advances`);
        await page.keyboard.press("j");
        await page.waitForTimeout(200);
        const afterJ2 = (await counter.textContent())?.trim();
        assert.notEqual(afterJ2, afterJ, `${name} repeated j advances`);
        await page.keyboard.press("k");
        await page.waitForTimeout(200);
        assert.equal((await counter.textContent())?.trim(), afterJ, `${name} k shortcut steps back`);
        assert.deepEqual(errors, [], `${name} keyboard page errors`);
        await context.close();
      }

      entry.matrix = matrix;
      run.s4 = entry;
    },
  );
}

/* ============================================================== stack setup */

let coreOrigin = "";
let coreBase = "";
let rendererBase = "";
let rendererSecret = "";
let meiliBase = "";
let meiliKey = "";
let pgPort = "";
let storageState = null;
let adminCookie = "";
let editorCookie = "";
let reviewerCookie = "";
let viewerCookie = "";
let outsiderCookie = "";

/* ------------------------------------------------------------ seed helpers */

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

async function freezeRevision(documentId, locale = "zh-CN", cookie = adminCookie) {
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
  const created = await ok(adminCookie, "POST", `/spaces/${spaceId}/documents`, {
    locale,
    title,
    audience,
    body,
  });
  const documentId = created.body.documentId;
  let revision = null;
  if (approve) {
    revision = await freezeRevision(documentId, locale);
    await editorialAction(documentId, "submit", revision, locale);
    await editorialAction(documentId, "approve", revision, locale);
  }
  const draft = await documentDraft(documentId, locale);
  const document = await ok(adminCookie, "GET", `/documents/${documentId}`);
  return { documentId, revision, draft, slug: document.body.slug };
}

async function submitDocumentRevision(documentId, body, title, locale = "zh-CN") {
  await saveDocumentDraft(documentId, body, title, adminCookie, locale);
  const revision = await freezeRevision(documentId, locale);
  await editorialAction(documentId, "submit", revision, locale);
  return revision;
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

/* --------------------------------------------------------------- S3 signer */

function s3Path(...segments) {
  return (
    "/" +
    segments
      .flatMap((segment) => String(segment).split("/"))
      .filter((segment) => segment.length > 0)
      .map((segment) => encodeURIComponent(segment))
      .join("/")
  );
}

async function s3Request({ method, canonicalPath, body, contentType }) {
  const url = new URL(storageState.endpoint);
  const host = url.host;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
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
}

/* ------------------------------------------------------- workspace builds */

function buildWorkspaceArtifacts(includeTs = true) {
  const steps = [];
  const build = (label, bin, args, options = {}) => {
    const started = Date.now();
    console.log(`  building ${label}…`);
    const result = spawnSync(bin, args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,
      timeout: 1800000,
      ...options,
    });
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    if (result.status !== 0) {
      fs.writeFileSync(
        path.join(temp, `${label}-build.log`),
        `${result.stdout ?? ""}\n${result.stderr ?? ""}`,
      );
    }
    steps.push({
      label,
      exitCode: result.status,
      seconds,
      tail: `${result.stdout ?? ""}${result.stderr ?? ""}`.slice(-2000),
    });
    return result;
  };
  if (includeTs) {
    for (const pkg of [
      "@docfabric/kdoc-renderer",
      "@docfabric/kdoc-tiptap",
      "@docfabric/kdoc-diff",
      "@docfabric/kdoc-editor",
    ]) {
      const result = build(pkg, "pnpm", ["--filter", pkg, "build"]);
      assert.equal(result.status, 0, `${pkg} build failed: ${steps.at(-1).tail}`);
    }
  }
  const embed = build("admin-embed", "pnpm", ["console:embed", "--skip-go"], {
    env: { ...process.env, PATH: basePathEnv },
  });
  assert.equal(embed.status, 0, `admin embed failed: ${steps.at(-1).tail}`);

  const serverBin = path.join(buildDir, "docfabric-server");
  const workerBin = path.join(buildDir, "docfabric-worker");
  const goEnv = { ...process.env, PATH: basePathEnv, GOTOOLCHAIN: "local" };
  const server = build(
    "go-server",
    goBin,
    ["build", "-o", serverBin, "./cmd/server"],
    { cwd: path.join(root, "backend"), env: goEnv },
  );
  assert.equal(server.status, 0, `server build failed: ${steps.at(-1).tail}`);
  const worker = build(
    "go-worker",
    goBin,
    ["build", "-o", workerBin, "./cmd/worker"],
    { cwd: path.join(root, "backend"), env: goEnv },
  );
  assert.equal(worker.status, 0, `worker build failed: ${steps.at(-1).tail}`);

  const renderer = build("site-renderer", "pnpm", [
    "--dir",
    "apps/site-renderer",
    "build",
  ], {
    env: {
      ...process.env,
      DOCFABRIC_RENDERER_MODE: "multi-site",
      DOCFABRIC_CORE_URL: coreBase,
      DOCFABRIC_RENDERER_SECRET: rendererSecret,
    },
  });
  assert.equal(renderer.status, 0, `renderer build failed: ${steps.at(-1).tail}`);
  return { steps, serverBin, workerBin };
}

/* --------------------------------------------------------------- AI mock */

let auxiliaryAIServer = null;
let mockGuideApiDefinitionId = null;
const aiMock = { translateBatches: 0, authoringBatches: 0, guideBatches: 0, prompts: [] };

async function startAiMock() {
  const server = http.createServer((request, response) => {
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
      const systemPrompt = String(
        messages.find((m) => m?.role === "system")?.content ?? "",
      );
      const lastUser = String(
        [...messages].reverse().find((m) => m?.role === "user")?.content ?? "",
      );
      aiMock.prompts.push({ user: lastUser.slice(0, 400), stream: Boolean(parsed.stream) });
      if (!request.url.startsWith("/v1/chat/completions")) {
        response.writeHead(404).end();
        return;
      }
      if (systemPrompt.includes("getting-started") && !parsed.stream) {
        aiMock.guideBatches += 1;
        const apiId = mockGuideApiDefinitionId ?? "api_mock";
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(
          JSON.stringify({
            model: "mock-chat",
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: "Pets API 入门指南",
                    suggestedSlug: "pets-api-getting-started",
                    body: {
                      schema: "kdoc",
                      version: 1,
                      type: "document",
                      content: [
                        {
                          type: "heading",
                          id: "g_h1",
                          attrs: { level: 1 },
                          content: [{ type: "text", text: "Pets API 入门指南" }],
                        },
                        {
                          type: "paragraph",
                          id: "g_p1",
                          content: [{ type: "text", text: "通过以下端点快速开始调用。" }],
                        },
                        {
                          type: "apiRef",
                          id: "g_ref_ok",
                          attrs: { apiDefinitionId: apiId, operationId: "listPets" },
                        },
                      ],
                    },
                  }),
                },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 18, completion_tokens: 24, total_tokens: 42 },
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

      const authoringMarkdown = [
        "# AI 润色标题",
        "",
        "这是 AI 润色后的正文段落，包含更清晰的操作说明。",
        "",
        "- AI 要点一",
        "- AI 要点二",
      ].join("\n");

      if (!parsed.stream) {
        if (translated) aiMock.translateBatches += 1;
        else aiMock.authoringBatches += 1;
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(
          JSON.stringify({
            model: "mock-chat",
            choices: [
              {
                message: {
                  content: translated
                    ? JSON.stringify({ translations: translated })
                    : authoringMarkdown,
                },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
          }),
        );
        return;
      }
      response.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
      });
      if (translated) {
        aiMock.translateBatches += 1;
        const json = JSON.stringify({ translations: translated });
        for (let i = 0; i < json.length; i += 64) {
          response.write(
            `data: ${JSON.stringify({
              model: "mock-chat",
              choices: [{ delta: { content: json.slice(i, i + 64) } }],
            })}\n\n`,
          );
        }
      } else {
        aiMock.authoringBatches += 1;
        for (let i = 0; i < authoringMarkdown.length; i += 48) {
          response.write(
            `data: ${JSON.stringify({
              model: "mock-chat",
              choices: [
                { delta: { content: authoringMarkdown.slice(i, i + 48) } },
              ],
            })}\n\n`,
          );
        }
      }
      response.write(
        `data: ${JSON.stringify({
          model: "mock-chat",
          choices: [{ delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        })}\n\n`,
      );
      response.end("data: [DONE]\n\n");
    });
  });
  const port = await freePort();
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  auxiliaryAIServer = server;
  return `http://127.0.0.1:${port}/v1`;
}

/* ------------------------------------------------------------- stack boot */

async function startIsolatedStack() {
  const compose = fs.readFileSync(
    path.join(root, "deploy/compose.yaml"),
    "utf8",
  );
  run.environment.startedAt = new Date().toISOString();
  run.baseline = command("git", ["rev-parse", "HEAD"]);

  // 1. PostgreSQL 17.2（compose 锁定摘要）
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
    queryDb(emptyDb, "SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
  );
  assert.equal(emptyTables, 140, "0001..0002 yields 140 public tables");
  applySQL(emptyDb, migrationSQL(migrations));
  run.migrations.empty = { database: emptyDb, migrations: 2, tables: emptyTables };
  markPass(`一次性 PostgreSQL 17.2 就绪，空库 0001..0002 / ${emptyTables} 表 / 幂等重放通过`);

  // 2. RustFS
  storageState = await startObjectStorage(storageContainer);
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

  // 3. Meilisearch v1.55
  const meiliMatch = compose.match(
    /image:\s*(getmeili\/meilisearch@sha256:[0-9a-f]{64})/,
  );
  assert(meiliMatch, "deploy/compose.yaml must pin Meilisearch by digest");
  meiliKey = `p2t137-${crypto.randomBytes(8).toString("hex")}`;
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

  // 4. 业务库、Core/Worker/Renderer 端口与共享环境
  createDb(stackDb);
  applySQL(stackDb, migrationSQL(migrations));
  coreOrigin = `http://127.0.0.1:${await freePort()}`;
  coreBase = `${coreOrigin}/api/v1`;
  rendererBase = `http://127.0.0.1:${await freePort()}`;
  rendererSecret = `p2t137-renderer-${crypto.randomBytes(12).toString("hex")}`;
  const oidcKey = crypto.randomBytes(32).toString("hex");
  const sharedEnv = {
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: stackDb,
    PGSSLMODE: "disable",
    ...storageState.env,
    DOCFABRIC_S3_BUCKET: bucket,
    DOCFABRIC_S3_PREFIX: "p2t137/",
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

  let serverBin;
  let workerBin;
  if (!skipBuild) {
    const built = buildWorkspaceArtifacts(false);
    serverBin = built.serverBin;
    workerBin = built.workerBin;
    run.environment.builds = built.steps.map((step) => ({
      label: step.label,
      exitCode: step.exitCode,
      seconds: step.seconds,
    }));
    assert.ok(
      built.steps.every((step) => step.exitCode === 0),
      "all build steps exit 0",
    );
  } else {
    serverBin = path.join(buildDir, "docfabric-server");
    workerBin = path.join(buildDir, "docfabric-worker");
    assert.ok(fs.existsSync(serverBin), "skip-build requires existing server binary");
    assert.ok(fs.existsSync(workerBin), "skip-build requires existing worker binary");
  }

  const dbEnv = {
    ...process.env,
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
    ...sharedEnv,
  };
  const bootstrapBin = path.join(buildDir, "identity-bootstrap");
  command(goBin, ["build", "-o", bootstrapBin, "./cmd/identity-bootstrap"], {
    cwd: path.join(root, "backend"),
    env: dbEnv,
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
          "P2T137 可嵌入编辑器验收组织",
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
  bootstrap(adminUserId, "T137 Admin", adminEmail);
  bootstrap(editorUserId, "T137 Editor", editorEmail);
  bootstrap(reviewerUserId, "T137 Reviewer", reviewerEmail);
  bootstrap(viewerUserId, "T137 Viewer", viewerEmail);
  bootstrap(outsiderUserId, "T137 Outsider", outsiderEmail);

  const archivedSeedBody = kdoc(
    heading("p2t137-arch-h1", 1, "归档文档"),
    paragraph("p2t137-arch-p", "归档空间保留只读与导出能力。"),
  );
  query(`
    UPDATE users SET must_change_password=false
     WHERE email IN (${literal(adminEmail)},${literal(editorEmail)},${literal(reviewerEmail)},${literal(viewerEmail)},${literal(outsiderEmail)});
    UPDATE organization_memberships SET role='editor' WHERE user_id='${editorUserId}';
    UPDATE organization_memberships SET role='reviewer' WHERE user_id='${reviewerUserId}';
    UPDATE organization_memberships SET role='viewer' WHERE user_id='${viewerUserId}';
    UPDATE organization_memberships SET role='viewer' WHERE user_id='${outsiderUserId}';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
      ('${projectId}','${orgId}','P2T137 可嵌入编辑器验收项目','zh-CN','prj137-mv1'),
      ('${archivedProjectId}','${orgId}','P2T137 归档项目','zh-CN','prj137-mv2');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${projectId}','${adminUserId}','administrator'),
      ('${projectId}','${editorUserId}','editor'),
      ('${projectId}','${reviewerUserId}','reviewer'),
      ('${projectId}','${viewerUserId}','viewer'),
      ('${archivedProjectId}','${adminUserId}','administrator');
    UPDATE projects SET lifecycle='archived' WHERE id='${archivedProjectId}';
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug) VALUES
      ('${spaceMainId}','${projectId}','P2T137 主空间','zh-CN','inherit','p2t137-main'),
      ('${spaceSiteId}','${projectId}','P2T137 站点空间','zh-CN','inherit','p2t137-site'),
      ('${spaceArchivedId}','${projectId}','P2T137 归档空间','zh-CN','inherit','p2t137-archived');
    INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES
      ('p2t137-archdoc','${projectId}','${spaceArchivedId}','p2t137-arch-mv','p2t137-archived-doc');
    INSERT INTO document_variants(document_id,locale,editorial_state) VALUES
      ('p2t137-archdoc','zh-CN','draft');
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
      ('p2t137-archdoc','zh-CN','w1','归档文档','Internal',${jsonb(archivedSeedBody)});
    INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body) VALUES
      ('p2t137-archdoc','zh-CN',1,'w1','归档文档','Internal',${jsonb(archivedSeedBody)});
    UPDATE document_variants SET editorial_state='approved', approved_revision=1
      WHERE document_id='p2t137-archdoc' AND locale='zh-CN';
    INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
      ('p2t137-archdoc','${spaceArchivedId}','document',NULL,1,'p2t137-archdoc','p2t137-arch-sn');
    UPDATE spaces SET lifecycle='archived' WHERE id='${spaceArchivedId}';
  `);

  // Core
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

  // Worker（host 运行时；真实 Go worker + typst）
  const workerEnv = { ...process.env, PATH: basePathEnv, GOTOOLCHAIN: "local" };
  for (const [k, v] of serverEnvPairs) workerEnv[k] = v;
  workerEnv.DOCFABRIC_WORKER_POLL_INTERVAL = "150ms";
  workerEnv.DOCFABRIC_WORKER_TRANSFER_CONCURRENCY = "2";
  workerEnv.DOCFABRIC_EXPORT_CLEANUP_INTERVAL = "30s";
  workerEnv.DOCFABRIC_EXPORT_TIMEOUT = "5m";
  if (typstBin) workerEnv.DOCFABRIC_TYPST_BIN = typstBin;
  startProcess("worker", workerBin, [], {
    cwd: path.join(root, "backend"),
    env: workerEnv,
  });
  markPass(`真实 Go Worker 启动（poll 150ms${typstBin ? `，typst ${typstBin}` : "，未配置 typst"}）`);

  // site-renderer（真实构建产物）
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
  markPass(
    `真实 site-renderer 就绪（${rendererBase}，multi-site）`,
  );

  // 登录会话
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
  markPass("五类角色真实会话登录成功");
}

/* --------------------------------------------------------- admin helpers */

const PNG_BASE64_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==";

function adminHash(hashPath) {
  return `${coreOrigin}/admin/#${hashPath}`;
}

const docUrl = (documentId, spaceId = spaceMainId, extra = "") =>
  adminHash(
    `/projects/${projectId}/spaces/${spaceId}/docs/${documentId}?locale=zh-CN${extra}`,
  );
const faqUrl = (faqId) =>
  adminHash(`/projects/${projectId}/faq?faqId=${faqId}&locale=zh-CN`);
const snippetUrl = (snippetId) =>
  adminHash(`/projects/${projectId}/snippets?snippetId=${snippetId}&locale=zh-CN`);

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

async function navigate(page, url) {
  await page.goto("about:blank");
  await page.goto(url, { waitUntil: "domcontentloaded" });
}

async function waitEditor(page, label = "文档正文") {
  await page
    .locator(`[aria-label="${label}"]`)
    .first()
    .waitFor({ timeout: 60000 });
  await page.waitForTimeout(400);
}

async function toggleEditorVariant(page, variant) {
  const trigger = page.locator('[data-testid="editor-variant-toggle"]').first();
  await trigger.waitFor({ timeout: 30000 });
  if ((await trigger.getAttribute("data-editor-variant")) === variant) return;
  await trigger.click();
  await page
    .locator(`[data-testid="editor-variant-option-${variant}"]`)
    .click();
  await page
    .locator(`[data-kdoc-editor][data-variant="${variant}"]`)
    .first()
    .waitFor({ timeout: 30000 });
  await page.waitForTimeout(350);
}

async function selectTextInEditor(page, ariaLabel, blockId, start = 0, end = 4) {
  await page.evaluate(
    ({ ariaLabel: label, blockId: id, start: from, end: to }) => {
      const root = document.querySelector(`[aria-label="${label}"]`);
      if (!root) throw new Error(`editor ${label} not found`);
      const block = id
        ? root.querySelector(`[data-block-id="${id}"]`)
        : root.querySelector("p, h1, h2");
      if (!block) throw new Error(`block ${id} not found`);
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      const textNode = walker.nextNode();
      if (!textNode) throw new Error(`block ${id} has no text`);
      const max = textNode.nodeValue?.length ?? 0;
      const fromPos = root.editor?.view?.posAtDOM
        ? root.editor.view.posAtDOM(textNode, Math.min(from, max))
        : null;
      const toPos = root.editor?.view?.posAtDOM
        ? root.editor.view.posAtDOM(textNode, Math.min(to, max))
        : null;
      if (fromPos !== null && toPos !== null) {
        root.editor.chain().setTextSelection({ from: fromPos, to: toPos }).focus().run();
        return;
      }
      const range = document.createRange();
      range.setStart(textNode, Math.min(from, max));
      range.setEnd(textNode, Math.min(to, max));
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    },
    { ariaLabel, blockId, start, end },
  );
  await page.waitForTimeout(120);
}

async function clickClassicAction(page, action) {
  await page
    .locator(`[data-testid="classic-toolbar"] [data-classic-action="${action}"]`)
    .first()
    .click();
  await page.waitForTimeout(120);
}

async function waitSaveStatus(page, testId, timeout = 30000) {
  await waitFor(
    `save status ${testId}`,
    async () => {
      const text = await page
        .locator(`[data-testid="${testId}"]`)
        .first()
        .textContent()
        .catch(() => "");
      return /已保存/.test(text ?? "") ? text : null;
    },
    timeout,
    200,
  );
}

async function seedFaq(question) {
  const created = await ok(adminCookie, "POST", `/projects/${projectId}/faqs`, {
    locale: "zh-CN",
    question,
    audience: "Internal",
    answer: kdoc(
      paragraph("p2t137-faq-p1", `${BODY_MARKER} FAQ 答案正文。`),
      {
        type: "table",
        id: "p2t137-faq-table",
        content: [
          tableRow(
            "p2t137-faq-tr1",
            tableCell("p2t137-faq-c1", "问题分类"),
            tableCell("p2t137-faq-c2", "安装"),
          ),
        ],
      },
    ),
  });
  const faqId = created.body.faqId;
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
      expectedApprovedRevision: null,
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
    { action: "submit", revision, expectedApprovedRevision: null },
    { "If-Match": editorial.etag },
  );
  const editorial2 = await ok(
    adminCookie,
    "GET",
    `/faqs/${faqId}/editorial?locale=zh-CN`,
  );
  await ok(
    adminCookie,
    "POST",
    `/faqs/${faqId}/editorial?locale=zh-CN`,
    { action: "approve", revision, expectedApprovedRevision: null },
    { "If-Match": editorial2.etag },
  );

  // 第二个修订保持 in_review，供真实审校入口使用
  const draft2 = await ok(
    adminCookie,
    "GET",
    `/faqs/${faqId}/draft?locale=zh-CN`,
  );
  await ok(
    adminCookie,
    "PUT",
    `/faqs/${faqId}/draft?locale=zh-CN`,
    {
      expectedApprovedRevision: revision,
      question: `${question}（待审阅）`,
      audience: "Internal",
      answer: kdoc(
        paragraph("p2t137-faq-p1", `${BODY_MARKER} FAQ 待审阅答案正文。`),
      ),
    },
    { "If-Match": draft2.etag },
  );
  const draft3 = await ok(
    adminCookie,
    "GET",
    `/faqs/${faqId}/draft?locale=zh-CN`,
  );
  const frozen2 = await ok(
    adminCookie,
    "POST",
    `/faqs/${faqId}/revisions?locale=zh-CN`,
    {
      expectedWorkingCopyVersion: draft3.body.workingCopyVersion,
      expectedApprovedRevision: revision,
    },
  );
  const editorial3 = await ok(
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
      revision: frozen2.body.revision,
      expectedApprovedRevision: revision,
    },
    { "If-Match": editorial3.etag },
  );
  return {
    faqId,
    approvedRevision: revision,
    reviewRevision: frozen2.body.revision,
  };
}

async function seedSnippet(name) {
  const created = await ok(adminCookie, "POST", `/projects/${projectId}/snippets`, {
    name,
    locale: "zh-CN",
    body: kdoc(
      paragraph("p2t137-sn-p1", `${BODY_MARKER} 复用内容正文。`),
      {
        type: "details",
        id: "p2t137-sn-details",
        attrs: { summary: "复用内容折叠说明" },
        content: [paragraph("p2t137-sn-det-p", "折叠块内正文。")],
      },
    ),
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
      expectedApprovedRevision: null,
    },
  );
  const snippet = await ok(adminCookie, "GET", `/snippets/${snippetId}`);
  await ok(
    adminCookie,
    "POST",
    `/snippets/${snippetId}/revisions/${frozen.body.revision}/approve?locale=zh-CN`,
    { expectedApprovedRevision: null },
    { "If-Match": snippet.etag },
  );
  // 第二个未批准修订，供审核入口使用
  const draft2 = await ok(
    adminCookie,
    "GET",
    `/snippets/${snippetId}/draft?locale=zh-CN`,
  );
  await ok(
    adminCookie,
    "PUT",
    `/snippets/${snippetId}/draft?locale=zh-CN`,
    {
      expectedApprovedRevision: frozen.body.revision,
      body: kdoc(
        paragraph("p2t137-sn-p1", `${BODY_MARKER} 复用内容待审阅正文。`),
      ),
    },
    { "If-Match": draft2.etag },
  );
  const draft3 = await ok(
    adminCookie,
    "GET",
    `/snippets/${snippetId}/draft?locale=zh-CN`,
  );
  const frozen2 = await ok(
    adminCookie,
    "POST",
    `/snippets/${snippetId}/revisions?locale=zh-CN`,
    {
      expectedWorkingCopyVersion: draft3.body.workingCopyVersion,
      expectedApprovedRevision: frozen.body.revision,
    },
  );
  return {
    snippetId,
    approvedRevision: frozen.body.revision,
    pendingRevision: frozen2.body.revision,
  };
}

async function createSiteAndActivate(spaceId, name, template = "help-center") {
  const created = await ok(adminCookie, "POST", `/projects/${projectId}/sites`, {
    name,
    template,
    ownerUserId: adminUserId,
  });
  const siteId = created.body.siteId;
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
          label: "P2T137 主空间",
          spaceId,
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
  const build = await ok(
    adminCookie,
    "POST",
    `/sites/${siteId}/publications/${snap.body.publicationId}/builds`,
    { retryOf: null },
  );
  await waitFor(
    `site build ${build.body.buildId}`,
    async () => {
      const detail = await ok(
        adminCookie,
        "GET",
        `/sites/${siteId}/builds/${build.body.buildId}`,
      );
      if (detail.body.state === "failed") {
        throw new Error(JSON.stringify(detail.body));
      }
      return detail.body.state === "succeeded" ? detail.body : null;
    },
    300000,
    400,
  );
  const comparison = await ok(
    adminCookie,
    "GET",
    `/sites/${siteId}/builds/${build.body.buildId}/activation`,
  );
  await ok(
    adminCookie,
    "POST",
    `/sites/${siteId}/builds/${build.body.buildId}/activation`,
    {
      confirmed: true,
      comparisonToken: comparison.body.comparisonToken,
    },
  );
  const site = await ok(adminCookie, "GET", `/sites/${siteId}`);
  return {
    siteId,
    publicationId: snap.body.publicationId,
    buildId: build.body.buildId,
    slug: site.body.slug,
    mountPrefix: `/s/${site.body.slug}`,
  };
}

/* ------------------------------------------------------------ ZIP reader */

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

/* ================================================================ S5 scene */

async function sceneS5() {
  await scene(
    {
      id: 5,
      title:
        "真实隔离全栈 admin-web：经典/块式无损切换与偏好、Document/FAQ/Snippet 约束、批注/AI/viewer/归档边界、asset-only/SSRF、全站对比入口、Publication 与 site-renderer",
    },
    async (entry) => {
      /* --------------------------------------------------------- seed data */

      const assetResponse = await ok(
        adminCookie,
        "POST",
        `/projects/${projectId}/assets`,
        {
          name: "P2T137 验收图片",
          defaultAltText: "P2T137 默认图片说明",
          mediaType: "image/png",
          content: PNG_BASE64_1PX,
        },
      );
      const assetId = assetResponse.body.assetId;
      assert.ok(assetId, "asset created");

      const classicBodyWithImage = kdoc(
        ...CLASSIC_BODY.content,
        imageBlock("p2t137-img", assetId, "经典模式发布图片", 320),
      );

      const docClassic = await seedDocument({
        title: `经典模式验收文档 ${CLASSIC_MARKER}`,
        spaceId: spaceMainId,
        audience: "Public",
        body: classicBodyWithImage,
        approve: true,
      });
      const docSite = await seedDocument({
        title: `站点发布验收文档 ${BODY_MARKER}`,
        spaceId: spaceSiteId,
        audience: "Public",
        body: siteBody(assetId),
        approve: true,
      });
      const docAi = await seedDocument({
        title: `AI 对比验收文档 ${AI_MARKER}`,
        spaceId: spaceMainId,
        body: AI_BODY,
        approve: true,
      });
      const docEnBody = await documentDraft(docAi.documentId);
      await ok(adminCookie, "POST", `/documents/${docAi.documentId}/variants`, {
        locale: "en-US",
        copyFromLocale: "zh-CN",
        copyBasis: "working_copy",
        title: "AI comparison document",
        audience: "Internal",
        body: docEnBody.body,
      });
      const docConflict = await seedDocument({
        title: `冲突验收文档 ${CLASSIC_MARKER}`,
        spaceId: spaceMainId,
        body: kdoc(
          heading("p2t137-conflict-h1", 1, "冲突验收文档"),
          paragraph("p2t137-conflict-p", "服务器版本一"),
        ),
        approve: true,
      });
      await saveDocumentDraft(
        docConflict.documentId,
        kdoc(
          heading("p2t137-conflict-h1", 1, "冲突验收文档"),
          paragraph("p2t137-conflict-p", "服务器版本二（UI 加载后再次变更）"),
        ),
        "冲突验收文档",
      );
      const docImport = await seedDocument({
        title: `导入覆盖验收文档 ${IMPORT_MARKER}`,
        spaceId: spaceMainId,
        body: IMPORT_BODY,
        approve: true,
      });
      const docAssetOnly = await seedDocument({
        title: "asset-only 边界验收文档",
        spaceId: spaceMainId,
        body: kdoc(paragraph("p2t137-asset-p", "asset-only 边界")),
        approve: false,
      });
      const faq = await seedFaq(`P2T137 FAQ ${CLASSIC_MARKER}`);
      const snippet = await seedSnippet(`P2T137 复用内容 ${CLASSIC_MARKER}`);

      const annotation = await ok(
        adminCookie,
        "POST",
        `/documents/${docClassic.documentId}/annotation-threads`,
        {
          locale: "zh-CN",
          anchor: {
            kind: "text_range",
            startBlockId: "p2t137-p1",
            endBlockId: "p2t137-p1",
            startOffset: 0,
            endOffset: Math.min(8, BODY_MARKER.length),
            exactText: BODY_MARKER.slice(0, 8),
            prefix: "",
            suffix: "",
          },
          anchorContext: { source: "working_copy", revisionNumber: null },
          body: `经典模式批注 ${ANN_MARKER}`,
          mentionedUserIds: [],
        },
      );
      assert.equal(annotation.status, 201);
      markPass("全栈种子数据就绪（文档/FAQ/Snippet/资产/批注）");

      /* ----------------------------------------------------- admin context */

      const adminContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      await loginThroughUi(adminContext, adminEmail);
      const adminStorage = await adminContext.storageState();
      const { page: adminPage, errors: adminErrors } = await newPage(
        adminContext,
        "S5-admin",
      );

      /* ------------------------------------ A. Document classic variant */

      await navigate(adminPage, docUrl(docClassic.documentId));
      await waitEditor(adminPage, "文档正文");
      assert.equal(
        await adminPage
          .locator("[data-kdoc-editor]")
          .first()
          .getAttribute("data-variant"),
        "block",
        "default editor variant is block",
      );
      const contentBefore = await adminPage
        .locator('[aria-label="文档正文"]')
        .innerText();
      assert.match(contentBefore, new RegExp(BODY_MARKER));

      const draftBeforeToggle = await documentDraft(docClassic.documentId);
      await toggleEditorVariant(adminPage, "classic");
      assert.equal(
        await adminPage
          .locator("[data-kdoc-editor]")
          .first()
          .getAttribute("data-variant"),
        "classic",
      );
      assert.ok(
        (await adminPage.locator('[data-testid="classic-toolbar"]').count()) >= 1,
        "classic toolbar visible",
      );
      assert.equal(
        await adminPage.evaluate(() =>
          localStorage.getItem("docfabric.admin.editorVariant.v1"),
        ),
        "classic",
        "variant preference persisted",
      );
      const contentAfter = await adminPage
        .locator('[aria-label="文档正文"]')
        .innerText();
      assert.equal(
        contentAfter.replace(/\s+/g, " ").trim(),
        contentBefore.replace(/\s+/g, " ").trim(),
        "variant switch preserves content",
      );
      const draftAfterToggle = await documentDraft(docClassic.documentId);
      assert.equal(
        draftAfterToggle.etag,
        draftBeforeToggle.etag,
        "variant switch never writes WorkingCopy",
      );

      await selectTextInEditor(adminPage, "文档正文", "p2t137-li1-p", 0, 4);
      await adminPage
        .locator('.editor-bubble[data-bubble-context="text"]')
        .waitFor({ timeout: 10000 });
      assert.ok(
        (await adminPage
          .locator('.editor-bubble[data-bubble-context="text"]')
          .count()) >= 1,
        "classic mode restores floating text bubble in admin editor",
      );
      await clickClassicAction(adminPage, "bold");
      await adminPage.waitForTimeout(1500);
      const saveButton = adminPage
        .getByRole("button", { name: "保存草稿", exact: true })
        .first();
      if (await saveButton.isEnabled().catch(() => false)) {
        await saveButton.click();
      }
      const domBold = await adminPage
        .locator('[aria-label="文档正文"] strong')
        .count();
      const afterBold = await waitFor(
        "classic bold persisted to WorkingCopy",
        async () => {
          const draft = await documentDraft(docClassic.documentId);
          return JSON.stringify(draft.body).includes('"bold"') ? draft : null;
        },
        20000,
        300,
      );
      assert.ok(domBold >= 1, "classic toolbar bold rendered in editor");
      assert.ok(
        JSON.stringify(afterBold.body).includes('"bold"'),
        "classic toolbar bold persisted to WorkingCopy",
      );

      await navigate(adminPage, docUrl(docClassic.documentId));
      await waitEditor(adminPage, "文档正文");
      assert.equal(
        await adminPage
          .locator("[data-kdoc-editor]")
          .first()
          .getAttribute("data-variant"),
        "classic",
        "classic preference survives reload",
      );
      assert.ok(
        (await adminPage.locator('[aria-label="文档正文"] strong').count()) >= 1,
        "bold survives reload",
      );

      await toggleEditorVariant(adminPage, "block");
      assert.equal(
        await adminPage
          .locator("[data-kdoc-editor]")
          .first()
          .getAttribute("data-variant"),
        "block",
      );
      assert.equal(await adminPage.locator('[data-testid="classic-toolbar"]').count(), 0);
      assert.match(
        await adminPage.locator('[aria-label="文档正文"]').innerText(),
        new RegExp(BODY_MARKER),
      );
      markPass("Document：块式↔传统无损切换、偏好记忆、经典工具栏编辑保存 200");

      /* --------------------- approve the classic edit for publication */

      const classicRevision2 = await freezeRevision(docClassic.documentId);
      await editorialAction(docClassic.documentId, "submit", classicRevision2);
      await editorialAction(docClassic.documentId, "approve", classicRevision2);

      // 站点文档通过经典模式编辑并保存，再由 API 提审批准，确保发布内容
      // 确实来自 P2-E29 编辑链路，而不是 SQL/种子绕过。
      await navigate(adminPage, docUrl(docSite.documentId, spaceSiteId));
      await waitEditor(adminPage, "文档正文");
      await toggleEditorVariant(adminPage, "classic");
      await selectTextInEditor(adminPage, "文档正文", "p2t137-site-p1", 0, 8);
      await clickClassicAction(adminPage, "italic");
      await adminPage.waitForTimeout(1600);
      const siteSave = adminPage
        .getByRole("button", { name: "保存草稿", exact: true })
        .first();
      if (await siteSave.isEnabled().catch(() => false)) await siteSave.click();
      await waitSaveStatus(adminPage, "save-status");
      const siteRevision2 = await freezeRevision(docSite.documentId);
      await editorialAction(docSite.documentId, "submit", siteRevision2);
      await editorialAction(docSite.documentId, "approve", siteRevision2);

      /* --------------------------------------------- Publication + renderer */

      const site = await createSiteAndActivate(
        spaceSiteId,
        "P2T137 可嵌入编辑器站点",
        "help-center",
      );
      const publicPublication = await ok(
        undefined,
        "GET",
        `/public/sites/${site.siteId}/publication`,
      );
      assert.equal(publicPublication.body.manifest.version, 3);
      const publishedDoc = publicPublication.body.manifest.documents.find(
        (document) => document.documentId === docSite.documentId,
      );
      assert.ok(publishedDoc, "publication manifest contains site document");
      assert.ok(
        publicPublication.body.manifest.assets.some(
          (asset) => asset.assetId === assetId,
        ),
        "publication manifest pins asset",
      );
      const readerUrl = `${rendererBase}${site.mountPrefix}${publishedDoc.route}`;
      await waitFor(
        "site-renderer serves classic publication",
        async () => (await fetch(readerUrl)).status === 200,
        90000,
        300,
      );
      const readerHtml = await (await fetch(readerUrl)).text();
      assert.match(readerHtml, new RegExp(BODY_MARKER), "renderer HTML contains body marker");
      assert.match(
        readerHtml,
        /_pub\/[^"']+\/assets\//,
        "renderer HTML references pinned publication asset",
      );
      const assetMatch = /src="([^"]*_pub\/[^"]*\/assets\/[^"]+)"/.exec(
        readerHtml,
      );
      assert.ok(assetMatch, "renderer asset URL present");
      const assetFetch = await fetch(
        assetMatch[1].startsWith("http")
          ? assetMatch[1]
          : `${rendererBase}${assetMatch[1]}`,
      );
      assert.equal(assetFetch.status, 200, "renderer asset bytes served");
      const assetBytes = Buffer.from(await assetFetch.arrayBuffer());
      assert.equal(assetBytes.subarray(1, 4).toString("ascii"), "PNG");
      markPass(
        "Publication 快照/构建/激活成功；site-renderer 渲染经典模式保存文档与 assetId 图片（asset-only 轨）",
      );

      /* ------------------------------------------------ B. FAQ editor */

      await navigate(adminPage, faqUrl(faq.faqId));
      await waitEditor(adminPage, "FAQ 答案");
      await toggleEditorVariant(adminPage, "classic");
      await adminPage
        .locator('[data-testid="classic-insert-components-trigger"]')
        .click();
      await adminPage.waitForTimeout(200);
      const faqKinds = await adminPage
        .locator('[data-classic-insert-kind]')
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute("data-classic-insert-kind")),
        );
      assert.ok(faqKinds.includes("callout"), "FAQ exposes callout");
      assert.ok(!faqKinds.includes("details"), "FAQ restriction hides details");
      assert.ok(!faqKinds.includes("snippetRef"), "FAQ restriction hides snippetRef");
      assert.ok(!faqKinds.includes("documentRef"), "FAQ hides documentRef insert");
      await adminPage.keyboard.press("Escape");

      await selectTextInEditor(adminPage, "FAQ 答案", "p2t137-faq-p1", 0, 8);
      await clickClassicAction(adminPage, "italic");
      await adminPage.waitForTimeout(1500);
      const faqSave = adminPage
        .getByRole("button", { name: "保存草稿", exact: true })
        .first();
      if (await faqSave.isEnabled().catch(() => false)) await faqSave.click();
      const faqDraft = await waitFor(
        "FAQ italic persisted",
        async () => {
          const response = await ok(
            adminCookie,
            "GET",
            `/faqs/${faq.faqId}/draft?locale=zh-CN`,
          );
          return JSON.stringify(response.body.answer).includes('"italic"')
            ? response
            : null;
        },
        20000,
        300,
      );
      assert.ok(
        JSON.stringify(faqDraft.body.answer).includes('"italic"'),
        "FAQ classic toolbar edit persisted",
      );
      await toggleEditorVariant(adminPage, "block");
      assert.equal(
        await adminPage
          .locator("[data-kdoc-editor]")
          .first()
          .getAttribute("data-variant"),
        "block",
        "FAQ restores block variant cleanly",
      );
      await toggleEditorVariant(adminPage, "classic");
      markPass("FAQ：block↔classic 切换与传统工具栏编辑保存 200，FAQ 约束隐藏 details/snippetRef/documentRef");

      // FAQ review entry
      const faqReviewButton = adminPage
        .getByRole("button", { name: "审阅修订", exact: true })
        .first();
      if ((await faqReviewButton.count()) > 0 && (await faqReviewButton.isEnabled())) {
        await faqReviewButton.click();
      } else {
        await adminPage.getByRole("button", { name: "修订历史", exact: true }).click();
        await adminPage
          .locator('[data-testid="revision-history-diff-2"]')
          .click();
      }
      await adminPage
        .locator('[data-entity-kind="faq"] [data-kdoc-diff]')
        .waitFor({ timeout: 30000 });
      await adminPage
        .locator('[data-entity-kind="faq"] [data-diff-view-tab="split"]')
        .click();
      await adminPage.waitForTimeout(250);
      const faqDiff = adminPage.locator('[data-entity-kind="faq"] [data-kdoc-diff]');
      const faqDiffMode = await faqDiff.getAttribute("data-view-mode");
      if (faqDiffMode !== "split") {
        assert.equal(faqDiffMode, "unified", "FAQ split falls back to unified when narrow");
        assert.ok(
          (await faqDiff.locator("[data-diff-narrow-fallback]").count()) >= 1,
          "FAQ narrow fallback notice",
        );
      }
      await faqDiff.locator('[data-diff-view-tab="source"]').click();
      await adminPage.waitForTimeout(200);
      assert.equal(await faqDiff.getAttribute("data-view-mode"), "source");
      await shot(adminPage, "s5-faq-review-diff");
      markPass("FAQ 审校入口复用 @docfabric/kdoc-diff（三视图切换）");

      /* --------------------------------------------- C. Snippet editor */

      await navigate(adminPage, snippetUrl(snippet.snippetId));
      await waitEditor(adminPage, "片段正文");
      await toggleEditorVariant(adminPage, "classic");
      await adminPage
        .locator('[data-testid="classic-insert-components-trigger"]')
        .click();
      await adminPage.waitForTimeout(200);
      const snippetKinds = await adminPage
        .locator('[data-classic-insert-kind]')
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute("data-classic-insert-kind")),
        );
      assert.ok(snippetKinds.includes("details"), "Snippet exposes details");
      assert.ok(!snippetKinds.includes("documentRef"), "Snippet hides documentRef");
      await adminPage.keyboard.press("Escape");
      await selectTextInEditor(adminPage, "片段正文", "p2t137-sn-p1", 0, 8);
      await clickClassicAction(adminPage, "underline");
      await adminPage.waitForTimeout(1500);
      const snippetSave = adminPage
        .getByRole("button", { name: "保存草稿", exact: true })
        .first();
      if (await snippetSave.isEnabled().catch(() => false)) await snippetSave.click();
      const snippetDraft = await waitFor(
        "Snippet underline persisted",
        async () => {
          const response = await ok(
            adminCookie,
            "GET",
            `/snippets/${snippet.snippetId}/draft?locale=zh-CN`,
          );
          return JSON.stringify(response.body.body).includes('"underline"')
            ? response
            : null;
        },
        20000,
        300,
      );
      assert.ok(
        JSON.stringify(snippetDraft.body.body).includes('"underline"'),
        "Snippet classic toolbar edit persisted",
      );
      await toggleEditorVariant(adminPage, "block");
      assert.equal(
        await adminPage
          .locator("[data-kdoc-editor]")
          .first()
          .getAttribute("data-variant"),
        "block",
        "Snippet restores block variant cleanly",
      );
      await toggleEditorVariant(adminPage, "classic");
      markPass("Snippet：block↔classic 切换与传统工具栏编辑保存 200，详情块可用且不提供文档引用");

      const snippetReview = adminPage
        .getByRole("button", { name: "审阅修订", exact: true })
        .first();
      if ((await snippetReview.count()) > 0 && (await snippetReview.isEnabled())) {
        await snippetReview.click();
      } else {
        await adminPage.getByRole("button", { name: "修订历史", exact: true }).click();
        await adminPage
          .locator('[data-testid="revision-history-diff-2"]')
          .click();
      }
      await adminPage
        .locator('[data-entity-kind="snippet"] [data-kdoc-diff]')
        .waitFor({ timeout: 30000 });
      await shot(adminPage, "s5-snippet-review-diff");
      markPass("Snippet 审校入口复用 @docfabric/kdoc-diff");

      /* -------------------------- D. annotations / AI / conflict / import */

      // Annotation boundary
      const draftBeforeAnnotation = await documentDraft(docClassic.documentId);
      await navigate(adminPage, docUrl(docClassic.documentId));
      await waitEditor(adminPage, "文档正文");
      const annotationToggle = adminPage
        .locator('[data-testid="editor-annotations-toggle"]')
        .first();
      await annotationToggle.waitFor({ timeout: 30000 });
      await annotationToggle.click();
      await adminPage.waitForTimeout(400);
      assert.ok(
        (await adminPage.getByText(ANN_MARKER).count()) >= 1,
        "annotation body visible in sidebar",
      );
      const draftAfterAnnotation = await documentDraft(docClassic.documentId);
      assert.equal(
        draftAfterAnnotation.etag,
        draftBeforeAnnotation.etag,
        "annotations never alter WorkingCopy ETag",
      );
      markPass("批注：经典模式高亮与侧栏可见，零 WorkingCopy 变更");

      // AI settings
      const aiBase = await startAiMock();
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
            maxOutputTokens: 1024,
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

      // DocumentAiModal
      await navigate(adminPage, docUrl(docAi.documentId));
      await waitEditor(adminPage, "文档正文");
      await adminPage.locator('[data-testid="ai-doc-actions-btn"]').click();
      await adminPage.locator('[data-testid="ai-doc-menu-polish"]').click();
      await adminPage
        .locator('[data-testid="doc-ai-generate-btn"]')
        .waitFor({ timeout: 30000 });
      await adminPage.locator('[data-testid="doc-ai-generate-btn"]').click();
      await adminPage
        .locator('[data-testid="doc-ai-ready-preview"]')
        .waitFor({ timeout: 60000 });
      await adminPage.getByRole("tab", { name: "效果预览" }).click();
      await adminPage
        .locator('[data-testid="doc-ai-ready-preview"] .kdoc-editor-shell')
        .first()
        .waitFor({ timeout: 30000 });
      const docAiPreviewMetrics = await adminPage
        .locator('[data-testid="doc-ai-ready-preview"] .kdoc-editor-shell')
        .first()
        .evaluate((shell) => {
          const body = shell.querySelector(".editor-body");
          return {
            hasRail: shell.getAttribute("data-has-rail"),
            paddingLeft: body ? getComputedStyle(body).paddingLeft : null,
          };
        });
      assert.equal(docAiPreviewMetrics.hasRail, "false", "DocumentAiModal readonly preview disables rail");
      assert.equal(docAiPreviewMetrics.paddingLeft, "0px", "DocumentAiModal readonly preview has 0px left padding");
      await adminPage.getByRole("tab", { name: "修改对比" }).click();
      await adminPage
        .locator('[data-testid="doc-ai-ready-preview"] [data-kdoc-diff]')
        .waitFor({ timeout: 30000 });
      await adminPage
        .locator('[data-testid="doc-ai-ready-preview"] [data-diff-view-tab="split"]')
        .click();
      await adminPage.waitForTimeout(250);
      await shot(adminPage, "s5-ai-diff");
      await adminPage.keyboard.press("Escape");
      await adminPage.waitForTimeout(300);
      markPass("DocumentAiModal：AI 修改对比复用 @docfabric/kdoc-diff");

      // VariantTranslationModal
      await adminPage.locator('[data-testid="ai-doc-actions-btn"]').click();
      await adminPage.locator('[data-testid="ai-translate-variant-btn"]').click();
      await adminPage
        .locator("#translate-source-locale")
        .waitFor({ timeout: 30000 });
      await adminPage.locator("#translate-source-locale").click();
      const enOption = adminPage.getByRole("option", { name: /en-US/ }).first();
      if ((await enOption.count()) > 0) await enOption.click();
      else await adminPage.keyboard.press("Escape");
      await adminPage
        .locator('[data-testid="variant-translate-start-btn"]')
        .click();
      await adminPage
        .locator('[data-testid="translation-staged-preview"]')
        .waitFor({ timeout: 90000 });
      await adminPage.getByRole("tab", { name: "译文只读预览" }).click();
      await adminPage
        .locator('[data-testid="translation-staged-preview"] .kdoc-editor-shell')
        .first()
        .waitFor({ timeout: 30000 });
      const transPreviewMetrics = await adminPage
        .locator('[data-testid="translation-staged-preview"] .kdoc-editor-shell')
        .first()
        .evaluate((shell) => {
          const body = shell.querySelector(".editor-body");
          return {
            hasRail: shell.getAttribute("data-has-rail"),
            paddingLeft: body ? getComputedStyle(body).paddingLeft : null,
          };
        });
      assert.equal(transPreviewMetrics.hasRail, "false", "VariantTranslationModal readonly preview disables rail");
      assert.equal(transPreviewMetrics.paddingLeft, "0px", "VariantTranslationModal readonly preview has 0px left padding");
      await adminPage.getByRole("tab", { name: "块级对比" }).click();
      await adminPage
        .locator('[data-testid="translation-staged-preview"] [data-kdoc-diff]')
        .waitFor({ timeout: 30000 });
      assert.equal(
        await adminPage
          .locator('[data-testid="translation-staged-preview"] [data-kdoc-diff]')
          .getAttribute("data-view-mode"),
        "split",
      );
      await shot(adminPage, "s5-translation-diff");
      await adminPage.keyboard.press("Escape");
      await adminPage.waitForTimeout(300);
      markPass("VariantTranslationModal：AI 译入暂存预览复用 @docfabric/kdoc-diff + 只读预览无轨");

      // GenerateApiGuideModal
      const apiDefRes = await ok(
        adminCookie,
        "POST",
        `/projects/${projectId}/api-definitions`,
        { name: "P2T137 Pets API", slug: "p2t137-pets-api" },
      );
      const guideApiDefId = apiDefRes.body.apiDefinitionId;
      mockGuideApiDefinitionId = guideApiDefId;
      const openApiSpec = JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Pets API", version: "1.0.0" },
        paths: {
          "/pets": {
            get: {
              operationId: "listPets",
              summary: "List pets",
              responses: { "200": { description: "ok" } },
            },
          },
        },
      });
      await ok(
        adminCookie,
        "POST",
        `/api-definitions/${guideApiDefId}/revisions`,
        { document: openApiSpec },
      );
      await navigate(
        adminPage,
        adminHash(`/projects/${projectId}/api?apiDefinitionId=${guideApiDefId}`),
      );
      await adminPage
        .locator('[data-testid="api-detail-generate-guide-btn"]')
        .waitFor({ timeout: 30000 });
      await adminPage
        .locator('[data-testid="api-detail-generate-guide-btn"]')
        .click();
      await adminPage
        .locator('[data-testid="guide-gen-pick-op-listPets"]')
        .waitFor({ timeout: 30000 });
      await adminPage
        .locator('[data-testid="guide-gen-pick-op-listPets"]')
        .click();
      await adminPage
        .locator('[data-testid="guide-gen-start-btn"]')
        .click();
      await adminPage
        .locator('[data-testid="guide-gen-kdoc-preview"] .kdoc-editor-shell')
        .first()
        .waitFor({ timeout: 90000 });
      const guidePreviewMetrics = await adminPage
        .locator('[data-testid="guide-gen-kdoc-preview"] .kdoc-editor-shell')
        .first()
        .evaluate((shell) => {
          const body = shell.querySelector(".editor-body");
          return {
            hasRail: shell.getAttribute("data-has-rail"),
            paddingLeft: body ? getComputedStyle(body).paddingLeft : null,
          };
        });
      assert.equal(guidePreviewMetrics.hasRail, "false", "GenerateApiGuideModal readonly preview disables rail");
      assert.equal(guidePreviewMetrics.paddingLeft, "0px", "GenerateApiGuideModal readonly preview has 0px left padding");
      await shot(adminPage, "s5-api-guide-preview");
      await adminPage.keyboard.press("Escape");
      await adminPage.waitForTimeout(300);
      markPass("GenerateApiGuideModal：API 指南只读预览无多余左留白");

      // ContentConflictDialog
      await navigate(adminPage, docUrl(docConflict.documentId));
      await waitEditor(adminPage, "文档正文");
      await saveDocumentDraft(
        docConflict.documentId,
        kdoc(
          heading("p2t137-conflict-h1", 1, "冲突验收文档"),
          paragraph("p2t137-conflict-p", "服务器版本三（制造 ETag 冲突）"),
        ),
        "冲突验收文档",
      );
      await adminPage.locator('[aria-label="文档标题"]').fill("本地冲突标题");
      await adminPage
        .getByRole("button", { name: "保存草稿", exact: true })
        .click();
      const conflictAlert = adminPage.getByText(
        /保存或编校上下文已变化，本地输入已保留/,
      );
      await conflictAlert.waitFor({ timeout: 30000 });
      await adminPage
        .getByRole("button", { name: "比较服务器草稿", exact: true })
        .click();
      await adminPage
        .locator('[role="dialog"] [data-kdoc-diff][data-view-mode="split"]')
        .waitFor({ timeout: 30000 });
      await adminPage
        .locator('[role="dialog"] [data-diff-view-tab="unified"]')
        .click();
      await adminPage.waitForTimeout(250);
      await shot(adminPage, "s5-conflict-diff");
      await adminPage.keyboard.press("Escape");
      await adminPage.waitForTimeout(300);
      markPass("ContentConflictDialog：真实 412 冲突复用 @docfabric/kdoc-diff（split）");

      // ImportOverwriteModal
      await navigate(adminPage, docUrl(docImport.documentId));
      await waitEditor(adminPage, "文档正文");
      await adminPage.locator('[data-testid="editor-more-menu"]').click();
      await adminPage.locator('[data-testid="editor-import-overwrite-item"]').click();
      await adminPage
        .locator('[data-testid="import-overwrite-upload-input"]')
        .setInputFiles({
          name: "p2t137-import.md",
          mimeType: "text/markdown",
          buffer: Buffer.from(
            `# 导入覆盖标题\n\n${IMPORT_MARKER} 导入预览正文\n\n- 列表项一\n- 列表项二\n`,
          ),
        });
      await adminPage
        .locator('[data-testid="import-overwrite-step-2"]')
        .waitFor({ timeout: 60000 });
      await adminPage
        .locator('[data-testid="import-overwrite-diff-container"] [data-kdoc-diff]')
        .waitFor({ timeout: 30000 });
      await adminPage
        .locator('[data-testid="import-overwrite-diff-container"] [data-diff-view-tab="split"]')
        .click();
      await adminPage.waitForTimeout(250);
      await shot(adminPage, "s5-import-diff");
      await adminPage.keyboard.press("Escape");
      await adminPage.waitForTimeout(300);
      markPass("ImportOverwriteModal：导入预览复用 @docfabric/kdoc-diff");

      /* ------------------------- E. RevisionReview + zen controlled fullscreen */

      const reviewRevision = await submitDocumentRevision(
        docClassic.documentId,
        kdoc(
          ...classicBodyWithImage.content,
          paragraph("p2t137-review-p", "待审阅修订内容"),
        ),
        `经典模式验收文档 ${CLASSIC_MARKER}`,
      );
      const reviewHash = `/projects/${projectId}/spaces/${spaceMainId}/docs/${docClassic.documentId}?locale=zh-CN&mode=review&revision=${reviewRevision}&baseRevision=${classicRevision2}`;
      await navigate(adminPage, adminHash(reviewHash));
      await adminPage
        .locator('[data-kdoc-diff]')
        .waitFor({ timeout: 60000 });
      assert.ok(
        (await adminPage.locator('[data-diff-view-tab="full"]').count()) >= 1,
        "review exposes 只读全文 extra view",
      );
      await adminPage.locator('[data-diff-view-tab="full"]').click();
      await adminPage.waitForTimeout(200);
      await adminPage.locator('[data-diff-view-tab="unified"]').click();
      await adminPage.waitForTimeout(200);
      await adminPage.locator('[data-diff-fullscreen-toggle]').click();
      await adminPage.waitForTimeout(300);
      assert.equal(
        await adminPage.locator('[data-kdoc-diff]').getAttribute("data-fullscreen"),
        "true",
        "controlled fullscreen enters zen mode",
      );
      assert.equal(
        await adminPage.locator('[data-testid="revision-zen-bar"]').count() >= 1,
        true,
        "revision zen bar visible",
      );
      await shot(adminPage, "s5-revision-review-zen");
      await adminPage.keyboard.press("Escape");
      await adminPage.waitForTimeout(300);
      markPass("RevisionReview：只读全文扩展视图 + zenMode 受控全屏");

      /* ------------------------------------- F. viewer / archived boundary */

      const viewerContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      await loginThroughUi(viewerContext, viewerEmail);
      const { page: viewerPage } = await newPage(viewerContext, "S5-viewer");
      await navigate(viewerPage, docUrl(docClassic.documentId));
      await waitEditor(viewerPage, "文档正文");
      assert.equal(
        await viewerPage
          .locator('[aria-label="文档正文"]')
          .getAttribute("contenteditable"),
        "false",
        "viewer editor read-only",
      );
      const viewerSave = viewerPage
        .getByRole("button", { name: "保存草稿", exact: true })
        .first();
      assert.equal(
        (await viewerSave.count()) === 0 || (await viewerSave.isDisabled()),
        true,
        "viewer save disabled",
      );
      const viewerPut = await api(
        viewerCookie,
        "PUT",
        `/documents/${docClassic.documentId}/draft?locale=zh-CN`,
        {
          expectedApprovedRevision: classicRevision2,
          title: "越权修改",
          audience: "Public",
          body: classicBodyWithImage,
        },
        { "If-Match": (await documentDraft(docClassic.documentId)).etag },
      );
      assert.equal(viewerPut.status, 403, "viewer draft PUT -> 403");
      assert.equal(problemCode(viewerPut), "FORBIDDEN");
      await shot(viewerPage, "s5-viewer-readonly");
      await viewerContext.close();

      await navigate(adminPage, docUrl("p2t137-archdoc", spaceArchivedId));
      await waitEditor(adminPage, "文档正文");
      assert.ok(
        (await adminPage.getByText(/已归档/).count()) >= 1,
        "archived banner visible",
      );
      assert.equal(
        await adminPage
          .locator('[aria-label="文档正文"]')
          .getAttribute("contenteditable"),
        "false",
        "archived editor read-only",
      );
      const archivedDraft = await documentDraft("p2t137-archdoc");
      const archivedPut = await api(
        adminCookie,
        "PUT",
        `/documents/p2t137-archdoc/draft?locale=zh-CN`,
        {
          expectedApprovedRevision: 1,
          title: "尝试修改归档文档",
          audience: "Internal",
          body: kdoc(paragraph("arch-p", "归档写入")),
        },
        { "If-Match": archivedDraft.etag },
      );
      assert.equal(archivedPut.status, 409, "archived draft PUT -> 409");
      assert.equal(problemCode(archivedPut), "ARCHIVED");
      const archivedExport = await ok(
        adminCookie,
        "POST",
        "/documents/p2t137-archdoc/export",
        { format: "docx", locale: "zh-CN", source: "approved", revision: null },
      );
      assert.equal(archivedExport.status, 200, "archived remains exportable");
      await shot(adminPage, "s5-archived-readonly");
      markPass("viewer 403 只读与归档 409/可导出边界");

      /* ------------------------- G. asset-only / HTML SSRF degradation */

      const assetOnlyDraft = await documentDraft(docAssetOnly.documentId);
      const externalImageBody = kdoc(
        paragraph("p2t137-ext-p", "外部图片"),
        {
          type: "image",
          id: "p2t137-ext-img",
          attrs: { src: "https://cdn.example.com/a.png", altText: "external" },
        },
      );
      const externalRejected = await api(
        adminCookie,
        "PUT",
        `/documents/${docAssetOnly.documentId}/draft?locale=zh-CN`,
        {
          expectedApprovedRevision: null,
          title: "asset-only 边界验收文档",
          audience: "Internal",
          body: externalImageBody,
        },
        { "If-Match": assetOnlyDraft.etag },
      );
      assert.equal(
        externalRejected.status,
        422,
        "external src without assetId rejected by Core",
      );
      const validBody = kdoc(
        paragraph("p2t137-ext-p", "资产图片"),
        imageBlock("p2t137-ext-img", assetId, "资产图片", 320),
      );
      const validSaved = await api(
        adminCookie,
        "PUT",
        `/documents/${docAssetOnly.documentId}/draft?locale=zh-CN`,
        {
          expectedApprovedRevision: null,
          title: "asset-only 边界验收文档",
          audience: "Internal",
          body: validBody,
        },
        { "If-Match": (await documentDraft(docAssetOnly.documentId)).etag },
      );
      assert.equal(validSaved.status, 200, "assetId image accepted");

      const ssrfPort = await freePort();
      const ssrfUrl = `http://127.0.0.1:${ssrfPort}/probe.png`;
      const ssrfRes = await api(
        adminCookie,
        "POST",
        `/projects/${projectId}/assets/import-url`,
        { url: ssrfUrl },
      );
      assert.equal(ssrfRes.status, 422, "loopback external image import -> 422");
      assert.equal(problemCode(ssrfRes), "VALIDATION_FAILED");
      assert.ok(
        JSON.stringify(ssrfRes.body).includes("ssrf_blocked"),
        "SSRF degradation code ssrf_blocked",
      );

      // UI paste path：合成 paste 事件若被编辑器接受，则验证可操作错误提示；
      // 若浏览器不允许构造 clipboardData，则由上面的真实 Core 422 覆盖边界。
      await navigate(adminPage, docUrl(docClassic.documentId));
      await waitEditor(adminPage, "文档正文");
      const pasteResult = await adminPage.evaluate(async (url) => {
        const root = document.querySelector('[aria-label="文档正文"]');
        if (!root) return { dispatched: false };
        try {
          const data = new DataTransfer();
          data.setData("text/html", `<p>ssrf</p><img src="${url}" alt="ssrf" />`);
          const event = new ClipboardEvent("paste", {
            clipboardData: data,
            bubbles: true,
            cancelable: true,
          });
          root.dispatchEvent(event);
          return { dispatched: true };
        } catch (error) {
          return { dispatched: false, error: String(error) };
        }
      }, `http://127.0.0.1:${ssrfPort}/probe.png`);
      if (pasteResult.dispatched) {
        const uploadError = adminPage.locator('[data-testid="upload-error"]').first();
        await uploadError
          .waitFor({ timeout: 20000 })
          .catch(() => {});
        if ((await uploadError.count()) > 0) {
          assert.match(
            (await uploadError.textContent()) ?? "",
            /不允许从服务端访问|受安全策略限制|图片地址无效/,
            "UI paste SSRF degradation message",
          );
        }
      }
      markPass(
        "Core asset-only：外链 src 无 assetId 422；assetId 200；外链图片导入 ssrf_blocked 降级",
      );

      /* ----------------------------------- H. export → import roundtrip */

      const exported = await ok(
        adminCookie,
        "POST",
        `/documents/${docClassic.documentId}/export`,
        {
          format: "markdown",
          locale: "zh-CN",
          source: "approved",
          revision: null,
        },
      );
      let markdown;
      if ((exported.headers.get("content-type") ?? "").includes("application/zip")) {
        const entries = readZipEntries(exported.buffer);
        const mdEntry = [...entries.values()].find((item) =>
          item.name.endsWith(".md"),
        );
        assert.ok(mdEntry, "export zip contains markdown");
        markdown = mdEntry.bytes;
      } else {
        markdown = exported.buffer;
      }
      const markdownText = markdown.toString("utf8");
      assert.match(markdownText, new RegExp(BODY_MARKER));
      assert.match(markdownText, /参数/);

      const importSpace = await ok(
        adminCookie,
        "POST",
        `/projects/${projectId}/spaces`,
        { name: "P2T137 导出往返空间", defaultLocale: "zh-CN" },
      );
      const importSpaceId = importSpace.body.spaceId;
      const boundary = `----p2t137${crypto.randomBytes(8).toString("hex")}`;
      const multipart = (fields, fileField) => {
        const chunks = [];
        for (const [key, value] of Object.entries(fields)) {
          chunks.push(
            Buffer.from(
              `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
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
      const previewRes = await fetch(
        `${coreBase}/spaces/${importSpaceId}/import/preview`,
        {
          method: "POST",
          headers: {
            Cookie: adminCookie,
            "Content-Type": `multipart/form-data; boundary=${boundary}`,
            "Idempotency-Key": `p2t137-import-prev-${crypto.randomUUID()}`,
          },
          body: multipart({}, {
            fileName: "p2t137-roundtrip.md",
            contentType: "text/markdown",
            bytes: markdown,
          }),
        },
      );
      const previewBody = await previewRes.json();
      assert.equal(previewRes.status, 200, JSON.stringify(previewBody));
      assert.equal(previewBody.mode, "single");
      const commitRes = await fetch(
        `${coreBase}/spaces/${importSpaceId}/import/commit`,
        {
          method: "POST",
          headers: {
            Cookie: adminCookie,
            "Content-Type": `multipart/form-data; boundary=${boundary}`,
            "Idempotency-Key": `p2t137-import-comm-${crypto.randomUUID()}`,
          },
          body: multipart(
            {
              source: "single_file",
              locale: "zh-CN",
              audience: "Internal",
              title: "P2T137 往返导入文档",
              fileName: "p2t137-roundtrip.md",
              sourceSha256: previewBody.sourceSha256,
            },
            {
              fileName: "p2t137-roundtrip.md",
              contentType: "text/markdown",
              bytes: markdown,
            },
          ),
        },
      );
      const commitBody = await commitRes.json();
      assert.equal(commitRes.status, 201, JSON.stringify(commitBody));
      const importedDraft = await ok(
        adminCookie,
        "GET",
        `/documents/${commitBody.documentId}/draft?locale=zh-CN`,
      );
      assert.match(JSON.stringify(importedDraft.body.body), new RegExp(BODY_MARKER));
      const reSave = await saveDocumentDraft(
        commitBody.documentId,
        importedDraft.body.body,
        importedDraft.body.title,
      );
      assert.equal(reSave.status, 200, "imported document re-saves 200");
      markPass("导出 Markdown → 新 Space 导入往返零 422，正文与表格保留");
      entry.roundtrip = {
        importSpaceId,
        importedDocumentId: commitBody.documentId,
        markdownBytes: markdown.length,
      };

      /* --------------------------- I. responsive / axe admin matrix */

      const matrix = [];
      const adminState = adminStorage;
      for (const theme of ["light", "dark"]) {
        for (const viewport of [
          { name: "1440x900", width: 1440, height: 900 },
          { name: "390x844", width: 390, height: 844 },
        ]) {
          const context = await browser.newContext({
            storageState: adminState,
            viewport: { width: viewport.width, height: viewport.height },
          });
          await context.addInitScript(
            ({ colorMode, variant }) => {
              try {
                localStorage.setItem(
                  "docfabric:console-theme",
                  colorMode === "dark" ? "midnight" : "pine",
                );
                if (variant) {
                  localStorage.setItem(
                    "docfabric.admin.editorVariant.v1",
                    variant,
                  );
                } else {
                  localStorage.removeItem("docfabric.admin.editorVariant.v1");
                }
              } catch {
                /* about:blank has an opaque origin; ignore */
              }
            },
            { colorMode: theme, variant: "classic" },
          );
          const { page, errors } = await newPage(
            context,
            `S5-matrix-${theme}-${viewport.name}`,
          );

          for (const [name, url, waitLabel] of [
            ["document", docUrl(docClassic.documentId), "文档正文"],
            ["faq", faqUrl(faq.faqId), "FAQ 答案"],
            ["snippet", snippetUrl(snippet.snippetId), "片段正文"],
          ]) {
            await navigate(page, url);
            await waitEditor(page, waitLabel);
            if (name === "document") {
              assert.equal(
                await page
                  .locator("[data-kdoc-editor]")
                  .first()
                  .getAttribute("data-variant"),
                "classic",
                `${theme}/${viewport.name} variant preference applied`,
              );
            }
            await assertNoOverflow(page, `${name} ${theme} ${viewport.name}`);
            const axe = await axeZero(
              page,
              `${name} ${theme} ${viewport.name}`,
            );
            await settleAnimations(page);
            await shot(page, `s5-${name}-${theme}-${viewport.name}`);
            matrix.push({
              name,
              theme,
              viewport: viewport.name,
              overflow: 0,
              axe,
            });
          }
          assert.deepEqual(
            errors,
            [],
            `S5 matrix ${theme} ${viewport.name} errors: ${errors.join(" | ")}`,
          );
          await context.close();
        }
      }

      // 默认块式回归（无变体偏好）
      {
        const context = await browser.newContext({
          storageState: adminState,
          viewport: { width: 1440, height: 900 },
        });
        await context.addInitScript(() => {
          try {
            localStorage.removeItem("docfabric.admin.editorVariant.v1");
          } catch {
            /* about:blank has an opaque origin; ignore */
          }
        });
        const { page } = await newPage(context, "S5-matrix-block");
        await navigate(page, docUrl(docClassic.documentId));
        await waitEditor(page, "文档正文");
        assert.equal(
          await page
            .locator("[data-kdoc-editor]")
            .first()
            .getAttribute("data-variant"),
          "block",
          "default block variant without preference",
        );
        await assertNoOverflow(page, "default block");
        const axe = await axeZero(page, "default block");
        matrix.push({ name: "document-default-block", theme: "light", viewport: "1440x900", overflow: 0, axe });
        await context.close();
      }

      // 审校工作台窄屏/暗色
      for (const combo of [
        { theme: "light", width: 1440, height: 900 },
        { theme: "dark", width: 390, height: 844 },
      ]) {
        const context = await browser.newContext({
          storageState: adminState,
          viewport: { width: combo.width, height: combo.height },
        });
        await context.addInitScript((colorMode) => {
          try {
            localStorage.setItem(
              "docfabric:console-theme",
              colorMode === "dark" ? "midnight" : "pine",
            );
          } catch {
            /* about:blank has an opaque origin; ignore */
          }
        }, combo.theme);
        const { page } = await newPage(context, "S5-review-matrix");
        await navigate(
          page,
          adminHash(
            `/projects/${projectId}/spaces/${spaceMainId}/docs/${docClassic.documentId}?locale=zh-CN&mode=review&revision=${reviewRevision}&baseRevision=${classicRevision2}`,
          ),
        );
        await page.locator("[data-kdoc-diff]").waitFor({ timeout: 60000 });
        await assertNoOverflow(page, `review ${combo.theme} ${combo.width}`);
        const axe = await axeZero(page, `review ${combo.theme} ${combo.width}`);
        matrix.push({
          name: "review",
          theme: combo.theme,
          viewport: `${combo.width}x${combo.height}`,
          overflow: 0,
          axe,
        });
        await context.close();
      }

      assert.deepEqual(
        adminErrors,
        [],
        `S5 admin page errors: ${adminErrors.join(" | ")}`,
      );
      entry.matrix = matrix;
      entry.publication = {
        siteId: site.siteId,
        buildId: site.buildId,
        readerUrl,
      };
      entry.ai = {
        authoringBatches: aiMock.authoringBatches,
        translateBatches: aiMock.translateBatches,
      };
      run.s5 = entry;
      await adminContext.close();
      markPass(
        `admin-web 1440/390 × 明暗矩阵与审校窄屏：0 溢出 / axe 0 critical·serious（${matrix.length} 组）`,
      );
    },
  );
}

/* ================================================================ S6 scene */

async function sceneS6() {
  await scene(
    {
      id: 6,
      title:
        "契约冻结与隔离边界复核：OpenAPI 0.95.0 / KDoc V1 asset-only / 迁移 0002 140 表 / 零契约文件改动",
    },
    async (entry) => {
      const api = await loadOpenAPI();
      assert.equal(api.info?.version, "0.95.0", "OpenAPI version frozen at 0.95.0");
      const operationIds = Object.values(api.paths ?? {}).flatMap((item) =>
        ["get", "post", "put", "patch", "delete", "head", "options"]
          .map((method) => item?.[method]?.operationId)
          .filter(Boolean),
      );
      assert.equal(operationIds.length, 266, "OpenAPI operation count 266");
      assert.equal(
        new Set(operationIds).size,
        266,
        "OpenAPI operationIds are unique",
      );

      const schema = JSON.parse(
        fs.readFileSync(
          path.join(root, "packages/kdoc-schema/schema.json"),
          "utf8",
        ),
      );
      const imageSchema = JSON.stringify(schema);
      assert.match(imageSchema, /"assetId":\{"\$ref":"#\/\$defs\/id"\}/);
      assert.match(imageSchema, /"additionalProperties":false/);
      const imageDef = schema.$defs.image;
      assert.deepEqual(imageDef.required, ["type", "id", "attrs"]);
      assert.ok(imageDef.properties.attrs.required.includes("assetId"));

      const manifest = JSON.parse(
        fs.readFileSync(
          path.join(root, "backend/migrations/manifest.json"),
          "utf8",
        ),
      );
      assert.equal(manifest.files?.length ?? 0, 2, "migration count 2");
      assert.equal(run.migrations.empty.tables, 140, "140 public tables");

      const changed = command("git", ["diff", "--name-only", "HEAD"]).split("\n");
      const frozenPrefixes = [
        "api/",
        "backend/migrations/",
        "packages/kdoc-schema/",
        "packages/publication-schema/",
        "packages/search-projection-schema/",
      ];
      const violations = changed.filter(
        (file) =>
          file &&
          frozenPrefixes.some((prefix) => file.startsWith(prefix)),
      );
      assert.deepEqual(violations, [], `frozen contract files unchanged: ${violations.join(",")}`);

      entry.openapi = {
        version: api.info?.version,
        operations: operationIds.length,
      };
      entry.kdoc = { version: 1, imageAssetOnly: true };
      entry.migrations = run.migrations.empty;
      entry.frozenContractViolations = violations;
      run.s6 = entry;
      markPass(
        "契约冻结复核：OpenAPI 0.95.0/266、KDoc V1 asset-only、迁移 0002/140 表、零契约文件改动",
      );
    },
  );
}

/* ================================================================ bootstrap */

async function buildTsPackages() {
  const results = [];
  for (const pkg of [
    "@docfabric/kdoc-renderer",
    "@docfabric/kdoc-tiptap",
    "@docfabric/kdoc-diff",
    "@docfabric/kdoc-editor",
  ]) {
    const started = Date.now();
    console.log(`  building ${pkg}…`);
    const result = spawnSync("pnpm", ["--filter", pkg, "build"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: 900000,
    });
    const tail = `${result.stdout ?? ""}${result.stderr ?? ""}`.slice(-2000);
    results.push({
      label: pkg,
      exitCode: result.status,
      seconds: Math.round((Date.now() - started) / 100) / 10,
      tail,
    });
    assert.equal(result.status, 0, `${pkg} build failed: ${tail}`);
  }
  return results;
}

const hostScenesEnabled = [1, 2, 3, 4].some((id) => sceneEnabled(id));

try {
  run.baseline = command("git", ["rev-parse", "HEAD"]);
  run.environment.node = process.version;
  run.environment.platform = `${process.platform}/${process.arch}`;
  run.environment.typst = typstBin ?? null;

  if (!skipBuild) {
    run.environment.tsBuilds = await buildTsPackages();
  }

  if (hostScenesEnabled) {
    currentSceneLabel = "setup";
    const hostBundle = await buildHostBundle();
    hostState = await startHostServer(hostBundle.outfile);
    run.host = {
      bundleBytes: hostBundle.bytes,
      bundleSeconds: hostBundle.seconds,
      base: hostState.base,
      baseLibrary: "zero-tailwind / zero-@docfabric/ui",
      conflictCss: HOST_CONFLICT_CSS.trim(),
    };
    markPass(
      `独立外部宿主打包/静态服务就绪（${hostBundle.bytes} bytes / ${hostBundle.seconds}s，零 Tailwind、零 @docfabric/ui）`,
    );
    browser = await chromium.launch({ headless: true });
    markPass(`Playwright Chromium ${browser.version()} 就绪`);
  }

  if (sceneEnabled(1)) await sceneS1();
  if (sceneEnabled(2)) await sceneS2();
  if (sceneEnabled(3)) await sceneS3();
  if (sceneEnabled(4)) await sceneS4();

  if (sceneEnabled(5) || sceneEnabled(6)) {
    await startIsolatedStack();
    if (!browser) {
      browser = await chromium.launch({ headless: true });
      markPass(`Playwright Chromium ${browser.version()} 就绪`);
    }
    if (sceneEnabled(5)) await sceneS5();
    if (sceneEnabled(6)) await sceneS6();
  }

  /* ------------------------------------------------------------- finalize */

  run.finishedAt = new Date().toISOString();
  run.label = runLabel ?? `round-${(loadReport()?.runs.length ?? 0) + 1}`;
  run.result = "pass";
  run.expectedAbsenceReads = {
    patterns: EXPECTED_ABSENCE_READS.map(
      (entry) => `${entry.status} ${entry.pattern}`,
    ),
    occurrences: expectedAbsence,
  };

  const existing = loadReport();
  const report = existing ?? {
    task: "P2-T137",
    epic: "P2-E29",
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
    (sum, item) => sum + item.checks.length,
    0,
  );
  report.pageErrors = report.runs.flatMap((item) => item.pageErrors);
  report.unverified = report.runs.flatMap((item) => item.unverified);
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
      task: "P2-T137",
      epic: "P2-E29",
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
      (sum, item) => sum + item.checks.length,
      0,
    );
    report.pageErrors = report.runs.flatMap((item) => item.pageErrors);
    report.unverified = report.runs.flatMap((item) => item.unverified);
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
    if (hostState?.server) {
      hostState.server.closeAllConnections?.();
      hostState.server.close();
    }
  } catch {}
  try {
    if (browser) await browser.close();
  } catch {}
  for (const state of children.reverse()) await stopProcess(state);
  if (process.env.P2T137_KEEP_STACK === "1") {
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
