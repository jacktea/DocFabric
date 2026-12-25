import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type {
  AttachmentDisplayRef,
  ImageDisplayRef,
  KdocAssetService,
  KdocPreviewHostRef,
  KdocResourceAdapter,
} from "../../src/core/index.ts";

let win: Window;
let KdocEditor: typeof import("../../src/react/KdocEditor.tsx").KdocEditor;
let LightboxMod: typeof import("../../src/react/chrome/ImageLightbox.tsx");
let CoreMod: typeof import("../../src/core/index.ts");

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
    "Element",
    "Node",
    "Text",
    "DocumentFragment",
    "Event",
    "MouseEvent",
    "PointerEvent",
    "WheelEvent",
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
  LightboxMod = await import("../../dist/react/chrome/ImageLightbox.js");
  CoreMod = await import("../../dist/core/index.js");
});

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const flushPendingTimers = () => sleep(40);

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
        clear() {},
        snapshot: () => ({}),
      } as unknown as ImageDisplayRef["current"]["record"],
      imageSourceMode: "external-allowed",
      resourceAdapter: {
        async resolveImage({ src, altText }) {
          return {
            kind: "ready",
            url:
              src ||
              "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='120' height='80'/>",
            mediaType: "image/svg+xml",
            alt: altText ?? "示例图片",
          };
        },
        async resolveDrawing() {
          return { kind: "missing", reason: "unavailable" };
        },
        async resolveAttachment() {
          return { kind: "missing", reason: "unavailable" };
        },
      } as unknown as ImageDisplayRef["current"]["resourceAdapter"],
    },
  };
  const attachmentDisplay: AttachmentDisplayRef = {
    current: { assetService: null },
  };
  const previewHost: KdocPreviewHostRef = { current: {} };
  return { imageDisplay, attachmentDisplay, previewHost };
}

