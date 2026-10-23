import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { Project } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { EditorDialog } from "../editor/EditorDialog.tsx";
import {
  ViewEmptyState,
  ViewErrorState,
  ViewSkeleton,
} from "../common/ListStates.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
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

interface ProjectOverviewViewProps {
  currentProject: Project;
  service?: OverviewService;
  /** Offline fixture mode (mirrors the editor's demo switch). */
  demo?: boolean;
}

/** 四张内容统计卡（原型 48767a8c 首行）：数字卡带查看全部，未开放卡只呈状态。 */
function ContentStatCard(props: {
  label: string;
  icon: string;
  testId?: string;
  value?: number;
  notOpenPhase?: number;
  onOpenAll?: () => void;
}) {
  return (
    <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col gap-2 min-w-0 shadow-2xs">
      <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
        <Icon name={props.icon} size={15} className="text-slate-400" />
        <span>{props.label}</span>
      </div>
      {props.value !== undefined ? (
        <div
          className="text-3xl font-bold tracking-tight text-slate-900 leading-none"
          data-testid={props.testId}
        >
          {props.value}
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          <span
            className="inline-flex items-center gap-1 self-start px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-500 border border-slate-200"
            title="模块未开放，无可用统计"
          >
            <Icon name="lock" size={12} />
            未开放
          </span>
          <span className="text-[11px] text-slate-400">
            Phase {props.notOpenPhase} 接入前不提供统计
          </span>
        </div>
      )}
      {props.onOpenAll ? (
        <button
          type="button"
          onClick={props.onOpenAll}
          className="self-start text-xs font-medium text-brand-700 hover:text-brand-800 flex items-center gap-0.5 cursor-pointer"
        >
          查看全部
          <Icon name="arrow_forward" size={13} />
        </button>
      ) : (
        <span className="text-xs text-slate-300 cursor-not-allowed select-none">
          查看全部
        </span>
      )}
    </div>
  );
}

/** 固定站点槽位：Phase 3 前只有显式未开放状态，没有伪发布数据。 */
function SiteSlotCard({
  slot,
  onOpen,
}: {
  slot: SiteSlotState;
  onOpen: (id: string) => void;
}) {
  if (slot.available)
    return (
      <div
        data-testid="overview-site"
        className="rounded-lg border border-slate-200 bg-white p-4 space-y-3"
      >
        <div className="flex justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-800 break-all">
            {slot.site.draft.name}
          </h3>
          <span className="text-xs text-brand-600 shrink-0">
            {slot.pinned ? "已固定" : "默认展示"}
          </span>
        </div>
        <p className="text-xs text-slate-500 break-all">
          {slot.site.draft.canonicalUrl || "未配置规范 URL"}
        </p>
        <p className="text-xs text-slate-500">
          {slot.site.draft.defaultLocale} ·{" "}
          {slot.site.draft.accessMode === "public" ? "公开草稿" : "受限草稿"}
        </p>
        <p className="text-xs text-slate-400">
          {slot.site.currentPublicationId ?? "尚无当前 Publication"}
        </p>
        <button
          className="text-xs text-brand-700"
          onClick={() => onOpen(slot.site.siteId)}
        >
          管理站点 →
        </button>
      </div>
    );
  if (slot.reason === "site_slot_empty")
    return (
      <div className="rounded-lg border border-dashed border-slate-300 p-4 text-xs text-slate-400">
        <h3>站点槽位 {slot.slot}</h3>
        <p className="mt-3">暂无站点。前往发布站点创建或设置重点站点。</p>
      </div>
    );
  return (
    <div className="bg-white/60 border border-dashed border-slate-300 rounded-lg p-4 flex flex-col gap-2 min-w-0">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-500">
          站点槽位 {slot.slot}
        </span>
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-500 border border-slate-200">
          <Icon name="lock" size={12} />
          未开放 · Phase {slot.phase}
        </span>
      </div>
      <p className="text-xs text-slate-400 leading-relaxed">
        站点管理与发布渠道将在 Phase 3 接入；总览最多固定 3 个重点站点（支持 Pin
        to Overview），接入前不显示任何站点或发布数据。
      </p>
    </div>
  );
}

