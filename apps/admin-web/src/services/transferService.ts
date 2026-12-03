import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import { apiFetch, DEFAULT_API_BASE_URL, unauthorizedEvent } from "./http.ts";

type Schemas = components["schemas"];

export type TransferJobDirection = Schemas["TransferJobDirection"];
export type TransferJobType = Schemas["TransferJobType"];
export type TransferJobStatus = Schemas["TransferJobStatus"];
export type ExportWarningCode = Schemas["ExportWarningCode"];
export type ExportWarning = Schemas["ExportWarning"];
export type PdfPaperSize = Schemas["PdfPaperSize"];
export type PdfTemplate = Schemas["PdfTemplate"];
export type CoverImageMode = Schemas["CoverImageMode"];
export type PdfOptions = Schemas["PdfOptions"];
export type EpubOptions = Schemas["EpubOptions"];
export type DocumentExportSource = Schemas["DocumentExportSource"];
export type DocumentExportFormat = Schemas["DocumentExportFormat"];
export type DocumentExportRequest = Schemas["DocumentExportRequest"];
export type DocumentPdfExportRequest = Schemas["DocumentPdfExportRequest"];
export type SpaceExportFormat = Schemas["SpaceExportFormat"];
export type SpaceContentMode = Schemas["SpaceContentMode"];
export type SpaceExportRequest = Schemas["SpaceExportRequest"];
export type TransferJobArtifact = Schemas["TransferJobArtifact"];
export type TransferJob = Schemas["TransferJob"];
export type TransferJobList = Schemas["TransferJobList"];

export type Audience = Schemas["Audience"];
export type WorkingCopy = Schemas["WorkingCopy"];
export type ConflictContext = Schemas["ConflictContext"];
export type ImportFormat = Schemas["ImportFormat"];
export type ImportSource = Schemas["ImportSource"];
export type ImportArchiveState = Schemas["ImportArchiveState"];
export type ImportWarningCode = Schemas["ImportWarningCode"];
export type ImportWarning = Schemas["ImportWarning"];
export type ImportBlockingCode = Schemas["ImportBlockingCode"];
export type ImportBlockingError = Schemas["ImportBlockingError"];
export type ImportImageKind = Schemas["ImportImageKind"];
export type ImportImageRef = Schemas["ImportImageRef"];
export type ImportLinkStats = Schemas["ImportLinkStats"];
export type ImportTreeNode = Schemas["ImportTreeNode"];
export type SingleDocumentImportPreview =
  Schemas["SingleDocumentImportPreview"];
export type ArchiveImportPreview = Schemas["ArchiveImportPreview"];
export type SpaceImportPreview = Schemas["SpaceImportPreview"];
export type ImportedDocument = Schemas["ImportedDocument"];
export type DocumentImportPreview = Schemas["DocumentImportPreview"];
export type DocumentImportApplyResult = Schemas["DocumentImportApplyResult"];
export type ImportJobResult = Schemas["ImportJobResult"];
export type MermaidRenderMissingRequest =
  Schemas["MermaidRenderMissingRequest"];
export type MermaidRenderMissingResponse =
  Schemas["MermaidRenderMissingResponse"];
export type PutMermaidRenderCacheRequest =
  Schemas["PutMermaidRenderCacheRequest"];
export type MermaidRenderCachePutResponse =
  Schemas["MermaidRenderCachePutResponse"];

export const IMPORT_SINGLE_FILE_MAX_BYTES = 20 * 1024 * 1024;
export const IMPORT_ARCHIVE_MAX_BYTES = 100 * 1024 * 1024;

export interface SpaceImportPreviewInput {
  file: File | Blob;
  fileName: string;
  contentSha256?: string | null;
}

export type SpaceImportCommitInput =
  | {
      source: "single_file";
      locale: string;
      audience: Audience;
      parentNodeId: string | null;
      position?: number | null;
      assetFolderId?: string | null;
      importExternalImages?: boolean;
      file: File | Blob;
      fileName: string;
      sourceSha256: string;
      title: string;
      slug?: string | null;
    }
  | {
      source: "archive_preview";
      previewJobId: string;
      locale: string;
      audience: Audience;
      parentNodeId: string | null;
      assetFolderId?: string | null;
      importExternalImages?: boolean;
    };

export type SpaceImportCommitResult =
  | {
      kind: "single";
      document: ImportedDocument;
      etag: string;
    }
  | {
      kind: "archive";
      job: TransferJob;
    };

export interface DocumentImportPreviewInput {
  file: File | Blob;
  fileName: string;
}

export interface DocumentImportPreviewResult {
  preview: DocumentImportPreview;
  etag: string;
}

export interface DocumentImportApplyInput {
  file: File | Blob;
  fileName: string;
  sourceSha256: string;
  assetFolderId?: string | null;
  importExternalImages?: boolean;
}

export interface DocumentImportApplyResponse {
  result: DocumentImportApplyResult;
  etag: string;
}

export type ImportFileValidationResult =
  | {
      ok: true;
      kind: "single" | "archive";
      format: ImportFormat;
      limitBytes: number;
    }
  | {
      ok: false;
      code: ImportBlockingCode;
      message: string;
      limitBytes?: number;
      acceptedFormats?: ImportFormat[];
    };

function importFormatLabel(format: ImportFormat): string {
  switch (format) {
    case "markdown":
      return "Markdown (.md/.markdown)";
    case "docx":
      return "Word (.docx)";
    case "archive_markdown":
      return "Markdown 压缩包 (.zip)";
  }
}

function formatBytesText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Pure client-side preflight validation for selected import files.
 * Mirrors Core limits (20 MiB single `.md`/`.docx`, 100 MiB `.zip` archive).
 */
