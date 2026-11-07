// 素材预览能力的宿主入口：实现已随编辑器引擎迁入 @docfabric/kdoc-editor/core。
// 这里只做 re-export，保证素材网格、检查器、选择器与编辑器 NodeView 共用
// 同一个 objectURL 单例（不产生第二套缓存）。
export {
  assetPreviews,
  base64ToBlob,
  createAssetPreviewStore,
  isImageMediaType,
} from "@docfabric/kdoc-editor/core";
export type {
  AssetPreviewEntry,
  AssetPreviewStore,
} from "@docfabric/kdoc-editor/core";
