// Shared read-only KDoc preview preparation for admin surfaces that have live
// services but no publication manifest (editor snippet expansion, document
// references, revision full text). It resolves every reference the shared
// renderer needs, then renders the same canonical HTML as the site preview and
// the published reader.
//
// Image/attachment bytes go through the authorized service and the shared
// asset preview store (Blob URLs); nothing here writes the document.

import {
  collectBlockRefs,
  renderKdocHtml,
  type KDocNode,
  type KdocRenderContext,
} from "@docfabric/kdoc-renderer";
import { assetPreviews } from "../components/assets/assetPreview.ts";
import type { AssetService } from "../services/assetService.ts";
import type { EditorService } from "../services/editorService.ts";
import type { SnippetService } from "../services/snippetService.ts";
import {
  createAttachmentDisplayContext,
  resolveAttachmentMeta,
} from "./attachmentDisplay.ts";
import {
  createImageDisplayRecord,
  resolveImageDisplay,
  type ImageDisplayContext,
} from "./imageDisplay.ts";

export interface KdocPreviewHost {
  locale: string;
  assetService: AssetService;
  editorService: EditorService;
  snippetService: SnippetService;
}

/** Stable ref so NodeView closures always read the current connection. */
export interface KdocPreviewHostRef {
  current: KdocPreviewHost | null;
}

const MAX_SNIPPET_DEPTH = 32;

export interface PreparedKdocPreview {
  html: string;
  /** Release every Blob URL acquired while preparing the preview. */
  release(): void;
}

const attrString = (attrs: Record<string, unknown> | undefined, key: string) =>
  typeof attrs?.[key] === "string" ? (attrs[key] as string) : "";

const attrNumber = (attrs: Record<string, unknown> | undefined, key: string) =>
  typeof attrs?.[key] === "number" && Number.isInteger(attrs[key])
    ? (attrs[key] as number)
    : null;

/** Resolve every reference reachable from these nodes into one context. */
async function buildContext(
  nodes: KDocNode[],
  host: KdocPreviewHost,
  depth: number,
  acquired: string[],
): Promise<KdocRenderContext> {
  const refs = collectBlockRefs(nodes);
  const images = new Map<string, { src: string; alt: string }>();
  const attachments = new Map<
    string,
    { href: string; name?: string; mediaType?: string }
  >();
  const snippets = new Map<
    string,
    { content: KDocNode[]; context: KdocRenderContext }
  >();
  const documents = new Map<string, { href: string; title: string }>();

  const imageContext: ImageDisplayContext = {
    assetService: host.assetService,
    record: createImageDisplayRecord(),
  };
  const attachmentContext = createAttachmentDisplayContext(host.assetService);

  await Promise.all([
    ...refs.images.map(async (node) => {
      const blockId = node.id ?? "";
      const assetId = attrString(node.attrs, "assetId");
      if (!blockId || !assetId) return;
      const state = await resolveImageDisplay(
        imageContext,
        assetId,
        typeof node.attrs?.altText === "string"
          ? (node.attrs.altText as string)
          : undefined,
        blockId,
      );
      if (state.kind === "image") {
        acquired.push(`${assetId}:${state.version}`);
        images.set(blockId, { src: state.url, alt: state.alt });
      }
    }),
    ...refs.attachments.map(async (node) => {
      const blockId = node.id ?? "";
      const assetId = attrString(node.attrs, "assetId");
      if (!blockId || !assetId) return;
      const state = await resolveAttachmentMeta(attachmentContext, assetId);
      if (state.kind !== "ready") return;
      const key = `${assetId}:${state.meta.version}`;
      try {
        await assetPreviews.load(key, () =>
          host.assetService.getAssetVersionContent(assetId, state.meta.version),
        );
        const entry = assetPreviews.acquire(key);
        if (!entry) return;
        acquired.push(key);
        attachments.set(blockId, {
          href: entry.url,
          mediaType: state.meta.mediaType,
        });
      } catch {
        // Unreachable bytes render the shared missing card.
      }
    }),
    ...refs.snippets.map(async (node) => {
      const blockId = node.id ?? "";
      const snippetId = attrString(node.attrs, "snippetId");
      const revision = attrNumber(node.attrs, "revision");
      if (!blockId || !snippetId || revision === null) return;
      if (depth >= MAX_SNIPPET_DEPTH) return;
      const snippet = await host.snippetService.getSnippetRevision(
        snippetId,
        host.locale,
        revision,
      );
      if (!snippet) return;
      const content = snippet.body.content as KDocNode[];
      const context = await buildContext(content, host, depth + 1, acquired);
      snippets.set(blockId, { content, context });
    }),
    ...refs.documents.map(async (node) => {
      const blockId = node.id ?? "";
      const documentId = attrString(node.attrs, "documentId");
      if (!blockId || !documentId) return;
      try {
        const document = (await host.editorService.getDocument(documentId))
          .value;
        const variant =
          document.variants.find((entry) => entry.locale === host.locale) ??
          document.variants[0];
        if (!variant) return;
        // The editor has no site route; the card is a stable visual reference.
        documents.set(blockId, { href: "#", title: variant.title });
      } catch {
        // Unauthorized/missing targets render the shared missing card.
      }
    }),
  ]);

  return {
    resolveImage: (blockId) => images.get(blockId) ?? null,
    resolveAttachment: (blockId) => attachments.get(blockId) ?? null,
    resolveSnippet: (blockId) => snippets.get(blockId) ?? null,
    resolveDocument: (blockId) => documents.get(blockId) ?? null,
  };
}

export async function prepareKdocPreview(
  nodes: KDocNode[],
  host: KdocPreviewHost,
): Promise<PreparedKdocPreview> {
  const acquired: string[] = [];
  const context = await buildContext(nodes, host, 0, acquired);
  const html = renderKdocHtml(nodes, { context });
  let released = false;
  return {
    html,
    release() {
      if (released) return;
      released = true;
      for (const key of acquired) assetPreviews.release(key);
    },
  };
}
