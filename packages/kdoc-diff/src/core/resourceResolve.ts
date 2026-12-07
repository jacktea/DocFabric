import {
  createResourceAdapterFromPreviewHost,
  type KDocNode,
  type KdocPreviewHostLike,
  type KdocResourceAdapter,
} from "@docfabric/kdoc-renderer";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import { buildKdocDocumentDiff, type KdocBlockDiff } from "./diff.ts";
import {
  collectKdocDiffAssetRefs,
  imageDiffCacheKey,
  type KdocDiffAssetRefs,
  type KdocDiffResolvedAssets,
  type KdocDiffResolvedAttachment,
  type KdocDiffResolvedDocument,
  type KdocDiffResolvedDrawing,
  type KdocDiffResolvedImage,
  type KdocDiffResolvedSnippet,
} from "./diffRender.ts";
import { kdocNodesToDiffBlocks } from "./inputNormalize.ts";
import type { JSONContent } from "./types.ts";

export interface DiffPreviewHostLike extends KdocPreviewHostLike {
  snippets?: KdocPreviewHostLike["snippets"] & {
    getSnippetName?(snippetId: string): Promise<string | null> | string | null;
  };
}

export type DiffPreviewHostInput =
  | DiffPreviewHostLike
  | { current: DiffPreviewHostLike | null }
  | null
  | undefined;

export function unwrapPreviewHost(
  host: DiffPreviewHostInput,
): DiffPreviewHostLike | null {
  if (!host) return null;
  if ("current" in host) return host.current;
  return host;
}

export function mergeResolvedAssets(
  base: KdocDiffResolvedAssets | undefined,
  extra: KdocDiffResolvedAssets | undefined,
): KdocDiffResolvedAssets {
  if (!base) return extra ?? {};
  if (!extra) return base;
  const toMap = <T>(
    a: ReadonlyMap<string, T> | Record<string, T> | undefined,
    b: ReadonlyMap<string, T> | Record<string, T> | undefined,
  ): Map<string, T> => {
    const out = new Map<string, T>();
    const add = (
      src: ReadonlyMap<string, T> | Record<string, T> | undefined,
    ) => {
      if (!src) return;
      if (src instanceof Map) {
        for (const [k, v] of src) out.set(k, v);
      } else {
        for (const [k, v] of Object.entries(src)) out.set(k, v);
      }
    };
    add(a);
    add(b);
    return out;
  };
  return {
    images: toMap(base.images, extra.images),
    drawings: toMap(base.drawings, extra.drawings),
    attachments: toMap(base.attachments, extra.attachments),
    snippets: toMap(base.snippets, extra.snippets),
    snippetDiffs: toMap(base.snippetDiffs, extra.snippetDiffs),
    documents: toMap(base.documents, extra.documents),
  };
}

function findSnippetAttrPairs(
  blocks: readonly JSONContent[],
): Array<{ snippetId: string; revision: number }> {
  const pairs: Array<{ snippetId: string; revision: number }> = [];
  const walk = (nodes: readonly JSONContent[]) => {
    for (const node of nodes) {
      if (
        node.type === "snippetRef" &&
        typeof node.attrs?.snippetId === "string"
      ) {
        const rev =
          typeof node.attrs.revision === "number" &&
          Number.isInteger(node.attrs.revision)
            ? node.attrs.revision
            : 0;
        pairs.push({ snippetId: node.attrs.snippetId, revision: rev });
      }
      if (Array.isArray(node.content)) walk(node.content);
    }
  };
  walk(blocks);
  return pairs;
}

function normalizeSnippetBody(body: unknown): JSONContent[] | undefined {
  if (!body || typeof body !== "object") return undefined;
  const bodyObj = body as Record<string, unknown>;
  if (bodyObj.schema === "kdoc") {
    const converted = kdocToTiptap(bodyObj);
    if (converted.ok) {
      return (converted.value.content ?? []) as JSONContent[];
    }
    if (Array.isArray(bodyObj.content)) {
      return kdocNodesToDiffBlocks(bodyObj.content as readonly KDocNode[]);
    }
  }
  if (Array.isArray(bodyObj.content)) {
    return bodyObj.content as JSONContent[];
  }
  return undefined;
}

export interface ResolveDiffAssetsOptions {
  resourceAdapter?: KdocResourceAdapter | null;
  previewHost?: DiffPreviewHostInput;
  resolveAssets?: (refs: KdocDiffAssetRefs) => Promise<KdocDiffResolvedAssets>;
  locale?: string;
  signal?: AbortSignal;
}

export interface ResolvedDiffAssetsHandle {
  assets: KdocDiffResolvedAssets;
  release: () => void;
}

