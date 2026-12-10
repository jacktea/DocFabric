// Isomorphic, zero-DOM KDoc V1 -> Markdown serializer and summary extractor
// for AI-Ready distribution (/llms.txt, *.md) and reader "Copy as Markdown".
//
// Follows the same host-resolution boundary as render.ts (`KdocRenderContext`)
// and keeps Go backend/internal/transfer/markdown as the authoritative import/export
// implementation (packages/kdoc-markdown/README.md).

import { safeHref, tableSpan } from "./contract.ts";
import type {
  KdocDocumentResolution,
  KdocExcerptTarget,
  KdocRenderContext,
} from "./context.ts";
import { KDOC_ZH_LABELS, kdocUiLabels, type KdocUiLabels } from "./labels.ts";
import { computeHeadingNumbers, normalizeHeadingLevel } from "./numbering.ts";
import {
  isSafeRenderImageSrc,
  type KdocImageSourceMode,
} from "./resourceAdapter.ts";
import {
  EMBED_PROVIDER_LABELS,
  type KDocDocument,
  type KDocMark,
  type KDocNode,
} from "./types.ts";

export interface KdocMarkdownOptions {
  context?: KdocRenderContext;
  /**
   * Map an authored local block link (`#blockId`) into a host-controlled
   * route or anchor. Returning undefined degrades the link to author text.
   */
  blockHref?: (blockId: string) => string | undefined;
  /** Drop links (keep author text); enforced inside frozen excerpts. */
  suppressLinks?: boolean;
  /** Maximum nested snippet expansion depth; default 32. */
  maxSnippetDepth?: number;
  /** UI/fallback labels; defaults to KDOC_ZH_LABELS unless `locale` is set. */
  labels?: KdocUiLabels;
  /** Convenience locale to derive UI/fallback labels when `labels` is omitted. */
  locale?: string;
  /** Image source policy: "asset-only" (default) vs "external-allowed". */
  imageSourceMode?: KdocImageSourceMode;
  /**
   * How resolved `documentLink` and `documentRef` internal routes are formatted:
   * - `"route"` (default): preserve the resolved route/URL verbatim
   * - `"markdown"`: rewrite internal routes to `.md` (preserving `#anchor`)
   */
  documentLinkFormat?: "route" | "markdown";
  /** Optional custom href rewriter for resolved `documentLink` / `documentRef`. */
  rewriteDocumentLinkHref?: (
    resolved: KdocDocumentResolution,
    attrs: Record<string, unknown>,
  ) => string | null | undefined;
}

export interface KdocSummaryOptions {
  maxLength?: number;
  context?: KdocRenderContext;
  maxSnippetDepth?: number;
}

const CALLOUT_ALERT_TAGS: Record<string, string> = {
  info: "NOTE",
  tip: "TIP",
  warning: "WARNING",
  danger: "CAUTION",
};

const SAFE_ROUTE_OR_URL = /^(?:\/(?!\/)|#\/|https?:\/\/)[^\\\s<>"]*$/i;

function extractBlocks(
  docOrNodes: KDocDocument | readonly KDocNode[] | null | undefined,
): readonly KDocNode[] {
  if (!docOrNodes) return [];
  if (Array.isArray(docOrNodes)) return docOrNodes;
  const doc = docOrNodes as KDocDocument;
  return Array.isArray(doc.content) ? doc.content : [];
}

function labelsOf(options: KdocMarkdownOptions): KdocUiLabels {
  if (options.labels) return options.labels;
  if (options.locale) return kdocUiLabels(options.locale);
  return KDOC_ZH_LABELS;
}

function escapeBracketText(text: string): string {
  return text.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}

function escapeTableCellPipes(text: string): string {
  if (!text.includes("|")) return text;
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "|" && (i === 0 || text[i - 1] !== "\\")) {
      out += "\\|";
    } else {
      out += text[i];
    }
  }
  return out;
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

