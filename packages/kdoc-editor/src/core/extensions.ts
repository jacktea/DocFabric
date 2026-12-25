import {
  Extension,
  Mark,
  Node,
  type JSONContent,
  type Editor,
} from "@tiptap/core";
import {
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import * as transformModule from "@tiptap/pm/transform";
import {
  BLOCK_PERMISSION_BYPASS_META,
  BLOCK_PERMISSION_SESSION_IDS_META,
  canEditBlockAt,
  canInsertAtPos,
  canMoveBlockAt,
  createBlockPermissionPlugin,
  type BlockChromeAdapter,
  type BlockCreatedEvent,
  type BlockPermissionDeniedEvent,
  type SectionLifecycleEvent,
} from "./blockPermission.ts";
import {
  SectionNodeView,
  createSectionChromeSyncPlugin,
} from "./sectionNodeView.ts";
import { splitBlock } from "@tiptap/pm/commands";
import type {
  BlockPermissionConfig,
  KdocStructureConstraint,
} from "@docfabric/kdoc-tiptap/permissions";
import { shortId } from "./shortId.ts";
import { planBlockDragMove, type BlockDragPayload } from "./dragReorder.ts";
import { history, undo, redo } from "@tiptap/pm/history";
import {
  splitListItem,
  sinkListItem,
  liftListItem,
} from "@tiptap/pm/schema-list";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { DOMOutputSpec, TagParseRule } from "@tiptap/pm/model";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { StyleParseRule } from "@tiptap/pm/model";
import { ImageNodeView } from "./imageNodeView.ts";
import { DrawingBlockNodeView } from "./drawingNodeView.ts";
import { MathBlockNodeView, InlineMathNodeView } from "./mathNodeView.ts";
import { MermaidBlockNodeView } from "./mermaidNodeView.ts";
import { CodeBlockNodeView } from "./codeBlockNodeView.ts";
import { codeHighlightPlugin } from "./codeHighlight.ts";
import { TaskItemNodeView } from "./taskItem.ts";
import { DetailsNodeView } from "./detailsNodeView.ts";
import { TabsNodeView } from "./tabsNodeView.ts";
import { ColumnsNodeView } from "./columnsNodeView.ts";
import { CalloutNodeView } from "./calloutNodeView.ts";
import { TableNodeView } from "./tableNodeView.ts";
import { aiAnchorHighlightPlugin, aiLiveStreamPlugin } from "./aiAuthoring.ts";
import {
  annotationHighlightPlugin,
  type AnnotationClickHit,
  type AnnotationSelectContext,
} from "./annotationHighlight.ts";
import { blockHighlightPlugin } from "./blockHighlight.ts";
import { headingNumberingPlugin } from "./headingNumbering.ts";
import { blockFoldPlugin } from "./blockFold.ts";
import { insertAnchorHighlightPlugin } from "./insertAnchorHighlight.ts";
import { orderedListNumberingPlugin } from "./listNumbering.ts";
import { imageImportPlugin, type PastedExternalImage } from "./imageImport.ts";
import { trailingLinePlugin } from "./trailingLine.ts";
import { pasteHtmlIntoView, normalizeSafeHref } from "./clipboardPaste.ts";
import {
  copyDocumentLinks,
  pasteDocumentLinks,
  repairDocumentLinkRanges,
} from "./documentLinks.ts";
import { markdownToHtml } from "./markdownPaste.ts";
import { getActiveElementInRoot } from "./domRoot.ts";
import {
  tableEditingPlugin,
  nextCell,
  insertTableRowAbove,
  insertTableRowBelow,
  insertTableColumnBefore,
  insertTableColumnAfter,
  deleteTableRow,
  deleteTableColumn,
  mergeTableCells,
  splitTableCells,
  isInTableContext,
} from "./tableCommands.ts";
import { executeClassicBlockToggle } from "./classicToolbar.ts";
import {
  columnResizePlugin,
  resolvedTableColumnWidths,
} from "./tableColumnResize.ts";
import { imageFilesOf } from "./imageUpload.ts";
import { createImageDisplayRef, type ImageDisplayRef } from "./imageDisplay.ts";
import type { AttachmentDisplayRef } from "./attachmentDisplay.ts";
import type { AttachmentActions } from "./attachmentNodeView.ts";
import { AttachmentNodeView } from "./attachmentNodeView.ts";
import type { KdocPreviewHostRef } from "./kdocPreview.ts";
import {
  ApiRefNodeView,
  DocumentIncludeNodeView,
  DocumentRefNodeView,
  SnippetRefNodeView,
} from "./kdocRefNodeViews.ts";
import { createDocumentIncludeSyncPlugin } from "./documentIncludeState.ts";
import { changeIndent, INDENT_STEP_EM } from "./blockFormat.ts";
import {
  DEFAULT_TABLE_COL_WIDTH,
  cellBackgroundStyle,
  cellWidthStyle,
  isContractWidth,
  isUnsetOrPartialColwidth,
  tableWidthStyle,
} from "./tableDisplay.ts";
import { borderCss } from "./border.ts";
import {
  highlightBackgroundStyle,
  parseContractTextColor,
  parseTextStyleFromElement,
} from "./color.ts";
import { createMarkdownInputExtension } from "./markdownInput.ts";
import {
  CALLOUT_LABELS,
  KDOC_ZH_LABELS,
  isSafeRenderImageSrc,
  kdocUiLabels,
  resolveImageSrcPolicy,
  type KdocImageSourceMode,
  type KdocImageSrcPolicy,
  type KdocResourceAdapter,
  type KdocUiLabels,
} from "@docfabric/kdoc-renderer";
import {
  isRegisteredShortcutIgnored,
  type KdocHostShortcutHandler,
} from "./shortcuts.ts";

const KDOC_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export const newBlockId = () => `b_${shortId()}`;
const attrs = (names: string[], defaults: Record<string, unknown> = {}) =>
  Object.fromEntries(
    names.map((name) => [
      name,
      // 显式关闭 Tiptap 默认从同名 DOM 属性自动解析（fromString），避免外部
      // HTML 粘贴注入任意 id / 越界 attrs，也防止覆盖 parseRulesFor 的封闭解析。
      { default: defaults[name], rendered: false, parseHTML: () => null },
    ]),
  );
/**
 * P2-T029 文字格式：textStyle mark 的封闭取值。合同允许任意 6 位 hex 与
 * 10..72 整数像素；编辑器只提供受控色板/字号预设（不使用系统自由拾色器）。
 * 色板定义在 `editor/color.ts`（统一取色器，2026-11-05）。
 */
export const fontSizeOptions = [12, 14, 16, 20, 24, 28, 32] as const;

export interface TextStylePatch {
  color?: string | null;
  fontSize?: number | null;
}

const mergeTextStyleAttrs = (
  existingAttrs: Record<string, unknown> | undefined,
  patch: TextStylePatch,
): { color: string | null; fontSize: number | null } | null => {
  const color =
    patch.color !== undefined
      ? patch.color
      : typeof existingAttrs?.color === "string"
        ? existingAttrs.color
        : null;
  const fontSize =
    patch.fontSize !== undefined
      ? patch.fontSize
      : typeof existingAttrs?.fontSize === "number"
        ? existingAttrs.fontSize
        : null;
  if (color === null && fontSize === null) return null;
  return { color, fontSize };
};

/**
 * 局部更新选区上的 textStyle mark（color / fontSize）。
 * 传 `null` 会显式清除该字段（保留另一字段）；若两个字段都为空则直接移除 mark。
 */
export const applyTextStyle = (
  editor: Editor,
  patch: TextStylePatch,
  options: { focus?: boolean } = {},
): boolean => {
  if (!editor.isEditable) return false;
  const chain = editor.chain();
  if (options.focus !== false) chain.focus();
  return chain
    .command(({ tr, state, dispatch }) => {
      const type = state.schema.marks.textStyle;
      if (!type) return false;
      const { selection } = tr;
      if (selection.empty) {
        if (!selection.$from.parent.type.allowsMarkType(type)) return false;
        const currentMarks = state.storedMarks ?? selection.$from.marks();
        const existing = currentMarks.find((mark) => mark.type === type);
        const nextAttrs = mergeTextStyleAttrs(existing?.attrs, patch);
        if (nextAttrs === null) {
          if (dispatch) tr.removeStoredMark(type);
          return true;
        }
        if (
          !existing &&
          currentMarks.some((mark) => mark.type.excludes(type))
        ) {
          return false;
        }
        if (dispatch) tr.addStoredMark(type.create(nextAttrs));
        return true;
      }

      let applied = false;
      for (const range of selection.ranges) {
        const from = range.$from.pos;
        const to = range.$to.pos;
        state.doc.nodesBetween(from, to, (node, pos, parent) => {
          if (!node.isInline) return true;
          if (parent && !parent.type.allowsMarkType(type)) return false;
          const trimmedFrom = Math.max(pos, from);
          const trimmedTo = Math.min(pos + node.nodeSize, to);
          const existing = node.marks.find((mark) => mark.type === type);
          const nextAttrs = mergeTextStyleAttrs(existing?.attrs, patch);
          if (nextAttrs === null) {
            if (existing) {
              applied = true;
              if (dispatch) tr.removeMark(trimmedFrom, trimmedTo, type);
            }
            return false;
          }
          if (
            !existing &&
            node.marks.some((other) => other.type.excludes(type))
          ) {
            return false;
          }
          applied = true;
          if (dispatch)
            tr.addMark(trimmedFrom, trimmedTo, type.create(nextAttrs));
          return false;
        });
      }
      return applied;
    })
    .run();
};
/** KDoc 叶子引用节点的精确属性；image 另允许 P2-T030 显示 attrs。 */
export const leaves: Record<string, string[]> = {
  image: ["assetId", "altText", "width", "height", "align"],
  attachment: ["assetId"],
  snippetRef: ["snippetId", "revision"],
  documentRef: ["documentId", "blockId"],
  documentInclude: ["documentId", "blockId", "revision", "headingOffset"],
  apiRef: ["apiDefinitionId", "operationId"],
  embed: ["provider", "resourceId"],
  mathBlock: ["latex", "align"],
  mermaidBlock: ["code", "align"],
  drawingBlock: ["drawingId", "version", "title", "width", "align"],
};
// P2-T024: prosemirror-tables 1.8.5 的 computeMap/findWidth 直接读取
// cellNode.attrs.colspan/rowspan（缺省时 TableMap 全零，所有命令失灵），故
// 编辑器 schema 需给单元格携带这三个属性。P2-T031 起它们（连同新增的
// backgroundColor）已是 KDoc V1 合法 attrs：编辑器实例仍用默认值填充
// （PM 命令依赖具体值），保存边界把"等于缺省/未设置"的实例剥掉——旧表格
// （无 attrs 键）往返逐字节不变，只有真实合并/列宽/底色进入 KDoc。
const displayOnlyCellAttrs: Record<string, unknown> = {
  colspan: 1,
  rowspan: 1,
  colwidth: null,
  backgroundColor: null,
  backgroundOpacity: null,
  borderStyle: null,
  borderWidth: null,
  borderColor: null,
  borderOpacity: null,
};
/** P2-T033：表格整体外框 attrs（旧表格没有 attrs 键，保存边界剥空）。 */
const tableBorderAttrs: Record<string, unknown> = {
  borderStyle: null,
  borderWidth: null,
  borderColor: null,
  borderOpacity: null,
};
const containers: Record<
  string,
  {
    content: string;
    tag: string;
    attrs?: string[];
    defaults?: Record<string, unknown>;
  }
> = {
  paragraph: { content: "inline*", tag: "p", attrs: ["align", "indent"] },
  heading: {
    content: "inline*",
    tag: "h2",
    attrs: ["level", "align", "indent", "numbering", "numberingStart"],
    defaults: { level: 2 },
  },
  blockquote: { content: "block+", tag: "blockquote" },
  codeBlock: {
    content: "text*",
    tag: "pre",
    attrs: ["language", "wrap", "title", "collapsed", "height"],
    defaults: { wrap: false, collapsed: false },
  },
  bulletList: { content: "listItem+", tag: "ul" },
  orderedList: {
    content: "listItem+",
    tag: "ol",
    attrs: ["start"],
    defaults: { start: 1 },
  },
  listItem: { content: "block+", tag: "li" },
  taskList: { content: "taskItem+", tag: "ul" },
  taskItem: {
    content: "block+",
    tag: "li",
    attrs: ["checked"],
    defaults: { checked: false },
  },
  table: {
    content: "tableRow+",
    tag: "table",
    attrs: ["borderStyle", "borderWidth", "borderColor", "borderOpacity"],
    defaults: tableBorderAttrs,
  },
  tableRow: { content: "(tableCell | tableHeader)+", tag: "tr" },
  tableCell: {
    content: "block+",
    tag: "td",
    attrs: [
      "colspan",
      "rowspan",
      "colwidth",
      "backgroundColor",
      "backgroundOpacity",
      "borderStyle",
      "borderWidth",
      "borderColor",
      "borderOpacity",
    ],
    defaults: displayOnlyCellAttrs,
  },
  tableHeader: {
    content: "block+",
    tag: "th",
    attrs: [
      "colspan",
      "rowspan",
      "colwidth",
      "backgroundColor",
      "backgroundOpacity",
      "borderStyle",
      "borderWidth",
      "borderColor",
      "borderOpacity",
    ],
    defaults: displayOnlyCellAttrs,
  },
  callout: {
    content: "block+",
    tag: "aside",
    attrs: ["kind"],
    defaults: { kind: "info" },
  },
  steps: { content: "step+", tag: "ol" },
  step: { content: "block+", tag: "li" },
  tabs: { content: "tab+", tag: "section" },
  tab: {
    content: "block+",
    tag: "section",
    attrs: ["label"],
    defaults: { label: "标签" },
  },
  details: {
    content: "block+",
    tag: "section",
    attrs: ["summary"],
    defaults: { summary: "详情" },
  },
  columns: {
    content: "column+",
    tag: "div",
    attrs: ["gap"],
    defaults: { gap: null },
  },
  column: {
    content: "block+",
    tag: "div",
    attrs: ["width"],
    defaults: { width: null },
  },
};
const internal = new Set([
  "listItem",
  "taskItem",
  "tableRow",
  "tableCell",
  "tableHeader",
  "step",
  "tab",
  "column",
]);
// P2-T024: prosemirror-tables（@tiptap/pm/tables）按 node.type.spec.tableRole
// 识别表格节点。其 1.8.5 版的角色词汇是 table/row/cell/header_cell（见其
// tableNodes 生成器与 cellWrapping/toggleHeader 的判定），与旧版的 "header"
// 不同；getSchema 构建节点 spec 时只接受白名单字段，tableRole 必须经
// extendNodeSchema 钩子注入（官方 extension-table 的同款机制）——缺了它全部
// 表格命令静默失灵。
const tableRoles: Record<string, string> = {
  table: "table",
  tableRow: "row",
  tableCell: "cell",
  tableHeader: "header_cell",
};

/** 粘贴 HTML 时只接受 KDoc 已注册的标签；属性按合同封闭解析。 */
const cellParseAttrs = (element: HTMLElement) => {
  const span = (name: string) => {
    const value = Number.parseInt(element.getAttribute(name) ?? "", 10);
    return Number.isSafeInteger(value) && value >= 1 && value <= 1000
      ? value
      : 1;
  };
  return { colspan: span("colspan"), rowspan: span("rowspan") };
};

const parseRulesFor = (name: string): TagParseRule[] => {
  switch (name) {
    case "paragraph":
      return [{ tag: "p" }];
    case "heading":
      return [
        { tag: "span.kdoc-heading-number", ignore: true },
        ...[1, 2, 3, 4, 5, 6].map((level) => ({
          tag: `h${level}`,
          getAttrs: (element: HTMLElement | string) => {
            if (typeof element === "string") return { level };
            const numbering =
              element.getAttribute("data-heading-numbering") === "true";
            const rawStart = Number.parseInt(
              element.getAttribute("data-heading-numbering-start") ?? "",
              10,
            );
            const numberingStart =
              numbering &&
              Number.isSafeInteger(rawStart) &&
              rawStart >= 1 &&
              rawStart <= 9_007_199_254_740_991
                ? rawStart
                : null;
            return {
              level,
              ...(numbering ? { numbering: true } : {}),
              ...(numberingStart !== null ? { numberingStart } : {}),
            };
          },
        })),
      ];
    case "blockquote":
      return [{ tag: "blockquote" }];
    case "codeBlock":
      return [
        // 复制编辑器内的代码块会带上渲染壳（语言栏/复制按钮）；粘贴回来
        // 时忽略壳，只取 pre 里的代码文本。
        { tag: "figcaption.kdoc-code-bar", ignore: true },
        {
          tag: "pre",
          preserveWhitespace: "full",
          getAttrs: (element) => {
            const html = element as HTMLElement;
            const language = /(?:^|\s)language-([A-Za-z0-9_+.#-]{1,64})/.exec(
              html.querySelector("code")?.getAttribute("class") ?? "",
            )?.[1];
            const figure =
              typeof html.closest === "function"
                ? html.closest(".kdoc-code")
                : null;
            const wrap =
              html.getAttribute("data-wrap") === "true" ||
              figure?.getAttribute("data-wrap") === "true";
            const collapsed =
              html.getAttribute("data-collapsed") === "true" ||
              figure?.getAttribute("data-collapsed") === "true";
            const rawTitle =
              figure?.getAttribute("data-title") ??
              figure?.querySelector(".kdoc-code-title")?.textContent ??
              "";
            const title = rawTitle.trim().slice(0, 200);
            const rawHeightAttr =
              figure?.getAttribute("data-height") ??
              html.getAttribute("data-height") ??
              "";
            const rawStyleHeight = /(?:^|;)\s*height\s*:\s*(\d+)\s*px/i.exec(
              html.getAttribute("style") ?? "",
            )?.[1];
            const parsedHeight = Number.parseInt(
              rawHeightAttr || rawStyleHeight || "",
              10,
            );
            const height =
              Number.isInteger(parsedHeight) &&
              parsedHeight >= 80 &&
              parsedHeight <= 2000
                ? parsedHeight
                : undefined;
            return {
              ...(language ? { language } : {}),
              ...(wrap ? { wrap: true } : {}),
              ...(title ? { title } : {}),
              ...(collapsed ? { collapsed: true } : {}),
              ...(height !== undefined ? { height } : {}),
            };
          },
        },
      ];
    case "bulletList":
      return [{ tag: "ul:not([data-type='taskList'])" }];
    case "orderedList":
      return [
        {
          tag: "ol",
          getAttrs: (element) => {
            const start = Number.parseInt(
              (element as HTMLElement).getAttribute("start") ?? "",
              10,
            );
            return {
              start: Number.isSafeInteger(start) && start >= 1 ? start : 1,
            };
          },
        },
      ];
    case "listItem":
      return [{ tag: "li:not([data-type='taskItem'])" }];
    case "taskList":
      return [{ tag: "ul[data-type='taskList']" }];
    case "taskItem":
      return [
        {
          tag: "li[data-type='taskItem']",
          getAttrs: (element) => {
            const html = element as HTMLElement;
            const checkbox = html.querySelector<HTMLInputElement>(
              "input[type='checkbox']",
            );
            return {
              checked:
                html.getAttribute("data-checked") === "true" ||
                checkbox?.checked === true,
            };
          },
        },
      ];
    case "table":
      return [{ tag: "table" }];
    case "tableRow":
      return [{ tag: "tr" }];
    case "tableCell":
      return [{ tag: "td", getAttrs: cellParseAttrs }];
    case "tableHeader":
      return [{ tag: "th", getAttrs: cellParseAttrs }];
    case "callout":
      return [
        // 渲染壳里的固定标题（说明/建议/警告）不是正文；粘贴回来时不重复。
        { tag: "div.kdoc-callout-title", ignore: true },
        {
          tag: "aside",
          getAttrs: (element) => {
            const kind = (element as HTMLElement).getAttribute("data-kind");
            return {
              kind:
                kind && ["info", "tip", "warning", "danger"].includes(kind)
                  ? kind
                  : "info",
            };
          },
        },
      ];
    case "columns":
      return [
        {
          tag: "div.kdoc-columns",
          getAttrs: (element) => {
            if (typeof element === "string") return {};
            const rawGap = Number.parseInt(
              element.getAttribute("data-gap") ?? "",
              10,
            );
            return Number.isInteger(rawGap) && rawGap >= 0 && rawGap <= 64
              ? { gap: rawGap }
              : {};
          },
        },
      ];
    case "column":
      return [
        {
          tag: "div.kdoc-column",
          getAttrs: (element) => {
            if (typeof element === "string") return {};
            const rawWidth = Number.parseInt(
              element.getAttribute("data-column-width") ?? "",
              10,
            );
            return Number.isInteger(rawWidth) &&
              rawWidth >= 10 &&
              rawWidth <= 90
              ? { width: rawWidth }
              : {};
          },
        },
      ];
    default:
      return [];
  }
};

const parseRulesForMark = (name: string): (TagParseRule | StyleParseRule)[] => {
  switch (name) {
    case "bold":
      return [
        { tag: "strong" },
        { tag: "b" },
        {
          style: "font-weight",
          getAttrs: (value) =>
            /^(?:bold|bolder|[6-9]00)$/.test(String(value)) ? null : false,
        },
      ];
    case "italic":
      return [
        { tag: "em" },
        { tag: "i" },
        {
          style: "font-style",
          getAttrs: (value) => (String(value) === "italic" ? null : false),
        },
      ];
    case "underline":
      return [
        { tag: "u" },
        { tag: "ins" },
        {
          style: "text-decoration",
          getAttrs: (value) => (/underline/.test(String(value)) ? null : false),
        },
      ];
    case "strike":
      return [
        { tag: "s" },
        { tag: "strike" },
        { tag: "del" },
        {
          style: "text-decoration",
          getAttrs: (value) =>
            /line-through/.test(String(value)) ? null : false,
        },
      ];
    case "code":
      return [{ tag: "code" }];
    case "highlight":
      return [{ tag: "mark" }];
    case "link":
      return [
        {
          tag: "a[href]",
          getAttrs: (element) => {
            const href = normalizeSafeHref(
              (element as HTMLElement).getAttribute("href") ?? "",
            );
            return href ? { href } : false;
          },
        },
      ];
    default:
      return [];
  }
};

// Explicit KDoc names/attributes. No generic HTML node or arbitrary importer
// is registered: parseHTML only maps the closed KDoc tag/mark set used below.
// image 可选携带显示期解析上下文（P2-T017 NodeView）；其余叶子保持文本卡。
/**
 * State-level plugins of the editor, exported for DOM-less unit tests
 * (P2-T021 block-conversion id stability runs the real appendTransaction).
 */
/**
 * 编辑器宿主钩子（P2-T025）：粘贴/拖入的图片文件经此交回 React 侧的直传
 * 流程。经稳定 ref 转发（useEditor 闭包只建一次），未接线（单测/离线）时
 * 行为与旧版一致：一律拦截。
 */
export interface EditorHostHooks {
  documentLinkProject?: string;
  onImageFiles?: (files: File[]) => void;
  onExternalImages?: (items: PastedExternalImage[]) => void;
  /** 编辑或操作文档末尾非空块时自动在末尾生成下一个空段落块。 */
  ensureTrailingBlock?: boolean;
  /** 代码块/画板等块级工具条「添加批注」回调。 */
  onRequestBlockAnnotation?: (blockId: string) => void;
  /** 块级浮层工具条「复制块链接」回调。 */
  onCopyBlockLink?: (blockId: string) => void;
  /** 点击只读画板或「放大查看」时打开 Lightbox 预览。 */
  onPreviewDrawing?: (target: {
    blockId: string;
    drawingId: string;
    version: number;
    title?: string;
    src?: string;
  }) => void;
  /** 点击正文批注高亮区间/整块时回调（支持多条重叠候选）。 */
  onSelectAnnotationThreads?: (
    hits: readonly AnnotationClickHit[],
    context: AnnotationSelectContext,
  ) => void;
}

/**
 * FAQ 受限块集合：同一扩展工厂按白名单裁剪块节点与插件，避免复制一份
 * 平行编辑器。未指定的成员保持全量（文档/片段编辑器不受影响）。
 * 2026-11-23 用户直报放开：FAQ 答案与文档编辑器同一套可写内容（标题、
 * 列表/任务列表、表格、提示块、代码、Steps、Tabs、图片、附件、分隔线），
 * 仅保留 Snippet、文档段落摘录（documentRef 仅承接既有内容，不提供插入
 * 入口）、API Reference/embed（编辑与读者端均未实现）为不可写块。
 */
export interface EditorBlockRestriction {
  /** 允许的容器块名（缺省 = 全部）；listItem 等内部节点也在此白名单内。 */
  containers?: readonly string[];
  /** 允许的叶子引用块名（缺省 = 全部）。 */
  leaves?: readonly string[];
  allowHorizontalRule?: boolean;
  allowMention?: boolean;
  /** false 时排除表格编辑与列宽插件（FAQ 无表格节点时必须为 false）。 */
  allowTables?: boolean;
  /** 领域无关的父节点 -> 允许直接子节点类型白名单（如 { doc: ["section"] }）。 */
  allowedChildTypesByParent?: Readonly<Record<string, readonly string[]>>;
}

export const tableScrollTabIndexKey = new PluginKey<{
  enabled: boolean;
  decorations: DecorationSet | null;
}>("kdocTableScrollTabIndex");

function buildTableScrollTabIndexDecorations(
  state: EditorState,
): DecorationSet | null {
  const decos: Decoration[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === "table") {
      decos.push(Decoration.node(pos, pos + node.nodeSize, { tabindex: "0" }));
      return false;
    }
    return true;
  });
  return decos.length > 0 ? DecorationSet.create(state.doc, decos) : null;
}

