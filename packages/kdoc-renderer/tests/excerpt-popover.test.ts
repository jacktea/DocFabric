// ADR-055 excerpt popover interaction contract: keyboard focus, click and tap
// open the layer; hover stays a visual affordance only, so a pointer crossing
// the marker cannot trap or close the layer before its actions are reached.
// Escape and an outside click close it and focus returns to the marker without
// scrolling. Runs against happy-dom so the behaviour is exercised without a
// browser harness (P3-T036 owns the real-browser pass).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import {
  attachExcerptPopovers,
  positionKdocPopover,
  renderKdocHtml,
  repositionOpenKdocPopovers,
  type KDocNode,
} from "../src/index.ts";

let window: Window;

before(() => {
  window = new Window({ url: "http://reader.example.test/" });
});

const body: KDocNode[] = [
  {
    type: "documentRef",
    id: "ref-1",
    attrs: { documentId: "doc-target", blockId: "b-1" },
  },
];

function mount(): {
  container: HTMLElement;
  marker: HTMLButtonElement;
  popover: HTMLElement;
  cleanup: () => void;
} {
  const container = window.document.createElement("div");
  container.className = "kdoc-body";
  container.innerHTML = renderKdocHtml(body, {
    context: {
      resolveExcerpt: () => ({
        available: true,
        target: {
          documentId: "doc-target",
          revision: 2,
          locale: "en",
          title: "Target",
          blockId: "b-1",
          content: [
            {
              type: "paragraph",
              id: "b-1",
              content: [{ type: "text", text: "Frozen body" }],
            },
          ],
        },
      }),
    },
  });
  window.document.body.innerHTML = "";
  window.document.body.appendChild(container);
  const marker =
    container.querySelector<HTMLButtonElement>(".kdoc-ref-marker")!;
  const popover = container.querySelector<HTMLElement>(".kdoc-ref-popover")!;
  return {
    container,
    marker,
    popover,
    cleanup: attachExcerptPopovers(container),
  };
}

const click = (element: Element) =>
  element.dispatchEvent(
    new window.MouseEvent("click", { bubbles: true, cancelable: true }),
  ) as unknown as boolean;

test("click opens and closes the excerpt layer with aria-expanded", () => {
  const { marker, popover, cleanup } = mount();
  try {
    assert.equal(popover.hidden, true);
    assert.equal(marker.getAttribute("aria-expanded"), "false");
    click(marker);
    assert.equal(popover.hidden, false);
    assert.equal(marker.getAttribute("aria-expanded"), "true");
    click(marker);
    assert.equal(popover.hidden, true);
    assert.equal(marker.getAttribute("aria-expanded"), "false");
  } finally {
    cleanup();
  }
});

test("keyboard focus opens the layer and focusout closes it", () => {
  const { marker, popover, cleanup } = mount();
  try {
    marker.focus();
    marker.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
    assert.equal(popover.hidden, false);
    assert.equal(marker.getAttribute("aria-expanded"), "true");
    marker.dispatchEvent(
      new window.FocusEvent("focusout", {
        bubbles: true,
        relatedTarget: window.document.body,
      }),
    );
    assert.equal(popover.hidden, true);
  } finally {
    cleanup();
  }
});

test("tap opens even when focusin lands before the synthesized click", () => {
  // Real touch: pointerdown → touchend → focusin → click are separate tasks.
  // The click must open the layer instead of closing the focus-opened one.
  const { marker, popover, cleanup } = mount();
  try {
    marker.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
    marker.focus();
    marker.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
    click(marker);
    assert.equal(popover.hidden, false);
    assert.equal(marker.getAttribute("aria-expanded"), "true");
    // A second tap closes it.
    marker.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
    click(marker);
    assert.equal(popover.hidden, true);
    assert.equal(marker.getAttribute("aria-expanded"), "false");
  } finally {
    cleanup();
  }
});

