import * as React from "react";
import {
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
  type ColumnDef,
  type OnChangeFn,
  type RowData,
  type RowSelectionState,
  type SortingState,
} from "@tanstack/react-table";
import {
  Button,
  Checkbox,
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

export type {
  RowSelectionState as TanStackRowSelectionState,
  SortingState as TanStackSortingState,
} from "@tanstack/react-table";

/**
 * Explicit server-only TanStack feature set:
 * NO client-side row sorting/filtering/pagination models are registered.
 */
const SERVER_TABLE_FEATURES = tableFeatures({
  rowPaginationFeature,
  rowSortingFeature,
  rowSelectionFeature,
});

export type TanStackServerColumn<TData extends RowData> = ColumnDef<
  typeof SERVER_TABLE_FEATURES,
  TData
> & {
  meta?: {
    align?: "left" | "right";
    headerClassName?: string;
    cellClassName?: string;
  };
};

export interface TanStackDataTableProps<TData extends RowData> {
  columns: readonly TanStackServerColumn<TData>[];
  /** Exact current server cursor/page slice; never re-sorted or sliced locally. */
  rows: readonly TData[];
  getRowId: (row: TData) => string;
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
  /** Server-owned sorting state & callback (`manualSorting: true`). */
  sorting?: SortingState;
  onSortingChange?: OnChangeFn<SortingState>;
  /** Current-page selection only (`rowSelectionFeature`); cursor boundaries stay intact. */
  enablePageSelection?: boolean;
  rowSelection?: RowSelectionState;
  onRowSelectionChange?: OnChangeFn<RowSelectionState>;
  pagination?: PaginationBarProps | null;
}

/**
 * Optional complex table adapter powered by `@tanstack/react-table@9.3.1`.
 * Strictly enforces `manualPagination: true` and `manualSorting: true` without
 * any client-side row model processing so server cursor pages are never treated as full sets.
 */
export function TanStackDataTable<TData extends RowData>({
  columns,
  rows,
  getRowId,
  ariaLabel,
  caption,
  minWidthClassName = "min-w-[640px]",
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
  sorting = [],
  onSortingChange,
  enablePageSelection = false,
  rowSelection = {},
  onRowSelectionChange,
  pagination,
}: TanStackDataTableProps<TData>) {
  const mutableColumns = React.useMemo(
    () => [...columns] as ColumnDef<typeof SERVER_TABLE_FEATURES, TData>[],
    [columns],
  );
  const mutableRows = React.useMemo(() => [...rows], [rows]);

  const table = useTable({
    features: SERVER_TABLE_FEATURES,
    columns: mutableColumns,
    data: mutableRows,
    getRowId: (row) => getRowId(row),
    manualPagination: true,
    manualSorting: true,
    enableSorting: Boolean(onSortingChange),
    enableRowSelection: enablePageSelection,
    state: {
      sorting,
      rowSelection,
    },
    onSortingChange,
    onRowSelectionChange,
  });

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

  const tableRows = table.getRowModel().rows;
  const allPageSelected =
    enablePageSelection && table.getIsAllPageRowsSelected();
  const somePageSelected =
    enablePageSelection &&
    table.getIsSomePageRowsSelected() &&
    !allPageSelected;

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
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id} className="hover:bg-transparent">
                {enablePageSelection && (
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label="全选当前页"
                      checked={
                        allPageSelected
                          ? true
                          : somePageSelected
                            ? "indeterminate"
                            : false
                      }
                      onCheckedChange={(checked) =>
                        table.toggleAllPageRowsSelected(checked === true)
                      }
                    />
                  </TableHead>
                )}
                {headerGroup.headers.map((header) => {
                  const meta = header.column.columnDef.meta as
                    | { align?: "left" | "right"; headerClassName?: string }
                    | undefined;
                  const canSort = header.column.getCanSort();
                  const sortDir = header.column.getIsSorted();
                  return (
                    <TableHead
                      key={header.id}
                      aria-sort={
                        sortDir === "asc"
                          ? "ascending"
                          : sortDir === "desc"
                            ? "descending"
                            : undefined
                      }
                      className={cn(
                        meta?.align === "right" && "text-right",
                        meta?.headerClassName,
                      )}
                    >
                      {header.isPlaceholder ? null : canSort ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          className="-ml-2 font-medium"
                          onClick={header.column.getToggleSortingHandler()}
                        >
                          <table.FlexRender header={header} />
                          <ConsoleIcon
                            name={
                              sortDir === "asc"
                                ? "arrow_upward"
                                : sortDir === "desc"
                                  ? "arrow_downward"
                                  : "unfold_more"
                            }
                            size={14}
                          />
                        </Button>
                      ) : (
                        <table.FlexRender header={header} />
                      )}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {tableRows.map((row) => (
              <TableRow
                key={row.id}
                data-state={row.getIsSelected() ? "selected" : undefined}
              >
                {enablePageSelection && (
                  <TableCell className="w-10">
                    <Checkbox
                      aria-label={`选择行 ${row.id}`}
                      checked={row.getIsSelected()}
                      onCheckedChange={(checked) =>
                        row.toggleSelected(checked === true)
                      }
                    />
                  </TableCell>
                )}
                {row.getAllCells().map((cell) => {
                  const meta = cell.column.columnDef.meta as
                    | { align?: "left" | "right"; cellClassName?: string }
                    | undefined;
                  return (
                    <TableCell
                      key={cell.id}
                      className={cn(
                        meta?.align === "right" && "text-right",
                        meta?.cellClassName,
                      )}
                    >
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {pagination && <PaginationBar {...pagination} />}
    </div>
  );
}
