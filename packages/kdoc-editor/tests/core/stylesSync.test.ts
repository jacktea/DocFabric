import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { KDOC_EDITOR_SHADOW_CSS } from "../../dist/web-component/shadowCss.js";
import { KDOC_KATEX_SHADOW_CSS } from "../../../kdoc-renderer/src/katexAssets.ts";
import { buildKdocEditorStyleArtifacts } from "../../../../scripts/generate-kdoc-editor-styles.mjs";

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const rendererCss = readFileSync(
  join(pkgRoot, "../kdoc-renderer/src/styles.css"),
  "utf8",
);
const themeCss = readFileSync(join(pkgRoot, "src/core/theme.css"), "utf8");
const editorCss = readFileSync(join(pkgRoot, "src/core/styles.css"), "utf8");

test("shadowCss stays synced with kdoc-renderer/styles.css, theme.css, and core/styles.css without @imports", () => {
  assert.doesNotMatch(KDOC_EDITOR_SHADOW_CSS, /^@import\s+/m);

  const strippedRenderer = rendererCss.replace(
    /^@import\s+"[^"]+";\s*\n?/gm,
    "",
  );
  const strippedEditor = editorCss.replace(/^@import\s+"[^"]+";\s*\n?/gm, "");
  assert.ok(
    KDOC_EDITOR_SHADOW_CSS.includes(strippedRenderer),
    "shadowCss must include latest kdoc-renderer/src/styles.css",
  );
  assert.ok(
    KDOC_EDITOR_SHADOW_CSS.includes(strippedEditor),
    "shadowCss must include latest core/styles.css",
  );

  // :host holds base light tokens in Shadow DOM so host-level overrides cascade cleanly
  assert.match(KDOC_EDITOR_SHADOW_CSS, /^:host\s*\{/m);
  assert.ok(
    KDOC_EDITOR_SHADOW_CSS.includes(':host([theme="dark"])'),
    "shadowCss must support :host([theme='dark'])",
  );
  assert.ok(
    KDOC_EDITOR_SHADOW_CSS.includes(':host([theme="auto"])'),
    "shadowCss must support :host([theme='auto'])",
  );
  assert.ok(
    KDOC_EDITOR_SHADOW_CSS.includes(':host([theme="light"])'),
    "shadowCss must support :host([theme='light'])",
  );
  assert.ok(
    themeCss.includes(".kdoc-editor-portals"),
    "theme.css must bridge variables onto portal containers",
  );
});

test("generated styles.css and shadowCss.ts match source partials and theme.css deterministically", async () => {
  const { stylesCss, shadowCssTs } = await buildKdocEditorStyleArtifacts();
  const shadowTsDisk = readFileSync(
    join(pkgRoot, "src/web-component/shadowCss.ts"),
    "utf8",
  );
  assert.equal(editorCss, stylesCss);
  assert.equal(shadowTsDisk, shadowCssTs);
});

test("shadowCss embeds KaTeX layout rules so Shadow DOM math matches light DOM", () => {
  assert.ok(
    KDOC_EDITOR_SHADOW_CSS.startsWith(KDOC_KATEX_SHADOW_CSS),
    "KaTeX layout rules must lead the shadow stylesheet",
  );
  assert.ok(
    KDOC_EDITOR_SHADOW_CSS.includes(".katex .katex-mathml{"),
    "shadow CSS must hide the KaTeX MathML accessibility copy",
  );
  assert.doesNotMatch(KDOC_EDITOR_SHADOW_CSS, /@font-face/);
});
