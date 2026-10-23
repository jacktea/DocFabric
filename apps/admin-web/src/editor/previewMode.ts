/**
 * P2-T018 read-only draft preview state (pure, node:test friendly).
 *
 * `mode=preview` renders the latest WorkingCopy with editable=false: the
 * editor-only actions (save/submit/autosave indicator) are hidden while the
 * read-only context toolbar stays. The preview is explicitly the *current
 * draft content*, never a publication snapshot (publication preview belongs
 * to Phase 3 build/preview).
 */

/** true only for an exact `mode=preview` hash query; other modes stay intact. */
export function parsePreviewMode(hash: string): boolean {
  const query = hash.split("?")[1] ?? "";
  return new URLSearchParams(query).get("mode") === "preview";
}

/**
 * Hash after exiting the preview: drop the mode param, keep everything else
 * (documentId/locale/demo/context) intact so the editor route remounts as the
 * working editing view.
 */
export function exitPreviewHash(hash: string): string {
  const [path, query] = hash.split("?");
  const params = new URLSearchParams(query ?? "");
  params.delete("mode");
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}
