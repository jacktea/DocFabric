import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHtmlDocument } from "../src/htmlParser.ts";
import {
  MAX_HIGHLIGHT_CHARS,
  MAX_HIGHLIGHT_LINE_CHARS,
  highlightCode,
  tokenizeCode,
} from "../src/highlight.ts";

test("htmlParser handles quoted attributes, raw text and implicit closing without regression", () => {
  const root = parseHtmlDocument(
    `<div data-x="a>b"><p>one<p>two<ul><li>a<li>b</ul><script>if (a < b) x()</script><br><img src='x.png'></div>`,
  );
  const tags: string[] = [];
  const visit = (node: { tag: string; children: unknown[] }) => {
    tags.push(node.tag);
    for (const child of node.children as {
      tag?: string;
      children?: unknown[];
    }[])
      if (child.tag) visit(child as { tag: string; children: unknown[] });
  };
  visit(root);
  assert.deepEqual(tags, [
    "#root",
    "div",
    "p",
    "p",
    "ul",
    "li",
    "li",
    "script",
    "br",
    "img",
  ]);
  const script = root.children[0] as unknown as {
    children: { tag: string; children: { text: string }[] }[];
  };
  assert.equal(script.children.at(-1)?.tag, "img");
  const scriptNode = (
    root.children[0] as unknown as {
      children: { tag: string; children: { text: string }[] }[];
    }
  ).children.find((c) => c.tag === "script");
  assert.equal(scriptNode?.children[0]?.text, "if (a < b) x()");
});

test("1MB HTML parses in well under a second with no O(N^2) slice copies", () => {
  const row = `<row><cell a="1">value &amp; text</cell><cell>${"x".repeat(80)}</cell></row>`;
  const html = `<root>${row.repeat(9000)}</root>`;
  assert.ok(html.length > 1_000_000);
  const started = performance.now();
  const root = parseHtmlDocument(html);
  const elapsed = performance.now() - started;
  assert.equal(root.tag, "#root");
  assert.ok(
    elapsed < 1000,
    `1MB HTML parse took ${elapsed.toFixed(1)}ms (expected < 1000ms)`,
  );
});

test("overlong code blocks fall back to escaped plain text instead of tokenizing", () => {
  assert.equal(tokenizeCode("const a = 1;", "typescript").length > 0, true);
  const enormous = "a".repeat(MAX_HIGHLIGHT_CHARS + 1);
  assert.deepEqual(tokenizeCode(enormous, "typescript"), []);
  const longLine = `${"const a=1;".repeat(
    Math.ceil(MAX_HIGHLIGHT_LINE_CHARS / 10) + 1,
  )}`;
  assert.ok(longLine.length > MAX_HIGHLIGHT_LINE_CHARS);
  assert.deepEqual(tokenizeCode(longLine, "typescript"), []);
  const html = highlightCode(`<b>${enormous}</b>`, "html");
  assert.ok(html.includes("&lt;b&gt;"));
  assert.ok(!html.includes('<span class="tok-'));
});
