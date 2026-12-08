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
  const stylesSrc = readFileSync(
    new URL("../../src/core/styles.css", import.meta.url),
    "utf8",
  );
  assert.match(guideSrc, /kdoc-table-guide-col-tray/);
  assert.match(guideSrc, /kdoc-table-guide-row-tray/);
  assert.match(
    stylesSrc,
    /\.kdoc-table-guide-col-tray\s*\{[^}]*top:\s*-8px;[^}]*height:\s*8px;/s,
  );
  assert.match(
    stylesSrc,
    /\.kdoc-table-guide-row-tray\s*\{[^}]*left:\s*-8px;[^}]*width:\s*8px;/s,
  );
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

test("self-contained .kdoc-ui-* primitives are unlayered before specialized chrome and portal targets receive theme tokens", () => {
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

  // 未分层 + 禁用 :where(.kdoc-ui-*) 降特异度，且原语位于专用组件之前
  assert.doesNotMatch(stylesSrc, /@layer\b/);
  assert.doesNotMatch(stylesSrc, /:where\(\s*\.kdoc-ui-/);

  const uiBtnIdx = stylesSrc.indexOf(".kdoc-ui-btn {");
  const iconBtnIdx = stylesSrc.indexOf(".editor-icon-button {");
  const classicSelectIdx = stylesSrc.indexOf(
    ".kdoc-classic-toolbar .kdoc-classic-select-btn {",
  );
  assert.ok(uiBtnIdx >= 0, "expected .kdoc-ui-btn base rule");
  assert.ok(
    uiBtnIdx < iconBtnIdx && uiBtnIdx < classicSelectIdx,
    ".kdoc-ui-btn primitives must appear before specialized component overrides",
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

  // Light, dark, auto, and explicit light theme rules bind tokens onto [data-kdoc-editor-portal]
  const lightWhere =
    themeSrc.match(/:where\(\s*\[data-kdoc-editor\][\s\S]*?\)\s*\{/)?.[0] ?? "";
  assert.match(lightWhere, /\[data-kdoc-editor-portal\]/);
  assert.match(
    themeSrc,
    /\[data-kdoc-editor-portal\]\[data-kdoc-editor-theme="dark"\]/,
  );
  assert.match(
    themeSrc,
    /\[data-kdoc-editor-portal\]\[data-kdoc-editor-theme="auto"\]/,
  );
  assert.match(
    themeSrc,
    /\[data-kdoc-editor-portal\]\[data-kdoc-editor-theme="light"\]/,
  );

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

test("image lightbox backdrop uses a native button and fills the viewport", () => {
  const lightboxSrc = readFileSync(
    new URL("../../src/react/chrome/ImageLightbox.tsx", import.meta.url),
    "utf8",
  );
  const stylesSrc = readFileSync(
    new URL("../../src/core/styles.css", import.meta.url),
    "utf8",
  );
  assert.match(
    lightboxSrc,
    /<button[\s\S]*?className="image-lightbox-backdrop"/,
  );
  assert.doesNotMatch(
    lightboxSrc,
    /<Button[\s\S]*?className="image-lightbox-backdrop"/,
  );
  const rule =
    /\.image-lightbox-backdrop\s*\{([\s\S]*?)\}/.exec(stylesSrc)?.[1] ?? "";
  assert.match(rule, /position:\s*absolute;/);
  assert.match(rule, /inset:\s*0;/);
  assert.match(rule, /padding:\s*0;/);
  assert.match(rule, /border-radius:\s*0;/);
  assert.doesNotMatch(rule, /height:\s*34px/);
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

test("color picker panels align with border panel proportions and classic popovers keep non-shrinking items & thin scrollbars", () => {
  const stylesSrc = readFileSync(
    new URL("../../src/core/styles.css", import.meta.url),
    "utf8",
  );
  const colorPickerSrc = readFileSync(
    new URL("../../src/react/chrome/ColorPickerPanels.tsx", import.meta.url),
    "utf8",
  );

  // Color preset panels use compact 24px swatches & 312px width (matching BorderPanel's 320px/26px scale)
  assert.match(
    stylesSrc,
    /\.kdoc-color-panel--preset\s*\{[^}]*width:\s*312px;/s,
  );
  assert.match(
    stylesSrc,
    /\.kdoc-ui-btn\.kdoc-color-swatch\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;/s,
  );
  assert.match(
    colorPickerSrc,
    /FillColorPresetCard[\s\S]*?className="kdoc-color-slider-row kdoc-color-slider-row--flush"/,
  );

  // Classic popovers never flex-shrink items/sections when overflowing and style slim rounded scrollbars
  assert.match(
    stylesSrc,
    /\.kdoc-classic-popover\s*\{[^}]*scrollbar-width:\s*thin;[^}]*scrollbar-color:/s,
  );
  assert.match(stylesSrc, /\.kdoc-classic-popover::-webkit-scrollbar-thumb/);
  assert.match(
    stylesSrc,
    /\.kdoc-classic-toolbar\s+\.kdoc-classic-menu-item\s*\{[^}]*flex-shrink:\s*0;[^}]*height:\s*30px;/s,
  );
  assert.match(
    stylesSrc,
    /\.kdoc-classic-more-section\s*\{[^}]*flex-shrink:\s*0;/s,
  );
});
