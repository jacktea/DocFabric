// 宿主服务接口：引擎只依赖这些最小契约，不引用 admin-web 的
// EditorService / AssetService / SnippetService 等具体实现。
// 宿主在组件边界创建适配器并通过 props / ref 注入。

import type {
  KdocAttachmentRef,
  KdocImageRef,
  KdocImageSourceMode,
  KdocResolvedAttachment,
  KdocResolvedImage,
  KdocResourceAdapter,
  KdocUploadContext,
  KdocUploadedImage,
  KDocNode,
} from "@docfabric/kdoc-renderer";
import type { KDocDocument } from "@docfabric/kdoc-tiptap";

export type {
  KdocAttachmentRef,
  KdocImageRef,
  KdocImageSourceMode,
  KdocResolvedAttachment,
  KdocResolvedImage,
  KdocResourceAdapter,
  KdocUploadContext,
  KdocUploadedImage,
};

export interface KdocAssetVersionContent {
  mediaType: string;
  byteSize?: number;
  /** 标准 base64（Core 内容端点口径）。 */
  content: string;
}

export interface KdocAsset {
  name: string;
  defaultAltText: string;
  currentVersion: number;
}

export interface KdocAssetVersion {
  mediaType: string;
  byteSize?: number;
}

export interface KdocAssetService {
  getAsset(assetId: string): Promise<{ value: KdocAsset }>;
  getAssetVersion(assetId: string, version: number): Promise<KdocAssetVersion>;
  getAssetVersionContent(
    assetId: string,
    version: number,
  ): Promise<KdocAssetVersionContent>;
}

export interface KdocDocumentTitleResolver {
  getDocumentTitle(
    documentId: string,
    locale: string,
  ): Promise<{ title: string } | null>;
}

export interface KdocSnippetRevision {
  body: { content: unknown[] };
  /** 可选源片段名称（供画布块头展示）。 */
  name?: string;
}

export interface KdocSnippetResolver {
  getSnippetRevision(
    snippetId: string,
    locale: string,
    revision: number,
  ): Promise<KdocSnippetRevision | null>;
  /** 可选片段名称读取（未在 revision 中返回时按 snippetId 兜底解析）。 */
  getSnippetName?(snippetId: string): Promise<string | null> | string | null;
}

export interface KdocDocumentReferenceExcerpt {
  content: KDocNode[];
  /** Authoring source the editor is previewing: live edit, draft or approved. */
  source: "live" | "draft" | "approved";
  locale: string;
}

export interface KdocDocumentReferenceResolution {
  title: string;
  /** Blocking reason shown as a neutral placeholder (block missing/unavailable). */
  issue?: string;
  /** Non-blocking note, e.g. "target is still unapproved; publish will hide it". */
  warning?: string;
  excerpt?: KdocDocumentReferenceExcerpt | null;
}

export interface KdocApiRefResolution {
  apiDefinitionId: string;
  operationId: string;
  method?: string;
  path?: string;
  summary?: string;
  apiName?: string;
}

export interface KdocApiRefResolver {
  resolve(
    apiDefinitionId: string,
    operationId: string,
  ): KdocApiRefResolution | null | Promise<KdocApiRefResolution | null>;
}

export interface KdocDrawingEditorRequest {
  mode: "create" | "edit";
  blockId?: string | null;
  drawingId?: string;
  version?: number;
  title?: string;
}

export interface KdocDrawingEditorResult {
  drawingId: string;
  version: number;
  title?: string;
}

export interface KdocDrawingPreview {
  src: string;
  title?: string;
  widthPx?: number;
  heightPx?: number;
  release?: () => void;
}

export interface KdocDrawingService {
  getRevisionSvgUrl(drawingId: string, version: number): string;
  openDrawingEditor?(
    request: KdocDrawingEditorRequest,
  ): Promise<KdocDrawingEditorResult | null>;
  getDrawingPreview?(
    drawingId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<KdocDrawingPreview | null>;
}

export interface KdocDocumentIncludeResolution {
  title: string;
  content: KDocNode[];
  /** 实际解析到的修订号（Pinned 时等于请求 revision，Live 时为当前最新修订号）。 */
  resolvedRevision?: number;
  isLive: boolean;
  /** 无权、缺失、命中环路或超出深度上限时返回中性提示。 */
  unavailableReason?: "missing" | "forbidden" | "cycle" | "max_depth" | "error";
}

export interface KdocDocumentIncludeHost {
  resolveInclude(req: {
    documentId: string;
    blockId?: string;
    revision?: number;
    locale: string;
    signal?: AbortSignal;
  }): Promise<KdocDocumentIncludeResolution | null>;
  onOpenIncludedDocument?(req: {
    documentId: string;
    blockId?: string;
    revision?: number;
  }): void;
}

export interface KdocPreviewHost {
  locale: string;
  assetService: KdocAssetService;
  documentTitles: KdocDocumentTitleResolver;
  snippets: KdocSnippetResolver;
  apiRefs?: KdocApiRefResolver;
  drawings?: KdocDrawingService;
  documentIncludes?: KdocDocumentIncludeHost;
  /** 编辑态点击「转为可编辑内容」时将指定 snippetRef 替换为展开后的普通块。 */
  onDetachSnippetRef?: (
    blockId: string,
    snippetId: string,
    revision: number,
    body: KDocDocument,
  ) => void;
  /** 编辑态点击「查看源片段」时由宿主打开对应片段编辑页。 */
  onOpenSnippet?: (snippetId: string, locale: string) => void;
  documentReferences?: {
    refreshMs: number;
    resolve(
      documentId: string,
      blockId: string | undefined,
      signal: AbortSignal,
    ): Promise<KdocDocumentReferenceResolution>;
    open(documentId: string, blockId?: string): Promise<void>;
    replace(referenceId: string): void;
    remove(referenceId: string): void;
  };
}

/** 稳定引用：扩展闭包只建一次，但始终读到最新连接。 */
export interface KdocPreviewHostRef {
  current: KdocPreviewHost | null;
}

export interface KdocCreateAssetInput {
  name: string;
  mediaType: string;
  /** 标准 base64。 */
  content: string;
}

export interface KdocUploadService {
  createAsset(input: KdocCreateAssetInput): Promise<{
    assetId: string;
    assetVersion: number;
  }>;
}
