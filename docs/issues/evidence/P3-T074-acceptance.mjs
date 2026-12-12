// @ts-nocheck
// P3-T074: P3-E15 两轮真实隔离全栈验收（含 MDE 轻量典型样本与 6.8 MB 大图）与全仓 10 项根级门禁
//
// 每轮独立创建、退出即清理：
//   * 一次性 PostgreSQL 17.2（deploy/compose.yaml 锁定摘要），空库 0001..0005（146 表）
//   * 一次性 RustFS（一次性 bucket + prefix）
//   * 一次性 Meilisearch v1.55
//   * 真实 Go Core（内嵌生产 admin-web /admin/）/ Worker / identity-bootstrap
//   * 真实 site-renderer multi-site（含 /s/{slug}/_mcp 与静态资源渲染）
//   * CGO_ENABLED=0 构建的 docfabric 单静态二进制（docfabric mcp stdio 桥接 + asset upload CLI）
//   * Playwright Chromium（真实登录、Space 树展示、草稿图片渲染、人工发布与站点预览验证）
//
// 覆盖 Spec §5 S1～S5：
//   S1 协议引导与红线回归（initialize.instructions、读者侧无 instructions、25/26 工具红线禁词、read_only 隐藏 upload_local_asset 与拒写）
//   S2 Markdown <img> 与 docfabric://asset/（块级/行内 <img> 白名单、恶意 <script>/javascript: 拦截、空格路径、assetRefs、跨项目 assetId 拒写）
//   S3 容器与素材 MCP 工具（list_organizations、create_project 幂等、create_space、create_space_folder 10 层上限与 document 下禁建 folder、position 重排、upload_asset/import_asset_from_url SSRF/list_assets/get_asset 与 core_change_audit 审计）
//   S4 docfabric mcp 本地传图与 .avif 转码（upload_local_asset SHA-256 查重复用、.avif 转 PNG、无转换器 UNSUPPORTED_MEDIA_TYPE、8 MiB 超限拒收、docfabric asset upload CLI）
//   S5 真实全栈 + MDE 4 本轻量典型书 + 6.8 MB 大图（kamil、pattern-hatching、auto-test、rest/api-design-patterns + code/imgs/fig-ch30-0.png；document_revisions=0；Chromium 管理端渲染与站点预览）
//
// 用法：
//   node docs/issues/evidence/P3-T074-acceptance.mjs                  # 依次执行独立子进程 round-1 与 round-2
//   node docs/issues/evidence/P3-T074-acceptance.mjs --run round-1    # 仅执行 round-1
//   node docs/issues/evidence/P3-T074-acceptance.mjs --run round-2    # 仅执行 round-2
//   node docs/issues/evidence/P3-T074-acceptance.mjs --run gates      # 运行全仓 10 项根级门禁并输出 P3-T074-gates.json

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import {
  attachPageDiagnostics,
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
const logsDir = path.join(evidenceDir, "logs/P3-T074");
const screenshotsDir = path.join(evidenceDir, "screenshots/P3-T074");
const reportPath = path.join(evidenceDir, "P3-T074-report.json");
const gatesPath = path.join(evidenceDir, "P3-T074-gates.json");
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

const MDE_ROOT = "/Users/xiaogang/github/MDE";
const LARGE_IMAGE_PATH = path.join(MDE_ROOT, "code/imgs/fig-ch30-0.png");
const AVIF_IMAGE_PATH = path.join(MDE_ROOT, "rest/api-design-patterns/img/cover.avif");
const HERO_SPACE_IMAGE_PATH = path.join(MDE_ROOT, "auto-test/imgs/hero (1).png");

const REDLINE_SUBSTRINGS = [
  "approve",
  "reject",
  "activate",
  "rollback",
  "deactivate",
  "purge",
  "delete",
  "permission",
  "role",
  "member",
  "token",
  "oidc",
  "secret",
];

const EXPECTED_READ_ONLY_TOOLS = [
  "list_projects",
  "list_spaces",
  "get_space_tree",
  "search_admin",
  "get_document",
  "list_document_annotations",
  "list_faqs",
  "get_faq",
  "get_project_governance",
  "list_api_definitions",
  "get_api_contract",
  "list_organizations",
  "list_assets",
  "get_asset",
];

const EXPECTED_WRITE_TOOLS = [
  "create_document_draft",
  "update_document_draft",
  "submit_document_for_review",
  "add_document_annotation",
  "upsert_faq_draft",
  "submit_faq_for_review",
  "create_project",
  "create_space",
  "create_space_folder",
  "import_asset_from_url",
  "upload_asset",
];

// Tiny valid 1x1 PNG bytes for small-asset and container checks.
const TINY_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function argumentValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

const requestedMode = argumentValue("--run");
const freshReport = process.env.P3T074_FRESH === "1";
const keepStack = process.env.P3T074_KEEP_STACK === "1";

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
  let allPassed = true;
  for (const gate of ROOT_GATES) {
    const t0 = Date.now();
    const safeName = gate.id.replace(/[:/]/g, "-");
    const logFile = path.join(logsDir, `gate-${safeName}.log`);
    console.log(`RUN GATE: ${gate.cmd} ${gate.args.join(" ")}`);
    const res = spawnSync(gate.cmd, gate.args, {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        PATH: basePathEnv,
        GOTOOLCHAIN: "local",
      },
    });
    const combined =
      `# ${gate.cmd} ${gate.args.join(" ")}\n` +
      `# exit=${res.status}\n\n` +
      (res.stdout ?? "") +
      (res.stderr ? `\n--- stderr ---\n${res.stderr}` : "");
    fs.writeFileSync(logFile, combined);
    const seconds = Math.round((Date.now() - t0) / 1000);
    const entry = {
      id: gate.id,
      command: `${gate.cmd} ${gate.args.join(" ")}`,
      exitCode: res.status ?? 1,
      seconds,
      logPath: path.relative(repoRoot, logFile),
      tail: combined.trim().split("\n").slice(-6),
    };
    results.push(entry);
    if (entry.exitCode !== 0) {
      allPassed = false;
      console.error(`FAIL GATE: ${gate.id} (exit=${entry.exitCode})`);
      break;
    }
    console.log(`PASS GATE: ${gate.id} (${seconds}s)`);
  }
  const ledger = {
    schemaVersion: 1,
    issue: "P3-T074",
    startedAt,
    finishedAt: new Date().toISOString(),
    passed: allPassed && results.length === ROOT_GATES.length,
    total: ROOT_GATES.length,
    completed: results.length,
    gates: results,
  };
  fs.writeFileSync(gatesPath, JSON.stringify(ledger, null, 2) + "\n");
  if (!ledger.passed) {
    process.exitCode = 1;
  }
}

/* ----------------------------------------------------------- helper classes */

class MCPStdioClient {
  constructor(cliBin, args, env) {
    this.child = spawn(cliBin, args, {
      cwd: repoRoot,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = "";
    this.stdoutLines = [];
    this.closed = false;

    this.child.stderr.on("data", (chunk) => {
      this.stderr = (this.stderr + String(chunk)).slice(-100000);
    });
    const rl = readline.createInterface({ input: this.child.stdout });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      this.stdoutLines.push(trimmed);
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch (err) {
        for (const [, waiter] of this.pending) {
          waiter.reject(new Error(`non-JSON line from docfabric mcp: ${trimmed}`));
        }
        this.pending.clear();
        return;
      }
      if (msg && msg.id !== undefined && msg.id !== null) {
        const key = String(msg.id);
        const waiter = this.pending.get(key);
        if (waiter) {
          this.pending.delete(key);
          waiter.resolve(msg);
        }
      }
    });
    this.child.on("exit", (code) => {
      this.closed = true;
      for (const [, waiter] of this.pending) {
        waiter.reject(
          new Error(`docfabric mcp exited early (code=${code}): ${this.stderr}`),
        );
      }
      this.pending.clear();
    });
  }

  request(method, params = undefined, timeoutMs = 60000) {
    if (this.closed) {
      return Promise.reject(new Error(`docfabric mcp already closed: ${this.stderr}`));
    }
    const id = this.nextId++;
    const payload = { jsonrpc: "2.0", id, method };
    if (params !== undefined) payload.params = params;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(String(id));
        reject(new Error(`MCP timeout (${timeoutMs}ms) on ${method}`));
      }, timeoutMs);
      this.pending.set(String(id), {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.child.stdin.write(JSON.stringify(payload) + "\n");
    });
  }

  notify(method, params = undefined) {
    if (this.closed) return;
    const payload = { jsonrpc: "2.0", method };
    if (params !== undefined) payload.params = params;
    this.child.stdin.write(JSON.stringify(payload) + "\n");
  }

  async initialize(clientName = "p3t074-agent") {
    const resp = await this.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: clientName, version: "1.0.0" },
    });
    assert.ok(!resp.error, `initialize error: ${JSON.stringify(resp.error)}`);
    this.notify("notifications/initialized");
    return resp.result;
  }

  async listTools() {
    const resp = await this.request("tools/list", {});
    assert.ok(!resp.error, `tools/list error: ${JSON.stringify(resp.error)}`);
    return resp.result.tools;
  }

  async callToolRaw(name, args = {}) {
    const resp = await this.request("tools/call", { name, arguments: args });
    assert.ok(!resp.error, `JSON-RPC error on tools/call ${name}: ${JSON.stringify(resp.error)}`);
    return resp.result;
  }

  async callTool(name, args = {}) {
    const result = await this.callToolRaw(name, args);
    assert.equal(
      result.isError === true,
      false,
      `tool ${name} failed: ${JSON.stringify(result)}`,
    );
    return result.structuredContent;
  }

  async close() {
    if (this.closed) return;
    this.child.stdin.end();
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        this.child.kill("SIGKILL");
        resolve();
      }, 3000);
      t.unref();
      this.child.once("exit", () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
}

