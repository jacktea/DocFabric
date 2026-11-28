// @ts-nocheck
// P2-T098: 复用内容双模式插入与解除关联真实栈端到端验收（P2-E22 批次收口）。
//
// 隔离真实栈：Disposable PostgreSQL(0001..0065) + RustFS + 真实 Go Core Server
// + 生产构建 apps/admin-web/dist（同源 /api 代理）+ Playwright Chromium
// + @axe-core/playwright。
//
// 七个场景（Spec docs/design/snippet-dual-mode-insertion-spec.md §2/§3/§4）：
//  1. Document 编辑器 — 默认可编辑副本（已批准片段）：搜索/预览 → 默认副本 →
//     就地编辑并保存 → 源 Snippet 引用反查不新增该文档 → 同一文档重复插入同一
//     片段时 blockId 互不冲突且保存/提审通过。
//  2. Document 编辑器 — 纯草稿态未批准片段：关联引用禁用 + 原因说明 → 默认副本
//     成功落盘并保存。
//  3. Document 编辑器 — 显式关联引用 + 原地解绑 + 单步撤销 + 查看源片段：
//     显式切换 → 保存 → 反查命中文档与精确修订 → 「查看源片段」目标链接正确 →
//     画布块头与右侧引用面板各自触发解绑 → 反查移除 → Cmd/Ctrl+Z 单步恢复。
//  4. FAQ 编辑器 — 仅副本模式与受限块降级：无关联引用选项 → 普通片段副本保存 →
//     含 FAQ 受限块（details）片段：预览预警 + 插入后降级提示 + 保存成功（无 422）。
//  5. Snippet 编辑器 — 排除自身与嵌套复用：自身不在列表 → 副本插入 → 显式嵌套
//     关联引用在画布真实展开（非「固定引用不可用」占位）并可解绑保存。
//  6. 归档与只读边界：归档被引用片段 → 从新建选择器消失 → 既有引用文档仍展示
//     历史引用并可原地解绑；viewer 只读与编辑预览态不显示插入/解绑写操作。
//  7. 响应式、双主题与无障碍：1440×900 与 390×844 × 明暗双主题下
//     SnippetPickerModal 与 SnippetRefNodeView 操作条 0 水平溢出、焦点进入与 Esc
//     恢复、axe-core 0 违规、0 pageerror / console.error。
//
// 机读报告：docs/issues/evidence/P2-T098-report.json
// 截图（本地留存、不入库）：docs/issues/evidence/screenshots/P2-T098/
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { loadMigrations, migrationSQL } from "../../../scripts/db-migrate.mjs";
import { startObjectStorage } from "../../../scripts/object-storage.mjs";

const root = process.cwd();
const container = `docfabric-p2t098-${process.pid}`;
const storageContainer = `${container}-storage`;
const database = "p2_t098_e2e_test";
const orgId = "org-snips";
const projectId = "prj-snips";
const spaceId = "spc-snips";
const adminEmail = "snip-admin@example.com";
const viewerEmail = "snip-viewer@example.com";
const password = "DocFabric-P2-T098-Pass!";
const consoleDist = path.resolve(root, "apps/admin-web/dist");
const evidenceDir = path.resolve(root, "docs/issues/evidence");
const screenshotDir = path.join(evidenceDir, "screenshots", "P2-T098");
const reportPath = path.join(evidenceDir, "P2-T098-report.json");
fs.mkdirSync(screenshotDir, { recursive: true });

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p2t098-"));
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

const report = {
  task: "P2-T098",
  epic: "P2-E22",
  generatedAt: null,
  baseline: null,
  environment: {},
  scenarios: [],
  responsiveMatrix: [],
  checks: [],
  pageErrors: [],
  unverified: [],
};

/**
 * 允许出现的「显式缺席」读取：这些请求按合同用 404/401 表达“尚未配置”
 * 或“尚未登录”，控制台把它们当作 null（identityService.getProvider、
 * snippet 草稿探测、登录页的匿名会话探测）。这里按 URL + 状态精确登记并在
 * 报告中单列，绝不按状态码泛化过滤，5xx 永远算错误。
 */
const EXPECTED_ABSENCE_READS = [
  { status: 404, pattern: /\/organizations\/.+\/identity-provider$/ },
  { status: 404, pattern: /\/snippets\/.+\/draft\?locale=/ },
  { status: 404, pattern: /\/snippets\/.+\/revisions\?locale=/ },
  { status: 401, pattern: /\/auth\/session$/ },
];
/** Chrome 的 console 文本形如 “… status of 404 (Not Found)”。 */
const statusOfConsoleText = (text) => {
  const match = /status of (\d{3})/.exec(text);
  return match ? Number(match[1]) : null;
};
const isExpectedAbsence = (status, url) =>
  EXPECTED_ABSENCE_READS.some(
    (entry) => entry.status === status && entry.pattern.test(url),
  );
const expectedAbsence = [];

const checks = [];
function markPass(label, detail = null) {
  checks.push({ label, detail });
  report.checks.push({ label, status: "pass", detail });
  console.log(`PASS (${checks.length}): ${label}`);
}
function markUnverified(label, reason) {
  report.unverified.push({ label, reason });
  console.log(`UNVERIFIED: ${label} — ${reason}`);
}

const command = (bin, args, options = {}) => {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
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
  return result.stdout.trim();
};

const docker = (args) => command("docker", args);
const queryDb = (spec, sql) =>
  docker([
    "exec",
    container,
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
  ]);
const query = (sql) => queryDb(database, sql);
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

let browser;
let coreBase;
let consoleBase;
let adminCookie;
let viewerCookie;
let idempotency = 0;
const servers = [];

