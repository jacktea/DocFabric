import { SelectControl } from "../patterns/SelectControl.tsx";
import {
  CopyableId,
  PageHeader,
  PageShell,
  Section,
  StatusBadge,
  formatTruncatedId,
} from "../patterns/index.ts";
import { ConsoleIcon as Icon, Button, Label } from "@docfabric/ui";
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
import { AsyncState } from "../patterns/AsyncState.tsx";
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
  const tone = governanceMarkerTone(marker);
  return (
    <StatusBadge tone={tone}>
      {GOVERNANCE_ISSUE_SHORT_LABEL[marker]}
    </StatusBadge>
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
    <Button
      variant="ghost"
      type="button"
      data-testid={`governance-summary-${props.marker}`}
      aria-pressed={props.active}
      onClick={props.onSelect}
      className={`h-auto min-w-0 flex-col items-start gap-1 whitespace-normal border-border bg-card p-4 text-left shadow-xs hover:bg-secondary ${
        props.active ? "ring-1 ring-ring" : ""
      }`}
    >
      <span className="flex w-full items-center justify-between gap-2">
        <span className="text-muted-foreground text-[13px]">
          {GOVERNANCE_ISSUE_LABEL[props.marker]}
        </span>
        <Icon name={props.icon} size={16} className="text-muted-foreground" />
      </span>
      <span
        data-testid={`governance-summary-${props.marker}-count`}
        className="text-[28px] leading-9 font-semibold tabular-nums text-foreground"
      >
        {props.count}
      </span>
      <span className="text-muted-foreground text-xs leading-relaxed">
        {props.description}
      </span>
    </Button>
  );
}

