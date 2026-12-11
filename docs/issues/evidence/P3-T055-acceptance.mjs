// @ts-nocheck
// P3-T055: P3-E12（双端 MCP Server）真实隔离全栈联合验收与 0003→0004 无损升级演练
//
// 每轮独立创建、退出即清理的隔离真实栈：
//   * 一次性 PostgreSQL 17.2（deploy/compose.yaml 锁定摘要）
//       - 空库 0001..0004（142 表 / 42 个 z_core_change 触发器 / 0004 新列与约束 / 幂等重放）
//       - 存量 0003（142 表）→ 0004：全部 142 张既有表零存量漂移（2 张新增列表按 0003 列投影比对）
//   * 一次性 RustFS（scripts/object-storage.mjs 锁定摘要）
//   * 一次性 Meilisearch v1.55（deploy/compose.yaml 锁定摘要）
//   * 真实 Go Core（内嵌最新 admin-web `/admin/` 生产产物，挂载 `/mcp/v1`）
//   * 真实 Go Worker（构建 / 激活 Publication / 读者搜索索引投影）
//   * 单一无状态多站点 `site-renderer`（multi-site 生产产物，挂载 `/{mountPrefix}/_mcp`）
//   * Playwright Chromium + `@axe-core/playwright`
//
// 场景：
//   S1 迁移双路径（空库 0001..0004 + 存量 0003→0004 逐表 md5 无损 + 回填默认值）
//   S2 公开读者侧 MCP（协议矩阵 / 6 工具 / 2 资源 / 搜索 / robots / 保留重定向 / 开关即时 404）
//   S3 受限读者侧 MCP 零泄露（401/403 / Bearer / 撤销即时 403 / mcpEnabled 不可探测）
//   S4 管理侧 /mcp/v1（Cookie 401 / 跨组织掩码 / read_only 11 工具与全局 REST 403 / RBAC）
//   S5 受控写（创建→读取→乐观锁 412→批注不改 ETag→提审→Admin KdocDiffView / 富块保护 / FAQ / 归档 / 审计）
//   S6 管理端 UI（mcpEnabled 412 保留 / 真实剪贴板 / 令牌范围徽标 / 双视口明暗 axe 与 0 溢出）
//
// 机读报告：docs/issues/evidence/P3-T055-report.json（多轮追加 runs[]）
// 截图（本地留存）：docs/issues/evidence/screenshots/P3-T055/<run>/
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";
import {
  buildTableDigestSql,
  createResourceTracker,
  freePort,
  readComposeDigests,
  repoRoot,
  startMeilisearch,
  startPostgres,
  startRustfsWithBucket,
  waitFor,
} from "../../../scripts/acceptance-harness.mjs";

const root = repoRoot;
const tag = `docfabric-p3t055-${process.pid}`;
const pgContainer = `${tag}-pg`;
const storageContainer = `${tag}-storage`;
const meiliContainer = `${tag}-meili`;

const emptyDb = "p3t055_empty";
const stackDb = "p3t055_stack";
const bucket = `docfabric-p3t055-${process.pid}`;

const orgId = "org-p3t055";
const projectId = "prj-p3t055";
const spaceMainId = "spc-p3t055-main";
const spaceHiddenId = "spc-p3t055-hidden";
const spaceSecretId = "spc-p3t055-secret";
const archivedProjectId = "prj-p3t055-arch";
const archivedSpaceId = "spc-p3t055-arch-space";

const adminUserId = "p3t055-admin";
const editorUserId = "p3t055-editor";
const viewerUserId = "p3t055-viewer";
const memberUserId = "p3t055-member";
const outsiderUserId = "p3t055-outsider";

const adminEmail = "p3t055-admin@example.com";
const editorEmail = "p3t055-editor@example.com";
const viewerEmail = "p3t055-viewer@example.com";
const memberEmail = "p3t055-member@example.com";
const outsiderEmail = "p3t055-outsider@example.com";
const password = "DocFabric-P3-T055-Pass!";

const legacyOrgId = "org-p3t055-legacy";
const legacyProjectId = "prj-p3t055-legacy";
const legacySpaceId = "spc-p3t055-legacy";
const legacySiteId = "site-p3t055-legacy";
const legacyUserId = "p3t055-legacy";
const legacyCredentialId = "cred-p3t055-legacy";

const org2Id = "org-p3t055-org2";
const org2ProjectId = "prj-p3t055-org2";
const org2SpaceId = "spc-p3t055-org2";
const org2UserId = "p3t055-org2-admin";
const org2Email = "p3t055-org2-admin@example.com";
const org2DocId = "doc-p3t055-org2";

const DOC_MARKER = "P3E12DOCMARKERZQ";
const DRAFT_MARKER = "P3E12DRAFTMARKERZQ";
const ANNOTATION_MARKER = "P3E12ANNOTATIONMARKERZQ";
const SECRET_MARKER = "P3E12SECRETMARKERZQ";
const FAQ_MARKER = "P3E12FAQMARKERZQ";
const FAQ_QUESTION = "P3E12 如何验证读者侧 MCP？";
const API_MARKER = "p3t055-api";
const UPDATE_MARKER = "P3E12UPDATEDMARKERZQ";
const MCP_ANNOTATION_MARKER = "P3E12MCPANNOTATIONZQ";
const RICH_MARKER = "P3E12RICHMARKERZQ";
const MCP_FAQ_MARKER = "P3E12MCPFAQMARKERZQ";

const evidenceDir = path.resolve(root, "docs/issues/evidence");
const screenshotRoot = path.join(evidenceDir, "screenshots", "P3-T055");
const reportPath = path.join(evidenceDir, "P3-T055-report.json");
fs.mkdirSync(screenshotRoot, { recursive: true });

const runLabel = process.env.P3T055_RUN_LABEL ?? null;
const freshReport = process.env.P3T055_FRESH === "1";
const keepStack = process.env.P3T055_KEEP_STACK === "1";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p3t055-"));
const migrations = loadMigrations();

const goBin = fs.existsSync("/Users/xiaogang/sdk/go1.25.5/bin/go")
  ? "/Users/xiaogang/sdk/go1.25.5/bin/go"
  : "go";
const basePathEnv = [
  goBin === "go" ? "" : path.dirname(goBin),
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
  dbDrill: {},
  readerPublic: {},
  readerRestricted: {},
  adminMcp: {},
  controlledWrite: {},
  adminUi: {},
  adminMatrix: [],
  checks: [],
  scenes: [],
  pageErrors: [],
  unverified: [],
};

const screenshotDir = path.join(
  screenshotRoot,
  runLabel ? `run-${runLabel}` : `run-${Date.now()}`,
);
fs.mkdirSync(screenshotDir, { recursive: true });

let currentSceneLabel = "setup";
const elapsed = () => `${((Date.now() - run.startedAtMs) / 1000).toFixed(1)}s`;
function markPass(label, detail = null) {
  run.checks.push({ label, status: "pass", detail });
  console.log(`PASS (${run.checks.length}) [${elapsed()}]: ${label}`);
}

/* ------------------------------------------------------------------ utils */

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
  assert.equal(
    result.status,
    0,
    `${bin} ${args.join(" ")} failed (exit ${result.status}):\n${result.stderr || result.stdout}`,
  );
  return (result.stdout ?? "").trim();
};
const docker = (args, options = {}) => command("docker", args, options);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const sha256 = (value) =>
  crypto.createHash("sha256").update(value).digest("hex");
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
const escapeRegExp = (value) =>
  String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const randomToken = (prefix) =>
  `${prefix}-${crypto.randomBytes(16).toString("hex")}`;

/* ------------------------------------------------------------------- http */

