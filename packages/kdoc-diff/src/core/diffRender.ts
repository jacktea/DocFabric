// 纯 TS 安全 HTML 渲染层（P2-T100）：将 P2-T099 结构化 KDoc Diff 模型渲染为语义化、
// 防 XSS、支持色觉双通道（<del>/<ins> + +/-/~）与可交互折叠/页签的 HTML。
// 复用 @docfabric/kdoc-renderer 的 escapeHtml、highlightCode 与契约样式工具；
// 不依赖 DOM、React 或宿主具体服务，天然通过 check-ui-boundaries.mjs 护栏。
import type { JSONContent } from "./types.ts";
import {
  CALLOUT_LABELS,
  EMBED_PROVIDER_LABELS,
  alignStyle,
  attachmentKindOf,
  borderCss,
  calloutLabels,
  cellBackgroundStyle,
  escapeHtml,
  formatAttachmentMeta,
  highlightBackgroundStyle,
  highlightCode,
  imageAlign,
  indentStyle,
  isContractColor,
  isContractFontSize,
  isSafeRenderImageSrc,
  renderLatexToHtml,
  renderMermaidToHtml,
  resolveImageSrcPolicy,
  safeHref,
  spannedAttribute,
  type KdocImageRef,
  type KdocImageSourceMode,
  type KdocImageSrcPolicy,
  type KdocResourceAdapter,
} from "@docfabric/kdoc-renderer";
import {
  buildKdocDocumentDiff,
  buildStaticBlockDiff,
  inlineTextDiff,
  type InlineDiffSpan,
  type KdocBlockDiff,
  type KdocBlockDiffStatus,
  type KdocCodeBlockDiffDetail,
  type KdocColumnsDiffDetail,
  type KdocContainerDiffDetail,
  type KdocDrawingDiffDetail,
  type KdocDrawingSideInfo,
  type KdocImageDiffDetail,
  type KdocImageSideInfo,
  type KdocInlineRun,
  type KdocListDiffDetail,
  type KdocMermaidDiffDetail,
  type KdocParagraphDiffDetail,
  type KdocResourceDiffDetail,
  type KdocRichInlineOp,
  type KdocSemanticBadge,
  type KdocTableCellDiff,
  type KdocTableCellInfo,
  type KdocTableDiffDetail,
  type KdocTabsDiffDetail,
} from "./diff.ts";
import type {
  KdocSourceDiffLine,
  KdocSourceDiffResult,
} from "./kdocToMarkdown.ts";

export type KdocDiffRenderSide = "unified" | "left" | "right";

export interface KdocDiffResolvedImage {
  src: string;
  alt?: string;
  name?: string;
  status?: "ready" | "unavailable" | "denied" | "failed";
}

export interface KdocDiffResolvedDrawing {
  src: string;
  title?: string;
}

export interface KdocDiffResolvedAttachment {
  name?: string;
  mediaType?: string;
  byteSize?: number;
  href?: string;
}

export interface KdocDiffResolvedSnippet {
  name?: string;
  leftBlocks?: readonly JSONContent[];
  rightBlocks?: readonly JSONContent[];
}

export interface KdocDiffResolvedDocument {
  title?: string;
}

export interface KdocDiffResolvedAssets {
  images?:
    | ReadonlyMap<string, KdocDiffResolvedImage>
    | Record<string, KdocDiffResolvedImage>;
  drawings?:
    | ReadonlyMap<string, KdocDiffResolvedDrawing>
    | Record<string, KdocDiffResolvedDrawing>;
  attachments?:
    | ReadonlyMap<string, KdocDiffResolvedAttachment>
    | Record<string, KdocDiffResolvedAttachment>;
  snippets?:
    | ReadonlyMap<string, KdocDiffResolvedSnippet>
    | Record<string, KdocDiffResolvedSnippet>;
  snippetDiffs?:
    | ReadonlyMap<string, readonly KdocBlockDiff[]>
    | Record<string, readonly KdocBlockDiff[]>;
  documents?:
    | ReadonlyMap<string, KdocDiffResolvedDocument>
    | Record<string, KdocDiffResolvedDocument>;
}

export interface KdocDiffAssetRefs {
  imageAssetIds: string[];
  imageRefs?: KdocImageRef[];
  drawings: Array<{ drawingId: string; version: number }>;
  attachmentAssetIds: string[];
  snippets: Array<{ snippetId: string; revision: number }>;
  documentIds: string[];
}

export interface KdocDiffRenderOptions extends KdocImageSrcPolicy {
  expandedTableRowGroups?: ReadonlySet<string>;
  expandedCodeLineGroups?: ReadonlySet<string>;
  selectedTabs?: ReadonlyMap<string, number> | Record<string, number>;
  expandedAllTabs?: ReadonlySet<string>;
  expandedSnippets?: ReadonlySet<string>;
  resolvedAssets?: KdocDiffResolvedAssets;
  resourceAdapter?: KdocResourceAdapter | null;
  imageSourceMode?: KdocImageSourceMode;
  includeMetaBar?: boolean;
  /** 仅用于内部嵌套渲染时隐藏外层多余壳层。 */
  nested?: boolean;
  /** 可选文档语言；提供时用于渲染 Callout 等块级静态壳标题（缺省沿用中文）。 */
  locale?: string;
}

/**
 * One expansion-state key a rendered block consulted. The React layer memoizes
 * per block, and a block's HTML also depends on the state of blocks nested in
 * table cells, list items, tabs and columns — keys that are not reachable from
 * the parent's diff tree — so the renderer reports them while it renders.
 */
export type KdocDiffRenderStateDependency =
  | { kind: "tableRows" | "codeLines"; id: string }
  | { kind: "tabs" | "snippets"; anchorId: string };

let stateDependencySink:
  ((dependency: KdocDiffRenderStateDependency) => void) | null = null;

function noteStateDependency(dependency: KdocDiffRenderStateDependency): void {
  stateDependencySink?.(dependency);
}

/**
 * Runs `render` and returns every expansion-state key its output consulted.
 * Rendering is synchronous, so the module-level sink cannot interleave.
 */
export function renderTrackingStateDependencies<T>(render: () => T): {
  result: T;
  dependencies: KdocDiffRenderStateDependency[];
} {
  const dependencies: KdocDiffRenderStateDependency[] = [];
  const previous = stateDependencySink;
  stateDependencySink = (dependency) => {
    dependencies.push(dependency);
  };
  try {
    return { result: render(), dependencies };
  } finally {
    stateDependencySink = previous;
  }
}

const STATUS_META: Record<
  KdocBlockDiffStatus,
  { symbol: string; label: string; tone: string }
> = {
  unchanged: { symbol: "", label: "未变更", tone: "unchanged" },
  added: { symbol: "+", label: "新增", tone: "added" },
  removed: { symbol: "-", label: "删除", tone: "removed" },
  modified: { symbol: "~", label: "修改", tone: "modified" },
  moved: { symbol: "↕", label: "顺序变化", tone: "moved" },
  moved_and_modified: { symbol: "~", label: "移动并修改", tone: "modified" },
};

const BLOCK_TYPE_LABELS: Record<string, string> = {
  paragraph: "段落",
  heading: "标题",
  table: "表格",
  codeBlock: "代码块",
  bulletList: "无序列表",
  orderedList: "有序列表",
  taskList: "任务列表",
  steps: "步骤",
  section: "分段",
  callout: "高亮块",
  blockquote: "引用",
  details: "折叠块",
  tabs: "选项卡",
  columns: "分栏",
  column: "分栏列",
  image: "图片",
  attachment: "附件",
  snippetRef: "引用片段",
  documentRef: "文档引用",
  documentInclude: "文档展开",
  apiRef: "API 引用",
  embed: "嵌入内容",
  mathBlock: "数学公式",
  mermaidBlock: "Mermaid 图表",
  drawingBlock: "画板",
  divider: "分隔线",
  horizontalRule: "分隔线",
};

function lookupAsset<T>(
  source: ReadonlyMap<string, T> | Record<string, T> | undefined,
  key: string | undefined,
): T | undefined {
  if (!source || !key) return undefined;
  if (source instanceof Map) return source.get(key);
  if (typeof (source as ReadonlyMap<string, T>).get === "function") {
    return (source as ReadonlyMap<string, T>).get(key);
  }
  return Object.prototype.hasOwnProperty.call(source, key)
    ? (source as Record<string, T>)[key]
    : undefined;
}

function lookupSelectedTab(
  selectedTabs:
    ReadonlyMap<string, number> | Record<string, number> | undefined,
  anchorId: string,
): number | undefined {
  if (!selectedTabs) return undefined;
  if (typeof (selectedTabs as ReadonlyMap<string, number>).get === "function") {
    return (selectedTabs as ReadonlyMap<string, number>).get(anchorId);
  }
  return Object.prototype.hasOwnProperty.call(selectedTabs, anchorId)
    ? (selectedTabs as Record<string, number>)[anchorId]
    : undefined;
}

/**
 * 校验可用于 `<img src>` 的 URL：与 `isSafeRenderImageSrc` 共用同一套安全策略
 * （https、显式白名单回环 http、blob、受控光栅 data:image、同源相对路径与
 * `allowedImageSchemes`），拒绝 javascript:、vbscript:、file: 与未授权 http。
 */
export function safeImageSrc(
  value: unknown,
  policy?: KdocImageSrcPolicy,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return isSafeRenderImageSrc(trimmed, {
    allowRelative: true,
    ...(policy ? resolveImageSrcPolicy(policy) : {}),
  });
}

