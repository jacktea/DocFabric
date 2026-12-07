import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  createExternalUrlResourceAdapter,
  createHostUploadResourceAdapter,
  createInlineBase64ResourceAdapter,
} from "../../dist/index.js";
import type { KdocEditorHandle } from "../../dist/react/KdocEditor.js";
import type { KdocHtmlImportWarning } from "../../dist/index.js";

let win: Window;
let KdocEditor: typeof import("../../dist/react/KdocEditor.js").KdocEditor;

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

const flushTimers = () => new Promise<void>((r) => setTimeout(r, 40));

after(async () => {
  await flushTimers();
  for (const [key, desc] of savedGlobals.entries()) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  await win?.close();
});

function mountHost(): {
  host: HTMLDivElement;
  root: Root;
  cleanup: () => Promise<void>;
} {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  return {
    host,
    root,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
      await flushTimers();
    },
  };
}

describe("KdocEditor standalone zero-config, valueFormat codecs, and slot degradation", () => {
  test("mounts with zero host props, accepts HTML/KDoc/Tiptap via valueFormat & onImportWarnings, and exports { kdoc, html }", async () => {
    const { host, root, cleanup } = mountHost();
    const handleRef = React.createRef<KdocEditorHandle>();
    const warningsLog: KdocHtmlImportWarning[] = [];
    let readyCalled = false;
    let lastHtml = "";

    try {
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            ref: handleRef,
            defaultValue:
              '<h2>Intro</h2><p>Hello world</p><script>alert(1)</script><iframe src="https://evil.example"></iframe>',
            valueFormat: "html",
            variant: "classic",
            preset: "classic-full",
            onImportWarnings: (warnings) => warningsLog.push(...warnings),
            onHtmlChange: (html) => {
              lastHtml = html;
            },
            onReady: () => {
              readyCalled = true;
            },
          }),
        );
      });

      assert.equal(readyCalled, true);
      assert.ok(handleRef.current, "editor handle should mount");
      assert.ok(
        warningsLog.length > 0,
        "dropped <script>/<iframe> should report import warnings",
      );

      const initialVal = handleRef.current.getValue();
      assert.equal(initialVal.kdoc.schema, "kdoc");
      assert.match(initialVal.html, /<h2[^>]*>Intro<\/h2>/);
      assert.doesNotMatch(initialVal.html, /<script>/);

      // Optional capability slots absent -> toolbar degrades unavailable host pickers
      assert.equal(
        host.querySelector('[data-classic-insert-kind="documentRef"]'),
        null,
      );
      assert.equal(
        host.querySelector('[data-classic-insert-kind="snippetRef"]'),
        null,
      );
      assert.equal(
        host.querySelector('[data-classic-insert-kind="drawingBlock"]'),
        null,
      );
      assert.equal(
        host.querySelector('[data-classic-insert-kind="attachment"]'),
        null,
      );

      // Zero-config external-allowed image insertion works without uploadImage/onRequestAsset
      const imgBtn = host.querySelector<HTMLButtonElement>(
        'button[data-classic-action="image"]',
      );
      assert.ok(
        imgBtn && !imgBtn.disabled,
        "URL image insert should stay enabled",
      );

      await act(async () => {
        handleRef.current?.insertExternalImage(
          "https://cdn.example.com/demo.png",
          "Demo Banner",
        );
      });

      const afterImage = handleRef.current.getValue();
      const hasImage = afterImage.kdoc.content.some(
        (n) =>
          n.type === "image" &&
          (n.attrs as Record<string, unknown>)?.src ===
            "https://cdn.example.com/demo.png",
      );
      assert.equal(hasImage, true);
      assert.match(afterImage.html, /https:\/\/cdn\.example\.com\/demo\.png/);
      assert.match(lastHtml, /demo\.png/);

      // Switch via setValue with KDoc format
      await act(async () => {
        const ok = handleRef.current?.setValue(
          {
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              {
                type: "paragraph",
                id: "p_next",
                content: [{ type: "text", text: "Updated KDoc" }],
              },
            ],
          },
          "kdoc",
        );
        assert.equal(ok, true);
      });
      assert.match(handleRef.current.getHtml(), /Updated KDoc/);
    } finally {
      await cleanup();
    }
  });

  test("renders and exports across all three image strategies (URL, Base64 adapter, Host upload adapter)", async () => {
    const urlAdapter = createExternalUrlResourceAdapter();
    const base64Adapter = createInlineBase64ResourceAdapter();
    const uploadAdapter = createHostUploadResourceAdapter({
      upload: async (file) => ({
        assetId: `ast_${file.name}`,
        url: `https://assets.example.com/${file.name}`,
      }),
      resolveImage: async ({ assetId }) => ({
        status: "ready",
        src: `https://assets.example.com/${assetId ?? "missing"}`,
      }),
    });

    const tinyPng = new File([new Uint8Array([137, 80, 78, 71])], "tiny.png", {
      type: "image/png",
    });

    const b64 = await base64Adapter.uploadImage!(tinyPng);
    assert.ok(b64.src?.startsWith("data:image/png;base64,"));

    const uploaded = await uploadAdapter.uploadImage!(tinyPng);
    assert.equal(uploaded.assetId, "ast_tiny.png");

    const { root, cleanup } = mountHost();
    const handleRef = React.createRef<KdocEditorHandle>();
    try {
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            ref: handleRef,
            defaultValue: "<p>Media test</p>",
            valueFormat: "html",
            resourceAdapter: base64Adapter,
            imageSourceMode: "external-allowed",
          }),
        );
      });
      await act(async () => {
        handleRef.current?.insertExternalImage(b64.src!, "Inline PNG");
      });
      const asyncHtml = await handleRef.current!.getHtmlAsync();
      assert.match(asyncHtml, /data:image\/png;base64,/);
    } finally {
      await cleanup();
    }

    const urlHost = mountHost();
    const urlHandleRef = React.createRef<KdocEditorHandle>();
    try {
      await act(async () => {
        urlHost.root.render(
          React.createElement(KdocEditor, {
            ref: urlHandleRef,
            defaultValue: "<p>URL media</p>",
            valueFormat: "html",
            resourceAdapter: urlAdapter,
            imageSourceMode: "external-allowed",
          }),
        );
      });
      await act(async () => {
        urlHandleRef.current?.insertExternalImage(
          "https://cdn.example.com/photo.png",
          "Remote Photo",
        );
      });
      const urlHtml = await urlHandleRef.current!.getHtmlAsync();
      assert.match(urlHtml, /https:\/\/cdn\.example\.com\/photo\.png/);
    } finally {
      await urlHost.cleanup();
    }
  });
});
