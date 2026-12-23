import { useCallback, useEffect, useRef, useState } from "react";
import type {
  DrawingBoardDesignerElement,
  ViewSchemaInput,
} from "@drawing-board/designer";
import type {
  KdocDrawingEditorRequest,
  KdocDrawingEditorResult,
} from "@docfabric/kdoc-editor/core";
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  useConsoleTheme,
} from "@docfabric/ui";
import type { DrawingService } from "../../services/drawingService.ts";
import { ConfirmAction } from "../patterns/ConfirmAction.tsx";
import { OverlayFocusRestorer } from "../patterns/OverlayFocusRestorer.tsx";
import { applyDrawingBoardConsoleTheme } from "../common/embedTheme.ts";
import {
  DESIGNER_CUSTOM_CHROME_CSS,
  buildDesignerConfig,
  computePngExportScale,
  createDesignerChromeIcon,
  parseSvgDimensions,
} from "./drawingModalModel.ts";

export { buildDesignerConfig, computePngExportScale, parseSvgDimensions };

const MAX_SCHEMA_BYTES = 4 * 1024 * 1024;

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

type DesignerModule = typeof import("@drawing-board/designer");

export interface DrawingBoardModalProps {
  projectId: string;
  request: KdocDrawingEditorRequest;
  drawingService: DrawingService;
  fallbackFocusElement?: HTMLElement | null;
  onSuccess: (result: KdocDrawingEditorResult) => void;
  onCancel: () => void;
}

