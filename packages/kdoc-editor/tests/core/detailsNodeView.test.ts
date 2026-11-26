// 折叠块 NodeView 行为契约（happy-dom）：<details> 壳归 NodeView 所有，
// 展开/收起只翻自有 dom 的 open（原生语义）；summary 与正文 body 零额外
// 属性写入——contentDOM 内的属性变更会被 ProseMirror 重绘丢弃（首版
// kdocDetailsToggle 无法展开的根因），本断言是回归钉。
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { Editor } from "@tiptap/core";
import { createEditorExtensions } from "../../src/core/extensions.ts";
import { DetailsNodeView } from "../../src/core/detailsNodeView.ts";

let window: Window;
let document: Document;

before(() => {
  window = new Window({ url: "http://editor.example.test/" });
  globalThis.window = window as unknown as typeof globalThis.window;
  globalThis.document =
    window.document as unknown as typeof globalThis.document;
  globalThis.MutationObserver =
    window.MutationObserver as unknown as typeof MutationObserver;
  globalThis.HTMLElement = window.HTMLElement as unknown as typeof HTMLElement;
  document = window.document;
});

const makeNode = (attrs: Record<string, unknown>) => ({ attrs }) as never;

const bodyParagraph = (): HTMLElement => {
  const p = document.createElement("p");
  p.textContent = "正文段落";
  return p;
};

test("summary click toggles the shell's native open state; the body is untouched", () => {
  const view = new DetailsNodeView({
    node: makeNode({ id: "d-1", summary: "常见问题" }),
  });
  assert.equal(view.dom.getAttribute("data-block-id"), "d-1");
  assert.equal(view.dom.getAttribute("data-node"), "details");
  assert.equal(view.dom.className, "kdoc-details");
  assert.equal(view.dom.open, false, "默认收起（与读者端一致）");
  document.body.append(view.dom);
  view.contentDOM.append(bodyParagraph());

  view.summary.dispatchEvent(new window.Event("mousedown", { bubbles: true }));
  assert.equal(
    view.summary.getAttribute("contenteditable"),
    "false",
    "标题不可编辑",
  );

  const summaryClick = new window.MouseEvent("click", {
    bubbles: true,
    cancelable: true,
  });
  view.summary.dispatchEvent(summaryClick);
  assert.equal(view.dom.open, true, "点击展开");

  view.summary.dispatchEvent(
    new window.MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  assert.equal(view.dom.open, false, "再次点击收起");

  // 回归钉：正文（PM 管理的 contentDOM 子节点）零属性写入。
  const p = view.contentDOM.firstElementChild!;
  assert.deepEqual(
    [...p.attributes].map((attr) => attr.name),
    [],
    "正文子节点不得携带任何属性写入",
  );
  assert.equal(p.textContent, "正文段落");
  view.destroy();
  view.dom.remove();
});

test("update syncs summary text and block id; foreign nodes are rejected", () => {
  const view = new DetailsNodeView({
    node: makeNode({ id: "d-2", summary: "旧标题" }),
  });
  document.body.append(view.dom);
  assert.equal(view.summary.textContent, "旧标题");

  const next = {
    type: { name: "details" },
    attrs: { id: "d-2b", summary: "新标题" },
  } as never;
  assert.equal(view.update(next), true);
  assert.equal(view.summary.textContent, "新标题");
  assert.equal(view.dom.getAttribute("data-block-id"), "d-2b");

  assert.equal(
    view.update({ type: { name: "paragraph" }, attrs: {} } as never),
    false,
  );
  view.destroy();
  view.dom.remove();
});

test("expanding details via summary click moves selection inside so summary attrs can be updated", () => {
  globalThis.Element = window.Element as unknown as typeof Element;
  globalThis.Node = window.Node as unknown as typeof Node;
  globalThis.getComputedStyle = window.getComputedStyle.bind(
    window,
  ) as unknown as typeof getComputedStyle;

  const host = document.createElement("div");
  document.body.append(host);
  const editor = new Editor({
    element: host,
    extensions: createEditorExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p_0" },
          content: [{ type: "text", text: "前导段落" }],
        },
        {
          type: "details",
          attrs: { id: "d_1", summary: "常见问题" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p_1" },
              content: [{ type: "text", text: "展开内容" }],
            },
          ],
        },
      ],
    },
  });

  const detailsEl = host.querySelector<HTMLDetailsElement>(
    "details.kdoc-details",
  )!;
  const summaryEl = detailsEl.querySelector<HTMLElement>(
    ".kdoc-details-summary",
  )!;
  assert.equal(editor.isActive("details"), false);

  summaryEl.dispatchEvent(
    new window.MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  assert.equal(detailsEl.open, true);
  assert.equal(editor.isActive("details"), true);
  assert.deepEqual(editor.getAttributes("details"), {
    id: "d_1",
    summary: "常见问题",
  });

  editor.commands.updateAttributes("details", { summary: "更新后的标题" });
  assert.equal(summaryEl.textContent, "更新后的标题");

  editor.destroy();
  host.remove();
});
