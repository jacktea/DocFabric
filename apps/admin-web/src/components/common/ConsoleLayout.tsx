import React from "react";
import { Icon } from "./Icon.tsx";

export type ConsoleStatusTone =
  | "neutral"
  | "accent"
  | "success"
  | "warning"
  | "danger"
  | "info";

const STATUS_TONE_CLASSES: Record<ConsoleStatusTone, string> = {
  neutral:
    "bg-[var(--console-hover)] text-[var(--console-secondary)] border-[var(--console-line)]",
  accent:
    "bg-[var(--console-selected)] text-[var(--console-accent)] border-[var(--console-selection-line)]",
  success: "bg-emerald-50 text-emerald-700 border-emerald-200",
  warning: "bg-amber-50 text-amber-800 border-amber-200",
  danger: "bg-rose-50 text-rose-700 border-rose-200",
  info: "bg-sky-50 text-sky-700 border-sky-200",
};

export interface ConsolePageProps {
  children: React.ReactNode;
  className?: string;
  containerClassName?: string;
  scrollable?: boolean;
}

export const ConsolePage: React.FC<ConsolePageProps> = ({
  children,
  className = "",
  containerClassName = "",
  scrollable = true,
}) => (
  <div
    className={`console-page console-management flex-1 min-h-0 ${
      scrollable ? "overflow-y-auto" : "flex flex-col overflow-hidden"
    } ${className}`}
  >
    <div className={`console-container ${containerClassName}`}>{children}</div>
  </div>
);

export interface ConsolePageHeaderProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}

export const ConsolePageHeader: React.FC<ConsolePageHeaderProps> = ({
  title,
  description,
  meta,
  actions,
  className = "",
}) => (
  <header className={`console-management-header ${className}`}>
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="console-page-title">{title}</h1>
        {meta}
      </div>
      {description && <p className="console-management-copy">{description}</p>}
    </div>
    {actions && (
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {actions}
      </div>
    )}
  </header>
);

export const ConsoleStatusBadge: React.FC<{
  tone?: ConsoleStatusTone;
  children: React.ReactNode;
  className?: string;
}> = ({ tone = "neutral", children, className = "" }) => (
  <span
    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${STATUS_TONE_CLASSES[tone]} ${className}`}
  >
    {children}
  </span>
);

export interface ConsolePaginationBarProps {
  summary: React.ReactNode;
  onPrev?: () => void;
  onNext?: () => void;
  prevDisabled?: boolean;
  nextDisabled?: boolean;
  prevLabel?: string;
  nextLabel?: string;
}

export const ConsolePaginationBar: React.FC<ConsolePaginationBarProps> = ({
  summary,
  onPrev,
  onNext,
  prevDisabled = false,
  nextDisabled = false,
  prevLabel = "上一页",
  nextLabel = "下一页",
}) => (
  <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-[var(--console-line)] text-xs text-[var(--console-muted)]">
    <div className="tabular-nums">{summary}</div>
    <div className="flex items-center gap-2">
      {onPrev && (
        <button
          type="button"
          disabled={prevDisabled}
          onClick={onPrev}
          className="console-button min-h-8 px-2.5 text-xs"
        >
          {prevLabel}
        </button>
      )}
      {onNext && (
        <button
          type="button"
          disabled={nextDisabled}
          onClick={onNext}
          className="console-button min-h-8 px-2.5 text-xs"
        >
          {nextLabel}
        </button>
      )}
    </div>
  </div>
);

export interface ConsoleDetailHeaderProps {
  projectName: React.ReactNode;
  parentLabel: React.ReactNode;
  currentLabel: React.ReactNode;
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

export const ConsoleDetailHeader: React.FC<ConsoleDetailHeaderProps> = ({
  projectName,
  parentLabel,
  currentLabel,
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
  <header className="space-y-3.5">
    <nav
      aria-label="面包屑导航"
      className="flex flex-wrap items-center gap-2 text-xs text-[var(--console-muted)]"
    >
      <span className="font-medium text-[var(--console-secondary)]">
        {projectName}
      </span>
      <span aria-hidden="true">/</span>
      <button
        type="button"
        disabled={backDisabled}
        onClick={onBack}
        className="font-medium text-[var(--console-secondary)] hover:text-[var(--console-accent)] transition-colors disabled:opacity-50"
      >
        {parentLabel}
      </button>
      <span aria-hidden="true">/</span>
      <span className="font-medium text-[var(--console-accent)] truncate max-w-[320px]">
        {currentLabel}
      </span>
    </nav>

    <div className="console-management-header">
      <div className="flex items-start gap-3.5 min-w-0">
        <div
          className={`w-10 h-10 rounded-xl flex items-center justify-center border shrink-0 ${
            archived
              ? "bg-[var(--console-hover)] text-[var(--console-muted)] border-[var(--console-line)]"
              : "bg-[var(--console-selected)] text-[var(--console-accent)] border-[var(--console-selection-line)]"
          }`}
        >
          <Icon name={icon} size={22} />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="console-page-title break-words outline-none"
            >
              {title}
            </h1>
            {badges}
          </div>
          {description && (
            <p className="console-management-copy">{description}</p>
          )}
          {meta && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-xs text-[var(--console-muted)]">
              {meta}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {actions}
        <button
          type="button"
          disabled={backDisabled}
          onClick={onBack}
          className="console-button shrink-0"
        >
          <Icon name="arrow_back" size={14} />
          {backLabel}
        </button>
      </div>
    </div>
  </header>
);

export interface ConsoleDetailTabItem<T extends string = string> {
  id: T;
  label: string;
  icon?: string;
  count?: number;
}

export interface ConsoleDetailTabsProps<T extends string = string> {
  ariaLabel: string;
  tabs: readonly ConsoleDetailTabItem<T>[];
  activeTab: T;
  onChange: (tab: T) => void;
}

export function ConsoleDetailTabs<T extends string>({
  ariaLabel,
  tabs,
  activeTab,
  onChange,
}: ConsoleDetailTabsProps<T>) {
  return (
    <nav
      aria-label={ariaLabel}
      className="console-panel px-4 py-1 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs font-medium"
    >
      {tabs.map((tab) => {
        const active = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            aria-current={active ? "page" : undefined}
            onClick={() => onChange(tab.id)}
            className={`py-2.5 px-1 border-b-2 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap ${
              active
                ? "border-[var(--console-accent)] text-[var(--console-accent)] font-semibold"
                : "border-transparent text-[var(--console-muted)] hover:text-[var(--console-ink)] hover:border-[var(--console-control-line)]"
            }`}
          >
            {tab.icon && <Icon name={tab.icon} size={16} />}
            <span>{tab.label}</span>
            {tab.count !== undefined && (
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono leading-none ${
                  active
                    ? "bg-[var(--console-selected)] text-[var(--console-accent)]"
                    : "bg-[var(--console-hover)] text-[var(--console-secondary)]"
                }`}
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
