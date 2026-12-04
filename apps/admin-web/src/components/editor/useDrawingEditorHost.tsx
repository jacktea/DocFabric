import { useCallback, useMemo, useRef, useState } from "react";
import type {
  KdocDrawingEditorRequest,
  KdocDrawingEditorResult,
  KdocDrawingService,
} from "@docfabric/kdoc-editor/core";
import {
  createDrawingService,
  createKdocDrawingService,
  type DrawingService,
} from "../../services/drawingService.ts";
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
  const drawingService = useMemo<DrawingService>(
    () => injectedDrawingService ?? createDrawingService(demo),
    [injectedDrawingService, demo],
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
      triggerElementRef.current =
        typeof document !== "undefined" &&
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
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

  const handleSuccess = useCallback((result: KdocDrawingEditorResult) => {
    setActiveRequest(null);
    const resolve = pendingResolveRef.current;
    pendingResolveRef.current = null;
    resolve?.(result);
  }, []);

  const handleCancel = useCallback(() => {
    setActiveRequest(null);
    const resolve = pendingResolveRef.current;
    pendingResolveRef.current = null;
    resolve?.(null);
  }, []);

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
