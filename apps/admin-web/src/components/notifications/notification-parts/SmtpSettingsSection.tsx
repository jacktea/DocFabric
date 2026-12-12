import {
  Alert,
  AlertDescription,
  ConsoleIcon,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  Switch,
} from "@docfabric/ui";
import {
  describeWebhookProblem,
  smtpDraftErrors,
  smtpDraftFrom,
  smtpFieldErrorsFromProblem,
  updateSmtpBody,
} from "../../../services/webhookService.ts";
import {
  NotificationSmtpSecurity,
  NotificationSmtpSettings,
  SmtpDraft,
  SmtpDraftErrors,
  WebhookService,
} from "../../../services/webhookService.ts";
import { WebhookError } from "../../../services/webhookService.ts";
import {
  AsyncState,
  FormActions,
  FormField,
  Section,
  StatusBadge,
} from "../../patterns/index.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import { SelectControl } from "../../patterns/SelectControl.tsx";
import { SECURITY_OPTIONS } from "./notificationShared.ts";
interface SmtpSettingsSectionProps {
  organizationId: string;
  service: WebhookService;
  onNotice: (message: string) => void;
  onAnnouncement: (message: string) => void;
}

export const SmtpSettingsSection: React.FC<SmtpSettingsSectionProps> = ({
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
