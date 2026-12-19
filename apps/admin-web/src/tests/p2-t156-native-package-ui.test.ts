import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FixtureTransferService } from "../fixtures/services/transferServiceFixture.ts";
import {
  createTransferIdempotencyKey,
  formatTransferErrorMessage,
  HttpTransferService,
  TransferError,
  validateImportFileSelection,
  IMPORT_ARCHIVE_MAX_BYTES,
  type NativePackageImportPreview,
  type TransferJob,
} from "../services/transferService.ts";
import {
  buildNativeCommitPayload,
  isNativePackagePreviewBlocked,
} from "../components/transfer/importWizardModel.ts";
import {
  formatTransferFailureReason,
  importWarningLabel,
  transferJobTypeLabel,
} from "../components/transfer/transferLabels.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(srcRoot, relPath), "utf8");
}

function baseJob(overrides: Partial<TransferJob> = {}): TransferJob {
  return {
    jobId: "trj-native-1",
    organizationId: "org-1",
    projectId: "prj-1",
    spaceId: "spc-1",
    createdByUserId: "usr-1",
    direction: "import",
    jobType: "import_space_native",
    status: "queued",
    locale: null,
    progressCurrent: 0,
    progressTotal: 2,
    attempts: 0,
    maxAttempts: 3,
    warnings: [],
    artifact: null,
    errorCode: null,
    errorMessage: null,
    expiresAt: "2026-12-19T22:00:00Z",
    createdAt: "2026-12-19T21:00:00Z",
    updatedAt: "2026-12-19T21:00:00Z",
    ...overrides,
  };
}

function nativePreview(
  overrides: Partial<NativePackageImportPreview> = {},
): NativePackageImportPreview {
  return {
    mode: "native_package",
    state: "ready",
    format: "native_package",
    kind: "space",
    scope: "full",
    contentMode: "working_copy",
    locales: ["zh-CN", "en-US"],
    spaceSummary: {
      name: "导入的知识空间",
      requestedSlug: "imported-space",
      resolvedSlug: "imported-space",
      defaultAudience: "Customer",
      defaultLocale: "zh-CN",
    },
    documentCount: 2,
    variantCount: 3,
    folderCount: 1,
    resources: {
      assetsReused: 1,
      assetsCreated: 1,
      drawingsReused: 0,
      drawingsCreated: 0,
      snippetsReused: 1,
      snippetsCreated: 0,
    },
    missingSnippets: [],
    requiresReviewerForSnippets: false,
    slugAdjustments: [],
    warnings: [],
    blockingErrors: [],
    sourceSha256: "a".repeat(64),
    byteSize: 2048,
    previewJobId: "trj-preview-1",
    expiresAt: "2026-12-19T22:00:00Z",
    ...overrides,
  };
}

test("P2-T156 validateImportFileSelection accepts .dfpkg for space and document with the archive ceiling", () => {
  const space = validateImportFileSelection(
    { name: "Knowledge.DFPKG", size: IMPORT_ARCHIVE_MAX_BYTES },
    "space",
  );
  assert.equal(space.ok, true);
  if (space.ok) {
    assert.equal(space.kind, "native");
    assert.equal(space.format, "native_package");
    assert.equal(space.limitBytes, IMPORT_ARCHIVE_MAX_BYTES);
  }
  const doc = validateImportFileSelection(
    { name: "guide.dfpkg", size: 1024 },
    "document",
  );
  assert.equal(doc.ok, true);
  if (doc.ok) {
    assert.equal(doc.kind, "native");
    assert.equal(doc.format, "native_package");
  }
  const tooBig = validateImportFileSelection(
    { name: "huge.dfpkg", size: IMPORT_ARCHIVE_MAX_BYTES + 1 },
    "space",
  );
  assert.equal(tooBig.ok, false);
  if (!tooBig.ok) {
    assert.equal(tooBig.code, "IMPORT_PAYLOAD_TOO_LARGE");
    assert.equal(tooBig.limitBytes, IMPORT_ARCHIVE_MAX_BYTES);
  }
});

