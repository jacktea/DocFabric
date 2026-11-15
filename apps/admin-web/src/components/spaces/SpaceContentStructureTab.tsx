import React, { useState, useMemo } from "react";
import type { SpaceItem, CollectionItem, DocumentItem } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { AddDocumentMembershipModal } from "./AddDocumentMembershipModal.tsx";
import { buildEditorHash, editorEntryState } from "./structureActions.ts";

interface SpaceContentStructureTabProps {
  space: SpaceItem;
  collections: CollectionItem[];
  documents: DocumentItem[];
  onCreateDocument: () => void;
  onCreateCollection: (name: string, parentId?: string | null) => Promise<void>;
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
  collections,
  documents,
  onCreateDocument,
  onCreateCollection,
  onUpdateMembership,
  onArchiveDocument,
  contractMode = false,
}) => {
  const isArchived = space.lifecycle === "archived";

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
  const [newColModalOpen, setNewColModalOpen] = useState(false);
  const [newColParentId, setNewColParentId] = useState<string | null>(null);
  const [newColName, setNewColName] = useState("");
  const [submittingCol, setSubmittingCol] = useState(false);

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
    if (!newColName.trim()) return;
    try {
      setSubmittingCol(true);
      await onCreateCollection(newColName.trim(), newColParentId);
      setNewColModalOpen(false);
      setNewColName("");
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
      : (doc.collections.find((c) => c.isPrimary)?.id ??
        targetCollectionForAdd.id);

    await onUpdateMembership(docId, {
      collectionIds: currentIds,
      primaryCollectionId,
    });
  };

  return (
    <div className="flex flex-col bg-slate-50/50 lg:h-full lg:overflow-hidden">
      {/* 顶部工具栏 */}
      <div className="px-4 py-3 sm:px-6 xl:px-8 bg-white border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {/* 搜索过滤 */}
          <div className="relative w-60 max-w-full">
            <span className="absolute inset-y-0 left-0 pl-2.5 flex items-center pointer-events-none text-slate-400">
              <Icon name="search" size={14} />
            </span>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="在结构树中搜索..."
              className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-800 focus:bg-white focus:outline-none focus:ring-1 focus:ring-brand-500"
            />
          </div>

          <button
            type="button"
            onClick={toggleExpandAll}
            className="px-2.5 py-1.5 text-xs text-slate-600 hover:text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md transition-colors flex items-center gap-1"
          >
            <Icon
              name={expandedColIds.size > 0 ? "unfold_less" : "unfold_more"}
              size={14}
            />
            {expandedColIds.size > 0 ? "收起全部" : "展开全部"}
          </button>
        </div>

        {/* 右侧动作条 */}
        <div className="flex flex-wrap items-center gap-2">
          {!isArchived && (
            <>
              <button
                type="button"
                onClick={() => {
                  setTargetCollectionForAdd(collections[0] ?? null);
                  setAddMembershipModalOpen(true);
                }}
                disabled={collections.length === 0}
                className="px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-md text-xs font-medium shadow-sm transition-colors flex items-center gap-1.5 disabled:opacity-50"
              >
                <Icon name="add_link" size={14} />
                添加已有文档
              </button>

              <button
                type="button"
                onClick={() => {
                  setNewColParentId(null);
                  setNewColModalOpen(true);
                }}
                className="px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-md text-xs font-medium shadow-sm transition-colors flex items-center gap-1.5"
              >
                <Icon name="create_new_folder" size={14} />
                新建集合
              </button>

              <button
                type="button"
                onClick={onCreateDocument}
                className="px-3 py-1.5 bg-brand-600 hover:bg-brand-700 text-white rounded-md text-xs font-medium shadow-sm transition-colors flex items-center gap-1.5"
              >
                <Icon name="add" size={14} />
                新建文档
              </button>
            </>
          )}
        </div>
      </div>

      {/* 提示条（根据 1677ec2b21ab4fd4b0f515b45758fb12 原型） */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-100 px-4 py-2 text-xs text-slate-600 sm:px-6 xl:px-8">
        <div className="flex items-center gap-2">
          <Icon name="info" size={14} className="text-brand-600" />
          <span>
            <strong>提示：</strong>内容结构用于组织项目知识，
            <strong>不决定发布站点的导航结构</strong>
            。多端发布站点可按需引录各集合并构建自定义导航。
          </span>
        </div>
        <span className="text-brand-700 font-mono text-[10px]">
          建议深度：≤3层
        </span>
      </div>

      {/* 主体双栏：左侧树形导航 + 右侧属性检查器 (Inspector) */}
      <div className="flex flex-1 flex-col lg:min-h-0 lg:flex-row lg:overflow-hidden">
        {/* 左侧树形结构区域 */}
        <div className="min-w-0 flex-1 overflow-auto p-4 sm:p-6">
          <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm min-h-full">
            {/* 空间根节点 */}
            <div
              onClick={() => setSelectedNode({ type: "space", id: space.id })}
              className={`flex items-center justify-between p-2.5 rounded-lg cursor-pointer transition-colors ${
                selectedNode.type === "space"
                  ? "bg-brand-50 border border-brand-200"
                  : "bg-slate-50 hover:bg-slate-100/80 border border-slate-200/80"
              }`}
            >
              <div className="flex items-center gap-2.5">
                <Icon
                  name="folder_supervised"
                  size={18}
                  className="text-brand-600"
                />
                <span className="font-bold text-slate-900 text-xs">
                  {space.name}
                </span>
                <span className="text-[11px] font-mono text-slate-400">
                  ({collections.length} 集合 · {documents.length} 文档)
                </span>
              </div>
              {!isArchived && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setNewColParentId(null);
                    setNewColModalOpen(true);
                  }}
                  className="p-1 text-slate-400 hover:text-brand-600 rounded hover:bg-white transition-colors"
                  title="在根级新建集合"
                >
                  <Icon name="add" size={16} />
                </button>
              )}
            </div>

            {/* 树主体列表 */}
            <div className="pl-6 mt-3 space-y-1.5 border-l-2 border-slate-100 ml-3.5">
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
                          ? "bg-brand-50 border border-brand-200"
                          : "hover:bg-slate-50 border border-transparent"
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <button
                          type="button"
                          onClick={(e) => toggleExpand(col.id, e)}
                          className="p-0.5 text-slate-400 hover:text-slate-600 rounded"
                        >
                          <Icon
                            name={isExpanded ? "expand_more" : "chevron_right"}
                            size={16}
                          />
                        </button>
                        <Icon
                          name={isExpanded ? "folder_open" : "folder"}
                          size={16}
                          className="text-slate-400"
                        />
                        <span className="font-semibold text-slate-800 truncate">
                          {col.name}
                        </span>
                        <span className="text-[11px] text-slate-400 font-mono">
                          {colDocs.length} 项
                        </span>
                      </div>

                      {!isArchived && (
                        <div className="flex items-center gap-1 opacity-0 hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setNewColParentId(col.id);
                              setNewColModalOpen(true);
                            }}
                            className="p-1 text-slate-400 hover:text-brand-600 rounded"
                            title="新建子集合"
                          >
                            <Icon name="add" size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setTargetCollectionForAdd(col);
                              setAddMembershipModalOpen(true);
                            }}
                            className="p-1 text-slate-400 hover:text-brand-600 rounded"
                            title="添加已有文档"
                          >
                            <Icon name="add_link" size={14} />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* 展开的子集合与集合内文档 */}
                    {isExpanded && (
                      <div className="pl-6 space-y-1 border-l border-slate-100 ml-3">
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
                                    ? "bg-brand-50 border border-brand-200"
                                    : "hover:bg-slate-50 border border-transparent"
                                }`}
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <Icon
                                    name="folder"
                                    size={15}
                                    className="text-slate-400"
                                  />
                                  <span className="font-medium text-slate-700 truncate">
                                    {sub.name}
                                  </span>
                                  <span className="text-[10px] text-slate-400 font-mono">
                                    {subDocs.length} 文档
                                  </span>
                                </div>
                              </div>

                              {/* 子集合内文档 */}
                              <div className="pl-5 space-y-0.5 border-l border-slate-100 ml-2">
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
                                          ? "bg-brand-100/70 text-brand-900 font-medium"
                                          : "hover:bg-slate-50 text-slate-700"
                                      }`}
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <Icon
                                          name="article"
                                          size={14}
                                          className="text-slate-400 shrink-0"
                                        />
                                        <span className="truncate">
                                          {doc.title}
                                        </span>
                                        {isPrimary && (
                                          <span className="px-1 py-0.2 rounded text-[10px] bg-amber-50 text-amber-700 border border-amber-200 shrink-0 flex items-center gap-0.5">
                                            <Icon name="star" size={10} />
                                            主集合
                                          </span>
                                        )}
                                        {isMulti && !isPrimary && (
                                          <span className="px-1 py-0.2 rounded text-[10px] bg-slate-100 text-slate-500 border border-slate-200 shrink-0 flex items-center gap-0.5">
                                            <Icon name="link" size={10} />
                                            次级归属
                                          </span>
                                        )}
                                      </div>
                                      <span
                                        className={`px-1.5 py-0.2 rounded text-[10px] font-medium shrink-0 ${
                                          doc.editorialState === "approved"
                                            ? "bg-emerald-50 text-emerald-700"
                                            : doc.editorialState === "draft"
                                              ? "bg-blue-50 text-blue-700"
                                              : "bg-amber-50 text-amber-700"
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
                                  ? "bg-brand-100/70 text-brand-900 font-medium"
                                  : "hover:bg-slate-50 text-slate-700"
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <Icon
                                  name="article"
                                  size={14}
                                  className="text-slate-400 shrink-0"
                                />
                                <span className="truncate">{doc.title}</span>
                                {isPrimary && (
                                  <span className="px-1 py-0.2 rounded text-[10px] bg-amber-50 text-amber-700 border border-amber-200 shrink-0 flex items-center gap-0.5">
                                    <Icon name="star" size={10} />
                                    主集合
                                  </span>
                                )}
                                {isMulti && !isPrimary && (
                                  <span className="px-1 py-0.2 rounded text-[10px] bg-slate-100 text-slate-500 border border-slate-200 shrink-0 flex items-center gap-0.5">
                                    <Icon name="link" size={10} />
                                    次级归属
                                  </span>
                                )}
                              </div>
                              <span
                                className={`px-1.5 py-0.2 rounded text-[10px] font-medium shrink-0 ${
                                  doc.editorialState === "approved"
                                    ? "bg-emerald-50 text-emerald-700"
                                    : doc.editorialState === "draft"
                                      ? "bg-blue-50 text-blue-700"
                                      : "bg-amber-50 text-amber-700"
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
                        ? "bg-brand-100/70 text-brand-900 font-medium"
                        : "hover:bg-slate-50 text-slate-700"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Icon
                        name="article"
                        size={16}
                        className="text-amber-600 shrink-0"
                      />
                      <span className="font-medium truncate">{doc.title}</span>
                      <span className="px-1.5 py-0.2 rounded text-[10px] bg-slate-100 text-slate-600 border border-slate-200 shrink-0">
                        根节点直接文档
                      </span>
                    </div>
                    <span
                      className={`px-1.5 py-0.2 rounded text-[10px] font-medium shrink-0 ${
                        doc.editorialState === "approved"
                          ? "bg-emerald-50 text-emerald-700"
                          : "bg-blue-50 text-blue-700"
                      }`}
                    >
                      {doc.editorialState === "approved" ? "已批准" : "草稿"}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* 底部拖拽与多引用指引 */}
            <div className="mt-6 pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-400">
              <span className="flex items-center gap-1">
                <Icon name="drag_indicator" size={14} />
                支持同级内微调次序；跨集合请使用“添加到集合”操作。
              </span>
              <span>
                已载入 {collections.length} 集合 · {documents.length} 文档
              </span>
            </div>
          </div>
        </div>

        {/* 右侧节点属性与集合归属检查器 (Inspector) */}
        <aside className="flex shrink-0 flex-col justify-between border-t border-slate-200 bg-white p-4 sm:p-6 lg:w-80 lg:overflow-y-auto lg:border-l lg:border-t-0">
          {selectedDoc ? (
            /* 选中文档时的属性与集合归属面板 */
            <div className="space-y-5">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <Icon name="tune" size={16} className="text-brand-600" />
                  <span>节点属性与集合归属</span>
                </div>
                <span className="text-[10px] font-mono text-slate-400 uppercase">
                  Document
                </span>
              </div>

              {/* 文档基本信息 */}
              <div>
                <button
                  type="button"
                  className="text-xs text-brand-700 mb-3 underline"
                  onClick={() => navigateToEditor(selectedDoc)}
                >
                  在此目录上下文打开编辑器 →
                </button>
                <div className="flex items-center gap-2 mb-1">
                  <span
                    className={`text-[10px] font-medium px-2 py-0.5 rounded border ${
                      selectedDoc.editorialState === "approved"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : selectedDoc.editorialState === "draft"
                          ? "bg-blue-50 text-blue-700 border-blue-200"
                          : "bg-amber-50 text-amber-700 border-amber-200"
                    }`}
                  >
                    {selectedDoc.editorialState === "approved"
                      ? "已批准"
                      : selectedDoc.editorialState === "draft"
                        ? "草稿"
                        : "审核中"}
                  </span>
                  <span className="text-[11px] font-mono text-slate-400">
                    {selectedDoc.revisionText}
                  </span>
                </div>
                <h3 className="text-sm font-bold text-slate-900 leading-snug">
                  {selectedDoc.title}
                </h3>
                <span className="text-[10px] font-mono text-slate-400 block mt-0.5">
                  ID: {selectedDoc.id}
                </span>
              </div>

              {/* 快捷操作：进入编辑器 / 只读预览（P2-T018 接线：
                  归档降级为只读提示，只读预览在可读取时始终可用） */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={!!selectedDocEntry && !selectedDocEntry.active}
                  title={
                    selectedDocEntry && !selectedDocEntry.active
                      ? selectedDocEntry.hint
                      : undefined
                  }
                  onClick={() => navigateToEditor(selectedDoc)}
                  className="py-1.5 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-medium shadow-sm transition-colors flex items-center justify-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Icon name="edit_document" size={14} />
                  进入编辑器
                </button>
                <button
                  type="button"
                  onClick={() => navigateToEditor(selectedDoc, true)}
                  className="py-1.5 bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-lg text-xs font-medium transition-colors flex items-center justify-center gap-1"
                >
                  <Icon name="visibility" size={14} />
                  只读预览
                </button>
              </div>
              {selectedDocEntry && !selectedDocEntry.active && (
                <p
                  role="status"
                  className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1 leading-relaxed"
                >
                  {selectedDocEntry.hint}（编辑冻结、读取保留，请使用只读预览）
                </p>
              )}

              {/* 所在集合 (Collections) 管理 */}
              <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200/80 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-800">
                    所在集合
                  </span>
                  {!isArchived && (
                    <button
                      type="button"
                      onClick={() => {
                        setTargetCollectionForAdd(collections[0] ?? null);
                        setAddMembershipModalOpen(true);
                      }}
                      className="text-[11px] text-brand-600 hover:text-brand-700 font-medium inline-flex items-center gap-0.5"
                    >
                      <Icon name="add" size={12} />
                      添加到集合
                    </button>
                  )}
                </div>

                {selectedDoc.collections.length === 0 ? (
                  <div className="text-[11px] text-slate-500 py-1">
                    当前为空间根节点直接文档，未加入任何集合
                  </div>
                ) : (
                  <div className="space-y-2">
                    {selectedDoc.collections.map((colRef) => (
                      <div
                        key={colRef.id}
                        className="p-2.5 rounded-lg bg-white border border-slate-200 text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-800 flex items-center gap-1">
                            {colRef.isPrimary && (
                              <Icon
                                name="star"
                                size={14}
                                className="text-amber-500"
                              />
                            )}
                            {colRef.name}
                          </span>
                          {!isArchived &&
                            selectedDoc.collections.length > 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleRemoveMembership(colRef.id)
                                }
                                className="text-slate-400 hover:text-rose-600 p-0.5"
                                title="从集合移除"
                              >
                                <Icon name="close" size={14} />
                              </button>
                            )}
                        </div>

                        <div className="flex items-center justify-between text-[11px] text-slate-500">
                          <span>
                            {colRef.isPrimary
                              ? "主集合 (组织路径与面包屑)"
                              : "次级归属 · 引用同一文档"}
                          </span>
                          {!isArchived && !colRef.isPrimary && (
                            <button
                              type="button"
                              onClick={() => handleSetPrimary(colRef.id)}
                              className="text-brand-600 hover:underline text-[11px]"
                            >
                              设为主集合
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="text-[10px] text-slate-500 bg-white p-2.5 rounded border border-slate-200/60 leading-relaxed">
                  <strong>语义说明：</strong>
                  同一文档可归属于多个集合，各集合引用同一文档实体。从集合移除仅解除归属关系，不删除文档。
                </div>
              </div>

              {/* 核心信息 */}
              <div className="space-y-2 text-xs border-t border-slate-100 pt-3">
                <h4 className="font-semibold text-slate-700 text-xs">
                  核心信息
                </h4>
                <div className="flex justify-between py-1 text-slate-600">
                  <span className="text-slate-400">负责人</span>
                  <span>
                    {selectedDoc.ownerTeam === "" &&
                    (selectedDoc.ownerName === "" ||
                      selectedDoc.ownerName === "未分配")
                      ? "未提供"
                      : `${selectedDoc.ownerTeam} (${selectedDoc.ownerName})`}
                  </span>
                </div>
                <div className="flex justify-between py-1 text-slate-600">
                  <span className="text-slate-400">目标受众</span>
                  <span className="text-brand-700 font-semibold">
                    {selectedDoc.audience || "未提供"}
                  </span>
                </div>
                <div className="flex justify-between py-1 text-slate-600">
                  <span className="text-slate-400">适用产品版本</span>
                  <span className="font-mono">
                    {selectedDoc.applicableVersions.length > 0
                      ? selectedDoc.applicableVersions.join(", ")
                      : "未提供"}
                  </span>
                </div>
                <div className="flex justify-between py-1 text-slate-600">
                  <span className="text-slate-400">权限继承</span>
                  <span>继承自空间 ({space.name})</span>
                </div>
                <div className="flex justify-between py-1 text-slate-600">
                  <span className="text-slate-400">最近更新</span>
                  <span>
                    {contractMode || !selectedDoc.lastUpdated
                      ? "契约未提供时间戳"
                      : `${selectedDoc.lastUpdated} (${selectedDoc.lastUpdatedBy})`}
                  </span>
                </div>
              </div>

              {/* 归档文档动作 (与移除 membership 明确区分) */}
              <div className="pt-3 border-t border-slate-100">
                <button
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
                  className="w-full py-2 bg-slate-50 hover:bg-rose-50 text-slate-600 hover:text-rose-700 border border-slate-200 hover:border-rose-200 rounded-lg text-xs font-medium transition-colors flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <Icon name="archive" size={14} />
                  {selectedDoc.editorialState === "archived"
                    ? "文档已归档"
                    : contractMode
                      ? "归档请在文档编辑器按 Locale 执行"
                      : "归档文档"}
                </button>
                <p className="text-[10px] text-slate-400 text-center mt-1">
                  归档文档将冻结其编校状态，区别于从单个集合中移除
                </p>
              </div>
            </div>
          ) : selectedCol ? (
            /* 选中集合时的属性面板 */
            <div className="space-y-5">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <Icon name="folder" size={16} className="text-brand-600" />
                  <span>集合属性与结构</span>
                </div>
                <span className="text-[10px] font-mono text-slate-400 uppercase">
                  Collection
                </span>
              </div>

              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {selectedCol.name}
                </h3>
                <span className="text-[10px] font-mono text-slate-400 block mt-0.5">
                  ID: {selectedCol.id}
                </span>
                <p className="text-xs text-slate-500 mt-2 leading-relaxed">
                  所属空间：{space.name} · 排序位序 #{selectedCol.position ?? 1}
                </p>
              </div>

              <div className="p-3 bg-slate-50 rounded-lg space-y-2 text-xs border border-slate-100">
                <div className="flex justify-between">
                  <span className="text-slate-500">包含文档</span>
                  <span className="font-semibold text-slate-800">
                    {getDocsInCollection(selectedCol.id).length} 篇
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">嵌套子集合</span>
                  <span className="font-semibold text-slate-800">
                    {getSubCollections(selectedCol.id).length} 个
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">权限控制</span>
                  <span className="text-slate-500">无独立 ACL (沿用空间)</span>
                </div>
              </div>

              {!isArchived && (
                <div className="space-y-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => {
                      setTargetCollectionForAdd(selectedCol);
                      setAddMembershipModalOpen(true);
                    }}
                    className="w-full py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-medium shadow-sm transition-colors flex items-center justify-center gap-1.5"
                  >
                    <Icon name="add_link" size={14} />
                    添加已有文档到此集合
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setNewColParentId(selectedCol.id);
                      setNewColModalOpen(true);
                    }}
                    className="w-full py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-lg text-xs font-medium transition-colors flex items-center justify-center gap-1.5"
                  >
                    <Icon name="create_new_folder" size={14} />
                    新建子集合
                  </button>
                </div>
              )}
            </div>
          ) : (
            /* 选中空间根节点时的概况 */
            <div className="space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <Icon
                    name="folder_open"
                    size={16}
                    className="text-brand-600"
                  />
                  <span>空间根节点</span>
                </div>
                <span className="text-[10px] font-mono text-slate-400 uppercase">
                  Space
                </span>
              </div>

              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {space.name}
                </h3>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                  {space.description || "知识空间根节点"}
                </p>
              </div>

              <div className="p-3 bg-slate-50 rounded-lg space-y-2 text-xs border border-slate-100">
                <div className="flex justify-between">
                  <span className="text-slate-500">顶级集合数</span>
                  <span className="font-semibold text-slate-800">
                    {rootCollections.length} 个
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">根级直接文档</span>
                  <span className="font-semibold text-slate-800">
                    {rootDocs.length} 篇
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">总文档数</span>
                  <span className="font-semibold text-slate-800">
                    {documents.length} 篇
                  </span>
                </div>
              </div>

              <div className="p-3 bg-amber-50/50 border border-amber-200/60 rounded-lg text-[11px] text-amber-900 leading-relaxed">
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
        <OverlayDialog
          label={newColParentId ? "新建子集合" : "新建顶级集合"}
          onClose={() => setNewColModalOpen(false)}
        >
          <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-800">
              {newColParentId ? "新建子集合" : "新建顶级集合"}
            </h3>
            <button
              type="button"
              onClick={() => setNewColModalOpen(false)}
              className="text-slate-400 hover:text-slate-600 p-1 rounded"
            >
              <Icon name="close" size={16} />
            </button>
          </div>
          <form
            onSubmit={handleCreateCollectionSubmit}
            className="p-5 space-y-4"
          >
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                集合名称 <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                required
                value={newColName}
                onChange={(e) => setNewColName(e.target.value)}
                placeholder="例如：快速入门、管理员手册、API 规范"
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500"
              />
            </div>

            <div className="text-[11px] text-slate-500 leading-relaxed bg-slate-50 p-2.5 rounded border border-slate-200/60">
              集合仅用于组织同空间内的文档引用，不形成权限边界，也不直接等于发布站点导航。
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setNewColModalOpen(false)}
                className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs text-slate-600 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={submittingCol || !newColName.trim()}
                className="px-4 py-1.5 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-medium shadow-sm disabled:opacity-50"
              >
                {submittingCol ? "创建中..." : "确认创建"}
              </button>
            </div>
          </form>
        </OverlayDialog>
      )}
    </div>
  );
};
