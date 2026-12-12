import { createCoreClient, type components } from "@docfabric/core-client";
import { randomId } from "../utils/randomId.ts";
import type { Tagged } from "./editorService.ts";
import { apiFetch, DEFAULT_API_BASE_URL } from "./http.ts";
import {
  siteEntryAddress,
  type Site,
  type SiteDraft,
  type SiteNavigationNode,
} from "./siteService.ts";

type Schemas = components["schemas"];

export type SiteDistributionSettings = Schemas["SiteDistributionSettings"];
export type ReplaceSiteDistributionSettings =
  Schemas["ReplaceSiteDistributionSettings"];
export type SiteRedirectStatusCode = Schemas["SiteRedirectStatusCode"];
export type SiteRedirect = Schemas["SiteRedirect"];
export type SiteRedirectList = Schemas["SiteRedirectList"];
export type CreateSiteRedirect = Schemas["CreateSiteRedirect"];
export type UpdateSiteRedirect = Schemas["UpdateSiteRedirect"];

export type DistributionProblem = Schemas["Problem"] &
  Partial<Pick<Schemas["InvalidProblem"], "errors">>;

export const DEFAULT_LLMS_FULL_MAX_BYTES = 2_097_152; // 2 MiB
export const MIN_LLMS_FULL_MAX_BYTES = 65_536; // 64 KiB
export const MAX_LLMS_FULL_MAX_BYTES = 10_485_760; // 10 MiB
export const MAX_ROBOTS_EXTRA_RULES_LENGTH = 4000;
export const MAX_SITE_REDIRECTS_PER_SITE = 500;
export const MAX_REDIRECT_SOURCE_LENGTH = 512;
export const MAX_REDIRECT_TARGET_LENGTH = 1024;
export const MAX_REDIRECT_NOTE_LENGTH = 200;

export const SITE_REDIRECT_STATUS_CODES: readonly SiteRedirectStatusCode[] = [
  301, 302, 307, 308,
];

const RESERVED_REDIRECT_EXACT_PATHS = new Set([
  "/",
  "/search",
  "/search-index.json",
  "/robots.txt",
  "/sitemap.xml",
  "/llms.txt",
  "/llms-full.txt",
]);

const RESERVED_REDIRECT_PREFIXES = [
  "/_auth",
  "/_gateway",
  "/_pub",
  "/_internal",
  "/_healthz",
  "/_docfabric",
  "/_mcp",
  "/.well-known",
];

const ROBOTS_CRAWL_DELAY_PATTERN = /^[0-9]+(\.[0-9]+)?$/;

export function isStrongDistributionETag(
  value: string | null,
): value is string {
  return Boolean(value && /^"[^"]*"$/.test(value));
}

export function describeSiteDistributionProblem(
  status: number,
  code?: string,
  pointer?: string,
): string {
  switch (code) {
    case "FORBIDDEN":
      return "只有项目管理员或当前站点负责人可以修改分发设置或路径重定向（403）。";
    case "UNAUTHENTICATED":
      return "登录已失效，请重新登录（401）。";
    case "NOT_FOUND":
      return "站点或重定向规则不存在或不可见（404）。";
    case "ARCHIVED":
      return "项目或站点已归档：分发设置与路径重定向写入已冻结（409）。";
    case "SITE_REDIRECT_CONFLICT":
      return "该源路径已存在重定向规则，请更换源路径或直接编辑既有规则。";
    case "SITE_REDIRECT_CYCLE":
      return "重定向目标路径会形成环路（闭环），请调整目标路径。";
    case "SITE_REDIRECT_LIMIT_EXCEEDED":
      return `当前站点的路径重定向规则已达到 ${MAX_SITE_REDIRECTS_PER_SITE} 条上限。`;
    case "IDEMPOTENCY_KEY_REUSED":
      return "创建请求的幂等键已被其他请求使用，请重新提交。";
    case "IDEMPOTENCY_IN_PROGRESS":
      return "相同创建请求仍在处理中，请稍后刷新。";
    case "RESOURCE_CONFLICT":
      return "服务器配置已变化。本地输入已保留，请核对后重新加载或再次保存。";
    case "PRECONDITION_REQUIRED":
      return "缺少版本前置条件（If-Match），请重新加载后再试。";
    case "VALIDATION_FAILED":
      if (pointer === "/robotsDisallowAll") {
        return "全站禁收开关值不合法。";
      }
      if (pointer === "/robotsExtraRules") {
        return "robots.txt 追加规则不合法：最多 4000 字符，仅允许 # 注释、User-agent:、Allow:、Disallow:、Crawl-delay:（数字），禁止 Sitemap:。";
      }
      if (pointer === "/llmsTxtEnabled") {
        return "/llms.txt 开关值不合法。";
      }
      if (pointer === "/llmsFullTxtEnabled") {
        return "/llms-full.txt 开关值不合法。";
      }
      if (pointer === "/llmsFullMaxBytes") {
        return `/llms-full.txt 上限须在 ${MIN_LLMS_FULL_MAX_BYTES} 到 ${MAX_LLMS_FULL_MAX_BYTES} 字节（64 KiB – 10 MiB）之间。`;
      }
      if (pointer === "/markdownEndpointsEnabled") {
        return "Markdown 端点开关值不合法。";
      }
      if (pointer === "/mcpEnabled") {
        return "读者侧只读 MCP 开关值不合法。";
      }
      if (pointer === "/sourcePath") {
        return "源路径不合法：须以 / 开头、不含 // / .. / ? / # / \\、不占用保留路径或 *.md。";
      }
      if (pointer === "/targetPath") {
        return "目标路径不合法：须为站内 / 路径或合法 http(s):// 地址，且不能与源路径相同。";
      }
      if (pointer === "/statusCode") {
        return "重定向状态码只能为 301、302、307 或 308。";
      }
      if (pointer === "/note") {
        return `备注最多 ${MAX_REDIRECT_NOTE_LENGTH} 个字符。`;
      }
      return "输入校验失败，请检查高亮字段。";
    default:
      break;
  }

  switch (status) {
    case 401:
      return "登录已失效，请重新登录（401）。";
    case 403:
      return "当前账号无权执行此操作（403）。";
    case 404:
      return "站点或重定向规则不存在或不可见（404）。";
    case 409:
      return "操作冲突或项目已归档，请刷新后重试（409）。";
    case 412:
      return "服务器配置已变化。本地输入已保留，请核对后重新加载或再次保存。";
    case 422:
      return "输入未通过服务器校验，请检查标出的字段。";
    case 428:
      return "缺少版本前置条件（If-Match），请重新加载后再试。";
    default:
      return `请求失败（HTTP ${status}）。`;
  }
}

