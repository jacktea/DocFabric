import React, { useState, useEffect, useMemo } from "react";
import type {
  Project,
  SpaceItem,
  DocumentItem,
  CollectionItem,
  SpaceStats,
  SpaceDirectGrant,
} from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import {
  DefaultSpaceService,
  type SpaceService,
  type UpdateSpaceInput,
} from "../../services/spaceService.ts";
import { SpaceOverviewTab } from "./SpaceOverviewTab.tsx";
import { SpaceContentStructureTab } from "./SpaceContentStructureTab.tsx";
import { SpacePermissionsTab } from "./SpacePermissionsTab.tsx";
import { SpaceSettingsTab } from "./SpaceSettingsTab.tsx";
import { CreateDocumentModal } from "../documents/CreateDocumentModal.tsx";

interface SpaceDetailViewProps {
  currentProject: Project;
  spaceId: string;
  initialTab?: "overview" | "structure" | "permissions" | "settings";
  onBackToList: () => void;
  spaceService?: SpaceService;
}

export const SpaceDetailView: React.FC<SpaceDetailViewProps> = ({
  currentProject,
  spaceId,
  initialTab = "overview",
  onBackToList,
  spaceService: injectedService,
}) => {
  const service = useMemo(
    () => injectedService ?? new DefaultSpaceService(),
    [injectedService],
  );

  const [activeTab, setActiveTab] = useState<
    "overview" | "structure" | "permissions" | "settings"
  >(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [space, setSpace] = useState<SpaceItem | null>(null);
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [stats, setStats] = useState<SpaceStats>({
    totalDocs: 0,
    draftDocs: 0,
    inReviewDocs: 0,
    approvedDocs: 0,
    collectionCount: 0,
    maxDepth: 1,
    rootDocsCount: 0,
    multiCollectionDocsCount: 0,
    approvedRate: 0,
  });

  // 权限数据
  const [permMode, setPermMode] = useState<"inherit" | "restricted">("inherit");
  const [permGrants, setPermGrants] = useState<SpaceDirectGrant[]>([]);
  const [docExceptionsCount, setDocExceptionsCount] = useState(2);

  // 新建文档弹窗
  const [createDocModalOpen, setCreateDocModalOpen] = useState(false);

  const loadSpaceData = async () => {
    try {
      setLoading(true);
      setError(null);
      const s = await service.getSpace(spaceId);
      if (!s) {
        throw new Error("404: 知识空间未找到或您无权访问");
      }
      setSpace(s);

      const [cols, docs, st, perms] = await Promise.all([
        service.listCollections(spaceId),
        service.getSpaceDocuments(spaceId),
        service.getSpaceStats(spaceId),
        service.getSpacePermissions(currentProject.id, spaceId),
      ]);

      setCollections(cols);
      setDocuments(docs);
      setStats(st);
      setPermMode(perms.mode);
      setPermGrants(perms.grants);
      setDocExceptionsCount(perms.documentExceptionsCount);
    } catch (err) {
      setError(err instanceof Error ? err.message : "载入空间详情失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSpaceData();
  }, [spaceId, currentProject.id]);

  // 更新空间设置
  const handleUpdateSpace = async (
    input: UpdateSpaceInput,
    ifMatch?: string,
  ) => {
    const updated = await service.updateSpace(spaceId, input, ifMatch);
    setSpace(updated);
  };

  // 归档空间
  const handleArchiveSpace = async () => {
    const archived = await service.archiveSpace(spaceId);
    setSpace(archived);
  };

  // 新建集合
  const handleCreateCollection = async (
    name: string,
    parentId?: string | null,
  ) => {
    await service.createCollection(spaceId, { name, parentId });
    await loadSpaceData();
  };

  // 更新文档 membership
  const handleUpdateMembership = async (
    documentId: string,
    membership: { collectionIds: string[]; primaryCollectionId: string | null },
  ) => {
    await service.updateDocumentMembership(documentId, membership);
    await loadSpaceData();
  };

  // 归档文档
  const handleArchiveDocument = async (documentId: string) => {
    await service.archiveDocument(documentId);
    await loadSpaceData();
  };

  // 切换空间权限模式
  const handleUpdatePermMode = async (mode: "inherit" | "restricted") => {
    const res = await service.updateSpacePermissionMode(
      currentProject.id,
      spaceId,
      mode,
      space?.etag,
    );
    setPermMode(res.mode);
  };

  // 添加空间直接授权
  const handleAddDirectGrant = async (
    grant: Omit<SpaceDirectGrant, "id" | "grantedAt">,
  ) => {
    await service.addSpaceDirectGrant(currentProject.id, spaceId, grant);
    const perms = await service.getSpacePermissions(currentProject.id, spaceId);
    setPermGrants(perms.grants);
  };

  // 移除空间直接授权
  const handleRemoveDirectGrant = async (grantId: string) => {
    await service.removeSpaceDirectGrant(currentProject.id, spaceId, grantId);
    const perms = await service.getSpacePermissions(currentProject.id, spaceId);
    setPermGrants(perms.grants);
  };

  if (loading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-12 bg-slate-50/50">
        <Icon
          name="refresh"
          size={24}
          className="animate-spin text-brand-600 mb-3"
        />
        <p className="text-xs text-slate-500">正在载入空间数据与内容结构...</p>
      </div>
    );
  }

  if (error || !space) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-12 bg-slate-50/50">
        <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mb-3">
          <Icon name="error" size={24} />
        </div>
        <h3 className="text-sm font-semibold text-slate-800">
          未能载入知识空间
        </h3>
        <p className="text-xs text-slate-500 mt-1 max-w-sm text-center">
          {error}
        </p>
        <button
          type="button"
          onClick={onBackToList}
          className="mt-4 px-4 py-2 bg-white border border-slate-200 text-slate-700 rounded-lg text-xs font-medium hover:bg-slate-50 shadow-sm"
        >
          返回空间列表
        </button>
      </div>
    );
  }

  const isArchived = space.lifecycle === "archived";

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-slate-50/50">
      {/* 顶部面包屑与空间头部 (对应 55434780443a4991890f936bc704e50c) */}
      <header className="px-8 pt-5 pb-0 bg-white border-b border-slate-200/80 shrink-0">
        <div className="flex items-center gap-2 text-xs text-slate-500 mb-2">
          <span>智汇科技</span>
          <span>/</span>
          <span className="text-slate-700 font-medium">
            {currentProject.name}
          </span>
          <span>/</span>
          <button
            type="button"
            onClick={onBackToList}
            className="text-slate-600 hover:text-brand-600 font-medium"
          >
            知识空间
          </button>
          <span>/</span>
          <span className="text-brand-600 font-medium">{space.name}</span>
        </div>

        <div className="flex items-start justify-between pb-4">
          <div className="flex items-start gap-3.5">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center border shadow-sm shrink-0 ${
                isArchived
                  ? "bg-slate-100 text-slate-400 border-slate-200"
                  : "bg-brand-50 text-brand-600 border-brand-100"
              }`}
            >
              <Icon
                name={
                  space.id === "space-user-guide"
                    ? "menu_book"
                    : space.id === "space-dev-knowledge"
                      ? "terminal"
                      : space.id === "space-internal-rd"
                        ? "account_tree"
                        : "settings_suggest"
                }
                size={22}
              />
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h1 className="text-xl font-bold text-slate-900 tracking-tight">
                  {space.name}
                </h1>
                {isArchived ? (
                  <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
                    已归档
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                    活跃
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-1 line-clamp-1 max-w-2xl">
                {space.description ||
                  "面向产品用户的使用说明、操作指南与常见任务。"}
              </p>
              <div className="flex flex-wrap items-center gap-3 mt-2 text-[11px] text-slate-500">
                <span>{documents.length} 项内容</span>
                <span>·</span>
                <span>{collections.length} 个集合</span>
                <span>·</span>
                <span>
                  默认语言：
                  {space.defaultLocale === "en-US" ? "English" : "简体中文"}
                </span>
                <span>·</span>
                <span>
                  默认受众：
                  <span className="font-semibold text-slate-700">
                    {space.defaultAudience || "Customer"}
                  </span>
                </span>
                <span>·</span>
                <span>
                  负责人：{space.ownerTeam} ({space.ownerName})
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onBackToList}
            className="px-3 py-1.5 border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-medium shadow-sm transition-colors flex items-center gap-1.5"
          >
            <Icon name="arrow_back" size={14} />
            返回空间列表
          </button>
        </div>

        {/* 4 个 Tab 切换条 */}
        <div className="flex items-center gap-6 text-xs font-medium border-t border-slate-100 pt-1 -mb-px">
          <button
            type="button"
            onClick={() => setActiveTab("overview")}
            className={`py-3 px-1 border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === "overview"
                ? "border-brand-600 text-brand-600 font-bold"
                : "border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300"
            }`}
          >
            <Icon name="space_dashboard" size={16} />
            概览
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("structure")}
            className={`py-3 px-1 border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === "structure"
                ? "border-brand-600 text-brand-600 font-bold"
                : "border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300"
            }`}
          >
            <Icon name="account_tree" size={16} />
            内容结构
            <span
              className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                activeTab === "structure"
                  ? "bg-brand-100 text-brand-700"
                  : "bg-slate-100 text-slate-600"
              }`}
            >
              {documents.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("permissions")}
            className={`py-3 px-1 border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === "permissions"
                ? "border-brand-600 text-brand-600 font-bold"
                : "border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300"
            }`}
          >
            <Icon name="shield" size={16} />
            权限
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("settings")}
            className={`py-3 px-1 border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === "settings"
                ? "border-brand-600 text-brand-600 font-bold"
                : "border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300"
            }`}
          >
            <Icon name="settings" size={16} />
            设置
          </button>
        </div>
      </header>

      {/* Tab 内容区 */}
      <main className="flex-1 overflow-y-auto">
        {activeTab === "overview" && (
          <SpaceOverviewTab
            space={space}
            stats={stats}
            collections={collections}
            documents={documents}
            onNavigateTab={(tab) => setActiveTab(tab)}
            onCreateDocument={() => setCreateDocModalOpen(true)}
          />
        )}

        {activeTab === "structure" && (
          <SpaceContentStructureTab
            space={space}
            collections={collections}
            documents={documents}
            onCreateDocument={() => setCreateDocModalOpen(true)}
            onCreateCollection={handleCreateCollection}
            onUpdateMembership={handleUpdateMembership}
            onArchiveDocument={handleArchiveDocument}
          />
        )}

        {activeTab === "permissions" && (
          <SpacePermissionsTab
            space={space}
            mode={permMode}
            grants={permGrants}
            documentExceptionsCount={docExceptionsCount}
            onUpdateMode={handleUpdatePermMode}
            onAddGrant={handleAddDirectGrant}
            onRemoveGrant={handleRemoveDirectGrant}
            projectId={currentProject.id}
          />
        )}

        {activeTab === "settings" && (
          <SpaceSettingsTab
            space={space}
            onUpdateSpace={handleUpdateSpace}
            onArchiveSpace={handleArchiveSpace}
          />
        )}
      </main>

      {/* 新建文档弹窗 */}
      <CreateDocumentModal
        isOpen={createDocModalOpen}
        onClose={() => setCreateDocModalOpen(false)}
        onSuccess={async () => {
          await loadSpaceData();
        }}
        spaces={[space]}
        projectId={currentProject.id}
      />
    </div>
  );
};
