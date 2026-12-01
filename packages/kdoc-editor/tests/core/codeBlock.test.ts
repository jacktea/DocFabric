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

test("CodeBlockNodeView supports arbitrary language input, icon-only wrap/copy buttons, and KDoc round-trip", async () => {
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
    const langInput = figure.querySelector(
      ".kdoc-code-lang-input",
    ) as HTMLInputElement;
    const wrapBtn = figure.querySelector(
      "[data-wrap-code]",
    ) as HTMLButtonElement;
    const copyBtn = figure.querySelector(
      "[data-copy-code]",
    ) as HTMLButtonElement;

    assert.equal(langInput.value, "rust");
    assert.equal(wrapBtn.textContent?.trim(), "", "wrap button is icon-only");
    assert.equal(copyBtn.textContent?.trim(), "", "copy button is icon-only");
    assert.ok(wrapBtn.querySelector("svg"));
    assert.ok(copyBtn.querySelector("svg"));
    assert.equal(figure.getAttribute("data-wrap"), null);

    // Toggle auto-wrap via icon button
    wrapBtn.click();
    assert.equal(view.state.doc.firstChild?.attrs.wrap, true);
    assert.equal(figure.getAttribute("data-wrap"), "true");
    assert.equal(wrapBtn.getAttribute("aria-pressed"), "true");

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

    // KDoc export preserves wrap: true & arbitrary language
    const kdocInput = toKdocInput(view.state.doc.toJSON());
    const converted = tiptapToKdoc(kdocInput);
    assert.equal(converted.ok, true);
    if (converted.ok) {
      assert.deepEqual(converted.value.content[0].attrs, {
        language: "my-custom-dsl",
        wrap: true,
      });
      const back = kdocToTiptap(converted.value);
      assert.equal(back.ok, true);
    }

    // Default wrap: false is stripped at save boundary so legacy docs stay unchanged
    wrapBtn.click();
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
