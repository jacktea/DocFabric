import React, { useState } from "react";
import {
  authorizeUrl,
  type AuthOrganization,
} from "../../services/authService.ts";
import { useAuth } from "../../auth/AuthProvider.tsx";

/**
 * Console login (P7-T008/ADR-043). Password login is the default; an optional
 * enterprise SSO entry asks for the Organization ID because the public login
 * page must not enumerate customer Organizations. The backend redirects back to
 * the first allowlisted console URL and the intended hash is restored locally.
 */
export const LoginPage: React.FC = () => {
  const auth = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [selectionToken, setSelectionToken] = useState<string | null>(null);
  const [organizations, setOrganizations] = useState<AuthOrganization[]>([]);
  const [ssoOrganization, setSsoOrganization] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const result = await auth.login(email.trim(), password);
      if (result.status === "organization_selection_required") {
        setSelectionToken(result.selectionToken);
        setOrganizations(result.organizations);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const chooseOrganization = async (organizationId: string) => {
    if (!selectionToken) return;
    setBusy(true);
    setError(null);
    try {
      await auth.selectOrganization(selectionToken, organizationId);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const startSso = () => {
    const organizationId = ssoOrganization.trim();
    if (!organizationId) {
      setError("请输入组织 ID，或使用邮箱密码登录。");
      return;
    }
    try {
      window.sessionStorage.setItem(
        "docfabric:returnTo",
        window.location.hash || "#/org",
      );
    } catch {
      // storage disabled: the backend still returns to its allowlisted URL
    }
    window.location.assign(authorizeUrl(organizationId));
  };

  return (
    <div className="console-palette min-h-screen w-full flex items-center justify-center bg-slate-100 px-4 py-10">
      <div className="w-full max-w-md">
        <div className="flex items-center gap-3 mb-6 justify-center">
          <div className="w-10 h-10 rounded-xl bg-brand-600 text-white flex items-center justify-center shadow-sm text-sm font-bold tracking-tight">
            DF
          </div>
          <div>
            <div className="text-lg font-semibold text-slate-900">
              DocFabric
            </div>
            <div className="text-xs text-slate-500">管理控制台</div>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6 space-y-5">
          {selectionToken ? (
            <div className="space-y-4">
              <div>
                <h1 className="text-base font-semibold text-slate-900">
                  选择组织
                </h1>
                <p className="text-xs text-slate-500 mt-1">
                  该账号属于多个组织；选择后进入对应工作区，切换组织会轮换当前会话。
                </p>
              </div>
              <div className="space-y-2">
                {organizations.map((organization) => (
                  <button
                    key={organization.organizationId}
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void chooseOrganization(organization.organizationId)
                    }
                    className="w-full text-left border border-slate-200 hover:border-brand-300 hover:bg-brand-50/40 rounded-xl px-4 py-3 transition-colors disabled:opacity-50"
                  >
                    <div className="text-sm font-medium text-slate-800">
                      {organization.name}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {organization.organizationId} · {organization.role}
                    </div>
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="text-xs text-slate-500 hover:text-slate-700"
                onClick={() => {
                  setSelectionToken(null);
                  setOrganizations([]);
                  setPassword("");
                }}
              >
                返回登录
              </button>
            </div>
          ) : (
            <form
              className="space-y-4"
              onSubmit={(event) => void submit(event)}
            >
              <div>
                <h1 className="text-base font-semibold text-slate-900">登录</h1>
                <p className="text-xs text-slate-500 mt-1">
                  使用组织管理员或成员账号登录。没有本地密码时请使用企业 SSO。
                </p>
              </div>
              <label className="block text-xs text-slate-600">
                邮箱
                <input
                  required
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500"
                  placeholder="admin@example.com"
                />
              </label>
              <label className="block text-xs text-slate-600">
                密码
                <input
                  required
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500"
                  placeholder="至少 12 个字符"
                />
              </label>
              {error && (
                <div
                  role="alert"
                  className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 leading-relaxed"
                >
                  {error}
                </div>
              )}
              <button
                type="submit"
                disabled={busy}
                className="w-full px-4 py-2.5 bg-brand-600 hover:bg-brand-700 disabled:opacity-60 text-white rounded-lg text-sm font-semibold transition-colors"
              >
                {busy ? "正在登录…" : "登录"}
              </button>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                忘记密码？本版本不发送邮件，请联系组织管理员重置临时密码。
              </p>
            </form>
          )}

          {!selectionToken && (
            <div className="border-t border-slate-200 pt-4 space-y-2">
              <div className="text-xs font-medium text-slate-700">
                企业 SSO 登录
              </div>
              <div className="flex gap-2">
                <input
                  value={ssoOrganization}
                  onChange={(event) => setSsoOrganization(event.target.value)}
                  className="flex-1 px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500"
                  placeholder="组织 ID"
                  aria-label="组织 ID"
                />
                <button
                  type="button"
                  onClick={startSso}
                  className="px-3 py-2 border border-slate-300 hover:bg-slate-50 rounded-lg text-xs font-medium text-slate-700"
                >
                  使用 SSO
                </button>
              </div>
            </div>
          )}
        </div>

        <p className="text-center text-[11px] text-slate-400 mt-5">
          Core API 的 Bearer 令牌仅用于第三方集成，不再由控制台保存。
        </p>
      </div>
    </div>
  );
};
