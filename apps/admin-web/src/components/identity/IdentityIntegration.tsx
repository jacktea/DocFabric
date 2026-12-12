import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  ConsoleIcon,
  Input,
  Label,
  Textarea,
} from "@docfabric/ui";
import type { Organization } from "../../types.ts";
import type { Tagged } from "../../services/editorService.ts";
import {
  HttpIdentityService,
  type CoreIdentityAccount,
  type CoreIdentityProvider,
  type CoreIdentityProviderWrite,
  type IdentityService,
} from "../../services/identityService.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import {
  errorStatus,
  viewErrorFrom,
  type ViewError,
} from "../common/listStates.ts";
import {
  AsyncState,
  ConfirmAction,
  FormActions,
  FormField,
  Section,
  SettingsPage,
  StatusBadge,
} from "../patterns/index.ts";
import { buildDisambiguatedLabels } from "../patterns/patternHelpers.ts";
import { demoServices } from "../../services/demoServices.ts";

interface IdentityIntegrationProps {
  currentOrg: Organization;
  demo: boolean;
}

interface FormState {
  issuer: string;
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
  allowedReturnUrls: string;
  enabled: boolean;
}

const emptyForm = (): FormState => ({
  issuer: "",
  clientId: "",
  clientSecret: "",
  callbackUrl:
    typeof window === "undefined"
      ? "/auth/oidc/callback"
      : `${window.location.origin}/auth/oidc/callback`,
  allowedReturnUrls:
    typeof window === "undefined" ? "" : `${window.location.origin}/admin`,
  enabled: true,
});

const formFrom = (provider: CoreIdentityProvider): FormState => ({
  issuer: provider.issuer,
  clientId: provider.clientId,
  clientSecret: "",
  callbackUrl: provider.callbackUrl,
  allowedReturnUrls: provider.allowedReturnUrls.join("\n"),
  enabled: provider.enabled,
});

function splitUrls(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((url) => url.trim())
    .filter(Boolean);
}

