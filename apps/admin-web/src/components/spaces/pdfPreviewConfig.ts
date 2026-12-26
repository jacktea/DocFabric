import type {
  PdfJsResourceOptions,
  PdfViewerConfig,
} from "@jacktea/pdf-viewer-component";

/**
 * Host shortcuts that must stay owned by the DocFabric admin console even when
 * focus sits inside the <pdf-viewer> Shadow DOM.
 */
export const PDF_VIEWER_IGNORED_SHORTCUTS = [
  "Mod-k",
  "Mod-Shift-k",
  "Mod-Shift-f",
  "Mod-\\",
  "Mod-s",
] as const;

/**
 * Normalize Vite's BASE_URL (e.g. "/" in dev or "/admin/" in embedded builds)
 * into absolute same-origin pdfjs asset paths with no data: URIs or duplicate
 * slashes.
 */
export function resolvePdfJsAssetPaths(baseUrl: string): PdfJsResourceOptions {
  const raw = (baseUrl || "/").trim();
  const withLeading = raw.startsWith("/") ? raw : `/${raw}`;
  const normalized = withLeading.endsWith("/")
    ? withLeading
    : `${withLeading}/`;
  const pdfjsRoot = `${normalized}pdfjs/`;
  return {
    workerSrc: `${pdfjsRoot}pdf.worker.min.mjs`,
    cMapUrl: `${pdfjsRoot}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${pdfjsRoot}standard_fonts/`,
    wasmUrl: `${pdfjsRoot}wasm/`,
  };
}

export interface PurePreviewPdfConfigOptions {
  theme?:
    | "light"
    | "dark"
    | {
        mode: "light" | "dark";
        primaryColor: string;
      };
  locale?: string;
  onHostShortcut?: PdfViewerConfig["onHostShortcut"];
  /** Pre-rendered pages before/after viewport for virtual scrolling (default: 2). */
  pageBuffer?: number;
}

/**
 * Build the Phase 1 pure read-only preview configuration for
 * <pdf-viewer>. Disables annotations, comments, page editing, watermarks,
 * collaboration, local storage persistence, and file-open/save controls while
 * keeping navigation thumbnails/outline, cursor/pan, zoom, fit modes, rotate,
 * fullscreen, info, and download.
 *
 * Note: @jacktea/pdf-viewer-component@0.1.29 does not register built-in
 * "print" or "find" toolbar button keys; those capabilities are not added as
 * unknown keys here.
 */
export function buildPurePreviewPdfConfig(
  options: PurePreviewPdfConfigOptions = {},
): Partial<PdfViewerConfig> {
  return {
    initialMode: "preview",
    persistence: "none",
    collaboration: { enabled: false },
    theme:
      typeof options.theme === "object" && options.theme !== null
        ? options.theme
        : options.theme === "dark"
          ? "dark"
          : "light",
    locale: options.locale ?? "zh-CN",
    ignoredShortcuts: PDF_VIEWER_IGNORED_SHORTCUTS,
    onHostShortcut: options.onHostShortcut,
    features: {
      annotations: false,
      comments: false,
      watermarks: false,
      pageEditing: false,
      history: false,
      export: false,
      dragAndDrop: false,
      thumbnails: true,
      outline: true,
      documentInfo: true,
      zoom: true,
      rotation: true,
      textSelection: true,
      print: true,
      keyboardShortcuts: true,
    },
    ...(options.pageBuffer !== undefined
      ? { rendering: { pageBuffer: options.pageBuffer } }
      : {}),
    layoutMode: {
      layout: "full",
      pageIndicator: {
        items: ["pageNo", "sep", "pageTotal"],
      },
      header: {
        visible: false,
        modes: ["preview"],
      },
      modes: {
        preview: {
          features: {
            annotation: false,
            pageEditing: false,
          },
          toolbar: [
            { key: "sidebar", pos: "left" },
            {
              pos: "center",
              container: "segment",
              children: [
                { key: "select", pos: "center" },
                { key: "pan", pos: "center" },
              ],
            },
            { key: "zoomControls", pos: "center" },
            {
              pos: "center",
              container: "segment",
              children: [
                { key: "fitPage", pos: "center" },
                { key: "fitWidth", pos: "center" },
                { key: "fitActual", pos: "center" },
              ],
            },
            { key: "rotate", pos: "center" },
            { key: "fullScreen", pos: "center" },
            { key: "download", pos: "right" },
            { key: "info", pos: "right" },
          ],
        },
      },
    },
  };
}
