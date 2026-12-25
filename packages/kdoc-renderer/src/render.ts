// Single KDoc → HTML presentation layer.
//
// Every surface (editor preview, revision full text, site draft preview and
// the published reader) renders through this module, so a block always has
// the same tag, classes, structure and fallback copy. Hosts only supply data
// resolutions and theme variables; they do not own block markup.

import {
  alignStyle,
  borderCss,
  cellBackgroundStyle,
  highlightBackgroundStyle,
  imageAlign,
  indentStyle,
  isContractColor,
  isContractFontSize,
  isResolvedColwidth,
  safeHref,
  spannedAttribute,
  tableSpan,
  tableWidthStyle,
} from "./contract.ts";
import {
  MAX_INCLUDE_DEPTH,
  type KdocExcerptTarget,
  type KdocRenderContext,
  type KdocRenderOptions,
} from "./context.ts";
import {
  KDOC_ZH_LABELS,
  attachmentKindOf,
  formatAttachmentMeta,
  type KdocUiLabels,
} from "./labels.ts";
import {
  CALLOUT_LABELS,
  EMBED_PROVIDER_LABELS,
  type KDocMark,
  type KDocNode,
} from "./types.ts";
import { highlightCode } from "./highlight.ts";
import { renderLatexToHtml } from "./math.ts";
import { renderMermaidToHtml } from "./mermaid.ts";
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
} from "./resourceAdapter.ts";

export const CODE_WRAP_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="3" y1="6" x2="21" y2="6"/><path d="M3 12h15a3 3 0 1 1 0 6h-4"/><polyline points="16 16 14 18 16 20"/><line x1="3" y1="18" x2="10" y2="18"/></svg>';

export const CODE_COPY_ICON_SVG =
  '<svg data-icon="copy" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';

export const CODE_CHECK_ICON_SVG =
  '<svg data-icon="check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

export const CODE_COLLAPSE_ICON_SVG =
  '<svg data-icon="collapse" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4.5 6l3.5 4 3.5-4z"/></svg>';

export const CODE_CHEVRON_ICON_SVG =
  '<svg data-icon="chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>';

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#039;",
};

/** Escape text and attribute values; the renderer never emits raw content. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

const styleAttr = (declarations: (string | null)[]): string => {
  const present = declarations.filter((entry): entry is string => !!entry);
  return present.length ? ` style="${escapeHtml(present.join("; "))}"` : "";
};

const idAttr = (node: KDocNode, options: KdocRenderOptions): string => {
  const parts: string[] = [];
  if (node.id) {
    if (options.emitIds !== false)
      parts.push(`id="${escapeHtml((options.idPrefix ?? "") + node.id)}"`);
    if (options.emitBlockIds !== false)
      parts.push(`data-block-id="${escapeHtml(node.id)}"`);
  }
  return parts.length ? " " + parts.join(" ") : "";
};

const labelsOf = (options: KdocRenderOptions): KdocUiLabels =>
  options.labels ?? KDOC_ZH_LABELS;

const missing = (node: KDocNode, options: KdocRenderOptions, text: string) =>
  `<div${idAttr(node, options)} class="kdoc-missing">${escapeHtml(text)}</div>`;

/* ----------------------------------------------------------------- inline */

function renderMarks(
  text: string,
  marks: KDocMark[] | undefined,
  blockHref?: KdocRenderOptions["blockHref"],
  suppressLinks = false,
): string {
  let result = text;
  for (const mark of marks ?? []) {
    const attrs = mark.attrs ?? {};
    switch (mark.type) {
      case "bold":
      case "strong":
        result = `<strong>${result}</strong>`;
        break;
      case "italic":
      case "em":
        result = `<em>${result}</em>`;
        break;
      case "underline":
        result = `<u>${result}</u>`;
        break;
      case "strike":
        result = `<s>${result}</s>`;
        break;
      case "code":
        result = `<code class="kdoc-inline-code">${result}</code>`;
        break;
      case "highlight": {
        const style = highlightBackgroundStyle(attrs);
        result = `<mark class="kdoc-mark"${style ? ` style="${escapeHtml(style)}"` : ""}>${result}</mark>`;
        break;
      }
      case "textStyle": {
        const style = styleAttr([
          isContractColor(attrs.color) ? `color: ${attrs.color}` : null,
          isContractFontSize(attrs.fontSize)
            ? `font-size: ${attrs.fontSize}px`
            : null,
        ]);
        result = style
          ? `<span class="kdoc-text-style"${style}>${result}</span>`
          : result;
        break;
      }
      case "link": {
        if (suppressLinks) break;
        const safe = safeHref(attrs.href);
        const href =
          safe?.startsWith("#") && blockHref ? blockHref(safe.slice(1)) : safe;
        result = href
          ? `<a class="kdoc-link" href="${escapeHtml(href)}" rel="noopener noreferrer">${result}</a>`
          : result;
        break;
      }
      default:
        break;
    }
  }
  return result;
}

