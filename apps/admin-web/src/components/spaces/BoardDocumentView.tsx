import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  DrawingBoardDesignerElement,
  ViewSchemaInput,
} from "@drawing-board/designer";
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  ConsoleIcon,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Label,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Textarea,
  useConsoleTheme,
} from "@docfabric/ui";
import { AsyncState, StatusBadge } from "../patterns/index.ts";
import type { EditorDirtyBridge } from "../editor/DocumentEditor.tsx";
import {
  computePngExportScale,
  parseSvgDimensions,
} from "../editor/drawingModalModel.ts";
import {
  BoardServiceError,
  defaultBoardDocumentService,
  type BoardDocumentService,
  type BoardDraftDetail,
  type BoardEditorialDetail,
  type BoardVersionItem,
} from "../../services/boardDocumentService.ts";
import {
  httpTransferService,
  triggerBrowserDownload as triggerTransferDownload,
} from "../../services/transferService.ts";
import type { EditorialState, SpaceItem } from "../../types.ts";
import { applyDrawingBoardConsoleTheme } from "../common/embedTheme.ts";
import {
  BOARD_AUTO_SAVE_DEBOUNCE_MS,
  BOARD_DECISION_LABEL,
  BOARD_EDITORIAL_META,
  BOARD_MAX_MODEL_BYTES,
  BOARD_MAX_NOTE_LENGTH,
  BOARD_STANDALONE_CHROME_CSS,
  BOARD_ZOOM_STEP,
  boardSaveStatusLabel,
  buildStandaloneBoardDesignerConfig,
  clampBoardZoom,
  encodeBytesToBase64,
  safeBoardExportFilename,
  shouldLoadBoardDesigner,
  type BoardSaveStatus,
} from "./boardDocumentModel.ts";

type DesignerModule = typeof import("@drawing-board/designer");

