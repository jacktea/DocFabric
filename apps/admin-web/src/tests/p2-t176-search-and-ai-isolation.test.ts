import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ProjectSearchHit } from "../services/searchService.ts";
import {
  projectSearchHitHref,
  searchHitDisplayKind,
} from "../components/search/searchNavigation.ts";

const srcRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const readSrc = (rel: string) => readFileSync(join(srcRoot, rel), "utf8");

function makeDocHit(
  overrides: Partial<ProjectSearchHit> = {},
): ProjectSearchHit {
  return {
    documentKey: "adm:proj_1:doc_1:und",
    indexId: "adm-6-proj_1-5-doc_1-und",
    kind: "document",
    projectId: "proj_1",
    spaceId: "sp_1",
    spaceName: "手册空间",
    documentId: "doc_1",
    locale: "und",
    editorialState: "approved",
    title: "示例条目",
    bodySnippet: "示例摘要",
    highlights: { title: "示例条目", bodyText: "" },
    audience: "Public",
    updatedAt: "2026-12-23T06:00:00.000000Z",
    ...overrides,
  };
}

test("searchHitDisplayKind distinguishes kdoc, file (with extension icon), and board", () => {
  const kdoc = searchHitDisplayKind(
    makeDocHit({ documentKind: "kdoc", locale: "zh-CN" }),
  );
  assert.equal(kdoc.label, "文档");
  assert.equal(kdoc.icon, "description");

  const pdfFile = searchHitDisplayKind(
    makeDocHit({
      documentId: "df_1",
      documentKind: "file",
      fileExtension: ".pdf",
      originalFilename: "manual.pdf",
    }),
  );
  assert.equal(pdfFile.label, "PDF 文档");
  assert.equal(pdfFile.icon, "picture_as_pdf");

  const board = searchHitDisplayKind(
    makeDocHit({ documentId: "bd_1", documentKind: "board" }),
  );
  assert.equal(board.label, "画板");
  assert.equal(board.icon, "drawing");
});

test("projectSearchHitHref navigates file and board hits straight into space workspace without locale=und noise", () => {
  const fileHref = projectSearchHitHref(
    "proj_1",
    makeDocHit({
      documentId: "df_1",
      documentKind: "file",
      fileExtension: ".pdf",
      locale: "und",
    }),
    false,
  );
  assert.ok(fileHref, "file hit must produce href");
  assert.ok(fileHref.includes("/projects/proj_1/spaces/sp_1"));
  assert.ok(fileHref.includes("df_1"));
  assert.equal(fileHref.includes("locale=und"), false);

  const boardHref = projectSearchHitHref(
    "proj_1",
    makeDocHit({
      documentId: "bd_1",
      documentKind: "board",
      locale: "und",
    }),
    false,
  );
  assert.ok(boardHref, "board hit must produce href");
  assert.ok(boardHref.includes("/projects/proj_1/spaces/sp_1"));
  assert.ok(boardHref.includes("bd_1"));
  assert.equal(boardHref.includes("locale=und"), false);
});

test("admin-web search components render file and board badges and hide AI actions on non-kdoc documents", () => {
  const quickSearch = readSrc("components/search/ProjectQuickSearch.tsx");
  const searchView = readSrc("components/search/ProjectSearchView.tsx");
  const commandPalette = readSrc("components/shell/CommandPalette.tsx");
  assert.match(quickSearch, /searchHitDisplayKind/);
  assert.match(searchView, /searchHitDisplayKind/);
  assert.match(commandPalette, /searchHitDisplayKind/);

  const fileView = readSrc("components/spaces/FileDocumentView.tsx");
  const boardView = readSrc("components/spaces/BoardDocumentView.tsx");
  for (const [name, content] of [
    ["FileDocumentView", fileView],
    ["BoardDocumentView", boardView],
  ] as const) {
    assert.doesNotMatch(
      content,
      /DocumentAiMenu|DocumentAiModal|VariantTranslationModal|GenerateFaqDraftsModal|ai-doc-actions-btn|ai-translate-variant-btn/,
      `${name} must not expose AI authoring, translation, or doc-to-FAQ UI`,
    );
  }

  const faqModal = readSrc("components/ai/GenerateFaqDraftsModal.tsx");
  assert.match(
    faqModal,
    /isNonKdocDocument|filterKdocDocuments|documentKind/,
    "GenerateFaqDraftsModal picker must exclude file and board documents",
  );

  const bulkBar = readSrc("components/documents/DocumentBulkActionBar.tsx");
  assert.match(
    bulkBar,
    /filterKdocDocuments/,
    "DocumentBulkActionBar must filter out file and board documents before AI FAQ generation",
  );
});
