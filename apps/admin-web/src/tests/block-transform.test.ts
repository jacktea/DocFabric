// P2-T021 块 handle 菜单（转换为 + 复制块链接）的单元测试：块转换的属性保留
// 策略（文本/标记保留、列表互转保留嵌套与条目 id、引用↔提示保留内容、callout
// kind 受控管理）、冻结的块 ID 稳定规则（首个替换节点继承原块 ID，新内层节点
// 由既有 appendTransaction 派发稳定新 ID——在真实 plugin 管线上断言）、每条
// 转换路径的 KDoc 合法性（Adapter 双向往返 + 编辑器 schema 原样接受）、块链
// 接的形状/解析（demo=editor 仅 fixture 追加、与 mode=preview 共存）与插入
// 菜单三档标题决定。无 DOM：schema 经 getSchema 构建，状态经 EditorState +
// editorStatePlugins（导出自 extensions.ts，即编辑器真实使用的同一条插件管
// 线，appendTransaction 在 apply 时真实执行）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { getSchema, type JSONContent } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  convertBlock,
  isConvertibleBlock,
  type BlockConvertTarget,
} from "@docfabric/kdoc-editor/core";
import { buildBlockLink, parseBlockId } from "@docfabric/kdoc-editor/core";
import {
  blockHighlightDecorations,
  blockHighlightKey,
} from "@docfabric/kdoc-editor/core";
import {
  createEditorExtensions,
  editorStatePlugins,
  insertKinds,
  blockContent,
  toKdocInput,
} from "@docfabric/kdoc-editor/core";

const schema = getSchema(createEditorExtensions());

const targets: BlockConvertTarget[] = [
  "paragraph",
  "heading-1",
  "heading-2",
  "heading-3",
  "orderedList",
  "bulletList",
  "taskList",
  "codeBlock",
  "blockquote",
  "callout",
];

const text = (
  t: string,
  marks?: { type: string; attrs?: Record<string, unknown> }[],
) => ({
  type: "text",
  text: t,
  ...(marks ? { marks } : {}),
});
const para = (id: string, ...inline: object[]) => ({
  type: "paragraph",
  attrs: { id },
  ...(inline.length ? { content: inline } : { content: [] }),
});
const after = () => para("after-block", text("后续块保持不受影响"));

/** KDoc 常用源块形态（id 全部显式，与真实文档一致）。 */
const sources: Record<string, JSONContent> = {
  paragraph: para("src", text("加粗标题", [{ type: "bold" }]), text("普通")),
  heading: {
    type: "heading",
    attrs: { id: "src", level: 2 },
    content: [text("二级标题")],
  },
  bulletList: {
    type: "bulletList",
    attrs: { id: "src" },
    content: [
      {
        type: "listItem",
        attrs: { id: "src-item-1" },
        content: [para("src-item-1-p", text("第一项"))],
      },
      {
        type: "listItem",
        attrs: { id: "src-item-2" },
        content: [
          para("src-item-2-p", text("第二项")),
          {
            type: "bulletList",
            attrs: { id: "src-nested" },
            content: [
              {
                type: "listItem",
                attrs: { id: "src-nested-item" },
                content: [para("src-nested-p", text("嵌套项"))],
              },
            ],
          },
        ],
      },
    ],
  },
  orderedList: {
    type: "orderedList",
    attrs: { id: "src", start: 3 },
    content: [
      {
        type: "listItem",
        attrs: { id: "src-item-1" },
        content: [para("src-item-1-p", text("三项起算"))],
      },
    ],
  },
  taskList: {
    type: "taskList",
    attrs: { id: "src" },
    content: [
      {
        type: "taskItem",
        attrs: { id: "src-task-1", checked: true },
        content: [para("src-task-1-p", text("已完成"))],
      },
      {
        type: "taskItem",
        attrs: { id: "src-task-2", checked: false },
        content: [para("src-task-2-p", text("待办"))],
      },
    ],
  },
  codeBlock: {
    type: "codeBlock",
    attrs: { id: "src", language: "shell" },
    content: [text("echo first"), text("\necho second")],
  },
  blockquote: {
    type: "blockquote",
    attrs: { id: "src" },
    content: [
      para("src-quote-p", text("引用原文")),
      {
        type: "heading",
        attrs: { id: "src-quote-h", level: 3 },
        content: [text("引用内标题")],
      },
    ],
  },
  callout: {
    type: "callout",
    attrs: { id: "src", kind: "warning" },
    content: [para("src-callout-p", text("警告内容"))],
  },
};