export function validateImportFileSelection(
  file: { name: string; size: number },
  scope: "space" | "document",
): ImportFileValidationResult {
  const trimmed = file.name.trim().toLowerCase();
  const dotIdx = trimmed.lastIndexOf(".");
  const ext = dotIdx >= 0 ? trimmed.slice(dotIdx) : "";
  const acceptedFormats: ImportFormat[] =
    scope === "space"
      ? ["markdown", "docx", "archive_markdown"]
      : ["markdown", "docx"];

  let format: ImportFormat | null = null;
  if (ext === ".md" || ext === ".markdown") {
    format = "markdown";
  } else if (ext === ".docx") {
    format = "docx";
  } else if (ext === ".zip" && scope === "space") {
    format = "archive_markdown";
  }

  if (!format) {
    return {
      ok: false,
      code: "IMPORT_UNSUPPORTED_FORMAT",
      acceptedFormats,
      message:
        scope === "space"
          ? "不支持的文件格式，请选择 Markdown (.md/.markdown)、Word (.docx) 或 Markdown 压缩包 (.zip)。"
          : "不支持的文件格式，覆盖当前草稿仅支持单篇 Markdown (.md/.markdown) 或 Word (.docx)，不支持 .zip 压缩包。",
    };
  }

  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      ok: false,
      code: "IMPORT_UNSUPPORTED_FORMAT",
      acceptedFormats,
      message: "所选文件为空（0 字节），请选择包含有效正文内容的文件。",
    };
  }

  const limitBytes =
    format === "archive_markdown"
      ? IMPORT_ARCHIVE_MAX_BYTES
      : IMPORT_SINGLE_FILE_MAX_BYTES;
  if (file.size > limitBytes) {
    return {
      ok: false,
      code: "IMPORT_PAYLOAD_TOO_LARGE",
      limitBytes,
      message: `文件「${file.name}」大小 ${formatBytesText(file.size)} 超出上限（${formatBytesText(limitBytes)}）。`,
    };
  }

  return {
    ok: true,
    kind: format === "archive_markdown" ? "archive" : "single",
    format,
    limitBytes,
  };
}

export interface DocumentSyncExportResult {
  blob: Blob;
  filename: string;
  mediaType: string;
  warningCodes: ExportWarningCode[];
}

export interface TransferArtifactDownload {
  blob: Blob;
  filename: string;
  mediaType: string;
}

export interface ListProjectTransferJobsParams {
  cursor?: string;
  limit?: number;
  direction?: TransferJobDirection;
  status?: TransferJobStatus;
  jobType?: TransferJobType;
}

export const TRANSFER_JOBS_CHANGED_EVENT = "docfabric:transfer-jobs-changed";
export const OPEN_TRANSFER_DRAWER_EVENT = "docfabric:open-transfer-drawer";
export const IMPORT_COMPLETED_EVENT = "docfabric:import-completed";

export interface TransferJobsChangedDetail {
  projectId?: string;
  job?: TransferJob;
}

export interface OpenTransferDrawerDetail {
  projectId?: string;
  jobId?: string;
}

export interface ImportCompletedDetail {
  projectId?: string;
  spaceId?: string;
  jobId?: string;
  documentId?: string;
}

export function emitTransferJobsChanged(
  detail: TransferJobsChangedDetail = {},
) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<TransferJobsChangedDetail>(TRANSFER_JOBS_CHANGED_EVENT, {
      detail,
    }),
  );
}

export function emitOpenTransferDrawer(detail: OpenTransferDrawerDetail = {}) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<OpenTransferDrawerDetail>(OPEN_TRANSFER_DRAWER_EVENT, {
      detail,
    }),
  );
}

export function emitImportCompleted(detail: ImportCompletedDetail = {}) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<ImportCompletedDetail>(IMPORT_COMPLETED_EVENT, {
      detail,
    }),
  );
}

export function createTransferIdempotencyKey(prefix = "export"): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 16) || "tx";
  return `${safePrefix}-${randomId()}`.slice(0, 128);
}

const KNOWN_EXPORT_WARNING_CODES = new Set<string>([
  "missing_locale",
  "no_approved_revision",
  "snippet_unavailable",
  "document_ref_unavailable",
  "image_unavailable",
  "table_merged_cells_flattened",
  "math_degraded",
  "mermaid_degraded",
  "link_target_outside_scope",
  "attachment_metadata_only",
  "filename_normalized",
]);

/**
 * Parses `X-DocFabric-Export-Warnings` JSON array header emitted by
 * `POST /documents/{documentId}/export` (`[]` when lossless).
 */
export function parseExportWarningsHeader(
  headerValue: string | null | undefined,
): ExportWarningCode[] {
  if (!headerValue || !headerValue.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(headerValue);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<ExportWarningCode>();
    for (const item of parsed) {
      if (typeof item === "string" && KNOWN_EXPORT_WARNING_CODES.has(item)) {
        seen.add(item as ExportWarningCode);
      }
    }
    return [...seen];
  } catch {
    return [];
  }
}

/**
 * Extracts download filename from an RFC 6266 `Content-Disposition` header,
 * preferring `filename*=UTF-8''...` before falling back to quoted `filename="..."`.
 */
export function parseContentDispositionFilename(
  headerValue: string | null | undefined,
  fallback: string,
): string {
  if (!headerValue) return fallback;
  const utf8Match = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;\s]+)/i.exec(
    headerValue,
  );
  if (utf8Match?.[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1].replace(/^"|"$/g, ""));
      if (decoded.trim()) return decoded.trim();
    } catch {
      // fall through to quoted ASCII filename
    }
  }
  const quotedMatch = /filename\s*=\s*"([^"]+)"/i.exec(headerValue);
  if (quotedMatch?.[1]?.trim()) {
    return quotedMatch[1].trim();
  }
  const bareMatch = /filename\s*=\s*([^;\s]+)/i.exec(headerValue);
  if (bareMatch?.[1]?.trim()) {
    return bareMatch[1].trim();
  }
  return fallback;
}

/**
 * Triggers an authenticated browser file download from an in-memory Blob.
 */
export function triggerBrowserDownload(blob: Blob, filename: string): void {
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return;
  }
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
    }, 1000);
  }
}

function problemField(problem: unknown, key: string): string | undefined {
  if (!problem || typeof problem !== "object" || !(key in problem)) {
    return undefined;
  }
  const val = (problem as Record<string, unknown>)[key];
  return typeof val === "string" && val.trim() ? val.trim() : undefined;
}

