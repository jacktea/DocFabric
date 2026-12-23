import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { mountAssetPrefix } from "./routes.ts";
import {
  DEFAULT_SITE_DISTRIBUTION,
  effectiveSiteDistribution,
} from "./multiSiteCache.ts";
import {
  getFixtureDirectory,
  getPublicDir,
  getRepositoryRoot,
  REMOTE_SYNC_DIR,
} from "./paths.ts";
import { manifestIndex, manifestIndexFor } from "./manifestIndex.ts";
import type { StaticRedirectRule } from "./aiDistribution.ts";
import type {
  PublicationManifest,
  PublicationManifestV2,
  PublicationManifestV3,
  PublicationExcerpt,
  KDocNode,
  AssetBinding,
  DrawingBinding,
  SnippetBinding,
  DocumentBinding,
  ApiBinding,
  PublicationSnippet,
  PublicationAsset,
  PublicationBoardDocument,
  PublicationDrawing,
  PublicationApi,
  PublicationFaq,
  PublicationFileDocument,
  FaqPayload,
  ApiPayload,
  RuntimeSiteDistribution,
  ThemeTokens,
} from "../types";

export {
  getFixtureDirectory,
  getPublicDir,
  getRepositoryRoot,
  REMOTE_SYNC_DIR,
} from "./paths.ts";

export function loadPublicationFixture(
  fixtureName: string = process.env.DOCFABRIC_FIXTURE || "normal",
): PublicationManifest {
  const filePath = path.join(getFixtureDirectory(), `${fixtureName}.json`);
  if (!fs.existsSync(filePath)) {
    throw new Error(`AirPLM publication fixture not found at: ${filePath}`);
  }
  const content = fs.readFileSync(filePath, "utf8");
  return JSON.parse(content) as PublicationManifest;
}

/** Block id / locale shape of the V2 excerpt closure (ADR-055 §7). */
export function publicationExcerptKey(
  blockId: string,
  sourceLocale?: string,
): string {
  return sourceLocale ? `${blockId}\u0000${sourceLocale}` : blockId;
}

function collectDocumentRefBlocks(
  nodes: KDocNode[] | undefined,
  out: string[],
): void {
  for (const node of nodes ?? []) {
    if (node.type === "documentRef" && typeof node.id === "string" && node.id)
      out.push(node.id);
    if (node.content?.length) collectDocumentRefBlocks(node.content, out);
  }
}

/**
 * Closed V2/V3 excerpt validation for the reader: one entry per
 * `(sourceBlockId, sourceLocale)`, available entries own a complete frozen
 * target, unavailable entries never name a target, and every manifest
 * documentRef (documents and snippets) owns exactly one entry. The formal
 * authority stays the Publication V2/V3 schema + Worker closure check; this is
 * the renderer's fail-closed copy before any HTML is produced.
 */
function excerptClosureProblem(
  manifest: PublicationManifestV2 | PublicationManifestV3,
): string | null {
  const excerpts = manifest.excerpts;
  if (!Array.isArray(excerpts)) return "missing excerpts array";

  const localesByBlock = new Map<string, Set<string>>();
  const collect = (nodes: KDocNode[] | undefined, locale: string): void => {
    const blockIds: string[] = [];
    collectDocumentRefBlocks(nodes, blockIds);
    for (const blockId of blockIds) {
      const locales = localesByBlock.get(blockId) ?? new Set<string>();
      locales.add(locale);
      localesByBlock.set(blockId, locales);
    }
  };
  for (const document of manifest.documents) {
    const locale = document?.locale?.target;
    if (typeof locale !== "string" || !locale)
      return "malformed document locale";
    collect(document.body?.content as KDocNode[] | undefined, locale);
  }
  for (const snippet of manifest.snippets) {
    const locale = snippet?.locale;
    if (typeof locale !== "string" || !locale)
      return "malformed snippet locale";
    collect(snippet.body?.content as KDocNode[] | undefined, locale);
  }

  const seen = new Set<string>();
  const entriesByBlock = new Map<string, PublicationExcerpt[]>();
  for (const entry of excerpts) {
    if (!entry || typeof entry !== "object") return "malformed excerpt";
    if (typeof entry.sourceBlockId !== "string" || !entry.sourceBlockId)
      return "malformed excerpt source block";
    if (
      entry.sourceLocale !== undefined &&
      (typeof entry.sourceLocale !== "string" || !entry.sourceLocale)
    )
      return "malformed excerpt source locale";
    const key = publicationExcerptKey(entry.sourceBlockId, entry.sourceLocale);
    if (seen.has(key)) return "duplicate excerpt source";
    seen.add(key);
    const sourceLocales = localesByBlock.get(entry.sourceBlockId);
    if (!sourceLocales || sourceLocales.size === 0)
      return "excerpt names no documentRef";
    if (entry.sourceLocale === undefined && sourceLocales.size > 1)
      return "excerpt must name its source locale";
    if (
      entry.sourceLocale !== undefined &&
      !sourceLocales.has(entry.sourceLocale)
    )
      return "excerpt source locale mismatch";
    if (typeof entry.available !== "boolean")
      return "malformed excerpt availability";
    if (!entry.available) {
      if (entry.target !== undefined)
        return "unavailable excerpt carries a target";
    } else {
      const target = entry.target;
      if (!target || typeof target !== "object")
        return "available excerpt without target";
      if (typeof target.documentId !== "string" || !target.documentId)
        return "malformed excerpt target document";
      if (!Number.isInteger(target.revision) || target.revision < 1)
        return "malformed excerpt target revision";
      if (!target.locale || typeof target.locale.target !== "string")
        return "malformed excerpt target locale";
      if (typeof target.title !== "string" || !target.title)
        return "malformed excerpt target title";
      if (typeof target.blockId !== "string" || !target.blockId)
        return "malformed excerpt target block";
      if (!Array.isArray(target.content) || target.content.length === 0)
        return "malformed excerpt target content";
    }
    const list = entriesByBlock.get(entry.sourceBlockId) ?? [];
    list.push(entry);
    entriesByBlock.set(entry.sourceBlockId, list);
  }

  for (const [blockId, sourceLocales] of localesByBlock) {
    for (const locale of sourceLocales) {
      const matches = (entriesByBlock.get(blockId) ?? []).filter(
        (entry) => !entry.sourceLocale || entry.sourceLocale === locale,
      );
      if (matches.length !== 1)
        return `documentRef must have exactly one excerpt: ${blockId}@${locale}`;
    }
  }
  return null;
}