/** Inline children of a block. Unknown inline nodes render as their text. */
export function renderInline(
  nodes: KDocNode[] | undefined,
  blockHref?: KdocRenderOptions["blockHref"],
  resolveDocumentLink?: (
    attrs: Record<string, unknown>,
    occurrenceId: string,
  ) => ReturnType<NonNullable<KdocRenderContext["resolveDocument"]>>,
  suppressLinks = false,
): string {
  let html = "";
  let text = "";
  let active: KDocMark | undefined;
  const flushLink = () => {
    const attrs = active?.attrs;
    const id = attrs?.occurrenceId;
    const href =
      !suppressLinks && attrs && typeof id === "string"
        ? resolveDocumentLink?.(attrs, id)?.href
        : undefined;
    // Snapshot resolvers supply only same-origin routes. Keep formatting if a
    // host has no binding (revision history, an older preview, etc.).
    if (href && /^(?:\/(?!\/)|#\/)[^\\\s<>"]*$/.test(href)) {
      const route = escapeHtml(href);
      html += `<a class="kdoc-link" href="${route}" data-kdoc-route="${route}">${text}</a>`;
    } else {
      html += text;
    }
    text = "";
  };
  const children = nodes ?? [];
  for (const node of children) {
    const link =
      node.type === "text"
        ? node.marks?.find((mark) => mark.type === "documentLink")
        : undefined;
    if (link?.attrs?.occurrenceId !== active?.attrs?.occurrenceId) {
      flushLink();
      active = link;
    }
    if (active) {
      text += renderMarks(
        escapeHtml(node.text ?? ""),
        node.marks,
        blockHref,
        suppressLinks,
      );
      continue;
    }
    if (node.type === "hardBreak") {
      html += "<br />";
    } else if (node.type === "mention") {
      html += '<span class="kdoc-mention" aria-label="提及">@</span>';
    } else if (node.type === "inlineMath") {
      const latex =
        typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
      const rendered = renderLatexToHtml(latex, { displayMode: false });
      const inner =
        rendered.html ||
        `<code class="kdoc-math-error">${escapeHtml(latex)}</code>`;
      html += `<span class="kdoc-math-inline" data-latex="${escapeHtml(latex)}"${
        rendered.ok ? "" : ' data-math-error="true"'
      }>${inner}</span>`;
    } else {
      html += renderMarks(
        escapeHtml(node.text ?? ""),
        node.marks,
        blockHref,
        suppressLinks,
      );
    }
  }
  flushLink();
  return html;
}

/* ----------------------------------------------------------------- blocks */

function codeText(node: KDocNode): string {
  return (node.content ?? []).map((child) => child.text ?? "").join("\n");
}

function tableColumns(rows: KDocNode[]): (number | null)[] {
  const occupied = new Set<string>();
  const columns: (number | null)[] = [];
  const exact = new Set<number>();
  let maxCols = 0;

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    let colIndex = 0;
    for (const cell of rows[rowIndex]?.content ?? []) {
      while (occupied.has(`${rowIndex}:${colIndex}`)) colIndex += 1;
      const colspan = tableSpan(cell.attrs?.colspan) ?? 1;
      const rowspan = tableSpan(cell.attrs?.rowspan) ?? 1;
      for (let dr = 0; dr < rowspan; dr += 1) {
        for (let dc = 0; dc < colspan; dc += 1) {
          occupied.add(`${rowIndex + dr}:${colIndex + dc}`);
        }
      }
      if (colIndex + colspan > maxCols) maxCols = colIndex + colspan;
      while (columns.length < maxCols) columns.push(null);

      const widths = isResolvedColwidth(cell.attrs?.colwidth)
        ? cell.attrs!.colwidth
        : null;
      if (widths && widths.length === colspan) {
        for (let dc = 0; dc < colspan; dc += 1) {
          const target = colIndex + dc;
          if (colspan === 1) {
            if (!exact.has(target)) {
              columns[target] = widths[dc];
              exact.add(target);
            }
          } else if (columns[target] === null) {
            columns[target] = widths[dc];
          }
        }
      }
      colIndex += colspan;
    }
  }
  return columns;
}

const SAFE_CLASS_TOKEN_RE = /^[A-Za-z0-9_-]+$/;
const SAFE_ATTR_NAME_RE = /^[A-Za-z_:][A-Za-z0-9_.:-]*$/;

function applyBlockDecoration(
  html: string,
  node: KDocNode,
  options: KdocRenderOptions,
  depth: number,
  path: string,
): string {
  if (!options.decorateBlock || !html) return html;
  const decoration = options.decorateBlock(node, { depth, path });
  if (!decoration) return html;

  let out = html;
  const extraClasses =
    typeof decoration.className === "string"
      ? decoration.className
          .split(/\s+/)
          .filter((token) => SAFE_CLASS_TOKEN_RE.test(token))
      : [];
  const extraAttrs: string[] = [];
  if (decoration.attrs && typeof decoration.attrs === "object") {
    for (const [name, value] of Object.entries(decoration.attrs)) {
      if (
        !SAFE_ATTR_NAME_RE.test(name) ||
        /^on/i.test(name) ||
        name.toLowerCase() === "class"
      ) {
        continue;
      }
      if (value === undefined || value === null) continue;
      extraAttrs.push(`${name}="${escapeHtml(String(value))}"`);
    }
  }

  const openTagEnd = out.indexOf(">");
  if (openTagEnd > 0 && out.startsWith("<")) {
    let openTag = out.slice(0, openTagEnd + 1);
    const rest = out.slice(openTagEnd + 1);
    const isSelfClosing = openTag.endsWith("/>");
    if (extraClasses.length > 0) {
      if (/\bclass="([^"]*)"/.test(openTag)) {
        openTag = openTag.replace(
          /\bclass="([^"]*)"/,
          (_m, existing: string) =>
            `class="${existing ? `${existing} ` : ""}${extraClasses.join(" ")}"`,
        );
      } else {
        const insertAt = isSelfClosing
          ? openTag.length - 2
          : openTag.length - 1;
        openTag =
          openTag.slice(0, insertAt) +
          ` class="${extraClasses.join(" ")}"` +
          openTag.slice(insertAt);
      }
    }
    if (extraAttrs.length > 0) {
      const insertAt = isSelfClosing ? openTag.length - 2 : openTag.length - 1;
      openTag =
        openTag.slice(0, insertAt) +
        " " +
        extraAttrs.join(" ") +
        openTag.slice(insertAt);
    }
    out = openTag + rest;
  }

  const headerSlot =
    typeof decoration.headerHtml === "string" &&
    decoration.headerHtml.length > 0
      ? `<div class="kdoc-block-header">${decoration.headerHtml}</div>`
      : "";
  const footerSlot =
    typeof decoration.footerHtml === "string" &&
    decoration.footerHtml.length > 0
      ? `<div class="kdoc-block-footer">${decoration.footerHtml}</div>`
      : "";

  if (!headerSlot && !footerSlot) return out;

  const updatedOpenEnd = out.indexOf(">");
  const isSelfClosing =
    updatedOpenEnd > 0 && out.slice(0, updatedOpenEnd + 1).endsWith("/>");
  if (isSelfClosing) {
    return `<div class="kdoc-block-decorated">${headerSlot}${out}${footerSlot}</div>`;
  }
  const closeIdx = out.lastIndexOf("</");
  if (updatedOpenEnd > 0 && closeIdx > updatedOpenEnd) {
    return (
      out.slice(0, updatedOpenEnd + 1) +
      headerSlot +
      out.slice(updatedOpenEnd + 1, closeIdx) +
      footerSlot +
      out.slice(closeIdx)
    );
  }
  return `<div class="kdoc-block-decorated">${headerSlot}${out}${footerSlot}</div>`;
}

