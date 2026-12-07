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

  // Select trigger must not stretch to 100% inside flex toolbars; bubble select stays 28px compact
  assert.match(
    stylesSrc,
    /\.kdoc-ui-select-trigger\s*\{[^}]*width:\s*fit-content;/,
  );
  assert.match(
    stylesSrc,
    /\.editor-bubble\s+\.editor-bubble-select\s*\{[^}]*width:\s*auto;[^}]*height:\s*28px;/,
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
