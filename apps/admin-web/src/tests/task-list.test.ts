// P2-T019 任务列表块复选框与交互的单元测试：checked 切换命令（含撤销/重做
// 与非法位置拒绝）、真实 Tab/Shift-Tab 快捷键链对 taskItem 的 sink/lift（与
// listItem 对齐且互不干扰）、KDoc Adapter 对 checked 的精确往返（缺失 checked
// 仍判错）、以及 NodeView 仅注册在 taskItem 容器上。无 DOM 环境：schema 经
// getSchema 构建，快捷键经 config.addKeyboardShortcuts 按运行时同款绑定调用。
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { history, undo, redo } from "@tiptap/pm/history";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import { createEditorExtensions } from "@docfabric/kdoc-editor/core";
import { MAX_INDENT, normalizeIndent } from "@docfabric/kdoc-editor/core";
import { toggleTaskItem } from "@docfabric/kdoc-editor/core";

type AnyNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: unknown[];
};

const schema = getSchema(createEditorExtensions());

const paragraph = (id: string, text = "") => ({
  type: "paragraph",
  attrs: { id },
  ...(text ? { content: [{ type: "text", text }] } : { content: [] }),
});

const taskItem = (id: string, checked: boolean, text: string): AnyNode => ({
  type: "taskItem",
  attrs: { id, checked },
  content: [paragraph(`${id}-p`, text)],
});

const twoItemDoc = () => ({
  type: "doc",
  content: [
    {
      type: "taskList",
      attrs: { id: "tl-1" },
      content: [
        taskItem("ti-a", false, "任务一"),
        taskItem("ti-b", false, "任务二"),
      ],
    },
  ],
});

const bulletDoc = () => ({
  type: "doc",
  content: [
    {
      type: "bulletList",
      attrs: { id: "bl-1" },
      content: [
        {
          type: "listItem",
          attrs: { id: "li-a" },
          content: [paragraph("li-a-p", "要点一")],
        },
        {
          type: "listItem",
          attrs: { id: "li-b" },
          content: [paragraph("li-b-p", "要点二")],
        },
      ],
    },
  ],
});

/** Mutable state holder: command dispatches flow through state.apply so the
 * history plugin sees every transaction exactly like a real editor view. */
const stateFor = (json: unknown) => {
  const holder = {
    state: EditorState.create({
      doc: schema.nodeFromJSON(json),
      plugins: [history()],
    }),
  };
  return holder;
};

const textEnd = (state: EditorState, blockId: string) => {
  let pos = -1;
  state.doc.descendants((node, p) => {
    if (node.type.name === "paragraph" && node.attrs.id === blockId)
      pos = p + node.content.size;
  });
  assert(pos >= 0, "paragraph not found: " + blockId);
  return TextSelection.near(state.doc.resolve(pos));
};

const taskItemAt = (state: EditorState, index: number) => {
  const found: { node: { attrs: Record<string, unknown> }; pos: number }[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === "taskItem") found.push({ node, pos });
  });
  return found[index];
};

const checkedOf = (state: EditorState, index: number) =>
  taskItemAt(state, index).node.attrs.checked;

/** Invoke the real draftHistoryAndIds shortcuts with the runtime-equivalent
 * binding (getExtensionField binds config methods to { editor, ... }). */
const shortcutsFor = (state: EditorState) => {
  const ext = createEditorExtensions().find(
    (e) => e.name === "draftHistoryAndIds",
  );
  const config = ext?.config as unknown as {
    addKeyboardShortcuts: () => Record<string, () => boolean>;
  };
  const dispatch = (tr: Parameters<EditorState["apply"]>[0]) => {
    applied.state = applied.state.apply(tr);
  };
  const applied = { state };
  const fakeEditor = {
    schema,
    get state() {
      return applied.state;
    },
    view: { dispatch },
  };
  return {
    applied,
    shortcuts: config.addKeyboardShortcuts.call({ editor: fakeEditor }),
  };
};

test("TaskList: toggleTaskItem flips checked at the item position and rejects other targets", () => {
  const holder = stateFor(twoItemDoc());
  const item = taskItemAt(holder.state, 1);
  assert.equal(checkedOf(holder.state, 1), false);
  assert.equal(
    toggleTaskItem(
      holder.state,
      (tr) => {
        holder.state = holder.state.apply(tr);
      },
      item.pos,
    ),
    true,
  );
  assert.equal(checkedOf(holder.state, 1), true);
  // 同一位置再次切换回未勾选（数据只翻转型命令）。
  assert.equal(
    toggleTaskItem(
      holder.state,
      (tr) => {
        holder.state = holder.state.apply(tr);
      },
      item.pos,
    ),
    true,
  );
  assert.equal(checkedOf(holder.state, 1), false);
  // 顶层段落位置不是任务项：拒绝且不产生事务。
  let dispatched = 0;
  assert.equal(
    toggleTaskItem(
      holder.state,
      () => {
        dispatched += 1;
      },
      0,
    ),
    false,
  );
  assert.equal(dispatched, 0);
  assert.equal(checkedOf(holder.state, 0), false);
});

