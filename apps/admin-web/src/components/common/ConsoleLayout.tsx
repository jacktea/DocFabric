import React from "react";
import {
  DetailHeader,
  DetailTabs,
  PageHeader,
  PageShell,
  PaginationBar,
  StatusBadge,
  type DetailHeaderProps,
  type DetailTabItem,
  type DetailTabsProps,
  type PageHeaderProps,
  type PageShellProps,
  type PaginationBarProps,
  type StatusTone,
} from "../patterns/index.ts";

/**
 * @deprecated Legacy layout compatibility adapter (P2-T056 -> P2-T066).
 * Delegates directly to `components/patterns/` (`PageShell`, `PageHeader`,
 * `StatusBadge`, `PaginationBar`, `DetailHeader`, `DetailTabs`).
 */
export type ConsoleStatusTone = StatusTone;

export type ConsolePageProps = Omit<PageShellProps, "as">;

export const ConsolePage: React.FC<ConsolePageProps> = ({
  children,
  className = "",
  containerClassName = "",
  scrollable = true,
}) => (
  <PageShell
    as="div"
    scrollable={scrollable}
    className={className}
    containerClassName={containerClassName}
  >
    {children}
  </PageShell>
);

export type ConsolePageHeaderProps = PageHeaderProps;

export const ConsolePageHeader: React.FC<ConsolePageHeaderProps> = (props) => (
  <PageHeader {...props} />
);

export const ConsoleStatusBadge: React.FC<{
  tone?: ConsoleStatusTone;
  children: React.ReactNode;
  className?: string;
}> = ({ tone = "neutral", children, className }) => (
  <StatusBadge tone={tone} className={className}>
    {children}
  </StatusBadge>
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
}) => {
  const props: PaginationBarProps = {
    summary,
    onPrev,
    onNext,
    prevDisabled,
    nextDisabled,
    prevLabel,
    nextLabel,
  };
  return <PaginationBar {...props} />;
};

export type ConsoleDetailHeaderProps = DetailHeaderProps;

export const ConsoleDetailHeader: React.FC<ConsoleDetailHeaderProps> = (
  props,
) => <DetailHeader {...props} />;

export type ConsoleDetailTabItem<T extends string = string> = DetailTabItem<T>;

export type ConsoleDetailTabsProps<T extends string = string> =
  DetailTabsProps<T>;

export function ConsoleDetailTabs<T extends string>(
  props: ConsoleDetailTabsProps<T>,
) {
  return <DetailTabs {...props} />;
}
