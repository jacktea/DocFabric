// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { KdocAiStreamHandlers } from "@docfabric/kdoc-editor/core";
import type {
  AiService,
  OrganizationAiSettings,
  ProjectAiSettings,
  SiteAiSettings,
  AiJob,
  TaggedAi,
  ReplaceOrganizationAiSettings,
  AiConnectionTestRequest,
  AiConnectionTestResult,
  AiUsageSummary,
  ReplaceProjectAiSettings,
  ReplaceSiteAiSettings,
  AiAuthoringStreamRequest,
  AiAskRequest,
  AiAskStreamHandlers,
  TranslateDocumentVariantRequest,
  AiVariantTranslationStreamHandlers,
  ListAiJobsQuery,
  AiJobList,
  ApplyAiJobRequest,
  AiWorkingCopy,
  AiVariantTranslationPreview,
} from "../../services/aiService.ts";
import { AiServiceError } from "../../services/aiService.ts";
import { describeAiProblem } from "../../services/aiService.ts";

export class FixtureAiService implements AiService {
  readonly demo = true;
  private orgSeq = 1;
  private projSeq = 1;
  private siteSeq = 1;
  private role: "administrator" | "viewer" = "administrator";
  private archived = false;
  private orgSettings: OrganizationAiSettings = {
    organizationId: "org-1",
    enabled: true,
    chat: {
      providerType: "openai_compatible",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      hasApiKey: true,
      temperature: 0.2,
      maxOutputTokens: 2048,
    },
    embedding: {
      providerType: "openai_compatible",
      baseUrl: "https://api.openai.com/v1",
      model: "text-embedding-3-small",
      dimensions: 1536,
      hasApiKey: true,
    },
    vision: null,
    envChatConfigured: false,
    envEmbeddingConfigured: false,
    updatedAt: "2026-11-25T10:00:00Z",
  };
  private projSettings: Map<string, ProjectAiSettings> = new Map();
  private siteSettings: Map<string, SiteAiSettings> = new Map();
  private jobs: Map<string, AiJob> = new Map();
  private jobSeq = 1;

  setRole(role: "administrator" | "viewer") {
    this.role = role;
  }

  setArchived(archived: boolean) {
    this.archived = archived;
  }

  bumpExternalOrgSettings() {
    this.orgSeq += 1;
  }

  bumpExternalProjectSettings() {
    this.projSeq += 1;
  }

  bumpExternalSiteSettings() {
    this.siteSeq += 1;
  }

  private problem(status: number, code: string, pointer?: string): never {
    throw new AiServiceError(status, {
      type: `urn:docfabric:problem:${code.toLowerCase()}`,
      title: code,
      status,
      code,
      traceId: "fixture-trace",
      ...(pointer ? { errors: [{ pointer, code: "invalid" }] } : {}),
    });
  }

  async getOrganizationAiSettings(
    organizationId: string,
  ): Promise<TaggedAi<OrganizationAiSettings>> {
    return {
      value: structuredClone({ ...this.orgSettings, organizationId }),
      etag: `"org-ai-${this.orgSeq}"`,
    };
  }