/** 在真实编辑器状态里执行一次块转换（与 DocumentEditor 的 dispatch 完全同
 * 路径：replaceWith + schema.nodeFromJSON，apply 时 appendTransaction 真实
 * 跑一遍，给新内层节点派发稳定 ID）。 */
const convertInEditor = (
  source: JSONContent,
  target: BlockConvertTarget,
): EditorState => {
  const doc = schema.nodeFromJSON({ type: "doc", content: [source, after()] });
  const state = EditorState.create({ doc, plugins: editorStatePlugins() });
  const node = state.doc.nodeAt(0);
  assert.ok(node, "the source block must exist at position 0");
  const replacements = convertBlock(node.toJSON(), target).map((replacement) =>
    schema.nodeFromJSON(replacement),
  );
  assert.ok(
    replacements.length >= 1,
    "a conversion never removes the block entirely",
  );
  return state.apply(state.tr.replaceWith(0, node.nodeSize, replacements));
};

const idsOf = (state: EditorState): (string | null)[] => {
  const ids: (string | null)[] = [];
  state.doc.descendants((node) => {
    if (node.isBlock) ids.push(node.attrs.id ?? null);
  });
  return ids;
};

/** KDoc 合法性：转换后的编辑器 JSON 必须通过 Adapter 校验并原样往返。
 * 与真实持久化路径一致：DocumentEditor 保存前经 editorJSON 的
 * JSON.parse(JSON.stringify(...)) 清洗（ProseMirror toJSON 会为未设置的
 * attrs 保留 undefined 键，如 codeBlock.language），Adapter 同样只接受被
 * 清洗后的 JSON。 */
const assertKdocLegal = (state: EditorState) => {
  const wire = JSON.parse(JSON.stringify(state.doc.toJSON()));
  const toKdoc = tiptapToKdoc(wire);
  assert.ok(
    toKdoc.ok,
    `converted document must be KDoc-legal: ${JSON.stringify(
      toKdoc.ok ? [] : toKdoc.issues,
      null,
      2,
    )}`,
  );
  if (!toKdoc.ok) return;
  const back = kdocToTiptap(toKdoc.value);
  assert.ok(back.ok, "the KDoc result must convert back for remounting");
  if (!back.ok) return;
  schema.nodeFromJSON(back.value);
  return toKdoc.value;
};

test("Block transform: the submenu covers exactly the ten frozen baseline shapes and only real block kinds are convertible", () => {
  assert.deepEqual([...targets].sort(), [
    "blockquote",
    "bulletList",
    "callout",
    "codeBlock",
    "heading-1",
    "heading-2",
    "heading-3",
    "orderedList",
    "paragraph",
    "taskList",
  ]);
  for (const kind of [
    "paragraph",
    "heading",
    "bulletList",
    "orderedList",
    "taskList",
    "codeBlock",
    "blockquote",
    "callout",
  ])
    assert.equal(isConvertibleBlock(kind), true, kind);
  // 引用叶子/表格/分隔线不是基线转换域：菜单入口对它们隐藏。
  for (const kind of ["image", "snippetRef", "table", "horizontalRule"])
    assert.equal(isConvertibleBlock(kind), false, kind);
});

