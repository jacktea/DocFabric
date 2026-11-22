import { Card, ConsoleIcon as Icon, Button } from "@docfabric/ui";
import { CopyableId } from "../patterns/CopyableId.tsx";
import { formatSnapshotPrefix } from "../sites/sitePublications.ts";
import { OpenLiveSiteButton } from "../sites/OpenLiveSiteButton.tsx";
import { siteEntryAddress } from "../../services/siteService.ts";
import { StatusBadge } from "../patterns/StatusBadge.tsx";
import { PageHeader, PageShell } from "../patterns/PageHeader.tsx";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { Project } from "../../types.ts";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";

import { roleLabel } from "../../services/permissionService.ts";
import type {
  OverviewAggregate,
  OverviewService,
  PendingReviewItem,
  SiteSlotState,
} from "../../services/overviewService.ts";
import {
  FixtureOverviewService,
  HttpOverviewService,
} from "../../services/overviewService.ts";
import {
  FixtureGovernanceService,
  HttpGovernanceService,
} from "../../services/governanceService.ts";
import type { GovernanceService } from "../../services/governanceModel.ts";
import { OnboardingPanel } from "../onboarding/OnboardingPanel.tsx";
import type { OnboardingStepId } from "../../services/onboardingService.ts";
import {
  deriveOnboardingSteps,
  FixtureOnboardingService,
  HttpOnboardingService,
  localStoragePreferences,
  onboardingProgress,
  type OnboardingAggregate,
  type OnboardingService,
} from "../../services/onboardingService.ts";

interface ProjectOverviewViewProps {
  currentProject: Project;
  service?: OverviewService;
  /** Offline fixture mode (mirrors the editor's demo switch). */
  demo?: boolean;
}