function codeFenceFor(code: string): string {
  let maxRun = 2;
  const matches = code.match(/`+/g);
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

export function rewriteRouteToMarkdownHref(href: string): string {
  const trimmed = href.trim();
  if (!trimmed) return trimmed;
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return trimmed;
  const hashIdx = trimmed.indexOf("#");
  const pathAndQuery = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const hashPart = hashIdx >= 0 ? trimmed.slice(hashIdx) : "";
  const queryIdx = pathAndQuery.indexOf("?");
  const pathPart =
    queryIdx >= 0 ? pathAndQuery.slice(0, queryIdx) : pathAndQuery;
  const queryPart = queryIdx >= 0 ? pathAndQuery.slice(queryIdx) : "";
  if (pathPart === "/") {
    return `/index.md${queryPart}${hashPart}`;
  }
  const cleanPath = pathPart.replace(/\/+$/, "");
  if (cleanPath.toLowerCase().endsWith(".md")) {
    return `${cleanPath}${queryPart}${hashPart}`;
  }
  return `${cleanPath}.md${queryPart}${hashPart}`;
}

function resolveFormattedDocumentHref(
  resolved: KdocDocumentResolution | null | undefined,
  attrs: Record<string, unknown>,
  options: KdocMarkdownOptions,
): string | null {
  if (!resolved || !resolved.href || !SAFE_ROUTE_OR_URL.test(resolved.href)) {
    return null;
  }
  let href: string | null | undefined = resolved.href;
  if (options.rewriteDocumentLinkHref) {
    href = options.rewriteDocumentLinkHref(resolved, attrs);
  } else if (options.documentLinkFormat === "markdown") {
    href = rewriteRouteToMarkdownHref(resolved.href);
  }
  if (!href || !SAFE_ROUTE_OR_URL.test(href)) return null;
  return href;
}

const MARK_ORDER: Record<string, number> = {
  code: 1,
  bold: 2,
  strong: 2,
  italic: 3,
  em: 3,
  strike: 4,
  highlight: 5,
  underline: 6,
  textStyle: 7,
  link: 8,
};

function orderMarks(marks: readonly KDocMark[] | undefined): KDocMark[] {
  if (!Array.isArray(marks) || marks.length === 0) return [];
  const filtered = marks.filter((m): m is KDocMark =>
    Boolean(m && m.type && m.type !== "documentLink"),
  );
  return [...filtered].sort(
    (a, b) => (MARK_ORDER[a.type] ?? 99) - (MARK_ORDER[b.type] ?? 99),
  );
}

function applyMarks(
  rawText: string,
  marks: readonly KDocMark[] | undefined,
  options: KdocMarkdownOptions,
  inTableCell: boolean,
): string {
  if (!rawText) return "";
  const ordered = orderMarks(marks);
  let result = inTableCell ? escapeTableCellPipes(rawText) : rawText;

  for (const mark of ordered) {
    const attrs = (mark.attrs ?? {}) as Record<string, unknown>;
    switch (mark.type) {
      case "code":
        result = wrapInlineCode(result);
        break;
      case "bold":
      case "strong":
        result = `**${result}**`;
        break;
      case "italic":
      case "em":
        result = `*${result}*`;
        break;
      case "strike":
        result = `~~${result}~~`;
        break;
      case "highlight":
        result = `==${result}==`;
        break;
      case "underline":
      case "textStyle":
        // Natural degradation in pure Markdown without injecting raw HTML tags.
        break;
      case "link": {
        if (options.suppressLinks) break;
        const safe = safeHref(attrs.href);
        const href =
          safe?.startsWith("#") && options.blockHref
            ? options.blockHref(safe.slice(1))
            : safe;
        if (href) {
          result = `[${escapeBracketText(result)}](${href})`;
        }
        break;
      }
      default:
        break;
    }
  }
  return result;
}

function renderInlineMarkdown(
  nodes: readonly KDocNode[] | undefined,
  options: KdocMarkdownOptions,
  blockId: string | undefined,
  inTableCell = false,
): string {
  if (!nodes || nodes.length === 0) return "";
  const context = options.context ?? {};
  const suppressLinks = options.suppressLinks === true;

  let out = "";
  let docLinkText = "";
  let activeDocLink: KDocMark | undefined;

  const flushDocLink = () => {
    if (!activeDocLink) return;
    const attrs = (activeDocLink.attrs ?? {}) as Record<string, unknown>;
    const occurrenceId = attrs.occurrenceId;
    const resolved =
      !suppressLinks && blockId && typeof occurrenceId === "string"
        ? (context.resolveDocument?.(blockId, attrs, occurrenceId) ?? null)
        : null;
    const href = resolveFormattedDocumentHref(resolved, attrs, options);
    if (href) {
      out += `[${escapeBracketText(docLinkText)}](${href})`;
    } else {
      out += docLinkText;
    }
    docLinkText = "";
  };

  for (const child of nodes) {
    const docLinkMark =
      child.type === "text"
        ? child.marks?.find((m) => m.type === "documentLink")
        : undefined;
    const nextOccId = docLinkMark?.attrs?.occurrenceId;
    const activeOccId = activeDocLink?.attrs?.occurrenceId;
    if (nextOccId !== activeOccId) {
      flushDocLink();
      activeDocLink = docLinkMark;
    }

    if (activeDocLink) {
      docLinkText += applyMarks(
        child.text ?? "",
        child.marks,
        options,
        inTableCell,
      );
      continue;
    }

    if (child.type === "hardBreak") {
      out += inTableCell ? "<br>" : "  \n";
    } else if (child.type === "mention") {
      // Never expose referenced user identity.
      out += "@";
    } else if (child.type === "inlineMath") {
      const latex =
        typeof child.attrs?.latex === "string" ? child.attrs.latex : "";
      const safeLatex = inTableCell ? escapeTableCellPipes(latex) : latex;
      out += `$${safeLatex}$`;
    } else {
      out += applyMarks(child.text ?? "", child.marks, options, inTableCell);
    }
  }
  flushDocLink();
  return out;
}

function embedHref(attrs: Record<string, unknown>): string | null {
  const resourceId = String(attrs.resourceId ?? "");
  if (attrs.provider === "youtube" && /^[A-Za-z0-9_-]{11}$/.test(resourceId)) {
    return `https://www.youtube.com/watch?v=${encodeURIComponent(resourceId)}`;
  }
  if (attrs.provider === "vimeo" && /^[1-9][0-9]{0,11}$/.test(resourceId)) {
    return `https://vimeo.com/${encodeURIComponent(resourceId)}`;
  }
  return null;
}

