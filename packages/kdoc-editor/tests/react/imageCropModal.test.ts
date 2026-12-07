import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

let win: Window;
let ImageCropModal: typeof import("../../src/react/chrome/ImageCropModal.tsx").ImageCropModal;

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
  ({ ImageCropModal } =
    await import("../../dist/react/chrome/ImageCropModal.js"));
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

describe("ImageCropModal visual system", () => {
  test("renders as the standard 2xl panel dialog with header/body/footer and segmented ratios", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    let root: Root;
    let closeCalls = 0;
    try {
      act(() => {
        root = createRoot(container);
        root.render(
          React.createElement(ImageCropModal, {
            target: { assetId: "ast_test", blockId: "blk_img" },
            onClose: () => {
              closeCalls += 1;
            },
            onCropComplete: () => {},
          }),
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      assert.ok(dialog, "crop dialog should mount");
      assert.equal(dialog.getAttribute("data-layout"), "panel");
      assert.ok(
        dialog.classList.contains("kdoc-ui-dialog-content--size-2xl"),
        "crop dialog uses the 672px 2xl panel width",
      );
      assert.equal(
        dialog.querySelector(".kdoc-ui-dialog-title")?.textContent,
        "裁剪图片",
      );
      assert.equal(
        dialog.querySelector(".kdoc-ui-dialog-description"),
        null,
        "header stays compact; the explanation lives in a help tip",
      );
      const helpTrigger = dialog.querySelector<HTMLButtonElement>(
        ".kdoc-crop-help-trigger",
      );
      assert.ok(helpTrigger, "help trigger should sit next to the title");
      assert.equal(helpTrigger.getAttribute("aria-label"), "查看裁剪说明");
      const helpTip = dialog.querySelector<HTMLElement>(".kdoc-crop-help-tip");
      assert.ok(helpTip, "help tip should be rendered inside the header");
      assert.equal(helpTip.getAttribute("role"), "tooltip");
      assert.equal(
        helpTrigger.getAttribute("aria-describedby"),
        helpTip.id,
        "the help trigger must describe the tip for assistive tech",
      );
      assert.match(helpTip.textContent ?? "", /裁剪框|裁剪结果/);
      assert.ok(
        dialog.querySelector(".kdoc-ui-dialog-close"),
        "standard header close button should exist",
      );

      const ratioButtons = [
        ...dialog.querySelectorAll<HTMLButtonElement>(".kdoc-crop-ratio"),
      ];
      assert.deepEqual(
        ratioButtons.map((button) => button.textContent?.trim()),
        ["自由", "1:1", "4:3", "16:9"],
      );
      assert.equal(ratioButtons[0]?.getAttribute("aria-pressed"), "true");
      assert.equal(
        document.activeElement,
        ratioButtons[0],
        "initial focus lands on the first ratio button, not the help tip",
      );
      await act(async () => {
        ratioButtons[2]?.click();
      });
      assert.equal(ratioButtons[2]?.getAttribute("aria-pressed"), "true");
      assert.equal(ratioButtons[0]?.getAttribute("aria-pressed"), "false");

      const stage = dialog.querySelector<HTMLElement>(".kdoc-crop-stage");
      assert.ok(stage, "crop stage should render inside the dialog body");
      assert.match(
        stage.textContent ?? "",
        /正在加载图片/,
        "loading state stays inside the media stage",
      );

      const footer = dialog.querySelector<HTMLElement>(
        ".kdoc-ui-dialog-footer",
      );
      assert.ok(footer, "standard footer with divider should exist");
      const footerButtons = [
        ...footer.querySelectorAll<HTMLButtonElement>("button"),
      ].map((button) => button.textContent?.trim());
      assert.deepEqual(footerButtons, ["取消", "应用裁剪"]);
      const applyButton = [
        ...footer.querySelectorAll<HTMLButtonElement>("button"),
      ].find((button) => button.textContent?.trim() === "应用裁剪");
      assert.equal(
        applyButton?.disabled,
        true,
        "apply stays disabled until the image resolves",
      );

      await act(async () => {
        dialog
          .querySelector<HTMLButtonElement>(".kdoc-ui-dialog-close")
          ?.click();
      });
      assert.equal(closeCalls, 1);
    } finally {
      await act(async () => {
        root?.unmount();
      });
      container.remove();
      document.body.innerHTML = "";
    }
  });
});