function mount(element: React.ReactElement): {
  container: HTMLElement;
  root: Root;
  rerender: (next: React.ReactElement) => void;
  unmount: () => void;
} {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    root,
    rerender(next) {
      act(() => {
        root.render(next);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

const SAMPLE_MERMAID = ["flowchart LR", "  A[Start] --> B[End]"].join("\n");

const SAMPLE_IMAGE_SRC =
  "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='120'><rect width='200' height='120' fill='%232563eb'/></svg>";

const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function spyAssetPreviewRelease(): {
  calls: string[];
  restore: () => void;
} {
  const { assetPreviews } = CoreMod;
  const original = assetPreviews.release.bind(assetPreviews);
  const calls: string[] = [];
  assetPreviews.release = (key: string) => {
    calls.push(key);
    original(key);
  };
  return {
    calls,
    restore: () => {
      assetPreviews.release = original;
    },
  };
}

function createMockAssetService(options?: {
  currentVersion?: number;
  defaultAltText?: string;
  onGetContent?: (
    assetId: string,
    version: number,
  ) => Promise<{ mediaType: string; content: string }>;
}): KdocAssetService {
  const currentVersion = options?.currentVersion ?? 5;
  const defaultAltText = options?.defaultAltText ?? "默认素材描述";
  return {
    async getAsset(assetId) {
      return {
        value: {
          name: assetId,
          defaultAltText,
          currentVersion,
        },
      };
    },
    async getAssetVersion() {
      return { mediaType: "image/png" };
    },
    async getAssetVersionContent(assetId, version) {
      if (options?.onGetContent) {
        return options.onGetContent(assetId, version);
      }
      return {
        mediaType: "image/png",
        content: PNG_1X1_BASE64,
      };
    },
  };
}

function dispatchMouseMove(target: Element) {
  target.dispatchEvent(
    new win.MouseEvent("mousemove", {
      bubbles: true,
      cancelable: true,
      clientX: 120,
      clientY: 120,
    }) as unknown as MouseEvent,
  );
}

describe("ImageLightbox transforms", () => {
  test("clamp, step zoom, zoom at point, pan, rotate, normalize, and reset", () => {
    const {
      LIGHTBOX_MIN_ZOOM,
      LIGHTBOX_MAX_ZOOM,
      DEFAULT_LIGHTBOX_TRANSFORM,
      clampLightboxScale,
      normalizeRotationDeg,
      stepLightboxZoom,
      zoomLightboxAtPoint,
      rotateLightbox,
      panLightbox,
      resetLightboxTransform,
    } = LightboxMod;

    assert.equal(clampLightboxScale(0.01), LIGHTBOX_MIN_ZOOM);
    assert.equal(clampLightboxScale(99), LIGHTBOX_MAX_ZOOM);
    assert.equal(clampLightboxScale(1.336), 1.34);
    assert.equal(clampLightboxScale(Number.NaN), 1);

    let s = { ...DEFAULT_LIGHTBOX_TRANSFORM };
    s = stepLightboxZoom(s, 1);
    assert.equal(s.scale, 1.25);
    s = stepLightboxZoom({ ...s, offsetX: 100, offsetY: 50 }, 1);
    assert.equal(s.scale, 1.5);
    assert.equal(s.offsetX, 120);
    assert.equal(s.offsetY, 60);

    let maxState = { ...DEFAULT_LIGHTBOX_TRANSFORM, scale: LIGHTBOX_MAX_ZOOM };
    assert.equal(stepLightboxZoom(maxState, 1), maxState);
    let minState = { ...DEFAULT_LIGHTBOX_TRANSFORM, scale: LIGHTBOX_MIN_ZOOM };
    assert.equal(stepLightboxZoom(minState, -1), minState);

    const zoomedAt = zoomLightboxAtPoint(
      { scale: 1, offsetX: 0, offsetY: 0, rotation: 0 },
      2,
      50,
      -30,
    );
    assert.equal(zoomedAt.scale, 2);
    assert.equal(zoomedAt.offsetX, -50);
    assert.equal(zoomedAt.offsetY, 30);

    const panned = panLightbox(zoomedAt, 15.6, -10.2);
    assert.equal(panned.offsetX, -34);
    assert.equal(panned.offsetY, 20);

    const r1 = rotateLightbox(panned, 90);
    const r2 = rotateLightbox(r1, 90);
    const r3 = rotateLightbox(r2, 90);
    const r4 = rotateLightbox(r3, 90);
    assert.equal(r4.rotation, 360);
    assert.equal(normalizeRotationDeg(r4.rotation), 0);
    assert.equal(normalizeRotationDeg(-90), 270);
    assert.equal(normalizeRotationDeg(450), 90);

    const reset = resetLightboxTransform();
    assert.deepEqual(reset, DEFAULT_LIGHTBOX_TRANSFORM);
  });
});

describe("ImageLightbox component interactions", () => {
  test("image mode supports zoom, rotate, drag pan, wheel zoom, double-click, shortcuts, reset, and backdrop close", async () => {
    let closed = 0;
    const mounted = mount(
      React.createElement(LightboxMod.ImageLightbox, {
        target: {
          assetId: "",
          blockId: "img-lb-1",
          directSrc: SAMPLE_IMAGE_SRC,
          altText: "测试大图",
        },
        onClose: () => {
          closed += 1;
        },
      }),
    );
    try {
      await act(async () => {
        await flushPendingTimers();
      });
      const layer = document.querySelector<HTMLElement>(
        "[data-lightbox-transform]",
      );
      const viewport = document.querySelector<HTMLElement>(
        "[data-lightbox-viewport]",
      );
      assert.ok(layer, "transform layer rendered");
      assert.ok(viewport, "viewport rendered");
      assert.equal(layer.getAttribute("data-scale"), "1");
      assert.equal(layer.getAttribute("data-rotation"), "0");

      const zoomIn = document.querySelector<HTMLButtonElement>(
        '[data-lightbox-action="zoom-in"]',
      )!;
      const zoomOut = document.querySelector<HTMLButtonElement>(
        '[data-lightbox-action="zoom-out"]',
      )!;
      const zoomLabel = document.querySelector<HTMLButtonElement>(
        '[data-lightbox-action="zoom-label"]',
      )!;
      const rotateCw = document.querySelector<HTMLButtonElement>(
        '[data-lightbox-action="rotate-cw"]',
      )!;
      const rotateCcw = document.querySelector<HTMLButtonElement>(
        '[data-lightbox-action="rotate-ccw"]',
      )!;
      const resetBtn = document.querySelector<HTMLButtonElement>(
        '[data-lightbox-action="reset"]',
      )!;

      assert.equal(resetBtn.disabled, true);
      assert.equal(zoomLabel.textContent, "100%");

      // 放大 / 缩小
      await act(async () => {
        zoomIn.click();
      });
      assert.equal(layer.getAttribute("data-scale"), "1.25");
      assert.equal(zoomLabel.textContent, "125%");
      assert.equal(resetBtn.disabled, false);

      await act(async () => {
        zoomOut.click();
      });
      assert.equal(layer.getAttribute("data-scale"), "1");

      // 旋转
      await act(async () => {
        rotateCw.click();
      });
      assert.equal(layer.getAttribute("data-rotation"), "90");
      await act(async () => {
        rotateCcw.click();
        rotateCcw.click();
      });
      assert.equal(layer.getAttribute("data-rotation"), "270");

      // 拖拽平移
      await act(async () => {
        viewport.dispatchEvent(
          new win.PointerEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: 200,
            clientY: 200,
          }) as unknown as PointerEvent,
        );
      });
      assert.equal(viewport.getAttribute("data-panning"), "true");
      await act(async () => {
        win.dispatchEvent(
          new win.PointerEvent("pointermove", {
            bubbles: true,
            clientX: 260,
            clientY: 170,
          }) as unknown as Event,
        );
        win.dispatchEvent(
          new win.PointerEvent("pointerup", {
            bubbles: true,
            clientX: 260,
            clientY: 170,
          }) as unknown as Event,
        );
      });
      assert.equal(viewport.getAttribute("data-panning"), null);
      assert.equal(layer.getAttribute("data-offset-x"), "60");
      assert.equal(layer.getAttribute("data-offset-y"), "-30");

      // 滚轮缩放
      await act(async () => {
        viewport.dispatchEvent(
          new win.WheelEvent("wheel", {
            bubbles: true,
            cancelable: true,
            deltaY: -100,
          }) as unknown as WheelEvent,
        );
      });
      assert.ok(Number(layer.getAttribute("data-scale")) > 1);

      // 快捷键重置与旋转
      await act(async () => {
        win.dispatchEvent(
          new win.KeyboardEvent("keydown", {
            key: "0",
            bubbles: true,
          }) as unknown as Event,
        );
      });
      assert.equal(layer.getAttribute("data-scale"), "1");
      assert.equal(layer.getAttribute("data-rotation"), "0");
      assert.equal(layer.getAttribute("data-offset-x"), "0");
      assert.equal(layer.getAttribute("data-offset-y"), "0");

      await act(async () => {
        win.dispatchEvent(
          new win.KeyboardEvent("keydown", {
            key: "+",
            bubbles: true,
          }) as unknown as Event,
        );
        win.dispatchEvent(
          new win.KeyboardEvent("keydown", {
            key: "r",
            bubbles: true,
          }) as unknown as Event,
        );
        win.dispatchEvent(
          new win.KeyboardEvent("keydown", {
            key: "ArrowRight",
            bubbles: true,
          }) as unknown as Event,
        );
      });
      assert.equal(layer.getAttribute("data-scale"), "1.25");
      assert.equal(layer.getAttribute("data-rotation"), "90");
      assert.equal(layer.getAttribute("data-offset-x"), "40");

      // 点击重置按钮恢复默认
      await act(async () => {
        resetBtn.click();
      });
      assert.equal(layer.getAttribute("data-scale"), "1");
      assert.equal(layer.getAttribute("data-rotation"), "0");
      assert.equal(layer.getAttribute("data-offset-x"), "0");

      // 双击放大到 200% 再双击回到 100%
      await act(async () => {
        viewport.dispatchEvent(
          new win.MouseEvent("dblclick", { bubbles: true }) as unknown as Event,
        );
      });
      assert.equal(layer.getAttribute("data-scale"), "2");
      await act(async () => {
        viewport.dispatchEvent(
          new win.MouseEvent("dblclick", { bubbles: true }) as unknown as Event,
        );
      });
      assert.equal(layer.getAttribute("data-scale"), "1");

      // 缩小到边界后禁用
      for (let i = 0; i < 6; i += 1) {
        await act(async () => {
          zoomOut.click();
        });
      }
      assert.equal(
        Number(layer.getAttribute("data-scale")),
        LightboxMod.LIGHTBOX_MIN_ZOOM,
      );
      assert.equal(zoomOut.disabled, true);

      // 点击遮罩关闭
      const backdrop = document.querySelector<HTMLButtonElement>(
        ".image-lightbox-backdrop",
      )!;
      await act(async () => {
        backdrop.click();
      });
      assert.equal(closed, 1);
    } finally {
      mounted.unmount();
    }
  });

  test("mermaid mode renders sanitized inline SVG and supports transform controls; empty code shows honest fallback", async () => {
    const mounted = mount(
      React.createElement(LightboxMod.ImageLightbox, {
        target: {
          assetId: "",
          blockId: "mmd-lb-1",
          mermaidCode: SAMPLE_MERMAID,
          altText: "流程图",
          caliberLabel: "Mermaid 图表",
        },
        onClose: () => {},
      }),
    );
    try {
      await act(async () => {
        await flushPendingTimers();
      });
      const mermaidHost = document.querySelector<HTMLElement>(
        "[data-lightbox-mermaid]",
      );
      assert.ok(mermaidHost, "mermaid host rendered");
      assert.ok(
        mermaidHost.querySelector("svg"),
        "sanitized SVG mounted inside lightbox",
      );
      const layer = document.querySelector<HTMLElement>(
        "[data-lightbox-transform]",
      )!;
      const zoomIn = document.querySelector<HTMLButtonElement>(
        '[data-lightbox-action="zoom-in"]',
      )!;
      const rotateCw = document.querySelector<HTMLButtonElement>(
        '[data-lightbox-action="rotate-cw"]',
      )!;
      await act(async () => {
        zoomIn.click();
        rotateCw.click();
      });
      assert.equal(layer.getAttribute("data-scale"), "1.25");
      assert.equal(layer.getAttribute("data-rotation"), "90");

      // 空源码降级提示
      mounted.rerender(
        React.createElement(LightboxMod.ImageLightbox, {
          target: {
            assetId: "",
            blockId: "mmd-lb-empty",
            mermaidCode: "   ",
            altText: "空图表",
          },
          onClose: () => {},
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });
      assert.match(
        document.querySelector(".image-lightbox-fallback")?.textContent ?? "",
        /为空/,
      );
    } finally {
      mounted.unmount();
    }
  });
});

describe("KdocEditor hover toolbars for image & mermaid blocks", () => {
  for (const variant of ["block", "classic"] as const) {
    test(`[${variant}] hovering unselected image shows image bubble targeting hovered block only`, async () => {
      const { imageDisplay, attachmentDisplay, previewHost } =
        makeDisplayRefs();
      let latestDoc: Record<string, unknown> | null = null;
      const mounted = mount(
        React.createElement(KdocEditor, {
          variant,
          value: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                attrs: { id: "p_keep" },
                content: [{ type: "text", text: "保持不变的段落" }],
              },
              {
                type: "image",
                attrs: {
                  id: "img_hover",
                  src: SAMPLE_IMAGE_SRC,
                  altText: "悬停测试图",
                },
              },
            ],
          },
          editable: true,
          mode: "edit",
          imageSourceMode: "external-allowed",
          imageDisplay,
          attachmentDisplay,
          previewHost,
          onChange: (next) => {
            latestDoc = next as unknown as Record<string, unknown>;
          },
        }),
      );
      try {
        await act(async () => {
          await flushPendingTimers();
        });
        assert.equal(
          mounted.container.querySelector(
            '.editor-bubble[data-bubble-context="image"]',
          ),
          null,
        );

        const fig = mounted.container.querySelector<HTMLElement>(
          '.image-block[data-block-id="img_hover"] .image-figure',
        )!;
        assert.ok(fig, "image figure rendered");

        await act(async () => {
          dispatchMouseMove(fig);
        });
        await act(async () => {
          await flushPendingTimers();
        });

        const bubble = mounted.container.querySelector<HTMLElement>(
          '.editor-bubble[data-bubble-context="image"][data-hover-toolbar="true"]',
        );
        assert.ok(bubble, "hovering image reveals image toolbar bubble");

        // 点击右对齐：只修改该图片块 align，且按钮状态即时刷新
        const rightBtn = bubble.querySelector<HTMLButtonElement>(
          '[data-image-align="right"]',
        )!;
        await act(async () => {
          rightBtn.click();
        });
        await act(async () => {
          await flushPendingTimers();
        });
        assert.equal(rightBtn.getAttribute("aria-pressed"), "true");
        const contentAfterAlign = (
          latestDoc as {
            content?: Array<{ type: string; attrs?: Record<string, unknown> }>;
          } | null
        )?.content;
        const alignedImg = contentAfterAlign?.find(
          (n) => n.attrs?.id === "img_hover",
        );
        assert.equal(alignedImg?.attrs?.align, "right");

        // 鼠标移入工具栏保持显示（真实浏览器移入工具栏会派发 mousemove + mouseenter）
        const pKeep = mounted.container.querySelector<HTMLElement>(
          'p[data-block-id="p_keep"]',
        )!;
        await act(async () => {
          dispatchMouseMove(pKeep);
          dispatchMouseMove(bubble);
          await sleep(240);
        });
        assert.ok(
          mounted.container.querySelector(
            '.editor-bubble[data-bubble-context="image"][data-hover-toolbar="true"]',
          ),
          "moving pointer into toolbar keeps hover toolbar alive",
        );

        // 点击删除图片：只删除 hovered 图片，不删 p_keep
        const delBtn = mounted.container.querySelector<HTMLButtonElement>(
          '.editor-bubble[data-bubble-context="image"] [aria-label="删除图片"]',
        )!;
        await act(async () => {
          delBtn.click();
        });
        await act(async () => {
          await flushPendingTimers();
        });
        const contentAfterDel = (
          latestDoc as {
            content?: Array<{ type: string; attrs?: Record<string, unknown> }>;
          } | null
        )?.content;
        assert.ok(
          contentAfterDel?.some((n) => n.attrs?.id === "p_keep"),
          "paragraph must remain intact",
        );
        assert.ok(
          !contentAfterDel?.some((n) => n.attrs?.id === "img_hover"),
          "hovered image must be deleted",
        );
      } finally {
        mounted.unmount();
      }
    });

    test(`[${variant}] hovering unselected mermaid block shows icon bubble toolbar with fullscreen button opening lightbox SVG`, async () => {
      const { imageDisplay, attachmentDisplay, previewHost } =
        makeDisplayRefs();
      let latestDoc: Record<string, unknown> | null = null;
      const mounted = mount(
        React.createElement(KdocEditor, {
          variant,
          value: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                attrs: { id: "p_mmd" },
                content: [{ type: "text", text: "普通文本段落" }],
              },
              {
                type: "mermaidBlock",
                attrs: {
                  id: "mmd_hover",
                  code: SAMPLE_MERMAID,
                },
              },
            ],
          },
          editable: true,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
          onChange: (next) => {
            latestDoc = next as unknown as Record<string, unknown>;
          },
        }),
      );
      try {
        await act(async () => {
          await flushPendingTimers();
        });
        assert.equal(mounted.container.querySelector(".block-toolbar"), null);
        assert.equal(
          mounted.container.querySelector(
            '.editor-bubble[data-bubble-context="mermaid"]',
          ),
          null,
        );

        const mmdEl = mounted.container.querySelector<HTMLElement>(
          '.kdoc-mermaid-block-editor[data-block-id="mmd_hover"]',
        )!;
        assert.ok(mmdEl, "mermaid block rendered");

        await act(async () => {
          dispatchMouseMove(mmdEl);
        });
        await act(async () => {
          await flushPendingTimers();
        });

        const bubble = mounted.container.querySelector<HTMLElement>(
          '.editor-bubble[data-bubble-context="mermaid"][data-hover-toolbar="true"]',
        );
        assert.ok(bubble, "hovering mermaid block shows mermaid bubble");
        assert.equal(
          mounted.container.querySelector(".block-toolbar"),
          null,
          "mermaid must not render legacy .block-toolbar",
        );
        const toolbar = bubble.querySelector<HTMLElement>(
          '.kdoc-mermaid-bubble[data-testid="mermaid-block-toolbar"]',
        );
        assert.ok(toolbar, "mermaid icon bubble inner toolbar rendered");
        assert.ok(
          !toolbar.textContent?.includes("Mermaid 图表"),
          "mermaid toolbar must use icon-only style without text title",
        );
        assert.ok(
          toolbar.querySelector('[aria-label="编辑源码"]'),
          "edit source icon button rendered",
        );
        assert.ok(
          toolbar.querySelector('[aria-label="转为代码块"]'),
          "convert to code block icon button rendered",
        );
        assert.ok(
          toolbar.querySelector('[aria-label="删除图表"]'),
          "delete diagram icon button rendered",
        );
        const fullscreenBtn = toolbar.querySelector<HTMLButtonElement>(
          '[data-testid="mermaid-fullscreen-btn"]',
        )!;
        assert.ok(fullscreenBtn, "mermaid fullscreen button rendered");
        assert.equal(fullscreenBtn.disabled, false);

        // 点击左对齐：仅修改该 mermaid 块
        const leftBtn = toolbar.querySelector<HTMLButtonElement>(
          '[data-mermaid-align="left"]',
        )!;
        await act(async () => {
          leftBtn.click();
        });
        await act(async () => {
          await flushPendingTimers();
        });
        assert.equal(leftBtn.getAttribute("aria-pressed"), "true");
        const contentAfterAlign = (
          latestDoc as {
            content?: Array<{ type: string; attrs?: Record<string, unknown> }>;
          } | null
        )?.content;
        assert.equal(
          contentAfterAlign?.find((n) => n.attrs?.id === "mmd_hover")?.attrs
            ?.align,
          "left",
        );

        // 点击全屏查看：打开 ImageLightbox 并渲染 Mermaid SVG
        await act(async () => {
          fullscreenBtn.click();
        });
        await act(async () => {
          await flushPendingTimers();
        });
        const lbMermaid = document.querySelector<HTMLElement>(
          "[data-lightbox-mermaid]",
        );
        assert.ok(lbMermaid, "lightbox mermaid container mounted");
        assert.ok(
          lbMermaid.querySelector("svg"),
          "lightbox rendered mermaid SVG",
        );

        // 离开 mermaid 块超过防抖延迟后隐藏 hover 工具栏
        const pMmd = mounted.container.querySelector<HTMLElement>(
          'p[data-block-id="p_mmd"]',
        )!;
        await act(async () => {
          dispatchMouseMove(pMmd);
          await sleep(240);
        });
        assert.equal(
          mounted.container.querySelector(
            '.editor-bubble[data-bubble-context="mermaid"][data-hover-toolbar="true"]',
          ),
          null,
          "hover mermaid bubble hides after leave delay",
        );
      } finally {
        mounted.unmount();
      }
    });
  }

  test("active non-empty text selection prevents hovered image from hijacking text bubble", async () => {
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const mounted = mount(
      React.createElement(KdocEditor, {
        value: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              attrs: { id: "p_sel" },
              content: [{ type: "text", text: "这是一段被选中的文字" }],
            },
            {
              type: "image",
              attrs: {
                id: "img_sel",
                src: SAMPLE_IMAGE_SRC,
                altText: "不被劫持",
              },
            },
          ],
        },
        editable: true,
        mode: "edit",
        imageSourceMode: "external-allowed",
        imageDisplay,
        attachmentDisplay,
        previewHost,
      }),
    );
    try {
      await act(async () => {
        await flushPendingTimers();
      });
      const pEl = mounted.container.querySelector<HTMLElement>(
        'p[data-block-id="p_sel"]',
      )!;
      const tiptap = mounted.container.querySelector<HTMLElement>(".tiptap")!;
      await act(async () => {
        tiptap.focus();
        const range = document.createRange();
        range.setStart(pEl.firstChild!, 0);
        range.setEnd(pEl.firstChild!, 4);
        const sel = win.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(
          new win.Event("selectionchange") as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const fig = mounted.container.querySelector<HTMLElement>(
        '.image-block[data-block-id="img_sel"] .image-figure',
      )!;
      await act(async () => {
        dispatchMouseMove(fig);
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        mounted.container.querySelector(
          '.editor-bubble[data-bubble-context="image"][data-hover-toolbar="true"]',
        ),
        null,
        "text selection bubble must not be hijacked by hovered image",
      );
    } finally {
      mounted.unmount();
    }
  });

  test("mermaid and image hover bubbles flip below when scrolled past top edge and stay centered", async () => {
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const canvas = document.createElement("div");
    canvas.className = "editor-canvas";
    document.body.appendChild(canvas);
    const canvasRect = {
      top: 100,
      bottom: 700,
      left: 0,
      right: 900,
      width: 900,
      height: 600,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    };
    Object.defineProperty(canvas, "getBoundingClientRect", {
      configurable: true,
      value: () => canvasRect,
    });
    const host = document.createElement("div");
    canvas.appendChild(host);
    const root = createRoot(host);
    const origOffsetWidth = Object.getOwnPropertyDescriptor(
      win.HTMLElement.prototype,
      "offsetWidth",
    );
    const origOffsetHeight = Object.getOwnPropertyDescriptor(
      win.HTMLElement.prototype,
      "offsetHeight",
    );
    Object.defineProperty(win.HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get() {
        return (this as HTMLElement).classList?.contains("editor-bubble")
          ? 240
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

    let pageTop = 200;
    const makeRect = (
      top: number,
      bottom: number,
      left: number,
      right: number,
    ) => ({
      top,
      bottom,
      left,
      right,
      width: right - left,
      height: bottom - top,
      x: left,
      y: top,
      toJSON: () => ({}),
    });

    try {
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            value: {
              type: "doc",
              content: [
                {
                  type: "mermaidBlock",
                  attrs: { id: "mmd_flip", code: SAMPLE_MERMAID },
                },
                {
                  type: "image",
                  attrs: {
                    id: "img_flip",
                    src: SAMPLE_IMAGE_SRC,
                    altText: "翻转测试图",
                  },
                },
              ],
            },
            editable: true,
            mode: "edit",
            imageSourceMode: "external-allowed",
            imageDisplay,
            attachmentDisplay,
            previewHost,
          }),
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const pageEl = host.querySelector<HTMLElement>(".kdoc-editor-shell")!;
      Object.defineProperty(pageEl, "getBoundingClientRect", {
        configurable: true,
        value: () => makeRect(pageTop, pageTop + 800, 0, 900),
      });

      const mmdEl = host.querySelector<HTMLElement>(
        '.kdoc-mermaid-block-editor[data-block-id="mmd_flip"]',
      )!;
      Object.defineProperty(mmdEl, "getBoundingClientRect", {
        configurable: true,
        value: () => makeRect(pageTop + 20, pageTop + 220, 100, 700),
      });
      Object.defineProperty(mmdEl, "getClientRects", {
        configurable: true,
        value: () => [makeRect(pageTop + 20, pageTop + 220, 100, 700)],
      });

      // 初始顶部空间充足：居中位于上方 (above)
      await act(async () => {
        dispatchMouseMove(mmdEl);
        await flushPendingTimers();
      });
      const mmdBubble = host.querySelector<HTMLElement>(
        '.editor-bubble[data-bubble-context="mermaid"]',
      )!;
      assert.ok(mmdBubble, "mermaid bubble mounted");
      assert.equal(mmdBubble.dataset.placement, "above");
      assert.equal(mmdBubble.style.left, "400px");

      // 向下滚动使顶部进入/超出可视区上沿，底部仍在视口内 -> 自动下移到底部 (below)
      pageTop = 90;
      await act(async () => {
        canvas.dispatchEvent(new win.Event("scroll") as unknown as Event);
        await flushPendingTimers();
      });
      assert.equal(mmdBubble.dataset.placement, "below");
      assert.equal(mmdBubble.style.left, "400px");

      // 同样验证图片块 hover 气泡滚动自动翻转
      pageTop = 200;
      const imgBlockEl = host.querySelector<HTMLElement>(
        '.image-block[data-block-id="img_flip"]',
      )!;
      const figEl = imgBlockEl.querySelector<HTMLElement>(".image-figure")!;
      Object.defineProperty(imgBlockEl, "getBoundingClientRect", {
        configurable: true,
        value: () => makeRect(pageTop + 20, pageTop + 220, 150, 650),
      });
      Object.defineProperty(imgBlockEl, "getClientRects", {
        configurable: true,
        value: () => [makeRect(pageTop + 20, pageTop + 220, 150, 650)],
      });
      Object.defineProperty(figEl, "getBoundingClientRect", {
        configurable: true,
        value: () => makeRect(pageTop + 20, pageTop + 220, 150, 650),
      });
      await act(async () => {
        dispatchMouseMove(figEl);
        await flushPendingTimers();
      });
      const imgBubble = host.querySelector<HTMLElement>(
        '.editor-bubble[data-bubble-context="image"]',
      )!;
      assert.ok(imgBubble, "image bubble mounted");
      assert.equal(imgBubble.dataset.placement, "above");
      assert.equal(imgBubble.style.left, "400px");

      pageTop = 90;
      await act(async () => {
        canvas.dispatchEvent(new win.Event("scroll") as unknown as Event);
        await flushPendingTimers();
      });
      assert.equal(imgBubble.dataset.placement, "below");
      assert.equal(imgBubble.style.left, "400px");
    } finally {
      if (origOffsetWidth) {
        Object.defineProperty(
          win.HTMLElement.prototype,
          "offsetWidth",
          origOffsetWidth,
        );
      }
      if (origOffsetHeight) {
        Object.defineProperty(
          win.HTMLElement.prototype,
          "offsetHeight",
          origOffsetHeight,
        );
      }
      act(() => root.unmount());
      canvas.remove();
    }
  });

  test("read-only and preview modes do not show hover write toolbars", async () => {
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    for (const props of [
      { editable: false, mode: "edit" as const },
      { editable: true, mode: "preview" as const },
    ]) {
      const mounted = mount(
        React.createElement(KdocEditor, {
          ...props,
          value: {
            type: "doc",
            content: [
              {
                type: "image",
                attrs: {
                  id: "img_ro",
                  src: SAMPLE_IMAGE_SRC,
                  altText: "只读图",
                },
              },
              {
                type: "mermaidBlock",
                attrs: {
                  id: "mmd_ro",
                  code: SAMPLE_MERMAID,
                },
              },
            ],
          },
          imageSourceMode: "external-allowed",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
      try {
        await act(async () => {
          await flushPendingTimers();
        });
        const fig = mounted.container.querySelector<HTMLElement>(
          '.image-block[data-block-id="img_ro"] .image-figure',
        )!;
        const mmd = mounted.container.querySelector<HTMLElement>(
          '.kdoc-mermaid-block-editor[data-block-id="mmd_ro"]',
        )!;
        await act(async () => {
          dispatchMouseMove(fig);
          await flushPendingTimers();
        });
        assert.equal(
          mounted.container.querySelector(
            '.editor-bubble[data-bubble-context="image"]',
          ),
          null,
        );
        await act(async () => {
          dispatchMouseMove(mmd);
          await flushPendingTimers();
        });
        assert.equal(mounted.container.querySelector(".block-toolbar"), null);
        assert.equal(
          mounted.container.querySelector(
            '.editor-bubble[data-bubble-context="mermaid"]',
          ),
          null,
        );
      } finally {
        mounted.unmount();
      }
    }
  });
});

describe("ImageLightbox dual-track resolution, cleanup, and race safety", () => {
  test("asset-only + resourceAdapter resolves custom scheme, omits version caliber unless explicit, and calls adapter release only", async () => {
    const spy = spyAssetPreviewRelease();
    const { assetPreviews, createImageDisplayRef } = CoreMod;
    assetPreviews.reset();
    let releaseCalls = 0;
    const customUrl = "mygo://asset/sha256-deadbeef";
    const adapter: KdocResourceAdapter = {
      imageSourceMode: "asset-only",
      allowedImageSchemes: ["mygo"],
      async resolveImage(ref) {
        assert.equal(ref.assetId, "ast_gota_1");
        return {
          status: "ready",
          src: customUrl,
          mediaType: "image/png",
          altText: "默认描述",
          release: () => {
            releaseCalls += 1;
          },
        };
      },
    };
    const imageDisplay = createImageDisplayRef(null, {
      imageSourceMode: "asset-only",
      allowedImageSchemes: ["mygo"],
      resourceAdapter: adapter,
    });

    try {
      const mounted = mount(
        React.createElement(LightboxMod.ImageLightbox, {
          target: {
            assetId: "ast_gota_1",
            blockId: "blk_gota_1",
          },
          imageDisplay,
          onClose: () => {},
        }),
      );
      try {
        await act(async () => {
          await flushPendingTimers();
        });
        const img = document.querySelector<HTMLImageElement>(
          ".image-lightbox-img",
        );
        assert.ok(img, "expected rendered lightbox <img>");
        assert.equal(img.getAttribute("src"), customUrl);
        assert.equal(img.alt, "默认描述");
        assert.equal(img.getAttribute("data-image-lightbox-version"), null);
        assert.equal(document.querySelector(".image-lightbox-fallback"), null);
        assert.equal(
          document.querySelector(".image-lightbox-caliber")?.textContent,
          "",
        );

        // 显式传入 caliberLabel 时照常显示
        mounted.rerender(
          React.createElement(LightboxMod.ImageLightbox, {
            target: {
              assetId: "ast_gota_1",
              blockId: "blk_gota_1",
              caliberLabel: "本地资源",
            },
            imageDisplay,
            onClose: () => {},
          }),
        );
        await act(async () => {
          await flushPendingTimers();
        });
        assert.equal(
          document.querySelector(".image-lightbox-caliber")?.textContent,
          "本地资源",
        );
      } finally {
        mounted.unmount();
      }
      // 首次挂载释放 1 次，rerender（caliberLabel 不在 effect 依赖中，无重新 resolve）保持累计 1 次
      assert.equal(releaseCalls, 1);
      assert.deepEqual(spy.calls, []);
    } finally {
      spy.restore();
      assetPreviews.reset();
    }
  });

  test("asset-only + resourceAdapter without release callback renders and closes cleanly", async () => {
    const spy = spyAssetPreviewRelease();
    const { assetPreviews, createImageDisplayRef } = CoreMod;
    assetPreviews.reset();
    const customUrl = "mygo://asset/sha256-norelease";
    const imageDisplay = createImageDisplayRef(null, {
      imageSourceMode: "asset-only",
      allowedImageSchemes: ["mygo"],
      resourceAdapter: {
        imageSourceMode: "asset-only",
        allowedImageSchemes: ["mygo"],
        async resolveImage() {
          return {
            status: "ready",
            src: customUrl,
            mediaType: "image/png",
            altText: "无释放回调图",
          };
        },
      },
    });
    try {
      const mounted = mount(
        React.createElement(LightboxMod.ImageLightbox, {
          target: { assetId: "ast_nr", blockId: "blk_nr" },
          imageDisplay,
          onClose: () => {},
        }),
      );
      try {
        await act(async () => {
          await flushPendingTimers();
        });
        const img = document.querySelector<HTMLImageElement>(
          ".image-lightbox-img",
        );
        assert.ok(img, "expected rendered lightbox <img>");
        assert.equal(img.getAttribute("src"), customUrl);
        assert.equal(
          document.querySelector(".image-lightbox-caliber")?.textContent,
          "",
        );
      } finally {
        mounted.unmount();
      }
      assert.deepEqual(spy.calls, []);
    } finally {
      spy.restore();
      assetPreviews.reset();
    }
  });

  test("KdocEditor end-to-end: asset-only + resourceAdapter image opens lightbox via hover button and releases on close", async () => {
    const spy = spyAssetPreviewRelease();
    const { assetPreviews } = CoreMod;
    assetPreviews.reset();
    const customUrl = "mygo://asset/sha256-e2e";
    let releaseCalls = 0;
    const adapter: KdocResourceAdapter = {
      imageSourceMode: "asset-only",
      allowedImageSchemes: ["mygo"],
      async resolveImage(ref) {
        assert.equal(ref.assetId, "ast_e2e_1");
        return {
          status: "ready",
          src: customUrl,
          mediaType: "image/png",
          altText: "宿主资源图",
          release: () => {
            releaseCalls += 1;
          },
        };
      },
    };
    const mounted = mount(
      React.createElement(KdocEditor, {
        imageSourceMode: "asset-only",
        allowedImageSchemes: ["mygo"],
        resourceAdapter: adapter,
        editable: true,
        mode: "edit",
        value: {
          type: "doc",
          content: [
            {
              type: "image",
              attrs: {
                id: "img_e2e_1",
                assetId: "ast_e2e_1",
                altText: "端到端预览图",
              },
            },
          ],
        },
      }),
    );
    try {
      await act(async () => {
        await flushPendingTimers();
      });
      const inlineImg = mounted.container.querySelector<HTMLImageElement>(
        '.image-block[data-block-id="img_e2e_1"] img.image-block-img',
      );
      assert.ok(inlineImg, "inline image rendered via resourceAdapter");
      assert.equal(inlineImg.getAttribute("src"), customUrl);

      const fig = mounted.container.querySelector<HTMLElement>(
        '.image-block[data-block-id="img_e2e_1"] .image-figure',
      )!;
      await act(async () => {
        dispatchMouseMove(fig);
        await flushPendingTimers();
      });
      const fullscreenBtn = mounted.container.querySelector<HTMLButtonElement>(
        '.editor-bubble[data-bubble-context="image"] [aria-label="全屏查看"]',
      )!;
      assert.ok(fullscreenBtn, "fullscreen button visible in hover bubble");

      const releasesBeforeOpen = releaseCalls;
      await act(async () => {
        fullscreenBtn.click();
        await flushPendingTimers();
      });
      const lbImg = document.querySelector<HTMLImageElement>(
        ".image-lightbox-img",
      );
      assert.ok(lbImg, "lightbox image rendered");
      assert.equal(lbImg.getAttribute("src"), customUrl);
      assert.equal(lbImg.alt, "端到端预览图");
      assert.equal(document.querySelector(".image-lightbox-fallback"), null);
      assert.equal(
        document.querySelector(".image-lightbox-caliber")?.textContent,
        "",
      );

      const closeBtn = document.querySelector<HTMLButtonElement>(
        ".image-lightbox-close",
      )!;
      await act(async () => {
        closeBtn.click();
        await flushPendingTimers();
      });
      assert.equal(document.querySelector(".image-lightbox-img"), null);
      assert.equal(releaseCalls, releasesBeforeOpen + 1);
      assert.deepEqual(spy.calls, []);
    } finally {
      mounted.unmount();
      spy.restore();
      assetPreviews.reset();
    }
  });

  test("assetService keeps pinned and latest version calibers and releases assetPreviews key on close", async () => {
    const spy = spyAssetPreviewRelease();
    const { assetPreviews, createImageDisplayRef } = CoreMod;
    assetPreviews.reset();
    try {
      const imageDisplay = createImageDisplayRef(
        createMockAssetService({ currentVersion: 5 }),
      );
      imageDisplay.current.record.pin("blk-pin", "ast-pin", 2);

      // 1) pinned 版本
      const pinnedMounted = mount(
        React.createElement(LightboxMod.ImageLightbox, {
          target: { assetId: "ast-pin", blockId: "blk-pin" },
          imageDisplay,
          onClose: () => {},
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });
      const pinnedImg = document.querySelector<HTMLImageElement>(
        ".image-lightbox-img",
      );
      assert.ok(pinnedImg, "pinned image rendered");
      assert.ok(pinnedImg.getAttribute("src")?.startsWith("blob:"));
      assert.equal(pinnedImg.getAttribute("data-image-lightbox-version"), "2");
      assert.equal(
        document.querySelector(".image-lightbox-caliber")?.textContent,
        "素材版本 v2（本次所选）",
      );
      assert.ok(assetPreviews.peek("ast-pin:2"), "entry held while open");
      pinnedMounted.unmount();
      assert.deepEqual(spy.calls, ["ast-pin:2"]);
      assert.equal(assetPreviews.peek("ast-pin:2"), undefined);

      // 2) 最新版本口径（未 pin）
      spy.calls.length = 0;
      const latestMounted = mount(
        React.createElement(LightboxMod.ImageLightbox, {
          target: { assetId: "ast-latest", blockId: "blk-latest" },
          imageDisplay,
          onClose: () => {},
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });
      const latestImg = document.querySelector<HTMLImageElement>(
        ".image-lightbox-img",
      );
      assert.ok(latestImg, "latest image rendered");
      assert.ok(latestImg.getAttribute("src")?.startsWith("blob:"));
      assert.equal(latestImg.getAttribute("data-image-lightbox-version"), "5");
      assert.equal(
        document.querySelector(".image-lightbox-caliber")?.textContent,
        "素材版本 v5（最新版本口径）",
      );
      assert.ok(assetPreviews.peek("ast-latest:5"), "entry held while open");
      latestMounted.unmount();
      assert.deepEqual(spy.calls, ["ast-latest:5"]);
      assert.equal(assetPreviews.peek("ast-latest:5"), undefined);
    } finally {
      spy.restore();
      assetPreviews.reset();
    }
  });

  test("directSrc drawing SVG and external-allowed image preserve caliberLabel and lightSurface", async () => {
    const { createImageDisplayRef } = CoreMod;
    const assetOnlyWithoutService = createImageDisplayRef(null, {
      imageSourceMode: "asset-only",
      resourceAdapter: {
        imageSourceMode: "asset-only",
        async resolveImage() {
          throw new Error("directSrc must bypass resolveImageNodeDisplay");
        },
      },
    });
    const drawingMounted = mount(
      React.createElement(LightboxMod.ImageLightbox, {
        target: {
          assetId: "drw_1",
          blockId: "blk-drw",
          directSrc: SAMPLE_IMAGE_SRC,
          altText: "架构画板",
          caliberLabel: "画板版本 v3",
          lightSurface: true,
        },
        imageDisplay: assetOnlyWithoutService,
        onClose: () => {},
      }),
    );
    try {
      await act(async () => {
        await flushPendingTimers();
      });
      const img = document.querySelector<HTMLImageElement>(
        ".image-lightbox-img",
      );
      assert.ok(img, "drawing SVG rendered");
      assert.equal(img.getAttribute("src"), SAMPLE_IMAGE_SRC);
      assert.ok(img.classList.contains("image-lightbox-img-surface"));
      assert.equal(img.getAttribute("data-image-lightbox-version"), null);
      assert.equal(
        document.querySelector(".image-lightbox-caliber")?.textContent,
        "画板版本 v3",
      );
    } finally {
      drawingMounted.unmount();
    }

    // external-allowed 外部图片经 KdocEditor hover 打开 Lightbox
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const editorMounted = mount(
      React.createElement(KdocEditor, {
        imageSourceMode: "external-allowed",
        imageDisplay,
        attachmentDisplay,
        previewHost,
        editable: true,
        mode: "edit",
        value: {
          type: "doc",
          content: [
            {
              type: "image",
              attrs: {
                id: "img_ext_lb",
                src: SAMPLE_IMAGE_SRC,
                altText: "外部图片预览",
              },
            },
          ],
        },
      }),
    );
    try {
      await act(async () => {
        await flushPendingTimers();
      });
      const fig = editorMounted.container.querySelector<HTMLElement>(
        '.image-block[data-block-id="img_ext_lb"] .image-figure',
      )!;
      await act(async () => {
        dispatchMouseMove(fig);
        await flushPendingTimers();
      });
      const fullscreenBtn =
        editorMounted.container.querySelector<HTMLButtonElement>(
          '.editor-bubble[data-bubble-context="image"] [aria-label="全屏查看"]',
        )!;
      await act(async () => {
        fullscreenBtn.click();
        await flushPendingTimers();
      });
      const lbImg = document.querySelector<HTMLImageElement>(
        ".image-lightbox-img",
      );
      assert.ok(lbImg, "external image rendered in lightbox");
      assert.equal(
        lbImg.classList.contains("image-lightbox-img-surface"),
        false,
      );
      assert.equal(
        document.querySelector(".image-lightbox-caliber")?.textContent,
        "外部图片",
      );
    } finally {
      editorMounted.unmount();
    }
  });

  test("resourceAdapter error statuses render corresponding fallbacks without <img>", async () => {
    const { createImageDisplayRef } = CoreMod;
    const cases: Array<{
      status: "denied" | "unavailable" | "failed";
      expected: string;
    }> = [
      { status: "denied", expected: "图片需要登录或当前账号无访问权限" },
      { status: "unavailable", expected: "素材不存在或不可见" },
      { status: "failed", expected: "图片加载失败" },
    ];
    for (const c of cases) {
      const imageDisplay = createImageDisplayRef(null, {
        imageSourceMode: "asset-only",
        resourceAdapter: {
          imageSourceMode: "asset-only",
          async resolveImage() {
            return { status: c.status };
          },
        },
      });
      const mounted = mount(
        React.createElement(LightboxMod.ImageLightbox, {
          target: { assetId: `ast_${c.status}`, blockId: `blk_${c.status}` },
          imageDisplay,
          onClose: () => {},
        }),
      );
      try {
        await act(async () => {
          await flushPendingTimers();
        });
        assert.equal(document.querySelector(".image-lightbox-img"), null);
        assert.equal(
          document.querySelector(".image-lightbox-fallback")?.textContent,
          c.expected,
        );
      } finally {
        mounted.unmount();
      }
    }
  });

  test("resourceAdapter target switching prevents stale state races and releases every handle cleanly", async () => {
    const spy = spyAssetPreviewRelease();
    const { assetPreviews, createImageDisplayRef } = CoreMod;
    assetPreviews.reset();

    const deferredA = createDeferred<{
      status: "ready";
      src: string;
      mediaType: string;
      release: () => void;
    }>();
    const deferredB = createDeferred<{
      status: "ready";
      src: string;
      mediaType: string;
      release: () => void;
    }>();
    let releaseA = 0;
    let releaseB = 0;
    let releaseC = 0;

    const imageDisplay = createImageDisplayRef(null, {
      imageSourceMode: "asset-only",
      allowedImageSchemes: ["mygo"],
      resourceAdapter: {
        imageSourceMode: "asset-only",
        allowedImageSchemes: ["mygo"],
        async resolveImage(ref) {
          if (ref.assetId === "ast_A") return deferredA.promise;
          if (ref.assetId === "ast_B") return deferredB.promise;
          return {
            status: "ready",
            src: "mygo://asset/sha256-c",
            mediaType: "image/png",
            release: () => {
              releaseC += 1;
            },
          };
        },
      },
    });

    try {
      const mounted = mount(
        React.createElement(LightboxMod.ImageLightbox, {
          target: { assetId: "ast_A", blockId: "blk_A" },
          imageDisplay,
          onClose: () => {},
        }),
      );
      try {
        // A 未完成时切换到 B
        mounted.rerender(
          React.createElement(LightboxMod.ImageLightbox, {
            target: { assetId: "ast_B", blockId: "blk_B" },
            imageDisplay,
            onClose: () => {},
          }),
        );
        // 先 resolve B
        await act(async () => {
          deferredB.resolve({
            status: "ready",
            src: "mygo://asset/sha256-b",
            mediaType: "image/png",
            release: () => {
              releaseB += 1;
            },
          });
          await flushPendingTimers();
        });
        assert.equal(
          document
            .querySelector<HTMLImageElement>(".image-lightbox-img")
            ?.getAttribute("src"),
          "mygo://asset/sha256-b",
        );

        // 后 resolve 过期的 A：必须立即释放 A，且不得覆盖 B
        await act(async () => {
          deferredA.resolve({
            status: "ready",
            src: "mygo://asset/sha256-a",
            mediaType: "image/png",
            release: () => {
              releaseA += 1;
            },
          });
          await flushPendingTimers();
        });
        assert.equal(releaseA, 1);
        assert.equal(releaseB, 0);
        assert.equal(
          document
            .querySelector<HTMLImageElement>(".image-lightbox-img")
            ?.getAttribute("src"),
          "mygo://asset/sha256-b",
        );

        // 已加载 B 后切换到 C：立即释放 B
        mounted.rerender(
          React.createElement(LightboxMod.ImageLightbox, {
            target: { assetId: "ast_C", blockId: "blk_C" },
            imageDisplay,
            onClose: () => {},
          }),
        );
        assert.equal(releaseB, 1);
        await act(async () => {
          await flushPendingTimers();
        });
        assert.equal(
          document
            .querySelector<HTMLImageElement>(".image-lightbox-img")
            ?.getAttribute("src"),
          "mygo://asset/sha256-c",
        );
      } finally {
        mounted.unmount();
      }
      assert.equal(releaseC, 1);
      assert.deepEqual(spy.calls, []);
    } finally {
      spy.restore();
      assetPreviews.reset();
    }
  });

  test("assetService unmounting while content request is in flight releases acquired preview once settled", async () => {
    const spy = spyAssetPreviewRelease();
    const { assetPreviews, createImageDisplayRef } = CoreMod;
    assetPreviews.reset();
    const deferredContent = createDeferred<{
      mediaType: string;
      content: string;
    }>();
    try {
      const imageDisplay = createImageDisplayRef(
        createMockAssetService({
          currentVersion: 1,
          onGetContent: () => deferredContent.promise,
        }),
      );
      const mounted = mount(
        React.createElement(LightboxMod.ImageLightbox, {
          target: { assetId: "ast-race", blockId: "blk-race" },
          imageDisplay,
          onClose: () => {},
        }),
      );
      await act(async () => {
        await flushPendingTimers();
      });
      mounted.unmount();
      assert.deepEqual(spy.calls, []);

      await act(async () => {
        deferredContent.resolve({
          mediaType: "image/png",
          content: PNG_1X1_BASE64,
        });
        await flushPendingTimers();
      });
      assert.deepEqual(spy.calls, ["ast-race:1"]);
      assert.equal(assetPreviews.peek("ast-race:1"), undefined);
    } finally {
      spy.restore();
      assetPreviews.reset();
    }
  });
});
