import { test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  CodeBlockNodeView,
  codeHighlightPlugin,
  createEditorExtensions,
  sanitizeCodeLanguageInput,
  toKdocInput,
} from "../../src/core/index.ts";

function withDom(run: () => void | Promise<void>) {
  const win = new Window({ url: "https://example.test/" });
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    Node: globalThis.Node,
    HTMLElement: globalThis.HTMLElement,
    HTMLInputElement: globalThis.HTMLInputElement,
    HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
    HTMLButtonElement: globalThis.HTMLButtonElement,
    DOMParser: globalThis.DOMParser,
    CustomEvent: globalThis.CustomEvent,
    Event: globalThis.Event,
    KeyboardEvent: globalThis.KeyboardEvent,
    MouseEvent: globalThis.MouseEvent,
    PointerEvent: globalThis.PointerEvent,
  };
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    Node: win.Node,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    HTMLButtonElement: win.HTMLButtonElement,
    DOMParser: win.DOMParser,
    CustomEvent: win.CustomEvent,
    Event: win.Event,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.PointerEvent,
  });
  return Promise.resolve(run()).finally(() => {
    Object.assign(globalThis, prev);
  });
}

test("codeHighlightPlugin applies tok-* inline decorations for supported languages and falls back for unknown languages", () => {
  withDom(() => {
    const schema = getSchema(createEditorExtensions());
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "codeBlock",
          attrs: { id: "cb-ts", language: "typescript" },
          content: [{ type: "text", text: "const x = 1;" }],
        },
        {
          type: "codeBlock",
          attrs: { id: "cb-unknown", language: "my-unknown-lang" },
          content: [{ type: "text", text: "const x = 1;" }],
        },
      ],
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = new EditorView(host, {
      state: EditorState.create({
        doc,
        plugins: [codeHighlightPlugin()],
      }),
      nodeViews: {
        codeBlock: (node, v, getPos) =>
          new CodeBlockNodeView({
            node,
            view: v,
            getPos: () => (typeof getPos === "function" ? getPos() : undefined),
          }),
      },
    });

    const figures = host.querySelectorAll("figure.kdoc-code");
    assert.equal(figures.length, 2);

    const tsCode = figures[0].querySelector(".kdoc-code-text");
    assert.ok(tsCode?.querySelector(".tok-kw"), "typescript emits tok-kw");
    assert.ok(tsCode?.querySelector(".tok-num"), "typescript emits tok-num");

    const unknownCode = figures[1].querySelector(".kdoc-code-text");
    assert.equal(
      unknownCode?.querySelectorAll("[class^='tok-']").length,
      0,
      "unknown language falls back to plain text without tok-* spans",
    );

    view.destroy();
  });
});

