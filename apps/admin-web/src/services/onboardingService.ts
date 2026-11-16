/**
 * First-use onboarding derivation (P3-T013, prototype 6ad8222f local corrected
 * version).
 *
 * 冻结口径：十步状态全部从既有 OpenAPI 0.23.0 契约读取推导——项目/空间/文档/
 * 素材/审核来自列表数据，站点配置（来源/导航/主题/预览/发布）来自目标站点读取，
 * 不新增契约操作、不写死状态、不发明平行状态源。暂停与跳过是浏览器本地 UI 偏好
 * （非业务状态）：跳过不代表该步骤已完成，完成计数只按真实推导的 done。
 */

import type { components } from "@docfabric/core-client";
import type { Site } from "./siteService.ts";
import { apiFetch } from "./http.ts";

type Schemas = components["schemas"];
export type CoreProject = Schemas["Project"];
export type CoreSpace = Schemas["Space"];
export type CoreDocument = Schemas["Document"];
export type CoreAsset = Schemas["Asset"];
export type KDoc = Schemas["KDoc"];
/** P3-T019：草稿正文可以是 KDoc V1 或跨站点 V2；推导只做结构无关的块扫描。 */
export type EditorialKDoc = Schemas["EditorialKDoc"];
export type PublicationSnapshot = Schemas["PublicationSnapshot"];
export type SiteTheme = Schemas["SiteTheme"];
export type SiteSources = Schemas["SiteSources"];
export type SiteNavigation = Schemas["SiteNavigation"];
export type SitePreviewSummary = Schemas["SitePreviewSummary"];

/** 原型「首次发布任务」固定步骤 id（顺序即展示顺序）。 */
export type OnboardingStepId =
  | "project"
  | "space"
  | "document"
  | "asset-content"
  | "review"
  | "site"
  | "sources-navigation"
  | "theme"
  | "preview"
  | "activate";

export const ONBOARDING_STEP_IDS: OnboardingStepId[] = [
  "project",
  "space",
  "document",
  "asset-content",
  "review",
  "site",
  "sources-navigation",
  "theme",
  "preview",
  "activate",
];

const STEP_LABELS: Record<OnboardingStepId, string> = {
  project: "创建项目",
  space: "创建知识空间",
  document: "创建第一篇文档",
  "asset-content": "编写内容并插入素材",
  review: "提交审核并批准修订",
  site: "创建发布站点",
  "sources-navigation": "配置内容来源与导航",
  theme: "设置站点主题",
  preview: "预览并校验内容",
  activate: "构建 Publication 并显式激活",
};

export type OnboardingStepStatus =
  | "done"
  | "partial"
  | "pending"
  | "skipped"
  | "unverifiable";

export interface OnboardingStep {
  id: OnboardingStepId;
  label: string;
  status: OnboardingStepStatus;
  /** 由真实资源推导的摘要；unverifiable 时说明原因，不伪造结论。 */
  detail: string;
  /** 站点步骤显示被核验的目标站点名。 */
  siteName?: string;
  /** 停用站点如实呈现（ADR-029：单向命令，无恢复入口）。 */
  servingState?: "serving" | "deactivated";
}

/**
 * 步骤 4 的草稿扫描窗口：按列表顺序最多前 N 篇、命中即停；
 * detail 必须如实标注核验范围（存在未扫描文档时不得宣称为全量结论）。
 */
export const DRAFT_SCAN_WINDOW = 10;

/** 项目级列表聚合（复用总览聚合，避免重复列表读取）。 */
export interface OnboardingBase {
  project: CoreProject;
  spaces: CoreSpace[];
  documents: CoreDocument[];
  assets: CoreAsset[];
  sites: Site[];
}

/** 步骤 4 的草稿扫描结果。 */
export interface DraftScanResult {
  /** 是否已找到素材引用（命中即停）。 */
  found: boolean;
  /** 实际尝试读取的草稿数（含无权读取）。 */
  scanned: number;
  /** 无权读取（403）或掩码（404）的文档数。 */
  unverifiable: number;
  /** 扫描窗口内可尝试的文档数（受 DRAFT_SCAN_WINDOW 限制）。 */
  window: number;
}

