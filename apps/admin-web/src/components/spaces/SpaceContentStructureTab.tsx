import {
  contentSlugHint,
  contentSlugPattern,
  maxContentSlugLength,
} from "../../services/contentSlug.ts";
import {
  Card,
  Dialog,
  DialogContent,
  DialogTitle,
  ConsoleIcon as Icon,
  Input,
  Button,
  Label,
} from "@docfabric/ui";
import React, { useState, useMemo, useRef } from "react";
import type { SpaceItem, CollectionItem, DocumentItem } from "../../types.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import { AddDocumentMembershipModal } from "./AddDocumentMembershipModal.tsx";
import { buildEditorHash, editorEntryState } from "./structureActions.ts";

interface SpaceContentStructureTabProps {
  space: SpaceItem;
  projectArchived?: boolean;
  collections: CollectionItem[];
  documents: DocumentItem[];
  onCreateDocument?: () => void;
  onCreateCollection: (
    name: string,
    parentId: string | null,
    slug: string | undefined,
    requestKey: string,
  ) => Promise<void>;
  readCollection: (id: string) => Promise<CollectionItem>;
  onUpdateCollectionSlug?: (
    collection: CollectionItem,
    slug: string,
  ) => Promise<CollectionItem>;
  onUpdateMembership: (
    documentId: string,
    membership: { collectionIds: string[]; primaryCollectionId: string | null },
  ) => Promise<void>;
  onArchiveDocument: (documentId: string) => Promise<void>;
  /** false: document archival is per-Locale in the document editor, not here. */
  contractMode?: boolean;
}

export const SpaceContentStructureTab: React.FC<
  SpaceContentStructureTabProps