function GovernanceRow(props: {
  document: CoreGovernanceDocument;
  spaceName: string;
  ownerName: string;
  expanded: boolean;
  health:
    { loading: boolean; value?: DocumentHealth; error?: ViewError } | undefined;
  onToggle: () => void;
  onRetryHealth: () => void;
  onOpen: (
    locale: string,
    extra?: {
      blockId?: string;
      /** P8-T008: inline target context for the editor's inline highlight. */
      referenceType?: string;
      targetId?: string;
      anchor?: string | null;
    },
  ) => void;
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
            <Icon
              name="description"
              size={15}
              className="text-muted-foreground"
            />
            <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
              {primary?.title ?? document.documentId}
            </h3>
            <div className="flex flex-wrap items-center gap-1">
              {markers.map((marker) => (
                <MarkerBadge key={marker} marker={marker} />
              ))}
            </div>
          </div>
          <p className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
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
                <span className="text-warning-surface-foreground">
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
          <p className="text-muted-foreground mt-1 text-xs">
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
          <Button
            variant="outline"
            size="sm"
            type="button"
            aria-expanded={props.expanded}
            aria-controls={`governance-detail-${document.documentId}`}
            onClick={props.onToggle}
          >
            隐患详情
          </Button>
          <Button
            variant="outline"
            size="sm"
            type="button"
            onClick={() => primary && props.onOpen(primary.locale)}
          >
            打开文档
          </Button>
          <Button
            size="sm"
            type="button"
            disabled={!reviewable}
            title={
              reviewable ? undefined : "所有语言变体均已归档，不能发起复核"
            }
            onClick={() => reviewable && props.onReview(reviewable.locale)}
          >
            发起复核
          </Button>
        </div>
      </div>
      {props.expanded && (
        <div
          id={`governance-detail-${document.documentId}`}
          className="mt-3 rounded-lg border border-border bg-secondary/40 p-3"
        >
          <div className="grid gap-3 lg:grid-cols-2">
            <div>
              <h4 className="text-xs font-semibold text-foreground">
                治理详情
              </h4>
              <dl className="text-muted-foreground mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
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
              <h4 className="mt-3 text-xs font-semibold text-foreground">
                语言变体
              </h4>
              <ul className="mt-1 space-y-1">
                {variants.map((variant) => (
                  <li
                    key={variant.locale}
                    className="flex flex-wrap items-center gap-2 text-xs"
                  >
                    <span className="font-medium text-foreground">
                      {variant.locale}
                    </span>
                    <span className="text-muted-foreground">
                      {GOVERNANCE_EDITORIAL_LABEL[variant.editorialState]}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      className="text-primary hover:underline"
                      onClick={() => props.onOpen(variant.locale)}
                    >
                      打开
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      className="text-primary hover:underline"
                      disabled={variant.editorialState === "archived"}
                      onClick={() => props.onReview(variant.locale)}
                    >
                      发起复核
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h4 className="text-xs font-semibold text-foreground">
                依赖健康（当前草稿与当前 Revision）
              </h4>
              {props.health?.loading && (
                <p className="text-muted-foreground mt-2 text-xs" role="status">
                  正在检测依赖健康…
                </p>
              )}
              {props.health?.error && (
                <div className="mt-2 text-xs" role="alert">
                  <p>{props.health.error.message}</p>
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    className="mt-1 text-primary hover:underline"
                    onClick={props.onRetryHealth}
                  >
                    重试检测
                  </Button>
                </div>
              )}
              {props.health?.value && (
                <div className="mt-2 space-y-2">
                  {props.health.value.contexts.map((context) => (
                    <div
                      key={`${context.kind}-${context.locale}-${context.revision ?? ""}`}
                      className="rounded border border-border bg-surface p-2"
                    >
                      <p className="text-xs font-medium text-muted-foreground">
                        {healthContextLabel(context)} · {context.summary.broken}{" "}
                        坏链
                        {context.summary.unverified > 0
                          ? ` · ${context.summary.unverified} 未校验`
                          : ""}
                      </p>
                      {context.issues.length === 0 ? (
                        <p className="text-muted-foreground mt-1 text-xs">
                          引用均可解析
                        </p>
                      ) : (
                        <ul className="mt-1 space-y-1">
                          {context.issues.map((issue) => {
                            const masked =
                              issue.reason === "target_unavailable";
                            const targetLabel = masked
                              ? "不可用或无权访问的目标"
                              : issue.targetTitle?.trim() ||
                                (issue.referenceType === "external_link"
                                  ? issue.targetId
                                  : formatTruncatedId(issue.targetId));
                            const excerpt = !masked
                              ? issue.blockExcerpt?.trim() || ""
                              : "";
                            return (
                              <li
                                key={`${context.kind}-${context.locale}-${issue.pointer}`}
                                className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
                              >
                                <span
                                  className={
                                    issue.status === "broken"
                                      ? "text-destructive-surface-foreground"
                                      : "text-muted-foreground"
                                  }
                                >
                                  {issue.status === "broken"
                                    ? "坏链"
                                    : "未校验"}
                                </span>
                                <span>
                                  {healthReferenceLabel[issue.referenceType] ??
                                    issue.referenceType}
                                </span>
                                <span className="font-medium text-foreground">
                                  {targetLabel}
                                </span>
                                {excerpt && (
                                  <span className="text-muted-foreground">
                                    「{excerpt}」
                                  </span>
                                )}
                                <span className="text-muted-foreground">
                                  {healthReasonLabel[issue.reason] ??
                                    issue.reason}
                                </span>
                                {!masked &&
                                  issue.referenceType !== "external_link" &&
                                  issue.targetId && (
                                    <CopyableId
                                      value={issue.targetId}
                                      label="目标 ID"
                                      truncate={{ head: 6, tail: 4 }}
                                    />
                                  )}
                                {issue.blockId ? (
                                  <CopyableId
                                    value={issue.blockId}
                                    label="块 ID"
                                    truncate={{ head: 6, tail: 4 }}
                                  />
                                ) : (
                                  <span className="text-muted-foreground font-mono">
                                    {issue.pointer}
                                  </span>
                                )}
                                {issue.blockId && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    type="button"
                                    className="text-primary hover:underline"
                                    onClick={() =>
                                      props.onOpen(context.locale, {
                                        blockId: issue.blockId,
                                        // P8-T008: let the editor highlight the
                                        // exact link text / inline node, not just
                                        // the carrying block.
                                        referenceType: issue.referenceType,
                                        targetId: issue.targetId,
                                        anchor: issue.anchor,
                                      })
                                    }
                                  >
                                    定位
                                  </Button>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                      {context.issuesTruncated && (
                        <p className="mt-1 text-xs text-warning-surface-foreground">
                          仅显示前 200 条，计数仍为完整值
                        </p>
                      )}
                    </div>
                  ))}
                  {props.health.value.summary.unverified > 0 && (
                    <p className="text-muted-foreground text-xs">
                      外链只标记“未校验”，不做联网探测，不计入坏链。
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
          <p className="text-muted-foreground mt-3 border-t border-border pt-2 text-xs">
            治理标记只用于筛选与展示，不改变编校状态、Revision 或当前线上
            发布版本；线上站点继续使用其固定快照。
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
    const loadMembers = async () => {
      const items = [];
      let cursor: string | undefined;
      do {
        const page = await baseTeamService.listProjectMembers(
          currentProject.id,
          { limit: 100, cursor },
        );
        items.push(...page.items);
        if (!page.nextCursor || page.nextCursor === cursor) break;
        cursor = page.nextCursor;
      } while (cursor);
      return items;
    };
    void Promise.allSettled([
      baseDocumentService.listSpaces(currentProject.id),
      loadMembers(),
    ]).then(([spaceResult, memberResult]) => {
      if (!live) return;
      if (spaceResult.status === "fulfilled") setSpaces(spaceResult.value);
      if (memberResult.status === "fulfilled") setMembers(memberResult.value);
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
    extra: {
      blockId?: string;
      review?: boolean;
      referenceType?: string;
      targetId?: string;
      anchor?: string | null;
    } = {},
  ) => {
    const params = new URLSearchParams({
      documentId,
      locale,
    });
    if (demo) params.set("demo", "editor");
    if (extra.blockId) params.set("blockId", extra.blockId);
    // P8-T008: inline target context rides the same deep link; the editor
    // parses it next to blockId and falls back to the block highlight when
    // the target no longer matches the current content.
    if (extra.referenceType) params.set("referenceType", extra.referenceType);
    if (extra.targetId) params.set("targetId", extra.targetId);
    if (extra.anchor) params.set("anchor", extra.anchor);
    if (extra.review) params.set("intent", "governance_review");
    window.location.hash = `/project/${encodeURIComponent(currentProject.id)}/documents?${params.toString()}`;
  };

  const spaceName = (spaceId: string) =>
    spaces.find((space) => space.id === spaceId)?.name ??
    formatTruncatedId(spaceId);
  const ownerName = (ownerUserId: string | null) =>
    ownerUserId === null
      ? "未指派负责人"
      : (members.find((member) => member.userId === ownerUserId)?.displayName ??
        "已移除成员");

  const filtered = Object.entries(filters).some(([key, value]) => {
    if (key === "sort") return value !== "urgency";
    return value !== "all";
  });
  const reset = () => setFilters(DEFAULT_FILTERS);

  if (loading) {
    return (
      <AsyncState
        state="loading"
        loadingLabel="正在加载内容治理"
        variant="page"
      />
    );
  }
  if (error && !data) {
    return (
      <AsyncState
        state="error"
        variant="page"
        error={error}
        title="无法打开内容治理"
        secondaryAction={{
          label: "返回项目总览",
          onClick: () =>
            (window.location.hash = `/project/${currentProject.id}/overview`),
        }}
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
      />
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
    <PageShell>
      <PageHeader
        title="内容治理"
        description={`查看 ${currentProject.name} 的复审、过期、依赖引用和负责人状态。`}
        meta={
          <StatusBadge tone="neutral">
            评估日 {data.evaluatedOn}（UTC）
          </StatusBadge>
        }
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={() =>
                (window.location.hash = `/project/${currentProject.id}/overview`)
              }
            >
              <Icon name="arrow_back" size={14} />
              返回项目总览
            </Button>
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={() => void load()}
            >
              重新巡检
            </Button>
          </>
        }
      />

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

      <p className="text-muted-foreground text-xs leading-relaxed">
        共 <strong className="text-foreground">{summary.issues}</strong>{" "}
        项治理标记，涉及{" "}
        <strong className="text-foreground">{summary.affectedDocuments}</strong>{" "}
        篇知识资产；当前可见文档{" "}
        <strong className="text-foreground">{summary.documents}</strong>{" "}
        篇。单篇文档可同时命中多个标记，因此标记数可大于文档数。 坏链引用{" "}
        {summary.brokenReferences} 处，外链未校验 {summary.unverifiedReferences}{" "}
        条（不计入坏链）。
      </p>

      <Section ariaLabel="治理筛选" contentClassName="space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-28 space-y-1.5">
            <Label htmlFor="governance-filter-issue">隐患类型</Label>
            <SelectControl
              id="governance-filter-issue"
              data-testid="governance-filter-issue"
              size="sm"
              value={filters.issueType}
              onChange={(value) =>
                setFilters((current) => ({
                  ...current,
                  issueType: value as IssueFilter,
                }))
              }
              options={[
                { value: "all", label: `全部隐患（${summary.issues}）` },
                ...ISSUE_ORDER.map((marker) => ({
                  value: marker,
                  label: `${GOVERNANCE_ISSUE_LABEL[marker]}（${countFor(marker)}）`,
                })),
              ]}
            />
          </div>
          <div className="min-w-28 space-y-1.5">
            <Label htmlFor="governance-filter-space">所在空间</Label>
            <SelectControl
              id="governance-filter-space"
              data-testid="governance-filter-space"
              size="sm"
              value={filters.spaceId}
              onChange={(value) =>
                setFilters((current) => ({ ...current, spaceId: value }))
              }
              options={[
                { value: "all", label: "全部空间" },
                ...spaces.map((space) => ({
                  value: space.id,
                  label: space.name,
                })),
              ]}
            />
          </div>
          <div className="min-w-28 space-y-1.5">
            <Label htmlFor="governance-filter-state">编校状态</Label>
            <SelectControl
              id="governance-filter-state"
              data-testid="governance-filter-state"
              size="sm"
              value={filters.editorialState}
              onChange={(value) =>
                setFilters((current) => ({
                  ...current,
                  editorialState: value as StateFilter,
                }))
              }
              options={[
                { value: "all", label: "全部状态" },
                ...Object.entries(GOVERNANCE_EDITORIAL_LABEL).map(
                  ([value, label]) => ({ value, label }),
                ),
              ]}
            />
          </div>
          <div className="min-w-28 space-y-1.5">
            <Label htmlFor="governance-filter-owner">负责人</Label>
            <SelectControl
              id="governance-filter-owner"
              data-testid="governance-filter-owner"
              size="sm"
              value={filters.owner}
              onChange={(value) =>
                setFilters((current) => ({ ...current, owner: value }))
              }
              options={[
                { value: "all", label: "全部人员" },
                { value: "unassigned", label: "未指派负责人" },
                ...members.map((member) => ({
                  value: member.userId,
                  label: member.displayName,
                })),
              ]}
            />
          </div>
          <div className="min-w-28 space-y-1.5">
            <Label htmlFor="governance-filter-sort">排序</Label>
            <SelectControl
              id="governance-filter-sort"
              data-testid="governance-filter-sort"
              size="sm"
              value={filters.sort}
              onChange={(value) =>
                setFilters((current) => ({
                  ...current,
                  sort: value as GovernanceSort,
                }))
              }
              options={Object.entries(GOVERNANCE_SORT_LABEL).map(
                ([value, label]) => ({ value, label }),
              )}
            />
          </div>
          <Button
            variant="outline"
            size="sm"
            type="button"
            onClick={reset}
            disabled={!filtered}
          >
            清除筛选
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground text-xs">快捷筛选：</span>
          {ISSUE_ORDER.map((marker) => (
            <Button
              variant="outline"
              size="sm"
              key={marker}
              type="button"
              aria-pressed={filters.issueType === marker}
              onClick={() =>
                setFilters((current) => ({
                  ...current,
                  issueType: current.issueType === marker ? "all" : marker,
                }))
              }
            >
              {GOVERNANCE_ISSUE_SHORT_LABEL[marker]}（{countFor(marker)}）
            </Button>
          ))}
        </div>
      </Section>

      <Section
        ariaLabel="治理清单"
        title="治理清单"
        variant="flush"
        actions={
          <span className="text-muted-foreground text-xs">
            筛选结果 {data.total} 篇
            {items.length < data.total ? ` · 已显示 ${items.length}` : ""}
          </span>
        }
      >
        {!hasAffected ? (
          <AsyncState
            state="empty"
            icon="check_circle"
            title="当前可见范围内没有治理问题"
            description="未发现到期复审、过期、坏链或未指派负责人的文档。治理标记会随元数据与当前引用实时派生。"
          />
        ) : data.total === 0 ? (
          <AsyncState
            state="no-results"
            title="没有符合筛选条件的治理问题"
            description="当前筛选组合下没有命中项；可清除筛选查看全部隐患。"
            primaryAction={{ label: "清除筛选条件", onClick: reset }}
          />
        ) : (
          <>
            <ul className="divide-y divide-border">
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
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3">
              <span className="text-muted-foreground text-xs">
                已显示 {items.length} / {data.total} 篇
              </span>
              {data.nextCursor ? (
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  aria-busy={loadingMore}
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                >
                  {loadingMore ? "正在加载…" : "加载更多"}
                </Button>
              ) : (
                <span className="text-muted-foreground text-xs">
                  已到最后一页
                </span>
              )}
            </div>
          </>
        )}
        {loadMoreError && (
          <p
            role="alert"
            className="px-4 pb-3 text-xs text-destructive-surface-foreground"
          >
            {loadMoreError.message}
            <Button
              variant="ghost"
              size="sm"
              type="button"
              className="ml-2 text-primary hover:underline"
              onClick={() => void loadMore()}
            >
              重试
            </Button>
          </p>
        )}
      </Section>

      <p className="text-muted-foreground text-xs leading-relaxed">
        检测上下文：每个语言的当前草稿，以及当前审核中/已批准的精确
        Revision；不扫描不再属于当前上下文的历史修订。外链不做联网探测。归档
        Project / Space / Document
        仍可读取治理清单，但编辑器写入与提审按既有归档规则拒绝。
      </p>
    </PageShell>
  );
};
