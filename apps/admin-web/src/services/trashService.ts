import { createCoreClient, type components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
import type { CoreApiDefinition } from "./apiDefinitionService.ts";
import type { CoreDocument } from "./coreApiTypes.ts";
import type { CoreFaq } from "./faqService.ts";
import { apiFetch, DEFAULT_API_BASE_URL } from "./http.ts";

type Schemas = components["schemas"];

export type ChildrenDeletionStrategy = Schemas["ChildrenDeletionStrategy"];
export type SiteDeletionBindingKind = Schemas["SiteDeletionBindingKind"];
export type SiteDeletionBinding = Schemas["SiteDeletionBinding"];
export type ConfirmTrashActionRequest = Schemas["ConfirmTrashActionRequest"];

export type DeletedDocumentVariantSummary =
  Schemas["DeletedDocumentVariantSummary"];
export type DeletedFaqVariantSummary = Schemas["DeletedFaqVariantSummary"];

export type DocumentDeletePreflight = Schemas["DocumentDeletePreflight"];
export type DeleteDocumentRequest = Schemas["DeleteDocumentRequest"];
export type DeleteDocumentResult = Schemas["DeleteDocumentResult"];
export type RestoreDocumentRequest = Schemas["RestoreDocumentRequest"];
export type TrashedDocumentItem = Schemas["TrashedDocumentItem"];
export type TrashedDocumentVariantItem = Schemas["TrashedDocumentVariantItem"];
export type SpaceTrashList = Schemas["SpaceTrashList"];
export type EmptySpaceTrashResult = Schemas["EmptySpaceTrashResult"];

export type DeleteFaqResult = Schemas["DeleteFaqResult"];
export type TrashedFaqItem = Schemas["TrashedFaqItem"];
export type TrashedFaqVariantItem = Schemas["TrashedFaqVariantItem"];
export type ProjectFaqTrashList = Schemas["ProjectFaqTrashList"];
export type EmptyProjectFaqTrashResult = Schemas["EmptyProjectFaqTrashResult"];

export type ApiDefinitionDeletePreflight =
  Schemas["ApiDefinitionDeletePreflight"];
export type DeleteApiDefinitionRequest = Schemas["DeleteApiDefinitionRequest"];
export type DeleteApiDefinitionResult = Schemas["DeleteApiDefinitionResult"];
export type TrashedApiDefinitionItem = Schemas["TrashedApiDefinitionItem"];
export type ProjectApiDefinitionTrashList =
  Schemas["ProjectApiDefinitionTrashList"];
export type EmptyProjectApiDefinitionTrashResult =
  Schemas["EmptyProjectApiDefinitionTrashResult"];

export interface TrashProblemBody {
  code?: string;
  title?: string;
  detail?: string;
  status?: number;
  bindings?: SiteDeletionBinding[];
  canForceUnbindSites?: boolean;
  errors?: { pointer?: string; code?: string }[];
}

export class TrashServiceError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly bindings?: SiteDeletionBinding[];
  readonly canForceUnbindSites?: boolean;
  readonly body: unknown;
  readonly url?: string;

  constructor(
    status: number,
    message: string,
    options: {
      code?: string;
      bindings?: SiteDeletionBinding[];
      canForceUnbindSites?: boolean;
      body?: unknown;
      url?: string;
    } = {},
  ) {
    super(message);
    this.name = "TrashServiceError";
    this.status = status;
    this.code = options.code;
    this.bindings = options.bindings;
    this.canForceUnbindSites = options.canForceUnbindSites;
    this.body = options.body;
    this.url = options.url;
  }
}

