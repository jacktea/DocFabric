// 宿主端（reader / preview / 文档摘要提取）与编辑器链接交互的接线契约。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractDocumentPreviewExcerpt } from "../editor/documentReference.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const read = (...segments: string[]) =>
  fs.readFileSync(path.join(repoRoot, ...segments), "utf8");

test("the reader and admin preview attach the shared tabs behavior", () => {
  const layout = read("apps/site-renderer/src/layouts/ReaderLayout.astro");
  assert.match(layout, /attachKdocTabs/);
  assert.match(layout, /attachKdocTabs\(document\.body\)/);
  const preview = read("apps/admin-web/src/components/sites/PreviewReader.tsx");
  assert.match(preview, /attachKdocTabs\(container\)/);
});

test("extractDocumentPreviewExcerpt returns a concise summary for whole-document links", () => {
  assert.equal(
    extractDocumentPreviewExcerpt({ type: "doc", content: [] }),
    null,
  );
  const longText = "甲".repeat(300);
  const preview = extractDocumentPreviewExcerpt({
    type: "doc",
    content: [
      { type: "image", attrs: { id: "img-1", assetId: "ast-1" } },
      { type: "paragraph", attrs: { id: "p-empty" }, content: [] },
      {
        type: "heading",
        attrs: { id: "h-1", level: 2 },
        content: [{ type: "text", text: "概览" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-1" },
        content: [
          {
            type: "text",
            text: longText,
            marks: [
              {
                type: "documentLink",
                attrs: { occurrenceId: "occ-1", documentId: "doc-x" },
              },
            ],
          },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p-2" },
        content: [{ type: "text", text: "不应出现的后续段落" }],
      },
    ],
  });
  assert.ok(preview);
  assert.equal(preview.length, 2);
  assert.equal(preview[0]?.type, "heading");
  assert.equal(preview[1]?.type, "paragraph");
  const textNode = preview[1]?.content?.[0];
  assert.ok(textNode?.text?.endsWith("…"));
  assert.ok((textNode?.text?.length ?? 0) < 230);
  assert.equal(textNode?.marks, undefined, "嵌套链接 mark 已被剥离");

  const docEditor = read(
    "apps/admin-web/src/components/editor/DocumentEditor.tsx",
  );
  assert.match(docEditor, /extractDocumentPreviewExcerpt/);
});
