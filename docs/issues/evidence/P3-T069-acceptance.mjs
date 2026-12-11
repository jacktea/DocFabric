// @ts-nocheck
// P3-T069 — P3-E14 two-round isolated full-stack acceptance (Spec §9 S1–S13)
// and the ten root gates.
//
// Each round owns a disposable PostgreSQL 17.2, RustFS bucket/prefix,
// Meilisearch, ports and temp directory; the real Go Core/Worker run against
// that round's database and the production admin-web is embedded at /admin/.
// The two rounds are strictly serial because `console:embed` rewrites the
// shared backend/internal/console/dist tree.
//
// Usage:
//   node docs/issues/evidence/P3-T069-acceptance.mjs --run round-1
//   node docs/issues/evidence/P3-T069-acceptance.mjs --run round-2
//   node docs/issues/evidence/P3-T069-acceptance.mjs --run gates
//
// Env:
//   P3T069_FRESH=1       discard the existing report before writing this run
//   P3T069_KEEP_STACK=1  keep disposable containers for diagnosis
//   P3T069_SCENES=...    optional comma-separated scene prefixes (debug only)

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  createResourceTracker,
  repoRoot,
  waitFor,
  verifyForwardMigrationUpgrade,
} from "../../../scripts/acceptance-harness.mjs";
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";
import {
  decryptNotificationSecret,
  dingtalkSignature,
  feishuSignature,
  genericWebhookSignature,
  startMockReceiver,
  startSmtpCapture,
  decodeQEncoded,
} from "./lib/p3t069-mocks.mjs";
import {
  bootstrapOrganization,
  buildWorkspaceArtifacts,
  databaseCounts,
  migrateMainDatabase,
  runCapture,
  seedWorkspace,
  startCore,
  startInfrastructure,
  startWorker,
  stopProcess,
} from "./lib/p3t069-stack.mjs";
import {
  diagnosePage,
  gotoHash,
  launchBrowser,
  loginViaUi,
  newContext,
  probeResponsiveAxe,
  recordRequests,
  tabUntil,
} from "./lib/p3t069-browser.mjs";

const evidenceDir = path.resolve(repoRoot, "docs/issues/evidence");
const logsDir = path.join(evidenceDir, "logs/P3-T069");
const screenshotsDir = path.join(evidenceDir, "screenshots/P3-T069");
const reportPath = path.join(evidenceDir, "P3-T069-report.json");
const gatesPath = path.join(evidenceDir, "P3-T069-gates.json");
fs.mkdirSync(logsDir, { recursive: true });
fs.mkdirSync(screenshotsDir, { recursive: true });

/* ------------------------------------------------------------------ args */

function argumentValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}
const mode = argumentValue("--run");
assert.ok(
  ["round-1", "round-2", "gates"].includes(mode),
  "usage: --run round-1|round-2|gates",
);
const runLabel = mode === "gates" ? null : mode;
const fresh = process.env.P3T069_FRESH === "1";
const keepStack = process.env.P3T069_KEEP_STACK === "1";
const password = "DocFabric-P3T069-Pass!";
const adminEmail = "p3t069-admin@example.com";
const otherAdminEmail = "p3t069-other@example.com";

const goCandidates = [
  "/Users/xiaogang/sdk/go1.25.5/bin/go",
  "/Users/xiaogang/go/bin/go1.25.5",
];
const goBin = goCandidates.find((candidate) => fs.existsSync(candidate)) ?? "go";
const basePathEnv = [
  goBin === "go" ? "" : path.dirname(goBin),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  process.env.PATH ?? "",
]
  .filter(Boolean)
  .join(":");
const gateEnv = {
  ...process.env,
  PATH: basePathEnv,
  GOTOOLCHAIN: "local",
  DOCFABRIC_TYPST_PACKAGE_CACHE:
    process.env.DOCFABRIC_TYPST_PACKAGE_CACHE ??
    "/Users/xiaogang/Library/Caches/typst/packages",
};

/* ------------------------------------------------------------------ ids */

const orgId = "org-p3t069";
const otherOrgId = "org-p3t069-other";
const projectId = "prj-p3t069-main";
const archiveProjectId = "prj-p3t069-arch";
const mainSpaceId = "spc-p3t069-main";
const buildSpaceId = "spc-p3t069-build";
const siteSpaceId = "spc-p3t069-site";
const adminUserId = "usr-p3t069-admin";
const otherAdminUserId = "usr-p3t069-other";
const memberUserId = "usr-p3t069-member";
const projectAdminUserId = "usr-p3t069-padmin";
const editorUserId = "usr-p3t069-editor";
const viewerUserId = "usr-p3t069-viewer";

const markerBody = "P3T069SECRETBODYDO_NOT_LEAK";
const markerComment = "P3T069COMMENTBODYDO_NOT_LEAK";

/* --------------------------------------------------------------- checks */

/** @type {{id:string,label:string}[]} */
const CHECK_MANIFEST = [
  { id: "E1", label: "工作区包、生产 admin-web 与 Go Core/Worker 构建退出码 0" },
  { id: "E2", label: "真实 Core 就绪 /readyz 200" },
  { id: "E3", label: "真实 Worker 进程运行" },
  { id: "E4", label: "一次性 PostgreSQL 17.2 / 146 表 / 8 个 0005 触发器" },
  { id: "S1.1", label: "空库 0001..0005 共 5 条迁移且幂等重放" },
  { id: "S1.2", label: "0004 基线 142 张表（141 数据表 + schema_migrations）" },
  { id: "S1.3", label: "0004→0005 后 146 张表" },
  { id: "S1.4", label: "141 张既有数据表 md5(row_to_json) 多重集逐字节一致" },
  { id: "S1.5", label: "历史迁移版本与校验和不变" },
  { id: "S1.6", label: "零合成 outbox/audit/organization 账本行" },
  { id: "S1.7", label: "4 张新表初始为空" },
  { id: "S1.8", label: "0001～0004 迁移文件逐字节不变" },
  { id: "S2.1", label: "组织管理员订阅 CRUD 全流程成功" },
  { id: "S2.2", label: "普通组织成员读取订阅/投递 403" },
  { id: "S2.3", label: "普通组织成员写入订阅 403" },
  { id: "S2.4", label: "PATCH 缺少 If-Match 返回 428 PRECONDITION_REQUIRED" },
  { id: "S2.5", label: "PATCH If-Match 不匹配返回 412 RESOURCE_CONFLICT" },
  { id: "S2.6", label: "同 Idempotency-Key 重放返回同一订阅与当前 secret" },
  { id: "S2.7", label: "创建缺少 Idempotency-Key 返回 400 MALFORMED_REQUEST" },
  { id: "S2.8", label: "跨组织读取掩码为 404 NOT_FOUND" },
  { id: "S2.9", label: "组织级订阅审计 operation 写入 organization_change_audit" },
  { id: "S3.1", label: "项目管理员订阅 CRUD 全流程成功" },
  { id: "S3.2", label: "项目 Viewer 读写订阅 403" },
  { id: "S3.3", label: "项目 Editor 读写订阅 403" },
  { id: "S3.4", label: "归档项目创建/更新/删除/轮换/测试全部 409 ARCHIVED" },
  { id: "S3.5", label: "归档项目订阅与投递只读可读" },
  { id: "S3.6", label: "组织级与项目级订阅作用域隔离，事件只影响本项目" },
  { id: "S4.1", label: "创建响应返回一次性明文 secret，后续读取只有前缀/布尔" },
  { id: "S4.2", label: "轮换返回新明文与更新后的 secretPrefix/metadataVersion" },
  { id: "S4.3", label: "数据库列内无明文 secret（密文 v1 信封）" },
  { id: "S4.4", label: "Node AES-256-GCM 以 AAD docfabric-notify-v1 正确解封" },
  { id: "S4.5", label: "错 AAD（docfabric-oidc-v1）解封必败，与 OIDC 隔离" },
  { id: "S4.6", label: "轮换后投递签名只认新 secret" },
  { id: "S5.1", label: "提审发射一条 revision.submitted" },
  { id: "S5.2", label: "退回发射一条 revision.returned" },
  { id: "S5.3", label: "批准发射一条 revision.approved" },
  { id: "S5.4", label: "批注提及发射一条 annotation.mentioned" },
  { id: "S5.5", label: "评论编辑重算不重复发射既有提及" },
  { id: "S5.6", label: "站点激活发射 site.activated" },
  { id: "S5.7", label: "构建失败发射 site.build_failed" },
  { id: "S5.8", label: "过期扫描连续两轮不重复告警" },
  { id: "S6.1", label: "本地接收端收到真实通用 Webhook 投递" },
  { id: "S6.2", label: "HMAC-SHA256(timestamp.rawBody) 独立复算一致" },
  { id: "S6.3", label: "timestamp/delivery/event/signature-version 头正确" },
  { id: "S6.4", label: "投递信封 version/deliveryId/event/eventKind/subscriptionId/payload 完整" },
  { id: "S6.5", label: "载荷与请求体 grep 无正文/批注正文/Token/Cookie/secret" },
  { id: "S6.6", label: "载荷快照与 outbox_events.payload 逐字一致" },
  { id: "S7.1", label: "先 500 后 200 的端点最终 succeeded 且 attempts>1" },
  { id: "S7.2", label: "首次失败 available_at-last_attempt_at ≈ 30s" },
  { id: "S7.3", label: "持续 401 立即 dead、attempts=1、CHANNEL_AUTH_FAILED" },
  { id: "S7.4", label: "持续 500 在 MAX_ATTEMPTS=3 后 dead、attempts=3" },
  { id: "S7.5", label: "第二次失败退避差额 ≈ 2m（30s/2m 序列）" },
  { id: "S7.6", label: "DOCFABRIC_WORKER_WEBHOOK_MAX_ATTEMPTS=3 实际生效" },
  { id: "S8.1", label: "飞书 msg_type/content.text 与文本渲染" },
  { id: "S8.2", label: "飞书 timestamp+sign 独立复算一致" },
  { id: "S8.3", label: "企微 URL key 保留、msgtype=text、text.content" },
  { id: "S8.4", label: "钉钉 msgtype=markdown、title/text 与毫秒 timestamp+sign" },
  { id: "S8.5", label: "Slack body text/mrkdwn 与纯文本 ok 成功判定" },
  { id: "S8.6", label: "渠道业务错误码 300001 → CHANNEL_AUTH_FAILED dead 不重试" },
  { id: "S9.1", label: "未配置 SMTP 时启用 smtp 订阅被 422 /smtp 拒绝" },
  { id: "S9.2", label: "本地 SMTP 捕获服务收到邮件" },
  { id: "S9.3", label: "邮件收件人/主题/正文含深链正确" },
  { id: "S9.4", label: "SMTP 535 认证失败映射 CHANNEL_AUTH_FAILED 不重试" },
  { id: "S10.1", label: "POST .../tests 返回 202 deliveryId/state" },
  { id: "S10.2", label: "测试记录 is_test=true / max_attempts=1 / event_id NULL" },
  { id: "S10.3", label: "测试失败 attempts=1 即 dead，不重试" },
  { id: "S10.4", label: "测试事件不进入正式 outbox 告警流" },
  { id: "S11.1", label: "终态记录超过保留期被 Worker 清理删除" },
  { id: "S11.2", label: "pending 记录即使超期也不被清理" },
  { id: "S12.1", label: "组织通知页加载订阅、SMTP 与投递记录" },
  { id: "S12.2", label: "UI 创建订阅、一次性 secret 展示与存储零残留" },
  { id: "S12.3", label: "关闭一次性 secret 后刷新不可再见" },
  { id: "S12.4", label: "412 保留草稿，显式查看并确认重载后才替换" },
  { id: "S12.5", label: "启停先 GET 单订阅再 PATCH 携带精确强 If-Match" },
  { id: "S12.6", label: "一键测试 202 后轮询投递记录并显示测试结果" },
  { id: "S12.7", label: "投递记录状态筛选与游标分页真实生效" },
  { id: "S12.8", label: "归档项目通知页只读、隐藏写/测试/轮换/删除" },
  { id: "S12.9", label: "成员访问组织通知页 403 视图且不请求订阅端点" },
  { id: "S12.10", label: "组织页 1440×900/390×844 × pine/midnight 零横向溢出" },
  { id: "S12.11", label: "组织页 axe 0 critical/serious" },
  { id: "S12.12", label: "项目页 1440×900/390×844 × pine/midnight 零横向溢出" },
  { id: "S12.13", label: "项目页 axe 0 critical/serious" },
  { id: "S12.14", label: "Dialog 关闭后焦点回到触发器" },
  { id: "S12.15", label: "键盘 Tab 可达筛选、Switch 与行操作" },
  { id: "S12.16", label: "浏览器零 pageerror/console.error/5xx" },
];