/** `null` when the frozen manifest is renderable; otherwise a closed reason. */
export function publicationManifestProblem(
  manifest: PublicationManifest | null | undefined,
): string | null {
  if (!manifest || typeof manifest !== "object") return "missing manifest";
  if (manifest.schema !== "publication") return "schema";
  if (
    manifest.version !== 1 &&
    manifest.version !== 2 &&
    manifest.version !== 3
  ) {
    return "schema/version";
  }
  if (
    manifest.version === 3 &&
    Object.prototype.hasOwnProperty.call(manifest, "productVersion")
  ) {
    return "unexpected productVersion";
  }
  if (
    !Array.isArray(manifest.documents) ||
    !Array.isArray(manifest.assets) ||
    !Array.isArray(manifest.faqs) ||
    !Array.isArray(manifest.apis) ||
    !Array.isArray(manifest.snippets)
  ) {
    return "missing documents/assets/faqs/apis/snippets arrays";
  }
  if (manifest.version === 3 && manifest.drawings !== undefined) {
    if (!Array.isArray(manifest.drawings)) {
      return "malformed drawings array";
    }
    for (const drawing of manifest.drawings) {
      if (
        !drawing ||
        typeof drawing.drawingId !== "string" ||
        typeof drawing.version !== "number" ||
        !drawing.resource ||
        typeof drawing.resource.path !== "string" ||
        typeof drawing.resource.sha256 !== "string" ||
        drawing.resource.mediaType !== "image/svg+xml"
      ) {
        return "malformed drawing entry";
      }
    }
  }
  if (manifest.version === 3 && manifest.files !== undefined) {
    if (!Array.isArray(manifest.files)) {
      return "malformed files array";
    }
    for (const file of manifest.files) {
      if (
        !file ||
        typeof file.documentId !== "string" ||
        typeof file.route !== "string" ||
        typeof file.version !== "number" ||
        !file.resource ||
        typeof file.resource.path !== "string" ||
        typeof file.resource.sha256 !== "string" ||
        (file.previewKind !== "pdf" &&
          file.previewKind !== "image" &&
          file.previewKind !== "text" &&
          file.previewKind !== "download")
      ) {
        return "malformed file entry";
      }
    }
  }
  if (manifest.version === 3 && manifest.boards !== undefined) {
    if (!Array.isArray(manifest.boards)) {
      return "malformed boards array";
    }
    for (const board of manifest.boards) {
      if (
        !board ||
        typeof board.documentId !== "string" ||
        typeof board.route !== "string" ||
        typeof board.version !== "number" ||
        !board.svg ||
        typeof board.svg.path !== "string" ||
        typeof board.svg.sha256 !== "string" ||
        board.svg.mediaType !== "image/svg+xml"
      ) {
        return "malformed board entry";
      }
    }
  }
  return manifest.version === 2 || manifest.version === 3
    ? excerptClosureProblem(manifest)
    : null;
}

