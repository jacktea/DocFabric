import { SmtpSettingsSection } from "./SmtpSettingsSection.tsx";
import { SubscriptionEditor } from "./SubscriptionEditor.tsx";
import { OpsBulkReplayReceiptAlert } from "../../ops/OpsBulkReplayReceiptAlert.tsx";
import {
  CHANNELS,
  CHANNEL_LABELS,
  DELIVERY_STATE_LABELS,
  WEBHOOK_REPLAY_BULK_MAX,
  describeWebhookBulkItemCode,
} from "../../../services/webhookService.ts";
import {
  WebhookScope,
  WebhookService,
} from "../../../services/webhookService.ts";
import {
  STATE_OPTIONS,
  STATE_TONE,
  SUBSCRIPTIONS_PAGE_SIZE,
} from "./notificationShared.ts";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ConsoleIcon,
} from "@docfabric/ui";
import {
  AsyncState,
  ConfirmAction,
  DataTable,
  FilterToolbar,
  ListPage,
  Section,
  StatusBadge,
} from "../../patterns/index.ts";
import { useNotificationsData } from "./useNotificationsData.tsx";

interface NotificationsViewProps {
  scopeKind: "organization" | "project";
  scope: WebhookScope;
  title: string;
  description: string;
  canManage: boolean;
  archived?: boolean;
  service?: WebhookService;
  organizationId: string;
}