function tableScrollTabIndexPlugin() {
  return new Plugin<{
    enabled: boolean;
    decorations: DecorationSet | null;
  }>({
    key: tableScrollTabIndexKey,
    state: {
      init: () => ({
        enabled: false,
        decorations: null,
      }),
      apply(tr, value, _oldState, newState) {
        const next = tr.getMeta(tableScrollTabIndexKey);
        if (typeof next === "boolean") {
          return {
            enabled: next,
            decorations: next
              ? buildTableScrollTabIndexDecorations(newState)
              : null,
          };
        }
        if (!tr.docChanged || !value.enabled) return value;
        return {
          enabled: value.enabled,
          decorations: buildTableScrollTabIndexDecorations(newState),
        };
      },
    },
    props: {
      decorations(state) {
        return tableScrollTabIndexKey.getState(state)?.decorations ?? null;
      },
    },
  });
}

/**
 * Structural edits that can introduce a missing/duplicate block ID:
 * split (non-zero open depths), block paste/insert (block children),
 * replace-around (node markup changes) and explicit `id` attribute steps.
 * Plain text insertion/deletion and mark changes are excluded.
 */
function transactionTouchesBlockStructure(transaction: Transaction): boolean {
  for (const step of transaction.steps) {
    const slice = (
      step as {
        slice?: {
          openStart?: number;
          openEnd?: number;
          content?: {
            childCount: number;
            child(index: number): { isBlock: boolean };
          };
        };
      }
    ).slice;
    if (slice) {
      if ((slice.openStart ?? 0) > 0 || (slice.openEnd ?? 0) > 0) return true;
      const content = slice.content;
      if (content && content.childCount > 0) {
        if (content.child(0).isBlock) return true;
      }
      continue;
    }
    if ((step as { attr?: unknown }).attr === "id") return true;
  }
  return false;
}

export interface EditorPermissionOptions {
  blockPermissions?: BlockPermissionConfig;
  structureConstraint?: KdocStructureConstraint;
  onPermissionDenied?: (event: BlockPermissionDeniedEvent) => void;
  onBlockCreated?: (events: BlockCreatedEvent[]) => void;
  onSectionInserted?: (event: SectionLifecycleEvent) => void;
  onSectionUpdated?: (event: SectionLifecycleEvent) => void;
  onSectionDeleted?: (event: SectionLifecycleEvent) => void;
  blockChrome?: BlockChromeAdapter;
  includeEmbeddedHeadingsRef?: { current: boolean };
}

