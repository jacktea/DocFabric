import * as React from "react";
import {
  Button,
  ConsoleIcon,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import { ContextBanner, type ContextBannerProps } from "./ContextBanner.tsx";
import { FilterToolbar, type FilterToolbarProps } from "./FilterToolbar.tsx";
import { SummaryBar, type SummaryBarProps } from "./SummaryBar.tsx";
import { ViewTabs, type ViewTabsProps } from "./ViewTabs.tsx";

export interface PageShellProps {
  children: React.ReactNode;
  /** Use `"main"` for standalone routes; `"div"` when embedded inside `#/ui-showcase` to avoid duplicate `<main>` landmarks. */
  as?: "main" | "div";
  scrollable?: boolean;
  className?: string;
  containerClassName?: string;
  "data-testid"?: string;
}

/**
 * Canonical management page container (`1680px` max width, semantic theme surface).
 */
export const PageShell: React.FC<PageShellProps> = ({
  children,
  as = "main",
  scrollable = true,
  className,
  containerClassName,
  "data-testid": dataTestId,
}) => {
  const RootTag = as;
  return (
    <RootTag
      data-testid={dataTestId}
      className={cn(
        "console-page console-management flex-1 min-w-0 min-h-0",
        scrollable ? "overflow-y-auto" : "flex flex-col overflow-hidden",
        className,
      )}
    >
      <div className={cn("console-container", containerClassName)}>
        {children}
      </div>
    </RootTag>
  );
};

export interface PageHeaderProps {
  title: React.ReactNode;
  headingRef?: React.Ref<HTMLHeadingElement>;
  description?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}

/**
 * Standard top header for List and Settings pages (`28px` title + meta + primary actions).
 */
export const PageHeader: React.FC<PageHeaderProps> = ({
  title,
  headingRef,
  description,
  meta,
  actions,
  className,
}) => (
  <header
    className={cn(
      "flex flex-wrap items-start justify-between gap-3",
      className,
    )}
  >
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1
          ref={headingRef}
          tabIndex={headingRef ? -1 : undefined}
          className="text-[28px] leading-9 font-semibold tracking-tight text-foreground break-words outline-none"
        >
          {title}
        </h1>
        {meta}
      </div>
      {description && (
        <p className="mt-0.5 max-w-4xl text-[13px] leading-5 text-muted-foreground">
          {description}
        </p>
      )}
    </div>
    {actions && (
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {actions}
      </div>
    )}
  </header>
);

export interface DetailHeaderProps {
  projectName: React.ReactNode;
  parentLabel: React.ReactNode;
  currentLabel: React.ReactNode;
  hideBreadcrumb?: boolean;
  onBack: () => void;
  backLabel: string;
  backDisabled?: boolean;
  icon: string;
  archived?: boolean;
  title: React.ReactNode;
  headingRef?: React.Ref<HTMLHeadingElement>;
  badges?: React.ReactNode;
  description?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
}

export interface TruncateTipProps {
  text: string;
  /** Max visible lines; `1` uses single-line `truncate`, `2` uses `line-clamp-2`. */
  lines?: 1 | 2;
  className?: string;
  tooltipClassName?: string;
}

/**
 * Ellipsized text (single-line `truncate` or two-line `line-clamp`) that only
 * shows a Tooltip with the full content while it is actually truncated, so
 * short strings stay hover-silent.
 */
export function TruncateTip({
  text,
  lines = 1,
  className,
  tooltipClassName,
}: TruncateTipProps) {
  const textRef = React.useRef<HTMLParagraphElement>(null);
  const [clamped, setClamped] = React.useState(false);

  React.useEffect(() => {
    const el = textRef.current;
    if (!el) {
      setClamped(false);
      return;
    }
    const check = () =>
      setClamped(
        lines === 1
          ? el.scrollWidth > el.clientWidth
          : el.scrollHeight > el.clientHeight + 1,
      );
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [lines, text]);

  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <p
            ref={textRef}
            className={cn(lines === 1 ? "truncate" : "line-clamp-2", className)}
          >
            {text}
          </p>
        </TooltipTrigger>
        {clamped && (
          <TooltipContent
            className={cn(
              "max-w-md break-words text-xs leading-5",
              tooltipClassName,
            )}
          >
            {text}
          </TooltipContent>
        )}
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * Detail header description: clamped to two lines so a long entity description
 * cannot push the page body down; when the text is actually truncated, hovering
 * reveals the full content in a Tooltip.
 */
const DetailHeaderDescription: React.FC<{ description: React.ReactNode }> = ({
  description,
}) => {
  if (typeof description !== "string") {
    return (
      <p className="mt-0.5 max-w-4xl text-[13px] leading-5 text-muted-foreground">
        {description}
      </p>
    );
  }
  return (
    <TruncateTip
      text={description}
      lines={2}
      className="mt-0.5 max-w-4xl text-[13px] leading-5 text-muted-foreground"
    />
  );
};

/**
 * Secondary Detail page header with breadcrumb, entity icon tile, title, badges, and single-arrow back button.
 */
export const DetailHeader: React.FC<DetailHeaderProps> = ({
  projectName,
  parentLabel,
  currentLabel,
  hideBreadcrumb = true,
  onBack,
  backLabel,
  backDisabled = false,
  icon,
  archived = false,
  title,
  headingRef,
  badges,
  description,
  meta,
  actions,
}) => (
  <header className="space-y-2.5">
    {!hideBreadcrumb && (
      <nav
        aria-label="面包屑导航"
        className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
      >
        <span className="font-medium text-secondary-foreground">
          {projectName}
        </span>
        <span aria-hidden="true">/</span>
        <Button
          type="button"
          variant="link"
          size="xs"
          disabled={backDisabled}
          onClick={onBack}
          className="h-auto p-0 text-xs font-medium text-secondary-foreground hover:text-primary"
        >
          {parentLabel}
        </Button>
        <span aria-hidden="true">/</span>
        <span
          aria-current="page"
          className="max-w-[320px] truncate font-medium text-primary"
        >
          {currentLabel}
        </span>
      </nav>
    )}

    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3.5">
        <div
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-xl border",
            archived
              ? "border-border bg-secondary text-muted-foreground"
              : "border-primary/25 bg-accent text-primary",
          )}
        >
          <ConsoleIcon name={icon} size={22} />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="text-[28px] leading-9 font-semibold tracking-tight text-foreground break-words outline-none"
            >
              {title}
            </h1>
            {badges}
          </div>
          {description && <DetailHeaderDescription description={description} />}
          {meta && (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {meta}
            </div>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {actions}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={backDisabled}
          onClick={onBack}
        >
          <ConsoleIcon name="arrow_back" size={14} />
          {backLabel}
        </Button>
      </div>
    </div>
  </header>
);

export interface DetailTabItem<T extends string = string> {
  id: T;
  label: string;
  icon?: string;
  count?: number;
  testId?: string;
}

export interface DetailTabsProps<T extends string = string> {
  ariaLabel: string;
  tabs: readonly DetailTabItem<T>[];
  activeTab: T;
  onChange: (tab: T) => void;
}

/**
 * Horizontal navigation bar for Detail pages (`aria-current="page"` + optional count pill).
 */
export function DetailTabs<T extends string>({
  ariaLabel,
  tabs,
  activeTab,
  onChange,
}: DetailTabsProps<T>) {
  return (
    <nav
      aria-label={ariaLabel}
      className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border border-border bg-surface px-3.5 py-0.5 text-[13px] font-medium"
    >
      {tabs.map((tab) => {
        const active = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            data-testid={tab.testId}
            aria-current={active ? "page" : undefined}
            onClick={() => onChange(tab.id)}
            className={cn(
              "inline-flex items-center gap-1.5 border-b-2 px-1 py-2 whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "border-primary font-semibold text-primary"
                : "border-transparent text-muted-foreground hover:border-input hover:text-foreground",
            )}
          >
            {tab.icon && <ConsoleIcon name={tab.icon} size={16} />}
            <span>{tab.label}</span>
            {tab.count !== undefined && (
              <span
                className={cn(
                  "font-mono text-xs tabular-nums",
                  active ? "text-primary/80" : "text-muted-foreground",
                )}
              >
                {tab.count}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}

/** Page Composition 1: List Page (`PageHeader` + contextBanner/banners + `SummaryBar` + `ViewTabs` + `FilterToolbar` + list content + footer). */
export interface ListPageProps<TView extends string = string> {
  header: PageHeaderProps;
  /** Structured context banner(s) rendered directly below PageHeader. */
  contextBanner?: ContextBannerProps | readonly ContextBannerProps[];
  banners?: React.ReactNode;
  /** Canonical single-line horizontal count strip (P2-E30). */
  summaryBar?: SummaryBarProps;
  /** Canonical in-page segmented view switcher (P2-E30). */
  viewTabs?: ViewTabsProps<TView>;
  /** Canonical search and filter toolbar (P2-E30). */
  filterToolbar?: FilterToolbarProps;
  footer?: React.ReactNode;
  children: React.ReactNode;
  as?: "main" | "div";
  className?: string;
  "data-testid"?: string;
}

export function ListPage<TView extends string = string>({
  header,
  contextBanner,
  banners,
  summaryBar,
  viewTabs,
  filterToolbar,
  footer,
  children,
  as = "main",
  className,
  "data-testid": dataTestId,
}: ListPageProps<TView>) {
  const contextBannerList = contextBanner
    ? Array.isArray(contextBanner)
      ? contextBanner
      : [contextBanner]
    : [];

  return (
    <PageShell as={as} className={className} data-testid={dataTestId}>
      <PageHeader {...header} />
      {contextBannerList.map((banner, index) => (
        <ContextBanner key={banner["data-testid"] ?? index} {...banner} />
      ))}
      {banners}
      {summaryBar && viewTabs ? (
        <div
          data-list-meta-row=""
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border/60 pb-2"
        >
          <ViewTabs {...viewTabs} />
          <SummaryBar {...summaryBar} compact className="ml-auto" />
        </div>
      ) : (
        <>
          {summaryBar && <SummaryBar {...summaryBar} />}
          {viewTabs && <ViewTabs {...viewTabs} />}
        </>
      )}
      {filterToolbar && <FilterToolbar {...filterToolbar} />}
      {children}
      {footer}
    </PageShell>
  );
}

/** Page Composition 2: Settings Page (`PageHeader` + banners + primary settings grid + optional side panel). */
export interface SettingsPageProps {
  header: PageHeaderProps;
  banners?: React.ReactNode;
  aside?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  as?: "main" | "div";
  className?: string;
  "data-testid"?: string;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  header,
  banners,
  aside,
  footer,
  children,
  as = "main",
  className,
  "data-testid": dataTestId,
}) => (
  <PageShell as={as} className={className} data-testid={dataTestId}>
    <PageHeader {...header} />
    {banners}
    {aside ? (
      <div className="grid items-start gap-3.5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-3.5">{children}</div>
        <div className="min-w-0 space-y-3.5">{aside}</div>
      </div>
    ) : (
      <div className="min-w-0 space-y-3.5">{children}</div>
    )}
    {footer}
  </PageShell>
);

/** Page Composition 3: Detail Page (`DetailHeader` + `DetailTabs` + tab body + optional inspector). */
export interface DetailPageProps<T extends string = string> {
  header: DetailHeaderProps;
  tabs?: DetailTabsProps<T>;
  banners?: React.ReactNode;
  inspector?: React.ReactNode;
  children: React.ReactNode;
  as?: "main" | "div";
  className?: string;
}

export function DetailPage<T extends string = string>({
  header,
  tabs,
  banners,
  inspector,
  children,
  as = "main",
  className,
}: DetailPageProps<T>) {
  return (
    <PageShell as={as} className={className}>
      <DetailHeader {...header} />
      {tabs && <DetailTabs {...tabs} />}
      {banners}
      {inspector ? (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_288px]">
          <div className="min-w-0 space-y-3.5">{children}</div>
          <aside className="min-w-0 space-y-3">{inspector}</aside>
        </div>
      ) : (
        <div className="min-w-0 space-y-3.5">{children}</div>
      )}
    </PageShell>
  );
}