/** @returns {Map<string,{id:string,label:string,status:string,detail:any}>} */
function newCheckSet() {
  return new Map(
    CHECK_MANIFEST.map((entry) => [
      entry.id,
      { ...entry, status: "fail", detail: "not executed" },
    ]),
  );
}

/** @param {Map<string,any>} checks @param {string} id @param {any} [detail] */
function pass(checks, id, detail = null) {
  const entry = checks.get(id);
  assert.ok(entry, `unknown check ${id}`);
  entry.status = "pass";
  entry.detail = detail;
  console.log(`PASS ${id}: ${entry.label}${detail ? ` (${JSON.stringify(detail).slice(0, 300)})` : ""}`);
}

/* ------------------------------------------------------------------ gates */

async function runGates() {
  const gates = [
    ["toolchain:check", ["toolchain:check"]],
    ["validate-contracts", ["validate-contracts"]],
    ["codegen:check", ["codegen:check"]],
    ["db:smoke", ["db:smoke"]],
    ["db:constraints", ["db:constraints"]],
    ["core:integration", ["core:integration"]],
    ["worker:smoke", ["worker:smoke"]],
    ["lint", ["lint"]],
    ["test", ["test"]],
    ["build", ["build"]],
  ];
  const entries = [];
  for (const [name, args] of gates) {
    const started = Date.now();
    console.log(`\n=== gate ${name}: pnpm ${args.join(" ")} ===`);
    const result = spawnSync("pnpm", args, {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 96 * 1024 * 1024,
      env: gateEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const seconds = Math.round((Date.now() - started) / 1000);
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    fs.writeFileSync(
      path.join(logsDir, `gate-${name.replaceAll(":", "-")}.log`),
      output,
    );
    entries.push({
      name,
      command: `pnpm ${args.join(" ")}`,
      cwd: repoRoot,
      exitCode: result.status ?? 1,
      seconds,
      status: result.status === 0 ? "pass" : "fail",
      outputTail: output.slice(-8000),
    });
    console.log(`gate ${name}: exit ${result.status} in ${seconds}s`);
  }
  const payload = {
    schemaVersion: 1,
    task: "P3-T069",
    epic: "P3-E14",
    baseline: "codex/v1.1-batch-d@8f244499",
    updatedAt: new Date().toISOString(),
    cwd: repoRoot,
    env: {
      PATH_HEAD: path.dirname(goBin),
      GOTOOLCHAIN: "local",
      DOCFABRIC_TYPST_PACKAGE_CACHE: gateEnv.DOCFABRIC_TYPST_PACKAGE_CACHE,
    },
    gates: entries,
    passed: entries.length === 10 && entries.every((entry) => entry.status === "pass"),
  };
  fs.writeFileSync(gatesPath, JSON.stringify(payload, null, 2) + "\n");
  console.log(`P3-T069 gates: passed=${payload.passed} (${gatesPath})`);
  process.exitCode = payload.passed ? 0 : 1;
}

if (mode === "gates") {
  await runGates();
  process.exit(0);
}

/* ----------------------------------------------------------------- report */

function loadReport() {
  if (fresh) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(reportPath, "utf8"));
    if (parsed && Array.isArray(parsed.runs)) return parsed;
  } catch {
    /* fresh report */
  }
  return null;
}

const startedAtMs = Date.now();
const checks = newCheckSet();
/** @type {{scene:string,kind:string,text:string,source?:string}[]} */
const pageErrors = [];
/** @type {string[]} */
const screenshots = [];

const run = {
  label: runLabel,
  startedAt: new Date().toISOString(),
  startedAtMs,
  finishedAt: null,
  result: "running",
  environment: {},
  checks: [],
  scenes: [],
  pageErrors,
  screenshots,
  error: null,
};

/* ------------------------------------------------------------------- http */

let idempotency = 0;
/**
 * Password login against the real Core endpoint. The shared harness helper
 * posts a legacy `identifier` member the current contract no longer accepts,
 * so this round logs in with the contract's `email`/`username` members.
 * @param {string} identifier
 * @param {string} secret
 */
async function loginCookie(identifier, secret) {
  const credential = identifier.includes("@")
    ? { email: identifier.toLowerCase() }
    : { username: identifier.toLowerCase() };
  const response = await fetch(`${stack.coreBase}/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: stack.coreOrigin,
      "Sec-Fetch-Site": "same-origin",
    },
    body: JSON.stringify({ ...credential, password: secret }),
  });
  assert.equal(
    response.status,
    200,
    `login failed for ${identifier}: ${response.status} ${await response.text()}`,
  );
  const rawCookies = response.headers.getSetCookie?.() ?? [];
  const cookie = rawCookies
    .map((value) => value.split(";")[0])
    .find((pair) => pair.startsWith("docfabric_session="));
  assert.ok(cookie, `missing docfabric_session cookie for ${identifier}`);
  return cookie;
}

/** @param {{token?:string,cookie?:string}|null} auth */
function authHeaders(auth) {
  if (!auth) return {};
  if (auth.token) return { Authorization: `Bearer ${auth.token}` };
  if (auth.cookie) return { Cookie: auth.cookie };
  return {};
}

async function api(auth, method, route, body, extra = {}) {
  const headers = { ...authHeaders(auth), ...extra };
  const skipIdempotency = headers["x-p3t069-no-idempotency"] === "1";
  delete headers["x-p3t069-no-idempotency"];
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (
    !skipIdempotency &&
    method !== "GET" &&
    method !== "HEAD" &&
    !Object.keys(headers).some((key) => key.toLowerCase() === "idempotency-key")
  ) {
    idempotency += 1;
    headers["Idempotency-Key"] = `p3t069-${String(idempotency).padStart(4, "0")}-${crypto.randomUUID()}`;
  }
  const response = await fetch(`${stack.coreBase}${route}`, {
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

async function ok(auth, method, route, body, extra = {}) {
  const result = await api(auth, method, route, body, extra);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${route} -> ${result.status}: ${result.raw.slice(0, 800)}`,
  );
  return result;
}

/** @param {any} result @param {number} status @param {string} code */
function expectProblem(result, status, code) {
  assert.equal(result.status, status, `${code}: ${result.raw.slice(0, 600)}`);
  assert.equal(result.body?.code, code, `${code}: ${result.raw.slice(0, 600)}`);
  return result.body;
}

/* ------------------------------------------------------------------ kdoc */

const textNode = (value) => ({ type: "text", text: value });
const paragraph = (id, value) => ({
  type: "paragraph",
  id,
  content: [textNode(value)],
});
const headingNode = (id, level, value) => ({
  type: "heading",
  id,
  attrs: { level },
  content: [textNode(value)],
});
const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});

/* ----------------------------------------------------------------- locals */

const tag = `p3t069-${runLabel}-${process.pid}`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), `${tag}-`));
const tracker = createResourceTracker();
const migrations = loadMigrations();
const database = `${tag}-main`.replaceAll("-", "_");

/** @type {ReturnType<typeof startInfrastructure>} */
let stack;
let pg;
let receiver;
let smtp;
let coreState;
let workerState;
let browser;
let adminPage;
let memberPage;
/** @type {any} */
let adminContext;
/** @type {any} */
let memberContext;
/** @type {any} */
let AxeBuilder;
let adminSession;
let memberSession;
let projectAdminSession;
let editorSession;
let viewerSession;
let otherAdminSession;
let adminToken;
let orgSecret;
let whsAll;
let whsExpiry;
let whsUi;
let whsTest;
let whsFlaky;
let whs401;
let whs500;
let whsDingBad;
let docA;
let docB;
let siteMain;
let siteBuild;
let publicationMain;
let publicationBuildFail;
let archivedSubscription;

/* --------------------------------------------------------------- helpers */

function queryJSON(sql) {
  const raw = pg.queryDb(database, sql);
  return raw === "" ? null : JSON.parse(raw);
}

/** @param {string} sql */
function queryRows(sql) {
  const raw = pg.queryDb(database, sql);
  return raw ? raw.split("\n") : [];
}

