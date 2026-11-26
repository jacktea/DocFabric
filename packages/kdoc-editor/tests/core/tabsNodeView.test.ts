// 横向页签 NodeView 行为契约（happy-dom）：顶栏按钮随面板生成/同步，点击
// 切换 active 并驱动 data-kdoc-tabs-active；面板元素（PM 管理的 contentDOM
// 子节点）永远零属性写入——contentDOM 内的属性变更会被 ProseMirror 当作
// 内容变更触发重绘乒乓（2026-11-26 FAQ 页卡死根因，本断言是回归钉）。
// revealTabSection 反查定位（目录/锚点跳转落进隐藏面板时先展开）。
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { Editor } from "@tiptap/core";
import { createEditorExtensions } from "../../src/core/extensions.ts";
import { TabsNodeView, revealTabSection } from "../../src/core/tabsNodeView.ts";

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

/** 构造与 PM toDOM 同形的 tab 节（section.kdoc-tab > h3 + body）。 */
const tabSection = (label: string, bodyText: string): HTMLElement => {
  const section = document.createElement("section");
  section.className = "kdoc-tab";
  const heading = document.createElement("h3");
  heading.className = "kdoc-tab-label";
  heading.textContent = label;
  const body = document.createElement("div");
  body.className = "kdoc-tab-body";
  body.textContent = bodyText;
  section.append(heading, body);
  return section;
};

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const buttonsOf = (view: TabsNodeView): HTMLElement[] =>
  Array.from(view.dom.querySelectorAll<HTMLElement>(".kdoc-tab-btn"));

const panelsOf = (view: TabsNodeView): HTMLElement[] =>
  Array.from(
    view.contentDOM.querySelectorAll<HTMLElement>(":scope > .kdoc-tab"),
  );

/** 回归钉：面板（PM 管理）必须保持零属性写入，可见性只走 CSS。 */
const assertPanelsUntouched = (view: TabsNodeView) => {
  for (const panel of panelsOf(view)) {
    assert.equal(
      panel.getAttribute("hidden"),
      null,
      "面板不得写入 hidden（PM 属性变更乒乓）",
    );
    assert.equal(panel.getAttribute("style"), null, "面板不得写入 style");
    assert.equal(
      panel.getAttribute("class"),
      "kdoc-tab",
      "面板不得追加/修改 class",
    );
  }
};

test("the bar mirrors panels and the active attribute starts at 0 after content attach", async () => {
  const view = new TabsNodeView({
    node: { attrs: { id: "tb-1" } } as never,
  });
  assert.equal(view.dom.getAttribute("data-block-id"), "tb-1");
  document.body.append(view.dom);
  view.contentDOM.append(tabSection("安装", "一"), tabSection("配置", "二"));
  await flush();
  const buttons = buttonsOf(view);
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].textContent, "安装");
  assert.equal(buttons[0].getAttribute("aria-selected"), "true");
  assert.equal(buttons[1].getAttribute("tabindex"), "-1");
  assert.equal(view.dom.getAttribute("data-kdoc-tabs-active"), "0");
  assertPanelsUntouched(view);
  view.destroy();
  view.dom.remove();
});

test("clicking a bar button switches data-kdoc-tabs-active only", async () => {
  const view = new TabsNodeView({ node: { attrs: {} } } as never);
  document.body.append(view.dom);
  view.contentDOM.append(tabSection("安装", "一"), tabSection("配置", "二"));
  await flush();
  buttonsOf(view)[1]!.click();
  const buttons = buttonsOf(view);
  assert.equal(view.dom.getAttribute("data-kdoc-tabs-active"), "1");
  assert.equal(buttons[1].getAttribute("aria-selected"), "true");
  assert.equal(buttons[0].getAttribute("aria-selected"), "false");
  assertPanelsUntouched(view);
  view.destroy();
  view.dom.remove();
});

test("panel label edits sync the bar text (MutationObserver)", async () => {
  const view = new TabsNodeView({ node: { attrs: {} } } as never);
  document.body.append(view.dom);
  view.contentDOM.append(tabSection("安装", "一"));
  await flush();
  panelsOf(view)[0]!.querySelector(".kdoc-tab-label")!.textContent = "重命名";
  await flush();
  assert.equal(buttonsOf(view)[0]!.textContent, "重命名");
  assertPanelsUntouched(view);
  view.destroy();
  view.dom.remove();
});

