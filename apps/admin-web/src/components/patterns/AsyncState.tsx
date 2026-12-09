import * as React from "react";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  ConsoleIcon,
  Skeleton,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import { viewErrorCopy, type ViewError } from "../common/listStates.ts";
import {
  resolveAsyncStateMode,
  type AsyncStateMode,
} from "./patternHelpers.ts";

export { resolveAsyncStateMode, type AsyncStateMode };

export interface AsyncStateAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

export interface AsyncStateProps {
  /** Explicit mutually-exclusive state when rendered declaratively. */
  state?: AsyncStateMode;
  /**
   * Layout density:
   * - `page`: fills console container
   * - `compact`: fits inside a card/panel
   * - `inline`: embedded empty/loading slot (replaces ad-hoc EmptyState cards)
   */
  variant?: "page" | "compact" | "inline";
  /** Surface treatment for `variant="inline"` (`plain` inside cards, `dashed` for empty slots). */
  surface?: "plain" | "dashed";
  /** Loading label (also exposed as `aria-label`). */
  loadingLabel?: string;
  /** Structured error object; 401/403 automatically resolves to `unauthorized` safe copy. */
  error?: ViewError | null;
  /** Optional unauthorized kind override when `state="unauthorized"` without `error`. */
  unauthorizedKind?: "auth_required" | "forbidden";
  title?: string;
  description?: string;
  note?: string;
  icon?: string;
  primaryAction?: AsyncStateAction;
  secondaryAction?: AsyncStateAction;
  className?: string;
}

/**
 * Unified mutually-exclusive asynchronous view state pattern covering:
 * `loading`, `empty`, `no-results`, `error`, and `unauthorized` (401/403).
 */
