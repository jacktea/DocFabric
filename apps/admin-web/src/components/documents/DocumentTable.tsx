import { useCallback, useMemo } from "react";
import { Button, Checkbox, ConsoleIcon } from "@docfabric/ui";
import type { DocumentItem, EditorialState } from "../../types.ts";
import {
  DataTable,
  StatusBadge,
  TableRowActions,
  type DataTableColumn,
  type StatusTone,
} from "../patterns/index.ts";

const editorialStates: Record<
  EditorialState,
  { label: string; tone: StatusTone }
> = {
  draft: { label: "草稿", tone: "warning" },
  in_review: { label: "审核中", tone: "info" },
  approved: { label: "已批准", tone: "success" },
  archived: { label: "已归档", tone: "neutral" },
};

export function DocumentTable({
  documents,
  selectedDocIds,
  onToggleSelect,
  onSelectAll,
  onOpenDocument,
  onDeleteDocument,
  canEdit,
  canReview,
}: {
  documents: DocumentItem[];
  selectedDocIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onSelectAll: (checked: boolean) => void;
  onOpenDocument: (doc: DocumentItem, review?: boolean) => void;
  onDeleteDocument?: (doc: DocumentItem) => void;
  canEdit: (doc: DocumentItem) => boolean;
  canReview: (doc: DocumentItem) => boolean;
}) {
  const selectable = documents.filter(canEdit);
  const allSelected =
    selectable.length > 0 &&
    selectable.every((doc) => selectedDocIds.has(doc.id));
  const someSelected = selectable.some((doc) => selectedDocIds.has(doc.id));

  const columns = useMemo<DataTableColumn<DocumentItem>[]>(
    () => [
      {
        id: "select",
        header: (
          <Checkbox
            aria-label="全选当前页文档"
            disabled={selectable.length === 0}
            checked={allSelected || (someSelected ? "indeterminate" : false)}
            onCheckedChange={(value) => onSelectAll(value === true)}
          />
        ),
        cell: (doc) => (
          <Checkbox
            aria-label={`选择 ${doc.title}`}
            disabled={!canEdit(doc)}
            checked={selectedDocIds.has(doc.id)}
            onCheckedChange={() => onToggleSelect(doc.id)}
          />
        ),
      },
      {
        id: "title",
        header: "文档标题与摘要",
        cell: (doc) => (
          <div className="flex min-w-56 max-w-80 items-start gap-2">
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
                <p className="mt-1 truncate text-xs text-muted-foreground">
                  {doc.summary}
                </p>
              )}
            </div>
          </div>
        ),
      },
      {
        id: "status",
        header: "编校状态",
        cell: (doc) => (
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
                    (assigned.assignedReviewerUserId ? "已移除成员" : "未指派")}
                </p>
              );
            })()}
            {(doc.totalUnresolvedAnnotationCount ?? 0) > 0 && (
              <p className="mt-1 text-xs text-warning-surface-foreground">
                未解决批注 {doc.totalUnresolvedAnnotationCount} 条
              </p>
            )}
          </div>
        ),
      },
      {
        id: "location",
        header: "空间 / 位置路径",
        cell: (doc) => (
          <div className="min-w-36 space-y-0.5">
            <div className="font-medium text-foreground">{doc.spaceName}</div>
            <div className="text-xs text-muted-foreground">
              {doc.ancestorPath.length > 0
                ? doc.ancestorPath.map((node) => node.title).join(" / ")
                : "空间根目录"}
            </div>
          </div>
        ),
      },
      { id: "locale", header: "语言", cell: (doc) => doc.locales.join(" · ") },
      {
        id: "audience",
        header: "受众",
        cell: (doc) => doc.audiences.join(" · "),
      },
      {
        id: "owner",
        header: "负责人",
        cell: (doc) => (
          <>
            {doc.ownerName}
            {doc.ownerTeam && (
              <p className="text-xs text-muted-foreground">{doc.ownerTeam}</p>
            )}
          </>
        ),
      },
      {
        id: "updated",
        header: "最近更新",
        cell: (doc) =>
          doc.lastUpdated ? (
            <>
              {doc.lastUpdated}
              <p className="text-xs text-muted-foreground">
                由 {doc.lastUpdatedBy}
              </p>
            </>
          ) : (
            <StatusBadge>未开放</StatusBadge>
          ),
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (doc) => {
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
      selectable.length,
      allSelected,
      someSelected,
      selectedDocIds,
      onSelectAll,
      onToggleSelect,
      onOpenDocument,
      onDeleteDocument,
      canEdit,
      canReview,
    ],
  );

  const getRowKey = useCallback((doc: DocumentItem) => doc.id, []);
  const getRowProps = useCallback(
    (doc: DocumentItem) => ({
      "data-testid": `document-row-${doc.id}`,
      "data-state": selectedDocIds.has(doc.id) ? "selected" : undefined,
    }),
    [selectedDocIds],
  );

  return (
    <DataTable
      columns={columns}
      rows={documents}
      getRowKey={getRowKey}
      getRowProps={getRowProps}
      ariaLabel="文档表格"
      minWidthClassName="min-w-[1100px]"
    />
  );
}
