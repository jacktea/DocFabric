import { useEffect, useRef, useState } from "react";
import {
  Button,
  ConsoleIcon,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import {
  formatTruncatedId,
  type CopyableIdTruncateOptions,
} from "./patternHelpers.ts";

export { formatTruncatedId, type CopyableIdTruncateOptions };

export interface CopyableIdProps {
  /** Full identifier or digest value copied to clipboard and shown in Tooltip. */
  value: string;
  /** Accessible subject label (e.g. "组织 ID", "SHA-256", "团队 ID"). */
  label?: string;
  /** Optional short inline prefix rendered before the truncated value (e.g. "sha256:"). */
  prefix?: string;
  /**
   * Friendly display text rendered instead of the truncated id (e.g. "快照 #4").
   * The full value stays available through the Tooltip and the copy button;
   * 用于概览类卡片：无效的截断 ID 无需占据布局（2026-11-25 用户直报）。
   */
  display?: string;
  /** Optional DOM id forwarded to the interactive copy button (e.g. from FormField). */
  id?: string;
  /** Truncation strategy; defaults to `{ head: 10, tail: 6 }` when `true`. Pass `false` to show full URLs/paths without truncation. */
  truncate?: boolean | CopyableIdTruncateOptions;
  /** Compact icon-only trigger mode (hides the inline `<code>` badge while keeping Tooltip + live region). */
  iconOnly?: boolean;
  /** Optional accessible description id forwarded to the copy button. */
  "aria-describedby"?: string;
  /** Optional custom aria-label override for the copy button. */
  ariaLabel?: string;
  className?: string;
  valueClassName?: string;
  testId?: string;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy execCommand fallback when clipboard API is blocked.
    }
  }
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  textarea.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

/**
 * Shared technical identifier display primitive: truncated inline code badge
 * (or a friendly `display` text), full-value Tooltip, one-click clipboard copy,
 * and screen-reader status live region.
 * 2026-11-25 用户直报：点击后只切换图标为对勾并保持绿色，不再渲染行内
 * 「已复制」文案——图标变化已足够传达，且不挤占/改变布局。
 */
export function CopyableId({
  value,
  label,
  prefix,
  display,
  id,
  truncate = true,
  iconOnly = false,
  "aria-describedby": ariaDescribedBy,
  ariaLabel,
  className,
  valueClassName,
  testId,
}: CopyableIdProps) {
  const [copied, setCopied] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const displayValue = display ?? formatTruncatedId(value, truncate);
  const subject = label || value;
  const buttonLabel =
    ariaLabel ?? (copied ? `已复制 ${subject}` : `复制 ${subject}`);

  const handleCopy = async () => {
    if (!value) return;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const ok = await copyTextToClipboard(value);
    if (ok) {
      setCopied(true);
      setAnnouncement(`已复制 ${subject}`);
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        setAnnouncement("");
        timerRef.current = null;
      }, 2000);
    } else {
      setCopied(false);
      setAnnouncement("无法访问剪贴板，请手动复制。");
    }
  };

  const copyButton = (
    <Button
      id={id}
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={buttonLabel}
      aria-describedby={ariaDescribedBy}
      title={copied ? "已复制" : `复制 ${subject}`}
      onClick={() => void handleCopy()}
      className={cn(
        "shrink-0 text-muted-foreground hover:text-foreground",
        copied && "text-success-surface-foreground",
      )}
    >
      <ConsoleIcon name={copied ? "check" : "content_copy"} size={13} />
    </Button>
  );

  return (
    <TooltipProvider delayDuration={150}>
      <span
        data-copyable-id=""
        data-copyable-id-value={value}
        data-copyable-id-mode={iconOnly ? "icon-only" : "badge"}
        data-testid={testId}
        className={cn(
          "inline-flex max-w-full min-w-0 items-center gap-1.5",
          className,
        )}
      >
        {iconOnly ? (
          <Tooltip>
            <TooltipTrigger asChild>{copyButton}</TooltipTrigger>
            <TooltipContent className="max-w-xs break-all font-mono text-[11px]">
              {copied ? "已复制" : value}
            </TooltipContent>
          </Tooltip>
        ) : (
          <>
            <Tooltip>
              <TooltipTrigger asChild>
                <code
                  title={value}
                  className={cn(
                    "inline-flex max-w-full min-w-0 items-center rounded border border-border/70 bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground",
                    truncate === false
                      ? "whitespace-normal break-all"
                      : "truncate",
                    valueClassName,
                  )}
                >
                  {prefix ? `${prefix} ` : null}
                  {displayValue}
                </code>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs break-all font-mono text-[11px]">
                {value}
              </TooltipContent>
            </Tooltip>
            {copyButton}
          </>
        )}

        <span role="status" aria-live="polite" className="sr-only">
          {announcement}
        </span>
      </span>
    </TooltipProvider>
  );
}
