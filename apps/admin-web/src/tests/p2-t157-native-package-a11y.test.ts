// P2-T157 真实栈验收暴露并修复的无障碍缺陷回归：
// ImportWarningsPanel 的告警/图片滚动列表与导入向导目录树滚动区曾缺少键盘
// 聚焦能力，触发 axe `scrollable-region-focusable`（serious）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");
const readSrc = (rel: string) =>
  fs.readFileSync(path.join(srcRoot, rel), "utf8");

test("P2-T157 import warnings and preview scroll regions are keyboard focusable", () => {
  const warnings = readSrc("components/transfer/ImportWarningsPanel.tsx");
  assert.match(
    warnings,
    /className="max-h-44 space-y-1\.5 overflow-y-auto pr-1"\s+tabIndex=\{0\}\s+aria-label="结构化降级与处理告警列表"/,
    "warning list must stay keyboard focusable",
  );
  assert.match(
    warnings,
    /className="max-h-32 space-y-1 overflow-y-auto border-t border-border\/70 pt-2 text-\[11px\] text-muted-foreground"\s+tabIndex=\{0\}\s+aria-label="导入图片引用列表"/,
    "image reference list must stay keyboard focusable",
  );

  const wizard = readSrc("components/transfer/ImportSpaceWizardModal.tsx");
  assert.match(
    wizard,
    /className="max-h-64 overflow-y-auto overflow-x-hidden rounded-xl border border-border bg-muted\/15 p-2"\s+tabIndex=\{0\}\s+role="group"\s+aria-label="待导入目录树预览滚动区"/,
    "tree preview scroll region must stay keyboard focusable",
  );
});

test("P2-T157 transfer jobs drawer delete label contains visible text", () => {
  const drawer = readSrc("components/transfer/TransferJobsDrawer.tsx");
  assert.match(
    drawer,
    /data-testid=\{`transfer-job-delete-\$\{job\.jobId\}`\}\s+aria-label=\{`删除记录：\$\{transferJobTypeLabel\(job\.jobType\)\}`\}/,
    "delete action accessible name must contain the visible '删除记录' text",
  );
});
