// Pure reader <pdf-viewer> configuration (P2-T174 / ADR-082 §6).
// Keeps zero runtime imports of @jacktea/pdf-viewer-component so SSR bundles
// and node --test never pull the browser viewer into server code.
import type {
  PdfJsResourceOptions,
  PdfViewerConfig,
} from "@jacktea/pdf-viewer-component";

export function resolveReaderPdfJsPaths(baseUrl = "/"): PdfJsResourceOptions {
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

export const READER_PDF_IGNORED_SHORTCUTS = [
  "Mod-k",
  "Mod-Shift-k",
  "Mod-\\",
  "Mod-s",
] as const;

export interface ReaderPdfConfigOptions {
  theme?:
    | "light"
    | "dark"
    | {
        mode: "light" | "dark";
        primaryColor: string;
      };
  locale?: string;
}

/**
 * Pure read-only preview config for published site PDF pages:
 * disables annotations, comments, page editing, watermarks, collaboration,
 * local persistence, export, and drag-and-drop while keeping the compact
 * preview toolbar and floating page indicator.
 */
export function buildReaderPdfViewerConfig(
  options: ReaderPdfConfigOptions = {},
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
    ignoredShortcuts: READER_PDF_IGNORED_SHORTCUTS,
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
            { key: "fullScreen", pos: "right" },
            { key: "info", pos: "right" },
          ],
        },
      },
    },
  };
}
