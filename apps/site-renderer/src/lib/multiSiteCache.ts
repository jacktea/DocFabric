// P3-T021 multi-site runtime core (ADR-053 §2–§4, spec §4.2–§4.4).
//
// Two independent pieces live here:
//   1. a short-lived (host, path) → entrypoint resolution cache backed by the
//      internal Core `GET /api/v1/internal/runtime/resolve` contract, and
//   2. an immutable per-build materialization cache for Public Sites keyed by
//      (siteId, activePublicationId, activeBuildId), with single-flight
//      concurrency merging and a full SHA-256 verification chain.
//
// Nothing in this module talks to PostgreSQL, object storage or the search engine, and nothing
// here caches restricted content: restricted Sites stay on the live
// per-request credential path in `private.ts`/`middleware.ts`.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  PublicationApi,
  PublicationFaq,
  PublicationManifest,
  RuntimeRedirectDirective,
  RuntimeSiteDistribution,
  ThemeTokens,
} from "../types";
import type { ReaderSource } from "./loader.ts";
import { publicationManifestProblem } from "./loader.ts";
import { getRendererMetrics } from "./metrics.ts";
import {
  buildResourceSecurityHeaders,
  lookupManifestResourceMeta,
  parseSingleByteRangeHeader,
} from "./fileResources.ts";
import { clearManifestIndexes } from "./manifestIndex.ts";
import { mountAssetPrefix, normalizeMountPrefix } from "./routes.ts";
import { RENDERER_VERSION, type RendererMode } from "./runtime.ts";

export type { RuntimeRedirectDirective, RuntimeSiteDistribution };

type CacheInvalidator = (scope: { siteId?: string; buildId?: string }) => void;

const cacheInvalidators = new Set<CacheInvalidator>();

/** Register a module-level derived cache invalidator for `/_internal/invalidate`. */
export function registerCacheInvalidator(fn: CacheInvalidator): void {
  cacheInvalidators.add(fn);
}

export const DEFAULT_SITE_DISTRIBUTION: RuntimeSiteDistribution = {
  robotsDisallowAll: false,
  robotsExtraRules: "",
  llmsTxtEnabled: true,
  llmsFullTxtEnabled: true,
  llmsFullMaxBytes: 2_097_152,
  markdownEndpointsEnabled: true,
  mcpEnabled: true,
};

/** Internal runtime resolution contract (OpenAPI 0.97.0, backward-compatible with 0.85.0/0.96.0). */
export interface RuntimeEntrypoint {
  entrypointId: string;
  siteId: string;
  organizationId: string;
  mountPrefix: string;
  servingState: string;
  accessMode: "public" | "restricted";
  activePublicationId: string | null;
  activeBuildId: string | null;
  canonicalBaseUrl: string;
  readerQaEnabled: boolean;
  distribution?: RuntimeSiteDistribution;
  redirect?: RuntimeRedirectDirective | null;
}

export function effectiveSiteDistribution(
  distribution?: Partial<RuntimeSiteDistribution> | null,
): RuntimeSiteDistribution {
  if (!distribution || typeof distribution !== "object") {
    return { ...DEFAULT_SITE_DISTRIBUTION };
  }
  const rawMax = distribution.llmsFullMaxBytes;
  const llmsFullMaxBytes =
    typeof rawMax === "number" &&
    Number.isInteger(rawMax) &&
    rawMax >= 65_536 &&
    rawMax <= 10_485_760
      ? rawMax
      : DEFAULT_SITE_DISTRIBUTION.llmsFullMaxBytes;
  return {
    robotsDisallowAll: distribution.robotsDisallowAll === true,
    robotsExtraRules:
      typeof distribution.robotsExtraRules === "string"
        ? distribution.robotsExtraRules.slice(0, 4000)
        : "",
    llmsTxtEnabled: distribution.llmsTxtEnabled !== false,
    llmsFullTxtEnabled: distribution.llmsFullTxtEnabled !== false,
    llmsFullMaxBytes,
    markdownEndpointsEnabled: distribution.markdownEndpointsEnabled !== false,
    mcpEnabled: distribution.mcpEnabled !== false,
  };
}

export type RuntimeResolution =
  { available: true; entrypoint: RuntimeEntrypoint } | { available: false };

export interface RuntimeResolverOptions {
  coreBaseUrl: string;
  rendererSecret: string;
  ttlMs: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  requestTimeoutMs?: number;
  maxEntries?: number;
  maxNegativeEntries?: number;
}

/** Normalize and validate the Host header the same way Core does. */
export function normalizeRequestHost(
  value: string | null | undefined,
): string | null {
  const host = (value ?? "").trim().toLowerCase();
  if (host.length === 0 || host.length > 255) return null;
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/.test(host)) return null;
  if (host.includes("..")) return null;
  return host;
}

/**
 * Decode a request pathname for the internal resolve call. Core rejects raw
 * percent escapes, traversal segments and control characters, so undecodable
 * or unsafe paths fail closed with the generic 404.
 */
export function decodeResolvePath(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURI(pathname);
  } catch {
    return null;
  }
  if (!decoded.startsWith("/") || decoded.length > 1024) return null;
  if (/[%?#\\]/.test(decoded)) return null;
  for (const char of decoded) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f) return null;
  }
  for (const segment of decoded.split("/")) {
    if (segment === "." || segment === "..") return null;
  }
  return decoded;
}

function parseRedirectDirective(raw: unknown): RuntimeRedirectDirective | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const code = record.statusCode;
  if (code !== 301 && code !== 302 && code !== 307 && code !== 308) {
    return null;
  }
  const location = record.location;
  if (
    typeof location !== "string" ||
    location.length === 0 ||
    location.length > 2048 ||
    /[\r\n\0]/.test(location)
  ) {
    return null;
  }
  const isRelative = location.startsWith("/") && !location.startsWith("//");
  const isHttp = /^https?:\/\/[^\s<>"\\]+$/i.test(location);
  if (!isRelative && !isHttp) {
    return null;
  }
  return { statusCode: code, location };
}