  async replaceOrganizationAiSettings(
    organizationId: string,
    body: ReplaceOrganizationAiSettings,
    etag: string,
  ): Promise<TaggedAi<OrganizationAiSettings>> {
    if (this.role !== "administrator") this.problem(403, "FORBIDDEN");
    if (!etag) this.problem(428, "PRECONDITION_REQUIRED");
    if (etag !== `"org-ai-${this.orgSeq}"`) {
      this.problem(412, "RESOURCE_CONFLICT");
    }
    if (body.chat?.baseUrl && body.chat.baseUrl.includes("169.254.169.254")) {
      this.problem(422, "VALIDATION_FAILED", "/chat/baseUrl");
    }
    this.orgSeq += 1;
    this.orgSettings = {
      organizationId,
      enabled: body.enabled,
      chat: body.chat
        ? {
            providerType: body.chat.providerType,
            baseUrl: body.chat.baseUrl,
            model: body.chat.model,
            hasApiKey:
              body.chat.apiKey === null
                ? false
                : body.chat.apiKey !== undefined
                  ? true
                  : (this.orgSettings.chat?.hasApiKey ?? false),
            temperature: body.chat.temperature ?? null,
            maxOutputTokens: body.chat.maxOutputTokens ?? null,
          }
        : null,
      embedding: body.embedding
        ? {
            providerType: body.embedding.providerType,
            baseUrl: body.embedding.baseUrl,
            model: body.embedding.model,
            dimensions: body.embedding.dimensions,
            hasApiKey:
              body.embedding.apiKey === null
                ? false
                : body.embedding.apiKey !== undefined
                  ? true
                  : (this.orgSettings.embedding?.hasApiKey ?? false),
          }
        : null,
      vision: body.vision
        ? {
            providerType: body.vision.providerType,
            baseUrl: body.vision.baseUrl,
            model: body.vision.model,
            hasApiKey:
              body.vision.apiKey === null
                ? false
                : body.vision.apiKey !== undefined
                  ? true
                  : (this.orgSettings.vision?.hasApiKey ?? false),
          }
        : null,
      envChatConfigured: false,
      envEmbeddingConfigured: false,
      updatedAt: new Date().toISOString(),
    };
    return {
      value: structuredClone(this.orgSettings),
      etag: `"org-ai-${this.orgSeq}"`,
    };
  }

  async testOrganizationAiConnection(
    organizationId: string,
    body: AiConnectionTestRequest,
  ): Promise<AiConnectionTestResult> {
    if (this.role !== "administrator") this.problem(403, "FORBIDDEN");
    const slot =
      body.capability === "chat"
        ? (body.chat ?? this.orgSettings.chat)
        : body.capability === "embedding"
          ? (body.embedding ?? this.orgSettings.embedding)
          : (body.vision ?? this.orgSettings.vision);
    if (!slot) {
      return {
        organizationId,
        capability: body.capability,
        ok: false,
        source: "unconfigured",
        model: null,
        latencyMs: null,
        diagnosticCode: "UNCONFIGURED",
        errorMessage: "no configured endpoint for this capability",
        checkedAt: new Date().toISOString(),
      };
    }
    if (slot.baseUrl.includes("169.254.169.254")) {
      return {
        organizationId,
        capability: body.capability,
        ok: false,
        source: "organization",
        model: slot.model,
        latencyMs: null,
        diagnosticCode: "SSRF_BLOCKED",
        errorMessage: "endpoint URL is blocked by SSRF policy",
        checkedAt: new Date().toISOString(),
      };
    }
    return {
      organizationId,
      capability: body.capability,
      ok: true,
      source: "organization",
      model: slot.model,
      latencyMs: 92,
      diagnosticCode: null,
      errorMessage: null,
      checkedAt: new Date().toISOString(),
    };
  }

  async getOrganizationAiUsage(
    organizationId: string,
  ): Promise<AiUsageSummary> {
    if (this.role !== "administrator") this.problem(403, "FORBIDDEN");
    return {
      organizationId,
      projectId: null,
      startDate: "2026-10-27",
      endDate: "2026-11-25",
      timeZone: "UTC",
      retentionDays: 90,
      totals: {
        requests: 28,
        succeededRequests: 27,
        failedRequests: 1,
        promptTokens: 8400,
        completionTokens: 3100,
        totalTokens: 11500,
        avgLatencyMs: 520,
      },
      byFeature: [
        {
          feature: "authoring_rewrite",
          requests: 18,
          failedRequests: 0,
          promptTokens: 4800,
          completionTokens: 1900,
          totalTokens: 6700,
        },
        {
          feature: "translate_variant",
          requests: 10,
          failedRequests: 1,
          promptTokens: 3600,
          completionTokens: 1200,
          totalTokens: 4800,
        },
      ],
      byModel: [
        {
          model: "gpt-4o-mini",
          requests: 28,
          failedRequests: 1,
          promptTokens: 8400,
          completionTokens: 3100,
          totalTokens: 11500,
        },
      ],
    };
  }