export function trashHttpError(
  status: number,
  body: unknown,
  url?: string,
): TrashServiceError {
  const problem = (body ?? {}) as TrashProblemBody;
  const code = problem.code;
  const bindings = Array.isArray(problem.bindings)
    ? problem.bindings
    : undefined;
  const canForceUnbindSites =
    typeof problem.canForceUnbindSites === "boolean"
      ? problem.canForceUnbindSites
      : undefined;

  let message: string;
  switch (code) {
    case "NODE_IN_USE": {
      const siteCount = new Set((bindings ?? []).map((b) => b.siteId)).size;
      message =
        siteCount > 0
          ? `该内容正被 ${siteCount} 个活跃站点引用（409），需先在站点配置中解除绑定，或由有权限的管理员勾选强制解绑。`
          : "该内容正被活跃站点显式引用（409），默认禁止删除。";
      break;
    }
    case "LAST_ACTIVE_VARIANT":
      message =
        "至少需保留 1 个活跃语言变体（409）；如需移除整篇内容，请改用「删除文档」或「删除 FAQ」。";
      break;
    case "ALREADY_IN_TRASH":
      message = "目标已在回收站中（409），请刷新当前列表。";
      break;
    case "NOT_IN_TRASH":
      message = "目标不在回收站中（409），无法执行还原或彻底删除。";
      break;
    case "ARCHIVED":
      message = "所属项目或知识空间已归档冻结（409），所有删除与恢复均不可用。";
      break;
    case "RESOURCE_CONFLICT":
      message =
        "目标内容或目录结构已被他人修改（412 ETag 冲突），请刷新后重试。";
      break;
    case "PRECONDITION_REQUIRED":
      message = "缺少强 If-Match 前置校验（428），请重新加载目标后再提交。";
      break;
    case "FORBIDDEN":
      message =
        "当前账号权限不足（403）：删除或恢复需内容编辑权限，强制解绑站点还需站点管理权限。";
      break;
    case "NOT_FOUND":
      message = "目标不存在或不可见（同形 404）。";
      break;
    default:
      if (status === 401) {
        message = "登录凭证缺失或已过期（401），请重新登录。";
      } else if (status === 403) {
        message =
          "当前账号权限不足（403）：删除或恢复需内容编辑权限，强制解绑站点还需站点管理权限。";
      } else if (status === 404) {
        message = "目标不存在或不可见（404）。";
      } else if (status === 409) {
        message = "状态冲突（409），请刷新后确认目标状态。";
      } else if (status === 412) {
        message = "目标已被并发修改（412 ETag 冲突），请刷新后重试。";
      } else if (status === 422) {
        message = "请求参数未通过契约校验（422），请刷新后重试。";
      } else if (status === 428) {
        message = "缺少强 If-Match 校验条件（428），请刷新后重试。";
      } else {
        message = `操作失败（HTTP ${status}）。`;
      }
  }

  return new TrashServiceError(status, message, {
    code,
    bindings,
    canForceUnbindSites,
    body,
    url,
  });
}

export function describeSiteBindingKind(kind: SiteDeletionBindingKind): string {
  switch (kind) {
    case "site_source_subtree":
      return "内容来源 subtree";
    case "site_navigation_subtree":
      return "站点导航 subtree";
    case "site_navigation_page":
      return "站点导航 page";
    case "site_source_api_definition":
      return "API 来源";
  }
}

export interface TrashService {
  readonly demo: boolean;

