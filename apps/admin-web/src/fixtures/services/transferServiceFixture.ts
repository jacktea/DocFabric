// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type {
  TransferService,
  TransferJob,
  DocumentExportRequest,
  DocumentSyncExportResult,
  TransferJobType,
  DocumentPdfExportRequest,
  SpaceExportRequest,
  ListProjectTransferJobsParams,
  TransferJobList,
  TransferArtifactDownload,
  SpaceImportPreviewInput,
  SpaceImportPreview,
  SpaceImportCommitInput,
  SpaceImportCommitResult,
  DocumentImportPreviewInput,
  DocumentImportPreviewResult,
  DocumentImportApplyInput,
  DocumentImportApplyResponse,
  MermaidRenderMissingResponse,
  PutMermaidRenderCacheRequest,
  MermaidRenderCachePutResponse,
  ImportFormat,
  Schemas,
} from "../../services/transferService.ts";
import { TransferError } from "../../services/transferService.ts";
import { validateImportFileSelection } from "../../services/transferService.ts";

export class FixtureTransferService implements TransferService {
  readonly demo = true;
  private readonly jobs = new Map<string, TransferJob>();
  private readonly payloads = new Map<string, Blob>();
  private seq = 0;

  async exportDocumentSync(
    documentId: string,
    input: DocumentExportRequest,
  ): Promise<DocumentSyncExportResult> {
    const ext = input.format === "docx" ? "docx" : "md";
    const mediaType =
      input.format === "docx"
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : "text/markdown";
    const body =
      input.format === "docx"
        ? new Blob(
            [`DocFabric Fixture DOCX (${documentId}, ${input.locale})`],
            {
              type: mediaType,
            },
          )
        : new Blob(
            [
              `# ${documentId} (${input.locale})\n\nFixture ${input.source} export.\n`,
            ],
            { type: mediaType },
          );
    return {
      blob: body,
      filename: `${documentId}-${input.locale}.${ext}`,
      mediaType,
      warningCodes: [],
    };
  }

