import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// WCAG 2 AA 相对亮度对比（与 admin-web themeRatio 同口径的独立实现，
// 避免测试跨包引用 UI 源码）。
function luminance(hex: string): number {
  const channels = [1, 3, 5]
    .map((index) => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map((value) =>
      value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4),
    );
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(foreground: string, background: string): number {
  const a = luminance(foreground);
  const b = luminance(background);
  const [high, low] = a > b ? [a, b] : [b, a];
  return (high + 0.05) / (low + 0.05);
}

function readStyles(): string {
  return fs.readFileSync(path.resolve(__dirname, "../src/styles.css"), "utf8");
}

test("P9-T006: KDoc callout title accents meet WCAG AA 4.5:1 on their surfaces", () => {
  // 回归背景（真实栈验收暴露）：`.kdoc-callout-title` 的文本色直接取
  // `--kdoc-callout-*-accent`，13px/700 属普通文本，必须 ≥4.5:1。
  // amber-600(#d97706)/emerald-600(#059669)/red-600(#dc2626) 在各自浅底
  // 只有 3.07/3.58/4.41:1，VariantTranslationModal 的只读预览 axe 扫描
  // 报 critical 级别 color-contrast。修复=下沉一级到 -700。
  const styles = readStyles();
  const pairs: Array<[string, string, string]> = [
    ["info", "#2563eb", "#eff6ff"],
    ["tip", "#047857", "#ecfdf5"],
    ["warning", "#b45309", "#fffbeb"],
    ["danger", "#b91c1c", "#fef2f2"],
  ];
  for (const [kind, accent, bg] of pairs) {
    assert.match(
      styles,
      new RegExp(`--kdoc-callout-${kind}-accent: [^;]*${accent}`),
      `${kind} accent must stay ${accent} in kdoc-renderer styles`,
    );
    assert.match(
      styles,
      new RegExp(`--kdoc-callout-${kind}-bg: [^;]*${bg}`),
      `${kind} background must stay ${bg} in kdoc-renderer styles`,
    );
    const ratio = contrastRatio(accent, bg);
    assert.ok(
      ratio >= 4.5,
      `${kind} callout title contrast ${ratio.toFixed(2)}:1 must satisfy WCAG AA 4.5:1`,
    );
  }
});
