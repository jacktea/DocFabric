import { randomId } from "../utils/randomId.ts";
import { DEFAULT_API_BASE_URL, apiFetch, requestJson } from "./http.ts";
import type { CoreDocument } from "./coreApiTypes.ts";
import { formatFileSize } from "../components/spaces/fileDocumentModel.ts";

export interface UploadSpaceFileOptions {
  parentNodeId?: string | null;
  position?: number;
  title?: string;
  description?: string;
  note?: string;
  slug?: string;
}

export interface FileDocumentResult {
  document: CoreDocument;
  etag: string;
}

export interface UpdateFileDocumentInput {
  title?: string;
  description?: string;
  slug?: string;
}

function createUploadIdempotencyKey(): string {
  return `file-${randomId()}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 128);
}

function formatUploadError(
  status: number,
  body: Record<string, unknown> | null,
): string {
  const code = typeof body?.code === "string" ? body.code : "";
  if (status === 413 || code === "FILE_PAYLOAD_TOO_LARGE") {
    const limitBytes =
      typeof body?.limitBytes === "number" ? body.limitBytes : null;
    return limitBytes
      ? `文件大小超过上限 ${formatFileSize(limitBytes)}，请压缩或拆分后重试`
      : "文件大小超过当前允许的上限";
  }
  if (status === 422 && Array.isArray(body?.errors)) {
    const first = body.errors[0] as
      { code?: string; pointer?: string } | undefined;
    if (first?.code === "file_extension_blocked") {
      return "出于安全考虑，不允许上传该可执行或脚本类型文件";
    }
    if (first?.pointer === "/parentNodeId") {
      return "目标位置不允许挂载文件（不能放在其他文件或画板之下）";
    }
    if (first?.code === "slug_taken") {
      return "地址标识已被占用，请更换后重试";
    }
  }
  if (status === 409 && code === "ARCHIVED") {
    return "当前项目或知识空间已归档，无法上传或修改文件";
  }
  if (status === 403) {
    return "当前账号无权在此空间上传或编辑文件";
  }
  if (status === 404) {
    return "目标空间或文件不存在，或您无权访问";
  }
  if (status === 503) {
    return "文件存储服务暂时不可用，请稍后重试";
  }
  return "操作失败，请稍后重试";
}

export class FileDocumentService {
  readonly baseUrl: string;

  constructor(baseUrl = DEFAULT_API_BASE_URL) {
    this.baseUrl = baseUrl;
  }

  async uploadSpaceFile(
    spaceId: string,
    file: File,
    options: UploadSpaceFileOptions = {},
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<FileDocumentResult> {
    const form = new FormData();
    form.append("file", file, file.name);
    if (options.title?.trim()) {
      form.append("title", options.title.trim());
    }
    if (options.description !== undefined && options.description !== "") {
      form.append("description", options.description);
    }
    if (options.note?.trim()) {
      form.append("note", options.note.trim());
    }
    if (options.parentNodeId) {
      form.append("parentNodeId", options.parentNodeId);
    }
    if (options.position !== undefined) {
      form.append("position", String(options.position));
    }
    if (options.slug?.trim()) {
      form.append("slug", options.slug.trim());
    }

    const res = await apiFetch(
      `${this.baseUrl}/spaces/${encodeURIComponent(spaceId)}/files`,
      {
        method: "POST",
        headers: {
          "Idempotency-Key": idempotencyKey ?? createUploadIdempotencyKey(),
        },
        body: form,
        signal,
      },
    );
    const text = await res.text();
    let body: Record<string, unknown> | null = null;
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      body = null;
    }
    if (!res.ok) {
      throw new Error(formatUploadError(res.status, body));
    }
    return {
      document: body as unknown as CoreDocument,
      etag: res.headers.get("ETag") ?? "",
    };
  }

  async getFileDocument(
    documentId: string,
    signal?: AbortSignal,
  ): Promise<FileDocumentResult> {
    const res = await requestJson<CoreDocument>(
      `${this.baseUrl}/documents/${encodeURIComponent(documentId)}`,
      { method: "GET", signal },
    );
    return {
      document: res.data,
      etag: res.headers.get("ETag") ?? "",
    };
  }

  async updateFileDocument(
    documentId: string,
    input: UpdateFileDocumentInput,
    ifMatch: string,
  ): Promise<FileDocumentResult> {
    try {
      const res = await requestJson<CoreDocument>(
        `${this.baseUrl}/documents/${encodeURIComponent(documentId)}/file`,
        {
          method: "PATCH",
          headers: { "If-Match": ifMatch },
          body: JSON.stringify(input),
        },
      );
      return {
        document: res.data,
        etag: res.headers.get("ETag") ?? "",
      };
    } catch (err) {
      const status =
        typeof err === "object" && err !== null && "status" in err
          ? Number((err as { status?: unknown }).status)
          : 0;
      if (status === 412) {
        throw new Error("文件信息已被他人修改，请刷新后重试");
      }
      if (status === 409) {
        throw new Error("当前项目或知识空间已归档，无法修改文件信息");
      }
      if (status === 403) {
        throw new Error("当前账号无权编辑此文件");
      }
      throw err;
    }
  }

  async downloadFileBytes(
    documentId: string,
    version?: number,
    signal?: AbortSignal,
  ): Promise<Blob> {
    const params = new URLSearchParams({ download: "true" });
    if (version && version >= 1) {
      params.set("version", String(version));
    }
    const res = await apiFetch(
      `${this.baseUrl}/documents/${encodeURIComponent(documentId)}/file/content?${params.toString()}`,
      {
        method: "GET",
        signal,
      },
    );
    if (!res.ok) {
      throw new Error(
        res.status === 404
          ? "文件不存在或已无权访问"
          : "文件下载失败，请稍后重试",
      );
    }
    return res.blob();
  }
}

export const httpFileDocumentService = new FileDocumentService();