test("P2-T156 HttpTransferService covers native document/space export, project new-space preview/commit, and native import payloads", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const previewPayload = nativePreview();

  const mockTransport: typeof fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push({ url, init });

    if (url.endsWith("/documents/doc-1/export")) {
      return new Response(new Blob(["PK\x03\x04native"]), {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.docfabric.package+zip",
          "Content-Disposition": 'attachment; filename="guide.dfpkg"',
          "X-DocFabric-Export-Warnings": '["missing_locale"]',
        },
      });
    }
    if (url.endsWith("/spaces/spc-1/export-jobs")) {
      return new Response(
        JSON.stringify(
          baseJob({ direction: "export", jobType: "export_space_native" }),
        ),
        { status: 202, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/spaces/spc-2/import/commit")) {
      return new Response(
        JSON.stringify(
          baseJob({
            spaceId: "spc-2",
            jobType: "import_space_native",
          }),
        ),
        { status: 202, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/documents/doc-1/import/apply")) {
      return new Response(
        JSON.stringify({
          workingCopy: {
            documentId: "doc-1",
            locale: "zh-CN",
            workingCopyVersion: "wc_applied",
            title: "Title",
            audience: "Customer",
            approvedRevision: null,
            body: { schema: "kdoc", version: 1, type: "document", content: [] },
          },
          warnings: [],
          revisionCreated: false,
          appliedLocales: ["zh-CN", "en-US"],
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            ETag: '"wc_applied"',
          },
        },
      );
    }
    if (url.endsWith("/projects/prj-1/spaces/import/preview")) {
      return new Response(JSON.stringify(previewPayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/projects/prj-1/spaces/import/commit")) {
      return new Response(
        JSON.stringify(
          baseJob({
            spaceId: null,
            jobType: "import_new_space_native",
          }),
        ),
        { status: 202, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(null, { status: 404 });
  };

  const service = new HttpTransferService("/api/v1", () => ({}), mockTransport);
  const blob = new Blob(["PK\x03\x04"], { type: "application/zip" });

  const exported = await service.exportDocumentSync("doc-1", {
    format: "native_package",
    locale: null,
    locales: ["zh-CN", "en-US"],
    source: "approved",
    revision: null,
  });
  assert.equal(exported.filename, "guide.dfpkg");
  assert.equal(exported.mediaType, "application/vnd.docfabric.package+zip");
  assert.deepEqual(exported.warningCodes, ["missing_locale"]);
  assert.equal(
    calls[0].init.body,
    JSON.stringify({
      format: "native_package",
      source: "approved",
      revision: null,
      locales: ["zh-CN", "en-US"],
    }),
  );

  const spaceJob = await service.createSpaceExportJob(
    "spc-1",
    {
      format: "native_package",
      locale: null,
      locales: ["zh-CN"],
      contentMode: "latest_draft",
      rootNodeId: "node-1",
      pdfOptions: null,
    },
    createTransferIdempotencyKey("spaceexp"),
  );
  assert.equal(spaceJob.jobType, "export_space_native");
  const spaceBody = JSON.parse(String(calls[1].init.body));
  assert.equal(spaceBody.format, "native_package");
  assert.equal(spaceBody.contentMode, "latest_draft");
  assert.deepEqual(spaceBody.locales, ["zh-CN"]);
  assert.equal(spaceBody.rootNodeId, "node-1");
  assert.equal(spaceBody.pdfOptions, null);
  assert.equal("locale" in spaceBody, false);

  // Existing-space native commit sends no locale/audience/file parts.
  const nativeCommit = await service.commitSpaceImport("spc-2", {
    source: "native_package_preview",
    previewJobId: "trj-preview-1",
    parentNodeId: "node-parent",
    assetFolderId: "af_1",
    snippetFallbackMode: "inline_expand",
  });
  assert.equal(nativeCommit.kind, "archive");
  const commitForm = calls[2].init.body as FormData;
  assert.equal(commitForm.get("source"), "native_package_preview");
  assert.equal(commitForm.get("previewJobId"), "trj-preview-1");
  assert.equal(commitForm.get("parentNodeId"), "node-parent");
  assert.equal(commitForm.get("assetFolderId"), "af_1");
  assert.equal(commitForm.get("snippetFallbackMode"), "inline_expand");
  assert.equal(commitForm.get("locale"), null);
  assert.equal(commitForm.get("audience"), null);
  assert.equal(commitForm.get("file"), null);
  assert.equal(commitForm.get("importExternalImages"), null);

  const applied = await service.applyDocumentImport(
    "doc-1",
    "zh-CN",
    {
      file: blob,
      fileName: "guide.dfpkg",
      sourceSha256: "b".repeat(64),
      selectedLocales: ["zh-CN", "en-US"],
      snippetFallbackMode: "inline_expand",
    },
    '"wc_prev"',
    "docimpapp-test-key-1234",
  );
  assert.deepEqual(applied.result.appliedLocales, ["zh-CN", "en-US"]);
  const applyForm = calls[3].init.body as FormData;
  assert.deepEqual(JSON.parse(String(applyForm.get("selectedLocales"))), [
    "zh-CN",
    "en-US",
  ]);
  assert.equal(applyForm.get("snippetFallbackMode"), "inline_expand");
  const applyHeaders = calls[3].init.headers as Record<string, string>;
  assert.equal(applyHeaders["If-Match"], '"wc_prev"');

  const projectPreview = await service.previewProjectSpaceImport(
    "prj-1",
    { file: blob, fileName: "space.dfpkg" },
    "prjimpprev-test-key-1234",
  );
  assert.equal(projectPreview.mode, "native_package");
  const previewForm = calls[4].init.body as FormData;
  assert.equal(previewForm.get("fileName"), "space.dfpkg");
  assert.ok(previewForm.get("file"));
  const previewHeaders = calls[4].init.headers as Record<string, string>;
  assert.equal(previewHeaders["Idempotency-Key"], "prjimpprev-test-key-1234");

  const projectCommit = await service.commitProjectSpaceImport(
    "prj-1",
    {
      previewJobId: "trj-preview-1",
      name: "新知识空间",
      slug: "new-space",
      snippetFallbackMode: "strict",
    },
    "prjimpcom-test-key-1234",
  );
  assert.equal(projectCommit.jobType, "import_new_space_native");
  assert.equal(
    calls[5].init.body,
    JSON.stringify({
      previewJobId: "trj-preview-1",
      name: "新知识空间",
      slug: "new-space",
      snippetFallbackMode: "strict",
    }),
  );
});

test("P2-T156 error copy maps native package failures (403/412/422) without internal terms", () => {
  const forbidden = /KDoc|AST|\bS3\b|RustFS|Schema|WorkingCopy|SHA-256/;
  const forbiddenError = new TransferError(403, {
    code: "SNIPPET_APPROVAL_FORBIDDEN",
    missingSnippets: [
      {
        originalId: "snp_1",
        name: "通用注意事项",
        revision: 1,
        locales: ["zh-CN"],
      },
    ],
  });
  assert.equal(forbiddenError.status, 403);
  assert.equal(forbiddenError.code, "SNIPPET_APPROVAL_FORBIDDEN");
  assert.equal(forbiddenError.missingSnippets?.length, 1);
  assert.match(forbiddenError.message, /通用注意事项/);
  assert.doesNotMatch(forbiddenError.message, forbidden);

  const messages = [
    formatTransferErrorMessage(422, { code: "INVALID_PACKAGE_KIND" }),
    formatTransferErrorMessage(422, { code: "PACKAGE_INTEGRITY_FAILED" }),
    formatTransferErrorMessage(422, { code: "INVALID_PACKAGE_STRUCTURE" }),
    formatTransferErrorMessage(422, { code: "UNSUPPORTED_PACKAGE_VERSION" }),
    formatTransferErrorMessage(422, { code: "TRANSFER_LIMIT_EXCEEDED" }),
    formatTransferErrorMessage(422, {
      code: "IMPORT_UNSUPPORTED_FORMAT",
      acceptedFormats: ["markdown", "docx", "native_package"],
    }),
    formatTransferErrorMessage(412, {}),
    formatTransferErrorMessage(403, {}),
    formatTransferErrorMessage(409, { code: "ARCHIVED" }),
  ];
  for (const message of messages) {
    assert.ok(message.length > 0);
    assert.doesNotMatch(message, forbidden);
  }
  assert.match(messages[0], /原生包类型/);
  assert.match(messages[4], /上限/);

  assert.match(
    formatTransferFailureReason({
      errorCode: "PACKAGE_INTEGRITY_FAILED",
      errorMessage: null,
    }),
    /完整性/,
  );
  assert.match(
    formatTransferFailureReason({
      errorCode: "INVALID_PACKAGE_STRUCTURE",
      errorMessage: null,
    }),
    /结构/,
  );
  assert.match(
    formatTransferFailureReason({
      errorCode: "SNIPPET_APPROVAL_FORBIDDEN",
      errorMessage: null,
    }),
    /展开/,
  );
  assert.match(importWarningLabel("snippet_inline_expanded"), /展开/);
  assert.equal(
    transferJobTypeLabel("export_space_native"),
    "整库 DocFabric 原生包导出",
  );
  assert.match(transferJobTypeLabel("import_space_native"), /当前空间/);
  assert.match(transferJobTypeLabel("import_new_space_native"), /新知识空间/);
});

test("P2-T156 FixtureTransferService supports native package preview/commit/export round-trips", async () => {
  const fixture = new FixtureTransferService();
  const dfpkg = new Blob(["PK\x03\x04fixture"], {
    type: "application/vnd.docfabric.package+zip",
  });

  const docExport = await fixture.exportDocumentSync("doc-1", {
    format: "native_package",
    locale: null,
    locales: ["zh-CN", "en-US"],
    source: "working_copy",
    revision: null,
  });
  assert.equal(docExport.filename, "doc-1.dfpkg");
  assert.equal(docExport.mediaType, "application/vnd.docfabric.package+zip");

  const spaceExport = await fixture.createSpaceExportJob("spc-1", {
    format: "native_package",
    locale: null,
    locales: ["zh-CN"],
    contentMode: "approved",
    rootNodeId: null,
    pdfOptions: null,
  });
  assert.equal(spaceExport.jobType, "export_space_native");
  assert.match(spaceExport.artifact?.filename ?? "", /\.dfpkg$/);

  // Existing Space native package preview + commit (space package -> async job).
  const spacePreview = await fixture.previewSpaceImport("spc-1", {
    file: dfpkg,
    fileName: "knowledge.dfpkg",
  });
  assert.equal(spacePreview.mode, "native_package");
  if (spacePreview.mode !== "native_package") {
    assert.fail("expected native_package preview");
  }
  assert.equal(spacePreview.kind, "space");
  assert.ok(spacePreview.previewJobId);
  const spaceCommit = await fixture.commitSpaceImport("spc-1", {
    source: "native_package_preview",
    previewJobId: spacePreview.previewJobId!,
    parentNodeId: null,
    assetFolderId: null,
    snippetFallbackMode: "strict",
  });
  assert.equal(spaceCommit.kind, "archive");
  if (spaceCommit.kind === "archive") {
    assert.equal(spaceCommit.job.jobType, "import_space_native");
    assert.equal(spaceCommit.job.importResult?.variantsCreated, 3);
    assert.equal(spaceCommit.job.importResult?.snippetsReused, 1);
  }

  // Single-document native package compatibility in the existing Space wizard.
  const singlePreview = await fixture.previewSpaceImport("spc-1", {
    file: dfpkg,
    fileName: "single-document.dfpkg",
  });
  assert.equal(singlePreview.mode, "native_package");
  if (singlePreview.mode !== "native_package") {
    assert.fail("expected native_package preview");
  }
  assert.equal(singlePreview.kind, "document");
  const singleCommit = await fixture.commitSpaceImport("spc-1", {
    source: "native_package_preview",
    previewJobId: singlePreview.previewJobId!,
    parentNodeId: "node-1",
  });
  assert.equal(singleCommit.kind, "single");

  // Document overwrite native preview + multi-locale apply + snippet fallback.
  const docPreview = await fixture.previewDocumentImport("doc-1", "zh-CN", {
    file: dfpkg,
    fileName: "guide.dfpkg",
  });
  assert.equal(docPreview.preview.format, "native_package");
  assert.equal(docPreview.preview.nativeVariants?.length, 2);
  assert.equal(docPreview.preview.nativeVariants?.[0].locale, "zh-CN");
  assert.equal(docPreview.preview.nativeVariants?.[1].locale, "en-US");
  const applied = await fixture.applyDocumentImport(
    "doc-1",
    "zh-CN",
    {
      file: dfpkg,
      fileName: "guide.dfpkg",
      sourceSha256: docPreview.preview.sourceSha256,
      selectedLocales: ["zh-CN", "en-US"],
      snippetFallbackMode: "strict",
    },
    docPreview.etag,
  );
  assert.deepEqual(applied.result.appliedLocales, ["zh-CN", "en-US"]);

  const snippetPreview = await fixture.previewDocumentImport("doc-1", "zh-CN", {
    file: dfpkg,
    fileName: "missing-snippet.dfpkg",
  });
  assert.equal(snippetPreview.preview.requiresReviewerForSnippets, true);
  await assert.rejects(
    () =>
      fixture.applyDocumentImport(
        "doc-1",
        "zh-CN",
        {
          file: dfpkg,
          fileName: "missing-snippet.dfpkg",
          sourceSha256: snippetPreview.preview.sourceSha256,
          snippetFallbackMode: "strict",
        },
        snippetPreview.etag,
      ),
    (err: unknown) => {
      assert.ok(err instanceof TransferError);
      assert.equal(err.status, 403);
      assert.equal(err.code, "SNIPPET_APPROVAL_FORBIDDEN");
      assert.equal(err.missingSnippets?.length, 1);
      return true;
    },
  );
  const expanded = await fixture.applyDocumentImport(
    "doc-1",
    "zh-CN",
    {
      file: dfpkg,
      fileName: "missing-snippet.dfpkg",
      sourceSha256: snippetPreview.preview.sourceSha256,
      snippetFallbackMode: "inline_expand",
    },
    snippetPreview.etag,
  );
  assert.equal(
    expanded.result.warnings.some(
      (warning) => warning.code === "snippet_inline_expanded",
    ),
    true,
  );

  // Project-level new-Space preview + commit.
  const projectPreview = await fixture.previewProjectSpaceImport("prj-1", {
    file: dfpkg,
    fileName: "product.dfpkg",
  });
  assert.equal(projectPreview.kind, "space");
  assert.equal(projectPreview.spaceSummary?.resolvedSlug, "product-knowledge");
  assert.equal(projectPreview.slugAdjustments.length, 1);
  assert.ok(projectPreview.previewJobId);
  const projectJob = await fixture.commitProjectSpaceImport("prj-1", {
    previewJobId: projectPreview.previewJobId!,
    name: "新知识空间",
    slug: "new-knowledge",
    snippetFallbackMode: "strict",
  });
  assert.equal(projectJob.jobType, "import_new_space_native");
  assert.equal(projectJob.direction, "import");
  assert.ok(projectJob.importResult?.createdSpaceId);
  assert.equal(projectJob.importResult?.variantsCreated, 4);

  // Reject non-dfpkg at the project-level new-Space entry.
  await assert.rejects(
    () =>
      fixture.previewProjectSpaceImport("prj-1", {
        file: new Blob(["# md"]),
        fileName: "guide.md",
      }),
    (err: unknown) => err instanceof TransferError && err.status === 422,
  );
});

test("P2-T156 importWizardModel native payload builder and blocking guard", () => {
  assert.equal(isNativePackagePreviewBlocked(nativePreview()), false);
  assert.equal(
    isNativePackagePreviewBlocked(
      nativePreview({
        state: "blocked",
        blockingErrors: [
          {
            code: "INVALID_PACKAGE_KIND",
            message: "wrong kind",
            path: null,
          },
        ],
        previewJobId: null,
      }),
    ),
    true,
  );
  const payload = buildNativeCommitPayload({
    previewJobId: "trj_9",
    parentNodeId: "node-1",
    assetFolderId: "af-1",
    snippetFallbackMode: "inline_expand",
  });
  assert.equal(payload.source, "native_package_preview");
  if (payload.source === "native_package_preview") {
    assert.equal(payload.previewJobId, "trj_9");
    assert.equal(payload.parentNodeId, "node-1");
    assert.equal(payload.assetFolderId, "af-1");
    assert.equal(payload.snippetFallbackMode, "inline_expand");
    assert.equal("locale" in payload, false);
    assert.equal("importExternalImages" in payload, false);
  }
});

test("P2-T156 Admin-Web wiring covers all five native package entries, role/archive gates, focus loops and author-safe copy", () => {
  const docMenuSrc = readSrc("components/transfer/DocumentExportMenu.tsx");
  const overwriteSrc = readSrc("components/transfer/ImportOverwriteModal.tsx");
  const exportSpaceSrc = readSrc("components/transfer/ExportSpaceModal.tsx");
  const wizardSrc = readSrc("components/transfer/ImportSpaceWizardModal.tsx");
  const spaceListSrc = readSrc("components/spaces/SpaceListView.tsx");
  const newSpaceSrc = readSrc("components/transfer/ImportNewSpaceModal.tsx");
  const spaceWorkspaceSrc = readSrc("components/spaces/SpaceWorkspaceView.tsx");
  const drawerSrc = readSrc("components/transfer/TransferJobsDrawer.tsx");
  const labelsSrc = readSrc("components/transfer/transferLabels.ts");
  const serviceSrc = readSrc("services/transferService.ts");
  const fixtureSrc = readSrc("fixtures/services/transferServiceFixture.ts");

  // Entry 1: document export menu with locale filter (default all), source switch, no re-entry.
  assert.match(docMenuSrc, /导出为 DocFabric 原生包（\.dfpkg）/);
  assert.match(docMenuSrc, /availableLocales/);
  assert.match(docMenuSrc, /exportDocumentSync\(/);
  assert.match(docMenuSrc, /format: "native_package"/);
  assert.match(docMenuSrc, /当前草稿/);
  assert.match(docMenuSrc, /最新已核准版本/);
  assert.match(docMenuSrc, /历史修订版本/);
  assert.match(docMenuSrc, /localeOptions/);
  assert.match(docMenuSrc, /busyFormat/);
  assert.match(docMenuSrc, /fallbackFocusElement=/);
  assert.match(docMenuSrc, /ModalDialog/);
  assert.match(docMenuSrc, /exportWarningLabel/);

  // Entry 2: overwrite modal with .dfpkg, locale checklist, diff switch, snippet fallback, 412/403/422.
  assert.match(overwriteSrc, /accept="\.md,\.markdown,\.docx,\.dfpkg"/);
  assert.match(overwriteSrc, /nativeVariants/);
  assert.match(overwriteSrc, /selectedLocales/);
  assert.match(overwriteSrc, /import-overwrite-native-variants/);
  assert.match(overwriteSrc, /previewLocale/);
  assert.match(overwriteSrc, /<KdocDiffView\b/);
  assert.match(overwriteSrc, /requiresReviewerForSnippets/);
  assert.match(overwriteSrc, /snippetFallbackMode/);
  assert.match(overwriteSrc, /SNIPPET_APPROVAL_FORBIDDEN/);
  assert.match(overwriteSrc, /import-overwrite-inline-expand-retry/);
  assert.match(overwriteSrc, /<ContentConflictDialog\b/);
  assert.match(overwriteSrc, /fallbackFocusElement=/);

  // Entry 3: Space export modal native format with multi-locale default-all and drawer handoff.
  assert.match(exportSpaceSrc, /value: "native_package"/);
  assert.match(exportSpaceSrc, /DocFabric 原生包（\.dfpkg）/);
  assert.match(exportSpaceSrc, /export-space-native-locales/);
  assert.match(exportSpaceSrc, /默认全选/);
  assert.match(exportSpaceSrc, /nativeLocales/);
  assert.match(exportSpaceSrc, /createSpaceExportJob/);
  assert.match(exportSpaceSrc, /emitOpenTransferDrawer/);
  assert.match(spaceWorkspaceSrc, /canBulkExport/);
  assert.match(spaceWorkspaceSrc, /canImportSpace/);
  assert.match(spaceWorkspaceSrc, /space-export-btn/);
  assert.match(spaceWorkspaceSrc, /space-import-btn/);

  // Entry 4: Space import wizard native preview (counts, reuse, slug, snippet, single-doc compat).
  assert.match(wizardSrc, /\.dfpkg/);
  assert.match(wizardSrc, /native_package/);
  assert.match(wizardSrc, /NativePreviewSection/);
  assert.match(wizardSrc, /import-native-preview/);
  assert.match(wizardSrc, /resources\.assetsReused/);
  assert.match(wizardSrc, /resources\.drawingsCreated/);
  assert.match(wizardSrc, /resources\.snippetsReused/);
  assert.match(wizardSrc, /slugAdjustments/);
  assert.match(wizardSrc, /missingSnippets/);
  assert.match(wizardSrc, /import-native-snippet-mode-inline-expand/);
  assert.match(wizardSrc, /buildNativeCommitPayload/);
  assert.match(wizardSrc, /import-space-reupload-btn/);
  assert.match(wizardSrc, /onCancelUpload/);

  // Entry 5: Project Space list new-Space import entry only for administrators with archived guard.
  assert.match(spaceListSrc, /currentProject\.role === "administrator"/);
  assert.match(spaceListSrc, /space-import-new-btn/);
  assert.match(spaceListSrc, /导入为新知识空间（\.dfpkg）/);
  assert.match(spaceListSrc, /importNewSpaceDisabledReason/);
  assert.match(spaceListSrc, /<ImportNewSpaceModal\b/);
  assert.match(spaceListSrc, /IMPORT_COMPLETED_EVENT/);
  assert.match(newSpaceSrc, /previewProjectSpaceImport/);
  assert.match(newSpaceSrc, /commitProjectSpaceImport/);
  assert.match(newSpaceSrc, /import-new-space-step-1/);
  assert.match(newSpaceSrc, /import-new-space-step-2/);
  assert.match(newSpaceSrc, /import-new-space-name-input/);
  assert.match(newSpaceSrc, /import-new-space-slug-input/);
  assert.match(newSpaceSrc, /fallbackFocusElement=/);
  assert.match(newSpaceSrc, /stepHeadingRef/);
  assert.match(newSpaceSrc, /emitOpenTransferDrawer/);

  // Drawer labels & native result statistics.
  assert.match(drawerSrc, /job\.importResult\.variantsCreated/);
  assert.match(drawerSrc, /job\.importResult\.drawingsCreated/);
  assert.match(drawerSrc, /job\.importResult\.snippetsCreated/);
  assert.match(drawerSrc, /job\.importResult\.createdSpaceId/);
  assert.match(drawerSrc, /transferJobTypeLabel/);
  assert.match(labelsSrc, /export_space_native/);
  assert.match(labelsSrc, /import_new_space_native/);
  assert.match(labelsSrc, /PACKAGE_INTEGRITY_FAILED/);
  assert.match(serviceSrc, /previewProjectSpaceImport/);
  assert.match(serviceSrc, /commitProjectSpaceImport/);
  assert.match(serviceSrc, /native_package_preview/);
  assert.match(serviceSrc, /SNIPPET_APPROVAL_FORBIDDEN/);
  assert.match(fixtureSrc, /nativePreviews/);
  assert.match(fixtureSrc, /import_new_space_native/);

  // Author-facing copy must not leak forbidden internal terms in string literals / JSX text.
  const forbidden = /KDoc|\bAST\b|\bS3\b|RustFS|Schema|WorkingCopy|SHA-256/;
  const files = [
    "components/transfer/DocumentExportMenu.tsx",
    "components/transfer/ImportOverwriteModal.tsx",
    "components/transfer/ExportSpaceModal.tsx",
    "components/transfer/ImportSpaceWizardModal.tsx",
    "components/transfer/ImportNewSpaceModal.tsx",
    "components/transfer/ImportWarningsPanel.tsx",
    "components/transfer/TransferJobsDrawer.tsx",
    "components/transfer/transferLabels.ts",
    "components/spaces/SpaceListView.tsx",
    "components/spaces/SpaceWorkspaceView.tsx",
    "services/transferService.ts",
  ];
  for (const rel of files) {
    const source = readSrc(rel);
    const stripped = source
      .replace(/^import[\s\S]*?;\s*$/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    const literals = [
      ...stripped.matchAll(/(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/g),
    ].map((match) => match[2]);
    const jsxTexts = [
      ...stripped.matchAll(/>([^<>{}]*[\u4e00-\u9fff][^<>{}]*)</g),
    ].map((match) => match[1]);
    for (const copy of [...literals, ...jsxTexts]) {
      if (/^[A-Za-z0-9_.:/-]+$/.test(copy)) continue;
      assert.doesNotMatch(
        copy,
        forbidden,
        `${rel} leaks an internal term in author-facing copy: ${copy}`,
      );
    }
  }
});