function parseResolution(payload: unknown): RuntimeResolution {
  if (!payload || typeof payload !== "object") return { available: false };
  const record = payload as Record<string, unknown>;
  if (record.matched !== true) return { available: false };
  const accessMode = record.accessMode;
  if (accessMode !== "public" && accessMode !== "restricted") {
    return { available: false };
  }
  for (const key of [
    "entrypointId",
    "siteId",
    "organizationId",
    "servingState",
    "canonicalBaseUrl",
  ] as const) {
    if (typeof record[key] !== "string" || record[key] === "") {
      return { available: false };
    }
  }
  if (typeof record.mountPrefix !== "string") return { available: false };
  let mountPrefix: string;
  try {
    mountPrefix = normalizeMountPrefix(record.mountPrefix as string);
  } catch {
    return { available: false };
  }
  const idOrNull = (value: unknown): string | null | undefined => {
    if (value === null) return null;
    if (typeof value === "string" && value.length > 0) return value;
    return undefined;
  };
  const activePublicationId = idOrNull(record.activePublicationId);
  const activeBuildId = idOrNull(record.activeBuildId);
  if (activePublicationId === undefined || activeBuildId === undefined) {
    return { available: false };
  }
  const distribution = effectiveSiteDistribution(
    record.distribution as Partial<RuntimeSiteDistribution> | null | undefined,
  );
  const redirect = parseRedirectDirective(record.redirect);
  return {
    available: true,
    entrypoint: {
      entrypointId: record.entrypointId as string,
      siteId: record.siteId as string,
      organizationId: record.organizationId as string,
      mountPrefix,
      servingState: record.servingState as string,
      accessMode,
      activePublicationId,
      activeBuildId,
      canonicalBaseUrl: record.canonicalBaseUrl as string,
      readerQaEnabled: record.readerQaEnabled === true,
      distribution,
      redirect,
    },
  };
}

/** Only a serving Site with an exact active head can be rendered. */
export function serveableEntrypoint(
  resolution: RuntimeResolution,
): RuntimeEntrypoint | null {
  if (!resolution.available) return null;
  const entrypoint = resolution.entrypoint;
  if (entrypoint.servingState !== "serving") return null;
  if (!entrypoint.activePublicationId || !entrypoint.activeBuildId) return null;
  return entrypoint;
}

/**
 * 2–5s routing cache. Positive and negative answers share the same short TTL;
 * `/_internal/invalidate` from Core evicts a Site (or build) immediately.
 */
export class RuntimeResolver {
  private readonly coreBaseUrl: string;
  private readonly rendererSecret: string;
  private readonly ttlMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly requestTimeoutMs: number;
  private readonly maxEntries: number;
  private readonly maxNegativeEntries: number;
  private readonly positiveEntries = new Map<
    string,
    { expiresAt: number; value: RuntimeResolution }
  >();
  private readonly negativeEntries = new Map<
    string,
    { expiresAt: number; value: RuntimeResolution }
  >();
  private resolveWrites = 0;

  constructor(options: RuntimeResolverOptions) {
    this.coreBaseUrl = options.coreBaseUrl.replace(/\/+$/, "");
    this.rendererSecret = options.rendererSecret;
    this.ttlMs = options.ttlMs;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.requestTimeoutMs = options.requestTimeoutMs ?? 3_000;
    this.maxEntries = Math.max(1, options.maxEntries ?? 2048);
    this.maxNegativeEntries = Math.max(1, options.maxNegativeEntries ?? 512);
  }

  private getLru(
    map: Map<string, { expiresAt: number; value: RuntimeResolution }>,
    key: string,
    nowMs: number,
  ): RuntimeResolution | undefined {
    const entry = map.get(key);
    if (!entry) return undefined;
    map.delete(key);
    if (entry.expiresAt <= nowMs) return undefined;
    map.set(key, entry);
    return entry.value;
  }

  private pruneExpired(
    map: Map<string, { expiresAt: number; value: RuntimeResolution }>,
    nowMs: number,
  ): void {
    for (const [key, entry] of map) {
      if (entry.expiresAt <= nowMs) map.delete(key);
    }
  }

  private putLru(
    map: Map<string, { expiresAt: number; value: RuntimeResolution }>,
    maxSize: number,
    key: string,
    value: RuntimeResolution,
    nowMs: number,
  ): void {
    map.delete(key);
    if (map.size >= maxSize) {
      this.pruneExpired(map, nowMs);
      while (map.size >= maxSize) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
    }
    map.set(key, { expiresAt: nowMs + this.ttlMs, value });
  }

