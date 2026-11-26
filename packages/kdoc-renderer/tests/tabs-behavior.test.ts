// 横向页签行为契约：点击顶栏按钮切换 aria-selected 与面板 hidden；同容器
// 之外/无效索引不产生任何 DOM 变化。runs against happy-dom（真实浏览器
// 端到端归 P3-T036 类的联合验收任务）。
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import {
  activateKdocTab,
  attachKdocTabs,
  renderKdocHtml,
  type KDocNode,
} from "../src/index.ts";

let window: Window;

before(() => {
  window = new Window({ url: "http://reader.example.test/" });
});

const body: KDocNode[] = [
  {
    type: "tabs",
    id: "tb-1",
    content: [
      {
        type: "tab",
        id: "tab-a",
        attrs: { label: "安装" },
        content: [
          {
            type: "paragraph",
            id: "p-a",
            content: [{ type: "text", text: "安装内容" }],
          },
        ],
      },
      {
        type: "tab",
        id: "tab-b",
        attrs: { label: "配置" },
        content: [
          {
            type: "paragraph",
            id: "p-b",
            content: [{ type: "text", text: "配置内容" }],
          },
        ],
      },
    ],
  },
];

function mount(): {
  container: HTMLElement;
  tabs: HTMLElement;
  buttons: HTMLElement[];
  panels: HTMLElement[];
} {
  const container = window.document.createElement("div");
  container.className = "kdoc-body";
  container.innerHTML = renderKdocHtml(body);
  window.document.body.append(container);
  const tabs = container.querySelector<HTMLElement>(".kdoc-tabs")!;
  const buttons = [...container.querySelectorAll<HTMLElement>(".kdoc-tab-btn")];
  const panels = [
    ...container.querySelectorAll<HTMLElement>(".kdoc-tabs-panels > .kdoc-tab"),
  ];
  return { container, tabs, buttons, panels };
}

test("static markup starts with the first panel visible", () => {
  const { buttons, panels } = mount();
  assert.equal(buttons[0].getAttribute("aria-selected"), "true");
  assert.equal(buttons[1].getAttribute("aria-selected"), "false");
  assert.equal(panels[0].hasAttribute("hidden"), false);
  assert.equal(panels[1].hasAttribute("hidden"), true);
});

test("clicking a tab button activates that panel only", () => {
  const { container, buttons, panels } = mount();
  const cleanup = attachKdocTabs(container);
  buttons[1].click();
  assert.equal(buttons[0].getAttribute("aria-selected"), "false");
  assert.equal(buttons[0].getAttribute("tabindex"), "-1");
  assert.equal(buttons[1].getAttribute("aria-selected"), "true");
  assert.equal(buttons[1].hasAttribute("tabindex"), false);
  assert.equal(panels[0].hasAttribute("hidden"), true);
  assert.equal(panels[1].hasAttribute("hidden"), false);
  cleanup();
  window.document.body.innerHTML = "";
});

test("activateKdocTab ignores out-of-range indices and foreign containers", () => {
  const { container, tabs, buttons, panels } = mount();
  activateKdocTab(tabs, 9);
  assert.equal(buttons[0].getAttribute("aria-selected"), "true");
  activateKdocTab(container.querySelector(".kdoc-tab-btn")!, 0);
  assert.equal(panels[1].hasAttribute("hidden"), true);
  activateKdocTab(tabs, 1);
  assert.equal(buttons[1].getAttribute("aria-selected"), "true");
  window.document.body.innerHTML = "";
});