export class SiteDistributionError extends Error {
  readonly status: number;
  readonly problem: DistributionProblem | undefined;

  constructor(status: number, problem: DistributionProblem | undefined) {
    super(
      describeSiteDistributionProblem(
        status,
        problem?.code,
        problem?.errors?.[0]?.pointer,
      ),
    );
    this.name = "SiteDistributionError";
    this.status = status;
    this.problem = problem;
  }

  get code(): string | undefined {
    return this.problem?.code;
  }

  get errors(): Schemas["InputIssue"][] {
    return this.problem?.errors ?? [];
  }
}

export interface SiteRedirectDraft {
  sourcePath: string;
  targetPath: string;
  statusCode: SiteRedirectStatusCode;
  note: string;
}

export type SiteRedirectFieldErrors = Partial<
  Record<keyof SiteRedirectDraft, string>
>;

export type SiteDistributionFieldErrors = Partial<
  Record<keyof ReplaceSiteDistributionSettings, string>
>;

export function redirectFieldErrorsFromProblem(
  problem: DistributionProblem | undefined,
): SiteRedirectFieldErrors {
  const fields: SiteRedirectFieldErrors = {};
  if (problem?.code === "SITE_REDIRECT_CONFLICT") {
    fields.sourcePath = describeSiteDistributionProblem(
      409,
      "SITE_REDIRECT_CONFLICT",
      "/sourcePath",
    );
  }
  if (problem?.code === "SITE_REDIRECT_CYCLE") {
    fields.targetPath = describeSiteDistributionProblem(
      422,
      "SITE_REDIRECT_CYCLE",
      "/targetPath",
    );
  }
  for (const issue of problem?.errors ?? []) {
    const pointer = issue?.pointer ?? "";
    const msg = describeSiteDistributionProblem(
      problem?.status ?? 422,
      problem?.code,
      pointer,
    );
    if (pointer === "/sourcePath") fields.sourcePath = msg;
    else if (pointer === "/targetPath") fields.targetPath = msg;
    else if (pointer === "/statusCode") fields.statusCode = msg;
    else if (pointer === "/note") fields.note = msg;
  }
  return fields;
}

export function distributionFieldErrorsFromProblem(
  problem: DistributionProblem | undefined,
): SiteDistributionFieldErrors {
  const fields: SiteDistributionFieldErrors = {};
  for (const issue of problem?.errors ?? []) {
    const pointer = issue?.pointer ?? "";
    const msg = describeSiteDistributionProblem(
      problem?.status ?? 422,
      problem?.code,
      pointer,
    );
    if (pointer === "/robotsDisallowAll") fields.robotsDisallowAll = msg;
    else if (pointer === "/robotsExtraRules") fields.robotsExtraRules = msg;
    else if (pointer === "/llmsTxtEnabled") fields.llmsTxtEnabled = msg;
    else if (pointer === "/llmsFullTxtEnabled") fields.llmsFullTxtEnabled = msg;
    else if (pointer === "/llmsFullMaxBytes") fields.llmsFullMaxBytes = msg;
    else if (pointer === "/markdownEndpointsEnabled")
      fields.markdownEndpointsEnabled = msg;
    else if (pointer === "/mcpEnabled") fields.mcpEnabled = msg;
  }
  return fields;
}

/* ------------------------------------------------------------------------- */
/* Client validation & formatting helpers                                     */
/* ------------------------------------------------------------------------- */

export interface RobotsExtraRulesValidation {
  valid: boolean;
  normalized: string;
  hasSitemapDirective: boolean;
  error: string | null;
}

export function validateRobotsExtraRules(
  raw: string,
): RobotsExtraRulesValidation {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if ([...normalized].length > MAX_ROBOTS_EXTRA_RULES_LENGTH) {
    return {
      valid: false,
      normalized,
      hasSitemapDirective: false,
      error: `robots.txt 追加规则最多 ${MAX_ROBOTS_EXTRA_RULES_LENGTH} 个字符。`,
    };
  }
  for (const ch of normalized) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code < 0x20 && ch !== "\n" && ch !== "\t") || code === 0x7f) {
      return {
        valid: false,
        normalized,
        hasSitemapDirective: false,
        error: "robots.txt 追加规则不能包含控制字符。",
      };
    }
  }
  const lines = normalized.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) {
      return {
        valid: false,
        normalized,
        hasSitemapDirective: false,
        error: `第 ${i + 1} 行格式无效：请使用 指令: 值 或 # 注释。`,
      };
    }
    const directive = line.slice(0, colon).trim().toLowerCase();
    let value = line.slice(colon + 1).trim();
    const hash = value.indexOf("#");
    if (hash >= 0) {
      value = value.slice(0, hash).trim();
    }
    if (directive === "sitemap") {
      return {
        valid: false,
        normalized,
        hasSitemapDirective: true,
        error: "禁止填写 Sitemap: 行；站点会自动生成规范 Sitemap 地址。",
      };
    }
    if (directive === "user-agent") {
      if (!value) {
        return {
          valid: false,
          normalized,
          hasSitemapDirective: false,
          error: `第 ${i + 1} 行 User-agent: 不能为空。`,
        };
      }
    } else if (directive === "allow" || directive === "disallow") {
      // Allow: / Disallow: allow empty values
    } else if (directive === "crawl-delay") {
      if (!ROBOTS_CRAWL_DELAY_PATTERN.test(value)) {
        return {
          valid: false,
          normalized,
          hasSitemapDirective: false,
          error: `第 ${i + 1} 行 Crawl-delay: 须为非负数字（例如 2 或 0.5）。`,
        };
      }
    } else {
      return {
        valid: false,
        normalized,
        hasSitemapDirective: false,
        error: `第 ${i + 1} 行指令不受支持；仅允许 User-agent:、Allow:、Disallow:、Crawl-delay: 与 # 注释。`,
      };
    }
  }
  return {
    valid: true,
    normalized,
    hasSitemapDirective: false,
    error: null,
  };
}

export function validateLlmsFullMaxBytes(value: number): string | null {
  if (
    !Number.isInteger(value) ||
    value < MIN_LLMS_FULL_MAX_BYTES ||
    value > MAX_LLMS_FULL_MAX_BYTES
  ) {
    return `请输入 ${MIN_LLMS_FULL_MAX_BYTES.toLocaleString("en-US")} 到 ${MAX_LLMS_FULL_MAX_BYTES.toLocaleString("en-US")} 之间的整数（64 KiB – 10 MiB）。`;
  }
  return null;
}

