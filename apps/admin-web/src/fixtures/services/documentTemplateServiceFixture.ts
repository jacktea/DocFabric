// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { components } from "@docfabric/core-client";
import type { Tagged } from "../../services/editorService.ts";
import type { DocumentService } from "../../services/documentService.ts";
import {
  DocumentTemplateServiceError,
  templateIdempotencyKey,
  type CreateDocumentFromTemplateInput,
  type CreateDocumentTemplateInput,
  type DocumentTemplate,
  type DocumentTemplateCategory,
  type DocumentTemplateListQuery,
  type DocumentTemplateService,
  type DocumentTemplateSummary,
  type ExportDocumentTemplateResult,
  type ImportDocumentTemplateInput,
  type ReplaceDocumentTemplateInput,
  type SaveDocumentAsTemplateInput,
} from "../../services/documentTemplateService.ts";

type Schemas = components["schemas"];

function paragraph(
  id: string,
  text: string,
): Schemas["EditorialKDoc"]["content"][number] {
  return {
    type: "paragraph",
    id,
    content: [{ type: "text", text }],
  };
}

function heading(
  id: string,
  text: string,
  level: 1 | 2 | 3 = 2,
): Schemas["EditorialKDoc"]["content"][number] {
  return {
    type: "heading",
    id,
    attrs: { level },
    content: [{ type: "text", text }],
  };
}

function builtinBody(
  title: string,
  sections: Array<{ heading: string; body: string }>,
): Schemas["EditorialKDoc"] {
  return {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      heading(`${title}-title`, title, 1),
      ...sections.flatMap((section, index) => [
        heading(`${title}-section-${index + 1}`, section.heading, 2),
        paragraph(`${title}-body-${index + 1}`, section.body),
      ]),
    ],
  };
}

