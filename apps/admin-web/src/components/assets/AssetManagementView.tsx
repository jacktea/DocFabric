import { randomId } from "../../utils/randomId.ts";
import { AuxiliaryNotice } from "../common/AuxiliaryNotice.tsx";
import { optionalLoadFailure } from "../../utils/optionalLoad.ts";
import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  Button,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Progress,
  Sheet,
  SheetContent,
  SheetTitle,
  Table,
  TableHead,
  TableHeader,
  TableRow,
} from "@docfabric/ui";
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
import { HttpAssetService } from "../../services/assetService.ts";
import {
  ADMIN_IMAGE_TYPES,
  ADMIN_MEDIA_TYPES,
  MAX_UPLOAD_BYTES,
  adminMediaTypeOf,
  uploadFailureMessage,
  type AdminMediaType,
} from "../../services/adminAssetUpload.ts";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";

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
  AsyncState,
  CopyableId,
  FilterToolbar,
  HelpTip,
  OverlayFocusRestorer,
  PageHeader,
  PaginationBar,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { useLayoutPreferencesOptional } from "../layout/layoutPreferences.tsx";
import {
  INLINE_INSPECTOR_MIN_WIDTH,
  useContainerBreakpoint,
} from "../layout/useContainerBreakpoint.ts";
import {
  errorStatus,
  viewErrorFrom,
  type ViewError,
} from "../common/listStates.ts";
import { demoServices } from "../../services/demoServices.ts";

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
  "pending" | "reading" | "uploading" | "completed" | "failed";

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
        ? demoServices().asset()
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
  // 桌面侧栏与窄屏 Sheet 互斥渲染（同一份 folderNav 内容），保证
  // data-asset-scope / data-asset-folder 在任一视口只有一份 DOM。
  const [desktopNav, setDesktopNav] = useState(
    () =>
      typeof window === "undefined" ||
      window.matchMedia("(min-width: 1024px)").matches,
  );
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    const resize = () => {
      setDesktopNav(desktop.matches);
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
  const layoutPrefs = useLayoutPreferencesOptional();
  const [localFolderCollapsed, setLocalFolderCollapsed] = useState(false);
  const folderCollapsed =
    layoutPrefs?.assetFolderCollapsed ?? localFolderCollapsed;
  const setFolderCollapsed =
    layoutPrefs?.setAssetFolderCollapsed ?? setLocalFolderCollapsed;
  const folderCollapseBtnRef = useRef<HTMLButtonElement | null>(null);
  const folderExpandBtnRef = useRef<HTMLButtonElement | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const compactInspector = useContainerBreakpoint(
    containerRef,
    INLINE_INSPECTOR_MIN_WIDTH,
  );
  const showInlineInspector = !compactInspector;

  const [selectedAsset, setSelectedAsset] = useState<AssetQueryItem | null>(
    null,
  );
  const [inspectorOpen, setInspectorOpen] = useState(false);
  useEffect(() => {
    if (compactInspector) {
      setInspectorOpen(false);
    }
  }, [compactInspector]);

  const asideRef = useRef<HTMLElement | null>(null);
  /** 窄屏文件夹抽屉的首个控件：打开时接收初始焦点。 */
  const folderSheetCloseRef = useRef<HTMLButtonElement | null>(null);
  const inspectorOpenerRef = useRef<HTMLElement | null>(null);
  const restoreInspectorFocus = () => {
    const opener = inspectorOpenerRef.current;
    inspectorOpenerRef.current = null;
    if (opener?.isConnected && opener !== document.body) {
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => opener.focus({ preventScroll: true }));
      } else {
        opener.focus({ preventScroll: true });
      }
    }
  };
  const openAssetInspector = (
    item: AssetQueryItem,
    triggerEl?: HTMLElement | null,
  ) => {
    const active =
      triggerEl ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    if (active && !asideRef.current?.contains(active)) {
      inspectorOpenerRef.current = active;
    }
    setSelectedAsset(item);
    setInspectorOpen(true);
  };
  const closeInspector = () => {
    const wasDrawer = !showInlineInspector && inspectorOpen && !!selectedAsset;
    setInspectorOpen(false);
    if (wasDrawer) {
      restoreInspectorFocus();
    }
  };
  const drawerOpen = !showInlineInspector && inspectorOpen && !!selectedAsset;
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
  const [auxError, setAuxError] = useState<string | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const objectUrlTimersRef = useRef<number[]>([]);
  const scheduleFeedbackClear = (delayMs: number) => {
    if (feedbackTimerRef.current !== null)
      window.clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = window.setTimeout(() => {
      feedbackTimerRef.current = null;
      setFeedbackMsg(null);
    }, delayMs);
  };
  const releaseObjectUrlLater = (url: string, delayMs = 1000) => {
    const timer = window.setTimeout(() => {
      objectUrlTimersRef.current = objectUrlTimersRef.current.filter(
        (item) => item !== timer,
      );
      URL.revokeObjectURL(url);
    }, delayMs);
    objectUrlTimersRef.current.push(timer);
  };
  useEffect(
    () => () => {
      if (feedbackTimerRef.current !== null)
        window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
      for (const timer of objectUrlTimersRef.current)
        window.clearTimeout(timer);
      objectUrlTimersRef.current = [];
    },
    [],
  );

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
        id: randomId(),
        file,
        fileName: file.name,
        fileSize: file.size,
        mediaType,
        status: "pending",
        progress: 0,
        idempotencyKey: randomId(),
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
      notifyNavCountsChanged("assets");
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
    service
      .getCitations(selectedAsset.assetId, currentProject.id)
      .then((c) => {
        setAuxError(null);
        setCitations(c);
      })
      .catch((failure: unknown) => {
        setCitations([]);
        setAuxError(optionalLoadFailure(failure, "素材引用列表") ?? null);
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
        } catch (failure) {
          const message = optionalLoadFailure(failure, "素材引用计数");
          if (message) setAuxError(message);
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
      .catch((failure: unknown) => {
        if (signal.aborted) return;
        setVersionMeta(null);
        setAuxError(optionalLoadFailure(failure, "素材版本详情") ?? null);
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
          return;
        }
        setAuxError(optionalLoadFailure(err, "素材元数据") ?? null);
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
      .catch((failure: unknown) => {
        if (!active) return;
        setVersionHistory([]);
        setAuxError(optionalLoadFailure(failure, "素材版本历史") ?? null);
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
      releaseObjectUrlLater(url);
      setFeedbackMsg(`已下载 ${selectedAsset.name} (v${version} 精确版本字节)`);
      scheduleFeedbackClear(3000);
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
      scheduleFeedbackClear(4000);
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
      scheduleFeedbackClear(4000);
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
          : randomId();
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
      scheduleFeedbackClear(4000);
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
      scheduleFeedbackClear(3000);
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

  /** 文件夹导航内容：桌面侧栏与窄屏 Sheet 共用同一份列表。 */
  const folderNav = (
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
            className={`flex min-h-8 w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left transition-colors cursor-pointer ${
              active
                ? "bg-accent text-accent-foreground font-semibold"
                : "text-muted-foreground hover:bg-secondary hover:text-foreground"
            }`}
          >
            <span className="flex items-center gap-1.5 min-w-0">
              <ConsoleIcon
                name={
                  view.kind === "all"
                    ? "perm_media"
                    : view.kind === "recent"
                      ? "schedule"
                      : "inbox"
                }
                size={15}
              />
              <span className="truncate">{view.label}</span>
            </span>
            {view.count !== undefined && (
              <span className="text-[10px] text-muted-foreground font-mono">
                {view.count}
              </span>
            )}
          </button>
        );
      })}

      <div className="mt-3 mb-1 px-2 flex items-center justify-between">
        <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
          文件夹（平级）
        </span>
        {canOrganize && (
          <button
            type="button"
            onClick={openFolderCreate}
            className="text-muted-foreground hover:text-primary p-0.5 rounded cursor-pointer"
            aria-label="新建文件夹"
            title="新建文件夹"
          >
            <ConsoleIcon name="create_new_folder" size={16} />
          </button>
        )}
      </div>

      {folderError ? (
        <p className="px-2 py-1 text-[11px] text-destructive" role="alert">
          文件夹读取失败，可稍后重试。
        </p>
      ) : folders.length === 0 ? (
        <p className="px-2 py-1 text-[11px] text-muted-foreground">
          暂无文件夹；上传后可在这里整理。
        </p>
      ) : (
        folders.map((folder) => {
          const active =
            scope.kind === "folder" && scope.folderId === folder.assetFolderId;
          return (
            <div
              key={folder.assetFolderId}
              className={`group rounded-md flex items-center ${
                active ? "bg-accent" : "hover:bg-secondary"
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
                  active
                    ? "text-accent-foreground font-semibold"
                    : "text-muted-foreground"
                }`}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <ConsoleIcon name="folder" size={15} />
                  <span className="truncate">{folder.name}</span>
                </span>
                <span className="text-[10px] text-muted-foreground font-mono">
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
                    className="p-1 text-muted-foreground/60 hover:text-primary focus:text-primary cursor-pointer"
                  >
                    <ConsoleIcon name="edit" size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label={`删除文件夹 ${folder.name}`}
                    title="删除空文件夹"
                    onClick={() => openFolderDelete(folder)}
                    className="p-1 pr-1.5 text-muted-foreground/60 hover:text-destructive focus:text-destructive cursor-pointer"
                  >
                    <ConsoleIcon name="delete" size={14} />
                  </button>
                </>
              )}
            </div>
          );
        })
      )}
    </div>
  );

  const hasActiveAssetFilters = Boolean(
    searchInput.trim() ||
    typeFilter !== "all" ||
    (!recentView && sortBy !== "updated") ||
    (scope.kind === "folder" && projectSearch),
  );

  const resetAssetFilters = () => {
    setSearchInput("");
    setSearch("");
    setTypeFilter("all");
    setSortBy("updated");
    setProjectSearch(false);
  };

  const scopeLocationLabel =
    scope.kind === "all"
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
            }`;

  return (
    <div
      ref={containerRef}
      data-testid="asset-workspace-root"
      className="console-page console-management flex flex-1 min-w-0 min-h-0 flex-col h-full overflow-hidden"
    >
      <main
        data-testid="asset-main-canvas"
        className="flex flex-1 min-w-0 min-h-0 flex-col overflow-y-auto lg:overflow-hidden"
      >
        {/* Full-width compact PageHeader (aligns h1 across all admin views) */}
        <div className="shrink-0 border-b border-border bg-surface/60">
          <div className="mx-auto w-full max-w-[1680px] px-4 pt-3.5 pb-3 sm:px-5 sm:pt-4 sm:pb-3 2xl:px-8">
            <PageHeader
              title="素材库"
              description="项目级多媒体与图表静态资产中心；移动或改名不改变素材 ID、不可变版本与已发布引用。"
              meta={
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone="neutral" data-asset-location-breadcrumb="">
                    {scopeLocationLabel}
                  </StatusBadge>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {pageLabel} · 本页 {items.length} 项
                  </span>
                </div>
              }
              actions={
                <>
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
                    <Button type="button" size="sm" onClick={openUpload}>
                      <ConsoleIcon name="upload" size={16} />
                      <span>上传素材</span>
                    </Button>
                  )}
                </>
              }
            />
          </div>
        </div>

        {/* Lower Split Workspace: Collapsible w-52 Folder Sidebar + Main Assets Canvas + Adaptive Inspector */}
        <div className="flex flex-1 min-w-0 min-h-0 lg:overflow-hidden">
          {/* 一级文件夹导航（P2-T039）：系统视图 + 项目内平级文件夹。
              桌面侧栏与窄屏 Sheet 按 matchMedia 互斥渲染，属性只在活动表面存在。 */}
          {desktopNav && !folderCollapsed && (
            <aside
              aria-label="素材库文件夹导航"
              data-testid="asset-folder-sidebar"
              className="console-sidebar flex w-52 shrink-0 flex-col border-r"
            >
              <div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-3">
                <span className="text-xs font-semibold text-foreground">
                  素材导航
                </span>
                <Button
                  ref={folderCollapseBtnRef}
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  data-testid="asset-folder-collapse-btn"
                  aria-label="收起文件夹栏"
                  title="收起文件夹栏"
                  onClick={() => {
                    setFolderCollapsed(true);
                    if (typeof requestAnimationFrame === "function") {
                      requestAnimationFrame(() =>
                        folderExpandBtnRef.current?.focus({
                          preventScroll: true,
                        }),
                      );
                    }
                  }}
                >
                  <ConsoleIcon name="panel_left_close" size={16} />
                </Button>
              </div>
              {folderNav}
            </aside>
          )}
          {/* 窄屏文件夹抽屉：Radix Sheet 负责焦点陷阱、Esc 与滚动锁。
              受控 open 关闭即卸载 Portal，Radix onCloseAutoFocus 不会执行：
              OverlayFocusRestorer 在挂载时捕获打开者、卸载时归还焦点。 */}
          <Sheet
            open={foldersOpen}
            onOpenChange={(open) => {
              if (!open) setFoldersOpen(false);
            }}
          >
            <SheetContent
              side="left"
              aria-label="素材库文件夹导航"
              showCloseButton={false}
              className="w-64 gap-0 p-0"
              // 旧 dialogA11y 契约：打开时初始焦点落在首个控件（关闭按钮）。
              onOpenAutoFocus={(event) => {
                event.preventDefault();
                folderSheetCloseRef.current?.focus();
              }}
            >
              <OverlayFocusRestorer />
              <div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-3">
                <span className="text-xs font-semibold text-foreground">
                  素材导航
                </span>
                <button
                  ref={folderSheetCloseRef}
                  type="button"
                  className="p-1 text-muted-foreground hover:text-foreground"
                  aria-label="关闭文件夹导航"
                  onClick={() => setFoldersOpen(false)}
                >
                  <ConsoleIcon name="close" size={16} />
                </button>
              </div>
              {folderNav}
            </SheetContent>
          </Sheet>

          {/* Center Scrollable Asset Canvas */}
          <div className="flex flex-1 min-w-0 flex-col bg-[var(--console-canvas)] lg:overflow-hidden">
            {/* Integrated FilterToolbar pinned to the right asset canvas */}
            <FilterToolbar
              variant="flush"
              className="shrink-0 sm:px-5"
              searchValue={searchInput}
              onSearchChange={setSearchInput}
              searchPlaceholder="搜索素材名称或默认 AltText（服务端筛选）..."
              searchAriaLabel="搜索素材"
              hasActiveFilters={hasActiveAssetFilters}
              onReset={resetAssetFilters}
              filters={[
                ...(scope.kind === "folder"
                  ? [
                      {
                        id: "asset-scope-filter",
                        label: "搜索范围",
                        value: projectSearch ? "project" : "folder",
                        onChange: (value: string) =>
                          setProjectSearch(value === "project"),
                        className: "w-32",
                        options: [
                          { value: "folder", label: "当前文件夹" },
                          { value: "project", label: "整个项目" },
                        ],
                      },
                    ]
                  : []),
                {
                  id: "asset-type-filter",
                  label: "素材类型过滤",
                  value: typeFilter,
                  onChange: (val) => setTypeFilter(val as AssetTypeFilter),
                  className: "w-36",
                  options: [
                    { value: "all", label: "全部类型" },
                    { value: "image", label: "可插入图片" },
                    { value: "png", label: "PNG 图片" },
                    { value: "svg", label: "SVG 矢量图" },
                    { value: "pdf", label: "PDF 附件" },
                  ],
                },
                ...(!recentView
                  ? [
                      {
                        id: "asset-sort-filter",
                        label: "排序方式",
                        value: sortBy,
                        onChange: (val: string) => setSortBy(val as AssetSort),
                        className: "w-36",
                        options: [
                          { value: "updated", label: "最新更新" },
                          { value: "name", label: "文件名 A-Z" },
                          { value: "size", label: "文件大小降序" },
                        ],
                      },
                    ]
                  : []),
              ]}
              extraFilters={
                recentView ? (
                  <span className="flex min-h-8 items-center rounded-md border border-border bg-secondary px-2.5 text-xs text-muted-foreground">
                    按最近添加
                  </span>
                ) : undefined
              }
              trailing={
                <div className="flex flex-wrap items-center gap-2">
                  {desktopNav && folderCollapsed && (
                    <Button
                      ref={folderExpandBtnRef}
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="asset-folder-expand-btn"
                      aria-label="展开文件夹栏"
                      title="展开文件夹栏"
                      onClick={() => {
                        setFolderCollapsed(false);
                        if (typeof requestAnimationFrame === "function") {
                          requestAnimationFrame(() =>
                            folderCollapseBtnRef.current?.focus({
                              preventScroll: true,
                            }),
                          );
                        }
                      }}
                    >
                      <ConsoleIcon name="panel_left_open" size={14} />
                      <span>文件夹</span>
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setFoldersOpen(true)}
                    className="lg:hidden"
                    aria-label="打开文件夹导航"
                  >
                    <ConsoleIcon name="folder_open" size={14} />
                    <span>文件夹</span>
                  </Button>
                  <div className="inline-flex items-center rounded-lg border border-border bg-muted p-0.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setViewMode("grid")}
                      aria-pressed={viewMode === "grid"}
                      className={`flex h-7 items-center gap-1 rounded-md px-2 text-xs ${
                        viewMode === "grid"
                          ? "bg-surface font-semibold text-foreground shadow-xs hover:bg-surface hover:text-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                      aria-label="网格视图"
                    >
                      <ConsoleIcon name="grid_view" size={14} />
                      <span>网格</span>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setViewMode("list")}
                      aria-pressed={viewMode === "list"}
                      className={`flex h-7 items-center gap-1 rounded-md px-2 text-xs ${
                        viewMode === "list"
                          ? "bg-surface font-semibold text-foreground shadow-xs hover:bg-surface hover:text-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                      aria-label="列表视图"
                    >
                      <ConsoleIcon name="format_list_bulleted" size={14} />
                      <span>列表</span>
                    </Button>
                  </div>
                </div>
              }
            />

            {canOrganize && selectedIds.size > 0 && (
              <div
                data-asset-selection-bar
                className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-primary/25 bg-accent/80 px-4 py-1.5 text-xs sm:px-5"
              >
                <span className="text-accent-foreground">
                  已选 <strong>{selectedIds.size}</strong> 项
                  <span className="ml-1 opacity-75">
                    （首版仅限当前页；换页或改条件会清除勾选）
                  </span>
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="xs"
                    onClick={openMoveDialog}
                    disabled={loading || !!error || moveSelectionChanged}
                  >
                    <ConsoleIcon name="drive_file_move" size={15} />
                    移动到…
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => setSelectedIds(new Set())}
                  >
                    清除选择
                  </Button>
                </div>
              </div>
            )}

            <div className="flex flex-1 min-h-0 flex-col lg:overflow-y-auto">
              {auxError && (
                <div className="mx-4 mt-3 sm:mx-6">
                  <AuxiliaryNotice message={auxError} />
                </div>
              )}
              {/* Feedback Alert */}
              {actionError && (
                <div
                  role="alert"
                  className="mx-4 mt-3 flex items-center justify-between rounded-lg border border-destructive-border bg-destructive-surface p-3 text-xs text-destructive-surface-foreground sm:mx-6"
                >
                  <span>{actionError.message}</span>
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    className="h-auto p-0 text-destructive"
                    onClick={() => setActionError(null)}
                  >
                    关闭
                  </Button>
                </div>
              )}
              {feedbackMsg && (
                <div className="mx-4 mt-3 flex items-center justify-between rounded-lg border border-success-border bg-success-surface p-3 text-xs text-success-surface-foreground sm:mx-6">
                  <div className="flex items-center gap-2">
                    <ConsoleIcon
                      name="check_circle"
                      size={18}
                      className="text-success"
                    />
                    <span>{feedbackMsg}</span>
                  </div>
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    className="h-auto p-0 text-success"
                    aria-label="关闭提示"
                    onClick={() => setFeedbackMsg(null)}
                  >
                    <ConsoleIcon name="close" size={16} />
                  </Button>
                </div>
              )}

              {/* Scrollable Canvas */}
              <div className="mx-auto w-full max-w-[1680px] flex-1 space-y-3 px-4 py-3.5 sm:px-5 2xl:px-8">
                {/* Asset Grid / List Mode — one page of summaries, no per-row fetch */}
                {loading ? (
                  <AsyncState
                    state="loading"
                    variant="page"
                    loadingLabel="正在加载素材资源…"
                  />
                ) : error ? (
                  <AsyncState
                    state="error"
                    variant="page"
                    error={error}
                    title="载入素材库遇到错误"
                    primaryAction={{
                      label: "重试",
                      onClick: () => setReloadToken((token) => token + 1),
                    }}
                    secondaryAction={{
                      label: "重新登录",
                      onClick: () => (window.location.hash = "#/login"),
                    }}
                  />
                ) : items.length === 0 ? (
                  search.trim() || typeFilter !== "all" ? (
                    <AsyncState
                      state="no-results"
                      variant="page"
                      title="素材库暂无匹配内容"
                      description="没有素材符合当前搜索与筛选条件"
                      primaryAction={{
                        label: "清除筛选条件",
                        onClick: () => {
                          setSearchInput("");
                          setSearch("");
                          setTypeFilter("all");
                        },
                      }}
                    />
                  ) : scope.kind === "folder" ? (
                    <AsyncState
                      state="empty"
                      variant="page"
                      icon="folder_open"
                      title="该文件夹暂无素材"
                      description="上传时选择此文件夹，或从其他视图勾选素材后「移动到…」到这里。"
                    />
                  ) : scope.kind === "ungrouped" ? (
                    <AsyncState
                      state="empty"
                      variant="page"
                      icon="inbox"
                      title="没有未分组素材"
                      description="当前项目所有素材都已归入文件夹。"
                    />
                  ) : scope.kind === "recent" ? (
                    <AsyncState
                      state="empty"
                      variant="page"
                      icon="schedule"
                      title="还没有可显示的素材"
                      description="点击上方“+ 上传素材”添加素材；最近添加按首次上传时间排列。"
                    />
                  ) : (
                    <AsyncState
                      state="empty"
                      variant="page"
                      icon="perm_media"
                      title="素材库暂无内容"
                      description="点击上方“+ 上传素材”添加新的媒体或架构图"
                    />
                  )
                ) : viewMode === "grid" ? (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,212px),1fr))] gap-3">
                    {items.map((item) => {
                      const isSelected =
                        item.assetId === selectedAsset?.assetId;
                      const isChecked = selectedIds.has(item.assetId);
                      const citCount = citationCounts[item.assetId] ?? 0;
                      const version = item.currentVersion;
                      const ext =
                        version.mediaType.split("/")[1]?.toUpperCase() ||
                        "FILE";
                      const sizeText = formatByteSize(version.byteSize);
                      const dimensions = describeSourceDimensions(
                        version.image,
                      );
                      const meaningfulTags = (item.tags ?? []).filter(
                        (t) => t !== "素材",
                      );

                      return (
                        <div
                          key={item.assetId}
                          tabIndex={0}
                          data-asset-card={item.assetId}
                          data-asset-card-selected={
                            isSelected ? "true" : "false"
                          }
                          onClick={(event) =>
                            openAssetInspector(item, event.currentTarget)
                          }
                          onKeyDown={(event) => {
                            if (event.key !== "Enter" && event.key !== " ")
                              return;
                            if (event.target !== event.currentTarget) return;
                            event.preventDefault();
                            openAssetInspector(item, event.currentTarget);
                          }}
                          className={`group relative flex flex-col gap-2 bg-card rounded-xl p-2 border transition-[border-color,box-shadow,background-color] duration-150 cursor-pointer ${
                            isSelected
                              ? "border-primary bg-accent/20 ring-2 ring-primary/20 shadow-sm"
                              : isChecked
                                ? "border-primary/60 bg-accent/10 shadow-xs"
                                : "border-border hover:border-muted-foreground/45 hover:shadow-sm"
                          }`}
                        >
                          {/* 卡片是可聚焦容器（tabIndex+Enter/Space 激活）而非
                        role=button：可聚焦后代（勾选框/位置链接）处于
                        交互角色内部会触发 axe nested-interactive；脚本
                        契约（data-asset-card 属性、focus、Enter、后代
                        查询）与旧 DOM 一致。内容层 pointer-events-none
                        让点击穿透到容器，交互后代自行恢复命中。 */}
                          {/* Thumbnail Stage — 内嵌画框 + 4:3 比例；进入可视区才请求该精确版本的 thumbnail */}
                          <div
                            className={`aspect-[4/3] w-full rounded-sm border flex items-center justify-center overflow-hidden relative pointer-events-none transition-colors duration-150 ${
                              isSelected
                                ? "bg-secondary/75 border-border/70"
                                : "bg-secondary/50 border-border/50 group-hover:bg-secondary/70"
                            }`}
                          >
                            {canOrganize && (
                              <span className="absolute top-2 right-2 z-10 inline-flex items-center justify-center w-5 h-5 pointer-events-auto">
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
                                    className="w-5 h-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-xs peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-1"
                                  >
                                    <ConsoleIcon name="check" size={13} />
                                  </span>
                                ) : (
                                  <span
                                    aria-hidden="true"
                                    className={`w-5 h-5 rounded-full border border-input bg-card/95 transition-opacity duration-150 flex items-center justify-center shadow-xs peer-focus-visible:opacity-100 peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-1 ${
                                      selectedIds.size > 0
                                        ? "opacity-100"
                                        : "opacity-0 group-hover:opacity-100 max-md:opacity-100"
                                    }`}
                                  />
                                )}
                              </span>
                            )}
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
                              iconClassName="text-muted-foreground"
                              iconSize={32}
                            />
                          </div>

                          {/* Card Body */}
                          <div className="px-1 pb-1 flex-1 flex flex-col gap-2 pointer-events-none">
                            <div className="flex items-center justify-between gap-2 min-w-0">
                              <h2
                                className="text-[13px] leading-5 font-medium text-foreground truncate"
                                title={item.name}
                              >
                                {item.name}
                              </h2>
                              <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] leading-4 text-muted-foreground tabular-nums">
                                v{version.version}
                              </span>
                            </div>
                            {(showLocation || meaningfulTags.length > 0) && (
                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                {showLocation &&
                                  (item.folderId ? (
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
                                      title={`打开所在位置：${item.folderName ?? "文件夹"}`}
                                      aria-label={`打开所在位置：${item.folderName ?? "文件夹"}`}
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-secondary hover:bg-accent text-secondary-foreground hover:text-primary text-[11px] leading-4 transition-colors cursor-pointer pointer-events-auto max-w-full"
                                    >
                                      <ConsoleIcon
                                        name="folder"
                                        size={12}
                                        className="shrink-0"
                                      />
                                      <span className="truncate">
                                        {item.folderName ?? "文件夹"}
                                      </span>
                                      <ConsoleIcon
                                        name="chevron_right"
                                        size={12}
                                        className="shrink-0 opacity-60"
                                      />
                                    </button>
                                  ) : (
                                    <span
                                      data-asset-location={item.assetId}
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-secondary text-muted-foreground text-[11px] leading-4 max-w-full"
                                      title="所在位置：未分组"
                                    >
                                      <ConsoleIcon
                                        name="folder"
                                        size={12}
                                        className="shrink-0"
                                      />
                                      <span className="truncate">未分组</span>
                                    </span>
                                  ))}
                                {meaningfulTags.map((tag) => (
                                  <span
                                    key={tag}
                                    className="px-1.5 py-0.5 bg-secondary text-muted-foreground rounded text-[11px] leading-4"
                                  >
                                    {tag}
                                  </span>
                                ))}
                              </div>
                            )}
                            <div className="mt-auto flex items-center justify-between gap-2 text-[11px] leading-4 text-muted-foreground font-mono tabular-nums">
                              <span className="truncate">
                                <span className="text-secondary-foreground font-medium">
                                  {ext}
                                </span>{" "}
                                · {sizeText} · {dimensions}
                              </span>
                              {capabilities.citations && citCount > 0 ? (
                                <span className="shrink-0 font-sans font-medium text-primary">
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
                  <Section
                    ariaLabel="素材列表"
                    variant="flush"
                    footer={
                      !capabilities.citations ? (
                        <p
                          data-testid="asset-citations-contract-banner"
                          className="text-xs text-muted-foreground"
                        >
                          引用统计说明：正式契约暂未提供跨文档引用聚合统计，列表「引用位置」统一显示为
                          —；点击单条素材可查看版本与不可变约束详情。
                        </p>
                      ) : undefined
                    }
                  >
                    <div
                      className="overflow-x-auto"
                      role="region"
                      aria-label="素材表格"
                      tabIndex={0}
                    >
                      <Table className="min-w-[680px] text-xs">
                        <TableHeader className="bg-secondary/40 border-b border-border text-muted-foreground font-medium">
                          <TableRow>
                            {canOrganize && (
                              <TableHead className="py-2.5 px-2 w-8">
                                <span className="sr-only">选择</span>
                              </TableHead>
                            )}
                            <TableHead className="py-2.5 px-3">
                              名称与版本
                            </TableHead>
                            {showLocation && (
                              <TableHead className="py-2.5 px-3">
                                所在位置
                              </TableHead>
                            )}
                            <TableHead className="py-2.5 px-3">
                              格式与大小
                            </TableHead>
                            <TableHead className="py-2.5 px-3">
                              默认 AltText
                            </TableHead>
                            <TableHead className="py-2.5 px-3">
                              <span className="inline-flex items-center gap-1">
                                <span>引用位置</span>
                                {!capabilities.citations && (
                                  <HelpTip
                                    label="引用位置说明"
                                    content="正式契约暂未提供素材跨文档引用聚合统计，列表统一显示为 —。"
                                  />
                                )}
                              </span>
                            </TableHead>
                            <TableHead className="py-2.5 px-3">
                              更新时间
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <tbody className="divide-y divide-border/60">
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
                                data-asset-row={item.assetId}
                                data-asset-row-selected={
                                  isSelected ? "true" : "false"
                                }
                                onClick={(event) =>
                                  openAssetInspector(item, event.currentTarget)
                                }
                                className={`hover:bg-secondary/40 cursor-pointer border-b border-border/40 last:border-b-0 ${
                                  isSelected ? "bg-accent/60" : ""
                                }`}
                              >
                                {canOrganize && (
                                  <td className="py-2.5 px-2">
                                    <input
                                      type="checkbox"
                                      checked={selectedIds.has(item.assetId)}
                                      onChange={() =>
                                        toggleSelected(item.assetId)
                                      }
                                      onClick={(event) =>
                                        event.stopPropagation()
                                      }
                                      aria-label={`选择素材 ${item.name}`}
                                      data-asset-select={item.assetId}
                                      className="h-4 w-4 rounded border-border accent-primary cursor-pointer"
                                    />
                                  </td>
                                )}
                                <td className="py-2.5 px-3">
                                  {/* 打开详情是真实按钮（data-asset-row 契约）；
                                行本身不再承载 role=button，避免可聚焦后代
                                嵌套（axe nested-interactive）。 */}
                                  {/* 键盘/读屏打开详情的真实按钮；行点击为鼠标
                                便捷路径（tr 不带交互角色，避免可聚焦后代
                                嵌套）。 */}
                                  <button
                                    type="button"
                                    aria-label={`打开素材详情：${item.name}`}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      openAssetInspector(
                                        item,
                                        event.currentTarget,
                                      );
                                    }}
                                    className="flex items-center gap-2 text-left cursor-pointer rounded focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                                  >
                                    <ConsoleIcon
                                      name={typeIcon}
                                      size={14}
                                      className="text-muted-foreground"
                                    />
                                    <span className="font-mono px-1 bg-secondary text-foreground rounded text-[10px]">
                                      v{version.version}
                                    </span>
                                    <span className="font-medium text-foreground">
                                      {item.name}
                                    </span>
                                  </button>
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
                                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-secondary text-muted-foreground text-[10px] hover:underline cursor-pointer"
                                        title="打开所在位置"
                                      >
                                        <ConsoleIcon name="folder" size={12} />
                                        {item.folderName ?? "未分组"}
                                      </button>
                                    ) : (
                                      <span
                                        data-asset-location={item.assetId}
                                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-secondary text-muted-foreground text-[10px]"
                                      >
                                        <ConsoleIcon name="folder" size={12} />
                                        未分组
                                      </span>
                                    )}
                                  </td>
                                )}
                                <td className="py-2.5 px-3 font-mono text-xs text-muted-foreground">
                                  {version.mediaType} ·{" "}
                                  {formatByteSize(version.byteSize)}
                                  <span>
                                    {" "}
                                    · {describeSourceDimensions(version.image)}
                                  </span>
                                </td>
                                <td className="py-2.5 px-3 text-muted-foreground italic truncate max-w-xs">
                                  {item.defaultAltText || "—"}
                                </td>
                                <td className="py-2.5 px-3">
                                  <span
                                    className={`font-medium ${
                                      (citationCounts[item.assetId] ?? 0) > 0
                                        ? "text-primary"
                                        : "text-muted-foreground"
                                    }`}
                                  >
                                    {!capabilities.citations
                                      ? "—"
                                      : (citationCounts[item.assetId] ?? 0) > 0
                                        ? `${citationCounts[item.assetId]} 处引用`
                                        : "未引用"}
                                  </span>
                                </td>
                                <td className="py-2.5 px-3 text-xs text-muted-foreground">
                                  {new Date(
                                    version.createdAt,
                                  ).toLocaleDateString()}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </Table>
                    </div>
                  </Section>
                )}

                {/* Cursor pagination: 上一页复用已记录游标；服务端无同范围总数 */}
                <PaginationBar
                  summary={
                    <span>
                      {pageLabel} · 本页{" "}
                      <span className="font-medium text-foreground">
                        {items.length}
                      </span>{" "}
                      项 · 每页 {PAGE_SIZE} 项
                      <span className="text-muted-foreground">
                        （服务端未提供同范围总数，仅按游标翻页）
                      </span>
                    </span>
                  }
                  onPrev={handlePreviousPage}
                  onNext={handleNextPage}
                  prevDisabled={pageIndex === 0 || loading}
                  nextDisabled={!nextCursor || loading}
                  loading={loading}
                  className="border-border"
                />
              </div>
            </div>
          </div>

          {/* RIGHT INSPECTOR PANEL (288px / w-72, container-adaptive: inline >= 1120px, Sheet drawer < 1120px) */}
          {(() => {
            if (!selectedAsset) return null;
            if (showInlineInspector && !inspectorOpen) return null;
            const inspectorInner = (
              <>
                {/* Inspector Header */}
                <div className="h-10 px-4 border-b border-border flex items-center justify-between bg-[var(--console-canvas)] shrink-0">
                  <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                    <ConsoleIcon
                      name="info"
                      size={16}
                      className="text-primary"
                    />
                    素材详情与引用快照
                  </span>
                  <button
                    type="button"
                    data-testid="asset-inspector-close-btn"
                    onClick={closeInspector}
                    className="text-muted-foreground hover:text-foreground p-1 rounded"
                    aria-label="关闭面板"
                  >
                    <ConsoleIcon name="close" size={16} />
                  </button>
                </div>

                {/* Inspector Content */}
                <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
                  {/* Preview — 精确当前版本的衍生大图（P2-T038）：只在
                previewState=ready 时读 large，远端字节不外泄原件。 */}
                  <div className="relative rounded-lg border border-border overflow-hidden bg-secondary/40 group">
                    <div className="w-full h-44 flex items-center justify-center text-muted-foreground">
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
                        iconClassName="text-muted-foreground"
                        iconSize={54}
                      />
                    </div>
                    <span className="absolute bottom-2 right-2 px-1.5 py-0.5 bg-slate-900/85 backdrop-blur-xs text-white rounded text-[10px] font-mono shadow-xs">
                      {describeSourceDimensions(imageInfo)}
                    </span>
                    <span className="absolute top-2 left-2 px-1.5 py-0.5 bg-primary text-primary-foreground rounded text-[10px] font-semibold shadow-xs">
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
                            alt:
                              selectedAsset.defaultAltText ||
                              selectedAsset.name,
                            image: imageInfo,
                            latestVersion: currentVersionNumber,
                          })
                        }
                        data-asset-viewer-trigger={selectedAsset.assetId}
                        aria-label="查看大图"
                        className="absolute bottom-2 left-2 h-7 px-2 rounded bg-card/90 hover:bg-card text-foreground text-[11px] font-medium shadow-xs flex items-center gap-1 cursor-pointer"
                      >
                        <ConsoleIcon name="open_in_full" size={14} />
                        查看大图
                      </button>
                    )}
                  </div>

                  {/* Metadata Specification Table */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                        元数据属性
                      </h3>
                      <button
                        type="button"
                        onClick={() => setModal("versions")}
                        className="text-primary hover:underline text-[11px] font-medium"
                      >
                        版本历史 (v{selectedVersion})
                      </button>
                    </div>

                    <div className="bg-secondary/40 rounded-lg p-2.5 border border-border space-y-2 text-xs">
                      <div className="flex justify-between items-baseline gap-2">
                        <span className="text-muted-foreground shrink-0">
                          文件名:
                        </span>
                        <span
                          className="font-mono font-medium text-foreground truncate max-w-[156px]"
                          title={selectedAsset.name}
                        >
                          {selectedAsset.name}
                        </span>
                      </div>
                      <div className="flex justify-between items-baseline gap-2">
                        <span className="text-muted-foreground shrink-0">
                          尺寸与比例:
                        </span>
                        <span className="text-foreground font-mono truncate">
                          {describeDimensionsDetailed(imageInfo)}
                        </span>
                      </div>
                      <div className="flex justify-between items-baseline gap-2">
                        <span className="text-muted-foreground shrink-0">
                          格式与大小:
                        </span>
                        <span className="text-foreground font-mono truncate">
                          {displayedVersion?.mediaType ?? "未提供"} ·{" "}
                          {formatByteSize(displayedVersion?.byteSize)}
                        </span>
                      </div>
                      <div className="flex justify-between items-center gap-2">
                        <span className="text-muted-foreground shrink-0">
                          SHA-256:
                        </span>
                        {displayedSha ? (
                          <CopyableId
                            value={displayedSha}
                            label="当前版本 SHA-256"
                          />
                        ) : (
                          <span className="text-muted-foreground font-mono text-[10px]">
                            读取中…
                          </span>
                        )}
                      </div>
                      <div className="pt-1.5 border-t border-border/80">
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-muted-foreground font-medium">
                            替代文本 (Alt Text 默认值):
                          </span>
                          <button
                            type="button"
                            onClick={() => setModal("edit_alt")}
                            className="text-primary hover:underline text-[11px] font-medium cursor-pointer"
                          >
                            [编辑]
                          </button>
                        </div>
                        <p className="text-[11px] text-foreground bg-card p-1.5 rounded border border-border leading-relaxed italic">
                          “
                          {selectedAsset.defaultAltText || "未设置默认 AltText"}
                          ”
                        </p>
                        <span className="text-[10px] text-muted-foreground block mt-1">
                          在素材库维护全局默认值，文档引用节点可按上下文独立覆写
                        </span>
                      </div>
                      <div className="flex justify-between items-baseline pt-1 border-t border-border/80 text-[11px]">
                        <span className="text-muted-foreground">上传者:</span>
                        <span className="text-foreground font-medium">
                          {selectedAsset.uploader ??
                            "未提供（契约无上传者字段）"}{" "}
                          ·{" "}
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
                        <h3 className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                          站点与文档引用
                        </h3>
                        <span className="text-[11px] text-foreground font-medium">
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
                        <span className="text-[10px] text-muted-foreground bg-secondary px-1.5 py-0.5 rounded font-mono">
                          不可变锁定
                        </span>
                        {citations.length > 4 && (
                          <button
                            type="button"
                            onClick={() =>
                              setCitationsExpanded(!citationsExpanded)
                            }
                            className="text-primary hover:underline text-[11px] font-medium cursor-pointer"
                          >
                            {citationsExpanded
                              ? "收起"
                              : `查看全部 (${citations.length})`}
                          </button>
                        )}
                      </div>
                    </div>

                    {!capabilities.citations ? (
                      <div className="p-3 bg-secondary/40 rounded-lg border border-border text-center text-muted-foreground text-xs">
                        引用信息未开放：正式契约没有素材引用聚合操作，此处不显示推测的文档或站点引用。
                      </div>
                    ) : citations.length === 0 ? (
                      <div className="p-3 bg-secondary/40 rounded-lg border border-border text-center text-muted-foreground text-xs italic">
                        当前素材未在任何文档或站点中被引用
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {(citationsExpanded
                          ? citations
                          : citations.slice(0, 4)
                        ).map((cit) => (
                          <div
                            key={cit.id}
                            className="p-2 rounded-lg border border-border bg-card hover:border-primary/40 transition-colors flex items-center justify-between text-xs"
                          >
                            <div className="flex items-center gap-1.5 truncate min-w-0">
                              <ConsoleIcon
                                name={
                                  cit.type === "document"
                                    ? "article"
                                    : "language"
                                }
                                size={15}
                                className="text-muted-foreground shrink-0"
                              />
                              <span
                                className="text-foreground truncate font-medium"
                                title={cit.title}
                              >
                                {cit.title}
                              </span>
                            </div>
                            <span
                              className={`font-mono text-[10px] px-1.5 py-0.5 rounded flex-shrink-0 ${
                                cit.lockedVersion === selectedVersion
                                  ? "bg-secondary text-muted-foreground"
                                  : "bg-warning-surface text-warning-surface-foreground border border-warning-border"
                              }`}
                            >
                              锁定快照: v{cit.lockedVersion}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Inspector Footer Actions */}
                <div className="p-4 border-t border-border bg-card space-y-2 flex-shrink-0">
                  {historicalVersion && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setViewedVersion(null)}
                      className="w-full border-primary/30 bg-accent hover:bg-accent/80 text-accent-foreground"
                    >
                      <ConsoleIcon name="history_toggle_off" size={16} />
                      <span>回到当前版本 v{currentVersionNumber}</span>
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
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
                    className="w-full"
                  >
                    <ConsoleIcon name="published_with_changes" size={16} />
                    <span>
                      替换此素材 (生成 v{currentVersionNumber + 1} 版本)
                    </span>
                  </Button>
                  <p className="text-[11px] text-muted-foreground leading-tight text-center">
                    替换为 v{currentVersionNumber + 1}{" "}
                    版本将保留历史发布对旧快照的固定引用，不会破坏既有站点构建与不可变版本。
                  </p>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleDownload()}
                    className="w-full"
                  >
                    <ConsoleIcon
                      name="download"
                      size={16}
                      className="text-muted-foreground"
                    />
                    <span>下载 v{inspectedVersion} 精确版本源文件</span>
                  </Button>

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
                        scheduleFeedbackClear(4000);
                      }}
                      className="w-full h-7 text-destructive hover:bg-destructive-surface rounded text-xs transition-colors flex items-center justify-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <ConsoleIcon name="archive" size={15} />
                      <span>{demo ? "归档此素材" : "素材归档未开放"}</span>
                    </button>
                    <p className="text-[10px] text-muted-foreground text-center mt-0.5">
                      {demo
                        ? "严谨标注: 仅归档，杜绝物理硬删除破坏历史引用"
                        : "正式契约没有素材归档操作；版本不可变，旧引用按精确版本保留。"}
                    </p>
                  </div>
                </div>
              </>
            );
            if (showInlineInspector) {
              return (
                <aside
                  ref={asideRef}
                  role="complementary"
                  aria-label="素材详情面板"
                  className="console-inspector h-full flex flex-col z-20"
                >
                  {inspectorInner}
                </aside>
              );
            }
            return (
              <Sheet
                open={drawerOpen}
                onOpenChange={(open) => {
                  if (!open) closeInspector();
                }}
              >
                <SheetContent
                  side="right"
                  showCloseButton={false}
                  aria-label="素材详情面板"
                  data-testid="asset-inspector-drawer"
                  className="console-inspector flex h-full w-72 max-w-full flex-col gap-0 p-0 sm:max-w-sm"
                  onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    restoreInspectorFocus();
                  }}
                >
                  <SheetTitle className="sr-only">
                    素材详情与引用快照
                  </SheetTitle>
                  {inspectorInner}
                </SheetContent>
              </Sheet>
            );
          })()}
        </div>
      </main>

      {/* Upload New Asset Modal */}
      {modal === "upload" && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setModal(null);
          }}
        >
          <DialogContent layout="panel" size="lg" aria-label="上传新素材">
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ConsoleIcon name="upload" size={18} className="text-primary" />
                <span>上传新素材</span>
              </DialogTitle>
            </DialogHeader>
            <DialogBody>
              <div className="space-y-1.5">
                <Label htmlFor="asset-upload-files">源文件 *（可多选）</Label>
                <input
                  id="asset-upload-files"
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
                  className="w-full text-[13px] border border-border rounded-lg p-1.5 bg-surface"
                />
                <span className="text-xs text-muted-foreground block">
                  明确支持 PNG、JPEG、WebP、SVG 与 PDF，单个文件上限 8
                  MiB；类型与内容由服务端严格校验。
                </span>
              </div>

              {uploadQueue.length > 0 && (
                <div className="space-y-2" data-upload-queue="true">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>本批 {uploadQueue.length} 个文件</span>
                    {uploadSummary && (
                      <span className="text-success">{uploadSummary}</span>
                    )}
                  </div>
                  {uploadQueue.map((task) => (
                    <div
                      key={task.id}
                      data-upload-queue-item={task.fileName}
                      data-upload-status={task.status}
                      className={`p-2.5 rounded-lg border space-y-1.5 ${
                        task.status === "failed"
                          ? "bg-destructive-surface border-destructive-border"
                          : task.status === "completed"
                            ? "bg-success-surface border-success-border"
                            : "bg-secondary/40 border-border"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[13px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <ConsoleIcon
                            name={
                              task.status === "failed"
                                ? "error"
                                : task.status === "completed"
                                  ? "check_circle"
                                  : "sync"
                            }
                            size={16}
                            className={
                              task.status === "failed"
                                ? "text-destructive"
                                : task.status === "completed"
                                  ? "text-success"
                                  : "text-primary"
                            }
                          />
                          <span
                            className="font-medium text-foreground truncate"
                            title={task.fileName}
                          >
                            {task.fileName}
                          </span>
                          <span className="text-[11px] font-mono text-muted-foreground shrink-0">
                            {task.mediaType
                              ? mediaTypeLabel[task.mediaType]
                              : "不支持"}{" "}
                            · {formatByteSize(task.fileSize)}
                          </span>
                        </div>
                        <span className="text-[11px] font-mono text-muted-foreground shrink-0">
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
                      <Progress
                        value={Math.round(task.progress * 100)}
                        aria-label={`${task.fileName} 上传进度`}
                        className={
                          task.status === "failed"
                            ? "bg-destructive/20 [&>[data-slot=progress-indicator]]:bg-destructive"
                            : task.status === "completed"
                              ? "bg-success/20 [&>[data-slot=progress-indicator]]:bg-success"
                              : undefined
                        }
                      />
                      {task.error && (
                        <p className="text-xs text-destructive" role="alert">
                          {task.error}
                        </p>
                      )}
                      {task.duplicateId && task.status !== "completed" && (
                        <div className="p-2 rounded bg-warning-surface border border-warning-border text-xs text-warning-surface-foreground space-y-1">
                          <p>
                            同一位置已有同名素材「{task.duplicateName}
                            」。默认会保留为独立素材；如需更新该素材请显式替换。
                          </p>
                          {task.replaceTargetId ? (
                            <div className="flex items-center gap-2">
                              <span className="font-medium">
                                将替换既有素材 ID: {task.replaceTargetId}
                              </span>
                              <Button
                                type="button"
                                variant="link"
                                size="xs"
                                className="h-auto p-0 underline"
                                onClick={() => keepUploadIndependent(task.id)}
                                disabled={uploadBusy || !!task.submission}
                              >
                                改为独立新建
                              </Button>
                            </div>
                          ) : task.duplicateCanReplace && !task.submission ? (
                            <Button
                              type="button"
                              variant="link"
                              size="xs"
                              className="h-auto p-0 underline font-medium"
                              onClick={() => bindUploadReplacement(task.id)}
                              disabled={uploadBusy}
                            >
                              替换已有素材（绑定 ID）
                            </Button>
                          ) : null}
                        </div>
                      )}
                      {task.status === "failed" && (
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            variant="link"
                            size="xs"
                            className="h-auto p-0 font-semibold"
                            onClick={() => handleUploadRetry(task.id)}
                            disabled={
                              uploadBusy ||
                              !task.mediaType ||
                              task.fileSize <= 0 ||
                              task.fileSize > MAX_UPLOAD_BYTES
                            }
                          >
                            只重试此项
                          </Button>
                          <Button
                            type="button"
                            variant="link"
                            size="xs"
                            className="h-auto p-0 text-muted-foreground"
                            onClick={() => removeUploadItem(task.id)}
                            disabled={uploadBusy}
                          >
                            移除
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="asset-upload-folder">归属文件夹</Label>
                <SelectControl
                  id="asset-upload-folder"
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
                <span className="text-xs text-muted-foreground block">
                  从具体文件夹上传默认归入该文件夹；系统视图上传默认「未分组」。
                </span>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="asset-upload-alt">
                  默认 AltText（单文件时生效）
                </Label>
                <Input
                  id="asset-upload-alt"
                  name="defaultAltText"
                  type="text"
                  placeholder="留空时使用文件名"
                  value={createAltText}
                  disabled={uploadBusy}
                  onChange={(e) => setCreateAltText(e.target.value)}
                />
                <span className="text-xs text-muted-foreground block">
                  多文件上传时逐文件使用文件名作为默认值；文档引用仍可独立覆写。
                </span>
              </div>
            </DialogBody>

            <DialogFooter className="sm:justify-between">
              <span className="text-xs text-muted-foreground">
                失败重试复用同一幂等键，不会重复创建素材。
              </span>
              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setModal(null)}
                >
                  {uploadBusy ? "后台继续上传" : "关闭"}
                </Button>
                <Button
                  type="button"
                  onClick={handleUploadStart}
                  disabled={
                    uploadBusy ||
                    !uploadQueue.some(
                      (item) =>
                        item.status === "pending" || item.status === "failed",
                    )
                  }
                >
                  {uploadBusy
                    ? "上传中…"
                    : uploadQueue.some((item) => item.status === "failed")
                      ? "重试失败项"
                      : `开始上传 (${uploadQueue.length})`}
                </Button>
              </div>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Replace Asset Version Modal */}
      {modal === "replace" && selectedAsset && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && replaceProgress === null) setModal(null);
          }}
        >
          <DialogContent
            layout="panel"
            size="md"
            showCloseButton={replaceProgress === null}
            aria-label="替换素材生成新版本"
            onEscapeKeyDown={(event) => {
              if (replaceProgress !== null) event.preventDefault();
            }}
          >
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ConsoleIcon
                  name="published_with_changes"
                  size={18}
                  className="text-primary"
                />
                <span>替换素材 · 生成 v{currentVersionNumber + 1} 版本</span>
              </DialogTitle>
            </DialogHeader>
            <form
              onSubmit={handleReplaceSubmit}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <DialogBody>
                <div className="p-3 bg-warning-surface border border-warning-border rounded-lg text-warning-surface-foreground text-xs space-y-1">
                  <div className="font-semibold flex items-center gap-1">
                    <ConsoleIcon name="lock" size={16} />
                    版本不可变性规则
                  </div>
                  <p className="leading-relaxed">
                    当前素材为 v{currentVersionNumber}。替换将追加 新版本 v
                    {currentVersionNumber + 1}
                    。既有文档和已发布站点引用的历史版本保持不变。
                  </p>
                  <p className="leading-relaxed">
                    {replaceAllowedMediaTypes[0] === "application/pdf"
                      ? "当前是 PDF 附件，替换文件必须仍是 PDF。"
                      : replaceAllowedMediaTypes === ADMIN_IMAGE_TYPES
                        ? "当前是图片，替换文件必须仍是图片类型；改用途请新建素材。"
                        : "当前是既有其他类型；管理端只接受 PNG、JPEG、WebP、SVG 与 PDF。"}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="asset-replace-file">替换文件 *</Label>
                  <input
                    id="asset-replace-file"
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
                    className="w-full text-[13px] border border-border rounded-lg p-1.5 bg-surface"
                  />
                  <span className="text-xs text-muted-foreground block">
                    新版本使用所选文件的精确字节；服务端会核对内容与声明类型。
                  </span>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="asset-replace-name">替换文件名</Label>
                  <Input
                    id="asset-replace-name"
                    type="text"
                    readOnly
                    value={selectedAsset.name}
                    className="font-mono"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="asset-replace-media-type">媒体类型</Label>
                  <SelectControl
                    id="asset-replace-media-type"
                    aria-label="替换媒体类型"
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
                    <Progress
                      value={Math.round(replaceProgress * 100)}
                      aria-label="替换上传进度"
                    />
                    <span className="text-xs text-muted-foreground">
                      上传中 {Math.round(replaceProgress * 100)}%
                    </span>
                  </div>
                )}
                {replaceError && (
                  <p
                    role="alert"
                    className="p-2.5 rounded-lg border border-destructive-border bg-destructive-surface text-[13px] text-destructive-surface-foreground"
                  >
                    {replaceError}
                  </p>
                )}
              </DialogBody>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setModal(null)}
                  disabled={replaceProgress !== null}
                >
                  取消
                </Button>
                <Button type="submit" disabled={replaceProgress !== null}>
                  {replaceProgress !== null
                    ? "上传中…"
                    : `生成 v${currentVersionNumber + 1}`}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}

      {/* Edit Default AltText Modal */}
      {modal === "edit_alt" && selectedAsset && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setModal(null);
          }}
        >
          <DialogContent layout="panel" size="md" aria-label="编辑默认替代文本">
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ConsoleIcon name="edit" size={18} className="text-primary" />
                <span>编辑素材默认元数据</span>
              </DialogTitle>
            </DialogHeader>
            <form
              onSubmit={handleEditAltSubmit}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <DialogBody>
                <div className="space-y-1.5">
                  <Label htmlFor="asset-edit-name">素材名称</Label>
                  <Input
                    id="asset-edit-name"
                    name="name"
                    type="text"
                    required
                    defaultValue={selectedAsset.name}
                    className="font-mono"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="asset-edit-default-alt">
                    默认 AltText (替代文本)
                  </Label>
                  <textarea
                    id="asset-edit-default-alt"
                    name="defaultAltText"
                    rows={3}
                    defaultValue={selectedAsset.defaultAltText}
                    className="flex min-h-20 w-full rounded-lg border border-input bg-surface px-3 py-2 text-[13px] text-foreground shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/20"
                  />
                  <span className="text-xs text-muted-foreground block">
                    注意：修改素材库默认 AltText
                    不会重写已在文档节点中自定义覆写的 AltText。
                  </span>
                </div>
              </DialogBody>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setModal(null)}
                >
                  取消
                </Button>
                <Button type="submit">保存更新</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}

      {/* Version History Modal */}
      {modal === "versions" && selectedAsset && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setModal(null);
          }}
        >
          <DialogContent layout="panel" size="lg" aria-label="版本历史">
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ConsoleIcon
                  name="history"
                  size={18}
                  className="text-primary"
                />
                <span className="truncate">
                  不可变版本历史 · {selectedAsset.name}
                </span>
              </DialogTitle>
            </DialogHeader>
            <DialogBody className="space-y-3">
              {versionHistory.length === 0 ? (
                <div className="p-3 text-center text-[13px] text-muted-foreground">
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
                          ? "border-primary/40 bg-accent/60"
                          : "border-border bg-secondary/40"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-foreground text-[13px]">
                          版本 #{ver.version}{" "}
                          {ver.version === currentVersionNumber && (
                            <span className="text-[11px] bg-accent text-accent-foreground font-semibold px-1.5 py-0.5 rounded ml-1">
                              当前最新
                            </span>
                          )}
                          {ver.version === selectedVersion &&
                            ver.version !== currentVersionNumber && (
                              <span className="text-[11px] bg-warning-surface text-warning-surface-foreground font-semibold px-1.5 py-0.5 rounded ml-1">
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
                          className="text-primary hover:underline text-xs font-medium"
                        >
                          {/* 可访问名来自内容本身（WCAG 2.5.3 label-in-name）；
                              正在查看的状态由行内徽标表达。 */}
                          查看版本 {ver.version}
                        </button>
                      </div>
                      <div className="text-xs text-muted-foreground font-mono">
                        {ver.mediaType} · {formatByteSize(ver.byteSize)}
                      </div>
                      <CopyableId
                        value={ver.sha256}
                        label={`版本 ${ver.version} SHA-256`}
                        prefix="sha256:"
                        className="mt-0.5"
                      />
                    </div>
                  ))
              )}
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setModal(null)}
              >
                关闭
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Move selected Assets (current page only) */}
      {modal === "move" && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) closeMoveDialog();
          }}
        >
          <DialogContent
            layout="panel"
            size="md"
            showCloseButton={!moveBusy}
            aria-label="移动素材到文件夹"
            onEscapeKeyDown={(event) => {
              if (moveBusy) event.preventDefault();
            }}
          >
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ConsoleIcon
                  name="drive_file_move"
                  size={18}
                  className="text-primary"
                />
                <span>移动已选 {selectedIds.size} 项素材</span>
              </DialogTitle>
            </DialogHeader>
            <DialogBody>
              <div className="space-y-1.5">
                <Label htmlFor="asset-move-target">目标文件夹 *</Label>
                <SelectControl
                  id="asset-move-target"
                  aria-label="移动目标文件夹"
                  value={validMoveTarget ? (moveTarget ?? "") : "__choose__"}
                  onChange={setMoveTarget}
                  disabled={moveBusy || loading}
                  options={[
                    {
                      value: "__choose__",
                      label: "请选择目标",
                      disabled: true,
                    },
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
                  className="p-2.5 rounded-lg border border-warning-border bg-warning-surface text-[13px] text-warning-surface-foreground"
                  role="alert"
                >
                  {moveSelectionChanged && !loading
                    ? "部分所选素材已不在当前页。请关闭对话框并重新选择素材。"
                    : moveError}
                </p>
              )}
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={closeMoveDialog}
                disabled={moveBusy}
              >
                取消
              </Button>
              <Button
                type="button"
                onClick={() => void handleMoveSubmit()}
                disabled={!canSubmitMove}
              >
                {moveBusy ? "移动中…" : moveError ? "重试移动" : "确认移动"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Create / rename / delete one flat folder */}
      {folderDialog && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) closeFolderDialog();
          }}
        >
          <DialogContent
            layout="panel"
            size="md"
            showCloseButton={!folderBusy}
            aria-label={
              folderDialog.kind === "create"
                ? "新建文件夹"
                : folderDialog.kind === "rename"
                  ? "重命名文件夹"
                  : "删除文件夹"
            }
            onEscapeKeyDown={(event) => {
              if (folderBusy) event.preventDefault();
            }}
          >
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ConsoleIcon
                  name={folderDialog.kind === "delete" ? "delete" : "folder"}
                  size={18}
                  className="text-primary"
                />
                <span>
                  {folderDialog.kind === "create"
                    ? "新建文件夹"
                    : folderDialog.kind === "rename"
                      ? `重命名「${folderDialog.folder.name}」`
                      : `删除「${folderDialog.folder.name}」`}
                </span>
              </DialogTitle>
            </DialogHeader>
            <form
              onSubmit={handleFolderSubmit}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <DialogBody>
                {folderDialog.kind === "delete" ? (
                  <p className="p-3 rounded-lg border border-warning-border bg-warning-surface text-[13px] text-warning-surface-foreground leading-relaxed">
                    只删除空文件夹，不会删除或移动其中的素材。若文件夹里仍有素材，服务端会拒绝并提示先移动。
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    <Label htmlFor="asset-folder-name-input">
                      文件夹名称 *
                    </Label>
                    <Input
                      id="asset-folder-name-input"
                      type="text"
                      required
                      readOnly={folderBusy}
                      value={folderNameInput}
                      onChange={(event) =>
                        setFolderNameInput(event.target.value)
                      }
                      aria-label="文件夹名称"
                      maxLength={120}
                    />
                    <span className="text-xs text-muted-foreground block">
                      项目内名称唯一（忽略大小写与首尾空白）；一级平铺，不创建子目录。
                    </span>
                  </div>
                )}
                {folderFormError && (
                  <p
                    className="p-2.5 rounded-lg border border-destructive-border bg-destructive-surface text-[13px] text-destructive-surface-foreground"
                    role="alert"
                  >
                    {folderFormError}
                  </p>
                )}
              </DialogBody>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={closeFolderDialog}
                  disabled={folderBusy}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  variant={
                    folderDialog.kind === "delete" ? "destructive" : "default"
                  }
                  disabled={folderBusy || !canOrganize}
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
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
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
