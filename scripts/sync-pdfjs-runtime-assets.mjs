#!/usr/bin/env node
/**
 * Copy pdfjs-dist runtime assets (worker, CMaps, standard fonts, and WASM
 * decoders including openjpeg/qcms) into apps/admin-web/public/pdfjs/ so dev
 * (`/`), embedded (`/admin/`), and Docker builds all resolve offline assets
 * deterministically without data: URIs or network fetches.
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
const targetDir = join(adminDir, "public", "pdfjs");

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
  assertRequiredAssets(targetDir, "admin-web public/pdfjs");
  const pkgPath = join(targetDir, ".pdfjs-version.json");
  const pdfjsDistDir = resolvePdfjsDistDir();
  const expectedVersion = JSON.parse(
    readFileSync(join(pdfjsDistDir, "package.json"), "utf8"),
  ).version;
  if (existsSync(pkgPath)) {
    const meta = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (meta.version !== expectedVersion) {
      fail(
        `public/pdfjs version mismatch: expected ${expectedVersion}, got ${meta.version}; rerun node scripts/sync-pdfjs-runtime-assets.mjs`,
      );
    }
  }
  console.log(
    `[sync-pdfjs-runtime-assets] CHECK PASS: ${relative(repoRoot, targetDir)} (pdfjs-dist@${expectedVersion}, ${countFiles(targetDir)} files)`,
  );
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

  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });
  for (const [srcRel, dstRel] of sources) {
    cpSync(join(pdfjsDistDir, srcRel), join(targetDir, dstRel), {
      recursive: true,
    });
  }

  assertRequiredAssets(targetDir, "admin-web public/pdfjs");
  const totalFiles = countFiles(targetDir);
  console.log(
    `[sync-pdfjs-runtime-assets] SYNC PASS: ${relative(repoRoot, targetDir)} (pdfjs-dist@${version}, ${totalFiles} files)`,
  );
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