function builtinTemplates(projectId: string): DocumentTemplate[] {
  const timestamp = "2026-12-20T00:00:00Z";
  const make = (
    templateId: string,
    name: string,
    description: string,
    category: DocumentTemplateCategory,
    locale: string,
    defaultAudience: Schemas["Audience"],
    titlePattern: string,
    body: Schemas["EditorialKDoc"],
  ): DocumentTemplate => ({
    templateId,
    projectId,
    spaceId: null,
    name,
    description,
    category,
    locale,
    defaultAudience,
    titlePattern,
    source: "builtin",
    body,
    createdByUserId: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  return [
    make(
      "builtin_prd",
      "产品需求文档（PRD）",
      "结构化梳理背景、目标用户、需求范围与验收标准。",
      "prd",
      "zh-CN",
      "Internal",
      "PRD — {title}",
      builtinBody("产品需求文档", [
        { heading: "背景与问题", body: "描述业务背景、当前痛点与机会。" },
        { heading: "目标与范围", body: "列出本次目标、非目标与关键约束。" },
        { heading: "验收标准", body: "逐条说明可验证的验收条件。" },
      ]),
    ),
    make(
      "builtin_sop",
      "标准作业流程（SOP）",
      "沉淀可复用的步骤化操作流程、责任人与检查点。",
      "sop",
      "zh-CN",
      "Internal",
      "SOP — {title}",
      builtinBody("标准作业流程", [
        { heading: "适用范围", body: "说明该流程适用的人员与场景。" },
        { heading: "操作步骤", body: "按顺序记录每一步操作与预期结果。" },
        { heading: "异常处理", body: "记录常见异常与升级路径。" },
      ]),
    ),
    make(
      "builtin_postmortem",
      "故障复盘报告",
      "记录故障影响、时间线、根因分析与后续改进项。",
      "postmortem",
      "zh-CN",
      "Internal",
      "故障复盘 — {title}",
      builtinBody("故障复盘报告", [
        { heading: "故障摘要", body: "概述影响范围、持续时长与当前状态。" },
        { heading: "时间线", body: "按时间顺序列出发现、响应与恢复动作。" },
        { heading: "根因与改进", body: "分析根本原因并列出可跟踪的改进项。" },
      ]),
    ),
    make(
      "builtin_release_notes",
      "Release Notes",
      "面向用户说明新版本亮点、改进与升级注意事项。",
      "release_notes",
      "zh-CN",
      "Public",
      "Release Notes — {title}",
      builtinBody("Release Notes", [
        { heading: "更新亮点", body: "概括本版本最重要的新增能力。" },
        { heading: "改进与修复", body: "列出体验优化与问题修复。" },
        { heading: "升级说明", body: "说明兼容性变化与升级操作。" },
      ]),
    ),
  ];
}

interface StoredTemplate {
  template: DocumentTemplate;
  etag: string;
}

export class FixtureDocumentTemplateService implements DocumentTemplateService {
  readonly demo = true;
  private readonly templates = new Map<string, StoredTemplate>();
  private readonly createdDocumentByKey = new Map<
    string,
    { document: Schemas["Document"]; etag: string }
  >();
  private counter = 0;
  private readonly documentService?: DocumentService;

  constructor(documentService?: DocumentService) {
    this.documentService = documentService;
  }

  private nextEtag(prefix: string): string {
    this.counter += 1;
    return `"${prefix}-${this.counter}"`;
  }

  private fail(status: number, code: string): never {
    throw new DocumentTemplateServiceError(
      status,
      { code, title: code },
      "fixture",
    );
  }

  private allBuiltins(projectId: string): DocumentTemplate[] {
    return builtinTemplates(projectId);
  }

  private ensureProjectTemplates(projectId: string): StoredTemplate[] {
    for (const builtin of this.allBuiltins(projectId)) {
      const key = `${projectId}:${builtin.templateId}`;
      if (!this.templates.has(key)) {
        this.templates.set(key, {
          template: builtin,
          etag: `"${builtin.templateId}-readonly"`,
        });
      }
    }
    return [...this.templates.values()].filter(
      (entry) => entry.template.projectId === projectId,
    );
  }

  private find(projectId: string, templateId: string): StoredTemplate {
    this.ensureProjectTemplates(projectId);
    const entry = this.templates.get(`${projectId}:${templateId}`);
    if (!entry) this.fail(404, "NOT_FOUND");
    return entry;
  }

  private ensureUniqueName(
    projectId: string,
    spaceId: string | null,
    name: string,
    excludeTemplateId?: string,
  ) {
    const lower = name.trim().toLowerCase();
    const duplicate = [...this.templates.values()].some((entry) => {
      const tpl = entry.template;
      return (
        tpl.projectId === projectId &&
        tpl.templateId !== excludeTemplateId &&
        (tpl.spaceId ?? null) === (spaceId ?? null) &&
        tpl.name.trim().toLowerCase() === lower
      );
    });
    if (duplicate) this.fail(409, "TEMPLATE_NAME_CONFLICT");
  }

  private summary(template: DocumentTemplate): DocumentTemplateSummary {
    const { body: _body, warnings: _warnings, ...rest } = template;
    return structuredClone(rest);
  }

  async listTemplates(
    projectId: string,
    query: DocumentTemplateListQuery = {},
    signal?: AbortSignal,
  ): Promise<{
    items: DocumentTemplateSummary[];
    nextCursor: string | null;
    total?: number;
  }> {
    signal?.throwIfAborted();
    const includeBuiltins = query.includeBuiltins === true;
    let entries = this.ensureProjectTemplates(projectId).filter((entry) => {
      const tpl = entry.template;
      if (tpl.source === "builtin" && !includeBuiltins) return false;
      if (query.spaceId && tpl.spaceId !== query.spaceId) return false;
      if (query.category && tpl.category !== query.category) return false;
      if (query.scope === "project" && tpl.source !== "project") return false;
      if (query.scope === "space" && tpl.source !== "space") return false;
      if (query.q?.trim()) {
        const needle = query.q.trim().toLowerCase();
        if (
          !tpl.name.toLowerCase().includes(needle) &&
          !tpl.description.toLowerCase().includes(needle)
        ) {
          return false;
        }
      }
      return true;
    });
    entries = entries.sort((a, b) => {
      if (a.template.source === "builtin" && b.template.source !== "builtin")
        return -1;
      if (b.template.source === "builtin" && a.template.source !== "builtin")
        return 1;
      return 0;
    });
    const limit = query.limit ?? 50;
    const offset = query.cursor ? Number(query.cursor) || 0 : 0;
    const page = entries.slice(offset, offset + limit);
    const nextCursor =
      offset + page.length < entries.length
        ? String(offset + page.length)
        : null;
    return {
      items: page.map((entry) => this.summary(entry.template)),
      nextCursor,
      total: entries.length,
    };
  }

  async createTemplate(
    projectId: string,
    input: CreateDocumentTemplateInput,
  ): Promise<Tagged<DocumentTemplate>> {
    this.ensureProjectTemplates(projectId);
    const name = input.name.trim();
    if (!name) this.fail(422, "VALIDATION_FAILED");
    const spaceId = input.spaceId ?? null;
    this.ensureUniqueName(projectId, spaceId, name);
    const now = new Date().toISOString();
    const templateId = `tpl_${this.nextEtag("id")
      .replace(/[^a-z0-9]/gi, "")
      .slice(0, 8)}`;
    const template: DocumentTemplate = {
      templateId,
      projectId,
      spaceId,
      name,
      description: input.description ?? "",
      category: input.category ?? "custom",
      locale: input.locale,
      defaultAudience: input.defaultAudience ?? "Internal",
      titlePattern: input.titlePattern ?? "",
      source: spaceId ? "space" : "project",
      body: structuredClone(input.body),
      createdByUserId: "user-current",
      createdAt: now,
      updatedAt: now,
    };
    const etag = this.nextEtag(templateId);
    this.templates.set(`${projectId}:${templateId}`, { template, etag });
    return { value: structuredClone(template), etag };
  }

  async getTemplate(
    projectId: string,
    templateId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<DocumentTemplate>> {
    signal?.throwIfAborted();
    const entry = this.find(projectId, templateId);
    return { value: structuredClone(entry.template), etag: entry.etag };
  }

  async updateTemplate(
    projectId: string,
    templateId: string,
    input: ReplaceDocumentTemplateInput,
    etag: string,
  ): Promise<Tagged<DocumentTemplate>> {
    const entry = this.find(projectId, templateId);
    if (entry.template.source === "builtin") {
      this.fail(409, "BUILTIN_TEMPLATE_READ_ONLY");
    }
    if (!etag || etag !== entry.etag) {
      this.fail(
        etag ? 412 : 428,
        etag ? "RESOURCE_CONFLICT" : "PRECONDITION_REQUIRED",
      );
    }
    const name = input.name.trim();
    if (!name) this.fail(422, "VALIDATION_FAILED");
    this.ensureUniqueName(
      projectId,
      entry.template.spaceId ?? null,
      name,
      templateId,
    );
    const nextTemplate: DocumentTemplate = {
      ...entry.template,
      name,
      description: input.description,
      category: input.category,
      locale: input.locale,
      defaultAudience: input.defaultAudience,
      titlePattern: input.titlePattern,
      body: structuredClone(input.body),
      updatedAt: new Date().toISOString(),
    };
    const nextEtag = this.nextEtag(templateId);
    this.templates.set(`${projectId}:${templateId}`, {
      template: nextTemplate,
      etag: nextEtag,
    });
    return { value: structuredClone(nextTemplate), etag: nextEtag };
  }

  async deleteTemplate(
    projectId: string,
    templateId: string,
    etag: string,
  ): Promise<void> {
    const entry = this.find(projectId, templateId);
    if (entry.template.source === "builtin") {
      this.fail(409, "BUILTIN_TEMPLATE_READ_ONLY");
    }
    if (!etag || etag !== entry.etag) {
      this.fail(
        etag ? 412 : 428,
        etag ? "RESOURCE_CONFLICT" : "PRECONDITION_REQUIRED",
      );
    }
    this.templates.delete(`${projectId}:${templateId}`);
  }

  private eventContractDocument(
    projectId: string,
    item: {
      documentId: string;
      spaceId: string;
      parentNodeId: string | null;
      position: number;
      slug?: string;
      ownerUserId: string | null;
      title: string;
      locale: string;
      audience: string;
      editorialState: string;
      approvedRevision: number | null;
      reviewRevision: number | null;
      ancestorPath: Array<{
        nodeId: string;
        kind: "folder" | "document";
        title: string;
        slug?: string;
      }>;
    },
  ): Schemas["Document"] {
    return {
      documentId: item.documentId,
      projectId,
      spaceId: item.spaceId,
      spaceLifecycle: "active",
      parentNodeId: item.parentNodeId,
      position: item.position,
      ancestorPath: item.ancestorPath.map((ancestor, index) => ({
        nodeId: ancestor.nodeId,
        kind: ancestor.kind,
        title: ancestor.title,
        slug: ancestor.slug,
        position: index + 1,
      })),
      ...(item.slug ? { slug: item.slug } : {}),
      ownerUserId: item.ownerUserId,
      variants: [
        {
          locale: item.locale,
          title: item.title,
          editorialState:
            item.editorialState as Schemas["VariantSummary"]["editorialState"],
          approvedRevision: item.approvedRevision,
          reviewRevision: item.reviewRevision,
          audience: item.audience as Schemas["Audience"],
          hasUnapprovedChanges: true,
        },
      ],
      authorization: {
        principalId: "user-current",
        organizationId: "org-1",
        projectId,
        spaceId: item.spaceId,
        role: "editor",
      },
    };
  }

  async createDocumentFromTemplate(
    projectId: string,
    templateId: string,
    input: CreateDocumentFromTemplateInput,
    idempotencyKey: string = templateIdempotencyKey("tplcreate"),
  ): Promise<{ document: Schemas["Document"]; etag: string }> {
    const replayKey = `${projectId}:${templateId}:${idempotencyKey}`;
    const replayed = this.createdDocumentByKey.get(replayKey);
    if (replayed) return structuredClone(replayed);
    const entry = this.find(projectId, templateId);
    const title = input.title.trim();
    if (!title) this.fail(422, "VALIDATION_FAILED");
    if (!input.targetSpaceId) this.fail(422, "VALIDATION_FAILED");
    if (!this.documentService) {
      this.fail(503, "STORAGE_UNAVAILABLE");
    }
    const created = await this.documentService.createDocument({
      projectId,
      spaceId: input.targetSpaceId,
      title,
      locale: input.locale ?? entry.template.locale,
      audience: (
        input.audience ?? entry.template.defaultAudience
      ).toLowerCase() as
        "public" | "customer" | "partner" | "internal" | "private",
      parentNodeId: input.parentNodeId ?? null,
      position: input.position,
      slug: input.slug,
    });
    const document = this.eventContractDocument(projectId, {
      documentId: created.id,
      spaceId: created.spaceId,
      parentNodeId: created.parentNodeId,
      position: created.position,
      slug: created.slug,
      ownerUserId: created.ownerUserId,
      title: created.title,
      locale: created.locales[0] ?? input.locale ?? entry.template.locale,
      audience: created.audience,
      editorialState: created.editorialState,
      approvedRevision: created.approvedRevision,
      reviewRevision: created.reviewRevision,
      ancestorPath: created.ancestorPath,
    });
    const result = { document, etag: `"${created.id}-template-etag"` };
    this.createdDocumentByKey.set(replayKey, result);
    return structuredClone(result);
  }

  async saveDocumentAsTemplate(
    documentId: string,
    input: SaveDocumentAsTemplateInput,
  ): Promise<Tagged<DocumentTemplate>> {
    void documentId;
    const projectId = "project-airplm";
    const now = new Date().toISOString();
    const templateId = `tpl_saved_${Date.now().toString(36)}`;
    const template: DocumentTemplate = {
      templateId,
      projectId,
      spaceId: input.spaceId ?? null,
      name: input.name.trim(),
      description: input.description ?? "",
      category: input.category ?? "custom",
      locale: input.locale,
      defaultAudience: input.defaultAudience ?? "Internal",
      titlePattern: input.titlePattern ?? "",
      source: input.spaceId ? "space" : "project",
      body: builtinBody(input.name.trim(), [
        {
          heading: "概述",
          body: "由现有文档另存为模板，已剥离修订与审阅状态。",
        },
      ]),
      createdByUserId: "user-current",
      createdAt: now,
      updatedAt: now,
      warnings: [],
    };
    this.ensureProjectTemplates(projectId);
    this.ensureUniqueName(projectId, template.spaceId, template.name);
    const etag = this.nextEtag(templateId);
    this.templates.set(`${projectId}:${templateId}`, { template, etag });
    return { value: structuredClone(template), etag };
  }

  async exportTemplatePackage(
    projectId: string,
    templateId: string,
    signal?: AbortSignal,
  ): Promise<ExportDocumentTemplateResult> {
    signal?.throwIfAborted();
    const entry = this.find(projectId, templateId);
    return {
      blob: new Blob([JSON.stringify(entry.template)], {
        type: "application/vnd.docfabric.package+zip",
      }),
      filename: `${entry.template.name.replace(/\s+/g, "-")}.dfpkg`,
      mediaType: "application/vnd.docfabric.package+zip",
    };
  }

  async importTemplatePackage(
    projectId: string,
    input: ImportDocumentTemplateInput,
  ): Promise<Tagged<DocumentTemplate>> {
    const fileNameName = input.fileName.replace(/\.dfpkg$/i, "").trim();
    const name = (input.name?.trim() || fileNameName || "导入模板").slice(
      0,
      120,
    );
    const created = await this.createTemplate(projectId, {
      spaceId: input.spaceId ?? null,
      name,
      description: input.description ?? "",
      category: input.category ?? "custom",
      locale: input.locale?.trim() || "zh-CN",
      defaultAudience:
        (input.defaultAudience as
          DocumentTemplate["defaultAudience"] | undefined) ?? "Internal",
      titlePattern: input.titlePattern ?? "",
      body: builtinBody(name, [
        {
          heading: "导入内容",
          body: `由 ${input.fileName} 导入的模板正文。`,
        },
      ]),
    });
    return {
      value: {
        ...created.value,
        warnings: input.inlineMissingSnippets
          ? [
              {
                code: "missing_snippet_inlined",
                message: "缺失的复用内容片段已展开为普通正文块。",
              },
            ]
          : [],
      },
      etag: created.etag,
    };
  }
}
