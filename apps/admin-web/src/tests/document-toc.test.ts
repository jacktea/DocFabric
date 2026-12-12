import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const docEditorSource = readFileSync(
  new URL("../components/editor/DocumentEditor.tsx", import.meta.url),
  "utf8",
);
const faqEditorSource = readFileSync(
  new URL("../components/faqs/FaqEditorView.tsx", import.meta.url),
  "utf8",
);
const snippetEditorSource = readFileSync(
  new URL("../components/snippets/SnippetEditorView.tsx", import.meta.url),
  "utf8",
);
const documentTocSource = readFileSync(
  new URL(
    "../../../../packages/kdoc-editor/src/react/chrome/DocumentToc.tsx",
    import.meta.url,
  ),
  "utf8",
);

test("DocumentEditor enables the floating collapsible TOC in both edit and preview modes", () => {
  // P8-T019: chrome is a stable module constant instead of an inline object.
  assert.match(
    docEditorSource,
    /<KdocEditor[\s\S]*?mode=\{previewMode \? "preview" : "edit"\}[\s\S]*?chrome=\{documentEditorChrome\}/,
  );
  assert.match(docEditorSource, /documentEditorChrome = \{ toc: true \};/);
});

test("FaqEditorView and SnippetEditorView keep the floating TOC switch disabled in edit and preview modes", () => {
  assert.match(
    faqEditorSource,
    /<KdocEditor[\s\S]*?chrome=\{\{\s*toc:\s*false\s*\}\}/,
  );
  assert.match(
    snippetEditorSource,
    /<KdocEditor[\s\S]*?chrome=\{\{[\s\S]*?toc:\s*false[\s\S]*?\}\}/,
  );
});

test("DocumentToc defaults to collapsed until the user explicitly opens it", () => {
  assert.match(documentTocSource, /useState<boolean>\(true\)/);
});
