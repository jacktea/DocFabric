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
  let parenDepth = 0;
  let braceDepth = 0;
  const stripped = themeCss.replace(/\/\*[\s\S]*?\*\//g, "");
  for (let i = 0; i < stripped.length; i += 1) {
    const ch = stripped[i];
    if (ch === "(") parenDepth += 1;
    else if (ch === ")") parenDepth -= 1;
    else if (ch === "{") braceDepth += 1;
    else if (ch === "}") braceDepth -= 1;
    assert.ok(parenDepth >= 0, `unmatched ')' in theme.css at offset ${i}`);
    assert.ok(braceDepth >= 0, `unmatched '}' in theme.css at offset ${i}`);
  }
  assert.equal(parenDepth, 0, "unclosed '(' in theme.css");
  assert.equal(braceDepth, 0, "unclosed '{' in theme.css");
  assert.match(
    themeCss,
    /:where\(\s*\[data-console-appearance="dark"\],/,
    "dark appearance selector must open :where(...)",
  );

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

test("dark syntax palette binds directly to every .kdoc-body surface with overridable tokens", () => {
  // P9-T016：预览/弹窗根节点自身就是 .kdoc-body，容器限定选择器会漏掉它，
  // 导致浅色 tok-fn (#1d4ed8) 落在深色代码背景上（axe color-contrast）。
  // 同时预留 --kdoc-editor-tok-* 供宿主自定义语法高亮。
  assert.match(
    themeCss,
    /html\[data-console-appearance="dark"\] \.kdoc-body,[\s\S]*?--kdoc-tok-fn: var\(--kdoc-editor-tok-fn, #93c5fd\);/,
  );
  for (const token of [
    "--kdoc-code-bg: var(\n    --kdoc-editor-code-bg,",
    "--kdoc-code-bar: var(\n    --kdoc-editor-code-bar,",
    "--kdoc-code-border: var(\n    --kdoc-editor-code-border,",
    "--kdoc-code-text: var(\n    --kdoc-editor-code-text,",
    "--kdoc-code-muted: var(\n    --kdoc-editor-code-muted,",
    "--kdoc-code-copied-fg: var(\n    --kdoc-editor-code-copied-fg,",
    "--kdoc-tok-kw: var(--kdoc-editor-tok-kw, #7c3aed);",
    "--kdoc-tok-str: var(--kdoc-editor-tok-str, #047857);",
    "--kdoc-tok-num: var(--kdoc-editor-tok-num, #b45309);",
    "--kdoc-tok-com: var(--kdoc-editor-tok-com, #516072);",
    "--kdoc-tok-fn: var(--kdoc-editor-tok-fn, #1d4ed8);",
    "--kdoc-tok-key: var(--kdoc-editor-tok-key, #0369a1);",
    "--kdoc-tok-pun: var(--kdoc-editor-tok-pun, #475569);",
  ]) {
    assert.ok(themeCss.includes(token), `missing overridable token ${token}`);
  }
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

test("auto dark media query matches dark theme tokens 100%, light honors --console-*, and dark-host light isolates", () => {
  verifyThemeTokenParity(themeCss);
  assert.match(themeCss, /\[data-kdoc-editor-theme="light"\] \.kdoc-body/);
  assert.match(themeCss, /\/\* @shadow-host-light-isolated \*\//);
  assert.match(themeCss, /\/\* @shadow-host-light-isolated-body \*\//);
  assert.match(themeCss, /@media \(prefers-color-scheme: dark\)/);
  assert.doesNotMatch(
    themeCss,
    /--kdoc-editor-inline-code-bg:\s*rgb\(148 163 184 \/ 0\.14\)/,
    "dark/auto inline code bg must follow host/recessed tokens",
  );
  assert.doesNotMatch(
    themeCss,
    /--kdoc-editor-inline-code-border:\s*rgb\(148 163 184 \/ 0\.28\)/,
    "dark/auto inline code border must follow host/border tokens",
  );
});

test("diff and comparison styles fall back to --kdoc-editor-* instead of hardcoded default green/white", () => {
  for (const literalFallback of [
    /var\(--accent,\s*#e1efe7\)/i,
    /var\(--secondary,\s*#eef2ef\)/i,
    /var\(--primary,\s*#1a5e48\)/i,
    /var\(--ring,\s*#1a5e48\)/i,
    /var\(--border,\s*#d8e1dc\)/i,
    /var\(--card,\s*#ffffff\)/i,
    /var\(--foreground,\s*#1a2821\)/i,
  ]) {
    assert.doesNotMatch(
      stylesCss,
      literalFallback,
      `styles.css should fall back to --kdoc-editor-* instead of ${literalFallback}`,
    );
  }
});

test("readonly blocks share editable visual layout and section hover uses non-layout outline", () => {
  const readonlyRule = stylesCss.match(
    /\.tiptap \.kdoc-block-readonly,\s*\.tiptap \[data-kdoc-readonly="true"\]\s*\{([^}]*)\}/,
  );
  assert.ok(readonlyRule, "readonly block hook rule must remain defined");
  assert.doesNotMatch(
    readonlyRule[1],
    /(^|[;\s])(border|padding|background|margin)(-[\w-]+)?\s*:/,
    "readonly blocks must not add left border, background, or indentation",
  );

  const sectionHoverRule = stylesCss.match(
    /\.kdoc-section:hover\s*\{([^}]*)\}/,
  );
  assert.ok(sectionHoverRule, "section hover rule must be defined");
  assert.match(sectionHoverRule[1], /outline-color:/);
  assert.doesNotMatch(sectionHoverRule[1], /(^|[;\s])border(-[\w-]+)?\s*:/);
  assert.match(
    stylesCss,
    /\.kdoc-section\s*\{[^}]*border-radius:\s*0;/,
    "section hover frame must use sharp corners (no border-radius)",
  );
  assert.match(
    stylesCss,
    /\.kdoc-section\s*\{[^}]*outline:\s*1px solid transparent;/,
  );
});