export const IdentityIntegration: React.FC<IdentityIntegrationProps> = ({
  currentOrg,
  demo,
}) => {
  const service = useMemo<IdentityService>(
    () =>
      demo
        ? demoServices().identity()
        : new HttpIdentityService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demo],
  );
  const organizationId = demo ? "org-1" : currentOrg.id;

  const [provider, setProvider] = useState<Tagged<CoreIdentityProvider> | null>(
    null,
  );
  const [form, setForm] = useState<FormState>(emptyForm);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<ViewError | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [accounts, setAccounts] = useState<CoreIdentityAccount[]>([]);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [accountsCursor, setAccountsCursor] = useState<string | null>(null);
  const [accountsLoadingMore, setAccountsLoadingMore] = useState(false);
  const [bindUserId, setBindUserId] = useState("");
  const [bindSubject, setBindSubject] = useState("");
  const [binding, setBinding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [unbindTarget, setUnbindTarget] = useState<CoreIdentityAccount | null>(
    null,
  );
  const [unbinding, setUnbinding] = useState(false);

  const loadSeqRef = useRef(0);
  const deleteOpenerRef = useRef<HTMLElement | null>(null);
  const unbindOpenerRef = useRef<HTMLElement | null>(null);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadError(null);
    setError(null);
    setAccountsError(null);
    try {
      const tagged = await service.getProvider(organizationId);
      if (seq !== loadSeqRef.current) return;
      setProvider(tagged);
      setForm(tagged ? formFrom(tagged.value) : emptyForm());
      if (tagged) {
        try {
          const page = await service.listAccounts(organizationId, {
            limit: 100,
          });
          if (seq !== loadSeqRef.current) return;
          setAccounts(page.items);
          setAccountsCursor(page.nextCursor);
        } catch (err) {
          if (seq !== loadSeqRef.current) return;
          setAccounts([]);
          setAccountsError((err as Error).message);
        }
      } else {
        setAccounts([]);
        setAccountsCursor(null);
      }
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setProvider(null);
      setAccounts([]);
      setAccountsCursor(null);
      setLoadError(viewErrorFrom(err));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [organizationId, service]);

  useEffect(() => {
    setProvider(null);
    setAccounts([]);
    setAccountsCursor(null);
    setForm(emptyForm());
    setLoadError(null);
    setError(null);
    setNotice(null);
    setAccountsError(null);
    setConfirmDelete(false);
    setUnbindTarget(null);
    void load();
  }, [load]);

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const baselineForm = useMemo(
    () => (provider ? formFrom(provider.value) : emptyForm()),
    [provider],
  );
  const formDirty =
    form.issuer !== baselineForm.issuer ||
    form.clientId !== baselineForm.clientId ||
    form.clientSecret !== baselineForm.clientSecret ||
    form.callbackUrl !== baselineForm.callbackUrl ||
    form.allowedReturnUrls !== baselineForm.allowedReturnUrls ||
    form.enabled !== baselineForm.enabled;

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const input: CoreIdentityProviderWrite = {
        issuer: form.issuer.trim(),
        clientId: form.clientId.trim(),
        callbackUrl: form.callbackUrl.trim(),
        allowedReturnUrls: splitUrls(form.allowedReturnUrls),
        enabled: form.enabled,
      };
      if (form.clientSecret.trim()) {
        input.clientSecret = form.clientSecret.trim();
      }
      if (!provider && !input.clientSecret) {
        setError("首次配置必须填写客户端 secret；保存后不会再回显。");
        return;
      }
      const hadProvider = Boolean(provider);
      const tagged = await service.saveProvider(
        organizationId,
        input,
        provider?.etag ?? null,
      );
      setProvider(tagged);
      setForm(formFrom(tagged.value));
      setNotice(
        hadProvider
          ? "身份提供方已更新（PUT + If-Match）；secret 保持加密存储。"
          : "身份提供方已创建（PUT + If-None-Match: *）。",
      );
      if (hadProvider) {
        const page = await service.listAccounts(organizationId, { limit: 100 });
        setAccounts(page.items);
        setAccountsCursor(page.nextCursor);
      }
    } catch (err) {
      if (errorStatus(err) === 401) {
        setProvider(null);
        setAccounts([]);
        setLoadError(viewErrorFrom(err));
      } else {
        setError((err as Error).message);
      }
    } finally {
      setSaving(false);
    }
  };

  const loadMoreAccounts = async () => {
    if (!accountsCursor || accountsLoadingMore) return;
    setAccountsLoadingMore(true);
    setAccountsError(null);
    try {
      const page = await service.listAccounts(organizationId, {
        cursor: accountsCursor,
        limit: 100,
      });
      setAccounts((prev) => {
        const byId = new Map(prev.map((account) => [account.userId, account]));
        for (const account of page.items) byId.set(account.userId, account);
        return [...byId.values()];
      });
      setAccountsCursor(page.nextCursor);
    } catch (err) {
      setAccountsError((err as Error).message);
    } finally {
      setAccountsLoadingMore(false);
    }
  };

  const remove = async () => {
    if (!provider || saving) return;
    setSaving(true);
    setError(null);
    try {
      await service.deleteProvider(organizationId, provider.etag);
      setProvider(null);
      setAccounts([]);
      setForm(emptyForm());
      setConfirmDelete(false);
      setNotice("身份提供方已删除；绑定与登录会话随之失效。");
    } catch (err) {
      if (errorStatus(err) === 401) {
        setConfirmDelete(false);
        setProvider(null);
        setAccounts([]);
        setLoadError(viewErrorFrom(err));
      } else {
        setConfirmDelete(false);
        setError((err as Error).message);
      }
    } finally {
      setSaving(false);
    }
  };

  const bind = async (event: React.FormEvent) => {
    event.preventDefault();
    if (binding) return;
    if (!bindUserId.trim() || !bindSubject.trim()) {
      setAccountsError("请填写组织成员 user ID 与 OIDC subject。");
      return;
    }
    setBinding(true);
    setAccountsError(null);
    setNotice(null);
    try {
      const account = await service.bindAccount(
        organizationId,
        bindUserId.trim(),
        bindSubject.trim(),
      );
      setAccounts((current) => [
        ...current.filter((entry) => entry.userId !== account.userId),
        account,
      ]);
      setBindUserId("");
      setBindSubject("");
      setNotice("账号已绑定；该成员可用既有角色与继承授权登录。");
    } catch (err) {
      if (errorStatus(err) === 401) {
        setProvider(null);
        setAccounts([]);
        setLoadError(viewErrorFrom(err));
      } else {
        setAccountsError((err as Error).message);
      }
    } finally {
      setBinding(false);
    }
  };

  const confirmUnbind = async () => {
    if (!unbindTarget || unbinding) return;
    const target = unbindTarget;
    setUnbinding(true);
    setAccountsError(null);
    setNotice(null);
    try {
      await service.unbindAccount(organizationId, target.userId);
      setAccounts((current) =>
        current.filter((entry) => entry.userId !== target.userId),
      );
      setUnbindTarget(null);
      setNotice("绑定已移除；该成员的下一次 SSO 登录会被拒绝。");
    } catch (err) {
      if (errorStatus(err) === 401) {
        setUnbindTarget(null);
        setProvider(null);
        setAccounts([]);
        setLoadError(viewErrorFrom(err));
      } else {
        setUnbindTarget(null);
        setAccountsError((err as Error).message);
      }
    } finally {
      setUnbinding(false);
    }
  };

  if (loading) {
    return (
      <AsyncState
        state="loading"
        variant="page"
        loadingLabel="正在加载身份配置…"
      />
    );
  }

  if (loadError) {
    return (
      <AsyncState
        state="error"
        variant="page"
        error={loadError}
        title="无法加载身份集成"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
      />
    );
  }

  return (
    <>
      <SettingsPage
        as="main"
        header={{
          title: "身份集成",
          meta: (
            <StatusBadge
              tone={
                provider ? (form.enabled ? "success" : "warning") : "neutral"
              }
              dot={Boolean(provider)}
            >
              {!provider ? "未配置" : form.enabled ? "已启用" : "已停用"}
            </StatusBadge>
          ),
          description:
            "每个组织最多一个 OIDC 身份提供方；登录只复用既有组织成员身份，不创建账号、不授予 Project，也不改变 P7-T001 的角色与继承模型。",
        }}
        banners={
          (notice || error) && (
            <div className="space-y-3">
              {notice && (
                <Alert variant="success" role="status">
                  <ConsoleIcon name="check_circle" size={16} />
                  <AlertDescription>{notice}</AlertDescription>
                </Alert>
              )}
              {error && (
                <Alert variant="destructive">
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
            </div>
          )
        }
        aside={
          <Section
            id="identity-bindings-heading"
            title="账号绑定"
            description="只允许绑定当前组织已有的成员；未绑定账号登录返回 403 ACCOUNT_NOT_LINKED，非成员返回 403 ORGANIZATION_ACCESS_DENIED。"
          >
            {!provider ? (
              <AsyncState
                state="empty"
                variant="compact"
                icon="link_off"
                title="尚未配置身份提供方"
                description="先创建身份提供方，之后才能绑定组织成员。"
              />
            ) : (
              <div className="space-y-4">
                {accountsError && (
                  <Alert variant="destructive">
                    <ConsoleIcon name="error" size={16} />
                    <AlertDescription>{accountsError}</AlertDescription>
                  </Alert>
                )}

                <div className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-surface">
                  {accounts.length === 0 ? (
                    <AsyncState
                      state="empty"
                      variant="compact"
                      icon="person_add"
                      title="还没有绑定账号"
                      description="在下方输入成员 user ID 与 IdP subject。"
                    />
                  ) : (
                    (() => {
                      const labels = buildDisambiguatedLabels(
                        accounts.map((entry) => ({
                          id: entry.userId,
                          label: entry.displayName,
                        })),
                      );
                      return accounts.map((account) => (
                        <div
                          key={account.userId}
                          className="flex items-center justify-between gap-3 px-3 py-2.5"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-xs font-medium text-foreground">
                              {labels.get(account.userId) ??
                                account.displayName}
                            </p>
                            <p className="truncate font-mono text-xs text-muted-foreground">
                              {account.subject}
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={unbinding}
                            className="shrink-0 hover:border-destructive-border hover:bg-destructive-surface hover:text-destructive-surface-foreground"
                            onClick={(event) => {
                              unbindOpenerRef.current = event.currentTarget;
                              setUnbindTarget(account);
                            }}
                          >
                            解绑
                          </Button>
                        </div>
                      ));
                    })()
                  )}
                </div>
                {accountsCursor && (
                  <div className="flex justify-center">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      loading={accountsLoadingMore}
                      disabled={accountsLoadingMore}
                      data-testid="identity-accounts-load-more"
                      onClick={() => void loadMoreAccounts()}
                    >
                      加载更多已绑定账号
                    </Button>
                  </div>
                )}

                <form
                  onSubmit={(event) => void bind(event)}
                  className="space-y-3 border-t border-border pt-3"
                >
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                    <FormField
                      id="identity-bind-user"
                      label="成员 user ID"
                      disabled={binding}
                    >
                      {(controlProps) => (
                        <Input
                          {...controlProps}
                          value={bindUserId}
                          disabled={binding}
                          onChange={(event) =>
                            setBindUserId(event.target.value)
                          }
                          placeholder="user-editor-1"
                        />
                      )}
                    </FormField>

                    <FormField
                      id="identity-bind-subject"
                      label="IdP subject"
                      disabled={binding}
                    >
                      {(controlProps) => (
                        <Input
                          {...controlProps}
                          value={bindSubject}
                          disabled={binding}
                          onChange={(event) =>
                            setBindSubject(event.target.value)
                          }
                        />
                      )}
                    </FormField>
                  </div>

                  <Button
                    type="submit"
                    size="sm"
                    variant="secondary"
                    loading={binding}
                    loadingText="绑定中…"
                    disabled={binding}
                  >
                    绑定账号
                  </Button>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    不做 JIT 自动建账号，也不做 directory
                    sync；绑定必须由组织管理员显式完成。
                  </p>
                </form>
              </div>
            )}
          </Section>
        }
      >
        <Section
          id="identity-provider-heading"
          title="身份提供方"
          actions={
            <StatusBadge
              tone={
                provider ? (form.enabled ? "success" : "warning") : "neutral"
              }
            >
              {!provider ? "未配置" : form.enabled ? "已启用" : "已停用"}
            </StatusBadge>
          }
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
            className="space-y-4"
          >
            <FormField
              id="identity-issuer"
              label="Issuer"
              required
              description="必须是绝对 HTTPS URL；discovery、JWKS 与 ID Token 的 iss 均以它为准。"
              disabled={saving}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  value={form.issuer}
                  disabled={saving}
                  onChange={(event) => update("issuer", event.target.value)}
                  placeholder="https://idp.example.com"
                />
              )}
            </FormField>

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                id="identity-client-id"
                label="Client ID"
                required
                disabled={saving}
              >
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    value={form.clientId}
                    disabled={saving}
                    onChange={(event) => update("clientId", event.target.value)}
                  />
                )}
              </FormField>

              <FormField
                id="identity-client-secret"
                label="Client secret"
                required={!provider}
                disabled={saving}
              >
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    type="password"
                    autoComplete="new-password"
                    value={form.clientSecret}
                    disabled={saving}
                    onChange={(event) =>
                      update("clientSecret", event.target.value)
                    }
                    placeholder={
                      provider?.value.hasClientSecret
                        ? "已加密存储；留空表示保持不变"
                        : "首次配置必填"
                    }
                  />
                )}
              </FormField>
            </div>

            <FormField
              id="identity-callback"
              label="回调地址（Callback URL）"
              required
              description="需与 IdP 注册值完全一致；服务端只用已保存配置发起和校验回调。"
              disabled={saving}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  value={form.callbackUrl}
                  disabled={saving}
                  onChange={(event) =>
                    update("callbackUrl", event.target.value)
                  }
                />
              )}
            </FormField>

            <FormField
              id="identity-return-urls"
              label="允许的登录后返回地址（每行一个，显式白名单）"
              description="不在白名单的 returnTo 会在发起登录时返回 400 REDIRECT_URI_NOT_ALLOWED；不接受前缀或 Host 推导。"
              disabled={saving}
            >
              {(controlProps) => (
                <Textarea
                  {...controlProps}
                  rows={3}
                  value={form.allowedReturnUrls}
                  disabled={saving}
                  onChange={(event) =>
                    update("allowedReturnUrls", event.target.value)
                  }
                  className="font-mono"
                />
              )}
            </FormField>

            <div className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/35 px-3 py-2.5">
              <Checkbox
                id="identity-enabled"
                checked={form.enabled}
                disabled={saving}
                onCheckedChange={(checked) =>
                  update("enabled", checked === true)
                }
                className="mt-0.5"
              />
              <Label
                htmlFor="identity-enabled"
                className="cursor-pointer text-xs leading-relaxed font-normal text-foreground"
              >
                启用该身份提供方（停用后登录返回 409
                IDENTITY_PROVIDER_DISABLED）
              </Label>
            </div>

            <FormActions
              dirty={formDirty}
              dirtyHint={provider ? "身份提供方配置有未保存更改。" : undefined}
              saving={saving}
              submitLabel={provider ? "保存配置" : "创建配置"}
              cancelLabel="重置"
              submitDisabled={saving}
              cancelDisabled={!formDirty || saving}
              onCancel={() => {
                setForm(baselineForm);
                setError(null);
                setNotice(null);
              }}
              extraActions={
                provider ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={saving}
                    className="border-destructive-border text-destructive-surface-foreground hover:bg-destructive-surface"
                    onClick={(event) => {
                      deleteOpenerRef.current = event.currentTarget;
                      setConfirmDelete(true);
                    }}
                  >
                    删除配置
                  </Button>
                ) : undefined
              }
            />

            <p className="text-xs leading-relaxed text-muted-foreground">
              写操作使用条件请求：创建发 If-None-Match: *，更新与删除发
              If-Match；并发冲突返回 412，缺少前置条件返回 428。secret
              只在写入时传输，任何读取接口只返回 hasClientSecret。
            </p>
          </form>
        </Section>
      </SettingsPage>

      <ConfirmAction
        open={confirmDelete}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !saving) setConfirmDelete(false);
        }}
        title="删除身份提供方配置？"
        description="删除会撤销该组织的全部 SSO 会话，且已加密存储的客户端密钥无法恢复。"
        confirmLabel="确认删除"
        confirmVariant="destructive"
        confirming={saving}
        onConfirm={() => void remove()}
        onCloseAutoFocus={(event) => {
          const opener = deleteOpenerRef.current;
          deleteOpenerRef.current = null;
          if (opener?.isConnected) {
            event.preventDefault();
            opener.focus();
          }
        }}
      />

      <ConfirmAction
        open={Boolean(unbindTarget)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !unbinding) setUnbindTarget(null);
        }}
        title={
          unbindTarget
            ? `解绑成员「${unbindTarget.displayName}」？`
            : "解绑 SSO 账号"
        }
        description="解绑后该成员的下一次 SSO 登录会被拒绝（ACCOUNT_NOT_LINKED），但不移除其组织成员身份。"
        confirmLabel="确认解绑"
        confirmVariant="destructive"
        confirming={unbinding}
        onConfirm={() => void confirmUnbind()}
        onCloseAutoFocus={(event) => {
          const opener = unbindOpenerRef.current;
          unbindOpenerRef.current = null;
          if (opener?.isConnected) {
            event.preventDefault();
            opener.focus();
          }
        }}
      />
    </>
  );
};
