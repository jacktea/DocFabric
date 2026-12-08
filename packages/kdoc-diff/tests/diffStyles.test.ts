import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { KDOC_DIFF_SHADOW_CSS } from "../dist/web-component/shadowCss.js";
import { KDOC_KATEX_SHADOW_CSS } from "../../kdoc-renderer/src/katexAssets.ts";

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(pkgRoot, "src/styles.css"), "utf8");
const rendererCss = readFileSync(
  join(pkgRoot, "../kdoc-renderer/src/styles.css"),
  "utf8",
);

const channel = (value: number) => {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: number[]) =>
  0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrast = (a: number[], b: number[]) => {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
};
const hex = (value: string) => {
  const raw = value.replace("#", "");
  return [
    Number.parseInt(raw.slice(0, 2), 16),
    Number.parseInt(raw.slice(2, 4), 16),
    Number.parseInt(raw.slice(4, 6), 16),
  ];
};
const over = (fg: number[], bg: number[], alpha: number) =>
  fg.map((c, index) => Math.round(c * alpha + bg[index] * (1 - alpha)));

const CODE_BG = hex("#0f172a");

test("standalone styles.css defines --kdoc-diff-* tokens, console fallbacks, and light/dark palettes", () => {
  assert.match(css, /@import\s+"@docfabric\/kdoc-renderer\/styles\.css";/);
  for (const token of [
    "--kdoc-diff-bg:",
    "--kdoc-diff-surface:",
    "--kdoc-diff-border:",
    "--kdoc-diff-text:",
    "--kdoc-diff-muted:",
    "--kdoc-diff-accent:",
    "--diff-add-bg:",
    "--diff-del-bg:",
  ]) {
    assert.ok(css.includes(token), `missing token ${token}`);
  }
  assert.match(css, /var\(--console-surface,/);
  assert.match(css, /\[data-kdoc-diff-theme="dark"\]/);
  assert.match(css, /prefers-color-scheme:\s*dark/);
});

test("code/source git diff overrides keep >= AA contrast on the dark code surface", () => {
  for (const scope of [".kdoc-diff-source-scroll", ".kdoc-diff-code-scroll"]) {
    assert.match(
      css,
      new RegExp(
        `${scope.replace(".", "\\.")} \\.kdoc-diff-del,\\s*\\n${scope.replace(".", "\\.")} \\.kdoc-diff-del-block`,
      ),
    );
    assert.match(
      css,
      new RegExp(`${scope.replace(".", "\\.")} \\.kdoc-diff-ins[,\\s]`),
    );
  }

  const removedContrast = contrast(
    hex("#fecaca"),
    over(hex("#ef4444"), CODE_BG, 0.28),
  );
  const addedContrast = contrast(
    hex("#a7f3d0"),
    over(hex("#10b981"), CODE_BG, 0.26),
  );
  assert.ok(removedContrast >= 4.5);
  assert.ok(addedContrast >= 4.5);
});

test("shadowCss stays synced with kdoc-renderer/styles.css and kdoc-diff/styles.css without unresolved @imports", () => {
  assert.doesNotMatch(KDOC_DIFF_SHADOW_CSS, /^@import\s+/m);
  const strippedRenderer = rendererCss.replace(
    /^@import\s+"[^"]+";\s*\n?/gm,
    "",
  );
  const strippedDiff = css.replace(/^@import\s+"[^"]+";\s*\n?/gm, "");
  assert.ok(KDOC_DIFF_SHADOW_CSS.includes(strippedRenderer));
  assert.ok(KDOC_DIFF_SHADOW_CSS.includes(strippedDiff));
});

test("shadowCss embeds KaTeX layout rules so Shadow DOM math matches light DOM", () => {
  assert.ok(
    KDOC_DIFF_SHADOW_CSS.startsWith(KDOC_KATEX_SHADOW_CSS),
    "KaTeX layout rules must lead the shadow stylesheet",
  );
  assert.ok(KDOC_DIFF_SHADOW_CSS.includes(".katex .katex-mathml{"));
  assert.doesNotMatch(KDOC_DIFF_SHADOW_CSS, /@font-face/);
});
