// Resolution boundary between the shared presentation layer and each host.
//
// The renderer is synchronous and has no service access. Hosts resolve the
// data they actually own (publication snapshot, preview snapshot, live Asset
// service, revision history) and hand the renderer plain values. Every host
// therefore renders the same DOM for the same KDoc + resolution inputs.

import type { KdocUiLabels } from "./labels.ts";
import type {
  KdocImageSourceMode,
  KdocImageSrcPolicy,
} from "./resourceAdapter.ts";
import type { KDocNode } from "./types.ts";

export interface KdocImageResolution {
  /** URL the host is allowed to display (digest URL, data URL or Blob URL). */
  src: string;
  /** Effective asset default alt text (KDoc altText still overrides it). */
  alt: string;
}

export interface KdocDrawingResolution {
  /** URL the host is allowed to display (API SVG URL, Blob URL, data URL or static site path). */
  src: string;
  /** Accessible title fallback when block attrs.title is absent. */
  title?: string;
}

export interface KdocAttachmentResolution {
  /** Download URL the host is allowed to expose. */
  href: string;
  /** File name shown inside the card body when supplied by the host/manifest. */
  name?: string;
  /** Media type shown inside the card metadata summary. */
  mediaType?: string;
  /** Byte size formatted in human-readable units inside the card metadata. */
  byteSize?: number;
}

export interface KdocSnippetResolution {
  /** Exact pinned revision body. */
  content: KDocNode[];
  /** Resolutions for the snippet's own bindings (nested snippet refs). */
  context: KdocRenderContext;
  /** Reader manifest pointer root of this snippet body. */
  pointerPrefix?: string;
}

export interface KdocDocumentResolution {
  href: string;
  title: string;
}

/**
 * One frozen documentRef excerpt target (Publication V2). The shared renderer
 * only receives presentation-ready values: the host reads the frozen manifest
 * and never re-resolves the target document.
 */
export interface KdocExcerptTarget {
  documentId: string;
  /** Exact approved revision the excerpt was frozen from. */
  revision: number;
  /** Target locale of the frozen target document. */
  locale: string;
  title: string;
  /** Block id inside the target document. */
  blockId: string;
  /** Frozen KDoc block subtree; rendered without block identities. */
  content: KDocNode[];
}

export interface KdocExcerptResolution {
  available: boolean;
  /**
   * Present only for available excerpts. An unavailable excerpt never carries
   * target identity, title, revision or hidden counts (ADR-055 §5).
   */
  target?: KdocExcerptTarget;
  /** Same-publication "open original" route; absent when the target is not in
   * this Publication's visible set. */
  href?: string;
}

export interface KdocEmbedResolution {
  href: string;
}

export interface KdocApiRefResolution {
  apiDefinitionId: string;
  operationId: string;
  method?: string;
  path?: string;
  summary?: string;
  apiName?: string;
  /** Same-Publication route of the referenced API page (reader hosts only). */
  href?: string;
}

export const MAX_INCLUDE_DEPTH = 16;

export interface KdocIncludeResolution {
  title?: string;
  content: KDocNode[];
  resolvedRevision?: number;
  isLive?: boolean;
  /** Optional nested render context for the included document body. */
  context?: KdocRenderContext;
  pointerPrefix?: string;
  /** When set, the renderer emits a neutral placeholder without leaking title or content. */
  unavailableReason?: "missing" | "forbidden" | "cycle" | "max_depth" | "error";
}

export interface KdocBlockDecoration {
  className?: string;
  attrs?: Record<string, string>;
  /** Host-supplied HTML rendered inside the block header slot (host must sanitize untrusted input). */
  headerHtml?: string;
  /** Host-supplied HTML rendered inside the block footer slot (host must sanitize untrusted input). */
  footerHtml?: string;
}

