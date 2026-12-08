#!/usr/bin/env node
// Regenerates packages/kdoc-renderer/src/katexAssets.ts from the installed
// katex package. Shadow DOM cannot rely on the host page stylesheet, so the
// Web Components embed KaTeX layout rules directly and inject the matching
// @font-face declarations (woff2 data URLs) into the host document once.
//
// Usage:
//   node scripts/generate-katex-assets.mjs write   # rewrite the generated file
//   node scripts/generate-katex-assets.mjs check   # verify the file is in sync
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const katexRoot = fs.realpathSync(
  path.join(repoRoot, "packages/kdoc-renderer/node_modules/katex"),
);
const katexDist = path.join(katexRoot, "dist");
const outputPath = path.join(
  repoRoot,
  "packages/kdoc-renderer/src/katexAssets.ts",
);

const MEDIA_TYPE = "data:font/woff2;base64,";

function readKatexVersion() {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(katexRoot, "package.json"), "utf8"),
  );
  return String(pkg.version);
}

/** @param {string} fontPath */
function woff2DataUrl(fontPath) {
  const bytes = fs.readFileSync(fontPath);
  return `${MEDIA_TYPE}${bytes.toString("base64")}`;
}

/**
 * Split katex.min.css into its `@font-face` rules and the layout rules that
 * remain once those faces are removed. The font rules are rewritten to embed
 * woff2 payloads so a Shadow DOM host needs no external font requests.
 */
export function buildKatexAssetSources() {
  const css = fs.readFileSync(path.join(katexDist, "katex.min.css"), "utf8");
  const facePattern = /@font-face\{[^}]*\}/g;
  const faceRules = css.match(facePattern) ?? [];
  if (faceRules.length === 0) {
    throw new Error("katex.min.css declares no @font-face rules");
  }
  const shadowCss = css.replace(facePattern, "");
  if (shadowCss.includes("@font-face")) {
    throw new Error("katex layout CSS still contains @font-face rules");
  }
  if (/url\(\s*["']?fonts\//.test(shadowCss)) {
    throw new Error("katex layout CSS still references external font files");
  }
  if (!shadowCss.includes(".katex-mathml{")) {
    throw new Error("katex layout CSS is missing the .katex-mathml rule");
  }

  const faces = faceRules.map((rule) => {
    const body = rule.slice("@font-face{".length, -1);
    const fontFileMatch = /url\(\s*["']?fonts\/([^"')]+\.woff2)/.exec(body);
    if (!fontFileMatch) {
      throw new Error(`@font-face without woff2 source: ${rule.slice(0, 120)}`);
    }
    const fontPath = path.join(katexDist, "fonts", fontFileMatch[1]);
    if (!fs.existsSync(fontPath)) {
      throw new Error(`missing katex font asset: ${fontFileMatch[1]}`);
    }
    const rewritten = body.replace(
      /src:[^;}]*/,
      `src:url(${woff2DataUrl(fontPath)}) format("woff2")`,
    );
    if (rewritten === body) {
      throw new Error(
        `@font-face src could not be rewritten: ${rule.slice(0, 120)}`,
      );
    }
    return `@font-face{${rewritten}}`;
  });

  // Guard against silently dropping glyph coverage when katex updates: every
  // woff2 asset shipped with the package must be represented by a face.
  const referenced = new Set(
    faceRules
      .map((rule) => /fonts\/([^"')]+\.woff2)/.exec(rule)?.[1])
      .filter(Boolean),
  );
  const shipped = fs
    .readdirSync(path.join(katexDist, "fonts"))
    .filter((name) => name.endsWith(".woff2"));
  for (const name of shipped) {
    if (!referenced.has(name)) {
      throw new Error(`katex font ${name} is not referenced by katex.min.css`);
    }
  }

  return {
    version: readKatexVersion(),
    shadowCss,
    fontFacesCss: faces.join(""),
  };
}

/** @param {{ version: string; shadowCss: string; fontFacesCss: string }} input */
export function renderKatexAssetsModule({ version, shadowCss, fontFacesCss }) {
  return `// AUTO-GENERATED FILE — do not edit by hand.
// Source: katex@${version} (katex/dist/katex.min.css and katex/dist/fonts/*.woff2).
// Regenerate: node scripts/generate-katex-assets.mjs write
// Verify:     node scripts/generate-katex-assets.mjs check
//
// Shadow DOM ignores @font-face rules declared inside the shadow tree, so the
// Web Components inject KDOC_KATEX_FONT_FACES_CSS into the host document and
// embed KDOC_KATEX_SHADOW_CSS (KaTeX layout rules) in their shadow stylesheet.

export const KDOC_KATEX_VERSION = ${JSON.stringify(version)};

/** KaTeX layout rules (katex.min.css minus @font-face declarations). */
export const KDOC_KATEX_SHADOW_CSS = ${JSON.stringify(shadowCss)};

/** KaTeX @font-face rules with embedded woff2 data URLs. */
export const KDOC_KATEX_FONT_FACES_CSS = ${JSON.stringify(fontFacesCss)};
`;
}

/** Format the generated module with the repo's prettier config so `lint` stays green.
 * @param {string} source */
async function formatKatexAssetsModule(source) {
  const prettier = await import("prettier");
  return prettier.format(source, { filepath: outputPath });
}

async function main() {
  const mode = process.argv[2] ?? "check";
  const source = await formatKatexAssetsModule(
    renderKatexAssetsModule(buildKatexAssetSources()),
  );
  if (mode === "write") {
    fs.writeFileSync(outputPath, source);
    console.log(`wrote ${path.relative(repoRoot, outputPath)}`);
    return;
  }
  if (mode === "check") {
    let current = "";
    try {
      current = fs.readFileSync(outputPath, "utf8");
    } catch {
      current = "";
    }
    if (current !== source) {
      console.error(
        `${path.relative(repoRoot, outputPath)} is stale; run \`node scripts/generate-katex-assets.mjs write\``,
      );
      process.exitCode = 1;
      return;
    }
    console.log("katex assets are up to date");
    return;
  }
  console.error(`unknown mode: ${mode}`);
  process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main();
}
