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
  Card,
  ConsoleIcon,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetTitle,
  toast,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import { buildLocaleOptions } from "../common/localeCatalog.ts";
import {
  DEFAULT_SPACE_TREE_WIDTH,
  useLayoutPreferencesOptional,
} from "../layout/layoutPreferences.tsx";
import type {
  DocumentItem,
  Project,
  SpaceDirectGrant,
  SpaceItem,
  SpaceStats,
  SpaceTreeNodeItem,
} from "../../types.ts";
import {
  AsyncState,
  CopyableId,
  copyTextToClipboard,
  DetailHeader,
  DetailTabs,
  HelpTip,
  ModalDialog,
  StatusBadge,
} from "../patterns/index.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import {
  computeSpaceStatsFromTree,
  type SpaceService,
} from "../../services/spaceService.ts";
import { type DocumentService } from "../../services/documentService.ts";
import {
  type CorePermissionView,
  type PermissionService,
} from "../../services/permissionService.ts";
import {
  type EditorService,
  type ReferenceDocument,
} from "../../services/editorService.ts";
import {
  type ChildrenDeletionStrategy,
  type TrashService,
} from "../../services/trashService.ts";

import type { SpaceWorkspaceTab } from "../../utils/projectRoutes.ts";
import type { EditorDirtyBridge } from "../editor/DocumentEditor.tsx";
import { subscribeDocumentMutations } from "../../editor/contentSessionPrimitives.ts";
import { WorkspaceTransitionGuard } from "../../editor/documentAutosave.ts";
import { DuplicateDocumentModal } from "../editor/DuplicateDocumentModal.tsx";
import { CreateDocumentModal } from "../documents/CreateDocumentModal.tsx";
import { SpaceOverviewTab } from "./SpaceOverviewTab.tsx";
import { SpacePermissionsTab } from "./SpacePermissionsTab.tsx";
import { SpaceSettingsTab } from "./SpaceSettingsTab.tsx";
import { SpaceTrashTab } from "./SpaceTrashTab.tsx";
import { SpaceTreePanel, type TreeConflictBanner } from "./SpaceTreePanel.tsx";
import { SpaceFolderView } from "./SpaceFolderView.tsx";
import { FileDocumentView } from "./FileDocumentView.tsx";
import { FileReviewView } from "./FileReviewView.tsx";
import { FileUploadDialog } from "./FileUploadDialog.tsx";
import { BoardDocumentView } from "./BoardDocumentView.tsx";
import { CreateBoardDialog } from "./CreateBoardDialog.tsx";
import { nodeLabel } from "./spaceTreeModel.ts";
import { invalidateHttpCache } from "../../services/http.ts";
import type { ProjectAiSettings } from "../../services/aiService.ts";

const DocumentEditor = React.lazy(() =>
  import("../editor/DocumentEditor.tsx").then((module) => ({
    default: module.DocumentEditor,
  })),
);
const SpaceDocumentsTab = React.lazy(() =>
  import("./SpaceDocumentsTab.tsx").then((module) => ({
    default: module.SpaceDocumentsTab,
  })),
);
import { ExportSpaceModal } from "../transfer/ExportSpaceModal.tsx";
import { ImportSpaceWizardModal } from "../transfer/ImportSpaceWizardModal.tsx";
import {
  canRoleImport,
  getSpaceImportDisabledReason,
} from "../transfer/importWizardModel.ts";
import {
  IMPORT_COMPLETED_EVENT,
  type ImportCompletedDetail,
} from "../../services/transferService.ts";
import {
  CreateFolderModal,
  DeleteFolderModal,
  MoveNodeModal,
  RenameFolderModal,
} from "./SpaceNodeModals.tsx";
import { DeleteDocumentModal } from "../trash/DeleteDocumentModal.tsx";
import {
  collectDescendantDocumentIds,
  computeNextDocumentAfterDelete,
  spaceTrashCount,
} from "../trash/trashFormatters.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";

export interface SpaceWorkspaceViewProps {
  currentProject: Project;
  spaceId: string;
  activeTab: SpaceWorkspaceTab;
  selectedDocumentId: string | null;
  selectedFolderId: string | null;
  selectedLocale?: string;
  reviewMode?: boolean;
  reviewIntent?: boolean;
  routeQuery?: URLSearchParams;
  writableSpaces?: SpaceItem[];
  projectAiSettings?: ProjectAiSettings | null;
  initialSubtreeRootNodeId?: string;
  demo?: boolean;
  spaceService?: SpaceService;
  documentService?: DocumentService;
  trashService?: TrashService;
  registerSpaceSettingsLeave?: (check: (() => boolean) | null) => void;
  onBackToList: () => void;
  onSelectTab: (
    tab: SpaceWorkspaceTab,
    options?: { locale?: string; subtree?: string | null },
  ) => void;
  onSelectDocument: (
    documentId: string,
    options?: {
      locale?: string;
      reviewMode?: boolean;
      replace?: boolean;
      blockId?: string;
      referenceType?: string;
      targetId?: string;
      anchor?: string | null;
      revision?: number;
      view?: string;
    },
  ) => void;
  onSelectFolder: (
    folderId: string,
    options?: { locale?: string; replace?: boolean },
  ) => void;
  onSelectSpaceRoot: (options?: { locale?: string; replace?: boolean }) => void;
  onNavigateSpaceDoc?: (
    targetSpaceId: string,
    documentId: string,
    locale?: string,
  ) => void;
}

const DEFAULT_STATS: SpaceStats = {
  totalDocs: 0,
  draftDocs: 0,
  inReviewDocs: 0,
  approvedDocs: 0,
  folderCount: 0,
  maxDepth: 1,
  rootNodesCount: 0,
  rootDocsCount: 0,
  approvedRate: 0,
};

function isSpaceMissingError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = (err as { status?: number }).status;
  if (status === 404) return true;
  if (err instanceof Error) {
    return /^404\b|未找到|not\s*found/i.test(err.message);
  }
  return false;
}

function collectTreeLocales(
  nodes: SpaceTreeNodeItem[],
  defaultLocale?: string,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  if (defaultLocale) {
    seen.add(defaultLocale);
    out.push(defaultLocale);
  }
  const rest: string[] = [];
  for (const node of nodes) {
    for (const loc of Object.keys(node.labels ?? {})) {
      if (!seen.has(loc)) {
        seen.add(loc);
        rest.push(loc);
      }
    }
    for (const v of node.variants) {
      if (!seen.has(v.locale)) {
        seen.add(v.locale);
        rest.push(v.locale);
      }
    }
  }
  rest.sort((a, b) => a.localeCompare(b));
  return [...out, ...rest];
}