test("Block transform: paragraph↔heading keeps the exact inline content (marks included) and the original block id", () => {
  for (const target of ["heading-1", "heading-2", "heading-3"] as const) {
    const [replacement] = convertBlock(sources.paragraph, target);
    assert.equal(replacement.type, "heading");
    assert.equal(replacement.attrs?.id, "src", "the block id is stable");
    assert.deepEqual(replacement.content, sources.paragraph.content);
    assert.equal(
      (replacement.attrs as Record<string, unknown>).level,
      Number(target.slice(8)),
    );
  }
  const [paragraph] = convertBlock(sources.heading, "paragraph");
  assert.equal(paragraph.type, "paragraph");
  assert.equal(paragraph.attrs?.id, "src");
  assert.deepEqual(
    (paragraph.attrs as Record<string, unknown>).level,
    undefined,
    "a demoted heading drops the level attr (KDoc paragraph has no level)",
  );
  assert.deepEqual(paragraph.content, sources.heading.content);
  // 标题→标题改级：正文原样、仅 level 变化。
  const [h3] = convertBlock(sources.heading, "heading-3");
  assert.equal((h3.attrs as Record<string, unknown>).level, 3);
  assert.deepEqual(h3.content, sources.heading.content);
});

test("Block transform: list retypes keep item ids and nesting; ordered start survives; taskItem checked is a recorded loss and new task items start unchecked", () => {
  // bulletList ↔ orderedList：同形（listItem+），逐字节原位 retype。
  const [ordered] = convertBlock(sources.bulletList, "orderedList");
  assert.equal(ordered.type, "orderedList");
  assert.equal((ordered.attrs as Record<string, unknown>).start, 1);
  assert.deepEqual(ordered.content, sources.bulletList.content);
  const [bullet] = convertBlock(sources.orderedList, "bulletList");
  assert.equal(bullet.type, "bulletList");
  assert.deepEqual(bullet.content, sources.orderedList.content);
  const [startKept] = convertBlock(sources.orderedList, "orderedList");
  assert.equal(startKept.type, "orderedList");
  // wait — same-target conversions are disabled in the menu; the pure
  // function still reports the in-place retype with start preserved:
  assert.equal((startKept.attrs as Record<string, unknown>).start, 3);
  // taskList → bullet/ordered：条目 id 保留，checked 无载体（记录在案的语义损失）。
  const [taskToOrdered] = convertBlock(sources.taskList, "orderedList");
  assert.equal(taskToOrdered.type, "orderedList");
  assert.deepEqual(
    (taskToOrdered.content ?? []).map((item) => item.attrs?.id),
    ["src-task-1", "src-task-2"],
  );
  assert.equal(
    (taskToOrdered.content ?? []).some(
      (item) => "checked" in (item.attrs ?? {}),
    ),
    false,
  );
  // bulletList → taskList：新任务项从未勾选开始（显式转换，不继承伪状态）。
  const [listToTask] = convertBlock(sources.bulletList, "taskList");
  assert.equal(listToTask.type, "taskList");
  for (const item of listToTask.content ?? [])
    assert.equal(item.attrs?.checked, false);
  assert.deepEqual(
    (listToTask.content ?? []).map((item) => item.attrs?.id),
    ["src-item-1", "src-item-2"],
    "item ids survive the task retype",
  );
});

test("Block transform: quote↔callout keeps content; the callout kind is managed (quote→callout defaults info, callout→quote drops the carrier-less attr)", () => {
  const [callout] = convertBlock(sources.blockquote, "callout");
  assert.equal(callout.type, "callout");
  assert.equal(callout.attrs?.id, "src");
  assert.equal(callout.attrs?.kind, "info");
  assert.deepEqual(callout.content, sources.blockquote.content);
  const explicit = convertBlock(sources.blockquote, "callout", {
    calloutKind: "danger",
  })[0];
  assert.equal(explicit.attrs?.kind, "danger", "the kind is selectable");
  const [quote] = convertBlock(sources.callout, "blockquote");
  assert.equal(quote.type, "blockquote");
  assert.equal(quote.attrs?.kind, undefined);
  assert.deepEqual(quote.content, sources.callout.content);
  // callout→callout 语义由 T020 类型下拉负责；纯函数对同型保留 kind。
  const [same] = convertBlock(sources.callout, "callout");
  assert.equal(same.attrs?.kind, "warning");
});