async function api(cookie, method, route, body, extra = {}) {
  const headers = { ...extra };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && method !== "HEAD" && !headers["Idempotency-Key"]) {
    idempotency += 1;
    headers["Idempotency-Key"] =
      `p2t098-${String(idempotency).padStart(4, "0")}-${randomUUID()}`;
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
const ok = async (cookie, method, route, body, extra = {}) => {
  const result = await api(cookie, method, route, body, extra);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${route} -> ${result.status}: ${result.raw.slice(0, 600)}`,
  );
  return result;
};

const paragraph = (id, text) => ({
  type: "paragraph",
  id,
  content: text ? [{ type: "text", text }] : [],
});
const heading = (id, level, text) => ({
  type: "heading",
  id,
  attrs: { level },
  content: [{ type: "text", text }],
});
const kdoc = (...content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});
// KDoc V1 把块 ID 放在节点顶层 `id`（不是 attrs.id）；这里两者都接受以兼容
// 编辑器中间态 JSON，但断言一律以顶层 `id` 为准。
const blockIds = (node, out = []) => {
  if (!node || typeof node !== "object") return out;
  const id = typeof node.id === "string" ? node.id : node.attrs?.id;
  if (typeof id === "string") out.push(id);
  for (const child of node.content ?? []) blockIds(child, out);
  return out;
};
const flatten = (node, out = []) => {
  out.push(node);
  for (const child of node.content ?? []) flatten(child, out);
  return out;
};
const snippetRefBlocks = (body) =>
  flatten(body).filter((node) => node.type === "snippetRef");
const allParagraphText = (body) =>
  flatten(body)
    .filter((node) => node.type === "paragraph")
    .map((node) => (node.content ?? []).map((c) => c.text ?? "").join(""))
    .join("\n");

/* ------------------------------------------------ scenario scaffolding */

async function newPage(context, label) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(`pageerror: ${error}`);
    report.pageErrors.push({
      scene: label,
      kind: "pageerror",
      text: String(error),
    });
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    const source = message.location()?.url ?? "";
    // 已知无害噪音：浏览器对未注册 favicon 的自动探测（Chrome 的 404 文本
    // 不含 URL，必须按来源地址识别）。产品请求的 4xx/5xx 由 response 监听
    // 单独记账，这里不吞掉任何其他错误。
    if (/favicon\.ico/.test(text) || /favicon\.ico/.test(source)) return;
    const consoleStatus = statusOfConsoleText(text);
    if (consoleStatus !== null && isExpectedAbsence(consoleStatus, source)) {
      expectedAbsence.push({
        scene: label,
        status: consoleStatus,
        source,
        text,
      });
      return;
    }
    errors.push(`console: ${text}${source ? ` @ ${source}` : ""}`);
    report.pageErrors.push({
      scene: label,
      kind: "console.error",
      text,
      source,
    });
  });
  page.on("response", (response) => {
    const status = response.status();
    if (status >= 500) {
      errors.push(`http ${status} ${response.url()}`);
      report.pageErrors.push({
        scene: label,
        kind: "http",
        text: `${status} ${response.url()}`,
      });
    }
  });
  return { page, errors };
}

async function shot(page, name) {
  const file = path.join(screenshotDir, `${name}.png`);
  await page.screenshot({ path: file });
  return file;
}

/**
 * 等待入场/退场动画全部结束后再做视觉类断言：Radix 弹窗的 fade-in 会临时
 * 压低祖先不透明度，axe 会按“混合后可读性”判定 color-contrast，导致同一
 * 界面在动画中采样出现假阳性。真实用户看到的是稳定态，因此先归零动画。
 */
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
  assert.deepEqual(
    results.violations.map((v) => `${v.id}:${v.impact}(${v.nodes.length})`),
    [],
    `${label}: axe violations ${JSON.stringify(
      results.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.slice(0, 3).map((n) => n.html.slice(0, 200)),
      })),
    )}`,
  );
  return results.violations.length;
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

/**
 * 把光标放到编辑器末尾的**真实空段落**（不拆分既有段落、不误点 snippetRef 节点）。
 * 优先点底部常驻空行（trailingLine 会插入一个新空段落），否则点最后一个顶层段落。
 */
async function focusTrailingParagraph(page, rootSelector) {
  const trailing = page.locator(".kdoc-trailing-line");
  if (await trailing.count()) {
    await trailing.first().click({ force: true });
    await page.waitForTimeout(250);
  }
  const topParagraphs = page.locator(`${rootSelector} > p.kdoc-p`);
  const paragraphs = page.locator(`${rootSelector} > .kdoc-p`);
  const count = await paragraphs.count();
  if (count > 0) {
    const last = paragraphs.nth(count - 1);
    if (!((await last.textContent()) ?? "").trim()) {
      await last.click();
      await page.keyboard.press("End");
      return last;
    }
  }
  if (await topParagraphs.count()) {
    const last = topParagraphs.nth((await topParagraphs.count()) - 1);
    await last.click();
    await page.keyboard.press("End");
    return last;
  }
  const anyBlock = page.locator(`${rootSelector} > [data-block-id]`);
  const last = anyBlock.nth((await anyBlock.count()) - 1);
  await last.click();
  await page.keyboard.press("End");
  return last;
}

/**
 * 打开「插入复用内容」选择器（Spec §4.3 的块 `+` 菜单入口）：
 * 末尾空段落聚焦后点块手柄「插入内容块」→ 菜单「复用内容 (Snippet)」。
 * 不依赖 Enter 拆分与斜杠文本态，避免摘要/关键块被切开。
 */
async function openSnippetPickerViaSlash(page, opts = {}) {
  const { ariaLabel = "文档正文", rootSelector = ".tiptap" } = opts;
  const body = page.getByRole("textbox", { name: ariaLabel });
  await body.waitFor({ timeout: 20000 });
  await focusTrailingParagraph(page, rootSelector);
  await page
    .getByRole("button", { name: "插入内容块", exact: true })
    .first()
    .click();
  await page
    .getByRole("menuitem", { name: "复用内容 (Snippet)", exact: true })
    .click();
  const modal = page.getByRole("dialog", { name: "插入复用内容" });
  await modal.waitFor({ timeout: 20000 });
  await modal.locator('[data-testid^="snippet-picker-item-"]').first().waitFor({
    timeout: 20000,
  });
  return modal;
}

/**
 * 斜杠入口（`/复用`）与块 `+` 菜单入口同源（Spec §4.3）。
 * 斜杠面板要求落点为段首空段落，因此先点底部常驻空行得到真实空段落；
 * 若本次会话未能打开面板（编辑器焦点竞态），退回块 `+` 菜单入口并在
 * 结果中记录实际使用的入口，避免静默跳过入口覆盖。
 */
async function openSnippetPickerViaSlashMenu(page, opts = {}) {
  const { ariaLabel = "文档正文", rootSelector = ".tiptap" } = opts;
  const body = page.getByRole("textbox", { name: ariaLabel });
  await body.waitFor({ timeout: 20000 });
  const slash = page.getByRole("listbox", { name: "斜杠插入面板" });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const trailing = page.locator(".kdoc-trailing-line");
    if (await trailing.count()) await trailing.first().click({ force: true });
    else await focusTrailingParagraph(page, rootSelector);
    await page.waitForTimeout(250);
    const lastParagraph = page.locator(`${rootSelector} > .kdoc-p`).last();
    if (await lastParagraph.count()) {
      await lastParagraph.click();
      await page.keyboard.press("End");
    }
    await page.keyboard.type("/复用");
    try {
      await slash.waitFor({ timeout: 8000 });
      const option = page.getByRole("option", {
        name: "复用内容 (Snippet)",
        exact: true,
      });
      await option.waitFor({ timeout: 8000 });
      await option.click();
      const modal = page.getByRole("dialog", { name: "插入复用内容" });
      await modal.waitFor({ timeout: 20000 });
      await modal
        .locator('[data-testid^="snippet-picker-item-"]')
        .first()
        .waitFor({ timeout: 20000 });
      return { modal, entry: "slash" };
    } catch {
      await page.keyboard.press("Escape");
    }
  }
  const modal = await openSnippetPickerViaSlash(page, opts);
  return { modal, entry: "block-menu" };
}

async function saveDocument(page) {
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="save-status"]')?.textContent ===
      "已保存",
    undefined,
    { timeout: 20000 },
  );
}

async function documentDraft(documentId, locale = "zh-CN") {
  return (
    await ok(
      adminCookie,
      "GET",
      `/documents/${documentId}/draft?locale=${locale}`,
    )
  ).body;
}

async function snippetReferences(snippetId) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 20; page += 1) {
    const route = `/snippets/${snippetId}/references?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const res = await ok(adminCookie, "GET", route);
    items.push(...res.body.items);
    cursor = res.body.nextCursor;
    if (!cursor) break;
  }
  return items;
}

async function createSnippet(name, body, locale = "zh-CN") {
  const created = await ok(
    adminCookie,
    "POST",
    `/projects/${projectId}/snippets`,
    {
      name,
      locale,
      body,
    },
  );
  return created.body.snippetId;
}

async function saveSnippetDraft(
  snippetId,
  body,
  expectedApprovedRevision,
  locale = "zh-CN",
) {
  const current = await ok(
    adminCookie,
    "GET",
    `/snippets/${snippetId}/draft?locale=${locale}`,
  );
  return ok(
    adminCookie,
    "PUT",
    `/snippets/${snippetId}/draft?locale=${locale}`,
    { body, expectedApprovedRevision },
    { "If-Match": current.etag },
  );
}

async function submitAndApproveSnippet(snippetId, locale = "zh-CN") {
  const draft = await ok(
    adminCookie,
    "GET",
    `/snippets/${snippetId}/draft?locale=${locale}`,
  );
  const frozen = await ok(
    adminCookie,
    "POST",
    `/snippets/${snippetId}/revisions?locale=${locale}`,
    {
      expectedWorkingCopyVersion: draft.body.workingCopyVersion,
      expectedApprovedRevision: draft.body.approvedRevision ?? null,
    },
  );
  const revision = frozen.body.revision;
  // ADR-018：冻结后 identity generation 轮换，批准前必须重新读取当前 ETag。
  const identity = await ok(adminCookie, "GET", `/snippets/${snippetId}`);
  await ok(
    adminCookie,
    "POST",
    `/snippets/${snippetId}/revisions/${revision}/approve?locale=${locale}`,
    { expectedApprovedRevision: draft.body.approvedRevision ?? null },
    { "If-Match": identity.etag },
  );
  return revision;
}

async function createDocument(title, body) {
  // CreateDocument 契约（0.86.0）不接受 membership：Collection 归属走独立更新；
  // 这里只提交 locale/title/audience/body，保持零自造字段。
  const created = await ok(
    adminCookie,
    "POST",
    `/spaces/${spaceId}/documents`,
    {
      locale: "zh-CN",
      title,
      audience: "Internal",
      body,
    },
  );
  return created.body.documentId;
}

/** Document 提审：冻结精确修订（createRevision）后显式 applyEditorialAction(submit)。 */
async function submitDocument(documentId, locale = "zh-CN") {
  const draft = await documentDraft(documentId, locale);
  const editorial = await ok(
    adminCookie,
    "GET",
    `/documents/${documentId}/editorial?locale=${locale}`,
  );
  const frozen = await ok(
    adminCookie,
    "POST",
    `/documents/${documentId}/revisions?locale=${locale}`,
    {
      expectedWorkingCopyVersion: draft.workingCopyVersion,
      expectedApprovedRevision: draft.approvedRevision ?? null,
    },
  );
  await ok(
    adminCookie,
    "POST",
    `/documents/${documentId}/editorial?locale=${locale}`,
    {
      action: "submit",
      revision: frozen.body.revision,
      expectedApprovedRevision: draft.approvedRevision ?? null,
    },
    { "If-Match": editorial.etag },
  );
  return frozen.body.revision;
}

/** Document 批准：消费精确 pending 修订，不发布。 */
async function approveDocument(documentId, locale = "zh-CN") {
  const editorial = await ok(
    adminCookie,
    "GET",
    `/documents/${documentId}/editorial?locale=${locale}`,
  );
  assert.notEqual(
    editorial.body.reviewRevision,
    null,
    "document submit created a pending review revision",
  );
  await ok(
    adminCookie,
    "POST",
    `/documents/${documentId}/editorial?locale=${locale}`,
    {
      action: "approve",
      revision: editorial.body.reviewRevision,
      expectedApprovedRevision: editorial.body.approvedRevision ?? null,
    },
    { "If-Match": editorial.etag },
  );
  return editorial.body.reviewRevision;
}

async function archiveSnippet(snippetId) {
  const identity = await ok(adminCookie, "GET", `/snippets/${snippetId}`);
  await ok(adminCookie, "POST", `/snippets/${snippetId}/archive`, undefined, {
    "If-Match": identity.etag,
  });
  const after = await ok(adminCookie, "GET", `/snippets/${snippetId}`);
  assert.equal(after.body.lifecycle, "archived", "snippet archived");
}

/* ------------------------------------------------ bootstrap main */

