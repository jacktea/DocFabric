import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  MAX_FILE_VERSION_NOTE_LENGTH,
  diffFileVersionMetadata,
  filterReferenceCandidatesByMode,
  isFileExtensionChanged,
  isWholeDocumentOnlyTarget,
  shortSha256,
  validateFileVersionNote,
} from "../components/spaces/fileDocumentModel.ts";
import { collectPendingReviews } from "../services/overviewService.ts";
import { bulkItemFailureDetail } from "../components/documents/bulkActionModel.ts";
import type { CoreDocument } from "../services/coreApiTypes.ts";

test("isFileExtensionChanged detects format changes case-insensitively", () => {
  assert.equal(isFileExtensionChanged(".pdf", "manual-v2.PDF"), false);
  assert.equal(isFileExtensionChanged("manual.pdf", "manual-v2.pdf"), false);
  assert.equal(isFileExtensionChanged(".pdf", "manual-v2.docx"), true);
  assert.equal(isFileExtensionChanged(".pdf", "README"), true);
  assert.equal(isFileExtensionChanged("", "notes.txt"), true);
});

test("validateFileVersionNote enforces 500-character ceiling", () => {
  assert.equal(validateFileVersionNote(""), null);
  assert.equal(
    validateFileVersionNote("更".repeat(MAX_FILE_VERSION_NOTE_LENGTH)),
    null,
  );
  assert.match(
    validateFileVersionNote("更".repeat(MAX_FILE_VERSION_NOTE_LENGTH + 1)) ??
      "",
    /500/,
  );
});

test("diffFileVersionMetadata highlights changed filename, extension, size, sha256, and note", () => {
  const rows = diffFileVersionMetadata(
    {
      version: 3,
      originalFilename: "spec-v3.pdf",
      extension: ".pdf",
      byteSize: 2048,
      sha256: "a".repeat(64),
      note: "Added security appendix",
    },
    {
      version: 2,
      originalFilename: "spec-v2.pdf",
      extension: ".pdf",
      byteSize: 1024,
      sha256: "b".repeat(64),
      note: "Initial",
    },
  );
  const byField = Object.fromEntries(rows.map((r) => [r.field, r]));
  assert.equal(byField.originalFilename.changed, true);
  assert.equal(byField.extension.changed, false);
  assert.equal(byField.byteSize.changed, true);
  assert.equal(byField.sha256.changed, true);
  assert.equal(byField.note.changed, true);

  const firstSubmitRows = diffFileVersionMetadata(
    {
      version: 1,
      originalFilename: "spec.pdf",
      extension: ".pdf",
      byteSize: 512,
      sha256: "c".repeat(64),
      note: "",
    },
    null,
  );
  assert.equal(firstSubmitRows[0].previous, "—（首次提交）");
});

test("shortSha256 truncates full digests cleanly", () => {
  const sha = "0123456789abcdef".repeat(4);
  assert.equal(shortSha256(sha), "01234567…89abcdef");
  assert.equal(shortSha256("abcd"), "abcd");
});

test("reference picker mode filter keeps file for documentLink and excludes file for documentRef", () => {
  const items = [
    { id: "k1", documentKind: "kdoc" as const },
    { id: "f1", documentKind: "file" as const },
    { id: "b1", documentKind: "board" as const },
    { id: "legacy" },
  ];
  assert.deepEqual(
    filterReferenceCandidatesByMode(items, true).map((i) => i.id),
    ["k1", "f1", "b1", "legacy"],
  );
  assert.deepEqual(
    filterReferenceCandidatesByMode(items, false).map((i) => i.id),
    ["k1", "legacy"],
  );
  assert.equal(isWholeDocumentOnlyTarget("file"), true);
  assert.equal(isWholeDocumentOnlyTarget("board"), true);
  assert.equal(isWholeDocumentOnlyTarget("kdoc"), false);
});

test("collectPendingReviews includes in_review file documents alongside kdoc variants", () => {
  const docs: CoreDocument[] = [
    {
      documentId: "df_1",
      projectId: "p1",
      spaceId: "s1",
      documentKind: "file",
      title: "Architecture Handbook",
      parentNodeId: null,
      position: 1,
      ancestorPath: [],
      variants: [],
      file: {
        currentVersion: 3,
        editorialState: "in_review",
        reviewVersion: 2,
        approvedVersion: 1,
        originalFilename: "handbook.pdf",
        extension: ".pdf",
        declaredMediaType: "application/pdf",
        mediaType: "application/pdf",
        byteSize: 2048,
        sha256: "a".repeat(64),
        note: "Updated ch3",
        createdAt: "2026-12-23T00:00:00Z",
        createdByUserId: "u1",
        canConvertToKdoc: false,
        previewKind: "pdf",
        previewDowngraded: false,
        assignedReviewerUserId: "u-rev",
        assignedReviewerDisplayName: "Reviewer",
        assignedAt: "2026-12-23T01:00:00Z",
      },
      authorization: {
        principalId: "u-rev",
        organizationId: "o1",
        projectId: "p1",
        spaceId: "s1",
        role: "reviewer",
      },
    },
    {
      documentId: "df_draft",
      projectId: "p1",
      spaceId: "s1",
      documentKind: "file",
      title: "Draft PDF",
      parentNodeId: null,
      position: 2,
      ancestorPath: [],
      variants: [],
      file: {
        currentVersion: 1,
        editorialState: "draft",
        reviewVersion: null,
        approvedVersion: null,
        originalFilename: "draft.pdf",
        extension: ".pdf",
        declaredMediaType: "application/pdf",
        mediaType: "application/pdf",
        byteSize: 1024,
        sha256: "b".repeat(64),
        note: "",
        createdAt: "2026-12-23T00:00:00Z",
        createdByUserId: "u1",
        canConvertToKdoc: false,
        previewKind: "pdf",
        previewDowngraded: false,
      },
      authorization: {
        principalId: "u-rev",
        organizationId: "o1",
        projectId: "p1",
        spaceId: "s1",
        role: "reviewer",
      },
    },
  ];
  const pending = collectPendingReviews(docs);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].documentId, "df_1");
  assert.equal(pending[0].documentKind, "file");
  assert.equal(pending[0].reviewRevision, 2);
  assert.equal(pending[0].approvedRevision, 1);
  assert.equal(pending[0].assignedReviewerUserId, "u-rev");
});

test("bulkItemFailureDetail gives clear message when file skips audience update", () => {
  const msg = bulkItemFailureDetail({
    documentId: "df_1",
    ok: false,
    status: 422,
    code: "VALIDATION_FAILED",
    detail: "document_kind_not_supported",
  });
  assert.match(msg, /受众/);
});

test("new P2-T172 components avoid forbidden internal jargon and native select", () => {
  const dir = path.resolve(import.meta.dirname, "../components/spaces");
  const files = [
    "FileNewVersionDialog.tsx",
    "FileVersionsPanel.tsx",
    "FileReviewView.tsx",
  ];
  for (const name of files) {
    const content = fs.readFileSync(path.join(dir, name), "utf8");
    assert.doesNotMatch(
      content,
      /<select[\s>]/i,
      `${name} used native <select>`,
    );
    assert.doesNotMatch(
      content,
      /\b(AST|S3|WorkingCopy|Presigned)\b/,
      `${name} leaked internal terminology`,
    );
  }
});
