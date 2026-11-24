import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCurrentDraftPanelData,
  buildTargetResourceHash,
  extractDraftReferences,
  healthContextLabel,
  healthReasonLabel,
  healthReferenceLabel,
  safeExternalHref,
} from "../editor/documentReferencesPanel.ts";
import type { HealthIssue } from "../services/editorService.ts";

test("extractDraftReferences extracts block references and inline documentLink marks with enclosing block context", () => {
  const body = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "b_para_1",
        content: [
          { type: "text", text: "请先阅读 " },
          {
            type: "text",
            text: "序言",
            marks: [
              {
                type: "documentLink",
                attrs: {
                  occurrenceId: "occ-1",
                  documentId: "d_preface",
                  blockId: "b_intro",
                },
              },
            ],
          },
          { type: "text", text: " 中的背景说明。" },
        ],
      },
      {
        type: "documentRef",
        id: "b_docref_1",
        attrs: { documentId: "d_arch", blockId: "b_arch_1" },
      },
      {
        type: "snippetRef",
        id: "b_snip_1",
        attrs: { snippetId: "snp_1", revision: 2 },
      },
      {
        type: "image",
        id: "b_img_1",
        attrs: { assetId: "ast_1", altText: "架构图" },
      },
      {
        type: "apiRef",
        id: "b_api_1",
        attrs: { apiDefinitionId: "api_1", operationId: "getUsers" },
      },
    ],
  };

  const refs = extractDraftReferences(body);
  assert.equal(refs.length, 5);

  assert.equal(refs[0].kind, "documentLink");
  assert.equal(refs[0].blockId, "b_para_1");
  assert.equal(refs[0].targetId, "d_preface");
  assert.equal(refs[0].anchor, "b_intro");
  assert.equal(refs[0].linkText, "序言");
  assert.match(refs[0].blockExcerpt, /请先阅读 序言 中的背景说明/);

  assert.equal(refs[1].kind, "documentRef");
  assert.equal(refs[1].blockId, "b_docref_1");
  assert.equal(refs[1].targetId, "d_arch");
  assert.equal(refs[1].anchor, "b_arch_1");

  assert.equal(refs[2].kind, "snippetRef");
  assert.equal(refs[2].snippetRevision, 2);

  assert.equal(refs[3].kind, "image");
  assert.equal(refs[3].altText, "架构图");

  assert.equal(refs[4].kind, "apiRef");
  assert.equal(refs[4].operationId, "getUsers");
});

test("buildCurrentDraftPanelData pairs health issues onto draft references, sorts broken first, and isolates external links", () => {
  const refs = extractDraftReferences({
    type: "doc",
    content: [
      {
        type: "image",
        attrs: { id: "b_img_ok", assetId: "ast_ok" },
      },
      {
        type: "documentRef",
        attrs: { id: "b_doc_broken", documentId: "d_broken", blockId: "b_x" },
      },
    ],
  });

  const issues: HealthIssue[] = [
    {
      pointer: "/content/1",
      blockId: "b_doc_broken",
      referenceType: "document_reference",
      targetId: "d_broken",
      anchor: "b_x",
      operationId: null,
      status: "broken",
      reason: "target_locale_missing",
      targetTitle: "序言",
      sourceTitle: "概览",
      blockExcerpt: "参见序言",
    },
    {
      pointer: "/content/2/marks/0",
      blockId: "b_para_anchor",
      referenceType: "block_link",
      targetId: "missing-heading",
      anchor: null,
      operationId: null,
      status: "broken",
      reason: "anchor_missing",
      targetTitle: null,
      sourceTitle: "概览",
      blockExcerpt: "跳转到缺失小节",
    },
    {
      pointer: "/content/3/marks/0",
      blockId: "b_para_ext",
      referenceType: "external_link",
      targetId: "https://example.com/docs",
      anchor: null,
      operationId: null,
      status: "unverified",
      reason: "external_not_checked",
      targetTitle: "https://example.com/docs",
      sourceTitle: "概览",
      blockExcerpt: "查看外部文档",
    },
  ];

  const panel = buildCurrentDraftPanelData(refs, issues);
  assert.equal(panel.brokenCount, 2);
  assert.equal(panel.unverifiedCount, 1);
  assert.equal(panel.entries.length, 3);
  assert.equal(panel.externalLinks.length, 1);

  // Broken entries are surfaced before healthy ones
  assert.equal(panel.entries[0].status, "broken");
  assert.equal(panel.entries[1].status, "broken");
  assert.equal(panel.entries[2].status, "healthy");

  // Paired documentRef carries both draftRef and issue on one card
  const docEntry = panel.entries.find((e) => e.blockId === "b_doc_broken");
  assert.ok(docEntry?.draftRef);
  assert.equal(docEntry?.issue?.reason, "target_locale_missing");
});

test("labels, external href sanitization, and target resource hash builders behave safely", () => {
  assert.equal(
    healthReasonLabel("target_locale_missing", "en-US"),
    "目标缺少 en-US 版本",
  );
  assert.equal(healthReasonLabel("target_unavailable"), "目标不可用或不可见");
  assert.equal(healthReferenceLabel("documentLink"), "正文链接");
  assert.equal(
    healthContextLabel({
      kind: "working_copy",
      locale: "en-US",
      revision: null,
      issues: [],
      issuesTruncated: false,
      summary: { references: 0, broken: 0, unverified: 0 },
    }),
    "当前草稿 · en-US",
  );

  assert.equal(
    safeExternalHref("https://example.com/a"),
    "https://example.com/a",
  );
  assert.equal(safeExternalHref("javascript:alert(1)"), null);
  assert.equal(safeExternalHref("/relative/path"), null);

  assert.equal(
    buildTargetResourceHash({
      projectId: "p1",
      referenceType: "snippet_reference",
      targetId: "snp-1",
      locale: "zh-CN",
      demo: true,
    }),
    "#/projects/p1/snippets?snippetId=snp-1&locale=zh-CN&demo=fixture",
  );
  assert.equal(
    buildTargetResourceHash({
      projectId: "p1",
      referenceType: "apiRef",
      targetId: "api-1",
    }),
    "#/projects/p1/api?apiDefinitionId=api-1&apiTab=interfaces",
  );
  assert.equal(
    buildTargetResourceHash({
      projectId: "p1",
      referenceType: "asset_reference",
      targetId: "ast-1",
    }),
    "#/projects/p1/assets",
  );
});
