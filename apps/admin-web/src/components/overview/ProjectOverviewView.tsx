import { Card, ConsoleIcon as Icon, Button } from "@docfabric/ui";
import { CopyableId } from "../patterns/CopyableId.tsx";
import { formatSnapshotPrefix } from "../sites/sitePublications.ts";
import { OpenLiveSiteButton } from "../sites/OpenLiveSiteButton.tsx";
import { siteEntryAddress } from "../../services/siteService.ts";
import { StatusBadge } from "../patterns/StatusBadge.tsx";
import { PageHeader, PageShell, Section, ViewTabs } from "../patterns/index.ts";
import { buildSpaceDocHash } from "../../utils/projectRoutes.ts";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { Project } from "../../types.ts";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";

import { roleLabel } from "../../services/permissionService.ts";
import {
  OVERVIEW_PENDING_REVIEW_LIMIT,
  type OverviewAggregate,
  type OverviewService,
  type PendingReviewItem,
  type SiteSlotState,
} from "../../services/overviewService.ts";
import { OnboardingPanel } from "../onboarding/OnboardingPanel.tsx";
import type { OnboardingStepId } from "../../services/onboardingService.ts";
import {
  deriveOnboardingSteps,
  localStoragePreferences,
  onboardingProgress,
  type OnboardingAggregate,
  type OnboardingSeed,
  type OnboardingService,
} from "../../services/onboardingService.ts";
import type { GovernanceService } from "../../services/governanceModel.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";

interface ProjectOverviewViewProps {
  currentProject: Project;
  service?: OverviewService;
  /** Offline fixture mode (mirrors the editor's demo switch). */
  demo?: boolean;
}

/** 四张内容统计卡（原型 48767a8c 首行）：数字卡带查看全部；读取失败不冒充 0。 */
function ContentStatCard(props: {
  label: string;
  testId?: string;
  value?: number;
  onOpenAll?: () => void;
}) {
  return (
    <Card className="gap-1.5 rounded-lg py-0 shadow-none flex min-w-0 flex-col px-3.5 py-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-[13px]">{props.label}</span>
        {props.onOpenAll ? (
          <Button
            variant="ghost"
            size="xs"
            type="button"
            onClick={props.onOpenAll}
            className="text-primary hover:text-primary flex items-center gap-0.5 cursor-pointer px-1.5"
          >
            查看全部
            <Icon name="arrow_forward" size={13} />
          </Button>
        ) : null}
      </div>
      {props.value !== undefined ? (
        <div
          className="text-[26px] font-medium leading-8 tabular-nums text-foreground"
          data-testid={props.testId}
        >
          {props.value}
        </div>
      ) : (
        <span className="text-muted-foreground text-[13px] leading-8">
          暂无统计
        </span>
      )}
    </Card>
  );
}

