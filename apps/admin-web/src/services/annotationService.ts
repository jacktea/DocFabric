import { createCoreClient, type components } from "@docfabric/core-client";
import { apiFetch, DEFAULT_API_BASE_URL, NO_HEADERS } from "./http.ts";
import { randomId } from "../utils/randomId.ts";

type Schemas = components["schemas"];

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
export type DocumentAnnotationUserSummary =
  Schemas["DocumentAnnotationUserSummary"];
export type DocumentAnnotationMentionSummary =
  Schemas["DocumentAnnotationMentionSummary"];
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
export type DocumentAnnotationMentionCandidate =
  Schemas["DocumentAnnotationMentionCandidate"];
export type DocumentAnnotationMentionCandidateList =
  Schemas["DocumentAnnotationMentionCandidateList"];
export type AnnotationInboxScope = Schemas["AnnotationInboxScope"];
export type AnnotationInboxItem = Schemas["AnnotationInboxItem"];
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

export type FixtureDocumentRole =
  "viewer" | "editor" | "reviewer" | "administrator";

export interface FixtureAnnotationServiceOptions {
  currentUser?: DocumentAnnotationUserSummary;
  role?: FixtureDocumentRole;
  archived?: boolean;
  seedDefaultThreads?: boolean;
  mentionCandidates?: DocumentAnnotationMentionCandidate[];
  forbiddenMentionUserIds?: string[];
  initialThreads?: DocumentAnnotationThread[];
}

const DEFAULT_FIXTURE_CURRENT_USER: DocumentAnnotationUserSummary = {
  userId: "demo-user",
  displayName: "李文华",
  username: "wenhua",
};

const DEFAULT_FIXTURE_MENTION_CANDIDATES: DocumentAnnotationMentionCandidate[] =
  [
    { userId: "demo-user", displayName: "李文华", username: "wenhua" },
    { userId: "usr-chen", displayName: "陈思琪", username: "siqi.chen" },
    { userId: "usr-lin", displayName: "林致远", username: "zhiyuan.lin" },
    { userId: "usr-zhao", displayName: "赵敏", username: "min.zhao" },
  ];

function cloneComment(
  comment: DocumentAnnotationComment,
): DocumentAnnotationComment {
  return {
    ...comment,
    author: comment.author ? { ...comment.author } : null,
    mentions: comment.mentions.map((m) => ({ ...m })),
  };
}

function cloneThread(
  thread: DocumentAnnotationThread,
): DocumentAnnotationThread {
  return {
    ...thread,
    anchor: { ...thread.anchor },
    anchorContext: thread.anchorContext ? { ...thread.anchorContext } : null,
    createdBy: thread.createdBy ? { ...thread.createdBy } : null,
    resolvedBy: thread.resolvedBy ? { ...thread.resolvedBy } : null,
    comments: thread.comments.map(cloneComment),
  };
}

