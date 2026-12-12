import * as React from "react";
import {
  Button,
  ConsoleIcon,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import type { ViewError } from "../common/listStates.ts";
import { AsyncState } from "./AsyncState.tsx";
import { PaginationBar, type PaginationBarProps } from "./PaginationBar.tsx";

export interface ServerSortState {
  key: string;
  direction: "asc" | "desc";
}

export interface DataTableColumn<T> {
  id: string;
  header: React.ReactNode;
  cell: (row: T) => React.ReactNode;
  align?: "left" | "right";
  /** When set alongside `onSortChange`, delegates sorting to the server rather than sorting the current slice. */
  sortKey?: string;
  headerClassName?: string;
  cellClassName?: string;
}

export interface DataTableProps<T> {
  columns: readonly DataTableColumn<T>[];
  rows: readonly T[];
  getRowKey: (row: T) => string;
  getRowProps?: (row: T) => React.ComponentProps<typeof TableRow> & {
    "data-testid"?: string;
    "data-state"?: string;
  };
  ariaLabel: string;
  caption?: React.ReactNode;
  minWidthClassName?: string;
  loading?: boolean;
  loadingLabel?: string;
  error?: ViewError | null;
  onRetry?: () => void;
  filtered?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: { label: string; onClick: () => void };
  noResultsTitle?: string;
  noResultsDescription?: string;
  onResetFilters?: () => void;
  /** Controlled server sort state; sorting never mutates `rows` on the client. */
  sort?: ServerSortState | null;
  onSortChange?: (next: ServerSortState | null) => void;
  pagination?: PaginationBarProps | null;
}

/**
 * Lightweight server-paginated table built directly on `@docfabric/ui` `Table`.
 * Keeps `@tanstack/react-table` out of simple registries and strictly avoids client-side sorting/slicing.
 */
interface DataTableRowProps<T> {
  row: T;
  columns: readonly DataTableColumn<T>[];
  getRowKey: (row: T) => string;
  getRowProps?: DataTableProps<T>["getRowProps"];
}

/**
 * P8-T021: rows are memoized individually. Even when a parent re-creates the
 * pagination/empty-action objects on unrelated state changes (toast, filter
 * input, local dialog state), an unchanged row + stable columns skips the
 * whole row subtree instead of re-rendering every cell.
 */
function DataTableRowViewInner<T>({
  row,
  columns,
  getRowKey,
  getRowProps,
}: DataTableRowProps<T>) {
  return (
    <TableRow key={getRowKey(row)} {...getRowProps?.(row)}>
      {columns.map((column) => (
        <TableCell
          key={column.id}
          className={cn(
            column.align === "right" && "text-right",
            column.cellClassName,
          )}
        >
          {column.cell(row)}
        </TableCell>
      ))}
    </TableRow>
  );
}

const DataTableRowView = React.memo(
  DataTableRowViewInner,
  (prev, next) =>
    prev.row === next.row &&
    prev.columns === next.columns &&
    prev.getRowProps === next.getRowProps,
) as typeof DataTableRowViewInner;

function DataTableInner<T>({
  columns,
  rows,
  getRowKey,
  getRowProps,
  ariaLabel,
  caption,
  minWidthClassName = "min-w-[560px]",
  loading = false,
  loadingLabel = "正在加载列表…",
  error = null,
  onRetry,
  filtered = false,
  emptyTitle = "暂无数据",
  emptyDescription,
  emptyAction,
  noResultsTitle = "未找到匹配的结果",
  noResultsDescription = "请调整搜索关键字或筛选条件后重试。",
  onResetFilters,
  sort,
  onSortChange,
  pagination,
}: DataTableProps<T>) {
  if (loading) {
    return (
      <AsyncState
        state="loading"
        variant="compact"
        loadingLabel={loadingLabel}
      />
    );
  }

  if (error) {
    return (
      <AsyncState
        state="error"
        variant="compact"
        error={error}
        primaryAction={
          onRetry ? { label: "重试加载", onClick: onRetry } : undefined
        }
      />
    );
  }

  if (rows.length === 0) {
    if (filtered) {
      return (
        <AsyncState
          state="no-results"
          variant="compact"
          title={noResultsTitle}
          description={noResultsDescription}
          primaryAction={
            onResetFilters
              ? { label: "清除筛选条件", onClick: onResetFilters }
              : undefined
          }
        />
      );
    }
    return (
      <AsyncState
        state="empty"
        variant="compact"
        title={emptyTitle}
        description={emptyDescription}
        primaryAction={emptyAction}
      />
    );
  }

  const cycleServerSort = (sortKey: string) => {
    if (!onSortChange) return;
    if (!sort || sort.key !== sortKey) {
      onSortChange({ key: sortKey, direction: "asc" });
      return;
    }
    if (sort.direction === "asc") {
      onSortChange({ key: sortKey, direction: "desc" });
      return;
    }
    onSortChange(null);
  };

  return (
    <div>
      <div
        role="region"
        aria-label={ariaLabel}
        tabIndex={0}
        className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
      >
        <Table className={minWidthClassName}>
          {caption && <TableCaption className="pb-3">{caption}</TableCaption>}
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {columns.map((column) => {
                const isSorted =
                  column.sortKey && sort?.key === column.sortKey
                    ? sort.direction
                    : null;
                return (
                  <TableHead
                    key={column.id}
                    aria-sort={
                      isSorted === "asc"
                        ? "ascending"
                        : isSorted === "desc"
                          ? "descending"
                          : undefined
                    }
                    className={cn(
                      column.align === "right" && "text-right",
                      column.headerClassName,
                    )}
                  >
                    {column.sortKey && onSortChange ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        className="-ml-2 font-medium"
                        onClick={() => cycleServerSort(column.sortKey!)}
                      >
                        <span>{column.header}</span>
                        <ConsoleIcon
                          name={
                            isSorted === "asc"
                              ? "arrow_upward"
                              : isSorted === "desc"
                                ? "arrow_downward"
                                : "unfold_more"
                          }
                          size={14}
                        />
                      </Button>
                    ) : (
                      column.header
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <DataTableRowView
                key={getRowKey(row)}
                row={row}
                columns={columns}
                getRowKey={getRowKey}
                getRowProps={getRowProps}
              />
            ))}
          </TableBody>
        </Table>
      </div>
      {pagination && <PaginationBar {...pagination} />}
    </div>
  );
}

// Memoized so sibling state churn (toasts, polling, announcements) does not
// re-render every row when `columns`/`rows` are reference-stable (useMemo /
// held in state). Callers passing inline arrays keep today's behavior.
export const DataTable = React.memo(DataTableInner) as typeof DataTableInner;
