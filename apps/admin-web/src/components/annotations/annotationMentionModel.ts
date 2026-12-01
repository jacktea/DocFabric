import type {
  ResolvedAnnotationAnchor,
  ResolvedAnnotationState,
} from "@docfabric/kdoc-editor/core";
import type {
  DocumentAnnotationAnchor,
  DocumentAnnotationAnchorContext,
  DocumentAnnotationMentionCandidate,
  DocumentAnnotationMentionSummary,
  DocumentAnnotationThread,
  DocumentAnnotationThreadStatusFilter,
} from "../../services/annotationService.ts";

export const MAX_ANNOTATION_MENTIONS = 20;

export interface ActiveMentionQuery {
  /** Index of the leading `@` character in `text`. */
  start: number;
  /** Cursor index where the query ends. */
  end: number;
  /** Characters typed after `@`. */
  query: string;
}

const MENTION_BOUNDARY_BEFORE =
  /^[\s(\[{\u3000\uff08\u3001\uff0c\u3002\uff1a:;!?]$/;

/**
 * Detects an active `@query` immediately before `cursorPos` inside a plain-text
 * comment input. Returns null if there is no active `@` trigger.
 */
export function detectActiveMentionQuery(
  text: string,
  cursorPos: number,
): ActiveMentionQuery | null {
  const safeCursor = Math.max(0, Math.min(cursorPos, text.length));
  const before = text.slice(0, safeCursor);
  const atIndex = before.lastIndexOf("@");
  if (atIndex === -1) return null;

  if (atIndex > 0) {
    const prevChar = before[atIndex - 1];
    if (!MENTION_BOUNDARY_BEFORE.test(prevChar)) {
      return null;
    }
  }

  const query = before.slice(atIndex + 1);
  if (/[\s\r\n]/.test(query) || query.length > 48) {
    return null;
  }

  return {
    start: atIndex,
    end: safeCursor,
    query,
  };
}

export function candidateMentionHandle(
  candidate: Pick<
    DocumentAnnotationMentionCandidate,
    "displayName" | "username"
  >,
): string {
  const uname = candidate.username?.trim();
  return uname && uname.length > 0 ? uname : candidate.displayName.trim();
}

export function applyMentionCandidate(
  text: string,
  range: { start: number; end: number },
  candidate: DocumentAnnotationMentionCandidate,
): { nextText: string; nextCursorPos: number; token: string } {
  const handle = candidateMentionHandle(candidate);
  const token = `@${handle}`;
  const after = text.slice(range.end);
  const needsTrailingSpace = after.length === 0 || !/^\s/.test(after);
  const inserted = needsTrailingSpace ? `${token} ` : token;
  const nextText = `${text.slice(0, range.start)}${inserted}${after}`;
  return {
    nextText,
    nextCursorPos: range.start + inserted.length,
    token,
  };
}

/**
 * Reconciles selected mention candidates with the current comment body so
 * deleted `@handle` tokens are excluded and the total never exceeds 20.
 */
export function reconcileMentionedUserIds(
  body: string,
  selectedByUserId: ReadonlyMap<string, DocumentAnnotationMentionCandidate>,
): string[] {
  if (!body || selectedByUserId.size === 0) return [];
  const hits: Array<{ userId: string; index: number }> = [];
  for (const [userId, candidate] of selectedByUserId.entries()) {
    const handles = new Set<string>();
    if (candidate.username?.trim())
      handles.add(`@${candidate.username.trim()}`);
    if (candidate.displayName.trim())
      handles.add(`@${candidate.displayName.trim()}`);
    let earliest = Number.POSITIVE_INFINITY;
    for (const token of handles) {
      const idx = body.indexOf(token);
      if (idx !== -1 && idx < earliest) {
        earliest = idx;
      }
    }
    if (Number.isFinite(earliest)) {
      hits.push({ userId, index: earliest });
    }
  }
  hits.sort((a, b) => a.index - b.index);
  return hits.slice(0, MAX_ANNOTATION_MENTIONS).map((h) => h.userId);
}

export interface MentionTextSegment {
  kind: "text" | "mention";
  text: string;
  mention?: DocumentAnnotationMentionSummary;
}

/**
 * Safely splits plain-text comment bodies into text & `@mention` segments using
 * the server-validated `mentions[]` list. Never parses HTML or returns markup.
 */
export function segmentAnnotationCommentBody(
  body: string,
  mentions: readonly DocumentAnnotationMentionSummary[],
): MentionTextSegment[] {
  if (!body) return [];
  if (!mentions || mentions.length === 0) {
    return [{ kind: "text", text: body }];
  }

  const patterns: Array<{
    token: string;
    mention: DocumentAnnotationMentionSummary;
  }> = [];
  for (const mention of mentions) {
    if (mention.username?.trim()) {
      patterns.push({ token: `@${mention.username.trim()}`, mention });
    }
    if (mention.displayName?.trim()) {
      patterns.push({ token: `@${mention.displayName.trim()}`, mention });
    }
  }
  if (patterns.length === 0) {
    return [{ kind: "text", text: body }];
  }
  // Match longer tokens first so `@alice.chen` takes precedence over `@alice`.
  patterns.sort((a, b) => b.token.length - a.token.length);

  const segments: MentionTextSegment[] = [];
  let cursor = 0;
  let plainStart = 0;

  while (cursor < body.length) {
    let matched: {
      token: string;
      mention: DocumentAnnotationMentionSummary;
    } | null = null;
    if (body[cursor] === "@") {
      for (const candidate of patterns) {
        if (body.startsWith(candidate.token, cursor)) {
          const afterIndex = cursor + candidate.token.length;
          const afterChar = body[afterIndex];
          // Ensure token stops at end of string, whitespace, or punctuation.
          if (
            afterChar === undefined ||
            /[\s,.;:!?)\]}\u3000\u3001\u3002\uff0c\uff1a\uff1b\uff09\u3011]/.test(
              afterChar,
            )
          ) {
            matched = candidate;
            break;
          }
        }
      }
    }
    if (matched) {
      if (cursor > plainStart) {
        segments.push({
          kind: "text",
          text: body.slice(plainStart, cursor),
        });
      }
      segments.push({
        kind: "mention",
        text: matched.token,
        mention: matched.mention,
      });
      cursor += matched.token.length;
      plainStart = cursor;
    } else {
      cursor += 1;
    }
  }

  if (plainStart < body.length) {
    segments.push({ kind: "text", text: body.slice(plainStart) });
  }
  return segments;
}

