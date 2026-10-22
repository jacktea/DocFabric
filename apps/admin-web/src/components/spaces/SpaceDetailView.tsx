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
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import { CoreConnectDialog } from "../common/CoreConnectDialog.tsx";
import {
  DefaultSpaceService,
  HttpSpaceService,
  type SpaceService,
  type UpdateSpaceInput,
} from "../../services/spaceService.ts";
import { HttpDocumentService } from "../../services/documentService.ts";
import {
  HttpPermissionService,
  type PermissionService,
} from "../../services/permissionService.ts";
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
  /** Shares the detail-established connection back with the list. */
  onServiceChange?: (service: SpaceService) => void;
  /** ?demo=fixture keeps the T004 offline journey; default is real Core. */
  demo?: boolean;
}

export const SpaceDetailView: React.FC<SpaceDetailViewProps> = ({
  currentProject,
  spaceId,
  initialTab = "overview",
  onBackToList,
  spaceService: injectedService,
  onServiceChange,
  demo = false,
}) => {
  const baseService = useMemo(
    () =>
      injectedService ??
      (demo ? new DefaultSpaceService() : new HttpSpaceService()),
    [injectedService, demo],
  );
  const [service, setService] = useState<SpaceService>(baseService);
  useEffect(() => setService(baseService), [baseService]);
  const [connectOpen, setConnectOpen] = useState(false);
  const contractMode = !service.demo;
  const [credentials, setCredentials] = useState<{
    baseUrl: string;
    token: string;
  } | null>(null);
  const documentService = useMemo(
    () =>
      contractMode
        ? new HttpDocumentService(
            credentials?.baseUrl ?? "/api/v1",
            (): Record<string, string> =>
              credentials?.token
                ? { Authorization: `Bearer ${credentials.token}` }
                : {},
          )
        : undefined,
    [contractMode, credentials],
  );
  const permissionService = useMemo<PermissionService | undefined>(
    () =>
      contractMode
        ? new HttpPermissionService(
            credentials?.baseUrl ?? "/api/v1",
            (): Record<string, string> =>
              credentials?.token
                ? { Authorization: `Bearer ${credentials.token}` }
                : {},
          )
        : undefined,
    [contractMode, credentials],
  );

  const [activeTab, setActiveTab] = useState<
    "overview" | "structure" | "permissions" | "settings"
  >(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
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
  const [permEtag, setPermEtag] = useState("");
  const [docExceptionsCount, setDocExceptionsCount] = useState<number | null>(
    null,
  );

  // 新建文档弹窗
  const [createDocModalOpen, setCreateDocModalOpen] = useState(false);

  const loadSpaceData = async (silent = false) => {
    try {
      if (!silent) setLoading(true);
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
      setPermEtag(perms.etag);
      setDocExceptionsCount(perms.documentExceptionsCount);
    } catch (err) {
      setError(viewErrorFrom(err));
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    void loadSpaceData();
  }, [spaceId, currentProject.id, service]);

  // 更新空间设置（If-Match；412 后重新读取最新表示再让用户重试）
  const handleUpdateSpace = async (
    input: UpdateSpaceInput,
    ifMatch?: string,
  ) => {
    try {
      const updated = await service.updateSpace(spaceId, input, ifMatch);
      setSpace(updated);
    } catch (err) {
      // Silent reload keeps the settings tab mounted so the 412 banner and
      // the fresh ETag are both observable to the operator.
      if ((err as { status?: number }).status === 412)
        await loadSpaceData(true);
      throw err;
    }
  };

  // 归档空间（显式 Idempotency-Key；归档后重新读取冻结表示）
  const handleArchiveSpace = async () => {
    const archived = await service.archiveSpace(spaceId, crypto.randomUUID());
    setSpace(archived);
    await loadSpaceData();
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

  // 切换空间权限模式（契约 getPermissions 的 ETag 作为 If-Match 基准）
  const handleUpdatePermMode = async (mode: "inherit" | "restricted") => {
    const res = await service.updateSpacePermissionMode(
      currentProject.id,
      spaceId,
      mode,
      permEtag || space?.etag,
    );
    setPermMode(res.mode);
    setPermEtag(res.etag);
  };

  // 添加空间直接授权
  const handleAddDirectGrant = async (
    grant: Omit<SpaceDirectGrant, "id" | "grantedAt">,
  ) => {
    await service.addSpaceDirectGrant(currentProject.id, spaceId, grant);
    const perms = await service.getSpacePermissions(currentProject.id, spaceId);
    setPermGrants(perms.grants);
    setPermEtag(perms.etag);
  };

  // 移除空间直接授权
  const handleRemoveDirectGrant = async (grantId: string) => {
    await service.removeSpaceDirectGrant(currentProject.id, spaceId, grantId);
    const perms = await service.getSpacePermissions(currentProject.id, spaceId);
    setPermGrants(perms.grants);
    setPermEtag(perms.etag);
  };

  if (loading) {
    return (
      <ViewSkeleton variant="compact" label="正在载入空间数据与内容结构..." />
    );
  }

  if (error || !space) {
    return (
      <div className="flex-1 flex flex-col bg-slate-50/50">
        <ViewErrorState
          error={
            error ?? {
              message: "载入空间详情失败",
              err: undefined,
            }
          }
          title="未能载入知识空间"
          onRetry={() => void loadSpaceData()}
          secondary={{
            label: "连接 Core API",
            onClick: () => setConnectOpen(true),
          }}
        />
        {connectOpen && (
          <CoreConnectDialog
            onClose={() => setConnectOpen(false)}
            onConnect={({ baseUrl, token }) => {
              setCredentials({ baseUrl, token });
              setService(
                new HttpSpaceService(
                  baseUrl,
                  (): Record<string, string> =>
                    token ? { Authorization: `Bearer ${token}` } : {},
                ),
              );
              setConnectOpen(false);
              onServiceChange?.(
                new HttpSpaceService(
                  baseUrl,
                  (): Record<string, string> =>
                    token ? { Authorization: `Bearer ${token}` } : {},
                ),
              );
            }}
          />
        )}
        <button
          type="button"
          onClick={onBackToList}
          className="mx-8 mb-6 self-start px-3 py-1.5 border border-slate-200 bg-white rounded-lg text-xs"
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
                {space.description ??
                  (contractMode
                    ? "正式契约未提供空间描述"
                    : "面向产品用户的使用说明、操作指南与常见任务。")}
              </p>
              <div className="flex flex-wrap items-center gap-3 mt-2 text-[11px] text-slate-500">
                <span>{documents.length} 项内容</span>
                <span>·</span>
                <span>{collections.length} 个集合</span>
                <span>·</span>
                <span>
                  默认语言：
                  {space.defaultLocale === undefined
                    ? "未提供"
                    : space.defaultLocale === "en-US"
                      ? "English"
                      : "简体中文"}
                </span>
                <span>·</span>
                <span>
                  默认受众：
                  <span className="font-semibold text-slate-700">
                    {space.defaultAudience === undefined
                      ? "未提供"
                      : space.defaultAudience.charAt(0).toUpperCase() +
                        space.defaultAudience.slice(1)}
                  </span>
                </span>
                <span>·</span>
                <span>
                  负责人：
                  {space.ownerTeam === undefined &&
                  space.ownerName === undefined
                    ? "未提供"
                    : `${space.ownerTeam ?? ""} (${space.ownerName ?? ""})`}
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
            contractMode={contractMode}
            onNavigateTab={(tab) => setActiveTab(tab)}
            onCreateDocument={() => setCreateDocModalOpen(true)}
          />
        )}

        {activeTab === "structure" && (
          <SpaceContentStructureTab
            space={space}
            collections={collections}
            documents={documents}
            contractMode={contractMode}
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
            contractMode={contractMode}
            onUpdateMode={handleUpdatePermMode}
            onAddGrant={handleAddDirectGrant}
            onRemoveGrant={handleRemoveDirectGrant}
            projectId={currentProject.id}
            permissionService={permissionService}
          />
        )}

        {activeTab === "settings" && (
          <SpaceSettingsTab
            space={space}
            contractMode={contractMode}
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
        service={documentService}
      />
    </div>
  );
};