test("Block transform: text targets flatten lists/containers keeping inline content and inner ids; code targets flatten to plain text and keep non-text siblings", () => {
  // 列表 → 段落：每个条目的内层块提升为独立块，id 全保留。
  const flattened = convertBlock(sources.bulletList, "paragraph");
  assert.deepEqual(
    flattened.map((block) => block.type),
    ["paragraph", "paragraph", "paragraph"],
    "nested lists flatten depth-first into flow blocks",
  );
  assert.deepEqual(
    flattened.map((block) => block.attrs?.id),
    ["src", "src-item-2-p", "src-nested-p"],
    "the first replacement inherits the block id; inner ids stay",
  );
  // 代码块 → 标题：文本拼接、marks 无载体剥落。
  const [fromCode] = convertBlock(sources.codeBlock, "heading-2");
  assert.equal(fromCode.type, "heading");
  assert.deepEqual(fromCode.content, [text("echo first\necho second")]);
  // 提示 → 代码块：纯文本（marks 剥落），kind 无载体。
  const [calloutCode] = convertBlock(sources.callout, "codeBlock");
  assert.equal(calloutCode.type, "codeBlock");
  assert.deepEqual(calloutCode.content, [text("警告内容")]);
  assert.equal(calloutCode.attrs?.language, undefined);
  // 含非文本内层（引用叶子）的容器 → 代码块：叶子作为兄弟块保留，绝不丢弃。
  const mixedCode = convertBlock(
    {
      type: "bulletList",
      attrs: { id: "src" },
      content: [
        {
          type: "listItem",
          attrs: { id: "src-item-1" },
          content: [
            para("src-item-1-p", text("代码前文")),
            {
              type: "image",
              attrs: { id: "src-image", assetId: "ast-1" },
            },
          ],
        },
      ],
    },
    "codeBlock",
  );
  assert.equal(mixedCode[0].type, "codeBlock");
  assert.equal(mixedCode[0].attrs?.id, "src");
  assert.deepEqual(mixedCode[0].content, [text("代码前文")]);
  assert.equal(mixedCode[1]?.type, "image", "unmeltable siblings survive");
  assert.equal(mixedCode[1]?.attrs?.id, "src-image");
});

test("Block transform: list targets wrap inner blocks one item each (heading demotes to a paragraph); container targets hoist list item bodies with ids intact", () => {
  const [fromQuote] = convertBlock(sources.blockquote, "bulletList");
  assert.equal(fromQuote.type, "bulletList");
  assert.equal(fromQuote.attrs?.id, "src");
  assert.deepEqual(
    (fromQuote.content ?? []).map((item) => item.attrs?.id),
    [null, null],
    "brand-new items have no id yet — the appendTransaction assigns them",
  );
  assert.deepEqual(
    (fromQuote.content ?? []).map((item) => item.content?.[0]?.attrs?.id),
    ["src-quote-p", "src-quote-h"],
    "inner block ids survive the wrap",
  );
  const [headingItem] = convertBlock(sources.heading, "taskList");
  assert.equal(headingItem.type, "taskList");
  const item = headingItem.content?.[0];
  assert.equal(item?.type, "taskItem");
  assert.equal(item?.attrs?.checked, false);
  assert.equal(item?.content?.[0]?.type, "paragraph", "heading demotes");
  assert.deepEqual(item?.content?.[0]?.content, sources.heading.content);
  // 列表 → 引用：条目内层块直接提升进容器；嵌套列表作为整体保留自身 id
  //（更深的段落仍在其中，结构不坍缩）。
  const [hoisted] = convertBlock(sources.bulletList, "blockquote");
  assert.equal(hoisted.type, "blockquote");
  assert.equal(hoisted.attrs?.id, "src");
  assert.deepEqual(
    (hoisted.content ?? []).map((block) => block.attrs?.id),
    ["src-item-1-p", "src-item-2-p", "src-nested"],
  );
  assert.equal(
    hoisted.content?.[2]?.content?.[0]?.attrs?.id,
    "src-nested-item",
    "the nested list keeps its inner structure and ids",
  );
});

