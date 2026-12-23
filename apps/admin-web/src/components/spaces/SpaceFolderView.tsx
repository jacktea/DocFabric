import React, { useCallback, useMemo } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  ConsoleIcon,
} from "@docfabric/ui";
import {
  DataTable,
  StatusBadge,
  TableRowActions,
  type DataTableColumn,
  type StatusTone,
} from "../patterns/index.ts";
import type {
  EditorialState,
  SpaceItem,
  SpaceTreeNodeItem,
} from "../../types.ts";
import { buildAncestorBreadcrumbs, nodeLabel } from "./spaceTreeModel.ts";
import {
  resolveNodeKindLabel,
  resolveTreeNodeIconName,
} from "./fileDocumentModel.ts";

const EDITORIAL_META: Record<
  EditorialState,
  { label: string; tone: StatusTone }
> = {
  draft: { label: "草稿", tone: "warning" },
  in_review: { label: "审核中", tone: "info" },
  approved: { label: "已批准", tone: "success" },
  archived: { label: "已归档", tone: "neutral" },
};

interface SpaceFolderViewProps {
  space: SpaceItem;
  folder: SpaceTreeNodeItem;
  allNodes: SpaceTreeNodeItem[];
  activeLocale?: string;
  availableLocales?: string[];
  canManageTree: boolean;
  leftToolbarSlot?: React.ReactNode;
  onSelectNode: (node: SpaceTreeNodeItem) => void;
  onSelectRoot: () => void;
  onCreateDocumentInFolder: (folderId: string) => void;
  onCreateSubfolder: (folderId: string) => void;
  onUploadFilesToFolder?: (folderId: string) => void;
  onCreateBoardInFolder?: (folderId: string) => void;
  onRenameFolder: (folder: SpaceTreeNodeItem) => void;
  onMoveFolder: (folder: SpaceTreeNodeItem) => void;
  onDeleteFolder: (folder: SpaceTreeNodeItem) => void;
  onOpenFolderBulkManage?: (folderId: string) => void;
}

