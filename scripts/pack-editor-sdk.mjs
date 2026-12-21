#!/usr/bin/env node
// Packs the 5 standalone @docfabric/kdoc-* frontend SDK packages into offline
// .tgz tarballs (replacing "workspace:*" with a real semver) and optionally
// builds a self-contained single-package @docfabric/kdoc-editor-bundle tarball.
//
// Usage:
//   pnpm pack:editor-sdk
//   node scripts/pack-editor-sdk.mjs --out-dir dist/editor-sdk --version 0.1.0 --bundle
//   node scripts/pack-editor-sdk.mjs --skip-build --bundle
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "./editor-sdk/args.mjs";
import { packBundlePackage } from "./editor-sdk/bundle.mjs";
import { SDK_PACKAGES, runCommand } from "./editor-sdk/common.mjs";
import { packIndividualPackage } from "./editor-sdk/individual.mjs";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

function main() {
  const { outDir, version, bundle, skipBuild } = parseArgs(
    process.argv.slice(2),
    repoRoot,
  );

  if (!skipBuild) {
    for (const pkgDirName of SDK_PACKAGES) {
      console.log(`building packages/${pkgDirName}...`);
      runCommand(
        "pnpm",
        ["--dir", path.join(repoRoot, "packages", pkgDirName), "run", "build"],
        repoRoot,
      );
    }
  }

  fs.mkdirSync(outDir, { recursive: true });
  // Remove stale .tgz artifacts in target dir so manifest reflects this run only.
  for (const name of fs.readdirSync(outDir)) {
    if (name.endsWith(".tgz") && name.startsWith("docfabric-kdoc-")) {
      fs.unlinkSync(path.join(outDir, name));
    }
  }

  const stagingRoot = path.join(outDir, ".staging");
  fs.rmSync(stagingRoot, { recursive: true, force: true });
  fs.mkdirSync(stagingRoot, { recursive: true });

  const packages = [];
  let bundleArtifact = null;
  try {
    for (const pkgDirName of SDK_PACKAGES) {
      const packed = packIndividualPackage(
        repoRoot,
        pkgDirName,
        stagingRoot,
        outDir,
        version,
      );
      packages.push(packed);
      console.log(`packed ${packed.tarball} (${packed.bytes} bytes)`);
    }
    if (bundle) {
      bundleArtifact = packBundlePackage(
        repoRoot,
        stagingRoot,
        outDir,
        version,
      );
      console.log(
        `packed ${bundleArtifact.tarball} (${bundleArtifact.bytes} bytes)`,
      );
    }
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }

  const manifest = {
    version,
    packages,
    ...(bundleArtifact ? { bundle: bundleArtifact } : {}),
  };
  fs.writeFileSync(
    path.join(outDir, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  console.log(
    `wrote ${path.relative(repoRoot, path.join(outDir, "manifest.json"))}`,
  );
}

main();
