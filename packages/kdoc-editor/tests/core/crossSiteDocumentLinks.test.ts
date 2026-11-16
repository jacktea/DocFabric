import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { closeHistory, redo, undo } from "@tiptap/pm/history";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  editorExtensions,
  editorStatePlugins,
  toKdocInput,
} from "../../src/core/extensions.ts";
import { crossSiteDocumentLinkSelection } from "../../src/core/crossSiteDocumentLinks.ts";

const crossSiteFixture = () =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../publication-schema/fixtures/cross-site-v2/candidate.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );

// Mark order inside one run is not semantic: ProseMirror re-sorts marks by
// schema rank, so the hand-written fixture order is compared after sorting.
const normalizeMarks = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(normalizeMarks);
  if (value === null || typeof value !== "object") return value;
  const node = value as { marks?: unknown[]; [key: string]: unknown };
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(node))
    out[key] = key === "marks" ? undefined : normalizeMarks(child);
  if (Array.isArray(node.marks))
    out.marks = [...node.marks]
      .map((mark) => normalizeMarks(mark))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (out.marks === undefined) delete out.marks;
  return out;
};

test("P3-T019: V2 cross-site bodies load losslessly and save back as V2", () => {
  const candidate = crossSiteFixture();
  const schema = getSchema(editorExtensions);
  for (const source of candidate.sources) {
    const json = kdocToTiptap(source.body);
    assert.ok(json.ok, JSON.stringify(json));
    const loaded = schema.nodeFromJSON(json.value);
    const output = tiptapToKdoc(toKdocInput(loaded.toJSON()));
    assert.ok(output.ok, JSON.stringify(output));
    assert.equal(output.value.version, 2);
    assert.deepEqual(normalizeMarks(output.value), normalizeMarks(source.body));
    // The editor-canonical form is stable across another load/save.
    const reloaded = kdocToTiptap(output.value);
    assert.ok(reloaded.ok);
    const second = tiptapToKdoc(
      toKdocInput(schema.nodeFromJSON(reloaded.value).toJSON()),
    );
    assert.ok(second.ok);
    assert.deepEqual(second.value, output.value);
  }
});

test("P3-T019: splitting a cross-site occurrence joins the edit in undo/redo", () => {
  const schema = getSchema(editorExtensions);
  const link = schema.marks.crossSiteDocumentLink!.create({
    occurrenceId: "original",
    siteId: "site-1",
    documentId: "doc-1",
  });
  const doc = schema.node("doc", null, [
    schema.node(
      "paragraph",
      { id: "source" },
      schema.text("Link text", [link]),
    ),
    schema.node("crossSiteDocumentRef", {
      id: "ref-1",
      siteId: "site-1",
      documentId: "doc-1",
      label: "Author label",
    }),
  ]);
  let state = EditorState.create({
    doc,
    schema,
    plugins: editorStatePlugins(),
  });
  const dispatch = (transaction: Transaction) => {
    state = state.applyTransaction(transaction).state;
  };
  const occurrenceIds = () => {
    const ids: string[] = [];
    state.doc.descendants((node) => {
      const mark = link.type.isInSet(node.marks);
      if (mark) ids.push(mark.attrs.occurrenceId);
    });
    return ids;
  };

  dispatch(closeHistory(state.tr).split(5));
  const split = occurrenceIds();
  assert.equal(split.length, 2);
  assert.equal(split[0], "original");
  assert.notEqual(split[1], split[0]);
  // Undo merges the runs back into the single original occurrence.
  assert(undo(state, dispatch));
  assert.deepEqual(occurrenceIds(), ["original"]);
  assert(redo(state, dispatch));
  assert.deepEqual(occurrenceIds(), split);

  // The split document still saves as V2 because the cross-site content stays.
  const saved = tiptapToKdoc(toKdocInput(state.doc.toJSON() as never));
  assert.ok(saved.ok, JSON.stringify(saved));
  assert.equal(saved.value.version, 2);
});

test("P3-T019: removing every cross-site mark and block saves the explicit V1", () => {
  const candidate = crossSiteFixture();
  const body = candidate.sources[0].body;
  const json = kdocToTiptap(body);
  assert.ok(json.ok);
  const strip = (node: {
    marks?: { type?: string }[];
    content?: unknown[];
  }): unknown => {
    if (Array.isArray(node.marks))
      node.marks = node.marks.filter(
        (mark) => mark.type !== "crossSiteDocumentLink",
      );
    if (Array.isArray(node.content))
      node.content = node.content
        .filter(
          (child) =>
            (child as { type?: string }).type !== "crossSiteDocumentRef",
        )
        .map(strip);
    return node;
  };
  const output = tiptapToKdoc(strip(structuredClone(json.value)) as never);
  assert.ok(output.ok, JSON.stringify(output));
  assert.equal(output.value.version, 1);
  assert.equal(JSON.stringify(output.value).includes("crossSite"), false);
});

test("P3-T019: a run carrying another link never offers a cross-site occurrence", () => {
  const schema = getSchema(editorExtensions);
  const external = schema.marks.link!.create({ href: "https://example.test" });
  const v1 = schema.marks.documentLink!.create({
    occurrenceId: "v1",
    documentId: "doc-1",
  });
  for (const mark of [external, v1]) {
    const doc = schema.node("doc", null, [
      schema.node(
        "paragraph",
        { id: "source" },
        schema.text("Link text", [mark]),
      ),
    ]);
    const state = EditorState.create({
      doc,
      schema,
      selection: TextSelection.create(doc, 1, 5),
    });
    assert.equal(crossSiteDocumentLinkSelection(state), null, mark.type.name);
  }
  // Plain text still offers a new occurrence.
  const plain = schema.node("doc", null, [
    schema.node("paragraph", { id: "source" }, schema.text("Link text")),
  ]);
  const state = EditorState.create({
    doc: plain,
    schema,
    selection: TextSelection.create(plain, 1, 5),
  });
  const range = crossSiteDocumentLinkSelection(state);
  assert.deepEqual(range, { from: 1, to: 5 });
});