export const SpaceWorkspaceView: React.FC<SpaceWorkspaceViewProps> = ({
  currentProject,
  spaceId,
  activeTab,
  selectedDocumentId,
  selectedFolderId,
  selectedLocale,
  reviewMode = false,
  reviewIntent = false,
  routeQuery,
  writableSpaces,
  projectAiSettings,
  initialSubtreeRootNodeId,
  demo = false,
  spaceService: injectedSpaceService,
  documentService: injectedDocumentService,
  trashService: injectedTrashService,
  registerSpaceSettingsLeave,
  onBackToList,
  onSelectTab,
  onSelectDocument,
  onSelectFolder,
  onSelectSpaceRoot,
  onNavigateSpaceDoc,
}) => {
  const consoleServices = useConsoleServices(demo);
  const spaceService = useMemo<SpaceService>(
    () => injectedSpaceService ?? consoleServices.space,
    [injectedSpaceService, consoleServices],
  );
  const contractMode = !spaceService.demo;
  const runtimeConsoleServices = useConsoleServices(spaceService.demo);

  const documentService = useMemo<DocumentService>(
    () => injectedDocumentService ?? runtimeConsoleServices.document,
    [injectedDocumentService, runtimeConsoleServices],
  );

  const permissionService = useMemo<PermissionService | undefined>(
    () => (contractMode ? runtimeConsoleServices.permission : undefined),
    [contractMode, runtimeConsoleServices],
  );

  const scenario = routeQuery?.get("scenario") ?? "";
  const editorService = useMemo<EditorService>(
    () => consoleServices.createEditor(scenario),
    [consoleServices, scenario],
  );
  const trashService = useMemo<TrashService>(
    () => injectedTrashService ?? runtimeConsoleServices.trash,
    [injectedTrashService, runtimeConsoleServices],
  );

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [spaceAccessMasked, setSpaceAccessMasked] = useState(false);

  const [space, setSpace] = useState<SpaceItem | null>(null);
  const [treeNodes, setTreeNodes] = useState<SpaceTreeNodeItem[]>([]);
  const [availableLocales, setAvailableLocales] = useState<string[]>([]);
  const [treeLocale, setTreeLocale] = useState<string>(
    selectedLocale || currentProject.defaultLocale || "zh-CN",
  );
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [stats, setStats] = useState<SpaceStats>(DEFAULT_STATS);

  const [permMode, setPermMode] = useState<"inherit" | "restricted">("inherit");
  const [permGrants, setPermGrants] = useState<SpaceDirectGrant[]>([]);
  const [permEtag, setPermEtag] = useState("");
  const [docExceptionsCount, setDocExceptionsCount] = useState<number | null>(
    null,
  );
  const [permView, setPermView] = useState<CorePermissionView | null>(null);

  // 桌面端左侧栏折叠与宽度（接入 LayoutPreferenceProvider 持久化，无 Provider 时安全降级为局部状态）
  const layoutPrefs = useLayoutPreferencesOptional();
  const [fallbackTreeCollapsed, setFallbackTreeCollapsed] = useState(false);
  const [fallbackTreeWidth, setFallbackTreeWidth] = useState(
    DEFAULT_SPACE_TREE_WIDTH,
  );
  const treeCollapsed = layoutPrefs
    ? layoutPrefs.spaceTreeCollapsed
    : fallbackTreeCollapsed;
  const setTreeCollapsed = layoutPrefs
    ? layoutPrefs.setSpaceTreeCollapsed
    : setFallbackTreeCollapsed;
  const spaceTreeWidth = layoutPrefs
    ? layoutPrefs.spaceTreeWidth
    : fallbackTreeWidth;
  const setSpaceTreeWidth = layoutPrefs
    ? layoutPrefs.setSpaceTreeWidth
    : setFallbackTreeWidth;
  const zenMode = layoutPrefs?.zenMode ?? false;
  const setZenMode = layoutPrefs?.setZenMode;
  const [mobileTreeOpen, setMobileTreeOpen] = useState(false);

  useEffect(() => {
    if (zenMode) {
      setMobileTreeOpen(false);
    }
  }, [zenMode]);

  useEffect(() => {
    if (activeTab !== "workspace" || !selectedDocumentId) {
      setZenMode?.(false);
    }
  }, [activeTab, selectedDocumentId, setZenMode]);
  const [treeConflict, setTreeConflict] = useState<TreeConflictBanner | null>(
    null,
  );
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [docMetaVersion, setDocMetaVersion] = useState(0);

  // 弹窗状态
  const [createDocParentId, setCreateDocParentId] = useState<
    string | null | undefined
  >(undefined);
  const [createFolderParentId, setCreateFolderParentId] = useState<
    string | null | undefined
  >(undefined);
  const [renameFolderTarget, setRenameFolderTarget] =
    useState<SpaceTreeNodeItem | null>(null);
  const [moveNodeTarget, setMoveNodeTarget] =
    useState<SpaceTreeNodeItem | null>(null);
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<{
    node: SpaceTreeNodeItem;
    hasChildren: boolean;
  } | null>(null);
  const [duplicateDocTarget, setDuplicateDocTarget] =
    useState<SpaceTreeNodeItem | null>(null);
  const [deleteDocTarget, setDeleteDocTarget] =
    useState<SpaceTreeNodeItem | null>(null);
  const [exportScope, setExportScope] = useState<{
    rootNode: SpaceTreeNodeItem | null;
  } | null>(null);
  const [importWizardState, setImportWizardState] = useState<{
    parentNodeId: string | null;
  } | null>(null);
  const [uploadFilesState, setUploadFilesState] = useState<{
    parentNodeId: string | null;
  } | null>(null);
  const [createBoardState, setCreateBoardState] = useState<{
    parentNodeId: string | null;
  } | null>(null);
  const [trashCount, setTrashCount] = useState(0);

  // 编辑器未保存保护（Dirty Guard）
  const dirtyBridgeRef = useRef<EditorDirtyBridge | null>(null);
  const allowNextLeaveRef = useRef(false);
  const [pendingTransition, setPendingTransition] = useState<{
    label: string;
    run: () => void;
  } | null>(null);
  const [dirtySaving, setDirtySaving] = useState(false);
  const transitionGuardRef = useRef<WorkspaceTransitionGuard | null>(null);
  transitionGuardRef.current ??= new WorkspaceTransitionGuard({
    getBridge: () => dirtyBridgeRef.current,
    onFallbackModal: (transition) => setPendingTransition(transition),
  });

  const settingsLeaveCheck = useRef<(() => boolean) | null>(null);
  const registerSettingsLeaveCheck = useCallback(
    (check: (() => boolean) | null) => {
      settingsLeaveCheck.current = check;
    },
    [],
  );

  // 汇总离开校验给 App.tsx（同时检查设置表单与草稿脏态）
  useEffect(() => {
    if (!registerSpaceSettingsLeave) return;
    const combinedCheck = () => {
      if (allowNextLeaveRef.current) {
        allowNextLeaveRef.current = false;
        return true;
      }
      if (settingsLeaveCheck.current && !settingsLeaveCheck.current()) {
        return false;
      }
      if (dirtyBridgeRef.current?.isDirty()) {
        return window.confirm(
          "当前文档存在未保存更改，确认离开当前工作区吗？未保存内容可能仅保留在本地恢复缓存中。",
        );
      }
      return true;
    };
    registerSpaceSettingsLeave(combinedCheck);
    return () => registerSpaceSettingsLeave(null);
  }, [registerSpaceSettingsLeave]);

  const headingRef = useRef<HTMLHeadingElement>(null);
  const treeDrawerFocus = useDialogFocus();

  const requestWithDirtyGuard = useCallback(
    (label: string, action: () => void) => {
      void transitionGuardRef.current?.request(label, action);
    },
    [],
  );

  const selectedDocumentIdRef = useRef(selectedDocumentId);
  selectedDocumentIdRef.current = selectedDocumentId;
  const selectedLocaleRef = useRef(selectedLocale);
  selectedLocaleRef.current = selectedLocale;

  const effectiveSpaceLocale =
    selectedLocale ||
    treeLocale ||
    space?.defaultLocale ||
    currentProject.defaultLocale ||
    "zh-CN";

  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const treeNodesRef = useRef<SpaceTreeNodeItem[]>(treeNodes);
  treeNodesRef.current = treeNodes;
  const workspaceLoadSeqRef = useRef(0);
  const treeRefreshSeqRef = useRef(0);
  const lastLoadedTreeLocaleRef = useRef<string | null>(null);
  const permsLoadedSpaceRef = useRef<string | null>(null);
  const docsLoadedSpaceRef = useRef<string | null>(null);

  const loadWorkspaceData = useCallback(
    async (silent = false) => {
      const seq = ++workspaceLoadSeqRef.current;
      try {
        if (!silent) setLoading(true);
        setError(null);
        setSpaceAccessMasked(false);
        setPermView(null);
        permsLoadedSpaceRef.current = null;
        docsLoadedSpaceRef.current = null;

        const initialLocale = selectedLocaleRef.current || undefined;
        // 并行读取空间元数据与目录树；统计指标直接从目录树推导，避免重复请求
        // getSpaceStats（其内部会再次拉取全量目录树与空间文档）。
        const [loadedSpace, treeRes] = await Promise.all([
          spaceService.getSpace(spaceId),
          spaceService.getSpaceTree(spaceId, initialLocale),
        ]);
        if (seq !== workspaceLoadSeqRef.current) return;
        if (!loadedSpace) {
          throw new Error("404: 知识空间未找到或您无权访问");
        }
        setSpace(loadedSpace);

        const preferredLocale =
          selectedLocaleRef.current ||
          loadedSpace.defaultLocale ||
          currentProject.defaultLocale ||
          "zh-CN";
        setTreeLocale(preferredLocale);

        // 若未传 locale 时目录树使用了与 space.defaultLocale 不同的默认语种，
        // 仅在必要时补一次请求（正常情况下后端已按 space.defaultLocale 投影）。
        const effectiveTree =
          !initialLocale &&
          treeRes.defaultLocale &&
          treeRes.defaultLocale !== preferredLocale
            ? await spaceService.getSpaceTree(spaceId, preferredLocale)
            : treeRes;
        if (seq !== workspaceLoadSeqRef.current) return;

        lastLoadedTreeLocaleRef.current = preferredLocale;
        setTreeNodes(effectiveTree.nodes);
        setAvailableLocales(
          collectTreeLocales(effectiveTree.nodes, effectiveTree.defaultLocale),
        );
        setStats(computeSpaceStatsFromTree(effectiveTree.nodes));

        // 回收站计数与非当前 Tab 数据不阻塞首屏渲染；权限与文档列表按 Tab 按需加载。
        void trashService
          .listSpaceTrash(spaceId)
          .then((trashList) => {
            if (seq === workspaceLoadSeqRef.current) {
              setTrashCount(spaceTrashCount(trashList));
            }
          })
          .catch(() => {});
      } catch (err) {
        if (seq !== workspaceLoadSeqRef.current) return;
        if (selectedDocumentIdRef.current && isSpaceMissingError(err)) {
          setSpaceAccessMasked(true);
          setError(null);
        } else {
          setError(viewErrorFrom(err));
        }
      } finally {
        if (seq === workspaceLoadSeqRef.current && !silent) setLoading(false);
      }
    },
    [spaceService, trashService, spaceId, currentProject.defaultLocale],
  );

  useEffect(() => {
    void loadWorkspaceData();
    return () => {
      workspaceLoadSeqRef.current += 1;
    };
  }, [loadWorkspaceData]);

  // 概览 Tab 按需加载文档列表（用于最近更新列表与统计口径补全）
  useEffect(() => {
    if (
      loading ||
      !space ||
      spaceAccessMasked ||
      activeTab !== "overview" ||
      docsLoadedSpaceRef.current === spaceId
    ) {
      return;
    }
    let live = true;
    void documentService
      .listDocuments(currentProject.id, { spaceId })
      .then((docsRes) => {
        if (!live) return;
        docsLoadedSpaceRef.current = spaceId;
        setDocuments(docsRes.documents);
        setStats(
          computeSpaceStatsFromTree(treeNodesRef.current, docsRes.documents),
        );
      })
      .catch(() => {
        if (live) {
          docsLoadedSpaceRef.current = null;
          setDocuments([]);
        }
      });
    return () => {
      live = false;
    };
  }, [
    loading,
    space,
    spaceAccessMasked,
    activeTab,
    spaceId,
    currentProject.id,
    documentService,
  ]);

  // 权限 Tab 按需加载权限策略与直接授权列表
  useEffect(() => {
    if (
      loading ||
      !space ||
      spaceAccessMasked ||
      activeTab !== "permissions" ||
      permsLoadedSpaceRef.current === spaceId
    ) {
      return;
    }
    let live = true;
    void spaceService
      .getSpacePermissions(currentProject.id, spaceId)
      .then((perms) => {
        if (!live) return;
        permsLoadedSpaceRef.current = spaceId;
        setPermMode(perms.mode);
        setPermGrants(perms.grants);
        setPermEtag(perms.etag);
        setDocExceptionsCount(perms.documentExceptionsCount);
        setPermView(perms.raw ?? null);
      })
      .catch(() => {
        if (live) permsLoadedSpaceRef.current = null;
      });
    return () => {
      live = false;
    };
  }, [
    loading,
    space,
    spaceAccessMasked,
    activeTab,
    spaceId,
    currentProject.id,
    spaceService,
  ]);

  const refreshTreeOnly = useCallback(
    async (overrideLocale?: string) => {
      const reqSeq = ++treeRefreshSeqRef.current;
      try {
        const targetLocale = overrideLocale ?? effectiveSpaceLocale;
        const needDocs = activeTabRef.current === "overview";
        const [treeRes, docsRes, trashList] = await Promise.all([
          spaceService.getSpaceTree(spaceId, targetLocale),
          needDocs
            ? documentService
                .listDocuments(currentProject.id, { spaceId })
                .catch(() => null)
            : Promise.resolve(null),
          trashService.listSpaceTrash(spaceId).catch(() => null),
        ]);
        if (reqSeq !== treeRefreshSeqRef.current) return;
        lastLoadedTreeLocaleRef.current = targetLocale;
        setTreeNodes(treeRes.nodes);
        setAvailableLocales(
          collectTreeLocales(treeRes.nodes, treeRes.defaultLocale),
        );
        setStats(computeSpaceStatsFromTree(treeRes.nodes, docsRes?.documents));
        if (docsRes) {
          setDocuments(docsRes.documents);
          docsLoadedSpaceRef.current = spaceId;
        } else {
          docsLoadedSpaceRef.current = null;
        }
        if (trashList) {
          setTrashCount(spaceTrashCount(trashList));
        }
        setTreeConflict(null);
      } catch (err) {
        if (reqSeq !== treeRefreshSeqRef.current) return;
        setActionFeedback(
          err instanceof Error ? err.message : "刷新目录树失败，请稍后重试",
        );
      }
    },
    [
      spaceService,
      documentService,
      trashService,
      spaceId,
      currentProject.id,
      effectiveSpaceLocale,
    ],
  );

  // 异步 ZIP 导入任务完成时自动刷新目录树
  useEffect(() => {
    const onImportDone = (event: Event) => {
      const detail = (event as CustomEvent<ImportCompletedDetail>).detail;
      if (detail?.spaceId && detail.spaceId !== spaceId) return;
      if (detail?.projectId && detail.projectId !== currentProject.id) return;
      void refreshTreeOnly();
    };
    window.addEventListener(IMPORT_COMPLETED_EVENT, onImportDone);
    return () =>
      window.removeEventListener(IMPORT_COMPLETED_EVENT, onImportDone);
  }, [spaceId, currentProject.id, refreshTreeOnly]);

  // 自动响应文档工作区会话的草稿/审校/治理/变体变更事件，保持目录树状态圆点与摘要同步
  useEffect(() => {
    return subscribeDocumentMutations((event) => {
      if (event.projectId !== currentProject.id) return;
      if (event.spaceId && event.spaceId !== spaceId) return;
      void refreshTreeOnly();
    });
  }, [currentProject.id, spaceId, refreshTreeOnly]);

  // 同空间切换语言时仅静默刷新目录树标题投影，不重新置 loading 卸载左树
  useEffect(() => {
    if (selectedLocale && selectedLocale !== treeLocale) {
      setTreeLocale(selectedLocale);
    }
    if (loading || !space || spaceAccessMasked) {
      return;
    }
    if (lastLoadedTreeLocaleRef.current === effectiveSpaceLocale) {
      return;
    }
    lastLoadedTreeLocaleRef.current = effectiveSpaceLocale;
    void refreshTreeOnly(effectiveSpaceLocale);
  }, [
    loading,
    space,
    spaceAccessMasked,
    selectedLocale,
    treeLocale,
    effectiveSpaceLocale,
    refreshTreeOnly,
  ]);

  // 初次进入 workspace 且未指定节点时，自动落位第一篇文档或第一个文件夹
  useEffect(() => {
    if (
      loading ||
      spaceAccessMasked ||
      activeTab !== "workspace" ||
      selectedDocumentId ||
      selectedFolderId
    ) {
      return;
    }
    if (treeNodes.length === 0) return;

    const firstDoc =
      treeNodes.find((n) => n.kind === "document" && n.documentId) ?? null;
    if (firstDoc?.documentId) {
      onSelectDocument(firstDoc.documentId, {
        locale: effectiveSpaceLocale,
        replace: true,
      });
      return;
    }
    const firstFolder = treeNodes.find((n) => n.kind === "folder") ?? null;
    if (firstFolder) {
      onSelectFolder(firstFolder.nodeId, {
        locale: effectiveSpaceLocale,
        replace: true,
      });
    }
  }, [
    loading,
    spaceAccessMasked,
    activeTab,
    selectedDocumentId,
    selectedFolderId,
    treeNodes,
    effectiveSpaceLocale,
    onSelectDocument,
    onSelectFolder,
  ]);

  const spaceDefaultLocale =
    space?.defaultLocale || currentProject.defaultLocale || "zh-CN";
  const spaceLocaleOptions = useMemo(
    () =>
      buildLocaleOptions([
        space?.defaultLocale,
        currentProject.defaultLocale,
        effectiveSpaceLocale,
        ...availableLocales,
      ]),
    [
      space?.defaultLocale,
      currentProject.defaultLocale,
      effectiveSpaceLocale,
      availableLocales,
    ],
  );

  const selectedTreeNode = useMemo(() => {
    if (selectedDocumentId) {
      return (
        treeNodes.find(
          (n) =>
            n.kind === "document" &&
            (n.documentId === selectedDocumentId ||
              n.nodeId === selectedDocumentId),
        ) ?? null
      );
    }
    if (selectedFolderId) {
      return (
        treeNodes.find(
          (n) => n.kind === "folder" && n.nodeId === selectedFolderId,
        ) ?? null
      );
    }
    return null;
  }, [treeNodes, selectedDocumentId, selectedFolderId]);

  const activeNodeId =
    selectedTreeNode?.nodeId ?? selectedFolderId ?? selectedDocumentId ?? null;

  const projectArchived = currentProject.status === "archived";
  const isArchived = space?.lifecycle === "archived";
  const isProjectAdministrator =
    !contractMode || currentProject.role === "administrator";
  const canAuthor =
    !projectArchived &&
    !isArchived &&
    (!contractMode || (space?.role !== undefined && space.role !== "viewer"));
  // ADR-061 D6: 整库导出与导入均仅限 Space 有效 Editor+（Viewer/Reviewer 隐藏）
  // 归档 Space 仍允许导出，但导入禁用并给出明确提示
  const effectiveSpaceRole = space?.role ?? currentProject.role;
  const canBulkExport = contractMode
    ? space?.role === "editor" || space?.role === "administrator"
    : effectiveSpaceRole !== "viewer" && effectiveSpaceRole !== "reviewer";
  const canImportSpace = canRoleImport(
    contractMode ? space?.role : effectiveSpaceRole,
    !contractMode,
  );
  const importDisabledReason = getSpaceImportDisabledReason({
    projectArchived,
    spaceArchived: isArchived,
  });

  // 直接移动 / 键盘排序：严格带强 If-Match，412 冲突时保留意图提示并允许一键刷新
  const handleDirectMove = useCallback(
    async (
      node: SpaceTreeNodeItem,
      parentNodeId: string | null,
      position: number,
      intentSummary: string,
    ) => {
      try {
        setTreeConflict(null);
        setActionFeedback(null);
        await spaceService.updateSpaceNode(
          spaceId,
          node.nodeId,
          { parentNodeId, position },
          node.etag,
        );
        await refreshTreeOnly();
        if (
          node.kind === "document" &&
          node.documentId === selectedDocumentId &&
          !dirtyBridgeRef.current?.isDirty()
        ) {
          setDocMetaVersion((v) => v + 1);
        }
        setActionFeedback(`已完成：${intentSummary}`);
      } catch (err) {
        const status = (err as { status?: number }).status;
        if (status === 412) {
          setTreeConflict({
            message:
              err instanceof Error
                ? err.message
                : "目录树已被其他人更新，当前操作已取消以防覆盖。",
            intentSummary,
          });
          return;
        }
        setActionFeedback(
          err instanceof Error
            ? err.message
            : "移动节点失败，请检查权限与层级限制",
        );
      }
    },
    [spaceService, spaceId, refreshTreeOnly],
  );

  // 权限和设置 Tab 的异步写处理器
  const handleArchiveSpace = async () => {
    const updated = await spaceService.archiveSpace(spaceId);
    setSpace(updated);
    await loadWorkspaceData(true);
    window.dispatchEvent(new CustomEvent("docfabric:spaces-changed"));
  };

  const handleUpdatePermMode = async (mode: "inherit" | "restricted") => {
    const res = await spaceService.updateSpacePermissionMode(
      currentProject.id,
      spaceId,
      mode,
      permEtag || space?.etag,
    );
    setPermMode(res.mode);
    setPermEtag(res.etag);
  };

  const handleAddDirectGrant = async (
    grant: Omit<SpaceDirectGrant, "id" | "grantedAt">,
  ) => {
    await spaceService.addSpaceDirectGrant(currentProject.id, spaceId, grant);
    const perms = await spaceService.getSpacePermissions(
      currentProject.id,
      spaceId,
    );
    setPermGrants(perms.grants);
    setPermEtag(perms.etag);
  };

  const handleRemoveDirectGrant = async (grantId: string) => {
    await spaceService.removeSpaceDirectGrant(
      currentProject.id,
      spaceId,
      grantId,
    );
    const perms = await spaceService.getSpacePermissions(
      currentProject.id,
      spaceId,
    );
    setPermGrants(perms.grants);
    setPermEtag(perms.etag);
  };

  // Document-only 直接授权降级视图（空间不可见但允许编辑具体文档）
  if (spaceAccessMasked && selectedDocumentId) {
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background">
        {!zenMode && (
          <div className="border-b border-border bg-muted/40 px-4 py-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <ConsoleIcon name="lock" size={14} className="text-primary" />
              <span>
                当前账号仅持有这篇文档的直接访问权限，无法加载所属空间的其余目录树。
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() =>
                requestWithDirtyGuard("返回知识空间列表", onBackToList)
              }
            >
              <ConsoleIcon name="arrow_back" size={13} />
              返回空间列表
            </Button>
          </div>
        )}
        <div className="min-h-0 flex-1 flex flex-col overflow-hidden">
          <React.Suspense
            fallback={
              <AsyncState
                state="loading"
                variant="page"
                loadingLabel="正在加载文档编辑器…"
              />
            }
          >
            <DocumentEditor
              documentId={selectedDocumentId}
              locale={selectedLocale || currentProject.defaultLocale || "zh-CN"}
              projectId={currentProject.id}
              demo={demo}
              scenario={routeQuery?.get("scenario") ?? ""}
              reviewIntent={reviewIntent}
              embeddedInWorkspace
              initialReviewMode={reviewMode}
              suspendAutoSave={pendingTransition !== null}
              spaceService={spaceService}
              writableSpaces={writableSpaces}
              projectRole={currentProject.role}
              projectArchived={currentProject.status === "archived"}
              dirtyBridgeRef={dirtyBridgeRef}
              onSelectLocale={(nextLoc, locate) =>
                requestWithDirtyGuard(`切换到语言 ${nextLoc}`, () =>
                  onSelectDocument(selectedDocumentId, {
                    locale: nextLoc,
                    reviewMode: locate?.reviewMode ?? reviewMode,
                    blockId: locate?.blockId,
                    referenceType: locate?.referenceType,
                    targetId: locate?.targetId,
                    anchor: locate?.anchor,
                    revision: locate?.revision,
                    view: locate?.view,
                  }),
                )
              }
              onDuplicated={(created: ReferenceDocument) => {
                if (onNavigateSpaceDoc) {
                  onNavigateSpaceDoc(
                    created.spaceId,
                    created.documentId,
                    created.variants[0]?.locale,
                  );
                }
              }}
            />
          </React.Suspense>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <AsyncState
        state="loading"
        variant="compact"
        loadingLabel="正在载入知识空间与目录树..."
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
              message: "载入知识空间失败",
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
            onClick: () => void loadWorkspaceData(),
          }}
        />
        <Button
          variant="outline"
          size="sm"
          type="button"
          onClick={onBackToList}
          className="mx-8 mb-6 self-start"
        >
          返回知识空间
        </Button>
      </div>
    );
  }

  const spaceIcon =
    space.id === "space-user-guide"
      ? "menu_book"
      : space.id === "space-dev-knowledge"
        ? "terminal"
        : space.id === "space-internal-rd"
          ? "account_tree"
          : "folder_shared";

  const handleChangeSpaceLocale = (nextLocale: string) => {
    if (!nextLocale || nextLocale === effectiveSpaceLocale) return;
    const applyLocale = () => {
      setTreeLocale(nextLocale);
      if (selectedDocumentId) {
        onSelectDocument(selectedDocumentId, {
          locale: nextLocale,
          reviewMode,
        });
      } else if (selectedFolderId) {
        onSelectFolder(selectedFolderId, { locale: nextLocale });
      } else if (activeTab !== "workspace") {
        onSelectTab(activeTab, { locale: nextLocale });
      } else {
        onSelectSpaceRoot({ locale: nextLocale });
      }
    };
    if (selectedDocumentId) {
      requestWithDirtyGuard(`切换到语言 ${nextLocale}`, applyLocale);
    } else {
      applyLocale();
    }
  };

  const selectedLocaleValue =
    spaceLocaleOptions.find(
      (opt) => opt.value.toLowerCase() === effectiveSpaceLocale.toLowerCase(),
    )?.value ?? effectiveSpaceLocale;

  const renderSpaceLocaleSelect = (size: "compact" | "default") => (
    <Select value={selectedLocaleValue} onValueChange={handleChangeSpaceLocale}>
      <SelectTrigger
        aria-label="切换知识库语言"
        data-testid="space-locale-select"
        className={
          size === "compact"
            ? "h-7 w-auto min-w-[7.5rem] max-w-[11rem] gap-1.5 px-2 text-xs"
            : "h-8 w-auto min-w-[8.5rem] max-w-[13rem] gap-1.5 px-2.5 text-xs"
        }
      >
        <ConsoleIcon
          name="language"
          size={13}
          className="shrink-0 text-muted-foreground"
        />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {spaceLocaleOptions.map((opt) => (
          <SelectItem key={opt.value} value={opt.value} className="text-xs">
            <span className="flex items-center gap-1.5">
              <span>{opt.label}</span>
              {opt.value.toLowerCase() === spaceDefaultLocale.toLowerCase() && (
                <span className="text-[10px] text-muted-foreground">默认</span>
              )}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  const handleAfterDocumentDeleted = (
    deletedDocumentId: string,
    strategy: ChildrenDeletionStrategy,
  ) => {
    const deletedNode = treeNodes.find(
      (n) =>
        n.kind === "document" &&
        (n.documentId === deletedDocumentId || n.nodeId === deletedDocumentId),
    );
    const affectedIds =
      strategy === "cascade" && deletedNode
        ? collectDescendantDocumentIds(treeNodes, deletedNode.nodeId)
        : new Set<string>([deletedDocumentId]);
    const nextDoc = computeNextDocumentAfterDelete(
      treeNodes,
      deletedDocumentId,
      strategy,
    );
    dirtyBridgeRef.current?.discardNow();
    void refreshTreeOnly();
    if (selectedDocumentId && affectedIds.has(selectedDocumentId)) {
      if (nextDoc) {
        onSelectDocument(nextDoc.documentId, {
          locale: nextDoc.locale ?? effectiveSpaceLocale,
          replace: true,
        });
      } else {
        onSelectSpaceRoot({ locale: effectiveSpaceLocale, replace: true });
      }
    }
  };

  const renderTreePanel = (options?: {
    className?: string;
    fullWidth?: boolean;
    resizable?: boolean;
  }) => (
    <SpaceTreePanel
      nodes={treeNodes}
      selectedNodeId={activeNodeId}
      activeLocale={effectiveSpaceLocale}
      canManageTree={canAuthor}
      canCreateDocument={canAuthor}
      canExportSubtree={canBulkExport}
      canImport={canImportSpace}
      importDisabledReason={importDisabledReason}
      onImportAtNode={(node) => {
        if (importDisabledReason) return;
        setMobileTreeOpen(false);
        setImportWizardState({ parentNodeId: node.nodeId });
      }}
      onUploadFiles={(parentNodeId) => {
        if (!canAuthor) return;
        setMobileTreeOpen(false);
        setUploadFilesState({ parentNodeId });
      }}
      onCreateBoard={(parentNodeId) => {
        if (!canAuthor) return;
        setMobileTreeOpen(false);
        setCreateBoardState({ parentNodeId });
      }}
      onExportSubtree={(node) => {
        setMobileTreeOpen(false);
        setExportScope({ rootNode: node });
      }}
      readOnlyHint={
        projectArchived
          ? "当前项目已归档，树结构与内容只读"
          : isArchived
            ? "当前空间已归档，冻结新建与结构变更"
            : "当前账号仅有只读权限"
      }
      treeConflict={treeConflict}
      actionFeedback={actionFeedback}
      onClearFeedback={() => {
        setActionFeedback(null);
        setTreeConflict(null);
      }}
      onRefreshTree={() => void refreshTreeOnly()}
      onSelectNode={(node) => {
        if (node.nodeId === activeNodeId && activeTab === "workspace") {
          setMobileTreeOpen(false);
          return;
        }
        requestWithDirtyGuard(
          node.kind === "document" ? "切换文档" : "切换目录文件夹",
          () => {
            setMobileTreeOpen(false);
            if (node.kind === "document" && node.documentId) {
              onSelectDocument(node.documentId, {
                locale: effectiveSpaceLocale,
              });
            } else {
              onSelectFolder(node.nodeId, { locale: effectiveSpaceLocale });
            }
          },
        );
      }}
      onCreateDocument={(parentNodeId) => {
        setMobileTreeOpen(false);
        setCreateDocParentId(parentNodeId);
      }}
      onCreateFolder={(parentNodeId) => {
        setMobileTreeOpen(false);
        setCreateFolderParentId(parentNodeId);
      }}
      onRenameFolder={(node) => {
        setMobileTreeOpen(false);
        setRenameFolderTarget(node);
      }}
      onRequestMoveModal={(node) => {
        setMobileTreeOpen(false);
        setMoveNodeTarget(node);
      }}
      onMoveNodeDirect={(node, parentNodeId, position, summary) =>
        void handleDirectMove(node, parentNodeId, position, summary)
      }
      onDeleteFolder={(node, hasChildren) => {
        setMobileTreeOpen(false);
        setDeleteFolderTarget({ node, hasChildren });
      }}
      onDeleteDocument={(node) => {
        setMobileTreeOpen(false);
        if (node.documentId) setDeleteDocTarget(node);
      }}
      trashCount={trashCount}
      onOpenTrash={() => {
        setMobileTreeOpen(false);
        requestWithDirtyGuard("进入空间回收站", () =>
          onSelectTab("trash", { locale: effectiveSpaceLocale }),
        );
      }}
      onOpenDocumentManager={() => {
        setMobileTreeOpen(false);
        handleTabChangeWithGuard("documents");
      }}
      onDuplicateDocument={(node) => {
        setMobileTreeOpen(false);
        if (node.documentId) setDuplicateDocTarget(node);
      }}
      onOpenReview={(node) => {
        if (!node.documentId) return;
        requestWithDirtyGuard("进入文档审阅视图", () => {
          setMobileTreeOpen(false);
          onSelectDocument(node.documentId!, {
            locale: effectiveSpaceLocale,
            reviewMode: true,
          });
        });
      }}
      onCopyDocumentLink={(node) => {
        if (!node.documentId) return;
        const link = `${window.location.origin}${window.location.pathname}#/projects/${encodeURIComponent(currentProject.id)}/spaces/${encodeURIComponent(space.id)}/docs/${encodeURIComponent(node.documentId)}?locale=${encodeURIComponent(effectiveSpaceLocale)}`;
        void copyTextToClipboard(link).then((ok) => {
          if (ok) setActionFeedback("已复制规范文档链接到剪贴板");
        });
      }}
      width={options?.fullWidth ? undefined : spaceTreeWidth}
      onWidthChange={options?.fullWidth ? undefined : setSpaceTreeWidth}
      fullWidth={options?.fullWidth ?? false}
      resizable={options?.resizable ?? true}
      className={options?.className}
    />
  );

  const treeToggleControl = (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="lg:hidden text-muted-foreground hover:text-foreground"
        aria-label="打开文档目录"
        title="打开文档目录"
        onClick={() => setMobileTreeOpen(true)}
        data-testid="workspace-mobile-tree-btn"
      >
        <ConsoleIcon name="panel_left_open" size={15} />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="hidden lg:inline-flex text-muted-foreground hover:text-foreground"
        aria-pressed={!treeCollapsed}
        aria-label={treeCollapsed ? "展开目录树" : "收起目录树"}
        title={treeCollapsed ? "展开目录树" : "收起目录树"}
        onClick={() => setTreeCollapsed(!treeCollapsed)}
        data-testid="workspace-toggle-tree-btn"
      >
        <ConsoleIcon
          name={treeCollapsed ? "panel_left_open" : "panel_left_close"}
          size={15}
        />
      </Button>
    </>
  );

  const handleBackToListWithGuard = () => {
    requestWithDirtyGuard("返回知识空间", () => {
      if (settingsLeaveCheck.current?.() !== false) onBackToList();
    });
  };

  const handleTabChangeWithGuard = (tab: SpaceWorkspaceTab) => {
    if (tab === activeTab) return;
    requestWithDirtyGuard(`切换到「${tab}」`, () => {
      if (settingsLeaveCheck.current?.() !== false) {
        onSelectTab(tab, { locale: effectiveSpaceLocale });
      }
    });
  };

  const workspaceTabs = [
    {
      id: "workspace" as const,
      label: "文档工作区",
      icon: "account_tree",
      count: treeNodes.length,
      testId: "space-tab-workspace",
    },
    {
      id: "documents" as const,
      label: "文档管理",
      icon: "fact_check",
      count: stats.totalDocs,
      testId: "space-tab-documents",
    },
    {
      id: "overview" as const,
      label: "概览",
      icon: "space_dashboard",
      testId: "space-tab-overview",
    },
    {
      id: "permissions" as const,
      label: "权限",
      icon: "shield",
      testId: "space-tab-permissions",
    },
    {
      id: "settings" as const,
      label: "设置",
      icon: "settings",
      testId: "space-tab-settings",
    },
    {
      id: "trash" as const,
      label: "回收站",
      icon: "delete",
      count: trashCount,
      testId: "space-tab-trash",
    },
  ];

  return (
    <div className="console-page console-management flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      {/* 空间顶部页头：workspace 态折叠为 44px 单行紧凑栏，其余 4 个 Tab 保留完整 DetailHeader + DetailTabs；专注模式下全链路隐藏 */}
      {!zenMode &&
        (activeTab === "workspace" ? (
          <section aria-label="空间工作区导航栏" className="shrink-0">
            <header
              data-testid="space-compact-header"
              className="flex min-h-11 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border bg-surface px-3 py-1.5 sm:h-11 sm:flex-nowrap sm:py-0 lg:px-4"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="返回知识空间"
                  title="返回知识空间"
                  onClick={handleBackToListWithGuard}
                  data-testid="workspace-back-btn"
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                >
                  <ConsoleIcon name="arrow_back" size={15} />
                </Button>
                <div
                  aria-hidden="true"
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-md border",
                    isArchived
                      ? "border-border bg-secondary text-muted-foreground"
                      : "border-primary/25 bg-accent text-primary",
                  )}
                >
                  <ConsoleIcon name={spaceIcon} size={14} />
                </div>
                <h1
                  ref={headingRef}
                  tabIndex={-1}
                  title={space.name}
                  className="min-w-0 truncate text-sm font-semibold text-foreground outline-none"
                >
                  {space.name}
                </h1>
                {isArchived ? (
                  <StatusBadge tone="neutral" className="shrink-0">
                    已归档
                  </StatusBadge>
                ) : (
                  <StatusBadge tone="success" className="shrink-0">
                    活跃
                  </StatusBadge>
                )}
              </div>

              <div className="flex w-full min-w-0 shrink items-center justify-end gap-1.5 sm:w-auto sm:shrink-0 xl:gap-2">
                {renderSpaceLocaleSelect("compact")}
                {canImportSpace && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={Boolean(importDisabledReason)}
                    aria-label="导入文档"
                    title={
                      importDisabledReason ??
                      "导入 Markdown / Word / 压缩包 / DocFabric 原生包（.dfpkg）"
                    }
                    data-testid="space-import-btn"
                    onClick={() => setImportWizardState({ parentNodeId: null })}
                    className="h-7 shrink-0 gap-1 px-2 whitespace-nowrap"
                  >
                    <ConsoleIcon name="file_upload" size={13} />
                    <span className="hidden xl:inline">导入文档</span>
                    <span className="xl:hidden">导入</span>
                  </Button>
                )}
                {canBulkExport && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    aria-label="导出知识库"
                    title="导出知识库"
                    data-testid="space-export-btn"
                    onClick={() => setExportScope({ rootNode: null })}
                    className="h-7 shrink-0 gap-1 px-2 whitespace-nowrap"
                  >
                    <ConsoleIcon name="download" size={13} />
                    <span className="hidden xl:inline">导出知识库</span>
                    <span className="xl:hidden">导出</span>
                  </Button>
                )}
                <nav
                  aria-label="知识空间工作区切换"
                  data-testid="space-compact-tabs"
                  className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto rounded-lg border border-border bg-muted/40 p-0.5 sm:flex-initial"
                >
                  {workspaceTabs.map((tab) => {
                    const active = activeTab === tab.id;
                    return (
                      <Button
                        key={tab.id}
                        type="button"
                        variant={active ? "secondary" : "ghost"}
                        size="xs"
                        aria-current={active ? "page" : undefined}
                        onClick={() => handleTabChangeWithGuard(tab.id)}
                        data-testid={`space-tab-${tab.id}`}
                        className={cn(
                          "h-7 shrink-0 gap-1 rounded-md px-1.5 text-xs whitespace-nowrap xl:gap-1.5 xl:px-2",
                          active
                            ? "bg-surface font-semibold text-primary shadow-xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {tab.icon && (
                          <ConsoleIcon
                            name={tab.icon}
                            size={13}
                            className="hidden xl:inline-flex"
                          />
                        )}
                        <span>{tab.label}</span>
                        {tab.count !== undefined && (
                          <StatusBadge
                            tone={active ? "accent" : "neutral"}
                            className="px-1 py-0 font-mono text-[10px] leading-4"
                          >
                            {tab.count}
                          </StatusBadge>
                        )}
                      </Button>
                    );
                  })}
                </nav>
              </div>
            </header>
          </section>
        ) : (
          <div className="shrink-0 border-b border-border bg-surface px-4 py-3 lg:px-6 space-y-3">
            <DetailHeader
              projectName={currentProject.name}
              parentLabel="知识空间"
              currentLabel={space.name}
              hideBreadcrumb
              onBack={handleBackToListWithGuard}
              backLabel="返回知识空间"
              icon={spaceIcon}
              archived={isArchived}
              title={space.name}
              headingRef={headingRef}
              badges={
                <>
                  {isArchived ? (
                    <StatusBadge tone="neutral">已归档</StatusBadge>
                  ) : (
                    <StatusBadge tone="success">活跃</StatusBadge>
                  )}
                  <CopyableId value={space.id} label="空间 ID" />
                </>
              }
              description={space.description || undefined}
              meta={
                <>
                  <span>{stats.totalDocs} 篇文档</span>
                  <span aria-hidden="true">·</span>
                  <span>{stats.folderCount} 个文件夹</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    默认语言：
                    {space.defaultLocale ??
                      (space.defaultLocale === null ? "跟随项目" : "—")}
                  </span>
                </>
              }
              actions={
                <div className="flex flex-wrap items-center gap-2">
                  {renderSpaceLocaleSelect("default")}
                  {canImportSpace && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={Boolean(importDisabledReason)}
                      title={
                        importDisabledReason ??
                        "导入 Markdown / Word / 压缩包 / DocFabric 原生包（.dfpkg）"
                      }
                      data-testid="space-detail-import-btn"
                      onClick={() =>
                        setImportWizardState({ parentNodeId: null })
                      }
                    >
                      <ConsoleIcon name="file_upload" size={14} />
                      导入文档
                    </Button>
                  )}
                  {canBulkExport && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="space-detail-export-btn"
                      onClick={() => setExportScope({ rootNode: null })}
                    >
                      <ConsoleIcon name="download" size={14} />
                      导出知识库
                    </Button>
                  )}
                </div>
              }
            />

            <DetailTabs
              ariaLabel="知识空间工作区切换"
              activeTab={activeTab}
              onChange={handleTabChangeWithGuard}
              tabs={workspaceTabs}
            />
          </div>
        ))}

      {/* 主内容区 */}
      {activeTab === "workspace" ? (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* >=1024px 桌面端可折叠且可调宽左树 */}
          {!zenMode && !treeCollapsed && (
            <div className="hidden lg:flex h-full min-h-0 shrink-0">
              {renderTreePanel({ resizable: true })}
            </div>
          )}

          {/* <1024px 移动/平板端抽屉目录树 */}
          <Sheet open={mobileTreeOpen} onOpenChange={setMobileTreeOpen}>
            <SheetContent
              {...treeDrawerFocus}
              side="left"
              aria-describedby={undefined}
              showCloseButton={false}
              className="lg:hidden w-[88vw] max-w-sm p-0 flex flex-col"
            >
              <SheetTitle className="sr-only">空间文档目录树</SheetTitle>
              <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
                <span className="text-xs font-semibold text-foreground">
                  {space.name} · 文档目录
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="关闭文档目录"
                  onClick={() => setMobileTreeOpen(false)}
                >
                  <ConsoleIcon name="close" size={16} />
                </Button>
              </div>
              <div className="min-h-0 flex-1 overflow-hidden">
                {renderTreePanel({
                  fullWidth: true,
                  resizable: false,
                  className: "w-full border-r-0",
                })}
              </div>
            </SheetContent>
          </Sheet>

          {/* 右侧主画布 */}
          <main className="min-w-0 min-h-0 flex-1 flex flex-col overflow-hidden bg-background">
            {selectedDocumentId && selectedTreeNode?.documentKind === "file" ? (
              reviewMode ? (
                <FileReviewView
                  key={`${selectedDocumentId}:review:${docMetaVersion}`}
                  documentId={selectedDocumentId}
                  space={space}
                  canEdit={canAuthor}
                  canReview={
                    currentProject.role === "administrator" ||
                    currentProject.role === "reviewer" ||
                    space.role === "administrator" ||
                    space.role === "reviewer"
                  }
                  isArchivedContext={
                    currentProject.status === "archived" ||
                    space.lifecycle === "archived"
                  }
                  initialRevision={(() => {
                    const raw = routeQuery?.get("revision");
                    const num = raw ? Number(raw) : NaN;
                    return Number.isInteger(num) && num > 0 ? num : undefined;
                  })()}
                  initialView={
                    routeQuery?.get("view") === "full" ? "full" : "diff"
                  }
                  leftToolbarSlot={treeToggleControl}
                  onBackToDetail={() =>
                    onSelectDocument(selectedDocumentId, { reviewMode: false })
                  }
                  onEditorialUpdated={() => {
                    setDocMetaVersion((v) => v + 1);
                    void refreshTreeOnly();
                  }}
                />
              ) : (
                <FileDocumentView
                  key={`${selectedDocumentId}:${docMetaVersion}`}
                  documentId={selectedDocumentId}
                  space={space}
                  canEdit={canAuthor}
                  canReview={
                    currentProject.role === "administrator" ||
                    currentProject.role === "reviewer" ||
                    space.role === "administrator" ||
                    space.role === "reviewer"
                  }
                  projectArchived={currentProject.status === "archived"}
                  defaultLocale={effectiveSpaceLocale}
                  leftToolbarSlot={treeToggleControl}
                  onMetadataUpdated={() => {
                    setDocMetaVersion((v) => v + 1);
                    void refreshTreeOnly();
                  }}
                  onOpenReview={(opts) =>
                    onSelectDocument(selectedDocumentId, {
                      reviewMode: true,
                      revision: opts?.revision,
                      view: opts?.view,
                    })
                  }
                  onConvertedToOnlineDoc={(newDocId, nextLocale) => {
                    void refreshTreeOnly();
                    onSelectDocument(newDocId, { locale: nextLocale });
                  }}
                  onOpenMoveModal={
                    canAuthor && selectedTreeNode
                      ? () => setMoveNodeTarget(selectedTreeNode)
                      : undefined
                  }
                  onDeleteFile={
                    canAuthor && selectedTreeNode
                      ? () => setDeleteDocTarget(selectedTreeNode)
                      : undefined
                  }
                />
              )
            ) : selectedDocumentId &&
              selectedTreeNode?.documentKind === "board" ? (
              <BoardDocumentView
                key={`${selectedDocumentId}:${reviewMode ? "review" : "view"}:${docMetaVersion}`}
                documentId={selectedDocumentId}
                space={space}
                canEdit={canAuthor}
                canReview={
                  !projectArchived &&
                  !isArchived &&
                  (currentProject.role === "administrator" ||
                    currentProject.role === "reviewer")
                }
                projectArchived={projectArchived}
                initialReviewMode={reviewMode}
                dirtyBridgeRef={dirtyBridgeRef}
                leftToolbarSlot={treeToggleControl}
                onMetadataUpdated={() => {
                  setDocMetaVersion((v) => v + 1);
                  void refreshTreeOnly();
                }}
                onOpenMoveModal={
                  canAuthor && selectedTreeNode
                    ? () => setMoveNodeTarget(selectedTreeNode)
                    : undefined
                }
                onDuplicateBoard={
                  canAuthor && selectedTreeNode
                    ? () => setDuplicateDocTarget(selectedTreeNode)
                    : undefined
                }
                onDeleteBoard={
                  canAuthor && selectedTreeNode
                    ? () => setDeleteDocTarget(selectedTreeNode)
                    : undefined
                }
              />
            ) : selectedDocumentId ? (
              <React.Suspense
                fallback={
                  <AsyncState
                    state="loading"
                    variant="page"
                    loadingLabel="正在加载文档编辑器…"
                  />
                }
              >
                <DocumentEditor
                  key={`${selectedDocumentId}:${effectiveSpaceLocale}:${reviewMode ? "review" : "edit"}:${docMetaVersion}`}
                  documentId={selectedDocumentId}
                  locale={effectiveSpaceLocale}
                  projectId={currentProject.id}
                  demo={demo}
                  scenario={routeQuery?.get("scenario") ?? ""}
                  reviewIntent={reviewIntent}
                  embeddedInWorkspace
                  initialReviewMode={reviewMode}
                  suspendAutoSave={pendingTransition !== null}
                  spaceService={spaceService}
                  trashService={trashService}
                  writableSpaces={writableSpaces}
                  projectRole={currentProject.role}
                  projectArchived={currentProject.status === "archived"}
                  dirtyBridgeRef={dirtyBridgeRef}
                  leftToolbarSlot={treeToggleControl}
                  onSelectLocale={(nextLocale, locate) =>
                    requestWithDirtyGuard(`切换到语言 ${nextLocale}`, () =>
                      onSelectDocument(selectedDocumentId, {
                        locale: nextLocale,
                        reviewMode: locate?.reviewMode ?? reviewMode,
                        blockId: locate?.blockId,
                        referenceType: locate?.referenceType,
                        targetId: locate?.targetId,
                        anchor: locate?.anchor,
                        revision: locate?.revision,
                        view: locate?.view,
                      }),
                    )
                  }
                  onOpenMoveModal={
                    canAuthor && selectedTreeNode
                      ? () => setMoveNodeTarget(selectedTreeNode)
                      : undefined
                  }
                  onDocumentDeleted={(deletedId, _result, strategy) =>
                    handleAfterDocumentDeleted(deletedId, strategy)
                  }
                  onDuplicated={(created) => {
                    void refreshTreeOnly();
                    const nextLoc =
                      created.variants.find(
                        (v) => v.locale === effectiveSpaceLocale,
                      )?.locale ??
                      created.variants[0]?.locale ??
                      effectiveSpaceLocale;
                    if (created.spaceId === space.id) {
                      onSelectDocument(created.documentId, { locale: nextLoc });
                    } else if (onNavigateSpaceDoc) {
                      onNavigateSpaceDoc(
                        created.spaceId,
                        created.documentId,
                        nextLoc,
                      );
                    }
                  }}
                />
              </React.Suspense>
            ) : selectedTreeNode?.kind === "folder" ? (
              <SpaceFolderView
                space={space}
                folder={selectedTreeNode}
                allNodes={treeNodes}
                activeLocale={effectiveSpaceLocale}
                availableLocales={availableLocales}
                canManageTree={canAuthor}
                leftToolbarSlot={treeToggleControl}
                onSelectRoot={() =>
                  onSelectSpaceRoot({ locale: effectiveSpaceLocale })
                }
                onSelectNode={(node) => {
                  if (node.kind === "document" && node.documentId) {
                    onSelectDocument(node.documentId, {
                      locale: effectiveSpaceLocale,
                    });
                  } else {
                    onSelectFolder(node.nodeId, {
                      locale: effectiveSpaceLocale,
                    });
                  }
                }}
                onCreateDocumentInFolder={(folderId) =>
                  setCreateDocParentId(folderId)
                }
                onUploadFilesToFolder={(folderId) =>
                  setUploadFilesState({ parentNodeId: folderId })
                }
                onCreateBoardInFolder={(folderId) =>
                  setCreateBoardState({ parentNodeId: folderId })
                }
                onCreateSubfolder={(folderId) =>
                  setCreateFolderParentId(folderId)
                }
                onRenameFolder={(folder) => setRenameFolderTarget(folder)}
                onMoveFolder={(folder) => setMoveNodeTarget(folder)}
                onDeleteFolder={(folder) => {
                  const hasChildren = treeNodes.some(
                    (n) => n.parentNodeId === folder.nodeId,
                  );
                  setDeleteFolderTarget({ node: folder, hasChildren });
                }}
                onOpenFolderBulkManage={(folderId) => {
                  requestWithDirtyGuard("进入目录批量管理", () => {
                    if (settingsLeaveCheck.current?.() !== false) {
                      onSelectTab("documents", {
                        locale: effectiveSpaceLocale,
                        subtree: folderId,
                      });
                    }
                  });
                }}
              />
            ) : (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <div className="editor-actionbar">
                  {treeToggleControl}
                  <span
                    className="mx-1 h-4 w-px bg-border"
                    aria-hidden="true"
                  />
                  <span className="text-xs text-muted-foreground">
                    空间工作区
                  </span>
                </div>
                <div className="flex flex-1 items-center justify-center p-6">
                  <Card className="max-w-lg w-full gap-3 p-6 text-center shadow-xs">
                    <div className="mx-auto flex size-12 items-center justify-center rounded-xl bg-accent text-primary">
                      <ConsoleIcon name="folder_open" size={24} />
                    </div>
                    <div className="space-y-1">
                      <h2 className="text-base font-semibold text-foreground">
                        {treeNodes.length === 0
                          ? "当前知识空间尚未创建内容"
                          : "请从左侧目录树选择文档或文件夹"}
                      </h2>
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        在统一单父级空间树中，文件夹与文档均可承载层级结构；每篇文档仅存在于所属空间的单一节点位置。
                      </p>
                    </div>
                    {canAuthor && (
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => setCreateDocParentId(null)}
                        >
                          <ConsoleIcon name="add" size={14} />
                          新建文档
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setCreateFolderParentId(null)}
                        >
                          <ConsoleIcon name="create_new_folder" size={14} />
                          新建文件夹
                        </Button>
                        {canImportSpace && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={Boolean(importDisabledReason)}
                            title={
                              importDisabledReason ??
                              "导入 Markdown / Word / 压缩包 / DocFabric 原生包（.dfpkg）"
                            }
                            data-testid="space-empty-import-btn"
                            onClick={() =>
                              setImportWizardState({ parentNodeId: null })
                            }
                          >
                            <ConsoleIcon name="file_upload" size={14} />
                            导入文档
                          </Button>
                        )}
                      </div>
                    )}
                  </Card>
                </div>
              </div>
            )}
          </main>
        </div>
      ) : (
        <main className="flex-1 overflow-y-auto bg-muted/20 p-4 lg:p-6">
          <div className="console-container pb-6">
            {activeTab === "documents" && (
              <React.Suspense
                fallback={
                  <AsyncState
                    state="loading"
                    variant="compact"
                    loadingLabel="正在加载空间文档管理…"
                  />
                }
              >
                <SpaceDocumentsTab
                  currentProject={currentProject}
                  space={space}
                  treeNodes={treeNodes}
                  stats={stats}
                  availableLocales={availableLocales}
                  effectiveLocale={effectiveSpaceLocale}
                  canAuthor={canAuthor}
                  initialSubtreeRootNodeId={initialSubtreeRootNodeId}
                  projectAiSettings={projectAiSettings}
                  documentService={documentService}
                  demo={demo}
                  onOpenDocument={(docId, opts) => {
                    onSelectDocument(docId, {
                      locale: opts?.locale ?? effectiveSpaceLocale,
                      reviewMode: opts?.reviewMode,
                      revision: opts?.revision,
                    });
                  }}
                  onOpenFolder={(folderId) => onSelectFolder(folderId)}
                  onCreateDocument={
                    canAuthor ? () => setCreateDocParentId(null) : undefined
                  }
                  onSpaceMutated={() => {
                    invalidateHttpCache({ projectId: currentProject.id });
                    void refreshTreeOnly();
                  }}
                />
              </React.Suspense>
            )}
            {activeTab === "overview" && (
              <SpaceOverviewTab
                space={space}
                stats={stats}
                treeNodes={treeNodes}
                documents={documents}
                contractMode={contractMode}
                onNavigateTab={(tab) =>
                  onSelectTab(tab, { locale: effectiveSpaceLocale })
                }
                onOpenDocument={(docId) => {
                  onSelectTab("workspace", { locale: effectiveSpaceLocale });
                  onSelectDocument(docId, { locale: effectiveSpaceLocale });
                }}
                onCreateDocument={
                  canAuthor ? () => setCreateDocParentId(null) : undefined
                }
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
                initialPermissionView={permView}
              />
            )}
            {activeTab === "settings" && (
              <SpaceSettingsTab
                space={space}
                service={spaceService}
                projectLocale={currentProject.defaultLocale}
                projectArchived={projectArchived}
                isProjectAdministrator={isProjectAdministrator}
                onApplySpace={(updated) => {
                  setSpace(updated);
                  window.dispatchEvent(
                    new CustomEvent("docfabric:spaces-changed"),
                  );
                }}
                onArchiveSpace={handleArchiveSpace}
                onSpaceDeleted={() => {
                  window.dispatchEvent(
                    new CustomEvent("docfabric:spaces-changed"),
                  );
                  onBackToList();
                }}
                onLeaveCheck={registerSettingsLeaveCheck}
              />
            )}
            {activeTab === "trash" && (
              <SpaceTrashTab
                spaceId={space.id}
                spaceName={space.name}
                canWrite={canAuthor}
                readOnlyHint={
                  projectArchived
                    ? "当前项目已归档，回收站只读。"
                    : isArchived
                      ? "当前空间已归档，回收站只读。"
                      : "当前账号仅有只读权限，无法还原或彻底删除。"
                }
                trashService={trashService}
                onTrashChanged={setTrashCount}
                onRestoredDocument={() => {
                  void refreshTreeOnly();
                }}
              />
            )}
          </div>
        </main>
      )}

      {/* Dirty Guard Modal：严禁静默丢失未保存草稿 */}
      {pendingTransition && (
        <ModalDialog
          label="未保存的草稿更改"
          title="存在未保存的文档更改"
          titleAction={
            <HelpTip
              label="查看待执行操作"
              side="bottom"
              content={`即将执行「${pendingTransition.label}」。请先选择如何处理当前未保存的草稿内容：`}
            />
          }
          layout="panel"
          size="md"
          onClose={() => {
            if (!dirtySaving) setPendingTransition(null);
          }}
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                disabled={dirtySaving}
                onClick={() => setPendingTransition(null)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={dirtySaving}
                onClick={() => {
                  const action = pendingTransition.run;
                  setPendingTransition(null);
                  allowNextLeaveRef.current = true;
                  dirtyBridgeRef.current?.discardNow();
                  action();
                }}
                data-testid="dirty-guard-discard-btn"
              >
                放弃未保存修改并切换
              </Button>
              <Button
                type="button"
                variant="default"
                disabled={dirtySaving}
                onClick={() => {
                  const action = pendingTransition.run;
                  setDirtySaving(true);
                  void (async () => {
                    const savedOk = await dirtyBridgeRef.current?.saveNow();
                    setDirtySaving(false);
                    setPendingTransition(null);
                    if (savedOk) {
                      action();
                    }
                  })();
                }}
                data-testid="dirty-guard-save-btn"
              >
                {dirtySaving ? "保存中…" : "保存并切换"}
              </Button>
            </>
          }
        >
          <Alert variant="warning">
            <ConsoleIcon name="warning" size={16} />
            <AlertDescription>
              {dirtyBridgeRef.current?.getBlockReason?.() ||
                "系统已拦截本次跳转，避免未保存草稿静默丢失；保存或显式放弃后再继续。"}
            </AlertDescription>
          </Alert>
        </ModalDialog>
      )}

      {/* 弹窗：新建文档 / 文件夹操作 / 复制文档 */}
      {createDocParentId !== undefined && canAuthor && (
        <CreateDocumentModal
          projectId={currentProject.id}
          spaces={[space]}
          defaultSpaceId={space.id}
          lockSpace
          defaultParentNodeId={createDocParentId}
          service={documentService}
          onClose={() => setCreateDocParentId(undefined)}
          onSuccess={(newDoc) => {
            setCreateDocParentId(undefined);
            void refreshTreeOnly();
            const targetLocale =
              newDoc.locales[0] ||
              newDoc.variants[0]?.locale ||
              effectiveSpaceLocale;
            onSelectTab("workspace", { locale: targetLocale });
            onSelectDocument(newDoc.id, {
              locale: targetLocale,
            });
          }}
        />
      )}

      {createFolderParentId !== undefined && canAuthor && (
        <CreateFolderModal
          spaceId={space.id}
          nodes={treeNodes}
          defaultParentNodeId={createFolderParentId}
          defaultLocale={space.defaultLocale ?? undefined}
          availableLocales={availableLocales}
          spaceService={spaceService}
          onClose={() => setCreateFolderParentId(undefined)}
          onSuccess={(created) => {
            setCreateFolderParentId(undefined);
            void refreshTreeOnly();
            onSelectTab("workspace", { locale: effectiveSpaceLocale });
            onSelectFolder(created.nodeId, { locale: effectiveSpaceLocale });
          }}
        />
      )}

      {renameFolderTarget && (
        <RenameFolderModal
          spaceId={space.id}
          folder={renameFolderTarget}
          defaultLocale={space.defaultLocale ?? undefined}
          availableLocales={availableLocales}
          spaceService={spaceService}
          onClose={() => setRenameFolderTarget(null)}
          onRefreshTree={() => refreshTreeOnly()}
          onSuccess={() => {
            setRenameFolderTarget(null);
            void refreshTreeOnly();
          }}
        />
      )}

      {moveNodeTarget && (
        <MoveNodeModal
          spaceId={space.id}
          node={moveNodeTarget}
          nodes={treeNodes}
          spaceService={spaceService}
          onClose={() => setMoveNodeTarget(null)}
          onRefreshTree={() => refreshTreeOnly()}
          onSuccess={() => {
            const movedSelectedDoc =
              moveNodeTarget.kind === "document" &&
              moveNodeTarget.documentId === selectedDocumentId;
            setMoveNodeTarget(null);
            void refreshTreeOnly();
            if (movedSelectedDoc && !dirtyBridgeRef.current?.isDirty()) {
              setDocMetaVersion((v) => v + 1);
            }
          }}
        />
      )}

      {deleteFolderTarget && (
        <DeleteFolderModal
          spaceId={space.id}
          folder={deleteFolderTarget.node}
          hasVisibleChildren={deleteFolderTarget.hasChildren}
          spaceService={spaceService}
          onClose={() => setDeleteFolderTarget(null)}
          onRefreshTree={() => refreshTreeOnly()}
          onSuccess={() => {
            const removedId = deleteFolderTarget.node.nodeId;
            setDeleteFolderTarget(null);
            void refreshTreeOnly();
            if (selectedFolderId === removedId) {
              onSelectSpaceRoot({ locale: effectiveSpaceLocale });
            }
          }}
        />
      )}

      {deleteDocTarget && deleteDocTarget.documentId && (
        <DeleteDocumentModal
          open
          documentId={deleteDocTarget.documentId}
          documentTitle={
            deleteDocTarget.displayTitle ?? deleteDocTarget.name ?? "未命名文档"
          }
          slug={deleteDocTarget.slug}
          locales={deleteDocTarget.variants.map((v) => v.locale)}
          hasHistory={deleteDocTarget.variants.some(
            (v) => v.approvedRevision !== null || v.reviewRevision !== null,
          )}
          loadLatestEtag={() =>
            editorService
              .getDocument(deleteDocTarget.documentId!)
              .then((res) => res.etag)
          }
          trashService={trashService}
          onClose={() => setDeleteDocTarget(null)}
          onDeleted={(_res, strategy) => {
            const docId = deleteDocTarget.documentId!;
            const docTitle =
              deleteDocTarget.displayTitle ?? deleteDocTarget.name ?? "文档";
            setDeleteDocTarget(null);
            toast.success(`已将文档「${docTitle}」移入空间回收站`);
            handleAfterDocumentDeleted(docId, strategy);
          }}
        />
      )}

      {duplicateDocTarget && duplicateDocTarget.documentId && (
        <DuplicateDocumentModal
          projectId={currentProject.id}
          documentId={duplicateDocTarget.documentId}
          sourceTitle={
            duplicateDocTarget.displayTitle ??
            duplicateDocTarget.name ??
            "未命名文档"
          }
          sourceSpaceId={space.id}
          sourceParentNodeId={duplicateDocTarget.parentNodeId}
          currentLocale={effectiveSpaceLocale}
          variantLocales={
            duplicateDocTarget.variants.length > 0
              ? duplicateDocTarget.variants.map((v) => v.locale)
              : [effectiveSpaceLocale]
          }
          editorService={editorService}
          spaceService={spaceService}
          writableSpaces={writableSpaces}
          onClose={() => setDuplicateDocTarget(null)}
          onDuplicated={(created) => {
            setDuplicateDocTarget(null);
            void refreshTreeOnly();
            const nextLoc =
              created.variants.find((v) => v.locale === effectiveSpaceLocale)
                ?.locale ??
              created.variants[0]?.locale ??
              effectiveSpaceLocale;
            if (created.spaceId === space.id) {
              onSelectDocument(created.documentId, { locale: nextLoc });
            } else if (onNavigateSpaceDoc) {
              onNavigateSpaceDoc(created.spaceId, created.documentId, nextLoc);
            }
          }}
        />
      )}

      {exportScope && canBulkExport && (
        <ExportSpaceModal
          projectId={currentProject.id}
          projectName={currentProject.name}
          spaceId={space.id}
          spaceName={space.name}
          spaceCoverImageAssetId={space.coverImageAssetId ?? null}
          defaultLocale={effectiveSpaceLocale}
          availableLocales={availableLocales}
          rootNode={exportScope.rootNode}
          demo={demo}
          onClose={() => setExportScope(null)}
        />
      )}

      {importWizardState && canImportSpace && !importDisabledReason && (
        <ImportSpaceWizardModal
          projectId={currentProject.id}
          spaces={[space]}
          defaultSpaceId={space.id}
          lockSpace
          defaultParentNodeId={importWizardState.parentNodeId}
          initialTreeNodes={treeNodes}
          demo={demo}
          spaceService={spaceService}
          onClose={() => setImportWizardState(null)}
          onSingleImported={() => {
            void refreshTreeOnly();
          }}
          onNavigateDocument={(_spcId, docId, loc) => {
            onSelectTab("workspace", { locale: loc });
            onSelectDocument(docId, { locale: loc });
          }}
        />
      )}

      {uploadFilesState && canAuthor && (
        <FileUploadDialog
          open
          spaceId={space.id}
          parentNodeId={uploadFilesState.parentNodeId}
          parentLabel={
            uploadFilesState.parentNodeId
              ? nodeLabel(
                  treeNodes.find(
                    (n) => n.nodeId === uploadFilesState.parentNodeId,
                  ) ?? {
                    nodeId: uploadFilesState.parentNodeId,
                    kind: "folder",
                    parentNodeId: null,
                    position: 1,
                    etag: "",
                    name: "所选位置",
                    documentId: null,
                    ownerUserId: null,
                    displayTitle: "所选位置",
                    missingRequestedLocale: false,
                    editorialState: null,
                    variants: [],
                  },
                )
              : space.name
          }
          onClose={() => setUploadFilesState(null)}
          onUploaded={(created) => {
            void refreshTreeOnly();
            if (created.length === 1 && created[0]?.documentId) {
              setUploadFilesState(null);
              onSelectDocument(created[0].documentId, {
                locale: effectiveSpaceLocale,
              });
            }
          }}
        />
      )}

      {createBoardState && canAuthor && (
        <CreateBoardDialog
          space={space}
          parentNodeId={createBoardState.parentNodeId}
          parentNode={
            createBoardState.parentNodeId
              ? (treeNodes.find(
                  (n) => n.nodeId === createBoardState.parentNodeId,
                ) ?? null)
              : null
          }
          onClose={() => setCreateBoardState(null)}
          onCreated={(newDocId) => {
            setCreateBoardState(null);
            void refreshTreeOnly();
            onSelectDocument(newDocId, { locale: effectiveSpaceLocale });
          }}
        />
      )}
    </div>
  );
};
