import { useCallback, useMemo, useRef, useState } from "react";
import type {
  KdocDrawingEditorRequest,
  KdocDrawingEditorResult,
  KdocDrawingService,
} from "@docfabric/kdoc-editor/core";
import {
  createKdocDrawingService,
  type DrawingService,
} from "../../services/drawingService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import { DrawingBoardModal } from "./DrawingBoardModal.tsx";

export interface UseDrawingEditorHostOptions {
  projectId: string;
  demo?: boolean;
  drawingService?: DrawingService;
}

/**
 * 共享画板编辑器宿主 Hook（供 DocumentEditor / SnippetEditorView / FaqEditorView 共用）：
 * 管理懒加载画板工作台 Modal、Promise 异步返回、未保存关闭确认与焦点恢复。
 */
export function useDrawingEditorHost({
  projectId,
  demo = false,
  drawingService: injectedDrawingService,
}: UseDrawingEditorHostOptions) {
  const consoleServices = useConsoleServices(demo);
  const drawingService = useMemo<DrawingService>(
    () => injectedDrawingService ?? consoleServices.drawing,
    [injectedDrawingService, consoleServices],
  );

  const [activeRequest, setActiveRequest] =
    useState<KdocDrawingEditorRequest | null>(null);
  const pendingResolveRef = useRef<
    ((result: KdocDrawingEditorResult | null) => void) | null
  >(null);
  const triggerElementRef = useRef<HTMLElement | null>(null);

  const openDrawingEditor = useCallback(
    (
      request: KdocDrawingEditorRequest,
    ): Promise<KdocDrawingEditorResult | null> => {
      if (pendingResolveRef.current) {
        pendingResolveRef.current(null);
        pendingResolveRef.current = null;
      }
      const active =
        typeof document !== "undefined" &&
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      // Prefer the drawing card over the toolbar trigger: the toolbar button
      // is display:none once the pointer leaves the card (and its mousedown
      // preventDefault means a click never focuses it either), so focusing it
      // after close silently drops focus onto <body>. The card carries the
      // stable KDoc block id, which lets us resolve it even when activeElement
      // is already <body>.
      const escapedBlockId =
        request.blockId && typeof CSS !== "undefined" && CSS.escape
          ? CSS.escape(request.blockId)
          : request.blockId;
      const card = escapedBlockId
        ? document.querySelector<HTMLElement>(
            `figure[data-node="drawingBlock"][data-block-id="${escapedBlockId}"]`,
          )
        : null;
      triggerElementRef.current =
        (active?.closest(
          'figure[data-node="drawingBlock"]',
        ) as HTMLElement | null) ??
        card ??
        (active && active !== document.body ? active : null);
      setActiveRequest(request);
      return new Promise<KdocDrawingEditorResult | null>((resolve) => {
        pendingResolveRef.current = resolve;
      });
    },
    [],
  );

  const kdocDrawingService = useMemo<KdocDrawingService>(
    () =>
      createKdocDrawingService(drawingService, projectId, openDrawingEditor),
    [drawingService, projectId, openDrawingEditor],
  );

  // Radix's dialog teardown restores focus to its own (now unmounted) opener
  // after React commits, which used to land on <body>. Re-apply the card focus
  // on the next frame, once the dialog and its nested discard-confirmation
  // dialog are completely gone.
  const restoreTriggerFocus = useCallback(() => {
    const target = triggerElementRef.current;
    if (!target) return;
    const focus = () => {
      if (target.isConnected) target.focus({ preventScroll: true });
    };
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(focus);
    } else {
      setTimeout(focus, 0);
    }
  }, []);

  const handleSuccess = useCallback(
    (result: KdocDrawingEditorResult) => {
      setActiveRequest(null);
      const resolve = pendingResolveRef.current;
      pendingResolveRef.current = null;
      resolve?.(result);
      restoreTriggerFocus();
    },
    [restoreTriggerFocus],
  );

  const handleCancel = useCallback(() => {
    setActiveRequest(null);
    const resolve = pendingResolveRef.current;
    pendingResolveRef.current = null;
    resolve?.(null);
    restoreTriggerFocus();
  }, [restoreTriggerFocus]);

  const drawingModal = activeRequest ? (
    <DrawingBoardModal
      projectId={projectId}
      request={activeRequest}
      drawingService={drawingService}
      fallbackFocusElement={triggerElementRef.current}
      onSuccess={handleSuccess}
      onCancel={handleCancel}
    />
  ) : null;

  return {
    drawingService,
    kdocDrawingService,
    openDrawingEditor,
    drawingModal,
  };
}