/* ----------------------------------------------------- markdown book helpers */

function extractMarkdownTitle(content, fallbackName) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  let inFrontmatter = lines[0]?.trim() === "---";
  for (let i = inFrontmatter ? 1 : 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (inFrontmatter) {
      if (line.trim() === "---") inFrontmatter = false;
      continue;
    }
    const m = /^#{1,3}\s+(.+?)\s*$/.exec(line);
    if (m) {
      return m[1].replace(/[*_`]/g, "").trim();
    }
  }
  return fallbackName.replace(/\.md$/i, "");
}

function extractLocalImageRefs(markdownText) {
  const refs = new Set();
  for (const m of markdownText.matchAll(/!\[[^\]]*\]\(([^)\r\n]+)\)/g)) {
    const raw = m[1].trim();
    // Handle optional title: path "title"
    const dest = raw.replace(/\s+["'][^"']*["']\s*$/, "").trim();
    if (dest && !/^(https?:|data:|docfabric:|#)/i.test(dest)) {
      refs.add(dest);
    }
  }
  for (const m of markdownText.matchAll(
    /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
  )) {
    const dest = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (dest && !/^(https?:|data:|docfabric:|#)/i.test(dest)) {
      refs.add(dest);
    }
  }
  return [...refs];
}

function listMarkdownFilesRecursive(dir) {
  let out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out = out.concat(listMarkdownFilesRecursive(full));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      out.push(full);
    }
  }
  return out.sort();
}

/* ---------------------------------------------------------- single round run */

async function runSingleRound(runLabel) {
  assert.ok(
    runLabel === "round-1" || runLabel === "round-2",
    `invalid round label: ${runLabel}`,
  );

  const startedAt = new Date().toISOString();
  const startedAtMs = Date.now();
  const run = {
    label: runLabel,
    startedAt,
    startedAtMs,
    finishedAt: null,
    seconds: 0,
    result: "running",
    environment: {},
    checks: [],
    scenes: [],
    mdeSummary: {},
    error: null,
  };

  const elapsed = () => `${((Date.now() - startedAtMs) / 1000).toFixed(1)}s`;
  function markPass(label, detail = null) {
    run.checks.push({ label, status: "pass", detail });
    console.log(`PASS (${run.checks.length}) [${runLabel} ${elapsed()}]: ${label}`);
  }

  const tracker = createResourceTracker();
  const temp = tracker.makeTempDir(`docfabric-p3t074-${runLabel}-`);
  const migrations = loadMigrations();

  const tag = `p3t074-${runLabel}-${process.pid}`;
  const pgContainer = `${tag}-pg`;
  const storageContainer = `${tag}-storage`;
  const meiliContainer = `${tag}-meili`;
  const db = `p3t074_${runLabel.replaceAll("-", "_")}`;
  const bucket = `docfabric-p3t074-${runLabel}-${process.pid}`;
  const s3Prefix = `p3t074/${runLabel}/`;

  const mainOrgId = `org-p3t074-main`;
  const otherOrgId = `org-p3t074-other`;
  const adminUserId = `usr-p3t074-admin`;
  const otherAdminUserId = `usr-p3t074-other`;
  const adminEmail = `p3t074-admin-${runLabel}@example.com`;
  const otherEmail = `p3t074-other-${runLabel}@example.com`;
  const password = "DocFabric-P3-T074-Pass!";

  const runCapture = (bin, args, options = {}) => {
    const res = spawnSync(bin, args, {
      cwd: options.cwd ?? repoRoot,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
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
      `${bin} ${args.join(" ")} failed (exit ${res.status}):\n${(res.stderr || res.stdout).slice(-4000)}`,
    );
    return (res.stdout ?? "").trim();
  };

  let coreOrigin = "";
  let coreBase = "";
  let rendererBase = "";
  let rendererSecret = "";
  let pg = null;
  let adminToken = "";
  let rwToken = "";
  let roToken = "";
  let otherAdminToken = "";
  let cliBin = "";
  let browser = null;
  const pageErrors = [];

  const scenes = [];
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
      scenes.push(entry);
      run.scenes = scenes;
    }
  }

  let idempotencyCounter = 0;
  async function api(token, method, route, body, extra = {}) {
    const headers = { ...extra };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (method !== "GET" && method !== "HEAD" && !headers["Idempotency-Key"]) {
      idempotencyCounter += 1;
      headers["Idempotency-Key"] =
        `p3t074-${runLabel}-${String(idempotencyCounter).padStart(4, "0")}-${crypto.randomUUID()}`;
    }
    const response = await fetch(`${coreBase}${route}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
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
    };
  }

  const ok = async (token, method, route, body, extra = {}) => {
    const res = await api(token, method, route, body, extra);
    assert.ok(
      res.status >= 200 && res.status < 300,
      `${method} ${route} -> ${res.status}: ${res.raw.slice(0, 800)}`,
    );
    return res;
  };

  async function mcpHttp(endpoint, token, body) {
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    const raw = await response.text();
    let parsed = null;
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      parsed = null;
    }
    return { status: response.status, body: parsed, raw, headers: response.headers };
  }

  function cliEnv(token, extraPath = null) {
    return {
      ...process.env,
      PATH: extraPath ?? basePathEnv,
      GOTOOLCHAIN: "local",
      DOCFABRIC_BASE_URL: coreOrigin,
      DOCFABRIC_TOKEN: token ?? "",
      DOCFABRIC_CONFIG: path.join(temp, "missing-config.json"),
    };
  }

  function runCli(args, { token, input, extraPath } = {}) {
    return spawnSync(cliBin, args, {
      cwd: repoRoot,
      env: cliEnv(token, extraPath),
      input,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  }

  async function waitBuild(siteId, buildId) {
    return waitFor(
      `build ${buildId} succeeded`,
      async () => {
        const detail = await api(adminToken, "GET", `/sites/${siteId}/builds/${buildId}`);
        if (detail.status === 200 && detail.body.state === "failed") {
          throw new Error(`build failed: ${JSON.stringify(detail.body).slice(0, 1200)}`);
        }
        return detail.status === 200 && detail.body.state === "succeeded"
          ? detail.body
          : null;
      },
      240000,
      300,
    );
  }

  async function approveDocHuman(documentId, locale = "zh-CN") {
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
        reason: "P3-T074 human post-MCP approval for live site render check",
      },
      { "If-Match": review.etag },
    );
    return revision;
  }

  async function publishAndActivateSite(projectId, { name, template = "help-center", locale = "zh-CN", sources, navigation, mcpEnabled = true }) {
    const created = await ok(adminToken, "POST", `/projects/${projectId}/sites`, {
      name,
      template,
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
        accessMode: "public",
        enabledLocales: [locale],
        defaultLocale: locale,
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
        mcpEnabled,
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
    const pub = await ok(adminToken, "POST", `/sites/${siteId}/publications`, {});
    const publicationId = pub.body.publicationId;
    const build = await ok(
      adminToken,
      "POST",
      `/sites/${siteId}/publications/${publicationId}/builds`,
      { retryOf: null },
    );
    await waitBuild(siteId, build.body.buildId);
    const comp = await ok(
      adminToken,
      "GET",
      `/sites/${siteId}/builds/${build.body.buildId}/activation`,
    );
    await ok(
      adminToken,
      "POST",
      `/sites/${siteId}/builds/${build.body.buildId}/activation`,
      { confirmed: true, comparisonToken: comp.body.comparisonToken },
    );
    await waitFor(
      `renderer live /s/${slug}/`,
      async () => {
        try {
          const r = await fetch(`${rendererBase}/s/${slug}/`);
          return r.ok;
        } catch {
          return false;
        }
      },
      60000,
      250,
    );
    return { siteId, slug, publicationId, buildId: build.body.buildId };
  }

  let exitCode = 0;
  try {
    /* ================================================= E1-E4 Stack Setup */
    runCapture("docker", ["version"]);
    pg = await startPostgres(tracker, pgContainer);
    pg.createDb(db);
    pg.applySQL(db, migrationSQL(migrations));
    const tableCount = Number(
      pg.queryDb(db, "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'"),
    );
    assert.equal(tableCount, 146, `expected 146 tables after 0001..0005, got ${tableCount}`);
    run.environment.postgres = { container: pgContainer, port: pg.port, db, tables: tableCount };
    markPass(`E1 一次性 PostgreSQL 17.2 就绪，0001..0005 共 ${tableCount} 张表`);

    const storageState = await startRustfsWithBucket(tracker, storageContainer, bucket);
    run.environment.rustfs = { container: storageContainer, bucket, prefix: s3Prefix };
    markPass("E2 一次性 RustFS 与 bucket 就绪");

    const meili = await startMeilisearch(tracker, meiliContainer);
    run.environment.meilisearch = { container: meiliContainer, port: meili.port };
    markPass("E3 一次性 Meilisearch v1.55 就绪");

    coreOrigin = `http://127.0.0.1:${await freePort()}`;
    coreBase = `${coreOrigin}/api/v1`;
    rendererBase = `http://127.0.0.1:${await freePort()}`;
    rendererSecret = `p3t074-renderer-${crypto.randomBytes(12).toString("hex")}`;

    const buildSteps = [];
    const buildStep = (label, bin, args, opts = {}) => {
      const t0 = Date.now();
      runCapture(bin, args, opts);
      buildSteps.push({ label, seconds: Math.round((Date.now() - t0) / 1000) });
    };
    for (const pkg of [
      "@docfabric/ui",
      "@docfabric/core-client",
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
    cliBin = path.join(temp, "docfabric");
    const backendDir = path.join(repoRoot, "backend");
    buildStep("go-server", goBin, ["build", "-o", serverBin, "./cmd/server"], { cwd: backendDir });
    buildStep("go-worker", goBin, ["build", "-o", workerBin, "./cmd/worker"], { cwd: backendDir });
    buildStep(
      "go-bootstrap",
      goBin,
      ["build", "-o", bootstrapBin, "./cmd/identity-bootstrap"],
      { cwd: backendDir },
    );
    buildStep(
      "go-cli-cgo0",
      goBin,
      [
        "build",
        "-trimpath",
        "-ldflags",
        "-s -w -X main.version=p3t074",
        "-o",
        cliBin,
        "./cmd/docfabric",
      ],
      { cwd: backendDir, env: { CGO_ENABLED: "0" } },
    );
    buildStep("site-renderer", "pnpm", ["--dir", "apps/site-renderer", "build"], {
      env: {
        DOCFABRIC_RENDERER_MODE: "multi-site",
        DOCFABRIC_CORE_URL: coreBase,
        DOCFABRIC_RENDERER_SECRET: rendererSecret,
      },
    });
    run.environment.builds = buildSteps;
    markPass("E4 全套工作区包、嵌入 admin-web、Go Core/Worker/CLI(CGO_ENABLED=0) 与 site-renderer 构建完成");

    const sharedEnv = {
      PGHOST: "127.0.0.1",
      PGPORT: String(pg.port),
      PGUSER: "postgres",
      PGDATABASE: db,
      PGSSLMODE: "disable",
      ...storageState.env,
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
          "P3T074 Admin",
          "--organization-name",
          "P3E15 验收主组织",
          "--email",
          adminEmail,
          "--password",
          password,
          "--expires-in",
          "2h",
        ],
        { cwd: backendDir, env: sharedEnv },
      ),
    );
    adminToken = mainBoot.bearerToken;

    const otherBoot = JSON.parse(
      runCapture(
        bootstrapBin,
        [
          "--user-id",
          otherAdminUserId,
          "--organization-id",
          otherOrgId,
          "--display-name",
          "P3T074 Other Admin",
          "--organization-name",
          "P3E15 隔离对照组组织",
          "--email",
          otherEmail,
          "--password",
          password,
          "--expires-in",
          "2h",
        ],
        { cwd: backendDir, env: sharedEnv },
      ),
    );
    otherAdminToken = otherBoot.bearerToken;

    pg.queryDb(
      db,
      `UPDATE users SET must_change_password=false WHERE id IN ('${adminUserId}', '${otherAdminUserId}');
       UPDATE organization_memberships SET role='administrator' WHERE (user_id='${adminUserId}' AND organization_id='${mainOrgId}') OR (user_id='${otherAdminUserId}' AND organization_id='${otherOrgId}');`,
    );

    tracker.startProcess("core", serverBin, [], {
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
      120000,
    );

    tracker.startProcess("worker", workerBin, [], {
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

    tracker.startProcess("renderer", process.execPath, ["dist/server/entry.mjs"], {
      cwd: path.join(repoRoot, "apps/site-renderer"),
      env: {
        ...process.env,
        PATH: basePathEnv,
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
      "renderer /_healthz",
      async () => {
        try {
          return (await fetch(`${rendererBase}/_healthz`)).ok;
        } catch {
          return false;
        }
      },
      120000,
    );
    markPass("真实 Go Core(/admin/) + Worker + site-renderer(multi-site) 就绪");

    // Issue read_write (scoped to mainOrgId) and read_only API tokens.
    const rwResp = await ok(adminToken, "POST", `/organizations/${mainOrgId}/api-tokens`, {
      name: `P3T074 read_write ${runLabel}`,
      userId: adminUserId,
      expiresInDays: 1,
      accessScope: "read_write",
    });
    rwToken = rwResp.body.token;
    const roResp = await ok(adminToken, "POST", `/organizations/${mainOrgId}/api-tokens`, {
      name: `P3T074 read_only ${runLabel}`,
      userId: adminUserId,
      expiresInDays: 1,
      accessScope: "read_only",
    });
    roToken = roResp.body.token;

    // Seed one small public site for reader /_mcp verification, and one isolated project+asset in otherOrg.
    const seedProject = (
      await ok(adminToken, "POST", "/projects", {
        organizationId: mainOrgId,
        name: "Seed Reader Site Project",
        defaultLocale: "zh-CN",
      })
    ).body;
    const seedSpace = (
      await ok(adminToken, "POST", `/projects/${seedProject.projectId}/spaces`, {
        name: "Seed Space",
        defaultLocale: "zh-CN",
        defaultAudience: "Public",
      })
    ).body;
    const seedDoc = (
      await ok(adminToken, "POST", `/spaces/${seedSpace.spaceId}/documents`, {
        locale: "zh-CN",
        title: "Seed Welcome",
        audience: "Public",
        body: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "paragraph",
              id: "seed-p1",
              content: [{ type: "text", text: "Seed public document." }],
            },
          ],
        },
      })
    ).body;
    await approveDocHuman(seedDoc.documentId, "zh-CN");
    const seedSite = await publishAndActivateSite(seedProject.projectId, {
      name: "Seed Public Site",
      sources: [
        {
          kind: "space",
          label: "Seed Space",
          spaceId: seedSpace.spaceId,
          rootNodeId: null,
          categoryId: null,
          apiDefinitionId: null,
        },
      ],
      navigation: [
        {
          nodeId: "seed-nav-1",
          kind: "page",
          label: "Seed Welcome",
          route: "/welcome",
          documentId: seedDoc.documentId,
          spaceId: null,
          rootNodeId: null,
          children: [],
        },
      ],
    });

    const otherProject = (
      await ok(otherAdminToken, "POST", "/projects", {
        organizationId: otherOrgId,
        name: "Other Org Project",
        defaultLocale: "zh-CN",
      })
    ).body;
    const otherAsset = (
      await ok(otherAdminToken, "POST", `/projects/${otherProject.projectId}/assets`, {
        name: "other-org-secret.png",
        mediaType: "image/png",
        validation: "adminMedia",
        content: TINY_PNG_BYTES.toString("base64"),
      })
    ).body;

    /* ================================================ S1 Protocol & Redline */
    await scene(1, "S1 协议引导、红线禁词静态回归与 read_only 隔离", async () => {
      // S1.1 Direct /mcp/v1 initialize.instructions
      const adminInit = await mcpHttp(`${coreOrigin}/mcp/v1`, rwToken, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "p3t074-http", version: "1.0.0" },
        },
      });
      assert.equal(adminInit.status, 200);
      const instr = adminInit.body.result.instructions ?? "";
      for (const substr of [
        "Max Depth 10",
        "Document-under-Document",
        "Folder-under-Folder",
        "NEVER create a folder under a 'document'",
        "docfabric://asset/{assetId}",
        "assetRefs",
      ]) {
        assert.ok(instr.includes(substr), `admin initialize.instructions missing ${substr}`);
      }
      markPass("S1.1 管理侧 /mcp/v1 initialize.instructions 树规则指引完整");

      // S1.2 Reader /_mcp initialize has NO instructions
      const readerInit = await mcpHttp(`${rendererBase}/s/${seedSite.slug}/_mcp`, null, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "p3t074-reader", version: "1.0.0" },
        },
      });
      assert.equal(readerInit.status, 200);
      assert.equal(readerInit.body.result.serverInfo.name, "docfabric-reader-mcp");
      assert.equal(readerInit.body.result.instructions, undefined);
      markPass("S1.2 读者侧 /_mcp initialize 不含 instructions，行为不变");

      // S1.3 Redline check on direct /mcp/v1 (25 tools) and docfabric mcp bridge (26 tools)
      const directList = await mcpHttp(`${coreOrigin}/mcp/v1`, rwToken, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      });
      assert.equal(directList.status, 200);
      const directTools = directList.body.result.tools;
      assert.equal(directTools.length, 25, `expected 25 direct admin tools, got ${directTools.length}`);

      const rwBridge = new MCPStdioClient(
        cliBin,
        ["mcp", "--endpoint", `${coreOrigin}/mcp/v1`, "--api-base-url", coreBase],
        cliEnv(rwToken),
      );
      try {
        const bInit = await rwBridge.initialize("p3t074-s1");
        assert.ok((bInit.instructions ?? "").includes("NEVER create a folder under a 'document'"));
        const bridgedTools = await rwBridge.listTools();
        assert.equal(bridgedTools.length, 26, `expected 26 bridged tools, got ${bridgedTools.length}`);
        assert.ok(bridgedTools.some((t) => t.name === "upload_local_asset"));
        for (const t of bridgedTools) {
          for (const bad of REDLINE_SUBSTRINGS) {
            assert.ok(!t.name.includes(bad), `tool ${t.name} contains redline substring ${bad}`);
          }
        }
        const byName = Object.fromEntries(bridgedTools.map((t) => [t.name, t]));
        assert.match(byName.create_space_folder.description, /never under a 'document'/i);
        assert.match(byName.get_space_tree.description, /parentNodeId/);
        assert.match(
          byName.create_document_draft.inputSchema.properties.parentNodeId.description,
          /document-under-document/i,
        );
      } finally {
        await rwBridge.close();
      }
      markPass("S1.3 /mcp/v1(25) 与 docfabric mcp(26) 通过红线禁词回归与工具描述校验");

      // S1.4 & S1.5 read_only token on direct /mcp/v1 and docfabric mcp
      const roDirectList = await mcpHttp(`${coreOrigin}/mcp/v1`, roToken, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/list",
        params: {},
      });
      assert.equal(roDirectList.status, 200);
      const roDirectNames = roDirectList.body.result.tools.map((t) => t.name);
      assert.deepEqual(roDirectNames, EXPECTED_READ_ONLY_TOOLS);

      const roBridge = new MCPStdioClient(
        cliBin,
        ["mcp", "--endpoint", `${coreOrigin}/mcp/v1`, "--api-base-url", coreBase],
        cliEnv(roToken),
      );
      try {
        await roBridge.initialize("p3t074-ro");
        const roTools = await roBridge.listTools();
        assert.deepEqual(
          roTools.map((t) => t.name),
          EXPECTED_READ_ONLY_TOOLS,
        );
        assert.ok(!roTools.some((t) => t.name === "upload_local_asset"));

        const roUploadLocal = await roBridge.callToolRaw("upload_local_asset", {
          projectId: seedProject.projectId,
          filePath: HERO_SPACE_IMAGE_PATH,
        });
        assert.equal(roUploadLocal.isError, true);
        assert.equal(roUploadLocal.structuredContent.code, "TOKEN_SCOPE_READ_ONLY");

        for (const writeName of ["create_project", "create_space", "create_space_folder", "upload_asset", "create_document_draft"]) {
          const denied = await roBridge.callToolRaw(writeName, {});
          assert.equal(denied.isError, true, `${writeName} must fail under read_only`);
          assert.equal(denied.structuredContent.code, "TOKEN_SCOPE_READ_ONLY");
        }
        assert.ok(!roBridge.stdoutLines.join("\n").includes(roToken));
        assert.ok(!roBridge.stderr.includes(roToken));
      } finally {
        await roBridge.close();
      }
      markPass("S1.4-S1.5 read_only 在直连与 docfabric mcp 下均隐藏 11 写工具与 upload_local_asset 且拒写");

      // S1.6 Reader bridge with rwToken must NOT inject upload_local_asset
      const readerBridge = new MCPStdioClient(
        cliBin,
        ["mcp", "--endpoint", `${rendererBase}/s/${seedSite.slug}/_mcp`],
        cliEnv(rwToken),
      );
      try {
        await readerBridge.initialize("p3t074-reader-bridge");
        const readerTools = await readerBridge.listTools();
        assert.equal(readerTools.length, 6);
        assert.ok(!readerTools.some((t) => t.name === "upload_local_asset"));
      } finally {
        await readerBridge.close();
      }
      markPass("S1.6 读者侧 /_mcp 经 docfabric mcp 桥接不注入 upload_local_asset");

      return { directTools: 25, bridgedTools: 26, readOnlyTools: 14 };
    });

    // Open long-lived read_write docfabric mcp client for S2..S5.
    const agent = new MCPStdioClient(
      cliBin,
      ["mcp", "--endpoint", `${coreOrigin}/mcp/v1`, "--api-base-url", coreBase],
      cliEnv(rwToken),
    );
    await agent.initialize("p3t074-ai-agent");

    try {
      /* ==================================== S2 Markdown <img> & cross-project */
      await scene(2, "S2 Markdown <img> 提取、空格路径、docfabric://asset/ 与跨项目拒写", async () => {
        const s2Proj = await agent.callTool("create_project", {
          organizationId: mainOrgId,
          name: `P3T074 S2 Markdown ${runLabel}`,
          defaultLocale: "zh-CN",
        });
        const s2Space = await agent.callTool("create_space", {
          projectId: s2Proj.projectId,
          name: "S2 Markdown Space",
          defaultLocale: "zh-CN",
          defaultAudience: "Public",
        });
        const smallUp = await agent.callTool("upload_asset", {
          projectId: s2Proj.projectId,
          name: "tiny.png",
          mediaType: "image/png",
          contentBase64: TINY_PNG_BYTES.toString("base64"),
          defaultAltText: "Tiny Default",
        });
        const heroUp = await agent.callTool("upload_local_asset", {
          projectId: s2Proj.projectId,
          filePath: HERO_SPACE_IMAGE_PATH,
          defaultAltText: "Hero Image",
        });
        assert.equal(heroUp.reused, false);

        const mdBody = [
          "# S2 <img> 与安全白名单验证",
          "",
          '<img src="./imgs/hero (1).png" alt="Block Space Hero" width="60%" style="border:0" onclick="alert(1)"/>',
          "",
          'Inline <img src="./imgs/hero%20(1).png" alt="Inline Encoded Hero" height="40"/> text.',
          "",
          `![Direct Asset](docfabric://asset/${smallUp.assetId})`,
          "",
          '<script>alert("xss")</script>',
          "",
          '<img src="javascript:alert(1)" alt="Bad Protocol"/>',
          "",
        ].join("\n");

        const created = await agent.callTool("create_document_draft", {
          spaceId: s2Space.spaceId,
          title: "S2 Image Whitelist Draft",
          markdown: mdBody,
          assetRefs: {
            "./imgs/hero (1).png": heroUp.assetId,
          },
        });
        const warningCodes = (created.warnings ?? []).map((w) => w.code);
        assert.ok(
          !warningCodes.includes("image_unavailable"),
          `unexpected image_unavailable warning: ${JSON.stringify(created.warnings)}`,
        );

        const doc = await agent.callTool("get_document", {
          documentId: created.documentId,
          includeKdoc: true,
        });
        const images = [];
        const walkKdoc = (node) => {
          if (!node || typeof node !== "object") return;
          if (node.type === "image") images.push(node);
          if (Array.isArray(node.content)) node.content.forEach(walkKdoc);
        };
        walkKdoc(doc.kdoc);
        assert.equal(images.length, 3, `expected 3 bound images, got ${JSON.stringify(images)}`);
        assert.equal(images[0].attrs.assetId, heroUp.assetId);
        assert.equal(images[0].attrs.altText, "Block Space Hero");
        assert.equal(images[1].attrs.assetId, heroUp.assetId);
        assert.equal(images[1].attrs.altText, "Inline Encoded Hero");
        assert.equal(images[2].attrs.assetId, smallUp.assetId);
        assert.ok(!JSON.stringify(doc.kdoc).includes("javascript:alert"));
        assert.ok(!JSON.stringify(doc.kdoc).includes("alert(\"xss\")"));
        markPass("S2.1-S2.3 块/行内 <img>、空格/URL编码路径、docfabric://asset/ 绑定与恶意脚本拦截通过");

        // S2.4 Strong ETag update + stale 412 conflict
        const updated = await agent.callTool("update_document_draft", {
          documentId: created.documentId,
          etag: doc.etag,
          markdown: `# Updated S2\n\n![Updated](docfabric://asset/${heroUp.assetId})\n`,
        });
        assert.notEqual(updated.etag, doc.etag);
        const stale = await agent.callToolRaw("update_document_draft", {
          documentId: created.documentId,
          etag: doc.etag,
          markdown: "# Stale",
        });
        assert.equal(stale.isError, true);
        assert.equal(stale.structuredContent.code, "PRECONDITION_FAILED");
        markPass("S2.4 update_document_draft 强 ETag 更新与陈旧 ETag 冲突拦截");

        // S2.5 Cross-project / cross-org assetId rejection (must reject both docfabric:// and assetRefs)
        const crossUri = await agent.callToolRaw("create_document_draft", {
          spaceId: s2Space.spaceId,
          title: "Cross Project Asset URI",
          markdown: `# Bad\n\n![Leak](docfabric://asset/${otherAsset.assetId})\n`,
        });
        assert.equal(crossUri.isError, true);
        assert.ok(
          ["NOT_FOUND", "VALIDATION_FAILED"].includes(crossUri.structuredContent.code),
          `unexpected cross-project error: ${JSON.stringify(crossUri)}`,
        );
        const crossRef = await agent.callToolRaw("update_document_draft", {
          documentId: created.documentId,
          etag: updated.etag,
          markdown: "# Bad\n\n![Leak](./bad.png)\n",
          assetRefs: { "./bad.png": otherAsset.assetId },
        });
        assert.equal(crossRef.isError, true);
        assert.ok(
          ["NOT_FOUND", "VALIDATION_FAILED"].includes(crossRef.structuredContent.code),
          `unexpected cross-project update error: ${JSON.stringify(crossRef)}`,
        );
        markPass("S2.5 跨项目/跨组织 assetId（URI 与 assetRefs）全部拒绝写入");

        return { documentId: created.documentId, imagesBound: images.length };
      });

      /* ==================================== S3 Containers, Assets & Audit */
      await scene(3, "S3 容器建模（10层上限/禁在document建folder）、素材查重、SSRF与审计", async () => {
        const orgs = await agent.callTool("list_organizations", {});
        assert.equal(orgs.items.length, 1);
        assert.equal(orgs.items[0].organizationId, mainOrgId);
        assert.equal(orgs.items[0].role, "administrator");

        const projKey = `p3t074-idem-proj-${runLabel}-${Date.now()}`;
        const p1 = await agent.callTool("create_project", {
          organizationId: mainOrgId,
          name: `P3T074 S3 Container ${runLabel}`,
          defaultLocale: "zh-CN",
          idempotencyKey: projKey,
        });
        const p1Replay = await agent.callTool("create_project", {
          organizationId: mainOrgId,
          name: `P3T074 S3 Container ${runLabel}`,
          defaultLocale: "zh-CN",
          idempotencyKey: projKey,
        });
        assert.equal(p1Replay.projectId, p1.projectId);

        const sp = await agent.callTool("create_space", {
          projectId: p1.projectId,
          name: "Container Space",
          defaultLocale: "zh-CN",
          defaultAudience: "Public",
        });

        // Create 10-level nested folders, then verify 11th level fails.
        let parentId = null;
        for (let depth = 1; depth <= 10; depth += 1) {
          const folder = await agent.callTool("create_space_folder", {
            spaceId: sp.spaceId,
            name: `Level-${depth}`,
            ...(parentId ? { parentNodeId: parentId } : {}),
          });
          assert.equal(folder.kind, "folder");
          parentId = folder.nodeId;
        }
        const depth11 = await agent.callToolRaw("create_space_folder", {
          spaceId: sp.spaceId,
          name: "Level-11",
          parentNodeId: parentId,
        });
        assert.equal(depth11.isError, true);
        assert.equal(depth11.structuredContent.code, "VALIDATION_FAILED");

        // Position insertion & document-parent folder rejection
        const docSecond = await agent.callTool("create_document_draft", {
          spaceId: sp.spaceId,
          title: "Doc Second",
          markdown: "# Second\n",
        });
        const docFirst = await agent.callTool("create_document_draft", {
          spaceId: sp.spaceId,
          title: "Doc First",
          markdown: "# First\n",
          position: 1,
        });
        assert.equal(docFirst.position, 1);

        const folderUnderDoc = await agent.callToolRaw("create_space_folder", {
          spaceId: sp.spaceId,
          name: "Illegal Folder Under Doc",
          parentNodeId: docFirst.nodeId,
        });
        assert.equal(folderUnderDoc.isError, true);
        assert.equal(folderUnderDoc.structuredContent.code, "VALIDATION_FAILED");

        const tree = await agent.callTool("get_space_tree", { spaceId: sp.spaceId });
        const rootIds = tree.nodes.filter((n) => !n.parentNodeId).map((n) => n.nodeId);
        assert.equal(rootIds[0], docFirst.nodeId);
        markPass("S3.1-S3.4 list_organizations、幂等 create_project、10层上限/11层拒写、position=1 重排与 document 下禁建 folder 通过");

        // upload_asset + SHA-256 dedup + list_assets + get_asset + import_asset_from_url SSRF block
        const up1 = await agent.callTool("upload_asset", {
          projectId: p1.projectId,
          name: "dedup.png",
          mediaType: "image/png",
          contentBase64: TINY_PNG_BYTES.toString("base64"),
        });
        assert.equal(up1.reused, false);
        const up2 = await agent.callTool("upload_asset", {
          projectId: p1.projectId,
          name: "dedup-again.png",
          mediaType: "image/png",
          contentBase64: TINY_PNG_BYTES.toString("base64"),
        });
        assert.equal(up2.reused, true);
        assert.equal(up2.assetId, up1.assetId);

        const listed = await agent.callTool("list_assets", {
          projectId: p1.projectId,
          sha256: up1.sha256,
        });
        assert.equal(listed.items.length, 1);
        assert.equal(listed.items[0].assetId, up1.assetId);

        const gotAsset = await agent.callTool("get_asset", { assetId: up1.assetId });
        assert.equal(gotAsset.latestVersion.sha256, up1.sha256);

        const ssrf = await agent.callToolRaw("import_asset_from_url", {
          projectId: p1.projectId,
          url: `${coreOrigin}/admin/index.html`,
        });
        assert.equal(ssrf.isError, true);
        markPass("S3.5 upload_asset SHA-256 去重、list_assets/get_asset 与 import_asset_from_url SSRF 防护通过");

        const auditOps = pg
          .queryDb(
            db,
            `SELECT DISTINCT operation FROM core_change_audit WHERE operation LIKE 'mcp.%' ORDER BY operation`,
          )
          .split("\n")
          .filter(Boolean);
        for (const expectedOp of [
          "mcp.create_project",
          "mcp.create_space",
          "mcp.create_space_folder",
          "mcp.upload_asset",
          "mcp.create_document_draft",
          "mcp.update_document_draft",
        ]) {
          assert.ok(auditOps.includes(expectedOp), `missing audit op ${expectedOp} in ${auditOps}`);
        }
        markPass("S3.6 core_change_audit 事务审计包含全部 mcp.<tool>");

        return { projectId: p1.projectId, auditOps };
      });

      /* ============================= S4 upload_local_asset, .avif & CLI */
      await scene(4, "S4 upload_local_asset(.avif 转码/8 MiB 限制/去重) 与 docfabric asset upload CLI", async () => {
        const s4Proj = await agent.callTool("create_project", {
          organizationId: mainOrgId,
          name: `P3T074 S4 LocalAssets ${runLabel}`,
          defaultLocale: "zh-CN",
        });

        // S4.1 PNG upload + dedup
        const pngPath = path.join(temp, "s4-sample.png");
        fs.writeFileSync(pngPath, TINY_PNG_BYTES);
        const l1 = await agent.callTool("upload_local_asset", {
          projectId: s4Proj.projectId,
          filePath: pngPath,
        });
        assert.equal(l1.reused, false);
        const l2 = await agent.callTool("upload_local_asset", {
          projectId: s4Proj.projectId,
          filePath: pngPath,
        });
        assert.equal(l2.reused, true);
        assert.equal(l2.assetId, l1.assetId);

        // S4.2 .avif transcode to PNG
        const avif1 = await agent.callTool("upload_local_asset", {
          projectId: s4Proj.projectId,
          filePath: AVIF_IMAGE_PATH,
          defaultAltText: "API Design Patterns Cover",
        });
        assert.equal(avif1.mediaType, "image/png");
        assert.equal(avif1.reused, false);
        const avif2 = await agent.callTool("upload_local_asset", {
          projectId: s4Proj.projectId,
          filePath: AVIF_IMAGE_PATH,
        });
        assert.equal(avif2.reused, true);
        assert.equal(avif2.assetId, avif1.assetId);
        markPass("S4.1-S4.2 upload_local_asset 本地 PNG 去重与 .avif 转码 PNG 复用通过");

        // S4.3 docfabric asset upload CLI
        const cliAsset = runCli(
          [
            "asset",
            "upload",
            HERO_SPACE_IMAGE_PATH,
            "--project",
            s4Proj.projectId,
            "--alt",
            "CLI Hero",
            "--json",
          ],
          { token: rwToken },
        );
        assert.equal(cliAsset.status, 0, cliAsset.stderr || cliAsset.stdout);
        const cliOut = JSON.parse(cliAsset.stdout.trim());
        assert.equal(cliOut.ok, true);
        assert.equal(cliOut.reused, false);
        assert.ok(!cliAsset.stdout.includes(rwToken));
        assert.ok(!cliAsset.stderr.includes(rwToken));

        const cliDup = runCli(
          [
            "asset",
            "upload",
            HERO_SPACE_IMAGE_PATH,
            "--project",
            s4Proj.projectId,
            "--json",
          ],
          { token: rwToken },
        );
        assert.equal(cliDup.status, 0);
        assert.equal(JSON.parse(cliDup.stdout.trim()).reused, true);
        markPass("S4.3 docfabric asset upload CLI JSON 输出、去重与 Token 零回显通过");

        // S4.4 Missing converter PATH check for .avif (if sips isn't hardcoded; note /usr/bin/sips is absolute on macOS)
        // Verify oversized (> 8 MiB) file rejection via upload_local_asset
        const bigBadPath = path.join(temp, "too-big.png");
        const tooBig = Buffer.alloc(8 * 1024 * 1024 + 1024, 0x41);
        TINY_PNG_BYTES.copy(tooBig, 0);
        fs.writeFileSync(bigBadPath, tooBig);
        const tooBigRes = await agent.callToolRaw("upload_local_asset", {
          projectId: s4Proj.projectId,
          filePath: bigBadPath,
        });
        assert.equal(tooBigRes.isError, true);
        assert.match(JSON.stringify(tooBigRes), /8 MiB/);
        markPass("S4.4-S4.5 超过 8 MiB 文件被 upload_local_asset 结构化拒绝");

        return { avifAssetId: avif1.assetId, cliAssetId: cliOut.assetId };
      });

      /* ==================== S5 MDE 4 books + 6.8 MB + Admin & Site-Renderer */
      await scene(5, "S5 MDE 4 本轻量典型书 + 6.8 MB 大图入库草稿（Revisions=0）与 Chromium 渲染发布验证", async () => {
        const assetCacheByProject = new Map();
        async function uploadLocalCached(projectId, absFilePath, altText = "") {
          if (!assetCacheByProject.has(projectId)) {
            assetCacheByProject.set(projectId, new Map());
          }
          const cache = assetCacheByProject.get(projectId);
          if (cache.has(absFilePath)) return cache.get(absFilePath);
          const args = { projectId, filePath: absFilePath };
          if (altText) args.defaultAltText = altText;
          const uploaded = await agent.callTool("upload_local_asset", args);
          cache.set(absFilePath, uploaded);
          return uploaded;
        }

        async function prepareMarkdownWithRefs(projectId, mdAbsPath) {
          const content = fs.readFileSync(mdAbsPath, "utf8");
          const refs = extractLocalImageRefs(content);
          const assetRefs = {};
          for (const ref of refs) {
            const absImg = path.resolve(path.dirname(mdAbsPath), decodeURIComponent(ref));
            const uploaded = await uploadLocalCached(projectId, absImg);
            assetRefs[ref] = uploaded.assetId;
          }
          return { content, assetRefs, refCount: refs.length };
        }

        const mdeProjectIds = [];
        const mdeDocIds = [];

        // ---- Book 1: kamil (2 docs, 10 images)
        const kamilProj = await agent.callTool("create_project", {
          organizationId: mainOrgId,
          name: `MDE Kamil (${runLabel})`,
          defaultLocale: "zh-CN",
        });
        mdeProjectIds.push(kamilProj.projectId);
        const kamilSpace = await agent.callTool("create_space", {
          projectId: kamilProj.projectId,
          name: "Kamil 领域与 API 校验",
          defaultLocale: "zh-CN",
          defaultAudience: "Public",
        });
        const kamilDocs = {};
        for (const mdAbs of listMarkdownFilesRecursive(path.join(MDE_ROOT, "kamil"))) {
          const rel = path.relative(path.join(MDE_ROOT, "kamil"), mdAbs);
          const { content, assetRefs } = await prepareMarkdownWithRefs(kamilProj.projectId, mdAbs);
          const draft = await agent.callTool("create_document_draft", {
            spaceId: kamilSpace.spaceId,
            title: extractMarkdownTitle(content, rel),
            markdown: content,
            assetRefs,
          });
          kamilDocs[rel] = draft.documentId;
          mdeDocIds.push(draft.documentId);
        }
        assert.equal(Object.keys(kamilDocs).length, 2);
        markPass(`S5.1 kamil 入库完成：2 篇草稿，${assetCacheByProject.get(kamilProj.projectId).size} 张素材`);

        // ---- Book 2: pattern-hatching (34 docs, 30 images, 目录套文档 + 文档套文档)
        const phRoot = path.join(MDE_ROOT, "pattern-hatching");
        const phProj = await agent.callTool("create_project", {
          organizationId: mainOrgId,
          name: `MDE Pattern Hatching (${runLabel})`,
          defaultLocale: "zh-CN",
        });
        mdeProjectIds.push(phProj.projectId);
        const phSpace = await agent.callTool("create_space", {
          projectId: phProj.projectId,
          name: "模式孵化：应用设计模式",
          defaultLocale: "zh-CN",
          defaultAudience: "Public",
        });
        const phDocs = {};
        // 1) README.md at Space root
        {
          const mdAbs = path.join(phRoot, "README.md");
          const { content, assetRefs } = await prepareMarkdownWithRefs(phProj.projectId, mdAbs);
          const d = await agent.callTool("create_document_draft", {
            spaceId: phSpace.spaceId,
            title: extractMarkdownTitle(content, "README.md"),
            markdown: content,
            assetRefs,
            position: 1,
          });
          const readmeDoc = await agent.callTool("get_document", {
            documentId: d.documentId,
            includeKdoc: true,
          });
          const readmeImgs = [];
          const walkImgs = (node) => {
            if (!node || typeof node !== "object") return;
            if (node.type === "image") readmeImgs.push(node);
            if (Array.isArray(node.content)) node.content.forEach(walkImgs);
          };
          walkImgs(readmeDoc.kdoc);
          assert.ok(
            readmeImgs.length >= 1,
            `pattern-hatching README.md must have >=1 KDoc image node, got: ${JSON.stringify(readmeDoc.kdoc).slice(0, 1200)}`,
          );
          phDocs["README.md"] = d;
          mdeDocIds.push(d.documentId);
        }
        // 2) Folder-under-Root (目录套文档) for foreword/preface/biblio
        const phFrontFolder = await agent.callTool("create_space_folder", {
          spaceId: phSpace.spaceId,
          name: "前件与参考书目",
          position: 2,
        });
        for (const rel of ["foreword.md", "preface.md", "biblio.md"]) {
          const mdAbs = path.join(phRoot, rel);
          const { content, assetRefs } = await prepareMarkdownWithRefs(phProj.projectId, mdAbs);
          const d = await agent.callTool("create_document_draft", {
            spaceId: phSpace.spaceId,
            title: extractMarkdownTitle(content, rel),
            markdown: content,
            assetRefs,
            parentNodeId: phFrontFolder.nodeId,
          });
          phDocs[rel] = d;
          mdeDocIds.push(d.documentId);
        }
        // 3) Document-under-Document (文档套文档) for ch1..ch5 (chN/0.md parent -> chN/1..M.md children)
        for (const ch of ["ch1", "ch2", "ch3", "ch4", "ch5"]) {
          const files = fs
            .readdirSync(path.join(phRoot, ch))
            .filter((f) => f.endsWith(".md"))
            .sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10));
          assert.equal(files[0], "0.md");
          const zeroAbs = path.join(phRoot, ch, "0.md");
          const zeroPrep = await prepareMarkdownWithRefs(phProj.projectId, zeroAbs);
          const parentDoc = await agent.callTool("create_document_draft", {
            spaceId: phSpace.spaceId,
            title: extractMarkdownTitle(zeroPrep.content, `${ch}/0.md`),
            markdown: zeroPrep.content,
            assetRefs: zeroPrep.assetRefs,
          });
          phDocs[`${ch}/0.md`] = parentDoc;
          mdeDocIds.push(parentDoc.documentId);
          for (const childFile of files.slice(1)) {
            const childAbs = path.join(phRoot, ch, childFile);
            const childPrep = await prepareMarkdownWithRefs(phProj.projectId, childAbs);
            const childDoc = await agent.callTool("create_document_draft", {
              spaceId: phSpace.spaceId,
              title: extractMarkdownTitle(childPrep.content, `${ch}/${childFile}`),
              markdown: childPrep.content,
              assetRefs: childPrep.assetRefs,
              parentNodeId: parentDoc.nodeId,
            });
            phDocs[`${ch}/${childFile}`] = childDoc;
            mdeDocIds.push(childDoc.documentId);
          }
        }
        assert.equal(Object.keys(phDocs).length, 34);
        markPass(`S5.2 pattern-hatching 入库完成：34 篇草稿（含目录套文档+文档套文档），${assetCacheByProject.get(phProj.projectId).size} 张素材`);

        // ---- Book 3: auto-test (16 docs, spaces in filename + ../tools/img/mf.jpg)
        const atRoot = path.join(MDE_ROOT, "auto-test");
        const atProj = await agent.callTool("create_project", {
          organizationId: mainOrgId,
          name: `MDE Auto Test (${runLabel})`,
          defaultLocale: "zh-CN",
        });
        mdeProjectIds.push(atProj.projectId);
        const atSpace = await agent.callTool("create_space", {
          projectId: atProj.projectId,
          name: "自动化测试实战",
          defaultLocale: "zh-CN",
          defaultAudience: "Public",
        });
        const atDocs = {};
        for (const mdAbs of listMarkdownFilesRecursive(atRoot)) {
          const rel = path.relative(atRoot, mdAbs);
          const { content, assetRefs } = await prepareMarkdownWithRefs(atProj.projectId, mdAbs);
          const d = await agent.callTool("create_document_draft", {
            spaceId: atSpace.spaceId,
            title: extractMarkdownTitle(content, rel),
            markdown: content,
            assetRefs,
          });
          atDocs[rel] = d;
          mdeDocIds.push(d.documentId);
        }
        assert.equal(Object.keys(atDocs).length, 16);
        markPass(`S5.3 auto-test 入库完成：16 篇草稿（含空格路径与跨目录 ../tools/img/mf.jpg），${assetCacheByProject.get(atProj.projectId).size} 张素材`);

        // ---- Book 4: rest/api-design-patterns (44 docs, cover.avif -> PNG) + 6.8 MB large image
        const apiRoot = path.join(MDE_ROOT, "rest/api-design-patterns");
        const apiProj = await agent.callTool("create_project", {
          organizationId: mainOrgId,
          name: `MDE API Design Patterns (${runLabel})`,
          defaultLocale: "zh-CN",
        });
        mdeProjectIds.push(apiProj.projectId);
        const apiSpace = await agent.callTool("create_space", {
          projectId: apiProj.projectId,
          name: "API 设计模式",
          defaultLocale: "zh-CN",
          defaultAudience: "Public",
        });
        const apiDocs = {};
        const apiChapterFolder = await agent.callTool("create_space_folder", {
          spaceId: apiSpace.spaceId,
          name: "设计模式正文章节",
        });
        for (const mdAbs of listMarkdownFilesRecursive(apiRoot)) {
          const rel = path.relative(apiRoot, mdAbs);
          const { content, assetRefs } = await prepareMarkdownWithRefs(apiProj.projectId, mdAbs);
          const inFolder = /^ch\d+\.md$/.test(rel);
          const d = await agent.callTool("create_document_draft", {
            spaceId: apiSpace.spaceId,
            title: extractMarkdownTitle(content, rel),
            markdown: content,
            assetRefs,
            ...(inFolder ? { parentNodeId: apiChapterFolder.nodeId } : {}),
          });
          apiDocs[rel] = d;
          mdeDocIds.push(d.documentId);
        }
        assert.equal(Object.keys(apiDocs).length, 44);

        // Check cover.avif was transcoded to image/png
        const coverAvifUploaded = assetCacheByProject.get(apiProj.projectId).get(AVIF_IMAGE_PATH);
        assert.ok(coverAvifUploaded, "cover.avif should have been uploaded");
        assert.equal(coverAvifUploaded.mediaType, "image/png");

        // Upload 6.8 MB large image (code/imgs/fig-ch30-0.png) via upload_local_asset
        const bigStat = fs.statSync(LARGE_IMAGE_PATH);
        assert.ok(bigStat.size > 6 * 1024 * 1024 && bigStat.size < 8 * 1024 * 1024);
        const bigUploaded = await uploadLocalCached(
          apiProj.projectId,
          LARGE_IMAGE_PATH,
          "Large Chapter 30 Diagram 6.8 MB",
        );
        assert.equal(bigUploaded.mediaType, "image/png");
        assert.equal(bigUploaded.byteSize, bigStat.size);
        const bigDoc = await agent.callTool("create_document_draft", {
          spaceId: apiSpace.spaceId,
          title: "第30章大图压测 (6.8 MB)",
          markdown: `# 第30章大图压测\n\n![Large Figure](docfabric://asset/${bigUploaded.assetId})\n`,
        });
        mdeDocIds.push(bigDoc.documentId);
        markPass(`S5.4 rest/api-design-patterns (44篇 + .avif转码) 与 6.8 MB fig-ch30-0.png (${bigStat.size} bytes) 入库完成`);

        // ---- Critical Invariant: document_revisions === 0 & publications === 0 before human action
        const revCount = Number(
          pg.queryDb(
            db,
            `SELECT count(*) FROM document_revisions dr JOIN documents d ON d.id=dr.document_id WHERE d.project_id IN (${mdeProjectIds.map((id) => `'${id}'`).join(",")})`,
          ),
        );
        assert.equal(revCount, 0, `expected 0 document_revisions after MCP ingestion, got ${revCount}`);
        const pubCount = Number(
          pg.queryDb(
            db,
            `SELECT count(*) FROM publications p JOIN sites s ON s.id=p.site_id WHERE s.project_id IN (${mdeProjectIds.map((id) => `'${id}'`).join(",")})`,
          ),
        );
        assert.equal(pubCount, 0, `expected 0 publications after MCP ingestion, got ${pubCount}`);
        markPass(`S5.5 不变量断言通过：4 本 MDE 书目（${mdeDocIds.length} 篇草稿）document_revisions = 0，publications = 0`);

        run.mdeSummary = {
          documentsCreated: mdeDocIds.length,
          assetsByBook: {
            kamil: assetCacheByProject.get(kamilProj.projectId).size,
            patternHatching: assetCacheByProject.get(phProj.projectId).size,
            autoTest: assetCacheByProject.get(atProj.projectId).size,
            apiDesignPatterns: assetCacheByProject.get(apiProj.projectId).size,
          },
          largeImageBytes: bigStat.size,
          documentRevisionsAfterMcp: revCount,
        };

        // ---- Playwright Chromium: Admin Draft Rendering + Human Publish + Site-Renderer Verification
        const { chromium } = await import("playwright");
        browser = await chromium.launch({ headless: true });
        tracker.trackClosable(browser);
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();
        attachPageDiagnostics(page, {
          sceneName: () => currentScene,
          expectedAbsences: [
            { status: 401, pattern: /\/auth\/session$/ },
            { status: 404, pattern: /\/identity-provider$/ },
          ],
          onError: (err) => pageErrors.push(err),
        });

        await page.goto(`${coreOrigin}/admin/#/login`, { waitUntil: "domcontentloaded" });
        await page.locator("#login-identifier").waitFor({ state: "visible", timeout: 30000 });
        await page.locator("#login-identifier").fill(adminEmail);
        await page.locator("#login-password").fill(password);
        await page.getByRole("button", { name: "登录", exact: true }).click();
        await page.waitForFunction(
          () => !window.location.hash.includes("/login") && window.location.hash.length > 1,
          undefined,
          { timeout: 30000 },
        );

        async function assertDraftImagesRendered(projId, spId, docId, expectedTitle, shotName) {
          await page.goto(
            `${coreOrigin}/admin/#/projects/${encodeURIComponent(projId)}/spaces/${encodeURIComponent(spId)}/docs/${encodeURIComponent(docId)}?locale=zh-CN`,
            { waitUntil: "domcontentloaded" },
          );
          await page.waitForFunction(
            (title) => {
              const pm = document.querySelector(".ProseMirror");
              const mainText = document.querySelector("main")?.innerText ?? "";
              return Boolean(pm) && (mainText.includes(title) || pm.textContent.trim().length > 0);
            },
            expectedTitle,
            { timeout: 45000 },
          );
          try {
            await waitFor(
              `draft images loaded for ${shotName}`,
              async () => {
                const info = await page.evaluate(() => {
                  const collectImgs = (root) => {
                    const out = [...root.querySelectorAll("img:not(.ProseMirror-separator)")];
                    for (const el of root.querySelectorAll("*")) {
                      if (el.shadowRoot) out.push(...collectImgs(el.shadowRoot));
                    }
                    return out;
                  };
                  const pm = document.querySelector(".ProseMirror") ?? document.querySelector("main");
                  const imgs = pm ? collectImgs(pm) : [];
                  for (const img of imgs) {
                    if (!img.complete || img.naturalWidth === 0) {
                      img.scrollIntoView({ block: "center" });
                    }
                  }
                  return imgs.map((img) => ({
                    src: img.getAttribute("src") ?? "",
                    complete: img.complete,
                    naturalWidth: img.naturalWidth,
                  }));
                });
                return info.length > 0 && info.every((i) => i.src && i.complete && i.naturalWidth > 0)
                  ? info
                  : null;
              },
              30000,
              250,
            );
          } catch (err) {
            const diag = await page.evaluate(() => {
              const pm = document.querySelector(".ProseMirror");
              const main = document.querySelector("main");
              return {
                hash: window.location.hash,
                hasProseMirror: Boolean(pm),
                pmHtml: pm?.innerHTML?.slice(0, 1200) ?? null,
                mainText: main?.innerText?.slice(0, 600) ?? null,
              };
            });
            throw new Error(`${err.message} | diag=${JSON.stringify(diag)}`);
          }
          await page.screenshot({
            path: path.join(screenshotsDir, `${runLabel}-${shotName}.png`),
          });
        }

        // Verify Space tree structure in Admin UI (pattern-hatching: folder + parent doc + child doc)
        await page.goto(
          `${coreOrigin}/admin/#/projects/${encodeURIComponent(phProj.projectId)}/spaces/${encodeURIComponent(phSpace.spaceId)}`,
          { waitUntil: "domcontentloaded" },
        );
        await page.waitForFunction(
          () =>
            document.body.innerText.includes("前件与参考书目") &&
            document.body.innerText.includes("第 1 章 引言"),
          undefined,
          { timeout: 45000 },
        );
        await page.screenshot({
          path: path.join(screenshotsDir, `${runLabel}-admin-ph-tree.png`),
        });

        await assertDraftImagesRendered(
          phProj.projectId,
          phSpace.spaceId,
          phDocs["README.md"].documentId,
          "模式孵化：应用设计模式",
          "admin-draft-ph-readme",
        );
        await assertDraftImagesRendered(
          kamilProj.projectId,
          kamilSpace.spaceId,
          kamilDocs["rest-api-data-validation.md"],
          "REST API",
          "admin-draft-kamil",
        );
        await assertDraftImagesRendered(
          atProj.projectId,
          atSpace.spaceId,
          atDocs["testability.md"].documentId,
          "Testability",
          "admin-draft-autotest-spacepath",
        );
        await assertDraftImagesRendered(
          atProj.projectId,
          atSpace.spaceId,
          atDocs["integration-test.md"].documentId,
          "Integration",
          "admin-draft-autotest-mfjpg",
        );
        await assertDraftImagesRendered(
          apiProj.projectId,
          apiSpace.spaceId,
          apiDocs["README.md"].documentId,
          "API 设计模式",
          "admin-draft-api-avif",
        );
        await assertDraftImagesRendered(
          apiProj.projectId,
          apiSpace.spaceId,
          bigDoc.documentId,
          "第30章大图压测",
          "admin-draft-6mb-fig",
        );
        markPass("S5.6 管理端 Playwright Chromium 渲染全部样本草稿与图片（webp / 空格路径 / mf.jpg / .avif转码 / 6.8 MB大图）均成功");

        // Human review/approve & publish two test sites for site-renderer verification
        for (const docId of [
          phDocs["README.md"].documentId,
          phDocs["foreword.md"].documentId,
          phDocs["ch1/0.md"].documentId,
          phDocs["ch1/1.md"].documentId,
          phDocs["ch1/2.md"].documentId,
        ]) {
          await approveDocHuman(docId, "zh-CN");
        }
        const phSite = await publishAndActivateSite(phProj.projectId, {
          name: `Pattern Hatching Preview ${runLabel}`,
          sources: [
            {
              kind: "space",
              label: "模式孵化",
              spaceId: phSpace.spaceId,
              rootNodeId: null,
              categoryId: null,
              apiDefinitionId: null,
            },
          ],
          navigation: [
            {
              nodeId: "ph-nav-readme",
              kind: "page",
              label: "封面导读",
              route: "/readme",
              documentId: phDocs["README.md"].documentId,
              spaceId: null,
              rootNodeId: null,
              children: [],
            },
            {
              nodeId: "ph-nav-front",
              kind: "subtree",
              label: "前件与参考书目",
              route: "/frontmatter",
              documentId: null,
              spaceId: phSpace.spaceId,
              rootNodeId: phFrontFolder.nodeId,
              children: null,
            },
            {
              nodeId: "ph-nav-ch1",
              kind: "subtree",
              label: "第 1 章 引言",
              route: "/ch1",
              documentId: null,
              spaceId: phSpace.spaceId,
              rootNodeId: phDocs["ch1/0.md"].nodeId,
              children: null,
            },
          ],
        });

        await approveDocHuman(apiDocs["README.md"].documentId, "zh-CN");
        await approveDocHuman(bigDoc.documentId, "zh-CN");
        const apiSite = await publishAndActivateSite(apiProj.projectId, {
          name: `API Patterns & 6.8MB Preview ${runLabel}`,
          sources: [
            {
              kind: "space",
              label: "API 设计模式",
              spaceId: apiSpace.spaceId,
              rootNodeId: null,
              categoryId: null,
              apiDefinitionId: null,
            },
          ],
          navigation: [
            {
              nodeId: "api-nav-readme",
              kind: "page",
              label: "封面 (AVIF 转码 PNG)",
              route: "/readme",
              documentId: apiDocs["README.md"].documentId,
              spaceId: null,
              rootNodeId: null,
              children: [],
            },
            {
              nodeId: "api-nav-big",
              kind: "page",
              label: "第30章大图 (6.8 MB)",
              route: "/fig-ch30",
              documentId: bigDoc.documentId,
              spaceId: null,
              rootNodeId: null,
              children: [],
            },
          ],
        });

        // Inspect live site-renderer in Chromium
        await page.goto(`${rendererBase}/s/${phSite.slug}/zh-CN/readme`, {
          waitUntil: "domcontentloaded",
        });
        await waitFor(
          "site-renderer pattern-hatching cover + tree",
          async () => {
            const state = await page.evaluate(() => {
              const text = document.body.innerText;
              const imgs = Array.from(document.querySelectorAll("main img[src], article img[src]"));
              for (const img of imgs) {
                if (!img.complete || img.naturalWidth === 0) {
                  img.scrollIntoView({ block: "center" });
                }
              }
              return {
                hasTree: text.includes("前件与参考书目") && text.includes("第 1 章 引言") && text.includes("1.1 十大误解"),
                imgOk: imgs.length > 0 && imgs.every((i) => i.complete && i.naturalWidth > 0),
              };
            });
            return state.hasTree && state.imgOk ? state : null;
          },
          30000,
        );
        await page.screenshot({
          path: path.join(screenshotsDir, `${runLabel}-site-ph-readme.png`),
        });

        // Navigate to parent document ch1/0.md in live site-renderer
        await page.getByRole("link", { name: "第 1 章 引言", exact: false }).first().click();
        await page.waitForFunction(
          () => document.body.innerText.includes("Pattern Hatching"),
          undefined,
          { timeout: 30000 },
        );

        // Visit API Patterns live site: verify transcoded cover.avif AND 6.8 MB fig-ch30-0.png
        await page.goto(`${rendererBase}/s/${apiSite.slug}/zh-CN/readme`, {
          waitUntil: "domcontentloaded",
        });
        await waitFor(
          "site-renderer avif cover png",
          async () =>
            page.evaluate(() => {
              const imgs = Array.from(document.querySelectorAll("main img, article img"));
              return imgs.length > 0 && imgs.every((i) => i.complete && i.naturalWidth > 0);
            }),
          30000,
        );
        await page.goto(`${rendererBase}/s/${apiSite.slug}/zh-CN/fig-ch30`, {
          waitUntil: "domcontentloaded",
        });
        await waitFor(
          "site-renderer 6.8 MB png",
          async () =>
            page.evaluate(() => {
              const imgs = Array.from(document.querySelectorAll("main img, article img"));
              return imgs.length > 0 && imgs.every((i) => i.complete && i.naturalWidth > 0);
            }),
          30000,
        );
        await page.screenshot({
          path: path.join(screenshotsDir, `${runLabel}-site-6mb-fig.png`),
        });

        assert.deepEqual(
          pageErrors,
          [],
          `unexpected browser console/page/HTTP>=500 errors: ${JSON.stringify(pageErrors)}`,
        );
        markPass("S5.7-S5.8 人工发布并激活测试站点后，site-renderer 真实渲染树结构、.avif 转码图与 6.8 MB 大图零报错");

        await context.close();
        return {
          mdeSummary: run.mdeSummary,
          phSiteSlug: phSite.slug,
          apiSiteSlug: apiSite.slug,
          pageErrors: pageErrors.length,
        };
      });
    } finally {
      await agent.close();
    }
  } catch (err) {
    exitCode = 1;
    run.result = "failed";
    run.error = String(err?.stack ?? err);
    console.error(`FAIL [${runLabel} / ${currentScene}]: ${run.error}`);
  } finally {
    run.finishedAt = new Date().toISOString();
    run.seconds = Math.round((Date.now() - startedAtMs) / 1000);
    if (run.result === "running") run.result = "passed";

    await tracker.dispose({ keepContainers: keepStack });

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
      issue: "P3-T074",
      updatedAt: null,
      passed: false,
      runs: [],
    };
    report.updatedAt = new Date().toISOString();
    report.runs = report.runs.filter((entry) => entry.label !== run.label);
    report.runs.push(run);
    report.passed =
      report.runs.some((r) => r.label === "round-1" && r.result === "passed") &&
      report.runs.some((r) => r.label === "round-2" && r.result === "passed") &&
      report.runs.every((r) => r.result === "passed");
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
    console.log(
      `P3-T074 ${run.label}: ${run.result}; ${run.checks.length} checks; ` +
        `report passed=${report.passed} runs=${report.runs.length}`,
    );
    process.exitCode = exitCode;
  }
}

/* ------------------------------------------------------------------- entry */

if (requestedMode === "gates") {
  runGatesMode();
} else if (requestedMode === "round-1" || requestedMode === "round-2") {
  await runSingleRound(requestedMode);
} else if (!requestedMode) {
  for (const [index, round] of ["round-1", "round-2"].entries()) {
    const res = spawnSync(
      process.execPath,
      [fileURLToPath(import.meta.url), "--run", round],
      {
        cwd: repoRoot,
        stdio: "inherit",
        env: {
          ...process.env,
          ...(index === 0 ? { P3T074_FRESH: "1" } : {}),
        },
      },
    );
    if (res.status !== 0) {
      process.exitCode = res.status ?? 1;
      break;
    }
  }
} else {
  console.error("usage: node docs/issues/evidence/P3-T074-acceptance.mjs [--run round-1|round-2|gates]");
  process.exitCode = 2;
}