function renderCell(
  cell: KDocNode,
  options: KdocRenderOptions,
  path: string,
  headingNumbers: Map<string | KDocNode, string>,
  includeGuard: IncludeGuardState,
): string {
  const attrs = cell.attrs ?? {};
  const header = cell.type === "tableHeader";
  const tag = header ? "th" : "td";
  const colspan = spannedAttribute(attrs.colspan);
  const rowspan = spannedAttribute(attrs.rowspan);
  const style = styleAttr([
    cellBackgroundStyle(attrs.backgroundColor, attrs.backgroundOpacity),
    borderCss(attrs),
  ]);
  return `<${tag}${header ? ' scope="col"' : ""}${
    colspan ? ` colspan="${colspan}"` : ""
  }${rowspan ? ` rowspan="${rowspan}"` : ""} class="${
    header ? "kdoc-th" : "kdoc-td"
  }"${style}>${renderBlocksWithNumbers(cell.content, options, 0, path, headingNumbers, includeGuard)}</${tag}>`;
}

function imageSize(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 2000
    ? value
    : null;
}

function embedHref(attrs: Record<string, unknown>): string | null {
  const resourceId = String(attrs.resourceId ?? "");
  if (attrs.provider === "youtube" && /^[A-Za-z0-9_-]{11}$/.test(resourceId))
    return `https://www.youtube.com/watch?v=${encodeURIComponent(resourceId)}`;
  if (attrs.provider === "vimeo" && /^[1-9][0-9]{0,11}$/.test(resourceId))
    return `https://vimeo.com/${encodeURIComponent(resourceId)}`;
  return null;
}

/* ------------------------------------------------------- excerpt marker */

