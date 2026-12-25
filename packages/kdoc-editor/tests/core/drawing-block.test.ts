import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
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
import {
  DrawingBlockNodeView,
  computeDrawingToolbarPlacement,
} from "../../src/core/drawingNodeView.ts";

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
  const prevPointerEvent = globalThis.PointerEvent;

  Object.assign(globalThis, {
    window: win,
    document: win.document,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    HTMLImageElement: win.HTMLImageElement,
    HTMLButtonElement: win.HTMLButtonElement,
    CustomEvent: win.CustomEvent,
    PointerEvent: win.PointerEvent ?? win.MouseEvent,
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
      PointerEvent: prevPointerEvent,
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
  const stylesSrc = readFileSync(
    new URL("../../src/core/styles.css", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(stylesSrc, /\.kdoc-drawing-editor:hover/);
  assert.match(stylesSrc, /\.kdoc-drawing-surface-wrap:hover/);
  assert.match(
    stylesSrc,
    /\.kdoc-drawing-editor\.kdoc-annotation-block \.kdoc-drawing-frame/,
  );
  assert.match(
    stylesSrc,
    /\.kdoc-drawing-editor\.block-highlight \.kdoc-drawing-frame/,
  );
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
      schema.node("paragraph", { id: "p_after_drw" }, [
        schema.text("后续正文"),
      ]),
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
    let editorOpenCount = 0;
    let previewCalled = false;
    let annotateCalled = false;
    let copiedBlockId = "";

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
            editorOpenCount += 1;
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
        onCopyBlockLink: (blockId) => {
          copiedBlockId = blockId;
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
    assert.ok(nv.dom.querySelector('[data-drawing-action="download"]'));
    assert.ok(nv.dom.querySelector('[data-drawing-download="png"]'));
    assert.ok(nv.dom.querySelector('[data-drawing-download="copy-image"]'));
    assert.ok(nv.dom.querySelector('[data-drawing-download="svg"]'));
    assert.ok(nv.dom.querySelector('[data-drawing-action="caption"]'));
    assert.ok(nv.dom.querySelector('[data-drawing-action="zoom-out"]'));
    assert.ok(nv.dom.querySelector('[data-drawing-action="zoom-reset"]'));
    assert.ok(nv.dom.querySelector('[data-drawing-action="zoom-in"]'));
    assert.ok(nv.dom.querySelector('[data-drawing-action="copy-link"]'));
    assert.ok(nv.dom.querySelector('[data-drawing-align-btn="left"]'));
    assert.ok(
      nv.dom.querySelector(
        ".kdoc-drawing-surface-wrap [data-drawing-resize-handle='se']",
      ),
      "editable drawing should mount resize handles on surfaceWrap",
    );
    assert.ok(
      nv.dom.querySelector(".kdoc-drawing-frame .kdoc-drawing-caption-wrap"),
      "caption container must live inside resized .kdoc-drawing-frame so it stays centered under the preview box",
    );

    // Zoom controls update transform and reset restores 100%
    (
      nv.dom.querySelector(
        '[data-drawing-action="zoom-in"]',
      ) as HTMLButtonElement
    ).click();
    assert.equal(
      nv.dom.querySelector('[data-drawing-action="zoom-reset"]')?.textContent,
      "125%",
    );
    assert.match(img.style.transform, /scale\(1\.25\)/);

    // Drag pan inside visible area updates translate and suppresses click-to-edit
    const surface = nv.dom.querySelector(
      ".kdoc-drawing-surface",
    ) as HTMLElement;
    surface.dispatchEvent(
      new globalThis.PointerEvent("pointerdown", {
        button: 0,
        clientX: 100,
        clientY: 100,
        bubbles: true,
      }),
    );
    window.dispatchEvent(
      new globalThis.PointerEvent("pointermove", {
        clientX: 130,
        clientY: 120,
      }),
    );
    window.dispatchEvent(new globalThis.PointerEvent("pointerup", {}));
    assert.match(img.style.transform, /translate\(30px, 20px\)/);
    surface.click();
    assert.equal(
      editorOpenCount,
      0,
      "dragging pan must not open editor on click",
    );
    await new Promise((r) => setTimeout(r, 100));

    // Reset zoom & pan
    (
      nv.dom.querySelector(
        '[data-drawing-action="zoom-reset"]',
      ) as HTMLButtonElement
    ).click();
    assert.equal(
      nv.dom.querySelector('[data-drawing-action="zoom-reset"]')?.textContent,
      "100%",
    );
    assert.equal(img.style.transform, "");

    // Copy block link
    (
      nv.dom.querySelector(
        '[data-drawing-action="copy-link"]',
      ) as HTMLButtonElement
    ).click();
    assert.equal(copiedBlockId, "b_drw_nv");

    // Caption editing at bottom-center
    (
      nv.dom.querySelector(
        '[data-drawing-action="caption"]',
      ) as HTMLButtonElement
    ).click();
    const captionInput = nv.dom.querySelector(
      ".kdoc-drawing-caption-input",
    ) as HTMLInputElement;
    assert.ok(captionInput);
    captionInput.value = "新底部描述";
    captionInput.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    nv.update(state.doc.firstChild!);
    assert.equal(state.doc.firstChild?.attrs.title, "新底部描述");
    assert.equal(
      nv.dom.querySelector(".kdoc-drawing-caption-text")?.textContent,
      "新底部描述",
    );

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

    // Clean click on block directly opens fullscreen editor
    surface.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(editorOpenCount, 1);
    assert.equal(state.doc.firstChild?.attrs.version, 2);
    assert.equal(state.doc.firstChild?.attrs.title, "更新后架构");

    nv.update(state.doc.firstChild!);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(nv.dom.getAttribute("data-drawing-version"), "2");

    // Undo reverts version 2 -> version 1 independently
    undo(state, (tr) => {
      state = state.apply(tr);
    });
    assert.equal(state.doc.firstChild?.attrs.version, 1);
    assert.equal(state.doc.firstChild?.attrs.title, "新底部描述");

    // Resize handle updates width in a single undoable transaction
    nv.update(state.doc.firstChild!);
    const seHandle = nv.dom.querySelector(
      '[data-drawing-resize-handle="se"]',
    ) as HTMLElement;
    seHandle.dispatchEvent(
      new globalThis.PointerEvent("pointerdown", {
        button: 0,
        clientX: 400,
        clientY: 200,
        bubbles: true,
      }),
    );
    window.dispatchEvent(
      new globalThis.PointerEvent("pointermove", {
        clientX: 300,
        clientY: 200,
      }),
    );
    window.dispatchEvent(new globalThis.PointerEvent("pointerup", {}));
    assert.equal(typeof state.doc.firstChild?.attrs.width, "number");
    assert.ok((state.doc.firstChild?.attrs.width as number) >= 160);
    undo(state, (tr) => {
      state = state.apply(tr);
    });
    assert.equal(state.doc.firstChild?.attrs.width, null);

    // Clicking empty row space outside .kdoc-drawing-frame is intercepted by stopEvent
    // and moves selection to adjacent text instead of selecting the drawing node.
    state = state.apply(
      state.tr.setSelection(NodeSelection.create(state.doc, 0)),
    );
    assert.ok(state.selection instanceof NodeSelection);
    const outerMousedown = new window.MouseEvent("mousedown", {
      button: 0,
      clientX: 900,
      bubbles: true,
    });
    nv.dom.dispatchEvent(outerMousedown);
    assert.equal(nv.stopEvent(outerMousedown), true);
    assert.ok(state.selection instanceof TextSelection);

    // Read-only mode hides write controls and resize handles
    const roNv = new DrawingBlockNodeView(
      {
        node: state.doc.firstChild!,
        view: { ...viewMock, editable: false } as never,
        getPos: () => 0,
      },
      hostRef,
    );
    assert.ok(roNv.dom.querySelector('[data-drawing-action="edit"]') === null);
    assert.ok(
      roNv.dom.querySelector('[data-drawing-action="caption"]') === null,
    );
    assert.ok(
      roNv.dom.querySelector('[data-drawing-align-btn="left"]') === null,
    );
    assert.ok(
      roNv.dom.querySelector('[data-drawing-resize-handle="se"]') === null,
    );
    assert.ok(roNv.dom.querySelector('[data-drawing-action="zoom"]'));
    assert.ok(roNv.dom.querySelector('[data-drawing-action="zoom-in"]'));
    assert.ok(roNv.dom.querySelector('[data-drawing-action="copy-link"]'));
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

test("computeDrawingToolbarPlacement flips below when top leaves viewport and falls back inside when too tall", () => {
  assert.deepEqual(
    computeDrawingToolbarPlacement({
      wrapTop: 200,
      wrapBottom: 420,
      wrapHeight: 220,
      toolbarHeight: 36,
      viewTop: 100,
      viewBottom: 700,
    }),
    { placement: "above", pinnedTop: null },
  );

  // Top edge near/past viewTop while bottom still fits -> below
  assert.deepEqual(
    computeDrawingToolbarPlacement({
      wrapTop: 120,
      wrapBottom: 380,
      wrapHeight: 260,
      toolbarHeight: 36,
      viewTop: 100,
      viewBottom: 700,
    }),
    { placement: "below", pinnedTop: null },
  );

  // Very tall drawing exceeding both top and bottom -> pinned inside
  assert.deepEqual(
    computeDrawingToolbarPlacement({
      wrapTop: 20,
      wrapBottom: 900,
      wrapHeight: 880,
      toolbarHeight: 36,
      viewTop: 100,
      viewBottom: 700,
    }),
    { placement: "inside", pinnedTop: 88 },
  );
});

test("DrawingBlockNodeView updates toolbar placement on scroll for hovered/selected drawings", async () => {
  const restore = installDom();
  try {
    const schema = getSchema(createEditorExtensions());
    const node = schema.nodes.drawingBlock!.create({
      id: "b_drw_scroll",
      drawingId: "drw_scroll",
      version: 1,
    });
    const canvas = document.createElement("div");
    canvas.className = "editor-canvas";
    document.body.appendChild(canvas);
    Object.defineProperty(canvas, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        top: 100,
        bottom: 700,
        left: 0,
        right: 900,
        width: 900,
        height: 600,
        x: 0,
        y: 100,
        toJSON: () => ({}),
      }),
    });

    const view = new DrawingBlockNodeView(
      {
        node,
        view: {
          editable: true,
          dom: document.createElement("div"),
          state: EditorState.create({
            doc: schema.nodes.doc!.create({}, [node]),
          }),
          dispatch() {},
        } as unknown as ConstructorParameters<
          typeof DrawingBlockNodeView
        >[0]["view"],
        getPos: () => 0,
      },
      {
        current: {
          locale: "zh-CN",
          assetService: makeHost().assetService,
          documentTitles: makeHost().documentTitles,
          snippets: makeHost().snippets,
          drawings: {
            getRevisionSvgUrl: () => "data:image/svg+xml,<svg/>",
          },
        },
      },
    );

    canvas.appendChild(view.dom);
    const wrap = view.dom.querySelector<HTMLElement>(
      ".kdoc-drawing-surface-wrap",
    )!;
    const toolbar = view.dom.querySelector<HTMLElement>(
      ".kdoc-drawing-toolbar",
    )!;
    let rectTop = 200;
    let rectBottom = 420;
    Object.defineProperty(wrap, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        top: rectTop,
        bottom: rectBottom,
        left: 100,
        right: 700,
        width: 600,
        height: rectBottom - rectTop,
        x: 100,
        y: rectTop,
        toJSON: () => ({}),
      }),
    });

    // Hover -> above
    wrap.dispatchEvent(new window.Event("mouseenter"));
    assert.equal(toolbar.dataset.placement, "above");
    assert.equal(toolbar.classList.contains("is-toolbar-below"), false);
    assert.equal(toolbar.classList.contains("is-toolbar-inside"), false);

    // Scroll so top leaves viewport while bottom fits -> below
    rectTop = 80;
    rectBottom = 320;
    canvas.dispatchEvent(new window.Event("scroll"));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(toolbar.dataset.placement, "below");
    assert.equal(toolbar.classList.contains("is-toolbar-below"), true);
    assert.equal(toolbar.classList.contains("is-toolbar-inside"), false);
    assert.equal(toolbar.style.top, "");

    // Scroll on tall drawing spanning viewport -> inside
    rectTop = 20;
    rectBottom = 860;
    canvas.dispatchEvent(new window.Event("scroll"));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(toolbar.dataset.placement, "inside");
    assert.equal(toolbar.classList.contains("is-toolbar-inside"), true);
    assert.equal(toolbar.style.top, "88px");

    view.destroy();
    canvas.remove();
  } finally {
    restore();
  }
});
