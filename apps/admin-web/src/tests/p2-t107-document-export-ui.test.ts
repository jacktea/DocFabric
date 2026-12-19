import { FixtureTransferService } from "../fixtures/services/transferServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createTransferIdempotencyKey,
  formatTransferErrorMessage,
  HttpTransferService,
  isTransferJobActive,
  parseContentDispositionFilename,
  parseExportWarningsHeader,
  pollTransferJobUntilSettled,
  TransferError,
  type TransferJob,
} from "../services/transferService.ts";
import {
  clearSessionMermaidCacheForTest,
  extractUniqueMermaidDiagramsFromBody,
} from "../services/mermaidExportCache.ts";
import {
  canCancelTransferJob,
  canDeleteTransferJob,
  canDownloadTransferJob,
  exportWarningLabel,
  formatRetentionRemaining,
  formatTransferByteSize,
  formatTransferFailureReason,
  isTransferArtifactExpired,
  transferJobStatusMeta,
  transferJobTypeLabel,
} from "../components/transfer/transferLabels.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return documentEditorSource(path.join(srcRoot, relPath));
}

test("parseContentDispositionFilename and parseExportWarningsHeader handle RFC 6266 UTF-8 filenames and warning codes", () => {
  assert.equal(
    parseContentDispositionFilename(
      `attachment; filename="guide.md"; filename*=UTF-8''%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B.md`,
      "fallback.md",
    ),
    "快速开始.md",
  );
  assert.equal(
    parseContentDispositionFilename(
      `attachment; filename="handbook.docx"`,
      "fallback.docx",
    ),
    "handbook.docx",
  );
  assert.equal(parseContentDispositionFilename(null, "doc-1.md"), "doc-1.md");

  assert.deepEqual(parseExportWarningsHeader("[]"), []);
  assert.deepEqual(
    parseExportWarningsHeader(
      '["math_degraded","table_merged_cells_flattened","render_block_degraded","render_document_degraded","math_degraded","typst_block_degraded","unknown_code"]',
    ),
    [
      "math_degraded",
      "table_merged_cells_flattened",
      "render_block_degraded",
      "render_document_degraded",
    ],
  );
  assert.deepEqual(parseExportWarningsHeader("not-json"), []);
});

test("createTransferIdempotencyKey matches Core Idempotency-Key constraints (16..128 [A-Za-z0-9_-])", () => {
  const key = createTransferIdempotencyKey("spaceexp");
  assert.ok(key.length >= 16 && key.length <= 128);
  assert.match(key, /^[A-Za-z0-9_-]+$/);
});

