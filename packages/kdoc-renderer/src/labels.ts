// Renderer chrome labels (not author content).
//
// The shared renderer emits a handful of UI labels inside a body: block
// fallbacks, the callout kind title, code-copy controls, the attachment card,
// excerpt badges and the tab/details fallbacks. They belong to the surface, not
// to the frozen Publication, so a host that reads English content in an English
// frame must not print Chinese chips. Defaults stay Chinese (the editor and the
// admin console are Chinese), and a host passes the labels it needs.

export interface KdocUiLabels {
  /** Kind title of a callout, keyed by the contract kind. */
  callouts: Record<string, string>;
  /** Shown when a callout kind is outside the contract enum. */
  codeFallback: string;
  copyCode: string;
  copyCodeAria: string;
  copiedCode: string;
  wrapCode: string;
  unwrapCode: string;
  collapseCode: string;
  expandCode: string;
  codeTitlePlaceholder: string;
  codeTitleAria: string;
  codeResizeAria: string;
  taskDone: string;
  taskOpen: string;
  attachment: string;
  detailsFallback: string;
  snippetLabel: string;
  openOriginal: string;
  excerptBadge: string;
  excerptEmpty: string;
  excerptSource: (revision: number, locale: string) => string;
  excerptDialog: (title: string) => string;
  closeExcerpt: string;
  relatedDocument: string;
  externalContent: string;
  viewOn: (provider: string) => string;
  emptyFormula: string;
  emptyMermaid: string;
  mermaidLabel: string;
  mermaidSyntaxError: string;
  drawingLabel: string;
  missingDrawing: string;
  missingImage: string;
  missingAttachment: string;
  missingSnippet: string;
  missingDocument: string;
  missingExcerpt: string;
  includeLabel: string;
  missingInclude: string;
  missingEmbed: string;
  apiRefUnavailable: string;
  unsupportedContent: string;
}

/** Chinese defaults: the editor, the admin preview and zh Sites. */
export const KDOC_ZH_LABELS: KdocUiLabels = {
  callouts: { info: "说明", tip: "提示", warning: "警告", danger: "重要" },
  codeFallback: "代码",
  copyCode: "复制代码",
  copyCodeAria: "复制代码",
  copiedCode: "已复制",
  wrapCode: "自动换行",
  unwrapCode: "取消自动换行",
  collapseCode: "折叠代码块",
  expandCode: "展开代码块",
  codeTitlePlaceholder: "代码块名称",
  codeTitleAria: "代码块名称",
  codeResizeAria: "调整代码块高度",
  taskDone: "已完成",
  taskOpen: "未完成",
  attachment: "附件",
  detailsFallback: "详情",
  snippetLabel: "引用内容",
  openOriginal: "打开原文",
  excerptBadge: "段落引用",
  excerptEmpty: "（无文字内容）",
  excerptSource: (revision, locale) => `已批准修订 #${revision} · ${locale}`,
  excerptDialog: (title) => `引用内容：${title}`,
  closeExcerpt: "关闭引用浮层",
  relatedDocument: "相关文档",
  externalContent: "外部内容",
  viewOn: (provider) => `在 ${provider} 上查看`,
  emptyFormula: "空公式",
  emptyMermaid: "空 Mermaid 图表",
  mermaidLabel: "Mermaid 图表",
  mermaidSyntaxError: "Mermaid 语法有误，已保留源码",
  drawingLabel: "画板",
  missingDrawing: "画板内容不可用",
  missingImage: "此图片引用不可用。",
  missingAttachment: "此附件引用不可用。",
  missingSnippet: "固定引用不可用。",
  missingDocument: "固定文档引用不可用。",
  missingExcerpt: "段落摘录不可用。",
  includeLabel: "文档展开",
  missingInclude: "此展开引用不可用。",
  missingEmbed: "此嵌入内容暂不支持。",
  apiRefUnavailable: "API 引用阅读将在 Developer Portal 阶段开放。",
  unsupportedContent: "此内容类型暂不在读者端呈现。",
};

export const KDOC_EN_LABELS: KdocUiLabels = {
  callouts: {
    info: "Note",
    tip: "Tip",
    warning: "Warning",
    danger: "Important",
  },
  codeFallback: "Code",
  copyCode: "Copy code",
  copyCodeAria: "Copy code",
  copiedCode: "Copied",
  wrapCode: "Wrap lines",
  unwrapCode: "Disable line wrap",
  collapseCode: "Collapse code block",
  expandCode: "Expand code block",
  codeTitlePlaceholder: "Code block name",
  codeTitleAria: "Code block name",
  codeResizeAria: "Resize code block height",
  taskDone: "Done",
  taskOpen: "Not done",
  attachment: "Attachment",
  detailsFallback: "Details",
  snippetLabel: "Quoted content",
  openOriginal: "Open original",
  excerptBadge: "Excerpt",
  excerptEmpty: "(no text content)",
  excerptSource: (revision, locale) =>
    `Approved revision #${revision} · ${locale}`,
  excerptDialog: (title) => `Quoted content: ${title}`,
  closeExcerpt: "Close the quote",
  relatedDocument: "Related document",
  externalContent: "External content",
  viewOn: (provider) => `View on ${provider}`,
  emptyFormula: "Empty formula",
  emptyMermaid: "Empty Mermaid diagram",
  mermaidLabel: "Mermaid diagram",
  mermaidSyntaxError: "Mermaid syntax error; source preserved",
  drawingLabel: "Drawing",
  missingDrawing: "Drawing content is unavailable.",
  missingImage: "This image reference is unavailable.",
  missingAttachment: "This attachment reference is unavailable.",
  missingSnippet: "This fixed reference is unavailable.",
  missingDocument: "This fixed document reference is unavailable.",
  missingExcerpt: "The excerpt is unavailable.",
  includeLabel: "Included document",
  missingInclude: "This included document is unavailable.",
  missingEmbed: "This embedded content is not supported.",
  apiRefUnavailable:
    "API references open in the Developer Portal reader surface.",
  unsupportedContent: "This content type is not rendered for readers.",
};

