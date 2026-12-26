import React, { useEffect, useRef, useState } from "react";
import {
  Button,
  ConsoleIcon,
  useConsoleTheme,
  type ConsoleThemeDefinition,
} from "@docfabric/ui";
import type { PdfViewerElement } from "@jacktea/pdf-viewer-component";
import { AsyncState } from "../patterns/index.ts";
import {
  buildPurePreviewPdfConfig,
  resolvePdfJsAssetPaths,
} from "./pdfPreviewConfig.ts";

export interface PdfScrollSyncTarget {
  ratio: number;
  seq: number;
}

export interface PdfPageSyncTarget {
  page: number;
  seq: number;
}

export interface PdfPreviewHostProps {
  src: string;
  downloadHref: string;
  filename: string;
  /** Pre-render buffer pages around the visible viewport (virtual scroll). */
  pageBuffer?: number;
  /** Fired when user scrolls the internal virtual scroller (ratio in [0, 1]). */
  onScrollRatioChange?: (ratio: number) => void;
  /** External scroll ratio target used to synchronize side-by-side compare views. */
  syncScrollRatio?: PdfScrollSyncTarget | null;
  /** Fired when the active page changes inside the viewer. */
  onPageChange?: (page: number, pageCount: number) => void;
  /** External page target used to synchronize side-by-side compare views. */
  syncPage?: PdfPageSyncTarget | null;
}

const DOCFABRIC_PDF_PATCH_STYLE_ATTR = "data-docfabric-pdf-patch";

function applyPdfViewerThemeVars(
  viewer: PdfViewerElement,
  theme: ConsoleThemeDefinition,
): void {
  const { tokens, appearance, swatches } = theme;
  const isDark = appearance === "dark";
  if (viewer.getAttribute("theme") !== appearance) {
    viewer.setAttribute("theme", appearance);
  }
  viewer.style.setProperty("--pv-header-height", "0px");
  viewer.style.setProperty("--pv-bg", `rgb(${tokens.canvasChannels})`);
  viewer.style.setProperty("--pv-canvas-bg", `rgb(${tokens.sidebarChannels})`);
  viewer.style.setProperty("--pv-surface", `rgb(${tokens.surfaceChannels})`);
  viewer.style.setProperty("--pv-surface-2", `rgb(${tokens.hoverChannels})`);
  viewer.style.setProperty("--pv-surface-3", `rgb(${tokens.selectedChannels})`);
  viewer.style.setProperty("--pv-card", `rgb(${tokens.surfaceChannels})`);
  viewer.style.setProperty("--pv-border", `rgb(${tokens.lineChannels})`);
  viewer.style.setProperty(
    "--pv-border-strong",
    `rgb(${tokens.controlLineChannels})`,
  );
  viewer.style.setProperty("--pv-text", `rgb(${tokens.inkChannels})`);
  viewer.style.setProperty("--pv-muted", `rgb(${tokens.mutedChannels})`);
  viewer.style.setProperty(
    "--pv-muted-strong",
    `rgb(${tokens.secondaryChannels})`,
  );
  viewer.style.setProperty("--pv-primary", swatches.accent);
  viewer.style.setProperty(
    "--pv-primary-strong",
    `rgb(${tokens.accentStrongChannels})`,
  );
  viewer.style.setProperty(
    "--pv-primary-contrast",
    `rgb(${tokens.onAccentChannels})`,
  );
  viewer.style.setProperty(
    "--pv-annotation-selected",
    `rgb(${tokens.accentChannels} / ${isDark ? 0.4 : 0.25})`,
  );
  viewer.style.setProperty(
    "--pv-annotation-hover",
    `rgb(${tokens.accentChannels} / ${isDark ? 0.22 : 0.14})`,
  );
  viewer.style.setProperty(
    "--pv-indicator-bg",
    isDark
      ? `rgb(${tokens.surfaceChannels} / 0.56)`
      : `rgb(${tokens.inkChannels} / 0.34)`,
  );
  viewer.style.setProperty(
    "--pv-indicator-bg-hover",
    isDark ? `rgb(${tokens.surfaceChannels})` : `rgb(${tokens.inkChannels})`,
  );
  viewer.style.setProperty(
    "--pv-indicator-text",
    isDark ? `rgb(${tokens.inkChannels})` : "#ffffff",
  );
  viewer.style.setProperty(
    "--pv-page-indicator-subtle",
    isDark
      ? `rgb(${tokens.secondaryChannels} / 0.78)`
      : "rgba(255, 255, 255, 0.78)",
  );
}