test("Escape closes the layer and returns focus to the marker", () => {
  const { marker, popover, cleanup } = mount();
  try {
    click(marker);
    assert.equal(popover.hidden, false);
    window.document.dispatchEvent(
      new window.KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.equal(popover.hidden, true);
    assert.ok(window.document.activeElement === marker);
  } finally {
    cleanup();
  }
});

test("the close button closes the layer and restores marker focus", () => {
  const { container, marker, popover, cleanup } = mount();
  try {
    click(marker);
    const close = container.querySelector<HTMLElement>(
      "[data-kdoc-ref-close]",
    )!;
    click(close);
    assert.equal(popover.hidden, true);
    assert.ok(window.document.activeElement === marker);
  } finally {
    cleanup();
  }
});

test("an outside click closes the layer", () => {
  const { marker, popover, cleanup } = mount();
  try {
    click(marker);
    assert.equal(popover.hidden, false);
    click(window.document.body);
    assert.equal(popover.hidden, true);
  } finally {
    cleanup();
  }
});

test("hover neither opens nor closes the layer", () => {
  const { marker, popover, cleanup } = mount();
  try {
    marker.dispatchEvent(new window.MouseEvent("mouseover", { bubbles: true }));
    assert.equal(popover.hidden, true, "hover is not an opener");
    click(marker);
    assert.equal(popover.hidden, false);
    // Moving away from the marker must not close a click-opened layer: the
    // pointer needs to travel across the gap to reach the popover actions.
    marker.dispatchEvent(
      new window.MouseEvent("mouseout", {
        bubbles: true,
        relatedTarget: window.document.body,
      }),
    );
    assert.equal(popover.hidden, false);
  } finally {
    cleanup();
  }
});

test("opening clamps a fixed layer inside the viewport and closing resets it", () => {
  const { marker, popover, container, cleanup } = mount();
  try {
    marker.getBoundingClientRect = () =>
      ({
        x: 900,
        y: 720,
        left: 900,
        top: 720,
        right: 960,
        bottom: 752,
        width: 60,
        height: 32,
        toJSON: () => ({}),
      }) as DOMRect;
    click(marker);
    assert.equal(popover.hidden, false);
    assert.equal(popover.style.position, "fixed");
    assert.ok(parseFloat(popover.style.left) < 900, "left edge is clamped");
    assert.ok(parseFloat(popover.style.width) <= 560);
    assert.ok(parseFloat(popover.style.maxHeight) > 0);
    // The marker sits near the viewport bottom, so the layer flips above it.
    assert.ok(popover.style.bottom, "flipped above the marker");
    assert.equal(
      popover.style.top,
      "auto",
      "the stylesheet's class top must not win over the flipped bottom",
    );
    click(container.querySelector("[data-kdoc-ref-close]")!);
    assert.equal(popover.style.position, "");
  } finally {
    cleanup();
  }
});

test("scrolling repositions the layer and closes it when the marker leaves", () => {
  const { container, marker, popover, cleanup } = mount();
  const rect = (top: number, bottom: number) => () =>
    ({
      x: 40,
      y: top,
      left: 40,
      top,
      right: 120,
      bottom,
      width: 80,
      height: bottom - top,
      toJSON: () => ({}),
    }) as DOMRect;
  try {
    marker.getBoundingClientRect = rect(100, 130);
    click(marker);
    assert.equal(popover.hidden, false);
    repositionOpenKdocPopovers(container);
    assert.equal(popover.hidden, false, "visible markers stay open");
    assert.equal(popover.style.position, "fixed");
    assert.equal(marker.getAttribute("aria-expanded"), "true");

    marker.getBoundingClientRect = rect(-200, -170);
    repositionOpenKdocPopovers(container);
    assert.equal(popover.hidden, true, "off-screen markers close their layer");
    assert.equal(marker.getAttribute("aria-expanded"), "false");
    assert.equal(popover.style.position, "");
  } finally {
    cleanup();
  }
});

test("positionKdocPopover keeps a top marker below and inside margins", () => {
  const container = window.document.createElement("div");
  const popover = window.document.createElement("div");
  const marker = window.document.createElement("button");
  container.append(marker, popover);
  window.document.body.appendChild(container);
  marker.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 40,
      left: 0,
      top: 40,
      right: 80,
      bottom: 70,
      width: 80,
      height: 30,
      toJSON: () => ({}),
    }) as DOMRect;
  popover.hidden = false;
  positionKdocPopover(popover, marker);
  assert.equal(popover.style.position, "fixed");
  assert.equal(popover.style.left, "8px");
  assert.equal(popover.style.top, "76px");
  assert.equal(popover.style.bottom, "auto");
  container.remove();
});

test("clicks inside the open layer do not close it", () => {
  const { container, marker, popover, cleanup } = mount();
  try {
    click(marker);
    const openLink = window.document.createElement("a");
    openLink.href = "/en/target";
    popover.querySelector(".kdoc-ref-popover-body")!.append(openLink);
    click(openLink);
    assert.equal(popover.hidden, false);
    assert.ok(container.contains(openLink));
  } finally {
    cleanup();
  }
});

test("cleanup detaches every listener", () => {
  const { marker, popover, cleanup } = mount();
  cleanup();
  click(marker);
  assert.equal(popover.hidden, true);
});