/** 固定站点槽位：Phase 3 前只有显式未开放状态，没有伪发布数据。 */
function SiteSlotCard({
  slot,
  onOpen,
  onOpenEntrypoints,
}: {
  slot: SiteSlotState;
  onOpen: (id: string) => void;
  onOpenEntrypoints: (id: string) => void;
}) {
  if (slot.available)
    return (
      <Card
        data-testid="overview-site"
        className="gap-0 rounded-lg p-3.5 space-y-2 shadow-none"
      >
        <div className="flex justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground break-all">
            {slot.site.draft.name}
          </h3>
          <span className="text-xs text-primary shrink-0">
            {slot.pinned ? "已固定" : "默认展示"}
          </span>
        </div>
        <p className="text-xs text-muted-foreground break-all">
          {siteEntryAddress(slot.site) || "尚未配置访问地址"}
        </p>
        <p className="text-xs text-muted-foreground">
          {slot.site.draft.defaultLocale} ·{" "}
          {slot.site.draft.accessMode === "public" ? "公开草稿" : "受限草稿"}
        </p>
        <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground text-xs">
          {slot.site.currentPublicationId ? (
            <>
              <StatusBadge tone="success" dot>
                已发布
              </StatusBadge>
              <CopyableId
                value={slot.site.currentPublicationId}
                label={`${slot.site.draft.name} 发布版本 ID`}
                display={formatSnapshotPrefix(slot.site.currentSnapshotNo)}
              />
            </>
          ) : (
            <span>尚无当前发布版本</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <OpenLiveSiteButton
            site={slot.site}
            compact
            size="xs"
            testId={`overview-live-${slot.site.siteId}`}
            onOpenEntrypoints={() => onOpenEntrypoints(slot.site.siteId)}
          />
          <Button
            variant="ghost"
            size="sm"
            className="text-primary"
            onClick={() => onOpen(slot.site.siteId)}
          >
            管理站点 →
          </Button>
        </div>
      </Card>
    );
  if (slot.reason === "site_slot_empty")
    return (
      <AsyncState
        state="empty"
        variant="inline"
        surface="dashed"
        icon="public"
        title={`站点槽位 ${slot.slot}`}
        description="暂无站点。前往发布站点创建或设置重点站点。"
      />
    );
  return (
    <Card className="gap-0 rounded-lg p-3.5 space-y-2 shadow-none">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-muted-foreground">
          站点槽位 {slot.slot}
        </span>
        <StatusBadge tone="neutral" icon="lock">
          暂无数据
        </StatusBadge>
      </div>
      <p className="text-muted-foreground text-xs leading-relaxed">
        当前数据源未提供站点信息
      </p>
    </Card>
  );
}

export const ProjectOverviewView: React.FC<ProjectOverviewViewProps> = ({
  currentProject,
  service,
  demo = false,
}) => {
  const demoMode = demo;
  const consoleServices = useConsoleServices(demoMode);
  const baseService = service ?? consoleServices.overview;
  const [overview, setOverview] = useState<OverviewService>(baseService);
  useEffect(() => setOverview(baseService), [baseService]);

  const [aggregate, setAggregate] = useState<OverviewAggregate | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [reviewFilter, setReviewFilter] = useState<"all" | "assigned_to_me">(
    "all",
  );
  const [assignedReviewsState, setAssignedReviewsState] = useState<{
    status: "idle" | "loading" | "ready" | "error";
    items: PendingReviewItem[];
    error: ViewError | null;
  }>({ status: "idle", items: [], error: null });
  // 乱序响应守卫：重试或服务切换并发时，迟到的旧响应不得覆盖新状态。
  const loadSeq = React.useRef(0);
  // P8-T016: 切项目/卸载立即中止旧聚合，StrictMode 下不残留翻页。
  const loadControllerRef = React.useRef<AbortController | null>(null);
  const assignedReviewsControllerRef = React.useRef<AbortController | null>(
    null,
  );
  const onboardingControllerRef = React.useRef<AbortController | null>(null);
  const aggregateReady = aggregate !== null;
  const [onboardingDetailsLoaded, setOnboardingDetailsLoaded] = useState(false);
  const [onboardingDetailsFailed, setOnboardingDetailsFailed] = useState(false);

  // P8-T003: the Overview entry shows the complete governance marker count.
  // A failed read omits the count but keeps the navigable entry; it never
  // fabricates a zero or blocks the rest of the Overview.
  const governanceService: GovernanceService = consoleServices.governance;
  const [governanceIssues, setGovernanceIssues] = useState<number | null>(null);
  // 治理标记在聚合落定后单独读取：不计入总览冷启动的 6 个并发请求。
  useEffect(() => {
    if (!aggregateReady) return;
    const controller = new AbortController();
    let live = true;
    void governanceService
      .list(currentProject.id, { limit: 1 }, controller.signal)
      .then((result) => {
        if (live) setGovernanceIssues(result.summary.issues);
      })
      .catch(() => {
        if (live) setGovernanceIssues(null);
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [aggregateReady, governanceService, currentProject.id]);

  // P3-T013 首次使用引导：十步状态按真实资源推导；暂停/跳过为浏览器本地
  // UI 偏好（非业务状态），推导失败只影响入口文案，不影响总览本身。
  const onboardingBaseService: OnboardingService = consoleServices.onboarding;
  const prefs = useMemo(
    () => localStoragePreferences(currentProject.id),
    [currentProject.id],
  );
  const [onboarding, setOnboarding] = useState<OnboardingAggregate | null>(
    null,
  );
  const [onboardingFailed, setOnboardingFailed] = useState(false);
  const [paused, setPaused] = useState(() => prefs.paused());
  const [skipped, setSkipped] = useState<OnboardingStepId[]>(() =>
    prefs.skipped(),
  );
  const [fixturePanelOpen, setFixturePanelOpen] = useState(false);
  // 非全新项目经由总览入口卡片显式打开面板（自动接管仅限全新项目）。
  const [panelOpenRequested, setPanelOpenRequested] = useState(false);
  const onboardingSeq = React.useRef(0);

  // 总览聚合直接成为 Onboarding 的 seed：冷启动摘要计算零网络请求。
  const onboardingSeed = useMemo<OnboardingSeed | null>(
    () =>
      aggregate
        ? {
            project: aggregate.project,
            spaces: aggregate.spaces,
            sites: aggregate.sites.flatMap((slot) =>
              slot.available ? [slot.site] : [],
            ),
            documentCount: aggregate.counts.documents,
            assetCount: aggregate.counts.assets,
          }
        : null,
    [aggregate],
  );

  // 摘要：只按 seed/计数推导步骤 1–3 与站点是否存在，步骤 4/7–10 显式待核验。
  useEffect(() => {
    if (!onboardingSeed) return;
    const seq = ++onboardingSeq.current;
    onboardingControllerRef.current?.abort();
    const controller = new AbortController();
    onboardingControllerRef.current = controller;
    void onboardingBaseService
      .compute(currentProject.id, {
        seed: onboardingSeed,
        details: false,
        signal: controller.signal,
      })
      .then((next) => {
        if (seq !== onboardingSeq.current) return;
        setOnboarding(next);
        setOnboardingFailed(false);
        setOnboardingDetailsLoaded(false);
        setOnboardingDetailsFailed(false);
        setSkipped(prefs.skipped());
      })
      .catch(() => {
        if (seq === onboardingSeq.current) setOnboardingFailed(true);
      });
    return () => controller.abort();
  }, [onboardingBaseService, currentProject.id, onboardingSeed, prefs]);

  // 详情：仅在引导面板真正展开后按需计算步骤 4 与 7–10。
  const loadOnboardingDetails = useCallback(async () => {
    if (!onboardingSeed) return;
    const controller = new AbortController();
    onboardingControllerRef.current?.abort();
    onboardingControllerRef.current = controller;
    try {
      const next = await onboardingBaseService.compute(currentProject.id, {
        seed: onboardingSeed,
        details: true,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setOnboarding(next);
      setOnboardingFailed(false);
      setOnboardingDetailsLoaded(true);
      setOnboardingDetailsFailed(false);
      setSkipped(prefs.skipped());
    } catch {
      if (!controller.signal.aborted) setOnboardingDetailsFailed(true);
    }
  }, [onboardingBaseService, currentProject.id, onboardingSeed, prefs]);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    loadControllerRef.current?.abort();
    const controller = new AbortController();
    loadControllerRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const tagged = await overview.load(currentProject.id, controller.signal);
      if (seq !== loadSeq.current || controller.signal.aborted) return;
      setAggregate(tagged.value);
    } catch (err) {
      if (seq !== loadSeq.current || controller.signal.aborted) return;
      setAggregate(null);
      setError(viewErrorFrom(err));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [overview, currentProject.id]);

  useEffect(() => {
    void load();
    return () => loadControllerRef.current?.abort();
  }, [load]);

  useEffect(() => () => onboardingControllerRef.current?.abort(), []);

  useEffect(() => {
    setReviewFilter("all");
    setAssignedReviewsState({ status: "idle", items: [], error: null });
  }, [currentProject.id, demoMode]);

  const loadAssignedReviews = useCallback(() => {
    assignedReviewsControllerRef.current?.abort();
    const controller = new AbortController();
    assignedReviewsControllerRef.current = controller;
    setAssignedReviewsState({ status: "loading", items: [], error: null });
    void consoleServices.document
      .listDocumentsPage(
        currentProject.id,
        {
          view: "assigned_to_me",
          limit: OVERVIEW_PENDING_REVIEW_LIMIT,
        },
        controller.signal,
      )
      .then((page) => {
        if (controller.signal.aborted) return;
        const items: PendingReviewItem[] = [];
        for (const doc of page.documents) {
          if (doc.documentKind === "file" && doc.file) {
            if (
              doc.file.editorialState === "in_review" &&
              doc.file.reviewVersion !== null &&
              doc.file.reviewVersion !== undefined &&
              (demoMode ||
                !aggregate?.project.authorization.principalId ||
                doc.file.assignedReviewerUserId ===
                  aggregate.project.authorization.principalId)
            ) {
              items.push({
                documentId: doc.id,
                spaceId: doc.spaceId,
                documentKind: "file",
                locale: "",
                title: doc.title || doc.file.originalFilename,
                reviewRevision: doc.file.reviewVersion,
                approvedRevision: doc.file.approvedVersion ?? null,
                assignedReviewerUserId: doc.file.assignedReviewerUserId,
                assignedReviewerDisplayName:
                  doc.file.assignedReviewerDisplayName,
              });
            }
            continue;
          }
          for (const variant of doc.variants) {
            if (variant.editorialState !== "in_review") continue;
            if (
              variant.reviewRevision === null ||
              variant.reviewRevision === undefined
            ) {
              continue;
            }
            if (
              !demoMode &&
              aggregate?.project.authorization.principalId &&
              variant.assignedReviewerUserId !==
                aggregate.project.authorization.principalId
            ) {
              continue;
            }
            items.push({
              documentId: doc.id,
              spaceId: doc.spaceId,
              locale: variant.locale,
              title: variant.title,
              reviewRevision: variant.reviewRevision,
              approvedRevision: variant.approvedRevision ?? null,
              assignedReviewerUserId: variant.assignedReviewerUserId,
              assignedReviewerDisplayName: variant.assignedReviewerDisplayName,
              unresolvedAnnotationCount: variant.unresolvedAnnotationCount,
            });
          }
        }
        setAssignedReviewsState({
          status: "ready",
          items: items.slice(0, OVERVIEW_PENDING_REVIEW_LIMIT),
          error: null,
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setAssignedReviewsState({
          status: "error",
          items: [],
          error: viewErrorFrom(err),
        });
      });
  }, [
    consoleServices.document,
    currentProject.id,
    demoMode,
    aggregate?.project.authorization.principalId,
  ]);

  useEffect(() => {
    if (reviewFilter !== "assigned_to_me") return;
    loadAssignedReviews();
    return () => assignedReviewsControllerRef.current?.abort();
  }, [reviewFilter, loadAssignedReviews]);

  // 跳过只改本地偏好并按同一线索重推导（纯函数，不重新读取）。
  const steps = useMemo(
    () =>
      onboarding
        ? deriveOnboardingSteps(
            onboarding.base,
            onboarding.content,
            onboarding.signals,
            skipped,
          )
        : [],
    [onboarding, skipped],
  );
  const progress = useMemo(() => onboardingProgress(steps), [steps]);
  const panelAggregate = onboarding ? { ...onboarding, steps, progress } : null;
  // 尚未建站且未暂停的项目自动接管呈现引导（首次发布的引导语境）；既有
  // 建站项目不劫持总览——只给入口卡片，点按后打开面板。
  const noSitesYet = onboarding !== null && onboarding.base.sites.length === 0;
  const showPanel =
    panelAggregate !== null &&
    !progress.complete &&
    (demoMode
      ? fixturePanelOpen
      : !paused && (noSitesYet || panelOpenRequested));
  const showEntry =
    panelAggregate !== null ? demoMode || !progress.complete || paused : true; // 推导失败仍保留入口（不含计数）
  // 展开面板后才计算步骤 4/7–10（草稿扫描与站点配置），冷启动不触发。
  useEffect(() => {
    if (!showPanel || onboardingDetailsLoaded || onboardingDetailsFailed)
      return;
    const timer = window.setTimeout(() => {
      void loadOnboardingDetails();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    showPanel,
    onboardingDetailsLoaded,
    onboardingDetailsFailed,
    loadOnboardingDetails,
  ]);
  const handlePause = useCallback(() => {
    prefs.pause();
    setPaused(true);
    setPanelOpenRequested(false);
    setFixturePanelOpen(false);
  }, [prefs]);
  const handleResume = useCallback(() => {
    if (demoMode) {
      setFixturePanelOpen(true);
      return;
    }
    prefs.resume();
    setPaused(false);
    setPanelOpenRequested(true);
    setOnboardingDetailsFailed(false);
  }, [demoMode, prefs]);
  const handleSkip = useCallback(
    (id: OnboardingStepId) => {
      prefs.skip(id);
      setSkipped(prefs.skipped());
    },
    [prefs],
  );
  const handleUnskip = useCallback(
    (id: OnboardingStepId) => {
      prefs.unskip(id);
      setSkipped(prefs.skipped());
    },
    [prefs],
  );
  const navigate = useCallback(
    (route: string) => {
      window.location.hash = `/projects/${encodeURIComponent(currentProject.id)}/${route}`;
    },
    [currentProject.id],
  );

  if (loading) {
    return (
      <AsyncState
        state="loading"
        loadingLabel="正在加载项目总览"
        variant="page"
      />
    );
  }

  if (error && !aggregate) {
    return (
      <AsyncState
        state="error"
        variant="page"
        error={error}
        title="无法打开项目总览"
        secondaryAction={{
          label: "重新登录",
          onClick: () => (window.location.hash = "#/login"),
        }}
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
      />
    );
  }

  if (!aggregate) return null;

  if (showPanel && panelAggregate) {
    return (
      <OnboardingPanel
        aggregate={panelAggregate}
        onSkip={handleSkip}
        onUnskip={handleUnskip}
        onPause={handlePause}
        onNavigate={navigate}
        archived={aggregate.project.lifecycle === "archived"}
        demo={overview.demo}
      />
    );
  }

  const {
    project,
    counts,
    pendingReviews,
    pendingReviewTotal,
    assignedToMeTotal,
  } = aggregate;
  const activeReviewItems =
    reviewFilter === "assigned_to_me"
      ? assignedReviewsState.items
      : pendingReviews;
  const activeReviewTotal =
    reviewFilter === "assigned_to_me"
      ? (assignedToMeTotal ?? assignedReviewsState.items.length)
      : pendingReviewTotal;
  const pendingListTruncated = activeReviewTotal > activeReviewItems.length;
  const openReview = (item: PendingReviewItem) => {
    window.location.hash = buildSpaceDocHash({
      projectId: currentProject.id,
      spaceId: item.spaceId,
      documentId: item.documentId,
      ...(item.locale ? { locale: item.locale } : {}),
      review: true,
      revision: item.reviewRevision,
      demo: overview.demo ? "editor" : false,
    });
  };

  return (
    <PageShell>
      {/* 引导推导完成标记（无论入口是否可见）：供旅程/测试等待状态稳定 */}
      {panelAggregate !== null && (
        <span data-testid="onboarding-settled" aria-hidden="true" hidden />
      )}
      {/* 页头：项目名 + 真实上下文徽标 */}
      <PageHeader
        title={project.name}
        description="管理产品知识与发布站点"
        meta={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="accent">
              我的角色：{roleLabel(project.authorization.role)}
            </StatusBadge>
            <StatusBadge tone="neutral">
              默认语言 {project.defaultLocale}
            </StatusBadge>
          </div>
        }
      />

      {overview.demo && (
        <div className="text-muted-foreground text-xs">当前显示演示数据</div>
      )}
      {project.lifecycle === "archived" && (
        <div className="px-3 py-2 bg-muted border border-border rounded-lg text-xs text-foreground flex items-start gap-2">
          <Icon name="lock" size={14} className="shrink-0 mt-0.5" />
          <span>
            项目已归档：新建、编辑与新发布构建已冻结；以下为只读聚合，读取保持有效。
          </span>
        </div>
      )}

      {/* 首次使用引导入口（P3-T013）：存在未完成步骤或推导失败时可见；全部真实完成则消失 */}
      {showEntry && (
        <Card
          role="region"
          aria-label="首次使用引导入口"
          data-testid="onboarding-entry"
          className="gap-3 rounded-lg px-3.5 py-2.5 shadow-none sm:flex-row sm:items-center"
        >
          <div className="min-w-0 flex-1">
            <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <Icon
                name="help_center"
                size={16}
                className="text-muted-foreground"
              />
              首次使用引导
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              {panelAggregate
                ? `已完成 ${progress.doneCount} / ${progress.total} 步；跳过与无法核验不计入完成。`
                : onboardingFailed
                  ? "引导状态读取失败（真实资源推导不可用）；可重试。"
                  : "步骤状态按真实资源推导；当前无法读取引导状态，可重试。"}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            type="button"
            onClick={handleResume}
            data-testid="onboarding-resume"
            className="self-start sm:self-auto"
          >
            {panelAggregate && !progress.complete && !paused && !demoMode
              ? "查看引导"
              : "继续引导"}
          </Button>
        </Card>
      )}

      {/* 内容统计四卡（知识空间 / FAQ / API 定义 / 复用内容） */}
      <section
        aria-label="内容统计"
        className="grid grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4"
      >
        <ContentStatCard
          label="知识空间"
          testId="overview-stat-spaces"
          value={counts.spaces}
          onOpenAll={() => navigate("spaces")}
        />
        <ContentStatCard
          label="FAQ"
          testId="overview-stat-faq"
          value={counts.faq}
          onOpenAll={() => navigate("faq")}
        />
        <ContentStatCard
          label="API 定义"
          testId="overview-stat-api"
          value={counts.apiDefinitions}
          onOpenAll={() => navigate("api")}
        />
        <ContentStatCard
          label="复用内容"
          testId="overview-stat-snippets"
          value={counts.snippets}
          onOpenAll={() => navigate("snippets")}
        />
      </section>

      {/* 发布站点：最多 3 个固定槽位，V1 显式未开放 */}
      <section aria-label="发布站点" className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Icon name="public" size={16} className="text-muted-foreground" />
            发布站点
          </h2>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={() => navigate("sites")}
            className="text-primary hover:text-primary flex items-center gap-0.5 cursor-pointer"
          >
            查看全部站点
            <Icon name="arrow_forward" size={13} />
          </Button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {aggregate.sites.map((slot) => (
            <SiteSlotCard
              key={slot.slot}
              slot={slot}
              onOpen={(id) =>
                navigate(`sites?siteId=${encodeURIComponent(id)}`)
              }
              onOpenEntrypoints={(id) =>
                navigate(
                  `sites?siteId=${encodeURIComponent(id)}&siteTab=entrypoints`,
                )
              }
            />
          ))}
        </div>
      </section>

      {/* 审核与治理摘要条 */}
      <Card
        role="region"
        aria-label="审核与治理"
        className="gap-x-6 gap-y-2 rounded-lg px-3.5 py-2 shadow-none flex-row flex-wrap items-center tabular-nums"
      >
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Icon
            name="history_toggle_off"
            size={15}
            className="text-muted-foreground"
          />
          {pendingReviewTotal > 0 ? (
            <>
              待审核修订
              <strong
                className="text-foreground"
                data-testid="overview-pending-count"
              >
                {pendingReviewTotal}
              </strong>
              <span className="text-muted-foreground">（文档）</span>
            </>
          ) : (
            <span className="text-muted-foreground">暂无待审修订</span>
          )}
        </span>
        {(assignedToMeTotal ?? 0) > 0 && (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Icon name="fact_check" size={15} className="text-primary" />
            指派给我
            <strong
              className="text-foreground"
              data-testid="overview-assigned-to-me-count"
            >
              {assignedToMeTotal}
            </strong>
          </span>
        )}
        <Button
          variant="ghost"
          size="sm"
          type="button"
          onClick={() =>
            navigate(`governance${demoMode ? "?demo=fixture" : ""}`)
          }
          className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground cursor-pointer"
        >
          <Icon
            name="verified_user"
            size={15}
            className={
              governanceIssues !== null && governanceIssues > 0
                ? "text-warning-surface-foreground"
                : "text-muted-foreground"
            }
          />
          治理问题
          {governanceIssues !== null && (
            <strong
              className="text-foreground"
              data-testid="overview-governance-count"
            >
              {governanceIssues}
            </strong>
          )}
          内容治理
          <Icon name="arrow_forward" size={13} />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          onClick={() => navigate("members")}
          className="ml-auto flex items-center gap-1 text-primary hover:text-primary cursor-pointer"
        >
          <Icon name="groups" size={15} />
          成员与权限
          <Icon name="arrow_forward" size={13} />
        </Button>
      </Card>

      {/* 我的待审：真实开放审核集合 */}
      <Section
        ariaLabel="我的待审"
        variant="flush"
        title={
          <span className="flex items-center gap-2">
            <Icon
              name="history_toggle_off"
              size={16}
              className="text-muted-foreground"
            />
            我的待审
          </span>
        }
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <ViewTabs<"all" | "assigned_to_me">
              ariaLabel="待审范围切换"
              data-testid="overview-review-tabs"
              activeView={reviewFilter}
              onChange={(next) => setReviewFilter(next)}
              items={[
                {
                  id: "all",
                  label: "全部待审",
                  count: pendingReviewTotal,
                  testId: "overview-reviews-all",
                },
                {
                  id: "assigned_to_me",
                  label: "指派给我",
                  count: assignedToMeTotal ?? null,
                  testId: "overview-reviews-assigned-to-me",
                },
              ]}
            />
            <span className="text-muted-foreground text-xs">
              按当前账号授权可见 · {activeReviewTotal} 项
              {pendingListTruncated
                ? `（展示前 ${activeReviewItems.length} 条）`
                : ""}
            </span>
          </div>
        }
      >
        {reviewFilter === "assigned_to_me" &&
        assignedReviewsState.status === "loading" ? (
          <AsyncState
            state="loading"
            variant="compact"
            loadingLabel="正在读取指派给我的待审文档…"
          />
        ) : reviewFilter === "assigned_to_me" &&
          assignedReviewsState.status === "error" ? (
          <AsyncState
            state="error"
            variant="compact"
            error={assignedReviewsState.error}
            primaryAction={{
              label: "重试加载",
              onClick: loadAssignedReviews,
            }}
          />
        ) : activeReviewItems.length === 0 ? (
          <AsyncState
            state="empty"
            icon="check_circle"
            title={
              reviewFilter === "assigned_to_me"
                ? "暂无指派给我的待审修订"
                : "暂无待审修订"
            }
            description={
              reviewFilter === "assigned_to_me"
                ? "当前没有明确指派给您的审核中文档修订；可切换至「全部待审」查看其他待审内容。"
                : "当前可见范围内没有开放审核的文档修订；提审后的精确修订会出现在这里。"
            }
          />
        ) : (
          <ul className="divide-y divide-border">
            {activeReviewItems.map((item) => (
              <li
                key={`${item.documentId}/${item.locale || "file"}`}
                data-testid={`overview-review-item-${item.documentId}`}
                className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-foreground truncate">
                    {item.title}
                  </p>
                  <p className="text-muted-foreground text-xs mt-0.5 flex flex-wrap items-center gap-x-2">
                    <span>
                      {item.documentKind === "file" ? "文件" : item.locale}
                    </span>
                    <span>·</span>
                    <span>
                      {aggregate.spaceNames.get(item.spaceId) ?? "未知空间"}
                    </span>
                    <span>·</span>
                    <span>
                      {item.documentKind === "file"
                        ? `版本 v${item.reviewRevision} 待审`
                        : `修订 #${item.reviewRevision} 待审`}
                    </span>
                    {item.approvedRevision !== null && (
                      <span>
                        {item.documentKind === "file"
                          ? `· 已批准基准 v${item.approvedRevision}`
                          : `· 已批准基准 #${item.approvedRevision}`}
                      </span>
                    )}
                    {(item.assignedReviewerDisplayName ||
                      item.assignedReviewerUserId) && (
                      <span>
                        · 审阅人：
                        {item.assignedReviewerDisplayName ?? "已移除成员"}
                      </span>
                    )}
                    {(item.unresolvedAnnotationCount ?? 0) > 0 && (
                      <span className="text-warning-surface-foreground">
                        · 未解决批注 {item.unresolvedAnnotationCount} 条
                      </span>
                    )}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={() => openReview(item)}
                  className="self-start sm:self-auto"
                >
                  打开审阅
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </PageShell>
  );
};
