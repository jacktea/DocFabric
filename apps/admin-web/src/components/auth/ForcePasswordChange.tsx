import React, { useState } from "react";
import { useAuth } from "../../auth/AuthProvider.tsx";

/**
 * Temporary-password gate (P7-T008). The backend rejects every business
 * operation with PASSWORD_CHANGE_REQUIRED until this succeeds.
 */
export const ForcePasswordChange: React.FC = () => {
  const auth = useAuth();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (newPassword !== confirmation) {
      setError("两次输入的新密码不一致。");
      return;
    }
    if (newPassword.length < 12) {
      setError("新密码至少需要 12 个字符。");
      return;
    }
    setBusy(true);
    try {
      await auth.changePassword(currentPassword, newPassword);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="console-palette min-h-screen w-full flex items-center justify-center bg-slate-100 px-4 py-10">
      <form
        onSubmit={(event) => void submit(event)}
        className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-sm p-6 space-y-4"
      >
        <div>
          <h1 className="text-base font-semibold text-slate-900">
            修改临时密码
          </h1>
          <p className="text-xs text-slate-500 mt-1 leading-relaxed">
            当前账号使用一次性初始密码。完成修改后才能进入控制台；其他会话已失效。
          </p>
        </div>
        <label className="block text-xs text-slate-600">
          当前密码
          <input
            required
            type="password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500"
          />
        </label>
        <label className="block text-xs text-slate-600">
          新密码（至少 12 个字符）
          <input
            required
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={256}
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500"
          />
        </label>
        <label className="block text-xs text-slate-600">
          确认新密码
          <input
            required
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={256}
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500"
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
          {busy ? "正在保存…" : "保存并进入控制台"}
        </button>
        <button
          type="button"
          onClick={() => void auth.logout()}
          className="w-full text-xs text-slate-500 hover:text-slate-700"
        >
          退出登录
        </button>
      </form>
    </div>
  );
};