export const ProjectOverviewView: React.FC<ProjectOverviewViewProps> = ({
  currentProject,
  service,
  demo = false,
}) => {
  const baseService = useMemo(
    () =>
      service ??
      (demo ? new FixtureOverviewService() : new HttpOverviewService()),
    [service, demo],
  );
  const [overview, setOverview] = useState<OverviewService>(baseService);
  useEffect(() => setOverview(baseService), [baseService]);

  const [aggregate, setAggregate] = useState<OverviewAggregate | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  // 乱序响应守卫：重试或服务切换并发时，迟到的旧响应不得覆盖新状态。
  const loadSeq = React.useRef(0);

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

  const navigate = useCallback(
    (route: string) => {
      window.location.hash = `/project/${currentProject.id}/${route}`;
    },
    [currentProject.id],
  );

  if (loading) {
    return <ViewSkeleton label="正在加载项目总览" />;
  }

  if (error && !aggregate) {
    return (
      <div className="flex-1 flex flex-col bg-slate-50/50">
        <ViewErrorState
          error={error}
          title="无法打开项目总览"
          onRetry={() => void load()}
          secondary={{
            label: "连接 Core API",
            onClick: () => setConnectOpen(true),
          }}
        />
        {connectOpen && (
          <EditorDialog
            title="连接 Core API"
            onClose={() => setConnectOpen(false)}
          >
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                const f = new FormData(event.currentTarget);
                setOverview(
                  new HttpOverviewService(String(f.get("base")), () => ({
                    Authorization: `Bearer ${String(f.get("token"))}`,
                  })),
                );
                setConnectOpen(false);
              }}
            >
              <p className="text-sm text-slate-500">
                凭证仅用于当前页面内存。聚合数据按当前项目上下文经正式契约加载。
              </p>
              <label className="block">
                API 地址
                <input
                  autoFocus
                  required
                  name="base"
                  defaultValue="/api/v1"
                  className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </label>
              <label className="block">
                Bearer 凭证
                <input
                  required
                  name="token"
                  type="password"
                  autoComplete="off"
                  className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </label>
              <button className="px-4 py-2 bg-brand-600 text-white rounded-lg text-xs font-semibold w-full">
                连接并加载
              </button>
            </form>
          </EditorDialog>
        )}
      </div>
    );
  }

  if (!aggregate) return null;

  const { project, counts, pendingReviews } = aggregate;
  const openReview = (item: PendingReviewItem) =>
    navigate(
      `documents?documentId=${encodeURIComponent(item.documentId)}&locale=${encodeURIComponent(item.locale)}&mode=review&revision=${item.reviewRevision}${overview.demo ? "&demo=editor" : ""}`,
    );

  return (
    <main className="flex-1 flex flex-col min-w-0 bg-slate-50 overflow-y-auto">
      <div className="p-6 max-w-7xl w-full mx-auto space-y-5">
        {/* 页头：项目名 + 真实上下文徽标 */}
        <header className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                {project.name}
              </h1>
              <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-mono text-slate-600 bg-slate-100 border border-slate-200">
                {currentProject.code}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              统一维护产品知识，并按渠道发布到不同站点。
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <span className="inline-flex items-center px-2 py-1 rounded text-[11px] font-medium bg-white text-slate-600 border border-slate-200">
              产品版本 {aggregate.defaultVersionKey ?? "未设置"}
            </span>
            <span className="inline-flex items-center px-2 py-1 rounded text-[11px] font-medium bg-white text-slate-600 border border-slate-200">
              默认语言 {project.defaultLocale}
            </span>
            <span className="inline-flex items-center px-2 py-1 rounded text-[11px] font-medium bg-brand-50 text-brand-700 border border-brand-200">
              当前角色 {roleLabel(project.authorization.role)}
            </span>
          </div>
        </header>

        {overview.demo && (
          <div className="px-3 py-2 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900">
            演示模式：以下为固定演示数据，非实时聚合；连接 Core API
            后按正式契约加载。
          </div>
        )}
        {project.lifecycle === "archived" && (
          <div className="px-3 py-2 bg-slate-100 border border-slate-300 rounded-lg text-xs text-slate-700 flex items-start gap-2">
            <Icon name="lock" size={14} className="shrink-0 mt-0.5" />
            <span>
              项目已归档：新建、编辑与新发布构建已冻结；以下为只读聚合，读取保持有效。
            </span>
          </div>
        )}

        {/* 内容统计四卡（文档 / FAQ / API 定义 / 复用内容） */}
        <section
          aria-label="内容统计"
          className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
        >
          <ContentStatCard
            label="文档"
            icon="article"
            testId="overview-stat-documents"
            value={counts.documents}
            onOpenAll={() => navigate("documents")}
          />
          <ContentStatCard label="FAQ" icon="quiz" notOpenPhase={5} />
          <ContentStatCard label="API 定义" icon="api" notOpenPhase={6} />
          <ContentStatCard
            label="复用内容"
            icon="auto_stories"
            testId="overview-stat-snippets"
            value={counts.snippets}
            onOpenAll={() => navigate("snippets")}
          />
        </section>

        {/* 资源条：已冻结能力的真实计数 */}
        <section
          aria-label="资源统计"
          className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center gap-x-6 gap-y-2 shadow-2xs"
        >
          <button
            type="button"
            onClick={() => navigate("spaces")}
            className="flex items-center gap-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
          >
            <Icon name="folder_shared" size={15} className="text-slate-400" />
            知识空间
            <strong
              className="text-slate-900"
              data-testid="overview-count-spaces"
            >
              {counts.spaces}
            </strong>
          </button>
          <button
            type="button"
            onClick={() => navigate("assets")}
            className="flex items-center gap-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
          >
            <Icon name="perm_media" size={15} className="text-slate-400" />
            素材库
            <strong
              className="text-slate-900"
              data-testid="overview-count-assets"
            >
              {counts.assets}
            </strong>
          </button>
          <button
            type="button"
            onClick={() => navigate("versions")}
            className="flex items-center gap-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
          >
            <Icon name="layers" size={15} className="text-slate-400" />
            产品版本
            <strong
              className="text-slate-900"
              data-testid="overview-count-versions"
            >
              {counts.versions}
            </strong>
          </button>
        </section>

        {/* 发布站点：最多 3 个固定槽位，V1 显式未开放 */}
        <section aria-label="发布站点" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-800 flex items-center gap-1.5">
              <Icon name="public" size={16} className="text-brand-600" />
              发布站点
            </h2>
            <button
              type="button"
              onClick={() => navigate("sites")}
              className="text-xs font-medium text-brand-700 hover:text-brand-800 flex items-center gap-0.5 cursor-pointer"
            >
              查看全部站点
              <Icon name="arrow_forward" size={13} />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {aggregate.sites.map((slot) => (
              <SiteSlotCard
                key={slot.slot}
                slot={slot}
                onOpen={(id) =>
                  navigate(`sites?siteId=${encodeURIComponent(id)}`)
                }
              />
            ))}
          </div>
        </section>

        {/* 审核与治理摘要条 */}
        <section
          aria-label="审核与治理"
          className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center gap-x-6 gap-y-2 shadow-2xs"
        >
          <span className="flex items-center gap-1.5 text-xs text-slate-600">
            <Icon
              name="history_toggle_off"
              size={15}
              className="text-slate-400"
            />
            {pendingReviews.length > 0 ? (
              <>
                待审核修订
                <strong
                  className="text-slate-900"
                  data-testid="overview-pending-count"
                >
                  {pendingReviews.length}
                </strong>
                <span className="text-slate-400">（文档）</span>
              </>
            ) : (
              <span className="text-slate-500">暂无待审修订</span>
            )}
          </span>
          <span className="flex items-center gap-1.5 text-xs text-slate-400">
            <Icon name="verified_user" size={15} />
            内容治理
            <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-500 border border-slate-200">
              未开放 · Phase 8
            </span>
          </span>
          <button
            type="button"
            onClick={() => navigate("members")}
            className="ml-auto flex items-center gap-1 text-xs font-medium text-brand-700 hover:text-brand-800 cursor-pointer"
          >
            <Icon name="groups" size={15} />
            成员与权限
            <Icon name="arrow_forward" size={13} />
          </button>
        </section>

        {/* 我的待审：真实开放审核集合 */}
        <section
          aria-label="我的待审"
          className="bg-white border border-slate-200 rounded-lg shadow-2xs"
        >
          <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-800 flex items-center gap-1.5">
              <Icon
                name="history_toggle_off"
                size={16}
                className="text-brand-600"
              />
              我的待审
            </h2>
            <span className="text-xs text-slate-400">
              按当前账号授权可见 · {pendingReviews.length} 项
            </span>
          </div>
          {pendingReviews.length === 0 ? (
            <ViewEmptyState
              icon="check_circle"
              title="暂无待审修订"
              hint="当前可见范围内没有开放审核的文档修订；提审后的精确修订会出现在这里。"
            />
          ) : (
            <ul className="divide-y divide-slate-100">
              {pendingReviews.map((item) => (
                <li
                  key={`${item.documentId}/${item.locale}`}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-slate-800 truncate">
                      {item.title}
                    </p>
                    <p className="text-xs text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2">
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
                  <button
                    type="button"
                    onClick={() => openReview(item)}
                    className="self-start sm:self-auto px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer shrink-0"
                  >
                    打开审阅
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
};
