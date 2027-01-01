import { randomId } from "../utils/randomId.ts";
import { DEFAULT_API_BASE_URL, apiFetch } from "./http.ts";
import type { CoreDocument } from "./coreApiTypes.ts";
import type { components } from "@docfabric/core-client";

export type BoardDraftDetail = components["schemas"]["BoardDraftDetail"];
export type BoardVersionItem = components["schemas"]["BoardVersionItem"];
export type BoardVersionList = components["schemas"]["BoardVersionList"];
export type BoardEditorialDetail =
  components["schemas"]["BoardEditorialDetail"];
export type BoardEditorialActionRequest =
  components["schemas"]["BoardEditorialActionRequest"];
export type CreateSpaceBoardInput =
  components["schemas"]["CreateSpaceBoardRequest"];
export type SaveBoardDraftInput =
  components["schemas"]["SaveBoardDraftRequest"];
export type CreateBoardVersionInput =
  components["schemas"]["CreateBoardVersionRequest"];

export interface TaggedBoardResult<T> {
  value: T;
  etag: string;
}

export class BoardServiceError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "BoardServiceError";
    this.status = status;
    this.code = code;
  }
}

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}-${randomId()}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 128);
}

function formatBoardError(
  status: number,
  body: Record<string, unknown> | null,
): string {
  const code = typeof body?.code === "string" ? body.code : "";
  if (status === 412 || code === "RESOURCE_CONFLICT") {
    return "画板内容已被其他协作者更新，请核对最新草稿后再保存";
  }
  if (status === 428) {
    return "缺少并发版本校验标记，请刷新画板后重试";
  }
  if (status === 413 || code === "DRAWING_PAYLOAD_TOO_LARGE") {
    return "画板内容超出体积上限（单份内容不超过 4 MiB，导图不超过 8 MiB），请精简后再保存";
  }
  if (status === 409 && code === "ARCHIVED") {
    return "当前项目、空间或画板已归档，无法继续修改";
  }
  if (status === 409 && code === "EDITORIAL_CONFLICT") {
    return "当前审校状态不允许此操作，请刷新后重试（首次提审需先保存版本快照）";
  }
  if (status === 422 && code === "DRAWING_SCHEMA_INVALID") {
    return "画板图形数据校验未通过，请检查内容完整性后重试";
  }
  if (status === 422 && Array.isArray(body?.errors)) {
    const first = body.errors[0] as
      { pointer?: string; code?: string } | undefined;
    if (first?.pointer === "/parentNodeId") {
      return "目标位置不允许挂载画板（不能放在其他文件或画板之下）";
    }
    if (first?.pointer === "/reason") {
      return "退回修改时必须填写退回理由";
    }
    if (first?.code === "slug_taken") {
      return "地址标识已被占用，请更换后重试";
    }
  }
  if (status === 403) {
    return "当前账号无权执行此画板操作";
  }
  if (status === 404) {
    return "目标画板不存在，或您无权访问";
  }
  if (status === 503) {
    return "画板存储服务暂时不可用，请稍后重试";
  }
  return "画板操作失败，请稍后重试";
}

async function parseErrorResponse(res: Response): Promise<BoardServiceError> {
  let body: Record<string, unknown> | null = null;
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = null;
  }
  const code =
    typeof body?.code === "string" ? body.code : `HTTP_${res.status}`;
  return new BoardServiceError(
    res.status,
    code,
    formatBoardError(res.status, body),
  );
}

export class BoardDocumentService {
  readonly baseUrl: string;

  constructor(baseUrl = DEFAULT_API_BASE_URL) {
    this.baseUrl = baseUrl;
  }

  draftSvgUrl(documentId: string): string {
    // The contract exposes no query parameters here (strict validation rejects
    // unknown ones with 400); responses are served with Cache-Control: no-store.
    return `${this.baseUrl}/documents/${encodeURIComponent(documentId)}/board/draft/svg`;
  }

  versionContentUrl(
    documentId: string,
    version: number,
    format: "svg" | "png" = "svg",
    download = false,
  ): string {
    const params = new URLSearchParams({ format });
    if (download) params.set("download", "true");
    return `${this.baseUrl}/documents/${encodeURIComponent(documentId)}/board/versions/${version}/content?${params.toString()}`;
  }