test("HttpTransferService sends exact sync/async payloads, Idempotency-Key, and maps all required error codes", async () => {
  const calls: { url: string; init: RequestInit }[] = [];

  const mockTransport: typeof fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push({ url, init });

    if (url.endsWith("/documents/doc-1/export")) {
      return new Response(new Blob(["# Hello"], { type: "text/markdown" }), {
        status: 200,
        headers: {
          "Content-Type": "text/markdown",
          "Content-Disposition": `attachment; filename="doc-1.md"; filename*=UTF-8''%E6%B5%8B%E8%AF%95.md`,
          "X-DocFabric-Export-Warnings": '["math_degraded"]',
        },
      });
    }

    if (url.endsWith("/documents/doc-1/export-jobs")) {
      return new Response(
        JSON.stringify({
          jobId: "trj-1",
          organizationId: "org-1",
          projectId: "proj-1",
          spaceId: "spc-1",
          createdByUserId: "usr-1",
          direction: "export",
          jobType: "export_document_pdf",
          status: "queued",
          locale: "zh-CN",
          progressCurrent: 0,
          progressTotal: 1,
          attempts: 0,
          maxAttempts: 3,
          warnings: [],
          artifact: null,
          errorCode: null,
          errorMessage: null,
          expiresAt: "2026-11-30T22:00:00Z",
          createdAt: "2026-11-29T22:00:00Z",
          updatedAt: "2026-11-29T22:00:00Z",
        }),
        { status: 202, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url.endsWith("/spaces/spc-1/export-jobs")) {
      return new Response(
        JSON.stringify({
          code: "EXPORT_EMPTY_SCOPE",
          status: 422,
          title: "Nothing to export",
        }),
        {
          status: 422,
          headers: { "Content-Type": "application/problem+json" },
        },
      );
    }

    if (url.endsWith("/spaces/spc-2/export-jobs")) {
      return new Response(
        JSON.stringify({
          code: "EXPORT_RENDERER_UNAVAILABLE",
          status: 503,
          title: "PDF renderer unavailable",
        }),
        {
          status: 503,
          headers: { "Content-Type": "application/problem+json" },
        },
      );
    }

    if (url.endsWith("/transfer-jobs/trj-expired/artifact")) {
      return new Response(
        JSON.stringify({
          code: "TRANSFER_ARTIFACT_EXPIRED",
          status: 410,
          title: "Artifact expired",
        }),
        {
          status: 410,
          headers: { "Content-Type": "application/problem+json" },
        },
      );
    }

    if (url.endsWith("/transfer-jobs/trj-done/cancel")) {
      return new Response(
        JSON.stringify({
          code: "TRANSFER_JOB_NOT_CANCELLABLE",
          status: 409,
          title: "Transfer job cannot be cancelled",
        }),
        {
          status: 409,
          headers: { "Content-Type": "application/problem+json" },
        },
      );
    }

    if (url.endsWith("/transfer-jobs/trj-delete")) {
      return new Response(null, {
        status: 204,
        headers: { "Cache-Control": "no-store" },
      });
    }

    if (url.endsWith("/transfer-jobs/trj-queued")) {
      return new Response(
        JSON.stringify({
          code: "TRANSFER_JOB_NOT_DELETABLE",
          status: 409,
          title: "Transfer record cannot be deleted",
        }),
        {
          status: 409,
          headers: { "Content-Type": "application/problem+json" },
        },
      );
    }

    return new Response(null, { status: 404 });
  };

  const service = new HttpTransferService("/api/v1", () => ({}), mockTransport);

  const syncRes = await service.exportDocumentSync("doc-1", {
    format: "markdown",
    locale: "zh-CN",
    source: "working_copy",
    revision: null,
  });
  assert.equal(syncRes.filename, "测试.md");
  assert.deepEqual(syncRes.warningCodes, ["math_degraded"]);
  assert.equal(
    calls[0].init.body,
    JSON.stringify({
      format: "markdown",
      locale: "zh-CN",
      source: "working_copy",
      revision: null,
    }),
  );

  const pdfJob = await service.createDocumentExportJob(
    "doc-1",
    {
      locale: "zh-CN",
      source: "revision",
      revision: 3,
      pdfOptions: null,
    },
    "docpdf-test-idempotency-1234",
  );
  assert.equal(pdfJob.jobId, "trj-1");
  const headers = calls[1].init.headers as Record<string, string>;
  assert.equal(headers["Idempotency-Key"], "docpdf-test-idempotency-1234");
  assert.equal(
    calls[1].init.body,
    JSON.stringify({
      locale: "zh-CN",
      source: "revision",
      revision: 3,
      pdfOptions: null,
    }),
  );

  await assert.rejects(
    () =>
      service.createSpaceExportJob("spc-1", {
        format: "docx_zip",
        locale: "zh-CN",
        contentMode: "approved",
        rootNodeId: null,
        pdfOptions: { paperSize: "A4" },
      }),
    (err: unknown) => {
      assert.ok(err instanceof TransferError);
      assert.equal(err.status, 422);
      assert.equal(err.code, "EXPORT_EMPTY_SCOPE");
      // Non-PDF space export must force pdfOptions=null
      const sent = JSON.parse(String(calls[2].init.body));
      assert.equal(sent.pdfOptions, null);
      return true;
    },
  );

  await assert.rejects(
    () =>
      service.createSpaceExportJob("spc-2", {
        format: "pdf",
        locale: "zh-CN",
        contentMode: "latest_draft",
        rootNodeId: "node-1",
        pdfOptions: { paperSize: "Letter", includeCover: true },
      }),
    (err: unknown) =>
      err instanceof TransferError &&
      err.status === 503 &&
      err.code === "EXPORT_RENDERER_UNAVAILABLE",
  );

  await assert.rejects(
    () => service.downloadTransferJobArtifact("trj-expired"),
    (err: unknown) =>
      err instanceof TransferError &&
      err.status === 410 &&
      err.code === "TRANSFER_ARTIFACT_EXPIRED",
  );

  await assert.rejects(
    () => service.cancelTransferJob("trj-done"),
    (err: unknown) =>
      err instanceof TransferError &&
      err.status === 409 &&
      err.code === "TRANSFER_JOB_NOT_CANCELLABLE",
  );

  // 0.90.0 record deletion: DELETE with a 204 answer (no body to parse) and a
  // closed 409 for a record the Worker may still touch.
  await service.deleteTransferJob("trj-delete");
  const deleteCall = calls.find((c) =>
    c.url.endsWith("/transfer-jobs/trj-delete"),
  );
  assert.equal(deleteCall?.init.method, "DELETE");
  await assert.rejects(
    () => service.deleteTransferJob("trj-queued"),
    (err: unknown) =>
      err instanceof TransferError &&
      err.status === 409 &&
      err.code === "TRANSFER_JOB_NOT_DELETABLE",
  );

  assert.match(formatTransferErrorMessage(403, {}), /403/);
  assert.match(formatTransferErrorMessage(404, {}), /404/);
  assert.match(formatTransferErrorMessage(409, { code: "ARCHIVED" }), /归档/);
});

test("pollTransferJobUntilSettled polls until terminal state or timeout", async () => {
  let step = 0;
  const baseJob: TransferJob = {
    jobId: "trj-poll-1",
    organizationId: "org-1",
    projectId: "proj-1",
    spaceId: null,
    createdByUserId: "usr-1",
    direction: "export",
    jobType: "export_document_pdf",
    status: "queued",
    locale: "zh-CN",
    progressCurrent: 0,
    progressTotal: 1,
    attempts: 0,
    maxAttempts: 3,
    warnings: [],
    artifact: null,
    errorCode: null,
    errorMessage: null,
    expiresAt: "2026-11-30T22:00:00Z",
    createdAt: "2026-11-29T22:00:00Z",
    updatedAt: "2026-11-29T22:00:00Z",
  };

  const stubService = {
    demo: true,
    async getTransferJob(): Promise<TransferJob> {
      step++;
      if (step === 1) return { ...baseJob, status: "queued" };
      if (step === 2)
        return { ...baseJob, status: "running", progressCurrent: 1 };
      return {
        ...baseJob,
        status: "succeeded",
        progressCurrent: 1,
        artifact: {
          mediaType: "application/pdf",
          filename: "doc.pdf",
          byteSize: 1024,
          sha256: "a".repeat(64),
          expiresAt: "2026-11-30T22:00:00Z",
          downloadAvailable: true,
        },
      };
    },
  } as unknown as HttpTransferService;

  const updates: string[] = [];
  const res = await pollTransferJobUntilSettled(stubService, "trj-poll-1", {
    intervalMs: 1,
    maxAttempts: 5,
    onUpdate: (j) => updates.push(j.status),
  });
  assert.equal(res.timedOut, false);
  assert.equal(res.job.status, "succeeded");
  assert.deepEqual(updates, ["queued", "running", "succeeded"]);
});

test("FixtureTransferService and transferLabels support full export lifecycle, retention expiry, and warning labels", async () => {
  const fixture = new FixtureTransferService();
  const syncDoc = await fixture.exportDocumentSync("doc-a", {
    format: "docx",
    locale: "zh-CN",
    source: "working_copy",
    revision: null,
  });
  assert.equal(syncDoc.filename, "doc-a-zh-CN.docx");

  const spaceJob = await fixture.createSpaceExportJob("spc-1", {
    format: "pdf",
    locale: "zh-CN",
    contentMode: "approved",
    rootNodeId: null,
    pdfOptions: { paperSize: "A4", includeCover: true, includeToc: true },
  });
  assert.equal(spaceJob.jobType, "export_space_pdf");
  assert.equal(canDownloadTransferJob(spaceJob), true);
  assert.equal(canCancelTransferJob(spaceJob), false);
  // The fixture job settles straight to succeeded: a terminal record is
  // deletable, and deleting it empties the drawer and 404s on repeat.
  assert.equal(canDeleteTransferJob(spaceJob), true);
  await fixture.deleteTransferJob(spaceJob.jobId);
  const afterDelete = await fixture.listProjectTransferJobs("project-airplm");
  assert.equal(afterDelete.items.length, 0);
  await assert.rejects(
    () => fixture.deleteTransferJob(spaceJob.jobId),
    (err: unknown) => err instanceof TransferError && err.status === 404,
  );

  const list = await fixture.listProjectTransferJobs("project-airplm");
  assert.equal(list.items.length, 0);

  const expiredJob: TransferJob = {
    ...spaceJob,
    status: "expired",
    artifact: spaceJob.artifact
      ? { ...spaceJob.artifact, downloadAvailable: false }
      : null,
  };
  assert.equal(isTransferArtifactExpired(expiredJob), true);
  assert.equal(canDownloadTransferJob(expiredJob), false);
  assert.equal(isTransferJobActive("queued"), true);
  assert.equal(isTransferJobActive("succeeded"), false);

  assert.equal(transferJobTypeLabel("export_space_pdf"), "整库 PDF 手册导出");
  assert.equal(
    transferJobTypeLabel("export_space_epub"),
    "整库 EPUB 电子书导出",
  );
  const epubJob = await fixture.createSpaceExportJob("spc-1", {
    format: "epub",
    locale: "zh-CN",
    contentMode: "approved",
    rootNodeId: null,
    pdfOptions: null,
  });
  assert.equal(epubJob.jobType, "export_space_epub");
  assert.equal(epubJob.artifact?.mediaType, "application/epub+zip");
  assert.equal(epubJob.artifact?.filename, "spc-1-zh-CN.epub");
  assert.equal(transferJobStatusMeta("expired").label, "已过期 (24h)");
  assert.match(exportWarningLabel("no_approved_revision"), /已批准修订/);
  for (const code of [
    "render_block_degraded",
    "render_document_degraded",
  ] as const) {
    const label = exportWarningLabel(code);
    assert.ok(label.length > 0);
    assert.doesNotMatch(label, /typst|ast|schema|s3|\/tmp|sandbox/i);
  }
  assert.match(
    exportWarningLabel("render_block_degraded"),
    /内容块.*PDF 排版兼容问题.*简化展示/,
  );
  assert.match(
    exportWarningLabel("render_document_degraded"),
    /文档正文.*PDF 排版兼容问题.*纯文本展示/,
  );
  assert.equal(formatTransferByteSize(1536), "1.5 KB");
  assert.match(
    formatRetentionRemaining(
      "2020-01-01T00:00:00Z",
      Date.parse("2026-11-29T00:00:00Z"),
    ),
    /超过 24 小时/,
  );
  assert.match(
    formatTransferFailureReason({
      errorCode: "EXPORT_EMPTY_SCOPE",
      errorMessage: null,
    }),
    /无可见可导出/,
  );
});

test("Admin-Web UI wiring covers Document-only single export, Space bulk role/archive semantics, and Project TransferJobsDrawer", async () => {
  const actionBarSrc = readSrc("components/editor/ContentEditorActionBar.tsx");
  const docEditorSrc = readSrc("components/editor/DocumentEditor.tsx");
  const faqEditorSrc = readSrc("components/faqs/FaqEditorView.tsx");
  const snippetEditorSrc = readSrc("components/snippets/SnippetEditorView.tsx");
  const revModalSrc = readSrc("components/editor/RevisionHistoryModal.tsx");
  const spaceViewSrc = readSrc("components/spaces/SpaceWorkspaceView.tsx");
  const treePanelSrc = readSrc("components/spaces/SpaceTreePanel.tsx");
  const exportSpaceSrc = readSrc("components/transfer/ExportSpaceModal.tsx");
  const drawerSrc = readSrc("components/transfer/TransferJobsDrawer.tsx");
  const shellSrc = readSrc("components/shell/ProjectAppShell.tsx");

  // Single-document export: wired to DocumentEditor & RevisionHistoryModal, NOT FAQ/Snippet
  assert.match(actionBarSrc, /exportSlot\?: React\.ReactNode/);
  assert.match(docEditorSrc, /<DocumentExportMenu\b/);
  assert.match(docEditorSrc, /source="working_copy"/);
  assert.match(docEditorSrc, /source="revision"/);
  assert.match(revModalSrc, /renderItemActions\?\.\(item\)/);
  assert.doesNotMatch(faqEditorSrc, /DocumentExportMenu|exportSlot/);
  assert.doesNotMatch(snippetEditorSrc, /DocumentExportMenu|exportSlot/);

  // Bulk export: Space Editor+ only (Viewer/Reviewer hidden), archived Space stays exportable
  assert.match(
    spaceViewSrc,
    /const canBulkExport = contractMode\s*\?\s*space\?\.role === "editor" \|\| space\?\.role === "administrator"/,
  );
  assert.match(spaceViewSrc, /data-testid="space-export-btn"/);
  assert.match(spaceViewSrc, /<ExportSpaceModal\b/);
  assert.match(treePanelSrc, /tree-export-subtree-/);
  assert.match(
    treePanelSrc,
    /hasChildren &&\s*canExportSubtree &&\s*onExportSubtree/,
  );

  // ExportSpaceModal: PDF book options, 3 templates, cover logo + cover image, cover footer & per-document page break
  assert.match(exportSpaceSrc, /value:\s*"pdf"/);
  assert.match(exportSpaceSrc, /value:\s*"docx"/);
  assert.match(exportSpaceSrc, /value:\s*"docx_zip"/);
  assert.match(exportSpaceSrc, /value:\s*"markdown_zip"/);
  assert.match(exportSpaceSrc, /value:\s*"epub"/);
  assert.match(
    exportSpaceSrc,
    /data-testid=\{`export-space-format-\$\{opt\.value\}`\}/,
  );
  assert.match(exportSpaceSrc, /value:\s*"technical_handbook"/);
  assert.match(exportSpaceSrc, /value:\s*"executive_report"/);
  assert.match(exportSpaceSrc, /value:\s*"compact_print"/);
  assert.match(exportSpaceSrc, /export-pdf-template-\$\{tpl\.value\}/);
  assert.match(exportSpaceSrc, /export-space-locale/);
  assert.match(exportSpaceSrc, /export-space-content-mode/);
  assert.match(exportSpaceSrc, /export-pdf-paper-size/);
  assert.match(exportSpaceSrc, /export-pdf-cover-title/);
  assert.match(exportSpaceSrc, /export-pdf-cover-subtitle/);
  assert.match(exportSpaceSrc, /export-pdf-cover-footer/);
  assert.match(exportSpaceSrc, /export-space-pick-logo-btn/);
  assert.match(exportSpaceSrc, /export-space-pick-cover-image-btn/);
  assert.match(exportSpaceSrc, /<AssetPickerModal\b/);
  assert.match(exportSpaceSrc, /export-pdf-include-cover/);
  assert.match(exportSpaceSrc, /export-pdf-include-toc/);
  assert.match(exportSpaceSrc, /export-pdf-number-sections/);
  assert.match(exportSpaceSrc, /export-pdf-page-break/);
  assert.match(exportSpaceSrc, /export-pdf-header-text/);
  assert.match(exportSpaceSrc, /export-pdf-footer-text/);

  // ProjectAppShell + TransferJobsDrawer: TopBar entry with active badge, Escape close, focus restore, polling, warnings, cancel, download, expiry
  assert.match(shellSrc, /topbar-transfer-jobs-btn/);
  assert.match(shellSrc, /topbar-transfer-active-badge/);
  assert.match(shellSrc, /<TransferJobsDrawer\b/);
  assert.match(drawerSrc, /event\.key === "Escape"/);
  assert.match(drawerSrc, /previousFocusRef/);
  assert.match(drawerSrc, /transfer-drawer-loading/);
  assert.match(drawerSrc, /transfer-drawer-empty/);
  assert.match(drawerSrc, /transfer-drawer-action-error/);
  assert.match(drawerSrc, /transfer-job-warnings-toggle-/);
  assert.match(drawerSrc, /transfer-job-download-/);
  assert.match(drawerSrc, /transfer-job-cancel-/);
  assert.match(drawerSrc, /transfer-job-expired-/);

  // 0.90.0 record deletion: terminal-only affordance behind a destructive
  // confirm dialog, with a per-job test id and the shared confirm pattern.
  const baseJobLite: TransferJob = {
    jobId: "trj-wire-1",
    organizationId: "org-1",
    projectId: "proj-1",
    spaceId: null,
    createdByUserId: "usr-1",
    direction: "export",
    jobType: "export_document_pdf",
    status: "queued",
    locale: "zh-CN",
    progressCurrent: 0,
    progressTotal: 1,
    attempts: 0,
    maxAttempts: 3,
    warnings: [],
    artifact: null,
    errorCode: null,
    errorMessage: null,
    expiresAt: "2026-11-30T22:00:00Z",
    createdAt: "2026-11-29T22:00:00Z",
    updatedAt: "2026-11-29T22:00:00Z",
  };
  assert.match(drawerSrc, /const canDelete = canDeleteTransferJob\(job\)/);
  assert.match(drawerSrc, /transfer-job-delete-\$\{job\.jobId\}/);
  assert.match(drawerSrc, /<ConfirmAction\b/);
  assert.match(drawerSrc, /deleteTransferJob\(job\.jobId\)/);
  assert.match(drawerSrc, /ariaLabel="删除任务记录确认"/);
  assert.match(drawerSrc, /confirmVariant="destructive"/);
  assert.match(drawerSrc, /删除这条任务记录？/);
  assert.equal(
    canDeleteTransferJob({ ...baseJobLite, status: "succeeded" }),
    true,
  );
  assert.equal(
    canDeleteTransferJob({ ...baseJobLite, status: "failed" }),
    true,
  );
  assert.equal(
    canDeleteTransferJob({ ...baseJobLite, status: "cancelled" }),
    true,
  );
  assert.equal(
    canDeleteTransferJob({ ...baseJobLite, status: "expired" }),
    true,
  );
  assert.equal(
    canDeleteTransferJob({ ...baseJobLite, status: "queued" }),
    false,
  );
  assert.equal(
    canDeleteTransferJob({ ...baseJobLite, status: "pending_confirm" }),
    false,
  );
  assert.equal(
    canDeleteTransferJob({ ...baseJobLite, status: "running" }),
    false,
  );

  // 0.91.0 Mermaid PNG cache extraction & UI pre-render wiring (only PDF/Word; Markdown keeps source).
  clearSessionMermaidCacheForTest();
  const extracted = await extractUniqueMermaidDiagramsFromBody({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "mermaidBlock",
        id: "m1",
        attrs: { code: "flowchart LR\r\n  A --> B  " },
      },
      {
        type: "callout",
        id: "c1",
        attrs: { kind: "info" },
        content: [
          {
            type: "mermaidBlock",
            id: "m2",
            attrs: { code: "flowchart LR\n  A --> B" },
          },
          {
            type: "mermaidBlock",
            id: "m3",
            attrs: { code: 'pie\n  "A": 10\n  "B": 20' },
          },
        ],
      },
    ],
  });
  assert.equal(extracted.length, 2);
  assert.match(extracted[0].codeSha256, /^[0-9a-f]{64}$/);
  assert.equal(extracted[0].code, "flowchart LR\n  A --> B");

  const docMenuSrc = readSrc("components/transfer/DocumentExportMenu.tsx");
  assert.match(docMenuSrc, /if \(format === "docx"\)/);
  assert.match(docMenuSrc, /ensureMermaidCacheForScope/);
  assert.match(
    exportSpaceSrc,
    /format === "pdf" \|\|\s*format === "docx" \|\|\s*format === "docx_zip" \|\|\s*format === "epub"/,
  );
  const transferLabelsSrc = readSrc("components/transfer/transferLabels.ts");
  assert.match(transferLabelsSrc, /case "export_space_docx":/);
  const transferFixtureSrc = readSrc(
    "fixtures/services/transferServiceFixture.ts",
  );
  assert.match(transferFixtureSrc, /"export_space_docx"/);
  assert.match(
    transferFixtureSrc,
    /application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document/,
  );
  assert.match(exportSpaceSrc, /ensureMermaidCacheForScope/);
  assert.match(docEditorSrc, /syncMermaidCacheForKdocBody/);

  // EPUB & PDF shared cover configuration (inherit Space cover or manual override / none)
  assert.match(exportSpaceSrc, /export-space-epub-options/);
  assert.match(exportSpaceSrc, /export-epub-include-cover/);
  assert.match(exportSpaceSrc, /export-space-cover-options/);
  assert.match(exportSpaceSrc, /export-cover-image-mode-\$\{modeOpt\.value\}/);
  assert.match(exportSpaceSrc, /spaceCoverImageAssetId/);
  assert.match(
    spaceViewSrc,
    /spaceCoverImageAssetId=\{space\.coverImageAssetId \?\? null\}/,
  );
});