test("TaskList: checked toggle joins the undo/redo history", () => {
  const holder = stateFor(twoItemDoc());
  const item = taskItemAt(holder.state, 0);
  const apply = (tr: Parameters<EditorState["apply"]>[0]) => {
    holder.state = holder.state.apply(tr);
  };
  toggleTaskItem(holder.state, apply, item.pos);
  assert.equal(checkedOf(holder.state, 0), true);
  assert.equal(undo(holder.state, apply), true);
  assert.equal(checkedOf(holder.state, 0), false, "undo restores unchecked");
  assert.equal(redo(holder.state, apply), true);
  assert.equal(checkedOf(holder.state, 0), true, "redo re-applies the check");
  // 撤销后内容文字保持不变（勾选切换不触碰文本）。
  let text = "";
  holder.state.doc.descendants((node) => {
    if (node.type.name === "text") text += node.text ?? "";
  });
  assert.equal(text, "任务一任务二");
});

test("TaskList: Enter splits a task item into an unchecked sibling", () => {
  const holder = stateFor(twoItemDoc());
  holder.state = holder.state.apply(
    holder.state.tr.setSelection(textEnd(holder.state, "ti-a-p")),
  );
  const { applied, shortcuts } = shortcutsFor(holder.state);
  assert.equal(shortcuts.Enter(), true);
  const items = [0, 1].map((i) => taskItemAt(applied.state, i));
  assert.equal(items.length, 2);
  assert.deepEqual(
    items.map((entry) => entry.node.attrs.checked),
    [false, false],
    "the split sibling starts unchecked",
  );
});

test("TaskList: the real Tab shortcut sinks a task item and Shift-Tab lifts it back", () => {
  const holder = stateFor(twoItemDoc());
  holder.state = holder.state.apply(
    holder.state.tr.setSelection(textEnd(holder.state, "ti-b-p")),
  );
  const { applied, shortcuts } = shortcutsFor(holder.state);
  assert.equal(shortcuts.Tab(), true);
  // 任务二沉入任务一：doc 变为 taskList > taskItem(ti-a) > [p, taskList > taskItem(ti-b)]。
  const list = applied.state.doc.child(0);
  assert.equal(
    list.childCount,
    1,
    "the list holds only the parent after sinking",
  );
  const parent = list.child(0);
  assert.equal(
    parent.childCount,
    2,
    "the parent item holds text + nested list",
  );
  const nested = parent.child(1);
  assert.equal(nested.type.name, "taskList");
  assert.equal(nested.child(0).attrs.id, "ti-b");
  assert.equal(shortcuts["Shift-Tab"](), true);
  const restored = applied.state.doc.child(0);
  assert.equal(
    restored.childCount,
    2,
    "lifting restores the sibling structure",
  );
  assert.equal(restored.child(0).childCount, 1, "the parent no longer nests");
});

test("TaskList: Tab keeps listItem priority for bullet items and indents plain paragraphs as the P2-T029 fallback", () => {
  const bullet = stateFor(bulletDoc());
  bullet.state = bullet.state.apply(
    bullet.state.tr.setSelection(textEnd(bullet.state, "li-b-p")),
  );
  const bulletRun = shortcutsFor(bullet.state);
  assert.equal(bulletRun.shortcuts.Tab(), true);
  assert.equal(
    bulletRun.applied.state.doc.child(0).childCount,
    1,
    "bullet list items still sink via listItem",
  );

  const plain = stateFor({
    type: "doc",
    content: [paragraph("p-1", "普通段落")],
  });
  plain.state = plain.state.apply(
    plain.state.tr.setSelection(textEnd(plain.state, "p-1")),
  );
  const plainRun = shortcutsFor(plain.state);
  // P2-T029：列表/表格分支之后的 Tab 兜底 = 段落缩进 +1 档（air-editor 语义）。
  assert.equal(
    plainRun.shortcuts.Tab(),
    true,
    "Tab indents a plain paragraph after the list branches",
  );
  const indentOf = () => plainRun.applied.state.doc.child(0).attrs.indent;
  assert.equal(indentOf(), 1, "one tier per Tab");
  for (let i = 0; i < 5; i += 1) assert.equal(plainRun.shortcuts.Tab(), true);
  assert.equal(indentOf(), MAX_INDENT, "increments clamp at six tiers");
  // 触顶返回 false：Tab 回落到浏览器默认的焦点移动，键盘用户不会被永久困住；
  // 文档零变化。
  assert.equal(plainRun.shortcuts.Tab(), false, "Tab is inert at the max");
  assert.equal(
    indentOf(),
    MAX_INDENT,
    "clamped Tab never changes the document",
  );
  for (let i = 0; i < MAX_INDENT; i += 1)
    assert.equal(plainRun.shortcuts["Shift-Tab"](), true);
  assert.equal(normalizeIndent(indentOf()), 0, "Shift-Tab walks back to zero");
  assert.equal(
    plainRun.shortcuts["Shift-Tab"](),
    false,
    "Shift-Tab is inert at zero",
  );
});

