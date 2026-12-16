import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
import {
  invalidateWriteScope,
  managedFetch,
  unauthorizedEvent,
} from "./http.ts";

export type AssetCleanupJob = components["schemas"]["AssetCleanupJob"];
export type AssetCleanupAction =
  components["schemas"]["AssetCleanupCommand"]["action"];

export type CoreAsset = components["schemas"]["Asset"];
export type CoreAssetVersion = components["schemas"]["AssetVersion"];
export type CoreAssetVersionDetails =
  components["schemas"]["AssetVersionDetails"];
export type CoreAssetVersionContent =
  components["schemas"]["AssetVersionContent"];
export type CoreAssetPreviewResponse =
  components["schemas"]["AssetPreviewResponse"];
export type CoreAssetQueryItem = components["schemas"]["AssetQueryItem"];
export type AssetPreviewVariant = components["schemas"]["AssetPreviewVariant"];
export type AssetQuerySortKey = components["schemas"]["AssetQuerySort"];
export type CoreAssetFolder = components["schemas"]["AssetFolder"];
export type CoreAssetFolderList = components["schemas"]["AssetFolderList"];
export type CoreCreateAssetFolder = components["schemas"]["CreateAssetFolder"];
export type CoreRenameAssetFolder = components["schemas"]["RenameAssetFolder"];
export type CoreMoveAssets = components["schemas"]["MoveAssets"];
export type CoreMoveAssetsResult = components["schemas"]["MoveAssetsResult"];
export type CoreCreateAsset = components["schemas"]["CreateAsset"];
export type CoreImportAssetFromUrl =
  components["schemas"]["ImportAssetFromUrl"];
export type CoreReplaceAsset = components["schemas"]["ReplaceAsset"];
export type CoreUpdateAsset = components["schemas"]["UpdateAsset"];

export interface Asset extends CoreAsset {
  byteSize?: number;
  mediaType?: string;
  dimensions?: string;
  tags?: string[];
  updatedAt?: string;
  uploader?: string;
}

export interface AssetVersion extends CoreAssetVersion {}

/**
 * One current-version summary exactly as `queryAssets` returns it. The extra
 * optional fields exist only for the offline fixture (tags/uploader are not in
 * the formal contract and must stay undefined for real Core responses).
 */
export interface AssetQueryItem extends CoreAssetQueryItem {
  tags?: string[];
  uploader?: string;
}

export interface AssetQueryPage {
  items: AssetQueryItem[];
  nextCursor: string | null;
}

/** Formal `queryAssets` filters; every page re-sends the same normalized set. */
export interface AssetQueryParams {
  /** Literal case-insensitive substring of name or defaultAltText. */
  q?: string;
  /** Exact declared media type of the current version. */
  mediaType?: string;
  /** Server-verified image insertion capability of the current version. */
  canInsertImage?: boolean;
  /** One exact folder of this Project; absent means every folder. */
  folderId?: string;
  /** System view: whole Project (`all`) or only Assets without a folder. */
  scope?: "all" | "ungrouped";
  sort?: AssetQuerySortKey;
  direction?: "asc" | "desc";
  limit?: number;
  cursor?: string;
}

export interface AssetCitation {
  id: string;
  type: "document" | "publication";
  title: string;
  documentId?: string;
  publicationNo?: number;
  lockedVersion: number;
  channel?: string;
}

export interface AssetUploadTask {
  id: string;
  fileName: string;
  fileSize: number;
  progress: number;
  status: "uploading" | "failed" | "completed";
  error?: string;
}

export interface AssetQueryOptions {
  cursor?: string;
  limit?: number;
  /** Legacy fixture-only filters; `queryAssets` carries the formal ones. */
  search?: string;
  type?: string;
  usage?: "all" | "used" | "unused";
  sort?: "updated" | "name" | "citations";
}

/**
 * Which derived fields the service can actually fill. `queryAssets` returns the
 * current version summary (media type, byte size, created time, inspection), so
 * the library list renders metadata without any extra request. Tags, uploader,
 * citation aggregation and a same-range total stay absent from the contract.
 */
export interface AssetCapabilities {
  byteSize: boolean;
  dimensions: boolean;
  tags: boolean;
  updatedAt: boolean;
  uploader: boolean;
  citations: boolean;
  /** The list response has no total-count field; false means loaded-count only. */
  totalCount: boolean;
  usageFilter: boolean;
  /** `listAssetFolders`/folder CRUD/move are contracted (P2-T039). */
  folders: boolean;
}