export function formatBytesLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024) {
    const mib = bytes / (1024 * 1024);
    const formatted = Number.isInteger(mib) ? String(mib) : mib.toFixed(2);
    return `${formatted} MiB（${Math.round(bytes / 1024).toLocaleString("en-US")} KiB）`;
  }
  const kib = bytes / 1024;
  return `${Number.isInteger(kib) ? String(kib) : kib.toFixed(1)} KiB`;
}

function hasControlOrSpace(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

function hasReservedRedirectPrefix(lowerPath: string): boolean {
  return RESERVED_REDIRECT_PREFIXES.some(
    (prefix) => lowerPath === prefix || lowerPath.startsWith(`${prefix}/`),
  );
}

export function normalizeRedirectSourcePath(
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  let p = raw.trim();
  if (!p) return { ok: false, error: "请输入源路径（例如 /docs/old）。" };
  if (!p.startsWith("/")) {
    return { ok: false, error: "源路径必须以 / 开头（不含域名与挂载前缀）。" };
  }
  if (hasControlOrSpace(p)) {
    return { ok: false, error: "源路径不能包含空格或控制字符。" };
  }
  if (/[?#\\]/.test(p) || p.includes("//") || p.includes("..")) {
    return {
      ok: false,
      error: "源路径不能包含 ?、#、\\、连续斜杠 // 或 ..。",
    };
  }
  if (p.length > 1 && p.endsWith("/")) {
    p = p.slice(0, -1);
  }
  const len = [...p].length;
  if (len < 2 || len > MAX_REDIRECT_SOURCE_LENGTH) {
    return {
      ok: false,
      error: `源路径长度须为 2–${MAX_REDIRECT_SOURCE_LENGTH} 个字符，且不能为根路径 /。`,
    };
  }
  for (const seg of p.slice(1).split("/")) {
    if (!seg || seg === "." || seg === "..") {
      return { ok: false, error: "源路径包含无效路径段。" };
    }
  }
  const lower = p.toLowerCase();
  if (
    RESERVED_REDIRECT_EXACT_PATHS.has(lower) ||
    lower.endsWith(".md") ||
    hasReservedRedirectPrefix(lower)
  ) {
    return {
      ok: false,
      error:
        "源路径不能占用保留端点（/、/search、/robots.txt、/sitemap.xml、/llms.txt、/llms-full.txt、*.md 或 /_auth 等系统前缀）。",
    };
  }
  return { ok: true, value: p };
}

export function normalizeRedirectTargetPath(
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const t = raw.trim();
  if (!t) {
    return {
      ok: false,
      error: "请输入目标路径（站内 / 路径或 http(s):// 地址）。",
    };
  }
  if ([...t].length > MAX_REDIRECT_TARGET_LENGTH) {
    return {
      ok: false,
      error: `目标路径最多 ${MAX_REDIRECT_TARGET_LENGTH} 个字符。`,
    };
  }
  if (hasControlOrSpace(t)) {
    return { ok: false, error: "目标路径不能包含空格或控制字符。" };
  }
  if (t.startsWith("//")) {
    return { ok: false, error: "目标路径不能以 // 开头。" };
  }
  if (t.startsWith("/")) {
    let pathPart = t;
    let suffix = "";
    const qIdx = t.indexOf("?");
    const hIdx = t.indexOf("#");
    const splitIdx =
      qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : Math.max(qIdx, hIdx);
    if (splitIdx >= 0) {
      pathPart = t.slice(0, splitIdx);
      suffix = t.slice(splitIdx);
    }
    if (
      pathPart.includes("\\") ||
      pathPart.includes("//") ||
      pathPart.includes("..")
    ) {
      return {
        ok: false,
        error: "站内目标路径不能包含 \\、连续斜杠 // 或 ..。",
      };
    }
    if (pathPart.length > 1 && pathPart.endsWith("/")) {
      pathPart = pathPart.slice(0, -1);
    }
    if (pathPart !== "/") {
      for (const seg of pathPart.slice(1).split("/")) {
        if (!seg || seg === "." || seg === "..") {
          return { ok: false, error: "站内目标路径包含无效路径段。" };
        }
      }
    }
    const joined = `${pathPart}${suffix}`;
    if ([...joined].length > MAX_REDIRECT_TARGET_LENGTH) {
      return {
        ok: false,
        error: `目标路径最多 ${MAX_REDIRECT_TARGET_LENGTH} 个字符。`,
      };
    }
    return { ok: true, value: joined };
  }

  const lower = t.toLowerCase();
  if (!lower.startsWith("http://") && !lower.startsWith("https://")) {
    return {
      ok: false,
      error: "目标路径仅支持站内 /... 路径或 http://、https:// 绝对地址。",
    };
  }
  const qIdx = t.indexOf("?");
  const hIdx = t.indexOf("#");
  const splitIdx =
    qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : Math.max(qIdx, hIdx);
  const authorityAndPath = splitIdx >= 0 ? t.slice(0, splitIdx) : t;
  if (authorityAndPath.includes("\\")) {
    return { ok: false, error: "目标地址不能包含反斜杠 \\。" };
  }
  try {
    const parsed = new URL(t);
    if (!parsed.host || !parsed.hostname) {
      return { ok: false, error: "请输入包含有效域名的绝对 URL。" };
    }
    const scheme = parsed.protocol.toLowerCase();
    if (scheme !== "http:" && scheme !== "https:") {
      return { ok: false, error: "仅支持 http:// 或 https:// 协议。" };
    }
  } catch {
    return { ok: false, error: "请输入合法的 http:// 或 https:// 绝对 URL。" };
  }
  return { ok: true, value: t };
}

export function extractInSiteRedirectTarget(target: string): string | null {
  if (!target.startsWith("/")) return null;
  const qIdx = target.indexOf("?");
  const hIdx = target.indexOf("#");
  const splitIdx =
    qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : Math.max(qIdx, hIdx);
  let pathOnly = splitIdx >= 0 ? target.slice(0, splitIdx) : target;
  if (pathOnly.length > 1 && pathOnly.endsWith("/")) {
    pathOnly = pathOnly.slice(0, -1);
  }
  return pathOnly;
}

export function detectRedirectCycle(
  sourcePath: string,
  targetPath: string,
  edges: ReadonlyMap<string, string>,
): boolean {
  const visited = new Set<string>();
  let cur = targetPath;
  for (let hop = 0; hop <= MAX_SITE_REDIRECTS_PER_SITE; hop += 1) {
    const nextSource = extractInSiteRedirectTarget(cur);
    if (!nextSource) return false;
    if (nextSource === sourcePath || visited.has(nextSource)) return true;
    visited.add(nextSource);
    const nextTarget = edges.get(nextSource);
    if (!nextTarget) return false;
    cur = nextTarget;
  }
  return true;
}

export function validateRedirectDraft(
  draft: SiteRedirectDraft,
): SiteRedirectFieldErrors {
  const errors: SiteRedirectFieldErrors = {};
  const src = normalizeRedirectSourcePath(draft.sourcePath);
  if (!src.ok) errors.sourcePath = src.error;

  const tgt = normalizeRedirectTargetPath(draft.targetPath);
  if (!tgt.ok) errors.targetPath = tgt.error;

  if (src.ok && tgt.ok) {
    const targetInner = extractInSiteRedirectTarget(tgt.value);
    if (tgt.value === src.value || targetInner === src.value) {
      errors.targetPath = "目标路径不能指向源路径自身。";
    }
  }

  if (!SITE_REDIRECT_STATUS_CODES.includes(draft.statusCode)) {
    errors.statusCode = "请选择 301、302、307 或 308。";
  }

  if ([...draft.note].length > MAX_REDIRECT_NOTE_LENGTH) {
    errors.note = `备注最多 ${MAX_REDIRECT_NOTE_LENGTH} 个字符。`;
  }
  return errors;
}

/* ------------------------------------------------------------------------- */
/* Static redirect export formatters (Cloudflare _redirects & Nginx)          */
/* ------------------------------------------------------------------------- */

export function normalizeMountPrefix(mountPrefix = ""): string {
  const trimmed = mountPrefix.trim().replace(/\/+$/, "");
  if (!trimmed || trimmed === "/") return "";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export function withMountPrefix(
  mountPrefix: string,
  innerPath: string,
): string {
  const prefix = normalizeMountPrefix(mountPrefix);
  const path = innerPath.startsWith("/") ? innerPath : `/${innerPath}`;
  if (!prefix) return path;
  return path === "/" ? `${prefix}/` : `${prefix}${path}`;
}

export function formatCloudflareRedirects(
  redirects: readonly Pick<
    SiteRedirect,
    "sourcePath" | "targetPath" | "statusCode"
  >[],
  mountPrefix = "",
): string {
  if (redirects.length === 0) {
    return "# DocFabric static redirects (none configured)\n";
  }
  const lines = redirects.map((rule) => {
    const source = withMountPrefix(mountPrefix, rule.sourcePath);
    const target = rule.targetPath.startsWith("/")
      ? withMountPrefix(mountPrefix, rule.targetPath)
      : rule.targetPath;
    return `${source} ${target} ${rule.statusCode}`;
  });
  return `${lines.join("\n")}\n`;
}

export function formatNginxRedirects(
  redirects: readonly Pick<
    SiteRedirect,
    "sourcePath" | "targetPath" | "statusCode"
  >[],
  mountPrefix = "",
): string {
  if (redirects.length === 0) {
    return "# DocFabric nginx redirects (none configured)\n";
  }
  const lines = redirects.map((rule) => {
    const source = withMountPrefix(mountPrefix, rule.sourcePath);
    const target = rule.targetPath.startsWith("/")
      ? withMountPrefix(mountPrefix, rule.targetPath)
      : rule.targetPath;
    return `location = ${source} { return ${rule.statusCode} ${target}; }`;
  });
  return `${lines.join("\n")}\n`;
}

/* ------------------------------------------------------------------------- */
/* Navigation slug-change -> 301 redirect candidate diffing                   */
/* ------------------------------------------------------------------------- */

export interface NavigationSlugChangeCandidate {
  nodeId: string;
  label: string;
  documentId: string | null;
  oldRoute: string;
  newRoute: string;
  /** Enabled site locale prefix used by the public reader route, when known. */
  locale?: string;
  selected: boolean;
}

function flattenPageNodes(nodes: readonly SiteNavigationNode[]): {
  node: SiteNavigationNode;
}[] {
  const out: { node: SiteNavigationNode }[] = [];
  for (const node of nodes) {
    if (node.kind === "page") {
      out.push({ node });
    }
    if (node.kind !== "subtree" && node.children?.length) {
      out.push(...flattenPageNodes(node.children));
    }
  }
  return out;
}

function normalizeNavRoute(route: string): string {
  const trimmed = route.trim();
  if (trimmed.length > 1 && trimmed.endsWith("/")) {
    return trimmed.slice(0, -1);
  }
  return trimmed;
}

export function detectNavigationSlugChanges(
  beforeNodes: readonly SiteNavigationNode[],
  afterNodes: readonly SiteNavigationNode[],
  existingRedirects: readonly Pick<SiteRedirect, "sourcePath">[],
  enabledLocales: readonly string[] = [],
): NavigationSlugChangeCandidate[] {
  const beforePages = flattenPageNodes(beforeNodes);
  const afterPages = flattenPageNodes(afterNodes);

  const beforeByNodeId = new Map<string, SiteNavigationNode>();
  const beforeByDocId = new Map<string, SiteNavigationNode[]>();
  for (const { node } of beforePages) {
    beforeByNodeId.set(node.nodeId, node);
    if (node.documentId) {
      const list = beforeByDocId.get(node.documentId) ?? [];
      list.push(node);
      beforeByDocId.set(node.documentId, list);
    }
  }

  const afterNodeIds = new Set(afterPages.map(({ node }) => node.nodeId));
  const existingSources = new Set(
    existingRedirects.map((item) => item.sourcePath),
  );
  const seenOldRoutes = new Set<string>();
  const candidates: NavigationSlugChangeCandidate[] = [];

  for (const { node: afterNode } of afterPages) {
    let beforeNode = beforeByNodeId.get(afterNode.nodeId);
    if (!beforeNode && afterNode.documentId) {
      const docMatches = (beforeByDocId.get(afterNode.documentId) ?? []).filter(
        (candidate) => !afterNodeIds.has(candidate.nodeId),
      );
      if (docMatches.length === 1) {
        beforeNode = docMatches[0];
      }
    }
    if (!beforeNode) continue;

    const oldRoute = normalizeNavRoute(beforeNode.route);
    const newRoute = normalizeNavRoute(afterNode.route);
    if (!oldRoute || !newRoute || oldRoute === newRoute) continue;

    // The reader manifest prefixes every page route with its target Locale
    // (`/{locale}{navRoute}`), so a real 301 must be emitted per enabled
    // locale. Without locales the historical locale-less diff is kept for
    // fixture/back-compat callers.
    const routePairs = (enabledLocales.length > 0 ? enabledLocales : [""]).map(
      (locale) => ({
        locale,
        oldRoute: locale ? `/${locale}${oldRoute}` : oldRoute,
        newRoute: locale ? `/${locale}${newRoute}` : newRoute,
      }),
    );

    for (const pair of routePairs) {
      if (
        existingSources.has(pair.oldRoute) ||
        seenOldRoutes.has(pair.oldRoute)
      ) {
        continue;
      }
      const validSource = normalizeRedirectSourcePath(pair.oldRoute);
      if (!validSource.ok) continue;
      const validTarget = normalizeRedirectTargetPath(pair.newRoute);
      if (!validTarget.ok) continue;
      seenOldRoutes.add(validSource.value);
      candidates.push({
        nodeId: afterNode.nodeId,
        label: afterNode.label,
        documentId: afterNode.documentId ?? null,
        oldRoute: validSource.value,
        newRoute: validTarget.value,
        ...(pair.locale ? { locale: pair.locale } : {}),
        selected: true,
      });
    }
  }

  return candidates;
}

/* ------------------------------------------------------------------------- */
/* Reader MCP endpoint & client config helpers (P3-T054 / ADR-069 §D6)       */
/* ------------------------------------------------------------------------- */

export interface ReaderMcpEndpointResolution {
  url: string | null;
  unavailableReason:
    "deactivated" | "unactivated" | "missing_entrypoint" | null;
  sourceLabel: "主入口" | "平台托管入口" | null;
}

/**
 * Resolves the reader-side stateless MCP endpoint (`https://<host><mountPrefix>/_mcp`)
 * from the site's authoritative `primaryEntrypoint ?? defaultEntrypoint` address
 * (only when the site has an active online publication and is not deactivated).
 */
export function resolveReaderMcpEndpoint(
  site?: Pick<
    Site,
    | "servingState"
    | "currentPublicationId"
    | "primaryEntrypoint"
    | "defaultEntrypoint"
  > | null,
  entrypointUrl?: string | null,
): ReaderMcpEndpointResolution {
  if (site) {
    if (site.servingState === "deactivated") {
      return {
        url: null,
        unavailableReason: "deactivated",
        sourceLabel: null,
      };
    }
    if (!site.currentPublicationId) {
      return {
        url: null,
        unavailableReason: "unactivated",
        sourceLabel: null,
      };
    }
    const primary = site.primaryEntrypoint?.url?.trim() ?? "";
    const fallback = site.defaultEntrypoint?.url?.trim() ?? "";
    const raw = primary || fallback || siteEntryAddress(site);
    if (!raw) {
      return {
        url: null,
        unavailableReason: "missing_entrypoint",
        sourceLabel: null,
      };
    }
    return {
      url: `${raw.replace(/\/+$/, "")}/_mcp`,
      unavailableReason: null,
      sourceLabel: primary ? "主入口" : "平台托管入口",
    };
  }

  const normalized = entrypointUrl?.trim().replace(/\/+$/, "") ?? "";
  if (!normalized) {
    return {
      url: null,
      unavailableReason: "missing_entrypoint",
      sourceLabel: null,
    };
  }
  return {
    url: `${normalized}/_mcp`,
    unavailableReason: null,
    sourceLabel: "主入口",
  };
}

/**
 * Builds standard `mcpServers` JSON config for the reader-side `/_mcp` endpoint.
 * Restricted sites include an `Authorization: Bearer <YOUR_API_TOKEN>` placeholder;
 * public sites omit credentials.
 */
export function buildReaderMcpClientConfigJson(
  endpointUrl: string,
  accessMode: SiteDraft["accessMode"],
): string {
  const serverConfig =
    accessMode === "restricted"
      ? {
          url: endpointUrl,
          headers: {
            Authorization: "Bearer <YOUR_API_TOKEN>",
          },
        }
      : {
          url: endpointUrl,
        };
  return JSON.stringify(
    {
      mcpServers: {
        "docfabric-reader": serverConfig,
      },
    },
    null,
    2,
  );
}

/* ------------------------------------------------------------------------- */
/* Service interface + Http implementation                                    */
/* ------------------------------------------------------------------------- */

export interface SiteDistributionService {
  readonly demo: boolean;
  getSiteDistributionSettings(
    siteId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteDistributionSettings>>;
  replaceSiteDistributionSettings(
    siteId: string,
    input: ReplaceSiteDistributionSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteDistributionSettings>>;
  listSiteRedirects(
    siteId: string,
    options?: {
      q?: string;
      cursor?: string;
      limit?: number;
      signal?: AbortSignal;
    },
  ): Promise<SiteRedirectList>;
  listAllSiteRedirects(
    siteId: string,
    options?: { q?: string; signal?: AbortSignal },
  ): Promise<SiteRedirect[]>;
  createSiteRedirect(
    siteId: string,
    input: CreateSiteRedirect,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteRedirect>>;
  updateSiteRedirect(
    siteId: string,
    redirectId: string,
    input: UpdateSiteRedirect,
    etag: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteRedirect>>;
  deleteSiteRedirect(
    siteId: string,
    redirectId: string,
    etag: string,
    signal?: AbortSignal,
  ): Promise<void>;
}

type CoreClient = ReturnType<typeof createCoreClient>;

const DISTRIBUTION_SETTINGS_ROUTE = "/sites/{siteId}/distribution-settings";
const REDIRECTS_COLLECTION_ROUTE = "/sites/{siteId}/redirects";
const REDIRECT_ITEM_ROUTE = "/sites/{siteId}/redirects/{redirectId}";

function parseProblem(error: unknown): DistributionProblem | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = error as { code?: unknown };
  return typeof candidate.code === "string"
    ? (error as DistributionProblem)
    : undefined;
}

export class HttpSiteDistributionService implements SiteDistributionService {
  readonly demo = false;
  private readonly client: CoreClient;

  constructor(baseUrl = DEFAULT_API_BASE_URL) {
    this.client = createCoreClient({
      baseUrl,
      fetch: (request) => apiFetch(request),
    });
  }

  async getSiteDistributionSettings(
    siteId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteDistributionSettings>> {
    const { data, error, response } = await this.client.GET(
      DISTRIBUTION_SETTINGS_ROUTE,
      { params: { path: { siteId } }, signal },
    );
    if (!response.ok) {
      throw new SiteDistributionError(response.status, parseProblem(error));
    }
    const etag = response.headers.get("ETag");
    if (!data || data.siteId !== siteId || !isStrongDistributionETag(etag)) {
      throw new Error("Invalid SiteDistributionSettings response");
    }
    return { value: data, etag };
  }

  async replaceSiteDistributionSettings(
    siteId: string,
    input: ReplaceSiteDistributionSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteDistributionSettings>> {
    const { data, error, response } = await this.client.PUT(
      DISTRIBUTION_SETTINGS_ROUTE,
      {
        params: {
          path: { siteId },
          header: { "If-Match": etag },
        },
        body: input,
        signal,
      },
    );
    if (!response.ok) {
      throw new SiteDistributionError(response.status, parseProblem(error));
    }
    const nextEtag = response.headers.get("ETag");
    if (
      !data ||
      data.siteId !== siteId ||
      !isStrongDistributionETag(nextEtag)
    ) {
      throw new Error("Invalid replaceSiteDistributionSettings response");
    }
    return { value: data, etag: nextEtag };
  }

  async listSiteRedirects(
    siteId: string,
    options: {
      q?: string;
      cursor?: string;
      limit?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<SiteRedirectList> {
    const query: { q?: string; cursor?: string; limit?: number } = {};
    if (options.q?.trim()) query.q = options.q.trim();
    if (options.cursor) query.cursor = options.cursor;
    if (options.limit !== undefined) query.limit = options.limit;

    const { data, error, response } = await this.client.GET(
      REDIRECTS_COLLECTION_ROUTE,
      {
        params: {
          path: { siteId },
          ...(Object.keys(query).length > 0 ? { query } : {}),
        },
        signal: options.signal,
      },
    );
    if (!response.ok) {
      throw new SiteDistributionError(response.status, parseProblem(error));
    }
    if (!data || data.siteId !== siteId || !Array.isArray(data.items)) {
      throw new Error("Invalid SiteRedirectList response");
    }
    return data;
  }

  async listAllSiteRedirects(
    siteId: string,
    options: { q?: string; signal?: AbortSignal } = {},
  ): Promise<SiteRedirect[]> {
    const all: SiteRedirect[] = [];
    let cursor: string | undefined = undefined;
    do {
      options.signal?.throwIfAborted();
      const page = await this.listSiteRedirects(siteId, {
        q: options.q,
        cursor,
        limit: 100,
        signal: options.signal,
      });
      all.push(...page.items);
      if (page.nextCursor === cursor) break;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return all;
  }

  async createSiteRedirect(
    siteId: string,
    input: CreateSiteRedirect,
    idempotencyKey = randomId(),
    signal?: AbortSignal,
  ): Promise<Tagged<SiteRedirect>> {
    const { data, error, response } = await this.client.POST(
      REDIRECTS_COLLECTION_ROUTE,
      {
        params: {
          path: { siteId },
          header: { "Idempotency-Key": idempotencyKey },
        },
        body: input,
        signal,
      },
    );
    if (!response.ok) {
      throw new SiteDistributionError(response.status, parseProblem(error));
    }
    const headerEtag = response.headers.get("ETag");
    const etag = isStrongDistributionETag(headerEtag)
      ? headerEtag
      : isStrongDistributionETag(data?.etag ?? null)
        ? data!.etag
        : null;
    if (!data || data.siteId !== siteId || !etag) {
      throw new Error("Invalid createSiteRedirect response");
    }
    return { value: data, etag };
  }

  async updateSiteRedirect(
    siteId: string,
    redirectId: string,
    input: UpdateSiteRedirect,
    etag: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteRedirect>> {
    const { data, error, response } = await this.client.PATCH(
      REDIRECT_ITEM_ROUTE,
      {
        params: {
          path: { siteId, redirectId },
          header: { "If-Match": etag },
        },
        body: input,
        signal,
      },
    );
    if (!response.ok) {
      throw new SiteDistributionError(response.status, parseProblem(error));
    }
    const headerEtag = response.headers.get("ETag");
    const nextEtag = isStrongDistributionETag(headerEtag)
      ? headerEtag
      : isStrongDistributionETag(data?.etag ?? null)
        ? data!.etag
        : null;
    if (
      !data ||
      data.siteId !== siteId ||
      data.redirectId !== redirectId ||
      !nextEtag
    ) {
      throw new Error("Invalid updateSiteRedirect response");
    }
    return { value: data, etag: nextEtag };
  }

  async deleteSiteRedirect(
    siteId: string,
    redirectId: string,
    etag: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const { error, response } = await this.client.DELETE(REDIRECT_ITEM_ROUTE, {
      params: {
        path: { siteId, redirectId },
        header: { "If-Match": etag },
      },
      signal,
    });
    if (!response.ok) {
      throw new SiteDistributionError(response.status, parseProblem(error));
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Offline ?demo=fixture state machine                                        */
/* ------------------------------------------------------------------------- */

export interface FixtureSiteDistributionOptions {
  siteId?: string;
  strictSiteId?: boolean;
  projectId?: string;
  readOnly?: boolean;
  archived?: boolean;
  settings?: Partial<SiteDistributionSettings>;
  redirects?: SiteRedirect[];
}

interface FixtureSiteBucket {
  settings: SiteDistributionSettings;
  settingsVersion: number;
  redirects: Map<string, SiteRedirect>;
  redirectVersion: Map<string, number>;
  idempotency: Map<string, { fingerprint: string; value: SiteRedirect }>;
  seq: number;
}

function defaultFixtureSettings(
  siteId: string,
  projectId: string,
  overrides?: Partial<SiteDistributionSettings>,
): SiteDistributionSettings {
  return {
    siteId,
    projectId,
    robotsDisallowAll: false,
    robotsExtraRules: "# Allow search crawlers\nCrawl-delay: 2",
    llmsTxtEnabled: true,
    llmsFullTxtEnabled: true,
    llmsFullMaxBytes: DEFAULT_LLMS_FULL_MAX_BYTES,
    markdownEndpointsEnabled: true,
    mcpEnabled: true,
    updatedAt: "2026-12-10T00:00:00.000Z",
    ...overrides,
  };
}

function defaultFixtureRedirects(
  siteId: string,
  projectId: string,
): SiteRedirect[] {
  return [
    {
      redirectId: "red-fixture-1",
      siteId,
      projectId,
      sourcePath: "/getting-started",
      targetPath: "/guide/quickstart",
      statusCode: 301,
      note: "旧版入门引导迁移",
      etag: '"red-fixture-1-v1"',
      createdAt: "2026-12-10T01:00:00.000Z",
      updatedAt: "2026-12-10T01:00:00.000Z",
    },
    {
      redirectId: "red-fixture-2",
      siteId,
      projectId,
      sourcePath: "/legacy/faq",
      targetPath: "/faq",
      statusCode: 302,
      note: "FAQ 独立页面临时跳转",
      etag: '"red-fixture-2-v1"',
      createdAt: "2026-12-10T00:30:00.000Z",
      updatedAt: "2026-12-10T00:30:00.000Z",
    },
  ];
}

export class FixtureSiteDistributionService implements SiteDistributionService {
  readonly demo = true;
  private readOnly: boolean;
  private archived: boolean;
  private readonly defaultSiteId: string;
  private readonly strictSiteId: boolean;
  private readonly projectId: string;
  private readonly initialSettingsOverrides?: Partial<SiteDistributionSettings>;
  private readonly initialRedirects?: SiteRedirect[];
  private readonly buckets = new Map<string, FixtureSiteBucket>();

  constructor(options: FixtureSiteDistributionOptions = {}) {
    this.readOnly = options.readOnly ?? false;
    this.archived = options.archived ?? false;
    this.defaultSiteId = options.siteId ?? "site-fixture-help";
    this.strictSiteId = options.strictSiteId ?? false;
    this.projectId = options.projectId ?? "project-airplm";
    this.initialSettingsOverrides = options.settings;
    this.initialRedirects = options.redirects;
    this.ensureBucket(this.defaultSiteId);
  }

  setReadOnly(readOnly: boolean) {
    this.readOnly = readOnly;
  }

  setArchived(archived: boolean) {
    this.archived = archived;
  }

  private fail(
    status: number,
    code: string,
    pointer?: string,
    issueCode: Schemas["InputIssue"]["code"] = "invalid",
  ): never {
    throw new SiteDistributionError(status, {
      type: `urn:docfabric:problem:${code.toLowerCase()}`,
      title: "Fixture failure",
      status,
      code,
      traceId: "fixture",
      ...(pointer ? { errors: [{ pointer, code: issueCode }] } : {}),
    });
  }

  private requireWritable() {
    if (this.readOnly) this.fail(403, "FORBIDDEN");
    if (this.archived) this.fail(409, "ARCHIVED");
  }

  private ensureBucket(siteId: string): FixtureSiteBucket {
    if (this.strictSiteId && siteId !== this.defaultSiteId) {
      this.fail(404, "NOT_FOUND");
    }
    let bucket = this.buckets.get(siteId);
    if (!bucket) {
      const redirects = new Map<string, SiteRedirect>();
      const redirectVersion = new Map<string, number>();
      const seedRedirects =
        this.initialRedirects ??
        defaultFixtureRedirects(siteId, this.projectId);
      for (const row of seedRedirects) {
        const cloned = structuredClone({
          ...row,
          siteId,
          projectId: row.projectId || this.projectId,
        });
        redirects.set(cloned.redirectId, cloned);
        redirectVersion.set(cloned.redirectId, 1);
      }
      bucket = {
        settings: defaultFixtureSettings(
          siteId,
          this.projectId,
          this.initialSettingsOverrides,
        ),
        settingsVersion: 1,
        redirects,
        redirectVersion,
        idempotency: new Map(),
        seq: seedRedirects.length + 1,
      };
      this.buckets.set(siteId, bucket);
    }
    return bucket;
  }

  private settingsEtag(siteId: string, version: number): string {
    return `"dist-${siteId}-v${version}"`;
  }

  private redirectEtag(redirectId: string, version: number): string {
    return `"${redirectId}-v${version}"`;
  }

  async getSiteDistributionSettings(
    siteId: string,
  ): Promise<Tagged<SiteDistributionSettings>> {
    const bucket = this.ensureBucket(siteId);
    return {
      value: structuredClone(bucket.settings),
      etag: this.settingsEtag(siteId, bucket.settingsVersion),
    };
  }

  async replaceSiteDistributionSettings(
    siteId: string,
    input: ReplaceSiteDistributionSettings,
    etag: string,
  ): Promise<Tagged<SiteDistributionSettings>> {
    this.requireWritable();
    const bucket = this.ensureBucket(siteId);
    if (!etag) this.fail(428, "PRECONDITION_REQUIRED");
    const expected = this.settingsEtag(siteId, bucket.settingsVersion);
    if (etag !== expected) this.fail(412, "RESOURCE_CONFLICT");

    const rulesCheck = validateRobotsExtraRules(input.robotsExtraRules);
    if (!rulesCheck.valid) {
      this.fail(422, "VALIDATION_FAILED", "/robotsExtraRules");
    }
    if (validateLlmsFullMaxBytes(input.llmsFullMaxBytes)) {
      this.fail(422, "VALIDATION_FAILED", "/llmsFullMaxBytes");
    }

    bucket.settingsVersion += 1;
    bucket.settings = {
      siteId,
      projectId: bucket.settings.projectId,
      robotsDisallowAll: Boolean(input.robotsDisallowAll),
      robotsExtraRules: rulesCheck.normalized,
      llmsTxtEnabled: Boolean(input.llmsTxtEnabled),
      llmsFullTxtEnabled: Boolean(input.llmsFullTxtEnabled),
      llmsFullMaxBytes: input.llmsFullMaxBytes,
      markdownEndpointsEnabled: Boolean(input.markdownEndpointsEnabled),
      mcpEnabled:
        input.mcpEnabled !== undefined ? Boolean(input.mcpEnabled) : true,
      updatedAt: new Date().toISOString(),
    };
    return {
      value: structuredClone(bucket.settings),
      etag: this.settingsEtag(siteId, bucket.settingsVersion),
    };
  }

  async listSiteRedirects(
    siteId: string,
    options: {
      q?: string;
      cursor?: string;
      limit?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<SiteRedirectList> {
    const bucket = this.ensureBucket(siteId);
    const q = (options.q ?? "").trim().toLowerCase();
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
    const allSorted = [...bucket.redirects.values()].sort((a, b) => {
      if (a.updatedAt !== b.updatedAt) {
        return b.updatedAt.localeCompare(a.updatedAt);
      }
      return a.redirectId.localeCompare(b.redirectId);
    });
    const matched = q
      ? allSorted.filter(
          (item) =>
            item.sourcePath.toLowerCase().includes(q) ||
            item.targetPath.toLowerCase().includes(q),
        )
      : allSorted;
    const offset = options.cursor ? Number(options.cursor) || 0 : 0;
    const slice = matched.slice(offset, offset + limit);
    const nextCursor =
      offset + limit < matched.length ? String(offset + limit) : null;
    return {
      siteId,
      projectId: bucket.settings.projectId,
      total: matched.length,
      items: slice.map((item) => structuredClone(item)),
      nextCursor,
    };
  }

  async listAllSiteRedirects(
    siteId: string,
    options: { q?: string; signal?: AbortSignal } = {},
  ): Promise<SiteRedirect[]> {
    const all: SiteRedirect[] = [];
    let cursor: string | undefined = undefined;
    do {
      options.signal?.throwIfAborted();
      const page = await this.listSiteRedirects(siteId, {
        q: options.q,
        cursor,
        limit: 100,
        signal: options.signal,
      });
      all.push(...page.items);
      if (page.nextCursor === cursor) break;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return all;
  }

  async createSiteRedirect(
    siteId: string,
    input: CreateSiteRedirect,
    idempotencyKey = randomId(),
  ): Promise<Tagged<SiteRedirect>> {
    this.requireWritable();
    const bucket = this.ensureBucket(siteId);

    const src = normalizeRedirectSourcePath(input.sourcePath);
    if (!src.ok) this.fail(422, "VALIDATION_FAILED", "/sourcePath");
    const tgt = normalizeRedirectTargetPath(input.targetPath);
    if (!tgt.ok) this.fail(422, "VALIDATION_FAILED", "/targetPath");

    const statusCode = input.statusCode ?? 301;
    if (!SITE_REDIRECT_STATUS_CODES.includes(statusCode)) {
      this.fail(422, "VALIDATION_FAILED", "/statusCode");
    }
    const note = input.note ?? "";
    if ([...note].length > MAX_REDIRECT_NOTE_LENGTH) {
      this.fail(422, "VALIDATION_FAILED", "/note");
    }

    const fingerprint = JSON.stringify({
      sourcePath: src.value,
      targetPath: tgt.value,
      statusCode,
      note,
    });
    const replay = bucket.idempotency.get(idempotencyKey);
    if (replay) {
      if (replay.fingerprint !== fingerprint) {
        this.fail(409, "IDEMPOTENCY_KEY_REUSED");
      }
      return {
        value: structuredClone(replay.value),
        etag: replay.value.etag,
      };
    }

    if (bucket.redirects.size >= MAX_SITE_REDIRECTS_PER_SITE) {
      this.fail(422, "SITE_REDIRECT_LIMIT_EXCEEDED");
    }

    const edges = new Map<string, string>();
    for (const item of bucket.redirects.values()) {
      edges.set(item.sourcePath, item.targetPath);
    }
    if (edges.has(src.value)) {
      this.fail(409, "SITE_REDIRECT_CONFLICT");
    }
    if (detectRedirectCycle(src.value, tgt.value, edges)) {
      this.fail(422, "SITE_REDIRECT_CYCLE", "/targetPath", "inconsistent");
    }

    const redirectId = `red-fixture-${bucket.seq++}`;
    const etag = this.redirectEtag(redirectId, 1);
    const now = new Date().toISOString();
    const record: SiteRedirect = {
      redirectId,
      siteId,
      projectId: bucket.settings.projectId,
      sourcePath: src.value,
      targetPath: tgt.value,
      statusCode,
      note,
      etag,
      createdAt: now,
      updatedAt: now,
    };
    bucket.redirects.set(redirectId, record);
    bucket.redirectVersion.set(redirectId, 1);
    bucket.idempotency.set(idempotencyKey, {
      fingerprint,
      value: structuredClone(record),
    });
    return { value: structuredClone(record), etag };
  }

  async updateSiteRedirect(
    siteId: string,
    redirectId: string,
    input: UpdateSiteRedirect,
    etag: string,
  ): Promise<Tagged<SiteRedirect>> {
    this.requireWritable();
    const bucket = this.ensureBucket(siteId);
    const existing = bucket.redirects.get(redirectId);
    if (!existing) this.fail(404, "NOT_FOUND");
    if (!etag) this.fail(428, "PRECONDITION_REQUIRED");
    const version = bucket.redirectVersion.get(redirectId) ?? 1;
    const expected = this.redirectEtag(redirectId, version);
    if (etag !== expected) this.fail(412, "RESOURCE_CONFLICT");

    const nextSourceRaw = input.sourcePath ?? existing.sourcePath;
    const src = normalizeRedirectSourcePath(nextSourceRaw);
    if (!src.ok) this.fail(422, "VALIDATION_FAILED", "/sourcePath");

    const nextTargetRaw = input.targetPath ?? existing.targetPath;
    const tgt = normalizeRedirectTargetPath(nextTargetRaw);
    if (!tgt.ok) this.fail(422, "VALIDATION_FAILED", "/targetPath");

    const nextStatus = input.statusCode ?? existing.statusCode;
    if (!SITE_REDIRECT_STATUS_CODES.includes(nextStatus)) {
      this.fail(422, "VALIDATION_FAILED", "/statusCode");
    }
    const nextNote = input.note ?? existing.note;
    if ([...nextNote].length > MAX_REDIRECT_NOTE_LENGTH) {
      this.fail(422, "VALIDATION_FAILED", "/note");
    }

    const edges = new Map<string, string>();
    for (const item of bucket.redirects.values()) {
      if (item.redirectId !== redirectId) {
        edges.set(item.sourcePath, item.targetPath);
      }
    }
    if (edges.has(src.value)) {
      this.fail(409, "SITE_REDIRECT_CONFLICT");
    }
    if (detectRedirectCycle(src.value, tgt.value, edges)) {
      this.fail(422, "SITE_REDIRECT_CYCLE", "/targetPath", "inconsistent");
    }

    const nextVersion = version + 1;
    const nextEtag = this.redirectEtag(redirectId, nextVersion);
    const updated: SiteRedirect = {
      ...existing,
      sourcePath: src.value,
      targetPath: tgt.value,
      statusCode: nextStatus,
      note: nextNote,
      etag: nextEtag,
      updatedAt: new Date().toISOString(),
    };
    bucket.redirects.set(redirectId, updated);
    bucket.redirectVersion.set(redirectId, nextVersion);
    return { value: structuredClone(updated), etag: nextEtag };
  }

  async deleteSiteRedirect(
    siteId: string,
    redirectId: string,
    etag: string,
  ): Promise<void> {
    this.requireWritable();
    const bucket = this.ensureBucket(siteId);
    const existing = bucket.redirects.get(redirectId);
    if (!existing) this.fail(404, "NOT_FOUND");
    if (!etag) this.fail(428, "PRECONDITION_REQUIRED");
    const version = bucket.redirectVersion.get(redirectId) ?? 1;
    const expected = this.redirectEtag(redirectId, version);
    if (etag !== expected) this.fail(412, "RESOURCE_CONFLICT");

    bucket.redirects.delete(redirectId);
    bucket.redirectVersion.delete(redirectId);
  }
}
