#!/usr/bin/env node
// Deterministically generates:
//   1. packages/kdoc-editor/src/core/styles.css (from ordered partials in src/core/styles/*.css)
//   2. packages/kdoc-editor/src/web-component/shadowCss.ts (KaTeX + kdoc-renderer + theme + styles)
//
// Usage:
//   node scripts/generate-kdoc-editor-styles.mjs write
//   node scripts/generate-kdoc-editor-styles.mjs check
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const editorPkgRoot = path.join(repoRoot, "packages/kdoc-editor");
const partialsDir = path.join(editorPkgRoot, "src/core/styles");
const themeCssPath = path.join(editorPkgRoot, "src/core/theme.css");
const stylesOutputPath = path.join(editorPkgRoot, "src/core/styles.css");
const shadowCssOutputPath = path.join(
  editorPkgRoot,
  "src/web-component/shadowCss.ts",
);
const rendererCssPath = path.join(
  repoRoot,
  "packages/kdoc-renderer/src/styles.css",
);

export const STYLE_PARTIALS = [
  "01-primitives.css",
  "02-canvas-and-blocks.css",
  "03-handles-and-menus.css",
  "04-popovers-and-panels.css",
  "05-table-chrome.css",
  "06-classic-shell.css",
];

/** @param {string} source @param {string} marker */
function extractBraceBlock(source, marker) {
  const markerIndex = source.indexOf(marker);
  if (markerIndex === -1) {
    throw new Error(`theme.css is missing marker: ${marker}`);
  }
  const openBrace = source.indexOf("{", markerIndex);
  if (openBrace === -1) {
    throw new Error(`theme.css missing '{' after marker: ${marker}`);
  }
  let depth = 0;
  for (let i = openBrace; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openBrace + 1, i);
      }
    }
  }
  throw new Error(`theme.css has unclosed '{' after marker: ${marker}`);
}

/** @param {string} blockBody */
function parseEditorTokens(blockBody) {
  const tokens = new Map();
  const declPattern = /(--kdoc-editor-[a-z0-9-]+)\s*:\s*([^;]+);/g;
  let match;
  while ((match = declPattern.exec(blockBody)) !== null) {
    const name = match[1];
    const value = match[2]
      .replace(/\s+/g, " ")
      .replace(/\(\s+/g, "(")
      .replace(/\s+\)/g, ")")
      .replace(/,\s+/g, ", ")
      .trim();
    tokens.set(name, value);
  }
  return tokens;
}

