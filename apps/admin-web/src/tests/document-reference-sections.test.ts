import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractBodyBlockIds,
  extractBodyBlocks,
  findBodyBlock,
  readReferenceDraft,
  readReferenceSections,
  resolveSelectableBlockId,
  toKdocPreviewNodes,
} from "../editor/documentReference.ts";
import {
  EditorError,
  type EditorService,
  type ReferenceDocument,
  type Revision,
  type WorkingCopy,
} from "../services/editorService.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");

function makeDoc(
  documentId: string,
  variants: ReferenceDocument["variants"],
): ReferenceDocument {
  return {
    documentId,
    projectId: "proj-1",
    spaceId: "space-1",
    slug: documentId,
    parentNodeId: null,
    position: 1,
    ancestorPath: [],
    authorization: {
      principalId: "user-1",
      organizationId: "org-1",
      projectId: "proj-1",
      spaceId: "space-1",
      role: "editor",
    },
    variants,
  };
}

function makeWorkingCopy(
  documentId: string,
  locale: string,
  headings: Array<{ id: string; text: string; level?: number }>,
  approvedRevision: number | null = null,
): WorkingCopy {
  return {
    documentId,
    locale,
    title: `Title ${documentId}`,
    audience: "Internal",
    workingCopyVersion: "wc-1",
    approvedRevision,
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: headings.map((h) => ({
        type: "heading",
        id: h.id,
        attrs: { level: h.level ?? 2 },
        content: [{ type: "text", text: h.text }],
      })),
    },
  };
}

function makeRevision(
  documentId: string,
  locale: string,
  revision: number,
  headings: Array<{ id: string; text: string; level?: number }>,
): Revision {
  return {
    documentId,
    locale,
    revision,
    sourceWorkingCopyVersion: `wc-r${revision}`,
    title: `Title ${documentId}`,
    audience: "Internal",
    body: makeWorkingCopy(documentId, locale, headings, revision).body,
  };
}

function mockService(options: {
  draft?: WorkingCopy | Error;
  revision?: Revision | null | Error;
}): EditorService {
  return {
    demo: false,
    async load() {
      throw new Error("unused");
    },
    async save() {
      throw new Error("unused");
    },
    async freeze() {
      throw new Error("unused");
    },
    async decide() {
      throw new Error("unused");
    },
    async history() {
      return [];
    },
    async getWorkingCopy() {
      if (options.draft instanceof Error) throw options.draft;
      if (!options.draft) throw new EditorError(404, null);
      return options.draft;
    },
    async getRevision() {
      if (options.revision instanceof Error) throw options.revision;
      return options.revision ?? null;
    },
    async getEditorial() {
      throw new Error("unused");
    },
    async createVariant() {
      throw new Error("unused");
    },
    async duplicateDocument() {
      throw new Error("unused");
    },
    async getDocument() {
      throw new Error("unused");
    },
    async getGovernance() {
      throw new Error("unused");
    },
    async updateGovernance() {
      throw new Error("unused");
    },
    async getHealth() {
      throw new Error("unused");
    },
  };
}

test("extractBodyBlocks and extractBodyBlockIds handle Tiptap and KDoc JSON, skip codeBlock internals and keep one root per block", () => {
  const tiptapBody = {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { id: "h-live-1", level: 1 },
        content: [{ type: "text", text: "实时一级标题" }],
      },
      {
        type: "codeBlock",
        attrs: { id: "cb-1", language: "md" },
        content: [{ type: "text", text: "# not a heading" }],
      },
      {
        type: "callout",
        attrs: { id: "call-1", kind: "info" },
        content: [
          {
            type: "heading",
            attrs: { id: "h-nested", level: 3 },
            content: [{ type: "text", text: "嵌套章节" }],
          },
        ],
      },
      {
        type: "image",
        attrs: { id: "img-1", assetId: "a-1" },
      },
    ],
  };
  assert.deepEqual(extractBodyBlocks(tiptapBody), [
    {
      id: "h-live-1",
      type: "heading",
      label: "标题 1",
      preview: "实时一级标题",
      depth: 0,
    },
    {
      id: "cb-1",
      type: "codeBlock",
      label: "代码块 · md",
      preview: "# not a heading",
      depth: 0,
    },
    {
      id: "call-1",
      type: "callout",
      label: "提示框",
      preview: "嵌套章节",
      depth: 0,
    },
  ]);
  const ids = extractBodyBlockIds(tiptapBody);
  assert.deepEqual(
    [...ids],
    ["h-live-1", "cb-1", "call-1", "h-nested", "img-1"],
  );

  const kdocBody = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "p-1",
        content: [
          {
            type: "text",
            text: "段落文字",
            marks: [
              { type: "bold" },
              {
                type: "link",
                attrs: { href: "#h-live-1" },
              },
            ],
          },
        ],
      },
    ],
  };
  assert.deepEqual(extractBodyBlocks(kdocBody), [
    {
      id: "p-1",
      type: "paragraph",
      label: "段落",
      preview: "段落文字",
      depth: 0,
    },
  ]);
  assert.deepEqual(findBodyBlock(kdocBody, "p-1")?.content, [
    {
      type: "paragraph",
      id: "p-1",
      content: [{ type: "text", text: "段落文字", marks: [{ type: "bold" }] }],
    },
  ]);
  assert.equal(findBodyBlock(kdocBody, "missing"), null);
});