/** 目标站点的配置信号；null = 该读取无法核验（如 403）。 */
export interface SiteSignals {
  sourceCount: number | null;
  navigationNodeCount: number | null;
  /** 8 令牌覆写中非 null 的个数。 */
  themeOverrideTokens: number | null;
  /** [] = 从未预览；null = 读取无法核验（如 403）。 */
  preview: SitePreviewSummary[] | null;
  publications: PublicationSnapshot[] | null;
  /** 最新快照的构建终态集合（无快照时为 null）。 */
  latestBuildStates: string[] | null;
}

/** 跳过/暂停的本地 UI 偏好存取（按项目隔离，业务状态不入存储）。 */
export interface OnboardingPreferences {
  skipped(): OnboardingStepId[];
  skip(step: OnboardingStepId): void;
  unskip(step: OnboardingStepId): void;
  paused(): boolean;
  pause(): void;
  resume(): void;
}

export function localStoragePreferences(
  projectId: string,
  storage: Storage = globalThis.localStorage,
): OnboardingPreferences {
  const skipKey = `docfabric-onboarding-skip-${projectId}`;
  const pauseKey = `docfabric-onboarding-paused-${projectId}`;
  const readSkipped = (): OnboardingStepId[] => {
    try {
      const raw = storage.getItem(skipKey);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((id): id is OnboardingStepId =>
        ONBOARDING_STEP_IDS.includes(id as OnboardingStepId),
      );
    } catch {
      return [];
    }
  };
  const writeSkipped = (ids: OnboardingStepId[]) => {
    if (ids.length === 0) storage.removeItem(skipKey);
    else storage.setItem(skipKey, JSON.stringify(ids));
  };
  return {
    skipped: readSkipped,
    skip: (step) => {
      const next = readSkipped();
      if (!next.includes(step)) writeSkipped([...next, step]);
    },
    unskip: (step) => writeSkipped(readSkipped().filter((id) => id !== step)),
    paused: () => storage.getItem(pauseKey) === "1",
    pause: () => storage.setItem(pauseKey, "1"),
    resume: () => storage.removeItem(pauseKey),
  };
}

// --------------------------------------------------------------------------
// 纯推导：KDoc 草稿是否引用素材（image/attachment 块，递归嵌套块）
// --------------------------------------------------------------------------

function blocksHaveAssetReference(content: readonly unknown[]): boolean {
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const node = block as {
      type?: string;
      attrs?: { assetId?: unknown };
      content?: unknown[];
    };
    if (
      (node.type === "image" || node.type === "attachment") &&
      typeof node.attrs?.assetId === "string" &&
      node.attrs.assetId !== ""
    )
      return true;
    if (Array.isArray(node.content) && blocksHaveAssetReference(node.content))
      return true;
  }
  return false;
}

export function draftBodyHasAssetReference(
  body: EditorialKDoc | null | undefined,
): boolean {
  if (!body || body.type !== "document" || !Array.isArray(body.content))
    return false;
  return blocksHaveAssetReference(body.content);
}

// --------------------------------------------------------------------------
// 纯推导：十步状态
// --------------------------------------------------------------------------

/** 目标站点 = 列表首行（Core 列表为稳定 C 序）；步骤 detail 显式给出站点名。 */
export function pickTargetSite(sites: Site[]): Site | null {
  return sites.length > 0 ? sites[0] : null;
}

function deactivatedNote(servingState: "serving" | "deactivated"): string {
  return servingState === "deactivated"
    ? "；站点已停用，公开访问不可用（停用为单向操作，无恢复入口）"
    : "";
}

