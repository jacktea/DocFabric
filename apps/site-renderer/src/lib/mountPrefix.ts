// P3-T021 mount prefix helpers (ADR-053 §3, spec §4.4). Kept free of Node
// built-ins so the browser search script can import the same join rule without
// pulling the server loader graph (node:crypto) into the client bundle.
//
// Every internal link is assembled through `withMountPrefix` so one runtime can
// serve a Site below any managed entrypoint prefix (`/s/<slug>`, `/docs`, ...).
// Paths inside a Publication Manifest always stay relative to the Site root.

/** Entrypoint base path contract (same pattern as Core `site_entrypoints`). */
const MOUNT_PREFIX_PATTERN = /^(|\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*)$/;

/** Normalize a configured/registered mount prefix; "/" and "" mean the root. */
export function normalizeMountPrefix(value: string | null | undefined): string {
  const raw = (value ?? "").trim();
  if (raw === "" || raw === "/") return "";
  const trimmed = raw.replace(/\/+$/, "");
  if (trimmed === "" || !MOUNT_PREFIX_PATTERN.test(trimmed)) {
    throw new Error(`invalid mount prefix: ${JSON.stringify(value)}`);
  }
  return trimmed;
}

/** Join a mount prefix with a Site-internal path, preserving `#`/`?` suffixes. */
export function withMountPrefix(
  mountPrefix: string,
  innerPath: string,
): string {
  const prefix = normalizeMountPrefix(mountPrefix);
  if (!prefix) return innerPath;
  const suffixIndex = innerPath.search(/[?#]/);
  const pathPart =
    suffixIndex === -1 ? innerPath : innerPath.slice(0, suffixIndex);
  const suffix = suffixIndex === -1 ? "" : innerPath.slice(suffixIndex);
  if (pathPart === "" || pathPart === "/") return `${prefix}${suffix}`;
  const normalized = pathPart.startsWith("/") ? pathPart : `/${pathPart}`;
  return `${prefix}${normalized}${suffix}`;
}

/**
 * Strip the mount prefix from a request pathname.
 * Returns "/" for the prefix itself and null when the path is outside it.
 */
export function stripMountPrefix(
  mountPrefix: string,
  pathname: string,
): string | null {
  const prefix = normalizeMountPrefix(mountPrefix);
  if (!prefix) return pathname;
  if (pathname === prefix) return "/";
  if (pathname.startsWith(`${prefix}/`)) return pathname.slice(prefix.length);
  return null;
}

/** Asset base URL ending in "/" (`/`, `/s/x/`, `/s/x/publication/`). */
export function mountAssetPrefix(
  mountPrefix: string,
  innerPrefix: string = "/",
): string {
  const prefix = normalizeMountPrefix(mountPrefix);
  const inner = innerPrefix.startsWith("/") ? innerPrefix : `/${innerPrefix}`;
  return `${prefix}${inner}`;
}