function defaultSeedThreads(): DocumentAnnotationThread[] {
  const now = Date.now();
  const iso = (offsetMinutes: number) =>
    new Date(now - offsetMinutes * 60_000).toISOString();

  return [
    {
      threadId: "at_fx_01",
      organizationId: "org-1",
      projectId: "project-airplm",
      documentId: "doc-1",
      locale: "zh-CN",
      status: "open",
      anchor: {
        kind: "text_range",
        startBlockId: "editor-description",
        endBlockId: "editor-description",
        exactText: "知识空间承载内容归属与权限",
        prefix: "在 AirPLM 中，",
        suffix: "。通过以下步骤，为团队配置合适的角色与访问范围。",
        startOffset: 10,
        endOffset: 23,
      },
      anchorContext: { source: "working_copy", revisionNumber: null },
      createdBy: {
        userId: "usr-chen",
        displayName: "陈思琪",
        username: "siqi.chen",
      },
      resolvedBy: null,
      resolvedAt: null,
      commentCount: 2,
      lastActivityAt: iso(12),
      createdAt: iso(45),
      updatedAt: iso(12),
      etag: '"at_fx_01-v2"',
      canResolve: true,
      canReopen: true,
      canDelete: true,
      comments: [
        {
          commentId: "ac_fx_01",
          threadId: "at_fx_01",
          isRoot: true,
          body: "建议补充说明空间权限与项目默认角色的继承优先级 @wenhua",
          author: {
            userId: "usr-chen",
            displayName: "陈思琪",
            username: "siqi.chen",
          },
          mentions: [
            {
              userId: "demo-user",
              displayName: "李文华",
              username: "wenhua",
              readAt: null,
            },
          ],
          editedAt: null,
          deletedAt: null,
          createdAt: iso(45),
          updatedAt: iso(45),
          etag: '"ac_fx_01-v1"',
          canEdit: false,
          canDelete: false,
        },
        {
          commentId: "ac_fx_02",
          threadId: "at_fx_01",
          isRoot: false,
          body: "收到，已在后续步骤补充继承核对说明 @siqi.chen",
          author: {
            userId: "demo-user",
            displayName: "李文华",
            username: "wenhua",
          },
          mentions: [
            {
              userId: "usr-chen",
              displayName: "陈思琪",
              username: "siqi.chen",
              readAt: iso(10),
            },
          ],
          editedAt: null,
          deletedAt: null,
          createdAt: iso(12),
          updatedAt: iso(12),
          etag: '"ac_fx_02-v1"',
          canEdit: true,
          canDelete: true,
        },
      ],
    },
    {
      threadId: "at_fx_02",
      organizationId: "org-1",
      projectId: "project-airplm",
      documentId: "doc-1",
      locale: "zh-CN",
      status: "open",
      anchor: {
        kind: "block",
        blockId: "editor-code",
        blockType: "codeBlock",
        excerpt: "# 检查文档与空间的权限范围",
      },
      anchorContext: { source: "working_copy", revisionNumber: null },
      createdBy: {
        userId: "usr-lin",
        displayName: "林致远",
        username: "zhiyuan.lin",
      },
      resolvedBy: null,
      resolvedAt: null,
      commentCount: 1,
      lastActivityAt: iso(30),
      createdAt: iso(30),
      updatedAt: iso(30),
      etag: '"at_fx_02-v1"',
      canResolve: true,
      canReopen: true,
      canDelete: true,
      comments: [
        {
          commentId: "ac_fx_03",
          threadId: "at_fx_02",
          isRoot: true,
          body: "这里的 API 示例路径请核对是否需要加上 /api/v1 前缀。",
          author: {
            userId: "usr-lin",
            displayName: "林致远",
            username: "zhiyuan.lin",
          },
          mentions: [],
          editedAt: null,
          deletedAt: null,
          createdAt: iso(30),
          updatedAt: iso(30),
          etag: '"ac_fx_03-v1"',
          canEdit: false,
          canDelete: false,
        },
      ],
    },
    {
      threadId: "at_fx_03",
      organizationId: "org-1",
      projectId: "project-airplm",
      documentId: "doc-1",
      locale: "zh-CN",
      status: "open",
      anchor: {
        kind: "text_range",
        startBlockId: "sso-desc",
        endBlockId: "sso-desc",
        exactText: "SAML 2.0 及 OIDC 协议",
        prefix: "对接 ",
        suffix: "时的凭据格式、证书信任链及断言校验规则。",
        startOffset: 44,
        endOffset: 61,
      },
      anchorContext: { source: "revision", revisionNumber: 24 },
      createdBy: {
        userId: "usr-chen",
        displayName: "陈思琪",
        username: "siqi.chen",
      },
      resolvedBy: null,
      resolvedAt: null,
      commentCount: 1,
      lastActivityAt: iso(18),
      createdAt: iso(18),
      updatedAt: iso(18),
      etag: '"at_fx_03-v1"',
      canResolve: true,
      canReopen: true,
      canDelete: true,
      comments: [
        {
          commentId: "ac_fx_04",
          threadId: "at_fx_03",
          isRoot: true,
          body: "请复核 SAML 2.0 证书过期宽限期说明是否已在修订 #24 对齐。",
          author: {
            userId: "usr-chen",
            displayName: "陈思琪",
            username: "siqi.chen",
          },
          mentions: [],
          editedAt: null,
          deletedAt: null,
          createdAt: iso(18),
          updatedAt: iso(18),
          etag: '"ac_fx_04-v1"',
          canEdit: false,
          canDelete: false,
        },
      ],
    },
    {
      threadId: "at_fx_04",
      organizationId: "org-1",
      projectId: "project-airplm",
      documentId: "doc-1",
      locale: "zh-CN",
      status: "resolved",
      anchor: {
        kind: "text_range",
        startBlockId: "editor-anchor-note",
        endBlockId: "editor-anchor-note",
        exactText: "脚注 1",
        prefix: "关于默认角色分配的详细说明位于",
        suffix: "，而目录树与知识空间边界的历史沿革另见附录的对应章节。",
        startOffset: 54,
        endOffset: 58,
      },
      anchorContext: { source: "working_copy", revisionNumber: null },
      createdBy: {
        userId: "demo-user",
        displayName: "李文华",
        username: "wenhua",
      },
      resolvedBy: {
        userId: "demo-user",
        displayName: "李文华",
        username: "wenhua",
      },
      resolvedAt: iso(5),
      commentCount: 1,
      lastActivityAt: iso(5),
      createdAt: iso(90),
      updatedAt: iso(5),
      etag: '"at_fx_04-v2"',
      canResolve: true,
      canReopen: true,
      canDelete: true,
      comments: [
        {
          commentId: "ac_fx_05",
          threadId: "at_fx_04",
          isRoot: true,
          body: "待确认此处链接锚点，后续治理定位修复。",
          author: {
            userId: "demo-user",
            displayName: "李文华",
            username: "wenhua",
          },
          mentions: [],
          editedAt: null,
          deletedAt: null,
          createdAt: iso(90),
          updatedAt: iso(90),
          etag: '"ac_fx_05-v1"',
          canEdit: true,
          canDelete: false,
        },
      ],
    },
    {
      threadId: "at_fx_05",
      organizationId: "org-1",
      projectId: "project-airplm",
      documentId: "doc-2",
      locale: "en-US",
      status: "open",
      anchor: {
        kind: "text_range",
        startBlockId: "sso-desc",
        endBlockId: "sso-desc",
        exactText: "SAML 2.0 及 OIDC 协议",
        prefix: "对接 ",
        suffix: "时的凭据格式、证书信任链及断言校验规则。",
        startOffset: 44,
        endOffset: 61,
      },
      anchorContext: { source: "working_copy", revisionNumber: null },
      createdBy: {
        userId: "usr-chen",
        displayName: "陈思琪",
        username: "siqi.chen",
      },
      resolvedBy: null,
      resolvedAt: null,
      commentCount: 1,
      lastActivityAt: iso(8),
      createdAt: iso(8),
      updatedAt: iso(8),
      etag: '"at_fx_05-v1"',
      canResolve: true,
      canReopen: true,
      canDelete: true,
      comments: [
        {
          commentId: "ac_fx_06",
          threadId: "at_fx_05",
          isRoot: true,
          body: "英文版页面请同步确认 SAML 2.0 断言时钟容差配置 @wenhua",
          author: {
            userId: "usr-chen",
            displayName: "陈思琪",
            username: "siqi.chen",
          },
          mentions: [
            {
              userId: "demo-user",
              displayName: "李文华",
              username: "wenhua",
              readAt: null,
            },
          ],
          editedAt: null,
          deletedAt: null,
          createdAt: iso(8),
          updatedAt: iso(8),
          etag: '"ac_fx_06-v1"',
          canEdit: false,
          canDelete: false,
        },
      ],
    },
  ];
}

