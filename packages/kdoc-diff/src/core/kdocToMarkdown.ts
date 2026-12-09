// 规范 KDoc → Markdown 确定性序列化与 Git 源码 Diff 生成器。
// 覆盖全部 19 类 KDoc 顶层块与全部 inline marks，纯 TS 无 DOM / 宿主依赖。
import type { JSONContent } from "./types.ts";
import {
  CALLOUT_LABELS,
  EMBED_PROVIDER_LABELS,
  calloutLabels,
} from "@docfabric/kdoc-renderer";
import { inlineTextDiff, type InlineDiffSpan } from "./diff.ts";

export interface KdocToMarkdownOptions {
  /** 是否在块注释中附带稳定块 ID（默认 false，保持源码可读）。 */
  includeBlockIds?: boolean;
  /** 可选文档语言；提供时用于渲染 Callout 等块级内置标题（缺省沿用中文）。 */
  locale?: string;
}

export interface KdocSourceDiffOptions extends KdocToMarkdownOptions {
  /** 每个变更区上下保留的未变更代码行数，默认 3（Git 标准上下文）。 */
  contextLines?: number;
  /** 是否折叠长段未变更源码行，默认 true。 */
  collapseUnchanged?: boolean;
}

export interface KdocSourceDiffLine {
  kind: "unchanged" | "removed" | "added";
  oldLineNumber: number | null;
  newLineNumber: number | null;
  text: string;
  inlineSpans?: InlineDiffSpan[];
}

export interface KdocSourceDiffCollapsedGroup {
  kind: "collapsed";
  id: string;
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: KdocSourceDiffLine[];
}

export type KdocSourceDiffSegment =
  { kind: "line"; line: KdocSourceDiffLine } | KdocSourceDiffCollapsedGroup;

export interface KdocSourceDiffResult {
  leftMarkdown: string;
  rightMarkdown: string;
  lines: KdocSourceDiffLine[];
  segments: KdocSourceDiffSegment[];
  stats: {
    added: number;
    removed: number;
    unchanged: number;
    collapsed: number;
  };
  truncated: boolean;
}

interface NormalizedMark {
  type: string;
  key: string;
  attrs: Record<string, unknown>;
}

const MARK_ORDER: Record<string, number> = {
  code: 1,
  bold: 2,
  strong: 2,
  italic: 3,
  em: 3,
  strike: 4,
  underline: 5,
  highlight: 6,
  textStyle: 7,
  link: 8,
  documentLink: 9,
};

function stableAttrsString(attrs: Record<string, unknown> | undefined): string {
  if (!attrs) return "";
  const entries = Object.entries(attrs)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (entries.length === 0) return "";
  return entries.map(([k, v]) => `${k}=${String(v)}`).join(",");
}

