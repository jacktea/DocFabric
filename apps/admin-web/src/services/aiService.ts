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

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type { FixtureAiService } from "../fixtures/services/aiServiceFixture.ts";