function renderExcerptMarkdown(
  excerptTarget: KdocExcerptTarget,
  options: KdocMarkdownOptions,
  href: string | undefined,
  depth: number,
): string {
  const t = labelsOf(options);
  const body = renderBlocksInternal(
    excerptTarget.content,
    { ...options, suppressLinks: true },
    depth,
    computeHeadingNumbers(excerptTarget.content),
  );
  const header = `> **${t.excerptBadge}: ${excerptTarget.title}** (${t.excerptSource(excerptTarget.revision, excerptTarget.locale)})`;
  const parts = [header];
  if (body) {
    parts.push(">\n" + prefixLines(body, "> "));
  }
  if (href && SAFE_ROUTE_OR_URL.test(href) && !options.suppressLinks) {
    const formattedHref =
      options.rewriteDocumentLinkHref?.(
        { href, title: excerptTarget.title },
        {
          documentId: excerptTarget.documentId,
          blockId: excerptTarget.blockId,
        },
      ) ??
      (options.documentLinkFormat === "markdown"
        ? rewriteRouteToMarkdownHref(href)
        : href);
    if (formattedHref && SAFE_ROUTE_OR_URL.test(formattedHref)) {
      parts.push(
        `>\n> [${escapeBracketText(t.openOriginal)}](${formattedHref})`,
      );
    }
  }
  return parts.join("\n");
}

