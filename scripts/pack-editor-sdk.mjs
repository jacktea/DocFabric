#!/usr/bin/env node
// Packs the 5 standalone @docfabric/kdoc-* frontend SDK packages into offline
// .tgz tarballs (replacing "workspace:*" with a real semver) and optionally
// builds a self-contained single-package @docfabric/kdoc-editor-bundle tarball.
//
// Usage:
//   pnpm pack:editor-sdk
//   node scripts/pack-editor-sdk.mjs --out-dir dist/editor-sdk --version 0.1.0 --bundle
//   node scripts/pack-editor-sdk.mjs --skip-build --bundle
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const SDK_PACKAGES = [
  "kdoc-markdown",
  "kdoc-tiptap",
  "kdoc-renderer",
  "kdoc-diff",
  "kdoc-editor",
];

/** @param {string[]} argv */
function parseArgs(argv) {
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

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {string} cwd
 */
function runCommand(cmd, args, cwd) {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (res.status !== 0) {
    const detail = [res.stdout, res.stderr].filter(Boolean).join("\n");
    throw new Error(
      `Command failed (${cmd} ${args.join(" ")}) in ${cwd}:\n${detail}`,
    );
  }
  return res.stdout.trim();
}

/** @param {string} filePath */
function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

/** @param {string} filePath */
function sha256File(filePath) {
  const hash = createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

/**
 * @param {string} src
 * @param {string} dest
 */
function copyEntry(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.cpSync(src, dest, { recursive: true });
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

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
 * @param {Record<string, any>} pkgJson
 * @param {string} pkgLabel
 */
function assertNoWorkspaceSpecifiers(pkgJson, pkgLabel) {
  for (const field of [
    "dependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const deps = pkgJson[field];
    if (!deps) continue;
    for (const [name, spec] of Object.entries(deps)) {
      if (typeof spec === "string" && spec.includes("workspace:")) {
        throw new Error(
          `${pkgLabel} still contains workspace specifier in ${field}.${name}: ${spec}`,
        );
      }
    }
  }
}

/**
 * @param {string} pkgDirName
 * @param {string} stagingRoot
 * @param {string} outDir
 * @param {string} version
 */
function packIndividualPackage(pkgDirName, stagingRoot, outDir, version) {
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

function buildExportTargetMap() {
  const map = new Map();
  for (const pkgDirName of SDK_PACKAGES) {
    const pkgRoot = path.join(repoRoot, "packages", pkgDirName);
    const pkgJson = readJson(path.join(pkgRoot, "package.json"));
    for (const [subpath, target] of Object.entries(pkgJson.exports ?? {})) {
      const fullSpecifier =
        subpath === "."
          ? pkgJson.name
          : `${pkgJson.name}/${subpath.replace(/^\.\//, "")}`;
      if (typeof target === "string") {
        const relInsideDist = target.replace(/^\.\/dist\//, "");
        map.set(fullSpecifier, {
          js: path.posix.join(pkgDirName, relInsideDist),
          dts: path.posix.join(pkgDirName, relInsideDist),
        });
      } else if (target && typeof target === "object") {
        const importRel = target.import.replace(/^\.\/dist\//, "");
        const typesRel = (target.types ?? target.import).replace(
          /^\.\/dist\//,
          "",
        );
        map.set(fullSpecifier, {
          js: path.posix.join(pkgDirName, importRel),
          dts: path.posix.join(pkgDirName, typesRel),
        });
      }
    }
  }
  return map;
}

/**
 * @param {string} fromFileRel
 * @param {string} targetRel
 */
function toPosixRelativeImport(fromFileRel, targetRel) {
  const fromDir = path.posix.dirname(fromFileRel);
  let rel = path.posix.relative(fromDir, targetRel);
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
}

/**
 * @param {string} filePath
 * @param {string} fileRel
 * @param {Map<string, { js: string; dts: string }>} exportMap
 */
function rewriteBundleImportsInFile(filePath, fileRel, exportMap) {
  const isDts = fileRel.endsWith(".d.ts");
  const original = fs.readFileSync(filePath, "utf8");
  if (!original.includes("@docfabric/kdoc-")) return;

  /** @param {string} spec */
  const replaceSpec = (spec) => {
    const entry = exportMap.get(spec);
    if (!entry) return spec;
    const targetRel = isDts ? entry.dts : entry.js;
    return toPosixRelativeImport(fileRel, targetRel);
  };

  let next = original.replace(
    /(\bfrom\s+["'])(@docfabric\/kdoc-[a-z0-9-]+(?:\/[a-z0-9._/-]+)?)(["'])/g,
    (_m, pre, spec, post) => `${pre}${replaceSpec(spec)}${post}`,
  );
  next = next.replace(
    /(\bimport\s+["'])(@docfabric\/kdoc-[a-z0-9-]+(?:\/[a-z0-9._/-]+)?)(["'])/g,
    (_m, pre, spec, post) => `${pre}${replaceSpec(spec)}${post}`,
  );
  next = next.replace(
    /(\bimport\(\s*["'])(@docfabric\/kdoc-[a-z0-9-]+(?:\/[a-z0-9._/-]+)?)(["']\s*\))/g,
    (_m, pre, spec, post) => `${pre}${replaceSpec(spec)}${post}`,
  );

  // Guard against any unrewritten runtime/type import statement referencing internal @docfabric/kdoc-*
  const leftover =
    /(?:\bfrom\s+|\bimport\s+|\bimport\(\s*)["'](@docfabric\/kdoc-[^"']+)["']/.exec(
      next,
    );
  if (leftover) {
    throw new Error(
      `Unrewritten internal import "${leftover[1]}" in bundle file ${fileRel}`,
    );
  }

  if (next !== original) {
    fs.writeFileSync(filePath, next);
  }
}

/**
 * @param {string} dir
 * @param {string} [baseDir]
 * @returns {Array<{ full: string; rel: string }>}
 */
function walkFiles(dir, baseDir = dir) {
  /** @type {Array<{ full: string; rel: string }>} */
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, baseDir));
    } else if (entry.isFile()) {
      out.push({
        full,
        rel: path.relative(baseDir, full).split(path.sep).join("/"),
      });
    }
  }
  return out;
}

/**
 * @param {string} stagingRoot
 * @param {string} outDir
 * @param {string} version
 */
function packBundlePackage(stagingRoot, outDir, version) {
  const bundleStage = path.join(stagingRoot, "kdoc-editor-bundle");
  const bundleDist = path.join(bundleStage, "dist");
  fs.rmSync(bundleStage, { recursive: true, force: true });
  fs.mkdirSync(bundleDist, { recursive: true });

  /** @type {Record<string, string>} */
  const mergedDeps = {};
  /** @type {Record<string, string>} */
  const mergedPeers = {};
  const exportMap = buildExportTargetMap();

  for (const pkgDirName of SDK_PACKAGES) {
    const pkgRoot = path.join(repoRoot, "packages", pkgDirName);
    const srcPkg = readJson(path.join(pkgRoot, "package.json"));
    fs.cpSync(path.join(pkgRoot, "dist"), path.join(bundleDist, pkgDirName), {
      recursive: true,
    });
    for (const [dep, spec] of Object.entries(srcPkg.dependencies ?? {})) {
      if (dep.startsWith("@docfabric/kdoc-")) continue;
      if (mergedDeps[dep] && mergedDeps[dep] !== spec) {
        throw new Error(
          `Conflicting external dependency version for ${dep}: ${mergedDeps[dep]} vs ${spec}`,
        );
      }
      mergedDeps[dep] = spec;
    }
    for (const [peer, spec] of Object.entries(srcPkg.peerDependencies ?? {})) {
      if (!mergedPeers[peer]) mergedPeers[peer] = spec;
    }
  }

  for (const { full, rel } of walkFiles(bundleDist)) {
    if (rel.endsWith(".js") || rel.endsWith(".d.ts")) {
      rewriteBundleImportsInFile(full, rel, exportMap);
    }
  }

  const bundleExports = {
    ".": {
      types: "./dist/kdoc-editor/index.d.ts",
      import: "./dist/kdoc-editor/index.js",
    },
    "./editor": {
      types: "./dist/kdoc-editor/index.d.ts",
      import: "./dist/kdoc-editor/index.js",
    },
    "./editor/core": {
      types: "./dist/kdoc-editor/core/index.d.ts",
      import: "./dist/kdoc-editor/core/index.js",
    },
    "./editor/react": {
      types: "./dist/kdoc-editor/react/index.d.ts",
      import: "./dist/kdoc-editor/react/index.js",
    },
    "./editor/vanilla": {
      types: "./dist/kdoc-editor/vanilla/index.d.ts",
      import: "./dist/kdoc-editor/vanilla/index.js",
    },
    "./editor/web-component": {
      types: "./dist/kdoc-editor/web-component/index.d.ts",
      import: "./dist/kdoc-editor/web-component/index.js",
    },
    "./styles.css": "./dist/kdoc-editor/styles.css",
    "./theme.css": "./dist/kdoc-editor/theme.css",
    "./editor/styles.css": "./dist/kdoc-editor/styles.css",
    "./editor/theme.css": "./dist/kdoc-editor/theme.css",
    "./diff": {
      types: "./dist/kdoc-diff/index.d.ts",
      import: "./dist/kdoc-diff/index.js",
    },
    "./diff/core": {
      types: "./dist/kdoc-diff/core/index.d.ts",
      import: "./dist/kdoc-diff/core/index.js",
    },
    "./diff/vanilla": {
      types: "./dist/kdoc-diff/vanilla/index.d.ts",
      import: "./dist/kdoc-diff/vanilla/index.js",
    },
    "./diff/web-component": {
      types: "./dist/kdoc-diff/web-component/index.d.ts",
      import: "./dist/kdoc-diff/web-component/index.js",
    },
    "./diff/styles.css": "./dist/kdoc-diff/styles.css",
    "./renderer": {
      types: "./dist/kdoc-renderer/index.d.ts",
      import: "./dist/kdoc-renderer/index.js",
    },
    "./renderer/html": {
      types: "./dist/kdoc-renderer/htmlCodec.d.ts",
      import: "./dist/kdoc-renderer/htmlCodec.js",
    },
    "./renderer/resource": {
      types: "./dist/kdoc-renderer/resourceAdapter.d.ts",
      import: "./dist/kdoc-renderer/resourceAdapter.js",
    },
    "./renderer/markdown": {
      types: "./dist/kdoc-renderer/markdown.d.ts",
      import: "./dist/kdoc-renderer/markdown.js",
    },
    "./renderer/styles.css": "./dist/kdoc-renderer/styles.css",
    "./tiptap": {
      types: "./dist/kdoc-tiptap/index.d.ts",
      import: "./dist/kdoc-tiptap/index.js",
    },
    "./markdown": {
      types: "./dist/kdoc-markdown/index.d.ts",
      import: "./dist/kdoc-markdown/index.js",
    },
    "./markdown/primitives": {
      types: "./dist/kdoc-markdown/primitives.d.ts",
      import: "./dist/kdoc-markdown/primitives.js",
    },
    "./markdown/containers": {
      types: "./dist/kdoc-markdown/containers.d.ts",
      import: "./dist/kdoc-markdown/containers.js",
    },
  };

  const bundlePkg = {
    name: "@docfabric/kdoc-editor-bundle",
    version,
    type: "module",
    description:
      "Single-package offline bundle of @docfabric/kdoc-{editor,diff,renderer,tiptap,markdown} with precompiled CSS and KaTeX .woff2 fonts.",
    types: "./dist/kdoc-editor/index.d.ts",
    exports: bundleExports,
    files: ["dist", "README.md"],
    dependencies: Object.fromEntries(
      Object.entries(mergedDeps).sort(([a], [b]) => a.localeCompare(b, "en")),
    ),
    peerDependencies: Object.fromEntries(
      Object.entries(mergedPeers).sort(([a], [b]) => a.localeCompare(b, "en")),
    ),
  };

  assertNoWorkspaceSpecifiers(bundlePkg, bundlePkg.name);
  fs.writeFileSync(
    path.join(bundleStage, "package.json"),
    JSON.stringify(bundlePkg, null, 2) + "\n",
  );
  fs.writeFileSync(
    path.join(bundleStage, "README.md"),
    [
      "# @docfabric/kdoc-editor-bundle",
      "",
      `Version: \`${version}\``,
      "",
      "Single-package bundle containing `@docfabric/kdoc-editor`, `@docfabric/kdoc-diff`, `@docfabric/kdoc-renderer`, `@docfabric/kdoc-tiptap`, and `@docfabric/kdoc-markdown`, plus precompiled CSS (flattened `@import`) and KaTeX `.woff2` fonts.",
      "",
      "## Quick Usage",
      "",
      "```tsx",
      'import { KdocEditor } from "@docfabric/kdoc-editor-bundle";',
      'import "@docfabric/kdoc-editor-bundle/styles.css";',
      'import { KdocDiffView, mergeKdocDiff } from "@docfabric/kdoc-editor-bundle/diff";',
      'import "@docfabric/kdoc-editor-bundle/diff/styles.css";',
      "```",
      "",
    ].join("\n"),
  );

  const tarballName = runCommand(
    "npm",
    ["pack", "--pack-destination", outDir],
    bundleStage,
  )
    .split(/\r?\n/)
    .at(-1);
  if (!tarballName) {
    throw new Error("npm pack returned no filename for bundle");
  }
  const tarballPath = path.join(outDir, tarballName);
  return {
    name: bundlePkg.name,
    version,
    tarball: tarballName,
    bytes: fs.statSync(tarballPath).size,
    sha256: sha256File(tarballPath),
  };
}

function main() {
  const { outDir, version, bundle, skipBuild } = parseArgs(
    process.argv.slice(2),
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
        pkgDirName,
        stagingRoot,
        outDir,
        version,
      );
      packages.push(packed);
      console.log(`packed ${packed.tarball} (${packed.bytes} bytes)`);
    }
    if (bundle) {
      bundleArtifact = packBundlePackage(stagingRoot, outDir, version);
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
