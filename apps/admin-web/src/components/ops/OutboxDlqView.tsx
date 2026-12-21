import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  ConsoleIcon,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@docfabric/ui";
import type { Organization, Project } from "../../types.ts";
import {
  OUTBOX_DLQ_BULK_MAX,
  OUTBOX_DLQ_STATE_LABELS,
  OutboxDlqError,
  describeNonReplayableReason,
  describeOutboxBulkItemCode,
  describeOutboxDlqProblem,
  httpOutboxDlqService,
  validateOutboxBulkSelection,
  type OpsBulkResult,
  type OutboxDlqEvent,
  type OutboxDlqFilter,
  type OutboxDlqService,
  type OutboxDlqState,
} from "../../services/outboxDlqService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import { randomId } from "../../utils/randomId.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import {
  AsyncState,
  CopyableId,
  DataTable,
  ListPage,
  Section,
  StatusBadge,
  TableRowActions,
  type DataTableColumn,
  type ViewTabItem,
} from "../patterns/index.ts";
import { OpsBulkReplayReceiptAlert } from "./OpsBulkReplayReceiptAlert.tsx";
import { OutboxDlqDetailDialog } from "./OutboxDlqDetailDialog.tsx";
import { OutboxDlqDiscardDialog } from "./OutboxDlqDiscardDialog.tsx";

export interface OutboxDlqViewProps {
  currentOrg: Organization;
  projects?: readonly Project[];
  canManage: boolean;
  demo?: boolean;
  service?: OutboxDlqService;
}

const DLQ_PAGE_SIZE = 50;

const EVENT_TYPE_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "", label: "全部事件类型" },
  { value: "core.change.v1", label: "核心变更（core.change.v1）" },
  {
    value: "notification.event.v1",
    label: "通知事件（notification.event.v1）",
  },
  { value: "outbox.probe", label: "探针事件（outbox.probe）" },
  { value: "ai.job.v1", label: "AI 任务（ai.job.v1）" },
  { value: "transfer.job.v1", label: "导入导出任务（transfer.job.v1）" },
];

const REPLAYABLE_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "", label: "全部可重放性" },
  { value: "true", label: "仅可重放" },
  { value: "false", label: "仅禁止重放" },
];

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN");
}

function isRowEligibleForBulkReplay(event: OutboxDlqEvent): boolean {
  return event.state === "dead" && event.replayable;
}

