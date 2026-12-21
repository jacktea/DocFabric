import {
  CHANNEL_LABELS,
  DELIVERY_STATE_LABELS,
  WEBHOOK_REPLAY_BULK_MAX,
  channelCapabilities,
  deliveryChannel,
  describeDeliveryEvent,
  describeEventFilters,
  describeWebhookBulkItemCode,
  describeWebhookProblem,
  isWebhookDeliveryReplayable,
  mergeLatestDelivery,
  validateWebhookBulkReplaySelection,
} from "../../../services/webhookService.ts";
import {
  CreatedSubscription,
  OpsBulkResult,
  TaggedSubscription,
  WebhookDelivery,
  WebhookDeliveryState,
  WebhookScope,
  WebhookService,
  WebhookSubscription,
  WebhookSubscriptionChannel,
} from "../../../services/webhookService.ts";
import { WebhookError } from "../../../services/webhookService.ts";
import { randomId } from "../../../utils/randomId.ts";
import { viewErrorFrom } from "../../common/listStates.ts";
import type { ViewError } from "../../common/listStates.ts";
import {
  STATE_TONE,
  deliveryMatchesFilter,
  formatTime,
  scopedSubscriptionLabel,
  subscriptionName,
  SUBSCRIPTIONS_PAGE_SIZE,
} from "./notificationShared.ts";
import { Button, Checkbox, Switch } from "@docfabric/ui";
import { useConsoleServices } from "../../../services/consoleServices.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CopyableId,
  StatusBadge,
  TableRowActions,
  copyTextToClipboard,
} from "../../patterns/index.ts";
import type { DataTableColumn } from "../../patterns/index.ts";
import { startAdaptivePoll } from "../../../utils/adaptivePoll.ts";
interface OneTimeSecret {
  secret: string;
  subscriptionName: string;
  kind: "created" | "rotated";
}

