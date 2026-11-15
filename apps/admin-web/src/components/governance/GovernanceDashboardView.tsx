/**
 * P8-T003 project governance dashboard.
 *
 * Design source: approved content-governance prototype
 * eaa393f4f38e4888bb7c00324eda484a and the corrected Project Overview
 * 48767a8c08654052b7a7f1d3e6bee3e4. The list is a read-only derived view over
 * P8-T001 metadata and P8-T002 health; "发起复核" opens the existing editor
 * submit-confirmation path and never creates a ticket, workflow, auto-unpublish
 * or direct Publication change.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { Project, SpaceItem } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import {
  ViewEmptyState,
  ViewErrorState,
  ViewNoResults,
  ViewSkeleton,
} from "../common/ListStates.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http.ts";
import {
  DefaultDocumentService,
  HttpDocumentService,
  type DocumentService,
} from "../../services/documentService.ts";
import {
  FixtureTeamService,
  HttpTeamService,
  type CoreProjectMember,
  type TeamService,
} from "../../services/teamService.ts";
import {
  FixtureGovernanceService,
  HttpGovernanceService,
} from "../../services/governanceService.ts";
import {
  GOVERNANCE_EDITORIAL_LABEL,
  GOVERNANCE_ISSUE_LABEL,
  GOVERNANCE_ISSUE_SHORT_LABEL,
  GOVERNANCE_SORT_LABEL,
  governanceMarkers,
  governanceMarkerTone,
  type CoreGovernanceDocument,
  type CoreProjectGovernance,
  type GovernanceEditorialState,
  type GovernanceIssueType,
  type GovernanceQuery,
  type GovernanceService,
  type GovernanceSort,
} from "../../services/governanceModel.ts";
import type { DocumentHealth } from "../../services/editorService.ts";

interface GovernanceDashboardViewProps {
  currentProject: Project;
  demo?: boolean;
  scenario?: string;
  service?: GovernanceService;
}

type IssueFilter = GovernanceIssueType | "all";
type StateFilter = GovernanceEditorialState | "all";
type OwnerFilter = string; // "all" | "unassigned" | member id
type SpaceFilter = string; // "all" | space id

interface GovernanceFilters {
  issueType: IssueFilter;
  spaceId: SpaceFilter;
  owner: OwnerFilter;
  editorialState: StateFilter;
  sort: GovernanceSort;
}

const DEFAULT_FILTERS: GovernanceFilters = {
  issueType: "all",
  spaceId: "all",
  owner: "all",
  editorialState: "all",
  sort: "urgency",
};

const ISSUE_ORDER: GovernanceIssueType[] = [
  "needs_review",
  "expired",
  "broken",
  "unassigned",
];

const toneClass: Record<ReturnType<typeof governanceMarkerTone>, string> = {
  danger: "bg-rose-50 text-rose-700 border-rose-200",
  warning: "bg-amber-50 text-amber-800 border-amber-300",
  info: "bg-sky-50 text-sky-700 border-sky-200",
  neutral: "bg-slate-100 text-slate-600 border-slate-200",
};

const healthReasonLabel: Record<string, string> = {
  target_unavailable: "目标不可用或不可见",
  target_archived: "目标已归档",
  target_locale_missing: "目标缺少该语言版本",
  target_unapproved: "目标尚未批准",
  anchor_missing: "锚点不存在",
  revision_missing: "修订不存在",
  revision_unapproved: "修订未批准",
  revision_invalid: "修订无效",
  asset_missing: "素材不存在",
  operation_missing: "接口操作不存在",
  external_not_checked: "外链未校验",
};

const healthReferenceLabel: Record<string, string> = {
  document_reference: "文档引用",
  snippet_reference: "片段引用",
  asset_reference: "素材引用",
  api_reference: "接口引用",
  block_link: "文档锚点",
  external_link: "外链",
};

function healthContextLabel(
  context: DocumentHealth["contexts"][number],
): string {
  return context.kind === "working_copy"
    ? `当前草稿 · ${context.locale}`
    : `Revision #${context.revision ?? "?"} · ${context.locale}`;
}

function MarkerBadge({ marker }: { marker: GovernanceIssueType }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium ${toneClass[governanceMarkerTone(marker)]}`}
    >
      {GOVERNANCE_ISSUE_SHORT_LABEL[marker]}
    </span>
  );
}

function SummaryCard(props: {
  marker: GovernanceIssueType;
  count: number;
  description: string;
  icon: string;
  onSelect: () => void;
  active: boolean;
}) {
  return (
    <button
      type="button"
      data-testid={`governance-summary-${props.marker}`}
      aria-pressed={props.active}
      onClick={props.onSelect}
      className={`console-panel flex min-w-0 flex-col gap-1 p-4 text-left transition-colors hover:bg-[var(--console-hover)] ${
        props.active ? "ring-1 ring-[var(--console-accent)]" : ""
      }`}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="console-muted text-[13px]">
          {GOVERNANCE_ISSUE_LABEL[props.marker]}
        </span>
        <Icon name={props.icon} size={16} className="console-muted" />
      </span>
      <span
        data-testid={`governance-summary-${props.marker}-count`}
        className="text-[28px] leading-9 font-semibold tabular-nums text-[var(--console-ink)]"
      >
        {props.count}
      </span>
      <span className="console-muted text-xs leading-relaxed">
        {props.description}
      </span>
    </button>
  );
}

function GovernanceRow(props: {
  document: CoreGovernanceDocument;
  spaceName: string;
  ownerName: string;
  expanded: boolean;
  health:
    | { loading: boolean; value?: DocumentHealth; error?: ViewError }
    | undefined;
  onToggle: () => void;
  onRetryHealth: () => void;
  onOpen: (locale: string, extra?: { blockId?: string }) => void;
  onReview: (locale: string) => void;
}) {
  const { document } = props;
  const variants = document.variants;
  const primary = variants[0];
  const markers = governanceMarkers(document);
  const reviewable = variants.find(
    (variant) => variant.editorialState !== "archived",
  );
  return (
    <li
      className="px-4 py-3"
      data-testid={`governance-row-${document.documentId}`}
    >
      <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Icon name="description" size={15} className="console-muted" />
            <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-800">
              {primary?.title ?? document.documentId}
            </h3>
            <div className="flex flex-wrap items-center gap-1">
              {markers.map((marker) => (
                <MarkerBadge key={marker} marker={marker} />
              ))}
            </div>
          </div>
          <p className="console-muted mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span>负责人：{props.ownerName}</span>
            <span>·</span>
            <span>空间：{props.spaceName}</span>
            <span>·</span>
            <span>复审日：{document.reviewDate ?? "未设置"}</span>
            <span>·</span>
            <span>过期日：{document.expirationDate ?? "未设置"}</span>
            {document.brokenReferences > 0 && (
              <>
                <span>·</span>
                <span className="text-amber-700">
                  {document.brokenReferences} 处坏链
                </span>
              </>
            )}
            {document.unverifiedReferences > 0 && (
              <>
                <span>·</span>
                <span>{document.unverifiedReferences} 条外链未校验</span>
              </>
            )}
          </p>
          <p className="console-muted mt-1 text-xs">
            {variants.map((variant) => (
              <span key={variant.locale} className="mr-3 inline-flex gap-1">
                <span>{variant.locale}</span>
                <span>
                  {GOVERNANCE_EDITORIAL_LABEL[variant.editorialState]}
                </span>
                {variant.approvedRevision !== null && (
                  <span>· 已批准 #{variant.approvedRevision}</span>
                )}
                {variant.reviewRevision !== null && (
                  <span>· 审核中 #{variant.reviewRevision}</span>
                )}
              </span>
            ))}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 lg:justify-end">
          <button
            type="button"
            className="console-button"
            aria-expanded={props.expanded}
            aria-controls={`governance-detail-${document.documentId}`}
            onClick={props.onToggle}
          >
            隐患详情
          </button>
          <button
            type="button"
            className="console-button"
            onClick={() => primary && props.onOpen(primary.locale)}
          >
            打开文档
          </button>
          <button
            type="button"
            className="console-button console-button-primary"
            disabled={!reviewable}
            title={
              reviewable ? undefined : "所有语言变体均已归档，不能发起复核"
            }
            onClick={() => reviewable && props.onReview(reviewable.locale)}
          >
            发起复核
          </button>
        </div>
      </div>
      {props.expanded && (
        <div
          id={`governance-detail-${document.documentId}`}
          className="mt-3 rounded-lg border border-[var(--console-line)] bg-[var(--console-hover)]/40 p-3"
        >
          <div className="grid gap-3 lg:grid-cols-2">
            <div>
              <h4 className="text-xs font-semibold text-slate-700">治理详情</h4>
              <dl className="console-muted mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                <dt>负责人</dt>
                <dd>{props.ownerName}</dd>
                <dt>复审日</dt>
                <dd>{document.reviewDate ?? "未设置"}</dd>
                <dt>过期日</dt>
                <dd>{document.expirationDate ?? "未设置"}</dd>
                <dt>坏链引用</dt>
                <dd>{document.brokenReferences}</dd>
                <dt>外链未校验</dt>
                <dd>{document.unverifiedReferences}</dd>
              </dl>
              <h4 className="mt-3 text-xs font-semibold text-slate-700">
                语言变体
              </h4>
              <ul className="mt-1 space-y-1">
                {variants.map((variant) => (
                  <li
                    key={variant.locale}
                    className="flex flex-wrap items-center gap-2 text-xs"
                  >
                    <span className="font-medium text-slate-700">
                      {variant.locale}
                    </span>
                    <span className="console-muted">
                      {GOVERNANCE_EDITORIAL_LABEL[variant.editorialState]}
                    </span>
                    <button
                      type="button"
                      className="text-brand-700 hover:underline"
                      onClick={() => props.onOpen(variant.locale)}
                    >
                      打开
                    </button>
                    <button
                      type="button"
                      className="text-brand-700 hover:underline disabled:opacity-50"
                      disabled={variant.editorialState === "archived"}
                      onClick={() => props.onReview(variant.locale)}
                    >
                      发起复核
                    </button>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h4 className="text-xs font-semibold text-slate-700">
                依赖健康（当前草稿与当前 Revision）
              </h4>
              {props.health?.loading && (
                <p className="console-muted mt-2 text-xs" role="status">
                  正在检测依赖健康…
                </p>
              )}
              {props.health?.error && (
                <div className="mt-2 text-xs" role="alert">
                  <p>{props.health.error.message}</p>
                  <button
                    type="button"
                    className="mt-1 text-brand-700 hover:underline"
                    onClick={props.onRetryHealth}
                  >
                    重试检测
                  </button>
                </div>
              )}
              {props.health?.value && (
                <div className="mt-2 space-y-2">
                  {props.health.value.contexts.map((context) => (
                    <div
                      key={`${context.kind}-${context.locale}-${context.revision ?? ""}`}
                      className="rounded border border-[var(--console-line)] bg-white p-2"
                    >
                      <p className="text-[11px] font-medium text-slate-600">
                        {healthContextLabel(context)} · {context.summary.broken}{" "}
                        坏链
                        {context.summary.unverified > 0
                          ? ` · ${context.summary.unverified} 未校验`
                          : ""}
                      </p>
                      {context.issues.length === 0 ? (
                        <p className="console-muted mt-1 text-[11px]">
                          引用均可解析
                        </p>
                      ) : (
                        <ul className="mt-1 space-y-1">
                          {context.issues.map((issue) => (
                            <li
                              key={`${context.kind}-${context.locale}-${issue.pointer}`}
                              className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]"
                            >
                              <span
                                className={
                                  issue.status === "broken"
                                    ? "text-rose-700"
                                    : "text-slate-500"
                                }
                              >
                                {issue.status === "broken" ? "坏链" : "未校验"}
                              </span>
                              <span>
                                {healthReferenceLabel[issue.referenceType] ??
                                  issue.referenceType}
                              </span>
                              <span className="console-muted break-all">
                                {issue.targetId}
                              </span>
                              <span className="text-slate-600">
                                {healthReasonLabel[issue.reason] ??
                                  issue.reason}
                              </span>
                              <span className="console-muted font-mono">
                                {issue.blockId || issue.pointer}
                              </span>
                              {issue.blockId && (
                                <button
                                  type="button"
                                  className="text-brand-700 hover:underline"
                                  onClick={() =>
                                    props.onOpen(context.locale, {
                                      blockId: issue.blockId,
                                    })
                                  }
                                >
                                  定位
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                      {context.issuesTruncated && (
                        <p className="mt-1 text-[11px] text-amber-700">
                          仅显示前 200 条，计数仍为完整值
                        </p>
                      )}
                    </div>
                  ))}
                  {props.health.value.summary.unverified > 0 && (
                    <p className="console-muted text-[11px]">
                      外链只标记“未校验”，不做联网探测，不计入坏链。
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
          <p className="console-muted mt-3 border-t border-[var(--console-line)] pt-2 text-[11px]">
            治理标记只用于筛选与展示，不改变编校状态、Revision 或当前线上
            Publication；线上站点继续使用其固定快照。
          </p>
        </div>
      )}
    </li>
  );
}

export const GovernanceDashboardView: React.FC<
  GovernanceDashboardViewProps
> = ({ currentProject, demo = false, scenario = "", service }) => {
  const baseService = useMemo<GovernanceService>(
    () =>
      service ??
      (demo
        ? new FixtureGovernanceService(scenario)
        : new HttpGovernanceService(DEFAULT_API_BASE_URL)),
    [service, demo, scenario],
  );
  const [governance, setGovernance] = useState<GovernanceService>(baseService);
  useEffect(() => setGovernance(baseService), [baseService]);

  const baseDocumentService = useMemo<DocumentService>(
    () =>
      demo
        ? new DefaultDocumentService()
        : new HttpDocumentService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demo],
  );
  const baseTeamService = useMemo<TeamService>(
    () =>
      demo
        ? new FixtureTeamService()
        : new HttpTeamService(DEFAULT_API_BASE_URL),
    [demo],
  );

  const [filters, setFilters] = useState<GovernanceFilters>(DEFAULT_FILTERS);
  const [items, setItems] = useState<CoreGovernanceDocument[]>([]);
  const [data, setData] = useState<CoreProjectGovernance | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<ViewError | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<ViewError | null>(null);
  const [spaces, setSpaces] = useState<SpaceItem[]>([]);
  const [members, setMembers] = useState<CoreProjectMember[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [health, setHealth] = useState<
    Record<
      string,
      { loading: boolean; value?: DocumentHealth; error?: ViewError }
    >
  >({});
  const loadSeq = React.useRef(0);

  const query = useMemo<GovernanceQuery>(
    () => ({
      ...(filters.issueType !== "all"
        ? { issueType: [filters.issueType] }
        : {}),
      ...(filters.spaceId !== "all" ? { spaceId: filters.spaceId } : {}),
      ...(filters.owner !== "all" ? { ownerUserId: filters.owner } : {}),
      ...(filters.editorialState !== "all"
        ? { editorialState: filters.editorialState }
        : {}),
      sort: filters.sort,
      limit: 25,
    }),
    [filters],
  );

  useEffect(() => {
    let live = true;
    void Promise.allSettled([
      baseDocumentService.listSpaces(currentProject.id),
      baseTeamService.listProjectMembers(currentProject.id, { limit: 100 }),
    ]).then(([spaceResult, memberResult]) => {
      if (!live) return;
      if (spaceResult.status === "fulfilled") setSpaces(spaceResult.value);
      if (memberResult.status === "fulfilled")
        setMembers(memberResult.value.items);
    });
    return () => {
      live = false;
    };
  }, [baseDocumentService, baseTeamService, currentProject.id]);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    setLoadMoreError(null);
    setExpanded(null);
    try {
      const next = await governance.list(currentProject.id, query);
      if (seq !== loadSeq.current) return;
      setData(next);
      setItems(next.items);
      setHealth({});
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setData(null);
      setItems([]);
      setError(viewErrorFrom(err));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [governance, currentProject.id, query]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = useCallback(async () => {
    if (!data?.nextCursor || loadingMore) return;
    const seq = loadSeq.current;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const next = await governance.list(currentProject.id, {
        ...query,
        cursor: data.nextCursor,
      });
      if (seq !== loadSeq.current) return;
      setItems((current) => [...current, ...next.items]);
      setData((current) =>
        current
          ? { ...current, nextCursor: next.nextCursor, total: next.total }
          : next,
      );
    } catch (err) {
      if (seq === loadSeq.current) setLoadMoreError(viewErrorFrom(err));
    } finally {
      if (seq === loadSeq.current) setLoadingMore(false);
    }
  }, [data, governance, currentProject.id, query, loadingMore]);

  const loadHealth = useCallback(
    async (documentId: string) => {
      setHealth((current) => ({
        ...current,
        [documentId]: { loading: true },
      }));
      try {
        const value = await governance.getHealth(documentId);
        setHealth((current) => ({
          ...current,
          [documentId]: { loading: false, value },
        }));
      } catch (err) {
        setHealth((current) => ({
          ...current,
          [documentId]: { loading: false, error: viewErrorFrom(err) },
        }));
      }
    },
    [governance],
  );

  const toggle = (documentId: string) => {
    if (expanded === documentId) {
      setExpanded(null);
      return;
    }
    setExpanded(documentId);
    if (!health[documentId] || health[documentId].error)
      void loadHealth(documentId);
  };

  const openDocument = (
    documentId: string,
    locale: string,
    extra: { blockId?: string; review?: boolean } = {},
  ) => {
    const params = new URLSearchParams({
      documentId,
      locale,
    });
    if (demo) params.set("demo", "editor");
    if (extra.blockId) params.set("blockId", extra.blockId);
    if (extra.review) params.set("intent", "governance_review");
    window.location.hash = `/project/${encodeURIComponent(currentProject.id)}/documents?${params.toString()}`;
  };

  const spaceName = (spaceId: string) =>
    spaces.find((space) => space.id === spaceId)?.name ?? spaceId;
  const ownerName = (ownerUserId: string | null) =>
    ownerUserId === null
      ? "未指派负责人"
      : (members.find((member) => member.userId === ownerUserId)?.displayName ??
        ownerUserId);

  const filtered = Object.entries(filters).some(([key, value]) => {
    if (key === "sort") return value !== "urgency";
    return value !== "all";
  });
  const reset = () => setFilters(DEFAULT_FILTERS);

  if (loading) {
    return <ViewSkeleton label="正在加载内容治理" />;
  }
  if (error && !data) {
    return (
      <main className="console-palette flex flex-1 flex-col bg-slate-50/50">
        <ViewErrorState
          error={error}
          title="无法打开内容治理"
          onRetry={() => void load()}
          secondary={{
            label: "返回项目总览",
            onClick: () =>
              (window.location.hash = `/project/${currentProject.id}/overview`),
          }}
        />
      </main>
    );
  }
  if (!data) return null;

  const summary = data.summary;
  const hasAffected = summary.affectedDocuments > 0;
  const countFor = (marker: GovernanceIssueType) => {
    switch (marker) {
      case "needs_review":
        return summary.needsReview;
      case "expired":
        return summary.expired;
      case "broken":
        return summary.broken;
      case "unassigned":
        return summary.unassignedOwner;
    }
  };
  const activeIssue = filters.issueType === "all" ? null : filters.issueType;

  return (
    <main className="console-palette flex-1 min-w-0 overflow-auto bg-slate-50/50 p-4 sm:p-6 lg:p-8">
      <div className="mx-auto w-full max-w-5xl space-y-4">
        <header className="space-y-1">
          <button
            type="button"
            className="console-muted text-xs hover:text-slate-700"
            onClick={() =>
              (window.location.hash = `/project/${currentProject.id}/overview`)
            }
          >
            ← 项目态势仪表盘 / 项目总览
          </button>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-2xl font-semibold text-[var(--console-ink)]">
                内容治理
              </h1>
              <p className="console-muted mt-1 max-w-3xl text-[13px] leading-relaxed">
                监控 {currentProject.name}{" "}
                项目内知识资产的时效性、依赖引用与规范健康度。治理标记独立于编校审批状态，不影响当前已激活的线上发布。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="console-muted">
                评估日 {data.evaluatedOn}（UTC，实时派生）
              </span>
              <button
                type="button"
                className="console-button"
                disabled={loading}
                onClick={() => void load()}
              >
                重新巡检
              </button>
            </div>
          </div>
        </header>

        <section
          aria-label="治理计数"
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
        >
          <SummaryCard
            marker="needs_review"
            count={summary.needsReview}
            description="复审日已到，需要确认内容仍然适用。"
            icon="event_repeat"
            active={activeIssue === "needs_review"}
            onSelect={() =>
              setFilters((current) => ({
                ...current,
                issueType:
                  current.issueType === "needs_review" ? "all" : "needs_review",
              }))
            }
          />
          <SummaryCard
            marker="expired"
            count={summary.expired}
            description="已超过内容有效期截止日，请评估续期或归档。"
            icon="event_busy"
            active={activeIssue === "expired"}
            onSelect={() =>
              setFilters((current) => ({
                ...current,
                issueType: current.issueType === "expired" ? "all" : "expired",
              }))
            }
          />
          <SummaryCard
            marker="broken"
            count={summary.broken}
            description="当前内容存在无法解析的文档、片段、素材或接口引用。"
            icon="link_off"
            active={activeIssue === "broken"}
            onSelect={() =>
              setFilters((current) => ({
                ...current,
                issueType: current.issueType === "broken" ? "all" : "broken",
              }))
            }
          />
          <SummaryCard
            marker="unassigned"
            count={summary.unassignedOwner}
            description="尚未指定负责人，建议在编辑器中补齐治理信息。"
            icon="person_search"
            active={activeIssue === "unassigned"}
            onSelect={() =>
              setFilters((current) => ({
                ...current,
                issueType:
                  current.issueType === "unassigned" ? "all" : "unassigned",
              }))
            }
          />
        </section>

        <p className="console-muted text-xs leading-relaxed">
          共 <strong className="text-slate-800">{summary.issues}</strong>{" "}
          项治理标记，涉及{" "}
          <strong className="text-slate-800">
            {summary.affectedDocuments}
          </strong>{" "}
          篇知识资产；当前可见文档{" "}
          <strong className="text-slate-800">{summary.documents}</strong>{" "}
          篇。单篇文档可同时命中多个标记，因此标记数可大于文档数。 坏链引用{" "}
          {summary.brokenReferences} 处，外链未校验{" "}
          {summary.unverifiedReferences} 条（不计入坏链）。
        </p>

        <section aria-label="治理筛选" className="console-panel space-y-3 p-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-xs">
              <span className="console-muted">隐患类型</span>
              <select
                data-testid="governance-filter-issue"
                className="console-input"
                value={filters.issueType}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    issueType: event.target.value as IssueFilter,
                  }))
                }
              >
                <option value="all">全部隐患（{summary.issues}）</option>
                {ISSUE_ORDER.map((marker) => (
                  <option key={marker} value={marker}>
                    {GOVERNANCE_ISSUE_LABEL[marker]}（{countFor(marker)}）
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="console-muted">所在空间</span>
              <select
                data-testid="governance-filter-space"
                className="console-input"
                value={filters.spaceId}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    spaceId: event.target.value,
                  }))
                }
              >
                <option value="all">全部空间</option>
                {spaces.map((space) => (
                  <option key={space.id} value={space.id}>
                    {space.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="console-muted">编校状态</span>
              <select
                data-testid="governance-filter-state"
                className="console-input"
                value={filters.editorialState}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    editorialState: event.target.value as StateFilter,
                  }))
                }
              >
                <option value="all">全部状态</option>
                {(
                  Object.keys(
                    GOVERNANCE_EDITORIAL_LABEL,
                  ) as GovernanceEditorialState[]
                ).map((state) => (
                  <option key={state} value={state}>
                    {GOVERNANCE_EDITORIAL_LABEL[state]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="console-muted">负责人</span>
              <select
                data-testid="governance-filter-owner"
                className="console-input"
                value={filters.owner}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    owner: event.target.value,
                  }))
                }
              >
                <option value="all">全部人员</option>
                <option value="unassigned">未指派负责人</option>
                {members.map((member) => (
                  <option key={member.userId} value={member.userId}>
                    {member.displayName}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="console-muted">排序</span>
              <select
                data-testid="governance-filter-sort"
                className="console-input"
                value={filters.sort}
                onChange={(event) =>
                  setFilters((current) => ({
                    ...current,
                    sort: event.target.value as GovernanceSort,
                  }))
                }
              >
                {(Object.keys(GOVERNANCE_SORT_LABEL) as GovernanceSort[]).map(
                  (sort) => (
                    <option key={sort} value={sort}>
                      {GOVERNANCE_SORT_LABEL[sort]}
                    </option>
                  ),
                )}
              </select>
            </label>
            <button
              type="button"
              className="console-button"
              onClick={reset}
              disabled={!filtered}
            >
              清除筛选
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="console-muted text-xs">快捷筛选：</span>
            {ISSUE_ORDER.map((marker) => (
              <button
                key={marker}
                type="button"
                className="console-button"
                aria-pressed={filters.issueType === marker}
                onClick={() =>
                  setFilters((current) => ({
                    ...current,
                    issueType: current.issueType === marker ? "all" : marker,
                  }))
                }
              >
                {GOVERNANCE_ISSUE_SHORT_LABEL[marker]}（{countFor(marker)}）
              </button>
            ))}
          </div>
        </section>

        <section aria-label="治理清单" className="console-panel">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--console-line)] px-4 py-3">
            <h2 className="console-section-title">治理清单</h2>
            <span className="console-muted text-xs">
              筛选结果 {data.total} 篇
              {items.length < data.total ? ` · 已显示 ${items.length}` : ""}
            </span>
          </div>
          {!hasAffected ? (
            <ViewEmptyState
              icon="check_circle"
              title="当前可见范围内没有治理问题"
              hint="未发现到期复审、过期、坏链或未指派负责人的文档。治理标记会随元数据与当前引用实时派生。"
            />
          ) : data.total === 0 ? (
            <ViewNoResults
              title="没有符合筛选条件的治理问题"
              hint="当前筛选组合下没有命中项；可清除筛选查看全部隐患。"
              onReset={reset}
              resetLabel="清除筛选条件"
            />
          ) : (
            <>
              <ul className="divide-y divide-[var(--console-line)]">
                {items.map((document) => (
                  <GovernanceRow
                    key={document.documentId}
                    document={document}
                    spaceName={spaceName(document.spaceId)}
                    ownerName={ownerName(document.ownerUserId)}
                    expanded={expanded === document.documentId}
                    health={health[document.documentId]}
                    onToggle={() => toggle(document.documentId)}
                    onRetryHealth={() => void loadHealth(document.documentId)}
                    onOpen={(locale, extra) =>
                      openDocument(document.documentId, locale, extra)
                    }
                    onReview={(locale) =>
                      openDocument(document.documentId, locale, {
                        review: true,
                      })
                    }
                  />
                ))}
              </ul>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--console-line)] px-4 py-3">
                <span className="console-muted text-xs">
                  已显示 {items.length} / {data.total} 篇
                </span>
                {data.nextCursor ? (
                  <button
                    type="button"
                    className="console-button"
                    aria-busy={loadingMore}
                    disabled={loadingMore}
                    onClick={() => void loadMore()}
                  >
                    {loadingMore ? "正在加载…" : "加载更多"}
                  </button>
                ) : (
                  <span className="console-muted text-xs">已到最后一页</span>
                )}
              </div>
            </>
          )}
          {loadMoreError && (
            <p role="alert" className="px-4 pb-3 text-xs text-rose-700">
              {loadMoreError.message}
              <button
                type="button"
                className="ml-2 text-brand-700 hover:underline"
                onClick={() => void loadMore()}
              >
                重试
              </button>
            </p>
          )}
        </section>

        <p className="console-muted text-[11px] leading-relaxed">
          检测上下文：每个语言的当前草稿，以及当前审核中/已批准的精确
          Revision；不扫描不再属于当前上下文的历史修订。外链不做联网探测。归档
          Project / Space / Document
          仍可读取治理清单，但编辑器写入与提审按既有归档规则拒绝。
        </p>
      </div>
    </main>
  );
};
