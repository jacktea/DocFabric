// Reader-side helpers over one frozen Publication (ADR-055).
//
// Everything here is pure and synchronous: the reader never re-resolves a
// documentRef target, it only selects the entry the Worker already froze.
import type {
  KDocNode as RenderNode,
  KdocRenderContext,
} from "@docfabric/kdoc-renderer";
import type {
  Bindings,
  KDocNode,
  PublicationExcerpt,
  PublicationManifest,
} from "../types";

/**
 * Select the frozen excerpt of one documentRef block. The key is
 * `(sourceBlockId, sourceLocale)`; a historical single-locale manifest may omit
 * `sourceLocale`, which then matches any source document locale.
 */
export function findExcerpt(
  manifest: PublicationManifest,
  sourceLocale: string,
  blockId: string,
): PublicationExcerpt | undefined {
  if (manifest.version !== 2 && manifest.version !== 3) return undefined;
  let unlocated: PublicationExcerpt | undefined;
  for (const excerpt of manifest.excerpts) {
    if (excerpt.sourceBlockId !== blockId) continue;
    if (excerpt.sourceLocale === sourceLocale) return excerpt;
    if (!excerpt.sourceLocale) unlocated = excerpt;
  }
  return unlocated;
}

/**
 * Every block id that this body can actually put into the DOM, including the
 * bodies of expanded snippets. A `#blockId` link whose id is absent degrades to
 * author text instead of becoming a dangling fragment (ADR-055 §2).
 */
export function reachableBlockIds(
  nodes: KDocNode[] | undefined,
  bindings: Bindings,
  manifest: PublicationManifest,
): Set<string> {
  const ids = new Set<string>();
  const expanded = new Set<string>();
  const walk = (list: KDocNode[] | undefined, scope: Bindings): void => {
    for (const node of list ?? []) {
      if (node.id) ids.add(node.id);
      if (node.type === "snippetRef" && node.id) {
        const binding = scope.snippets.find((b) => b.blockId === node.id);
        if (binding) {
          const key = `${binding.snippetId}/${binding.revision}/${binding.locale}`;
          if (!expanded.has(key)) {
            expanded.add(key);
            const snippet = manifest.snippets.find(
              (s) =>
                s.snippetId === binding.snippetId &&
                s.revision === binding.revision &&
                s.locale === binding.locale,
            );
            if (snippet) walk(snippet.body.content, snippet.bindings);
          }
        }
      }
      if (node.content?.length) walk(node.content, scope);
    }
  };
  walk(nodes, bindings);
  return ids;
}

/** Lightweight pure snippet resolution context for extracting KDoc summaries. */
export function snippetSummaryContext(
  manifest: PublicationManifest,
  bindings: Bindings,
): KdocRenderContext {
  return {
    resolveSnippet(blockId) {
      const binding = bindings.snippets.find((b) => b.blockId === blockId);
      if (!binding) return null;
      const snippet = manifest.snippets.find(
        (s) =>
          s.snippetId === binding.snippetId &&
          s.revision === binding.revision &&
          s.locale === binding.locale,
      );
      if (!snippet) return null;
      return {
        content: snippet.body.content as RenderNode[],
        context: snippetSummaryContext(manifest, snippet.bindings),
      };
    },
  };
}