export const NotificationsView: React.FC<NotificationsViewProps> = ({
  scopeKind,
  scope,
  title,
  description,
  canManage,
  archived = false,
  service,
  organizationId,
}) => {
  const {
    manage,
    archivedReadOnly,
    actionError,
    activeService,
    announcement,
    bulkReplayBusy,
    bulkReplayReceipt,
    busyDeliveryId,
    changeFilter,
    confirmBusy,
    confirmDelete,
    confirmRotate,
    copySecret,
    deliveries,
    deliveriesError,
    deliveriesFiltered,
    deliveriesLoading,
    deliveryColumns,
    deliveryFilter,
    deliveryPageIndex,
    editor,
    enabledCount,
    handleCreated,
    handleUpdated,
    heading,
    latestDelivery,
    nextDeliveryCursor,
    nextDeliveryPage,
    notice,
    oneTimeSecret,
    previousDeliveryPage,
    refreshCurrentDeliveries,
    refreshSubscriptions,
    removeConfirmed,
    replaySelectedDeliveries,
    restricted,
    rotateConfirmed,
    safeSubscriptionPage,
    selectedDeliveryIds,
    setActionError,
    setAnnouncement,
    setConfirmDelete,
    setConfirmRotate,
    setEditor,
    setNotice,
    setOneTimeSecret,
    setSelectedDeliveryIds,
    setSubscriptionPageIndex,
    subscriptionColumns,
    subscriptionPageCount,
    subscriptionPageRows,
    subscriptions,
    subscriptionsError,
    subscriptionsLoading,
  } = useNotificationsData({
    scope,
    canManage,
    archived,
    service,
  });

  if (!manage || restricted) {
    return (
      <AsyncState
        state="unauthorized"
        variant="page"
        unauthorizedKind="forbidden"
        description="通知订阅与投递记录仅对组织管理员或项目管理员开放；此页不请求订阅、目标地址或密钥信息。"
      />
    );
  }

  return (
    <>
      <ListPage
        header={{
          title,
          headingRef: heading,
          description,
          meta: (
            <StatusBadge tone={archived ? "warning" : "accent"}>
              {archived
                ? "已归档 · 只读"
                : scopeKind === "organization"
                  ? "组织管理员"
                  : "项目管理员"}
            </StatusBadge>
          ),
          actions: (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={subscriptionsLoading}
                onClick={() => {
                  void refreshSubscriptions();
                  refreshCurrentDeliveries();
                }}
              >
                <ConsoleIcon name="refresh" size={14} />
                刷新
              </Button>
              {!archivedReadOnly && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setActionError("");
                    setEditor({ mode: "create" });
                  }}
                >
                  <ConsoleIcon name="add" size={16} />
                  新建订阅
                </Button>
              )}
            </>
          ),
        }}
        banners={
          <>
            {archivedReadOnly && (
              <Alert variant="warning" role="status">
                <ConsoleIcon name="archive" size={16} />
                <AlertDescription>
                  项目已归档：新建、编辑、启停、测试、轮换与删除均被冻结；订阅与历史投递记录仍可只读查看。
                </AlertDescription>
              </Alert>
            )}
            {notice && (
              <Alert variant="success" role="status">
                <ConsoleIcon name="check_circle" size={16} />
                <AlertDescription>{notice}</AlertDescription>
              </Alert>
            )}
            {oneTimeSecret && (
              <Alert
                variant="warning"
                role="status"
                data-testid="webhook-onetime-secret"
              >
                <ConsoleIcon name="key" size={16} />
                <AlertTitle>签名密钥只显示一次</AlertTitle>
                <AlertDescription className="w-full space-y-2.5">
                  <p>
                    订阅「{oneTimeSecret.subscriptionName}」
                    {oneTimeSecret.kind === "created"
                      ? "已创建。"
                      : "的密钥已轮换。"}
                    请立即复制并妥善保存；关闭后将无法再次查看完整密钥。
                  </p>
                  <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center">
                    <code className="min-w-0 flex-1 rounded-lg border border-warning-border bg-surface px-3 py-2 font-mono text-xs break-all text-foreground">
                      {oneTimeSecret.secret}
                    </code>
                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => void copySecret()}
                      >
                        复制
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setOneTimeSecret(null)}
                      >
                        我已保存
                      </Button>
                    </div>
                  </div>
                </AlertDescription>
              </Alert>
            )}
            {actionError && (
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription>{actionError}</AlertDescription>
              </Alert>
            )}
            {subscriptionsError && subscriptions.length > 0 && (
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription>
                  {subscriptionsError.message}
                </AlertDescription>
              </Alert>
            )}
          </>
        }
        summaryBar={{
          ariaLabel:
            scopeKind === "organization" ? "组织通知摘要" : "项目通知摘要",
          items: [
            {
              id: "subscriptions",
              label: "订阅",
              value: subscriptionsLoading
                ? "正在加载…"
                : `${subscriptions.length} 个`,
              tone: "accent",
              emphasis: true,
            },
            {
              id: "enabled",
              label: "启用中",
              value: subscriptionsLoading ? null : `${enabledCount} 个`,
              tone: enabledCount ? "success" : "neutral",
            },
            {
              id: "latest-delivery",
              label: "最近投递",
              value: deliveriesLoading
                ? null
                : latestDelivery
                  ? DELIVERY_STATE_LABELS[latestDelivery.state]
                  : "尚无投递",
              tone: latestDelivery
                ? STATE_TONE[latestDelivery.state]
                : "neutral",
            },
          ],
          hint:
            scopeKind === "organization"
              ? "组织级订阅观察该组织全部项目的事件；项目级订阅在项目页维护。"
              : "项目级订阅只接收本项目事件；组织级订阅与 SMTP 配置在组织设置维护。",
        }}
      >
        {scopeKind === "organization" ? (
          <SmtpSettingsSection
            organizationId={organizationId}
            service={activeService}
            onNotice={(message) => {
              setNotice(message);
              setAnnouncement(message);
            }}
            onAnnouncement={setAnnouncement}
          />
        ) : (
          <Section
            title="SMTP 邮件配置"
            description="邮件渠道共享组织级 SMTP 配置，项目页仅作只读说明。"
          >
            <div className="p-4 sm:p-5">
              <Alert variant="info" role="status">
                <ConsoleIcon name="lock" size={16} />
                <AlertDescription>
                  使用组织级 SMTP 配置；本页不读取组织 SMTP
                  设置。需要调整发件服务器或凭据时，请联系组织管理员在「通知与
                  Webhooks」维护。
                </AlertDescription>
              </Alert>
            </div>
          </Section>
        )}

        <Section
          title="通知订阅"
          description="订阅名称、渠道、事件过滤与启用状态；启停会先读取最新 ETag 再提交。"
          actions={
            <span className="text-xs text-muted-foreground">
              {subscriptions.length} 个订阅
            </span>
          }
        >
          {subscriptionsLoading && !subscriptions.length ? (
            <AsyncState
              state="loading"
              variant="compact"
              loadingLabel="正在加载通知订阅…"
            />
          ) : subscriptionsError && !subscriptions.length ? (
            <AsyncState
              state="error"
              variant="compact"
              error={subscriptionsError}
              title="无法加载通知订阅"
              description={subscriptionsError.message}
              primaryAction={{
                label: "重试",
                onClick: () => void refreshSubscriptions(),
              }}
            />
          ) : (
            <DataTable
              ariaLabel="通知订阅列表"
              columns={subscriptionColumns}
              rows={subscriptionPageRows}
              pagination={
                subscriptions.length > SUBSCRIPTIONS_PAGE_SIZE
                  ? {
                      itemCount: subscriptionPageRows.length,
                      total: subscriptions.length,
                      pageNumber: safeSubscriptionPage + 1,
                      pageSize: SUBSCRIPTIONS_PAGE_SIZE,
                      summary: `第 ${safeSubscriptionPage + 1} / ${subscriptionPageCount} 页`,
                      onPrev:
                        safeSubscriptionPage > 0
                          ? () =>
                              setSubscriptionPageIndex(safeSubscriptionPage - 1)
                          : undefined,
                      onNext:
                        safeSubscriptionPage < subscriptionPageCount - 1
                          ? () =>
                              setSubscriptionPageIndex(safeSubscriptionPage + 1)
                          : undefined,
                      prevDisabled: safeSubscriptionPage === 0,
                      nextDisabled:
                        safeSubscriptionPage >= subscriptionPageCount - 1,
                    }
                  : null
              }
              getRowKey={(subscription) => subscription.subscriptionId}
              minWidthClassName="min-w-[1100px]"
              emptyTitle="还没有通知订阅"
              emptyDescription={
                archivedReadOnly
                  ? "项目归档后不能新建订阅；请联系组织管理员。"
                  : "创建订阅后，指定事件会推送到 Webhook 或 IM 渠道。"
              }
              emptyAction={
                archivedReadOnly
                  ? undefined
                  : {
                      label: "新建订阅",
                      onClick: () => setEditor({ mode: "create" }),
                    }
              }
            />
          )}
        </Section>

        <Section
          title="投递记录"
          description="按状态、渠道与订阅筛选；仅「已终止」且非测试的投递支持单条或批量（≤50）原地重放。"
          actions={
            <span className="text-xs text-muted-foreground">
              第 {deliveryPageIndex + 1} 页
            </span>
          }
        >
          {bulkReplayReceipt && (
            <div className="px-4 pt-3">
              <OpsBulkReplayReceiptAlert
                receipt={bulkReplayReceipt}
                testId="webhook-bulk-replay-receipt"
                describeCode={describeWebhookBulkItemCode}
              />
            </div>
          )}
          {selectedDeliveryIds.length > 0 && !archivedReadOnly && (
            <div
              data-testid="webhook-deliveries-bulk-bar"
              className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/30 bg-accent/60 px-4 py-2 text-xs"
            >
              <span className="font-medium text-foreground">
                已勾选 {selectedDeliveryIds.length} 条可重放投递（单次最多{" "}
                {WEBHOOK_REPLAY_BULK_MAX} 条）
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  data-testid="webhook-bulk-replay-btn"
                  disabled={bulkReplayBusy || busyDeliveryId !== null}
                  onClick={() => void replaySelectedDeliveries()}
                >
                  <ConsoleIcon name="refresh" size={14} />
                  {bulkReplayBusy
                    ? "批量重放中…"
                    : `批量重放 (${selectedDeliveryIds.length})`}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={bulkReplayBusy}
                  onClick={() => setSelectedDeliveryIds([])}
                >
                  清空勾选
                </Button>
              </div>
            </div>
          )}
          <FilterToolbar
            variant="flush"
            filters={[
              {
                id: "delivery-state",
                label: "状态",
                value: deliveryFilter.state,
                onChange: (value) => changeFilter({ state: value }),
                options: STATE_OPTIONS,
              },
              {
                id: "delivery-channel",
                label: "渠道",
                value: deliveryFilter.channel,
                onChange: (value) => changeFilter({ channel: value }),
                options: [
                  { value: "", label: "全部渠道" },
                  ...CHANNELS.map((channel) => ({
                    value: channel,
                    label: CHANNEL_LABELS[channel],
                  })),
                ],
              },
              {
                id: "delivery-subscription",
                label: "订阅",
                value: deliveryFilter.subscriptionId,
                onChange: (value) => changeFilter({ subscriptionId: value }),
                options: [
                  { value: "", label: "全部订阅" },
                  ...subscriptions.map((subscription) => ({
                    value: subscription.subscriptionId,
                    label: subscription.name,
                  })),
                ],
                disabled: subscriptionsLoading,
              },
            ]}
            hasActiveFilters={deliveriesFiltered}
            onReset={() =>
              changeFilter({ state: "", channel: "", subscriptionId: "" })
            }
            trailing={
              <span className="text-[11px] text-muted-foreground">
                渠道由订阅联表补齐；订阅读取失败时显示「—」。
              </span>
            }
          />
          <DataTable
            ariaLabel="Webhook 投递记录"
            columns={deliveryColumns}
            rows={deliveries}
            getRowKey={(delivery) => delivery.deliveryId}
            minWidthClassName="min-w-[1260px]"
            loading={deliveriesLoading}
            loadingLabel="正在加载投递记录…"
            error={deliveriesError}
            onRetry={() => refreshCurrentDeliveries()}
            filtered={deliveriesFiltered}
            emptyTitle="还没有投递记录"
            emptyDescription={
              archivedReadOnly
                ? "项目归档后不会产生新的投递。"
                : "事件触发或一键测试后，这里会显示每次投递的状态与错误码。"
            }
            noResultsTitle="当前筛选没有匹配的投递"
            noResultsDescription="调整状态、渠道或订阅筛选后重试。"
            onResetFilters={() =>
              changeFilter({ state: "", channel: "", subscriptionId: "" })
            }
            pagination={{
              summary: `本页 ${deliveries.length} 条`,
              itemCount: deliveries.length,
              pageNumber: deliveryPageIndex + 1,
              pageSize: 20,
              onPrev: deliveryPageIndex > 0 ? previousDeliveryPage : undefined,
              onNext: nextDeliveryCursor ? nextDeliveryPage : undefined,
              prevDisabled: deliveryPageIndex === 0,
              nextDisabled: !nextDeliveryCursor,
              loading: deliveriesLoading,
            }}
          />
        </Section>
      </ListPage>

      <aside className="sr-only" aria-live="polite">
        {announcement}
      </aside>

      {editor && (
        <SubscriptionEditor
          mode={editor.mode}
          subscription={editor.mode === "edit" ? editor.subscription : null}
          scope={scope}
          service={activeService}
          onClose={() => setEditor(null)}
          onCreated={handleCreated}
          onUpdated={handleUpdated}
        />
      )}

      <ConfirmAction
        open={Boolean(confirmDelete)}
        onOpenChange={(open) => {
          if (!open && !confirmBusy) setConfirmDelete(null);
        }}
        ariaLabel="确认删除通知订阅"
        title={`删除订阅「${confirmDelete?.name ?? ""}」？`}
        description="删除会同时移除该订阅的投递记录，队列中尚未发送的投递也会丢弃；该操作不可撤销。"
        cancelLabel="取消"
        confirmLabel="删除订阅"
        confirmVariant="destructive"
        confirming={confirmBusy}
        onConfirm={() => void removeConfirmed()}
      />

      <ConfirmAction
        open={Boolean(confirmRotate)}
        onOpenChange={(open) => {
          if (!open && !confirmBusy) setConfirmRotate(null);
        }}
        ariaLabel="确认轮换签名密钥"
        title={`轮换「${confirmRotate?.name ?? ""}」的签名密钥？`}
        description="新密钥立即生效，旧密钥停止签名；新明文只显示一次。请确认接收端可以更新密钥后再继续。"
        cancelLabel="取消"
        confirmLabel="轮换密钥"
        confirmVariant="destructive"
        confirming={confirmBusy}
        onConfirm={() => void rotateConfirmed()}
      />
    </>
  );
};
