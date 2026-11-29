import type { components } from "@docfabric/core-client";
import { apiFetch, DEFAULT_API_BASE_URL, unauthorizedEvent } from "./http.ts";

type Schemas = components["schemas"];

export type TransferJobDirection = Schemas["TransferJobDirection"];
export type TransferJobType = Schemas["TransferJobType"];
export type TransferJobStatus = Schemas["TransferJobStatus"];
export type ExportWarningCode = Schemas["ExportWarningCode"];
export type ExportWarning = Schemas["ExportWarning"];
export type PdfPaperSize = Schemas["PdfPaperSize"];
export type PdfOptions = Schemas["PdfOptions"];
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

export interface TransferJobsChangedDetail {
  projectId?: string;
  job?: TransferJob;
}

export interface OpenTransferDrawerDetail {
  projectId?: string;
  jobId?: string;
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

export function createTransferIdempotencyKey(prefix = "export"): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 16) || "tx";
  const raw =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${safePrefix}-${raw}`.slice(0, 128);
}

const KNOWN_EXPORT_WARNING_CODES = new Set<string>([
  "missing_locale",
  "no_approved_revision",
  "snippet_unavailable",
  "document_ref_unavailable",
  "image_unavailable",
  "table_merged_cells_flattened",
  "math_degraded",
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
  if (pointer.includes("coverTitle")) {
    return "封面主标题长度不能超过 120 个字符。";
  }
  if (pointer.includes("coverSubtitle")) {
    return "封面副标题长度不能超过 200 个字符。";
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
    case "ARCHIVED":
      return "所属项目或知识空间已归档，排队中/运行中的任务不可取消（409）；既有导出制品仍可下载。";
    case "IDEMPOTENCY_KEY_REUSED":
      return "幂等键与已有请求冲突（409），请刷新后重试。";
    case "STORAGE_UNAVAILABLE":
      return "对象存储服务暂不可用（503），请稍后重试。";
    default:
      break;
  }
  if (status === 401) return "登录已失效，请重新登录。";
  if (status === 403) return "无权执行当前导出、取消或下载操作（403）。";
  if (status === 404)
    return "目标文档、知识空间或传输任务不存在或已无访问权限（404）。";
  if (status === 409)
    return "请求与任务当前状态冲突（409），请刷新任务列表后重试。";
  if (status === 410)
    return "导出制品已超过 24 小时留存期（410），请重新发起导出。";
  if (status === 422) {
    return (
      validationHint(problem) ??
      "导出配置或目标范围校验未通过（422），请检查后重试。"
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

  constructor(status: number, problem: unknown) {
    super(formatTransferErrorMessage(status, problem));
    this.name = "TransferError";
    this.status = status;
    this.code = problemField(problem, "code");
    this.problem = problem;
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
  downloadTransferJobArtifact(
    jobId: string,
    fallbackFilename?: string,
    signal?: AbortSignal,
  ): Promise<TransferArtifactDownload>;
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
          : "export_space_markdown_zip";
    const ext = input.format === "pdf" ? "pdf" : "zip";
    const mediaType =
      input.format === "pdf" ? "application/pdf" : "application/zip";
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
}

export const httpTransferService = new HttpTransferService();

export function createTransferService(demo: boolean): TransferService {
  return demo ? new FixtureTransferService() : httpTransferService;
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