export interface BoardDocumentViewProps {
  documentId: string;
  space: SpaceItem;
  canEdit: boolean;
  canReview?: boolean;
  projectArchived?: boolean;
  initialReviewMode?: boolean;
  dirtyBridgeRef?: React.RefObject<EditorDirtyBridge | null>;
  leftToolbarSlot?: React.ReactNode;
  service?: BoardDocumentService;
  onMetadataUpdated?: () => void;
  onOpenMoveModal?: () => void;
  onDuplicateBoard?: () => void;
  onDeleteBoard?: () => void;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const BoardDocumentView: React.FC<BoardDocumentViewProps> = ({
  documentId,
  space,
  canEdit,
  canReview = false,
  projectArchived = false,
  initialReviewMode = false,
  dirtyBridgeRef,
  leftToolbarSlot,
  service = defaultBoardDocumentService,
  onMetadataUpdated,
  onOpenMoveModal,
  onDuplicateBoard,
  onDeleteBoard,
}) => {
  const { resolvedTheme } = useConsoleTheme();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [draft, setDraft] = useState<BoardDraftDetail | null>(null);
  const [draftEtag, setDraftEtag] = useState("");
  const [editorial, setEditorial] = useState<BoardEditorialDetail | null>(null);
  const [editorialEtag, setEditorialEtag] = useState("");
  const [versions, setVersions] = useState<BoardVersionItem[]>([]);
  const [reviewMode, setReviewMode] = useState(initialReviewMode);
  const [svgBust, setSvgBust] = useState(() => String(Date.now()));

  // Designer runtime (loaded lazily ONLY when editable, unarchived, non-review).
  const [designerReady, setDesignerReady] = useState(false);
  const [designerError, setDesignerError] = useState("");
  const [saveStatus, setSaveStatus] = useState<BoardSaveStatus>("idle");
  const [saveError, setSaveError] = useState("");
  const [conflictOpen, setConflictOpen] = useState(false);
  const [designerMountSeq, setDesignerMountSeq] = useState(0);

  // Readonly SVG viewer zoom/pan/fullscreen state.
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const panDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  // Dialog & Drawer state.
  const [metaDialogOpen, setMetaDialogOpen] = useState(false);
  const [metaTitle, setMetaTitle] = useState("");
  const [metaDesc, setMetaDesc] = useState("");
  const [metaSaving, setMetaSaving] = useState(false);
  const [metaError, setMetaError] = useState("");

  const [snapshotDialogOpen, setSnapshotDialogOpen] = useState(false);
  const [snapshotNote, setSnapshotNote] = useState("");
  const [snapshotSaving, setSnapshotSaving] = useState(false);
  const [snapshotError, setSnapshotError] = useState("");

  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState("");

  const [submitDialogOpen, setSubmitDialogOpen] = useState(false);
  const [submitBusy, setSubmitBusy] = useState(false);
  const [submitError, setSubmitError] = useState("");

  const [returnDialogOpen, setReturnDialogOpen] = useState(false);
  const [returnReason, setReturnReason] = useState("");
  const [reviewActionBusy, setReviewActionBusy] = useState(false);
  const [reviewActionError, setReviewActionError] = useState("");

  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState("");

  const hostRef = useRef<HTMLDivElement>(null);
  const designerElRef = useRef<DrawingBoardDesignerElement | null>(null);
  const designerModRef = useRef<DesignerModule | null>(null);
  const latestModelRef = useRef<ViewSchemaInput | null>(null);
  const lastSavedModelJsonRef = useRef<string>("");
  const draftEtagRef = useRef<string>("");
  const autoSaveTimerRef = useRef<number | null>(null);
  const savingRef = useRef(false);
  const savingPromiseRef = useRef<Promise<boolean> | null>(null);
  const pendingResaveRef = useRef(false);
  const dirtyRef = useRef(false);
  const conflictRef = useRef(false);
  const draftRef = useRef<BoardDraftDetail | null>(null);
  const saveErrorRef = useRef("");
  const canEditRef = useRef(canEdit);
  const isArchivedRef = useRef(false);
  const documentIdRef = useRef(documentId);
  const serviceRef = useRef(service);
  const mountedRef = useRef(true);

  draftEtagRef.current = draftEtag;
  draftRef.current = draft;
  conflictRef.current = saveStatus === "conflict";
  saveErrorRef.current = saveError;
  canEditRef.current = canEdit;
  documentIdRef.current = documentId;
  serviceRef.current = service;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? "" : curr));
    }, 3200);
  }, []);

  const isArchived =
    projectArchived ||
    space.lifecycle === "archived" ||
    draft?.spaceLifecycle === "archived" ||
    draft?.editorialState === "archived";
  isArchivedRef.current = isArchived;

  const effectiveEditorialState: EditorialState =
    editorial?.editorialState ?? draft?.editorialState ?? "draft";

  const canEnterDesigner = shouldLoadBoardDesigner({
    canEdit,
    isArchived,
    reviewMode,
  });

  const loadBoardData = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError("");
      try {
        const [draftRes, edRes, verList] = await Promise.all([
          service.getBoardDraft(documentId, signal),
          service.getBoardEditorial(documentId, signal),
          service.listBoardVersions(documentId, signal),
        ]);
        if (signal?.aborted) return;
        setDraft(draftRes.value);
        setDraftEtag(draftRes.etag);
        draftEtagRef.current = draftRes.etag;
        setEditorial(edRes.value);
        setEditorialEtag(edRes.etag);
        setVersions(verList.items);
        lastSavedModelJsonRef.current = draftRes.value.schemaJson;
        setSvgBust(draftRes.value.svgSha256.slice(0, 12));
      } catch (err) {
        if (signal?.aborted) return;
        setLoadError(err instanceof Error ? err.message : "无法读取画板内容");
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [documentId, service],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadBoardData(controller.signal);
    return () => controller.abort();
  }, [loadBoardData]);

  const renderSvgForDraft = useCallback(
    async (
      schema: Parameters<
        (typeof import("@drawing-board/designer/svg"))["viewSchemaToSvg"]
      >[0],
    ) => {
      const el = designerElRef.current;
      if (el && el.isConnected) {
        try {
          return await el.toSvg({ preserveDimensions: true });
        } catch {
          // Fall through to pure SVG serializer when the custom element is tearing down.
        }
      }
      const svgMod = await import("@drawing-board/designer/svg");
      return svgMod.viewSchemaToSvg(schema);
    },
    [],
  );

  const flushDraftSave = useCallback(
    async (overrideEtag?: string): Promise<boolean> => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      const mod = designerModRef.current;
      const currentDraft = draftRef.current;
      if (
        !mod ||
        !currentDraft ||
        isArchivedRef.current ||
        !canEditRef.current
      ) {
        return true;
      }
      if (savingRef.current) {
        pendingResaveRef.current = true;
        if (savingPromiseRef.current) {
          return savingPromiseRef.current;
        }
        return true;
      }
      if (!overrideEtag && conflictRef.current) return false;

      const rawModel =
        latestModelRef.current ??
        designerElRef.current?.viewSchema ??
        mod.createEmptyViewSchema();
      const prepared = mod.prepareViewSchema(rawModel);
      if (!prepared.ok) {
        if (mountedRef.current) {
          setSaveStatus("error");
          setSaveError(prepared.error.message || "画板图形数据校验失败");
        }
        return false;
      }
      const nextJson = JSON.stringify(prepared.schema);
      if (!overrideEtag && nextJson === lastSavedModelJsonRef.current) {
        dirtyRef.current = false;
        if (mountedRef.current) setSaveStatus("saved");
        return true;
      }
      if (new Blob([nextJson]).size > BOARD_MAX_MODEL_BYTES) {
        if (mountedRef.current) {
          setSaveStatus("error");
          setSaveError("画板内容超过 4 MiB 上限，请精简后再保存");
        }
        return false;
      }

      const run = (async (): Promise<boolean> => {
        savingRef.current = true;
        if (mountedRef.current) {
          setSaveStatus("saving");
          setSaveError("");
        }
        let ok = false;
        try {
          const svgContent = await renderSvgForDraft(prepared.schema);
          const { widthPx, heightPx } = parseSvgDimensions(svgContent);
          const res = await serviceRef.current.saveBoardDraft(
            documentIdRef.current,
            overrideEtag ?? draftEtagRef.current,
            {
              schemaJson: nextJson,
              svgContent,
              widthPx,
              heightPx,
            },
          );
          lastSavedModelJsonRef.current = nextJson;
          draftRef.current = res.value;
          draftEtagRef.current = res.etag;
          // Keep dirty=true only if newer edits arrived while this request was in flight.
          if (!pendingResaveRef.current) {
            dirtyRef.current = false;
          }
          if (mountedRef.current) {
            setDraft(res.value);
            setDraftEtag(res.etag);
            setSvgBust(res.value.svgSha256.slice(0, 12));
            setSaveStatus(pendingResaveRef.current ? "dirty" : "saved");
            setConflictOpen(false);
          }
          ok = true;
          // Note: draft saves intentionally do NOT bump formal versions or trigger review.
        } catch (err) {
          if (err instanceof BoardServiceError && err.status === 412) {
            conflictRef.current = true;
            if (mountedRef.current) {
              setSaveStatus("conflict");
              setSaveError(err.message);
              setConflictOpen(true);
            }
          } else if (mountedRef.current) {
            setSaveStatus("error");
            setSaveError(
              err instanceof Error ? err.message : "草稿自动保存失败",
            );
          }
          ok = false;
        } finally {
          savingRef.current = false;
          savingPromiseRef.current = null;
        }

        if (pendingResaveRef.current && !conflictRef.current) {
          pendingResaveRef.current = false;
          return flushDraftSave();
        }
        return ok;
      })();

      savingPromiseRef.current = run;
      return run;
    },
    [renderSvgForDraft],
  );

  const flushDraftSaveRef = useRef(flushDraftSave);
  flushDraftSaveRef.current = flushDraftSave;

  const scheduleAutoSave = useCallback(() => {
    dirtyRef.current = true;
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
    }
    setSaveStatus((curr) => (curr === "conflict" ? curr : "dirty"));
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      void flushDraftSaveRef.current();
    }, BOARD_AUTO_SAVE_DEBOUNCE_MS);
  }, []);

  // Register with WorkspaceTransitionGuard so switching documents/boards/tabs
  // silently flushes pending edits before unmounting the canvas.
  useEffect(() => {
    if (!dirtyBridgeRef) return;
    const bridge: EditorDirtyBridge = {
      isDirty: () =>
        !isArchivedRef.current &&
        canEditRef.current &&
        (dirtyRef.current ||
          autoSaveTimerRef.current !== null ||
          savingRef.current),
      canSilentSave: () =>
        !conflictRef.current && !isArchivedRef.current && canEditRef.current,
      silentSaveNow: () => flushDraftSaveRef.current(),
      saveNow: () => flushDraftSaveRef.current(),
      discardNow: () => {
        if (autoSaveTimerRef.current !== null) {
          window.clearTimeout(autoSaveTimerRef.current);
          autoSaveTimerRef.current = null;
        }
        dirtyRef.current = false;
        pendingResaveRef.current = false;
        conflictRef.current = false;
        setSaveStatus("idle");
        setSaveError("");
      },
      getBlockReason: () =>
        conflictRef.current
          ? "检测到其他协作者已更新此画板草稿，请先处理冲突后再切换。"
          : saveErrorRef.current ||
            "画板草稿自动保存失败，请先重试保存或放弃未保存更改。",
    };
    dirtyBridgeRef.current = bridge;
    return () => {
      if (dirtyBridgeRef.current === bridge) {
        dirtyBridgeRef.current = null;
      }
    };
  }, [dirtyBridgeRef]);

  // Warn before browser tab close/reload if unsaved changes remain.
  useEffect(() => {
    if (!canEnterDesigner) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (
        dirtyRef.current ||
        autoSaveTimerRef.current !== null ||
        savingRef.current
      ) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [canEnterDesigner]);

  // Best-effort flush on unmount (e.g. route change bypassing dirtyBridge).
  useEffect(() => {
    return () => {
      const hasPending = dirtyRef.current || autoSaveTimerRef.current !== null;
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      if (
        hasPending &&
        !conflictRef.current &&
        canEditRef.current &&
        !isArchivedRef.current
      ) {
        void flushDraftSaveRef.current();
      }
    };
  }, []);

  // Lazy-load @drawing-board/designer STRICTLY when editable, unarchived and not in review compare mode.
  useEffect(() => {
    if (!canEnterDesigner || loading || !draft) {
      setDesignerReady(false);
      return;
    }
    let active = true;
    setDesignerError("");
    setDesignerReady(false);

    const mount = async () => {
      try {
        const mod = await import("@drawing-board/designer");
        if (!active) return;
        mod.defineDrawingBoardDesigner();
        designerModRef.current = mod;

        const container = hostRef.current;
        if (!container) return;
        container.textContent = "";

        const el = document.createElement(
          "drawing-board-designer",
        ) as DrawingBoardDesignerElement;
        el.style.display = "block";
        el.style.width = "100%";
        el.style.height = "100%";
        el.config = buildStandaloneBoardDesignerConfig({
          mode: resolvedTheme.appearance,
          accentColor: resolvedTheme.swatches.accent,
        });
        applyDrawingBoardConsoleTheme(el, resolvedTheme);
        el.modelElements = [];

        let initialModel: ViewSchemaInput = mod.createEmptyViewSchema();
        try {
          const parsed = JSON.parse(draft.schemaJson) as unknown;
          if (
            parsed &&
            typeof parsed === "object" &&
            "settings" in parsed &&
            parsed.settings &&
            typeof parsed.settings === "object"
          ) {
            initialModel = parsed as ViewSchemaInput;
          }
        } catch {
          initialModel = mod.createEmptyViewSchema();
        }
        el.viewSchema = initialModel;
        const preparedInitial = mod.prepareViewSchema(initialModel);
        latestModelRef.current = preparedInitial.ok
          ? preparedInitial.schema
          : initialModel;
        lastSavedModelJsonRef.current = preparedInitial.ok
          ? JSON.stringify(preparedInitial.schema)
          : draft.schemaJson;
        dirtyRef.current = false;

        // @drawing-board/designer dispatches `schema-change` with detail `{ schema, reason }`;
        // `el.viewSchema` only holds the host-assigned initial input.
        const onSchemaChange = (event: Event) => {
          const detail = (
            event as CustomEvent<{
              schema?: ViewSchemaInput;
              reason?: string;
            }>
          ).detail;
          if (detail?.schema) {
            latestModelRef.current = detail.schema;
          }
          if (
            detail?.reason !== "revert" &&
            detail?.reason !== "schema-migration"
          ) {
            scheduleAutoSave();
          }
        };

        const onDirtyChange = (event: Event) => {
          const detail = (event as CustomEvent<{ hasUnsavedChanges?: boolean }>)
            .detail;
          if (detail?.hasUnsavedChanges === true) {
            dirtyRef.current = true;
            setSaveStatus((curr) =>
              curr === "conflict" || curr === "saving" ? curr : "dirty",
            );
          }
        };

        el.addEventListener("schema-change", onSchemaChange);
        el.addEventListener("dirty-change", onDirtyChange);
        container.appendChild(el);
        designerElRef.current = el;

        const shadowRoot = el.shadowRoot;
        if (
          shadowRoot &&
          !shadowRoot.querySelector('style[data-docfabric-standalone="true"]')
        ) {
          const styleEl = document.createElement("style");
          styleEl.dataset.docfabricStandalone = "true";
          styleEl.textContent = BOARD_STANDALONE_CHROME_CSS;
          shadowRoot.appendChild(styleEl);
        }

        if (active) {
          setDesignerReady(true);
        }

        return () => {
          el.removeEventListener("schema-change", onSchemaChange);
          el.removeEventListener("dirty-change", onDirtyChange);
        };
      } catch (err) {
        if (!active) return;
        setDesignerError(
          err instanceof Error ? err.message : "画板设计器加载失败",
        );
      }
    };

    let cleanupEvents: (() => void) | undefined;
    void mount().then((fn) => {
      cleanupEvents = fn;
    });

    return () => {
      active = false;
      cleanupEvents?.();
      designerElRef.current = null;
    };
    // Mount when document/mode/explicit reload changes; exclude draft.schemaJson so autosave never remounts canvas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEnterDesigner, documentId, loading, designerMountSeq]);

  // Keep designer theme synced without remounting.
  useEffect(() => {
    const el = designerElRef.current;
    if (!el || !designerReady) return;
    applyDrawingBoardConsoleTheme(el, resolvedTheme);
  }, [resolvedTheme, designerReady]);

  // Cmd/Ctrl+S saves mutable draft directly.
  useEffect(() => {
    if (!canEnterDesigner) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (autoSaveTimerRef.current !== null) {
          window.clearTimeout(autoSaveTimerRef.current);
          autoSaveTimerRef.current = null;
        }
        void flushDraftSave();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [canEnterDesigner, flushDraftSave]);

  const handleReloadLatest = async () => {
    setConflictOpen(false);
    setSaveStatus("idle");
    setSaveError("");
    await loadBoardData();
    setDesignerMountSeq((v) => v + 1);
  };

  const handleOverwriteWithLocal = async () => {
    try {
      const latest = await service.getBoardDraft(documentId);
      setDraftEtag(latest.etag);
      draftEtagRef.current = latest.etag;
      await flushDraftSave(latest.etag);
      showToast("已用当前画布覆盖最新草稿");
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "覆盖保存失败");
    }
  };

  const openMetaEditor = () => {
    if (!draft) return;
    setMetaTitle(draft.title);
    setMetaDesc(draft.description);
    setMetaError("");
    setMetaDialogOpen(true);
  };

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const trimmedTitle = metaTitle.trim();
    if (!trimmedTitle) {
      setMetaError("画板标题不能为空");
      return;
    }
    setMetaSaving(true);
    setMetaError("");
    try {
      const res = await service.saveBoardDraft(
        documentId,
        draftEtagRef.current,
        {
          title: trimmedTitle,
          description: metaDesc.trim(),
        },
      );
      setDraft(res.value);
      setDraftEtag(res.etag);
      draftEtagRef.current = res.etag;
      setMetaDialogOpen(false);
      onMetadataUpdated?.();
      showToast("画板标题与简介已更新");
    } catch (err) {
      setMetaError(err instanceof Error ? err.message : "保存信息失败");
    } finally {
      setMetaSaving(false);
    }
  };

  const handleSaveSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setSnapshotSaving(true);
    setSnapshotError("");
    try {
      const mod = designerModRef.current;
      const el = designerElRef.current;
      let payload: {
        note?: string;
        schemaJson?: string;
        svgContent?: string;
        pngBase64?: string;
        widthPx?: number;
        heightPx?: number;
      } = {};
      if (snapshotNote.trim()) {
        payload.note = snapshotNote.trim();
      }
      if (mod && el) {
        const raw =
          latestModelRef.current ??
          el.viewSchema ??
          mod.createEmptyViewSchema();
        const prepared = mod.prepareViewSchema(raw);
        if (!prepared.ok) {
          setSnapshotError(prepared.error.message || "画板图形数据校验失败");
          setSnapshotSaving(false);
          return;
        }
        const schemaJson = JSON.stringify(prepared.schema);
        const svgContent = await el.toSvg({ preserveDimensions: true });
        const { widthPx, heightPx } = parseSvgDimensions(svgContent);
        let pngBase64: string | undefined;
        try {
          const scale = computePngExportScale(widthPx, heightPx);
          const pngBlob = await mod.svgToPngBlob(svgContent, {
            scale,
            backgroundColor: "#ffffff",
          });
          if (pngBlob && pngBlob.size > 0) {
            pngBase64 = encodeBytesToBase64(
              new Uint8Array(await pngBlob.arrayBuffer()),
            );
          }
        } catch {
          // Optional raster fallback; snapshot continues cleanly with SVG + model.
        }
        payload = {
          ...payload,
          schemaJson,
          svgContent,
          widthPx,
          heightPx,
          ...(pngBase64 ? { pngBase64 } : {}),
        };
      }
      const created = await service.createBoardVersion(documentId, payload);
      if (payload.schemaJson) {
        lastSavedModelJsonRef.current = payload.schemaJson;
        setSaveStatus("saved");
      }
      setSnapshotDialogOpen(false);
      setSnapshotNote("");
      await loadBoardData();
      onMetadataUpdated?.();
      showToast(`已保存版本快照 v${created.value.version}`);
    } catch (err) {
      setSnapshotError(err instanceof Error ? err.message : "保存版本快照失败");
    } finally {
      setSnapshotSaving(false);
    }
  };

  const handleRestoreVersion = async (version: number) => {
    setHistoryBusy(true);
    setHistoryError("");
    try {
      const restored = await service.restoreBoardVersion(documentId, version);
      await loadBoardData();
      setDesignerMountSeq((v) => v + 1);
      onMetadataUpdated?.();
      showToast(`已从 v${version} 恢复为新版本 v${restored.value.version}`);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : "恢复历史快照失败");
    } finally {
      setHistoryBusy(false);
    }
  };

  const handleExportCurrent = async (format: "svg" | "png") => {
    if (!draft) return;
    try {
      if (draft.currentVersion && draft.currentVersion > 0) {
        const blob = await service.fetchVersionBlob(
          documentId,
          draft.currentVersion,
          format,
        );
        triggerBlobDownload(
          blob,
          safeBoardExportFilename(draft.title, draft.currentVersion, format),
        );
        return;
      }
      const svgRes = await fetch(service.draftSvgUrl(documentId, svgBust), {
        credentials: "include",
      });
      if (!svgRes.ok) throw new Error("导出失败");
      const svgText = await svgRes.text();
      if (format === "svg") {
        triggerBlobDownload(
          new Blob([svgText], { type: "image/svg+xml" }),
          safeBoardExportFilename(draft.title, null, "svg"),
        );
        return;
      }
      // Rasterize SVG via Image + Canvas without loading @drawing-board/designer JS.
      const img = new Image();
      const svgBlobUrl = URL.createObjectURL(
        new Blob([svgText], { type: "image/svg+xml" }),
      );
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("无法将矢量图转为 PNG"));
        img.src = svgBlobUrl;
      });
      const { widthPx, heightPx } = parseSvgDimensions(svgText);
      const scale = computePngExportScale(widthPx, heightPx);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(widthPx * scale));
      canvas.height = Math.max(1, Math.round(heightPx * scale));
      const ctx2d = canvas.getContext("2d");
      if (ctx2d) {
        ctx2d.fillStyle = "#ffffff";
        ctx2d.fillRect(0, 0, canvas.width, canvas.height);
        ctx2d.drawImage(img, 0, 0, canvas.width, canvas.height);
      }
      URL.revokeObjectURL(svgBlobUrl);
      const pngBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), "image/png"),
      );
      if (!pngBlob) throw new Error("生成 PNG 图片失败");
      triggerBlobDownload(
        pngBlob,
        safeBoardExportFilename(draft.title, null, "png"),
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "导出失败，请稍后重试");
    }
  };

  const handleExportVersion = async (
    version: number,
    format: "svg" | "png",
  ) => {
    if (!draft) return;
    try {
      const blob = await service.fetchVersionBlob(documentId, version, format);
      triggerBlobDownload(
        blob,
        safeBoardExportFilename(draft.title, version, format),
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "该版本暂无此格式导出文件",
      );
    }
  };

  const handleExportNative = async (source: "working_copy" | "approved") => {
    try {
      const result = await httpTransferService.exportDocumentSync(documentId, {
        format: "native_package",
        locale: null,
        locales: null,
        source,
        revision: null,
      });
      triggerTransferDownload(result.blob, result.filename);
      showToast(`已导出 DocFabric 原生包：${result.filename}`);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "导出原生包失败，请稍后重试",
      );
    }
  };

  const handleEditorialAction = async (
    action: "submit" | "approve" | "return" | "archive",
    opts?: { reason?: string; version?: number },
  ) => {
    if (!editorialEtag) return;
    if (action === "submit") {
      setSubmitBusy(true);
      setSubmitError("");
    } else {
      setReviewActionBusy(true);
      setReviewActionError("");
    }
    try {
      const res = await service.actOnBoardEditorial(documentId, editorialEtag, {
        action,
        ...(opts?.version ? { version: opts.version } : {}),
        ...(opts?.reason ? { reason: opts.reason } : {}),
      });
      setEditorial(res.value);
      setEditorialEtag(res.etag);
      await loadBoardData();
      onMetadataUpdated?.();
      if (action === "submit") {
        setSubmitDialogOpen(false);
        showToast("已提交审阅，等待审核人处理");
      } else if (action === "approve") {
        showToast(`已批准版本 v${res.value.approvedVersion}`);
      } else if (action === "return") {
        setReturnDialogOpen(false);
        setReturnReason("");
        showToast("已退回修改");
      } else if (action === "archive") {
        setArchiveConfirmOpen(false);
        showToast("画板已归档并冻结写入");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "审校操作失败";
      if (action === "submit") setSubmitError(msg);
      else setReviewActionError(msg);
    } finally {
      setSubmitBusy(false);
      setReviewActionBusy(false);
    }
  };

  const draftSvgSrc = useMemo(
    () => service.draftSvgUrl(documentId, svgBust),
    [documentId, service, svgBust],
  );

  const editorialMeta =
    BOARD_EDITORIAL_META[effectiveEditorialState] ?? BOARD_EDITORIAL_META.draft;

  const isReviewSurface =
    reviewMode || (effectiveEditorialState === "in_review" && canReview);

  const latestVersion = draft?.currentVersion ?? null;
  const approvedVersion =
    editorial?.approvedVersion ?? draft?.approvedVersion ?? null;
  const reviewVersion =
    editorial?.reviewVersion ?? draft?.reviewVersion ?? null;

  const handlePanStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    panDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: pan.x,
      originY: pan.y,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePanMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    setPan({
      x: drag.originX + (e.clientX - drag.startX),
      y: drag.originY + (e.clientY - drag.startY),
    });
  };

  const handlePanEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panDragRef.current?.pointerId === e.pointerId) {
      panDragRef.current = null;
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  if (loading && !draft) {
    return (
      <div className="flex h-full flex-col">
        {leftToolbarSlot && (
          <div className="editor-actionbar">{leftToolbarSlot}</div>
        )}
        <AsyncState
          state="loading"
          variant="page"
          loadingLabel="正在加载独立画板…"
        />
      </div>
    );
  }

  if (loadError || !draft) {
    return (
      <div className="flex h-full flex-col">
        {leftToolbarSlot && (
          <div className="editor-actionbar">{leftToolbarSlot}</div>
        )}
        <div className="flex flex-1 items-center justify-center p-6">
          <Card className="max-w-md space-y-3 p-6 text-center">
            <ConsoleIcon
              name="error"
              size={28}
              className="mx-auto text-destructive"
            />
            <p className="text-sm text-foreground">
              {loadError || "画板不存在或无法访问"}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void loadBoardData()}
            >
              重新加载
            </Button>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      data-testid="board-document-view"
      data-board-mode={
        isReviewSurface ? "review" : canEnterDesigner ? "edit" : "readonly"
      }
    >
      {/* 顶部操作栏（对齐 kdoc editor-actionbar） */}
      <div className="editor-actionbar">
        {leftToolbarSlot && (
          <>
            {leftToolbarSlot}
            <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
          </>
        )}
        <ConsoleIcon
          name="drawing"
          size={14}
          className="shrink-0 text-primary"
        />
        <h2 className="editor-toolbar-title" title={draft.title}>
          {draft.title}
        </h2>
        <StatusBadge tone={editorialMeta.tone} dot>
          {editorialMeta.label}
        </StatusBadge>
        {latestVersion !== null && (
          <StatusBadge tone="neutral" variant="outline">
            快照 v{latestVersion}
          </StatusBadge>
        )}
        {approvedVersion !== null && (
          <StatusBadge tone="success" variant="outline">
            已批准 v{approvedVersion}
          </StatusBadge>
        )}
        {canEnterDesigner && saveStatus !== "idle" && (
          <span
            className={
              saveStatus === "conflict" || saveStatus === "error"
                ? "px-1 text-xs text-destructive"
                : "editor-toolbar-status"
            }
            data-testid="board-save-status"
          >
            {boardSaveStatusLabel(saveStatus)}
          </span>
        )}
        {toastMsg && (
          <span
            role="status"
            className="rounded bg-muted px-2 py-0.5 text-xs text-foreground"
          >
            {toastMsg}
          </span>
        )}

        <span className="flex-1" />

        {canEdit && !isArchived && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={openMetaEditor}
            className="gap-1 text-muted-foreground hover:text-foreground"
          >
            <ConsoleIcon name="edit" size={14} />
            <span>标题/简介</span>
          </Button>
        )}

        {effectiveEditorialState === "in_review" && (
          <Button
            type="button"
            variant={isReviewSurface ? "secondary" : "ghost"}
            size="xs"
            data-testid="board-toggle-review-btn"
            onClick={() => setReviewMode((v) => !v)}
            className={
              isReviewSurface
                ? "gap-1.5 border border-primary/30 bg-accent text-accent-foreground font-medium shadow-xs"
                : "gap-1 text-muted-foreground hover:text-foreground"
            }
          >
            <ConsoleIcon name="compare_arrows" size={14} />
            <span>{reviewMode ? "退出对比" : "双版对比"}</span>
          </Button>
        )}

        {canEdit && !isArchived && !isReviewSurface && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-testid="board-save-snapshot-btn"
            onClick={() => {
              setSnapshotError("");
              setSnapshotDialogOpen(true);
            }}
            className="gap-1 text-muted-foreground hover:text-foreground"
          >
            <ConsoleIcon name="cloud_done" size={14} />
            <span>保存快照</span>
          </Button>
        )}

        {canEdit &&
          !isArchived &&
          (effectiveEditorialState === "draft" ||
            effectiveEditorialState === "approved") && (
            <Button
              type="button"
              variant={latestVersion !== null ? "default" : "outline"}
              size="xs"
              data-testid="board-submit-review-btn"
              onClick={() => {
                setSubmitError("");
                setSubmitDialogOpen(true);
              }}
            >
              <ConsoleIcon name="send" size={14} />
              <span>提交审核</span>
            </Button>
          )}

        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-testid="board-history-btn"
          onClick={() => {
            setHistoryError("");
            setHistoryOpen(true);
          }}
          className="gap-1 text-muted-foreground hover:text-foreground"
        >
          <ConsoleIcon name="history" size={14} />
          <span>
            版本历史{versions.length > 0 ? ` (${versions.length})` : ""}
          </span>
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="gap-1 text-muted-foreground hover:text-foreground"
            >
              <ConsoleIcon name="download" size={14} />
              <span>导出</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => void handleExportCurrent("svg")}>
              导出 SVG 矢量图
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void handleExportCurrent("png")}>
              导出 PNG 图片
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-testid="board-export-native-latest"
              onSelect={() => void handleExportNative("working_copy")}
            >
              导出原生包（最新，.dfpkg）
            </DropdownMenuItem>
            {approvedVersion !== null && (
              <DropdownMenuItem
                data-testid="board-export-native-approved"
                onSelect={() => void handleExportNative("approved")}
              >
                导出原生包（已批准，.dfpkg）
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        {(onOpenMoveModal ||
          onDuplicateBoard ||
          onDeleteBoard ||
          (canReview && !isArchived)) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-label="更多画板操作"
                className="gap-1 text-muted-foreground hover:text-foreground"
              >
                <ConsoleIcon name="more_horiz" size={14} />
                <span>更多</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              {onOpenMoveModal && (
                <DropdownMenuItem onSelect={onOpenMoveModal}>
                  <ConsoleIcon name="drive_file_move" size={14} />
                  移动到其他位置
                </DropdownMenuItem>
              )}
              {onDuplicateBoard && (
                <DropdownMenuItem onSelect={onDuplicateBoard}>
                  <ConsoleIcon name="content_copy" size={14} />
                  复制画板
                </DropdownMenuItem>
              )}
              {canReview && !isArchived && (
                <DropdownMenuItem onSelect={() => setArchiveConfirmOpen(true)}>
                  <ConsoleIcon name="archive" size={14} />
                  归档画板
                </DropdownMenuItem>
              )}
              {onDeleteBoard && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="text-destructive focus:text-destructive"
                    onSelect={onDeleteBoard}
                  >
                    <ConsoleIcon name="delete" size={14} />
                    移入回收站
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      {/* 简介栏 */}
      {draft.description && (
        <div className="shrink-0 border-b border-border bg-muted/20 px-4 py-1.5 text-xs text-muted-foreground">
          {draft.description}
        </div>
      )}

      {/* 并发冲突与保存错误提示 */}
      {conflictOpen && saveStatus === "conflict" && (
        <Alert variant="destructive" className="mx-3 mt-2 rounded-md">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              {saveError ||
                "检测到其他协作者已更新此画板草稿，您的本地修改已保留。"}
            </span>
            <span className="flex items-center gap-2">
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => void handleReloadLatest()}
              >
                重新加载最新草稿
              </Button>
              <Button
                type="button"
                size="xs"
                onClick={() => void handleOverwriteWithLocal()}
              >
                以当前画布覆盖
              </Button>
            </span>
          </AlertDescription>
        </Alert>
      )}
      {!conflictOpen && saveError && saveStatus === "error" && (
        <Alert variant="destructive" className="mx-3 mt-2 rounded-md">
          <AlertDescription className="flex items-center justify-between gap-2 text-xs">
            <span>{saveError}</span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void flushDraftSave()}
            >
              重试保存
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* 主区域：审阅双版对比 / 可编辑画布（首帧占位 + 后台懒加载） / 只读轻量 SVG 视图 */}
      {isReviewSurface ? (
        <div
          className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 lg:p-6"
          data-testid="board-review-compare"
        >
          <div className="mx-auto w-full max-w-6xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-foreground">
                  画板审阅视觉对比
                </h3>
                <p className="text-xs text-muted-foreground">
                  待审版本：
                  {reviewVersion ? `v${reviewVersion}` : "暂无"} ·
                  上次已批准版本：
                  {approvedVersion
                    ? `v${approvedVersion}`
                    : "首次提审（无旧版）"}
                </p>
              </div>
              {canReview &&
                !isArchived &&
                effectiveEditorialState === "in_review" && (
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={reviewActionBusy}
                      data-testid="board-return-btn"
                      onClick={() => {
                        setReviewActionError("");
                        setReturnDialogOpen(true);
                      }}
                    >
                      <ConsoleIcon name="undo" size={14} />
                      退回修改
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={reviewActionBusy}
                      data-testid="board-approve-btn"
                      onClick={() =>
                        void handleEditorialAction("approve", {
                          version: reviewVersion ?? undefined,
                        })
                      }
                    >
                      <ConsoleIcon name="check_circle" size={14} />
                      批准版本
                    </Button>
                  </div>
                )}
            </div>

            {reviewActionError && (
              <Alert variant="destructive">
                <AlertDescription>{reviewActionError}</AlertDescription>
              </Alert>
            )}

            <div className="grid gap-4 md:grid-cols-2">
              <Card className="overflow-hidden">
                <div className="flex items-center justify-between border-b border-border bg-muted/30 px-4 py-2 text-xs font-medium">
                  <span>上次已批准版本</span>
                  <span>{approvedVersion ? `v${approvedVersion}` : "无"}</span>
                </div>
                <div className="kdoc-drawing-surface flex min-h-72 items-center justify-center bg-white p-4">
                  {approvedVersion ? (
                    <img
                      src={service.versionContentUrl(
                        documentId,
                        approvedVersion,
                        "svg",
                      )}
                      alt={`${draft.title} 已批准版本 v${approvedVersion}`}
                      className="max-h-96 max-w-full object-contain"
                    />
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      首次提审，暂无历史已批准画面
                    </span>
                  )}
                </div>
              </Card>

              <Card className="overflow-hidden">
                <div className="flex items-center justify-between border-b border-border bg-info/10 px-4 py-2 text-xs font-medium text-foreground">
                  <span>本次待审版本</span>
                  <span>{reviewVersion ? `v${reviewVersion}` : "无"}</span>
                </div>
                <div className="kdoc-drawing-surface flex min-h-72 items-center justify-center bg-white p-4">
                  {reviewVersion ? (
                    <img
                      src={service.versionContentUrl(
                        documentId,
                        reviewVersion,
                        "svg",
                      )}
                      alt={`${draft.title} 待审版本 v${reviewVersion}`}
                      className="max-h-96 max-w-full object-contain"
                    />
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      暂无待审快照
                    </span>
                  )}
                </div>
              </Card>
            </div>

            {editorial && editorial.decisions.length > 0 && (
              <Card className="p-4">
                <h4 className="mb-3 text-xs font-semibold text-foreground">
                  审校决定记录
                </h4>
                <ul className="space-y-2 text-xs">
                  {[...editorial.decisions].reverse().map((dec) => (
                    <li
                      key={dec.id}
                      className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/60 pb-2 last:border-0 last:pb-0"
                    >
                      <div className="space-y-0.5">
                        <span className="font-medium text-foreground">
                          {BOARD_DECISION_LABEL[dec.action] ?? dec.action}
                        </span>
                        {dec.version && (
                          <span className="ml-1.5 text-muted-foreground">
                            v{dec.version}
                          </span>
                        )}
                        <span className="ml-2 text-muted-foreground">
                          {dec.actorDisplayName ?? dec.actorId}
                        </span>
                        {dec.reason && (
                          <p className="text-muted-foreground">
                            理由：{dec.reason}
                          </p>
                        )}
                      </div>
                      <time className="text-[11px] text-muted-foreground">
                        {new Date(dec.createdAt).toLocaleString()}
                      </time>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </div>
        </div>
      ) : canEnterDesigner ? (
        <div className="relative min-h-0 flex-1 overflow-hidden">
          {/* 首帧 SVG 占位：设计器加载完成后自动让位，实现零多余点击直达编辑画布 */}
          {!designerReady && (
            <div
              className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background p-6"
              data-testid="board-svg-placeholder"
            >
              <div className="kdoc-drawing-surface flex max-h-[75%] max-w-full items-center justify-center overflow-hidden rounded-lg border border-border bg-white p-4 shadow-sm">
                <img
                  src={draftSvgSrc}
                  alt={draft.title}
                  className="max-h-full max-w-full object-contain"
                />
              </div>
              {designerError ? (
                <div className="flex items-center gap-2 text-xs text-destructive">
                  <span>{designerError}</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => setDesignerMountSeq((v) => v + 1)}
                  >
                    重试加载画布
                  </Button>
                </div>
              ) : (
                <p role="status" className="text-xs text-muted-foreground">
                  正在准备可编辑画布…
                </p>
              )}
            </div>
          )}
          <div
            ref={hostRef}
            className="h-full w-full"
            data-testid="board-designer-host"
          />
        </div>
      ) : (
        /* 只读查看者 / 已归档空间：零设计器 JS 加载的轻量 SVG 阅读、缩放、平移与全屏视图 */
        <div
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/20"
          data-testid="board-readonly-viewer"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-background/90 px-3 py-1.5 text-xs">
            <span className="text-muted-foreground">
              {isArchived ? "当前环境或画板已归档（只读）" : "只读预览"} · 缩放{" "}
              {Math.round(zoom * 100)}%
            </span>
            <div className="flex items-center gap-0.5">
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="缩小画板"
                title="缩小画板"
                className="text-muted-foreground hover:text-foreground"
                onClick={() =>
                  setZoom((z) => clampBoardZoom(z - BOARD_ZOOM_STEP))
                }
              >
                <ConsoleIcon name="remove" size={14} />
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                title="重置缩放为 100%"
                className="text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
              >
                100%
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="放大画板"
                title="放大画板"
                className="text-muted-foreground hover:text-foreground"
                onClick={() =>
                  setZoom((z) => clampBoardZoom(z + BOARD_ZOOM_STEP))
                }
              >
                <ConsoleIcon name="add" size={14} />
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                aria-label="全屏查看画板"
                className="gap-1 text-muted-foreground hover:text-foreground"
                onClick={() => setFullscreenOpen(true)}
              >
                <ConsoleIcon name="open_in_full" size={14} />
                <span>全屏</span>
              </Button>
            </div>
          </div>

          <div
            className="flex flex-1 cursor-grab items-center justify-center overflow-hidden p-6 active:cursor-grabbing"
            onPointerDown={handlePanStart}
            onPointerMove={handlePanMove}
            onPointerUp={handlePanEnd}
            onPointerCancel={handlePanEnd}
          >
            <div
              className="kdoc-drawing-surface select-none rounded-lg border border-border bg-white p-4 shadow-sm"
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: "center center",
              }}
            >
              <img
                src={draftSvgSrc}
                alt={draft.title}
                draggable={false}
                className="max-h-[70vh] max-w-[85vw] object-contain"
              />
            </div>
          </div>
        </div>
      )}

      {/* 全屏预览弹窗 */}
      <Dialog open={fullscreenOpen} onOpenChange={setFullscreenOpen}>
        <DialogContent className="max-w-[95vw] sm:max-w-[95vw] h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>{draft.title}</DialogTitle>
            <DialogDescription>只读全屏预览（按 Esc 退出）</DialogDescription>
          </DialogHeader>
          <div className="kdoc-drawing-surface flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-md border border-border bg-white p-6">
            <img
              src={draftSvgSrc}
              alt={draft.title}
              className="max-h-full max-w-full object-contain"
            />
          </div>
        </DialogContent>
      </Dialog>

      {/* 标题与简介编辑弹窗 */}
      <Dialog open={metaDialogOpen} onOpenChange={setMetaDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>编辑画板标题与简介</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveMeta} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="board-meta-title">标题</Label>
              <Input
                id="board-meta-title"
                value={metaTitle}
                maxLength={200}
                onChange={(e) => setMetaTitle(e.target.value)}
                disabled={metaSaving}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="board-meta-desc">简介说明</Label>
              <Textarea
                id="board-meta-desc"
                value={metaDesc}
                maxLength={2000}
                rows={3}
                onChange={(e) => setMetaDesc(e.target.value)}
                disabled={metaSaving}
              />
            </div>
            {metaError && (
              <Alert variant="destructive">
                <AlertDescription>{metaError}</AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setMetaDialogOpen(false)}
                disabled={metaSaving}
              >
                取消
              </Button>
              <Button type="submit" disabled={metaSaving}>
                {metaSaving ? "正在保存…" : "保存"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 保存版本快照弹窗 */}
      <Dialog open={snapshotDialogOpen} onOpenChange={setSnapshotDialogOpen}>
        <DialogContent
          className="sm:max-w-md"
          data-testid="board-snapshot-dialog"
        >
          <DialogHeader>
            <DialogTitle>保存版本快照</DialogTitle>
            <DialogDescription>
              固化当前画板为不可变里程碑版本，方便随时回溯或用于对外提审。此操作不会触发审核。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveSnapshot} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="board-snapshot-note">版本说明（可选）</Label>
              <Textarea
                id="board-snapshot-note"
                value={snapshotNote}
                maxLength={BOARD_MAX_NOTE_LENGTH}
                rows={3}
                placeholder="例如：补充容灾拓扑与数据流说明"
                onChange={(e) => setSnapshotNote(e.target.value)}
                disabled={snapshotSaving}
              />
              <p className="text-right text-[11px] text-muted-foreground">
                {snapshotNote.length} / {BOARD_MAX_NOTE_LENGTH}
              </p>
            </div>
            {snapshotError && (
              <Alert variant="destructive">
                <AlertDescription>{snapshotError}</AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setSnapshotDialogOpen(false)}
                disabled={snapshotSaving}
              >
                取消
              </Button>
              <Button
                type="submit"
                data-testid="board-snapshot-confirm-btn"
                disabled={snapshotSaving}
              >
                {snapshotSaving ? "正在固化…" : "保存快照"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 版本历史抽屉 */}
      <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
        <SheetContent
          className="flex w-full flex-col sm:max-w-md"
          data-testid="board-history-sheet"
        >
          <SheetHeader>
            <SheetTitle>版本历史</SheetTitle>
            <SheetDescription>
              所有里程碑快照均为不可变记录。恢复旧版本将追加一个新版本号，并同步当前草稿。
            </SheetDescription>
          </SheetHeader>
          <div className="mt-4 min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
            {historyError && (
              <Alert variant="destructive">
                <AlertDescription>{historyError}</AlertDescription>
              </Alert>
            )}
            {versions.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">
                尚未保存任何里程碑快照，日常修改已自动保存在草稿中。
              </p>
            ) : (
              versions.map((ver) => (
                <Card key={ver.version} className="space-y-2 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-semibold">
                        v{ver.version}
                      </span>
                      {latestVersion === ver.version && (
                        <StatusBadge tone="neutral" variant="outline">
                          最新
                        </StatusBadge>
                      )}
                      {approvedVersion === ver.version && (
                        <StatusBadge tone="success">已批准</StatusBadge>
                      )}
                      {reviewVersion === ver.version && (
                        <StatusBadge tone="info">待审</StatusBadge>
                      )}
                    </div>
                    <time className="text-[11px] text-muted-foreground">
                      {new Date(ver.createdAt).toLocaleString()}
                    </time>
                  </div>
                  {ver.note && (
                    <p className="text-xs text-foreground">{ver.note}</p>
                  )}
                  <p className="text-[11px] text-muted-foreground">
                    保存人：
                    {ver.createdByDisplayName ?? ver.createdByUserId ?? "系统"}
                    {ver.restoredFromVersion
                      ? ` · 恢复自 v${ver.restoredFromVersion}`
                      : ""}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        void handleExportVersion(ver.version, "svg")
                      }
                    >
                      下载 SVG
                    </Button>
                    {ver.hasPng && (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          void handleExportVersion(ver.version, "png")
                        }
                      >
                        下载 PNG
                      </Button>
                    )}
                    {canEdit && !isArchived && (
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        disabled={historyBusy}
                        onClick={() => void handleRestoreVersion(ver.version)}
                      >
                        恢复为最新快照
                      </Button>
                    )}
                  </div>
                </Card>
              ))
            )}
          </div>
        </SheetContent>
      </Sheet>

      {/* 提交审核弹窗 */}
      <Dialog open={submitDialogOpen} onOpenChange={setSubmitDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>提交画板审核</DialogTitle>
            <DialogDescription>
              {latestVersion
                ? `将锁定当前最新里程碑快照 v${latestVersion} 提交审阅。提审后仍可继续编辑草稿，不会影响已送审版本。`
                : "请先保存至少一个版本快照，再提交对外审核。"}
            </DialogDescription>
          </DialogHeader>
          {submitError && (
            <Alert variant="destructive">
              <AlertDescription>{submitError}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setSubmitDialogOpen(false)}
              disabled={submitBusy}
            >
              取消
            </Button>
            {latestVersion ? (
              <Button
                type="button"
                disabled={submitBusy}
                onClick={() =>
                  void handleEditorialAction("submit", {
                    version: latestVersion,
                  })
                }
              >
                {submitBusy ? "正在提交…" : `提交 v${latestVersion}`}
              </Button>
            ) : (
              <Button
                type="button"
                onClick={() => {
                  setSubmitDialogOpen(false);
                  setSnapshotDialogOpen(true);
                }}
              >
                去保存版本快照
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 退回理由弹窗 */}
      <Dialog open={returnDialogOpen} onOpenChange={setReturnDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>退回画板修改</DialogTitle>
            <DialogDescription>
              请说明需要调整的具体问题，便于作者修改后重新提审。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="board-return-reason">退回理由</Label>
            <Textarea
              id="board-return-reason"
              value={returnReason}
              maxLength={2000}
              rows={3}
              placeholder="请填写退回修改的具体意见…"
              onChange={(e) => setReturnReason(e.target.value)}
            />
          </div>
          {reviewActionError && (
            <Alert variant="destructive">
              <AlertDescription>{reviewActionError}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setReturnDialogOpen(false)}
              disabled={reviewActionBusy}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={reviewActionBusy || !returnReason.trim()}
              onClick={() =>
                void handleEditorialAction("return", {
                  version: reviewVersion ?? undefined,
                  reason: returnReason.trim(),
                })
              }
            >
              {reviewActionBusy ? "处理中…" : "确认退回"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 归档确认弹窗 */}
      <Dialog open={archiveConfirmOpen} onOpenChange={setArchiveConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>确认归档此画板？</DialogTitle>
            <DialogDescription>
              归档后将冻结所有草稿保存、快照创建与审校操作；既有只读预览和已发布站点不受影响。
            </DialogDescription>
          </DialogHeader>
          {reviewActionError && (
            <Alert variant="destructive">
              <AlertDescription>{reviewActionError}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setArchiveConfirmOpen(false)}
              disabled={reviewActionBusy}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={reviewActionBusy}
              onClick={() => void handleEditorialAction("archive")}
            >
              {reviewActionBusy ? "归档中…" : "确认归档"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
