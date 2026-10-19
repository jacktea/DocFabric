import fs from "node:fs";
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
