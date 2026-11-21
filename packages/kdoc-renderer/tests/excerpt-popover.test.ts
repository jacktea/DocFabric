// ADR-055 excerpt popover interaction contract: hover, keyboard focus, click
// and tap open the layer; Escape and an outside click close it and focus
// returns to the marker. Runs against happy-dom so the behaviour is exercised
// without a browser harness (P3-T036 owns the real-browser pass).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import {
  attachExcerptPopovers,
  renderKdocHtml,
  type KDocNode,
} from "../src/index.ts";

let window: Window;

before(() => {
  window = new Window({ url: "http://reader.example.test/" });
  // The helper only reads matchMedia from globalThis; happy-dom answers the
  // fine-pointer query with `false`, keeping hover active for the test.
  (globalThis as unknown as { matchMedia: Window["matchMedia"] }).matchMedia =
    window.matchMedia.bind(window);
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
    assert.equal(window.document.activeElement, marker);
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
    assert.equal(window.document.activeElement, marker);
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

test("hover opens for fine pointers and leaving closes unless focused", () => {
  const { marker, popover, cleanup } = mount();
  try {
    marker.dispatchEvent(new window.MouseEvent("mouseover", { bubbles: true }));
    assert.equal(popover.hidden, false);
    // Hover-then-click keeps the layer open for pointer users.
    click(marker);
    assert.equal(popover.hidden, false);
    marker.dispatchEvent(
      new window.MouseEvent("mouseout", {
        bubbles: true,
        relatedTarget: window.document.body,
      }),
    );
    assert.equal(popover.hidden, true);

    marker.dispatchEvent(new window.MouseEvent("mouseover", { bubbles: true }));
    marker.focus();
    marker.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
    marker.dispatchEvent(
      new window.MouseEvent("mouseout", {
        bubbles: true,
        relatedTarget: window.document.body,
      }),
    );
    assert.equal(popover.hidden, false, "focus keeps the layer open");
  } finally {
    cleanup();
  }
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
