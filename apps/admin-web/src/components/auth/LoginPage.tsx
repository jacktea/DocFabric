import React, { useState } from "react";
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
  Separator,
} from "@docfabric/ui";
import {
  authorizeUrl,
  type AuthOrganization,
} from "../../services/authService.ts";
import { useAuth } from "../../auth/AuthProvider.tsx";
import { FormField } from "../patterns/FormField.tsx";

/**
 * Console login (P7-T008/ADR-043). Password login is the default; an optional
 * enterprise SSO entry asks for the Organization ID because the public login
 * page must not enumerate customer Organizations. The backend redirects back to
 * the first allowlisted console URL and the intended hash is restored locally.
 */
export const LoginPage: React.FC = () => {
  const auth = useAuth();
  const [identifier, setIdentifier] = useState("");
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
      const result = await auth.login(identifier.trim(), password);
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
    <main className="min-h-screen w-full bg-background text-foreground flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md space-y-5">
        <div className="flex items-center justify-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-xl bg-primary text-primary-foreground text-sm font-bold tracking-tight select-none">
            DF
          </div>
          <div>
            <div className="text-lg font-semibold text-foreground">
              DocFabric
            </div>
            <div className="text-xs text-muted-foreground">管理控制台</div>
          </div>
        </div>

        <Card className="gap-0 py-0 shadow-xs">
          {selectionToken ? (
            <>
              <CardHeader className="px-6 pt-6 pb-4">
                <CardTitle className="text-base">
                  <h1 className="text-base font-semibold">选择组织</h1>
                </CardTitle>
                <CardDescription>
                  该账号属于多个组织；选择后进入对应工作区，切换组织会轮换当前会话。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 px-6 pb-6">
                <div className="space-y-2">
                  {organizations.map((organization) => (
                    <Button
                      key={organization.organizationId}
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void chooseOrganization(organization.organizationId)
                      }
                      className="h-auto w-full flex-col items-start justify-start gap-0.5 rounded-xl px-4 py-3 text-left"
                    >
                      <span className="text-sm font-medium text-foreground">
                        {organization.name}
                      </span>
                      <span className="text-xs font-normal text-muted-foreground">
                        {organization.organizationId} · {organization.role}
                      </span>
                    </Button>
                  ))}
                </div>
                {error && (
                  <Alert variant="destructive">
                    <ConsoleIcon name="error" size={16} />
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSelectionToken(null);
                    setOrganizations([]);
                    setPassword("");
                    setError(null);
                  }}
                >
                  返回登录
                </Button>
              </CardContent>
            </>
          ) : (
            <>
              <CardHeader className="px-6 pt-6 pb-4">
                <CardTitle className="text-base">
                  <h1 className="text-base font-semibold">登录</h1>
                </CardTitle>
                <CardDescription>
                  使用组织管理员或成员账号登录。没有本地密码时请使用企业 SSO。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-5 px-6 pb-6">
                <form
                  className="space-y-4"
                  onSubmit={(event) => void submit(event)}
                >
                  <FormField
                    id="login-identifier"
                    label="用户名或邮箱"
                    disabled={busy}
                  >
                    {(controlProps) => (
                      <Input
                        {...controlProps}
                        required
                        type="text"
                        autoComplete="username"
                        value={identifier}
                        disabled={busy}
                        onChange={(event) => setIdentifier(event.target.value)}
                        placeholder="admin 或 admin@example.com"
                      />
                    )}
                  </FormField>

                  <FormField id="login-password" label="密码" disabled={busy}>
                    {(controlProps) => (
                      <Input
                        {...controlProps}
                        required
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        disabled={busy}
                        onChange={(event) => setPassword(event.target.value)}
                        placeholder="输入密码"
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
                    loadingText="正在登录…"
                    className="w-full"
                  >
                    登录
                  </Button>

                  <p className="text-xs leading-relaxed text-muted-foreground">
                    忘记密码？本版本不发送邮件，请联系组织管理员重置临时密码。
                  </p>
                </form>

                <Separator />

                <div className="space-y-2">
                  <div className="text-xs font-medium text-secondary-foreground">
                    企业 SSO 登录
                  </div>
                  <div className="flex gap-2">
                    <Input
                      value={ssoOrganization}
                      onChange={(event) =>
                        setSsoOrganization(event.target.value)
                      }
                      className="flex-1 font-mono text-xs"
                      placeholder="组织 ID"
                      aria-label="组织 ID"
                    />
                    <Button type="button" variant="outline" onClick={startSso}>
                      使用 SSO
                    </Button>
                  </div>
                </div>
              </CardContent>
            </>
          )}
        </Card>

        <p className="text-center text-xs text-muted-foreground">
          Core API 的 Bearer 令牌仅用于第三方集成，不再由控制台保存。
        </p>
      </div>
    </main>
  );
};