/** 步骤 7–9：来源/导航、主题、预览（读取无法核验时如实呈现）。 */
export function siteConfigSteps(
  target: Site,
  signals: SiteSignals,
): OnboardingStep[] {
  const siteName = target.draft.name;
  const servingState = target.servingState;
  const note = deactivatedNote(servingState);
  const steps: OnboardingStep[] = [];

  if (signals.sourceCount === null || signals.navigationNodeCount === null) {
    steps.push({
      id: "sources-navigation",
      label: STEP_LABELS["sources-navigation"],
      status: "unverifiable",
      detail: `当前账号无权读取「${siteName}」的来源或导航配置，无法核验。`,
      siteName,
      servingState,
    });
  } else {
    const both = signals.sourceCount > 0 && signals.navigationNodeCount > 0;
    const any = signals.sourceCount > 0 || signals.navigationNodeCount > 0;
    steps.push({
      id: "sources-navigation",
      label: STEP_LABELS["sources-navigation"],
      status: both ? "done" : any ? "partial" : "pending",
      detail: both
        ? `「${siteName}」已配置 ${signals.sourceCount} 条内容来源与 ${signals.navigationNodeCount} 个导航根节点${note}。`
        : any
          ? `「${siteName}」已配置 ${signals.sourceCount} 条内容来源、${signals.navigationNodeCount} 个导航根节点；两者需各至少 1 条${note}。`
          : `「${siteName}」尚未配置内容来源或导航${note}。`,
      siteName,
      servingState,
    });
  }

  if (signals.themeOverrideTokens === null) {
    steps.push({
      id: "theme",
      label: STEP_LABELS["theme"],
      status: "unverifiable",
      detail: `当前账号无权读取「${siteName}」的主题配置，无法核验。`,
      siteName,
      servingState,
    });
  } else {
    steps.push({
      id: "theme",
      label: STEP_LABELS["theme"],
      status: signals.themeOverrideTokens > 0 ? "done" : "pending",
      detail:
        signals.themeOverrideTokens > 0
          ? `「${siteName}」已在主题页显式配置 ${signals.themeOverrideTokens} 个颜色令牌覆写${note}。`
          : `「${siteName}」尚无颜色令牌覆写（创建时的模板预设不计为显式配置）${note}。`,
      siteName,
      servingState,
    });
  }

  if (signals.preview === null) {
    steps.push({
      id: "preview",
      label: STEP_LABELS["preview"],
      status: "unverifiable",
      detail: `当前账号无权读取「${siteName}」的预览记录，无法核验。`,
      siteName,
      servingState,
    });
  } else {
    const records = signals.preview;
    const fresh = records.filter((r) => !r.stale).length;
    steps.push({
      id: "preview",
      label: STEP_LABELS["preview"],
      status: records.length > 0 ? "done" : "pending",
      detail:
        records.length > 0
          ? `「${siteName}」已有 ${records.length} 条草稿预览记录${
              fresh > 0
                ? `（${fresh} 条基于当前内容）`
                : "（均已过期，可重新生成）"
            }${note}。`
          : `「${siteName}」尚未生成草稿预览${note}。`,
      siteName,
      servingState,
    });
  }
  return steps;
}

/** 步骤 10：显式激活看精确指针；未激活时按快照/构建推导进行中文案。 */
export function activationStep(
  target: Site,
  publications: PublicationSnapshot[] | null,
  latestBuildStates: string[] | null,
): OnboardingStep {
  const siteName = target.draft.name;
  const servingState = target.servingState;
  const note = deactivatedNote(servingState);
  const pointer = target.currentPublicationId;
  if (pointer !== null && pointer !== undefined && pointer !== "") {
    return {
      id: "activate",
      label: STEP_LABELS.activate,
      status: "done",
      detail: `已显式激活 Publication ${pointer}${note}。`,
      siteName,
      servingState,
    };
  }
  if (publications === null) {
    return {
      id: "activate",
      label: STEP_LABELS.activate,
      status: "unverifiable",
      detail: `当前账号无权读取「${siteName}」的发布记录，无法核验。`,
      siteName,
      servingState,
    };
  }
  if (publications.length === 0) {
    return {
      id: "activate",
      label: STEP_LABELS.activate,
      status: "pending",
      detail: `「${siteName}」尚未生成 Publication 快照${note}。`,
      siteName,
      servingState,
    };
  }
  const built = (latestBuildStates ?? []).includes("succeeded");
  return {
    id: "activate",
    label: STEP_LABELS.activate,
    status: "partial",
    detail: built
      ? `「${siteName}」已生成 ${publications.length} 份 Publication 且最新快照构建成功，等待显式激活${note}。`
      : `「${siteName}」已生成 ${publications.length} 份 Publication，尚无成功构建${note}。`,
    siteName,
    servingState,
  };
}

