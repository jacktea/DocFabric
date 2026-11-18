import assert from "node:assert/strict";
import { test } from "node:test";
import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  editorExtensions,
  editorStatePlugins,
  newBlockId,
  toKdocInput,
} from "../../src/core/extensions.ts";

const suffix = "[0-9a-hjkmnp-tv-z]{12}";

test("new editor block IDs use 12 lowercase Crockford digits", () => {
  const ids = new Set(Array.from({ length: 1000 }, () => newBlockId()));
  assert.equal(ids.size, 1000);
  for (const id of ids) assert.match(id, new RegExp(`^b_${suffix}$`));
});

for (const version of [1, 2]) {
  test(`editing a KDoc V${version} UUID block saves both ID formats`, () => {
    const uuid = "f7a763ed-8017-46cf-a6e6-e5598cf3f2aa";
    const isV2 = version === 2;
    const prefix = isV2 ? "xlink" : "link";
    const mark = isV2 ? "crossSiteDocumentLink" : "documentLink";
    const blockId = `b-${uuid}`;
    const occurrenceId = `${prefix}-${uuid}`;
    const legacy = {
      schema: "kdoc",
      type: "document",
      version,
      content: [
        {
          type: "paragraph",
          id: blockId,
          content: [
            {
              type: "text",
              text: "A link",
              marks: [
                {
                  type: mark,
                  attrs: {
                    occurrenceId,
                    documentId: "d_0123456789abcdef",
                    ...(isV2 && { siteId: "site_0123456789abcdef" }),
                  },
                },
              ],
            },
          ],
        },
      ],
    };
    const input = kdocToTiptap(legacy);
    assert.ok(input.ok, JSON.stringify(input));
    const schema = getSchema(editorExtensions);
    const state = EditorState.create({
      doc: schema.nodeFromJSON(input.value),
      plugins: editorStatePlugins(),
    });
    const unchanged = tiptapToKdoc(toKdocInput(state.doc.toJSON()));
    assert.ok(unchanged.ok, JSON.stringify(unchanged));
    assert.deepEqual(unchanged.value, legacy);

    const edited = state.applyTransaction(state.tr.split(3)).state;
    const output = tiptapToKdoc(toKdocInput(edited.doc.toJSON()));
    assert.ok(output.ok, JSON.stringify(output));
    assert.equal(output.value.version, version);
    const [first, second] = output.value.content;
    assert.equal(first?.id, blockId);
    assert.equal(
      first?.content?.[0]?.marks?.[0]?.attrs?.occurrenceId,
      occurrenceId,
    );
    assert.match(second?.id ?? "", new RegExp(`^b_${suffix}$`));
    assert.match(
      second?.content?.[0]?.marks?.[0]?.attrs?.occurrenceId ?? "",
      new RegExp(`^${prefix}_${suffix}$`),
    );
    const reloaded = kdocToTiptap(output.value);
    assert.ok(reloaded.ok, JSON.stringify(reloaded));
    assert.deepEqual(tiptapToKdoc(reloaded.value), output);
  });
}