export function useNotificationsData({
  scope,
  canManage,
  archived = false,
  service,
}: {
  scope: WebhookScope;
  canManage?: boolean;
  archived?: boolean;
  service?: WebhookService;
}) {
  const manage = canManage;
  const archivedReadOnly = manage && (archived ?? false);
  const demoConsoleServices = useConsoleServices(true);
  const activeService = useMemo<WebhookService>(
    () => service ?? demoConsoleServices.createWebhook({ scope, archived }),
    [service, demoConsoleServices, scope, archived],
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const subscriptionsSeq = useRef(0);
  const deliveriesSeq = useRef(0);
  const pollSeq = useRef(0);
  const pollControllerRef = useRef<AbortController | null>(null);
  const pollStopRef = useRef<(() => void) | null>(null);
  const subscriptionsRef = useRef<WebhookSubscription[]>([]);
  const deliveryFilterRef = useRef<{
    state: string;
    channel: string;
    subscriptionId: string;
  }>({ state: "", channel: "", subscriptionId: "" });

  const [subscriptions, setSubscriptions] = useState<WebhookSubscription[]>([]);
  // P8-T021: long subscription lists paginate instead of mounting every row.
  const [subscriptionPageIndex, setSubscriptionPageIndex] = useState(0);
  const [subscriptionsLoading, setSubscriptionsLoading] = useState(true);
  const [subscriptionsError, setSubscriptionsError] =
    useState<ViewError | null>(null);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [deliveriesLoading, setDeliveriesLoading] = useState(true);
  const [deliveriesError, setDeliveriesError] = useState<ViewError | null>(
    null,
  );
  const [deliveryFilter, setDeliveryFilter] = useState({
    state: "",
    channel: "",
    subscriptionId: "",
  });
  const [deliveryCursors, setDeliveryCursors] = useState<(string | null)[]>([
    null,
  ]);
  const [deliveryPageIndex, setDeliveryPageIndex] = useState(0);
  const [nextDeliveryCursor, setNextDeliveryCursor] = useState<string | null>(
    null,
  );
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [editor, setEditor] = useState<
    | { mode: "create" }
    | { mode: "edit"; subscription: WebhookSubscription }
    | null
  >(null);
  const [oneTimeSecret, setOneTimeSecret] = useState<OneTimeSecret | null>(
    null,
  );
  const [confirmDelete, setConfirmDelete] =
    useState<WebhookSubscription | null>(null);
  const [confirmRotate, setConfirmRotate] =
    useState<WebhookSubscription | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [busySubscriptionId, setBusySubscriptionId] = useState<string | null>(
    null,
  );
  const [selectedDeliveryIds, setSelectedDeliveryIds] = useState<string[]>([]);
  const [busyDeliveryId, setBusyDeliveryId] = useState<string | null>(null);
  const [bulkReplayBusy, setBulkReplayBusy] = useState(false);
  const [bulkReplayReceipt, setBulkReplayReceipt] =
    useState<OpsBulkResult | null>(null);
  const [restricted, setRestricted] = useState(false);

  const cancelPolling = useCallback(() => {
    pollSeq.current += 1;
    pollControllerRef.current?.abort();
    pollControllerRef.current = null;
    pollStopRef.current?.();
    pollStopRef.current = null;
  }, []);

  const restrict = useCallback(() => {
    cancelPolling();
    setRestricted(true);
    setSubscriptions([]);
    setSubscriptionsError(null);
    setSubscriptionsLoading(false);
    setDeliveries([]);
    setDeliveriesError(null);
    setDeliveriesLoading(false);
    setOneTimeSecret(null);
    setEditor(null);
    setSelectedDeliveryIds([]);
    setBulkReplayReceipt(null);
    setNotice("");
    setActionError("");
    setAnnouncement("");
  }, [cancelPolling]);

  useEffect(() => {
    subscriptionsRef.current = subscriptions;
  }, [subscriptions]);
  useEffect(() => {
    deliveryFilterRef.current = deliveryFilter;
  }, [deliveryFilter]);

  const refreshSubscriptions = useCallback(async () => {
    const seq = ++subscriptionsSeq.current;
    setSubscriptionsLoading(true);
    setSubscriptionsError(null);
    const controller = new AbortController();
    try {
      let cursor: string | undefined;
      const items: WebhookSubscription[] = [];
      do {
        controller.signal.throwIfAborted();
        const result = await activeService.listSubscriptions(
          scope,
          { limit: 100, cursor },
          controller.signal,
        );
        if (seq !== subscriptionsSeq.current) return;
        items.push(...result.items);
        if (!result.nextCursor || result.nextCursor === cursor) break;
        cursor = result.nextCursor;
      } while (cursor);
      setSubscriptions(items);
    } catch (failure) {
      if (seq !== subscriptionsSeq.current) return;
      setSubscriptions([]);
      setSubscriptionsError(viewErrorFrom(failure));
    } finally {
      if (seq === subscriptionsSeq.current) setSubscriptionsLoading(false);
    }
  }, [activeService, scope]);

  const fetchDeliveries = useCallback(
    async (
      filter: { state: string; channel: string; subscriptionId: string },
      cursor: string | null,
    ) => {
      const seq = ++deliveriesSeq.current;
      setDeliveriesLoading(true);
      setDeliveriesError(null);
      try {
        const result = await activeService.listDeliveries(scope, {
          limit: 20,
          cursor: cursor ?? undefined,
          state: filter.state
            ? (filter.state as WebhookDeliveryState)
            : undefined,
          channel: filter.channel
            ? (filter.channel as WebhookSubscriptionChannel)
            : undefined,
          subscriptionId: filter.subscriptionId || undefined,
        });
        if (seq !== deliveriesSeq.current) return;
        setDeliveries(result.items);
        setNextDeliveryCursor(result.nextCursor ?? null);
      } catch (failure) {
        if (seq !== deliveriesSeq.current) return;
        if (
          failure instanceof WebhookError &&
          [401, 403, 404].includes(failure.status)
        ) {
          restrict();
          return;
        }
        setDeliveries([]);
        setNextDeliveryCursor(null);
        setDeliveriesError(viewErrorFrom(failure));
      } finally {
        if (seq === deliveriesSeq.current) setDeliveriesLoading(false);
      }
    },
    [activeService, restrict, scope],
  );

  useEffect(() => {
    // A member-facing 403 view must not touch the subscription, SMTP or
    // delivery endpoints at all (no target URL / secret disclosure).
    if (!manage) return;
    setNotice("");
    setActionError("");
    setOneTimeSecret(null);
    setEditor(null);
    setDeliveryFilter({ state: "", channel: "", subscriptionId: "" });
    setDeliveryCursors([null]);
    setDeliveryPageIndex(0);
    setNextDeliveryCursor(null);
    setSelectedDeliveryIds([]);
    setBulkReplayReceipt(null);
    cancelPolling();
    void refreshSubscriptions();
    void fetchDeliveries({ state: "", channel: "", subscriptionId: "" }, null);
    if (typeof heading.current?.focus === "function") {
      heading.current.focus({ preventScroll: true });
    }
    return () => {
      subscriptionsSeq.current += 1;
      deliveriesSeq.current += 1;
      cancelPolling();
    };
  }, [manage, refreshSubscriptions, fetchDeliveries, cancelPolling]);

  function refreshCurrentDeliveries() {
    void fetchDeliveries(
      deliveryFilter,
      deliveryCursors[deliveryPageIndex] ?? null,
    );
  }

  function changeFilter(patch: Partial<typeof deliveryFilter>) {
    const next = { ...deliveryFilter, ...patch };
    cancelPolling();
    setDeliveryFilter(next);
    setDeliveriesLoading(true);
    setDeliveryCursors([null]);
    setDeliveryPageIndex(0);
    setNextDeliveryCursor(null);
    setSelectedDeliveryIds([]);
    setBulkReplayReceipt(null);
    void fetchDeliveries(next, null);
  }

  function nextDeliveryPage() {
    if (!nextDeliveryCursor) return;
    const cursors = [...deliveryCursors, nextDeliveryCursor];
    const index = deliveryPageIndex + 1;
    setDeliveryCursors(cursors);
    setDeliveryPageIndex(index);
    setSelectedDeliveryIds([]);
    void fetchDeliveries(deliveryFilter, cursors[index] ?? null);
  }

  function previousDeliveryPage() {
    if (deliveryPageIndex === 0) return;
    const index = deliveryPageIndex - 1;
    setDeliveryPageIndex(index);
    setSelectedDeliveryIds([]);
    void fetchDeliveries(deliveryFilter, deliveryCursors[index] ?? null);
  }

  function replaceSubscription(
    subscription: WebhookSubscription,
    prepend = false,
  ) {
    setSubscriptions((current) => {
      const index = current.findIndex(
        (item) => item.subscriptionId === subscription.subscriptionId,
      );
      if (index < 0)
        return prepend
          ? [subscription, ...current]
          : [...current, subscription];
      const next = [...current];
      next[index] = subscription;
      return next;
    });
  }

  function handleCreated(result: CreatedSubscription) {
    const name = result.subscription.name;
    replaceSubscription(result.subscription, true);
    setNotice(`已创建订阅「${name}」。`);
    setAnnouncement(`已创建通知订阅 ${name}`);
    if (result.secret) {
      setOneTimeSecret({
        secret: result.secret,
        subscriptionName: name,
        kind: "created",
      });
    }
    refreshCurrentDeliveries();
  }

  function handleUpdated(result: TaggedSubscription) {
    replaceSubscription(result.subscription);
    setNotice(`已保存订阅「${result.subscription.name}」。`);
    setAnnouncement(`已保存通知订阅 ${result.subscription.name}`);
    refreshCurrentDeliveries();
  }

  async function toggleEnabled(subscription: WebhookSubscription) {
    if (archivedReadOnly) return;
    setBusySubscriptionId(subscription.subscriptionId);
    setActionError("");
    try {
      // Always read the current representation first: the toggle must send the
      // exact strong ETag even though the list row carries no ETag.
      const tagged = await activeService.getSubscription(
        scope,
        subscription.subscriptionId,
      );
      const updated = await activeService.updateSubscription(
        scope,
        subscription.subscriptionId,
        tagged.etag,
        { enabled: !subscription.enabled },
      );
      replaceSubscription(updated.subscription);
      const message = updated.subscription.enabled
        ? `已启用订阅「${updated.subscription.name}」。`
        : `已停用订阅「${updated.subscription.name}」。`;
      setNotice(message);
      setAnnouncement(message);
    } catch (failure) {
      handleActionFailure(failure);
    } finally {
      setBusySubscriptionId(null);
    }
  }

  function describeWebhookFailure(failure: unknown): string {
    if (failure instanceof WebhookError)
      return describeWebhookProblem(
        failure.status,
        failure.problem?.code,
        failure.problem?.errors?.[0]?.pointer,
      );
    return "无法完成请求，请检查连接后重试。";
  }

  function handleActionFailure(failure: unknown) {
    if (
      failure instanceof WebhookError &&
      [401, 403, 404].includes(failure.status)
    ) {
      // A revoked scope must not leave target URLs, secrets or delivery
      // payloads rendered behind the failed write.
      restrict();
      return;
    }
    setActionError(describeWebhookFailure(failure));
  }

  async function removeConfirmed() {
    if (!confirmDelete) return;
    const subscription = confirmDelete;
    setConfirmBusy(true);
    setActionError("");
    try {
      await activeService.deleteSubscription(
        scope,
        subscription.subscriptionId,
      );
      setSubscriptions((current) =>
        current.filter(
          (item) => item.subscriptionId !== subscription.subscriptionId,
        ),
      );
      setNotice(`已删除订阅「${subscription.name}」。`);
      setAnnouncement(`已删除通知订阅 ${subscription.name}`);
      setConfirmDelete(null);
      refreshCurrentDeliveries();
    } catch (failure) {
      handleActionFailure(failure);
    } finally {
      setConfirmBusy(false);
    }
  }

  async function rotateConfirmed() {
    if (!confirmRotate) return;
    const subscription = confirmRotate;
    setConfirmBusy(true);
    setActionError("");
    try {
      const rotated = await activeService.rotateSecret(
        scope,
        subscription.subscriptionId,
      );
      setSubscriptions((current) =>
        current.map((item) =>
          item.subscriptionId === subscription.subscriptionId
            ? {
                ...item,
                secretPrefix: rotated.secretPrefix,
                hasSecret: true,
                metadataVersion: rotated.metadataVersion,
              }
            : item,
        ),
      );
      setOneTimeSecret({
        secret: rotated.secret,
        subscriptionName: subscription.name,
        kind: "rotated",
      });
      setNotice(`已轮换订阅「${subscription.name}」的签名密钥。`);
      setAnnouncement(`已轮换订阅 ${subscription.name} 的签名密钥`);
      setConfirmRotate(null);
    } catch (failure) {
      handleActionFailure(failure);
    } finally {
      setConfirmBusy(false);
    }
  }

  function startTestPolling(subscriptionId: string) {
    cancelPolling();
    const seq = pollSeq.current;
    const controller = new AbortController();
    pollControllerRef.current = controller;
    const stop = startAdaptivePoll({
      signal: controller.signal,
      initialDelayMs: 1000,
      maxDelayMs: 5000,
      maxAttempts: 15,
      maxConsecutiveErrors: 15,
      poll: async () => {
        const page = await activeService.listDeliveries(
          scope,
          {
            limit: 20,
            subscriptionId,
          },
          controller.signal,
        );
        if (seq !== pollSeq.current || controller.signal.aborted) return false;
        const latest = page.items.find((item) => item.isTest);
        if (!latest) return true;
        setDeliveries((current) =>
          deliveryMatchesFilter(
            latest,
            deliveryFilterRef.current,
            subscriptionsRef.current,
          )
            ? mergeLatestDelivery(current, latest)
            : current,
        );
        if (latest.state === "pending") return true;
        const message = `测试投递已完成：${DELIVERY_STATE_LABELS[latest.state]}。`;
        setNotice(message);
        setAnnouncement(message);
        return false;
      },
      onError: () => {
        // The delivery list stays as-is; adaptive backoff retries until the
        // attempt budget is exhausted or the page is unmounted.
      },
    });
    pollStopRef.current = stop;
    pollSeq.current = seq;
  }

  async function runTest(subscription: WebhookSubscription) {
    if (archivedReadOnly) return;
    setBusySubscriptionId(subscription.subscriptionId);
    setActionError("");
    try {
      const test = await activeService.testSubscription(
        scope,
        subscription.subscriptionId,
      );
      const message = `已加入测试投递（${test.deliveryId}），结果将写入投递记录。`;
      setNotice(message);
      setAnnouncement(message);
      startTestPolling(subscription.subscriptionId);
    } catch (failure) {
      handleActionFailure(failure);
    } finally {
      setBusySubscriptionId(null);
    }
  }

  async function copySecret() {
    if (!oneTimeSecret) return;
    const copied = await copyTextToClipboard(oneTimeSecret.secret);
    setAnnouncement(copied ? "已复制签名密钥" : "无法访问剪贴板，请手动复制");
  }

  const eligibleDeliveryIds = useMemo(
    () =>
      deliveries
        .filter(isWebhookDeliveryReplayable)
        .map((delivery) => delivery.deliveryId),
    [deliveries],
  );
  const selectedDeliverySet = useMemo(
    () => new Set(selectedDeliveryIds),
    [selectedDeliveryIds],
  );
  const allEligibleDeliveriesSelected =
    eligibleDeliveryIds.length > 0 &&
    eligibleDeliveryIds.every((id) => selectedDeliverySet.has(id));
  const someEligibleDeliveriesSelected =
    !allEligibleDeliveriesSelected &&
    eligibleDeliveryIds.some((id) => selectedDeliverySet.has(id));

  const toggleDeliverySelection = useCallback(
    (deliveryId: string, checked: boolean) => {
      if (archivedReadOnly) return;
      setActionError("");
      setSelectedDeliveryIds((prev) => {
        if (checked) {
          if (prev.includes(deliveryId)) return prev;
          if (prev.length >= WEBHOOK_REPLAY_BULK_MAX) {
            setActionError(
              `单次最多勾选 ${WEBHOOK_REPLAY_BULK_MAX} 条可重放投递，请先完成当前批次。`,
            );
            return prev;
          }
          return [...prev, deliveryId];
        }
        return prev.filter((id) => id !== deliveryId);
      });
    },
    [archivedReadOnly],
  );

  const toggleAllDeliveries = useCallback(
    (checked: boolean) => {
      if (archivedReadOnly) return;
      setActionError("");
      if (!checked) {
        const pageSet = new Set(eligibleDeliveryIds);
        setSelectedDeliveryIds((prev) => prev.filter((id) => !pageSet.has(id)));
        return;
      }
      setSelectedDeliveryIds((prev) => {
        const merged = [...prev];
        for (const id of eligibleDeliveryIds) {
          if (merged.includes(id)) continue;
          if (merged.length >= WEBHOOK_REPLAY_BULK_MAX) {
            setActionError(
              `已自动截取前 ${WEBHOOK_REPLAY_BULK_MAX} 条可重放投递（单次上限 ${WEBHOOK_REPLAY_BULK_MAX}）。`,
            );
            break;
          }
          merged.push(id);
        }
        return merged;
      });
    },
    [archivedReadOnly, eligibleDeliveryIds],
  );

  async function replayOneDelivery(delivery: WebhookDelivery) {
    if (
      archivedReadOnly ||
      !isWebhookDeliveryReplayable(delivery) ||
      busyDeliveryId ||
      bulkReplayBusy
    ) {
      return;
    }
    setBusyDeliveryId(delivery.deliveryId);
    setActionError("");
    setNotice("");
    setBulkReplayReceipt(null);
    try {
      const result = await activeService.replayDelivery(
        scope,
        delivery.deliveryId,
        randomId(),
      );
      setDeliveries((current) =>
        current.map((item) =>
          item.deliveryId === delivery.deliveryId
            ? {
                ...item,
                state: result.state,
                attempts: 0,
                completedAt: null,
                errorCode: null,
                errorMessage: null,
                responseStatus: null,
                durationMs: null,
                replayCount: result.replayCount,
                lastReplayedAt: result.lastReplayedAt,
              }
            : item,
        ),
      );
      setSelectedDeliveryIds((prev) =>
        prev.filter((id) => id !== delivery.deliveryId),
      );
      const message = `已将投递 ${result.deliveryId} 重置为待投递（累计重放 ${result.replayCount} 次）。`;
      setNotice(message);
      setAnnouncement(message);
      refreshCurrentDeliveries();
    } catch (failure) {
      if (failure instanceof WebhookError && failure.status === 404) {
        setSelectedDeliveryIds((prev) =>
          prev.filter((id) => id !== delivery.deliveryId),
        );
        setActionError("该投递记录不存在或已移出当前作用域，已刷新列表。");
        refreshCurrentDeliveries();
        return;
      }
      handleActionFailure(failure);
    } finally {
      setBusyDeliveryId(null);
    }
  }

  async function replaySelectedDeliveries() {
    if (archivedReadOnly || bulkReplayBusy || busyDeliveryId) return;
    const validation = validateWebhookBulkReplaySelection(selectedDeliveryIds);
    if (validation) {
      setActionError(validation);
      return;
    }
    setBulkReplayBusy(true);
    setActionError("");
    setNotice("");
    setBulkReplayReceipt(null);
    try {
      const result = await activeService.bulkReplayDeliveries(
        scope,
        selectedDeliveryIds,
        randomId(),
      );
      setBulkReplayReceipt(result);
      const failedIds = result.items
        .filter((item) => !item.ok)
        .map((item) => item.id);
      setSelectedDeliveryIds(failedIds);
      const message =
        result.failed === 0
          ? `批量重放完成：全部 ${result.succeeded} 条投递已重置为待投递。`
          : `批量重放部分完成：成功 ${result.succeeded} 条，失败 ${result.failed} 条（失败项已保留勾选）。`;
      setNotice(message);
      setAnnouncement(message);
      refreshCurrentDeliveries();
    } catch (failure) {
      handleActionFailure(failure);
    } finally {
      setBulkReplayBusy(false);
    }
  }

  const enabledCount = subscriptions.filter((item) => item.enabled).length;
  const latestDelivery = deliveries[0] ?? null;
  const deliveriesFiltered = Boolean(
    deliveryFilter.state ||
    deliveryFilter.channel ||
    deliveryFilter.subscriptionId,
  );

  // 两个列定义都被 memo（行级 memo 依赖列数组引用稳定）。闭包里读到的状态必须进
  // 依赖，否则拿到的是首次渲染的空值；每次渲染都新建的操作函数经 ref 转发，
  // 既不破坏列数组稳定性，也不会调用过期的闭包。
  const subscriptionActions = useRef({ toggleEnabled, runTest });
  subscriptionActions.current = { toggleEnabled, runTest };
  const subscriptionColumns: DataTableColumn<WebhookSubscription>[] = useMemo<
    DataTableColumn<WebhookSubscription>[]
  >(
    () => [
      {
        id: "name",
        header: "名称",
        cell: (subscription) => (
          <div className="min-w-0 space-y-0.5">
            <p className="truncate text-[13px] font-medium text-foreground">
              {subscription.name}
            </p>
            <CopyableId
              value={subscription.subscriptionId}
              label="订阅 ID"
              truncate={{ head: 10, tail: 4 }}
            />
          </div>
        ),
      },
      {
        id: "channel",
        header: "渠道",
        cell: (subscription) => (
          <StatusBadge tone="info">
            {CHANNEL_LABELS[subscription.channel]}
          </StatusBadge>
        ),
      },
      {
        id: "scope",
        header: "作用域",
        cell: (subscription) => scopedSubscriptionLabel(subscription),
      },
      {
        id: "events",
        header: "事件过滤",
        cell: (subscription) => (
          <span className="block max-w-[260px] text-xs text-muted-foreground">
            {describeEventFilters(subscription.eventFilters)}
          </span>
        ),
      },
      {
        id: "secret",
        header: "签名密钥",
        cell: (subscription) =>
          subscription.hasSecret ? (
            <span className="font-mono text-xs text-muted-foreground">
              {subscription.secretPrefix ?? "已设置"}…
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          ),
      },
      {
        id: "enabled",
        header: "启用",
        cell: (subscription) => (
          <Switch
            checked={subscription.enabled}
            disabled={
              archivedReadOnly ||
              busySubscriptionId === subscription.subscriptionId
            }
            onCheckedChange={() =>
              void subscriptionActions.current.toggleEnabled(subscription)
            }
            aria-label={`${subscription.enabled ? "停用" : "启用"}订阅 ${subscription.name}`}
          />
        ),
      },
      {
        id: "lastDelivery",
        header: "最近投递",
        cell: (subscription) => {
          const delivery = deliveries.find(
            (item) => item.subscriptionId === subscription.subscriptionId,
          );
          return delivery ? (
            <StatusBadge tone={STATE_TONE[delivery.state]} dot>
              {DELIVERY_STATE_LABELS[delivery.state]}
            </StatusBadge>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          );
        },
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (subscription) =>
          archivedReadOnly ? (
            <span className="text-xs text-muted-foreground">只读</span>
          ) : (
            <TableRowActions
              overflowAriaLabel={`更多操作：${subscription.name}`}
              inlineActions={[
                {
                  id: "edit",
                  label: "编辑",
                  onClick: () => setEditor({ mode: "edit", subscription }),
                  disabled: busySubscriptionId === subscription.subscriptionId,
                },
                {
                  id: "test",
                  label: "测试",
                  onClick: () =>
                    void subscriptionActions.current.runTest(subscription),
                  loading: busySubscriptionId === subscription.subscriptionId,
                  loadingText: "测试中…",
                  disabled: busySubscriptionId !== null,
                },
              ]}
              overflowActions={[
                ...(channelCapabilities(subscription.channel).canRotateSecret
                  ? [
                      {
                        id: "rotate",
                        label: "轮换密钥",
                        onSelect: () => setConfirmRotate(subscription),
                      },
                    ]
                  : []),
                {
                  id: "delete",
                  label: "删除订阅",
                  variant: "destructive" as const,
                  onSelect: () => setConfirmDelete(subscription),
                },
              ]}
            />
          ),
      },
    ],
    [archivedReadOnly, busySubscriptionId, deliveries],
  );

  const subscriptionPageCount = Math.max(
    1,
    Math.ceil(subscriptions.length / SUBSCRIPTIONS_PAGE_SIZE),
  );
  const safeSubscriptionPage = Math.min(
    subscriptionPageIndex,
    subscriptionPageCount - 1,
  );
  const subscriptionPageRows = useMemo(
    () =>
      subscriptions.slice(
        safeSubscriptionPage * SUBSCRIPTIONS_PAGE_SIZE,
        (safeSubscriptionPage + 1) * SUBSCRIPTIONS_PAGE_SIZE,
      ),
    [subscriptions, safeSubscriptionPage],
  );

  const deliveryActions = useRef({
    toggleDeliverySelection,
    toggleAllDeliveries,
    replayOneDelivery,
  });
  deliveryActions.current = {
    toggleDeliverySelection,
    toggleAllDeliveries,
    replayOneDelivery,
  };

  const deliveryColumns: DataTableColumn<WebhookDelivery>[] = useMemo<
    DataTableColumn<WebhookDelivery>[]
  >(
    () => [
      {
        id: "select",
        header: (
          <Checkbox
            aria-label="全选本页可重放投递"
            checked={
              allEligibleDeliveriesSelected
                ? true
                : someEligibleDeliveriesSelected
                  ? "indeterminate"
                  : false
            }
            disabled={
              archivedReadOnly ||
              eligibleDeliveryIds.length === 0 ||
              bulkReplayBusy
            }
            onCheckedChange={(value) =>
              deliveryActions.current.toggleAllDeliveries(value === true)
            }
          />
        ),
        cell: (delivery) => {
          const replayable = isWebhookDeliveryReplayable(delivery);
          return (
            <Checkbox
              aria-label={
                replayable
                  ? `选择投递 ${delivery.deliveryId}`
                  : delivery.isTest
                    ? `测试投递 ${delivery.deliveryId} 不可重放`
                    : `投递 ${delivery.deliveryId} 状态非已终止，不可重放`
              }
              checked={selectedDeliverySet.has(delivery.deliveryId)}
              disabled={archivedReadOnly || !replayable || bulkReplayBusy}
              onCheckedChange={(value) =>
                deliveryActions.current.toggleDeliverySelection(
                  delivery.deliveryId,
                  value === true,
                )
              }
            />
          );
        },
      },
      {
        id: "createdAt",
        header: "时间",
        cell: (delivery) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {formatTime(delivery.createdAt)}
          </span>
        ),
      },
      {
        id: "event",
        header: "事件",
        cell: (delivery) => (
          <div className="min-w-0 space-y-1">
            <p className="text-[13px] text-foreground">
              {describeDeliveryEvent(delivery)}
            </p>
            {delivery.isTest && <StatusBadge tone="warning">测试</StatusBadge>}
          </div>
        ),
      },
      {
        id: "channel",
        header: "渠道",
        cell: (delivery) => {
          const channel = deliveryChannel(delivery, subscriptions);
          return channel ? (
            CHANNEL_LABELS[channel]
          ) : (
            <span className="text-muted-foreground">—</span>
          );
        },
      },
      {
        id: "subscription",
        header: "订阅",
        cell: (delivery) => (
          <div className="min-w-0 space-y-0.5">
            <p className="max-w-[200px] truncate text-xs text-foreground">
              {subscriptionName(subscriptions, delivery.subscriptionId)}
            </p>
            <CopyableId
              value={delivery.subscriptionId}
              label="订阅 ID"
              iconOnly
            />
          </div>
        ),
      },
      {
        id: "state",
        header: "状态",
        cell: (delivery) => (
          <StatusBadge tone={STATE_TONE[delivery.state]} dot>
            {DELIVERY_STATE_LABELS[delivery.state]}
          </StatusBadge>
        ),
      },
      {
        id: "attempts",
        header: "尝试",
        cell: (delivery) => (
          <span className="whitespace-nowrap text-xs tabular-nums">
            {delivery.attempts}/{delivery.maxAttempts}
          </span>
        ),
      },
      {
        id: "responseStatus",
        header: "HTTP 状态",
        cell: (delivery) =>
          delivery.responseStatus === null ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <span className="text-xs tabular-nums">
              {delivery.responseStatus}
            </span>
          ),
      },
      {
        id: "duration",
        header: "耗时",
        cell: (delivery) =>
          delivery.durationMs === null ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <span className="whitespace-nowrap text-xs tabular-nums">
              {delivery.durationMs} ms
            </span>
          ),
      },
      {
        id: "error",
        header: "错误码",
        cell: (delivery) =>
          delivery.errorCode ? (
            <span
              className="font-mono text-xs text-destructive-surface-foreground"
              title={delivery.errorMessage ?? undefined}
            >
              {delivery.errorCode}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: "replay",
        header: "重放次数 / 最近时间",
        cell: (delivery) => {
          const count = delivery.replayCount ?? 0;
          if (count === 0 && !delivery.lastReplayedAt) {
            return <span className="text-xs text-muted-foreground">—</span>;
          }
          return (
            <div className="space-y-0.5 text-xs tabular-nums">
              <span className="font-medium text-foreground">{count} 次</span>
              {delivery.lastReplayedAt && (
                <span className="block whitespace-nowrap text-[11px] text-muted-foreground">
                  {formatTime(delivery.lastReplayedAt)}
                </span>
              )}
            </div>
          );
        },
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (delivery) => {
          if (!isWebhookDeliveryReplayable(delivery)) {
            return (
              <span className="text-xs text-muted-foreground">
                {delivery.isTest ? "测试不可重放" : "—"}
              </span>
            );
          }
          if (archivedReadOnly) {
            return <span className="text-xs text-muted-foreground">只读</span>;
          }
          const sub = subscriptions.find(
            (item) => item.subscriptionId === delivery.subscriptionId,
          );
          const subDisabled = sub ? !sub.enabled : false;
          return (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid={`webhook-delivery-replay-${delivery.deliveryId}`}
              disabled={
                busyDeliveryId === delivery.deliveryId || bulkReplayBusy
              }
              title={
                subDisabled
                  ? "关联订阅已停用（点击重放将提示启用订阅）"
                  : "原地重置为待投递并重新尝试"
              }
              onClick={() =>
                void deliveryActions.current.replayOneDelivery(delivery)
              }
            >
              {busyDeliveryId === delivery.deliveryId ? "重放中…" : "重放"}
            </Button>
          );
        },
      },
    ],
    [
      allEligibleDeliveriesSelected,
      archivedReadOnly,
      bulkReplayBusy,
      busyDeliveryId,
      eligibleDeliveryIds.length,
      selectedDeliverySet,
      someEligibleDeliveriesSelected,
      subscriptions,
    ],
  );

  return {
    manage,
    archivedReadOnly,
    actionError,
    activeService,
    announcement,
    bulkReplayBusy,
    bulkReplayReceipt,
    busyDeliveryId,
    busySubscriptionId,
    cancelPolling,
    changeFilter,
    confirmBusy,
    confirmDelete,
    confirmRotate,
    copySecret,
    deliveries,
    deliveriesError,
    deliveriesFiltered,
    deliveriesLoading,
    deliveriesSeq,
    deliveryColumns,
    deliveryCursors,
    deliveryFilter,
    deliveryFilterRef,
    deliveryPageIndex,
    describeWebhookBulkItemCode,
    describeWebhookFailure,
    editor,
    enabledCount,
    fetchDeliveries,
    handleActionFailure,
    handleCreated,
    handleUpdated,
    heading,
    latestDelivery,
    nextDeliveryCursor,
    nextDeliveryPage,
    notice,
    oneTimeSecret,
    pollControllerRef,
    pollSeq,
    pollStopRef,
    previousDeliveryPage,
    refreshCurrentDeliveries,
    refreshSubscriptions,
    removeConfirmed,
    replaySelectedDeliveries,
    replaceSubscription,
    restrict,
    restricted,
    rotateConfirmed,
    runTest,
    safeSubscriptionPage,
    selectedDeliveryIds,
    setActionError,
    setAnnouncement,
    setBulkReplayReceipt,
    setBusySubscriptionId,
    setConfirmBusy,
    setConfirmDelete,
    setConfirmRotate,
    setDeliveries,
    setDeliveriesError,
    setDeliveriesLoading,
    setDeliveryCursors,
    setDeliveryFilter,
    setDeliveryPageIndex,
    setEditor,
    setNextDeliveryCursor,
    setNotice,
    setOneTimeSecret,
    setRestricted,
    setSelectedDeliveryIds,
    setSubscriptionPageIndex,
    setSubscriptions,
    setSubscriptionsError,
    setSubscriptionsLoading,
    startTestPolling,
    subscriptionColumns,
    subscriptionPageCount,
    subscriptionPageIndex,
    subscriptionPageRows,
    subscriptions,
    subscriptionsError,
    subscriptionsLoading,
    subscriptionsRef,
    subscriptionsSeq,
    toggleEnabled,
  };
}
