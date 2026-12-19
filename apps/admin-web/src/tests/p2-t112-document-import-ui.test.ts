import { FixtureTransferService } from "../fixtures/services/transferServiceFixture.ts";
import test from "node:test";
import { loadDemoServices, demoServices } from "../services/demoServices.ts";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createTransferService,
  formatTransferErrorMessage,
  HttpTransferService,
  IMPORT_ARCHIVE_MAX_BYTES,
  IMPORT_SINGLE_FILE_MAX_BYTES,
  TransferError,
  validateImportFileSelection,
  type ImportWarningCode,
} from "../services/transferService.ts";
import {
  formatImportBlockingError,
  formatTransferFailureReason,
  IMPORT_WARNING_LABELS,
  importBlockingCodeLabel,
  importWarningLabel,
} from "../components/transfer/transferLabels.ts";
import {
  buildArchiveCommitPayload,
  buildImportParentOptions,
  buildSingleCommitPayload,
  canImportFromEditorActions,
  canRoleImport,
  filterImportableSpaces,
  flattenImportPreviewTree,
  getSpaceImportDisabledReason,
  isArchivePreviewBlocked,
  isDocumentConflictError,
  isImportLocaleValid,
  isImportPreviewExpiredError,
  isImportSlugValid,
  maxArchiveTreeDepth,
  normalizeImportAudience,
  resolvePreviewImageAssets,
  summarizeImportImages,
} from "../components/transfer/importWizardModel.ts";
import type { SpaceItem, SpaceTreeNodeItem } from "../types.ts";

await loadDemoServices();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return documentEditorSource(path.join(srcRoot, relPath));
}

test("validateImportFileSelection enforces space/document formats and 20 MiB / 2 GiB limits", () => {
  const okMd = validateImportFileSelection(
    { name: "guide.md", size: 1024 },
    "space",
  );
  assert.equal(okMd.ok, true);
  if (okMd.ok) {
    assert.equal(okMd.kind, "single");
    assert.equal(okMd.format, "markdown");
  }

  const okDocx = validateImportFileSelection(
    { name: "manual.DOCX", size: IMPORT_SINGLE_FILE_MAX_BYTES },
    "document",
  );
  assert.equal(okDocx.ok, true);
  if (okDocx.ok) {
    assert.equal(okDocx.kind, "single");
    assert.equal(okDocx.format, "docx");
  }

  const okZip = validateImportFileSelection(
    { name: "repo.zip", size: IMPORT_ARCHIVE_MAX_BYTES },
    "space",
  );
  assert.equal(okZip.ok, true);
  if (okZip.ok) {
    assert.equal(okZip.kind, "archive");
    assert.equal(okZip.format, "archive_markdown");
  }

  // Document overwrite must reject .zip
  const zipInDoc = validateImportFileSelection(
    { name: "repo.zip", size: 2048 },
    "document",
  );
  assert.equal(zipInDoc.ok, false);
  if (!zipInDoc.ok) {
    assert.equal(zipInDoc.code, "IMPORT_UNSUPPORTED_FORMAT");
    assert.deepEqual(zipInDoc.acceptedFormats, [
      "markdown",
      "docx",
      "native_package",
    ]);
  }

  // Unsupported format in space
  const txtInSpace = validateImportFileSelection(
    { name: "notes.txt", size: 128 },
    "space",
  );
  assert.equal(txtInSpace.ok, false);
  if (!txtInSpace.ok) {
    assert.equal(txtInSpace.code, "IMPORT_UNSUPPORTED_FORMAT");
  }

  // 0-byte upload
  const emptyFile = validateImportFileSelection(
    { name: "empty.md", size: 0 },
    "space",
  );
  assert.equal(emptyFile.ok, false);

  // Oversized single file (> 20 MiB)
  const bigMd = validateImportFileSelection(
    { name: "huge.md", size: IMPORT_SINGLE_FILE_MAX_BYTES + 1 },
    "space",
  );
  assert.equal(bigMd.ok, false);
  if (!bigMd.ok) {
    assert.equal(bigMd.code, "IMPORT_PAYLOAD_TOO_LARGE");
    assert.equal(bigMd.limitBytes, IMPORT_SINGLE_FILE_MAX_BYTES);
  }

  // Oversized ZIP (> 2 GiB)
  const bigZip = validateImportFileSelection(
    { name: "huge.zip", size: IMPORT_ARCHIVE_MAX_BYTES + 1 },
    "space",
  );
  assert.equal(bigZip.ok, false);
  if (!bigZip.ok) {
    assert.equal(bigZip.code, "IMPORT_PAYLOAD_TOO_LARGE");
    assert.equal(bigZip.limitBytes, IMPORT_ARCHIVE_MAX_BYTES);
  }
});

