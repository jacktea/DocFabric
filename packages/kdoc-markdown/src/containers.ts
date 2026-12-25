// 共享容器块语法（callout / details / tabs / steps）与 underline 降级。
//
// 读者端 Markdown（`copy as Markdown`、`/llms.txt`、单页 `.md`）是受保护
// 的对外语义；本模块以它为准，编辑器源码 Diff 复用同一实现，使五个构造
// 在两个包中逐字节一致。源码 Diff 仍可在返回值后追加自己的 `<!-- ... -->`
// 元数据注释，但不改变正文语法。

import {
  calloutAlertTag,
  indentContinuationLines,
  prefixLines,
} from "./primitives.ts";

export interface MarkdownContainerOptions {
  /**
   * 可选的块元数据后缀（源码 Diff 的 `<!-- id=... -->`）。
   * 行首多余空白会被裁掉，保证以独立行追加。
   */
  suffix?: string;
}

function appendSuffix(out: string, suffix: string | undefined): string {
  return suffix ? `${out}\n${suffix.trimStart()}` : out;
}

export interface CalloutMarkdownInput extends MarkdownContainerOptions {
  /** Contract kind (`info`/`tip`/`warning`/`danger`) or unknown. */
  kind: unknown;
  /** Already-serialized inner Markdown. */
  body: string;
  /** Whether the first child block is a paragraph (affects the blank `>` line). */
  firstBlockIsParagraph: boolean;
}

/** GFM Alert blockquote: `> [!WARNING]` plus the quoted body. */
export function serializeCalloutMarkdown(input: CalloutMarkdownInput): string {
  const header = `> [!${calloutAlertTag(input.kind)}]`;
  let out: string;
  if (!input.body) {
    out = header;
  } else if (!input.firstBlockIsParagraph) {
    out = `${header}\n>\n${prefixLines(input.body, "> ")}`;
  } else {
    out = `${header}\n${prefixLines(input.body, "> ")}`;
  }
  return appendSuffix(out, input.suffix);
}

export interface DetailsMarkdownInput extends MarkdownContainerOptions {
  /** Author summary; blank falls back to the surface label. */
  summary?: unknown;
  /** Localized fallback (zh: 详情; en: Details). */
  fallbackSummary: string;
  /** Already-serialized inner Markdown. */
  body: string;
}

/** Static expansion: `> **summary**` followed by a quoted body. */
export function serializeDetailsMarkdown(input: DetailsMarkdownInput): string {
  const summary =
    typeof input.summary === "string" && input.summary.trim()
      ? input.summary.trim()
      : input.fallbackSummary;
  const header = `> **${summary}**`;
  const out = input.body
    ? `${header}\n>\n${prefixLines(input.body, "> ")}`
    : header;
  return appendSuffix(out, input.suffix);
}

export interface TabMarkdownSection {
  /** Raw tab label; blank falls back to `Tab`. */
  label: unknown;
  /** Already-serialized tab body. */
  body: string;
}

export interface TabsMarkdownInput extends MarkdownContainerOptions {
  tabs: readonly TabMarkdownSection[];
}

/** Static expansion: each tab becomes a `#### label` section. */
export function serializeTabsMarkdown(input: TabsMarkdownInput): string {
  const sections = input.tabs.map((tab) => {
    const label =
      typeof tab.label === "string" && tab.label.trim()
        ? tab.label.trim()
        : "Tab";
    const heading = `#### ${label}`;
    return tab.body ? `${heading}\n\n${tab.body}` : heading;
  });
  const out = sections.join("\n\n");
  return appendSuffix(out, input.suffix);
}

export interface StepsMarkdownInput extends MarkdownContainerOptions {
  /** Already-serialized step bodies, in order. */
  steps: readonly string[];
}

/** Static expansion: numbered list items separated by blank lines. */
export function serializeStepsMarkdown(input: StepsMarkdownInput): string {
  const items = input.steps.map((body, idx) => {
    const marker = `${idx + 1}. `;
    return indentContinuationLines(body, marker, " ".repeat(marker.length));
  });
  const out = items.join("\n\n");
  return appendSuffix(out, input.suffix);
}

export interface SectionMarkdownInput extends MarkdownContainerOptions {
  /** Already-serialized inner Markdown. */
  body: string;
}

/** Transparent expansion of a top-level section container. */
export function serializeSectionMarkdown(input: SectionMarkdownInput): string {
  if (!input.body) {
    return input.suffix ? input.suffix.trimStart() : "";
  }
  return appendSuffix(input.body, input.suffix);
}

export interface DocumentIncludeMarkdownInput extends MarkdownContainerOptions {
  /** Target document id used in the reference placeholder when unresolved. */
  documentId: string;
  /** Optional target block/section id. */
  blockId?: string;
  /** Optional pinned revision number; omitted means live latest. */
  revision?: number;
  /** Already-serialized resolved Markdown body, when available. */
  body?: string;
  /** Localized fallback label when unresolved and no placeholder override is given. */
  fallbackLabel?: string;
  /** Neutral placeholder text when unavailable/forbidden/cycle/max_depth. */
  placeholder?: string;
}

/**
 * Transparently expands resolved included Markdown; otherwise outputs a
 * standard reference placeholder (or neutral placeholder when unavailable).
 */
export function serializeDocumentIncludeMarkdown(
  input: DocumentIncludeMarkdownInput,
): string {
  let out: string;
  if (typeof input.body === "string" && input.body.length > 0) {
    out = input.body;
  } else if (input.placeholder && input.placeholder.trim()) {
    out = `> [${input.placeholder.trim()}]`;
  } else {
    const label = input.fallbackLabel?.trim() || "文档展开";
    const base =
      input.revision !== undefined
        ? `${input.documentId}@${input.revision}`
        : input.documentId;
    const ref = input.blockId ? `${base}#${input.blockId}` : base;
    out = `> [${label}: ${ref}]`;
  }
  return appendSuffix(out, input.suffix);
}
