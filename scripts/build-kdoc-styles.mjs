#!/usr/bin/env node
// Compiles self-contained CSS artifacts (with chained @import flattened and
// KaTeX .woff2 fonts bundled under dist/fonts/) for the standalone KDoc SDK packages.
//
// Usage:
//   node scripts/build-kdoc-styles.mjs kdoc-renderer
//   node scripts/build-kdoc-styles.mjs kdoc-diff
//   node scripts/build-kdoc-styles.mjs kdoc-editor
//   node scripts/build-kdoc-styles.mjs all
//   node scripts/build-kdoc-styles.mjs sync-diff-shadow
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const rendererPkgRoot = path.join(repoRoot, "packages/kdoc-renderer");
const diffPkgRoot = path.join(repoRoot, "packages/kdoc-diff");
const editorPkgRoot = path.join(repoRoot, "packages/kdoc-editor");

const require = createRequire(import.meta.url);

/** @param {string} css */
function stripImports(css) {
  return css.replace(/^@import\s+["'][^"']+["'][^;]*;\s*\n?/gm, "");
}

/** @param {string} css */
function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * @param {string} css
 * @param {string} label
 */
function assertNoUnresolvedImports(css, label) {
  const uncommented = stripCssComments(css);
  const match = /@import\b/.exec(uncommented);
  if (match) {
    throw new Error(`${label} still contains an unresolved @import directive`);
  }
}

/** @typedef {{ katexCss: string; katexFontsDir: string; fontFiles: string[] }} KatexBundle */

/** @returns {KatexBundle} */
function loadKatexWoff2CssAndFonts() {
  const katexCssPath = require.resolve("katex/dist/katex.min.css", {
    paths: [rendererPkgRoot],
  });
  const katexDistDir = path.dirname(katexCssPath);
  const katexFontsDir = path.join(katexDistDir, "fonts");
  const rawCss = fs.readFileSync(katexCssPath, "utf8");

  const referencedFonts = new Set();
  const transformed = rawCss.replace(
    /@font-face\{([^}]*)\}/g,
    (fullMatch, body) => {
      const fontMatch = /url\(\s*["']?fonts\/([^"')]+\.woff2)["']?\s*\)/.exec(
        body,
      );
      if (!fontMatch) {
        throw new Error(
          `katex.min.css @font-face missing .woff2 source: ${fullMatch.slice(0, 120)}`,
        );
      }
      const fileName = fontMatch[1];
      referencedFonts.add(fileName);
      const updatedBody = body.replace(
        /src:[^;}]+/,
        `src:url(./fonts/${fileName}) format("woff2")`,
      );
      return `@font-face{${updatedBody}}`;
    },
  );

  if (referencedFonts.size === 0) {
    throw new Error("No KaTeX .woff2 font faces found in katex.min.css");
  }
  if (/url\(\s*["']?fonts\//.test(transformed)) {
    throw new Error("Failed to rewrite all relative KaTeX font URLs");
  }
  if (/\.(?:woff|ttf)["')]/i.test(transformed)) {
    throw new Error(
      "Unexpected .woff or .ttf font reference left in compiled KaTeX CSS",
    );
  }

  const fontFiles = [...referencedFonts].sort();
  for (const name of fontFiles) {
    const srcPath = path.join(katexFontsDir, name);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`Missing KaTeX font file: ${srcPath}`);
    }
  }

  return { katexCss: transformed, katexFontsDir, fontFiles };
}

/**
 * @param {string} distDir
 * @param {string} katexFontsDir
 * @param {string[]} fontFiles
 */
function copyKatexFonts(distDir, katexFontsDir, fontFiles) {
  const targetFontsDir = path.join(distDir, "fonts");
  fs.rmSync(targetFontsDir, { recursive: true, force: true });
  fs.mkdirSync(targetFontsDir, { recursive: true });
  for (const fileName of fontFiles) {
    fs.copyFileSync(
      path.join(katexFontsDir, fileName),
      path.join(targetFontsDir, fileName),
    );
  }
}

/**
 * @param {string} distDir
 * @param {string} fileName
 * @param {string} content
 * @param {string} label
 */
function writeCompiledCss(distDir, fileName, content, label) {
  assertNoUnresolvedImports(content, label);
  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(path.join(distDir, fileName), content);
}

/** @param {KatexBundle} katex */
function buildRendererStyles(katex) {
  const rendererCss = stripImports(
    fs.readFileSync(path.join(rendererPkgRoot, "src/styles.css"), "utf8"),
  );
  const distDir = path.join(rendererPkgRoot, "dist");
  const combined = [
    "/* Precompiled @docfabric/kdoc-renderer/styles.css (flattened KaTeX + .woff2 fonts). */",
    katex.katexCss,
    rendererCss,
    "",
  ].join("\n");
  writeCompiledCss(
    distDir,
    "styles.css",
    combined,
    "@docfabric/kdoc-renderer/dist/styles.css",
  );
  copyKatexFonts(distDir, katex.katexFontsDir, katex.fontFiles);
}

