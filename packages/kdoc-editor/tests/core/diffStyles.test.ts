// P2-T102 回归：源码 / 代码 Git Diff 处于深色代码底（--kdoc-code-bg）时，
// 行内红删绿增不得沿用浅色主题的 --diff-del-fg/--diff-add-fg（#991b1b / #065f46
// 在 #0f172a 上只有 2.1～2.3:1）。本测试同时守住样式规则与实测对比度。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const css = fs.readFileSync(
  fileURLToPath(new URL("../../src/core/styles.css", import.meta.url)),
  "utf8",
);

const channel = (value) => {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]) =>
  0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrast = (a, b) => {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
};
const hex = (value) => {
  const raw = value.replace("#", "");
  return [
    Number.parseInt(raw.slice(0, 2), 16),
    Number.parseInt(raw.slice(2, 4), 16),
    Number.parseInt(raw.slice(4, 6), 16),
  ];
};
const over = (fg, bg, alpha) =>
  fg.map((c, index) => Math.round(c * alpha + bg[index] * (1 - alpha)));

const CODE_BG = hex("#0f172a");

test("light-theme diff colors are unreadable on the dark code surface (guards the regression)", () => {
  assert.ok(
    contrast(hex("#991b1b"), CODE_BG) < 4.5,
    "the light-theme removed foreground must stay below AA on the code surface",
  );
  assert.ok(
    contrast(hex("#065f46"), CODE_BG) < 4.5,
    "the light-theme added foreground must stay below AA on the code surface",
  );
});

test("code/source git diff overrides keep >= AA contrast on the dark code surface", () => {
  for (const scope of [".kdoc-diff-source-scroll", ".kdoc-diff-code-scroll"]) {
    assert.match(
      css,
      new RegExp(
        `${scope.replace(".", "\\.")} \\.kdoc-diff-del,\\s*\\n${scope.replace(".", "\\.")} \\.kdoc-diff-del-block`,
      ),
      `${scope} must override the removed foreground for the dark code surface`,
    );
    assert.match(
      css,
      new RegExp(`${scope.replace(".", "\\.")} \\.kdoc-diff-ins[,\\s]`),
      `${scope} must override the added foreground for the dark code surface`,
    );
  }

  const removedFg = hex("#fecaca");
  const removedTint = hex("#ef4444");
  const addedFg = hex("#a7f3d0");
  const addedTint = hex("#10b981");

  const removedContrast = contrast(removedFg, over(removedTint, CODE_BG, 0.28));
  const addedContrast = contrast(addedFg, over(addedTint, CODE_BG, 0.26));
  assert.ok(
    removedContrast >= 4.5,
    `removed foreground on the tinted code line must reach AA (got ${removedContrast.toFixed(2)})`,
  );
  assert.ok(
    addedContrast >= 4.5,
    `added foreground on the tinted code line must reach AA (got ${addedContrast.toFixed(2)})`,
  );
});

test("light-theme body diff markers keep their semantic token colors", () => {
  // 非代码画布仍使用语义 token，明暗主题由 admin-web/index.css 桥接。
  assert.match(
    css,
    /\.kdoc-diff-del \{\s*background: var\(--diff-del-strong\);\s*color: var\(--diff-del-fg\);/,
  );
  assert.match(
    css,
    /\.kdoc-diff-ins \{\s*background: var\(--diff-add-strong\);\s*color: var\(--diff-add-fg\);/,
  );
});