  async resolve(host: string, requestPath: string): Promise<RuntimeResolution> {
    const metrics = getRendererMetrics();
    const key = `${host}\u0000${requestPath}`;
    const nowMs = this.now();
    const hadPositive = this.positiveEntries.has(key);
    const cachedPos = this.getLru(this.positiveEntries, key, nowMs);
    if (cachedPos) {
      metrics.recordResolverCache("hit");
      return cachedPos;
    }
    const hadNegative = this.negativeEntries.has(key);
    const cachedNeg = this.getLru(this.negativeEntries, key, nowMs);
    if (cachedNeg) {
      metrics.recordResolverCache("hit");
      return cachedNeg;
    }
    metrics.recordResolverCache(hadPositive || hadNegative ? "stale" : "miss");

    let value: RuntimeResolution = { available: false };
    try {
      const url = new URL(`${this.coreBaseUrl}/internal/runtime/resolve`);
      url.searchParams.set("host", host);
      url.searchParams.set("path", requestPath);
      const response = await this.fetchImpl(url, {
        headers: {
          accept: "application/json",
          "x-docfabric-renderer-token": this.rendererSecret,
        },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
      if (response.status >= 500) {
        metrics.recordCoreProxyError("resolve");
      }
      if (response.status === 200) {
        value = parseResolution(await response.json());
      }
    } catch {
      // Fail closed: an unreachable/invalid Core never leaks a Site or serves
      // stale routing. The request answers the same generic 404.
      metrics.recordResolverCache("error");
      metrics.recordCoreProxyError("resolve");
      value = { available: false };
    }
    const storeNow = this.now();
    this.resolveWrites += 1;
    if (this.resolveWrites % 128 === 0) {
      this.pruneExpired(this.positiveEntries, storeNow);
      this.pruneExpired(this.negativeEntries, storeNow);
    }
    if (value.available) {
      this.negativeEntries.delete(key);
      this.putLru(this.positiveEntries, this.maxEntries, key, value, storeNow);
    } else {
      this.positiveEntries.delete(key);
      this.putLru(
        this.negativeEntries,
        this.maxNegativeEntries,
        key,
        value,
        storeNow,
      );
    }
    return value;
  }

  /** Evict routing entries (including negative cache) for one Site and/or build id. */
  invalidate(options: { siteId?: string; buildId?: string }): number {
    let removed = 0;
    for (const [key, entry] of this.positiveEntries) {
      if (!entry.value.available) continue;
      const entrypoint = entry.value.entrypoint;
      const siteMatch = Boolean(
        options.siteId && entrypoint.siteId === options.siteId,
      );
      const buildMatch = Boolean(
        options.buildId && entrypoint.activeBuildId === options.buildId,
      );
      if (siteMatch || buildMatch) {
        this.positiveEntries.delete(key);
        removed += 1;
      }
    }
    if (options.siteId || options.buildId) {
      removed += this.negativeEntries.size;
      this.negativeEntries.clear();
    }
    return removed;
  }

  clear(): void {
    this.positiveEntries.clear();
    this.negativeEntries.clear();
  }

  get size(): number {
    return this.positiveEntries.size + this.negativeEntries.size;
  }
}

// ---------------------------------------------------------------------------
// Immutable Public publication materialization.

export class PublicationMaterializationError extends Error {
  readonly status = 503;

  constructor(message: string) {
    super(message);
  }
}

export interface MaterializedResource {
  sha256: string;
  mediaType: string;
}

export interface MaterializedPublication {
  siteId: string;
  publicationId: string;
  buildId: string;
  manifest: PublicationManifest;
  effectiveTheme: ThemeTokens;
  /** Verified payload bytes keyed by manifest resource path. */
  payloads: Map<string, Buffer>;
  /** All digest-verified resource metadata (assets, FAQ and API payloads). */
  resources: Map<string, MaterializedResource>;
  /** Immutable cache directory holding the build's exact verified bytes. */
  directory: string;
}

interface PublicationEnvelope {
  siteId: string;
  publicationId: string;
  buildId: string;
  manifest: PublicationManifest;
  effectiveTheme: ThemeTokens;
}

interface PinnedResource {
  path: string;
  sha256: string;
  mediaType: string;
}

interface VerifiedMarker {
  siteId: string;
  publicationId: string;
  buildId: string;
  verifiedAt: string;
  resources: Array<{ path: string; sha256: string; mediaType: string }>;
}

const RESOURCE_PATH_PATTERN =
  /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*\.[A-Za-z0-9]+$/;
const BUILD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const RESOURCE_FETCH_CONCURRENCY = 6;
const RESOURCE_READ_CONCURRENCY = 8;

function isLegacyJsonResourceResponse(response: Response): boolean {
  if (response.headers.has("x-docfabric-sha256")) {
    return false;
  }
  const mediaType =
    response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ??
    "";
  return (
    mediaType === "" ||
    mediaType === "application/json" ||
    mediaType === "text/json" ||
    mediaType === "text/plain" ||
    mediaType.endsWith("+json")
  );
}

async function hashFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", () => resolve(hash.digest("hex")));
  });
}

/** Bounded concurrency pool that preserves input order. */
async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await task(items[index], index);
    }
  };
  const workers = Math.min(Math.max(1, limit), items.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}
const THEME_KEYS = [
  "brandPrimary",
  "pageBackground",
  "bodyText",
  "bodyLink",
  "sidebarBackground",
  "mutedText",
  "borderDivider",
  "containerBackground",
] as const;

function safeResourcePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.length > 512 || !RESOURCE_PATH_PATTERN.test(value)) return null;
  if (value.includes("..")) return null;
  return value;
}

export function isValidResourcePath(value: unknown): value is string {
  return safeResourcePath(value) !== null;
}

export function isValidBuildId(value: string): boolean {
  return BUILD_ID_PATTERN.test(value);
}

function assertPublicEnvelope(
  siteId: string,
  publicationId: string,
  buildId: string,
  envelope: PublicationEnvelope,
): void {
  const fail = (message: string): never => {
    throw new PublicationMaterializationError(
      `Public publication rejected: ${message}`,
    );
  };
  if (!envelope || typeof envelope !== "object") fail("missing envelope");
  if (envelope.siteId !== siteId) fail("site mismatch");
  if (envelope.publicationId !== publicationId) fail("publication id mismatch");
  if (envelope.buildId !== buildId) fail("build id mismatch");
  const manifest = envelope.manifest;
  const problem = publicationManifestProblem(manifest);
  if (problem) fail(problem);
  if (manifest.publicationId !== publicationId) fail("manifest publication id");
  if (manifest.site?.siteId !== siteId) fail("manifest site mismatch");
  if (manifest.site?.access?.mode !== "public")
    fail("access mode is not public");
  const theme = envelope.effectiveTheme;
  if (!theme || typeof theme !== "object") fail("missing effective theme");
  for (const key of THEME_KEYS) {
    if (typeof theme[key] !== "string" || theme[key] === "") {
      fail(`effective theme is missing ${key}`);
    }
  }
}

export function pinnedResources(
  manifest: PublicationManifest,
): PinnedResource[] {
  const pinned = new Map<string, PinnedResource>();
  const add = (
    candidate: { path: string; sha256: string; mediaType: string } | undefined,
  ): void => {
    if (!candidate) {
      throw new PublicationMaterializationError(
        "Publication pin is missing a resource reference",
      );
    }
    const safePath = safeResourcePath(candidate.path);
    if (!safePath || !/^[a-f0-9]{64}$/.test(candidate.sha256)) {
      throw new PublicationMaterializationError(
        "Publication pin has an unsafe resource path or digest",
      );
    }
    const existing = pinned.get(safePath);
    if (existing && existing.sha256 !== candidate.sha256) {
      throw new PublicationMaterializationError(
        "Publication reuses one resource path with different digests",
      );
    }
    pinned.set(safePath, {
      path: safePath,
      sha256: candidate.sha256,
      mediaType:
        typeof candidate.mediaType === "string" && candidate.mediaType !== ""
          ? candidate.mediaType
          : "application/octet-stream",
    });
  };
  for (const asset of manifest.assets) add(asset?.resource);
  if (manifest.version === 3) {
    if (Array.isArray(manifest.drawings)) {
      for (const drawing of manifest.drawings) add(drawing?.resource);
    }
    if (Array.isArray(manifest.files)) {
      for (const file of manifest.files) add(file?.resource);
    }
    if (Array.isArray(manifest.boards)) {
      for (const board of manifest.boards) {
        add(board?.svg);
        if (board?.png) add(board.png);
      }
    }
  }
  for (const faq of manifest.faqs as PublicationFaq[]) add(faq?.payload);
  for (const api of manifest.apis as PublicationApi[]) add(api?.payload);
  return [...pinned.values()];
}