export function verifyAndReadResource(
  relativePath: string,
  expectedSha256: string,
): Buffer {
  const filePath = path.join(getFixtureDirectory(), relativePath);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Resource file does not exist: ${filePath}`);
  }
  const buffer = fs.readFileSync(filePath);
  const actualHash = crypto.createHash("sha256").update(buffer).digest("hex");
  if (actualHash !== expectedSha256) {
    throw new Error(
      `Resource SHA-256 mismatch for ${relativePath}: expected ${expectedSha256}, got ${actualHash}`,
    );
  }
  return buffer;
}

export function syncVerifiedAssets(
  publicDir: string = path.join(
    getRepositoryRoot(),
    "apps/site-renderer/public",
  ),
  manifest: PublicationManifest = loadPublicationFixture(),
): void {
  // Sync assets
  for (const asset of manifest.assets) {
    const buffer = verifyAndReadResource(
      asset.resource.path,
      asset.resource.sha256,
    );
    const dest = path.join(publicDir, asset.resource.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buffer);
  }

  // Sync API payloads
  for (const api of manifest.apis) {
    const buffer = verifyAndReadResource(api.payload.path, api.payload.sha256);
    const dest = path.join(publicDir, api.payload.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buffer);
  }

  // Sync V3 drawings, files and boards when present (deduplicating shared paths).
  if (manifest.version === 3) {
    const synced = new Set<string>();
    const syncRef = (ref: { path: string; sha256: string }) => {
      if (synced.has(ref.path)) return;
      synced.add(ref.path);
      const buffer = verifyAndReadResource(ref.path, ref.sha256);
      const dest = path.join(publicDir, ref.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buffer);
    };
    if (Array.isArray(manifest.drawings)) {
      for (const drawing of manifest.drawings) syncRef(drawing.resource);
    }
    if (Array.isArray(manifest.files)) {
      for (const file of manifest.files) syncRef(file.resource);
    }
    if (Array.isArray(manifest.boards)) {
      for (const board of manifest.boards) {
        syncRef(board.svg);
        if (board.png) syncRef(board.png);
      }
    }
  }
}

export function resolveDrawing(
  manifest: PublicationManifest,
  binding: DrawingBinding,
): { drawing: PublicationDrawing; src: string } | null {
  if (manifest.version !== 3 || !Array.isArray(manifest.drawings)) {
    return null;
  }
  const drawing = manifestIndexFor(manifest).drawing(
    binding.drawingId,
    binding.version,
  );
  if (!drawing || drawing.resource.mediaType !== "image/svg+xml") {
    return null;
  }
  return {
    drawing,
    src: `/${drawing.resource.path}`,
  };
}

export function resolveAsset(
  manifest: PublicationManifest,
  binding: AssetBinding,
): { asset: PublicationAsset; effectiveAltText: string; src: string } {
  const asset = manifestIndexFor(manifest).asset(
    binding.assetId,
    binding.version,
  );
  if (!asset) {
    throw new Error(
      `Asset binding not found: ${binding.assetId} v${binding.version}`,
    );
  }
  // AltText override: if binding specifies altText (including empty string), use it;
  // otherwise fallback to asset's defaultAltText
  const effectiveAltText =
    binding.altText !== undefined ? binding.altText : asset.defaultAltText;
  const src = `/${asset.resource.path}`;
  return { asset, effectiveAltText, src };
}

export function resolveSnippet(
  manifest: PublicationManifest,
  binding: SnippetBinding,
): PublicationSnippet {
  const snippet = manifestIndexFor(manifest).snippet(
    binding.snippetId,
    binding.revision,
    binding.locale,
  );
  if (!snippet) {
    throw new Error(
      `Snippet binding not found: ${binding.snippetId} r${binding.revision} (${binding.locale})`,
    );
  }
  return snippet;
}

export function resolveDocumentRef(
  manifest: PublicationManifest,
  binding: DocumentBinding,
  blockId?: string,
): { route: string; title: string } | null {
  const index = manifestIndexFor(manifest);
  const targetDoc = index.document(binding.documentId, binding.targetLocale);
  if (targetDoc) {
    const route = blockId ? `${targetDoc.route}#${blockId}` : targetDoc.route;
    return { route, title: targetDoc.title };
  }
  const targetFile = index.file(binding.documentId, binding.targetLocale);
  if (targetFile) {
    return { route: targetFile.route, title: targetFile.title };
  }
  const targetBoard = index.board(binding.documentId, binding.targetLocale);
  if (targetBoard) {
    return { route: targetBoard.route, title: targetBoard.title };
  }
  return null;
}

export function resolveApiRef(
  manifest: PublicationManifest,
  binding: ApiBinding,
): { route: string; title: string } | null {
  const targetApi = manifestIndexFor(manifest).apiByIdentityKey(
    binding.apiDefinitionId,
    binding.definitionRevision,
    binding.targetLocale,
  );
  if (!targetApi) return null;
  return { route: targetApi.route, title: targetApi.title };
}