test("Block id stability: running the real editor plugins, the first replacement inherits the source id and every new inner node gets a fresh unique id", () => {
  const next = convertInEditor(sources.bulletList, "orderedList");
  const ids = idsOf(next);
  assert.equal(ids[0], "src", "the converted block keeps its id");
  for (const kept of [
    "src-item-1",
    "src-item-1-p",
    "src-item-2",
    "src-item-2-p",
    "src-nested",
    "src-nested-item",
    "src-nested-p",
  ])
    assert.ok(
      ids.includes(kept),
      `the in-place retype keeps ${kept} untouched`,
    );
  assert.equal(
    new Set(ids.filter(Boolean)).size,
    ids.filter(Boolean).length,
    "all ids stay unique after conversion",
  );
  // 后续兄弟块不受影响。
  assert.equal(ids.at(-1), "after-block");
  // 全新内层（引用→列表的新 item）获得新 id 且文档唯一。
  const wrapped = convertInEditor(sources.blockquote, "bulletList");
  const wrappedIds = idsOf(wrapped);
  assert.equal(wrappedIds[0], "src");
  assert.ok(wrappedIds[1], "the new item received a stable id");
  assert.notEqual(wrappedIds[1], "src");
  assert.equal(
    new Set(wrappedIds.filter(Boolean)).size,
    wrappedIds.filter(Boolean).length,
  );
});

test("Block id stability: undo-safe shape — a converted block converted again keeps one stable id through the whole chain", () => {
  const first = convertInEditor(sources.paragraph, "heading-1");
  assert.equal(idsOf(first)[0], "src");
  const second = convertInEditor(
    first.doc.nodeAt(0)!.toJSON() as JSONContent,
    "bulletList",
  );
  const ids = idsOf(second);
  assert.equal(ids[0], "src", "the id survives chained conversions");
  assert.equal(second.doc.childCount, 2, "no duplicate blocks appear");
});

test("KDoc legality: every source×target conversion path round-trips through the Adapter and the editor schema", () => {
  for (const [sourceName, source] of Object.entries(sources)) {
    for (const target of targets) {
      const state = convertInEditor(source, target);
      const kdoc = assertKdocLegal(state);
      if (!kdoc) continue;
      const topIds = (kdoc.content ?? []).map((block) => block.id);
      assert.ok(
        topIds.includes("src"),
        `${sourceName} → ${target}: the stable block id is present in the KDoc output`,
      );
      assert.equal(
        new Set(topIds).size,
        topIds.length,
        `${sourceName} → ${target}: KDoc block ids stay unique`,
      );
    }
  }
});

test("KDoc legality: converted empty code blocks stay legal (codeText requires minLength 1, empty runs are omitted)", () => {
  const [empty] = convertBlock(para("src"), "codeBlock");
  assert.equal(empty.type, "codeBlock");
  assert.deepEqual(empty.content, [], "no empty text run is emitted");
  const state = convertInEditor(para("src"), "codeBlock");
  assertKdocLegal(state);
});

test("Block highlight: the flash is an editor-state node decoration that follows the block through doc changes and never enters the document", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [para("target-block", text("目标块")), after()],
  });
  let state = EditorState.create({ doc, plugins: editorStatePlugins() });
  const docBefore = JSON.stringify(state.doc.toJSON());
  state = state.apply(
    state.tr.setMeta(blockHighlightKey, { blockId: "target-block" }),
  );
  const found = blockHighlightDecorations(state).find();
  assert.equal(found.length, 1, "exactly one node decoration");
  assert.equal(found[0].from, 0, "the decoration covers the target block");
  assert.deepEqual(
    (found[0] as unknown as { type: { attrs: unknown } }).type.attrs,
    { class: "block-highlight" },
  );
  // 正文继续编辑（打字）：装饰随状态在新 doc 上重新解析，块改动不丢高亮。
  state = state.apply(state.tr.insertText("继续输入", 1));
  assert.equal(blockHighlightDecorations(state).find().length, 1);
  assert.equal(
    JSON.stringify(state.doc.toJSON()),
    docBefore.replace("目标块", "继续输入目标块"),
    "the highlight meta never appears in the document JSON",
  );
  // 清除与未知 id：装饰为空。
  state = state.apply(state.tr.setMeta(blockHighlightKey, { blockId: null }));
  assert.equal(blockHighlightDecorations(state).find().length, 0);
  state = state.apply(state.tr.setMeta(blockHighlightKey, { blockId: "nope" }));
  assert.equal(blockHighlightDecorations(state).find().length, 0);
});