export const OutboxDlqView: React.FC<OutboxDlqViewProps> = ({
  currentOrg,
  projects = [],
  canManage,
  demo = false,
  service,
}) => {
  const consoleServices = useConsoleServices(demo);
  const activeService = useMemo<OutboxDlqService>(
    () => service ?? (demo ? consoleServices.outboxDlq : httpOutboxDlqService),
    [service, demo, consoleServices],
  );
  const organizationId = demo && !service ? "org-1" : currentOrg.id || "org-1";

  const projectNamesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of projects) {
      map.set(item.id, item.name);
    }
    return map;
  }, [projects]);

  const headingRef = useRef<HTMLHeadingElement>(null);
  const listSeqRef = useRef(0);
  const listControllerRef = useRef<AbortController | null>(null);
  const mutationControllerRef = useRef<AbortController | null>(null);

  const [stateTab, setStateTab] = useState<OutboxDlqState>("dead");
  const [projectFilter, setProjectFilter] = useState("");
  const [eventTypeFilter, setEventTypeFilter] = useState("");
  const [replayableFilter, setReplayableFilter] = useState("");

  const [events, setEvents] = useState<OutboxDlqEvent[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(canManage);
  const [listError, setListError] = useState<ViewError | null>(null);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busyEventId, setBusyEventId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [discardBusy, setDiscardBusy] = useState(false);
  const [discardError, setDiscardError] = useState("");

  const [detailEvent, setDetailEvent] = useState<OutboxDlqEvent | null>(null);
  const [discardTarget, setDiscardTarget] = useState<OutboxDlqEvent | null>(
    null,
  );
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [bulkReceipt, setBulkReceipt] = useState<OpsBulkResult | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [restricted, setRestricted] = useState(false);

  const restrict = useCallback(() => {
    listControllerRef.current?.abort();
    mutationControllerRef.current?.abort();
    setRestricted(true);
    setEvents([]);
    setTotal(null);
    setNextCursor(null);
    setListError(null);
    setLoading(false);
    setSelectedIds([]);
    setDetailEvent(null);
    setDiscardTarget(null);
    setBulkReceipt(null);
    setNotice("");
    setActionError("");
  }, []);

  const buildFilter = useCallback(
    (
      nextState: OutboxDlqState,
      nextProject: string,
      nextEventType: string,
      nextReplayable: string,
      cursor: string | null,
    ): OutboxDlqFilter => ({
      state: nextState,
      projectId: nextProject || undefined,
      eventType: nextEventType || undefined,
      replayable:
        nextReplayable === "true"
          ? true
          : nextReplayable === "false"
            ? false
            : undefined,
      cursor: cursor ?? undefined,
      limit: DLQ_PAGE_SIZE,
    }),
    [],
  );

  const fetchPage = useCallback(
    async (
      nextState: OutboxDlqState,
      nextProject: string,
      nextEventType: string,
      nextReplayable: string,
      cursor: string | null,
    ) => {
      if (!canManage) return;
      listControllerRef.current?.abort();
      const controller = new AbortController();
      listControllerRef.current = controller;
      const seq = ++listSeqRef.current;
      setLoading(true);
      setListError(null);
      try {
        const res = await activeService.list(
          organizationId,
          buildFilter(
            nextState,
            nextProject,
            nextEventType,
            nextReplayable,
            cursor,
          ),
          controller.signal,
        );
        if (seq !== listSeqRef.current || controller.signal.aborted) return;
        setEvents(res.items);
        setNextCursor(res.nextCursor ?? null);
        setTotal(typeof res.total === "number" ? res.total : null);
      } catch (err) {
        if (seq !== listSeqRef.current || controller.signal.aborted) return;
        if (
          err instanceof OutboxDlqError &&
          [401, 403, 404].includes(err.status)
        ) {
          restrict();
          return;
        }
        setEvents([]);
        setNextCursor(null);
        if (err instanceof OutboxDlqError) {
          setListError({
            message: describeOutboxDlqProblem(
              err.status,
              err.code,
              err.nonReplayableReason,
              err.problem?.errors?.[0]?.pointer,
            ),
            err,
          });
        } else {
          setListError(viewErrorFrom(err));
        }
      } finally {
        if (seq === listSeqRef.current && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [activeService, buildFilter, canManage, organizationId, restrict],
  );

  useEffect(() => {
    if (!canManage) return;
    setRestricted(false);
    setStateTab("dead");
    setProjectFilter("");
    setEventTypeFilter("");
    setReplayableFilter("");
    setCursors([null]);
    setPageIndex(0);
    setNextCursor(null);
    setSelectedIds([]);
    setBulkReceipt(null);
    setNotice("");
    setActionError("");
    void fetchPage("dead", "", "", "", null);
    if (typeof headingRef.current?.focus === "function") {
      headingRef.current.focus({ preventScroll: true });
    }
    return () => {
      listSeqRef.current += 1;
      listControllerRef.current?.abort();
      mutationControllerRef.current?.abort();
    };
  }, [canManage, fetchPage]);

  const refreshCurrentPage = useCallback(() => {
    void fetchPage(
      stateTab,
      projectFilter,
      eventTypeFilter,
      replayableFilter,
      cursors[pageIndex] ?? null,
    );
  }, [
    cursors,
    eventTypeFilter,
    fetchPage,
    pageIndex,
    projectFilter,
    replayableFilter,
    stateTab,
  ]);

  const applyFilterChange = (patch: {
    state?: OutboxDlqState;
    projectId?: string;
    eventType?: string;
    replayable?: string;
  }) => {
    const nextState = patch.state ?? stateTab;
    const nextProject = patch.projectId ?? projectFilter;
    const nextEventType = patch.eventType ?? eventTypeFilter;
    const nextReplayable = patch.replayable ?? replayableFilter;
    setStateTab(nextState);
    setProjectFilter(nextProject);
    setEventTypeFilter(nextEventType);
    setReplayableFilter(nextReplayable);
    setCursors([null]);
    setPageIndex(0);
    setNextCursor(null);
    setSelectedIds([]);
    setBulkReceipt(null);
    setActionError("");
    void fetchPage(nextState, nextProject, nextEventType, nextReplayable, null);
  };

  const handleResetFilters = () => {
    applyFilterChange({
      projectId: "",
      eventType: "",
      replayable: "",
    });
  };

  const handleNextPage = () => {
    if (!nextCursor) return;
    const nextCursors = [...cursors, nextCursor];
    const nextIndex = pageIndex + 1;
    setCursors(nextCursors);
    setPageIndex(nextIndex);
    setSelectedIds([]);
    void fetchPage(
      stateTab,
      projectFilter,
      eventTypeFilter,
      replayableFilter,
      nextCursors[nextIndex] ?? null,
    );
  };

  const handlePrevPage = () => {
    if (pageIndex === 0) return;
    const prevIndex = pageIndex - 1;
    setPageIndex(prevIndex);
    setSelectedIds([]);
    void fetchPage(
      stateTab,
      projectFilter,
      eventTypeFilter,
      replayableFilter,
      cursors[prevIndex] ?? null,
    );
  };

  const eligiblePageIds = useMemo(
    () =>
      events.filter(isRowEligibleForBulkReplay).map((event) => event.eventId),
    [events],
  );

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allEligibleSelected =
    eligiblePageIds.length > 0 &&
    eligiblePageIds.every((id) => selectedSet.has(id));
  const someEligibleSelected =
    !allEligibleSelected && eligiblePageIds.some((id) => selectedSet.has(id));

  const toggleRowSelection = useCallback(
    (eventId: string, checked: boolean) => {
      setActionError("");
      setSelectedIds((prev) => {
        if (checked) {
          if (prev.includes(eventId)) return prev;
          if (prev.length >= OUTBOX_DLQ_BULK_MAX) {
            setActionError(
              `单次最多勾选 ${OUTBOX_DLQ_BULK_MAX} 条可重放事件，请先批量处理当前已选条目。`,
            );
            return prev;
          }
          return [...prev, eventId];
        }
        return prev.filter((id) => id !== eventId);
      });
    },
    [],
  );

  const toggleAllOnPage = useCallback(
    (checked: boolean) => {
      setActionError("");
      if (!checked) {
        const pageSet = new Set(eligiblePageIds);
        setSelectedIds((prev) => prev.filter((id) => !pageSet.has(id)));
        return;
      }
      setSelectedIds((prev) => {
        const merged = [...prev];
        for (const id of eligiblePageIds) {
          if (merged.includes(id)) continue;
          if (merged.length >= OUTBOX_DLQ_BULK_MAX) {
            setActionError(
              `已自动截取前 ${OUTBOX_DLQ_BULK_MAX} 条可重放事件（单次批量上限 ${OUTBOX_DLQ_BULK_MAX}）。`,
            );
            break;
          }
          merged.push(id);
        }
        return merged;
      });
    },
    [eligiblePageIds],
  );

  const handleSingleReplay = useCallback(
    async (event: OutboxDlqEvent) => {
      if (!isRowEligibleForBulkReplay(event) || busyEventId || bulkBusy) {
        return;
      }
      setBusyEventId(event.eventId);
      setActionError("");
      setNotice("");
      setBulkReceipt(null);
      const controller = new AbortController();
      mutationControllerRef.current = controller;
      try {
        const res = await activeService.replayEvent(
          organizationId,
          event.eventId,
          randomId(),
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const message = `已将死信事件 ${res.eventId} 加入重放队列（累计重放 ${res.replayCount} 次）。`;
        setNotice(message);
        setAnnouncement(message);
        setSelectedIds((prev) => prev.filter((id) => id !== event.eventId));
        refreshCurrentPage();
      } catch (err) {
        if (controller.signal.aborted) return;
        if (
          err instanceof OutboxDlqError &&
          (err.status === 401 || err.status === 403)
        ) {
          restrict();
          return;
        }
        if (err instanceof OutboxDlqError && err.status === 404) {
          setActionError(
            describeOutboxDlqProblem(
              err.status,
              err.code,
              err.nonReplayableReason,
              err.problem?.errors?.[0]?.pointer,
            ),
          );
          setSelectedIds((prev) => prev.filter((id) => id !== event.eventId));
          refreshCurrentPage();
          return;
        }
        if (err instanceof OutboxDlqError) {
          setActionError(
            describeOutboxDlqProblem(
              err.status,
              err.code,
              err.nonReplayableReason,
              err.problem?.errors?.[0]?.pointer,
            ),
          );
        } else {
          setActionError("重放请求失败，请检查网络连接后重试。");
        }
      } finally {
        if (!controller.signal.aborted) {
          setBusyEventId(null);
        }
      }
    },
    [
      activeService,
      bulkBusy,
      busyEventId,
      organizationId,
      refreshCurrentPage,
      restrict,
    ],
  );

  const handleBulkReplay = async () => {
    if (bulkBusy || busyEventId) return;
    const selectionError = validateOutboxBulkSelection(selectedIds);
    if (selectionError) {
      setActionError(selectionError);
      return;
    }
    setBulkBusy(true);
    setActionError("");
    setNotice("");
    setBulkReceipt(null);
    const controller = new AbortController();
    mutationControllerRef.current = controller;
    try {
      const result = await activeService.bulkReplay(
        organizationId,
        selectedIds,
        randomId(),
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setBulkReceipt(result);
      const failedIds = result.items
        .filter((item) => !item.ok)
        .map((item) => item.id);
      setSelectedIds(failedIds);
      const summary =
        result.failed === 0
          ? `批量重放完成：全部 ${result.succeeded} 条已加入重放队列。`
          : `批量重放部分完成：成功 ${result.succeeded} 条，失败 ${result.failed} 条（失败项已保留勾选以便排查或核销）。`;
      setNotice(summary);
      setAnnouncement(summary);
      refreshCurrentPage();
    } catch (err) {
      if (controller.signal.aborted) return;
      if (
        err instanceof OutboxDlqError &&
        [401, 403, 404].includes(err.status)
      ) {
        restrict();
        return;
      }
      if (err instanceof OutboxDlqError) {
        setActionError(
          describeOutboxDlqProblem(
            err.status,
            err.code,
            err.nonReplayableReason,
            err.problem?.errors?.[0]?.pointer,
          ),
        );
      } else {
        setActionError("批量重放请求失败，请检查网络连接后重试。");
      }
    } finally {
      if (!controller.signal.aborted) {
        setBulkBusy(false);
      }
    }
  };

  const handleDiscardConfirm = async (
    event: OutboxDlqEvent,
    reason: string,
    idempotencyKey: string,
  ) => {
    setDiscardBusy(true);
    setDiscardError("");
    const controller = new AbortController();
    mutationControllerRef.current = controller;
    try {
      const res = await activeService.discardEvent(
        organizationId,
        event.eventId,
        reason,
        idempotencyKey,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const message = `已显式核销死信事件 ${res.eventId}。`;
      setNotice(message);
      setAnnouncement(message);
      setDiscardTarget(null);
      setSelectedIds((prev) => prev.filter((id) => id !== event.eventId));
      refreshCurrentPage();
    } catch (err) {
      if (controller.signal.aborted) return;
      if (
        err instanceof OutboxDlqError &&
        (err.status === 401 || err.status === 403)
      ) {
        restrict();
        return;
      }
      if (err instanceof OutboxDlqError && err.status === 404) {
        setDiscardTarget(null);
        setActionError(
          describeOutboxDlqProblem(
            err.status,
            err.code,
            err.nonReplayableReason,
            err.problem?.errors?.[0]?.pointer,
          ),
        );
        setSelectedIds((prev) => prev.filter((id) => id !== event.eventId));
        refreshCurrentPage();
        return;
      }
      if (err instanceof OutboxDlqError) {
        setDiscardError(
          describeOutboxDlqProblem(
            err.status,
            err.code,
            err.nonReplayableReason,
            err.problem?.errors?.[0]?.pointer,
          ),
        );
      } else {
        setDiscardError("核销请求失败，请检查网络连接后重试。");
      }
    } finally {
      if (!controller.signal.aborted) {
        setDiscardBusy(false);
      }
    }
  };

  const actionsRef = useRef({
    toggleRowSelection,
    toggleAllOnPage,
    handleSingleReplay,
  });
  actionsRef.current = {
    toggleRowSelection,
    toggleAllOnPage,
    handleSingleReplay,
  };

  const columns: DataTableColumn<OutboxDlqEvent>[] = useMemo<
    DataTableColumn<OutboxDlqEvent>[]
  >(
    () => [
      {
        id: "select",
        header: (
          <Checkbox
            aria-label="全选本页可重放死信"
            checked={
              allEligibleSelected
                ? true
                : someEligibleSelected
                  ? "indeterminate"
                  : false
            }
            disabled={eligiblePageIds.length === 0 || bulkBusy}
            onCheckedChange={(value) =>
              actionsRef.current.toggleAllOnPage(value === true)
            }
          />
        ),
        cell: (event) => {
          const eligible = isRowEligibleForBulkReplay(event);
          const guide = !event.replayable
            ? describeNonReplayableReason(event.nonReplayableReason)
            : null;
          return (
            <Checkbox
              aria-label={
                eligible
                  ? `选择死信事件 ${event.eventId}`
                  : event.state !== "dead"
                    ? `事件 ${event.eventId} 已核销，不可重放`
                    : `事件 ${event.eventId} 不可重放：${guide?.label ?? ""}`
              }
              checked={selectedSet.has(event.eventId)}
              disabled={!eligible || bulkBusy}
              onCheckedChange={(value) =>
                actionsRef.current.toggleRowSelection(
                  event.eventId,
                  value === true,
                )
              }
            />
          );
        },
      },
      {
        id: "occurredAt",
        header: "发生时间",
        cell: (event) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
            {formatDateTime(event.occurredAt)}
          </span>
        ),
      },
      {
        id: "project",
        header: "所属项目",
        cell: (event) => (
          <div className="min-w-0 space-y-0.5">
            <p className="max-w-[160px] truncate text-xs font-medium text-foreground">
              {projectNamesById.get(event.projectId) ?? event.projectId}
            </p>
            <CopyableId
              value={event.eventId}
              label="事件 ID"
              truncate={{ head: 8, tail: 4 }}
            />
          </div>
        ),
      },
      {
        id: "eventType",
        header: "事件类型 / 目标",
        cell: (event) => (
          <div className="min-w-0 space-y-1">
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
              {event.eventType}
            </code>
            <p className="text-[11px] text-muted-foreground">
              {event.targetKind ? `目标：${event.targetKind}` : "无目标元数据"}
              {event.operation ? ` · ${event.operation}` : ""}
            </p>
          </div>
        ),
      },
      {
        id: "state",
        header: "队列状态",
        cell: (event) => (
          <div className="space-y-1">
            <StatusBadge
              tone={event.state === "dead" ? "danger" : "neutral"}
              dot
            >
              {OUTBOX_DLQ_STATE_LABELS[event.state]}
            </StatusBadge>
            <p className="text-[11px] text-muted-foreground tabular-nums">
              尝试 {event.attempts} 次 · 重放 {event.replayCount} 次
            </p>
          </div>
        ),
      },
      {
        id: "replayability",
        header: "重放策略",
        cell: (event) => {
          if (event.replayable) {
            return <StatusBadge tone="success">允许重放</StatusBadge>;
          }
          const guide = describeNonReplayableReason(event.nonReplayableReason);
          return (
            <TooltipProvider delayDuration={150}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex max-w-[200px] flex-col gap-0.5">
                    <StatusBadge tone="warning">禁止原地重放</StatusBadge>
                    <span className="truncate text-[11px] text-muted-foreground">
                      {guide.label}
                    </span>
                  </span>
                </TooltipTrigger>
                <TooltipContent className="max-w-xs text-xs leading-5">
                  <p className="font-semibold">{guide.label}</p>
                  <p>{guide.reason}</p>
                  <p className="mt-1">{guide.guidance}</p>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          );
        },
      },
      {
        id: "error",
        header: "脱敏错误摘要",
        cell: (event) => (
          <p className="max-w-[220px] truncate font-mono text-xs text-muted-foreground">
            {event.lastError?.trim() || "—"}
          </p>
        ),
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (event) => {
          const canReplay = isRowEligibleForBulkReplay(event);
          const nonReplayGuide = !event.replayable
            ? describeNonReplayableReason(event.nonReplayableReason)
            : null;
          const isBusy = busyEventId === event.eventId || bulkBusy;
          const replayTooltip = !canReplay
            ? event.state !== "dead"
              ? "已核销事件不可重放"
              : `${nonReplayGuide?.reason ?? ""} ${nonReplayGuide?.guidance ?? ""}`.trim()
            : "重置尝试次数并重新投递";
          return (
            <TableRowActions
              inlineActions={[
                {
                  id: "detail",
                  label: "详情",
                  dataTestId: `outbox-detail-btn-${event.eventId}`,
                  onClick: () => setDetailEvent(event),
                },
                {
                  id: "replay",
                  label: "重放",
                  dataTestId: `outbox-replay-btn-${event.eventId}`,
                  loading: busyEventId === event.eventId,
                  loadingText: "重放中…",
                  disabled: !canReplay || isBusy,
                  tooltip: replayTooltip,
                  onClick: () =>
                    void actionsRef.current.handleSingleReplay(event),
                },
              ]}
              overflowActions={
                event.state === "dead"
                  ? [
                      {
                        id: "discard",
                        label: "核销",
                        variant: "destructive",
                        dataTestId: `outbox-discard-btn-${event.eventId}`,
                        disabled: isBusy,
                        onSelect: () => {
                          setDiscardError("");
                          setDiscardTarget(event);
                        },
                      },
                    ]
                  : []
              }
              overflowAriaLabel={`更多操作：${event.eventId}`}
            />
          );
        },
      },
    ],
    [
      allEligibleSelected,
      bulkBusy,
      busyEventId,
      eligiblePageIds.length,
      projectNamesById,
      selectedSet,
      someEligibleSelected,
    ],
  );

  if (!canManage || restricted) {
    return (
      <AsyncState
        state="unauthorized"
        variant="page"
        unauthorizedKind="forbidden"
        description="后台队列（Outbox DLQ）仅对组织管理员开放；当前账号无权查看或处置死信，此页不请求任何队列数据。"
      />
    );
  }

  const stateTabs: readonly ViewTabItem<OutboxDlqState>[] = [
    { id: "dead", label: "待处理死信", testId: "outbox-tab-dead" },
    { id: "discarded", label: "已核销", testId: "outbox-tab-discarded" },
    { id: "all", label: "全部", testId: "outbox-tab-all" },
  ];

  const hasActiveFilters = Boolean(
    projectFilter || eventTypeFilter || replayableFilter,
  );
  const replayableCountOnPage = events.filter(
    isRowEligibleForBulkReplay,
  ).length;

  return (
    <>
      <ListPage
        data-testid="outbox-dlq-page"
        header={{
          title: "后台队列",
          headingRef,
          description:
            "查看并处置到达重试上限的后台事件死信（Outbox DLQ）；仅安全幂等事件允许原地重放，终态任务须从对应业务入口重新发起或显式核销。",
          meta: <StatusBadge tone="accent">组织管理员</StatusBadge>,
          actions: (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading || bulkBusy}
              onClick={refreshCurrentPage}
            >
              <ConsoleIcon name="refresh" size={14} />
              刷新
            </Button>
          ),
        }}
        viewTabs={{
          ariaLabel: "死信队列状态",
          items: stateTabs,
          activeView: stateTab,
          onChange: (nextState) => applyFilterChange({ state: nextState }),
        }}
        summaryBar={{
          ariaLabel: "后台队列摘要",
          items: [
            {
              id: "total",
              label: "当前视图总数",
              value: loading ? "加载中…" : total !== null ? `${total} 条` : "—",
              tone: "danger",
              emphasis: true,
            },
            {
              id: "replayable",
              label: "本页可重放",
              value: loading ? null : `${replayableCountOnPage} 条`,
              tone: replayableCountOnPage > 0 ? "success" : "neutral",
            },
            {
              id: "bulk-limit",
              label: "单次批量上限",
              value: `${OUTBOX_DLQ_BULK_MAX} 条`,
              tone: "info",
            },
          ],
          hint: "所有重放与核销均携带幂等键并记入组织审计账本。",
        }}
        filterToolbar={{
          filters: [
            {
              id: "outbox-filter-project",
              label: "项目",
              value: projectFilter,
              onChange: (value) => applyFilterChange({ projectId: value }),
              options: [
                { value: "", label: "全部项目" },
                ...projects.map((project) => ({
                  value: project.id,
                  label: project.name,
                })),
              ],
            },
            {
              id: "outbox-filter-event-type",
              label: "事件类型",
              value: eventTypeFilter,
              onChange: (value) => applyFilterChange({ eventType: value }),
              options: EVENT_TYPE_OPTIONS,
            },
            {
              id: "outbox-filter-replayable",
              label: "可重放性",
              value: replayableFilter,
              onChange: (value) => applyFilterChange({ replayable: value }),
              options: REPLAYABLE_OPTIONS,
            },
          ],
          hasActiveFilters,
          onReset: handleResetFilters,
        }}
        banners={
          <>
            {notice && (
              <Alert variant="success" role="status">
                <ConsoleIcon name="check_circle" size={16} />
                <AlertDescription>{notice}</AlertDescription>
              </Alert>
            )}
            {actionError && (
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription>{actionError}</AlertDescription>
              </Alert>
            )}
            {bulkReceipt && (
              <OpsBulkReplayReceiptAlert
                receipt={bulkReceipt}
                testId="outbox-dlq-bulk-receipt"
                describeCode={describeOutboxBulkItemCode}
              />
            )}
          </>
        }
      >
        {selectedIds.length > 0 && (
          <div
            data-testid="outbox-dlq-bulk-bar"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/30 bg-accent/60 px-4 py-2.5 text-xs"
          >
            <span className="font-medium text-foreground">
              已勾选 {selectedIds.length} 条可重放死信（单次最多{" "}
              {OUTBOX_DLQ_BULK_MAX} 条）
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                data-testid="outbox-bulk-replay-btn"
                disabled={bulkBusy || busyEventId !== null}
                onClick={() => void handleBulkReplay()}
              >
                <ConsoleIcon name="refresh" size={14} />
                {bulkBusy ? "批量重放中…" : `批量重放 (${selectedIds.length})`}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={bulkBusy}
                onClick={() => setSelectedIds([])}
              >
                清空勾选
              </Button>
            </div>
          </div>
        )}

        <Section
          title="死信事件列表"
          description="禁止重放的终态事件（AI 任务、导入导出、站点构建）已禁用重放，请查看详情指引或显式核销。"
          variant="flush"
        >
          <DataTable
            ariaLabel="后台死信事件列表"
            columns={columns}
            rows={events}
            getRowKey={(event) => event.eventId}
            minWidthClassName="min-w-[1040px]"
            loading={loading}
            loadingLabel="正在加载后台队列…"
            error={listError}
            onRetry={refreshCurrentPage}
            filtered={hasActiveFilters}
            emptyTitle={
              stateTab === "dead"
                ? "当前没有待处理的死信事件"
                : stateTab === "discarded"
                  ? "当前没有已核销的死信记录"
                  : "后台队列暂无死信记录"
            }
            emptyDescription="所有后台异步事件处理正常时，此队列保持为空。"
            noResultsTitle="没有匹配的死信事件"
            noResultsDescription="请调整项目、事件类型或可重放性筛选后重试。"
            onResetFilters={handleResetFilters}
            pagination={{
              itemCount: events.length,
              total,
              pageNumber: pageIndex + 1,
              pageSize: DLQ_PAGE_SIZE,
              onPrev: pageIndex > 0 ? handlePrevPage : undefined,
              onNext: nextCursor ? handleNextPage : undefined,
              prevDisabled: pageIndex === 0,
              nextDisabled: !nextCursor,
              loading,
            }}
          />
        </Section>
      </ListPage>

      <aside className="sr-only" aria-live="polite">
        {announcement}
      </aside>

      <OutboxDlqDetailDialog
        event={detailEvent}
        projectNamesById={projectNamesById}
        onClose={() => setDetailEvent(null)}
        onRequestDiscard={(target) => {
          setDiscardError("");
          setDiscardTarget(target);
        }}
      />

      <OutboxDlqDiscardDialog
        event={discardTarget}
        busy={discardBusy}
        errorMessage={discardError}
        onClose={() => {
          setDiscardError("");
          setDiscardTarget(null);
        }}
        onConfirm={handleDiscardConfirm}
      />
    </>
  );
};
