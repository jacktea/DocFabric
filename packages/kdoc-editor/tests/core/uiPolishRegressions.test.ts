import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { supportsBlockAiMenu } from "../../src/core/index.ts";

test("supportsBlockAiMenu enables AI rewrite only for text-bearing blocks", () => {
  for (const kind of [
    "paragraph",
    "heading",
    "blockquote",
    "bulletList",
    "orderedList",
    "taskList",
    "callout",
    "steps",
    "tabs",
    "details",
    "codeBlock",
  ]) {
    assert.equal(
      supportsBlockAiMenu(kind),
      true,
      `expected supportsBlockAiMenu(${kind}) === true`,
    );
  }

  for (const kind of [
    "image",
    "table",
    "drawingBlock",
    "attachment",
    "horizontalRule",
    "mathBlock",
    "mermaidBlock",
    "snippetRef",
    "documentRef",
    "apiRef",
    "embed",
    null,
    undefined,
  ]) {
    assert.equal(
      supportsBlockAiMenu(kind),
      false,
      `expected supportsBlockAiMenu(${String(kind)}) === false`,
    );
  }
});

test("annotation and block highlights narrow from outer row wrappers to image/table/attachment frames", () => {
  const stylesSrc = readFileSync(
    new URL("../../src/core/styles.css", import.meta.url),
    "utf8",
  );
  assert.match(
    stylesSrc,
    /\.image-block\.kdoc-annotation-block \.image-figure/,
  );
  assert.match(
    stylesSrc,
    /\.kdoc-table-scroll\.kdoc-annotation-block > \.kdoc-table/,
  );
  assert.match(
    stylesSrc,
    /\.attachment-block\.kdoc-annotation-block \.attachment-card/,
  );
  assert.match(
    stylesSrc,
    /\.kdoc-body \.kdoc-table-scroll\.kdoc-annotation-block/,
  );
});

test("TableInsertGuide uses 8px row/col handler trays", () => {
  const guideSrc = readFileSync(
    new URL("../../src/react/chrome/TableInsertGuide.tsx", import.meta.url),
    "utf8",
  );
  assert.match(guideSrc, /-top-2 left-0 right-0 h-2/);
  assert.match(guideSrc, /top-0 -left-2 w-2/);
  assert.doesNotMatch(guideSrc, /-top-3 left-0 right-0 h-3/);
  assert.doesNotMatch(guideSrc, /top-0 -left-3 w-3/);
});

test("kdoc-editor-shell stays static inside .editor-page so overlays align with pageRect", () => {
  const stylesSrc = readFileSync(
    new URL("../../src/core/styles.css", import.meta.url),
    "utf8",
  );
  assert.match(
    stylesSrc,
    /\.kdoc-editor-shell\s*\{\s*position:\s*relative;\s*\}/,
  );
  assert.match(
    stylesSrc,
    /\.editor-page\s+\.kdoc-editor-shell\s*\{\s*position:\s*static;\s*\}/,
  );
});

