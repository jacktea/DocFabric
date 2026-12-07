import React, { useEffect, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Separator,
} from "@docfabric/ui";
import type { OperatorUser } from "../../types.ts";
import { useAuth } from "../../auth/AuthProvider.tsx";
import { DialogTitleWithHelp } from "../patterns/DialogTitleWithHelp.tsx";
import { FormField } from "../patterns/FormField.tsx";
import { PasswordStrengthHint } from "../patterns/PasswordStrengthHint.tsx";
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
  const triggerRef = useRef<HTMLButtonElement>(null);
  const suppressTriggerFocusRef = useRef(false);
  const [pendingPasswordOpen, setPendingPasswordOpen] = useState(false);
  const currentPasswordRef = useRef<HTMLInputElement>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);

  useEffect(() => {
    if (!open && pendingPasswordOpen) {
      setPendingPasswordOpen(false);
      setPasswordOpen(true);
    }
  }, [open, pendingPasswordOpen]);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const resetPasswordForm = () => {
    setCurrentPassword("");
    setNewPassword("");
    setConfirmation("");
    setError(null);
  };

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
      resetPasswordForm();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          {variant === "compact" ? (
            <Button
              ref={triggerRef}
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 gap-1.5 px-1.5"
              title={`${user.name} (${user.title})`}
              aria-expanded={open}
            >
              <span className="flex size-7 items-center justify-center rounded-md bg-secondary text-xs font-medium text-foreground">
                {user.initials}
              </span>
              <span className="hidden text-xs font-medium text-secondary-foreground md:inline">
                {user.name}
              </span>
              <ConsoleIcon
                name="expand_more"
                size={14}
                className="text-muted-foreground"
              />
            </Button>
          ) : (
            <Button
              ref={triggerRef}
              type="button"
              variant="ghost"
              className="h-auto w-full justify-start gap-2.5 px-2.5 py-2 text-left"
              aria-expanded={open}
            >
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-primary/25 bg-accent text-xs font-semibold text-primary">
                {user.initials.slice(0, 1)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-semibold leading-none text-foreground">
                  {user.name}
                </span>
                <span className="mt-1 block truncate text-[10px] leading-none text-muted-foreground">
                  {user.title}
                </span>
              </span>
              <ConsoleIcon
                name="expand_more"
                size={14}
                className="text-muted-foreground"
              />
            </Button>
          )}
        </PopoverTrigger>

        <PopoverContent
          align="end"
          sideOffset={4}
          aria-label="账号与主题菜单"
          onCloseAutoFocus={(event) => {
            if (passwordOpen || suppressTriggerFocusRef.current) {
              event.preventDefault();
              suppressTriggerFocusRef.current = false;
            }
          }}
          className="w-64 overflow-hidden p-0"
        >
          <div className="border-b border-border px-3 py-2.5">
            <div className="text-xs font-semibold text-foreground">
              {user.name}
            </div>
            <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
              {user.username ? `@${user.username} · ` : ""}
              {user.email || "未设置邮箱"}
            </div>
            <div className="mt-1 text-[10px] text-muted-foreground">
              {user.title}
            </div>
          </div>

          <div className="px-2 py-2">
            <div className="px-1.5 pb-1 text-[11px] font-medium text-muted-foreground">
              界面主题
            </div>
            <ThemeOptionList compact onSelect={() => setOpen(false)} />
          </div>

          <Separator />

          <div className="p-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full justify-start text-xs font-normal text-secondary-foreground"
              onClick={() => {
                suppressTriggerFocusRef.current = true;
                setOpen(false);
                setPendingPasswordOpen(true);
              }}
            >
              修改密码
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full justify-start text-xs font-normal text-destructive-surface-foreground hover:bg-destructive-surface hover:text-destructive-surface-foreground"
              onClick={() => {
                if (onBeforeLogout?.() === false) return;
                setOpen(false);
                void auth.logout();
              }}
            >
              退出登录
            </Button>
          </div>
        </PopoverContent>
      </Popover>

      <Dialog
        open={passwordOpen}
        onOpenChange={(nextOpen) => {
          setPasswordOpen(nextOpen);
          if (!nextOpen) resetPasswordForm();
        }}
      >
        <DialogContent
          layout="panel"
          size="md"
          showCloseButton={!busy}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            currentPasswordRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            triggerRef.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitleWithHelp help="更新当前账号的登录密码，保存后当前会话将保持有效。">
              修改密码
            </DialogTitleWithHelp>
          </DialogHeader>

          <form
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            onSubmit={(event) => void changePassword(event)}
          >
            <DialogBody>
              <FormField
                id="user-menu-current-password"
                label="当前密码"
                disabled={busy}
              >
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    ref={currentPasswordRef}
                    required
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    disabled={busy}
                    onChange={(event) => setCurrentPassword(event.target.value)}
                  />
                )}
              </FormField>

              <FormField
                id="user-menu-new-password"
                label="新密码（至少 8 个字符）"
                disabled={busy}
              >
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    required
                    type="password"
                    autoComplete="new-password"
                    minLength={8}
                    maxLength={256}
                    value={newPassword}
                    disabled={busy}
                    onChange={(event) => setNewPassword(event.target.value)}
                  />
                )}
              </FormField>
              <PasswordStrengthHint value={newPassword} />

              <FormField
                id="user-menu-confirm-password"
                label="确认新密码"
                disabled={busy}
              >
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    required
                    type="password"
                    autoComplete="new-password"
                    minLength={8}
                    maxLength={256}
                    value={confirmation}
                    disabled={busy}
                    onChange={(event) => setConfirmation(event.target.value)}
                  />
                )}
              </FormField>

              {error && (
                <Alert variant="destructive">
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
            </DialogBody>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setPasswordOpen(false);
                  resetPasswordForm();
                }}
              >
                取消
              </Button>
              <Button type="submit" loading={busy} loadingText="正在保存…">
                保存
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};
