// P2-T029 文字格式契约扩展的单元测试：textStyle（颜色/字号）与段落/标题
// 的 align/indent 在「编辑器 schema → 唯一保存边界 → Adapter → KDoc」这条
// 真实链路两端的行为。覆盖：attrs/marks 的双向往返、缺省值不落盘（旧文档
// 不受影响）、contract 反例 fail-closed（非法 hex / 越界字号 / 非法 align 与
// 缩进档），以及块级排版纯逻辑（夹取、触顶回落、多块选区、非段落块不动）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema, type JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import { createEditorExtensions, toKdocInput } from "../editor/extensions.ts";
import {
  blockAlignOf,
  changeIndent,
  MAX_INDENT,
  normalizeIndent,
  setAlign,
} from "../editor/blockFormat.ts";

const schema = getSchema(createEditorExtensions());

const paragraph = (
  id: string,
  text: string,
  attrs: Record<string, unknown> = {},
) => ({
  type: "paragraph",
  attrs: { id, ...attrs },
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

/** 光标落在指定块内（块起点 + 1）。 */
const stateIn = (doc: ProseMirrorNode, id: string) =>
  EditorState.create({
    doc,
    selection: TextSelection.near(doc.resolve(positionOf(doc, byId(id)) + 1)),
  });

const blockById = (doc: ProseMirrorNode, id: string) => {
  const pos = positionOf(doc, byId(id));
  const node = doc.nodeAt(pos);
  assert.ok(node, id);
  return node;
};

test("schema 注册 textStyle 与段落/标题的 align/indent attrs", () => {
  assert.ok(schema.marks.textStyle, "textStyle mark registered");
  assert.ok(
    Object.hasOwn(schema.marks.textStyle.spec.attrs ?? {}, "color"),
    "color attribute",
  );
  assert.ok(
    Object.hasOwn(schema.marks.textStyle.spec.attrs ?? {}, "fontSize"),
    "fontSize attribute",
  );
  for (const name of ["paragraph", "heading"]) {
    const attrs = schema.nodes[name].spec.attrs ?? {};
    assert.ok(Object.hasOwn(attrs, "align"), `${name}.align`);
    assert.ok(Object.hasOwn(attrs, "indent"), `${name}.indent`);
  }
});

test("textStyle 渲染为受控 span，序列化只保留真实 attrs", () => {
  const doc = docWith([
    {
      ...paragraph("p1", ""),
      content: [
        {
          type: "text",
          text: "彩色文字",
          marks: [
            { type: "textStyle", attrs: { color: "#b91c1c", fontSize: 20 } },
            { type: "bold" },
          ],
        },
      ],
    },
  ]);
  const json = doc.toJSON();
  const marks: { type: string; attrs?: Record<string, unknown> }[] =
    json.content?.[0].content?.[0].marks ?? [];
  // Marks 顺序不定义语义（PM 按 schema 顺序排列），按类型定位。
  // PM 的 attrs 是 null-prototype 对象，比较持久化形态前先过 JSON。
  assert.deepEqual(
    JSON.parse(JSON.stringify(marks.find((mark) => mark.type === "textStyle"))),
    {
      type: "textStyle",
      attrs: { color: "#b91c1c", fontSize: 20 },
    },
  );
  assert.ok(
    marks.some((mark) => mark.type === "bold"),
    "textStyle coexists with bold",
  );
});

test("保存边界剥掉 textStyle 的 null 属性与空 mark，KDoc 无 null 泄漏", () => {
  const wire = {
    type: "doc",
    content: [
      {
        ...paragraph("p1", "红色", { align: "center", indent: 2 }),
        content: [
          {
            type: "text",
            text: "红色",
            marks: [
              {
                type: "textStyle",
                attrs: { color: "#b91c1c", fontSize: null },
              },
            ],
          },
        ],
      },
      {
        ...paragraph("p2", "无格式", { align: null, indent: null }),
        content: [
          {
            type: "text",
            text: "无格式",
            marks: [
              { type: "textStyle", attrs: { color: null, fontSize: null } },
            ],
          },
        ],
      },
    ],
  };
  const wire_json = toKdocInput(wire as JSONContent);
  assert.deepEqual(wire_json.content?.[0].attrs, {
    id: "p1",
    align: "center",
    indent: 2,
  });
  assert.deepEqual(wire_json.content?.[0].content?.[0].marks, [
    { type: "textStyle", attrs: { color: "#b91c1c" } },
  ]);
  assert.deepEqual(wire_json.content?.[1].attrs, { id: "p2" });
  assert.deepEqual(wire_json.content?.[1].content?.[0].marks, []);
  const kdoc = tiptapToKdoc(wire_json);
  assert.ok(kdoc.ok, JSON.stringify(kdoc.ok ? [] : kdoc.issues));
});

test("KDoc → 编辑器 → KDoc 往返保留 textStyle 与 align/indent", () => {
  const kdoc = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "p1",
        attrs: { align: "center", indent: 3 },
        content: [
          {
            type: "text",
            text: "带格式文本",
            marks: [
              { type: "textStyle", attrs: { color: "#1D4ED8", fontSize: 28 } },
              { type: "italic" },
            ],
          },
        ],
      },
      {
        type: "heading",
        id: "h1",
        attrs: { level: 2, align: "justify", indent: 1 },
        content: [{ type: "text", text: "标题" }],
      },
    ],
  };
  const editor = kdocToTiptap(kdoc);
  assert.ok(editor.ok, JSON.stringify(editor.ok ? [] : editor.issues));
  // 编辑器 schema 原样接受转换结果（挂载路径）。
  schema.nodeFromJSON(editor.value);
  const back = tiptapToKdoc(toKdocInput(editor.value as JSONContent));
  assert.ok(back.ok, JSON.stringify(back.ok ? [] : back.issues));
  assert.deepEqual(back.value, kdoc);
});