/** 跳过只覆盖 pending/partial 步骤：done 与 unverifiable 是真实事实，不得覆盖。 */
export function applySkips(
  steps: OnboardingStep[],
  skipped: OnboardingStepId[],
): OnboardingStep[] {
  return steps.map((step) => {
    if (step.status === "done" || step.status === "unverifiable") return step;
    if (!skipped.includes(step.id)) return step;
    return { ...step, status: "skipped" as const };
  });
}

/**
 * 十步推导。`content` 为步骤 4 的草稿扫描结果（无文档时 null），
 * `signals` 为目标站点配置信号（无站点时 null）。所有结论只描述真实资源。
 */
export function deriveOnboardingSteps(
  base: OnboardingBase,
  content: DraftScanResult | null,
  signals: SiteSignals | null,
  skipped: OnboardingStepId[] = [],
): OnboardingStep[] {
  const isSkipped = (id: OnboardingStepId) => skipped.includes(id);
  const target = pickTargetSite(base.sites);
  const steps: OnboardingStep[] = [];

  steps.push({
    id: "project",
    label: STEP_LABELS.project,
    status: "done",
    detail: `项目「${base.project.name}」已创建。`,
  });

  const archivedSpaces = base.spaces.filter(
    (s) => s.lifecycle === "archived",
  ).length;
  steps.push({
    id: "space",
    label: STEP_LABELS.space,
    status:
      base.spaces.length > 0
        ? "done"
        : isSkipped("space")
          ? "skipped"
          : "pending",
    detail:
      base.spaces.length > 0
        ? `已创建 ${base.spaces.length} 个知识空间${archivedSpaces > 0 ? `（含 ${archivedSpaces} 个已归档）` : ""}。`
        : "尚未创建知识空间。",
  });

  const archivedDocs = base.documents.filter((d) =>
    d.variants.every((v) => v.editorialState === "archived"),
  ).length;
  steps.push({
    id: "document",
    label: STEP_LABELS.document,
    status:
      base.documents.length > 0
        ? "done"
        : isSkipped("document")
          ? "skipped"
          : "pending",
    detail:
      base.documents.length > 0
        ? `已创建 ${base.documents.length} 篇文档${archivedDocs > 0 ? `（含 ${archivedDocs} 篇全部变体已归档）` : ""}。`
        : "尚未创建文档。",
  });

  if (base.documents.length === 0) {
    steps.push({
      id: "asset-content",
      label: STEP_LABELS["asset-content"],
      status: isSkipped("asset-content") ? "skipped" : "pending",
      detail: "尚无文档草稿；先创建文档，再在编辑器中插入素材。",
    });
  } else if (!content) {
    steps.push({
      id: "asset-content",
      label: STEP_LABELS["asset-content"],
      status: "pending",
      detail: "草稿内容尚未核验。",
    });
  } else if (content.found) {
    steps.push({
      id: "asset-content",
      label: STEP_LABELS["asset-content"],
      status: "done",
      detail: `已核验 ${content.scanned} 篇文档草稿（项目默认语言），发现素材引用。素材库共 ${base.assets.length} 项。`,
    });
  } else if (content.scanned > 0 && content.unverifiable === content.scanned) {
    steps.push({
      id: "asset-content",
      label: STEP_LABELS["asset-content"],
      status: "unverifiable",
      detail: `已尝试核验前 ${content.window} 篇文档草稿（项目默认语言），均无权读取，无法核验。素材库共 ${base.assets.length} 项。`,
    });
  } else {
    steps.push({
      id: "asset-content",
      label: STEP_LABELS["asset-content"],
      status: isSkipped("asset-content") ? "skipped" : "pending",
      detail: `已核验前 ${content.window} 篇文档草稿（项目默认语言），未发现素材引用${content.unverifiable > 0 ? `；${content.unverifiable} 篇无权读取` : ""}。素材库共 ${base.assets.length} 项。`,
    });
  }

  const approved = base.documents.some((d) =>
    d.variants.some(
      (v) => v.approvedRevision !== null && v.approvedRevision !== undefined,
    ),
  );
  steps.push({
    id: "review",
    label: STEP_LABELS.review,
    status: approved ? "done" : isSkipped("review") ? "skipped" : "pending",
    detail: approved
      ? "存在已批准修订的文档变体（精确修订基准）。"
      : "尚无已批准修订；在编辑器中提审，审核者批准后完成。",
  });

  steps.push({
    id: "site",
    label: STEP_LABELS.site,
    status:
      base.sites.length > 0
        ? "done"
        : isSkipped("site")
          ? "skipped"
          : "pending",
    detail:
      base.sites.length > 0
        ? `已创建 ${base.sites.length} 个发布站点${target && target.servingState === "deactivated" ? `；「${target.draft.name}」已停用，公开访问不可用` : ""}。`
        : "尚未创建发布站点。",
  });

  if (!target) {
    for (const id of [
      "sources-navigation",
      "theme",
      "preview",
      "activate",
    ] as const) {
      steps.push({
        id,
        label: STEP_LABELS[id],
        status: isSkipped(id) ? "skipped" : "pending",
        detail: "尚无发布站点；先创建站点，再完成站点配置。",
      });
    }
    return applySkips(steps, skipped);
  }
  if (!signals) {
    for (const id of [
      "sources-navigation",
      "theme",
      "preview",
      "activate",
    ] as const) {
      steps.push({
        id,
        label: STEP_LABELS[id],
        status: "pending",
        detail: "站点配置尚未核验。",
        siteName: target.draft.name,
        servingState: target.servingState,
      });
    }
    return applySkips(steps, skipped);
  }
  steps.push(...siteConfigSteps(target, signals));
  steps.push(
    activationStep(target, signals.publications, signals.latestBuildStates),
  );
  return applySkips(steps, skipped);
}