const FIXTURE_DOC_META: Record<
  string,
  { spaceId: string; spaceName: string; documentTitle: string }
> = {
  "doc-1": {
    spaceId: "space-user-guide",
    spaceName: "用户指南",
    documentTitle: "用户与角色权限配置指南",
  },
  "doc-2": {
    spaceId: "space-user-guide",
    spaceName: "用户指南",
    documentTitle: "SSO 统一身份认证集成与 SAML 规范",
  },
  "doc-3": {
    spaceId: "space-dev-knowledge",
    spaceName: "开发者知识",
    documentTitle: "OpenAPI 鉴权与网关接入",
  },
};

export class FixtureAnnotationService implements AnnotationService {
  readonly demo = true;
  private readonly currentUser: DocumentAnnotationUserSummary;
  private readonly role: FixtureDocumentRole;
  private archived: boolean;
  private readonly mentionCandidates: DocumentAnnotationMentionCandidate[];
  private readonly forbiddenMentionUserIds: Set<string>;
  private readonly threads = new Map<string, DocumentAnnotationThread>();
  private readonly deletedThreadIds = new Set<string>();
  private readonly idempotencyThreads = new Map<
    string,
    { fingerprint: string; threadId: string }
  >();
  private readonly idempotencyComments = new Map<
    string,
    { fingerprint: string; threadId: string; commentId: string }
  >();
  private seq = 100;

  constructor(options: FixtureAnnotationServiceOptions = {}) {
    this.currentUser = options.currentUser ?? DEFAULT_FIXTURE_CURRENT_USER;
    this.role = options.role ?? "administrator";
    this.archived = Boolean(options.archived);
    this.mentionCandidates =
      options.mentionCandidates ?? DEFAULT_FIXTURE_MENTION_CANDIDATES;
    this.forbiddenMentionUserIds = new Set(
      options.forbiddenMentionUserIds ?? [],
    );

    const seed =
      options.initialThreads ??
      (options.seedDefaultThreads === false ? [] : defaultSeedThreads());
    for (const thread of seed) {
      this.threads.set(thread.threadId, cloneThread(thread));
    }
  }