  // Document & Space Trash
  getDocumentDeletePreflight(
    documentId: string,
    childrenStrategy?: ChildrenDeletionStrategy,
    signal?: AbortSignal,
  ): Promise<DocumentDeletePreflight>;
  deleteDocument(
    documentId: string,
    etag: string,
    request?: DeleteDocumentRequest,
  ): Promise<DeleteDocumentResult>;
  restoreDocument(
    documentId: string,
    etag: string,
    request?: RestoreDocumentRequest,
  ): Promise<Tagged<CoreDocument>>;
  purgeDocument(documentId: string, etag: string): Promise<void>;
  deleteDocumentVariant(
    documentId: string,
    locale: string,
    etag: string,
  ): Promise<Tagged<CoreDocument>>;
  restoreDocumentVariant(
    documentId: string,
    locale: string,
    etag: string,
  ): Promise<Tagged<CoreDocument>>;
  purgeDocumentVariant(
    documentId: string,
    locale: string,
    etag: string,
  ): Promise<void>;
  listSpaceTrash(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<SpaceTrashList>;
  emptySpaceTrash(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<EmptySpaceTrashResult>;

  // FAQ Trash
  deleteFaq(faqId: string, etag: string): Promise<DeleteFaqResult>;
  restoreFaq(faqId: string, etag: string): Promise<Tagged<CoreFaq>>;
  purgeFaq(faqId: string, etag: string): Promise<void>;
  deleteFaqVariant(
    faqId: string,
    locale: string,
    etag: string,
  ): Promise<Tagged<CoreFaq>>;
  restoreFaqVariant(
    faqId: string,
    locale: string,
    etag: string,
  ): Promise<Tagged<CoreFaq>>;
  purgeFaqVariant(faqId: string, locale: string, etag: string): Promise<void>;
  listProjectFaqTrash(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<ProjectFaqTrashList>;
  emptyProjectFaqTrash(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<EmptyProjectFaqTrashResult>;

  // API Definition Trash
  getApiDefinitionDeletePreflight(
    apiDefinitionId: string,
    signal?: AbortSignal,
  ): Promise<ApiDefinitionDeletePreflight>;
  deleteApiDefinition(
    apiDefinitionId: string,
    etag: string,
    request?: DeleteApiDefinitionRequest,
  ): Promise<DeleteApiDefinitionResult>;
  restoreApiDefinition(
    apiDefinitionId: string,
    etag: string,
  ): Promise<Tagged<CoreApiDefinition>>;
  purgeApiDefinition(apiDefinitionId: string, etag: string): Promise<void>;
  listProjectApiDefinitionTrash(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<ProjectApiDefinitionTrashList>;
  emptyProjectApiDefinitionTrash(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<EmptyProjectApiDefinitionTrashResult>;
}

function unwrapData<T>(
  data: T | undefined,
  error: unknown,
  response: Response,
): T {
  if (!response.ok || error !== undefined || data === undefined) {
    throw trashHttpError(response.status || 500, error, response.url);
  }
  return data;
}

function unwrapTagged<T>(
  data: T | undefined,
  error: unknown,
  response: Response,
): Tagged<T> {
  const value = unwrapData(data, error, response);
  const etag = response.headers.get("ETag") ?? "";
  return { value, etag };
}

function unwrapNoContent(error: unknown, response: Response): void {
  if (!response.ok || error !== undefined) {
    throw trashHttpError(response.status || 500, error, response.url);
  }
}

export class HttpTrashService implements TrashService {
  readonly demo = false;
  private readonly client: ReturnType<typeof createCoreClient>;
  private readonly getHeaders?: () => HeadersInit;

  constructor(
    baseUrl: string = DEFAULT_API_BASE_URL,
    getHeaders?: () => HeadersInit,
  ) {
    this.getHeaders = getHeaders;
    this.client = createCoreClient({
      baseUrl: baseUrl.replace(/\/+$/, ""),
      fetch: (request) => {
        if (!this.getHeaders) return apiFetch(request);
        const merged = new Headers(this.getHeaders());
        request.headers.forEach((v, k) => merged.set(k, v));
        return apiFetch(new Request(request, { headers: merged }));
      },
    });
  }

  async getDocumentDeletePreflight(
    documentId: string,
    childrenStrategy?: ChildrenDeletionStrategy,
    signal?: AbortSignal,
  ): Promise<DocumentDeletePreflight> {
    const { data, error, response } = await this.client.GET(
      "/documents/{documentId}/delete-preflight",
      {
        params: {
          path: { documentId },
          query: childrenStrategy ? { childrenStrategy } : undefined,
        },
        signal,
      },
    );
    return unwrapData(data, error, response);
  }

  async deleteDocument(
    documentId: string,
    etag: string,
    request: DeleteDocumentRequest = {
      childrenStrategy: "promote",
      force: false,
    },
  ): Promise<DeleteDocumentResult> {
    const { data, error, response } = await this.client.DELETE(
      "/documents/{documentId}",
      {
        params: {
          path: { documentId },
          header: { "If-Match": etag },
        },
        body: request,
      },
    );
    return unwrapData(data, error, response);
  }

  async restoreDocument(
    documentId: string,
    etag: string,
    request?: RestoreDocumentRequest,
  ): Promise<Tagged<CoreDocument>> {
    const { data, error, response } = await this.client.POST(
      "/documents/{documentId}/restore",
      {
        params: {
          path: { documentId },
          header: { "If-Match": etag },
        },
        ...(request ? { body: request } : {}),
      },
    );
    return unwrapTagged(data, error, response);
  }

  async purgeDocument(documentId: string, etag: string): Promise<void> {
    const { error, response } = await this.client.DELETE(
      "/documents/{documentId}/purge",
      {
        params: {
          path: { documentId },
          header: { "If-Match": etag },
        },
        body: { confirm: true },
      },
    );
    unwrapNoContent(error, response);
  }

  async deleteDocumentVariant(
    documentId: string,
    locale: string,
    etag: string,
  ): Promise<Tagged<CoreDocument>> {
    const { data, error, response } = await this.client.DELETE(
      "/documents/{documentId}/variants/{locale}",
      {
        params: {
          path: { documentId, locale },
          header: { "If-Match": etag },
        },
      },
    );
    return unwrapTagged(data, error, response);
  }

  async restoreDocumentVariant(
    documentId: string,
    locale: string,
    etag: string,
  ): Promise<Tagged<CoreDocument>> {
    const { data, error, response } = await this.client.POST(
      "/documents/{documentId}/variants/{locale}/restore",
      {
        params: {
          path: { documentId, locale },
          header: { "If-Match": etag },
        },
      },
    );
    return unwrapTagged(data, error, response);
  }

  async purgeDocumentVariant(
    documentId: string,
    locale: string,
    etag: string,
  ): Promise<void> {
    const { error, response } = await this.client.DELETE(
      "/documents/{documentId}/variants/{locale}/purge",
      {
        params: {
          path: { documentId, locale },
          header: { "If-Match": etag },
        },
        body: { confirm: true },
      },
    );
    unwrapNoContent(error, response);
  }

  async listSpaceTrash(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<SpaceTrashList> {
    const { data, error, response } = await this.client.GET(
      "/spaces/{spaceId}/trash",
      {
        params: { path: { spaceId } },
        signal,
      },
    );
    return unwrapData(data, error, response);
  }

  async emptySpaceTrash(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<EmptySpaceTrashResult> {
    const { data, error, response } = await this.client.POST(
      "/spaces/{spaceId}/trash/empty",
      {
        params: { path: { spaceId } },
        body: { confirm: true },
        signal,
      },
    );
    return unwrapData(data, error, response);
  }

  async deleteFaq(faqId: string, etag: string): Promise<DeleteFaqResult> {
    const { data, error, response } = await this.client.DELETE(
      "/faqs/{faqId}",
      {
        params: {
          path: { faqId },
          header: { "If-Match": etag },
        },
      },
    );
    return unwrapData(data, error, response);
  }

  async restoreFaq(faqId: string, etag: string): Promise<Tagged<CoreFaq>> {
    const { data, error, response } = await this.client.POST(
      "/faqs/{faqId}/restore",
      {
        params: {
          path: { faqId },
          header: { "If-Match": etag },
        },
      },
    );
    return unwrapTagged(data, error, response);
  }

  async purgeFaq(faqId: string, etag: string): Promise<void> {
    const { error, response } = await this.client.DELETE(
      "/faqs/{faqId}/purge",
      {
        params: {
          path: { faqId },
          header: { "If-Match": etag },
        },
        body: { confirm: true },
      },
    );
    unwrapNoContent(error, response);
  }

  async deleteFaqVariant(
    faqId: string,
    locale: string,
    etag: string,
  ): Promise<Tagged<CoreFaq>> {
    const { data, error, response } = await this.client.DELETE(
      "/faqs/{faqId}/variants/{locale}",
      {
        params: {
          path: { faqId, locale },
          header: { "If-Match": etag },
        },
      },
    );
    return unwrapTagged(data, error, response);
  }

  async restoreFaqVariant(
    faqId: string,
    locale: string,
    etag: string,
  ): Promise<Tagged<CoreFaq>> {
    const { data, error, response } = await this.client.POST(
      "/faqs/{faqId}/variants/{locale}/restore",
      {
        params: {
          path: { faqId, locale },
          header: { "If-Match": etag },
        },
      },
    );
    return unwrapTagged(data, error, response);
  }

  async purgeFaqVariant(
    faqId: string,
    locale: string,
    etag: string,
  ): Promise<void> {
    const { error, response } = await this.client.DELETE(
      "/faqs/{faqId}/variants/{locale}/purge",
      {
        params: {
          path: { faqId, locale },
          header: { "If-Match": etag },
        },
        body: { confirm: true },
      },
    );
    unwrapNoContent(error, response);
  }

  async listProjectFaqTrash(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<ProjectFaqTrashList> {
    const { data, error, response } = await this.client.GET(
      "/projects/{projectId}/faqs/trash",
      {
        params: { path: { projectId } },
        signal,
      },
    );
    return unwrapData(data, error, response);
  }

  async emptyProjectFaqTrash(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<EmptyProjectFaqTrashResult> {
    const { data, error, response } = await this.client.POST(
      "/projects/{projectId}/faqs/trash/empty",
      {
        params: { path: { projectId } },
        body: { confirm: true },
        signal,
      },
    );
    return unwrapData(data, error, response);
  }

  async getApiDefinitionDeletePreflight(
    apiDefinitionId: string,
    signal?: AbortSignal,
  ): Promise<ApiDefinitionDeletePreflight> {
    const { data, error, response } = await this.client.GET(
      "/api-definitions/{apiDefinitionId}/delete-preflight",
      {
        params: { path: { apiDefinitionId } },
        signal,
      },
    );
    return unwrapData(data, error, response);
  }

  async deleteApiDefinition(
    apiDefinitionId: string,
    etag: string,
    request: DeleteApiDefinitionRequest = { force: false },
  ): Promise<DeleteApiDefinitionResult> {
    const { data, error, response } = await this.client.DELETE(
      "/api-definitions/{apiDefinitionId}",
      {
        params: {
          path: { apiDefinitionId },
          header: { "If-Match": etag },
        },
        body: request,
      },
    );
    return unwrapData(data, error, response);
  }

  async restoreApiDefinition(
    apiDefinitionId: string,
    etag: string,
  ): Promise<Tagged<CoreApiDefinition>> {
    const { data, error, response } = await this.client.POST(
      "/api-definitions/{apiDefinitionId}/restore",
      {
        params: {
          path: { apiDefinitionId },
          header: { "If-Match": etag },
        },
      },
    );
    return unwrapTagged(data, error, response);
  }

  async purgeApiDefinition(
    apiDefinitionId: string,
    etag: string,
  ): Promise<void> {
    const { error, response } = await this.client.DELETE(
      "/api-definitions/{apiDefinitionId}/purge",
      {
        params: {
          path: { apiDefinitionId },
          header: { "If-Match": etag },
        },
        body: { confirm: true },
      },
    );
    unwrapNoContent(error, response);
  }

  async listProjectApiDefinitionTrash(
    projectId: string,
  ): Promise<ProjectApiDefinitionTrashList> {
    const { data, error, response } = await this.client.GET(
      "/projects/{projectId}/api-definitions/trash",
      {
        params: { path: { projectId } },
      },
    );
    return unwrapData(data, error, response);
  }

  async emptyProjectApiDefinitionTrash(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<EmptyProjectApiDefinitionTrashResult> {
    const { data, error, response } = await this.client.POST(
      "/projects/{projectId}/api-definitions/trash/empty",
      {
        params: { path: { projectId } },
        body: { confirm: true },
        signal,
      },
    );
    return unwrapData(data, error, response);
  }
}

export class FixtureTrashService implements TrashService {
  readonly demo = true;
  private readonly spaceTrash = new Map<string, SpaceTrashList>();
  private readonly faqTrash = new Map<string, ProjectFaqTrashList>();
  private readonly apiTrash = new Map<string, ProjectApiDefinitionTrashList>();

  seedSpaceTrash(list: SpaceTrashList) {
    this.spaceTrash.set(list.spaceId, structuredClone(list));
  }

  seedFaqTrash(list: ProjectFaqTrashList) {
    this.faqTrash.set(list.projectId, structuredClone(list));
  }

  seedApiTrash(list: ProjectApiDefinitionTrashList) {
    this.apiTrash.set(list.projectId, structuredClone(list));
  }

  async getDocumentDeletePreflight(
    documentId: string,
    childrenStrategy: ChildrenDeletionStrategy = "promote",
  ): Promise<DocumentDeletePreflight> {
    return {
      documentId,
      childrenStrategy,
      directChildCount: 0,
      descendantCount: 0,
      hasHiddenOrUnauthorizedDescendants: false,
      referencingDocumentCount: 0,
      activeSiteBindings: [],
      canForceUnbindSites: true,
    };
  }

  async deleteDocument(
    documentId: string,
    _etag: string,
    _request?: DeleteDocumentRequest,
  ): Promise<DeleteDocumentResult> {
    return {
      documentId,
      trashedCount: 1,
      promotedChildCount: 0,
      unboundSiteIds: [],
      deletedAt: new Date().toISOString(),
    };
  }

  async restoreDocument(
    documentId: string,
    _etag: string,
    request?: RestoreDocumentRequest,
  ): Promise<Tagged<CoreDocument>> {
    for (const trash of this.spaceTrash.values()) {
      const idx = trash.documents.findIndex((d) => d.documentId === documentId);
      if (idx >= 0) {
        const [item] = trash.documents.splice(idx, 1);
        return {
          etag: `"doc-${documentId}-restored"`,
          value: {
            documentId: item.documentId,
            projectId: item.projectId,
            spaceId: item.spaceId,
            slug: item.slug ?? "restored-doc",
            parentNodeId: request?.parentNodeId ?? item.deletedFromParentNodeId,
            position: 1,
            ancestorPath: [],
            variants: item.locales.map((locale) => ({
              locale,
              title: item.title,
              editorialState: "draft",
              approvedRevision: null,
              reviewRevision: null,
            })),
            authorization: item.authorization,
          },
        };
      }
    }
    throw trashHttpError(404, { code: "NOT_FOUND" });
  }

  async purgeDocument(documentId: string, _etag: string): Promise<void> {
    for (const trash of this.spaceTrash.values()) {
      const idx = trash.documents.findIndex((d) => d.documentId === documentId);
      if (idx >= 0) {
        trash.documents.splice(idx, 1);
        return;
      }
    }
  }

  async deleteDocumentVariant(
    documentId: string,
    _locale: string,
    _etag: string,
  ): Promise<Tagged<CoreDocument>> {
    throw trashHttpError(404, { code: "NOT_FOUND", target: documentId });
  }

  async restoreDocumentVariant(
    documentId: string,
    locale: string,
    _etag: string,
  ): Promise<Tagged<CoreDocument>> {
    for (const trash of this.spaceTrash.values()) {
      const idx = trash.variants.findIndex(
        (v) => v.documentId === documentId && v.locale === locale,
      );
      if (idx >= 0) {
        const [item] = trash.variants.splice(idx, 1);
        return {
          etag: `"doc-${documentId}-var-restored"`,
          value: {
            documentId: item.documentId,
            projectId: item.projectId,
            spaceId: item.spaceId,
            parentNodeId: null,
            position: 1,
            ancestorPath: [],
            variants: [
              {
                locale: item.locale,
                title: item.title,
                editorialState: "draft",
                approvedRevision: null,
                reviewRevision: null,
              },
            ],
            authorization: {
              principalId: "user-demo",
              organizationId: "org-1",
              projectId: item.projectId,
              spaceId: item.spaceId,
              role: "administrator",
            },
          },
        };
      }
    }
    throw trashHttpError(404, { code: "NOT_FOUND" });
  }

  async purgeDocumentVariant(
    documentId: string,
    locale: string,
    _etag: string,
  ): Promise<void> {
    for (const trash of this.spaceTrash.values()) {
      const idx = trash.variants.findIndex(
        (v) => v.documentId === documentId && v.locale === locale,
      );
      if (idx >= 0) {
        trash.variants.splice(idx, 1);
        return;
      }
    }
  }

  async listSpaceTrash(spaceId: string): Promise<SpaceTrashList> {
    const existing = this.spaceTrash.get(spaceId);
    if (existing) return structuredClone(existing);
    return {
      spaceId,
      projectId: "project-airplm",
      documents: [],
      variants: [],
    };
  }

  async emptySpaceTrash(spaceId: string): Promise<EmptySpaceTrashResult> {
    const existing = this.spaceTrash.get(spaceId);
    if (!existing) {
      return {
        spaceId,
        purgedDocuments: 0,
        purgedVariants: 0,
        skippedCount: 0,
      };
    }
    const purgedDocuments = existing.documents.length;
    const purgedVariants = existing.variants.length;
    existing.documents = [];
    existing.variants = [];
    return {
      spaceId,
      purgedDocuments,
      purgedVariants,
      skippedCount: 0,
    };
  }

  async deleteFaq(faqId: string, _etag: string): Promise<DeleteFaqResult> {
    return { faqId, deletedAt: new Date().toISOString() };
  }

  async restoreFaq(faqId: string, _etag: string): Promise<Tagged<CoreFaq>> {
    for (const trash of this.faqTrash.values()) {
      const idx = trash.faqs.findIndex((f) => f.faqId === faqId);
      if (idx >= 0) {
        const [item] = trash.faqs.splice(idx, 1);
        return {
          etag: `"faq-${faqId}-restored"`,
          value: {
            faqId: item.faqId,
            projectId: item.projectId,
            locales: item.locales,
            authorization: item.authorization,
          },
        };
      }
    }
    throw trashHttpError(404, { code: "NOT_FOUND" });
  }

  async purgeFaq(faqId: string, _etag: string): Promise<void> {
    for (const trash of this.faqTrash.values()) {
      const idx = trash.faqs.findIndex((f) => f.faqId === faqId);
      if (idx >= 0) {
        trash.faqs.splice(idx, 1);
        return;
      }
    }
  }

  async deleteFaqVariant(
    faqId: string,
    _locale: string,
    _etag: string,
  ): Promise<Tagged<CoreFaq>> {
    throw trashHttpError(404, { code: "NOT_FOUND", target: faqId });
  }

  async restoreFaqVariant(
    faqId: string,
    locale: string,
    _etag: string,
  ): Promise<Tagged<CoreFaq>> {
    for (const trash of this.faqTrash.values()) {
      const idx = trash.variants.findIndex(
        (v) => v.faqId === faqId && v.locale === locale,
      );
      if (idx >= 0) {
        const [item] = trash.variants.splice(idx, 1);
        return {
          etag: `"faq-${faqId}-var-restored"`,
          value: {
            faqId: item.faqId,
            projectId: item.projectId,
            locales: [item.locale],
            authorization: {
              principalId: "user-demo",
              organizationId: "org-1",
              projectId: item.projectId,
              spaceId: null,
              role: "administrator",
            },
          },
        };
      }
    }
    throw trashHttpError(404, { code: "NOT_FOUND" });
  }

  async purgeFaqVariant(
    faqId: string,
    locale: string,
    _etag: string,
  ): Promise<void> {
    for (const trash of this.faqTrash.values()) {
      const idx = trash.variants.findIndex(
        (v) => v.faqId === faqId && v.locale === locale,
      );
      if (idx >= 0) {
        trash.variants.splice(idx, 1);
        return;
      }
    }
  }

  async listProjectFaqTrash(projectId: string): Promise<ProjectFaqTrashList> {
    const existing = this.faqTrash.get(projectId);
    if (existing) return structuredClone(existing);
    return { projectId, faqs: [], variants: [] };
  }

  async emptyProjectFaqTrash(
    projectId: string,
  ): Promise<EmptyProjectFaqTrashResult> {
    const existing = this.faqTrash.get(projectId);
    if (!existing) return { projectId, purgedFaqs: 0, purgedVariants: 0 };
    const purgedFaqs = existing.faqs.length;
    const purgedVariants = existing.variants.length;
    existing.faqs = [];
    existing.variants = [];
    return { projectId, purgedFaqs, purgedVariants };
  }

  async getApiDefinitionDeletePreflight(
    apiDefinitionId: string,
  ): Promise<ApiDefinitionDeletePreflight> {
    return {
      apiDefinitionId,
      revisionCount: 0,
      referencingDocumentCount: 0,
      activeSiteBindings: [],
      canForceUnbindSites: true,
    };
  }

  async deleteApiDefinition(
    apiDefinitionId: string,
    _etag: string,
    _request?: DeleteApiDefinitionRequest,
  ): Promise<DeleteApiDefinitionResult> {
    return {
      apiDefinitionId,
      unboundSiteIds: [],
      deletedAt: new Date().toISOString(),
    };
  }

  async restoreApiDefinition(
    apiDefinitionId: string,
    _etag: string,
  ): Promise<Tagged<CoreApiDefinition>> {
    for (const trash of this.apiTrash.values()) {
      const idx = trash.items.findIndex(
        (item) => item.apiDefinitionId === apiDefinitionId,
      );
      if (idx >= 0) {
        const [item] = trash.items.splice(idx, 1);
        return {
          etag: `"api-${apiDefinitionId}-restored"`,
          value: {
            apiDefinitionId: item.apiDefinitionId,
            projectId: item.projectId,
            slug: item.slug ?? "restored-api",
            name: item.name,
            description: "",
            lifecycle: item.lifecycle,
            revisionCount: item.revisionCount,
            latestRevision: null,
            ownerUserId: null,
            ownerTeamId: null,
            authorization: item.authorization,
            createdAt: item.deletedAt,
            updatedAt: new Date().toISOString(),
          },
        };
      }
    }
    throw trashHttpError(404, { code: "NOT_FOUND" });
  }

  async purgeApiDefinition(
    apiDefinitionId: string,
    _etag: string,
  ): Promise<void> {
    for (const trash of this.apiTrash.values()) {
      const idx = trash.items.findIndex(
        (item) => item.apiDefinitionId === apiDefinitionId,
      );
      if (idx >= 0) {
        trash.items.splice(idx, 1);
        return;
      }
    }
  }

  async listProjectApiDefinitionTrash(
    projectId: string,
  ): Promise<ProjectApiDefinitionTrashList> {
    const existing = this.apiTrash.get(projectId);
    if (existing) return structuredClone(existing);
    return { projectId, items: [] };
  }

  async emptyProjectApiDefinitionTrash(
    projectId: string,
  ): Promise<EmptyProjectApiDefinitionTrashResult> {
    const existing = this.apiTrash.get(projectId);
    if (!existing) return { projectId, purgedCount: 0 };
    const purgedCount = existing.items.length;
    existing.items = [];
    return { projectId, purgedCount };
  }
}