export const editorStatePlugins = (
  hooks: EditorHostHooks = {},
  restriction: EditorBlockRestriction = {},
  permissionOptions: EditorPermissionOptions = {},
) => [
  createBlockPermissionPlugin({
    config: permissionOptions.blockPermissions,
    structureConstraint: permissionOptions.structureConstraint,
    onPermissionDenied: permissionOptions.onPermissionDenied,
    onBlockCreated: permissionOptions.onBlockCreated,
    onSectionInserted: permissionOptions.onSectionInserted,
    onSectionUpdated: permissionOptions.onSectionUpdated,
    onSectionDeleted: permissionOptions.onSectionDeleted,
  }),
  createSectionChromeSyncPlugin(),
  createDocumentIncludeSyncPlugin(),
  history(),
  new Plugin({
    appendTransaction(transactions, _oldState, state) {
      if (!transactions.some((transaction) => transaction.docChanged)) return;
      const transaction = repairDocumentLinkRanges(state);
      return transaction.docChanged ? transaction : undefined;
    },
    props: {
      handleDOMEvents: {
        copy: (view, event) =>
          hooks.documentLinkProject
            ? copyDocumentLinks(view, event, hooks.documentLinkProject)
            : false,
        cut: (view, event) =>
          hooks.documentLinkProject
            ? copyDocumentLinks(view, event, hooks.documentLinkProject)
            : false,
      },
    },
  }),
  // P2-T031: 列宽拖拽手柄（装饰 + mousedown 委托，写 KDoc 合法 colwidth）。
  // 必须注册在 tableEditingPlugin 之前：PM 的 handleDOMEvents 按 someProp 的
  // 插件顺序调用并在首个 truthy 返回处停止——手柄 mousedown 在这里被消费，
  // tableEditing 的普通单元格 mousedown 分支（会挂 document 级 mousemove
  // 单元选区拖拽）不再运行，避免列宽拖拽期间被并发改写选区。
  ...(restriction.allowTables === false ? [] : [columnResizePlugin()]),
  // P2-T024: prosemirror-tables 编辑插件 —— cell 选区（CellSelection）鼠标
  // 行为、fixTables（结构操作后表格不变量自愈）。不含 PM 的 columnResizing：
  // 其 colwidth 数组允许 null 项且每帧写事务，与 KDoc 合同（已解析整数数组）
  // 和 undo 语义不合；P2-T031 用手写 pointer 拖拽插件（一次事务）替代。
  ...(restriction.allowTables === false ? [] : [tableEditingPlugin()]),
  ...(restriction.allowTables === false ? [] : [tableScrollTabIndexPlugin()]),
  // P2-T021: the block-link flash is a node decoration in the editor state,
  // so ProseMirror redraws re-apply it instead of wiping a DOM class.
  blockHighlightPlugin(),
  // P2-T128: 插入菜单打开期间对目标空段落渲染轻量视图高亮锚点（纯 Decoration）。
  insertAnchorHighlightPlugin(),
  // P2-T117: 纯视图层划词与整块批注高亮插件（Decoration，零 KDoc 写入/零撤销栈污染）。
  annotationHighlightPlugin({
    onSelectThreads: (hits, context) =>
      hooks.onSelectAnnotationThreads?.(hits, context),
  }),
  // 后台下载外部粘贴图片的占位装饰插件（只驻留视图层，不写 KDoc）。
  imageImportPlugin(),
  // P9-T005: keep selection/block highlighted while AI panel holds focus.
  aiAnchorHighlightPlugin(),
  // 2026-11-25: slash / insert AI live typewriter stream inside editor.
  aiLiveStreamPlugin(),
  // 2026-12-01: codeBlock 同步 Prism 语法高亮（Decoration.inline，不改写文本/Marks）。
  codeHighlightPlugin(),
  // P2-T146: 编辑态有序列表点击重排编号与 Heading 多级编号交互装饰（contenteditable="false" Widget）。
  orderedListNumberingPlugin(newBlockId),
  headingNumberingPlugin({
    includeEmbeddedHeadingsRef: permissionOptions.includeEmbeddedHeadingsRef,
  }),
  blockFoldPlugin(),
  // 2026-11-10: 文档底部常驻一条可点击的虚拟空行（不写入 KDoc）；
  // 开启 ensureTrailingBlock 时，在编辑/操作末尾块后自动补齐真实可操作空段落。
  trailingLinePlugin(newBlockId, Boolean(hooks.ensureTrailingBlock)),
  new Plugin({
    appendTransaction(transactions, _oldState, state) {
      // Typing inside a textblock cannot add, remove or duplicate block IDs.
      // Only structural edits pay the document scan, and that scan is one pass.
      if (
        !transactions.some(
          (transaction) =>
            transaction.docChanged &&
            transactionTouchesBlockStructure(transaction),
        )
      )
        return;
      const seen = new Set<string>();
      const assignedIds: string[] = [];
      const tr = state.tr;
      state.doc.descendants((node, pos) => {
        if (!node.isBlock) return;
        let id = node.attrs.id;
        if (typeof id !== "string" || !KDOC_ID.test(id) || seen.has(id)) {
          do {
            id = newBlockId();
          } while (seen.has(id));
          tr.setNodeMarkup(pos, undefined, { ...node.attrs, id });
          assignedIds.push(id);
        }
        seen.add(id);
      });
      if (!tr.docChanged) return;
      const fromUserEdit = transactions.some(
        (t) => t.docChanged && !t.getMeta(BLOCK_PERMISSION_BYPASS_META),
      );
      tr.setMeta(BLOCK_PERMISSION_BYPASS_META, "system");
      if (fromUserEdit && assignedIds.length > 0) {
        tr.setMeta(BLOCK_PERMISSION_SESSION_IDS_META, assignedIds);
      }
      return tr;
    },
    props: {
      handleDOMEvents: {
        mousedown(view, event) {
          if (event.button !== 0) return false;
          const target = event.target as Element | null;
          if (view.editable) {
            const scrollEl = target?.closest?.(".kdoc-table-scroll");
            if (
              scrollEl &&
              view.dom.contains(scrollEl) &&
              !target?.closest?.("table")
            ) {
              const tableEl = scrollEl.querySelector("table");
              if (tableEl) {
                const rows = Array.from(tableEl.rows);
                let targetRow = rows[0];
                let bestDy = Number.POSITIVE_INFINITY;
                for (const row of rows) {
                  const r = row.getBoundingClientRect();
                  const dy =
                    event.clientY < r.top
                      ? r.top - event.clientY
                      : event.clientY > r.bottom
                        ? event.clientY - r.bottom
                        : 0;
                  if (dy < bestDy) {
                    bestDy = dy;
                    targetRow = row;
                  }
                }
                const cells = targetRow ? Array.from(targetRow.cells) : [];
                const tableRect = tableEl.getBoundingClientRect();
                const targetCell =
                  cells.length > 0
                    ? event.clientX < tableRect.left
                      ? cells[0]
                      : cells[cells.length - 1]
                    : null;
                if (targetCell) {
                  try {
                    const cellPos = view.posAtDOM(targetCell, 0);
                    event.preventDefault();
                    view.dispatch(
                      view.state.tr.setSelection(
                        Selection.near(view.state.doc.resolve(cellPos), 1),
                      ),
                    );
                    view.focus();
                    return true;
                  } catch {
                    // 忽略未挂载节点的边界
                  }
                }
              }
            }
          }
          const titleEl = target?.closest?.(".kdoc-callout-title");
          if (!titleEl) return false;
          const calloutEl = titleEl.closest("aside.kdoc-callout");
          if (!calloutEl || !view.dom.contains(calloutEl)) return false;

          const active = getActiveElementInRoot(view.dom);
          if (
            active &&
            typeof active.blur === "function" &&
            !view.dom.contains(active)
          ) {
            active.blur();
          }

          const bodyEl =
            calloutEl.querySelector(".kdoc-callout-body") ?? calloutEl;
          let calloutPos: number | null = null;
          try {
            const pos = view.posAtDOM(bodyEl, 0);
            const $pos = view.state.doc.resolve(pos);
            for (let d = $pos.depth; d >= 0; d -= 1) {
              if ($pos.node(d).type.name === "callout") {
                calloutPos = $pos.before(d);
                break;
              }
            }
          } catch {
            calloutPos = null;
          }
          if (calloutPos === null) return false;

          event.preventDefault();
          if (view.editable) {
            const inside = Math.min(
              calloutPos + 1,
              view.state.doc.content.size,
            );
            view.dispatch(
              view.state.tr.setSelection(
                Selection.near(view.state.doc.resolve(inside), 1),
              ),
            );
            view.focus();
          } else {
            const node = view.state.doc.nodeAt(calloutPos);
            if (node) {
              view.dispatch(
                view.state.tr.setSelection(
                  NodeSelection.create(view.state.doc, calloutPos),
                ),
              );
            }
          }
          return true;
        },
      },
      handlePaste(view, event) {
        // NodeView 内的输入框（图片描述等）自己处理粘贴；不要把内容塞进正文。
        const editableTarget = (event.target as HTMLElement | null)?.closest(
          "input, textarea, [contenteditable='true']",
        );
        if (editableTarget && editableTarget !== view.dom) return false;
        if (!view.editable) {
          event.preventDefault();
          return true;
        }
        const selFrom = view.state.selection.from;
        const selTo = view.state.selection.to;
        const canPasteHere =
          canEditBlockAt(view.state, selFrom) &&
          (selTo === selFrom || canEditBlockAt(view.state, selTo));
        if (!canPasteHere) {
          event.preventDefault();
          permissionOptions.onPermissionDenied?.({
            action: "paste",
            blockId: null,
            blockType: view.state.selection.$from.parent.type.name,
            reason: "Pasting into readonly block is forbidden",
            requiredPermission: "edit",
            source: "paste",
          });
          return true;
        }
        // P2-T025: 剪贴板里的图片文件先于文本规则——直传为 Asset 再插引用。
        const files = event.clipboardData?.files;
        if (files && files.length > 0 && imageFilesOf(files).length > 0) {
          event.preventDefault();
          hooks.onImageFiles?.(imageFilesOf(files));
          return true;
        }
        event.preventDefault();
        const text = event.clipboardData?.getData("text/plain") ?? "";
        // 代码块内粘贴保持字面文本，不解释 HTML/Markdown。
        const inCodeBlock =
          view.state.selection.$from.parent.type.name === "codeBlock";
        if (!inCodeBlock) {
          if (
            hooks.documentLinkProject &&
            pasteDocumentLinks(view, event, hooks.documentLinkProject)
          )
            return true;
          // 2026-11-10: 外部富文本不再一律降级为纯文本。HTML 经封闭
          // schema 解析：只有 KDoc 注册的节点/mark 能进入文档，脚本、
          // iframe、事件属性与不安全链接在 sanitize 阶段移除。
          const html = event.clipboardData?.getData("text/html") ?? "";
          if (
            html &&
            pasteHtmlIntoView(view, html, {
              onExternalImages: hooks.onExternalImages,
              restriction,
              structureConstraint: permissionOptions.structureConstraint,
            })
          )
            return true;
          // Markdown 源文本只在存在块级标记时转换，避免误伤普通文本。
          const markdown = text ? markdownToHtml(text) : null;
          if (
            markdown &&
            pasteHtmlIntoView(view, markdown, {
              onExternalImages: hooks.onExternalImages,
              restriction,
              structureConstraint: permissionOptions.structureConstraint,
            })
          )
            return true;
        }
        if (text) view.dispatch(view.state.tr.insertText(text));
        return true;
      },
      handleDrop: (view, event, sliceFromPm, move) => {
        if (!view.editable) {
          event.preventDefault();
          return true;
        }
        // P2-T027: 内部块拖拽（view.dragging 仅由 dragReorder 的手柄拖拽
        // 挂载）由这里自行执行移动——PM 原生 move 分支是 deleteSelection()
        // （面向"拖选区"语义），对自挂的块 slice 会删错范围。同一事务
        // delete 源范围 + insert 载荷 slice，块 ID 随节点对象保留。
        const dragging = view.dragging as BlockDragPayload | null;
        if (dragging && dragging.from !== undefined) {
          view.dragging = null;
          if (!canMoveBlockAt(view.state, dragging.from)) {
            event.preventDefault();
            permissionOptions.onPermissionDenied?.({
              action: "drop",
              blockId: null,
              blockType:
                view.state.doc.nodeAt(dragging.from)?.type.name ?? null,
              reason: "Moving protected block is forbidden",
              requiredPermission: "move",
              source: "drop",
            });
            return true;
          }
          const drop = view.posAtCoords({
            left: event.clientX,
            top: event.clientY,
          });
          if (!drop) {
            // P2-T032 F6（自审遗留）：坐标解析失败（视口外等）时载荷已清空，
            // 明确取消本次内部拖拽——return false 会把事件交回 PM 默认处理，
            // 外观上像"还可能落下"。这里显式消费事件，零副作用的 no-op。
            event.preventDefault();
            return true;
          }
          const dropPoint = transformModule.dropPoint(
            view.state.doc,
            drop.pos,
            dragging.slice,
          );
          // 落点不合法（拖回自身区间、非法嵌套表/标签页或超深容器）：取消本次移动。
          if (dropPoint === null) return true;
          const tr = planBlockDragMove(
            view.state,
            dragging.from,
            dragging.to,
            dragging.slice,
            dropPoint,
            newBlockId,
            permissionOptions.structureConstraint,
          );
          if (!tr) return true;
          view.dispatch(tr.scrollIntoView());
          return true;
        }
        void sliceFromPm;
        void move;
        const dropCoords = view.posAtCoords({
          left: event.clientX,
          top: event.clientY,
        });
        const checkPos = dropCoords?.pos ?? view.state.selection.from;
        if (
          !canEditBlockAt(view.state, checkPos) &&
          !canInsertAtPos(view.state, checkPos)
        ) {
          event.preventDefault();
          permissionOptions.onPermissionDenied?.({
            action: "drop",
            blockId: null,
            blockType: null,
            reason: "Dropping onto readonly block is forbidden",
            requiredPermission: "insertChild",
            source: "drop",
          });
          return true;
        }
        // P2-T025: 外部图片文件拖入——光标锚到落点后直传（插入位置与拖放
        // 手势一致）；其余拖放（外部元素/文本）保持一律阻断。
        const files = event.dataTransfer?.files;
        if (files && files.length > 0 && imageFilesOf(files).length > 0) {
          event.preventDefault();
          const drop = view.posAtCoords({
            left: event.clientX,
            top: event.clientY,
          });
          if (drop)
            view.dispatch(
              view.state.tr.setSelection(
                TextSelection.near(view.state.doc.resolve(drop.pos)),
              ),
            );
          hooks.onImageFiles?.(imageFilesOf(files));
          return true;
        }
        event.preventDefault();
        return true;
      },
    },
  }),
];

/**
 * 编辑器扩展工厂参数（P2-T026 起聚合为 options 对象）：显示期解析上下文
 * 与宿主钩子均为可选——单测/离线路径全部缺省，叶子保持文本卡。
 */
export interface EditorExtensionOptions extends KdocImageSrcPolicy {
  imageDisplay?: ImageDisplayRef;
  attachmentDisplay?: AttachmentDisplayRef;
  attachmentActions?: { current: AttachmentActions | null };
  hostHooks?: EditorHostHooks;
  /** P2-T034：snippetRef/documentRef 的显示期解析上下文。 */
  previewHost?: KdocPreviewHostRef;
  /** P5-T003：FAQ 受限块集合（缺省 = 全量文档/片段编辑器）。 */
  restriction?: EditorBlockRestriction;
  /** 文档语言标识（缺省沿用中文兜底；传入非中文时按对应国际化标签渲染块壳文案）。 */
  locale?: string;
  /** 共享 UI 标签容器（供宿主切换 locale 时就地刷新，无需重建编辑器）。 */
  uiLabelsRef?: { current: KdocUiLabels };
  /** 双轨图片模式：DocFabric Core 默认 "asset-only"；外部嵌入可选 "external-allowed"。 */
  imageSourceMode?: KdocImageSourceMode;
  /** 统一外部资源适配器（P2-T132）；缺省保持原有 assetService / previewHost 口径。 */
  resourceAdapter?: KdocResourceAdapter | null;
  /** 动态图片协议白名单引用（供宿主切换白名单时就地生效，无需重建编辑器）。 */
  imageSrcPolicyRef?: { current: KdocImageSrcPolicy };
  /** 交由宿主处理的快捷键列表（如 ["Mod-k", "Mod-p", "Mod-s"]）。 */
  ignoredShortcuts?: readonly string[];
  /** 动态 ignoredShortcuts 引用。 */
  ignoredShortcutsRef?: { current: readonly string[] | undefined };
  /** 命中 ignoredShortcuts 时的宿主回调。 */
  onHostShortcut?: KdocHostShortcutHandler;
  /** 动态 onHostShortcut 引用。 */
  onHostShortcutRef?: { current: KdocHostShortcutHandler | undefined };
  /** Block 级运行时权限配置（缺省全可写）。 */
  blockPermissions?: BlockPermissionConfig;
  /** 领域无关的通用结构约束回调。 */
  structureConstraint?: KdocStructureConstraint;
  /** 块头/块尾 DOM 定制插槽适配器。 */
  blockChrome?: BlockChromeAdapter;
  /** 事务被权限总闸拦截时回调（内部轻量节流）。 */
  onPermissionDenied?: (event: BlockPermissionDeniedEvent) => void;
  /** 事务放行后产生新 blockId 时回调。 */
  onBlockCreated?: (events: BlockCreatedEvent[]) => void;
  /** 顶层 section 插入/更新/删除生命周期回调。 */
  onSectionInserted?: (event: SectionLifecycleEvent) => void;
  onSectionUpdated?: (event: SectionLifecycleEvent) => void;
  onSectionDeleted?: (event: SectionLifecycleEvent) => void;
  /** 是否将已解析 documentInclude 内标题汇入 TOC 与连续编号（默认 true）。 */
  includeEmbeddedHeadings?: boolean;
  /** 动态 includeEmbeddedHeadings 引用。 */
  includeEmbeddedHeadingsRef?: { current: boolean };
}

