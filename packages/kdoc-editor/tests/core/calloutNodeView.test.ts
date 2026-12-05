import { before, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { getSchema } from "@tiptap/core";
import { DOMSerializer } from "@tiptap/pm/model";
import { KDOC_ZH_LABELS, kdocUiLabels } from "@docfabric/kdoc-renderer";
import {
  CalloutNodeView,
  syncCalloutTitlesInRoot,
} from "../../src/core/calloutNodeView.ts";
import { createEditorExtensions } from "../../src/core/extensions.ts";
import { prepareKdocPreview } from "../../src/core/kdocPreview.ts";

let window: Window;
let document: Document;

before(() => {
  window = new Window({ url: "http://editor.example.test/" });
  globalThis.window = window as unknown as typeof globalThis.window;
  globalThis.document =
    window.document as unknown as typeof globalThis.document;
  globalThis.HTMLElement = window.HTMLElement as unknown as typeof HTMLElement;
  document = window.document;
});

test("createEditorExtensions localizes callout renderHTML by locale option and defaults to Chinese", () => {
  const docJson = {
    type: "doc",
    content: [
      {
        type: "callout",
        attrs: { id: "c-1", kind: "tip" },
        content: [
          {
            type: "paragraph",
            attrs: { id: "p-1" },
            content: [{ type: "text", text: "Body" }],
          },
        ],
      },
    ],
  };

  const renderFor = (locale?: string): string => {
    const schema = getSchema(createEditorExtensions({ locale }));
    const node = schema.nodeFromJSON(docJson);
    const holder = document.createElement("div");
    holder.append(
      DOMSerializer.fromSchema(schema).serializeFragment(node.content),
    );
    return holder.innerHTML;
  };

  assert.match(renderFor(), /<div class="kdoc-callout-title"[^>]*>提示<\/div>/);
  assert.match(
    renderFor("en-US"),
    /<div class="kdoc-callout-title"[^>]*>Tip<\/div>/,
  );
  assert.match(
    renderFor("de-DE"),
    /<div class="kdoc-callout-title"[^>]*>Tipp<\/div>/,
  );
});

test("CalloutNodeView updates kind title from labelsRef and syncCalloutTitlesInRoot updates live DOM", () => {
  const labelsRef = { current: kdocUiLabels("en-US") };
  const view = new CalloutNodeView({
    node: {
      type: { name: "callout" },
      attrs: { id: "c-nv", kind: "info" },
    } as never,
    labelsRef,
  });

  document.body.append(view.dom);
  assert.equal(view.dom.getAttribute("data-kind"), "info");
  assert.equal(
    view.dom.querySelector(".kdoc-callout-title")?.textContent,
    "Note",
  );

  assert.equal(
    view.update({
      type: { name: "callout" },
      attrs: { id: "c-nv", kind: "danger" },
    } as never),
    true,
  );
  assert.equal(view.dom.getAttribute("data-kind"), "danger");
  assert.equal(
    view.dom.querySelector(".kdoc-callout-title")?.textContent,
    "Important",
  );

  labelsRef.current = KDOC_ZH_LABELS;
  syncCalloutTitlesInRoot(document.body, KDOC_ZH_LABELS);
  assert.equal(
    view.dom.querySelector(".kdoc-callout-title")?.textContent,
    "重要",
  );

  view.dom.remove();
});

test("prepareKdocPreview passes host.locale labels to renderKdocHtml", async () => {
  const makeHost = (locale: string) => ({
    locale,
    assetService: null as never,
    documentTitles: { getDocumentTitle: async () => null },
    snippets: {
      getSnippetRevision: async () => null,
      getSnippetName: async () => null,
    },
  });

  const nodes = [
    {
      type: "callout",
      id: "c-prev",
      attrs: { kind: "warning" },
      content: [
        {
          type: "paragraph",
          id: "p-prev",
          content: [{ type: "text", text: "Watch quota" }],
        },
      ],
    },
  ];

  const enPreview = await prepareKdocPreview(nodes, makeHost("en-US"));
  assert.match(
    enPreview.html,
    /<div class="kdoc-callout-title">Warning<\/div>/,
  );
  enPreview.release();

  const zhPreview = await prepareKdocPreview(nodes, makeHost("zh-CN"));
  assert.match(zhPreview.html, /<div class="kdoc-callout-title">警告<\/div>/);
  zhPreview.release();
});
