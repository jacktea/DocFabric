import { useCallback, useMemo } from "react";
import { Badge, Button, Checkbox, ConsoleIcon } from "@docfabric/ui";
import type { DocumentItem, EditorialState } from "../../types.ts";
import {
  DataTable,
  StatusBadge,
  TableRowActions,
  type DataTableColumn,
  type StatusTone,
} from "../patterns/index.ts";
import type { SpaceDocumentTreeRow } from "./spaceDocumentTreeModel.ts";

const editorialStates: Record<
  EditorialState,
  { label: string; tone: StatusTone }
> = {
  draft: { label: "草稿", tone: "warning" },
  in_review: { label: "审核中", tone: "info" },
  approved: { label: "已批准", tone: "success" },
  archived: { label: "已归档", tone: "neutral" },
};

const INDENT_STEP_PX = 20;

export function SpaceDocumentTreeTable({
  rows,
  selectableDocuments,
  selectedDocIds,
  onToggleSelect,
  onToggleFolderSelection,
  onSelectAll,
  onToggleExpand,
  onOpenDocument,
  onOpenAncestorDocument,
  onOpenFolder,
  onDeleteDocument,
  canEdit,
  canReview,
}: {
  rows: readonly SpaceDocumentTreeRow[];
  selectableDocuments: readonly DocumentItem[];
  selectedDocIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onToggleFolderSelection: (docIds: string[]) => void;
  onSelectAll: (checked: boolean) => void;
  onToggleExpand: (nodeId: string) => void;
  onOpenDocument: (doc: DocumentItem, review?: boolean) => void;
  onOpenAncestorDocument?: (documentId: string) => void;
  onOpenFolder?: (folderId: string) => void;
  onDeleteDocument?: (doc: DocumentItem) => void;
  canEdit: (doc: DocumentItem) => boolean;
  canReview: (doc: DocumentItem) => boolean;
}) {
  const allSelected =
    selectableDocuments.length > 0 &&
    selectableDocuments.every((doc) => selectedDocIds.has(doc.id));
  const someSelected = selectableDocuments.some((doc) =>
    selectedDocIds.has(doc.id),
  );

  const columns = useMemo<DataTableColumn<SpaceDocumentTreeRow>[]>(
    () => [
      {
        id: "select",
        headerClassName: "w-10",
        cellClassName: "w-10",
        header: (
          <Checkbox
            aria-label="全选当前页文档"
            disabled={selectableDocuments.length === 0}
            checked={allSelected || (someSelected ? "indeterminate" : false)}
            onCheckedChange={(value) => onSelectAll(value === true)}
          />
        ),
        cell: (row) => {
          if (row.kind === "folder") {
            return (
              <Checkbox
                aria-label={`选择目录 ${row.title} 下的全部文档`}
                data-testid={`tree-folder-select-${row.nodeId}`}
                disabled={row.editableDescendantDocIds.length === 0}
                checked={
                  row.selectionState === "all"
                    ? true
                    : row.selectionState === "some"
                      ? "indeterminate"
                      : false
                }
                onCheckedChange={() =>
                  onToggleFolderSelection(row.editableDescendantDocIds)
                }
              />
            );
          }
          if (row.kind === "ancestor_document") {
            return (
              <Checkbox
                aria-label={`${row.title}（上级文档，未命中筛选条件，不可勾选）`}
                disabled
                checked={false}
              />
            );
          }
          return (
            <Checkbox
              aria-label={`选择 ${row.document.title}`}
              disabled={!row.editable}
              checked={row.selected}
              onCheckedChange={() => onToggleSelect(row.document.id)}
            />
          );
        },
      },
      {
        id: "title",
        header: "文档结构",
        cell: (row) => {
          const indentPx = Math.max(0, row.depth - 1) * INDENT_STEP_PX;
          const toggleSlot = row.hasChildren ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={row.expanded ? "收起子项" : "展开子项"}
              aria-expanded={row.expanded}
              data-testid={`tree-table-toggle-${row.nodeId}`}
              className="mt-0.5 shrink-0 text-muted-foreground hover:text-foreground"
              onClick={() => onToggleExpand(row.nodeId)}
            >
              <ConsoleIcon
                name={row.expanded ? "expand_more" : "chevron_right"}
                size={14}
              />
            </Button>
          ) : (
            <span className="inline-block w-6 shrink-0" aria-hidden="true" />
          );

          if (row.kind === "folder") {
            return (
              <div
                className="flex min-w-64 items-center gap-1.5"
                style={{ paddingLeft: `${indentPx}px` }}
              >
                {toggleSlot}
                <ConsoleIcon
                  name={
                    row.expanded && row.hasChildren ? "folder_open" : "folder"
                  }
                  size={16}
                  className="shrink-0 text-muted-foreground"
                />
                {row.hasChildren ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-auto min-w-0 justify-start truncate px-1 py-0.5 text-left text-sm font-medium text-foreground hover:bg-transparent hover:underline"
                    onClick={() => onToggleExpand(row.nodeId)}
                  >
                    {row.title}
                  </Button>
                ) : (
                  <span className="min-w-0 truncate text-sm font-medium text-foreground">
                    {row.title}
                  </span>
                )}
                <Badge
                  variant="secondary"
                  className="shrink-0 text-[11px] tabular-nums"
                >
                  {row.matchedDocCount} 篇
                </Badge>
              </div>
            );
          }

          if (row.kind === "ancestor_document") {
            return (
              <div
                className="flex min-w-64 items-center gap-1.5 text-muted-foreground"
                style={{ paddingLeft: `${indentPx}px` }}
              >
                {toggleSlot}
                <ConsoleIcon
                  name="article"
                  size={16}
                  className="shrink-0 text-muted-foreground/70"
                />
                {onOpenAncestorDocument ? (
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto min-w-0 justify-start whitespace-normal px-0 py-0.5 text-left text-muted-foreground [overflow-wrap:anywhere]"
                    onClick={() => onOpenAncestorDocument(row.documentId)}
                  >
                    {row.title}
                  </Button>
                ) : (
                  <span className="min-w-0 truncate text-sm">{row.title}</span>
                )}
                <Badge variant="outline" className="shrink-0 text-[11px]">
                  上级文档
                </Badge>
              </div>
            );
          }

          const doc = row.document;
          return (
            <div
              className="flex min-w-64 max-w-md items-start gap-1.5"
              style={{ paddingLeft: `${indentPx}px` }}
            >
              {toggleSlot}
              <ConsoleIcon
                name={doc.icon || "article"}
                size={16}
                className="mt-1 shrink-0 text-muted-foreground"
              />
              <div className="min-w-0">
                <Button
                  type="button"
                  variant="link"
                  className="h-auto justify-start whitespace-normal px-0 py-0.5 text-left [overflow-wrap:anywhere]"
                  data-testid={`document-title-${doc.id}`}
                  onClick={() => onOpenDocument(doc)}
                >
                  {doc.title}
                </Button>
                {doc.summary && (
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {doc.summary}
                  </p>
                )}
              </div>
            </div>
          );
        },
      },
      {
        id: "status",
        header: "编校状态",
        cell: (row) => {
          if (row.kind !== "document") {
            return <span className="text-xs text-muted-foreground">—</span>;
          }
          const doc = row.document;
          return (
            <div>
              <StatusBadge tone={editorialStates[doc.editorialState].tone} dot>
                {editorialStates[doc.editorialState].label}
              </StatusBadge>
              {doc.revisionText && (
                <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                  {doc.revisionText}
                </p>
              )}
              {(() => {
                if (doc.documentKind === "file" && doc.file) {
                  if (
                    doc.file.editorialState !== "in_review" ||
                    (!doc.file.assignedReviewerUserId &&
                      !doc.file.assignedReviewerDisplayName)
                  ) {
                    return null;
                  }
                  return (
                    <p className="mt-1 text-xs text-muted-foreground">
                      审阅人：
                      {doc.file.assignedReviewerDisplayName ??
                        (doc.file.assignedReviewerUserId
                          ? "已移除成员"
                          : "未指派")}
                    </p>
                  );
                }
                const assigned = doc.variants.find(
                  (variant) =>
                    variant.editorialState === "in_review" &&
                    (variant.assignedReviewerUserId ||
                      variant.assignedReviewerDisplayName),
                );
                if (!assigned) return null;
                return (
                  <p className="mt-1 text-xs text-muted-foreground">
                    审阅人：
                    {assigned.assignedReviewerDisplayName ??
                      (assigned.assignedReviewerUserId
                        ? "已移除成员"
                        : "未指派")}
                  </p>
                );
              })()}
              {(doc.totalUnresolvedAnnotationCount ?? 0) > 0 && (
                <p className="mt-1 text-xs text-warning-surface-foreground">
                  未解决批注 {doc.totalUnresolvedAnnotationCount} 条
                </p>
              )}
            </div>
          );
        },
      },
      {
        id: "locale",
        header: "语言",
        cell: (row) =>
          row.kind === "document" ? (
            row.document.documentKind === "file" ||
            row.document.documentKind === "board" ? (
              <span className="text-xs text-muted-foreground">语言无关</span>
            ) : (
              row.document.locales.join(" · ")
            )
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          ),
      },
      {
        id: "audience",
        header: "受众",
        cell: (row) =>
          row.kind === "document" ? (
            row.document.documentKind === "file" ||
            row.document.documentKind === "board" ? (
              <span className="text-xs text-muted-foreground">—</span>
            ) : (
              row.document.audiences.join(" · ")
            )
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          ),
      },
      {
        id: "owner",
        header: "负责人",
        cell: (row) => {
          if (row.kind !== "document") {
            return <span className="text-xs text-muted-foreground">—</span>;
          }
          const doc = row.document;
          return (
            <>
              {doc.ownerName}
              {doc.ownerTeam && (
                <p className="text-xs text-muted-foreground">{doc.ownerTeam}</p>
              )}
            </>
          );
        },
      },
      {
        id: "updated",
        header: "最近更新",
        cell: (row) => {
          if (row.kind !== "document") {
            return <span className="text-xs text-muted-foreground">—</span>;
          }
          const doc = row.document;
          return doc.lastUpdated ? (
            <>
              {doc.lastUpdated}
              <p className="text-xs text-muted-foreground">
                由 {doc.lastUpdatedBy}
              </p>
            </>
          ) : (
            <StatusBadge>未开放</StatusBadge>
          );
        },
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (row) => {
          if (row.kind === "folder") {
            return onOpenFolder ? (
              <div className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-testid={`tree-folder-open-${row.nodeId}`}
                  onClick={() => onOpenFolder(row.nodeId)}
                >
                  打开目录
                </Button>
              </div>
            ) : (
              <span className="text-xs text-muted-foreground">—</span>
            );
          }
          if (row.kind === "ancestor_document") {
            return onOpenAncestorDocument ? (
              <div className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => onOpenAncestorDocument(row.documentId)}
                >
                  打开
                </Button>
              </div>
            ) : (
              <span className="text-xs text-muted-foreground">—</span>
            );
          }
          const doc = row.document;
          const editable = canEdit(doc);
          const deleteReason = !editable
            ? doc.spaceLifecycle === "archived"
              ? "所属知识空间已归档，不可删除"
              : "当前账号权限不足或项目已归档，不可删除"
            : undefined;
          return (
            <TableRowActions
              inlineActions={[
                ...(doc.editorialState === "draft" && editable
                  ? [
                      {
                        id: "edit",
                        label: "编辑",
                        onClick: () => onOpenDocument(doc),
                      },
                      {
                        id: "submit-review",
                        label: "提交审核",
                        onClick: () => onOpenDocument(doc),
                      },
                    ]
                  : [
                      {
                        id: "open",
                        label: "打开",
                        onClick: () => onOpenDocument(doc),
                      },
                    ]),
                ...(doc.editorialState === "in_review" && canReview(doc)
                  ? [
                      {
                        id: "review",
                        label: "立即审核",
                        onClick: () => onOpenDocument(doc, true),
                      },
                    ]
                  : []),
              ]}
              overflowAriaLabel={`更多操作：${doc.title}`}
              overflowTestId={`doc-table-more-${doc.id}`}
              overflowActions={
                onDeleteDocument
                  ? [
                      {
                        id: "open-doc",
                        label: "打开文档",
                        icon: "open_in_new",
                        onSelect: () => onOpenDocument(doc),
                      },
                      {
                        id: "delete-doc",
                        label: "删除文档",
                        icon: "delete",
                        variant: "destructive",
                        disabled: !editable,
                        disabledReason: deleteReason,
                        dataTestId: `doc-table-delete-${doc.id}`,
                        onSelect: () => onDeleteDocument(doc),
                      },
                    ]
                  : undefined
              }
            />
          );
        },
      },
    ],
    [
      selectableDocuments.length,
      allSelected,
      someSelected,
      onSelectAll,
      onToggleFolderSelection,
      onToggleSelect,
      onToggleExpand,
      onOpenDocument,
      onOpenAncestorDocument,
      onOpenFolder,
      onDeleteDocument,
      canEdit,
      canReview,
    ],
  );

  const getRowKey = useCallback((row: SpaceDocumentTreeRow) => row.nodeId, []);
  const getRowProps = useCallback(
    (row: SpaceDocumentTreeRow) => ({
      "data-testid":
        row.kind === "document"
          ? `document-row-${row.document.id}`
          : `tree-node-row-${row.nodeId}`,
      "data-tree-kind": row.kind,
      "data-tree-depth": String(row.depth),
      "data-state":
        row.kind === "document" && row.selected ? "selected" : undefined,
      className:
        row.kind === "folder"
          ? "bg-muted/20 hover:bg-muted/40"
          : row.kind === "ancestor_document"
            ? "bg-muted/10 text-muted-foreground"
            : undefined,
    }),
    [],
  );

  return (
    <DataTable
      columns={columns}
      rows={rows}
      getRowKey={getRowKey}
      getRowProps={getRowProps}
      ariaLabel="空间文档树形表格"
      minWidthClassName="min-w-[960px]"
    />
  );
}
