import { createCoreClient, type components } from "@docfabric/core-client";
import type {
  KdocAiContextMeta,
  KdocAiStreamHandlers,
} from "@docfabric/kdoc-editor/core";
import { apiFetch, DEFAULT_API_BASE_URL } from "./http.ts";

type Schemas = components["schemas"];

export type AiProviderType = Schemas["AiProviderType"];
export type AiChatConfig = Schemas["AiChatConfig"];
export type AiChatConfigWrite = Schemas["AiChatConfigWrite"];
export type AiEmbeddingConfig = Schemas["AiEmbeddingConfig"];
export type AiEmbeddingConfigWrite = Schemas["AiEmbeddingConfigWrite"];
export type AiVisionConfig = Schemas["AiVisionConfig"];
export type AiVisionConfigWrite = Schemas["AiVisionConfigWrite"];
export type OrganizationAiSettings = Schemas["OrganizationAiSettings"];
export type ReplaceOrganizationAiSettings =
  Schemas["ReplaceOrganizationAiSettings"];
export type AiConnectionTestRequest = Schemas["AiConnectionTestRequest"];
export type AiConnectionTestResult = Schemas["AiConnectionTestResult"];
export type ProjectAiSettings = Schemas["ProjectAiSettings"];
export type ReplaceProjectAiSettings = Schemas["ReplaceProjectAiSettings"];
export type SiteAiSettings = Schemas["SiteAiSettings"];
export type ReplaceSiteAiSettings = Schemas["ReplaceSiteAiSettings"];
export type AiUsageSummary = Schemas["AiUsageSummary"];
export type AiJob = Schemas["AiJob"];
export type AiJobList = Schemas["AiJobList"];
export type AiJobStatus = Schemas["AiJobStatus"];
export type AiJobType = Schemas["AiJobType"];
export type AiAuthoringTargetType = Schemas["AiAuthoringTargetType"];
export type AiAuthoringAction = Schemas["AiAuthoringAction"];
export type AiAuthoringScope = Schemas["AiAuthoringScope"];
export type AiAuthoringTone = Schemas["AiAuthoringTone"];
export type AiAuthoringStreamRequest = Schemas["AiAuthoringStreamRequest"];
export type AiVariantTranslationBasis = Schemas["AiVariantTranslationBasis"];
export type TranslateDocumentVariantRequest =
  Schemas["TranslateDocumentVariantRequest"];
export type AiVariantTranslationPreview =
  Schemas["AiVariantTranslationPreview"];
export type ApplyAiJobRequest = Schemas["ApplyAiJobRequest"];
export type AiWorkingCopy = Schemas["WorkingCopy"];
export type AiDraftConflictContext = Schemas["ConflictContext"];
export type AiAskRequest = Schemas["AiAskRequest"];
export type AiAskHistoryTurn = Schemas["AiAskHistoryTurn"];
export type AiCitation = Schemas["AiCitation"];
export type AiAskFinishReason =
  "stop" | "length" | "cancelled" | "grounded_refusal";

export interface AiAskError {
  status?: number;
  code?: string;
  message: string;
  retryAfterSeconds?: number;
}

export interface AiAskStreamHandlers {
  onDelta: (text: string) => void;
  onCitations: (citations: AiCitation[]) => void;
  onDone: (meta?: { finishReason?: AiAskFinishReason }) => void;
  onError: (err: AiAskError) => void;
}

export interface TaggedAi<T> {
  value: T;
  etag: string;
}

export interface AiUsageDateRange {
  startDate?: string;
  endDate?: string;
}

type AiProblemBody = Schemas["Problem"] &
  Partial<Pick<Schemas["InvalidProblem"], "errors">> & {
    conflict?: AiDraftConflictContext;
    message?: string;
    detail?: string;
  };

export class AiServiceError extends Error {
  public readonly status: number;
  public readonly problem: AiProblemBody | undefined;
  public readonly code?: string;
  public readonly errors?: { pointer?: string; code?: string }[];
  public readonly conflict?: AiDraftConflictContext;

  constructor(status: number, problem: AiProblemBody | undefined) {
    super(describeAiProblem(status, problem));
    this.status = status;
    this.problem = problem;
    this.code = problem?.code;
    this.errors = problem?.errors;
    this.conflict = problem?.conflict;
  }
}

export function describeAiProblem(
  status: number,
  problem: AiProblemBody | undefined,
  retryAfterSeconds?: number,
): string {
  const pointer = problem?.errors?.[0]?.pointer ?? "";
  if (status === 429 || problem?.code === "AI_RATE_LIMITED") {
    return retryAfterSeconds && retryAfterSeconds > 0
      ? `AI 请求过于频繁（429 限流），请在 ${retryAfterSeconds} 秒后再试。`
      : "AI 请求过于频繁（429 限流），请稍后再试。";
  }
  if (status === 503 || problem?.code === "AI_UNAVAILABLE") {
    return "AI 模型服务当前不可用（503），请检查组织 AI 模型配置或稍后重试。";
  }
  switch (problem?.code) {
    case "UNAUTHENTICATED":
      return "登录已失效，请重新登录。";
    case "FORBIDDEN":
      return "当前账号没有此 AI 操作权限。";
    case "AI_FEATURE_DISABLED":
      return "当前组织或项目未开启 AI 写作/翻译功能开关。";
    case "NOT_FOUND":
      return "目标 AI 资源或任务不可用。";
    case "ARCHIVED":
      return "项目、空间或语言变体已归档，AI 写入操作已冻结。";
    case "DOCUMENT_CONFLICT":
      return "目标草稿已被其他会话修改（412 并发冲突），翻译预览结果已保留。";
    case "RESOURCE_CONFLICT":
      return "AI 配置已被其他人修改（ETag 冲突），本地输入已保留。";
    case "PRECONDITION_REQUIRED":
      return "缺少 If-Match 前置条件，请重新加载后再保存。";
    case "AI_JOB_NOT_CANCELLABLE":
      return "该 AI 任务已进入终态，无法取消。";
    case "AI_JOB_NOT_APPLICABLE":
      return "该翻译结果暂不可应用（任务未完成、已应用或目标状态已变更）。";
    case "IDEMPOTENCY_KEY_REUSED":
    case "IDEMPOTENCY_KEY_PENDING":
      return "幂等键冲突或任务正在排队处理中，请稍候或重试。";
    case "VALIDATION_FAILED":
      if (pointer.includes("snippetRefs"))
        return "翻译结果中的关联片段在目标语言缺少已批准的固定修订，请先在目标语言批准该片段后再重试。";
      if (pointer.includes("baseUrl"))
        return "端点 Base URL 无效或被平台 SSRF 安全策略拦截。";
      if (pointer.includes("rateLimitRpm"))
        return "公开站限流速率超出允许范围。";
      if (pointer.includes("dimensions"))
        return "Embedding 维度必须为 1–32768 的正整数。";
      if (pointer.includes("temperature"))
        return "Temperature 须在 0 到 2 之间。";
      if (pointer.includes("maxOutputTokens"))
        return "最大输出 Token 须在 1 到 128000 之间。";
      return "输入参数未通过服务端校验，请检查标出字段。";
    default:
      if (status === 412) {
        return "目标草稿已被其他会话修改（412 并发冲突），翻译预览结果已保留。";
      }
      return `AI 请求失败（HTTP ${status}）。`;
  }
}