const BLOCK_TYPE_LABELS: Record<string, string> = {
  image: "图片",
  attachment: "附件",
  codeBlock: "代码块",
  table: "表格",
  mathBlock: "公式块",
  mermaidBlock: "图表块",
  embed: "嵌入内容",
  snippetRef: "片段引用",
  documentRef: "文档引用",
  apiRef: "API 引用",
  callout: "提示框",
  divider: "分割线",
  horizontalRule: "分割线",
  paragraph: "段落",
  heading: "标题",
};

export function formatAnnotationAnchorQuote(anchor: DocumentAnnotationAnchor): {
  kindLabel: string;
  quote: string;
} {
  if (anchor.kind === "text_range") {
    return {
      kindLabel: "划词批注",
      quote: anchor.exactText,
    };
  }
  const blockLabel = BLOCK_TYPE_LABELS[anchor.blockType] ?? anchor.blockType;
  return {
    kindLabel: `整块批注 · ${blockLabel}`,
    quote: anchor.excerpt?.trim() || `[${blockLabel}]`,
  };
}

export function formatAnnotationContextLabel(
  context: DocumentAnnotationAnchorContext | null | undefined,
): string | null {
  if (!context) return null;
  if (context.source === "revision") {
    return typeof context.revisionNumber === "number"
      ? `发起于修订 #${context.revisionNumber}`
      : "发起于历史修订";
  }
  return "发起于当前草稿";
}

export function formatAnnotationRelativeTime(
  iso: string,
  nowMs: number = Date.now(),
): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours} 小时前`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays} 天前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}

export interface OrderedAnnotationThreadItem {
  thread: DocumentAnnotationThread;
  resolvedState: ResolvedAnnotationState;
  documentOrder: number;
}

export function orderAndFilterAnnotationThreads(
  threads: readonly DocumentAnnotationThread[],
  resolvedAnchors: readonly ResolvedAnnotationAnchor[],
  filter: DocumentAnnotationThreadStatusFilter,
): {
  anchored: OrderedAnnotationThreadItem[];
  detached: OrderedAnnotationThreadItem[];
  openCount: number;
  resolvedCount: number;
} {
  const openCount = threads.filter((t) => t.status === "open").length;
  const resolvedCount = threads.filter((t) => t.status === "resolved").length;
  const filtered =
    filter === "all" ? threads : threads.filter((t) => t.status === filter);

  const byId = new Map<string, ResolvedAnnotationAnchor>();
  for (const item of resolvedAnchors) {
    byId.set(item.threadId, item);
  }

  const anchored: OrderedAnnotationThreadItem[] = [];
  const detached: OrderedAnnotationThreadItem[] = [];

  for (const thread of filtered) {
    const resolved = byId.get(thread.threadId);
    if (resolved && resolved.resolvedState === "anchored") {
      anchored.push({
        thread,
        resolvedState: "anchored",
        documentOrder: resolved.documentOrder,
      });
    } else {
      detached.push({
        thread,
        resolvedState: "detached",
        documentOrder: Number.POSITIVE_INFINITY,
      });
    }
  }

  anchored.sort((a, b) => a.documentOrder - b.documentOrder);
  detached.sort((a, b) =>
    b.thread.lastActivityAt.localeCompare(a.thread.lastActivityAt),
  );

  return { anchored, detached, openCount, resolvedCount };
}