export function safeDrawingSrc(value: unknown): string | null {
  const base = safeImageSrc(value);
  if (base) return base;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (/^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  if (/^data:image\/svg\+xml;charset=utf-8,[^<>"\\\s]+$/i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function imageDiffCacheKey(ref: {
  assetId?: string;
  src?: string;
}): string {
  if (ref.assetId) return ref.assetId;
  if (ref.src) return `src:${ref.src}`;
  return "";
}

/** 从两侧 KDoc 块树中递归收集需要异步解析的图片、画板、附件、片段与文档引用。 */
export function collectKdocDiffAssetRefs(
  leftBlocks: readonly JSONContent[],
  rightBlocks: readonly JSONContent[],
): KdocDiffAssetRefs {
  const imageIds = new Set<string>();
  const imageRefMap = new Map<string, KdocImageRef>();
  const drawingMap = new Map<string, { drawingId: string; version: number }>();
  const attachmentIds = new Set<string>();
  const snippetMap = new Map<string, { snippetId: string; revision: number }>();
  const documentIds = new Set<string>();

  const walk = (nodes: readonly JSONContent[] | undefined) => {
    if (!nodes) return;
    for (const node of nodes) {
      const attrs = (node.attrs ?? {}) as Record<string, unknown>;
      if (node.type === "image") {
        const assetId =
          typeof attrs.assetId === "string" && attrs.assetId
            ? attrs.assetId
            : undefined;
        const src =
          typeof attrs.src === "string" && attrs.src.trim()
            ? attrs.src.trim()
            : undefined;
        const altText =
          typeof attrs.altText === "string" ? attrs.altText : undefined;
        if (assetId) {
          imageIds.add(assetId);
        }
        const refKey = imageDiffCacheKey({ assetId, src });
        if (refKey && !imageRefMap.has(refKey)) {
          imageRefMap.set(refKey, {
            ...(assetId ? { assetId } : {}),
            ...(src ? { src } : {}),
            ...(altText !== undefined ? { altText } : {}),
          });
        }
      } else if (
        node.type === "drawingBlock" &&
        typeof attrs.drawingId === "string" &&
        attrs.drawingId
      ) {
        const ver =
          typeof attrs.version === "number" &&
          Number.isInteger(attrs.version) &&
          attrs.version >= 1
            ? attrs.version
            : 1;
        drawingMap.set(`${attrs.drawingId}:${ver}`, {
          drawingId: attrs.drawingId,
          version: ver,
        });
      } else if (
        node.type === "attachment" &&
        typeof attrs.assetId === "string" &&
        attrs.assetId
      ) {
        attachmentIds.add(attrs.assetId);
      } else if (
        node.type === "snippetRef" &&
        typeof attrs.snippetId === "string" &&
        attrs.snippetId
      ) {
        const rev =
          typeof attrs.revision === "number" && Number.isInteger(attrs.revision)
            ? attrs.revision
            : 0;
        snippetMap.set(`${attrs.snippetId}:${rev}`, {
          snippetId: attrs.snippetId,
          revision: rev,
        });
      } else if (
        node.type === "documentRef" &&
        typeof attrs.documentId === "string" &&
        attrs.documentId
      ) {
        documentIds.add(attrs.documentId);
      }
      if (Array.isArray(node.content)) {
        walk(node.content);
      }
    }
  };

  walk(leftBlocks);
  walk(rightBlocks);

  return {
    imageAssetIds: [...imageIds],
    imageRefs: [...imageRefMap.values()],
    drawings: [...drawingMap.values()],
    attachmentAssetIds: [...attachmentIds],
    snippets: [...snippetMap.values()],
    documentIds: [...documentIds],
  };
}

function styleAttr(declarations: Array<string | null | undefined>): string {
  const valid = declarations.filter((d): d is string => Boolean(d));
  return valid.length > 0 ? ` style="${escapeHtml(valid.join("; "))}"` : "";
}

function renderInlineSpansHtml(
  spans: readonly InlineDiffSpan[],
  side: KdocDiffRenderSide = "unified",
): string {
  if (!spans.length) return "";
  return spans
    .map((span) => {
      if (span.kind === "removed") {
        if (side === "right") return "";
        return `<del class="kdoc-diff-del" data-diff-marker="-">${escapeHtml(span.text)}</del>`;
      }
      if (span.kind === "added") {
        if (side === "left") return "";
        return `<ins class="kdoc-diff-ins" data-diff-marker="+">${escapeHtml(span.text)}</ins>`;
      }
      return escapeHtml(span.text);
    })
    .join("");
}

function renderInlineMarksText(
  escapedText: string,
  marks: KdocInlineRun["marks"],
): string {
  let out = escapedText;
  for (const mark of marks) {
    const attrs = mark.attrs ?? {};
    switch (mark.type) {
      case "bold":
      case "strong":
        out = `<strong>${out}</strong>`;
        break;
      case "italic":
      case "em":
        out = `<em>${out}</em>`;
        break;
      case "underline":
        out = `<u>${out}</u>`;
        break;
      case "strike":
        out = `<s>${out}</s>`;
        break;
      case "code":
        out = `<code class="kdoc-inline-code">${out}</code>`;
        break;
      case "highlight": {
        const bg = highlightBackgroundStyle(attrs);
        out = `<mark class="kdoc-mark"${bg ? ` style="${escapeHtml(bg)}"` : ""}>${out}</mark>`;
        break;
      }
      case "textStyle": {
        const style = styleAttr([
          isContractColor(attrs.color) ? `color: ${attrs.color}` : null,
          isContractFontSize(attrs.fontSize)
            ? `font-size: ${attrs.fontSize}px`
            : null,
        ]);
        if (style) {
          out = `<span class="kdoc-text-style"${style}>${out}</span>`;
        }
        break;
      }
      case "link": {
        const href = safeHref(attrs.href);
        if (href) {
          out = `<a class="kdoc-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${out}</a>`;
        }
        break;
      }
      case "documentLink": {
        const docId =
          typeof attrs.documentId === "string" ? attrs.documentId : "";
        out = `<span class="kdoc-link kdoc-diff-doc-link" data-doc-id="${escapeHtml(docId)}">${out}</span>`;
        break;
      }
      default:
        break;
    }
  }
  return out;
}

function renderInlineAtomHtml(
  atom:
    | {
        kind: "hardBreak" | "mention" | "inlineMath";
        userId?: string;
        latex?: string;
      }
    | {
        nodeKind: "hardBreak" | "mention" | "inlineMath";
        userId?: string;
        latex?: string;
      },
): string {
  const kind = "kind" in atom ? atom.kind : atom.nodeKind;
  if (kind === "hardBreak") return "<br />";
  if (kind === "mention") {
    return `<span class="kdoc-mention" aria-label="提及">@${escapeHtml(atom.userId ?? "")}</span>`;
  }
  const latex = atom.latex ?? "";
  const rendered = renderLatexToHtml(latex, { displayMode: false });
  const inner =
    rendered.html ||
    `<code class="kdoc-math-error">${escapeHtml(latex)}</code>`;
  return `<span class="kdoc-math-inline" data-latex="${escapeHtml(latex)}">${inner}</span>`;
}

function renderInlineRunsHtml(runs: readonly KdocInlineRun[]): string {
  return runs
    .map((run) => {
      if (run.kind !== "text") {
        return renderInlineAtomHtml({
          kind: run.kind,
          userId: run.userId,
          latex: run.latex,
        });
      }
      return renderInlineMarksText(escapeHtml(run.text), run.marks);
    })
    .join("");
}

function renderRichInlineOpsHtml(
  ops: readonly KdocRichInlineOp[],
  side: KdocDiffRenderSide = "unified",
): string {
  if (!ops.length) return "";
  return ops
    .map((op) => {
      switch (op.kind) {
        case "same":
          if (op.nodeKind !== "text") {
            return renderInlineAtomHtml({
              nodeKind: op.nodeKind,
              userId: op.userId,
              latex: op.latex,
            });
          }
          return renderInlineMarksText(escapeHtml(op.text), op.marks);
        case "removed": {
          if (side === "right") return "";
          if (op.nodeKind === "hardBreak") {
            return `<del class="kdoc-diff-del kdoc-diff-br-mark" data-diff-marker="-" title="删除换行">↵</del>${side === "left" ? "<br />" : ""}`;
          }
          const inner =
            op.nodeKind !== "text"
              ? renderInlineAtomHtml({
                  nodeKind: op.nodeKind,
                  userId: op.userId,
                  latex: op.latex,
                })
              : renderInlineMarksText(escapeHtml(op.text), op.marks);
          return `<del class="kdoc-diff-del" data-diff-marker="-">${inner}</del>`;
        }
        case "added": {
          if (side === "left") return "";
          if (op.nodeKind === "hardBreak") {
            return `<ins class="kdoc-diff-ins kdoc-diff-br-mark" data-diff-marker="+" title="新增换行">↵</ins><br />`;
          }
          const inner =
            op.nodeKind !== "text"
              ? renderInlineAtomHtml({
                  nodeKind: op.nodeKind,
                  userId: op.userId,
                  latex: op.latex,
                })
              : renderInlineMarksText(escapeHtml(op.text), op.marks);
          return `<ins class="kdoc-diff-ins" data-diff-marker="+">${inner}</ins>`;
        }
        case "format_changed": {
          const activeMarks = side === "left" ? op.leftMarks : op.rightMarks;
          const sideCls =
            side === "left"
              ? "kdoc-diff-fmt-changed-left"
              : "kdoc-diff-fmt-changed-right";
          const summary = escapeHtml(op.formatSummary);
          const inner = renderInlineMarksText(escapeHtml(op.text), activeMarks);
          return `<span class="kdoc-diff-fmt-changed ${sideCls}" data-diff-format-change="${summary}" title="${summary}">${inner}</span>`;
        }
      }
    })
    .join("");
}

function renderBadgeLabelHtml(label: string): string {
  const escaped = escapeHtml(label);
  return escaped.replace(/&#?[0-9a-zA-Z]+;|#[0-9a-fA-F]{6}\b/g, (match) => {
    if (!match.startsWith("#") || match.startsWith("&#")) return match;
    return `<span class="kdoc-diff-color-token"><span class="kdoc-diff-color-swatch" style="background-color: ${match}" aria-hidden="true"></span>${match}</span>`;
  });
}

function renderSemanticBadgeHtml(badge: KdocSemanticBadge): string {
  return `<span class="kdoc-diff-badge kdoc-diff-badge-${escapeHtml(badge.category)}">${renderBadgeLabelHtml(badge.label)}</span>`;
}

function renderNestedBadgesBarHtml(
  block: KdocBlockDiff,
  side: KdocDiffRenderSide,
): string {
  if (block.badges.length === 0) return "";
  if (side === "left" && block.status === "added") return "";
  if (side === "right" && block.status === "removed") return "";
  return `<div class="kdoc-diff-inline-badges kdoc-diff-nested-badges">${block.badges.map(renderSemanticBadgeHtml).join("")}</div>`;
}

function renderBlockMetaBarHtml(
  block: KdocBlockDiff,
  side: KdocDiffRenderSide,
): string {
  if (block.status === "unchanged" && block.badges.length === 0) return "";
  const statusInfo = STATUS_META[block.status];
  const typeLabel = BLOCK_TYPE_LABELS[block.type] ?? block.type;
  const parts: string[] = [];

  if (block.status !== "unchanged") {
    const markerLabel =
      side === "left" && block.status === "added"
        ? ""
        : side === "right" && block.status === "removed"
          ? ""
          : `${statusInfo.symbol} ${statusInfo.label}`;
    if (markerLabel) {
      parts.push(
        `<span class="kdoc-diff-status-pill kdoc-diff-status-pill-${escapeHtml(statusInfo.tone)}">${escapeHtml(markerLabel)}</span>`,
      );
    }
  }
  parts.push(
    `<span class="kdoc-diff-type-chip">${escapeHtml(typeLabel)}</span>`,
  );
  for (const badge of block.badges) {
    parts.push(renderSemanticBadgeHtml(badge));
  }
  return `<div class="kdoc-diff-block-meta">${parts.join("")}</div>`;
}

/* ------------------------------------------------------------------- text */

function renderParagraphDiffHtml(
  block: KdocBlockDiff,
  detail: KdocParagraphDiffDetail,
  side: KdocDiffRenderSide,
): string {
  const isHeading = block.type === "heading";
  const level =
    side === "left"
      ? (detail.leftLevel ?? detail.rightLevel ?? 2)
      : (detail.rightLevel ?? detail.leftLevel ?? 2);
  const clampedLevel = Math.min(6, Math.max(1, level));
  const tag = isHeading ? `h${clampedLevel}` : "p";
  const cls = isHeading ? `kdoc-heading kdoc-h${clampedLevel}` : "kdoc-p";
  const align = side === "left" ? detail.leftAlign : detail.rightAlign;
  const indent = side === "left" ? detail.leftIndent : detail.rightIndent;
  const style = styleAttr([alignStyle(align), indentStyle(indent)]);
  const headingNumber = isHeading
    ? side === "left"
      ? detail.leftHeadingNumber
      : side === "right"
        ? detail.rightHeadingNumber
        : block.status === "removed"
          ? detail.leftHeadingNumber
          : detail.rightHeadingNumber
    : undefined;
  const numberingAttr = headingNumber ? ' data-heading-numbering="true"' : "";
  const numberPrefix = headingNumber
    ? `<span class="kdoc-heading-number">${escapeHtml(headingNumber)}</span>`
    : "";

  let innerHtml = "";
  if (block.status === "unchanged") {
    const runs =
      side === "left"
        ? detail.leftRuns
        : detail.rightRuns.length > 0
          ? detail.rightRuns
          : detail.leftRuns;
    innerHtml = renderInlineRunsHtml(runs);
  } else if (block.status === "removed") {
    const runsHtml = renderInlineRunsHtml(detail.leftRuns);
    innerHtml = runsHtml
      ? `<del class="kdoc-diff-del-block">${runsHtml}</del>`
      : "";
  } else if (block.status === "added") {
    const runsHtml = renderInlineRunsHtml(detail.rightRuns);
    innerHtml = runsHtml
      ? `<ins class="kdoc-diff-ins-block">${runsHtml}</ins>`
      : "";
  } else if (detail.richOps && detail.richOps.length > 0) {
    innerHtml = renderRichInlineOpsHtml(detail.richOps, side);
  } else if (detail.textChanged) {
    innerHtml = renderInlineSpansHtml(detail.spans, side);
  } else {
    const runs = side === "left" ? detail.leftRuns : detail.rightRuns;
    innerHtml = renderInlineRunsHtml(runs);
  }

  return `<${tag} class="${cls}"${numberingAttr}${style}>${numberPrefix}${innerHtml || "&nbsp;"}</${tag}>`;
}

/* ------------------------------------------------------------------ table */

function renderCellPlainOrNested(
  content: readonly JSONContent[],
  side: KdocDiffRenderSide,
  options: KdocDiffRenderOptions,
): string {
  if (!content.length) return "&nbsp;";
  if (content.length === 1 && content[0]?.type === "paragraph") {
    return renderInlineRunsHtml(extractRunsFromNode(content[0])) || "&nbsp;";
  }
  const rendered: string[] = [];
  let index = 0;
  for (const child of content) {
    const sub = buildStaticBlockDiff(child, index);
    index += 1;
    rendered.push(
      renderBlockContentHtml(sub, side, { ...options, nested: true }),
    );
  }
  const html = rendered.join("");
  return html ? `<div class="kdoc-diff-cell-blocks">${html}</div>` : "&nbsp;";
}

function extractRunsFromNode(node: JSONContent): KdocInlineRun[] {
  const nodes = node.content ?? [];
  const runs: KdocInlineRun[] = [];
  for (const child of nodes) {
    if (child.type === "hardBreak") {
      runs.push({ kind: "hardBreak", text: "\n", marks: [] });
    } else if (child.type === "mention") {
      const userId =
        typeof child.attrs?.userId === "string" ? child.attrs.userId : "";
      runs.push({
        kind: "mention",
        text: `@${userId}`,
        marks: [],
        userId,
      });
    } else if (child.type === "inlineMath") {
      const latex =
        typeof child.attrs?.latex === "string" ? child.attrs.latex : "";
      runs.push({
        kind: "inlineMath",
        text: `$${latex}$`,
        marks: [],
        latex,
      });
    } else if (typeof child.text === "string" && child.text.length > 0) {
      const marks = (child.marks ?? [])
        .filter((m): m is NonNullable<typeof m> => Boolean(m && m.type))
        .map((m) => ({
          type:
            m.type === "strong" ? "bold" : m.type === "em" ? "italic" : m.type,
          ...(m.attrs ? { attrs: m.attrs as Record<string, unknown> } : {}),
        }));
      runs.push({ kind: "text", text: child.text, marks });
    }
  }
  return runs;
}

function renderNormalizedTableHtml(
  rows: readonly KdocTableCellInfo[][],
  tone: "removed" | "added" | "neutral",
  options: KdocDiffRenderOptions,
): string {
  if (rows.length === 0) {
    return `<div class="kdoc-diff-empty-note">（空表格）</div>`;
  }
  const bodyRows = rows
    .map((row) => {
      const cellsHtml = row
        .map((cell) => {
          const isHeader = cell.type === "tableHeader";
          const tag = isHeader ? "th" : "td";
          const colspan = spannedAttribute(cell.colspan);
          const rowspan = spannedAttribute(cell.rowspan);
          const style = styleAttr([
            cellBackgroundStyle(cell.backgroundColor, cell.backgroundOpacity),
            borderCss({
              borderStyle: cell.borderStyle as never,
              borderWidth: cell.borderWidth,
              borderColor: cell.borderColor,
              borderOpacity: cell.borderOpacity,
            }),
          ]);
          const inner = renderCellPlainOrNested(
            cell.content,
            tone === "removed" ? "left" : "right",
            options,
          );
          return `<${tag}${isHeader ? ' scope="col"' : ""}${
            colspan ? ` colspan="${colspan}"` : ""
          }${rowspan ? ` rowspan="${rowspan}"` : ""} class="${
            isHeader ? "kdoc-th" : "kdoc-td"
          }"${style}>${inner}</${tag}>`;
        })
        .join("");
      return `<tr class="kdoc-tr">${cellsHtml}</tr>`;
    })
    .join("");
  // 横向可滚动容器必须可键盘聚焦（axe `scrollable-region-focusable`）。
  return `<div class="kdoc-table-scroll" tabindex="0"><table class="kdoc-table kdoc-diff-table kdoc-diff-table-${tone}"><tbody>${bodyRows}</tbody></table></div>`;
}

function renderTableCellDiffInner(
  cell: KdocTableCellDiff,
  side: KdocDiffRenderSide,
  options: KdocDiffRenderOptions,
): string {
  const sideInfo = side === "left" ? cell.left : (cell.right ?? cell.left);
  if (cell.status === "unchanged") {
    return sideInfo
      ? renderCellPlainOrNested(sideInfo.content, side, options)
      : "&nbsp;";
  }
  if (cell.status === "added") {
    if (side === "left") return `<span class="kdoc-diff-cell-empty">—</span>`;
    const body = cell.right
      ? renderCellPlainOrNested(cell.right.content, side, options)
      : escapeHtml(cell.spans?.map((s) => s.text).join("") ?? "");
    return `<ins class="kdoc-diff-ins-block">${body}</ins>`;
  }
  if (cell.status === "removed") {
    if (side === "right") return `<span class="kdoc-diff-cell-empty">—</span>`;
    const body = cell.left
      ? renderCellPlainOrNested(cell.left.content, side, options)
      : escapeHtml(cell.spans?.map((s) => s.text).join("") ?? "");
    return `<del class="kdoc-diff-del-block">${body}</del>`;
  }

  // modified cell
  const childBlocks = cell.childBlocks ?? [];
  const hasStructuredChildBlocks =
    childBlocks.length > 0 &&
    (childBlocks.length > 1 ||
      childBlocks.some((sub) => {
        const effectiveType =
          sub.type !== "unknown"
            ? sub.type
            : (sub.rightType ?? sub.leftType ?? "unknown");
        return effectiveType !== "paragraph";
      }));
  let bodyHtml: string;
  if (hasStructuredChildBlocks) {
    const renderedChildren = childBlocks
      .filter((sub) => {
        if (side === "left" && sub.status === "added") return false;
        if (side === "right" && sub.status === "removed") return false;
        return true;
      })
      .map((sub) =>
        renderBlockDiffHtml(sub, side, {
          ...options,
          nested: true,
        }),
      )
      .join("");
    bodyHtml = `<div class="kdoc-diff-cell-blocks">${renderedChildren || "&nbsp;"}</div>`;
  } else {
    bodyHtml =
      cell.richOps && cell.richOps.length > 0
        ? renderRichInlineOpsHtml(cell.richOps, side)
        : cell.spans && cell.spans.length > 0
          ? renderInlineSpansHtml(cell.spans, side)
          : sideInfo
            ? renderCellPlainOrNested(sideInfo.content, side, options)
            : "&nbsp;";
    const singleP = sideInfo?.content[0];
    if (singleP?.type === "paragraph") {
      const pAttrs = (singleP.attrs ?? {}) as Record<string, unknown>;
      const pAlign = typeof pAttrs.align === "string" ? pAttrs.align : "left";
      const pIndent = typeof pAttrs.indent === "number" ? pAttrs.indent : 0;
      if (pAlign !== "left" || pIndent > 0) {
        const pStyle = styleAttr([alignStyle(pAlign), indentStyle(pIndent)]);
        bodyHtml = `<div class="kdoc-diff-cell-p"${pStyle}>${bodyHtml}</div>`;
      }
    }
  }
  const badgesHtml =
    cell.badges.length > 0
      ? `<div class="kdoc-diff-cell-badges">${cell.badges.map(renderSemanticBadgeHtml).join("")}</div>`
      : "";
  return `${bodyHtml}${badgesHtml}`;
}

function renderTableDiffHtml(
  block: KdocBlockDiff,
  detail: KdocTableDiffDetail,
  side: KdocDiffRenderSide,
  options: KdocDiffRenderOptions,
): string {
  const tableAttrs = ((side === "left"
    ? block.left
    : (block.right ?? block.left)
  )?.attrs ?? {}) as Record<string, unknown>;
  const frameCss = borderCss(tableAttrs as never);

  if (detail.layoutRebuilt) {
    const reasonText =
      detail.rebuiltReason === "merge_span_changed"
        ? "检测到合并单元格（colspan/rowspan）跨度变化，以下并排呈现新旧完整表格"
        : "检测到表格行列拓扑大幅重构，以下并排呈现新旧完整表格";

    if (side === "left") {
      return `<div class="kdoc-diff-table-rebuilt">
        <div class="kdoc-diff-table-rebuilt-banner">表格结构已重构 · 旧版表格</div>
        ${renderNormalizedTableHtml(detail.leftNormalizedRows, "removed", options)}
      </div>`;
    }
    if (side === "right") {
      return `<div class="kdoc-diff-table-rebuilt">
        <div class="kdoc-diff-table-rebuilt-banner">表格结构已重构 · 新版表格</div>
        ${renderNormalizedTableHtml(detail.rightNormalizedRows, "added", options)}
      </div>`;
    }
    return `<div class="kdoc-diff-table-rebuilt">
      <div class="kdoc-diff-table-rebuilt-banner">⚠ 表格结构已重构：${escapeHtml(reasonText)}</div>
      <div class="kdoc-diff-table-rebuilt-grid">
        <div class="kdoc-diff-table-rebuilt-pane">
          <div class="kdoc-diff-table-pane-title kdoc-diff-pane-removed">- 旧版表格</div>
          ${renderNormalizedTableHtml(detail.leftNormalizedRows, "removed", options)}
        </div>
        <div class="kdoc-diff-table-rebuilt-pane">
          <div class="kdoc-diff-table-pane-title kdoc-diff-pane-added">+ 新版表格</div>
          ${renderNormalizedTableHtml(detail.rightNormalizedRows, "added", options)}
        </div>
      </div>
    </div>`;
  }

  const visibleColumns = detail.columns.filter((col) => {
    if (side === "left") return col.status !== "added";
    if (side === "right") return col.status !== "removed";
    return true;
  });

  const cellSideInfo = (cell: KdocTableCellDiff) =>
    side === "left"
      ? cell.left
      : side === "right"
        ? cell.right
        : (cell.right ?? cell.left);

  const singleSideTable =
    block.status === "added" || block.status === "removed";
  const uniformKeepColumns = visibleColumns.every((c) => c.status === "kept");
  const hasMergedCells = detail.rows.some((row) =>
    row.cells.some((c) => {
      const sc = cellSideInfo(c);
      return Boolean(sc && (sc.colspan > 1 || sc.rowspan > 1));
    }),
  );
  const preserveMergeSpans =
    hasMergedCells && (singleSideTable || uniformKeepColumns);

  const logicalColCount = preserveMergeSpans
    ? Math.max(
        visibleColumns.length,
        ...detail.rows.map((row) =>
          row.cells.reduce((sum, c) => {
            const sc = cellSideInfo(c);
            return sum + (sc ? Math.max(1, sc.colspan) : 0);
          }, 0),
        ),
      )
    : visibleColumns.length;
  const totalCols = logicalColCount + 1;

  const placedCellsByRow = new Map<
    (typeof detail.rows)[number],
    Array<{
      colStatus?: KdocTableDiffDetail["columns"][number]["status"];
      cell: KdocTableCellDiff;
    }>
  >();
  if (preserveMergeSpans) {
    const rowSpanRemaining = new Array<number>(logicalColCount).fill(0);
    for (const row of detail.rows) {
      if (
        (side === "left" && row.status === "added") ||
        (side === "right" && row.status === "removed")
      ) {
        continue;
      }
      const activeCells = row.cells.filter((c) => Boolean(cellSideInfo(c)));
      const placed: Array<{
        colStatus?: KdocTableDiffDetail["columns"][number]["status"];
        cell: KdocTableCellDiff;
      }> = [];
      let domIdx = 0;
      let logicalCol = 0;
      while (logicalCol < logicalColCount) {
        if (rowSpanRemaining[logicalCol]! > 0) {
          rowSpanRemaining[logicalCol]! -= 1;
          logicalCol += 1;
          continue;
        }
        const cell = activeCells[domIdx];
        domIdx += 1;
        if (!cell) {
          logicalCol += 1;
          continue;
        }
        const sc = cellSideInfo(cell);
        const colspan = Math.max(1, sc?.colspan ?? 1);
        const rowspan = Math.max(1, sc?.rowspan ?? 1);
        placed.push({
          colStatus: visibleColumns[logicalCol]?.status,
          cell,
        });
        for (
          let dc = 0;
          dc < colspan && logicalCol + dc < logicalColCount;
          dc += 1
        ) {
          rowSpanRemaining[logicalCol + dc] = Math.max(
            rowSpanRemaining[logicalCol + dc]!,
            rowspan - 1,
          );
        }
        logicalCol += colspan;
      }
      placedCellsByRow.set(row, placed);
    }
  }

  const renderCellHtml = (
    cell: KdocTableCellDiff,
    colStatus: KdocTableDiffDetail["columns"][number]["status"] | undefined,
    rowIsHeader: boolean,
  ): string => {
    const sideCell = cellSideInfo(cell);
    const isHeader = rowIsHeader || sideCell?.type === "tableHeader";
    const tag = isHeader ? "th" : "td";
    const colspanAttr = preserveMergeSpans
      ? spannedAttribute(sideCell?.colspan ?? 1)
      : undefined;
    const rowspanAttr = preserveMergeSpans
      ? spannedAttribute(sideCell?.rowspan ?? 1)
      : undefined;
    const style = styleAttr([
      sideCell
        ? cellBackgroundStyle(
            sideCell.backgroundColor,
            sideCell.backgroundOpacity,
          )
        : null,
      sideCell
        ? borderCss({
            borderStyle: sideCell.borderStyle as never,
            borderWidth: sideCell.borderWidth,
            borderColor: sideCell.borderColor,
            borderOpacity: sideCell.borderOpacity,
          })
        : null,
    ]);
    const cellClasses = [
      isHeader ? "kdoc-th" : "kdoc-td",
      `kdoc-diff-cell-${cell.status}`,
      colStatus && colStatus !== "kept" ? `kdoc-diff-col-${colStatus}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    return `<${tag}${isHeader ? ' scope="col"' : ""}${
      colspanAttr ? ` colspan="${colspanAttr}"` : ""
    }${rowspanAttr ? ` rowspan="${rowspanAttr}"` : ""} class="${cellClasses}"${style}>${renderTableCellDiffInner(
      cell,
      side,
      options,
    )}</${tag}>`;
  };

  const renderRow = (row: (typeof detail.rows)[number]): string => {
    if (side === "left" && row.status === "added") return "";
    if (side === "right" && row.status === "removed") return "";
    const rowMarker =
      row.status === "added"
        ? "+"
        : row.status === "removed"
          ? "-"
          : row.status === "modified"
            ? "~"
            : "";
    const rowCls = `kdoc-tr kdoc-diff-row kdoc-diff-row-${row.status}`;
    const gutterTag = row.isHeader ? "th" : "td";
    const gutterCell = `<${gutterTag} class="${
      row.isHeader ? "kdoc-th" : "kdoc-td"
    } kdoc-diff-table-gutter" aria-label="行变更标记">${escapeHtml(rowMarker)}</${gutterTag}>`;

    const cellsHtml = preserveMergeSpans
      ? (placedCellsByRow.get(row) ?? [])
          .map(({ cell, colStatus }) =>
            renderCellHtml(cell, colStatus, row.isHeader),
          )
          .join("")
      : visibleColumns
          .map((col) => {
            const cell = row.cells[col.index];
            if (!cell) {
              return `<td class="kdoc-td"></td>`;
            }
            return renderCellHtml(cell, col.status, row.isHeader);
          })
          .join("");

    return `<tr class="${rowCls}">${gutterCell}${cellsHtml}</tr>`;
  };

  const rowsHtml = detail.rowSegments
    .map((seg) => {
      if (seg.kind === "row") {
        return renderRow(seg.row);
      }
      noteStateDependency({ kind: "tableRows", id: seg.id });
      if (options.expandedTableRowGroups?.has(seg.id)) {
        return seg.rows.map(renderRow).join("");
      }
      return `<tr class="kdoc-diff-table-fold-row"><td colspan="${totalCols}" class="kdoc-diff-table-fold-cell"><button type="button" class="kdoc-diff-fold-btn" data-diff-expand-table-rows="${escapeHtml(
        seg.id,
      )}">↕ 展开中间 ${seg.count} 行未变更表格行</button></td></tr>`;
    })
    .join("");

  return `<div class="kdoc-table-scroll" tabindex="0"><table class="kdoc-table kdoc-diff-table"${
    frameCss ? ` style="${escapeHtml(frameCss)}"` : ""
  }><tbody>${rowsHtml}</tbody></table></div>`;
}

/* -------------------------------------------------------------- codeBlock */

function renderCodeLineTextHtml(
  line: {
    text: string;
    inlineSpans?: InlineDiffSpan[];
  },
  language: string,
  side: KdocDiffRenderSide,
): string {
  if (line.inlineSpans && line.inlineSpans.length > 0) {
    return renderInlineSpansHtml(line.inlineSpans, side);
  }
  const highlighted = highlightCode(line.text, language);
  return highlighted || "&nbsp;";
}

function renderCodeBlockDiffHtml(
  _block: KdocBlockDiff,
  detail: KdocCodeBlockDiffDetail,
  side: KdocDiffRenderSide,
  options: KdocDiffRenderOptions,
): string {
  const activeLang =
    side === "left"
      ? detail.leftLanguage
      : detail.rightLanguage || detail.leftLanguage;
  const langLabel =
    side === "unified" && detail.languageChanged
      ? `${detail.leftLanguage || "纯文本"} → ${detail.rightLanguage || "纯文本"}`
      : activeLang || "纯文本";

  const statsParts: string[] = [];
  if (detail.stats.added > 0 && side !== "left") {
    statsParts.push(
      `<span class="kdoc-diff-code-stat-add">+${detail.stats.added}</span>`,
    );
  }
  if (detail.stats.removed > 0 && side !== "right") {
    statsParts.push(
      `<span class="kdoc-diff-code-stat-del">-${detail.stats.removed}</span>`,
    );
  }

  const renderCodeRow = (
    line: KdocCodeBlockDiffDetail["lines"][number],
  ): string => {
    if (side === "left" && line.kind === "added") return "";
    if (side === "right" && line.kind === "removed") return "";
    const marker =
      line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " ";
    const oldNum =
      line.oldLineNumber !== null ? String(line.oldLineNumber) : "";
    const newNum =
      line.newLineNumber !== null ? String(line.newLineNumber) : "";
    const codeHtml = renderCodeLineTextHtml(line, activeLang, side);
    if (side === "left" || side === "right") {
      const lineNum = side === "left" ? oldNum : newNum;
      return `<tr class="kdoc-diff-code-line kdoc-diff-code-line-${line.kind}"><td class="kdoc-diff-code-ln">${escapeHtml(
        lineNum,
      )}</td><td class="kdoc-diff-code-gutter">${escapeHtml(
        marker,
      )}</td><td class="kdoc-diff-code-src"><code>${codeHtml}</code></td></tr>`;
    }
    return `<tr class="kdoc-diff-code-line kdoc-diff-code-line-${line.kind}"><td class="kdoc-diff-code-ln">${escapeHtml(
      oldNum,
    )}</td><td class="kdoc-diff-code-ln">${escapeHtml(
      newNum,
    )}</td><td class="kdoc-diff-code-gutter">${escapeHtml(
      marker,
    )}</td><td class="kdoc-diff-code-src"><code>${codeHtml}</code></td></tr>`;
  };

  const colSpan = side === "unified" ? 4 : 3;
  const bodyHtml = detail.segments
    .map((seg) => {
      if (seg.kind === "line") {
        return renderCodeRow(seg.line);
      }
      noteStateDependency({ kind: "codeLines", id: seg.id });
      if (options.expandedCodeLineGroups?.has(seg.id)) {
        return seg.lines.map(renderCodeRow).join("");
      }
      return `<tr class="kdoc-diff-code-fold-row"><td colspan="${colSpan}"><button type="button" class="kdoc-diff-fold-btn kdoc-diff-code-fold-btn" data-diff-expand-code-lines="${escapeHtml(
        seg.id,
      )}">··· 展开 ${seg.count} 行未变更代码 ···</button></td></tr>`;
    })
    .join("");

  return `<figure class="kdoc-code kdoc-diff-code"${
    activeLang ? ` data-language="${escapeHtml(activeLang)}"` : ""
  }><figcaption class="kdoc-code-bar"><span class="kdoc-code-lang">${escapeHtml(
    langLabel,
  )}</span><span class="kdoc-diff-code-stats">${statsParts.join(" ")}</span></figcaption><div class="kdoc-code-scroll kdoc-diff-code-scroll" tabindex="0"><table class="kdoc-diff-code-table"><tbody>${bodyHtml}</tbody></table></div></figure>`;
}

function renderMermaidDiffHtml(
  block: KdocBlockDiff,
  detail: KdocMermaidDiffDetail,
  side: KdocDiffRenderSide,
  options: KdocDiffRenderOptions,
): string {
  const showSourceDiff = detail.stats.added > 0 || detail.stats.removed > 0;
  const activeCode =
    side === "left"
      ? detail.leftCode
      : block.status === "removed"
        ? detail.leftCode
        : detail.rightCode;
  const activeAlign =
    side === "left"
      ? detail.leftAlign
      : block.status === "removed"
        ? detail.leftAlign
        : detail.rightAlign;
  const rendered = renderMermaidToHtml(activeCode);

  let diagramHtml: string;
  if (!activeCode.trim()) {
    diagramHtml = `<div class="kdoc-mermaid-block" data-mermaid-align="${activeAlign}" data-mermaid-code=""><div class="kdoc-mermaid-preview"><span class="kdoc-mermaid-empty">空图表</span></div></div>`;
  } else if (rendered.ok && rendered.svg) {
    diagramHtml = `<div class="kdoc-mermaid-block" data-mermaid-align="${activeAlign}" data-mermaid-code="${escapeHtml(
      activeCode,
    )}"><div class="kdoc-mermaid-preview"><div class="kdoc-mermaid-render">${rendered.svg}</div></div></div>`;
  } else if (rendered.pendingBrowser) {
    diagramHtml = `<div class="kdoc-mermaid-block" data-mermaid-align="${activeAlign}" data-mermaid-code="${escapeHtml(
      activeCode,
    )}" data-mermaid-pending="true"><div class="kdoc-mermaid-preview"><div class="kdoc-mermaid-render"><pre class="kdoc-mermaid-fallback-code"><code>${escapeHtml(
      activeCode,
    )}</code></pre></div></div></div>`;
  } else {
    diagramHtml = `<div class="kdoc-mermaid-block" data-mermaid-align="${activeAlign}" data-mermaid-code="${escapeHtml(
      activeCode,
    )}" data-mermaid-error="true"><div class="kdoc-mermaid-preview"><pre class="kdoc-mermaid-fallback-code"><code>${escapeHtml(
      activeCode,
    )}</code></pre></div><div class="kdoc-mermaid-error-msg">${escapeHtml(
      rendered.error || "Mermaid 语法解析失败",
    )}</div></div>`;
  }

  if (!showSourceDiff) {
    return diagramHtml;
  }

  const sourceDiffHtml = renderCodeBlockDiffHtml(
    block,
    {
      kind: "codeBlock",
      leftLanguage: "mermaid",
      rightLanguage: "mermaid",
      languageChanged: false,
      lines: detail.lines,
      segments: detail.segments,
      truncated: detail.truncated,
      stats: detail.stats,
    },
    side,
    options,
  );
  return `<div class="kdoc-diff-mermaid">${diagramHtml}<div class="kdoc-diff-mermaid-source">${sourceDiffHtml}</div></div>`;
}

/* ------------------------------------------------------------------ lists */

function renderListDiffHtml(
  _block: KdocBlockDiff,
  detail: KdocListDiffDetail,
  side: KdocDiffRenderSide,
  options: KdocDiffRenderOptions,
): string {
  const isOrdered = detail.listType === "orderedList";
  const isSteps = detail.listType === "steps";
  const isTask = detail.listType === "taskList";
  const tag = isOrdered || isSteps ? "ol" : "ul";
  const listClass = isTask
    ? "kdoc-tasklist"
    : isSteps
      ? "kdoc-steps"
      : isOrdered
        ? "kdoc-list kdoc-list-ordered"
        : "kdoc-list";
  const startValue =
    isOrdered &&
    ((side === "left"
      ? detail.leftStart
      : (detail.rightStart ?? detail.leftStart)) ??
      1);
  const startAttr =
    isOrdered && typeof startValue === "number" ? ` start="${startValue}"` : "";

  const itemsHtml = detail.items
    .map((item) => {
      if (side === "left" && item.status === "added") return "";
      if (side === "right" && item.status === "removed") return "";
      const statusMeta = STATUS_META[item.status];
      const itemClasses = [
        isTask ? "kdoc-task" : isSteps ? "kdoc-step" : "kdoc-list-item",
        `kdoc-diff-list-item-${item.status}`,
      ].join(" ");
      const itemBadge =
        item.status !== "unchanged"
          ? `<span class="kdoc-diff-status-pill kdoc-diff-status-pill-${escapeHtml(statusMeta.tone)}">${escapeHtml(statusMeta.symbol)} ${escapeHtml(statusMeta.label)}</span>`
          : "";
      const extraBadges = item.badges.map(renderSemanticBadgeHtml).join("");
      const childrenHtml = item.children
        .map((child) =>
          renderBlockDiffHtml(child, side, { ...options, nested: true }),
        )
        .join("");

      if (isTask) {
        const checked =
          side === "left"
            ? item.leftChecked === true
            : (item.rightChecked ?? item.leftChecked) === true;
        return `<li class="${itemClasses}" data-checked="${
          checked ? "true" : "false"
        }"><input type="checkbox" class="kdoc-task-checkbox" disabled${
          checked ? " checked" : ""
        } aria-label="${checked ? "已完成" : "未完成"}"><div class="kdoc-task-body">${
          itemBadge || extraBadges
            ? `<div class="kdoc-diff-inline-badges">${itemBadge}${extraBadges}</div>`
            : ""
        }${childrenHtml}</div></li>`;
      }

      return `<li class="${itemClasses}">${
        itemBadge || extraBadges
          ? `<div class="kdoc-diff-inline-badges">${itemBadge}${extraBadges}</div>`
          : ""
      }${childrenHtml}</li>`;
    })
    .join("");

  return `<${tag} class="${listClass}"${startAttr}>${itemsHtml}</${tag}>`;
}

/* ------------------------------------------------------------- containers */

function renderContainerDiffHtml(
  block: KdocBlockDiff,
  detail: KdocContainerDiffDetail,
  side: KdocDiffRenderSide,
  options: KdocDiffRenderOptions,
): string {
  const childrenHtml = detail.children
    .map((child) =>
      renderBlockDiffHtml(child, side, { ...options, nested: true }),
    )
    .join("");

  if (detail.containerType === "section") {
    return `<section class="kdoc-section kdoc-diff-container">${childrenHtml}</section>`;
  }

  if (detail.containerType === "blockquote") {
    return `<blockquote class="kdoc-blockquote kdoc-diff-container">${childrenHtml}</blockquote>`;
  }

  if (detail.containerType === "callout") {
    const kind =
      side === "left"
        ? (detail.leftCalloutKind ?? detail.rightCalloutKind ?? "info")
        : (detail.rightCalloutKind ?? detail.leftCalloutKind ?? "info");
    const safeKind = CALLOUT_LABELS[kind] ? kind : "info";
    const labels = options.locale
      ? calloutLabels(options.locale)
      : CALLOUT_LABELS;
    const kindLabel =
      side === "unified" &&
      detail.leftCalloutKind &&
      detail.rightCalloutKind &&
      detail.leftCalloutKind !== detail.rightCalloutKind
        ? `${labels[detail.leftCalloutKind] ?? detail.leftCalloutKind} → ${labels[detail.rightCalloutKind] ?? detail.rightCalloutKind}`
        : (labels[safeKind] ?? safeKind);
    return `<aside class="kdoc-callout kdoc-diff-container" data-kind="${escapeHtml(
      safeKind,
    )}"><div class="kdoc-callout-title">${escapeHtml(
      kindLabel,
    )}</div><div class="kdoc-callout-body">${childrenHtml}</div></aside>`;
  }

  // details
  const openAttr = detail.defaultOpen ? " open" : "";
  const summaryHtml =
    detail.summarySpans && detail.summarySpans.length > 0
      ? renderInlineSpansHtml(detail.summarySpans, side)
      : escapeHtml(
          (side === "left"
            ? (detail.leftSummary ?? detail.rightSummary)
            : (detail.rightSummary ?? detail.leftSummary)) || "详情",
        );

  return `<details class="kdoc-details kdoc-diff-container"${openAttr} data-diff-details-id="${escapeHtml(
    block.anchorId,
  )}"><summary class="kdoc-details-summary">${summaryHtml}</summary><div class="kdoc-diff-details-body">${childrenHtml}</div></details>`;
}

/* ------------------------------------------------------------------- tabs */

function renderTabsDiffHtml(
  block: KdocBlockDiff,
  detail: KdocTabsDiffDetail,
  side: KdocDiffRenderSide,
  options: KdocDiffRenderOptions,
): string {
  const visibleTabs = detail.tabs.filter((tab) => {
    if (side === "left" && tab.status === "added") return false;
    if (side === "right" && tab.status === "removed") return false;
    return true;
  });
  if (visibleTabs.length === 0) {
    return `<div class="kdoc-diff-empty-note">（空选项卡）</div>`;
  }

  noteStateDependency({ kind: "tabs", anchorId: block.anchorId });
  const expandAll = options.expandedAllTabs?.has(block.anchorId) ?? false;
  const rawSelected = lookupSelectedTab(options.selectedTabs, block.anchorId);
  const defaultIdxInVisible = Math.max(
    0,
    visibleTabs.findIndex((t) => t.hasChanges),
  );
  const selectedIndex =
    rawSelected !== undefined &&
    rawSelected >= 0 &&
    rawSelected < visibleTabs.length
      ? rawSelected
      : defaultIdxInVisible;

  const barButtons = visibleTabs
    .map((tab, idx) => {
      const selected = !expandAll && idx === selectedIndex;
      const labelHtml =
        tab.labelChanged && tab.labelSpans && tab.labelSpans.length > 0
          ? renderInlineSpansHtml(tab.labelSpans, side)
          : escapeHtml(
              (side === "left"
                ? (tab.leftLabel ?? tab.rightLabel)
                : (tab.rightLabel ?? tab.leftLabel)) || `页签 ${idx + 1}`,
            );
      const markerHtml =
        tab.marker !== null
          ? `<span class="kdoc-diff-tab-marker kdoc-diff-tab-marker-${escapeHtml(tab.status)}" aria-label="${escapeHtml(STATUS_META[tab.status].label)}">${escapeHtml(tab.marker)}</span>`
          : "";
      return `<button type="button" class="kdoc-tab-btn kdoc-diff-tab-btn" role="tab" data-diff-tabs-block="${escapeHtml(
        block.anchorId,
      )}" data-diff-tab-index="${idx}" aria-selected="${
        selected ? "true" : "false"
      }">${markerHtml}${labelHtml}</button>`;
    })
    .join("");

  const expandToggleBtn =
    detail.changedTabIndices.length > 0
      ? `<button type="button" class="kdoc-diff-tabs-expand-btn" data-diff-tabs-expand-all="${escapeHtml(
          block.anchorId,
        )}" aria-pressed="${expandAll ? "true" : "false"}">${
          expandAll ? "收起为单页签" : "展开全部变更页签"
        }</button>`
      : "";

  const panelsHtml = visibleTabs
    .map((tab, idx) => {
      const isVisible = expandAll
        ? tab.hasChanges || visibleTabs.length <= 1
        : idx === selectedIndex;
      const label =
        (side === "left"
          ? (tab.leftLabel ?? tab.rightLabel)
          : (tab.rightLabel ?? tab.leftLabel)) || `页签 ${idx + 1}`;
      const statusBadge =
        tab.status !== "unchanged"
          ? `<span class="kdoc-diff-status-pill kdoc-diff-status-pill-${escapeHtml(
              STATUS_META[tab.status].tone,
            )}">${escapeHtml(STATUS_META[tab.status].symbol)} ${escapeHtml(
              STATUS_META[tab.status].label,
            )}</span>`
          : "";
      const body = tab.children
        .map((child) =>
          renderBlockDiffHtml(child, side, { ...options, nested: true }),
        )
        .join("");
      return `<section class="kdoc-tab kdoc-diff-tab-panel${
        expandAll ? " is-expanded-all" : ""
      }" role="tabpanel"${isVisible ? "" : " hidden"} aria-label="${escapeHtml(
        label,
      )}"><h3 class="kdoc-tab-label">${statusBadge}${escapeHtml(
        label,
      )}</h3>${body || '<div class="kdoc-diff-empty-note">（空页签内容）</div>'}</section>`;
    })
    .join("");

  // axe `aria-required-children`: role="tablist" 只能包含 role="tab" 子项，
  // 因此把 tablist 收窄到内层按钮组，「展开全部变更页签」作为同级工具按钮。
  return `<div class="kdoc-tabs kdoc-diff-tabs${
    expandAll ? " is-expanded-all" : ""
  }" data-diff-tabs-block="${escapeHtml(
    block.anchorId,
  )}"><div class="kdoc-tabs-bar kdoc-diff-tabs-bar"><div class="kdoc-diff-tabs-list" role="tablist" aria-label="变更页签">${barButtons}</div>${expandToggleBtn}</div><div class="kdoc-tabs-panels">${panelsHtml}</div></div>`;
}

/* ---------------------------------------------------------------- columns */

function renderColumnsDiffHtml(
  _block: KdocBlockDiff,
  detail: KdocColumnsDiffDetail,
  side: KdocDiffRenderSide,
  options: KdocDiffRenderOptions,
): string {
  const visibleCols = detail.columns.filter((col) => {
    if (side === "left" && col.status === "added") return false;
    if (side === "right" && col.status === "removed") return false;
    return true;
  });
  if (visibleCols.length === 0) {
    return `<div class="kdoc-diff-empty-note">（空分栏）</div>`;
  }

  const gapVal =
    side === "left" ? detail.leftGap : (detail.rightGap ?? detail.leftGap);
  const gapPx =
    typeof gapVal === "number" &&
    Number.isInteger(gapVal) &&
    gapVal >= 0 &&
    gapVal <= 64
      ? gapVal
      : 16;

  const template = visibleCols
    .map((col) => {
      const w =
        side === "left" ? col.leftWidth : (col.rightWidth ?? col.leftWidth);
      if (typeof w === "number" && Number.isFinite(w) && w >= 10 && w <= 90) {
        return `minmax(0, ${Math.round(w)}fr)`;
      }
      return "minmax(0, 1fr)";
    })
    .join(" ");

  const colsHtml = visibleCols
    .map((col) => {
      const statusMeta = STATUS_META[col.status];
      const statusPill =
        col.status !== "unchanged"
          ? `<span class="kdoc-diff-status-pill kdoc-diff-status-pill-${escapeHtml(statusMeta.tone)}">${escapeHtml(statusMeta.symbol)} ${escapeHtml(statusMeta.label)}</span>`
          : "";
      const badgesHtml = col.badges.map(renderSemanticBadgeHtml).join("");
      const metaBar =
        statusPill || badgesHtml
          ? `<div class="kdoc-diff-column-meta">${statusPill}${badgesHtml}</div>`
          : "";
      const bodyHtml = col.children
        .map((child) =>
          renderBlockDiffHtml(child, side, { ...options, nested: true }),
        )
        .join("");
      const toneClass =
        col.status !== "unchanged"
          ? ` kdoc-diff-column-${escapeHtml(statusMeta.tone)}`
          : "";
      const activeWidth =
        side === "left" ? col.leftWidth : (col.rightWidth ?? col.leftWidth);
      const widthAttr =
        typeof activeWidth === "number" &&
        Number.isFinite(activeWidth) &&
        activeWidth >= 10 &&
        activeWidth <= 90
          ? ` data-column-width="${Math.round(activeWidth)}"`
          : "";
      return `<div class="kdoc-column kdoc-diff-column${toneClass}"${widthAttr}>${metaBar}${bodyHtml || '<div class="kdoc-diff-empty-note">（空列）</div>'}</div>`;
    })
    .join("");

  return `<div class="kdoc-columns kdoc-diff-columns" data-columns-count="${visibleCols.length}" style="grid-template-columns: ${escapeHtml(template)}; gap: ${gapPx}px">${colsHtml}</div>`;
}

/* ------------------------------------------------------------------ image */

function formatAltSummary(info: KdocImageSideInfo): string {
  if (info.altTextMode === "default") return "默认（素材 AltText）";
  if (info.altTextMode === "empty_override") return "（显式空 AltText）";
  return info.altText ?? "";
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof (value as PromiseLike<T>).then === "function"
  );
}

