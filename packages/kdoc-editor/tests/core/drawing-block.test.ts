import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { EditorState } from "@tiptap/pm/state";
import { getSchema } from "@tiptap/core";
import { undo } from "@tiptap/pm/history";
import {
  FAQ_ANSWER_RESTRICTION,
  blockTypeIcon,
  buildKdocDocumentDiff,
  collectKdocDiffAssetRefs,
  createEditorExtensions,
  createFaqEditorExtensions,
  extractBlockAnnotationAnchor,
  groupInsertItems,
  insertKinds,
  kdocToMarkdown,
  prepareKdocPreview,
  renderBlockDiffHtml,
  toKdocInput,
  type KdocPreviewHost,
  type KdocPreviewHostRef,
} from "../../src/core/index.ts";
import { DrawingBlockNodeView } from "../../src/core/drawingNodeView.ts";

function installDom() {
  const win = new Window({ url: "https://docfabric.local/" });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNode = globalThis.Node;
  const prevElement = globalThis.Element;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevHTMLImageElement = globalThis.HTMLImageElement;
  const prevHTMLButtonElement = globalThis.HTMLButtonElement;
  const prevCustomEvent = globalThis.CustomEvent;

  Object.assign(globalThis, {
    window: win,
    document: win.document,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    HTMLImageElement: win.HTMLImageElement,
    HTMLButtonElement: win.HTMLButtonElement,
    CustomEvent: win.CustomEvent,
  });

  return () => {
    Object.assign(globalThis, {
      window: prevWindow,
      document: prevDocument,
      Node: prevNode,
      Element: prevElement,
      HTMLElement: prevHTMLElement,
      HTMLImageElement: prevHTMLImageElement,
      HTMLButtonElement: prevHTMLButtonElement,
      CustomEvent: prevCustomEvent,
    });
    void win.close();
  };
}

function makeHost(overrides?: Partial<KdocPreviewHost>): KdocPreviewHost {
  return {
    locale: "zh-CN",
    assetService: {
      async getAsset() {
        return {
          value: { name: "a.png", defaultAltText: "", currentVersion: 1 },
        };
      },
      async getAssetVersion() {
        return { mediaType: "image/png" };
      },
      async getAssetVersionContent() {
        return { mediaType: "image/png", content: "" };
      },
    },
    documentTitles: {
      async getDocumentTitle() {
        return null;
      },
    },
    snippets: {
      async getSnippetRevision() {
        return null;
      },
    },
    ...overrides,
  };
}

