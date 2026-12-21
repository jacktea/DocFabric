// CLI argument parsing for scripts/pack-editor-sdk.mjs.
import path from "node:path";

/**
 * @param {string[]} argv
 * @param {string} repoRoot
 */
export function parseArgs(argv, repoRoot) {
  let outDir = path.join(repoRoot, "dist/editor-sdk");
  let version = "0.1.0";
  let bundle = false;
  let skipBuild = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--out-dir" && argv[i + 1]) {
      outDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "--version" && argv[i + 1]) {
      version = argv[i + 1];
      i += 1;
    } else if (arg === "--bundle") {
      bundle = true;
    } else if (arg === "--skip-build") {
      skipBuild = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/pack-editor-sdk.mjs [--out-dir <dir>] [--version <semver>] [--bundle] [--skip-build]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid semver version: ${version}`);
  }
  return { outDir, version, bundle, skipBuild };
}
