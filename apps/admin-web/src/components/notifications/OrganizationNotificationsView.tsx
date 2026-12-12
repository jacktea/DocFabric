import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Checkbox,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  Label,
  Switch,
  Textarea,
} from "@docfabric/ui";
import type { Organization, Project } from "../../types.ts";
import { randomId } from "../../utils/randomId.ts";
import { startAdaptivePoll } from "../../utils/adaptivePoll.ts";
import {
  BUSINESS_EVENT_KINDS,
  CHANNELS,
  CHANNEL_LABELS,
  DELIVERY_STATE_LABELS,
  EVENT_KIND_LABELS,
  HttpWebhookService,
  WebhookError,
  channelCapabilities,
  createSubscriptionBody,
  deliveryChannel,
  describeDeliveryEvent,
  describeEventFilters,
  describeWebhookProblem,
  emptySubscriptionDraft,
  mergeLatestDelivery,
  smtpDraftErrors,
  smtpDraftFrom,
  smtpFieldErrorsFromProblem,
  subscriptionDraftErrors,
  subscriptionDraftFrom,
  subscriptionFieldErrorsFromProblem,
  updateSmtpBody,
  updateSubscriptionBody,
  type CreatedSubscription,
  type NotificationSmtpSettings,
  type NotificationSmtpSecurity,
  type SmtpDraft,
  type SmtpDraftErrors,
  type SubscriptionDraft,
  type SubscriptionDraftErrors,
  type TaggedSubscription,
  type WebhookDelivery,
  type WebhookDeliveryState,
  type WebhookScope,
  type WebhookService,
  type WebhookSubscription,
  type WebhookSubscriptionChannel,
} from "../../services/webhookService.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import {
  AsyncState,
  ConfirmAction,
  CopyableId,
  copyTextToClipboard,
  DataTable,
  DialogTitleWithHelp,
  FilterToolbar,
  FormActions,
  FormField,
  ListPage,
  OverlayFocusRestorer,
  Section,
  StatusBadge,
  TableRowActions,
  type DataTableColumn,
  type StatusTone,
} from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { demoServices } from "../../services/demoServices.ts";

const CHANNEL_OPTIONS = CHANNELS.map((channel) => ({
  value: channel,
  label: CHANNEL_LABELS[channel],
}));

const STATE_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "", label: "全部状态" },
  { value: "pending", label: DELIVERY_STATE_LABELS.pending },
  { value: "succeeded", label: DELIVERY_STATE_LABELS.succeeded },
  { value: "dead", label: DELIVERY_STATE_LABELS.dead },
];

const STATE_TONE: Record<WebhookDeliveryState, StatusTone> = {
  pending: "info",
  succeeded: "success",
  dead: "danger",
};

const SECURITY_OPTIONS: readonly {
  value: NotificationSmtpSecurity;
  label: string;
}[] = [
  { value: "starttls", label: "STARTTLS（推荐）" },
  { value: "tls", label: "TLS 直连" },
  { value: "none", label: "明文（仅测试环境）" },
];

function formatTime(value: string | null): string {
  return value ? new Date(value).toLocaleString("zh-CN") : "—";
}

function subscriptionName(
  subscriptions: readonly WebhookSubscription[],
  subscriptionId: string,
): string {
  return (
    subscriptions.find((item) => item.subscriptionId === subscriptionId)
      ?.name ?? subscriptionId
  );
}

function scopedSubscriptionLabel(subscription: WebhookSubscription): string {
  return subscription.projectId ? "项目" : "组织";
}

function deliveryMatchesFilter(
  delivery: WebhookDelivery,
  filter: {
    state: string;
    channel: string;
    subscriptionId: string;
  },
  subscriptions: readonly WebhookSubscription[],
): boolean {
  if (
    filter.subscriptionId &&
    delivery.subscriptionId !== filter.subscriptionId
  )
    return false;
  if (filter.state && delivery.state !== filter.state) return false;
  if (filter.channel) {
    const channel = deliveryChannel(delivery, subscriptions);
    if (channel !== filter.channel) return false;
  }
  return true;
}

function secretChannelAllowed(channel: WebhookSubscriptionChannel): boolean {
  return channelCapabilities(channel).secretRequirement !== "forbidden";
}

// The live console always talks to the real Core; the fixture service is only
// selected by the explicit `?demo=fixture` journey. This is the P3-T068
// wiring fix exposed by the P3-T069 browser pass.
const liveWebhookService = new HttpWebhookService();

/* ------------------------------------------------------------------------- */
/* Subscription editor                                                        */
/* ------------------------------------------------------------------------- */

