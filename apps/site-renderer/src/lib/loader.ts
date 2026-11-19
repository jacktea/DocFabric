import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { mountAssetPrefix } from "./routes.ts";
import type {
  PublicationManifest,
  AssetBinding,
  SnippetBinding,
  DocumentBinding,
  ApiBinding,
  PublicationSnippet,
  PublicationAsset,
  PublicationApi,
  PublicationFaq,
  PublicationReaderLink,
  FaqPayload,
  ApiPayload,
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
  /** Reader V2 opaque entries keyed by absolute manifest pointer. */
  links?: Map<string, PublicationReaderLink>;
  /** Managed entrypoint prefix the Site is mounted under (P3-T021). */
  mountPrefix?: string;
  /** P3-T022: served by the managed runtime, so the reader page uses the
   * same-origin `_gateway`/`_auth` endpoints and no Core identity in HTML. */
  managed?: boolean;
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

export function readerLinkMap(
  links: PublicationReaderLink[] | undefined,
): Map<string, PublicationReaderLink> {
  const map = new Map<string, PublicationReaderLink>();
  for (const link of links ?? []) map.set(link.pointer, link);
  return map;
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

/** Directory (under public/) receiving digest-verified published assets. */
export const REMOTE_SYNC_DIR = "publication";

interface PublicationEnvelope {
  siteId: string;
  publicationId: string;
  buildId: string;
  manifest: PublicationManifest;
  effectiveTheme: ThemeTokens;
  links?: PublicationReaderLink[];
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
  if (
    !Array.isArray(m.documents) ||
    !Array.isArray(m.assets) ||
    !Array.isArray(m.faqs) ||
    !Array.isArray(m.apis)
  ) {
    fail("missing documents/assets/faqs/apis arrays");
  }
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
  if (envelope.links !== undefined) {
    if (!Array.isArray(envelope.links)) fail("malformed reader links");
    for (const link of envelope.links) {
      if (
        !link ||
        typeof link.pointer !== "string" ||
        !/^\/(documents|snippets)\/(0|[1-9][0-9]*)\/body(\/content\/(0|[1-9][0-9]*))+$/.test(
          link.pointer,
        ) ||
        typeof link.handle !== "string" ||
        !/^[a-f0-9]{64}$/.test(link.handle) ||
        (link.runCount !== undefined &&
          (!Number.isInteger(link.runCount) || link.runCount < 1))
      ) {
        fail("malformed reader link");
      }
    }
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
  for (const api of envelope.manifest.apis) {
    const expected = api.payload;
    const resourceResponse = await fetchImpl(
      `${base}/public/sites/${config.siteId}/publication/resources?path=${encodeURIComponent(expected.path)}`,
      { headers: { accept: "application/json" } },
    );
    if (!resourceResponse.ok) {
      throw new Error(
        `public API payload read failed: HTTP ${resourceResponse.status} for ${expected.path}`,
      );
    }
    const content = (await resourceResponse.json()) as {
      sha256: string;
      content: string;
    };
    const bytes = Buffer.from(content.content, "base64");
    const actual = crypto.createHash("sha256").update(bytes).digest("hex");
    if (actual !== expected.sha256 || actual !== content.sha256) {
      throw new Error(`API payload digest mismatch for ${expected.path}`);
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
      assetPrefix: mountAssetPrefix(managedPrefixFromEnv()),
      links: new Map(),
      mountPrefix: managedPrefixFromEnv(),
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
  return {
    mode: "remote",
    manifest: envelope.manifest,
    effectiveTheme: envelope.effectiveTheme,
    publicationId: envelope.publicationId,
    buildId: envelope.buildId,
    assetPrefix: mountAssetPrefix(mountPrefix, `/${REMOTE_SYNC_DIR}/`),
    links: readerLinkMap(envelope.links),
    mountPrefix,
  };
}

/** Read and digest-verify one frozen payload; never re-resolves Core. */
function readPinnedPayload(
  source: ReaderSource,
  pinned: { path: string; sha256: string },
): Buffer {
  const memory = source.payloads?.get(pinned.path);
  if (memory) {
    const actual = crypto.createHash("sha256").update(memory).digest("hex");
    if (actual !== pinned.sha256) {
      throw new Error(`Payload digest mismatch for ${pinned.path}`);
    }
    return memory;
  }
  const root =
    source.mode === "remote" || source.mode === "private"
      ? path.join(getPublicDir(), REMOTE_SYNC_DIR)
      : getFixtureDirectory();
  const filePath = path.join(root, pinned.path);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Payload does not exist: ${filePath}`);
  }
  const bytes = fs.readFileSync(filePath);
  const actual = crypto.createHash("sha256").update(bytes).digest("hex");
  if (actual !== pinned.sha256) {
    throw new Error(`Payload digest mismatch for ${pinned.path}`);
  }
  return bytes;
}

export function loadFaqPayload(
  source: ReaderSource,
  faq: PublicationFaq,
): FaqPayload {
  const bytes = readPinnedPayload(source, faq.payload);
  const decoded = JSON.parse(bytes.toString("utf8")) as Record<string, any>;
  let payload: FaqPayload;
  let links: PublicationReaderLink[] | undefined;
  if (
    decoded?.schema === "faq-payload" &&
    decoded.version === 2 &&
    decoded.payload &&
    Array.isArray(decoded.links)
  ) {
    payload = decoded.payload as FaqPayload;
    links = decoded.links as PublicationReaderLink[];
  } else {
    payload = decoded as FaqPayload;
  }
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
  if (links !== undefined) {
    for (const link of links) {
      if (
        !link ||
        typeof link.pointer !== "string" ||
        !/^\/answer(\/content\/(0|[1-9][0-9]*))+$/.test(link.pointer) ||
        typeof link.handle !== "string" ||
        !/^[a-f0-9]{64}$/.test(link.handle)
      ) {
        throw new Error(
          `FAQ payload link is malformed for ${faq.payload.path}`,
        );
      }
    }
    payload.links = links;
  }
  return payload;
}

/**
 * Read and digest-verify one frozen API payload; never re-resolves the live
 * Definition. Identity, exact revision metadata and the verbatim document
 * digest/size must all match the manifest entry (P6-T005/T006).
 */
export function loadApiPayload(
  source: ReaderSource,
  api: PublicationApi,
): ApiPayload {
  if (api.payload.mediaType !== "application/json") {
    throw new Error(
      `API payload media type is not application/json: ${api.payload.mediaType}`,
    );
  }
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
  return payload;
}

/** Verified published asset URL for one manifest resource path. */
export function readerAssetUrl(
  source: ReaderSource,
  resourcePath: string,
): string {
  return `${source.assetPrefix}${resourcePath}`;
}
