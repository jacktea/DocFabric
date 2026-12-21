import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { Editor } from "@tiptap/core";
import { undo } from "@tiptap/pm/history";
import { TextSelection } from "@tiptap/pm/state";
import {
  createEditorExtensions,
  createImageDisplayRef,
  dispatchHostShortcutOnce,
  isRegisteredShortcutIgnored,
  matchIgnoredShortcut,
  normalizeShortcutDescriptor,
  replaceKdocDocumentInEditor,
  resolveImageNodeDisplay,
} from "../../dist/core/index.js";

let win: Window;
const hostIsMac = /Mac|iP(ad|hone|od)/i.test(
  globalThis.navigator?.platform || "",
);

before(() => {
  win = new Window({ url: "http://localhost:5173/" });
  for (const key of [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "Element",
    "Node",
    "Text",
    "DocumentFragment",
    "Event",
    "KeyboardEvent",
    "MouseEvent",
    "MutationObserver",
    "getComputedStyle",
    "DOMParser",
    "Range",
    "Selection",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ] as const) {
    const val =
      key === "window" ? win : (win as unknown as Record<string, unknown>)[key];
    if (val !== undefined) {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value:
          typeof val === "function" && !/^[A-Z]/.test(key)
            ? val.bind(win)
            : val,
      });
    }
  }
});

after(() => {
  win.document.body.innerHTML = "";
});

function docWithParagraphs(paragraphs: Array<{ id: string; text: string }>) {
  return {
    schema: "kdoc" as const,
    version: 1 as const,
    type: "document" as const,
    content: paragraphs.map((p) => ({
      type: "paragraph" as const,
      id: p.id,
      content: [{ type: "text" as const, text: p.text }],
    })),
  };
}

test("shortcut parsing, strict matching, and event deduplication", () => {
  const modK = normalizeShortcutDescriptor("Mod-k");
  assert.deepEqual(modK, {
    mod: true,
    meta: false,
    ctrl: false,
    alt: false,
    shift: false,
    key: "k",
  });

  const cmdKEvent = new win.KeyboardEvent("keydown", {
    key: "k",
    metaKey: true,
  }) as unknown as KeyboardEvent;
  const ctrlKEvent = new win.KeyboardEvent("keydown", {
    key: "K",
    ctrlKey: true,
  }) as unknown as KeyboardEvent;
  const shiftKEvent = new win.KeyboardEvent("keydown", {
    key: "k",
    metaKey: true,
    shiftKey: true,
  }) as unknown as KeyboardEvent;

  assert.equal(matchIgnoredShortcut(cmdKEvent, ["Mod-k"]), "Mod-k");
  assert.equal(matchIgnoredShortcut(ctrlKEvent, ["Mod-k"]), "Mod-k");
  assert.equal(matchIgnoredShortcut(shiftKEvent, ["Mod-k"]), null);
  assert.equal(
    matchIgnoredShortcut(shiftKEvent, ["Mod+Shift+K"]),
    "Mod+Shift+K",
  );

  assert.equal(isRegisteredShortcutIgnored("Mod-b", ["Mod+B"]), true);
  assert.equal(isRegisteredShortcutIgnored("Mod-Alt-1", ["Mod-Alt-1"]), true);
  assert.equal(isRegisteredShortcutIgnored("Mod-i", ["Mod-b"]), false);

  const calls: string[] = [];
  const handler = (shortcut: string) => {
    calls.push(shortcut);
  };
  dispatchHostShortcutOnce("Mod-k", cmdKEvent, handler);
  dispatchHostShortcutOnce("Mod-k", cmdKEvent, handler);
  assert.deepEqual(calls, ["Mod-k"]);
});

