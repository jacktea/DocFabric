import { test } from "node:test";
import assert from "node:assert/strict";
import {
  KDOC_KATEX_FONT_FACES_CSS,
  KDOC_KATEX_SHADOW_CSS,
  KDOC_KATEX_VERSION,
} from "../src/index.ts";
import { buildKatexAssetSources } from "../../../scripts/generate-katex-assets.mjs";

test("generated katex assets stay in sync with the installed katex package", () => {
  const sources = buildKatexAssetSources();
  assert.equal(
    KDOC_KATEX_VERSION,
    sources.version,
    "run `node scripts/generate-katex-assets.mjs write` after upgrading katex",
  );
  assert.equal(
    KDOC_KATEX_SHADOW_CSS,
    sources.shadowCss,
    "stale KaTeX layout CSS; run `node scripts/generate-katex-assets.mjs write`",
  );
  assert.equal(
    KDOC_KATEX_FONT_FACES_CSS,
    sources.fontFacesCss,
    "stale KaTeX font faces; run `node scripts/generate-katex-assets.mjs write`",
  );
});

test("shadow CSS carries KaTeX layout rules and keeps the MathML copy visually hidden", () => {
  assert.ok(
    KDOC_KATEX_SHADOW_CSS.includes(".katex .katex-mathml{"),
    "shadow CSS must hide the KaTeX MathML accessibility copy",
  );
  assert.ok(KDOC_KATEX_SHADOW_CSS.includes("clip-path:inset(50%)"));
  assert.ok(KDOC_KATEX_SHADOW_CSS.includes(".katex-display{"));
  assert.doesNotMatch(KDOC_KATEX_SHADOW_CSS, /@font-face/);
  assert.doesNotMatch(KDOC_KATEX_SHADOW_CSS, /url\(\s*["']?fonts\//);
  assert.doesNotMatch(KDOC_KATEX_SHADOW_CSS, /^@import\s+/m);
});

test("font faces embed woff2 payloads for every font katex.min.css references", () => {
  const faces = KDOC_KATEX_FONT_FACES_CSS.match(/@font-face\{[^}]*\}/g) ?? [];
  assert.ok(
    faces.length >= 20,
    `expected all katex faces, got ${faces.length}`,
  );
  for (const face of faces) {
    const payload =
      /src:url\(data:font\/woff2;base64,([A-Za-z0-9+/=]+)\) format\("woff2"\)/.exec(
        face,
      );
    assert.ok(
      payload,
      `face must embed a woff2 data URL: ${face.slice(0, 160)}`,
    );
    const bytes = Buffer.from(payload[1], "base64");
    assert.equal(
      bytes.subarray(0, 4).toString("ascii"),
      "wOF2",
      "embedded payload must be a woff2 font",
    );
  }
  assert.doesNotMatch(KDOC_KATEX_FONT_FACES_CSS, /url\(fonts\//);
  assert.equal(KDOC_KATEX_VERSION, buildKatexAssetSources().version);
});
