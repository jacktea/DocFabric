import { demoServices } from "./demoServices.ts";
import { createCoreClient, type components } from "@docfabric/core-client";
import { apiFetch, DEFAULT_API_BASE_URL, NO_HEADERS } from "./http.ts";
import { randomId } from "../utils/randomId.ts";

export type Schemas = components["schemas"];

export type DocumentAnnotationThreadStatus =
  Schemas["DocumentAnnotationThreadStatus"];
export type DocumentAnnotationThreadStatusFilter =
  Schemas["DocumentAnnotationThreadStatusFilter"];
export type DocumentAnnotationAnchorKind =
  Schemas["DocumentAnnotationAnchorKind"];
export type DocumentAnnotationTextRangeAnchor =
  Schemas["DocumentAnnotationTextRangeAnchor"];
export type DocumentAnnotationBlockAnchor =
  Schemas["DocumentAnnotationBlockAnchor"];
export type DocumentAnnotationAnchor = Schemas["DocumentAnnotationAnchor"];
export type DocumentAnnotationAnchorContextSource =
  Schemas["DocumentAnnotationAnchorContextSource"];
export type DocumentAnnotationAnchorContext =
  Schemas["DocumentAnnotationAnchorContext"];
export type DocumentAnnotationComment = Schemas["DocumentAnnotationComment"];
export type DocumentAnnotationThread = Schemas["DocumentAnnotationThread"];
export type DocumentAnnotationThreadList =
  Schemas["DocumentAnnotationThreadList"];
export type CreateDocumentAnnotationThreadRequest =
  Schemas["CreateDocumentAnnotationThreadRequest"];
export type CreateDocumentAnnotationCommentRequest =
  Schemas["CreateDocumentAnnotationCommentRequest"];
export type UpdateDocumentAnnotationCommentRequest =
  Schemas["UpdateDocumentAnnotationCommentRequest"];
export type DocumentAnnotationMentionCandidateList =
  Schemas["DocumentAnnotationMentionCandidateList"];
export type AnnotationInboxScope = Schemas["AnnotationInboxScope"];
export type AnnotationInboxList = Schemas["AnnotationInboxList"];
export type MarkProjectAnnotationInboxReadRequest =
  Schemas["MarkProjectAnnotationInboxReadRequest"];
export type MarkProjectAnnotationInboxReadResponse =
  Schemas["MarkProjectAnnotationInboxReadResponse"];

export interface TaggedAnnotation<T> {
  value: T;
  etag: string;
}

export type AnnotationProblemBody = Schemas["Problem"] &
  Partial<Pick<Schemas["InvalidProblem"], "errors">> &
  Partial<
    Pick<Schemas["AnnotationMentionForbiddenProblem"], "forbiddenUserIds">
  > & {
    message?: string;
    detail?: string;
  };

export class AnnotationServiceError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly problem?: AnnotationProblemBody;
  readonly forbiddenUserIds?: string[];

  constructor(status: number, problem?: AnnotationProblemBody) {
    super(describeAnnotationProblem(status, problem));
    this.name = "AnnotationServiceError";
    this.status = status;
    this.code = problem?.code;
    this.problem = problem;
    this.forbiddenUserIds = Array.isArray(problem?.forbiddenUserIds)
      ? problem.forbiddenUserIds
      : undefined;
  }
}