// ---------------------------------------------------------------------------
// P3-T010 real remote mode: the reader consumes exactly one activation head of
// a real Site over the anonymous /public/sites contract. Nothing here queries
// the Knowledge Core database or any draft/latest source; every pinned
// resource byte is fetched once, digest-verified and written into a dedicated
// sync directory before Astro renders static pages.
export interface ReaderSource {
  mode: "fixture" | "remote" | "private";
  manifest: PublicationManifest;
  /** Full publication theme; null only in offline fixture mode. */
  effectiveTheme: ThemeTokens | null;
  publicationId: string;
  buildId: string | null;
  /** URL prefix under which verified published assets are served. */
  assetPrefix: string;
  /** P7-T004 request-scoped FAQ/API payload bytes; absent for static builds. */
  payloads?: Map<string, Buffer>;
  /** Materialized immutable build directory for on-disk text file previews. */
  resourceDir?: string;
  /** Managed entrypoint prefix the Site is mounted under (P3-T021). */
  mountPrefix?: string;
  /** P3-T022: served by the managed runtime, so the reader page uses the
   * same-origin `_gateway`/`_auth` endpoints and no Core identity in HTML. */
  managed?: boolean;
  /** P9-T009: resolved from Core runtime (`organization_ai_settings.enabled &&
   * site_ai_settings.reader_qa_enabled`), never serialized in static exports. */
  readerQaEnabled?: boolean;
  /** P3-T046: canonical base URL from RuntimeEntrypoint or DOCFABRIC_SITE_BASE_URL. */
  canonicalBaseUrl?: string | null;
  /** P3-T046: site distribution settings (SEO/robots/AI toggles). */
  distribution?: RuntimeSiteDistribution;
}

/** Deployment-supplied managed prefix; it must match the entrypoint registry. */
export function managedPrefixFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const raw = env.DOCFABRIC_MANAGED_PREFIX ?? "";
  if (raw === "") return "";
  if (!/^\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(raw)) {
    throw new Error(
      "DOCFABRIC_MANAGED_PREFIX must be empty or a slash-prefixed, slash-separated path",
    );
  }
  return raw;
}

export interface RemoteReaderConfig {
  siteId: string;
  coreBaseUrl: string;
}

export function remoteReaderConfig(
  env: NodeJS.ProcessEnv = process.env,
): RemoteReaderConfig | null {
  const siteId = env.DOCFABRIC_SITE_ID ?? "";
  const coreBaseUrl = env.DOCFABRIC_CORE_URL ?? "";
  // No single Site id means the default multi-site runtime: the public
  // endpoints are chosen per request from the internal resolve contract.
  if (!siteId) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(siteId) || !coreBaseUrl) {
    throw new Error(
      "DOCFABRIC_SITE_ID/DOCFABRIC_CORE_URL set incompletely; both are required for the real reader mode",
    );
  }
  return { siteId, coreBaseUrl };
}

interface PublicationEnvelope {
  siteId: string;
  publicationId: string;
  buildId: string;
  manifest: PublicationManifest;
  effectiveTheme: ThemeTokens;
}

/** Build-internal cache of the fetched envelope (same bytes the API returned). */
export function remoteCachePath(config: RemoteReaderConfig): string {
  return path.join(os.tmpdir(), `docfabric-reader-${config.siteId}.json`);
}

export function remoteExportMetaPath(config: RemoteReaderConfig): string {
  return path.join(
    os.tmpdir(),
    `docfabric-reader-${config.siteId}-export.json`,
  );
}

export interface ExportMetadata {
  distribution: RuntimeSiteDistribution;
  redirects: StaticRedirectRule[];
}

/** Defensive structural checks before rendering; the frozen Publication V1/V2
 * schema + snapshot-integrity chain stays the formal authority and is applied
 * to the same envelope by the verification harness. V2 adds the excerpt
 * closure check so the reader never renders a half-frozen marker. */
function checkEnvelope(
  config: RemoteReaderConfig,
  envelope: PublicationEnvelope,
): void {
  const fail = (message: string): never => {
    throw new Error(`Public publication rejected: ${message}`);
  };
  if (!envelope || typeof envelope !== "object") fail("missing envelope");
  const m = envelope.manifest;
  const problem = publicationManifestProblem(m);
  if (problem) fail(problem);
  if (m.publicationId !== envelope.publicationId)
    fail("publicationId mismatch");
  if (m.site?.siteId !== config.siteId || envelope.siteId !== config.siteId) {
    fail("site mismatch");
  }
  if (m.site?.access?.mode !== "public") fail("access mode is not public");
  // API entries are only usable when each pinned payload is a closed
  // api-payload V1 resource; loadApiPayload verifies identity and bytes.
  for (const api of m.apis) {
    if (
      !api ||
      typeof api.apiDefinitionId !== "string" ||
      !Number.isInteger(api.definitionRevision) ||
      api.definitionRevision < 1 ||
      !api.locale?.target ||
      !api.payload?.path ||
      typeof api.payload.sha256 !== "string"
    ) {
      fail("malformed api entry");
    }
  }
}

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

