import {
  Alert,
  AlertDescription,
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
import {
  BUSINESS_EVENT_KINDS,
  CHANNEL_LABELS,
  EVENT_KIND_LABELS,
  channelCapabilities,
  createSubscriptionBody,
  describeEventFilters,
  describeWebhookProblem,
  emptySubscriptionDraft,
  subscriptionDraftErrors,
  subscriptionDraftFrom,
  subscriptionFieldErrorsFromProblem,
  updateSubscriptionBody,
} from "../../../services/webhookService.ts";
import {
  CreatedSubscription,
  SubscriptionDraft,
  SubscriptionDraftErrors,
  TaggedSubscription,
  WebhookScope,
  WebhookService,
  WebhookSubscription,
  WebhookSubscriptionChannel,
} from "../../../services/webhookService.ts";
import { WebhookError } from "../../../services/webhookService.ts";
import {
  AsyncState,
  ConfirmAction,
  DialogTitleWithHelp,
  FormActions,
  FormField,
  OverlayFocusRestorer,
  StatusBadge,
} from "../../patterns/index.ts";
import { useEffect, useRef, useState } from "react";
import {
  CHANNEL_OPTIONS,
  formatTime,
  secretChannelAllowed,
} from "./notificationShared.ts";
import { randomId } from "../../../utils/randomId.ts";
import { SelectControl } from "../../patterns/SelectControl.tsx";
interface SubscriptionEditorProps {
  mode: "create" | "edit";
  subscription: WebhookSubscription | null;
  scope: WebhookScope;
  service: WebhookService;
  onClose: () => void;
  onCreated: (result: CreatedSubscription) => void;
  onUpdated: (result: TaggedSubscription) => void;
}

export const SubscriptionEditor: React.FC<SubscriptionEditorProps> = ({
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