export interface PublicationMaterializerOptions {
  coreBaseUrl: string;
  cacheRoot: string;
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
  maxMemoryBuilds?: number;
  maxDiskBuilds?: number;
}

export class PublicationMaterializer {
  private readonly coreBaseUrl: string;
  private readonly cacheRoot: string;
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;
  private readonly maxMemoryBuilds: number;
  private readonly maxDiskBuilds: number;
  private readonly inflight = new Map<
    string,
    Promise<MaterializedPublication>
  >();
  private readonly memory = new Map<string, MaterializedPublication>();
  private gcRunning: Promise<number> | null = null;

  constructor(options: PublicationMaterializerOptions) {
    this.coreBaseUrl = options.coreBaseUrl.replace(/\/+$/, "");
    this.cacheRoot = options.cacheRoot;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
    this.maxMemoryBuilds = Math.max(1, options.maxMemoryBuilds ?? 8);
    this.maxDiskBuilds = Math.max(1, options.maxDiskBuilds ?? 16);
  }

  private rememberMemory(
    buildId: string,
    publication: MaterializedPublication,
  ): void {
    this.memory.delete(buildId);
    while (this.memory.size >= this.maxMemoryBuilds) {
      const oldest = this.memory.keys().next().value;
      if (oldest === undefined) break;
      this.memory.delete(oldest);
    }
    this.memory.set(buildId, publication);
  }

  get memorySize(): number {
    return this.memory.size;
  }

  evict(buildId: string): void {
    this.memory.delete(buildId);
  }

  gcDisk(activeBuildId?: string): Promise<number> {
    if (this.gcRunning) return this.gcRunning;
    this.gcRunning = this.runGcDisk(activeBuildId).finally(() => {
      this.gcRunning = null;
    });
    return this.gcRunning;
  }

