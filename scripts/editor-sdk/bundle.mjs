// Self-contained single-package @docfabric/kdoc-editor-bundle assembly.
import fs from "node:fs";
import path from "node:path";
import {
  SDK_PACKAGES,
  assertNoWorkspaceSpecifiers,
  readJson,
  runCommand,
  sha256File,
} from "./common.mjs";

/** @param {string} repoRoot */
function buildExportTargetMap(repoRoot) {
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

function buildBundleExports() {
  /**
   * @param {string} name
   * @param {string} sub
   */
  const pkg = (name, sub) => {
    const base = `./dist/${name}`;
    return {
      types: `${base}/${sub}.d.ts`,
      import: `${base}/${sub}.js`,
    };
  };
  return {
    ".": pkg("kdoc-editor", "index"),
    "./editor": pkg("kdoc-editor", "index"),
    "./editor/core": pkg("kdoc-editor", "core/index"),
    "./editor/react": pkg("kdoc-editor", "react/index"),
    "./editor/vanilla": pkg("kdoc-editor", "vanilla/index"),
    "./editor/web-component": pkg("kdoc-editor", "web-component/index"),
    "./styles.css": "./dist/kdoc-editor/styles.css",
    "./theme.css": "./dist/kdoc-editor/theme.css",
    "./editor/styles.css": "./dist/kdoc-editor/styles.css",
    "./editor/theme.css": "./dist/kdoc-editor/theme.css",
    "./diff": pkg("kdoc-diff", "index"),
    "./diff/core": pkg("kdoc-diff", "core/index"),
    "./diff/vanilla": pkg("kdoc-diff", "vanilla/index"),
    "./diff/web-component": pkg("kdoc-diff", "web-component/index"),
    "./diff/styles.css": "./dist/kdoc-diff/styles.css",
    "./renderer": pkg("kdoc-renderer", "index"),
    "./renderer/html": pkg("kdoc-renderer", "htmlCodec"),
    "./renderer/resource": pkg("kdoc-renderer", "resourceAdapter"),
    "./renderer/markdown": pkg("kdoc-renderer", "markdown"),
    "./renderer/styles.css": "./dist/kdoc-renderer/styles.css",
    "./tiptap": pkg("kdoc-tiptap", "index"),
    "./tiptap/permissions": pkg("kdoc-tiptap", "permissions"),
    "./tiptap/compose": pkg("kdoc-tiptap", "compose"),
    "./markdown": pkg("kdoc-markdown", "index"),
    "./markdown/primitives": pkg("kdoc-markdown", "primitives"),
    "./markdown/containers": pkg("kdoc-markdown", "containers"),
  };
}

/**
 * @param {string} repoRoot
 * @param {string} stagingRoot
 * @param {string} outDir
 * @param {string} version
 */
export function packBundlePackage(repoRoot, stagingRoot, outDir, version) {
  const bundleStage = path.join(stagingRoot, "kdoc-editor-bundle");
  const bundleDist = path.join(bundleStage, "dist");
  fs.rmSync(bundleStage, { recursive: true, force: true });
  fs.mkdirSync(bundleDist, { recursive: true });

  /** @type {Record<string, string>} */
  const mergedDeps = {};
  /** @type {Record<string, string>} */
  const mergedPeers = {};
  const exportMap = buildExportTargetMap(repoRoot);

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

  const bundlePkg = {
    name: "@docfabric/kdoc-editor-bundle",
    version,
    type: "module",
    description:
      "Single-package offline bundle of @docfabric/kdoc-{editor,diff,renderer,tiptap,markdown} with precompiled CSS and KaTeX .woff2 fonts.",
    types: "./dist/kdoc-editor/index.d.ts",
    exports: buildBundleExports(),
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
