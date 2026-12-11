// @ts-nocheck
// P3-T062: P3-E13（Go CLI 与 CI/CD 集成）真实隔离全栈验收
//
// 每轮独立创建、退出即清理：
//   * 一次性 PostgreSQL 17.2（deploy/compose.yaml 锁定摘要），空库 0001..0004
//   * 一次性 RustFS（一次性 bucket）
//   * 一次性 Meilisearch v1.55
//   * 真实 Go Core / Worker / identity-bootstrap
//   * 真实 site-renderer multi-site（含 /s/{slug}/_mcp）
//   * 构建后的 docfabric CLI（api push / doc sync / site build / mcp）
//
// 场景：
//   S1 CLI 构建、版本与帮助
//   S2 api push（preflight / 创建身份 / 修订导入 / read_only 403）
//   S3 doc sync 单文件（dry-run 零写入 + 草稿创建 + 零 Revision）
//   S4 doc sync 目录归档（确定性 ZIP + Worker 导入 + importResult）
//   S5 site build（候选构建成功 + Active Publication 不变）
//   S6 管理侧 mcp 桥接（read_only 11 工具 + 写工具拒写）
//   S7 公开读者侧 mcp 桥接（6 工具 + get_site_info）
//   S8 受限读者侧 mcp 桥接（无 Token 401 + 有 Token 成功）
//   S9 CI 模板存在性 / 命令一致 / 零发布控制动词
//
// 机读报告：docs/issues/evidence/P3-T062-report.json（多轮追加 runs[]）

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";
import {
  createResourceTracker,
  freePort,
  repoRoot,
  startMeilisearch,
  startPostgres,
  startRustfsWithBucket,
  waitFor,
} from "../../../scripts/acceptance-harness.mjs";

const root = repoRoot;
const tag = `docfabric-p3t062-${process.pid}`;
const pgContainer = `${tag}-pg`;
const storageContainer = `${tag}-storage`;
const meiliContainer = `${tag}-meili`;
const db = "p3t062";
const bucket = `docfabric-p3t062-${process.pid}`;

const orgId = "org-p3t062";
const projectId = "prj-p3t062";
const spaceId = "spc-p3t062";
const restrictedSpaceId = "spc-p3t062-restricted";
const adminUserId = "p3t062-admin";
const adminEmail = "p3t062-admin@example.com";
const password = "DocFabric-P3-T062-Pass!";
const marker = "P3T062CLIMARKER";

const evidenceDir = path.resolve(root, "docs/issues/evidence");
const reportPath = path.join(evidenceDir, "P3-T062-report.json");
const runLabel = process.env.P3T062_RUN_LABEL ?? null;
const freshReport = process.env.P3T062_FRESH === "1";
const keepStack = process.env.P3T062_KEEP_STACK === "1";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p3t062-"));
const migrations = loadMigrations();

const goBin = fs.existsSync("/Users/xiaogang/sdk/go1.25.5/bin/go")
  ? "/Users/xiaogang/sdk/go1.25.5/bin/go"
  : "go";
const basePathEnv = [
  goBin === "go" ? "" : path.dirname(goBin),
  "/Users/xiaogang/sdk/go1.25.5/bin",
  "/opt/homebrew/bin",
  "/usr/local/bin",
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
    /* ignore missing report */
  }
  return null;
}

const run = {
  label: runLabel,
  startedAt: new Date().toISOString(),
  startedAtMs: Date.now(),
  finishedAt: null,
  result: "running",
  environment: {},
  checks: [],
  scenes: [],
  error: null,
};

const elapsed = () => `${((Date.now() - run.startedAtMs) / 1000).toFixed(1)}s`;
function markPass(label, detail = null) {
  run.checks.push({ label, status: "pass", detail });
  console.log(`PASS (${run.checks.length}) [${elapsed()}]: ${label}`);
}

const tracker = createResourceTracker();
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
  const detail = result.stderr || result.stdout || "";
  assert.equal(
    result.status,
    0,
    `${bin} ${args.join(" ")} failed (exit ${result.status}):\n${detail.slice(-4000)}`,
  );
  return (result.stdout ?? "").trim();
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (value) =>
  crypto.createHash("sha256").update(value).digest("hex");

/* ------------------------------------------------------------------- http */

