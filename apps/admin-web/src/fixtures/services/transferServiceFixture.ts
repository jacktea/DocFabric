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
  NativePackageImportPreview,
  ProjectSpaceImportPreviewInput,
  ProjectSpaceImportCommitInput,
  NativePackageMissingSnippet,
} from "../../services/transferService.ts";
import { TransferError } from "../../services/transferService.ts";
import { validateImportFileSelection } from "../../services/transferService.ts";

export class FixtureTransferService implements TransferService {
  readonly demo = true;
  private readonly jobs = new Map<string, TransferJob>();
  private readonly payloads = new Map<string, Blob>();
  private readonly nativePreviews = new Map<
    string,
    NativePackageImportPreview
  >();
  private seq = 0;

  async exportDocumentSync(
    documentId: string,
    input: DocumentExportRequest,
  ): Promise<DocumentSyncExportResult> {
    if (input.format === "native_package") {
      const locales =
        input.locales && input.locales.length > 0
          ? input.locales
          : input.locale
            ? [input.locale]
            : ["all"];
      const mediaType = "application/vnd.docfabric.package+zip";
      const body = new Blob(
        [
          `DocFabric Fixture native package (${documentId}, ${locales.join(",")})`,
        ],
        { type: mediaType },
      );
      return {
        blob: body,
        filename: `${documentId}.dfpkg`,
        mediaType,
        warningCodes: [],
      };
    }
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
        : input.format === "docx"
          ? "export_space_docx"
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
        : input.format === "docx"
          ? "docx"
          : input.format === "epub"
            ? "epub"
            : input.format === "native_package"
              ? "dfpkg"
              : "zip";
    const mediaType =
      input.format === "pdf"
        ? "application/pdf"
        : input.format === "docx"
          ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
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
    if (check.format === "native_package") {
      const jobId = `trj-fixture-native-${++this.seq}`;
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const lowerName = input.fileName.toLowerCase();
      const kind =
        lowerName.includes("single") || lowerName.includes("document")
          ? "document"
          : "space";
      const snippetRisk = lowerName.includes("snippet");
      const missingSnippets: NativePackageMissingSnippet[] = snippetRisk
        ? [
            {
              originalId: "snp_fixture_1",
              name: "通用注意事项",
              revision: 1,
              locales: ["zh-CN", "en-US"],
            },
          ]
        : [];
      const preview: NativePackageImportPreview = {
        mode: "native_package",
        state: "ready",
        format: "native_package",
        kind,
        scope: kind === "document" ? "document" : "full",
        contentMode: "working_copy",
        locales: ["zh-CN", "en-US"],
        spaceSummary:
          kind === "space"
            ? {
                name: "导入的知识空间",
                requestedSlug: "imported-space",
                resolvedSlug: "imported-space",
                defaultAudience: "Customer",
                defaultLocale: "zh-CN",
              }
            : null,
        documentCount: kind === "space" ? 2 : 1,
        variantCount: kind === "space" ? 3 : 1,
        folderCount: kind === "space" ? 1 : 0,
        resources: {
          assetsReused: 1,
          assetsCreated: 1,
          drawingsReused: 0,
          drawingsCreated: 0,
          snippetsReused: snippetRisk ? 0 : 1,
          snippetsCreated: snippetRisk ? 1 : 0,
        },
        missingSnippets,
        requiresReviewerForSnippets: snippetRisk,
        slugAdjustments:
          kind === "space"
            ? [
                {
                  kind: "document",
                  originalSlug: "quick-start",
                  resolvedSlug: "quick-start-2",
                },
              ]
            : [],
        warnings: snippetRisk
          ? [
              {
                code: "slug_disambiguated",
                message: "部分路径标识与已有内容冲突，已自动追加数字后缀避让。",
                path: "documents/d_fixture/quick-start.json",
              },
            ]
          : [],
        blockingErrors: [],
        sourceSha256: sha,
        byteSize: input.file.size || 2048,
        previewJobId: jobId,
        expiresAt,
      };
      this.nativePreviews.set(jobId, preview);
      return preview;
    }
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
    if (input.source === "native_package_preview") {
      const preview = this.nativePreviews.get(input.previewJobId);
      if (preview?.kind === "document") {
        const docId = `d_fixture_native_${++this.seq}`;
        const version = `wc_fixture_native_${this.seq}`;
        return {
          kind: "single",
          etag: `"${version}"`,
          document: {
            documentId: docId,
            projectId: "project-airplm",
            spaceId,
            locale: preview.locales[0] ?? "zh-CN",
            title: preview.spaceSummary?.name ?? "导入的原生文档",
            slug: `imported-native-${this.seq}`,
            parentNodeId: input.parentNodeId,
            position: 1,
            workingCopyVersion: version,
            warnings: preview.warnings,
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
        jobType: "import_space_native",
        status: "succeeded",
        locale: null,
        progressCurrent: preview?.documentCount ?? 2,
        progressTotal: preview?.documentCount ?? 2,
        attempts: 1,
        maxAttempts: 3,
        warnings: [],
        importResult: {
          foldersCreated: preview?.folderCount ?? 1,
          documentsCreated: preview?.documentCount ?? 2,
          assetsUploaded: preview?.resources.assetsCreated ?? 1,
          assetsReused: preview?.resources.assetsReused ?? 1,
          linksResolved: 1,
          linksUnresolved: 0,
          warnings: preview?.warnings ?? [],
          variantsCreated: preview?.variantCount ?? 2,
          drawingsCreated: preview?.resources.drawingsCreated ?? 0,
          drawingsReused: preview?.resources.drawingsReused ?? 0,
          snippetsCreated:
            preview?.resources.snippetsCreated ??
            (input.snippetFallbackMode === "inline_expand" ? 0 : 1),
          snippetsReused: preview?.resources.snippetsReused ?? 0,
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
    if (check.format === "native_package") {
      const lowerName = input.fileName.toLowerCase();
      const snippetRisk = lowerName.includes("snippet");
      const suggestedTitle =
        input.fileName
          .replace(/\.dfpkg$/i, "")
          .replace(/[-_]+/g, " ")
          .trim() || "原生包文档";
      const altLocale = locale === "en-US" ? "zh-CN" : "en-US";
      const bodyZh: Schemas["EditorialKDoc"] = {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "paragraph",
            id: "imp_ovr_native_zh",
            attrs: {},
            content: [
              { type: "text", text: "Fixture 原生包导入覆盖预览段落。" },
            ],
          },
        ],
      };
      const bodyAlt: Schemas["EditorialKDoc"] = {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "paragraph",
            id: "imp_ovr_native_alt",
            attrs: {},
            content: [
              {
                type: "text",
                text: "Fixture native package preview paragraph.",
              },
            ],
          },
        ],
      };
      const nativeVariants: Schemas["DocumentNativeImportVariantPreview"][] = [
        {
          locale,
          title: suggestedTitle,
          audience: "Customer",
          body: locale === "en-US" ? bodyAlt : bodyZh,
          existsInTarget: true,
        },
        {
          locale: altLocale,
          title: `${suggestedTitle} (${altLocale})`,
          audience: "Internal",
          body: altLocale === "en-US" ? bodyAlt : bodyZh,
          existsInTarget: false,
        },
      ];
      const preview: Schemas["DocumentImportPreview"] = {
        documentId,
        locale,
        format: "native_package",
        suggestedTitle,
        body: nativeVariants[0].body,
        images: [],
        warnings: snippetRisk
          ? [
              {
                code: "snippet_inline_expanded",
                message: "缺失的复用内容片段已按确认选择展开为普通正文块。",
                path: "documents/d_fixture/variants/zh-CN.json",
              },
            ]
          : [],
        sourceSha256: "b".repeat(64),
        byteSize: input.file.size || 128,
        workingCopyVersion: version,
        nativeVariants,
        nativeResources: {
          assetsReused: 1,
          assetsCreated: 1,
          drawingsReused: 0,
          drawingsCreated: 0,
          snippetsReused: snippetRisk ? 0 : 1,
          snippetsCreated: snippetRisk ? 1 : 0,
        },
        requiresReviewerForSnippets: snippetRisk,
      };
      return { etag: `"${version}"`, preview };
    }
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
    input: DocumentImportApplyInput,
    ifMatch: string,
  ): Promise<DocumentImportApplyResponse> {
    if (!ifMatch.trim()) {
      throw new TransferError(428, { code: "PRECONDITION_REQUIRED" });
    }
    const lowerName = input.fileName.toLowerCase();
    if (
      lowerName.endsWith(".dfpkg") &&
      lowerName.includes("snippet") &&
      input.snippetFallbackMode !== "inline_expand"
    ) {
      throw new TransferError(403, {
        code: "SNIPPET_APPROVAL_FORBIDDEN",
        missingSnippets: [
          {
            originalId: "snp_fixture_1",
            name: "通用注意事项",
            revision: 1,
            locales: ["zh-CN", "en-US"],
          },
        ],
      });
    }
    const newVersion = `wc_fixture_applied_${++this.seq}`;
    const nativeApplied = lowerName.endsWith(".dfpkg");
    return {
      etag: `"${newVersion}"`,
      result: {
        revisionCreated: false,
        warnings:
          nativeApplied && lowerName.includes("snippet")
            ? [
                {
                  code: "snippet_inline_expanded",
                  message: "缺失的复用内容片段已展开为普通正文块。",
                  path: "documents/d_fixture/variants/zh-CN.json",
                },
              ]
            : [],
        appliedLocales: nativeApplied
          ? (input.selectedLocales ?? [locale])
          : null,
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
                id: nativeApplied ? "imp_ovr_native_zh" : "imp_ovr_p1",
                attrs: {},
                content: [
                  {
                    type: "text",
                    text: nativeApplied
                      ? "Fixture 原生包导入覆盖后正文。"
                      : "Fixture 导入覆盖后正文。",
                  },
                ],
              },
            ],
          },
        },
      },
    };
  }

  async previewProjectSpaceImport(
    _projectId: string,
    input: ProjectSpaceImportPreviewInput,
  ): Promise<NativePackageImportPreview> {
    const check = validateImportFileSelection(
      { name: input.fileName, size: input.file.size || 128 },
      "space",
    );
    if (!check.ok || check.format !== "native_package") {
      throw new TransferError(422, {
        code: check.ok ? "IMPORT_UNSUPPORTED_FORMAT" : check.code,
        status: 422,
        acceptedFormats: check.ok ? ["native_package"] : check.acceptedFormats,
      });
    }
    const jobId = `trj-fixture-projprev-${++this.seq}`;
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const lowerName = input.fileName.toLowerCase();
    const snippetRisk = lowerName.includes("snippet");
    const missingSnippets: NativePackageMissingSnippet[] = snippetRisk
      ? [
          {
            originalId: "snp_fixture_1",
            name: "通用注意事项",
            revision: 1,
            locales: ["zh-CN", "en-US"],
          },
        ]
      : [];
    const preview: NativePackageImportPreview = {
      mode: "native_package",
      state: "ready",
      format: "native_package",
      kind: "space",
      scope: "full",
      contentMode: "working_copy",
      locales: ["zh-CN", "en-US"],
      spaceSummary: {
        name: "产品知识库（导入）",
        requestedSlug: "product-knowledge",
        resolvedSlug: "product-knowledge",
        defaultAudience: "Customer",
        defaultLocale: "zh-CN",
      },
      documentCount: 3,
      variantCount: 4,
      folderCount: 2,
      resources: {
        assetsReused: 2,
        assetsCreated: 1,
        drawingsReused: 1,
        drawingsCreated: 0,
        snippetsReused: snippetRisk ? 0 : 1,
        snippetsCreated: snippetRisk ? 1 : 0,
      },
      missingSnippets,
      requiresReviewerForSnippets: false,
      slugAdjustments: [
        {
          kind: "space",
          originalSlug: "product-knowledge",
          resolvedSlug: "product-knowledge-2",
        },
      ],
      warnings: [
        {
          code: "slug_disambiguated",
          message: "路径标识与已有内容冲突，已自动追加数字后缀避让。",
          path: "space",
        },
        {
          code: "unresolved_owner_cleared",
          message: "目标环境中不存在的负责人信息已自动置空。",
          path: "documents/d_fixture/owner",
        },
      ],
      blockingErrors: [],
      sourceSha256: "c".repeat(64),
      byteSize: input.file.size || 2048,
      previewJobId: jobId,
      expiresAt,
    };
    this.nativePreviews.set(jobId, preview);
    return preview;
  }

  async commitProjectSpaceImport(
    _projectId: string,
    input: ProjectSpaceImportCommitInput,
  ): Promise<TransferJob> {
    const preview = this.nativePreviews.get(input.previewJobId);
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const createdSpaceId = `spc_fixture_new_${++this.seq}`;
    const job: TransferJob = {
      jobId: input.previewJobId,
      organizationId: "org-demo",
      projectId: "project-airplm",
      spaceId: null,
      createdByUserId: "user-admin",
      direction: "import",
      jobType: "import_new_space_native",
      status: "succeeded",
      locale: null,
      progressCurrent: preview?.documentCount ?? 3,
      progressTotal: preview?.documentCount ?? 3,
      attempts: 1,
      maxAttempts: 3,
      warnings: [],
      importResult: {
        foldersCreated: preview?.folderCount ?? 2,
        documentsCreated: preview?.documentCount ?? 3,
        assetsUploaded: preview?.resources.assetsCreated ?? 1,
        assetsReused: preview?.resources.assetsReused ?? 2,
        linksResolved: 2,
        linksUnresolved: 0,
        warnings: preview?.warnings ?? [],
        createdSpaceId,
        variantsCreated: preview?.variantCount ?? 4,
        drawingsCreated: preview?.resources.drawingsCreated ?? 0,
        drawingsReused: preview?.resources.drawingsReused ?? 1,
        snippetsCreated: preview?.resources.snippetsCreated ?? 0,
        snippetsReused: preview?.resources.snippetsReused ?? 1,
      },
      artifact: null,
      errorCode: null,
      errorMessage: null,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(job.jobId, job);
    return job;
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
      kind: "single" | "archive" | "native";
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