  private enqueueFixtureJob(
    projectId: string,
    spaceId: string | null,
    jobType: TransferJobType,
    locale: string | null,
    filename: string,
    mediaType: string,
    progressTotal: number,
  ): TransferJob {
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const jobId = `trj-fixture-${++this.seq}`;
    const job: TransferJob = {
      jobId,
      organizationId: "org-demo",
      projectId,
      spaceId,
      createdByUserId: "user-admin",
      direction: "export",
      jobType,
      status: "succeeded",
      locale,
      progressCurrent: progressTotal,
      progressTotal,
      attempts: 1,
      maxAttempts: 3,
      warnings: [],
      artifact: {
        mediaType,
        filename,
        byteSize: 2048,
        sha256:
          "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        expiresAt,
        downloadAvailable: true,
      },
      errorCode: null,
      errorMessage: null,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(jobId, job);
    this.payloads.set(
      jobId,
      new Blob([`Fixture export artifact ${jobId} (${filename})`], {
        type: mediaType,
      }),
    );
    return job;
  }

  async createDocumentExportJob(
    documentId: string,
    input: DocumentPdfExportRequest,
  ): Promise<TransferJob> {
    return this.enqueueFixtureJob(
      "project-airplm",
      null,
      "export_document_pdf",
      input.locale,
      `${documentId}-${input.locale}.pdf`,
      "application/pdf",
      1,
    );
  }

  async createSpaceExportJob(
    spaceId: string,
    input: SpaceExportRequest,
  ): Promise<TransferJob> {
    const jobType: TransferJobType =
      input.format === "pdf"
        ? "export_space_pdf"
        : input.format === "docx_zip"
          ? "export_space_docx_zip"
          : input.format === "epub"
            ? "export_space_epub"
            : input.format === "native_package"
              ? "export_space_native"
              : "export_space_markdown_zip";
    const ext =
      input.format === "pdf"
        ? "pdf"
        : input.format === "epub"
          ? "epub"
          : input.format === "native_package"
            ? "dfpkg"
            : "zip";
    const mediaType =
      input.format === "pdf"
        ? "application/pdf"
        : input.format === "epub"
          ? "application/epub+zip"
          : input.format === "native_package"
            ? "application/vnd.docfabric.package+zip"
            : "application/zip";
    const displayLocale = input.locale ?? input.locales?.[0] ?? "all";
    return this.enqueueFixtureJob(
      "project-airplm",
      spaceId,
      jobType,
      input.locale ?? null,
      `${spaceId}-${displayLocale}.${ext}`,
      mediaType,
      4,
    );
  }

  async listProjectTransferJobs(
    projectId: string,
    params: ListProjectTransferJobsParams = {},
  ): Promise<TransferJobList> {
    let items = [...this.jobs.values()].filter(
      (job) => job.projectId === projectId,
    );
    if (params.direction) {
      items = items.filter((job) => job.direction === params.direction);
    }
    if (params.status) {
      items = items.filter((job) => job.status === params.status);
    }
    if (params.jobType) {
      items = items.filter((job) => job.jobType === params.jobType);
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { projectId, items, nextCursor: null };
  }

  async getTransferJob(jobId: string): Promise<TransferJob> {
    const job = this.jobs.get(jobId);
    if (!job) throw new TransferError(404, { code: "NOT_FOUND" });
    return job;
  }

  async cancelTransferJob(jobId: string): Promise<TransferJob> {
    const job = this.jobs.get(jobId);
    if (!job) throw new TransferError(404, { code: "NOT_FOUND" });
    if (
      job.status !== "queued" &&
      job.status !== "running" &&
      job.status !== "pending_confirm"
    ) {
      throw new TransferError(409, { code: "TRANSFER_JOB_NOT_CANCELLABLE" });
    }
    const updated: TransferJob = {
      ...job,
      status: "cancelled",
      updatedAt: new Date().toISOString(),
    };
    this.jobs.set(jobId, updated);
    return updated;
  }

  async deleteTransferJob(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) throw new TransferError(404, { code: "NOT_FOUND" });
    if (
      job.status === "pending_confirm" ||
      job.status === "queued" ||
      job.status === "running"
    ) {
      throw new TransferError(409, { code: "TRANSFER_JOB_NOT_DELETABLE" });
    }
    this.jobs.delete(jobId);
    this.payloads.delete(jobId);
  }

  async downloadTransferJobArtifact(
    jobId: string,
    fallbackFilename?: string,
  ): Promise<TransferArtifactDownload> {
    const job = await this.getTransferJob(jobId);
    if (job.status === "expired") {
      throw new TransferError(410, { code: "TRANSFER_ARTIFACT_EXPIRED" });
    }
    const blob = this.payloads.get(jobId);
    if (!blob || !job.artifact?.downloadAvailable) {
      throw new TransferError(409, { code: "TRANSFER_ARTIFACT_UNAVAILABLE" });
    }
    return {
      blob,
      filename: job.artifact.filename || fallbackFilename || `${jobId}.bin`,
      mediaType: job.artifact.mediaType,
    };
  }

  async previewSpaceImport(
    _spaceId: string,
    input: SpaceImportPreviewInput,
  ): Promise<SpaceImportPreview> {
    const check = validateImportFileSelection(
      { name: input.fileName, size: input.file.size || 128 },
      "space",
    );
    if (!check.ok) {
      throw new TransferError(
        check.code === "IMPORT_PAYLOAD_TOO_LARGE" ? 413 : 422,
        {
          code: check.code,
          status: check.code === "IMPORT_PAYLOAD_TOO_LARGE" ? 413 : 422,
          acceptedFormats: check.acceptedFormats,
          limitBytes: check.limitBytes,
        },
      );
    }
    const sha = "a".repeat(64);
    if (check.kind === "archive") {
      const jobId = `trj-fixture-imp-${++this.seq}`;
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      return {
        mode: "archive",
        state: "ready",
        format: "archive_markdown",
        tree: [
          {
            path: "guide",
            kind: "document",
            title: "快速入门",
            depth: 1,
            directoryFolded: true,
            entryPath: "guide/guide.md",
            documentCount: 2,
            byteSize: 2048,
            children: [
              {
                path: "guide/install.md",
                kind: "document",
                title: "安装步骤",
                depth: 2,
                directoryFolded: false,
                entryPath: "guide/install.md",
                documentCount: 1,
                byteSize: 1024,
                children: [],
              },
            ],
          },
        ],
        documentCount: 2,
        folderCount: 0,
        imageCount: 0,
        linkStats: {
          relativeTotal: 1,
          resolved: 1,
          unresolved: 0,
          external: 0,
        },
        warnings: [],
        blockingErrors: [],
        sourceSha256: sha,
        byteSize: input.file.size || 2048,
        previewJobId: jobId,
        expiresAt,
      };
    }
    const stem =
      input.fileName.replace(/\.(md|markdown|docx)$/i, "") || "导入文档";
    return {
      mode: "single",
      format: check.format === "docx" ? "docx" : "markdown",
      suggestedTitle: stem,
      body: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "heading",
            id: "imp_h1",
            attrs: { level: 1 },
            content: [{ type: "text", text: stem }],
          },
          {
            type: "paragraph",
            id: "imp_p1",
            attrs: {},
            content: [{ type: "text", text: "Fixture 导入预检正文。" }],
          },
        ],
      },
      images: [],
      warnings: [],
      sourceSha256: sha,
      byteSize: input.file.size || 128,
    };
  }

  async commitSpaceImport(
    spaceId: string,
    input: SpaceImportCommitInput,
  ): Promise<SpaceImportCommitResult> {
    if (input.source === "single_file") {
      const docId = `d_fixture_imp_${++this.seq}`;
      const version = `wc_fixture_${this.seq}`;
      return {
        kind: "single",
        etag: `"${version}"`,
        document: {
          documentId: docId,
          projectId: "project-airplm",
          spaceId,
          locale: input.locale,
          title: input.title,
          slug: input.slug?.trim() || `imported-${this.seq}`,
          parentNodeId: input.parentNodeId,
          position: input.position ?? 1,
          workingCopyVersion: version,
          warnings: [],
        },
      };
    }
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const job: TransferJob = {
      jobId: input.previewJobId,
      organizationId: "org-demo",
      projectId: "project-airplm",
      spaceId,
      createdByUserId: "user-admin",
      direction: "import",
      jobType: "import_markdown_zip",
      status: "succeeded",
      locale: input.locale,
      progressCurrent: 2,
      progressTotal: 2,
      attempts: 1,
      maxAttempts: 3,
      warnings: [],
      importResult: {
        foldersCreated: 0,
        documentsCreated: 2,
        assetsUploaded: 0,
        assetsReused: 0,
        linksResolved: 1,
        linksUnresolved: 0,
        warnings: [],
      },
      artifact: null,
      errorCode: null,
      errorMessage: null,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(job.jobId, job);
    return { kind: "archive", job };
  }

  async previewDocumentImport(
    documentId: string,
    locale: string,
    input: DocumentImportPreviewInput,
  ): Promise<DocumentImportPreviewResult> {
    const check = validateImportFileSelection(
      { name: input.fileName, size: input.file.size || 128 },
      "document",
    );
    if (!check.ok) {
      throw new TransferError(
        check.code === "IMPORT_PAYLOAD_TOO_LARGE" ? 413 : 422,
        {
          code: check.code,
          status: check.code === "IMPORT_PAYLOAD_TOO_LARGE" ? 413 : 422,
          acceptedFormats: check.acceptedFormats,
          limitBytes: check.limitBytes,
        },
      );
    }
    const version = "wc_fixture_preview";
    return {
      etag: `"${version}"`,
      preview: {
        documentId,
        locale,
        format: check.format === "docx" ? "docx" : "markdown",
        suggestedTitle: input.fileName.replace(/\.(md|markdown|docx)$/i, ""),
        body: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "paragraph",
              id: "imp_ovr_p1",
              attrs: {},
              content: [{ type: "text", text: "Fixture 导入覆盖预览段落。" }],
            },
          ],
        },
        images: [],
        warnings: [],
        sourceSha256: "b".repeat(64),
        byteSize: input.file.size || 128,
        workingCopyVersion: version,
      },
    };
  }

  async applyDocumentImport(
    documentId: string,
    locale: string,
    _input: DocumentImportApplyInput,
    ifMatch: string,
  ): Promise<DocumentImportApplyResponse> {
    if (!ifMatch.trim()) {
      throw new TransferError(428, { code: "PRECONDITION_REQUIRED" });
    }
    const newVersion = `wc_fixture_applied_${++this.seq}`;
    return {
      etag: `"${newVersion}"`,
      result: {
        revisionCreated: false,
        warnings: [],
        workingCopy: {
          documentId,
          locale,
          workingCopyVersion: newVersion,
          title: "Fixture Updated Title",
          audience: "Internal",
          approvedRevision: null,
          body: {
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              {
                type: "paragraph",
                id: "imp_ovr_p1",
                attrs: {},
                content: [{ type: "text", text: "Fixture 导入覆盖后正文。" }],
              },
            ],
          },
        },
      },
    };
  }

  async findMissingMermaidRenders(): Promise<MermaidRenderMissingResponse> {
    return { items: [] };
  }

  async putMermaidRenderCache(
    _projectId: string,
    input: PutMermaidRenderCacheRequest,
  ): Promise<MermaidRenderCachePutResponse> {
    return { storedCount: input.items.length, skippedCount: 0 };
  }
}

export type ImportFileValidationResult =
  | {
      ok: true;
      kind: "single" | "archive";
      format: ImportFormat;
      limitBytes: number;
    }
  | {
      ok: false;
      code: ImportBlockingCode;
      message: string;
      limitBytes?: number;
      acceptedFormats?: ImportFormat[];
    };

export type ImportBlockingCode = Schemas["ImportBlockingCode"];

export const fixtureTransferService = new FixtureTransferService();