function problemNumber(problem: unknown, key: string): number | undefined {
  if (!problem || typeof problem !== "object" || !(key in problem)) {
    return undefined;
  }
  const val = (problem as Record<string, unknown>)[key];
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function problemAcceptedFormats(problem: unknown): ImportFormat[] | undefined {
  if (
    !problem ||
    typeof problem !== "object" ||
    !("acceptedFormats" in problem)
  ) {
    return undefined;
  }
  const raw = (problem as { acceptedFormats?: unknown }).acceptedFormats;
  if (!Array.isArray(raw)) return undefined;
  const formats: ImportFormat[] = [];
  for (const item of raw) {
    if (item === "markdown" || item === "docx" || item === "archive_markdown") {
      formats.push(item);
    }
  }
  return formats.length > 0 ? formats : undefined;
}

function problemConflict(problem: unknown): ConflictContext | undefined {
  if (!problem || typeof problem !== "object" || !("conflict" in problem)) {
    return undefined;
  }
  const raw = (problem as { conflict?: unknown }).conflict;
  if (
    !raw ||
    typeof raw !== "object" ||
    !("latestWorkingCopy" in raw) ||
    !("latestETag" in raw)
  ) {
    return undefined;
  }
  return raw as ConflictContext;
}

function validationHint(problem: unknown): string | undefined {
  if (!problem || typeof problem !== "object" || !("errors" in problem)) {
    return undefined;
  }
  const errs = (problem as { errors?: unknown }).errors;
  if (!Array.isArray(errs) || errs.length === 0) return undefined;
  const first = errs[0] as { pointer?: unknown; code?: unknown } | undefined;
  const pointer = typeof first?.pointer === "string" ? first.pointer : "";
  const code = typeof first?.code === "string" ? first.code : "";
  if (pointer.includes("coverLogoAssetId")) {
    return code === "unsupported_media_type"
      ? "所选封面 Logo 素材格式不受支持，仅支持 PNG / JPEG / WebP / GIF / SVG。"
      : "所选封面 Logo 素材不存在或无权访问，请重新选择。";
  }
  if (pointer.includes("coverImageMode")) {
    return "封面图片来源配置无效，请重新选择继承或手动覆盖。";
  }
  if (pointer.includes("coverImageAssetId")) {
    return code === "unsupported_media_type"
      ? "所选封面图片格式不受支持，仅支持 PNG / JPEG / WebP / GIF / SVG。"
      : "所选封面图片不存在或无权访问，请重新选择。";
  }
  if (pointer.includes("coverTitle")) {
    return "封面主标题长度不能超过 120 个字符。";
  }
  if (pointer.includes("coverSubtitle")) {
    return "封面副标题长度不能超过 200 个字符。";
  }
  if (pointer.includes("coverFooterText")) {
    return "封面底部文案长度不能超过 120 个字符。";
  }
  if (pointer.includes("accentColor")) {
    return "主题强调色必须是 6 位十六进制颜色值（例如 #1D4ED8）。";
  }
  if (pointer.includes("template")) {
    return "所选 PDF 模板不受支持，请重新选择内置模板。";
  }
  if (pointer.includes("headerText") || pointer.includes("footerText")) {
    return "页眉或页脚文案长度不能超过 120 个字符。";
  }
  if (pointer.includes("tocDepth")) {
    return "目录层级深度必须为 1 至 4 级。";
  }
  if (pointer.includes("locale")) {
    return "请提供有效且合法的目标语言代码。";
  }
  if (pointer.includes("slug")) {
    return "文档 Slug 格式不合法，仅允许小写字母、数字与连字符。";
  }
  if (pointer.includes("title")) {
    return "文档标题不能为空且长度不能超过 200 个字符。";
  }
  if (pointer.includes("sourceSha256") || pointer.includes("contentSha256")) {
    return "文件内容摘要校验未通过，请重新上传文件后再试。";
  }
  if (pointer.includes("parentNodeId")) {
    return "所选父节点不存在、不可见或层级超限，请重新选择目录位置。";
  }
  if (pointer.includes("assetFolderId")) {
    return "所选目标素材文件夹不存在或不属于当前项目，请重新选择。";
  }
  if (pointer.includes("file")) {
    return "上传文件内容无效或不符合 KDoc 约束，请检查文件后重试。";
  }
  return undefined;
}

export function formatTransferErrorMessage(
  status: number,
  problem: unknown,
): string {
  const code = problemField(problem, "code");
  switch (code) {
    case "EXPORT_EMPTY_SCOPE":
      return "所选范围内暂无可导出的文档（可能尚无已批准修订、缺少目标语言或正文为空）。";
    case "EXPORT_RENDERER_UNAVAILABLE":
      return "当前环境未配置离线 PDF 渲染引擎（Typst 不可用），请改用 Markdown / Word 导出或联系管理员。";
    case "TRANSFER_ARTIFACT_EXPIRED":
      return "导出制品已超过 24 小时留存期并被清理（410），请重新发起导出。";
    case "TRANSFER_ARTIFACT_UNAVAILABLE":
      return "导出制品尚未生成或暂不可用（409），请稍后重试。";
    case "TRANSFER_JOB_NOT_CANCELLABLE":
      return "任务已结束或处于终态，当前不可取消（409）。";
    case "IMPORT_UNSUPPORTED_FORMAT": {
      const accepted = problemAcceptedFormats(problem);
      const formatText = accepted
        ? accepted.map(importFormatLabel).join("、")
        : "Markdown (.md)、Word (.docx) 或 Markdown 压缩包 (.zip)";
      return `不支持的导入文件格式（422），仅支持：${formatText}。`;
    }
    case "IMPORT_ARCHIVE_UNSAFE":
      return "压缩包未通过安全校验（422，可能存在路径穿越、绝对路径、文件数或解压膨胀比超限）。";
    case "IMPORT_TREE_DEPTH_EXCEEDED": {
      const depth = problemNumber(problem, "depth");
      const maxDepth = problemNumber(problem, "maxDepth") ?? 10;
      return depth !== undefined
        ? `压缩包目录树深度超出限制（当前 ${depth} 层，最大允许 ${maxDepth} 层，422）。`
        : `压缩包目录树深度超出 ${maxDepth} 层限制（422）。`;
    }
    case "IMPORT_PREVIEW_EXPIRED":
      return "导入预检已过期、已提交或失效（410），请重新上传文件。";
    case "IMPORT_PAYLOAD_TOO_LARGE": {
      const scope = problemField(problem, "scope");
      const limitBytes = problemNumber(problem, "limitBytes");
      const scopeLabel =
        scope === "single_file"
          ? "单篇文件"
          : scope === "archive_upload"
            ? "压缩包上传体积"
            : scope === "archive_expanded"
              ? "压缩包解压体积"
              : "导入文件";
      const limitText =
        limitBytes !== undefined
          ? `（上限 ${formatBytesText(limitBytes)}）`
          : "";
      return `导入文件超出大小限制（413，范围：${scopeLabel}${limitText}）。`;
    }
    case "DOCUMENT_CONFLICT":
      return "当前草稿已被其他人更新（412 并发冲突），已保留本地与导入预览内容，请对比最新服务器草稿后再确认。";
    case "PRECONDITION_REQUIRED":
      return "缺少并发版本校验头 If-Match（428），请重新预检后再应用覆盖。";
    case "CONTENT_SLUG_CONFLICT":
      return "目标知识空间内已存在相同 Slug（409），请修改 Slug 后重试。";
    case "ARCHIVED":
      return "所属项目、知识空间或当前语言变体已归档（409），导入、新建与取消操作已冻结；既有导出制品仍可下载。";
    case "IDEMPOTENCY_KEY_REUSED":
      return "幂等键与已有请求冲突（409），请刷新后重试。";
    case "STORAGE_UNAVAILABLE":
      return "对象存储服务暂不可用（503），请稍后重试。";
    default:
      break;
  }
  if (status === 401) return "登录已失效，请重新登录。";
  if (status === 403)
    return "无权执行当前导入、导出、取消或下载操作（403，导入与整库导出需 Editor 及以上权限）。";
  if (status === 404)
    return "目标文档、知识空间、语言变体或传输任务不存在或已无访问权限（404）。";
  if (status === 409) return "请求与目标当前状态冲突（409），请刷新后重试。";
  if (status === 410)
    return "导入预检或导出制品已过期（410），请重新上传或重新发起。";
  if (status === 412)
    return "当前草稿版本已变化（412 并发冲突），已保留本地内容，请先对比服务器草稿。";
  if (status === 413)
    return "导入文件体积超出限制（413），请拆分或压缩后重试。";
  if (status === 428)
    return "缺少并发版本前置条件 If-Match（428），请重新预检。";
  if (status === 422) {
    return (
      validationHint(problem) ??
      "导入导出配置、格式或目录校验未通过（422），请检查后重试。"
    );
  }
  if (status === 503) {
    return "导出渲染或存储服务暂不可用（503），请稍后重试。";
  }
  return (
    problemField(problem, "detail") ??
    problemField(problem, "title") ??
    `传输请求失败（HTTP ${status}）`
  );
}

export class TransferError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly problem: unknown;
  readonly conflict?: ConflictContext;
  readonly acceptedFormats?: ImportFormat[];
  readonly scope?: "single_file" | "archive_upload" | "archive_expanded";
  readonly limitBytes?: number;
  readonly maxDepth?: number;
  readonly depth?: number;

  constructor(status: number, problem: unknown) {
    super(formatTransferErrorMessage(status, problem));
    this.name = "TransferError";
    this.status = status;
    this.code = problemField(problem, "code");
    this.problem = problem;
    this.conflict = problemConflict(problem);
    this.acceptedFormats = problemAcceptedFormats(problem);
    const rawScope = problemField(problem, "scope");
    if (
      rawScope === "single_file" ||
      rawScope === "archive_upload" ||
      rawScope === "archive_expanded"
    ) {
      this.scope = rawScope;
    }
    this.limitBytes = problemNumber(problem, "limitBytes");
    this.maxDepth = problemNumber(problem, "maxDepth");
    this.depth = problemNumber(problem, "depth");
  }
}

