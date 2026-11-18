import { Button } from "@docfabric/ui";
import React, {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
} from "react";
import type {
  Project,
  SpaceItem,
  DocumentItem,
  CollectionItem,
  SpaceStats,
  SpaceDirectGrant,
} from "../../types.ts";
import { DetailHeader, DetailTabs, StatusBadge } from "../patterns/index.ts";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";

import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import {
  DefaultSpaceService,
  HttpSpaceService,
  type SpaceService,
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
  registerSpaceSettingsLeave?: (check: (() => boolean) | null) => void;
  /** ?demo=fixture keeps the T004 offline journey; default is real Core. */
  demo?: boolean;
}

export const SpaceDetailView: React.FC<SpaceDetailViewProps> = ({
  currentProject,
  spaceId,
  initialTab = "overview",
  onBackToList,
  spaceService: injectedService,
  registerSpaceSettingsLeave,
  demo = false,
}) => {
  const demoMode = demo;
  const baseService = useMemo(
    () =>
      injectedService ??
      (demoMode
        ? new DefaultSpaceService()
        : new HttpSpaceService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedService, demoMode],
  );
  const [service, setService] = useState<SpaceService>(baseService);
  useEffect(() => setService(baseService), [baseService]);
  const contractMode = !service.demo;
  // Structure documents and the permissions panel share the app-wide Core
  // connection; they are only available in real (contract) mode.
  const documentService = useMemo(
    () =>
      contractMode
        ? new HttpDocumentService(DEFAULT_API_BASE_URL, NO_HEADERS)
        : undefined,
    [contractMode],
  );
  const permissionService = useMemo<PermissionService | undefined>(
    () =>
      contractMode
        ? new HttpPermissionService(DEFAULT_API_BASE_URL, NO_HEADERS)
        : undefined,
    [contractMode],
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
  const headingRef = useRef<HTMLHeadingElement>(null);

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

  useEffect(() => {
    if (!loading && space) {
      requestAnimationFrame(() => headingRef.current?.focus());
    }
  }, [loading, space?.id]);

  const leaveCheck = useRef<(() => boolean) | null>(null);
  const registerLeaveCheck = useCallback(
    (check: (() => boolean) | null) => {
      leaveCheck.current = check;
      registerSpaceSettingsLeave?.(check);
    },
    [registerSpaceSettingsLeave],
  );

  // 归档空间（显式 Idempotency-Key；归档后重新读取冻结表示）
  const handleArchiveSpace = async () => {
    const archived = await service.archiveSpace(spaceId, crypto.randomUUID());
    setSpace(archived);
    await loadSpaceData();
  };

  // 新建集合
  const handleCreateCollection = async (
    name: string,
    parentId: string | null,
    slug: string | undefined,
    requestKey: string,
  ) => {
    await service.createCollection(
      spaceId,
      { name, parentId, slug },
      requestKey,
    );
    await loadSpaceData(true);
  };

  const handleUpdateCollectionSlug = async (
    collection: CollectionItem,
    slug: string,
  ) => {
    const updated = await service.updateCollection(
      collection.id,
      { slug },
      collection.etag,
    );
    setCollections((items) =>
      items.map((item) =>
        item.id === updated.id ? { ...item, ...updated } : item,
      ),
    );
    return updated;
  };

  // 更新文档 membership
  const handleUpdateMembership = async (
    documentId: string,
    membership: { collectionIds: string[]; primaryCollectionId: string | null },
  ) => {
    await service.updateDocumentMembership(documentId, membership);
    await loadSpaceData(true);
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
      <AsyncState
        state="loading"
        variant="compact"
        loadingLabel="正在载入空间数据与内容结构..."
      />
    );
  }

  if (error || !space) {
    return (
      <div className="flex-1 flex flex-col bg-muted">
        <AsyncState
          state="error"
          error={
            error ?? {
              message: "载入空间详情失败",
              err: undefined,
            }
          }
          title="未能载入知识空间"
          secondaryAction={{
            label: "重新登录",
            onClick: () => (window.location.hash = "#/login"),
          }}
          primaryAction={{
            label: "重试加载",
            onClick: () => void loadSpaceData(),
          }}
        />
        <Button
          variant="outline"
          size="sm"
          type="button"
          onClick={onBackToList}
          className="mx-8 mb-6 self-start"
        >
          返回空间列表
        </Button>
      </div>
    );
  }

  const projectArchived = currentProject.status === "archived";
  const isArchived = space.lifecycle === "archived";
  const isProjectAdministrator =
    !contractMode || currentProject.role === "administrator";
  const canCreateDocument =
    !projectArchived &&
    !isArchived &&
    (!contractMode || (space.role !== undefined && space.role !== "viewer"));
  const spaceIcon =
    space.id === "space-user-guide"
      ? "menu_book"
      : space.id === "space-dev-knowledge"
        ? "terminal"
        : space.id === "space-internal-rd"
          ? "account_tree"
          : "settings_suggest";

  return (
    <div className="console-page console-management flex-1 overflow-y-auto">
      <div className="console-container space-y-5">
        {/* 顶部面包屑、统一详情页头与标签导航 */}
        <div className="space-y-4">
          <DetailHeader
            projectName={currentProject.name}
            parentLabel="知识空间"
            currentLabel={space.name}
            onBack={() => {
              if (leaveCheck.current?.() !== false) onBackToList();
            }}
            backLabel="返回空间列表"
            icon={spaceIcon}
            archived={isArchived}
            title={space.name}
            headingRef={headingRef}
            badges={
              isArchived ? (
                <StatusBadge tone="neutral">已归档</StatusBadge>
              ) : (
                <StatusBadge tone="success">活跃</StatusBadge>
              )
            }
            description={space.description || undefined}
            meta={
              <>
                <span>{documents.length} 项内容</span>
                <span aria-hidden="true">·</span>
                <span>{collections.length} 个集合</span>
                <span aria-hidden="true">·</span>
                <span>
                  默认语言：
                  {space.defaultLocale ??
                    (space.defaultLocale === null ? "跟随项目" : "—")}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  默认受众：
                  <span className="font-semibold text-secondary-foreground">
                    {space.defaultAudience === undefined
                      ? "未提供"
                      : space.defaultAudience.charAt(0).toUpperCase() +
                        space.defaultAudience.slice(1)}
                  </span>
                </span>
              </>
            }
          />

          <DetailTabs
            ariaLabel="空间详情标签页"
            activeTab={activeTab}
            onChange={(tab) => {
              if (tab === activeTab || leaveCheck.current?.() !== false)
                setActiveTab(tab);
            }}
            tabs={[
              { id: "overview", label: "概览", icon: "space_dashboard" },
              {
                id: "structure",
                label: "内容结构",
                icon: "account_tree",
                count: documents.length,
              },
              { id: "permissions", label: "权限", icon: "shield" },
              { id: "settings", label: "设置", icon: "settings" },
            ]}
          />
        </div>

        {/* Tab 内容区 */}
        <main className="space-y-5 pb-4">
          {activeTab === "overview" && (
            <SpaceOverviewTab
              space={space}
              stats={stats}
              collections={collections}
              documents={documents}
              contractMode={contractMode}
              onNavigateTab={(tab) => setActiveTab(tab)}
              onCreateDocument={
                canCreateDocument
                  ? () => setCreateDocModalOpen(true)
                  : undefined
              }
            />
          )}

          {activeTab === "structure" && (
            <SpaceContentStructureTab
              space={space}
              projectArchived={projectArchived}
              collections={collections}
              documents={documents}
              contractMode={contractMode}
              onCreateDocument={
                canCreateDocument
                  ? () => setCreateDocModalOpen(true)
                  : undefined
              }
              onCreateCollection={handleCreateCollection}
              readCollection={service.getCollection.bind(service)}
              onUpdateCollectionSlug={
                isProjectAdministrator ? handleUpdateCollectionSlug : undefined
              }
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
              service={service}
              projectLocale={currentProject.defaultLocale}
              projectArchived={projectArchived}
              isProjectAdministrator={isProjectAdministrator}
              onApplySpace={setSpace}
              onArchiveSpace={handleArchiveSpace}
              onLeaveCheck={registerLeaveCheck}
            />
          )}
        </main>
      </div>

      {/* 新建文档弹窗 */}
      {createDocModalOpen && canCreateDocument && (
        <CreateDocumentModal
          onClose={() => setCreateDocModalOpen(false)}
          onSuccess={async () => {
            await loadSpaceData();
          }}
          spaces={[space]}
          projectId={currentProject.id}
          service={documentService}
        />
      )}
    </div>
  );
};