async function syncPinnedResourceToDisk(
  base: string,
  siteId: string,
  expected: { path: string; sha256: string },
  syncRoot: string,
  fetchImpl: typeof fetch,
  label: string,
): Promise<void> {
  const resourceResponse = await fetchImpl(
    `${base}/public/sites/${siteId}/publication/resources?path=${encodeURIComponent(expected.path)}`,
    { headers: { accept: "application/octet-stream, application/json" } },
  );
  if (!resourceResponse.ok) {
    throw new Error(
      `${label} read failed: HTTP ${resourceResponse.status} for ${expected.path}`,
    );
  }
  const destination = path.join(syncRoot, expected.path);
  fs.mkdirSync(path.dirname(destination), { recursive: true });

  if (isLegacyJsonResourceResponse(resourceResponse)) {
    const content = (await resourceResponse.json()) as {
      sha256: string;
      content: string;
    };
    const bytes = Buffer.from(content.content, "base64");
    const actual = crypto.createHash("sha256").update(bytes).digest("hex");
    if (actual !== expected.sha256 || actual !== content.sha256) {
      throw new Error(`${label} digest mismatch for ${expected.path}`);
    }
    fs.writeFileSync(destination, bytes);
    return;
  }

  const declaredSha = resourceResponse.headers
    .get("x-docfabric-sha256")
    ?.trim()
    .toLowerCase();
  if (declaredSha && declaredSha !== expected.sha256) {
    await resourceResponse.body?.cancel().catch(() => {});
    throw new Error(`${label} digest mismatch for ${expected.path}`);
  }
  const hash = crypto.createHash("sha256");
  if (resourceResponse.body) {
    const out = fs.createWriteStream(destination);
    const reader = resourceResponse.body.getReader();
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
    } catch (error) {
      fs.rmSync(destination, { force: true });
      throw error;
    } finally {
      reader.releaseLock();
    }
  } else {
    const bytes = Buffer.from(await resourceResponse.arrayBuffer());
    hash.update(bytes);
    fs.writeFileSync(destination, bytes);
  }
  const actual = hash.digest("hex");
  if (actual !== expected.sha256 || (declaredSha && actual !== declaredSha)) {
    fs.rmSync(destination, { force: true });
    throw new Error(`${label} digest mismatch for ${expected.path}`);
  }
}

/**
 * Fetch the activation head envelope and verify every pinned resource digest.
 * The envelope is cached verbatim for the Astro build phase, which re-runs all
 * checks on read; a mid-build activation therefore cannot mix heads.
 */
export async function syncRemoteReader(
  publicDir: string,
  config: RemoteReaderConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const base = config.coreBaseUrl.replace(/\/$/, "");
  const response = await fetchImpl(
    `${base}/public/sites/${config.siteId}/publication`,
    { headers: { accept: "application/json" } },
  );
  if (!response.ok) {
    throw new Error(
      `public publication read failed: HTTP ${response.status} for site ${config.siteId}`,
    );
  }
  const envelope = (await response.json()) as PublicationEnvelope;
  checkEnvelope(config, envelope);
  const syncRoot = path.join(publicDir, REMOTE_SYNC_DIR);
  fs.rmSync(syncRoot, { recursive: true, force: true });
  for (const asset of envelope.manifest.assets) {
    await syncPinnedResourceToDisk(
      base,
      config.siteId,
      asset.resource,
      syncRoot,
      fetchImpl,
      "resource",
    );
  }
  for (const faq of envelope.manifest.faqs) {
    await syncPinnedResourceToDisk(
      base,
      config.siteId,
      faq.payload,
      syncRoot,
      fetchImpl,
      "FAQ payload",
    );
  }
  for (const api of envelope.manifest.apis) {
    await syncPinnedResourceToDisk(
      base,
      config.siteId,
      api.payload,
      syncRoot,
      fetchImpl,
      "API payload",
    );
  }
  if (envelope.manifest.version === 3) {
    const synced = new Set<string>();
    const syncOnce = async (
      ref: { path: string; sha256: string },
      label: string,
    ) => {
      if (synced.has(ref.path)) return;
      synced.add(ref.path);
      await syncPinnedResourceToDisk(
        base,
        config.siteId,
        ref,
        syncRoot,
        fetchImpl,
        label,
      );
    };
    if (Array.isArray(envelope.manifest.drawings)) {
      for (const drawing of envelope.manifest.drawings) {
        await syncOnce(drawing.resource, "drawing");
      }
    }
    if (Array.isArray(envelope.manifest.files)) {
      for (const file of envelope.manifest.files) {
        await syncOnce(file.resource, "file");
      }
    }
    if (Array.isArray(envelope.manifest.boards)) {
      for (const board of envelope.manifest.boards) {
        await syncOnce(board.svg, "board svg");
        if (board.png) {
          await syncOnce(board.png, "board png");
        }
      }
    }
  }
  fs.writeFileSync(remoteCachePath(config), JSON.stringify(envelope));
}

