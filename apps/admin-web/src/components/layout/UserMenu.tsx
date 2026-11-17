import React, { useEffect, useRef, useState } from "react";
import type { OperatorUser } from "../../types.ts";
import { useAuth } from "../../auth/AuthProvider.tsx";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { Icon } from "../common/Icon.tsx";
import { ThemeOptionList } from "./ThemeSwitcher.tsx";

/**
 * Global account menu (P7-T008). The console session owns login/logout; every
 * view shares the same account menu instead of per-feature credential dialogs.
 */
export const UserMenu: React.FC<{
  user: OperatorUser;
  variant?: "compact" | "block";
  onBeforeLogout?: () => boolean;
}> = ({ user, variant = "compact", onBeforeLogout }) => {
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent | PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const changePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (newPassword !== confirmation) {
      setError("两次输入的新密码不一致。");
      return;
    }
    setBusy(true);
    try {
      await auth.changePassword(currentPassword, newPassword);
      setPasswordOpen(false);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmation("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={rootRef} className="relative">
      {variant === "compact" ? (
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="flex items-center gap-1 px-1 py-1 rounded-lg hover:bg-[var(--console-hover)] transition-colors"
          title={`${user.name} (${user.title})`}
          aria-haspopup="menu"
          aria-expanded={open}
        >
          <div className="w-7 h-7 rounded-md bg-[var(--console-hover)] text-[var(--console-ink)] font-medium text-xs flex items-center justify-center">
            {user.initials}
          </div>
          <span className="text-xs font-medium text-slate-700 hidden md:inline">
            {user.name}
          </span>
          <Icon name="expand_more" size={14} className="text-slate-400" />
        </button>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md hover:bg-slate-50 transition-colors text-left"
          aria-haspopup="menu"
          aria-expanded={open}
        >
          <div className="w-7 h-7 rounded-full bg-brand-50 border border-brand-200 text-brand-700 font-semibold text-xs flex items-center justify-center shrink-0">
            {user.initials.slice(0, 1)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-slate-800 truncate leading-none">
              {user.name}
            </div>
            <div className="text-[10px] text-slate-400 truncate mt-1 leading-none">
              {user.title}
            </div>
          </div>
          <Icon name="expand_more" size={14} className="text-slate-400" />
        </button>
      )}

      {open && (
        <div
          role="menu"
          className="console-panel absolute right-0 top-full mt-1 w-64 shadow-lg z-50 overflow-hidden"
        >
          <div className="px-3 py-2.5 border-b border-[var(--console-line)]">
            <div className="text-xs font-semibold text-[var(--console-ink)]">
              {user.name}
            </div>
            <div className="text-[11px] text-[var(--console-muted)] truncate mt-0.5">
              {user.email || "未设置邮箱"}
            </div>
            <div className="text-[10px] text-[var(--console-muted)] mt-1">
              {user.title}
            </div>
          </div>
          <div className="px-2 py-2 border-b border-[var(--console-line)]">
            <div className="px-1.5 pb-1 text-[11px] font-medium text-[var(--console-muted)]">
              界面主题
            </div>
            <ThemeOptionList compact onSelect={() => setOpen(false)} />
          </div>
          <button
            type="button"
            className="w-full text-left px-3 py-2 text-xs text-[var(--console-secondary)] hover:bg-[var(--console-hover)]"
            onClick={() => {
              setOpen(false);
              setPasswordOpen(true);
            }}
          >
            修改密码
          </button>
          <button
            type="button"
            className="w-full text-left px-3 py-2 text-xs text-rose-700 hover:bg-rose-50"
            onClick={() => {
              if (onBeforeLogout?.() === false) return;
              setOpen(false);
              void auth.logout();
            }}
          >
            退出登录
          </button>
        </div>
      )}

      {passwordOpen && (
        <OverlayDialog label="修改密码" onClose={() => setPasswordOpen(false)}>
          <form
            className="p-5 space-y-4"
            onSubmit={(event) => void changePassword(event)}
          >
            <h3 className="text-sm font-semibold text-slate-800">修改密码</h3>
            <label className="block text-xs text-slate-600">
              当前密码
              <input
                required
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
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
                className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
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
                className="w-full mt-1 px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </label>
            {error && (
              <div
                role="alert"
                className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2"
              >
                {error}
              </div>
            )}
            <button
              type="submit"
              disabled={busy}
              className="w-full px-4 py-2 bg-brand-600 hover:bg-brand-700 disabled:opacity-60 text-white rounded-lg text-xs font-semibold"
            >
              {busy ? "正在保存…" : "保存"}
            </button>
          </form>
        </OverlayDialog>
      )}
    </div>
  );
};
