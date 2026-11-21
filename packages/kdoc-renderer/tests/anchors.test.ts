// The reader's same-document jump must be visible: revealKdocAnchor moves
// focus to the exact block and marks it briefly, then clears the presentation
// class without leaving any state on the published HTML.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { revealKdocAnchor } from "../src/index.ts";

test("revealKdocAnchor focuses the block and applies a transient highlight", async () => {
  const window = new Window({ url: "http://reader.example.test/" });
  const target = window.document.createElement("p");
  target.id = "anchor-block";
  target.textContent = "Anchor target";
  window.document.body.appendChild(target);
  if (typeof target.scrollIntoView !== "function")
    target.scrollIntoView = () => {};

  revealKdocAnchor(target as unknown as HTMLElement);
  assert.equal(window.document.activeElement, target);
  assert.equal(target.classList.contains("kdoc-anchor-highlight"), true);

  await new Promise((resolve) => window.setTimeout(resolve, 2500));
  assert.equal(target.classList.contains("kdoc-anchor-highlight"), false);
  assert.equal(target.getAttribute("tabindex"), "-1");
});
