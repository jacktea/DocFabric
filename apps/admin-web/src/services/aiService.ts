import { createCoreClient, type components } from "@docfabric/core-client";
import { apiFetch, DEFAULT_API_BASE_URL } from "./http.ts";

type Schemas = components["schemas"];

export type AiProviderType = Schemas["AiProviderType"];
export type AiChatConfig = Schemas["AiChatConfig"];
export type AiChatConfigWrite = Schemas["AiChatConfigWrite"];
export type AiEmbeddingConfig = Schemas["AiEmbeddingConfig"];
export type AiEmbeddingConfigWrite = Schemas["AiEmbeddingConfigWrite"];
export type AiVisionConfig = Schemas["AiVisionConfig"];
export type AiVisionConfigWrite = Schemas["AiVisionConfigWrite"];
export type OrganizationAiSettings = Schemas["OrganizationAiSettings"];
export type ReplaceOrganizationAiSettings =
  Schemas["ReplaceOrganizationAiSettings"];
export type AiConnectionTestRequest = Schemas["AiConnectionTestRequest"];
export type AiConnectionTestResult = Schemas["AiConnectionTestResult"];
export type ProjectAiSettings = Schemas["ProjectAiSettings"];
export type ReplaceProjectAiSettings = Schemas["ReplaceProjectAiSettings"];
export type SiteAiSettings = Schemas["SiteAiSettings"];
export type ReplaceSiteAiSettings = Schemas["ReplaceSiteAiSettings"];
export type AiUsageSummary = Schemas["AiUsageSummary"];

export interface TaggedAi<T> {
  value: T;
  etag: string;
}

export interface AiUsageDateRange {
  startDate?: string;
  endDate?: string;
}

type AiProblemBody = Schemas["Problem"] &
  Partial<Pick<Schemas["InvalidProblem"], "errors">>;

export class AiServiceError extends Error {
  public readonly status: number;
  public readonly problem: AiProblemBody | undefined;
  public readonly code?: string;
  public readonly errors?: { pointer?: string; code?: string }[];

  constructor(status: number, problem: AiProblemBody | undefined) {
    super(describeAiProblem(status, problem));
    this.status = status;
    this.problem = problem;
    this.code = problem?.code;
    this.errors = problem?.errors;
  }
}

export function describeAiProblem(
  status: number,
  problem: AiProblemBody | undefined,
): string {
  const pointer = problem?.errors?.[0]?.pointer ?? "";
  switch (problem?.code) {
    case "UNAUTHENTICATED":
      return "登录已失效，请重新登录。";
    case "FORBIDDEN":
      return "当前账号没有此 AI 配置操作权限。";
    case "NOT_FOUND":
      return "目标 AI 配置或资源不可用。";
    case "ARCHIVED":
      return "项目或站点已归档，AI 配置修改已冻结。";
    case "RESOURCE_CONFLICT":
      return "AI 配置已被其他人修改（ETag 冲突），本地输入已保留。";
    case "PRECONDITION_REQUIRED":
      return "缺少 If-Match 前置条件，请重新加载后再保存。";
    case "VALIDATION_FAILED":
      if (pointer.includes("baseUrl"))
        return "端点 Base URL 无效或被平台 SSRF 安全策略拦截。";
      if (pointer.includes("rateLimitRpm"))
        return "公开站限流速率超出允许范围。";
      if (pointer.includes("dimensions"))
        return "Embedding 维度必须为 1–32768 的正整数。";
      if (pointer.includes("temperature"))
        return "Temperature 须在 0 到 2 之间。";
      if (pointer.includes("maxOutputTokens"))
        return "最大输出 Token 须在 1 到 128000 之间。";
      return "输入参数未通过服务端校验，请检查标出字段。";
    default:
      return `AI 请求失败（HTTP ${status}）。`;
  }
}