  async getProjectAiSettings(
    projectId: string,
  ): Promise<TaggedAi<ProjectAiSettings>> {
    const existing = this.projSettings.get(projectId) ?? {
      projectId,
      organizationId: this.orgSettings.organizationId,
      authoringEnabled: projectId === "project-airplm",
      knowledgeAssistantEnabled: false,
      organizationAiEnabled: this.orgSettings.enabled,
      updatedAt: null,
    };
    return {
      value: structuredClone({
        ...existing,
        organizationAiEnabled: this.orgSettings.enabled,
      }),
      etag: `"proj-ai-${this.projSeq}"`,
    };
  }

  async replaceProjectAiSettings(
    projectId: string,
    body: ReplaceProjectAiSettings,
    etag: string,
  ): Promise<TaggedAi<ProjectAiSettings>> {
    if (this.role !== "administrator") this.problem(403, "FORBIDDEN");
    if (this.archived) this.problem(409, "ARCHIVED");
    if (!etag) this.problem(428, "PRECONDITION_REQUIRED");
    if (etag !== `"proj-ai-${this.projSeq}"`) {
      this.problem(412, "RESOURCE_CONFLICT");
    }
    this.projSeq += 1;
    const next: ProjectAiSettings = {
      projectId,
      organizationId: this.orgSettings.organizationId,
      authoringEnabled: body.authoringEnabled,
      knowledgeAssistantEnabled: body.knowledgeAssistantEnabled,
      organizationAiEnabled: this.orgSettings.enabled,
      updatedAt: new Date().toISOString(),
    };
    this.projSettings.set(projectId, next);
    return { value: structuredClone(next), etag: `"proj-ai-${this.projSeq}"` };
  }

  async getProjectAiUsage(projectId: string): Promise<AiUsageSummary> {
    if (this.role !== "administrator") this.problem(403, "FORBIDDEN");
    return {
      organizationId: this.orgSettings.organizationId,
      projectId,
      startDate: "2026-10-27",
      endDate: "2026-11-25",
      timeZone: "UTC",
      retentionDays: 90,
      totals: {
        requests: 14,
        succeededRequests: 14,
        failedRequests: 0,
        promptTokens: 4200,
        completionTokens: 1550,
        totalTokens: 5750,
        avgLatencyMs: 480,
      },
      byFeature: [
        {
          feature: "authoring_rewrite",
          requests: 14,
          failedRequests: 0,
          promptTokens: 4200,
          completionTokens: 1550,
          totalTokens: 5750,
        },
      ],
      byModel: [
        {
          model: "gpt-4o-mini",
          requests: 14,
          failedRequests: 0,
          promptTokens: 4200,
          completionTokens: 1550,
          totalTokens: 5750,
        },
      ],
    };
  }

  async getSiteAiSettings(siteId: string): Promise<TaggedAi<SiteAiSettings>> {
    const existing = this.siteSettings.get(siteId) ?? {
      siteId,
      projectId: "project-airplm",
      hybridSearchEnabled: false,
      readerQaEnabled: false,
      rateLimitRpm: 20,
      maxRateLimitRpm: 120,
      organizationAiEnabled: this.orgSettings.enabled,
      updatedAt: null,
    };
    return {
      value: structuredClone({
        ...existing,
        organizationAiEnabled: this.orgSettings.enabled,
      }),
      etag: `"site-ai-${this.siteSeq}"`,
    };
  }

  async replaceSiteAiSettings(
    siteId: string,
    body: ReplaceSiteAiSettings,
    etag: string,
  ): Promise<TaggedAi<SiteAiSettings>> {
    if (this.role !== "administrator") this.problem(403, "FORBIDDEN");
    if (this.archived) this.problem(409, "ARCHIVED");
    if (!etag) this.problem(428, "PRECONDITION_REQUIRED");
    if (etag !== `"site-ai-${this.siteSeq}"`) {
      this.problem(412, "RESOURCE_CONFLICT");
    }
    if (body.rateLimitRpm < 1 || body.rateLimitRpm > 120) {
      this.problem(422, "VALIDATION_FAILED", "/rateLimitRpm");
    }
    this.siteSeq += 1;
    const next: SiteAiSettings = {
      siteId,
      projectId: "project-airplm",
      hybridSearchEnabled: body.hybridSearchEnabled,
      readerQaEnabled: body.readerQaEnabled,
      rateLimitRpm: body.rateLimitRpm,
      maxRateLimitRpm: 120,
      organizationAiEnabled: this.orgSettings.enabled,
      updatedAt: new Date().toISOString(),
    };
    this.siteSettings.set(siteId, next);
    return { value: structuredClone(next), etag: `"site-ai-${this.siteSeq}"` };
  }