export interface OnboardingProgress {
  doneCount: number;
  total: number;
  /** 全部 10 步真实完成（跳过与无法核验都不算完成）。 */
  complete: boolean;
  /** 第一个非 done 步骤（当前推荐步骤）。 */
  current: OnboardingStepId | null;
}

export function onboardingProgress(
  steps: OnboardingStep[],
): OnboardingProgress {
  const doneCount = steps.filter((s) => s.status === "done").length;
  const current = steps.find((s) => s.status !== "done")?.id ?? null;
  return {
    doneCount,
    total: steps.length,
    complete:
      doneCount === steps.length && steps.length === ONBOARDING_STEP_IDS.length,
    current,
  };
}

// --------------------------------------------------------------------------
// Service contract（Fixture 用于离线演示/单测；HTTP 全量真实推导）
// --------------------------------------------------------------------------

export interface OnboardingAggregate {
  base: OnboardingBase;
  content: DraftScanResult | null;
  signals: SiteSignals | null;
  steps: OnboardingStep[];
  progress: OnboardingProgress;
}

export interface OnboardingService {
  readonly demo: boolean;
  compute(projectId: string): Promise<OnboardingAggregate>;
}

/** 演示数据：与总览 fixture 同一项目语义，站点未创建 → 站点步骤待办。 */
export class FixtureOnboardingService implements OnboardingService {
  readonly demo = true;
  async compute(_projectId: string): Promise<OnboardingAggregate> {
    const authorization: CoreProject["authorization"] = {
      principalId: "user-admin",
      organizationId: "org-1",
      projectId: "project-airplm",
      spaceId: null,
      role: "administrator",
    };
    const project: CoreProject = {
      projectId: "project-airplm",
      organizationId: "org-1",
      name: "AirPLM",
      lifecycle: "active",
      defaultLocale: "zh-CN",
      defaultProductVersionId: null,
      authorization,
    };
    const spaces: CoreSpace[] = [
      {
        spaceId: "space-user-guide",
        projectId: "project-airplm",
        name: "用户指南",
        slug: "space-user-guide",
        description: "",
        defaultAudience: "Customer",
        defaultLocale: null,
        ownerTeamId: null,
        ownerUserId: null,
        lifecycle: "active",
        authorization,
      },
    ];
    const documents: CoreDocument[] = [
      {
        documentId: "doc-1",
        projectId: "project-airplm",
        spaceId: "space-user-guide",
        membership: { collectionIds: [], primaryCollectionId: null },
        variants: [
          {
            locale: "zh-CN",
            title: "快速开始",
            editorialState: "approved",
            approvedRevision: 1,
            reviewRevision: null,
          },
        ],
        authorization,
      },
    ];
    const base: OnboardingBase = {
      project,
      spaces,
      documents,
      assets: [],
      sites: [],
    };
    const content: DraftScanResult = {
      found: false,
      scanned: 0,
      unverifiable: 0,
      window: 0,
    };
    const steps = deriveOnboardingSteps(base, content, null);
    return {
      base,
      content,
      signals: null,
      steps,
      progress: onboardingProgress(steps),
    };
  }
}