export const createEditorExtensions = (
  options: EditorExtensionOptions = {},
) => {
  const {
    imageDisplay,
    attachmentDisplay,
    attachmentActions,
    hostHooks,
    previewHost,
    restriction,
    locale,
    uiLabelsRef,
    imageSourceMode,
    resourceAdapter,
    allowLoopbackHttp,
    allowedImageSchemes,
    imageSrcPolicyRef,
    ignoredShortcuts,
    ignoredShortcutsRef,
    blockPermissions,
    structureConstraint,
    blockChrome,
    onPermissionDenied,
    onBlockCreated,
    onSectionInserted,
    onSectionUpdated,
    onSectionDeleted,
    includeEmbeddedHeadings,
    includeEmbeddedHeadingsRef,
  } = options;
  const effectiveIncludeHeadingsRef: { current: boolean } =
    includeEmbeddedHeadingsRef ?? {
      current: includeEmbeddedHeadings !== false,
    };
  const effectiveImageSourceMode: KdocImageSourceMode =
    imageSourceMode ?? resourceAdapter?.imageSourceMode ?? "asset-only";
  const staticImageSrcPolicy = resolveImageSrcPolicy(
    { allowLoopbackHttp, allowedImageSchemes },
    resourceAdapter,
  );
  const currentImageSrcPolicy = (): KdocImageSrcPolicy =>
    resolveImageSrcPolicy(imageSrcPolicyRef?.current, staticImageSrcPolicy);
  const currentIgnoredShortcuts = (): readonly string[] | undefined =>
    ignoredShortcutsRef ? ignoredShortcutsRef.current : ignoredShortcuts;
  const effectiveImageDisplay =
    imageDisplay ??
    (resourceAdapter
      ? createImageDisplayRef(null, {
          resourceAdapter,
          imageSourceMode: effectiveImageSourceMode,
          ...staticImageSrcPolicy,
        })
      : undefined);
  const effectiveLabelsRef: { current: KdocUiLabels } = uiLabelsRef ?? {
    current: locale ? kdocUiLabels(locale) : KDOC_ZH_LABELS,
  };
  const containerEntries = Object.entries(containers).filter(
    ([name]) =>
      !restriction?.containers || restriction.containers.includes(name),
  );
  const leafEntries = Object.entries(leaves).filter(
    ([name]) => !restriction?.leaves || restriction.leaves.includes(name),
  );
  return [
    Node.create({ name: "doc", topNode: true, content: "(section | block)+" }),
    // 平铺分段容器 `section`：严禁加入 `block` group，从 Schema 层保持仅顶层平铺、
    // 不嵌套 section、不落入任意其他容器内部。
    Node.create({
      name: "section",
      content: "block+",
      defining: true,
      isolating: true,
      addAttributes: () => attrs(["id"], { id: null }),
      parseHTML: () => [
        { tag: "section.kdoc-section" },
        { tag: "section[data-node='section']" },
      ],
      addNodeView:
        () =>
        (props: {
          node: ProseMirrorNode;
          view: EditorView;
          getPos: () => number | undefined;
        }) =>
          new SectionNodeView({
            ...props,
            adapter: blockChrome,
          }),
      renderHTML: ({ node }) => [
        "section",
        {
          class: "kdoc-section",
          "data-node": "section",
          ...(node.attrs.id ? { "data-block-id": node.attrs.id } : {}),
        },
        ["div", { class: "kdoc-section-body" }, 0],
      ],
    }),
    Node.create({ name: "text", group: "inline" }),
    // P2-T024: prosemirror-tables 节点角色注入——getSchema 的白名单机制不认
    // tableRole 字段，必须经 extendNodeSchema 钩子进 spec（见上方 tableRoles 注）。
    Extension.create({
      name: "tableNodeRoles",
      extendNodeSchema: (extension) => {
        const role = tableRoles[(extension as { name: string }).name];
        return role ? { tableRole: role } : {};
      },
    }),
    Node.create({
      name: "hardBreak",
      group: "inline",
      inline: true,
      renderHTML: () => ["br"],
      parseHTML: () => [{ tag: "br" }],
    }),
    ...(restriction?.allowMention === false
      ? []
      : [
          Node.create({
            name: "mention",
            group: "inline",
            inline: true,
            atom: true,
            addAttributes: () => attrs(["userId"]),
            // P2-T034：与共享渲染器同一视觉——中性 @ 标记，不把 userId 当正文。
            // 编辑期用 title 提供作者辨识（悬停可见，不改变任何入口的视觉宽度）。
            renderHTML: ({ node }) => [
              "span",
              { class: "kdoc-mention", title: node.attrs.userId },
              "@",
            ],
          }),
        ]),
    Node.create({
      name: "inlineMath",
      group: "inline",
      inline: true,
      atom: true,
      selectable: true,
      addAttributes: () => attrs(["latex"], { latex: "" }),
      parseHTML: () => [
        {
          tag: "span[data-type='inlineMath']",
          getAttrs: (element) => {
            const latex =
              (element as HTMLElement).getAttribute("data-latex") ?? "";
            return latex ? { latex } : false;
          },
        },
        {
          tag: "span.kdoc-math-inline[data-latex]",
          getAttrs: (element) => {
            const latex =
              (element as HTMLElement).getAttribute("data-latex") ?? "";
            return latex ? { latex } : false;
          },
        },
      ],
      addNodeView: () => (props) => new InlineMathNodeView(props),
      renderHTML: ({ node }) => {
        const latex =
          typeof node.attrs.latex === "string" ? node.attrs.latex : "";
        return [
          "span",
          {
            class: "kdoc-math-inline",
            "data-latex": latex,
          },
          latex ? `$${latex}$` : "$...$",
        ];
      },
    }),
    ...containerEntries.map(([name, spec]) =>
      Node.create({
        name,
        group: internal.has(name) ? undefined : "block",
        content: spec.content,
        code: name === "codeBlock",
        marks: name === "codeBlock" ? "" : undefined,
        defining: name !== "paragraph",
        isolating: ["tableCell", "tableHeader", "column"].includes(name),
        addAttributes: () =>
          attrs(["id", ...(spec.attrs ?? [])], { id: null, ...spec.defaults }),
        // 粘贴/复制回来的 HTML 只映射到 KDoc 闭合节点；未注册标签被解析器
        // 丢弃，不会产生任意 HTML。
        parseHTML: () => parseRulesFor(name),
        // P2-T019: taskItem renders a real clickable checkbox (the checked
        // attr stays rendered:false — the DOM state is NodeView-owned and the
        // serialization shape is unchanged).
        ...(name === "taskItem"
          ? {
              addNodeView: () => (props: { node: ProseMirrorNode }) =>
                new TaskItemNodeView(
                  props as ConstructorParameters<typeof TaskItemNodeView>[0],
                ),
            }
          : {}),
        ...(name === "tabs"
          ? {
              // 横向页签：顶栏（标题收顶部一行）+ 单面板显示；正文仍是 PM
              // 内容，可见性由 NodeView 自有属性驱动 CSS（见 tabsNodeView.ts）。
              addNodeView:
                () =>
                (props: {
                  node: ProseMirrorNode;
                  view: EditorView;
                  getPos: () => number | undefined;
                }) =>
                  new TabsNodeView(props),
            }
          : {}),
        ...(name === "columns"
          ? {
              // 分栏容器：自有包装节点管理 CSS Grid 比例与相邻分隔线手柄，
              // 不写 PM 管理的 contentDOM 属性（见 columnsNodeView.ts）。
              addNodeView:
                () =>
                (props: {
                  node: ProseMirrorNode;
                  view: EditorView;
                  getPos: () => number | undefined;
                }) =>
                  new ColumnsNodeView(props),
            }
          : {}),
        ...(name === "details"
          ? {
              // 折叠块：<details> 归 NodeView 所有，展开状态存自有 dom——
              // 写在 PM 管理元素上的属性会被重绘丢弃（见 detailsNodeView.ts）。
              addNodeView:
                () =>
                (props: {
                  node: ProseMirrorNode;
                  view: EditorView;
                  getPos: () => number | undefined;
                }) =>
                  new DetailsNodeView(props),
            }
          : {}),
        ...(name === "callout"
          ? {
              addNodeView: () => (props: { node: ProseMirrorNode }) =>
                new CalloutNodeView({
                  node: props.node,
                  labelsRef: effectiveLabelsRef,
                }),
            }
          : {}),
        ...(name === "codeBlock"
          ? {
              addNodeView:
                () =>
                (props: {
                  node: ProseMirrorNode;
                  view: EditorView;
                  getPos: () => number | undefined;
                }) =>
                  new CodeBlockNodeView({
                    ...props,
                    onRequestBlockAnnotation:
                      hostHooks?.onRequestBlockAnnotation,
                  }),
            }
          : {}),
        ...(name === "table"
          ? {
              addNodeView: () => (props) => new TableNodeView(props),
            }
          : {}),
        renderHTML: ({ node }) => {
          const tag = name === "heading" ? `h${node.attrs.level}` : spec.tag;
          // P2-T029：align/indent 是 KDoc 块级 attrs，编辑期按档位渲染
          // （1 档 = 2em）。attrs 缺省时不写 style，旧文档视觉不变。
          // ProseMirror 的 DOMOutputSpec 对 "style" 只接受 CSS 字符串
          // （对象会被 cssText 赋值成 "[object Object]" 而失效）。
          const tableWidthCss =
            name === "table"
              ? (() => {
                  const cols = resolvedTableColumnWidths(node);
                  return cols ? tableWidthStyle(cols) : null;
                })()
              : null;
          const style = [
            ...(typeof node.attrs.align === "string"
              ? [`text-align: ${node.attrs.align}`]
              : []),
            ...(typeof node.attrs.indent === "number"
              ? [`margin-left: ${node.attrs.indent * INDENT_STEP_EM}em`]
              : []),
            // P2-T031/P2-T033：单元格列宽、底色透明度与边框（四边统一）。
            ...(name === "tableCell" || name === "tableHeader"
              ? [
                  cellWidthStyle(node.attrs.colwidth),
                  cellBackgroundStyle(
                    node.attrs.backgroundColor,
                    node.attrs.backgroundOpacity,
                  ),
                  borderCss(node.attrs),
                ].filter((entry): entry is string => entry !== null)
              : []),
            // P2-T033：表格整体外框与定宽总宽（与单元格边框互相独立）。
            ...(name === "table"
              ? [tableWidthCss, borderCss(node.attrs)]
              : []
            ).filter((entry): entry is string => entry !== null),
          ].join("; ");
          // P2-T034：块级类名与共享渲染器一致；data-* 继续服务既有块
          // 手柄、自动化与表格插件。
          const className =
            name === "paragraph"
              ? "kdoc-p"
              : name === "heading"
                ? `kdoc-heading kdoc-h${node.attrs.level}`
                : name === "blockquote"
                  ? "kdoc-blockquote"
                  : name === "codeBlock"
                    ? "kdoc-code"
                    : name === "bulletList"
                      ? "kdoc-list"
                      : name === "orderedList"
                        ? "kdoc-list kdoc-list-ordered"
                        : name === "listItem"
                          ? "kdoc-list-item"
                          : name === "taskList"
                            ? "kdoc-tasklist"
                            : name === "taskItem"
                              ? "kdoc-task"
                              : name === "table"
                                ? "kdoc-table"
                                : name === "tableRow"
                                  ? "kdoc-tr"
                                  : name === "tableCell"
                                    ? "kdoc-td"
                                    : name === "tableHeader"
                                      ? "kdoc-th"
                                      : name === "callout"
                                        ? "kdoc-callout"
                                        : name === "steps"
                                          ? "kdoc-steps"
                                          : name === "step"
                                            ? "kdoc-step"
                                            : name === "tabs"
                                              ? "kdoc-tabs"
                                              : name === "tab"
                                                ? "kdoc-tab"
                                                : name === "details"
                                                  ? "kdoc-details"
                                                  : name === "columns"
                                                    ? "kdoc-columns"
                                                    : name === "column"
                                                      ? "kdoc-column"
                                                      : `kdoc-${name}`;
          const html = {
            class: className,
            "data-block-id": node.attrs.id,
            "data-kind": node.attrs.kind,
            "data-node": name,
            ...(name === "column" &&
            typeof node.attrs.width === "number" &&
            Number.isFinite(node.attrs.width)
              ? { "data-column-width": String(Math.round(node.attrs.width)) }
              : {}),
            ...(tableWidthCss ? { "data-table-sized": "true" } : {}),
            ...(style ? { style } : {}),
            ...(name === "orderedList" ? { start: node.attrs.start } : {}),
            ...(name === "heading" && node.attrs.numbering === true
              ? {
                  "data-heading-numbering": "true",
                  ...(typeof node.attrs.numberingStart === "number" &&
                  Number.isSafeInteger(node.attrs.numberingStart) &&
                  node.attrs.numberingStart >= 1
                    ? {
                        "data-heading-numbering-start": String(
                          node.attrs.numberingStart,
                        ),
                      }
                    : {}),
                }
              : {}),
            ...(name === "tableHeader" ? { scope: "col" } : {}),
            ...(name === "tableCell" || name === "tableHeader"
              ? {
                  ...(typeof node.attrs.colspan === "number" &&
                  node.attrs.colspan > 1
                    ? { colspan: node.attrs.colspan }
                    : {}),
                  ...(typeof node.attrs.rowspan === "number" &&
                  node.attrs.rowspan > 1
                    ? { rowspan: node.attrs.rowspan }
                    : {}),
                }
              : {}),
          };
          // P2-T034：代码块/callout/tab/details 的静态壳与共享渲染器逐节点
          // 一致；0 是 ProseMirror 的内容洞。
          if (name === "taskItem") {
            const checked = node.attrs.checked === true;
            const uiLabels = effectiveLabelsRef.current;
            return [
              "li",
              { ...html, "data-checked": checked ? "true" : "false" },
              [
                "input",
                {
                  type: "checkbox",
                  class: "kdoc-task-checkbox",
                  disabled: "",
                  ...(checked ? { checked: "" } : {}),
                  "aria-label": checked ? uiLabels.taskDone : uiLabels.taskOpen,
                },
              ],
              ["div", { class: "kdoc-task-body" }, 0],
            ];
          }
          if (name === "codeBlock") {
            const language =
              typeof node.attrs.language === "string"
                ? node.attrs.language
                : "";
            const wrap = node.attrs.wrap === true;
            const collapsed = node.attrs.collapsed === true;
            const title =
              typeof node.attrs.title === "string"
                ? node.attrs.title.slice(0, 200)
                : "";
            const height =
              typeof node.attrs.height === "number" &&
              Number.isInteger(node.attrs.height) &&
              node.attrs.height >= 80 &&
              node.attrs.height <= 2000
                ? node.attrs.height
                : undefined;
            const uiLabels = effectiveLabelsRef.current;
            const wrapLabel = wrap ? uiLabels.unwrapCode : uiLabels.wrapCode;
            const collapseLabel = collapsed
              ? uiLabels.expandCode
              : uiLabels.collapseCode;
            const leftChildren: DOMOutputSpec[] = [
              [
                "button",
                {
                  type: "button",
                  class: "kdoc-code-btn kdoc-code-collapse-btn",
                  "data-collapse-code": "",
                  "aria-expanded": collapsed ? "false" : "true",
                  "aria-label": collapseLabel,
                },
              ],
            ];
            if (title) {
              leftChildren.push(["span", { class: "kdoc-code-title" }, title]);
            }
            return [
              "figure",
              {
                ...html,
                ...(language ? { "data-language": language } : {}),
                ...(wrap ? { "data-wrap": "true" } : {}),
                ...(collapsed ? { "data-collapsed": "true" } : {}),
                ...(title ? { "data-title": title } : {}),
                ...(height !== undefined
                  ? { "data-height": String(height) }
                  : {}),
              },
              [
                "figcaption",
                { class: "kdoc-code-bar", contenteditable: "false" },
                ["div", { class: "kdoc-code-bar-left" }, ...leftChildren],
                [
                  "div",
                  { class: "kdoc-code-actions" },
                  [
                    "span",
                    { class: "kdoc-code-lang" },
                    language || uiLabels.codeFallback,
                  ],
                  ["span", { class: "kdoc-code-sep", "aria-hidden": "true" }],
                  [
                    "button",
                    {
                      type: "button",
                      class: "kdoc-code-btn kdoc-wrap",
                      "data-wrap-code": "",
                      "aria-pressed": wrap ? "true" : "false",
                      "aria-label": wrapLabel,
                    },
                  ],
                  [
                    "button",
                    {
                      type: "button",
                      class: "kdoc-code-btn kdoc-copy",
                      "data-copy-code": "",
                      "aria-label": uiLabels.copyCodeAria,
                    },
                  ],
                ],
              ],
              [
                "pre",
                {
                  class: "kdoc-code-scroll",
                  tabindex: "0",
                  ...(height !== undefined
                    ? { style: `height: ${height}px` }
                    : {}),
                },
                ["code", { class: "kdoc-code-text" }, 0],
              ],
            ];
          }
          if (name === "callout") {
            const kind =
              typeof node.attrs.kind === "string" &&
              CALLOUT_LABELS[node.attrs.kind]
                ? node.attrs.kind
                : "info";
            const uiLabels = effectiveLabelsRef.current;
            const calloutTitle =
              uiLabels.callouts[kind] ?? CALLOUT_LABELS[kind];
            return [
              "aside",
              { ...html, "data-kind": kind },
              [
                "div",
                { class: "kdoc-callout-title", contenteditable: "false" },
                calloutTitle,
              ],
              ["div", { class: "kdoc-callout-body" }, 0],
            ];
          }
          if (name === "tab") {
            const label =
              typeof node.attrs.label === "string" ? node.attrs.label : "";
            return [
              "section",
              html,
              ["h3", { class: "kdoc-tab-label" }, label],
              // ProseMirror 的 content hole 必须是父节点的唯一子节点：正文
              // 放进 body 包裹层（插入 Tabs 时曾因 h3+hole 同级直接抛错）。
              ["div", { class: "kdoc-tab-body" }, 0],
            ];
          }
          // 横向页签静态壳与共享渲染器同构（顶栏 + 面板容器；编辑实例由
          // TabsNodeView 接管，这里保证无 NodeView 路径与 DOM 序列化的
          // 结构一致）。顶栏按钮从子 tab 的 label 推导，仅作静态显示。
          if (name === "tabs") {
            const buttons: DOMOutputSpec[] = [];
            node.forEach((child, _offset, index) => {
              const label =
                typeof child.attrs.label === "string" ? child.attrs.label : "";
              const selected = index === 0;
              buttons.push([
                "button",
                {
                  type: "button",
                  class: "kdoc-tab-btn",
                  role: "tab",
                  "data-kdoc-tab": String(index),
                  "aria-selected": selected ? "true" : "false",
                  ...(selected ? {} : { tabindex: "-1" }),
                },
                label,
              ] as DOMOutputSpec);
            });
            return [
              "div",
              html,
              [
                "div",
                {
                  class: "kdoc-tabs-bar",
                  role: "tablist",
                  contenteditable: "false",
                },
                ...buttons,
              ],
              // 内容洞必须唯一：正文面板放进 panels 容器（编辑实例里它就是
              // TabsNodeView 的 contentDOM）。
              ["div", { class: "kdoc-tabs-panels" }, 0],
            ];
          }
          if (name === "details") {
            const summary =
              typeof node.attrs.summary === "string"
                ? node.attrs.summary
                : effectiveLabelsRef.current.detailsFallback;
            return [
              "details",
              html,
              ["summary", { class: "kdoc-details-summary" }, summary],
              ["div", { class: "kdoc-details-body" }, 0],
            ];
          }
          if (name === "table") {
            return [
              "div",
              { class: "kdoc-table-scroll", tabindex: "0" },
              ["table", html, ["tbody", 0]],
            ];
          }
          return [tag, html, 0];
        },
      }),
    ),
    ...(restriction?.allowHorizontalRule === false
      ? []
      : [
          Node.create({
            name: "horizontalRule",
            group: "block",
            atom: true,
            addAttributes: () => attrs(["id"], { id: null }),
            // 只接受 <hr>；与外部 HTML 的水平线互转。
            parseHTML: () => [{ tag: "hr" }],
            renderHTML: ({ node }) => [
              "hr",
              { class: "kdoc-divider", "data-block-id": node.attrs.id },
            ],
          }),
        ]),
    ...leafEntries.map(([name, properties]) =>
      Node.create({
        name,
        group: "block",
        atom: true,
        selectable: true,
        addAttributes: () =>
          attrs(
            [
              "id",
              ...properties,
              ...(name === "image" &&
              effectiveImageSourceMode === "external-allowed"
                ? ["src"]
                : []),
            ],
            name === "mathBlock"
              ? { id: null, latex: "", align: null }
              : name === "mermaidBlock"
                ? { id: null, code: "", align: null }
                : name === "drawingBlock"
                  ? {
                      id: null,
                      drawingId: "",
                      version: 1,
                      title: null,
                      width: null,
                      align: null,
                    }
                  : name === "image" &&
                      effectiveImageSourceMode === "external-allowed"
                    ? { id: null, assetId: null, src: null }
                    : name === "documentInclude"
                      ? {
                          id: null,
                          documentId: "",
                          blockId: null,
                          revision: null,
                          headingOffset: null,
                        }
                      : { id: null },
          ),
        ...(name === "mathBlock"
          ? {
              parseHTML: () => [
                {
                  tag: "div[data-type='mathBlock']",
                  getAttrs: (element) => {
                    const el = element as HTMLElement;
                    const latex = el.getAttribute("data-latex") ?? "";
                    const align = el.getAttribute("data-math-align");
                    return {
                      latex,
                      align:
                        align === "left" ||
                        align === "center" ||
                        align === "right"
                          ? align
                          : null,
                    };
                  },
                },
                {
                  tag: "div.kdoc-math-block[data-latex]",
                  getAttrs: (element) => {
                    const el = element as HTMLElement;
                    const latex = el.getAttribute("data-latex") ?? "";
                    const align = el.getAttribute("data-math-align");
                    return {
                      latex,
                      align:
                        align === "left" ||
                        align === "center" ||
                        align === "right"
                          ? align
                          : null,
                    };
                  },
                },
              ],
              addNodeView: () => (props) => new MathBlockNodeView(props),
            }
          : {}),
        ...(name === "drawingBlock"
          ? {
              parseHTML: () => [
                {
                  tag: "figure[data-node='drawingBlock'][data-drawing-id]",
                  getAttrs: (element) => {
                    const el = element as HTMLElement;
                    const drawingId = el.getAttribute("data-drawing-id") ?? "";
                    const version = Number.parseInt(
                      el.getAttribute("data-drawing-version") ?? "",
                      10,
                    );
                    if (
                      !KDOC_ID.test(drawingId) ||
                      !Number.isSafeInteger(version) ||
                      version < 1
                    ) {
                      return false;
                    }
                    const title = el.getAttribute("data-drawing-title");
                    const width = Number.parseInt(
                      el.getAttribute("data-drawing-width") ?? "",
                      10,
                    );
                    const align = el.getAttribute("data-drawing-align");
                    return {
                      drawingId,
                      version,
                      ...(title ? { title: title.slice(0, 200) } : {}),
                      ...(Number.isSafeInteger(width) &&
                      width >= 1 &&
                      width <= 2000
                        ? { width }
                        : {}),
                      ...(align === "left" ||
                      align === "center" ||
                      align === "right"
                        ? { align }
                        : {}),
                    };
                  },
                },
              ],
              addNodeView: () => (props) =>
                new DrawingBlockNodeView(props, previewHost, hostHooks),
            }
          : {}),
        ...(name === "mermaidBlock"
          ? {
              parseHTML: () => [
                {
                  tag: "div[data-type='mermaidBlock']",
                  getAttrs: (element) => {
                    const el = element as HTMLElement;
                    const code = el.getAttribute("data-mermaid-code") ?? "";
                    const align = el.getAttribute("data-mermaid-align");
                    return {
                      code,
                      align:
                        align === "left" ||
                        align === "center" ||
                        align === "right"
                          ? align
                          : null,
                    };
                  },
                },
                {
                  tag: "div.kdoc-mermaid-block[data-mermaid-code]",
                  getAttrs: (element) => {
                    const el = element as HTMLElement;
                    const code = el.getAttribute("data-mermaid-code") ?? "";
                    const align = el.getAttribute("data-mermaid-align");
                    return {
                      code,
                      align:
                        align === "left" ||
                        align === "center" ||
                        align === "right"
                          ? align
                          : null,
                    };
                  },
                },
              ],
              addNodeView: () => (props) => new MermaidBlockNodeView(props),
            }
          : {}),
        // P2-T017：仅 image 挂显示期 NodeView（真实字节/诚实占位）；文档
        // JSON 仍只含 id/assetId/altText 与 P2-T030 显示 attrs，NodeView 不
        // 改变序列化形状。
        ...(name === "image" && effectiveImageDisplay
          ? {
              // P2-T025：NodeView 另需 view.editable 判定只读态点击预览；
              // P2-T030：拖拽缩放经 getPos + view.dispatch 一次性回写 attrs。
              addNodeView:
                () =>
                (props: {
                  node: ProseMirrorNode;
                  view: { editable: boolean };
                  getPos?: () => number | undefined;
                }) =>
                  new ImageNodeView(
                    props as ConstructorParameters<typeof ImageNodeView>[0],
                    effectiveImageDisplay,
                  ),
            }
          : {}),
        ...(name === "attachment" && attachmentDisplay
          ? {
              // P2-T026：附件文件卡片（图标/名称/大小/下载），元数据运行期经
              // 素材库读取，文档 JSON 仍只有 id/assetId。
              addNodeView:
                () =>
                (props: {
                  node: ProseMirrorNode;
                  view: { editable: boolean };
                }) =>
                  new AttachmentNodeView(
                    props,
                    attachmentDisplay,
                    attachmentActions ?? { current: null },
                  ),
            }
          : {}),
        ...(name === "snippetRef" && previewHost
          ? {
              // P2-T034 / P2-T096：按精确修订展开片段正文；编辑态提供解绑/查看源动作。
              addNodeView:
                () =>
                (props: {
                  node: ProseMirrorNode;
                  view: EditorView;
                  getPos?: () => number | undefined;
                }) =>
                  new SnippetRefNodeView(props, previewHost),
            }
          : {}),
        ...(name === "documentRef" && previewHost
          ? {
              // P2-T034：解析目标文档标题，卡片框架与读者端一致。
              addNodeView:
                () =>
                (props: {
                  node: ProseMirrorNode;
                  view: EditorView;
                  getPos?: () => number | undefined;
                }) =>
                  new DocumentRefNodeView(props, previewHost),
            }
          : {}),
        ...(name === "documentInclude" && previewHost
          ? {
              addNodeView:
                () =>
                (props: {
                  node: ProseMirrorNode;
                  view: EditorView;
                  getPos?: () => number | undefined;
                }) =>
                  new DocumentIncludeNodeView(props, previewHost),
            }
          : {}),
        ...(name === "apiRef" && previewHost
          ? {
              // P9-T015：当宿主提供 apiRefs 解析器时渲染端点卡片，否则保持标准降级。
              addNodeView:
                () => (props: { node: ProseMirrorNode; view: EditorView }) =>
                  new ApiRefNodeView(props, previewHost),
            }
          : {}),
        // P2-T034：无 NodeView 的离线/测试路径也输出与共享渲染器相同的
        // 块框架与降级文案（应用内 image/attachment/snippetRef/documentRef
        // 有显示期 NodeView，见 createEditorExtensions 的选项）。
        renderHTML: ({ node }) => {
          const blockId = node.attrs.id;
          const missing = (text: string): DOMOutputSpec => [
            "div",
            {
              class: "kdoc-missing",
              "data-block-id": blockId,
              "data-node": name,
              contenteditable: "false",
            },
            text,
          ];
          const uiLabels = effectiveLabelsRef.current;
          if (name === "image") {
            const safeSrc =
              effectiveImageSourceMode === "external-allowed" &&
              typeof node.attrs.src === "string"
                ? isSafeRenderImageSrc(node.attrs.src, {
                    allowRelative: true,
                    ...currentImageSrcPolicy(),
                  })
                : null;
            if (safeSrc) {
              const alt =
                typeof node.attrs.altText === "string"
                  ? node.attrs.altText
                  : "";
              const align =
                node.attrs.align === "center" || node.attrs.align === "right"
                  ? node.attrs.align
                  : "left";
              const sizeCss = [
                ...(typeof node.attrs.width === "number"
                  ? [`width: ${node.attrs.width}px`]
                  : []),
                ...(typeof node.attrs.height === "number"
                  ? [`height: ${node.attrs.height}px`]
                  : []),
              ].join("; ");
              return [
                "figure",
                {
                  class: "kdoc-image",
                  "data-block-id": blockId,
                  "data-node": name,
                  contenteditable: "false",
                  ...(align !== "left"
                    ? { style: `text-align: ${align}` }
                    : {}),
                },
                [
                  "img",
                  {
                    class: "kdoc-image-img",
                    src: safeSrc,
                    alt,
                    loading: "lazy",
                    ...(sizeCss ? { style: sizeCss } : {}),
                  },
                ],
                ...(alt
                  ? [
                      [
                        "figcaption",
                        { class: "kdoc-image-caption" },
                        alt,
                      ] as DOMOutputSpec,
                    ]
                  : []),
              ];
            }
            return missing(uiLabels.missingImage);
          }
          if (name === "attachment") return missing(uiLabels.missingAttachment);
          if (name === "apiRef") return missing(uiLabels.apiRefUnavailable);
          if (name === "snippetRef")
            return [
              "div",
              {
                class: "kdoc-snippet",
                "data-block-id": blockId,
                "data-node": name,
                contenteditable: "false",
              },
              ["div", { class: "kdoc-snippet-label" }, uiLabels.snippetLabel],
              [
                "div",
                { class: "kdoc-snippet-body" },
                missing(uiLabels.missingSnippet),
              ],
            ];
          if (name === "documentInclude") {
            const docId =
              typeof node.attrs.documentId === "string"
                ? node.attrs.documentId
                : "";
            const incBlockId =
              typeof node.attrs.blockId === "string" ? node.attrs.blockId : "";
            const rev =
              typeof node.attrs.revision === "number"
                ? node.attrs.revision
                : null;
            const offset =
              typeof node.attrs.headingOffset === "number"
                ? node.attrs.headingOffset
                : null;
            return [
              "div",
              {
                class: "kdoc-missing kdoc-document-include",
                "data-block-id": blockId,
                "data-node": name,
                "data-document-id": docId,
                ...(incBlockId ? { "data-include-block-id": incBlockId } : {}),
                ...(rev !== null ? { "data-revision": String(rev) } : {}),
                ...(offset !== null
                  ? { "data-heading-offset": String(offset) }
                  : {}),
                contenteditable: "false",
              },
              docId || uiLabels.relatedDocument,
            ];
          }
          if (name === "documentRef") {
            const title = String(node.attrs.documentId ?? "");
            return [
              "a",
              {
                class: "kdoc-ref-card",
                "data-block-id": blockId,
                "data-node": name,
                href: "#",
                contenteditable: "false",
              },
              ["span", { class: "kdoc-ref-badge" }, uiLabels.relatedDocument],
              [
                "span",
                { class: "kdoc-ref-title" },
                title || uiLabels.relatedDocument,
              ],
              ["span", { class: "kdoc-ref-arrow", "aria-hidden": "true" }, "→"],
            ];
          }
          if (name === "mathBlock") {
            const latex =
              typeof node.attrs.latex === "string" ? node.attrs.latex : "";
            const align =
              node.attrs.align === "left" ||
              node.attrs.align === "center" ||
              node.attrs.align === "right"
                ? node.attrs.align
                : "center";
            return [
              "div",
              {
                class: "kdoc-math-block",
                "data-block-id": blockId,
                "data-node": name,
                "data-math-align": align,
                "data-latex": latex,
                contenteditable: "false",
              },
              latex || uiLabels.emptyFormula,
            ];
          }
          if (name === "drawingBlock") {
            const drawingId =
              typeof node.attrs.drawingId === "string"
                ? node.attrs.drawingId
                : "";
            const version =
              typeof node.attrs.version === "number" ? node.attrs.version : 1;
            const title =
              typeof node.attrs.title === "string" ? node.attrs.title : "";
            const width =
              typeof node.attrs.width === "number" ? node.attrs.width : null;
            const align =
              node.attrs.align === "left" ||
              node.attrs.align === "center" ||
              node.attrs.align === "right"
                ? node.attrs.align
                : "center";
            return [
              "figure",
              {
                class: "kdoc-drawing",
                "data-block-id": blockId,
                "data-node": name,
                "data-drawing-id": drawingId,
                "data-drawing-version": String(version),
                "data-drawing-align": align,
                ...(title ? { "data-drawing-title": title } : {}),
                ...(width !== null
                  ? { "data-drawing-width": String(width) }
                  : {}),
                contenteditable: "false",
              },
              ["div", { class: "kdoc-missing" }, uiLabels.missingDrawing],
            ];
          }
          if (name === "mermaidBlock") {
            const code =
              typeof node.attrs.code === "string" ? node.attrs.code : "";
            const align =
              node.attrs.align === "left" ||
              node.attrs.align === "center" ||
              node.attrs.align === "right"
                ? node.attrs.align
                : "center";
            return [
              "div",
              {
                class: "kdoc-mermaid-block",
                "data-block-id": blockId,
                "data-node": name,
                "data-mermaid-align": align,
                "data-mermaid-code": code,
                contenteditable: "false",
              },
              code || "空图表",
            ];
          }
          // embed：KDoc attrs 足以构造同一张外部内容卡（不依赖宿主解析）。
          const resourceId = String(node.attrs.resourceId ?? "");
          const provider = String(node.attrs.provider ?? "");
          const href =
            provider === "youtube" && /^[A-Za-z0-9_-]{11}$/.test(resourceId)
              ? `https://www.youtube.com/watch?v=${resourceId}`
              : provider === "vimeo" && /^[1-9][0-9]{0,11}$/.test(resourceId)
                ? `https://vimeo.com/${resourceId}`
                : null;
          if (!href) return missing("此嵌入内容暂不支持。");
          const label =
            provider === "youtube"
              ? "YouTube"
              : provider === "vimeo"
                ? "Vimeo"
                : provider;
          return [
            "a",
            {
              class: "kdoc-ref-card",
              "data-block-id": blockId,
              "data-node": name,
              href,
              target: "_blank",
              rel: "noopener noreferrer",
              contenteditable: "false",
            },
            ["span", { class: "kdoc-ref-badge" }, "外部内容"],
            ["span", { class: "kdoc-ref-title" }, `在 ${label} 上查看`],
            ["span", { class: "kdoc-ref-arrow", "aria-hidden": "true" }, "↗"],
          ];
        },
      }),
    ),
    ...Object.entries({
      bold: "strong",
      italic: "em",
      underline: "u",
      strike: "s",
      code: "code",
      highlight: "mark",
      link: "a",
    }).map(([name, tag]) =>
      Mark.create({
        name,
        ...(name === "code" ? { code: true } : {}),
        // 外部富文本的 <strong>/<em>/<a href> 等只映射到闭合 mark 集合；
        // 未知标签/不安全链接（javascript: 等）被解析器丢弃。Tiptap 的
        // parseHTML 类型只声明 TagParseRule，但运行期 PM 同时接受
        // StyleParseRule（用于 Google Docs 等 font-weight/italic 样式）。
        parseHTML: () => parseRulesForMark(name) as unknown as TagParseRule[],
        addAttributes: () =>
          name === "link"
            ? { href: { default: undefined, parseHTML: () => null } }
            : name === "highlight"
              ? {
                  // P2-T033：文字背景颜色/透明度；null 表示走默认黄色。
                  color: {
                    default: null,
                    rendered: false,
                    parseHTML: () => null,
                  },
                  opacity: {
                    default: null,
                    rendered: false,
                    parseHTML: () => null,
                  },
                }
              : {},
        renderHTML: ({ HTMLAttributes, mark }) => [
          tag,
          {
            ...HTMLAttributes,
            ...(name === "code" ? { class: "kdoc-inline-code" } : {}),
            ...(name === "highlight" ? { class: "kdoc-mark" } : {}),
            ...(name === "link"
              ? {
                  class: "kdoc-link",
                  rel: "noopener noreferrer",
                  tabindex: "-1",
                }
              : {}),
            ...(name === "highlight"
              ? (() => {
                  const style = highlightBackgroundStyle(mark.attrs);
                  return style ? { style } : {};
                })()
              : {}),
          },
          0,
        ],
      }),
    ),
    // Load existing references without turning pasted HTML into trusted links.
    // The rendered data attributes let the read-only preview route a click to
    // the target document without exposing site identity in the KDoc.
    Mark.create({
      name: "documentLink",
      inclusive: false,
      excludes: "documentLink link",
      addAttributes: () => ({
        occurrenceId: {
          default: null,
          rendered: false,
          parseHTML: () => null,
        },
        documentId: { default: null, rendered: false, parseHTML: () => null },
        blockId: { default: null, rendered: false, parseHTML: () => null },
      }),
      renderHTML: ({ mark }) => [
        "span",
        {
          class: "kdoc-link",
          "data-kdoc-document-id":
            typeof mark.attrs.documentId === "string"
              ? mark.attrs.documentId
              : undefined,
          "data-kdoc-document-block":
            typeof mark.attrs.blockId === "string"
              ? mark.attrs.blockId
              : undefined,
        },
        0,
      ],
    }),
    // P2-T029: KDoc textStyle mark。渲染只为编辑期显示（span style），
    // 序列化仍走 KDoc marks.attrs；未设置的属性保持 null/undefined，由
    // toKdocInput 在唯一保存边界剥掉，不会以 null 进合同。
    Mark.create({
      name: "textStyle",
      parseHTML: () => [
        {
          tag: "span",
          getAttrs: (element) => parseTextStyleFromElement(element),
        },
        {
          tag: "font[color]",
          getAttrs: (element) => {
            if (typeof element === "string") return false;
            const color = parseContractTextColor(
              element.getAttribute("color") ?? "",
            );
            return color ? { color, fontSize: null } : false;
          },
        },
      ],
      addAttributes: () => ({
        color: { default: null, rendered: false, parseHTML: () => null },
        fontSize: { default: null, rendered: false, parseHTML: () => null },
      }),
      renderHTML: ({ mark }) => {
        const style = [
          ...(typeof mark.attrs.color === "string"
            ? [`color: ${mark.attrs.color}`]
            : []),
          ...(typeof mark.attrs.fontSize === "number"
            ? [`font-size: ${mark.attrs.fontSize}px`]
            : []),
        ];
        return [
          "span",
          {
            class: "kdoc-text-style",
            ...(style.length ? { style: style.join("; ") } : {}),
          },
          0,
        ];
      },
    }),
    // P2-T034：代码块语言条上的复制按钮是共享 DOM 的一部分；编辑态由
    // ProseMirror 委托处理，避免按钮点击被 contenteditable 当成选区操作。
    Extension.create({
      name: "kdocCopyButton",
      addProseMirrorPlugins: () => [
        new Plugin({
          props: {
            handleDOMEvents: {
              click: (_view, event) => {
                const target = event.target as HTMLElement | null;
                const button = target?.closest<HTMLElement>("[data-copy-code]");
                if (!button) return false;
                event.preventDefault();
                const code =
                  button.closest(".kdoc-code")?.querySelector(".kdoc-code-text")
                    ?.textContent ?? "";
                void navigator.clipboard?.writeText(code).catch(() => {});
                button.classList.add("copied");
                button.setAttribute("aria-label", "已复制");
                button.title = "已复制";
                window.setTimeout(() => {
                  button.classList.remove("copied");
                  button.setAttribute("aria-label", "复制代码");
                  button.title = "复制代码";
                }, 1400);
                return true;
              },
            },
          },
        }),
      ],
    }),
    Extension.create({
      name: "draftHistoryAndIds",
      addKeyboardShortcuts() {
        // P5-T003: 受限集合可能没有 taskItem/table 节点——schema 缺省时这些
        // 分支必须整体跳过，而不是把 undefined 传进 prosemirror-list/tables。
        const listItem = this.editor.schema.nodes.listItem;
        const taskItem = this.editor.schema.nodes.taskItem;
        // 2026-11-23：Steps 的 Enter 语义与列表项一致（在步骤末尾回车生成
        // 下一步），否则作者无法在插入的两步之外追加步骤。
        const stepItem = this.editor.schema.nodes.step;
        const hasTable = Boolean(this.editor.schema.nodes.table);
        // P2-T029: 块级排版事务只在这里 dispatch（与 DocumentEditor 的
        // align/indent 按钮共用 blockFormat.ts，纯逻辑单测覆盖）。
        const runFormat = (tr: ReturnType<typeof changeIndent>) => {
          if (!tr) return false;
          this.editor.view.dispatch(tr);
          return true;
        };
        const sinkList = (dir: 1 | -1) =>
          (listItem &&
            (dir === 1 ? sinkListItem(listItem) : liftListItem(listItem))(
              this.editor.state,
              this.editor.view.dispatch,
            )) ||
          (taskItem &&
            (dir === 1 ? sinkListItem(taskItem) : liftListItem(taskItem))(
              this.editor.state,
              this.editor.view.dispatch,
            ));
        const bindings: Record<string, () => boolean> = {
          "Mod-z": () => undo(this.editor.state, this.editor.view.dispatch),
          "Mod-Shift-z": () =>
            redo(this.editor.state, this.editor.view.dispatch),
          "Mod-y": () => redo(this.editor.state, this.editor.view.dispatch),
          // P2-T021 walkthrough: inline formatting was mouse-only — the bubble
          // could not take a Tab-derived focus reliably, so the standard mark
          // shortcuts are wired for keyboard-only editors.
          "Mod-b": () => this.editor.commands.toggleMark("bold"),
          "Mod-i": () => this.editor.commands.toggleMark("italic"),
          "Mod-u": () => this.editor.commands.toggleMark("underline"),
          "Mod-Shift-x": () => this.editor.commands.toggleMark("strike"),
          "Mod-e": () => this.editor.commands.toggleMark("code"),
          // P2-T134: 传统富文本与块模式共享标题/列表/引用/代码块快捷键（受 nestingPolicy 与 restriction 约束）。
          "Mod-Alt-0": () =>
            executeClassicBlockToggle(this.editor, "paragraph", restriction),
          "Mod-Alt-1": () =>
            executeClassicBlockToggle(this.editor, "heading-1", restriction),
          "Mod-Alt-2": () =>
            executeClassicBlockToggle(this.editor, "heading-2", restriction),
          "Mod-Alt-3": () =>
            executeClassicBlockToggle(this.editor, "heading-3", restriction),
          "Mod-Alt-4": () =>
            executeClassicBlockToggle(this.editor, "heading-4", restriction),
          "Mod-Shift-7": () =>
            executeClassicBlockToggle(this.editor, "orderedList", restriction),
          "Mod-Shift-8": () =>
            executeClassicBlockToggle(this.editor, "bulletList", restriction),
          "Mod-Shift-9": () =>
            executeClassicBlockToggle(this.editor, "taskList", restriction),
          "Mod-Shift-b": () =>
            executeClassicBlockToggle(this.editor, "blockquote", restriction),
          "Mod-Alt-c": () =>
            executeClassicBlockToggle(this.editor, "codeBlock", restriction),
          // P2-T134: 传统表格行列与单元格合并/拆分快捷键。
          "Mod-Enter": () =>
            hasTable &&
            isInTableContext(this.editor.state) &&
            insertTableRowBelow(this.editor),
          "Mod-Shift-Enter": () =>
            hasTable &&
            isInTableContext(this.editor.state) &&
            insertTableRowAbove(this.editor),
          "Mod-Alt-ArrowUp": () =>
            hasTable &&
            isInTableContext(this.editor.state) &&
            insertTableRowAbove(this.editor),
          "Mod-Alt-ArrowDown": () =>
            hasTable &&
            isInTableContext(this.editor.state) &&
            insertTableRowBelow(this.editor),
          "Mod-Alt-ArrowLeft": () =>
            hasTable &&
            isInTableContext(this.editor.state) &&
            insertTableColumnBefore(this.editor),
          "Mod-Alt-ArrowRight": () =>
            hasTable &&
            isInTableContext(this.editor.state) &&
            insertTableColumnAfter(this.editor),
          "Mod-Alt-Backspace": () =>
            hasTable &&
            isInTableContext(this.editor.state) &&
            deleteTableRow(this.editor),
          "Mod-Alt-Shift-Backspace": () =>
            hasTable &&
            isInTableContext(this.editor.state) &&
            deleteTableColumn(this.editor),
          "Mod-Alt-m": () =>
            hasTable &&
            isInTableContext(this.editor.state) &&
            mergeTableCells(this.editor),
          "Mod-Alt-Shift-m": () =>
            hasTable &&
            isInTableContext(this.editor.state) &&
            splitTableCells(this.editor),
          "Shift-Enter": () =>
            this.editor.commands.insertContent({ type: "hardBreak" }),
          Enter: () => {
            if (
              (listItem &&
                splitListItem(listItem)(
                  this.editor.state,
                  this.editor.view.dispatch,
                )) ||
              (taskItem &&
                splitListItem(taskItem)(
                  this.editor.state,
                  this.editor.view.dispatch,
                )) ||
              (stepItem &&
                splitListItem(stepItem)(
                  this.editor.state,
                  this.editor.view.dispatch,
                ))
            ) {
              return true;
            }
            const { $from } = this.editor.state.selection;
            if (
              $from.depth >= 2 &&
              $from.parent.isTextblock &&
              $from.parent.type.name !== "codeBlock" &&
              $from.node($from.depth - 1).type.name === "section"
            ) {
              return splitBlock(this.editor.state, this.editor.view.dispatch);
            }
            return false;
          },
          Tab: () =>
            sinkList(1) ||
            // P2-T024: 列表 sink 之后的表格兜底——光标在单元格内时 Tab 跳到
            // 下一单元格；末格时先追加一行（官方 extension-table 的同款 UX）
            // 再跳入新行首格。列表优先级更高（单元格内可嵌列表）。
            (hasTable &&
              (nextCell(1)(this.editor.state, this.editor.view.dispatch) ||
                (insertTableRowBelow(this.editor) &&
                  nextCell(1)(
                    this.editor.state,
                    this.editor.view.dispatch,
                  )))) ||
            // P2-T029: 列表/表格分支之后的兜底——段落/标题 Tab 增缩进
            // （air-editor 的 Tab 语义）。到 6 档触顶返回 false，Tab 回落
            // 到浏览器默认的焦点移动，键盘用户不会被永久困在正文里。
            runFormat(changeIndent(this.editor.state, 1)),
          "Mod-]": () => runFormat(changeIndent(this.editor.state, 1)),
          "Mod-[": () => runFormat(changeIndent(this.editor.state, -1)),
          "Shift-Tab": () =>
            sinkList(-1) ||
            (hasTable &&
              nextCell(-1)(this.editor.state, this.editor.view.dispatch)) ||
            runFormat(changeIndent(this.editor.state, -1)),
          Backspace: () => {
            const { state, view } = this.editor;
            if (
              state.plugins.some(
                (plugin) =>
                  (plugin.spec as { isInputRules?: boolean }).isInputRules &&
                  plugin.getState(state),
              )
            ) {
              return false;
            }
            const { selection } = state;
            if (!selection.empty) return false;
            const { $from } = selection;
            if (
              $from.parent.type.name === "heading" &&
              $from.parentOffset === 0
            ) {
              const headingPos = $from.before($from.depth);
              if ($from.parent.attrs?.numbering === true) {
                view.dispatch(
                  state.tr.setNodeMarkup(headingPos, undefined, {
                    ...$from.parent.attrs,
                    numbering: undefined,
                    numberingStart: undefined,
                  }),
                );
                return true;
              }
              const paragraphType = state.schema.nodes.paragraph;
              if (paragraphType) {
                view.dispatch(
                  state.tr.setNodeMarkup(headingPos, paragraphType, {
                    id: $from.parent.attrs.id ?? null,
                    align: $from.parent.attrs.align ?? null,
                    indent: $from.parent.attrs.indent ?? null,
                  }),
                );
                return true;
              }
            }
            return false;
          },
        };
        return Object.fromEntries(
          Object.entries(bindings).map(([shortcut, handler]) => [
            shortcut,
            () => {
              if (
                isRegisteredShortcutIgnored(shortcut, currentIgnoredShortcuts())
              ) {
                return false;
              }
              return handler();
            },
          ]),
        );
      },
      addProseMirrorPlugins: () =>
        editorStatePlugins(hostHooks, restriction, {
          blockPermissions,
          structureConstraint,
          blockChrome,
          onPermissionDenied,
          onBlockCreated,
          onSectionInserted,
          onSectionUpdated,
          onSectionDeleted,
          includeEmbeddedHeadingsRef: effectiveIncludeHeadingsRef,
        }),
    }),
    createMarkdownInputExtension(newBlockId),
  ];
};