function buildPdfShadowPatchCss(theme: ConsoleThemeDefinition): string {
  const { tokens, appearance } = theme;
  const isDark = appearance === "dark";
  const pillRestBg = isDark
    ? `rgb(${tokens.surfaceChannels} / 0.56)`
    : `rgb(${tokens.inkChannels} / 0.34)`;
  const pillHoverBg = isDark
    ? `rgb(${tokens.surfaceChannels})`
    : `rgb(${tokens.inkChannels})`;
  const pillHoverShadow = isDark
    ? "0 6px 18px rgb(0 0 0 / 0.45)"
    : `0 6px 16px rgb(${tokens.inkChannels} / 0.22)`;
  const pillText = isDark ? `rgb(${tokens.inkChannels})` : "#ffffff";
  const pillSubtle = isDark
    ? `rgb(${tokens.secondaryChannels} / 0.78)`
    : "rgba(255, 255, 255, 0.78)";
  const pillSubtleHover = isDark
    ? `rgb(${tokens.secondaryChannels})`
    : "rgba(255, 255, 255, 0.76)";
  const inputFocusBg = isDark
    ? `rgb(${tokens.inkChannels} / 0.14)`
    : "rgba(255, 255, 255, 0.18)";

  return `
    /* Upstream 0.1.29 hides .app-header when header.visible=false, but keeps
       the 48px --pv-header-height grid track. Collapse it so the PDF toolbar
       sits flush beneath DocFabric's action bar. */
    .shell {
      grid-template-rows: var(--pv-toolbar-height) 1fr !important;
    }
    .header-host {
      display: none !important;
    }

    /* Translucent pill page indicator (opaque on hover), borderless input. */
    .page-indicator {
      bottom: 24px !important;
      gap: 4px !important;
      padding: 6px 12px !important;
      border-radius: 8px !important;
      border: 0 !important;
      background: ${pillRestBg} !important;
      color: ${pillText} !important;
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
      box-shadow: none !important;
      font-size: 13px !important;
      font-weight: 600 !important;
      font-variant-numeric: tabular-nums;
      transition: background-color 180ms ease, box-shadow 180ms ease, color 180ms ease;
    }
    .page-indicator:hover,
    .page-indicator:focus-within {
      background: ${pillHoverBg} !important;
      box-shadow: ${pillHoverShadow} !important;
    }
    .page-indicator:hover .page-indicator-divider,
    .page-indicator:hover .page-indicator-total,
    .page-indicator:focus-within .page-indicator-divider,
    .page-indicator:focus-within .page-indicator-total {
      color: ${pillSubtleHover} !important;
    }
    .page-indicator-input {
      width: 38px !important;
      min-width: 28px !important;
      padding: 1px 2px !important;
      border: 0 !important;
      border-radius: 4px !important;
      outline: none !important;
      box-shadow: none !important;
      background: transparent !important;
      color: inherit !important;
      font-size: 13px !important;
      font-weight: 600 !important;
      font-variant-numeric: tabular-nums;
      line-height: 1.3 !important;
      transition: background-color 150ms ease;
    }
    .page-indicator-input:focus,
    .page-indicator-input:focus-visible {
      background: ${inputFocusBg} !important;
      border: 0 !important;
      outline: none !important;
      box-shadow: none !important;
    }
    .page-indicator-divider,
    .page-indicator-total {
      color: ${pillSubtle} !important;
      font-size: 13px !important;
      font-weight: 500 !important;
      font-variant-numeric: tabular-nums;
      transition: color 180ms ease;
    }
    .page-indicator-divider {
      padding: 0 2px;
    }
  `;
}