export async function resolveDiffAssets(
  leftBlocks: readonly JSONContent[],
  rightBlocks: readonly JSONContent[],
  options: ResolveDiffAssetsOptions = {},
): Promise<ResolvedDiffAssetsHandle> {
  const refs = collectKdocDiffAssetRefs(leftBlocks, rightBlocks);
  const imageRefs = refs.imageRefs ?? [];
  const hasRefs =
    refs.imageAssetIds.length > 0 ||
    imageRefs.length > 0 ||
    refs.drawings.length > 0 ||
    refs.attachmentAssetIds.length > 0 ||
    refs.snippets.length > 0 ||
    refs.documentIds.length > 0;

  const hostInstance = unwrapPreviewHost(options.previewHost);
  const adapter =
    options.resourceAdapter ??
    (hostInstance ? createResourceAdapterFromPreviewHost(hostInstance) : null);

  if (!hasRefs || (!adapter && !options.resolveAssets)) {
    return { assets: {}, release: () => {} };
  }

  const cleanups: Array<() => void> = [];
  const release = () => {
    for (const fn of cleanups.splice(0, cleanups.length)) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
  };

  let customAssets: KdocDiffResolvedAssets | undefined;
  if (options.resolveAssets) {
    try {
      customAssets = await options.resolveAssets(refs);
    } catch {
      customAssets = undefined;
    }
  }

  let adapterAssets: KdocDiffResolvedAssets | undefined;
  if (adapter) {
    const effectiveLocale = options.locale ?? hostInstance?.locale ?? "zh-CN";
    const images = new Map<string, KdocDiffResolvedImage>();
    const drawings = new Map<string, KdocDiffResolvedDrawing>();
    const attachments = new Map<string, KdocDiffResolvedAttachment>();
    const snippets = new Map<string, KdocDiffResolvedSnippet>();
    const snippetDiffs = new Map<string, readonly KdocBlockDiff[]>();
    const documents = new Map<string, KdocDiffResolvedDocument>();

    await Promise.all([
      ...imageRefs.map(async (ref) => {
        const key = imageDiffCacheKey(ref);
        if (!key) return;
        try {
          const resolved = await adapter.resolveImage(ref, options.signal);
          if (resolved.release) cleanups.push(resolved.release);
          if (options.signal?.aborted) return;
          if (resolved.status === "ready" && resolved.src) {
            images.set(key, {
              src: resolved.src,
              alt: resolved.altText,
              name: resolved.name,
              status: "ready",
            });
          } else {
            images.set(key, {
              src: "",
              name: resolved.name,
              status: resolved.status,
            });
          }
        } catch {
          // 不可用素材保持 honest placeholder
        }
      }),
      ...refs.drawings.map(async ({ drawingId, version }) => {
        if (!adapter.resolveDrawing) return;
        const key = `${drawingId}:${version}`;
        try {
          const preview = await adapter.resolveDrawing(
            drawingId,
            version,
            options.signal,
          );
          if (!preview?.src) return;
          if (options.signal?.aborted) {
            preview.release?.();
            return;
          }
          if (preview.release) cleanups.push(preview.release);
          drawings.set(key, {
            src: preview.src,
            ...(preview.title ? { title: preview.title } : {}),
          });
        } catch {
          // 不可用画板保持 honest placeholder
        }
      }),
      ...refs.attachmentAssetIds.map(async (assetId) => {
        if (!adapter.resolveAttachment) return;
        try {
          const att = await adapter.resolveAttachment(
            { assetId },
            options.signal,
          );
          if (!att) return;
          if (options.signal?.aborted) {
            att.release?.();
            return;
          }
          if (att.release) cleanups.push(att.release);
          attachments.set(assetId, {
            name: att.name,
            mediaType: att.mediaType,
            byteSize: att.byteSize,
            href: att.href,
          });
        } catch {
          // ignore
        }
      }),
      ...refs.documentIds.map(async (documentId) => {
        if (!adapter.resolveDocumentTitle) return;
        try {
          const doc = await adapter.resolveDocumentTitle(
            documentId,
            effectiveLocale,
          );
          if (doc?.title) {
            documents.set(documentId, { title: doc.title });
          }
        } catch {
          // ignore
        }
      }),
      ...refs.snippets.map(async ({ snippetId, revision }) => {
        if (!adapter.resolveSnippet) return;
        try {
          const [rev, fallbackName] = await Promise.all([
            adapter.resolveSnippet(snippetId, effectiveLocale, revision),
            hostInstance?.snippets?.getSnippetName
              ? Promise.resolve(hostInstance.snippets.getSnippetName(snippetId))
              : Promise.resolve(null),
          ]);
          const resolvedName = rev?.name ?? fallbackName ?? undefined;
          const blocks = normalizeSnippetBody(rev?.body);
          if (resolvedName || blocks) {
            snippets.set(`${snippetId}:${revision}`, {
              name: resolvedName,
              rightBlocks: blocks,
            });
          }
        } catch {
          // ignore
        }
      }),
    ]);

    const leftPairs = findSnippetAttrPairs(leftBlocks);
    const rightPairs = findSnippetAttrPairs(rightBlocks);
    const maxLen = Math.max(leftPairs.length, rightPairs.length);
    for (let i = 0; i < maxLen; i += 1) {
      const lp = leftPairs[i];
      const rp = rightPairs[i];
      if (lp && rp) {
        const lKey = `${lp.snippetId}:${lp.revision}`;
        const rKey = `${rp.snippetId}:${rp.revision}`;
        const lBlocks = snippets.get(lKey)?.rightBlocks ?? [];
        const rBlocks = snippets.get(rKey)?.rightBlocks ?? [];
        if (lBlocks.length > 0 || rBlocks.length > 0) {
          const subDiff = buildKdocDocumentDiff(lBlocks, rBlocks, {
            collapseUnchanged: false,
          });
          snippetDiffs.set(`${lKey}->${rKey}`, subDiff.blocks);
        }
      }
    }

    adapterAssets = {
      images,
      drawings,
      attachments,
      snippets,
      snippetDiffs,
      documents,
    };
  }

  if (options.signal?.aborted) {
    release();
    return { assets: {}, release: () => {} };
  }

  return {
    assets: mergeResolvedAssets(adapterAssets, customAssets),
    release,
  };
}
