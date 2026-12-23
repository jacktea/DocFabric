import React, { useEffect, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  useConsoleTheme,
} from "@docfabric/ui";
import type { PdfViewerElement } from "@jacktea/pdf-viewer-component";
import { AsyncState } from "../patterns/index.ts";
import {
  buildPurePreviewPdfConfig,
  resolvePdfJsAssetPaths,
} from "./pdfPreviewConfig.ts";

export interface PdfPreviewHostProps {
  src: string;
  downloadHref: string;
  filename: string;
}

function patchPdfViewerPageInputA11y(
  viewer: PdfViewerElement,
  isDark: boolean,
): void {
  const input = viewer.shadowRoot?.querySelector<HTMLInputElement>(
    ".page-indicator-input",
  );
  if (!input) return;
  if (!input.getAttribute("aria-label")) {
    input.setAttribute("aria-label", "当前页码");
  }
  input.style.setProperty("color", isDark ? "#f9fafb" : "#1f2937", "important");
  input.style.setProperty(
    "background-color",
    isDark ? "#1f2937" : "#ffffff",
    "important",
  );
  input.style.setProperty(
    "border-color",
    isDark ? "#4b5563" : "#9ca3af",
    "important",
  );
}

/**
 * Lazy-loaded pure preview host for @jacktea/pdf-viewer-component.
 *
 * - Configures self-hosted pdfjs runtime assets (worker, CMaps, standard fonts,
 *   WASM) using import.meta.env.BASE_URL before mounting <pdf-viewer>.
 * - Blocks drag-and-drop file loading in the capture phase because the upstream
 *   0.1.29 component does not honor features.dragAndDrop: false on its own.
 * - Falls back cleanly to a download prompt when loading or rendering fails.
 */
export const PdfPreviewHost: React.FC<PdfPreviewHostProps> = ({
  src,
  downloadHref,
  filename,
}) => {
  const { resolvedTheme } = useConsoleTheme();
  const appearanceMode = resolvedTheme.appearance;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<PdfViewerElement | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Intercept dragover/drop in capture phase so dropped local files never
  // hijack the active server document via upstream onDrop -> loadDocument(file).
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const blockDrop = (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    el.addEventListener("dragover", blockDrop, true);
    el.addEventListener("drop", blockDrop, true);
    return () => {
      el.removeEventListener("dragover", blockDrop, true);
      el.removeEventListener("drop", blockDrop, true);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let mountedViewer: PdfViewerElement | null = null;
    let shadowObserver: MutationObserver | null = null;

    const mount = async () => {
      setStatus("loading");
      setErrorMessage(null);
      try {
        const mod = await import("@jacktea/pdf-viewer-component");
        if (cancelled) return;

        mod.setPdfJsResources(
          resolvePdfJsAssetPaths(import.meta.env.BASE_URL || "/"),
        );
        mod.definePdfViewer();

        const container = containerRef.current;
        if (!container) return;

        const isDark = appearanceMode === "dark";
        container.replaceChildren();
        const viewer = document.createElement("pdf-viewer") as PdfViewerElement;
        viewer.style.display = "block";
        viewer.style.width = "100%";
        viewer.style.height = "100%";
        viewer.setAttribute("data-testid", "docfabric-pdf-viewer");
        viewer.setConfig(
          buildPurePreviewPdfConfig({
            theme: isDark ? "dark" : "light",
            locale: "zh-CN",
            // Upstream already leaves keydown events unmodified (no
            // preventDefault/stopPropagation), so global listeners receive them.
            onHostShortcut: undefined,
          }),
        );
        container.appendChild(viewer);
        mountedViewer = viewer;
        viewerRef.current = viewer;
        // Patch upstream 0.1.29 shadow DOM page input for WCAG label + contrast
        // without modifying the external pdf-viewer repository.
        patchPdfViewerPageInputA11y(viewer, isDark);
        if (viewer.shadowRoot) {
          shadowObserver = new MutationObserver(() =>
            patchPdfViewerPageInputA11y(viewer, isDark),
          );
          shadowObserver.observe(viewer.shadowRoot, {
            childList: true,
            subtree: true,
          });
        }

        await viewer.loadDocument({ type: "url", url: src });
        if (cancelled) return;
        patchPdfViewerPageInputA11y(viewer, isDark);
        setStatus("ready");
      } catch (err) {
        if (cancelled) return;
        setStatus("error");
        setErrorMessage(
          err instanceof Error && err.message
            ? err.message
            : "当前 PDF 暂无法在线渲染，请下载后使用本地阅读器查看。",
        );
      }
    };

    void mount();

    return () => {
      cancelled = true;
      shadowObserver?.disconnect();
      try {
        mountedViewer?.unloadDocument();
      } catch {
        // Ignore teardown errors from an aborted document load.
      }
      if (mountedViewer && mountedViewer.parentNode) {
        mountedViewer.parentNode.removeChild(mountedViewer);
      }
      viewerRef.current = null;
    };
  }, [src, attempt, appearanceMode]);

  if (status === "error") {
    return (
      <div
        className="flex min-h-[360px] flex-col items-center justify-center gap-4 rounded-xl border border-border bg-card p-8 text-center"
        data-testid="pdf-preview-fallback"
      >
        <div className="flex size-12 items-center justify-center rounded-full bg-accent text-muted-foreground">
          <ConsoleIcon name="picture_as_pdf" size={24} />
        </div>
        <div className="max-w-md space-y-1.5">
          <h3 className="text-sm font-semibold text-foreground">
            PDF 在线预览加载失败
          </h3>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {errorMessage ?? "请重试或下载文件后使用本地阅读器打开。"}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setAttempt((prev) => prev + 1)}
          >
            <ConsoleIcon name="refresh" size={14} />
            <span>重试预览</span>
          </Button>
          <Button asChild size="sm">
            <a href={downloadHref} download={filename}>
              <ConsoleIcon name="download" size={14} />
              <span>下载文件</span>
            </a>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div
        className="relative h-[70vh] min-h-[480px] overflow-hidden rounded-xl border border-border bg-card"
        data-testid="pdf-preview-shell"
      >
        <div ref={containerRef} className="size-full" />
        {status === "loading" && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-card/85">
            <AsyncState
              state="loading"
              variant="inline"
              loadingLabel="正在加载 PDF 预览…"
            />
          </div>
        )}
      </div>
      <Alert className="py-2">
        <ConsoleIcon name="info" size={14} />
        <AlertDescription className="text-xs text-muted-foreground">
          当前为只读在线预览模式；如需使用原文件名保存或离线打印，请点击上方「下载文件」。
        </AlertDescription>
      </Alert>
    </div>
  );
};

export default PdfPreviewHost;
