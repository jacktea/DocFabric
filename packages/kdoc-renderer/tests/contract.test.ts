import { test } from "node:test";
import assert from "node:assert/strict";
import {
  borderCss,
  cellBackgroundStyle,
  cellWidthStyle,
  clampDragWidth,
  colorWithOpacity,
  cssRgba,
  highlightBackgroundStyle,
  isResolvedColwidth,
  isUnsetOrPartialColwidth,
  safeHref,
  spannedAttribute,
} from "../src/index.ts";

test("colors and opacity stay inside the contract", () => {
  assert.equal(cssRgba("#ff8000", 50), "rgba(255, 128, 0, 0.5)");
  assert.equal(colorWithOpacity("#ff8000", 100), "#ff8000");
  assert.equal(colorWithOpacity("#ff8000", 40), "rgba(255, 128, 0, 0.4)");
  assert.equal(highlightBackgroundStyle(null), null);
  assert.equal(highlightBackgroundStyle({}), null);
  assert.equal(
    highlightBackgroundStyle({ color: "#00ff00" }),
    "background-color: #00ff00",
  );
  assert.equal(
    highlightBackgroundStyle({ opacity: 50 }),
    "background-color: rgba(254, 240, 138, 0.5)",
  );
});

test("border declarations: unset, none, explicit and opaque", () => {
  assert.equal(borderCss({}), null);
  assert.equal(borderCss({ borderStyle: "none" }), "border: none");
  assert.equal(
    borderCss({ borderStyle: "dashed", borderWidth: 2 }),
    "border: 2px dashed #d8dbe7",
  );
  assert.equal(
    borderCss({
      borderStyle: "solid",
      borderWidth: 8,
      borderColor: "#aabbcc",
      borderOpacity: 25,
    }),
    "border: 8px solid rgba(170, 187, 204, 0.25)",
  );
});

test("table width and paint helpers reject non-contract values", () => {
  assert.equal(isResolvedColwidth([120, 80]), true);
  assert.equal(isResolvedColwidth([]), false);
  assert.equal(isResolvedColwidth([120, 0]), false);
  assert.equal(isResolvedColwidth([120, null]), false);
  assert.equal(cellWidthStyle([120, 80]), "width: 200px");
  assert.equal(cellWidthStyle([120, null]), null);
  assert.equal(
    cellBackgroundStyle("#abcdef", 50),
    "background-color: rgba(171, 205, 239, 0.5)",
  );
  assert.equal(cellBackgroundStyle("#abc"), null);
  assert.equal(spannedAttribute(1), undefined);
  assert.equal(spannedAttribute(2), 2);
  assert.equal(spannedAttribute(1001), undefined);
  assert.equal(clampDragWidth(10), 70);
  assert.equal(clampDragWidth(3000), 2000);
});

test("partial editor colwidth is recognized but unresolved values are not", () => {
  assert.equal(isUnsetOrPartialColwidth([120, null]), true);
  assert.equal(isUnsetOrPartialColwidth([120, 0]), true);
  assert.equal(isUnsetOrPartialColwidth([120, 80]), false);
  assert.equal(isUnsetOrPartialColwidth("120"), false);
});

test("link allowlist is one rule for every surface", () => {
  assert.equal(
    safeHref("https://example.com/a?b=1"),
    "https://example.com/a?b=1",
  );
  assert.equal(safeHref("http://example.com"), "http://example.com");
  assert.equal(safeHref("mailto:docs@example.com"), "mailto:docs@example.com");
  assert.equal(safeHref("#section-1"), "#section-1");
  assert.equal(safeHref("javascript:alert(1)"), null);
  assert.equal(safeHref("data:text/html,<script>"), null);
  assert.equal(safeHref("../../etc/passwd"), null);
  assert.equal(safeHref(42), null);
});