/** 无显示期上下文的扩展集（叶子保持文本卡；测试/离线路径使用）。 */
export const editorExtensions = createEditorExtensions();

/**
 * 2026-11-23（用户直报 FAQ 编辑体验）：FAQ 答案允许与文档编辑器一致的
 * 可写块集合——段落/标题、项目符号/编号/任务列表、引用/callout、代码、
 * 表格、Steps、Tabs、图片、附件、水平分隔线；documentRef 只为承接既有
 * 内容保留（不提供插入入口），snippetRef 仍不可写。
 * 全量 marks 保留（都是 KDoc V1 合法 inline；工具条只暴露轻量子集）。
 */
export const FAQ_ANSWER_RESTRICTION: EditorBlockRestriction = {
  containers: [
    "paragraph",
    "heading",
    "blockquote",
    "bulletList",
    "orderedList",
    "listItem",
    "taskList",
    "taskItem",
    "table",
    "tableRow",
    "tableCell",
    "tableHeader",
    "callout",
    "codeBlock",
    "steps",
    "step",
    "tabs",
    "tab",
  ],
  leaves: [
    "image",
    "documentRef",
    "attachment",
    "mathBlock",
    "mermaidBlock",
    "drawingBlock",
  ],
  allowHorizontalRule: true,
  allowMention: false,
  allowTables: true,
};

