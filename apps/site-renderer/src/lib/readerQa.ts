// P9-T009 reader Grounded RAG Q&A helpers (ADR-059 §D7, spec §5.3 & §6).
//
// Browser-safe pure logic shared by the right-hand Q&A drawer and node --test:
// mount-scoped sessionStorage persistence (last 5 turns), SSE frame parsing
// (`delta` / `citations` / `done` / `error`), same-origin citation links with
// `#blockId`, and 401/403/429/503 error mapping. Zero Node built-ins.
import { withMountPrefix } from "./mountPrefix.ts";
import { isSiteInternalRoute } from "./quickSearch.ts";
import { readerMessages } from "./readerI18n.ts";

export const READER_QA_MAX_ROUNDS = 5;
export const READER_QA_MAX_QUERY_CHARS = 1000;

export interface ReaderQaHistoryTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ReaderQaCitation {
  index: number;
  kind: "document" | "faq" | "api_contract";
  id: string;
  title: string;
  headingPath: string[];
  blockId?: string | null;
  route?: string | null;
  snippet: string;
}

export type ReaderQaFinishReason =
  "stop" | "length" | "cancelled" | "grounded_refusal";

export interface ReaderQaErrorInfo {
  status?: number;
  code?: string;
  message: string;
  retryAfterSeconds?: number;
}

export interface ReaderQaMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations?: ReaderQaCitation[];
  finishReason?: ReaderQaFinishReason;
  error?: ReaderQaErrorInfo;
  feedback?: "helpful" | "not_helpful" | null;
}

export interface ReaderQaConfig {
  /** Mount-prefixed same-origin SSE gateway, e.g. `/s/docs/_gateway/ai/ask`. */
  askEndpoint: string;
  /** Mount-prefixed same-origin feedback gateway, e.g. `/s/docs/_gateway/analytics`. */
  feedbackEndpoint: string;
  mountPrefix: string;
  locale: string;
  /** Storage scope (`mountPrefix || "/"`) keeping multi-site conversations isolated. */
  scope: string;
}

export interface ReaderQaStreamHandlers {
  onDelta: (text: string) => void;
  onCitations: (citations: ReaderQaCitation[]) => void;
  onDone: (finishReason: ReaderQaFinishReason) => void;
  onError: (error: ReaderQaErrorInfo) => void;
}

export function readerQaStorageKey(scope: string): string {
  return `docfabric:reader:qa:v1:${scope || "/"}`;
}

export function trimQaMessages(
  messages: readonly ReaderQaMessage[],
  maxRounds: number = READER_QA_MAX_ROUNDS,
): ReaderQaMessage[] {
  const maxMessages = Math.max(1, maxRounds) * 2;
  const cleaned = messages.filter(
    (item) =>
      item &&
      (item.role === "user" || item.role === "assistant") &&
      typeof item.id === "string" &&
      typeof item.content === "string",
  );
  if (cleaned.length <= maxMessages) return [...cleaned];
  return cleaned.slice(cleaned.length - maxMessages);
}

export function loadQaSession(
  storage: Pick<Storage, "getItem"> | null | undefined,
  scope: string,
): ReaderQaMessage[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(readerQaStorageKey(scope));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return trimQaMessages(parsed as ReaderQaMessage[]);
  } catch {
    return [];
  }
}

export function saveQaSession(
  storage: Pick<Storage, "setItem" | "removeItem"> | null | undefined,
  scope: string,
  messages: readonly ReaderQaMessage[],
): void {
  if (!storage) return;
  try {
    const trimmed = trimQaMessages(messages);
    if (trimmed.length === 0) {
      storage.removeItem(readerQaStorageKey(scope));
    } else {
      storage.setItem(readerQaStorageKey(scope), JSON.stringify(trimmed));
    }
  } catch {
    // Storage may be full or disabled in private browsing.
  }
}

export function clearQaSession(
  storage: Pick<Storage, "removeItem"> | null | undefined,
  scope: string,
): void {
  if (!storage) return;
  try {
    storage.removeItem(readerQaStorageKey(scope));
  } catch {
    // Ignore storage errors.
  }
}

/** Build bounded `history[]` for `POST /_gateway/ai/ask` from completed turns. */
export function buildAskHistory(
  messages: readonly ReaderQaMessage[],
  maxRounds: number = READER_QA_MAX_ROUNDS,
): ReaderQaHistoryTurn[] {
  const turns: ReaderQaHistoryTurn[] = [];
  for (const msg of messages) {
    if (msg.error) continue;
    const text = msg.content.trim();
    if (!text) continue;
    turns.push({ role: msg.role, content: text });
  }
  const maxMessages = Math.max(1, maxRounds) * 2;
  return turns.length > maxMessages ? turns.slice(-maxMessages) : turns;
}

const VALID_BLOCK_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** Resolve a safe Site-internal citation href carrying `#blockId` when present. */
export function citationHref(
  mountPrefix: string,
  citation: Pick<ReaderQaCitation, "route" | "blockId">,
): string | null {
  if (!isSiteInternalRoute(citation.route)) return null;
  let route = citation.route;
  if (
    typeof citation.blockId === "string" &&
    VALID_BLOCK_ID.test(citation.blockId) &&
    !route.includes("#")
  ) {
    route = `${route}#${citation.blockId}`;
  }
  return withMountPrefix(mountPrefix, route);
}