  private async runGcDisk(activeBuildId?: string): Promise<number> {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(this.cacheRoot, {
        withFileTypes: true,
      });
    } catch {
      return 0;
    }
    const now = Date.now();
    const staleTmpMs = 5 * 60_000;
    const pinnedBuilds = new Set<string>([
      ...this.memory.keys(),
      ...this.inflight.keys(),
    ]);
    if (activeBuildId) pinnedBuilds.add(activeBuildId);
    const builds: Array<{ name: string; fullPath: string; mtimeMs: number }> =
      [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const fullPath = path.join(this.cacheRoot, entry.name);
      if (entry.name.startsWith(".tmp-")) {
        try {
          const stat = await fs.promises.stat(fullPath);
          if (now - stat.mtimeMs > staleTmpMs) {
            await fs.promises.rm(fullPath, { recursive: true, force: true });
          }
        } catch {
          // Ignore concurrent removals.
        }
        continue;
      }
      if (!BUILD_ID_PATTERN.test(entry.name)) continue;
      try {
        const stat = await fs.promises.stat(fullPath);
        builds.push({ name: entry.name, fullPath, mtimeMs: stat.mtimeMs });
      } catch {
        // Ignore concurrent removals.
      }
    }
    if (builds.length <= this.maxDiskBuilds) return 0;
    builds.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let removed = 0;
    for (let i = this.maxDiskBuilds; i < builds.length; i += 1) {
      const candidate = builds[i];
      if (!candidate || pinnedBuilds.has(candidate.name)) continue;
      try {
        await fs.promises.rm(candidate.fullPath, {
          recursive: true,
          force: true,
        });
        removed += 1;
      } catch {
        // Best-effort async GC.
      }
    }
    return removed;
  }

  directoryFor(buildId: string): string {
    return path.join(this.cacheRoot, buildId);
  }

  /**
   * Load (or materialize) the exact active head. Concurrent cold requests for
   * the same (siteId, publicationId, buildId) share one materialization.
   */
  async load(
    siteId: string,
    publicationId: string,
    buildId: string,
  ): Promise<MaterializedPublication> {
    const metrics = getRendererMetrics();
    const started = process.hrtime.bigint();
    const elapsedSeconds = (): number =>
      Number(process.hrtime.bigint() - started) / 1_000_000_000;
    const memory = this.memory.get(buildId);
    if (
      memory &&
      memory.siteId === siteId &&
      memory.publicationId === publicationId
    ) {
      metrics.recordMaterializerCache("hit");
      metrics.observeMaterializerDuration(elapsedSeconds());
      this.rememberMemory(buildId, memory);
      return memory;
    }
    metrics.recordMaterializerCache("miss");
    const key = `${siteId}\u0000${publicationId}\u0000${buildId}`;
    let flight = this.inflight.get(key);
    if (!flight) {
      flight = this.loadUncached(siteId, publicationId, buildId).finally(() =>
        this.inflight.delete(key),
      );
      this.inflight.set(key, flight);
    }
    try {
      const loaded = await flight;
      metrics.observeMaterializerDuration(elapsedSeconds());
      return loaded;
    } catch (error) {
      metrics.recordMaterializerCache("error");
      metrics.observeMaterializerDuration(elapsedSeconds());
      throw error;
    }
  }

  private async loadUncached(
    siteId: string,
    publicationId: string,
    buildId: string,
  ): Promise<MaterializedPublication> {
    const verified = await this.readVerifiedBuild(siteId, buildId);
    if (verified && verified.publicationId === publicationId) {
      this.rememberMemory(buildId, verified);
      return verified;
    }
    const materialized = await this.materializeFromCore(
      siteId,
      publicationId,
      buildId,
    );
    this.rememberMemory(buildId, materialized);
    return materialized;
  }

  /**
   * Serve an older build's immutable bytes for a known Site without asking
   * Core for its (now possibly different) active head. Unknown builds answer
   * null so the caller can return the generic 404.
   */
  async loadVerifiedBuild(
    siteId: string,
    buildId: string,
  ): Promise<MaterializedPublication | null> {
    const memory = this.memory.get(buildId);
    if (memory && memory.siteId === siteId) {
      this.rememberMemory(buildId, memory);
      return memory;
    }
    const verified = await this.readVerifiedBuild(siteId, buildId);
    if (verified) this.rememberMemory(buildId, verified);
    return verified;
  }

  /** In-memory resource metadata only; never touches the disk. */
  peekResource(
    siteId: string,
    buildId: string,
    resourcePath: string,
  ): MaterializedResource | null {
    const memory = this.memory.get(buildId);
    if (!memory || memory.siteId !== siteId) return null;
    return memory.resources.get(resourcePath) ?? null;
  }

  /** Drop in-process state for one build; the immutable bytes stay on disk. */
  invalidateBuild(buildId: string): void {
    this.memory.delete(buildId);
  }

  clear(): void {
    this.memory.clear();
  }

  private async readVerifiedBuild(
    siteId: string,
    buildId: string,
  ): Promise<MaterializedPublication | null> {
    if (!BUILD_ID_PATTERN.test(buildId)) return null;
    const directory = this.directoryFor(buildId);
    const markerPath = path.join(directory, ".verified");
    const envelopePath = path.join(directory, "envelope.json");
    try {
      await fs.promises.access(markerPath);
      await fs.promises.access(envelopePath);
    } catch {
      return null;
    }
    try {
      const marker = JSON.parse(
        await fs.promises.readFile(markerPath, "utf8"),
      ) as VerifiedMarker;
      if (
        marker.siteId !== siteId ||
        marker.buildId !== buildId ||
        typeof marker.publicationId !== "string" ||
        !Array.isArray(marker.resources)
      ) {
        throw new Error("cache marker does not belong to this Site/build");
      }
      const envelope = JSON.parse(
        await fs.promises.readFile(envelopePath, "utf8"),
      ) as PublicationEnvelope;
      assertPublicEnvelope(siteId, marker.publicationId, buildId, envelope);
      const resources = new Map<string, MaterializedResource>();
      const payloads = new Map<string, Buffer>();
      const pinned = pinnedResources(envelope.manifest);
      const byPath = new Map(pinned.map((entry) => [entry.path, entry]));
      const entries = marker.resources.map((entry) => {
        const safePath =
          typeof entry?.path === "string" && entry.path.includes("..")
            ? null
            : safeResourcePath(entry?.path);
        if (!safePath || typeof entry.sha256 !== "string") {
          throw new Error("cache marker has an unsafe resource entry");
        }
        const pinnedResource = byPath.get(safePath);
        if (!pinnedResource || pinnedResource.sha256 !== entry.sha256) {
          throw new Error("cache marker does not match the frozen manifest");
        }
        return {
          safePath,
          sha256: entry.sha256,
          mediaType: entry.mediaType,
        };
      });
      // I/O is bounded-concurrent; each resource is still digest-verified
      // independently before it can enter the immutable in-memory head.
      await mapConcurrent(entries, RESOURCE_READ_CONCURRENCY, async (entry) => {
        const filePath = path.join(directory, entry.safePath);
        let actual: string;
        if (entry.safePath.endsWith(".json")) {
          const bytes = await fs.promises.readFile(filePath);
          actual = crypto.createHash("sha256").update(bytes).digest("hex");
          if (actual === entry.sha256) {
            payloads.set(entry.safePath, bytes);
          }
        } else {
          actual = await hashFileSha256(filePath);
        }
        if (actual !== entry.sha256) {
          throw new Error(
            `cached resource digest mismatch for ${entry.safePath}`,
          );
        }
        resources.set(entry.safePath, {
          sha256: entry.sha256,
          mediaType: entry.mediaType,
        });
      });
      if (resources.size !== byPath.size) {
        throw new Error("cache is missing pinned resources");
      }
      return {
        siteId,
        publicationId: marker.publicationId,
        buildId,
        manifest: envelope.manifest,
        effectiveTheme: envelope.effectiveTheme,
        payloads,
        resources,
        directory,
      };
    } catch {
      // A corrupted/foreign cache is never served: drop it and re-materialize
      // from the live activation head.
      try {
        await fs.promises.rm(directory, { recursive: true, force: true });
      } catch {
        // Best effort; the next cold request will retry materialization.
      }
      return null;
    }
  }

  private async fetchEnvelope(siteId: string): Promise<PublicationEnvelope> {
    const url = new URL(
      `${this.coreBaseUrl}/public/sites/${siteId}/publication`,
    );
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: { accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch {
      throw new PublicationMaterializationError(
        "public publication read failed",
      );
    }
    if (!response.ok) {
      throw new PublicationMaterializationError(
        `public publication read failed: HTTP ${response.status}`,
      );
    }
    try {
      return (await response.json()) as PublicationEnvelope;
    } catch {
      throw new PublicationMaterializationError(
        "public publication payload is not JSON",
      );
    }
  }

  private async fetchPinnedResourceToFile(
    siteId: string,
    pin: PinnedResource,
    destination: string,
  ): Promise<Buffer | null> {
    const url = new URL(
      `${this.coreBaseUrl}/public/sites/${siteId}/publication/resources`,
    );
    url.searchParams.set("path", pin.path);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: { accept: "application/octet-stream, application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch {
      throw new PublicationMaterializationError(
        `public resource read failed for ${pin.path}`,
      );
    }
    if (!response.ok) {
      throw new PublicationMaterializationError(
        `public resource read failed: HTTP ${response.status} for ${pin.path}`,
      );
    }
    await fs.promises.mkdir(path.dirname(destination), { recursive: true });
    const keepInMemory = pin.path.endsWith(".json");

    if (isLegacyJsonResourceResponse(response)) {
      let content: { sha256?: unknown; content?: unknown };
      try {
        content = (await response.json()) as {
          sha256?: unknown;
          content?: unknown;
        };
      } catch {
        throw new PublicationMaterializationError(
          `public resource payload is not JSON for ${pin.path}`,
        );
      }
      if (typeof content.content !== "string") {
        throw new PublicationMaterializationError(
          `public resource payload is malformed for ${pin.path}`,
        );
      }
      const bytes = Buffer.from(content.content, "base64");
      const actual = crypto.createHash("sha256").update(bytes).digest("hex");
      if (actual !== pin.sha256 || actual !== content.sha256) {
        throw new PublicationMaterializationError(
          `resource digest mismatch for ${pin.path}`,
        );
      }
      await fs.promises.writeFile(destination, bytes);
      return keepInMemory ? bytes : null;
    }

    const declaredSha = response.headers
      .get("x-docfabric-sha256")
      ?.trim()
      .toLowerCase();
    if (declaredSha && declaredSha !== pin.sha256) {
      try {
        await response.body?.cancel();
      } catch {
        // Ignore stream cancel errors.
      }
      throw new PublicationMaterializationError(
        `resource digest mismatch for ${pin.path}`,
      );
    }

    const hash = crypto.createHash("sha256");
    const chunks: Buffer[] = [];
    let actual: string;
    try {
      if (response.body) {
        const out = fs.createWriteStream(destination);
        const reader = response.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            const buf = Buffer.from(
              value.buffer,
              value.byteOffset,
              value.byteLength,
            );
            hash.update(buf);
            if (keepInMemory) chunks.push(Buffer.from(buf));
            if (!out.write(buf)) {
              await new Promise<void>((resolve, reject) => {
                const onDrain = () => {
                  out.off("error", onError);
                  resolve();
                };
                const onError = (err: Error) => {
                  out.off("drain", onDrain);
                  reject(err);
                };
                out.once("drain", onDrain);
                out.once("error", onError);
              });
            }
          }
          await new Promise<void>((resolve, reject) => {
            out.once("error", reject);
            out.end(() => {
              out.off("error", reject);
              resolve();
            });
          });
        } finally {
          reader.releaseLock();
        }
        actual = hash.digest("hex");
      } else {
        const bytes = Buffer.from(await response.arrayBuffer());
        actual = hash.update(bytes).digest("hex");
        if (keepInMemory) chunks.push(bytes);
        await fs.promises.writeFile(destination, bytes);
      }
    } catch (error) {
      await fs.promises.rm(destination, { force: true }).catch(() => {});
      if (error instanceof PublicationMaterializationError) throw error;
      throw new PublicationMaterializationError(
        `public resource write failed for ${pin.path}`,
      );
    }
    if (actual !== pin.sha256 || (declaredSha && actual !== declaredSha)) {
      await fs.promises.rm(destination, { force: true }).catch(() => {});
      throw new PublicationMaterializationError(
        `resource digest mismatch for ${pin.path}`,
      );
    }
    return keepInMemory ? Buffer.concat(chunks) : null;
  }

  private async materializeFromCore(
    siteId: string,
    publicationId: string,
    buildId: string,
  ): Promise<MaterializedPublication> {
    if (!BUILD_ID_PATTERN.test(buildId)) {
      throw new PublicationMaterializationError("invalid build id");
    }
    const fetched = await this.fetchEnvelope(siteId);
    assertPublicEnvelope(siteId, publicationId, buildId, fetched);
    const pinned = pinnedResources(fetched.manifest);

    const directory = this.directoryFor(buildId);
    const temporary = path.join(
      this.cacheRoot,
      `.tmp-${buildId}-${process.pid}-${crypto.randomBytes(6).toString("hex")}`,
    );
    await fs.promises.mkdir(temporary, { recursive: true });
    const payloads = new Map<string, Buffer>();
    try {
      await fs.promises.writeFile(
        path.join(temporary, "envelope.json"),
        JSON.stringify(fetched),
      );
      // P8-T020 + streaming refactor: bounded concurrency writes directly to disk,
      // keeping only lightweight JSON payloads in memory.
      await mapConcurrent(pinned, RESOURCE_FETCH_CONCURRENCY, async (pin) => {
        const jsonBytes = await this.fetchPinnedResourceToFile(
          siteId,
          pin,
          path.join(temporary, pin.path),
        );
        if (jsonBytes) {
          payloads.set(pin.path, jsonBytes);
        }
      });
      const marker: VerifiedMarker = {
        siteId,
        publicationId,
        buildId,
        verifiedAt: new Date().toISOString(),
        resources: pinned.map((pin) => ({
          path: pin.path,
          sha256: pin.sha256,
          mediaType: pin.mediaType,
        })),
      };
      // `.verified` is written last, so a crashed materialization can never be
      // mistaken for a cache hit by another process.
      await fs.promises.writeFile(
        path.join(temporary, ".verified"),
        JSON.stringify(marker),
      );
      await fs.promises.mkdir(this.cacheRoot, { recursive: true });
      let existingDirectory = false;
      try {
        await fs.promises.access(directory);
        existingDirectory = true;
      } catch {
        existingDirectory = false;
      }
      if (existingDirectory) {
        await fs.promises.rm(temporary, { recursive: true, force: true });
        const existing = await this.readVerifiedBuild(siteId, buildId);
        if (existing) return existing;
        throw new PublicationMaterializationError(
          "immutable cache directory is not readable",
        );
      } else {
        await fs.promises.rename(temporary, directory);
      }
    } catch (error) {
      await fs.promises.rm(temporary, { recursive: true, force: true });
      throw error;
    }

    const resources = new Map<string, MaterializedResource>();
    for (const pin of pinned) {
      resources.set(pin.path, {
        sha256: pin.sha256,
        mediaType: pin.mediaType,
      });
    }
    void this.gcDisk(buildId);
    return {
      siteId,
      publicationId,
      buildId,
      manifest: fetched.manifest,
      effectiveTheme: fetched.effectiveTheme,
      payloads,
      resources,
      directory,
    };
  }
}

