import { test } from "node:test";
import assert from "node:assert/strict";
import {
  diffKdocBlocks,
  inlineTextDiff,
  kdocBlockText,
  lineDiff,
  tokenizeForDiff,
} from "../../src/core/diff.ts";
import type { JSONContent } from "@tiptap/core";

const block = (id: string, text: string): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content: [{ type: "text", text }],
});

test("diff aligns blocks by stable id", () => {
  const left = [block("a", "alpha"), block("b", "beta")];
  const right = [block("b", "beta"), block("a", "alpha")];
  const changes = diffKdocBlocks(left, right);
  assert.equal(changes.length, 2);
  assert.ok(changes.every((change) => change.kind === "moved"));
});

test("diff reports added, removed and changed blocks", () => {
  const left = [block("a", "one"), block("b", "two"), block("c", "three")];
  const right = [
    block("a", "one"),
    block("b", "two changed"),
    block("d", "four"),
  ];
  const changes = diffKdocBlocks(left, right);
  const kinds = changes.map((change) => [change.id, change.kind]);
  assert.deepEqual(kinds, [
    ["b", "changed"],
    ["c", "removed"],
    ["d", "added"],
  ]);
});

test("block text extracts readable content", () => {
  assert.equal(kdocBlockText(block("a", "hello")), "hello");
  assert.equal(
    kdocBlockText({ type: "image", attrs: { assetId: "asset-1" } }),
    "［图片］",
  );
});

test("line diff marks both sides", () => {
  const diff = lineDiff("a\nb\nc", "a\nB\nc");
  assert.ok(diff);
  const kinds = diff.map((line) => line.kind);
  assert.deepEqual(kinds, ["same", "server", "local", "same"]);
});

test("inlineTextDiff highlights word/character changes cleanly across Chinese and English text", () => {
  const before = "领域是业务问题的边界，需要先划清范围再建模。";
  const after = "领域是业务问题的核心边界，应先划清范围再开展建模。";
  const spans = inlineTextDiff(before, after);
  assert.ok(spans);
  assert.equal(
    spans
      .filter((s) => s.kind !== "added")
      .map((s) => s.text)
      .join(""),
    before,
  );
  assert.equal(
    spans
      .filter((s) => s.kind !== "removed")
      .map((s) => s.text)
      .join(""),
    after,
  );
  assert.ok(spans.some((s) => s.kind === "added" && s.text.includes("核心")));
  assert.ok(spans.some((s) => s.kind === "removed" && s.text === "需要"));
  assert.ok(spans.some((s) => s.kind === "added" && s.text === "应"));
  assert.ok(tokenizeForDiff("API 接口").includes("API"));
});
