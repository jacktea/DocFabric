// Staging and packing one standalone @docfabric/kdoc-* package tarball.
import fs from "node:fs";
import path from "node:path";
import {
  assertNoWorkspaceSpecifiers,
  copyEntry,
  readJson,
  runCommand,
  sha256File,
} from "./common.mjs";

/**
 * @param {Record<string, string> | undefined} depMap
 * @param {string} version
 * @returns {Record<string, string> | undefined}
 */
function replaceWorkspaceDeps(depMap, version) {
  if (!depMap || typeof depMap !== "object") return undefined;
  /** @type {Record<string, string>} */
  const out = {};
  for (const [name, spec] of Object.entries(depMap)) {
    if (typeof spec === "string" && spec.startsWith("workspace:")) {
      const range = spec.slice("workspace:".length);
      if (
        range === "*" ||
        range === "" ||
        range === "=" ||
        range === "^" ||
        range === "~"
      ) {
        out[name] = version;
      } else {
        out[name] = range;
      }
    } else {
      out[name] = spec;
    }
  }
  return out;
}

/**
 * @param {string} repoRoot
 * @param {string} pkgDirName
 * @param {string} stagingRoot
 * @param {string} outDir
 * @param {string} version
 */
export function packIndividualPackage(
  repoRoot,
  pkgDirName,
  stagingRoot,
  outDir,
  version,
) {
  const pkgRoot = path.join(repoRoot, "packages", pkgDirName);
  const srcPkg = readJson(path.join(pkgRoot, "package.json"));
  const filesList = Array.isArray(srcPkg.files) ? srcPkg.files : ["dist"];
  const stageDir = path.join(stagingRoot, pkgDirName);
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  for (const rel of filesList) {
    const srcPath = path.join(pkgRoot, rel);
    if (!fs.existsSync(srcPath)) {
      throw new Error(
        `Missing declared file entry "${rel}" in packages/${pkgDirName}. Run build first.`,
      );
    }
    copyEntry(srcPath, path.join(stageDir, rel));
  }

  const nextPkg = {
    name: srcPkg.name,
    version,
    type: srcPkg.type ?? "module",
    ...(srcPkg.description ? { description: srcPkg.description } : {}),
    ...(srcPkg.types ? { types: srcPkg.types } : {}),
    ...(srcPkg.exports ? { exports: srcPkg.exports } : {}),
    files: filesList,
    ...(srcPkg.dependencies
      ? { dependencies: replaceWorkspaceDeps(srcPkg.dependencies, version) }
      : {}),
    ...(srcPkg.peerDependencies
      ? {
          peerDependencies: replaceWorkspaceDeps(
            srcPkg.peerDependencies,
            version,
          ),
        }
      : {}),
    ...(srcPkg.peerDependenciesMeta
      ? { peerDependenciesMeta: srcPkg.peerDependenciesMeta }
      : {}),
    ...(srcPkg.optionalDependencies
      ? {
          optionalDependencies: replaceWorkspaceDeps(
            srcPkg.optionalDependencies,
            version,
          ),
        }
      : {}),
  };

  assertNoWorkspaceSpecifiers(nextPkg, srcPkg.name);
  fs.writeFileSync(
    path.join(stageDir, "package.json"),
    JSON.stringify(nextPkg, null, 2) + "\n",
  );

  const tarballName = runCommand(
    "npm",
    ["pack", "--pack-destination", outDir],
    stageDir,
  )
    .split(/\r?\n/)
    .at(-1);
  if (!tarballName) {
    throw new Error(`npm pack returned no filename for ${srcPkg.name}`);
  }
  const tarballPath = path.join(outDir, tarballName);
  const size = fs.statSync(tarballPath).size;
  return {
    name: srcPkg.name,
    version,
    tarball: tarballName,
    bytes: size,
    sha256: sha256File(tarballPath),
  };
}