test("TaskList: KDoc round trip keeps checked and nested lists with exact shapes", () => {
  const tiptapJSON = {
    type: "doc",
    content: [
      {
        type: "taskList",
        attrs: { id: "tl-1" },
        content: [
          {
            ...taskItem("ti-a", true, "已完成的父任务"),
            content: [
              paragraph("ti-a-p", "已完成的父任务"),
              {
                type: "taskList",
                attrs: { id: "tl-2" },
                content: [taskItem("ti-b", false, "嵌套子任务")],
              },
            ],
          },
        ],
      },
    ],
  };
  const toKdoc = tiptapToKdoc(tiptapJSON);
  assert.ok(toKdoc.ok);
  if (!toKdoc.ok) return;
  const list = toKdoc.value.content?.[0] as AnyNode;
  const parent = list.content?.[0] as AnyNode;
  assert.deepEqual(
    parent.attrs,
    { checked: true },
    "checked rides in attrs; id is promoted",
  );
  const nested = parent.content?.[1] as AnyNode;
  assert.equal(nested.type, "taskList");
  assert.deepEqual((nested.content?.[0] as AnyNode).attrs, { checked: false });

  const back = kdocToTiptap(toKdoc.value);
  assert.ok(back.ok);
  if (!back.ok) return;
  const backList = back.value.content?.[0] as AnyNode;
  const backParent = backList.content?.[0] as AnyNode;
  assert.deepEqual(backParent.attrs, { id: "ti-a", checked: true });
  const backNested = backParent.content?.[1] as AnyNode;
  assert.deepEqual((backNested.content?.[0] as AnyNode).attrs, {
    id: "ti-b",
    checked: false,
  });
  // 恢复的 JSON 必须能被编辑器 schema 原样接受（保存→重开同一形状）。
  const rebuilt = schema.nodeFromJSON(back.value);
  assert.equal(rebuilt.childCount, 1);
});

test("TaskList: a task item without checked is still rejected by the KDoc schema", () => {
  const missing = tiptapToKdoc({
    type: "doc",
    content: [
      {
        type: "taskList",
        attrs: { id: "tl-1" },
        content: [
          {
            type: "taskItem",
            attrs: { id: "ti-x" },
            content: [paragraph("ti-x-p")],
          },
        ],
      },
    ],
  });
  assert.equal(missing.ok, false, "checked is a required schema field");
  const extra = tiptapToKdoc({
    type: "doc",
    content: [
      {
        type: "taskList",
        attrs: { id: "tl-1" },
        content: [
          {
            type: "taskItem",
            attrs: { id: "ti-x", checked: false, due: "2026-10-23" },
            content: [paragraph("ti-x-p")],
          },
        ],
      },
    ],
  });
  assert.equal(
    extra.ok,
    false,
    "no assignee/due-date extension semantics (non-goal)",
  );
});

test("TaskList: only taskItem and tabs among containers register NodeViews", () => {
  const containers = [
    "paragraph",
    "heading",
    "blockquote",
    "codeBlock",
    "bulletList",
    "orderedList",
    "listItem",
    "taskList",
    "taskItem",
    "table",
    "tableRow",
    "tableCell",
    "tableHeader",
    "callout",
    "steps",
    "step",
    "tabs",
    "tab",
    "details",
  ];
  // 2026-11-26：tabs / details 加入 NodeView 名单；2026-12-01：codeBlock 顶部语言栏与
  // 自动换行/复制按钮交由 CodeBlockNodeView 托管；2026-12-05：callout 静态标题栏交由
  // CalloutNodeView 按文档 locale 渲染并就地同步，正文仍由 ProseMirror contentDOM 负责；
  // 2026-12-07：table 外壳 `.kdoc-table-scroll` 交由 TableNodeView 托管（在编辑态指针
  // 按下时临时摘除 tabindex="0" 并忽略外壳属性变更，防止 Chromium 抢占单元格焦点）。
  const nodeViewContainers = new Set([
    "taskItem",
    "table",
    "tabs",
    "details",
    "codeBlock",
    "callout",
  ]);
  const extensions = createEditorExtensions();
  for (const name of containers) {
    const ext = extensions.find((e) => e.name === name);
    assert.ok(ext, name);
    const config = ext.config as unknown as { addNodeView?: unknown };
    assert.equal(
      typeof config.addNodeView,
      nodeViewContainers.has(name) ? "function" : "undefined",
      name,
    );
  }
});