/**
 * Localized callout kind titles keyed by primary language subtag.
 * Chinese (`zh*`) maps to `KDOC_ZH_LABELS.callouts`; English (`en*`) and any
 * unrecognized language fall back to `KDOC_EN_LABELS.callouts`.
 */
const CALLOUT_LABELS_BY_LANGUAGE: Record<string, Record<string, string>> = {
  zh: KDOC_ZH_LABELS.callouts,
  en: KDOC_EN_LABELS.callouts,
  ja: { info: "注記", tip: "ヒント", warning: "警告", danger: "重要" },
  ko: { info: "참고", tip: "팁", warning: "경고", danger: "중요" },
  fr: {
    info: "Note",
    tip: "Astuce",
    warning: "Avertissement",
    danger: "Important",
  },
  de: {
    info: "Hinweis",
    tip: "Tipp",
    warning: "Warnung",
    danger: "Wichtig",
  },
  es: {
    info: "Nota",
    tip: "Consejo",
    warning: "Advertencia",
    danger: "Importante",
  },
};

function primarySubtag(locale: string | null | undefined): string {
  const value = (locale ?? "").trim().toLowerCase();
  if (!value) return "";
  const sep = value.search(/[-_]/);
  return sep >= 0 ? value.slice(0, sep) : value;
}

/**
 * Callout kind titles for a document/shell Locale.
 * Chinese variants read Chinese; major preset languages read localized labels;
 * other/empty locales fall back to English.
 */
export function calloutLabels(
  locale: string | null | undefined,
): Record<string, string> {
  const lang = primarySubtag(locale);
  return CALLOUT_LABELS_BY_LANGUAGE[lang] ?? KDOC_EN_LABELS.callouts;
}

/**
 * Labels for a shell or document Locale: Chinese variants read Chinese,
 * preset languages localize callout titles, and the rest fall back to English.
 */
export function kdocUiLabels(locale: string | null | undefined): KdocUiLabels {
  const lang = primarySubtag(locale);
  if (lang === "zh") return KDOC_ZH_LABELS;
  const callouts = CALLOUT_LABELS_BY_LANGUAGE[lang];
  if (callouts && lang !== "en") {
    return { ...KDOC_EN_LABELS, callouts };
  }
  return KDOC_EN_LABELS;
}

/** 字节数转人类可读体积文案（无该口径时回退「未知大小」）。 */
export function formatByteSize(byteSize?: number): string {
  if (byteSize === undefined || !Number.isFinite(byteSize) || byteSize < 0) {
    return "未知大小";
  }
  if (byteSize < 1024) return `${byteSize} B`;
  if (byteSize < 1024 * 1024) return `${(byteSize / 1024).toFixed(1)} KB`;
  return `${(byteSize / 1024 / 1024).toFixed(1)} MB`;
}

/** 参照 PDF 附件卡片格式拼装次要信息：`(mediaType, 1.4 MB)`。 */
export function formatAttachmentMeta(
  mediaType?: string,
  byteSize?: number,
): string {
  const parts: string[] = [];
  const cleanType = mediaType?.trim();
  if (cleanType) parts.push(cleanType);
  if (
    typeof byteSize === "number" &&
    Number.isFinite(byteSize) &&
    byteSize >= 0
  ) {
    parts.push(formatByteSize(byteSize));
  }
  return parts.length > 0 ? `(${parts.join(", ")})` : "";
}

/** 根据 mediaType 归类附件图标类型，供共享样式表渲染对应 SVG 图标。 */
export function attachmentKindOf(mediaType?: string): string {
  const normalized = (mediaType ?? "").trim().toLowerCase();
  if (!normalized) return "file";
  if (normalized.startsWith("image/")) return "image";
  if (normalized.startsWith("video/")) return "video";
  if (normalized.startsWith("audio/")) return "audio";
  if (normalized.includes("pdf")) return "pdf";
  if (
    normalized.includes("zip") ||
    normalized.includes("compressed") ||
    normalized.includes("tar") ||
    normalized.includes("gzip")
  ) {
    return "archive";
  }
  if (
    normalized.includes("sheet") ||
    normalized.includes("excel") ||
    normalized.includes("csv")
  ) {
    return "sheet";
  }
  if (normalized.includes("word") || normalized.includes("document")) {
    return "document";
  }
  if (normalized.startsWith("text/")) return "text";
  return "file";
}
