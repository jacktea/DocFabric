import { contentSlugProblem } from "./contentSlug.ts";
import type { components } from "@docfabric/core-client";
import {
  apiFetch,
  hasRetiredAssetIssue,
  managedFetch,
  retiredAssetMessage,
} from "./http.ts";

type Schemas = components["schemas"];
export type ReferenceDocument = Schemas["Document"];
export type ReferenceDocumentPage = Schemas["DocumentList"];
export type ReferenceSpace = Pick<Schemas["Space"], "spaceId" | "name">;
export type WorkingCopy = Schemas["WorkingCopy"];
export type SaveDraft = Schemas["SaveWorkingCopy"];
export type Revision = Schemas["Revision"];
export type Editorial = Schemas["Editorial"];
export type EditorialReviewerCandidate = Schemas["EditorialReviewerCandidate"];
export type EditorialReviewerCandidateList =
  Schemas["EditorialReviewerCandidateList"];
export type AssignEditorialReviewer = Schemas["AssignEditorialReviewer"];
export type DocumentGovernance = Schemas["DocumentGovernance"];
export type ReplaceDocumentGovernance = Schemas["ReplaceDocumentGovernance"];
export type DocumentHealth = Schemas["DocumentHealth"];
export type HealthIssue = Schemas["HealthIssue"];
export type DuplicateDocumentInput = Schemas["DuplicateDocument"];
export type CreateDocumentVariantInput = Schemas["CreateDocumentVariant"];

function toRevision(item: Schemas["RevisionListItem"]): Revision {
  return {
    ...item,
    body: item.body ?? {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [],
    },
  };
}

function referenceRequestSignal(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
}
export interface Tagged<T> {
  value: T;
  etag: string;
}
export interface SaveDraftResult extends Tagged<WorkingCopy> {
  documentEtag?: string;
  governanceEtag?: string;
}
const STRONG_ETAG_RE = /^"[^"\r\n]+"$/;
const REQUEST_GZIP_THRESHOLD_BYTES = 16_384;

async function compressGzipJsonPayload(
  payload: string,
): Promise<Uint8Array | null> {
  if (
    payload.length * 3 < REQUEST_GZIP_THRESHOLD_BYTES ||
    typeof CompressionStream !== "function"
  ) {
    return null;
  }
  try {
    const rawBytes = new TextEncoder().encode(payload);
    if (rawBytes.byteLength < REQUEST_GZIP_THRESHOLD_BYTES) {
      return null;
    }
    const stream = new CompressionStream("gzip");
    const writer = stream.writable.getWriter();
    // Read readable concurrently while writing to prevent TransformStream
    // backpressure deadlocks on payloads exceeding the internal high-water mark.
    const readPromise = new Response(stream.readable).arrayBuffer();
    const writePromise = (async () => {
      try {
        await writer.write(rawBytes);
        await writer.close();
      } catch (error) {
        await writer.abort(error).catch(() => {});
        throw error;
      }
    })();
    const [, compressedBuffer] = await Promise.all([writePromise, readPromise]);
    const compressed = new Uint8Array(compressedBuffer);
    return compressed.byteLength < rawBytes.byteLength ? compressed : null;
  } catch {
    return null;
  }
}
export interface EditorSnapshot {
  document: Schemas["Document"];
  documentEtag: string;
  draft: Tagged<WorkingCopy>;
  editorial: Tagged<Editorial>;
  approvedRevisionSnapshot?: Revision | null;
  governance: Tagged<DocumentGovernance>;
  actions: string[];
  frozen: boolean;
  spaceName: string;
  projectDefaultLocale?: string;
}

export class MissingLocaleVariantError extends Error {
  readonly status = 404;
  readonly document: Schemas["Document"];
  readonly documentEtag: string;
  readonly requestedLocale: string;
  readonly defaultLocale: string;
  readonly spaceName: string;
  readonly actions: string[];
  readonly frozen: boolean;

  constructor(init: {
    document: Schemas["Document"];
    documentEtag: string;
    requestedLocale: string;
    defaultLocale: string;
    spaceName: string;
    actions: string[];
    frozen: boolean;
  }) {
    super(`当前文档暂无 ${init.requestedLocale} 译文`);
    this.name = "MissingLocaleVariantError";
    this.document = init.document;
    this.documentEtag = init.documentEtag;
    this.requestedLocale = init.requestedLocale;
    this.defaultLocale = init.defaultLocale;
    this.spaceName = init.spaceName;
    this.actions = init.actions;
    this.frozen = init.frozen;
  }
}

