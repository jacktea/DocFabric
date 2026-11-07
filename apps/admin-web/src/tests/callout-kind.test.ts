// P2-T020 提示块（Callout）类型视觉区分与切换生效的单元测试：编辑器 schema 对
// 四类 kind（KDoc Schema 精确枚举 info/tip/warning/danger）的承载与默认值、
// 切换 kind 的一次 setNodeMarkup 事务（Tiptap updateAttributes("callout",
// { kind }) 的底层机制，docChanged 让既有自动保存门槛立即触发）、KDoc Adapter
// 对 kind 的精确往返（id 提升形状、恢复 JSON 可被编辑器 schema 原样接受）、
// 未知/缺失 kind 仍判 KDoc 错（不新增枚举的 Non-goals 红线）、以及 editor.css
// 四套 data-kind 样式存在、图标为离线 data-URI 且引用样式独立（根因是零条按
// kind 区分的样式——文件层在此钉住；计算样式由浏览器旅程断言）。无 DOM 环境：
// schema 经 getSchema 构建。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import { createEditorExtensions } from "@docfabric/kdoc-editor/core";

const kinds = ["info", "tip", "warning", "danger"] as const;

type AnyNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: unknown[];
  id?: string;
  text?: string;
};

const schema = getSchema(createEditorExtensions());

/** 编辑器（Tiptap）形状：id 与 kind 都在 attrs 内——与 DocumentEditor/
 * extensions.ts 的节点 JSON 完全一致。 */
const calloutDoc = (kind: string) => ({
  type: "doc",
  content: [
    {
      type: "callout",
      attrs: { id: "c-1", kind },
      content: [
        {
          type: "paragraph",
          attrs: { id: "c-1-p" },
          content: [{ type: "text", text: "提示内容" }],
        },
      ],
    },
  ],
});

const kdocEnvelope = (content: AnyNode[]) => ({
  schema: "kdoc" as const,
  version: 1 as const,
  type: "document" as const,
  content,
});

const findCallout = (state: EditorState) => {
  const found: {
    node: AnyNode & { attrs: Record<string, unknown> };
    pos: number;
  }[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === "callout")
      found.push({
        node: node as unknown as AnyNode & { attrs: Record<string, unknown> },
        pos,
      });
  });
  assert.equal(
    found.length,
    1,
    "the document must contain exactly one callout",
  );
  return found[0];
};

test("Callout: the editor schema carries all four KDoc kinds and defaults to info", () => {
  for (const kind of kinds) {
    const node = schema.nodeFromJSON(calloutDoc(kind));
    const callout = node.content.firstChild;
    assert.ok(callout);
    assert.equal(callout.attrs.kind, kind);
    assert.equal(callout.attrs.id, "c-1");
  }
  // extensions.ts 的容器默认值：缺 kind 的编辑器节点回落到 info（渲染层兜底）。
  const bare = schema.nodes.callout.create({ id: "c-bare" });
  assert.equal(bare.attrs.kind, "info");
});

test("Callout: switching kind is one setNodeMarkup transaction that changes the doc immediately", () => {
  const state = EditorState.create({
    doc: schema.nodeFromJSON(calloutDoc("info")),
  });
  const before = findCallout(state);
  assert.equal(before.node.attrs.kind, "info");
  // Tiptap updateAttributes("callout", { kind }) 的底层即按既有 attrs 合并后
  // setNodeMarkup：断言一次事务即改 kind 且 docChanged=true（自动保存门槛）。
  const tr = state.tr.setNodeMarkup(before.pos, undefined, {
    ...before.node.attrs,
    kind: "danger",
  });
  assert.equal(tr.docChanged, true, "the switch marks the draft dirty");
  const next = state.apply(tr);
  const after = findCallout(next);
  assert.equal(
    after.node.attrs.kind,
    "danger",
    "the new kind applies in place",
  );
  assert.equal(after.pos, before.pos, "the block stays at its position");
  // 文本内容在切换中保持不变（切换类型不改写正文）。
  const text: string[] = [];
  next.doc.descendants((n) => {
    if (n.type.name === "text") text.push(n.textContent);
  });
  assert.deepEqual(text, ["提示内容"]);
});

