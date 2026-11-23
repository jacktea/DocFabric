/**
 * Project sidebar badge refresh signal.
 *
 * The shell loads every badge from a real/fixture list read. Identity-level
 * mutations (create/duplicate/archive/delete) happen inside feature views that
 * own their own service instances, so they notify the shell here instead of
 * remounting it. Keys limit the refresh to the affected counters; an absent
 * key list means "refresh everything".
 */
export const NAV_COUNTS_CHANGED_EVENT = "docfabric:nav-counts-changed";

export type NavCountKey =
  | "documents"
  | "faq"
  | "members"
  | "spaces"
  | "sites"
  | "snippets"
  | "assets"
  | "api";

export interface NavCountsChangedDetail {
  keys?: NavCountKey[];
}

export function notifyNavCountsChanged(...keys: NavCountKey[]): void {
  window.dispatchEvent(
    new CustomEvent<NavCountsChangedDetail>(NAV_COUNTS_CHANGED_EVENT, {
      detail: { keys },
    }),
  );
}