function patchPdfViewerShadowDom(
  viewer: PdfViewerElement,
  theme: ConsoleThemeDefinition,
): void {
  applyPdfViewerThemeVars(viewer, theme);
  const shadow = viewer.shadowRoot;
  if (!shadow) return;

  let styleEl = shadow.querySelector<HTMLStyleElement>(
    `style[${DOCFABRIC_PDF_PATCH_STYLE_ATTR}]`,
  );
  const nextCss = buildPdfShadowPatchCss(theme);
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.setAttribute(DOCFABRIC_PDF_PATCH_STYLE_ATTR, "true");
    styleEl.textContent = nextCss;
    shadow.appendChild(styleEl);
  } else if (styleEl.textContent !== nextCss) {
    styleEl.textContent = nextCss;
  }

  const input = shadow.querySelector<HTMLInputElement>(".page-indicator-input");
  if (input && !input.getAttribute("aria-label")) {
    input.setAttribute("aria-label", "当前页码");
  }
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
  pageBuffer,
  onScrollRatioChange,
  syncScrollRatio,
  onPageChange,
  syncPage,
}) => {
  const { resolvedTheme } = useConsoleTheme();
  const themeRef = useRef<ConsoleThemeDefinition>(resolvedTheme);
  themeRef.current = resolvedTheme;
  const onScrollRatioChangeRef = useRef(onScrollRatioChange);
  onScrollRatioChangeRef.current = onScrollRatioChange;
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
  const suppressScrollUntilRef = useRef(0);
  const suppressPageUntilRef = useRef(0);
  const lastReportedPageRef = useRef<number | null>(null);
  const scrollElRef = useRef<HTMLElement | null>(null);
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
    let unsubscribeState: (() => void) | null = null;
    let boundScroller: HTMLElement | null = null;
    let scrollRafId: number | null = null;

    const handleScrollerScroll = () => {
      if (!boundScroller || !onScrollRatioChangeRef.current) return;
      if (performance.now() < suppressScrollUntilRef.current) return;
      if (scrollRafId !== null) return;
      scrollRafId = window.requestAnimationFrame(() => {
        scrollRafId = null;
        if (!boundScroller || !onScrollRatioChangeRef.current) return;
        const maxScroll =
          boundScroller.scrollHeight - boundScroller.clientHeight;
        if (maxScroll <= 1) return;
        const ratio = Math.min(
          1,
          Math.max(0, boundScroller.scrollTop / maxScroll),
        );
        onScrollRatioChangeRef.current(ratio);
      });
    };

    const ensureScrollerBinding = (viewer: PdfViewerElement) => {
      const scroller =
        viewer.shadowRoot?.querySelector<HTMLElement>(".scroller");
      if (scroller === boundScroller) return;
      if (boundScroller) {
        boundScroller.removeEventListener("scroll", handleScrollerScroll);
      }
      boundScroller = scroller ?? null;
      scrollElRef.current = boundScroller;
      if (boundScroller) {
        boundScroller.addEventListener("scroll", handleScrollerScroll, {
          passive: true,
        });
      }
    };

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

        const activeTheme = themeRef.current;
        container.replaceChildren();
        const viewer = document.createElement("pdf-viewer") as PdfViewerElement;
        viewer.style.display = "block";
        viewer.style.width = "100%";
        viewer.style.height = "100%";
        viewer.setAttribute("data-testid", "docfabric-pdf-viewer");
        // Compact mode shrinks the toolbar height, button sizes, and spacing.
        viewer.setAttribute("compact", "");
        viewer.setConfig(
          buildPurePreviewPdfConfig({
            theme: {
              mode: activeTheme.appearance,
              primaryColor: activeTheme.swatches.accent,
            },
            locale: "zh-CN",
            pageBuffer,
            // Upstream already leaves keydown events unmodified (no
            // preventDefault/stopPropagation), so global listeners receive them.
            onHostShortcut: undefined,
          }),
        );
        container.appendChild(viewer);
        mountedViewer = viewer;
        viewerRef.current = viewer;
        // Patch upstream 0.1.29 shadow DOM to collapse the hidden header grid
        // row, inherit DocFabric theme tokens, and style the page indicator pill.
        patchPdfViewerShadowDom(viewer, activeTheme);
        ensureScrollerBinding(viewer);
        if (viewer.shadowRoot) {
          shadowObserver = new MutationObserver(() => {
            patchPdfViewerShadowDom(viewer, themeRef.current);
            ensureScrollerBinding(viewer);
          });
          shadowObserver.observe(viewer.shadowRoot, {
            childList: true,
            subtree: true,
          });
        }

        lastReportedPageRef.current = null;
        unsubscribeState = viewer.subscribe((state) => {
          if (!onPageChangeRef.current) return;
          if (state.pageCount <= 0) return;
          if (performance.now() < suppressPageUntilRef.current) {
            lastReportedPageRef.current = state.page;
            return;
          }
          if (lastReportedPageRef.current !== state.page) {
            lastReportedPageRef.current = state.page;
            onPageChangeRef.current(state.page, state.pageCount);
          }
        });

        await viewer.loadDocument({ type: "url", url: src });
        if (cancelled) return;
        patchPdfViewerShadowDom(viewer, themeRef.current);
        ensureScrollerBinding(viewer);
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
      if (scrollRafId !== null) {
        window.cancelAnimationFrame(scrollRafId);
      }
      if (boundScroller) {
        boundScroller.removeEventListener("scroll", handleScrollerScroll);
      }
      scrollElRef.current = null;
      unsubscribeState?.();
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
  }, [src, attempt, pageBuffer]);

  // Synchronize external scroll ratio in side-by-side compare mode without feedback loops.
  useEffect(() => {
    if (!syncScrollRatio || status !== "ready") return;
    const scroller = scrollElRef.current;
    if (!scroller) return;
    const maxScroll = scroller.scrollHeight - scroller.clientHeight;
    if (maxScroll <= 1) return;
    const nextTop = Math.min(
      maxScroll,
      Math.max(0, syncScrollRatio.ratio * maxScroll),
    );
    if (Math.abs(scroller.scrollTop - nextTop) < 1) return;
    suppressScrollUntilRef.current = performance.now() + 180;
    scroller.scrollTop = nextTop;
  }, [syncScrollRatio, status]);

  // Synchronize external page jump in side-by-side compare mode.
  useEffect(() => {
    if (!syncPage || status !== "ready") return;
    const viewer = viewerRef.current;
    if (!viewer) return;
    const st = viewer.getState();
    if (st.pageCount <= 0) return;
    const targetPage = Math.min(st.pageCount, Math.max(1, syncPage.page));
    if (st.page === targetPage) return;
    suppressPageUntilRef.current = performance.now() + 260;
    lastReportedPageRef.current = targetPage;
    viewer.setPage(targetPage);
  }, [syncPage, status]);

  // Keep PDF viewer colors & page indicator synced live without reloading the document.
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    patchPdfViewerShadowDom(viewer, resolvedTheme);
  }, [resolvedTheme]);

  if (status === "error") {
    return (
      <div
        className="flex h-full min-h-[360px] w-full flex-1 flex-col items-center justify-center gap-4 bg-card p-8 text-center"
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
    <div
      className="relative h-full min-h-0 w-full flex-1 overflow-hidden bg-card"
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
  );
};

export default PdfPreviewHost;
