import { demoServices } from "./demoServices.ts";
import type { ImportFileValidationResult } from "../fixtures/services/transferServiceFixture.ts";
import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import {
  apiFetch,
  DEFAULT_API_BASE_URL,
  managedFetch,
  unauthorizedEvent,
} from "./http.ts";

export type Schemas = components["schemas"];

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
export type NativePackageImportPreview = Schemas["NativePackageImportPreview"];
export type NativePackageMissingSnippet =
  Schemas["NativePackageMissingSnippet"];
export type NativePackageResourceSummary =
  Schemas["NativePackageResourceSummary"];
export type NativePackageSlugAdjustment =
  Schemas["NativePackageSlugAdjustment"];
export type DocumentNativeImportVariantPreview =
  Schemas["DocumentNativeImportVariantPreview"];
export type NativeSnippetFallbackMode = Schemas["NativeSnippetFallbackMode"];
export type ProjectSpaceImportCommitRequest =
  Schemas["ProjectSpaceImportCommitRequest"];
export type MermaidRenderMissingRequest =
  Schemas["MermaidRenderMissingRequest"];
export type MermaidRenderMissingResponse =
  Schemas["MermaidRenderMissingResponse"];
export type PutMermaidRenderCacheRequest =
  Schemas["PutMermaidRenderCacheRequest"];
export type MermaidRenderCachePutResponse =
  Schemas["MermaidRenderCachePutResponse"];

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
    }
  | {
      source: "native_package_preview";
      previewJobId: string;
      parentNodeId: string | null;
      assetFolderId?: string | null;
      snippetFallbackMode?: NativeSnippetFallbackMode | null;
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
  selectedLocales?: string[] | null;
  snippetFallbackMode?: NativeSnippetFallbackMode | null;
}

export interface ProjectSpaceImportPreviewInput {
  file: File | Blob;
  fileName: string;
  contentSha256?: string | null;
}

export interface ProjectSpaceImportCommitInput {
  previewJobId: string;
  name?: string | null;
  slug?: string | null;
  snippetFallbackMode?: NativeSnippetFallbackMode | null;
}

export interface DocumentImportApplyResponse {
  result: DocumentImportApplyResult;
  etag: string;
}

function importFormatLabel(format: ImportFormat): string {
  switch (format) {
    case "markdown":
      return "Markdown (.md/.markdown)";
    case "docx":
      return "Word (.docx)";
    case "archive_markdown":
      return "Markdown 压缩包 (.zip)";
    case "native_package":
      return "DocFabric 原生包 (.dfpkg)";
  }
}

