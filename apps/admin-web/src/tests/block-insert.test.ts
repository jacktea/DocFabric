// P5 修正纯逻辑单测：FAQ 答案与文档编辑器共用的块插入。
// 重点覆盖"原子块插入后光标落在图片 NodeSelection、无法继续输入/插入"
// 的根因，以及旧 FAQ 代码块 codeText 非法内容不再提交半截事务。
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { createEditorExtensions } from "@docfabric/kdoc-editor/core";
import { planBlockInsert } from "@docfabric/kdoc-editor/core";

const schema = getSchema(createEditorExtensions());

const paragraph = (id: string, text = "") => ({
  type: "paragraph",
  attrs: { id },
  ...(text ? { content: [{ type: "text", text }] } : {}),
});

const image = (id: string) => ({
  type: "image",
  attrs: { id, assetId: "asset-1", altText: "" },
});

const stateOf = (content: unknown[]) =>
  EditorState.create({
    schema,
    doc: schema.nodeFromJSON({ type: "doc", content }),
  });

const at = (state: EditorState, pos: number) =>
  state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));

test("文档末尾插入图片后追加可编辑段落，光标不落在图片节点上", () => {
  const state = at(stateOf([paragraph("p1", "hello")]), 1);
  const tr = planBlockInsert(state, 0, image("img-1"), () => "p-tail");

  assert.ok(tr);
  const doc = tr.doc;
  assert.equal(doc.childCount, 3);
  assert.equal(doc.child(0).type.name, "paragraph");
  assert.equal(doc.child(1).type.name, "image");
  assert.equal(doc.child(2).type.name, "paragraph");
  assert.equal(doc.child(2).attrs.id, "p-tail");
  assert.ok(tr.selection instanceof TextSelection);
  assert.ok(!(tr.selection instanceof NodeSelection));
  assert.equal(tr.selection.$from.parent.type.name, "paragraph");
  assert.equal(tr.selection.$from.parentOffset, 0);
});

test("图片后面已有文本块时不追加段落，光标进入下一块", () => {
  const state = at(
    stateOf([paragraph("p1", "hello"), paragraph("p2", "world")]),
    1,
  );
  const tr = planBlockInsert(state, 0, image("img-1"));

  assert.ok(tr);
  assert.equal(tr.doc.childCount, 3);
  assert.equal(tr.doc.child(1).type.name, "image");
  assert.equal(tr.doc.child(2).type.name, "paragraph");
  assert.ok(tr.selection instanceof TextSelection);
  assert.equal(tr.selection.$from.parent.type.name, "paragraph");
  assert.equal(tr.selection.$from.parent.textContent, "world");
});

test("连续插入第二张图片：以图片为锚点时插到其后并保持可编辑", () => {
  const base = stateOf([paragraph("p1", "hello"), image("img-1")]);
  const imagePos = 7;
  const state = base.apply(
    base.tr.setSelection(NodeSelection.create(base.doc, imagePos)),
  );

  const tr = planBlockInsert(state, imagePos, image("img-2"), () => "p-tail");

  assert.ok(tr);
  assert.equal(tr.doc.childCount, 4);
  assert.equal(tr.doc.child(1).attrs.id, "img-1");
  assert.equal(tr.doc.child(2).attrs.id, "img-2");
  assert.equal(tr.doc.child(3).type.name, "paragraph");
  assert.ok(tr.selection instanceof TextSelection);
  assert.equal(tr.selection.$from.parent.type.name, "paragraph");
});

test("空段落原位替换为代码块，光标进入代码块且不追加段落", () => {
  const state = at(stateOf([paragraph("p1")]), 1);
  const tr = planBlockInsert(state, 0, {
    type: "codeBlock",
    attrs: { id: "code-1", language: "" },
    content: [],
  });

  assert.ok(tr);
  assert.equal(tr.doc.childCount, 1);
  assert.equal(tr.doc.child(0).type.name, "codeBlock");
  assert.ok(tr.selection instanceof TextSelection);
  assert.equal(tr.selection.$from.parent.type.name, "codeBlock");
});

test("非法块内容（旧 FAQ 代码块的 codeText）返回 null，不产生半截事务", () => {
  const state = at(stateOf([paragraph("p1")]), 1);
  const tr = planBlockInsert(state, 0, {
    type: "codeBlock",
    attrs: { id: "code-1", language: "" },
    content: [{ type: "codeText", text: "" }],
  });

  assert.equal(tr, null);
});
