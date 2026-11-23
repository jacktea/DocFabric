import { useId, useEffect, useRef, useState } from "react";
import { Button, ConsoleIcon } from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import { StatusBadge } from "../patterns/StatusBadge.tsx";
import {
  liveSiteDescriptor,
  type LiveSiteState,
  type Site,
} from "../../services/siteService.ts";
import { copyTextToClipboard } from "../patterns/CopyableId.tsx";

/**
 * P3-T024 / ADR-053 + P3-T031: the single 「访问真实站点 ↗」 primitive reused by
 * the site header, list rows, project-overview cards and publication feedback.
 * It reads `primaryEntrypoint ?? defaultEntrypoint` (never canonicalUrl or a
 * draft basePath) and derives its five visible states from the authoritative
 * Site read model: ready / unactivated / deactivated / missing address /
 * not ready. An explicit primary drives the link, while the derived platform
 * address keeps the site reachable when no primary is configured or the primary
 * was revoked.
 *
 * A runtime probe failure is a non-blocking side warning: the link stays usable
 * when the read model is ready, because Core always remains the routing
 * authority and a renderer may recover before the administrator reloads.
 */
export interface OpenLiveSiteButtonProps {
  site: Pick<
    Site,
    | "siteId"
    | "servingState"
    | "currentPublicationId"
    | "primaryEntrypoint"
    | "defaultEntrypoint"
    | "servingReady"
  >;
  /** Navigate to the 「域名与入口」 tab when no active primary entrypoint exists. */
  onOpenEntrypoints?: () => void;
  size?: "xs" | "sm" | "default";
  variant?: "default" | "outline";
  /** Compact rows omit the URL/hint line but keep the same state semantics. */
  compact?: boolean;
  /** Non-compact headers may suppress the raw-URL line (e.g. moved into meta). */
  hideUrlLine?: boolean;
  /**
   * Hide the 复制链接 button where the same address is already copyable
   * elsewhere in view (site header meta icon). Defaults to true.
   */
  showCopyLink?: boolean;
  /** Only set when a runtime health probe actually reported unhealthy. */
  runtimeWarning?: string | null;
  className?: string;
  testId?: string;
}

export function liveSiteTestId(state: LiveSiteState, testId?: string): string {
  return testId ?? `open-live-site-${state}`;
}

export function OpenLiveSiteButton({
  site,
  onOpenEntrypoints,
  size = "sm",
  variant = "outline",
  compact = false,
  hideUrlLine = false,
  showCopyLink = true,
  runtimeWarning = null,
  className,
  testId,
}: OpenLiveSiteButtonProps) {
  const view = liveSiteDescriptor(site);
  const iconSize = size === "xs" ? 12 : 13;
  const hintId = `${useId()}-live-hint`;
  const [announcement, setAnnouncement] = useState("");
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    if (!view.url) return;
    if (timer.current !== null) window.clearTimeout(timer.current);
    const copiedOk = await copyTextToClipboard(view.url);
    setAnnouncement(
      copiedOk ? "已复制站点访问地址" : "无法访问剪贴板，请手动复制",
    );
    setCopied(copiedOk);
    timer.current = window.setTimeout(() => {
      setAnnouncement("");
      setCopied(false);
      timer.current = null;
    }, 2000);
  };

  if (view.state === "ready") {
    if (compact) {
      return (
        <div
          className={cn(
            "inline-flex shrink-0 items-center whitespace-nowrap",
            className,
          )}
          data-testid={testId ?? "open-live-site"}
          data-live-site-state={view.state}
        >
          <Button asChild variant={variant} size={size}>
            <a
              href={view.url ?? undefined}
              target="_blank"
              rel="noopener noreferrer"
              title={view.url ?? undefined}
              aria-label={`访问真实站点：${view.url}`}
              data-testid={liveSiteTestId(view.state, testId)}
              onClick={(event) => event.stopPropagation()}
            >
              访问真实站点
              <ConsoleIcon name="open_in_new" size={iconSize} />
            </a>
          </Button>
          {runtimeWarning ? (
            <StatusBadge tone="warning" className="ml-1.5">
              运行时可能离线
            </StatusBadge>
          ) : null}
        </div>
      );
    }
    return (
      <div
        className={cn("flex min-w-0 flex-col gap-1.5", className)}
        data-testid={testId ?? "open-live-site"}
        data-live-site-state={view.state}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button asChild variant={variant} size={size}>
            <a
              href={view.url ?? undefined}
              target="_blank"
              rel="noopener noreferrer"
              title={view.url ?? undefined}
              aria-label={`访问真实站点：${view.url}`}
              data-testid={liveSiteTestId(view.state, testId)}
              onClick={(event) => event.stopPropagation()}
            >
              访问真实站点
              <ConsoleIcon name="open_in_new" size={iconSize} />
            </a>
          </Button>
          {showCopyLink && (
            <Button
              type="button"
              variant="ghost"
              size={size}
              aria-label={`复制链接：${view.url}`}
              onClick={(event) => {
                event.stopPropagation();
                void copy();
              }}
              className={cn(copied && "text-success-surface-foreground")}
            >
              <ConsoleIcon
                name={copied ? "check" : "content_copy"}
                size={iconSize}
              />
              {copied ? "已复制" : "复制链接"}
            </Button>
          )}
          {runtimeWarning ? (
            <StatusBadge tone="warning">运行时可能离线</StatusBadge>
          ) : null}
        </div>
        {!hideUrlLine && (
          <p className="min-w-0 break-all text-xs text-muted-foreground">
            {site.primaryEntrypoint?.url ? "主入口" : "平台地址"} {view.url}
          </p>
        )}
        {runtimeWarning ? (
          <p className="min-w-0 break-words text-xs text-warning-surface-foreground">
            {runtimeWarning}
          </p>
        ) : null}
        <span role="status" aria-live="polite" className="sr-only">
          {announcement}
        </span>
      </div>
    );
  }

  if (view.action === "entrypoints") {
    return (
      <div
        className={cn(
          compact
            ? "inline-flex shrink-0 items-center whitespace-nowrap"
            : "flex min-w-0 flex-col gap-1.5",
          className,
        )}
        data-testid={testId ?? "open-live-site"}
        data-live-site-state={view.state}
      >
        <Button
          type="button"
          variant={variant}
          size={size}
          disabled={!onOpenEntrypoints}
          onClick={(event) => {
            event.stopPropagation();
            onOpenEntrypoints?.();
          }}
          data-testid={liveSiteTestId(view.state, testId)}
        >
          配置域名与入口
        </Button>
        {!compact ? (
          <p className="min-w-0 break-words text-xs text-warning-surface-foreground">
            {view.hint}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className={cn(
        compact
          ? "inline-flex shrink-0 items-center whitespace-nowrap"
          : "flex min-w-0 flex-col gap-1.5",
        className,
      )}
      data-testid={testId ?? "open-live-site"}
      data-live-site-state={view.state}
    >
      <Button
        type="button"
        variant={variant}
        size={size}
        disabled
        title={view.hint}
        aria-describedby={compact ? undefined : hintId}
        data-testid={liveSiteTestId(view.state, testId)}
      >
        访问真实站点
        <ConsoleIcon name="open_in_new" size={iconSize} />
      </Button>
      {!compact ? (
        <p
          id={hintId}
          className="min-w-0 break-words text-xs text-muted-foreground"
        >
          {view.hint}
        </p>
      ) : null}
    </div>
  );
}
