// P3-T021 renderer mode convergence (ADR-053 §2, spec §4.1).
//
// One Astro application now serves three distinct deployment shapes:
//   - multi-site  : stateless server runtime, the default when a Core URL and
//                   the internal renderer secret are configured;
//   - fixture     : offline AirPLM demo / template tests (also the fallback
//                   when no Core is configured, which keeps the pre-existing
//                   `astro build` + `DOCFABRIC_FIXTURE` workflows working);
//   - export      : explicit single-Site static SSG export (CDN/OSS channel);
//   - private     : legacy P7-T004 single-Site private SSR (Transition only).
//
// Everything here is pure environment parsing so it is unit-testable and can
// be evaluated at build time (astro.config.mjs) and at request time (pages).
import path from "node:path";
import { getRepositoryRoot } from "./loader.ts";

export type RendererMode = "multi-site" | "fixture" | "export" | "private";

/** Contract version this renderer consumes (OpenAPI 0.72.0, P3-T020). */
export const RENDERER_VERSION = "0.72.0";

/** Contract floor for the shared internal secret (Core rejects shorter). */
export const RENDERER_SECRET_MIN_LENGTH = 16;

export const RUNTIME_RESOLVE_TTL_MIN_MS = 2_000;
export const RUNTIME_RESOLVE_TTL_MAX_MS = 5_000;
export const RUNTIME_RESOLVE_TTL_DEFAULT_MS = 3_000;

type Env = NodeJS.ProcessEnv;

function trimmed(env: Env, name: string): string {
  return (env[name] ?? "").trim();
}

/**
 * Resolve the deployment shape once from the environment.
 *
 * Explicit `DOCFABRIC_RENDERER_MODE` always wins. Otherwise a legacy
 * `DOCFABRIC_SITE_ID` keeps the single-Site export/private paths (Transition
 * compatibility for existing regression scripts), a configured Core URL + secret
 * turns the process into the default multi-site runtime, and no Core URL keeps
 * the offline fixture demo.
 */
export function rendererMode(env: Env = process.env): RendererMode {
  const explicit = trimmed(env, "DOCFABRIC_RENDERER_MODE");
  if (explicit) {
    if (
      explicit === "multi-site" ||
      explicit === "fixture" ||
      explicit === "export"
    ) {
      return explicit;
    }
    throw new Error(
      `DOCFABRIC_RENDERER_MODE must be multi-site, fixture or export (got ${JSON.stringify(explicit)})`,
    );
  }
  if (trimmed(env, "DOCFABRIC_SITE_MODE") === "private") return "private";
  if (trimmed(env, "DOCFABRIC_SITE_ID")) return "export";
  if (trimmed(env, "DOCFABRIC_CORE_URL")) return "multi-site";
  return "fixture";
}

/** Multi-site and legacy private SSR both need the Node adapter. */
export function isServerRendererMode(env: Env = process.env): boolean {
  const mode = rendererMode(env);
  return mode === "multi-site" || mode === "private";
}

/** Fixture and SSG export both produce a static directory. */
export function isStaticRendererMode(env: Env = process.env): boolean {
  return !isServerRendererMode(env);
}

export interface MultiSiteRuntimeConfig {
  coreBaseUrl: string;
  rendererSecret: string;
  /** Short-lived (host, path) routing cache TTL; 2–5s per ADR-053. */
  resolveTtlMs: number;
  /** Root of the immutable per-build materialized publication cache. */
  cacheRoot: string;
}

function validateHttpBaseUrl(value: string, name: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute http(s) URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${name} must use http or https`);
  }
  if (url.username || url.password) {
    throw new Error(`${name} must not embed credentials`);
  }
  return value.replace(/\/+$/, "");
}

export function runtimeResolveTtlMs(env: Env = process.env): number {
  const raw = trimmed(env, "DOCFABRIC_RENDERER_RESOLVE_TTL_MS");
  if (!raw) return RUNTIME_RESOLVE_TTL_DEFAULT_MS;
  const value = Number(raw);
  if (!Number.isInteger(value)) {
    throw new Error("DOCFABRIC_RENDERER_RESOLVE_TTL_MS must be an integer");
  }
  return Math.min(
    RUNTIME_RESOLVE_TTL_MAX_MS,
    Math.max(RUNTIME_RESOLVE_TTL_MIN_MS, value),
  );
}

/** `.cache/docfabric-publications` under the app, overridable for tests. */
export function rendererCacheRoot(env: Env = process.env): string {
  const configured = trimmed(env, "DOCFABRIC_RENDERER_CACHE_DIR");
  if (configured) {
    return path.isAbsolute(configured)
      ? configured
      : path.resolve(getRepositoryRoot(), "apps/site-renderer", configured);
  }
  return path.join(
    getRepositoryRoot(),
    "apps/site-renderer",
    ".cache",
    "docfabric-publications",
  );
}

/**
 * Multi-site runtime configuration. The internal secret is mandatory: without
 * it neither `resolve` nor `/_internal/invalidate` can be authenticated.
 */
export function multiSiteConfig(
  env: Env = process.env,
): MultiSiteRuntimeConfig {
  const rawCore = trimmed(env, "DOCFABRIC_CORE_URL");
  if (!rawCore) {
    throw new Error(
      "DOCFABRIC_CORE_URL is required for the multi-site runtime",
    );
  }
  const coreBaseUrl = validateHttpBaseUrl(rawCore, "DOCFABRIC_CORE_URL");
  const rendererSecret = trimmed(env, "DOCFABRIC_RENDERER_SECRET");
  if (rendererSecret.length < RENDERER_SECRET_MIN_LENGTH) {
    throw new Error(
      `DOCFABRIC_RENDERER_SECRET must be at least ${RENDERER_SECRET_MIN_LENGTH} characters for the multi-site runtime`,
    );
  }
  return {
    coreBaseUrl,
    rendererSecret,
    resolveTtlMs: runtimeResolveTtlMs(env),
    cacheRoot: rendererCacheRoot(env),
  };
}

/** Explicit SSG export requires one Site and a Core to read its frozen head. */
export function exportReaderConfig(env: Env = process.env): {
  siteId: string;
  coreBaseUrl: string;
} {
  const siteId = trimmed(env, "DOCFABRIC_SITE_ID");
  const coreBaseUrl = trimmed(env, "DOCFABRIC_CORE_URL");
  if (!siteId || !coreBaseUrl) {
    throw new Error(
      "DOCFABRIC_RENDERER_MODE=export requires DOCFABRIC_SITE_ID and DOCFABRIC_CORE_URL",
    );
  }
  return {
    siteId,
    coreBaseUrl: validateHttpBaseUrl(coreBaseUrl, "DOCFABRIC_CORE_URL"),
  };
}
