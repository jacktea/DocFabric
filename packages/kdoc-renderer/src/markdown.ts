// Isomorphic, zero-DOM KDoc V1 -> Markdown serializer and summary extractor
// for AI-Ready distribution (/llms.txt, *.md) and reader "Copy as Markdown".
//
// Follows the same host-resolution boundary as render.ts (`KdocRenderContext`)
// and keeps Go backend/internal/transfer/markdown as the authoritative import/export
// implementation (packages/kdoc-markdown/README.md).

import {
  applyNaturalDegradationMark,
  escapeBracketText,
  escapeTableCellPipes,
  indentContinuationLines,
  markOrder,
  prefixLines,
  serializeCalloutMarkdown,
  serializeDetailsMarkdown,
  serializeDocumentIncludeMarkdown,
  serializeSectionMarkdown,
  serializeStepsMarkdown,
  serializeTabsMarkdown,
  wrapInlineCode,
  codeFenceFor,
} from "@docfabric/kdoc-markdown";
import { safeHref, tableSpan } from "./contract.ts";
import {
  MAX_INCLUDE_DEPTH,
  type KdocDocumentResolution,
  type KdocExcerptTarget,
  type KdocRenderContext,
} from "./context.ts";
import {
  KDOC_ZH_LABELS,
  formatAttachmentMeta,
  kdocUiLabels,
  type KdocUiLabels,
} from "./labels.ts";
import {
  advanceIncludeGuard,
  checkIncludeCycleOrDepth,
  computeHeadingNumbers,
  createInitialIncludeGuard,
  headingNumberLookupKey,
  normalizeHeadingLevel,
  readIncludeTarget,
  type IncludeGuardState,
} from "./numbering.ts";
import {
  isSafeRenderImageSrc,
  resolveImageSrcPolicy,
  type KdocImageSourceMode,
  type KdocImageSrcPolicy,
} from "./resourceAdapter.ts";
import {
  EMBED_PROVIDER_LABELS,
  type KDocDocument,
  type KDocMark,
  type KDocNode,
} from "./types.ts";