function renderSingleImagePane(
  info: KdocImageSideInfo,
  roleLabel: string | null,
  tone: "removed" | "added" | "neutral",
  options: KdocDiffRenderOptions,
): string {
  let resolved =
    lookupAsset(options.resolvedAssets?.images, info.assetId) ??
    (info.src
      ? (lookupAsset(
          options.resolvedAssets?.images,
          imageDiffCacheKey({ src: info.src }),
        ) ?? lookupAsset(options.resolvedAssets?.images, info.src))
      : undefined);

  const imagePolicy = resolveImageSrcPolicy(options, options.resourceAdapter);
  let src: string | null = null;
  if (resolved) {
    if (!resolved.status || resolved.status === "ready") {
      src = safeImageSrc(resolved.src, imagePolicy);
    }
  } else if (options.resourceAdapter) {
    try {
      const adapterResult = options.resourceAdapter.resolveImage({
        ...(info.assetId ? { assetId: info.assetId } : {}),
        ...(info.src ? { src: info.src } : {}),
        ...(info.altText !== undefined ? { altText: info.altText } : {}),
      });
      if (!isPromiseLike(adapterResult)) {
        if (adapterResult.status === "ready" && adapterResult.src) {
          resolved = {
            src: adapterResult.src,
            alt: adapterResult.altText,
            name: adapterResult.name,
            status: "ready",
          };
          src = safeImageSrc(adapterResult.src, imagePolicy);
        } else {
          resolved = {
            src: "",
            name: adapterResult.name,
            status: adapterResult.status,
          };
        }
      }
    } catch {
      // 不可用素材保持 honest placeholder
    }
  } else if (options.imageSourceMode !== "asset-only" && info.src) {
    src = safeImageSrc(info.src, imagePolicy);
  }

  const alt =
    info.altTextMode === "empty_override"
      ? ""
      : info.altTextMode === "custom"
        ? (info.altText ?? "")
        : (resolved?.alt ?? "");
  const align = imageAlign(info.align);
  const sizeStyle = styleAttr([
    typeof info.width === "number" ? `width: ${info.width}px` : null,
    typeof info.height === "number" ? `height: ${info.height}px` : null,
  ]);
  const mediaHtml = src
    ? `<img class="kdoc-image-img" src="${escapeHtml(src)}" alt="${escapeHtml(
        alt,
      )}" loading="lazy"${sizeStyle} />`
    : `<div class="kdoc-diff-asset-placeholder">图片素材 · ${escapeHtml(
        resolved?.name || info.assetId || (info.src ? "外部图片" : "未知素材"),
      )}</div>`;

  return `<figure class="kdoc-image kdoc-diff-image-card kdoc-diff-image-${tone}" style="text-align: ${escapeHtml(
    align,
  )}">${
    roleLabel
      ? `<div class="kdoc-diff-image-role">${escapeHtml(roleLabel)}</div>`
      : ""
  }${mediaHtml}<figcaption class="kdoc-image-caption">${escapeHtml(
    formatAltSummary(info),
  )}</figcaption></figure>`;
}