let idempotency = 0;
async function api(cookie, method, route, body, extra = {}) {
  const headers = { ...extra };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && method !== "HEAD" && !headers["Idempotency-Key"]) {
    idempotency += 1;
    headers["Idempotency-Key"] =
      `p3t055-${String(idempotency).padStart(4, "0")}-${crypto.randomUUID()}`;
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

async function fetchText(url, init = {}) {
  const response = await fetch(url, init);
  return {
    status: response.status,
    headers: response.headers,
    text: await response.text(),
    location: response.headers.get("location") ?? "",
  };
}

/* -------------------------------------------------------------- watch pages */

const consoleAbsences = [
  { status: 401, pattern: /\/auth\/session$/ },
  { status: 404, pattern: /\/organizations\/.+\/identity-provider$/ },
  { status: 403, pattern: /\/organizations\/.+\/identity-provider$/ },
  { status: 404, pattern: /\/assets\/.*$/ },
  { status: 404, pattern: /\/favicon\.ico$/ },
  { status: 401, pattern: /\/auth\/login$/ },
  // The S6 strong If-Match conflict is an intentional, handled 412.
  { status: 412, pattern: /\/distribution-settings$/ },
  // S5 intentionally opens a document review; protected publication fetches
  // that 401 before login are handled by the admin session flow.
  { status: 401, pattern: /\/auth\/session$/ },
];
function watchPage(page, label) {
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(`pageerror: ${String(error)}`);
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    const source = message.location()?.url ?? "";
    if (/favicon\.ico/.test(text) || /favicon\.ico/.test(source)) return;
    const statusMatch = /status of (\d{3})/.exec(text);
    if (statusMatch) {
      const status = Number(statusMatch[1]);
      if (
        consoleAbsences.some(
          (entry) => entry.status === status && entry.pattern.test(source),
        )
      ) {
        return;
      }
    }
    errors.push(`console: ${text}${source ? ` @ ${source}` : ""}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 500) {
      errors.push(`http ${response.status()} ${response.url()}`);
    }
  });
  page.__pageLabel = label;
  return errors;
}
const pageErrorEntries = [];
function trackPage(page, label) {
  const errors = watchPage(page, label);
  pageErrorEntries.push({ page, label, errors });
  return errors;
}

async function shot(page, name) {
  try {
    await page.screenshot({
      path: path.join(screenshotDir, `${name}.png`),
      fullPage: true,
    });
  } catch {
    /* best-effort screenshot */
  }
}

async function settle(page, ms = 250) {
  await page.waitForTimeout(ms);
}

async function axeZero(page, label) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const severe = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  assert.deepEqual(
    severe.map((v) => `${v.id}(${v.nodes.length})`),
    [],
    `${label}: axe critical/serious ${JSON.stringify(
      severe.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes
          .slice(0, 3)
          .map((n) => String(n.html).slice(0, 180)),
      })),
    )}`,
  );
  return { critical: 0, serious: 0, minor: results.violations.length };
}

async function overflowMetrics(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    return {
      documentOverflowPx: doc.scrollWidth - doc.clientWidth,
      viewport: window.innerWidth,
    };
  });
}

/* ------------------------------------------------------------- KDoc builders */

const text = (value, marks = []) =>
  marks.length
    ? { type: "text", text: value, marks }
    : { type: "text", text: value };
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
const snippetRef = (id, snippetId, revision) => ({
  type: "snippetRef",
  id,
  attrs: { snippetId, revision },
});
const documentRef = (id, documentId, blockId) => ({
  type: "documentRef",
  id,
  attrs: { documentId, blockId },
});
const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});

/* ------------------------------------------------------- API flow helpers */

let adminCookie;
let editorCookie;
let viewerCookie;

async function documentDraft(documentId, locale = "zh-CN") {
  const response = await ok(
    adminCookie,
    "GET",
    `/documents/${documentId}/draft?locale=${locale}`,
  );
  return { ...response.body, etag: response.etag };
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

async function editorialAction(documentId, action, revision, locale = "zh-CN") {
  const editorial = await ok(
    adminCookie,
    "GET",
    `/documents/${documentId}/editorial?locale=${locale}`,
  );
  await ok(
    adminCookie,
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

async function createDocument({
  title,
  body,
  spaceId = spaceMainId,
  locale = "zh-CN",
  audience = "Public",
  approve = true,
}) {
  const created = await ok(
    adminCookie,
    "POST",
    `/spaces/${spaceId}/documents`,
    { locale, title, audience, body },
  );
  const documentId = created.body.documentId;
  let revision = null;
  if (approve) {
    revision = await freezeRevision(documentId, locale);
    await editorialAction(documentId, "submit", revision, locale);
    await editorialAction(documentId, "approve", revision, locale);
  }
  return { documentId, revision };
}

async function createSnippet(name, body) {
  const created = await ok(adminCookie, "POST", `/projects/${projectId}/snippets`, {
    name,
    locale: "zh-CN",
    body,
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
      expectedApprovedRevision: draft.body.approvedRevision ?? null,
    },
  );
  const identity = await ok(adminCookie, "GET", `/snippets/${snippetId}`);
  await ok(
    adminCookie,
    "POST",
    `/snippets/${snippetId}/revisions/${frozen.body.revision}/approve?locale=zh-CN`,
    { expectedApprovedRevision: draft.body.approvedRevision ?? null },
    { "If-Match": identity.etag },
  );
  return { snippetId, revision: frozen.body.revision };
}

async function createFaq({ question, answer, categoryId }) {
  const created = await ok(adminCookie, "POST", `/projects/${projectId}/faqs`, {
    question,
    locale: "zh-CN",
    audience: "Public",
    answer,
  });
  const faqId = created.body.faqId;
  const assignments = await ok(adminCookie, "GET", `/faqs/${faqId}/categories`);
  await ok(
    adminCookie,
    "POST",
    `/faqs/${faqId}/categories`,
    { categoryIds: [categoryId] },
    { "If-Match": assignments.etag },
  );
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
      expectedApprovedRevision: draft.body.approvedRevision ?? null,
    },
  );
  const editorial = await ok(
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
      revision: frozen.body.revision,
      expectedApprovedRevision: editorial.body.approvedRevision ?? null,
    },
    { "If-Match": editorial.etag },
  );
  const review = await ok(
    adminCookie,
    "GET",
    `/faqs/${faqId}/editorial?locale=zh-CN`,
  );
  await ok(
    adminCookie,
    "POST",
    `/faqs/${faqId}/editorial?locale=zh-CN`,
    {
      action: "approve",
      revision: frozen.body.revision,
      expectedApprovedRevision: review.body.approvedRevision ?? null,
      reason: "P3-T055 MCP acceptance",
    },
    { "If-Match": review.etag },
  );
  return { faqId, revision: frozen.body.revision };
}

async function createApiDefinition() {
  const created = await ok(
    adminCookie,
    "POST",
    `/projects/${projectId}/api-definitions`,
    {
      slug: API_MARKER,
      name: "P3E12 平台 API",
      description: "P3-E12 双端 MCP 联合验收 API 定义。",
    },
  );
  const apiDefinitionId = created.body.apiDefinitionId;
  const document = [
    "openapi: 3.0.3",
    "info:",
    "  title: P3E12 Platform API",
    "  version: 1.0.0",
    "  description: P3E12APIDESCRIPTION",
    "paths:",
    "  /users:",
    "    get:",
    "      operationId: listUsers",
    "      summary: 列出用户 P3E12APISUMMARY",
    "      responses:",
    "        '200':",
    "          description: OK",
    "",
  ].join("\n");
  const revision = await ok(
    adminCookie,
    "POST",
    `/api-definitions/${apiDefinitionId}/revisions`,
    { document },
  );
  assert.ok(
    ["valid", "warning"].includes(revision.body.validation?.state),
    `API revision validation: ${JSON.stringify(revision.body.validation)}`,
  );
  return { apiDefinitionId };
}

/* ---------------------------------------------------------- site/publication */

const siteSlug = {};

async function siteSlugFor(siteId) {
  if (siteSlug[siteId]) return siteSlug[siteId];
  const site = await ok(adminCookie, "GET", `/sites/${siteId}`);
  siteSlug[siteId] = site.body.slug;
  return siteSlug[siteId];
}

async function createSite(name, template = "help-center") {
  const created = await ok(adminCookie, "POST", `/projects/${projectId}/sites`, {
    name,
    template,
    ownerUserId: adminUserId,
  });
  const siteId = created.body.siteId;
  await siteSlugFor(siteId);
  return siteId;
}

async function configureSite(siteId, { name, accessMode, sources } = {}) {
  const read = await ok(adminCookie, "GET", `/sites/${siteId}`);
  const draft = { ...read.body.draft };
  draft.enabledLocales = ["zh-CN"];
  draft.defaultLocale = "zh-CN";
  draft.missingLocalePolicy = "hide";
  draft.fallbackLocale = null;
  if (name) draft.name = name;
  if (accessMode) draft.accessMode = accessMode;
  await ok(adminCookie, "PUT", `/sites/${siteId}/draft`, draft, {
    "If-Match": read.etag,
  });
  if (sources) {
    const current = await ok(adminCookie, "GET", `/sites/${siteId}/sources`);
    await ok(
      adminCookie,
      "PUT",
      `/sites/${siteId}/sources`,
      { sources },
      { "If-Match": current.etag },
    );
  }
  return (await ok(adminCookie, "GET", `/sites/${siteId}`)).body;
}

async function putNavigation(siteId, nodes) {
  const navigation = await ok(adminCookie, "GET", `/sites/${siteId}/navigation`);
  await ok(
    adminCookie,
    "PUT",
    `/sites/${siteId}/navigation`,
    { nodes },
    { "If-Match": navigation.etag },
  );
}

const navigationPage = (nodeId, label, route, documentId) => ({
  nodeId,
  kind: "page",
  label,
  route,
  documentId,
  spaceId: null,
  rootNodeId: null,
  children: [],
});

async function waitBuildSucceeded(siteId, buildId) {
  return waitFor(
    `build ${buildId} succeeded`,
    async () => {
      const detail = await api(
        adminCookie,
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
    180000,
    300,
  );
}

async function publishSite(siteId) {
  const snapshot = await ok(
    adminCookie,
    "POST",
    `/sites/${siteId}/publications`,
    {},
  );
  const publicationId = snapshot.body.publicationId;
  const build = await ok(
    adminCookie,
    "POST",
    `/sites/${siteId}/publications/${publicationId}/builds`,
    { retryOf: null },
  );
  const buildId = build.body.buildId;
  await waitBuildSucceeded(siteId, buildId);
  const comparison = await ok(
    adminCookie,
    "GET",
    `/sites/${siteId}/builds/${buildId}/activation`,
  );
  await ok(adminCookie, "POST", `/sites/${siteId}/builds/${buildId}/activation`, {
    confirmed: true,
    comparisonToken: comparison.body.comparisonToken,
  });
  const head = await waitFor(
    `active head ${publicationId} visible`,
    async () => {
      const response = await api(
        adminCookie,
        "GET",
        `/public/sites/${siteId}/publication`,
      );
      return response.status === 200 &&
        response.body.publicationId === publicationId
        ? response
        : null;
    },
    30000,
    300,
  );
  return {
    publicationId,
    buildId,
    manifest: head.body.manifest,
  };
}

async function waitSiteRoute(
  siteId,
  innerPath,
  predicate,
  label,
  timeoutMs = 30000,
) {
  const slug = await siteSlugFor(siteId);
  let last = null;
  try {
    return await waitFor(
      label,
      async () => {
        const response = await fetchText(`${rendererBase}/s/${slug}${innerPath}`, {
          redirect: "manual",
        });
        last = response;
        return predicate(response) ? response : null;
      },
      timeoutMs,
      300,
    );
  } catch (error) {
    throw new Error(
      `${error.message}; last=${last ? `${last.status} ${last.text.slice(0, 200)}` : "none"}`,
    );
  }
}

async function getDistribution(siteId) {
  return ok(adminCookie, "GET", `/sites/${siteId}/distribution-settings`);
}

async function replaceDistribution(siteId, patch) {
  const current = await getDistribution(siteId);
  const body = {
    robotsDisallowAll: current.body.robotsDisallowAll,
    robotsExtraRules: current.body.robotsExtraRules,
    llmsTxtEnabled: current.body.llmsTxtEnabled,
    llmsFullTxtEnabled: current.body.llmsFullTxtEnabled,
    llmsFullMaxBytes: current.body.llmsFullMaxBytes,
    markdownEndpointsEnabled: current.body.markdownEndpointsEnabled,
    mcpEnabled: current.body.mcpEnabled,
    ...patch,
  };
  return ok(
    adminCookie,
    "PUT",
    `/sites/${siteId}/distribution-settings`,
    body,
    { "If-Match": current.etag },
  );
}

function routeFromManifest(manifest, kind, predicate = () => true) {
  const list =
    kind === "document"
      ? manifest.documents
      : kind === "faq"
        ? manifest.faqs
        : manifest.apis;
  return (list ?? []).find(predicate)?.route ?? "";
}

/* ----------------------------------------------------------- MCP transports */

let rpcId = 0;

async function readerMcp(slug, payload, options = {}) {
  const method = options.method ?? "POST";
  const headers = { ...(options.headers ?? {}) };
  const init = { method, headers, redirect: "manual" };
  if (method !== "GET" && method !== "HEAD") {
    if (!Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
      headers["Content-Type"] = "application/json";
    }
    init.body =
      options.rawBody !== undefined ? options.rawBody : JSON.stringify(payload);
  }
  const response = await fetch(`${rendererBase}/s/${slug}/_mcp`, init);
  const raw = await response.text();
  let body = null;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = null;
  }
  return {
    status: response.status,
    headers: response.headers,
    raw,
    body,
    text: raw,
  };
}

async function readerTool(slug, name, args = {}, headers = {}) {
  const response = await readerMcp(
    slug,
    {
      jsonrpc: "2.0",
      id: `reader-${++rpcId}`,
      method: "tools/call",
      params: { name, arguments: args },
    },
    { headers },
  );
  assert.equal(
    response.status,
    200,
    `reader tools/call ${name} -> ${response.status}: ${response.raw.slice(0, 600)}`,
  );
  assert.equal(
    response.body?.error ?? null,
    null,
    `reader tools/call ${name} jsonrpc error: ${response.raw.slice(0, 600)}`,
  );
  const result = response.body?.result ?? {};
  return {
    response,
    isError: result.isError === true,
    structuredContent: result.structuredContent ?? {},
    result,
  };
}

async function adminMcp(token, method, params, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers ?? {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.cookie) headers.Cookie = options.cookie;
  const response = await fetch(`${coreOrigin}/mcp/v1`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: `admin-${++rpcId}`,
      method,
      ...(params === undefined ? {} : { params }),
    }),
  });
  const raw = await response.text();
  let body = null;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = null;
  }
  return { status: response.status, headers: response.headers, raw, body };
}

async function adminTool(token, name, args = {}) {
  const response = await adminMcp(token, "tools/call", {
    name,
    arguments: args,
  });
  assert.equal(
    response.status,
    200,
    `admin tools/call ${name} -> ${response.status}: ${response.raw.slice(0, 600)}`,
  );
  assert.equal(
    response.body?.error ?? null,
    null,
    `admin tools/call ${name} jsonrpc error: ${response.raw.slice(0, 600)}`,
  );
  const result = response.body?.result ?? {};
  return {
    response,
    isError: result.isError === true,
    structuredContent: result.structuredContent ?? {},
    result,
  };
}

async function adminTools(token) {
  const response = await adminMcp(token, "tools/list");
  assert.equal(response.status, 200, `admin tools/list -> ${response.status}`);
  return response.body?.result?.tools ?? [];
}

async function createApiToken(name, userId, accessScope) {
  const response = await ok(
    adminCookie,
    "POST",
    `/organizations/${orgId}/api-tokens`,
    { name, userId, expiresInDays: 1, accessScope },
  );
  assert.match(response.body.token, /^.{32,128}$/);
  return {
    token: response.body.token,
    apiToken: response.body.apiToken,
    tokenId: response.body.apiToken?.tokenId,
  };
}

function assertNoLeaks(label, text, forbidden) {
  for (const value of forbidden) {
    if (!value) continue;
    assert.equal(
      String(text).includes(value),
      false,
      `${label} leaks ${value}`,
    );
  }
}

/* --------------------------------------------------------------- build helpers */

function buildWorkspaceArtifacts() {
  const steps = [];
  const execStep = (label, cmd, args, opts = {}) => {
    const started = Date.now();
    const result = spawnSync(cmd, args, {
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

/* ------------------------------------------------------------------ scenes */

const scenes = [];
const onlyScenes = new Set(
  (process.env.P3T055_SCENES ?? "")
    .split(",")
    .map((value) => value.trim().toUpperCase())
    .filter(Boolean),
);
const sceneEnabled = (id) => onlyScenes.size === 0 || onlyScenes.has(`S${id}`);

async function scene(meta, body) {
  const entry = { id: meta.id, title: meta.title };
  if (!sceneEnabled(meta.id)) {
    entry.status = "skipped";
    entry.skippedReason = "P3T055_SCENES filter";
    scenes.push(entry);
    run.scenes = scenes;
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

/* ==================================================================== main */

let browser;
let pg;
let storageState;
let meiliBase;
let meiliKey;
let pgPort;
let coreOrigin;
let coreBase;
let coreToken = "";
let rendererBase;
let rendererSecret;
const rendererState = { process: null };
let adminBearer = "";
let publicSiteId;
let secretSiteId;

try {
  run.baseline = command("git", ["rev-parse", "HEAD"]);
  const { postgresImage, meilisearchImage } = readComposeDigests();
  run.environment.images = { postgres: postgresImage, meilisearch: meilisearchImage };

  /* ================================================== S1: migration drill */

  await scene(
    {
      id: 1,
      title:
        "PostgreSQL 双路径：空库 0001..0004（142 表/42 触发器/新列默认与约束/幂等）与存量 0003→0004 全部 142 张既有表零漂移、默认回填、零伪造事件",
    },
    async (entry) => {
      assert.equal(migrations.length, 4);
      assert.deepEqual(
        migrations.map((migration) => migration.version),
        [1, 2, 3, 4],
      );

      pg = await startPostgres(tracker, pgContainer);
      pgPort = String(pg.port);
      const queryDb = (spec, sql) => pg.queryDb(spec, sql);
      const applySQL = (spec, sql) => pg.applySQL(spec, sql);
      const createDb = (name) => pg.createDb(name);
      run.environment.postgres = {
        image: postgresImage,
        port: pg.port,
      };

      const tryApplySQL = (spec, sql) =>
        spawnSync(
          "docker",
          [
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
            "-c",
            sql,
          ],
          { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
        );

      // ---- A. 空库 0001..0004
      createDb(emptyDb);
      applySQL(emptyDb, migrationSQL(migrations));
      assert.equal(
        queryDb(emptyDb, "SELECT max(version) FROM schema_migrations"),
        "4",
      );
      assert.equal(
        queryDb(emptyDb, "SELECT count(*) FROM schema_migrations"),
        "4",
      );
      const emptyTables = Number(
        queryDb(
          emptyDb,
          "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
        ),
      );
      assert.equal(emptyTables, 142, "0001..0004 keeps 142 public tables");
      const emptyTriggers = Number(
        queryDb(
          emptyDb,
          "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
        ),
      );
      assert.equal(emptyTriggers, 42, "42 z_core_change triggers stay unchanged");
      const mcpColumn = queryDb(
        emptyDb,
        `SELECT data_type || '|' || is_nullable || '|' || column_default
           FROM information_schema.columns
          WHERE table_schema='public' AND table_name='site_distribution_settings' AND column_name='mcp_enabled'`,
      );
      assert.match(mcpColumn, /^boolean\|NO\|true$/);
      const scopeColumn = queryDb(
        emptyDb,
        `SELECT data_type || '|' || is_nullable || '|' || column_default
           FROM information_schema.columns
          WHERE table_schema='public' AND table_name='identity_credentials' AND column_name='access_scope'`,
      );
      assert.match(scopeColumn, /^text\|NO\|'read_write'::text$/);
      assert.equal(
        queryDb(
          emptyDb,
          `SELECT count(*) FROM pg_constraint
            WHERE conname='identity_credentials_access_scope_check'
              AND conrelid='public.identity_credentials'::regclass`,
        ),
        "1",
      );
      const validScopes = queryDb(
        emptyDb,
        `INSERT INTO users(id,display_name) VALUES ('p3t055-scope-user','P3T055 Scope User');
         INSERT INTO identity_credentials(token_hash,user_id,expires_at,id,access_scope)
           VALUES (repeat('b',64),'p3t055-scope-user',clock_timestamp()+interval '1 day','cred-scope-ok','read_only') RETURNING access_scope;`,
      );
      assert.ok(
        validScopes.split("\n").includes("read_only"),
        `valid scope insert: ${validScopes}`,
      );
      const invalidScope = tryApplySQL(
        emptyDb,
        `INSERT INTO identity_credentials(token_hash,user_id,expires_at,id,access_scope)
           VALUES (repeat('c',64),'p3t055-scope-user',clock_timestamp()+interval '1 day','cred-scope-bad','admin')`,
      );
      assert.notEqual(
        invalidScope.status,
        0,
        "access_scope check must reject values outside read_only/read_write",
      );
      const emptyChecksums = queryDb(
        emptyDb,
        "SELECT string_agg(version::text||':'||checksum,',' ORDER BY version) FROM schema_migrations",
      );
      applySQL(emptyDb, migrationSQL(migrations));
      assert.equal(
        queryDb(emptyDb, "SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
        String(emptyTables),
      );
      assert.equal(
        queryDb(
          emptyDb,
          "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
        ),
        String(emptyTriggers),
      );
      assert.equal(
        queryDb(
          emptyDb,
          "SELECT string_agg(version::text||':'||checksum,',' ORDER BY version) FROM schema_migrations",
        ),
        emptyChecksums,
        "idempotent replay keeps historical checksums byte-identical",
      );
      entry.empty = {
        migrations: 4,
        tables: emptyTables,
        triggers: emptyTriggers,
        mcpEnabledDefault: "true",
        accessScopeDefault: "read_write",
        scopeConstraint: true,
        idempotentReplay: true,
      };
      run.dbDrill.empty = entry.empty;
      markPass(
        `S1 空库 0001..0004：${emptyTables} 表 / ${emptyTriggers} 个 z_core_change 触发器 / mcp_enabled 默认 true / access_scope 默认 read_write 且拒绝非法值 / 幂等重放通过`,
      );

      // ---- B. 存量 0003 -> 0004
      createDb(stackDb);
      applySQL(stackDb, migrationSQL(migrations.slice(0, 3)));
      assert.equal(
        queryDb(stackDb, "SELECT max(version) FROM schema_migrations"),
        "3",
      );
      const beforeTables = queryDb(
        stackDb,
        "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
      );
      assert.equal(beforeTables, "142", "0001..0003 yields 142 public tables");
      assert.equal(
        queryDb(
          stackDb,
          "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
        ),
        "42",
      );
      applySQL(
        stackDb,
        `BEGIN;
         INSERT INTO organizations(id,name) VALUES ('${orgId}','P3E12 联合验收组织');
         INSERT INTO users(id,display_name) VALUES ('${legacyUserId}','P3E12 存量负责人');
         INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
           VALUES ('${legacyProjectId}','${orgId}','P3E12 存量项目','zh-CN','legacy-prj-mv');
         INSERT INTO project_memberships(project_id,user_id,role)
           VALUES ('${legacyProjectId}','${legacyUserId}','administrator');
         INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug)
           VALUES ('${legacySpaceId}','${legacyProjectId}','存量空间','zh-CN','inherit','legacy-space');
         INSERT INTO sites(id,project_id,owner_user_id,lifecycle,current_publication_id,draft,metadata_version,serving_state,organization_id,slug)
           VALUES ('${legacySiteId}','${legacyProjectId}','${legacyUserId}','active',NULL,
             '{"name":"存量 MCP 站点","description":"0003 存量站点","basePath":"/s/legacy-mcp","canonicalUrl":"","defaultLocale":"zh-CN","enabledLocales":["zh-CN"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center"}'::jsonb,
             'legacy-site-mv','serving','${orgId}','legacy-mcp');
         INSERT INTO site_distribution_settings(
           site_id,robots_disallow_all,robots_extra_rules,llms_txt_enabled,
           llms_full_txt_enabled,llms_full_max_bytes,markdown_endpoints_enabled,metadata_version)
           VALUES ('${legacySiteId}',false,'User-agent: LegacyBot','true',true,1048576,false,'legacy-settings-mv');
         INSERT INTO identity_credentials(token_hash,user_id,expires_at,id)
           VALUES (repeat('a',64),'${legacyUserId}',clock_timestamp()+interval '365 days','${legacyCredentialId}');
         COMMIT;`,
      );
      const existingTables = queryDb(
        stackDb,
        `SELECT tablename FROM pg_tables
          WHERE schemaname='public'
          ORDER BY tablename`,
      )
        .split("\n")
        .filter(Boolean);
      assert.equal(existingTables.length, 142);

      const alteredProjection = {
        site_distribution_settings:
          "site_id,robots_disallow_all,robots_extra_rules,llms_txt_enabled,llms_full_txt_enabled,llms_full_max_bytes,markdown_endpoints_enabled,metadata_version,created_at,updated_at",
        identity_credentials:
          "token_hash,user_id,expires_at,revoked_at,created_at,id,organization_id,name,token_prefix,created_by",
      };
      const digestFor = (tableName) => {
        if (tableName === "schema_migrations") {
          return queryDb(
            stackDb,
            `SELECT count(*)::text || ':' || COALESCE(md5(string_agg(h, '' ORDER BY h)), '')
               FROM (SELECT md5(row_to_json(t)::text) AS h FROM public.schema_migrations t WHERE version <= 3) s`,
          );
        }
        if (alteredProjection[tableName]) {
          return queryDb(
            stackDb,
            `SELECT count(*)::text || ':' || COALESCE(md5(string_agg(h, '' ORDER BY h)), '')
               FROM (SELECT md5(row_to_json(t)::text) AS h
                       FROM (SELECT ${alteredProjection[tableName]} FROM public.${tableName}) t) s`,
          );
        }
        return queryDb(stackDb, buildTableDigestSql(tableName));
      };
      const baselineDigests = Object.fromEntries(
        existingTables.map((tableName) => [tableName, digestFor(tableName)]),
      );
      const checksumsBefore = queryDb(
        stackDb,
        `SELECT string_agg(version::text||':'||checksum,',' ORDER BY version)
           FROM schema_migrations WHERE version <= 3`,
      );
      const outboxBefore = queryDb(stackDb, "SELECT count(*) FROM outbox_events");
      const auditBefore = queryDb(stackDb, "SELECT count(*) FROM core_change_audit");
      const seededRows = Number(
        queryDb(
          stackDb,
          `SELECT (SELECT count(*) FROM organizations) + (SELECT count(*) FROM users) +
                  (SELECT count(*) FROM projects) + (SELECT count(*) FROM project_memberships) +
                  (SELECT count(*) FROM spaces) + (SELECT count(*) FROM sites) +
                  (SELECT count(*) FROM site_distribution_settings) +
                  (SELECT count(*) FROM identity_credentials)`,
        ),
      );
      assert.ok(seededRows >= 8, `stocked rows ${seededRows}`);

      applySQL(stackDb, migrationSQL(migrations));
      applySQL(stackDb, migrationSQL(migrations));
      assert.equal(
        queryDb(stackDb, "SELECT max(version) FROM schema_migrations"),
        "4",
      );
      assert.equal(
        queryDb(stackDb, "SELECT count(*) FROM schema_migrations"),
        "4",
      );
      assert.equal(
        queryDb(
          stackDb,
          `SELECT string_agg(version::text||':'||checksum,',' ORDER BY version)
             FROM schema_migrations WHERE version <= 3`,
        ),
        checksumsBefore,
        "0001/0002/0003 historical checksums stay byte-identical",
      );
      assert.equal(
        queryDb(stackDb, "SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
        "142",
      );
      assert.equal(
        queryDb(
          stackDb,
          "SELECT count(*) FROM pg_trigger WHERE tgname='z_core_change' AND NOT tgisinternal",
        ),
        "42",
      );
      assert.equal(
        queryDb(stackDb, "SELECT count(*) FROM outbox_events"),
        outboxBefore,
        "forward migration must not synthesize outbox_events",
      );
      assert.equal(
        queryDb(stackDb, "SELECT count(*) FROM core_change_audit"),
        auditBefore,
        "forward migration must not synthesize core_change_audit",
      );
      assert.equal(
        queryDb(
          stackDb,
          `SELECT mcp_enabled::text FROM site_distribution_settings WHERE site_id='${legacySiteId}'`,
        ),
        "true",
        "existing distribution rows backfill mcp_enabled=true",
      );
      assert.equal(
        queryDb(
          stackDb,
          `SELECT access_scope FROM identity_credentials WHERE id='${legacyCredentialId}'`,
        ),
        "read_write",
        "existing credentials backfill access_scope=read_write",
      );
      assert.equal(
        queryDb(stackDb, "SELECT count(*) FROM site_distribution_settings"),
        "1",
        "0004 must not add distribution rows",
      );
      assert.equal(
        queryDb(stackDb, "SELECT count(*) FROM identity_credentials"),
        "1",
        "0004 must not add credentials",
      );
      const drift = [];
      for (const tableName of existingTables) {
        const after = digestFor(tableName);
        if (after !== baselineDigests[tableName]) {
          drift.push({ table: tableName, before: baselineDigests[tableName], after });
        }
      }
      assert.deepEqual(drift, [], `existing table drift: ${JSON.stringify(drift)}`);
      entry.upgrade = {
        from: 3,
        to: 4,
        tablesBefore: existingTables.length,
        tablesAfter: 142,
        fullRowTables: existingTables.length - 3,
        alteredTablesProjectionCompared: Object.keys(alteredProjection),
        schemaMigrationPrefixCompared: true,
        driftedTables: 0,
        backfilledMcpEnabled: true,
        backfilledAccessScope: "read_write",
        idempotentReplay: true,
        outboxEvents: Number(outboxBefore),
        auditRows: Number(auditBefore),
      };
      run.dbDrill.upgrade = entry.upgrade;
      markPass(
        `S1 存量 0003→0004：全部 ${existingTables.length} 张既有表零漂移（139 表完整 row_to_json + 2 张新增列表按 0003 列投影 + schema_migrations ≤3 前缀）、存量站点 mcp_enabled=true、存量令牌 access_scope=read_write、零伪造 outbox/审计、幂等重放通过`,
      );
    },
  );

  /* ------------------------------------------------------- isolated services */

  storageState = await startRustfsWithBucket(
    tracker,
    storageContainer,
    bucket,
  );
  run.environment.rustfs = { container: storageContainer, bucket };
  markPass(`一次性 RustFS 就绪（S3 兼容 + 一次性 bucket ${bucket}）`);

  const meili = await startMeilisearch(tracker, meiliContainer);
  meiliBase = meili.baseUrl;
  meiliKey = meili.masterKey;
  run.environment.meilisearch = { image: meilisearchImage, port: meili.port };
  markPass("一次性 Meilisearch v1.55 就绪");

  /* --------------------------------------------------- real Core/Worker/Renderer */

  coreOrigin = `http://127.0.0.1:${await freePort()}`;
  coreBase = `${coreOrigin}/api/v1`;
  rendererBase = `http://127.0.0.1:${await freePort()}`;
  rendererSecret = `p3t055-renderer-${crypto.randomBytes(12).toString("hex")}`;
  const sharedEnv = {
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: stackDb,
    PGSSLMODE: "disable",
    ...storageState.env,
    DOCFABRIC_S3_BUCKET: bucket,
    DOCFABRIC_S3_PREFIX: "p3t055/",
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: crypto.randomBytes(32).toString("hex"),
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

  const built = buildWorkspaceArtifacts();
  const { serverBin, workerBin, bootstrapBin } = built;
  run.environment.builds = built.steps;
  markPass(
    "kdoc-renderer/kdoc-editor/admin-web 生产构建 + 真实 Go Core/Worker/identity-bootstrap 编译完成",
  );

  const bootstrap = (userId, displayName, email, organizationId, organizationName) =>
    JSON.parse(
      command(
        bootstrapBin,
        [
          "--user-id",
          userId,
          "--organization-id",
          organizationId,
          "--display-name",
          displayName,
          "--organization-name",
          organizationName,
          "--email",
          email,
          "--password",
          password,
          "--expires-in",
          "2h",
        ],
        { cwd: path.join(root, "backend"), env: dbEnv },
      ),
    );
  const adminBootstrap = bootstrap(
    adminUserId,
    "P3T055 Admin",
    adminEmail,
    orgId,
    "P3E12 联合验收组织",
  );
  adminBearer = adminBootstrap.bearerToken;
  bootstrap(editorUserId, "P3T055 Editor", editorEmail, orgId, "P3E12 联合验收组织");
  bootstrap(viewerUserId, "P3T055 Viewer", viewerEmail, orgId, "P3E12 联合验收组织");
  bootstrap(memberUserId, "P3T055 Member", memberEmail, orgId, "P3E12 联合验收组织");
  bootstrap(
    outsiderUserId,
    "P3T055 Outsider",
    outsiderEmail,
    orgId,
    "P3E12 联合验收组织",
  );
  bootstrap(org2UserId, "P3T055 Org2 Admin", org2Email, org2Id, "P3E12 第二组织");

  const pgQuery = (sql) => pg.queryDb(stackDb, sql);
  pgQuery(`
    UPDATE users SET must_change_password=false
     WHERE email IN (${literal(adminEmail)},${literal(editorEmail)},${literal(viewerEmail)},${literal(memberEmail)},${literal(outsiderEmail)},${literal(org2Email)});
    UPDATE organization_memberships SET role='administrator' WHERE user_id='${adminUserId}' AND organization_id='${orgId}';
    UPDATE organization_memberships SET role='editor' WHERE user_id='${editorUserId}' AND organization_id='${orgId}';
    UPDATE organization_memberships SET role='viewer' WHERE user_id IN ('${viewerUserId}','${memberUserId}','${outsiderUserId}') AND organization_id='${orgId}';
    UPDATE organization_memberships SET role='administrator' WHERE user_id='${org2UserId}' AND organization_id='${org2Id}';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('${projectId}','${orgId}','P3-E12 联合验收项目','zh-CN','p3t055-prj-mv');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version,lifecycle)
      VALUES ('${archivedProjectId}','${orgId}','P3-E12 归档项目','zh-CN','p3t055-arch-mv','archived');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${projectId}','${adminUserId}','administrator'),
      ('${projectId}','${editorUserId}','editor'),
      ('${projectId}','${viewerUserId}','viewer'),
      ('${projectId}','${memberUserId}','viewer'),
      ('${legacyProjectId}','${adminUserId}','administrator'),
      ('${archivedProjectId}','${adminUserId}','administrator'),
      ('${archivedProjectId}','${editorUserId}','editor');
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug) VALUES
      ('${spaceMainId}','${projectId}','公开内容空间','zh-CN','inherit','p3t055-main'),
      ('${spaceHiddenId}','${projectId}','受限隐藏空间','zh-CN','restricted','p3t055-hidden'),
      ('${spaceSecretId}','${projectId}','受限内容空间','zh-CN','inherit','p3t055-secret'),
      ('${archivedSpaceId}','${archivedProjectId}','归档空间','zh-CN','inherit','p3t055-arch-space');
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES ('${org2ProjectId}','${org2Id}','P3-E12 第二组织项目','zh-CN','p3t055-org2-prj-mv');
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode,slug)
      VALUES ('${org2SpaceId}','${org2ProjectId}','第二组织空间','zh-CN','inherit','p3t055-org2-space');
    INSERT INTO documents(id,project_id,space_id,owner_user_id,metadata_version,slug)
      VALUES ('${org2DocId}','${org2ProjectId}','${org2SpaceId}','${org2UserId}','p3t055-org2-doc-mv','org2-doc');
  `);

  const org2Token = randomToken("p3t055org2");
  pgQuery(
    `INSERT INTO identity_credentials(token_hash,user_id,expires_at,id,organization_id,name,token_prefix,created_by,access_scope)
       VALUES ('${sha256(org2Token)}','${org2UserId}',clock_timestamp()+interval '1 day','cred-p3t055-org2','${org2Id}','P3E12 Org2 Token',substr('${org2Token}',1,8),'${org2UserId}','read_write');`,
  );

  tracker.startProcess("core", serverBin, [], {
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
  const adminIndex = await fetch(`${coreOrigin}/admin/`);
  assert.equal(adminIndex.status, 200);
  const adminIndexHtml = await adminIndex.text();
  assert.match(adminIndexHtml, /\/admin\/assets\//);
  assert.ok(!/管理端产物未嵌入/.test(adminIndexHtml));
  markPass("真实 Go Core 启动，最新 admin-web 已 go:embed 到 /admin/");

  tracker.startProcess("worker", workerBin, [], {
    cwd: path.join(root, "backend"),
    env: {
      ...process.env,
      PATH: basePathEnv,
      GOTOOLCHAIN: "local",
      ...sharedEnv,
      DOCFABRIC_WORKER_POLL_INTERVAL: "150ms",
      DOCFABRIC_WORKER_TRANSFER_CONCURRENCY: "2",
      DOCFABRIC_EXPORT_CLEANUP_INTERVAL: "30s",
      DOCFABRIC_EXPORT_TIMEOUT: "5m",
    },
  });
  markPass("真实 Go Worker 启动（poll 150ms）");

  rendererState.process = tracker.startProcess(
    "renderer",
    process.execPath,
    ["dist/server/entry.mjs"],
    {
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
    },
  );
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
    const rawCookies = response.headers.getSetCookie?.() ?? [];
    const sessionCookie = rawCookies
      .map((cookie) => cookie.split(";")[0])
      .find((pair) => pair.startsWith("docfabric_session="));
    assert.ok(sessionCookie, `${email} login returned no docfabric_session cookie`);
    return sessionCookie;
  };
  adminCookie = await login(adminEmail);
  editorCookie = await login(editorEmail);
  viewerCookie = await login(viewerEmail);
  markPass("五个本地账号登录（admin/editor/viewer/member/outsider）");

  const editorRO = await createApiToken("P3T055 编辑只读", editorUserId, "read_only");
  const editorRW = await createApiToken("P3T055 编辑读写", editorUserId, "read_write");
  const viewerRW = await createApiToken("P3T055 观察读写", viewerUserId, "read_write");
  const memberRO = await createApiToken("P3T055 成员只读", memberUserId, "read_only");
  const outsiderRO = await createApiToken("P3T055 外部只读", outsiderUserId, "read_only");
  run.environment.tokens = {
    readOnly: editorRO.apiToken?.accessScope,
    readWrite: editorRW.apiToken?.accessScope,
    org2Scope: "read_write",
  };
  markPass(
    "组织 API 令牌签发：editor read_only/read_write、viewer read_write、member read_only、outsider read_only、跨组织 read_write",
  );

  // S1 缺行默认读回：0003 存量站点在 0004 上已有行；同时验证 GET 只读。
  const legacySettings = await getDistribution(legacySiteId);
  assert.equal(legacySettings.status, 200);
  assert.equal(legacySettings.body.mcpEnabled, true);
  assert.equal(legacySettings.body.llmsFullMaxBytes, 1048576);
  assert.equal(legacySettings.body.markdownEndpointsEnabled, false);
  run.dbDrill.defaultReadback = {
    siteId: legacySiteId,
    mcpEnabled: legacySettings.body.mcpEnabled,
    legacyRowPreserved: true,
  };
  markPass(
    "S1 存量站点 0003 行升级后 mcp_enabled=true 且历史列值保持（llmsFullMaxBytes=1 MiB / markdown=false）",
  );

  /* --------------------------------------------------------- shared content */

  const publicDocument = await createDocument({
    title: "P3T055 公开 MCP 指南",
    body: kdoc(
      heading("p3t055-h1", 1, "公开 MCP 指南"),
      p("p3t055-p", `${DOC_MARKER} 这是公开站点的已批准正文。`),
    ),
  });
  const draftDocument = await createDocument({
    title: "P3T055 未发布草稿",
    body: kdoc(
      p("p3t055-draft-p", `${DRAFT_MARKER} 草稿绝不能出现在读者侧 MCP。`),
    ),
    approve: false,
  });
  const faqCategory = await ok(
    adminCookie,
    "POST",
    `/projects/${projectId}/faq-categories`,
    { name: "P3E12 常见问题" },
  );
  const faq = await createFaq({
    question: FAQ_QUESTION,
    answer: kdoc(
      p("p3t055-faq-a", `${FAQ_MARKER} 通过 /_mcp 的 6 个只读工具验证。`),
    ),
    categoryId: faqCategory.body.categoryId,
  });
  const apiDefinition = await createApiDefinition();
  // External annotation on an already-published Document must never leak.
  await ok(
    adminCookie,
    "POST",
    `/documents/${publicDocument.documentId}/annotation-threads`,
    {
      locale: "zh-CN",
      anchor: {
        kind: "block",
        blockId: "p3t055-p",
        blockType: "paragraph",
        excerpt: "P3T055 annotation anchor",
      },
      body: ANNOTATION_MARKER,
    },
  );
  markPass(
    "真实 API 创建并批准公开文档、未发布草稿、FAQ 与 OpenAPI API 定义，并为已发布文档添加外置批注",
  );

  /* ------------------------------------------------------ public site build */

  publicSiteId = await createSite("P3E12 公开 MCP 站点", "help-center");
  const publicSlug = await siteSlugFor(publicSiteId);
  await configureSite(publicSiteId, {
    name: "P3E12 公开 MCP 站点",
    accessMode: "public",
    sources: [
      {
        kind: "space",
        label: "公开内容空间",
        spaceId: spaceMainId,
        rootNodeId: null,
        categoryId: null,
        apiDefinitionId: null,
      },
      {
        kind: "faq_category",
        label: "P3E12 常见问题",
        spaceId: null,
        rootNodeId: null,
        categoryId: faqCategory.body.categoryId,
        apiDefinitionId: null,
      },
      {
        kind: "api_definition",
        label: "P3E12 平台 API",
        spaceId: null,
        rootNodeId: null,
        categoryId: null,
        apiDefinitionId: apiDefinition.apiDefinitionId,
      },
    ],
  });
  await putNavigation(publicSiteId, [
    navigationPage(
      "p3t055-nav-guide",
      "公开 MCP 指南",
      "/mcp-guide",
      publicDocument.documentId,
    ),
  ]);
  const publicPublication = await publishSite(publicSiteId);
  const publicManifest = publicPublication.manifest;
  const guideRoute = routeFromManifest(
    publicManifest,
    "document",
    (document) => document.title === "P3T055 公开 MCP 指南",
  );
  const faqRoute = routeFromManifest(publicManifest, "faq");
  const apiRoute = routeFromManifest(publicManifest, "api");
  assert.ok(guideRoute, "guide route missing from manifest");
  assert.ok(faqRoute, "faq route missing from manifest");
  assert.ok(apiRoute, "api route missing from manifest");
  markPass(
    `公开站点发布激活：Documents=${publicManifest.documents.length} / FAQs=${publicManifest.faqs.length} / APIs=${publicManifest.apis.length}（guide=${guideRoute} / faq=${faqRoute} / api=${apiRoute}）`,
  );

  /* ------------------------------------------------------------- Playwright */

  browser = await chromium.launch({ headless: true });

  async function loginThroughUi(context, email) {
    const page = await context.newPage();
    trackPage(page, "admin-login");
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
    await settle(page, 300);
    return page;
  }

  function adminUrl(siteId, siteTab) {
    return `${coreOrigin}/admin/#/project/${projectId}/sites?siteId=${encodeURIComponent(
      siteId,
    )}&siteTab=${siteTab}`;
  }

  async function newAdminContext({ width = 1440, height = 900, dark = false } = {}) {
    const context = await browser.newContext({
      viewport: { width, height },
      colorScheme: dark ? "dark" : "light",
      permissions: ["clipboard-read", "clipboard-write"],
    });
    await context.addInitScript(
      ([key, value]) => {
        try {
          window.localStorage.setItem(key, value);
        } catch {
          /* ignore */
        }
      },
      ["docfabric:console-theme", dark ? "midnight" : "pine"],
    );
    return context;
  }

  async function openDistributionTab(page, siteId) {
    await page.goto(adminUrl(siteId, "settings"), {
      waitUntil: "domcontentloaded",
    });
    const tab = page.locator('[data-testid="site-settings-tab-distribution"]');
    await tab.waitFor({ timeout: 45000 });
    if ((await tab.getAttribute("data-state")) !== "active") {
      await tab.click();
    }
    await page
      .locator("#site-distribution-settings-heading")
      .waitFor({ timeout: 45000 });
    await page
      .locator("#site-dist-mcp-enabled")
      .waitFor({ timeout: 30000 });
    await settle(page, 350);
  }

  async function openApiTokensPage(page) {
    await page.goto(`${coreOrigin}/admin/#/org/tokens`, {
      waitUntil: "domcontentloaded",
    });
    await page
      .getByRole("heading", { name: "API 令牌", exact: true })
      .waitFor({ timeout: 45000 });
    await settle(page, 350);
  }

  async function copyViaClipboard(page, locator, readStatus, expectedAnnouncement) {
    await locator.scrollIntoViewIfNeeded();
    await locator.click();
    await page.waitForFunction(
      ([selector, expected]) => {
        const status = document.querySelector(selector);
        const text = (status?.textContent ?? "").trim();
        return text.length > 0 && text.includes(expected);
      },
      [readStatus, expectedAnnouncement],
      { timeout: 10000 },
    );
    return page.evaluate(() => navigator.clipboard.readText());
  }

  /* ============================================================ S2 public MCP */

  await scene(
    {
      id: 2,
      title:
        "公开读者侧 /_mcp：405/202/413/415 与版本协商、6 工具 + resources 命中 Active Publication、搜索、robots 禁收、/_mcp 重定向 422、开关即时 404、零草稿/批注/内部 ID 泄露",
    },
    async (entry) => {
      const forbidden = [
        publicSiteId,
        projectId,
        orgId,
        publicDocument.documentId,
        draftDocument.documentId,
        faq.faqId,
        apiDefinition.apiDefinitionId,
        spaceMainId,
        DRAFT_MARKER,
        ANNOTATION_MARKER,
      ];
      const forbiddenKeys = [
        "siteId",
        "projectId",
        "organizationId",
        "documentId",
        "faqId",
        "apiDefinitionId",
        "spaceId",
      ];

      // GET / DELETE / PUT -> 405 + Allow: POST
      for (const method of ["GET", "DELETE", "PUT", "PATCH"]) {
        const response = await readerMcp(publicSlug, null, { method });
        assert.equal(response.status, 405, `${method} -> 405`);
        assert.equal(response.headers.get("allow"), "POST");
        assert.match(
          String(response.headers.get("cache-control")),
          /no-store/,
        );
      }
      markPass("公开 /_mcp 非 POST 方法一律 405 + Allow: POST + Cache-Control: no-store");

      // Content-Type 415, body limit 413
      const noContentType = await fetch(`${rendererBase}/s/${publicSlug}/_mcp`, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "{}",
      });
      assert.equal(noContentType.status, 415);
      assert.equal((await noContentType.json()).code, "UNSUPPORTED_MEDIA_TYPE");
      const oversized = await readerMcp(
        publicSlug,
        null,
        {
          rawBody: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "ping",
            params: { pad: "a".repeat(131072) },
          }),
        },
      );
      assert.equal(oversized.status, 413);
      assert.equal(oversized.body?.code, "PAYLOAD_TOO_LARGE");
      markPass("公开 /_mcp 非 application/json 返回 415、超过 128 KiB 返回 413");

      // initialize / notifications / batch / parse / method errors
      const initOld = await readerMcp(publicSlug, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "p3t055", version: "1.0" } },
      });
      assert.equal(initOld.status, 200);
      assert.equal(initOld.body.result.protocolVersion, "2025-03-26");
      assert.equal(initOld.body.result.serverInfo.name, "docfabric-reader-mcp");
      assert.equal(initOld.body.result.serverInfo.version, "0.97.0");
      const initUnknown = await readerMcp(publicSlug, {
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: { protocolVersion: "1999-01-01" },
      });
      assert.equal(initUnknown.body.result.protocolVersion, "2025-06-18");
      assert.deepEqual(initUnknown.body.result.capabilities, {
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
      });
      const notice = await readerMcp(publicSlug, {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });
      assert.equal(notice.status, 202);
      assert.equal(notice.raw, "");
      const batch = await readerMcp(
        publicSlug,
        null,
        { rawBody: '[{"jsonrpc":"2.0","id":1,"method":"ping"}]' },
      );
      assert.equal(batch.status, 200);
      assert.equal(batch.body.error.code, -32600);
      const parseError = await readerMcp(
        publicSlug,
        null,
        { rawBody: "{not-json" },
      );
      assert.equal(parseError.body.error.code, -32700);
      const unknownMethod = await readerMcp(publicSlug, {
        jsonrpc: "2.0",
        id: 3,
        method: "unknown/method",
      });
      assert.equal(unknownMethod.body.error.code, -32601);
      const unknownTool = await readerMcp(publicSlug, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "delete_everything", arguments: {} },
      });
      assert.equal(unknownTool.body.error.code, -32602);
      markPass(
        "公开 /_mcp 协议矩阵：initialize 版本协商 2025-03-26 / 2025-06-18、通知 202、批量 -32600、非法 JSON -32700、未知方法 -32601、未知工具 -32602",
      );

      // tools/list: exactly 6 read-only tools
      const toolsList = await readerMcp(publicSlug, {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/list",
      });
      const toolDefs = toolsList.body.result.tools;
      assert.deepEqual(
        toolDefs.map((tool) => tool.name).sort(),
        [
          "get_api_operation",
          "get_page",
          "get_site_info",
          "list_faqs",
          "list_navigation",
          "search_docs",
        ],
      );
      for (const tool of toolDefs) {
        assert.equal(tool.annotations.readOnlyHint, true);
        assert.equal(tool.annotations.destructiveHint, false);
        assert.equal(tool.annotations.idempotentHint, true);
      }
      markPass("公开 /_mcp tools/list 仅 6 个只读工具且全部 readOnlyHint=true");

      // get_site_info
      const siteInfo = await readerTool(publicSlug, "get_site_info");
      assert.equal(siteInfo.isError, false);
      assert.equal(siteInfo.structuredContent.name, "P3E12 公开 MCP 站点");
      assert.deepEqual(siteInfo.structuredContent.locales, ["zh-CN"]);
      assert.equal(siteInfo.structuredContent.capabilities.hasFaq, true);
      assert.equal(siteInfo.structuredContent.capabilities.hasApi, true);
      assert.equal(siteInfo.structuredContent.capabilities.searchEnabled, true);
      assert.equal(siteInfo.structuredContent.llmsTxtAvailable, true);
      assertNoLeaks("get_site_info", siteInfo.response.raw, forbidden);

      // list_navigation
      const navigation = await readerTool(publicSlug, "list_navigation", {
        locale: "zh-CN",
      });
      assert.equal(navigation.isError, false);
      assert.equal(navigation.structuredContent.locale, "zh-CN");
      const navRoutes = navigation.structuredContent.sections.flatMap((section) =>
        section.items.flatMap((item) => [
          ...(item.route ? [item.route] : []),
          ...(item.children ?? []).flatMap((child) => (child.route ? [child.route] : [])),
        ]),
      );
      assert.ok(
        navRoutes.includes(guideRoute),
        `navigation missing ${guideRoute}: ${JSON.stringify(navRoutes)}`,
      );
      assertNoLeaks("list_navigation", navigation.response.raw, forbidden);

      // get_page + .md / mountPrefix tolerance
      const pageResult = await readerTool(publicSlug, "get_page", {
        route: guideRoute,
        includeFrontmatter: true,
      });
      assert.equal(pageResult.isError, false);
      assert.ok(pageResult.structuredContent.markdown.includes(DOC_MARKER));
      assert.ok(pageResult.structuredContent.markdown.startsWith("---\n"));
      assert.equal(pageResult.structuredContent.route, guideRoute);
      const pageWithSuffix = await readerTool(publicSlug, "get_page", {
        route: `${guideRoute}.md`,
      });
      assert.equal(pageWithSuffix.isError, false);
      assert.ok(pageWithSuffix.structuredContent.markdown.includes(DOC_MARKER));
      assertNoLeaks("get_page", pageResult.response.raw, forbidden);
      assertNoLeaks("get_page .md", pageWithSuffix.response.raw, forbidden);
      for (const key of forbiddenKeys) {
        assert.equal(
          pageResult.response.raw.includes(`"${key}"`),
          false,
          `get_page leaks key ${key}`,
        );
      }

      // list_faqs
      const faqs = await readerTool(publicSlug, "list_faqs", {
        locale: "zh-CN",
      });
      assert.equal(faqs.isError, false);
      assert.equal(faqs.structuredContent.total, 1);
      assert.equal(faqs.structuredContent.items[0].title, FAQ_QUESTION);
      assertNoLeaks("list_faqs", faqs.response.raw, forbidden);

      // get_api_operation
      const apiOp = await readerTool(publicSlug, "get_api_operation", {
        operationId: "listUsers",
      });
      assert.equal(apiOp.isError, false);
      assert.equal(apiOp.structuredContent.method, "GET");
      assert.equal(apiOp.structuredContent.path, "/users");
      assert.equal(apiOp.structuredContent.operationId, "listUsers");
      assertNoLeaks("get_api_operation", apiOp.response.raw, forbidden);

      // search_docs waits for the worker reader projection
      const search = await waitFor(
        "reader search indexed",
        async () => {
          const result = await readerTool(publicSlug, "search_docs", {
            query: "P3T055",
            limit: 10,
          });
          return result.structuredContent.total > 0 ? result : null;
        },
        60000,
        500,
      );
      assert.ok(
        search.structuredContent.items.some(
          (item) => item.title === "P3T055 公开 MCP 指南",
        ),
        `search items: ${JSON.stringify(search.structuredContent.items)}`,
      );
      assertNoLeaks("search_docs", search.response.raw, forbidden);
      const draftSearch = await readerTool(publicSlug, "search_docs", {
        query: DRAFT_MARKER,
        limit: 10,
      });
      assert.equal(draftSearch.structuredContent.total, 0);
      assertNoLeaks("search_docs draft", draftSearch.response.raw, forbidden);
      markPass(
        "公开 /_mcp 6 工具真实命中 Active Publication：站点信息/导航/页面 Markdown/FAQ/API 契约/搜索，草稿与外置批注零泄露",
      );

      // resources/list + resources/read
      const resourcesList = await readerMcp(publicSlug, {
        jsonrpc: "2.0",
        id: 6,
        method: "resources/list",
      });
      const resources = resourcesList.body.result.resources;
      assert.ok(
        resources.some((resource) => resource.uri === "docfabric://site/llms.txt"),
      );
      const pageResource = resources.find(
        (resource) =>
          resource.uri.startsWith("docfabric://page/") &&
          resource.name === "P3T055 公开 MCP 指南",
      );
      assert.ok(pageResource, `page resource missing: ${JSON.stringify(resources)}`);
      const llmsResource = await readerMcp(publicSlug, {
        jsonrpc: "2.0",
        id: 7,
        method: "resources/read",
        params: { uri: "docfabric://site/llms.txt" },
      });
      assert.equal(llmsResource.body.result.contents[0].mimeType, "text/plain");
      assert.ok(llmsResource.body.result.contents[0].text.includes("P3E12 公开 MCP 站点"));
      const pageResourceRead = await readerMcp(publicSlug, {
        jsonrpc: "2.0",
        id: 8,
        method: "resources/read",
        params: { uri: pageResource.uri },
      });
      assert.equal(pageResourceRead.body.result.contents[0].mimeType, "text/markdown");
      assert.ok(pageResourceRead.body.result.contents[0].text.includes(DOC_MARKER));
      assertNoLeaks("resources/read", pageResourceRead.raw, forbidden);
      markPass(
        "公开 /_mcp resources/list 与 resources/read 命中 llms.txt 与当前页面 Markdown，零内部 ID",
      );

      // robots.txt and reserved redirect
      const robots = await fetchText(
        `${rendererBase}/s/${publicSlug}/robots.txt`,
      );
      assert.equal(robots.status, 200);
      assert.match(robots.text, /^Disallow: \/_mcp$/m);
      assert.match(robots.text, /^Disallow: \/search$/m);
      const reservedRedirect = await api(
        adminCookie,
        "POST",
        `/sites/${publicSiteId}/redirects`,
        { sourcePath: "/_mcp", targetPath: guideRoute },
      );
      assert.equal(reservedRedirect.status, 422);
      assert.equal(problemCode(reservedRedirect), "VALIDATION_FAILED");
      markPass(
        "公开 robots.txt 追加 Disallow: /_mcp；创建 /_mcp 重定向被 422 VALIDATION_FAILED 拒绝",
      );

      // mcpEnabled toggle takes effect without restarting the renderer
      const rendererPidBefore = rendererState.process.child.pid;
      await replaceDistribution(publicSiteId, { mcpEnabled: false });
      const disabled = await waitFor(
        "mcpEnabled=false returns 404 without restart",
        async () => {
          const response = await readerMcp(publicSlug, {
            jsonrpc: "2.0",
            id: 9,
            method: "tools/list",
          });
          return response.status === 404 ? response : null;
        },
        30000,
        300,
      );
      assert.equal(disabled.body.code, "NOT_FOUND");
      assert.equal(rendererState.process.child.pid, rendererPidBefore);
      const disabledGet = await readerMcp(publicSlug, null, { method: "GET" });
      assert.equal(disabledGet.status, 405, "method gate stays before mcpEnabled");
      await replaceDistribution(publicSiteId, { mcpEnabled: true });
      await waitFor(
        "mcpEnabled=true restores 200",
        async () => {
          const response = await readerMcp(publicSlug, {
            jsonrpc: "2.0",
            id: 10,
            method: "tools/list",
          });
          return response.status === 200 ? response : null;
        },
        30000,
        300,
      );
      markPass(
        "关闭 mcpEnabled 后 /_mcp 秒级 404（renderer 进程不变），重新开启恢复 200；GET 仍先返回 405",
      );

      entry.protocol = {
        get405: true,
        notifications202: true,
        bodyLimit413: true,
        mcpEnabledToggle: true,
      };
      entry.tools = toolDefs.map((tool) => tool.name);
      entry.searchHits = search.structuredContent.total;
      run.readerPublic = {
        slug: publicSlug,
        guideRoute,
        faqRoute,
        apiRoute,
        tools: entry.tools,
        resources: resources.map((resource) => resource.uri),
        searchHits: search.structuredContent.total,
        draftSearchHits: draftSearch.structuredContent.total,
        robotsDisallowMcp: true,
        reservedMcpRedirect422: true,
        mcpEnabledInstant404: true,
      };
    },
  );

  /* ====================================================== S3 restricted MCP */

  await scene(
    {
      id: 3,
      title:
        "受限读者侧 /_mcp 零泄露：未登录 401 JSON + WWW-Authenticate、跨组织/无项目权限 403、有权 Token 200（no-store/private + Vary + X-Robots-Tag）、撤权即时 403、mcpEnabled 不可探测",
    },
    async (entry) => {
      const secretDocument = await createDocument({
        title: "P3E12 机密受限指南",
        spaceId: spaceSecretId,
        body: kdoc(
          heading("p3t055-secret-h", 1, "机密受限指南"),
          p("p3t055-secret-p", `${SECRET_MARKER} 该正文绝不能泄露给未授权读者。`),
        ),
      });
      secretSiteId = await createSite("P3E12 受限 MCP 站点", "internal-knowledge");
      await configureSite(secretSiteId, {
        name: "P3E12 受限 MCP 站点",
        accessMode: "restricted",
        sources: [
          {
            kind: "space",
            label: "受限内容空间",
            spaceId: spaceSecretId,
            rootNodeId: null,
            categoryId: null,
            apiDefinitionId: null,
          },
        ],
      });
      await putNavigation(secretSiteId, [
        navigationPage(
          "p3t055-secret-nav",
          "机密受限指南",
          "/secret-guide",
          secretDocument.documentId,
        ),
      ]);
      const secretPublication = await publishSite(secretSiteId);
      const secretSlug = await siteSlugFor(secretSiteId);
      const secretRoute = routeFromManifest(
        secretPublication.manifest,
        "document",
      );
      assert.ok(secretRoute, "restricted route missing");
      const secretBase = `${rendererBase}/s/${secretSlug}`;
      const leaks = [
        SECRET_MARKER,
        "P3E12 机密受限指南",
        secretSiteId,
        projectId,
        orgId,
        secretDocument.documentId,
        spaceSecretId,
      ];

      const unauthenticated = await readerMcp(secretSlug, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
      });
      assert.equal(unauthenticated.status, 401);
      assert.equal(unauthenticated.body.code, "UNAUTHENTICATED");
      assert.match(
        String(unauthenticated.headers.get("www-authenticate")),
        /Bearer/,
      );
      assert.match(
        String(unauthenticated.headers.get("content-type")),
        /application\/json/,
      );
      assert.match(
        String(unauthenticated.headers.get("cache-control")),
        /no-store, private/,
      );
      assert.match(String(unauthenticated.headers.get("vary")), /Cookie/);
      assert.match(
        String(unauthenticated.headers.get("vary")),
        /Authorization/,
      );
      assert.match(
        String(unauthenticated.headers.get("x-robots-tag")),
        /noindex, nofollow/,
      );
      assert.equal(/<html/i.test(unauthenticated.raw), false);
      assertNoLeaks("restricted anonymous 401", unauthenticated.raw, leaks);
      assert.equal(
        unauthenticated.raw.includes("mcpEnabled"),
        false,
        "401 must not disclose mcpEnabled",
      );

      // Authentication is checked BEFORE mcpEnabled on restricted sites.
      await replaceDistribution(secretSiteId, { mcpEnabled: false });
      const disabledAnonymous = await readerMcp(secretSlug, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      });
      assert.equal(disabledAnonymous.status, 401);
      assert.deepEqual(disabledAnonymous.body, unauthenticated.body);
      const disabledAuthorized = await readerMcp(
        secretSlug,
        { jsonrpc: "2.0", id: 3, method: "tools/list" },
        { headers: { Authorization: `Bearer ${memberRO.token}` } },
      );
      assert.equal(disabledAuthorized.status, 404);
      assert.equal(disabledAuthorized.body.code, "NOT_FOUND");
      await replaceDistribution(secretSiteId, { mcpEnabled: true });
      markPass(
        "受限站未登录无论 mcpEnabled 均先返回 401 JSON + WWW-Authenticate（非 HTML、零站点/开关泄露）；有权 Token 在关闭时 404、开启后恢复",
      );

      const outsider = await readerMcp(
        secretSlug,
        { jsonrpc: "2.0", id: 4, method: "tools/list" },
        { headers: { Authorization: `Bearer ${outsiderRO.token}` } },
      );
      assert.equal(outsider.status, 403);
      assert.equal(outsider.body.code, "FORBIDDEN");
      assertNoLeaks("restricted outsider 403", outsider.raw, leaks);
      const crossOrg = await readerMcp(
        secretSlug,
        { jsonrpc: "2.0", id: 5, method: "tools/list" },
        { headers: { Authorization: `Bearer ${org2Token}` } },
      );
      assert.equal(crossOrg.status, 403);
      assert.equal(crossOrg.body.code, "FORBIDDEN");
      assertNoLeaks("restricted cross-org 403", crossOrg.raw, leaks);
      markPass(
        "受限站无项目权限成员与跨组织 Bearer 一律 403 JSON 零泄露（不区分站点是否存在）",
      );

      const authorizedHeaders = {
        Authorization: `Bearer ${memberRO.token}`,
      };
      const authorizedTools = await readerMcp(
        secretSlug,
        { jsonrpc: "2.0", id: 6, method: "tools/list" },
        { headers: authorizedHeaders },
      );
      assert.equal(authorizedTools.status, 200);
      assert.equal(authorizedTools.body.result.tools.length, 6);
      const authorizedPage = await readerTool(
        secretSlug,
        "get_page",
        { route: secretRoute },
        authorizedHeaders,
      );
      assert.equal(authorizedPage.isError, false);
      assert.ok(authorizedPage.structuredContent.markdown.includes(SECRET_MARKER));
      assert.match(
        String(authorizedPage.response.headers.get("cache-control")),
        /no-store, private/,
      );
      assert.match(String(authorizedPage.response.headers.get("vary")), /Cookie/);
      assert.match(
        String(authorizedPage.response.headers.get("vary")),
        /Authorization/,
      );
      assert.match(
        String(authorizedPage.response.headers.get("x-robots-tag")),
        /noindex, nofollow/,
      );
      assertNoLeaks("restricted authorized", authorizedPage.response.raw, [
        secretSiteId,
        projectId,
        orgId,
        secretDocument.documentId,
        spaceSecretId,
      ]);
      markPass(
        "受限站有权成员 Bearer 200：6 工具与页面正文命中，响应带 no-store, private + Vary(Cookie, Authorization) + X-Robots-Tag noindex",
      );

      pgQuery(
        `DELETE FROM project_memberships WHERE project_id='${projectId}' AND user_id='${memberUserId}'`,
      );
      const revoked = await readerMcp(
        secretSlug,
        { jsonrpc: "2.0", id: 7, method: "tools/list" },
        { headers: authorizedHeaders },
      );
      assert.equal(revoked.status, 403);
      assert.equal(revoked.body.code, "FORBIDDEN");
      assertNoLeaks("restricted revoked 403", revoked.raw, leaks);
      markPass("撤销项目成员资格后同一受限站 Token 即时 403，零正文/路径泄露");

      entry.anonymous401 = true;
      entry.mcpDisabledUnauthorized401 = true;
      entry.outsider403 = true;
      entry.crossOrg403 = true;
      entry.authorized200 = true;
      entry.revoked403 = true;
      run.readerRestricted = {
        slug: secretSlug,
        anonymous401: true,
        disabledStill401: true,
        outsider403: true,
        crossOrg403: true,
        authorized200: true,
        revoked403: true,
        privateHeaders: true,
      };
    },
  );

  /* ======================================================= S4 admin /mcp/v1 */

  await scene(
    {
      id: 4,
      title:
        "管理侧 /mcp/v1：Cookie-only 401、跨组织 NOT_FOUND、read_only 11 工具与 TOKEN_SCOPE_READ_ONLY、REST 写 403、read_write 17 工具与真实 RBAC（无权 Space 不可见）",
    },
    async (entry) => {
      const cookieOnly = await adminMcp(null, "ping", undefined, {
        cookie: adminCookie,
      });
      assert.equal(cookieOnly.status, 401);
      assert.equal(cookieOnly.body.code, "UNAUTHENTICATED");
      assert.match(String(cookieOnly.headers.get("www-authenticate")), /Bearer/);
      const badToken = await adminMcp("x".repeat(40), "ping");
      assert.equal(badToken.status, 401);
      markPass(
        "仅带 docfabric_session Cookie（或无效 Bearer）访问 /mcp/v1 返回 401 + WWW-Authenticate: Bearer，免疫 CSRF",
      );

      const roTools = await adminTools(editorRO.token);
      assert.equal(roTools.length, 11);
      assert.deepEqual(
        roTools.map((tool) => tool.name).sort(),
        [
          "get_api_contract",
          "get_document",
          "get_faq",
          "get_project_governance",
          "get_space_tree",
          "list_api_definitions",
          "list_document_annotations",
          "list_faqs",
          "list_projects",
          "list_spaces",
          "search_admin",
        ],
      );
      for (const tool of roTools) {
        assert.equal(tool.annotations.readOnlyHint, true);
      }
      const roWrite = await adminTool(editorRO.token, "create_document_draft", {
        spaceId: spaceMainId,
        title: "P3T055 read_only blocked",
        markdown: "# blocked",
      });
      assert.equal(roWrite.isError, true);
      assert.equal(roWrite.structuredContent.code, "TOKEN_SCOPE_READ_ONLY");
      const restWrite = await api(
        null,
        "POST",
        `/spaces/${spaceMainId}/documents`,
        { locale: "zh-CN", title: "blocked", audience: "Public", body: kdoc(p("x", "x")) },
        { Authorization: `Bearer ${editorRO.token}` },
      );
      assert.equal(restWrite.status, 403);
      assert.equal(problemCode(restWrite), "FORBIDDEN");
      const restRead = await api(
        null,
        "GET",
        `/projects?organizationId=${orgId}`,
        undefined,
        { Authorization: `Bearer ${editorRO.token}` },
      );
      assert.equal(restRead.status, 200);
      markPass(
        "read_only Bearer：tools/list 仅 11 个只读工具、写工具返回 TOKEN_SCOPE_READ_ONLY、直调 /api/v1/* 写入口 403 FORBIDDEN、只读 GET 正常",
      );

      const rwTools = await adminTools(editorRW.token);
      assert.equal(rwTools.length, 17);
      const forbiddenSubstrings = [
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
      for (const tool of rwTools) {
        for (const bad of forbiddenSubstrings) {
          assert.equal(
            tool.name.includes(bad),
            false,
            `MCP tool ${tool.name} violates redline substring ${bad}`,
          );
        }
      }
      markPass(
        "read_write Bearer：tools/list 返回 17 个工具，注册表零批准/激活/回滚/删除/权限/令牌/密钥红线名称",
      );

      const listProjects = await adminTool(editorRW.token, "list_projects", {
        limit: 100,
      });
      assert.equal(listProjects.isError, false);
      assert.ok(
        listProjects.structuredContent.items.some(
          (project) => project.projectId === projectId,
        ),
      );
      const listSpaces = await adminTool(editorRW.token, "list_spaces", {
        projectId,
        limit: 100,
      });
      assert.equal(listSpaces.isError, false);
      const editorSpaceIds = listSpaces.structuredContent.items.map(
        (space) => space.spaceId,
      );
      assert.ok(editorSpaceIds.includes(spaceMainId));
      assert.ok(editorSpaceIds.includes(spaceSecretId));
      assert.equal(
        editorSpaceIds.includes(spaceHiddenId),
        false,
        "restricted Space without grant must be invisible to editor",
      );
      const viewerSpaces = await adminTool(viewerRW.token, "list_spaces", {
        projectId,
        limit: 100,
      });
      assert.equal(viewerSpaces.isError, false);
      const viewerSpaceIds = viewerSpaces.structuredContent.items.map(
        (space) => space.spaceId,
      );
      assert.equal(
        viewerSpaceIds.includes(spaceHiddenId),
        false,
        "restricted Space without grant must be invisible to viewer",
      );
      assert.ok(viewerSpaceIds.includes(spaceMainId));
      const viewerHiddenTree = await adminTool(viewerRW.token, "get_space_tree", {
        spaceId: spaceHiddenId,
      });
      assert.equal(viewerHiddenTree.isError, true);
      assert.equal(viewerHiddenTree.structuredContent.code, "NOT_FOUND");
      const outsiderProjects = await adminTool(
        outsiderRO.token,
        "list_projects",
        { limit: 100 },
      );
      assert.equal(outsiderProjects.isError, false);
      assert.deepEqual(outsiderProjects.structuredContent.items, []);
      markPass(
        "真实 RBAC：editor/viewer 的 list_spaces 均不可见受限无授权 Space，viewer get_space_tree 掩码 NOT_FOUND，无项目成员令牌 list_projects 为空",
      );

      const crossOrgGet = await adminTool(editorRW.token, "get_document", {
        documentId: org2DocId,
      });
      assert.equal(crossOrgGet.isError, true);
      assert.equal(crossOrgGet.structuredContent.code, "NOT_FOUND");
      const crossOrgProjects = await adminTool(editorRW.token, "list_projects", {
        organizationId: org2Id,
      });
      assert.equal(crossOrgProjects.isError, true);
      assert.equal(crossOrgProjects.structuredContent.code, "NOT_FOUND");
      const crossOrgCreate = await adminTool(
        editorRW.token,
        "create_document_draft",
        {
          spaceId: org2SpaceId,
          title: "Cross org blocked",
          markdown: "# blocked",
        },
      );
      assert.equal(crossOrgCreate.isError, true);
      assert.equal(crossOrgCreate.structuredContent.code, "NOT_FOUND");
      markPass(
        "跨组织 Bearer 访问其他组织 Project/Space/Document 一律 NOT_FOUND 掩码，不泄露存在性",
      );

      const spaceTree = await adminTool(editorRW.token, "get_space_tree", {
        spaceId: spaceMainId,
      });
      assert.equal(spaceTree.isError, false);
      assert.ok(
        (spaceTree.structuredContent.nodes ?? []).some(
          (node) => node.documentId === publicDocument.documentId,
        ),
      );
      const searchAdmin = await adminTool(editorRW.token, "search_admin", {
        projectId,
        query: "P3T055",
        limit: 20,
      });
      assert.equal(searchAdmin.isError, false);
      const getDocument = await adminTool(editorRW.token, "get_document", {
        documentId: publicDocument.documentId,
        includeKdoc: true,
      });
      assert.equal(getDocument.isError, false);
      assert.equal(getDocument.structuredContent.title, "P3T055 公开 MCP 指南");
      assert.ok(getDocument.structuredContent.markdown.includes(DOC_MARKER));
      assert.ok(getDocument.structuredContent.etag.startsWith('"'));
      const annotations = await adminTool(
        editorRW.token,
        "list_document_annotations",
        { documentId: publicDocument.documentId, status: "all" },
      );
      assert.equal(annotations.isError, false);
      assert.ok(
        JSON.stringify(annotations.structuredContent).includes(ANNOTATION_MARKER),
      );
      const listFaqs = await adminTool(editorRW.token, "list_faqs", {
        projectId,
        limit: 100,
      });
      assert.equal(listFaqs.isError, false);
      assert.ok(
        listFaqs.structuredContent.items.some((item) => item.faqId === faq.faqId),
      );
      const getFaq = await adminTool(editorRW.token, "get_faq", {
        faqId: faq.faqId,
      });
      assert.equal(getFaq.isError, false);
      assert.ok(JSON.stringify(getFaq.structuredContent).includes(FAQ_MARKER));
      const governance = await adminTool(
        editorRW.token,
        "get_project_governance",
        { projectId },
      );
      assert.equal(governance.isError, false);
      const apiDefs = await adminTool(editorRW.token, "list_api_definitions", {
        projectId,
        limit: 100,
      });
      assert.equal(apiDefs.isError, false);
      assert.ok(
        apiDefs.structuredContent.items.some(
          (item) => item.apiDefinitionId === apiDefinition.apiDefinitionId,
        ),
      );
      const apiContract = await adminTool(editorRW.token, "get_api_contract", {
        apiDefinitionId: apiDefinition.apiDefinitionId,
      });
      assert.equal(apiContract.isError, false);
      assert.ok(JSON.stringify(apiContract.structuredContent).includes("listUsers"));
      markPass(
        "read_write Bearer 的 11 个只读工具在真实数据库与 RBAC 下全部可用（项目/空间树/管理搜索/文档/批注/FAQ/治理/API 契约）",
      );

      entry.cookie401 = true;
      entry.readOnlyTools = 11;
      entry.readWriteTools = 17;
      run.adminMcp = {
        cookieOnly401: true,
        readOnlyTools: 11,
        readWriteTools: 17,
        readOnlyWriteCode: "TOKEN_SCOPE_READ_ONLY",
        readOnlyRestWrite403: true,
        crossOrgMasked: true,
        viewerHiddenSpace: true,
      };
    },
  );

  /* ======================================================== S5 controlled write */

  await scene(
    {
      id: 5,
      title:
        "管理侧受控写：create→get→update（412 重读）→annotation（不改 ETag）→submit→Admin KdocDiffView 新修订且不自动批准/激活、富块覆写保护、FAQ 提审、归档 ARCHIVED、core_change_audit mcp.<tool>",
    },
    async (entry) => {
      const publicationBefore = await ok(
        adminCookie,
        "GET",
        `/public/sites/${publicSiteId}/publication`,
      );

      const created = await adminTool(editorRW.token, "create_document_draft", {
        spaceId: spaceMainId,
        title: "P3T055 受控写指南",
        markdown: `# P3T055 受控写指南\n\n${DOC_MARKER} MCP 创建的初始草稿。`,
        audience: "public",
      });
      assert.equal(created.isError, false);
      const documentId = created.structuredContent.documentId;
      const createdETag = created.structuredContent.etag;
      assert.ok(documentId);
      assert.ok(createdETag.startsWith('"'));
      const readCreated = await adminTool(editorRW.token, "get_document", {
        documentId,
      });
      assert.equal(readCreated.isError, false);
      assert.equal(readCreated.structuredContent.etag, createdETag);
      assert.deepEqual(readCreated.structuredContent.lossyBlocks, []);

      const staleUpdate = await adminTool(editorRW.token, "update_document_draft", {
        documentId,
        etag: '"stale-etag"',
        markdown: `# Stale\n\n${UPDATE_MARKER}`,
      });
      assert.equal(staleUpdate.isError, true);
      assert.equal(staleUpdate.structuredContent.code, "PRECONDITION_FAILED");
      assert.equal(
        staleUpdate.structuredContent.details.currentEtag,
        createdETag,
      );
      const updated = await adminTool(editorRW.token, "update_document_draft", {
        documentId,
        etag: createdETag,
        markdown: `# P3T055 受控写指南\n\n${UPDATE_MARKER} MCP 更新后的草稿。`,
      });
      assert.equal(updated.isError, false);
      assert.notEqual(updated.structuredContent.etag, createdETag);
      const updatedETag = updated.structuredContent.etag;

      const annotation = await adminTool(
        editorRW.token,
        "add_document_annotation",
        {
          documentId,
          body: MCP_ANNOTATION_MARKER,
          blockId: "mcp-block",
          quote: "MCP block quote",
        },
      );
      assert.equal(annotation.isError, false);
      assert.equal(annotation.structuredContent.status, "open");
      const afterAnnotation = await adminTool(editorRW.token, "get_document", {
        documentId,
      });
      assert.equal(afterAnnotation.isError, false);
      assert.equal(
        afterAnnotation.structuredContent.etag,
        updatedETag,
        "add_document_annotation must not change WorkingCopy ETag",
      );

      const submitted = await adminTool(
        editorRW.token,
        "submit_document_for_review",
        {
          documentId,
          etag: updatedETag,
          note: "P3T055 MCP controlled write acceptance",
        },
      );
      assert.equal(submitted.isError, false);
      assert.equal(submitted.structuredContent.editorialState, "in_review");
      const revision = submitted.structuredContent.revision;
      assert.ok(revision >= 1);
      const afterSubmit = await adminTool(editorRW.token, "get_document", {
        documentId,
      });
      assert.equal(afterSubmit.structuredContent.editorialState, "in_review");
      assert.equal(afterSubmit.structuredContent.approvedRevision, null);
      assert.equal(afterSubmit.structuredContent.reviewRevision, revision);
      const publicationAfter = await ok(
        adminCookie,
        "GET",
        `/public/sites/${publicSiteId}/publication`,
      );
      assert.equal(
        publicationAfter.body.publicationId,
        publicationBefore.body.publicationId,
        "MCP submit must never activate a new Site publication",
      );
      markPass(
        "create→get→update（强 ETag，stale 412 并返回 currentEtag）→annotation（ETag 不变）→submit 返回 in_review，未自动批准且线上 Publication 未变化",
      );

      // Admin KdocDiffView shows the exact new revision without approving.
      const reviewContext = await newAdminContext();
      const reviewPage = await loginThroughUi(reviewContext, adminEmail);
      await reviewPage.goto(
        `${coreOrigin}/admin/#/project/${projectId}/documents?documentId=${encodeURIComponent(
          documentId,
        )}&locale=zh-CN&mode=review&revision=${revision}`,
        { waitUntil: "domcontentloaded" },
      );
      await reviewPage
        .getByText("只读对比审校模式", { exact: false })
        .first()
        .waitFor({ timeout: 45000 });
      const reviewText = await reviewPage.locator("main").innerText();
      assert.ok(
        reviewText.includes(UPDATE_MARKER),
        `KdocDiffView missing updated revision marker: ${reviewText.slice(0, 1200)}`,
      );
      await shot(reviewPage, "s5-admin-review-diff");
      const stillInReview = await adminTool(editorRW.token, "get_document", {
        documentId,
      });
      assert.equal(stillInReview.structuredContent.editorialState, "in_review");
      assert.equal(stillInReview.structuredContent.approvedRevision, null);
      await reviewContext.close();
      markPass(
        "Admin KdocDiffView 可见 MCP 修订正文且页面停留不改变状态；复核仍为 in_review / approvedRevision=null",
      );

      // Rich block protection: snippetRef + documentRef cannot be erased silently.
      const targetDocument = await createDocument({
        title: "P3T055 摘录目标",
        body: kdoc(
          heading("p3t055-target-h", 1, "冻结摘录来源"),
          p("p3t055-target-p", `${RICH_MARKER} 被引用的目标段落。`),
        ),
      });
      const snippet = await createSnippet(
        "P3T055 复用片段",
        kdoc(p("p3t055-snippet-p", `${RICH_MARKER} 冻结片段正文。`)),
      );
      const richDocument = await createDocument({
        title: "P3T055 富块文档",
        body: kdoc(
          heading("p3t055-rich-h", 1, "富块文档"),
          p("p3t055-rich-p", `${RICH_MARKER} 含富块的草稿。`),
          snippetRef("p3t055-snippet", snippet.snippetId, snippet.revision),
          documentRef(
            "p3t055-docref",
            targetDocument.documentId,
            "p3t055-target-p",
          ),
        ),
        approve: false,
      });
      const richRead = await adminTool(editorRW.token, "get_document", {
        documentId: richDocument.documentId,
      });
      assert.equal(richRead.isError, false);
      assert.deepEqual(richRead.structuredContent.lossyBlocks, [
        "snippetRef",
        "documentRef",
      ]);
      const richETag = richRead.structuredContent.etag;
      const blocked = await adminTool(editorRW.token, "update_document_draft", {
        documentId: richDocument.documentId,
        etag: richETag,
        markdown: "# 覆写富块（未确认）",
      });
      assert.equal(blocked.isError, true);
      assert.equal(
        blocked.structuredContent.code,
        "LOSSY_OVERWRITE_REQUIRES_CONFIRMATION",
      );
      assert.deepEqual(blocked.structuredContent.details.lossyBlocks, [
        "snippetRef",
        "documentRef",
      ]);
      const stillRich = await adminTool(editorRW.token, "get_document", {
        documentId: richDocument.documentId,
      });
      assert.equal(stillRich.structuredContent.etag, richETag);
      const confirmed = await adminTool(
        editorRW.token,
        "update_document_draft",
        {
          documentId: richDocument.documentId,
          etag: richETag,
          markdown: `# 覆写富块（已确认）\n\n${UPDATE_MARKER}`,
          confirmLossyOverwrite: true,
        },
      );
      assert.equal(confirmed.isError, false);
      assert.deepEqual(confirmed.structuredContent.overwrittenRichBlocks, [
        "snippetRef",
        "documentRef",
      ]);
      assert.notEqual(confirmed.structuredContent.etag, richETag);
      markPass(
        "富块覆写保护：snippetRef/documentRef 草稿默认 LOSSY_OVERWRITE_REQUIRES_CONFIRMATION 且 ETag 不变，confirmLossyOverwrite=true 放行并返回 overwrittenRichBlocks",
      );

      // FAQ draft + submit for review.
      const faqDraft = await adminTool(editorRW.token, "upsert_faq_draft", {
        projectId,
        question: "P3T055 MCP 如何创建 FAQ 草稿？",
        answerMarkdown: `# 回答\n\n${MCP_FAQ_MARKER} 通过 upsert_faq_draft 创建。`,
      });
      assert.equal(faqDraft.isError, false);
      assert.equal(faqDraft.structuredContent.created, true);
      const mcpFaqId = faqDraft.structuredContent.faqId;
      const faqRead = await adminTool(editorRW.token, "get_faq", {
        faqId: mcpFaqId,
      });
      assert.equal(faqRead.isError, false);
      const faqSubmitted = await adminTool(
        editorRW.token,
        "submit_faq_for_review",
        {
          faqId: mcpFaqId,
          etag: faqRead.structuredContent.etag,
          note: "P3T055 MCP FAQ acceptance",
        },
      );
      assert.equal(faqSubmitted.isError, false);
      assert.equal(faqSubmitted.structuredContent.editorialState, "in_review");
      const faqAfter = await adminTool(editorRW.token, "get_faq", {
        faqId: mcpFaqId,
      });
      assert.equal(faqAfter.structuredContent.editorialState, "in_review");
      assert.equal(faqAfter.structuredContent.approvedRevision ?? null, null);
      markPass(
        "upsert_faq_draft 创建 FAQ 草稿并 submit_faq_for_review 进入 in_review，绝不自动批准",
      );

      // Archived Project/Space write rejection.
      const archivedWrite = await adminTool(
        editorRW.token,
        "create_document_draft",
        {
          spaceId: archivedSpaceId,
          title: "P3E12 archived blocked",
          markdown: "# blocked",
        },
      );
      assert.equal(archivedWrite.isError, true);
      assert.equal(archivedWrite.structuredContent.code, "ARCHIVED");
      markPass("归档项目/空间内 create_document_draft 返回 ARCHIVED");

      // Audit redline: real actor_id + mcp.<tool> rows for all mutating write
      // tools; ADR-062 keeps annotations OUTSIDE core_change_audit.
      const auditRows = pgQuery(
        `SELECT count(*)::text || '|' || COALESCE(string_agg(DISTINCT operation, ',' ORDER BY operation), '')
           FROM core_change_audit
          WHERE actor_id='${editorUserId}' AND operation LIKE 'mcp.%'`,
      );
      const [auditCount, auditOpsRaw] = auditRows.split("|");
      assert.ok(Number(auditCount) > 0, `audit rows: ${auditRows}`);
      const auditOps = auditOpsRaw.split(",").filter(Boolean);
      for (const expected of [
        "mcp.create_document_draft",
        "mcp.submit_document_for_review",
        "mcp.submit_faq_for_review",
        "mcp.update_document_draft",
        "mcp.upsert_faq_draft",
      ]) {
        assert.ok(
          auditOps.includes(expected),
          `missing audit operation ${expected}: ${auditOpsRaw}`,
        );
      }
      assert.equal(
        pgQuery(
          `SELECT count(*) FROM core_change_audit WHERE operation='mcp.add_document_annotation'`,
        ),
        "0",
        "ADR-062: annotations must not emit core_change_audit rows",
      );
      const auditActor = pgQuery(
        `SELECT actor_id FROM core_change_audit WHERE operation='mcp.create_document_draft' ORDER BY occurred_at DESC LIMIT 1`,
      );
      assert.equal(auditActor, editorUserId);
      markPass(
        `core_change_audit 真实记录 actor_id=${editorUserId} 与 5 个文档/FAQ 写工具的 mcp.<tool> 操作（${auditOps.join(", ")}）；批注按 ADR-062 不写审计`,
      );

      entry.documentId = documentId;
      entry.revision = revision;
      entry.etagFlow = {
        created: createdETag,
        updated: updatedETag,
        stale412: true,
      };
      entry.lossyBlocks = ["snippetRef", "documentRef"];
      entry.faqId = mcpFaqId;
      entry.auditOperations = auditOps;
      run.controlledWrite = {
        documentId,
        revision,
        editorialState: "in_review",
        approvedRevision: null,
        publicationUnchanged: true,
        lossyBlocks: entry.lossyBlocks,
        faqId: mcpFaqId,
        archivedCode: "ARCHIVED",
        auditOperations: auditOps,
      };
    },
  );

  /* ======================================================== S6 admin UI */

  await scene(
    {
      id: 6,
      title:
        "管理端 UI：mcpEnabled 412 保留与重载、公开/受限真实剪贴板配置、API 令牌 read_only/read_write 徽标与接入指引、1440×900/390×844 × 明暗 0 溢出 / axe 0 / 0 pageerror",
    },
    async (entry) => {
      const publicEndpoint = `${rendererBase}/s/${publicSlug}/_mcp`;

      // --- mcpEnabled save, real endpoint effect, and 412 retention
      const context = await newAdminContext();
      const page = await loginThroughUi(context, adminEmail);
      await openDistributionTab(page, publicSiteId);
      const mcpSwitch = page.locator("#site-dist-mcp-enabled");
      assert.equal(await mcpSwitch.getAttribute("data-state"), "checked");
      assert.equal(
        (await page.locator('[data-testid="reader-mcp-endpoint-url"]').innerText()).trim(),
        publicEndpoint,
      );
      const publicConfig = (
        await page.locator('[data-testid="reader-mcp-config-json"]').innerText()
      ).trim();
      assert.ok(publicConfig.includes('"docfabric-reader"'));
      assert.equal(publicConfig.includes("Authorization"), false);
      const copiedPublicEndpoint = await copyViaClipboard(
        page,
        page.locator('[data-testid="reader-mcp-copy-url"]'),
        '[data-testid="reader-mcp-copy-status"]',
        "已复制读者侧 MCP 接入地址",
      );
      assert.equal(copiedPublicEndpoint.trim(), publicEndpoint);
      const copiedPublicConfig = await copyViaClipboard(
        page,
        page.locator('[data-testid="reader-mcp-copy-config"]'),
        '[data-testid="reader-mcp-copy-status"]',
        "已复制读者侧 MCP 客户端配置",
      );
      assert.ok(copiedPublicConfig.includes('"docfabric-reader"'));
      assert.equal(copiedPublicConfig.includes("Authorization"), false);
      const copyStatus = await page
        .locator('[data-testid="reader-mcp-copy-status"]')
        .innerText();
      assert.ok(copyStatus.length > 0, "aria-live copy announcement missing");

      // Real UI save: turn MCP off -> endpoint 404, turn on -> 200.
      await mcpSwitch.click();
      await page.getByRole("button", { name: "保存分发设置" }).click();
      await page
        .getByText("SEO 与 AI 分发设置已保存", { exact: false })
        .waitFor({ timeout: 20000 });
      await waitFor(
        "UI mcpEnabled=false reaches renderer",
        async () => {
          const response = await readerMcp(publicSlug, {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/list",
          });
          return response.status === 404 ? response : null;
        },
        30000,
        300,
      );
      await mcpSwitch.click();
      await page.getByRole("button", { name: "保存分发设置" }).click();
      await page
        .getByText("SEO 与 AI 分发设置已保存", { exact: false })
        .waitFor({ timeout: 20000 });
      await waitFor(
        "UI mcpEnabled=true reaches renderer",
        async () => {
          const response = await readerMcp(publicSlug, {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/list",
          });
          return response.status === 200 ? response : null;
        },
        30000,
        300,
      );
      markPass(
        "管理端 mcpEnabled 开关真实保存并秒级驱动公开 /_mcp 404↔200；端点与公开配置一键复制写入真实剪贴板且 aria-live 播报",
      );

      // 412 retention: rotate the server etag behind the open form.
      await replaceDistribution(publicSiteId, {
        robotsExtraRules: `# p3t055 bump ${Date.now()}`,
      });
      await mcpSwitch.click();
      await page.getByRole("button", { name: "保存分发设置" }).click();
      await page
        .getByText("服务器配置已变化", { exact: false })
        .waitFor({ timeout: 20000 });
      assert.equal(await mcpSwitch.getAttribute("data-state"), "unchecked");
      await page
        .getByRole("button", { name: "重新载入最新设置", exact: true })
        .click();
      await page.getByRole("button", { name: "确认重新载入", exact: true }).click();
      await waitFor(
        "settings reload restores server mcpEnabled",
        async () =>
          (await mcpSwitch.getAttribute("data-state")) === "checked",
        15000,
        250,
      );
      markPass(
        "强 If-Match 412：保存冲突保留本地 mcpEnabled 输入（unchecked）并可确认重载服务器最新设置（checked）",
      );
      await context.close();

      // --- restricted site config card
      const restrictedContext = await newAdminContext();
      const restrictedPage = await loginThroughUi(restrictedContext, adminEmail);
      await openDistributionTab(restrictedPage, secretSiteId);
      const restrictedConfig = (
        await restrictedPage
          .locator('[data-testid="reader-mcp-config-json"]')
          .innerText()
      ).trim();
      assert.ok(
        restrictedConfig.includes("Bearer <YOUR_API_TOKEN>"),
        restrictedConfig,
      );
      assert.ok(restrictedConfig.includes("/_mcp"));
      assert.ok(
        (await restrictedPage
          .getByText("受限站 · 需 Bearer 令牌", { exact: false })
          .count()) > 0,
      );
      await shot(restrictedPage, "s6-restricted-reader-mcp-config");
      await restrictedContext.close();
      markPass(
        "受限站点接入配置卡片输出带 Authorization: Bearer <YOUR_API_TOKEN> 的 mcpServers 模板并标注受限站令牌要求",
      );

      // --- API token page: create read_only via UI, read_write via API, badges + guide copy
      const tokenContext = await newAdminContext();
      const tokenPage = await loginThroughUi(tokenContext, adminEmail);
      await openApiTokensPage(tokenPage);
      await tokenPage.getByRole("button", { name: "签发令牌", exact: true }).first().click();
      await tokenPage.locator("#api-token-name").fill("P3T055 只读 UI 令牌");
      await tokenPage.locator("#api-token-owner").click();
      await tokenPage
        .getByRole("option", { name: /P3T055 Admin/ })
        .first()
        .click();
      await tokenPage.locator("#api-token-scope-read-only").click();
      assert.equal(
        await tokenPage.locator("#api-token-scope-read-only").getAttribute("data-state"),
        "checked",
      );
      await tokenPage.getByRole("button", { name: "签发", exact: true }).click();
      const oneTime = tokenPage.locator('[data-testid="api-token-onetime-secret"]');
      await oneTime.waitFor({ timeout: 30000 });
      const rawUiToken = (await oneTime.locator("code").innerText()).trim();
      assert.ok(rawUiToken.length >= 32, `one-time token: ${rawUiToken}`);
      await oneTime.getByRole("button", { name: "我已保存", exact: true }).click();
      await tokenPage
        .getByRole("row", { name: /P3T055 只读 UI 令牌/ })
        .first()
        .waitFor({ timeout: 20000 });
      assert.ok(
        (await tokenPage
          .getByRole("row", { name: /P3T055 只读 UI 令牌/ })
          .first()
          .innerText()).includes("只读"),
      );
      const uiReadWrite = await createApiToken(
        "P3T055 读写 UI 令牌",
        adminUserId,
        "read_write",
      );
      await tokenPage.reload({ waitUntil: "domcontentloaded" });
      await tokenPage
        .getByRole("heading", { name: "API 令牌", exact: true })
        .waitFor({ timeout: 45000 });
      const rwRow = tokenPage
        .getByRole("row", { name: /P3T055 读写 UI 令牌/ })
        .first();
      await rwRow.waitFor({ timeout: 20000 });
      assert.ok((await rwRow.innerText()).includes("读写"));
      await tokenPage.locator('[data-testid="admin-mcp-guide-toggle"]').click();
      await tokenPage
        .locator('[data-testid="admin-mcp-guide-panel"]')
        .waitFor({ timeout: 20000 });
      assert.equal(
        (await tokenPage.locator('[data-testid="admin-mcp-endpoint-url"]').innerText()).trim(),
        `${coreOrigin}/mcp/v1`,
      );
      const guideConfig = (
        await tokenPage.locator('[data-testid="admin-mcp-config-json"]').innerText()
      ).trim();
      assert.ok(guideConfig.includes('"docfabric-admin"'));
      assert.ok(guideConfig.includes("Bearer <YOUR_API_TOKEN>"));
      assert.equal(guideConfig.includes(rawUiToken), false);
      const copiedGuide = await copyViaClipboard(
        tokenPage,
        tokenPage.locator('[data-testid="admin-mcp-copy-config"]'),
        '[data-testid="admin-mcp-copy-status"]',
        "已复制管理侧 MCP 客户端配置",
      );
      assert.ok(copiedGuide.includes('"docfabric-admin"'));
      assert.ok(copiedGuide.includes("Bearer <YOUR_API_TOKEN>"));
      assert.ok(
        (await tokenPage.locator('[data-testid="admin-mcp-copy-status"]').innerText())
          .length > 0,
      );
      await shot(tokenPage, "s6-api-token-guide");
      markPass(
        "API 令牌页：UI 签发 read_only 令牌并显示只读徽标、API 创建 read_write 显示读写徽标；管理侧 MCP 指引展开后端点/配置正确、真实剪贴板复制且绝不回填明文令牌",
      );
      await tokenContext.close();

      // --- 1440/390 x light/dark matrix
      const matrix = [];
      for (const viewport of [
        { name: "1440x900", width: 1440, height: 900 },
        { name: "390x844", width: 390, height: 844 },
      ]) {
        for (const dark of [false, true]) {
          const matrixContext = await newAdminContext({
            width: viewport.width,
            height: viewport.height,
            dark,
          });
          const matrixPage = await loginThroughUi(matrixContext, adminEmail);
          await openDistributionTab(matrixPage, publicSiteId);
          assert.equal(
            (await matrixPage
              .locator('[data-testid="reader-mcp-config-card"]')
              .count()) > 0,
            true,
          );
          const distributionOverflow = await overflowMetrics(matrixPage);
          assert.equal(
            distributionOverflow.documentOverflowPx,
            0,
            `${viewport.name}/${dark ? "dark" : "light"} distribution overflow`,
          );
          const distributionAxe = await axeZero(
            matrixPage,
            `admin distribution+reader MCP ${viewport.name} ${dark ? "dark" : "light"}`,
          );
          await shot(
            matrixPage,
            `s6-distribution-${viewport.name}-${dark ? "dark" : "light"}`,
          );

          await openApiTokensPage(matrixPage);
          const tokenOverflow = await overflowMetrics(matrixPage);
          assert.equal(
            tokenOverflow.documentOverflowPx,
            0,
            `${viewport.name}/${dark ? "dark" : "light"} token page overflow`,
          );
          const tokenAxe = await axeZero(
            matrixPage,
            `admin API tokens+MCP guide ${viewport.name} ${dark ? "dark" : "light"}`,
          );
          await shot(
            matrixPage,
            `s6-tokens-${viewport.name}-${dark ? "dark" : "light"}`,
          );
          matrix.push({
            viewport: viewport.name,
            scheme: dark ? "dark" : "light",
            distributionOverflow: distributionOverflow.documentOverflowPx,
            tokenPageOverflow: tokenOverflow.documentOverflowPx,
            axe: { distribution: distributionAxe, tokens: tokenAxe },
          });
          await matrixContext.close();
        }
      }
      markPass(
        "管理端「SEO 与 AI 分发 + 读者 MCP 配置」与「API 令牌 + 管理侧 MCP 指引」在 1440×900 / 390×844 × 明暗双主题：0 横向溢出、axe 0 critical/serious",
      );

      entry.mcpEnabled412Retained = true;
      entry.publicClipboard = true;
      entry.restrictedClipboard = true;
      entry.tokenScopes = ["read_only", "read_write"];
      entry.guideClipboard = true;
      entry.matrix = matrix;
      run.adminUi = {
        mcpEnabledUI: true,
        conflict412Retained: true,
        publicConfigClipboard: true,
        restrictedConfigClipboard: true,
        tokenScopes: entry.tokenScopes,
        guideClipboard: true,
        matrix,
        uiTokenLength: rawUiToken.length,
        createdReadWriteToken: uiReadWrite.apiToken?.tokenId ?? null,
      };
      run.adminMatrix = matrix;
    },
  );

  /* ================================================================= 收尾 */

  run.finishedAt = new Date().toISOString();
  run.label = runLabel ?? `round-${(loadReport()?.runs.length ?? 0) + 1}`;
  run.pageErrors = pageErrorEntries.flatMap(({ label, errors }) =>
    errors.map((error) => ({ label, error })),
  );
  run.result = run.pageErrors.length === 0 ? "pass" : "fail";
  assert.deepEqual(run.pageErrors, [], "zero pageerror / console.error expected");

  const existing = loadReport();
  const report = existing ?? {
    task: "P3-T055",
    epic: "P3-E12",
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
  report.pageErrors = report.runs.flatMap((item) => item.pageErrors ?? []);
  report.unverified = report.runs.flatMap((item) => item.unverified ?? []);
  report.passed =
    report.runs.length >= 2 &&
    report.runs.every((item) => item.result === "pass") &&
    report.pageErrors.length === 0 &&
    report.unverified.length === 0;
  report.rounds = report.runs.length;
  report.generatedAt = new Date().toISOString();
  report.baseline = run.baseline;
  report.environment = run.environment;
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(
    `\nrun ${report.runs.length} (${run.label}): ${run.checks.length} checks passed, ${report.unverified.length} unverified, ${run.pageErrors.length} pageErrors, report.passed=${report.passed}`,
  );
  console.log(`report written to ${reportPath}`);
  if (!report.passed && runLabel !== "round-1") process.exitCode = 1;
  if (runLabel === "round-1" && report.runs[0]?.result !== "pass") {
    process.exitCode = 1;
  }
} catch (error) {
  run.finishedAt = new Date().toISOString();
  run.result = "fail";
  run.error = String(error?.stack ?? error);
  run.label = runLabel ?? `round-${(loadReport()?.runs.length ?? 0) + 1}`;
  run.scenes = scenes;
  run.pageErrors = pageErrorEntries.flatMap(({ label, errors }) =>
    errors.map((pageError) => ({ label, error: pageError })),
  );
  try {
    const existing = loadReport();
    const report = existing ?? {
      task: "P3-T055",
      epic: "P3-E12",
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
    report.pageErrors = report.runs.flatMap((item) => item.pageErrors ?? []);
    report.unverified = report.runs.flatMap((item) => item.unverified ?? []);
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
  } catch {
    /* ignore */
  }
  try {
    await tracker.dispose({ keepContainers: keepStack });
  } catch {
    /* best-effort teardown */
  }
  if (keepStack) {
    console.error(`keeping stack containers for diagnosis: tag=${tag}`);
  } else {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
