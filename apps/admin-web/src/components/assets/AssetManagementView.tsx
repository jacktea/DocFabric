import React, { useState, useEffect, useMemo, useRef } from "react";
import type { Project } from "../../types.ts";
import type {
  AssetCitation,
  AssetQueryItem,
  AssetService,
  AssetVersion,
  CoreAssetFolderSummary,
  CoreAssetImageInfo,
  CoreAssetVersionDetails,
} from "../../services/assetService.ts";
import {
  FixtureAssetService,
  HttpAssetService,
} from "../../services/assetService.ts";
import {
  ADMIN_IMAGE_TYPES,
  ADMIN_MEDIA_TYPES,
  MAX_UPLOAD_BYTES,
  adminMediaTypeOf,
  uploadFailureMessage,
  type AdminMediaType,
} from "../../services/adminAssetUpload.ts";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import { useDialogAccessibility } from "../common/dialogA11y.ts";
import { UiSelect } from "../common/Select.tsx";
import { Icon } from "../common/Icon.tsx";

import { AssetCleanupControl } from "./AssetCleanupControl.tsx";
import { AssetPreview, LazyAssetPreview } from "./AssetPreview.tsx";
import { AssetViewer } from "./AssetViewer.tsx";
import {
  base64ToBlob,
  describeDimensionsDetailed,
  describeSourceDimensions,
  formatByteSize,
} from "./assetPreview.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import {
  ViewEmptyState,
  ViewErrorState,
  ViewNoResults,
  ViewSkeleton,
} from "../common/ListStates.tsx";
import {
  errorStatus,
  viewErrorFrom,
  type ViewError,
} from "../common/listStates.ts";

/** 每页素材数：一次 queryAssets 只取这一页，游标翻页不累积整库。 */
const PAGE_SIZE = 24;
/** 搜索防抖：连续输入只保留最后一次查询。 */
const SEARCH_DEBOUNCE_MS = 300;

type AssetTypeFilter = "all" | "image" | "png" | "svg" | "pdf";
type AssetSort = "updated" | "name" | "size";

/**
 * Library system views plus one exact folder. "最近添加" is not a separate
 * server filter: it is the whole Project ordered by first upload (addedAt),
 * which the query contract already supports.
 */
type LibraryScope =
  | { kind: "all" }
  | { kind: "recent" }
  | { kind: "ungrouped" }
  | { kind: "folder"; folderId: string };

/** Browser File → standard padded base64 (no data URL prefix). */
async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** 媒体类型 → 文件选择器 accept（扩展名 + MIME）。 */
function acceptForMediaTypes(types: readonly AdminMediaType[]): string {
  const extensions: Record<AdminMediaType, string> = {
    "image/png": ".png",
    "image/jpeg": ".jpg,.jpeg",
    "image/webp": ".webp",
    "image/svg+xml": ".svg",
    "application/pdf": ".pdf",
  };
  return types.flatMap((type) => [extensions[type], type]).join(",");
}

const mediaTypeLabel: Record<AdminMediaType, string> = {
  "image/png": "PNG",
  "image/jpeg": "JPEG",
  "image/webp": "WebP",
  "image/svg+xml": "SVG",
  "application/pdf": "PDF",
};

function replaceMediaTypes(
  version: AssetQueryItem["currentVersion"] | undefined,
): readonly AdminMediaType[] {
  const kind = version?.image?.inspection.kind;
  if (kind === "pdf") return ["application/pdf"];
  if (kind === "raster" || kind === "vector") return ADMIN_IMAGE_TYPES;
  if (version?.mediaType === "application/pdf") return ["application/pdf"];
  if (version?.mediaType.startsWith("image/")) return ADMIN_IMAGE_TYPES;
  return ADMIN_MEDIA_TYPES;
}

type UploadSubmission =
  | { replaceTargetId: string }
  | { folderId: string | null; defaultAltText: string };

type UploadQueueStatus =
  | "pending"
  | "reading"
  | "uploading"
  | "completed"
  | "failed";

/** 批量上传的逐文件记录；retry 复用同一 idempotencyKey，不重复创建。 */
interface UploadQueueItem {
  id: string;
  file: File;
  fileName: string;
  fileSize: number;
  mediaType: AdminMediaType | null;
  status: UploadQueueStatus;
  progress: number;
  error?: string;
  idempotencyKey: string;
  /** 显式替换绑定的既有素材 ID；空值表示新建独立素材。 */
  replaceTargetId?: string;
  replaceTargetName?: string;
  /** 同文件夹同名提示（默认仍保留独立素材）。 */
  duplicateId?: string;
  duplicateName?: string;
  duplicateCanReplace?: boolean;
  submission?: UploadSubmission;
  resultVersion?: number;
}

interface AssetManagementViewProps {
  currentProject: Project;
  assetService?: AssetService;
  onOpenUpload?: () => void;
  /** ?demo=fixture keeps the T009 offline journey; default is real Core. */
  demo?: boolean;
}

function useLibraryControls() {
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<AssetTypeFilter>("all");
  const [sortBy, setSortBy] = useState<AssetSort>("updated");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  return {
    searchInput,
    setSearchInput,
    search,
    setSearch,
    typeFilter,
    setTypeFilter,
    sortBy,
    setSortBy,
    viewMode,
    setViewMode,
  };
}

export function AssetManagementView(props: AssetManagementViewProps) {
  const controls = useLibraryControls();
  return (
    <ProjectAssetLibrary
      key={props.currentProject.id}
      {...props}
      controls={controls}
    />
  );
}

const ProjectAssetLibrary: React.FC<
  AssetManagementViewProps & {
    controls: ReturnType<typeof useLibraryControls>;
  }