  async createSpaceBoard(
    spaceId: string,
    input: CreateSpaceBoardInput,
    idempotencyKey = makeIdempotencyKey("board"),
    signal?: AbortSignal,
  ): Promise<TaggedBoardResult<CoreDocument>> {
    const res = await apiFetch(
      `${this.baseUrl}/spaces/${encodeURIComponent(spaceId)}/boards`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(input),
        signal,
      },
    );
    if (!res.ok) throw await parseErrorResponse(res);
    const value = (await res.json()) as CoreDocument;
    return { value, etag: res.headers.get("ETag") ?? "" };
  }

  async getBoardDraft(
    documentId: string,
    signal?: AbortSignal,
  ): Promise<TaggedBoardResult<BoardDraftDetail>> {
    const res = await apiFetch(
      `${this.baseUrl}/documents/${encodeURIComponent(documentId)}/board`,
      { method: "GET", signal },
    );
    if (!res.ok) throw await parseErrorResponse(res);
    const value = (await res.json()) as BoardDraftDetail;
    return { value, etag: res.headers.get("ETag") ?? "" };
  }

  async saveBoardDraft(
    documentId: string,
    ifMatch: string,
    input: SaveBoardDraftInput,
    signal?: AbortSignal,
  ): Promise<TaggedBoardResult<BoardDraftDetail>> {
    const res = await apiFetch(
      `${this.baseUrl}/documents/${encodeURIComponent(documentId)}/board/draft`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "If-Match": ifMatch,
        },
        body: JSON.stringify(input),
        signal,
      },
    );
    if (!res.ok) throw await parseErrorResponse(res);
    const value = (await res.json()) as BoardDraftDetail;
    return { value, etag: res.headers.get("ETag") ?? "" };
  }

  async listBoardVersions(
    documentId: string,
    signal?: AbortSignal,
  ): Promise<BoardVersionList> {
    const res = await apiFetch(
      `${this.baseUrl}/documents/${encodeURIComponent(documentId)}/board/versions`,
      { method: "GET", signal },
    );
    if (!res.ok) throw await parseErrorResponse(res);
    return (await res.json()) as BoardVersionList;
  }

  async createBoardVersion(
    documentId: string,
    input: CreateBoardVersionInput,
    idempotencyKey = makeIdempotencyKey("bsnap"),
    signal?: AbortSignal,
  ): Promise<TaggedBoardResult<BoardVersionItem>> {
    const res = await apiFetch(
      `${this.baseUrl}/documents/${encodeURIComponent(documentId)}/board/versions`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(input),
        signal,
      },
    );
    if (!res.ok) throw await parseErrorResponse(res);
    const value = (await res.json()) as BoardVersionItem;
    return { value, etag: res.headers.get("ETag") ?? "" };
  }

  async restoreBoardVersion(
    documentId: string,
    version: number,
    note?: string,
    idempotencyKey = makeIdempotencyKey("brest"),
    signal?: AbortSignal,
  ): Promise<TaggedBoardResult<BoardVersionItem>> {
    const res = await apiFetch(
      `${this.baseUrl}/documents/${encodeURIComponent(documentId)}/board/versions/${version}/restore`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(note?.trim() ? { note: note.trim() } : {}),
        signal,
      },
    );
    if (!res.ok) throw await parseErrorResponse(res);
    const value = (await res.json()) as BoardVersionItem;
    return { value, etag: res.headers.get("ETag") ?? "" };
  }

  async fetchVersionBlob(
    documentId: string,
    version: number,
    format: "svg" | "png",
    signal?: AbortSignal,
  ): Promise<Blob> {
    const res = await apiFetch(
      this.versionContentUrl(documentId, version, format, true),
      { method: "GET", signal },
    );
    if (!res.ok) throw await parseErrorResponse(res);
    return res.blob();
  }

  async getBoardEditorial(
    documentId: string,
    signal?: AbortSignal,
  ): Promise<TaggedBoardResult<BoardEditorialDetail>> {
    const res = await apiFetch(
      `${this.baseUrl}/documents/${encodeURIComponent(documentId)}/board/editorial`,
      { method: "GET", signal },
    );
    if (!res.ok) throw await parseErrorResponse(res);
    const value = (await res.json()) as BoardEditorialDetail;
    return { value, etag: res.headers.get("ETag") ?? "" };
  }

  async actOnBoardEditorial(
    documentId: string,
    ifMatch: string,
    input: BoardEditorialActionRequest,
    signal?: AbortSignal,
  ): Promise<TaggedBoardResult<BoardEditorialDetail>> {
    const res = await apiFetch(
      `${this.baseUrl}/documents/${encodeURIComponent(documentId)}/board/editorial`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "If-Match": ifMatch,
        },
        body: JSON.stringify(input),
        signal,
      },
    );
    if (!res.ok) throw await parseErrorResponse(res);
    const value = (await res.json()) as BoardEditorialDetail;
    return { value, etag: res.headers.get("ETag") ?? "" };
  }
}

export const defaultBoardDocumentService = new BoardDocumentService();