export interface AssetService {
  readonly demo: boolean;
  /** Calibers the underlying representation can honestly provide. */
  readonly capabilities: AssetCapabilities;
  /**
   * One page of current-version summaries (P2-T038 browse path). Filters,
   * ordering and continuation happen server-side; never loop this to
   * accumulate the whole library.
   */
  queryAssets(
    projectId: string,
    params?: AssetQueryParams,
    signal?: AbortSignal,
  ): Promise<AssetQueryPage>;
  /**
   * Legacy full-list operation (`listAssets`). Kept for contract completeness
   * and older callers; the library list, grid and both pickers use
   * `queryAssets` instead.
   */
  listAssets(
    projectId: string,
    options?: AssetQueryOptions,
  ): Promise<{
    items: Asset[];
    nextCursor: string | null;
    totalCount: number;
  }>;
  getAsset(assetId: string, signal?: AbortSignal): Promise<Tagged<Asset>>;
  createAsset(
    projectId: string,
    input: CoreCreateAsset,
    idempotencyKey?: string,
    /** 真实请求字节进度（0..1）；重试必须复用同一 idempotencyKey。 */
    onProgress?: (fraction: number) => void,
  ): Promise<Asset>;
  importAssetFromUrl(
    projectId: string,
    input: CoreImportAssetFromUrl,
    idempotencyKey?: string,
  ): Promise<Asset>;
  updateAsset(
    assetId: string,
    input: CoreUpdateAsset,
    etag: string,
  ): Promise<Tagged<Asset>>;
  listAssetVersions(
    assetId: string,
    signal?: AbortSignal,
  ): Promise<AssetVersion[]>;
  replaceAsset(
    assetId: string,
    input: CoreReplaceAsset,
    idempotencyKey?: string,
    onProgress?: (fraction: number) => void,
  ): Promise<AssetVersion>;
  /** Exact immutable version metadata plus the inspection/preview state. */
  getAssetVersion(
    assetId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<CoreAssetVersionDetails>;
  /** Derived PNG preview of one exact version; never the source bytes. */
  getAssetVersionPreview(
    assetId: string,
    version: number,
    variant: AssetPreviewVariant,
    signal?: AbortSignal,
  ): Promise<CoreAssetPreviewResponse>;
  getAssetVersionContent(
    assetId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<CoreAssetVersionContent>;
  getCitations(assetId: string, projectId: string): Promise<AssetCitation[]>;
  /** One flat folder navigation page plus the "未分组" count. */
  listAssetFolders(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<CoreAssetFolderList>;
  /** One folder representation; the ETag is the rename If-Match basis. */
  getAssetFolder(folderId: string): Promise<Tagged<CoreAssetFolder>>;
  createAssetFolder(
    projectId: string,
    input: CoreCreateAssetFolder,
    idempotencyKey?: string,
  ): Promise<Tagged<CoreAssetFolder>>;
  renameAssetFolder(
    folderId: string,
    input: CoreRenameAssetFolder,
    etag: string,
  ): Promise<Tagged<CoreAssetFolder>>;
  deleteAssetFolder(folderId: string): Promise<void>;
  /** All-or-nothing batch move to one folder or to "未分组". */
  moveAssets(
    projectId: string,
    input: CoreMoveAssets,
    idempotencyKey?: string,
  ): Promise<CoreMoveAssetsResult>;
}

// --------------------------------------------------------------------------
// Real HTTP Core API Client Implementation
// --------------------------------------------------------------------------

interface AssetProblemBody {
  code?: string;
  errors?: { pointer?: string; code?: string }[];
}

export function assetHttpError(
  status: number,
  body: unknown,
  url: string,
): Error {
  const problem = (body ?? {}) as AssetProblemBody;
  let message: string;
  switch (problem.code) {
    case "ASSET_CLEANUP_STATE":
      message = "清理任务状态已变化。请刷新任务后继续。";
      break;
    case "ASSET_FOLDER_NAME_CONFLICT":
      message = "同一项目内已存在同名文件夹（忽略大小写与首尾空白）。";
      break;
    case "ASSET_FOLDER_NOT_EMPTY":
      message = "文件夹中仍有素材：请先把素材移动到其他文件夹或「未分组」。";
      break;
    case "ARCHIVED":
      message = "目标已归档冻结：归档的项目拒绝素材写入。";
      break;
    case "RESOURCE_CONFLICT":
      message = "素材表示已被并发修改（ETag 不一致），请重新加载。";
      break;
    case "PRECONDITION_REQUIRED":
      message = "缺少 If-Match 前置条件，无法安全提交。";
      break;
    case "FORBIDDEN":
      message = "服务器拒绝：当前身份不具备该素材操作权限（403）。";
      break;
    case "NOT_FOUND":
      message = "素材不存在或不可见（同形 404，不区分无权与缺失）。";
      break;
    case "VALIDATION_FAILED": {
      // 管理端严格上传模式（P2-T040）在 errors[] 里给出可操作的原因；
      // 旧调用没有这些 code，仍使用通用文案。
      const issue = problem.errors?.[0]?.code;
      if (issue === "unsupported_media_type")
        message = "仅支持 PNG、JPEG、WebP、SVG 与 PDF；该文件类型不在此范围。";
      else if (issue === "media_type_mismatch")
        message = "文件内容与声明的媒体类型不符，请重新选择正确的类型。";
      else if (issue === "content_corrupt")
        message = "文件无法解码或已损坏，请重新导出后再上传。";
      else message = "素材内容或元数据校验失败（422）。";
      break;
    }
    default:
      if (status === 401) message = "登录已失效，请重新登录。";
      else if (status === 403) message = "当前账号无访问权限（403）。";
      else if (status === 404) message = "素材不存在或不可见（404）。";
      else if (status === 409) message = "目标状态拒绝该操作（409）。";
      else if (status === 412)
        message = "并发前置条件失败（412），请重新加载。";
      else if (status === 503)
        message = "对象存储暂不可用（503）；元数据未提交，可用同一幂等键重试。";
      else message = `请求失败（HTTP ${status}）。`;
  }
  const err = new Error(message);
  (err as Error & { status: number }).status = status;
  (err as Error & { code?: string }).code = problem.code;
  (err as Error & { body: unknown }).body = body;
  (err as Error & { url?: string }).url = url;
  return err;
}

export class HttpAssetService implements AssetService {
  readonly demo = false;
  readonly capabilities: AssetCapabilities = {
    // One page of current-version summaries already carries media type, byte
    // size, created time and the server-side inspection; tags, uploader,
    // citation aggregation and a same-range library total are not contracted.
    byteSize: true,
    dimensions: true,
    tags: false,
    updatedAt: true,
    uploader: false,
    citations: false,
    totalCount: false,
    usageFilter: false,
    folders: true,
  };
  private readonly baseUrl: string;
  private readonly getHeaders: () => Record<string, string>;

  constructor(
    baseUrl = "/api/v1",
    getHeaders: () => Record<string, string> = () => ({}),
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.getHeaders = getHeaders;
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<{ data: T; headers: Headers }> {
    const url = `${this.baseUrl}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
    const headers = new Headers({
      Accept: "application/json",
      ...this.getHeaders(),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers as Record<string, string>),
    });

    const res = await managedFetch(url, { ...options, headers });
    if (!res.ok) {
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        // status-only error remains visible
      }
      throw assetHttpError(res.status, body, url);
    }

    const data = (res.status === 204 ? null : await res.json()) as T;
    return { data, headers: res.headers };
  }

  /**
   * 上传专用请求：需要真实字节进度时使用 XHR（fetch 不暴露上传进度）。
   * 错误仍走同一条 assetHttpError 映射；认证失效按 apiFetch 的口径广播。
   */
  private uploadJson<T>(
    endpoint: string,
    body: unknown,
    headers: Record<string, string>,
    onProgress?: (fraction: number) => void,
  ): Promise<{ data: T; headers: Headers }> {
    const url = `${this.baseUrl}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("POST", url);
      request.responseType = "text";
      new Headers({
        Accept: "application/json",
        ...this.getHeaders(),
        "Content-Type": "application/json",
        ...headers,
      }).forEach((value, key) => request.setRequestHeader(key, value));
      request.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0)
          onProgress?.(event.loaded / event.total);
      };
      request.onerror = () => reject(new Error("网络请求失败，请重试。"));
      request.onload = () => {
        let parsed: unknown = null;
        if (request.responseText) {
          try {
            parsed = JSON.parse(request.responseText);
          } catch {
            // status-only error remains visible
          }
        }
        if (request.status < 200 || request.status >= 300) {
          if (request.status === 401) window.dispatchEvent(unauthorizedEvent());
          reject(assetHttpError(request.status, parsed, url));
          return;
        }
        const responseHeaders = new Headers();
        request
          .getAllResponseHeaders()
          .trim()
          .split(/[\r\n]+/)
          .forEach((line) => {
            const separator = line.indexOf(":");
            if (separator > 0)
              responseHeaders.append(
                line.slice(0, separator).trim(),
                line.slice(separator + 1).trim(),
              );
          });
        invalidateWriteScope(url);
        resolve({ data: parsed as T, headers: responseHeaders });
      };
      request.send(JSON.stringify(body));
    });
  }

