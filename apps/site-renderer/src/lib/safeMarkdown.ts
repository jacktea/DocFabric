/**
 * 安全轻量 Markdown 解析与 HTML 渲染器（读者端 API 契约描述专用）。
 *
 * 核心解析与 STRICT HTML 转义渲染由 `@docfabric/api-contract-model/safe-markdown` 统一提供。
 */
export {
  escapeHtml,
  isSafeMarkdownUrl,
  markdownPlainText,
  parseMarkdownInlines,
  parseSafeMarkdown,
  renderSafeMarkdownHtml,
  type MarkdownBlockNode,
  type MarkdownInlineNode,
} from "@docfabric/api-contract-model/safe-markdown";