  setArchived(archived: boolean): void {
    this.archived = archived;
  }

  private assertNotArchived(): void {
    if (this.archived) {
      throw new AnnotationServiceError(409, {
        type: "urn:docfabric:problem:archived",
        title: "Resource is archived",
        status: 409,
        code: "ARCHIVED",
        traceId: "fx-trace",
      });
    }
  }

  private nextEtag(prefix: string): string {
    this.seq += 1;
    return `"${prefix}-v${this.seq}"`;
  }

  private canManageThread(thread: DocumentAnnotationThread): boolean {
    if (this.archived) return false;
    if (this.role !== "viewer") return true;
    return thread.createdBy?.userId === this.currentUser.userId;
  }

  private hydrateThread(
    thread: DocumentAnnotationThread,
  ): DocumentAnnotationThread {
    const canManage = this.canManageThread(thread);
    return {
      ...cloneThread(thread),
      canResolve: canManage,
      canReopen: canManage,
      canDelete: canManage,
      comments: thread.comments.map((comment) => {
        const isAuthor = comment.author?.userId === this.currentUser.userId;
        const canEdit =
          !this.archived &&
          comment.deletedAt === null &&
          (isAuthor || this.role === "administrator");
        const canDelete =
          !this.archived &&
          !comment.isRoot &&
          comment.deletedAt === null &&
          (isAuthor || this.role === "administrator");
        return {
          ...cloneComment(comment),
          canEdit,
          canDelete,
        };
      }),
    };
  }

  private resolveMentions(
    mentionedUserIds?: string[],
  ): DocumentAnnotationMentionSummary[] {
    if (!mentionedUserIds || mentionedUserIds.length === 0) return [];
    const uniqueIds = [...new Set(mentionedUserIds)];
    if (uniqueIds.length > 20) {
      throw new AnnotationServiceError(422, {
        type: "urn:docfabric:problem:invalid",
        title: "Too many mentioned users",
        status: 422,
        code: "VALIDATION_FAILED",
        traceId: "fx-trace",
      });
    }
    const forbidden: string[] = [];
    const summaries: DocumentAnnotationMentionSummary[] = [];
    for (const userId of uniqueIds) {
      if (this.forbiddenMentionUserIds.has(userId)) {
        forbidden.push(userId);
        continue;
      }
      const candidate = this.mentionCandidates.find((c) => c.userId === userId);
      if (!candidate) {
        forbidden.push(userId);
        continue;
      }
      summaries.push({
        userId: candidate.userId,
        displayName: candidate.displayName,
        username: candidate.username,
        readAt: null,
      });
    }
    if (forbidden.length > 0) {
      throw new AnnotationServiceError(422, {
        type: "urn:docfabric:problem:annotation-mention-forbidden",
        title: "One or more mentioned users cannot access this document",
        status: 422,
        code: "ANNOTATION_MENTION_FORBIDDEN",
        traceId: "fx-trace",
        forbiddenUserIds: forbidden,
      });
    }
    return summaries;
  }

  private findThreadOrThrow(
    documentId: string,
    threadId: string,
  ): DocumentAnnotationThread {
    const thread = this.threads.get(threadId);
    if (
      !thread ||
      thread.documentId !== documentId ||
      this.deletedThreadIds.has(threadId)
    ) {
      throw new AnnotationServiceError(404, {
        type: "urn:docfabric:problem:not-found",
        title: "Not Found",
        status: 404,
        code: "NOT_FOUND",
        traceId: "fx-trace",
      });
    }
    return thread;
  }

  async listThreads(
    documentId: string,
    locale: string,
    status: DocumentAnnotationThreadStatusFilter = "all",
  ): Promise<DocumentAnnotationThreadList> {
    const matching = [...this.threads.values()].filter(
      (t) =>
        !this.deletedThreadIds.has(t.threadId) &&
        t.documentId === documentId &&
        t.locale === locale,
    );
    const openCount = matching.filter((t) => t.status === "open").length;
    const resolvedCount = matching.filter(
      (t) => t.status === "resolved",
    ).length;
    const filtered =
      status === "all" ? matching : matching.filter((t) => t.status === status);
    return {
      documentId,
      locale,
      openCount,
      resolvedCount,
      items: filtered.map((t) => this.hydrateThread(t)),
    };
  }