export function describeAnnotationProblem(
  status: number,
  problem?: AnnotationProblemBody,
): string {
  switch (problem?.code) {
    case "UNAUTHENTICATED":
      return "登录已失效，请重新登录。";
    case "FORBIDDEN":
      return "当前账号无权执行该批注操作。";
    case "NOT_FOUND":
      return "目标文档、语言变体或批注线程不存在，或当前账号无访问权限。";
    case "ARCHIVED":
    case "ARCHIVE_READ_ONLY":
      return "项目、空间或文档处于归档状态，批注写入操作已冻结。";
    case "ANNOTATION_ROOT_COMMENT_UNDELETABLE":
      return "线程首条主评不可单独删除，请改用「删除整个批注线程」。";
    case "ANNOTATION_MENTION_FORBIDDEN":
      return "所选 @提及 成员无权访问该文档或已停用，请刷新候选列表后重试。";
    case "IDEMPOTENCY_KEY_REUSED":
      return "幂等键冲突，请刷新批注列表后重试。";
    case "IDEMPOTENCY_KEY_PENDING":
      return "同一批注请求正在处理中，请稍候。";
    case "RESOURCE_CONFLICT":
    case "PRECONDITION_FAILED":
      return "该批注内容已被其他成员更新（412 ETag 冲突），请刷新后重试。";
    case "PRECONDITION_REQUIRED":
      return "缺少 If-Match 版本标记，请刷新后重试。";
    case "VALIDATION_FAILED":
      return "批注输入不符合格式限制（正文限 1～4000 字符、@提及 最多 20 人）。";
    default:
      if (status === 401) return "登录已失效，请重新登录。";
      if (status === 403) return "当前账号无权执行该批注操作。";
      if (status === 404) return "目标文档或批注不存在（404）。";
      if (status === 409)
        return "当前状态冲突或已归档，无法提交批注变更（409）。";
      if (status === 412) return "该批注内容已被其他成员更新（412 并发冲突）。";
      if (status === 422) return "批注输入或 @提及 校验未通过（422）。";
      if (status === 428) return "缺少 If-Match 版本标记（428）。";
      return (
        problem?.detail ||
        problem?.message ||
        problem?.title ||
        `批注服务请求失败（HTTP ${status}）`
      );
  }
}

export interface AnnotationService {
  readonly demo: boolean;
  listThreads(
    documentId: string,
    locale: string,
    status?: DocumentAnnotationThreadStatusFilter,
    signal?: AbortSignal,
  ): Promise<DocumentAnnotationThreadList>;
  createThread(
    documentId: string,
    input: CreateDocumentAnnotationThreadRequest,
    idempotencyKey?: string,
  ): Promise<TaggedAnnotation<DocumentAnnotationThread>>;
  getThread(
    documentId: string,
    threadId: string,
    signal?: AbortSignal,
  ): Promise<TaggedAnnotation<DocumentAnnotationThread>>;
  deleteThread(
    documentId: string,
    threadId: string,
    etag?: string,
  ): Promise<void>;
  createComment(
    documentId: string,
    threadId: string,
    input: CreateDocumentAnnotationCommentRequest,
    idempotencyKey?: string,
  ): Promise<TaggedAnnotation<DocumentAnnotationComment>>;
  updateComment(
    documentId: string,
    threadId: string,
    commentId: string,
    input: UpdateDocumentAnnotationCommentRequest,
    etag: string,
  ): Promise<TaggedAnnotation<DocumentAnnotationComment>>;
  deleteComment(
    documentId: string,
    threadId: string,
    commentId: string,
    etag?: string,
  ): Promise<void>;
  resolveThread(
    documentId: string,
    threadId: string,
    etag?: string,
  ): Promise<TaggedAnnotation<DocumentAnnotationThread>>;
  reopenThread(
    documentId: string,
    threadId: string,
    etag?: string,
  ): Promise<TaggedAnnotation<DocumentAnnotationThread>>;
  listMentionCandidates(
    documentId: string,
    options?: { q?: string; limit?: number; signal?: AbortSignal },
  ): Promise<DocumentAnnotationMentionCandidateList>;
  listProjectInbox(
    projectId: string,
    options?: {
      scope?: AnnotationInboxScope;
      status?: DocumentAnnotationThreadStatusFilter;
      unreadOnly?: boolean;
      cursor?: string;
      limit?: number;
      signal?: AbortSignal;
    },
  ): Promise<AnnotationInboxList>;
  markProjectInboxRead(
    projectId: string,
    input: MarkProjectAnnotationInboxReadRequest,
  ): Promise<MarkProjectAnnotationInboxReadResponse>;
}

function asProblemBody(error: unknown): AnnotationProblemBody | undefined {
  if (error && typeof error === "object") {
    return error as AnnotationProblemBody;
  }
  return undefined;
}

function unwrapData<T>(
  data: T | undefined,
  error: unknown,
  response: Response,
): T {
  if (!response.ok || error !== undefined || data === undefined) {
    throw new AnnotationServiceError(
      response.status || 500,
      asProblemBody(error),
    );
  }
  return data;
}

function unwrapTagged<T extends { etag?: string }>(
  data: T | undefined,
  error: unknown,
  response: Response,
): TaggedAnnotation<T> {
  const value = unwrapData(data, error, response);
  const etag = response.headers.get("ETag") ?? value.etag ?? "";
  return { value, etag };
}