export function DrawingBoardModal({
  projectId,
  request,
  drawingService,
  fallbackFocusElement,
  onSuccess,
  onCancel,
}: DrawingBoardModalProps) {
  const { resolvedTheme } = useConsoleTheme();
  const appearanceMode = resolvedTheme.appearance;

  const preservedTitleRef = useRef(request.title ?? "");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [canvasDirty, setCanvasDirty] = useState(false);
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const [reloadSeq, setReloadSeq] = useState(0);

  const hostContainerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const designerRef = useRef<DrawingBoardDesignerElement | null>(null);
  const designerModRef = useRef<DesignerModule | null>(null);
  const latestSchemaRef = useRef<ViewSchemaInput | null>(null);
  const initialSchemaJsonRef = useRef<string | null>(null);
  const savingRef = useRef(false);
  const chromeNodesRef = useRef<{
    closeBtn: HTMLButtonElement;
    dirtyBadge: HTMLSpanElement;
  } | null>(null);

  const handleSave = useCallback(async () => {
    const mod = designerModRef.current;
    const el = designerRef.current;
    if (!mod || !el || savingRef.current) return;

    savingRef.current = true;
    setSaving(true);
    setSaveError("");

    const finishWithError = (message: string) => {
      savingRef.current = false;
      setSaveError(message);
      setSaving(false);
    };

    try {
      const rawSchema =
        latestSchemaRef.current ?? el.viewSchema ?? mod.createEmptyViewSchema();
      const prepared = mod.prepareViewSchema(rawSchema);
      if (!prepared.ok) {
        finishWithError(prepared.error.message || "画板数据结构校验失败");
        return;
      }

      const schemaJson = JSON.stringify(prepared.schema);
      // 关闭即提交：没有任何实际改动时不追加空修订，也不插入空画板块。
      if (
        initialSchemaJsonRef.current !== null &&
        schemaJson === initialSchemaJsonRef.current
      ) {
        savingRef.current = false;
        setSaving(false);
        onCancel();
        return;
      }
      if (new Blob([schemaJson]).size > MAX_SCHEMA_BYTES) {
        finishWithError("画板模型 JSON 超出 4 MiB 上限，请精简画布后再保存");
        return;
      }

      const svgContent = await el.toSvg({ preserveDimensions: true });
      const { widthPx, heightPx } = parseSvgDimensions(svgContent);

      let pngBase64: string | null = null;
      try {
        const scale = computePngExportScale(widthPx, heightPx);
        const pngBlob = await mod.svgToPngBlob(svgContent, {
          scale,
          backgroundColor: "#ffffff",
        });
        if (pngBlob && pngBlob.size > 0) {
          pngBase64 = await blobToBase64(pngBlob);
        }
      } catch (pngErr) {
        console.warn("DrawingBoardModal: PNG rasterization degraded:", pngErr);
      }

      const preservedTitle = preservedTitleRef.current.trim();
      const saved =
        request.mode === "edit" && request.drawingId
          ? await drawingService.createRevision(projectId, request.drawingId, {
              title: preservedTitle,
              schemaJson,
              svgContent,
              ...(pngBase64 ? { pngBase64 } : {}),
              widthPx,
              heightPx,
            })
          : await drawingService.createDrawing(projectId, {
              ...(preservedTitle ? { title: preservedTitle } : {}),
              schemaJson,
              svgContent,
              ...(pngBase64 ? { pngBase64 } : {}),
              widthPx,
              heightPx,
            });

      onSuccess({
        drawingId: saved.drawingId,
        version: saved.version,
        ...(saved.title ? { title: saved.title } : {}),
      });
    } catch (err: unknown) {
      finishWithError(err instanceof Error ? err.message : "画板保存失败");
    }
  }, [
    drawingService,
    onCancel,
    onSuccess,
    projectId,
    request.drawingId,
    request.mode,
  ]);

  // 关闭即提交：有未保存改动时先保存再关闭；无改动直接关闭。
  const requestClose = useCallback(() => {
    if (savingRef.current) return;
    if (canvasDirty) {
      void handleSave();
      return;
    }
    onCancel();
  }, [canvasDirty, handleSave, onCancel]);

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;
  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;
  const stateRef = useRef({
    loading,
    saving,
    canvasDirty,
  });
  stateRef.current = { loading, saving, canvasDirty };

  const syncChromeButtons = useCallback(() => {
    const nodes = chromeNodesRef.current;
    if (!nodes) return;
    const {
      loading: isLoading,
      saving: isSaving,
      canvasDirty: isDirty,
    } = stateRef.current;
    nodes.closeBtn.disabled = isLoading || isSaving;
    const label = nodes.closeBtn.querySelector("span");
    if (label) label.textContent = isSaving ? "正在保存…" : "关闭";
    nodes.dirtyBadge.hidden = !isDirty;
  }, []);

  const applyDesignerCustomChrome = useCallback(
    (el: DrawingBoardDesignerElement) => {
      const root = el.shadowRoot;
      if (!root) return;

      if (!root.querySelector('style[data-docfabric-chrome="true"]')) {
        const styleEl = document.createElement("style");
        styleEl.dataset.docfabricChrome = "true";
        styleEl.textContent = DESIGNER_CUSTOM_CHROME_CSS;
        root.appendChild(styleEl);
      }

      const commandBar = root.querySelector<HTMLElement>(".command-bar");
      if (!commandBar) return;

      if (!commandBar.querySelector('[data-role="docfabric-actions"]')) {
        const group = document.createElement("div");
        group.className = "docfabric-command-actions";
        group.dataset.role = "docfabric-actions";

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "docfabric-btn docfabric-btn-close";
        closeBtn.dataset.testid = "drawing-close-btn";
        closeBtn.setAttribute("aria-label", "关闭画板");
        closeBtn.title = "关闭并保存修改";
        const closeLabel = document.createElement("span");
        closeLabel.textContent = "关闭";
        closeBtn.append(createDesignerChromeIcon(), closeLabel);
        closeBtn.addEventListener("click", () => {
          requestCloseRef.current();
        });

        const dirtyBadge = document.createElement("span");
        dirtyBadge.className = "docfabric-dirty-dot";
        dirtyBadge.dataset.testid = "drawing-unsaved-badge";
        dirtyBadge.textContent = "未保存";
        dirtyBadge.hidden = true;

        group.append(closeBtn, dirtyBadge);
        commandBar.prepend(group);
        chromeNodesRef.current = { closeBtn, dirtyBadge };
      }

      syncChromeButtons();
    },
    [syncChromeButtons],
  );

  useEffect(() => {
    syncChromeButtons();
  }, [loading, loadError, saving, canvasDirty, syncChromeButtons]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    let shadowObserver: MutationObserver | null = null;
    setLoading(true);
    setLoadError("");
    setSaveError("");
    setCanvasDirty(false);
    initialSchemaJsonRef.current = null;
    savingRef.current = false;

    const mountDesigner = async () => {
      try {
        const [mod, loadedSchemaPayload] = await Promise.all([
          import("@drawing-board/designer"),
          request.mode === "edit" &&
          request.drawingId &&
          typeof request.version === "number"
            ? drawingService.getRevisionSchema(
                projectId,
                request.drawingId,
                request.version,
                controller.signal,
              )
            : Promise.resolve(null),
        ]);

        if (!active || controller.signal.aborted) return;
        mod.defineDrawingBoardDesigner();
        designerModRef.current = mod;

        let initialSchema: ViewSchemaInput | null = null;
        if (loadedSchemaPayload) {
          const parsed = JSON.parse(
            loadedSchemaPayload.schemaJson,
          ) as ViewSchemaInput;
          initialSchema = parsed;
          if (!request.title && loadedSchemaPayload.title) {
            preservedTitleRef.current = loadedSchemaPayload.title;
          }
        }
        const initialViewSchema = initialSchema ?? mod.createEmptyViewSchema();
        latestSchemaRef.current = initialViewSchema;
        const preparedInitial = mod.prepareViewSchema(initialViewSchema);
        initialSchemaJsonRef.current = preparedInitial.ok
          ? JSON.stringify(preparedInitial.schema)
          : null;

        const container = hostContainerRef.current;
        if (!container) return;
        container.textContent = "";

        const el = document.createElement(
          "drawing-board-designer",
        ) as DrawingBoardDesignerElement;
        el.style.display = "block";
        el.style.width = "100%";
        el.style.height = "100%";
        el.style.setProperty("--drawing-board-designer-border-radius", "0px");
        el.modelElements = [];
        el.viewSchema = initialSchema;
        el.config = buildDesignerConfig({
          mode: resolvedTheme.appearance,
          accentColor: resolvedTheme.swatches.accent,
        });
        applyDrawingBoardConsoleTheme(el, resolvedTheme, {
          transparentBorder: true,
        });

        el.addEventListener("schema-change", (event) => {
          const detail = (
            event as CustomEvent<{ schema?: ViewSchemaInput; reason?: string }>
          ).detail;
          if (detail?.schema) {
            latestSchemaRef.current = detail.schema;
          }
          if (
            detail?.reason !== "revert" &&
            detail?.reason !== "schema-migration"
          ) {
            setCanvasDirty(true);
          }
        });

        el.addEventListener("dirty-change", (event) => {
          const detail = (event as CustomEvent<{ hasUnsavedChanges?: boolean }>)
            .detail;
          if (typeof detail?.hasUnsavedChanges === "boolean") {
            setCanvasDirty(detail.hasUnsavedChanges);
          }
        });

        container.appendChild(el);
        designerRef.current = el;

        applyDesignerCustomChrome(el);
        if (el.shadowRoot && typeof MutationObserver !== "undefined") {
          shadowObserver = new MutationObserver(() => {
            applyDesignerCustomChrome(el);
          });
          shadowObserver.observe(el.shadowRoot, {
            childList: true,
            subtree: false,
          });
        }
        void el.updateComplete?.then(() => {
          if (active && !controller.signal.aborted) {
            applyDesignerCustomChrome(el);
          }
        });

        setLoading(false);
      } catch (err: unknown) {
        if (!active || controller.signal.aborted) return;
        setLoadError(
          err instanceof Error ? err.message : "画板组件或版本数据加载失败",
        );
        setLoading(false);
      }
    };

    void mountDesigner();

    return () => {
      active = false;
      controller.abort();
      shadowObserver?.disconnect();
      chromeNodesRef.current = null;
      if (designerRef.current) {
        designerRef.current.remove();
        designerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    projectId,
    request.mode,
    request.drawingId,
    request.version,
    drawingService,
    reloadSeq,
    applyDesignerCustomChrome,
  ]);

  useEffect(() => {
    const el = designerRef.current;
    if (!el || typeof el.setTheme !== "function") return;
    el.setTheme({ mode: appearanceMode });
  }, [appearanceMode]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        event.stopPropagation();
        void handleSaveRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  return (
    <>
      <Dialog
        open
        onOpenChange={(nextOpen) => {
          if (!nextOpen) requestClose();
        }}
      >
        <DialogContent
          ref={contentRef}
          unpositioned
          size="full"
          showCloseButton={false}
          overlayClassName="console-palette fixed inset-0 z-50 bg-background p-0"
          className="console-palette fixed inset-0 flex h-dvh max-h-dvh w-screen max-w-screen flex-col gap-0 overflow-hidden rounded-none border-0 bg-card p-0 text-card-foreground shadow-none sm:max-w-screen"
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            const overlays = document.querySelectorAll(
              '[role="dialog"], [role="alertdialog"]',
            );
            const topOverlay = overlays.item(overlays.length - 1);
            if (
              topOverlay &&
              contentRef.current &&
              topOverlay !== contentRef.current
            ) {
              return;
            }
            event.stopPropagation();
            requestClose();
          }}
          onPointerDownOutside={(event) => {
            if (canvasDirty) {
              event.preventDefault();
              requestClose();
            }
          }}
        >
          <OverlayFocusRestorer fallbackElement={fallbackFocusElement} />

          <DialogTitle className="sr-only">
            {request.mode === "edit" ? "编辑画板" : "新建画板"}
          </DialogTitle>
          <DialogDescription className="sr-only">
            全屏绘制并保存矢量画板快照到当前项目
          </DialogDescription>

          <div className="relative min-h-0 flex-1 overflow-hidden bg-background">
            {saveError && (
              <div className="pointer-events-none absolute inset-x-0 top-14 z-30 flex justify-center px-4">
                <Alert
                  variant="destructive"
                  className="pointer-events-auto max-w-xl py-2 shadow-lg"
                >
                  <AlertDescription>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <span>{saveError}</span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 shrink-0 px-2 text-xs"
                        onClick={() => setDiscardConfirmOpen(true)}
                      >
                        放弃更改并关闭
                      </Button>
                    </div>
                  </AlertDescription>
                </Alert>
              </div>
            )}

            {loading && (
              <div
                className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-background/95"
                role="status"
                aria-label="正在加载画板工作台"
              >
                <div className="absolute top-3 left-4">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={requestClose}
                  >
                    关闭
                  </Button>
                </div>
                <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                <p className="text-sm text-muted-foreground">
                  正在加载画板设计器…
                </p>
              </div>
            )}

            {loadError && !loading && (
              <div className="flex h-full items-center justify-center p-6">
                <div className="max-w-md space-y-3 text-center">
                  <Alert variant="destructive">
                    <AlertDescription>{loadError}</AlertDescription>
                  </Alert>
                  <div className="flex justify-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={onCancel}
                    >
                      关闭
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => setReloadSeq((n) => n + 1)}
                    >
                      重试加载
                    </Button>
                  </div>
                </div>
              </div>
            )}

            <div
              ref={hostContainerRef}
              className="h-full w-full"
              data-testid="drawing-designer-host"
            />
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmAction
        open={discardConfirmOpen}
        onOpenChange={setDiscardConfirmOpen}
        title="放弃未保存的画板更改？"
        description="画板保存未成功。放弃更改并关闭后，当前画板修改将丢失。"
        cancelLabel="继续编辑"
        confirmLabel="放弃更改并关闭"
        confirmVariant="destructive"
        onConfirm={() => {
          setDiscardConfirmOpen(false);
          onCancel();
        }}
        onCancel={() => setDiscardConfirmOpen(false)}
      />
    </>
  );
}