/** 四张内容统计卡（原型 48767a8c 首行）：数字卡带查看全部，未开放卡只呈状态。 */
function ContentStatCard(props: {
  label: string;
  testId?: string;
  value?: number;
  onOpenAll?: () => void;
}) {
  return (
    <Card className="gap-0 py-0 shadow-xs flex min-w-0 flex-col gap-2 p-4">
      <span className="text-muted-foreground text-[13px]">{props.label}</span>
      {props.value !== undefined ? (
        <div
          className="text-[28px] font-medium leading-8 tabular-nums text-foreground"
          data-testid={props.testId}
        >
          {props.value}
        </div>
      ) : (
        <span className="text-muted-foreground text-[13px] leading-8">
          暂无统计
        </span>
      )}
      {props.onOpenAll ? (
        <Button
          variant="ghost"
          size="sm"
          type="button"
          onClick={props.onOpenAll}
          className="self-start text-primary hover:text-primary flex items-center gap-0.5 cursor-pointer"
        >
          查看全部
          <Icon name="arrow_forward" size={13} />
        </Button>
      ) : null}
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
      <Card data-testid="overview-site" className="gap-0 p-4 space-y-3">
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
                label={`${slot.site.draft.name} 当前快照 ID`}
                prefix={
                  slot.site.currentSnapshotNo
                    ? formatSnapshotPrefix(slot.site.currentSnapshotNo)
                    : undefined
                }
              />
            </>
          ) : (
            <span>尚无当前 Publication</span>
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
      <div className="text-muted-foreground rounded-xl border border-dashed border-border p-4 text-xs">
        <h3>站点槽位 {slot.slot}</h3>
        <p className="mt-3">暂无站点。前往发布站点创建或设置重点站点。</p>
      </div>
    );
  return (
    <Card className="gap-0 p-4 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-muted-foreground">
          站点槽位 {slot.slot}
        </span>
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-muted text-muted-foreground border border-border">
          <Icon name="lock" size={12} />
          暂无数据
        </span>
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
  const baseService = useMemo(
    () =>
      service ??
      (demoMode
        ? new FixtureOverviewService()
        : new HttpOverviewService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [service, demoMode],
  );
  const [overview, setOverview] = useState<OverviewService>(baseService);
  useEffect(() => setOverview(baseService), [baseService]);

  const [aggregate, setAggregate] = useState<OverviewAggregate | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  // 乱序响应守卫：重试或服务切换并发时，迟到的旧响应不得覆盖新状态。
  const loadSeq = React.useRef(0);

  // P8-T003: the Overview entry shows the complete governance marker count.
  // A failed read omits the count but keeps the navigable entry; it never
  // fabricates a zero or blocks the rest of the Overview.
  const governanceService = useMemo<GovernanceService>(
    () =>
      demoMode
        ? new FixtureGovernanceService()
        : new HttpGovernanceService(DEFAULT_API_BASE_URL),
    [demoMode],
  );
  const [governanceIssues, setGovernanceIssues] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void governanceService
      .list(currentProject.id, { limit: 1 })
      .then((result) => {
        if (live) setGovernanceIssues(result.summary.issues);
      })
      .catch(() => {
        if (live) setGovernanceIssues(null);
      });
    return () => {
      live = false;
    };
  }, [governanceService, currentProject.id]);

  // P3-T013 首次使用引导：十步状态按真实资源推导；暂停/跳过为浏览器本地
  // UI 偏好（非业务状态），推导失败只影响入口文案，不影响总览本身。
  const onboardingBaseService = useMemo<OnboardingService>(
    () =>
      demoMode
        ? new FixtureOnboardingService()
        : new HttpOnboardingService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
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

  const loadOnboarding = useCallback(async () => {
    const seq = ++onboardingSeq.current;
    try {
      const next = await onboardingBaseService.compute(currentProject.id);
      if (seq !== onboardingSeq.current) return;
      setOnboarding(next);
      setOnboardingFailed(false);
      setSkipped(prefs.skipped());
    } catch {
      if (seq === onboardingSeq.current) setOnboardingFailed(true);
    }
  }, [onboardingBaseService, currentProject.id, prefs]);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    try {
      const tagged = await overview.load(currentProject.id);
      if (seq !== loadSeq.current) return;
      setAggregate(tagged.value);
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setAggregate(null);
      setError(viewErrorFrom(err));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [overview, currentProject.id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (aggregate) void loadOnboarding();
  }, [aggregate, loadOnboarding]);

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
    if (onboardingFailed) void loadOnboarding();
  }, [demoMode, prefs, onboardingFailed, loadOnboarding]);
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
  const handleNavigate = useCallback(
    (route: string) => {
      window.location.hash = `/project/${currentProject.id}/${route}`;
    },
    [currentProject.id],
  );

  const navigate = useCallback(
    (route: string) => {
      window.location.hash = `/project/${currentProject.id}/${route}`;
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
      <div className="flex-1 flex flex-col bg-muted">
        <AsyncState
          state="error"
          error={error}
          title="无法打开项目总览"
          secondaryAction={{
            label: "重新登录",
            onClick: () => (window.location.hash = "#/login"),
          }}
          primaryAction={{ label: "重试加载", onClick: () => void load() }}
        />
      </div>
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
        onNavigate={handleNavigate}
        archived={aggregate.project.lifecycle === "archived"}
        demo={overview.demo}
      />
    );
  }

  const { project, counts, pendingReviews } = aggregate;
  const openReview = (item: PendingReviewItem) =>
    navigate(
      `documents?documentId=${encodeURIComponent(item.documentId)}&locale=${encodeURIComponent(item.locale)}&mode=review&revision=${item.reviewRevision}${overview.demo ? "&demo=editor" : ""}`,
    );

  return (
    <PageShell containerClassName="space-y-5">
      {/* 引导推导完成标记（无论入口是否可见）：供旅程/测试等待状态稳定 */}
      {panelAggregate !== null && (
        <span data-testid="onboarding-settled" aria-hidden="true" hidden />
      )}
      {/* 页头：项目名 + 真实上下文徽标 */}
      <PageHeader
        title={project.name}
        description="管理产品知识与发布站点"
        meta={<StatusBadge tone="neutral">{currentProject.code}</StatusBadge>}
        actions={
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>产品版本 {aggregate.defaultVersionKey ?? "未设置"}</span>
            <span>默认语言 {project.defaultLocale}</span>
            <span>当前角色 {roleLabel(project.authorization.role)}</span>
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
        <section
          aria-label="首次使用引导入口"
          data-testid="onboarding-entry"
          className="console-panel px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3"
        >
          <div className="min-w-0 flex-1">
            <h2 className="console-section-title flex items-center gap-2">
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
        </section>
      )}

      {/* 内容统计四卡（文档 / FAQ / API 定义 / 复用内容） */}
      <section
        aria-label="内容统计"
        className="grid grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4"
      >
        <ContentStatCard
          label="文档"
          testId="overview-stat-documents"
          value={counts.documents}
          onOpenAll={() => navigate("documents")}
        />
        <ContentStatCard label="FAQ" />
        <ContentStatCard label="API 定义" />
        <ContentStatCard
          label="复用内容"
          testId="overview-stat-snippets"
          value={counts.snippets}
          onOpenAll={() => navigate("snippets")}
        />
      </section>

      {/* 资源条：已冻结能力的真实计数 */}
      <section
        aria-label="资源统计"
        className="console-panel px-4 py-3 flex flex-wrap items-center gap-x-6 gap-y-2 tabular-nums"
      >
        <Button
          variant="ghost"
          size="sm"
          type="button"
          onClick={() => navigate("spaces")}
          className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground cursor-pointer"
        >
          <Icon
            name="folder_shared"
            size={15}
            className="text-muted-foreground"
          />
          知识空间
          <strong
            className="text-foreground"
            data-testid="overview-count-spaces"
          >
            {counts.spaces}
          </strong>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          onClick={() => navigate("assets")}
          className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground cursor-pointer"
        >
          <Icon name="perm_media" size={15} className="text-muted-foreground" />
          素材库
          <strong
            className="text-foreground"
            data-testid="overview-count-assets"
          >
            {counts.assets}
          </strong>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          onClick={() => navigate("versions")}
          className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground cursor-pointer"
        >
          <Icon name="layers" size={15} className="text-muted-foreground" />
          产品版本
          <strong
            className="text-foreground"
            data-testid="overview-count-versions"
          >
            {counts.versions}
          </strong>
        </Button>
      </section>

      {/* 发布站点：最多 3 个固定槽位，V1 显式未开放 */}
      <section aria-label="发布站点" className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="console-section-title flex items-center gap-2">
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
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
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
      <section
        aria-label="审核与治理"
        className="console-panel px-4 py-3 flex flex-wrap items-center gap-x-6 gap-y-2 tabular-nums"
      >
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Icon
            name="history_toggle_off"
            size={15}
            className="text-muted-foreground"
          />
          {pendingReviews.length > 0 ? (
            <>
              待审核修订
              <strong
                className="text-foreground"
                data-testid="overview-pending-count"
              >
                {pendingReviews.length}
              </strong>
              <span className="text-muted-foreground">（文档）</span>
            </>
          ) : (
            <span className="text-muted-foreground">暂无待审修订</span>
          )}
        </span>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          onClick={() =>
            (window.location.hash = `/project/${currentProject.id}/governance${demoMode ? "?demo=fixture" : ""}`)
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
      </section>

      {/* 我的待审：真实开放审核集合 */}
      <section aria-label="我的待审" className="console-panel">
        <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-2">
          <h2 className="console-section-title flex items-center gap-2">
            <Icon
              name="history_toggle_off"
              size={16}
              className="text-muted-foreground"
            />
            我的待审
          </h2>
          <span className="text-muted-foreground text-xs">
            按当前账号授权可见 · {pendingReviews.length} 项
          </span>
        </div>
        {pendingReviews.length === 0 ? (
          <AsyncState
            state="empty"
            icon="check_circle"
            title="暂无待审修订"
            description="当前可见范围内没有开放审核的文档修订；提审后的精确修订会出现在这里。"
          />
        ) : (
          <ul className="divide-y divide-border">
            {pendingReviews.map((item) => (
              <li
                key={`${item.documentId}/${item.locale}`}
                className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-foreground truncate">
                    {item.title}
                  </p>
                  <p className="text-muted-foreground text-xs mt-0.5 flex flex-wrap items-center gap-x-2">
                    <span>{item.locale}</span>
                    <span>·</span>
                    <span>
                      {aggregate.spaceNames.get(item.spaceId) ?? "未知空间"}
                    </span>
                    <span>·</span>
                    <span>修订 #{item.reviewRevision} 待审</span>
                    {item.approvedRevision !== null && (
                      <span>· 已批准基准 #{item.approvedRevision}</span>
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
      </section>
    </PageShell>
  );
};