export interface TransferService {
  readonly demo: boolean;
  exportDocumentSync(
    documentId: string,
    input: DocumentExportRequest,
    signal?: AbortSignal,
  ): Promise<DocumentSyncExportResult>;
  createDocumentExportJob(
    documentId: string,
    input: DocumentPdfExportRequest,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<TransferJob>;
  createSpaceExportJob(
    spaceId: string,
    input: SpaceExportRequest,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<TransferJob>;
  listProjectTransferJobs(
    projectId: string,
    params?: ListProjectTransferJobsParams,
    signal?: AbortSignal,
  ): Promise<TransferJobList>;
  getTransferJob(jobId: string, signal?: AbortSignal): Promise<TransferJob>;
  cancelTransferJob(jobId: string, signal?: AbortSignal): Promise<TransferJob>;
  deleteTransferJob(jobId: string, signal?: AbortSignal): Promise<void>;
  downloadTransferJobArtifact(
    jobId: string,
    fallbackFilename?: string,
    signal?: AbortSignal,
  ): Promise<TransferArtifactDownload>;
  previewSpaceImport(
    spaceId: string,
    input: SpaceImportPreviewInput,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<SpaceImportPreview>;
  commitSpaceImport(
    spaceId: string,
    input: SpaceImportCommitInput,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<SpaceImportCommitResult>;
  previewDocumentImport(
    documentId: string,
    locale: string,
    input: DocumentImportPreviewInput,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<DocumentImportPreviewResult>;
  applyDocumentImport(
    documentId: string,
    locale: string,
    input: DocumentImportApplyInput,
    ifMatch: string,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<DocumentImportApplyResponse>;
  findMissingMermaidRenders(
    projectId: string,
    input: MermaidRenderMissingRequest,
    signal?: AbortSignal,
  ): Promise<MermaidRenderMissingResponse>;
  putMermaidRenderCache(
    projectId: string,
    input: PutMermaidRenderCacheRequest,
    signal?: AbortSignal,
  ): Promise<MermaidRenderCachePutResponse>;
}

async function readProblemResponse(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function normalizeDocumentExportBody(
  input: DocumentExportRequest,
): DocumentExportRequest {
  return {
    format: input.format,
    locale: input.locale,
    source: input.source,
    revision: input.source === "revision" ? (input.revision ?? null) : null,
  };
}

function normalizeDocumentPdfBody(
  input: DocumentPdfExportRequest,
): DocumentPdfExportRequest {
  return {
    locale: input.locale,
    source: input.source,
    revision: input.source === "revision" ? (input.revision ?? null) : null,
    pdfOptions: input.pdfOptions ?? null,
  };
}

function normalizeSpaceExportBody(
  input: SpaceExportRequest,
): SpaceExportRequest {
  return {
    format: input.format,
    locale: input.locale,
    contentMode: input.contentMode,
    rootNodeId: input.rootNodeId ?? null,
    pdfOptions: input.format === "pdf" ? (input.pdfOptions ?? null) : null,
    ...(input.format === "epub" && input.epubOptions !== undefined
      ? { epubOptions: input.epubOptions }
      : {}),
  };
}

export class HttpTransferService implements TransferService {
  readonly demo = false;
  private readonly baseUrl: string;
  private readonly transport: typeof fetch;
  private readonly getHeaders: () => Record<string, string>;

  constructor(
    baseUrl = DEFAULT_API_BASE_URL,
    getHeaders: () => Record<string, string> = () => ({}),
    transport: typeof fetch = apiFetch,
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.getHeaders = getHeaders;
    this.transport = transport;
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const res = await this.transport(`${this.baseUrl}${path}`, {
      ...init,
      credentials: "include",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        ...this.getHeaders(),
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) {
      if (res.status === 401 && typeof window !== "undefined") {
        window.dispatchEvent(unauthorizedEvent());
      }
      const problem = await readProblemResponse(res);
      throw new TransferError(res.status, problem);
    }
    return (await res.json()) as T;
  }

  async exportDocumentSync(
    documentId: string,
    input: DocumentExportRequest,
    signal?: AbortSignal,
  ): Promise<DocumentSyncExportResult> {
    const payload = normalizeDocumentExportBody(input);
    const res = await this.transport(
      `${this.baseUrl}/documents/${encodeURIComponent(documentId)}/export`,
      {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        signal,
        headers: {
          Accept:
            "text/markdown, application/zip, application/vnd.openxmlformats-officedocument.wordprocessingml.document, application/problem+json",
          "Content-Type": "application/json",
          ...this.getHeaders(),
        },
        body: JSON.stringify(payload),
      },
    );
    if (!res.ok) {
      if (res.status === 401 && typeof window !== "undefined") {
        window.dispatchEvent(unauthorizedEvent());
      }
      const problem = await readProblemResponse(res);
      throw new TransferError(res.status, problem);
    }
    const blob = await res.blob();
    const mediaType =
      res.headers.get("Content-Type")?.split(";")[0]?.trim() ||
      blob.type ||
      (payload.format === "docx"
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : "text/markdown");
    const defaultExt =
      mediaType === "application/zip"
        ? ".zip"
        : payload.format === "docx"
          ? ".docx"
          : ".md";
    const filename = parseContentDispositionFilename(
      res.headers.get("Content-Disposition"),
      `${documentId}${defaultExt}`,
    );
    const warningCodes = parseExportWarningsHeader(
      res.headers.get("X-DocFabric-Export-Warnings"),
    );
    return {
      blob,
      filename,
      mediaType,
      warningCodes,
    };
  }

  async createDocumentExportJob(
    documentId: string,
    input: DocumentPdfExportRequest,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<TransferJob> {
    const key = idempotencyKey ?? createTransferIdempotencyKey("docpdf");
    const payload = normalizeDocumentPdfBody(input);
    return this.requestJson<TransferJob>(
      `/documents/${encodeURIComponent(documentId)}/export-jobs`,
      {
        method: "POST",
        signal,
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify(payload),
      },
    );
  }

  async createSpaceExportJob(
    spaceId: string,
    input: SpaceExportRequest,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<TransferJob> {
    const key = idempotencyKey ?? createTransferIdempotencyKey("spaceexp");
    const payload = normalizeSpaceExportBody(input);
    return this.requestJson<TransferJob>(
      `/spaces/${encodeURIComponent(spaceId)}/export-jobs`,
      {
        method: "POST",
        signal,
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify(payload),
      },
    );
  }

  async listProjectTransferJobs(
    projectId: string,
    params: ListProjectTransferJobsParams = {},
    signal?: AbortSignal,
  ): Promise<TransferJobList> {
    const query = new URLSearchParams();
    if (params.cursor) query.set("cursor", params.cursor);
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    if (params.direction) query.set("direction", params.direction);
    if (params.status) query.set("status", params.status);
    if (params.jobType) query.set("jobType", params.jobType);
    const qs = query.toString() ? `?${query.toString()}` : "";
    return this.requestJson<TransferJobList>(
      `/projects/${encodeURIComponent(projectId)}/transfer-jobs${qs}`,
      { method: "GET", signal },
    );
  }

  async getTransferJob(
    jobId: string,
    signal?: AbortSignal,
  ): Promise<TransferJob> {
    return this.requestJson<TransferJob>(
      `/transfer-jobs/${encodeURIComponent(jobId)}`,
      { method: "GET", signal },
    );
  }

  async cancelTransferJob(
    jobId: string,
    signal?: AbortSignal,
  ): Promise<TransferJob> {
    return this.requestJson<TransferJob>(
      `/transfer-jobs/${encodeURIComponent(jobId)}/cancel`,
      { method: "POST", signal },
    );
  }

  async deleteTransferJob(jobId: string, signal?: AbortSignal): Promise<void> {
    const res = await this.transport(
      `${this.baseUrl}/transfer-jobs/${encodeURIComponent(jobId)}`,
      {
        method: "DELETE",
        credentials: "include",
        cache: "no-store",
        signal,
        headers: {
          Accept: "application/json, application/problem+json",
          ...this.getHeaders(),
        },
      },
    );
    if (!res.ok) {
      if (res.status === 401 && typeof window !== "undefined") {
        window.dispatchEvent(unauthorizedEvent());
      }
      const problem = await readProblemResponse(res);
      throw new TransferError(res.status, problem);
    }
    // 204 is the only success answer and carries no body to parse.
  }

  async downloadTransferJobArtifact(
    jobId: string,
    fallbackFilename?: string,
    signal?: AbortSignal,
  ): Promise<TransferArtifactDownload> {
    const res = await this.transport(
      `${this.baseUrl}/transfer-jobs/${encodeURIComponent(jobId)}/artifact`,
      {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        signal,
        headers: {
          Accept:
            "application/pdf, application/zip, application/vnd.openxmlformats-officedocument.wordprocessingml.document, application/problem+json",
          ...this.getHeaders(),
        },
      },
    );
    if (!res.ok) {
      if (res.status === 401 && typeof window !== "undefined") {
        window.dispatchEvent(unauthorizedEvent());
      }
      const problem = await readProblemResponse(res);
      throw new TransferError(res.status, problem);
    }
    const blob = await res.blob();
    const mediaType =
      res.headers.get("Content-Type")?.split(";")[0]?.trim() ||
      blob.type ||
      "application/octet-stream";
    const filename = parseContentDispositionFilename(
      res.headers.get("Content-Disposition"),
      fallbackFilename || `export-${jobId}`,
    );
    return { blob, filename, mediaType };
  }

  private async requestMultipartRaw(
    path: string,
    form: FormData,
    headers: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<Response> {
    const res = await this.transport(`${this.baseUrl}${path}`, {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      signal,
      headers: {
        Accept: "application/json, application/problem+json",
        ...this.getHeaders(),
        ...headers,
      },
      body: form,
    });
    if (!res.ok) {
      if (res.status === 401 && typeof window !== "undefined") {
        window.dispatchEvent(unauthorizedEvent());
      }
      const problem = await readProblemResponse(res);
      throw new TransferError(res.status, problem);
    }
    return res;
  }

  async previewSpaceImport(
    spaceId: string,
    input: SpaceImportPreviewInput,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<SpaceImportPreview> {
    const key = idempotencyKey ?? createTransferIdempotencyKey("spcimpprev");
    const form = new FormData();
    form.append("file", input.file, input.fileName);
    form.append("fileName", input.fileName);
    if (input.contentSha256) {
      form.append("contentSha256", input.contentSha256);
    }
    const res = await this.requestMultipartRaw(
      `/spaces/${encodeURIComponent(spaceId)}/import/preview`,
      form,
      { "Idempotency-Key": key },
      signal,
    );
    return (await res.json()) as SpaceImportPreview;
  }

  async commitSpaceImport(
    spaceId: string,
    input: SpaceImportCommitInput,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<SpaceImportCommitResult> {
    const key = idempotencyKey ?? createTransferIdempotencyKey("spcimpcom");
    const form = new FormData();
    form.append("source", input.source);
    form.append("locale", input.locale);
    form.append("audience", input.audience);
    if (input.parentNodeId) {
      form.append("parentNodeId", input.parentNodeId);
    }
    if (input.assetFolderId) {
      form.append("assetFolderId", input.assetFolderId);
    }
    form.append(
      "importExternalImages",
      String(input.importExternalImages ?? true),
    );
    if (input.source === "single_file") {
      form.append("file", input.file, input.fileName);
      form.append("fileName", input.fileName);
      form.append("sourceSha256", input.sourceSha256);
      form.append("title", input.title);
      if (input.slug && input.slug.trim()) {
        form.append("slug", input.slug.trim());
      }
      if (input.position !== undefined && input.position !== null) {
        form.append("position", String(input.position));
      }
    } else {
      form.append("previewJobId", input.previewJobId);
    }

    const res = await this.requestMultipartRaw(
      `/spaces/${encodeURIComponent(spaceId)}/import/commit`,
      form,
      { "Idempotency-Key": key },
      signal,
    );
    const body = (await res.json()) as ImportedDocument | TransferJob;
    if (res.status === 202 || ("jobId" in body && !("documentId" in body))) {
      return { kind: "archive", job: body as TransferJob };
    }
    const doc = body as ImportedDocument;
    const rawEtag = res.headers.get("ETag")?.trim();
    const etag =
      rawEtag && /^"[^"\r\n]+"$/.test(rawEtag)
        ? rawEtag
        : `"${doc.workingCopyVersion}"`;
    return { kind: "single", document: doc, etag };
  }

  async previewDocumentImport(
    documentId: string,
    locale: string,
    input: DocumentImportPreviewInput,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<DocumentImportPreviewResult> {
    const key = idempotencyKey ?? createTransferIdempotencyKey("docimpprev");
    const form = new FormData();
    form.append("file", input.file, input.fileName);
    form.append("fileName", input.fileName);
    const res = await this.requestMultipartRaw(
      `/documents/${encodeURIComponent(documentId)}/import/preview?locale=${encodeURIComponent(locale)}`,
      form,
      { "Idempotency-Key": key },
      signal,
    );
    const preview = (await res.json()) as DocumentImportPreview;
    const rawEtag = res.headers.get("ETag")?.trim();
    const etag =
      rawEtag && /^"[^"\r\n]+"$/.test(rawEtag)
        ? rawEtag
        : `"${preview.workingCopyVersion}"`;
    return { preview, etag };
  }

  async applyDocumentImport(
    documentId: string,
    locale: string,
    input: DocumentImportApplyInput,
    ifMatch: string,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<DocumentImportApplyResponse> {
    const trimmedMatch = ifMatch.trim();
    if (!trimmedMatch) {
      throw new TransferError(428, {
        code: "PRECONDITION_REQUIRED",
        status: 428,
        title: "Precondition Required",
      });
    }
    if (!/^"[^"\r\n]+"$/.test(trimmedMatch)) {
      throw new TransferError(400, {
        code: "MALFORMED_REQUEST",
        status: 400,
        title: "Malformed If-Match ETag",
      });
    }
    const key = idempotencyKey ?? createTransferIdempotencyKey("docimpapp");
    const form = new FormData();
    form.append("file", input.file, input.fileName);
    form.append("fileName", input.fileName);
    form.append("sourceSha256", input.sourceSha256);
    if (input.assetFolderId) {
      form.append("assetFolderId", input.assetFolderId);
    }
    form.append(
      "importExternalImages",
      String(input.importExternalImages ?? true),
    );
    const res = await this.requestMultipartRaw(
      `/documents/${encodeURIComponent(documentId)}/import/apply?locale=${encodeURIComponent(locale)}`,
      form,
      {
        "Idempotency-Key": key,
        "If-Match": trimmedMatch,
      },
      signal,
    );
    const result = (await res.json()) as DocumentImportApplyResult;
    const rawEtag = res.headers.get("ETag")?.trim();
    const etag =
      rawEtag && /^"[^"\r\n]+"$/.test(rawEtag)
        ? rawEtag
        : `"${result.workingCopy.workingCopyVersion}"`;
    return { result, etag };
  }

  async findMissingMermaidRenders(
    projectId: string,
    input: MermaidRenderMissingRequest,
    signal?: AbortSignal,
  ): Promise<MermaidRenderMissingResponse> {
    return this.requestJson<MermaidRenderMissingResponse>(
      `/projects/${encodeURIComponent(projectId)}/mermaid-cache/missing`,
      {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  }

  async putMermaidRenderCache(
    projectId: string,
    input: PutMermaidRenderCacheRequest,
    signal?: AbortSignal,
  ): Promise<MermaidRenderCachePutResponse> {
    return this.requestJson<MermaidRenderCachePutResponse>(
      `/projects/${encodeURIComponent(projectId)}/mermaid-cache`,
      {
        method: "PUT",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  }
}

/**
 * In-memory fixture implementation for `?demo=fixture` mode and isolated UI tests.
 * Never alters formal contract shapes.
 */
export class FixtureTransferService implements TransferService {
  readonly demo = true;
  private readonly jobs = new Map<string, TransferJob>();
  private readonly payloads = new Map<string, Blob>();
  private seq = 0;

  async exportDocumentSync(
    documentId: string,
    input: DocumentExportRequest,
  ): Promise<DocumentSyncExportResult> {
    const ext = input.format === "docx" ? "docx" : "md";
    const mediaType =
      input.format === "docx"
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : "text/markdown";
    const body =
      input.format === "docx"
        ? new Blob(
            [`DocFabric Fixture DOCX (${documentId}, ${input.locale})`],
            {
              type: mediaType,
            },
          )
        : new Blob(
            [
              `# ${documentId} (${input.locale})\n\nFixture ${input.source} export.\n`,
            ],
            { type: mediaType },
          );
    return {
      blob: body,
      filename: `${documentId}-${input.locale}.${ext}`,
      mediaType,
      warningCodes: [],
    };
  }

  private enqueueFixtureJob(
    projectId: string,
    spaceId: string | null,
    jobType: TransferJobType,
    locale: string,
    filename: string,
    mediaType: string,
    progressTotal: number,
  ): TransferJob {
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const jobId = `trj-fixture-${++this.seq}`;
    const job: TransferJob = {
      jobId,
      organizationId: "org-demo",
      projectId,
      spaceId,
      createdByUserId: "user-admin",
      direction: "export",
      jobType,
      status: "succeeded",
      locale,
      progressCurrent: progressTotal,
      progressTotal,
      attempts: 1,
      maxAttempts: 3,
      warnings: [],
      artifact: {
        mediaType,
        filename,
        byteSize: 2048,
        sha256:
          "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        expiresAt,
        downloadAvailable: true,
      },
      errorCode: null,
      errorMessage: null,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(jobId, job);
    this.payloads.set(
      jobId,
      new Blob([`Fixture export artifact ${jobId} (${filename})`], {
        type: mediaType,
      }),
    );
    return job;
  }

  async createDocumentExportJob(
    documentId: string,
    input: DocumentPdfExportRequest,
  ): Promise<TransferJob> {
    return this.enqueueFixtureJob(
      "project-airplm",
      null,
      "export_document_pdf",
      input.locale,
      `${documentId}-${input.locale}.pdf`,
      "application/pdf",
      1,
    );
  }

  async createSpaceExportJob(
    spaceId: string,
    input: SpaceExportRequest,
  ): Promise<TransferJob> {
    const jobType: TransferJobType =
      input.format === "pdf"
        ? "export_space_pdf"
        : input.format === "docx_zip"
          ? "export_space_docx_zip"
          : input.format === "epub"
            ? "export_space_epub"
            : "export_space_markdown_zip";
    const ext =
      input.format === "pdf" ? "pdf" : input.format === "epub" ? "epub" : "zip";
    const mediaType =
      input.format === "pdf"
        ? "application/pdf"
        : input.format === "epub"
          ? "application/epub+zip"
          : "application/zip";
    return this.enqueueFixtureJob(
      "project-airplm",
      spaceId,
      jobType,
      input.locale,
      `${spaceId}-${input.locale}.${ext}`,
      mediaType,
      4,
    );
  }

  async listProjectTransferJobs(
    projectId: string,
    params: ListProjectTransferJobsParams = {},
  ): Promise<TransferJobList> {
    let items = [...this.jobs.values()].filter(
      (job) => job.projectId === projectId,
    );
    if (params.direction) {
      items = items.filter((job) => job.direction === params.direction);
    }
    if (params.status) {
      items = items.filter((job) => job.status === params.status);
    }
    if (params.jobType) {
      items = items.filter((job) => job.jobType === params.jobType);
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { projectId, items, nextCursor: null };
  }

  async getTransferJob(jobId: string): Promise<TransferJob> {
    const job = this.jobs.get(jobId);
    if (!job) throw new TransferError(404, { code: "NOT_FOUND" });
    return job;
  }

  async cancelTransferJob(jobId: string): Promise<TransferJob> {
    const job = this.jobs.get(jobId);
    if (!job) throw new TransferError(404, { code: "NOT_FOUND" });
    if (
      job.status !== "queued" &&
      job.status !== "running" &&
      job.status !== "pending_confirm"
    ) {
      throw new TransferError(409, { code: "TRANSFER_JOB_NOT_CANCELLABLE" });
    }
    const updated: TransferJob = {
      ...job,
      status: "cancelled",
      updatedAt: new Date().toISOString(),
    };
    this.jobs.set(jobId, updated);
    return updated;
  }

  async deleteTransferJob(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) throw new TransferError(404, { code: "NOT_FOUND" });
    if (
      job.status === "pending_confirm" ||
      job.status === "queued" ||
      job.status === "running"
    ) {
      throw new TransferError(409, { code: "TRANSFER_JOB_NOT_DELETABLE" });
    }
    this.jobs.delete(jobId);
    this.payloads.delete(jobId);
  }

  async downloadTransferJobArtifact(
    jobId: string,
    fallbackFilename?: string,
  ): Promise<TransferArtifactDownload> {
    const job = await this.getTransferJob(jobId);
    if (job.status === "expired") {
      throw new TransferError(410, { code: "TRANSFER_ARTIFACT_EXPIRED" });
    }
    const blob = this.payloads.get(jobId);
    if (!blob || !job.artifact?.downloadAvailable) {
      throw new TransferError(409, { code: "TRANSFER_ARTIFACT_UNAVAILABLE" });
    }
    return {
      blob,
      filename: job.artifact.filename || fallbackFilename || `${jobId}.bin`,
      mediaType: job.artifact.mediaType,
    };
  }

  async previewSpaceImport(
    _spaceId: string,
    input: SpaceImportPreviewInput,
  ): Promise<SpaceImportPreview> {
    const check = validateImportFileSelection(
      { name: input.fileName, size: input.file.size || 128 },
      "space",
    );
    if (!check.ok) {
      throw new TransferError(
        check.code === "IMPORT_PAYLOAD_TOO_LARGE" ? 413 : 422,
        {
          code: check.code,
          status: check.code === "IMPORT_PAYLOAD_TOO_LARGE" ? 413 : 422,
          acceptedFormats: check.acceptedFormats,
          limitBytes: check.limitBytes,
        },
      );
    }
    const sha = "a".repeat(64);
    if (check.kind === "archive") {
      const jobId = `trj-fixture-imp-${++this.seq}`;
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      return {
        mode: "archive",
        state: "ready",
        format: "archive_markdown",
        tree: [
          {
            path: "guide",
            kind: "document",
            title: "快速入门",
            depth: 1,
            directoryFolded: true,
            entryPath: "guide/guide.md",
            documentCount: 2,
            byteSize: 2048,
            children: [
              {
                path: "guide/install.md",
                kind: "document",
                title: "安装步骤",
                depth: 2,
                directoryFolded: false,
                entryPath: "guide/install.md",
                documentCount: 1,
                byteSize: 1024,
                children: [],
              },
            ],
          },
        ],
        documentCount: 2,
        folderCount: 0,
        imageCount: 0,
        linkStats: {
          relativeTotal: 1,
          resolved: 1,
          unresolved: 0,
          external: 0,
        },
        warnings: [],
        blockingErrors: [],
        sourceSha256: sha,
        byteSize: input.file.size || 2048,
        previewJobId: jobId,
        expiresAt,
      };
    }
    const stem =
      input.fileName.replace(/\.(md|markdown|docx)$/i, "") || "导入文档";
    return {
      mode: "single",
      format: check.format === "docx" ? "docx" : "markdown",
      suggestedTitle: stem,
      body: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "heading",
            id: "imp_h1",
            attrs: { level: 1 },
            content: [{ type: "text", text: stem }],
          },
          {
            type: "paragraph",
            id: "imp_p1",
            attrs: {},
            content: [{ type: "text", text: "Fixture 导入预检正文。" }],
          },
        ],
      },
      images: [],
      warnings: [],
      sourceSha256: sha,
      byteSize: input.file.size || 128,
    };
  }

  async commitSpaceImport(
    spaceId: string,
    input: SpaceImportCommitInput,
  ): Promise<SpaceImportCommitResult> {
    if (input.source === "single_file") {
      const docId = `d_fixture_imp_${++this.seq}`;
      const version = `wc_fixture_${this.seq}`;
      return {
        kind: "single",
        etag: `"${version}"`,
        document: {
          documentId: docId,
          projectId: "project-airplm",
          spaceId,
          locale: input.locale,
          title: input.title,
          slug: input.slug?.trim() || `imported-${this.seq}`,
          parentNodeId: input.parentNodeId,
          position: input.position ?? 1,
          workingCopyVersion: version,
          warnings: [],
        },
      };
    }
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const job: TransferJob = {
      jobId: input.previewJobId,
      organizationId: "org-demo",
      projectId: "project-airplm",
      spaceId,
      createdByUserId: "user-admin",
      direction: "import",
      jobType: "import_markdown_zip",
      status: "succeeded",
      locale: input.locale,
      progressCurrent: 2,
      progressTotal: 2,
      attempts: 1,
      maxAttempts: 3,
      warnings: [],
      importResult: {
        foldersCreated: 0,
        documentsCreated: 2,
        assetsUploaded: 0,
        assetsReused: 0,
        linksResolved: 1,
        linksUnresolved: 0,
        warnings: [],
      },
      artifact: null,
      errorCode: null,
      errorMessage: null,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(job.jobId, job);
    return { kind: "archive", job };
  }

  async previewDocumentImport(
    documentId: string,
    locale: string,
    input: DocumentImportPreviewInput,
  ): Promise<DocumentImportPreviewResult> {
    const check = validateImportFileSelection(
      { name: input.fileName, size: input.file.size || 128 },
      "document",
    );
    if (!check.ok) {
      throw new TransferError(
        check.code === "IMPORT_PAYLOAD_TOO_LARGE" ? 413 : 422,
        {
          code: check.code,
          status: check.code === "IMPORT_PAYLOAD_TOO_LARGE" ? 413 : 422,
          acceptedFormats: check.acceptedFormats,
          limitBytes: check.limitBytes,
        },
      );
    }
    const version = "wc_fixture_preview";
    return {
      etag: `"${version}"`,
      preview: {
        documentId,
        locale,
        format: check.format === "docx" ? "docx" : "markdown",
        suggestedTitle: input.fileName.replace(/\.(md|markdown|docx)$/i, ""),
        body: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "paragraph",
              id: "imp_ovr_p1",
              attrs: {},
              content: [{ type: "text", text: "Fixture 导入覆盖预览段落。" }],
            },
          ],
        },
        images: [],
        warnings: [],
        sourceSha256: "b".repeat(64),
        byteSize: input.file.size || 128,
        workingCopyVersion: version,
      },
    };
  }

  async applyDocumentImport(
    documentId: string,
    locale: string,
    _input: DocumentImportApplyInput,
    ifMatch: string,
  ): Promise<DocumentImportApplyResponse> {
    if (!ifMatch.trim()) {
      throw new TransferError(428, { code: "PRECONDITION_REQUIRED" });
    }
    const newVersion = `wc_fixture_applied_${++this.seq}`;
    return {
      etag: `"${newVersion}"`,
      result: {
        revisionCreated: false,
        warnings: [],
        workingCopy: {
          documentId,
          locale,
          workingCopyVersion: newVersion,
          title: "Fixture Updated Title",
          audience: "Internal",
          approvedRevision: null,
          body: {
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              {
                type: "paragraph",
                id: "imp_ovr_p1",
                attrs: {},
                content: [{ type: "text", text: "Fixture 导入覆盖后正文。" }],
              },
            ],
          },
        },
      },
    };
  }

  async findMissingMermaidRenders(): Promise<MermaidRenderMissingResponse> {
    return { items: [] };
  }

  async putMermaidRenderCache(
    _projectId: string,
    input: PutMermaidRenderCacheRequest,
  ): Promise<MermaidRenderCachePutResponse> {
    return { storedCount: input.items.length, skippedCount: 0 };
  }
}

export const httpTransferService = new HttpTransferService();
export const fixtureTransferService = new FixtureTransferService();

export function createTransferService(demo: boolean): TransferService {
  return demo ? fixtureTransferService : httpTransferService;
}

export function isTransferJobActive(status: TransferJobStatus): boolean {
  return (
    status === "queued" || status === "running" || status === "pending_confirm"
  );
}

export interface PollTransferJobOptions {
  intervalMs?: number;
  maxAttempts?: number;
  signal?: AbortSignal;
  onUpdate?: (job: TransferJob) => void;
}

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Polls `getTransferJob` until the job leaves `queued`/`running` or hits `maxAttempts`.
 */
export async function pollTransferJobUntilSettled(
  service: TransferService,
  jobId: string,
  options: PollTransferJobOptions = {},
): Promise<{ job: TransferJob; timedOut: boolean }> {
  const intervalMs = options.intervalMs ?? 1200;
  const maxAttempts = options.maxAttempts ?? 75;
  let latest = await service.getTransferJob(jobId, options.signal);
  options.onUpdate?.(latest);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (!isTransferJobActive(latest.status)) {
      return { job: latest, timedOut: false };
    }
    await waitWithSignal(intervalMs, options.signal);
    latest = await service.getTransferJob(jobId, options.signal);
    options.onUpdate?.(latest);
  }
  return {
    job: latest,
    timedOut: isTransferJobActive(latest.status),
  };
}