/** FAQ 编辑器扩展集：同一工厂 + 受限块集合（不复制平行编辑器）。 */
export const createFaqEditorExtensions = (
  options: Omit<EditorExtensionOptions, "restriction"> = {},
) =>
  createEditorExtensions({ ...options, restriction: FAQ_ANSWER_RESTRICTION });

/**
 * 编辑器 JSON → KDoc 送检 JSON 的唯一保存边界（autosave/手动保存/提审都走
 * 这里）。P2-T031 定案：保留本剥离逻辑（理由——编辑器实例的 colspan/rowspan
 * ===1 与 colwidth === null 是 prosemirror-tables 的缺省/未设置表示，不剥则
 * 每次普通保存都会给旧形态表格凭空加上 attrs，破坏"旧表格往返逐字节不变"；
 * colwidth === null 更不是合同的已解析整数数组）。剥掉缺省/未设置态：
 * colspan/rowspan ===1、colwidth 为 null 或 PM 部分定宽形态（含 null/0
 * 填充项——addColSpan/fixTables 的未知列宽表示，isUnsetOrPartialColwidth）
 * 与 backgroundColor === null/undefined；其余值
 * 不做静默修正，非法值原样交给适配器 fail-closed——编辑器 schema 永不
 * 单方面放宽合同。
 */