/** @param {string} value */
function sqlText(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function scene(id, title, body) {
  currentScene = `S${id} ${title}`;
  const entry = { id, title, status: "running" };
  console.log(`\n--- ${currentScene} ---`);
  try {
    const detail = await body();
    entry.status = "pass";
    if (detail !== undefined) entry.detail = detail;
  } catch (error) {
    entry.status = "fail";
    entry.error = String(error?.stack ?? error);
    run.scenes.push(entry);
    throw error;
  }
  run.scenes.push(entry);
}

/** @param {string} scope 'organization'|'project' @param {string} [suffix] */
function scopePath(scope, suffix = "") {
  if (scope === "organization")
    return `/organizations/${orgId}/webhook-subscriptions${suffix}`;
  return `/projects/${projectId}/webhook-subscriptions${suffix}`;
}

async function createSubscription(
  auth,
  scope,
  {
    name,
    channel = "webhook",
    targetUrl,
    recipients,
    eventFilters,
    secret,
    enabled,
    key,
  },
  extra = {},
) {
  const body = { name, channel };
  if (targetUrl !== undefined) body.targetUrl = targetUrl;
  if (recipients !== undefined) body.recipients = recipients;
  if (eventFilters !== undefined) body.eventFilters = eventFilters;
  if (secret !== undefined) body.secret = secret;
  if (enabled !== undefined) body.enabled = enabled;
  const result = await ok(auth, "POST", scopePath(scope), body, {
    ...(key ? { "Idempotency-Key": key } : {}),
    ...extra,
  });
  return {
    subscription: result.body.subscription,
    secret: result.body.secret ?? null,
    etag: result.etag,
    result,
  };
}

async function createDraft({ space = mainSpaceId, title, marker, audience = "Internal" }) {
  const created = await ok(adminSession, "POST", `/spaces/${space}/documents`, {
    locale: "en",
    title,
    audience,
    body: kdoc(
      headingNode(`h-${marker}`, 1, title),
      paragraph(`p-${marker}`, `${markerBody} ${marker}`),
    ),
  });
  return created.body.documentId;
}

async function freezeRevision(documentId) {
  const draft = await ok(
    adminSession,
    "GET",
    `/documents/${documentId}/draft?locale=en`,
  );
  const frozen = await ok(
    adminSession,
    "POST",
    `/documents/${documentId}/revisions?locale=en`,
    {
      expectedWorkingCopyVersion: draft.body.workingCopyVersion,
      expectedApprovedRevision: draft.body.approvedRevision ?? null,
    },
  );
  return frozen.body.revision;
}

async function editorial(documentId) {
  return ok(
    adminSession,
    "GET",
    `/documents/${documentId}/editorial?locale=en`,
  );
}

async function decision(documentId, action, { revision, reason } = {}) {
  const current = await editorial(documentId);
  const body = {
    action,
    revision: revision ?? current.body.reviewRevision,
    expectedApprovedRevision: current.body.approvedRevision ?? null,
  };
  if (reason) body.reason = reason;
  return ok(
    adminSession,
    "POST",
    `/documents/${documentId}/editorial?locale=en`,
    body,
    { "If-Match": current.etag },
  );
}

async function createDocumentWithRevision({ space = mainSpaceId, title, marker, audience = "Internal" }) {
  const documentId = await createDraft({ space, title, marker, audience });
  const revision = await freezeRevision(documentId);
  return { documentId, revision };
}

async function createApprovedDocument({ space = mainSpaceId, title, marker, audience = "Public" }) {
  const document = await createDocumentWithRevision({ space, title, marker, audience });
  await decision(document.documentId, "submit", { revision: document.revision });
  await decision(document.documentId, "approve", { revision: document.revision, reason: "P3-T069 acceptance" });
  return document;
}

async function createSite(name, ownerUserId, template) {
  const created = await ok(adminSession, "POST", `/projects/${projectId}/sites`, {
    name,
    template,
    ownerUserId,
  });
  const siteId = created.body.siteId;
  const read = await ok(adminSession, "GET", `/sites/${siteId}`);
  return { siteId, slug: read.body.slug };
}

async function configureSite(site, { name, accessMode, sources, navigation }) {
  const read = await ok(adminSession, "GET", `/sites/${site.siteId}`);
  const draft = {
    ...read.body.draft,
    name,
    accessMode,
    enabledLocales: ["en"],
    defaultLocale: "en",
    missingLocalePolicy: "hide",
    fallbackLocale: null,
  };
  await ok(adminSession, "PUT", `/sites/${site.siteId}/draft`, draft, {
    "If-Match": read.etag,
  });
  const currentSources = await ok(adminSession, "GET", `/sites/${site.siteId}/sources`);
  await ok(adminSession, "PUT", `/sites/${site.siteId}/sources`, { sources }, {
    "If-Match": currentSources.etag,
  });
  const currentNavigation = await ok(
    adminSession,
    "GET",
    `/sites/${site.siteId}/navigation`,
  );
  await ok(
    adminSession,
    "PUT",
    `/sites/${site.siteId}/navigation`,
    { nodes: navigation },
    { "If-Match": currentNavigation.etag },
  );
}

async function waitBuild(siteId, buildId, expected = "succeeded") {
  return waitFor(
    `build ${buildId} ${expected}`,
    async () => {
      const detail = await api(adminSession, "GET", `/sites/${siteId}/builds/${buildId}`);
      if (detail.status !== 200) return null;
      if (detail.body.state === "failed" && expected === "succeeded") {
        throw new Error(`build failed: ${JSON.stringify(detail.body).slice(0, 1200)}`);
      }
      return detail.body.state === expected ? detail.body : null;
    },
    240000,
    500,
  );
}

async function createSnapshot(site) {
  const snapshot = await ok(adminSession, "POST", `/sites/${site.siteId}/publications`, {});
  return snapshot.body.publicationId;
}

async function publishAndActivate(site) {
  const publicationId = await createSnapshot(site);
  const build = await ok(
    adminSession,
    "POST",
    `/sites/${site.siteId}/publications/${publicationId}/builds`,
    { retryOf: null },
  );
  await waitBuild(site.siteId, build.body.buildId);
  const comparison = await ok(
    adminSession,
    "GET",
    `/sites/${site.siteId}/builds/${build.body.buildId}/activation`,
  );
  await ok(
    adminSession,
    "POST",
    `/sites/${site.siteId}/builds/${build.body.buildId}/activation`,
    { confirmed: true, comparisonToken: comparison.body.comparisonToken },
  );
  await waitFor(
    "active publication head",
    async () => {
      const head = await api(adminSession, "GET", `/public/sites/${site.siteId}/publication`);
      return head.status === 200 && head.body.publicationId === publicationId ? head.body : null;
    },
    30000,
    300,
  );
  return { publicationId, buildId: build.body.buildId };
}

async function waitDelivery(subscriptionId, predicate, label, timeout = 90000) {
  return waitFor(
    label,
    () => {
      const row = queryJSON(
        `SELECT row_to_json(t) FROM (
           SELECT id, state, attempts, max_attempts, event_type, event_kind, is_test,
                  response_status, error_code, error_message, duration_ms,
                  available_at, last_attempt_at, completed_at
           FROM webhook_deliveries
           WHERE subscription_id=${sqlText(subscriptionId)}
           ORDER BY created_at DESC, id DESC LIMIT 1
         ) t`,
      );
      return row && predicate(row) ? row : null;
    },
    timeout,
    150,
  );
}

function backoffSeconds(deliveryId) {
  const value = pg.queryDb(
    database,
    `SELECT extract(epoch FROM (available_at - last_attempt_at))::numeric(10,1)
       FROM webhook_deliveries WHERE id=${sqlText(deliveryId)}`,
  );
  return Number(value);
}

function outboxKinds(documentId) {
  return queryRows(
    `SELECT payload->>'kind' FROM outbox_events
      WHERE event_type='notification.event.v1' AND payload->'target'->>'id'=${sqlText(documentId)}
      ORDER BY occurred_at, id`,
  );
}

function outboxCount(sqlWhere) {
  return Number(
    pg.queryDb(
      database,
      `SELECT count(*) FROM outbox_events WHERE ${sqlWhere}`,
    ),
  );
}

function subscriptionsForProject(project) {
  return queryJSON(
    `SELECT json_agg(json_build_object('id',id,'name',name,'project_id',COALESCE(project_id,''),'channel',channel))
       FROM webhook_subscriptions WHERE project_id=${sqlText(project)}`,
  );
}

/** @param {string} name */
async function screenshot(name) {
  if (!adminPage) return null;
  const file = path.join(screenshotsDir, `${runLabel}-${name}.png`);
  try {
    await adminPage.screenshot({ path: file, fullPage: true });
    screenshots.push(file);
    return file;
  } catch {
    return null;
  }
}

/* ================================================================ round */

let exitCode = 0;
let currentScene = "boot";
/** @type {any} */
let failure = null;

try {
  /* ------------------------------------------------- S1 migration drill */
  stack = await startInfrastructure({ tracker, round: runLabel, tempDir: temp });
  pg = stack.pg;
  stack.sharedEnv.PATH = basePathEnv;
  stack.sharedEnv.GOTOOLCHAIN = "local";
  run.environment.infrastructure = {
    roundTag: stack.tag,
    postgres: {
      image: stack.pgImage,
      version: "17.2",
      container: stack.pgContainer,
      port: stack.pg.port,
      database,
    },
    rustfs: {
      image: stack.rustfsImage,
      container: stack.storageContainer,
      bucket: stack.bucket,
      prefix: stack.prefix,
    },
    meilisearch: {
      image: stack.meiliImage,
      container: stack.meiliContainer,
      url: stack.meili.baseUrl,
    },
    coreOrigin: stack.coreOrigin,
  };

  const emptyDb = `${tag}-empty-db`.replaceAll("-", "_");
  pg.createDb(emptyDb);
  pg.applySQL(emptyDb, migrationSQL(migrations));
  pg.applySQL(emptyDb, migrationSQL(migrations));
  const emptyMigrations = Number(
    pg.queryDb(emptyDb, "SELECT count(*) FROM schema_migrations"),
  );
  const emptyTables = Number(
    pg.queryDb(
      emptyDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
  );
  const webhookTriggers = Number(
    pg.queryDb(
      emptyDb,
      `SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname IN
       ('z_webhook_fanout','z_notify_editorial_documents','z_notify_editorial_faqs',
        'z_notify_annotation_mentions','z_notify_publication_activations',
        'z_webhook_audit_subscriptions','z_webhook_audit_deliveries','z_webhook_audit_smtp')`,
    ),
  );
  const zCoreChange = Number(
    pg.queryDb(
      emptyDb,
      "SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname='z_core_change'",
    ),
  );

  const preDb = `${tag}-pre-baseline`.replaceAll("-", "_");
  pg.createDb(preDb);
  pg.applySQL(preDb, migrationSQL(migrations.slice(0, 4)));
  const preTables = Number(
    pg.queryDb(
      preDb,
      "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
    ),
  );

  const seedSql = `
INSERT INTO organizations(id,name,metadata_version) VALUES ('org_upgrade','Upgrade Org','org_mv_1');
INSERT INTO users(id,display_name,email,password_hash,status) VALUES
 ('user_upgrade','Upgrade User','upgrade@example.com',NULL,'active');
INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
 ('project_upgrade','org_upgrade','Upgrade Project','en','prj_mv_1');
INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug) VALUES
 ('space_upgrade','project_upgrade','Upgrade Space','en','inherit','upgrade-space');
INSERT INTO documents(id,project_id,space_id,owner_user_id,metadata_version,slug,review_date) VALUES
 ('doc_upgrade','project_upgrade','space_upgrade','user_upgrade','doc_mv_1','upgrade-doc',current_date + 10);
INSERT INTO document_variants(document_id,locale) VALUES ('doc_upgrade','en');
INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
 ('doc_upgrade','en','wc_upgrade_1','Upgrade Doc','Internal','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"upgrade seed"}]}]}'::jsonb);
INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 SELECT document_id,locale,1,version,title,audience,body FROM document_working_copies;
UPDATE document_variants SET review_revision=1;
INSERT INTO outbox_events(id,project_id,event_type,aggregate_id,payload) VALUES
 ('evt_upgrade_1','project_upgrade','core.change.v1','doc_upgrade','{"change":"updated"}'::jsonb);
INSERT INTO core_change_audit(event_id,project_id,actor_id,operation,mutation_id,occurred_at)
 VALUES ('evt_upgrade_1','project_upgrade','user_upgrade','document-update','mut_upgrade_1',clock_timestamp());
INSERT INTO organization_change_outbox(id,organization_id,payload,occurred_at)
 VALUES ('00000000-0000-0000-0000-000000000069','org_upgrade','{"operation":"organization-profile-update"}'::jsonb,clock_timestamp());
INSERT INTO organization_change_audit(event_id,organization_id,actor_id,operation,mutation_id,occurred_at)
 VALUES ('00000000-0000-0000-0000-000000000069','org_upgrade','user_upgrade','organization-profile-update','mut_upgrade_2',clock_timestamp());
`;
  const upgrade = verifyForwardMigrationUpgrade({
    pg,
    database: `${tag}-upgrade`.replaceAll("-", "_"),
    migrations,
    fromCount: 4,
    seedSql,
    expectedNewTables: [
      "notification_smtp_settings",
      "webhook_subscriptions",
      "webhook_deliveries",
      "webhook_subscription_create_requests",
    ],
  });
  const upgradeDb = upgrade.database;
  const upgradedTables = Number(
    pg.queryDb(upgradeDb, "SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
  );
  const upgradeOrgOutbox = Number(
    pg.queryDb(upgradeDb, "SELECT count(*) FROM organization_change_outbox"),
  );
  const upgradeOrgAudit = Number(
    pg.queryDb(upgradeDb, "SELECT count(*) FROM organization_change_audit"),
  );
  const upgradeDeliveries = Number(
    pg.queryDb(upgradeDb, "SELECT count(*) FROM webhook_deliveries"),
  );
  const gitStatus = runCapture(
    "git",
    [
      "diff",
      "--quiet",
      "775f3acb",
      "--",
      "backend/migrations/0001_core.sql",
      "backend/migrations/0002_drawings.sql",
      "backend/migrations/0003_site_seo_and_redirects.sql",
      "backend/migrations/0004_mcp_and_token_scopes.sql",
    ],
    { cwd: repoRoot },
  );
  const migrationWorkingTree = runCapture(
    "git",
    [
      "status",
      "--porcelain",
      "--",
      "backend/migrations/0001_core.sql",
      "backend/migrations/0002_drawings.sql",
      "backend/migrations/0003_site_seo_and_redirects.sql",
      "backend/migrations/0004_mcp_and_token_scopes.sql",
    ],
    { cwd: repoRoot },
  );

  await scene(1, "空库与 0004→0005 无损升级", async () => {
    assert.equal(emptyMigrations, migrations.length, "empty database migration count");
    assert.equal(emptyMigrations, 5, "0001..0005 must be 5 migrations");
    assert.equal(preTables, 142, "0004 baseline table count");
    assert.equal(upgradedTables, 146, "0005 table count");
    assert.equal(upgrade.tablesBefore, 141, "existing data tables compared");
    assert.equal(upgrade.idempotentReplay, true);
    assert.equal(upgradeDeliveries, 0, "migration must not synthesize deliveries");
    assert.equal(upgradeOrgOutbox, 1, "organization outbox has only the seed row");
    assert.equal(upgradeOrgAudit, 1, "organization audit has only the seed row");
    assert.equal(webhookTriggers, 8, "0005 adds exactly 8 triggers");
    assert.equal(zCoreChange, 42, "z_core_change trigger count stays 42");
    assert.equal(gitStatus.status, 0, "0001..0004 differ from baseline 775f3acb");
    assert.equal(migrationWorkingTree.stdout, "", "0001..0004 dirty in working tree");
    pass(checks, "S1.1", { migrations: emptyMigrations });
    pass(checks, "S1.2", { tables: preTables, dataTables: upgrade.tablesBefore });
    pass(checks, "S1.3", { tables: upgradedTables });
    pass(checks, "S1.4", { tables: upgrade.tablesBefore, drift: 0 });
    pass(checks, "S1.5", { historicalChecksums: "unchanged" });
    pass(checks, "S1.6", {
      outboxEvents: upgrade.outboxEvents,
      auditRows: upgrade.auditRows,
      organizationOutbox: upgradeOrgOutbox,
      organizationAudit: upgradeOrgAudit,
    });
    pass(checks, "S1.7", { tables: 4 });
    pass(checks, "S1.8", { baseCommit: "775f3acb", diffExit: gitStatus.status });
    return {
      emptyMigrations,
      preTables,
      upgradedTables,
      comparedDataTables: upgrade.tablesBefore,
      outboxEvents: upgrade.outboxEvents,
      auditRows: upgrade.auditRows,
      triggers: webhookTriggers,
    };
  });

  /* ------------------------------------------------ build and real stack */
  await scene("boot", "构建与真实 Core/Worker 启动", async () => {
    const built = buildWorkspaceArtifacts({
      tempDir: temp,
      goBin,
      pathEnv: basePathEnv,
    });
    run.environment.builds = built.steps;
    assert.ok(
      built.steps.every((step) => step.exitCode === 0),
      "build step failed",
    );
    pass(checks, "E1", { steps: built.steps.length });
    run.environment.binaries = built;
    return { steps: built.steps };
  });

  const migrated = migrateMainDatabase(stack);
  stack.sharedEnv.PGDATABASE = migrated.database;
  const mainDb = migrated.database;
  assert.equal(mainDb, database, "main database name must match the round tag");

  const bootstrapAdmin = bootstrapOrganization(
    run.environment.binaries.bootstrapBin,
    stack,
    {
      userId: adminUserId,
      organizationId: orgId,
      displayName: "P3T069 Admin",
      organizationName: "P3-E14 验收组织",
      email: adminEmail,
      password,
    },
  );
  const bootstrapOther = bootstrapOrganization(
    run.environment.binaries.bootstrapBin,
    stack,
    {
      userId: otherAdminUserId,
      organizationId: otherOrgId,
      displayName: "P3T069 Other Org Admin",
      organizationName: "P3-T069 对照组织",
      email: otherAdminEmail,
      password,
    },
  );
  adminToken = bootstrapAdmin.bearerToken;
  seedWorkspace(stack, mainDb, {
    orgId,
    projectId,
    archiveProjectId,
    mainSpaceId,
    buildSpaceId,
    siteSpaceId,
  }, { ...bootstrapAdmin, userId: adminUserId });

  coreState = await startCore(tracker, stack, run.environment.binaries.serverBin);
  pass(checks, "E2", { origin: stack.coreOrigin });
  workerState = startWorker(tracker, stack, run.environment.binaries.workerBin);
  await waitFor(
    "worker webhook loop",
    () => workerState.log.includes("webhook delivery loop started"),
    30000,
    100,
  );
  pass(checks, "E3", { container: "real Go worker" });
  const counts = databaseCounts(stack, mainDb);
  assert.equal(counts.tables, 146);
  pass(checks, "E4", counts);

  adminSession = { cookie: await loginCookie(adminEmail, password) };
  memberSession = { cookie: await loginCookie("p3t069-member", password) };
  projectAdminSession = { cookie: await loginCookie("p3t069-padmin", password) };
  editorSession = { cookie: await loginCookie("p3t069-editor", password) };
  viewerSession = { cookie: await loginCookie("p3t069-viewer", password) };
  otherAdminSession = { cookie: await loginCookie(otherAdminEmail, password) };

  receiver = await startMockReceiver(tracker);
  smtp = await startSmtpCapture(tracker);
  run.environment.mocks = {
    receiverPort: receiver.port,
    smtpPort: smtp.port,
  };
  orgSecret = `P3T069-org-secret-${crypto.randomBytes(12).toString("hex")}`;
  whsAll = await createSubscription(adminSession, "project", {
    name: "P3T069 全事件接收端",
    targetUrl: `${receiver.base}/webhook-all`,
    secret: `all-${crypto.randomBytes(12).toString("hex")}`,
  });
  whsExpiry = await createSubscription(adminSession, "project", {
    name: "P3T069 过期告警",
    targetUrl: `${receiver.base}/webhook-expiry`,
    secret: `expiry-${crypto.randomBytes(12).toString("hex")}`,
    eventFilters: { business: ["document.expiring"], raw: false },
  });

  /* --------------------------------------------------------- S2 org scope */
  await scene(2, "组织级订阅权限、幂等与跨组织隔离", async () => {
    const tempSub = await createSubscription(adminSession, "organization", {
      name: "P3T069 组织临时订阅",
      targetUrl: `${receiver.base}/webhook-ok`,
      secret: `org-temp-${crypto.randomBytes(8).toString("hex")}`,
    });
    const id = tempSub.subscription.subscriptionId;
    const read = await ok(adminSession, "GET", scopePath("organization", `/${id}`));
    assert.equal(read.body.subscriptionId, id);
    const patched = await ok(
      adminSession,
      "PATCH",
      scopePath("organization", `/${id}`),
      { name: "P3T069 组织临时订阅（改名）" },
      { "If-Match": tempSub.etag },
    );
    assert.notEqual(patched.body.metadataVersion, tempSub.subscription.metadataVersion);
    const list = await ok(adminSession, "GET", scopePath("organization"));
    assert.ok(list.body.items.some((item) => item.subscriptionId === id));
    await ok(adminSession, "DELETE", scopePath("organization", `/${id}`));
    const after = await ok(adminSession, "GET", scopePath("organization"));
    assert.ok(!after.body.items.some((item) => item.subscriptionId === id));
    pass(checks, "S2.1", { subscriptionId: id });

    const memberRead = await api(memberSession, "GET", scopePath("organization"));
    expectProblem(memberRead, 403, "FORBIDDEN");
    pass(checks, "S2.2");
    const memberWrite = await api(memberSession, "POST", scopePath("organization"), {
      name: "member-write",
      channel: "webhook",
      targetUrl: `${receiver.base}/webhook-ok`,
      secret: "member-secret",
    });
    expectProblem(memberWrite, 403, "FORBIDDEN");
    pass(checks, "S2.3");

    const conflictSub = await createSubscription(adminSession, "organization", {
      name: "P3T069 组织并发基线",
      targetUrl: `${receiver.base}/webhook-ok`,
      secret: `org-conflict-${crypto.randomBytes(8).toString("hex")}`,
    });
    const missing = await api(
      adminSession,
      "PATCH",
      scopePath("organization", `/${conflictSub.subscription.subscriptionId}`),
      { name: "no-if-match" },
    );
    expectProblem(missing, 428, "PRECONDITION_REQUIRED");
    pass(checks, "S2.4");
    const mismatch = await api(
      adminSession,
      "PATCH",
      scopePath("organization", `/${conflictSub.subscription.subscriptionId}`),
      { name: "wrong-if-match" },
      { "If-Match": '"p3t069-wrong"' },
    );
    expectProblem(mismatch, 412, "RESOURCE_CONFLICT");
    pass(checks, "S2.5");

    const body = {
      name: "P3T069 幂等组织订阅",
      channel: "webhook",
      targetUrl: `${receiver.base}/webhook-ok`,
      secret: `org-idem-${crypto.randomBytes(8).toString("hex")}`,
    };
    const key = `p3t069-idem-${runLabel}-org`;
    const first = await createSubscription(adminSession, "organization", { ...body, key });
    const replay = await createSubscription(adminSession, "organization", { ...body, key });
    assert.equal(
      replay.subscription.subscriptionId,
      first.subscription.subscriptionId,
      "idempotent replay must return the same subscription",
    );
    assert.equal(replay.secret, first.secret, "replay returns the current secret");
    const duplicateCount = Number(
      pg.queryDb(
        database,
        `SELECT count(*) FROM webhook_subscriptions WHERE id=${sqlText(first.subscription.subscriptionId)}`,
      ),
    );
    assert.equal(duplicateCount, 1);
    pass(checks, "S2.6", { subscriptionId: first.subscription.subscriptionId });

    const missingKey = await api(
      adminSession,
      "POST",
      scopePath("organization"),
      {
        name: "P3T069 无幂等键",
        channel: "webhook",
        targetUrl: `${receiver.base}/webhook-ok`,
        secret: "no-key-secret",
      },
      { "x-p3t069-no-idempotency": "1" },
    );
    expectProblem(missingKey, 400, "MALFORMED_REQUEST");
    pass(checks, "S2.7");

    const crossOrg = await api(otherAdminSession, "GET", scopePath("organization"));
    expectProblem(crossOrg, 404, "NOT_FOUND");
    pass(checks, "S2.8");

    const auditOps = queryRows(
      `SELECT operation FROM organization_change_audit
        WHERE organization_id=${sqlText(orgId)}
          AND operation IN ('notification-subscription-create','notification-subscription-update','notification-subscription-delete')
        ORDER BY occurred_at`,
    );
    assert.ok(auditOps.includes("notification-subscription-create"));
    assert.ok(auditOps.includes("notification-subscription-update"));
    assert.ok(auditOps.includes("notification-subscription-delete"));
    pass(checks, "S2.9", { operations: auditOps.length });
    return { auditOps: auditOps.length };
  });

  /* ------------------------------------------------------ S3 project scope */
  await scene(3, "项目级订阅权限、归档冻结与作用域隔离", async () => {
    const tempSub = await createSubscription(projectAdminSession, "project", {
      name: "P3T069 项目临时订阅",
      targetUrl: `${receiver.base}/webhook-ok`,
      secret: `proj-temp-${crypto.randomBytes(8).toString("hex")}`,
    });
    const id = tempSub.subscription.subscriptionId;
    const read = await ok(projectAdminSession, "GET", scopePath("project", `/${id}`));
    assert.equal(read.body.subscriptionId, id);
    const patched = await ok(
      projectAdminSession,
      "PATCH",
      scopePath("project", `/${id}`),
      { enabled: false },
      { "If-Match": tempSub.etag },
    );
    assert.equal(patched.body.enabled, false);
    const list = await ok(projectAdminSession, "GET", scopePath("project"));
    assert.ok(list.body.items.some((item) => item.subscriptionId === id));
    await ok(projectAdminSession, "DELETE", scopePath("project", `/${id}`));
    pass(checks, "S3.1", { subscriptionId: id });

    const viewerSub = await createSubscription(adminSession, "project", {
      name: "P3T069 Viewer 阻断基线",
      targetUrl: `${receiver.base}/webhook-ok`,
      secret: `viewer-block-${crypto.randomBytes(8).toString("hex")}`,
    });
    for (const [session, checkId] of [
      [viewerSession, "S3.2"],
      [editorSession, "S3.3"],
    ]) {
      const readResult = await api(session, "GET", scopePath("project"));
      expectProblem(readResult, 403, "FORBIDDEN");
      const writeResult = await api(
        session,
        "PATCH",
        scopePath("project", `/${viewerSub.subscription.subscriptionId}`),
        { name: "blocked" },
        { "If-Match": viewerSub.etag },
      );
      expectProblem(writeResult, 403, "FORBIDDEN");
      pass(checks, checkId);
    }

    // A real row in the archived Project proves the read-only page and the
    // read-vs-write split below.
    const archiveCreated = await ok(
      adminSession,
      "POST",
      `/projects/${archiveProjectId}/webhook-subscriptions`,
      {
        name: "P3T069 归档只读订阅",
        channel: "webhook",
        targetUrl: `${receiver.base}/webhook-ok`,
        secret: `arch2-${crypto.randomBytes(8).toString("hex")}`,
        eventFilters: { business: ["revision.approved"], raw: false },
      },
    );
    archivedSubscription = { subscription: archiveCreated.body.subscription, etag: archiveCreated.etag };
    const archiveReadSub = await ok(
      adminSession,
      "GET",
      `/projects/${archiveProjectId}/webhook-subscriptions/${archivedSubscription.subscription.subscriptionId}`,
    );
    const archiveEtag = archiveReadSub.etag;

    await ok(adminSession, "POST", `/projects/${archiveProjectId}/archive`, undefined);

    const archivedList = await ok(adminSession, "GET", `/projects/${archiveProjectId}/webhook-subscriptions`);
    assert.ok(archivedList.body.items.some((item) => item.subscriptionId === archivedSubscription.subscription.subscriptionId));
    await ok(
      adminSession,
      "GET",
      `/projects/${archiveProjectId}/webhook-subscriptions/${archivedSubscription.subscription.subscriptionId}`,
    );
    pass(checks, "S3.5", { subscriptionId: archivedSubscription.subscription.subscriptionId });

    const base = `/projects/${archiveProjectId}/webhook-subscriptions`;
    for (const [method, route, body, extra] of [
      ["POST", base, { name: "archived-create", channel: "webhook", targetUrl: `${receiver.base}/webhook-ok`, secret: "archived-create-secret" }, {}],
      ["PATCH", `${base}/${archivedSubscription.subscription.subscriptionId}`, { name: "archived-update" }, { "If-Match": archiveEtag }],
      ["DELETE", `${base}/${archivedSubscription.subscription.subscriptionId}`, undefined, {}],
      ["POST", `${base}/${archivedSubscription.subscription.subscriptionId}/secret-rotations`, undefined, {}],
      ["POST", `${base}/${archivedSubscription.subscription.subscriptionId}/tests`, undefined, {}],
    ]) {
      const result = await api(adminSession, method, route, body, extra);
      expectProblem(result, 409, "ARCHIVED");
    }
    pass(checks, "S3.4", { operations: 5 });

    const project1Subs = subscriptionsForProject(projectId);
    assert.ok(
      !project1Subs.some(
        (item) => item.id === archivedSubscription.subscription.subscriptionId,
      ),
      "project list must not expose the archived project's subscription",
    );
    const isolationDoc = await createDocumentWithRevision({
      title: "P3T069 作用域隔离文档",
      marker: "doc-isolation",
    });
    await decision(isolationDoc.documentId, "submit", { revision: isolationDoc.revision });
    await decision(isolationDoc.documentId, "approve", {
      revision: isolationDoc.revision,
      reason: "scope isolation",
    });
    await waitFor(
      "project1 approved delivery",
      () =>
        Number(
          pg.queryDb(
            database,
            `SELECT count(*) FROM webhook_deliveries
              WHERE subscription_id=${sqlText(whsAll.subscription.subscriptionId)}
                AND payload->'target'->>'id'=${sqlText(isolationDoc.documentId)}`,
          ),
        ) >= 1,
      30000,
    );
    assert.equal(
      Number(
        pg.queryDb(
          database,
          `SELECT count(*) FROM webhook_deliveries WHERE subscription_id=${sqlText(archivedSubscription.subscription.subscriptionId)}`,
        ),
      ),
      0,
      "project event fan-out must not reach the archived project's subscription",
    );
    pass(checks, "S3.6", {
      projectSubscriptions: project1Subs.length,
      archivedDeliveries: 0,
    });
    return { projectSubscriptions: project1Subs.length };
  });

  /* ------------------------------------------------------ S4 secret lifecycle */
  await scene(4, "secret 生命周期与密文 AAD 隔离", async () => {
    const created = await createSubscription(adminSession, "organization", {
      name: "P3T069 secret 生命周期",
      targetUrl: `${receiver.base}/webhook-ok`,
      secret: orgSecret,
    });
    assert.equal(created.secret, orgSecret);
    const read = await ok(
      adminSession,
      "GET",
      scopePath("organization", `/${created.subscription.subscriptionId}`),
    );
    assert.equal(read.body.hasSecret, true);
    assert.equal(read.body.secretPrefix, orgSecret.slice(0, 6));
    assert.ok(!("secret" in read.body), "read must not expose the plaintext secret");
    assert.ok(!("secretEncrypted" in read.body));
    pass(checks, "S4.1", { prefix: read.body.secretPrefix });

    const rotated = await ok(
      adminSession,
      "POST",
      scopePath("organization", `/${created.subscription.subscriptionId}/secret-rotations`),
      undefined,
    );
    assert.ok(rotated.body.secret && rotated.body.secret !== orgSecret);
    assert.equal(rotated.body.secretPrefix, rotated.body.secret.slice(0, 6));
    assert.notEqual(rotated.body.metadataVersion, created.subscription.metadataVersion);
    const readAfter = await ok(
      adminSession,
      "GET",
      scopePath("organization", `/${created.subscription.subscriptionId}`),
    );
    assert.equal(readAfter.body.secretPrefix, rotated.body.secret.slice(0, 6));
    pass(checks, "S4.2", { secretPrefix: rotated.body.secretPrefix });

    const stored = queryJSON(
      `SELECT row_to_json(t) FROM (
         SELECT secret_encrypted, secret_prefix FROM webhook_subscriptions
         WHERE id=${sqlText(created.subscription.subscriptionId)}
       ) t`,
    );
    assert.match(stored.secret_encrypted, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    assert.ok(!stored.secret_encrypted.includes(rotated.body.secret));
    assert.ok(!stored.secret_prefix.includes(rotated.body.secret));
    const plaintextHits = Number(
      pg.queryDb(
        database,
        `SELECT count(*) FROM webhook_subscriptions
          WHERE secret_encrypted LIKE ${sqlText(`%${rotated.body.secret}%`)}
             OR secret_prefix LIKE ${sqlText(`%${rotated.body.secret}%`)}`,
      ),
    );
    assert.equal(plaintextHits, 0);
    pass(checks, "S4.3", { envelope: "v1.<nonce>.<ciphertext>" });

    const decrypted = decryptNotificationSecret(
      stack.secretKey,
      stored.secret_encrypted,
      "docfabric-notify-v1",
    );
    assert.equal(decrypted, rotated.body.secret);
    pass(checks, "S4.4");
    assert.throws(
      () =>
        decryptNotificationSecret(
          stack.secretKey,
          stored.secret_encrypted,
          "docfabric-oidc-v1",
        ),
      /unable to authenticate|bad decrypt|Unsupported state/,
    );
    pass(checks, "S4.5");

    await ok(
      adminSession,
      "POST",
      scopePath("organization", `/${created.subscription.subscriptionId}/tests`),
      undefined,
    );
    const request = await receiver.waitForRequest(
      "/webhook-ok",
      (entry) =>
        entry.body?.deliveryId !== undefined &&
        entry.body?.subscriptionId === created.subscription.subscriptionId,
    );
    const timestamp = Number(request.headers["x-docfabric-timestamp"]);
    const signature = request.headers["x-docfabric-signature"];
    assert.equal(
      signature,
      genericWebhookSignature(rotated.body.secret, timestamp, request.rawBody),
    );
    assert.notEqual(
      signature,
      genericWebhookSignature(orgSecret, timestamp, request.rawBody),
      "the rotated-away secret must not sign new deliveries",
    );
    pass(checks, "S4.6", { deliveryId: request.body.deliveryId });
    return { subscriptionId: created.subscription.subscriptionId };
  });

  /* ------------------------------------------------------------- S5 emitters */
  await scene(5, "8 类业务事件发射与过期扫描幂等", async () => {
    docA = await createDocumentWithRevision({
      title: "P3T069 提审与批准",
      marker: "doc-a",
      audience: "Public",
    });
    await decision(docA.documentId, "submit", { revision: docA.revision });
    await decision(docA.documentId, "approve", {
      revision: docA.revision,
      reason: "approved for acceptance",
    });
    docB = await createDocumentWithRevision({
      title: "P3T069 提审与退回",
      marker: "doc-b",
    });
    await decision(docB.documentId, "submit", { revision: docB.revision });
    await decision(docB.documentId, "return", {
      revision: docB.revision,
      reason: "P3T069 return reason",
    });
    const kindsA = outboxKinds(docA.documentId);
    const kindsB = outboxKinds(docB.documentId);
    assert.deepEqual(kindsA, ["revision.submitted", "revision.approved"]);
    assert.deepEqual(kindsB, ["revision.submitted", "revision.returned"]);
    pass(checks, "S5.1", { kinds: kindsA });
    pass(checks, "S5.2", { kinds: kindsB });
    pass(checks, "S5.3", { kinds: kindsA });

    const thread = await ok(
      adminSession,
      "POST",
      `/documents/${docA.documentId}/annotation-threads`,
      {
        locale: "en",
        anchor: {
          kind: "block",
          blockId: "p-doc-a",
          blockType: "paragraph",
          excerpt: markerBody.slice(0, 60),
        },
        body: `${markerComment} 需要 @P3T069 Viewer 确认`,
        mentionedUserIds: [viewerUserId],
      },
    );
    const root = thread.body.comments.find((comment) => comment.isRoot);
    assert.ok(root);
    await waitFor(
      "annotation.mentioned event",
      () =>
        outboxCount(
          `event_type='notification.event.v1' AND payload->>'kind'='annotation.mentioned' AND payload->'target'->>'id'=${sqlText(docA.documentId)}`,
        ) === 1,
      15000,
    );
    pass(checks, "S5.4", { threadId: thread.body.threadId });
    await ok(
      adminSession,
      "PATCH",
      `/documents/${docA.documentId}/annotation-threads/${thread.body.threadId}/comments/${root.commentId}`,
      {
        body: `${markerComment} 已编辑，仍需 @P3T069 Viewer 确认`,
        mentionedUserIds: [viewerUserId],
      },
      { "If-Match": root.etag },
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(
      outboxCount(
        `event_type='notification.event.v1' AND payload->>'kind'='annotation.mentioned' AND payload->'target'->>'id'=${sqlText(docA.documentId)}`,
      ),
      1,
      "recalculating an unchanged mention must not emit again",
    );
    pass(checks, "S5.5");

    const siteDoc = await createApprovedDocument({
      space: siteSpaceId,
      title: "P3T069 站点公开页",
      marker: "doc-site",
      audience: "Public",
    });
    siteMain = await createSite("P3T069 激活站点", adminUserId, "help-center");
    await configureSite(siteMain, {
      name: "P3T069 激活站点",
      accessMode: "public",
      sources: [
        {
          kind: "space",
          label: "站点公开空间",
          spaceId: siteSpaceId,
          rootNodeId: null,
          categoryId: null,
          apiDefinitionId: null,
        },
      ],
      navigation: [
        {
          nodeId: "p3t069-nav-doc-site",
          kind: "page",
          label: "P3T069 站点公开页",
          route: "/doc-site",
          documentId: siteDoc.documentId,
          spaceId: null,
          rootNodeId: null,
          children: [],
        },
      ],
    });
    const mainPublish = await publishAndActivate(siteMain);
    publicationMain = mainPublish.publicationId;
    await waitFor(
      "site.activated event",
      () =>
        outboxCount(
          `payload->>'kind'='site.activated' AND payload->'target'->>'id'=${sqlText(publicationMain)}`,
        ) === 1,
      15000,
    );
    pass(checks, "S5.6", { publicationId: publicationMain });

    const buildDoc = await createApprovedDocument({
      space: buildSpaceId,
      title: "P3T069 构建失败文档",
      marker: "doc-build",
      audience: "Public",
    });
    siteBuild = await createSite("P3T069 构建失败站点", adminUserId, "help-center");
    await configureSite(siteBuild, {
      name: "P3T069 构建失败站点",
      accessMode: "public",
      sources: [
        {
          kind: "space",
          label: "构建失败演练空间",
          spaceId: buildSpaceId,
          rootNodeId: null,
          categoryId: null,
          apiDefinitionId: null,
        },
      ],
      navigation: [
        {
          nodeId: "p3t069-nav-build",
          kind: "page",
          label: "P3T069 构建失败文档",
          route: "/build-doc",
          documentId: buildDoc.documentId,
          spaceId: null,
          rootNodeId: null,
          children: [],
        },
      ],
    });
    publicationBuildFail = await createSnapshot(siteBuild);

    await stopProcess(tracker, workerState);
    const queuedBuild = await ok(
      adminSession,
      "POST",
      `/sites/${siteBuild.siteId}/publications/${publicationBuildFail}/builds`,
      { retryOf: null },
    );
    await ok(adminSession, "POST", `/spaces/${buildSpaceId}/archive`, undefined);
    workerState = startWorker(tracker, stack, run.environment.binaries.workerBin);
    const failed = await waitBuild(siteBuild.siteId, queuedBuild.body.buildId, "failed");
    assert.equal(failed.error, "SOURCE_ARCHIVED");
    await waitFor(
      "site.build_failed event",
      () =>
        outboxCount(
          `payload->>'kind'='site.build_failed' AND payload->'target'->>'id'=${sqlText(publicationBuildFail)}`,
        ) === 1,
      15000,
    );
    pass(checks, "S5.7", { buildId: queuedBuild.body.buildId, error: failed.error });

    const expiryDocId = await createDraft({
      title: "P3T069 即将过期文档",
      marker: "doc-expiry",
    });
    pg.queryDb(
      database,
      `UPDATE documents SET review_date=current_date + 3 WHERE id=${sqlText(expiryDocId)}`,
    );
    const expiryId = `expiry_${expiryDocId}_expiring`;
    await waitFor(
      "document.expiring event",
      () =>
        Number(
          pg.queryDb(
            database,
            `SELECT count(*) FROM outbox_events WHERE id=${sqlText(expiryId)}`,
          ),
        ) === 1,
      30000,
    );
    const scanBefore = (workerState.log.match(/document expiry scan complete/g) ?? []).length;
    await waitFor(
      "two further expiry scans",
      () =>
        (workerState.log.match(/document expiry scan complete/g) ?? []).length >=
        scanBefore + 2,
      10000,
    );
    assert.equal(
      Number(
        pg.queryDb(
          database,
          `SELECT count(*) FROM outbox_events WHERE id=${sqlText(expiryId)}`,
        ),
      ),
      1,
      "expiry scan must stay idempotent",
    );
    assert.equal(
      Number(
        pg.queryDb(
          database,
          `SELECT count(*) FROM webhook_deliveries
            WHERE subscription_id=${sqlText(whsExpiry.subscription.subscriptionId)}
              AND event_id=${sqlText(expiryId)}`,
        ),
      ),
      1,
      "fan-out must create exactly one delivery for the deterministic expiry event",
    );
    pass(checks, "S5.8", { eventId: expiryId, scansObserved: ">=2" });
    return { documentId: docA.documentId, expiryId };
  });

  /* ------------------------------------------------------------- S6 webhook */
  await scene(6, "通用 Webhook 真实签名投递与零泄露", async () => {
    const request = await waitFor(
      "webhook-all revision.submitted",
      () =>
        receiver.requestsFor("/webhook-all").find(
          (entry) =>
            entry.body?.eventKind === "revision.submitted" &&
            entry.body?.payload?.target?.id === docA.documentId,
        ) ?? null,
      60000,
      150,
    );
    const headers = request.headers;
    const timestamp = headers["x-docfabric-timestamp"];
    assert.match(String(timestamp), /^[0-9]{10,13}$/);
    assert.equal(headers["x-docfabric-signature-version"], "v1");
    assert.equal(headers["x-docfabric-delivery"], request.body.deliveryId);
    assert.equal(
      headers["x-docfabric-event"],
      "revision.submitted",
    );
    assert.equal(headers["content-type"], "application/json");
    assert.equal(headers["user-agent"], "docfabric-webhook/1");
    assert.equal(
      headers["x-docfabric-signature"],
      genericWebhookSignature(
        whsAll.secret,
        Number(timestamp),
        request.rawBody,
      ),
    );
    pass(checks, "S6.1", { deliveryId: request.body.deliveryId });
    pass(checks, "S6.2", { timestamp });
    pass(checks, "S6.3");

    assert.equal(request.body.version, 1);
    assert.equal(request.body.event, "notification.event.v1");
    assert.equal(request.body.eventKind, "revision.submitted");
    assert.equal(request.body.subscriptionId, whsAll.subscription.subscriptionId);
    assert.match(request.body.occurredAt, /Z$/);
    assert.equal(request.body.payload.kind, "revision.submitted");
    assert.equal(request.body.payload.target.id, docA.documentId);
    assert.equal(typeof request.body.payload.actor.displayName, "string");
    pass(checks, "S6.4");

    const forbiddenMarkers = [
      markerBody,
      markerComment,
      adminToken,
      adminSession.cookie.split("=")[1],
      whsAll.secret,
      orgSecret,
      "docfabric_session",
    ];
    for (const marker of forbiddenMarkers) {
      assert.ok(
        !request.rawBody.includes(marker),
        `payload leaked marker ${marker.slice(0, 16)}`,
      );
    }
    const deliveryLeaks = Number(
      pg.queryDb(
        database,
        `SELECT count(*) FROM webhook_deliveries
          WHERE COALESCE(error_message,'') LIKE '%P3T069SECRETBODYDO_NOT_LEAK%'
             OR COALESCE(error_message,'') LIKE '%P3T069COMMENTBODYDO_NOT_LEAK%'
             OR COALESCE(error_message,'') LIKE '%docfabric_session%'`,
      ),
    );
    assert.equal(deliveryLeaks, 0);
    pass(checks, "S6.5", { markers: forbiddenMarkers.length });

    const stored = queryJSON(
      `SELECT row_to_json(t) FROM (
         SELECT payload FROM webhook_deliveries WHERE id=${sqlText(request.body.deliveryId)}
       ) t`,
    );
    assert.deepEqual(stored.payload, request.body.payload);
    pass(checks, "S6.6", { deliveryId: request.body.deliveryId });
    return { deliveryId: request.body.deliveryId };
  });

  /* -------------------------------------------------------- S7 retry/dead */
  await scene(7, "重试、退避差额与死信分类", async () => {
    const filter = { business: ["revision.approved"], raw: false };
    whsFlaky = await createSubscription(adminSession, "project", {
      name: "P3T069 先500后200",
      targetUrl: `${receiver.base}/webhook-flaky`,
      secret: `flaky-${crypto.randomBytes(8).toString("hex")}`,
      eventFilters: filter,
    });
    whs401 = await createSubscription(adminSession, "project", {
      name: "P3T069 持续401",
      targetUrl: `${receiver.base}/webhook-401`,
      secret: `auth-${crypto.randomBytes(8).toString("hex")}`,
      eventFilters: filter,
    });
    whs500 = await createSubscription(adminSession, "project", {
      name: "P3T069 持续500",
      targetUrl: `${receiver.base}/webhook-500`,
      secret: `fail-${crypto.randomBytes(8).toString("hex")}`,
      eventFilters: filter,
    });
    const docC = await createDocumentWithRevision({
      title: "P3T069 重试批准文档",
      marker: "doc-c",
    });
    await decision(docC.documentId, "submit", { revision: docC.revision });
    await decision(docC.documentId, "approve", {
      revision: docC.revision,
      reason: "retry acceptance",
    });

    const flakyFirst = await waitDelivery(
      whsFlaky.subscription.subscriptionId,
      (row) =>
        row.state === "pending" && row.attempts === 1 && row.response_status === 500
          ? row
          : null,
      "flaky first failure",
    );
    const flakyDelay = backoffSeconds(flakyFirst.id);
    assert.ok(flakyDelay >= 29.5 && flakyDelay <= 30.5, `flaky backoff ${flakyDelay}`);
    pass(checks, "S7.2", { seconds: flakyDelay });
    assert.equal(flakyFirst.error_code, "CHANNEL_UNAVAILABLE");
    pg.queryDb(
      database,
      `UPDATE webhook_deliveries SET available_at=clock_timestamp() WHERE id=${sqlText(flakyFirst.id)}`,
    );
    const flakyDone = await waitDelivery(
      whsFlaky.subscription.subscriptionId,
      (row) => (row.state === "succeeded" ? row : null),
      "flaky succeeded",
    );
    assert.ok(flakyDone.attempts > 1);
    assert.equal(flakyDone.response_status, 200);
    pass(checks, "S7.1", { attempts: flakyDone.attempts });

    const authDead = await waitDelivery(
      whs401.subscription.subscriptionId,
      (row) => (row.state === "dead" ? row : null),
      "401 dead",
    );
    assert.equal(authDead.attempts, 1);
    assert.equal(authDead.response_status, 401);
    assert.equal(authDead.error_code, "CHANNEL_AUTH_FAILED");
    pass(checks, "S7.3", { attempts: authDead.attempts });

    const persistentFirst = await waitDelivery(
      whs500.subscription.subscriptionId,
      (row) =>
        row.state === "pending" && row.attempts === 1 ? row : null,
      "persistent 500 first failure",
    );
    const firstDelay = backoffSeconds(persistentFirst.id);
    assert.ok(firstDelay >= 29.5 && firstDelay <= 30.5, `first backoff ${firstDelay}`);
    pg.queryDb(
      database,
      `UPDATE webhook_deliveries SET available_at=clock_timestamp() WHERE id=${sqlText(persistentFirst.id)}`,
    );
    const persistentSecond = await waitDelivery(
      whs500.subscription.subscriptionId,
      (row) =>
        row.state === "pending" && row.attempts === 2 ? row : null,
      "persistent 500 second failure",
    );
    const secondDelay = backoffSeconds(persistentSecond.id);
    assert.ok(secondDelay >= 119.5 && secondDelay <= 120.5, `second backoff ${secondDelay}`);
    pass(checks, "S7.5", { seconds: secondDelay });
    pg.queryDb(
      database,
      `UPDATE webhook_deliveries SET available_at=clock_timestamp() WHERE id=${sqlText(persistentSecond.id)}`,
    );
    const persistentDead = await waitDelivery(
      whs500.subscription.subscriptionId,
      (row) => (row.state === "dead" ? row : null),
      "persistent 500 dead",
    );
    assert.equal(persistentDead.attempts, 3);
    assert.equal(persistentDead.error_code, "CHANNEL_UNAVAILABLE");
    assert.equal(persistentDead.response_status, 500);
    pass(checks, "S7.4", { attempts: persistentDead.attempts });
    // The deployment switch caps the effective budget; the row keeps its
    // fan-out default 8 while a fourth attempt must never happen.
    assert.equal(persistentDead.max_attempts, 8);
    pass(checks, "S7.6", {
      effectiveMaxAttempts: 3,
      rowMaxAttempts: persistentDead.max_attempts,
    });
    return { flaky: flakyDone.attempts, persistent: persistentDead.attempts };
  });

  /* ------------------------------------------------------------ S8 IM adapters */
  await scene(8, "IM 渠道协议字段与加签", async () => {
    const feishuSecret = `feishu-${crypto.randomBytes(8).toString("hex")}`;
    const dingtalkSecret = `ding-${crypto.randomBytes(8).toString("hex")}`;
    const filter = { business: ["revision.submitted"], raw: false };
    const feishu = await createSubscription(adminSession, "project", {
      name: "P3T069 飞书",
      channel: "feishu",
      targetUrl: `${receiver.base}/feishu?bot=p3t069`,
      secret: feishuSecret,
      eventFilters: filter,
    });
    const wecom = await createSubscription(adminSession, "project", {
      name: "P3T069 企业微信",
      channel: "wecom",
      targetUrl: `${receiver.base}/wecom?key=p3t069-wecom-key`,
      eventFilters: filter,
    });
    const dingtalk = await createSubscription(adminSession, "project", {
      name: "P3T069 钉钉",
      channel: "dingtalk",
      targetUrl: `${receiver.base}/dingtalk?access_token=p3t069-token`,
      secret: dingtalkSecret,
      eventFilters: filter,
    });
    const slack = await createSubscription(adminSession, "project", {
      name: "P3T069 Slack",
      channel: "slack",
      targetUrl: `${receiver.base}/slack`,
      eventFilters: filter,
    });
    whsDingBad = await createSubscription(adminSession, "project", {
      name: "P3T069 钉钉业务错误",
      channel: "dingtalk",
      targetUrl: `${receiver.base}/dingtalk-bad`,
      secret: `ding-bad-${crypto.randomBytes(8).toString("hex")}`,
      eventFilters: filter,
    });
    const docD = await createDocumentWithRevision({
      title: "P3T069 IM 提审文档",
      marker: "doc-d",
    });
    await decision(docD.documentId, "submit", { revision: docD.revision });

    const feishuRequest = await receiver.waitForRequest(
      "/feishu",
      (entry) => entry.body?.msg_type === "text",
    );
    assert.equal(feishuRequest.body.msg_type, "text");
    assert.ok(feishuRequest.body.content.text.includes("【DocFabric】"));
    assert.ok(feishuRequest.body.content.text.includes("/projects/"));
    pass(checks, "S8.1", { msgType: feishuRequest.body.msg_type });
    assert.ok(feishuRequest.body.timestamp);
    assert.equal(
      feishuRequest.body.sign,
      feishuSignature(feishuSecret, feishuRequest.body.timestamp),
    );
    pass(checks, "S8.2", { timestamp: feishuRequest.body.timestamp });

    const wecomRequest = await receiver.waitForRequest(
      "/wecom",
      (entry) => entry.body?.msgtype === "text",
    );
    assert.equal(wecomRequest.query.key, "p3t069-wecom-key");
    assert.equal(wecomRequest.body.msgtype, "text");
    assert.ok(wecomRequest.body.text.content.includes("【DocFabric】"));
    pass(checks, "S8.3", { key: wecomRequest.query.key });

    const dingRequest = await receiver.waitForRequest(
      "/dingtalk",
      (entry) => entry.body?.msgtype === "markdown",
    );
    assert.equal(dingRequest.body.msgtype, "markdown");
    assert.ok(dingRequest.body.markdown.title);
    assert.ok(dingRequest.body.markdown.text.includes("【DocFabric】"));
    assert.match(dingRequest.query.timestamp, /^[0-9]{10,13}$/);
    assert.equal(
      dingRequest.query.sign,
      dingtalkSignature(dingtalkSecret, dingRequest.query.timestamp),
    );
    pass(checks, "S8.4", { timestamp: dingRequest.query.timestamp });

    const slackRequest = await receiver.waitForRequest(
      "/slack",
      (entry) => entry.body?.text !== undefined,
    );
    assert.equal(slackRequest.body.mrkdwn, true);
    assert.ok(slackRequest.body.text.includes("【DocFabric】"));
    const slackDelivery = await waitDelivery(
      slack.subscription.subscriptionId,
      (row) => (row.state === "succeeded" ? row : null),
      "slack succeeded",
    );
    assert.equal(slackDelivery.response_status, 200);
    pass(checks, "S8.5");

    const badDelivery = await waitDelivery(
      whsDingBad.subscription.subscriptionId,
      (row) => (row.state === "dead" ? row : null),
      "dingtalk business error dead",
    );
    assert.equal(badDelivery.attempts, 1);
    assert.equal(badDelivery.error_code, "CHANNEL_AUTH_FAILED");
    pass(checks, "S8.6", { errorCode: badDelivery.error_code });
    return { channels: 5 };
  });

  /* -------------------------------------------------------------- S9 SMTP */
  await scene(9, "SMTP 配置、捕获与认证失败分类", async () => {
    const unconfigured = await api(adminSession, "POST", scopePath("organization"), {
      name: "P3T069 未配置 SMTP",
      channel: "smtp",
      recipients: ["ops@example.com"],
    });
    expectProblem(unconfigured, 422, "VALIDATION_FAILED");
    assert.equal(unconfigured.body.errors?.[0]?.pointer, "/smtp");
    pass(checks, "S9.1");

    const settings = await ok(
      adminSession,
      "PUT",
      `/organizations/${orgId}/notification-smtp-settings`,
      {
        host: "127.0.0.1",
        port: smtp.port,
        fromAddress: "notify@example.com",
        fromName: "DocFabric 通知",
        security: "none",
        enabled: true,
      },
    );
    assert.equal(settings.body.hasPassword, false);
    const smtpSub = await createSubscription(adminSession, "organization", {
      name: "P3T069 邮件通知",
      channel: "smtp",
      recipients: ["ops@example.com"],
    });
    await ok(
      adminSession,
      "POST",
      scopePath("organization", `/${smtpSub.subscription.subscriptionId}/tests`),
      undefined,
    );
    const message = await smtp.waitForMessage();
    const recipientsLine = message.recipients.join(",");
    assert.match(recipientsLine, /ops@example\.com/);
    assert.match(message.data, /To: .*ops@example\.com/);
    const subjectLine = message.data
      .split("\r\n")
      .find((line) => line.startsWith("Subject: "));
    assert.ok(subjectLine, "mail has a Subject header");
    const subject = decodeQEncoded(subjectLine.slice(9)).trim();
    assert.ok(subject.includes("【DocFabric】"), subject);
    assert.ok(message.data.includes("/org/notifications"), "mail body has the deep link");
    const smtpDelivery = await waitDelivery(
      smtpSub.subscription.subscriptionId,
      (row) => (row.state === "succeeded" ? row : null),
      "smtp delivery succeeded",
    );
    pass(checks, "S9.2", { recipients: message.recipients.length });
    pass(checks, "S9.3", { subject });

    smtp.setMode("535");
    await ok(
      adminSession,
      "PUT",
      `/organizations/${orgId}/notification-smtp-settings`,
      {
        host: "127.0.0.1",
        port: smtp.port,
        username: "capture-user",
        password: "capture-password",
        fromAddress: "notify@example.com",
        fromName: "DocFabric 通知",
        security: "none",
        enabled: true,
      },
    );
    await ok(
      adminSession,
      "POST",
      scopePath("organization", `/${smtpSub.subscription.subscriptionId}/tests`),
      undefined,
    );
    const authDead = await waitFor(
      "smtp auth failure",
      () => {
        const rows = queryJSON(
          `SELECT json_agg(row_to_json(t)) FROM (
             SELECT id,state,attempts,error_code FROM webhook_deliveries
             WHERE subscription_id=${sqlText(smtpSub.subscription.subscriptionId)}
               AND state='dead' ORDER BY created_at DESC LIMIT 1
           ) t`,
        );
        return rows?.[0] ?? null;
      },
      30000,
    );
    assert.equal(authDead.attempts, 1);
    assert.equal(authDead.error_code, "CHANNEL_AUTH_FAILED");
    pass(checks, "S9.4", { attempts: authDead.attempts });
    smtp.setMode("ok");
    return { subject };
  });

  /* ------------------------------------------------------------- S10 tests */
  await scene(10, "一键测试投递语义", async () => {
    whsTest = await createSubscription(adminSession, "project", {
      name: "P3T069 测试投递",
      targetUrl: `${receiver.base}/webhook-500`,
      secret: `test-${crypto.randomBytes(8).toString("hex")}`,
      eventFilters: { business: [], raw: false },
    });
    const testResponse = await ok(
      adminSession,
      "POST",
      scopePath("project", `/${whsTest.subscription.subscriptionId}/tests`),
      undefined,
    );
    assert.equal(testResponse.status, 202);
    assert.ok(testResponse.body.deliveryId);
    assert.equal(testResponse.body.state, "pending");
    const row = await waitDelivery(
      whsTest.subscription.subscriptionId,
      (candidate) => (candidate.state === "dead" ? candidate : null),
      "test delivery dead",
    );
    assert.equal(row.id, testResponse.body.deliveryId);
    assert.equal(row.is_test, true);
    assert.equal(row.max_attempts, 1);
    assert.equal(row.attempts, 1);
    pass(checks, "S10.1", { deliveryId: row.id });
    pass(checks, "S10.2");
    pass(checks, "S10.3", { attempts: row.attempts });
    const stored = queryJSON(
      `SELECT row_to_json(t) FROM (
         SELECT event_id, event_kind, event_type FROM webhook_deliveries WHERE id=${sqlText(row.id)}
       ) t`,
    );
    assert.equal(stored.event_id, null);
    assert.equal(stored.event_kind, "subscription.test");
    assert.equal(stored.event_type, "notification.event.v1");
    assert.equal(
      outboxCount(`payload->>'kind'='subscription.test'`),
      0,
      "test events never enter outbox_events",
    );
    pass(checks, "S10.4");
    return { deliveryId: row.id };
  });

  /* --------------------------------------------------------- S11 retention */
  await scene(11, "保留期清理只删除终态", async () => {
    const succeeded = queryJSON(
      `SELECT row_to_json(t) FROM (
         SELECT id FROM webhook_deliveries WHERE state='succeeded' ORDER BY created_at LIMIT 1
       ) t`,
    );
    const dead = queryJSON(
      `SELECT row_to_json(t) FROM (
         SELECT id FROM webhook_deliveries WHERE state='dead' ORDER BY created_at LIMIT 1
       ) t`,
    );
    assert.ok(succeeded?.id && dead?.id);
    pg.queryDb(
      database,
      `UPDATE webhook_deliveries SET created_at=clock_timestamp() - interval '3 days'
        WHERE id IN (${sqlText(succeeded.id)}, ${sqlText(dead.id)})`,
    );
    const pendingId = "whd-p3t069-retention-pending";
    pg.queryDb(
      database,
      `INSERT INTO webhook_deliveries(
         id, subscription_id, organization_id, project_id, event_type, event_kind, payload,
         state, attempts, max_attempts, available_at, is_test, triggered_by_user_id, created_at)
       VALUES (
         ${sqlText(pendingId)}, ${sqlText(whsTest.subscription.subscriptionId)}, ${sqlText(orgId)},
         ${sqlText(projectId)}, 'notification.event.v1', 'subscription.test', '{}'::jsonb,
         'pending', 0, 1, clock_timestamp() + interval '1 day', true, ${sqlText(adminUserId)},
         clock_timestamp() - interval '3 days')`,
    );
    await waitFor(
      "retention cleanup",
      () =>
        Number(
          pg.queryDb(
            database,
            `SELECT count(*) FROM webhook_deliveries WHERE id IN (${sqlText(succeeded.id)}, ${sqlText(dead.id)})`,
          ),
        ) === 0,
      30000,
      500,
    );
    assert.equal(
      Number(
        pg.queryDb(
          database,
          `SELECT count(*) FROM webhook_deliveries WHERE id=${sqlText(pendingId)}`,
        ),
      ),
      1,
      "pending rows must never be purged",
    );
    pg.queryDb(
      database,
      `DELETE FROM webhook_deliveries WHERE id=${sqlText(pendingId)}`,
    );
    pass(checks, "S11.1", { succeeded: succeeded.id, dead: dead.id });
    pass(checks, "S11.2", { pending: pendingId });
  });

  /* -------------------------------------------------------------- S12 UI */
  await scene(12, "管理端浏览器状态矩阵（生产 admin-web）", async () => {
    browser = await launchBrowser();
    const { AxeBuilder: Axe } = await import("@axe-core/playwright");
    AxeBuilder = Axe;
    run.environment.browser = {
      engine: "chromium",
      playwright: "1.65.1",
      axe: "@axe-core/playwright 4.14.0",
    };

    adminContext = await newContext(browser, { theme: "pine" });
    adminPage = await adminContext.newPage();
    diagnosePage(adminPage, "S12-admin", (entry) => pageErrors.push(entry));
    const adminRequests = recordRequests(adminPage);
    await loginViaUi(adminPage, stack.coreOrigin, adminEmail, password);
    await gotoHash(adminPage, stack.coreOrigin, "/org/notifications");
    const orgReady = async () => {
      await adminPage.getByText("通知与 Webhooks", { exact: true }).first().waitFor();
      await adminPage.getByRole("region", { name: "通知订阅列表" }).waitFor();
    };
    await orgReady();
    assert.ok(
      (await adminPage.getByRole("button", { name: "新建订阅" }).count()) >= 1,
    );
    assert.ok((await adminPage.getByText("SMTP 邮件配置", { exact: false }).count()) >= 1);
    pass(checks, "S12.1");

    // Create one real subscription through the form.
    const uiName = `P3T069 UI 订阅 ${runLabel}`;
    const uiSecret = `ui-secret-${crypto.randomBytes(12).toString("hex")}`;
    await adminPage.getByRole("button", { name: "新建订阅" }).first().click();
    await adminPage.locator("#webhook-subscription-name").waitFor({ state: "visible" });
    await adminPage.locator("#webhook-subscription-name").fill(uiName);
    await adminPage
      .locator("#webhook-subscription-target-url")
      .fill(`http://p3t069.localtest.me:${receiver.port}/webhook-ui`);
    await adminPage.locator("#webhook-subscription-secret").fill(uiSecret);
    await adminPage.getByRole("button", { name: "创建订阅" }).click();
    await adminPage
      .locator('[data-testid="webhook-onetime-secret"]')
      .waitFor({ state: "visible" });
    assert.ok(
      (await adminPage.locator('[data-testid="webhook-onetime-secret"]').innerText()).includes(uiSecret),
    );
    const storageLeak = await adminPage.evaluate(
      ({ secret }) => {
        const values = [];
        for (let index = 0; index < localStorage.length; index += 1)
          values.push(localStorage.getItem(localStorage.key(index) ?? "") ?? "");
        for (let index = 0; index < sessionStorage.length; index += 1)
          values.push(sessionStorage.getItem(sessionStorage.key(index) ?? "") ?? "");
        return values.some((value) => value.includes(secret));
      },
      { secret: uiSecret },
    );
    assert.equal(storageLeak, false);
    pass(checks, "S12.2");

    await adminPage.getByRole("button", { name: "我已保存" }).click();
    await adminPage
      .locator('[data-testid="webhook-onetime-secret"]')
      .waitFor({ state: "hidden" });
    await orgReady();
    assert.equal(
      (await adminPage.getByText(uiSecret, { exact: false }).count()),
      0,
      "secret must not survive in the page DOM after clearing",
    );
    await adminPage.reload({ waitUntil: "domcontentloaded" });
    await orgReady();
    assert.equal(
      (await adminPage.getByText(uiSecret, { exact: false }).count()),
      0,
    );
    assert.equal(
      await adminPage.locator('[data-testid="webhook-onetime-secret"]').count(),
      0,
    );
    const uiSubs = await ok(adminSession, "GET", scopePath("organization"));
    const uiSubscription = uiSubs.body.items.find((item) => item.name === uiName);
    assert.ok(uiSubscription, "UI-created subscription is in the real list");
    assert.equal(uiSubscription.hasSecret, true);
    assert.equal(uiSubscription.secretPrefix, uiSecret.slice(0, 6));
    whsUi = { subscription: uiSubscription, secret: uiSecret, etag: '' };
    pass(checks, "S12.3", { subscriptionId: uiSubscription.subscriptionId });

    // 412 keeps the draft; only an explicit reload replaces it.
    const row = adminPage.locator("tr", { hasText: uiName }).first();
    await row.getByRole("button", { name: "编辑" }).click();
    await adminPage.locator("#webhook-subscription-name").waitFor({ state: "visible" });
    await adminPage.waitForFunction(
      () => !document.querySelector("#webhook-subscription-name")?.hasAttribute("disabled"),
    );
    assert.equal(
      await adminPage.locator("#webhook-subscription-name").inputValue(),
      uiName,
    );
    const current = await ok(
      adminSession,
      "GET",
      scopePath("organization", `/${uiSubscription.subscriptionId}`),
    );
    await ok(
      adminSession,
      "PATCH",
      scopePath("organization", `/${uiSubscription.subscriptionId}`),
      { name: `${uiName} 服务端版本` },
      { "If-Match": current.etag },
    );
    const draftName = `${uiName} 草稿保留`;
    await adminPage.locator("#webhook-subscription-name").fill(draftName);
    await adminPage.getByRole("button", { name: "保存修改" }).click();
    await adminPage.getByText("服务器拒绝了本次保存", { exact: false }).waitFor();
    assert.equal(
      await adminPage.locator("#webhook-subscription-name").inputValue(),
      draftName,
    );
    await adminPage.getByRole("button", { name: "查看最新版本" }).click();
    await adminPage.locator('dl[aria-label="最新订阅版本"]').waitFor();
    await adminPage.getByRole("button", { name: "重新载入最新版本" }).click();
    await adminPage.getByRole("button", { name: "确认重新载入" }).click();
    await waitFor(
      "reloaded latest name",
      async () =>
        (await adminPage.locator("#webhook-subscription-name").inputValue()) ===
        `${uiName} 服务端版本`,
      10000,
      150,
    );
    pass(checks, "S12.4");
    await adminPage.getByRole("dialog").getByRole("button", { name: "取消" }).click();
    await adminPage.getByRole("dialog").waitFor({ state: "hidden" });

    // Toggle reads the single subscription first, then PATCHes with its ETag.
    const switchControl = adminPage.getByRole("switch", { name: `停用订阅 ${uiName}` });
    await switchControl.click();
    await adminPage.getByText("已停用订阅", { exact: false }).first().waitFor();
    const toggleGet = adminRequests.filter(
      (entry) =>
        entry.method === "GET" &&
        entry.url.endsWith(`/webhook-subscriptions/${uiSubscription.subscriptionId}`),
    );
    const togglePatch = adminRequests.find(
      (entry) =>
        entry.method === "PATCH" &&
        entry.url.endsWith(`/webhook-subscriptions/${uiSubscription.subscriptionId}`) &&
        entry.headers["if-match"] !== undefined,
    );
    assert.ok(toggleGet.length >= 1, "toggle must GET the single subscription");
    assert.ok(togglePatch, "toggle PATCH must carry If-Match");
    assert.match(togglePatch.headers["if-match"], /^"[^"]*"$/);
    pass(checks, "S12.5", { ifMatch: togglePatch.headers["if-match"] });

    // Re-enable so the one-click test exercises a successful delivery.
    await adminPage.getByRole("switch", { name: `启用订阅 ${uiName}` }).click();
    await adminPage.getByText("已启用订阅", { exact: false }).first().waitFor();

    // One-click test and polling.
    const updatedRow = adminPage.locator("tr", { hasText: uiName }).first();
    await updatedRow.getByRole("button", { name: "测试" }).click();
    await adminPage.getByText("测试投递已完成", { exact: false }).first().waitFor({ timeout: 30000 });
    await adminPage.getByText("测试", { exact: true }).first().waitFor();
    pass(checks, "S12.6");

    // Delivery filtering is a server query; cursor pagination shows page 2.
    for (let index = 0; index < 21; index += 1) {
      await ok(
        adminSession,
        "POST",
        scopePath("organization", `/${uiSubscription.subscriptionId}/tests`),
        undefined,
      );
    }
    await waitFor(
      "21 extra test deliveries",
      () =>
        Number(
          pg.queryDb(
            database,
            `SELECT count(*) FROM webhook_deliveries WHERE subscription_id=${sqlText(uiSubscription.subscriptionId)}`,
          ),
        ) >= 22,
      60000,
      300,
    );
    await adminPage.getByRole("button", { name: "刷新" }).first().click();
    await adminPage.locator("#delivery-state").click();
    await adminPage.getByRole("option", { name: "成功", exact: true }).click();
    await waitFor(
      "filtered delivery request",
      () =>
        adminRequests.some(
          (entry) =>
            entry.url.includes("/organizations/") &&
            entry.url.includes("/webhook-deliveries") &&
            entry.url.includes("state=succeeded"),
        ),
      15000,
    );
    // Reset then paginate: page 1 reports 20 rows and offers next.
    await adminPage.getByRole("button", { name: "重置筛选" }).click();
    await adminPage.getByText("本页 20 条", { exact: false }).waitFor({ timeout: 15000 });
    const nextButton = adminPage.getByRole("button", { name: "下一页" });
    assert.equal(await nextButton.isDisabled(), false);
    await nextButton.click();
    await adminPage.getByText("第 2 页", { exact: false }).waitFor();
    assert.ok(
      adminRequests.some(
        (entry) => entry.url.includes("/webhook-deliveries") && entry.url.includes("cursor="),
      ),
      "cursor pagination must be a server request",
    );
    await adminPage.getByRole("button", { name: "上一页" }).click();
    await adminPage.getByText("第 1 页", { exact: false }).waitFor();
    pass(checks, "S12.7");

    // Archived Project read-only page.
    await gotoHash(
      adminPage,
      stack.coreOrigin,
      `/projects/${archiveProjectId}/notifications`,
    );
    await adminPage.getByRole("heading", { name: "通知", exact: true }).waitFor();
    await adminPage.getByText("已归档 · 只读", { exact: false }).waitFor();
    assert.equal(
      await adminPage.getByRole("button", { name: "新建订阅" }).count(),
      0,
    );
    await adminPage.getByText("只读", { exact: true }).first().waitFor();
    const archivedSwitch = adminPage
      .getByRole("switch", { name: "启用订阅 P3T069 归档只读订阅" })
      .first();
    if ((await archivedSwitch.count()) > 0) assert.equal(await archivedSwitch.isDisabled(), true);
    pass(checks, "S12.8");

    // Member 403 view must not touch subscription endpoints at all.
    memberContext = await newContext(browser, { theme: "pine" });
    memberPage = await memberContext.newPage();
    diagnosePage(memberPage, "S12-member", (entry) => pageErrors.push(entry));
    const memberRequests = recordRequests(memberPage);
    await loginViaUi(memberPage, stack.coreOrigin, "p3t069-member", password);
    await gotoHash(memberPage, stack.coreOrigin, "/org/notifications");
    await memberPage.getByText("当前账号无访问权限", { exact: true }).waitFor();
    await memberPage
      .getByText("通知订阅与投递记录仅对组织管理员或项目管理员开放", { exact: false })
      .waitFor();
    const forbiddenRequests = memberRequests.filter((entry) =>
      /webhook-subscriptions|webhook-deliveries|notification-smtp-settings/.test(entry.url),
    );
    assert.deepEqual(forbiddenRequests, []);
    pass(checks, "S12.9", { requests: memberRequests.length });

    // Responsive + axe on the organization and Project pages.
    await gotoHash(adminPage, stack.coreOrigin, "/org/notifications");
    await orgReady();
    const orgProbe = await probeResponsiveAxe(adminPage, {
      label: "organization notifications",
      AxeBuilder,
      ready: orgReady,
    });
    assert.ok(
      orgProbe.every(
        (entry) => entry.overflow.documentOverflowPx === 0 && entry.axe.critical === 0 && entry.axe.serious === 0,
      ),
    );
    pass(checks, "S12.10", { combinations: orgProbe.length });
    pass(checks, "S12.11", {
      axe: orgProbe.map((entry) => entry.axe.all),
    });

    const projectReady = async () => {
      await adminPage.getByRole("heading", { name: "通知", exact: true }).waitFor();
      await adminPage.getByRole("region", { name: "通知订阅列表" }).waitFor();
    };
    await gotoHash(adminPage, stack.coreOrigin, `/projects/${projectId}/notifications`);
    await projectReady();
    assert.ok(
      (await adminPage.getByText("使用组织级 SMTP 配置", { exact: false }).count()) >= 1,
    );
    const projectProbe = await probeResponsiveAxe(adminPage, {
      label: "project notifications",
      AxeBuilder,
      ready: projectReady,
    });
    assert.ok(
      projectProbe.every(
        (entry) => entry.overflow.documentOverflowPx === 0 && entry.axe.critical === 0 && entry.axe.serious === 0,
      ),
    );
    pass(checks, "S12.12", { combinations: projectProbe.length });
    pass(checks, "S12.13", {
      axe: projectProbe.map((entry) => entry.axe.all),
    });

    // Dialog focus restoration and keyboard reach on the organization page.
    await adminPage.setViewportSize({ width: 1440, height: 900 });
    await adminPage.evaluate(() => {
      window.localStorage.setItem("docfabric:console-theme", "pine");
    });
    await gotoHash(adminPage, stack.coreOrigin, "/org/notifications");
    await orgReady();
    const createTrigger = adminPage.getByRole("button", { name: "新建订阅" }).first();
    await createTrigger.focus();
    await createTrigger.click();
    await adminPage.getByRole("dialog").waitFor({ state: "visible" });
    await adminPage.getByRole("dialog").getByRole("button", { name: "取消" }).click();
    await adminPage.getByRole("dialog").waitFor({ state: "hidden" });
    await waitFor(
      "focus restored to create trigger",
      async () => {
        const focused = await adminPage.evaluate(
          () => (document.activeElement?.textContent ?? "").trim(),
        );
        return focused.includes("新建订阅");
      },
      5000,
      100,
    );
    pass(checks, "S12.14");
    await createTrigger.focus();
    await tabUntil(adminPage, (element) =>
      element.ariaLabel.includes("订阅") ||
      element.tag === "select" ||
      element.role === "switch",
    );
    pass(checks, "S12.15");

    // Retain visual evidence of the two primary pages in their desktop and
    // mobile dark-theme states (the probes above already asserted overflow/axe).
    await adminPage.setViewportSize({ width: 1440, height: 900 });
    await adminPage.evaluate(() => {
      window.localStorage.setItem("docfabric:console-theme", "pine");
    });
    await gotoHash(adminPage, stack.coreOrigin, "/org/notifications");
    await orgReady();
    await screenshot("org-desktop-pine");
    await adminPage.setViewportSize({ width: 390, height: 844 });
    await adminPage.evaluate(() => {
      window.localStorage.setItem("docfabric:console-theme", "midnight");
    });
    await gotoHash(adminPage, stack.coreOrigin, `/projects/${projectId}/notifications`);
    await projectReady();
    assert.equal(
      await adminPage.evaluate(() =>
        document.documentElement.getAttribute("data-console-theme"),
      ),
      "midnight",
    );
    await screenshot("project-mobile-midnight");
    return {
      orgCombinations: orgProbe.length,
      projectCombinations: projectProbe.length,
    };
  });
} catch (error) {
  exitCode = 1;
  run.result = "failed";
  run.error = String(error?.stack ?? error);
  failure = {
    scene: currentScene,
    error: run.error,
    checks: [...checks.values()].filter((entry) => entry.status !== "pass"),
    environment: run.environment,
  };
  console.error(`FAIL [${currentScene}]: ${run.error}`);
  // Capture evidence before teardown.
  try {
    await screenshot("failure");
  } catch {
    /* screenshots are best effort */
  }
  try {
    fs.writeFileSync(
      path.join(logsDir, `${runLabel}-core.log`),
      coreState?.log ?? "core not started",
    );
    fs.writeFileSync(
      path.join(logsDir, `${runLabel}-worker.log`),
      workerState?.log ?? "worker not started",
    );
    fs.writeFileSync(
      path.join(evidenceDir, `P3-T069-failure-${runLabel}.json`),
      JSON.stringify(failure, null, 2) + "\n",
    );
  } catch {
    /* best effort */
  }
} finally {
  run.finishedAt = new Date().toISOString();
  run.seconds = Math.round((Date.now() - startedAtMs) / 1000);
  if (run.result === "running") run.result = "passed";

  if (exitCode === 0) {
    // Keep the banner clean: any page diagnostic fails S12.16.
    try {
      if (pageErrors.length === 0) {
        pass(checks, "S12.16", { errors: 0 });
      } else {
        checks.get("S12.16").detail = pageErrors;
      }
    } catch {
      /* manifest must stay authoritative */
    }
  }
  for (const entry of checks.values()) {
    if (entry.status !== "pass" && entry.detail === undefined)
      entry.detail = "not executed";
  }
  const failing = [...checks.values()].filter((entry) => entry.status !== "pass");
  if (exitCode === 0 && failing.length > 0) {
    exitCode = 1;
    run.result = "failed";
    run.error = `checks not passed: ${failing.map((entry) => entry.id).join(",")}`;
  }
  run.checks = [...checks.values()];
  run.summary = {
    pass: run.checks.filter((entry) => entry.status === "pass").length,
    fail: run.checks.filter((entry) => entry.status !== "pass").length,
    unverified: 0,
  };
  if (pageErrors.length > 0) {
    run.result = "failed";
    exitCode = 1;
    run.error = run.error ?? `page errors: ${pageErrors.length}`;
  }

  try {
    if (browser) await browser.close();
  } catch {
    /* best effort */
  }
  await tracker.dispose({ keepContainers: keepStack });

  const report = loadReport() ?? {
    schemaVersion: 1,
    task: "P3-T069",
    epic: "P3-E14",
    baseline: "codex/v1.1-batch-d@8f244499",
    updatedAt: null,
    passed: false,
    totalChecks: 0,
    runs: [],
  };
  report.updatedAt = new Date().toISOString();
  report.runs = report.runs.filter((entry) => entry.label !== run.label);
  report.runs.push(run);
  report.runs.sort((a, b) => a.label.localeCompare(b.label));
  report.totalChecks = report.runs.reduce(
    (total, entry) => total + entry.checks.length,
    0,
  );
  report.passed =
    report.runs.length === 2 &&
    report.runs.map((entry) => entry.label).join(",") === "round-1,round-2" &&
    report.runs.every(
      (entry) =>
        entry.result === "passed" &&
        entry.summary.fail === 0 &&
        entry.summary.unverified === 0 &&
        entry.pageErrors.length === 0,
    );
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(
    `P3-T069 ${run.label}: ${run.result}; checks=${run.summary.pass} pass / ${run.summary.fail} fail / ${run.summary.unverified} unverified; ` +
      `pageErrors=${pageErrors.length}; report passed=${report.passed} runs=${report.runs.length}`,
  );
  if (keepStack) console.log("P3T069_KEEP_STACK=1: containers kept for diagnosis");
  process.exitCode = exitCode;
}
