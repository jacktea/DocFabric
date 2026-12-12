// @ts-nocheck
// P8-T026: 全系统整改（Wave 0～5）后的大数据集真实隔离全栈两轮压力验收、
// 全仓 10/10 根级门禁与 V1 发布就绪复判。
//
// 每轮独立创建、退出即清理（不触碰 docfabric-dev-*、airedge-*、redis7、postgres14_22）：
//   * 一次性 PostgreSQL 17.2（deploy/compose.yaml 锁定摘要，0001..0009）
//   * 一次性 RustFS（一次性 bucket + prefix）
//   * 一次性 Meilisearch v1.55
//   * 真实 docfabric-server（内嵌生产 admin-web /admin/）/ docfabric-worker / site-renderer
//   * 渲染器出站 Core 流量经本地计数代理（只用于观测，不改变语义）
//   * Playwright Chromium + @axe-core/playwright
//
// 数据集（默认可由 P8T026_* 环境变量缩小以调试）：
//   1000 篇已批准文档（20 个大型空间 × 50，另 30 个空间各 1 篇）、多语种
//   zh-CN/en/ja、5 万字长文、documentRef/snippetRef/drawingBlock/mermaid；
//   200 FAQ（40 篇批准并归入分类）、200 Snippet（全部批准）、500 素材、
//   150 成员、公开站（1000 文档大构建 ZIP）与受限站（空间 + FAQ 分类）。
//
// 用法：
//   node docs/issues/evidence/P8-T026-acceptance.mjs                 # 依次执行 round-1/round-2
//   node docs/issues/evidence/P8-T026-acceptance.mjs --run round-1
//   node docs/issues/evidence/P8-T026-acceptance.mjs --run round-2
//   node docs/issues/evidence/P8-T026-acceptance.mjs --run gates     # 全仓 10 项根门禁
//
// 环境变量（调试用，正式验收保持默认）：
//   P8T026_DOCS=1000 P8T026_SPACES=50 P8T026_LARGE_SPACES=20 P8T026_FAQS=200
//   P8T026_APPROVED_FAQS=40 P8T026_SNIPPETS=200 P8T026_ASSETS=500
//   P8T026_MEMBERS=150 P8T026_404=10000 P8T026_TYPED=240
//   P8T026_FRESH=1（丢弃旧报告） P8T026_KEEP_STACK=1（保留容器排查）

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import {
  attachPageDiagnostics,
  assertAxeZero,
  createResourceTracker,
  freePort,
  repoRoot,
  startMeilisearch,
  startPostgres,
  startRustfsWithBucket,
  wait,
  waitFor,
} from "../../../scripts/acceptance-harness.mjs";
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";

const evidenceDir = path.resolve(repoRoot, "docs/issues/evidence");
const logsDir = path.join(evidenceDir, "logs/P8-T026");
const screenshotsDir = path.join(evidenceDir, "screenshots/P8-T026");
const reportPath = path.join(evidenceDir, "P8-T026-report.json");
const gatesPath = path.join(evidenceDir, "P8-T026-gates.json");
fs.mkdirSync(logsDir, { recursive: true });
fs.mkdirSync(screenshotsDir, { recursive: true });

const goCandidates = [
  "/Users/xiaogang/sdk/go1.25.5/bin/go",
  "/Users/xiaogang/go/bin/go1.25.5",
];
const goBin = goCandidates.find((candidate) => fs.existsSync(candidate)) ?? "go";
const basePathEnv = [
  goBin === "go" ? "" : path.dirname(goBin),
  "/Users/xiaogang/sdk/go1.25.5/bin",
  "/opt/homebrew/bin",
  "/usr/local/bin",
  process.env.PATH ?? "",
]
  .filter(Boolean)
  .join(":");

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

const DRAWING_SCHEMA = JSON.stringify({
  schemaVersion: 1,
  elements: [
    { visualId: "n1", text: { value: "Gateway" } },
    { visualId: "n2", label: "Billing DB" },
  ],
  edges: [{ edgeId: "e1", labels: [{ text: { value: "gRPC" } }] }],
});
const DRAWING_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect width="320" height="180" fill="#ffffff"/><text x="20" y="40">P8T026</text></svg>';

const LOCALES = ["zh-CN", "en", "ja"];

/* --------------------------------------------------------------- thresholds */

const THRESHOLD = {
  overviewRequests: 6,
  spacesPageRequests: 3,
  snippetPageRequests: 3,
  loginJsRawBytes: 400 * 1024,
  loginJsGzipBytes: 130 * 1024,
  typingP99Ms: 16,
  countsMs: 30,
  spacesMs: 50,
  documentsMs: 50,
  buildSeconds: 600,
  workerRssMb: 1024,
  renderer404PeakRssMb: 1024,
  renderer404SecondStormDeltaMb: 128,
  renderer404HeapDeltaMb: 128,
  renderer304Ms: 100,
};

const SIZE = {
  docs: Number(process.env.P8T026_DOCS ?? 1000),
  spaces: Number(process.env.P8T026_SPACES ?? 50),
  largeSpaces: Number(process.env.P8T026_LARGE_SPACES ?? 20),
  faqs: Number(process.env.P8T026_FAQS ?? 200),
  approvedFaqs: Number(process.env.P8T026_APPROVED_FAQS ?? 40),
  snippets: Number(process.env.P8T026_SNIPPETS ?? 200),
  assets: Number(process.env.P8T026_ASSETS ?? 500),
  members: Number(process.env.P8T026_MEMBERS ?? 150),
  notFoundProbes: Number(process.env.P8T026_404 ?? 10000),
  typedKeys: Number(process.env.P8T026_TYPED ?? 240),
};
assert(SIZE.largeSpaces >= 1 && SIZE.largeSpaces <= 20, "large spaces 1..20");
assert(SIZE.docs >= SIZE.largeSpaces, "docs must cover large spaces");
const FULL_SCALE =
  SIZE.docs >= 1000 &&
  SIZE.spaces >= 50 &&
  SIZE.faqs >= 200 &&
  SIZE.snippets >= 200 &&
  SIZE.assets >= 500 &&
  SIZE.members >= 150;

function argumentValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

const requestedMode = argumentValue("--run");
const freshReport = process.env.P8T026_FRESH === "1";
const keepStack = process.env.P8T026_KEEP_STACK === "1";

/* ------------------------------------------------------------------- gates */

const ROOT_GATES = [
  { id: "toolchain:check", cmd: "pnpm", args: ["toolchain:check"] },
  { id: "validate-contracts", cmd: "pnpm", args: ["validate-contracts"] },
  { id: "codegen:check", cmd: "pnpm", args: ["codegen:check"] },
  { id: "db:smoke", cmd: "pnpm", args: ["db:smoke"] },
  { id: "db:constraints", cmd: "pnpm", args: ["db:constraints"] },
  { id: "core:integration", cmd: "pnpm", args: ["core:integration"] },
  { id: "worker:smoke", cmd: "pnpm", args: ["worker:smoke"] },
  { id: "lint", cmd: "pnpm", args: ["lint"] },
  { id: "test", cmd: "pnpm", args: ["test"] },
  { id: "build", cmd: "pnpm", args: ["build"] },
];

function runGatesMode() {
  const startedAt = new Date().toISOString();
  const results = [];
  for (const gate of ROOT_GATES) {
    const t0 = Date.now();
    const safeName = gate.id.replace(/[:/]/g, "-");
    const logFile = path.join(logsDir, `gate-${safeName}.log`);
    console.log(`RUN GATE: ${gate.cmd} ${gate.args.join(" ")} (cwd=${repoRoot})`);
    const res = spawnSync(gate.cmd, gate.args, {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,
      env: {
        ...process.env,
        PATH: basePathEnv,
        GOTOOLCHAIN: "local",
      },
    });
    const combined =
      `# ${gate.cmd} ${gate.args.join(" ")}\n` +
      `# cwd=${repoRoot}\n` +
      `# exit=${res.status}\n\n` +
      (res.stdout ?? "") +
      (res.stderr ? `\n--- stderr ---\n${res.stderr}` : "");
    fs.writeFileSync(logFile, combined);
    const seconds = Math.round((Date.now() - t0) / 1000);
    const entry = {
      id: gate.id,
      command: `${gate.cmd} ${gate.args.join(" ")}`,
      cwd: repoRoot,
      exitCode: res.status ?? 1,
      seconds,
      logPath: path.relative(repoRoot, logFile),
      tail: combined.trim().split("\n").slice(-8),
    };
    results.push(entry);
    console.log(
      `${entry.exitCode === 0 ? "PASS" : "FAIL"} GATE: ${gate.id} (exit=${entry.exitCode}, ${seconds}s)`,
    );
  }
  const ledger = {
    schemaVersion: 1,
    issue: "P8-T026",
    baseline: spawnSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).stdout.trim(),
    startedAt,
    finishedAt: new Date().toISOString(),
    passed: results.length === ROOT_GATES.length && results.every((r) => r.exitCode === 0),
    total: ROOT_GATES.length,
    passedCount: results.filter((r) => r.exitCode === 0).length,
    gates: results,
  };
  fs.writeFileSync(gatesPath, JSON.stringify(ledger, null, 2) + "\n");
  if (!ledger.passed) process.exitCode = 1;
}

/* ----------------------------------------------------------------- helpers */

async function mapParallel(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from(
    { length: Math.max(1, Math.min(concurrency, items.length)) },
    async () => {
      while (true) {
        const index = cursor;
        cursor += 1;
        if (index >= items.length) return;
        results[index] = await worker(items[index], index);
      }
    },
  );
  await Promise.all(runners);
  return results;
}

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank];
}

function rssMb(pid) {
  const res = spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" });
  const kb = Number((res.stdout ?? "").trim());
  return Number.isFinite(kb) && kb > 0 ? Math.round((kb / 1024) * 10) / 10 : null;
}

function createRssSampler(pid, intervalMs = 200) {
  const samples = [];
  const initial = rssMb(pid);
  if (initial !== null) samples.push({ at: Date.now(), rssMb: initial });
  const timer = setInterval(() => {
    const rss = rssMb(pid);
    if (rss !== null) samples.push({ at: Date.now(), rssMb: rss });
  }, intervalMs);
  timer.unref();
  return {
    samples,
    stop() {
      clearInterval(timer);
      const values = samples.map((s) => s.rssMb);
      return {
        samples: samples.length,
        baseMb: values[0] ?? null,
        peakMb: values.length ? Math.max(...values) : null,
        endMb: values.at(-1) ?? null,
      };
    },
  };
}

/**
 * Renderer 出站 Core 计数代理。只监听 127.0.0.1，控制端点 `__proxy/*` 不转发。
 * 返回的 snapshot 用于证明"单页 0 次全站 payload N+1"与"304 零 Core 往返"。
 */
async function startCoreCountingProxy(tracker, targetOrigin) {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  /** @type {{method: string, path: string, startedAt: number, finishedAt: number|null, status: number|null}[]} */
  let requests = [];
  let inFlight = 0;
  const server = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/__proxy/reset") {
      requests = [];
      inFlight = 0;
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
      return;
    }
    if (url === "/__proxy/snapshot") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ inFlight, requests }));
      return;
    }
    const entry = {
      method: req.method ?? "GET",
      path: url.replace(/^\/api\/v1/, "") || "/",
      startedAt: Date.now(),
      finishedAt: null,
      status: null,
    };
    requests.push(entry);
    inFlight += 1;
    const target = new URL(targetOrigin);
    const upstream = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        method: req.method,
        path: url,
        headers: { ...req.headers, host: target.host },
      },
      (response) => {
        entry.status = response.statusCode ?? 0;
        entry.finishedAt = Date.now();
        inFlight -= 1;
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      },
    );
    upstream.on("error", () => {
      entry.finishedAt = Date.now();
      inFlight = Math.max(0, inFlight - 1);
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });
  await new Promise((resolveListen) => server.listen(port, "127.0.0.1", resolveListen));
  tracker.trackServer(server);
  return {
    origin,
    async reset() {
      requests = [];
      inFlight = 0;
    },
    async snapshot() {
      return JSON.parse(JSON.stringify({ inFlight, requests }));
    },
  };
}

/** 渲染器 fs 读盘计数钩子（--require 注入，不改产品代码）。SIGUSR2 开关记录。 */
function writeFsHook(dir) {
  const hookPath = path.join(dir, "p8t026-fs-hook.cjs");
  const logPath = path.join(dir, "p8t026-fs-reads.log");
  fs.writeFileSync(
    hookPath,
    `const fs = require("node:fs");
const logFile = ${JSON.stringify(logPath)};
let recording = false;
let total = 0;
fs.appendFileSync(logFile, "#hook-loaded:" + Date.now() + "\\n");
process.on("SIGUSR2", () => {
  recording = !recording;
  fs.appendFileSync(logFile, "#recording:" + (recording ? "on" : "off") + ":" + Date.now() + "\\n");
});
const memCmd = process.env.P8T026_MEM_CMD;
if (memCmd) {
  setInterval(() => {
    if (!fs.existsSync(memCmd)) return;
    try { fs.unlinkSync(memCmd); } catch {}
    try { if (typeof global.gc === "function") global.gc(); } catch {}
    const usage = process.memoryUsage();
    try {
      fs.writeFileSync(logFile + ".mem", JSON.stringify({
        at: Date.now(), rss: usage.rss, heapTotal: usage.heapTotal, heapUsed: usage.heapUsed,
        external: usage.external, arrayBuffers: usage.arrayBuffers,
      }));
    } catch {}
  }, 100).unref();
}
function rec(kind, target) {
  total += 1;
  if (recording) {
    try { fs.appendFileSync(logFile, Date.now() + "\\t" + kind + "\\t" + String(target) + "\\n"); } catch {}
  }
}
const origReadFileSync = fs.readFileSync;
fs.readFileSync = function (target, ...rest) { rec("readFileSync", target); return origReadFileSync.call(this, target, ...rest); };
const origReadFile = fs.promises.readFile;
fs.promises.readFile = async function (target, ...rest) { rec("promises.readFile", target); return origReadFile.call(this, target, ...rest); };
`,
  );
  return { hookPath, logPath };
}

function readFsLog(logPath, offset = 0) {
  if (!fs.existsSync(logPath)) return { lines: [], size: 0 };
  const text = fs.readFileSync(logPath, "utf8");
  return { lines: text.slice(offset).split("\n").filter(Boolean), size: text.length };
}