const stripDisplayOnlyAttrs = (value: JSONContent): JSONContent => {
  if (Array.isArray(value.content))
    value.content = value.content.map(stripDisplayOnlyAttrs);
  if (
    (value.type === "tableCell" || value.type === "tableHeader") &&
    value.attrs
  ) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.colspan === displayOnlyCellAttrs.colspan) delete attrs.colspan;
    if (attrs.rowspan === displayOnlyCellAttrs.rowspan) delete attrs.rowspan;
    if (
      attrs.colwidth === displayOnlyCellAttrs.colwidth ||
      isUnsetOrPartialColwidth(attrs.colwidth)
    )
      delete attrs.colwidth;
    if (attrs.backgroundColor === null || attrs.backgroundColor === undefined)
      delete attrs.backgroundColor;
    // P2-T033：透明度 100 是缺省语义（省略 = 100），不落盘；未设置/显式
    // none 的其余字段由 null 剥离，非法值原样交适配器 fail-closed。
    if (
      attrs.backgroundOpacity === null ||
      attrs.backgroundOpacity === undefined ||
      attrs.backgroundOpacity === 100
    )
      delete attrs.backgroundOpacity;
    for (const key of [
      "borderStyle",
      "borderWidth",
      "borderColor",
      "borderOpacity",
    ] as const) {
      if (
        attrs[key] === null ||
        attrs[key] === undefined ||
        (key === "borderOpacity" && attrs[key] === 100)
      )
        delete attrs[key];
    }
    value.attrs = attrs;
  }
  if (value.type === "table" && value.attrs) {
    // 旧表格（没有 attrs 键）与普通保存不因 PM 缺省值凭空获得 attrs。
    const attrs: Record<string, unknown> = { ...value.attrs };
    for (const key of [
      "borderStyle",
      "borderWidth",
      "borderColor",
      "borderOpacity",
    ] as const) {
      if (
        attrs[key] === null ||
        attrs[key] === undefined ||
        (key === "borderOpacity" && attrs[key] === 100)
      )
        delete attrs[key];
    }
    if (Object.keys(attrs).length) value.attrs = attrs;
    else delete value.attrs;
  }
  if (value.type === "mathBlock" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.align === null || attrs.align === undefined) delete attrs.align;
    if (typeof attrs.latex !== "string") attrs.latex = "";
    value.attrs = attrs;
  }
  if (value.type === "mermaidBlock" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.align === null || attrs.align === undefined) delete attrs.align;
    if (typeof attrs.code !== "string") attrs.code = "";
    value.attrs = attrs;
  }
  return value;
};
/**
 * P2-T029 保存边界归一化：编辑器用 null/undefined 表示 textStyle 未设置的
 * color/fontSize，KDoc 只接受真实值。剥掉空属性；若整个 mark 因此变空，
 * 它是语义空 mark（无任何样式），直接省略——不丢任何文档语义。
 */
const stripEmptyTextStyle = (value: JSONContent): JSONContent => {
  if (Array.isArray(value.content))
    value.content = value.content.map(stripEmptyTextStyle);
  if (Array.isArray(value.marks))
    value.marks = value.marks.flatMap((mark) => {
      if (mark.type !== "textStyle") return [mark];
      const attrs = Object.fromEntries(
        Object.entries(mark.attrs ?? {}).filter(
          ([, v]) => v !== null && v !== undefined,
        ),
      );
      return Object.keys(attrs).length ? [{ ...mark, attrs }] : [];
    });
  if (value.type === "mathBlock" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.align === null || attrs.align === undefined) delete attrs.align;
    if (typeof attrs.latex !== "string") attrs.latex = "";
    value.attrs = attrs;
  }
  if (value.type === "mermaidBlock" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.align === null || attrs.align === undefined) delete attrs.align;
    if (typeof attrs.code !== "string") attrs.code = "";
    value.attrs = attrs;
  }
  return value;
};
/**
 * P2-T033 保存边界：highlight 的 color/opacity 未设置时是 null，透明度
 * 100 是缺省语义（省略 = 100）。与 textStyle 不同，highlight 本身仍有
 * 语义（受控默认高亮），因此 attrs 清空时保留 `{type:"highlight"}`，
 * 只删掉空 attrs——旧形态逐字节不变。
 * 行内文档链接的 blockId 为 null 表示整篇文档，KDoc 使用缺省字段表达。
 */
const normalizeOptionalMarkAttrs = (value: JSONContent): JSONContent => {
  if (Array.isArray(value.content))
    value.content = value.content.map(normalizeOptionalMarkAttrs);
  if (Array.isArray(value.marks))
    value.marks = value.marks.map((mark) => {
      if (mark.type === "documentLink" && mark.attrs?.blockId === null) {
        const attrs = { ...mark.attrs };
        delete attrs.blockId;
        return { ...mark, attrs };
      }
      if (mark.type !== "highlight" || !mark.attrs) return mark;
      const attrs = Object.fromEntries(
        Object.entries(mark.attrs).filter(
          ([key, v]) =>
            v !== null && v !== undefined && !(key === "opacity" && v === 100),
        ),
      );
      return Object.keys(attrs).length
        ? { ...mark, attrs }
        : { type: "highlight" };
    });
  if (value.type === "mathBlock" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.align === null || attrs.align === undefined) delete attrs.align;
    if (typeof attrs.latex !== "string") attrs.latex = "";
    value.attrs = attrs;
  }
  if (value.type === "mermaidBlock" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.align === null || attrs.align === undefined) delete attrs.align;
    if (typeof attrs.code !== "string") attrs.code = "";
    value.attrs = attrs;
  }
  return value;
};
/**
 * P2-T029 保存边界：编辑器用 null 表示"左对齐/无缩进"（显式撤销格式时
 * setNodeMarkup 会写入 null）。KDoc 的缺省语义就是省略，因此 null/undefined
 * 一律剥掉；0 不是合法档位，同样不落盘（防御性，正常路径不会产生）。
 */
const stripDefaultBlockFormat = (value: JSONContent): JSONContent => {
  if (Array.isArray(value.content))
    value.content = value.content.map(stripDefaultBlockFormat);
  if ((value.type === "paragraph" || value.type === "heading") && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.align === null || attrs.align === undefined) delete attrs.align;
    if (
      attrs.indent === null ||
      attrs.indent === undefined ||
      attrs.indent === 0
    )
      delete attrs.indent;
    if (value.type === "heading") {
      if (attrs.numbering !== true) delete attrs.numbering;
      if (
        attrs.numberingStart === null ||
        attrs.numberingStart === undefined ||
        attrs.numbering !== true
      )
        delete attrs.numberingStart;
    }
    value.attrs = attrs;
  }
  if (value.type === "image" && value.attrs) {
    // P2-T030：编辑器用 null/undefined 表示"左对齐/未设置尺寸"（撤销显示
    // 格式时 setNodeMarkup 写入 null）。KDoc 缺省语义即省略，null/undefined
    // 一律剥掉；其余值不做静默修正——非法值原样交给适配器 fail-closed，
    // 编辑器 schema 永不单方面放宽合同。
    const attrs: Record<string, unknown> = { ...value.attrs };
    for (const key of ["width", "height", "align", "src", "assetId"] as const)
      if (attrs[key] === null || attrs[key] === undefined) delete attrs[key];
    value.attrs = attrs;
  }
  if (value.type === "mathBlock" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.align === null || attrs.align === undefined) delete attrs.align;
    if (typeof attrs.latex !== "string") attrs.latex = "";
    value.attrs = attrs;
  }
  if (value.type === "mermaidBlock" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.align === null || attrs.align === undefined) delete attrs.align;
    if (typeof attrs.code !== "string") attrs.code = "";
    value.attrs = attrs;
  }
  if (value.type === "drawingBlock" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    for (const key of ["title", "width", "align"] as const) {
      if (attrs[key] === null || attrs[key] === undefined) delete attrs[key];
    }
    if (attrs.title === "") delete attrs.title;
    value.attrs = attrs;
  }
  if (value.type === "codeBlock" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (
      attrs.language === null ||
      attrs.language === undefined ||
      attrs.language === ""
    )
      delete attrs.language;
    if (attrs.wrap === false || attrs.wrap === null || attrs.wrap === undefined)
      delete attrs.wrap;
    if (typeof attrs.title !== "string" || attrs.title.trim() === "")
      delete attrs.title;
    if (
      attrs.collapsed === false ||
      attrs.collapsed === null ||
      attrs.collapsed === undefined
    )
      delete attrs.collapsed;
    if (
      typeof attrs.height !== "number" ||
      !Number.isInteger(attrs.height) ||
      attrs.height < 80 ||
      attrs.height > 2000
    )
      delete attrs.height;
    value.attrs = attrs;
  }
  if (value.type === "columns" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.gap === null || attrs.gap === undefined) delete attrs.gap;
    value.attrs = attrs;
  }
  if (value.type === "column" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.width === null || attrs.width === undefined) delete attrs.width;
    value.attrs = attrs;
  }
  return value;
};
function omitUndefinedAttrs(
  attrs: Record<string, unknown>,
  alreadyCopied: boolean,
): Record<string, unknown> {
  let copy = alreadyCopied ? attrs : null;
  for (const key of Object.keys(attrs)) {
    if (attrs[key] === undefined) {
      if (!copy) copy = { ...attrs };
      delete copy[key];
    }
  }
  return copy ?? attrs;
}

