// P2-T032 F4 纯逻辑单测：上下文气泡分发——表格内文本选区必须并列行内
// 格式组（此前只呈现表格菜单），CellSelection/原子块选区只给对应菜单。
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { createEditorExtensions } from "@docfabric/kdoc-editor/core";
import { bubbleView } from "@docfabric/kdoc-editor/core";

const schema = getSchema(createEditorExtensions());

const paragraph = (id: string, text: string) => ({
  type: "paragraph",
  attrs: { id },
  content: text ? [{ type: "text", text }] : [],
});

const docWith = (content: unknown[]) =>
  schema.nodeFromJSON({ type: "doc", content });

/** 文档里第一个满足谓词的节点起点。 */
const positionOf = (
  doc: ProseMirrorNode,
  predicate: (node: ProseMirrorNode) => boolean,
): number => {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found < 0 && predicate(node)) found = pos;
    return true;
  });
  assert.ok(found >= 0, "node not found");
  return found;
};

const tableDoc = () =>
  docWith([
    paragraph("p0", "前段"),
    {
      type: "table",
      attrs: { id: "t1" },
      content: [
        {
          type: "tableRow",
          attrs: { id: "r1" },
          content: [
            {
              type: "tableCell",
              attrs: { id: "c1" },
              content: [paragraph("p1", "abcd")],
            },
            {
              type: "tableCell",
              attrs: { id: "c2" },
              content: [paragraph("p2", "efgh")],
            },
          ],
        },
      ],
    },
    { type: "image", attrs: { id: "img1", assetId: "ast_1", altText: "" } },
    { type: "attachment", attrs: { id: "att1", assetId: "ast_2" } },
  ]);

const byId = (id: string) => (node: ProseMirrorNode) => node.attrs.id === id;

test("普通文本选区：文本格式上下文，行内格式组渲染", () => {
  const doc = tableDoc();
  const p0 = positionOf(doc, byId("p0"));
  const selection = TextSelection.create(doc, p0 + 1, p0 + 2);
  assert.deepEqual(bubbleView(selection, false), {
    context: "text",
    inlineMarks: true,
  });
});

test("表格内文本选区：表格上下文 + 行内格式组并列（F4 修正点）", () => {
  const doc = tableDoc();
  const p1 = positionOf(doc, byId("p1"));
  const selection = TextSelection.create(doc, p1 + 1, p1 + 2);
  assert.deepEqual(bubbleView(selection, true), {
    context: "table",
    inlineMarks: true,
  });
});

test("CellSelection：表格上下文，仅表格菜单", () => {
  const doc = tableDoc();
  // CellSelection 的入参是单元格节点起点（其父链 -1 必须是 table）。
  const cellPos = positionOf(doc, byId("c1"));
  const selection = CellSelection.create(doc, cellPos);
  assert.deepEqual(bubbleView(selection, true), {
    context: "table",
    inlineMarks: false,
  });
});

test("image/attachment 的 NodeSelection：各自上下文，无行内格式组", () => {
  const doc = tableDoc();
  const imagePos = positionOf(doc, byId("img1"));
  const attachmentPos = positionOf(doc, byId("att1"));
  assert.deepEqual(bubbleView(NodeSelection.create(doc, imagePos), false), {
    context: "image",
    inlineMarks: false,
  });
  assert.deepEqual(
    bubbleView(NodeSelection.create(doc, attachmentPos), false),
    { context: "attachment", inlineMarks: false },
  );
});

test("EditorState 选区路径：state.selection 与渲染输入一致", () => {
  const doc = tableDoc();
  const p0 = positionOf(doc, byId("p0"));
  const state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, p0 + 1, p0 + 2),
  });
  assert.equal(bubbleView(state.selection, false).context, "text");
});
