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
import {
  removeDocumentLinkOccurrence,
  replaceDocumentLinkOccurrence,
  type DocumentLinkOccurrenceView,
} from "../../src/core/documentLinks.ts";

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

test("occurrence-driven replace/remove edit the exact linked range without a selection", () => {
  const schema = getSchema(editorExtensions);
  const makeLink = (id: string, documentId: string) =>
    schema.marks.documentLink!.create({ occurrenceId: id, documentId });
  const doc = schema.node("doc", null, [
    schema.node("paragraph", { id: "p-1" }, [
      schema.text("前"),
      schema.text("引用一段", [makeLink("occ-1", "doc-a")]),
      schema.text("中"),
      schema.text("引用二段", [makeLink("occ-2", "doc-b")]),
      schema.text("后"),
    ]),
  ]);
  let state = EditorState.create({
    doc,
    schema,
    plugins: editorStatePlugins(),
  });
  const view: DocumentLinkOccurrenceView = {
    get state() {
      return state;
    },
    dispatch(transaction: Transaction) {
      state = state.applyTransaction(transaction).state;
    },
    editable: true,
    isDestroyed: false,
  };

  // 更换目标：不依赖选区，整段文字的引用改指新文档且保持同一 occurrence。
  const request = replaceDocumentLinkOccurrence(view, "occ-1");
  assert.ok(request);
  assert.equal(request.replacing, true);
  request.apply({ documentId: "doc-new", blockId: "blk-1" });
  const first = state.doc.textBetween(2, 6);
  assert.equal(first, "引用一段");
  let seen: {
    occurrenceId: unknown;
    documentId: unknown;
    blockId: unknown;
  } | null = null;
  state.doc.descendants((node) => {
    if (seen || !node.isText) return;
    const mark = node.marks.find((mark) => mark.type.name === "documentLink");
    if (mark?.attrs.occurrenceId === "occ-1")
      seen = {
        occurrenceId: mark.attrs.occurrenceId,
        documentId: mark.attrs.documentId,
        blockId: mark.attrs.blockId,
      };
  });
  assert.deepEqual(seen, {
    occurrenceId: "occ-1",
    documentId: "doc-new",
    blockId: "blk-1",
  });
  // 另一段引用不受影响。
  const other = state.doc.descendants;
  let otherDocId: unknown = null;
  state.doc.descendants((node) => {
    if (otherDocId || !node.isText) return;
    const mark = node.marks.find((mark) => mark.type.name === "documentLink");
    if (mark?.attrs.occurrenceId === "occ-2")
      otherDocId = mark.attrs.documentId;
  });
  assert.equal(otherDocId, "doc-b");
  void other;

  // 移除引用：整段 mark 摘除，其余内容不动。
  assert.equal(removeDocumentLinkOccurrence(view, "occ-1"), true);
  assert.equal(state.doc.textBetween(2, 6), "引用一段", "文字保留，仅摘除引用");
  const removed = (() => {
    let found = false;
    state.doc.descendants((node) => {
      if (!node.isText) return;
      const mark = node.marks.find((mark) => mark.type.name === "documentLink");
      if (mark?.attrs.occurrenceId === "occ-1") found = true;
    });
    return found;
  })();
  assert.equal(removed, false);

  // 再移除已不存在的 occurrence 返回 false；不可编辑视图拒绝操作。
  assert.equal(removeDocumentLinkOccurrence(view, "occ-1"), false);
  assert.equal(
    removeDocumentLinkOccurrence({ ...view, editable: false }, "occ-2"),
    false,
  );
  // 换目标请求对缺失 occurrence 返回 null。
  assert.equal(replaceDocumentLinkOccurrence(view, "missing"), null);
});
