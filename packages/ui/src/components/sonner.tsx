import * as React from "react";
import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { Toaster as Sonner, toast, type ToasterProps } from "sonner";
import { useConsoleTheme } from "../theme/ThemeProvider.tsx";

function Toaster({ toastOptions, style, ...props }: ToasterProps) {
  const { resolvedTheme } = useConsoleTheme();

  return (
    <Sonner
      theme={resolvedTheme.appearance}
      className="toaster group"
      icons={{
        success: (
          <CircleCheckIcon className="size-4 text-success" aria-hidden="true" />
        ),
        info: <InfoIcon className="size-4 text-info" aria-hidden="true" />,
        warning: (
          <TriangleAlertIcon
            className="size-4 text-warning"
            aria-hidden="true"
          />
        ),
        error: (
          <OctagonXIcon
            className="size-4 text-destructive"
            aria-hidden="true"
          />
        ),
        loading: (
          <Loader2Icon
            className="size-4 animate-spin text-muted-foreground"
            aria-hidden="true"
          />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--success-bg": "var(--success-surface)",
          "--success-text": "var(--success-surface-foreground)",
          "--success-border": "var(--success-border)",
          "--warning-bg": "var(--warning-surface)",
          "--warning-text": "var(--warning-surface-foreground)",
          "--warning-border": "var(--warning-border)",
          "--error-bg": "var(--destructive-surface)",
          "--error-text": "var(--destructive-surface-foreground)",
          "--error-border": "var(--destructive-border)",
          "--info-bg": "var(--info-surface)",
          "--info-text": "var(--info-surface-foreground)",
          "--info-border": "var(--info-border)",
          "--border-radius": "var(--radius)",
          ...style,
        } as React.CSSProperties
      }
      toastOptions={{
        ...toastOptions,
        classNames: {
          toast:
            "cn-toast rounded-xl border border-border bg-popover text-popover-foreground shadow-lg",
          title: "text-[13px] font-semibold",
          description: "text-xs text-muted-foreground",
          actionButton:
            "bg-primary text-primary-foreground rounded-md text-xs font-medium px-2.5 py-1",
          cancelButton:
            "bg-secondary text-secondary-foreground rounded-md text-xs font-medium px-2.5 py-1",
          ...toastOptions?.classNames,
        },
      }}
      {...props}
    />
  );
}

export { Toaster, toast };