test("findBodyBlock refuses subtrees that contain binding blocks", () => {
  const body = {
    type: "doc",
    content: [
      {
        type: "blockquote",
        attrs: { id: "quote-1" },
        content: [
          {
            type: "image",
            attrs: { id: "img-2", assetId: "a-2" },
          },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p-2" },
        content: [{ type: "text", text: "可引用" }],
      },
    ],
  };
  assert.equal(findBodyBlock(body, "quote-1"), null);
  assert.deepEqual(findBodyBlock(body, "p-2")?.content, [
    {
      type: "paragraph",
      id: "p-2",
      content: [{ type: "text", text: "可引用" }],
    },
  ]);
});

test("toKdocPreviewNodes lifts editor block ids out of attrs and keeps links for the read-only preview", () => {
  const tiptapBody = {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { id: "h-1", level: 2 },
        content: [{ type: "text", text: "标题" }],
      },
      { type: "horizontalRule", attrs: { id: "hr-1" } },
      {
        type: "paragraph",
        attrs: { id: "p-1" },
        content: [
          {
            type: "text",
            text: "带链接段落",
            marks: [
              { type: "bold" },
              {
                type: "link",
                attrs: { href: "https://example.com" },
              },
            ],
          },
        ],
      },
    ],
  };
  const nodes = toKdocPreviewNodes(tiptapBody);
  assert.deepEqual(nodes, [
    {
      type: "heading",
      id: "h-1",
      attrs: { level: 2 },
      content: [{ type: "text", text: "标题" }],
    },
    { type: "divider", id: "hr-1", attrs: {} },
    {
      type: "paragraph",
      id: "p-1",
      content: [
        {
          type: "text",
          text: "带链接段落",
          marks: [
            { type: "bold" },
            { type: "link", attrs: { href: "https://example.com" } },
          ],
        },
      ],
    },
  ]);
  // The excerpt path keeps its frozen-link degradation.
  assert.deepEqual(findBodyBlock(tiptapBody, "p-1")?.content, [
    {
      type: "paragraph",
      id: "p-1",
      content: [
        { type: "text", text: "带链接段落", marks: [{ type: "bold" }] },
      ],
    },
  ]);
  assert.deepEqual(toKdocPreviewNodes({ content: [] }), []);
  assert.deepEqual(toKdocPreviewNodes(null), []);
});

test("resolveSelectableBlockId maps a click to the nearest excerpt root", () => {
  const selectable = new Set(["list-1", "callout-1", "table-1"]);
  // Inner list item / paragraph ids are not excerpt roots: the list wins.
  assert.equal(
    resolveSelectableBlockId(["item-1", "p-inner", "list-1"], selectable),
    "list-1",
  );
  assert.equal(
    resolveSelectableBlockId(["callout-1", "p-inner"], selectable),
    "callout-1",
  );
  assert.equal(
    resolveSelectableBlockId(["cell-1", "row-1", "table-1"], selectable),
    "table-1",
  );
  // Binding blocks and stray ids never resolve.
  assert.equal(
    resolveSelectableBlockId(["image-1", "p-inner"], selectable),
    null,
  );
  assert.equal(resolveSelectableBlockId([], selectable), null);
});

test("readReferenceSections uses live unsaved headings for current document without requiring approval", async () => {
  const doc = makeDoc("doc-self", [
    {
      locale: "zh-CN",
      title: "Self",
      editorialState: "draft",
      approvedRevision: null,
      reviewRevision: null,
    },
  ]);
  const sections = await readReferenceSections(
    mockService({ revision: null }),
    doc,
    "zh-CN",
    undefined,
    {
      documentId: "doc-self",
      title: "Self",
      locale: "zh-CN",
      body: {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { id: "b_unsaved", level: 2 },
            content: [{ type: "text", text: "刚输入的新章节" }],
          },
        ],
      },
    },
  );
  assert.equal(sections.defaultSource, "live");
  assert.deepEqual(sections.liveBlocks, [
    {
      id: "b_unsaved",
      type: "heading",
      label: "标题 2",
      preview: "刚输入的新章节",
      depth: 0,
    },
  ]);
  assert.equal(sections.approved, null);
  assert.equal(sections.hasVariant, true);
});

