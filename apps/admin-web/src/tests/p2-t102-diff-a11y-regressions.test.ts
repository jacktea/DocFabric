// P2-T102：真实栈验收暴露并修复的无障碍 / 对比度缺陷回归。
//
// 三处真实缺陷（均由 Chromium + @axe-core/playwright 在真实栈验收中检出）：
//  1. 差异视图的 `role="tablist"` 曾包住「展开全部变更页签」按钮，触发
//     axe `aria-required-children`（critical）；tablist 必须只含 role="tab"。
//  2. 差异表格的横向滚动容器与修订历史只读预览滚动区不可聚焦，触发
//     axe `scrollable-region-focusable`（serious）；键盘用户无法滚动查看。
//  3. 片段卡片在差异视图浅紫底色上的 `修订 #n` 只有 4.33:1。深色代码画布上的
//     红删绿增另由 `packages/kdoc-editor/tests/core/diffStyles.test.ts` 覆盖。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");
function findRepoRoot(): string {
  let dir = process.cwd();
  while (dir !== path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    dir = path.dirname(dir);
  }
  return process.cwd();
}
const repoRoot = findRepoRoot();

const readAdminSrc = (relPath: string) =>
  fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
const readRepoFile = (relPath: string) =>
  fs.readFileSync(path.join(repoRoot, relPath), "utf8");

test("P2-T102 diff HTML keeps a spec-conformant tablist and focusable scroll regions", () => {
  const renderer = readRepoFile("packages/kdoc-editor/src/core/diffRender.ts");

  // tablist 只包住页签按钮组，「展开全部变更页签」留在同级工具位。
  assert.match(
    renderer,
    /<div class="kdoc-diff-tabs-list" role="tablist" aria-label="变更页签">\$\{barButtons\}<\/div>\$\{expandToggleBtn\}/,
  );
  assert.doesNotMatch(
    renderer,
    /class="kdoc-tabs-bar kdoc-diff-tabs-bar" role="tablist"/,
  );

  // 两个差异表格滚动容器（常规 + 重构兜底）都必须可聚焦。
  const focusableTableScrollers =
    renderer.match(/<div class="kdoc-table-scroll" tabindex="0">/g) ?? [];
  assert.equal(
    focusableTableScrollers.length,
    2,
    "both diff table scroll wrappers must be keyboard focusable",
  );
});

test("P2-T102 revision-history read-only previews expose a focusable scroll region", () => {
  for (const [file, label] of [
    ["components/snippets/SnippetEditorView.tsx", "只读内容滚动区"],
    ["components/faqs/FaqEditorView.tsx", "只读答案滚动区"],
  ] as const) {
    const src = readAdminSrc(file);
    const block = src.match(
      /<div\s+className="border border-border rounded-md p-2 bg-muted\/20 max-h-40 overflow-y-auto"\s+tabIndex=\{0\}\s+role="group"\s+aria-label=\{`[^`]*`\}\s*>/,
    );
    assert.ok(
      block,
      `${file} must render the read-only history preview as a focusable group (${label})`,
    );
  }

  for (const [file, label] of [
    ["components/editor/DocumentAiModal.tsx", "文档 AI"],
    ["components/editor/VariantTranslationModal.tsx", "变体翻译"],
  ] as const) {
    const src = readAdminSrc(file);
    assert.match(
      src,
      /className="max-h-72 overflow-y-auto rounded-lg border border-border bg-surface p-4"\s+tabIndex=\{0\}\s+role="group"/,
      `${label} read-only preview must stay keyboard scrollable`,
    );
  }
});

test("P2-T102 snippet card meta stays readable on tinted diff surfaces", () => {
  const css = readRepoFile("packages/kdoc-editor/src/core/styles.css");
  assert.match(
    css,
    /\.kdoc-diff \.kdoc-snippet-revision,\s*\n\.kdoc-diff \.kdoc-diff-snippet-meta \{\s*color: var\(--muted-foreground, #475569\);/,
  );
  // 深色代码画布上的红删绿增覆盖规则必须存在（详见 kdoc-editor 的 diffStyles 测试）。
  assert.match(css, /\.kdoc-diff-source-scroll \.kdoc-diff-del,/);
  assert.match(css, /\.kdoc-diff-code-scroll \.kdoc-diff-ins,/);
});