> = ({ currentProject, assetService, demo = false, controls }) => {
  const demoMode = demo;
  const baseService = useMemo(
    () =>
      assetService ??
      (demoMode
        ? new FixtureAssetService()
        : new HttpAssetService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [assetService, demoMode],
  );
  const [service, setService] = useState<AssetService>(baseService);
  useEffect(() => setService(baseService), [baseService]);
  const capabilities = service.capabilities;
  const canOrganize =
    currentProject.status !== "archived" &&
    (demoMode ||
      (currentProject.role != null && currentProject.role !== "viewer"));

  // 一页素材摘要（无需逐行版本请求）；游标只向前，翻上页复用已记录的游标。
  const [items, setItems] = useState<AssetQueryItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [cursorStack, setCursorStack] = useState<(string | undefined)[]>([
    undefined,
  ]);
  const [pageIndex, setPageIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  /** Write-path failures stay inline so the authorized library is not replaced. */
  const [actionError, setActionError] = useState<ViewError | null>(null);

  const {
    searchInput,
    setSearchInput,
    search,
    setSearch,
    typeFilter,
    setTypeFilter,
    sortBy,
    setSortBy,
    viewMode,
    setViewMode,
  } = controls;
  const [reloadToken, setReloadToken] = useState(0);

  // P2-T039 一级文件夹：导航单独读取一次；查询带 folderId 或 ungrouped。
  const [scope, setScope] = useState<LibraryScope>({ kind: "all" });
  const [projectSearch, setProjectSearch] = useState(false);
  const [folders, setFolders] = useState<CoreAssetFolderSummary[]>([]);
  const [ungroupedCount, setUngroupedCount] = useState(0);
  const [folderError, setFolderError] = useState<ViewError | null>(null);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const folderNavRef = useDialogAccessibility({
    active: foldersOpen,
    onClose: () => setFoldersOpen(false),
  });
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    const resize = () => {
      if (desktop.matches) setFoldersOpen(false);
    };
    desktop.addEventListener("change", resize);
    return () => desktop.removeEventListener("change", resize);
  }, []);
  const navigateScope = (next: LibraryScope) => {
    setScope(next);
    setProjectSearch(false);
    setFoldersOpen(false);
  };
  const showLocation =
    (scope.kind !== "folder" && scope.kind !== "ungrouped") || projectSearch;
  const [folderDialog, setFolderDialog] = useState<
    | { kind: "create" }
    | { kind: "rename"; folder: CoreAssetFolderSummary }
    | { kind: "delete"; folder: CoreAssetFolderSummary }
    | null
  >(null);
  const [folderNameInput, setFolderNameInput] = useState("");
  const [folderRenameETag, setFolderRenameETag] = useState("");
  const [folderFormError, setFolderFormError] = useState<string | null>(null);
  const [folderBusy, setFolderBusy] = useState(false);
  // 首版批量选择限当前页；换页/换条件时清空。
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [moveTarget, setMoveTarget] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [moveBusy, setMoveBusy] = useState(false);
  const moveItems = items.filter((item) => selectedIds.has(item.assetId));
  const moveSelectionChanged =
    selectedIds.size > 0 && moveItems.length !== selectedIds.size;
  const validMoveTarget =
    moveTarget === "" ||
    folders.some((folder) => folder.assetFolderId === moveTarget);
  const canSubmitMove =
    canOrganize &&
    !moveBusy &&
    !loading &&
    !error &&
    validMoveTarget &&
    moveItems.length > 0 &&
    !moveSelectionChanged;

  // Selected Asset & Inspector（翻页后仍保留所选素材及其精确版本）
  const [selectedAsset, setSelectedAsset] = useState<AssetQueryItem | null>(
    null,
  );
  const [showInlineInspector, setShowInlineInspector] = useState(
    () =>
      typeof window === "undefined" ||
      window.matchMedia("(min-width: 1280px)").matches,
  );
  const [inspectorOpen, setInspectorOpen] = useState(showInlineInspector);
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1280px)");
    const resize = () => {
      setShowInlineInspector(desktop.matches);
      setInspectorOpen(desktop.matches);
    };
    desktop.addEventListener("change", resize);
    return () => desktop.removeEventListener("change", resize);
  }, []);
  const closeInspector = () => setInspectorOpen(false);
  const drawerOpen = !showInlineInspector && inspectorOpen && !!selectedAsset;
  const inspectorRef = useDialogAccessibility({
    active: drawerOpen,
    onClose: closeInspector,
  });
  const [citations, setCitations] = useState<AssetCitation[]>([]);
  const [citationCounts, setCitationCounts] = useState<Record<string, number>>(
    {},
  );
  const [citationsExpanded, setCitationsExpanded] = useState(false);

  // 批量上传逐文件队列（P2-T040）：状态/进度/失败原因/重试与显式替换目标。
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadSummary, setUploadSummary] = useState<string | null>(null);
  const uploadFolderGeneration = useRef(0);

  // Exact selected version metadata (sha256 + inspection/preview state). Read
  // only after a detail is opened; the list itself needs no per-row version call.
  const [versionMeta, setVersionMeta] =
    useState<CoreAssetVersionDetails | null>(null);
  const [versionHistory, setVersionHistory] = useState<AssetVersion[]>([]);
  // null follows the current version. A history entry pins the selected version
  // and supplies its metadata while the detail is loading (P2-T040).
  const [viewedVersion, setViewedVersion] = useState<AssetVersion | null>(null);
  // Strong ETag of the selected Asset representation (If-Match basis).
  const [assetEtag, setAssetEtag] = useState("");
  // Explicit full-screen viewer target; version is captured on open.
  const [viewerTarget, setViewerTarget] = useState<{
    assetId: string;
    version: number;
    mediaType?: string;
    name: string;
    alt: string;
    image?: CoreAssetImageInfo | null;
    latestVersion?: number;
  } | null>(null);

  // Modals
  const [modal, setModal] = useState<
    "upload" | "replace" | "edit_alt" | "versions" | "move" | null
  >(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  // Upload modal reactive fields. Media type is derived per file; the target
  // folder applies to every new Asset in this batch.
  const [createAltText, setCreateAltText] = useState("");
  /** Upload destination: null is "未分组"; a folder id is that folder. */
  const [createFolderId, setCreateFolderId] = useState<string | null>(null);

  // Replace modal (exact category and progress; validation is server-side).
  const [replaceMediaType, setReplaceMediaType] =
    useState<AdminMediaType>("image/png");
  const [replaceProgress, setReplaceProgress] = useState<number | null>(null);
  const [replaceError, setReplaceError] = useState<string | null>(null);
  const replaceRequest = useRef<{
    assetId: string;
    mediaType: AdminMediaType;
    content: string;
    key: string;
  } | null>(null);

  /** 同名检测：同一目标位置里已存在完全同名的素材时提示，默认仍新建。 */
  const checkUploadDuplicates = (
    items: UploadQueueItem[],
    folderId: string | null,
  ) => {
    const generation = uploadFolderGeneration.current;
    for (const item of items) {
      const mediaType = item.mediaType;
      if (!mediaType) continue;
      void service
        .queryAssets(currentProject.id, {
          q: item.fileName,
          ...(folderId ? { folderId } : { scope: "ungrouped" as const }),
          limit: 20,
        })
        .then(
          (page) => {
            if (generation !== uploadFolderGeneration.current) return;
            const sameName = page.items.filter(
              (entry) =>
                entry.name === item.fileName &&
                (entry.folderId ?? null) === folderId,
            );
            const compatible = sameName.find((entry) =>
              replaceMediaTypes(entry.currentVersion).includes(mediaType),
            );
            const duplicate = compatible ?? sameName[0];
            setUploadQueue((previous) =>
              previous.map((entry) =>
                entry.id === item.id && !entry.submission
                  ? {
                      ...entry,
                      duplicateCanReplace: compatible !== undefined,
                      duplicateId: duplicate?.assetId,
                      duplicateName: duplicate?.name,
                    }
                  : entry,
              ),
            );
          },
          () => {
            // 同名提示是辅助信息，读取失败不阻塞上传；服务端仍按 ID 创建。
          },
        );
    }
  };

  const changeUploadDestination = (
    folderId: string | null,
    opening = false,
  ) => {
    uploadFolderGeneration.current++;
    setCreateFolderId(folderId);
    const queue = opening
      ? uploadQueue.filter((item) => item.status !== "completed")
      : uploadQueue;
    setUploadQueue(
      queue.map((item) =>
        item.submission
          ? item
          : {
              ...item,
              duplicateId: undefined,
              duplicateName: undefined,
              duplicateCanReplace: false,
              replaceTargetId: undefined,
              replaceTargetName: undefined,
            },
      ),
    );
    checkUploadDuplicates(
      queue.filter((item) => item.status === "pending" && !item.submission),
      folderId,
    );
  };

  const openUpload = () => {
    if (!uploadBusy) {
      setCreateAltText("");
      changeUploadDestination(
        scope.kind === "folder" ? scope.folderId : null,
        true,
      );
      setUploadSummary(null);
    }
    setModal("upload");
  };

  const addUploadFiles = (files: FileList | null | undefined) => {
    if (!files || files.length === 0) return;
    const added: UploadQueueItem[] = Array.from(files).map((file) => {
      const mediaType = adminMediaTypeOf(file);
      const base: UploadQueueItem = {
        id: crypto.randomUUID(),
        file,
        fileName: file.name,
        fileSize: file.size,
        mediaType,
        status: "pending",
        progress: 0,
        idempotencyKey: crypto.randomUUID(),
      };
      if (!mediaType)
        return {
          ...base,
          status: "failed",
          error: "仅支持 PNG、JPEG、WebP、SVG 与 PDF",
        };
      if (file.size <= 0)
        return { ...base, status: "failed", error: "文件为空" };
      if (file.size > MAX_UPLOAD_BYTES)
        return {
          ...base,
          status: "failed",
          error: "超过 8 MiB 上限，无法上传",
        };
      return base;
    });
    setUploadQueue((previous) => [...previous, ...added]);
    setUploadSummary(null);
    checkUploadDuplicates(
      added.filter((item) => item.status === "pending"),
      createFolderId,
    );
  };

  const bindUploadReplacement = (itemId: string) => {
    setUploadQueue((previous) =>
      previous.map((entry) =>
        entry.id === itemId &&
        entry.duplicateId &&
        entry.duplicateCanReplace &&
        !entry.submission
          ? {
              ...entry,
              replaceTargetId: entry.duplicateId,
              replaceTargetName: entry.duplicateName ?? entry.fileName,
              status: "pending",
              error: undefined,
              progress: 0,
            }
          : entry,
      ),
    );
  };

  const keepUploadIndependent = (itemId: string) => {
    setUploadQueue((previous) =>
      previous.map((entry) =>
        entry.id === itemId && !entry.submission
          ? {
              ...entry,
              replaceTargetId: undefined,
              replaceTargetName: undefined,
            }
          : entry,
      ),
    );
  };

  /** 顺序上传；失败项保留同一 idempotencyKey，重试不会重复创建。 */
  const runUploadQueue = async (items: UploadQueueItem[]) => {
    const runnable = items.filter(
      (item) =>
        item.status !== "completed" &&
        item.status !== "reading" &&
        item.status !== "uploading" &&
        item.mediaType !== null &&
        item.fileSize > 0 &&
        item.fileSize <= MAX_UPLOAD_BYTES,
    );
    if (runnable.length === 0 || uploadBusy) return;
    setUploadBusy(true);
    setUploadSummary(null);
    let succeeded = 0;
    let failed = 0;
    for (const item of runnable) {
      const submission =
        item.submission ??
        (item.replaceTargetId
          ? { replaceTargetId: item.replaceTargetId }
          : {
              folderId: createFolderId,
              defaultAltText:
                (runnable.length === 1 && createAltText) ||
                item.fileName.replace(/\.[^/.]+$/, ""),
            });
      setUploadQueue((previous) =>
        previous.map((entry) =>
          entry.id === item.id
            ? {
                ...entry,
                submission,
                status: "reading",
                progress: 0.05,
                error: undefined,
              }
            : entry,
        ),
      );
      try {
        const content = await fileToBase64(item.file);
        setUploadQueue((previous) =>
          previous.map((entry) =>
            entry.id === item.id
              ? { ...entry, status: "uploading", progress: 0.15 }
              : entry,
          ),
        );
        const onProgress = (fraction: number) => {
          setUploadQueue((previous) =>
            previous.map((entry) =>
              entry.id === item.id
                ? {
                    ...entry,
                    // 20% 之后按真实请求字节推进，完成时由响应统一置 1。
                    progress: 0.15 + Math.min(0.84, fraction * 0.84),
                  }
                : entry,
            ),
          );
        };
        const payload = {
          mediaType: item.mediaType as AdminMediaType,
          content,
          validation: "adminMedia" as const,
        };
        if ("replaceTargetId" in submission) {
          const version = await service.replaceAsset(
            submission.replaceTargetId,
            payload,
            item.idempotencyKey,
            onProgress,
          );
          succeeded += 1;
          setUploadQueue((previous) =>
            previous.map((entry) =>
              entry.id === item.id
                ? {
                    ...entry,
                    status: "completed",
                    progress: 1,
                    resultVersion: version.version,
                  }
                : entry,
            ),
          );
        } else {
          await service.createAsset(
            currentProject.id,
            {
              name: item.fileName,
              mediaType: item.mediaType as AdminMediaType,
              content,
              defaultAltText: submission.defaultAltText,
              folderId: submission.folderId,
              validation: "adminMedia",
            },
            item.idempotencyKey,
            onProgress,
          );
          succeeded += 1;
          setUploadQueue((previous) =>
            previous.map((entry) =>
              entry.id === item.id
                ? { ...entry, status: "completed", progress: 1 }
                : entry,
            ),
          );
        }
      } catch (err) {
        failed += 1;
        setUploadQueue((previous) =>
          previous.map((entry) =>
            entry.id === item.id
              ? {
                  ...entry,
                  status: "failed",
                  progress: 0,
                  error: uploadFailureMessage(err),
                }
              : entry,
          ),
        );
      }
    }
    setUploadBusy(false);
    setUploadSummary(
      `本批完成 ${succeeded} 项${failed > 0 ? `，失败 ${failed} 项（可逐项重试）` : ""}。`,
    );
    if (succeeded > 0) {
      setSearchInput("");
      setSearch("");
      setCursorStack([undefined]);
      setPageIndex(0);
      setReloadToken((token) => token + 1);
    }
  };

  // ---- P2-T038 轻量查询：防抖搜索、单页游标翻页、取消过期请求 ----

  // 查询条件或 Project 变化：回到第一页并丢弃旧 Project 的选择。
  // `cursorScope` 让条件切换后的第一渲染就使用“第一页 + 无游标”，
  // 避免旧游标查询与新条件查询各发一次。
  const scopeKey =
    scope.kind === "folder" ? `folder:${scope.folderId}` : scope.kind;
  const queryKey = `${currentProject.id}|${search}|${typeFilter}|${sortBy}|${scopeKey}|${projectSearch}`;
  const [cursorScope, setCursorScope] = useState(queryKey);
  useEffect(() => {
    if (cursorScope === queryKey) return;
    setCursorScope(queryKey);
    setCursorStack([undefined]);
    setPageIndex(0);
    setSelectedAsset(null);
    setVersionMeta(null);
    setAssetEtag("");
    // 切换文件夹、筛选或搜索条件时清除勾选（首版只支持当前页批量）。
    setSelectedIds(new Set());
  }, [cursorScope, queryKey]);

  // 「最近添加」固定按首次上传时间倒序；其余视图使用工具栏排序。
  const recentView = scope.kind === "recent";
  const queryParams = useMemo(
    () => ({
      q: search.trim() || undefined,
      mediaType:
        typeFilter === "png"
          ? "image/png"
          : typeFilter === "svg"
            ? "image/svg+xml"
            : typeFilter === "pdf"
              ? "application/pdf"
              : undefined,
      // 插图入口只允许服务端确认可插入的图片。
      canInsertImage: typeFilter === "image" ? true : undefined,
      folderId:
        scope.kind === "folder" && !projectSearch ? scope.folderId : undefined,
      scope: scope.kind === "ungrouped" ? ("ungrouped" as const) : undefined,
      sort: recentView
        ? ("addedAt" as const)
        : sortBy === "name"
          ? ("name" as const)
          : sortBy === "size"
            ? ("byteSize" as const)
            : ("updatedAt" as const),
      direction:
        recentView || sortBy !== "name" ? ("desc" as const) : ("asc" as const),
      cursor: cursorScope === queryKey ? cursorStack[pageIndex] : undefined,
      limit: PAGE_SIZE,
    }),
    [
      search,
      typeFilter,
      sortBy,
      scope,
      projectSearch,
      recentView,
      cursorStack,
      pageIndex,
      cursorScope,
      queryKey,
    ],
  );
  const paramsRef = useRef(queryParams);
  paramsRef.current = queryParams;
  // 请求键只含规范化查询值：同一条件的重复渲染不再发请求。
  const requestKey = JSON.stringify(queryParams);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError(null);
    void service.queryAssets(currentProject.id, paramsRef.current, signal).then(
      (page) => {
        if (signal.aborted) return;
        setItems(page.items);
        setNextCursor(page.nextCursor);
        // 选中项跨页保留；未选中时默认第一条。
        setSelectedAsset((previous) => {
          if (!previous) return page.items[0] ?? null;
          return (
            page.items.find((item) => item.assetId === previous.assetId) ??
            previous
          );
        });
        setLoading(false);
      },
      (error: unknown) => {
        if (signal.aborted) return;
        setItems([]);
        setNextCursor(null);
        setError(
          viewErrorFrom(
            error instanceof Error ? error : new Error("获取素材列表失败"),
          ),
        );
        setLoading(false);
      },
    );
    return () => controller.abort();
  }, [currentProject.id, service, reloadToken, requestKey]);

  // 目录导航只读取一次并在创建/改名/删除/移动后刷新。
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setFolderError(null);
    service.listAssetFolders(currentProject.id, signal).then(
      (list) => {
        if (signal.aborted) return;
        setFolders(list.items);
        setUngroupedCount(list.ungroupedAssetCount);
      },
      (err: unknown) => {
        if (signal.aborted) return;
        setFolders([]);
        setFolderError(
          viewErrorFrom(
            err instanceof Error ? err : new Error("读取文件夹失败"),
          ),
        );
      },
    );
    return () => controller.abort();
  }, [service, currentProject.id, reloadToken]);

  // 翻页后清空勾选：批量移动只作用于当前页。
  useEffect(() => {
    setSelectedIds(new Set());
  }, [pageIndex]);

  // Load citations when selected asset changes (fixture-only capability).
  useEffect(() => {
    if (!selectedAsset || !capabilities.citations) {
      setCitations([]);
      return;
    }
    service.getCitations(selectedAsset.assetId, currentProject.id).then((c) => {
      setCitations(c);
    });
  }, [selectedAsset, currentProject.id, service, capabilities.citations]);

  // Load citation counts for the visible page (fixture-only capability).
  useEffect(() => {
    let active = true;
    if (items.length === 0 || !capabilities.citations) {
      setCitationCounts({});
      return;
    }
    Promise.all(
      items.map(async (a) => {
        try {
          const c = await service.getCitations(a.assetId, currentProject.id);
          return [a.assetId, c.length] as const;
        } catch {
          return [a.assetId, 0] as const;
        }
      }),
    ).then((pairs) => {
      if (active) {
        setCitationCounts(Object.fromEntries(pairs));
      }
    });
    return () => {
      active = false;
    };
  }, [items, currentProject.id, service, capabilities.citations]);

  // 切换到另一个素材时回到其当前版本；同一素材的并发列表刷新不清掉
  // 用户显式选择的历史版本（P2-T040）。
  useEffect(() => {
    setViewedVersion(null);
  }, [selectedAsset?.assetId]);

  // 打开详情或显式选择历史版本后，读取该精确版本的详情（sha256 + 预览状态）。
  useEffect(() => {
    if (!selectedAsset) {
      setVersionMeta(null);
      setAssetEtag("");
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const { assetId } = selectedAsset;
    const version =
      viewedVersion?.assetId === assetId
        ? viewedVersion.version
        : selectedAsset.currentVersion.version;
    service
      .getAssetVersion(assetId, version, signal)
      .then((v) => {
        if (!signal.aborted) setVersionMeta(v);
      })
      .catch(() => {
        if (!signal.aborted) setVersionMeta(null);
      });
    service
      .getAsset(assetId, signal)
      .then((tagged) => {
        if (!signal.aborted) setAssetEtag(tagged.etag);
      })
      .catch((err: unknown) => {
        if (signal.aborted) return;
        setAssetEtag("");
        if (errorStatus(err) === 404) {
          setSelectedAsset((previous) =>
            previous?.assetId === assetId ? null : previous,
          );
        }
      });
    return () => controller.abort();
  }, [selectedAsset, viewedVersion, reloadToken, service]);

  // Version history comes from listAssetVersions, never a synthesized range.
  useEffect(() => {
    let active = true;
    if (modal !== "versions" || !selectedAsset) {
      setVersionHistory([]);
      return;
    }
    service
      .listAssetVersions(selectedAsset.assetId)
      .then((versions) => {
        if (active) setVersionHistory(versions);
      })
      .catch(() => {
        if (active) setVersionHistory([]);
      });
    return () => {
      active = false;
    };
  }, [modal, selectedAsset, service]);

  const handleDownload = async () => {
    if (!selectedAsset) return;
    const version = selectedVersion;
    try {
      const content = await service.getAssetVersionContent(
        selectedAsset.assetId,
        version,
      );
      // 与预览共用同一条 base64→Blob 字节转换（P2-T016）。
      const url = URL.createObjectURL(
        base64ToBlob(content.content, content.mediaType),
      );
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = selectedAsset.name;
      anchor.click();
      URL.revokeObjectURL(url);
      setFeedbackMsg(`已下载 ${selectedAsset.name} (v${version} 精确版本字节)`);
      setTimeout(() => setFeedbackMsg(null), 3000);
    } catch (err) {
      setActionError({
        message:
          "下载失败: " + (err instanceof Error ? err.message : String(err)),
        err,
      });
    }
  };

  // ---- P2-T039 文件夹管理、批量移动 ----
  const openFolderCreate = () => {
    setFolderDialog({ kind: "create" });
    setFolderNameInput("");
    setFolderFormError(null);
  };
  const readFolderRenameBasis = async (
    folderId: string,
    preserveInput: boolean,
  ) => {
    setFolderRenameETag("");
    try {
      const tagged = await service.getAssetFolder(folderId);
      setFolderRenameETag(tagged.etag);
      if (preserveInput) {
        setFolderFormError(
          `文件夹当前名称为「${tagged.value.name}」。请核对后再次保存。`,
        );
      } else {
        setFolderNameInput(tagged.value.name);
      }
    } catch (err) {
      setFolderFormError(
        errorStatus(err) === 404
          ? "文件夹不存在或不可访问。"
          : "读取文件夹名称失败，请重试。",
      );
    }
  };
  const openFolderRename = async (folder: CoreAssetFolderSummary) => {
    setFolderDialog({ kind: "rename", folder });
    setFolderNameInput(folder.name);
    setFolderFormError(null);
    setFolderBusy(true);
    await readFolderRenameBasis(folder.assetFolderId, false);
    setFolderBusy(false);
  };
  const openFolderDelete = (folder: CoreAssetFolderSummary) => {
    setFolderDialog({ kind: "delete", folder });
    setFolderNameInput(folder.name);
    setFolderFormError(null);
  };

  const handleFolderSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canOrganize || !folderDialog || folderBusy) return;
    setFolderBusy(true);
    setFolderFormError(null);
    try {
      if (folderDialog.kind === "create") {
        const created = await service.createAssetFolder(currentProject.id, {
          name: folderNameInput,
        });
        navigateScope({
          kind: "folder",
          folderId: created.value.assetFolderId,
        });
        setFeedbackMsg(`已创建文件夹「${created.value.name}」`);
      } else if (folderDialog.kind === "rename") {
        if (!folderRenameETag) {
          await readFolderRenameBasis(folderDialog.folder.assetFolderId, true);
          return;
        }
        const renamed = await service.renameAssetFolder(
          folderDialog.folder.assetFolderId,
          { name: folderNameInput },
          folderRenameETag,
        );
        setFeedbackMsg(
          `已将文件夹重命名为「${renamed.value.name}」（素材位置不变）`,
        );
      } else {
        await service.deleteAssetFolder(folderDialog.folder.assetFolderId);
        if (
          scope.kind === "folder" &&
          scope.folderId === folderDialog.folder.assetFolderId
        ) {
          navigateScope({ kind: "all" });
        }
        setFeedbackMsg(`已删除空文件夹「${folderDialog.folder.name}」`);
      }
      setFolderDialog(null);
      setFolderNameInput("");
      setReloadToken((token) => token + 1);
      setTimeout(() => setFeedbackMsg(null), 4000);
    } catch (err) {
      const status = errorStatus(err);
      if (status === 412 && folderDialog.kind === "rename") {
        await readFolderRenameBasis(folderDialog.folder.assetFolderId, true);
        setReloadToken((token) => token + 1);
        return;
      }
      const base = err instanceof Error ? err.message : String(err);
      setFolderFormError(
        status === 409
          ? base
          : status === 404
            ? "文件夹不存在或不可访问（可能已被他人删除）。"
            : `操作失败：${base}`,
      );
    } finally {
      setFolderBusy(false);
    }
  };
  const closeFolderDialog = () => {
    if (!folderBusy) setFolderDialog(null);
  };

  const toggleSelected = (assetId: string) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(assetId)) next.delete(assetId);
      else next.add(assetId);
      return next;
    });
  };

  const openMoveDialog = () => {
    setMoveError(null);
    // 默认目标「未分组」；用户可改为任意文件夹。
    setMoveTarget("");
    setModal("move");
  };

  const closeMoveDialog = () => {
    if (moveBusy) return;
    if (moveSelectionChanged) setSelectedIds(new Set());
    setModal(null);
  };

  const handleMoveSubmit = async () => {
    if (!canSubmitMove) return;
    setMoveBusy(true);
    setMoveError(null);
    try {
      const result = await service.moveAssets(currentProject.id, {
        folderId: moveTarget || null,
        items: moveItems.map((item) => ({
          assetId: item.assetId,
          metadataVersion: item.metadataVersion,
        })),
      });
      const targetName = moveTarget
        ? (folders.find((folder) => folder.assetFolderId === moveTarget)
            ?.name ?? "目标文件夹")
        : "未分组";
      setFeedbackMsg(`已移动 ${result.movedCount} 项到「${targetName}」`);
      setTimeout(() => setFeedbackMsg(null), 4000);
      setSelectedIds(new Set());
      setModal(null);
      setSelectedAsset(null);
      setReloadToken((token) => token + 1);
    } catch (err) {
      const status = errorStatus(err);
      if (status === 412) {
        setMoveError(
          "部分素材已被修改，本次没有移动任何素材。刷新完成后可重试。",
        );
        setLoading(true);
        setReloadToken((token) => token + 1);
      } else if (status === 404) {
        setMoveError(
          "目标文件夹或部分素材已不可访问，本次没有移动任何素材。请重新选择目标。",
        );
        setMoveTarget(null);
        setLoading(true);
        setReloadToken((token) => token + 1);
      } else if (status === 403) {
        setMoveError("当前账号已无权移动素材。请确认项目权限后重试。");
      } else if (status === 409) {
        setMoveError(
          err instanceof Error ? err.message : "目标状态拒绝该移动，请重试。",
        );
      } else {
        setMoveError(
          "移动失败：" + (err instanceof Error ? err.message : String(err)),
        );
      }
    } finally {
      setMoveBusy(false);
    }
  };

  // Replace Asset handler — real bytes come from the selected file, never a
  // synthesized placeholder. The management UI keeps the same media category
  // (image → image, PDF → PDF); the server re-validates the bytes in strict
  // adminMedia mode before writing anything.
  const handleReplaceSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedAsset || replaceProgress !== null) return;
    setReplaceError(null);
    const form = new FormData(e.currentTarget);
    const file = form.get("file");
    const mediaType =
      replaceMediaType ||
      (file instanceof File ? adminMediaTypeOf(file) : null);
    if (!mediaType) {
      setReplaceError("仅支持 PNG、JPEG、WebP、SVG 与 PDF。");
      return;
    }
    if (!replaceAllowedMediaTypes.includes(mediaType)) {
      setReplaceError("替换必须保留当前素材的媒体类别。");
      return;
    }
    const assetId = selectedAsset.assetId;
    if (file instanceof File && file.size > MAX_UPLOAD_BYTES) {
      setReplaceError("超过 8 MiB 上限，无法上传。");
      return;
    }
    if (!(file instanceof File && file.size > 0) && !demo) {
      setReplaceError("必须选择要上传的源文件。");
      return;
    }

    setReplaceProgress(0.05);
    try {
      const content =
        file instanceof File && file.size > 0
          ? await fileToBase64(file)
          : "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
      const previous = replaceRequest.current;
      const key =
        previous?.assetId === assetId &&
        previous.mediaType === mediaType &&
        previous.content === content
          ? previous.key
          : crypto.randomUUID();
      replaceRequest.current = { assetId, mediaType, content, key };
      const newVersion = await service.replaceAsset(
        assetId,
        { mediaType, content, validation: "adminMedia" },
        key,
        (fraction) => setReplaceProgress(0.1 + fraction * 0.9),
      );
      replaceRequest.current = null;
      // 选中项推进到新版本：旧尺寸/预览绝不串到新版本。
      setSelectedAsset((previous) =>
        previous?.assetId === assetId &&
        previous.currentVersion.version < newVersion.version
          ? {
              ...previous,
              currentVersion: {
                ...previous.currentVersion,
                version: newVersion.version,
                mediaType: newVersion.mediaType,
                byteSize: newVersion.byteSize,
                createdAt: newVersion.createdAt,
                image: {
                  inspection: {
                    kind: "pending",
                    contentStatus: "pending",
                    canInsertImage: false,
                  },
                  previewState: "pending",
                },
              },
            }
          : previous,
      );
      setVersionMeta(null);
      setFeedbackMsg(
        `已成功替换为 v${newVersion.version} 版本，旧版本不可变并保留历史引用`,
      );
      setTimeout(() => setFeedbackMsg(null), 4000);
      setModal(null);
      setReplaceProgress(null);
      setReloadToken((token) => token + 1);
    } catch (err) {
      setReplaceError(uploadFailureMessage(err));
      setReplaceProgress(null);
    }
  };

  // Update default AltText handler
  const handleEditAltSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedAsset) return;
    const form = new FormData(e.currentTarget);
    const newAlt = (form.get("defaultAltText") as string) ?? "";
    const newName = (form.get("name") as string) || selectedAsset.name;

    try {
      const etag =
        assetEtag || (await service.getAsset(selectedAsset.assetId)).etag;
      const updated = await service.updateAsset(
        selectedAsset.assetId,
        { defaultAltText: newAlt, name: newName },
        etag,
      );
      setAssetEtag(updated.etag);
      setSelectedAsset((previous) =>
        previous
          ? {
              ...previous,
              name: updated.value.name,
              defaultAltText: updated.value.defaultAltText,
            }
          : previous,
      );
      setFeedbackMsg("素材默认元数据已更新（仅影响未覆写的后续引用）");
      setTimeout(() => setFeedbackMsg(null), 3000);
      setModal(null);
      setReloadToken((token) => token + 1);
    } catch (err) {
      setActionError({
        message:
          "更新失败: " + (err instanceof Error ? err.message : String(err)),
        err,
      });
      if ((err as { status?: number }).status === 412) {
        // Reload the representation so the next save uses the fresh ETag.
        try {
          const fresh = await service.getAsset(selectedAsset.assetId);
          setAssetEtag(fresh.etag);
        } catch {
          setAssetEtag("");
        }
      }
    }
  };

  const handleUploadStart = () => {
    // 已失败但文件本身不合法的项不会被重试；用户可移除后重新选择。
    void runUploadQueue(uploadQueue);
  };

  const handleUploadRetry = (itemId: string) => {
    const item = uploadQueue.find((entry) => entry.id === itemId);
    if (item) void runUploadQueue([item]);
  };

  const removeUploadItem = (itemId: string) => {
    setUploadQueue((previous) =>
      previous.filter((entry) => entry.id !== itemId),
    );
  };

  // 游标翻页：下一页记录当前游标，上一页复用已记录的游标。
  const handleNextPage = () => {
    if (!nextCursor) return;
    setCursorStack((stack) => {
      const next = stack.slice(0, pageIndex + 1);
      next[pageIndex + 1] = nextCursor;
      return next;
    });
    setPageIndex((index) => index + 1);
  };
  const handlePreviousPage = () => {
    if (pageIndex === 0) return;
    setPageIndex((index) => Math.max(0, index - 1));
  };
  // 服务端没有同范围总数：只报告“本页 N 项”和“是否还有下一页”。
  const pageLabel = `第 ${pageIndex + 1} 页`;

  // 选中项的精确当前版本；查看目标默认跟随当前版本，也可显式选历史版本。
  const currentVersion = selectedAsset?.currentVersion;
  const currentVersionNumber = currentVersion?.version ?? 0;
  const historicalVersion =
    viewedVersion?.assetId === selectedAsset?.assetId ? viewedVersion : null;
  const inspectedVersion = historicalVersion?.version ?? currentVersionNumber;
  const exactVersionMeta =
    versionMeta?.assetId === selectedAsset?.assetId &&
    versionMeta?.version === inspectedVersion
      ? versionMeta
      : null;
  const imageInfo =
    exactVersionMeta?.image ??
    (inspectedVersion === currentVersionNumber ? currentVersion?.image : null);
  const selectedVersion = inspectedVersion;
  const viewingHistorical =
    selectedAsset !== null && inspectedVersion !== currentVersionNumber;
  const displayedVersion =
    exactVersionMeta ?? historicalVersion ?? currentVersion;
  const displayedSha = exactVersionMeta?.sha256 ?? historicalVersion?.sha256;
  // For a pending inspection the declared type can enable an image viewer.
  // A selected historical version never borrows the current version's type.
  const displayedKind = imageInfo?.inspection.kind;
  const canViewFullscreen =
    displayedKind === "raster" ||
    displayedKind === "vector" ||
    ((displayedKind === undefined || displayedKind === "pending") &&
      ADMIN_IMAGE_TYPES.some((type) => type === displayedVersion?.mediaType));
  const replaceAllowedMediaTypes = replaceMediaTypes(currentVersion);

  return (
    <div className="console-page console-management flex flex-1 h-full overflow-hidden">
      {/* 一级文件夹导航（P2-T039）：系统视图 + 项目内平级文件夹。 */}
      {foldersOpen && (
        <div
          aria-hidden="true"
          className="lg:hidden fixed inset-0 z-40 bg-slate-900/40"
          onClick={() => setFoldersOpen(false)}
        />
      )}
      <div
        ref={folderNavRef}
        role={foldersOpen ? "dialog" : "complementary"}
        aria-modal={foldersOpen || undefined}
        aria-label="素材库文件夹导航"
        className={`${
          foldersOpen ? "flex" : "hidden"
        } lg:flex flex-col w-52 flex-shrink-0 bg-[var(--console-sidebar)] border-r border-slate-200 max-lg:fixed max-lg:inset-y-0 max-lg:left-0 max-lg:z-40 max-lg:w-64 max-lg:shadow-2xl`}
      >
        <div className="h-11 px-3 border-b border-slate-200 flex items-center justify-between flex-shrink-0">
          <span className="text-xs font-semibold text-slate-700">素材导航</span>
          <button
            type="button"
            className="lg:hidden text-slate-400 hover:text-slate-700 p-1"
            aria-label="关闭文件夹导航"
            onClick={() => setFoldersOpen(false)}
          >
            <span className="material-symbols-outlined text-[16px]">close</span>
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-2 text-xs space-y-0.5">
          {[
            { kind: "all" as const, label: "全部素材", count: undefined },
            { kind: "recent" as const, label: "最近添加", count: undefined },
            {
              kind: "ungrouped" as const,
              label: "未分组",
              count: ungroupedCount,
            },
          ].map((view) => {
            const active = scope.kind === view.kind;
            return (
              <button
                key={view.kind}
                type="button"
                data-asset-scope={view.kind}
                aria-current={active ? "page" : undefined}
                onClick={() => {
                  navigateScope(
                    view.kind === "all"
                      ? { kind: "all" }
                      : view.kind === "recent"
                        ? { kind: "recent" }
                        : { kind: "ungrouped" },
                  );
                }}
                className={`w-full h-8 px-2 rounded-md flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                  active
                    ? "bg-brand-50 text-brand-700 font-semibold"
                    : "text-slate-600 hover:bg-slate-50"
                }`}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <span className="material-symbols-outlined text-[15px]">
                    {view.kind === "all"
                      ? "perm_media"
                      : view.kind === "recent"
                        ? "schedule"
                        : "inbox"}
                  </span>
                  <span className="truncate">{view.label}</span>
                </span>
                {view.count !== undefined && (
                  <span className="text-[10px] text-slate-400 font-mono">
                    {view.count}
                  </span>
                )}
              </button>
            );
          })}

          <div className="mt-3 mb-1 px-2 flex items-center justify-between">
            <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
              文件夹（平级）
            </span>
            {canOrganize && (
              <button
                type="button"
                onClick={openFolderCreate}
                className="text-slate-400 hover:text-brand-600 p-0.5 rounded cursor-pointer"
                aria-label="新建文件夹"
                title="新建文件夹"
              >
                <span className="material-symbols-outlined text-[16px]">
                  create_new_folder
                </span>
              </button>
            )}
          </div>

          {folderError ? (
            <p className="px-2 py-1 text-[11px] text-rose-600" role="alert">
              文件夹读取失败，可稍后重试。
            </p>
          ) : folders.length === 0 ? (
            <p className="px-2 py-1 text-[11px] text-slate-400">
              暂无文件夹；上传后可在这里整理。
            </p>
          ) : (
            folders.map((folder) => {
              const active =
                scope.kind === "folder" &&
                scope.folderId === folder.assetFolderId;
              return (
                <div
                  key={folder.assetFolderId}
                  className={`group rounded-md flex items-center ${
                    active ? "bg-brand-50" : "hover:bg-slate-50"
                  }`}
                >
                  <button
                    type="button"
                    data-asset-folder={folder.assetFolderId}
                    aria-current={active ? "page" : undefined}
                    title={folder.name}
                    onClick={() => {
                      navigateScope({
                        kind: "folder",
                        folderId: folder.assetFolderId,
                      });
                    }}
                    className={`flex-1 min-w-0 h-8 pl-2 rounded-md flex items-center justify-between gap-1 text-left cursor-pointer ${
                      active ? "text-brand-700 font-semibold" : "text-slate-600"
                    }`}
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span className="material-symbols-outlined text-[15px]">
                        folder
                      </span>
                      <span className="truncate">{folder.name}</span>
                    </span>
                    <span className="text-[10px] text-slate-400 font-mono">
                      {folder.assetCount}
                    </span>
                  </button>
                  {canOrganize && (
                    <>
                      <button
                        type="button"
                        aria-label={`重命名文件夹 ${folder.name}`}
                        title="重命名"
                        onClick={() => void openFolderRename(folder)}
                        className="p-1 text-slate-300 hover:text-brand-600 focus:text-brand-600 cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[14px]">
                          edit
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={`删除文件夹 ${folder.name}`}
                        title="删除空文件夹"
                        onClick={() => openFolderDelete(folder)}
                        className="p-1 pr-1.5 text-slate-300 hover:text-rose-600 focus:text-rose-600 cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[14px]">
                          delete
                        </span>
                      </button>
                    </>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Center Main Canvas */}
      <main className="flex-1 flex flex-col bg-[var(--console-canvas)] overflow-hidden min-w-0 border-r border-slate-200">
        {/* Sub-header & Action Controls */}
        <div className="px-4 pt-4 pb-3 sm:px-6 sm:pt-6 border-b border-[var(--console-line)] flex-shrink-0 bg-[var(--console-surface)]">
          <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-baseline gap-2 flex-wrap">
                <h1 className="console-page-title break-words">素材库</h1>
                <button
                  type="button"
                  onClick={() => setFoldersOpen(true)}
                  className="lg:hidden h-6 px-2 rounded border border-slate-200 text-[11px] text-slate-600 flex items-center gap-1 cursor-pointer"
                  aria-label="打开文件夹导航"
                >
                  <span className="material-symbols-outlined text-[14px]">
                    folder_open
                  </span>
                  文件夹
                </button>
                <span
                  data-asset-location-breadcrumb
                  className="text-xs text-slate-600"
                >
                  {scope.kind === "all"
                    ? "全部素材"
                    : scope.kind === "recent"
                      ? "最近添加"
                      : scope.kind === "ungrouped"
                        ? "未分组"
                        : `素材库 / ${
                            folders.find(
                              (folder) =>
                                folder.assetFolderId ===
                                (scope as { folderId: string }).folderId,
                            )?.name ?? "文件夹"
                          }`}
                </span>
                <span className="console-count">
                  {pageLabel} · 本页 {items.length} 项
                </span>
              </div>
              <p className="console-management-copy">
                项目级多媒体与图表静态资产中心。文件夹只组织素材库元数据；移动或改名不改变素材
                ID、不可变版本与已发布引用。
              </p>
            </div>
            <div className="flex flex-wrap justify-end items-center gap-2">
              {service instanceof HttpAssetService &&
                currentProject.role === "administrator" && (
                  <AssetCleanupControl
                    key={currentProject.id}
                    projectId={currentProject.id}
                    archived={currentProject.status === "archived"}
                    service={service}
                    onLibraryChanged={() =>
                      setReloadToken((token) => token + 1)
                    }
                  />
                )}
              {canOrganize && (
                <button
                  type="button"
                  onClick={openUpload}
                  className="console-button console-button-primary"
                >
                  <span
                    aria-hidden="true"
                    className="material-symbols-outlined text-[16px]"
                  >
                    upload
                  </span>
                  <span>上传素材</span>
                </button>
              )}
            </div>
          </div>

          {/* Filter & Search Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <div className="relative min-w-40 flex-1 max-w-md">
              <span className="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-[16px]">
                search
              </span>
              <input
                type="text"
                className="console-input w-full pl-8"
                placeholder="搜索素材名称或默认替代文字（服务端筛选）..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                aria-label="搜索素材"
              />
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {scope.kind === "folder" && (
                <div className="w-32">
                  <UiSelect
                    aria-label="搜索范围"
                    value={projectSearch ? "project" : "folder"}
                    onChange={(value) => setProjectSearch(value === "project")}
                    options={[
                      { value: "folder", label: "当前文件夹" },
                      { value: "project", label: "整个项目" },
                    ]}
                  />
                </div>
              )}
              <div className="w-44">
                <UiSelect
                  aria-label="素材类型过滤"
                  value={typeFilter}
                  onChange={(val) => setTypeFilter(val as AssetTypeFilter)}
                  options={[
                    {
                      value: "all",
                      label: "全部类型 (图片, SVG, PDF)",
                    },
                    { value: "image", label: "可插入图片" },
                    { value: "png", label: "PNG 图片" },
                    { value: "svg", label: "SVG 矢量图" },
                    { value: "pdf", label: "PDF 附件" },
                  ]}
                />
              </div>

              {recentView ? (
                <span className="h-8 px-2.5 rounded-md border border-slate-200 bg-slate-50 text-xs text-slate-500 flex items-center">
                  按最近添加
                </span>
              ) : (
                <div className="w-36">
                  <UiSelect
                    aria-label="排序方式"
                    value={sortBy}
                    onChange={(val) => setSortBy(val as AssetSort)}
                    options={[
                      { value: "updated", label: "最新更新" },
                      { value: "name", label: "文件名 A-Z" },
                      { value: "size", label: "文件大小降序" },
                    ]}
                  />
                </div>
              )}

              <div className="flex items-center border border-slate-200 rounded-md p-0.5 bg-slate-100 ml-1">
                <button
                  type="button"
                  onClick={() => setViewMode("grid")}
                  className={`h-6 px-2 rounded text-xs flex items-center gap-1 ${
                    viewMode === "grid"
                      ? "bg-white text-brand-700 font-semibold shadow-xs"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                  aria-label="网格视图"
                >
                  <span className="material-symbols-outlined text-[15px]">
                    grid_view
                  </span>
                  <span>网格</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("list")}
                  className={`h-6 px-2 rounded text-xs flex items-center gap-1 ${
                    viewMode === "list"
                      ? "bg-white text-brand-700 font-semibold shadow-xs"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                  aria-label="列表视图"
                >
                  <span className="material-symbols-outlined text-[15px]">
                    format_list_bulleted
                  </span>
                  <span>列表</span>
                </button>
              </div>
            </div>
          </div>

          {canOrganize && selectedIds.size > 0 && (
            <div
              data-asset-selection-bar
              className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-brand-200 bg-brand-50 px-3 py-1.5 text-xs"
            >
              <span className="text-brand-900">
                已选 <strong>{selectedIds.size}</strong> 项
                <span className="text-brand-500/80 ml-1">
                  （首版仅限当前页；换页或改条件会清除勾选）
                </span>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={openMoveDialog}
                  disabled={loading || !!error || moveSelectionChanged}
                  className="h-7 px-3 rounded bg-brand-600 hover:bg-brand-700 text-white font-medium flex items-center gap-1 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[15px]">
                    drive_file_move
                  </span>
                  移动到…
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="h-7 px-2 rounded border border-brand-200 text-brand-700 hover:bg-white cursor-pointer"
                >
                  清除选择
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Feedback Alert */}
        {actionError && (
          <div
            role="alert"
            className="mx-6 mt-3 p-3 bg-rose-50 border border-rose-200 rounded-lg text-rose-800 text-xs flex items-center justify-between"
          >
            <span>{actionError.message}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="text-rose-600 hover:text-rose-900"
            >
              关闭
            </button>
          </div>
        )}
        {feedbackMsg && (
          <div className="mx-6 mt-3 p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-emerald-800 text-xs flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-[18px] text-emerald-600">
                check_circle
              </span>
              <span>{feedbackMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedbackMsg(null)}
              className="text-emerald-600 hover:text-emerald-900"
            >
              <span className="material-symbols-outlined text-[16px]">
                close
              </span>
            </button>
          </div>
        )}

        {/* Scrollable Canvas */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {/* Asset Grid / List Mode — one page of summaries, no per-row fetch */}
          {loading ? (
            <ViewSkeleton variant="compact" label="正在加载素材资源…" />
          ) : error ? (
            <ViewErrorState
              error={error}
              title="载入素材库遇到错误"
              onRetry={() => setReloadToken((token) => token + 1)}
              secondary={{
                label: "重新登录",
                onClick: () => (window.location.hash = "#/login"),
              }}
            />
          ) : items.length === 0 ? (
            search.trim() || typeFilter !== "all" ? (
              <ViewNoResults
                title="素材库暂无匹配内容"
                hint="没有素材符合当前搜索与筛选条件"
                onReset={() => {
                  setSearchInput("");
                  setSearch("");
                  setTypeFilter("all");
                }}
              />
            ) : scope.kind === "folder" ? (
              <ViewEmptyState
                icon="folder_open"
                title="该文件夹暂无素材"
                hint="上传时选择此文件夹，或从其他视图勾选素材后「移动到…」到这里。"
              />
            ) : scope.kind === "ungrouped" ? (
              <ViewEmptyState
                icon="inbox"
                title="没有未分组素材"
                hint="当前项目所有素材都已归入文件夹。"
              />
            ) : scope.kind === "recent" ? (
              <ViewEmptyState
                icon="schedule"
                title="还没有可显示的素材"
                hint="点击上方“+ 上传素材”添加素材；最近添加按首次上传时间排列。"
              />
            ) : (
              <ViewEmptyState
                icon="perm_media"
                title="素材库暂无内容"
                hint="点击上方“+ 上传素材”添加新的媒体或架构图"
              />
            )
          ) : viewMode === "grid" ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-3 gap-4">
              {items.map((item) => {
                const isSelected = item.assetId === selectedAsset?.assetId;
                const isChecked = selectedIds.has(item.assetId);
                const citCount = citationCounts[item.assetId] ?? 0;
                const version = item.currentVersion;
                const ext =
                  version.mediaType.split("/")[1]?.toUpperCase() || "FILE";
                const sizeText = formatByteSize(version.byteSize);
                const dimensions = describeSourceDimensions(version.image);
                const meaningfulTags = (item.tags ?? []).filter(
                  (t) => t !== "素材",
                );

                return (
                  <div
                    key={item.assetId}
                    role="button"
                    tabIndex={0}
                    aria-label={`打开素材详情：${item.name}`}
                    aria-pressed={isSelected}
                    data-asset-card={item.assetId}
                    data-asset-card-selected={isSelected ? "true" : "false"}
                    onClick={() => {
                      setSelectedAsset(item);
                      setInspectorOpen(true);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      if (event.target !== event.currentTarget) return;
                      event.preventDefault();
                      setSelectedAsset(item);
                      setInspectorOpen(true);
                    }}
                    className={`group relative bg-white rounded-lg overflow-hidden transition-colors cursor-pointer ${
                      isSelected
                        ? "border-2 border-brand-600 shadow-md ring-2 ring-brand-500/20"
                        : "border border-slate-200 hover:border-slate-300 hover:shadow-sm"
                    }`}
                  >
                    {/* Top badging & batch-selection checkbox */}
                    <div className="absolute top-2 left-2 right-2 z-10 flex items-center justify-between pointer-events-none">
                      <span className="h-5 px-1.5 bg-white/90 backdrop-blur-xs border border-slate-200/80 text-slate-700 rounded text-[10px] font-semibold tracking-wide flex items-center shadow-xs">
                        v{version.version}
                      </span>
                      {canOrganize && (
                        <span className="relative inline-flex items-center justify-center w-5 h-5 pointer-events-auto">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleSelected(item.assetId)}
                            onClick={(event) => event.stopPropagation()}
                            aria-label={`选择素材 ${item.name}`}
                            data-asset-select={item.assetId}
                            className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0"
                          />
                          {isChecked ? (
                            <span
                              aria-hidden="true"
                              className="w-5 h-5 rounded-full bg-brand-600 text-white flex items-center justify-center shadow-xs peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500 peer-focus-visible:ring-offset-1"
                            >
                              <Icon name="check" size={13} />
                            </span>
                          ) : (
                            <span
                              aria-hidden="true"
                              className={`w-5 h-5 rounded-full border border-slate-300 bg-white/70 transition-opacity flex items-center justify-center shadow-xs peer-focus-visible:opacity-100 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500 peer-focus-visible:ring-offset-1 ${
                                selectedIds.size > 0
                                  ? "opacity-100"
                                  : "opacity-0 group-hover:opacity-100 max-md:opacity-100"
                              }`}
                            />
                          )}
                        </span>
                      )}
                    </div>

                    {/* Thumbnail — 进入可视区才请求该精确版本的 thumbnail */}
                    <div className="h-36 w-full bg-slate-50 border-b border-slate-100 flex items-center justify-center overflow-hidden relative">
                      <LazyAssetPreview
                        assetId={item.assetId}
                        version={version.version}
                        mediaType={version.mediaType}
                        image={version.image}
                        alt={item.defaultAltText || item.name}
                        loadPreview={(signal) =>
                          service.getAssetVersionPreview(
                            item.assetId,
                            version.version,
                            "thumbnail",
                            signal,
                          )
                        }
                        loadVector={(signal) =>
                          service.getAssetVersionContent(
                            item.assetId,
                            version.version,
                            signal,
                          )
                        }
                        imageClassName="w-full h-full object-contain"
                        iconClassName="text-slate-400"
                        iconSize={36}
                      />
                    </div>

                    {/* Card Body */}
                    <div className="p-3">
                      <div className="flex items-start justify-between gap-1 mb-1">
                        <h3
                          className="text-xs font-semibold text-slate-800 truncate"
                          title={item.name}
                        >
                          {item.name}
                        </h3>
                      </div>
                      {showLocation && (
                        <div className="flex items-center gap-1 mb-1.5 min-w-0">
                          <span
                            data-asset-location={item.assetId}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] min-w-0"
                            title={`所在位置：${item.folderName ?? "未分组"}`}
                          >
                            <span className="material-symbols-outlined text-[12px]">
                              folder
                            </span>
                            <span className="truncate">
                              {item.folderName ?? "未分组"}
                            </span>
                          </span>
                          {item.folderId && (
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                navigateScope({
                                  kind: "folder",
                                  folderId: item.folderId!,
                                });
                              }}
                              className="text-[10px] text-brand-600 hover:underline cursor-pointer shrink-0"
                            >
                              打开所在位置
                            </button>
                          )}
                        </div>
                      )}
                      {meaningfulTags.length > 0 && (
                        <div className="flex items-center gap-1.5 mb-2">
                          {meaningfulTags.map((tag) => (
                            <span
                              key={tag}
                              className="px-1.5 py-0.2 bg-slate-100 text-slate-600 rounded text-[10px]"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-[11px] text-slate-400">
                        <span className="font-mono flex items-center gap-1.5">
                          <span className="text-slate-600 font-medium">
                            {ext}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span>{sizeText}</span>
                          <span className="text-slate-300">·</span>
                          <span>{dimensions}</span>
                        </span>
                        {capabilities.citations && citCount > 0 ? (
                          <span className="font-medium text-brand-600">
                            引用 {citCount}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            /* Asset List Mode — metadata only：不发任何预览/原件请求 */
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div
                className="console-management-table"
                role="region"
                aria-label="素材表格"
                tabIndex={0}
              >
                <table className="w-full min-w-[680px] text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-medium">
                    <tr>
                      {canOrganize && (
                        <th className="py-2.5 px-2 w-8">
                          <span className="sr-only">选择</span>
                        </th>
                      )}
                      <th className="py-2.5 px-3">名称与版本</th>
                      {showLocation && (
                        <th className="py-2.5 px-3">所在位置</th>
                      )}
                      <th className="py-2.5 px-3">格式与大小</th>
                      <th className="py-2.5 px-3">默认 AltText</th>
                      <th className="py-2.5 px-3">引用位置</th>
                      <th className="py-2.5 px-3">更新时间</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {items.map((item) => {
                      const isSelected =
                        item.assetId === selectedAsset?.assetId;
                      const version = item.currentVersion;
                      const typeIcon =
                        version.image.inspection.kind === "pdf"
                          ? "picture_as_pdf"
                          : version.image.inspection.kind === "vector"
                            ? "polyline"
                            : "image";
                      return (
                        <tr
                          key={item.assetId}
                          role="button"
                          tabIndex={0}
                          aria-label={`打开素材详情：${item.name}`}
                          aria-pressed={isSelected}
                          data-asset-row={item.assetId}
                          data-asset-row-selected={
                            isSelected ? "true" : "false"
                          }
                          onClick={() => {
                            setSelectedAsset(item);
                            setInspectorOpen(true);
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== "Enter" && event.key !== " ")
                              return;
                            if (event.target !== event.currentTarget) return;
                            event.preventDefault();
                            setSelectedAsset(item);
                            setInspectorOpen(true);
                          }}
                          className={`hover:bg-slate-50 cursor-pointer ${
                            isSelected ? "bg-brand-50/60" : ""
                          }`}
                        >
                          {canOrganize && (
                            <td className="py-2.5 px-2">
                              <input
                                type="checkbox"
                                checked={selectedIds.has(item.assetId)}
                                onChange={() => toggleSelected(item.assetId)}
                                onClick={(event) => event.stopPropagation()}
                                aria-label={`选择素材 ${item.name}`}
                                data-asset-select={item.assetId}
                                className="h-4 w-4 rounded border-slate-300 text-brand-600 cursor-pointer"
                              />
                            </td>
                          )}
                          <td className="py-2.5 px-3">
                            <div className="flex items-center gap-2">
                              <Icon
                                name={typeIcon}
                                size={14}
                                className="text-slate-400"
                              />
                              <span className="font-mono px-1 bg-slate-100 text-slate-700 rounded text-[10px]">
                                v{version.version}
                              </span>
                              <span className="font-medium text-slate-800">
                                {item.name}
                              </span>
                            </div>
                          </td>
                          {showLocation && (
                            <td className="py-2.5 px-3">
                              {item.folderId ? (
                                <button
                                  type="button"
                                  data-asset-location={item.assetId}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    navigateScope({
                                      kind: "folder",
                                      folderId: item.folderId!,
                                    });
                                  }}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] hover:underline cursor-pointer"
                                  title="打开所在位置"
                                >
                                  <span className="material-symbols-outlined text-[12px]">
                                    folder
                                  </span>
                                  {item.folderName ?? "未分组"}
                                </button>
                              ) : (
                                <span
                                  data-asset-location={item.assetId}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[10px]"
                                >
                                  <span className="material-symbols-outlined text-[12px]">
                                    folder
                                  </span>
                                  未分组
                                </span>
                              )}
                            </td>
                          )}
                          <td className="py-2.5 px-3 font-mono text-slate-500 text-[11px]">
                            {version.mediaType} ·{" "}
                            {formatByteSize(version.byteSize)}
                            <span className="text-slate-400">
                              {" "}
                              · {describeSourceDimensions(version.image)}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 italic truncate max-w-xs">
                            {item.defaultAltText || "—"}
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`font-medium ${
                                (citationCounts[item.assetId] ?? 0) > 0
                                  ? "text-brand-600"
                                  : "text-slate-400"
                              }`}
                            >
                              {!capabilities.citations
                                ? "引用信息未开放"
                                : (citationCounts[item.assetId] ?? 0) > 0
                                  ? `${citationCounts[item.assetId]} 处引用`
                                  : "未引用"}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-slate-400 text-[11px]">
                            {new Date(version.createdAt).toLocaleDateString()}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Cursor pagination: 上一页复用已记录游标；服务端无同范围总数 */}
          <div className="flex items-center justify-between pt-3 pb-1 border-t border-slate-200 text-xs">
            <div className="text-slate-500 text-[11px]">
              {pageLabel} · 本页{" "}
              <span className="font-medium text-slate-800">{items.length}</span>{" "}
              项 · 每页 {PAGE_SIZE} 项
              <span className="text-slate-400">
                （服务端未提供同范围总数，仅按游标翻页）
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handlePreviousPage}
                disabled={pageIndex === 0 || loading}
                className="h-7 px-2 border border-slate-200 rounded text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed bg-white flex items-center gap-0.5"
              >
                <span className="material-symbols-outlined text-[14px]">
                  chevron_left
                </span>
                上一页
              </button>
              <button
                type="button"
                onClick={handleNextPage}
                disabled={!nextCursor || loading}
                className="h-7 px-2 border border-slate-200 rounded text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed bg-white flex items-center gap-0.5"
              >
                下一页
                <span className="material-symbols-outlined text-[14px]">
                  chevron_right
                </span>
              </button>
            </div>
          </div>
        </div>
      </main>

      {/* RIGHT INSPECTOR PANEL (288px / w-72, aligned with other inspector views) */}
      {drawerOpen && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-40 bg-slate-900/40"
          onClick={closeInspector}
        />
      )}
      {inspectorOpen && selectedAsset && (
        <aside
          ref={inspectorRef}
          role={drawerOpen ? "dialog" : "complementary"}
          aria-modal={drawerOpen || undefined}
          className="console-inspector max-xl:fixed max-xl:inset-y-0 max-xl:right-0 max-xl:z-40 max-xl:shadow-xl h-full flex flex-col z-20"
          aria-label="素材详情面板"
        >
          {/* Inspector Header */}
          <div className="h-11 px-4 border-b border-[var(--console-line)] flex items-center justify-between bg-[var(--console-canvas)] shrink-0">
            <span className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[16px] text-brand-600">
                info
              </span>
              素材详情与引用快照
            </span>
            <button
              type="button"
              onClick={closeInspector}
              className="text-slate-400 hover:text-slate-700 p-1 rounded"
              aria-label="关闭面板"
            >
              <span className="material-symbols-outlined text-[16px]">
                close
              </span>
            </button>
          </div>

          {/* Inspector Content */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
            {/* Preview — 精确当前版本的衍生大图（P2-T038）：只在
                previewState=ready 时读 large，远端字节不外泄原件。 */}
            <div className="relative rounded-lg border border-slate-200 overflow-hidden bg-slate-50 group">
              <div className="w-full h-44 flex items-center justify-center text-slate-400">
                <AssetPreview
                  key={`${selectedAsset.assetId}:${selectedVersion}`}
                  assetId={selectedAsset.assetId}
                  version={selectedVersion}
                  mediaType={displayedVersion?.mediaType}
                  image={imageInfo}
                  alt={selectedAsset.defaultAltText || selectedAsset.name}
                  variant="large"
                  loadPreview={(signal) =>
                    service.getAssetVersionPreview(
                      selectedAsset.assetId,
                      selectedVersion,
                      "large",
                      signal,
                    )
                  }
                  loadVector={(signal) =>
                    service.getAssetVersionContent(
                      selectedAsset.assetId,
                      selectedVersion,
                      signal,
                    )
                  }
                  imageClassName="w-full h-full object-contain"
                  iconClassName="text-slate-400"
                  iconSize={54}
                />
              </div>
              <span className="absolute bottom-2 right-2 px-1.5 py-0.5 bg-slate-900/60 backdrop-blur-xs text-white rounded text-[10px] font-mono shadow-xs">
                {describeSourceDimensions(imageInfo)}
              </span>
              <span className="absolute top-2 left-2 px-1.5 py-0.5 bg-brand-600 text-white rounded text-[10px] font-semibold shadow-xs">
                {viewingHistorical
                  ? `查看: v${selectedVersion} · 历史版本`
                  : `当前: v${selectedVersion}`}
                {imageInfo
                  ? imageInfo.inspection.canInsertImage
                    ? " · 可插图"
                    : " · 仅附件"
                  : ""}
              </span>
              {canViewFullscreen && (
                <button
                  type="button"
                  onClick={() =>
                    setViewerTarget({
                      assetId: selectedAsset.assetId,
                      version: selectedVersion,
                      mediaType: displayedVersion?.mediaType,
                      name: selectedAsset.name,
                      alt: selectedAsset.defaultAltText || selectedAsset.name,
                      image: imageInfo,
                      latestVersion: currentVersionNumber,
                    })
                  }
                  data-asset-viewer-trigger={selectedAsset.assetId}
                  aria-label="查看大图"
                  className="absolute bottom-2 left-2 h-7 px-2 rounded bg-white/90 hover:bg-white text-slate-800 text-[11px] font-medium shadow-xs flex items-center gap-1 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[14px]">
                    open_in_full
                  </span>
                  查看大图
                </button>
              )}
            </div>

            {/* Metadata Specification Table */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                  元数据属性
                </h4>
                <button
                  type="button"
                  onClick={() => setModal("versions")}
                  className="text-brand-600 hover:underline text-[11px] font-medium"
                >
                  版本历史 (v{selectedVersion})
                </button>
              </div>

              <div className="bg-slate-50 rounded-lg p-2.5 border border-slate-200 space-y-2 text-xs">
                <div className="flex justify-between items-baseline gap-2">
                  <span className="text-slate-500 shrink-0">文件名:</span>
                  <span
                    className="font-mono font-medium text-slate-800 truncate max-w-[156px]"
                    title={selectedAsset.name}
                  >
                    {selectedAsset.name}
                  </span>
                </div>
                <div className="flex justify-between items-baseline gap-2">
                  <span className="text-slate-500 shrink-0">尺寸与比例:</span>
                  <span className="text-slate-800 font-mono truncate">
                    {describeDimensionsDetailed(imageInfo)}
                  </span>
                </div>
                <div className="flex justify-between items-baseline gap-2">
                  <span className="text-slate-500 shrink-0">格式与大小:</span>
                  <span className="text-slate-800 font-mono truncate">
                    {displayedVersion?.mediaType ?? "未提供"} ·{" "}
                    {formatByteSize(displayedVersion?.byteSize)}
                  </span>
                </div>
                <div className="flex justify-between items-baseline gap-2">
                  <span className="text-slate-500 shrink-0">SHA-256:</span>
                  <span
                    className="text-slate-600 font-mono text-[10px] truncate max-w-[156px]"
                    title={displayedSha ?? ""}
                  >
                    {displayedSha ?? "读取中…"}
                  </span>
                </div>
                <div className="pt-1.5 border-t border-slate-200/80">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-slate-500 font-medium">
                      替代文本 (Alt Text 默认值):
                    </span>
                    <button
                      type="button"
                      onClick={() => setModal("edit_alt")}
                      className="text-brand-600 hover:underline text-[11px] font-medium cursor-pointer"
                    >
                      [编辑]
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-700 bg-white p-1.5 rounded border border-slate-200 leading-relaxed italic">
                    “{selectedAsset.defaultAltText || "未设置默认 AltText"}”
                  </p>
                  <span className="text-[10px] text-slate-400 block mt-1">
                    在素材库维护全局默认值，文档引用节点可按上下文独立覆写
                  </span>
                </div>
                <div className="flex justify-between items-baseline pt-1 border-t border-slate-200/80 text-[11px]">
                  <span className="text-slate-500">上传者:</span>
                  <span className="text-slate-800 font-medium">
                    {selectedAsset.uploader ?? "未提供（契约无上传者字段）"} ·{" "}
                    {displayedVersion?.createdAt
                      ? `版本创建 ${new Date(displayedVersion.createdAt).toLocaleDateString()}`
                      : "版本创建时间未提供"}
                  </span>
                </div>
              </div>
            </div>

            {/* 站点与文档引用 (Citations) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <h4 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                    站点与文档引用
                  </h4>
                  <span className="text-[11px] text-slate-700 font-medium">
                    {capabilities.citations
                      ? `(共 ${citations.length} 处 / 展示 ${
                          citationsExpanded
                            ? citations.length
                            : Math.min(4, citations.length)
                        } 处)`
                      : "（契约未提供引用聚合）"}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded font-mono">
                    不可变锁定
                  </span>
                  {citations.length > 4 && (
                    <button
                      type="button"
                      onClick={() => setCitationsExpanded(!citationsExpanded)}
                      className="text-brand-600 hover:underline text-[11px] font-medium cursor-pointer"
                    >
                      {citationsExpanded
                        ? "收起"
                        : `查看全部 (${citations.length})`}
                    </button>
                  )}
                </div>
              </div>

              {!capabilities.citations ? (
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 text-center text-slate-400 text-xs">
                  引用信息未开放：正式契约没有素材引用聚合操作，此处不显示推测的文档或站点引用。
                </div>
              ) : citations.length === 0 ? (
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 text-center text-slate-400 text-xs italic">
                  当前素材未在任何文档或站点中被引用
                </div>
              ) : (
                <div className="space-y-1.5">
                  {(citationsExpanded ? citations : citations.slice(0, 4)).map(
                    (cit) => (
                      <div
                        key={cit.id}
                        className="p-2 rounded-lg border border-slate-200 bg-white hover:border-brand-300 transition-colors flex items-center justify-between text-xs"
                      >
                        <div className="flex items-center gap-1.5 truncate min-w-0">
                          <span className="material-symbols-outlined text-[15px] text-slate-400 shrink-0">
                            {cit.type === "document" ? "article" : "language"}
                          </span>
                          <span
                            className="text-slate-800 truncate font-medium"
                            title={cit.title}
                          >
                            {cit.title}
                          </span>
                        </div>
                        <span
                          className={`font-mono text-[10px] px-1.5 py-0.5 rounded flex-shrink-0 ${
                            cit.lockedVersion === selectedVersion
                              ? "bg-slate-100 text-slate-600"
                              : "bg-amber-100 text-amber-900 border border-amber-200"
                          }`}
                        >
                          锁定快照: v{cit.lockedVersion}
                        </span>
                      </div>
                    ),
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Inspector Footer Actions */}
          <div className="p-4 border-t border-slate-200 bg-white space-y-2 flex-shrink-0">
            {historicalVersion && (
              <button
                type="button"
                onClick={() => setViewedVersion(null)}
                className="w-full h-8 px-3 rounded-md border border-brand-200 bg-brand-50 hover:bg-brand-100 text-brand-700 text-xs font-medium transition-all flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[16px]">
                  history_toggle_off
                </span>
                <span>回到当前版本 v{currentVersionNumber}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                replaceRequest.current = null;
                setReplaceError(null);
                setReplaceProgress(null);
                const currentType = (
                  currentVersion?.mediaType ?? "image/png"
                ).toLowerCase();
                setReplaceMediaType(
                  replaceAllowedMediaTypes.find(
                    (type) => type === currentType,
                  ) ?? replaceAllowedMediaTypes[0],
                );
                setModal("replace");
              }}
              disabled={viewingHistorical}
              title={
                viewingHistorical
                  ? "正在查看历史版本；请先回到当前版本再替换"
                  : undefined
              }
              className="w-full h-8 px-3 rounded-md bg-brand-600 hover:bg-brand-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-medium transition-all flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">
                published_with_changes
              </span>
              <span>替换此素材 (生成 v{currentVersionNumber + 1} 版本)</span>
            </button>
            <p className="text-[11px] text-slate-400 leading-tight text-center">
              替换为 v{currentVersionNumber + 1}{" "}
              版本将保留历史发布对旧快照的固定引用，不会破坏既有站点构建与不可变版本。
            </p>

            <button
              type="button"
              onClick={() => void handleDownload()}
              className="w-full h-8 px-3 rounded-md border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-medium transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px] text-slate-500">
                download
              </span>
              <span>下载 v{inspectedVersion} 精确版本源文件</span>
            </button>

            <div className="pt-1">
              <button
                type="button"
                disabled={!demo}
                title={
                  demo
                    ? undefined
                    : "正式契约没有素材归档操作；旧版本按不可变规则保留"
                }
                onClick={() => {
                  if (!demo) return;
                  setFeedbackMsg(
                    "素材已标记归档（遵循不可变性原则，历史已发布引用持续只读可用）",
                  );
                  setTimeout(() => setFeedbackMsg(null), 4000);
                }}
                className="w-full h-7 text-red-600 hover:bg-red-50 rounded text-xs transition-colors flex items-center justify-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <span className="material-symbols-outlined text-[15px]">
                  archive
                </span>
                <span>{demo ? "归档此素材" : "素材归档未开放"}</span>
              </button>
              <p className="text-[10px] text-slate-400 text-center mt-0.5">
                {demo
                  ? "严谨标注: 仅归档，杜绝物理硬删除破坏历史引用"
                  : "正式契约没有素材归档操作；版本不可变，旧引用按精确版本保留。"}
              </p>
            </div>
          </div>
        </aside>
      )}

      {/* Upload New Asset Modal */}
      {modal === "upload" && (
        <OverlayDialog label="上传新素材" onClose={() => setModal(null)}>
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h3 className="font-semibold text-slate-800 text-sm flex items-center gap-2">
              <span className="material-symbols-outlined text-brand-600">
                upload_file
              </span>
              上传新素材
            </h3>
            <button
              type="button"
              onClick={() => setModal(null)}
              className="text-slate-400 hover:text-slate-600"
            >
              <span className="material-symbols-outlined text-[18px]">
                close
              </span>
            </button>
          </div>
          <div className="p-5 space-y-4 text-xs max-h-[72vh] overflow-y-auto">
            <div>
              <label className="block text-slate-700 font-medium mb-1">
                源文件 *（可多选）
              </label>
              <input
                name="files"
                type="file"
                multiple
                disabled={uploadBusy}
                accept=".png,.jpg,.jpeg,.webp,.svg,.pdf,image/png,image/jpeg,image/webp,image/svg+xml,application/pdf"
                onChange={(e) => {
                  addUploadFiles(e.target.files);
                  e.target.value = "";
                }}
                aria-label="选择上传文件"
                className="w-full text-xs border border-slate-200 rounded-md p-1.5"
              />
              <span className="text-[11px] text-slate-400 block mt-1">
                明确支持 PNG、JPEG、WebP、SVG 与 PDF，单个文件上限 8
                MiB；类型与内容由服务端严格校验。
              </span>
            </div>

            {uploadQueue.length > 0 && (
              <div className="space-y-2" data-upload-queue="true">
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>本批 {uploadQueue.length} 个文件</span>
                  {uploadSummary && (
                    <span className="text-emerald-700">{uploadSummary}</span>
                  )}
                </div>
                {uploadQueue.map((task) => (
                  <div
                    key={task.id}
                    data-upload-queue-item={task.fileName}
                    data-upload-status={task.status}
                    className={`p-2.5 rounded-lg border space-y-1.5 ${
                      task.status === "failed"
                        ? "bg-red-50 border-red-200"
                        : task.status === "completed"
                          ? "bg-emerald-50 border-emerald-200"
                          : "bg-slate-50 border-slate-200"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`material-symbols-outlined text-[16px] ${
                            task.status === "failed"
                              ? "text-red-600"
                              : task.status === "completed"
                                ? "text-emerald-600"
                                : "text-brand-600"
                          }`}
                        >
                          {task.status === "failed"
                            ? "error"
                            : task.status === "completed"
                              ? "check_circle"
                              : "sync"}
                        </span>
                        <span
                          className="font-medium text-slate-800 truncate"
                          title={task.fileName}
                        >
                          {task.fileName}
                        </span>
                        <span className="text-[10px] font-mono text-slate-400 shrink-0">
                          {task.mediaType
                            ? mediaTypeLabel[task.mediaType]
                            : "不支持"}{" "}
                          · {formatByteSize(task.fileSize)}
                        </span>
                      </div>
                      <span className="text-[10px] font-mono text-slate-500 shrink-0">
                        {task.status === "uploading" ||
                        task.status === "reading"
                          ? `${Math.round(task.progress * 100)}%`
                          : task.status === "completed"
                            ? task.replaceTargetId
                              ? `已替换 v${task.resultVersion ?? ""}`
                              : "已创建"
                            : task.status === "failed"
                              ? "失败"
                              : "等待"}
                      </span>
                    </div>
                    <div className="w-full bg-slate-200 h-1.5 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          task.status === "failed"
                            ? "bg-red-500"
                            : task.status === "completed"
                              ? "bg-emerald-500"
                              : "bg-brand-600"
                        }`}
                        style={{ width: `${Math.round(task.progress * 100)}%` }}
                      />
                    </div>
                    {task.error && (
                      <p className="text-[11px] text-red-700" role="alert">
                        {task.error}
                      </p>
                    )}
                    {task.duplicateId && task.status !== "completed" && (
                      <div className="p-1.5 rounded bg-amber-50 border border-amber-200 text-[11px] text-amber-900 space-y-1">
                        <p>
                          同一位置已有同名素材「{task.duplicateName}
                          」。默认会保留为独立素材；如需更新该素材请显式替换。
                        </p>
                        {task.replaceTargetId ? (
                          <div className="flex items-center gap-2">
                            <span className="font-medium">
                              将替换既有素材 ID: {task.replaceTargetId}
                            </span>
                            <button
                              type="button"
                              onClick={() => keepUploadIndependent(task.id)}
                              disabled={uploadBusy || !!task.submission}
                              className="text-brand-700 underline"
                            >
                              改为独立新建
                            </button>
                          </div>
                        ) : task.duplicateCanReplace && !task.submission ? (
                          <button
                            type="button"
                            onClick={() => bindUploadReplacement(task.id)}
                            disabled={uploadBusy}
                            className="text-brand-700 underline font-medium"
                          >
                            替换已有素材（绑定 ID）
                          </button>
                        ) : null}
                      </div>
                    )}
                    {task.status === "failed" && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleUploadRetry(task.id)}
                          disabled={
                            uploadBusy ||
                            !task.mediaType ||
                            task.fileSize <= 0 ||
                            task.fileSize > MAX_UPLOAD_BYTES
                          }
                          className="text-brand-600 hover:underline font-semibold disabled:opacity-40"
                        >
                          只重试此项
                        </button>
                        <button
                          type="button"
                          onClick={() => removeUploadItem(task.id)}
                          disabled={uploadBusy}
                          className="text-slate-500 hover:text-slate-800"
                        >
                          移除
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div>
              <label className="block text-slate-700 font-medium mb-1">
                归属文件夹
              </label>
              <UiSelect
                aria-label="上传归属文件夹"
                value={createFolderId ?? ""}
                disabled={uploadBusy}
                onChange={(val) => changeUploadDestination(val || null)}
                options={[
                  { value: "", label: "未分组" },
                  ...folders.map((folder) => ({
                    value: folder.assetFolderId,
                    label: folder.name,
                  })),
                ]}
              />
              <span className="text-[11px] text-slate-400 block mt-1">
                从具体文件夹上传默认归入该文件夹；系统视图上传默认「未分组」。
              </span>
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">
                默认 AltText（单文件时生效）
              </label>
              <input
                name="defaultAltText"
                type="text"
                placeholder="留空时使用文件名"
                value={createAltText}
                disabled={uploadBusy}
                onChange={(e) => setCreateAltText(e.target.value)}
                className="w-full h-8 px-2.5 border border-slate-200 rounded-md outline-none focus:border-brand-600 text-xs"
              />
              <span className="text-[11px] text-slate-400 block mt-1">
                多文件上传时逐文件使用文件名作为默认值；文档引用仍可独立覆写。
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <span className="text-[11px] text-slate-400">
                失败重试复用同一幂等键，不会重复创建素材。
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setModal(null)}
                  className="h-8 px-3 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50"
                >
                  {uploadBusy ? "后台继续上传" : "关闭"}
                </button>
                <button
                  type="button"
                  onClick={handleUploadStart}
                  disabled={
                    uploadBusy ||
                    !uploadQueue.some(
                      (item) =>
                        item.status === "pending" || item.status === "failed",
                    )
                  }
                  className="h-8 px-4 rounded-md bg-brand-600 text-white font-medium hover:bg-brand-700 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {uploadBusy
                    ? "上传中…"
                    : uploadQueue.some((item) => item.status === "failed")
                      ? "重试失败项"
                      : `开始上传 (${uploadQueue.length})`}
                </button>
              </div>
            </div>
          </div>
        </OverlayDialog>
      )}

      {/* Replace Asset Version Modal */}
      {modal === "replace" && selectedAsset && (
        <OverlayDialog
          label="替换素材生成新版本"
          onClose={() => {
            if (replaceProgress === null) setModal(null);
          }}
        >
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h3 className="font-semibold text-slate-800 text-sm flex items-center gap-2">
              <span className="material-symbols-outlined text-brand-600">
                published_with_changes
              </span>
              替换素材 · 生成 v{currentVersionNumber + 1} 版本
            </h3>
            <button
              type="button"
              onClick={() => setModal(null)}
              disabled={replaceProgress !== null}
              className="text-slate-400 hover:text-slate-600"
            >
              <span className="material-symbols-outlined text-[18px]">
                close
              </span>
            </button>
          </div>
          <form
            onSubmit={handleReplaceSubmit}
            className="p-5 space-y-4 text-xs"
          >
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-amber-900 text-xs space-y-1">
              <div className="font-semibold flex items-center gap-1">
                <span className="material-symbols-outlined text-[16px]">
                  lock
                </span>
                版本不可变性规则
              </div>
              <p className="text-[11px] leading-relaxed">
                当前素材为 v{currentVersionNumber}。替换将追加 新版本 v
                {currentVersionNumber + 1}
                。既有文档和已发布站点引用的历史版本保持不变。
              </p>
              <p className="text-[11px] leading-relaxed">
                {replaceAllowedMediaTypes[0] === "application/pdf"
                  ? "当前是 PDF 附件，替换文件必须仍是 PDF。"
                  : replaceAllowedMediaTypes === ADMIN_IMAGE_TYPES
                    ? "当前是图片，替换文件必须仍是图片类型；改用途请新建素材。"
                    : "当前是既有其他类型；管理端只接受 PNG、JPEG、WebP、SVG 与 PDF。"}
              </p>
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">
                替换文件 *
              </label>
              <input
                name="file"
                type="file"
                accept={acceptForMediaTypes(replaceAllowedMediaTypes)}
                required={!demo}
                disabled={replaceProgress !== null}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  const detected = file ? adminMediaTypeOf(file) : null;
                  if (detected) setReplaceMediaType(detected);
                }}
                className="w-full text-xs border border-slate-200 rounded-md p-1.5"
              />
              <span className="text-[11px] text-slate-400 block mt-1">
                新版本使用所选文件的精确字节；服务端会核对内容与声明类型。
              </span>
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">
                替换文件名
              </label>
              <input
                type="text"
                readOnly
                value={selectedAsset.name}
                className="w-full h-8 px-2.5 bg-slate-50 border border-slate-200 rounded-md font-mono text-xs text-slate-600"
              />
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">
                媒体类型
              </label>
              <UiSelect
                name="mediaType"
                disabled={replaceProgress !== null}
                value={replaceMediaType}
                onChange={(value) =>
                  setReplaceMediaType(value as AdminMediaType)
                }
                options={replaceAllowedMediaTypes.map((type) => ({
                  value: type,
                  label: type,
                }))}
              />
            </div>

            {replaceProgress !== null && (
              <div>
                <div className="w-full bg-slate-200 h-1.5 rounded-full overflow-hidden">
                  <div
                    className="bg-brand-600 h-full rounded-full transition-all"
                    style={{
                      width: `${Math.round(replaceProgress * 100)}%`,
                    }}
                  />
                </div>
                <span className="text-[11px] text-slate-400">
                  上传中 {Math.round(replaceProgress * 100)}%
                </span>
              </div>
            )}
            {replaceError && (
              <p
                role="alert"
                className="p-2 rounded border border-rose-200 bg-rose-50 text-rose-800"
              >
                {replaceError}
              </p>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setModal(null)}
                disabled={replaceProgress !== null}
                className="h-8 px-3 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={replaceProgress !== null}
                className="h-8 px-4 rounded-md bg-brand-600 text-white font-medium hover:bg-brand-700 disabled:opacity-40"
              >
                {replaceProgress !== null
                  ? "上传中…"
                  : `生成 v${currentVersionNumber + 1}`}
              </button>
            </div>
          </form>
        </OverlayDialog>
      )}

      {/* Edit Default AltText Modal */}
      {modal === "edit_alt" && selectedAsset && (
        <OverlayDialog label="编辑默认替代文本" onClose={() => setModal(null)}>
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h3 className="font-semibold text-slate-800 text-sm flex items-center gap-2">
              <span className="material-symbols-outlined text-brand-600">
                edit_note
              </span>
              编辑素材默认元数据
            </h3>
            <button
              type="button"
              onClick={() => setModal(null)}
              className="text-slate-400 hover:text-slate-600"
            >
              <span className="material-symbols-outlined text-[18px]">
                close
              </span>
            </button>
          </div>
          <form
            onSubmit={handleEditAltSubmit}
            className="p-5 space-y-4 text-xs"
          >
            <div>
              <label className="block text-slate-700 font-medium mb-1">
                素材名称
              </label>
              <input
                name="name"
                type="text"
                required
                defaultValue={selectedAsset.name}
                className="w-full h-8 px-2.5 border border-slate-200 rounded-md outline-none focus:border-brand-600 font-mono text-xs"
              />
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">
                默认 AltText (替代文本)
              </label>
              <textarea
                name="defaultAltText"
                rows={3}
                defaultValue={selectedAsset.defaultAltText}
                className="w-full p-2.5 border border-slate-200 rounded-md outline-none focus:border-brand-600 text-xs leading-relaxed"
              />
              <span className="text-[11px] text-slate-400 block mt-1">
                注意：修改素材库默认 AltText 不会重写已在文档节点中自定义覆写的
                AltText。
              </span>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setModal(null)}
                className="h-8 px-3 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="submit"
                className="h-8 px-4 rounded-md bg-brand-600 text-white font-medium hover:bg-brand-700"
              >
                保存更新
              </button>
            </div>
          </form>
        </OverlayDialog>
      )}

      {/* Version History Modal */}
      {modal === "versions" && selectedAsset && (
        <OverlayDialog
          label="版本历史"
          onClose={() => setModal(null)}
          panelClassName="w-full max-w-lg bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden"
        >
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h3 className="font-semibold text-slate-800 text-sm flex items-center gap-2">
              <span className="material-symbols-outlined text-brand-600">
                history
              </span>
              不可变版本历史 · {selectedAsset.name}
            </h3>
            <button
              type="button"
              onClick={() => setModal(null)}
              className="text-slate-400 hover:text-slate-600"
            >
              <span className="material-symbols-outlined text-[18px]">
                close
              </span>
            </button>
          </div>
          <div className="p-5 space-y-3 text-xs max-h-96 overflow-y-auto">
            {versionHistory.length === 0 ? (
              <div className="p-3 text-center text-slate-400">
                版本历史加载中或不可用
              </div>
            ) : (
              versionHistory
                .slice()
                .sort((a, b) => b.version - a.version)
                .map((ver) => (
                  <div
                    key={ver.version}
                    data-asset-version-row={ver.version}
                    className={`p-3 rounded-lg border space-y-1 ${
                      ver.version === selectedVersion
                        ? "border-brand-300 bg-brand-50/60"
                        : "border-slate-200 bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-800 text-xs">
                        版本 #{ver.version}{" "}
                        {ver.version === currentVersionNumber && (
                          <span className="text-[10px] bg-brand-100 text-brand-700 font-semibold px-1.5 py-0.5 rounded ml-1">
                            当前最新
                          </span>
                        )}
                        {ver.version === selectedVersion &&
                          ver.version !== currentVersionNumber && (
                            <span className="text-[10px] bg-amber-100 text-amber-900 font-semibold px-1.5 py-0.5 rounded ml-1">
                              正在查看
                            </span>
                          )}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setViewedVersion(ver);
                          setModal(null);
                        }}
                        className="text-brand-600 hover:underline text-[11px] font-medium"
                        aria-label={`查看版本 ${ver.version}`}
                      >
                        {ver.version === selectedVersion
                          ? "保持查看"
                          : "查看此版本"}
                      </button>
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      {ver.mediaType} · {formatByteSize(ver.byteSize)}
                    </div>
                    <div
                      className="text-[10px] text-slate-400 font-mono truncate"
                      title={ver.sha256}
                    >
                      sha256: {ver.sha256}
                    </div>
                  </div>
                ))
            )}
          </div>
          <div className="p-3 bg-slate-50 border-t border-slate-100 flex justify-end">
            <button
              type="button"
              onClick={() => setModal(null)}
              className="h-7 px-3 rounded border border-slate-300 text-xs text-slate-700 hover:bg-slate-100"
            >
              关闭
            </button>
          </div>
        </OverlayDialog>
      )}

      {/* Move selected Assets (current page only) */}
      {modal === "move" && (
        <OverlayDialog label="移动素材到文件夹" onClose={closeMoveDialog}>
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h3 className="font-semibold text-slate-800 text-sm flex items-center gap-2">
              <span className="material-symbols-outlined text-brand-600">
                drive_file_move
              </span>
              移动已选 {selectedIds.size} 项素材
            </h3>
            <button
              type="button"
              onClick={closeMoveDialog}
              disabled={moveBusy}
              className="text-slate-400 hover:text-slate-600"
              aria-label="关闭移动对话框"
            >
              <span className="material-symbols-outlined text-[18px]">
                close
              </span>
            </button>
          </div>
          <div className="p-5 space-y-4 text-xs">
            <div>
              <label className="block text-slate-700 font-medium mb-1">
                目标文件夹 *
              </label>
              <UiSelect
                aria-label="移动目标文件夹"
                value={validMoveTarget ? (moveTarget ?? "") : "__choose__"}
                onChange={setMoveTarget}
                disabled={moveBusy || loading}
                options={[
                  { value: "__choose__", label: "请选择目标", disabled: true },
                  { value: "", label: "未分组" },
                  ...folders.map((folder) => ({
                    value: folder.assetFolderId,
                    label: folder.name,
                  })),
                ]}
              />
            </div>
            {(moveError || moveSelectionChanged) && (
              <p
                className="p-2 rounded border border-amber-200 bg-amber-50 text-amber-900"
                role="alert"
              >
                {moveSelectionChanged && !loading
                  ? "部分所选素材已不在当前页。请关闭对话框并重新选择素材。"
                  : moveError}
              </p>
            )}
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={closeMoveDialog}
                disabled={moveBusy}
                className="h-8 px-3 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleMoveSubmit()}
                disabled={!canSubmitMove}
                className="h-8 px-4 rounded-md bg-brand-600 text-white font-medium hover:bg-brand-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {moveBusy ? "移动中…" : moveError ? "重试移动" : "确认移动"}
              </button>
            </div>
          </div>
        </OverlayDialog>
      )}

      {/* Create / rename / delete one flat folder */}
      {folderDialog && (
        <OverlayDialog
          label={
            folderDialog.kind === "create"
              ? "新建文件夹"
              : folderDialog.kind === "rename"
                ? "重命名文件夹"
                : "删除文件夹"
          }
          onClose={closeFolderDialog}
        >
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h3 className="font-semibold text-slate-800 text-sm flex items-center gap-2">
              <span className="material-symbols-outlined text-brand-600">
                {folderDialog.kind === "delete" ? "delete" : "folder"}
              </span>
              {folderDialog.kind === "create"
                ? "新建文件夹"
                : folderDialog.kind === "rename"
                  ? `重命名「${folderDialog.folder.name}」`
                  : `删除「${folderDialog.folder.name}」`}
            </h3>
            <button
              type="button"
              onClick={closeFolderDialog}
              disabled={folderBusy}
              className="text-slate-400 hover:text-slate-600"
              aria-label="关闭文件夹对话框"
            >
              <span className="material-symbols-outlined text-[18px]">
                close
              </span>
            </button>
          </div>
          <form onSubmit={handleFolderSubmit} className="p-5 space-y-4 text-xs">
            {folderDialog.kind === "delete" ? (
              <p className="p-3 rounded border border-amber-200 bg-amber-50 text-amber-900 leading-relaxed">
                只删除空文件夹，不会删除或移动其中的素材。若文件夹里仍有素材，服务端会拒绝并提示先移动。
              </p>
            ) : (
              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  文件夹名称 *
                </label>
                <input
                  type="text"
                  required
                  readOnly={folderBusy}
                  value={folderNameInput}
                  onChange={(event) => setFolderNameInput(event.target.value)}
                  aria-label="文件夹名称"
                  maxLength={120}
                  className="w-full h-8 px-2.5 border border-slate-200 rounded-md outline-none focus:border-brand-600 text-xs"
                />
                <span className="text-[11px] text-slate-400 block mt-1">
                  项目内名称唯一（忽略大小写与首尾空白）；一级平铺，不创建子目录。
                </span>
              </div>
            )}
            {folderFormError && (
              <p
                className="p-2 rounded border border-rose-200 bg-rose-50 text-rose-800"
                role="alert"
              >
                {folderFormError}
              </p>
            )}
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={closeFolderDialog}
                disabled={folderBusy}
                className="h-8 px-3 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={folderBusy || !canOrganize}
                className={`h-8 px-4 rounded-md text-white font-medium disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
                  folderDialog.kind === "delete"
                    ? "bg-rose-600 hover:bg-rose-700"
                    : "bg-brand-600 hover:bg-brand-700"
                }`}
              >
                {folderBusy
                  ? "提交中…"
                  : folderDialog.kind === "create"
                    ? "创建"
                    : folderDialog.kind === "delete"
                      ? "确认删除"
                      : folderRenameETag
                        ? "保存名称"
                        : "重新读取"}
              </button>
            </div>
          </form>
        </OverlayDialog>
      )}

      {/* 显式全屏查看器：打开时固定精确版本，默认只读 large 预览。 */}
      {viewerTarget && (
        <AssetViewer
          assetId={viewerTarget.assetId}
          version={viewerTarget.version}
          latestVersion={
            selectedAsset?.assetId === viewerTarget.assetId
              ? currentVersionNumber
              : viewerTarget.latestVersion
          }
          mediaType={viewerTarget.mediaType}
          name={viewerTarget.name}
          alt={viewerTarget.alt}
          image={viewerTarget.image}
          service={service}
          onClose={() => setViewerTarget(null)}
        />
      )}
    </div>
  );
};