export const SpaceFolderView: React.FC<SpaceFolderViewProps> = ({
  space,
  folder,
  allNodes,
  activeLocale,
  availableLocales = [],
  canManageTree,
  leftToolbarSlot,
  onSelectNode,
  onSelectRoot,
  onCreateDocumentInFolder,
  onCreateSubfolder,
  onUploadFilesToFolder,
  onCreateBoardInFolder,
  onRenameFolder,
  onMoveFolder,
  onDeleteFolder,
  onOpenFolderBulkManage,
}) => {
  const breadcrumbs = useMemo(
    () => buildAncestorBreadcrumbs(allNodes, folder.nodeId),
    [allNodes, folder.nodeId],
  );

  const children = useMemo(
    () =>
      allNodes
        .filter((n) => n.parentNodeId === folder.nodeId)
        .sort(
          (a, b) => a.position - b.position || a.nodeId.localeCompare(b.nodeId),
        ),
    [allNodes, folder.nodeId],
  );

  const nodeById = useMemo(
    () => new Map(allNodes.map((n) => [n.nodeId, n])),
    [allNodes],
  );

  const columns = useMemo<DataTableColumn<SpaceTreeNodeItem>[]>(
    () => [
      {
        id: "title",
        header: "名称 / 标题",
        cell: (item) => (
          <div className="flex min-w-52 items-center gap-2">
            <ConsoleIcon
              name={resolveTreeNodeIconName(item, false)}
              size={16}
              className="shrink-0 text-muted-foreground"
            />
            <Button
              type="button"
              variant="link"
              className="h-auto justify-start px-0 py-0.5 text-left font-medium"
              onClick={() => onSelectNode(item)}
            >
              {nodeLabel(item)}
            </Button>
            {item.missingRequestedLocale && (
              <StatusBadge tone="neutral">未译</StatusBadge>
            )}
          </div>
        ),
      },
      {
        id: "kind",
        header: "类型",
        cell: (item) => (
          <StatusBadge tone="neutral" variant="outline">
            {resolveNodeKindLabel(item)}
          </StatusBadge>
        ),
      },
      {
        id: "locales",
        header: "语言覆盖",
        cell: (item) => {
          if (item.kind === "folder") {
            const folderLocales = Array.from(
              new Set(
                [space.defaultLocale, ...Object.keys(item.labels ?? {})].filter(
                  (l): l is string => Boolean(l),
                ),
              ),
            );
            return (
              <span className="text-xs text-muted-foreground">
                {folderLocales.join(" · ") || "—"}
              </span>
            );
          }
          return (
            <span className="text-xs text-muted-foreground">
              {item.variants.map((v) => v.locale).join(" · ") || "—"}
            </span>
          );
        },
      },
      {
        id: "state",
        header: "编校状态",
        cell: (item) => {
          if (item.kind === "folder") {
            return (
              <span className="text-xs text-muted-foreground">纯容器</span>
            );
          }
          const state = item.editorialState ?? "draft";
          const meta = EDITORIAL_META[state] ?? EDITORIAL_META.draft;
          return (
            <StatusBadge tone={meta.tone} dot>
              {meta.label}
            </StatusBadge>
          );
        },
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (item) => (
          <TableRowActions
            inlineActions={[
              {
                id: "open",
                label: item.kind === "folder" ? "进入目录" : "打开编辑",
                onClick: () => onSelectNode(item),
              },
            ]}
          />
        ),
      },
    ],
    [onSelectNode, space.defaultLocale],
  );

  const folderDisplayName = nodeLabel(folder);
  const labelEntries = useMemo(
    () =>
      Object.entries(folder.labels ?? {}).sort(([a], [b]) =>
        a.localeCompare(b),
      ),
    [folder.labels],
  );
  const missingSpaceLocales = useMemo(() => {
    const existing = new Set(
      [space.defaultLocale, ...Object.keys(folder.labels ?? {})]
        .filter((l): l is string => Boolean(l))
        .map((l) => l.toLowerCase()),
    );
    return availableLocales.filter((loc) => !existing.has(loc.toLowerCase()));
  }, [availableLocales, folder.labels, space.defaultLocale]);

  const getRowKey = useCallback((item: SpaceTreeNodeItem) => item.nodeId, []);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      data-testid="space-folder-view"
    >
      {leftToolbarSlot && (
        <div className="editor-actionbar">
          {leftToolbarSlot}
          <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
          <span className="text-xs text-muted-foreground">文件夹目录</span>
        </div>
      )}
      <div className="flex-1 overflow-y-auto p-6 lg:p-8">
        <div className="mx-auto max-w-5xl space-y-6">
          {/* 路径面包屑 */}
          <nav
            aria-label="文件夹路径"
            className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
          >
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-auto px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground"
              onClick={onSelectRoot}
            >
              {space.name}
            </Button>
            {breadcrumbs.map((crumb) => {
              const target = nodeById.get(crumb.nodeId);
              return (
                <React.Fragment key={crumb.nodeId}>
                  <span aria-hidden="true">/</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-auto px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => target && onSelectNode(target)}
                  >
                    {crumb.title}
                  </Button>
                </React.Fragment>
              );
            })}
            <span aria-hidden="true">/</span>
            <span className="font-medium text-foreground">
              {folderDisplayName}
            </span>
          </nav>

          {/* 文件夹头部卡片 */}
          <Card className="p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
                    <ConsoleIcon name="folder_open" size={20} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-xl font-bold tracking-tight text-foreground">
                        {folderDisplayName}
                      </h2>
                      <StatusBadge tone="neutral" variant="outline">
                        文件夹容器
                      </StatusBadge>
                      {folder.missingRequestedLocale && activeLocale && (
                        <StatusBadge
                          tone="warning"
                          variant="outline"
                          title={`暂无 ${activeLocale} 译文，当前回退显示默认名称`}
                        >
                          {activeLocale} 未译
                        </StatusBadge>
                      )}
                      {folder.slug && (
                        <StatusBadge
                          tone="neutral"
                          className="font-mono text-xs"
                        >
                          /{folder.slug}
                        </StatusBadge>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      纯结构分组容器，不包含正文与独立 ACL；直接子项{" "}
                      {children.length} 个。
                    </p>
                  </div>
                </div>
                <div
                  className="flex flex-wrap items-center gap-1.5 pt-1 text-xs"
                  data-testid="folder-localized-labels"
                >
                  <StatusBadge tone="neutral" variant="outline">
                    默认 ({space.defaultLocale}): {folder.name ?? folder.nodeId}
                  </StatusBadge>
                  {labelEntries.map(([loc, val]) => (
                    <StatusBadge key={loc} tone="info" variant="outline">
                      {loc}: {val}
                    </StatusBadge>
                  ))}
                  {missingSpaceLocales.map((loc) => (
                    <StatusBadge
                      key={loc}
                      tone="neutral"
                      className="text-muted-foreground"
                    >
                      {loc}: 未译
                    </StatusBadge>
                  ))}
                </div>
              </div>

              {(canManageTree || onOpenFolderBulkManage) && (
                <div className="flex flex-wrap items-center gap-2">
                  {onOpenFolderBulkManage && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="folder-bulk-manage-btn"
                      onClick={() => onOpenFolderBulkManage(folder.nodeId)}
                    >
                      <ConsoleIcon name="fact_check" size={14} />
                      批量管理此目录
                    </Button>
                  )}
                  {canManageTree && (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => onCreateDocumentInFolder(folder.nodeId)}
                      >
                        <ConsoleIcon name="add" size={14} />
                        在此新建文档
                      </Button>
                      {onUploadFilesToFolder && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-testid="folder-upload-file-btn"
                          onClick={() => onUploadFilesToFolder(folder.nodeId)}
                        >
                          <ConsoleIcon name="file_upload" size={14} />
                          上传文件
                        </Button>
                      )}
                      {onCreateBoardInFolder && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-testid="folder-create-board-btn"
                          onClick={() => onCreateBoardInFolder(folder.nodeId)}
                        >
                          <ConsoleIcon name="drawing" size={14} />
                          新建画板
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onCreateSubfolder(folder.nodeId)}
                      >
                        <ConsoleIcon name="create_new_folder" size={14} />
                        新建子文件夹
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onRenameFolder(folder)}
                      >
                        <ConsoleIcon name="edit" size={14} />
                        编辑名称 / 多语言 / Slug
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onMoveFolder(folder)}
                      >
                        <ConsoleIcon name="drive_file_move" size={14} />
                        移动
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="text-destructive hover:text-destructive"
                        onClick={() => onDeleteFolder(folder)}
                      >
                        <ConsoleIcon name="delete" size={14} />
                        删除空文件夹
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>
          </Card>

          {!canManageTree && (
            <Alert>
              <ConsoleIcon name="lock" size={16} />
              <AlertDescription>
                当前空间为只读或已归档状态，文件夹结构已冻结。
              </AlertDescription>
            </Alert>
          )}

          {/* 直接子项清单 */}
          <section aria-label="文件夹直接子项" className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-foreground">
                直接子项（{children.length}）
              </h3>
            </div>
            {children.length === 0 ? (
              <Card className="border-dashed p-10 text-center">
                <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <ConsoleIcon name="folder_open" size={20} />
                </div>
                <p className="text-sm font-medium text-foreground">
                  该文件夹暂为空
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  可在下方新建子文档或子文件夹；若确认不再使用且未被发布站点引用，可点击右上角「删除空文件夹」。
                </p>
                {canManageTree && (
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => onCreateDocumentInFolder(folder.nodeId)}
                    >
                      <ConsoleIcon name="add" size={14} />
                      在此新建文档
                    </Button>
                    {onUploadFilesToFolder && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onUploadFilesToFolder(folder.nodeId)}
                      >
                        <ConsoleIcon name="file_upload" size={14} />
                        上传文件
                      </Button>
                    )}
                    {onCreateBoardInFolder && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onCreateBoardInFolder(folder.nodeId)}
                      >
                        <ConsoleIcon name="drawing" size={14} />
                        新建画板
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => onCreateSubfolder(folder.nodeId)}
                    >
                      <ConsoleIcon name="create_new_folder" size={14} />
                      新建子文件夹
                    </Button>
                  </div>
                )}
              </Card>
            ) : (
              <Card className="overflow-hidden">
                <DataTable
                  columns={columns}
                  rows={children}
                  getRowKey={getRowKey}
                  ariaLabel="文件夹子项列表"
                />
              </Card>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
