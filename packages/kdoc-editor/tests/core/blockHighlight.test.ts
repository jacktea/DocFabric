// P8-T008: governance locate inline highlight. The flash stays view-layer
// only (decoration state keyed by block id + optional inline target) — these
// tests pin the decoration geometry (block node + exact text ranges), the
// no-match fallback and the clear path, never any document mutation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import type { DecorationSet } from "@tiptap/pm/view";
import {
  blockHighlightDecorations,
  blockHighlightKey,
} from "../../src/core/blockHighlight.ts";
import { parseInlineHighlightTarget } from "../../src/core/blockLink.ts";
import {
  editorExtensions,
  editorStatePlugins,
} from "../../src/core/extensions.ts";

const schema = getSchema(editorExtensions);

const buildState = () =>
  EditorState.create({
    doc: schema.node("doc", null, [
      schema.node("paragraph", { id: "para-1" }, [
        schema.text("前文 "),
        schema.text("1", [schema.marks.link!.create({ href: "#footnote-1" })]),
        schema.text(" 中部 "),
        schema.text("同目标", [
          schema.marks.link!.create({ href: "#footnote-1" }),
        ]),
        schema.text(" 外链", [
          schema.marks.link!.create({ href: "https://example.com" }),
        ]),
        schema.text(" 尾部"),
      ]),
      schema.node("paragraph", { id: "para-2" }, [
        schema.text("另一段 "),
        schema.text("2", [schema.marks.link!.create({ href: "#footnote-2" })]),
      ]),
      schema.node("documentRef", {
        id: "ref-1",
        documentId: "target-doc",
        blockId: null,
      }),
    ]),
    schema,
    plugins: editorStatePlugins(),
  });

const highlight = (
  state: ReturnType<typeof buildState>,
  blockId: string | null,
  inline: {
    referenceType: string;
    targetId: string;
    anchor: string | null;
  } | null,
) => {
  const tr = state.tr.setMeta(blockHighlightKey, { blockId, inline });
  return blockHighlightDecorations(state.apply(tr));
};

/** Flattened inline decorations carrying the inline highlight class. */
const inlineDecos = (decorations: DecorationSet) =>
  decorations
    .find()
    .filter((deco) => deco.type.attrs.class === "block-inline-highlight")
    .map((deco) => ({ from: deco.from, to: deco.to }));

const blockDecoCount = (decorations: DecorationSet) =>
  decorations
    .find()
    .filter((deco) => deco.type.attrs.class === "block-highlight").length;

test("block_link inline target highlights exactly the matching link text ranges", () => {
  const state = buildState();
  const decorations = highlight(state, "para-1", {
    referenceType: "block_link",
    targetId: "footnote-1",
    anchor: null,
  });
  // The carrying block still gets its node decoration.
  assert.equal(blockDecoCount(decorations), 1);
  // Both occurrences of href="#footnote-1" inside the block flash inline;
  // the external link in the same paragraph does not.
  const ranges = inlineDecos(decorations);
  assert.equal(ranges.length, 2);
});

test("inline highlight covers exactly the marked characters, not surrounding text", () => {
  const state = buildState();
  const decorations = highlight(state, "para-1", {
    referenceType: "block_link",
    targetId: "footnote-1",
    anchor: null,
  });
  const ranges = inlineDecos(decorations);
  assert.deepEqual(
    ranges.map((range) => state.doc.textBetween(range.from, range.to, "")),
    ["1", "同目标"],
  );
});

test("unmatched inline target falls back to the plain block highlight", () => {
  const state = buildState();
  const decorations = highlight(state, "para-1", {
    referenceType: "block_link",
    targetId: "edited-away",
    anchor: null,
  });
  assert.equal(blockDecoCount(decorations), 1);
  assert.deepEqual(inlineDecos(decorations), []);
});

test("switching the target while the editor is open moves the inline layer", () => {
  let state = buildState();
  state = state.apply(
    state.tr.setMeta(blockHighlightKey, {
      blockId: "para-1",
      inline: {
        referenceType: "block_link",
        targetId: "footnote-1",
        anchor: null,
      },
    }),
  );
  state = state.apply(
    state.tr.setMeta(blockHighlightKey, {
      blockId: "para-2",
      inline: {
        referenceType: "block_link",
        targetId: "footnote-2",
        anchor: null,
      },
    }),
  );
  const decorations = blockHighlightDecorations(state);
  assert.equal(blockDecoCount(decorations), 1);
  const ranges = inlineDecos(decorations);
  assert.deepEqual(
    ranges.map((range) => state.doc.textBetween(range.from, range.to, "")),
    ["2"],
  );
});

test("the flash window clear removes block and inline decorations entirely", () => {
  let state = buildState();
  state = state.apply(
    state.tr.setMeta(blockHighlightKey, {
      blockId: "para-1",
      inline: {
        referenceType: "block_link",
        targetId: "footnote-1",
        anchor: null,
      },
    }),
  );
  state = state.apply(
    state.tr.setMeta(blockHighlightKey, { blockId: null, inline: null }),
  );
  assert.equal(blockHighlightDecorations(state).find().length, 0);
});

test("document_reference on a block-form documentRef stays pure block highlight", () => {
  // The editor schema's documentRef is a block atom and health already keys
  // issue.blockId to its own id, so the node decoration marks the whole card;
  // no stacked inline layer over the same extent.
  const state = buildState();
  const decorations = highlight(state, "ref-1", {
    referenceType: "document_reference",
    targetId: "target-doc",
    anchor: null,
  });
  assert.equal(blockDecoCount(decorations), 1);
  assert.deepEqual(inlineDecos(decorations), []);
});

test("parseInlineHighlightTarget accepts exactly the two inline-surface types", () => {
  const hash =
    "#/project/p1/documents?documentId=d1&locale=zh-CN&blockId=para-1&referenceType=block_link&targetId=fn-1";
  assert.deepEqual(parseInlineHighlightTarget(hash), {
    referenceType: "block_link",
    targetId: "fn-1",
    anchor: null,
  });
  assert.deepEqual(
    parseInlineHighlightTarget(
      "#/project/p1/documents?blockId=ref-1&referenceType=document_reference&targetId=doc-9&anchor=blk-3",
    ),
    {
      referenceType: "document_reference",
      targetId: "doc-9",
      anchor: "blk-3",
    },
  );
  // Whole-document documentRef: no anchor param → null anchor.
  assert.deepEqual(
    parseInlineHighlightTarget(
      "#/project/p1/documents?blockId=ref-1&referenceType=document_reference&targetId=doc-9",
    ).anchor,
    null,
  );
  // Everything else falls back to the plain block highlight.
  assert.equal(
    parseInlineHighlightTarget(
      "#/project/p1/documents?blockId=para-1&referenceType=snippet_reference&targetId=sn-1",
    ),
    null,
  );
  assert.equal(
    parseInlineHighlightTarget("#/project/p1/documents?blockId=para-1"),
    null,
  );
  assert.equal(parseInlineHighlightTarget("#/project/p1/documents"), null);
});