/** @param {KatexBundle} katex */
function buildDiffStyles(katex) {
  const rendererCss = stripImports(
    fs.readFileSync(path.join(rendererPkgRoot, "src/styles.css"), "utf8"),
  );
  const diffCss = stripImports(
    fs.readFileSync(path.join(diffPkgRoot, "src/styles.css"), "utf8"),
  );
  const distDir = path.join(diffPkgRoot, "dist");
  const combined = [
    "/* Precompiled @docfabric/kdoc-diff/styles.css (flattened KaTeX + renderer + diff). */",
    katex.katexCss,
    rendererCss,
    diffCss,
    "",
  ].join("\n");
  writeCompiledCss(
    distDir,
    "styles.css",
    combined,
    "@docfabric/kdoc-diff/dist/styles.css",
  );
  copyKatexFonts(distDir, katex.katexFontsDir, katex.fontFiles);
}

/** @param {KatexBundle} katex */
function buildEditorStyles(katex) {
  const rendererCss = stripImports(
    fs.readFileSync(path.join(rendererPkgRoot, "src/styles.css"), "utf8"),
  );
  const themeCss = fs.readFileSync(
    path.join(editorPkgRoot, "src/core/theme.css"),
    "utf8",
  );
  const editorCss = stripImports(
    fs.readFileSync(path.join(editorPkgRoot, "src/core/styles.css"), "utf8"),
  );
  const distDir = path.join(editorPkgRoot, "dist");
  writeCompiledCss(
    distDir,
    "theme.css",
    themeCss,
    "@docfabric/kdoc-editor/dist/theme.css",
  );
  const combined = [
    "/* Precompiled @docfabric/kdoc-editor/styles.css (flattened KaTeX + renderer + theme + editor). */",
    katex.katexCss,
    rendererCss,
    themeCss,
    editorCss,
    "",
  ].join("\n");
  writeCompiledCss(
    distDir,
    "styles.css",
    combined,
    "@docfabric/kdoc-editor/dist/styles.css",
  );
  copyKatexFonts(distDir, katex.katexFontsDir, katex.fontFiles);
}

async function syncDiffShadowCss() {
  const prettier = await import("prettier");
  const rendererCss = stripImports(
    fs.readFileSync(path.join(rendererPkgRoot, "src/styles.css"), "utf8"),
  );
  const diffCss = stripImports(
    fs.readFileSync(path.join(diffPkgRoot, "src/styles.css"), "utf8"),
  );
  const shadowCssPath = path.join(
    diffPkgRoot,
    "src/web-component/shadowCss.ts",
  );
  const rawTs = [
    "// Auto-synced self-contained CSS for <kdoc-diff> Shadow DOM.",
    "// Verified against packages/kdoc-renderer/src/styles.css and packages/kdoc-diff/src/styles.css by tests/diffStyles.test.ts.",
    "// KaTeX layout rules are prepended so Shadow DOM renders formulas exactly like",
    "// light-DOM surfaces (the .katex-mathml accessibility copy stays visually hidden).",
    'import { KDOC_KATEX_SHADOW_CSS } from "@docfabric/kdoc-renderer";',
    "",
    `export const KDOC_DIFF_SHADOW_CSS = KDOC_KATEX_SHADOW_CSS + ${JSON.stringify(
      `${rendererCss}\n${diffCss}`,
    )};`,
    "",
  ].join("\n");
  const formatted = await prettier.format(rawTs, { filepath: shadowCssPath });
  fs.writeFileSync(shadowCssPath, formatted);
  console.log(`synced ${path.relative(repoRoot, shadowCssPath)}`);
}

async function main() {
  const target = process.argv[2] ?? "all";
  if (target === "sync-diff-shadow") {
    await syncDiffShadowCss();
    return;
  }
  const katex = loadKatexWoff2CssAndFonts();
  switch (target) {
    case "kdoc-renderer":
      buildRendererStyles(katex);
      break;
    case "kdoc-diff":
      buildDiffStyles(katex);
      break;
    case "kdoc-editor":
      buildEditorStyles(katex);
      break;
    case "all":
      buildRendererStyles(katex);
      buildDiffStyles(katex);
      buildEditorStyles(katex);
      break;
    default:
      throw new Error(
        `Unknown build-kdoc-styles target: ${target} (expected kdoc-renderer | kdoc-diff | kdoc-editor | all | sync-diff-shadow)`,
      );
  }
  console.log(
    `compiled ${target} CSS with ${katex.fontFiles.length} KaTeX .woff2 font files`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
