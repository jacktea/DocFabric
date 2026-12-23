#!/usr/bin/env node
/**
 * Copy pdfjs-dist runtime assets (worker, CMaps, standard fonts, and WASM
 * decoders including openjpeg/qcms) into apps/admin-web/public/pdfjs/ and
 * apps/site-renderer/public/pdfjs/ so dev, embedded, export, and Docker builds
 * all resolve offline assets deterministically without data: URIs or network
 * fetches.
 *
 * Usage:
 *   node scripts/sync-pdfjs-runtime-assets.mjs
 *   node scripts/sync-pdfjs-runtime-assets.mjs --check
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const adminDir = join(repoRoot, "apps", "admin-web");
const targetDirs = [
  {
    label: "admin-web public/pdfjs",
    dir: join(adminDir, "public", "pdfjs"),
  },
  {
    label: "site-renderer public/pdfjs",
    dir: join(repoRoot, "apps", "site-renderer", "public", "pdfjs"),
  },
];

export const REQUIRED_PDFJS_ASSETS = [
  "pdf.worker.min.mjs",
  "cmaps/Adobe-GB1-UCS2.bcmap",
  "standard_fonts/LiberationSans-Regular.ttf",
  "wasm/openjpeg.wasm",
  "wasm/openjpeg_nowasm_fallback.js",
  "wasm/qcms_bg.wasm",
];

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`[sync-pdfjs-runtime-assets] FAIL: ${message}`);
  process.exit(1);
}

/** @returns {string} */
function resolvePdfjsDistDir() {
  const componentPkgPath = realpathSync(
    join(
      adminDir,
      "node_modules",
      "@jacktea",
      "pdf-viewer-component",
      "package.json",
    ),
  );
  const componentRequire = createRequire(componentPkgPath);
  const pdfjsPkgPath = componentRequire.resolve("pdfjs-dist/package.json");
  return dirname(pdfjsPkgPath);
}

/** @param {string} dir @returns {number} */
function countFiles(dir) {
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      count += countFiles(full);
    } else if (entry.isFile()) {
      count += 1;
    }
  }
  return count;
}

/** @param {string} dir @param {string} label */
function assertRequiredAssets(dir, label) {
  if (!existsSync(dir)) {
    fail(`Missing ${label} directory: ${relative(repoRoot, dir)}`);
  }
  for (const rel of REQUIRED_PDFJS_ASSETS) {
    const full = join(dir, rel);
    if (!existsSync(full) || statSync(full).size <= 0) {
      fail(`Missing or empty ${label} asset: ${relative(repoRoot, full)}`);
    }
  }
}

function runCheck() {
  const pdfjsDistDir = resolvePdfjsDistDir();
  const expectedVersion = JSON.parse(
    readFileSync(join(pdfjsDistDir, "package.json"), "utf8"),
  ).version;
  for (const target of targetDirs) {
    assertRequiredAssets(target.dir, target.label);
    const pkgPath = join(target.dir, ".pdfjs-version.json");
    if (existsSync(pkgPath)) {
      const meta = JSON.parse(readFileSync(pkgPath, "utf8"));
      if (meta.version !== expectedVersion) {
        fail(
          `${target.label} version mismatch: expected ${expectedVersion}, got ${meta.version}; rerun node scripts/sync-pdfjs-runtime-assets.mjs`,
        );
      }
    }
    console.log(
      `[sync-pdfjs-runtime-assets] CHECK PASS: ${relative(repoRoot, target.dir)} (pdfjs-dist@${expectedVersion}, ${countFiles(target.dir)} files)`,
    );
  }
}

function runSync() {
  const pdfjsDistDir = resolvePdfjsDistDir();
  const version = JSON.parse(
    readFileSync(join(pdfjsDistDir, "package.json"), "utf8"),
  ).version;

  const sources = [
    ["build/pdf.worker.min.mjs", "pdf.worker.min.mjs"],
    ["cmaps", "cmaps"],
    ["standard_fonts", "standard_fonts"],
    ["wasm", "wasm"],
  ];
  for (const [srcRel] of sources) {
    const src = join(pdfjsDistDir, srcRel);
    if (!existsSync(src)) {
      fail(`pdfjs-dist missing source asset: ${src}`);
    }
  }

  for (const target of targetDirs) {
    rmSync(target.dir, { recursive: true, force: true });
    mkdirSync(target.dir, { recursive: true });
    for (const [srcRel, dstRel] of sources) {
      cpSync(join(pdfjsDistDir, srcRel), join(target.dir, dstRel), {
        recursive: true,
      });
    }
    assertRequiredAssets(target.dir, target.label);
    const totalFiles = countFiles(target.dir);
    console.log(
      `[sync-pdfjs-runtime-assets] SYNC PASS: ${relative(repoRoot, target.dir)} (pdfjs-dist@${version}, ${totalFiles} files)`,
    );
  }
}

const isCli =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
  if (process.argv.includes("--check")) {
    runCheck();
  } else {
    runSync();
  }
}