function renderTableCell(
  cell: KDocNode,
  options: KdocMarkdownOptions,
  depth: number,
  headingNumbers: Map<string | KDocNode, string>,
): string {
  const parts: string[] = [];
  for (const child of cell.content ?? []) {
    if (child.type === "paragraph" || child.type === "heading") {
      const inline = renderInlineMarkdown(
        child.content ??
          (child.text !== undefined
            ? [{ type: "text", text: child.text }]
            : []),
        options,
        child.id,
        true,
      ).trim();
      if (inline) parts.push(inline);
    } else if (child.type === "codeBlock") {
      const code = (child.content ?? [])
        .map((c) => c.text ?? "")
        .join("\n")
        .replace(/\r\n?/g, "\n");
      const lines = code
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => wrapInlineCode(escapeTableCellPipes(line)));
      parts.push(lines.length > 0 ? lines.join("<br>") : "``");
    } else if (child.type === "mathBlock") {
      const latex =
        typeof child.attrs?.latex === "string" ? child.attrs.latex.trim() : "";
      if (latex) {
        parts.push(`$${escapeTableCellPipes(latex.replace(/\r?\n/g, " "))}$`);
      }
    } else {
      const md = renderBlock(child, options, depth, headingNumbers).trim();
      if (md) {
        parts.push(escapeTableCellPipes(md.replace(/\r?\n+/g, "<br>")));
      }
    }
  }
  return parts.join("<br>").trim();
}

function renderTableMarkdown(
  node: KDocNode,
  options: KdocMarkdownOptions,
  depth: number,
  headingNumbers: Map<string | KDocNode, string>,
): string {
  const rows = node.content ?? [];
  if (rows.length === 0) {
    return "| |\n| --- |";
  }
  const grid: string[][] = [];
  const occupied = new Set<string>();
  let maxCols = 0;

  for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
    while (grid.length <= rIdx) grid.push([]);
    let cIdx = 0;
    for (const cell of rows[rIdx]?.content ?? []) {
      while (occupied.has(`${rIdx}:${cIdx}`)) cIdx += 1;
      const colspan = tableSpan(cell.attrs?.colspan) ?? 1;
      const rowspan = tableSpan(cell.attrs?.rowspan) ?? 1;
      const cellText = renderTableCell(cell, options, depth, headingNumbers);
      for (let dr = 0; dr < rowspan; dr += 1) {
        const rr = rIdx + dr;
        while (grid.length <= rr) grid.push([]);
        for (let dc = 0; dc < colspan; dc += 1) {
          const cc = cIdx + dc;
          occupied.add(`${rr}:${cc}`);
          while (grid[rr].length <= cc) grid[rr].push("");
          if (dr === 0 && dc === 0) {
            grid[rr][cc] = cellText;
          }
        }
      }
      if (cIdx + colspan > maxCols) maxCols = cIdx + colspan;
      cIdx += colspan;
    }
  }

  const cols = Math.max(1, maxCols);
  const formatRow = (cells: string[]): string => {
    const padded: string[] = [];
    for (let i = 0; i < cols; i += 1) {
      padded.push(cells[i] ?? "");
    }
    return `| ${padded.join(" | ")} |`;
  };
  const sep = `| ${Array.from({ length: cols }, () => "---").join(" | ")} |`;
  const out = [formatRow(grid[0] ?? []), sep];
  for (const row of grid.slice(1)) {
    out.push(formatRow(row));
  }
  return out.join("\n");
}

function renderListItemBody(
  children: readonly KDocNode[] | undefined,
  options: KdocMarkdownOptions,
  depth: number,
  headingNumbers: Map<string | KDocNode, string>,
): string {
  if (!children || children.length === 0) return "";
  const parts: string[] = [];
  for (const child of children) {
    const rendered = renderBlock(child, options, depth, headingNumbers);
    if (rendered !== "") parts.push(rendered);
  }
  return parts.join("\n\n");
}

