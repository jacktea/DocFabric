// P2-T032 F5 纯逻辑单测：斜杠插入锚点取"斜杠段落所在最近块"（列表项/
// 单元格/callout 内不再越过容器挂到顶层块之后），并给出斜杠文本清理区间；
// 顶层文档行为与 P2-T021 的顶层块锚点保持一致。
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { createEditorExtensions } from "@docfabric/kdoc-editor/core";
import {
  insertRangeAt,
  selectionInsertAnchor,
  slashInsertTarget,
} from "@docfabric/kdoc-editor/core";

const schema = getSchema(createEditorExtensions());

const paragraph = (id: string, text: string) => ({
  type: "paragraph",
  attrs: { id },
  content: text ? [{ type: "text", text }] : [],
});

const docWith = (content: unknown[]) =>
  schema.nodeFromJSON({ type: "doc", content });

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

const byId = (id: string) => (node: ProseMirrorNode) => node.attrs.id === id;

/** 光标落进指定段落文本开头（斜杠输入后的常见位置）。 */
const stateAtParagraph = (doc: ProseMirrorNode, id: string) => {
  const pos = positionOf(doc, byId(id));
  return {
    state: EditorState.create({
      doc,
      selection: TextSelection.create(doc, pos + 1),
    }),
    pos,
  };
};

/** 执行"清空斜杠文本 → 原位/其后插入"的完整保存前变换。 */
const applySlashInsertion = (
  state: EditorState,
  replacement: ProseMirrorNode,
) => {
  const target = slashInsertTarget(state.doc, state.selection.$from);
  let next = state;
  if (target.textRange)
    next = next.apply(
      next.tr.delete(target.textRange.from, target.textRange.to),
    );
  const range = insertRangeAt(next.doc, target.anchor.pos);
  return next.apply(next.tr.replaceWith(range.from, range.to, replacement));
};

const heading = (id: string, text: string) =>
  schema.nodes.heading.create({ id, level: 2 }, schema.text(text));

test("顶层段落：锚点即段落自身，空段落原位替换（P2-T021 语义不变）", () => {
  const doc = docWith([paragraph("p1", "/表格")]);
  const { state, pos } = stateAtParagraph(doc, "p1");
  const anchor = selectionInsertAnchor(state.selection.$from);
  assert.deepEqual(anchor, { pos, type: "paragraph" });
  const target = slashInsertTarget(state.doc, state.selection.$from);
  assert.deepEqual(target.textRange, { from: pos + 1, to: pos + 4 });

  const next = applySlashInsertion(state, heading("h1", "表格"));
  const json = next.doc.toJSON();
  assert.equal(json.content.length, 1);
  assert.equal(json.content[0].type, "heading");
  assert.equal(json.content[0].content[0].text, "表格");
});

test("列表项内斜杠段落：锚点停在 listItem 内，不越过容器（F5 修正点）", () => {
  const doc = docWith([
    {
      type: "bulletList",
      attrs: { id: "list" },
      content: [
        {
          type: "listItem",
          attrs: { id: "li1" },
          content: [paragraph("p1", "/表格")],
        },
      ],
    },
    paragraph("p2", "后段"),
  ]);
  const { state, pos } = stateAtParagraph(doc, "p1");
  const anchor = selectionInsertAnchor(state.selection.$from);
  assert.equal(anchor.pos, pos);
  assert.equal(doc.resolve(anchor.pos).parent.type.name, "listItem");

  const next = applySlashInsertion(state, heading("h1", "表格"));
  const json = next.doc.toJSON();
  // 顶层块数不变（未在列表之后另插一块）；标题进入 listItem。
  assert.equal(json.content.length, 2);
  assert.equal(json.content[0].type, "bulletList");
  const itemContent = json.content[0].content[0].content;
  assert.equal(itemContent.length, 1);
  assert.equal(itemContent[0].type, "heading");
  // 斜杠文本零残留。
  assert.ok(!JSON.stringify(json).includes("/表格"));
});

test("单元格内斜杠段落：标题落在 tableCell 内，表格结构不变", () => {
  const doc = docWith([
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
              content: [paragraph("p1", "/表格")],
            },
          ],
        },
      ],
    },
  ]);
  const { state, pos } = stateAtParagraph(doc, "p1");
  assert.equal(doc.resolve(pos).parent.type.name, "tableCell");

  const next = applySlashInsertion(state, heading("h1", "表格"));
  const json = next.doc.toJSON();
  const cellContent = json.content[0].content[0].content[0].content;
  assert.equal(cellContent.length, 1);
  assert.equal(cellContent[0].type, "heading");
  assert.equal(json.content[0].content[0].content.length, 1, "单元格数量不变");
});

test("嵌套非空段落：插到锚块之后且仍在同一父容器", () => {
  const doc = docWith([
    {
      type: "bulletList",
      attrs: { id: "list" },
      content: [
        {
          type: "listItem",
          attrs: { id: "li1" },
          content: [paragraph("p1", "已有文本")],
        },
      ],
    },
  ]);
  const { state, pos } = stateAtParagraph(doc, "p1");
  const anchor = selectionInsertAnchor(state.selection.$from);
  assert.equal(anchor.pos, pos);
  const node = state.doc.nodeAt(pos)!;
  assert.deepEqual(insertRangeAt(state.doc, pos), {
    from: pos + node.nodeSize,
    to: pos + node.nodeSize,
  });
  const next = state.apply(
    state.tr.insert(pos + node.nodeSize, heading("h1", "标题")),
  );
  const itemContent = next.doc.toJSON().content[0].content[0].content;
  assert.equal(itemContent.length, 2);
  assert.equal(itemContent[0].type, "paragraph");
  assert.equal(itemContent[1].type, "heading");
});

test("空段落清理区间为 null（无斜杠文本可删）", () => {
  const doc = docWith([paragraph("p1", "")]);
  const { state } = stateAtParagraph(doc, "p1");
  assert.equal(
    slashInsertTarget(state.doc, state.selection.$from).textRange,
    null,
  );
});
