// P2-T027 块拖拽排序的纯逻辑单测：dragBlockRange 的锚块/多块扩选/部分覆盖
// 规则，以及移动事务的 ID 不变量（slice 重放后 ID 随内容保留、无重复）。
// 原生 DnD 事件与 PM 原生 drop 处理是 DOM 行为，由浏览器走查覆盖。
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { undo } from "@tiptap/pm/history";
import { tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  createEditorExtensions,
  editorStatePlugins,
  toKdocInput,
} from "@docfabric/kdoc-editor/core";
import { dragBlockRange } from "@docfabric/kdoc-editor/core";

type AnyNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: AnyNode[];
  text?: string;
};

const schema = getSchema(createEditorExtensions());

const paragraph = (id: string, text: string): AnyNode => ({
  type: "paragraph",
  attrs: { id },
  content: [{ type: "text", text }],
});

const threeBlockDoc = (): AnyNode => ({
  type: "doc",
  content: [
    paragraph("p-1", "第一段"),
    paragraph("p-2", "第二段"),
    paragraph("p-3", "第三段"),
  ],
});

const stateFor = (json: unknown) =>
  EditorState.create({ doc: schema.nodeFromJSON(json) });

const blockBounds = (state: EditorState) => {
  const blocks: { id: string; start: number; end: number }[] = [];
  state.doc.forEach((node, offset) => {
    blocks.push({
      id: String(node.attrs.id),
      start: offset,
      end: offset + node.nodeSize,
    });
  });
  return blocks;
};

test("锚块单独拖拽：范围恰为该顶层块", () => {
  const state = stateFor(threeBlockDoc());
  const blocks = blockBounds(state);
  const range = dragBlockRange(
    state.doc,
    blocks[1].start + 2,
    blocks[1].start + 2,
    blocks[1].start,
  );
  assert.deepEqual(range, {
    from: blocks[1].start,
    to: blocks[1].end,
    blocks: 1,
  });
});

test("选区完整覆盖三个块且锚在其中：扩为整段范围", () => {
  const state = stateFor(threeBlockDoc());
  const blocks = blockBounds(state);
  const range = dragBlockRange(
    state.doc,
    blocks[0].start,
    blocks[2].end,
    blocks[1].start,
  );
  assert.deepEqual(range, {
    from: blocks[0].start,
    to: blocks[2].end,
    blocks: 3,
  });
});

test("选区只落在单块内部：不扩选，搬锚块", () => {
  const state = stateFor(threeBlockDoc());
  const blocks = blockBounds(state);
  const range = dragBlockRange(
    state.doc,
    blocks[1].start + 1,
    blocks[1].end - 1,
    blocks[1].start,
  );
  assert.deepEqual(range, {
    from: blocks[1].start,
    to: blocks[1].end,
    blocks: 1,
  });
});

test("跨界部分覆盖：未完整覆盖的块不搬（只搬锚块）", () => {
  const state = stateFor(threeBlockDoc());
  const blocks = blockBounds(state);
  // 选区从块 1 中部跨到块 3 中部——没有任何块被完整覆盖。
  const range = dragBlockRange(
    state.doc,
    blocks[1].start + 1,
    blocks[2].end - 1,
    blocks[1].start,
  );
  assert.deepEqual(range, {
    from: blocks[1].start,
    to: blocks[1].end,
    blocks: 1,
  });
});

test("锚点落在文档之外：返回 null", () => {
  const state = stateFor(threeBlockDoc());
  const docSize = state.doc.content.size;
  assert.equal(dragBlockRange(state.doc, 0, 0, docSize + 10), null);
});

test("移动重放：slice replace 到新位置并删除原位后，块 ID 随内容保留且 KDoc 合法", () => {
  const state = stateFor(threeBlockDoc());
  const blocks = blockBounds(state);
  // 模拟 PM move 的真实机制：view.dragging 的 open slice 经 tr.replace 落到
  // 目标位置（fitting），原位删除发生在同一事务。
  const slice = state.doc.slice(blocks[1].start, blocks[1].end);
  const target = blocks[2].end; // 文档末尾（p-3 之后）
  const tr = state.tr
    .replace(target, target, slice)
    .delete(blocks[1].start, blocks[1].end);
  const moved = state.apply(tr);
  const ids = blockBounds(moved).map((b) => b.id);
  assert.deepEqual(ids, ["p-1", "p-3", "p-2"], "moved block keeps its id");
  const unique = new Set(ids);
  assert.equal(unique.size, ids.length);
  // 保存边界 + 适配器：移动后的文档是合法 KDoc。
  const kdoc = tiptapToKdoc(toKdocInput(moved.doc.toJSON() as never) as never);
  assert.equal(kdoc.ok, true, JSON.stringify(kdoc.ok ? [] : kdoc.issues));
});

test("拖拽移动被 history 反演：undo 恢复原位且块 ID 原样（自审 F7 补证）", () => {
  const holder = {
    state: EditorState.create({
      doc: schema.nodeFromJSON(threeBlockDoc()),
      plugins: editorStatePlugins(),
    }),
  };
  const blocks = blockBounds(holder.state);
  const slice = holder.state.doc.slice(blocks[1].start, blocks[1].end);
  const target = blocks[2].end;
  holder.state = holder.state.apply(
    holder.state.tr
      .replace(target, target, slice)
      .delete(blocks[1].start, blocks[1].end),
  );
  assert.deepEqual(
    blockBounds(holder.state).map((b) => b.id),
    ["p-1", "p-3", "p-2"],
  );
  // undo（与运行时 Mod-z 同一 history 插件路径）：同一事务被整体反演，
  // 节点对象原样回来 → 块 ID 原样、无重编。
  let undone = false;
  undo(holder.state, (tr) => {
    holder.state = holder.state.applyTransaction(tr).state;
    undone = true;
  });
  assert.ok(undone, "undo applies");
  assert.deepEqual(
    blockBounds(holder.state).map((b) => b.id),
    ["p-1", "p-2", "p-3"],
  );
});