/** @param {string} themeCss */
export function verifyThemeTokenParity(themeCss) {
  if (!themeCss.includes(".kdoc-editor-portals")) {
    throw new Error("theme.css must include .kdoc-editor-portals");
  }

  const baseBlock = extractBraceBlock(themeCss, "/* @shadow-host-base */");
  const darkBlock = extractBraceBlock(themeCss, "/* @shadow-host-dark */");
  const autoBlock = extractBraceBlock(themeCss, "/* @shadow-host-auto */");
  const lightBlock = extractBraceBlock(themeCss, "/* @shadow-host-light */");
  const lightIsolatedBlock = extractBraceBlock(
    themeCss,
    "/* @shadow-host-light-isolated */",
  );
  const lightIsolatedBodyBlock = extractBraceBlock(
    themeCss,
    "/* @shadow-host-light-isolated-body */",
  );

  const baseTokens = parseEditorTokens(baseBlock);
  const darkTokens = parseEditorTokens(darkBlock);
  const autoTokens = parseEditorTokens(autoBlock);

  if (darkTokens.size === 0) {
    throw new Error("theme.css dark block defines zero --kdoc-editor-* tokens");
  }

  const missingInAuto = [...darkTokens.keys()].filter(
    (key) => !autoTokens.has(key),
  );
  const extraInAuto = [...autoTokens.keys()].filter(
    (key) => !darkTokens.has(key),
  );
  const mismatchedInAuto = [...darkTokens.keys()].filter(
    (key) => autoTokens.has(key) && autoTokens.get(key) !== darkTokens.get(key),
  );

  if (
    missingInAuto.length > 0 ||
    extraInAuto.length > 0 ||
    mismatchedInAuto.length > 0
  ) {
    throw new Error(
      [
        "theme.css dark and @media (prefers-color-scheme: dark) auto tokens are out of sync:",
        missingInAuto.length > 0
          ? `  missing in auto: ${missingInAuto.join(", ")}`
          : "",
        extraInAuto.length > 0
          ? `  extra in auto: ${extraInAuto.join(", ")}`
          : "",
        mismatchedInAuto.length > 0
          ? `  value mismatch: ${mismatchedInAuto.join(", ")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }

  const lightTokens = parseEditorTokens(lightBlock);
  if (lightTokens.size === 0) {
    throw new Error(
      "theme.css explicit light block defines zero --kdoc-editor-* tokens",
    );
  }
  const missingInLight = [...baseTokens.keys()].filter(
    (key) => !lightTokens.has(key),
  );
  const mismatchedInLight = [...baseTokens.keys()].filter(
    (key) =>
      lightTokens.has(key) && lightTokens.get(key) !== baseTokens.get(key),
  );
  if (missingInLight.length > 0 || mismatchedInLight.length > 0) {
    throw new Error(
      [
        "theme.css explicit light block must stay in sync with base --console-* derived tokens:",
        missingInLight.length > 0
          ? `  missing in light: ${missingInLight.join(", ")}`
          : "",
        mismatchedInLight.length > 0
          ? `  value mismatch: ${mismatchedInLight.join(", ")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
  if (!/var\(--console-/.test(lightBlock)) {
    throw new Error(
      "theme.css explicit [data-kdoc-editor-theme='light'] block must read var(--console-*) so custom light themes work",
    );
  }

  const lightIsolatedTokens = parseEditorTokens(lightIsolatedBlock);
  if (lightIsolatedTokens.size === 0) {
    throw new Error(
      "theme.css isolated light block defines zero --kdoc-editor-* tokens",
    );
  }
  if (/var\(--console-/.test(lightIsolatedBlock)) {
    throw new Error(
      "theme.css isolated light reset must use pure literal light values without var(--console-*)",
    );
  }
  if (/var\(--kdoc-editor-/.test(lightIsolatedBodyBlock)) {
    throw new Error(
      "theme.css isolated light .kdoc-body reset must use pure literal light values without var(--kdoc-editor-*)",
    );
  }
  for (const required of [
    "--kdoc-editor-page",
    "--kdoc-editor-surface",
    "--kdoc-editor-text",
    "--kdoc-editor-accent",
    "--kdoc-editor-annotation-bg",
  ]) {
    if (!lightIsolatedTokens.has(required)) {
      throw new Error(
        `theme.css isolated light reset is missing required token: ${required}`,
      );
    }
  }
}

function readOrderedPartials() {
  if (!fs.existsSync(partialsDir)) {
    throw new Error(`Missing style partials directory: ${partialsDir}`);
  }
  const diskCssFiles = fs
    .readdirSync(partialsDir)
    .filter((name) => name.endsWith(".css"))
    .sort();
  const expectedSorted = [...STYLE_PARTIALS].sort();
  if (
    diskCssFiles.length !== expectedSorted.length ||
    diskCssFiles.some((name, idx) => name !== expectedSorted[idx])
  ) {
    throw new Error(
      `Style partials mismatch in ${path.relative(repoRoot, partialsDir)}.\nExpected: ${STYLE_PARTIALS.join(", ")}\nFound:    ${diskCssFiles.join(", ")}`,
    );
  }

  return STYLE_PARTIALS.map((fileName) => {
    const filePath = path.join(partialsDir, fileName);
    const content = fs.readFileSync(filePath, "utf8").trim();
    const uncommented = content.replace(/\/\*[\s\S]*?\*\//g, "");
    if (/@layer\b/.test(uncommented)) {
      throw new Error(
        `Style partial ${fileName} must not contain @layer declarations`,
      );
    }
    if (/:where\(\s*\.kdoc-ui-/.test(uncommented)) {
      throw new Error(
        `Style partial ${fileName} must not wrap .kdoc-ui-* primitives in :where(...)`,
      );
    }
    return `/* ── Partial: ${fileName} ───────────────────────────────────────────── */\n\n${content}`;
  });
}

/** @param {string} themeCss */
function injectShadowHostSelectors(themeCss) {
  let out = themeCss;
  const replacements = [
    ["/* @shadow-host-base */", "/* @shadow-host-base */\n:host,"],
    [
      "/* @shadow-host-dark */",
      '/* @shadow-host-dark */\n:host([theme="dark"]),',
    ],
    [
      "/* @shadow-host-auto */",
      '/* @shadow-host-auto */\n  :host([theme="auto"]),',
    ],
    [
      "/* @shadow-host-light */",
      '/* @shadow-host-light */\n:host([theme="light"]),',
    ],
    [
      "/* @shadow-host-light-isolated */",
      '/* @shadow-host-light-isolated */\n:host([theme="light"][isolate-theme]),',
    ],
    [
      "/* @shadow-host-light-isolated-body */",
      '/* @shadow-host-light-isolated-body */\n:host([theme="light"][isolate-theme]) .kdoc-body,',
    ],
  ];
  for (const [marker, replacement] of replacements) {
    if (!out.includes(marker)) {
      throw new Error(`theme.css is missing shadow marker: ${marker}`);
    }
    out = out.replace(marker, replacement);
  }
  return out;
}

export async function buildKdocEditorStyleArtifacts() {
  const prettier = await import("prettier");
  const themeCss = fs.readFileSync(themeCssPath, "utf8");
  verifyThemeTokenParity(themeCss);

  const partialSections = readOrderedPartials();
  const rawStylesCss = [
    "/* AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY.",
    " * Source partials: packages/kdoc-editor/src/core/styles/*.css",
    " * Regenerate: pnpm --filter @docfabric/kdoc-editor generate:styles",
    " * Verify:     pnpm --filter @docfabric/kdoc-editor check:styles",
    " */",
    "",
    '@import "@docfabric/kdoc-renderer/styles.css";',
    '@import "./theme.css";',
    "",
    ...partialSections,
    "",
  ].join("\n");

  const stylesCss = await prettier.format(rawStylesCss, {
    filepath: stylesOutputPath,
  });

  const rendererCss = fs
    .readFileSync(rendererCssPath, "utf8")
    .replace(/^@import\s+"[^"]+";\s*\n?/gm, "");
  const shadowThemeCss = injectShadowHostSelectors(themeCss);
  const strippedEditorCss = stylesCss.replace(
    /^@import\s+"[^"]+";\s*\n?/gm,
    "",
  );

  const combinedShadowCss =
    ":host {\n  display: block;\n  min-width: 0;\n}\n\n" +
    ".kdoc-editor-shadow-root {\n  display: block;\n  min-width: 0;\n}\n\n" +
    rendererCss +
    "\n" +
    shadowThemeCss +
    "\n" +
    strippedEditorCss;

  const rawShadowTs = [
    "// AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY.",
    "// Source: packages/kdoc-renderer/src/styles.css, packages/kdoc-editor/src/core/theme.css, packages/kdoc-editor/src/core/styles/*.css.",
    "// Regenerate: pnpm --filter @docfabric/kdoc-editor generate:styles",
    "// Verify:     pnpm --filter @docfabric/kdoc-editor check:styles",
    'import { KDOC_KATEX_SHADOW_CSS } from "@docfabric/kdoc-renderer";',
    "",
    `export const KDOC_EDITOR_SHADOW_CSS = KDOC_KATEX_SHADOW_CSS + ${JSON.stringify(combinedShadowCss)};`,
    "",
  ].join("\n");

  const shadowCssTs = await prettier.format(rawShadowTs, {
    filepath: shadowCssOutputPath,
  });

  return { stylesCss, shadowCssTs };
}

async function main() {
  const mode = process.argv[2] ?? "check";
  const { stylesCss, shadowCssTs } = await buildKdocEditorStyleArtifacts();

  if (mode === "write") {
    fs.writeFileSync(stylesOutputPath, stylesCss);
    fs.writeFileSync(shadowCssOutputPath, shadowCssTs);
    console.log(
      `wrote ${path.relative(repoRoot, stylesOutputPath)} and ${path.relative(repoRoot, shadowCssOutputPath)}`,
    );
    return;
  }

  if (mode === "check") {
    /** @param {string} target */
    const readOrEmpty = (target) => {
      try {
        return fs.readFileSync(target, "utf8");
      } catch {
        return "";
      }
    };
    const stale = [];
    if (readOrEmpty(stylesOutputPath) !== stylesCss) {
      stale.push(path.relative(repoRoot, stylesOutputPath));
    }
    if (readOrEmpty(shadowCssOutputPath) !== shadowCssTs) {
      stale.push(path.relative(repoRoot, shadowCssOutputPath));
    }
    if (stale.length > 0) {
      console.error(
        `Stale generated editor style artifacts (${stale.join(", ")}). Run \`pnpm --filter @docfabric/kdoc-editor generate:styles\`.`,
      );
      process.exitCode = 1;
      return;
    }
    console.log("kdoc-editor styles and shadowCss are up to date");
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