test("revealTabSection activates the owning panel and rejects foreign nodes", async () => {
  const view = new TabsNodeView({ node: { attrs: {} } } as never);
  document.body.append(view.dom);
  view.contentDOM.append(tabSection("一", "a"), tabSection("二", "b"));
  await flush();
  // 先把激活页切到第二页，再 reveal 第一页。
  buttonsOf(view)[1]!.click();
  const first = panelsOf(view)[0]!;
  assert.equal(revealTabSection(first), true);
  assert.equal(
    view.dom.getAttribute("data-kdoc-tabs-active"),
    "0",
    "reveal 展开目标页",
  );
  assert.equal(buttonsOf(view)[0]!.getAttribute("aria-selected"), "true");
  assert.equal(revealTabSection(document.createElement("p")), false);
  assertPanelsUntouched(view);
  view.destroy();
  view.dom.remove();
});

test("clicking tab bar buttons updates editor.getAttributes('tab') via getPos and blurs external input first", async () => {
  globalThis.Element = window.Element as unknown as typeof Element;
  globalThis.Node = window.Node as unknown as typeof Node;
  globalThis.getComputedStyle = window.getComputedStyle.bind(
    window,
  ) as unknown as typeof getComputedStyle;

  const host = document.createElement("div");
  const externalInput = document.createElement("input");
  let blurred = false;
  externalInput.addEventListener("blur", () => {
    blurred = true;
  });
  document.body.append(host, externalInput);

  const editor = new Editor({
    element: host,
    extensions: createEditorExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "tabs",
          attrs: { id: "tabs_test" },
          content: [
            {
              type: "tab",
              attrs: { id: "tab_1", label: "安装" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p_1" },
                  content: [{ type: "text", text: "一" }],
                },
              ],
            },
            {
              type: "tab",
              attrs: { id: "tab_2", label: "配置" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p_2" },
                  content: [{ type: "text", text: "二" }],
                },
              ],
            },
            {
              type: "tab",
              attrs: { id: "tab_3", label: "验证" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p_3" },
                  content: [{ type: "text", text: "三" }],
                },
              ],
            },
          ],
        },
      ],
    },
  });
  await flush();

  const buttons = Array.from(
    host.querySelectorAll<HTMLElement>(".kdoc-tab-btn"),
  );
  assert.equal(buttons.length, 3);

  externalInput.focus();
  buttons[1]!.dispatchEvent(
    new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
  );
  assert.equal(blurred, true, "mousedown 应先让外部输入框失焦以提交改名");

  buttons[1]!.click();
  assert.deepEqual(editor.getAttributes("tab"), { id: "tab_2", label: "配置" });

  buttons[2]!.click();
  assert.deepEqual(editor.getAttributes("tab"), { id: "tab_3", label: "验证" });

  buttons[0]!.click();
  assert.deepEqual(editor.getAttributes("tab"), { id: "tab_1", label: "安装" });

  editor.destroy();
  host.remove();
  externalInput.remove();
});

test("clicking tab bar buttons updates editor.getAttributes('tab') via getPos and blurs external input first", async () => {
  globalThis.Element = window.Element as unknown as typeof Element;
  globalThis.Node = window.Node as unknown as typeof Node;
  globalThis.getComputedStyle = window.getComputedStyle.bind(
    window,
  ) as unknown as typeof getComputedStyle;

  const host = document.createElement("div");
  const externalInput = document.createElement("input");
  let blurred = false;
  externalInput.addEventListener("blur", () => {
    blurred = true;
  });
  document.body.append(host, externalInput);

  const editor = new Editor({
    element: host,
    extensions: createEditorExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "tabs",
          attrs: { id: "tabs_test" },
          content: [
            {
              type: "tab",
              attrs: { id: "tab_1", label: "安装" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p_1" },
                  content: [{ type: "text", text: "一" }],
                },
              ],
            },
            {
              type: "tab",
              attrs: { id: "tab_2", label: "配置" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p_2" },
                  content: [{ type: "text", text: "二" }],
                },
              ],
            },
            {
              type: "tab",
              attrs: { id: "tab_3", label: "验证" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p_3" },
                  content: [{ type: "text", text: "三" }],
                },
              ],
            },
          ],
        },
      ],
    },
  });
  await flush();

  const buttons = Array.from(
    host.querySelectorAll<HTMLElement>(".kdoc-tab-btn"),
  );
  assert.equal(buttons.length, 3);

  externalInput.focus();
  buttons[1]!.dispatchEvent(
    new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
  );
  assert.equal(blurred, true, "mousedown 应先让外部输入框失焦以提交改名");

  buttons[1]!.click();
  assert.deepEqual(editor.getAttributes("tab"), { id: "tab_2", label: "配置" });

  buttons[2]!.click();
  assert.deepEqual(editor.getAttributes("tab"), { id: "tab_3", label: "验证" });

  buttons[0]!.click();
  assert.deepEqual(editor.getAttributes("tab"), { id: "tab_1", label: "安装" });

  editor.destroy();
  host.remove();
  externalInput.remove();
});