  async streamProjectAiAuthoring(
    projectId: string,
    body: AiAuthoringStreamRequest,
    handlers: KdocAiStreamHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    const settings = (await this.getProjectAiSettings(projectId)).value;
    if (!this.orgSettings.enabled || !settings.authoringEnabled) {
      handlers.onError({
        status: 403,
        code: "AI_FEATURE_DISABLED",
        message: describeAiProblem(403, {
          type: "urn:docfabric:problem:ai-feature-disabled",
          title: "AI_FEATURE_DISABLED",
          status: 403,
          code: "AI_FEATURE_DISABLED",
          traceId: "fixture",
        }),
      });
      return;
    }
    if (this.archived) {
      handlers.onError({
        status: 409,
        code: "ARCHIVED",
        message: describeAiProblem(409, {
          type: "urn:docfabric:problem:archived",
          title: "ARCHIVED",
          status: 409,
          code: "ARCHIVED",
          traceId: "fixture",
        }),
      });
      return;
    }
    if (signal?.aborted) return;
    const baseText =
      body.selectedText?.trim() ||
      body.instruction?.trim() ||
      "这是基于当前上下文生成的结构化示例内容。";
    if (body.scope === "document") {
      const actionTag: Record<string, string> = {
        rewrite: "AI 全文改写",
        polish: "AI 全文润色",
        expand: "AI 全文扩写",
        shorten: "AI 全文精简",
        tone: `AI 语气调整（${body.tone ?? "technical"}）`,
        fix_grammar: "AI 全文语法纠错",
        structurize: "AI 全文结构化排版",
        draft: "AI 按指令重写",
      };
      const tag = actionTag[body.action] ?? "AI 文档优化";
      const summary =
        body.action === "shorten"
          ? baseText.slice(0, Math.max(40, Math.floor(baseText.length / 2)))
          : `${baseText}\n\n（${tag}演示结果）`;
      const markdown = `## ${tag}\n\n${summary}`;
      handlers.onDelta(markdown);
      handlers.onKdocPreview({
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "heading",
            id: "ai_doc_h1",
            attrs: { level: 2 },
            content: [{ type: "text", text: tag }],
          },
          {
            type: "paragraph",
            id: "ai_doc_p1",
            content: [{ type: "text", text: summary }],
          },
        ],
      });
      const knowledgeReady = Boolean(
        body.useProjectKnowledge &&
        settings.knowledgeAssistantEnabled &&
        this.orgSettings.enabled &&
        (this.orgSettings.embedding !== null ||
          this.orgSettings.envEmbeddingConfigured),
      );
      if (knowledgeReady) {
        handlers.onCitations?.([
          {
            index: 1,
            kind: "document",
            id: "doc-architecture",
            title: "项目架构说明",
            headingPath: ["核心概念", "写作规范"],
            blockId: "blk_overview",
            snippet: "文档与站点解耦，正文通过受控 KDoc 结构存储与演化。",
          },
        ]);
      }
      handlers.onDone({
        finishReason: "stop",
        contextMeta: {
          knowledgeRequested: Boolean(body.useProjectKnowledge),
          knowledgeAvailable: knowledgeReady,
          degradedReason:
            body.useProjectKnowledge && !knowledgeReady
              ? "project_knowledge_unavailable"
              : null,
        },
      });
      return;
    }
    const resultText =
      body.action === "translate_selection"
        ? `[${body.targetLocale ?? "en-US"}] ${baseText}`
        : `${baseText}（AI 演示润色）`;
    handlers.onDelta(resultText);
    handlers.onKdocPreview({
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "ai_fixture_1",
          content: [{ type: "text", text: resultText }],
        },
      ],
    });
    const knowledgeReady = Boolean(
      body.useProjectKnowledge &&
      settings.knowledgeAssistantEnabled &&
      this.orgSettings.enabled &&
      (this.orgSettings.embedding !== null ||
        this.orgSettings.envEmbeddingConfigured),
    );
    if (knowledgeReady) {
      handlers.onCitations?.([
        {
          index: 1,
          kind: "document",
          id: "doc-architecture",
          title: "项目架构说明",
          headingPath: ["核心概念", "写作规范"],
          blockId: "blk_overview",
          snippet: "文档与站点解耦，正文通过受控 KDoc 结构存储与演化。",
        },
      ]);
    }
    handlers.onDone({
      finishReason: "stop",
      contextMeta: {
        knowledgeRequested: Boolean(body.useProjectKnowledge),
        knowledgeAvailable: knowledgeReady,
        degradedReason:
          body.useProjectKnowledge && !knowledgeReady
            ? "project_knowledge_unavailable"
            : null,
      },
    });
  }

  async askProjectAi(
    projectId: string,
    body: AiAskRequest,
    handlers: AiAskStreamHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    const settings = (await this.getProjectAiSettings(projectId)).value;
    if (!this.orgSettings.enabled || !settings.knowledgeAssistantEnabled) {
      handlers.onError({
        status: 403,
        code: "AI_FEATURE_DISABLED",
        message: "当前项目未开启知识库问答（knowledge_assistant_enabled）。",
      });
      return;
    }
    if (signal?.aborted) return;
    if (body.query.trim() === "rate-limit") {
      handlers.onError({
        status: 429,
        code: "AI_RATE_LIMITED",
        retryAfterSeconds: 12,
        message: describeAiProblem(
          429,
          {
            type: "urn:docfabric:problem:ai-rate-limited",
            title: "AI_RATE_LIMITED",
            status: 429,
            code: "AI_RATE_LIMITED",
            traceId: "fixture",
          },
          12,
        ),
      });
      return;
    }

    const q = body.query.trim();
    if (/不存在|火星|未知/.test(q)) {
      handlers.onCitations([]);
      handlers.onDelta(
        "根据当前有权限访问的项目资料，尚未找到与该问题直接相关的依据。",
      );
      handlers.onDone({ finishReason: "grounded_refusal" });
      return;
    }

    handlers.onCitations([
      {
        index: 1,
        kind: "document",
        id: "doc-install",
        title: "快速安装与初始化",
        headingPath: ["入门指南", "环境准备"],
        blockId: "blk_env_req",
        route: "/zh-CN/getting-started/install",
        snippet: "准备 Go 工具链与 pnpm 工作区，完成后可启用站点预览。",
      },
      {
        index: 2,
        kind: "faq",
        id: "faq-auth-scope",
        title: "Space 权限与 Site 访问模式有何区别？",
        headingPath: [],
        blockId: null,
        route: "/zh-CN/faq",
        snippet: "管理搜索按 Space 权限检索全部编校状态；读者只检索当前发布。",
      },
    ]);
    handlers.onDelta(
      `基于项目已授权资料整理如下 [1][2]：\n\n关于「${q}」，文档编校在所属 Space 内完成 [1]，随后再发布到对应 Site 供读者检索 [2]。`,
    );
    handlers.onDone({ finishReason: "stop" });
  }

  async streamTranslateDocumentVariant(
    _documentId: string,
    body: TranslateDocumentVariantRequest,
    handlers: AiVariantTranslationStreamHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.archived) {
      handlers.onError({
        status: 409,
        code: "ARCHIVED",
        message: describeAiProblem(409, {
          type: "urn:docfabric:problem:archived",
          title: "ARCHIVED",
          status: 409,
          code: "ARCHIVED",
          traceId: "fixture",
        }),
      });
      return;
    }
    if (signal?.aborted) return;
    const translatedTitle = `[${body.targetLocale}] 翻译示例标题`;
    const samplePara = `由 ${body.sourceLocale} 实时翻译至 ${body.targetLocale} 的示例正文段落。`;
    const chunks = [
      `## ${translatedTitle}\n\n`,
      samplePara.slice(0, 12),
      samplePara.slice(12),
    ];
    for (let i = 0; i < chunks.length; i += 1) {
      if (signal?.aborted) return;
      handlers.onDelta({
        text: chunks[i],
        title: i === 0 ? translatedTitle : undefined,
        progressCurrent: i + 1,
        progressTotal: chunks.length,
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    if (signal?.aborted) return;
    handlers.onDone({
      finishReason: "stop",
      title: translatedTitle,
      body: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "heading",
            id: "ai_tr_h1",
            attrs: { level: 2 },
            content: [{ type: "text", text: translatedTitle }],
          },
          {
            type: "paragraph",
            id: "ai_tr_1",
            content: [{ type: "text", text: samplePara }],
          },
        ],
      },
    });
  }

  async translateDocumentVariant(
    documentId: string,
    body: TranslateDocumentVariantRequest,
  ): Promise<AiJob> {
    if (this.archived) this.problem(409, "ARCHIVED");
    const jobId = `aij-fixture-${this.jobSeq++}`;
    const now = new Date().toISOString();
    const job: AiJob = {
      jobId,
      organizationId: this.orgSettings.organizationId,
      projectId: "project-airplm",
      createdByUserId: "user-fixture",
      jobType: "translate_variant",
      status: "succeeded",
      targetKind: "document_variant",
      targetId: documentId,
      progressCurrent: 1,
      progressTotal: 1,
      attempts: 1,
      maxAttempts: 3,
      inputPayload: {
        sourceLocale: body.sourceLocale,
        targetLocale: body.targetLocale,
        basis: body.basis ?? "working_copy",
      },
      resultPayload: {
        sourceLocale: body.sourceLocale,
        targetLocale: body.targetLocale,
        sourceBasis: body.basis ?? "working_copy",
        sourceBaseVersion: "wc-fixture-1",
        sourceRevision: null,
        title: `[${body.targetLocale}] 翻译示例标题`,
        body: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "paragraph",
              id: "ai_tr_1",
              content: [
                {
                  type: "text",
                  text: `由 ${body.sourceLocale} 翻译至 ${body.targetLocale} 的示例段落。`,
                },
              ],
            },
          ],
        },
      },
      errorCode: null,
      errorMessage: null,
      appliedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(jobId, job);
    return structuredClone(job);
  }

  async getAiJob(jobId: string): Promise<AiJob> {
    const job = this.jobs.get(jobId);
    if (!job) this.problem(404, "NOT_FOUND");
    return structuredClone(job);
  }

  async listProjectAiJobs(
    projectId: string,
    query?: ListAiJobsQuery,
  ): Promise<AiJobList> {
    let items = [...this.jobs.values()];
    if (query?.status) items = items.filter((j) => j.status === query.status);
    if (query?.jobType)
      items = items.filter((j) => j.jobType === query.jobType);
    return {
      projectId,
      items: structuredClone(items),
      nextCursor: null,
    };
  }

  async cancelAiJob(jobId: string): Promise<AiJob> {
    const job = this.jobs.get(jobId);
    if (!job) this.problem(404, "NOT_FOUND");
    if (job.status !== "queued" && job.status !== "running") {
      this.problem(409, "AI_JOB_NOT_CANCELLABLE");
    }
    const updated: AiJob = {
      ...job,
      status: "cancelled",
      updatedAt: new Date().toISOString(),
    };
    this.jobs.set(jobId, updated);
    return structuredClone(updated);
  }

  async applyAiJob(
    jobId: string,
    _body: ApplyAiJobRequest,
    etag: string,
  ): Promise<TaggedAi<AiWorkingCopy>> {
    if (this.archived) this.problem(409, "ARCHIVED");
    if (!etag) this.problem(428, "PRECONDITION_REQUIRED");
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "succeeded" || job.appliedAt !== null) {
      this.problem(409, "AI_JOB_NOT_APPLICABLE");
    }
    const preview = job.resultPayload as unknown as AiVariantTranslationPreview;
    const now = new Date().toISOString();
    this.jobs.set(jobId, { ...job, appliedAt: now, updatedAt: now });
    const nextVersion = `wc-ai-${this.jobSeq++}`;
    return {
      etag: `"${nextVersion}"`,
      value: {
        documentId: job.targetId,
        locale: preview.targetLocale,
        workingCopyVersion: nextVersion,
        approvedRevision: null,
        title: preview.title,
        audience: "Customer",
        body: preview.body,
      },
    };
  }
}