function unwrapNoContent(error: unknown, response: Response): void {
  if (!response.ok || error !== undefined) {
    throw new AnnotationServiceError(
      response.status || 500,
      asProblemBody(error),
    );
  }
}

export class HttpAnnotationService implements AnnotationService {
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

  async listThreads(
    documentId: string,
    locale: string,
    status: DocumentAnnotationThreadStatusFilter = "all",
    signal?: AbortSignal,
  ): Promise<DocumentAnnotationThreadList> {
    const { data, error, response } = await this.client.GET(
      "/documents/{documentId}/annotation-threads",
      {
        params: {
          path: { documentId },
          query: { locale, status },
        },
        signal,
      },
    );
    return unwrapData(data, error, response);
  }

  async createThread(
    documentId: string,
    input: CreateDocumentAnnotationThreadRequest,
    idempotencyKey: string = randomId(),
  ): Promise<TaggedAnnotation<DocumentAnnotationThread>> {
    const { data, error, response } = await this.client.POST(
      "/documents/{documentId}/annotation-threads",
      {
        params: {
          path: { documentId },
          header: { "Idempotency-Key": idempotencyKey },
        },
        body: input,
      },
    );
    return unwrapTagged(data, error, response);
  }

  async getThread(
    documentId: string,
    threadId: string,
    signal?: AbortSignal,
  ): Promise<TaggedAnnotation<DocumentAnnotationThread>> {
    const { data, error, response } = await this.client.GET(
      "/documents/{documentId}/annotation-threads/{threadId}",
      {
        params: { path: { documentId, threadId } },
        signal,
      },
    );
    return unwrapTagged(data, error, response);
  }

  async deleteThread(
    documentId: string,
    threadId: string,
    etag?: string,
  ): Promise<void> {
    const { error, response } = await this.client.DELETE(
      "/documents/{documentId}/annotation-threads/{threadId}",
      {
        params: {
          path: { documentId, threadId },
          ...(etag ? { header: { "If-Match": etag } } : {}),
        },
      },
    );
    unwrapNoContent(error, response);
  }

  async createComment(
    documentId: string,
    threadId: string,
    input: CreateDocumentAnnotationCommentRequest,
    idempotencyKey: string = randomId(),
  ): Promise<TaggedAnnotation<DocumentAnnotationComment>> {
    const { data, error, response } = await this.client.POST(
      "/documents/{documentId}/annotation-threads/{threadId}/comments",
      {
        params: {
          path: { documentId, threadId },
          header: { "Idempotency-Key": idempotencyKey },
        },
        body: input,
      },
    );
    return unwrapTagged(data, error, response);
  }

  async updateComment(
    documentId: string,
    threadId: string,
    commentId: string,
    input: UpdateDocumentAnnotationCommentRequest,
    etag: string,
  ): Promise<TaggedAnnotation<DocumentAnnotationComment>> {
    const { data, error, response } = await this.client.PATCH(
      "/documents/{documentId}/annotation-threads/{threadId}/comments/{commentId}",
      {
        params: {
          path: { documentId, threadId, commentId },
          header: { "If-Match": etag },
        },
        body: input,
      },
    );
    return unwrapTagged(data, error, response);
  }

  async deleteComment(
    documentId: string,
    threadId: string,
    commentId: string,
    etag?: string,
  ): Promise<void> {
    const { error, response } = await this.client.DELETE(
      "/documents/{documentId}/annotation-threads/{threadId}/comments/{commentId}",
      {
        params: {
          path: { documentId, threadId, commentId },
          ...(etag ? { header: { "If-Match": etag } } : {}),
        },
      },
    );
    unwrapNoContent(error, response);
  }

  async resolveThread(
    documentId: string,
    threadId: string,
    etag?: string,
  ): Promise<TaggedAnnotation<DocumentAnnotationThread>> {
    const { data, error, response } = await this.client.POST(
      "/documents/{documentId}/annotation-threads/{threadId}/resolve",
      {
        params: {
          path: { documentId, threadId },
          ...(etag ? { header: { "If-Match": etag } } : {}),
        },
      },
    );
    return unwrapTagged(data, error, response);
  }