export function citationKindLabel(
  kind: ReaderQaCitation["kind"],
  locale?: string | null,
): string {
  if (kind === "faq") return "FAQ";
  if (kind === "api_contract") return "API";
  return readerMessages(locale).qa.kindDocument;
}

export function parseRetryAfterSeconds(
  value: string | null | undefined,
): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export function describeReaderQaHttpError(
  status: number,
  code?: string,
  retryAfterSeconds?: number,
  locale?: string | null,
): ReaderQaErrorInfo {
  const t = readerMessages(locale).qa;
  if (status === 401 || code === "UNAUTHENTICATED") {
    return {
      status: 401,
      code: "UNAUTHENTICATED",
      message: t.loginRequired,
    };
  }
  if (code === "AI_FEATURE_DISABLED") {
    return {
      status: 403,
      code,
      message: t.featureDisabled,
    };
  }
  if (status === 403 || code === "FORBIDDEN") {
    return {
      status: 403,
      code: "FORBIDDEN",
      message: t.forbidden,
    };
  }
  if (status === 429 || code === "AI_RATE_LIMITED") {
    return {
      status: 429,
      code: "AI_RATE_LIMITED",
      retryAfterSeconds,
      message: t.rateLimited(retryAfterSeconds),
    };
  }
  if (status === 422 || code === "VALIDATION_FAILED") {
    return {
      status: 422,
      code: "VALIDATION_FAILED",
      message: t.invalidQuery(READER_QA_MAX_QUERY_CHARS),
    };
  }
  return {
    status: status || 503,
    code: code || "AI_UNAVAILABLE",
    message: t.unavailable,
  };
}

function normalizeCitations(raw: unknown): ReaderQaCitation[] {
  if (!Array.isArray(raw)) return [];
  const out: ReaderQaCitation[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const kind =
      record.kind === "faq" || record.kind === "api_contract"
        ? record.kind
        : "document";
    const id = typeof record.id === "string" ? record.id : "";
    const title = typeof record.title === "string" ? record.title.trim() : "";
    if (!id || !title) continue;
    const headingPath = Array.isArray(record.headingPath)
      ? record.headingPath.filter(
          (seg): seg is string => typeof seg === "string" && seg.trim() !== "",
        )
      : [];
    const blockId =
      typeof record.blockId === "string" && VALID_BLOCK_ID.test(record.blockId)
        ? record.blockId
        : null;
    const route = isSiteInternalRoute(record.route) ? record.route : null;
    const snippet =
      typeof record.snippet === "string" ? record.snippet.trim() : "";
    out.push({
      index:
        typeof record.index === "number" && Number.isInteger(record.index)
          ? record.index
          : out.length + 1,
      kind,
      id,
      title,
      headingPath,
      blockId,
      route,
      snippet,
    });
  }
  return out;
}

export async function parseReaderQaSseStream(
  body: ReadableStream<Uint8Array>,
  handlers: ReaderQaStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let doneReceived = false;
  let errorReceived = false;

  const dispatchChunk = (rawChunk: string) => {
    const trimmed = rawChunk.trim();
    if (!trimmed) return;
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
    if (dataLines.length === 0) return;
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
    } catch {
      return;
    }

    if (eventName === "delta") {
      if (typeof payload.text === "string" && payload.text.length > 0) {
        handlers.onDelta(payload.text);
      }
      return;
    }

    if (eventName === "citations") {
      handlers.onCitations(normalizeCitations(payload.citations));
      return;
    }

    if (eventName === "done") {
      doneReceived = true;
      const reason = payload.finishReason;
      const finishReason: ReaderQaFinishReason =
        reason === "grounded_refusal" ||
        reason === "length" ||
        reason === "cancelled"
          ? reason
          : "stop";
      handlers.onDone(finishReason);
      return;
    }

    if (eventName === "error") {
      errorReceived = true;
      const status = typeof payload.status === "number" ? payload.status : 503;
      const code =
        typeof payload.code === "string" ? payload.code : "AI_UNAVAILABLE";
      const mapped = describeReaderQaHttpError(status, code);
      if (typeof payload.message === "string" && payload.message.trim()) {
        mapped.message = payload.message.trim();
      }
      handlers.onError(mapped);
    }
  };

  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let sep = buffer.indexOf("\n\n");
      while (sep !== -1) {
        const chunk = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        dispatchChunk(chunk);
        sep = buffer.indexOf("\n\n");
      }
    }
    buffer += decoder.decode().replace(/\r\n/g, "\n");
    if (!signal?.aborted && buffer.trim()) {
      dispatchChunk(buffer);
    }
  } catch (err) {
    if (signal?.aborted) return;
    throw err;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors.
    }
  }

  if (!signal?.aborted && !doneReceived && !errorReceived) {
    handlers.onDone("stop");
  }
}