export interface ListAiJobsQuery {
  cursor?: string;
  limit?: number;
  status?: AiJobStatus;
  jobType?: AiJobType;
}

export function isAiVariantTranslationPreview(
  payload: unknown,
): payload is AiVariantTranslationPreview {
  if (!payload || typeof payload !== "object") return false;
  const obj = payload as Record<string, unknown>;
  return (
    typeof obj.sourceLocale === "string" &&
    typeof obj.targetLocale === "string" &&
    typeof obj.sourceBasis === "string" &&
    typeof obj.title === "string" &&
    Boolean(obj.body && typeof obj.body === "object")
  );
}

type SseFrame = { eventName: string; payload: Record<string, unknown> };

type SsePumpResult =
  | { kind: "eof" | "aborted" | "stopped" }
  | { kind: "invalid_frame"; message: string }
  | { kind: "network_error"; error: unknown };

class SseFrameParseError extends Error {}

const SSE_PROTOCOL_ERROR_MESSAGE =
  "AI 流式响应包含无法解析的 data 帧（JSON 格式无效），请重试。";

/**
 * SSE lines may end with CRLF, LF, or CR. A TCP chunk can split a CRLF pair
 * between `\r` and `\n`; keep a trailing CR pending so the next chunk can
 * complete the pair instead of emitting a false frame boundary.
 */
function normalizeSseText(previous: string, chunk: string): string {
  const combined = previous + chunk;
  const pendingCarriageReturn = combined.endsWith("\r");
  const body = pendingCarriageReturn ? combined.slice(0, -1) : combined;
  return (
    body.replace(/\r\n/g, "\n").replace(/\r/g, "\n") +
    (pendingCarriageReturn ? "\r" : "")
  );
}

function parseSseFrame(rawChunk: string): SseFrame | null {
  const trimmed = rawChunk.trim();
  if (!trimmed) return null;
  let eventName = "message";
  const dataLines: string[] = [];
  for (const line of trimmed.split("\n")) {
    if (line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      eventName = line.slice("event:".length).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).trimStart());
    }
  }
  if (dataLines.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(dataLines.join("\n"));
  } catch {
    throw new SseFrameParseError(SSE_PROTOCOL_ERROR_MESSAGE);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SseFrameParseError(SSE_PROTOCOL_ERROR_MESSAGE);
  }
  return { eventName, payload: parsed as Record<string, unknown> };
}

/**
 * Reads SSE frames until EOF, an explicit terminal frame, or an abort.
 * A malformed frame or a broken stream is reported as data (never thrown),
 * so callers always get an explicit `onError` instead of a fake success.
 */