function normalizeMarks(
  marks: JSONContent["marks"] | undefined,
): NormalizedMark[] {
  if (!Array.isArray(marks) || marks.length === 0) return [];
  const normalized: NormalizedMark[] = marks
    .filter((m): m is NonNullable<typeof m> => Boolean(m && m.type))
    .map((mark) => {
      const attrs = (mark.attrs ?? {}) as Record<string, unknown>;
      const type =
        mark.type === "strong"
          ? "bold"
          : mark.type === "em"
            ? "italic"
            : mark.type;
      return {
        type,
        attrs,
        key: `${type}:${stableAttrsString(attrs)}`,
      };
    });
  normalized.sort((a, b) => {
    const orderDiff = (MARK_ORDER[a.type] ?? 99) - (MARK_ORDER[b.type] ?? 99);
    if (orderDiff !== 0) return orderDiff;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  // Deduplicate identical normalized marks while keeping deterministic order.
  const deduped: NormalizedMark[] = [];
  for (const mark of normalized) {
    if (!deduped.some((existing) => existing.key === mark.key)) {
      deduped.push(mark);
    }
  }
  return deduped;
}

function wrapInlineCode(text: string): string {
  let maxRun = 0;
  let current = 0;
  for (const ch of text) {
    if (ch === "`") {
      current += 1;
      if (current > maxRun) maxRun = current;
    } else {
      current = 0;
    }
  }
  const fence = "`".repeat(maxRun + 1);
  const needsPadding = maxRun > 0 || text.startsWith("`") || text.endsWith("`");
  return needsPadding ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

function applyMark(text: string, mark: NormalizedMark): string {
  const attrs = mark.attrs;
  switch (mark.type) {
    case "code":
      return wrapInlineCode(text);
    case "bold":
      return `**${text}**`;
    case "italic":
      return `*${text}*`;
    case "strike":
      return `~~${text}~~`;
    case "underline":
      return `<u>${text}</u>`;
    case "highlight": {
      const parts: string[] = [];
      if (typeof attrs.color === "string" && attrs.color) {
        parts.push(`color=${attrs.color}`);
      }
      if (typeof attrs.opacity === "number" && attrs.opacity !== 100) {
        parts.push(`opacity=${attrs.opacity}`);
      }
      return parts.length > 0
        ? `==${text}=={${parts.join(",")}}`
        : `==${text}==`;
    }
    case "textStyle": {
      const parts: string[] = [];
      if (typeof attrs.color === "string" && attrs.color) {
        parts.push(`color=${attrs.color}`);
      }
      if (typeof attrs.fontSize === "number") {
        parts.push(`fontSize=${attrs.fontSize}px`);
      }
      return parts.length > 0 ? `[${text}]{${parts.join(",")}}` : text;
    }
    case "link": {
      const href = typeof attrs.href === "string" ? attrs.href : "";
      const escapedLabel = text.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
      return `[${escapedLabel}](${href})`;
    }
    case "documentLink": {
      const docId =
        typeof attrs.documentId === "string" ? attrs.documentId : "";
      const blkId =
        typeof attrs.blockId === "string" && attrs.blockId
          ? `#${attrs.blockId}`
          : "";
      const escapedLabel = text.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
      return `[${escapedLabel}](kdoc://doc/${docId}${blkId})`;
    }
    default:
      return text;
  }
}

function serializeInline(
  nodes: readonly JSONContent[] | undefined,
  options: { inTableCell?: boolean } = {},
): string {
  if (!nodes || nodes.length === 0) return "";
  // Merge adjacent text runs with identical canonical marks for deterministic clean output.
  type Run =
    | { kind: "text"; text: string; marks: NormalizedMark[]; markKey: string }
    | { kind: "hardBreak" }
    | { kind: "mention"; userId: string }
    | { kind: "inlineMath"; latex: string };

  const runs: Run[] = [];
  for (const child of nodes) {
    if (child.type === "hardBreak") {
      runs.push({ kind: "hardBreak" });
      continue;
    }
    if (child.type === "mention") {
      const userId =
        typeof child.attrs?.userId === "string" ? child.attrs.userId : "";
      runs.push({ kind: "mention", userId });
      continue;
    }
    if (child.type === "inlineMath") {
      const latex =
        typeof child.attrs?.latex === "string" ? child.attrs.latex : "";
      runs.push({ kind: "inlineMath", latex });
      continue;
    }
    const text = typeof child.text === "string" ? child.text : "";
    if (!text) continue;
    const marks = normalizeMarks(child.marks);
    const markKey = marks.map((m) => m.key).join("|");
    const prev = runs[runs.length - 1];
    if (prev && prev.kind === "text" && prev.markKey === markKey) {
      prev.text += text;
    } else {
      runs.push({ kind: "text", text, marks, markKey });
    }
  }

  return runs
    .map((run) => {
      if (run.kind === "hardBreak") {
        return options.inTableCell ? "<br>" : "  \n";
      }
      if (run.kind === "mention") {
        return `@${run.userId}`;
      }
      if (run.kind === "inlineMath") {
        return `$${run.latex}$`;
      }
      let out = run.text;
      if (options.inTableCell) {
        out = out.replace(/\|/g, "\\|");
      }
      for (const mark of run.marks) {
        out = applyMark(out, mark);
      }
      return out;
    })
    .join("");
}

function getBlockId(node: JSONContent): string | null {
  const raw = node.attrs?.id ?? (node as { id?: unknown }).id;
  return typeof raw === "string" && raw ? raw : null;
}

function formatBlockMetaSuffix(
  node: JSONContent,
  options: KdocToMarkdownOptions,
  extraMeta: string[] = [],
): string {
  const parts: string[] = [...extraMeta];
  if (options.includeBlockIds) {
    const id = getBlockId(node);
    if (id) parts.push(`id=${id}`);
  }
  return parts.length > 0 ? ` <!-- ${parts.join(" ")} -->` : "";
}

function typographyMeta(attrs: Record<string, unknown> | undefined): string[] {
  if (!attrs) return [];
  const meta: string[] = [];
  if (typeof attrs.align === "string" && attrs.align !== "left") {
    meta.push(`align=${attrs.align}`);
  }
  if (typeof attrs.indent === "number" && attrs.indent >= 1) {
    meta.push(`indent=${attrs.indent}`);
  }
  return meta;
}

function codeFenceFor(text: string): string {
  let maxRun = 2;
  const matches = text.match(/`+/g);
  if (matches) {
    for (const run of matches) {
      if (run.length > maxRun) maxRun = run.length;
    }
  }
  return "`".repeat(maxRun + 1);
}

function prefixLines(text: string, prefix: string): string {
  return text
    .split("\n")
    .map((line) => (line === "" ? prefix.trimEnd() : `${prefix}${line}`))
    .join("\n");
}

function indentContinuationLines(
  text: string,
  firstPrefix: string,
  contIndent: string,
): string {
  const lines = text.split("\n");
  return lines
    .map((line, index) => {
      if (index === 0) return `${firstPrefix}${line}`;
      return line === "" ? "" : `${contIndent}${line}`;
    })
    .join("\n");
}

function serializeListItemChildren(
  children: readonly JSONContent[] | undefined,
  options: KdocToMarkdownOptions,
): string {
  if (!children || children.length === 0) return "";
  return children
    .map((child) => kdocNodeToMarkdown(child, options))
    .join("\n\n");
}

function borderMetaTokens(
  attrs: Record<string, unknown> | undefined,
  prefix = "border",
): string[] {
  if (!attrs) return [];
  const tokens: string[] = [];
  if (typeof attrs.borderStyle === "string" && attrs.borderStyle) {
    tokens.push(`${prefix}Style=${attrs.borderStyle}`);
  }
  if (typeof attrs.borderWidth === "number") {
    tokens.push(`${prefix}Width=${attrs.borderWidth}px`);
  }
  if (typeof attrs.borderColor === "string" && attrs.borderColor) {
    tokens.push(`${prefix}Color=${attrs.borderColor}`);
  }
  if (typeof attrs.borderOpacity === "number" && attrs.borderOpacity !== 100) {
    tokens.push(`${prefix}Opacity=${attrs.borderOpacity}`);
  }
  return tokens;
}

function serializeTableCell(
  cell: JSONContent,
  options: KdocToMarkdownOptions,
): { text: string; meta: string[] } {
  const content = cell.content ?? [];
  const parts: string[] = [];
  for (const child of content) {
    if (child.type === "paragraph" || child.type === "heading") {
      parts.push(serializeInline(child.content, { inTableCell: true }));
    } else {
      const md = kdocNodeToMarkdown(child, options)
        .replace(/\n+/g, "<br>")
        .replace(/\|/g, "\\|");
      parts.push(md);
    }
  }
  const attrs = (cell.attrs ?? {}) as Record<string, unknown>;
  const meta: string[] = [];
  if (typeof attrs.colspan === "number" && attrs.colspan > 1) {
    meta.push(`colspan=${attrs.colspan}`);
  }
  if (typeof attrs.rowspan === "number" && attrs.rowspan > 1) {
    meta.push(`rowspan=${attrs.rowspan}`);
  }
  if (Array.isArray(attrs.colwidth) && attrs.colwidth.length > 0) {
    meta.push(`colwidth=${attrs.colwidth.join(",")}`);
  }
  if (typeof attrs.backgroundColor === "string" && attrs.backgroundColor) {
    meta.push(`bg=${attrs.backgroundColor}`);
  }
  if (
    typeof attrs.backgroundOpacity === "number" &&
    attrs.backgroundOpacity !== 100
  ) {
    meta.push(`bgOpacity=${attrs.backgroundOpacity}`);
  }
  meta.push(...borderMetaTokens(attrs));
  const text = parts.join("<br>").trim();
  return { text, meta };
}

function serializeTable(
  node: JSONContent,
  options: KdocToMarkdownOptions,
): string {
  const rows = node.content ?? [];
  if (rows.length === 0) {
    return `| |\n| --- |${formatBlockMetaSuffix(node, options)}`;
  }
  const serializedRows = rows.map((row) =>
    (row.content ?? []).map((cell) => serializeTableCell(cell, options)),
  );
  const maxCols = Math.max(1, ...serializedRows.map((cells) => cells.length));
  const padRow = (cells: { text: string; meta: string[] }[]) => {
    const out: string[] = [];
    for (let c = 0; c < maxCols; c += 1) {
      out.push(cells[c]?.text ?? "");
    }
    return `| ${out.join(" | ")} |`;
  };
  const headerLine = padRow(serializedRows[0] ?? []);
  const sepLine = `| ${Array.from({ length: maxCols }, () => "---").join(" | ")} |`;
  const bodyLines = serializedRows.slice(1).map(padRow);

  const cellMetaNotes: string[] = [];
  serializedRows.forEach((cells, rIdx) => {
    cells.forEach((cell, cIdx) => {
      if (cell.meta.length > 0) {
        cellMetaNotes.push(`r${rIdx + 1}c${cIdx + 1}(${cell.meta.join(",")})`);
      }
    });
  });
  const tableAttrs = (node.attrs ?? {}) as Record<string, unknown>;
  const extraMeta = [
    ...borderMetaTokens(tableAttrs, "frameBorder"),
    ...(cellMetaNotes.length > 0 ? [`cells=${cellMetaNotes.join(";")}`] : []),
  ];
  const suffix = formatBlockMetaSuffix(node, options, extraMeta);
  const lines = [headerLine, sepLine, ...bodyLines];
  if (suffix) {
    lines.push(suffix.trimStart());
  }
  return lines.join("\n");
}

/** 将单个 KDoc/Tiptap 块级节点确定性序列化为规范 Markdown。 */
export function kdocNodeToMarkdown(
  node: JSONContent,
  options: KdocToMarkdownOptions = {},
): string {
  const attrs = (node.attrs ?? {}) as Record<string, unknown>;

  switch (node.type) {
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(attrs.level) || 2));
      const text = serializeInline(node.content);
      const meta = [...typographyMeta(attrs)];
      if (attrs.numbering === true) {
        meta.push(
          typeof attrs.numberingStart === "number" &&
            Number.isSafeInteger(attrs.numberingStart) &&
            attrs.numberingStart >= 1
            ? `numbering=true,start=${attrs.numberingStart}`
            : "numbering=true",
        );
      }
      const suffix = formatBlockMetaSuffix(node, options, meta);
      return `${"#".repeat(level)} ${text}${suffix}`;
    }

    case "paragraph": {
      const text = serializeInline(node.content);
      const suffix = formatBlockMetaSuffix(
        node,
        options,
        typographyMeta(attrs),
      );
      return `${text}${suffix}`;
    }

    case "blockquote": {
      const inner = kdocBlocksToMarkdown(node.content ?? [], options);
      const body = inner ? prefixLines(inner, "> ") : ">";
      const suffix = formatBlockMetaSuffix(node, options);
      return suffix ? `${body}\n${suffix.trimStart()}` : body;
    }

    case "codeBlock": {
      const language = typeof attrs.language === "string" ? attrs.language : "";
      const code = (node.content ?? [])
        .map((child) => (typeof child.text === "string" ? child.text : ""))
        .join("\n");
      const fence = codeFenceFor(code);
      const suffix = formatBlockMetaSuffix(node, options);
      const block = `${fence}${language}\n${code}\n${fence}`;
      return suffix ? `${block}\n${suffix.trimStart()}` : block;
    }

    case "horizontalRule":
    case "divider": {
      const suffix = formatBlockMetaSuffix(node, options);
      return `---${suffix}`;
    }

    case "bulletList": {
      const items = node.content ?? [];
      const lines = items.map((item) => {
        const body = serializeListItemChildren(item.content, options);
        return indentContinuationLines(body, "- ", "  ");
      });
      const suffix = formatBlockMetaSuffix(node, options);
      return suffix
        ? `${lines.join("\n")}\n${suffix.trimStart()}`
        : lines.join("\n");
    }

    case "orderedList": {
      const start =
        typeof attrs.start === "number" &&
        Number.isInteger(attrs.start) &&
        attrs.start >= 1
          ? attrs.start
          : 1;
      const items = node.content ?? [];
      const lines = items.map((item, idx) => {
        const marker = `${start + idx}. `;
        const contIndent = " ".repeat(marker.length);
        const body = serializeListItemChildren(item.content, options);
        return indentContinuationLines(body, marker, contIndent);
      });
      const suffix = formatBlockMetaSuffix(node, options);
      return suffix
        ? `${lines.join("\n")}\n${suffix.trimStart()}`
        : lines.join("\n");
    }

    case "taskList": {
      const items = node.content ?? [];
      const lines = items.map((item) => {
        const checked = item.attrs?.checked === true;
        const marker = checked ? "- [x] " : "- [ ] ";
        const body = serializeListItemChildren(item.content, options);
        return indentContinuationLines(body, marker, "  ");
      });
      const suffix = formatBlockMetaSuffix(node, options);
      return suffix
        ? `${lines.join("\n")}\n${suffix.trimStart()}`
        : lines.join("\n");
    }

    case "image": {
      const assetId = typeof attrs.assetId === "string" ? attrs.assetId : "";
      const src = typeof attrs.src === "string" ? attrs.src : "";
      const hasAlt = typeof attrs.altText === "string";
      const alt = hasAlt ? (attrs.altText as string) : "";
      const escapedAlt = alt.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
      const meta: string[] = [];
      if (!hasAlt) {
        meta.push("alt=default");
      } else if (alt === "") {
        meta.push("alt=empty");
      }
      if (typeof attrs.width === "number") meta.push(`width=${attrs.width}px`);
      if (typeof attrs.height === "number")
        meta.push(`height=${attrs.height}px`);
      if (typeof attrs.align === "string" && attrs.align !== "left") {
        meta.push(`align=${attrs.align}`);
      }
      const suffix = formatBlockMetaSuffix(node, options, meta);
      const target = assetId ? `kdoc://asset/${assetId}` : src;
      return `![${escapedAlt}](${target})${suffix}`;
    }

    case "attachment": {
      const assetId = typeof attrs.assetId === "string" ? attrs.assetId : "";
      const suffix = formatBlockMetaSuffix(node, options);
      return `[附件](kdoc://attachment/${assetId})${suffix}`;
    }

    case "table":
      return serializeTable(node, options);

    case "callout": {
      const kind =
        typeof attrs.kind === "string" && CALLOUT_LABELS[attrs.kind]
          ? attrs.kind
          : "info";
      const labels = options.locale
        ? calloutLabels(options.locale)
        : CALLOUT_LABELS;
      const label = labels[kind] ?? CALLOUT_LABELS[kind] ?? kind;
      const inner = kdocBlocksToMarkdown(node.content ?? [], options);
      const header = `> [!${kind.toUpperCase()}] ${label}`;
      const body = inner ? `${header}\n${prefixLines(inner, "> ")}` : header;
      const suffix = formatBlockMetaSuffix(node, options);
      return suffix ? `${body}\n${suffix.trimStart()}` : body;
    }

    case "steps": {
      const steps = node.content ?? [];
      const lines = steps.map((step, idx) => {
        const marker = `${idx + 1}. `;
        const contIndent = " ".repeat(marker.length);
        const body = serializeListItemChildren(step.content, options);
        return indentContinuationLines(body, marker, contIndent);
      });
      const suffix = formatBlockMetaSuffix(node, options);
      const inner = lines.join("\n");
      return `:::steps${suffix}\n${inner}\n:::`;
    }

    case "tabs": {
      const tabs = node.content ?? [];
      const sections = tabs.map((tab) => {
        const label =
          typeof tab.attrs?.label === "string" ? tab.attrs.label : "Tab";
        const body = kdocBlocksToMarkdown(tab.content ?? [], options);
        return body ? `=== ${label}\n${body}` : `=== ${label}`;
      });
      const suffix = formatBlockMetaSuffix(node, options);
      return `:::tabs${suffix}\n${sections.join("\n\n")}\n:::`;
    }

    case "columns": {
      const rawGap =
        typeof attrs.gap === "number" &&
        Number.isInteger(attrs.gap) &&
        attrs.gap >= 0 &&
        attrs.gap <= 64
          ? `{gap=${attrs.gap}}`
          : "";
      const cols = (node.content ?? []).map((col) =>
        kdocNodeToMarkdown(col, options),
      );
      const suffix = formatBlockMetaSuffix(node, options);
      return cols.length > 0
        ? `:::columns${rawGap}${suffix}\n${cols.join("\n\n")}\n:::`
        : `:::columns${rawGap}${suffix}\n:::`;
    }

    case "column": {
      const rawWidth =
        typeof attrs.width === "number" &&
        Number.isInteger(attrs.width) &&
        attrs.width >= 10 &&
        attrs.width <= 90
          ? `{width=${attrs.width}}`
          : "";
      const body = kdocBlocksToMarkdown(node.content ?? [], options);
      const suffix = formatBlockMetaSuffix(node, options);
      return body
        ? `:::column${rawWidth}${suffix}\n${body}\n:::`
        : `:::column${rawWidth}${suffix}\n:::`;
    }

    case "details": {
      const summary =
        typeof attrs.summary === "string" ? attrs.summary : "详情";
      const escapedSummary = summary
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      const body = kdocBlocksToMarkdown(node.content ?? [], options);
      const suffix = formatBlockMetaSuffix(node, options);
      return `<details>${suffix}\n<summary>${escapedSummary}</summary>\n\n${body}\n\n</details>`;
    }

    case "snippetRef": {
      const snippetId =
        typeof attrs.snippetId === "string" ? attrs.snippetId : "";
      const revision = typeof attrs.revision === "number" ? attrs.revision : 0;
      const suffix = formatBlockMetaSuffix(node, options);
      return `::snippet[${snippetId}]{revision=${revision}}${suffix}`;
    }

    case "documentRef": {
      const documentId =
        typeof attrs.documentId === "string" ? attrs.documentId : "";
      const blockId =
        typeof attrs.blockId === "string" && attrs.blockId
          ? `#${attrs.blockId}`
          : "";
      const suffix = formatBlockMetaSuffix(node, options);
      return `::document[${documentId}${blockId}]${suffix}`;
    }

    case "apiRef": {
      const apiDefinitionId =
        typeof attrs.apiDefinitionId === "string" ? attrs.apiDefinitionId : "";
      const operationId =
        typeof attrs.operationId === "string" && attrs.operationId
          ? `#${attrs.operationId}`
          : "";
      const suffix = formatBlockMetaSuffix(node, options);
      return `::api[${apiDefinitionId}${operationId}]${suffix}`;
    }

    case "embed": {
      const provider = typeof attrs.provider === "string" ? attrs.provider : "";
      const resourceId =
        typeof attrs.resourceId === "string" ? attrs.resourceId : "";
      const label = EMBED_PROVIDER_LABELS[provider] ?? provider;
      const suffix = formatBlockMetaSuffix(
        node,
        options,
        label && label !== provider ? [`label=${label}`] : [],
      );
      return `::embed[${provider}](${resourceId})${suffix}`;
    }

    case "mathBlock": {
      const latex = typeof attrs.latex === "string" ? attrs.latex : "";
      const align =
        typeof attrs.align === "string" && attrs.align !== "center"
          ? [`align=${attrs.align}`]
          : [];
      const suffix = formatBlockMetaSuffix(node, options, align);
      const body = latex.replace(/\n+$/, "");
      return body ? `$$${suffix}\n${body}\n$$` : `$$${suffix}\n$$`;
    }

    case "mermaidBlock": {
      const code = typeof attrs.code === "string" ? attrs.code : "";
      const body = code.replace(/\n+$/, "");
      const fence = codeFenceFor(body);
      const align =
        typeof attrs.align === "string" && attrs.align !== "center"
          ? [`align=${attrs.align}`]
          : [];
      const suffix = formatBlockMetaSuffix(node, options, align);
      const block = `${fence}mermaid\n${body}\n${fence}`;
      return suffix ? `${block}\n${suffix.trimStart()}` : block;
    }

    case "drawingBlock": {
      const drawingId =
        typeof attrs.drawingId === "string" ? attrs.drawingId : "";
      const version =
        typeof attrs.version === "number" && Number.isInteger(attrs.version)
          ? attrs.version
          : 1;
      const title = typeof attrs.title === "string" ? attrs.title.trim() : "";
      const escapedTitle = (title || drawingId || "画板")
        .replace(/\[/g, "\\[")
        .replace(/\]/g, "\\]");
      const meta: string[] = [];
      if (typeof attrs.width === "number") meta.push(`width=${attrs.width}px`);
      if (typeof attrs.align === "string" && attrs.align !== "center") {
        meta.push(`align=${attrs.align}`);
      }
      const suffix = formatBlockMetaSuffix(node, options, meta);
      return `![${escapedTitle}](kdoc://drawing/${drawingId}@v${version})${suffix}`;
    }

    default: {
      const typeName = typeof node.type === "string" ? node.type : "unknown";
      const inner = node.content?.length
        ? kdocBlocksToMarkdown(node.content, options)
        : typeof node.text === "string"
          ? node.text
          : "";
      const attrParts = Object.entries(attrs)
        .filter(([key, val]) => key !== "id" && val !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => `${k}=${String(v)}`);
      const suffix = formatBlockMetaSuffix(node, options, attrParts);
      return inner
        ? `:::${typeName}${suffix}\n${inner}\n:::`
        : `:::${typeName}${suffix}`;
    }
  }
}

/** 将 KDoc 块列表确定性序列化为规范 Markdown 文档文本。 */
export function kdocBlocksToMarkdown(
  blocks: readonly JSONContent[],
  options: KdocToMarkdownOptions = {},
): string {
  if (!blocks || blocks.length === 0) return "";
  return blocks.map((block) => kdocNodeToMarkdown(block, options)).join("\n\n");
}

function extractBlocks(
  input: JSONContent | readonly JSONContent[] | null | undefined,
): readonly JSONContent[] {
  if (!input) return [];
  if (Array.isArray(input)) return input;
  const doc = input as JSONContent;
  return Array.isArray(doc.content) ? doc.content : [];
}

/** 将 KDoc 文档或块数组确定性序列化为规范 Markdown。 */
export function kdocToMarkdown(
  docOrBlocks: JSONContent | readonly JSONContent[] | null | undefined,
  options: KdocToMarkdownOptions = {},
): string {
  return kdocBlocksToMarkdown(extractBlocks(docOrBlocks), options);
}

const MAX_SOURCE_LCS_CELLS = 250000;

function computeRawLineDiff(
  leftText: string,
  rightText: string,
): { lines: KdocSourceDiffLine[]; truncated: boolean } {
  if (leftText === "" && rightText === "") {
    return { lines: [], truncated: false };
  }
  const a = leftText === "" ? [] : leftText.split("\n");
  const b = rightText === "" ? [] : rightText.split("\n");

  // Trim identical prefix & suffix so large documents with localized edits still align cleanly.
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const out: KdocSourceDiffLine[] = [];
  for (let i = 0; i < prefix; i += 1) {
    out.push({
      kind: "unchanged",
      oldLineNumber: i + 1,
      newLineNumber: i + 1,
      text: a[i],
    });
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  let truncated = false;

  if (midA.length * midB.length > MAX_SOURCE_LCS_CELLS) {
    truncated = true;
    for (let i = 0; i < midA.length; i += 1) {
      out.push({
        kind: "removed",
        oldLineNumber: prefix + i + 1,
        newLineNumber: null,
        text: midA[i],
      });
    }
    for (let j = 0; j < midB.length; j += 1) {
      out.push({
        kind: "added",
        oldLineNumber: null,
        newLineNumber: prefix + j + 1,
        text: midB[j],
      });
    }
  } else {
    const cols = midB.length + 1;
    const dp = new Int32Array((midA.length + 1) * cols);
    for (let i = midA.length - 1; i >= 0; i -= 1) {
      const row = i * cols;
      const nextRow = (i + 1) * cols;
      for (let j = midB.length - 1; j >= 0; j -= 1) {
        dp[row + j] =
          midA[i] === midB[j]
            ? dp[nextRow + j + 1] + 1
            : Math.max(dp[nextRow + j], dp[row + j + 1]);
      }
    }

    let i = 0;
    let j = 0;
    while (i < midA.length && j < midB.length) {
      if (midA[i] === midB[j]) {
        out.push({
          kind: "unchanged",
          oldLineNumber: prefix + i + 1,
          newLineNumber: prefix + j + 1,
          text: midA[i],
        });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        out.push({
          kind: "removed",
          oldLineNumber: prefix + i + 1,
          newLineNumber: null,
          text: midA[i],
        });
        i += 1;
      } else {
        out.push({
          kind: "added",
          oldLineNumber: null,
          newLineNumber: prefix + j + 1,
          text: midB[j],
        });
        j += 1;
      }
    }
    while (i < midA.length) {
      out.push({
        kind: "removed",
        oldLineNumber: prefix + i + 1,
        newLineNumber: null,
        text: midA[i],
      });
      i += 1;
    }
    while (j < midB.length) {
      out.push({
        kind: "added",
        oldLineNumber: null,
        newLineNumber: prefix + j + 1,
        text: midB[j],
      });
      j += 1;
    }
  }

  for (let s = 0; s < suffix; s += 1) {
    const oldIdx = a.length - suffix + s;
    const newIdx = b.length - suffix + s;
    out.push({
      kind: "unchanged",
      oldLineNumber: oldIdx + 1,
      newLineNumber: newIdx + 1,
      text: a[oldIdx],
    });
  }

  return { lines: out, truncated };
}

function attachAdjacentInlineHighlights(lines: KdocSourceDiffLine[]): void {
  let idx = 0;
  while (idx < lines.length) {
    if (lines[idx].kind === "unchanged") {
      idx += 1;
      continue;
    }
    const removedIndices: number[] = [];
    const addedIndices: number[] = [];
    while (idx < lines.length && lines[idx].kind !== "unchanged") {
      if (lines[idx].kind === "removed") removedIndices.push(idx);
      else addedIndices.push(idx);
      idx += 1;
    }
    const pairCount = Math.min(removedIndices.length, addedIndices.length);
    for (let k = 0; k < pairCount; k += 1) {
      const rem = lines[removedIndices[k]];
      const add = lines[addedIndices[k]];
      const spans = inlineTextDiff(rem.text, add.text);
      if (spans) {
        rem.inlineSpans = spans.filter((s) => s.kind !== "added");
        add.inlineSpans = spans.filter((s) => s.kind !== "removed");
      }
    }
  }
}

function buildSourceSegments(
  lines: KdocSourceDiffLine[],
  contextLines: number,
  collapseUnchanged: boolean,
): { segments: KdocSourceDiffSegment[]; collapsedCount: number } {
  if (lines.length === 0) {
    return { segments: [], collapsedCount: 0 };
  }
  if (!collapseUnchanged) {
    return {
      segments: lines.map((line) => ({ kind: "line", line })),
      collapsedCount: 0,
    };
  }

  const hasAnyChange = lines.some((l) => l.kind !== "unchanged");
  const visible = new Array<boolean>(lines.length).fill(false);
  if (!hasAnyChange) {
    // Keep up to contextLines at start when no changes exist, collapse rest if >= 2.
    for (let i = 0; i < Math.min(contextLines, lines.length); i += 1) {
      visible[i] = true;
    }
  } else {
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].kind !== "unchanged") {
        const start = Math.max(0, i - contextLines);
        const end = Math.min(lines.length - 1, i + contextLines);
        for (let k = start; k <= end; k += 1) {
          visible[k] = true;
        }
      }
    }
  }

  const segments: KdocSourceDiffSegment[] = [];
  let collapsedCount = 0;
  let groupSeq = 0;
  let idx = 0;

  while (idx < lines.length) {
    if (visible[idx]) {
      segments.push({ kind: "line", line: lines[idx] });
      idx += 1;
      continue;
    }
    const runStart = idx;
    while (idx < lines.length && !visible[idx]) {
      idx += 1;
    }
    const run = lines.slice(runStart, idx);
    if (run.length < 2) {
      for (const line of run) {
        segments.push({ kind: "line", line });
      }
      continue;
    }
    groupSeq += 1;
    const oldStart = run[0].oldLineNumber ?? 1;
    const newStart = run[0].newLineNumber ?? 1;
    const count = run.length;
    collapsedCount += count;
    segments.push({
      kind: "collapsed",
      id: `source-fold-${groupSeq}`,
      header: `@@ -${oldStart},${count} +${newStart},${count} @@ (${count} 行未变更)`,
      oldStart,
      oldCount: count,
      newStart,
      newCount: count,
      lines: run,
    });
  }

  return { segments, collapsedCount };
}

