import { useEffect, useMemo, useState } from "react";
import type { Organization } from "../../types.ts";
import type { Tagged } from "../../services/editorService.ts";
import {
  FixtureIdentityService,
  HttpIdentityService,
  type CoreIdentityAccount,
  type CoreIdentityProvider,
  type CoreIdentityProviderWrite,
  type IdentityService,
} from "../../services/identityService.ts";
import {
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
} from "../common/CoreConnection.tsx";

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
  const { connection } = useCoreConnection();
  const service = useMemo<IdentityService>(
    () =>
      demo
        ? new FixtureIdentityService()
        : new HttpIdentityService(
            coreBaseUrl(connection),
            coreHeaders(connection),
          ),
    [demo, connection],
  );
  const organizationId = demo ? "org-1" : currentOrg.id;

  const [provider, setProvider] = useState<Tagged<CoreIdentityProvider> | null>(
    null,
  );
  const [form, setForm] = useState<FormState>(emptyForm);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [accounts, setAccounts] = useState<CoreIdentityAccount[]>([]);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [bindUserId, setBindUserId] = useState("");
  const [bindSubject, setBindSubject] = useState("");
  const [binding, setBinding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    setAccountsError(null);
    try {
      const tagged = await service.getProvider(organizationId);
      setProvider(tagged);
      setForm(tagged ? formFrom(tagged.value) : emptyForm());
      if (tagged) {
        try {
          const page = await service.listAccounts(organizationId);
          setAccounts(page.items);
        } catch (err) {
          setAccounts([]);
          setAccountsError((err as Error).message);
        }
      } else {
        setAccounts([]);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organizationId, service]);

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const save = async () => {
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
      if (form.clientSecret.trim())
        input.clientSecret = form.clientSecret.trim();
      if (!provider && !input.clientSecret) {
        setError("首次配置必须填写客户端 secret；保存后不会再回显。");
        return;
      }
      const tagged = await service.saveProvider(
        organizationId,
        input,
        provider?.etag ?? null,
      );
      setProvider(tagged);
      setForm(formFrom(tagged.value));
      setNotice(
        provider
          ? "身份提供方已更新（PUT + If-Match）；secret 保持加密存储。"
          : "身份提供方已创建（PUT + If-None-Match: *）。",
      );
      if (provider) {
        const page = await service.listAccounts(organizationId);
        setAccounts(page.items);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!provider) return;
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
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const startLogin = async () => {
    const returnTo = splitUrls(form.allowedReturnUrls)[0];
    if (!returnTo) {
      setError("先配置至少一个允许的返回地址白名单，再发起登录。");
      return;
    }
    const url = service.authorizeUrl(organizationId, returnTo);
    if (service.demo) {
      setNotice(`Fixture 模式不跳转；真实环境会重定向到 ${url}`);
      return;
    }
    window.location.assign(url);
  };

  const logoutSession = async () => {
    setNotice(null);
    try {
      await service.logout();
      setNotice("当前 SSO 会话已退出；旧 cookie 不再可用。");
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const bind = async () => {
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
      setAccountsError((err as Error).message);
    } finally {
      setBinding(false);
    }
  };

  const unbind = async (userId: string) => {
    setAccountsError(null);
    setNotice(null);
    try {
      await service.unbindAccount(organizationId, userId);
      setAccounts((current) =>
        current.filter((entry) => entry.userId !== userId),
      );
      setNotice("绑定已移除；该成员的下一次 SSO 登录会被拒绝。");
    } catch (err) {
      setAccountsError((err as Error).message);
    }
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-slate-50">
      <div className="px-6 py-4 bg-white border-b border-slate-200">
        <h1 className="text-lg font-semibold text-slate-800">身份集成</h1>
        <p className="text-xs text-slate-500 mt-1">
          每个组织最多一个 OIDC
          身份提供方；登录只复用既有组织成员身份，不创建账号、不授予
          Project，也不改变 P7-T001 的角色与继承模型。
        </p>
      </div>

      {notice && (
        <div
          role="status"
          className="px-6 py-2 bg-emerald-50 text-emerald-800 text-xs border-b border-emerald-200"
        >
          {notice}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="px-6 py-2 bg-rose-50 text-rose-800 text-xs border-b border-rose-200"
        >
          {error}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-6">
        {loading ? (
          <p className="text-xs text-slate-500">正在加载身份配置…</p>
        ) : (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] items-start max-w-6xl">
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-slate-800">
                  身份提供方
                </h2>
                <span
                  className={`text-[10px] px-2 py-0.5 rounded-full ${
                    provider
                      ? form.enabled
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-amber-50 text-amber-700"
                      : "bg-slate-100 text-slate-500"
                  }`}
                >
                  {!provider ? "未配置" : form.enabled ? "已启用" : "已停用"}
                </span>
              </div>

              <div>
                <label
                  htmlFor="identity-issuer"
                  className="text-[11px] text-slate-500"
                >
                  Issuer
                </label>
                <input
                  id="identity-issuer"
                  value={form.issuer}
                  onChange={(event) => update("issuer", event.target.value)}
                  placeholder="https://idp.example.com"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-brand-500"
                />
                <p className="text-[10px] text-slate-400 mt-1">
                  必须是绝对 HTTPS URL；discovery、JWKS 与 ID Token 的 iss
                  均以它为准。
                </p>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="identity-client-id"
                    className="text-[11px] text-slate-500"
                  >
                    Client ID
                  </label>
                  <input
                    id="identity-client-id"
                    value={form.clientId}
                    onChange={(event) => update("clientId", event.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="identity-client-secret"
                    className="text-[11px] text-slate-500"
                  >
                    Client secret
                  </label>
                  <input
                    id="identity-client-secret"
                    type="password"
                    autoComplete="new-password"
                    value={form.clientSecret}
                    onChange={(event) =>
                      update("clientSecret", event.target.value)
                    }
                    placeholder={
                      provider?.value.hasClientSecret
                        ? "已加密存储；留空表示保持不变"
                        : "首次配置必填"
                    }
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="identity-callback"
                  className="text-[11px] text-slate-500"
                >
                  回调地址（Callback URL）
                </label>
                <input
                  id="identity-callback"
                  value={form.callbackUrl}
                  onChange={(event) =>
                    update("callbackUrl", event.target.value)
                  }
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-brand-500"
                />
                <p className="text-[10px] text-slate-400 mt-1">
                  需与 IdP 注册值完全一致；服务端只用已保存配置发起和校验回调。
                </p>
              </div>

              <div>
                <label
                  htmlFor="identity-return-urls"
                  className="text-[11px] text-slate-500"
                >
                  允许的登录后返回地址（每行一个，显式白名单）
                </label>
                <textarea
                  id="identity-return-urls"
                  rows={3}
                  value={form.allowedReturnUrls}
                  onChange={(event) =>
                    update("allowedReturnUrls", event.target.value)
                  }
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-brand-500"
                />
                <p className="text-[10px] text-slate-400 mt-1">
                  不在白名单的 returnTo 会在发起登录时返回 400
                  REDIRECT_URI_NOT_ALLOWED；不接受前缀或 Host 推导。
                </p>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(event) => update("enabled", event.target.checked)}
                />
                启用该身份提供方（停用后登录返回 409
                IDENTITY_PROVIDER_DISABLED）
              </label>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void save()}
                  className="px-3 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-brand-500"
                >
                  {provider ? "保存配置" : "创建配置"}
                </button>
                {provider && !confirmDelete && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setConfirmDelete(true)}
                    className="px-3 py-2 rounded-lg border border-rose-200 text-rose-700 text-xs font-semibold disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-rose-400"
                  >
                    删除配置
                  </button>
                )}
                {confirmDelete && (
                  <span className="flex items-center gap-2 text-[11px] text-rose-700">
                    删除会撤销该组织的全部 SSO 会话。
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void remove()}
                      className="px-2 py-1 rounded bg-rose-600 text-white font-semibold disabled:opacity-50"
                    >
                      确认删除
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="px-2 py-1 rounded border border-slate-200 text-slate-600"
                    >
                      取消
                    </button>
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                <button
                  type="button"
                  disabled={!provider || !form.enabled}
                  onClick={() => void startLogin()}
                  className="px-3 py-2 rounded-lg border border-brand-200 text-brand-700 text-xs font-semibold disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-brand-500"
                >
                  打开 SSO 登录
                </button>
                <button
                  type="button"
                  disabled={!provider}
                  onClick={() => void logoutSession()}
                  className="px-3 py-2 rounded-lg border border-slate-200 text-slate-600 text-xs font-semibold disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-slate-500"
                >
                  退出当前会话
                </button>
              </div>
              <p className="text-[10px] text-slate-400">
                写操作使用条件请求：创建发 If-None-Match: *，更新与删除发
                If-Match；并发冲突返回 412，缺少前置条件返回 428。secret
                只在写入时传输，任何读取接口只返回 hasClientSecret。
              </p>
            </section>

            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-800">
                  账号绑定
                </h2>
                <p className="text-[11px] text-slate-500 mt-1">
                  只允许绑定当前组织已有的成员；未绑定账号登录返回 403
                  ACCOUNT_NOT_LINKED，非成员返回 403
                  ORGANIZATION_ACCESS_DENIED。
                </p>
              </div>

              {!provider ? (
                <p className="text-xs text-slate-500">
                  先创建身份提供方，之后才能绑定组织成员。
                </p>
              ) : (
                <>
                  {accountsError && (
                    <div role="alert" className="text-[11px] text-rose-700">
                      {accountsError}
                    </div>
                  )}
                  <div className="rounded-lg border border-slate-200 divide-y divide-slate-100 max-h-72 overflow-y-auto">
                    {accounts.length === 0 ? (
                      <p className="p-3 text-[11px] text-slate-400">
                        还没有绑定账号；在下方输入成员 user ID 与 IdP subject。
                      </p>
                    ) : (
                      accounts.map((account) => (
                        <div
                          key={account.userId}
                          className="flex items-center justify-between gap-3 px-3 py-2"
                        >
                          <div className="min-w-0">
                            <p className="text-xs text-slate-800 truncate">
                              {account.displayName}
                              <span className="ml-1 text-[10px] text-slate-400 font-mono">
                                {account.userId}
                              </span>
                            </p>
                            <p className="text-[10px] text-slate-500 font-mono truncate">
                              {account.subject}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => void unbind(account.userId)}
                            className="px-2 py-1 rounded border border-slate-200 text-[11px] text-slate-600 hover:border-rose-300 hover:text-rose-700 focus:outline-none focus:ring-2 focus:ring-rose-400"
                          >
                            解绑
                          </button>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="grid gap-2 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="identity-bind-user"
                        className="text-[11px] text-slate-500"
                      >
                        成员 user ID
                      </label>
                      <input
                        id="identity-bind-user"
                        value={bindUserId}
                        onChange={(event) => setBindUserId(event.target.value)}
                        placeholder="user-editor-1"
                        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-brand-500"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="identity-bind-subject"
                        className="text-[11px] text-slate-500"
                      >
                        IdP subject
                      </label>
                      <input
                        id="identity-bind-subject"
                        value={bindSubject}
                        onChange={(event) => setBindSubject(event.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-brand-500"
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={binding}
                    onClick={() => void bind()}
                    className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-900 disabled:opacity-50 text-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-slate-500"
                  >
                    绑定账号
                  </button>
                  <p className="text-[10px] text-slate-400">
                    不做 JIT 自动建账号，也不做 directory
                    sync；绑定必须由组织管理员显式完成。
                  </p>
                </>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
};