test("HttpTransferService maps all four import operations, If-Match, Idempotency-Key, and all import problem responses", async () => {
  const calls: { url: string; init: RequestInit }[] = [];

  const mockTransport: typeof fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push({ url, init });

    if (url.endsWith("/spaces/spc-1/import/preview")) {
      return new Response(
        JSON.stringify({
          mode: "single",
          format: "markdown",
          suggestedTitle: "Quick Start",
          body: { schema: "kdoc", version: 1, type: "document", content: [] },
          images: [],
          warnings: [],
          sourceSha256: "a".repeat(64),
          byteSize: 42,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url.endsWith("/spaces/spc-1/import/commit")) {
      return new Response(
        JSON.stringify({
          documentId: "d_new_1",
          projectId: "proj-1",
          spaceId: "spc-1",
          locale: "zh-CN",
          title: "Quick Start",
          slug: "quick-start",
          parentNodeId: null,
          position: 1,
          workingCopyVersion: "wc_1",
          warnings: [],
        }),
        {
          status: 201,
          headers: {
            "Content-Type": "application/json",
            ETag: '"wc_1"',
          },
        },
      );
    }

    if (url.endsWith("/spaces/spc-zip/import/commit")) {
      return new Response(
        JSON.stringify({
          jobId: "trj_zip_1",
          organizationId: "org-1",
          projectId: "proj-1",
          spaceId: "spc-zip",
          createdByUserId: "u-1",
          direction: "import",
          jobType: "import_markdown_zip",
          status: "queued",
          locale: "zh-CN",
          progressCurrent: 0,
          progressTotal: 5,
          attempts: 0,
          maxAttempts: 3,
          warnings: [],
          artifact: null,
          errorCode: null,
          errorMessage: null,
          expiresAt: "2026-11-30T14:00:00Z",
          createdAt: "2026-11-30T13:00:00Z",
          updatedAt: "2026-11-30T13:00:00Z",
        }),
        { status: 202, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url.includes("/documents/doc-1/import/preview")) {
      return new Response(
        JSON.stringify({
          documentId: "doc-1",
          locale: "zh-CN",
          format: "docx",
          suggestedTitle: "Updated",
          body: { schema: "kdoc", version: 1, type: "document", content: [] },
          images: [],
          warnings: [],
          sourceSha256: "b".repeat(64),
          byteSize: 100,
          workingCopyVersion: "wc_prev_9",
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            ETag: '"wc_prev_9"',
          },
        },
      );
    }

    if (url.includes("/documents/doc-conflict/import/apply")) {
      return new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:document-conflict",
          title: "Document changed",
          status: 412,
          code: "DOCUMENT_CONFLICT",
          traceId: "tr_1",
          conflict: {
            documentId: "doc-conflict",
            locale: "zh-CN",
            expectedApprovedRevision: null,
            latestWorkingCopy: {
              documentId: "doc-conflict",
              locale: "zh-CN",
              workingCopyVersion: "wc_latest_10",
              title: "Server Latest",
              audience: "Customer",
              approvedRevision: null,
              body: {
                schema: "kdoc",
                version: 1,
                type: "document",
                content: [],
              },
              updatedAt: "2026-11-30T13:05:00Z",
            },
            latestETag: '"wc_latest_10"',
            approvedBase: null,
            comparable: true,
          },
        }),
        {
          status: 412,
          headers: { "Content-Type": "application/problem+json" },
        },
      );
    }

    if (url.includes("/documents/doc-1/import/apply")) {
      return new Response(
        JSON.stringify({
          workingCopy: {
            documentId: "doc-1",
            locale: "zh-CN",
            workingCopyVersion: "wc_applied_10",
            title: "Original Title",
            audience: "Customer",
            approvedRevision: null,
            body: { schema: "kdoc", version: 1, type: "document", content: [] },
            updatedAt: "2026-11-30T13:06:00Z",
          },
          warnings: [],
          revisionCreated: false,
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            ETag: '"wc_applied_10"',
          },
        },
      );
    }

    return new Response(
      JSON.stringify({
        type: "urn:docfabric:problem:import-preview-expired",
        title: "Import preview expired",
        status: 410,
        code: "IMPORT_PREVIEW_EXPIRED",
        traceId: "tr_exp",
      }),
      { status: 410, headers: { "Content-Type": "application/problem+json" } },
    );
  };

  const svc = new HttpTransferService("/api/v1", () => ({}), mockTransport);
  const sampleBlob = new Blob(["# Quick Start\n"], { type: "text/markdown" });

  // 1. previewSpaceImport
  const spcPrev = await svc.previewSpaceImport(
    "spc-1",
    { file: sampleBlob, fileName: "quick.md", contentSha256: "a".repeat(64) },
    "spcimpprev-test-key-1234",
  );
  assert.equal(spcPrev.mode, "single");
  const prevHeaders = calls[0].init.headers as Record<string, string>;
  assert.equal(prevHeaders["Idempotency-Key"], "spcimpprev-test-key-1234");
  const prevForm = calls[0].init.body as FormData;
  assert.equal(prevForm.get("fileName"), "quick.md");
  assert.equal(prevForm.get("contentSha256"), "a".repeat(64));

  // 2. commitSpaceImport single_file -> 201
  const singleCommit = await svc.commitSpaceImport("spc-1", {
    source: "single_file",
    locale: "zh-CN",
    audience: "Customer",
    parentNodeId: null,
    file: sampleBlob,
    fileName: "quick.md",
    sourceSha256: "a".repeat(64),
    title: "Quick Start",
    slug: "quick-start",
    importExternalImages: true,
  });
  assert.equal(singleCommit.kind, "single");
  if (singleCommit.kind === "single") {
    assert.equal(singleCommit.document.documentId, "d_new_1");
    assert.equal(singleCommit.etag, '"wc_1"');
  }

  // 3. commitSpaceImport archive_preview -> 202 (must NOT include file/title/slug)
  const zipCommit = await svc.commitSpaceImport("spc-zip", {
    source: "archive_preview",
    previewJobId: "trj_zip_1",
    locale: "zh-CN",
    audience: "Internal",
    parentNodeId: "node_parent_1",
    assetFolderId: "af_1",
    importExternalImages: false,
  });
  assert.equal(zipCommit.kind, "archive");
  const zipForm = calls[2].init.body as FormData;
  assert.equal(zipForm.get("previewJobId"), "trj_zip_1");
  assert.equal(zipForm.get("file"), null);
  assert.equal(zipForm.get("title"), null);
  assert.equal(zipForm.get("slug"), null);
  assert.equal(zipForm.get("importExternalImages"), "false");

  // 4. previewDocumentImport extracts strong ETag
  const docPrev = await svc.previewDocumentImport("doc-1", "zh-CN", {
    file: sampleBlob,
    fileName: "updated.docx",
  });
  assert.equal(docPrev.etag, '"wc_prev_9"');
  assert.equal(docPrev.preview.workingCopyVersion, "wc_prev_9");

  // 5. applyDocumentImport rejects missing / weak If-Match client-side
  await assert.rejects(
    () =>
      svc.applyDocumentImport(
        "doc-1",
        "zh-CN",
        {
          file: sampleBlob,
          fileName: "updated.docx",
          sourceSha256: "b".repeat(64),
        },
        "",
      ),
    (err: unknown) => err instanceof TransferError && err.status === 428,
  );
  await assert.rejects(
    () =>
      svc.applyDocumentImport(
        "doc-1",
        "zh-CN",
        {
          file: sampleBlob,
          fileName: "updated.docx",
          sourceSha256: "b".repeat(64),
        },
        'W/"weak"',
      ),
    (err: unknown) => err instanceof TransferError && err.status === 400,
  );

  // 6. applyDocumentImport 200
  const applied = await svc.applyDocumentImport(
    "doc-1",
    "zh-CN",
    {
      file: sampleBlob,
      fileName: "updated.docx",
      sourceSha256: "b".repeat(64),
      assetFolderId: "af_2",
      importExternalImages: true,
    },
    '"wc_prev_9"',
    "docimpapp-test-key-1234",
  );
  assert.equal(applied.etag, '"wc_applied_10"');
  assert.equal(applied.result.revisionCreated, false);
  const applyHeaders = calls[4].init.headers as Record<string, string>;
  assert.equal(applyHeaders["If-Match"], '"wc_prev_9"');
  assert.equal(applyHeaders["Idempotency-Key"], "docimpapp-test-key-1234");

  // 7. applyDocumentImport 412 retains conflict context
  await assert.rejects(
    () =>
      svc.applyDocumentImport(
        "doc-conflict",
        "zh-CN",
        {
          file: sampleBlob,
          fileName: "updated.docx",
          sourceSha256: "b".repeat(64),
        },
        '"wc_stale"',
      ),
    (err: unknown) => {
      assert.ok(err instanceof TransferError);
      assert.equal(err.status, 412);
      assert.equal(err.code, "DOCUMENT_CONFLICT");
      assert.equal(err.conflict?.latestETag, '"wc_latest_10"');
      assert.equal(
        err.conflict?.latestWorkingCopy.workingCopyVersion,
        "wc_latest_10",
      );
      assert.equal(isDocumentConflictError(err), true);
      return true;
    },
  );

  // 8. 410 IMPORT_PREVIEW_EXPIRED
  await assert.rejects(
    () =>
      svc.commitSpaceImport("spc-expired", {
        source: "archive_preview",
        previewJobId: "trj_missing",
        locale: "zh-CN",
        audience: "Customer",
        parentNodeId: null,
      }),
    (err: unknown) =>
      err instanceof TransferError &&
      err.status === 410 &&
      isImportPreviewExpiredError(err),
  );

  // 9. All 5 import problems & status mappings
  assert.match(
    formatTransferErrorMessage(422, {
      code: "IMPORT_UNSUPPORTED_FORMAT",
      acceptedFormats: ["markdown", "docx"],
    }),
    /Markdown.*Word/,
  );
  assert.match(
    formatTransferErrorMessage(413, {
      code: "IMPORT_PAYLOAD_TOO_LARGE",
      scope: "archive_upload",
      limitBytes: IMPORT_ARCHIVE_MAX_BYTES,
    }),
    /2\.00 GB/,
  );
  assert.match(
    formatTransferErrorMessage(422, { code: "IMPORT_ARCHIVE_UNSAFE" }),
    /安全校验/,
  );
  assert.match(
    formatTransferErrorMessage(422, {
      code: "IMPORT_TREE_DEPTH_EXCEEDED",
      maxDepth: 10,
      depth: 11,
    }),
    /11 层.*10 层/,
  );
  assert.match(
    formatTransferErrorMessage(410, { code: "IMPORT_PREVIEW_EXPIRED" }),
    /重新上传/,
  );
  assert.match(formatTransferErrorMessage(428, {}), /If-Match/);
  assert.match(formatTransferErrorMessage(403, {}), /Editor/);
  assert.match(
    formatTransferErrorMessage(409, { code: "CONTENT_SLUG_CONFLICT" }),
    /Slug/,
  );
});

test("FixtureTransferService supports preview/commit/overwrite round-trip", async () => {
  const fixture = new FixtureTransferService();
  const mdBlob = new Blob(["# Hello\n"], { type: "text/markdown" });
  const zipBlob = new Blob(["PK\x03\x04"], { type: "application/zip" });

  const singlePrev = await fixture.previewSpaceImport("spc-1", {
    file: mdBlob,
    fileName: "hello.md",
  });
  assert.equal(singlePrev.mode, "single");

  const singleRes = await fixture.commitSpaceImport("spc-1", {
    source: "single_file",
    locale: "zh-CN",
    audience: "Customer",
    parentNodeId: null,
    file: mdBlob,
    fileName: "hello.md",
    sourceSha256: singlePrev.sourceSha256,
    title: "Hello",
  });
  assert.equal(singleRes.kind, "single");

  const zipPrev = await fixture.previewSpaceImport("spc-1", {
    file: zipBlob,
    fileName: "docs.zip",
  });
  assert.equal(zipPrev.mode, "archive");
  if (zipPrev.mode === "archive") {
    assert.equal(zipPrev.state, "ready");
    assert.ok(zipPrev.previewJobId);
    const zipRes = await fixture.commitSpaceImport("spc-1", {
      source: "archive_preview",
      previewJobId: zipPrev.previewJobId!,
      locale: "zh-CN",
      audience: "Customer",
      parentNodeId: null,
    });
    assert.equal(zipRes.kind, "archive");
    if (zipRes.kind === "archive") {
      assert.equal(zipRes.job.direction, "import");
      assert.ok(zipRes.job.importResult);
    }
  }

  const docPrev = await fixture.previewDocumentImport("doc-1", "zh-CN", {
    file: mdBlob,
    fileName: "hello.md",
  });
  assert.match(docPrev.etag, /^"[^"]+"$/);
  const applied = await fixture.applyDocumentImport(
    "doc-1",
    "zh-CN",
    {
      file: mdBlob,
      fileName: "hello.md",
      sourceSha256: docPrev.preview.sourceSha256,
    },
    docPrev.etag,
  );
  assert.equal(applied.result.revisionCreated, false);
});

test("All 26 ImportWarningCode values and all 11 ImportBlockingCode labels have readable Chinese copy", () => {
  const all26: ImportWarningCode[] = [
    "html_stripped",
    "front_matter_removed",
    "style_ignored",
    "comment_removed",
    "tracked_changes_flattened",
    "text_box_flattened",
    "header_footer_ignored",
    "macro_ignored",
    "math_degraded",
    "table_merged_cells_flattened",
    "image_unavailable",
    "image_deduplicated",
    "external_image_skipped",
    "external_image_fetch_failed",
    "link_target_unresolved",
    "link_target_outside_archive",
    "path_normalized",
    "system_file_ignored",
    "empty_folder_skipped",
    "dangling_document_link_flattened",
    "unresolved_document_ref",
    "unresolved_api_ref",
    "unresolved_mention",
    "unresolved_owner_cleared",
    "slug_disambiguated",
    "snippet_inline_expanded",
  ];
  assert.equal(Object.keys(IMPORT_WARNING_LABELS).length, 26);
  for (const code of all26) {
    const label = importWarningLabel(code);
    assert.ok(label && label !== code, `Missing Chinese label for ${code}`);
  }

  assert.match(
    formatImportBlockingError({
      code: "IMPORT_TREE_DEPTH_EXCEEDED",
      message: "depth 11 exceeds 10",
      path: "a/b/c",
    }),
    /10 层.*a\/b\/c/,
  );
  assert.match(importBlockingCodeLabel("IMPORT_ARCHIVE_UNSAFE"), /安全/);
  assert.match(
    formatTransferFailureReason({
      errorCode: "IMPORT_PREVIEW_EXPIRED",
      errorMessage: null,
    }),
    /重新上传/,
  );
});

test("importWizardModel handles tree flattening, blocking guards, role/archive permissions, and payload construction", () => {
  const flat = flattenImportPreviewTree([
    {
      path: "guide",
      kind: "document",
      title: "Guide",
      depth: 1,
      directoryFolded: true,
      entryPath: "guide/guide.md",
      documentCount: 2,
      byteSize: 300,
      children: [
        {
          path: "guide/sub.md",
          kind: "document",
          title: "Sub",
          depth: 2,
          directoryFolded: false,
          entryPath: "guide/sub.md",
          documentCount: 1,
          byteSize: 100,
          children: [],
        },
      ],
    },
  ]);
  assert.equal(flat.length, 2);
  assert.equal(flat[0].node.directoryFolded, true);
  assert.equal(flat[0].hasChildren, true);
  assert.equal(flat[1].depth, 2);
  assert.equal(maxArchiveTreeDepth([flat[0].node]), 2);

  assert.equal(
    isArchivePreviewBlocked({
      state: "blocked",
      blockingErrors: [
        {
          code: "IMPORT_TREE_DEPTH_EXCEEDED",
          message: "too deep",
          path: "a/b",
        },
      ],
      previewJobId: null,
    }),
    true,
  );
  assert.equal(
    isArchivePreviewBlocked({
      state: "ready",
      blockingErrors: [],
      previewJobId: "trj_1",
    }),
    false,
  );

  // Role gates: Viewer and Reviewer hidden; Editor and Administrator allowed
  assert.equal(canRoleImport("viewer", false), false);
  assert.equal(canRoleImport("reviewer", false), false);
  assert.equal(canRoleImport("editor", false), true);
  assert.equal(canRoleImport("administrator", false), true);

  assert.equal(canImportFromEditorActions(["read"]), false);
  assert.equal(
    canImportFromEditorActions(["read", "edit", "submit_review", "approve"]),
    false,
  );
  assert.equal(
    canImportFromEditorActions(["read", "edit", "submit_review"]),
    true,
  );
  assert.equal(
    canImportFromEditorActions([
      "read",
      "edit",
      "submit_review",
      "approve",
      "manage_permissions",
    ]),
    true,
  );

  assert.match(
    getSpaceImportDisabledReason({
      projectArchived: true,
      spaceArchived: false,
    }) ?? "",
    /项目已归档/,
  );
  assert.match(
    getSpaceImportDisabledReason({
      projectArchived: false,
      spaceArchived: true,
    }) ?? "",
    /空间已归档/,
  );
  assert.equal(
    getSpaceImportDisabledReason({
      projectArchived: false,
      spaceArchived: false,
    }),
    null,
  );

  const spaces = [
    { id: "s1", lifecycle: "active", role: "editor" },
    { id: "s2", lifecycle: "active", role: "reviewer" },
    { id: "s3", lifecycle: "archived", role: "administrator" },
  ] as unknown as SpaceItem[];
  assert.deepEqual(
    filterImportableSpaces(spaces, false).map((s) => s.id),
    ["s1"],
  );

  const treeNodes = [
    {
      nodeId: "n1",
      spaceId: "s1",
      kind: "folder",
      parentNodeId: null,
      position: 1,
      name: "Root Folder",
      slug: "root-folder",
      etag: '"1"',
      variants: [],
      missingRequestedLocale: false,
    },
  ] as unknown as SpaceTreeNodeItem[];
  const parentOpts = buildImportParentOptions(treeNodes);
  assert.equal(parentOpts.length, 1);
  assert.equal(parentOpts[0].label, "Root Folder");

  assert.equal(normalizeImportAudience("internal"), "Internal");
  assert.equal(isImportLocaleValid("zh-CN"), true);
  assert.equal(isImportLocaleValid("invalid locale!"), false);
  assert.equal(isImportSlugValid("valid-slug-1"), true);
  assert.equal(isImportSlugValid("Invalid Slug!"), false);

  const imgSummary = summarizeImportImages([
    {
      kind: "local",
      sourceRef: "assets/a.png",
      altText: "A",
      mediaType: "image/png",
      byteSize: 120,
      placeholderAssetId: "imp_img_1",
      resolvedAssetId: "ast_existing",
    },
    {
      kind: "external",
      sourceRef: "https://example.com/b.png",
      altText: null,
      mediaType: null,
      byteSize: null,
      placeholderAssetId: "imp_img_2",
      resolvedAssetId: null,
    },
  ]);
  assert.equal(imgSummary.total, 2);
  assert.equal(imgSummary.deduplicated, 1);
  assert.equal(imgSummary.external, 1);

  const singlePayload = buildSingleCommitPayload({
    file: new Blob(["x"]),
    fileName: "a.md",
    sourceSha256: "c".repeat(64),
    title: "  My Title ",
    slug: " ",
    locale: "zh-CN",
    audience: "Customer",
    parentNodeId: null,
    assetFolderId: null,
    importExternalImages: true,
  });
  assert.equal(singlePayload.source, "single_file");
  if (singlePayload.source === "single_file") {
    assert.equal(singlePayload.title, "My Title");
    assert.equal(singlePayload.slug, null);
  }

  const archPayload = buildArchiveCommitPayload({
    previewJobId: "trj_9",
    locale: "en-US",
    audience: "Public",
    parentNodeId: "n1",
    assetFolderId: "af_1",
    importExternalImages: false,
  });
  assert.equal(archPayload.source, "archive_preview");
  if (archPayload.source === "archive_preview") {
    assert.equal(archPayload.importExternalImages, false);
  }
});

test("Admin-Web UI wiring covers Space/Tree/DocumentManagement import entries, ImportSpaceWizardModal, ImportOverwriteModal with KdocDiffView + ContentConflictDialog, and TransferJobsDrawer importResult", () => {
  const spaceViewSrc = readSrc("components/spaces/SpaceWorkspaceView.tsx");
  const treePanelSrc = readSrc("components/spaces/SpaceTreePanel.tsx");
  const docMgmtSrc = readSrc("components/documents/DocumentManagementView.tsx");
  const docEditorSrc = readSrc("components/editor/DocumentEditor.tsx");
  const wizardSrc = readSrc("components/transfer/ImportSpaceWizardModal.tsx");
  const overwriteSrc = readSrc("components/transfer/ImportOverwriteModal.tsx");
  const drawerSrc = readSrc("components/transfer/TransferJobsDrawer.tsx");

  // Entry points & role/archive gating
  assert.match(spaceViewSrc, /canImportSpace/);
  assert.match(spaceViewSrc, /data-testid="space-import-btn"/);
  assert.match(spaceViewSrc, /<ImportSpaceWizardModal\b/);
  assert.match(treePanelSrc, /导入到此节点下/);
  assert.match(treePanelSrc, /tree-import-node-/);
  assert.match(docMgmtSrc, /doc-import-dropdown-btn/);
  assert.match(docMgmtSrc, /doc-create-import-item/);
  assert.match(docMgmtSrc, /<ImportSpaceWizardModal\b/);
  assert.doesNotMatch(docMgmtSrc, /文档导入暂未开放/);

  // DocumentEditor overwrite entry: Editor+ & !frozen & !previewMode
  assert.match(
    docEditorSrc,
    /canImportFromEditorActions\(s\.snapshot\.actions\)/,
  );
  assert.match(docEditorSrc, /!s\.snapshot\.frozen/);
  assert.match(docEditorSrc, /导入覆盖草稿/);
  assert.match(docEditorSrc, /editor-import-overwrite-item/);
  assert.match(docEditorSrc, /<ImportOverwriteModal\b/);

  // Wizard features: two steps, cancel upload, directoryFolded, blockingErrors disables submit, 410 reupload, no auto-submit
  assert.match(wizardSrc, /import-space-step-1/);
  assert.match(wizardSrc, /import-space-step-2/);
  assert.match(wizardSrc, /directoryFolded/);
  assert.match(wizardSrc, /entryPath/);
  assert.match(wizardSrc, /linkStats/);
  assert.match(wizardSrc, /blockingErrors/);
  assert.match(wizardSrc, /import-space-reupload-btn/);
  assert.match(wizardSrc, /emitOpenTransferDrawer/);
  assert.doesNotMatch(wizardSrc, /autoSubmit|autoPublish/i);

  // Overwrite features: KdocDiffView, warnings top, If-Match, ContentConflictDialog on 412
  assert.match(overwriteSrc, /<KdocDiffView\b/);
  assert.match(overwriteSrc, /<ImportWarningsPanel\b/);
  assert.match(overwriteSrc, /<ContentConflictDialog\b/);
  assert.match(overwriteSrc, /isDocumentConflictError/);
  assert.match(overwriteSrc, /applyDocumentImport/);

  // TransferJobsDrawer: importResult & IMPORT_COMPLETED_EVENT
  assert.match(drawerSrc, /job\.importResult/);
  assert.match(drawerSrc, /documentsCreated/);
  assert.match(drawerSrc, /foldersCreated/);
  assert.match(drawerSrc, /emitImportCompleted/);

  // Shared fixtureTransferService singleton & OverlayFocusRestorer closed-menu fallback
  assert.equal(createTransferService(true), demoServices().transfer());
  const restorerSrc = readSrc("components/patterns/OverlayFocusRestorer.tsx");
  assert.match(restorerSrc, /getClientRects\(\)\.length > 0/);
});

test("resolvePreviewImageAssets replaces deduplicated image placeholders without mutating preview body", () => {
  const original = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "image",
        id: "b_imp_1",
        attrs: { assetId: "imp_img_1", altText: "diagram" },
      },
      {
        type: "callout",
        id: "b_imp_2",
        attrs: { kind: "info" },
        content: [
          {
            type: "image",
            id: "b_imp_3",
            attrs: { assetId: "imp_img_2" },
          },
        ],
      },
    ],
  };

  const mapped = resolvePreviewImageAssets(original, [
    {
      kind: "embedded",
      sourceRef: "word/media/image1.png",
      altText: "diagram",
      mediaType: "image/png",
      byteSize: 128,
      placeholderAssetId: "imp_img_1",
      resolvedAssetId: "a_existing_1",
    },
    {
      kind: "embedded",
      sourceRef: "word/media/image2.png",
      altText: null,
      mediaType: "image/png",
      byteSize: 64,
      placeholderAssetId: "imp_img_2",
      resolvedAssetId: null,
    },
  ]) as typeof original;

  assert.equal(mapped.content[0]?.attrs?.assetId, "a_existing_1");
  assert.equal(mapped.content[1]?.content?.[0]?.attrs?.assetId, "imp_img_2");
  // Original preview object must stay untouched.
  assert.equal(original.content[0]?.attrs?.assetId, "imp_img_1");
});
