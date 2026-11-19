import React, { useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConsoleIcon,
  Input,
} from "@docfabric/ui";
import { useAuth } from "../../auth/AuthProvider.tsx";
import { FormField } from "../patterns/FormField.tsx";
import { PasswordStrengthHint } from "../patterns/PasswordStrengthHint.tsx";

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
  const newPasswordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (newPassword !== confirmation) {
      setError("两次输入的新密码不一致。");
      confirmRef.current?.focus();
      return;
    }
    if (newPassword.length < 8) {
      setError("新密码至少需要 8 个字符。");
      newPasswordRef.current?.focus();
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
    <main className="min-h-screen w-full bg-background text-foreground flex items-center justify-center px-4 py-10">
      <Card className="w-full max-w-md gap-0 py-0 shadow-xs">
        <CardHeader className="px-6 pt-6 pb-4">
          <CardTitle className="text-base">
            <h1 className="text-base font-semibold">修改临时密码</h1>
          </CardTitle>
          <CardDescription>
            当前账号使用一次性初始密码。完成修改后才能进入控制台；其他会话已失效。
          </CardDescription>
        </CardHeader>
        <CardContent className="px-6 pb-6">
          <form onSubmit={(event) => void submit(event)} className="space-y-4">
            <FormField
              id="force-current-password"
              label="当前密码"
              disabled={busy}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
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
              id="force-new-password"
              label="新密码（至少 8 个字符）"
              disabled={busy}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  ref={newPasswordRef}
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
              id="force-confirm-password"
              label="确认新密码"
              disabled={busy}
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  ref={confirmRef}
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

            <Button
              type="submit"
              loading={busy}
              loadingText="正在保存…"
              className="w-full"
            >
              保存并进入控制台
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void auth.logout()}
              className="w-full text-muted-foreground"
            >
              退出登录
            </Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
};