> = ({
  space,
  projectArchived = false,
  collections,
  documents,
  onCreateDocument,
  onCreateCollection,
  readCollection,
  onUpdateCollectionSlug,
  onUpdateMembership,
  onArchiveDocument,
  contractMode = false,
}) => {
  const isArchived = projectArchived || space.lifecycle === "archived";

  const [search, setSearch] = useState("");
  const [expandedColIds, setExpandedColIds] = useState<Set<string>>(
    new Set(collections.map((c) => c.id)),
  );
  const [selectedNode, setSelectedNode] = useState<{
    type: "collection" | "document" | "space";
    id: string;
  }>({ type: "space", id: space.id });
  const [activeMembership, setActiveMembership] = useState<string | null>(null);

  // 模态弹窗状态
  const [addMembershipModalOpen, setAddMembershipModalOpen] = useState(false);
  const [targetCollectionForAdd, setTargetCollectionForAdd] =
    useState<CollectionItem | null>(null);
  const collectionFocus = useDialogFocus();
  const [newColModalOpen, setNewColModalOpen] = useState(false);
  const [newColParentId, setNewColParentId] = useState<string | null>(null);
  const [newColName, setNewColName] = useState("");
  const [newColSlug, setNewColSlug] = useState("");
  const collectionRequest = useRef<{ body: string; key: string }>(null);
  const [submittingCol, setSubmittingCol] = useState(false);
  const [collectionError, setCollectionError] = useState<string | null>(null);

  // 展开/收起全部
  const toggleExpandAll = () => {
    if (expandedColIds.size > 0) {
      setExpandedColIds(new Set());
    } else {
      setExpandedColIds(new Set(collections.map((c) => c.id)));
    }
  };

  const toggleExpand = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const next = new Set(expandedColIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExpandedColIds(next);
  };

  // 树形结构组织：根级集合与子集合
  const rootCollections = useMemo(
    () =>
      collections
        .filter((c) => c.parentId === null)
        .sort((a, b) => (a.position ?? 1) - (b.position ?? 1)),
    [collections],
  );

  const getSubCollections = (parentId: string) =>
    collections
      .filter((c) => c.parentId === parentId)
      .sort((a, b) => (a.position ?? 1) - (b.position ?? 1));

  // 获取某集合下的文档列表
  const getDocsInCollection = (colId: string) =>
    documents.filter((d) => d.collections.some((c) => c.id === colId));

  // 根级直接文档（不属于任何集合）
  const rootDocs = useMemo(
    () => documents.filter((d) => d.collections.length === 0),
    [documents],
  );

  // 当前选中实体
  const selectedDoc = useMemo(
    () =>
      selectedNode.type === "document"
        ? documents.find((d) => d.id === selectedNode.id)
        : null,
    [selectedNode, documents],
  );

  const selectedCol = useMemo(
    () =>
      selectedNode.type === "collection"
        ? collections.find((c) => c.id === selectedNode.id)
        : null,
    [selectedNode, collections],
  );

  // P2-T018 快捷操作口径：fixture（非 contract）模式才追加 demo=editor，
  // 真实模式导航不得被污染；归档 Space/文档把"进入编辑器"降级为只读提示。
  const selectedDocEntry = selectedDoc
    ? editorEntryState(space, selectedDoc)
    : null;
  const navigateToEditor = (doc: DocumentItem, preview = false) => {
    window.location.hash = buildEditorHash({
      projectId: space.projectId,
      documentId: doc.id,
      locale: doc.locales[0] ?? "zh-CN",
      context: activeMembership,
      demo: !contractMode,
      preview,
    });
  };

  // 处理新建集合提交
  const handleCreateCollectionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newColName.trim() || submittingCol || isArchived) return;
    setCollectionError(null);
    try {
      setSubmittingCol(true);
      const name = newColName.trim();
      const slug = newColSlug || undefined;
      const body = JSON.stringify([name, newColParentId, slug]);
      if (collectionRequest.current?.body !== body)
        collectionRequest.current = { body, key: crypto.randomUUID() };
      await onCreateCollection(
        name,
        newColParentId,
        slug,
        collectionRequest.current.key,
      );
      collectionRequest.current = null;
      setNewColModalOpen(false);
      setNewColName("");
      setNewColSlug("");
    } catch (cause) {
      setCollectionError(
        cause instanceof Error ? cause.message : "创建集合失败。",
      );
    } finally {
      setSubmittingCol(false);
    }
  };

  // 设为主集合
  const handleSetPrimary = async (colId: string) => {
    if (!selectedDoc) return;
    const collectionIds = selectedDoc.collections.map((c) => c.id);
    await onUpdateMembership(selectedDoc.id, {
      collectionIds,
      primaryCollectionId: colId,
    });
  };

  // 从集合移除 membership
  const handleRemoveMembership = async (colId: string) => {
    if (!selectedDoc) return;
    const remainingIds = selectedDoc.collections
      .filter((c) => c.id !== colId)
      .map((c) => c.id);
    const newPrimary = selectedDoc.collections.find((c) => c.id === colId)
      ?.isPrimary
      ? (remainingIds[0] ?? null)
      : (selectedDoc.collections.find((c) => c.isPrimary)?.id ?? null);

    await onUpdateMembership(selectedDoc.id, {
      collectionIds: remainingIds,
      primaryCollectionId: newPrimary,
    });
  };

  // 添加 membership 成功
  const handleAddMembership = async (docId: string, asPrimary: boolean) => {
    if (!targetCollectionForAdd) return;
    const doc = documents.find((d) => d.id === docId);
    if (!doc) return;

    const currentIds = doc.collections.map((c) => c.id);
    if (!currentIds.includes(targetCollectionForAdd.id)) {
      currentIds.push(targetCollectionForAdd.id);
    }

    const primaryCollectionId = asPrimary
      ? targetCollectionForAdd.id
      : (doc.collections.find((c) => c.isPrimary)?.id ?? null);

    await onUpdateMembership(docId, {
      collectionIds: currentIds,
      primaryCollectionId,
    });
  };

  return (
    <div className="space-y-5">
      {/* 顶部工具栏与结构语义提示卡片 */}
      <Card className="gap-0 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {/* 搜索过滤 */}
            <div className="relative w-60 max-w-full">
              <span className="absolute inset-y-0 left-0 pl-2.5 flex items-center pointer-events-none text-muted-foreground">
                <Icon name="search" size={14} />
              </span>
              <Input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="在结构树中搜索..."
                className="w-full pl-8"
              />
            </div>

            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={toggleExpandAll}
            >
              <Icon
                name={expandedColIds.size > 0 ? "unfold_less" : "unfold_more"}
                size={14}
              />
              {expandedColIds.size > 0 ? "收起全部" : "展开全部"}
            </Button>
          </div>

          {/* 右侧动作条 */}
          <div className="flex flex-wrap items-center gap-2">
            {!isArchived && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={() => {
                    setTargetCollectionForAdd(collections[0] ?? null);
                    setAddMembershipModalOpen(true);
                  }}
                  disabled={collections.length === 0}
                >
                  <Icon name="add_link" size={14} />
                  添加已有文档
                </Button>

                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={() => {
                    setNewColParentId(null);
                    setCollectionError(null);
                    setNewColModalOpen(true);
                  }}
                >
                  <Icon name="create_new_folder" size={14} />
                  新建集合
                </Button>

                {onCreateDocument && (
                  <Button size="sm" type="button" onClick={onCreateDocument}>
                    <Icon name="add" size={14} />
                    新建文档
                  </Button>
                )}
              </>
            )}
          </div>
        </div>

        {/* 语义提示条 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-xs text-muted-foreground">
          <div className="flex items-center gap-2 min-w-0">
            <Icon name="info" size={14} className="text-primary shrink-0" />
            <span>
              <strong>提示：</strong>内容结构用于组织项目知识，
              <strong>不决定发布站点的导航结构</strong>
              。多端发布站点可按需引录各集合并构建自定义导航。
            </span>
          </div>
          <span className="text-primary font-mono text-[10px] shrink-0">
            建议深度：≤3层
          </span>
        </div>
      </Card>

      {/* 主体双栏：左侧树形导航卡片 + 右侧属性检查器 (Inspector) 卡片 */}
      <div className="flex flex-col lg:flex-row gap-5 items-stretch">
        {/* 左侧树形结构区域 */}
        <Card className="min-w-0 flex-1 gap-0 p-4">
          <div className="min-h-full">
            {/* 空间根节点 */}
            <div
              onClick={() => setSelectedNode({ type: "space", id: space.id })}
              className={`flex items-center justify-between p-2.5 rounded-lg cursor-pointer transition-colors ${
                selectedNode.type === "space"
                  ? "bg-accent/65 border border-primary/30"
                  : "bg-muted hover:bg-muted border border-border"
              }`}
            >
              <div className="flex items-center gap-2.5">
                <Icon
                  name="folder_supervised"
                  size={18}
                  className="text-primary"
                />
                <span className="font-bold text-foreground text-xs">
                  {space.name}
                </span>
                <span className="text-[11px] font-mono text-muted-foreground">
                  ({collections.length} 集合 · {documents.length} 文档)
                </span>
              </div>
              {!isArchived && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setNewColParentId(null);
                    setCollectionError(null);
                    setNewColModalOpen(true);
                  }}
                  className="text-muted-foreground hover:text-primary"
                  title="在根级新建集合"
                >
                  <Icon name="add" size={16} />
                </Button>
              )}
            </div>

            {/* 树主体列表 */}
            <div className="pl-6 mt-3 space-y-1.5 border-l-2 border-border ml-3.5">
              {/* 1. 递归渲染集合 */}
              {rootCollections.map((col) => {
                const subCols = getSubCollections(col.id);
                const colDocs = getDocsInCollection(col.id);
                const isExpanded = expandedColIds.has(col.id);
                const isSelected =
                  selectedNode.type === "collection" &&
                  selectedNode.id === col.id;

                return (
                  <div key={col.id} className="space-y-1">
                    {/* 顶级集合项 */}
                    <div
                      onClick={() =>
                        setSelectedNode({ type: "collection", id: col.id })
                      }
                      className={`flex items-center justify-between py-2 px-2.5 rounded-lg cursor-pointer transition-colors text-xs ${
                        isSelected
                          ? "bg-accent/65 border border-primary/30"
                          : "hover:bg-muted border border-transparent"
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Button
                          variant="ghost"
                          size="sm"
                          type="button"
                          aria-expanded={isExpanded}
                          aria-label={`${isExpanded ? "折叠" : "展开"} ${col.name}`}
                          onClick={(e) => toggleExpand(col.id, e)}
                          className="text-muted-foreground hover:text-muted-foreground"
                        >
                          <Icon
                            name={isExpanded ? "expand_more" : "chevron_right"}
                            size={16}
                          />
                        </Button>
                        <Icon
                          name={isExpanded ? "folder_open" : "folder"}
                          size={16}
                          className="text-muted-foreground"
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          className="min-w-0 px-1 font-semibold text-foreground"
                          aria-pressed={isSelected}
                          onClick={(event) => {
                            event.stopPropagation();
                            setSelectedNode({ type: "collection", id: col.id });
                          }}
                        >
                          <span className="truncate">{col.name}</span>
                        </Button>
                        <span className="text-[11px] text-muted-foreground font-mono">
                          {colDocs.length} 项
                        </span>
                      </div>

                      {!isArchived && (
                        <div className="flex items-center gap-1 opacity-0 focus-within:opacity-100 hover:opacity-100 transition-opacity">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setNewColParentId(col.id);
                              setCollectionError(null);
                              setNewColModalOpen(true);
                            }}
                            className="text-muted-foreground hover:text-primary"
                            title="新建子集合"
                          >
                            <Icon name="add" size={14} />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setTargetCollectionForAdd(col);
                              setAddMembershipModalOpen(true);
                            }}
                            className="text-muted-foreground hover:text-primary"
                            title="添加已有文档"
                          >
                            <Icon name="add_link" size={14} />
                          </Button>
                        </div>
                      )}
                    </div>

                    {/* 展开的子集合与集合内文档 */}
                    {isExpanded && (
                      <div className="pl-6 space-y-1 border-l border-border ml-3">
                        {/* 嵌套子集合 */}
                        {subCols.map((sub) => {
                          const subDocs = getDocsInCollection(sub.id);
                          const isSubSelected =
                            selectedNode.type === "collection" &&
                            selectedNode.id === sub.id;

                          return (
                            <div key={sub.id} className="space-y-1">
                              <div
                                onClick={() =>
                                  setSelectedNode({
                                    type: "collection",
                                    id: sub.id,
                                  })
                                }
                                className={`flex items-center justify-between py-1.5 px-2 rounded-lg cursor-pointer text-xs ${
                                  isSubSelected
                                    ? "bg-accent/65 border border-primary/30"
                                    : "hover:bg-muted border border-transparent"
                                }`}
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <Icon
                                    name="folder"
                                    size={15}
                                    className="text-muted-foreground"
                                  />
                                  <span className="font-medium text-foreground truncate">
                                    {sub.name}
                                  </span>
                                  <span className="text-[10px] text-muted-foreground font-mono">
                                    {subDocs.length} 文档
                                  </span>
                                </div>
                              </div>

                              {/* 子集合内文档 */}
                              <div className="pl-5 space-y-0.5 border-l border-border ml-2">
                                {subDocs.map((doc) => {
                                  const isDocSelected =
                                    selectedNode.type === "document" &&
                                    selectedNode.id === doc.id;
                                  const isPrimary = doc.collections.find(
                                    (c) => c.id === sub.id,
                                  )?.isPrimary;
                                  const isMulti = doc.collections.length > 1;

                                  return (
                                    <div
                                      key={`${sub.id}-${doc.id}`}
                                      onClick={() => {
                                        setSelectedNode({
                                          type: "document",
                                          id: doc.id,
                                        });
                                        setActiveMembership(sub.id);
                                      }}
                                      className={`flex items-center justify-between py-1.5 px-2 rounded-md cursor-pointer text-xs transition-colors ${
                                        isDocSelected
                                          ? "bg-accent text-primary font-medium"
                                          : "hover:bg-muted text-foreground"
                                      }`}
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <Icon
                                          name="article"
                                          size={14}
                                          className="text-muted-foreground shrink-0"
                                        />
                                        <span className="truncate">
                                          {doc.title}
                                        </span>
                                        {isPrimary && (
                                          <span className="px-1 py-0.2 rounded text-[10px] bg-warning-surface text-warning-surface-foreground border border-warning-border shrink-0 flex items-center gap-0.5">
                                            <Icon name="star" size={10} />
                                            主集合
                                          </span>
                                        )}
                                        {isMulti && !isPrimary && (
                                          <span className="px-1 py-0.2 rounded text-[10px] bg-muted text-muted-foreground border border-border shrink-0 flex items-center gap-0.5">
                                            <Icon name="link" size={10} />
                                            次级归属
                                          </span>
                                        )}
                                      </div>
                                      <span
                                        className={`px-1.5 py-0.2 rounded text-[10px] font-medium shrink-0 ${
                                          doc.editorialState === "approved"
                                            ? "bg-success-surface text-success-surface-foreground"
                                            : doc.editorialState === "draft"
                                              ? "bg-info-surface text-info-surface-foreground"
                                              : "bg-warning-surface text-warning-surface-foreground"
                                        }`}
                                      >
                                        {doc.editorialState === "approved"
                                          ? "已批准"
                                          : doc.editorialState === "draft"
                                            ? "草稿"
                                            : "审核中"}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}

                        {/* 顶级集合直接包含的文档 */}
                        {colDocs.map((doc) => {
                          const isDocSelected =
                            selectedNode.type === "document" &&
                            selectedNode.id === doc.id;
                          const isPrimary = doc.collections.find(
                            (c) => c.id === col.id,
                          )?.isPrimary;
                          const isMulti = doc.collections.length > 1;

                          return (
                            <div
                              key={`${col.id}-${doc.id}`}
                              onClick={() => {
                                setSelectedNode({
                                  type: "document",
                                  id: doc.id,
                                });
                                setActiveMembership(col.id);
                              }}
                              className={`flex items-center justify-between py-1.5 px-2 rounded-md cursor-pointer text-xs transition-colors ${
                                isDocSelected
                                  ? "bg-accent text-primary font-medium"
                                  : "hover:bg-muted text-foreground"
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <Icon
                                  name="article"
                                  size={14}
                                  className="text-muted-foreground shrink-0"
                                />
                                <span className="truncate">{doc.title}</span>
                                {isPrimary && (
                                  <span className="px-1 py-0.2 rounded text-[10px] bg-warning-surface text-warning-surface-foreground border border-warning-border shrink-0 flex items-center gap-0.5">
                                    <Icon name="star" size={10} />
                                    主集合
                                  </span>
                                )}
                                {isMulti && !isPrimary && (
                                  <span className="px-1 py-0.2 rounded text-[10px] bg-muted text-muted-foreground border border-border shrink-0 flex items-center gap-0.5">
                                    <Icon name="link" size={10} />
                                    次级归属
                                  </span>
                                )}
                              </div>
                              <span
                                className={`px-1.5 py-0.2 rounded text-[10px] font-medium shrink-0 ${
                                  doc.editorialState === "approved"
                                    ? "bg-success-surface text-success-surface-foreground"
                                    : doc.editorialState === "draft"
                                      ? "bg-info-surface text-info-surface-foreground"
                                      : "bg-warning-surface text-warning-surface-foreground"
                                }`}
                              >
                                {doc.editorialState === "approved"
                                  ? "已批准"
                                  : doc.editorialState === "draft"
                                    ? "草稿"
                                    : "审核中"}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* 2. 根级直接文档展示（Space 根节点直接包含文档） */}
              {rootDocs.map((doc) => {
                const isDocSelected =
                  selectedNode.type === "document" &&
                  selectedNode.id === doc.id;
                return (
                  <div
                    key={doc.id}
                    onClick={() => {
                      setSelectedNode({ type: "document", id: doc.id });
                      setActiveMembership(null);
                    }}
                    className={`flex items-center justify-between py-2 px-2.5 rounded-lg cursor-pointer text-xs transition-colors ${
                      isDocSelected
                        ? "bg-accent text-primary font-medium"
                        : "hover:bg-muted text-foreground"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Icon
                        name="article"
                        size={16}
                        className="text-warning-surface-foreground shrink-0"
                      />
                      <span className="font-medium truncate">{doc.title}</span>
                      <span className="px-1.5 py-0.2 rounded text-[10px] bg-muted text-muted-foreground border border-border shrink-0">
                        根节点直接文档
                      </span>
                    </div>
                    <span
                      className={`px-1.5 py-0.2 rounded text-[10px] font-medium shrink-0 ${
                        doc.editorialState === "approved"
                          ? "bg-success-surface text-success-surface-foreground"
                          : "bg-info-surface text-info-surface-foreground"
                      }`}
                    >
                      {doc.editorialState === "approved" ? "已批准" : "草稿"}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* 底部拖拽与多引用指引 */}
            <div className="mt-6 pt-3 border-t border-border flex items-center justify-between text-[11px] text-muted-foreground">
              <span className="flex items-center gap-1">
                <Icon name="drag_indicator" size={14} />
                支持同级内微调次序；跨集合请使用“添加到集合”操作。
              </span>
              <span>
                已载入 {collections.length} 集合 · {documents.length} 文档
              </span>
            </div>
          </div>
        </Card>

        {/* 右侧节点属性与集合归属检查器 (Inspector，统一 288px / w-72) */}
        <aside className="console-panel flex shrink-0 flex-col justify-between p-4 lg:w-72 min-w-0">
          {selectedDoc ? (
            /* 选中文档时的属性与集合归属面板 */
            <div className="space-y-5">
              <div className="flex items-center justify-between pb-3 border-b border-border">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Icon name="tune" size={16} className="text-primary" />
                  <span>节点属性与集合归属</span>
                </div>
                <span className="text-[10px] font-mono text-muted-foreground uppercase">
                  Document
                </span>
              </div>

              {/* 文档基本信息 */}
              <div>
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  className="text-primary mb-3 underline"
                  onClick={() => navigateToEditor(selectedDoc)}
                >
                  在此目录上下文打开编辑器 →
                </Button>
                <div className="flex items-center gap-2 mb-1">
                  <span
                    className={`text-[10px] font-medium px-2 py-0.5 rounded border ${
                      selectedDoc.editorialState === "approved"
                        ? "bg-success-surface text-success-surface-foreground border-success-border"
                        : selectedDoc.editorialState === "draft"
                          ? "bg-info-surface text-info-surface-foreground border-info-border"
                          : "bg-warning-surface text-warning-surface-foreground border-warning-border"
                    }`}
                  >
                    {selectedDoc.editorialState === "approved"
                      ? "已批准"
                      : selectedDoc.editorialState === "draft"
                        ? "草稿"
                        : "审核中"}
                  </span>
                  <span className="text-[11px] font-mono text-muted-foreground">
                    {selectedDoc.revisionText}
                  </span>
                </div>
                <h3 className="text-sm font-bold text-foreground leading-snug">
                  {selectedDoc.title}
                </h3>
              </div>

              {/* 快捷操作：进入编辑器 / 只读预览（P2-T018 接线：
                  归档降级为只读提示，只读预览在可读取时始终可用） */}
              <div className="grid grid-cols-2 gap-2">
                <Button
                  size="sm"
                  type="button"
                  disabled={!!selectedDocEntry && !selectedDocEntry.active}
                  title={
                    selectedDocEntry && !selectedDocEntry.active
                      ? selectedDocEntry.hint
                      : undefined
                  }
                  onClick={() => navigateToEditor(selectedDoc)}
                  className="justify-center disabled:cursor-not-allowed"
                >
                  <Icon name="edit_document" size={14} />
                  进入编辑器
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={() => navigateToEditor(selectedDoc, true)}
                  className="justify-center"
                >
                  <Icon name="visibility" size={14} />
                  只读预览
                </Button>
              </div>
              {selectedDocEntry && !selectedDocEntry.active && (
                <p
                  role="status"
                  className="text-[10px] text-warning-surface-foreground bg-warning-surface border border-warning-border rounded px-2 py-1 leading-relaxed"
                >
                  {selectedDocEntry.hint}（编辑冻结、读取保留，请使用只读预览）
                </p>
              )}

              {/* 所在集合 (Collections) 管理 */}
              <div className="p-3.5 bg-muted rounded-xl border border-border space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-foreground">
                    所在集合
                  </span>
                  {!isArchived && (
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      onClick={() => {
                        setTargetCollectionForAdd(collections[0] ?? null);
                        setAddMembershipModalOpen(true);
                      }}
                      className="text-[11px] text-primary hover:text-primary inline-flex items-center gap-0.5"
                    >
                      <Icon name="add" size={12} />
                      添加到集合
                    </Button>
                  )}
                </div>

                {selectedDoc.collections.length === 0 ? (
                  <div className="text-[11px] text-muted-foreground py-1">
                    当前为空间根节点直接文档，未加入任何集合
                  </div>
                ) : (
                  <div className="space-y-2">
                    {selectedDoc.collections.map((colRef) => (
                      <div
                        key={colRef.id}
                        className="p-2.5 rounded-lg bg-surface border border-border text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-foreground flex items-center gap-1">
                            {colRef.isPrimary && (
                              <Icon
                                name="star"
                                size={14}
                                className="text-warning-surface-foreground"
                              />
                            )}
                            {colRef.name}
                          </span>
                          {!isArchived &&
                            selectedDoc.collections.length > 1 && (
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                type="button"
                                onClick={() =>
                                  handleRemoveMembership(colRef.id)
                                }
                                className="text-muted-foreground hover:text-destructive-surface-foreground"
                                title="从集合移除"
                              >
                                <Icon name="close" size={14} />
                              </Button>
                            )}
                        </div>

                        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                          <span>
                            {colRef.isPrimary
                              ? "主集合 (组织路径与面包屑)"
                              : "次级归属 · 引用同一文档"}
                          </span>
                          {!isArchived && !colRef.isPrimary && (
                            <Button
                              variant="ghost"
                              size="sm"
                              type="button"
                              onClick={() => handleSetPrimary(colRef.id)}
                              className="text-primary hover:underline text-[11px]"
                            >
                              设为主集合
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="text-[10px] text-muted-foreground bg-surface p-2.5 rounded border border-border leading-relaxed">
                  <strong>语义说明：</strong>
                  同一文档可归属于多个集合，各集合引用同一文档实体。从集合移除仅解除归属关系，不删除文档。
                </div>
              </div>

              {/* 核心信息 */}
              <div className="space-y-2 text-xs border-t border-border pt-3">
                <h4 className="font-semibold text-foreground text-xs">
                  核心信息
                </h4>
                <div className="flex justify-between py-1 text-muted-foreground">
                  <span className="text-muted-foreground">负责人</span>
                  <span>
                    {selectedDoc.ownerTeam === "" &&
                    (selectedDoc.ownerName === "" ||
                      selectedDoc.ownerName === "未分配")
                      ? "未提供"
                      : `${selectedDoc.ownerTeam} (${selectedDoc.ownerName})`}
                  </span>
                </div>
                <div className="flex justify-between py-1 text-muted-foreground">
                  <span className="text-muted-foreground">目标受众</span>
                  <span className="text-primary font-semibold">
                    {selectedDoc.audience || "未提供"}
                  </span>
                </div>
                <div className="flex justify-between py-1 text-muted-foreground">
                  <span className="text-muted-foreground">适用产品版本</span>
                  <span className="font-mono">
                    {selectedDoc.applicableVersions.length > 0
                      ? selectedDoc.applicableVersions.join(", ")
                      : "未提供"}
                  </span>
                </div>
                <div className="flex justify-between py-1 text-muted-foreground">
                  <span className="text-muted-foreground">权限继承</span>
                  <span>继承自空间 ({space.name})</span>
                </div>
                <div className="flex justify-between py-1 text-muted-foreground">
                  <span className="text-muted-foreground">最近更新</span>
                  <span>
                    {contractMode || !selectedDoc.lastUpdated
                      ? "契约未提供时间戳"
                      : `${selectedDoc.lastUpdated} (${selectedDoc.lastUpdatedBy})`}
                  </span>
                </div>
              </div>

              {/* 归档文档动作 (与移除 membership 明确区分) */}
              <div className="pt-3 border-t border-border">
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={() => onArchiveDocument(selectedDoc.id)}
                  disabled={
                    isArchived ||
                    contractMode ||
                    selectedDoc.editorialState === "archived"
                  }
                  title={
                    contractMode
                      ? "文档归档按 Locale 在文档编辑器中执行（applyEditorialAction）"
                      : undefined
                  }
                  className="w-full bg-muted hover:bg-destructive-surface text-muted-foreground hover:text-destructive-surface-foreground flex items-center justify-center gap-1.5"
                >
                  <Icon name="archive" size={14} />
                  {selectedDoc.editorialState === "archived"
                    ? "文档已归档"
                    : contractMode
                      ? "归档请在文档编辑器按 Locale 执行"
                      : "归档文档"}
                </Button>
                <p className="text-[10px] text-muted-foreground text-center mt-1">
                  归档文档将冻结其编校状态，区别于从单个集合中移除
                </p>
              </div>
            </div>
          ) : selectedCol ? (
            /* 选中集合时的属性面板 */
            <div className="space-y-5">
              <div className="flex items-center justify-between pb-3 border-b border-border">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Icon name="folder" size={16} className="text-primary" />
                  <span>集合属性与结构</span>
                </div>
                <span className="text-[10px] font-mono text-muted-foreground uppercase">
                  Collection
                </span>
              </div>

              <div>
                <h3 className="text-sm font-bold text-foreground">
                  {selectedCol.name}
                </h3>
                <p className="text-xs text-muted-foreground mt-2 leading-relaxed">
                  所属空间：{space.name} · 排序位序 #{selectedCol.position ?? 1}
                </p>
              </div>

              <CollectionSlugProperties
                key={selectedCol.id}
                collection={selectedCol}
                readCollection={readCollection}
                save={isArchived ? undefined : onUpdateCollectionSlug}
              />
              <div className="p-3 bg-muted rounded-lg space-y-2 text-xs border border-border">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">包含文档</span>
                  <span className="font-semibold text-foreground">
                    {getDocsInCollection(selectedCol.id).length} 篇
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">嵌套子集合</span>
                  <span className="font-semibold text-foreground">
                    {getSubCollections(selectedCol.id).length} 个
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">权限控制</span>
                  <span className="text-muted-foreground">
                    无独立 ACL (沿用空间)
                  </span>
                </div>
              </div>

              {!isArchived && (
                <div className="space-y-2 pt-2 border-t border-border">
                  <Button
                    size="sm"
                    type="button"
                    onClick={() => {
                      setTargetCollectionForAdd(selectedCol);
                      setAddMembershipModalOpen(true);
                    }}
                    className="w-full justify-center"
                  >
                    <Icon name="add_link" size={14} />
                    添加已有文档到此集合
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    onClick={() => {
                      setNewColParentId(selectedCol.id);
                      setCollectionError(null);
                      setNewColModalOpen(true);
                    }}
                    className="w-full justify-center"
                  >
                    <Icon name="create_new_folder" size={14} />
                    新建子集合
                  </Button>
                </div>
              )}
            </div>
          ) : (
            /* 选中空间根节点时的概况 */
            <div className="space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-border">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Icon name="folder_open" size={16} className="text-primary" />
                  <span>空间根节点</span>
                </div>
                <span className="text-[10px] font-mono text-muted-foreground uppercase">
                  Space
                </span>
              </div>

              <div>
                <h3 className="text-sm font-bold text-foreground">
                  {space.name}
                </h3>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                  {space.description || "知识空间根节点"}
                </p>
              </div>

              <div className="p-3 bg-muted rounded-lg space-y-2 text-xs border border-border">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">顶级集合数</span>
                  <span className="font-semibold text-foreground">
                    {rootCollections.length} 个
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">根级直接文档</span>
                  <span className="font-semibold text-foreground">
                    {rootDocs.length} 篇
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">总文档数</span>
                  <span className="font-semibold text-foreground">
                    {documents.length} 篇
                  </span>
                </div>
              </div>

              <div className="p-3 bg-warning-surface border border-warning-border rounded-lg text-[11px] text-warning-surface-foreground leading-relaxed">
                <strong>架构规则：</strong>Space
                根节点允许直接存在文档，创建文档不强制要求预先创建集合。
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* 添加已有文档至集合模态弹窗 */}
      {targetCollectionForAdd && (
        <AddDocumentMembershipModal
          isOpen={addMembershipModalOpen}
          onClose={() => {
            setAddMembershipModalOpen(false);
            setTargetCollectionForAdd(null);
          }}
          targetCollection={targetCollectionForAdd}
          spaceDocuments={documents}
          onAddMembership={handleAddMembership}
        />
      )}

      {/* 新建集合小弹窗 */}
      {newColModalOpen && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !submittingCol) setNewColModalOpen(false);
          }}
        >
          <DialogContent
            {...collectionFocus}
            showCloseButton={false}
            aria-describedby={undefined}
            className="gap-0 p-0"
          >
            <div className="px-5 py-4 border-b border-border flex items-center justify-between">
              <DialogTitle>
                {newColParentId ? "新建子集合" : "新建顶级集合"}
              </DialogTitle>
              <Button
                variant="ghost"
                size="sm"
                type="button"
                onClick={() => setNewColModalOpen(false)}
                aria-label="关闭"
                disabled={submittingCol}
                className="text-muted-foreground hover:text-muted-foreground"
              >
                <Icon name="close" size={16} />
              </Button>
            </div>
            <form
              onSubmit={handleCreateCollectionSubmit}
              className="p-5 space-y-4"
            >
              <div>
                <Label
                  htmlFor="collection-name"
                  className="block text-xs font-medium text-foreground mb-1"
                >
                  集合名称{" "}
                  <span className="text-destructive-surface-foreground">*</span>
                </Label>
                <Input
                  type="text"
                  required
                  id="collection-name"
                  disabled={submittingCol}
                  value={newColName}
                  onChange={(e) => setNewColName(e.target.value)}
                  placeholder="例如：快速入门、管理员手册、API 规范"
                  className="w-full"
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor="collection-create-slug">
                  集合 Slug（可选）
                </Label>
                <Input
                  id="collection-create-slug"
                  aria-describedby="collection-create-slug-hint"
                  value={newColSlug}
                  onChange={(event) => setNewColSlug(event.target.value)}
                  pattern={contentSlugPattern}
                  maxLength={maxContentSlugLength}
                  placeholder="留空时根据名称生成"
                  disabled={submittingCol}
                />
                <p
                  id="collection-create-slug-hint"
                  className="text-xs text-muted-foreground"
                >
                  {contentSlugHint}
                </p>
              </div>
              {collectionError && (
                <p
                  role="alert"
                  className="text-sm text-destructive-surface-foreground"
                >
                  {collectionError}
                </p>
              )}
              <div className="text-[11px] text-muted-foreground leading-relaxed bg-secondary p-2.5 rounded border border-border">
                集合仅用于组织同空间内的文档引用，不形成权限边界，也不直接等于发布站点导航。
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={() => setNewColModalOpen(false)}
                  disabled={submittingCol}
                >
                  取消
                </Button>
                <Button
                  size="sm"
                  type="submit"
                  disabled={submittingCol || !newColName.trim()}
                >
                  {submittingCol ? "创建中..." : "确认创建"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
};

function CollectionSlugProperties({
  collection,
  readCollection,
  save,
}: {
  collection: CollectionItem;
  readCollection: SpaceContentStructureTabProps["readCollection"];
  save?: SpaceContentStructureTabProps["onUpdateCollectionSlug"];
}) {
  const [basis, setBasis] = useState<CollectionItem>();
  const [slug, setSlug] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{
    message: string;
    conflict: boolean;
  }>();
  const [saved, setSaved] = useState(false);

  const begin = async () => {
    setBusy(true);
    setFailed(undefined);
    setSaved(false);
    try {
      const current = await readCollection(collection.id);
      if (!current.etag) throw new Error("集合缺少保存所需的 ETag。");
      setBasis(current);
      setSlug(current.slug ?? "");
    } catch (error) {
      setFailed({
        message: error instanceof Error ? error.message : "读取集合失败。",
        conflict: !!basis,
      });
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!basis || !save || busy || failed?.conflict) return;
    setBusy(true);
    setFailed(undefined);
    try {
      await save(basis, slug);
      setBasis(undefined);
      setSaved(true);
    } catch (error) {
      setFailed({
        message:
          error instanceof Error ? error.message : "保存集合 Slug 失败。",
        conflict: (error as { status?: number }).status === 412,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 text-xs">
      {basis && save ? (
        <form onSubmit={(event) => void submit(event)} className="space-y-2">
          <Label htmlFor="collection-edit-slug">集合 Slug</Label>
          <Input
            id="collection-edit-slug"
            aria-describedby="collection-edit-slug-hint"
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            pattern={contentSlugPattern}
            maxLength={maxContentSlugLength}
            required
            disabled={busy}
          />
          <p id="collection-edit-slug-hint" className="text-muted-foreground">
            {contentSlugHint}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              size="xs"
              disabled={busy || failed?.conflict || slug === (basis.slug ?? "")}
            >
              保存集合 Slug
            </Button>
            {failed?.conflict && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void begin()}
              >
                重新读取集合
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setBasis(undefined);
                setFailed(undefined);
              }}
            >
              取消
            </Button>
          </div>
        </form>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground">集合 Slug</span>
            <span className="break-all">{collection.slug ?? "尚未设置"}</span>
            {save && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void begin()}
              >
                编辑集合 Slug
              </Button>
            )}
          </div>
          {saved && <p role="status">集合 Slug 已保存。</p>}
        </>
      )}
      {failed && (
        <p role="alert" className="text-destructive-surface-foreground">
          {failed.message}
        </p>
      )}
    </div>
  );
}