/** Build the reader source for one materialized Public head (spec §4.3). */
export function materializedReaderSource(
  publication: MaterializedPublication,
  entrypoint: RuntimeEntrypoint,
): ReaderSource {
  return {
    mode: "remote",
    manifest: publication.manifest,
    effectiveTheme: publication.effectiveTheme,
    publicationId: publication.publicationId,
    buildId: publication.buildId,
    assetPrefix: mountAssetPrefix(
      entrypoint.mountPrefix,
      `/_pub/${publication.buildId}/`,
    ),
    payloads: publication.payloads,
    resourceDir: publication.directory,
    mountPrefix: entrypoint.mountPrefix,
    managed: true,
    readerQaEnabled: entrypoint.readerQaEnabled,
    canonicalBaseUrl: entrypoint.canonicalBaseUrl,
    distribution: effectiveSiteDistribution(entrypoint.distribution),
  };
}

/** Long-lived immutable serving of one verified resource (with HTTP Range & security headers). */
export interface PublicResourceRequest {
  materializer: PublicationMaterializer;
  entrypoint: RuntimeEntrypoint;
  requestedBuildId: string;
  resourcePath: string;
  ifNoneMatch?: string | null;
  range?: string | null;
  download?: boolean;
  method?: string;
}

export async function servePublicResource(
  request: PublicResourceRequest,
): Promise<Response> {
  const { materializer, entrypoint, requestedBuildId, resourcePath } = request;
  if (!isValidBuildId(requestedBuildId)) {
    return genericStatusResponse(404);
  }
  if (!isValidResourcePath(resourcePath)) {
    return genericStatusResponse(404);
  }
  const hasRange = Boolean(request.range && request.range.trim() !== "");
  const forceDownload = request.download === true;
  const isHead = request.method === "HEAD";
  // P8-T020: a warm build answers the resource validator from in-memory
  // metadata; the immutable bytes are never opened for a 304.
  const peeked = materializer.peekResource(
    entrypoint.siteId,
    requestedBuildId,
    resourcePath,
  );
  if (peeked && !hasRange && !forceDownload) {
    const peekEtag = `"${peeked.sha256}"`;
    if (ifNoneMatchMatches(request.ifNoneMatch ?? null, peekEtag)) {
      return new Response(null, {
        status: 304,
        headers: {
          etag: peekEtag,
          "cache-control": "public, max-age=31536000, immutable",
        },
      });
    }
  }
  let publication: MaterializedPublication | null;
  const activePublicationId = entrypoint.activePublicationId;
  const activeBuildId = entrypoint.activeBuildId;
  if (
    activePublicationId &&
    activeBuildId &&
    requestedBuildId === activeBuildId
  ) {
    try {
      publication = await materializer.load(
        entrypoint.siteId,
        activePublicationId,
        activeBuildId,
      );
    } catch (error) {
      // ADR-053 fail-closed: never serve a partially materialized head. The
      // concrete reason is logged server-side so an operator can distinguish a
      // Core outage from a snapshot/archive mismatch.
      console.error(
        "publication materialization failed",
        JSON.stringify({
          siteId: entrypoint.siteId,
          publicationId: activePublicationId,
          buildId: activeBuildId,
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
      return genericStatusResponse(503);
    }
  } else {
    publication = await materializer.loadVerifiedBuild(
      entrypoint.siteId,
      requestedBuildId,
    );
  }
  if (!publication) return genericStatusResponse(404);
  const resource = publication.resources.get(resourcePath);
  if (!resource) return genericStatusResponse(404);
  const etag = `"${resource.sha256}"`;
  if (
    !hasRange &&
    !forceDownload &&
    ifNoneMatchMatches(request.ifNoneMatch ?? null, etag)
  ) {
    return new Response(null, {
      status: 304,
      headers: {
        etag,
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
  }
  const filePath = path.join(publication.directory, resourcePath);
  const meta = lookupManifestResourceMeta(publication.manifest, resourcePath);
  const securityHeaders = buildResourceSecurityHeaders({
    mediaType: meta?.mediaType ?? resource.mediaType,
    filename: meta?.filename ?? path.basename(resourcePath),
    extension: meta?.extension,
    previewKind: meta?.previewKind,
    forceDownload,
    isFile: meta?.kind === "file",
    isBoardAsset: meta?.kind === "board_svg" || meta?.kind === "board_png",
  });
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    materializer.evict(publication.buildId);
    return genericStatusResponse(503);
  }
  const total = stat.size;
  const parsedRange = parseSingleByteRangeHeader(request.range, total);
  if (parsedRange.kind === "unsatisfiable") {
    return new Response(
      JSON.stringify({
        type: "urn:docfabric:problem:range-not-satisfiable",
        title: "Range not satisfiable",
        status: 416,
        code: "RANGE_NOT_SATISFIABLE",
      }),
      {
        status: 416,
        headers: {
          "content-type": "application/problem+json",
          "content-range": `bytes */${total}`,
          "cache-control": "no-store",
        },
      },
    );
  }
  if (parsedRange.kind === "range") {
    const { start, end } = parsedRange.range;
    const length = end - start + 1;
    const headers: Record<string, string> = {
      ...securityHeaders,
      etag,
      "cache-control": "public, max-age=31536000, immutable",
      "accept-ranges": "bytes",
      "content-range": `bytes ${start}-${end}/${total}`,
      "content-length": String(length),
    };
    if (isHead) {
      return new Response(null, { status: 206, headers });
    }
    const nodeStream = fs.createReadStream(filePath, { start, end });
    const webStream = new ReadableStream<Uint8Array>({
      start(controller) {
        nodeStream.on("data", (chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          controller.enqueue(new Uint8Array(buf));
        });
        nodeStream.once("end", () => controller.close());
        nodeStream.once("error", (err) => controller.error(err));
      },
      cancel() {
        nodeStream.destroy();
      },
    });
    return new Response(webStream, { status: 206, headers });
  }
  // Full 200 read: for large files (> 32 MiB) stream directly (already
  // SHA-verified during materialization); for smaller resources re-verify SHA.
  if (total > 32 * 1024 * 1024) {
    const headers: Record<string, string> = {
      ...securityHeaders,
      etag,
      "cache-control": "public, max-age=31536000, immutable",
      "accept-ranges": "bytes",
      "content-length": String(total),
    };
    if (isHead) {
      return new Response(null, { status: 200, headers });
    }
    const nodeStream = fs.createReadStream(filePath);
    const webStream = new ReadableStream<Uint8Array>({
      start(controller) {
        nodeStream.on("data", (chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          controller.enqueue(new Uint8Array(buf));
        });
        nodeStream.once("end", () => controller.close());
        nodeStream.once("error", (err) => controller.error(err));
      },
      cancel() {
        nodeStream.destroy();
      },
    });
    return new Response(webStream, { status: 200, headers });
  }
  let bytes: Buffer;
  try {
    bytes = await fs.promises.readFile(filePath);
  } catch {
    materializer.evict(publication.buildId);
    return genericStatusResponse(503);
  }
  const actual = crypto.createHash("sha256").update(bytes).digest("hex");
  if (actual !== resource.sha256) {
    materializer.evict(publication.buildId);
    return genericStatusResponse(503);
  }
  return new Response(isHead ? null : new Uint8Array(bytes), {
    status: 200,
    headers: {
      ...securityHeaders,
      etag,
      "cache-control": "public, max-age=31536000, immutable",
      "accept-ranges": "bytes",
      "content-length": String(bytes.length),
    },
  });
}

/** Strong validator comparison for `If-None-Match`. */
export function ifNoneMatchMatches(
  header: string | null,
  etag: string,
  options?: { allowWildcard?: boolean },
): boolean {
  if (!header) return false;
  const allowWildcard = options?.allowWildcard ?? true;
  return header
    .split(",")
    .map((value) => value.trim())
    .some(
      (value) =>
        value === etag ||
        (allowWildcard && value === "*") ||
        value === `W/${etag}`,
    );
}

export interface PublicPageValidatorVariant {
  robotsDisallowAll?: boolean;
  markdownEndpointsEnabled?: boolean;
  canonicalBaseUrl?: string | null;
  mountPrefix?: string | null;
}

/** Page-level immutable-head validator: same renderer revision + build + path +
 * runtime site distribution/mount config. The revision changes on every
 * renderer restart (`DOCFABRIC_RENDERER_REVISION` makes deploys explicit), so a
 * code/template deploy or distribution toggle cannot keep serving a stale 304. */
export function publicPageHeaders(
  buildId: string,
  innerPath: string,
  rendererRevision = "",
  readerQaEnabled = false,
  variant?: PublicPageValidatorVariant,
): {
  etag: string;
  "cache-control": string;
} {
  const prefix = rendererRevision ? `${rendererRevision}:` : "";
  const qaFlag = readerQaEnabled ? ":qa1" : "";
  let variantFlag = "";
  if (variant) {
    const digest = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          r: Boolean(variant.robotsDisallowAll),
          m: Boolean(variant.markdownEndpointsEnabled),
          c: variant.canonicalBaseUrl ?? "",
          p: variant.mountPrefix ?? "",
        }),
      )
      .digest("hex")
      .slice(0, 12);
    variantFlag = `:v=${digest}`;
  }
  return {
    etag: `"${prefix}${buildId}${qaFlag}${variantFlag}:${innerPath}"`,
    "cache-control": "public, max-age=0, must-revalidate",
  };
}

// ---------------------------------------------------------------------------
// Internal probe + invalidation endpoints and generic, content-free failures.

export function verifyRendererToken(
  provided: string | null | undefined,
  expected: string,
): boolean {
  if (!provided || expected.length === 0) return false;
  // Hash first so the comparison is constant-time regardless of length and
  // never leaks the configured secret's length through timing.
  const left = crypto.createHash("sha256").update(provided).digest();
  const right = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(left, right);
}

export interface RendererControlOptions {
  rendererSecret: string;
  mode?: RendererMode;
  resolver?: RuntimeResolver | null;
  materializer?: PublicationMaterializer | null;
}

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

/**
 * `GET /_healthz` and `POST /_internal/invalidate` (spec §4.2).
 * Returns null for any other path so the middleware continues normally.
 */
export async function handleRendererControlRequest(
  request: Request,
  options: RendererControlOptions,
): Promise<Response | null> {
  const pathname = new URL(request.url).pathname;
  if (pathname === "/_healthz") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse(405, { status: "method_not_allowed" });
    }
    return jsonResponse(200, {
      status: "ok",
      mode: options.mode ?? "multi-site",
      version: RENDERER_VERSION,
    });
  }
  if (pathname !== "/_internal/invalidate") return null;
  if (request.method !== "POST") {
    return jsonResponse(405, { status: "method_not_allowed" });
  }
  if (
    !verifyRendererToken(
      request.headers.get("x-docfabric-renderer-token"),
      options.rendererSecret,
    )
  ) {
    return jsonResponse(401, { status: "unauthorized" });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { status: "invalid_request" });
  }
  if (!body || typeof body !== "object") {
    return jsonResponse(400, { status: "invalid_request" });
  }
  const record = body as Record<string, unknown>;
  const siteId =
    typeof record.siteId === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(record.siteId)
      ? record.siteId
      : null;
  const buildId =
    typeof record.buildId === "string" && BUILD_ID_PATTERN.test(record.buildId)
      ? record.buildId
      : null;
  if (!siteId && !buildId) {
    return jsonResponse(400, { status: "invalid_request" });
  }
  if (siteId) options.resolver?.invalidate({ siteId });
  if (buildId) {
    options.materializer?.invalidateBuild(buildId);
    options.resolver?.invalidate({ buildId });
    clearManifestIndexes(buildId);
  }
  for (const invalidator of cacheInvalidators) {
    invalidator({
      siteId: siteId ?? undefined,
      buildId: buildId ?? undefined,
    });
  }
  return new Response(null, {
    status: 204,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

/**
 * One shape for every unavailable answer: unknown host, unmatched entrypoint,
 * deactivated Site, missing active head, or a path outside the mount prefix.
 * Nothing here carries a Site name, id, route, count or internal reason.
 */
export function genericStatusHtml(status: 404 | 503): string {
  const title = status === 404 ? "页面不存在" : "站点暂时不可用";
  const message =
    status === 404
      ? "请求的页面不存在或已被移除。"
      : "站点内容暂时无法加载，请稍后重试。";
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light">
<title>${title}</title>
<style>
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:1.5rem;font-family:Inter,system-ui,-apple-system,"Segoe UI","Noto Sans SC","PingFang SC",sans-serif;background:#f4f6f4;color:#1a2821;line-height:1.65;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:26rem;padding:2.25rem 2rem 2rem;text-align:center;background:#fff;border:1px solid #dbe2dd;border-radius:16px;box-shadow:0 1px 2px rgb(26 40 33/.05),0 18px 40px -32px rgb(26 40 33/.35)}
h1{font-size:1.375rem;line-height:1.3;letter-spacing:-.01em;margin:0 0 .6rem;color:#1a2821}
p{line-height:1.65;margin:.4rem 0;color:#394b41;font-size:.875rem}
</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p>${message}</p>
</main>
</body>
</html>`;
}

export function genericStatusResponse(status: 404 | 503): Response {
  return new Response(genericStatusHtml(status), {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