test("Callout: KDoc round trip keeps the kind for all four schema kinds", () => {
  for (const kind of kinds) {
    const toKdoc = tiptapToKdoc(calloutDoc(kind));
    assert.ok(toKdoc.ok, `tiptapToKdoc must accept kind=${kind}`);
    const wire = toKdoc.value.content[0] as AnyNode;
    assert.equal(wire.type, "callout");
    assert.equal(wire.id, "c-1", "the block id hoists out of attrs");
    assert.deepEqual(wire.attrs, { kind }, "exact wire attrs: kind only");
    const back = kdocToTiptap(toKdoc.value);
    assert.ok(back.ok, `kdocToTiptap must accept kind=${kind}`);
    if (!back.ok) return;
    const restored = back.value.content![0] as AnyNode;
    assert.deepEqual(restored.attrs, { id: "c-1", kind });
    // 恢复 JSON 必须被编辑器 schema 原样接受（保存→重开路径的挂载校验）。
    const node = schema.nodeFromJSON(back.value);
    const callout = node.content.firstChild;
    assert.ok(callout);
    assert.equal(callout.attrs.kind, kind);
    assert.equal(callout.attrs.id, "c-1");
  }
});

test("Callout: unknown and missing kinds stay KDoc schema errors (no new enum)", () => {
  const foreign = tiptapToKdoc(calloutDoc("note"));
  assert.equal(foreign.ok, false);
  assert(
    foreign.issues.some((i) => i.code === "schema" && i.path.includes("kind")),
    "a foreign kind is rejected by the KDoc validator",
  );
  const missing = calloutDoc("info");
  delete (missing.content[0].attrs as Record<string, unknown>).kind;
  const absent = tiptapToKdoc(missing);
  assert.equal(absent.ok, false);
  assert(
    absent.issues.some((i) => i.code === "schema" && i.path.includes("kind")),
    "kind is required by the KDoc schema",
  );
  // 反方向同样 fail closed：服务器给出的未知 kind 不进入编辑器。
  const inbound = kdocToTiptap(
    kdocEnvelope([
      {
        type: "callout",
        id: "c-1",
        attrs: { kind: "note" },
        content: [
          {
            type: "paragraph",
            id: "c-1-p",
            content: [{ type: "text", text: "x" }],
          },
        ],
      },
    ]),
  );
  assert.equal(inbound.ok, false);
  assert(
    inbound.issues.some((i) => i.code === "schema" && i.path.includes("kind")),
  );
});

test("Callout: shared stylesheet covers all four kinds and the quote stands alone", () => {
  // P2-T034：callout/引用样式从 editor.css 收敛到共享渲染包；编辑器只
  // 保留 @import。四端（编辑/修订/预览/读者）读同一份规则。
  const editorCss = fs.readFileSync(
    new URL(
      "../../../../packages/kdoc-editor/src/core/styles.css",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    editorCss,
    /@import "@docfabric\/kdoc-renderer\/styles\.css";/,
    "editor.css must import the canonical content stylesheet",
  );
  const css = fs.readFileSync(
    new URL(
      "../../../../packages/kdoc-renderer/src/styles.css",
      import.meta.url,
    ),
    "utf8",
  );
  for (const kind of kinds)
    assert.match(
      css,
      new RegExp(`\\.kdoc-body \\.kdoc-callout\\[data-kind="${kind}"\\]`),
      `the ${kind} kind must have its own visual block`,
    );
  // 根因钉扎：引用与提示不再共享同一条规则。
  assert.doesNotMatch(css, /\.kdoc-blockquote,\s*\n?\.kdoc-callout/);
  assert.match(css, /\.kdoc-body \.kdoc-blockquote \{/);
  // 图标为离线 data-URI CSS mask：四套各一，无任何外部 URL、无 <img>。
  const icons =
    css.match(/--kdoc-callout-icon: url\("data:image\/svg\+xml,/g) ?? [];
  assert.equal(icons.length, 4, "each kind declares its own offline SVG mask");
  const iconLines = (css.match(/--kdoc-callout-icon:[^\n]*/g) ?? []).join("\n");
  // 只允许 data: URI（xmlns="http://…" 是 XML 命名空间标识符，不产生网络请求）。
  assert.doesNotMatch(iconLines, /url\("https?:/, "no external icon resource");
  assert.match(css, /mask: var\(--kdoc-callout-icon\)/);
  // 样式作用域只有一个：.kdoc-body（编辑器根节点同时带 .tiptap 与 .kdoc-body）。
  assert.match(css, /^\.kdoc-body \{/m);
});
