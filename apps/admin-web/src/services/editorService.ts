import type { components } from "@docfabric/core-client";

type Schemas = components["schemas"];
export type WorkingCopy = Schemas["WorkingCopy"];
export type SaveDraft = Schemas["SaveWorkingCopy"];
export type Revision = Schemas["Revision"];
export type Editorial = Schemas["Editorial"];
export interface Tagged<T> {
  value: T;
  etag: string;
}
export interface EditorSnapshot {
  document: Schemas["Document"];
  draft: Tagged<WorkingCopy>;
  editorial: Tagged<Editorial>;
  actions: string[];
  frozen: boolean;
  spaceName: string;
  collections: { collectionId: string; name: string }[];
}
export interface EditorService {
  readonly demo: boolean;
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
}
export class EditorError extends Error {
  status: number;
  problem: unknown;
  constructor(status: number, problem: unknown) {
    super(
      status === 401
        ? "登录已失效，请连接 Core API"
        : status === 403
          ? "无权执行此操作"
          : status === 404
            ? "文档不存在或不可见"
            : status === 409 || status === 412
              ? "保存或编校上下文已变化，本地输入已保留。请先比较服务器版本。"
              : `请求失败 (${status})，本地输入已保留`,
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
  constructor(
    baseUrl = "/api/v1",
    token = "",
    transport: typeof fetch = globalThis.fetch.bind(globalThis),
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
    const { value: document } = await this.request<Schemas["Document"]>(
      `/documents/${encodeURIComponent(id)}`,
    );
    if (projectId && document.projectId !== projectId)
      throw new EditorError(404, null);
    const [draft, editorial, permissions, space, project] = await Promise.all([
      this.request<WorkingCopy>(this.path(id, locale, "draft"), {}, true),
      this.request<Editorial>(this.path(id, locale, "editorial"), {}, true),
      this.request<Schemas["PermissionView"]>(
        `/projects/${encodeURIComponent(document.projectId)}/permissions?spaceId=${encodeURIComponent(document.spaceId)}&documentId=${encodeURIComponent(id)}`,
      ),
      this.request<Schemas["Space"]>(
        `/spaces/${encodeURIComponent(document.spaceId)}`,
      ),
      this.request<Schemas["Project"]>(
        `/projects/${encodeURIComponent(document.projectId)}`,
      ),
    ]);
    // Resolve only this authorized Document's memberships; never enumerate hidden titles.
    const collections = await Promise.all(
      document.membership.collectionIds.map(async (collectionId) => {
        const { value } = await this.request<Schemas["Collection"]>(
          `/collections/${encodeURIComponent(collectionId)}`,
        );
        return { collectionId, name: value.name };
      }),
    );
    return {
      document,
      draft,
      editorial,
      actions: permissions.value.actions,
      spaceName: space.value.name,
      collections,
      frozen:
        space.value.lifecycle === "archived" ||
        project.value.lifecycle === "archived" ||
        editorial.value.editorialState === "archived",
    };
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
}
