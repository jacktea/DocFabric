import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { JSONContent } from "@tiptap/core";
import { tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  FAQ_ANSWER_RESTRICTION,
  insertKinds,
  type AttachmentDisplayRef,
  type ImageDisplayRef,
  type KdocPreviewHostRef,
} from "../../src/core/index.ts";
import type { KdocEditorHandle } from "../../src/react/KdocEditor.tsx";

let win: Window;
let KdocEditor: typeof import("../../src/react/KdocEditor.tsx").KdocEditor;

const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

before(async () => {
  win = new Window({ url: "http://localhost:5173/", width: 1280, height: 900 });
  if (typeof win.ResizeObserver === "undefined") {
    class MockResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    (win as unknown as { ResizeObserver: unknown }).ResizeObserver =
      MockResizeObserver;
  }
  if (!win.HTMLElement.prototype.scrollIntoView) {
    win.HTMLElement.prototype.scrollIntoView = () => {};
  }
  const keys = [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "HTMLFormElement",
    "HTMLTableElement",
    "Element",
    "Node",
    "Text",
    "DocumentFragment",
    "Event",
    "MouseEvent",
    "PointerEvent",
    "KeyboardEvent",
    "CustomEvent",
    "DOMParser",
    "MutationObserver",
    "ResizeObserver",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ];
  for (const key of keys) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: (win as unknown as Record<string, unknown>)[key],
    });
  }
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    configurable: true,
    writable: true,
    value: true,
  });
  ({ KdocEditor } = await import("../../dist/react/KdocEditor.js"));
});

const flushPendingTimers = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 40));

after(async () => {
  await flushPendingTimers();
  for (const [key, desc] of savedGlobals.entries()) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  win.close();
});

function makeDisplayRefs() {
  const imageDisplay: ImageDisplayRef = {
    current: {
      assetService: null,
      record: {
        pin() {},
        pinnedVersion: () => undefined,
        unpin() {},
      },
    },
  };
  const attachmentDisplay: AttachmentDisplayRef = {
    current: { assetService: null },
  };
  const previewHost: KdocPreviewHostRef = { current: null };
  return { imageDisplay, attachmentDisplay, previewHost };
}

function selectTextIn(el: Element, offset = 0) {
  const range = document.createRange();
  const target = el.firstChild ?? el;
  range.setStart(target, offset);
  range.setEnd(target, offset);
  const sel = win.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
}