export const AsyncState: React.FC<AsyncStateProps> = ({
  state,
  variant = "compact",
  surface = "plain",
  loadingLabel = "正在加载…",
  error = null,
  unauthorizedKind,
  title,
  description,
  note,
  icon,
  primaryAction,
  secondaryAction,
  className,
}) => {
  const mode = resolveAsyncStateMode({ state, error });

  if (mode === "loading") {
    if (variant === "inline") {
      return (
        <div
          role="status"
          aria-label={loadingLabel}
          data-async-variant="inline"
          data-async-surface={surface}
          className={cn(
            "flex items-center gap-2.5 px-4 py-4 text-[13px] text-muted-foreground",
            surface === "dashed" &&
              "rounded-xl border border-dashed border-border bg-muted/20",
            className,
          )}
        >
          <span
            aria-hidden="true"
            className="size-4 shrink-0 animate-spin rounded-full border-2 border-border border-t-primary"
          />
          <span>{loadingLabel}</span>
        </div>
      );
    }

    if (variant === "compact") {
      return (
        <div
          role="status"
          aria-label={loadingLabel}
          className={cn(
            "flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground",
            className,
          )}
        >
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="size-4 animate-spin rounded-full border-2 border-border border-t-primary"
            />
            <span>{loadingLabel}</span>
          </div>
        </div>
      );
    }

    return (
      <div
        role="status"
        aria-label={loadingLabel}
        className={cn(
          "mx-auto w-full max-w-[1680px] space-y-3 px-4 py-4 sm:px-5 2xl:px-8",
          className,
        )}
      >
        <div className="space-y-2">
          <Skeleton className="h-8 w-64 max-w-full" />
          <Skeleton className="h-4 w-96 max-w-full" />
        </div>
        <Card className="p-5">
          <div className="space-y-3">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-5/6" />
          </div>
        </Card>
      </div>
    );
  }

  if (mode === "error" || mode === "unauthorized") {
    const resolvedCopy = error
      ? viewErrorCopy(error.err)
      : unauthorizedKind === "auth_required"
        ? viewErrorCopy({ status: 401 })
        : unauthorizedKind === "forbidden"
          ? viewErrorCopy({ status: 403 })
          : { kind: "generic" as const, title: "加载失败" };

    const isUnauthorized =
      mode === "unauthorized" || resolvedCopy.kind !== "generic";
    const resolvedTitle =
      resolvedCopy.kind !== "generic"
        ? resolvedCopy.title
        : (title ?? resolvedCopy.title);
    const resolvedDescription =
      description ??
      error?.message ??
      (isUnauthorized
        ? resolvedCopy.kind === "auth_required"
          ? "需要登录以继续访问。"
          : "当前账号没有此操作权限。"
        : undefined);
    const resolvedNote =
      note ?? (resolvedCopy.kind !== "generic" ? resolvedCopy.note : undefined);

    const containerClass =
      variant === "page"
        ? "mx-auto w-full max-w-[1680px] px-4 py-4 sm:px-5 2xl:px-8"
        : variant === "inline"
          ? "py-1"
          : "p-4 sm:p-5";

    return (
      <div
        data-async-variant={variant}
        className={cn(containerClass, className)}
      >
        <Alert variant={isUnauthorized ? "default" : "destructive"}>
          <ConsoleIcon
            name={
              icon ??
              (resolvedCopy.kind === "auth_required"
                ? "lock"
                : isUnauthorized
                  ? "lock"
                  : "error")
            }
            size={18}
          />
          <AlertTitle>{resolvedTitle}</AlertTitle>
          <AlertDescription>
            {resolvedDescription && <p>{resolvedDescription}</p>}
            {resolvedNote && (
              <p className="text-xs text-muted-foreground">{resolvedNote}</p>
            )}
          </AlertDescription>
          {(primaryAction || secondaryAction) && (
            <AlertAction>
              {primaryAction && (
                <Button
                  size="sm"
                  variant="default"
                  disabled={primaryAction.disabled}
                  onClick={primaryAction.onClick}
                >
                  {primaryAction.label}
                </Button>
              )}
              {secondaryAction && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={secondaryAction.disabled}
                  onClick={secondaryAction.onClick}
                >
                  {secondaryAction.label}
                </Button>
              )}
            </AlertAction>
          )}
        </Alert>
      </div>
    );
  }

  const isNoResults = mode === "no-results";
  const resolvedIcon = icon ?? (isNoResults ? "search_off" : "folder_open");
  const resolvedTitle =
    title ?? (isNoResults ? "未找到匹配的结果" : "暂无数据");
  const resolvedDescription =
    description ??
    (isNoResults ? "请调整搜索关键字或筛选条件后重试。" : undefined);

  if (variant === "inline") {
    return (
      <div
        role="status"
        data-async-variant="inline"
        data-async-surface={surface}
        className={cn(
          "flex flex-col items-center justify-center px-4 py-6 text-center",
          surface === "dashed" &&
            "rounded-xl border border-dashed border-border bg-muted/20",
          className,
        )}
      >
        <div className="mb-2.5 flex size-8 items-center justify-center rounded-lg border border-border bg-secondary text-muted-foreground">
          <ConsoleIcon name={resolvedIcon} size={16} />
        </div>
        <p className="text-[13px] font-medium text-foreground">
          {resolvedTitle}
        </p>
        {resolvedDescription && (
          <p className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
            {resolvedDescription}
          </p>
        )}
        {(primaryAction || secondaryAction) && (
          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            {primaryAction && (
              <Button
                size="sm"
                variant={isNoResults ? "outline" : "default"}
                disabled={primaryAction.disabled}
                onClick={primaryAction.onClick}
              >
                {primaryAction.label}
              </Button>
            )}
            {secondaryAction && (
              <Button
                size="sm"
                variant="outline"
                disabled={secondaryAction.disabled}
                onClick={secondaryAction.onClick}
              >
                {secondaryAction.label}
              </Button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      role="status"
      data-async-variant={variant}
      className={cn(
        "flex flex-col items-center justify-center px-6 py-10 text-center",
        className,
      )}
    >
      <div className="mb-3 flex size-10 items-center justify-center rounded-lg border border-border bg-secondary text-muted-foreground">
        <ConsoleIcon name={resolvedIcon} size={20} />
      </div>
      <p className="text-sm font-medium text-foreground">{resolvedTitle}</p>
      {resolvedDescription && (
        <p className="mt-1 max-w-md text-[13px] leading-relaxed text-muted-foreground">
          {resolvedDescription}
        </p>
      )}
      {(primaryAction || secondaryAction) && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {primaryAction && (
            <Button
              size="sm"
              variant={isNoResults ? "outline" : "default"}
              disabled={primaryAction.disabled}
              onClick={primaryAction.onClick}
            >
              {primaryAction.label}
            </Button>
          )}
          {secondaryAction && (
            <Button
              size="sm"
              variant="outline"
              disabled={secondaryAction.disabled}
              onClick={secondaryAction.onClick}
            >
              {secondaryAction.label}
            </Button>
          )}
        </div>
      )}
    </div>
  );
};
