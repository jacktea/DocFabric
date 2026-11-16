import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { getSchema } from "@tiptap/core";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { closeHistory, redo, undo } from "@tiptap/pm/history";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  createFaqEditorExtensions,
  editorExtensions,
  editorStatePlugins,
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

test("format changes preserve an occurrence and splitting it participates in undo/redo", () => {
  const schema = getSchema(editorExtensions);
  const link = schema.marks.documentLink!.create({
    occurrenceId: "original",
    documentId: "guide",
  });
  const doc = schema.node("doc", null, [
    schema.node(
      "paragraph",
      { id: "source" },
      schema.text("Link text", [link]),
    ),
  ]);
  let state = EditorState.create({
    doc,
    schema,
    plugins: editorStatePlugins(),
  });
  const dispatch = (transaction: Transaction) => {
    state = state.applyTransaction(transaction).state;
  };
  const occurrenceIds = () => {
    const ids: string[] = [];
    state.doc.descendants((node) => {
      const mark = link.type.isInSet(node.marks);
      if (mark) ids.push(mark.attrs.occurrenceId);
    });
    return ids;
  };

  dispatch(state.tr.addMark(1, 5, schema.marks.bold!.create()));
  assert.deepEqual(occurrenceIds(), ["original", "original"]);

  dispatch(closeHistory(state.tr).split(5));
  const split = occurrenceIds();
  assert.equal(split.length, 2);
  assert.equal(split[0], "original");
  assert.notEqual(split[1], split[0]);

  assert(undo(state, dispatch));
  assert.deepEqual(occurrenceIds(), ["original", "original"]);
  assert(redo(state, dispatch));
  assert.deepEqual(occurrenceIds(), split);
});
