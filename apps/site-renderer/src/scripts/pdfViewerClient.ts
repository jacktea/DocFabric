// Client-only lazy loader for <pdf-viewer> on published PDF file pages.
// Never imported from SSR entrypoints or non-PDF pages.
import type { PdfViewerElement } from "@jacktea/pdf-viewer-component";
import {
  buildReaderPdfViewerConfig,
  resolveReaderPdfJsPaths,
} from "../lib/readerPdfViewer";

const READER_PDF_PATCH_STYLE_ATTR = "data-docfabric-reader-pdf-patch";

const mountedViewers: Array<{ viewer: PdfViewerElement; locale: string }> = [];
let modeObserver: MutationObserver | null = null;

function isReaderDarkMode(): boolean {
  const root = document.documentElement;
  const mode = root.getAttribute("data-mode");
  if (mode === "dark") return true;
  if (mode === "light") return false;
  return (
    root.getAttribute("data-theme") === "dark" ||
    root.getAttribute("data-color-mode") === "dark"
  );
}

function readReaderVar(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return value || fallback;
}

function buildReaderPdfShadowPatchCss(isDark: boolean): string {
  const pillRestBg = isDark
    ? "rgba(30, 41, 59, 0.72)"
    : "rgba(15, 23, 42, 0.36)";
  const pillHoverBg = isDark
    ? "rgba(30, 41, 59, 0.96)"
    : "rgba(15, 23, 42, 0.88)";
  const pillHoverShadow = isDark
    ? "0 6px 18px rgba(0, 0, 0, 0.45)"
    : "0 6px 16px rgba(15, 23, 42, 0.22)";
  const pillText = isDark ? "#f1f5f9" : "#ffffff";
  const pillSubtle = isDark
    ? "rgba(226, 232, 240, 0.78)"
    : "rgba(255, 255, 255, 0.82)";
  const inputFocusBg = isDark
    ? "rgba(241, 245, 249, 0.16)"
    : "rgba(255, 255, 255, 0.2)";

  return `
    /* Collapse the hidden 48px header grid track so the PDF toolbar sits flush
       beneath the document subheader. Use auto so a wrapped narrow-screen
       toolbar never overlaps the top of page 1. */
    .shell {
      grid-template-rows: auto 1fr !important;
    }
    .header-host {
      display: none !important;
    }
    .toolbar-host {
      border-bottom: 1px solid var(--pv-border) !important;
      background: var(--pv-surface) !important;
    }

    /* Translucent pill page indicator (opaque on hover), borderless input. */
    .page-indicator {
      bottom: 20px !important;
      gap: 4px !important;
      padding: 5px 12px !important;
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
    .page-indicator-input {
      width: 28px !important;
      min-width: 22px !important;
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
      text-align: center !important;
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
    }
    .page-indicator-divider {
      padding: 0 2px;
    }
  `;
}

function syncReaderPdfViewerTheme(
  viewer: PdfViewerElement,
  locale: string,
): void {
  const isDark = isReaderDarkMode();
  const mode = isDark ? "dark" : "light";
  if (viewer.getAttribute("theme") !== mode) {
    viewer.setAttribute("theme", mode);
  }

  const page = readReaderVar("--reader-page", isDark ? "#0b0f17" : "#ffffff");
  const stageBg = readReaderVar(
    "--reader-stage-bg",
    isDark ? "#0f141c" : "#f1f4f8",
  );
  const sidebar = readReaderVar(
    "--reader-sidebar",
    isDark ? "#111827" : "#f8fafc",
  );
  const elevated = readReaderVar(
    "--reader-elevated",
    isDark ? "#1e293b" : "#eef2f6",
  );
  const selected = readReaderVar(
    "--reader-selected",
    isDark ? "rgba(96, 165, 250, 0.16)" : "rgba(37, 99, 235, 0.11)",
  );
  const border = readReaderVar(
    "--reader-border",
    isDark ? "#263246" : "#e2e8f0",
  );
  const controlLine = readReaderVar(
    "--reader-control-line",
    isDark ? "#475569" : "#cbd5e1",
  );
  const text = readReaderVar("--reader-text", isDark ? "#f1f5f9" : "#0f172a");
  const secondary = readReaderVar(
    "--reader-secondary",
    isDark ? "#cbd5e1" : "#334155",
  );
  const muted = readReaderVar("--reader-muted", isDark ? "#94a3b8" : "#64748b");
  const brand = readReaderVar("--reader-brand", isDark ? "#60a5fa" : "#2563eb");
  const brandStrong = readReaderVar(
    "--reader-brand-strong",
    isDark ? "#93c5fd" : "#1d4ed8",
  );
  const brandOnSolid = readReaderVar(
    "--reader-brand-on-solid",
    isDark ? "#09111f" : "#ffffff",
  );

  viewer.style.setProperty("--pv-header-height", "0px");
  viewer.style.setProperty("--pv-bg", page);
  viewer.style.setProperty("--pv-canvas-bg", stageBg);
  viewer.style.setProperty("--pv-surface", page);
  viewer.style.setProperty("--pv-surface-2", elevated);
  viewer.style.setProperty("--pv-surface-3", selected);
  viewer.style.setProperty("--pv-card", page);
  viewer.style.setProperty("--pv-sidebar-bg", sidebar);
  viewer.style.setProperty("--pv-border", border);
  viewer.style.setProperty("--pv-border-strong", controlLine);
  viewer.style.setProperty("--pv-text", text);
  viewer.style.setProperty("--pv-muted", muted);
  viewer.style.setProperty("--pv-muted-strong", secondary);
  viewer.style.setProperty("--pv-primary", brand);
  viewer.style.setProperty("--pv-primary-strong", brandStrong);
  viewer.style.setProperty("--pv-primary-contrast", brandOnSolid);

  const shadow = viewer.shadowRoot;
  if (!shadow) return;

  let styleEl = shadow.querySelector<HTMLStyleElement>(
    `style[${READER_PDF_PATCH_STYLE_ATTR}]`,
  );
  const nextCss = buildReaderPdfShadowPatchCss(isDark);
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.setAttribute(READER_PDF_PATCH_STYLE_ATTR, "true");
    styleEl.textContent = nextCss;
    shadow.appendChild(styleEl);
  } else if (styleEl.textContent !== nextCss) {
    styleEl.textContent = nextCss;
  }

  const input = shadow.querySelector<HTMLInputElement>(".page-indicator-input");
  if (input && !input.getAttribute("aria-label")) {
    input.setAttribute(
      "aria-label",
      locale.startsWith("zh") ? "当前页码" : "Current page number",
    );
  }
}