test("Block links: the deep-link shape anchors document+locale+block, appends demo=editor only for fixture sessions and coexists with mode=preview", () => {
  assert.equal(
    buildBlockLink({
      projectId: "project-airplm",
      documentId: "doc-1",
      locale: "zh-CN",
      blockId: "b-123",
    }),
    "#/project/project-airplm/documents?documentId=doc-1&locale=zh-CN&blockId=b-123",
  );
  const fixture = buildBlockLink({
    projectId: "p",
    documentId: "d",
    locale: "zh-CN",
    blockId: "b",
    demo: true,
  });
  assert.match(fixture, /&demo=editor$/, "fixture links carry the demo switch");
  const real = buildBlockLink({
    projectId: "p",
    documentId: "d",
    locale: "zh-CN",
    blockId: "b",
    demo: false,
  });
  assert.doesNotMatch(
    real,
    /demo=/,
    "real-mode links are never polluted with the demo switch",
  );
  const hash =
    "#/project/p1/documents?documentId=d1&locale=zh-CN&blockId=b-9&mode=preview";
  assert.equal(parseBlockId(hash), "b-9", "blockId parses beside mode=preview");
  assert.equal(
    parseBlockId("#/project/p1/documents?documentId=d1&locale=zh-CN"),
    null,
    "no blockId → no highlight target",
  );
  assert.equal(
    parseBlockId("#/project/p1/documents?blockId="),
    null,
    "empty blockId is not a target",
  );
  assert.equal(parseBlockId("#/project/p1/documents"), null);
});

test("Insert menu: the four heading levels are offered directly and map onto the wire heading type with an exact level", () => {
  const kinds = insertKinds.map(([kind]) => kind);
  for (const level of [
    "heading-1",
    "heading-2",
    "heading-3",
    "heading-4",
  ] as const)
    assert.ok(kinds.includes(level), `${level} is offered directly`);
  for (const level of [
    "heading-1",
    "heading-2",
    "heading-3",
    "heading-4",
  ] as const) {
    const json = blockContent(level);
    assert.equal(json.type, "heading");
    assert.equal(
      (json.attrs as Record<string, unknown>).level,
      Number(level.slice(8)),
    );
    schema.nodeFromJSON({ type: "doc", content: [json] });
  }
  // 其余插入项形状不变（抽样：正文、表格、任务列表）。
  for (const kind of ["paragraph", "table", "taskList"]) {
    const json = blockContent(kind);
    schema.nodeFromJSON({ type: "doc", content: [json] });
  }
});