function renderImageDiffHtml(
  _block: KdocBlockDiff,
  detail: KdocImageDiffDetail,
  side: KdocDiffRenderSide,
  options: KdocDiffRenderOptions,
): string {
  const imageChanged = detail.assetIdChanged || detail.srcChanged === true;
  if (side === "left") {
    return detail.left
      ? renderSingleImagePane(
          detail.left,
          null,
          imageChanged ? "removed" : "neutral",
          options,
        )
      : "";
  }
  if (side === "right") {
    return detail.right
      ? renderSingleImagePane(
          detail.right,
          null,
          imageChanged ? "added" : "neutral",
          options,
        )
      : "";
  }

  if (imageChanged && detail.left && detail.right) {
    return `<div class="kdoc-diff-image-pair">
      ${renderSingleImagePane(detail.left, "- 原图", "removed", options)}
      ${renderSingleImagePane(detail.right, "+ 新图", "added", options)}
    </div>`;
  }
  const active = detail.right ?? detail.left;
  if (!active)
    return `<div class="kdoc-diff-empty-note">（图片引用为空）</div>`;
  const tone = !detail.left ? "added" : !detail.right ? "removed" : "neutral";
  return renderSingleImagePane(active, null, tone, options);
}

/* ---------------------------------------------------------------- drawing */

