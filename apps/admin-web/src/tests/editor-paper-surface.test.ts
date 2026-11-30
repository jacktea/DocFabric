// 用户直报（2026-11-30）：编辑器纸面方案 B——正文列固定走 console surface
// 纸面，画布区保留主题 canvas tint 作「桌面」，以 console-line 细线分界。
// 守卫：三个编辑器共用一套类，纸面规则与暗色桥接不得回退。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

function readAdminSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

test("editor canvas paints the paper surface on .editor-page with a hairline desk divider", () => {
  const css = readAdminSrc("index.css");

  // 桌面：画布区留 gutter，纸面不贴边。
  assert.match(
    css,
    /\.editor-workspace \.editor-canvas\s*\{[\s\S]*?padding: 16px 16px 56px;/,
  );

  // 纸面：背景固定走 --kdoc-editor-page（= console surface，亮/暗各自成对定义），
  // 细线分界 + 圆角；不得写死纯白十六进制（深邃松夜会破）。
  // 注：同名选择器还有 padding-inline 规则在先，这里必须锚定含 background 的规则体。
  const paper = css.match(
    /\.editor-workspace \.editor-canvas \.editor-page\s*\{[^}]*background: var\(--kdoc-editor-page[^}]*\}/,
  );
  assert.ok(paper, "paper surface rule must exist");
  assert.match(paper[0], /background: var\(--kdoc-editor-page/);
  assert.match(paper[0], /border: 1px solid var\(--console-line/);
  assert.match(paper[0], /border-radius: var\(--radius/);
  assert.doesNotMatch(paper[0], /background:\s*#(fff|ffffff)\b/);
});

test("dark bridge keeps nested page tokens on the console surface, not the canvas", () => {
  const css = readAdminSrc("index.css");
  const block = css.match(
    /\[data-console-appearance="dark"\]\s+\.document-editor\s+\.editor-page\s+\.kdoc-body[^{]*\{[\s\S]*?\n\}/,
  );
  assert.ok(block, "dark KDoc token bridge must exist");
  // 纸面为 surface 后，嵌套元素（勾选框/图片底/popover）经 renderer 回退链
  // 读取 --preview-page；若仍指向 --background（= canvas）会比纸面更暗，层次凹陷。
  assert.match(block[0], /--preview-page: var\(--console-surface\)/);
  assert.doesNotMatch(block[0], /--preview-page: var\(--background\)/);
});
