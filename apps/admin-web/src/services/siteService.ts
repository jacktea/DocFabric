import type { components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
import { apiFetch } from "./http.ts";

type Schemas = components["schemas"];
export type PublicationReferenceProblem =
  Schemas["PublicationReferenceProblem"];
export type SiteRequestError = Error & {
  status?: number;
  code?: string;
  issues?: Schemas["InputIssue"][];
  referenceProblem?: PublicationReferenceProblem;
};
export type SitePreview = Schemas["SitePreview"];
export type Site = Schemas["Site"];
export type SiteDraft = Schemas["SiteDraft"];
export type SitePins = Schemas["SitePins"];
export type SiteSource = Schemas["SiteSource"];
export type SiteSources = Schemas["SiteSources"];
export type SiteSourceResolution = Schemas["SiteSourceResolution"];
export type SiteSourceResolutionEntry = Schemas["SiteSourceResolutionEntry"];
export type SiteNavigation = Schemas["SiteNavigation"];
export type SiteNavigationNode = Schemas["SiteNavigationNode"];
export type SiteNavigationResolution = Schemas["SiteNavigationResolution"];
export type SiteTheme = Schemas["SiteTheme"];
export type ThemeTokenOverrides = Schemas["ThemeTokenOverrides"];
export type SiteThemeResolution = Schemas["SiteThemeResolution"];
export type PublicationHistory = Schemas["PublicationHistory"];
export type RollbackComparison = Schemas["RollbackComparison"];
export type PublicationRollback = Schemas["PublicationRollback"];
export type ActivationComparison = Schemas["ActivationComparison"];
export type PublicationActivation = Schemas["PublicationActivation"];
export type PublicationBuild = Schemas["PublicationBuild"];
export type PublicationBuildContent = Schemas["PublicationBuildContent"];
export type PublicationSnapshot = Schemas["PublicationSnapshot"];
export type PublicationSnapshotDetail = Schemas["PublicationSnapshotDetail"];
export type PublicationSnapshotSummary = Schemas["PublicationSnapshotSummary"];
export type SiteAudienceRisk = Schemas["SiteAudienceRisk"];
export type SiteAudienceExposure = Schemas["SiteAudienceExposure"];
export type SiteAudienceCoverage = Schemas["SiteAudienceCoverage"];
export type SiteAudienceConfirmationRecord =
  Schemas["SiteAudienceConfirmationRecord"];
export type SiteDeactivation = Schemas["SiteDeactivation"];
export type SiteContext = {
  project: Schemas["Project"];
  sites: Site[];
  pins: Tagged<SitePins>;
  versions: Schemas["ProjectVersion"][];
};
export interface SiteService {
  readonly demo: boolean;
  createPreview(siteId: string, key: string): Promise<Tagged<SitePreview>>;
  preview(siteId: string, previewId: string): Promise<Tagged<SitePreview>>;
  previewBuild(
    siteId: string,
    previewId: string,
    key: string,
  ): Promise<Tagged<PublicationBuild>>;
  previewAsset(
    siteId: string,
    previewId: string,
    assetId: string,
  ): Promise<Tagged<Schemas["AssetVersionContent"]>>;
  load(projectId: string): Promise<SiteContext>;
  get(siteId: string): Promise<Tagged<Site>>;
  create(
    projectId: string,
    input: Schemas["CreateSite"],
    key: string,
  ): Promise<Tagged<Site>>;
  save(siteId: string, input: SiteDraft, etag: string): Promise<Tagged<Site>>;
  owner(
    siteId: string,
    ownerUserId: string,
    etag: string,
  ): Promise<Tagged<Site>>;
  pin(
    projectId: string,
    siteIds: string[],
    etag: string,
  ): Promise<Tagged<SitePins>>;
  sources(siteId: string): Promise<Tagged<SiteSources>>;
  replaceSources(
    siteId: string,
    sources: SiteSource[],
    etag: string,
  ): Promise<Tagged<SiteSources>>;
  resolution(siteId: string): Promise<Tagged<SiteSourceResolution>>;
  audienceRisk(siteId: string): Promise<Tagged<SiteAudienceRisk>>;
  confirmAudienceRisk(
    siteId: string,
    covered: SiteAudienceCoverage[],
    key: string,
  ): Promise<Tagged<SiteAudienceConfirmationRecord>>;
  deactivate(
    siteId: string,
    reason: string,
    key: string,
  ): Promise<Tagged<SiteDeactivation>>;
  navigation(siteId: string): Promise<Tagged<SiteNavigation>>;
  replaceNavigation(
    siteId: string,
    nodes: SiteNavigationNode[],
    etag: string,
  ): Promise<Tagged<SiteNavigation>>;
  navigationResolution(
    siteId: string,
  ): Promise<Tagged<SiteNavigationResolution>>;
  theme(siteId: string): Promise<Tagged<SiteTheme>>;
  replaceTheme(
    siteId: string,
    overrides: ThemeTokenOverrides,
    etag: string,
  ): Promise<Tagged<SiteTheme>>;
  themeResolution(siteId: string): Promise<Tagged<SiteThemeResolution>>;
  publications(siteId: string): Promise<PublicationSnapshot[]>;
  createPublication(
    siteId: string,
    key: string,
  ): Promise<Tagged<PublicationSnapshot>>;
  publication(
    siteId: string,
    publicationId: string,
  ): Promise<Tagged<PublicationSnapshotDetail>>;
  builds(siteId: string, publicationId: string): Promise<PublicationBuild[]>;
  createBuild(
    siteId: string,
    publicationId: string,
    key: string,
    retryOf: string | null,
  ): Promise<Tagged<PublicationBuild>>;
  history(siteId: string, cursor?: string): Promise<Tagged<PublicationHistory>>;
  rollbackComparison(
    siteId: string,
    buildId: string,
  ): Promise<Tagged<RollbackComparison>>;
  rollback(
    siteId: string,
    buildId: string,
    comparisonToken: string,
    policyConfirmed: boolean,
    reason: string,
    key: string,
  ): Promise<Tagged<PublicationRollback>>;
  activationComparison(
    siteId: string,
    buildId: string,
  ): Promise<Tagged<ActivationComparison>>;
  activate(
    siteId: string,
    buildId: string,
    comparisonToken: string,
    key: string,
  ): Promise<Tagged<PublicationActivation>>;
  createActivationBuild(
    siteId: string,
    publicationId: string,
    key: string,
    retryOf: string | null,
    autoActivate: boolean,
  ): Promise<Tagged<PublicationBuild>>;
  build(siteId: string, buildId: string): Promise<Tagged<PublicationBuild>>;
  buildContent(
    siteId: string,
    buildId: string,
  ): Promise<Tagged<PublicationBuildContent>>;
  spaces(projectId: string): Promise<Schemas["Space"][]>;
  collections(spaceId: string): Promise<Schemas["Collection"][]>;
}

export function siteError(status: number): Error & { status: number } {
  const message =
    status === 401
      ? "请重新登录，登录凭证缺失或已过期。"
      : status === 403
        ? "当前账号无权执行此操作。"
        : status === 404
          ? "目标不存在或不可见。"
          : status === 409
            ? "项目已归档或创建请求冲突，请刷新核对。"
            : status === 412
              ? "服务器内容已变化，本地输入已保留。请重新加载后核对，再保存。"
              : status === 422
                ? "输入无效，请核对负责人、语言、版本及固定站点范围。"
                : `请求失败（HTTP ${status}），请重试。`;
  return Object.assign(new Error(message), { status });
}

export class HttpSiteService implements SiteService {
  readonly demo = false;
  private baseUrl: string;
  private headers: () => Record<string, string>;
  constructor(
    baseUrl = "/api/v1",
    headers: () => Record<string, string> = () => ({}),
  ) {
    this.baseUrl = baseUrl;
    this.headers = headers;
  }
  private async request<T>(
    path: string,
    method = "GET",
    body?: unknown,
    extra: Record<string, string> = {},
  ): Promise<Tagged<T>> {
    const response = await apiFetch(
      `${this.baseUrl.replace(/\/+$/, "")}${path}`,
      {
        method,
        headers: {
          Accept: "application/json",
          ...this.headers(),
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...extra,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        cache: "no-store",
      },
    );
    if (!response.ok) {
      const error = siteError(response.status);
      // 422 generation rejections carry closed-vocabulary pointers; surface
      // them verbatim instead of hiding the exact failing scope.
      try {
        const problem = (await response.json()) as Partial<
          Omit<PublicationReferenceProblem, "code">
        > & { code?: string };
        if (
          response.status === 422 &&
          Array.isArray(problem.referenceDiagnostics)
        )
          Object.assign(error, { referenceProblem: problem });
        if (problem.code) Object.assign(error, { code: problem.code });
        if (problem.code === "ACTIVATION_CONFLICT")
          error.message = "线上候选已变化，请重新比较后确认激活。";
        if (problem.code === "BUILD_NOT_READY")
          error.message = "构建尚未成功，不能激活此候选。";
        if (problem.code === "PREVIEW_STALE")
          error.message = "预览已过期，请重新解析并预览。";
        if (problem.errors?.length)
          Object.assign(error, { issues: problem.errors });
      } catch {
        // non-JSON diagnostics keep the status-mapped message
      }
      throw error;
    }
    return {
      value: (await response.json()) as T,
      etag: response.headers.get("ETag") ?? "",
    };
  }
  private async list<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const page: Tagged<{ items: T[]; nextCursor: string | null }> =
        await this.request(`${path}?${query}`);
      items.push(...page.value.items);
      cursor = page.value.nextCursor;
    } while (cursor);
    return items;
  }
  async load(projectId: string): Promise<SiteContext> {
    const path = `/projects/${encodeURIComponent(projectId)}`;
    const [project, sites, pins, versions] = await Promise.all([
      this.request<Schemas["Project"]>(path),
      this.list<Site>(`${path}/sites`),
      this.request<SitePins>(`${path}/site-pins`),
      this.list<Schemas["ProjectVersion"]>(`${path}/versions`),
    ]);
    return { project: project.value, sites, pins, versions };
  }
  get(id: string) {
    return this.request<Site>(`/sites/${encodeURIComponent(id)}`);
  }
  create(id: string, input: Schemas["CreateSite"], key: string) {
    return this.request<Site>(
      `/projects/${encodeURIComponent(id)}/sites`,
      "POST",
      input,
      { "Idempotency-Key": key },
    );
  }
  save(id: string, input: SiteDraft, etag: string) {
    return this.request<Site>(
      `/sites/${encodeURIComponent(id)}/draft`,
      "PUT",
      input,
      { "If-Match": etag },
    );
  }
  owner(id: string, ownerUserId: string, etag: string) {
    return this.request<Site>(
      `/sites/${encodeURIComponent(id)}`,
      "PATCH",
      { ownerUserId },
      { "If-Match": etag },
    );
  }
  pin(id: string, siteIds: string[], etag: string) {
    return this.request<SitePins>(
      `/projects/${encodeURIComponent(id)}/site-pins`,
      "PUT",
      { siteIds },
      { "If-Match": etag },
    );
  }
  sources(id: string) {
    return this.request<SiteSources>(
      `/sites/${encodeURIComponent(id)}/sources`,
    );
  }
  replaceSources(id: string, sources: SiteSource[], etag: string) {
    return this.request<SiteSources>(
      `/sites/${encodeURIComponent(id)}/sources`,
      "PUT",
      { sources },
      { "If-Match": etag },
    );
  }
  resolution(id: string) {
    return this.request<SiteSourceResolution>(
      `/sites/${encodeURIComponent(id)}/sources/resolution`,
    );
  }
  audienceRisk(id: string) {
    return this.request<SiteAudienceRisk>(
      `/sites/${encodeURIComponent(id)}/audience-risk`,
    );
  }
  confirmAudienceRisk(
    id: string,
    covered: SiteAudienceCoverage[],
    key: string,
  ) {
    return this.request<SiteAudienceConfirmationRecord>(
      `/sites/${encodeURIComponent(id)}/audience-risk`,
      "POST",
      { covered },
      { "Idempotency-Key": key },
    );
  }
  deactivate(id: string, reason: string, key: string) {
    return this.request<SiteDeactivation>(
      `/sites/${encodeURIComponent(id)}/deactivate`,
      "POST",
      { confirmed: true, reason },
      { "Idempotency-Key": key },
    );
  }
  navigation(id: string) {
    return this.request<SiteNavigation>(
      `/sites/${encodeURIComponent(id)}/navigation`,
    );
  }
  replaceNavigation(id: string, nodes: SiteNavigationNode[], etag: string) {
    return this.request<SiteNavigation>(
      `/sites/${encodeURIComponent(id)}/navigation`,
      "PUT",
      { nodes },
      { "If-Match": etag },
    );
  }
  navigationResolution(id: string) {
    return this.request<SiteNavigationResolution>(
      `/sites/${encodeURIComponent(id)}/navigation/resolution`,
    );
  }
  theme(id: string) {
    return this.request<SiteTheme>(`/sites/${encodeURIComponent(id)}/theme`);
  }
  replaceTheme(id: string, overrides: ThemeTokenOverrides, etag: string) {
    return this.request<SiteTheme>(
      `/sites/${encodeURIComponent(id)}/theme`,
      "PUT",
      { overrides },
      { "If-Match": etag },
    );
  }
  themeResolution(id: string) {
    return this.request<SiteThemeResolution>(
      `/sites/${encodeURIComponent(id)}/theme/resolution-v2`,
    );
  }
  publications(id: string) {
    return this.list<PublicationSnapshot>(
      `/sites/${encodeURIComponent(id)}/publications`,
    );
  }
  createPublication(id: string, key: string) {
    return this.request<PublicationSnapshot>(
      `/sites/${encodeURIComponent(id)}/publications`,
      "POST",
      {},
      { "Idempotency-Key": key },
    );
  }
  publication(id: string, publicationId: string) {
    return this.request<PublicationSnapshotDetail>(
      `/sites/${encodeURIComponent(id)}/publications/${encodeURIComponent(publicationId)}`,
    );
  }
  builds(site: string, publication: string) {
    return this.list<PublicationBuild>(
      `/sites/${encodeURIComponent(site)}/publications/${encodeURIComponent(publication)}/builds`,
    );
  }
  createBuild(
    site: string,
    publication: string,
    key: string,
    retryOf: string | null,
  ) {
    return this.request<PublicationBuild>(
      `/sites/${encodeURIComponent(site)}/publications/${encodeURIComponent(publication)}/builds`,
      "POST",
      { retryOf },
      { "Idempotency-Key": key },
    );
  }
  history(site: string, cursor?: string) {
    return this.request<PublicationHistory>(
      `/sites/${encodeURIComponent(site)}/history${cursor ? "?cursor=" + encodeURIComponent(cursor) : ""}`,
    );
  }
  rollbackComparison(site: string, build: string) {
    return this.request<RollbackComparison>(
      `/sites/${encodeURIComponent(site)}/builds/${encodeURIComponent(build)}/rollback`,
    );
  }
  rollback(
    site: string,
    build: string,
    comparisonToken: string,
    policyConfirmed: boolean,
    reason: string,
    key: string,
  ) {
    return this.request<PublicationRollback>(
      `/sites/${encodeURIComponent(site)}/builds/${encodeURIComponent(build)}/rollback`,
      "POST",
      { comparisonToken, confirmed: true, policyConfirmed, reason },
      { "Idempotency-Key": key },
    );
  }
  activationComparison(site: string, build: string) {
    return this.request<ActivationComparison>(
      `/sites/${encodeURIComponent(site)}/builds/${encodeURIComponent(build)}/activation`,
    );
  }
  activate(site: string, build: string, comparisonToken: string, key: string) {
    return this.request<PublicationActivation>(
      `/sites/${encodeURIComponent(site)}/builds/${encodeURIComponent(build)}/activation`,
      "POST",
      { comparisonToken, confirmed: true },
      { "Idempotency-Key": key },
    );
  }
  createActivationBuild(
    site: string,
    publication: string,
    key: string,
    retryOf: string | null,
    autoActivate: boolean,
  ) {
    return this.request<PublicationBuild>(
      `/sites/${encodeURIComponent(site)}/publications/${encodeURIComponent(publication)}/builds-with-activation`,
      "POST",
      { retryOf, autoActivate },
      { "Idempotency-Key": key },
    );
  }
  build(site: string, id: string) {
    return this.request<PublicationBuild>(
      `/sites/${encodeURIComponent(site)}/builds/${encodeURIComponent(id)}`,
    );
  }
  buildContent(site: string, id: string) {
    return this.request<PublicationBuildContent>(
      `/sites/${encodeURIComponent(site)}/builds/${encodeURIComponent(id)}/content`,
    );
  }
  createPreview(site: string, key: string) {
    return this.request<SitePreview>(
      `/sites/${encodeURIComponent(site)}/previews`,
      "POST",
      {},
      { "Idempotency-Key": key },
    );
  }
  preview(site: string, preview: string) {
    return this.request<SitePreview>(
      `/sites/${encodeURIComponent(site)}/previews/${encodeURIComponent(preview)}`,
    );
  }
  previewBuild(site: string, preview: string, key: string) {
    return this.request<PublicationBuild>(
      `/sites/${encodeURIComponent(site)}/previews/${encodeURIComponent(preview)}/builds`,
      "POST",
      {},
      { "Idempotency-Key": key },
    );
  }
  previewAsset(site: string, preview: string, asset: string) {
    return this.request<Schemas["AssetVersionContent"]>(
      `/sites/${encodeURIComponent(site)}/previews/${encodeURIComponent(preview)}/assets/${encodeURIComponent(asset)}/content`,
    );
  }
  spaces(id: string) {
    return this.list<Schemas["Space"]>(
      `/projects/${encodeURIComponent(id)}/spaces`,
    );
  }
  collections(id: string) {
    return this.list<Schemas["Collection"]>(
      `/spaces/${encodeURIComponent(id)}/collections`,
    );
  }
}

/** Saved fields only. No Publication, health or source counts are invented. */
export function overviewSites(
  sites: Site[],
  pins: SitePins,
): { site?: Site; slot: number; pinned: boolean }[] {
  const ordered = pins.siteIds.length
    ? pins.siteIds
        .map((id) => sites.find((s) => s.siteId === id))
        .filter((s): s is Site => Boolean(s))
    : [...sites]
        .sort((a, b) =>
          a.siteId < b.siteId ? -1 : a.siteId > b.siteId ? 1 : 0,
        )
        .slice(0, 3);
  return Array.from({ length: 3 }, (_, i) => ({
    site: ordered[i],
    slot: i + 1,
    pinned: pins.siteIds.length > 0,
  }));
}
