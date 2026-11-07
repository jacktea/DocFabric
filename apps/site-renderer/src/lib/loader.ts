import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import type {
  PublicationManifest,
  AssetBinding,
  SnippetBinding,
  DocumentBinding,
  ApiBinding,
  PublicationSnippet,
  PublicationAsset,
  PublicationFaq,
  FaqPayload,
  ThemeTokens,
} from "../types";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Find repository root from apps/site-renderer/src/lib/
export function getRepositoryRoot(): string {
  let dir = __dirname;
  while (dir !== path.dirname(dir)) {
    if (
      fs.existsSync(path.join(dir, "pnpm-workspace.yaml")) &&
      fs.existsSync(path.join(dir, "package.json"))
    ) {
      return dir;
    }
    dir = path.dirname(dir);
  }
  return path.resolve(__dirname, "../../../..");
}

export function getFixtureDirectory(): string {
  return path.join(
    getRepositoryRoot(),
    "packages/publication-schema/fixtures/airplm",
  );
}

/** Built site's public directory; published resources are synced under it. */
export function getPublicDir(): string {
  return path.join(getRepositoryRoot(), "apps/site-renderer/public");
}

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
}

export function resolveAsset(
  manifest: PublicationManifest,
  binding: AssetBinding,
): { asset: PublicationAsset; effectiveAltText: string; src: string } {
  const asset = manifest.assets.find(
    (a) => a.assetId === binding.assetId && a.version === binding.version,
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
  const snippet = manifest.snippets.find(
    (s) =>
      s.snippetId === binding.snippetId &&
      s.revision === binding.revision &&
      s.locale === binding.locale,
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
  const targetDoc = manifest.documents.find(
    (d) =>
      d.documentId === binding.documentId &&
      d.locale.target === binding.targetLocale,
  );
  if (!targetDoc) return null;
  const route = blockId ? `${targetDoc.route}#${blockId}` : targetDoc.route;
  return { route, title: targetDoc.title };
}

export function resolveApiRef(
  manifest: PublicationManifest,
  binding: ApiBinding,
): { route: string; title: string } | null {
  const targetApi = manifest.apis.find(
    (a) =>
      a.apiDefinitionId === binding.apiDefinitionId &&
      a.definitionRevision === binding.definitionRevision &&
      a.locale.target === binding.targetLocale,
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
  mode: "fixture" | "remote";
  manifest: PublicationManifest;
  /** Full publication theme; null only in offline fixture mode. */
  effectiveTheme: ThemeTokens | null;
  publicationId: string;
  buildId: string | null;
  /** URL prefix under which verified published assets are served. */
  assetPrefix: string;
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
  if (!siteId && !coreBaseUrl) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(siteId) || !coreBaseUrl) {
    throw new Error(
      "DOCFABRIC_SITE_ID/DOCFABRIC_CORE_URL set incompletely; both are required for the real reader mode",
    );
  }
  return { siteId, coreBaseUrl };
}

/** Directory (under public/) receiving digest-verified published assets. */
export const REMOTE_SYNC_DIR = "publication";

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

/** Defensive structural checks before rendering; the frozen Publication V1
 * schema + snapshot-integrity chain stays the formal authority and is applied
 * to the same envelope by the verification harness. */
function checkEnvelope(
  config: RemoteReaderConfig,
  envelope: PublicationEnvelope,
): void {
  const m = envelope.manifest;
  const fail = (message: string): never => {
    throw new Error(`Public publication rejected: ${message}`);
  };
  if (m.schema !== "publication" || m.version !== 1) fail("schema/version");
  if (m.publicationId !== envelope.publicationId)
    fail("publicationId mismatch");
  if (m.site?.siteId !== config.siteId || envelope.siteId !== config.siteId) {
    fail("site mismatch");
  }
  if (m.site?.access?.mode !== "public") fail("access mode is not public");
  if (m.apis?.length) {
    fail("API sources are not part of V1 builds");
  }
  if (
    !Array.isArray(m.documents) ||
    !Array.isArray(m.assets) ||
    !Array.isArray(m.faqs)
  ) {
    fail("missing documents/assets/faqs arrays");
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
    const expected = asset.resource;
    const resourceResponse = await fetchImpl(
      `${base}/public/sites/${config.siteId}/publication/resources?path=${encodeURIComponent(expected.path)}`,
      { headers: { accept: "application/json" } },
    );
    if (!resourceResponse.ok) {
      throw new Error(
        `public resource read failed: HTTP ${resourceResponse.status} for ${expected.path}`,
      );
    }
    const content = (await resourceResponse.json()) as {
      sha256: string;
      content: string;
    };
    const bytes = Buffer.from(content.content, "base64");
    const actual = crypto.createHash("sha256").update(bytes).digest("hex");
    if (actual !== expected.sha256 || actual !== content.sha256) {
      throw new Error(`resource digest mismatch for ${expected.path}`);
    }
    const destination = path.join(syncRoot, expected.path);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, bytes);
  }
  for (const faq of envelope.manifest.faqs) {
    const expected = faq.payload;
    const resourceResponse = await fetchImpl(
      `${base}/public/sites/${config.siteId}/publication/resources?path=${encodeURIComponent(expected.path)}`,
      { headers: { accept: "application/json" } },
    );
    if (!resourceResponse.ok) {
      throw new Error(
        `public FAQ payload read failed: HTTP ${resourceResponse.status} for ${expected.path}`,
      );
    }
    const content = (await resourceResponse.json()) as {
      sha256: string;
      content: string;
    };
    const bytes = Buffer.from(content.content, "base64");
    const actual = crypto.createHash("sha256").update(bytes).digest("hex");
    if (actual !== expected.sha256 || actual !== content.sha256) {
      throw new Error(`FAQ payload digest mismatch for ${expected.path}`);
    }
    const destination = path.join(syncRoot, expected.path);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, bytes);
  }
  fs.writeFileSync(remoteCachePath(config), JSON.stringify(envelope));
}