export function formatBytesText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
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
  "render_block_degraded",
  "render_document_degraded",
  "non_kdoc_skipped",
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
    if (
      item === "markdown" ||
      item === "docx" ||
      item === "archive_markdown" ||
      item === "native_package"
    ) {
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

function problemMissingSnippets(
  problem: unknown,
): NativePackageMissingSnippet[] | undefined {
  if (
    !problem ||
    typeof problem !== "object" ||
    !("missingSnippets" in problem)
  ) {
    return undefined;
  }
  const raw = (problem as { missingSnippets?: unknown }).missingSnippets;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return raw as NativePackageMissingSnippet[];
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
  if (pointer.includes("selectedLocales")) {
    return "所选语种不在原生包内或格式无效，请重新勾选要覆盖或新增的语种。";
  }
  if (pointer.includes("snippetFallbackMode")) {
    return "复用内容片段处理方式无效，请重新选择。";
  }
  if (pointer.includes("name")) {
    return "知识空间名称不能为空且长度不能超过 200 个字符。";
  }
  if (pointer.includes("file")) {
    return "上传文件内容无效或不符合文档结构约束，请检查文件后重试。";
  }
  return undefined;
}

export function formatTransferErrorMessage(
  status: number,
  problem: unknown,
): string {
  const code = problemField(problem, "code");
  switch (code) {
    case "EXPORT_EMPTY_SCOPE": {
      const skipped = problemNumber(problem, "skippedNonKdocCount");
      if (skipped !== undefined && skipped > 0) {
        return `所选范围内仅包含 ${skipped} 个文件或独立画板，暂无可导出的在线文档；如需无损迁移请改用 DocFabric 原生包（.dfpkg）。`;
      }
      return "所选范围内暂无可导出的文档（可能尚无已批准修订、缺少目标语言或正文为空）。";
    }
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
        : "Markdown (.md)、Word (.docx)、Markdown 压缩包 (.zip) 或 DocFabric 原生包 (.dfpkg)";
      return `不支持的导入文件格式（422），仅支持：${formatText}。`;
    }
    case "SNIPPET_APPROVAL_FORBIDDEN": {
      const missing = problemMissingSnippets(problem);
      const names = missing?.length
        ? `（涉及：${missing.map((item) => item.name).join("、")}）`
        : "";
      return `原生包含有当前角色无权批准的复用内容片段${names}，请由审校员或管理员批准，或改用“展开缺失片段为普通正文”后重试（403）。`;
    }
    case "PACKAGE_INTEGRITY_FAILED":
      return "DocFabric 原生包内容完整性校验未通过（422），文件可能已损坏或被修改，请重新导出后再试。";
    case "INVALID_PACKAGE_STRUCTURE":
      return "DocFabric 原生包目录或文件结构不合法（422），请确认文件来自受支持的导出入口。";
    case "UNSUPPORTED_PACKAGE_VERSION":
      return "DocFabric 原生包版本高于当前系统支持范围（422），请先升级系统后再导入。";
    case "INVALID_PACKAGE_KIND": {
      const detail = problemField(problem, "detail");
      if (detail) {
        return `${detail}（422）。`;
      }
      return "原生包类型与当前导入入口不匹配（422）：单篇覆盖仅接受同类型单文档原生包，知识空间原生包请在知识空间导入入口使用。";
    }
    case "TRANSFER_LIMIT_EXCEEDED":
      return "导入规模超过系统允许的上限（422），请拆分后分批导入。";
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
  readonly missingSnippets?: NativePackageMissingSnippet[];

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
    this.missingSnippets = problemMissingSnippets(problem);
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
  previewProjectSpaceImport(
    projectId: string,
    input: ProjectSpaceImportPreviewInput,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<NativePackageImportPreview>;
  commitProjectSpaceImport(
    projectId: string,
    input: ProjectSpaceImportCommitInput,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<TransferJob>;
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
  if (input.format === "native_package") {
    const body: Record<string, unknown> = {
      format: "native_package",
      source: input.source,
      revision: input.source === "revision" ? (input.revision ?? null) : null,
    };
    if (input.source === "revision") {
      body.locale = input.locale ?? null;
      body.locales = null;
    } else {
      if (input.locale) body.locale = input.locale;
      if (input.locales && input.locales.length > 0) {
        body.locales = input.locales;
      }
    }
    return body as DocumentExportRequest;
  }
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
  if (input.format === "native_package") {
    const body: Record<string, unknown> = {
      format: "native_package",
      contentMode: input.contentMode,
      rootNodeId: input.rootNodeId ?? null,
      pdfOptions: null,
    };
    if (input.locale) body.locale = input.locale;
    if (input.locales && input.locales.length > 0) {
      body.locales = input.locales;
    }
    return body as SpaceExportRequest;
  }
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
    const res = await managedFetch(
      `${this.baseUrl}${path}`,
      {
        ...init,
        credentials: "include",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          ...this.getHeaders(),
          ...(init.headers ?? {}),
        },
      },
      { fetchImpl: this.transport },
    );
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
    const res = await managedFetch(
      `${this.baseUrl}/documents/${encodeURIComponent(documentId)}/export`,
      {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        signal,
        headers: {
          Accept:
            "text/markdown, application/zip, application/vnd.openxmlformats-officedocument.wordprocessingml.document, application/vnd.docfabric.package+zip, application/problem+json",
          "Content-Type": "application/json",
          ...this.getHeaders(),
        },
        body: JSON.stringify(payload),
      },
      { fetchImpl: this.transport, timeoutMs: 0 },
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
        : payload.format === "native_package"
          ? "application/vnd.docfabric.package+zip"
          : "text/markdown");
    const defaultExt =
      mediaType === "application/vnd.docfabric.package+zip" ||
      payload.format === "native_package"
        ? ".dfpkg"
        : mediaType === "application/zip"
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
    const res = await managedFetch(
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
      { fetchImpl: this.transport },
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
    const res = await managedFetch(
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
      { fetchImpl: this.transport, timeoutMs: 0 },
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
    const res = await managedFetch(
      `${this.baseUrl}${path}`,
      {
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
      },
      { fetchImpl: this.transport, timeoutMs: 0 },
    );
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
    if (input.source === "native_package_preview") {
      form.append("previewJobId", input.previewJobId);
      if (input.parentNodeId) {
        form.append("parentNodeId", input.parentNodeId);
      }
      if (input.assetFolderId) {
        form.append("assetFolderId", input.assetFolderId);
      }
      if (input.snippetFallbackMode) {
        form.append("snippetFallbackMode", input.snippetFallbackMode);
      }
    } else {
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
    if (input.selectedLocales && input.selectedLocales.length > 0) {
      form.append("selectedLocales", JSON.stringify(input.selectedLocales));
    }
    if (input.snippetFallbackMode) {
      form.append("snippetFallbackMode", input.snippetFallbackMode);
    }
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

  async previewProjectSpaceImport(
    projectId: string,
    input: ProjectSpaceImportPreviewInput,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<NativePackageImportPreview> {
    const key = idempotencyKey ?? createTransferIdempotencyKey("prjimpprev");
    const form = new FormData();
    form.append("file", input.file, input.fileName);
    form.append("fileName", input.fileName);
    if (input.contentSha256) {
      form.append("contentSha256", input.contentSha256);
    }
    const res = await this.requestMultipartRaw(
      `/projects/${encodeURIComponent(projectId)}/spaces/import/preview`,
      form,
      { "Idempotency-Key": key },
      signal,
    );
    return (await res.json()) as NativePackageImportPreview;
  }

  async commitProjectSpaceImport(
    projectId: string,
    input: ProjectSpaceImportCommitInput,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<TransferJob> {
    const key = idempotencyKey ?? createTransferIdempotencyKey("prjimpcom");
    const payload: Record<string, unknown> = {
      previewJobId: input.previewJobId,
    };
    const name = input.name?.trim();
    if (name) payload.name = name;
    const slug = input.slug?.trim();
    if (slug) payload.slug = slug;
    if (input.snippetFallbackMode) {
      payload.snippetFallbackMode = input.snippetFallbackMode;
    }
    return this.requestJson<TransferJob>(
      `/projects/${encodeURIComponent(projectId)}/spaces/import/commit`,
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

export const httpTransferService = new HttpTransferService();

export function createTransferService(demo: boolean): TransferService {
  return demo ? demoServices().transfer() : httpTransferService;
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

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type {
  FixtureTransferService,
  ImportFileValidationResult,
  ImportBlockingCode,
} from "../fixtures/services/transferServiceFixture.ts";

// P8-T021: shared helper used by both the HTTP implementation and the demo
// fixture; exported so the dynamic fixture module can import it.
export function validateImportFileSelection(
  file: { name: string; size: number },
  scope: "space" | "document",
): ImportFileValidationResult {
  const trimmed = file.name.trim().toLowerCase();
  const dotIdx = trimmed.lastIndexOf(".");
  const ext = dotIdx >= 0 ? trimmed.slice(dotIdx) : "";
  const acceptedFormats: ImportFormat[] =
    scope === "space"
      ? ["markdown", "docx", "archive_markdown", "native_package"]
      : ["markdown", "docx", "native_package"];

  let format: ImportFormat | null = null;
  if (ext === ".md" || ext === ".markdown") {
    format = "markdown";
  } else if (ext === ".docx") {
    format = "docx";
  } else if (ext === ".zip" && scope === "space") {
    format = "archive_markdown";
  } else if (ext === ".dfpkg") {
    format = "native_package";
  }

  if (!format) {
    return {
      ok: false,
      code: "IMPORT_UNSUPPORTED_FORMAT",
      acceptedFormats,
      message:
        scope === "space"
          ? "不支持的文件格式，请选择 Markdown (.md/.markdown)、Word (.docx)、Markdown 压缩包 (.zip) 或 DocFabric 原生包 (.dfpkg)。"
          : "不支持的文件格式，覆盖当前草稿仅支持单篇 Markdown (.md/.markdown)、Word (.docx) 或 DocFabric 原生包 (.dfpkg)，不支持 .zip 压缩包。",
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
    format === "archive_markdown" || format === "native_package"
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
    kind:
      format === "archive_markdown"
        ? "archive"
        : format === "native_package"
          ? "native"
          : "single",
    format,
    limitBytes,
  };
}

export const IMPORT_SINGLE_FILE_MAX_BYTES = 20 * 1024 * 1024;

export const IMPORT_ARCHIVE_MAX_BYTES = 2 * 1024 * 1024 * 1024;