interface ProblemBody {
  code?: string;
}

function readError(status: number, url: string): Error & { status: number } {
  const message =
    status === 401
      ? "登录凭证缺失或已过期，请重新登录"
      : status === 403
        ? "当前账号无权读取该项目数据"
        : status === 404
          ? "目标不存在或不可见（同形 404）"
          : `请求失败（HTTP ${status}）`;
  return Object.assign(new Error(message), {
    status,
    url,
    code: undefined as string | undefined,
    problem: undefined as ProblemBody | undefined,
  });
}

export class HttpOnboardingService implements OnboardingService {
  readonly demo = false;
  private readonly baseUrl: string;
  private readonly getHeaders: () => Record<string, string>;

  constructor(
    baseUrl = "/api/v1",
    getHeaders: () => Record<string, string> = () => ({}),
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.getHeaders = getHeaders;
  }

  private async request<T>(endpoint: string): Promise<T> {
    const url = `${this.baseUrl}${endpoint}`;
    const res = await apiFetch(url, {
      headers: new Headers({
        Accept: "application/json",
        ...this.getHeaders(),
      }),
      cache: "no-store",
    });
    if (!res.ok) throw readError(res.status, url);
    return (await res.json()) as T;
  }

  private async listAll<T>(endpoint: string): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const page = await this.request<{
        items: T[];
        nextCursor: string | null;
      }>(`${endpoint}?${query.toString()}`);
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  }

  /** 草稿读取失败（403/404 掩码）不算失败，计为无法核验并继续扫描。 */
  private async tryDraft(
    documentId: string,
    locale: string,
  ): Promise<EditorialKDoc | null | "unverifiable"> {
    const url = `${this.baseUrl}/documents/${encodeURIComponent(documentId)}/draft?locale=${encodeURIComponent(locale)}`;
    const res = await apiFetch(url, {
      headers: new Headers({
        Accept: "application/json",
        ...this.getHeaders(),
      }),
      cache: "no-store",
    });
    if (res.ok) {
      const body = (await res.json()) as Schemas["WorkingCopy"];
      return body.body;
    }
    if (res.status === 403 || res.status === 404) return "unverifiable";
    throw readError(res.status, url);
  }

  /**
   * 预览摘要列表（P3-T013 additive `getSitePreviews`，OpenAPI 0.24.0）：
   * [] = 从未预览（推导信号），null = 无法核验（403 等）。
   */
  private async previewSummaries(
    siteId: string,
  ): Promise<SitePreviewSummary[] | null> {
    const url = `${this.baseUrl}/sites/${encodeURIComponent(siteId)}/previews`;
    const res = await apiFetch(url, {
      headers: new Headers({
        Accept: "application/json",
        ...this.getHeaders(),
      }),
      cache: "no-store",
    });
    if (res.ok) return (await res.json()).items as SitePreviewSummary[];
    if (res.status === 403 || res.status === 404) return null;
    throw readError(res.status, url);
  }

  /** 单站点配置读取失败（403 等）→ null，推导为「无法核验」。 */
  private async trySignal<T>(read: () => Promise<T>): Promise<T | null> {
    try {
      return await read();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 403 || status === 404) return null;
      throw err;
    }
  }

  async compute(projectId: string): Promise<OnboardingAggregate> {
    const id = encodeURIComponent(projectId);
    const project = await this.request<Schemas["Project"]>(`/projects/${id}`);
    const [spaces, documents, assets, sites] = await Promise.all([
      this.listAll<Schemas["Space"]>(`/projects/${id}/spaces`),
      this.listAll<Schemas["Document"]>(`/projects/${id}/documents`),
      this.listAll<Schemas["Asset"]>(`/projects/${id}/assets`),
      this.listAll<Site>(`/projects/${id}/sites`),
    ]);
    const base: OnboardingBase = { project, spaces, documents, assets, sites };

    // 步骤 4：按列表顺序扫描草稿（默认 locale），命中即停。
    let content: DraftScanResult | null = null;
    if (documents.length > 0) {
      const windowDocs = documents.slice(0, DRAFT_SCAN_WINDOW);
      const result: DraftScanResult = {
        found: false,
        scanned: 0,
        unverifiable: 0,
        window: windowDocs.length,
      };
      for (const doc of windowDocs) {
        result.scanned += 1;
        const body = await this.tryDraft(doc.documentId, project.defaultLocale);
        if (body === "unverifiable") {
          result.unverifiable += 1;
          continue;
        }
        if (draftBodyHasAssetReference(body)) {
          result.found = true;
          break;
        }
      }
      content = result;
    }

    // 步骤 7–10：目标站点配置信号（读取失败按步骤级无法核验处理）。
    const target = pickTargetSite(sites);
    let signals: SiteSignals | null = null;
    if (target) {
      const siteId = encodeURIComponent(target.siteId);
      const [sources, navigation, theme, preview, publications] =
        await Promise.all([
          this.trySignal(() =>
            this.request<Schemas["SiteSources"]>(`/sites/${siteId}/sources`),
          ),
          this.trySignal(() =>
            this.request<Schemas["SiteNavigation"]>(
              `/sites/${siteId}/navigation`,
            ),
          ),
          this.trySignal(() =>
            this.request<SiteTheme>(`/sites/${siteId}/theme`),
          ),
          this.previewSummaries(target.siteId),
          this.trySignal(() =>
            this.listAll<PublicationSnapshot>(`/sites/${siteId}/publications`),
          ),
        ]);
      let latestBuildStates: string[] | null = null;
      if (publications && publications.length > 0) {
        const latest = [...publications].sort((a, b) =>
          a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0,
        )[0];
        try {
          const builds = await this.listAll<Schemas["PublicationBuild"]>(
            `/sites/${siteId}/publications/${encodeURIComponent(latest.publicationId)}/builds`,
          );
          latestBuildStates = builds.map((b) => b.state);
        } catch {
          latestBuildStates = null;
        }
      }
      signals = {
        sourceCount: sources ? sources.sources.length : null,
        navigationNodeCount: navigation ? navigation.nodes.length : null,
        themeOverrideTokens: theme
          ? themeNonEmptyEntries(theme.overrides)
          : null,
        preview,
        publications,
        latestBuildStates,
      };
    }

    const steps = deriveOnboardingSteps(base, content, signals);
    return {
      base,
      content,
      signals,
      steps,
      progress: onboardingProgress(steps),
    };
  }
}

/** 8 令牌覆写中显式非 null 的个数（创建即写入的模板 preset 不在此列）。 */
export function themeNonEmptyEntries(
  overrides: Schemas["ThemeTokenOverrides"],
): number {
  return Object.values(overrides).filter((v) => v !== null && v !== undefined)
    .length;
}