function ensureModeObserver(): void {
  if (modeObserver) return;
  modeObserver = new MutationObserver(() => {
    for (const entry of mountedViewers) {
      if (entry.viewer.isConnected) {
        syncReaderPdfViewerTheme(entry.viewer, entry.locale);
      }
    }
  });
  modeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-mode"],
  });
}

export async function mountReaderPdfViewers(): Promise<void> {
  const hosts = Array.from(
    document.querySelectorAll<HTMLElement>("[data-reader-pdf-viewer]"),
  );
  if (hosts.length === 0) return;

  const mod = await import("@jacktea/pdf-viewer-component");
  const isDark = isReaderDarkMode();
  const primaryColor = readReaderVar(
    "--reader-brand",
    isDark ? "#60a5fa" : "#2563eb",
  );

  for (const host of hosts) {
    if (host.dataset.pdfMounted === "1") continue;
    host.dataset.pdfMounted = "1";
    const src = host.dataset.pdfSrc ?? "";
    const locale = host.dataset.pdfLocale || "zh-CN";
    const baseUrl = host.dataset.pdfBaseUrl || "/";
    const statusEl = host.querySelector<HTMLElement>("[data-pdf-status]");
    const fallbackEl = host.querySelector<HTMLElement>("[data-pdf-fallback]");
    const mountEl = host.querySelector<HTMLElement>("[data-pdf-mount]");
    if (!src || !mountEl) continue;

    // Intercept drag-and-drop in capture phase because upstream ignores
    // features.dragAndDrop: false in onDrop.
    const blockDrop = (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    host.addEventListener("dragover", blockDrop, true);
    host.addEventListener("drop", blockDrop, true);

    try {
      mod.setPdfJsResources(resolveReaderPdfJsPaths(baseUrl));
      mod.definePdfViewer();

      mountEl.replaceChildren();
      const viewer = document.createElement("pdf-viewer") as PdfViewerElement;
      viewer.style.display = "block";
      viewer.style.width = "100%";
      viewer.style.height = "100%";
      viewer.setAttribute("data-testid", "reader-pdf-viewer");
      // Compact mode shrinks the toolbar height, button sizes, and spacing.
      viewer.setAttribute("compact", "");
      viewer.setConfig(
        buildReaderPdfViewerConfig({
          theme: {
            mode: isDark ? "dark" : "light",
            primaryColor,
          },
          locale,
        }),
      );
      mountEl.appendChild(viewer);
      mountedViewers.push({ viewer, locale });
      ensureModeObserver();
      syncReaderPdfViewerTheme(viewer, locale);
      if (viewer.shadowRoot) {
        const observer = new MutationObserver(() =>
          syncReaderPdfViewerTheme(viewer, locale),
        );
        observer.observe(viewer.shadowRoot, { childList: true, subtree: true });
      }

      await viewer.loadDocument({ type: "url", url: src });
      syncReaderPdfViewerTheme(viewer, locale);
      if (statusEl) statusEl.hidden = true;
    } catch {
      if (statusEl) statusEl.hidden = true;
      if (fallbackEl) fallbackEl.hidden = false;
    }
  }
}
