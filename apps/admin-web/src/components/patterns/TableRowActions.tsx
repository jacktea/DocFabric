import * as React from "react";
import {
  Button,
  ConsoleIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import {
  partitionTableRowActions,
  resolveTableRowIconPlacement,
  type TableRowIconPlacement,
} from "./patternHelpers.ts";

export interface TableRowInlineAction {
  id: string;
  label: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /**
   * 视觉变体（遵循 admin-ui spec §5.2）：
   * - 带文案按钮默认 `outline`（所有列表视觉统一、边界清晰）
   * - 纯图标按钮默认 `ghost`（与主按钮形成主次对比）
   */
  variant?: "ghost" | "outline";
  /**
   * 仅限无「更多」菜单时的唯一行内危险操作；存在溢出菜单时请使用 `overflowActions` 的 `variant: "destructive"`。
   */
  tone?: "default" | "destructive";
  icon?: string;
  iconPlacement?: TableRowIconPlacement;
  /** 无障碍名称；纯图标按钮必须提供含行实体名称的完整描述。 */
  ariaLabel?: string;
  /** 悬浮提示内容；纯图标按钮默认以 `label` 作为 Tooltip。 */
  tooltip?: string;
  disabled?: boolean;
  loading?: boolean;
  loadingText?: string;
  dataTestId?: string;
  buttonRef?: React.Ref<HTMLButtonElement>;
}

export interface TableRowOverflowAction {
  id: string;
  label: string;
  onSelect: () => void;
  icon?: string;
  variant?: "default" | "destructive";
  disabled?: boolean;
  disabledReason?: string;
  dataTestId?: string;
}

export interface TableRowActionsProps {
  /** 直接平铺展示的行内按钮（遵循 2+1 上限，超出自动折叠进溢出菜单）。 */
  inlineActions?: readonly TableRowInlineAction[];
  /** 收纳在最右侧 `more_horiz` 下拉菜单中的操作。 */
  overflowActions?: readonly TableRowOverflowAction[];
  /** 允许直接平铺的按钮数量上限（默认 2；若传入 `leadingSlot` 占用预算可相应调低）。 */
  maxInline?: number;
  /** 前置复合操作插槽（如 `OpenLiveSiteButton compact`）。 */
  leadingSlot?: React.ReactNode;
  /** 行内附加状态文案（如版本页「已默认」标识）。 */
  trailingNote?: React.ReactNode;
  /** 溢出菜单触发按钮的无障碍名称（默认 "更多操作"；建议包含实体名，如 "更多操作：AirPLM"）。 */
  overflowAriaLabel?: string;
  overflowDisabled?: boolean;
  overflowTestId?: string;
  overflowTriggerRef?: React.Ref<HTMLButtonElement>;
  /** 当行内无任何可执行操作时显示的占位内容（默认 "—"）。 */
  emptyPlaceholder?: React.ReactNode;
  className?: string;
}

function isInlineAction(
  item: TableRowOverflowAction | TableRowInlineAction,
): item is TableRowInlineAction {
  return "onClick" in item;
}

/**
 * Canonical table row action cell enforcing admin-ui spec §5.2:
 * right-aligned `xs`/`icon-xs` density, 2+1 inline cap, unified `more_horiz`
 * overflow menu, destructive bottom grouping, Tooltip on icon buttons, and
 * `stopPropagation()` isolation for row-clickable Master-Detail tables.
 */
export function TableRowActions({
  inlineActions = [],
  overflowActions = [],
  maxInline = 2,
  leadingSlot,
  trailingNote,
  overflowAriaLabel = "更多操作",
  overflowDisabled = false,
  overflowTestId,
  overflowTriggerRef,
  emptyPlaceholder = "—",
  className,
}: TableRowActionsProps) {
  const { visibleInline, normalOverflow, destructiveOverflow, hasOverflow } =
    partitionTableRowActions(inlineActions, overflowActions, maxInline);

  if (
    !leadingSlot &&
    !trailingNote &&
    visibleInline.length === 0 &&
    !hasOverflow
  ) {
    return (
      <span className="text-xs text-muted-foreground">{emptyPlaceholder}</span>
    );
  }

  const needsTooltipProvider = visibleInline.some(
    (action) =>
      resolveTableRowIconPlacement(action.icon, action.iconPlacement) ===
        "only" || Boolean(action.tooltip),
  );

  const renderOverflowItem = (
    item: TableRowOverflowAction | TableRowInlineAction,
    destructive: boolean,
  ) => {
    const disabled = Boolean(item.disabled);
    const disabledReason = !isInlineAction(item)
      ? item.disabledReason
      : undefined;
    return (
      <React.Fragment key={item.id}>
        <DropdownMenuItem
          variant={destructive ? "destructive" : "default"}
          disabled={disabled}
          data-testid={item.dataTestId}
          onSelect={() => {
            if (isInlineAction(item)) {
              item.onClick({
                stopPropagation: () => {},
                preventDefault: () => {},
              } as React.MouseEvent<HTMLButtonElement>);
            } else {
              item.onSelect();
            }
          }}
        >
          {item.icon && <ConsoleIcon name={item.icon} size={14} />}
          <span>{item.label}</span>
        </DropdownMenuItem>
        {disabled && disabledReason && (
          <p className="px-2 pt-0 pb-1.5 text-[11px] leading-snug text-muted-foreground">
            {disabledReason}
          </p>
        )}
      </React.Fragment>
    );
  };

  const renderInlineAction = (action: TableRowInlineAction) => {
    const placement = resolveTableRowIconPlacement(
      action.icon,
      action.iconPlacement,
    );
    const isIconOnly = placement === "only";
    const resolvedVariant =
      action.variant ?? (isIconOnly ? "ghost" : "outline");
    const isDestructive = action.tone === "destructive";
    const tooltipText =
      action.tooltip ?? (isIconOnly ? action.label : undefined);
    const isDisabled = Boolean(action.disabled || action.loading);

    const button = (
      <Button
        ref={action.buttonRef}
        type="button"
        size={isIconOnly ? "icon-xs" : "xs"}
        variant={resolvedVariant}
        disabled={action.disabled}
        loading={action.loading}
        loadingText={action.loadingText}
        aria-label={action.ariaLabel ?? (isIconOnly ? action.label : undefined)}
        aria-description={isDisabled && tooltipText ? tooltipText : undefined}
        data-testid={action.dataTestId}
        className={cn(
          isDestructive &&
            "border-destructive-border/60 text-destructive-surface-foreground hover:border-destructive-border hover:bg-destructive-surface hover:text-destructive-surface-foreground",
        )}
        onClick={(event) => {
          event.stopPropagation();
          action.onClick(event);
        }}
      >
        {isIconOnly ? (
          action.icon ? (
            <ConsoleIcon name={action.icon} size={12} />
          ) : null
        ) : (
          <>
            {action.icon && placement === "left" && !action.loading && (
              <ConsoleIcon name={action.icon} size={12} />
            )}
            <span>
              {action.loading && action.loadingText
                ? action.loadingText
                : action.label}
            </span>
            {action.icon && placement === "right" && !action.loading && (
              <ConsoleIcon name={action.icon} size={12} />
            )}
          </>
        )}
      </Button>
    );

    if (!tooltipText) {
      return <React.Fragment key={action.id}>{button}</React.Fragment>;
    }

    return (
      <Tooltip key={action.id}>
        <TooltipTrigger asChild>
          {isDisabled ? (
            <span
              className="inline-flex"
              onClick={(event) => event.stopPropagation()}
            >
              {button}
            </span>
          ) : (
            button
          )}
        </TooltipTrigger>
        <TooltipContent>{tooltipText}</TooltipContent>
      </Tooltip>
    );
  };

  const content = (
    <div
      className={cn(
        "inline-flex items-center justify-end gap-1.5 whitespace-nowrap",
        className,
      )}
    >
      {leadingSlot}
      {visibleInline.map(renderInlineAction)}
      {trailingNote}
      {hasOverflow && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={overflowTriggerRef}
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={overflowDisabled}
              aria-label={overflowAriaLabel}
              data-testid={overflowTestId}
              onClick={(event) => event.stopPropagation()}
            >
              <ConsoleIcon name="more_horiz" size={14} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-40">
            {normalOverflow.map((item) => renderOverflowItem(item, false))}
            {normalOverflow.length > 0 && destructiveOverflow.length > 0 && (
              <DropdownMenuSeparator />
            )}
            {destructiveOverflow.map((item) => renderOverflowItem(item, true))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );

  if (needsTooltipProvider) {
    return <TooltipProvider delayDuration={150}>{content}</TooltipProvider>;
  }
  return content;
}