export function readExportMetadata(config: RemoteReaderConfig): ExportMetadata {
  const metaPath = remoteExportMetaPath(config);
  if (!fs.existsSync(metaPath)) {
    return {
      distribution: { ...DEFAULT_SITE_DISTRIBUTION },
      redirects: [],
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(metaPath, "utf8")) as {
      distribution?: Partial<RuntimeSiteDistribution> | null;
      redirects?: unknown;
    };
    const redirects: StaticRedirectRule[] = [];
    if (Array.isArray(raw?.redirects)) {
      for (const item of raw.redirects) {
        if (!item || typeof item !== "object") continue;
        const r = item as Record<string, unknown>;
        if (
          typeof r.sourcePath === "string" &&
          r.sourcePath.startsWith("/") &&
          typeof r.targetPath === "string" &&
          r.targetPath.length > 0 &&
          (r.statusCode === 301 ||
            r.statusCode === 302 ||
            r.statusCode === 307 ||
            r.statusCode === 308)
        ) {
          redirects.push({
            sourcePath: r.sourcePath,
            targetPath: r.targetPath,
            statusCode: r.statusCode,
          });
        }
      }
    }
    return {
      distribution: effectiveSiteDistribution(raw?.distribution),
      redirects,
    };
  } catch {
    return {
      distribution: { ...DEFAULT_SITE_DISTRIBUTION },
      redirects: [],
    };
  }
}

/**
 * Best-effort Core lookup for `DOCFABRIC_RENDERER_MODE=export`: fetches
 * distribution settings and redirect rules when Core grants access (e.g. via
 * `DOCFABRIC_CORE_TOKEN`, `DOCFABRIC_RENDERER_SECRET`, or open local mock),
 * falling back to safe defaults otherwise.
 */
export async function syncExportMetadata(
  config: RemoteReaderConfig,
  options: {
    fetchImpl?: typeof fetch;
    env?: NodeJS.ProcessEnv;
  } = {},
): Promise<ExportMetadata> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const env = options.env ?? process.env;
  const base = config.coreBaseUrl.replace(/\/$/, "");
  const token = (env.DOCFABRIC_CORE_TOKEN ?? "").trim();
  const rendererSecret = (env.DOCFABRIC_RENDERER_SECRET ?? "").trim();
  const siteBaseUrl = siteBaseUrlFromEnv(env);

  const authHeaders: Record<string, string> = { accept: "application/json" };
  if (token) {
    authHeaders.authorization = `Bearer ${token}`;
  }

  let distribution: RuntimeSiteDistribution = { ...DEFAULT_SITE_DISTRIBUTION };
  let gotDistribution = false;

  try {
    const res = await fetchImpl(
      `${base}/sites/${config.siteId}/distribution-settings`,
      { headers: authHeaders, signal: AbortSignal.timeout(5_000) },
    );
    if (res.ok) {
      const payload = (await res.json()) as Partial<RuntimeSiteDistribution>;
      distribution = effectiveSiteDistribution(payload);
      gotDistribution = true;
    }
  } catch {
    // Best-effort export metadata lookup; fall back below.
  }

  if (!gotDistribution && rendererSecret.length >= 16 && siteBaseUrl) {
    try {
      const parsed = new URL(siteBaseUrl);
      const resolveUrl = new URL(`${base}/internal/runtime/resolve`);
      resolveUrl.searchParams.set("host", parsed.host.toLowerCase());
      resolveUrl.searchParams.set("path", parsed.pathname || "/");
      const res = await fetchImpl(resolveUrl, {
        headers: {
          accept: "application/json",
          "x-docfabric-renderer-token": rendererSecret,
        },
        signal: AbortSignal.timeout(5_000),
      });
      if (res.ok) {
        const payload = (await res.json()) as {
          matched?: boolean;
          distribution?: Partial<RuntimeSiteDistribution>;
        };
        if (payload?.matched && payload.distribution) {
          distribution = effectiveSiteDistribution(payload.distribution);
        }
      }
    } catch {
      // Keep default distribution on unreachable internal resolve.
    }
  }

  const redirects: StaticRedirectRule[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const url = new URL(`${base}/sites/${config.siteId}/redirects`);
    url.searchParams.set("limit", "100");
    if (cursor) url.searchParams.set("cursor", cursor);
    let res: Response;
    try {
      res = await fetchImpl(url, {
        headers: authHeaders,
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      break;
    }
    if (!res.ok) break;
    let payload: {
      items?: Array<{
        sourcePath?: unknown;
        targetPath?: unknown;
        statusCode?: unknown;
      }>;
      nextCursor?: unknown;
    };
    try {
      payload = (await res.json()) as typeof payload;
    } catch {
      break;
    }
    for (const item of payload.items ?? []) {
      if (
        typeof item?.sourcePath === "string" &&
        item.sourcePath.startsWith("/") &&
        typeof item?.targetPath === "string" &&
        item.targetPath.length > 0 &&
        (item.statusCode === 301 ||
          item.statusCode === 302 ||
          item.statusCode === 307 ||
          item.statusCode === 308)
      ) {
        redirects.push({
          sourcePath: item.sourcePath,
          targetPath: item.targetPath,
          statusCode: item.statusCode,
        });
      }
    }
    if (
      typeof payload.nextCursor === "string" &&
      payload.nextCursor.length > 0 &&
      redirects.length < 500
    ) {
      cursor = payload.nextCursor;
    } else {
      break;
    }
  }

  const metadata: ExportMetadata = { distribution, redirects };
  fs.writeFileSync(remoteExportMetaPath(config), JSON.stringify(metadata));
  return metadata;
}

/**
 * Reader input for the Astro build. Remote mode requires a prior
 * syncRemoteReader run (astro.config.mjs performs it before rendering);
 * fixture mode keeps the offline AirPLM demo fully self-contained.
 */
function siteBaseUrlFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const raw = (env.DOCFABRIC_SITE_BASE_URL ?? "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password
    ) {
      return raw.replace(/\/+$/, "");
    }
  } catch {
    return null;
  }
  return null;
}