test("CodeBlockNodeView supports collapse, editable title, right-side language dropdown, height resize, wrap/copy controls, and KDoc round-trip", async () => {
  await withDom(async () => {
    const schema = getSchema(createEditorExtensions());
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "codeBlock",
          attrs: { id: "cb-1", language: "rust", wrap: false },
          content: [{ type: "text", text: "fn main() {}" }],
        },
      ],
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = new EditorView(host, {
      state: EditorState.create({ doc }),
      nodeViews: {
        codeBlock: (node, v, getPos) =>
          new CodeBlockNodeView({
            node,
            view: v,
            getPos: () => (typeof getPos === "function" ? getPos() : undefined),
          }),
      },
    });

    const figure = host.querySelector("figure.kdoc-code") as HTMLElement;
    const barLeft = figure.querySelector(".kdoc-code-bar-left") as HTMLElement;
    const actions = figure.querySelector(".kdoc-code-actions") as HTMLElement;
    const collapseBtn = figure.querySelector(
      "[data-collapse-code]",
    ) as HTMLButtonElement;
    const titleInput = figure.querySelector(
      "[data-code-title-input]",
    ) as HTMLInputElement;
    const langInput = figure.querySelector(
      ".kdoc-code-lang-input",
    ) as HTMLInputElement;
    const wrapBtn = figure.querySelector(
      "[data-wrap-code]",
    ) as HTMLButtonElement;
    const copyBtn = figure.querySelector(
      "[data-copy-code]",
    ) as HTMLButtonElement;
    const scrollEl = figure.querySelector(".kdoc-code-scroll") as HTMLElement;
    const resizeHandle = figure.querySelector(
      "[data-resize-code]",
    ) as HTMLElement;

    // Layout: collapse + title on the left, language dropdown + wrap + copy on the right
    assert.ok(barLeft.contains(collapseBtn));
    assert.ok(barLeft.contains(titleInput));
    assert.ok(actions.contains(langInput));
    assert.ok(actions.contains(wrapBtn));
    assert.ok(actions.contains(copyBtn));

    assert.equal(langInput.value, "rust");
    assert.equal(wrapBtn.textContent?.trim(), "", "wrap button is icon-only");
    assert.equal(copyBtn.textContent?.trim(), "", "copy button is icon-only");
    assert.ok(wrapBtn.querySelector("svg"));
    assert.ok(copyBtn.querySelector("svg"));
    assert.equal(figure.getAttribute("data-wrap"), null);
    assert.equal(figure.getAttribute("data-collapsed"), null);
    assert.equal(collapseBtn.getAttribute("aria-expanded"), "true");

    // Edit title on top-left and commit with Enter
    titleInput.focus();
    titleInput.value = "需求测试";
    titleInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    titleInput.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    assert.equal(view.state.doc.firstChild?.attrs.title, "需求测试");
    assert.equal(figure.getAttribute("data-title"), "需求测试");

    // Toggle auto-wrap button
    wrapBtn.click();
    assert.equal(view.state.doc.firstChild?.attrs.wrap, true);
    assert.equal(figure.getAttribute("data-wrap"), "true");
    assert.equal(wrapBtn.getAttribute("aria-pressed"), "true");
    assert.equal(wrapBtn.getAttribute("aria-label"), "取消自动换行");

    // Resize height via pointer drag (tracks scrollContainer scroll & reserves shrink slack)
    const scrollContainer = document.createElement("div");
    scrollContainer.style.overflowY = "auto";
    scrollContainer.scrollTop = 100;
    document.body.appendChild(scrollContainer);
    scrollContainer.appendChild(host);
    scrollEl.getBoundingClientRect = () =>
      ({
        height: 200,
        top: 50,
        left: 0,
        right: 400,
        bottom: 250,
        width: 400,
        x: 0,
        y: 50,
        toJSON: () => ({}),
      }) as DOMRect;
    resizeHandle.dispatchEvent(
      new window.PointerEvent("pointerdown", {
        button: 0,
        pointerId: 1,
        clientY: 250,
        bubbles: true,
        cancelable: true,
      }),
    );
    // Shrink by 60px -> reserves 60px margin-bottom slack so scrollTop does not clamp
    window.dispatchEvent(
      new window.PointerEvent("pointermove", {
        pointerId: 1,
        clientY: 190,
        bubbles: true,
      }),
    );
    assert.equal(scrollEl.style.height, "140px");
    assert.equal(figure.style.marginBottom, "60px");
    // Scroll down 40px while dragging at same clientY -> height grows +40px (tracks cursor in doc space)
    scrollContainer.scrollTop = 140;
    scrollContainer.dispatchEvent(
      new window.Event("scroll", { bubbles: false }),
    );
    assert.equal(scrollEl.style.height, "180px");
    assert.equal(figure.style.marginBottom, "20px");
    window.dispatchEvent(
      new window.PointerEvent("pointerup", { pointerId: 1, bubbles: true }),
    );
    assert.equal(view.state.doc.firstChild?.attrs.height, 180);
    assert.equal(figure.style.marginBottom, "");
    document.body.appendChild(host);
    scrollContainer.remove();

    // Resize height via keyboard ArrowDown
    scrollEl.getBoundingClientRect = () =>
      ({
        height: 180,
        top: 0,
        left: 0,
        right: 400,
        bottom: 180,
        width: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    resizeHandle.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    assert.equal(view.state.doc.firstChild?.attrs.height, 204);
    assert.equal(figure.getAttribute("data-height"), "204");
    assert.equal(scrollEl.style.height, "204px");

    // Toggle collapse button (hides resize handle & sets data-collapsed)
    collapseBtn.click();
    assert.equal(view.state.doc.firstChild?.attrs.collapsed, true);
    assert.equal(figure.getAttribute("data-collapsed"), "true");
    assert.equal(collapseBtn.getAttribute("aria-expanded"), "false");
    assert.equal(resizeHandle.hidden, true);

    // Double-click resize handle resets height to auto
    collapseBtn.click();
    assert.equal(resizeHandle.hidden, false);
    resizeHandle.dispatchEvent(
      new window.MouseEvent("dblclick", { bubbles: true, cancelable: true }),
    );
    assert.equal(view.state.doc.firstChild?.attrs.height, undefined);
    assert.equal(figure.getAttribute("data-height"), null);
    assert.equal(scrollEl.style.height, "");

    // Clicking an option in the dropdown selects it cleanly (even after filtering & blur)
    langInput.focus();
    langInput.value = "py";
    langInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    const pyOption = Array.from(
      figure.querySelectorAll<HTMLButtonElement>(".kdoc-code-lang-option"),
    ).find((opt) => opt.textContent?.includes("Python"));
    assert.ok(pyOption, "expected Python option in dropdown");
    pyOption.dispatchEvent(
      new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
    );
    pyOption.click();
    await new Promise((resolve) => setTimeout(resolve, 160));
    assert.equal(view.state.doc.firstChild?.attrs.language, "python");
    assert.equal(langInput.value, "python");

    // Enter arbitrary custom language name via input + Enter
    langInput.focus();
    langInput.value = "my-custom-dsl";
    langInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    langInput.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    assert.equal(view.state.doc.firstChild?.attrs.language, "my-custom-dsl");
    assert.equal(figure.getAttribute("data-language"), "my-custom-dsl");

    // Re-set height & collapse to verify full KDoc round-trip
    resizeHandle.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    collapseBtn.click();
    const kdocInput = toKdocInput(view.state.doc.toJSON());
    const converted = tiptapToKdoc(kdocInput);
    assert.equal(converted.ok, true);
    if (converted.ok) {
      assert.deepEqual(converted.value.content[0].attrs, {
        language: "my-custom-dsl",
        wrap: true,
        title: "需求测试",
        collapsed: true,
        height: 204,
      });
      const back = kdocToTiptap(converted.value);
      assert.equal(back.ok, true);
    }

    // Default wrap: false, collapsed: false, empty title, unset height are stripped at save boundary
    wrapBtn.click();
    collapseBtn.click();
    titleInput.focus();
    titleInput.value = "   ";
    titleInput.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    resizeHandle.dispatchEvent(
      new window.MouseEvent("dblclick", { bubbles: true, cancelable: true }),
    );
    const unwrappedKdoc = tiptapToKdoc(toKdocInput(view.state.doc.toJSON()));
    assert.equal(unwrappedKdoc.ok, true);
    if (unwrappedKdoc.ok) {
      assert.deepEqual(unwrappedKdoc.value.content[0].attrs, {
        language: "my-custom-dsl",
      });
    }

    view.destroy();
  });
});

test("sanitizeCodeLanguageInput handles plain text aliases, C#, C++, and arbitrary names", () => {
  assert.equal(sanitizeCodeLanguageInput("  "), undefined);
  assert.equal(sanitizeCodeLanguageInput("text"), undefined);
  assert.equal(sanitizeCodeLanguageInput("纯文本"), undefined);
  assert.equal(sanitizeCodeLanguageInput("c#"), "c#");
  assert.equal(sanitizeCodeLanguageInput("c++"), "c++");
  assert.equal(sanitizeCodeLanguageInput("my custom dsl"), "my-custom-dsl");
});
