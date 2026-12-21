// 编辑器优化批次（步骤条/横向页签/折叠块/编辑态链接交互）的接线契约。
// 源码级断言与 document-toc.test.ts 同款；DOM 行为由 kdoc-renderer 的
// tabs-behavior.test.ts 与 kdoc-editor 的 tabsNodeView.test.ts 覆盖。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractDocumentPreviewExcerpt } from "../editor/documentReference.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const read = (...segments: string[]) =>
  fs.readFileSync(path.join(repoRoot, ...segments), "utf8");

test("edit mode routes documentLink clicks to the preview popover, preview mode opens directly", () => {
  const editor = read("packages/kdoc-editor/src/react/KdocEditor.tsx");
  // 编辑态：documentLink → LinkPreviewPopover（同一链接再点收起）。
  assert.match(editor, /LinkPreviewPopover/);
  assert.match(editor, /current\.trigger === documentLink/);
  // 预览态：直接 open（站点读者端 <a> 直跳不受影响）。
  assert.match(editor, /if \(preview\) \{[\s\S]*?documentReferences\?\.open/);
  // 页内锚点 `#blockId` 在编辑态同样滚动定位（jumpToBlock 共用）。
  assert.match(editor, /const jumpToBlock = \(blockId: string\)/);
  assert.match(editor, /onClickCapture=\{previewNavigate\}/);
  // 引用弹层/链接弹层自身的点击不参与导航。
  assert.match(
    editor,
    /target\.closest\("\.kdoc-ref-wrapper"\)|target\.closest\("\.kdoc-link-popover"\)/,
  );
});

test("the link preview popover mirrors the reference popover with three actions", () => {
  const popover = read(
    "packages/kdoc-editor/src/react/chrome/LinkPreviewPopover.tsx",
  );
  assert.match(popover, /documentReferences[\s\S]*resolve\(/);
  // 截图 1 的操作行：打开目标（原「查看原文」）/ 更换目标 / 移除引用。
  assert.match(popover, /打开目标/);
  assert.match(popover, /更换目标/);
  assert.match(popover, /移除引用/);
  assert.match(popover, /documentReferences\.open\(documentId, blockId\)/);
  // 更换目标复用宿主引用选择器，基于 occurrenceId 回写同一段文字。
  assert.match(popover, /replaceDocumentLinkOccurrence/);
  assert.match(popover, /onRequestDocumentLink/);
  // 移除引用摘除整段 mark。
  assert.match(popover, /removeDocumentLinkOccurrence/);
  // 编辑操作仅在可编辑且有 occurrence 时出现。
  assert.match(popover, /const canEdit = editable && Boolean\(occurrenceId\)/);
  // 摘要是嵌套预览：不发 id、抑制链接。
  assert.match(popover, /emitBlockIds: false/);
  assert.match(popover, /suppressLinks: true/);
  // 定位与关闭语义复用共享工具。
  assert.match(popover, /positionKdocPopover/);
  assert.match(popover, /isInsideKdocPopover/);
});

test("same-document anchor clicks scroll and flash in both modes", () => {
  const editor = read("packages/kdoc-editor/src/react/KdocEditor.tsx");
  // jumpToBlock 内部：展开隐藏页签 → 块闪烁 decoration → scrollIntoView。
  assert.match(editor, /revealTabSection\(element\)/);
  assert.match(editor, /blockHighlightKey[\s\S]*blockId[\s\S]*inline: null/);
  assert.match(editor, /scrollIntoView\(\{ block: "center" \}\)/);
  // scrollToBlock（宿主定位入口）同样先展开隐藏页签。
  assert.match(
    editor,
    /scrollToBlock\(blockId(?:,\s*options)?\) \{[\s\S]*?revealTabSection\(el\)/,
  );
});

test("details expansion lives in a NodeView-owned shell, never on PM-managed attributes", () => {
  const extensions = read("packages/kdoc-editor/src/core/extensions.ts");
  // kdocDetailsToggle 插件已被移除：写 PM 管理元素的 open 会被重绘丢弃。
  assert.doesNotMatch(extensions, /kdocDetailsToggle/);
  assert.match(extensions, /import \{ DetailsNodeView \}/);
  assert.match(
    extensions,
    /name === "details"[\s\S]*?new DetailsNodeView\(props\)/,
  );
  const nodeView = read("packages/kdoc-editor/src/core/detailsNodeView.ts");
  // 展开状态存 NodeView 自有 dom（原生 details open 语义）。
  assert.match(nodeView, /document\.createElement\("details"\)/);
  assert.match(nodeView, /this\.dom\.open = !this\.dom\.open/);
  assert.match(nodeView, /kdoc-details-summary/);
  assert.match(nodeView, /contenteditable/);
  // 共享渲染器仍输出原生 <details><summary>。
  const renderer = read("packages/kdoc-renderer/src/render.ts");
  assert.match(renderer, /<details\$?\{?[\s\S]*?class="kdoc-details"><summary/);
});

test("clicking a tab header moves the selection into that tab content", () => {
  const nodeView = read("packages/kdoc-editor/src/core/tabsNodeView.ts");
  // 顶部「标签页」名称输入框跟随选区（editor.getAttributes("tab")）。
  assert.match(nodeView, /selectActiveTabContent/);
  assert.match(nodeView, /TextSelection\.near/);
  assert.match(nodeView, /setSelection/);
});

test("the reader and admin preview attach the shared tabs behavior", () => {
  const layout = read("apps/site-renderer/src/layouts/ReaderLayout.astro");
  assert.match(layout, /attachKdocTabs/);
  assert.match(layout, /attachKdocTabs\(document\.body\)/);
  const preview = read("apps/admin-web/src/components/sites/PreviewReader.tsx");
  assert.match(preview, /attachKdocTabs\(container\)/);
});

test("editor chrome carries the link popover shell with padding and link pointer", () => {
  const styles = read("packages/kdoc-editor/src/core/styles.css");
  assert.match(
    styles,
    /\.kdoc-link-popover \{[\s\S]*?padding:\s*0\.75rem 0\.9rem/,
  );
  assert.match(styles, /\.kdoc-link-popover \{[\s\S]*?width:\s*min\(560px/);
  assert.match(
    styles,
    /\[data-kdoc-editor\] span\.kdoc-link \{[^}]*cursor: pointer/,
  );
});

test("KdocEditor syncs contextual toolbar state for tab switches and edits details summary", () => {
  const editor = read("packages/kdoc-editor/src/react/KdocEditor.tsx");
  assert.match(editor, /contextualStateKey/);
  assert.match(editor, /syncContextual\(e\)/);
  assert.match(editor, /data-testid="details-toolbar"/);
  assert.match(editor, /DetailsSummaryField/);
  assert.match(editor, /editor\.isActive\("details"\)/);
  const icons = read("packages/kdoc-editor/src/react/chrome/EditorIcon.tsx");
  assert.match(icons, /details:\s*\n?\s*'<svg/);
});

test("extractDocumentPreviewExcerpt returns a concise summary for whole-document links", () => {
  assert.equal(
    extractDocumentPreviewExcerpt({ type: "doc", content: [] }),
    null,
  );
  const longText = "甲".repeat(300);
  const preview = extractDocumentPreviewExcerpt({
    type: "doc",
    content: [
      { type: "image", attrs: { id: "img-1", assetId: "ast-1" } },
      { type: "paragraph", attrs: { id: "p-empty" }, content: [] },
      {
        type: "heading",
        attrs: { id: "h-1", level: 2 },
        content: [{ type: "text", text: "概览" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-1" },
        content: [
          {
            type: "text",
            text: longText,
            marks: [
              {
                type: "documentLink",
                attrs: { occurrenceId: "occ-1", documentId: "doc-x" },
              },
            ],
          },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p-2" },
        content: [{ type: "text", text: "不应出现的后续段落" }],
      },
    ],
  });
  assert.ok(preview);
  assert.equal(preview.length, 2);
  assert.equal(preview[0]?.type, "heading");
  assert.equal(preview[1]?.type, "paragraph");
  const textNode = preview[1]?.content?.[0];
  assert.ok(textNode?.text?.endsWith("…"));
  assert.ok((textNode?.text?.length ?? 0) < 230);
  assert.equal(textNode?.marks, undefined, "嵌套链接 mark 已被剥离");

  const docEditor = read(
    "apps/admin-web/src/components/editor/DocumentEditor.tsx",
  );
  assert.match(docEditor, /extractDocumentPreviewExcerpt/);
});
