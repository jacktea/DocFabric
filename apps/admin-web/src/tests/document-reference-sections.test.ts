import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractBodyBlockIds,
  extractBodyHeadings,
  readReferenceDraft,
  readReferenceSections,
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
    membership: { collectionIds: [], primaryCollectionId: null },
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
    applicableProductVersionIds: [],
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
    applicableProductVersionIds: [],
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
    async updateMembership() {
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

test("extractBodyHeadings and extractBodyBlockIds handle both Tiptap JSON and KDoc JSON and skip codeBlocks", () => {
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
        attrs: { id: "cb-1" },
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
    ],
  };
  assert.deepEqual(extractBodyHeadings(tiptapBody), [
    { id: "h-live-1", title: "实时一级标题", level: 1 },
    { id: "h-nested", title: "嵌套章节", level: 3 },
  ]);
  const ids = extractBodyBlockIds(tiptapBody);
  assert.deepEqual([...ids], ["h-live-1", "cb-1", "call-1", "h-nested"]);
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
  assert.deepEqual(sections.liveHeadings, [
    { id: "b_unsaved", title: "刚输入的新章节", level: 2 },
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
  assert.deepEqual(unapprovedSections.draftHeadings, [
    { id: "h-draft", title: "草稿章节", level: 2 },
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
  assert.equal(bothSections.draftHeadings.length, 2);
  assert.equal(bothSections.approvedHeadings.length, 1);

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

  const pickerSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/editor/DocumentReferencePicker.tsx",
    ),
    "utf8",
  );
  assert.match(pickerSrc, /data-testid="current-document-headings"/);
  assert.match(pickerSrc, /本页章节（当前实时草稿 · 点击直接插入）/);
});