test("kdoc-editor package manifest and sources have zero @drawing-board/designer references", () => {
  const pkg = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  ) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.equal(pkg.dependencies?.["@drawing-board/designer"], undefined);
  assert.equal(pkg.devDependencies?.["@drawing-board/designer"], undefined);
  const servicesSrc = readFileSync(
    new URL("../../src/core/services.ts", import.meta.url),
    "utf8",
  );
  const nodeViewSrc = readFileSync(
    new URL("../../src/core/drawingNodeView.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(servicesSrc, /@drawing-board\/designer/);
  assert.doesNotMatch(nodeViewSrc, /@drawing-board\/designer/);
});

test("drawingBlock is enabled in Document, Snippet, and FAQ schemas and blockMenu/toKdocInput", () => {
  const fullSchema = getSchema(createEditorExtensions());
  const faqSchema = getSchema(createFaqEditorExtensions());
  assert.ok(fullSchema.nodes.drawingBlock);
  assert.ok(faqSchema.nodes.drawingBlock);
  assert.ok(FAQ_ANSWER_RESTRICTION.leaves?.includes("drawingBlock"));
  assert.ok(insertKinds.some(([kind]) => kind === "drawingBlock"));

  const grouped = groupInsertItems(insertKinds);
  const drawingEntry = grouped.common.find(
    (entry) => entry.kind === "drawingBlock",
  );
  assert.ok(drawingEntry);
  assert.equal(drawingEntry.icon, "drawing");

  const node = fullSchema.nodes.drawingBlock.create({
    id: "b_drw_1",
    drawingId: "drw_123",
    version: 2,
    title: "架构图",
    width: null,
    align: null,
  });
  assert.equal(blockTypeIcon(node), "drawing");

  const normalized = toKdocInput({
    type: "doc",
    content: [
      {
        type: "drawingBlock",
        attrs: {
          id: "b_drw_1",
          drawingId: "drw_123",
          version: 2,
          title: "",
          width: null,
          align: null,
        },
      },
    ],
  });
  assert.deepEqual(normalized.content?.[0]?.attrs, {
    id: "b_drw_1",
    drawingId: "drw_123",
    version: 2,
  });
});

test("DrawingBlockNodeView renders isolated <img>, enforces editable vs read-only toolbar, and supports version update + undo", async () => {
  const cleanup = installDom();
  try {
    const schema = getSchema(createEditorExtensions());
    const doc = schema.node("doc", null, [
      schema.node("drawingBlock", {
        id: "b_drw_nv",
        drawingId: "drw_arch",
        version: 1,
        title: "初版架构",
      }),
    ]);
    let state = EditorState.create({
      doc,
      schema,
      plugins: createEditorExtensions().flatMap(
        (ext) => ext.config.addProseMirrorPlugins?.call(ext as never) ?? [],
      ),
    });

    const svgDataUrl =
      "data:image/svg+xml;base64," +
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString(
        "base64",
      );
    let editorOpened = false;
    let previewCalled = false;
    let annotateCalled = false;

    const hostRef: KdocPreviewHostRef = {
      current: makeHost({
        drawings: {
          getRevisionSvgUrl: (id, ver) =>
            `/api/v1/projects/p1/drawings/${id}/revisions/${ver}/svg`,
          async getDrawingPreview(id, ver) {
            return {
              src: svgDataUrl,
              title: `${id}-v${ver}`,
            };
          },
          async openDrawingEditor() {
            editorOpened = true;
            return { drawingId: "drw_arch", version: 2, title: "更新后架构" };
          },
        },
      }),
    };

    const viewMock = {
      editable: true,
      get state() {
        return state;
      },
      dispatch(tr: Parameters<EditorState["apply"]>[0]) {
        state = state.apply(tr);
      },
    };

    const nv = new DrawingBlockNodeView(
      {
        node: state.doc.firstChild!,
        view: viewMock as never,
        getPos: () => 0,
      },
      hostRef,
      {
        onPreviewDrawing: () => {
          previewCalled = true;
        },
        onRequestBlockAnnotation: () => {
          annotateCalled = true;
        },
      },
    );

    await new Promise((r) => setTimeout(r, 20));

    const img = nv.dom.querySelector(
      "img.kdoc-drawing-img",
    ) as HTMLImageElement;
    assert.ok(img);
    assert.equal(img.src, svgDataUrl);
    assert.equal(img.alt, "初版架构");
    assert.ok(nv.dom.querySelector('[data-drawing-action="edit"]'));
    assert.ok(nv.dom.querySelector('[data-drawing-align-btn="left"]'));
    assert.ok(nv.dom.querySelector('[data-drawing-width-btn="standard"]'));

    (
      nv.dom.querySelector('[data-drawing-action="zoom"]') as HTMLButtonElement
    ).click();
    assert.equal(previewCalled, true);

    (
      nv.dom.querySelector(
        '[data-drawing-action="annotate"]',
      ) as HTMLButtonElement
    ).click();
    assert.equal(annotateCalled, true);

    // Edit via toolbar -> updates version to 2, then undo reverts to version 1
    (
      nv.dom.querySelector('[data-drawing-action="edit"]') as HTMLButtonElement
    ).click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(editorOpened, true);
    assert.equal(state.doc.firstChild?.attrs.version, 2);
    assert.equal(state.doc.firstChild?.attrs.title, "更新后架构");

    nv.update(state.doc.firstChild!);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(nv.dom.getAttribute("data-drawing-version"), "2");

    undo(state, (tr) => {
      state = state.apply(tr);
    });
    assert.equal(state.doc.firstChild?.attrs.version, 1);
    assert.equal(state.doc.firstChild?.attrs.title, "初版架构");

    // Read-only mode hides write controls
    const roNv = new DrawingBlockNodeView(
      {
        node: state.doc.firstChild!,
        view: { ...viewMock, editable: false } as never,
        getPos: () => 0,
      },
      hostRef,
    );
    assert.equal(roNv.dom.querySelector('[data-drawing-action="edit"]'), null);
    assert.equal(
      roNv.dom.querySelector('[data-drawing-align-btn="left"]'),
      null,
    );
    assert.ok(roNv.dom.querySelector('[data-drawing-action="zoom"]'));
    assert.ok(roNv.dom.querySelector('[data-drawing-action="download"]'));

    // Missing drawing falls back to neutral placeholder
    const missingHostRef: KdocPreviewHostRef = {
      current: makeHost({
        drawings: {
          getRevisionSvgUrl: () => "",
          async getDrawingPreview() {
            return null;
          },
        },
      }),
    };
    const errNv = new DrawingBlockNodeView(
      {
        node: state.doc.firstChild!,
        view: viewMock as never,
        getPos: () => 0,
      },
      missingHostRef,
    );
    await new Promise((r) => setTimeout(r, 20));
    assert.match(errNv.dom.textContent ?? "", /画板内容不可用/);
    assert.ok(errNv.dom.querySelector(".kdoc-drawing-retry"));

    nv.destroy();
    roNv.destroy();
    errNv.destroy();
  } finally {
    cleanup();
  }
});

test("drawingBlock supports block annotation anchor, KdocDiffView pair rendering, Markdown, and prepareKdocPreview", async () => {
  const schema = getSchema(createEditorExtensions());
  const doc = schema.node("doc", null, [
    schema.node("drawingBlock", {
      id: "b_drw_ann",
      drawingId: "drw_99",
      version: 3,
      title: "核心链路",
    }),
  ]);
  const anchorRes = extractBlockAnnotationAnchor(doc, "b_drw_ann");
  assert.equal(anchorRes.ok, true);
  assert.equal(anchorRes.anchor?.kind, "block");
  if (anchorRes.anchor?.kind === "block") {
    assert.equal(anchorRes.anchor.blockType, "drawingBlock");
    assert.equal(anchorRes.anchor.excerpt, "画板：核心链路");
  }

  const leftBlocks = [
    {
      type: "drawingBlock",
      attrs: {
        id: "b_drw_d1",
        drawingId: "drw_99",
        version: 1,
        title: "核心链路",
      },
    },
  ];
  const rightBlocks = [
    {
      type: "drawingBlock",
      attrs: {
        id: "b_drw_d1",
        drawingId: "drw_99",
        version: 2,
        title: "核心链路 v2",
        width: 960,
        align: "right",
      },
    },
  ];

  const refs = collectKdocDiffAssetRefs(leftBlocks, rightBlocks);
  assert.deepEqual(refs.drawings, [
    { drawingId: "drw_99", version: 1 },
    { drawingId: "drw_99", version: 2 },
  ]);

  const diff = buildKdocDocumentDiff(leftBlocks, rightBlocks);
  assert.equal(diff.blocks.length, 1);
  assert.equal(diff.blocks[0]?.status, "modified");
  assert.equal(diff.blocks[0]?.detail.kind, "drawingBlock");

  const diffHtml = renderBlockDiffHtml(diff.blocks[0]!, "unified", {
    resolvedAssets: {
      drawings: {
        "drw_99:1": {
          src: "/api/v1/projects/p1/drawings/drw_99/revisions/1/svg",
        },
        "drw_99:2": {
          src: "/api/v1/projects/p1/drawings/drw_99/revisions/2/svg",
        },
      },
    },
  });
  assert.match(diffHtml, /kdoc-diff-image-pair/);
  assert.match(diffHtml, /- 原画板 v1/);
  assert.match(diffHtml, /\+ 新画板 v2/);
  assert.match(diffHtml, /revisions\/1\/svg/);
  assert.match(diffHtml, /revisions\/2\/svg/);

  const md = kdocToMarkdown(rightBlocks);
  assert.match(md, /!\[核心链路 v2\]\(kdoc:\/\/drawing\/drw_99@v2\)/);

  const preview = await prepareKdocPreview(
    [
      {
        type: "drawingBlock",
        id: "b_drw_d1",
        attrs: { drawingId: "drw_99", version: 2, title: "核心链路 v2" },
      },
    ],
    makeHost({
      drawings: {
        getRevisionSvgUrl: (id, ver) => `/drawings/${id}-v${ver}.svg`,
      },
    }),
  );
  assert.match(preview.html, /<figure[^>]*class="kdoc-drawing"/);
  assert.match(preview.html, /\/drawings\/drw_99-v2\.svg/);
  preview.release();
});