export interface KdocMarkdownOptions extends KdocImageSrcPolicy {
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
  /** Maximum nested documentInclude expansion depth; default MAX_INCLUDE_DEPTH (16). */
  maxIncludeDepth?: number;
  /** Whether resolved documentInclude headings join main heading numbering; default true. */
  includeEmbeddedHeadings?: boolean;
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

function orderMarks(marks: readonly KDocMark[] | undefined): KDocMark[] {
  if (!Array.isArray(marks) || marks.length === 0) return [];
  const filtered = marks.filter((m): m is KDocMark =>
    Boolean(m && m.type && m.type !== "documentLink"),
  );
  return [...filtered].sort((a, b) => markOrder(a.type) - markOrder(b.type));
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
        result = applyNaturalDegradationMark(result);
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
  includeGuard: IncludeGuardState,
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
      const md = renderBlock(
        child,
        options,
        depth,
        headingNumbers,
        includeGuard,
      ).trim();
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
  includeGuard: IncludeGuardState,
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
      const cellText = renderTableCell(
        cell,
        options,
        depth,
        headingNumbers,
        includeGuard,
      );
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
  includeGuard: IncludeGuardState,
): string {
  if (!children || children.length === 0) return "";
  const parts: string[] = [];
  for (const child of children) {
    const rendered = renderBlock(
      child,
      options,
      depth,
      headingNumbers,
      includeGuard,
    );
    if (rendered !== "") parts.push(rendered);
  }
  return parts.join("\n\n");
}

function renderBlock(
  node: KDocNode,
  options: KdocMarkdownOptions,
  depth: number,
  headingNumbers: Map<string | KDocNode, string>,
  includeGuard: IncludeGuardState = createInitialIncludeGuard(),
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
    case "section":
      return serializeSectionMarkdown({
        body: renderBlocksInternal(
          node.content,
          options,
          depth,
          headingNumbers,
          includeGuard,
        ),
      });

    case "paragraph":
      return inline();

    case "heading": {
      const level = Math.min(
        6,
        Math.max(
          1,
          normalizeHeadingLevel(attrs.level) + includeGuard.headingOffset,
        ),
      );
      const text = inline();
      const isNumbered = attrs.numbering === true;
      const numberKey = headingNumberLookupKey(node, includeGuard.headingScope);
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
        includeGuard,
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
            includeGuard,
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
            includeGuard,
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
            includeGuard,
          );
          return indentContinuationLines(body, marker, "  ");
        })
        .join("\n");
    }

    case "listItem":
    case "taskItem":
    case "step":
      return renderListItemBody(
        node.content,
        options,
        depth,
        headingNumbers,
        includeGuard,
      );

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
          ...resolveImageSrcPolicy(options),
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
      if (resolved.name) {
        const meta = formatAttachmentMeta(
          resolved.mediaType,
          resolved.byteSize,
        );
        const label = meta
          ? `${t.attachment}: ${resolved.name} ${meta}`
          : `${t.attachment}: ${resolved.name}`;
        return `[${escapeBracketText(label)}](${resolved.href})`;
      }
      const meta = formatAttachmentMeta(resolved.mediaType, resolved.byteSize);
      const label = meta ? `${t.attachment} ${meta}` : t.attachment;
      return `[${escapeBracketText(label)}](${resolved.href})`;
    }

    case "table":
      return renderTableMarkdown(
        node,
        options,
        depth,
        headingNumbers,
        includeGuard,
      );

    case "callout": {
      const inner = renderBlocksInternal(
        node.content,
        options,
        depth,
        headingNumbers,
        includeGuard,
      );
      return serializeCalloutMarkdown({
        kind: attrs.kind,
        body: inner,
        firstBlockIsParagraph: node.content?.[0]?.type === "paragraph",
      });
    }

    case "steps": {
      const steps = node.content ?? [];
      return serializeStepsMarkdown({
        steps: steps.map((step) =>
          renderListItemBody(
            step.content,
            options,
            depth,
            headingNumbers,
            includeGuard,
          ),
        ),
      });
    }

    case "tabs": {
      const tabs = node.content ?? [];
      return serializeTabsMarkdown({
        tabs: tabs.map((tab) => ({
          label: tab.attrs?.label,
          body: renderBlocksInternal(
            tab.content,
            options,
            depth,
            headingNumbers,
            includeGuard,
          ),
        })),
      });
    }

    case "tab": {
      return serializeTabsMarkdown({
        tabs: [
          {
            label: attrs.label,
            body: renderBlocksInternal(
              node.content,
              options,
              depth,
              headingNumbers,
              includeGuard,
            ),
          },
        ],
      });
    }

    case "details": {
      return serializeDetailsMarkdown({
        summary: attrs.summary,
        fallbackSummary: t.detailsFallback,
        body: renderBlocksInternal(
          node.content,
          options,
          depth,
          headingNumbers,
          includeGuard,
        ),
      });
    }

    case "columns": {
      const children = Array.isArray(node.content) ? node.content : [];
      const columns = children.filter((child) => child?.type === "column");
      const parts: string[] = [];
      for (const col of columns) {
        const rendered = renderBlock(
          col,
          options,
          depth,
          headingNumbers,
          includeGuard,
        );
        if (rendered) parts.push(rendered);
      }
      return parts.join("\n\n");
    }

    case "column":
      return renderBlocksInternal(
        node.content,
        options,
        depth,
        headingNumbers,
        includeGuard,
      );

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

    case "documentInclude": {
      const blockId = node.id ?? "";
      const maxIncludeDepth = options.maxIncludeDepth ?? MAX_INCLUDE_DEPTH;
      const target = readIncludeTarget(attrs);
      if (!target) {
        return serializeDocumentIncludeMarkdown({
          documentId: "",
          placeholder: t.missingInclude,
        });
      }
      const blocked = checkIncludeCycleOrDepth(
        target,
        includeGuard,
        maxIncludeDepth,
      );
      if (blocked) {
        return serializeDocumentIncludeMarkdown({
          documentId: target.documentId,
          blockId: target.blockId,
          revision: target.revision,
          placeholder: t.missingInclude,
        });
      }
      const resolved = context.resolveInclude?.(blockId, attrs) ?? null;
      if (!resolved) {
        return serializeDocumentIncludeMarkdown({
          documentId: target.documentId,
          blockId: target.blockId,
          revision: target.revision,
          fallbackLabel: t.includeLabel,
        });
      }
      if (resolved.unavailableReason || !Array.isArray(resolved.content)) {
        return serializeDocumentIncludeMarkdown({
          documentId: target.documentId,
          blockId: target.blockId,
          revision: target.revision,
          placeholder: t.missingInclude,
        });
      }
      const scopeToken = blockId || target.refKey;
      const childGuard = advanceIncludeGuard(includeGuard, target, scopeToken);
      const childContext = resolved.context ?? context;
      const includeEmbeddedHeadings = options.includeEmbeddedHeadings !== false;
      const effectiveNumbers = includeEmbeddedHeadings
        ? headingNumbers
        : computeHeadingNumbers(resolved.content, {
            headingOffset: childGuard.headingOffset,
            includeEmbeddedHeadings: true,
            resolveInclude: childContext.resolveInclude,
            maxIncludeDepth,
          });
      const numbersGuard = includeEmbeddedHeadings
        ? childGuard
        : { ...childGuard, headingScope: "" };
      const body = renderBlocksInternal(
        resolved.content,
        { ...options, context: childContext },
        depth + 1,
        effectiveNumbers,
        numbersGuard,
      );
      return serializeDocumentIncludeMarkdown({
        documentId: target.documentId,
        blockId: target.blockId,
        revision: target.revision,
        body,
        fallbackLabel: t.includeLabel,
      });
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
  includeGuard: IncludeGuardState = createInitialIncludeGuard(),
): string {
  if (!nodes || nodes.length === 0) return "";
  const parts: string[] = [];
  for (const node of nodes) {
    const rendered = renderBlock(
      node,
      options,
      depth,
      headingNumbers,
      includeGuard,
    );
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
  const headingNumbers = computeHeadingNumbers(nodes, {
    includeEmbeddedHeadings: options.includeEmbeddedHeadings,
    resolveInclude: options.context?.resolveInclude,
    maxIncludeDepth: options.maxIncludeDepth,
  });
  return renderBlocksInternal(
    nodes,
    options,
    0,
    headingNumbers,
    createInitialIncludeGuard(),
  );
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
  "documentInclude",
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