let idempotency = 0;
async function api(token, method, route, body, extra = {}) {
  const headers = { ...extra };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && method !== "HEAD" && !headers["Idempotency-Key"]) {
    idempotency += 1;
    headers["Idempotency-Key"] =
      `p3t062-${String(idempotency).padStart(4, "0")}-${crypto.randomUUID()}`;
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
  const result = await api(token, method, route, body, extra);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${route} -> ${result.status}: ${result.raw.slice(0, 800)}`,
  );
  return result;
};

/* ------------------------------------------------------------- KDoc builders */

const text = (value) => ({ type: "text", text: value });
const p = (id, value) => ({
  type: "paragraph",
  id,
  content: [text(value)],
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

/* --------------------------------------------------------------- CLI runner */

let cliBin;
function cliEnv(token) {
  return {
    ...process.env,
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
    DOCFABRIC_BASE_URL: coreOrigin,
    DOCFABRIC_TOKEN: token ?? "",
    DOCFABRIC_CONFIG: path.join(temp, "missing-config.json"),
  };
}
function runCli(args, { token, input } = {}) {
  return spawnSync(cliBin, args, {
    cwd: root,
    env: cliEnv(token),
    input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}
function cliJSON(result, label) {
  assert.equal(
    result.status,
    0,
    `${label} exit ${result.status}: ${result.stderr || result.stdout}`,
  );
  const lines = result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  assert.equal(lines.length, 1, `${label} stdout lines=${lines.length}: ${result.stdout}`);
  return JSON.parse(lines[0]);
}
function bridgeLines(result, label) {
  assert.equal(
    result.status,
    0,
    `${label} exit ${result.status}: ${result.stderr}`,
  );
  return result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/* ------------------------------------------------------------- stack setup */

let pg;
let storageState;
let meiliBase;
let meiliKey;
let pgPort;
let coreOrigin;
let coreBase;
let rendererBase;
let rendererSecret;
let adminToken;
let readOnlyToken;
let publicSite;
let publicPublication;
let restrictedSite;
let restrictedPublication;
let cliVersion = "p3t062";

function buildWorkspaceArtifacts() {
  const steps = [];
  const execStep = (label, cmd, args, opts = {}) => {
    const started = Date.now();
    const result = spawnSync(cmd, args, {
      cwd: opts.cwd ?? root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        PATH: basePathEnv,
        GOTOOLCHAIN: "local",
        ...(opts.env ?? {}),
      },
    });
    steps.push({
      label,
      exitCode: result.status,
      seconds: Math.round((Date.now() - started) / 1000),
    });
    assert.equal(
      result.status,
      0,
      `${label} failed (exit ${result.status}):\n${(result.stderr || result.stdout).slice(-4000)}`,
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

  const serverBin = path.join(temp, "docfabric-server");
  const workerBin = path.join(temp, "docfabric-worker");
  const bootstrapBin = path.join(temp, "identity-bootstrap");
  cliBin = path.join(temp, "docfabric");
  const backend = path.join(root, "backend");
  execStep("go-server", goBin, ["build", "-o", serverBin, "./cmd/server"], {
    cwd: backend,
  });
  execStep("go-worker", goBin, ["build", "-o", workerBin, "./cmd/worker"], {
    cwd: backend,
  });
  execStep(
    "go-bootstrap",
    goBin,
    ["build", "-o", bootstrapBin, "./cmd/identity-bootstrap"],
    { cwd: backend },
  );
  execStep(
    "go-cli",
    goBin,
    [
      "build",
      "-trimpath",
      "-ldflags",
      `-s -w -X main.version=${cliVersion}`,
      "-o",
      cliBin,
      "./cmd/docfabric",
    ],
    { cwd: backend },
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

async function createApprovedDocument({ space, title, audience = "Public", markerValue }) {
  const created = await ok(adminToken, "POST", `/spaces/${space}/documents`, {
    locale: "en",
    title,
    audience,
    body: kdoc(
      heading(`h-${markerValue}`, 1, title),
      p(`p-${markerValue}`, `${markerValue} ${marker}`),
    ),
  });
  const documentId = created.body.documentId;
  const draft = await ok(
    adminToken,
    "GET",
    `/documents/${documentId}/draft?locale=en`,
  );
  const frozen = await ok(
    adminToken,
    "POST",
    `/documents/${documentId}/revisions?locale=en`,
    {
      expectedWorkingCopyVersion: draft.body.workingCopyVersion,
      expectedApprovedRevision: draft.body.approvedRevision ?? null,
    },
  );
  const revision = frozen.body.revision;
  const editorial = await ok(
    adminToken,
    "GET",
    `/documents/${documentId}/editorial?locale=en`,
  );
  await ok(
    adminToken,
    "POST",
    `/documents/${documentId}/editorial?locale=en`,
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
    `/documents/${documentId}/editorial?locale=en`,
  );
  await ok(
    adminToken,
    "POST",
    `/documents/${documentId}/editorial?locale=en`,
    {
      action: "approve",
      revision,
      expectedApprovedRevision: review.body.approvedRevision ?? null,
      reason: "P3-T062 CLI acceptance",
    },
    { "If-Match": review.etag },
  );
  return { documentId, revision };
}

async function createSite(name, ownerUserId, template) {
  const created = await ok(adminToken, "POST", `/projects/${projectId}/sites`, {
    name,
    template,
    ownerUserId,
  });
  const siteId = created.body.siteId;
  const read = await ok(adminToken, "GET", `/sites/${siteId}`);
  return { siteId, slug: read.body.slug };
}

async function configureSite(site, { name, accessMode, sources, navigation }) {
  const read = await ok(adminToken, "GET", `/sites/${site.siteId}`);
  const draft = {
    ...read.body.draft,
    name,
    accessMode,
    enabledLocales: ["en"],
    defaultLocale: "en",
    missingLocalePolicy: "hide",
    fallbackLocale: null,
  };
  await ok(adminToken, "PUT", `/sites/${site.siteId}/draft`, draft, {
    "If-Match": read.etag,
  });
  const currentSources = await ok(
    adminToken,
    "GET",
    `/sites/${site.siteId}/sources`,
  );
  await ok(adminToken, "PUT", `/sites/${site.siteId}/sources`, { sources }, {
    "If-Match": currentSources.etag,
  });
  const currentNavigation = await ok(
    adminToken,
    "GET",
    `/sites/${site.siteId}/navigation`,
  );
  await ok(
    adminToken,
    "PUT",
    `/sites/${site.siteId}/navigation`,
    { nodes: navigation },
    { "If-Match": currentNavigation.etag },
  );
}

async function waitBuild(siteId, buildId) {
  return waitFor(
    `build ${buildId} succeeded`,
    async () => {
      const detail = await api(
        adminToken,
        "GET",
        `/sites/${siteId}/builds/${buildId}`,
      );
      if (detail.status === 200 && detail.body.state === "failed") {
        throw new Error(
          `build failed: ${JSON.stringify(detail.body).slice(0, 1200)}`,
        );
      }
      return detail.status === 200 && detail.body.state === "succeeded"
        ? detail.body
        : null;
    },
    240000,
    500,
  );
}

async function publishAndActivate(site, { restricted = false } = {}) {
  const snapshot = await ok(
    adminToken,
    "POST",
    `/sites/${site.siteId}/publications`,
    {},
  );
  const publicationId = snapshot.body.publicationId;
  const build = await ok(
    adminToken,
    "POST",
    `/sites/${site.siteId}/publications/${publicationId}/builds`,
    { retryOf: null },
  );
  await waitBuild(site.siteId, build.body.buildId);
  const comparison = await ok(
    adminToken,
    "GET",
    `/sites/${site.siteId}/builds/${build.body.buildId}/activation`,
  );
  await ok(
    adminToken,
    "POST",
    `/sites/${site.siteId}/builds/${build.body.buildId}/activation`,
    { confirmed: true, comparisonToken: comparison.body.comparisonToken },
  );
  await waitFor(
    "active publication head",
    async () => {
      const head = await api(
        adminToken,
        "GET",
        `/public/sites/${site.siteId}/publication`,
      );
      return head.status === 200 && head.body.publicationId === publicationId
        ? head.body
        : null;
    },
    30000,
    300,
  );
  if (!restricted) {
    await waitFor(
      "renderer public route",
      async () => {
        try {
          return (await fetch(`${rendererBase}/s/${site.slug}/`)).ok;
        } catch {
          return false;
        }
      },
      60000,
      300,
    );
  }
  return { publicationId, buildId: build.body.buildId };
}

/* ------------------------------------------------------------------ scenes */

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
  } catch (error) {
    entry.status = "fail";
    entry.error = String(error?.stack ?? error);
    throw error;
  } finally {
    scenes.push(entry);
    run.scenes = scenes;
  }
}

/* ==================================================================== main */

let exitCode = 0;
try {
  /* ---------------------------------------------------------- S1 CLI build */
  await scene(1, "CLI 构建、版本与帮助", async () => {
    command("docker", ["version"]);
    pg = await startPostgres(tracker, pgContainer);
    pgPort = pg.port;
    await pg.createDb(db);
    await pg.applySQL(db, migrationSQL(migrations));
    run.environment.postgres = {
      container: pgContainer,
      port: pgPort,
      tables: Number(pg.queryDb(db, "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")),
    };
    markPass("一次性 PostgreSQL 就绪，0001..0004 迁移完成");

    storageState = await startRustfsWithBucket(
      tracker,
      storageContainer,
      bucket,
    );
    run.environment.rustfs = { container: storageContainer, bucket };
    markPass("一次性 RustFS 与 bucket 就绪");

    const meili = await startMeilisearch(tracker, meiliContainer);
    meiliBase = meili.baseUrl;
    meiliKey = meili.masterKey;
    run.environment.meilisearch = { container: meiliContainer, port: meili.port };
    markPass("一次性 Meilisearch v1.55 就绪");

    coreOrigin = `http://127.0.0.1:${await freePort()}`;
    coreBase = `${coreOrigin}/api/v1`;
    rendererBase = `http://127.0.0.1:${await freePort()}`;
    rendererSecret = `p3t062-renderer-${crypto.randomBytes(12).toString("hex")}`;
    const sharedEnv = {
      PGHOST: "127.0.0.1",
      PGPORT: pgPort,
      PGUSER: "postgres",
      PGDATABASE: db,
      PGSSLMODE: "disable",
      ...storageState.env,
      DOCFABRIC_S3_BUCKET: bucket,
      DOCFABRIC_S3_PREFIX: "p3t062/",
      DOCFABRIC_SESSION_COOKIE_SECURE: "false",
      DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
      DOCFABRIC_CONSOLE_ORIGINS: coreOrigin,
      DOCFABRIC_MEILISEARCH_URL: meiliBase,
      DOCFABRIC_MEILISEARCH_API_KEY: meiliKey,
      DOCFABRIC_RENDERER_PUBLIC_URL: rendererBase,
      DOCFABRIC_RENDERER_INTERNAL_URL: rendererBase,
      DOCFABRIC_RENDERER_ROUTING_MODE: "path",
      DOCFABRIC_RENDERER_SECRET: rendererSecret,
      DOCFABRIC_RENDERER_ALLOW_LOOPBACK: "true",
      DOCFABRIC_AI_ALLOW_LOOPBACK: "true",
      DOCFABRIC_AI_ALLOW_PRIVATE: "true",
    };
    const built = buildWorkspaceArtifacts();
    run.environment.builds = built.steps;
    markPass("真实 Core/Worker/identity-bootstrap、CLI 与 site-renderer 构建完成");

    const bootstrap = JSON.parse(
      command(
        built.bootstrapBin,
        [
          "--user-id",
          adminUserId,
          "--organization-id",
          orgId,
          "--display-name",
          "P3T062 Admin",
          "--organization-name",
          "P3E13 CLI 验收组织",
          "--email",
          adminEmail,
          "--password",
          password,
          "--expires-in",
          "2h",
        ],
        {
          cwd: path.join(root, "backend"),
          env: { ...process.env, PATH: basePathEnv, GOTOOLCHAIN: "local", ...sharedEnv },
        },
      ),
    );
    adminToken = bootstrap.bearerToken;
    pg.queryDb(
      db,
      `UPDATE users SET must_change_password=false WHERE id='${adminUserId}';
       UPDATE organization_memberships SET role='administrator' WHERE user_id='${adminUserId}' AND organization_id='${orgId}';
       INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
         VALUES ('${projectId}','${orgId}','P3-E13 CLI 验收项目','en','p3t062-prj-mv');
       INSERT INTO project_memberships(project_id,user_id,role)
         VALUES ('${projectId}','${adminUserId}','administrator');
       INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug) VALUES
         ('${spaceId}','${projectId}','CLI 公开空间','en','inherit','p3t062-public'),
         ('${restrictedSpaceId}','${projectId}','CLI 受限空间','en','inherit','p3t062-restricted');`,
    );
    markPass("身份 bootstrap、Project/Space 与管理员成员关系就绪");

    tracker.startProcess("core", built.serverBin, [], {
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
    markPass("真实 Go Core 就绪");

    tracker.startProcess("worker", built.workerBin, [], {
      cwd: path.join(root, "backend"),
      env: {
        ...process.env,
        PATH: basePathEnv,
        GOTOOLCHAIN: "local",
        ...sharedEnv,
        DOCFABRIC_WORKER_POLL_INTERVAL: "150ms",
        DOCFABRIC_WORKER_TRANSFER_CONCURRENCY: "2",
        DOCFABRIC_EXPORT_TIMEOUT: "5m",
      },
    });
    markPass("真实 Go Worker 就绪");

    tracker.startProcess("renderer", process.execPath, ["dist/server/entry.mjs"], {
      cwd: path.join(root, "apps/site-renderer"),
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
      "renderer ready",
      async () => {
        try {
          return (await fetch(`${rendererBase}/_healthz`)).ok;
        } catch {
          return false;
        }
      },
      120000,
    );
    markPass("真实 site-renderer 就绪（multi-site）");

    const versionResult = runCli(["--version"]);
    assert.equal(versionResult.status, 0);
    assert.match(versionResult.stdout, new RegExp(cliVersion));
    const helpResult = runCli(["--help"]);
    assert.equal(helpResult.status, 0);
    assert.match(helpResult.stdout, /api push/);
    assert.match(helpResult.stdout, /doc sync/);
    assert.match(helpResult.stdout, /site build/);
    assert.match(helpResult.stdout, /mcp/);
    run.environment.cli = { version: versionResult.stdout.trim(), binary: "docfabric" };
    return { cli: versionResult.stdout.trim() };
  });

  /* ------------------------------------------------------------- S2 api push */
  await scene(2, "api push 预检、身份创建、修订导入与 read_only 403", async () => {
    const openapiPath = path.join(temp, "openapi.yaml");
    const openapi = [
      "openapi: 3.0.3",
      "info:",
      "  title: P3T062 API",
      "  version: 1.0.0",
      "paths:",
      "  /health:",
      "    get:",
      "      operationId: getHealth",
      "      responses:",
      "        '200':",
      "          description: OK",
      "",
    ].join("\n");
    fs.writeFileSync(openapiPath, openapi);

    const missingIdentity = runCli([
      "--json",
      "api",
      "push",
      "--file",
      openapiPath,
      "--project",
      projectId,
      "--slug",
      "p3t062-api",
      "--preflight-only",
    ], { token: adminToken });
    assert.equal(
      missingIdentity.status,
      2,
      missingIdentity.stderr || missingIdentity.stdout,
    );
    markPass("api push: 未指定 --create 时不会静默创建身份");

    const created = cliJSON(
      runCli([
        "--json",
        "api",
        "push",
        "--file",
        openapiPath,
        "--project",
        projectId,
        "--slug",
        "p3t062-api",
        "--name",
        "P3T062 API",
        "--create",
      ], { token: adminToken }),
      "api push create",
    );
    assert.equal(created.ok, true);
    assert.equal(created.revision, 1);
    assert.equal(created.publicationTouched, false);
    assert.equal(created.createdIdentity, true);
    markPass(`api push: 创建身份并导入修订 revision=${created.revision}`);

    const updated = openapi.replace("version: 1.0.0", "version: 1.1.0");
    fs.writeFileSync(openapiPath, updated);
    const second = cliJSON(
      runCli([
        "--json",
        "api",
        "push",
        "--file",
        openapiPath,
        "--api-definition",
        created.apiDefinitionId,
      ], { token: adminToken }),
      "api push second revision",
    );
    assert.equal(second.revision, 2);
    markPass("api push: 同一身份修订递增至 2，零 Publication 变更");

    const repository = await ok(
      adminToken,
      "GET",
      `/projects/${projectId}/api-definitions`,
    );
    assert.ok(
      repository.body.items.some(
        (item) => item.apiDefinitionId === created.apiDefinitionId,
      ),
      "created API definition not listed",
    );

    const readOnly = await ok(
      adminToken,
      "POST",
      `/organizations/${orgId}/api-tokens`,
      {
        name: "P3T062 read_only",
        userId: adminUserId,
        expiresInDays: 1,
        accessScope: "read_only",
      },
    );
    readOnlyToken = readOnly.body.token;
    assert.equal(readOnly.body.apiToken.accessScope, "read_only");

    const forbidden = runCli(
      [
        "--json",
        "api",
        "push",
        "--file",
        openapiPath,
        "--api-definition",
        created.apiDefinitionId,
        "--preflight-only",
      ],
      { token: readOnlyToken },
    );
    assert.equal(forbidden.status, 4, forbidden.stderr || forbidden.stdout);
    const forbiddenPayload = JSON.parse(forbidden.stdout.trim());
    assert.equal(forbiddenPayload.error.status, 403);
    markPass("api push: read_only 令牌 preflight 被 403 阻断（退出码 4）");

    return {
      apiDefinitionId: created.apiDefinitionId,
      revisions: [created.revision, second.revision],
    };
  });

  /* ------------------------------------------------------------ S3 doc sync */
  await scene(3, "doc sync 单文件：dry-run 零写入与草稿创建", async () => {
    const before = Number(
      pg.queryDb(db, `SELECT count(*) FROM documents WHERE space_id='${spaceId}'`),
    );
    const file = path.join(temp, "quickstart.md");
    fs.writeFileSync(
      file,
      `# P3T062 Quickstart\n\n${marker} single-file draft.\n`,
    );
    const dry = cliJSON(
      runCli([
        "--json",
        "doc",
        "sync",
        file,
        "--space",
        spaceId,
        "--locale",
        "en",
        "--audience",
        "Internal",
        "--dry-run",
      ], { token: adminToken }),
      "doc sync dry-run",
    );
    assert.equal(dry.dryRun, true);
    assert.equal(dry.mode, "single");
    const afterDry = Number(
      pg.queryDb(db, `SELECT count(*) FROM documents WHERE space_id='${spaceId}'`),
    );
    assert.equal(afterDry, before, "dry-run wrote a document");
    markPass("doc sync: 单文件 dry-run 零写入");

    const created = cliJSON(
      runCli([
        "--json",
        "doc",
        "sync",
        file,
        "--space",
        spaceId,
        "--locale",
        "en",
        "--audience",
        "Internal",
        "--title",
        "P3T062 Quickstart",
      ], { token: adminToken }),
      "doc sync single commit",
    );
    assert.equal(created.ok, true);
    assert.equal(created.mode, "single");
    assert.ok(created.document.documentId);
    assert.equal(typeof created.document.workingCopyVersion, "string");
    assert.ok(created.document.workingCopyVersion.length > 0);
    const after = Number(
      pg.queryDb(db, `SELECT count(*) FROM documents WHERE space_id='${spaceId}'`),
    );
    assert.equal(after, before + 1);
    const revisions = Number(
      pg.queryDb(
        db,
        `SELECT count(*) FROM document_revisions WHERE document_id='${created.document.documentId}'`,
      ),
    );
    assert.equal(revisions, 0, "doc sync must not create a Revision");
    const document = await ok(
      adminToken,
      "GET",
      `/documents/${created.document.documentId}`,
    );
    const variant = (document.body.variants ?? []).find(
      (item) => item.locale === "en",
    );
    assert.ok(variant, "document variant en missing");
    assert.equal(variant.approvedRevision ?? null, null);
    assert.equal(variant.editorialState, "draft");
    markPass("doc sync: 创建草稿 Document，零 Revision / 零提审 / 零发布");
    return { documentId: created.document.documentId };
  });

  /* -------------------------------------------------------- S4 doc archive */
  await scene(4, "doc sync 目录归档：确定性 ZIP、Worker 导入与 importResult", async () => {
    const directory = path.join(temp, "docs");
    fs.mkdirSync(path.join(directory, "guides"), { recursive: true });
    fs.writeFileSync(
      path.join(directory, "index.md"),
      `# P3T062 Index\n\n${marker} archive index.\n`,
    );
    fs.writeFileSync(
      path.join(directory, "guides", "advanced.md"),
      `# P3T062 Advanced\n\n${marker} archive advanced.\n`,
    );
    fs.writeFileSync(path.join(directory, ".hidden.md"), "# hidden\n");
    fs.writeFileSync(path.join(directory, "ignored.txt"), "ignored\n");

    const before = Number(
      pg.queryDb(db, `SELECT count(*) FROM documents WHERE space_id='${spaceId}'`),
    );
    const result = cliJSON(
      runCli([
        "--json",
        "doc",
        "sync",
        directory,
        "--space",
        spaceId,
        "--locale",
        "en",
        "--audience",
        "Internal",
        "--timeout",
        "5m",
        "--interval",
        "500ms",
      ], { token: adminToken }),
      "doc sync directory",
    );
    assert.equal(result.ok, true);
    assert.equal(result.mode, "archive");
    assert.equal(result.job.status, "succeeded");
    assert.equal(result.importResult.documentsCreated, 2);
    const after = Number(
      pg.queryDb(db, `SELECT count(*) FROM documents WHERE space_id='${spaceId}'`),
    );
    assert.equal(after, before + 2);
    const revisions = Number(
      pg.queryDb(
        db,
        `SELECT count(*) FROM document_revisions dr JOIN documents d ON d.id=dr.document_id WHERE d.space_id='${spaceId}'`,
      ),
    );
    assert.equal(revisions, 0, "archive import must not create Revisions");
    markPass("doc sync: 目录归档经 Worker 导入 2 篇草稿，零 Revision");
    return {
      jobId: result.job.jobId,
      importResult: result.importResult,
    };
  });

  /* ------------------------------------------------------------ S5 site build */
  await scene(5, "site build 候选构建成功且 Active Publication 不变", async () => {
    const publicDocument = await createApprovedDocument({
      space: spaceId,
      title: "P3T062 Public Guide",
      audience: "Public",
      markerValue: "public-guide",
    });
    publicSite = await createSite(
      "P3T062 Public Site",
      adminUserId,
      "help-center",
    );
    await configureSite(publicSite, {
      name: "P3T062 Public Site",
      accessMode: "public",
      sources: [
        {
          kind: "space",
          label: "CLI 公开空间",
          spaceId,
          rootNodeId: null,
          categoryId: null,
          apiDefinitionId: null,
        },
      ],
      navigation: [
        {
          nodeId: "p3t062-nav-guide",
          kind: "page",
          label: "Public Guide",
          route: "/public-guide",
          documentId: publicDocument.documentId,
          spaceId: null,
          rootNodeId: null,
          children: [],
        },
      ],
    });
    publicPublication = await publishAndActivate(publicSite);
    markPass(`公开站点发布激活 publication=${publicPublication.publicationId}`);

    const before = await ok(
      adminToken,
      "GET",
      `/public/sites/${publicSite.siteId}/publication`,
    );
    const build = cliJSON(
      runCli([
        "--json",
        "site",
        "build",
        "--site",
        publicSite.siteId,
        "--publication",
        publicPublication.publicationId,
        "--timeout",
        "5m",
        "--interval",
        "500ms",
      ], { token: adminToken }),
      "site build",
    );
    assert.equal(build.ok, true);
    assert.equal(build.state, "succeeded");
    assert.equal(build.activationChanged, false);
    const after = await ok(
      adminToken,
      "GET",
      `/public/sites/${publicSite.siteId}/publication`,
    );
    assert.equal(after.body.publicationId, before.body.publicationId);
    markPass(
      `site build: 候选构建 ${build.buildId} succeeded，Active Publication 保持 ${before.body.publicationId}`,
    );
    return { buildId: build.buildId, publicationId: before.body.publicationId };
  });

  /* --------------------------------------------------------- S6 admin MCP */
  await scene(6, "管理侧 mcp 桥接：read_only 11 工具与写工具拒写", async () => {
    const input = [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "p3t062", version: "1.0.0" },
        },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "list_projects", arguments: { limit: 10 } },
      },
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "create_document_draft",
          arguments: {
            spaceId,
            title: "should-not-create",
            markdown: "# should not create\n",
          },
        },
      },
    ]
      .map((message) => JSON.stringify(message))
      .join("\n");
    const result = runCli(
      ["mcp", "--endpoint", `${coreOrigin}/mcp/v1`],
      { token: readOnlyToken, input: input + "\n" },
    );
    const responses = bridgeLines(result, "admin mcp bridge");
    assert.equal(responses.length, 4);
    const initialize = responses.find((message) => message.id === 1);
    assert.equal(initialize.result.serverInfo.name, "docfabric-admin-mcp");
    const tools = responses.find((message) => message.id === 2).result.tools;
    assert.equal(tools.length, 11);
    assert.ok(!tools.some((tool) => tool.name === "create_document_draft"));
    const projects = responses.find((message) => message.id === 3).result;
    assert.equal(projects.isError === true, false);
    const write = responses.find((message) => message.id === 4).result;
    assert.equal(write.isError, true);
    assert.equal(write.structuredContent.code, "TOKEN_SCOPE_READ_ONLY");
    assert.ok(!result.stdout.includes(readOnlyToken));
    markPass("管理侧 mcp: initialize / 11 只读工具 / list_projects / 写工具 TOKEN_SCOPE_READ_ONLY");
    return { tools: tools.length, writeCode: write.structuredContent.code };
  });

  /* ------------------------------------------------------- S7 reader public */
  await scene(7, "公开读者侧 mcp 桥接：6 工具与 get_site_info", async () => {
    const input = [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "p3t062", version: "1.0.0" },
        },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "get_site_info", arguments: {} },
      },
    ]
      .map((message) => JSON.stringify(message))
      .join("\n");
    const result = runCli(
      ["mcp", "--endpoint", `${rendererBase}/s/${publicSite.slug}/_mcp`],
      { input: input + "\n" },
    );
    const responses = bridgeLines(result, "reader mcp bridge");
    // initialize + tools/list + get_site_info; the notification has no output.
    assert.equal(responses.length, 3);
    const initialize = responses.find((message) => message.id === 1);
    assert.equal(initialize.result.serverInfo.name, "docfabric-reader-mcp");
    const tools = responses.find((message) => message.id === 2).result.tools;
    assert.equal(tools.length, 6);
    const info = responses.find((message) => message.id === 3).result;
    assert.equal(info.isError === true, false);
    assert.ok(info.structuredContent.name);
    assert.ok(!JSON.stringify(info.structuredContent).includes(publicSite.siteId));
    markPass("公开读者侧 mcp: initialize / 6 工具 / get_site_info 零内部 ID");
    return { tools: tools.length };
  });

  /* ----------------------------------------------------- S8 reader restricted */
  await scene(8, "受限读者侧 mcp 桥接：无 Token 401 与有 Token 成功", async () => {
    const secretDocument = await createApprovedDocument({
      space: restrictedSpaceId,
      title: "P3T062 Secret Guide",
      audience: "Internal",
      markerValue: "secret-guide",
    });
    restrictedSite = await createSite(
      "P3T062 Restricted Site",
      adminUserId,
      "internal-knowledge",
    );
    await configureSite(restrictedSite, {
      name: "P3T062 Restricted Site",
      accessMode: "restricted",
      sources: [
        {
          kind: "space",
          label: "CLI 受限空间",
          spaceId: restrictedSpaceId,
          rootNodeId: null,
          categoryId: null,
          apiDefinitionId: null,
        },
      ],
      navigation: [
        {
          nodeId: "p3t062-nav-secret",
          kind: "page",
          label: "Secret Guide",
          route: "/secret-guide",
          documentId: secretDocument.documentId,
          spaceId: null,
          rootNodeId: null,
          children: [],
        },
      ],
    });
    restrictedPublication = await publishAndActivate(restrictedSite, { restricted: true });

    const request = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "p3t062", version: "1.0.0" },
      },
    });
    const anonymous = runCli(
      ["mcp", "--endpoint", `${rendererBase}/s/${restrictedSite.slug}/_mcp`],
      { input: request + "\n" },
    );
    const anonymousResponses = bridgeLines(anonymous, "restricted anonymous mcp");
    assert.equal(anonymousResponses.length, 1);
    assert.equal(anonymousResponses[0].error.code, -32000);
    assert.equal(anonymousResponses[0].error.data.status, 401);
    assert.ok(!anonymous.stdout.includes("P3T062 Secret Guide"));

    const authorized = runCli(
      ["mcp", "--endpoint", `${rendererBase}/s/${restrictedSite.slug}/_mcp`],
      { token: adminToken, input: request + "\n" },
    );
    const authorizedResponses = bridgeLines(authorized, "restricted authorized mcp");
    assert.equal(authorizedResponses.length, 1);
    assert.equal(authorizedResponses[0].result.serverInfo.name, "docfabric-reader-mcp");
    markPass("受限读者侧 mcp: 未认证 401 错误封套、管理员 Token 成功、零正文泄露");
    return { publicationId: restrictedPublication.publicationId };
  });

  /* ------------------------------------------------------------- S9 CI files */
  await scene(9, "CI 模板存在性、命令一致与零发布控制动词", async () => {
    const files = [
      ".github/workflows/cli-ci.yml",
      ".github/workflows/docfabric-publish.yml",
      ".gitea/workflows/cli-ci.yml",
      ".gitea/workflows/docfabric-publish.yml",
    ];
    for (const file of files) {
      const content = fs.readFileSync(path.join(root, file), "utf8");
      assert.ok(content.length > 0, `${file} is empty`);
      assert.ok(!/activateSitePublication|rollbackSitePublication|approveRevision|purge/.test(content), `${file} contains a release-control command`);
    }
    const githubPublish = fs.readFileSync(
      path.join(root, ".github/workflows/docfabric-publish.yml"),
      "utf8",
    );
    const giteaPublish = fs.readFileSync(
      path.join(root, ".gitea/workflows/docfabric-publish.yml"),
      "utf8",
    );
    for (const content of [githubPublish, giteaPublish]) {
      assert.match(content, /api push/);
      assert.match(content, /doc sync/);
      assert.match(content, /site build/);
      assert.match(content, /DOCFABRIC_TOKEN/);
    }
    markPass("CI: 4 个模板存在、命令一致、Token 经环境注入、零发布控制动词");
    return { files: files.length };
  });
} catch (error) {
  exitCode = 1;
  run.result = "failed";
  run.error = String(error?.stack ?? error);
  console.error(`FAIL [${currentScene}]: ${run.error}`);
} finally {
  run.finishedAt = new Date().toISOString();
  run.seconds = Math.round((Date.now() - run.startedAtMs) / 1000);
  if (run.result === "running") run.result = "passed";

  await tracker.dispose({ keepContainers: keepStack });

  const report = loadReport() ?? {
    schemaVersion: 1,
    updatedAt: null,
    passed: false,
    runs: [],
  };
  report.updatedAt = new Date().toISOString();
  report.runs = report.runs.filter((entry) => entry.label !== run.label);
  report.runs.push(run);
  report.passed =
    report.runs.length >= 2 &&
    report.runs.every((entry) => entry.result === "passed");
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(
    `P3-T062 ${run.label ?? "(unlabeled)"}: ${run.result}; ` +
      `${run.checks.length} checks; report passed=${report.passed} keys=${report.runs.length}`,
  );
  if (keepStack) {
    console.log("P3T062_KEEP_STACK=1: containers kept for diagnosis");
  }
  process.exitCode = exitCode;
}