test("self-contained .kdoc-ui-* primitives live in @layer components and portal select/dialog targets receive theme tokens", () => {
  const stylesSrc = readFileSync(
    new URL("../../src/core/styles.css", import.meta.url),
    "utf8",
  );
  const themeSrc = readFileSync(
    new URL("../../src/core/theme.css", import.meta.url),
    "utf8",
  );
  const colorPickerSrc = readFileSync(
    new URL("../../src/react/chrome/ColorPickerPanels.tsx", import.meta.url),
    "utf8",
  );
  const borderPanelSrc = readFileSync(
    new URL("../../src/react/chrome/BorderPanel.tsx", import.meta.url),
    "utf8",
  );

  // @layer components wraps .kdoc-ui-btn / .kdoc-ui-select-* / .kdoc-ui-dialog-*
  assert.match(stylesSrc, /@layer components\s*\{\s*\.kdoc-ui-btn\b/);
  assert.match(
    stylesSrc,
    /@layer components\s*\{\s*\.kdoc-ui-dialog-overlay\b/,
  );

  // 本包 CSS 常先于宿主 Tailwind 注入：必须自带标准层序声明，否则 components
  // 被注册为最低层，Tailwind preflight 会压掉原语边框/背景（AI 面板回归项）。
  assert.match(
    stylesSrc,
    /@layer\s+properties,\s*theme,\s*base,\s*components,\s*utilities;/,
  );

  // Select trigger must not stretch to 100% inside flex toolbars; bubble select stays 28px compact
  assert.match(
    stylesSrc,
    /\.kdoc-ui-select-trigger\s*\{[^}]*width:\s*fit-content;/,
  );
  assert.match(
    stylesSrc,
    /\.editor-bubble\s+\.editor-bubble-select\s*\{[^}]*width:\s*auto;[^}]*height:\s*28px;/,
  );
  // 右边缘选区时气泡受可视空间约束，触发器标签必须单行（否则逐字竖排）
  assert.match(
    stylesSrc,
    /\.editor-bubble\s+\.editor-bubble-select\s*\{[^}]*white-space:\s*nowrap;/,
  );

  // Light and dark theme rules bind tokens onto portaled SelectContent and DialogOverlay
  const lightWhere = themeSrc.match(/:where\([\s\S]*?\)\s*\{/)?.[0] ?? "";
  assert.match(lightWhere, /\.kdoc-ui-select-content/);
  assert.match(lightWhere, /\.kdoc-ui-dialog-overlay/);
  const darkWhere =
    themeSrc.match(
      /\[data-console-appearance="dark"\][\s\S]*?:where\(([\s\S]*?)\)/,
    )?.[1] ?? "";
  assert.match(darkWhere, /\.kdoc-ui-select-content/);
  assert.match(darkWhere, /\.kdoc-ui-dialog-overlay/);

  // Icon triggers in ColorPickerPanels and BorderPanel explicitly match 28px icon-sm height
  assert.match(
    colorPickerSrc,
    /TextColorControl[\s\S]*?<Button[\s\S]*?size="icon-sm"/,
  );
  assert.match(
    colorPickerSrc,
    /FillColorControl[\s\S]*?<Button[\s\S]*?size="icon-sm"/,
  );
  assert.match(
    borderPanelSrc,
    /BorderControl[\s\S]*?<Button[\s\S]*?size="icon-sm"/,
  );
});

test("image lightbox backdrop neutralizes the shared button size so it fills the viewport", () => {
  const stylesSrc = readFileSync(
    new URL("../../src/core/styles.css", import.meta.url),
    "utf8",
  );
  const rule =
    /\.image-lightbox-backdrop\s*\{([\s\S]*?)\}/.exec(stylesSrc)?.[1] ?? "";
  assert.match(rule, /position:\s*absolute;/);
  assert.match(rule, /inset:\s*0;/);
  // ghost Button 的 size-default 固定 34px 高度会覆盖 inset:0 的 bottom，
  // 必须显式 height:auto + padding:0 才能铺满视口。
  assert.match(rule, /height:\s*auto;/);
  assert.match(rule, /padding:\s*0;/);
  assert.match(rule, /border-radius:\s*0;/);
});

test("image bubble toolbar keeps replace and fullscreen icons semantically distinct", () => {
  const editorSrc = readFileSync(
    new URL("../../src/react/KdocEditor.tsx", import.meta.url),
    "utf8",
  );
  const iconSrc = readFileSync(
    new URL("../../src/react/chrome/EditorIcon.tsx", import.meta.url),
    "utf8",
  );
  const replaceGlyph = /replace:\s*'([^']+)'/.exec(iconSrc)?.[1] ?? "";
  const maximizeGlyph = /maximize:\s*'([^']+)'/.exec(iconSrc)?.[1] ?? "";
  assert.match(maximizeGlyph, /polyline points="15 3 21 3 21 9"/);
  assert.doesNotMatch(replaceGlyph, /polyline points="15 3 21 3 21 9"/);
  assert.match(replaceGlyph, /m17 2 4 4-4 4/);

  const imageBubble = editorSrc.slice(
    editorSrc.indexOf('bubbleContext === "image"'),
    editorSrc.indexOf('bubbleContext === "attachment"'),
  );
  assert.match(imageBubble, /icon="maximize"/);
  assert.match(imageBubble, /imageDisplay\.current\.onPreview/);
  assert.match(imageBubble, /icon="replace"/);
});