interface SubscriptionEditorProps {
  mode: "create" | "edit";
  subscription: WebhookSubscription | null;
  scope: WebhookScope;
  service: WebhookService;
  onClose: () => void;
  onCreated: (result: CreatedSubscription) => void;
  onUpdated: (result: TaggedSubscription) => void;
}

const SubscriptionEditor: React.FC<SubscriptionEditorProps> = ({
  mode,
  subscription,
  scope,
  service,
  onClose,
  onCreated,
  onUpdated,
}) => {
  const [basis, setBasis] = useState<TaggedSubscription | null>(null);
  const [draft, setDraft] = useState<SubscriptionDraft>(() =>
    subscription
      ? subscriptionDraftFrom(subscription)
      : emptySubscriptionDraft(),
  );
  const [loadingBasis, setLoadingBasis] = useState(mode === "edit");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<SubscriptionDraftErrors>({});
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<TaggedSubscription | null>(null);
  const [readingLatest, setReadingLatest] = useState(false);
  const [reloadConfirm, setReloadConfirm] = useState(false);
  const [discardConfirm, setDiscardConfirm] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const targetRef = useRef<HTMLTextAreaElement>(null);
  const recipientsRef = useRef<HTMLTextAreaElement>(null);
  const secretRef = useRef<HTMLInputElement>(null);
  const reloadButtonRef = useRef<HTMLButtonElement>(null);
  const reloadFocusPending = useRef(false);
  const wasReloadConfirmOpen = useRef(false);
  const createKeyRef = useRef(randomId());
  const createKeyDirtyRef = useRef(false);

  useEffect(() => {
    if (wasReloadConfirmOpen.current && !reloadConfirm) {
      if (reloadFocusPending.current) {
        reloadFocusPending.current = false;
        nameRef.current?.focus();
      } else {
        reloadButtonRef.current?.focus();
      }
    }
    wasReloadConfirmOpen.current = reloadConfirm;
  }, [reloadConfirm]);

  useEffect(() => {
    if (mode !== "edit" || !subscription) {
      setLoadingBasis(false);
      return;
    }
    let cancelled = false;
    setLoadingBasis(true);
    setError("");
    void (async () => {
      try {
        const tagged = await service.getSubscription(
          scope,
          subscription.subscriptionId,
        );
        if (cancelled) return;
        setBasis(tagged);
        setDraft(subscriptionDraftFrom(tagged.subscription));
      } catch (failure) {
        if (cancelled) return;
        setError(describeFailure(failure));
      } finally {
        if (!cancelled) setLoadingBasis(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, subscription, scope, service]);

  const baselineDraft = basis
    ? subscriptionDraftFrom(basis.subscription)
    : subscription
      ? subscriptionDraftFrom(subscription)
      : emptySubscriptionDraft();
  const dirty =
    !loadingBasis &&
    (mode === "create"
      ? createKeyDirtyRef.current ||
        JSON.stringify(draft) !== JSON.stringify(emptySubscriptionDraft())
      : JSON.stringify(draft) !== JSON.stringify(baselineDraft));

  function describeFailure(failure: unknown): string {
    if (failure instanceof WebhookError)
      return describeWebhookProblem(
        failure.status,
        failure.problem?.code,
        failure.problem?.errors?.[0]?.pointer,
      );
    return "无法完成请求，请检查连接后重试。";
  }

  function focusFirstError(invalid: SubscriptionDraftErrors) {
    if (invalid.name) nameRef.current?.focus();
    else if (invalid.targetUrl) targetRef.current?.focus();
    else if (invalid.recipients) recipientsRef.current?.focus();
    else if (invalid.secret) secretRef.current?.focus();
    else if (invalid.channel)
      document.getElementById("webhook-subscription-channel")?.focus();
  }

  /**
   * 412 never rewrites the local draft: the editor keeps every unsaved value
   * and only an explicit confirmed reload installs the latest representation.
   */
  function handleEditorFailure(failure: unknown) {
    if (!(failure instanceof WebhookError)) {
      setError("无法完成请求，请检查连接后重试。");
      return;
    }
    const message = describeWebhookProblem(
      failure.status,
      failure.problem?.code,
      failure.problem?.errors?.[0]?.pointer,
    );
    setError(message);
    if (failure.status === 412) {
      setConflict(true);
      return;
    }
    if (failure.status === 422) {
      const invalid = subscriptionFieldErrorsFromProblem(failure.problem);
      setFields(invalid);
      focusFirstError(invalid);
    }
    if (failure.problem?.code === "IDEMPOTENCY_KEY_REUSED")
      createKeyRef.current = randomId();
  }

  async function readLatest() {
    setReadingLatest(true);
    setLatest(null);
    setError("");
    try {
      const tagged = await service.getSubscription(
        scope,
        subscription!.subscriptionId,
      );
      setLatest(tagged);
    } catch (failure) {
      setError(describeFailure(failure));
    } finally {
      setReadingLatest(false);
    }
  }

  function installLatest() {
    if (!latest) return;
    setBasis(latest);
    setDraft(subscriptionDraftFrom(latest.subscription));
    setConflict(false);
    setLatest(null);
    setError("");
    setFields({});
  }

  function requestClose() {
    if (saving) return;
    if (dirty) {
      setDiscardConfirm(true);
      return;
    }
    onClose();
  }

  function issueCreateKey(): string {
    if (createKeyDirtyRef.current) {
      createKeyRef.current = randomId();
      createKeyDirtyRef.current = false;
    }
    return createKeyRef.current;
  }

  async function submit() {
    if (saving || loadingBasis || conflict) return;
    const invalid = subscriptionDraftErrors(draft, mode);
    setFields(invalid);
    if (Object.keys(invalid).length) {
      setError("请检查标出的字段。");
      focusFirstError(invalid);
      return;
    }
    if (mode === "edit" && !basis) {
      setError("尚未读取到最新的订阅版本，无法保存。");
      return;
    }
    const body =
      mode === "edit" && basis
        ? updateSubscriptionBody(draft, basis.subscription)
        : null;
    if (mode === "edit" && body && Object.keys(body).length === 0) {
      setError("没有需要保存的修改。");
      return;
    }
    setSaving(true);
    setError("");
    try {
      if (mode === "create") {
        const created = await service.createSubscription(
          scope,
          createSubscriptionBody(draft),
          issueCreateKey(),
        );
        onCreated(created);
        onClose();
      } else {
        const updated = await service.updateSubscription(
          scope,
          subscription!.subscriptionId,
          basis!.etag,
          body ?? {},
        );
        onUpdated(updated);
        onClose();
      }
    } catch (failure) {
      handleEditorFailure(failure);
    } finally {
      setSaving(false);
    }
  }

  function edit<K extends keyof SubscriptionDraft>(
    key: K,
    value: SubscriptionDraft[K],
  ) {
    createKeyDirtyRef.current = true;
    setDraft((current) => ({ ...current, [key]: value }));
    setFields((current) => ({ ...current, [key]: undefined }));
  }

  function selectChannel(channel: WebhookSubscriptionChannel) {
    const capabilities = channelCapabilities(channel);
    createKeyDirtyRef.current = true;
    setDraft((current) => ({
      ...current,
      channel,
      targetUrl: capabilities.requiresTargetUrl ? current.targetUrl : "",
      recipients: capabilities.requiresRecipients ? current.recipients : "",
      secret: secretChannelAllowed(channel) ? current.secret : "",
    }));
    setFields({});
  }

  const capabilities = channelCapabilities(draft.channel);

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) requestClose();
        }}
      >
        <DialogContent
          layout="panel"
          size="lg"
          showCloseButton={!saving}
          aria-describedby={undefined}
        >
          <OverlayFocusRestorer />
          <DialogHeader>
            <DialogTitleWithHelp
              help={
                mode === "create"
                  ? "不同渠道的字段与签名密钥要求不同；创建响应会一次性返回明文密钥，之后只能看到前缀。"
                  : "渠道与签名密钥创建后不可修改；目标 URL 与收件人按原渠道规则整体替换。"
              }
            >
              {mode === "create" ? "新建通知订阅" : "编辑通知订阅"}
            </DialogTitleWithHelp>
          </DialogHeader>

          <form
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <DialogBody className="space-y-4 overflow-x-hidden">
              {loadingBasis && (
                <AsyncState
                  state="loading"
                  variant="compact"
                  loadingLabel="正在读取订阅最新版本…"
                />
              )}
              {error && (
                <Alert variant="destructive" role="alert">
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}

              {conflict && (
                <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-3.5">
                  <p className="text-[13px] text-foreground">
                    服务器拒绝了本次保存：订阅已被其他人修改。当前表单输入完整保留，可先核对最新版本，再决定是否重载。
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      loading={readingLatest}
                      loadingText="正在读取…"
                      onClick={() => void readLatest()}
                    >
                      查看最新版本
                    </Button>
                    {latest && (
                      <Button
                        ref={reloadButtonRef}
                        type="button"
                        variant="outline"
                        onClick={() => setReloadConfirm(true)}
                      >
                        重新载入最新版本
                      </Button>
                    )}
                  </div>
                  {latest && (
                    <dl
                      aria-label="最新订阅版本"
                      className="grid min-w-0 gap-2 text-[13px] sm:grid-cols-2"
                    >
                      <div className="min-w-0">
                        <dt className="text-xs text-muted-foreground">名称</dt>
                        <dd className="break-words text-foreground">
                          {latest.subscription.name}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-xs text-muted-foreground">渠道</dt>
                        <dd className="break-words text-foreground">
                          {CHANNEL_LABELS[latest.subscription.channel]}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-xs text-muted-foreground">
                          事件过滤
                        </dt>
                        <dd className="break-words text-foreground">
                          {describeEventFilters(
                            latest.subscription.eventFilters,
                          )}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-xs text-muted-foreground">
                          更新时间
                        </dt>
                        <dd className="break-words text-foreground">
                          {formatTime(latest.subscription.updatedAt)}
                        </dd>
                      </div>
                    </dl>
                  )}
                </div>
              )}

              <FormField
                id="webhook-subscription-name"
                label="名称"
                required
                error={fields.name}
              >
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    ref={nameRef}
                    autoFocus
                    required
                    maxLength={120}
                    disabled={saving || loadingBasis}
                    value={draft.name}
                    onChange={(event) => edit("name", event.target.value)}
                  />
                )}
              </FormField>

              <Field>
                <FieldLabel htmlFor="webhook-subscription-channel">
                  渠道
                </FieldLabel>
                {mode === "create" ? (
                  <SelectControl
                    id="webhook-subscription-channel"
                    value={draft.channel}
                    disabled={saving || loadingBasis}
                    onChange={(value) =>
                      selectChannel(value as WebhookSubscriptionChannel)
                    }
                    options={CHANNEL_OPTIONS}
                  />
                ) : (
                  <p className="flex min-h-9 flex-wrap items-center gap-2 text-[13px] text-foreground">
                    <StatusBadge tone="info">
                      {CHANNEL_LABELS[draft.channel]}
                    </StatusBadge>
                    <span className="text-xs text-muted-foreground">
                      渠道创建后不可更改
                    </span>
                  </p>
                )}
                {fields.channel && (
                  <FieldDescription className="text-destructive">
                    {fields.channel}
                  </FieldDescription>
                )}
              </Field>

              {capabilities.requiresTargetUrl && (
                <FormField
                  id="webhook-subscription-target-url"
                  label="目标 URL"
                  required
                  description="绝对 http(s) 地址；IM 机器人地址可保留查询串，但不得包含用户名、密码或片段。"
                  error={fields.targetUrl}
                >
                  {(controlProps) => (
                    <Textarea
                      {...controlProps}
                      ref={targetRef}
                      rows={2}
                      required
                      maxLength={2048}
                      className="font-mono"
                      disabled={saving || loadingBasis}
                      value={draft.targetUrl}
                      onChange={(event) =>
                        edit("targetUrl", event.target.value)
                      }
                    />
                  )}
                </FormField>
              )}

              {capabilities.requiresRecipients && (
                <FormField
                  id="webhook-subscription-recipients"
                  label="收件人"
                  required
                  description="每行一个邮箱地址，最多 20 个；保存后按整体替换。"
                  error={fields.recipients}
                >
                  {(controlProps) => (
                    <Textarea
                      {...controlProps}
                      ref={recipientsRef}
                      rows={4}
                      required
                      className="font-mono"
                      disabled={saving || loadingBasis}
                      value={draft.recipients}
                      onChange={(event) =>
                        edit("recipients", event.target.value)
                      }
                    />
                  )}
                </FormField>
              )}

              {mode === "create" && secretChannelAllowed(draft.channel) && (
                <FormField
                  id="webhook-subscription-secret"
                  label="签名密钥"
                  required={capabilities.secretRequirement === "required"}
                  description={
                    capabilities.secretRequirement === "required"
                      ? "通用 Webhook 必须设置；保存后只显示前缀，请立即保存明文。"
                      : "IM 渠道可选；保存后只显示前缀。"
                  }
                  error={fields.secret}
                >
                  {(controlProps) => (
                    <Input
                      {...controlProps}
                      ref={secretRef}
                      type="password"
                      autoComplete="new-password"
                      maxLength={512}
                      disabled={saving || loadingBasis}
                      value={draft.secret}
                      onChange={(event) => edit("secret", event.target.value)}
                    />
                  )}
                </FormField>
              )}

              <Field>
                <FieldLabel>业务事件</FieldLabel>
                <FieldDescription>
                  仅勾选的事件会触发此订阅；留空表示不接收业务事件。
                </FieldDescription>
                <div className="mt-2 grid min-w-0 gap-2 sm:grid-cols-2">
                  {BUSINESS_EVENT_KINDS.map((kind) => (
                    <div
                      key={kind}
                      className="flex min-w-0 items-start gap-2.5 rounded-lg border border-border bg-muted/25 px-3 py-2"
                    >
                      <Checkbox
                        id={`webhook-event-${kind.replace(".", "-")}`}
                        checked={draft.businessEvents[kind]}
                        disabled={saving || loadingBasis}
                        onCheckedChange={(checked) =>
                          edit("businessEvents", {
                            ...draft.businessEvents,
                            [kind]: checked === true,
                          })
                        }
                        className="mt-0.5"
                      />
                      <Label
                        htmlFor={`webhook-event-${kind.replace(".", "-")}`}
                        className="cursor-pointer text-xs leading-relaxed font-normal text-foreground"
                      >
                        {EVENT_KIND_LABELS[kind]}
                        <span className="ml-1 font-mono text-[11px] text-muted-foreground">
                          {kind}
                        </span>
                      </Label>
                    </div>
                  ))}
                </div>
                <div className="mt-3 flex items-start gap-2.5 rounded-lg border border-border bg-muted/35 px-3 py-2.5">
                  <Checkbox
                    id="webhook-subscription-raw-events"
                    checked={draft.rawEvents}
                    disabled={saving || loadingBasis}
                    onCheckedChange={(checked) =>
                      edit("rawEvents", checked === true)
                    }
                    className="mt-0.5"
                  />
                  <Label
                    htmlFor="webhook-subscription-raw-events"
                    className="cursor-pointer text-xs leading-relaxed font-normal text-foreground"
                  >
                    同时订阅原始 core.change.v1
                    变更（仅元数据与版本号，不含正文快照）
                  </Label>
                </div>
              </Field>

              <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/35 px-3 py-2.5">
                <Switch
                  id="webhook-subscription-enabled"
                  checked={draft.enabled}
                  disabled={saving || loadingBasis}
                  onCheckedChange={(checked) => edit("enabled", checked)}
                  aria-label="启用订阅"
                />
                <Label
                  htmlFor="webhook-subscription-enabled"
                  className="cursor-pointer text-xs leading-relaxed font-normal text-foreground"
                >
                  启用订阅；停用后保留配置但不再产生新的投递。
                </Label>
              </div>
            </DialogBody>

            <DialogFooter>
              <FormActions
                borderless
                dirty={dirty}
                dirtyHint="订阅配置有未保存的更改。"
                saving={saving}
                submitLabel={mode === "create" ? "创建订阅" : "保存修改"}
                cancelLabel="取消"
                submitDisabled={saving || loadingBasis || conflict}
                cancelDisabled={saving}
                onCancel={requestClose}
              />
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmAction
        open={reloadConfirm}
        onOpenChange={(open) => {
          if (!open) setReloadConfirm(false);
        }}
        ariaLabel="确认重新载入最新订阅版本"
        title="重新载入最新版本？"
        description="当前未保存的输入会被最新版本覆盖；已保存的订阅不受影响。"
        cancelLabel="继续编辑"
        confirmLabel="确认重新载入"
        confirmVariant="destructive"
        onConfirm={() => {
          reloadFocusPending.current = true;
          installLatest();
          setReloadConfirm(false);
        }}
        onCloseAutoFocus={(event) => {
          if (reloadFocusPending.current || !latest) {
            reloadFocusPending.current = false;
            event.preventDefault();
            nameRef.current?.focus();
          }
        }}
      />

      <ConfirmAction
        open={discardConfirm}
        onOpenChange={(open) => {
          if (!open) setDiscardConfirm(false);
        }}
        ariaLabel="确认放弃未保存的订阅修改"
        title="放弃未保存的修改？"
        description="关闭窗口会丢弃当前输入；已保存的订阅不受影响。"
        cancelLabel="继续编辑"
        confirmLabel="放弃修改"
        confirmVariant="destructive"
        onConfirm={() => {
          setDiscardConfirm(false);
          onClose();
        }}
      />
    </>
  );
};

