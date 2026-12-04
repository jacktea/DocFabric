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
  Badge,
  Button,
  ConsoleIcon,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  useConsoleTheme,
} from "@docfabric/ui";
import type { DrawingService } from "../../services/drawingService.ts";
import { ConfirmAction } from "../patterns/ConfirmAction.tsx";
import { OverlayFocusRestorer } from "../patterns/OverlayFocusRestorer.tsx";
import {
  buildDesignerConfig,
  computePngExportScale,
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

  const [title, setTitle] = useState(request.title ?? "");
  const initialTitleRef = useRef(request.title ?? "");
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

  const isDirty =
    canvasDirty || title.trim() !== initialTitleRef.current.trim();

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    setSaveError("");
    setCanvasDirty(false);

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
            initialTitleRef.current = loadedSchemaPayload.title;
            setTitle(loadedSchemaPayload.title);
          }
        }
        latestSchemaRef.current = initialSchema ?? mod.createEmptyViewSchema();

        const container = hostContainerRef.current;
        if (!container) return;
        container.textContent = "";

        const el = document.createElement(
          "drawing-board-designer",
        ) as DrawingBoardDesignerElement;
        el.style.display = "block";
        el.style.width = "100%";
        el.style.height = "100%";
        el.modelElements = [];
        el.viewSchema = initialSchema;
        el.config = buildDesignerConfig(appearanceMode);

        el.addEventListener("schema-change", (event) => {
          const detail = (
            event as CustomEvent<{ schema?: ViewSchemaInput; reason?: string }>
          ).detail;
          if (detail?.schema) {
            latestSchemaRef.current = detail.schema;
          }
          if (detail?.reason !== "revert") {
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
  ]);

  useEffect(() => {
    const el = designerRef.current;
    if (!el || typeof el.setTheme !== "function") return;
    el.setTheme({ mode: appearanceMode });
  }, [appearanceMode]);

  const requestClose = useCallback(() => {
    if (saving) return;
    if (isDirty) {
      setDiscardConfirmOpen(true);
      return;
    }
    onCancel();
  }, [isDirty, onCancel, saving]);

  const handleSave = async () => {
    const mod = designerModRef.current;
    const el = designerRef.current;
    if (!mod || !el || saving) return;

    setSaving(true);
    setSaveError("");

    try {
      const rawSchema =
        latestSchemaRef.current ?? el.viewSchema ?? mod.createEmptyViewSchema();
      const prepared = mod.prepareViewSchema(rawSchema);
      if (!prepared.ok) {
        setSaveError(prepared.error.message || "画板数据结构校验失败");
        setSaving(false);
        return;
      }

      const schemaJson = JSON.stringify(prepared.schema);
      if (new Blob([schemaJson]).size > MAX_SCHEMA_BYTES) {
        setSaveError("画板模型 JSON 超出 4 MiB 上限，请精简画布后再保存");
        setSaving(false);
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

      const trimmedTitle = title.trim();
      const saved =
        request.mode === "edit" && request.drawingId
          ? await drawingService.createRevision(projectId, request.drawingId, {
              title: trimmedTitle,
              schemaJson,
              svgContent,
              ...(pngBase64 ? { pngBase64 } : {}),
              widthPx,
              heightPx,
            })
          : await drawingService.createDrawing(projectId, {
              ...(trimmedTitle ? { title: trimmedTitle } : {}),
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
      setSaveError(err instanceof Error ? err.message : "画板保存失败");
      setSaving(false);
    }
  };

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
          overlayClassName="console-palette fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-2 sm:p-4"
          className="console-palette flex h-[94dvh] max-h-[94dvh] w-[96vw] max-w-[96vw] flex-col gap-0 overflow-hidden rounded-xl border border-border bg-card p-0 text-card-foreground shadow-2xl sm:max-w-[96vw]"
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
            if (isDirty) {
              event.preventDefault();
              requestClose();
            }
          }}
        >
          <OverlayFocusRestorer fallbackElement={fallbackFocusElement} />

          <DialogHeader className="shrink-0 border-b border-border bg-surface px-4 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <ConsoleIcon name="drawing" size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <DialogTitle className="sr-only">
                    {request.mode === "edit" ? "编辑画板" : "新建画板"}
                  </DialogTitle>
                  <DialogDescription className="sr-only">
                    绘制并保存矢量画板快照到当前项目
                  </DialogDescription>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      maxLength={200}
                      placeholder="输入画板标题（可选）"
                      aria-label="画板标题"
                      className="h-8 w-full max-w-xs text-sm font-medium"
                      disabled={saving}
                    />
                    {isDirty && (
                      <Badge
                        variant="warning"
                        data-testid="drawing-unsaved-badge"
                      >
                        有未保存更改
                      </Badge>
                    )}
                    {request.mode === "edit" && request.version && (
                      <Badge variant="outline">
                        基于 v{request.version} 编辑
                      </Badge>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={requestClose}
                  disabled={saving}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleSave()}
                  disabled={loading || Boolean(loadError) || saving}
                  data-testid="drawing-save-apply"
                >
                  {saving ? "正在保存…" : "保存并应用"}
                </Button>
              </div>
            </div>

            {saveError && (
              <Alert variant="destructive" className="mt-2 py-2">
                <AlertDescription>{saveError}</AlertDescription>
              </Alert>
            )}
          </DialogHeader>

          <div className="relative min-h-0 flex-1 overflow-hidden bg-background">
            {loading && (
              <div
                className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background/90"
                role="status"
                aria-label="正在加载画板工作台"
              >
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
        description="当前画板内容或标题有未保存的更改，关闭后这些未保存修改将丢失。"
        cancelLabel="继续编辑"
        confirmLabel="放弃更改"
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