test("replaceKdocDocumentInEditor supports addToHistory undo, emitUpdate: false, and preserveSelection (blockId, offset, scrollTop)", () => {
  const mount = win.document.createElement("div");
  const scrollContainer = win.document.createElement("div");
  scrollContainer.scrollTop = 240;
  scrollContainer.appendChild(mount);
  win.document.body.appendChild(scrollContainer);

  let updateCalls = 0;
  let suppress = false;
  const ignoredRef = { current: ["Mod-b"] as readonly string[] | undefined };

  const editor = new Editor({
    element: mount,
    extensions: createEditorExtensions({ ignoredShortcutsRef: ignoredRef }),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "b1" },
          content: [{ type: "text", text: "First block" }],
        },
        {
          type: "paragraph",
          attrs: { id: "b2" },
          content: [{ type: "text", text: "Hello world!" }],
        },
      ],
    },
    onUpdate: ({ transaction }) => {
      if (!transaction.docChanged || suppress) return;
      updateCalls += 1;
    },
  });

  try {
    // Move selection inside block b2 at text offset 6 ("Hello |world!")
    let b2Start = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.attrs?.id === "b2") b2Start = pos + 1;
    });
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, b2Start + 6),
      ),
    );
    scrollContainer.scrollTop = 240;

    // 1. Hot-reload replacement with emitUpdate: false, preserveSelection: true, addToHistory: true
    const nextDoc = docWithParagraphs([
      { id: "b_new_top", text: "Inserted banner" },
      { id: "b1", text: "First block updated" },
      { id: "b2", text: "Hello universe!" },
    ]);
    const ok = replaceKdocDocumentInEditor(
      editor,
      nextDoc,
      {
        preserveSelection: true,
        addToHistory: true,
        emitUpdate: false,
      },
      {
        withSuppressedUpdate: (nextSuppress, run) => {
          suppress = nextSuppress;
          try {
            run();
          } finally {
            suppress = false;
          }
        },
        getScrollContainer: () => scrollContainer as unknown as HTMLElement,
      },
    );
    assert.equal(ok, true);
    assert.equal(updateCalls, 0, "emitUpdate: false must suppress onUpdate");
    assert.equal(scrollContainer.scrollTop, 240, "scrollTop must be preserved");

    // Verify cursor stayed in block b2 at offset 6 ("Hello |universe!")
    const { $from } = editor.state.selection;
    assert.equal($from.parent.attrs.id, "b2");
    assert.equal($from.parentOffset, 6);

    // 2. Undo reverts the entire replacement cleanly in one step
    const undone = undo(editor.state, editor.view.dispatch);
    assert.equal(undone, true, "addToHistory: true must allow Cmd+Z undo");
    const idsAfterUndo: string[] = [];
    editor.state.doc.forEach((n) => {
      if (typeof n.attrs?.id === "string") idsAfterUndo.push(n.attrs.id);
    });
    assert.deepEqual(idsAfterUndo, ["b1", "b2"]);
    assert.equal(editor.state.doc.child(1).textContent, "Hello world!");
    assert.equal(updateCalls, 1, "undo must emit update when unsuppressed");

    // 3. Emit update true triggers update callback
    const doc3 = docWithParagraphs([{ id: "b1", text: "Third state" }]);
    replaceKdocDocumentInEditor(editor, doc3, {
      addToHistory: false,
      emitUpdate: true,
    });
    assert.equal(updateCalls, 2);

    // 4. Ignored shortcut Mod-b does not handle keydown or toggle bold mark
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, 1, 6),
      ),
    );
    const modBEvent = new win.KeyboardEvent("keydown", {
      key: "b",
      metaKey: hostIsMac,
      ctrlKey: !hostIsMac,
      bubbles: true,
      cancelable: true,
    }) as unknown as KeyboardEvent;
    const handledWhenIgnored = editor.view.someProp("handleKeyDown", (f) =>
      f(editor.view, modBEvent),
    );
    assert.equal(Boolean(handledWhenIgnored), false);
    assert.equal(editor.isActive("bold"), false);

    // Removing Mod-b from ignoredShortcuts restores built-in bold shortcut
    ignoredRef.current = [];
    const handledWhenActive = editor.view.someProp("handleKeyDown", (f) =>
      f(editor.view, modBEvent),
    );
    assert.equal(Boolean(handledWhenActive), true);
    assert.equal(editor.isActive("bold"), true);
  } finally {
    editor.destroy();
    scrollContainer.remove();
  }
});

test("resolveImageNodeDisplay enforces allowLoopbackHttp and allowedImageSchemes while blocking dangerous schemes", async () => {
  const imageDisplay = createImageDisplayRef(undefined, {
    imageSourceMode: "external-allowed",
    allowLoopbackHttp: true,
    allowedImageSchemes: ["mygo"],
  });

  const loopback = await resolveImageNodeDisplay(
    imageDisplay.current,
    { src: "http://127.0.0.1:4567/local.png" },
    "img1",
  );
  assert.equal(loopback.kind, "image");
  assert.equal(
    loopback.kind === "image" ? loopback.url : null,
    "http://127.0.0.1:4567/local.png",
  );

  const custom = await resolveImageNodeDisplay(
    imageDisplay.current,
    { src: "mygo://asset/abc.png" },
    "img2",
  );
  assert.equal(custom.kind, "image");
  assert.equal(
    custom.kind === "image" ? custom.url : null,
    "mygo://asset/abc.png",
  );

  const remoteHttp = await resolveImageNodeDisplay(
    imageDisplay.current,
    { src: "http://example.com/pic.png" },
    "img3",
  );
  assert.equal(remoteHttp.kind, "placeholder");
  assert.equal(remoteHttp.reason, "denied");

  const jsUrl = await resolveImageNodeDisplay(
    imageDisplay.current,
    { src: "javascript:alert(1)" },
    "img4",
  );
  assert.equal(jsUrl.kind, "placeholder");
  assert.equal(jsUrl.reason, "denied");

  const fileUrl = await resolveImageNodeDisplay(
    imageDisplay.current,
    { src: "file:///etc/passwd" },
    "img5",
  );
  assert.equal(fileUrl.kind, "placeholder");
  assert.equal(fileUrl.reason, "denied");
});