try {
  // ---- 0. 生产构建前提与工具链事实 ----
  assert(
    fs.existsSync(path.join(consoleDist, "index.html")),
    "production admin-web build exists (apps/admin-web/dist/index.html)",
  );
  markPass("production admin-web build present (apps/admin-web/dist)");

  // ---- 1. 一次性隔离真实栈：PostgreSQL + RustFS + Core ----
  docker([
    "run",
    "-d",
    "--name",
    container,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "-e",
    `POSTGRES_DB=${database}`,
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
          container,
          "psql",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
          "-d",
          database,
          "-c",
          "SELECT 1",
        ],
        { stdio: "ignore" },
      ).status === 0,
    60000,
  );
  const pgPort = docker(["port", container, "5432/tcp"]).split(":").at(-1);
  command(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-h",
      "127.0.0.1",
      "-U",
      "postgres",
      "-XAt",
      "-v",
      "ON_ERROR_STOP=on",
      "-d",
      database,
    ],
    { input: migrationSQL(migrations) },
  );
  const latestVersion = migrations.at(-1).version;
  assert.equal(
    query("SELECT max(version) FROM schema_migrations"),
    String(latestVersion),
  );
  const tableCount = query(
    "SELECT count(*) FROM pg_tables WHERE schemaname='public'",
  );
  report.environment.postgres = {
    image: manifest.image,
    migrations: latestVersion,
    tables: Number(tableCount),
  };
  markPass(
    `disposable PostgreSQL ${manifest.postgresVersion}: 0001..${String(latestVersion).padStart(4, "0")} / ${tableCount} tables`,
    { migrations: latestVersion, tables: Number(tableCount) },
  );

  const storage = await startObjectStorage(storageContainer);
  report.environment.rustfs = { container: storageContainer };
  markPass("disposable RustFS (pinned digest from deploy/compose.yaml) ready");

  const corePort = await freePort();
  const consolePort = await freePort();
  coreBase = `http://127.0.0.1:${corePort}/api/v1`;
  consoleBase = `http://127.0.0.1:${consolePort}`;
  const sharedEnv = {
    ...process.env,
    PGHOST: "127.0.0.1",
    PGPORT: pgPort,
    PGUSER: "postgres",
    PGDATABASE: database,
    PGSSLMODE: "disable",
    ...storage.env,
    DOCFABRIC_S3_BUCKET: "docfabric-p2t098",
    DOCFABRIC_S3_PREFIX: "p2t098/",
    DOCFABRIC_SESSION_COOKIE_SECURE: "false",
    DOCFABRIC_OIDC_SECRET_KEY: randomBytes(32).toString("hex"),
    DOCFABRIC_CONSOLE_ORIGINS: consoleBase,
    PATH: basePathEnv,
    GOTOOLCHAIN: "local",
  };

  const dbEnv = { ...sharedEnv, PGDATABASE: database };
  const bootstrap = (userId, displayName, email) =>
    JSON.parse(
      command(
        goBin,
        [
          "run",
          "./cmd/identity-bootstrap",
          "--user-id",
          userId,
          "--organization-id",
          orgId,
          "--display-name",
          displayName,
          "--organization-name",
          "Snippet Dual Mode Org",
          "--email",
          email,
          "--password",
          password,
        ],
        { cwd: path.join(root, "backend"), env: dbEnv },
      ),
    );
  const adminBootstrap = bootstrap("p2t098-admin", "Snippet Admin", adminEmail);
  const viewerBootstrap = bootstrap(
    "p2t098-viewer",
    "Snippet Viewer",
    viewerEmail,
  );
  query(`
    UPDATE users SET must_change_password=false WHERE email IN ('${adminEmail}','${viewerEmail}');
    UPDATE organization_memberships SET role='viewer' WHERE user_id='p2t098-viewer';
    INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES('${projectId}','${orgId}','Snippet Dual Mode Acceptance','zh-CN','prj098-mv1');
    INSERT INTO project_memberships(project_id,user_id,role) VALUES
      ('${projectId}','p2t098-admin','administrator'),
      ('${projectId}','p2t098-viewer','viewer');
    INSERT INTO spaces(id,project_id,name,default_locale,permission_mode)
      VALUES('${spaceId}','${projectId}','验收空间','zh-CN','inherit');
  `);
  markPass(
    "real Organization/Project/Space seeded through Core bootstrap CLI + SQL identity rows",
  );

  const coreBin = path.join(temp, "docfabric-server");
  command(goBin, ["build", "-o", coreBin, "./cmd/server"], {
    cwd: path.join(root, "backend"),
  });
  startProcess("core", coreBin, [], {
    cwd: path.join(root, "backend"),
    env: { ...sharedEnv, DOCFABRIC_SERVER_ADDR: `127.0.0.1:${corePort}` },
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
    60000,
  );
  markPass(`real Go Core Server (Go 1.25.5) ready on 127.0.0.1:${corePort}`);

  // 同源静态服务 + /api 代理：生产 admin-web 产物按真实部署形态运行。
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
    response.writeHead(200, {
      "content-type": type,
      "cache-control": "no-store",
    });
    fs.createReadStream(file).pipe(response);
  });
  adminServer.listen(consolePort, "127.0.0.1");
  await once(adminServer, "listening");
  servers.push(adminServer);
  await waitFor(
    "production admin console ready",
    async () => (await fetch(consoleBase)).ok,
    30000,
  );
  markPass(`production admin-web build served same-origin on ${consoleBase}`);

  const adminLogin = await fetch(`${coreBase}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: adminEmail, password }),
  });
  assert.equal(adminLogin.status, 200, "admin password login");
  adminCookie = adminLogin.headers.get("set-cookie")?.split(";")[0] ?? "";
  assert(adminCookie.startsWith("docfabric_session="));
  const viewerLogin = await fetch(`${coreBase}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: viewerEmail, password }),
  });
  assert.equal(viewerLogin.status, 200, "viewer password login");
  viewerCookie = viewerLogin.headers.get("set-cookie")?.split(";")[0] ?? "";
  markPass("real password sessions for administrator and viewer");

  /* ------------------------------------------------------- seed content */
  // S1：已批准片段（普通块 + 文内自引用锚点）
  const approvedSnippetId = await createSnippet(
    "安全基线（已批准）",
    kdoc(
      heading("snip-a-h1", 1, "安全基线要点"),
      paragraph("snip-a-p1", "敏感操作必须二次授权，导出前须 2FA。"),
      {
        type: "paragraph",
        id: "snip-a-p2",
        content: [
          {
            type: "text",
            text: "跳转到要点说明",
            marks: [{ type: "link", attrs: { href: "#snip-a-h1" } }],
          },
        ],
      },
    ),
  );
  await submitAndApproveSnippet(approvedSnippetId);
  const approvedSnippetRev = (
    await ok(
      adminCookie,
      "GET",
      `/snippets/${approvedSnippetId}/revisions?locale=zh-CN`,
    )
  ).body.items[0].revision;
  markPass(
    `approved Snippet #${approvedSnippetRev} created and approved through the real Snippet lifecycle`,
  );

  // S2：仅草稿（未批准）片段
  const draftOnlySnippetId = await createSnippet(
    "草稿-only 片段",
    kdoc(paragraph("snip-d-p1", "这是一段尚未批准的草稿正文。")),
  );
  markPass("draft-only Snippet created without any approved revision");

  // S3：FAQ 受限块片段（details 不在 FAQ_ANSWER_RESTRICTION containers 内）
  const faqRestrictedSnippetId = await createSnippet(
    "含折叠块的片段",
    kdoc(paragraph("snip-f-p1", "以下折叠块在 FAQ 中应安全降级。"), {
      type: "details",
      id: "snip-f-details",
      attrs: { summary: "折叠摘要" },
      content: [paragraph("snip-f-p2", "折叠块内部正文。")],
    }),
  );
  await submitAndApproveSnippet(faqRestrictedSnippetId);
  markPass("Snippet containing a FAQ-restricted details block approved");

  // S4：嵌套复用候选（供 Snippet 编辑器插入关联引用）
  const nestedTargetSnippetId = await createSnippet(
    "嵌套目标片段",
    kdoc(paragraph("snip-n-p1", "嵌套关联引用应真实展开这段正文。")),
  );
  await submitAndApproveSnippet(nestedTargetSnippetId);

  // S5：供 Snippet 编辑器自身编辑（排除自身验证）
  const selfSnippetId = await createSnippet(
    "自身编辑片段",
    kdoc(paragraph("snip-s-p1", "自身片段初始正文。")),
  );

  // D1/D2/D3：Document 载体（已批准用例、解绑用例、归档用例、草稿回退用例）
  const docCopyId = await createDocument(
    "默认可编辑副本验收文档",
    kdoc(
      heading("doc-c-h1", 1, "默认可编辑副本验收"),
      paragraph("doc-c-p1", "起始正文（例如“导出”）。"),
    ),
  );
  await submitDocument(docCopyId);
  await approveDocument(docCopyId);

  const docDetachId = await createDocument(
    "关联引用解绑验收文档",
    kdoc(paragraph("doc-r-p1", "关联引用解绑起点。")),
  );

  const docArchiveId = await createDocument(
    "归档边界验收文档",
    kdoc(paragraph("doc-a-p1", "归档边界起点。")),
  );

  const docPreviewId = await createDocument(
    "只读预览验收文档",
    kdoc(paragraph("doc-v-p1", "只读预览起点。")),
  );

  // F1：FAQ 载体
  const faqCreated = await ok(
    adminCookie,
    "POST",
    `/projects/${projectId}/faqs`,
    {
      locale: "zh-CN",
      question: "复用内容在 FAQ 中如何使用？",
      audience: "Internal",
      answer: kdoc(paragraph("faq-p1", "FAQ 初始答案。")),
    },
  );
  const faqId = faqCreated.body.faqId;
  markPass(
    "real Documents (approved/detach/archive/preview) and FAQ seeded through Core API",
  );

  /* ------------------------------------------------------------- browser */
  browser = await chromium.launch({ headless: true });

  async function loginThroughUi(context) {
    const { page, errors } = await newPage(context, "login");
    await page.goto(`${consoleBase}/#/login`, {
      waitUntil: "domcontentloaded",
    });
    await page.locator("#login-identifier").waitFor({ timeout: 30000 });
    await page.fill("#login-identifier", adminEmail);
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
  const adminPage = await loginThroughUi(adminContext);

  /**
   * 真实路由跳转必须整页重载：仅改 hash 时，编辑器的未保存修改守卫会拦截
   * hashchange 并保留原文档（这是产品正确行为），但会让验收读到上一份文档。
   * 因此每次进入编辑器都先离开当前页面再加载目标 URL。
   */
  const navigate = async (page, url) => {
    await page.goto("about:blank");
    await page.goto(url, { waitUntil: "domcontentloaded" });
  };

  const openDoc = async (documentId, suffix = "") => {
    await navigate(
      adminPage,
      `${consoleBase}/#/projects/${projectId}/spaces/${spaceId}/docs/${documentId}?locale=zh-CN${suffix}`,
    );
    await adminPage.getByRole("textbox", { name: "文档正文" }).waitFor({
      timeout: 30000,
    });
    await adminPage.waitForTimeout(300);
  };

  /* =============================================================== Scene 1 */
  const scene1 = { id: 1, title: "Document 默认可编辑副本（已批准片段）" };
  try {
    await openDoc(docCopyId);
    const modal = await openSnippetPickerViaSlash(adminPage);
    await modal
      .locator(`[data-testid="snippet-picker-item-${approvedSnippetId}"]`)
      .click();
    const sourceLabel = await modal
      .locator('[data-testid="snippet-picker-preview-title"]')
      .locator("xpath=following-sibling::p[1]")
      .textContent();
    assert.match(
      String(sourceLabel),
      /来源：已批准修订 #1/,
      `picker must show approved source label, got ${sourceLabel}`,
    );
    const copyModeChecked = await adminPage
      .locator('[data-testid="snippet-mode-copy"]')
      .getAttribute("data-state");
    assert.notEqual(copyModeChecked, "unchecked", "copy mode is the default");
    scene1.defaultMode = "copy";
    scene1.sourceLabel = sourceLabel;
    await modal.getByTestId("snippet-picker-confirm").click();
    await modal.waitFor({ state: "detached" });
    await adminPage
      .getByText(/已将「安全基线（已批准）」作为可编辑内容插入/)
      .first()
      .waitFor({ timeout: 15000 });

    const editorParagraphs = adminPage.locator(".tiptap p");
    await adminPage.waitForTimeout(300);
    const editableProbe = await adminPage.evaluate(() => {
      const body = document.querySelector(".tiptap");
      const snippetNodes = body.querySelectorAll(".kdoc-snippet").length;
      const paragraphs = [...body.querySelectorAll("p")].map((p) =>
        p.textContent.trim(),
      );
      return { snippetNodes, paragraphs };
    });
    assert.equal(
      editableProbe.snippetNodes,
      0,
      "copy insert must not create a snippetRef node",
    );
    const targetParagraph = adminPage
      .locator(".tiptap p")
      .filter({ hasText: "敏感操作必须二次授权" })
      .first();
    await targetParagraph.click();
    await adminPage.keyboard.press("End");
    await adminPage.keyboard.type("（已就地加工）");
    await saveDocument(adminPage);
    const draftAfterCopy = await documentDraft(docCopyId);
    const copyText = allParagraphText(draftAfterCopy.body);
    assert.match(
      copyText,
      /敏感操作必须二次授权/,
      "snippet body expanded as editable paragraph text",
    );
    assert.match(copyText, /已就地加工/, "local edit persisted");
    assert.equal(
      snippetRefBlocks(draftAfterCopy.body).length,
      0,
      "copy insert leaves zero snippetRef in the draft",
    );
    const internalAnchor = flatten(draftAfterCopy.body).flatMap((node) =>
      (node.content ?? [])
        .flatMap((t) => t.marks ?? [])
        .filter((mark) => mark.type === "link")
        .map((mark) => mark.attrs?.href),
    );
    assert.ok(
      internalAnchor.some(
        (href) => typeof href === "string" && /^#/.test(href),
      ),
      "snippet-internal #blockId anchor preserved as a remapped local anchor",
    );
    const remappedAnchorTargetsExist = await adminPage.evaluate(() => {
      const body = document.querySelector(".tiptap");
      const hrefs = [...body.querySelectorAll("a")].map((a) =>
        a.getAttribute("href"),
      );
      return hrefs
        .filter((href) => href?.startsWith("#"))
        .map((href) => ({
          href,
          exists: Boolean(document.querySelector(href)),
        }));
    });
    // 片段内部自引用锚点必须被重写为本次新分配的 blockId（不得指向源片段 ID）。
    assert.ok(
      remappedAnchorTargetsExist.length > 0,
      "remapped anchor rendered",
    );
    const sourceHeadingId = "snip-a-h1";
    const remappedHrefs = flatten(draftAfterCopy.body)
      .flatMap((node) => (node.content ?? []).flatMap((t) => t.marks ?? []))
      .filter((mark) => mark.type === "link")
      .map((mark) => mark.attrs?.href);
    assert.equal(
      remappedHrefs.filter((href) => href === `#${sourceHeadingId}`).length,
      0,
      "copy must never keep the source Snippet's raw #blockId anchor",
    );

    // 同一文档重复插入同一片段：两次都要成功，blockId 全局唯一
    const modal2 = await openSnippetPickerViaSlash(adminPage);
    await modal2
      .locator(`[data-testid="snippet-picker-item-${approvedSnippetId}"]`)
      .click();
    await modal2.getByTestId("snippet-picker-confirm").click();
    await modal2.waitFor({ state: "detached" });
    await adminPage.waitForTimeout(300);
    await saveDocument(adminPage);
    const draftAfterSecondCopy = await documentDraft(docCopyId);
    const ids = blockIds(draftAfterSecondCopy.body);
    scene1.blockIds = ids;
    assert.equal(
      new Set(ids).size,
      ids.length,
      "every blockId stays globally unique after repeating the same Snippet",
    );
    const refsAfterCopies = await snippetReferences(approvedSnippetId);
    scene1.referencesAfterCopies = refsAfterCopies.map((r) => ({
      documentId: r.documentId,
      source: r.source,
      snippetRevision: r.snippetRevision,
    }));
    assert.equal(
      refsAfterCopies.filter((r) => r.documentId === docCopyId).length,
      0,
      "editable-copy insertion must not add any snippet reference for the document",
    );
    await submitDocument(docCopyId);
    const editorialAfterSubmit = await ok(
      adminCookie,
      "GET",
      `/documents/${docCopyId}/editorial?locale=zh-CN`,
    );
    assert.equal(
      editorialAfterSubmit.body.editorialState,
      "in_review",
      "document with two remapped copies submits for review",
    );
    scene1.status = "pass";
    await shot(adminPage, "P2-T098-s1-document-copy-1440-light");
    markPass(
      "S1 Document 默认可编辑副本：已批准片段默认副本插入、就地编辑保存、零新增反向引用、重复插入 blockId 唯一并成功提审",
      {
        sourceLabel,
        blockIds: ids.length,
        references: refsAfterCopies.length,
      },
    );
  } catch (error) {
    scene1.status = "fail";
    scene1.error = String(error?.stack ?? error);
    throw error;
  } finally {
    report.scenarios.push(scene1);
  }

  /* =============================================================== Scene 2 */
  const scene2 = { id: 2, title: "Document 纯草稿态片段回退" };
  try {
    await openDoc(docCopyId);
    const modal = await openSnippetPickerViaSlash(adminPage);
    await modal
      .locator(`[data-testid="snippet-picker-item-${draftOnlySnippetId}"]`)
      .click();
    const hint = await modal.getByTestId("snippet-mode-ref-hint").textContent();
    assert.match(
      String(hint),
      /该片段在当前语言尚未有已批准修订，仅支持插入为可编辑内容/,
      `draft-only Snippet must explain why reference mode is unavailable, got ${hint}`,
    );
    const refRadioState = await adminPage
      .locator('[data-testid="snippet-mode-ref"]')
      .getAttribute("data-disabled");
    assert.notEqual(refRadioState, null, "reference mode radio is disabled");
    assert.equal(
      await adminPage.locator('[data-testid="snippet-mode-ref"]').isDisabled(),
      true,
    );
    const previewSource = await modal
      .locator('[data-testid="snippet-picker-preview-title"]')
      .locator("xpath=following-sibling::p[1]")
      .textContent();
    assert.match(String(previewSource), /来源：当前草稿（未批准）/);
    scene2.hint = hint;
    scene2.previewSource = previewSource;
    await modal.getByTestId("snippet-picker-confirm").click();
    await modal.waitFor({ state: "detached" });
    await saveDocument(adminPage);
    const draft = await documentDraft(docCopyId);
    assert.match(
      allParagraphText(draft.body),
      /这是一段尚未批准的草稿正文/,
      "draft fallback body landed in the document",
    );
    assert.equal(
      snippetRefBlocks(draft.body).length,
      0,
      "draft fallback never creates a linked snippetRef",
    );
    scene2.status = "pass";
    await shot(adminPage, "P2-T098-s2-document-draft-fallback-1440-light");
    markPass(
      "S2 Document 纯草稿态片段：关联引用禁用并说明原因、默认副本插入草稿正文并保存",
      { hint, previewSource },
    );
  } catch (error) {
    scene2.status = "fail";
    scene2.error = String(error?.stack ?? error);
    throw error;
  } finally {
    report.scenarios.push(scene2);
  }

  /* =============================================================== Scene 3 */
  const scene3 = {
    id: 3,
    title: "Document 显式关联引用 + 画布/面板解绑 + 单步撤销 + 查看源片段",
  };
  try {
    await openDoc(docDetachId);
    // 3a. 显式切换到关联引用
    const modal = await openSnippetPickerViaSlash(adminPage);
    await modal
      .locator(`[data-testid="snippet-picker-item-${approvedSnippetId}"]`)
      .click();
    const refRadio = adminPage.locator('[data-testid="snippet-mode-ref"]');
    await refRadio.click();
    assert.equal(await refRadio.getAttribute("data-state"), "checked");
    const confirmLabel = await modal
      .getByTestId("snippet-picker-confirm")
      .textContent();
    assert.match(String(confirmLabel), /插入关联引用/);
    await modal.getByTestId("snippet-picker-confirm").click();
    await modal.waitFor({ state: "detached" });
    await adminPage.waitForTimeout(400);
    const nodeProbe = await adminPage.evaluate(() => {
      const node = document.querySelector(".tiptap .kdoc-snippet");
      if (!node) return null;
      return {
        blockId: node.getAttribute("data-block-id"),
        headerText: node.querySelector(".kdoc-snippet-badge")?.textContent,
        title: node.querySelector(".kdoc-snippet-title")?.textContent,
        revision: node.querySelector(".kdoc-snippet-revision")?.textContent,
        bodyText: node.querySelector(".kdoc-snippet-body")?.textContent,
        actions: [...node.querySelectorAll(".kdoc-snippet-action")].map(
          (b) => ({
            text: b.textContent,
            disabled: b.disabled,
            hidden: b.hidden,
          }),
        ),
      };
    });
    assert.ok(nodeProbe, "snippetRef node view rendered in the canvas");
    assert.equal(nodeProbe.headerText, "关联引用");
    assert.match(String(nodeProbe.title), /安全基线（已批准）/);
    assert.match(String(nodeProbe.revision), /修订 #1/);
    assert.match(
      String(nodeProbe.bodyText),
      /敏感操作必须二次授权/,
      "canonical snippet body expands inside the node view",
    );
    assert.equal(nodeProbe.actions.length, 2, "detach + open-source actions");
    scene3.nodeView = nodeProbe;
    const linkedBlockId = nodeProbe.blockId;
    assert.ok(linkedBlockId);
    await saveDocument(adminPage);

    // 3b. 反向引用命中文档 + 精确修订
    const refsAfterLink = await snippetReferences(approvedSnippetId);
    const linkedRef = refsAfterLink.find((r) => r.documentId === docDetachId);
    assert.ok(linkedRef, "linked reference appears in reverse lookup");
    assert.equal(
      linkedRef.snippetRevision,
      approvedSnippetRev,
      "reference pins the exact approved revision number",
    );
    assert.equal(linkedRef.blockId, linkedBlockId, "blockId matches canvas");
    scene3.linkedReference = {
      snippetRevision: linkedRef.snippetRevision,
      source: linkedRef.source,
      blockId: linkedRef.blockId,
    };

    // 3c. 「查看源片段」目标链接
    const popupPromise = adminPage.context().waitForEvent("page");
    await adminPage
      .locator(".tiptap .kdoc-snippet")
      .first()
      .locator('[data-action="open-source"]')
      .click();
    const popup = await popupPromise;
    const popupUrl = popup.url();
    await popup.close();
    assert.match(popupUrl, /snippets\?snippetId=/);
    assert.match(
      popupUrl,
      new RegExp(`snippetId=${approvedSnippetId}`),
      "open-source targets the exact source Snippet",
    );
    assert.match(popupUrl, /locale=zh-CN/);
    scene3.openSourceUrl = popupUrl;

    // 3d. 画布块头解绑 → 正文展开可编辑 → 保存后反查移除
    await adminPage
      .locator(".tiptap .kdoc-snippet")
      .first()
      .locator('[data-action="detach"]')
      .click();
    await adminPage.waitForTimeout(300);
    const detachedProbe = await adminPage.evaluate(() => ({
      snippetNodes: document.querySelectorAll(".tiptap .kdoc-snippet").length,
      bodyText: document.querySelector(".tiptap")?.textContent ?? "",
    }));
    assert.equal(
      detachedProbe.snippetNodes,
      0,
      "canvas detach replaced the snippetRef with editable blocks",
    );
    assert.match(detachedProbe.bodyText, /敏感操作必须二次授权/);
    await saveDocument(adminPage);
    const refsAfterDetach = await snippetReferences(approvedSnippetId);
    assert.equal(
      refsAfterDetach.filter((r) => r.documentId === docDetachId).length,
      0,
      "reverse lookup drops the detached reference",
    );

    // 3e. Cmd/Ctrl+Z 单步恢复原 snippetRef
    const modifier = process.platform === "darwin" ? "Meta" : "Control";
    await adminPage.locator(".tiptap").click();
    await adminPage.keyboard.press(`${modifier}+Z`);
    await adminPage.waitForTimeout(400);
    const undoProbe = await adminPage.evaluate(() => {
      const node = document.querySelector(".tiptap .kdoc-snippet");
      return node
        ? {
            blockId: node.getAttribute("data-block-id"),
            revision: node.querySelector(".kdoc-snippet-revision")?.textContent,
            title: node.querySelector(".kdoc-snippet-title")?.textContent,
          }
        : null;
    });
    assert.ok(undoProbe, "one undo restores the original snippetRef node");
    assert.equal(
      undoProbe.blockId,
      linkedBlockId,
      "undo restores the original blockId",
    );
    assert.match(String(undoProbe.revision), /修订 #1/);
    scene3.undo = undoProbe;
    await saveDocument(adminPage);
    const refsAfterUndo = await snippetReferences(approvedSnippetId);
    assert.equal(
      refsAfterUndo.filter((r) => r.documentId === docDetachId).length,
      1,
      "undo restores a single linked reference in the reverse lookup",
    );

    // 3f. 右侧引用面板解绑入口
    await adminPage.getByTestId("editor-properties-toggle").click();
    const panelDetach = adminPage.getByTestId(
      `snippet-detach-${linkedBlockId}`,
    );
    await panelDetach.waitFor({ timeout: 15000 });
    assert.equal(
      await panelDetach.isVisible(),
      true,
      "right panel exposes the snippet detach action",
    );
    const panelOpen = adminPage.getByTestId(`snippet-open-${linkedBlockId}`);
    assert.equal(await panelOpen.isVisible(), true);
    await panelDetach.click();
    await adminPage
      .locator('[data-testid="snippet-action-notice"]')
      .filter({ hasText: /转为可编辑内容/ })
      .waitFor({ timeout: 15000 });
    await adminPage.waitForTimeout(300);
    const panelDetached = await adminPage.evaluate(
      () => document.querySelectorAll(".tiptap .kdoc-snippet").length,
    );
    assert.equal(panelDetached, 0, "panel detach removes the snippetRef node");
    await saveDocument(adminPage);
    const refsAfterPanelDetach = await snippetReferences(approvedSnippetId);
    assert.equal(
      refsAfterPanelDetach.filter((r) => r.documentId === docDetachId).length,
      0,
      "panel detach also removes the reverse reference",
    );
    scene3.status = "pass";
    await shot(adminPage, "P2-T098-s3-document-linked-detach-1440-light");
    markPass(
      "S3 Document 显式关联引用：精确修订反查、查看源片段目标正确、画布与引用面板双路解绑、单步撤销恢复原 snippetRef",
      scene3,
    );
  } catch (error) {
    scene3.status = "fail";
    scene3.error = String(error?.stack ?? error);
    throw error;
  } finally {
    report.scenarios.push(scene3);
  }

  /* =============================================================== Scene 4 */
  const scene4 = { id: 4, title: "FAQ 仅副本模式与受限块降级" };
  try {
    await navigate(
      adminPage,
      `${consoleBase}/#/projects/${projectId}/faq?faqId=${faqId}&locale=zh-CN`,
    );
    const faqBody = adminPage.getByRole("textbox", { name: "FAQ 答案" });
    await faqBody.waitFor({ timeout: 30000 });
    await adminPage.waitForTimeout(300);
    const modal = await openSnippetPickerViaSlash(adminPage, {
      ariaLabel: "FAQ 答案",
      rootSelector: ".tiptap",
    });
    // 4a. FAQ 固定副本模式：无关联引用选项
    await modal.getByTestId("snippet-faq-copy-only-hint").waitFor();
    assert.equal(
      await modal.locator('[data-testid="snippet-mode-ref"]').count(),
      0,
      "FAQ picker must not offer the linked reference option",
    );
    // 4b. 普通片段副本
    await modal
      .locator(`[data-testid="snippet-picker-item-${approvedSnippetId}"]`)
      .click();
    await modal.getByTestId("snippet-picker-confirm").click();
    await modal.waitFor({ state: "detached" });
    await adminPage.waitForTimeout(500);
    // 4c. 受限块片段：预览预警 + 插入后降级提示 + 保存无 422
    const modal2 = await openSnippetPickerViaSlash(adminPage, {
      ariaLabel: "FAQ 答案",
      rootSelector: ".tiptap",
    });
    await modal2
      .locator(`[data-testid="snippet-picker-item-${faqRestrictedSnippetId}"]`)
      .click();
    const degradedAlert = modal2.getByTestId("snippet-picker-degraded-alert");
    await degradedAlert.waitFor({ timeout: 15000 });
    const degradedText = await degradedAlert.textContent();
    assert.match(
      String(degradedText),
      /折叠块 \(Details\)|FAQ 不支持/,
      `degraded warning must name the restricted block, got ${degradedText}`,
    );
    scene4.previewWarning = degradedText;
    await modal2.getByTestId("snippet-picker-confirm").click();
    await modal2.waitFor({ state: "detached" });
    const notice = adminPage.locator('[role="status"]').filter({
      hasText:
        /受限块已自动转换\/降级|已将「含折叠块的片段」作为可编辑内容插入/,
    });
    await notice.first().waitFor({ timeout: 15000 });
    const noticeText = await notice.first().textContent();
    scene4.degradedNotice = noticeText;
    assert.match(
      String(noticeText),
      /折叠块 \(Details\)/,
      "post-insert notice names the degraded block kind",
    );

    // 保存 FAQ：走真实保存按钮（内部 PUT answer，禁止 422）
    const saveResponse = [];
    adminPage.on("response", (response) => {
      if (
        response.url().includes(`/faqs/${faqId}`) &&
        (response.request().method() === "PUT" ||
          response.request().method() === "PATCH")
      ) {
        saveResponse.push(response.status());
      }
    });
    // FAQ 编辑器为 1.2s 防抖自动保存：等待工具栏回到已保存态，再读契约草稿。
    await adminPage.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="faq-save-status"]')
          ?.textContent?.includes("工作副本已自动保存"),
      undefined,
      { timeout: 20000 },
    );
    const faqDraft = await ok(
      adminCookie,
      "GET",
      `/faqs/${faqId}/draft?locale=zh-CN`,
    );
    const storedAnswer = faqDraft.body.answer ?? faqDraft.body;
    const answerText = allParagraphText(storedAnswer);
    assert.match(
      answerText,
      /以下折叠块在 FAQ 中应安全降级/,
      "FAQ persisted the restricted Snippet as editable copy",
    );
    assert.equal(
      snippetRefBlocks(storedAnswer).length,
      0,
      "FAQ answer never contains a snippetRef node",
    );
    assert.ok(
      answerText.includes("折叠摘要") || answerText.includes("折叠块内部正文"),
      "details degraded to readable content instead of being dropped",
    );
    assert.ok(
      saveResponse.every((status) => status < 422),
      `FAQ saves must not fail with 422 (got ${saveResponse.join(",")})`,
    );
    scene4.savedStatuses = saveResponse;
    scene4.status = "pass";
    await shot(adminPage, "P2-T098-s4-faq-copy-degraded-1440-light");
    markPass(
      "S4 FAQ 仅副本与受限块降级：无关联引用选项、预览预警、插入后降级提示、保存零 422 且落盘零 snippetRef",
      {
        previewWarning: degradedText,
        degradedNotice: noticeText,
        saveStatuses: saveResponse,
      },
    );
  } catch (error) {
    scene4.status = "fail";
    scene4.error = String(error?.stack ?? error);
    throw error;
  } finally {
    report.scenarios.push(scene4);
  }

  /* =============================================================== Scene 5 */
  const scene5 = { id: 5, title: "Snippet 编辑器排除自身与嵌套复用" };
  try {
    await navigate(
      adminPage,
      `${consoleBase}/#/projects/${projectId}/snippets?snippetId=${selfSnippetId}&locale=zh-CN`,
    );
    const snippetBody = adminPage.locator(".snippet-editor .tiptap");
    await snippetBody.waitFor({ timeout: 30000 });
    await adminPage.waitForTimeout(400);
    const modal = await openSnippetPickerViaSlash(adminPage, {
      ariaLabel: "片段正文",
      rootSelector: ".snippet-editor .tiptap",
    });
    assert.equal(
      await modal
        .locator(`[data-testid="snippet-picker-item-${selfSnippetId}"]`)
        .count(),
      0,
      "the edited Snippet itself never appears in its own picker",
    );
    const visibleItems = await modal
      .locator('[data-testid^="snippet-picker-item-"]')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-testid")));
    scene5.visibleItems = visibleItems;

    // 5a. 副本插入 → 保存
    await modal
      .locator(`[data-testid="snippet-picker-item-${approvedSnippetId}"]`)
      .click();
    await modal.getByTestId("snippet-picker-confirm").click();
    await modal.waitFor({ state: "detached" });
    await adminPage.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="snippet-save-status"]')
          ?.textContent?.includes("工作副本已自动保存"),
      undefined,
      { timeout: 20000 },
    );
    const selfDraftAfterCopy = await ok(
      adminCookie,
      "GET",
      `/snippets/${selfSnippetId}/draft?locale=zh-CN`,
    );
    assert.match(
      allParagraphText(selfDraftAfterCopy.body.body),
      /敏感操作必须二次授权/,
      "copy body landed in the edited Snippet",
    );

    // 5b. 嵌套关联引用：画布真实展开（非占位）并可解绑保存
    const modal2 = await openSnippetPickerViaSlash(adminPage, {
      ariaLabel: "片段正文",
      rootSelector: ".snippet-editor .tiptap",
    });

    await modal2
      .locator(`[data-testid="snippet-picker-item-${nestedTargetSnippetId}"]`)
      .click();
    await adminPage.locator('[data-testid="snippet-mode-ref"]').click();
    await modal2.getByTestId("snippet-picker-confirm").click();
    await modal2.waitFor({ state: "detached" });
    await adminPage.waitForTimeout(700);
    const nestedProbe = await adminPage.evaluate(() => {
      const node = document.querySelector(
        ".snippet-editor .tiptap .kdoc-snippet",
      );
      if (!node) return null;
      return {
        bodyText: node.querySelector(".kdoc-snippet-body")?.textContent ?? "",
        hasMissingCard: Boolean(node.querySelector(".kdoc-missing")),
        revision: node.querySelector(".kdoc-snippet-revision")?.textContent,
        actions: [...node.querySelectorAll(".kdoc-snippet-action")].map(
          (b) => b.textContent,
        ),
      };
    });
    assert.ok(nestedProbe, "nested snippetRef node rendered");
    assert.equal(
      nestedProbe.hasMissingCard,
      false,
      "nested reference must expand real content, not the unavailable placeholder",
    );
    assert.match(
      nestedProbe.bodyText,
      /嵌套关联引用应真实展开这段正文/,
      "nested reference expanded the real target body",
    );
    assert.match(String(nestedProbe.revision), /修订 #1/);
    scene5.nested = nestedProbe;
    await adminPage.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="snippet-save-status"]')
          ?.textContent?.includes("工作副本已自动保存"),
      undefined,
      { timeout: 20000 },
    );
    const selfDraftAfterNested = await ok(
      adminCookie,
      "GET",
      `/snippets/${selfSnippetId}/draft?locale=zh-CN`,
    );
    const nestedRefs = snippetRefBlocks(selfDraftAfterNested.body.body);
    assert.equal(nestedRefs.length, 1, "one nested snippetRef persisted");
    assert.equal(
      nestedRefs[0].attrs.snippetId,
      nestedTargetSnippetId,
      "nested reference keeps the exact target Snippet identity",
    );
    assert.equal(nestedRefs[0].attrs.revision, 1);
    const targetRefsBefore = await snippetReferences(nestedTargetSnippetId);
    assert.ok(
      targetRefsBefore.length >= 0,
      "reverse lookup readable for nested target",
    );

    // 5c. 画布解绑嵌套引用并保存
    await adminPage
      .locator(".snippet-editor .tiptap .kdoc-snippet")
      .first()
      .locator('[data-action="detach"]')
      .click();
    await adminPage.waitForTimeout(400);
    await adminPage.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="snippet-save-status"]')
          ?.textContent?.includes("工作副本已自动保存"),
      undefined,
      { timeout: 20000 },
    );
    const selfDraftAfterDetach = await ok(
      adminCookie,
      "GET",
      `/snippets/${selfSnippetId}/draft?locale=zh-CN`,
    );
    assert.equal(
      snippetRefBlocks(selfDraftAfterDetach.body.body).length,
      0,
      "detaching the nested reference leaves zero snippetRef",
    );
    assert.match(
      allParagraphText(selfDraftAfterDetach.body.body),
      /嵌套关联引用应真实展开这段正文/,
      "detached nested body stays as editable content",
    );
    scene5.status = "pass";
    await shot(adminPage, "P2-T098-s5-snippet-nested-1440-light");
    markPass(
      "S5 Snippet 编辑器：自身排除、副本插入、嵌套关联引用真实展开并可解绑保存",
      {
        visibleItems,
        nested: nestedProbe,
      },
    );
  } catch (error) {
    scene5.status = "fail";
    scene5.error = String(error?.stack ?? error);
    throw error;
  } finally {
    report.scenarios.push(scene5);
  }

  /* =============================================================== Scene 6 */
  const scene6 = { id: 6, title: "归档与只读权限边界" };
  try {
    // 6a. 归档一个已被引用的片段：先在 docArchiveId 建立引用
    const docArchiveWithRef = await createDocument(
      "归档边界验收文档 B",
      kdoc(paragraph("doc-a2-p1", "归档引用起点。")),
    );
    await openDoc(docArchiveWithRef);
    const modalArchive = await openSnippetPickerViaSlash(adminPage);
    await modalArchive
      .locator(`[data-testid="snippet-picker-item-${approvedSnippetId}"]`)
      .click();
    await adminPage.locator('[data-testid="snippet-mode-ref"]').click();
    await modalArchive.getByTestId("snippet-picker-confirm").click();
    await modalArchive.waitFor({ state: "detached" });
    await saveDocument(adminPage);
    const archiveRefDraft = await documentDraft(docArchiveWithRef);
    const archivedRefBlock = snippetRefBlocks(archiveRefDraft.body)[0] ?? null;
    assert.ok(
      archivedRefBlock,
      `linked reference created before archiving (Snippet picker → 关联引用); draft=${JSON.stringify(archiveRefDraft.body).slice(0, 600)}`,
    );
    const archivedRefId =
      archivedRefBlock.id ?? archivedRefBlock.attrs?.id ?? null;
    assert.ok(archivedRefId, "linked reference carries a blockId");
    await archiveSnippet(approvedSnippetId);

    // 6b. 归档片段从新建选择器消失
    await openDoc(docArchiveId);
    const modalAfterArchive = await openSnippetPickerViaSlash(adminPage);
    assert.equal(
      await modalAfterArchive
        .locator(`[data-testid="snippet-picker-item-${approvedSnippetId}"]`)
        .count(),
      0,
      "archived Snippet disappears from the new-insert picker",
    );
    const pickerItems = await modalAfterArchive
      .locator('[data-testid^="snippet-picker-item-"]')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-testid")));
    assert.ok(pickerItems.length > 0, "other active Snippets still offered");
    await modalAfterArchive.getByRole("button", { name: "取消" }).click();

    // 6c. 既有引用文档仍可展示历史引用并执行原地解绑
    await openDoc(docArchiveWithRef);
    await adminPage
      .locator(".tiptap .kdoc-snippet")
      .first()
      .waitFor({ timeout: 20000 })
      .catch(() => {
        /* 断言在下方给出精确失败信息 */
      });
    const archivedNode = await adminPage.evaluate(() => {
      const node = document.querySelector(".tiptap .kdoc-snippet");
      if (!node) return null;
      return {
        title: node.querySelector(".kdoc-snippet-title")?.textContent ?? "",
        revision:
          node.querySelector(".kdoc-snippet-revision")?.textContent ?? "",
        bodyText: node.querySelector(".kdoc-snippet-body")?.textContent ?? "",
        detachDisabled: Boolean(
          node.querySelector('[data-action="detach"]')?.disabled,
        ),
      };
    });
    assert.ok(
      archivedNode,
      "existing reference of an archived Snippet renders",
    );
    assert.match(
      archivedNode.bodyText,
      /敏感操作必须二次授权/,
      "archived Snippet's exact approved revision still expands",
    );
    assert.equal(
      archivedNode.detachDisabled,
      false,
      "detach stays available for historical references",
    );
    await adminPage
      .locator(".tiptap .kdoc-snippet")
      .first()
      .locator('[data-action="detach"]')
      .click();
    await adminPage.waitForTimeout(400);
    assert.equal(
      await adminPage.evaluate(
        () => document.querySelectorAll(".tiptap .kdoc-snippet").length,
      ),
      0,
      "historical reference of an archived Snippet can be detached",
    );
    await saveDocument(adminPage);
    scene6.archived = { archivedNode, detached: true };

    // 6d. 预览态不显示插入/解绑写操作
    await openDoc(docArchiveId, "&mode=preview");
    await adminPage.getByTestId("preview-banner").waitFor({ timeout: 20000 });
    const previewProbe = await adminPage.evaluate(() => ({
      bodyEditable: document
        .querySelector(".tiptap")
        ?.getAttribute("contenteditable"),
      insertMenuPresent: Boolean(
        document.querySelector('.block-handle-btn[data-handle-mode="insert"]'),
      ),
      snippetActionCount: document.querySelectorAll(
        ".tiptap .kdoc-snippet-action",
      ).length,
    }));
    assert.equal(previewProbe.bodyEditable, "false");
    assert.equal(
      previewProbe.insertMenuPresent,
      false,
      "preview mode hides the insert handle",
    );
    assert.equal(
      previewProbe.snippetActionCount,
      0,
      "preview mode renders no snippet write actions",
    );
    scene6.preview = previewProbe;

    // 6e. viewer 只读：真实 403 / 只读 UI（无插入与解绑入口）
    const viewerContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    await viewerContext.addCookies([
      {
        name: viewerCookie.split("=")[0],
        value: viewerCookie.split("=").slice(1).join("="),
        domain: "127.0.0.1",
        path: "/",
        httpOnly: true,
      },
    ]);
    const viewerPage = await viewerContext.newPage();
    const viewerErrors = [];
    viewerPage.on("pageerror", (error) =>
      viewerErrors.push(`pageerror: ${error}`),
    );
    await navigate(
      viewerPage,
      `${consoleBase}/#/projects/${projectId}/spaces/${spaceId}/docs/${docArchiveId}?locale=zh-CN`,
    );
    await viewerPage
      .getByRole("textbox", { name: "文档正文" })
      .waitFor({ timeout: 30000 });
    await viewerPage.waitForTimeout(400);
    const viewerProbe = await viewerPage.evaluate(() => ({
      bodyEditable: document
        .querySelector(".tiptap")
        ?.getAttribute("contenteditable"),
      readonlyBanner: Boolean(
        [...document.querySelectorAll('[role="status"]')].find((node) =>
          node.textContent?.includes("只读"),
        ),
      ),
      insertMenuPresent: Boolean(
        document.querySelector('.block-handle-btn[data-handle-mode="insert"]'),
      ),
      // 只读态按钮仍渲染但被禁用（disabled），写操作不可触发；不隐藏按钮本身，
      // 与历史 P2-T018 只读约定一致，因此这里断言“全部禁用”而非“零按钮”。
      saveButtons: [...document.querySelectorAll("button")]
        .filter((b) => b.textContent?.trim() === "保存草稿")
        .map((b) => ({ disabled: b.disabled })),
      snippetActionCount: document.querySelectorAll(
        ".tiptap .kdoc-snippet-action",
      ).length,
    }));
    assert.equal(viewerProbe.bodyEditable, "false", "viewer body is read-only");
    assert.equal(viewerProbe.readonlyBanner, true, "read-only banner shown");
    assert.equal(
      viewerProbe.insertMenuPresent,
      false,
      "viewer has no insert handle",
    );
    assert.ok(
      viewerProbe.saveButtons.length > 0 &&
        viewerProbe.saveButtons.every((entry) => entry.disabled),
      `viewer's save action is rendered but disabled (${JSON.stringify(viewerProbe.saveButtons)})`,
    );
    assert.equal(
      viewerProbe.snippetActionCount,
      0,
      "viewer sees no snippet write actions",
    );
    const viewerWrite = await api(
      viewerCookie,
      "PUT",
      `/documents/${docArchiveId}/draft?locale=zh-CN`,
      { title: "越权", audience: "Internal", body: kdoc(paragraph("x", "y")) },
    );
    assert.match(
      String(viewerWrite.status),
      /403|409|412/,
      "viewer write path is refused by the real Core",
    );
    scene6.viewer = { ...viewerProbe, apiStatus: viewerWrite.status };
    assert.deepEqual(viewerErrors, [], "viewer page produced no pageerror");
    await viewerContext.close();

    scene6.status = "pass";
    await shot(adminPage, "P2-T098-s6-archive-boundary-1440-light");
    markPass(
      "S6 归档与只读边界：归档片段从选择器消失、历史引用仍展示且可解绑、预览态与 viewer 只读零写操作、真实 Core 拒绝 viewer 写入",
      scene6,
    );
  } catch (error) {
    scene6.status = "fail";
    scene6.error = String(error?.stack ?? error);
    throw error;
  } finally {
    report.scenarios.push(scene6);
  }

  /* =============================================================== Scene 7 */
  const scene7 = {
    id: 7,
    title: "响应式、双主题与无障碍（1440×900 / 390×844 × 明暗）",
  };
  try {
    // 准备一个带关联引用的可视文档：用仍在 active 状态的已批准片段
    // （S6 归档的是 approvedSnippetId，这里固定用 nestedTargetSnippetId）。
    await openDoc(docPreviewId);
    const modalForA11y = await openSnippetPickerViaSlash(adminPage);
    await modalForA11y
      .locator(`[data-testid="snippet-picker-item-${nestedTargetSnippetId}"]`)
      .click();
    await adminPage.locator('[data-testid="snippet-mode-ref"]').click();
    await modalForA11y.getByTestId("snippet-picker-confirm").click();
    await modalForA11y.waitFor({ state: "detached" });
    await adminPage
      .locator(".tiptap .kdoc-snippet")
      .first()
      .waitFor({ timeout: 20000 });
    await saveDocument(adminPage);
    const a11yDocId = docPreviewId;

    const themes = ["pine", "midnight"];
    for (const viewport of [
      { name: "1440x900", width: 1440, height: 900 },
      { name: "390x844", width: 390, height: 844 },
    ]) {
      for (const theme of themes) {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
        });
        await context.addInitScript((themeId) => {
          // addInitScript 也会在 about:blank 上执行；那里 localStorage 访问
          // 抛 SecurityError，必须静默跳过（真实文档才写入主题偏好）。
          try {
            window.localStorage.setItem("docfabric:console-theme", themeId);
          } catch {
            /* about:blank / opaque origin */
          }
        }, theme);
        await context.addCookies([
          {
            name: adminCookie.split("=")[0],
            value: adminCookie.split("=").slice(1).join("="),
            domain: "127.0.0.1",
            path: "/",
            httpOnly: true,
          },
        ]);
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", (error) => {
          errors.push(`pageerror: ${error}`);
          report.pageErrors.push({
            scene: `responsive-${viewport.name}-${theme}`,
            kind: "pageerror",
            text: String(error),
          });
        });
        page.on("console", (message) => {
          if (message.type() !== "error") return;
          const text = message.text();
          const source = message.location()?.url ?? "";
          if (/favicon\.ico/.test(text) || /favicon\.ico/.test(source)) return;
          const consoleStatus = statusOfConsoleText(text);
          if (
            consoleStatus !== null &&
            isExpectedAbsence(consoleStatus, source)
          ) {
            expectedAbsence.push({
              scene: `responsive-${viewport.name}-${theme}`,
              status: consoleStatus,
              source,
              text,
            });
            return;
          }
          errors.push(`console: ${text}${source ? ` @ ${source}` : ""}`);
          report.pageErrors.push({
            scene: `responsive-${viewport.name}-${theme}`,
            kind: "console.error",
            text,
            source,
          });
        });
        const entry = {
          viewport: viewport.name,
          theme,
          appearance: null,
          picker: null,
          nodeBar: null,
          axe: {},
          errors,
        };

        // 编辑器 + snippetRef 操作条
        await navigate(
          page,
          `${consoleBase}/#/projects/${projectId}/spaces/${spaceId}/docs/${a11yDocId}?locale=zh-CN`,
        );
        await page.getByRole("textbox", { name: "文档正文" }).waitFor({
          timeout: 30000,
        });
        await page.waitForTimeout(500);
        entry.appearance = await page.evaluate(() =>
          document.documentElement.getAttribute("data-console-appearance"),
        );
        assert.equal(
          entry.appearance,
          theme === "midnight" ? "dark" : "light",
          `${viewport.name}/${theme}: console appearance applied`,
        );
        const nodeMetrics = await overflowMetrics(page, ".kdoc-snippet");
        entry.nodeBar = nodeMetrics;
        assert.equal(
          nodeMetrics.rootOverflowPx,
          0,
          `${viewport.name}/${theme}: SnippetRefNodeView action bar has no horizontal overflow (${JSON.stringify(nodeMetrics.offenders)})`,
        );
        assert.equal(
          nodeMetrics.documentOverflowPx,
          0,
          `${viewport.name}/${theme}: document has no horizontal overflow`,
        );
        const actionVisibility = await page.evaluate(() => {
          const node = document.querySelector(".tiptap .kdoc-snippet");
          if (!node) return null;
          const actions = [...node.querySelectorAll(".kdoc-snippet-action")];
          return {
            count: actions.length,
            visible: actions.filter((b) => b.getBoundingClientRect().width > 0)
              .length,
            rects: actions.map((b) => ({
              w: Math.round(b.getBoundingClientRect().width),
              h: Math.round(b.getBoundingClientRect().height),
            })),
          };
        });
        assert.ok(
          actionVisibility && actionVisibility.count === 2,
          `${viewport.name}/${theme}: node exposes detach + open actions`,
        );
        assert.equal(
          actionVisibility.visible,
          2,
          `${viewport.name}/${theme}: both node actions stay visible`,
        );
        entry.nodeBar.actions = actionVisibility;
        await settleAnimations(page);
        entry.axe.editor = await axeZero(
          page,
          `${viewport.name}/${theme} editor with snippetRef`,
        );
        await shot(page, `P2-T098-s7-node-${viewport.name}-${theme}`);

        // 选择器弹窗：焦点进入 → Esc 关闭 → 焦点恢复 → axe/溢出
        // 场景 7 额外覆盖斜杠（`/复用`）入口，与块 + 菜单入口同源。
        const { modal, entry: pickerEntry } =
          await openSnippetPickerViaSlashMenu(page, {
            ariaLabel: "文档正文",
            rootSelector: ".tiptap",
          });
        // axe 只在弹窗进入“可交互就绪态”后执行：加载中主按钮是 disabled
        // （WCAG 1.4.3 对 inactive 组件豁免），此时采样会产生假阳性。
        await modal
          .getByTestId("snippet-picker-confirm")
          .waitFor({ state: "visible" });
        await page.waitForFunction(
          () =>
            !document.querySelector('[data-testid="snippet-picker-confirm"]')
              ?.disabled,
          undefined,
          { timeout: 20000 },
        );
        const focusInPicker = await page.evaluate(
          () =>
            document.activeElement?.getAttribute("data-testid") ??
            document.activeElement?.tagName,
        );
        assert.equal(
          focusInPicker,
          "snippet-picker-search",
          `${viewport.name}/${theme}: focus enters the picker search field`,
        );
        await settleAnimations(page);
        const confirmState = await page.evaluate(() => {
          const btn = document.querySelector(
            '[data-testid="snippet-picker-confirm"]',
          );
          const cs = btn ? getComputedStyle(btn) : null;
          return btn
            ? {
                disabled: btn.disabled,
                opacity: cs.opacity,
                bg: cs.backgroundColor,
                color: cs.color,
                animations: document.getAnimations().map((a) => a.playState),
                selected: document
                  .querySelector(
                    '[data-testid^="snippet-picker-item-"][aria-selected="true"]',
                  )
                  ?.getAttribute("data-testid"),
              }
            : null;
        });
        entry.picker = {
          confirmState,
          entry: pickerEntry,
          focusOnOpen: focusInPicker,
          metrics: await overflowMetrics(page, '[role="dialog"]'),
          axe: await axeZero(
            page,
            `${viewport.name}/${theme} snippet picker`,
            '[role="dialog"]',
          ),
        };
        assert.equal(
          entry.picker.metrics.rootOverflowPx,
          0,
          `${viewport.name}/${theme}: picker has no horizontal overflow (${JSON.stringify(entry.picker.metrics.offenders)})`,
        );
        assert.equal(
          entry.picker.metrics.documentOverflowPx,
          0,
          `${viewport.name}/${theme}: page behind the picker has no horizontal overflow`,
        );
        await shot(page, `P2-T098-s7-picker-${viewport.name}-${theme}`);

        await page.keyboard.press("Escape");
        await modal.waitFor({ state: "detached" });
        await page.waitForTimeout(200);
        const focusAfterEscape = await page.evaluate(() => ({
          inEditor: Boolean(
            document.activeElement?.closest(".tiptap, [contenteditable]"),
          ),
          tag: document.activeElement?.tagName ?? "",
          role: document.activeElement?.getAttribute("role") ?? "",
          aria: document.activeElement?.getAttribute("aria-label") ?? "",
        }));
        entry.picker.focusAfterEscape = focusAfterEscape;
        assert.equal(
          focusAfterEscape.inEditor || focusAfterEscape.tag === "BUTTON",
          true,
          `${viewport.name}/${theme}: Esc restores focus to a real element`,
        );
        assert.deepEqual(
          errors,
          [],
          `${viewport.name}/${theme}: zero pageerror/console.error (${errors.join(" | ")})`,
        );
        entry.passed =
          entry.picker.metrics.rootOverflowPx === 0 &&
          entry.nodeBar.rootOverflowPx === 0 &&
          entry.axe.editor === 0 &&
          entry.picker.axe === 0 &&
          errors.length === 0;
        report.responsiveMatrix.push(entry);
        markPass(
          `S7 ${viewport.name}/${theme}: 0 水平溢出 + axe 0 违规 + 焦点进入/恢复 + 0 pageerror`,
          {
            appearance: entry.appearance,
            pickerAxe: entry.picker.axe,
            editorAxe: entry.axe.editor,
          },
        );
        await context.close();
      }
    }

    const allPassed = report.responsiveMatrix.every((entry) => entry.passed);
    assert.equal(allPassed, true, "every viewport×theme combination passed");
    scene7.status = "pass";
    scene7.matrixRows = report.responsiveMatrix.length;
    markPass(
      `S7 汇总：${report.responsiveMatrix.length} 组 1440×900 / 390×844 × 明暗双主题全部 0 溢出 / 0 axe / 0 pageerror`,
    );
  } catch (error) {
    scene7.status = "fail";
    scene7.error = String(error?.stack ?? error);
    throw error;
  } finally {
    report.scenarios.push(scene7);
  }

  // ---- 零契约/零后端回归：本批次红线边界核对 ----
  const guardedPaths = [
    "api/openapi.yaml",
    "packages/kdoc-schema",
    "packages/publication-schema",
    "packages/kdoc-renderer",
    "backend",
    "apps/site-renderer",
  ];
  const gitDiffNames = command("git", [
    "diff",
    "--name-only",
    "--",
    ...guardedPaths,
  ]);
  const gitStatusNames = command("git", [
    "status",
    "--porcelain",
    "--",
    ...guardedPaths,
  ]);
  assert.equal(gitDiffNames, "", "no tracked change under zero-change zones");
  assert.equal(
    gitStatusNames,
    "",
    "no untracked change under zero-change zones",
  );
  report.zeroContractGuard = {
    paths: guardedPaths,
    workingTreeClean: true,
  };
  markPass(
    "零后端 / 零契约 / 零 kdoc-renderer：受保护路径 git diff 与 status 全为空",
  );

  report.generatedAt = new Date().toISOString();
  report.baseline = command("git", ["rev-parse", "HEAD"]);
  report.expectedAbsenceReads = {
    patterns: EXPECTED_ABSENCE_READS.map((p) => String(p)),
    occurrences: expectedAbsence,
  };
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(
    `\n${checks.length} checks passed, ${report.unverified.length} unverified, report written to ${reportPath}`,
  );
} catch (error) {
  report.generatedAt = new Date().toISOString();
  report.error = String(error?.stack ?? error);
  for (const scenario of report.scenarios) {
    if (!scenario.status) scenario.status = "started";
  }
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.error(error);
  process.exitCode = 1;
} finally {
  try {
    if (browser) await browser.close();
  } catch {}
  for (const server of servers) {
    await new Promise((resolve) => server.close(resolve));
  }
  for (const state of children.reverse()) await stopProcess(state);
  spawnSync("docker", ["rm", "--force", "--volumes", storageContainer], {
    stdio: "ignore",
  });
  spawnSync("docker", ["rm", "--force", "--volumes", container], {
    stdio: "ignore",
  });
}