  async latestCleanup(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<AssetCleanupJob | null> {
    const { data } = await this.request<AssetCleanupJob | null>(
      `/projects/${projectId}/asset-cleanup`,
      { signal },
    );
    return data;
  }

  async startCleanup(projectId: string, key: string): Promise<AssetCleanupJob> {
    const { data } = await this.request<AssetCleanupJob>(
      `/projects/${projectId}/asset-cleanup`,
      { method: "POST", headers: { "Idempotency-Key": key } },
    );
    return data;
  }

  async getCleanup(
    projectId: string,
    jobId: string,
    after?: string,
    signal?: AbortSignal,
  ): Promise<AssetCleanupJob> {
    const query = after ? `?${new URLSearchParams({ after })}` : "";
    const { data } = await this.request<AssetCleanupJob>(
      `/projects/${projectId}/asset-cleanup/${jobId}${query}`,
      { signal },
    );
    return data;
  }

  async actOnCleanup(
    projectId: string,
    jobId: string,
    action: AssetCleanupAction,
  ): Promise<AssetCleanupJob> {
    const { data } = await this.request<AssetCleanupJob>(
      `/projects/${projectId}/asset-cleanup/${jobId}`,
      { method: "POST", body: JSON.stringify({ action }) },
    );
    return data;
  }

  async queryAssets(
    projectId: string,
    params: AssetQueryParams = {},
    signal?: AbortSignal,
  ): Promise<AssetQueryPage> {
    const query = new URLSearchParams();
    if (params.q) query.set("q", params.q);
    if (params.mediaType) query.set("mediaType", params.mediaType);
    if (params.canInsertImage !== undefined)
      query.set("canInsertImage", String(params.canInsertImage));
    if (params.folderId) query.set("folderId", params.folderId);
    if (params.scope) query.set("scope", params.scope);
    if (params.sort) query.set("sort", params.sort);
    if (params.direction) query.set("direction", params.direction);
    if (params.limit) query.set("limit", String(params.limit));
    if (params.cursor) query.set("cursor", params.cursor);
    const qs = query.toString() ? `?${query.toString()}` : "";
    const { data } = await this.request<AssetQueryPage>(
      `/projects/${projectId}/assets/query${qs}`,
      { signal },
    );
    return data;
  }

  /**
   * Legacy `listAssets`: exactly one page of Asset identities. This path never
   * accumulates the library and never filters client-side; browsing uses
   * `queryAssets`, which also returns the current-version summary.
   */
  async listAssets(
    projectId: string,
    options: AssetQueryOptions = {},
  ): Promise<{
    items: Asset[];
    nextCursor: string | null;
    totalCount: number;
  }> {
    const query = new URLSearchParams();
    if (options.cursor) query.set("cursor", options.cursor);
    if (options.limit) query.set("limit", String(options.limit));
    const qs = query.toString() ? `?${query.toString()}` : "";
    const { data } = await this.request<{
      items: CoreAsset[];
      nextCursor: string | null;
    }>(`/projects/${projectId}/assets${qs}`);
    const items = data.items.map((asset) => ({ ...asset }));
    return {
      items,
      nextCursor: data.nextCursor,
      // The contract has no total; report only this page's visible count.
      totalCount: items.length,
    };
  }

  async getAsset(
    assetId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<Asset>> {
    const { data, headers } = await this.request<CoreAsset>(
      `/assets/${assetId}`,
      { signal },
    );
    const etag = headers.get("ETag") ?? "";
    return {
      value: { ...data },
      etag,
    };
  }

  async createAsset(
    projectId: string,
    input: CoreCreateAsset,
    idempotencyKey?: string,
    onProgress?: (fraction: number) => void,
  ): Promise<Asset> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey ?? randomId(),
    };
    const endpoint = `/projects/${projectId}/assets`;
    const { data } = onProgress
      ? await this.uploadJson<CoreAsset>(endpoint, input, headers, onProgress)
      : await this.request<CoreAsset>(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(input),
        });
    return { ...data };
  }

  async importAssetFromUrl(
    projectId: string,
    input: CoreImportAssetFromUrl,
    idempotencyKey?: string,
  ): Promise<Asset> {
    const { data } = await this.request<CoreAsset>(
      `/projects/${projectId}/assets/import-url`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey ?? randomId(),
        },
        body: JSON.stringify(input),
      },
    );
    return { ...data };
  }

  async updateAsset(
    assetId: string,
    input: CoreUpdateAsset,
    etag: string,
  ): Promise<Tagged<Asset>> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "If-Match": etag,
    };

    const { data, headers: resHeaders } = await this.request<CoreAsset>(
      `/assets/${assetId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify(input),
      },
    );
    return {
      value: { ...data },
      etag: resHeaders.get("ETag") ?? "",
    };
  }

  async listAssetVersions(
    assetId: string,
    signal?: AbortSignal,
  ): Promise<AssetVersion[]> {
    const items: CoreAssetVersion[] = [];
    let cursor: string | null = null;
    do {
      signal?.throwIfAborted();
      const query = new URLSearchParams({ limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const { data } = await this.request<{
        items: CoreAssetVersion[];
        nextCursor: string | null;
      }>(`/assets/${assetId}/versions?${query.toString()}`, { signal });
      items.push(...data.items);
      if (data.nextCursor === cursor) break;
      cursor = data.nextCursor;
    } while (cursor);
    return items;
  }

  async replaceAsset(
    assetId: string,
    input: CoreReplaceAsset,
    idempotencyKey?: string,
    onProgress?: (fraction: number) => void,
  ): Promise<AssetVersion> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey ?? randomId(),
    };
    const endpoint = `/assets/${assetId}/versions`;
    const { data } = onProgress
      ? await this.uploadJson<CoreAssetVersion>(
          endpoint,
          input,
          headers,
          onProgress,
        )
      : await this.request<CoreAssetVersion>(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(input),
        });
    return { ...data };
  }

  async getAssetVersion(
    assetId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<CoreAssetVersionDetails> {
    const { data } = await this.request<CoreAssetVersionDetails>(
      `/assets/${assetId}/versions/${version}`,
      { signal },
    );
    return { ...data };
  }

  async getAssetVersionPreview(
    assetId: string,
    version: number,
    variant: AssetPreviewVariant,
    signal?: AbortSignal,
  ): Promise<CoreAssetPreviewResponse> {
    const { data } = await this.request<CoreAssetPreviewResponse>(
      `/assets/${assetId}/versions/${version}/previews/${variant}`,
      { signal },
    );
    return { ...data };
  }

  async getAssetVersionContent(
    assetId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<CoreAssetVersionContent> {
    const { data } = await this.request<CoreAssetVersionContent>(
      `/assets/${assetId}/versions/${version}/content`,
      { signal },
    );
    return { ...data };
  }

  async getCitations(
    assetId: string,
    _projectId: string,
  ): Promise<AssetCitation[]> {
    // The formal contract has no citation/usage aggregation operation. Return
    // an empty list and let the view render the explicit unavailable state
    // (capabilities.citations=false); never fabricate citation rows.
    void assetId;
    return [];
  }

  async listAssetFolders(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<CoreAssetFolderList> {
    const { data } = await this.request<CoreAssetFolderList>(
      `/projects/${projectId}/asset-folders`,
      { signal },
    );
    return data;
  }

  async getAssetFolder(folderId: string): Promise<Tagged<CoreAssetFolder>> {
    const { data, headers } = await this.request<CoreAssetFolder>(
      `/asset-folders/${folderId}`,
    );
    return { value: { ...data }, etag: headers.get("ETag") ?? "" };
  }

  async createAssetFolder(
    projectId: string,
    input: CoreCreateAssetFolder,
    idempotencyKey?: string,
  ): Promise<Tagged<CoreAssetFolder>> {
    const { data, headers } = await this.request<CoreAssetFolder>(
      `/projects/${projectId}/asset-folders`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey ?? randomId(),
        },
        body: JSON.stringify(input),
      },
    );
    return { value: { ...data }, etag: headers.get("ETag") ?? "" };
  }

  async renameAssetFolder(
    folderId: string,
    input: CoreRenameAssetFolder,
    etag: string,
  ): Promise<Tagged<CoreAssetFolder>> {
    const { data, headers } = await this.request<CoreAssetFolder>(
      `/asset-folders/${folderId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "If-Match": etag },
        body: JSON.stringify(input),
      },
    );
    return { value: { ...data }, etag: headers.get("ETag") ?? "" };
  }

  async deleteAssetFolder(folderId: string): Promise<void> {
    await this.request<null>(`/asset-folders/${folderId}`, {
      method: "DELETE",
    });
  }

  async moveAssets(
    projectId: string,
    input: CoreMoveAssets,
    idempotencyKey?: string,
  ): Promise<CoreMoveAssetsResult> {
    const { data } = await this.request<CoreMoveAssetsResult>(
      `/projects/${projectId}/assets/move`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey ?? randomId(),
        },
        body: JSON.stringify(input),
      },
    );
    return data;
  }
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type {
  FixtureAssetService,
  CoreAssetImageInspection,
  CoreAssetImageInfo,
  CoreAssetFolderSummary,
} from "../fixtures/services/assetServiceFixture.ts";
