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
