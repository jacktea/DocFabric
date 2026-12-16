import React, { Suspense, lazy } from "react";
import { Toaster, TooltipProvider } from "@docfabric/ui";
import { LayoutPreferenceProvider } from "./components/layout/layoutPreferences.tsx";
import { AsyncState } from "./components/patterns/AsyncState.tsx";
import { ConsoleServicesProvider } from "./services/consoleServices.ts";

const AppRoot = lazy(() =>
  import("./AppRoot.tsx").then((mod) => ({ default: mod.AppRoot })),
);

/**
 * P8-T021: the authenticated console (organization/project shells, navigation
 * drawers and toasters) is a separate lazy root. The login entry therefore
 * never synchronously evaluates the console-only UI graph.
 */
export const ConsoleRoot: React.FC = () => (
  <TooltipProvider>
    <LayoutPreferenceProvider>
      <ConsoleServicesProvider>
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
          <AppRoot />
        </Suspense>
        <Toaster />
      </ConsoleServicesProvider>
    </LayoutPreferenceProvider>
  </TooltipProvider>
);
