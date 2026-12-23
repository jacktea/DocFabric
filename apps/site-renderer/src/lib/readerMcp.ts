// P3-T053 stateless reader MCP Server (`/{mountPrefix}/_mcp`, ADR-069 §D3–D4,
// mcp-server-spec.md §1, §2.1, §3).
//
// Zero external dependencies. Implements stateless Streamable HTTP + JSON-RPC 2.0
// bound strictly to the current Site's Active Publication Manifest, verified
// payloads, and Core's physically isolated reader search endpoint. Never exposes
// WorkingCopy drafts, annotations, or internal IDs (siteId, projectId,
// organizationId, documentId, faqId, apiDefinitionId, spaceId).

import { extractKdocSummary } from "@docfabric/kdoc-renderer/markdown";
import type { KDocNode as RenderNode } from "@docfabric/kdoc-renderer";
import type {
  ApiPayload,
  FaqPayload,
  NavNode,
  PublicationApi,
  PublicationManifest,
} from "../types";
import { buildLlmsTxt, renderMarkdownPageDetails } from "./aiDistribution.ts";
import { coreApiUrl, coreRequest } from "./coreTransport.ts";
import { snippetSummaryContext } from "./kdoc.ts";
import { loadApiPayload, loadFaqPayload, type ReaderSource } from "./loader.ts";
import { getRendererMetrics } from "./metrics.ts";
import { effectiveSiteDistribution } from "./multiSiteCache.ts";
import { readerMessages } from "./readerI18n.ts";
import { readerRouteProps, readerRoutes } from "./routes.ts";
import {
  faqCategoryCounts,
  faqCategoryFilterKey,
  resolveSiteAppearance,
  resolveTemplateKey,
} from "./site.ts";

export const READER_MCP_PATH = "/_mcp";
export const READER_MCP_MAX_BODY_BYTES = 131_072; // 128 KiB
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  "2025-06-18",
  "2025-03-26",
] as const;
export const PREFERRED_MCP_PROTOCOL_VERSION = "2025-06-18";

export const READER_MCP_SERVER_INFO = {
  name: "docfabric-reader-mcp",
  // Synchronized with the OpenAPI contract version; the reader-mcp fixture test
  // compares this value with tools/codegen/manifest.json so a contract bump
  // cannot silently leave the reader surface advertising an old version.
  version: "0.109.0",
} as const;

export const READER_MCP_CAPABILITIES = {
  tools: { listChanged: false },
  resources: { subscribe: false, listChanged: false },
} as const;

export const JSON_RPC_PARSE_ERROR = -32700;
export const JSON_RPC_INVALID_REQUEST = -32600;
export const JSON_RPC_METHOD_NOT_FOUND = -32601;
export const JSON_RPC_INVALID_PARAMS = -32602;
export const JSON_RPC_INTERNAL_ERROR = -32603;
export const JSON_RPC_RESOURCE_NOT_FOUND = -32002;

export class ReaderMcpHttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly wwwAuthenticate?: string;

  constructor(
    status: number,
    code: string,
    title: string,
    wwwAuthenticate?: string,
  ) {
    super(title);
    this.status = status;
    this.code = code;
    this.title = title;
    this.wwwAuthenticate = wwwAuthenticate;
  }
}

export class ReaderMcpToolError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    retryable = false,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.code = code;
    this.retryable = retryable;
    this.details = details;
  }
}

export interface ReaderMcpCoreSearchHit {
  kind: "document" | "faq" | "api_contract";
  title: string;
  route: string;
  locale: string;
  bodySnippet?: string;
}

export interface ReaderMcpCoreSearchResult {
  total: number;
  searchMode?: string;
  items: ReaderMcpCoreSearchHit[];
}

export type ReaderMcpAccessMode = "public" | "restricted";

export interface ReaderMcpOptions {
  accessMode: ReaderMcpAccessMode;
  mcpEnabled?: boolean;
  maxBodyBytes?: number;
  /** Runs BEFORE mcpEnabled check on restricted sites to prevent state probing. */
  authenticate?: () => Promise<void>;
  loadSource: () => Promise<ReaderSource>;
  searchSite: (params: {
    query: string;
    locale?: string;
    kind?: "document" | "faq" | "api_contract";
    limit: number;
  }) => Promise<ReaderMcpCoreSearchResult>;
}

export interface ReaderMcpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: true;
    destructiveHint: false;
    idempotentHint: true;
  };
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
} as const;

