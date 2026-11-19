import { contentSlugProblem } from "./contentSlug.ts";
import type { components } from "@docfabric/core-client";
import { apiFetch, hasRetiredAssetIssue, retiredAssetMessage } from "./http.ts";

type Schemas = components["schemas"];
export type ReferenceDocument = Schemas["Document"];
export type ReferenceDocumentPage = Schemas["DocumentList"];
export type ReferenceSpace = Pick<Schemas["Space"], "spaceId" | "name">;
export type CrossSiteDocumentTarget = Schemas["CrossSiteDocumentTargetChoice"];
export type CrossSiteDocumentTargetPage =
  Schemas["CrossSiteDocumentTargetPage"];
export type WorkingCopy = Schemas["WorkingCopy"];
export type SaveDraft = Schemas["SaveWorkingCopy"];
export type Revision = Schemas["Revision"];
export type Editorial = Schemas["Editorial"];
export type DocumentGovernance = Schemas["DocumentGovernance"];
export type ReplaceDocumentGovernance = Schemas["ReplaceDocumentGovernance"];
export type DocumentHealth = Schemas["DocumentHealth"];
export type HealthIssue = Schemas["HealthIssue"];

function referenceRequestSignal(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
}
export interface Tagged<T> {
  value: T;
  etag: string;
}
export interface EditorSnapshot {
  document: Schemas["Document"];
  documentEtag: string;
  draft: Tagged<WorkingCopy>;
  editorial: Tagged<Editorial>;
  governance: Tagged<DocumentGovernance>;
  actions: string[];
  frozen: boolean;
  spaceName: string;
  collections: { collectionId: string; name: string }[];
  availableCollections: { collectionId: string; name: string }[];
  availableVersions: Schemas["ProjectVersion"][];
}
export interface EditorService {
  readonly demo: boolean;
  readonly cacheNamespace?: string;
  load(
    documentId: string,
    locale: string,
    projectId?: string,
  ): Promise<EditorSnapshot>;
  save(
    documentId: string,
    locale: string,
    input: SaveDraft,
    etag: string,
  ): Promise<Tagged<WorkingCopy>>;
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
  history(documentId: string, locale: string): Promise<Revision[]>;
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
  getEditorial(documentId: string, locale: string): Promise<Tagged<Editorial>>;
  updateMembership(
    documentId: string,
    membership: Schemas["Membership"],
    etag: string,
  ): Promise<Tagged<Schemas["Document"]>>;
  getDocument(
    documentId: string,
    options?: { projectId?: string; signal?: AbortSignal },
  ): Promise<Tagged<Schemas["Document"]>>;
  getGovernance(documentId: string): Promise<Tagged<DocumentGovernance>>;
  updateGovernance(
    documentId: string,
    input: ReplaceDocumentGovernance,
    etag: string,
  ): Promise<Tagged<DocumentGovernance>>;
  getHealth(documentId: string): Promise<DocumentHealth>;
}
export class EditorError extends Error {
  status: number;
  problem: unknown;
  constructor(status: number, problem: unknown) {
    super(
      status === 422 && hasRetiredAssetIssue(problem)
        ? retiredAssetMessage
        : status === 401
          ? "登录已失效，请重新登录"
          : status === 403
            ? "无权执行此操作"
            : status === 404
              ? "文档不存在或不可见"
              : status === 409 || status === 412
                ? "保存或编校上下文已变化，本地输入已保留。请先比较服务器版本。"
                : ((status === 422 ? contentSlugProblem(problem) : undefined) ??
                  `请求失败 (${status})，本地输入已保留`),
    );
    this.status = status;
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
  private async request<T>(
    path: string,
    init: RequestInit = {},
    tagged = false,
  ): Promise<Tagged<T>> {
    const res = await this.transport(this.baseUrl.replace(/\/$/, "") + path, {
      ...init,
      credentials: "include",
      headers: {
        Accept: "application/json",
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
    const value: unknown = await res.json().catch(() => null);
    if (!res.ok) throw new EditorError(res.status, value);
    const etag = res.headers.get("ETag") ?? "";
    if (tagged && !/^"[^"\r\n]+"$/.test(etag))
      throw new Error("Core 响应缺少强 ETag，已停止写入");
    return { value: value as T, etag };
  }
  private path(id: string, locale: string, tail: string) {
    return `/documents/${encodeURIComponent(id)}/${tail}?locale=${encodeURIComponent(locale)}`;
  }
  async load(
    id: string,
    locale: string,
    projectId?: string,
  ): Promise<EditorSnapshot> {
    const { value: document, etag: documentEtag } = await this.request<
      Schemas["Document"]
    >(`/documents/${encodeURIComponent(id)}`, {}, true);
    if (projectId && document.projectId !== projectId)
      throw new EditorError(404, null);
    const [
      draft,
      editorial,
      governance,
      permissions,
      space,
      project,
      spaceCollections,
      projectVersions,
    ] = await Promise.all([
      this.request<WorkingCopy>(this.path(id, locale, "draft"), {}, true),
      this.request<Editorial>(this.path(id, locale, "editorial"), {}, true),
      this.request<DocumentGovernance>(
        `/documents/${encodeURIComponent(id)}/governance`,
        {},
        true,
      ),
      this.request<Schemas["PermissionView"]>(
        `/projects/${encodeURIComponent(document.projectId)}/permissions?spaceId=${encodeURIComponent(document.spaceId)}&documentId=${encodeURIComponent(id)}`,
      ),
      this.request<Schemas["Space"]>(
        `/spaces/${encodeURIComponent(document.spaceId)}`,
      ).catch((error: unknown) => {
        if (error instanceof EditorError && error.status === 404) return null;
        throw error;
      }),
      this.request<Schemas["Project"]>(
        `/projects/${encodeURIComponent(document.projectId)}`,
      ),
      this.request<Schemas["CollectionList"]>(
        `/spaces/${encodeURIComponent(document.spaceId)}/collections`,
      ).catch(() => ({
        value: { items: [] as Schemas["Collection"][] },
        etag: "",
      })),
      this.request<Schemas["ProjectVersionList"]>(
        `/projects/${encodeURIComponent(document.projectId)}/versions`,
      ).catch(() => ({
        value: { items: [] as Schemas["ProjectVersion"][] },
        etag: "",
      })),
    ]);
    const availableCollections = (spaceCollections.value.items ?? []).map(
      (c) => ({
        collectionId: c.collectionId,
        name: c.name,
      }),
    );
    const availableVersions = projectVersions.value.items ?? [];
    const availableMap = new Map(
      availableCollections.map((c) => [c.collectionId, c.name]),
    );
    // Resolve only this authorized Document's memberships; never enumerate hidden titles.
    const collections = await Promise.all(
      document.membership.collectionIds.map(async (collectionId) => {
        if (availableMap.has(collectionId)) {
          return { collectionId, name: availableMap.get(collectionId)! };
        }
        if (!space) return { collectionId, name: collectionId };
        const { value } = await this.request<Schemas["Collection"]>(
          `/collections/${encodeURIComponent(collectionId)}`,
        );
        return { collectionId, name: value.name };
      }),
    );
    return {
      document,
      documentEtag,
      draft,
      editorial,
      governance,
      actions: permissions.value.actions,
      spaceName: space?.value.name ?? document.spaceId,
      collections,
      availableCollections,
      availableVersions,
      frozen:
        (space?.value.lifecycle ?? document.spaceLifecycle ?? "archived") ===
          "archived" ||
        project.value.lifecycle === "archived" ||
        editorial.value.editorialState === "archived",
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
  /**
   * P3-T019 jointly filtered cross-site target read. The server filters by the
   * caller's effective Site and Document read access before counting or
   * paginating; hidden, foreign and missing targets are indistinguishable.
   */
  async listCrossSiteDocumentTargets(
    projectId: string,
    filter: {
      locale: string;
      query: string;
      consumingSiteId?: string;
      cursor: string | null;
      limit?: number;
    },
    signal: AbortSignal,
  ): Promise<CrossSiteDocumentTargetPage> {
    const query = new URLSearchParams({
      locale: filter.locale,
      limit: String(filter.limit ?? 50),
    });
    if (filter.query) query.set("query", filter.query);
    if (filter.consumingSiteId)
      query.set("consumingSiteId", filter.consumingSiteId);
    if (filter.cursor) query.set("cursor", filter.cursor);
    return (
      await this.request<CrossSiteDocumentTargetPage>(
        `/projects/${encodeURIComponent(projectId)}/cross-site-document-targets?${query}`,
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
  updateMembership(
    id: string,
    membership: Schemas["Membership"],
    etag: string,
  ) {
    return this.request<Schemas["Document"]>(
      `/documents/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "If-Match": etag },
        body: JSON.stringify(membership),
      },
      true,
    );
  }
  save(id: string, locale: string, input: SaveDraft, etag: string) {
    return this.request<WorkingCopy>(
      this.path(id, locale, "draft"),
      {
        method: "PUT",
        headers: { "If-Match": etag },
        body: JSON.stringify(input),
      },
      true,
    );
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
  async history(id: string, locale: string) {
    return (
      await this.request<Schemas["RevisionList"]>(
        this.path(id, locale, "revisions") + "&limit=100",
      )
    ).value.items;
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
    return list.value.items?.[0] ?? null;
  }
  getEditorial(id: string, locale: string): Promise<Tagged<Editorial>> {
    return this.request<Editorial>(
      this.path(id, locale, "editorial"),
      {},
      true,
    );
  }
}