/* ------------------------------------------------------------------------- */
/* SMTP settings card (Organization scope only)                              */
/* ------------------------------------------------------------------------- */

interface SmtpSettingsSectionProps {
  organizationId: string;
  service: WebhookService;
  onNotice: (message: string) => void;
  onAnnouncement: (message: string) => void;
}

const SmtpSettingsSection: React.FC<SmtpSettingsSectionProps> = ({
  organizationId,
  service,
  onNotice,
  onAnnouncement,
}) => {
  const seqRef = useRef(0);
  const [settings, setSettings] = useState<NotificationSmtpSettings | null>(
    null,
  );
  const [draft, setDraft] = useState<SmtpDraft>(() =>
    smtpDraftFrom({
      organizationId,
      host: "",
      port: 587,
      username: null,
      hasPassword: false,
      fromAddress: "",
      fromName: null,
      security: "starttls",
      enabled: false,
      metadataVersion: "unwritten",
      updatedAt: new Date(0).toISOString(),
    }),
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<SmtpDraftErrors>({});
  const hostRef = useRef<HTMLInputElement>(null);
  const portRef = useRef<HTMLInputElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const fromRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setLoadError("");
    try {
      const tagged = await service.getSmtpSettings(organizationId);
      if (seq !== seqRef.current) return;
      setSettings(tagged.settings);
      setDraft(smtpDraftFrom(tagged.settings));
    } catch (failure) {
      if (seq !== seqRef.current) return;
      setLoadError(describeWebhookFailure(failure));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [organizationId, service]);

  useEffect(() => {
    void load();
    return () => {
      seqRef.current += 1;
    };
  }, [load]);

  useEffect(() => {
    setFields({});
    setError("");
  }, [organizationId]);

  function describeWebhookFailure(failure: unknown): string {
    if (failure instanceof WebhookError)
      return describeWebhookProblem(
        failure.status,
        failure.problem?.code,
        failure.problem?.errors?.[0]?.pointer,
      );
    return "无法读取 SMTP 配置，请检查连接后重试。";
  }

  function focusFirstError(invalid: SmtpDraftErrors) {
    if (invalid.host) hostRef.current?.focus();
    else if (invalid.port) portRef.current?.focus();
    else if (invalid.username) usernameRef.current?.focus();
    else if (invalid.password) passwordRef.current?.focus();
    else if (invalid.fromAddress) fromRef.current?.focus();
  }

  function edit<K extends keyof SmtpDraft>(key: K, value: SmtpDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setFields((current) => ({ ...current, [key]: undefined }));
  }

  async function save() {
    if (saving) return;
    const invalid = smtpDraftErrors(draft, settings);
    setFields(invalid);
    if (Object.keys(invalid).length) {
      setError("请检查标出的 SMTP 字段。");
      focusFirstError(invalid);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const tagged = await service.updateSmtpSettings(
        organizationId,
        updateSmtpBody(draft),
      );
      setSettings(tagged.settings);
      setDraft(smtpDraftFrom(tagged.settings));
      setFields({});
      onNotice("SMTP 配置已保存。");
      onAnnouncement("SMTP 配置已保存");
    } catch (failure) {
      if (failure instanceof WebhookError) {
        setError(
          describeWebhookProblem(
            failure.status,
            failure.problem?.code,
            failure.problem?.errors?.[0]?.pointer,
          ),
        );
        if (failure.status === 422) {
          const next = smtpFieldErrorsFromProblem(failure.problem);
          setFields(next);
          focusFirstError(next);
        }
      } else {
        setError("无法保存 SMTP 配置，请检查连接后重试。");
      }
    } finally {
      setSaving(false);
    }
  }

  const passwordOptions =
    settings?.hasPassword === true
      ? [
          { value: "keep", label: "保留已保存密码" },
          { value: "set", label: "替换密码" },
          { value: "clear", label: "清除用户名与密码" },
        ]
      : [
          { value: "keep", label: "不设置密码" },
          { value: "set", label: "设置密码" },
        ];
  const dirty =
    settings !== null &&
    JSON.stringify(draft) !==
      JSON.stringify({ ...smtpDraftFrom(settings), passwordMode: "keep" });

  return (
    <Section
      id="notification-smtp-heading"
      title="SMTP 邮件配置"
      description="组织级邮件发送配置，供所有 smtp 渠道订阅共用；密码只写不回显。"
      actions={
        <StatusBadge tone={settings?.hasPassword ? "success" : "neutral"}>
          {settings?.hasPassword ? "已设置密码" : "未设置密码"}
        </StatusBadge>
      }
    >
      {!loading && loadError ? (
        <AsyncState
          state="error"
          variant="compact"
          title="无法加载 SMTP 配置"
          description={loadError}
          primaryAction={{ label: "重试", onClick: () => void load() }}
          className="p-4 sm:p-5"
        />
      ) : loading ? (
        <AsyncState
          state="loading"
          variant="compact"
          loadingLabel="正在加载 SMTP 配置…"
          className="p-4 sm:p-5"
        />
      ) : (
        <form
          className="space-y-4 p-4 sm:p-5"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {error && (
            <Alert variant="destructive" role="alert">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            <FormField
              id="notification-smtp-host"
              label="主机"
              required
              error={fields.host}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  ref={hostRef}
                  required
                  maxLength={255}
                  disabled={saving}
                  value={draft.host}
                  onChange={(event) => edit("host", event.target.value)}
                />
              )}
            </FormField>
            <FormField
              id="notification-smtp-port"
              label="端口"
              required
              error={fields.port}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  ref={portRef}
                  required
                  type="number"
                  min={1}
                  max={65535}
                  disabled={saving}
                  value={draft.port}
                  onChange={(event) => edit("port", event.target.value)}
                />
              )}
            </FormField>
            <FormField
              id="notification-smtp-username"
              label="用户名"
              error={fields.username}
              description="与密码成对设置或清除。"
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  ref={usernameRef}
                  maxLength={255}
                  autoComplete="off"
                  disabled={saving}
                  value={draft.username}
                  onChange={(event) => edit("username", event.target.value)}
                />
              )}
            </FormField>
            <Field>
              <FieldLabel htmlFor="notification-smtp-password-mode">
                密码处理
              </FieldLabel>
              <SelectControl
                id="notification-smtp-password-mode"
                value={draft.passwordMode}
                disabled={saving}
                onChange={(value) =>
                  edit("passwordMode", value as SmtpDraft["passwordMode"])
                }
                options={passwordOptions}
              />
              <FieldDescription>
                已保存密码不会回显；省略表示保留，清除会同时清除用户名。
              </FieldDescription>
            </Field>
          </div>
          {draft.passwordMode === "set" && (
            <FormField
              id="notification-smtp-password"
              label="新密码"
              required
              error={fields.password}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  ref={passwordRef}
                  required
                  type="password"
                  autoComplete="new-password"
                  maxLength={512}
                  disabled={saving}
                  value={draft.password}
                  onChange={(event) => edit("password", event.target.value)}
                />
              )}
            </FormField>
          )}
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            <FormField
              id="notification-smtp-from-address"
              label="发件人地址"
              required
              error={fields.fromAddress}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  ref={fromRef}
                  required
                  maxLength={320}
                  disabled={saving}
                  value={draft.fromAddress}
                  onChange={(event) => edit("fromAddress", event.target.value)}
                />
              )}
            </FormField>
            <FormField id="notification-smtp-from-name" label="发件人名称">
              {(controlProps) => (
                <Input
                  {...controlProps}
                  maxLength={120}
                  disabled={saving}
                  value={draft.fromName}
                  onChange={(event) => edit("fromName", event.target.value)}
                />
              )}
            </FormField>
          </div>
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="notification-smtp-security">
                加密方式
              </FieldLabel>
              <SelectControl
                id="notification-smtp-security"
                value={draft.security}
                disabled={saving}
                onChange={(value) =>
                  edit("security", value as NotificationSmtpSecurity)
                }
                options={SECURITY_OPTIONS}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="notification-smtp-enabled">
                启用状态
              </FieldLabel>
              <div className="flex min-h-9 items-center gap-2.5">
                <Switch
                  id="notification-smtp-enabled"
                  checked={draft.enabled}
                  disabled={saving}
                  onCheckedChange={(checked) => edit("enabled", checked)}
                  aria-label="启用 SMTP 邮件发送"
                />
                <span className="text-xs text-muted-foreground">
                  {draft.enabled
                    ? "启用后 smtp 渠道订阅可投递"
                    : "停用后 smtp 订阅不可投递，但配置保留"}
                </span>
              </div>
            </Field>
          </div>
          <FormActions
            dirty={dirty}
            dirtyHint="SMTP 配置有未保存的更改。"
            saving={saving}
            submitLabel="保存 SMTP 配置"
            cancelLabel="刷新"
            cancelDisabled={saving}
            submitDisabled={saving}
            onCancel={() => void load()}
          />
        </form>
      )}
    </Section>
  );
};