function renderSingleDrawingPane(
  info: KdocDrawingSideInfo,
  roleLabel: string | null,
  tone: "removed" | "added" | "neutral",
  options: KdocDiffRenderOptions,
): string {
  const key = `${info.drawingId}:${info.version}`;
  const resolved = lookupAsset(options.resolvedAssets?.drawings, key);
  const src = safeDrawingSrc(resolved?.src);
  const title = info.title ?? resolved?.title ?? "";
  const alt = title || `画板 ${info.drawingId} v${info.version}`;
  const align =
    info.align === "left" || info.align === "right" ? info.align : "center";
  const imgStyle =
    typeof info.width === "number" ? ` style="width: ${info.width}px"` : "";
  const mediaHtml = src
    ? `<div class="kdoc-drawing-surface"><img class="kdoc-drawing-img" src="${escapeHtml(
        src,
      )}" alt="${escapeHtml(alt)}" loading="lazy"${imgStyle} /></div>`
    : `<div class="kdoc-diff-asset-placeholder">画板 · ${escapeHtml(
        title || `${info.drawingId} v${info.version}`,
      )}</div>`;
  const captionText = title
    ? `${title} (v${info.version})`
    : `v${info.version}`;

  return `<figure class="kdoc-drawing kdoc-diff-image-card kdoc-diff-image-${tone}" data-node="drawingBlock" data-drawing-align="${escapeHtml(
    align,
  )}">${
    roleLabel
      ? `<div class="kdoc-diff-image-role">${escapeHtml(roleLabel)}</div>`
      : ""
  }${mediaHtml}<figcaption class="kdoc-drawing-caption">${escapeHtml(
    captionText,
  )}</figcaption></figure>`;
}

