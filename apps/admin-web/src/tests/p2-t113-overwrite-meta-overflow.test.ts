import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(srcRoot, relPath), "utf8");
}

/**
 * P2-T113 真实栈联合验收暴露的窄视口横向溢出回归：
 * 覆盖弹窗元信息里渲染的是「当前草稿的强 ETag」——真实后端的 ETag 是长不透明令牌
 * （如 `"w1-<毫秒>-<随机后缀>"`），而 fixture 演示的短 ETag 掩盖了这个问题。
 * 未加换行约束时长令牌会把 `sm:grid-cols-2` 的网格列撑宽，390px 视口下弹窗
 * 出现横向溢出（实测 105–144px）。
 *
 * 该断言是接线护栏：ETag 必须渲染在允许 `break-all` 的容器内，且所在元信息行
 * 具备 `min-w-0` 以允许收缩。
 */
test("ImportOverwriteModal wraps the strong ETag so narrow viewports cannot overflow", () => {
  const source = readSrc("components/transfer/ImportOverwriteModal.tsx");

  assert.match(
    source,
    /min-w-0[^"]*font-mono[^"]*"[\s\S]{0,200}ETag/,
    "元信息行的 ETag 容器必须带 min-w-0 且为等宽字体行",
  );
  // 元信息行与底部操作行都会渲染强 ETag：两处都必须 break-all 包裹。
  const wrapped = source.match(
    /<span className="break-all">\{previewEtag\}<\/span>/g,
  );
  assert.equal(
    wrapped?.length ?? 0,
    2,
    "元信息行与底部 If-Match 提示都必须以 break-all 包裹强 ETag",
  );
  assert.doesNotMatch(
    source,
    /ETag\{" "\}\s*\n\s*\{previewEtag\}/,
    "ETag 不得直接作为不可断行文本渲染",
  );
  assert.doesNotMatch(
    source,
    /If-Match（\{previewEtag\}）覆盖草稿/,
    "底部 If-Match 提示不得把强 ETag 作为不可断行文本嵌入",
  );
});

/**
 * 同一类问题（长不透明令牌直接渲染）在每个导入表面都必须有换行/截断策略：
 * 向导的 SHA-256 摘要截断、任务抽屉的 jobId 行使用 truncate。
 */
test("other import surfaces keep long tokens wrapped or truncated", () => {
  const wizard = readSrc("components/transfer/ImportSpaceWizardModal.tsx");
  const drawer = readSrc("components/transfer/TransferJobsDrawer.tsx");

  assert.match(
    wizard,
    /preview\.sourceSha256\.slice\(0, 12\)/,
    "向导单篇摘要必须截断 SHA-256 展示",
  );
  assert.match(
    drawer,
    /truncate font-mono[\s\S]{0,400}job\.jobId/,
    "任务抽屉的 jobId 行必须 truncate",
  );
});