test("旧文档（无新 attrs/marks）保存后仍无新字段（向后兼容）", () => {
  const legacy = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "old-p",
        content: [{ type: "text", text: "旧正文" }],
      },
      {
        type: "heading",
        id: "old-h",
        attrs: { level: 3 },
        content: [{ type: "text", text: "旧标题" }],
      },
    ],
  };
  const editor = kdocToTiptap(legacy);
  assert.ok(editor.ok);
  const back = tiptapToKdoc(toKdocInput(editor.value as JSONContent));
  assert.ok(back.ok, JSON.stringify(back.ok ? [] : back.issues));
  assert.deepEqual(back.value, legacy);
});

test("adapter fail-closed：非法色值/字号/align/indent 被合同拒绝", () => {
  const cases: { label: string; body: JSONContent; path: string }[] = [
    {
      label: "hex shorthand",
      body: {
        type: "doc",
        content: [
          {
            ...paragraph("p", ""),
            content: [
              {
                type: "text",
                text: "x",
                marks: [{ type: "textStyle", attrs: { color: "#fff" } }],
              },
            ],
          },
        ],
      },
      path: "/content/0/content/0/marks/0/attrs/color",
    },
    {
      label: "fontSize below range",
      body: {
        type: "doc",
        content: [
          {
            ...paragraph("p", ""),
            content: [
              {
                type: "text",
                text: "x",
                marks: [{ type: "textStyle", attrs: { fontSize: 9 } }],
              },
            ],
          },
        ],
      },
      path: "/content/0/content/0/marks/0/attrs/fontSize",
    },
    {
      label: "align enum",
      body: {
        type: "doc",
        content: [paragraph("p", "x", { align: "middle" })],
      },
      path: "/content/0/attrs/align",
    },
    {
      label: "indent above range",
      body: { type: "doc", content: [paragraph("p", "x", { indent: 7 })] },
      path: "/content/0/attrs/indent",
    },
  ];
  for (const entry of cases) {
    const result = tiptapToKdoc(toKdocInput(entry.body));
    assert.equal(result.ok, false, entry.label);
    if (result.ok) continue;
    assert.ok(
      result.issues.some((issue) => issue.path === entry.path),
      `${entry.label}: expected ${entry.path} in ${JSON.stringify(result.issues)}`,
    );
  }
});