/* ------------------------------------------------------------------------- */
/* Shared Notifications view                                                 */
/* ------------------------------------------------------------------------- */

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

interface OneTimeSecret {
  secret: string;
  subscriptionName: string;
  kind: "created" | "rotated";
}

const NotificationsView: React.FC<NotificationsViewProps> = ({
  scopeKind,
  scope,
  title,
  description,
  canManage,
  archived = false,
  service,
  organizationId,
}) => {
  const manage = canManage;
  const archivedReadOnly = manage && archived;
  const activeService = useMemo<WebhookService>(
    () => service ?? demoServices().webhook({ scope, archived }),
    [service, scope, archived],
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
    void fetchDeliveries(next, null);
  }

  function nextDeliveryPage() {
    if (!nextDeliveryCursor) return;
    const cursors = [...deliveryCursors, nextDeliveryCursor];
    const index = deliveryPageIndex + 1;
    setDeliveryCursors(cursors);
    setDeliveryPageIndex(index);
    void fetchDeliveries(deliveryFilter, cursors[index] ?? null);
  }

  function previousDeliveryPage() {
    if (deliveryPageIndex === 0) return;
    const index = deliveryPageIndex - 1;
    setDeliveryPageIndex(index);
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

  const enabledCount = subscriptions.filter((item) => item.enabled).length;
  const latestDelivery = deliveries[0] ?? null;
  const deliveriesFiltered = Boolean(
    deliveryFilter.state ||
    deliveryFilter.channel ||
    deliveryFilter.subscriptionId,
  );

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
            onCheckedChange={() => void toggleEnabled(subscription)}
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
                  onClick: () => void runTest(subscription),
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
    [archivedReadOnly],
  );

  const SUBSCRIPTIONS_PAGE_SIZE = 20;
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

  const deliveryColumns: DataTableColumn<WebhookDelivery>[] = useMemo<
    DataTableColumn<WebhookDelivery>[]
  >(
    () => [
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
    ],
    [title],
  );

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
          description="按状态、渠道与订阅筛选；测试投递带「测试」标识且不重试。"
          actions={
            <span className="text-xs text-muted-foreground">
              第 {deliveryPageIndex + 1} 页
            </span>
          }
        >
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
            minWidthClassName="min-w-[1120px]"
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

/* ------------------------------------------------------------------------- */
/* Public views                                                              */
/* ------------------------------------------------------------------------- */

export interface OrganizationNotificationsViewProps {
  currentOrg: Organization;
  /** Offline fixture mode (`?demo=fixture`); never substitutes real Core validation. */
  demo?: boolean;
  /** Organization administrators may manage; other members get the 403 view. */
  canManage?: boolean;
  service?: WebhookService;
}

/**
 * Organization settings → 「通知与 Webhooks」 (`#/org/notifications`).
 * SMTP configuration, organization-scoped subscriptions and delivery records.
 * Only an Organization administrator can manage; members see a safe 403 view
 * that never requests or renders target URLs or secrets.
 */
export const OrganizationNotificationsView: React.FC<
  OrganizationNotificationsViewProps
> = ({ currentOrg, demo = false, canManage, service }) => {
  const manage = canManage ?? demo;
  const organizationId = demo && !service ? "org-1" : currentOrg.id;
  const scope = useMemo<WebhookScope>(
    () => ({ kind: "organization", organizationId }),
    [organizationId],
  );
  return (
    <NotificationsView
      scopeKind="organization"
      scope={scope}
      title="通知与 Webhooks"
      description="配置组织级 SMTP 邮件发送、订阅外部 Webhook/IM 通知并查看投递记录；签名密钥只显示一次。"
      canManage={manage}
      service={service ?? (demo ? undefined : liveWebhookService)}
      organizationId={organizationId}
    />
  );
};

export interface ProjectNotificationsViewProps {
  currentProject: Project;
  demo?: boolean;
  /** Project administrator or Organization administrator. */
  canManage?: boolean;
  service?: WebhookService;
}

/**
 * Project settings → 「通知」 (`#/projects/{id}/notifications`).
 * Project-scoped subscriptions and delivery records; the Organization SMTP
 * settings are only referenced as a read-only note and never requested here.
 */
export const ProjectNotificationsView: React.FC<
  ProjectNotificationsViewProps
> = ({ currentProject, demo = false, canManage, service }) => {
  const manage = canManage ?? demo;
  const projectId = currentProject.id || "project-airplm";
  const scope = useMemo<WebhookScope>(
    () => ({
      kind: "project",
      organizationId: currentProject.orgId || "org-1",
      projectId,
    }),
    [currentProject.orgId, projectId],
  );
  return (
    <NotificationsView
      scopeKind="project"
      scope={scope}
      title="通知"
      description="维护项目级 Webhook/IM 订阅并查看本项目投递记录；邮件渠道共享组织级 SMTP 配置。"
      canManage={manage}
      archived={currentProject.status === "archived"}
      service={service ?? (demo ? undefined : liveWebhookService)}
      organizationId={currentProject.orgId || "org-1"}
    />
  );
};