/**
 * P8-T019: single-pass form of the four save-boundary normalizers.
 * `editor.getJSON()` shares node `attrs` objects with the live ProseMirror
 * document, so every modified `attrs` is copied (never mutated in place) while
 * content arrays are replaced on the fresh output object.
 */
function normalizeKdocInputInPlace(value: JSONContent): JSONContent {
  if (Array.isArray(value.content)) {
    value.content = value.content.map(normalizeKdocInputInPlace);
  } else if ("content" in value && value.content === undefined) {
    delete value.content;
  }
  const type = value.type;
  let copiedAttrs = false;
  if ((type === "tableCell" || type === "tableHeader") && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.colspan === displayOnlyCellAttrs.colspan) delete attrs.colspan;
    if (attrs.rowspan === displayOnlyCellAttrs.rowspan) delete attrs.rowspan;
    if (
      attrs.colwidth === displayOnlyCellAttrs.colwidth ||
      isUnsetOrPartialColwidth(attrs.colwidth)
    )
      delete attrs.colwidth;
    if (attrs.backgroundColor === null || attrs.backgroundColor === undefined)
      delete attrs.backgroundColor;
    if (
      attrs.backgroundOpacity === null ||
      attrs.backgroundOpacity === undefined ||
      attrs.backgroundOpacity === 100
    )
      delete attrs.backgroundOpacity;
    for (const key of [
      "borderStyle",
      "borderWidth",
      "borderColor",
      "borderOpacity",
    ] as const) {
      if (
        attrs[key] === null ||
        attrs[key] === undefined ||
        (key === "borderOpacity" && attrs[key] === 100)
      )
        delete attrs[key];
    }
    value.attrs = attrs;
    copiedAttrs = true;
  }
  if (type === "table" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    for (const key of [
      "borderStyle",
      "borderWidth",
      "borderColor",
      "borderOpacity",
    ] as const) {
      if (
        attrs[key] === null ||
        attrs[key] === undefined ||
        (key === "borderOpacity" && attrs[key] === 100)
      )
        delete attrs[key];
    }
    omitUndefinedAttrs(attrs, true);
    if (Object.keys(attrs).length) value.attrs = attrs;
    else delete value.attrs;
    copiedAttrs = true;
  }
  if (Array.isArray(value.marks)) {
    const marks: JSONContent["marks"] = [];
    for (const mark of value.marks) {
      if (!mark) continue;
      if (mark.type === "textStyle") {
        const attrs = Object.fromEntries(
          Object.entries(mark.attrs ?? {}).filter(
            ([, v]) => v !== null && v !== undefined,
          ),
        );
        if (Object.keys(attrs).length) marks.push({ ...mark, attrs });
        continue;
      }
      if (mark.type === "documentLink" && mark.attrs) {
        let attrs = mark.attrs;
        let copied = false;
        if (attrs.blockId === null) {
          attrs = { ...attrs };
          delete attrs.blockId;
          copied = true;
        }
        const cleaned = omitUndefinedAttrs(attrs, copied);
        marks.push(cleaned === mark.attrs ? mark : { ...mark, attrs: cleaned });
        continue;
      }
      if (mark.type === "highlight" && mark.attrs) {
        const attrs = Object.fromEntries(
          Object.entries(mark.attrs).filter(
            ([key, v]) =>
              v !== null &&
              v !== undefined &&
              !(key === "opacity" && v === 100),
          ),
        );
        marks.push(
          Object.keys(attrs).length
            ? { ...mark, attrs }
            : ({ type: "highlight" } as NonNullable<
                JSONContent["marks"]
              >[number]),
        );
        continue;
      }
      if (mark.attrs) {
        const cleaned = omitUndefinedAttrs(mark.attrs, false);
        marks.push(cleaned === mark.attrs ? mark : { ...mark, attrs: cleaned });
      } else {
        marks.push(mark);
      }
    }
    value.marks = marks;
  } else if ("marks" in value && value.marks === undefined) {
    delete value.marks;
  }
  if ("text" in value && value.text === undefined) {
    delete value.text;
  }

  if ((type === "paragraph" || type === "heading") && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.align === null || attrs.align === undefined) delete attrs.align;
    if (
      attrs.indent === null ||
      attrs.indent === undefined ||
      attrs.indent === 0
    )
      delete attrs.indent;
    if (type === "heading") {
      if (attrs.numbering !== true) delete attrs.numbering;
      if (
        attrs.numberingStart === null ||
        attrs.numberingStart === undefined ||
        attrs.numbering !== true
      )
        delete attrs.numberingStart;
    }
    value.attrs = attrs;
    copiedAttrs = true;
  }
  if (type === "image" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    for (const key of ["width", "height", "align", "src", "assetId"] as const)
      if (attrs[key] === null || attrs[key] === undefined) delete attrs[key];
    // Preserve explicit `altText: null` for fail-closed KDoc validation, while
    // omitting ProseMirror's default `undefined` when altText is inherited.
    if (attrs.altText === undefined) delete attrs.altText;
    value.attrs = attrs;
    copiedAttrs = true;
  }
  if (type === "mathBlock" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.align === null || attrs.align === undefined) delete attrs.align;
    if (typeof attrs.latex !== "string") attrs.latex = "";
    value.attrs = attrs;
    copiedAttrs = true;
  }
  if (type === "mermaidBlock" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.align === null || attrs.align === undefined) delete attrs.align;
    if (typeof attrs.code !== "string") attrs.code = "";
    value.attrs = attrs;
    copiedAttrs = true;
  }
  if (type === "drawingBlock" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    for (const key of ["title", "width", "align"] as const) {
      if (attrs[key] === null || attrs[key] === undefined) delete attrs[key];
    }
    if (attrs.title === "") delete attrs.title;
    value.attrs = attrs;
    copiedAttrs = true;
  }
  if (type === "codeBlock" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (
      attrs.language === null ||
      attrs.language === undefined ||
      attrs.language === ""
    )
      delete attrs.language;
    if (attrs.wrap === false || attrs.wrap === null || attrs.wrap === undefined)
      delete attrs.wrap;
    if (typeof attrs.title !== "string" || attrs.title.trim() === "")
      delete attrs.title;
    if (
      attrs.collapsed === false ||
      attrs.collapsed === null ||
      attrs.collapsed === undefined
    )
      delete attrs.collapsed;
    if (
      typeof attrs.height !== "number" ||
      !Number.isInteger(attrs.height) ||
      attrs.height < 80 ||
      attrs.height > 2000
    )
      delete attrs.height;
    value.attrs = attrs;
    copiedAttrs = true;
  }
  if (type === "columns" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.gap === null || attrs.gap === undefined) delete attrs.gap;
    value.attrs = attrs;
    copiedAttrs = true;
  }
  if (type === "column" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    if (attrs.width === null || attrs.width === undefined) delete attrs.width;
    value.attrs = attrs;
    copiedAttrs = true;
  }
  if (type === "documentInclude" && value.attrs) {
    const attrs: Record<string, unknown> = { ...value.attrs };
    for (const key of ["blockId", "revision", "headingOffset"] as const) {
      if (attrs[key] === null || attrs[key] === undefined) delete attrs[key];
    }
    value.attrs = attrs;
    copiedAttrs = true;
  }
  if (value.attrs) {
    value.attrs = omitUndefinedAttrs(value.attrs, copiedAttrs);
  } else if ("attrs" in value && value.attrs === undefined) {
    delete value.attrs;
  }
  return value;
}

/** 保存边界：任意编辑器形态 JSON（state.doc.toJSON() 等）→ KDoc 送检 JSON。 */
export const toKdocInput = (json: JSONContent) =>
  normalizeOptionalMarkAttrs(
    stripEmptyTextStyle(
      stripDefaultBlockFormat(
        stripDisplayOnlyAttrs(JSON.parse(JSON.stringify(json)) as JSONContent),
      ),
    ),
  );
export const editorJSON = (editor: Editor) =>
  normalizeKdocInputInPlace(editor.getJSON() as JSONContent);
export function contentForEditor(content: JSONContent): JSONContent {
  return content.content?.length
    ? content
    : {
        type: "doc",
        content: [{ type: "paragraph", attrs: { id: newBlockId() } }],
      };
}
export const insertKinds = [
  ["paragraph", "正文文本"],
  ["heading-1", "标题 1"],
  ["heading-2", "标题 2"],
  ["heading-3", "标题 3"],
  ["heading-4", "标题 4"],
  ["bulletList", "无序列表"],
  ["orderedList", "有序列表"],
  ["taskList", "任务列表"],
  ["blockquote", "引用"],
  ["codeBlock", "代码块"],
  ["callout", "提示 Callout"],
  ["table", "表格"],
  ["inlineMath", "行内公式 (LaTeX)"],
  ["mathBlock", "块级公式 (LaTeX)"],
  ["mermaidBlock", "Mermaid 图表"],
  ["drawingBlock", "画板"],
  ["image", "图片引用 (Asset)"],
  // P2-T025: 编辑器内直传入口（基线扩展，用户 2026-11-02 授权；素材库
  // 选取项保留）。由 DocumentEditor.insert 拦截打开文件选择器。
  ["image-upload", "上传图片…"],
  // P2-T026: 附件块插入（素材库选取；卡片/下载在 NodeView）。
  ["attachment", "附件 (Asset)"],
  // 2026-11-23：冻结原型「知识块」组的 Steps/Tabs 落地（此前只有 schema，
  // 菜单无入口）；FAQ 答案与文档共用同一插入目录。
  ["steps", "步骤条 Steps"],
  ["tabs", "标签页 Tabs"],
  ["details", "折叠块 Details"],
  ["columns", "分栏布局"],
  ["snippetRef", "复用内容 (Snippet)"],
  ["horizontalRule", "分隔线"],
] as const;

export function createColumnsContent(
  count = 2,
  widths?: readonly (number | null)[],
): JSONContent {
  const colCount = Math.max(2, Math.min(6, Math.round(count)));
  const p = (): JSONContent => ({
    type: "paragraph",
    attrs: { id: newBlockId() },
    content: [],
  });
  return {
    type: "columns",
    attrs: { id: newBlockId() },
    content: Array.from({ length: colCount }, (_, index) => {
      const w = widths?.[index];
      return {
        type: "column",
        attrs: {
          id: newBlockId(),
          ...(typeof w === "number" && Number.isInteger(w) && w >= 10 && w <= 90
            ? { width: w }
            : {}),
        },
        content: [p()],
      };
    }),
  };
}
export function createTableContent(
  rows = 2,
  cols = 2,
  colWidths?: readonly number[] | number,
): JSONContent {
  const colCount = Math.max(1, cols);
  const resolvedWidths = Array.from({ length: colCount }, (_, index) => {
    const candidate = Array.isArray(colWidths)
      ? colWidths[index]
      : typeof colWidths === "number"
        ? colWidths
        : DEFAULT_TABLE_COL_WIDTH;
    return isContractWidth(candidate) ? candidate : DEFAULT_TABLE_COL_WIDTH;
  });
  const p = (): JSONContent => ({
    type: "paragraph",
    attrs: { id: newBlockId() },
    content: [],
  });
  return {
    type: "table",
    attrs: { id: newBlockId() },
    content: Array.from({ length: Math.max(1, rows) }, () => ({
      type: "tableRow",
      attrs: { id: newBlockId() },
      content: Array.from({ length: colCount }, (_, colIndex) => ({
        type: "tableCell",
        attrs: { id: newBlockId(), colwidth: [resolvedWidths[colIndex]] },
        content: [p()],
      })),
    })),
  };
}

export function blockContent(kind: string): JSONContent {
  const p = (): JSONContent => ({
    type: "paragraph",
    attrs: { id: newBlockId() },
    content: [],
  });
  const columnsMatch = /^columns(?:-([2-6]))?$/.exec(kind);
  if (columnsMatch) {
    const colCount = columnsMatch[1] ? Number(columnsMatch[1]) : 2;
    return createColumnsContent(colCount);
  }
  // P2-T021: the insert menu offers all three heading levels directly;
  // heading-N entries map onto the wire type `heading` with an exact level.
  const headingLevel = /^heading-(\d)$/.exec(kind)?.[1];
  const type = headingLevel ? "heading" : kind;
  const level = headingLevel
    ? Number(headingLevel)
    : kind === "heading"
      ? 2
      : undefined;
  const base = {
    type,
    attrs: { id: newBlockId(), ...(level ? { level } : {}) },
  };
  if (["bulletList", "orderedList", "taskList"].includes(kind))
    return {
      ...base,
      attrs: { ...base.attrs, ...(kind === "orderedList" ? { start: 1 } : {}) },
      content: [
        {
          type: kind === "taskList" ? "taskItem" : "listItem",
          attrs: {
            id: newBlockId(),
            ...(kind === "taskList" ? { checked: false } : {}),
          },
          content: [p()],
        },
      ],
    };
  if (kind === "table") return createTableContent(2, 2);
  if (kind === "blockquote" || kind === "callout")
    return {
      ...base,
      attrs: { ...base.attrs, ...(kind === "callout" ? { kind: "info" } : {}) },
      content: [p()],
    };
  if (kind === "mathBlock")
    return {
      ...base,
      attrs: {
        ...base.attrs,
        latex: "",
      },
    };
  if (kind === "mermaidBlock")
    return {
      ...base,
      attrs: {
        ...base.attrs,
        code: "",
      },
    };
  if (kind === "image")
    return {
      ...base,
      attrs: {
        ...base.attrs,
        assetId: "ast_preview",
        altText: "",
      },
    };
  if (kind === "snippetRef")
    return {
      ...base,
      attrs: {
        ...base.attrs,
        snippetId: "snp_reusable",
        revision: 1,
      },
    };
  // 2026-11-23：Steps/Tabs 插入模板（两步/两标签页）。列表项与标签页的
  // 追加走各自容器的键盘/工具条入口，这里只给可直接落笔的初始结构。
  if (kind === "steps")
    return {
      ...base,
      content: [1, 2].map(() => ({
        type: "step",
        attrs: { id: newBlockId() },
        content: [p()],
      })),
    };
  if (kind === "tabs")
    return {
      ...base,
      content: [1, 2].map((index) => ({
        type: "tab",
        attrs: { id: newBlockId(), label: `标签 ${index}` },
        content: [p()],
      })),
    };
  if (kind === "details")
    return {
      ...base,
      attrs: { ...base.attrs, summary: "详情" },
      content: [p()],
    };
  if (kind === "section")
    return {
      ...base,
      content: [p()],
    };
  return {
    ...base,
    ...(type !== "horizontalRule" ? { content: [] } : {}),
  };
}
export function selectBlock(editor: Editor, pos: number) {
  editor.view.dispatch(
    editor.state.tr.setSelection(
      TextSelection.near(editor.state.doc.resolve(pos)),
    ),
  );
  editor.commands.focus();
}
