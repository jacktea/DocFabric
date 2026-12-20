/**
 * P2-T163 integration guard: shell-initiated hash navigation (sidebar, palette,
 * top-level route switches) must give the mounted editor a chance to veto the
 * change while it has unsaved input. The editor keeps the approved
 * "离开当前编辑页面？" dialog and the shell only commits the hash when no
 * listener cancels the request.
 */
export const NAVIGATION_REQUEST_EVENT = "docfabric:request-navigation";

export interface NavigationRequestDetail {
  hash: string;
}

/** Ensure a non-empty hash target always carries a leading "#". */
export function normalizeHash(hash: string): string {
  if (!hash) return "";
  return hash.startsWith("#") ? hash : `#${hash}`;
}

/** Dispatch a cancellable navigation request, then commit the hash if allowed. */
export function navigateHashWithGuard(hash: string): void {
  const normalized = normalizeHash(hash);
  if (!normalized || normalized === window.location.hash) return;
  const request = new CustomEvent<NavigationRequestDetail>(
    NAVIGATION_REQUEST_EVENT,
    { detail: { hash: normalized }, cancelable: true },
  );
  window.dispatchEvent(request);
  if (!request.defaultPrevented) window.location.hash = normalized;
}
