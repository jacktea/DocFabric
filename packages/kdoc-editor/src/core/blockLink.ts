/**
 * P2-T021 block links — stable-block-id deep links into the editor.
 *
 * Shape (recorded in docs/issues/evidence/P2-T021.md):
 *   #/project/{projectId}/documents?documentId=..&locale=..&blockId=..
 * `demo=editor` is appended only when the link is copied from a fixture
 * session (the P2-T018 precedent: the demo switch never leaks into real mode).
 * Coexistence with `mode=preview`: the two parameters are independent — a
 * block link opened on a preview locates and highlights the block read-only
 * (highlight is a temporary DOM class, never persisted into the KDoc).
 */

export function buildBlockLink(input: {
  projectId: string;
  documentId: string;
  locale: string;
  blockId?: string;
  demo?: boolean;
}): string {
  const query = new URLSearchParams({
    documentId: input.documentId,
    locale: input.locale,
  });
  if (input.blockId) query.set("blockId", input.blockId);
  if (input.demo) query.set("demo", "editor");
  return `#/project/${encodeURIComponent(input.projectId)}/documents?${query.toString()}`;
}

/** Block id of a location hash's `blockId` param, or null when absent/empty. */
export function parseBlockId(hash: string): string | null {
  const value = new URLSearchParams(hash.split("?")[1] ?? "").get("blockId");
  return value ? value : null;
}

/**
 * P8-T008: inline target context for a governance deep link. The dashboard's
 * 「定位」 button appends `referenceType`/`targetId` (and `anchor` for
 * document references) next to `blockId`; the editor resolves them into an
 * inline decoration on the exact text range / inline node that carries the
 * reference. Only the two types with an inline editor surface are recognized
 * — every other value (or missing targetId) yields null and the locate flow
 * falls back to the plain block highlight.
 */
export type InlineHighlightReferenceType = "block_link" | "document_reference";

export interface InlineHighlightTarget {
  referenceType: InlineHighlightReferenceType;
  /** block_link: the `#href` target block id; document_reference: document id. */
  targetId: string;
  /** document_reference only: documentRef anchor block id when set. */
  anchor: string | null;
}

export function parseInlineHighlightTarget(
  hash: string,
): InlineHighlightTarget | null {
  const params = new URLSearchParams(hash.split("?")[1] ?? "");
  const referenceType = params.get("referenceType");
  const targetId = params.get("targetId");
  if (!targetId) return null;
  if (referenceType === "block_link") {
    return { referenceType, targetId, anchor: null };
  }
  if (referenceType === "document_reference") {
    const anchor = params.get("anchor");
    return { referenceType, targetId, anchor: anchor ? anchor : null };
  }
  return null;
}
