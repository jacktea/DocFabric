import { Button, Checkbox, ConsoleIcon } from "@docfabric/ui";
import type { DocumentItem, EditorialState } from "../../types.ts";
import {
  DataTable,
  StatusBadge,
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
  canEdit,
  canReview,
}: {
  documents: DocumentItem[];
  selectedDocIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onSelectAll: (checked: boolean) => void;
  onOpenDocument: (doc: DocumentItem, review?: boolean) => void;
  canEdit: (doc: DocumentItem) => boolean;
  canReview: (doc: DocumentItem) => boolean;
}) {
  const selectable = documents.filter(canEdit);
  const allSelected =
    selectable.length > 0 &&
    selectable.every((doc) => selectedDocIds.has(doc.id));
  const someSelected = selectable.some((doc) => selectedDocIds.has(doc.id));

  const columns: DataTableColumn<DocumentItem>[] = [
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
        </div>
      ),
    },
    { id: "space", header: "知识空间", cell: (doc) => doc.spaceName },
    {
      id: "collections",
      header: "集合归属",
      cell: (doc) =>
        doc.collections.length ? (
          <div className="flex min-w-32 flex-wrap gap-1">
            {doc.collections.map((collection) => (
              <StatusBadge
                key={collection.id}
                tone={collection.isPrimary ? "warning" : "neutral"}
                title={collection.isPrimary ? "主集合" : undefined}
              >
                {collection.isPrimary && <span aria-label="主集合">★</span>}
                {collection.name}
              </StatusBadge>
            ))}
          </div>
        ) : (
          <span className="text-muted-foreground">Space 根节点</span>
        ),
    },
    { id: "locale", header: "语言", cell: (doc) => doc.locales.join(" · ") },
    {
      id: "versions",
      header: "适用版本",
      cell: (doc) => doc.applicableVersions.join(", "),
    },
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
      cell: (doc) => (
        <div className="flex justify-end gap-1">
          {doc.editorialState === "draft" && canEdit(doc) ? (
            <>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => onOpenDocument(doc)}
              >
                编辑
              </Button>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => onOpenDocument(doc)}
              >
                提交审核
              </Button>
            </>
          ) : (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => onOpenDocument(doc)}
            >
              打开
            </Button>
          )}
          {doc.editorialState === "in_review" && canReview(doc) && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => onOpenDocument(doc, true)}
            >
              立即审核
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <DataTable
      columns={columns}
      rows={documents}
      getRowKey={(doc) => doc.id}
      getRowProps={(doc) => ({
        "data-testid": `document-row-${doc.id}`,
        "data-state": selectedDocIds.has(doc.id) ? "selected" : undefined,
      })}
      ariaLabel="文档表格"
      minWidthClassName="min-w-[1100px]"
    />
  );
}
