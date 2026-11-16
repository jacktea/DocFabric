import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { getSchema } from "@tiptap/core";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  createFaqEditorExtensions,
  editorExtensions,
  toKdocInput,
} from "../../src/core/extensions.ts";

test("Document and restricted FAQ editors load inline marks losslessly", () => {
  const body = JSON.parse(
    readFileSync(
      new URL(
        "../../../kdoc-schema/fixtures/cases/valid-document-links.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  // The full fixture covers the nested Document shape. FAQ uses the same
  // text marks in its restricted paragraph surface.
  const faq = { ...body, content: body.content[0].content };
  for (const [extensions, input] of [
    [editorExtensions, body],
    [createFaqEditorExtensions(), faq],
  ] as const) {
    const json = kdocToTiptap(input);
    assert.ok(json.ok);
    const schema = getSchema(extensions);
    const loaded = schema.nodeFromJSON(json.value);
    const output = tiptapToKdoc(toKdocInput(loaded.toJSON()));
    assert.ok(output.ok);
    assert.deepEqual(output.value, input);
  }
});
