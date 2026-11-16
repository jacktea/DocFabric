// 宿主服务接口：引擎只依赖这些最小契约，不引用 admin-web 的
// EditorService / AssetService / SnippetService 等具体实现。
// 宿主在组件边界创建适配器并通过 props / ref 注入。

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
}

export interface KdocSnippetResolver {
  getSnippetRevision(
    snippetId: string,
    locale: string,
    revision: number,
  ): Promise<KdocSnippetRevision | null>;
}

export interface KdocPreviewHost {
  locale: string;
  assetService: KdocAssetService;
  documentTitles: KdocDocumentTitleResolver;
  snippets: KdocSnippetResolver;
  documentReferences?: {
    refreshMs: number;
    resolve(
      documentId: string,
      blockId: string | undefined,
      signal: AbortSignal,
    ): Promise<{ title: string; issue?: string }>;
    open(documentId: string, blockId?: string): Promise<void>;
    replace(referenceId: string): void;
    remove(referenceId: string): void;
  };
  /** P3-T019 跨站点引用：卡片只显示作者标签；更换/移除由宿主处理。 */
  crossSiteReferences?: {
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
