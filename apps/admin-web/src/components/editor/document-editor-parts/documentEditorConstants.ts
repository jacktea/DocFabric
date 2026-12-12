import type { EditorIconName } from "@docfabric/kdoc-editor/react";

export const stateNames = {
  draft: "草稿",
  in_review: "审核中",
  approved: "已批准",
  archived: "已归档",
};

/** 文档引用面板的类型图标映射（图标来自编辑器图标库，标签来自 documentReferencesPanel）。 */
export const referenceKindIcon: Record<string, EditorIconName> = {
  image: "image",
  attachment: "paperclip",
  asset_reference: "image",
  snippetRef: "snippet",
  snippet_reference: "snippet",
  documentRef: "file-text",
  documentLink: "file-text",
  document_reference: "file-text",
  apiRef: "code",
  api_reference: "code",
  block_link: "link",
  external_link: "external-link",
  embed: "external-link",
};