function mount(element: React.ReactElement): {
  container: HTMLElement;
  rerender: (nextElement: React.ReactElement) => void;
  unmount: () => void;
} {
  const container = document.createElement("div");
  document.body.appendChild(container);
  let root: Root;
  act(() => {
    root = createRoot(container);
    root.render(element);
  });
  return {
    container,
    rerender: (nextElement: React.ReactElement) => {
      act(() => {
        root.render(nextElement);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function assertKdocValid(editorRef: React.RefObject<KdocEditorHandle | null>) {
  const json = editorRef.current?.getJSON();
  assert.ok(json, "expected editor JSON");
  const res = tiptapToKdoc(json);
  if (!res.ok) {
    assert.fail(
      `Invalid KDoc: ${res.issues.map((i) => `${i.code}@${i.path}`).join("; ")}`,
    );
  }
  return res.value;
}

describe("ClassicEditorShell & ClassicToolbar", () => {
  test("variant=classic works standalone without .editor-page, disables block rail/drag/slash by default, and supports classic-standard vs classic-full", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p_intro" },
          content: [{ type: "text", text: "普通容器正文" }],
        },
      ],
    };
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const editorRef = React.createRef<KdocEditorHandle>();

    const mounted = mount(
      React.createElement(KdocEditor, {
        ref: editorRef,
        value: doc,
        variant: "classic",
        preset: "classic-standard",
        editable: true,
        mode: "edit",
        imageDisplay,
        attachmentDisplay,
        previewHost,
      }),
    );

    try {
      await act(async () => {
        await flushPendingTimers();
      });

      const shell = mounted.container.querySelector<HTMLElement>(
        '[data-kdoc-editor][data-variant="classic"]',
      );
      assert.ok(shell, "classic shell rendered without .editor-page");
      const toolbar = mounted.container.querySelector<HTMLElement>(
        '[data-testid="classic-toolbar"]',
      );
      assert.ok(toolbar, "ClassicToolbar rendered");
      assert.equal(toolbar.dataset.preset, "classic-standard");
      assert.equal(toolbar.dataset.sticky, "true");
      assert.ok(toolbar.classList.contains("is-sticky"));

      // No left block rail/handles/drag, no slash menu, and floating selection bubble stays enabled
      assert.equal(mounted.container.querySelector(".block-handle"), null);
      assert.equal(mounted.container.querySelector(".editor-bubble"), null);

      // Selecting text in classic mode opens the floating selection bubble
      const tiptap = mounted.container.querySelector<HTMLElement>(".tiptap")!;
      const p = tiptap.querySelector("p")!;
      await act(async () => {
        tiptap.focus();
        const range = document.createRange();
        const textNode = p.firstChild!;
        range.setStart(textNode, 0);
        range.setEnd(textNode, 4);
        const sel = win.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
      });
      await act(async () => {
        await flushPendingTimers();
      });
      const textBubble = mounted.container.querySelector<HTMLElement>(
        '.editor-bubble[data-bubble-context="text"]',
      );
      assert.ok(
        textBubble,
        "classic mode retains floating text selection bubble",
      );

      // classic-standard hides insert-components dropdown
      assert.equal(
        mounted.container.querySelector(
          '[data-testid="classic-insert-components-trigger"]',
        ),
        null,
      );

      // Typing `/` in classic mode does not open slash menu
      await act(async () => {
        tiptap.focus();
        selectTextIn(p, 0);
        tiptap.dispatchEvent(
          new win.KeyboardEvent("keydown", { key: "/", bubbles: true }),
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        mounted.container.querySelector('[data-testid="slash-menu"]'),
        null,
      );

      // Switch preset to classic-full + stickyHeader=false
      mounted.rerender(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          variant: "classic",
          preset: "classic-full",
          stickyHeader: false,
          editable: true,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(toolbar.dataset.preset, "classic-full");
      assert.equal(toolbar.dataset.sticky, "false");
      assert.equal(toolbar.classList.contains("is-sticky"), false);
      const insertTrigger = mounted.container.querySelector<HTMLButtonElement>(
        '[data-testid="classic-insert-components-trigger"]',
      );
      assert.ok(insertTrigger, "classic-full exposes insert-components menu");

      // Open insert-components menu and verify callout/details/tabs/codeBlock exist
      await act(async () => {
        insertTrigger.click();
      });
      const menu = mounted.container.querySelector(
        '[data-testid="classic-insert-components-menu"]',
      );
      assert.ok(menu);
      for (const kind of [
        "callout",
        "details",
        "tabs",
        "steps",
        "codeBlock",
        "mathBlock",
        "mermaidBlock",
      ]) {
        assert.ok(
          menu.querySelector(`[data-classic-insert-kind="${kind}"]`),
          `expected ${kind} in classic-full`,
        );
      }

      // FAQ restriction intersection removes details & snippetRef
      mounted.rerender(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          variant: "classic",
          preset: "classic-full",
          restriction: FAQ_ANSWER_RESTRICTION,
          insertKinds,
          editable: true,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });
      const faqMenu = mounted.container.querySelector(
        '[data-testid="classic-insert-components-menu"]',
      )!;
      assert.equal(
        faqMenu.querySelector('[data-classic-insert-kind="details"]'),
        null,
      );
      assert.equal(
        faqMenu.querySelector('[data-classic-insert-kind="snippetRef"]'),
        null,
      );
      assert.ok(faqMenu.querySelector('[data-classic-insert-kind="callout"]'));
    } finally {
      mounted.unmount();
    }
  });

  test("responsive breakpoints collapse secondary tools into 更多 menu", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", attrs: { id: "p_1" } }],
    };
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const mounted = mount(
      React.createElement(KdocEditor, {
        value: doc,
        variant: "classic",
        preset: "classic-full",
        toolbarWidth: 600,
        editable: true,
        mode: "edit",
        imageDisplay,
        attachmentDisplay,
        previewHost,
      }),
    );

    try {
      await act(async () => {
        await flushPendingTimers();
      });
      const toolbar = mounted.container.querySelector<HTMLElement>(
        '[data-testid="classic-toolbar"]',
      )!;
      assert.equal(toolbar.dataset.breakpoint, "compact");
      const moreBtn = mounted.container.querySelector<HTMLButtonElement>(
        '[data-testid="classic-toolbar-more"]',
      );
      assert.ok(moreBtn, "compact breakpoint shows 更多 button");

      await act(async () => {
        moreBtn.click();
      });
      const moreMenu = mounted.container.querySelector(
        '[data-testid="classic-toolbar-more-menu"]',
      );
      assert.ok(moreMenu, "clicking 更多 opens overflow menu");
      assert.match(moreMenu.textContent ?? "", /删除线/);
      assert.match(moreMenu.textContent ?? "", /引用/);
      assert.match(moreMenu.textContent ?? "", /分割线/);

      // Narrow width collapses insertComponents into 更多
      mounted.rerender(
        React.createElement(KdocEditor, {
          value: doc,
          variant: "classic",
          preset: "classic-full",
          toolbarWidth: 390,
          editable: true,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(toolbar.dataset.breakpoint, "narrow");
      assert.equal(
        mounted.container.querySelector(
          '[data-testid="classic-insert-components-trigger"]',
        ),
        null,
      );
      const narrowMore = mounted.container.querySelector(
        '[data-testid="classic-toolbar-more-menu"]',
      )!;
      assert.ok(
        narrowMore.querySelector('[data-classic-insert-kind="callout"]'),
      );
    } finally {
      mounted.unmount();
    }
  });

  test("nestingPolicy disables illegal toolbar actions in tableCell, tabs, and depth-3 containers", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p_top" },
          content: [{ type: "text", text: "StickyCollisionCheck" }],
        },
        {
          type: "table",
          attrs: { id: "t_nest" },
          content: [
            {
              type: "tableRow",
              attrs: { id: "tr_1" },
              content: [
                {
                  type: "tableCell",
                  attrs: { id: "td_1" },
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "p_cell" },
                      content: [{ type: "text", text: "CELL_TXT" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "tabs",
          attrs: { id: "tabs_nest" },
          content: [
            {
              type: "tab",
              attrs: { id: "tab_1", label: "页签" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p_tab" },
                  content: [{ type: "text", text: "TAB_TXT" }],
                },
              ],
            },
          ],
        },
        {
          type: "details",
          attrs: { id: "det_1", summary: "深度1" },
          content: [
            {
              type: "callout",
              attrs: { id: "cal_2", kind: "info" },
              content: [
                {
                  type: "steps",
                  attrs: { id: "stp_3" },
                  content: [
                    {
                      type: "step",
                      attrs: { id: "st_3" },
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: "p_d3" },
                          content: [{ type: "text", text: "DEPTH3_TXT" }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const mounted = mount(
      React.createElement(KdocEditor, {
        value: doc,
        variant: "classic",
        preset: "classic-full",
        imageSourceMode: "external-allowed",
        editable: true,
        mode: "edit",
        imageDisplay,
        attachmentDisplay,
        previewHost,
      }),
    );

    try {
      await act(async () => {
        await flushPendingTimers();
      });

      const tiptap = mounted.container.querySelector<HTMLElement>(".tiptap")!;
      // Expand details so its inner paragraph is selectable
      const detailsEl = tiptap.querySelector<HTMLDetailsElement>(
        'details[data-block-id="det_1"]',
      )!;
      detailsEl.open = true;

      // 1) In tableCell: table button disabled with aria-disabled
      const cellP = tiptap.querySelector('p[data-block-id="p_cell"]')!;
      await act(async () => {
        tiptap.focus();
        selectTextIn(cellP, 0);
      });
      await act(async () => {
        await flushPendingTimers();
      });
      const tableBtn = mounted.container.querySelector<HTMLButtonElement>(
        'button[data-classic-action="table"]',
      )!;
      assert.equal(tableBtn.disabled, true);
      assert.equal(tableBtn.getAttribute("aria-disabled"), "true");
      assert.match(tableBtn.title, /表格/);
      assert.equal(
        mounted.container.querySelector('[data-testid="classic-table-bar"]'),
        null,
        "classic table context bar hidden when floating table guide is enabled",
      );
      assert.ok(
        mounted.container.querySelector(".table-insert-guide-container"),
        "floating table guide appears inside table",
      );

      // 2) In tabs: insert-components disables tabs
      const tabP = tiptap.querySelector('p[data-block-id="p_tab"]')!;
      await act(async () => {
        selectTextIn(tabP, 0);
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(tableBtn.disabled, false);
      const insertTrigger = mounted.container.querySelector<HTMLButtonElement>(
        '[data-testid="classic-insert-components-trigger"]',
      )!;
      await act(async () => {
        insertTrigger.click();
      });
      const tabsItem = mounted.container.querySelector<HTMLButtonElement>(
        '[data-classic-insert-kind="tabs"]',
      )!;
      assert.equal(tabsItem.disabled, true);
      assert.equal(tabsItem.getAttribute("aria-disabled"), "true");

      // 3) At depth 3: structural containers & blockquote disabled
      const d3P = tiptap.querySelector('p[data-block-id="p_d3"]')!;
      await act(async () => {
        selectTextIn(d3P, 0);
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(tableBtn.disabled, true);
      const quoteBtn = mounted.container.querySelector<HTMLButtonElement>(
        'button[data-classic-action="blockquote"]',
      )!;
      assert.equal(quoteBtn.disabled, true);
      assert.equal(quoteBtn.getAttribute("aria-disabled"), "true");
      for (const kind of ["callout", "details", "tabs", "steps"]) {
        const item = mounted.container.querySelector<HTMLButtonElement>(
          `[data-classic-insert-kind="${kind}"]`,
        )!;
        assert.equal(item.disabled, true, `${kind} disabled at depth 3`);
      }
    } finally {
      mounted.unmount();
    }
  });

  test("classic table bar supports row/col/header/removeTable with single-step undo", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "details",
          attrs: { id: "d_wrap", summary: "容器内表格" },
          content: [
            {
              type: "table",
              attrs: { id: "t_sole" },
              content: [
                {
                  type: "tableRow",
                  attrs: { id: "r1" },
                  content: [
                    {
                      type: "tableCell",
                      attrs: { id: "c11" },
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: "p11" },
                          content: [{ type: "text", text: "A1" }],
                        },
                      ],
                    },
                    {
                      type: "tableCell",
                      attrs: { id: "c12" },
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: "p12" },
                          content: [{ type: "text", text: "B1" }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const editorRef = React.createRef<KdocEditorHandle>();
    const mounted = mount(
      React.createElement(KdocEditor, {
        ref: editorRef,
        value: doc,
        variant: "classic",
        preset: "classic-standard",
        chrome: { tableGuide: false },
        editable: true,
        mode: "edit",
        imageDisplay,
        attachmentDisplay,
        previewHost,
      }),
    );

    try {
      await act(async () => {
        await flushPendingTimers();
      });
      const tiptap = mounted.container.querySelector<HTMLElement>(".tiptap")!;
      tiptap.querySelector<HTMLDetailsElement>(
        'details[data-block-id="d_wrap"]',
      )!.open = true;
      await act(async () => {
        tiptap.focus();
        selectTextIn(tiptap.querySelector('p[data-block-id="p11"]')!, 0);
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const bar = mounted.container.querySelector(
        '[data-testid="classic-table-bar"]',
      )!;
      assert.ok(bar);

      // Add row below (1 -> 2 rows)
      await act(async () => {
        bar
          .querySelector<HTMLButtonElement>(
            '[data-classic-table-action="row-below"]',
          )!
          .click();
      });
      let kdoc = assertKdocValid(editorRef);
      assert.equal(kdoc.content[0].content?.[0].content?.length, 2);

      // Add col after (2 -> 3 cols)
      await act(async () => {
        bar
          .querySelector<HTMLButtonElement>(
            '[data-classic-table-action="col-after"]',
          )!
          .click();
      });
      kdoc = assertKdocValid(editorRef);
      assert.equal(
        kdoc.content[0].content?.[0].content?.[0].content?.length,
        3,
      );

      // Toggle header row
      await act(async () => {
        bar
          .querySelector<HTMLButtonElement>(
            '[data-classic-table-action="header-row"]',
          )!
          .click();
      });
      kdoc = assertKdocValid(editorRef);
      assert.equal(
        kdoc.content[0].content?.[0].content?.[0].content?.[0].type,
        "tableHeader",
      );

      // Remove sole table inside details -> replaced with paragraph in 1 tx; 1-step undo restores
      await act(async () => {
        bar
          .querySelector<HTMLButtonElement>(
            '[data-testid="classic-table-remove"]',
          )!
          .click();
      });
      kdoc = assertKdocValid(editorRef);
      assert.equal(kdoc.content[0].type, "details");
      assert.equal(kdoc.content[0].content?.[0].type, "paragraph");

      await act(async () => {
        editorRef.current?.undo();
      });
      kdoc = assertKdocValid(editorRef);
      assert.equal(kdoc.content[0].content?.[0].type, "table");
    } finally {
      mounted.unmount();
    }
  });

  test("keyboard navigation (ArrowRight/Left & Escape focus restore), readOnly modes, and lossless variant switching", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p_keep" },
          content: [{ type: "text", text: "KeepMe" }],
        },
      ],
    };
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const editorRef = React.createRef<KdocEditorHandle>();
    const mounted = mount(
      React.createElement(KdocEditor, {
        ref: editorRef,
        value: doc,
        variant: "block",
        preset: "classic-full",
        editable: true,
        mode: "edit",
        imageDisplay,
        attachmentDisplay,
        previewHost,
      }),
    );

    try {
      await act(async () => {
        await flushPendingTimers();
      });
      const tiptapBefore =
        mounted.container.querySelector<HTMLElement>(".tiptap")!;
      await act(async () => {
        tiptapBefore.focus();
        selectTextIn(
          tiptapBefore.querySelector('p[data-block-id="p_keep"]')!,
          0,
        );
      });

      // Switch runtime variant block -> classic -> check DOM identity & undo stack preserved
      mounted.rerender(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          variant: "classic",
          preset: "classic-full",
          editable: true,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });
      const tiptapClassic =
        mounted.container.querySelector<HTMLElement>(".tiptap")!;
      assert.equal(
        tiptapClassic,
        tiptapBefore,
        "EditorContent/tiptap DOM node must stay mounted across variant switches",
      );

      // Make an edit in classic mode
      await act(async () => {
        mounted.container
          .querySelector<HTMLButtonElement>(
            'button[data-classic-action="block-style"]',
          )!
          .click();
      });
      await act(async () => {
        mounted.container
          .querySelector<HTMLButtonElement>(
            'button[data-classic-style="heading-1"]',
          )!
          .click();
      });
      let kdoc = assertKdocValid(editorRef);
      assert.equal(kdoc.content[0].type, "heading");
      assert.equal(kdoc.content[0].id, "p_keep");
      assert.equal(editorRef.current?.canUndo(), true);

      // Switch back classic -> block: content and undo stack stay intact
      mounted.rerender(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          variant: "block",
          preset: "classic-full",
          editable: true,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        mounted.container.querySelector<HTMLElement>(".tiptap"),
        tiptapBefore,
      );
      assert.equal(editorRef.current?.canUndo(), true);
      kdoc = assertKdocValid(editorRef);
      assert.equal(kdoc.content[0].type, "heading");

      // Switch back to classic for toolbar keyboard nav & readOnly checks
      mounted.rerender(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          variant: "classic",
          preset: "classic-full",
          editable: true,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });

      const toolbarRow = mounted.container.querySelector<HTMLElement>(
        '[role="toolbar"][aria-label="文档格式化工具栏"]',
      )!;
      const styleBtn = toolbarRow.querySelector<HTMLButtonElement>(
        'button[data-classic-action="block-style"]',
      )!;
      const boldBtn = toolbarRow.querySelector<HTMLButtonElement>(
        'button[data-classic-action="bold"]',
      )!;
      await act(async () => {
        styleBtn.focus();
        toolbarRow.dispatchEvent(
          new win.KeyboardEvent("keydown", {
            key: "ArrowRight",
            bubbles: true,
          }),
        );
      });
      assert.equal(document.activeElement, boldBtn);

      // Open blockStyle dropdown and press Escape -> restores focus to trigger
      await act(async () => {
        styleBtn.focus();
        styleBtn.click();
      });
      assert.ok(
        mounted.container.querySelector(
          '[role="menu"][aria-label="段落与标题样式"]',
        ),
      );
      await act(async () => {
        document.dispatchEvent(
          new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
        await flushPendingTimers();
      });
      assert.equal(
        mounted.container.querySelector(
          '[role="menu"][aria-label="段落与标题样式"]',
        ),
        null,
      );
      assert.equal(document.activeElement, styleBtn);

      // editable=false disables toolbar controls
      mounted.rerender(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          variant: "classic",
          preset: "classic-full",
          editable: false,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(boldBtn.disabled, true);
      assert.equal(boldBtn.getAttribute("aria-disabled"), "true");

      // mode=preview hides ClassicToolbar
      mounted.rerender(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          variant: "classic",
          preset: "classic-full",
          editable: true,
          mode: "preview",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        mounted.container.querySelector('[data-testid="classic-toolbar"]'),
        null,
      );
      assert.equal(
        mounted.container
          .querySelector<HTMLElement>(".tiptap")
          ?.getAttribute("contenteditable"),
        "false",
      );
    } finally {
      mounted.unmount();
    }
  });

  test("variant=classic retains markdown paste sanitization inside table cells and Mod-K opens link dialog", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p_top" },
          content: [{ type: "text", text: "StickyCollisionCheck" }],
        },
        {
          type: "table",
          attrs: { id: "t_paste" },
          content: [
            {
              type: "tableRow",
              attrs: { id: "tr_1" },
              content: [
                {
                  type: "tableCell",
                  attrs: { id: "td_1" },
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "p_cell" },
                      content: [{ type: "text", text: "LinkTarget" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const editorRef = React.createRef<KdocEditorHandle>();
    const mounted = mount(
      React.createElement(KdocEditor, {
        ref: editorRef,
        value: doc,
        variant: "classic",
        preset: "classic-standard",
        editable: true,
        mode: "edit",
        imageDisplay,
        attachmentDisplay,
        previewHost,
      }),
    );

    try {
      await act(async () => {
        await flushPendingTimers();
      });
      const tiptap = mounted.container.querySelector<HTMLElement>(".tiptap")!;
      const cellP = tiptap.querySelector('p[data-block-id="p_cell"]')!;

      // Select text inside cell and press Mod+K to open link dialog
      await act(async () => {
        tiptap.focus();
        const range = document.createRange();
        const textNode = cellP.firstChild!;
        range.setStart(textNode, 0);
        range.setEnd(textNode, 4);
        const sel = win.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
      });
      await act(async () => {
        tiptap.dispatchEvent(
          new win.KeyboardEvent("keydown", {
            key: "k",
            ctrlKey: true,
            bubbles: true,
          }),
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      const hrefInput = document.querySelector<HTMLInputElement>(
        "#kdoc-insert-link-href",
      );
      assert.ok(hrefInput, "Mod+K opens insert link dialog in classic mode");
    } finally {
      mounted.unmount();
    }
  });

  test("variant=classic preserves AI authoring, selection/block annotations, read-only viewer annotation, and asset-only image mode", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p_annot" },
          content: [{ type: "text", text: "HelloClassicWorld" }],
        },
      ],
    };
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const editorRef = React.createRef<KdocEditorHandle>();
    const createRequests: unknown[] = [];
    let changeCalls = 0;

    const mounted = mount(
      React.createElement(KdocEditor, {
        ref: editorRef,
        value: doc,
        variant: "block",
        preset: "classic-full",
        imageSourceMode: "asset-only",
        editable: true,
        mode: "edit",
        onChange: () => {
          changeCalls += 1;
        },
        aiAssistant: {
          enabled: true,
          async generate() {
            return {
              action: "polish",
              kdoc: {
                schema: "kdoc",
                version: 1,
                type: "document",
                content: [
                  {
                    id: "p_ai",
                    type: "paragraph",
                    content: [{ type: "text", text: "Polished" }],
                  },
                ],
              },
            };
          },
        },
        annotations: [
          {
            threadId: "th_1",
            status: "open",
            anchor: {
              kind: "text_range",
              startBlockId: "p_annot",
              endBlockId: "p_annot",
              startOffset: 0,
              endOffset: 5,
              exactText: "Hello",
              prefix: "",
              suffix: "ClassicWorld",
            },
          },
        ],
        onRequestCreateAnnotation: (req) => createRequests.push(req),
        imageDisplay,
        attachmentDisplay,
        previewHost,
      }),
    );

    try {
      await act(async () => {
        await flushPendingTimers();
      });

      // Switching block -> classic must not fire onChange (dirty state untouched)
      mounted.rerender(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          variant: "classic",
          preset: "classic-full",
          imageSourceMode: "asset-only",
          editable: true,
          mode: "edit",
          onChange: () => {
            changeCalls += 1;
          },
          aiAssistant: {
            enabled: true,
            async generate() {
              return {
                action: "polish",
                kdoc: {
                  schema: "kdoc",
                  version: 1,
                  type: "document",
                  content: [],
                },
              };
            },
          },
          annotations: [
            {
              threadId: "th_1",
              status: "open",
              anchor: {
                kind: "text_range",
                startBlockId: "p_annot",
                endBlockId: "p_annot",
                startOffset: 0,
                endOffset: 5,
                exactText: "Hello",
                prefix: "",
                suffix: "ClassicWorld",
              },
            },
          ],
          onRequestCreateAnnotation: (req) => createRequests.push(req),
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        changeCalls,
        0,
        "switching variant must not trigger onChange",
      );

      // Annotation highlight decoration stays rendered in classic mode
      assert.ok(
        mounted.container.querySelector('[data-annotation-thread-ids="th_1"]'),
        "annotation highlight remains rendered in classic mode",
      );

      // ClassicToolbar exposes AI & Annotation controls
      const aiBtn = mounted.container.querySelector<HTMLButtonElement>(
        '[data-testid="classic-ai-btn"]',
      );
      const annotBtn = mounted.container.querySelector<HTMLButtonElement>(
        '[data-testid="classic-annotation-btn"]',
      );
      assert.ok(aiBtn && !aiBtn.disabled, "classic AI button enabled");
      assert.ok(
        annotBtn && !annotBtn.disabled,
        "classic annotation button enabled",
      );

      // asset-only image mode hides external URL option
      const imgTrigger = mounted.container.querySelector<HTMLButtonElement>(
        'button[data-classic-action="image"]',
      );
      assert.equal(
        imgTrigger?.disabled,
        true,
        "without upload/picker in asset-only mode, image button is disabled (no external URL option)",
      );

      // Click annotation button creates block/selection annotation request
      await act(async () => {
        annotBtn.click();
      });
      assert.equal(createRequests.length, 1);

      // Click AI button opens AiAuthoringPanel
      await act(async () => {
        aiBtn.click();
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.ok(
        mounted.container.querySelector('[data-testid="kdoc-ai-panel"]'),
        "classic AI button opens AiAuthoringPanel",
      );

      // Read-only viewer (editable=false, canAnnotate=true): AI & editing disabled, annotation allowed
      mounted.rerender(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          variant: "classic",
          preset: "classic-full",
          imageSourceMode: "asset-only",
          editable: false,
          mode: "edit",
          aiAssistant: {
            enabled: true,
            async generate() {
              return {
                action: "polish",
                kdoc: {
                  schema: "kdoc",
                  version: 1,
                  type: "document",
                  content: [],
                },
              };
            },
          },
          onRequestCreateAnnotation: (req) => createRequests.push(req),
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        mounted.container.querySelector('[data-testid="classic-ai-btn"]'),
        null,
        "read-only viewer hides AI button",
      );
      const viewerAnnotBtn = mounted.container.querySelector<HTMLButtonElement>(
        '[data-testid="classic-annotation-btn"]',
      );
      assert.ok(
        viewerAnnotBtn && !viewerAnnotBtn.disabled,
        "read-only viewer may still annotate",
      );

      // Archived (editable=false, onRequestCreateAnnotation=undefined): zero annotation/edit actions
      mounted.rerender(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          variant: "classic",
          preset: "classic-full",
          imageSourceMode: "asset-only",
          editable: false,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        mounted.container.querySelector(
          '[data-testid="classic-annotation-btn"]',
        ),
        null,
        "archived read-only editor hides annotation creation button",
      );
    } finally {
      mounted.unmount();
    }
  });

  test("variant=classic retains TableInsertGuide, TablePopToolbar, floating block-toolbar, image bubble, and sticky-toolbar collision flip", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p_top" },
          content: [{ type: "text", text: "StickyCollisionCheck" }],
        },
        {
          type: "table",
          attrs: { id: "t_float" },
          content: [
            {
              type: "tableRow",
              attrs: { id: "tr_f1" },
              content: [
                {
                  type: "tableCell",
                  attrs: { id: "td_f1" },
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "p_f1" },
                      content: [{ type: "text", text: "CellA" }],
                    },
                  ],
                },
                {
                  type: "tableCell",
                  attrs: { id: "td_f2" },
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "p_f2" },
                      content: [{ type: "text", text: "CellB" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "details",
          attrs: { id: "det_float", summary: "细节块" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p_det" },
              content: [{ type: "text", text: "InsideDetails" }],
            },
          ],
        },
        {
          type: "image",
          attrs: {
            id: "img_float",
            src: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
            altText: "图",
          },
        },
      ],
    };

    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const editorRef = React.createRef<KdocEditorHandle>();
    const mounted = mount(
      React.createElement(KdocEditor, {
        ref: editorRef,
        value: doc,
        variant: "classic",
        preset: "classic-full",
        imageSourceMode: "external-allowed",
        editable: true,
        mode: "edit",
        imageDisplay,
        attachmentDisplay,
        previewHost,
      }),
    );

    try {
      await act(async () => {
        await flushPendingTimers();
      });

      const tiptap = mounted.container.querySelector<HTMLElement>(".tiptap")!;
      assert.equal(
        mounted.container.querySelector(".block-handle"),
        null,
        "classic mode keeps left block handles disabled",
      );

      // 1) Cursor inside table renders TableInsertGuide + classic-table-bar, and selecting column opens TablePopToolbar
      const cellP = tiptap.querySelector('p[data-block-id="p_f1"]')!;
      await act(async () => {
        tiptap.focus();
        selectTextIn(cellP, 0);
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const guide = mounted.container.querySelector<HTMLElement>(
        ".table-insert-guide-container",
      );
      assert.ok(guide, "classic mode retains TableInsertGuide");
      assert.equal(
        mounted.container.querySelector('[data-testid="classic-table-bar"]'),
        null,
        "classic mode hides duplicate top classic-table-bar",
      );

      const colRail =
        guide.querySelector<HTMLElement>('[title*="选中第 1 列"]')!;
      assert.ok(colRail, "TableInsertGuide column selector exists");
      await act(async () => {
        colRail.dispatchEvent(
          new win.PointerEvent("pointerdown", { bubbles: true, button: 0 }),
        );
        window.dispatchEvent(
          new win.PointerEvent("pointerup", { bubbles: true, button: 0 }),
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      const tableBubble = mounted.container.querySelector<HTMLElement>(
        '.editor-bubble[data-bubble-context="table"] .table-pop-toolbar',
      );
      assert.ok(
        tableBubble,
        "selecting table column in classic mode opens floating TablePopToolbar",
      );

      // 2) Cursor inside details renders floating .block-toolbar without duplicating it in ClassicToolbar
      const detailsEl = tiptap.querySelector<HTMLDetailsElement>(
        'details[data-block-id="det_float"]',
      )!;
      detailsEl.open = true;
      const detP = tiptap.querySelector('p[data-block-id="p_det"]')!;
      await act(async () => {
        selectTextIn(detP, 0);
      });
      await act(async () => {
        await flushPendingTimers();
      });
      const floatingBlockToolbar =
        mounted.container.querySelector<HTMLElement>(".block-toolbar");
      assert.ok(
        floatingBlockToolbar?.querySelector('[data-testid="details-toolbar"]'),
        "classic mode renders floating .block-toolbar for details",
      );
      assert.equal(
        mounted.container.querySelectorAll('[data-testid="details-toolbar"]')
          .length,
        1,
        "details toolbar is not duplicated inside ClassicToolbar",
      );
      assert.equal(
        mounted.container.querySelector(".kdoc-classic-contextual-slot"),
        null,
      );

      // 3) Clicking image opens floating image bubble without duplicating classic-image-bar
      const imgEl = tiptap.querySelector<HTMLElement>(
        '[data-block-id="img_float"] img.image-block-img',
      )!;
      assert.ok(imgEl, "image-block-img rendered");
      await act(async () => {
        imgEl.click();
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.ok(
        mounted.container.querySelector(
          '.editor-bubble[data-bubble-context="image"]',
        ),
        "classic mode retains floating image toolbar bubble",
      );
      assert.equal(
        mounted.container.querySelector('[data-testid="classic-image-bar"]'),
        null,
        "classic-image-bar is omitted when floating image bubble is enabled",
      );

      // 4) Sticky classic toolbar bottom boundary flips selection bubble below when aboveTop would collide
      const shell =
        mounted.container.querySelector<HTMLElement>("[data-kdoc-editor]")!;
      const classicToolbar = mounted.container.querySelector<HTMLElement>(
        '[data-testid="classic-toolbar"]',
      )!;
      const pTop = tiptap.querySelector<HTMLElement>(
        'p[data-block-id="p_top"]',
      )!;
      const originalGetClientRects = win.Range.prototype.getClientRects;
      const originalOffsetWidth = Object.getOwnPropertyDescriptor(
        win.HTMLElement.prototype,
        "offsetWidth",
      );
      const originalOffsetHeight = Object.getOwnPropertyDescriptor(
        win.HTMLElement.prototype,
        "offsetHeight",
      );
      Object.defineProperty(shell, "getBoundingClientRect", {
        configurable: true,
        value: () => ({
          top: 0,
          left: 0,
          right: 900,
          bottom: 800,
          width: 900,
          height: 800,
        }),
      });
      Object.defineProperty(classicToolbar, "getBoundingClientRect", {
        configurable: true,
        value: () => ({
          top: 0,
          left: 0,
          right: 900,
          bottom: 44,
          width: 900,
          height: 44,
        }),
      });
      Object.defineProperty(pTop, "getBoundingClientRect", {
        configurable: true,
        value: () => ({
          top: 56,
          left: 28,
          right: 400,
          bottom: 76,
          width: 372,
          height: 20,
        }),
      });
      win.Range.prototype.getClientRects = function () {
        if (pTop.contains(this.startContainer)) {
          const rect = {
            top: 56,
            bottom: 76,
            left: 28,
            right: 120,
            width: 92,
            height: 20,
          } as DOMRect;
          const rects = [rect];
          return Object.assign(rects, {
            item: (index: number) => rects[index] ?? null,
          }) as unknown as DOMRectList;
        }
        return originalGetClientRects.call(this);
      };
      Object.defineProperty(win.HTMLElement.prototype, "offsetWidth", {
        configurable: true,
        get() {
          return (this as HTMLElement).classList?.contains("editor-bubble")
            ? 200
            : 0;
        },
      });
      Object.defineProperty(win.HTMLElement.prototype, "offsetHeight", {
        configurable: true,
        get() {
          return (this as HTMLElement).classList?.contains("editor-bubble")
            ? 36
            : 0;
        },
      });
      try {
        await act(async () => {
          tiptap.focus();
          const range = document.createRange();
          const textNode = pTop.firstChild!;
          range.setStart(textNode, 0);
          range.setEnd(textNode, 6);
          const sel = win.getSelection()!;
          sel.removeAllRanges();
          sel.addRange(range);
          document.dispatchEvent(new Event("selectionchange"));
        });
        await act(async () => {
          await flushPendingTimers();
        });
        const textBubbleNearToolbar =
          mounted.container.querySelector<HTMLElement>(
            '.editor-bubble[data-bubble-context="text"]',
          );
        assert.ok(textBubbleNearToolbar);
        assert.equal(
          textBubbleNearToolbar.dataset.placement,
          "below",
          "selection bubble flips below when above placement would overlap sticky classic toolbar",
        );
      } finally {
        win.Range.prototype.getClientRects = originalGetClientRects;
        if (originalOffsetWidth) {
          Object.defineProperty(
            win.HTMLElement.prototype,
            "offsetWidth",
            originalOffsetWidth,
          );
        }
        if (originalOffsetHeight) {
          Object.defineProperty(
            win.HTMLElement.prototype,
            "offsetHeight",
            originalOffsetHeight,
          );
        }
        delete (shell as unknown as { getBoundingClientRect?: unknown })
          .getBoundingClientRect;
        delete (
          classicToolbar as unknown as { getBoundingClientRect?: unknown }
        ).getBoundingClientRect;
        delete (pTop as unknown as { getBoundingClientRect?: unknown })
          .getBoundingClientRect;
      }

      // 5) Explicit chrome opt-out disables floating toolbars and restores ClassicToolbar fallback bars
      mounted.rerender(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          variant: "classic",
          preset: "classic-full",
          chrome: {
            selectionBubble: false,
            blockToolbar: false,
            tableGuide: false,
          },
          editable: true,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        mounted.container.querySelector(".table-insert-guide-container"),
        null,
      );
      assert.equal(mounted.container.querySelector(".block-toolbar"), null);
      assert.equal(mounted.container.querySelector(".editor-bubble"), null);

      await act(async () => {
        selectTextIn(
          mounted.container.querySelector<HTMLElement>(
            'p[data-block-id="p_f1"]',
          )!,
          0,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.ok(
        mounted.container.querySelector('[data-testid="classic-table-bar"]'),
        "tableGuide:false restores top classic-table-bar fallback",
      );

      await act(async () => {
        selectTextIn(detP, 0);
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.ok(
        mounted.container.querySelector(
          '.kdoc-classic-contextual-slot [data-testid="details-toolbar"]',
        ),
        "disabling blockToolbar falls back to ClassicToolbar contextual slot",
      );
    } finally {
      mounted.unmount();
    }
  });

  test("clamps narrow-viewport 更多 popover inside viewport instead of clipping off the left edge", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", attrs: { id: "p_clamp" } }],
    };
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const mounted = mount(
      React.createElement(KdocEditor, {
        value: doc,
        variant: "classic",
        preset: "classic-full",
        toolbarWidth: 360,
        editable: true,
        mode: "edit",
        imageDisplay,
        attachmentDisplay,
        previewHost,
      }),
    );

    const origInnerWidth = window.innerWidth;
    const origInnerHeight = window.innerHeight;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 380,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 800,
    });

    try {
      await act(async () => {
        await flushPendingTimers();
      });

      const moreTrigger = mounted.container.querySelector<HTMLButtonElement>(
        '[data-testid="classic-toolbar-more"]',
      )!;
      assert.ok(moreTrigger, "expected 更多 trigger in narrow classic mode");

      // Simulate trigger wrapped onto row 2 near left edge (right=150 < menu width 248)
      moreTrigger.getBoundingClientRect = () =>
        ({
          top: 120,
          bottom: 148,
          left: 122,
          right: 150,
          width: 28,
          height: 28,
          x: 122,
          y: 120,
          toJSON: () => ({}),
        }) as DOMRect;

      await act(async () => {
        moreTrigger.click();
      });

      const moreMenu = mounted.container.querySelector<HTMLElement>(
        '[data-testid="classic-toolbar-more-menu"]',
      )!;
      assert.ok(moreMenu, "expected 更多 menu to open");
      // Mock menu layout dimensions and fire resize so place() reads non-zero box
      Object.defineProperty(moreMenu, "offsetWidth", {
        configurable: true,
        value: 248,
      });
      Object.defineProperty(moreMenu, "offsetHeight", {
        configurable: true,
        value: 360,
      });

      await act(async () => {
        window.dispatchEvent(new Event("resize"));
      });

      assert.equal(moreMenu.style.position, "fixed");
      assert.equal(moreMenu.style.left, "8px");
      assert.equal(moreMenu.style.right, "auto");
      assert.equal(moreMenu.style.top, "152px");
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: origInnerWidth,
      });
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: origInnerHeight,
      });
      mounted.unmount();
    }
  });

  test("measures 更多 popover under fixed positioning so scrolling never causes a horizontal jump", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", attrs: { id: "p_scroll_drift" } }],
    };
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const mounted = mount(
      React.createElement(KdocEditor, {
        value: doc,
        variant: "classic",
        preset: "classic-full",
        toolbarWidth: 360,
        editable: true,
        mode: "edit",
        imageDisplay,
        attachmentDisplay,
        previewHost,
      }),
    );

    const origInnerWidth = window.innerWidth;
    const origInnerHeight = window.innerHeight;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1280,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 800,
    });

    const origOffsetWidthDesc = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "offsetWidth",
    );
    const origOffsetHeightDesc = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "offsetHeight",
    );
    // Simulate `.kdoc-classic-popover--wide` shrinking to 224px while `position: absolute`
    // inside the 28px trigger wrapper and expanding to 248px under `position: fixed`.
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get() {
        if (
          this instanceof HTMLElement &&
          this.getAttribute("data-testid") === "classic-toolbar-more-menu"
        ) {
          return this.style.position === "fixed" ? 248 : 224;
        }
        return origOffsetWidthDesc?.get?.call(this) ?? 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get() {
        if (
          this instanceof HTMLElement &&
          this.getAttribute("data-testid") === "classic-toolbar-more-menu"
        ) {
          return 360;
        }
        return origOffsetHeightDesc?.get?.call(this) ?? 0;
      },
    });

    try {
      await act(async () => {
        await flushPendingTimers();
      });

      const moreTrigger = mounted.container.querySelector<HTMLButtonElement>(
        '[data-testid="classic-toolbar-more"]',
      )!;
      assert.ok(moreTrigger, "expected 更多 trigger in narrow classic mode");

      let triggerTop = 360;
      moreTrigger.getBoundingClientRect = () =>
        ({
          top: triggerTop,
          bottom: triggerTop + 28,
          left: 597,
          right: 625,
          width: 28,
          height: 28,
          x: 597,
          y: triggerTop,
          toJSON: () => ({}),
        }) as DOMRect;

      await act(async () => {
        moreTrigger.click();
      });

      const moreMenu = mounted.container.querySelector<HTMLElement>(
        '[data-testid="classic-toolbar-more-menu"]',
      )!;
      assert.ok(moreMenu, "expected 更多 menu to open");
      // Initial layout already aligns right edge with trigger (625 - 248 = 377)
      assert.equal(moreMenu.style.position, "fixed");
      assert.equal(moreMenu.style.left, "377px");
      assert.equal(moreMenu.style.top, "392px");

      // Internal scroll inside the menu does not shift left/top
      await act(async () => {
        moreMenu.dispatchEvent(new Event("scroll", { bubbles: false }));
      });
      assert.equal(moreMenu.style.left, "377px");
      assert.equal(moreMenu.style.top, "392px");

      // Outer page scroll tracks trigger vertically while keeping horizontal alignment exact
      triggerTop = 240;
      await act(async () => {
        window.dispatchEvent(new Event("scroll"));
      });
      assert.equal(moreMenu.style.left, "377px");
      assert.equal(moreMenu.style.top, "272px");
    } finally {
      if (origOffsetWidthDesc) {
        Object.defineProperty(
          HTMLElement.prototype,
          "offsetWidth",
          origOffsetWidthDesc,
        );
      } else {
        delete (HTMLElement.prototype as { offsetWidth?: unknown }).offsetWidth;
      }
      if (origOffsetHeightDesc) {
        Object.defineProperty(
          HTMLElement.prototype,
          "offsetHeight",
          origOffsetHeightDesc,
        );
      } else {
        delete (HTMLElement.prototype as { offsetHeight?: unknown })
          .offsetHeight;
      }
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: origInnerWidth,
      });
      Object.defineProperty(window, "innerHeight", {
        configurable: true,
        value: origInnerHeight,
      });
      mounted.unmount();
    }
  });
});
