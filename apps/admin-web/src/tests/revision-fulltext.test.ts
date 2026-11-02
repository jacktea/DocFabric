import { test } from "node:test";
import assert from "node:assert/strict";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";
import type { Revision } from "../services/editorService.ts";
import {
  fullBlockTypeLabel,
  fullTextBlockVMs,
  parseReviewViewParam,
  reviewViewFromHash,
  revisionFullTextBlocks,
} from "../components/editor/revisionFullText.ts";

test("RevisionFullText: the full-text pipeline renders exactly the immutable revision's own body blocks (fixture count parity)", async () => {
  const service = new FixtureEditorService("review");
  await service.load("doc-1", "zh-CN");
  const rev23 = await service.getRevision("doc-1", "zh-CN", 23);
  const rev24 = await service.getRevision("doc-1", "zh-CN", 24);
  assert(rev23 && rev24);

  // Revision #24 = SSO_REVIEW_BODY in editorFixture.ts (content array,
  // lines 184-261 at the P2-T022 baseline): 7 blocks. The browser journey
  // pins the same number against the rendered DOM.
  assert.equal(rev24.body.content.length, 7);
  const vms24 = fullTextBlockVMs(rev24);
  assert.equal(vms24.length, revisionFullTextBlocks(rev24).length);
  assert.equal(vms24.length, rev24.body.content.length);
  assert.equal(vms24.length, 7);
  assert.deepEqual(
    vms24.map((vm) => vm.key),
    rev24.body.content.map((b) => String(b?.id)),
  );
  assert.deepEqual(
    vms24.map((vm) => vm.index),
    [1, 2, 3, 4, 5, 6, 7],
  );
  assert.deepEqual(
    vms24.map((vm) => vm.type),
    [
      "heading",
      "paragraph",
      "paragraph",
      "paragraph",
      "paragraph",
      "codeBlock",
      "callout",
    ],
  );

  // Revision #23 = SSO_BASE_BODY (lines 124-178): 5 blocks — the no-base path.
  assert.equal(rev23.body.content.length, 5);
  assert.equal(fullTextBlockVMs(rev23).length, 5);

  // A missing exact revision yields no blocks — never another revision's
  // content (ADR-016 exact revision semantics).
  assert.deepEqual(revisionFullTextBlocks(null), []);
  assert.deepEqual(fullTextBlockVMs(null), []);
  assert.deepEqual(fullTextBlockVMs(undefined), []);
});

test("RevisionFullText: deep-link view parsing — view=full selects full text, absence keeps diff, revision=1 without a base is a valid full-text target", () => {
  assert.equal(parseReviewViewParam("full"), "full");
  assert.equal(parseReviewViewParam("diff"), "diff");
  assert.equal(parseReviewViewParam(null), "diff");
  assert.equal(parseReviewViewParam(undefined), "diff");
  assert.equal(parseReviewViewParam(""), "diff");
  assert.equal(parseReviewViewParam("FULL"), "diff");

  const deepLink =
    "#/project/airplm/documents?documentId=doc-1&demo=editor&scenario=review&mode=review&revision=1&view=full";
  assert.equal(reviewViewFromHash(deepLink), "full");
  assert.equal(
    reviewViewFromHash(
      "#/project/airplm/documents?documentId=doc-1&demo=editor&scenario=review&mode=review&revision=1",
    ),
    "diff",
  );
  assert.equal(reviewViewFromHash(""), "diff");

  // The full-text pipeline needs only the exact revision itself: revision #1
  // with no comparison base renders its own body — a missing base never
  // blocks or alters the full-text view.
  const rev1NoBase = {
    documentId: "doc-1",
    locale: "zh-CN",
    revision: 1,
    sourceWorkingCopyVersion: "wc-1",
    title: "初始修订",
    audience: "Customer",
    applicableProductVersionIds: [],
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "heading",
          id: "init-heading-1",
          attrs: { level: 2 },
          content: [{ type: "text", text: "初始标题" }],
        },
        {
          type: "paragraph",
          id: "init-para-1",
          content: [{ type: "text", text: "初始段落" }],
        },
      ],
    },
  } as unknown as Revision;
  assert.equal(revisionFullTextBlocks(rev1NoBase).length, 2);
  const vms1 = fullTextBlockVMs(rev1NoBase);
  assert.deepEqual(
    vms1.map((vm) => vm.key),
    ["init-heading-1", "init-para-1"],
  );
  assert.deepEqual(
    vms1.map((vm) => vm.type),
    ["heading", "paragraph"],
  );

  // Id-less blocks fall back to a positional key (never collide by undefined).
  const idLess = {
    revision: 2,
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [{ type: "paragraph", content: [{ type: "text", text: "P" }] }],
    },
  } as unknown as Revision;
  assert.deepEqual(
    fullTextBlockVMs(idLess).map((vm) => vm.key),
    ["index-0"],
  );
});

test("RevisionFullText: neutral block-type labels for the full-text cards", () => {
  assert.equal(fullBlockTypeLabel("heading"), "标题");
  assert.equal(fullBlockTypeLabel("paragraph"), "段落");
  assert.equal(fullBlockTypeLabel("codeBlock"), "代码示例");
  assert.equal(fullBlockTypeLabel("callout"), "提示标注");
  assert.equal(fullBlockTypeLabel("image"), "图片素材");
  assert.equal(fullBlockTypeLabel("snippetRef"), "片段引用");
  assert.equal(fullBlockTypeLabel("table"), "数据表格");
  assert.equal(fullBlockTypeLabel("taskList"), "待办列表");
  assert.equal(fullBlockTypeLabel("taskItem"), "待办事项");
  assert.equal(fullBlockTypeLabel("someFutureType"), "someFutureType");
});

test("RevisionFullText: supports taskList and image blocks in full-text VM mapping", () => {
  const revWithTaskAndImage = {
    revision: 3,
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "taskList",
          id: "task-list-1",
          content: [
            {
              type: "taskItem",
              attrs: { checked: false },
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "1212" }],
                },
              ],
            },
          ],
        },
        {
          type: "image",
          id: "img-1",
          attrs: {
            assetId: "ast-arch-diagram",
            altText: "示例图片",
          },
        },
      ],
    },
  } as unknown as Revision;

  const vms = fullTextBlockVMs(revWithTaskAndImage);
  assert.equal(vms.length, 2);
  assert.equal(vms[0].key, "task-list-1");
  assert.equal(vms[0].type, "taskList");
  assert.equal(vms[1].key, "img-1");
  assert.equal(vms[1].type, "image");
});
