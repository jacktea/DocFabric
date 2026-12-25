// Client-only lazy loader for <pdf-viewer> on published PDF file pages.
// Never imported from SSR entrypoints or non-PDF pages.
import type { PdfViewerElement } from "@jacktea/pdf-viewer-component";
import {
  buildReaderPdfViewerConfig,
  resolveReaderPdfJsPaths,
} from "../lib/readerPdfViewer";

function patchReaderPdfPageInputA11y(
  viewer: PdfViewerElement,
  isDark: boolean,
  locale: string,
): void {
  const input = viewer.shadowRoot?.querySelector<HTMLInputElement>(
    ".page-indicator-input",
  );
  if (!input) return;
  if (!input.getAttribute("aria-label")) {
    input.setAttribute(
      "aria-label",
      locale.startsWith("zh") ? "当前页码" : "Current page number",
    );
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

export async function mountReaderPdfViewers(): Promise<void> {
  const hosts = Array.from(
    document.querySelectorAll<HTMLElement>("[data-reader-pdf-viewer]"),
  );
  if (hosts.length === 0) return;

  const mod = await import("@jacktea/pdf-viewer-component");
  const isDark =
    document.documentElement.getAttribute("data-theme") === "dark" ||
    document.documentElement.getAttribute("data-color-mode") === "dark";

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

    // Intercept drag-and-drop in capture phase because upstream 0.1.29 ignores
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
          theme: isDark ? "dark" : "light",
          locale,
        }),
      );
      mountEl.appendChild(viewer);
      // Patch upstream 0.1.29 shadow DOM page input for WCAG label + contrast.
      patchReaderPdfPageInputA11y(viewer, isDark, locale);
      if (viewer.shadowRoot) {
        const observer = new MutationObserver(() =>
          patchReaderPdfPageInputA11y(viewer, isDark, locale),
        );
        observer.observe(viewer.shadowRoot, { childList: true, subtree: true });
      }

      await viewer.loadDocument({ type: "url", url: src });
      patchReaderPdfPageInputA11y(viewer, isDark, locale);
      if (statusEl) statusEl.hidden = true;
    } catch {
      if (statusEl) statusEl.hidden = true;
      if (fallbackEl) fallbackEl.hidden = false;
    }
  }
}