  async createThread(
    documentId: string,
    input: CreateDocumentAnnotationThreadRequest,
    idempotencyKey: string = randomId(),
  ): Promise<TaggedAnnotation<DocumentAnnotationThread>> {
    this.assertNotArchived();
    const fingerprint = JSON.stringify({ documentId, input });
    const existing = this.idempotencyThreads.get(idempotencyKey);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new AnnotationServiceError(409, {
          type: "urn:docfabric:problem:idempotency-key-reused",
          title: "Idempotency key reused",
          status: 409,
          code: "IDEMPOTENCY_KEY_REUSED",
          traceId: "fx-trace",
        });
      }
      const hydrated = this.hydrateThread(
        this.findThreadOrThrow(documentId, existing.threadId),
      );
      return { value: hydrated, etag: hydrated.etag };
    }

    const body = input.body.trim();
    if (!body || body.length > 4000) {
      throw new AnnotationServiceError(422, {
        type: "urn:docfabric:problem:invalid",
        title: "Invalid annotation body",
        status: 422,
        code: "VALIDATION_FAILED",
        traceId: "fx-trace",
      });
    }
    const mentions = this.resolveMentions(input.mentionedUserIds);
    this.seq += 1;
    const threadId = `at_fx_${this.seq}`;
    const commentId = `ac_fx_${this.seq}`;
    const now = new Date().toISOString();
    const threadEtag = this.nextEtag(threadId);
    const commentEtag = this.nextEtag(commentId);
    const thread: DocumentAnnotationThread = {
      threadId,
      organizationId: "org-1",
      projectId: "project-airplm",
      documentId,
      locale: input.locale,
      status: "open",
      anchor: { ...input.anchor },
      anchorContext: input.anchorContext ? { ...input.anchorContext } : null,
      createdBy: { ...this.currentUser },
      resolvedBy: null,
      resolvedAt: null,
      commentCount: 1,
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
      etag: threadEtag,
      canResolve: true,
      canReopen: true,
      canDelete: true,
      comments: [
        {
          commentId,
          threadId,
          isRoot: true,
          body,
          author: { ...this.currentUser },
          mentions,
          editedAt: null,
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
          etag: commentEtag,
          canEdit: true,
          canDelete: false,
        },
      ],
    };
    this.threads.set(threadId, thread);
    this.idempotencyThreads.set(idempotencyKey, { fingerprint, threadId });
    const hydrated = this.hydrateThread(thread);
    return { value: hydrated, etag: hydrated.etag };
  }

  async getThread(
    documentId: string,
    threadId: string,
  ): Promise<TaggedAnnotation<DocumentAnnotationThread>> {
    const hydrated = this.hydrateThread(
      this.findThreadOrThrow(documentId, threadId),
    );
    return { value: hydrated, etag: hydrated.etag };
  }

  async deleteThread(
    documentId: string,
    threadId: string,
    etag?: string,
  ): Promise<void> {
    this.assertNotArchived();
    const thread = this.findThreadOrThrow(documentId, threadId);
    if (!this.canManageThread(thread)) {
      throw new AnnotationServiceError(403, {
        type: "urn:docfabric:problem:forbidden",
        title: "Forbidden",
        status: 403,
        code: "FORBIDDEN",
        traceId: "fx-trace",
      });
    }
    if (etag && etag !== thread.etag) {
      throw new AnnotationServiceError(412, {
        type: "urn:docfabric:problem:resource-conflict",
        title: "Precondition Failed",
        status: 412,
        code: "RESOURCE_CONFLICT",
        traceId: "fx-trace",
      });
    }
    this.deletedThreadIds.add(threadId);
  }

  async createComment(
    documentId: string,
    threadId: string,
    input: CreateDocumentAnnotationCommentRequest,
    idempotencyKey: string = randomId(),
  ): Promise<TaggedAnnotation<DocumentAnnotationComment>> {
    this.assertNotArchived();
    const thread = this.findThreadOrThrow(documentId, threadId);
    const fingerprint = JSON.stringify({ documentId, threadId, input });
    const existing = this.idempotencyComments.get(idempotencyKey);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new AnnotationServiceError(409, {
          type: "urn:docfabric:problem:idempotency-key-reused",
          title: "Idempotency key reused",
          status: 409,
          code: "IDEMPOTENCY_KEY_REUSED",
          traceId: "fx-trace",
        });
      }
      const found = thread.comments.find(
        (c) => c.commentId === existing.commentId,
      );
      if (found) {
        const hydrated = this.hydrateThread(thread).comments.find(
          (c) => c.commentId === found.commentId,
        )!;
        return { value: hydrated, etag: hydrated.etag };
      }
    }

    const body = input.body.trim();
    if (!body || body.length > 4000) {
      throw new AnnotationServiceError(422, {
        type: "urn:docfabric:problem:invalid",
        title: "Invalid comment body",
        status: 422,
        code: "VALIDATION_FAILED",
        traceId: "fx-trace",
      });
    }
    const mentions = this.resolveMentions(input.mentionedUserIds);
    this.seq += 1;
    const commentId = `ac_fx_${this.seq}`;
    const now = new Date().toISOString();
    const comment: DocumentAnnotationComment = {
      commentId,
      threadId,
      isRoot: false,
      body,
      author: { ...this.currentUser },
      mentions,
      editedAt: null,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
      etag: this.nextEtag(commentId),
      canEdit: true,
      canDelete: true,
    };
    thread.comments.push(comment);
    thread.commentCount += 1;
    thread.lastActivityAt = now;
    thread.updatedAt = now;
    thread.etag = this.nextEtag(threadId);
    this.idempotencyComments.set(idempotencyKey, {
      fingerprint,
      threadId,
      commentId,
    });
    const hydrated = this.hydrateThread(thread).comments.find(
      (c) => c.commentId === commentId,
    )!;
    return { value: hydrated, etag: hydrated.etag };
  }

  async updateComment(
    documentId: string,
    threadId: string,
    commentId: string,
    input: UpdateDocumentAnnotationCommentRequest,
    etag: string,
  ): Promise<TaggedAnnotation<DocumentAnnotationComment>> {
    this.assertNotArchived();
    if (!etag) {
      throw new AnnotationServiceError(428, {
        type: "urn:docfabric:problem:precondition-required",
        title: "Precondition Required",
        status: 428,
        code: "PRECONDITION_REQUIRED",
        traceId: "fx-trace",
      });
    }
    const thread = this.findThreadOrThrow(documentId, threadId);
    const comment = thread.comments.find((c) => c.commentId === commentId);
    if (!comment || comment.deletedAt !== null) {
      throw new AnnotationServiceError(404, {
        type: "urn:docfabric:problem:not-found",
        title: "Not Found",
        status: 404,
        code: "NOT_FOUND",
        traceId: "fx-trace",
      });
    }
    const isAuthor = comment.author?.userId === this.currentUser.userId;
    if (!isAuthor && this.role !== "administrator") {
      throw new AnnotationServiceError(403, {
        type: "urn:docfabric:problem:forbidden",
        title: "Forbidden",
        status: 403,
        code: "FORBIDDEN",
        traceId: "fx-trace",
      });
    }
    if (etag !== comment.etag) {
      throw new AnnotationServiceError(412, {
        type: "urn:docfabric:problem:resource-conflict",
        title: "Precondition Failed",
        status: 412,
        code: "RESOURCE_CONFLICT",
        traceId: "fx-trace",
      });
    }
    const body = input.body.trim();
    if (!body || body.length > 4000) {
      throw new AnnotationServiceError(422, {
        type: "urn:docfabric:problem:invalid",
        title: "Invalid comment body",
        status: 422,
        code: "VALIDATION_FAILED",
        traceId: "fx-trace",
      });
    }
    const mentions = this.resolveMentions(input.mentionedUserIds);
    const now = new Date().toISOString();
    comment.body = body;
    comment.mentions = mentions;
    comment.editedAt = now;
    comment.updatedAt = now;
    comment.etag = this.nextEtag(commentId);
    thread.lastActivityAt = now;
    thread.updatedAt = now;
    thread.etag = this.nextEtag(threadId);
    const hydrated = this.hydrateThread(thread).comments.find(
      (c) => c.commentId === commentId,
    )!;
    return { value: hydrated, etag: hydrated.etag };
  }

  async deleteComment(
    documentId: string,
    threadId: string,
    commentId: string,
    etag?: string,
  ): Promise<void> {
    this.assertNotArchived();
    const thread = this.findThreadOrThrow(documentId, threadId);
    const comment = thread.comments.find((c) => c.commentId === commentId);
    if (!comment || comment.deletedAt !== null) {
      throw new AnnotationServiceError(404, {
        type: "urn:docfabric:problem:not-found",
        title: "Not Found",
        status: 404,
        code: "NOT_FOUND",
        traceId: "fx-trace",
      });
    }
    if (comment.isRoot) {
      throw new AnnotationServiceError(409, {
        type: "urn:docfabric:problem:annotation-root-comment-undeletable",
        title: "Root annotation comment cannot be deleted directly",
        status: 409,
        code: "ANNOTATION_ROOT_COMMENT_UNDELETABLE",
        traceId: "fx-trace",
      });
    }
    const isAuthor = comment.author?.userId === this.currentUser.userId;
    if (!isAuthor && this.role !== "administrator") {
      throw new AnnotationServiceError(403, {
        type: "urn:docfabric:problem:forbidden",
        title: "Forbidden",
        status: 403,
        code: "FORBIDDEN",
        traceId: "fx-trace",
      });
    }
    if (etag && etag !== comment.etag) {
      throw new AnnotationServiceError(412, {
        type: "urn:docfabric:problem:resource-conflict",
        title: "Precondition Failed",
        status: 412,
        code: "RESOURCE_CONFLICT",
        traceId: "fx-trace",
      });
    }
    const now = new Date().toISOString();
    comment.deletedAt = now;
    comment.updatedAt = now;
    comment.etag = this.nextEtag(commentId);
    thread.commentCount = Math.max(1, thread.commentCount - 1);
    thread.updatedAt = now;
    thread.etag = this.nextEtag(threadId);
  }

  async resolveThread(
    documentId: string,
    threadId: string,
    etag?: string,
  ): Promise<TaggedAnnotation<DocumentAnnotationThread>> {
    this.assertNotArchived();
    const thread = this.findThreadOrThrow(documentId, threadId);
    if (!this.canManageThread(thread)) {
      throw new AnnotationServiceError(403, {
        type: "urn:docfabric:problem:forbidden",
        title: "Forbidden",
        status: 403,
        code: "FORBIDDEN",
        traceId: "fx-trace",
      });
    }
    if (etag && etag !== thread.etag) {
      throw new AnnotationServiceError(412, {
        type: "urn:docfabric:problem:resource-conflict",
        title: "Precondition Failed",
        status: 412,
        code: "RESOURCE_CONFLICT",
        traceId: "fx-trace",
      });
    }
    if (thread.status !== "resolved") {
      const now = new Date().toISOString();
      thread.status = "resolved";
      thread.resolvedBy = { ...this.currentUser };
      thread.resolvedAt = now;
      thread.lastActivityAt = now;
      thread.updatedAt = now;
      thread.etag = this.nextEtag(threadId);
    }
    const hydrated = this.hydrateThread(thread);
    return { value: hydrated, etag: hydrated.etag };
  }

  async reopenThread(
    documentId: string,
    threadId: string,
    etag?: string,
  ): Promise<TaggedAnnotation<DocumentAnnotationThread>> {
    this.assertNotArchived();
    const thread = this.findThreadOrThrow(documentId, threadId);
    if (!this.canManageThread(thread)) {
      throw new AnnotationServiceError(403, {
        type: "urn:docfabric:problem:forbidden",
        title: "Forbidden",
        status: 403,
        code: "FORBIDDEN",
        traceId: "fx-trace",
      });
    }
    if (etag && etag !== thread.etag) {
      throw new AnnotationServiceError(412, {
        type: "urn:docfabric:problem:resource-conflict",
        title: "Precondition Failed",
        status: 412,
        code: "RESOURCE_CONFLICT",
        traceId: "fx-trace",
      });
    }
    if (thread.status !== "open") {
      const now = new Date().toISOString();
      thread.status = "open";
      thread.resolvedBy = null;
      thread.resolvedAt = null;
      thread.lastActivityAt = now;
      thread.updatedAt = now;
      thread.etag = this.nextEtag(threadId);
    }
    const hydrated = this.hydrateThread(thread);
    return { value: hydrated, etag: hydrated.etag };
  }

  async listMentionCandidates(
    _documentId: string,
    options?: { q?: string; limit?: number; signal?: AbortSignal },
  ): Promise<DocumentAnnotationMentionCandidateList> {
    const q = (options?.q ?? "").trim().toLowerCase();
    const limit = Math.min(Math.max(options?.limit ?? 10, 1), 20);
    const filtered = q
      ? this.mentionCandidates.filter(
          (c) =>
            c.displayName.toLowerCase().includes(q) ||
            (c.username ?? "").toLowerCase().includes(q),
        )
      : this.mentionCandidates;
    return {
      items: filtered.slice(0, limit).map((c) => ({ ...c })),
    };
  }

  async listProjectInbox(
    projectId: string,
    options?: {
      scope?: AnnotationInboxScope;
      status?: DocumentAnnotationThreadStatusFilter;
      unreadOnly?: boolean;
      cursor?: string;
      limit?: number;
    },
  ): Promise<AnnotationInboxList> {
    const scope = options?.scope ?? "mentioned";
    const status = options?.status ?? "all";
    const unreadOnly = Boolean(options?.unreadOnly);
    const allThreads = [...this.threads.values()].filter(
      (t) =>
        !this.deletedThreadIds.has(t.threadId) && t.projectId === projectId,
    );

    const unreadMentionCount = allThreads.reduce((acc, thread) => {
      const unread = thread.comments.some(
        (c) =>
          c.deletedAt === null &&
          c.mentions.some(
            (m) => m.userId === this.currentUser.userId && m.readAt === null,
          ),
      );
      return acc + (unread ? 1 : 0);
    }, 0);

    const items: AnnotationInboxItem[] = [];
    for (const thread of allThreads) {
      if (status !== "all" && thread.status !== status) continue;
      const hasMention = thread.comments.some(
        (c) =>
          c.deletedAt === null &&
          c.mentions.some((m) => m.userId === this.currentUser.userId),
      );
      const isParticipant =
        thread.createdBy?.userId === this.currentUser.userId ||
        thread.comments.some(
          (c) =>
            c.deletedAt === null &&
            c.author?.userId === this.currentUser.userId,
        );
      if (scope === "mentioned" && !hasMention) continue;
      if (scope === "participating" && !isParticipant && !hasMention) continue;
      if (scope === "all_open" && thread.status !== "open") continue;

      const unreadCountForThread = thread.comments.filter(
        (c) =>
          c.deletedAt === null &&
          c.mentions.some(
            (m) => m.userId === this.currentUser.userId && m.readAt === null,
          ),
      ).length;
      const unread = unreadCountForThread > 0;
      if (unreadOnly && !unread) continue;

      const activeComments = thread.comments.filter(
        (c) => c.deletedAt === null,
      );
      const latest =
        activeComments[activeComments.length - 1] ?? thread.comments[0];
      const docMeta = FIXTURE_DOC_META[thread.documentId] ?? {
        spaceId: "space-user-guide",
        spaceName: "用户指南",
        documentTitle: thread.documentId,
      };
      items.push({
        threadId: thread.threadId,
        projectId: thread.projectId,
        spaceId: docMeta.spaceId,
        spaceName: docMeta.spaceName,
        documentId: thread.documentId,
        documentTitle: docMeta.documentTitle,
        locale: thread.locale,
        status: thread.status,
        anchor: { ...thread.anchor },
        latestCommentId: latest.commentId,
        latestCommentExcerpt: latest.body.slice(0, 120),
        latestCommentAuthor: latest.author ? { ...latest.author } : null,
        latestActivityAt: thread.lastActivityAt,
        unread,
        unreadMentionCount: unreadCountForThread,
      });
    }

    items.sort((a, b) => b.latestActivityAt.localeCompare(a.latestActivityAt));
    const limit = Math.min(Math.max(options?.limit ?? 20, 1), 100);
    const rawOffset = options?.cursor?.startsWith("offset:")
      ? Number.parseInt(options.cursor.slice("offset:".length), 10)
      : 0;
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
    const pagedItems = items.slice(offset, offset + limit);
    const nextCursor =
      offset + limit < items.length ? `offset:${offset + limit}` : null;
    return {
      items: pagedItems,
      nextCursor,
      unreadMentionCount,
    };
  }

  async markProjectInboxRead(
    projectId: string,
    input: MarkProjectAnnotationInboxReadRequest,
  ): Promise<MarkProjectAnnotationInboxReadResponse> {
    const now = new Date().toISOString();
    const targetIds = input.threadIds ? new Set(input.threadIds) : null;
    let markedCount = 0;

    for (const thread of this.threads.values()) {
      if (
        this.deletedThreadIds.has(thread.threadId) ||
        thread.projectId !== projectId
      ) {
        continue;
      }
      if (!input.markAll && targetIds && !targetIds.has(thread.threadId)) {
        continue;
      }
      for (const comment of thread.comments) {
        if (comment.deletedAt !== null) continue;
        for (const mention of comment.mentions) {
          if (
            mention.userId === this.currentUser.userId &&
            mention.readAt === null
          ) {
            mention.readAt = now;
            markedCount += 1;
          }
        }
      }
    }

    const unreadMentionCount = [...this.threads.values()].reduce(
      (acc, thread) => {
        if (
          this.deletedThreadIds.has(thread.threadId) ||
          thread.projectId !== projectId
        ) {
          return acc;
        }
        const hasUnread = thread.comments.some(
          (c) =>
            c.deletedAt === null &&
            c.mentions.some(
              (m) => m.userId === this.currentUser.userId && m.readAt === null,
            ),
        );
        return acc + (hasUnread ? 1 : 0);
      },
      0,
    );

    return { markedCount, unreadMentionCount };
  }
}

const sharedFixtureAnnotationService = new FixtureAnnotationService();
const sharedHttpAnnotationService = new HttpAnnotationService(
  DEFAULT_API_BASE_URL,
  NO_HEADERS,
);

export function createAnnotationService(demo: boolean): AnnotationService {
  return demo ? sharedFixtureAnnotationService : sharedHttpAnnotationService;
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
