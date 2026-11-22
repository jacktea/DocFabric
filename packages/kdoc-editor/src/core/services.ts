// 宿主服务接口：引擎只依赖这些最小契约，不引用 admin-web 的
// EditorService / AssetService / SnippetService 等具体实现。
// 宿主在组件边界创建适配器并通过 props / ref 注入。

import type { KDocNode } from "@docfabric/kdoc-renderer";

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