function renderBlock(
  node: KDocNode,
  options: KdocMarkdownOptions,
  depth: number,
  headingNumbers: Map<string | KDocNode, string>,
): string {
  const attrs = (node.attrs ?? {}) as Record<string, unknown>;
  const context = options.context ?? {};
  const t = labelsOf(options);

  const inline = () =>
    renderInlineMarkdown(
      node.content ??
        (node.text !== undefined ? [{ type: "text", text: node.text }] : []),
      options,
      node.id,
      false,
    );

  switch (node.type) {
    case "paragraph":
      return inline();

    case "heading": {
      const level = normalizeHeadingLevel(attrs.level);
      const text = inline();
      const isNumbered = attrs.numbering === true;
      const numberKey =
        typeof node.id === "string" && node.id.length > 0 ? node.id : node;
      const headingNumber = isNumbered
        ? headingNumbers.get(numberKey)
        : undefined;
      const prefix = "#".repeat(level);
      if (headingNumber) {
        return text
          ? `${prefix} ${headingNumber} ${text}`
          : `${prefix} ${headingNumber}`;
      }
      return `${prefix} ${text}`;
    }

    case "blockquote": {
      const inner = renderBlocksInternal(
        node.content,
        options,
        depth,
        headingNumbers,
      );
      return inner ? prefixLines(inner, "> ") : ">";
    }

    case "codeBlock": {
      const language =
        typeof attrs.language === "string" &&
        /^[A-Za-z0-9_+.#-]{1,64}$/.test(attrs.language)
          ? attrs.language
          : "";
      const code = (node.content ?? [])
        .map((child) => child.text ?? "")
        .join("\n");
      const fence = codeFenceFor(code);
      return `${fence}${language}\n${code}\n${fence}`;
    }

    case "horizontalRule":
    case "divider":
      return "---";

    case "bulletList": {
      const items = node.content ?? [];
      return items
        .map((item) => {
          const body = renderListItemBody(
            item.content,
            options,
            depth,
            headingNumbers,
          );
          return indentContinuationLines(body, "- ", "  ");
        })
        .join("\n");
    }

    case "orderedList": {
      const start =
        typeof attrs.start === "number" &&
        Number.isInteger(attrs.start) &&
        attrs.start >= 1
          ? attrs.start
          : 1;
      const items = node.content ?? [];
      return items
        .map((item, idx) => {
          const marker = `${start + idx}. `;
          const contIndent = " ".repeat(marker.length);
          const body = renderListItemBody(
            item.content,
            options,
            depth,
            headingNumbers,
          );
          return indentContinuationLines(body, marker, contIndent);
        })
        .join("\n");
    }

    case "taskList": {
      const items = node.content ?? [];
      return items
        .map((item) => {
          const checked = item.attrs?.checked === true;
          const marker = checked ? "- [x] " : "- [ ] ";
          const body = renderListItemBody(
            item.content,
            options,
            depth,
            headingNumbers,
          );
          return indentContinuationLines(body, marker, "  ");
        })
        .join("\n");
    }

    case "listItem":
    case "taskItem":
    case "step":
      return renderListItemBody(node.content, options, depth, headingNumbers);

    case "image": {
      const blockId = node.id ?? "";
      const externalAllowed = options.imageSourceMode === "external-allowed";
      let resolved =
        blockId || externalAllowed
          ? (context.resolveImage?.(blockId, attrs) ?? null)
          : null;
      if (!resolved && externalAllowed && typeof attrs.src === "string") {
        const safeSrc = isSafeRenderImageSrc(attrs.src, {
          allowRelative: true,
        });
        if (safeSrc) {
          resolved = {
            src: safeSrc,
            alt: typeof attrs.altText === "string" ? attrs.altText : "",
          };
        }
      }
      if (!resolved) {
        return `[${t.missingImage}]`;
      }
      const alt =
        attrs.altText !== undefined ? String(attrs.altText) : resolved.alt;
      return `![${escapeBracketText(alt)}](${resolved.src})`;
    }

    case "attachment": {
      const blockId = node.id ?? "";
      const resolved = blockId
        ? (context.resolveAttachment?.(blockId, attrs) ?? null)
        : null;
      if (!resolved) {
        return `[${t.missingAttachment}]`;
      }
      const label = resolved.mediaType
        ? `${t.attachment} (${resolved.mediaType})`
        : t.attachment;
      return `[${escapeBracketText(label)}](${resolved.href})`;
    }

    case "table":
      return renderTableMarkdown(node, options, depth, headingNumbers);

    case "callout": {
      const kind =
        typeof attrs.kind === "string" && CALLOUT_ALERT_TAGS[attrs.kind]
          ? attrs.kind
          : "info";
      const tag = CALLOUT_ALERT_TAGS[kind] ?? "NOTE";
      const header = `> [!${tag}]`;
      const inner = renderBlocksInternal(
        node.content,
        options,
        depth,
        headingNumbers,
      );
      if (!inner) return header;
      if (node.content?.[0]?.type !== "paragraph") {
        return `${header}\n>\n${prefixLines(inner, "> ")}`;
      }
      return `${header}\n${prefixLines(inner, "> ")}`;
    }

    case "steps": {
      const steps = node.content ?? [];
      return steps
        .map((step, idx) => {
          const marker = `${idx + 1}. `;
          const contIndent = " ".repeat(marker.length);
          const body = renderListItemBody(
            step.content,
            options,
            depth,
            headingNumbers,
          );
          return indentContinuationLines(body, marker, contIndent);
        })
        .join("\n\n");
    }

    case "tabs": {
      const tabs = node.content ?? [];
      return tabs
        .map((tab) => {
          const label =
            typeof tab.attrs?.label === "string" && tab.attrs.label.trim()
              ? tab.attrs.label.trim()
              : "Tab";
          const body = renderBlocksInternal(
            tab.content,
            options,
            depth,
            headingNumbers,
          );
          const heading = `#### ${label}`;
          return body ? `${heading}\n\n${body}` : heading;
        })
        .join("\n\n");
    }

    case "tab": {
      const label =
        typeof attrs.label === "string" && attrs.label.trim()
          ? attrs.label.trim()
          : "Tab";
      const body = renderBlocksInternal(
        node.content,
        options,
        depth,
        headingNumbers,
      );
      const heading = `#### ${label}`;
      return body ? `${heading}\n\n${body}` : heading;
    }

    case "details": {
      const summary =
        typeof attrs.summary === "string" && attrs.summary.trim()
          ? attrs.summary.trim()
          : t.detailsFallback;
      const header = `> **${summary}**`;
      const body = renderBlocksInternal(
        node.content,
        options,
        depth,
        headingNumbers,
      );
      if (!body) return header;
      return `${header}\n>\n${prefixLines(body, "> ")}`;
    }

    case "columns": {
      const children = Array.isArray(node.content) ? node.content : [];
      const columns = children.filter((child) => child?.type === "column");
      const parts: string[] = [];
      for (const col of columns) {
        const rendered = renderBlock(col, options, depth, headingNumbers);
        if (rendered) parts.push(rendered);
      }
      return parts.join("\n\n");
    }

    case "column":
      return renderBlocksInternal(node.content, options, depth, headingNumbers);

    case "snippetRef": {
      const blockId = node.id ?? "";
      const maxDepth = options.maxSnippetDepth ?? 32;
      const resolved = blockId
        ? (context.resolveSnippet?.(blockId, attrs) ?? null)
        : null;
      if (!resolved || depth >= maxDepth) {
        return `> [${t.missingSnippet}]`;
      }
      return renderBlocksInternal(
        resolved.content,
        { ...options, context: resolved.context },
        depth + 1,
        computeHeadingNumbers(resolved.content),
      );
    }

    case "documentRef": {
      const blockId = node.id ?? "";
      const excerpt = blockId
        ? (context.resolveExcerpt?.(blockId) ?? null)
        : null;
      if (excerpt) {
        if (!excerpt.available || !excerpt.target) {
          return `> [${t.missingExcerpt}]`;
        }
        return renderExcerptMarkdown(
          excerpt.target,
          options,
          excerpt.href,
          depth,
        );
      }
      const resolved = blockId
        ? (context.resolveDocument?.(blockId, attrs) ?? null)
        : null;
      const href = resolveFormattedDocumentHref(resolved, attrs, options);
      if (!resolved || !href) {
        return `> [${t.missingDocument}]`;
      }
      return `[${escapeBracketText(t.relatedDocument)}: ${escapeBracketText(resolved.title)}](${href})`;
    }

    case "apiRef": {
      const blockId = node.id ?? "";
      const resolved = context.resolveApiRef?.(blockId, attrs) ?? null;
      if (!resolved) {
        return `> [${t.apiRefUnavailable}]`;
      }
      const badge = (resolved.method ?? "").trim().toUpperCase() || "API";
      const pathOrOp = resolved.path?.trim() || resolved.operationId;
      const opNote =
        resolved.path?.trim() && resolved.operationId
          ? resolved.operationId
          : "";
      const summary = resolved.summary?.trim() ?? "";
      const meta = [opNote, summary].filter(Boolean).join(" — ");
      const apiPrefix = resolved.apiName?.trim()
        ? `${resolved.apiName.trim()}: `
        : "";
      return `> **${badge}** ${apiPrefix}${wrapInlineCode(pathOrOp)}${meta ? ` · ${meta}` : ""}`;
    }

    case "embed": {
      const resolved = context.resolveEmbed?.(attrs) ?? null;
      const href = resolved?.href ?? embedHref(attrs);
      if (!href) {
        return `[${t.missingEmbed}]`;
      }
      const provider = String(attrs.provider ?? "");
      const label = EMBED_PROVIDER_LABELS[provider] ?? provider;
      return `[${escapeBracketText(t.viewOn(label))}](${href})`;
    }

    case "mathBlock": {
      const latex =
        typeof attrs.latex === "string" ? attrs.latex.replace(/\n+$/, "") : "";
      return latex ? `$$\n${latex}\n$$` : "$$\n$$";
    }

    case "mermaidBlock": {
      const code =
        typeof attrs.code === "string" ? attrs.code.replace(/\n+$/, "") : "";
      const fence = codeFenceFor(code);
      return `${fence}mermaid\n${code}\n${fence}`;
    }

    case "drawingBlock": {
      const blockId = node.id ?? "";
      const resolved = blockId
        ? (context.resolveDrawing?.(blockId, attrs) ?? null)
        : null;
      const title =
        typeof attrs.title === "string"
          ? attrs.title.trim()
          : (resolved?.title?.trim() ?? "");
      if (!resolved || !resolved.src) {
        return title
          ? `[${t.missingDrawing}: ${escapeBracketText(title)}]`
          : `[${t.missingDrawing}]`;
      }
      return `![${escapeBracketText(title || t.drawingLabel)}](${resolved.src})`;
    }

    default: {
      if (node.content?.length) {
        return renderBlocksInternal(
          node.content,
          options,
          depth,
          headingNumbers,
        );
      }
      return `[${t.unsupportedContent}]`;
    }
  }
}

function renderBlocksInternal(
  nodes: readonly KDocNode[] | undefined,
  options: KdocMarkdownOptions,
  depth: number,
  headingNumbers: Map<string | KDocNode, string>,
): string {
  if (!nodes || nodes.length === 0) return "";
  const parts: string[] = [];
  for (const node of nodes) {
    const rendered = renderBlock(node, options, depth, headingNumbers);
    if (rendered !== "") {
      parts.push(rendered);
    }
  }
  return parts.join("\n\n");
}

/**
 * Isomorphic, zero-DOM KDoc V1 -> Markdown serializer.
 * Accepts a full `KDocDocument` or a `KDocNode[]` block list.
 */
export function renderKdocToMarkdown(
  docOrNodes: KDocDocument | readonly KDocNode[] | null | undefined,
  options: KdocMarkdownOptions = {},
): string {
  const nodes = extractBlocks(docOrNodes);
  if (nodes.length === 0) return "";
  const headingNumbers = computeHeadingNumbers(nodes);
  return renderBlocksInternal(nodes, options, 0, headingNumbers);
}

/* ----------------------------------------------------------------- summary */

function extractInlinePlainText(
  nodes: readonly KDocNode[] | undefined,
): string {
  if (!nodes || nodes.length === 0) return "";
  let out = "";
  for (const child of nodes) {
    if (child.type === "hardBreak") {
      out += " ";
    } else if (child.type === "mention") {
      out += "@";
    } else if (child.type === "inlineMath") {
      const latex =
        typeof child.attrs?.latex === "string" ? child.attrs.latex.trim() : "";
      if (latex) out += latex;
    } else if (typeof child.text === "string") {
      out += child.text;
    }
  }
  return out;
}

const SKIP_SUMMARY_BLOCKS = new Set([
  "codeBlock",
  "mathBlock",
  "mermaidBlock",
  "drawingBlock",
  "image",
  "attachment",
  "divider",
  "horizontalRule",
  "embed",
  "apiRef",
  "documentRef",
  "table",
]);

function collectSummaryText(
  nodes: readonly KDocNode[] | undefined,
  options: KdocSummaryOptions,
  depth: number,
  proseOut: string[],
  headingFallbackOut: string[],
): void {
  if (!nodes || nodes.length === 0) return;
  const maxDepth = options.maxSnippetDepth ?? 32;
  for (const node of nodes) {
    if (SKIP_SUMMARY_BLOCKS.has(node.type)) continue;
    if (node.type === "heading") {
      const text = extractInlinePlainText(node.content)
        .replace(/\s+/g, " ")
        .trim();
      if (text) headingFallbackOut.push(text);
      continue;
    }
    if (node.type === "paragraph") {
      const text = extractInlinePlainText(
        node.content ??
          (node.text !== undefined ? [{ type: "text", text: node.text }] : []),
      )
        .replace(/\s+/g, " ")
        .trim();
      if (text) proseOut.push(text);
      continue;
    }
    if (node.type === "snippetRef") {
      if (depth >= maxDepth || !node.id) continue;
      const resolved = options.context?.resolveSnippet?.(
        node.id,
        node.attrs ?? {},
      );
      if (resolved) {
        collectSummaryText(
          resolved.content,
          { ...options, context: resolved.context },
          depth + 1,
          proseOut,
          headingFallbackOut,
        );
      }
      continue;
    }
    if (node.content?.length) {
      collectSummaryText(
        node.content,
        options,
        depth,
        proseOut,
        headingFallbackOut,
      );
    }
  }
}

/**
 * Extract a plain-text summary (default <= 160 chars) from the first
 * non-empty prose blocks (paragraphs/lists/callouts) for SEO meta description
 * and `/llms.txt` summaries.
 */
export function extractKdocSummary(
  docOrNodes: KDocDocument | readonly KDocNode[] | null | undefined,
  maxLengthOrOptions: number | KdocSummaryOptions = 160,
): string {
  const options: KdocSummaryOptions =
    typeof maxLengthOrOptions === "number"
      ? { maxLength: maxLengthOrOptions }
      : maxLengthOrOptions;
  const maxLength =
    typeof options.maxLength === "number" && Number.isFinite(options.maxLength)
      ? Math.max(0, Math.trunc(options.maxLength))
      : 160;
  if (maxLength === 0) return "";

  const nodes = extractBlocks(docOrNodes);
  if (nodes.length === 0) return "";

  const prose: string[] = [];
  const headings: string[] = [];
  collectSummaryText(nodes, options, 0, prose, headings);

  const raw = (prose.length > 0 ? prose : headings)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (!raw) return "";
  if (raw.length <= maxLength) return raw;
  if (maxLength === 1) return raw.slice(0, 1);
  return `${raw.slice(0, maxLength - 1).trimEnd()}…`;
}