export interface AiService {
  readonly demo: boolean;
  getOrganizationAiSettings(
    organizationId: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<OrganizationAiSettings>>;
  replaceOrganizationAiSettings(
    organizationId: string,
    body: ReplaceOrganizationAiSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<OrganizationAiSettings>>;
  testOrganizationAiConnection(
    organizationId: string,
    body: AiConnectionTestRequest,
    signal?: AbortSignal,
  ): Promise<AiConnectionTestResult>;
  getOrganizationAiUsage(
    organizationId: string,
    range?: AiUsageDateRange,
    signal?: AbortSignal,
  ): Promise<AiUsageSummary>;
  getProjectAiSettings(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<ProjectAiSettings>>;
  replaceProjectAiSettings(
    projectId: string,
    body: ReplaceProjectAiSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<ProjectAiSettings>>;
  getProjectAiUsage(
    projectId: string,
    range?: AiUsageDateRange,
    signal?: AbortSignal,
  ): Promise<AiUsageSummary>;
  getSiteAiSettings(
    siteId: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<SiteAiSettings>>;
  replaceSiteAiSettings(
    siteId: string,
    body: ReplaceSiteAiSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<SiteAiSettings>>;
}

function requireTagged<T>(
  data: T | undefined,
  error: AiProblemBody | undefined,
  response: Response,
): TaggedAi<T> {
  if (!response.ok || data === undefined) {
    throw new AiServiceError(response.status, error);
  }
  const etag = response.headers.get("ETag");
  if (!etag || !/^"[^"]*"$/.test(etag)) {
    throw new Error("Missing or malformed ETag header from AI settings API");
  }
  return { value: data, etag };
}

function requireJson<T>(
  data: T | undefined,
  error: AiProblemBody | undefined,
  response: Response,
): T {
  if (!response.ok || data === undefined) {
    throw new AiServiceError(response.status, error);
  }
  return data;
}

export class HttpAiService implements AiService {
  readonly demo = false;
  private readonly client: ReturnType<typeof createCoreClient>;
  private readonly getHeaders?: () => HeadersInit;

  constructor(
    baseUrl: string = DEFAULT_API_BASE_URL,
    getHeaders?: () => HeadersInit,
  ) {
    this.getHeaders = getHeaders;
    this.client = createCoreClient({
      baseUrl,
      fetch: (request) => {
        if (!this.getHeaders) return apiFetch(request);
        const merged = new Headers(this.getHeaders());
        request.headers.forEach((v, k) => merged.set(k, v));
        return apiFetch(new Request(request, { headers: merged }));
      },
    });
  }

  async getOrganizationAiSettings(
    organizationId: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<OrganizationAiSettings>> {
    const { data, error, response } = await this.client.GET(
      "/organizations/{organizationId}/ai/settings",
      {
        params: { path: { organizationId } },
        signal,
      },
    );
    return requireTagged(data, error as AiProblemBody | undefined, response);
  }

  async replaceOrganizationAiSettings(
    organizationId: string,
    body: ReplaceOrganizationAiSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<OrganizationAiSettings>> {
    const { data, error, response } = await this.client.PUT(
      "/organizations/{organizationId}/ai/settings",
      {
        params: {
          path: { organizationId },
          header: { "If-Match": etag },
        },
        body,
        signal,
      },
    );
    return requireTagged(data, error as AiProblemBody | undefined, response);
  }

  async testOrganizationAiConnection(
    organizationId: string,
    body: AiConnectionTestRequest,
    signal?: AbortSignal,
  ): Promise<AiConnectionTestResult> {
    const { data, error, response } = await this.client.POST(
      "/organizations/{organizationId}/ai/test-connection",
      {
        params: { path: { organizationId } },
        body,
        signal,
      },
    );
    return requireJson(data, error as AiProblemBody | undefined, response);
  }

  async getOrganizationAiUsage(
    organizationId: string,
    range?: AiUsageDateRange,
    signal?: AbortSignal,
  ): Promise<AiUsageSummary> {
    const query =
      range?.startDate && range?.endDate
        ? { startDate: range.startDate, endDate: range.endDate }
        : undefined;
    const { data, error, response } = await this.client.GET(
      "/organizations/{organizationId}/ai/usage",
      {
        params: { path: { organizationId }, query },
        signal,
      },
    );
    return requireJson(data, error as AiProblemBody | undefined, response);
  }

  async getProjectAiSettings(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<ProjectAiSettings>> {
    const { data, error, response } = await this.client.GET(
      "/projects/{projectId}/ai/settings",
      {
        params: { path: { projectId } },
        signal,
      },
    );
    return requireTagged(data, error as AiProblemBody | undefined, response);
  }

  async replaceProjectAiSettings(
    projectId: string,
    body: ReplaceProjectAiSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<ProjectAiSettings>> {
    const { data, error, response } = await this.client.PUT(
      "/projects/{projectId}/ai/settings",
      {
        params: {
          path: { projectId },
          header: { "If-Match": etag },
        },
        body,
        signal,
      },
    );
    return requireTagged(data, error as AiProblemBody | undefined, response);
  }

  async getProjectAiUsage(
    projectId: string,
    range?: AiUsageDateRange,
    signal?: AbortSignal,
  ): Promise<AiUsageSummary> {
    const query =
      range?.startDate && range?.endDate
        ? { startDate: range.startDate, endDate: range.endDate }
        : undefined;
    const { data, error, response } = await this.client.GET(
      "/projects/{projectId}/ai/usage",
      {
        params: { path: { projectId }, query },
        signal,
      },
    );
    return requireJson(data, error as AiProblemBody | undefined, response);
  }

  async getSiteAiSettings(
    siteId: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<SiteAiSettings>> {
    const { data, error, response } = await this.client.GET(
      "/sites/{siteId}/ai/settings",
      {
        params: { path: { siteId } },
        signal,
      },
    );
    return requireTagged(data, error as AiProblemBody | undefined, response);
  }

  async replaceSiteAiSettings(
    siteId: string,
    body: ReplaceSiteAiSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<TaggedAi<SiteAiSettings>> {
    const { data, error, response } = await this.client.PUT(
      "/sites/{siteId}/ai/settings",
      {
        params: {
          path: { siteId },
          header: { "If-Match": etag },
        },
        body,
        signal,
      },
    );
    return requireTagged(data, error as AiProblemBody | undefined, response);
  }
}

export const aiService = new HttpAiService();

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
      authoringEnabled: false,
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
}