  async reopenThread(
    documentId: string,
    threadId: string,
    etag?: string,
  ): Promise<TaggedAnnotation<DocumentAnnotationThread>> {
    const { data, error, response } = await this.client.POST(
      "/documents/{documentId}/annotation-threads/{threadId}/reopen",
      {
        params: {
          path: { documentId, threadId },
          ...(etag ? { header: { "If-Match": etag } } : {}),
        },
      },
    );
    return unwrapTagged(data, error, response);
  }

  async listMentionCandidates(
    documentId: string,
    options?: { q?: string; limit?: number; signal?: AbortSignal },
  ): Promise<DocumentAnnotationMentionCandidateList> {
    const { data, error, response } = await this.client.GET(
      "/documents/{documentId}/annotation-mention-candidates",
      {
        params: {
          path: { documentId },
          query: {
            // P2-T120: the frozen contract declares `q` with minLength 1, so a
            // bare "@" (empty query) must omit the parameter instead of
            // sending `q=` and earning a 400 MALFORMED_REQUEST.
            ...(options?.q !== undefined && options.q.trim() !== ""
              ? { q: options.q }
              : {}),
            ...(options?.limit !== undefined ? { limit: options.limit } : {}),
          },
        },
        signal: options?.signal,
      },
    );
    return unwrapData(data, error, response);
  }

  async listProjectInbox(
    projectId: string,
    options?: {
      scope?: AnnotationInboxScope;
      status?: DocumentAnnotationThreadStatusFilter;
      unreadOnly?: boolean;
      cursor?: string;
      limit?: number;
      signal?: AbortSignal;
    },
  ): Promise<AnnotationInboxList> {
    const { data, error, response } = await this.client.GET(
      "/projects/{projectId}/annotations/inbox",
      {
        params: {
          path: { projectId },
          query: {
            ...(options?.scope ? { scope: options.scope } : {}),
            ...(options?.status ? { status: options.status } : {}),
            ...(options?.unreadOnly !== undefined
              ? { unreadOnly: options.unreadOnly }
              : {}),
            ...(options?.cursor ? { cursor: options.cursor } : {}),
            ...(options?.limit !== undefined ? { limit: options.limit } : {}),
          },
        },
        signal: options?.signal,
      },
    );
    return unwrapData(data, error, response);
  }

  async markProjectInboxRead(
    projectId: string,
    input: MarkProjectAnnotationInboxReadRequest,
  ): Promise<MarkProjectAnnotationInboxReadResponse> {
    const { data, error, response } = await this.client.POST(
      "/projects/{projectId}/annotations/inbox/mark-read",
      {
        params: { path: { projectId } },
        body: input,
      },
    );
    return unwrapData(data, error, response);
  }
}
const sharedHttpAnnotationService = new HttpAnnotationService(
  DEFAULT_API_BASE_URL,
  NO_HEADERS,
);

export function createAnnotationService(demo: boolean): AnnotationService {
  return demo ? demoServices().annotation() : sharedHttpAnnotationService;
}

export const ANNOTATION_INBOX_CHANGED_EVENT =
  "docfabric:annotation-inbox-changed";
export const ANNOTATION_DEEP_LINK_EVENT = "docfabric:annotation-deep-link";

export interface AnnotationInboxChangedDetail {
  projectId?: string;
  unreadMentionCount?: number;
}

export interface AnnotationDeepLinkDetail {
  projectId: string;
  spaceId?: string | null;
  documentId: string;
  locale: string;
  threadId: string;
}

export function emitAnnotationInboxChanged(
  detail: AnnotationInboxChangedDetail = {},
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<AnnotationInboxChangedDetail>(
      ANNOTATION_INBOX_CHANGED_EVENT,
      { detail },
    ),
  );
}

export function emitAnnotationDeepLink(detail: AnnotationDeepLinkDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<AnnotationDeepLinkDetail>(ANNOTATION_DEEP_LINK_EVENT, {
      detail,
    }),
  );
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type {
  FixtureAnnotationService,
  AnnotationInboxItem,
  DocumentAnnotationMentionSummary,
  DocumentAnnotationMentionCandidate,
  DocumentAnnotationUserSummary,
  FixtureAnnotationServiceOptions,
  FixtureDocumentRole,
} from "../fixtures/services/annotationServiceFixture.ts";