/** Same-origin route guard shared with inline document links (ADR-055 §4). */
const SAME_ORIGIN_ROUTE = /^(?:\/(?!\/)|#\/)[^\\\s<>"]*$/;

const EXCERPT_PREVIEW_LENGTH = 160;

/** Flat text of a frozen excerpt subtree, used for the marker's one-line hint. */
function excerptPreviewText(nodes: KDocNode[] | undefined): string {
  let text = "";
  for (const node of nodes ?? []) {
    if (node.type === "text") text += node.text ?? "";
    else if (node.type === "hardBreak") text += " ";
    else if (node.type === "inlineMath") {
      const latex =
        typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
      if (latex) text += `$${latex}$`;
    } else if (node.type === "mathBlock") {
      const latex =
        typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
      if (latex) text += `$$${latex}$$`;
    } else if (node.type === "mermaidBlock") {
      const code = typeof node.attrs?.code === "string" ? node.attrs.code : "";
      if (code) text += `[Mermaid] ${code}`;
    } else if (node.type === "drawingBlock") {
      const title =
        typeof node.attrs?.title === "string" ? node.attrs.title.trim() : "";
      text += title ? `[画板] ${title}` : "[画板]";
    }
    if (node.content?.length) text += excerptPreviewText(node.content);
  }
  return text.replace(/\s+/g, " ").trim();
}

/**
 * ADR-055 §4: an available documentRef excerpt renders as a marker plus a
 * floating layer. The layer content is rendered with block identities and
 * links stripped, so no frozen block id enters the host page's id space and no
 * jump is generated from inside the excerpt.
 */
function renderExcerptMarker(
  node: KDocNode,
  excerptTarget: KdocExcerptTarget,
  options: KdocRenderOptions,
  href: string | undefined,
): string {
  const popoverId = `${options.idPrefix ?? ""}kdoc-ref-popover-${node.id}`;
  const preview = excerptPreviewText(excerptTarget.content);
  const previewText =
    preview.length > EXCERPT_PREVIEW_LENGTH
      ? `${preview.slice(0, EXCERPT_PREVIEW_LENGTH)}…`
      : preview;
  const body = renderBlocks(excerptTarget.content, {
    emitIds: false,
    emitBlockIds: false,
    suppressLinks: true,
  });
  const t = labelsOf(options);
  const title = escapeHtml(excerptTarget.title);
  const open =
    href && SAME_ORIGIN_ROUTE.test(href)
      ? `<a class="kdoc-ref-open" href="${escapeHtml(href)}">${escapeHtml(t.openOriginal)}</a>`
      : "";
  return `<div${idAttr(node, options)} class="kdoc-ref-wrapper"><button type="button" class="kdoc-ref-marker" aria-haspopup="dialog" aria-expanded="false" aria-controls="${escapeHtml(
    popoverId,
  )}"><span class="kdoc-ref-badge">${escapeHtml(t.excerptBadge)}</span><span class="kdoc-ref-text"><span class="kdoc-ref-title">${title}</span><span class="kdoc-ref-preview">${escapeHtml(
    previewText || t.excerptEmpty,
  )}</span></span><span class="kdoc-ref-arrow" aria-hidden="true">⌄</span></button><div id="${escapeHtml(
    popoverId,
  )}" class="kdoc-ref-popover" role="dialog" aria-label="${escapeHtml(
    t.excerptDialog(excerptTarget.title),
  )}" tabindex="-1" hidden><div class="kdoc-ref-popover-head"><span class="kdoc-ref-popover-title">${title}</span><span class="kdoc-ref-source">${escapeHtml(
    t.excerptSource(excerptTarget.revision, excerptTarget.locale),
  )}</span><button type="button" class="kdoc-ref-close" data-kdoc-ref-close aria-label="${escapeHtml(t.closeExcerpt)}">×</button></div><div class="kdoc-ref-popover-body kdoc-body">${body}</div>${open}</div></div>`;
}

/** One tab panel. 节内 h3 标题在 tabs 容器里由顶栏替代（样式层隐藏），
 * 但保留标记让单独渲染的兜底路径仍有可读标题。 */
function renderTab(
  tab: KDocNode,
  options: KdocRenderOptions,
  depth: number,
  path: string,
  hidden: boolean,
  headingNumbers: Map<string | KDocNode, string>,
  includeGuard: IncludeGuardState,
): string {
  const label = typeof tab.attrs?.label === "string" ? tab.attrs.label : "";
  return `<section${idAttr(tab, options)} class="kdoc-tab" role="tabpanel"${
    hidden ? " hidden" : ""
  } aria-label="${escapeHtml(
    label,
  )}"><h3 class="kdoc-tab-label">${escapeHtml(label)}</h3>${renderBlocksWithNumbers(
    tab.content,
    options,
    depth,
    path,
    headingNumbers,
    includeGuard,
  )}</section>`;
}

/** One block. `depth` is the current snippet nesting depth. */
function renderBlock(
  node: KDocNode,
  options: KdocRenderOptions,
  depth: number,
  path: string,
  headingNumbers: Map<string | KDocNode, string>,
  includeGuard: IncludeGuardState,
): string {
  const html = renderBlockInner(
    node,
    options,
    depth,
    path,
    headingNumbers,
    includeGuard,
  );
  return applyBlockDecoration(html, node, options, depth, path);
}

function renderBlockInner(
  node: KDocNode,
  options: KdocRenderOptions,
  depth: number,
  path: string,
  headingNumbers: Map<string | KDocNode, string>,
  includeGuard: IncludeGuardState,
): string {
  const attrs = node.attrs ?? {};
  const context: KdocRenderContext = options.context ?? {};
  const inline = () =>
    renderInline(
      node.content ??
        (node.text !== undefined ? [{ type: "text", text: node.text }] : []),
      options.blockHref,
      node.id
        ? (attrs, id) => context.resolveDocument?.(node.id!, attrs, id) ?? null
        : undefined,
      options.suppressLinks === true,
    );

  switch (node.type) {
    case "section":
      return `<section${idAttr(node, options)} class="kdoc-section">${renderBlocksWithNumbers(
        node.content,
        options,
        depth,
        path,
        headingNumbers,
        includeGuard,
      )}</section>`;

    case "paragraph":
      return `<p${idAttr(node, options)} class="kdoc-p"${styleAttr([
        alignStyle(attrs.align),
        indentStyle(attrs.indent),
      ])}>${inline()}</p>`;

    case "heading": {
      const level = Math.min(
        6,
        Math.max(
          1,
          normalizeHeadingLevel(attrs.level) + includeGuard.headingOffset,
        ),
      );
      const isNumbered = attrs.numbering === true;
      const numberingStart =
        isNumbered &&
        typeof attrs.numberingStart === "number" &&
        Number.isSafeInteger(attrs.numberingStart) &&
        attrs.numberingStart >= 1
          ? attrs.numberingStart
          : null;
      const numberKey = headingNumberLookupKey(node, includeGuard.headingScope);
      const headingNumber = isNumbered
        ? headingNumbers.get(numberKey)
        : undefined;
      const numberingAttrs = isNumbered
        ? ` data-heading-numbering="true"${
            numberingStart !== null
              ? ` data-heading-numbering-start="${numberingStart}"`
              : ""
          }`
        : "";
      const numberPrefix = headingNumber
        ? `<span class="kdoc-heading-number">${escapeHtml(headingNumber)}</span>`
        : "";
      return `<h${level}${idAttr(node, options)} class="kdoc-heading kdoc-h${level}"${numberingAttrs}${styleAttr(
        [alignStyle(attrs.align), indentStyle(attrs.indent)],
      )}>${numberPrefix}${inline()}</h${level}>`;
    }

    case "blockquote":
      return `<blockquote${idAttr(node, options)} class="kdoc-blockquote">${renderBlocksWithNumbers(
        node.content,
        options,
        depth,
        path,
        headingNumbers,
        includeGuard,
      )}</blockquote>`;

    case "codeBlock": {
      const language =
        typeof attrs.language === "string" &&
        /^[A-Za-z0-9_+.#-]{1,64}$/.test(attrs.language)
          ? attrs.language
          : "";
      const wrap = attrs.wrap === true;
      const collapsed = attrs.collapsed === true;
      const title =
        typeof attrs.title === "string" ? attrs.title.slice(0, 200) : "";
      const height =
        typeof attrs.height === "number" &&
        Number.isInteger(attrs.height) &&
        attrs.height >= 80 &&
        attrs.height <= 2000
          ? attrs.height
          : undefined;
      const labels = labelsOf(options);
      const wrapLabel = wrap ? labels.unwrapCode : labels.wrapCode;
      const collapseLabel = collapsed ? labels.expandCode : labels.collapseCode;
      const titleHtml = title
        ? `<span class="kdoc-code-title">${escapeHtml(title)}</span>`
        : "";
      return `<figure${idAttr(node, options)} class="kdoc-code"${
        language ? ` data-language="${escapeHtml(language)}"` : ""
      }${wrap ? ' data-wrap="true"' : ""}${
        collapsed ? ' data-collapsed="true"' : ""
      }${title ? ` data-title="${escapeHtml(title)}"` : ""}${
        height !== undefined ? ` data-height="${height}"` : ""
      }><figcaption class="kdoc-code-bar"><div class="kdoc-code-bar-left"><button type="button" class="kdoc-code-btn kdoc-code-collapse-btn" data-collapse-code aria-expanded="${
        collapsed ? "false" : "true"
      }" aria-label="${escapeHtml(collapseLabel)}" title="${escapeHtml(
        collapseLabel,
      )}" data-collapse-label="${escapeHtml(
        labels.collapseCode,
      )}" data-expand-label="${escapeHtml(
        labels.expandCode,
      )}">${CODE_COLLAPSE_ICON_SVG}</button>${titleHtml}</div><div class="kdoc-code-actions"><span class="kdoc-code-lang">${escapeHtml(
        language || labels.codeFallback,
      )}</span><span class="kdoc-code-sep" aria-hidden="true"></span><button type="button" class="kdoc-code-btn kdoc-wrap" data-wrap-code aria-pressed="${
        wrap ? "true" : "false"
      }" aria-label="${escapeHtml(wrapLabel)}" title="${escapeHtml(
        wrapLabel,
      )}" data-wrap-label="${escapeHtml(
        labels.wrapCode,
      )}" data-unwrap-label="${escapeHtml(
        labels.unwrapCode,
      )}">${CODE_WRAP_ICON_SVG}</button><button type="button" class="kdoc-code-btn kdoc-copy" data-copy-code aria-label="${escapeHtml(
        labels.copyCodeAria,
      )}" title="${escapeHtml(labels.copyCode)}" data-copy-label="${escapeHtml(
        labels.copyCode,
      )}" data-copied-label="${escapeHtml(
        labels.copiedCode,
      )}">${CODE_COPY_ICON_SVG}${CODE_CHECK_ICON_SVG}</button></div></figcaption><pre class="kdoc-code-scroll" tabindex="0"${
        height !== undefined ? ` style="height: ${height}px"` : ""
      }><code class="kdoc-code-text">${highlightCode(
        codeText(node),
        language,
      )}</code></pre></figure>`;
    }

    case "divider":
      return `<hr${idAttr(node, options)} class="kdoc-divider" />`;

    case "bulletList":
      return `<ul${idAttr(node, options)} class="kdoc-list">${renderBlocksWithNumbers(
        node.content,
        options,
        depth,
        path,
        headingNumbers,
        includeGuard,
      )}</ul>`;

    case "orderedList": {
      const start =
        typeof attrs.start === "number" &&
        Number.isInteger(attrs.start) &&
        attrs.start >= 1
          ? attrs.start
          : 1;
      return `<ol${idAttr(node, options)} class="kdoc-list kdoc-list-ordered" start="${start}">${renderBlocksWithNumbers(
        node.content,
        options,
        depth,
        path,
        headingNumbers,
        includeGuard,
      )}</ol>`;
    }

    case "listItem":
      return `<li${idAttr(node, options)} class="kdoc-list-item">${renderBlocksWithNumbers(
        node.content,
        options,
        depth,
        path,
        headingNumbers,
        includeGuard,
      )}</li>`;

    case "taskList":
      return `<ul${idAttr(node, options)} class="kdoc-tasklist">${renderBlocksWithNumbers(
        node.content,
        options,
        depth,
        path,
        headingNumbers,
        includeGuard,
      )}</ul>`;

    case "taskItem": {
      const checked = attrs.checked === true;
      return `<li${idAttr(node, options)} class="kdoc-task" data-checked="${
        checked ? "true" : "false"
      }"><input type="checkbox" class="kdoc-task-checkbox" disabled${
        checked ? " checked" : ""
      } aria-label="${escapeHtml(
        checked ? labelsOf(options).taskDone : labelsOf(options).taskOpen,
      )}"><div class="kdoc-task-body">${renderBlocksWithNumbers(
        node.content,
        options,
        depth,
        path,
        headingNumbers,
        includeGuard,
      )}</div></li>`;
    }

    case "step":
      return `<li${idAttr(node, options)} class="kdoc-step">${renderBlocksWithNumbers(
        node.content,
        options,
        depth,
        path,
        headingNumbers,
        includeGuard,
      )}</li>`;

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
      if (!resolved)
        return missing(node, options, labelsOf(options).missingImage);
      const alt =
        attrs.altText !== undefined ? String(attrs.altText) : resolved.alt;
      const width = imageSize(attrs.width);
      const height = imageSize(attrs.height);
      const align = imageAlign(attrs.align);
      const figureStyle =
        align === "left" ? "" : ` style="text-align: ${align}"`;
      const size: string[] = [];
      if (width !== null) size.push(`width: ${width}px`);
      if (height !== null) size.push(`height: ${height}px`);
      return `<figure${idAttr(node, options)} class="kdoc-image"${figureStyle}><img class="kdoc-image-img" src="${escapeHtml(
        resolved.src,
      )}" alt="${escapeHtml(alt)}" loading="lazy"${
        size.length ? ` style="${size.join("; ")}"` : ""
      }>${
        alt
          ? `<figcaption class="kdoc-image-caption">${escapeHtml(alt)}</figcaption>`
          : ""
      }</figure>`;
    }

    case "attachment": {
      const blockId = node.id ?? "";
      const resolved = blockId
        ? (context.resolveAttachment?.(blockId, attrs) ?? null)
        : null;
      if (!resolved)
        return missing(node, options, labelsOf(options).missingAttachment);
      const label = labelsOf(options).attachment;
      const metaText = formatAttachmentMeta(
        resolved.mediaType,
        resolved.byteSize,
      );
      const kind = attachmentKindOf(resolved.mediaType);
      const nameHtml = resolved.name
        ? `<span class="kdoc-attachment-name">${escapeHtml(resolved.name)}</span>`
        : "";
      const metaHtml = metaText
        ? `<span class="kdoc-attachment-meta">${escapeHtml(metaText)}</span>`
        : "";
      const bodyInner = `${nameHtml}${metaHtml}`;
      return `<a${idAttr(node, options)} class="kdoc-attachment" data-attachment-kind="${escapeHtml(
        kind,
      )}" href="${escapeHtml(resolved.href)}" download><span class="kdoc-attachment-header"><span class="kdoc-attachment-icon" aria-hidden="true"></span><span class="kdoc-attachment-label">${escapeHtml(
        label,
      )}</span></span>${
        bodyInner
          ? `<span class="kdoc-attachment-body">${bodyInner}</span>`
          : ""
      }</a>`;
    }

    case "table": {
      const rows = node.content ?? [];
      const columns = tableColumns(rows);
      const hasWidths = columns.some((width) => width !== null);
      const colgroup = hasWidths
        ? `<colgroup>${columns
            .map((width) =>
              width === null ? "<col>" : `<col style="width: ${width}px">`,
            )
            .join("")}</colgroup>`
        : "";
      const widthCss = tableWidthStyle(columns);
      const tableStyle = styleAttr([widthCss, borderCss(attrs)]);
      const sizedAttr = widthCss ? ' data-table-sized="true"' : "";
      return `<div class="kdoc-table-scroll" tabindex="0"><table${idAttr(
        node,
        options,
      )} class="kdoc-table"${sizedAttr}${tableStyle}>${colgroup}<tbody>${rows
        .map((row, rowIndex) => {
          const rowPath = path + "/content/" + rowIndex;
          return `<tr class="kdoc-tr">${(row.content ?? [])
            .map((cell, cellIndex) =>
              renderCell(
                cell,
                options,
                rowPath + "/content/" + cellIndex,
                headingNumbers,
                includeGuard,
              ),
            )
            .join("")}</tr>`;
        })
        .join("")}</tbody></table></div>`;
    }

    case "callout": {
      const kind =
        typeof attrs.kind === "string" && CALLOUT_LABELS[attrs.kind]
          ? attrs.kind
          : "info";
      const t = labelsOf(options);
      return `<aside${idAttr(node, options)} class="kdoc-callout" data-kind="${kind}"><div class="kdoc-callout-title">${escapeHtml(
        t.callouts[kind] ?? CALLOUT_LABELS[kind],
      )}</div><div class="kdoc-callout-body">${renderBlocksWithNumbers(
        node.content,
        options,
        depth,
        path,
        headingNumbers,
        includeGuard,
      )}</div></aside>`;
    }

    case "steps":
      return `<ol${idAttr(node, options)} class="kdoc-steps">${renderBlocksWithNumbers(
        node.content,
        options,
        depth,
        path,
        headingNumbers,
        includeGuard,
      )}</ol>`;

    case "tabs": {
      // 横向页签：页签标题统一收进顶部栏，正文面板纵向排列；默认显示第一
      // 个页签，其余面板折叠（hidden）。行为层见 attachKdocTabs——编辑器
      // NodeView 与读者端脚本共享同一份静态结构与状态语义。
      const tabs = node.content ?? [];
      const bar = tabs
        .map((tab, index) => {
          const label =
            typeof tab.attrs?.label === "string" ? tab.attrs.label : "";
          const selected = index === 0;
          const panelId =
            tab.id && options.emitIds !== false
              ? (options.idPrefix ?? "") + tab.id
              : "";
          return `<button type="button" class="kdoc-tab-btn" role="tab" data-kdoc-tab="${index}" aria-selected="${
            selected ? "true" : "false"
          }"${selected ? "" : ' tabindex="-1"'}${
            panelId ? ` aria-controls="${escapeHtml(panelId)}"` : ""
          }>${escapeHtml(label)}</button>`;
        })
        .join("");
      const panels = tabs
        .map(
          (tab, index) =>
            `${renderTab(
              tab,
              options,
              depth,
              path + "/content/" + index,
              index !== 0,
              headingNumbers,
              includeGuard,
            )}`,
        )
        .join("\n");
      return `<div${idAttr(node, options)} class="kdoc-tabs" data-kdoc-tabs=""><div class="kdoc-tabs-bar" role="tablist">${bar}</div><div class="kdoc-tabs-panels">${panels}</div></div>`;
    }

    case "tab":
      // 脱离 tabs 容器的兜底渲染（冻结摘录局部树等）：标题留在节内。
      return renderTab(
        node,
        options,
        depth,
        path,
        false,
        headingNumbers,
        includeGuard,
      );

    case "details": {
      const summary =
        typeof attrs.summary === "string"
          ? attrs.summary
          : labelsOf(options).detailsFallback;
      return `<details${idAttr(node, options)} class="kdoc-details"><summary class="kdoc-details-summary">${escapeHtml(
        summary,
      )}</summary>${renderBlocksWithNumbers(
        node.content,
        options,
        depth,
        path,
        headingNumbers,
        includeGuard,
      )}</details>`;
    }

    case "columns": {
      const children = Array.isArray(node.content) ? node.content : [];
      const colItems = children
        .map((child, index) => ({ child, index }))
        .filter(({ child }) => child?.type === "column");
      const rawGap =
        typeof attrs.gap === "number" && Number.isFinite(attrs.gap)
          ? Math.max(0, Math.min(64, Math.round(attrs.gap)))
          : null;
      const gapValue = rawGap ?? 16;
      const template = colItems
        .map(({ child }) => {
          const w = child.attrs?.width;
          if (
            typeof w === "number" &&
            Number.isFinite(w) &&
            w >= 10 &&
            w <= 90
          ) {
            return `minmax(0, ${Math.round(w)}fr)`;
          }
          return "minmax(0, 1fr)";
        })
        .join(" ");
      const inner = colItems
        .map(({ child, index }) =>
          renderBlock(
            child,
            options,
            depth,
            path + "/content/" + index,
            headingNumbers,
            includeGuard,
          ),
        )
        .join("\n");
      const gapAttr = rawGap !== null ? ` data-gap="${rawGap}"` : "";
      const styleParts = [
        template ? `grid-template-columns: ${template}` : "",
        `gap: ${gapValue}px`,
      ].filter(Boolean);
      return `<div${idAttr(node, options)} class="kdoc-columns" data-columns-count="${colItems.length}"${gapAttr} style="${styleParts.join("; ")}">${inner}</div>`;
    }

    case "column": {
      const rawWidth =
        typeof attrs.width === "number" &&
        Number.isFinite(attrs.width) &&
        attrs.width >= 10 &&
        attrs.width <= 90
          ? Math.round(attrs.width)
          : null;
      const widthAttr =
        rawWidth !== null ? ` data-column-width="${rawWidth}"` : "";
      return `<div${idAttr(node, options)} class="kdoc-column"${widthAttr}>${renderBlocksWithNumbers(
        node.content,
        options,
        depth,
        path,
        headingNumbers,
        includeGuard,
      )}</div>`;
    }

    case "snippetRef": {
      const blockId = node.id ?? "";
      const maxDepth = options.maxSnippetDepth ?? 32;
      const resolved = blockId
        ? (context.resolveSnippet?.(blockId, attrs) ?? null)
        : null;
      if (!resolved || depth >= maxDepth)
        return missing(node, options, labelsOf(options).missingSnippet);
      return `<div${idAttr(node, options)} class="kdoc-snippet"><div class="kdoc-snippet-label">${escapeHtml(
        labelsOf(options).snippetLabel,
      )}</div><div class="kdoc-snippet-body">${renderBlocks(
        resolved.content,
        { ...options, context: resolved.context },
        depth + 1,
        resolved.pointerPrefix ?? "",
      )}</div></div>`;
    }

    case "documentRef": {
      const blockId = node.id ?? "";
      // Publication V2 freezes one excerpt for every documentRef. It takes
      // precedence over the V1 card so a host that supplies both still renders
      // the frozen content; a missing/unavailable excerpt is neutral and never
      // leaks the target identity.
      const excerpt = blockId
        ? (context.resolveExcerpt?.(blockId) ?? null)
        : null;
      if (excerpt) {
        if (!excerpt.available || !excerpt.target)
          return `<div${idAttr(node, options)} class="kdoc-missing">${escapeHtml(
            labelsOf(options).missingExcerpt,
          )}</div>`;
        return renderExcerptMarker(node, excerpt.target, options, excerpt.href);
      }
      const resolved = blockId
        ? (context.resolveDocument?.(blockId, attrs) ?? null)
        : null;
      if (!resolved)
        return missing(node, options, labelsOf(options).missingDocument);
      return `<a${idAttr(node, options)} class="kdoc-ref-card" href="${escapeHtml(
        resolved.href,
      )}" data-kdoc-route="${escapeHtml(
        resolved.href,
      )}"><span class="kdoc-ref-badge">${escapeHtml(
        labelsOf(options).relatedDocument,
      )}</span><span class="kdoc-ref-title">${escapeHtml(
        resolved.title,
      )}</span><span class="kdoc-ref-arrow" aria-hidden="true">→</span></a>`;
    }

    case "documentInclude": {
      const blockId = node.id ?? "";
      const maxIncludeDepth = options.maxIncludeDepth ?? MAX_INCLUDE_DEPTH;
      const target = readIncludeTarget(attrs);
      if (!target) {
        return missing(node, options, labelsOf(options).missingInclude);
      }
      const blocked = checkIncludeCycleOrDepth(
        target,
        includeGuard,
        maxIncludeDepth,
      );
      if (blocked) {
        return missing(node, options, labelsOf(options).missingInclude);
      }
      const resolved = context.resolveInclude?.(blockId, attrs) ?? null;
      if (
        !resolved ||
        resolved.unavailableReason ||
        !Array.isArray(resolved.content)
      ) {
        return missing(node, options, labelsOf(options).missingInclude);
      }
      const scopeToken = blockId || path;
      const childGuard = advanceIncludeGuard(includeGuard, target, scopeToken);
      const childContext = resolved.context ?? context;
      const childOptions: KdocRenderOptions = {
        ...options,
        context: childContext,
        emitIds: false,
        emitBlockIds: false,
      };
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
      const innerHtml = renderBlocksWithNumbers(
        resolved.content,
        childOptions,
        depth + 1,
        resolved.pointerPrefix ?? "",
        effectiveNumbers,
        numbersGuard,
      );
      const headAttr = target.blockId
        ? ` data-include-block-id="${escapeHtml(target.blockId)}"`
        : "";
      const revAttr =
        target.revision !== undefined
          ? ` data-include-revision="${target.revision}"`
          : "";
      const offsetAttr =
        target.headingOffset > 0
          ? ` data-heading-offset="${target.headingOffset}"`
          : "";
      const titleHtml = resolved.title
        ? `<div class="kdoc-include-head"><span class="kdoc-include-title">${escapeHtml(
            resolved.title,
          )}</span></div>`
        : "";
      return `<div${idAttr(node, options)} class="kdoc-include" data-include-document-id="${escapeHtml(
        target.documentId,
      )}"${headAttr}${revAttr}${offsetAttr}>${titleHtml}<div class="kdoc-include-body">${innerHtml}</div></div>`;
    }

    case "apiRef": {
      const blockId = node.id ?? "";
      const resolved = context.resolveApiRef?.(blockId, attrs) ?? null;
      if (!resolved) {
        return missing(node, options, labelsOf(options).apiRefUnavailable);
      }
      const badge = (resolved.method ?? "").trim().toUpperCase() || "API";
      const pathOrOp = resolved.path?.trim() || resolved.operationId;
      const opNote =
        resolved.path?.trim() && resolved.operationId
          ? resolved.operationId
          : "";
      const summary = resolved.summary?.trim() ?? "";
      const meta = [opNote, summary].filter(Boolean).join(" — ");
      // Reader HTML must not carry the internal definition id; editor/preview
      // surfaces can opt in to keep it on their own ref cards.
      const apiIdAttr =
        options.redactApiDefinitionId === true
          ? ""
          : ` data-api-definition-id="${escapeHtml(resolved.apiDefinitionId)}"`;
      const inner =
        `<span class="kdoc-ref-badge">${escapeHtml(badge)}</span>` +
        `<span class="kdoc-ref-title"><code>${escapeHtml(pathOrOp)}</code>${meta ? ` · ${escapeHtml(meta)}` : ""}</span>`;
      if (resolved.href) {
        return `<a${idAttr(node, options)} class="kdoc-ref-card" href="${escapeHtml(
          resolved.href,
        )}" data-node="apiRef"${apiIdAttr} data-operation-id="${escapeHtml(
          resolved.operationId,
        )}">${inner}<span class="kdoc-ref-arrow" aria-hidden="true">→</span></a>`;
      }
      return `<div${idAttr(node, options)} class="kdoc-ref-card" data-node="apiRef"${apiIdAttr} data-operation-id="${escapeHtml(
        resolved.operationId,
      )}">${inner}</div>`;
    }

    case "embed": {
      const resolved = context.resolveEmbed?.(attrs) ?? null;
      const href = resolved?.href ?? embedHref(attrs);
      if (!href) return missing(node, options, labelsOf(options).missingEmbed);
      const provider = String(attrs.provider ?? "");
      const label = EMBED_PROVIDER_LABELS[provider] ?? provider;
      return `<a${idAttr(node, options)} class="kdoc-ref-card" href="${escapeHtml(
        href,
      )}" target="_blank" rel="noopener noreferrer"><span class="kdoc-ref-badge">${escapeHtml(
        labelsOf(options).externalContent,
      )}</span><span class="kdoc-ref-title">${escapeHtml(
        labelsOf(options).viewOn(label),
      )}</span><span class="kdoc-ref-arrow" aria-hidden="true">↗</span></a>`;
    }

    case "mathBlock": {
      const latex = typeof attrs.latex === "string" ? attrs.latex : "";
      const align =
        attrs.align === "left" ||
        attrs.align === "center" ||
        attrs.align === "right"
          ? attrs.align
          : "center";
      const rendered = renderLatexToHtml(latex, { displayMode: true });
      const inner = !latex.trim()
        ? `<span class="kdoc-math-empty">${escapeHtml(
            labelsOf(options).emptyFormula,
          )}</span>`
        : rendered.html ||
          `<code class="kdoc-math-error">${escapeHtml(latex)}</code>`;
      return `<div${idAttr(node, options)} class="kdoc-math-block" data-math-align="${align}" data-latex="${escapeHtml(
        latex,
      )}"${rendered.ok ? "" : ' data-math-error="true"'}>${inner}</div>`;
    }

    case "mermaidBlock": {
      const code = typeof attrs.code === "string" ? attrs.code : "";
      const align =
        attrs.align === "left" ||
        attrs.align === "center" ||
        attrs.align === "right"
          ? attrs.align
          : "center";
      const t = labelsOf(options);
      if (!code.trim()) {
        return `<div${idAttr(node, options)} class="kdoc-mermaid-block" data-mermaid-align="${align}" data-mermaid-code=""><div class="kdoc-mermaid-render"><span class="kdoc-mermaid-empty">${escapeHtml(
          t.emptyMermaid,
        )}</span></div></div>`;
      }
      const rendered = renderMermaidToHtml(code);
      const isPending = Boolean(rendered.pendingBrowser && !rendered.svg);
      const hasSyncError = !rendered.ok && !isPending;
      const fallbackHtml = `<div class="kdoc-mermaid-fallback"><div class="kdoc-mermaid-fallback-head">${escapeHtml(
        t.mermaidLabel,
      )}</div><pre class="kdoc-mermaid-fallback-code"><code>${escapeHtml(
        code,
      )}</code></pre><div class="kdoc-mermaid-error-msg"${
        rendered.error ? "" : " hidden"
      }>${escapeHtml(rendered.error ?? t.mermaidSyntaxError)}</div></div>`;
      const inner = rendered.svg ? rendered.svg : fallbackHtml;
      return `<div${idAttr(node, options)} class="kdoc-mermaid-block" data-mermaid-align="${align}" data-mermaid-code="${escapeHtml(
        code,
      )}"${isPending ? ' data-mermaid-pending="true"' : ""}${
        hasSyncError ? ' data-mermaid-error="true"' : ""
      }><div class="kdoc-mermaid-render">${inner}</div></div>`;
    }

    case "drawingBlock": {
      const blockId = node.id ?? "";
      const resolved = blockId
        ? (context.resolveDrawing?.(blockId, attrs) ?? null)
        : null;
      if (!resolved || !resolved.src) {
        return missing(node, options, labelsOf(options).missingDrawing);
      }
      const title =
        typeof attrs.title === "string"
          ? attrs.title.trim()
          : (resolved.title?.trim() ?? "");
      const alt = title || labelsOf(options).drawingLabel;
      const width = imageSize(attrs.width);
      const align =
        attrs.align === "left" || attrs.align === "right"
          ? attrs.align
          : "center";
      const imgStyle = width !== null ? ` style="width: ${width}px"` : "";
      return `<figure${idAttr(node, options)} class="kdoc-drawing" data-node="drawingBlock" data-drawing-align="${align}"><div class="kdoc-drawing-surface"><img class="kdoc-drawing-img" src="${escapeHtml(
        resolved.src,
      )}" alt="${escapeHtml(alt)}" loading="lazy"${imgStyle}></div>${
        title
          ? `<figcaption class="kdoc-drawing-caption">${escapeHtml(title)}</figcaption>`
          : ""
      }</figure>`;
    }

    default:
      return missing(node, options, labelsOf(options).unsupportedContent);
  }
}

function renderBlocksWithNumbers(
  nodes: KDocNode[] | undefined,
  options: KdocRenderOptions,
  depth: number,
  path: string,
  headingNumbers: Map<string | KDocNode, string>,
  includeGuard: IncludeGuardState,
): string {
  return (nodes ?? [])
    .map((node, index) =>
      renderBlock(
        node,
        options,
        depth,
        path + "/content/" + index,
        headingNumbers,
        includeGuard,
      ),
    )
    .join("\n");
}

export function renderBlocks(
  nodes: KDocNode[] | undefined,
  options: KdocRenderOptions = {},
  depth = 0,
  path = "",
): string {
  const headingNumbers = computeHeadingNumbers(nodes, {
    includeEmbeddedHeadings: options.includeEmbeddedHeadings,
    resolveInclude: options.context?.resolveInclude,
    maxIncludeDepth: options.maxIncludeDepth,
  });
  return renderBlocksWithNumbers(
    nodes,
    options,
    depth,
    path,
    headingNumbers,
    createInitialIncludeGuard(),
  );
}

/** Full body HTML. The caller owns the `.kdoc-body` wrapper. */
export function renderKdocHtml(
  nodes: KDocNode[] | undefined,
  options: KdocRenderOptions = {},
): string {
  return renderBlocks(nodes, options, 0, options.pointerPrefix ?? "");
}
