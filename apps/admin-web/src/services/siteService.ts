import type { SiteRuntime } from "./siteRuntimeService.ts";
import type { PlatformAddressPreview } from "../fixtures/services/siteServiceFixture.ts";
import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
import {
  DEFAULT_API_BASE_URL,
  createManagedCoreClient,
  managedFetch,
  requestJson,
  type ManagedCoreClient,
} from "./http.ts";

export type Schemas = components["schemas"];
export type PublicationReferenceProblem =
  Schemas["PublicationReferenceProblem"];
export type PublicationReferenceDiagnostic =
  Schemas["PublicationReferenceDiagnostic"];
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
export type ReplaceSiteTheme = Schemas["ReplaceSiteTheme"];
export type ThemePreset = Schemas["ThemePreset"];
export type ThemeTokenOverrides = Schemas["ThemeTokenOverrides"];
export type ThemeTokenSet = Schemas["ThemeTokenSet"];
export type SiteThemeResolution = Schemas["SiteThemeResolution"];
export type SiteThemeResolutionV2 = Schemas["SiteThemeResolutionV2"];
export type SiteAppearance = Schemas["SiteAppearance"];
export type SiteColorMode = Schemas["SiteColorMode"];
export type SiteHomeMode = Schemas["SiteHomeMode"];
export type SiteContentWidth = Schemas["SiteContentWidth"];
export type SiteAppearanceLink = Schemas["SiteAppearanceLink"];
export type SiteAppearanceAnnouncement = Schemas["SiteAppearanceAnnouncement"];
export type SiteAppearanceHero = Schemas["SiteAppearanceHero"];
export type SiteAppearanceFooter = Schemas["SiteAppearanceFooter"];
export type SiteAppearanceFooterColumn = Schemas["SiteAppearanceFooterColumn"];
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
};
export interface SiteService {
  readonly demo: boolean;
  createPreview(siteId: string, key: string): Promise<Tagged<SitePreview>>;
  preview(
    siteId: string,
    previewId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SitePreview>>;
  previewBuild(
    siteId: string,
    previewId: string,
    key: string,
    signal?: AbortSignal,
  ): Promise<Tagged<PublicationBuild>>;
  previewAsset(
    siteId: string,
    previewId: string,
    assetId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<Schemas["AssetVersionContent"]>>;
  load(projectId: string, signal?: AbortSignal): Promise<SiteContext>;
  get(siteId: string, signal?: AbortSignal): Promise<Tagged<Site>>;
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
  sources(siteId: string, signal?: AbortSignal): Promise<Tagged<SiteSources>>;
  replaceSources(
    siteId: string,
    sources: SiteSource[],
    etag: string,
  ): Promise<Tagged<SiteSources>>;
  resolution(
    siteId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteSourceResolution>>;
  audienceRisk(
    siteId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteAudienceRisk>>;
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
  navigation(
    siteId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteNavigation>>;
  replaceNavigation(
    siteId: string,
    nodes: SiteNavigationNode[],
    etag: string,
  ): Promise<Tagged<SiteNavigation>>;
  navigationResolution(
    siteId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteNavigationResolution>>;
  theme(siteId: string, signal?: AbortSignal): Promise<Tagged<SiteTheme>>;
  replaceTheme(
    siteId: string,
    input: ReplaceSiteTheme | ThemeTokenOverrides,
    etag: string,
  ): Promise<Tagged<SiteTheme>>;
  themeResolution(
    siteId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteThemeResolutionV2>>;
  publications(
    siteId: string,
    signal?: AbortSignal,
  ): Promise<PublicationSnapshot[]>;
  createPublication(
    siteId: string,
    key: string,
  ): Promise<Tagged<PublicationSnapshot>>;
  publication(
    siteId: string,
    publicationId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<PublicationSnapshotDetail>>;
  deletePublication(siteId: string, publicationId: string): Promise<void>;
  builds(
    siteId: string,
    publicationId: string,
    signal?: AbortSignal,
  ): Promise<PublicationBuild[]>;
  deleteBuild(siteId: string, buildId: string): Promise<void>;
  deleteRollback(siteId: string, rollbackId: string): Promise<void>;
  createBuild(
    siteId: string,
    publicationId: string,
    key: string,
    retryOf: string | null,
  ): Promise<Tagged<PublicationBuild>>;
  history(
    siteId: string,
    cursor?: string,
    signal?: AbortSignal,
  ): Promise<Tagged<PublicationHistory>>;
  rollbackComparison(
    siteId: string,
    buildId: string,
    signal?: AbortSignal,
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
    signal?: AbortSignal,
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
  build(
    siteId: string,
    buildId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<PublicationBuild>>;
  buildContent(
    siteId: string,
    buildId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<PublicationBuildContent>>;
  downloadBuildContent?(
    siteId: string,
    buildId: string,
    signal?: AbortSignal,
  ): Promise<Blob>;
  spaces(projectId: string, signal?: AbortSignal): Promise<Schemas["Space"][]>;
  spaceTree(
    spaceId: string,
    signal?: AbortSignal,
    locale?: string,
  ): Promise<Schemas["SpaceTreeResponse"]>;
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
                ? "输入无效，请核对负责人、语言及固定站点范围。"
                : `请求失败（HTTP ${status}），请重试。`;
  return Object.assign(new Error(message), { status });
}

/** 单站点写/读失败的 problem+json 语义（原 request 内联逻辑提取）。 */
function siteProblemError(status: number, body: unknown, _url: string): Error {
  const error = siteError(status);
  const problem = (body ?? {}) as Partial<
    Omit<PublicationReferenceProblem, "code">
  > & { code?: string };
  if (status === 422 && Array.isArray(problem.referenceDiagnostics))
    Object.assign(error, { referenceProblem: problem });
  if (problem.code) Object.assign(error, { code: problem.code });
  if (problem.code === "ACTIVATION_CONFLICT")
    error.message = "线上候选已变化，请重新比较后确认激活。";
  if (problem.code === "BUILD_NOT_READY")
    error.message = "构建尚未成功，不能激活此候选。";
  if (problem.code === "PREVIEW_STALE")
    error.message = "预览已过期，请重新解析并预览。";
  if (problem.code === "PUBLICATION_IN_USE")
    error.message = "当前线上正在使用此快照或构建，无法删除。";
  if (problem.code === "PUBLICATION_BUILD_IN_PROGRESS")
    error.message = "该快照或构建正在处理中，请等待构建完成后再删除。";
  if (problem.errors?.length) Object.assign(error, { issues: problem.errors });
  return error;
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
    signal?: AbortSignal,
  ): Promise<Tagged<T>> {
    const url = `${this.baseUrl.replace(/\/+$/, "")}${path}`;
    const { data, headers } = await requestJson<T>(url, {
      method,
      headers: {
        ...this.headers(),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...extra,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal,
      errorFactory: siteProblemError,
    });
    return { value: data, etag: headers.get("ETag") ?? "" };
  }
  private async list<T>(path: string, signal?: AbortSignal): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      signal?.throwIfAborted();
      const query = new URLSearchParams({ limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const page: Tagged<{ items: T[]; nextCursor: string | null }> =
        await this.request(`${path}?${query}`, "GET", undefined, {}, signal);
      items.push(...page.value.items);
      cursor = page.value.nextCursor;
    } while (cursor);
    return items;
  }
  async load(projectId: string, signal?: AbortSignal): Promise<SiteContext> {
    const path = `/projects/${encodeURIComponent(projectId)}`;
    const [project, sites, pins] = await Promise.all([
      this.request<Schemas["Project"]>(path, "GET", undefined, {}, signal),
      this.list<Site>(`${path}/sites`, signal),
      this.request<SitePins>(`${path}/site-pins`, "GET", undefined, {}, signal),
    ]);
    return { project: project.value, sites, pins };
  }
  get(id: string, signal?: AbortSignal) {
    return this.request<Site>(
      `/sites/${encodeURIComponent(id)}`,
      "GET",
      undefined,
      {},
      signal,
    );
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
  sources(id: string, signal?: AbortSignal) {
    return this.request<SiteSources>(
      `/sites/${encodeURIComponent(id)}/sources`,
      "GET",
      undefined,
      {},
      signal,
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
  resolution(id: string, signal?: AbortSignal) {
    return this.request<SiteSourceResolution>(
      `/sites/${encodeURIComponent(id)}/sources/resolution`,
      "GET",
      undefined,
      {},
      signal,
    );
  }
  audienceRisk(id: string, signal?: AbortSignal) {
    return this.request<SiteAudienceRisk>(
      `/sites/${encodeURIComponent(id)}/audience-risk`,
      "GET",
      undefined,
      {},
      signal,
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
  navigation(id: string, signal?: AbortSignal) {
    return this.request<SiteNavigation>(
      `/sites/${encodeURIComponent(id)}/navigation`,
      "GET",
      undefined,
      {},
      signal,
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
  navigationResolution(id: string, signal?: AbortSignal) {
    return this.request<SiteNavigationResolution>(
      `/sites/${encodeURIComponent(id)}/navigation/resolution`,
      "GET",
      undefined,
      {},
      signal,
    );
  }
  theme(id: string, signal?: AbortSignal) {
    return this.request<SiteTheme>(
      `/sites/${encodeURIComponent(id)}/theme`,
      "GET",
      undefined,
      {},
      signal,
    );
  }
  replaceTheme(
    id: string,
    input: ReplaceSiteTheme | ThemeTokenOverrides,
    etag: string,
  ) {
    const body: ReplaceSiteTheme =
      "presetKey" in input || "overrides" in input || "appearance" in input
        ? (input as ReplaceSiteTheme)
        : { overrides: input as ThemeTokenOverrides };
    return this.request<SiteTheme>(
      `/sites/${encodeURIComponent(id)}/theme`,
      "PUT",
      body,
      { "If-Match": etag },
    );
  }
  themeResolution(id: string, signal?: AbortSignal) {
    return this.request<SiteThemeResolutionV2>(
      `/sites/${encodeURIComponent(id)}/theme/resolution-v2`,
      "GET",
      undefined,
      {},
      signal,
    );
  }
  publications(id: string, signal?: AbortSignal) {
    return this.list<PublicationSnapshot>(
      `/sites/${encodeURIComponent(id)}/publications`,
      signal,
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
  publication(id: string, publicationId: string, signal?: AbortSignal) {
    return this.request<PublicationSnapshotDetail>(
      `/sites/${encodeURIComponent(id)}/publications/${encodeURIComponent(publicationId)}`,
      "GET",
      undefined,
      {},
      signal,
    );
  }
  async deletePublication(id: string, publicationId: string) {
    await this.request<void>(
      `/sites/${encodeURIComponent(id)}/publications/${encodeURIComponent(publicationId)}`,
      "DELETE",
    );
  }
  builds(site: string, publication: string, signal?: AbortSignal) {
    return this.list<PublicationBuild>(
      `/sites/${encodeURIComponent(site)}/publications/${encodeURIComponent(publication)}/builds`,
      signal,
    );
  }
  async deleteBuild(site: string, buildId: string) {
    await this.request<void>(
      `/sites/${encodeURIComponent(site)}/builds/${encodeURIComponent(buildId)}`,
      "DELETE",
    );
  }
  async deleteRollback(site: string, rollbackId: string) {
    await this.request<void>(
      `/sites/${encodeURIComponent(site)}/rollbacks/${encodeURIComponent(rollbackId)}`,
      "DELETE",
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
  history(site: string, cursor?: string, signal?: AbortSignal) {
    return this.request<PublicationHistory>(
      `/sites/${encodeURIComponent(site)}/history${cursor ? "?cursor=" + encodeURIComponent(cursor) : ""}`,
      "GET",
      undefined,
      {},
      signal,
    );
  }
  rollbackComparison(site: string, build: string, signal?: AbortSignal) {
    return this.request<RollbackComparison>(
      `/sites/${encodeURIComponent(site)}/builds/${encodeURIComponent(build)}/rollback`,
      "GET",
      undefined,
      {},
      signal,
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
  activationComparison(site: string, build: string, signal?: AbortSignal) {
    return this.request<ActivationComparison>(
      `/sites/${encodeURIComponent(site)}/builds/${encodeURIComponent(build)}/activation`,
      "GET",
      undefined,
      {},
      signal,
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
  build(site: string, id: string, signal?: AbortSignal) {
    return this.request<PublicationBuild>(
      `/sites/${encodeURIComponent(site)}/builds/${encodeURIComponent(id)}`,
      "GET",
      undefined,
      {},
      signal,
    );
  }
  buildContent(site: string, id: string, signal?: AbortSignal) {
    return this.request<PublicationBuildContent>(
      `/sites/${encodeURIComponent(site)}/builds/${encodeURIComponent(id)}/content`,
      "GET",
      undefined,
      {},
      signal,
    );
  }
  async downloadBuildContent(
    site: string,
    id: string,
    signal?: AbortSignal,
  ): Promise<Blob> {
    const url = `${this.baseUrl.replace(/\/+$/, "")}/sites/${encodeURIComponent(site)}/builds/${encodeURIComponent(id)}/content?download=1`;
    const response = await managedFetch(
      url,
      {
        method: "GET",
        headers: {
          ...this.headers(),
          Accept:
            "application/zip, application/octet-stream, application/json, application/problem+json",
        },
        cache: "no-store",
        signal,
      },
      { timeoutMs: 0 },
    );
    if (!response.ok) {
      const problemBody = await response.json().catch(() => null);
      throw siteProblemError(response.status, problemBody, url);
    }
    const contentType =
      response.headers
        .get("Content-Type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase() ?? "";
    if (contentType === "application/json" || contentType.endsWith("+json")) {
      const payload = (await response.json()) as PublicationBuildContent;
      const decoded = atob(payload.contentBase64);
      const bytes = new Uint8Array(decoded.length);
      for (let i = 0; i < decoded.length; i += 1) {
        bytes[i] = decoded.charCodeAt(i);
      }
      return new Blob([bytes], {
        type: payload.mediaType || "application/zip",
      });
    }
    return response.blob();
  }
  createPreview(site: string, key: string) {
    return this.request<SitePreview>(
      `/sites/${encodeURIComponent(site)}/previews`,
      "POST",
      {},
      { "Idempotency-Key": key },
    );
  }
  preview(site: string, preview: string, signal?: AbortSignal) {
    return this.request<SitePreview>(
      `/sites/${encodeURIComponent(site)}/previews/${encodeURIComponent(preview)}`,
      "GET",
      undefined,
      {},
      signal,
    );
  }
  previewBuild(
    site: string,
    preview: string,
    key: string,
    signal?: AbortSignal,
  ) {
    return this.request<PublicationBuild>(
      `/sites/${encodeURIComponent(site)}/previews/${encodeURIComponent(preview)}/builds`,
      "POST",
      {},
      { "Idempotency-Key": key },
      signal,
    );
  }
  previewAsset(
    site: string,
    preview: string,
    asset: string,
    signal?: AbortSignal,
  ) {
    return this.request<Schemas["AssetVersionContent"]>(
      `/sites/${encodeURIComponent(site)}/previews/${encodeURIComponent(preview)}/assets/${encodeURIComponent(asset)}/content`,
      "GET",
      undefined,
      {},
      signal,
    );
  }
  spaces(id: string, signal?: AbortSignal) {
    return this.list<Schemas["Space"]>(
      `/projects/${encodeURIComponent(id)}/spaces`,
      signal,
    );
  }
  async spaceTree(id: string, signal?: AbortSignal, locale?: string) {
    const query = locale ? `?locale=${encodeURIComponent(locale)}` : "";
    const res = await this.request<Schemas["SpaceTreeResponse"]>(
      `/spaces/${encodeURIComponent(id)}/tree${query}`,
      "GET",
      undefined,
      {},
      signal,
    );
    return res.value;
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

/* ------------------------------------------------------------------------- */
/* Site entrypoints and readable slug (P3-T024 / ADR-053)                     */
/* ------------------------------------------------------------------------- */

export type SiteEntrypoint = Schemas["SiteEntrypoint"];
export type SiteEntrypointList = Schemas["SiteEntrypointList"];
export type CreateSiteEntrypoint = Schemas["CreateSiteEntrypoint"];
export type UpdateSiteSlug = Schemas["UpdateSiteSlug"];
export type SiteEntrypointKind = Schemas["SiteEntrypointKind"];
export type SiteEntrypointScheme = Schemas["SiteEntrypointScheme"];
export type SiteEntrypointState = Schemas["SiteEntrypointState"];

export type EntrypointProblem = Schemas["Problem"] &
  Partial<Pick<Schemas["InvalidProblem"], "errors">>;

export class SiteEntrypointError extends Error {
  readonly status: number;
  readonly problem: EntrypointProblem | undefined;

  constructor(status: number, problem: EntrypointProblem | undefined) {
    super(`Site entrypoint request failed (${status})`);
    this.name = "SiteEntrypointError";
    this.status = status;
    this.problem = problem;
  }

  get code(): string | undefined {
    return this.problem?.code;
  }
}

export interface SiteEntrypointService {
  readonly demo: boolean;
  list(siteId: string, signal?: AbortSignal): Promise<SiteEntrypointList>;
  create(
    siteId: string,
    input: CreateSiteEntrypoint,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteEntrypoint>>;
  verify(
    siteId: string,
    entrypointId: string,
    mode: Schemas["VerifySiteEntrypoint"]["mode"],
    signal?: AbortSignal,
  ): Promise<SiteEntrypoint>;
  setPrimary(
    siteId: string,
    entrypointId: string,
    signal?: AbortSignal,
  ): Promise<SiteEntrypoint>;
  revoke(
    siteId: string,
    entrypointId: string,
    signal?: AbortSignal,
  ): Promise<SiteEntrypoint>;
  restore(
    siteId: string,
    entrypointId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteEntrypoint>>;
  release(
    siteId: string,
    entrypointId: string,
    confirmTarget: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteEntrypoint>>;
  updateSlug(
    siteId: string,
    slug: string,
    etag: string,
    signal?: AbortSignal,
  ): Promise<Tagged<Site>>;
  /**
   * P3-T030/P3-T031: `PUT /sites/{siteId}/default-runtime` rebinds the single
   * derived `managed_default` row in place (or creates the first binding) and
   * returns the updated Site with a fresh strong ETag.
   */
  setDefaultRuntime(
    siteId: string,
    runtimeId: string,
    etag: string,
    signal?: AbortSignal,
  ): Promise<Tagged<Site>>;
}

type CoreClient = ManagedCoreClient;

const ENTRYPOINT_COLLECTION_ROUTE = "/sites/{siteId}/entrypoints";
const ENTRYPOINT_VERIFY_ROUTE =
  "/sites/{siteId}/entrypoints/{entrypointId}/verify";
const ENTRYPOINT_PRIMARY_ROUTE =
  "/sites/{siteId}/entrypoints/{entrypointId}/set-primary";
const ENTRYPOINT_REVOKE_ROUTE =
  "/sites/{siteId}/entrypoints/{entrypointId}/revoke";
const ENTRYPOINT_RESTORE_ROUTE =
  "/sites/{siteId}/entrypoints/{entrypointId}/restore";
const ENTRYPOINT_RELEASE_ROUTE =
  "/sites/{siteId}/entrypoints/{entrypointId}/release";
const SITE_SLUG_ROUTE = "/sites/{siteId}/slug";
const SITE_DEFAULT_RUNTIME_ROUTE = "/sites/{siteId}/default-runtime";

function entrypointProblem(error: unknown): EntrypointProblem | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = error as { code?: unknown };
  return typeof candidate.code === "string"
    ? (error as EntrypointProblem)
    : undefined;
}

/** One strong ETag: no weak tag, wildcard or ETag list. */
export function siteStrongETag(value: string | null): value is string {
  return Boolean(value && /^"[^"]*"$/.test(value));
}

function entrypointKey(): string {
  return randomId();
}

/** Real Core path for the OpenAPI 0.72.0 entrypoint/slug operations. */
export class HttpSiteEntrypointService implements SiteEntrypointService {
  readonly demo = false;
  private readonly client: CoreClient;

  constructor(baseUrl = DEFAULT_API_BASE_URL) {
    this.client = createManagedCoreClient({ baseUrl });
  }

  async list(
    siteId: string,
    signal?: AbortSignal,
  ): Promise<SiteEntrypointList> {
    const { data, error, response } = await this.client.GET(
      ENTRYPOINT_COLLECTION_ROUTE,
      { params: { path: { siteId } }, signal },
    );
    if (!response.ok)
      throw new SiteEntrypointError(response.status, entrypointProblem(error));
    if (!data || data.siteId !== siteId || !Array.isArray(data.items))
      throw new Error("Invalid SiteEntrypoint list response");
    return data;
  }

  async create(
    siteId: string,
    input: CreateSiteEntrypoint,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteEntrypoint>> {
    const { data, error, response } = await this.client.POST(
      ENTRYPOINT_COLLECTION_ROUTE,
      {
        params: {
          path: { siteId },
          header: { "Idempotency-Key": entrypointKey() },
        },
        body: input,
        signal,
      },
    );
    if (!response.ok)
      throw new SiteEntrypointError(response.status, entrypointProblem(error));
    const etag = response.headers.get("ETag");
    if (!data || data.siteId !== siteId || !siteStrongETag(etag))
      throw new Error("Invalid SiteEntrypoint create response");
    return { value: data, etag };
  }

  async verify(
    siteId: string,
    entrypointId: string,
    mode: Schemas["VerifySiteEntrypoint"]["mode"],
    signal?: AbortSignal,
  ): Promise<SiteEntrypoint> {
    const { data, error, response } = await this.client.POST(
      ENTRYPOINT_VERIFY_ROUTE,
      {
        params: { path: { siteId, entrypointId } },
        body: { mode },
        signal,
      },
    );
    if (!response.ok)
      throw new SiteEntrypointError(response.status, entrypointProblem(error));
    if (!data || data.siteId !== siteId || data.entrypointId !== entrypointId)
      throw new Error("Invalid SiteEntrypoint verify response");
    return data;
  }

  async setPrimary(
    siteId: string,
    entrypointId: string,
    signal?: AbortSignal,
  ): Promise<SiteEntrypoint> {
    const { data, error, response } = await this.client.POST(
      ENTRYPOINT_PRIMARY_ROUTE,
      { params: { path: { siteId, entrypointId } }, signal },
    );
    if (!response.ok)
      throw new SiteEntrypointError(response.status, entrypointProblem(error));
    if (!data || data.siteId !== siteId || data.entrypointId !== entrypointId)
      throw new Error("Invalid SiteEntrypoint primary response");
    return data;
  }

  async revoke(
    siteId: string,
    entrypointId: string,
    signal?: AbortSignal,
  ): Promise<SiteEntrypoint> {
    const { data, error, response } = await this.client.POST(
      ENTRYPOINT_REVOKE_ROUTE,
      {
        params: { path: { siteId, entrypointId } },
        body: { confirmed: true },
        signal,
      },
    );
    if (!response.ok)
      throw new SiteEntrypointError(response.status, entrypointProblem(error));
    if (!data || data.siteId !== siteId || data.entrypointId !== entrypointId)
      throw new Error("Invalid SiteEntrypoint revoke response");
    return data;
  }

  async restore(
    siteId: string,
    entrypointId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteEntrypoint>> {
    const { data, error, response } = await this.client.POST(
      ENTRYPOINT_RESTORE_ROUTE,
      {
        params: { path: { siteId, entrypointId } },
        body: {},
        signal,
      },
    );
    if (!response.ok)
      throw new SiteEntrypointError(response.status, entrypointProblem(error));
    const etag = response.headers.get("ETag");
    if (
      !data ||
      data.siteId !== siteId ||
      data.entrypointId !== entrypointId ||
      !siteStrongETag(etag)
    )
      throw new Error("Invalid SiteEntrypoint restore response");
    return { value: data, etag };
  }

  async release(
    siteId: string,
    entrypointId: string,
    confirmTarget: string,
    signal?: AbortSignal,
  ): Promise<Tagged<SiteEntrypoint>> {
    const { data, error, response } = await this.client.POST(
      ENTRYPOINT_RELEASE_ROUTE,
      {
        params: { path: { siteId, entrypointId } },
        body: { confirmed: true, confirmTarget },
        signal,
      },
    );
    if (!response.ok)
      throw new SiteEntrypointError(response.status, entrypointProblem(error));
    const etag = response.headers.get("ETag");
    if (
      !data ||
      data.siteId !== siteId ||
      data.entrypointId !== entrypointId ||
      data.state !== "released" ||
      !siteStrongETag(etag)
    )
      throw new Error("Invalid SiteEntrypoint release response");
    return { value: data, etag };
  }

  async updateSlug(
    siteId: string,
    slug: string,
    etag: string,
    signal?: AbortSignal,
  ): Promise<Tagged<Site>> {
    const { data, error, response } = await this.client.PATCH(SITE_SLUG_ROUTE, {
      params: { path: { siteId }, header: { "If-Match": etag } },
      // 0.75.0: the platform address always follows the slug in place; the
      // retired `syncDefaultEntrypoint` field is omitted rather than sent.
      body: { slug },
      signal,
    });
    if (!response.ok)
      throw new SiteEntrypointError(response.status, entrypointProblem(error));
    const nextEtag = response.headers.get("ETag");
    if (!data || data.siteId !== siteId || !siteStrongETag(nextEtag))
      throw new Error("Invalid site slug response");
    return { value: data, etag: nextEtag };
  }

  async setDefaultRuntime(
    siteId: string,
    runtimeId: string,
    etag: string,
    signal?: AbortSignal,
  ): Promise<Tagged<Site>> {
    const { data, error, response } = await this.client.PUT(
      SITE_DEFAULT_RUNTIME_ROUTE,
      {
        params: { path: { siteId }, header: { "If-Match": etag } },
        body: { runtimeId },
        signal,
      },
    );
    if (!response.ok)
      throw new SiteEntrypointError(response.status, entrypointProblem(error));
    const nextEtag = response.headers.get("ETag");
    if (!data || data.siteId !== siteId || !siteStrongETag(nextEtag))
      throw new Error("Invalid site default runtime response");
    return { value: data, etag: nextEtag };
  }
}

/**
 * The single address every open/share touchpoint may use: the explicit primary
 * entrypoint wins, otherwise the derived platform address
 * (`primaryEntrypoint ?? defaultEntrypoint`). Never the SEO canonicalUrl.
 */
export function siteEntryAddress(
  site: Pick<Site, "primaryEntrypoint" | "defaultEntrypoint">,
): string {
  const primary = site.primaryEntrypoint?.url?.trim() ?? "";
  if (primary) return primary;
  return site.defaultEntrypoint?.url?.trim() ?? "";
}

export interface EntrypointDraft {
  kind: SiteEntrypointKind;
  runtimeId: string;
  scheme: SiteEntrypointScheme;
  host: string;
  basePath: string;
  setAsPrimary: boolean;
}

export type EntrypointDraftField = keyof EntrypointDraft;
export type EntrypointDraftErrors = Partial<
  Record<EntrypointDraftField, string>
>;

export function createEntrypointBody(
  draft: EntrypointDraft,
): CreateSiteEntrypoint {
  const body: CreateSiteEntrypoint = {
    kind: draft.kind,
    setAsPrimary: draft.setAsPrimary,
  };
  if (draft.runtimeId.trim()) body.runtimeId = draft.runtimeId.trim();
  if (draft.kind !== "managed_default") {
    body.scheme = draft.scheme;
    body.host = draft.host.trim();
    body.basePath = draft.basePath.trim();
  }
  return body;
}

export function describeSiteEntrypointProblem(
  status: number,
  code?: string,
  pointer?: string,
): string {
  switch (code) {
    case "ENTRYPOINT_CONFLICT":
      return "该地址已被其他入口占用（含跨组织共享同一渲染器 host 的同名 slug）；请换一个 slug，或为本站点切换到其他运行时后重试。";
    case "ENTRYPOINT_MANAGED_DERIVED":
      return "平台默认入口由站点 slug 与运行时派生，没有撤销、还原、彻底删除或验证生命周期；修改 slug 或切换运行时即可原地迁移地址。";
    case "ENTRYPOINT_REVOKED":
      return "该入口已撤销，不能再验证或设为主入口。";
    case "ENTRYPOINT_NOT_REVOKED":
      return "只有已撤销的入口可以彻底删除；请先撤销该入口。";
    case "ENTRYPOINT_RELEASED":
      return "该入口已彻底删除（已释放）：地址可被其他站点登记，入口本身不可还原、撤销或验证。";
    case "ENTRYPOINT_NOT_VERIFIED":
      return "只有已验证的入口可以设为主入口，请先完成验证。";
    case "SITE_SLUG_EXISTS":
      return "同一组织内已有站点使用该 slug，请更换后重试。";
    case "ARCHIVED":
      return "项目已归档：入口与 slug 写入已冻结。";
    case "IDEMPOTENCY_KEY_REUSED":
      return "创建请求的幂等键已被其他请求使用，请重新提交。";
    case "IDEMPOTENCY_IN_PROGRESS":
      return "相同创建请求仍在处理中，请稍后刷新。";
    case "FORBIDDEN":
      return "只有项目管理员或当前站点负责人可以修改 slug 与访问入口（403）。";
    case "UNAUTHENTICATED":
      return "登录已失效，请重新登录（401）。";
    case "NOT_FOUND":
      return "站点或入口不存在或不可见（同形 404）。";
    case "VALIDATION_FAILED":
      if (pointer === "/slug")
        return "slug 只能是 1～64 个小写字母/数字/连字符段。";
      if (pointer === "/host")
        return "域名或主机地址不合法；不要包含协议、凭据或路径。";
      if (pointer === "/basePath")
        return "挂载路径不合法，请使用 /segment 形式。";
      if (pointer === "/scheme") return "协议只能是 http 或 https。";
      if (pointer === "/runtimeId") return "所选运行时无效或不可用。";
      if (pointer === "/kind") return "入口类型无效。";
      if (pointer === "/confirmTarget")
        return "确认地址与登记的 host + 挂载路径不一致，请精确输入。";
      if (pointer === "/confirmed") return "请先勾选或确认删除操作。";
      return "输入校验失败，请检查各字段。";
    default:
      break;
  }
  switch (status) {
    case 401:
      return "登录已失效，请重新登录。";
    case 403:
      return "当前账号没有此操作权限。";
    case 404:
      return "站点或入口不可用。";
    case 409:
      return "入口状态冲突，未执行任何修改。请刷新列表后重试。";
    case 412:
      return "站点版本已变化。本地输入已保留，请核对最新版本后再重载或重新保存。";
    case 422:
      return "服务器未接受这些输入，请检查标出的字段。";
    case 428:
      return "缺少站点版本前置条件，无法安全提交。";
    default:
      return `请求失败（HTTP ${status}）。`;
  }
}

export function entrypointFieldErrorsFromProblem(
  problem: EntrypointProblem | undefined,
): EntrypointDraftErrors {
  const fields: EntrypointDraftErrors = {};
  for (const issue of problem?.errors ?? []) {
    const pointer = issue?.pointer ?? "";
    const message = describeSiteEntrypointProblem(422, problem?.code, pointer);
    if (pointer === "/host") fields.host = message;
    else if (pointer === "/basePath") fields.basePath = message;
    else if (pointer === "/scheme") fields.scheme = message;
    else if (pointer === "/runtimeId") fields.runtimeId = message;
    else if (pointer === "/kind") fields.kind = message;
  }
  return fields;
}

export function entrypointLabel(kind: SiteEntrypointKind): string {
  return kind === "managed_default"
    ? "默认托管入口"
    : kind === "external"
      ? "外部静态地址"
      : "自定义域名";
}

export function entrypointStateLabel(item: SiteEntrypoint): string {
  if (item.state === "released") return "已释放";
  if (item.state === "revoked") return "已撤销";
  if (item.verified) return item.isPrimary ? "已验证 · 主入口" : "已验证";
  return "待验证";
}

/* ------------------------------------------------------------------------- */
/* Live-site descriptor shared by every 「访问真实站点」 touchpoint            */
/* ------------------------------------------------------------------------- */

export type LiveSiteState =
  "ready" | "unactivated" | "deactivated" | "missing_entrypoint" | "not_ready";

export interface LiveSiteDescriptor {
  state: LiveSiteState;
  /** Authoritative primary or derived platform URL — never canonicalUrl. */
  url: string | null;
  disabled: boolean;
  /** `entrypoints` renders a navigation action instead of a dead link. */
  action: "open" | "entrypoints" | "none";
  hint: string;
}

export function liveSiteDescriptor(
  site: Pick<
    Site,
    | "servingState"
    | "currentPublicationId"
    | "primaryEntrypoint"
    | "defaultEntrypoint"
    | "servingReady"
  >,
): LiveSiteDescriptor {
  if (site.servingState === "deactivated")
    return {
      state: "deactivated",
      url: null,
      disabled: true,
      action: "none",
      hint: "线上访问服务已停用，无法打开站点。",
    };
  if (!site.currentPublicationId)
    return {
      state: "unactivated",
      url: null,
      disabled: true,
      action: "none",
      hint: "尚无线上版本，请先在「发布」页签激活快照。",
    };
  const explicitPrimary = site.primaryEntrypoint?.url?.trim() ?? "";
  const url = siteEntryAddress(site);
  if (!url)
    return {
      state: "missing_entrypoint",
      url: null,
      disabled: true,
      action: "entrypoints",
      hint: "站点尚无显式主入口，也没有可用的平台默认地址；请前往「域名与入口」页签绑定运行时。",
    };
  // `servingReady` is computed from the explicit primary only. When the
  // primary was revoked and this URL is the derived platform address, the
  // managed row still serves (active + verified), so the fallback stays open
  // instead of presenting a false "not ready" state.
  if (site.servingReady === false && explicitPrimary)
    return {
      state: "not_ready",
      url,
      disabled: true,
      action: "none",
      hint: "站点运行入口尚未就绪；请检查激活状态、主入口与渲染运行时。",
    };
  return {
    state: "ready",
    url,
    disabled: false,
    action: "open",
    hint: url,
  };
}

/* ------------------------------------------------------------------------- */
/* External static export guidance                                            */
/* ------------------------------------------------------------------------- */

export function externalStaticEntrypoint(
  items: readonly SiteEntrypoint[],
): SiteEntrypoint | null {
  return (
    items.find(
      (item) =>
        item.state === "active" && item.runtimeKind === "external_static",
    ) ?? null
  );
}

export function exportBuildCommand(siteId: string): string {
  return `DOCFABRIC_SITE_ID=${siteId} DOCFABRIC_CORE_URL=<Core API 基址> DOCFABRIC_RENDERER_MODE=export pnpm --dir apps/site-renderer build`;
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type {
  FixtureSiteEntrypointService,
  PlatformAddressPreview,
  SiteEntrypointSummary,
  FixtureSiteEntrypointOptions,
} from "../fixtures/services/siteServiceFixture.ts";

// P8-T021: shared helper used by both the HTTP implementation and the demo
// fixture; exported so the dynamic fixture module can import it.
export function derivePlatformAddress(
  runtime: Pick<SiteRuntime, "publicBaseUrl" | "routingMode">,
  slug: string,
): PlatformAddressPreview | null {
  const trimmed = slug.trim();
  if (!trimmed || !SITE_SLUG_PATTERN.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(runtime.publicBaseUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const scheme: SiteEntrypointScheme =
    parsed.protocol === "https:" ? "https" : "http";
  const runtimePath = parsed.pathname.replace(/\/+$/, "");
  if (runtime.routingMode === "subdomain") {
    const host = `${trimmed}.${parsed.host}`;
    return { scheme, host, basePath: "", url: `${scheme}://${host}` };
  }
  const basePath = `${runtimePath}/s/${trimmed}`;
  return {
    scheme,
    host: parsed.host,
    basePath,
    url: `${scheme}://${parsed.host}${basePath}`,
  };
}

// P8-T021: shared helper used by both the HTTP implementation and the demo
// fixture; exported so the dynamic fixture module can import it.
export const SITE_SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// P8-T021: shared helper used by both the HTTP implementation and the demo
// fixture; exported so the dynamic fixture module can import it.
export function siteSlugError(raw: string): string | null {
  const slug = raw.trim();
  if (!slug) return "请输入站点 slug。";
  if ([...slug].length > 64) return "slug 最多 64 个字符。";
  if (!SITE_SLUG_PATTERN.test(slug))
    return "slug 只能包含小写字母、数字和连字符，且不能以连字符开头或结尾。";
  return null;
}

export function entrypointDraftErrors(
  draft: EntrypointDraft,
): EntrypointDraftErrors {
  const errors: EntrypointDraftErrors = {};
  if (draft.kind === "managed_default") {
    if (!draft.runtimeId.trim())
      errors.runtimeId = "请选择要挂载的托管运行时。";
    return errors;
  }
  const host = draft.host.trim();
  if (!host) errors.host = "请输入域名或主机地址（不含协议与路径）。";
  else if (host.length > 255 || !ENTRYPOINT_HOST_PATTERN.test(host))
    errors.host =
      "主机地址只能包含小写字母、数字、点和连字符，可带端口；不要输入协议或路径。";
  const basePath = draft.basePath.trim();
  if (basePath && !ENTRYPOINT_BASE_PATH_PATTERN.test(basePath))
    errors.basePath = "挂载路径只能是 /segment 形式，不能以斜杠结尾。";
  return errors;
}

export const ENTRYPOINT_BASE_PATH_PATTERN = /^(|(?:\/[A-Za-z0-9._~-]+)+)$/;

export const ENTRYPOINT_HOST_PATTERN =
  /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/;

export function entrypointDraftFrom(
  input: Partial<EntrypointDraft> = {},
): EntrypointDraft {
  return { ...EMPTY_ENTRYPOINT_DRAFT, ...input };
}

export const EMPTY_ENTRYPOINT_DRAFT: EntrypointDraft = {
  kind: "custom_domain",
  runtimeId: "",
  scheme: "https",
  host: "",
  basePath: "",
  setAsPrimary: false,
};

export function sortSiteEntrypoints(
  items: readonly SiteEntrypoint[],
): SiteEntrypoint[] {
  const stateRank = (state: SiteEntrypoint["state"]) =>
    state === "revoked" ? 1 : state === "released" ? 2 : 0;
  return [...items].sort((a, b) => {
    const aRank = stateRank(a.state);
    const bRank = stateRank(b.state);
    if (aRank !== bRank) return aRank - bRank;
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    if (a.priority !== b.priority) return b.priority - a.priority;
    return a.createdAt.localeCompare(b.createdAt);
  });
}