function renderDrawingDiffHtml(
  _block: KdocBlockDiff,
  detail: KdocDrawingDiffDetail,
  side: KdocDiffRenderSide,
  options: KdocDiffRenderOptions,
): string {
  const changedMedia = detail.drawingIdChanged || detail.versionChanged;
  if (side === "left") {
    return detail.left
      ? renderSingleDrawingPane(
          detail.left,
          null,
          changedMedia ? "removed" : "neutral",
          options,
        )
      : "";
  }
  if (side === "right") {
    return detail.right
      ? renderSingleDrawingPane(
          detail.right,
          null,
          changedMedia ? "added" : "neutral",
          options,
        )
      : "";
  }

  if (changedMedia && detail.left && detail.right) {
    return `<div class="kdoc-diff-image-pair">
      ${renderSingleDrawingPane(
        detail.left,
        `- 原画板 v${detail.left.version}`,
        "removed",
        options,
      )}
      ${renderSingleDrawingPane(
        detail.right,
        `+ 新画板 v${detail.right.version}`,
        "added",
        options,
      )}
    </div>`;
  }
  const active = detail.right ?? detail.left;
  if (!active)
    return `<div class="kdoc-diff-empty-note">（画板引用为空）</div>`;
  const tone = !detail.left ? "added" : !detail.right ? "removed" : "neutral";
  return renderSingleDrawingPane(active, null, tone, options);
}

