// 上下文气泡分发纯逻辑单测：表格内文本选区与正文一致，使用普通文本格式气泡；
// 只有 CellSelection（整格/整行/整列）才展示表格结构工具条，原子块选区只给
// 对应菜单。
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
  assert.deepEqual(bubbleView(selection), {
    context: "text",
    inlineMarks: true,
  });
});

test("表格内文本选区：普通文本格式气泡，不再弹出表格单元格工具条", () => {
  const doc = tableDoc();
  const p1 = positionOf(doc, byId("p1"));
  const selection = TextSelection.create(doc, p1 + 1, p1 + 2);
  assert.deepEqual(bubbleView(selection), {
    context: "text",
    inlineMarks: true,
  });
});

test("CellSelection：表格上下文，仅表格菜单", () => {
  const doc = tableDoc();
  // CellSelection 的入参是单元格节点起点（其父链 -1 必须是 table）。
  const cellPos = positionOf(doc, byId("c1"));
  const selection = CellSelection.create(doc, cellPos);
  assert.deepEqual(bubbleView(selection), {
    context: "table",
    inlineMarks: false,
  });
});

test("image/attachment 的 NodeSelection：各自上下文，无行内格式组", () => {
  const doc = tableDoc();
  const imagePos = positionOf(doc, byId("img1"));
  const attachmentPos = positionOf(doc, byId("att1"));
  assert.deepEqual(bubbleView(NodeSelection.create(doc, imagePos)), {
    context: "image",
    inlineMarks: false,
  });
  assert.deepEqual(bubbleView(NodeSelection.create(doc, attachmentPos)), {
    context: "attachment",
    inlineMarks: false,
  });
});

test("表格单元格内的 image NodeSelection：图片上下文优先于表格", () => {
  const doc = docWith([
    {
      type: "table",
      attrs: { id: "t2" },
      content: [
        {
          type: "tableRow",
          attrs: { id: "r2" },
          content: [
            {
              type: "tableCell",
              attrs: { id: "c3" },
              content: [
                paragraph("p3", "图文"),
                {
                  type: "image",
                  attrs: { id: "img_cell", assetId: "ast_3", altText: "" },
                },
              ],
            },
          ],
        },
      ],
    },
  ]);
  const imagePos = positionOf(doc, byId("img_cell"));
  assert.deepEqual(bubbleView(NodeSelection.create(doc, imagePos)), {
    context: "image",
    inlineMarks: false,
  });
});

test("EditorState 选区路径：state.selection 与渲染输入一致", () => {
  const doc = tableDoc();
  const p0 = positionOf(doc, byId("p0"));
  const state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, p0 + 1, p0 + 2),
  });
  assert.equal(bubbleView(state.selection).context, "text");
});
