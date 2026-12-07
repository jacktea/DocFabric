import { test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { Editor, getSchema } from "@tiptap/core";
import { tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  createEditorExtensions,
  createExternalUrlResourceAdapter,
  createInlineBase64ResourceAdapter,
  createImageDisplayRef,
  htmlToKdoc,
  ImageNodeView,
  kdocToHtml,
  resolveImageNodeDisplay,
  toKdocInput,
} from "../../src/core/index.ts";

const PNG_1X1_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test("asset-only default mode keeps src disallowed and rejects pure-src images in tiptapToKdoc", () => {
  const schema = getSchema(createEditorExtensions());
  assert.equal("src" in schema.nodes.image.attrs, false);

  const rendered = tiptapToKdoc({
    type: "doc",
    content: [
      {
        type: "image",
        attrs: { id: "img_1", src: "https://cdn.example.com/a.png" },
      },
    ],
  });
  assert.equal(rendered.ok, false);
});

test("external-allowed mode supports safe external URL & Base64 images in schema, toKdocInput, and ImageNodeView", async () => {
  const win = new Window({ url: "http://localhost/" });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevHTMLImageElement = globalThis.HTMLImageElement;
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    HTMLImageElement: win.HTMLImageElement,
  });

  try {
    const released: string[] = [];
    const baseAdapter = createExternalUrlResourceAdapter();
    let releaseCalls = 0;
    const adapter = {
      ...baseAdapter,
      resolveImage(ref: Parameters<typeof baseAdapter.resolveImage>[0]) {
        const res = baseAdapter.resolveImage(ref);
        if ("then" in res) return res;
        if (res.status === "ready") {
          return {
            ...res,
            release: () => {
              releaseCalls += 1;
              released.push(res.src ?? "");
            },
          };
        }
        return res;
      },
    };

    const editor = new Editor({
      extensions: createEditorExtensions({
        imageSourceMode: "external-allowed",
        resourceAdapter: adapter,
      }),
      content: {
        type: "doc",
        content: [
          {
            type: "image",
            attrs: {
              id: "img_ext_1",
              src: "https://cdn.example.com/hero.png",
              altText: "Hero",
              width: 360,
              height: 200,
              align: "center",
            },
          },
        ],
      },
    });

    const exported = toKdocInput(editor.getJSON());
    assert.deepEqual(exported.content?.[0], {
      type: "image",
      attrs: {
        id: "img_ext_1",
        src: "https://cdn.example.com/hero.png",
        altText: "Hero",
        width: 360,
        height: 200,
        align: "center",
      },
    });

    // Verify NodeView renders safe external image, supports resize attrs, blocks unsafe src, and cleans up release()
    const displayRef = createImageDisplayRef(null, {
      imageSourceMode: "external-allowed",
      resourceAdapter: adapter,
    });
    const pmNode = editor.state.doc.firstChild!;
    const view = new ImageNodeView(
      {
        node: pmNode,
        view: { editable: true, state: editor.state, dispatch: () => {} },
      },
      displayRef,
    );
    await new Promise((r) => setTimeout(r, 15));

    const imgEl = view.dom.querySelector<HTMLImageElement>(
      "img.image-block-img",
    );
    assert.ok(imgEl, "expected rendered <img> for external URL");
    assert.equal(imgEl.src, "https://cdn.example.com/hero.png");
    assert.equal(imgEl.alt, "Hero");
    assert.equal(imgEl.style.width, "360px");
    assert.equal(imgEl.style.height, "200px");

    view.destroy();
    assert.equal(releaseCalls, 1);
    assert.deepEqual(released, ["https://cdn.example.com/hero.png"]);

    // Unsafe src rejected by resolveImageNodeDisplay
    const badState = await resolveImageNodeDisplay(
      displayRef.current,
      { src: "javascript:alert(1)" },
      "img_bad",
    );
    assert.equal(badState.kind, "placeholder");
    if (badState.kind === "placeholder") {
      assert.equal(badState.reason, "denied");
    }

    // Re-exports from @docfabric/kdoc-editor/core work end-to-end with Base64 adapter
    const inlineAdapter = createInlineBase64ResourceAdapter();
    const { document: importedDoc } = htmlToKdoc(
      `<p>Intro</p><img src="${PNG_1X1_DATA_URL}" alt="Pixel">`,
      { resourceAdapter: inlineAdapter },
    );
    const serialized = kdocToHtml(importedDoc, {
      resourceAdapter: inlineAdapter,
    });
    assert.ok(serialized.includes(`src="${PNG_1X1_DATA_URL}"`));

    editor.destroy();
    await new Promise((r) => setTimeout(r, 10));
  } finally {
    Object.assign(globalThis, {
      window: prevWindow,
      document: prevDocument,
      HTMLElement: prevHTMLElement,
      HTMLImageElement: prevHTMLImageElement,
    });
  }
});
