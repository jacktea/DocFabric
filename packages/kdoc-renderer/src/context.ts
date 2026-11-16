// Resolution boundary between the shared presentation layer and each host.
//
// The renderer is synchronous and has no service access. Hosts resolve the
// data they actually own (publication snapshot, preview snapshot, live Asset
// service, revision history) and hand the renderer plain values. Every host
// therefore renders the same DOM for the same KDoc + resolution inputs.

import type { KDocNode } from "./types.ts";

export interface KdocImageResolution {
  /** URL the host is allowed to display (digest URL, data URL or Blob URL). */
  src: string;
  /** Effective asset default alt text (KDoc altText still overrides it). */
  alt: string;
}

export interface KdocAttachmentResolution {
  /** Download URL the host is allowed to expose. */
  href: string;
  /**
   * Media type shown as the card's secondary line. The visible card label is
   * always "附件": publication manifests carry no file name, so showing one in
   * admin surfaces would break cross-surface consistency. Authors still see
   * the exact name in the editor's hover title.
   */
  mediaType?: string;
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

export interface KdocCrossSiteResolution {
  /** Same-origin managed follow entry for one opaque handle. */
  href: string;
  /** Adjacent formatted runs sharing the same occurrence; default 1. */
  runCount?: number;
}

export interface KdocEmbedResolution {
  href: string;
}

export interface KdocRenderContext {
  resolveImage?(
    blockId: string,
    attrs: Record<string, unknown>,
  ): KdocImageResolution | null;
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
   * Reader V2 projection: resolve one absolute text-run/block pointer to its
   * opaque handle. Hosts without a frozen link set omit this resolver, so the
   * author text renders unchanged.
   */
  resolveCrossSite?(pointer: string): KdocCrossSiteResolution | null;
  resolveEmbed?(attrs: Record<string, unknown>): KdocEmbedResolution | null;
}

export interface KdocRenderOptions {
  context?: KdocRenderContext;
  /** Prefix for emitted DOM ids (the preview uses "preview-block-"). */
  idPrefix?: string;
  /** Map an authored local block link into a host-controlled route. */
  blockHref?: (blockId: string) => string;
  /** Emit id attributes on blocks; default true. */
  emitIds?: boolean;
  /** Maximum nested snippet expansion depth; default 32. */
  maxSnippetDepth?: number;
  /**
   * Absolute Reader manifest pointer of the body root, e.g.
   * `/documents/0/body` or `/answer`. Cross-site links are keyed by this
   * pointer space; omit it for editing surfaces without a frozen link set.
   */
  pointerPrefix?: string;
}

/** The reference blocks a host may need to resolve before rendering. */
export interface KdocBlockRefs {
  images: KDocNode[];
  attachments: KDocNode[];
  snippets: KDocNode[];
  documents: KDocNode[];
  embeds: KDocNode[];
}

/** Collect reference leaves reachable through nested content (not snippets). */
export function collectBlockRefs(nodes: KDocNode[]): KdocBlockRefs {
  const refs: KdocBlockRefs = {
    images: [],
    attachments: [],
    snippets: [],
    documents: [],
    embeds: [],
  };
  const walk = (list: KDocNode[]) => {
    for (const node of list) {
      if (node.type === "image") refs.images.push(node);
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