/**
 * Reader input for the Astro build. Remote mode requires a prior
 * syncRemoteReader run (astro.config.mjs performs it before rendering);
 * fixture mode keeps the offline AirPLM demo fully self-contained.
 */
export function loadReaderSource(
  config: RemoteReaderConfig | null = remoteReaderConfig(),
): ReaderSource {
  if (!config) {
    const manifest = loadPublicationFixture();
    return {
      mode: "fixture",
      manifest,
      effectiveTheme: null,
      publicationId: manifest.publicationId,
      buildId: null,
      assetPrefix: "/",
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
  return {
    mode: "remote",
    manifest: envelope.manifest,
    effectiveTheme: envelope.effectiveTheme,
    publicationId: envelope.publicationId,
    buildId: envelope.buildId,
    assetPrefix: `/${REMOTE_SYNC_DIR}/`,
  };
}

/** Read and digest-verify one frozen FAQ payload; never re-resolves Core. */
export function loadFaqPayload(
  source: ReaderSource,
  faq: PublicationFaq,
): FaqPayload {
  const root =
    source.mode === "remote"
      ? path.join(getPublicDir(), REMOTE_SYNC_DIR)
      : getFixtureDirectory();
  const filePath = path.join(root, faq.payload.path);
  if (!fs.existsSync(filePath)) {
    throw new Error(`FAQ payload does not exist: ${filePath}`);
  }
  const bytes = fs.readFileSync(filePath);
  const actual = crypto.createHash("sha256").update(bytes).digest("hex");
  if (actual !== faq.payload.sha256) {
    throw new Error(`FAQ payload digest mismatch for ${faq.payload.path}`);
  }
  const payload = JSON.parse(bytes.toString("utf8")) as FaqPayload;
  if (
    payload.schema !== "faq-payload" ||
    payload.version !== 1 ||
    payload.faqId !== faq.faqId ||
    payload.revision !== faq.revision ||
    payload.locale.target !== faq.locale.target ||
    payload.answer?.schema !== "kdoc" ||
    payload.answer?.version !== 1
  ) {
    throw new Error(`FAQ payload identity mismatch for ${faq.payload.path}`);
  }
  return payload;
}

/** Verified published asset URL for one manifest resource path. */
export function readerAssetUrl(
  source: ReaderSource,
  resourcePath: string,
): string {
  return `${source.assetPrefix}${resourcePath}`;
}
