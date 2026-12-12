import React, { Suspense, lazy } from "react";
import { LoginPage } from "./components/auth/LoginPage.tsx";
import { ForcePasswordChange } from "./components/auth/ForcePasswordChange.tsx";
import { AuthProvider, useAuth } from "./auth/AuthProvider.tsx";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  ConsoleIcon,
  ThemeProvider,
  initializeConsoleTheme,
} from "@docfabric/ui";
import { AsyncState } from "./components/patterns/AsyncState.tsx";

initializeConsoleTheme();

const ConsoleRoot = lazy(() =>
  import("./ConsoleRoot.tsx").then((mod) => ({ default: mod.ConsoleRoot })),
);

/**
 * App shell entry. P7-T008 removes the manual Core connection: the console
 * authenticates with the browser session cookie, selects an Organization from
 * the authenticated membership list, and derives every Http service from the
 * same-origin /api/v1 root. `?demo=fixture` remains the explicit offline mode.
 *
 * P8-T021: only the login entry is in the synchronous graph. The authenticated
 * console root is lazy so its navigation/vendor graph never blocks first paint.
 */
export const App: React.FC = () => (
  <ThemeProvider>
    <AuthProvider>
      <AuthGate />
    </AuthProvider>
  </ThemeProvider>
);

const AuthGate: React.FC = () => {
  const auth = useAuth();
  if (auth.status === "loading") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-foreground">
        <AsyncState
          state="loading"
          variant="compact"
          loadingLabel="正在加载登录状态…"
        />
      </div>
    );
  }
  if (auth.status === "anonymous") return <LoginPage />;
  if (auth.status === "must_change") return <ForcePasswordChange />;
  if (auth.status === "error") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4 text-foreground">
        <Card className="w-full max-w-md shadow-xs">
          <CardContent className="space-y-4 p-6">
            <Alert variant="destructive">
              <ConsoleIcon name="error" size={16} />
              <AlertTitle>无法确认登录状态</AlertTitle>
              <AlertDescription>{auth.error}</AlertDescription>
            </Alert>
            <Button type="button" onClick={() => void auth.refresh()}>
              重试
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-background text-foreground">
          <AsyncState
            state="loading"
            variant="compact"
            loadingLabel="正在加载控制台…"
          />
        </div>
      }
    >
      <ConsoleRoot
        key={JSON.stringify([
          auth.session?.principalId,
          auth.session?.organizationId,
        ])}
      />
    </Suspense>
  );
};
