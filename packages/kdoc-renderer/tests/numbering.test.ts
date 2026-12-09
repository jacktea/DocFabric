import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeHeadingNumbers,
  formatOrderedMarker,
  renderKdocHtml,
  type KDocNode,
} from "../src/index.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const styles = fs.readFileSync(
  path.resolve(__dirname, "../src/styles.css"),
  "utf8",
);

const text = (value: string): KDocNode => ({ type: "text", text: value });
const heading = (
  id: string,
  level: number,
  label: string,
  extra?: { numbering?: boolean; numberingStart?: number },
): KDocNode => ({
  type: "heading",
  id,
  attrs: {
    level,
    ...(extra?.numbering !== undefined ? { numbering: extra.numbering } : {}),
    ...(extra?.numberingStart !== undefined
      ? { numberingStart: extra.numberingStart }
      : {}),
  },
  content: [text(label)],
});

test("formatOrderedMarker cycles decimal -> lower-alpha -> lower-roman every 3 depths", () => {
  assert.equal(formatOrderedMarker(1, 0), "1.");
  assert.equal(formatOrderedMarker(12, 0), "12.");
  assert.equal(formatOrderedMarker(1, 1), "a.");
  assert.equal(formatOrderedMarker(26, 1), "z.");
  assert.equal(formatOrderedMarker(27, 1), "aa.");
  assert.equal(formatOrderedMarker(53, 1), "ba.");
  assert.equal(formatOrderedMarker(1, 2), "i.");
  assert.equal(formatOrderedMarker(4, 2), "iv.");
  assert.equal(formatOrderedMarker(9, 2), "ix.");
  assert.equal(formatOrderedMarker(1994, 2), "mcmxciv.");
  assert.equal(formatOrderedMarker(2, 3), "2.");
  assert.equal(formatOrderedMarker(3, 4), "c.");
  assert.equal(formatOrderedMarker(5, 5), "v.");
});

test("computeHeadingNumbers computes 6-level hierarchical numbers with numberingStart overrides and unnumbered skips", () => {
  const unnumberedNoId: KDocNode = {
    type: "heading",
    attrs: { level: 2 },
    content: [text("Skipped")],
  };
  const numberedNoId: KDocNode = {
    type: "heading",
    attrs: { level: 3, numbering: true },
    content: [text("NoId")],
  };
  const nodes: KDocNode[] = [
    unnumberedNoId,
    heading("h1", 1, "One", { numbering: true }),
    heading("h2-skip", 2, "Plain H2"),
    heading("h2-a", 2, "One.One", { numbering: true }),
    numberedNoId,
    heading("h2-b", 2, "One.Two", { numbering: true }),
    heading("h3-b", 3, "One.Two.One", { numbering: true }),
    heading("h1-b", 1, "Two", { numbering: true }),
    heading("h2-custom", 2, "Two.Five", {
      numbering: true,
      numberingStart: 5,
    }),
    heading("h2-next", 2, "Two.Six", { numbering: true }),
    {
      type: "callout",
      id: "c-1",
      attrs: { kind: "info" },
      content: [heading("h3-callout", 3, "Nested", { numbering: true })],
    },
    {
      type: "codeBlock",
      id: "code-1",
      attrs: { language: "md" },
      content: [text("# Ignored")],
    },
  ];

  const numbers = computeHeadingNumbers(nodes);
  assert.equal(numbers.get("h1"), "1");
  assert.equal(numbers.get("h2-skip"), undefined);
  assert.equal(numbers.get("h2-a"), "1.1");
  assert.equal(numbers.get(numberedNoId), "1.1.1");
  assert.equal(numbers.get("h2-b"), "1.2");
  assert.equal(numbers.get("h3-b"), "1.2.1");
  assert.equal(numbers.get("h1-b"), "2");
  assert.equal(numbers.get("h2-custom"), "2.5");
  assert.equal(numbers.get("h2-next"), "2.6");
  assert.equal(numbers.get("h3-callout"), "2.6.1");
  assert.equal(numbers.get(unnumberedNoId), undefined);
  assert.equal(numbers.size, 9);
});

test("computeHeadingNumbers fills missing parent levels with 1", () => {
  const nodes: KDocNode[] = [
    heading("h3-first", 3, "Deep", { numbering: true }),
    heading("h1-later", 1, "Chapter", { numbering: true }),
  ];
  const numbers = computeHeadingNumbers(nodes);
  assert.equal(numbers.get("h3-first"), "1.1.1");
  assert.equal(numbers.get("h1-later"), "1");
});

test("renderKdocHtml emits .kdoc-heading-number and data attributes only for numbered headings", () => {
  const html = renderKdocHtml([
    heading("h-plain", 2, "Plain"),
    heading("h-num-1", 1, "Intro", { numbering: true }),
    heading("h-num-2", 2, "Details", { numbering: true, numberingStart: 4 }),
  ]);

  assert.match(
    html,
    /<h2 id="h-plain" data-block-id="h-plain" class="kdoc-heading kdoc-h2">Plain<\/h2>/,
  );
  assert.match(
    html,
    /<h1 id="h-num-1" data-block-id="h-num-1" class="kdoc-heading kdoc-h1" data-heading-numbering="true"><span class="kdoc-heading-number">1<\/span>Intro<\/h1>/,
  );
  assert.match(
    html,
    /<h2 id="h-num-2" data-block-id="h-num-2" class="kdoc-heading kdoc-h2" data-heading-numbering="true" data-heading-numbering-start="4"><span class="kdoc-heading-number">1\.4<\/span>Details<\/h2>/,
  );
});

test("styles.css defines 9-layer cyclic list styles and heading number styling", () => {
  assert.match(
    styles,
    /\.kdoc-body \.kdoc-heading-number\s*\{[^}]*tabular-nums/,
  );

  // Unordered list 9-level cycle: disc -> circle -> square
  const bulletCycles = [
    "disc",
    "circle",
    "square",
    "disc",
    "circle",
    "square",
    "disc",
    "circle",
    "square",
  ];
  bulletCycles.forEach((styleType, idx) => {
    const repeat = Array.from(
      { length: idx + 1 },
      () => String.raw`\.kdoc-list:not\(\.kdoc-list-ordered\)`,
    ).join(String.raw`\s+`);
    assert.match(
      styles,
      new RegExp(
        String.raw`\.kdoc-body\s+${repeat}\s*\{\s*list-style-type:\s*${styleType};`,
      ),
    );
  });

  // Ordered list 9-level cycle: decimal -> lower-alpha -> lower-roman
  const orderedCycles = [
    "decimal",
    "lower-alpha",
    "lower-roman",
    "decimal",
    "lower-alpha",
    "lower-roman",
    "decimal",
    "lower-alpha",
    "lower-roman",
  ];
  orderedCycles.forEach((styleType, idx) => {
    const repeat = Array.from(
      { length: idx + 1 },
      () => String.raw`\.kdoc-list-ordered`,
    ).join(String.raw`\s+`);
    assert.match(
      styles,
      new RegExp(
        String.raw`\.kdoc-body\s+${repeat}\s*\{\s*list-style-type:\s*${styleType};`,
      ),
    );
  });
});
