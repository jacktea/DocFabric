import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import {
  clampSpaceTreeWidth,
  computeDraggedSpaceTreeWidth,
  computeSteppedSpaceTreeWidth,
  DEFAULT_SPACE_TREE_WIDTH,
  MAX_SPACE_TREE_WIDTH,
  MIN_SPACE_TREE_WIDTH,
  useLayoutPreferencesOptional,
} from "../layout/layoutPreferences.tsx";
import { StatusBadge } from "../patterns/index.ts";
import type { EditorialState, SpaceTreeNodeItem } from "../../types.ts";
import {
  buildSpaceTree,
  collectAncestorIds,
  computeDropMove,
  computeKeyboardMove,
  filterSpaceTree,
  computeSpaceTreeWindow,
  flattenVisibleSpaceTree,
  isLeafDocumentNode,
  nodeLabel,
  type DropPlacement,
} from "./spaceTreeModel.ts";
import { resolveTreeNodeIconName } from "./fileDocumentModel.ts";

const STATE_DOT_CLASS: Record<EditorialState, string> = {
  draft: "bg-warning",
  in_review: "bg-info",
  approved: "bg-success",
  archived: "bg-muted-foreground",
};

const STATE_TITLE: Record<EditorialState, string> = {
  draft: "草稿",
  in_review: "审核中",
  approved: "已批准",
  archived: "已归档",
};

export interface TreeConflictBanner {
  message: string;
  intentSummary: string;
}

interface SpaceTreePanelProps {
  nodes: SpaceTreeNodeItem[];
  selectedNodeId: string | null;
  activeLocale: string;
  canManageTree: boolean;
  canCreateDocument: boolean;
  canExportSubtree?: boolean;
  canImport?: boolean;
  importDisabledReason?: string | null;
  readOnlyHint?: string;
  treeConflict?: TreeConflictBanner | null;
  actionFeedback?: string | null;
  onClearFeedback?: () => void;
  onRefreshTree: () => void;
  onSelectNode: (node: SpaceTreeNodeItem) => void;
  onCreateDocument: (parentNodeId: string | null) => void;
  onCreateFolder: (parentNodeId: string | null) => void;
  onRenameFolder: (node: SpaceTreeNodeItem) => void;
  onRequestMoveModal: (node: SpaceTreeNodeItem) => void;
  onMoveNodeDirect: (
    node: SpaceTreeNodeItem,
    parentNodeId: string | null,
    position: number,
    intentSummary: string,
  ) => void;
  onDeleteFolder: (node: SpaceTreeNodeItem, hasChildren: boolean) => void;
  onDeleteDocument?: (node: SpaceTreeNodeItem) => void;
  onDuplicateDocument: (node: SpaceTreeNodeItem) => void;
  onOpenReview: (node: SpaceTreeNodeItem) => void;
  onCopyDocumentLink: (node: SpaceTreeNodeItem) => void;
  onExportSubtree?: (node: SpaceTreeNodeItem) => void;
  onImportAtNode?: (node: SpaceTreeNodeItem) => void;
  onUploadFiles?: (parentNodeId: string | null) => void;
  onCreateBoard?: (parentNodeId: string | null) => void;
  onOpenDocumentManager?: () => void;
  trashCount?: number;
  onOpenTrash?: () => void;
  /** 受控面板宽度（px）；缺省时从 LayoutPreferenceProvider 读取（默认 256px）。 */
  width?: number;
  /** 拖拽松手/双击复位/键盘调节后提交持久化宽度。 */
  onWidthChange?: (width: number) => void;
  /** 桌面端右缘是否启用无障碍拖拽分隔条。 */
  resizable?: boolean;
  /** 移动端抽屉内强制撑满容器宽度（w-full），不应用固定像素宽。 */
  fullWidth?: boolean;
  className?: string;
}