/* --------------------------------------------------------------- resource */

function renderSingleMathHtml(
  latex: string,
  align: "left" | "center" | "right",
): string {
  const rendered = renderLatexToHtml(latex, { displayMode: true });
  const inner = !latex.trim()
    ? `<span class="kdoc-math-empty">空公式</span>`
    : rendered.html ||
      `<code class="kdoc-math-error">${escapeHtml(latex)}</code>`;
  return `<div class="kdoc-math-block" data-math-align="${align}" data-latex="${escapeHtml(latex)}">${inner}</div>`;
}

function renderResourcePairHtml(
  leftRole: string,
  leftCardHtml: string,
  rightRole: string,
  rightCardHtml: string,
): string {
  return `<div class="kdoc-diff-resource-pair"><div class="kdoc-diff-resource-pane kdoc-diff-resource-removed"><div class="kdoc-diff-image-role">${escapeHtml(leftRole)}</div>${leftCardHtml}</div><div class="kdoc-diff-resource-pane kdoc-diff-resource-added"><div class="kdoc-diff-image-role">${escapeHtml(rightRole)}</div>${rightCardHtml}</div></div>`;
}

function renderAttachmentCardHtml(
  attrs: Record<string, unknown>,
  options: KdocDiffRenderOptions,
): string {
  const assetId = typeof attrs.assetId === "string" ? attrs.assetId : "";
  const resolved = lookupAsset(options.resolvedAssets?.attachments, assetId);
  const name = resolved?.name || `附件 (${assetId || "未指定"})`;
  const metaText = formatAttachmentMeta(
    resolved?.mediaType,
    resolved?.byteSize,
  );
  const kind = attachmentKindOf(resolved?.mediaType);
  const href = safeImageSrc(resolved?.href);
  const titleHtml = href
    ? `<a class="kdoc-link" href="${escapeHtml(href)}" download>${escapeHtml(name)}</a>`
    : escapeHtml(name);
  return `<div class="kdoc-attachment kdoc-diff-resource-card" data-attachment-kind="${escapeHtml(
    kind,
  )}"><div class="kdoc-attachment-header"><span class="kdoc-attachment-icon" aria-hidden="true"></span><span class="kdoc-attachment-label">附件</span></div><div class="kdoc-attachment-body"><span class="kdoc-attachment-name">${titleHtml}</span>${
    metaText
      ? `<span class="kdoc-attachment-meta">${escapeHtml(metaText)}</span>`
      : ""
  }</div></div>`;
}

function renderDocumentRefCardHtml(
  attrs: Record<string, unknown>,
  options: KdocDiffRenderOptions,
): string {
  const documentId =
    typeof attrs.documentId === "string" ? attrs.documentId : "";
  const blockId = typeof attrs.blockId === "string" ? attrs.blockId : "";
  const resolved = lookupAsset(options.resolvedAssets?.documents, documentId);
  const title = resolved?.title || documentId || "未指定文档";
  return `<div class="kdoc-ref-card kdoc-diff-resource-card"><span class="kdoc-ref-badge">相关文档</span><span class="kdoc-ref-title">${escapeHtml(
    title,
  )}${blockId ? ` <span class="kdoc-diff-ref-anchor">#${escapeHtml(blockId)}</span>` : ""}</span></div>`;
}

function renderDocumentIncludeCardHtml(
  attrs: Record<string, unknown>,
  options: KdocDiffRenderOptions,
): string {
  const documentId =
    typeof attrs.documentId === "string" ? attrs.documentId : "";
  const blockId = typeof attrs.blockId === "string" ? attrs.blockId : "";
  const revision =
    typeof attrs.revision === "number" ? attrs.revision : undefined;
  const headingOffset =
    typeof attrs.headingOffset === "number" && attrs.headingOffset > 0
      ? attrs.headingOffset
      : 0;
  const resolved = lookupAsset(options.resolvedAssets?.documents, documentId);
  const title = resolved?.title || documentId || "未指定文档";
  const revLabel = revision !== undefined ? `#${revision}` : "Live";
  const metaParts = [
    blockId ? `#${blockId}` : "",
    revLabel,
    headingOffset > 0 ? `+${headingOffset}` : "",
  ].filter(Boolean);
  return `<div class="kdoc-ref-card kdoc-diff-resource-card kdoc-include"><span class="kdoc-ref-badge">文档展开</span><span class="kdoc-ref-title">${escapeHtml(
    title,
  )} <span class="kdoc-diff-ref-anchor">${escapeHtml(metaParts.join(" · "))}</span></span></div>`;
}

function renderApiRefCardHtml(attrs: Record<string, unknown>): string {
  const apiId =
    typeof attrs.apiDefinitionId === "string" ? attrs.apiDefinitionId : "";
  const opId = typeof attrs.operationId === "string" ? attrs.operationId : "";
  return `<div class="kdoc-ref-card kdoc-diff-resource-card"><span class="kdoc-ref-badge">API 引用</span><span class="kdoc-ref-title">${escapeHtml(
    apiId || "未指定 API",
  )}${opId ? ` · ${escapeHtml(opId)}` : ""}</span></div>`;
}

function renderEmbedCardHtml(attrs: Record<string, unknown>): string {
  const provider = typeof attrs.provider === "string" ? attrs.provider : "";
  const resourceId =
    typeof attrs.resourceId === "string" ? attrs.resourceId : "";
  const providerLabel = EMBED_PROVIDER_LABELS[provider] ?? (provider || "嵌入");
  return `<div class="kdoc-ref-card kdoc-diff-resource-card"><span class="kdoc-ref-badge">外部嵌入</span><span class="kdoc-ref-title">${escapeHtml(
    providerLabel,
  )}${resourceId ? ` · ${escapeHtml(resourceId)}` : ""}</span></div>`;
}

function normalizeMathBlockAlign(value: unknown): "left" | "center" | "right" {
  return value === "left" || value === "center" || value === "right"
    ? value
    : "center";
}