/**
 * 基于规范 Markdown 序列化生成带双列行号、相邻删增行词级高亮及 Git 上下文折叠的源码 Diff。
 */
export function buildKdocSourceDiff(
  left: JSONContent | readonly JSONContent[] | null | undefined,
  right: JSONContent | readonly JSONContent[] | null | undefined,
  options: KdocSourceDiffOptions = {},
): KdocSourceDiffResult {
  const leftMarkdown = kdocToMarkdown(left, options);
  const rightMarkdown = kdocToMarkdown(right, options);
  const { lines, truncated } = computeRawLineDiff(leftMarkdown, rightMarkdown);
  attachAdjacentInlineHighlights(lines);

  const contextLines = Math.max(0, options.contextLines ?? 3);
  const collapseUnchanged = options.collapseUnchanged ?? true;
  const { segments, collapsedCount } = buildSourceSegments(
    lines,
    contextLines,
    collapseUnchanged,
  );

  let added = 0;
  let removed = 0;
  let unchanged = 0;
  for (const line of lines) {
    if (line.kind === "added") added += 1;
    else if (line.kind === "removed") removed += 1;
    else unchanged += 1;
  }

  return {
    leftMarkdown,
    rightMarkdown,
    lines,
    segments,
    stats: {
      added,
      removed,
      unchanged,
      collapsed: collapsedCount,
    },
    truncated,
  };
}
