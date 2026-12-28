// P2-T102：真实栈验收暴露并修复的无障碍 / 对比度缺陷回归。
//
// 三处真实缺陷（均由 Chromium + @axe-core/playwright 在真实栈验收中检出）：
//  1. 差异视图的 `role="tablist"` 曾包住「展开全部变更页签」按钮，触发
//     axe `aria-required-children`（critical）；tablist 必须只含 role="tab"。
//  2. 差异表格的横向滚动容器与修订历史只读预览滚动区不可聚焦，触发
//     axe `scrollable-region-focusable`（serious）；键盘用户无法滚动查看。
//  3. 片段卡片在差异视图浅紫底色上的 `修订 #n` 只有 4.33:1。深色代码画布上的
//     红删绿增另由外部 `github.com/jacktea/kdoc`（`@jacktea/kdoc-editor`）的 `diffStyles.test.ts` 覆盖。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

const readAdminSrc = (relPath: string) =>
  fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");

test("P2-T102 revision-review scrollable history & full-text regions stay keyboard focusable", () => {
  const workbenchSrc = readAdminSrc(
    "components/editor/ContentReviewWorkbench.tsx",
  );
  assert.match(
    workbenchSrc,
    /<ol[\s\S]*?tabIndex=\{0\}[\s\S]*?aria-label="历史审核记录列表"/,
    "ContentReviewWorkbench history list must remain keyboard focusable",
  );
  assert.match(
    workbenchSrc,
    /tabIndex=\{0\}[\s\S]*?aria-label="只读全文内容预览"/,
    "ContentReviewWorkbench full-text preview must remain keyboard focusable",
  );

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
