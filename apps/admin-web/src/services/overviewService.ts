/**
 * Project Overview aggregation service (P2-T014, Site integration P3-T001)
 *
 * 遵循 2026-10-17 批准冻结决定（状态矩阵"Project总览"行）：
 * 1. 只聚合已开放能力：文档 / 复用内容 / 空间 / FAQ / API 定义计数来自既有列表
 *    操作（服务器按有效权限过滤后的可见集合），逐页全量拉取后在前端计数；
 *    素材计数归素材库侧栏徽标，总览不再单独拉取；
 * 2. 未开放模块不冒充实时数据：成员名册计数只有入口没有人数，显式 null；
 *    Site 使用真实列表与固定项，最多 3 槽。
 * 3. 我的待审 = 变体 editorialState=in_review 且 reviewRevision 非空的
 *    (document, locale) 聚合；Snippet 批准为直接动作、无审核中状态，故待审
 *    仅来自文档；
 * 4. 不显示 API 运行监控与全局 Published 内容状态；Folder/父文档无 ACL、
 *    Publication 状态属于 Site 的冻结决议不受影响。
 */

import type { components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
import { overviewSites, type Site, type SitePins } from "./siteService.ts";
import { DEFAULT_SHARED_CACHE_TTL_MS, requestJson } from "./http.ts";
import type { CoreProjectCounts } from "./projectService.ts";

/**
 * 聚合读取的错误映射：只描述读取语义（401 未登录 / 403 无权 / 404 同形掩码 /
 * 409 归档冻结），不借用写路径的问题文案；正文 code 仅作附注，消息不泄露
 * 资源路径或名称。
 */
interface ProblemBody {
  code?: string;
}

export function overviewHttpError(
  status: number,
  body: unknown,
  url: string,
): Error & { status: number; code?: string; url?: string } {
  const problem = (body ?? {}) as ProblemBody;
  const message =
    status === 401
      ? "登录凭证缺失或已过期，请重新登录"
      : status === 403
        ? "当前账号无权读取该项目的聚合数据"
        : status === 404
          ? "目标不存在或不可见（同形 404，不区分无权与缺失）"
          : status === 409
            ? "目标已归档冻结：读取保持有效，如持续失败请联系项目管理员"
            : `请求失败（HTTP ${status}）`;
  const err = new Error(message) as Error & {
    status: number;
    code?: string;
    url?: string;
  };
  err.status = status;
  err.code = problem.code;
  err.url = url;
  return err;
}

export type CoreProject = components["schemas"]["Project"];
export type CoreSpace = components["schemas"]["Space"];
export type CoreDocument = components["schemas"]["Document"];
export type CoreSnippet = components["schemas"]["Snippet"];

/** 状态矩阵：总览最多展示 3 个重点站点（decisions.md §6），V1 由 Phase 3 接入。 */
export const OVERVIEW_SITE_SLOTS = 3;

/** 单个固定站点槽位的未开放状态：只有状态，没有伪数据。 */
export type SiteSlotState =
  | {
      slot: number;
      available: false;
      reason: "site_module_not_open" | "site_slot_empty";
      phase: 3;
    }
  | { slot: number; available: true; site: Site; pinned: boolean };

/** 固定 3 个站点槽位；Phase 3 前全部显式未开放，不使用 fixture 站点名。 */
export function siteCardSlots(count = OVERVIEW_SITE_SLOTS): SiteSlotState[] {
  return Array.from({ length: count }, (_, index) => ({
    slot: index + 1,
    available: false as const,
    reason: "site_module_not_open" as const,
    phase: 3 as const,
  }));
}

/** 一条待审：一个开放审核的 (document, locale) 变体，精确修订号不可变。 */
export interface PendingReviewItem {
  documentId: string;
  spaceId: string;
  documentKind?: "kdoc" | "file" | "board";
  locale: string;
  title: string;
  reviewRevision: number;
  approvedRevision: number | null;
  assignedReviewerUserId?: string | null;
  assignedReviewerDisplayName?: string | null;
  unresolvedAnnotationCount?: number;
}

/**
 * 待审聚合：仅 editorialState=in_review 且 reviewRevision 非空的变体或文件；
 * 每个待审条目一行，无则空数组（不发明待办）。
 */
export function collectPendingReviews(
  documents: CoreDocument[],
): PendingReviewItem[] {
  const items: PendingReviewItem[] = [];
  for (const document of documents) {
    if (document.documentKind === "file" && document.file) {
      if (
        document.file.editorialState === "in_review" &&
        document.file.reviewVersion !== null &&
        document.file.reviewVersion !== undefined
      ) {
        items.push({
          documentId: document.documentId,
          spaceId: document.spaceId,
          documentKind: "file",
          locale: "",
          title: document.title ?? document.file.originalFilename,
          reviewRevision: document.file.reviewVersion,
          approvedRevision: document.file.approvedVersion ?? null,
          ...(document.file.assignedReviewerUserId !== undefined
            ? {
                assignedReviewerUserId: document.file.assignedReviewerUserId,
              }
            : {}),
          ...(document.file.assignedReviewerDisplayName !== undefined
            ? {
                assignedReviewerDisplayName:
                  document.file.assignedReviewerDisplayName,
              }
            : {}),
        });
      }
      continue;
    }
    for (const variant of document.variants) {
      if (variant.editorialState !== "in_review") continue;
      if (
        variant.reviewRevision === null ||
        variant.reviewRevision === undefined
      )
        continue;
      items.push({
        documentId: document.documentId,
        spaceId: document.spaceId,
        locale: variant.locale,
        title: variant.title,
        reviewRevision: variant.reviewRevision,
        approvedRevision: variant.approvedRevision,
        ...(variant.assignedReviewerUserId !== undefined
          ? { assignedReviewerUserId: variant.assignedReviewerUserId }
          : {}),
        ...(variant.assignedReviewerDisplayName !== undefined
          ? {
              assignedReviewerDisplayName: variant.assignedReviewerDisplayName,
            }
          : {}),
        ...(variant.unresolvedAnnotationCount !== undefined
          ? { unresolvedAnnotationCount: variant.unresolvedAnnotationCount }
          : {}),
      });
    }
  }
  return items;
}

export interface OverviewCounts {
  documents: number;
  snippets: number;
  spaces: number;
  /** FAQ 计数（Phase 5 已开放）：与侧栏徽标同一口径的全量分页计数。 */
  faq: number;
  /** API 定义计数（Phase 6 已开放）：lifecycle=all 全量分页计数。 */
  apiDefinitions: number;
  /** 素材计数（总览不展示，但 Onboarding 复用同一份聚合，避免再读列表）。 */
  assets: number;
  /** 成员名册在总览只有入口，没有人数。 */
  members: null;
}

export function overviewCounts(
  documents: CoreDocument[],
  snippets: CoreSnippet[],
  spaces: CoreSpace[],
  faqCount: number,
  apiDefinitionCount: number,
  assetCount = 0,
): OverviewCounts {
  return {
    documents: documents.length,
    snippets: snippets.length,
    spaces: spaces.length,
    faq: faqCount,
    apiDefinitions: apiDefinitionCount,
    assets: assetCount,
    members: null,
  };
}

/** 总览"我的待审"只展示受限前 N 条；总数来自 counts 的待审计数。 */
export const OVERVIEW_PENDING_REVIEW_LIMIT = 5;

export interface OverviewAggregate {
  project: CoreProject;
  counts: OverviewCounts;
  /** 当前账号授权可见的待审修订总数（来源：ProjectCounts.pendingReviewDocuments）。 */
  pendingReviewTotal: number;
  /** 当前账号被指派待审的文档数（来源：ProjectCounts.assignedToMeDocuments）。 */
  assignedToMeTotal?: number;
  /** 受限前 N 条待审列表，供"我的待审"渲染。 */
  pendingReviews: PendingReviewItem[];
  sites: SiteSlotState[];
  /** 轻量空间名表（同一页读取，供待审列表与引导复用）。 */
  spaces: CoreSpace[];
  spaceNames: Map<string, string>;
}

/** Wave 1 `/counts` 是唯一的总览计数口径，成员数按冻结决定仍不展示。 */
export function projectCountsToOverviewCounts(
  counts: CoreProjectCounts,
): OverviewCounts {
  return {
    documents: counts.documents,
    snippets: counts.snippets,
    spaces: counts.spaces,
    faq: counts.faqs,
    apiDefinitions: counts.apiDefinitions,
    assets: counts.assets,
    members: null,
  };
}

export function buildOverviewAggregate(input: {
  project: CoreProject;
  spaces: CoreSpace[];
  documents: CoreDocument[];
  snippets: CoreSnippet[];
  faqCount: number;
  apiDefinitionCount: number;
  sites?: Site[];
  pins?: SitePins;
  /** `/counts` 口径覆盖（HTTP 模式使用，fixture 仍可从数组推导）。 */
  counts?: OverviewCounts;
  pendingReviewTotal?: number;
  assignedToMeTotal?: number;
  pendingReviewLimit?: number;
}): OverviewAggregate {
  const pendingReviews = collectPendingReviews(input.documents).slice(
    0,
    input.pendingReviewLimit ?? Number.POSITIVE_INFINITY,
  );
  return {
    project: input.project,
    counts:
      input.counts ??
      overviewCounts(
        input.documents,
        input.snippets,
        input.spaces,
        input.faqCount,
        input.apiDefinitionCount,
      ),
    pendingReviewTotal:
      input.pendingReviewTotal ?? collectPendingReviews(input.documents).length,
    ...(input.assignedToMeTotal !== undefined
      ? { assignedToMeTotal: input.assignedToMeTotal }
      : {}),
    pendingReviews,
    sites:
      input.sites && input.pins
        ? overviewSites(input.sites, input.pins).map((slot) =>
            slot.site
              ? {
                  slot: slot.slot,
                  available: true as const,
                  site: slot.site,
                  pinned: slot.pinned,
                }
              : {
                  slot: slot.slot,
                  available: false as const,
                  reason: "site_slot_empty" as const,
                  phase: 3 as const,
                },
          )
        : siteCardSlots(),
    spaces: input.spaces,
    spaceNames: new Map(input.spaces.map((s) => [s.spaceId, s.name])),
  };
}

export interface OverviewService {
  readonly demo: boolean;
  /** 一次聚合读取；任一失败抛带 status 的错误，整页如实呈现。 */
  load(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<OverviewAggregate>>;
}

// --------------------------------------------------------------------------
// HTTP Implementation against the formal OpenAPI 0.11.0 contract
// --------------------------------------------------------------------------

export class HttpOverviewService implements OverviewService {
  readonly demo = false;
  private readonly baseUrl: string;
  private readonly getHeaders: () => Record<string, string>;

  constructor(
    baseUrl = "/api/v1",
    getHeaders: () => Record<string, string> = () => ({}),
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.getHeaders = getHeaders;
  }

  private async request<T>(endpoint: string, signal?: AbortSignal): Promise<T> {
    const url = `${this.baseUrl}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
    const { data } = await requestJson<T>(url, {
      headers: { ...this.getHeaders() },
      signal,
      errorFactory: overviewHttpError,
      cacheTtlMs: DEFAULT_SHARED_CACHE_TTL_MS,
    });
    return data;
  }

  /**
   * P8-T016: six permission-filtered reads replace the old "全量翻页聚合".
   * Project context, counts, the lightweight Space name page, site slots,
   * pinned sites and the first N pending reviews are the only cold-start
   * requests; the governance marker and onboarding details stay deferred.
   */
  async load(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<OverviewAggregate>> {
    const id = encodeURIComponent(projectId);
    // Canonicalize with the Project shell's lightweight Space page URL so the
    // shared request layer joins one read instead of issuing a second copy.
    const spacesQuery = new URLSearchParams({
      limit: "100",
    });
    const sitesQuery = new URLSearchParams({ limit: "50" });
    const pendingQuery = new URLSearchParams({
      editorialState: "in_review",
      limit: String(OVERVIEW_PENDING_REVIEW_LIMIT),
    });
    const [project, counts, spacePage, sitePage, pins, pendingPage] =
      await Promise.all([
        this.request<CoreProject>(`/projects/${id}`, signal),
        this.request<CoreProjectCounts>(`/projects/${id}/counts`, signal),
        this.request<{ items: CoreSpace[]; nextCursor: string | null }>(
          `/projects/${id}/spaces?${spacesQuery.toString()}`,
          signal,
        ),
        this.request<{ items: Site[]; nextCursor: string | null }>(
          `/projects/${id}/sites?${sitesQuery.toString()}`,
          signal,
        ),
        this.request<SitePins>(`/projects/${id}/site-pins`, signal),
        this.request<{ items: CoreDocument[]; nextCursor: string | null }>(
          `/projects/${id}/documents?${pendingQuery.toString()}`,
          signal,
        ),
      ]);
    signal?.throwIfAborted();
    const aggregate = buildOverviewAggregate({
      project,
      spaces: spacePage.items,
      documents: pendingPage.items,
      snippets: [],
      faqCount: counts.faqs,
      apiDefinitionCount: counts.apiDefinitions,
      sites: sitePage.items,
      pins,
      counts: projectCountsToOverviewCounts(counts),
      pendingReviewTotal: counts.pendingReviewDocuments,
      ...(counts.assignedToMeDocuments !== undefined
        ? { assignedToMeTotal: counts.assignedToMeDocuments }
        : {}),
      pendingReviewLimit: OVERVIEW_PENDING_REVIEW_LIMIT,
    });
    return { value: aggregate, etag: "" };
  }
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type { FixtureOverviewService } from "../fixtures/services/overviewServiceFixture.ts";
