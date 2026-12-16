/**
 * 安全轻量 Markdown 解析器（管理端 API 契约描述专用）。
 *
 * 仅解析白名单语法（标题、段落、无序/有序列表、引用、围栏代码块、行内代码、
 * 粗体、斜体、安全链接），不解释或透传任意原始 HTML，所有未知文本均作为纯文本
 * AST 节点输出并由 React 自动转义；核心实现由 `@docfabric/api-contract-model/safe-markdown` 提供。
 */
export {
  isSafeMarkdownUrl,
  markdownPlainText,
  parseMarkdownInlines,
  parseSafeMarkdown,
  type MarkdownBlockNode,
  type MarkdownInlineNode,
} from "@docfabric/api-contract-model/safe-markdown";