async function pumpSseFrames(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal | undefined,
  dispatch: (frame: SseFrame) => boolean,
): Promise<SsePumpResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let outcome: SsePumpResult = { kind: "eof" };

  try {
    outer: while (true) {
      if (signal?.aborted) {
        outcome = { kind: "aborted" };
        break;
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer = normalizeSseText(
        buffer,
        decoder.decode(value, { stream: true }),
      );
      let sep = buffer.indexOf("\n\n");
      while (sep !== -1) {
        const chunk = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const frame = parseSseFrame(chunk);
        if (frame && !dispatch(frame)) {
          outcome = { kind: "stopped" };
          break outer;
        }
        sep = buffer.indexOf("\n\n");
      }
    }
    buffer = normalizeSseText(buffer, decoder.decode());
    if (outcome.kind === "eof" && buffer.trim()) {
      const frame = parseSseFrame(buffer);
      if (frame && !dispatch(frame)) outcome = { kind: "stopped" };
    }
  } catch (error) {
    if (signal?.aborted) {
      outcome = { kind: "aborted" };
    } else if (error instanceof SseFrameParseError) {
      outcome = { kind: "invalid_frame", message: error.message };
    } else {
      outcome = { kind: "network_error", error };
    }
  } finally {
    if (signal?.aborted || outcome.kind === "stopped") {
      try {
        await reader.cancel();
      } catch {
        /* stream already closed */
      }
    }
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
  return outcome;
}

function streamInterruptedMessage(
  streamLabel: string,
  error?: unknown,
): string {
  const detail =
    error instanceof Error && error.message ? `（${error.message}）` : "";
  return `${streamLabel}连接意外中断，未收到完成事件${detail}，请重试。`;
}

/**
 * 解析 POST /projects/{projectId}/ai/authoring/stream 的 text/event-stream 响应。
 * 严格按 SSE 帧分隔，消费 delta / kdocPreview / citations / done / error。
 */
export async function parseAiAuthoringSseStream(
  body: ReadableStream<Uint8Array>,
  handlers: KdocAiStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  let doneReceived = false;
  let errorReceived = false;

  const dispatch = (frame: SseFrame): boolean => {
    const { eventName, payload } = frame;

    if (eventName === "delta") {
      if (typeof payload.text === "string" && payload.text.length > 0) {
        handlers.onDelta(payload.text);
      }
      if (
        payload.kdocPreview &&
        typeof payload.kdocPreview === "object" &&
        !Array.isArray(payload.kdocPreview)
      ) {
        handlers.onKdocPreview(payload.kdocPreview as Record<string, unknown>);
      }
      return true;
    }

    if (eventName === "citations") {
      if (Array.isArray(payload.citations)) {
        handlers.onCitations?.(
          payload.citations as Array<Record<string, unknown>>,
        );
      }
      return true;
    }

    if (eventName === "done") {
      doneReceived = true;
      handlers.onDone({
        finishReason:
          typeof payload.finishReason === "string"
            ? payload.finishReason
            : undefined,
        contextMeta:
          payload.contextMeta && typeof payload.contextMeta === "object"
            ? (payload.contextMeta as KdocAiContextMeta)
            : null,
      });
      return false;
    }

    if (eventName === "error") {
      errorReceived = true;
      const status = typeof payload.status === "number" ? payload.status : 503;
      const code =
        typeof payload.code === "string" ? payload.code : "AI_UNAVAILABLE";
      const message =
        code === "AI_RATE_LIMITED" || status === 429
          ? "AI 请求过于频繁（429 限流），请稍后再试。"
          : code === "AI_UNAVAILABLE" || status === 503
            ? "AI 模型服务当前不可用（503），请检查组织 AI 模型配置或稍后重试。"
            : typeof payload.message === "string" && payload.message
              ? payload.message
              : describeAiProblem(status, {
                  type: "urn:docfabric:problem:ai",
                  title: code,
                  status,
                  code,
                  traceId: "sse",
                });
      handlers.onError({ status, code, message });
      return false;
    }
    return true;
  };

  const outcome = await pumpSseFrames(body, signal, dispatch);
  if (outcome.kind === "aborted") return;
  if (outcome.kind === "invalid_frame") {
    handlers.onError({
      status: 502,
      code: "SSE_INVALID_FRAME",
      message: outcome.message,
    });
    return;
  }
  if (outcome.kind === "network_error") {
    handlers.onError({
      status: 502,
      code: "AI_STREAM_INTERRUPTED",
      message: streamInterruptedMessage("AI 写作", outcome.error),
    });
    return;
  }
  if (!doneReceived && !errorReceived) {
    handlers.onError({
      status: 502,
      code: "AI_STREAM_INTERRUPTED",
      message: streamInterruptedMessage("AI 写作"),
    });
  }
}

function normalizeAskCitations(raw: unknown): AiCitation[] {
  if (!Array.isArray(raw)) return [];
  const out: AiCitation[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const kind =
      rec.kind === "faq" || rec.kind === "api_contract" ? rec.kind : "document";
    const id = typeof rec.id === "string" ? rec.id : "";
    const title = typeof rec.title === "string" ? rec.title.trim() : "";
    if (!id || !title) continue;
    out.push({
      index:
        typeof rec.index === "number" && Number.isInteger(rec.index)
          ? rec.index
          : out.length + 1,
      kind,
      id,
      title,
      headingPath: Array.isArray(rec.headingPath)
        ? rec.headingPath.filter((s): s is string => typeof s === "string")
        : [],
      blockId: typeof rec.blockId === "string" ? rec.blockId : null,
      route: typeof rec.route === "string" ? rec.route : null,
      snippet: typeof rec.snippet === "string" ? rec.snippet : "",
    });
  }
  return out;
}

/**
 * 解析 POST /projects/{projectId}/ai/ask 的 text/event-stream 响应。
 * 消费 delta / citations / done / error，支持 grounded_refusal 与中止。
 */
export async function parseProjectAiAskSseStream(
  body: ReadableStream<Uint8Array>,
  handlers: AiAskStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  let doneReceived = false;
  let errorReceived = false;

  const dispatch = (frame: SseFrame): boolean => {
    const { eventName, payload } = frame;

    if (eventName === "delta") {
      if (typeof payload.text === "string" && payload.text.length > 0) {
        handlers.onDelta(payload.text);
      }
      return true;
    }

    if (eventName === "citations") {
      handlers.onCitations(normalizeAskCitations(payload.citations));
      return true;
    }

    if (eventName === "done") {
      doneReceived = true;
      const reason = payload.finishReason;
      const finishReason: AiAskFinishReason =
        reason === "grounded_refusal" ||
        reason === "length" ||
        reason === "cancelled"
          ? reason
          : "stop";
      handlers.onDone({ finishReason });
      return false;
    }

    if (eventName === "error") {
      errorReceived = true;
      const status = typeof payload.status === "number" ? payload.status : 503;
      const code =
        typeof payload.code === "string" ? payload.code : "AI_UNAVAILABLE";
      const message =
        typeof payload.message === "string" && payload.message.trim()
          ? payload.message.trim()
          : describeAiProblem(status, {
              type: "urn:docfabric:problem:ai",
              title: code,
              status,
              code,
              traceId: "sse",
            });
      handlers.onError({ status, code, message });
      return false;
    }
    return true;
  };

  const outcome = await pumpSseFrames(body, signal, dispatch);
  if (outcome.kind === "aborted") return;
  if (outcome.kind === "invalid_frame") {
    handlers.onError({
      status: 502,
      code: "SSE_INVALID_FRAME",
      message: outcome.message,
    });
    return;
  }
  if (outcome.kind === "network_error") {
    handlers.onError({
      status: 502,
      code: "AI_STREAM_INTERRUPTED",
      message: streamInterruptedMessage("AI 知识问答", outcome.error),
    });
    return;
  }
  if (!doneReceived && !errorReceived) {
    handlers.onError({
      status: 502,
      code: "AI_STREAM_INTERRUPTED",
      message: streamInterruptedMessage("AI 知识问答"),
    });
  }
}

export interface AiVariantTranslationStreamDelta {
  text?: string;
  titleDelta?: string;
  title?: string;
  progressCurrent?: number;
  progressTotal?: number;
}

export interface AiVariantTranslationStreamHandlers {
  onDelta: (delta: AiVariantTranslationStreamDelta) => void;
  onDone: (result: {
    title: string;
    body: Record<string, unknown>;
    finishReason?: string;
  }) => void;
  onError: (err: { code?: string; status?: number; message: string }) => void;
}

/**
 * 解析 POST /documents/{documentId}/ai/translate-variant/stream 的 SSE 响应。
 */
export async function parseVariantTranslationSseStream(
  body: ReadableStream<Uint8Array>,
  handlers: AiVariantTranslationStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  let doneReceived = false;
  let errorReceived = false;

  const dispatch = (frame: SseFrame): boolean => {
    const { eventName, payload } = frame;

    if (eventName === "delta") {
      handlers.onDelta({
        text: typeof payload.text === "string" ? payload.text : undefined,
        titleDelta:
          typeof payload.titleDelta === "string"
            ? payload.titleDelta
            : undefined,
        title: typeof payload.title === "string" ? payload.title : undefined,
        progressCurrent:
          typeof payload.progressCurrent === "number"
            ? payload.progressCurrent
            : undefined,
        progressTotal:
          typeof payload.progressTotal === "number"
            ? payload.progressTotal
            : undefined,
      });
      return true;
    }

    if (eventName === "done") {
      doneReceived = true;
      const resultBody =
        payload.body &&
        typeof payload.body === "object" &&
        !Array.isArray(payload.body)
          ? (payload.body as Record<string, unknown>)
          : null;
      if (!resultBody) {
        handlers.onError({
          status: 503,
          code: "AI_UNAVAILABLE",
          message: "AI 实时翻译未返回有效的 KDoc 正文。",
        });
        return false;
      }
      handlers.onDone({
        title: typeof payload.title === "string" ? payload.title : "",
        body: resultBody,
        finishReason:
          typeof payload.finishReason === "string"
            ? payload.finishReason
            : undefined,
      });
      return false;
    }

    if (eventName === "error") {
      errorReceived = true;
      const status = typeof payload.status === "number" ? payload.status : 503;
      const code =
        typeof payload.code === "string" ? payload.code : "AI_UNAVAILABLE";
      const message =
        code === "AI_RATE_LIMITED" || status === 429
          ? "AI 请求过于频繁（429 限流），请稍后再试。"
          : code === "AI_UNAVAILABLE" || status === 503
            ? "AI 模型服务当前不可用（503），请检查组织 AI 模型配置或稍后重试。"
            : typeof payload.message === "string" && payload.message
              ? payload.message
              : describeAiProblem(status, {
                  type: "urn:docfabric:problem:ai",
                  title: code,
                  status,
                  code,
                  traceId: "sse",
                });
      handlers.onError({ status, code, message });
      return false;
    }
    return true;
  };

  const outcome = await pumpSseFrames(body, signal, dispatch);
  if (outcome.kind === "aborted") return;
  if (outcome.kind === "invalid_frame") {
    handlers.onError({
      status: 502,
      code: "SSE_INVALID_FRAME",
      message: outcome.message,
    });
    return;
  }
  if (outcome.kind === "network_error") {
    handlers.onError({
      status: 502,
      code: "AI_STREAM_INTERRUPTED",
      message: streamInterruptedMessage("AI 实时翻译", outcome.error),
    });
    return;
  }
  if (!doneReceived && !errorReceived) {
    handlers.onError({
      status: 503,
      code: "AI_UNAVAILABLE",
      message: "实时翻译连接意外中断，请重试。",
    });
  }
}

export interface AiService {
  readonly demo: boolean;
  getOrganizationAiSettings(
    organizationId: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<OrganizationAiSettings>>;
  replaceOrganizationAiSettings(
    organizationId: string,
    body: ReplaceOrganizationAiSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<OrganizationAiSettings>>;
  testOrganizationAiConnection(
    organizationId: string,
    body: AiConnectionTestRequest,
    signal?: AbortSignal,
  ): Promise<AiConnectionTestResult>;
  getOrganizationAiUsage(
    organizationId: string,
    range?: AiUsageDateRange,
    signal?: AbortSignal,
  ): Promise<AiUsageSummary>;
  getProjectAiSettings(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<ProjectAiSettings>>;
  replaceProjectAiSettings(
    projectId: string,
    body: ReplaceProjectAiSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<ProjectAiSettings>>;
  getProjectAiUsage(
    projectId: string,
    range?: AiUsageDateRange,
    signal?: AbortSignal,
  ): Promise<AiUsageSummary>;
  getSiteAiSettings(
    siteId: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<SiteAiSettings>>;
  replaceSiteAiSettings(
    siteId: string,
    body: ReplaceSiteAiSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<SiteAiSettings>>;
  streamProjectAiAuthoring(
    projectId: string,
    body: AiAuthoringStreamRequest,
    handlers: KdocAiStreamHandlers,
    signal?: AbortSignal,
  ): Promise<void>;
  askProjectAi(
    projectId: string,
    body: AiAskRequest,
    handlers: AiAskStreamHandlers,
    signal?: AbortSignal,
  ): Promise<void>;
  translateDocumentVariant(
    documentId: string,
    body: TranslateDocumentVariantRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<AiJob>;
  streamTranslateDocumentVariant(
    documentId: string,
    body: TranslateDocumentVariantRequest,
    handlers: AiVariantTranslationStreamHandlers,
    signal?: AbortSignal,
  ): Promise<void>;
  getAiJob(jobId: string, signal?: AbortSignal): Promise<AiJob>;
  listProjectAiJobs(
    projectId: string,
    query?: ListAiJobsQuery,
    signal?: AbortSignal,
  ): Promise<AiJobList>;
  cancelAiJob(jobId: string, signal?: AbortSignal): Promise<AiJob>;
  applyAiJob(
    jobId: string,
    body: ApplyAiJobRequest,
    etag: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<AiWorkingCopy>>;
}

function requireTagged<T>(
  data: T | undefined,
  error: AiProblemBody | undefined,
  response: Response,
): TaggedAi<T> {
  if (!response.ok || data === undefined) {
    throw new AiServiceError(response.status, error);
  }
  const etag = response.headers.get("ETag");
  if (!etag || !/^"[^"]*"$/.test(etag)) {
    throw new Error("Missing or malformed ETag header from AI settings API");
  }
  return { value: data, etag };
}

function requireJson<T>(
  data: T | undefined,
  error: AiProblemBody | undefined,
  response: Response,
): T {
  if (!response.ok || data === undefined) {
    throw new AiServiceError(response.status, error);
  }
  return data;
}

export class HttpAiService implements AiService {
  readonly demo = false;
  private readonly client: ReturnType<typeof createCoreClient>;
  private readonly getHeaders?: () => HeadersInit;

  constructor(
    baseUrl: string = DEFAULT_API_BASE_URL,
    getHeaders?: () => HeadersInit,
  ) {
    this.getHeaders = getHeaders;
    this.client = createCoreClient({
      baseUrl,
      fetch: (request) => {
        if (!this.getHeaders) return apiFetch(request);
        const merged = new Headers(this.getHeaders());
        request.headers.forEach((v, k) => merged.set(k, v));
        return apiFetch(new Request(request, { headers: merged }));
      },
    });
  }

  async getOrganizationAiSettings(
    organizationId: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<OrganizationAiSettings>> {
    const { data, error, response } = await this.client.GET(
      "/organizations/{organizationId}/ai/settings",
      {
        params: { path: { organizationId } },
        signal,
      },
    );
    return requireTagged(data, error as AiProblemBody | undefined, response);
  }

  async replaceOrganizationAiSettings(
    organizationId: string,
    body: ReplaceOrganizationAiSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<OrganizationAiSettings>> {
    const { data, error, response } = await this.client.PUT(
      "/organizations/{organizationId}/ai/settings",
      {
        params: {
          path: { organizationId },
          header: { "If-Match": etag },
        },
        body,
        signal,
      },
    );
    return requireTagged(data, error as AiProblemBody | undefined, response);
  }

  async testOrganizationAiConnection(
    organizationId: string,
    body: AiConnectionTestRequest,
    signal?: AbortSignal,
  ): Promise<AiConnectionTestResult> {
    const { data, error, response } = await this.client.POST(
      "/organizations/{organizationId}/ai/test-connection",
      {
        params: { path: { organizationId } },
        body,
        signal,
      },
    );
    return requireJson(data, error as AiProblemBody | undefined, response);
  }

  async getOrganizationAiUsage(
    organizationId: string,
    range?: AiUsageDateRange,
    signal?: AbortSignal,
  ): Promise<AiUsageSummary> {
    const query =
      range?.startDate && range?.endDate
        ? { startDate: range.startDate, endDate: range.endDate }
        : undefined;
    const { data, error, response } = await this.client.GET(
      "/organizations/{organizationId}/ai/usage",
      {
        params: { path: { organizationId }, query },
        signal,
      },
    );
    return requireJson(data, error as AiProblemBody | undefined, response);
  }

  async getProjectAiSettings(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<ProjectAiSettings>> {
    const { data, error, response } = await this.client.GET(
      "/projects/{projectId}/ai/settings",
      {
        params: { path: { projectId } },
        signal,
      },
    );
    return requireTagged(data, error as AiProblemBody | undefined, response);
  }

  async replaceProjectAiSettings(
    projectId: string,
    body: ReplaceProjectAiSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<ProjectAiSettings>> {
    const { data, error, response } = await this.client.PUT(
      "/projects/{projectId}/ai/settings",
      {
        params: {
          path: { projectId },
          header: { "If-Match": etag },
        },
        body,
        signal,
      },
    );
    return requireTagged(data, error as AiProblemBody | undefined, response);
  }

  async getProjectAiUsage(
    projectId: string,
    range?: AiUsageDateRange,
    signal?: AbortSignal,
  ): Promise<AiUsageSummary> {
    const query =
      range?.startDate && range?.endDate
        ? { startDate: range.startDate, endDate: range.endDate }
        : undefined;
    const { data, error, response } = await this.client.GET(
      "/projects/{projectId}/ai/usage",
      {
        params: { path: { projectId }, query },
        signal,
      },
    );
    return requireJson(data, error as AiProblemBody | undefined, response);
  }

  async getSiteAiSettings(
    siteId: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<SiteAiSettings>> {
    const { data, error, response } = await this.client.GET(
      "/sites/{siteId}/ai/settings",
      {
        params: { path: { siteId } },
        signal,
      },
    );
    return requireTagged(data, error as AiProblemBody | undefined, response);
  }

  async replaceSiteAiSettings(
    siteId: string,
    body: ReplaceSiteAiSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<SiteAiSettings>> {
    const { data, error, response } = await this.client.PUT(
      "/sites/{siteId}/ai/settings",
      {
        params: {
          path: { siteId },
          header: { "If-Match": etag },
        },
        body,
        signal,
      },
    );
    return requireTagged(data, error as AiProblemBody | undefined, response);
  }

  async streamProjectAiAuthoring(
    projectId: string,
    body: AiAuthoringStreamRequest,
    handlers: KdocAiStreamHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    const { error, response } = await this.client.POST(
      "/projects/{projectId}/ai/authoring/stream",
      {
        params: { path: { projectId } },
        body,
        parseAs: "stream",
        signal,
      },
    );
    if (!response.ok) {
      let problem: AiProblemBody | undefined =
        error && typeof error === "object"
          ? (error as AiProblemBody)
          : undefined;
      if (!problem && !response.bodyUsed) {
        try {
          problem = (await response.json()) as AiProblemBody;
        } catch {
          problem = undefined;
        }
      }
      handlers.onError({
        status: response.status,
        code: problem?.code,
        message: describeAiProblem(response.status, problem),
      });
      return;
    }
    if (!response.body) {
      handlers.onError({
        status: 503,
        code: "AI_UNAVAILABLE",
        message: "AI 流式响应体为空，请重试。",
      });
      return;
    }
    await parseAiAuthoringSseStream(response.body, handlers, signal);
  }

  async askProjectAi(
    projectId: string,
    body: AiAskRequest,
    handlers: AiAskStreamHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    const { error, response } = await this.client.POST(
      "/projects/{projectId}/ai/ask",
      {
        params: { path: { projectId } },
        body,
        parseAs: "stream",
        signal,
      },
    );
    if (!response.ok) {
      let problem: AiProblemBody | undefined =
        error && typeof error === "object"
          ? (error as AiProblemBody)
          : undefined;
      if (!problem && !response.bodyUsed) {
        try {
          problem = (await response.json()) as AiProblemBody;
        } catch {
          problem = undefined;
        }
      }
      const retryHeader = response.headers.get("Retry-After");
      const retryParsed = retryHeader
        ? Number.parseInt(retryHeader.trim(), 10)
        : NaN;
      const retryAfterSeconds =
        Number.isFinite(retryParsed) && retryParsed > 0
          ? retryParsed
          : undefined;
      handlers.onError({
        status: response.status,
        code: problem?.code,
        retryAfterSeconds,
        message: describeAiProblem(response.status, problem, retryAfterSeconds),
      });
      return;
    }
    if (!response.body) {
      handlers.onError({
        status: 503,
        code: "AI_UNAVAILABLE",
        message: "AI 知识问答响应体为空，请重试。",
      });
      return;
    }
    await parseProjectAiAskSseStream(response.body, handlers, signal);
  }

  async translateDocumentVariant(
    documentId: string,
    body: TranslateDocumentVariantRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<AiJob> {
    const { data, error, response } = await this.client.POST(
      "/documents/{documentId}/ai/translate-variant",
      {
        params: {
          path: { documentId },
          header: { "Idempotency-Key": idempotencyKey },
        },
        body,
        signal,
      },
    );
    return requireJson(data, error as AiProblemBody | undefined, response);
  }

  async streamTranslateDocumentVariant(
    documentId: string,
    body: TranslateDocumentVariantRequest,
    handlers: AiVariantTranslationStreamHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    const { error, response } = await this.client.POST(
      "/documents/{documentId}/ai/translate-variant/stream",
      {
        params: { path: { documentId } },
        body,
        parseAs: "stream",
        signal,
      },
    );
    if (!response.ok) {
      let problem: AiProblemBody | undefined =
        error && typeof error === "object"
          ? (error as AiProblemBody)
          : undefined;
      if (!problem && !response.bodyUsed) {
        try {
          problem = (await response.json()) as AiProblemBody;
        } catch {
          problem = undefined;
        }
      }
      handlers.onError({
        status: response.status,
        code: problem?.code,
        message: describeAiProblem(response.status, problem),
      });
      return;
    }
    if (!response.body) {
      handlers.onError({
        status: 503,
        code: "AI_UNAVAILABLE",
        message: "AI 实时翻译响应体为空，请重试。",
      });
      return;
    }
    await parseVariantTranslationSseStream(response.body, handlers, signal);
  }

  async getAiJob(jobId: string, signal?: AbortSignal): Promise<AiJob> {
    const { data, error, response } = await this.client.GET(
      "/ai/jobs/{jobId}",
      {
        params: { path: { jobId } },
        signal,
      },
    );
    return requireJson(data, error as AiProblemBody | undefined, response);
  }

  async listProjectAiJobs(
    projectId: string,
    query?: ListAiJobsQuery,
    signal?: AbortSignal,
  ): Promise<AiJobList> {
    const { data, error, response } = await this.client.GET(
      "/projects/{projectId}/ai/jobs",
      {
        params: { path: { projectId }, query },
        signal,
      },
    );
    return requireJson(data, error as AiProblemBody | undefined, response);
  }

  async cancelAiJob(jobId: string, signal?: AbortSignal): Promise<AiJob> {
    const { data, error, response } = await this.client.POST(
      "/ai/jobs/{jobId}/cancel",
      {
        params: { path: { jobId } },
        signal,
      },
    );
    return requireJson(data, error as AiProblemBody | undefined, response);
  }

  async applyAiJob(
    jobId: string,
    body: ApplyAiJobRequest,
    etag: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<AiWorkingCopy>> {
    const { data, error, response } = await this.client.POST(
      "/ai/jobs/{jobId}/apply",
      {
        params: {
          path: { jobId },
          header: { "If-Match": etag },
        },
        body,
        signal,
      },
    );
    return requireTagged(data, error as AiProblemBody | undefined, response);
  }
}

export const aiService = new HttpAiService();

export class FixtureAiService implements AiService {
  readonly demo = true;
  private orgSeq = 1;
  private projSeq = 1;
  private siteSeq = 1;
  private role: "administrator" | "viewer" = "administrator";
  private archived = false;
  private orgSettings: OrganizationAiSettings = {
    organizationId: "org-1",
    enabled: true,
    chat: {
      providerType: "openai_compatible",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      hasApiKey: true,
      temperature: 0.2,
      maxOutputTokens: 2048,
    },
    embedding: {
      providerType: "openai_compatible",
      baseUrl: "https://api.openai.com/v1",
      model: "text-embedding-3-small",
      dimensions: 1536,
      hasApiKey: true,
    },
    vision: null,
    envChatConfigured: false,
    envEmbeddingConfigured: false,
    updatedAt: "2026-11-25T10:00:00Z",
  };
  private projSettings: Map<string, ProjectAiSettings> = new Map();
  private siteSettings: Map<string, SiteAiSettings> = new Map();
  private jobs: Map<string, AiJob> = new Map();
  private jobSeq = 1;

  setRole(role: "administrator" | "viewer") {
    this.role = role;
  }

  setArchived(archived: boolean) {
    this.archived = archived;
  }

  bumpExternalOrgSettings() {
    this.orgSeq += 1;
  }

  bumpExternalProjectSettings() {
    this.projSeq += 1;
  }

  bumpExternalSiteSettings() {
    this.siteSeq += 1;
  }

  private problem(status: number, code: string, pointer?: string): never {
    throw new AiServiceError(status, {
      type: `urn:docfabric:problem:${code.toLowerCase()}`,
      title: code,
      status,
      code,
      traceId: "fixture-trace",
      ...(pointer ? { errors: [{ pointer, code: "invalid" }] } : {}),
    });
  }

  async getOrganizationAiSettings(
    organizationId: string,
  ): Promise<TaggedAi<OrganizationAiSettings>> {
    return {
      value: structuredClone({ ...this.orgSettings, organizationId }),
      etag: `"org-ai-${this.orgSeq}"`,
    };
  }

  async replaceOrganizationAiSettings(
    organizationId: string,
    body: ReplaceOrganizationAiSettings,
    etag: string,
  ): Promise<TaggedAi<OrganizationAiSettings>> {
    if (this.role !== "administrator") this.problem(403, "FORBIDDEN");
    if (!etag) this.problem(428, "PRECONDITION_REQUIRED");
    if (etag !== `"org-ai-${this.orgSeq}"`) {
      this.problem(412, "RESOURCE_CONFLICT");
    }
    if (body.chat?.baseUrl && body.chat.baseUrl.includes("169.254.169.254")) {
      this.problem(422, "VALIDATION_FAILED", "/chat/baseUrl");
    }
    this.orgSeq += 1;
    this.orgSettings = {
      organizationId,
      enabled: body.enabled,
      chat: body.chat
        ? {
            providerType: body.chat.providerType,
            baseUrl: body.chat.baseUrl,
            model: body.chat.model,
            hasApiKey:
              body.chat.apiKey === null
                ? false
                : body.chat.apiKey !== undefined
                  ? true
                  : (this.orgSettings.chat?.hasApiKey ?? false),
            temperature: body.chat.temperature ?? null,
            maxOutputTokens: body.chat.maxOutputTokens ?? null,
          }
        : null,
      embedding: body.embedding
        ? {
            providerType: body.embedding.providerType,
            baseUrl: body.embedding.baseUrl,
            model: body.embedding.model,
            dimensions: body.embedding.dimensions,
            hasApiKey:
              body.embedding.apiKey === null
                ? false
                : body.embedding.apiKey !== undefined
                  ? true
                  : (this.orgSettings.embedding?.hasApiKey ?? false),
          }
        : null,
      vision: body.vision
        ? {
            providerType: body.vision.providerType,
            baseUrl: body.vision.baseUrl,
            model: body.vision.model,
            hasApiKey:
              body.vision.apiKey === null
                ? false
                : body.vision.apiKey !== undefined
                  ? true
                  : (this.orgSettings.vision?.hasApiKey ?? false),
          }
        : null,
      envChatConfigured: false,
      envEmbeddingConfigured: false,
      updatedAt: new Date().toISOString(),
    };
    return {
      value: structuredClone(this.orgSettings),
      etag: `"org-ai-${this.orgSeq}"`,
    };
  }

  async testOrganizationAiConnection(
    organizationId: string,
    body: AiConnectionTestRequest,
  ): Promise<AiConnectionTestResult> {
    if (this.role !== "administrator") this.problem(403, "FORBIDDEN");
    const slot =
      body.capability === "chat"
        ? (body.chat ?? this.orgSettings.chat)
        : body.capability === "embedding"
          ? (body.embedding ?? this.orgSettings.embedding)
          : (body.vision ?? this.orgSettings.vision);
    if (!slot) {
      return {
        organizationId,
        capability: body.capability,
        ok: false,
        source: "unconfigured",
        model: null,
        latencyMs: null,
        diagnosticCode: "UNCONFIGURED",
        errorMessage: "no configured endpoint for this capability",
        checkedAt: new Date().toISOString(),
      };
    }
    if (slot.baseUrl.includes("169.254.169.254")) {
      return {
        organizationId,
        capability: body.capability,
        ok: false,
        source: "organization",
        model: slot.model,
        latencyMs: null,
        diagnosticCode: "SSRF_BLOCKED",
        errorMessage: "endpoint URL is blocked by SSRF policy",
        checkedAt: new Date().toISOString(),
      };
    }
    return {
      organizationId,
      capability: body.capability,
      ok: true,
      source: "organization",
      model: slot.model,
      latencyMs: 92,
      diagnosticCode: null,
      errorMessage: null,
      checkedAt: new Date().toISOString(),
    };
  }

  async getOrganizationAiUsage(
    organizationId: string,
  ): Promise<AiUsageSummary> {
    if (this.role !== "administrator") this.problem(403, "FORBIDDEN");
    return {
      organizationId,
      projectId: null,
      startDate: "2026-10-27",
      endDate: "2026-11-25",
      timeZone: "UTC",
      retentionDays: 90,
      totals: {
        requests: 28,
        succeededRequests: 27,
        failedRequests: 1,
        promptTokens: 8400,
        completionTokens: 3100,
        totalTokens: 11500,
        avgLatencyMs: 520,
      },
      byFeature: [
        {
          feature: "authoring_rewrite",
          requests: 18,
          failedRequests: 0,
          promptTokens: 4800,
          completionTokens: 1900,
          totalTokens: 6700,
        },
        {
          feature: "translate_variant",
          requests: 10,
          failedRequests: 1,
          promptTokens: 3600,
          completionTokens: 1200,
          totalTokens: 4800,
        },
      ],
      byModel: [
        {
          model: "gpt-4o-mini",
          requests: 28,
          failedRequests: 1,
          promptTokens: 8400,
          completionTokens: 3100,
          totalTokens: 11500,
        },
      ],
    };
  }

  async getProjectAiSettings(
    projectId: string,
  ): Promise<TaggedAi<ProjectAiSettings>> {
    const existing = this.projSettings.get(projectId) ?? {
      projectId,
      organizationId: this.orgSettings.organizationId,
      authoringEnabled: projectId === "project-airplm",
      knowledgeAssistantEnabled: false,
      organizationAiEnabled: this.orgSettings.enabled,
      updatedAt: null,
    };
    return {
      value: structuredClone({
        ...existing,
        organizationAiEnabled: this.orgSettings.enabled,
      }),
      etag: `"proj-ai-${this.projSeq}"`,
    };
  }

  async replaceProjectAiSettings(
    projectId: string,
    body: ReplaceProjectAiSettings,
    etag: string,
  ): Promise<TaggedAi<ProjectAiSettings>> {
    if (this.role !== "administrator") this.problem(403, "FORBIDDEN");
    if (this.archived) this.problem(409, "ARCHIVED");
    if (!etag) this.problem(428, "PRECONDITION_REQUIRED");
    if (etag !== `"proj-ai-${this.projSeq}"`) {
      this.problem(412, "RESOURCE_CONFLICT");
    }
    this.projSeq += 1;
    const next: ProjectAiSettings = {
      projectId,
      organizationId: this.orgSettings.organizationId,
      authoringEnabled: body.authoringEnabled,
      knowledgeAssistantEnabled: body.knowledgeAssistantEnabled,
      organizationAiEnabled: this.orgSettings.enabled,
      updatedAt: new Date().toISOString(),
    };
    this.projSettings.set(projectId, next);
    return { value: structuredClone(next), etag: `"proj-ai-${this.projSeq}"` };
  }

  async getProjectAiUsage(projectId: string): Promise<AiUsageSummary> {
    if (this.role !== "administrator") this.problem(403, "FORBIDDEN");
    return {
      organizationId: this.orgSettings.organizationId,
      projectId,
      startDate: "2026-10-27",
      endDate: "2026-11-25",
      timeZone: "UTC",
      retentionDays: 90,
      totals: {
        requests: 14,
        succeededRequests: 14,
        failedRequests: 0,
        promptTokens: 4200,
        completionTokens: 1550,
        totalTokens: 5750,
        avgLatencyMs: 480,
      },
      byFeature: [
        {
          feature: "authoring_rewrite",
          requests: 14,
          failedRequests: 0,
          promptTokens: 4200,
          completionTokens: 1550,
          totalTokens: 5750,
        },
      ],
      byModel: [
        {
          model: "gpt-4o-mini",
          requests: 14,
          failedRequests: 0,
          promptTokens: 4200,
          completionTokens: 1550,
          totalTokens: 5750,
        },
      ],
    };
  }

  async getSiteAiSettings(siteId: string): Promise<TaggedAi<SiteAiSettings>> {
    const existing = this.siteSettings.get(siteId) ?? {
      siteId,
      projectId: "project-airplm",
      hybridSearchEnabled: false,
      readerQaEnabled: false,
      rateLimitRpm: 20,
      maxRateLimitRpm: 120,
      organizationAiEnabled: this.orgSettings.enabled,
      updatedAt: null,
    };
    return {
      value: structuredClone({
        ...existing,
        organizationAiEnabled: this.orgSettings.enabled,
      }),
      etag: `"site-ai-${this.siteSeq}"`,
    };
  }

  async replaceSiteAiSettings(
    siteId: string,
    body: ReplaceSiteAiSettings,
    etag: string,
  ): Promise<TaggedAi<SiteAiSettings>> {
    if (this.role !== "administrator") this.problem(403, "FORBIDDEN");
    if (this.archived) this.problem(409, "ARCHIVED");
    if (!etag) this.problem(428, "PRECONDITION_REQUIRED");
    if (etag !== `"site-ai-${this.siteSeq}"`) {
      this.problem(412, "RESOURCE_CONFLICT");
    }
    if (body.rateLimitRpm < 1 || body.rateLimitRpm > 120) {
      this.problem(422, "VALIDATION_FAILED", "/rateLimitRpm");
    }
    this.siteSeq += 1;
    const next: SiteAiSettings = {
      siteId,
      projectId: "project-airplm",
      hybridSearchEnabled: body.hybridSearchEnabled,
      readerQaEnabled: body.readerQaEnabled,
      rateLimitRpm: body.rateLimitRpm,
      maxRateLimitRpm: 120,
      organizationAiEnabled: this.orgSettings.enabled,
      updatedAt: new Date().toISOString(),
    };
    this.siteSettings.set(siteId, next);
    return { value: structuredClone(next), etag: `"site-ai-${this.siteSeq}"` };
  }

  async streamProjectAiAuthoring(
    projectId: string,
    body: AiAuthoringStreamRequest,
    handlers: KdocAiStreamHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    const settings = (await this.getProjectAiSettings(projectId)).value;
    if (!this.orgSettings.enabled || !settings.authoringEnabled) {
      handlers.onError({
        status: 403,
        code: "AI_FEATURE_DISABLED",
        message: describeAiProblem(403, {
          type: "urn:docfabric:problem:ai-feature-disabled",
          title: "AI_FEATURE_DISABLED",
          status: 403,
          code: "AI_FEATURE_DISABLED",
          traceId: "fixture",
        }),
      });
      return;
    }
    if (this.archived) {
      handlers.onError({
        status: 409,
        code: "ARCHIVED",
        message: describeAiProblem(409, {
          type: "urn:docfabric:problem:archived",
          title: "ARCHIVED",
          status: 409,
          code: "ARCHIVED",
          traceId: "fixture",
        }),
      });
      return;
    }
    if (signal?.aborted) return;
    const baseText =
      body.selectedText?.trim() ||
      body.instruction?.trim() ||
      "这是基于当前上下文生成的结构化示例内容。";
    if (body.scope === "document") {
      const actionTag: Record<string, string> = {
        rewrite: "AI 全文改写",
        polish: "AI 全文润色",
        expand: "AI 全文扩写",
        shorten: "AI 全文精简",
        tone: `AI 语气调整（${body.tone ?? "technical"}）`,
        fix_grammar: "AI 全文语法纠错",
        structurize: "AI 全文结构化排版",
        draft: "AI 按指令重写",
      };
      const tag = actionTag[body.action] ?? "AI 文档优化";
      const summary =
        body.action === "shorten"
          ? baseText.slice(0, Math.max(40, Math.floor(baseText.length / 2)))
          : `${baseText}\n\n（${tag}演示结果）`;
      const markdown = `## ${tag}\n\n${summary}`;
      handlers.onDelta(markdown);
      handlers.onKdocPreview({
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "heading",
            id: "ai_doc_h1",
            attrs: { level: 2 },
            content: [{ type: "text", text: tag }],
          },
          {
            type: "paragraph",
            id: "ai_doc_p1",
            content: [{ type: "text", text: summary }],
          },
        ],
      });
      const knowledgeReady = Boolean(
        body.useProjectKnowledge &&
        settings.knowledgeAssistantEnabled &&
        this.orgSettings.enabled &&
        (this.orgSettings.embedding !== null ||
          this.orgSettings.envEmbeddingConfigured),
      );
      if (knowledgeReady) {
        handlers.onCitations?.([
          {
            index: 1,
            kind: "document",
            id: "doc-architecture",
            title: "项目架构说明",
            headingPath: ["核心概念", "写作规范"],
            blockId: "blk_overview",
            snippet: "文档与站点解耦，正文通过受控 KDoc 结构存储与演化。",
          },
        ]);
      }
      handlers.onDone({
        finishReason: "stop",
        contextMeta: {
          knowledgeRequested: Boolean(body.useProjectKnowledge),
          knowledgeAvailable: knowledgeReady,
          degradedReason:
            body.useProjectKnowledge && !knowledgeReady
              ? "project_knowledge_unavailable"
              : null,
        },
      });
      return;
    }
    const resultText =
      body.action === "translate_selection"
        ? `[${body.targetLocale ?? "en-US"}] ${baseText}`
        : `${baseText}（AI 演示润色）`;
    handlers.onDelta(resultText);
    handlers.onKdocPreview({
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "ai_fixture_1",
          content: [{ type: "text", text: resultText }],
        },
      ],
    });
    const knowledgeReady = Boolean(
      body.useProjectKnowledge &&
      settings.knowledgeAssistantEnabled &&
      this.orgSettings.enabled &&
      (this.orgSettings.embedding !== null ||
        this.orgSettings.envEmbeddingConfigured),
    );
    if (knowledgeReady) {
      handlers.onCitations?.([
        {
          index: 1,
          kind: "document",
          id: "doc-architecture",
          title: "项目架构说明",
          headingPath: ["核心概念", "写作规范"],
          blockId: "blk_overview",
          snippet: "文档与站点解耦，正文通过受控 KDoc 结构存储与演化。",
        },
      ]);
    }
    handlers.onDone({
      finishReason: "stop",
      contextMeta: {
        knowledgeRequested: Boolean(body.useProjectKnowledge),
        knowledgeAvailable: knowledgeReady,
        degradedReason:
          body.useProjectKnowledge && !knowledgeReady
            ? "project_knowledge_unavailable"
            : null,
      },
    });
  }

  async askProjectAi(
    projectId: string,
    body: AiAskRequest,
    handlers: AiAskStreamHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    const settings = (await this.getProjectAiSettings(projectId)).value;
    if (!this.orgSettings.enabled || !settings.knowledgeAssistantEnabled) {
      handlers.onError({
        status: 403,
        code: "AI_FEATURE_DISABLED",
        message: "当前项目未开启知识库问答（knowledge_assistant_enabled）。",
      });
      return;
    }
    if (signal?.aborted) return;
    if (body.query.trim() === "rate-limit") {
      handlers.onError({
        status: 429,
        code: "AI_RATE_LIMITED",
        retryAfterSeconds: 12,
        message: describeAiProblem(
          429,
          {
            type: "urn:docfabric:problem:ai-rate-limited",
            title: "AI_RATE_LIMITED",
            status: 429,
            code: "AI_RATE_LIMITED",
            traceId: "fixture",
          },
          12,
        ),
      });
      return;
    }

    const q = body.query.trim();
    if (/不存在|火星|未知/.test(q)) {
      handlers.onCitations([]);
      handlers.onDelta(
        "根据当前有权限访问的项目资料，尚未找到与该问题直接相关的依据。",
      );
      handlers.onDone({ finishReason: "grounded_refusal" });
      return;
    }

    handlers.onCitations([
      {
        index: 1,
        kind: "document",
        id: "doc-install",
        title: "快速安装与初始化",
        headingPath: ["入门指南", "环境准备"],
        blockId: "blk_env_req",
        route: "/zh-CN/getting-started/install",
        snippet: "准备 Go 工具链与 pnpm 工作区，完成后可启用站点预览。",
      },
      {
        index: 2,
        kind: "faq",
        id: "faq-auth-scope",
        title: "Space 权限与 Site 访问模式有何区别？",
        headingPath: [],
        blockId: null,
        route: "/zh-CN/faq",
        snippet: "管理搜索按 Space 权限检索全部编校状态；读者只检索当前发布。",
      },
    ]);
    handlers.onDelta(
      `基于项目已授权资料整理如下 [1][2]：\n\n关于「${q}」，文档编校在所属 Space 内完成 [1]，随后再发布到对应 Site 供读者检索 [2]。`,
    );
    handlers.onDone({ finishReason: "stop" });
  }

  async streamTranslateDocumentVariant(
    _documentId: string,
    body: TranslateDocumentVariantRequest,
    handlers: AiVariantTranslationStreamHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.archived) {
      handlers.onError({
        status: 409,
        code: "ARCHIVED",
        message: describeAiProblem(409, {
          type: "urn:docfabric:problem:archived",
          title: "ARCHIVED",
          status: 409,
          code: "ARCHIVED",
          traceId: "fixture",
        }),
      });
      return;
    }
    if (signal?.aborted) return;
    const translatedTitle = `[${body.targetLocale}] 翻译示例标题`;
    const samplePara = `由 ${body.sourceLocale} 实时翻译至 ${body.targetLocale} 的示例正文段落。`;
    const chunks = [
      `## ${translatedTitle}\n\n`,
      samplePara.slice(0, 12),
      samplePara.slice(12),
    ];
    for (let i = 0; i < chunks.length; i += 1) {
      if (signal?.aborted) return;
      handlers.onDelta({
        text: chunks[i],
        title: i === 0 ? translatedTitle : undefined,
        progressCurrent: i + 1,
        progressTotal: chunks.length,
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    if (signal?.aborted) return;
    handlers.onDone({
      finishReason: "stop",
      title: translatedTitle,
      body: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "heading",
            id: "ai_tr_h1",
            attrs: { level: 2 },
            content: [{ type: "text", text: translatedTitle }],
          },
          {
            type: "paragraph",
            id: "ai_tr_1",
            content: [{ type: "text", text: samplePara }],
          },
        ],
      },
    });
  }

  async translateDocumentVariant(
    documentId: string,
    body: TranslateDocumentVariantRequest,
  ): Promise<AiJob> {
    if (this.archived) this.problem(409, "ARCHIVED");
    const jobId = `aij-fixture-${this.jobSeq++}`;
    const now = new Date().toISOString();
    const job: AiJob = {
      jobId,
      organizationId: this.orgSettings.organizationId,
      projectId: "project-airplm",
      createdByUserId: "user-fixture",
      jobType: "translate_variant",
      status: "succeeded",
      targetKind: "document_variant",
      targetId: documentId,
      progressCurrent: 1,
      progressTotal: 1,
      attempts: 1,
      maxAttempts: 3,
      inputPayload: {
        sourceLocale: body.sourceLocale,
        targetLocale: body.targetLocale,
        basis: body.basis ?? "working_copy",
      },
      resultPayload: {
        sourceLocale: body.sourceLocale,
        targetLocale: body.targetLocale,
        sourceBasis: body.basis ?? "working_copy",
        sourceBaseVersion: "wc-fixture-1",
        sourceRevision: null,
        title: `[${body.targetLocale}] 翻译示例标题`,
        body: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "paragraph",
              id: "ai_tr_1",
              content: [
                {
                  type: "text",
                  text: `由 ${body.sourceLocale} 翻译至 ${body.targetLocale} 的示例段落。`,
                },
              ],
            },
          ],
        },
      },
      errorCode: null,
      errorMessage: null,
      appliedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(jobId, job);
    return structuredClone(job);
  }

  async getAiJob(jobId: string): Promise<AiJob> {
    const job = this.jobs.get(jobId);
    if (!job) this.problem(404, "NOT_FOUND");
    return structuredClone(job);
  }

  async listProjectAiJobs(
    projectId: string,
    query?: ListAiJobsQuery,
  ): Promise<AiJobList> {
    let items = [...this.jobs.values()];
    if (query?.status) items = items.filter((j) => j.status === query.status);
    if (query?.jobType)
      items = items.filter((j) => j.jobType === query.jobType);
    return {
      projectId,
      items: structuredClone(items),
      nextCursor: null,
    };
  }

  async cancelAiJob(jobId: string): Promise<AiJob> {
    const job = this.jobs.get(jobId);
    if (!job) this.problem(404, "NOT_FOUND");
    if (job.status !== "queued" && job.status !== "running") {
      this.problem(409, "AI_JOB_NOT_CANCELLABLE");
    }
    const updated: AiJob = {
      ...job,
      status: "cancelled",
      updatedAt: new Date().toISOString(),
    };
    this.jobs.set(jobId, updated);
    return structuredClone(updated);
  }

  async applyAiJob(
    jobId: string,
    _body: ApplyAiJobRequest,
    etag: string,
  ): Promise<TaggedAi<AiWorkingCopy>> {
    if (this.archived) this.problem(409, "ARCHIVED");
    if (!etag) this.problem(428, "PRECONDITION_REQUIRED");
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "succeeded" || job.appliedAt !== null) {
      this.problem(409, "AI_JOB_NOT_APPLICABLE");
    }
    const preview = job.resultPayload as unknown as AiVariantTranslationPreview;
    const now = new Date().toISOString();
    this.jobs.set(jobId, { ...job, appliedAt: now, updatedAt: now });
    const nextVersion = `wc-ai-${this.jobSeq++}`;
    return {
      etag: `"${nextVersion}"`,
      value: {
        documentId: job.targetId,
        locale: preview.targetLocale,
        workingCopyVersion: nextVersion,
        approvedRevision: null,
        title: preview.title,
        audience: "Customer",
        body: preview.body,
      },
    };
  }
}