export function loadReaderSource(
  config: RemoteReaderConfig | null = remoteReaderConfig(),
): ReaderSource {
  const canonicalBaseUrl = siteBaseUrlFromEnv();
  if (!config) {
    const manifest = loadPublicationFixture();
    return {
      mode: "fixture",
      manifest,
      effectiveTheme: null,
      publicationId: manifest.publicationId,
      buildId: null,
      assetPrefix: mountAssetPrefix(managedPrefixFromEnv()),
      mountPrefix: managedPrefixFromEnv(),
      canonicalBaseUrl,
    };
  }
  const cachePath = remoteCachePath(config);
  if (!fs.existsSync(cachePath)) {
    throw new Error(
      `remote reader cache missing at ${cachePath}; run the astro build with DOCFABRIC_SITE_ID/DOCFABRIC_CORE_URL set`,
    );
  }
  const envelope = JSON.parse(
    fs.readFileSync(cachePath, "utf8"),
  ) as PublicationEnvelope;
  checkEnvelope(config, envelope);
  const mountPrefix = managedPrefixFromEnv();
  const exportMeta = readExportMetadata(config);
  return {
    mode: "remote",
    manifest: envelope.manifest,
    effectiveTheme: envelope.effectiveTheme,
    publicationId: envelope.publicationId,
    buildId: envelope.buildId,
    assetPrefix: mountAssetPrefix(mountPrefix, `/${REMOTE_SYNC_DIR}/`),
    mountPrefix,
    canonicalBaseUrl,
    distribution: exportMeta.distribution,
  };
}

function payloadCacheKey(pinned: { path: string; sha256: string }): string {
  return `${pinned.path}\u0000${pinned.sha256}`;
}

/** Read and digest-verify one frozen payload once per Manifest index. A warm
 * entry returns the already-verified bytes without recomputing SHA-256. */