function renderResourceDiffHtml(
  block: KdocBlockDiff,
  detail: KdocResourceDiffDetail,
  side: KdocDiffRenderSide,
  options: KdocDiffRenderOptions,
): string {
  const attrs =
    (side === "left"
      ? (detail.leftAttrs ?? detail.rightAttrs)
      : (detail.rightAttrs ?? detail.leftAttrs)) ?? {};

  switch (detail.kind) {
    case "attachment": {
      if (side === "unified" && detail.leftAttrs && detail.rightAttrs) {
        const lAsset =
          typeof detail.leftAttrs.assetId === "string"
            ? detail.leftAttrs.assetId
            : "";
        const rAsset =
          typeof detail.rightAttrs.assetId === "string"
            ? detail.rightAttrs.assetId
            : "";
        if (lAsset !== rAsset) {
          return renderResourcePairHtml(
            "- 原附件",
            renderAttachmentCardHtml(detail.leftAttrs, options),
            "+ 新附件",
            renderAttachmentCardHtml(detail.rightAttrs, options),
          );
        }
      }
      return renderAttachmentCardHtml(attrs, options);
    }

    case "snippetRef": {
      const snippetId =
        typeof attrs.snippetId === "string" ? attrs.snippetId : "";
      const revision = typeof attrs.revision === "number" ? attrs.revision : 0;
      const snippetKey = `${snippetId}:${revision}`;
      const resolved =
        lookupAsset(options.resolvedAssets?.snippets, snippetKey) ??
        lookupAsset(options.resolvedAssets?.snippets, snippetId);
      const snippetName = resolved?.name || snippetId || "未命名片段";

      const lId =
        typeof detail.leftAttrs?.snippetId === "string"
          ? detail.leftAttrs.snippetId
          : "";
      const lRev =
        typeof detail.leftAttrs?.revision === "number"
          ? detail.leftAttrs.revision
          : 0;
      const rId =
        typeof detail.rightAttrs?.snippetId === "string"
          ? detail.rightAttrs.snippetId
          : "";
      const rRev =
        typeof detail.rightAttrs?.revision === "number"
          ? detail.rightAttrs.revision
          : 0;
      const pairKey = `${lId}:${lRev}->${rId}:${rRev}`;
      const diffBlocks =
        lookupAsset(options.resolvedAssets?.snippetDiffs, pairKey) ??
        lookupAsset(options.resolvedAssets?.snippetDiffs, snippetKey);
      noteStateDependency({ kind: "snippets", anchorId: block.anchorId });
      const isExpanded = options.expandedSnippets?.has(block.anchorId) ?? false;
      const hasBody = Boolean(
        (diffBlocks && diffBlocks.length > 0) ||
        (resolved?.rightBlocks && resolved.rightBlocks.length > 0) ||
        (resolved?.leftBlocks && resolved.leftBlocks.length > 0),
      );
      const toggleBtn = hasBody
        ? `<button type="button" class="kdoc-diff-snippet-toggle" data-diff-toggle-snippet="${escapeHtml(
            block.anchorId,
          )}" aria-expanded="${isExpanded ? "true" : "false"}">${
            isExpanded ? "收起片段正文对比" : "展开片段正文对比"
          }</button>`
        : "";
      let bodyHtml = "";
      if (isExpanded && diffBlocks && diffBlocks.length > 0) {
        bodyHtml = `<div class="kdoc-diff-snippet-body">${diffBlocks
          .map((sub) =>
            renderBlockDiffHtml(sub, side, { ...options, nested: true }),
          )
          .join("")}</div>`;
      } else if (isExpanded && resolved) {
        const computed = buildKdocDocumentDiff(
          resolved.leftBlocks ?? [],
          resolved.rightBlocks ?? [],
          { collapseUnchanged: false },
        );
        bodyHtml = `<div class="kdoc-diff-snippet-body">${computed.blocks
          .map((sub) =>
            renderBlockDiffHtml(sub, side, { ...options, nested: true }),
          )
          .join("")}</div>`;
      }
      return `<div class="kdoc-snippet kdoc-diff-resource-card"><div class="kdoc-snippet-label kdoc-snippet-header"><span class="kdoc-snippet-meta"><span class="kdoc-snippet-badge">引用片段</span><span class="kdoc-snippet-title">${escapeHtml(
        snippetName,
      )}</span><span class="kdoc-snippet-revision">修订 #${revision}</span></span>${toggleBtn}</div>${bodyHtml}</div>`;
    }

    case "documentRef": {
      if (side === "unified" && detail.leftAttrs && detail.rightAttrs) {
        const lDoc =
          typeof detail.leftAttrs.documentId === "string"
            ? detail.leftAttrs.documentId
            : "";
        const rDoc =
          typeof detail.rightAttrs.documentId === "string"
            ? detail.rightAttrs.documentId
            : "";
        const lBlk =
          typeof detail.leftAttrs.blockId === "string"
            ? detail.leftAttrs.blockId
            : "";
        const rBlk =
          typeof detail.rightAttrs.blockId === "string"
            ? detail.rightAttrs.blockId
            : "";
        if (lDoc !== rDoc || lBlk !== rBlk) {
          return renderResourcePairHtml(
            "- 原文档引用",
            renderDocumentRefCardHtml(detail.leftAttrs, options),
            "+ 新文档引用",
            renderDocumentRefCardHtml(detail.rightAttrs, options),
          );
        }
      }
      return renderDocumentRefCardHtml(attrs, options);
    }

    case "documentInclude": {
      if (side === "unified" && detail.leftAttrs && detail.rightAttrs) {
        const lDoc =
          typeof detail.leftAttrs.documentId === "string"
            ? detail.leftAttrs.documentId
            : "";
        const rDoc =
          typeof detail.rightAttrs.documentId === "string"
            ? detail.rightAttrs.documentId
            : "";
        const lBlk =
          typeof detail.leftAttrs.blockId === "string"
            ? detail.leftAttrs.blockId
            : "";
        const rBlk =
          typeof detail.rightAttrs.blockId === "string"
            ? detail.rightAttrs.blockId
            : "";
        const lRev =
          typeof detail.leftAttrs.revision === "number"
            ? detail.leftAttrs.revision
            : undefined;
        const rRev =
          typeof detail.rightAttrs.revision === "number"
            ? detail.rightAttrs.revision
            : undefined;
        const lOffset =
          typeof detail.leftAttrs.headingOffset === "number"
            ? detail.leftAttrs.headingOffset
            : 0;
        const rOffset =
          typeof detail.rightAttrs.headingOffset === "number"
            ? detail.rightAttrs.headingOffset
            : 0;
        if (
          lDoc !== rDoc ||
          lBlk !== rBlk ||
          lRev !== rRev ||
          lOffset !== rOffset
        ) {
          return renderResourcePairHtml(
            "- 原文档展开",
            renderDocumentIncludeCardHtml(detail.leftAttrs, options),
            "+ 新文档展开",
            renderDocumentIncludeCardHtml(detail.rightAttrs, options),
          );
        }
      }
      return renderDocumentIncludeCardHtml(attrs, options);
    }

    case "apiRef": {
      if (side === "unified" && detail.leftAttrs && detail.rightAttrs) {
        const lApi =
          typeof detail.leftAttrs.apiDefinitionId === "string"
            ? detail.leftAttrs.apiDefinitionId
            : "";
        const rApi =
          typeof detail.rightAttrs.apiDefinitionId === "string"
            ? detail.rightAttrs.apiDefinitionId
            : "";
        const lOp =
          typeof detail.leftAttrs.operationId === "string"
            ? detail.leftAttrs.operationId
            : "";
        const rOp =
          typeof detail.rightAttrs.operationId === "string"
            ? detail.rightAttrs.operationId
            : "";
        if (lApi !== rApi || lOp !== rOp) {
          return renderResourcePairHtml(
            "- 原 API 引用",
            renderApiRefCardHtml(detail.leftAttrs),
            "+ 新 API 引用",
            renderApiRefCardHtml(detail.rightAttrs),
          );
        }
      }
      return renderApiRefCardHtml(attrs);
    }

    case "embed": {
      if (side === "unified" && detail.leftAttrs && detail.rightAttrs) {
        const lProv =
          typeof detail.leftAttrs.provider === "string"
            ? detail.leftAttrs.provider
            : "";
        const rProv =
          typeof detail.rightAttrs.provider === "string"
            ? detail.rightAttrs.provider
            : "";
        const lRes =
          typeof detail.leftAttrs.resourceId === "string"
            ? detail.leftAttrs.resourceId
            : "";
        const rRes =
          typeof detail.rightAttrs.resourceId === "string"
            ? detail.rightAttrs.resourceId
            : "";
        if (lProv !== rProv || lRes !== rRes) {
          return renderResourcePairHtml(
            "- 原外部嵌入",
            renderEmbedCardHtml(detail.leftAttrs),
            "+ 新外部嵌入",
            renderEmbedCardHtml(detail.rightAttrs),
          );
        }
      }
      return renderEmbedCardHtml(attrs);
    }

    case "mathBlock": {
      const leftLatex =
        typeof detail.leftAttrs?.latex === "string"
          ? detail.leftAttrs.latex
          : "";
      const rightLatex =
        typeof detail.rightAttrs?.latex === "string"
          ? detail.rightAttrs.latex
          : "";
      const leftAlign = normalizeMathBlockAlign(detail.leftAttrs?.align);
      const rightAlign = normalizeMathBlockAlign(detail.rightAttrs?.align);
      if (detail.leftAttrs && detail.rightAttrs && leftLatex !== rightLatex) {
        const spans = inlineTextDiff(leftLatex, rightLatex) ?? [
          ...(leftLatex ? [{ kind: "removed" as const, text: leftLatex }] : []),
          ...(rightLatex ? [{ kind: "added" as const, text: rightLatex }] : []),
        ];
        if (side === "left") {
          return `${renderSingleMathHtml(leftLatex, leftAlign)}<div class="kdoc-diff-math-source"><code>${renderInlineSpansHtml(spans, "left")}</code></div>`;
        }
        if (side === "right") {
          return `${renderSingleMathHtml(rightLatex, rightAlign)}<div class="kdoc-diff-math-source"><code>${renderInlineSpansHtml(spans, "right")}</code></div>`;
        }
        return `<div class="kdoc-diff-math-pair"><div class="kdoc-diff-math-card kdoc-diff-math-removed"><div class="kdoc-diff-image-role">- 原公式</div>${renderSingleMathHtml(leftLatex, leftAlign)}</div><div class="kdoc-diff-math-card kdoc-diff-math-added"><div class="kdoc-diff-image-role">+ 新公式</div>${renderSingleMathHtml(rightLatex, rightAlign)}</div></div><div class="kdoc-diff-math-source"><code>${renderInlineSpansHtml(spans, "unified")}</code></div>`;
      }
      const latex = typeof attrs.latex === "string" ? attrs.latex : "";
      const align = normalizeMathBlockAlign(attrs.align);
      return renderSingleMathHtml(latex, align);
    }

    case "divider":
      return `<hr class="kdoc-divider" />`;

    default: {
      const childrenHtml = detail.children?.length
        ? detail.children
            .map((c) =>
              renderBlockDiffHtml(c, side, { ...options, nested: true }),
            )
            .join("")
        : "";
      return `<div class="kdoc-diff-unknown-block"><span class="kdoc-diff-type-chip">${escapeHtml(
        block.type,
      )}</span>${childrenHtml}</div>`;
    }
  }
}

/* ----------------------------------------------------------- block entry */

function renderBlockContentHtml(
  block: KdocBlockDiff,
  side: KdocDiffRenderSide,
  options: KdocDiffRenderOptions,
): string {
  switch (block.detail.kind) {
    case "text":
      return renderParagraphDiffHtml(block, block.detail, side);
    case "table":
      return renderTableDiffHtml(block, block.detail, side, options);
    case "codeBlock":
      return renderCodeBlockDiffHtml(block, block.detail, side, options);
    case "mermaidBlock":
      return renderMermaidDiffHtml(block, block.detail, side, options);
    case "list":
      return renderListDiffHtml(block, block.detail, side, options);
    case "container":
      return renderContainerDiffHtml(block, block.detail, side, options);
    case "tabs":
      return renderTabsDiffHtml(block, block.detail, side, options);
    case "columns":
      return renderColumnsDiffHtml(block, block.detail, side, options);
    case "image":
      return renderImageDiffHtml(block, block.detail, side, options);
    case "drawingBlock":
      return renderDrawingDiffHtml(block, block.detail, side, options);
    default:
      return renderResourceDiffHtml(block, block.detail, side, options);
  }
}

/**
 * 将单个结构化 `KdocBlockDiff` 节点安全渲染为语义 HTML。
 * 当 `side` 为 `"left"` 且块为新增，或 `side` 为 `"right"` 且块为删除时返回 `null`
 * （调用方在并排视图中渲染斜线缺失占位槽位）。
 */
export function renderBlockDiffHtml(
  block: KdocBlockDiff,
  side: KdocDiffRenderSide = "unified",
  options: KdocDiffRenderOptions = {},
): string {
  const statusMeta = STATUS_META[block.status];
  const metaBar =
    options.includeMetaBar === false
      ? ""
      : options.nested
        ? renderNestedBadgesBarHtml(block, side)
        : renderBlockMetaBarHtml(block, side);
  const content = renderBlockContentHtml(block, side, options);
  const classes = [
    "kdoc-diff-block",
    `kdoc-diff-status-${statusMeta.tone}`,
    options.nested ? "kdoc-diff-block-nested" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return `<div class="${classes}" data-diff-block-anchor="${escapeHtml(
    block.anchorId,
  )}" data-diff-status="${escapeHtml(block.status)}">${metaBar}<div class="kdoc-diff-block-content">${content}</div></div>`;
}

/** 并排视图单侧渲染：对侧独有块返回 `null` 以绘制斜线占位。 */
export function renderSplitSideBlockHtml(
  block: KdocBlockDiff,
  side: "left" | "right",
  options: KdocDiffRenderOptions = {},
): string | null {
  if (side === "left" && block.status === "added") return null;
  if (side === "right" && block.status === "removed") return null;
  return renderBlockDiffHtml(block, side, options);
}

/* ------------------------------------------------------------ source diff */

function renderSourceLineRow(line: KdocSourceDiffLine): string {
  const marker =
    line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " ";
  const oldNum = line.oldLineNumber !== null ? String(line.oldLineNumber) : "";
  const newNum = line.newLineNumber !== null ? String(line.newLineNumber) : "";
  const textHtml =
    line.inlineSpans && line.inlineSpans.length > 0
      ? renderInlineSpansHtml(
          line.inlineSpans,
          line.kind === "removed"
            ? "left"
            : line.kind === "added"
              ? "right"
              : "unified",
        )
      : escapeHtml(line.text) || "&nbsp;";
  return `<tr class="kdoc-diff-code-line kdoc-diff-code-line-${line.kind}"><td class="kdoc-diff-code-ln">${escapeHtml(
    oldNum,
  )}</td><td class="kdoc-diff-code-ln">${escapeHtml(
    newNum,
  )}</td><td class="kdoc-diff-code-gutter">${escapeHtml(
    marker,
  )}</td><td class="kdoc-diff-code-src"><code>${textHtml}</code></td></tr>`;
}

/** 将 `buildKdocSourceDiff` 产出的规范 Markdown Diff 渲染为 Git 样式安全 HTML 表格。 */
export function renderSourceDiffHtml(
  sourceDiff: KdocSourceDiffResult,
  expandedHunkIds?: ReadonlySet<string>,
): string {
  if (sourceDiff.lines.length === 0) {
    return `<div class="kdoc-diff-empty-note">（空文档源码）</div>`;
  }
  const rowsHtml = sourceDiff.segments
    .map((seg) => {
      if (seg.kind === "line") {
        return renderSourceLineRow(seg.line);
      }
      if (expandedHunkIds?.has(seg.id)) {
        return seg.lines.map(renderSourceLineRow).join("");
      }
      return `<tr class="kdoc-diff-code-fold-row"><td colspan="4"><button type="button" class="kdoc-diff-fold-btn kdoc-diff-code-fold-btn" data-diff-expand-source-hunk="${escapeHtml(
        seg.id,
      )}">${escapeHtml(seg.header)}</button></td></tr>`;
    })
    .join("");

  return `<div class="kdoc-diff-source-scroll" tabindex="0"><table class="kdoc-diff-code-table kdoc-diff-source-table"><tbody>${rowsHtml}</tbody></table></div>`;
}
