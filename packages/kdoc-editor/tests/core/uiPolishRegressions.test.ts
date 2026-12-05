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
