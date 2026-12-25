// Shared read-only KDoc preview preparation for admin surfaces that have live
// services but no publication manifest (editor snippet expansion, document
// references, revision full text). It resolves every reference the shared
// renderer needs, then renders the same canonical HTML as the site preview and
// the published reader.
//
// Image/attachment bytes go through the authorized service and the shared
// asset preview store (Blob URLs); nothing here writes the document.

import {
  KDOC_ZH_LABELS,
  MAX_INCLUDE_DEPTH,
  collectBlockRefs,
  kdocUiLabels,
  renderKdocHtml,
  type KDocNode,
  type KdocIncludeResolution,
  type KdocRenderContext,
} from "@docfabric/kdoc-renderer";
import { assetPreviews } from "./assetPreviewStore.ts";
import {
  createAttachmentDisplayContext,
  resolveAttachmentMeta,
} from "./attachmentDisplay.ts";
import {
  advanceIncludeRecursionGuard,
  checkIncludeGuardViolation,
  createIncludeRecursionGuard,
  readDocumentIncludeTarget,
  type IncludeRecursionGuard,
} from "./documentIncludeState.ts";
import {
  createImageDisplayRecord,
  resolveImageDisplay,
  type ImageDisplayContext,
} from "./imageDisplay.ts";
import type { KdocPreviewHost } from "./services.ts";

export type { KdocPreviewHost, KdocPreviewHostRef } from "./services.ts";

const MAX_SNIPPET_DEPTH = 32;

function collectDocumentIncludeNodes(nodes: readonly KDocNode[]): KDocNode[] {
  const result: KDocNode[] = [];
  const walk = (list: readonly KDocNode[]) => {
    for (const node of list) {
      if (node.type === "documentInclude") {
        result.push(node);
        continue;
      }
      if (Array.isArray(node.content) && node.content.length > 0) {
        walk(node.content);
      }
    }
  };
  walk(nodes);
  return result;
}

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
  drawingCleanups: Array<() => void>,
  includeGuard: IncludeRecursionGuard = createIncludeRecursionGuard(),
): Promise<KdocRenderContext> {
  const refs = collectBlockRefs(nodes);
  const includeNodes = collectDocumentIncludeNodes(nodes);
  const images = new Map<string, { src: string; alt: string }>();
  const drawings = new Map<string, { src: string; title?: string }>();
  const attachments = new Map<
    string,
    { href: string; name?: string; mediaType?: string; byteSize?: number }
  >();
  const snippets = new Map<
    string,
    { content: KDocNode[]; context: KdocRenderContext }
  >();
  const documents = new Map<string, { href: string; title: string }>();
  const includes = new Map<string, KdocIncludeResolution>();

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
    ...refs.drawings.map(async (node) => {
      const blockId = node.id ?? "";
      const drawingId = attrString(node.attrs, "drawingId");
      const version = attrNumber(node.attrs, "version");
      if (!blockId || !drawingId || version === null || !host.drawings) return;
      try {
        if (host.drawings.getDrawingPreview) {
          const preview = await host.drawings.getDrawingPreview(
            drawingId,
            version,
          );
          if (preview?.src) {
            if (preview.release) drawingCleanups.push(preview.release);
            drawings.set(blockId, {
              src: preview.src,
              ...(preview.title ? { title: preview.title } : {}),
            });
          }
          return;
        }
        const url = host.drawings.getRevisionSvgUrl(drawingId, version);
        if (url) {
          drawings.set(blockId, { src: url });
        }
      } catch {
        // Missing or inaccessible drawing renders the neutral placeholder.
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
          name: state.meta.name,
          mediaType: state.meta.mediaType,
          ...(state.meta.byteSize !== undefined
            ? { byteSize: state.meta.byteSize }
            : {}),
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
      const snippet = await host.snippets.getSnippetRevision(
        snippetId,
        host.locale,
        revision,
      );
      if (!snippet) return;
      const content = snippet.body.content as KDocNode[];
      const context = await buildContext(
        content,
        host,
        depth + 1,
        acquired,
        drawingCleanups,
        includeGuard,
      );
      snippets.set(blockId, { content, context });
    }),
    ...refs.documents.map(async (node) => {
      const blockId = node.id ?? "";
      const documentId = attrString(node.attrs, "documentId");
      if (!blockId || !documentId) return;
      try {
        const resolved = await host.documentTitles.getDocumentTitle(
          documentId,
          host.locale,
        );
        // The editor has no site route; the card is a stable visual reference.
        if (resolved)
          documents.set(blockId, { href: "#", title: resolved.title });
      } catch {
        // Unauthorized/missing targets render the shared missing card.
      }
    }),
    ...includeNodes.map(async (node) => {
      const blockId = node.id ?? "";
      if (!blockId) return;
      const target = readDocumentIncludeTarget(
        (node.attrs ?? {}) as Record<string, unknown>,
      );
      if (!target) {
        includes.set(blockId, { content: [], unavailableReason: "missing" });
        return;
      }
      const blocked = checkIncludeGuardViolation(
        target,
        includeGuard,
        MAX_INCLUDE_DEPTH,
      );
      if (blocked) {
        includes.set(blockId, { content: [], unavailableReason: blocked });
        return;
      }
      if (!host.documentIncludes) {
        includes.set(blockId, { content: [], unavailableReason: "missing" });
        return;
      }
      try {
        const resolved = await host.documentIncludes.resolveInclude({
          documentId: target.documentId,
          ...(target.blockId ? { blockId: target.blockId } : {}),
          ...(target.revision !== undefined
            ? { revision: target.revision }
            : {}),
          locale: host.locale,
        });
        if (!resolved || resolved.unavailableReason) {
          includes.set(blockId, {
            content: [],
            unavailableReason: resolved?.unavailableReason ?? "missing",
          });
          return;
        }
        const childGuard = advanceIncludeRecursionGuard(includeGuard, target);
        const childContext = await buildContext(
          resolved.content,
          host,
          depth + 1,
          acquired,
          drawingCleanups,
          childGuard,
        );
        includes.set(blockId, {
          title: resolved.title,
          content: resolved.content,
          ...(resolved.resolvedRevision !== undefined
            ? { resolvedRevision: resolved.resolvedRevision }
            : {}),
          isLive: resolved.isLive,
          context: childContext,
        });
      } catch {
        includes.set(blockId, { content: [], unavailableReason: "error" });
      }
    }),
  ]);

  return {
    resolveImage: (blockId) => images.get(blockId) ?? null,
    resolveDrawing: (blockId) => drawings.get(blockId) ?? null,
    resolveAttachment: (blockId) => attachments.get(blockId) ?? null,
    resolveSnippet: (blockId) => snippets.get(blockId) ?? null,
    resolveDocument: (blockId) => documents.get(blockId) ?? null,
    resolveInclude: (blockId) => includes.get(blockId) ?? null,
  };
}

export async function prepareKdocPreview(
  nodes: KDocNode[],
  host: KdocPreviewHost,
): Promise<PreparedKdocPreview> {
  const acquired: string[] = [];
  const drawingCleanups: Array<() => void> = [];
  const context = await buildContext(nodes, host, 0, acquired, drawingCleanups);
  const labels = host.locale ? kdocUiLabels(host.locale) : KDOC_ZH_LABELS;
  const html = renderKdocHtml(nodes, { context, labels });
  let released = false;
  return {
    html,
    release() {
      if (released) return;
      released = true;
      for (const key of acquired) assetPreviews.release(key);
      for (const fn of drawingCleanups) {
        try {
          fn();
        } catch {
          // ignore
        }
      }
    },
  };
}