export const SpaceTreePanel: React.FC<SpaceTreePanelProps> = ({
  nodes,
  selectedNodeId,
  activeLocale,
  canManageTree,
  canCreateDocument,
  canExportSubtree = false,
  canImport = false,
  importDisabledReason = null,
  readOnlyHint,
  treeConflict,
  actionFeedback,
  onClearFeedback,
  onRefreshTree,
  onSelectNode,
  onCreateDocument,
  onCreateFolder,
  onRenameFolder,
  onRequestMoveModal,
  onMoveNodeDirect,
  onDeleteFolder,
  onDeleteDocument,
  onDuplicateDocument,
  onOpenReview,
  onCopyDocumentLink,
  onExportSubtree,
  onImportAtNode,
  onUploadFiles,
  onCreateBoard,
  onOpenDocumentManager,
  trashCount = 0,
  onOpenTrash,
  width,
  onWidthChange,
  resizable = false,
  fullWidth = false,
  className = "",
}) => {
  const layoutPrefs = useLayoutPreferencesOptional();
  const [uncontrolledWidth, setUncontrolledWidth] = useState(
    DEFAULT_SPACE_TREE_WIDTH,
  );
  const persistedWidth = clampSpaceTreeWidth(
    width ?? layoutPrefs?.spaceTreeWidth ?? uncontrolledWidth,
  );
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const effectiveWidth = dragWidth ?? persistedWidth;
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const commitWidth = useCallback(
    (nextWidth: number) => {
      const clamped = clampSpaceTreeWidth(nextWidth);
      if (onWidthChange) {
        onWidthChange(clamped);
      } else if (layoutPrefs) {
        layoutPrefs.setSpaceTreeWidth(clamped);
      } else {
        setUncontrolledWidth(clamped);
      }
    },
    [onWidthChange, layoutPrefs],
  );

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (fullWidth || !resizable) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    dragCleanupRef.current?.();

    const startX = e.clientX;
    const startWidth = effectiveWidth;
    let latestWidth = startWidth;

    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    setIsResizing(true);

    const onMove = (moveEvent: PointerEvent) => {
      const next = computeDraggedSpaceTreeWidth(
        startWidth,
        moveEvent.clientX - startX,
      );
      latestWidth = next;
      setDragWidth(next);
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onFinish);
      window.removeEventListener("pointercancel", onFinish);
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      dragCleanupRef.current = null;
    };

    const onFinish = () => {
      cleanup();
      setIsResizing(false);
      setDragWidth(null);
      commitWidth(latestWidth);
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onFinish);
    window.addEventListener("pointercancel", onFinish);
  };

  const handleResizeDoubleClick = () => {
    if (fullWidth || !resizable) return;
    commitWidth(DEFAULT_SPACE_TREE_WIDTH);
  };

  const handleResizeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (fullWidth || !resizable) return;
    const nextWidth = computeSteppedSpaceTreeWidth(effectiveWidth, e.key);
    if (nextWidth === null) return;
    e.preventDefault();
    commitWidth(nextWidth);
  };
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    for (const id of collectAncestorIds(nodes, selectedNodeId)) {
      initial.add(id);
    }
    return initial;
  });
  const [dragNodeId, setDragNodeId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{
    targetId: string;
    placement: DropPlacement;
    allowed: boolean;
  } | null>(null);
  const [localHint, setLocalHint] = useState<string | null>(null);

  // 当选中节点变更时，自动展开其全部祖先路径
  useEffect(() => {
    if (!selectedNodeId) return;
    const ancestors = collectAncestorIds(nodes, selectedNodeId);
    if (ancestors.length === 0) return;
    setExpandedIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of ancestors) {
        if (!next.has(id)) {
          next.add(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [nodes, selectedNodeId]);

  const { filteredNodes, autoExpandedIds } = useMemo(
    () => filterSpaceTree(nodes, searchQuery),
    [nodes, searchQuery],
  );

  const effectiveExpanded = useMemo(() => {
    if (!searchQuery.trim()) return expandedIds;
    return new Set([...expandedIds, ...autoExpandedIds]);
  }, [expandedIds, autoExpandedIds, searchQuery]);

  const branches = useMemo(
    () => buildSpaceTree(filteredNodes),
    [filteredNodes],
  );

  const rows = useMemo(
    () => flattenVisibleSpaceTree(branches, effectiveExpanded),
    [branches, effectiveExpanded],
  );
  // P8-T021: only the visible slice of a large tree is mounted. The row
  // rhythm is fixed (34px), so the scroll offset fully determines the window.
  const [treeViewport, setTreeViewport] = useState({
    scrollTop: 0,
    height: 480,
  });
  const treeWindow = computeSpaceTreeWindow(
    rows.length,
    treeViewport.scrollTop,
    treeViewport.height,
  );
  const visibleRows = rows.slice(treeWindow.start, treeWindow.end);

  const childCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of nodes) {
      if (n.parentNodeId) {
        map.set(n.parentNodeId, (map.get(n.parentNodeId) ?? 0) + 1);
      }
    }
    return map;
  }, [nodes]);

  const toggleExpand = (nodeId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  const handleKeyboardAction = (
    node: SpaceTreeNodeItem,
    action: "up" | "down" | "indent" | "outdent",
  ) => {
    const plan = computeKeyboardMove(nodes, node.nodeId, action);
    if (!plan.allowed) {
      setLocalHint(plan.reason ?? "当前无法执行该位置调整");
      return;
    }
    setLocalHint(null);
    const labelMap = {
      up: "上移",
      down: "下移",
      indent: "缩进为子级",
      outdent: "提升一级",
    };
    onMoveNodeDirect(
      node,
      plan.parentNodeId,
      plan.position,
      `将「${nodeLabel(node)}」${labelMap[action]}`,
    );
  };

  const resolveDragOverPlacement = (
    e: React.DragEvent<HTMLDivElement>,
    target: SpaceTreeNodeItem,
  ): { placement: DropPlacement; allowed: boolean } | null => {
    if (!dragNodeId || dragNodeId === target.nodeId) return null;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
    let preferred: DropPlacement =
      ratio < 0.25 ? "before" : ratio > 0.75 ? "after" : "inside";

    const dragNode = nodes.find((n) => n.nodeId === dragNodeId);
    // 严格约束：拖动任何节点经过 file/board 叶子节点主体时，或拖动 Folder 经过 Document 主体时，
    // 仅试探前后插入线，不提供“移入子级”高亮
    if (
      (isLeafDocumentNode(target) ||
        (dragNode?.kind === "folder" && target.kind === "document")) &&
      preferred === "inside"
    ) {
      preferred = ratio < 0.5 ? "before" : "after";
    }

    const plan = computeDropMove(nodes, dragNodeId, target.nodeId, preferred);
    return { placement: preferred, allowed: plan.allowed };
  };

  const handleDrop = (
    e: React.DragEvent<HTMLDivElement>,
    target: SpaceTreeNodeItem,
  ) => {
    e.preventDefault();
    if (!dragNodeId || !canManageTree) {
      setDragNodeId(null);
      setDropHint(null);
      return;
    }
    const dragNode = nodes.find((n) => n.nodeId === dragNodeId);
    const resolved = resolveDragOverPlacement(e, target);
    setDragNodeId(null);
    setDropHint(null);
    if (!dragNode || !resolved || !resolved.allowed) {
      if (isLeafDocumentNode(target)) {
        setLocalHint(
          target.documentKind === "board"
            ? "画板文档不能包含子节点"
            : "文件文档不能包含子节点",
        );
      } else if (dragNode?.kind === "folder" && target.kind === "document") {
        setLocalHint("文件夹不能放入文档之下");
      }
      return;
    }
    const plan = computeDropMove(
      nodes,
      dragNode.nodeId,
      target.nodeId,
      resolved.placement,
    );
    if (!plan.allowed) {
      setLocalHint(plan.reason ?? "无法移动到目标位置");
      return;
    }
    setLocalHint(null);
    const placementCopy =
      resolved.placement === "inside"
        ? `移入「${nodeLabel(target)}」之下`
        : resolved.placement === "before"
          ? `移动到「${nodeLabel(target)}」之前`
          : `移动到「${nodeLabel(target)}」之后`;
    onMoveNodeDirect(
      dragNode,
      plan.parentNodeId,
      plan.position,
      `将「${nodeLabel(dragNode)}」${placementCopy}`,
    );
  };

  return (
    <aside
      aria-label="空间目录树"
      data-testid="space-tree-panel"
      style={fullWidth ? undefined : { width: `${effectiveWidth}px` }}
      className={cn(
        "relative flex h-full shrink-0 flex-col border-r border-border bg-muted/25 select-none",
        fullWidth && "w-full",
        className,
      )}
    >
      {/* 顶部搜索与快捷创建 */}
      <div className="border-b border-border px-2.5 pt-2.5 pb-1">
        <TooltipProvider delayDuration={150}>
          <div className="relative">
            <ConsoleIcon
              name="search"
              size={14}
              className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              aria-label="搜索空间目录"
              placeholder="过滤目录…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-8 pl-8 pr-7 text-xs"
            />
            {searchQuery && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="清空目录过滤"
                onClick={() => setSearchQuery("")}
                className="absolute top-1/2 right-1 -translate-y-1/2"
              >
                <ConsoleIcon name="close" size={12} />
              </Button>
            )}
          </div>

          <div className="mt-1 flex items-center justify-between gap-1">
            <div className="flex items-center gap-0.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex shrink-0">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={!canCreateDocument}
                      aria-label="新建文档"
                      onClick={() => onCreateDocument(null)}
                      data-testid="tree-new-document"
                      className="size-7 text-muted-foreground hover:text-foreground"
                    >
                      <ConsoleIcon name="file_plus" size={15} />
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {!canCreateDocument
                    ? (readOnlyHint ?? "只读或已归档状态不可新建")
                    : "新建文档"}
                </TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex shrink-0">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={!canManageTree}
                      aria-label="新建文件夹"
                      onClick={() => onCreateFolder(null)}
                      data-testid="tree-new-folder"
                      className="size-7 text-muted-foreground hover:text-foreground"
                    >
                      <ConsoleIcon name="create_new_folder" size={15} />
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {!canManageTree
                    ? (readOnlyHint ?? "只读或已归档状态不可新建")
                    : "新建文件夹"}
                </TooltipContent>
              </Tooltip>

              {onUploadFiles && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex shrink-0">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={!canCreateDocument}
                        aria-label="上传文件"
                        onClick={() => onUploadFiles(null)}
                        data-testid="tree-upload-file"
                        className="size-7 text-muted-foreground hover:text-foreground"
                      >
                        <ConsoleIcon name="file_upload" size={15} />
                      </Button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {!canCreateDocument
                      ? (readOnlyHint ?? "只读或已归档状态不可上传")
                      : "上传文件"}
                  </TooltipContent>
                </Tooltip>
              )}

              {onCreateBoard && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex shrink-0">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={!canCreateDocument}
                        aria-label="新建画板"
                        onClick={() => onCreateBoard(null)}
                        data-testid="tree-create-board"
                        className="size-7 text-muted-foreground hover:text-foreground"
                      >
                        <ConsoleIcon name="drawing" size={15} />
                      </Button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {!canCreateDocument
                      ? (readOnlyHint ?? "只读或已归档状态不可新建画板")
                      : "新建画板"}
                  </TooltipContent>
                </Tooltip>
              )}

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="刷新目录树"
                    onClick={onRefreshTree}
                    className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
                  >
                    <ConsoleIcon name="refresh" size={15} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  刷新目录树（同步他人最新改动）
                </TooltipContent>
              </Tooltip>
            </div>

            {onOpenDocumentManager && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="批量管理"
                    data-testid="tree-bulk-manage-btn"
                    onClick={onOpenDocumentManager}
                    className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
                  >
                    <ConsoleIcon name="fact_check" size={15} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  批量管理（进入当前空间的文档管理与批量操作）
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        </TooltipProvider>
      </div>

      {/* 412 冲突恢复与提示 */}
      {treeConflict && (
        <Alert
          variant="destructive"
          role="alert"
          className="rounded-none border-x-0 border-t-0 py-2.5"
          data-testid="tree-conflict-alert"
        >
          <ConsoleIcon name="error" size={15} />
          <AlertDescription className="space-y-1.5 text-xs">
            <p className="font-medium">{treeConflict.message}</p>
            <p className="text-muted-foreground">
              已保留操作意图：{treeConflict.intentSummary}
            </p>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={onRefreshTree}
            >
              <ConsoleIcon name="refresh" size={12} />
              刷新最新目录树
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {(localHint || actionFeedback) && (
        <Alert
          role="status"
          className="rounded-none border-x-0 border-t-0 bg-accent/50 py-2"
        >
          <ConsoleIcon name="info" size={14} />
          <AlertDescription className="flex items-center justify-between gap-2 text-xs">
            <span>{localHint || actionFeedback}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="关闭提示"
              onClick={() => {
                setLocalHint(null);
                onClearFeedback?.();
              }}
            >
              <ConsoleIcon name="close" size={12} />
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* 树节点主体 */}
      <div
        className="flex-1 overflow-y-auto px-2 pt-1.5 pb-2"
        onScroll={(event) =>
          setTreeViewport({
            scrollTop: event.currentTarget.scrollTop,
            height: event.currentTarget.clientHeight || 480,
          })
        }
      >
        {rows.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-muted-foreground">
            {searchQuery.trim()
              ? "未找到匹配的文档或文件夹"
              : "当前空间暂无文档与文件夹"}
          </div>
        ) : (
          <ul
            role="tree"
            aria-label="空间内容目录树"
            data-total-rows={rows.length}
            data-virtual-start={treeWindow.start}
            data-virtual-count={visibleRows.length}
            className="space-y-0.5"
          >
            {treeWindow.paddingTop > 0 && (
              <li
                aria-hidden="true"
                style={{ height: `${treeWindow.paddingTop}px` }}
              />
            )}
            {visibleRows.map(({ node, depth, hasChildren }) => {
              const isSelected = selectedNodeId === node.nodeId;
              const isExpanded = effectiveExpanded.has(node.nodeId);
              const title = nodeLabel(node);
              const isFolder = node.kind === "folder";
              const isDropTarget = dropHint?.targetId === node.nodeId;
              const dropInside =
                isDropTarget &&
                dropHint.placement === "inside" &&
                dropHint.allowed;
              const dropBefore =
                isDropTarget &&
                dropHint.placement === "before" &&
                dropHint.allowed;
              const dropAfter =
                isDropTarget &&
                dropHint.placement === "after" &&
                dropHint.allowed;
              const hasAnyHistoryOrReview =
                node.kind === "document" &&
                (node.documentKind === "board"
                  ? node.board?.editorialState === "in_review" ||
                    node.board?.reviewVersion !== null ||
                    node.board?.approvedVersion !== null
                  : node.documentKind === "file"
                    ? node.file?.editorialState === "in_review" ||
                      node.file?.reviewVersion !== null ||
                      node.file?.approvedVersion !== null
                    : node.variants.some(
                        (v) =>
                          v.editorialState === "in_review" ||
                          v.reviewRevision !== null ||
                          v.approvedRevision !== null,
                      ));

              return (
                <li
                  key={node.nodeId}
                  role="treeitem"
                  aria-level={depth}
                  aria-selected={isSelected}
                  aria-expanded={hasChildren ? isExpanded : undefined}
                  data-testid={`tree-node-${node.nodeId}`}
                >
                  <div
                    draggable={canManageTree}
                    onDragStart={(e) => {
                      if (!canManageTree) {
                        e.preventDefault();
                        return;
                      }
                      setDragNodeId(node.nodeId);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", node.nodeId);
                    }}
                    onDragEnd={() => {
                      setDragNodeId(null);
                      setDropHint(null);
                    }}
                    onDragOver={(e) => {
                      if (!canManageTree || !dragNodeId) return;
                      e.preventDefault();
                      const resolved = resolveDragOverPlacement(e, node);
                      if (resolved) {
                        e.dataTransfer.dropEffect = resolved.allowed
                          ? "move"
                          : "none";
                        setDropHint({
                          targetId: node.nodeId,
                          placement: resolved.placement,
                          allowed: resolved.allowed,
                        });
                      }
                    }}
                    onDragLeave={() => {
                      if (dropHint?.targetId === node.nodeId) {
                        setDropHint(null);
                      }
                    }}
                    onDrop={(e) => handleDrop(e, node)}
                    style={{ paddingLeft: `${(depth - 1) * 14 + 4}px` }}
                    className={cn(
                      "group relative flex min-h-8 items-center gap-1 rounded-md pr-1 text-[13px] transition-colors",
                      isSelected
                        ? "bg-accent text-accent-foreground font-medium before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-primary"
                        : "text-foreground/90 hover:bg-secondary/80",
                      dropInside && "ring-2 ring-primary bg-primary/10",
                      dropBefore && "border-t-2 border-primary",
                      dropAfter && "border-b-2 border-primary",
                    )}
                  >
                    {/* 展开/收起按钮 */}
                    {hasChildren ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={
                          isExpanded ? `收起 ${title}` : `展开 ${title}`
                        }
                        className="size-5 shrink-0 text-muted-foreground"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleExpand(node.nodeId);
                        }}
                      >
                        <ConsoleIcon
                          name={isExpanded ? "expand_more" : "chevron_right"}
                          size={13}
                        />
                      </Button>
                    ) : (
                      <span
                        className="inline-block w-5 shrink-0"
                        aria-hidden="true"
                      />
                    )}

                    {/* 主选择区 */}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-current={isSelected ? "page" : undefined}
                      onClick={() => onSelectNode(node)}
                      className={cn(
                        "h-auto min-h-7 min-w-0 flex-1 justify-start gap-1.5 px-1 py-1 text-left font-normal hover:bg-transparent",
                        isSelected && "font-semibold text-accent-foreground",
                      )}
                    >
                      <ConsoleIcon
                        name={resolveTreeNodeIconName(node, isExpanded)}
                        size={15}
                        className={cn(
                          "shrink-0",
                          isFolder
                            ? "text-primary"
                            : node.documentKind === "board"
                              ? "text-info"
                              : node.documentKind === "file"
                                ? "text-foreground/75"
                                : "text-muted-foreground",
                        )}
                      />
                      <span
                        className={cn(
                          "truncate",
                          node.missingRequestedLocale &&
                            "text-muted-foreground",
                        )}
                        title={title}
                      >
                        {title}
                      </span>
                      {node.missingRequestedLocale && (
                        <StatusBadge
                          tone="neutral"
                          variant="outline"
                          className="ml-1 shrink-0 px-1 py-0 text-[10px]"
                          title={`暂无 ${activeLocale} 译文`}
                        >
                          未译
                        </StatusBadge>
                      )}
                      {!isFolder &&
                        node.editorialState &&
                        (() => {
                          const activeVar =
                            node.variants.find(
                              (v) => v.locale === activeLocale,
                            ) ?? node.variants[0];
                          const hasPendingDraft =
                            node.editorialState === "approved" &&
                            (node.documentKind === "board"
                              ? node.board?.hasUnapprovedChanges === true
                              : node.documentKind === "file"
                                ? node.file?.approvedVersion !== null &&
                                  node.file?.approvedVersion !== undefined &&
                                  node.file.currentVersion !==
                                    node.file.approvedVersion
                                : activeVar?.hasUnapprovedChanges === true);
                          const dotClass = hasPendingDraft
                            ? "bg-warning ring-2 ring-success/40"
                            : STATE_DOT_CLASS[node.editorialState];
                          const dotTitle = hasPendingDraft
                            ? "已批准 · 草稿有未提审修改"
                            : STATE_TITLE[node.editorialState];
                          return (
                            <span
                              className={cn(
                                "ml-auto size-1.5 shrink-0 rounded-full",
                                dotClass,
                              )}
                              title={dotTitle}
                              aria-label={dotTitle}
                            />
                          );
                        })()}
                    </Button>

                    {/* 节点操作菜单 */}
                    <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            className="size-6 text-muted-foreground hover:text-foreground"
                            aria-label={`${title} 更多操作`}
                            data-testid={`tree-menu-${node.nodeId}`}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <ConsoleIcon name="more_horiz" size={14} />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-48">
                          {isFolder ? (
                            <>
                              {canCreateDocument && (
                                <DropdownMenuItem
                                  onSelect={() => onCreateDocument(node.nodeId)}
                                >
                                  <ConsoleIcon name="add" size={14} />
                                  新建子文档
                                </DropdownMenuItem>
                              )}
                              {canCreateDocument && onUploadFiles && (
                                <DropdownMenuItem
                                  data-testid={`tree-upload-node-${node.nodeId}`}
                                  onSelect={() => onUploadFiles(node.nodeId)}
                                >
                                  <ConsoleIcon name="file_upload" size={14} />
                                  上传文件到此目录
                                </DropdownMenuItem>
                              )}
                              {canCreateDocument && onCreateBoard && (
                                <DropdownMenuItem
                                  data-testid={`tree-create-board-${node.nodeId}`}
                                  onSelect={() => onCreateBoard(node.nodeId)}
                                >
                                  <ConsoleIcon name="drawing" size={14} />
                                  新建画板到此目录
                                </DropdownMenuItem>
                              )}
                              {canImport && onImportAtNode && (
                                <DropdownMenuItem
                                  disabled={Boolean(importDisabledReason)}
                                  title={importDisabledReason ?? undefined}
                                  data-testid={`tree-import-node-${node.nodeId}`}
                                  onSelect={() => onImportAtNode(node)}
                                >
                                  <ConsoleIcon name="file_upload" size={14} />
                                  导入到此节点下
                                </DropdownMenuItem>
                              )}
                              {canExportSubtree && onExportSubtree && (
                                <DropdownMenuItem
                                  data-testid={`tree-export-subtree-${node.nodeId}`}
                                  onSelect={() => onExportSubtree(node)}
                                >
                                  <ConsoleIcon name="download" size={14} />
                                  导出子树
                                </DropdownMenuItem>
                              )}
                              {canManageTree && (
                                <>
                                  <DropdownMenuItem
                                    onSelect={() => onCreateFolder(node.nodeId)}
                                  >
                                    <ConsoleIcon
                                      name="create_new_folder"
                                      size={14}
                                    />
                                    新建子文件夹
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onSelect={() => onRenameFolder(node)}
                                  >
                                    <ConsoleIcon name="edit" size={14} />
                                    编辑名称 / 多语言 / Slug
                                  </DropdownMenuItem>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem
                                    onSelect={() =>
                                      handleKeyboardAction(node, "up")
                                    }
                                  >
                                    <ConsoleIcon
                                      name="arrow_upward"
                                      size={14}
                                    />
                                    上移
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onSelect={() =>
                                      handleKeyboardAction(node, "down")
                                    }
                                  >
                                    <ConsoleIcon
                                      name="arrow_downward"
                                      size={14}
                                    />
                                    下移
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onSelect={() =>
                                      handleKeyboardAction(node, "indent")
                                    }
                                  >
                                    <ConsoleIcon
                                      name="arrow_forward"
                                      size={14}
                                    />
                                    缩进为子级
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onSelect={() =>
                                      handleKeyboardAction(node, "outdent")
                                    }
                                  >
                                    <ConsoleIcon name="arrow_back" size={14} />
                                    提升一级
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onSelect={() => onRequestMoveModal(node)}
                                  >
                                    <ConsoleIcon
                                      name="drive_file_move"
                                      size={14}
                                    />
                                    移动到…
                                  </DropdownMenuItem>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem
                                    className="text-destructive focus:text-destructive"
                                    onSelect={() =>
                                      onDeleteFolder(
                                        node,
                                        (childCountMap.get(node.nodeId) ?? 0) >
                                          0,
                                      )
                                    }
                                  >
                                    <ConsoleIcon name="delete" size={14} />
                                    删除空文件夹
                                  </DropdownMenuItem>
                                </>
                              )}
                            </>
                          ) : (
                            <>
                              {canCreateDocument &&
                                !isLeafDocumentNode(node) && (
                                  <DropdownMenuItem
                                    onSelect={() =>
                                      onCreateDocument(node.nodeId)
                                    }
                                  >
                                    <ConsoleIcon name="add" size={14} />
                                    新建子文档
                                  </DropdownMenuItem>
                                )}
                              {canCreateDocument &&
                                !isLeafDocumentNode(node) &&
                                onUploadFiles && (
                                  <DropdownMenuItem
                                    data-testid={`tree-upload-node-${node.nodeId}`}
                                    onSelect={() => onUploadFiles(node.nodeId)}
                                  >
                                    <ConsoleIcon name="file_upload" size={14} />
                                    上传文件到此节点下
                                  </DropdownMenuItem>
                                )}
                              {canCreateDocument &&
                                !isLeafDocumentNode(node) &&
                                onCreateBoard && (
                                  <DropdownMenuItem
                                    data-testid={`tree-create-board-${node.nodeId}`}
                                    onSelect={() => onCreateBoard(node.nodeId)}
                                  >
                                    <ConsoleIcon name="drawing" size={14} />
                                    新建画板到此节点下
                                  </DropdownMenuItem>
                                )}
                              {canImport &&
                                !isLeafDocumentNode(node) &&
                                onImportAtNode && (
                                  <DropdownMenuItem
                                    disabled={Boolean(importDisabledReason)}
                                    title={importDisabledReason ?? undefined}
                                    data-testid={`tree-import-node-${node.nodeId}`}
                                    onSelect={() => onImportAtNode(node)}
                                  >
                                    <ConsoleIcon name="file_upload" size={14} />
                                    导入到此节点下
                                  </DropdownMenuItem>
                                )}
                              {canCreateDocument &&
                                !isLeafDocumentNode(node) && (
                                  <DropdownMenuItem
                                    onSelect={() => onDuplicateDocument(node)}
                                  >
                                    <ConsoleIcon
                                      name="content_copy"
                                      size={14}
                                    />
                                    复制文档
                                  </DropdownMenuItem>
                                )}
                              {hasAnyHistoryOrReview && (
                                <DropdownMenuItem
                                  onSelect={() => onOpenReview(node)}
                                >
                                  <ConsoleIcon name="fact_check" size={14} />
                                  在审校视图打开
                                </DropdownMenuItem>
                              )}
                              <DropdownMenuItem
                                onSelect={() => onCopyDocumentLink(node)}
                              >
                                <ConsoleIcon name="link" size={14} />
                                复制文档链接
                              </DropdownMenuItem>
                              {hasChildren &&
                                canExportSubtree &&
                                onExportSubtree && (
                                  <DropdownMenuItem
                                    data-testid={`tree-export-subtree-${node.nodeId}`}
                                    onSelect={() => onExportSubtree(node)}
                                  >
                                    <ConsoleIcon name="download" size={14} />
                                    导出子树
                                  </DropdownMenuItem>
                                )}
                              {canManageTree && (
                                <>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem
                                    onSelect={() =>
                                      handleKeyboardAction(node, "up")
                                    }
                                  >
                                    <ConsoleIcon
                                      name="arrow_upward"
                                      size={14}
                                    />
                                    上移
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onSelect={() =>
                                      handleKeyboardAction(node, "down")
                                    }
                                  >
                                    <ConsoleIcon
                                      name="arrow_downward"
                                      size={14}
                                    />
                                    下移
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onSelect={() =>
                                      handleKeyboardAction(node, "indent")
                                    }
                                  >
                                    <ConsoleIcon
                                      name="arrow_forward"
                                      size={14}
                                    />
                                    缩进为子级
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onSelect={() =>
                                      handleKeyboardAction(node, "outdent")
                                    }
                                  >
                                    <ConsoleIcon name="arrow_back" size={14} />
                                    提升一级
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onSelect={() => onRequestMoveModal(node)}
                                  >
                                    <ConsoleIcon
                                      name="drive_file_move"
                                      size={14}
                                    />
                                    移动到…
                                  </DropdownMenuItem>
                                  {onDeleteDocument && (
                                    <>
                                      <DropdownMenuSeparator />
                                      <DropdownMenuItem
                                        variant="destructive"
                                        data-testid={`tree-delete-doc-${node.nodeId}`}
                                        onSelect={() => onDeleteDocument(node)}
                                      >
                                        <ConsoleIcon name="delete" size={14} />
                                        删除文档
                                      </DropdownMenuItem>
                                    </>
                                  )}
                                </>
                              )}
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                </li>
              );
            })}
            {treeWindow.paddingBottom > 0 && (
              <li
                aria-hidden="true"
                style={{ height: `${treeWindow.paddingBottom}px` }}
              />
            )}
          </ul>
        )}
      </div>

      {onOpenTrash && (
        <div className="shrink-0 border-t border-border p-2">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onOpenTrash}
            data-testid="tree-open-trash-btn"
            className="w-full justify-between text-muted-foreground hover:text-foreground"
          >
            <span className="inline-flex items-center gap-1.5">
              <ConsoleIcon name="delete" size={14} />
              <span>回收站</span>
            </span>
            {trashCount > 0 && (
              <StatusBadge tone="neutral" className="px-1.5 py-0 text-[10px]">
                {trashCount}
              </StatusBadge>
            )}
          </Button>
        </div>
      )}

      {!fullWidth && resizable && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整空间目录树宽度"
          aria-valuemin={MIN_SPACE_TREE_WIDTH}
          aria-valuemax={MAX_SPACE_TREE_WIDTH}
          aria-valuenow={effectiveWidth}
          tabIndex={0}
          title="拖拽调整目录树宽度，双击恢复默认 256px，或按左右方向键微调"
          data-testid="space-tree-resize-handle"
          data-resizing={isResizing ? "true" : "false"}
          onPointerDown={handleResizePointerDown}
          onDoubleClick={handleResizeDoubleClick}
          onKeyDown={handleResizeKeyDown}
          className="group absolute inset-y-0 -right-1.5 z-10 flex w-3 cursor-col-resize touch-none items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span
            aria-hidden="true"
            className={cn(
              "h-full w-1 transition-colors",
              isResizing
                ? "bg-primary/60"
                : "bg-transparent group-hover:bg-primary/40 group-focus-visible:bg-primary/60",
            )}
          />
        </div>
      )}
    </aside>
  );
};