export interface KdocRenderContext {
  resolveImage?(
    blockId: string,
    attrs: Record<string, unknown>,
  ): KdocImageResolution | null;
  resolveDrawing?(
    blockId: string,
    attrs: Record<string, unknown>,
  ): KdocDrawingResolution | null;
  resolveAttachment?(
    blockId: string,
    attrs: Record<string, unknown>,
  ): KdocAttachmentResolution | null;
  resolveSnippet?(
    blockId: string,
    attrs: Record<string, unknown>,
  ): KdocSnippetResolution | null;
  resolveDocument?(
    blockId: string,
    attrs: Record<string, unknown>,
    occurrenceId?: string,
  ): KdocDocumentResolution | null;
  /**
   * Frozen Publication V2 excerpt for one documentRef block. Returning null
   * keeps the historical V1 behaviour (the related-document card resolved via
   * `resolveDocument`); V2 hosts must return an entry for every documentRef.
   */
  resolveExcerpt?(blockId: string): KdocExcerptResolution | null;
  resolveInclude?(
    blockId: string,
    attrs: Record<string, unknown>,
  ): KdocIncludeResolution | null;
  resolveEmbed?(attrs: Record<string, unknown>): KdocEmbedResolution | null;
  resolveApiRef?(
    blockId: string,
    attrs: Record<string, unknown>,
  ): KdocApiRefResolution | null;
}

export interface KdocRenderOptions extends KdocImageSrcPolicy {
  context?: KdocRenderContext;
  /** Prefix for emitted DOM ids (the preview uses "preview-block-"). */
  idPrefix?: string;
  /**
   * Map an authored local block link (`#blockId`) into a host-controlled
   * route. Returning undefined degrades the link to its author text, which is
   * how a missing anchor stays a dangling `#id`-free paragraph (ADR-055 §2).
   */
  blockHref?: (blockId: string) => string | undefined;
  /** Emit id attributes on blocks; default true. */
  emitIds?: boolean;
  /** Emit data-block-id attributes on blocks; default true. Nested excerpt
   * bodies disable them so their block ids never join the page id space. */
  emitBlockIds?: boolean;
  /**
   * Drop `link` marks (author text stays). Frozen excerpts already lower their
   * links at build time; the renderer repeats it so a hostile manifest cannot
   * smuggle a jump into a floating layer.
   */
  suppressLinks?: boolean;
  /** Maximum nested snippet expansion depth; default 32. */
  maxSnippetDepth?: number;
  /** Maximum nested documentInclude expansion depth; default MAX_INCLUDE_DEPTH (16). */
  maxIncludeDepth?: number;
  /** Whether headings inside resolved documentInclude bodies join main heading numbering; default true. */
  includeEmbeddedHeadings?: boolean;
  /** Optional lightweight block decoration hook applied to rendered block roots. */
  decorateBlock?: (
    node: KDocNode,
    ctx: { depth: number; path: string },
  ) => KdocBlockDecoration | null | void;
  /**
   * Absolute Reader manifest pointer of the body root, e.g.
   * `/documents/0/body` or `/answer`. Document-link resolutions are keyed by
   * this pointer space; omit it for editing surfaces without a frozen set.
   */
  pointerPrefix?: string;
  /**
   * Chrome labels the renderer emits inside a body (callout titles, copy
   * buttons, block fallbacks, excerpt chips). Defaults to the Chinese set the
   * editor and the console use; a reader page passes the copy of its shell
   * Locale so an English frame never prints a Chinese chip.
   */
  labels?: KdocUiLabels;
  /**
   * Image source policy: "asset-only" (default, DocFabric Core invariant) vs
   * "external-allowed" (standalone embeddable mode supporting safe external src).
   */
  imageSourceMode?: KdocImageSourceMode;
  /**
   * Reader surfaces set this so the apiRef card never serializes the internal
   * `apiDefinitionId` into public DOM. Editing/preview hosts keep the id for
   * their own ref node views.
   */
  redactApiDefinitionId?: boolean;
}

/** The reference blocks a host may need to resolve before rendering. */
export interface KdocBlockRefs {
  images: KDocNode[];
  drawings: KDocNode[];
  attachments: KDocNode[];
  snippets: KDocNode[];
  documents: KDocNode[];
  embeds: KDocNode[];
}

/** Collect reference leaves reachable through nested content (not snippets). */
export function collectBlockRefs(nodes: KDocNode[]): KdocBlockRefs {
  const refs: KdocBlockRefs = {
    images: [],
    drawings: [],
    attachments: [],
    snippets: [],
    documents: [],
    embeds: [],
  };
  const walk = (list: KDocNode[]) => {
    for (const node of list) {
      if (node.type === "image") refs.images.push(node);
      else if (node.type === "drawingBlock") refs.drawings.push(node);
      else if (node.type === "attachment") refs.attachments.push(node);
      else if (node.type === "snippetRef") refs.snippets.push(node);
      else if (node.type === "documentRef") refs.documents.push(node);
      else if (node.type === "embed") refs.embeds.push(node);
      if (node.content?.length) walk(node.content);
    }
  };
  walk(nodes);
  return refs;
}