test("原始 KDoc 反例同样 fail-closed（绕开保存边界的归一化）", () => {
  const base = (attrs: Record<string, unknown>, marks?: unknown[]) => ({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "p",
        ...(Object.keys(attrs).length ? { attrs } : {}),
        content: marks
          ? [{ type: "text", text: "x", marks }]
          : [{ type: "text", text: "x" }],
      },
    ],
  });
  const rejects: { label: string; doc: unknown; path: string }[] = [
    {
      label: "textStyle named color",
      doc: base({}, [{ type: "textStyle", attrs: { color: "red" } }]),
      path: "/content/0/content/0/marks/0/attrs/color",
    },
    {
      label: "textStyle extra attribute",
      doc: base({}, [
        { type: "textStyle", attrs: { color: "#334155", fontFamily: "Inter" } },
      ]),
      path: "/content/0/content/0/marks/0/attrs/fontFamily",
    },
    {
      label: "indent zero (omission is the only zero form)",
      doc: base({ indent: 0 }),
      path: "/content/0/attrs/indent",
    },
    {
      label: "align enum",
      doc: base({ align: "middle" }),
      path: "/content/0/attrs/align",
    },
    {
      label: "paragraph extra attribute",
      doc: base({ alignement: "center" }),
      path: "/content/0/attrs/alignement",
    },
  ];
  for (const entry of rejects) {
    const result = kdocToTiptap(entry.doc);
    assert.equal(result.ok, false, entry.label);
    if (result.ok) continue;
    assert.ok(
      result.issues.some((issue) => issue.path === entry.path),
      `${entry.label}: expected ${entry.path} in ${JSON.stringify(result.issues)}`,
    );
  }
});

test("align/indent 纯逻辑：夹取、触顶返回 null、多块选区、非段落块不动", () => {
  assert.equal(normalizeIndent(undefined), 0);
  assert.equal(normalizeIndent(2.5), 0);
  assert.equal(normalizeIndent(-3), 0);
  assert.equal(normalizeIndent(9), MAX_INDENT);
  assert.equal(blockAlignOf("center"), "center");
  assert.equal(blockAlignOf("middle"), "left");

  const doc = docWith([
    paragraph("p1", "第一段"),
    {
      type: "heading",
      attrs: { id: "h1", level: 2 },
      content: [{ type: "text", text: "标题" }],
    },
    {
      type: "codeBlock",
      attrs: { id: "c1" },
      content: [{ type: "text", text: "code" }],
    },
  ]);
  const state = stateIn(doc, "p1");
  const centered = setAlign(state, "center");
  assert.ok(centered);
  const afterAlign = state.apply(centered).doc;
  assert.equal(blockAlignOf(blockById(afterAlign, "p1").attrs.align), "center");
  // 未触及的标题保持缺省（PM 以 undefined 表示未设置，语义即 left）。
  assert.equal(blockAlignOf(blockById(afterAlign, "h1").attrs.align), "left");
  // 已经是 center：重复设置不产生事务。
  assert.equal(setAlign(state.apply(centered), "center"), null);

  // 缩进：连续 +1 到 6 后触顶返回 null（Tab 回落浏览器默认）。
  let current = state;
  for (let i = 1; i <= MAX_INDENT; i += 1) {
    const tr = changeIndent(current, 1);
    assert.ok(tr, `indent step ${i}`);
    current = current.apply(tr);
  }
  assert.equal(
    normalizeIndent(blockById(current.doc, "p1").attrs.indent),
    MAX_INDENT,
  );
  assert.equal(changeIndent(current, 1), null, "clamped at max");
  const down = changeIndent(current, -MAX_INDENT);
  assert.ok(down);
  const zeroDoc = current.apply(down).doc;
  // 回到 0 档：编辑器写 null，保存边界省略——KDoc 里没有 indent: 0。
  assert.equal(normalizeIndent(blockById(zeroDoc, "p1").attrs.indent), 0);
  const zeroWire = toKdocInput(zeroDoc.toJSON());
  assert.equal(
    Object.hasOwn(zeroWire.content?.[0].attrs ?? {}, "indent"),
    false,
    "zero indent is never persisted",
  );
  assert.equal(changeIndent(current.apply(down), -1), null, "clamped at zero");

  // 多块文本选区：段落与标题都应用，代码块不受影响。
  const from = positionOf(doc, byId("p1")) + 1;
  const to = positionOf(doc, byId("h1")) + 1;
  const wide = EditorState.create({
    doc,
    selection: TextSelection.create(doc, from, to),
  });
  const both = changeIndent(wide, 1);
  assert.ok(both);
  const wideAfter = wide.apply(both).doc;
  assert.equal(normalizeIndent(blockById(wideAfter, "p1").attrs.indent), 1);
  assert.equal(normalizeIndent(blockById(wideAfter, "h1").attrs.indent), 1);
  assert.equal(normalizeIndent(blockById(wideAfter, "c1").attrs.indent), 0);
});
