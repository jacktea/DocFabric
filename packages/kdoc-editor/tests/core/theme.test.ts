import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verifyThemeTokenParity } from "../../../../scripts/generate-kdoc-editor-styles.mjs";

const pkg = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
) as { exports: Record<string, string> };
const themeCss = readFileSync(
  new URL("../../src/core/theme.css", import.meta.url),
  "utf8",
);
const stylesCss = readFileSync(
  new URL("../../src/core/styles.css", import.meta.url),
  "utf8",
);

test("package exposes standalone editor theme.css and styles.css imports it", () => {
  assert.equal(pkg.exports["./theme.css"], "./dist/theme.css");
  assert.equal(pkg.exports["./styles.css"], "./dist/styles.css");
  assert.match(stylesCss, /@import\s+"\.\/theme\.css";/);
});

test("editor theme defines light/dark semantic tokens and bridges all KDoc blocks", () => {
  for (const token of [
    "--kdoc-editor-page",
    "--kdoc-editor-surface",
    "--kdoc-editor-recessed",
    "--kdoc-editor-hover",
    "--kdoc-editor-selected",
    "--kdoc-editor-border",
    "--kdoc-editor-text",
    "--kdoc-editor-muted",
    "--kdoc-editor-accent",
    "--kdoc-editor-step-bg",
    "--kdoc-editor-tabs-bar-bg",
    "--kdoc-editor-snippet-bg",
    "--kdoc-editor-snippet-badge-bg",
    "--kdoc-editor-ref-bg",
    "--kdoc-editor-attachment-bg",
    "--kdoc-editor-table-header-bg",
  ]) {
    assert.ok(themeCss.includes(token), `missing editor theme token ${token}`);
  }
  assert.match(themeCss, /\[data-console-appearance="dark"\]/);
  for (const bridge of [
    "--kdoc-step-bg:",
    "--kdoc-tabs-bar-bg:",
    "--kdoc-snippet-bg:",
    "--kdoc-details-bg:",
    "--kdoc-ref-bg:",
    "--kdoc-attachment-bg:",
    "--kdoc-table-header-bg:",
    "--kdoc-math-error:",
  ]) {
    assert.ok(themeCss.includes(bridge), `missing .kdoc-body bridge ${bridge}`);
  }
});

test("dark syntax palette binds directly to every .kdoc-body surface", () => {
  // P9-T016：预览/弹窗根节点自身就是 .kdoc-body，容器限定选择器会漏掉它，
  // 导致浅色 tok-fn (#1d4ed8) 落在深色代码背景上（axe color-contrast）。
  assert.match(
    themeCss,
    /html\[data-console-appearance="dark"\] \.kdoc-body,[\s\S]*?--kdoc-tok-fn: #93c5fd;/,
  );
});

test("editor styles no longer hardcode legacy purple/blue hex fallbacks", () => {
  for (const legacyHex of [
    /#5945d4/i,
    /#4e37cb/i,
    /#c7c3e2/i,
    /#ddd9ed/i,
    /#f1eeff/i,
    /#f2efff/i,
    /#7b67ec/i,
    /#3370ff/i,
    /#3730a3/i,
    /#5540d9/i,
  ]) {
    assert.doesNotMatch(
      stylesCss,
      legacyHex,
      `legacy hardcoded color ${legacyHex} must use --kdoc-editor-* tokens`,
    );
  }
});

test("auto dark media query matches dark theme tokens 100% and explicit light theme resets with literals", () => {
  verifyThemeTokenParity(themeCss);
  assert.match(themeCss, /\[data-kdoc-editor-theme="light"\] \.kdoc-body/);
  assert.match(themeCss, /@media \(prefers-color-scheme: dark\)/);
});