export const READER_MCP_TOOL_DEFINITIONS: readonly ReaderMcpToolDefinition[] = [
  {
    name: "get_site_info",
    description:
      "Get public site metadata, supported locales, template, capabilities, and llms.txt availability from the active publication.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "list_navigation",
    description:
      "List the site's published navigation tree sections and page routes for a target locale.",
    inputSchema: {
      type: "object",
      properties: {
        locale: {
          type: "string",
          description:
            "Target locale code (defaults to the site's default locale).",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "search_docs",
    description:
      "Search published documents, FAQs, and API references in the current active publication.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description: "Search query text.",
        },
        locale: {
          type: "string",
          description: "Optional target locale filter.",
        },
        kind: {
          type: "string",
          enum: ["document", "faq", "api"],
          description: "Optional content kind filter.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 20,
          default: 10,
          description: "Maximum number of hits to return (1-20).",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "get_page",
    description:
      "Fetch the rendered Markdown content and metadata of a published page by route.",
    inputSchema: {
      type: "object",
      properties: {
        route: {
          type: "string",
          minLength: 1,
          maxLength: 512,
          description: "Published page route (e.g. /en/v1/guide or /).",
        },
        includeFrontmatter: {
          type: "boolean",
          default: false,
          description: "Whether to include YAML frontmatter in the Markdown.",
        },
      },
      required: ["route"],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "list_faqs",
    description:
      "List published FAQ entries and category counts from the active publication.",
    inputSchema: {
      type: "object",
      properties: {
        locale: {
          type: "string",
          description: "Optional target locale filter.",
        },
        category: {
          type: "string",
          description: "Optional FAQ category filter key or category name.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          default: 20,
          description: "Maximum items to return (1-50).",
        },
        offset: {
          type: "integer",
          minimum: 0,
          default: 0,
          description: "Pagination offset (>= 0).",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "get_api_operation",
    description:
      "Read one normalized API operation contract (parameters, requestBody, responses) from the active publication.",
    inputSchema: {
      type: "object",
      properties: {
        route: {
          type: "string",
          description: "Optional published API page route.",
        },
        operationId: {
          type: "string",
          description: "OpenAPI operationId to look up.",
        },
        method: {
          type: "string",
          description: "HTTP method (must be paired with path).",
        },
        path: {
          type: "string",
          description: "OpenAPI path template (must be paired with method).",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
];

export function readerMcpBaseHeaders(
  accessMode: ReaderMcpAccessMode,
): Record<string, string> {
  if (accessMode === "restricted") {
    return {
      "cache-control": "no-store, private",
      vary: "Cookie, Authorization",
      "x-robots-tag": "noindex, nofollow",
      "x-content-type-options": "nosniff",
    };
  }
  return {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
}

export function readerMcpHttpErrorResponse(
  accessMode: ReaderMcpAccessMode,
  status: number,
  code: string,
  title: string,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify({ code, status, title }), {
    status,
    headers: {
      ...readerMcpBaseHeaders(accessMode),
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

function jsonRpcResponse(
  accessMode: ReaderMcpAccessMode,
  id: string | number | null,
  payload: {
    result?: unknown;
    error?: { code: number; message: string; data?: unknown };
  },
): Response {
  const body =
    payload.error !== undefined
      ? { jsonrpc: "2.0", id, error: payload.error }
      : { jsonrpc: "2.0", id, result: payload.result };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      ...readerMcpBaseHeaders(accessMode),
      "content-type": "application/json; charset=utf-8",
    },
  });
}

function toolErrorEnvelope(error: ReaderMcpToolError) {
  const errObj: {
    code: string;
    message: string;
    retryable: boolean;
    details?: Record<string, unknown>;
  } = {
    code: error.code,
    message: error.message,
    retryable: error.retryable,
    ...(error.details !== undefined ? { details: error.details } : {}),
  };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(errObj) }],
    structuredContent: errObj,
  };
}

function toolSuccessEnvelope(result: unknown) {
  const payload = result ?? {};
  return {
    isError: false,
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonContentType(header: string | null): boolean {
  if (!header) return false;
  const main = header.split(";")[0]?.trim().toLowerCase() ?? "";
  return main === "application/json";
}

async function readBodyWithinLimit(
  request: Request,
  maxBytes: number,
): Promise<{ tooLarge: true } | { tooLarge: false; bytes: Buffer }> {
  const rawLength = request.headers.get("content-length");
  if (rawLength !== null) {
    const parsedLength = Number(rawLength.trim());
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      return { tooLarge: true };
    }
  }
  if (!request.body) {
    const ab = await request.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      return { tooLarge: true };
    }
    return { tooLarge: false, bytes: Buffer.from(ab) };
  }
  const reader = request.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { tooLarge: true };
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return { tooLarge: false, bytes: Buffer.concat(chunks, total) };
}

function assertAllowedKeys(
  args: Record<string, unknown>,
  allowed: readonly string[],
): void {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) {
      throw new ReaderMcpToolError(
        "VALIDATION_FAILED",
        `Unknown parameter: ${key}`,
        false,
      );
    }
  }
}

function optionalNonEmptyString(
  value: unknown,
  field: string,
  maxLength = 512,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new ReaderMcpToolError(
      "VALIDATION_FAILED",
      `${field} must be a string`,
      false,
    );
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) {
    throw new ReaderMcpToolError(
      "VALIDATION_FAILED",
      `${field} must be 1..${maxLength} characters`,
      false,
    );
  }
  return trimmed;
}

function optionalIntRange(
  value: unknown,
  field: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined || value === null) return fallback;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new ReaderMcpToolError(
      "VALIDATION_FAILED",
      `${field} must be an integer between ${min} and ${max}`,
      false,
    );
  }
  return value;
}

// ---------------------------------------------------------------------------
// Tool implementations (strictly Active Publication + Core reader search).

function runGetSiteInfo(source: ReaderSource, args: Record<string, unknown>) {
  assertAllowedKeys(args, []);
  const manifest = source.manifest;
  const appearance = resolveSiteAppearance(manifest);
  const dist = effectiveSiteDistribution(source.distribution);
  const description = (
    appearance.hero.subtitle ||
    appearance.brandSubtitle ||
    ""
  ).trim();
  return {
    name: manifest.site.name,
    description,
    defaultLocale: manifest.locales.default,
    locales: [...manifest.locales.targets],
    templateId: resolveTemplateKey(manifest),
    capabilities: {
      hasFaq: manifest.faqs.length > 0,
      hasApi: manifest.apis.length > 0,
      searchEnabled: true,
    },
    llmsTxtAvailable: dist.llmsTxtEnabled,
  };
}

interface NavOutputItem {
  title: string;
  route: string | null;
  kind: "document" | "faq" | "api" | "group";
  children?: NavOutputItem[];
}

interface NavOutputSection {
  title: string;
  items: NavOutputItem[];
}

function mapNavNodes(
  manifest: PublicationManifest,
  nodes: NavNode[],
  targetLocale: string,
  seenRoutes: Set<string>,
): NavOutputItem[] {
  const items: NavOutputItem[] = [];
  for (const node of nodes) {
    if (node.kind === "group") {
      const children = mapNavNodes(
        manifest,
        node.children,
        targetLocale,
        seenRoutes,
      );
      if (children.length > 0) {
        items.push({
          title: node.label,
          route: null,
          kind: "group",
          children,
        });
      }
      continue;
    }
    const childItems = node.children?.length
      ? mapNavNodes(manifest, node.children, targetLocale, seenRoutes)
      : [];
    let route: string | null = null;
    let kind: "document" | "faq" | "api" | null = null;
    if (
      node.target.kind === "document" &&
      typeof node.target.documentId === "string"
    ) {
      const doc = manifest.documents.find(
        (d) =>
          d.documentId === node.target.documentId &&
          d.locale.target === targetLocale,
      );
      if (doc) {
        route = doc.route;
        kind = "document";
      }
    } else if (
      node.target.kind === "faq" &&
      typeof node.target.faqId === "string"
    ) {
      const faq = manifest.faqs.find(
        (f) =>
          f.faqId === node.target.faqId && f.locale.target === targetLocale,
      );
      if (faq) {
        route = faq.route;
        kind = "faq";
      }
    } else if (
      node.target.kind === "api" &&
      typeof node.target.apiDefinitionId === "string"
    ) {
      const api = manifest.apis.find(
        (a) =>
          a.apiDefinitionId === node.target.apiDefinitionId &&
          a.locale.target === targetLocale,
      );
      if (api) {
        route = api.route;
        kind = "api";
      }
    }
    if (route && kind) {
      seenRoutes.add(route);
      items.push({
        title: node.label,
        route,
        kind,
        ...(childItems.length > 0 ? { children: childItems } : {}),
      });
    } else if (childItems.length > 0) {
      items.push(...childItems);
    }
  }
  return items;
}

function runListNavigation(
  source: ReaderSource,
  args: Record<string, unknown>,
) {
  assertAllowedKeys(args, ["locale"]);
  const requestedLocale = optionalNonEmptyString(args.locale, "locale", 32);
  const manifest = source.manifest;
  const defaultLocale = manifest.locales.default;
  const targetLocale = requestedLocale ?? defaultLocale;

  let effectiveLocale = targetLocale;
  let fallbackApplied = false;
  let tree = manifest.navigation.find((n) => n.targetLocale === targetLocale);
  if (
    !tree &&
    requestedLocale &&
    requestedLocale !== defaultLocale &&
    manifest.locales.missingTranslation === "fallback-to-default"
  ) {
    effectiveLocale = defaultLocale;
    fallbackApplied = true;
    tree = manifest.navigation.find((n) => n.targetLocale === defaultLocale);
  }

  const t = readerMessages(effectiveLocale);
  const sections: NavOutputSection[] = [];
  const seenRoutes = new Set<string>();

  if (tree) {
    const rootItems: NavOutputItem[] = [];
    for (const node of tree.items) {
      if (node.kind === "group") {
        const mapped = mapNavNodes(
          manifest,
          node.children,
          effectiveLocale,
          seenRoutes,
        );
        if (mapped.length > 0) {
          sections.push({ title: node.label, items: mapped });
        }
      } else {
        rootItems.push(
          ...mapNavNodes(manifest, [node], effectiveLocale, seenRoutes),
        );
      }
    }
    if (rootItems.length > 0) {
      sections.unshift({ title: t.nav.documentation, items: rootItems });
    }
  }

  const extraFaqs = manifest.faqs.filter(
    (faq) =>
      faq.locale.target === effectiveLocale && !seenRoutes.has(faq.route),
  );
  if (extraFaqs.length > 0) {
    sections.push({
      title: t.nav.faq,
      items: extraFaqs.map((faq) => ({
        title: faq.title,
        route: faq.route,
        kind: "faq",
      })),
    });
  }

  const extraApis = manifest.apis.filter(
    (api) =>
      api.locale.target === effectiveLocale && !seenRoutes.has(api.route),
  );
  if (extraApis.length > 0) {
    sections.push({
      title: t.nav.api,
      items: extraApis.map((api) => ({
        title: api.title,
        route: api.route,
        kind: "api",
      })),
    });
  }

  return {
    locale: effectiveLocale,
    fallbackApplied,
    sections,
  };
}

function resolveFaqCategoryName(
  source: ReaderSource,
  route: string,
): string | undefined {
  const faq = source.manifest.faqs.find((entry) => entry.route === route);
  if (!faq) return undefined;
  try {
    const payload = loadFaqPayload(source, faq);
    return payload.categories[0]?.name || undefined;
  } catch {
    return undefined;
  }
}

async function runSearchDocs(
  source: ReaderSource,
  args: Record<string, unknown>,
  searchSite: ReaderMcpOptions["searchSite"],
) {
  assertAllowedKeys(args, ["query", "locale", "kind", "limit"]);
  const query = optionalNonEmptyString(args.query, "query", 200);
  if (!query) {
    throw new ReaderMcpToolError(
      "VALIDATION_FAILED",
      "query is required and must be 1..200 characters",
      false,
    );
  }
  const locale = optionalNonEmptyString(args.locale, "locale", 32);
  let coreKind: "document" | "faq" | "api_contract" | undefined;
  if (args.kind !== undefined && args.kind !== null) {
    if (
      args.kind !== "document" &&
      args.kind !== "faq" &&
      args.kind !== "api"
    ) {
      throw new ReaderMcpToolError(
        "VALIDATION_FAILED",
        "kind must be one of document, faq, api",
        false,
      );
    }
    coreKind = args.kind === "api" ? "api_contract" : args.kind;
  }
  const limit = optionalIntRange(args.limit, "limit", 1, 20, 10);

  const result = await searchSite({
    query,
    ...(locale ? { locale } : {}),
    ...(coreKind ? { kind: coreKind } : {}),
    limit,
  });

  return {
    total: result.total ?? 0,
    searchMode: result.searchMode ?? "keyword_fallback",
    items: (result.items ?? []).map((hit) => {
      const kind = hit.kind === "api_contract" ? "api" : hit.kind;
      const categoryName =
        hit.kind === "faq"
          ? resolveFaqCategoryName(source, hit.route)
          : undefined;
      return {
        kind,
        title: hit.title,
        route: hit.route,
        locale: hit.locale,
        snippet: hit.bodySnippet ?? "",
        ...(categoryName ? { categoryName } : {}),
      };
    }),
  };
}

function runGetPage(source: ReaderSource, args: Record<string, unknown>) {
  assertAllowedKeys(args, ["route", "includeFrontmatter"]);
  const route = optionalNonEmptyString(args.route, "route", 512);
  if (!route) {
    throw new ReaderMcpToolError(
      "VALIDATION_FAILED",
      "route is required and must be 1..512 characters",
      false,
    );
  }
  let includeFrontmatter = false;
  if (
    args.includeFrontmatter !== undefined &&
    args.includeFrontmatter !== null
  ) {
    if (typeof args.includeFrontmatter !== "boolean") {
      throw new ReaderMcpToolError(
        "VALIDATION_FAILED",
        "includeFrontmatter must be a boolean",
        false,
      );
    }
    includeFrontmatter = args.includeFrontmatter;
  }

  const page = renderMarkdownPageDetails(source, route, {
    includeFrontmatter,
  });
  if (!page) {
    throw new ReaderMcpToolError(
      "NOT_FOUND",
      "Requested resource was not found",
      false,
    );
  }
  return page;
}

function runListFaqs(source: ReaderSource, args: Record<string, unknown>) {
  assertAllowedKeys(args, ["locale", "category", "limit", "offset"]);
  const locale = optionalNonEmptyString(args.locale, "locale", 32);
  const category = optionalNonEmptyString(args.category, "category", 120);
  const limit = optionalIntRange(args.limit, "limit", 1, 50, 20);
  const offset = optionalIntRange(args.offset, "offset", 0, 10_000, 0);

  const manifest = source.manifest;
  const faqEntries = locale
    ? manifest.faqs.filter((f) => f.locale.target === locale)
    : manifest.faqs;

  const loaded: Array<{
    title: string;
    route: string;
    locale: string;
    summary: string;
    categories: Array<{ key: string; name: string }>;
    payload: FaqPayload;
  }> = [];

  for (const faq of faqEntries) {
    const payload = loadFaqPayload(source, faq);
    const summary = extractKdocSummary(payload.answer.content as RenderNode[], {
      maxLength: 160,
      context: snippetSummaryContext(manifest, payload.bindings),
    });
    loaded.push({
      title: faq.title,
      route: faq.route,
      locale: faq.locale.actual || faq.locale.target,
      summary,
      categories: payload.categories.map((cat) => ({
        key: faqCategoryFilterKey(cat.categoryId),
        name: cat.name,
      })),
      payload,
    });
  }

  const categories = faqCategoryCounts(loaded.map((item) => item.payload)).map(
    ({ key, name, count }) => ({ key, name, count }),
  );

  const categoryLower = category?.toLowerCase();
  const filtered = category
    ? loaded.filter((item) =>
        item.categories.some(
          (cat) =>
            cat.key === category || cat.name.toLowerCase() === categoryLower,
        ),
      )
    : loaded;

  const sliced = filtered.slice(offset, offset + limit).map((item) => ({
    title: item.title,
    route: item.route,
    locale: item.locale,
    summary: item.summary,
    categories: item.categories,
  }));

  return {
    total: filtered.length,
    categories,
    items: sliced,
  };
}

function normalizeLookupRoute(source: ReaderSource, rawRoute: string): string {
  const withoutHash = rawRoute.split("#")[0]?.split("?")[0] ?? rawRoute;
  let normalized = withoutHash.trim();
  if (!normalized || normalized === "/") return "/";
  normalized = `/${normalized.replace(/^\/+|\/+$/g, "")}`;
  const mountPrefix = (source.mountPrefix ?? "").replace(/\/+$/, "");
  if (
    mountPrefix &&
    (normalized === mountPrefix || normalized.startsWith(`${mountPrefix}/`))
  ) {
    const rest = normalized.slice(mountPrefix.length);
    normalized = rest ? `/${rest.replace(/^\/+|\/+$/g, "")}` : "/";
  }
  if (normalized.toLowerCase().endsWith(".md")) {
    const stripped = normalized.slice(0, -3);
    normalized = stripped ? `/${stripped.replace(/^\/+|\/+$/g, "")}` : "/";
  }
  return normalized;
}

function orderedApiEntries(source: ReaderSource): PublicationApi[] {
  const defaultLocale = source.manifest.locales.default;
  const preferred: PublicationApi[] = [];
  const rest: PublicationApi[] = [];
  for (const api of source.manifest.apis) {
    if (api.locale.target === defaultLocale) preferred.push(api);
    else rest.push(api);
  }
  return [...preferred, ...rest];
}

function runGetApiOperation(
  source: ReaderSource,
  args: Record<string, unknown>,
) {
  assertAllowedKeys(args, ["route", "operationId", "method", "path"]);
  const route = optionalNonEmptyString(args.route, "route", 512);
  const operationId = optionalNonEmptyString(
    args.operationId,
    "operationId",
    200,
  );
  const method = optionalNonEmptyString(args.method, "method", 16);
  const opPath = optionalNonEmptyString(args.path, "path", 512);

  if ((method && !opPath) || (!method && opPath)) {
    throw new ReaderMcpToolError(
      "VALIDATION_FAILED",
      "method and path must be provided together",
      false,
    );
  }
  if (!route && !operationId && !(method && opPath)) {
    throw new ReaderMcpToolError(
      "VALIDATION_FAILED",
      "Provide at least one of route, operationId, or (method + path)",
      false,
    );
  }

  let candidates: PublicationApi[];
  if (route) {
    const normalized = normalizeLookupRoute(source, route);
    const props = readerRouteProps(source, normalized);
    if (props?.api) {
      candidates = [props.api];
    } else {
      candidates = source.manifest.apis.filter(
        (entry) => entry.route === normalized,
      );
    }
  } else {
    candidates = orderedApiEntries(source);
  }

  for (const apiEntry of candidates) {
    const payload: ApiPayload = loadApiPayload(source, apiEntry);
    const op = payload.contract.operations.find((candidate) => {
      if (operationId && candidate.operationId !== operationId) return false;
      if (method && opPath) {
        if (
          candidate.method.toUpperCase() !== method.toUpperCase() ||
          candidate.path !== opPath
        ) {
          return false;
        }
      }
      return true;
    });
    if (op) {
      return {
        apiTitle: payload.title || apiEntry.title,
        apiVersion: payload.apiVersion || apiEntry.apiVersion,
        route: apiEntry.route,
        method: op.method,
        path: op.path,
        operationId: op.operationId ?? null,
        summary: op.summary ?? null,
        deprecated: Boolean(op.deprecated),
        parameters: op.parameters,
        requestBody: op.requestBody ?? null,
        responses: op.responses,
      };
    }
  }

  throw new ReaderMcpToolError(
    "NOT_FOUND",
    "Requested resource was not found",
    false,
  );
}

// ---------------------------------------------------------------------------
// Resources (`docfabric://site/llms.txt` and `docfabric://page/{route}`)

function runResourcesList(source: ReaderSource) {
  const dist = effectiveSiteDistribution(source.distribution);
  const resources: Array<{
    uri: string;
    name: string;
    description: string;
    mimeType: string;
  }> = [];
  const resourceTemplates: Array<{
    uriTemplate: string;
    name: string;
    description: string;
    mimeType: string;
  }> = [];

  if (dist.llmsTxtEnabled) {
    resources.push({
      uri: "docfabric://site/llms.txt",
      name: "llms.txt",
      description: "Site AI index (llms.txt)",
      mimeType: "text/plain",
    });
  }

  if (dist.markdownEndpointsEnabled) {
    resources.push({
      uri: "docfabric://page/index",
      name: source.manifest.site.name,
      description: "Site home page (Markdown)",
      mimeType: "text/markdown",
    });
    for (const route of readerRoutes(source)) {
      if (!route.slug) continue;
      const title =
        route.props.document?.title ??
        route.props.faq?.title ??
        route.props.api?.title ??
        route.slug;
      resources.push({
        uri: `docfabric://page/${route.slug}`,
        name: title,
        description: `Published page /${route.slug}`,
        mimeType: "text/markdown",
      });
    }
    resourceTemplates.push({
      uriTemplate: "docfabric://page/{route}",
      name: "Page Markdown",
      description: "Full Markdown representation of a published page",
      mimeType: "text/markdown",
    });
  }

  return { resources, resourceTemplates };
}

function runResourcesRead(
  source: ReaderSource,
  uri: string,
): { contents: Array<{ uri: string; mimeType: string; text: string }> } {
  const dist = effectiveSiteDistribution(source.distribution);
  if (uri === "docfabric://site/llms.txt") {
    if (!dist.llmsTxtEnabled) {
      throw new ReaderMcpToolError(
        "NOT_FOUND",
        "Requested resource was not found",
        false,
      );
    }
    return {
      contents: [
        {
          uri,
          mimeType: "text/plain",
          text: buildLlmsTxt(source),
        },
      ],
    };
  }

  const pagePrefix = "docfabric://page/";
  if (uri.startsWith(pagePrefix)) {
    if (!dist.markdownEndpointsEnabled) {
      throw new ReaderMcpToolError(
        "NOT_FOUND",
        "Requested resource was not found",
        false,
      );
    }
    const rawRest = uri.slice(pagePrefix.length);
    let decodedRoute: string;
    try {
      decodedRoute = decodeURIComponent(rawRest);
    } catch {
      throw new ReaderMcpToolError(
        "NOT_FOUND",
        "Requested resource was not found",
        false,
      );
    }
    const route = decodedRoute.replace(/^\/+/, "");
    const page = renderMarkdownPageDetails(source, route ? `/${route}` : "/", {
      includeFrontmatter: true,
    });
    if (!page) {
      throw new ReaderMcpToolError(
        "NOT_FOUND",
        "Requested resource was not found",
        false,
      );
    }
    return {
      contents: [
        {
          uri,
          mimeType: "text/markdown",
          text: page.markdown,
        },
      ],
    };
  }

  throw new ReaderMcpToolError(
    "NOT_FOUND",
    "Requested resource was not found",
    false,
  );
}

// ---------------------------------------------------------------------------
// Core search bridge & main Streamable HTTP request handler

export function createCoreSiteSearch(options: {
  coreBaseUrl: string;
  siteId: string;
  accessMode: ReaderMcpAccessMode;
  request: Request;
}): ReaderMcpOptions["searchSite"] {
  return async ({ query, locale, kind, limit }) => {
    const qs = new URLSearchParams();
    qs.set("q", query);
    qs.set("limit", String(limit));
    if (locale) qs.set("locale", locale);
    if (kind) qs.set("kind", kind);

    const headers: Record<string, string> = { accept: "application/json" };
    if (options.accessMode === "restricted") {
      const cookie = options.request.headers.get("cookie");
      if (cookie) headers.cookie = cookie;
      const authorization = options.request.headers.get("authorization");
      if (authorization) headers.authorization = authorization;
    }

    let response;
    try {
      response = await coreRequest({
        url: coreApiUrl(
          options.coreBaseUrl,
          `/public/sites/${options.siteId}/search?${qs.toString()}`,
        ),
        method: "GET",
        headers,
      });
    } catch {
      getRendererMetrics().recordCoreProxyError("search");
      throw new ReaderMcpToolError(
        "SEARCH_UNAVAILABLE",
        "Search service is temporarily unavailable",
        true,
      );
    }
    if (response.status >= 500) {
      getRendererMetrics().recordCoreProxyError("search");
    }

    if (response.status === 401) {
      throw new ReaderMcpHttpError(
        401,
        "UNAUTHENTICATED",
        "Authentication required",
        "Bearer",
      );
    }
    if (response.status === 403) {
      throw new ReaderMcpHttpError(403, "FORBIDDEN", "Forbidden");
    }
    if (response.status === 404) {
      throw new ReaderMcpToolError(
        "NOT_FOUND",
        "Requested resource was not found",
        false,
      );
    }
    if (response.status === 400 || response.status === 422) {
      throw new ReaderMcpToolError(
        "VALIDATION_FAILED",
        "Invalid search parameters",
        false,
      );
    }
    if (response.status !== 200) {
      throw new ReaderMcpToolError(
        "SEARCH_UNAVAILABLE",
        "Search service is temporarily unavailable",
        true,
      );
    }
    try {
      return JSON.parse(
        response.body.toString("utf8"),
      ) as ReaderMcpCoreSearchResult;
    } catch {
      throw new ReaderMcpToolError(
        "SEARCH_UNAVAILABLE",
        "Search service returned malformed JSON",
        true,
      );
    }
  };
}

export async function handleReaderMcpRequest(
  request: Request,
  options: ReaderMcpOptions,
): Promise<Response> {
  const { accessMode } = options;

  if (request.method !== "POST") {
    return readerMcpHttpErrorResponse(
      accessMode,
      405,
      "METHOD_NOT_ALLOWED",
      "Method not allowed",
      { allow: "POST" },
    );
  }

  // Restricted sites MUST authenticate live credentials BEFORE checking mcpEnabled
  // or parsing the payload, so unauthenticated/unauthorized callers cannot probe
  // whether MCP is enabled or learn anything about the site.
  if (options.authenticate) {
    try {
      await options.authenticate();
    } catch (error) {
      if (error instanceof ReaderMcpHttpError) {
        return readerMcpHttpErrorResponse(
          accessMode,
          error.status,
          error.code,
          error.title,
          error.wwwAuthenticate
            ? { "www-authenticate": error.wwwAuthenticate }
            : {},
        );
      }
      return readerMcpHttpErrorResponse(
        accessMode,
        503,
        "SERVICE_UNAVAILABLE",
        "Service unavailable",
      );
    }
  }

  if (options.mcpEnabled === false) {
    return readerMcpHttpErrorResponse(
      accessMode,
      404,
      "NOT_FOUND",
      "Not found",
    );
  }

  if (!parseJsonContentType(request.headers.get("content-type"))) {
    return readerMcpHttpErrorResponse(
      accessMode,
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Content-Type must be application/json",
    );
  }

  const maxBytes = options.maxBodyBytes ?? READER_MCP_MAX_BODY_BYTES;
  const bodyRead = await readBodyWithinLimit(request, maxBytes);
  if (bodyRead.tooLarge) {
    return readerMcpHttpErrorResponse(
      accessMode,
      413,
      "PAYLOAD_TOO_LARGE",
      "Payload too large",
    );
  }

  const rawText = bodyRead.bytes.toString("utf8").trim();
  if (!rawText) {
    return jsonRpcResponse(accessMode, null, {
      error: { code: JSON_RPC_PARSE_ERROR, message: "Parse error" },
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return jsonRpcResponse(accessMode, null, {
      error: { code: JSON_RPC_PARSE_ERROR, message: "Parse error" },
    });
  }

  if (!isPlainObject(parsed)) {
    return jsonRpcResponse(accessMode, null, {
      error: { code: JSON_RPC_INVALID_REQUEST, message: "Invalid Request" },
    });
  }

  const hasId = Object.prototype.hasOwnProperty.call(parsed, "id");
  let respId: string | number | null = null;
  if (hasId) {
    const rawId = parsed.id;
    if (
      rawId !== null &&
      typeof rawId !== "string" &&
      (typeof rawId !== "number" || !Number.isFinite(rawId))
    ) {
      return jsonRpcResponse(accessMode, null, {
        error: { code: JSON_RPC_INVALID_REQUEST, message: "Invalid Request" },
      });
    }
    respId = rawId;
  }

  if (parsed.jsonrpc !== "2.0") {
    return jsonRpcResponse(accessMode, respId, {
      error: { code: JSON_RPC_INVALID_REQUEST, message: "Invalid Request" },
    });
  }

  if (typeof parsed.method !== "string" || parsed.method.trim().length === 0) {
    return jsonRpcResponse(accessMode, respId, {
      error: { code: JSON_RPC_INVALID_REQUEST, message: "Invalid Request" },
    });
  }

  const hasParams = Object.prototype.hasOwnProperty.call(parsed, "params");
  if (
    hasParams &&
    parsed.params !== undefined &&
    parsed.params !== null &&
    !isPlainObject(parsed.params)
  ) {
    return jsonRpcResponse(accessMode, hasId ? respId : null, {
      error: { code: JSON_RPC_INVALID_PARAMS, message: "Invalid params" },
    });
  }

  // Notification (no `id` field): validated -> 202 Accepted with empty body.
  if (!hasId) {
    return new Response(null, {
      status: 202,
      headers: readerMcpBaseHeaders(accessMode),
    });
  }

  const method = parsed.method;
  const params = isPlainObject(parsed.params) ? parsed.params : undefined;

  if (method === "initialize") {
    if (
      params &&
      params.protocolVersion !== undefined &&
      typeof params.protocolVersion !== "string"
    ) {
      return jsonRpcResponse(accessMode, respId, {
        error: { code: JSON_RPC_INVALID_PARAMS, message: "Invalid params" },
      });
    }
    const requestedVersion =
      typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
    const negotiated = (
      SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]
    ).includes(requestedVersion)
      ? requestedVersion
      : PREFERRED_MCP_PROTOCOL_VERSION;
    return jsonRpcResponse(accessMode, respId, {
      result: {
        protocolVersion: negotiated,
        capabilities: READER_MCP_CAPABILITIES,
        serverInfo: READER_MCP_SERVER_INFO,
      },
    });
  }

  if (method === "ping") {
    return jsonRpcResponse(accessMode, respId, { result: {} });
  }

  if (method === "tools/list") {
    return jsonRpcResponse(accessMode, respId, {
      result: { tools: READER_MCP_TOOL_DEFINITIONS },
    });
  }

  if (method === "tools/call") {
    if (!params) {
      return jsonRpcResponse(accessMode, respId, {
        error: { code: JSON_RPC_INVALID_PARAMS, message: "Invalid params" },
      });
    }
    const toolName = typeof params.name === "string" ? params.name.trim() : "";
    if (!toolName) {
      return jsonRpcResponse(accessMode, respId, {
        error: { code: JSON_RPC_INVALID_PARAMS, message: "Invalid params" },
      });
    }
    let toolArgs: Record<string, unknown> = {};
    if (params.arguments !== undefined && params.arguments !== null) {
      if (!isPlainObject(params.arguments)) {
        return jsonRpcResponse(accessMode, respId, {
          error: { code: JSON_RPC_INVALID_PARAMS, message: "Invalid params" },
        });
      }
      toolArgs = params.arguments;
    }

    const knownTool = READER_MCP_TOOL_DEFINITIONS.some(
      (tool) => tool.name === toolName,
    );
    if (!knownTool) {
      return jsonRpcResponse(accessMode, respId, {
        error: { code: JSON_RPC_INVALID_PARAMS, message: "Unknown tool" },
      });
    }

    try {
      const source = await options.loadSource();
      let result: unknown;
      switch (toolName) {
        case "get_site_info":
          result = runGetSiteInfo(source, toolArgs);
          break;
        case "list_navigation":
          result = runListNavigation(source, toolArgs);
          break;
        case "search_docs":
          result = await runSearchDocs(source, toolArgs, options.searchSite);
          break;
        case "get_page":
          result = runGetPage(source, toolArgs);
          break;
        case "list_faqs":
          result = runListFaqs(source, toolArgs);
          break;
        case "get_api_operation":
          result = runGetApiOperation(source, toolArgs);
          break;
      }
      return jsonRpcResponse(accessMode, respId, {
        result: toolSuccessEnvelope(result),
      });
    } catch (error) {
      if (error instanceof ReaderMcpToolError) {
        return jsonRpcResponse(accessMode, respId, {
          result: toolErrorEnvelope(error),
        });
      }
      if (error instanceof ReaderMcpHttpError) {
        return readerMcpHttpErrorResponse(
          accessMode,
          error.status,
          error.code,
          error.title,
          error.wwwAuthenticate
            ? { "www-authenticate": error.wwwAuthenticate }
            : {},
        );
      }
      console.error(
        "reader mcp tool internal error",
        JSON.stringify({
          tool: toolName,
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
      return jsonRpcResponse(accessMode, respId, {
        error: { code: JSON_RPC_INTERNAL_ERROR, message: "Internal error" },
      });
    }
  }

  if (method === "resources/list") {
    try {
      const source = await options.loadSource();
      return jsonRpcResponse(accessMode, respId, {
        result: runResourcesList(source),
      });
    } catch (error) {
      if (error instanceof ReaderMcpHttpError) {
        return readerMcpHttpErrorResponse(
          accessMode,
          error.status,
          error.code,
          error.title,
          error.wwwAuthenticate
            ? { "www-authenticate": error.wwwAuthenticate }
            : {},
        );
      }
      return jsonRpcResponse(accessMode, respId, {
        error: { code: JSON_RPC_INTERNAL_ERROR, message: "Internal error" },
      });
    }
  }

  if (method === "resources/read") {
    if (!params || typeof params.uri !== "string" || !params.uri.trim()) {
      return jsonRpcResponse(accessMode, respId, {
        error: { code: JSON_RPC_INVALID_PARAMS, message: "Invalid params" },
      });
    }
    try {
      const source = await options.loadSource();
      const result = runResourcesRead(source, params.uri.trim());
      return jsonRpcResponse(accessMode, respId, { result });
    } catch (error) {
      if (error instanceof ReaderMcpToolError && error.code === "NOT_FOUND") {
        return jsonRpcResponse(accessMode, respId, {
          error: {
            code: JSON_RPC_RESOURCE_NOT_FOUND,
            message: "NOT_FOUND",
            data: { code: "NOT_FOUND", message: error.message },
          },
        });
      }
      if (error instanceof ReaderMcpHttpError) {
        return readerMcpHttpErrorResponse(
          accessMode,
          error.status,
          error.code,
          error.title,
          error.wwwAuthenticate
            ? { "www-authenticate": error.wwwAuthenticate }
            : {},
        );
      }
      return jsonRpcResponse(accessMode, respId, {
        error: { code: JSON_RPC_INTERNAL_ERROR, message: "Internal error" },
      });
    }
  }

  return jsonRpcResponse(accessMode, respId, {
    error: { code: JSON_RPC_METHOD_NOT_FOUND, message: "Method not found" },
  });
}