/** 当前 OpenAPI 的 /auth/login 只接受 email|username + password（不接受 identifier）。 */
async function loginSessionCookie(coreBaseUrl, email, password) {
  const response = await fetch(`${coreBaseUrl}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
  });
  assert.equal(response.status, 200, `login failed for ${email}: ${response.status} ${await response.text()}`);
  const rawCookies = response.headers.getSetCookie?.() ?? [];
  const sessionCookie = rawCookies
    .map((cookie) => cookie.split(";")[0])
    .find((pair) => pair.startsWith("docfabric_session="));
  assert.ok(sessionCookie, `missing docfabric_session cookie for ${email}`);
  return sessionCookie;
}

/** 用 unzip 读取构建 ZIP 的 manifest，不解压全量。 */
function buildZipInfo(zipPath, tmpDir) {
  const list = spawnSync("unzip", ["-l", zipPath], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  assert.equal(list.status, 0, `unzip -l failed: ${list.stderr}`);
  const entries = list.stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 4 && /^\d+$/.test(parts[0]))
    .map((parts) => parts.at(-1));
  const manifestText = spawnSync("unzip", ["-p", zipPath, "manifest.json"], {
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
  assert.equal(manifestText.status, 0, `unzip -p manifest.json failed: ${manifestText.stderr}`);
  const manifest = JSON.parse(manifestText.stdout);
  return { entries, manifest, manifestBytes: Buffer.byteLength(manifestText.stdout) };
}

/* ------------------------------------------------------------------- round */

async function runSingleRound(runLabel) {
  assert.ok(runLabel === "round-1" || runLabel === "round-2", `invalid round: ${runLabel}`);

  const startedAt = new Date().toISOString();
  const startedAtMs = Date.now();
  const run = {
    label: runLabel,
    startedAt,
    finishedAt: null,
    seconds: 0,
    result: "running",
    environment: {},
    dataset: {},
    checks: [],
    scenes: [],
    slas: {},
    axe: { critical: 0, serious: 0, all: 0 },
    pageErrors: [],
    cleanup: {},
    error: null,
  };

  const elapsed = () => `${((Date.now() - startedAtMs) / 1000).toFixed(1)}s`;
  function markPass(label, detail = null) {
    run.checks.push({ label, status: "pass", detail });
    console.log(`PASS (${run.checks.length}) [${runLabel} ${elapsed()}]: ${label}`);
  }
  function markUnverified(id, label, reason, detail = null) {
    run.slas[id] = { id, label, status: "unverified", reason, detail };
    run.checks.push({ label, status: "unverified", detail: { reason, ...(detail ?? {}) } });
    console.error(`UNVERIFIED [${runLabel} ${elapsed()}]: ${label} — ${reason}`);
  }
  function sla(id, label, threshold, actual, passed, method, detail = null) {
    run.slas[id] = { id, label, status: passed ? "pass" : "fail", threshold, actual, method, detail };
    assert.ok(passed, `${label}: actual=${JSON.stringify(actual)} threshold=${JSON.stringify(threshold)} (${method})`);
    console.log(`SLA ${id}: ${JSON.stringify(actual)} <= ${JSON.stringify(threshold)} (${method})`);
  }

  const tracker = createResourceTracker();
  const temp = tracker.makeTempDir(`docfabric-p8t026-${runLabel}-`);
  const migrations = loadMigrations();

  const tag = `p8t026-${runLabel}-${process.pid}`;
  const pgContainer = `${tag}-pg`;
  const storageContainer = `${tag}-storage`;
  const meiliContainer = `${tag}-meili`;
  const db = `p8t026_${runLabel.replaceAll("-", "_")}`;
  const bucket = `docfabric-p8t026-${runLabel}-${process.pid}`;
  const s3Prefix = `p8t026/${runLabel}/`;

  const mainOrgId = `org-p8t026-main`;
  const adminUserId = `usr-p8t026-admin`;
  const adminEmail = `p8t026-admin-${runLabel}@example.com`;
  const password = "DocFabric-P8-T026-Pass!";
  const projectName = `P8T026 Main Project ${runLabel}`;
  const buildMarker = `P8T026-${runLabel}`;

  const runCapture = (bin, args, options = {}) => {
    const res = spawnSync(bin, args, {
      cwd: options.cwd ?? repoRoot,
      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,
      input: options.input,
      env: {
        ...process.env,
        PATH: basePathEnv,
        GOTOOLCHAIN: "local",
        ...(options.env ?? {}),
      },
    });
    assert.equal(
      res.status,
      0,
      `${bin} ${args.join(" ")} failed (exit ${res.status}):\n${(res.stderr || res.stdout).slice(-5000)}`,
    );
    return (res.stdout ?? "").trim();
  };

  let coreOrigin = "";
  let coreBase = "";
  let rendererBase = "";
  let rendererSecret = "";
  let proxy = null;
  let pg = null;
  let adminToken = "";
  let adminSessionCookie = "";
  let projectId = "";
  let browser = null;
  let serverState = null;
  let workerState = null;
  let rendererState = null;
  let fsHook = null;
  const scenePageErrors = [];
  const browserDiagnostics = [];

  /** @type {{spaceId: string, docs: {documentId: string, locale: string, title: string, globalIndex: number, body: object}[]}[]} */
  const spaces = [];
  /** @type {{documentId: string, locale: string, title: string, globalIndex: number, spaceId: string}[]} */
  const documents = [];
  const snippets = [];
  const faqs = [];
  /** @type {{assetId: string}[]} */
  const assets = [];
  const drawings = [];
  const sites = {};
  const bodyStats = { snippetRefs: 0, drawingBlocks: 0, mermaidBlocks: 0, longDocChars: 0 };

  let currentScene = "setup";
  async function scene(id, title, body) {
    currentScene = `S${id} ${title}`;
    const entry = { id, title, status: "running" };
    try {
      const detail = await body();
      entry.status = "pass";
      if (detail !== undefined) entry.detail = detail;
      markPass(currentScene);
    } catch (err) {
      entry.status = "fail";
      entry.error = String(err?.stack ?? err);
      throw err;
    } finally {
      scenesPush(entry);
    }
  }
  const scenes = run.scenes;
  function scenesPush(entry) {
    const existing = scenes.findIndex((s) => s.id === entry.id);
    if (existing >= 0) scenes[existing] = entry;
    else scenes.push(entry);
  }

  let idempotencyCounter = 0;
  async function api(token, method, route, body, extra = {}) {
    const headers = { ...extra };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (method !== "GET" && method !== "HEAD" && !headers["Idempotency-Key"]) {
      idempotencyCounter += 1;
      headers["Idempotency-Key"] =
        `p8t026-${runLabel}-${String(idempotencyCounter).padStart(5, "0")}-${crypto.randomUUID()}`;
    }
    const started = Date.now();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let response;
      try {
        response = await fetch(`${coreBase}${route}`, {
          method,
          headers,
          body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (error) {
        if (attempt === 2) throw error;
        await wait(250 * (attempt + 1));
        continue;
      }
      if ((response.status === 429 || response.status >= 500) && attempt < 2) {
        await wait(300 * (attempt + 1));
        continue;
      }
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
        ms: Date.now() - started,
      };
    }
    throw new Error(`unreachable api retry for ${method} ${route}`);
  }
  const ok = async (token, method, route, body, extra = {}) => {
    const res = await api(token, method, route, body, extra);
    assert.ok(
      res.status >= 200 && res.status < 300,
      `${method} ${route} -> ${res.status}: ${res.raw.slice(0, 1200)}`,
    );
    return res;
  };

  async function waitBuild(siteId, buildId, timeoutMs = THRESHOLD.buildSeconds * 1000) {
    return waitFor(
      `build ${buildId} succeeded`,
      async () => {
        const detail = await api(adminToken, "GET", `/sites/${siteId}/builds/${buildId}`);
        if (detail.status === 200 && detail.body.state === "failed") {
          throw new Error(`build failed: ${JSON.stringify(detail.body).slice(0, 2000)}`);
        }
        return detail.status === 200 && detail.body.state === "succeeded" ? detail.body : null;
      },
      timeoutMs,
      400,
    );
  }

  async function approveDocument(documentId, locale, reason = "P8-T026 approved revision for large-scale acceptance") {
    const draft = await ok(
      adminToken,
      "GET",
      `/documents/${documentId}/draft?locale=${encodeURIComponent(locale)}`,
    );
    const frozen = await ok(
      adminToken,
      "POST",
      `/documents/${documentId}/revisions?locale=${encodeURIComponent(locale)}`,
      {
        expectedWorkingCopyVersion: draft.body.workingCopyVersion,
        expectedApprovedRevision: draft.body.approvedRevision ?? null,
      },
    );
    const revision = frozen.body.revision;
    const editorial = await ok(
      adminToken,
      "GET",
      `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
    );
    await ok(
      adminToken,
      "POST",
      `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
      {
        action: "submit",
        revision,
        expectedApprovedRevision: editorial.body.approvedRevision ?? null,
      },
      { "If-Match": editorial.etag },
    );
    const review = await ok(
      adminToken,
      "GET",
      `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
    );
    await ok(
      adminToken,
      "POST",
      `/documents/${documentId}/editorial?locale=${encodeURIComponent(locale)}`,
      {
        action: "approve",
        revision,
        expectedApprovedRevision: review.body.approvedRevision ?? null,
        reason,
      },
      { "If-Match": review.etag },
    );
    return revision;
  }

  async function approveFaq(faqId, locale) {
    const draft = await ok(adminToken, "GET", `/faqs/${faqId}/draft?locale=${encodeURIComponent(locale)}`);
    const frozen = await ok(
      adminToken,
      "POST",
      `/faqs/${faqId}/revisions?locale=${encodeURIComponent(locale)}`,
      {
        expectedWorkingCopyVersion: draft.body.workingCopyVersion,
        expectedApprovedRevision: draft.body.approvedRevision ?? null,
      },
    );
    const revision = frozen.body.revision;
    const editorial = await ok(adminToken, "GET", `/faqs/${faqId}/editorial?locale=${encodeURIComponent(locale)}`);
    await ok(
      adminToken,
      "POST",
      `/faqs/${faqId}/editorial?locale=${encodeURIComponent(locale)}`,
      { action: "submit", revision, expectedApprovedRevision: editorial.body.approvedRevision ?? null },
      { "If-Match": editorial.etag },
    );
    const review = await ok(adminToken, "GET", `/faqs/${faqId}/editorial?locale=${encodeURIComponent(locale)}`);
    await ok(
      adminToken,
      "POST",
      `/faqs/${faqId}/editorial?locale=${encodeURIComponent(locale)}`,
      {
        action: "approve",
        revision,
        expectedApprovedRevision: review.body.approvedRevision ?? null,
        reason: "P8-T026 large-scale acceptance FAQ approval",
      },
      { "If-Match": review.etag },
    );
    return revision;
  }

  async function approveSnippet(snippetId, locale) {
    const draft = await ok(adminToken, "GET", `/snippets/${snippetId}/draft?locale=${encodeURIComponent(locale)}`);
    const frozen = await ok(
      adminToken,
      "POST",
      `/snippets/${snippetId}/revisions?locale=${encodeURIComponent(locale)}`,
      {
        expectedWorkingCopyVersion: draft.body.workingCopyVersion,
        expectedApprovedRevision: draft.body.approvedRevision ?? null,
      },
    );
    const revision = frozen.body.revision;
    const meta = await ok(adminToken, "GET", `/snippets/${snippetId}`);
    await ok(
      adminToken,
      "POST",
      `/snippets/${snippetId}/revisions/${revision}/approve?locale=${encodeURIComponent(locale)}`,
      { expectedApprovedRevision: meta.body.approvedRevision ?? null },
      { "If-Match": meta.etag },
    );
    return revision;
  }

  async function createSite({
    name,
    accessMode,
    sources,
    navigation,
    locales = LOCALES,
  }) {
    const created = await ok(adminToken, "POST", `/projects/${projectId}/sites`, {
      name,
      template: "help-center",
      ownerUserId: adminUserId,
    });
    const siteId = created.body.siteId;
    const read = await ok(adminToken, "GET", `/sites/${siteId}`);
    const slug = read.body.slug;
    await ok(
      adminToken,
      "PUT",
      `/sites/${siteId}/draft`,
      {
        ...read.body.draft,
        name,
        description: `P8-T026 ${accessMode} acceptance site`,
        accessMode,
        enabledLocales: locales,
        defaultLocale: "zh-CN",
        missingLocalePolicy: "hide",
        fallbackLocale: null,
      },
      { "If-Match": read.etag },
    );
    const dist = await ok(adminToken, "GET", `/sites/${siteId}/distribution-settings`);
    await ok(
      adminToken,
      "PUT",
      `/sites/${siteId}/distribution-settings`,
      {
        robotsDisallowAll: dist.body.robotsDisallowAll,
        robotsExtraRules: dist.body.robotsExtraRules,
        llmsTxtEnabled: dist.body.llmsTxtEnabled,
        llmsFullTxtEnabled: dist.body.llmsFullTxtEnabled,
        llmsFullMaxBytes: dist.body.llmsFullMaxBytes,
        markdownEndpointsEnabled: dist.body.markdownEndpointsEnabled,
        mcpEnabled: dist.body.mcpEnabled,
      },
      { "If-Match": dist.etag },
    );
    const curSources = await ok(adminToken, "GET", `/sites/${siteId}/sources`);
    await ok(
      adminToken,
      "PUT",
      `/sites/${siteId}/sources`,
      { sources },
      { "If-Match": curSources.etag },
    );
    const curNav = await ok(adminToken, "GET", `/sites/${siteId}/navigation`);
    await ok(
      adminToken,
      "PUT",
      `/sites/${siteId}/navigation`,
      { nodes: navigation },
      { "If-Match": curNav.etag },
    );
    return { siteId, slug };
  }

  async function publishBuild(siteId) {
    const pub = await ok(adminToken, "POST", `/sites/${siteId}/publications`, {});
    const publicationId = pub.body.publicationId;
    const build = await ok(
      adminToken,
      "POST",
      `/sites/${siteId}/publications/${publicationId}/builds`,
      { retryOf: null },
    );
    const buildId = build.body.buildId;
    const t0 = Date.now();
    await waitBuild(siteId, buildId);
    return { publicationId, buildId, buildSeconds: Math.round((Date.now() - t0) / 1000) };
  }

  async function activateBuild(siteId, buildId, slug, { expectStatus = "200" } = {}) {
    const comp = await ok(adminToken, "GET", `/sites/${siteId}/builds/${buildId}/activation`);
    await ok(
      adminToken,
      "POST",
      `/sites/${siteId}/builds/${buildId}/activation`,
      { confirmed: true, comparisonToken: comp.body.comparisonToken },
    );
    await waitFor(
      `renderer live /s/${slug}/ (${expectStatus})`,
      async () => {
        try {
          const response = await fetch(`${rendererBase}/s/${slug}/`, {
            redirect: "follow",
            signal: AbortSignal.timeout(10_000),
          });
          if (expectStatus === "401") return response.status === 401;
          return response.ok;
        } catch {
          return false;
        }
      },
      120_000,
      500,
    );
  }

  async function waitOutboxDrain(label, timeoutMs = 300_000) {
    return waitFor(
      label,
      async () => {
        const dead = Number(
          pg.queryDb(db, `SELECT count(*) FROM outbox_events WHERE processed_at IS NULL AND attempts >= 5`),
        );
        assert.equal(dead, 0, `dead-lettered outbox events: ${dead}`);
        const pending = Number(
          pg.queryDb(
            db,
            `SELECT count(*) FROM outbox_events WHERE processed_at IS NULL AND available_at <= clock_timestamp()`,
          ),
        );
        return pending === 0 ? { pending: 0 } : null;
      },
      timeoutMs,
      500,
    );
  }

  async function getBuildZip(siteId, buildId, label) {
    const content = await ok(adminToken, "GET", `/sites/${siteId}/builds/${buildId}/content`);
    assert.equal(content.body.mediaType, "application/zip", `${label}: mediaType`);
    const bytes = Buffer.from(content.body.contentBase64, "base64");
    assert.equal(bytes.length, content.body.byteSize, `${label}: byteSize`);
    assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), content.body.sha256, `${label}: sha256`);
    const zipPath = path.join(temp, `${label}.zip`);
    fs.writeFileSync(zipPath, bytes);
    const info = buildZipInfo(zipPath, temp);
    return { bytes, zipPath, info, content };
  }

  function navigationFor(selectedDocs) {
    const groups = [];
    let pages = 0;
    for (const group of spaces.slice(0, SIZE.largeSpaces)) {
      const groupDocs = selectedDocs.get(group.spaceId) ?? [];
      const children = groupDocs.map((doc) => ({
        nodeId: `nav-${doc.globalIndex}`,
        kind: "page",
        label: doc.title,
        labels: { "zh-CN": doc.title, en: doc.title, ja: doc.title },
        route: doc.globalIndex === 0 ? "/long-doc" : doc.globalIndex === 1
          ? "/mermaid-xss"
          : doc.globalIndex === 4
            ? "/version-marker"
            : `/doc-${doc.globalIndex}`,
        documentId: doc.documentId,
        spaceId: null,
        rootNodeId: null,
        children: [],
      }));
      pages += children.length;
      groups.push({
        nodeId: `nav-group-${group.spaceId}`,
        kind: "group",
        label: group.name,
        labels: { "zh-CN": group.name, en: group.name, ja: group.name },
        route: `/group-${groups.length + 1}`,
        documentId: null,
        spaceId: null,
        rootNodeId: null,
        children,
      });
    }
    return { nodes: groups, pages };
  }

  let exitCode = 0;
  try {
    /* ======================================================= E0/E1 Stack */
    runCapture("docker", ["version"]);
    pg = await startPostgres(tracker, pgContainer);
    pg.createDb(db);
    pg.applySQL(db, migrationSQL(migrations));
    const tableCount = Number(
      pg.queryDb(db, "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'"),
    );
    assert.equal(
      tableCount,
      147,
      `expected 147 tables after 0001..0009, got ${tableCount} (migrations=${migrations.length})`,
    );
    run.environment.postgres = {
      container: pgContainer,
      image: pg.image,
      port: pg.port,
      db,
      migrations: migrations.length,
      tables: tableCount,
    };
    markPass(`E1 一次性 PostgreSQL 17.2 就绪，0001..0009 共 ${tableCount} 张表`);
    const storage = await startRustfsWithBucket(tracker, storageContainer, bucket);
    run.environment.rustfs = { container: storageContainer, bucket, prefix: s3Prefix };
    markPass("E2 一次性 RustFS 与 bucket 就绪");
    const meili = await startMeilisearch(tracker, meiliContainer);
    run.environment.meilisearch = { container: meiliContainer, port: meili.port };
    markPass("E3 一次性 Meilisearch v1.55 就绪");

    coreOrigin = `http://127.0.0.1:${await freePort()}`;
    coreBase = `${coreOrigin}/api/v1`;
    rendererBase = `http://127.0.0.1:${await freePort()}`;
    rendererSecret = `p8t026-renderer-${crypto.randomBytes(12).toString("hex")}`;
    proxy = await startCoreCountingProxy(tracker, coreOrigin);
    fsHook = writeFsHook(temp);

    const buildSteps = [];
    const buildStep = (label, bin, args, opts = {}) => {
      const t0 = Date.now();
      runCapture(bin, args, opts);
      const seconds = Math.round((Date.now() - t0) / 1000);
      buildSteps.push({ label, seconds });
      console.log(`BUILD ${label}: ${seconds}s`);
    };
    for (const pkg of [
      "@docfabric/ui",
      "@docfabric/core-client",
      "@docfabric/kdoc-markdown",
      "@docfabric/kdoc-renderer",
      "@docfabric/kdoc-tiptap",
      "@docfabric/kdoc-diff",
      "@docfabric/kdoc-editor",
    ]) {
      buildStep(pkg, "pnpm", ["--filter", pkg, "build"]);
    }
    buildStep("admin-embed", "pnpm", ["console:embed", "--skip-go"]);
    const serverBin = path.join(temp, "docfabric-server");
    const workerBin = path.join(temp, "docfabric-worker");
    const bootstrapBin = path.join(temp, "identity-bootstrap");
    const backendDir = path.join(repoRoot, "backend");
    const goEnv = { GOCACHE: "/tmp/p8t026-gocache" };
    buildStep("go-server", goBin, ["build", "-o", serverBin, "./cmd/server"], { cwd: backendDir, env: goEnv });
    buildStep("go-worker", goBin, ["build", "-o", workerBin, "./cmd/worker"], { cwd: backendDir, env: goEnv });
    buildStep(
      "go-bootstrap",
      goBin,
      ["build", "-o", bootstrapBin, "./cmd/identity-bootstrap"],
      { cwd: backendDir, env: goEnv },
    );
    buildStep("site-renderer", "pnpm", ["--dir", "apps/site-renderer", "build"], {
      env: {
        GOCACHE: "/tmp/p8t026-gocache",
        DOCFABRIC_RENDERER_MODE: "multi-site",
        DOCFABRIC_CORE_URL: `${proxy.origin}/api/v1`,
        DOCFABRIC_RENDERER_SECRET: rendererSecret,
      },
    });
    run.environment.builds = buildSteps;
    markPass("E4 工作区包、嵌入 admin-web、Go server/worker/bootstrap 与 site-renderer 构建完成");

    const sharedEnv = {
      PGHOST: "127.0.0.1",
      PGPORT: String(pg.port),
      PGUSER: "postgres",
      PGDATABASE: db,
      PGSSLMODE: "disable",
      ...storage.env,
      DOCFABRIC_S3_BUCKET: bucket,
      DOCFABRIC_S3_PREFIX: s3Prefix,
      DOCFABRIC_SESSION_COOKIE_SECURE: "false",
      DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
      DOCFABRIC_CONSOLE_ORIGINS: coreOrigin,
      DOCFABRIC_MEILISEARCH_URL: meili.baseUrl,
      DOCFABRIC_MEILISEARCH_API_KEY: meili.masterKey,
      DOCFABRIC_RENDERER_PUBLIC_URL: rendererBase,
      DOCFABRIC_RENDERER_INTERNAL_URL: rendererBase,
      DOCFABRIC_RENDERER_ROUTING_MODE: "path",
      DOCFABRIC_RENDERER_SECRET: rendererSecret,
      DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
      DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
      DOCFABRIC_AI_ALLOW_PRIVATE: "true",
    };

    const mainBoot = JSON.parse(
      runCapture(
        bootstrapBin,
        [
          "--user-id",
          adminUserId,
          "--organization-id",
          mainOrgId,
          "--display-name",
          "P8T026 Admin",
          "--organization-name",
          "P8T026 大规模验收组织",
          "--email",
          adminEmail,
          "--password",
          password,
          "--expires-in",
          "4h",
        ],
        { cwd: backendDir, env: sharedEnv },
      ),
    );
    adminToken = mainBoot.bearerToken;
    pg.queryDb(
      db,
      `UPDATE users SET must_change_password=false WHERE id='${adminUserId}';
       UPDATE organization_memberships SET role='administrator' WHERE user_id='${adminUserId}' AND organization_id='${mainOrgId}';`,
    );

    serverState = tracker.startProcess("core", serverBin, [], {
      cwd: backendDir,
      env: {
        ...process.env,
        PATH: basePathEnv,
        GOTOOLCHAIN: "local",
        ...sharedEnv,
        DOCFABRIC_SERVER_ADDR: `127.0.0.1:${new URL(coreOrigin).port}`,
      },
    });
    await waitFor(
      "core /readyz",
      async () => {
        try {
          return (await fetch(`${coreOrigin}/readyz`)).ok;
        } catch {
          return false;
        }
      },
      120_000,
    );
    workerState = tracker.startProcess("worker", workerBin, [], {
      cwd: backendDir,
      env: {
        ...process.env,
        PATH: basePathEnv,
        GOTOOLCHAIN: "local",
        ...sharedEnv,
        DOCFABRIC_WORKER_POLL_INTERVAL: "150ms",
        DOCFABRIC_WORKER_TRANSFER_CONCURRENCY: "2",
      },
    });
    rendererState = tracker.startProcess("renderer", process.execPath, ["dist/server/entry.mjs"], {
      cwd: path.join(repoRoot, "apps/site-renderer"),
      env: {
        ...process.env,
        PATH: basePathEnv,
        HOST: "127.0.0.1",
        PORT: String(new URL(rendererBase).port),
        DOCFABRIC_CORE_URL: `${proxy.origin}/api/v1`,
        DOCFABRIC_RENDERER_SECRET: rendererSecret,
        DOCFABRIC_RENDERER_MODE: "multi-site",
        DOCFABRIC_RENDERER_CACHE_DIR: path.join(temp, "renderer-cache"),
        DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
        NODE_OPTIONS: `--expose-gc --require ${fsHook.hookPath}`,
        P8T026_MEM_CMD: `${fsHook.logPath}.cmd`,
        P8T026_FS_LOG: fsHook.logPath,
      },
    });
    await waitFor(
      "renderer /_healthz",
      async () => {
        try {
          return (await fetch(`${rendererBase}/_healthz`)).ok;
        } catch {
          return false;
        }
      },
      120_000,
    );
    markPass("E5 真实 Go Core(/admin/) + Worker + site-renderer(multi-site) 就绪");

    adminSessionCookie = await loginSessionCookie(coreBase, adminEmail, password);

    /* ==================================================== Seed containers */
    await scene(6, "DATA 构造 50 空间 / 1000+ 文档 / 200 FAQ / 200 Snippet / 500 素材 / 150 成员", async () => {
      const t0 = Date.now();
      const project = await ok(adminToken, "POST", "/projects", {
        organizationId: mainOrgId,
        name: projectName,
        defaultLocale: "zh-CN",
      });
      projectId = project.body.projectId;

      // ---- 50 Spaces（前 20 个为发布站点来源，每个承载 50 篇已批准文档）
      const perLarge = Math.floor(SIZE.docs / SIZE.largeSpaces);
      const remainder = SIZE.docs - perLarge * SIZE.largeSpaces;
      const extraSpaces = Math.max(0, SIZE.spaces - SIZE.largeSpaces);
      for (let index = 0; index < SIZE.spaces; index += 1) {
        const isLarge = index < SIZE.largeSpaces;
        const capacity = isLarge ? perLarge + (index < remainder ? 1 : 0) : extraSpaces > 0 ? 1 : 0;
        const space = (
          await ok(adminToken, "POST", `/projects/${projectId}/spaces`, {
            name: `P8T026 Space ${String(index + 1).padStart(2, "0")}`,
            defaultLocale: "zh-CN",
            defaultAudience: "Public",
          })
        ).body;
        spaces.push({
          spaceId: space.spaceId,
          name: `P8T026 Space ${String(index + 1).padStart(2, "0")}`,
          capacity,
          docs: [],
        });
      }
      assert.equal(spaces.length, SIZE.spaces);

      // ---- 200 Snippets（先于文档创建：documentRef/snippetRef 需要 exact approved revision）
      const snippetTargets = Array.from({ length: SIZE.snippets }, (_, index) => index);
      await mapParallel(snippetTargets, 8, async (index) => {
        const created = await ok(adminToken, "POST", `/projects/${projectId}/snippets`, {
          name: `P8T026 Snippet ${String(index + 1).padStart(3, "0")}`,
          locale: "zh-CN",
          body: simpleBody(`${buildMarker}-SNIPPET-${String(index).padStart(3, "0")}`),
        });
        const snippetId = created.body.snippetId;
        const revision = await approveSnippet(snippetId, "zh-CN");
        snippets.push({ snippetId, revision, index });
      });
      assert.equal(snippets.length, SIZE.snippets);

      // ---- Drawings（documentRef/snippetRef/drawingBlock/mermaid 载荷）
      for (let index = 0; index < 5; index += 1) {
        const created = await ok(adminToken, "POST", `/projects/${projectId}/drawings`, {
          title: `P8T026 Drawing ${index + 1}`,
          schemaJson: DRAWING_SCHEMA,
          svgContent: DRAWING_SVG,
          pngBase64: null,
          widthPx: 320,
          heightPx: 180,
        });
        drawings.push({ drawingId: created.body.drawingId, version: created.body.version });
      }

      // ---- 1,030 文档：20 个大型空间 × 50 + 30 个空间各 1
      const expectedDocCount = SIZE.docs + extraSpaces;
      let createdDocs = 0;
      const bodyCtx = { snippets, drawings, stats: bodyStats };
      for (let index = 0; index < SIZE.spaces; index += 1) {
        const group = spaces[index];
        for (let position = 0; position < group.capacity; position += 1) {
          const globalIndex = createdDocs;
          const locale = position < 20 ? "zh-CN" : position < 40 ? "en" : "ja";
          const title = `P8T026 Space ${String(index + 1).padStart(2, "0")} Doc ${String(position + 1).padStart(2, "0")} ${buildMarker}`;
          const marker = `${buildMarker}-DOC-${String(globalIndex).padStart(4, "0")}`;
          let body;
          if (globalIndex === 0) {
            body = longDocumentBody(marker, locale, bodyCtx);
          } else if (globalIndex === 1) {
            body = mermaidXssBody(marker, bodyCtx);
          } else if (globalIndex === 4) {
            body = versionMarkerBody(marker, "ONE", bodyCtx);
          } else {
            body = documentBody(marker, globalIndex, locale, bodyCtx);
          }
          const created = await ok(adminToken, "POST", `/spaces/${group.spaceId}/documents`, {
            locale,
            title,
            audience: "Public",
            body,
          });
          group.docs.push({
            documentId: created.body.documentId,
            locale,
            title,
            globalIndex,
            body,
          });
          documents.push({
            documentId: created.body.documentId,
            locale,
            title,
            globalIndex,
            spaceId: group.spaceId,
          });
          createdDocs += 1;
        }
      }
      assert.equal(
        documents.length,
        expectedDocCount,
        `created ${documents.length} documents, expected ${expectedDocCount}`,
      );

      // ---- 200 FAQ（前 40 篇批准并归入分类）
      const category = await ok(adminToken, "POST", `/projects/${projectId}/faq-categories`, {
        name: `P8T026 FAQ Category ${runLabel}`,
        sortOrder: 1,
      });
      const categoryId = category.body.categoryId;
      const faqTargets = Array.from({ length: SIZE.faqs }, (_, index) => index);
      await mapParallel(faqTargets, 8, async (index) => {
        const question = `P8T026 FAQ ${String(index + 1).padStart(3, "0")} ${buildMarker}`;
        const created = await ok(adminToken, "POST", `/projects/${projectId}/faqs`, {
          locale: index % 5 === 0 ? "en" : "zh-CN",
          question,
          audience: "Public",
          answer: simpleBody(`${buildMarker}-FAQ-${String(index).padStart(3, "0")}`),
        });
        const faqId = created.body.faqId;
        faqs.push({ faqId, index, question, locale: index % 5 === 0 ? "en" : "zh-CN" });
        if (index < SIZE.approvedFaqs) {
          const approvedLocale = index % 5 === 0 ? "en" : "zh-CN";
          await approveFaq(faqId, approvedLocale);
          const assignments = await ok(adminToken, "GET", `/faqs/${faqId}/categories`);
          await ok(
            adminToken,
            "POST",
            `/faqs/${faqId}/categories`,
            { categoryIds: [categoryId] },
            { "If-Match": assignments.etag },
          );
        }
      });

      // ---- 500 Assets
      const assetTargets = Array.from({ length: SIZE.assets }, (_, index) => index);
      await mapParallel(assetTargets, 8, async (index) => {
        const created = await ok(adminToken, "POST", `/projects/${projectId}/assets`, {
          name: `p8t026-asset-${runLabel}-${String(index + 1).padStart(4, "0")}.png`,
          mediaType: "image/png",
          validation: "adminMedia",
          content: TINY_PNG.toString("base64"),
        });
        assets.push({ assetId: created.body.assetId });
      });

      // ---- 150 Members（真实本地账号，组织 viewer 角色）
      const memberTargets = Array.from({ length: SIZE.members }, (_, index) => index);
      await mapParallel(memberTargets, 4, async (index) => {
        await ok(adminToken, "POST", `/organizations/${mainOrgId}/members`, {
          email: `p8t026-member-${runLabel}-${String(index + 1).padStart(3, "0")}@example.com`,
          displayName: `P8T026 Member ${String(index + 1).padStart(3, "0")}`,
          initialPassword: "P8T026-Member-Pass!",
          role: "viewer",
        });
      });

      // ---- documentRef 草案更新：每 10 篇引用同空间下一篇的 intro 块
      const refTargets = documents.filter((doc) => doc.globalIndex % 10 === 0);
      let documentRefsWritten = 0;
      await mapParallel(refTargets, 6, async (doc) => {
        const target = documents.find(
          (candidate) => candidate.spaceId === doc.spaceId && candidate.globalIndex === doc.globalIndex + 1,
        );
        if (!target) return;
        const draft = await ok(
          adminToken,
          "GET",
          `/documents/${doc.documentId}/draft?locale=${encodeURIComponent(doc.locale)}`,
        );
        const refBlock = {
          type: "documentRef",
          id: `d${doc.globalIndex}-ref`,
          attrs: { documentId: target.documentId, blockId: `d${target.globalIndex}-intro-1` },
        };
        const body = { ...draft.body.body, content: [...draft.body.body.content, refBlock] };
        await ok(
          adminToken,
          "PUT",
          `/documents/${doc.documentId}/draft?locale=${encodeURIComponent(doc.locale)}`,
          {
            expectedApprovedRevision: draft.body.approvedRevision ?? null,
            title: doc.title,
            audience: "Public",
            body,
          },
          { "If-Match": draft.etag },
        );
        documentRefsWritten += 1;
      });

      // ---- 全部文档冻结并批准（站点构建只固定 approved revision）
      await mapParallel(documents, 8, async (doc) => {
        await approveDocument(doc.documentId, doc.locale);
        if (doc.globalIndex % 100 === 0) {
          console.log(`APPROVED ${doc.globalIndex}/${documents.length} (${elapsed()})`);
        }
      });

      const dataset = {
        spaces: SIZE.spaces,
        largeSpaces: SIZE.largeSpaces,
        documents: documents.length,
        docLocales: {
          "zh-CN": documents.filter((d) => d.locale === "zh-CN").length,
          en: documents.filter((d) => d.locale === "en").length,
          ja: documents.filter((d) => d.locale === "ja").length,
        },
        longDocChars: bodyStats.longDocChars,
        mermaidBlocks: bodyStats.mermaidBlocks,
        documentRefs: documentRefsWritten,
        snippetRefs: bodyStats.snippetRefs,
        drawingBlocks: bodyStats.drawingBlocks,
        faqs: SIZE.faqs,
        approvedFaqs: SIZE.approvedFaqs,
        faqCategoryId: categoryId,
        snippets: SIZE.snippets,
        assets: assets.length,
        members: SIZE.members,
      };
      const dbCounts = {
        spaces: Number(pg.queryDb(db, `SELECT count(*) FROM spaces WHERE project_id='${projectId}'`)),
        documents: Number(pg.queryDb(db, `SELECT count(*) FROM documents WHERE project_id='${projectId}'`)),
        faqs: Number(pg.queryDb(db, `SELECT count(*) FROM faqs WHERE project_id='${projectId}'`)),
        snippets: Number(pg.queryDb(db, `SELECT count(*) FROM snippets WHERE project_id='${projectId}'`)),
        assets: Number(pg.queryDb(db, `SELECT count(*) FROM assets WHERE project_id='${projectId}'`)),
        members: Number(
          pg.queryDb(db, `SELECT count(*) FROM organization_memberships WHERE organization_id='${mainOrgId}'`),
        ),
        approvedRevisions: Number(
          pg.queryDb(
            db,
            `SELECT count(*) FROM document_revisions dr JOIN documents d ON d.id=dr.document_id WHERE d.project_id='${projectId}'`,
          ),
        ),
      };
      dataset.dbCounts = dbCounts;
      if (FULL_SCALE) {
        assert.ok(dataset.documents >= 1000, `dataset documents ${dataset.documents} < 1000`);
        assert.equal(dataset.spaces, 50);
        assert.ok(dataset.faqs >= 200 && dataset.snippets >= 200 && dataset.assets >= 500 && dataset.members >= 150);
        assert.ok(dataset.docLocales.en > 0 && dataset.docLocales.ja > 0);
      } else {
        console.log(`DEBUG SCALE: docs=${dataset.documents} spaces=${dataset.spaces} faqs=${dataset.faqs}`);
      }
      run.dataset = dataset;
      markPass(
        `DATA 完成：${dataset.documents} 文档 / ${dataset.spaces} 空间 / ${dataset.faqs} FAQ / ${dataset.snippets} Snippet / ${dataset.assets} 素材 / ${dataset.members} 成员（${Math.round((Date.now() - t0) / 1000)}s）`,
      );
      return dataset;
    });

    /* ==================================== Public site build + big ZIP + projection */
    await scene(7, "PUB 公开站 1,000 文档大构建、大 ZIP、检索投影与 Worker 内存上界", async () => {
      const selectedDocs = new Map();
      for (const group of spaces.slice(0, SIZE.largeSpaces)) {
        selectedDocs.set(group.spaceId, group.docs.slice(0, 9)); // 20 groups + 20*9 pages = 200 node budget
      }
      const nav = navigationFor(selectedDocs);
      assert.ok(nav.pages <= 200, `navigation pages ${nav.pages} > 200`);
      const sources = spaces.slice(0, SIZE.largeSpaces).map((space) => ({
        kind: "space",
        label: space.name,
        spaceId: space.spaceId,
        rootNodeId: null,
        categoryId: null,
        apiDefinitionId: null,
      }));
      assert.ok(sources.length <= 20, "site sources must stay <= 20");
      const site = await createSite({
        name: `P8T026 Public Site ${runLabel}`,
        accessMode: "public",
        sources,
        navigation: nav.nodes,
      });
      sites.public = { ...site, navPages: nav.pages };

      const workerRss = createRssSampler(workerState.child.pid, 200);
      const t0 = Date.now();
      const build1 = await publishBuild(site.siteId);
      await activateBuild(site.siteId, build1.buildId, site.slug);
      const drain = await waitOutboxDrain("public activation projection drained", 420_000);
      await wait(1000);
      const workerMemory = workerRss.stop();
      const workerAlive = workerState.child.exitCode === null;
      assert.ok(workerAlive, "worker process must stay alive after a 1,000-document build");
      assert.ok(workerMemory.peakMb !== null, "worker RSS sampling must produce values");
      assert.ok(
        workerMemory.peakMb < THRESHOLD.workerRssMb,
        `worker peak RSS ${workerMemory.peakMb}MB >= ${THRESHOLD.workerRssMb}MB`,
      );

      const deadLetters = Number(
        pg.queryDb(db, `SELECT count(*) FROM outbox_events WHERE processed_at IS NULL AND attempts >= 5`),
      );
      const pending = Number(pg.queryDb(db, `SELECT count(*) FROM outbox_events WHERE processed_at IS NULL`));
      assert.equal(deadLetters, 0, `dead letters after build/projection: ${deadLetters}`);
      assert.ok(build1.buildSeconds < THRESHOLD.buildSeconds, `build took ${build1.buildSeconds}s`);

      const zip = await getBuildZip(site.siteId, build1.buildId, "public-build1");
      const manifest = zip.info.manifest;
      assert.equal(manifest.documents.length, SIZE.docs, `manifest documents ${manifest.documents.length} != ${SIZE.docs}`);
      assert.ok(manifest.faqs.length === 0, "public site must not include FAQs");
      if (FULL_SCALE) {
        assert.ok(zip.bytes.length > 1024 * 1024, `big build ZIP ${zip.bytes.length} bytes <= 1MB`);
      }
      assert.ok(zip.info.entries.length >= 1, `build ZIP has no entries: ${JSON.stringify(zip.info.entries)}`);
      const longEntry = manifest.documents.find((entry) => entry.documentId === documents[0].documentId);
      assert.ok(longEntry, "long document must be present in the public manifest");
      const xssEntry = manifest.documents.find((entry) => entry.documentId === documents[1].documentId);
      assert.ok(xssEntry, "mermaid XSS document must be present in the public manifest");
      const routeById = new Map(manifest.documents.map((entry) => [entry.documentId, entry.route]));

      await waitFor(
        "reader search projection for P8T026-DOC-0000",
        async () => {
          const res = await fetch(
            `${coreBase}/public/sites/${site.siteId}/search?q=${encodeURIComponent(`${buildMarker}-DOC-0000`)}&limit=10`,
            { signal: AbortSignal.timeout(15_000) },
          );
          if (!res.ok) return null;
          const body = await res.json();
          return body.total > 0 ? body : null;
        },
        180_000,
        1000,
      );
      const adminSearch = await waitFor(
        "admin search projection for P8T026-DOC-0999",
        async () => {
          const res = await api(
            adminToken,
            "GET",
            `/projects/${projectId}/search?q=${encodeURIComponent(`${buildMarker}-DOC-${String(Math.min(SIZE.docs - 1, 999)).padStart(4, "0")}`)}&kind=document&limit=10`,
          );
          return res.status === 200 && (res.body.items ?? []).length > 0 ? res.body : null;
        },
        180_000,
        1000,
      );

      sites.public = { ...sites.public, ...build1, routeById, zipBytes: zip.bytes.length, zipEntries: zip.info.entries.length };
      run.slas.workerBuild = {
        id: "workerBuild",
        label: "Worker 1,000 文档全量构建 + 检索投影",
        status: "pass",
        threshold: {
          buildSeconds: THRESHOLD.buildSeconds,
          workerRssMb: THRESHOLD.workerRssMb,
          deadLetters: 0,
        },
        actual: {
          buildSeconds: build1.buildSeconds,
          workerRssBaseMb: workerMemory.baseMb,
          workerRssPeakMb: workerMemory.peakMb,
          workerRssEndMb: workerMemory.endMb,
          workerAlive,
          deadLetters,
          pending,
          readerSearch: "hit",
          adminSearch: "hit",
          zipBytes: zip.bytes.length,
          zipEntries: zip.info.entries.length,
        },
        method: "构建耗时取 POST builds→state=succeeded；RSS 每 200ms ps -o rss 采样 worker 进程；投影以 Outbox pending=0 + 读者/管理检索命中验证",
      };
      run.environment.publicSite = {
        siteId: site.siteId,
        slug: site.slug,
        publicationId: build1.publicationId,
        buildId: build1.buildId,
        navPages: nav.pages,
        zipBytes: zip.bytes.length,
        zipEntries: zip.info.entries.length,
      };
      markPass(
        `PUB 构建 ${build1.buildSeconds}s / RSS 峰值 ${workerMemory.peakMb}MB / ZIP ${(zip.bytes.length / 1e6).toFixed(2)}MB ${zip.info.entries.length} entries / 检索投影命中`,
      );
      return { buildSeconds: build1.buildSeconds, workerRssPeakMb: workerMemory.peakMb };
    });

    /* ========================================= Restricted site + FAQ payload */
    await scene(8, "PRIV 受限站构建、FAQ payload 按需与 401 零 organizationId", async () => {
      const nav = {
        nodes: [
          {
            nodeId: "nav-restricted-entry",
            kind: "page",
            label: "Restricted Entry",
            labels: { "zh-CN": "受限入口", en: "Restricted entry", ja: "制限エントリ" },
            route: "/restricted-entry",
            documentId: documents[0].documentId,
            spaceId: null,
            rootNodeId: null,
            children: [],
          },
        ],
      };
      const sources = [
        ...spaces.slice(0, 2).map((space) => ({
          kind: "space",
          label: space.name,
          spaceId: space.spaceId,
          rootNodeId: null,
          categoryId: null,
          apiDefinitionId: null,
        })),
        {
          kind: "faq_category",
          label: `P8T026 FAQ Category ${runLabel}`,
          spaceId: null,
          rootNodeId: null,
          categoryId: run.dataset.faqCategoryId,
          apiDefinitionId: null,
        },
      ];
      const site = await createSite({
        name: `P8T026 Restricted Site ${runLabel}`,
        accessMode: "restricted",
        sources,
        navigation: nav.nodes,
      });
      const build = await publishBuild(site.siteId);
      await activateBuild(site.siteId, build.buildId, site.slug, { expectStatus: "401" });
      await waitOutboxDrain("restricted activation projection drained", 300_000);
      const zip = await getBuildZip(site.siteId, build.buildId, "restricted-build");
      const restrictedSpaceDocs = spaces
        .slice(0, 2)
        .reduce((sum, group) => sum + group.docs.length, 0);
      assert.equal(
        zip.info.manifest.documents.length,
        restrictedSpaceDocs,
        `restricted manifest documents ${zip.info.manifest.documents.length} != ${restrictedSpaceDocs}`,
      );
      assert.equal(zip.info.manifest.faqs.length, SIZE.approvedFaqs);
      const faqEntry = zip.info.manifest.faqs.find((entry) => entry.locale?.target === "zh-CN") ?? zip.info.manifest.faqs[0];
      assert.ok(faqEntry, "restricted manifest must contain an approved FAQ");
      sites.restricted = {
        ...site,
        ...build,
        documents: zip.info.manifest.documents.length,
        faqs: zip.info.manifest.faqs.length,
        faqRoute: faqEntry.route,
        faqQuestion: faqEntry.question ?? faqEntry.title ?? "",
      };

      // 401 HTML：零 organizationId / 零项目/Site 内部标识
      const unauth = await fetch(`${rendererBase}/s/${site.slug}/`, {
        headers: { accept: "text/html" },
        redirect: "follow",
        signal: AbortSignal.timeout(15_000),
      });
      assert.equal(unauth.status, 401, `restricted unauth root -> ${unauth.status}`);
      const body = await unauth.text();
      const leak = {
        organizationId: body.includes("organizationId"),
        orgValue: body.includes(mainOrgId),
        projectId: body.includes("projectId"),
        projectValue: body.includes(projectId),
      };
      assert.equal(leak.organizationId, false, "401 HTML must not contain organizationId");
      assert.equal(leak.orgValue, false, "401 HTML must not contain the organization id value");
      run.slas.leak401 = {
        id: "leak401",
        label: "401 HTML 零 organizationId 泄露",
        status: "pass",
        threshold: { organizationId: 0, orgValue: 0 },
        actual: leak,
        method: "无凭据 GET 受限站根，断言 401 HTML 正文不含字段名与组织 ID 值；项目/Site 标识另行记录",
      };

      // 受限文档页：一次 publication + 0 个 resource（普通页零全站 payload）
      await proxy.reset();
      const docStart = Date.now();
      const docRes = await fetch(`${rendererBase}/s/${site.slug}/zh-CN/restricted-entry`, {
        headers: { accept: "text/html", cookie: adminSessionCookie },
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
      const docMs = Date.now() - docStart;
      assert.equal(docRes.status, 200, `restricted doc page -> ${docRes.status}`);
      const docHtml = await docRes.text();
      assert.ok(docHtml.includes(`${buildMarker}-DOC-0000`), "restricted page must render the long document marker");
      const docTraffic = await proxy.snapshot();
      const docPaths = docTraffic.requests.map((entry) => entry.path);
      const docResources = docPaths.filter((p) => p.includes("/publication/resources")).length;
      assert.ok(docResources === 0, `restricted document page read ${docResources} payloads (expected 0)`);
      assert.ok(docPaths.length <= 3, `restricted document page made ${docPaths.length} Core calls: ${docPaths.join(", ")}`);

      // FAQ 页：只取该页 exact payload，而不是全站 40 条 FAQ payload
      await proxy.reset();
      const faqStart = Date.now();
      const faqRes = await fetch(`${rendererBase}/s/${site.slug}${sites.restricted.faqRoute}`, {
        headers: { accept: "text/html", cookie: adminSessionCookie },
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
      const faqMs = Date.now() - faqStart;
      assert.equal(faqRes.status, 200, `restricted FAQ page -> ${faqRes.status}`);
      const faqHtml = await faqRes.text();
      const faqTraffic = await proxy.snapshot();
      const faqResources = faqTraffic.requests.filter((p) => p.path.includes("/publication/resources"));
      assert.equal(faqResources.length, 1, `restricted FAQ page payload calls ${faqResources.length} != 1`);
      assert.equal(faqResources[0].status, 200, "FAQ payload response status");
      run.slas.restrictedPayload = {
        id: "restrictedPayload",
        label: "受限站普通页面零全站 payload N+1",
        status: "pass",
        threshold: { documentPageResources: 0, faqPageResources: 1, documentCoreCalls: 3 },
        actual: {
          documentPage: { ms: docMs, coreCalls: docPaths.length, payloadCalls: docResources, paths: docPaths },
          faqPage: { ms: faqMs, coreCalls: faqTraffic.requests.length, payloadCalls: faqResources.length, paths: faqTraffic.requests.map((e) => e.path) },
          approvedFaqsOnSite: SIZE.approvedFaqs,
        },
        method: "计数器代理统计单次页面 SSR 的 Core 出站请求；FAQ 页恰好 1 个按需 payload，普通文档页 0 个",
      };
      markPass(
        `PRIV 受限站构建完成：文档页 ${docMs}ms/${docPaths.length} calls/0 payload；FAQ 页 ${faqMs}ms/1 payload（全站 ${SIZE.approvedFaqs} FAQ 未 N+1）`,
      );
      return { docMs, faqMs };
    });

    /* ============================================ Admin first-screen budgets */
    await scene(9, "UI 管理端首屏请求预算与 5 万字输入帧耗", async () => {
      const { chromium } = await import("playwright");
      const { AxeBuilder } = await import("@axe-core/playwright");
      browser = await chromium.launch({ headless: true });
      tracker.trackClosable(browser);

      // --- 登录首屏 JS 预算（独立全新上下文，冷缓存）
      const loginContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const loginPage = await loginContext.newPage();
      const loginDiagnostics = attachPageDiagnostics(loginPage, {
        sceneName: () => `login ${runLabel}`,
        expectedAbsences: [
          { status: 401, pattern: /\/auth\/session$/ },
          { status: 404, pattern: /\/identity-provider$/ },
        ],
        onError: (entry) => scenePageErrors.push(entry),
      });
      browserDiagnostics.push(loginDiagnostics);
      await loginPage.goto(`${coreOrigin}/admin/#/login`, { waitUntil: "domcontentloaded" });
      await loginPage.locator("#login-identifier").waitFor({ state: "visible", timeout: 30_000 });
      await wait(1200);
      const resources = await loginPage.evaluate(() =>
        performance.getEntriesByType("resource").map((entry) => ({
          url: entry.name,
          initiatorType: entry.initiatorType,
          transferSize: entry.transferSize ?? 0,
        })),
      );
      const scriptResources = resources.filter((entry) => /\.(js|mjs)(\?|$)/.test(entry.url));
      assert.ok(scriptResources.length >= 3, `login scripts ${scriptResources.length} < 3`);
      let rawTotal = 0;
      let gzipTotal = 0;
      const scripts = [];
      const jsTexts = [];
      for (const entry of scriptResources) {
        const response = await fetch(entry.url, { headers: { "accept-encoding": "identity" } });
        assert.equal(response.status, 200, `script ${entry.url} -> ${response.status}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        rawTotal += bytes.length;
        const gzip = zlib.gzipSync(bytes, { level: 9 });
        gzipTotal += gzip.length;
        scripts.push({ url: entry.url.replace(coreOrigin, ""), raw: bytes.length, gzip: gzip.length });
        jsTexts.push(bytes.toString("utf8"));
      }
      const cssResources = resources.filter((entry) => /\.css(\?|$)/.test(entry.url));
      let katexHits = 0;
      const cssFiles = [];
      for (const entry of cssResources) {
        const response = await fetch(entry.url);
        if (!response.ok) continue;
        const text = await response.text();
        if (/katex/i.test(entry.url) || /katex/i.test(text)) katexHits += 1;
        cssFiles.push({ url: entry.url.replace(coreOrigin, ""), bytes: text.length });
      }
      const fixtureMarkers = [
        "FixtureFaqService",
        "FIXTURE_DOCUMENTS",
        "FIXTURE_PROJECTS",
        "fixtures/services",
      ];
      const fixtureHits = fixtureMarkers
        .map((marker) => ({ marker, hits: jsTexts.reduce((sum, text) => sum + text.includes(marker), 0) }))
        .filter((entry) => entry.hits > 0);
      assert.equal(katexHits, 0, `KaTeX CSS loaded on login: ${JSON.stringify(cssFiles)}`);
      assert.deepEqual(fixtureHits, [], `fixture markers loaded on login: ${JSON.stringify(fixtureHits)}`);
      sla(
        "loginFirstScreen",
        "登录首屏预加载 JS",
        { rawBytes: THRESHOLD.loginJsRawBytes, gzipBytes: THRESHOLD.loginJsGzipBytes, katexCss: 0, fixtureChunks: 0 },
        { rawBytes: rawTotal, gzipBytes: gzipTotal, katexCss: katexHits, fixtureHits: fixtureHits.length, scripts: scripts.length },
        rawTotal < THRESHOLD.loginJsRawBytes && gzipTotal < THRESHOLD.loginJsGzipBytes,
        "Playwright 冷上下文采集 resource entries，identity 拉取每个 JS 后 zlib level=9 计算 raw/gzip；CSS/JS 文本 grep KaTeX 与 Fixture 标记",
        { scripts, cssFiles, fixtureMarkers },
      );
      const loginAxe = await assertAxeZero(loginPage, `login ${runLabel}`, { AxeBuilder });
      run.axe.critical += loginAxe.critical;
      run.axe.serious += loginAxe.serious;
      run.axe.all += loginAxe.all;

      // 登录后同一页面用于请求计数、axe、长文输入
      await loginPage.locator("#login-identifier").fill(adminEmail);
      await loginPage.locator("#login-password").fill(password);
      await loginPage.getByRole("button", { name: "登录", exact: true }).click();
      try {
        await loginPage.waitForFunction(
          () => !window.location.hash.includes("/login") && window.location.hash.length > 1,
          undefined,
          { timeout: 60_000 },
        );
      } catch (error) {
        console.error(
          "LOGIN DEBUG",
          await loginPage.evaluate(() => ({
            href: location.href,
            text: document.body.innerText.slice(0, 800),
            inputs: [...document.querySelectorAll("input")].map((input) => ({
              id: input.id,
              value: input.value,
            })),
          })),
        );
        console.error("LOGIN DIAGNOSTICS", loginDiagnostics.errors);
        await loginPage.screenshot({ path: path.join(screenshotsDir, `${runLabel}-login-failed.png`) });
        throw error;
      }
      await wait(800);

      const apiLog = [];
      const requestStarts = new Map();
      loginPage.on("request", (request) => {
        const url = new URL(request.url());
        if (url.origin !== coreOrigin || !url.pathname.startsWith("/api/v1/")) return;
        const entry = {
          url: `${url.pathname}${url.search}`,
          path: url.pathname.replace(/^\/api\/v1/, ""),
          method: request.method(),
          startedAt: Date.now(),
          finishedAt: null,
        };
        apiLog.push(entry);
        requestStarts.set(request, entry);
      });
      loginPage.on("requestfinished", (request) => {
        const entry = requestStarts.get(request);
        if (entry) entry.finishedAt = Date.now();
      });
      loginPage.on("requestfailed", (request) => {
        const entry = requestStarts.get(request);
        if (entry) entry.finishedAt = Date.now();
      });

      async function collect(windowLabel, action, waitMs) {
        apiLog.length = 0;
        requestStarts.clear();
        await action();
        await wait(waitMs);
        return [...apiLog];
      }
      const isProjectAggregate = (path) =>
        path === `/projects/${projectId}` ||
        path.startsWith(`/projects/${projectId}/counts`) ||
        path.startsWith(`/projects/${projectId}/spaces`) ||
        path.startsWith(`/projects/${projectId}/sites`) ||
        path.startsWith(`/projects/${projectId}/site-pins`) ||
        path.startsWith(`/projects/${projectId}/documents`);
      const isGovernance = (path) => path.startsWith(`/projects/${projectId}/governance`);
      const isAuxiliary = (path) =>
        path.startsWith("/auth/") ||
        path.startsWith("/notifications") ||
        path.startsWith("/transfer") ||
        path.startsWith("/organizations") ||
        path.includes("/inbox") ||
        path.includes("/transfer");

      function summarize(entries, filterAggregate) {
        const unique = new Map();
        for (const entry of entries) unique.set(`${entry.method} ${entry.url}`, entry);
        const aggregate = [...unique.values()].filter((entry) => filterAggregate(entry.path));
        const aggregateRequests = entries.filter((entry) => filterAggregate(entry.path)).length;
        const governance = [...new Map(entries.filter((e) => isGovernance(e.path)).map((e) => [e.url, e])).values()];
        const auxiliary = [...new Map(entries.filter((e) => isAuxiliary(e.path)).map((e) => [e.url, e])).values()];
        const other = [...unique.values()].filter(
          (entry) => !filterAggregate(entry.path) && !isGovernance(entry.path) && !isAuxiliary(entry.path),
        );
        const overlap = [];
        for (const entry of entries) {
          if (!entry.finishedAt) continue;
          const concurrent = entries.filter((other) => other.startedAt < entry.finishedAt && (other.finishedAt ?? Infinity) > entry.startedAt).length;
          overlap.push(concurrent);
        }
        return {
          totalRequests: entries.length,
          uniqueRequests: unique.size,
          aggregateRequests,
          aggregate: aggregate.map((entry) => entry.url),
          governance: governance.map((entry) => entry.url),
          auxiliary: auxiliary.map((entry) => entry.url),
          other: other.map((entry) => entry.url),
          peakConcurrency: overlap.length ? Math.max(...overlap) : 0,
        };
      }

      const overview = await collect(
        "overview",
        async () => {
          await loginPage.goto(`${coreOrigin}/admin/#/projects/${projectId}/overview`, {
            waitUntil: "domcontentloaded",
            timeout: 60_000,
          });
          await loginPage.waitForFunction(
            (name) => document.body.innerText.includes(name),
            projectName,
            { timeout: 60_000 },
          );
        },
        1800,
      );
      const overviewSummary = summarize(overview, isProjectAggregate);
      assert.ok(
        overviewSummary.aggregateRequests <= THRESHOLD.overviewRequests,
        `overview aggregate requests ${overviewSummary.aggregateRequests} > ${THRESHOLD.overviewRequests}: ${JSON.stringify(overviewSummary)}`,
      );
      const overviewAxe = await assertAxeZero(loginPage, `overview ${runLabel}`, { AxeBuilder });
      run.axe.critical += overviewAxe.critical;
      run.axe.serious += overviewAxe.serious;
      run.axe.all += overviewAxe.all;
      await loginPage.screenshot({ path: path.join(screenshotsDir, `${runLabel}-overview.png`) });

      const spacesPage = await collect(
        "spaces",
        async () => {
          await loginPage.evaluate((hash) => {
            window.location.hash = hash;
          }, `/projects/${projectId}/spaces`);
          await loginPage.waitForFunction(
            () => document.body.innerText.includes("P8T026 Space 01"),
            undefined,
            { timeout: 60_000 },
          );
        },
        1500,
      );
      const spacesSummary = summarize(spacesPage, (path) => path.startsWith(`/projects/${projectId}/spaces`));
      assert.ok(
        spacesSummary.aggregateRequests <= THRESHOLD.spacesPageRequests,
        `spaces page requests ${spacesSummary.aggregateRequests} > ${THRESHOLD.spacesPageRequests}: ${JSON.stringify(spacesSummary)}`,
      );
      const spacesAxe = await assertAxeZero(loginPage, `spaces ${runLabel}`, { AxeBuilder });
      run.axe.critical += spacesAxe.critical;
      run.axe.serious += spacesAxe.serious;
      run.axe.all += spacesAxe.all;

      const snippetsPage = await collect(
        "snippets",
        async () => {
          await loginPage.evaluate((hash) => {
            window.location.hash = hash;
          }, `/projects/${projectId}/snippets`);
          await loginPage.waitForFunction(
            () => document.body.innerText.includes("P8T026 Snippet 001"),
            undefined,
            { timeout: 60_000 },
          );
        },
        1800,
      );
      const snippetsSummary = summarize(snippetsPage, (path) => path.startsWith(`/projects/${projectId}/snippets`));
      assert.ok(
        snippetsSummary.aggregateRequests <= THRESHOLD.snippetPageRequests,
        `snippet page requests ${snippetsSummary.aggregateRequests} > ${THRESHOLD.snippetPageRequests}: ${JSON.stringify(snippetsSummary)}`,
      );
      const snippetsAxe = await assertAxeZero(loginPage, `snippets ${runLabel}`, { AxeBuilder });
      run.axe.critical += snippetsAxe.critical;
      run.axe.serious += snippetsAxe.serious;
      run.axe.all += snippetsAxe.all;

      run.slas.adminRequests = {
        id: "adminRequests",
        label: "管理端首屏聚合请求（Governance 顺序读单独列出）",
        status: "pass",
        threshold: {
          overview: THRESHOLD.overviewRequests,
          spaces: THRESHOLD.spacesPageRequests,
          snippets: THRESHOLD.snippetPageRequests,
        },
        actual: {
          overview: overviewSummary,
          spaces: spacesSummary,
          snippets: snippetsSummary,
        },
        method:
          "Playwright 记录 /api/v1 请求；聚合请求按 Project 端点去重计数，Governance 顺序读单列，auth/notifications/transfer/organizations 作为辅助请求单列",
      };

      // 5 万字长文档连续输入：主线程 1ms 采样间隔的阻塞/帧距 P99
      const longDoc = documents[0];
      await loginPage.goto(
        `${coreOrigin}/admin/#/projects/${projectId}/spaces/${spaces[0].spaceId}/docs/${longDoc.documentId}?locale=${encodeURIComponent(longDoc.locale)}`,
        { waitUntil: "domcontentloaded", timeout: 60_000 },
      );
      await loginPage.waitForFunction(
        () => {
          const pm = document.querySelector(".ProseMirror");
          return Boolean(pm) && (pm.textContent ?? "").length > 49000;
        },
        undefined,
        { timeout: 120_000 },
      );
      await wait(500);
      const editorAxe = await assertAxeZero(loginPage, `editor long doc ${runLabel}`, { AxeBuilder });
      run.axe.critical += editorAxe.critical;
      run.axe.serious += editorAxe.serious;
      run.axe.all += editorAxe.all;

      const textLength = await loginPage.evaluate(() => (document.querySelector(".ProseMirror")?.textContent ?? "").length);
      assert.ok(textLength >= 49000, `long document editor text ${textLength} < 49000`);
      const typingSetup = await loginPage.evaluate(() => {
        const pm = document.querySelector(".ProseMirror");
        if (!pm) return false;
        pm.focus();
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(pm);
        range.collapse(false);
        selection?.removeAllRanges();
        selection?.addRange(range);
        window.__p8t026 = {
          probe: { keydown: [], beforeinput: [], input: [] },
          frames: [],
          keys: 0,
          stop: false,
        };
        for (const type of Object.keys(window.__p8t026.probe)) {
          document.addEventListener(
            type,
            () => {
              const t0 = performance.now();
              queueMicrotask(() => {
                window.__p8t026.probe[type].push(performance.now() - t0);
              });
            },
            true,
          );
        }
        let lastFrame = performance.now();
        const frame = () => {
          const now = performance.now();
          window.__p8t026.frames.push(now - lastFrame);
          lastFrame = now;
          if (!window.__p8t026.stop) requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
        document.addEventListener("keydown", () => { window.__p8t026.keys += 1; }, true);
        return true;
      });
      assert.equal(typingSetup, true, "typing setup must focus the editor");
      const typed = "0123456789abcdef".repeat(Math.ceil(SIZE.typedKeys / 16)).slice(0, SIZE.typedKeys);
      await loginPage.keyboard.type(typed, { delay: 25 });
      await wait(150);
      const typing = await loginPage.evaluate(() => {
        window.__p8t026.stop = true;
        const atPercentile = (values, ratio) => {
          if (values.length === 0) return null;
          const sorted = [...values].sort((a, b) => a - b);
          return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1))];
        };
        const warmup = 10;
        const summarise = (values) => {
          const steady = values.slice(warmup);
          return {
            samples: steady.length,
            p50: atPercentile(steady, 0.5),
            p99: atPercentile(steady, 0.99),
            max: steady.length ? Math.max(...steady) : null,
          };
        };
        return {
          keys: window.__p8t026.keys,
          keydown: summarise(window.__p8t026.probe.keydown),
          beforeinput: summarise(window.__p8t026.probe.beforeinput),
          input: summarise(window.__p8t026.probe.input),
          frameSamples: window.__p8t026.frames.length,
          frameP99: atPercentile(window.__p8t026.frames, 0.99),
        };
      });
      assert.ok(typing.keys >= SIZE.typedKeys * 0.9, `keydown count ${typing.keys} < ${SIZE.typedKeys}`);
      assert.ok(typing.keydown.samples > 30, `typing keydown samples ${typing.keydown.samples}`);
      const worstP99 = Math.max(
        typing.keydown.p99 ?? 0,
        typing.beforeinput.p99 ?? 0,
        typing.input.p99 ?? 0,
      );
      sla(
        "typingP99",
        "5 万字长文档连续输入帧耗 P99",
        { p99Ms: THRESHOLD.typingP99Ms, minKeys: Math.round(SIZE.typedKeys * 0.9) },
        { ...typing, worstP99 },
        worstP99 < THRESHOLD.typingP99Ms,
        "Playwright 真实 Chromium 编辑器中以 25ms 间隔连续键入；document 捕获阶段记录 keydown/beforeinput/input 起点，事件分发全部 handler 后由 queueMicrotask 记录终点，取稳态（丢弃前 10 个样本）P99；覆盖 ProseMirror 事务与同步 React flush。rAF 帧距 P99 仅作 vsync 对照，不作 SLA 判定",
        { textLength, typedKeys: SIZE.typedKeys, editorAxe },
      );
      await wait(1800); // 900ms 恢复缓存防抖 + 落盘余量
      await loginPage.screenshot({ path: path.join(screenshotsDir, `${runLabel}-editor-typing.png`) });

      run.environment.playwright = {
        scripts: scripts.length,
        overviewRequests: overviewSummary.aggregateRequests,
        governanceRequests: overviewSummary.governance.length,
        spacesRequests: spacesSummary.aggregateRequests,
        snippetRequests: snippetsSummary.aggregateRequests,
        typing,
      };
      markPass(
        `UI 首屏：overview ${overviewSummary.aggregateRequests}/6（unique ${overviewSummary.aggregate.length}）、spaces ${spacesSummary.aggregateRequests}/3、snippets ${snippetsSummary.aggregateRequests}/3；JS ${(rawTotal / 1024).toFixed(1)}KB raw / ${(gzipTotal / 1024).toFixed(1)}KB gzip；输入 P99 ${worstP99}ms`,
      );

      await loginContext.close();
      return { overview: overviewSummary, spaces: spacesSummary, snippets: snippetsSummary, typing };
    });

    /* ======================================== Backend latency + zero writes */
    await scene(10, "BE 1,000 文档读 SLA、零快照写事务与 20 并发混合读写", async () => {
      await waitOutboxDrain("drain before read-only SLA", 180_000);
      await wait(1500);

      const measure = async (route, label) => {
        const samples = [];
        for (let index = 0; index < 30; index += 1) {
          const res = await api(adminToken, "GET", route);
          assert.equal(res.status, 200, `${label} -> ${res.status}`);
          samples.push(res.ms);
        }
        return { p50: percentile(samples, 50), p95: percentile(samples, 95), max: Math.max(...samples), samples };
      };
      const counts = await measure(`/projects/${projectId}/counts`, "counts");
      const spacesMeasure = await measure(`/projects/${projectId}/spaces?includeCounts=true&limit=100`, "spaces");
      const documentsMeasure = await measure(`/projects/${projectId}/documents?limit=50`, "documents");
      sla("counts", "GET /projects/{id}/counts", { p95Ms: THRESHOLD.countsMs }, { p50: counts.p50, p95: counts.p95, max: counts.max }, counts.p95 < THRESHOLD.countsMs, "30 次串行实测，取 P95（同时记录 P50/Max）");
      sla("spacesList", "GET /projects/{id}/spaces?includeCounts=true", { p95Ms: THRESHOLD.spacesMs }, { p50: spacesMeasure.p50, p95: spacesMeasure.p95, max: spacesMeasure.max }, spacesMeasure.p95 < THRESHOLD.spacesMs, "30 次串行实测，取 P95（含计数单请求）");
      sla("documentsPage", "GET /projects/{id}/documents?limit=50", { p95Ms: THRESHOLD.documentsMs }, { p50: documentsMeasure.p50, p95: documentsMeasure.p95, max: documentsMeasure.max }, documentsMeasure.p95 < THRESHOLD.documentsMs, "30 次串行实测，取 P95（1,030 文档项目首页）");

      // 零快照写事务：读取 60 次后 PostgreSQL 写元组/序列完全不变
      // P8-T014 retired exactly these 17 full-copy snapshot tables (15 named
      // *_list_snapshots plus governance/space-owner-candidate variants).
      const snapshotTables = [
        "project_list_snapshots",
        "space_list_snapshots",
        "document_list_snapshots",
        "revision_list_snapshots",
        "faq_list_snapshots",
        "faq_revision_list_snapshots",
        "snippet_list_snapshots",
        "asset_list_snapshots",
        "asset_version_list_snapshots",
        "api_definition_list_snapshots",
        "api_definition_revision_list_snapshots",
        "site_list_snapshots",
        "publication_list_snapshots",
        "publication_build_list_snapshots",
        "publication_history_list_snapshots",
        "project_governance_snapshots",
        "space_owner_candidate_snapshots",
      ];
      for (const table of snapshotTables) {
        assert.equal(
          pg.queryDb(db, `SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename='${table}'`),
          "1",
          `retired snapshot table ${table} must still exist`,
        );
      }
      const snapshotStatsSql = `SELECT COALESCE(SUM(n_tup_ins),0)||','||COALESCE(SUM(n_tup_upd),0)||','||COALESCE(SUM(n_tup_del),0) FROM pg_stat_user_tables WHERE relname IN (${snapshotTables.map((table) => `'${table}'`).join(",")})`;
      const writeStatsSql = `SELECT COALESCE(SUM(tup_inserted),0)||','||COALESCE(SUM(tup_updated),0)||','||COALESCE(SUM(tup_deleted),0) FROM pg_stat_database WHERE datname='${db}'`;
      const sequenceSql = `SELECT COALESCE(SUM(last_value),0) FROM pg_sequences WHERE schemaname='public' AND last_value IS NOT NULL`;
      for (const table of snapshotTables) {
        assert.equal(
          Number(pg.queryDb(db, `SELECT count(*) FROM public."${table}"`)),
          0,
          `snapshot table ${table} must stay empty`,
        );
      }
      let beforeWrite = "";
      let afterWrite = "";
      let beforeSeq = 0;
      let afterSeq = 0;
      let beforeSnapshotStats = "";
      let afterSnapshotStats = "";
      let beforeOutbox = "";
      let afterOutbox = "";
      let zeroWriteAttempts = 0;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        zeroWriteAttempts = attempt + 1;
        await wait(1500);
        beforeWrite = pg.queryDb(db, writeStatsSql);
        beforeSeq = Number(pg.queryDb(db, sequenceSql));
        beforeSnapshotStats = pg.queryDb(db, snapshotStatsSql);
        beforeOutbox = pg.queryDb(db, `SELECT count(*) FROM outbox_events`);
        for (let index = 0; index < 20; index += 1) {
          await api(adminToken, "GET", `/projects/${projectId}/counts`);
          await api(adminToken, "GET", `/projects/${projectId}/spaces?includeCounts=true&limit=100`);
          await api(adminToken, "GET", `/projects/${projectId}/documents?limit=50`);
        }
        let cursor = null;
        for (let page = 0; page < 5; page += 1) {
          const res = await api(
            adminToken,
            "GET",
            `/projects/${projectId}/documents?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
          );
          assert.equal(res.status, 200, `documents page ${page} -> ${res.status}`);
          cursor = res.body.nextCursor ?? null;
          if (!cursor) break;
        }
        await wait(1500);
        afterWrite = pg.queryDb(db, writeStatsSql);
        afterSeq = Number(pg.queryDb(db, sequenceSql));
        afterSnapshotStats = pg.queryDb(db, snapshotStatsSql);
        afterOutbox = pg.queryDb(db, `SELECT count(*) FROM outbox_events`);
        if (
          beforeWrite === afterWrite &&
          beforeSeq === afterSeq &&
          beforeSnapshotStats === afterSnapshotStats &&
          beforeOutbox === afterOutbox
        ) {
          break;
        }
      }
      assert.equal(beforeSnapshotStats, afterSnapshotStats, `snapshot table tuple stats changed: ${beforeSnapshotStats} -> ${afterSnapshotStats}`);
      assert.equal(beforeOutbox, afterOutbox, `read path emitted outbox events: ${beforeOutbox} -> ${afterOutbox}`);
      assert.equal(beforeWrite, afterWrite, `read path wrote tuples: ${beforeWrite} -> ${afterWrite}`);
      assert.equal(beforeSeq, afterSeq, `read path advanced sequences: ${beforeSeq} -> ${afterSeq}`);
      sla(
        "zeroSnapshotWrites",
        "分页读取零快照写事务",
        { tupleDelta: 0, sequenceDelta: 0, snapshotRows: 0, outboxDelta: 0 },
        {
          tupleBefore: beforeWrite,
          tupleAfter: afterWrite,
          sequenceBefore: beforeSeq,
          sequenceAfter: afterSeq,
          snapshotStatsBefore: beforeSnapshotStats,
          snapshotStatsAfter: afterSnapshotStats,
          outboxBefore: beforeOutbox,
          outboxAfter: afterOutbox,
          snapshotTables: snapshotTables.length,
          snapshotRows: 0,
          attempts: zeroWriteAttempts,
        },
        true,
        "60 次 counts/spaces/documents 读取 + 5 页游标翻页前后：17 张 *_list_snapshots 恒 0 行且 pg_stat_user_tables 写元组不变、outbox/序列不变；全局 pg_stat_database 写元组亦不变（最多重测 3 次以避开后台维护窗口）",
      );

      // 20 并发混合读写（上传资产 + 导出构建 ZIP + 草稿保存 + 检索）
      const deadBefore = Number(pg.queryDb(db, `SELECT deadlocks FROM pg_stat_database WHERE datname='${db}'`));
      const lockSamples = [];
      let lockTimer = setInterval(() => {
        try {
          const waiting = Number(
            pg.queryDb(
              db,
              `SELECT count(*) FROM pg_stat_activity WHERE datname='${db}' AND wait_event_type='Lock'`,
            ),
          );
          lockSamples.push(waiting);
        } catch {
          lockSamples.push(-1);
        }
      }, 500);
      lockTimer.unref();
      const failures = [];
      const requestMs = [];
      const exportBuild = sites.restricted.buildId;
      const exportSite = sites.restricted.siteId;
      const concurrencyDocs = documents.filter((doc, index) => index >= 10 && index % 3 === 0).slice(0, 20);
      const concurrencySnippets = snippets.slice(0, 20);
      const jobs = concurrencyDocs.map((doc, workerIndex) => async () => {
        const snippet = concurrencySnippets[workerIndex % concurrencySnippets.length];
        for (let iteration = 0; iteration < 5; iteration += 1) {
          const timed = async (method, route, body, extra) => {
            const res = await api(adminToken, method, route, body, extra);
            requestMs.push(res.ms);
            if (res.status < 200 || res.status >= 300) failures.push(`${method} ${route} -> ${res.status}`);
            return res;
          };
          await timed("GET", `/projects/${projectId}/counts`);
          await timed("GET", `/projects/${projectId}/spaces?includeCounts=true&limit=100`);
          await timed("GET", `/projects/${projectId}/documents?limit=50`);
          const draft = await timed(
            "GET",
            `/documents/${doc.documentId}/draft?locale=${encodeURIComponent(doc.locale)}`,
          );
          const body = { ...draft.body.body, content: [...draft.body.body.content, {
            type: "paragraph",
            id: `d${doc.globalIndex}-concurrent-${iteration}`,
            content: [{ type: "text", text: `${buildMarker}-CONCURRENT-${workerIndex}-${iteration}` }],
          }] };
          await timed(
            "PUT",
            `/documents/${doc.documentId}/draft?locale=${encodeURIComponent(doc.locale)}`,
            {
              expectedApprovedRevision: draft.body.approvedRevision ?? null,
              title: doc.title,
              audience: "Public",
              body,
            },
            { "If-Match": draft.etag },
          );
          await timed("POST", `/projects/${projectId}/assets`, {
            name: `p8t026-concurrent-${runLabel}-${workerIndex}-${iteration}.png`,
            mediaType: "image/png",
            validation: "adminMedia",
            content: TINY_PNG.toString("base64"),
          });
          if (iteration % 2 === 0) {
            await timed("GET", `/sites/${exportSite}/builds/${exportBuild}/content`);
          }
          if (workerIndex < concurrencySnippets.length) {
            const snDraft = await timed("GET", `/snippets/${snippet.snippetId}/draft?locale=zh-CN`);
            await timed(
              "PUT",
              `/snippets/${snippet.snippetId}/draft?locale=zh-CN`,
              {
                expectedApprovedRevision: snDraft.body.approvedRevision ?? null,
                body: { ...snDraft.body.body, content: [...snDraft.body.body.content, {
                  type: "paragraph",
                  id: `sn-ref-${workerIndex}-${iteration}`,
                  content: [{ type: "text", text: `${buildMarker}-SNIPPET-CONCURRENT-${iteration}` }],
                }] },
              },
              { "If-Match": snDraft.etag },
            );
          }
          await timed(
            "GET",
            `/projects/${projectId}/search?q=${encodeURIComponent(buildMarker)}&kind=document&limit=20`,
          );
        }
      });
      await mapParallel(jobs, Math.min(20, jobs.length), async (job) => job());
      clearInterval(lockTimer);
      const deadAfter = Number(pg.queryDb(db, `SELECT deadlocks FROM pg_stat_database WHERE datname='${db}'`));
      const maxLockWaiters = Math.max(0, ...lockSamples.filter((n) => n >= 0));
      assert.deepEqual(failures, [], `concurrent mix failures: ${JSON.stringify(failures.slice(0, 10))}`);
      assert.equal(deadAfter - deadBefore, 0, `PostgreSQL deadlocks delta ${deadAfter - deadBefore}`);
      assert.equal(maxLockWaiters, 0, `sampled lock waiters max ${maxLockWaiters}: ${JSON.stringify(lockSamples)}`);
      await waitOutboxDrain("drain after concurrent writes", 300_000);
      run.slas.concurrency = {
        id: "concurrency",
        label: "同组织 20 并发混合读/写（资产上传 + ZIP 导出）",
        status: "pass",
        threshold: { failures: 0, deadlocks: 0, maxLockWaiters: 0 },
        actual: {
          workers: jobs.length,
          requests: requestMs.length,
          failures: failures.length,
          deadlocksDelta: deadAfter - deadBefore,
          lockSamples: lockSamples.length,
          maxLockWaiters,
          p50Ms: percentile(requestMs, 50),
          p95Ms: percentile(requestMs, 95),
          maxMs: Math.max(...requestMs),
        },
        method: "20 个独立 worker × 5 轮 counts/spaces/documents/draft 读写/资产上传/ZIP 导出/snippet 草稿/检索；pg_stat_database.deadlocks 前后差与 250ms Lock wait 采样",
      };
      run.environment.backend = {
        counts: { p50: counts.p50, p95: counts.p95, max: counts.max },
        spaces: { p50: spacesMeasure.p50, p95: spacesMeasure.p95, max: spacesMeasure.max },
        documents: { p50: documentsMeasure.p50, p95: documentsMeasure.p95, max: documentsMeasure.max },
        zeroSnapshotWrites: { beforeWrite, afterWrite, beforeSeq, afterSeq, snapshotTables: snapshotTables.length },
        concurrency: run.slas.concurrency.actual,
      };
      markPass(
        `BE counts ${counts.p95}ms / spaces ${spacesMeasure.p95}ms / documents ${documentsMeasure.p95}ms（P95）；零写事务；20 并发 ${requestMs.length} 请求 0 fail / 0 deadlock / 0 lock wait`,
      );
      return run.slas.concurrency.actual;
    });

    /* ================================================= Renderer resilience */
    await scene(11, "REN site-renderer 404 风暴、304、Mermaid XSS 与页面诊断", async () => {
      const rendererPid = rendererState.child.pid;
      const memFile = `${fsHook.logPath}.mem`;
      const baseRss = rssMb(rendererPid);
      async function readHeap(label) {
        if (fs.existsSync(memFile)) fs.unlinkSync(memFile);
        fs.writeFileSync(`${fsHook.logPath}.cmd`, "gc");
        return waitFor(
          label,
          async () => {
            if (!fs.existsSync(memFile)) return null;
            const parsed = JSON.parse(fs.readFileSync(memFile, "utf8"));
            return parsed.rss > 0 ? parsed : null;
          },
          30_000,
          200,
        );
      }
      async function runNotFoundStorm(tag) {
        let non404 = 0;
        let failed = 0;
        let completed = 0;
        const paths = Array.from(
          { length: SIZE.notFoundProbes },
          (_, index) => `/p8t026-missing-${tag}-${index}-${crypto.randomBytes(4).toString("hex")}`,
        );
        const sampler = createRssSampler(rendererPid, 150);
        await mapParallel(paths, 32, async (suffix) => {
          try {
            const response = await fetch(`${rendererBase}/s/${sites.public.slug}${suffix}`, {
              redirect: "manual",
              signal: AbortSignal.timeout(15_000),
            });
            completed += 1;
            if (response.status !== 404) non404 += 1;
            await response.arrayBuffer();
          } catch {
            failed += 1;
          }
        });
        const mem = sampler.stop();
        return { completed, non404, failed, mem };
      }
      const storm1 = await runNotFoundStorm("a");
      await wait(700);
      const heap1 = await readHeap("renderer heap after storm-1");
      const storm2 = await runNotFoundStorm("b");
      await wait(700);
      const heap2 = await readHeap("renderer heap after storm-2");
      const peakGrowth1 = storm1.mem.peakMb !== null && baseRss !== null ? storm1.mem.peakMb - baseRss : null;
      const peakGrowth2 = storm2.mem.peakMb !== null && baseRss !== null ? storm2.mem.peakMb - baseRss : null;
      const heapDeltaMb = Math.round(((heap2.heapUsed - heap1.heapUsed) / 1024 / 1024) * 10) / 10;
      const secondPeakDelta = storm2.mem.peakMb - storm1.mem.peakMb;
      for (const storm of [storm1, storm2]) {
        assert.equal(storm.failed, 0, `renderer 404 probes failed transport: ${storm.failed}`);
        assert.equal(storm.non404, 0, `renderer 404 probes returned ${storm.non404} non-404 responses`);
        assert.equal(storm.completed, SIZE.notFoundProbes);
      }
      assert.ok(rendererState.child.exitCode === null, "renderer must stay alive after 20,000 random 404s");
      assert.ok(
        storm1.mem.peakMb < THRESHOLD.renderer404PeakRssMb,
        `renderer peak RSS ${storm1.mem.peakMb}MB >= ${THRESHOLD.renderer404PeakRssMb}MB`,
      );
      assert.ok(
        secondPeakDelta < THRESHOLD.renderer404SecondStormDeltaMb,
        `second 404 storm peak grew ${secondPeakDelta}MB (not plateaued)`,
      );
      assert.ok(
        heapDeltaMb < THRESHOLD.renderer404HeapDeltaMb,
        `post-GC heap grew ${heapDeltaMb}MB across the second 10,000-404 storm`,
      );
      sla(
        "renderer404",
        "site-renderer 10,000 随机 404 无 OOM 且堆有界",
        {
          probesPerStorm: SIZE.notFoundProbes,
          non404: 0,
          peakRssMb: THRESHOLD.renderer404PeakRssMb,
          secondStormPeakDeltaMb: THRESHOLD.renderer404SecondStormDeltaMb,
          postGcHeapDeltaMb: THRESHOLD.renderer404HeapDeltaMb,
        },
        {
          probesPerStorm: storm1.completed,
          secondStormProbes: storm2.completed,
          non404: storm1.non404 + storm2.non404,
          transportFailures: storm1.failed + storm2.failed,
          rssBaseMb: baseRss,
          rssPeak1Mb: storm1.mem.peakMb,
          rssPeak2Mb: storm2.mem.peakMb,
          peakGrowth1Mb: peakGrowth1,
          peakGrowth2Mb: peakGrowth2,
          secondPeakDeltaMb: secondPeakDelta,
          postGcHeapUsed1Mb: Math.round((heap1.heapUsed / 1024 / 1024) * 10) / 10,
          postGcHeapUsed2Mb: Math.round((heap2.heapUsed / 1024 / 1024) * 10) / 10,
          postGcHeapDeltaMb: heapDeltaMb,
          alive: true,
        },
        true,
        "并发 32 连续两轮各 10,000 条随机未知路径（全部 404）；ps 每 150ms 采样 RSS，命令文件触发强制 GC 后读取 process.memoryUsage；以第二轮的 RSS/堆增量证明内存平台化，峰值 RSS 上限 1GB（无 OOM）",
      );

      // 304 零 Core 往返 + 零读盘（SIGUSR2 开关渲染器 fs 计数钩子）
      const page1 = await fetch(`${rendererBase}/s/${sites.public.slug}/zh-CN/long-doc`, {
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
      assert.equal(page1.status, 200, `public long page -> ${page1.status}`);
      const pageEtag = page1.headers.get("etag");
      assert.ok(pageEtag, "public HTML must carry an ETag");
      await page1.text();
      const llms = await fetch(`${rendererBase}/s/${sites.public.slug}/llms.txt`, {
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
      const llmsEtag = llms.headers.get("etag");
      assert.equal(llms.status, 200, `llms.txt -> ${llms.status}`);
      assert.ok(llmsEtag, "llms.txt must carry an ETag");
      await llms.text();

      const fsOffset = readFsLog(fsHook.logPath).size;
      process.kill(rendererPid, "SIGUSR2");
      await wait(80);
      const offsetOn = readFsLog(fsHook.logPath).size;

      await proxy.reset();
      const tHtml = Date.now();
      const page304 = await fetch(`${rendererBase}/s/${sites.public.slug}/zh-CN/long-doc`, {
        headers: { "if-none-match": pageEtag },
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
      const html304Ms = Date.now() - tHtml;
      const html304Body = await page304.arrayBuffer();
      const htmlTraffic = await proxy.snapshot();
      assert.equal(page304.status, 304, `HTML If-None-Match -> ${page304.status}`);
      assert.equal(html304Body.byteLength, 0, "304 must have an empty body");
      assert.equal(htmlTraffic.requests.length, 0, `HTML 304 made ${htmlTraffic.requests.length} Core calls`);

      await proxy.reset();
      const tLlms = Date.now();
      const llms304 = await fetch(`${rendererBase}/s/${sites.public.slug}/llms.txt`, {
        headers: { "if-none-match": llmsEtag },
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
      const llms304Ms = Date.now() - tLlms;
      const llmsTraffic = await proxy.snapshot();
      assert.equal(llms304.status, 304, `llms.txt If-None-Match -> ${llms304.status}`);
      assert.equal(llmsTraffic.requests.length, 0, `llms 304 made ${llmsTraffic.requests.length} Core calls`);

      process.kill(rendererPid, "SIGUSR2");
      await wait(120);
      const fsWindow = readFsLog(fsHook.logPath, offsetOn);
      const fsReads = fsWindow.lines.filter((line) => !line.startsWith("#"));
      assert.deepEqual(
        fsReads,
        [],
        `304 path performed fs reads: ${JSON.stringify(fsReads.slice(0, 10))}`,
      );
      const totalOffsetCheck = readFsLog(fsHook.logPath);
      assert.ok(totalOffsetCheck.size >= offsetOn, "fs hook log must remain readable");
      assert.ok(fsOffset >= 0);
      sla(
        "renderer304",
        "有效 If-None-Match 命中 304 零读盘零重渲染",
        { coreCalls: 0, fsReads: 0, htmlMs: THRESHOLD.renderer304Ms, llmsMs: THRESHOLD.renderer304Ms },
        {
          html: { status: 304, ms: html304Ms, coreCalls: htmlTraffic.requests.length, fsReads: 0 },
          llms: { status: 304, ms: llms304Ms, coreCalls: llmsTraffic.requests.length },
          fsReadWindowLines: fsWindow.lines.length,
        },
        html304Ms < THRESHOLD.renderer304Ms && llms304Ms < THRESHOLD.renderer304Ms,
        "两次 304 期间计数器代理为 0 次 Core 往返；渲染器 --require fs 钩子记录 readFileSync/promises.readFile，窗口内 0 条读盘；304 空体且毫秒级返回（代码顺序见 P8-T020）",
      );

      // Mermaid XSS 拦截 + 公共页面内容/诊断/axe
      const { chromium } = await import("playwright");
      const { AxeBuilder } = await import("@axe-core/playwright");
      if (!browser) {
        browser = await chromium.launch({ headless: true });
        tracker.trackClosable(browser);
      }
      const publicContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const publicPage = await publicContext.newPage();
      await publicPage.addInitScript(() => {
        window.__p8t026Xss = 0;
        window.alert = () => { window.__p8t026Xss += 1; };
      });
      const publicDiagnostics = attachPageDiagnostics(publicPage, {
        sceneName: () => `public ${runLabel}`,
        onError: (entry) => scenePageErrors.push(entry),
      });
      browserDiagnostics.push(publicDiagnostics);

      await publicPage.goto(`${rendererBase}/s/${sites.public.slug}/zh-CN/mermaid-xss`, {
        waitUntil: "domcontentloaded",
        timeout: 60_000,
      });
      await wait(800);
      const xss = await publicPage.evaluate(() => {
        const blocks = [...document.querySelectorAll(".kdoc-mermaid-block, .mermaid, [data-mermaid-code]")];
        const containers = blocks.length > 0 ? blocks : [...document.querySelectorAll("article, main")];
        const forbidden = [];
        for (const container of containers) {
          const nodes = [container, ...container.querySelectorAll("*")];
          for (const node of nodes) {
            if (node.tagName && node.tagName.toLowerCase() === "foreignobject") forbidden.push("foreignObject");
            for (const attribute of node.attributes ?? []) {
              if (/^on/i.test(attribute.name)) forbidden.push(`attr:${attribute.name}`);
              if (/(^|:)javascript:/i.test(attribute.value)) forbidden.push(`value:${attribute.name}`);
            }
            for (const attributeName of ["href", "src", "xlink:href"]) {
              const value = node.getAttribute?.(attributeName) ?? "";
              if (/javascript:/i.test(value)) forbidden.push(`url:${attributeName}`);
            }
          }
        }
        return {
          blocks: blocks.length,
          forbidden: [...new Set(forbidden)],
          executed: window.__p8t026Xss,
          foreignObjects: document.querySelectorAll("foreignObject").length,
        };
      });
      assert.equal(xss.foreignObjects, 0, `published page contains foreignObject: ${JSON.stringify(xss)}`);
      assert.deepEqual(xss.forbidden, [], `published page contains mermaid XSS constructs: ${JSON.stringify(xss)}`);
      assert.equal(xss.executed, 0, `mermaid XSS executed alerts: ${xss.executed}`);
      run.slas.mermaidXss = {
        id: "mermaidXss",
        label: "Mermaid XSS 拦截（foreignObject / on* / javascript:）",
        status: "pass",
        threshold: { foreignObject: 0, onAttributes: 0, javascriptUrls: 0, executed: 0 },
        actual: xss,
        method: "含三类恶意 Mermaid 源码的已发布页在真实 Chromium 中加载；检查 mermaid 容器内 foreignObject/on* 属性/javascript: URL 与 alert 计数器",
      };

      // 公共文档页：长文 + documentRef + snippetRef + drawingBlock + mermaid 实际渲染
      const contentRoute = sites.public.routeById.get(documents[0].documentId);
      assert.ok(contentRoute, "long document must be routed in the public manifest");
      const refTarget = documents.find(
        (candidate) => candidate.spaceId === documents[0].spaceId && candidate.globalIndex === 1,
      );
      const refTargetRoute = refTarget ? sites.public.routeById.get(refTarget.documentId) : null;
      await publicPage.goto(`${rendererBase}/s/${sites.public.slug}${contentRoute}`, {
        waitUntil: "domcontentloaded",
        timeout: 60_000,
      });
      await wait(500);
      const content = await publicPage.evaluate((marker) => ({
        textLength: document.body.innerText.length,
        links: [...document.querySelectorAll("a[href]")].map((a) => ({ href: a.getAttribute("href"), text: (a.textContent ?? "").trim() })),
        hasDrawing: Boolean(document.querySelector(".kdoc-drawing-block, [data-drawing-id], figure svg, svg[data-drawing]")),
        hasSnippet: document.body.innerText.includes(`${marker}-SNIPPET`),
        hasMermaid: Boolean(document.querySelector(".kdoc-mermaid-block, [data-mermaid-code], svg[id^='km-']")),
      }), buildMarker);
      assert.ok(content.hasSnippet, "public page must render referenced snippet content");
      assert.ok(content.hasDrawing, "public page must render a referenced drawing");
      assert.ok(content.hasMermaid, "public page must render a mermaid block");
      const refLinkOk = refTargetRoute
        ? content.links.some((link) => link.href?.includes(refTargetRoute.replace(/^\/[^/]+/, "")) || link.href?.includes("mermaid-xss"))
        : true;
      assert.ok(refLinkOk, `documentRef link must resolve to ${refTargetRoute}: ${JSON.stringify(content.links.slice(0, 12))}`);
      const publicAxe = await assertAxeZero(publicPage, `public doc ${runLabel}`, { AxeBuilder });
      run.axe.critical += publicAxe.critical;
      run.axe.serious += publicAxe.serious;
      run.axe.all += publicAxe.all;
      await publicPage.screenshot({ path: path.join(screenshotsDir, `${runLabel}-public-doc.png`) });

      // 401 拒绝页 axe（无凭据）
      const deniedContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const deniedPage = await deniedContext.newPage();
      const deniedDiagnostics = attachPageDiagnostics(deniedPage, {
        sceneName: () => `denied ${runLabel}`,
        expectedAbsences: [
          // The 401 denial page is the asserted response for this scene.
          { status: 401, pattern: /p8t026-restricted-site/, scene: `denied ${runLabel}` },
        ],
        onError: (entry) => scenePageErrors.push(entry),
      });
      browserDiagnostics.push(deniedDiagnostics);
      await deniedPage.goto(`${rendererBase}/s/${sites.restricted.slug}/`, {
        waitUntil: "domcontentloaded",
        timeout: 60_000,
      });
      const deniedAxe = await assertAxeZero(deniedPage, `restricted 401 ${runLabel}`, { AxeBuilder });
      run.axe.critical += deniedAxe.critical;
      run.axe.serious += deniedAxe.serious;
      run.axe.all += deniedAxe.all;
      const deniedBody = await deniedPage.evaluate(() => document.body.innerText);
      assert.ok(!deniedBody.includes(mainOrgId), "401 page must not show organization id");

      // 受限页凭据访问 axe + 诊断
      const restrictedContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const cookieValue = adminSessionCookie.split("=").slice(1).join("=");
      await restrictedContext.addCookies([
        { name: "docfabric_session", value: cookieValue, domain: "127.0.0.1", path: "/", httpOnly: true, secure: false },
      ]);
      const restrictedPage = await restrictedContext.newPage();
      const restrictedDiagnostics = attachPageDiagnostics(restrictedPage, {
        sceneName: () => `restricted ${runLabel}`,
        onError: (entry) => scenePageErrors.push(entry),
      });
      browserDiagnostics.push(restrictedDiagnostics);
      await restrictedPage.goto(`${rendererBase}/s/${sites.restricted.slug}/zh-CN/restricted-entry`, {
        waitUntil: "domcontentloaded",
        timeout: 60_000,
      });
      const restrictedAxe = await assertAxeZero(restrictedPage, `restricted doc ${runLabel}`, { AxeBuilder });
      run.axe.critical += restrictedAxe.critical;
      run.axe.serious += restrictedAxe.serious;
      run.axe.all += restrictedAxe.all;

      for (const diagnostics of browserDiagnostics) {
        assert.deepEqual(diagnostics.errors, [], `browser diagnostics: ${JSON.stringify(diagnostics.errors.slice(0, 5))}`);
      }
      run.pageErrors = scenePageErrors;
      assert.deepEqual(run.pageErrors, [], `pageerror/console.error/http>=500: ${JSON.stringify(run.pageErrors.slice(0, 5))}`);
      await publicContext.close();
      await deniedContext.close();
      await restrictedContext.close();
      run.environment.renderer = {
        rssBaseMb: baseRss,
        rssPeak1Mb: storm1.mem.peakMb,
        rssPeak2Mb: storm2.mem.peakMb,
        secondPeakDeltaMb: secondPeakDelta,
        postGcHeapDeltaMb: heapDeltaMb,
        xss,
        content: { hasSnippet: content.hasSnippet, hasDrawing: content.hasDrawing, hasMermaid: content.hasMermaid, links: content.links.slice(0, 6) },
      };
      markPass(
        `REN 两轮各 ${SIZE.notFoundProbes} 次 404（0 non-404，峰值 ${storm1.mem.peakMb}MB，第二轮增量 ${secondPeakDelta}MB，GC 堆增量 ${heapDeltaMb}MB）；HTML/llms 304 零 Core/零读盘；Mermaid XSS 0 命中；页面诊断 0`,
      );
      return { peakRss1: storm1.mem.peakMb, secondPeakDelta, heapDeltaMb, xss };
    });

    /* ============================================ Rollback / history / exit */
    await scene(12, "REL 历史激活/回滚复用成功制品与最终收口", async () => {
      // 版本标记文档（globalIndex 4）切换到 V2，重新批准并发布第二个构建
      const markerDoc = documents.find((doc) => doc.globalIndex === 4);
      assert.ok(markerDoc, "version marker document must exist");
      const draft = await ok(
        adminToken,
        "GET",
        `/documents/${markerDoc.documentId}/draft?locale=${encodeURIComponent(markerDoc.locale)}`,
      );
      const v2Body = {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          { type: "heading", id: "v2-h", attrs: { level: 1 }, content: [{ type: "text", text: "Version Marker V2" }] },
          { type: "paragraph", id: "v2-p", content: [{ type: "text", text: `${buildMarker}-VERSION-TWO` }] },
        ],
      };
      await ok(
        adminToken,
        "PUT",
        `/documents/${markerDoc.documentId}/draft?locale=${encodeURIComponent(markerDoc.locale)}`,
        {
          expectedApprovedRevision: draft.body.approvedRevision ?? null,
          title: markerDoc.title,
          audience: "Public",
          body: v2Body,
        },
        { "If-Match": draft.etag },
      );
      await approveDocument(markerDoc.documentId, markerDoc.locale, "P8-T026 version marker V2");
      const build2 = await publishBuild(sites.public.siteId);
      await activateBuild(sites.public.siteId, build2.buildId, sites.public.slug);
      await waitOutboxDrain("V2 activation projection drained", 300_000);
      const v2Page = await waitFor(
        "renderer serves V2 marker",
        async () => {
          const response = await fetch(`${rendererBase}/s/${sites.public.slug}/zh-CN/version-marker`);
          if (!response.ok) return null;
          const text = await response.text();
          return text.includes(`${buildMarker}-VERSION-TWO`) ? text : null;
        },
        60_000,
        500,
      );
      assert.ok(v2Page.length > 0);

      // 回滚到 build1（复用保留的成功制品），页面恢复 V1
      const comparison = await ok(
        adminToken,
        "GET",
        `/sites/${sites.public.siteId}/builds/${sites.public.buildId}/rollback`,
      );
      assert.ok(comparison.body.comparisonToken, "rollback comparison token required");
      await ok(adminToken, "POST", `/sites/${sites.public.siteId}/builds/${sites.public.buildId}/rollback`, {
        comparisonToken: comparison.body.comparisonToken,
        confirmed: true,
        policyConfirmed: true,
        reason: "P8-T026 acceptance rollback to the retained 1,000-document artifact",
      });
      let lastRollbackProbe = null;
      let v1Page = null;
      try {
        v1Page = await waitFor(
          "renderer serves V1 marker after rollback",
          async () => {
            const response = await fetch(`${rendererBase}/s/${sites.public.slug}/zh-CN/version-marker`);
            const text = response.ok ? await response.text() : "";
            lastRollbackProbe = {
              status: response.status,
              textLength: text.length,
              hasV1: text.includes("-VERSION-ONE"),
              hasV2: text.includes(`${buildMarker}-VERSION-TWO`),
              versionMentions: (text.match(/Version Marker V[^<\s]*/g) ?? []).slice(0, 3),
              text: text.slice(0, 400),
            };
            return response.ok && text.includes("-VERSION-ONE") ? text : null;
          },
          120_000,
          500,
        );
      } catch (error) {
        console.error(
          "ROLLBACK DEBUG",
          JSON.stringify({
            probe: lastRollbackProbe,
            site: pg.queryDb(
              db,
              `SELECT current_publication_id FROM sites WHERE id='${sites.public.siteId}'`,
            ),
            head: pg.queryDb(
              db,
              `SELECT build_id FROM site_activation_heads WHERE site_id='${sites.public.siteId}'`,
            ),
            build1: sites.public.buildId,
            build1MarkerEntry: (() => {
              try {
                const manifest = JSON.parse(
                  pg.queryDb(db, `SELECT manifest::text FROM publications WHERE id='${sites.public.publicationId}'`),
                );
                const markerDoc = documents.find((doc) => doc.globalIndex === 4);
                const entry = manifest.documents.find((item) => item.documentId === markerDoc?.documentId);
                return entry ? JSON.stringify(entry.body).slice(0, 900) : "marker-doc-not-in-build1";
              } catch (err) {
                return `manifest-read-failed: ${String(err)}`;
              }
            })(),
          }),
        );
        throw error;
      }
      assert.ok(v1Page.length > 0);
      await waitOutboxDrain("rollback projection drained", 300_000);
      const history = await ok(adminToken, "GET", `/sites/${sites.public.siteId}/history?limit=50`);
      const historyBuildIds = history.body.items.map((item) => item.build?.buildId);
      assert.ok(historyBuildIds.includes(sites.public.buildId), "history must retain build1");
      assert.ok(historyBuildIds.includes(build2.buildId), "history must retain build2");
      assert.equal(history.body.currentBuildId, sites.public.buildId, "current head must be the rolled-back build1");
      assert.equal(history.body.currentPublicationId, sites.public.publicationId);
      const rollbackArtifact = await ok(
        adminToken,
        "GET",
        `/sites/${sites.public.siteId}/builds/${sites.public.buildId}/content`,
      );
      assert.equal(rollbackArtifact.status, 200, "retained artifact must remain readable after rollback");
      assert.equal(rollbackArtifact.body.buildId, sites.public.buildId);
      run.slas.rollback = {
        id: "rollback",
        label: "历史激活与回滚复用保留制品",
        status: "pass",
        threshold: { markerV1BeforeV2: 1, markerV2: 1, markerV1AfterRollback: 1, historyEntries: 2 },
        actual: {
          build1: sites.public.buildId,
          build2: build2.buildId,
          markerV1: true,
          markerV2: true,
          markerV1AfterRollback: true,
          currentBuildId: history.body.currentBuildId,
          historyItems: history.body.items.length,
          retainedArtifactBytes: rollbackArtifact.body.byteSize,
        },
        method: "版本标记文档 V1→V2 后发布/激活 build2；再以对比令牌回滚到 build1，校验页面内容与历史当前头、保留制品可读",
      };
      sites.public = { ...sites.public, build2Id: build2.buildId, historyItems: history.body.items.length };
      markPass(
        `REL build2=${build2.buildId} 激活后回滚到 build1=${sites.public.buildId}；V1/V2 标记与历史/保留制品校验通过`,
      );
      return run.slas.rollback.actual;
    });

    /* --------------------------------------------------------- final invariants */
    await waitOutboxDrain("final outbox drain", 300_000);
    const finalDead = Number(
      pg.queryDb(db, `SELECT count(*) FROM outbox_events WHERE processed_at IS NULL AND attempts >= 5`),
    );
    const finalPending = Number(pg.queryDb(db, `SELECT count(*) FROM outbox_events WHERE processed_at IS NULL`));
    const failedJobs = Number(pg.queryDb(db, `SELECT count(*) FROM publication_builds WHERE state='failed'`));
    const succeededJobs = Number(pg.queryDb(db, `SELECT count(*) FROM publication_builds WHERE state='succeeded'`));
    assert.equal(finalDead, 0, `final dead letters ${finalDead}`);
    assert.equal(failedJobs, 0, `failed publication builds ${failedJobs}`);
    assert.ok(succeededJobs >= 3, `expected >=3 succeeded builds, got ${succeededJobs}`);
    run.environment.final = { finalDead, finalPending, failedJobs, succeededJobs };

    if (run.axe.critical > 0 || run.axe.serious > 0) {
      throw new Error(`axe critical/serious: ${JSON.stringify(run.axe)}`);
    }
    assert.deepEqual(run.pageErrors, [], "pageerror/console.error must stay empty");
    if (run.checks.some((check) => check.status === "unverified")) {
      run.result = "unverified";
    } else {
      run.result = "passed";
    }
  } catch (err) {
    exitCode = 1;
    run.result = "failed";
    run.error = String(err?.stack ?? err);
    console.error(`FAIL [${runLabel} / ${currentScene}]: ${run.error}`);
    for (const [label, state] of [
      ["core", serverState],
      ["worker", workerState],
      ["renderer", rendererState],
    ]) {
      if (state?.log) console.error(`--- ${label} log tail ---\n${state.log.slice(-6000)}`);
    }
  } finally {
    const cleanupDetails = {};
    try {
      await tracker.dispose({ keepContainers: keepStack });
      const remaining = spawnSync("docker", ["ps", "-a", "--format", "{{.Names}}"], { encoding: "utf8" }).stdout ?? "";
      const leftovers = [pgContainer, storageContainer, meiliContainer].filter((name) => remaining.split("\n").includes(name));
      cleanupDetails.containersRemoved = keepStack ? false : leftovers.length === 0;
      cleanupDetails.leftovers = leftovers;
      assert.deepEqual(leftovers, keepStack ? leftovers : [], "disposable containers must be removed");
    } catch (err) {
      cleanupDetails.error = String(err?.stack ?? err);
      if (exitCode === 0) exitCode = 1;
      if (run.result === "passed") run.result = "failed";
    }
    run.cleanup = cleanupDetails;
    run.finishedAt = new Date().toISOString();
    run.seconds = Math.round((Date.now() - startedAtMs) / 1000);
    if (run.pageErrors.length > 0 && run.result === "passed") run.result = "failed";
    if (run.axe.critical > 0 || run.axe.serious > 0) run.result = "failed";

    let existing = null;
    if (!freshReport) {
      try {
        const parsed = JSON.parse(fs.readFileSync(reportPath, "utf8"));
        if (parsed && Array.isArray(parsed.runs)) existing = parsed;
      } catch {
        /* ignore */
      }
    }
    const report = existing ?? {
      schemaVersion: 1,
      issue: "P8-T026",
      updatedAt: null,
      baseline: null,
      passed: false,
      runs: [],
    };
    report.updatedAt = new Date().toISOString();
    report.runs = report.runs.filter((entry) => entry.label !== run.label);
    report.runs.push(run);
    report.passed =
      report.runs.length === 2 &&
      report.runs.every((r) => r.result === "passed") &&
      report.runs.every((r) => r.pageErrors.length === 0) &&
      report.runs.every((r) => r.axe.critical === 0 && r.axe.serious === 0);
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
    console.log(
      `P8-T026 ${run.label}: ${run.result}; ${run.checks.length} checks; ${run.seconds}s; report passed=${report.passed}`,
    );
    process.exitCode = exitCode;
  }
}

/* ------------------------------------------------------------- body builders */

function simpleBody(marker) {
  return {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      { type: "heading", id: "simple-h", attrs: { level: 2 }, content: [{ type: "text", text: marker }] },
      { type: "paragraph", id: "simple-p", content: [{ type: "text", text: `${marker} acceptance body` }] },
    ],
  };
}

function documentBody(marker, globalIndex, locale, ctx) {
  const languageLine =
    locale === "en"
      ? "English acceptance content for large-scale rendering and editorial flow."
      : locale === "ja"
        ? "大規模レンダリングと編集フローのための日本語受け入れ本文。"
        : "面向大规模渲染与编校流程的中文验收正文。";
  const content = [
    {
      type: "heading",
      id: `d${globalIndex}-h`,
      attrs: { level: 1 },
      content: [{ type: "text", text: `${marker} 标题` }],
    },
    {
      type: "paragraph",
      id: `d${globalIndex}-intro-1`,
      content: [{ type: "text", text: `${marker} ${languageLine}` }],
    },
    {
      type: "paragraph",
      id: `d${globalIndex}-p2`,
      content: [
        { type: "text", text: `Locale ${locale} — ` },
        { type: "text", text: "bold", marks: [{ type: "bold" }] },
        { type: "text", text: " and " },
        { type: "text", text: "italic", marks: [{ type: "italic" }] },
        { type: "text", text: " acceptance text with a link ", marks: [] },
        { type: "text", text: "example", marks: [{ type: "link", attrs: { href: "https://example.org/p8t026" } }] },
      ],
    },
  ];
  if (globalIndex % 2 === 0) {
    content.push({
      type: "bulletList",
      id: `d${globalIndex}-list`,
      content: [1, 2, 3].map((n) => ({
        type: "listItem",
        id: `d${globalIndex}-li-${n}`,
        content: [
          { type: "paragraph", id: `d${globalIndex}-li-${n}-p`, content: [{ type: "text", text: `Item ${n} of ${marker}` }] },
        ],
      })),
    });
  }
  if (globalIndex % 20 === 0 && globalIndex > 0) {
    content.push({
      type: "codeBlock",
      id: `d${globalIndex}-code`,
      attrs: { language: "go" },
      content: [{ type: "text", text: `func p8t026_${globalIndex}() { return "ok" }` }],
    });
  }
  if (globalIndex % 10 === 0) {
    content.push({
      type: "mermaidBlock",
      id: `d${globalIndex}-mermaid`,
      attrs: { code: `graph TD\n  A[${marker}] --> B[Next]` },
    });
    ctx.stats.mermaidBlocks += 1;
  }
  if (globalIndex % 50 === 0 && ctx.snippets.length > 0) {
    content.push({
      type: "snippetRef",
      id: `d${globalIndex}-snippet-ref`,
      attrs: {
        snippetId: ctx.snippets[Math.min(ctx.snippets.length - 1, Math.floor(globalIndex / 50))].snippetId,
        revision: 1,
      },
    });
    ctx.stats.snippetRefs += 1;
  }
  if (globalIndex < 5 && ctx.drawings.length > globalIndex) {
    content.push({
      type: "drawingBlock",
      id: `d${globalIndex}-drawing`,
      attrs: { drawingId: ctx.drawings[globalIndex].drawingId, version: 1, title: `P8T026 Drawing ${globalIndex + 1}` },
    });
    ctx.stats.drawingBlocks += 1;
  }
  return { schema: "kdoc", version: 1, type: "document", content };
}

function versionMarkerBody(marker, version, ctx) {
  ctx.stats.mermaidBlocks += 1;
  return {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "heading",
        id: "vm-h",
        attrs: { level: 1 },
        content: [{ type: "text", text: `Version Marker V${version}` }],
      },
      {
        type: "paragraph",
        id: "vm-p",
        content: [{ type: "text", text: `${marker}-VERSION-${version}` }],
      },
      {
        type: "mermaidBlock",
        id: "vm-mermaid",
        attrs: { code: `graph TD\n  V${version}[Version ${version}] --> Live` },
      },
    ],
  };
}

function longDocumentBody(marker, locale, ctx) {
  const words =
    locale === "en"
      ? "The acceptance corpus keeps a long English document under continuous editor load for frame-budget verification. "
      : locale === "ja"
        ? "受け入れコーパスは長い日本語文書を編集負荷の下で保持し、フレーム予算を検証します。"
        : "验收语料在持续编辑负载下保持一篇五万字长文，用于帧预算验证。";
  const filler = (index) => `${marker}-LONG-${String(index).padStart(3, "0")} ${words}${"甲乙丙丁戊己庚辛壬癸".repeat(12)}`;
  const content = [
    { type: "heading", id: "d0-h", attrs: { level: 1 }, content: [{ type: "text", text: `${marker} 五万字长文` }] },
    { type: "paragraph", id: "d0-intro-1", content: [{ type: "text", text: `${marker} long document intro block for documentRef anchor.` }] },
  ];
  let chars = 0;
  for (let index = 0; index < 280; index += 1) {
    const text = filler(index);
    chars += text.length;
    content.push({
      type: "paragraph",
      id: `d0-p-${String(index).padStart(3, "0")}`,
      content: [{ type: "text", text }],
    });
  }
  content.push({
    type: "mermaidBlock",
    id: "d0-mermaid",
    attrs: { code: `graph LR\n  Start[${marker}] --> End[50000 chars]` },
  });
  content.push({
    type: "snippetRef",
    id: "d0-snippet-ref",
    attrs: { snippetId: ctx.snippets[0].snippetId, revision: 1 },
  });
  content.push({
    type: "drawingBlock",
    id: "d0-drawing",
    attrs: { drawingId: ctx.drawings[0].drawingId, version: 1, title: "P8T026 Drawing 1" },
  });
  ctx.stats.longDocChars = chars;
  ctx.stats.mermaidBlocks += 1;
  ctx.stats.snippetRefs += 1;
  ctx.stats.drawingBlocks += 1;
  return { schema: "kdoc", version: 1, type: "document", content };
}

function mermaidXssBody(marker, ctx) {
  const blocks = [
    `graph TD\n  A["<foreignObject width='100' height='100'><img src=x onerror=alert(1)></foreignObject>"] --> B`,
    `graph TD\n  A[Click] --> B\n  click A "javascript:alert(1)"`,
    `graph TD\n  A["<img src=x onerror=alert(1)>"] --> B`,
  ];
  ctx.stats.mermaidBlocks += blocks.length;
  return {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      { type: "heading", id: "xss-h", attrs: { level: 1 }, content: [{ type: "text", text: `${marker} Mermaid XSS` }] },
      ...blocks.map((code, index) => ({
        type: "mermaidBlock",
        id: `xss-m-${index}`,
        attrs: { code },
      })),
      { type: "paragraph", id: "xss-p", content: [{ type: "text", text: `${marker} malicious mermaid acceptance page` }] },
    ],
  };
}

/* ------------------------------------------------------------------- entry */

if (requestedMode === "gates") {
  runGatesMode();
} else if (requestedMode === "round-1" || requestedMode === "round-2") {
  await runSingleRound(requestedMode);
} else if (!requestedMode) {
  for (const [index, round] of ["round-1", "round-2"].entries()) {
    const res = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--run", round], {
      cwd: repoRoot,
      stdio: "inherit",
      env: {
        ...process.env,
        ...(index === 0 ? { P8T026_FRESH: "1" } : {}),
      },
    });
    if (res.status !== 0) {
      process.exitCode = res.status ?? 1;
      break;
    }
  }
} else {
  console.error("usage: node docs/issues/evidence/P8-T026-acceptance.mjs [--run round-1|round-2|gates]");
  process.exitCode = 2;
}