function readPinnedPayload(
  source: ReaderSource,
  pinned: { path: string; sha256: string },
): Buffer {
  const index = manifestIndex(source);
  const key = payloadCacheKey(pinned);
  const cached = index.payloadBytes.get(key);
  if (cached) return cached;
  const memory = source.payloads?.get(pinned.path);
  let bytes: Buffer;
  if (memory) {
    bytes = memory;
  } else {
    const root =
      source.resourceDir ??
      (source.mode === "remote" || source.mode === "private"
        ? path.join(getPublicDir(), REMOTE_SYNC_DIR)
        : getFixtureDirectory());
    const filePath = path.join(root, pinned.path);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Payload does not exist: ${filePath}`);
    }
    bytes = fs.readFileSync(filePath);
  }
  const actual = crypto.createHash("sha256").update(bytes).digest("hex");
  if (actual !== pinned.sha256) {
    throw new Error(`Payload digest mismatch for ${pinned.path}`);
  }
  if (index.payloadBytes.size >= 512) {
    const oldest = index.payloadBytes.keys().next().value;
    if (oldest !== undefined) index.payloadBytes.delete(oldest);
  }
  index.payloadBytes.set(key, bytes);
  return bytes;
}

function faqPayloadCacheKey(faq: PublicationFaq): string {
  return [
    payloadCacheKey(faq.payload),
    faq.projectId,
    faq.faqId,
    String(faq.revision),
    faq.locale.target,
  ].join("\u0000");
}

export function loadFaqPayload(
  source: ReaderSource,
  faq: PublicationFaq,
): FaqPayload {
  const index = manifestIndex(source);
  const key = faqPayloadCacheKey(faq);
  const cached = index.faqPayloads.get(key);
  if (cached) return cached;
  const bytes = readPinnedPayload(source, faq.payload);
  const payload = JSON.parse(bytes.toString("utf8")) as FaqPayload;
  const expectedFaqVersion = source.manifest.version === 3 ? 3 : 1;
  if (
    payload.schema !== "faq-payload" ||
    payload.version !== expectedFaqVersion ||
    (payload.version === 3 &&
      Object.prototype.hasOwnProperty.call(
        payload,
        "applicableProductVersionIds",
      )) ||
    payload.faqId !== faq.faqId ||
    payload.revision !== faq.revision ||
    payload.locale.target !== faq.locale.target ||
    payload.answer?.schema !== "kdoc" ||
    payload.answer?.version !== 1
  ) {
    throw new Error(`FAQ payload identity mismatch for ${faq.payload.path}`);
  }
  index.faqPayloads.set(key, payload);
  return payload;
}

/**
 * Read and digest-verify one frozen API payload; never re-resolves the live
 * Definition. Identity, exact revision metadata and the verbatim document
 * digest/size must all match the manifest entry (P6-T005/T006).
 */
function apiPayloadCacheKey(api: PublicationApi): string {
  return [
    payloadCacheKey(api.payload),
    api.projectId,
    api.apiDefinitionId,
    String(api.definitionRevision),
    api.apiVersion,
    api.title,
    api.locale.target,
  ].join("\u0000");
}

export function loadApiPayload(
  source: ReaderSource,
  api: PublicationApi,
): ApiPayload {
  if (api.payload.mediaType !== "application/json") {
    throw new Error(
      `API payload media type is not application/json: ${api.payload.mediaType}`,
    );
  }
  const index = manifestIndex(source);
  const key = apiPayloadCacheKey(api);
  const cached = index.apiPayloads.get(key);
  if (cached) return cached;
  const bytes = readPinnedPayload(source, api.payload);
  const payload = JSON.parse(bytes.toString("utf8")) as ApiPayload;
  if (payload.schema !== "api-payload" || payload.version !== 1) {
    throw new Error(`API payload schema mismatch for ${api.payload.path}`);
  }
  const identityMatches =
    payload.projectId === api.projectId &&
    payload.apiDefinitionId === api.apiDefinitionId &&
    payload.definitionRevision === api.definitionRevision &&
    payload.apiVersion === api.apiVersion &&
    payload.title === api.title &&
    payload.locale.target === api.locale.target;
  if (!identityMatches) {
    throw new Error(`API payload identity mismatch for ${api.payload.path}`);
  }
  const documentBytes = Buffer.from(payload.document, "utf8");
  const documentSha = crypto
    .createHash("sha256")
    .update(documentBytes)
    .digest("hex");
  if (
    documentSha !== payload.documentSha256 ||
    documentBytes.length !== payload.documentByteSize
  ) {
    throw new Error(`API payload document mismatch for ${api.payload.path}`);
  }
  const contract = payload.contract;
  if (
    !contract ||
    !Array.isArray(contract.operations) ||
    !Array.isArray(contract.schemas) ||
    !Array.isArray(contract.securitySchemes) ||
    !Array.isArray(contract.security) ||
    !Array.isArray(contract.tags) ||
    !Array.isArray(contract.servers) ||
    !Array.isArray(contract.unresolvedReferences)
  ) {
    throw new Error(
      `API payload contract is malformed for ${api.payload.path}`,
    );
  }
  if (
    payload.validationState !== "valid" &&
    payload.validationState !== "warning"
  ) {
    throw new Error(
      `API payload validation state is not publishable for ${api.payload.path}`,
    );
  }
  index.apiPayloads.set(key, payload);
  return payload;
}

/** Verified published asset URL for one manifest resource path. */
export function readerAssetUrl(
  source: ReaderSource,
  resourcePath: string,
): string {
  return `${source.assetPrefix}${resourcePath}`;
}

/** Read and digest-verify a safe <= 2 MiB UTF-8 text file preview. */
export function loadFileTextPreview(
  source: ReaderSource,
  file: PublicationFileDocument,
): string | null {
  if (file.previewKind !== "text" || file.byteSize > 2 * 1024 * 1024) {
    return null;
  }
  try {
    const bytes = readPinnedPayload(source, file.resource);
    if (bytes.length > 2 * 1024 * 1024) return null;
    for (let i = 0; i < bytes.length; i += 1) {
      const b = bytes[i];
      if (b === 0 || (b < 0x20 && b !== 9 && b !== 10 && b !== 13)) {
        return null;
      }
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