test("readReferenceSections resolves draft sections for unapproved and updated target documents", async () => {
  const unapproved = makeDoc("doc-draft", [
    {
      locale: "zh-CN",
      title: "Draft Target",
      editorialState: "draft",
      approvedRevision: null,
      reviewRevision: null,
    },
  ]);
  const unapprovedSections = await readReferenceSections(
    mockService({
      draft: makeWorkingCopy("doc-draft", "zh-CN", [
        { id: "h-draft", text: "草稿章节" },
      ]),
    }),
    unapproved,
    "zh-CN",
  );
  assert.equal(unapprovedSections.defaultSource, "draft");
  assert.deepEqual(unapprovedSections.draftBlocks, [
    {
      id: "h-draft",
      type: "heading",
      label: "标题 2",
      preview: "草稿章节",
      depth: 0,
    },
  ]);
  assert.equal(unapprovedSections.approved, null);

  const approvedDoc = makeDoc("doc-both", [
    {
      locale: "zh-CN",
      title: "Both",
      editorialState: "approved",
      approvedRevision: 2,
      reviewRevision: null,
    },
  ]);
  const bothSections = await readReferenceSections(
    mockService({
      draft: makeWorkingCopy(
        "doc-both",
        "zh-CN",
        [
          { id: "h-1", text: "已批准章节" },
          { id: "h-2", text: "新增草稿章节" },
        ],
        2,
      ),
      revision: makeRevision("doc-both", "zh-CN", 2, [
        { id: "h-1", text: "已批准章节" },
      ]),
    }),
    approvedDoc,
    "zh-CN",
  );
  assert.equal(bothSections.defaultSource, "draft");
  assert.equal(bothSections.draftBlocks.length, 2);
  assert.equal(bothSections.approvedBlocks.length, 1);

  const draftRemovedHeadings = await readReferenceSections(
    mockService({
      draft: makeWorkingCopy("doc-both", "zh-CN", [], 2),
      revision: makeRevision("doc-both", "zh-CN", 2, [
        { id: "h-1", text: "已批准章节" },
      ]),
    }),
    approvedDoc,
    "zh-CN",
  );
  assert.equal(draftRemovedHeadings.defaultSource, "approved");
});

test("readReferenceSections respects missing/archived locale variants and propagates 403/404", async () => {
  const enOnly = makeDoc("doc-en", [
    {
      locale: "en",
      title: "English",
      editorialState: "approved",
      approvedRevision: 1,
      reviewRevision: null,
    },
  ]);
  const missingLocale = await readReferenceSections(
    mockService({}),
    enOnly,
    "zh-CN",
  );
  assert.equal(missingLocale.hasVariant, false);
  assert.equal(missingLocale.defaultSource, null);

  const archived = makeDoc("doc-arch", [
    {
      locale: "zh-CN",
      title: "Archived",
      editorialState: "archived",
      approvedRevision: 1,
      reviewRevision: null,
    },
  ]);
  const archivedSections = await readReferenceSections(
    mockService({}),
    archived,
    "zh-CN",
  );
  assert.equal(archivedSections.hasVariant, true);
  assert.equal(archivedSections.variantArchived, true);
  assert.equal(archivedSections.defaultSource, null);

  const active = makeDoc("doc-revoked", [
    {
      locale: "zh-CN",
      title: "Secret",
      editorialState: "draft",
      approvedRevision: null,
      reviewRevision: null,
    },
  ]);
  await assert.rejects(
    () =>
      readReferenceDraft(
        mockService({ draft: new EditorError(403, null) }),
        active,
        "zh-CN",
      ),
    (error) => error instanceof EditorError && error.status === 403,
  );
});

test("KdocEditor link dialog provides clickable same-page headings without requiring manual blockId entry", () => {
  const editorSrc = fs.readFileSync(
    path.join(repoRoot, "packages/kdoc-editor/src/react/KdocEditor.tsx"),
    "utf8",
  );
  assert.match(editorSrc, /scrollToBlock\(/);
  assert.match(editorSrc, /本页章节（点击直接链接）/);
  assert.doesNotMatch(editorSrc, /#section-id/);
  assert.match(editorSrc, /insertDocumentRef\(documentId, blockId\)/);
  assert.match(editorSrc, /if \(!editor\?\.isEditable \|\| !blockId\) return;/);

  const pickerSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/editor/DocumentReferencePicker.tsx",
    ),
    "utf8",
  );
  assert.match(pickerSrc, /data-testid="current-document-blocks"/);
  assert.match(pickerSrc, /本页文本块（当前实时草稿 · 点击直接插入）/);
  // P3-T037: only the inline-link caller may opt into a whole-document target;
  // the block-reference path reuses this picker without allowWholeDocument.
  assert.match(pickerSrc, /allowWholeDocument/);
  assert.match(pickerSrc, /const commitWholeDocument/);
  assert.match(
    pickerSrc,
    /onPick: \(documentId: string, blockId: string \| null\) => void/,
  );
  assert.match(pickerSrc, /disabled=\{confirming \|\| !choice\}/);
});
