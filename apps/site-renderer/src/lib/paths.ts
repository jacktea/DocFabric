// Filesystem anchors shared by the reader loader, the Manifest index and the
// pinned-payload cache. Kept in a leaf module so these helpers never pull the
// whole loader (and its manifest/route dependencies) into a cycle.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

/** Directory (under public/) receiving digest-verified published assets. */
export const REMOTE_SYNC_DIR = "publication";