test("Insert menu: Steps/Tabs/Details templates are schema-valid and round-trip through KDoc", () => {
  const kinds = insertKinds.map(([kind]) => kind);
  assert.ok(kinds.includes("steps"), "Steps is offered");
  assert.ok(kinds.includes("tabs"), "Tabs is offered");
  assert.ok(kinds.includes("details"), "Details is offered");

  const steps = blockContent("steps");
  assert.equal(steps.type, "steps");
  assert.equal(steps.content?.length, 2);
  assert.equal(steps.content?.[0]?.type, "step");

  const tabs = blockContent("tabs");
  assert.equal(tabs.type, "tabs");
  assert.deepEqual(
    tabs.content?.map((tab) => tab.attrs?.label),
    ["标签 1", "标签 2"],
  );
  assert.equal(tabs.content?.[0]?.type, "tab");

  const details = blockContent("details");
  assert.equal(details.type, "details");
  assert.equal(details.attrs?.summary, "详情");
  assert.equal(details.content?.length, 1);

  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [steps, tabs, details],
  });
  // 编辑器真实保存边界：getJSON → toKdocInput 归一化后交给 Adapter。
  const converted = tiptapToKdoc(toKdocInput(doc.toJSON() as JSONContent));
  if (!converted.ok)
    assert.fail(converted.issues.map((i) => i.message).join("; "));
  assert.deepEqual(
    converted.value.content.map((block) => block.type),
    ["steps", "tabs", "details"],
  );
  assert.equal(
    converted.value.content[1]?.content?.[1]?.attrs?.label,
    "标签 2",
  );
  assert.equal(converted.value.content[2]?.attrs?.summary, "详情");

  const back = kdocToTiptap(converted.value);
  assert.ok(
    back.ok,
    "KDoc Steps/Tabs/Details loads back into the editor schema",
  );
});

test("UI pins: the block menu wires the convert grid, insert-below submenu, copy-link toast, skip-disabled keyboard nav and temporary highlight styles", () => {
  const editorSource = fs.readFileSync(
    new URL(
      "../../../../packages/kdoc-editor/src/react/KdocEditor.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  const blockMenuSource = fs.readFileSync(
    new URL(
      "../../../../packages/kdoc-editor/src/react/chrome/BlockHandleMenu.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  const documentSource = fs.readFileSync(
    new URL("../components/editor/DocumentEditor.tsx", import.meta.url),
    "utf8",
  );
  assert.match(editorSource, /<BlockHandleMenu/, "merged block handle menu");
  assert.match(blockMenuSource, /aria-label="转换为"/, "top convert grid");
  assert.match(blockMenuSource, /在下方添加/, "insert-below submenu");
  assert.match(blockMenuSource, /复制块链接/);
  assert.match(
    editorSource,
    /data-testid="block-link-copied"/,
    "copying confirms with a status toast, never an alert",
  );
  assert.match(
    blockMenuSource,
    /button:not\(\[disabled\]\)/,
    "arrow navigation skips the disabled current-shape item",
  );
  assert.match(
    editorSource,
    /dataset\.pointerActive/,
    "the bubble stays interactive during the pointer gesture that focuses it",
  );
  const editorCss = fs.readFileSync(
    new URL(
      "../../../../packages/kdoc-editor/src/core/styles.css",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    editorCss,
    /\.editor-bubble\.is-idle:focus-within/,
    "the bubble stays visible while keyboard focus is inside it",
  );
  const extensionsSource = fs.readFileSync(
    new URL(
      "../../../../packages/kdoc-editor/src/core/extensions.ts",
      import.meta.url,
    ),
    "utf8",
  );
  for (const shortcut of ["Mod-b", "Mod-i", "Mod-u"])
    assert.match(
      extensionsSource,
      new RegExp(`"${shortcut}"`),
      `inline formatting has the ${shortcut} keyboard path`,
    );
  assert.match(
    editorSource,
    /blockHighlightKey/,
    "the editor dispatches the highlight as an editor-state decoration",
  );
  const highlightSource = fs.readFileSync(
    new URL(
      "../../../../packages/kdoc-editor/src/core/blockHighlight.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    highlightSource,
    /class: "block-highlight"/,
    "the decoration carries the temporary highlight class",
  );
  assert.match(
    documentSource,
    /buildBlockLink\(/,
    "the link is built by the shared pure helper",
  );
  const css = fs.readFileSync(
    new URL(
      "../../../../packages/kdoc-editor/src/core/styles.css",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(css, /\.block-highlight \{/);
  assert.match(css, /@keyframes block-highlight-fade/);
  assert.match(css, /\.block-link-toast \{/);
  assert.match(
    css,
    /\.editor-bubble\.is-idle \{/,
    "the mounted bubble hides visually (not structurally) while idle",
  );
});
