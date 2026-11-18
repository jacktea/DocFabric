import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { undo } from "@tiptap/pm/history";
import {
  createTableContent,
  editorExtensions,
  editorStatePlugins,
  safeNodeAt,
} from "../../src/core/index.ts";

const schema = getSchema(editorExtensions);

test("safeNodeAt guards negative, fractional, and post-shrink out-of-bounds positions", () => {
  const initial = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { id: "h-1", level: 1 },
        content: [{ type: "text", text: "标题" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-1" },
        content: [{ type: "text", text: "工作副本正文" }],
      },
    ],
  });
  let state = EditorState.create({
    doc: initial,
    plugins: editorStatePlugins(),
  });
  const tableNode = schema.nodeFromJSON(createTableContent(2, 2));
  state = state.apply(state.tr.insert(state.doc.content.size, tableNode));
  let tablePos = -1;
  state.doc.forEach((node, offset) => {
    if (node.type.name === "table") tablePos = offset;
  });
  assert.ok(tablePos > 0);
  assert.equal(safeNodeAt(state.doc, tablePos)?.type.name, "table");

  let undone: EditorState = state;
  undo(state, (tr) => {
    undone = state.apply(tr);
  });
  assert.ok(tablePos >= undone.doc.content.size);
  assert.equal(safeNodeAt(undone.doc, tablePos), null);
  assert.equal(safeNodeAt(undone.doc, undone.doc.content.size + 12), null);
  assert.equal(safeNodeAt(undone.doc, -1), null);
  assert.equal(safeNodeAt(undone.doc, Number.NaN), null);
  assert.equal(safeNodeAt(undone.doc, 0)?.type.name, "heading");
});