export interface EditorService {
  readonly demo: boolean;
  readonly cacheNamespace?: string;
  load(
    documentId: string,
    locale: string,
    projectId?: string,
    signal?: AbortSignal,
  ): Promise<EditorSnapshot>;
  save(
    documentId: string,
    locale: string,
    input: SaveDraft,
    etag: string,
  ): Promise<SaveDraftResult>;
  freeze(
    documentId: string,
    locale: string,
    input: Schemas["CreateRevision"],
    key: string,
  ): Promise<Revision>;
  decide(
    documentId: string,
    locale: string,
    input: Schemas["EditorialAction"],
    etag: string,
    key: string,
  ): Promise<Tagged<Editorial>>;
  history(
    documentId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<Revision[]>;
  getWorkingCopy?(
    documentId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<WorkingCopy>;
  getRevision(
    documentId: string,
    locale: string,
    revision: number,
    signal?: AbortSignal,
  ): Promise<Revision | null>;
  getEditorial(
    documentId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<Tagged<Editorial>>;
  getDocument(
    documentId: string,
    options?: { projectId?: string; signal?: AbortSignal },
  ): Promise<Tagged<Schemas["Document"]>>;
  createVariant(
    documentId: string,
    input: CreateDocumentVariantInput,
    key: string,
  ): Promise<Tagged<Schemas["Document"]>>;
  duplicateDocument(
    documentId: string,
    input: DuplicateDocumentInput,
    key: string,
  ): Promise<Tagged<Schemas["Document"]>>;
  getGovernance(
    documentId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<DocumentGovernance>>;
  updateGovernance(
    documentId: string,
    input: ReplaceDocumentGovernance,
    etag: string,
  ): Promise<Tagged<DocumentGovernance>>;
  getHealth(documentId: string, signal?: AbortSignal): Promise<DocumentHealth>;
  listEditorialReviewerCandidates?(
    documentId: string,
    query?: { q?: string; limit?: number; cursor?: string },
    signal?: AbortSignal,
  ): Promise<EditorialReviewerCandidateList>;
  assignEditorialReviewer?(
    documentId: string,
    locale: string,
    input: AssignEditorialReviewer,
    etag: string,
    idempotencyKey: string,
  ): Promise<Tagged<Editorial>>;
}
function problemPointer(problem: unknown): string {
  if (!problem || typeof problem !== "object" || !("errors" in problem)) {
    return "";
  }
  const errors = (problem as { errors?: unknown }).errors;
  if (!Array.isArray(errors) || errors.length === 0) return "";
  const first = errors[0] as { pointer?: unknown } | undefined;
  return typeof first?.pointer === "string" ? first.pointer : "";
}
function problemUnresolvedCount(problem: unknown): number | null {
  if (
    !problem ||
    typeof problem !== "object" ||
    !("unresolvedCount" in problem)
  ) {
    return null;
  }
  const raw = (problem as { unresolvedCount?: unknown }).unresolvedCount;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}
export class EditorError extends Error {
  status: number;
  code?: string;
  readonly pointer?: string;
  problem: unknown;
  constructor(status: number, problem: unknown) {
    const code =
      problem && typeof problem === "object" && "code" in problem
        ? String((problem as { code?: unknown }).code ?? "")
        : undefined;
    const pointer = problemPointer(problem);
    const unresolvedCount = problemUnresolvedCount(problem);
    super(
      status === 422 && hasRetiredAssetIssue(problem)
        ? retiredAssetMessage
        : code === "UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL"
          ? `当前语种仍有 ${unresolvedCount ?? "未解决"} 条未解决批注，项目编校策略已阻止批准；请先解决全部批注后再批准。`
          : code === "VARIANT_ALREADY_EXISTS"
            ? "该语言变体已存在，请直接切换到该语言编辑。"
            : code === "LAST_ACTIVE_VARIANT"
              ? "至少需保留 1 个活跃语言变体（409）；如需移除整篇文档，请改用「删除文档」。"
              : code === "NODE_IN_USE"
                ? "文档或子文档正被活跃站点引用（409），需先解除绑定或勾选强制解绑。"
                : code === "ALREADY_IN_TRASH"
                  ? "目标已在回收站中（409）。"
                  : code === "NOT_IN_TRASH"
                    ? "目标不在回收站中（409）。"
                    : code === "ARCHIVED"
                      ? "所属项目或知识空间已归档冻结（409），当前操作不可用。"
                      : status === 401
                        ? "登录已失效，请重新登录"
                        : status === 403
                          ? "无权执行此操作"
                          : status === 404
                            ? "文档不存在或不可见"
                            : status === 409 || status === 412
                              ? "保存或编校上下文已变化，本地输入已保留。请先比较服务器版本。"
                              : ((status === 422
                                  ? pointer === "/reviewerUserId"
                                    ? "所选审阅人不具备该文档的审阅资格，请重新选择。"
                                    : contentSlugProblem(problem)
                                  : undefined) ??
                                `请求失败 (${status})，本地输入已保留`),
    );
    this.status = status;
    this.code = code;
    this.pointer = pointer || undefined;
    this.problem = problem;
  }
}
export class HttpEditorService implements EditorService {
  readonly demo = false;
  private baseUrl: string;
  private token: string;
  private transport: typeof fetch;
  get cacheNamespace() {
    return this.baseUrl.replace(/\/$/, "");
  }
  constructor(
    baseUrl = "/api/v1",
    token = "",
    transport: typeof fetch = apiFetch,
  ) {
    this.baseUrl = baseUrl;
    this.token = token;
    this.transport = transport;
  }
  private async requestWithHeaders<T>(
    path: string,
    init: RequestInit = {},
    tagged = false,
  ): Promise<Tagged<T> & { headers: Headers }> {
    const res = await managedFetch(
      this.baseUrl.replace(/\/$/, "") + path,
      {
        ...init,
        credentials: "include",
        headers: {
          Accept: "application/json",
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
          ...(init.body ? { "Content-Type": "application/json" } : {}),
          ...init.headers,
        },
      },
      { fetchImpl: this.transport },
    );
    const value: unknown = await res.json().catch(() => null);
    if (!res.ok) throw new EditorError(res.status, value);
    const etag = res.headers.get("ETag") ?? "";
    if (tagged && !STRONG_ETAG_RE.test(etag))
      throw new Error("Core 响应缺少强 ETag，已停止写入");
    return { value: value as T, etag, headers: res.headers };
  }
  private async request<T>(
    path: string,
    init: RequestInit = {},
    tagged = false,
  ): Promise<Tagged<T>> {
    const { value, etag } = await this.requestWithHeaders<T>(
      path,
      init,
      tagged,
    );
    return { value, etag };
  }
  private path(id: string, locale: string, tail: string) {
    return `/documents/${encodeURIComponent(id)}/${tail}?locale=${encodeURIComponent(locale)}`;
  }
  async load(
    id: string,
    locale: string,
    projectId?: string,
    signal?: AbortSignal,
  ): Promise<EditorSnapshot> {
    const init = signal ? { signal } : {};
    const { value: document, etag: documentEtag } = await this.request<
      Schemas["Document"]
    >(`/documents/${encodeURIComponent(id)}`, init, true);
    if (projectId && document.projectId !== projectId)
      throw new EditorError(404, null);
    const [governance, permissions, space, project] = await Promise.all([
      this.request<DocumentGovernance>(
        `/documents/${encodeURIComponent(id)}/governance`,
        init,
        true,
      ),
      this.request<Schemas["PermissionView"]>(
        `/projects/${encodeURIComponent(document.projectId)}/permissions?spaceId=${encodeURIComponent(document.spaceId)}&documentId=${encodeURIComponent(id)}`,
        init,
      ),
      this.request<Schemas["Space"]>(
        `/spaces/${encodeURIComponent(document.spaceId)}`,
        init,
      ).catch((error: unknown) => {
        if (error instanceof EditorError && error.status === 404) return null;
        throw error;
      }),
      this.request<Schemas["Project"]>(
        `/projects/${encodeURIComponent(document.projectId)}`,
        init,
      ),
    ]);

    const spaceName = space?.value.name ?? document.spaceId;
    const defaultLocale =
      space?.value.defaultLocale ??
      project.value.defaultLocale ??
      document.variants[0]?.locale ??
      "zh-CN";
    const baseFrozen =
      (space?.value.lifecycle ?? document.spaceLifecycle ?? "archived") ===
        "archived" || project.value.lifecycle === "archived";

    if (!document.variants.some((v) => v.locale === locale)) {
      throw new MissingLocaleVariantError({
        document,
        documentEtag,
        requestedLocale: locale,
        defaultLocale,
        spaceName,
        actions: permissions.value.actions,
        frozen: baseFrozen,
      });
    }

    const [draft, editorial] = await Promise.all([
      this.request<WorkingCopy>(this.path(id, locale, "draft"), init, true),
      this.request<Editorial>(this.path(id, locale, "editorial"), init, true),
    ]);
    const approvedRevisionSnapshot =
      editorial.value.approvedRevision !== null
        ? await this.getRevision(
            id,
            locale,
            editorial.value.approvedRevision,
            signal,
          ).catch(() => null)
        : null;

    return {
      document,
      documentEtag,
      draft,
      editorial,
      approvedRevisionSnapshot,
      governance,
      actions: permissions.value.actions,
      spaceName,
      projectDefaultLocale: project.value.defaultLocale,
      frozen: baseFrozen || editorial.value.editorialState === "archived",
    };
  }
  getDocument(
    id: string,
    options?: { projectId?: string; signal?: AbortSignal },
  ) {
    const scope = options?.projectId
      ? `?projectId=${encodeURIComponent(options.projectId)}`
      : "";
    return this.request<Schemas["Document"]>(
      `/documents/${encodeURIComponent(id)}${scope}`,
      {
        signal: options?.signal && referenceRequestSignal(options.signal),
        cache: "no-store",
      },
      true,
    );
  }
  createVariant(
    id: string,
    input: CreateDocumentVariantInput,
    key: string,
  ): Promise<Tagged<Schemas["Document"]>> {
    return this.request<Schemas["Document"]>(
      `/documents/${encodeURIComponent(id)}/variants`,
      {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify(input),
      },
      true,
    );
  }
  duplicateDocument(
    id: string,
    input: DuplicateDocumentInput,
    key: string,
  ): Promise<Tagged<Schemas["Document"]>> {
    return this.request<Schemas["Document"]>(
      `/documents/${encodeURIComponent(id)}/duplicate`,
      {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify(input),
      },
      true,
    );
  }
  async listReferenceDocuments(
    projectId: string,
    filter: { q: string; spaceId: string; cursor: string | null },
    signal: AbortSignal,
  ): Promise<ReferenceDocumentPage> {
    const query = new URLSearchParams({ limit: "10" });
    if (filter.q) query.set("q", filter.q);
    if (filter.spaceId) query.set("spaceId", filter.spaceId);
    if (filter.cursor) query.set("cursor", filter.cursor);
    return (
      await this.request<ReferenceDocumentPage>(
        `/projects/${encodeURIComponent(projectId)}/documents?${query}`,
        { signal: referenceRequestSignal(signal), cache: "no-store" },
      )
    ).value;
  }
  async listReferenceSpaces(projectId: string, signal: AbortSignal) {
    const spaces: ReferenceSpace[] = [];
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const page: Tagged<Schemas["SpaceList"]> = await this.request(
        `/projects/${encodeURIComponent(projectId)}/spaces?${query}`,
        { signal: referenceRequestSignal(signal), cache: "no-store" },
      );
      spaces.push(...page.value.items);
      cursor = page.value.nextCursor;
    } while (cursor);
    return spaces;
  }
  getGovernance(id: string) {
    return this.request<DocumentGovernance>(
      `/documents/${encodeURIComponent(id)}/governance`,
      {},
      true,
    );
  }
  getHealth(id: string) {
    return this.request<DocumentHealth>(
      `/documents/${encodeURIComponent(id)}/health`,
    ).then((tagged) => tagged.value);
  }
  updateGovernance(id: string, input: ReplaceDocumentGovernance, etag: string) {
    return this.request<DocumentGovernance>(
      `/documents/${encodeURIComponent(id)}/governance`,
      {
        method: "PUT",
        headers: { "If-Match": etag },
        body: JSON.stringify(input),
      },
      true,
    );
  }
  async save(
    id: string,
    locale: string,
    input: SaveDraft,
    etag: string,
  ): Promise<SaveDraftResult> {
    const payload = JSON.stringify(input);
    const compressed = await compressGzipJsonPayload(payload);
    const res = await this.requestWithHeaders<WorkingCopy>(
      this.path(id, locale, "draft"),
      {
        method: "PUT",
        headers: {
          "If-Match": etag,
          ...(compressed ? { "Content-Encoding": "gzip" } : {}),
        },
        body: (compressed ?? payload) as BodyInit,
      },
      true,
    );
    const rawDocEtag = res.headers.get("X-Document-ETag") ?? "";
    const rawGovEtag = res.headers.get("X-Document-Governance-ETag") ?? "";
    return {
      value: res.value,
      etag: res.etag,
      ...(STRONG_ETAG_RE.test(rawDocEtag) ? { documentEtag: rawDocEtag } : {}),
      ...(STRONG_ETAG_RE.test(rawGovEtag)
        ? { governanceEtag: rawGovEtag }
        : {}),
    };
  }
  async freeze(
    id: string,
    locale: string,
    input: Schemas["CreateRevision"],
    key: string,
  ) {
    return (
      await this.request<Revision>(this.path(id, locale, "revisions"), {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify(input),
      })
    ).value;
  }
  decide(
    id: string,
    locale: string,
    input: Schemas["EditorialAction"],
    etag: string,
    key: string,
  ) {
    return this.request<Editorial>(
      this.path(id, locale, "editorial"),
      {
        method: "POST",
        headers: { "If-Match": etag, "Idempotency-Key": key },
        body: JSON.stringify(input),
      },
      true,
    );
  }
  async history(
    id: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<Revision[]> {
    const revisions: Revision[] = [];
    let cursor: string | null = null;
    do {
      signal?.throwIfAborted();
      const pageQuery: string = `&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const page: Tagged<Schemas["RevisionList"]> = await this.request<
        Schemas["RevisionList"]
      >(
        this.path(id, locale, "revisions") + pageQuery,
        signal ? { signal } : {},
      );
      revisions.push(...page.value.items.map(toRevision));
      if (page.value.nextCursor === cursor) break;
      cursor = page.value.nextCursor ?? null;
    } while (cursor);
    return revisions;
  }
  async getWorkingCopy(
    id: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<WorkingCopy> {
    const res = await this.request<WorkingCopy>(
      this.path(id, locale, "draft"),
      {
        signal: signal && referenceRequestSignal(signal),
        cache: "no-store",
      },
      true,
    );
    return res.value;
  }
  async getRevision(
    id: string,
    locale: string,
    revision: number,
    signal?: AbortSignal,
  ): Promise<Revision | null> {
    const list = await this.request<Schemas["RevisionList"]>(
      this.path(id, locale, "revisions") +
        `&revision=${encodeURIComponent(revision)}`,
      { signal: signal && referenceRequestSignal(signal), cache: "no-store" },
    );
    const first = list.value.items?.[0];
    return first ? toRevision(first) : null;
  }
  getEditorial(
    id: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<Tagged<Editorial>> {
    return this.request<Editorial>(
      this.path(id, locale, "editorial"),
      signal ? { signal } : {},
      true,
    );
  }
  async listEditorialReviewerCandidates(
    documentId: string,
    query: { q?: string; limit?: number; cursor?: string } = {},
    signal?: AbortSignal,
  ): Promise<EditorialReviewerCandidateList> {
    const params = new URLSearchParams();
    if (query.q?.trim()) params.set("q", query.q.trim());
    if (query.limit !== undefined) params.set("limit", String(query.limit));
    if (query.cursor) params.set("cursor", query.cursor);
    const qs = params.toString();
    return (
      await this.request<EditorialReviewerCandidateList>(
        `/documents/${encodeURIComponent(documentId)}/editorial/reviewer-candidates${qs ? `?${qs}` : ""}`,
        signal ? { signal } : {},
      )
    ).value;
  }
  assignEditorialReviewer(
    documentId: string,
    locale: string,
    input: AssignEditorialReviewer,
    etag: string,
    idempotencyKey: string,
  ): Promise<Tagged<Editorial>> {
    return this.request<Editorial>(
      `/documents/${encodeURIComponent(documentId)}/editorial/reviewer?locale=${encodeURIComponent(locale)}`,
      {
        method: "PUT",
        headers: {
          "If-Match": etag,
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(input),
      },
      true,
    );
  }
}
