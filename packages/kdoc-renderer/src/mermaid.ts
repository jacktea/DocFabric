// Mermaid diagram → SVG rendering helper shared by kdoc-renderer, kdoc-editor,
// admin previews and the published reader.
//
// Primary path: `beautiful-mermaid` renders core diagrams (flowchart, sequence,
// state, class, ER, XY chart) synchronously with zero DOM dependencies and CSS
// variables so SSR, Node tests and browser surfaces share identical markup.
// Progressive browser path: extended Mermaid diagram types (pie, gantt, mindmap,
// gitGraph, timeline, etc.) or syntax variants fall back to `mermaid` dynamically
// in the browser via `attachKdocMermaid` / `renderMermaidInBrowser`.
import { renderMermaidSVG } from "beautiful-mermaid";

export interface MermaidDiagramTypeInfo {
  kind: string;
  labelZh: string;
  labelEn: string;
  coreSupported: boolean;
}

export interface MermaidRenderResult {
  ok: boolean;
  svg: string;
  diagramType: MermaidDiagramTypeInfo;
  pendingBrowser?: boolean;
  error?: string;
}

export interface MermaidPngResult {
  ok: boolean;
  pngBase64: string;
  widthPx: number;
  heightPx: number;
  diagramType: MermaidDiagramTypeInfo;
  error?: string;
}

const MAX_MERMAID_LENGTH = 50_000;

export function canonicalMermaidCode(code: string): string {
  return (typeof code === "string" ? code : "").replace(/\r\n?/g, "\n").trim();
}

export async function hashMermaidCodeSha256(code: string): Promise<string> {
  const canonical = canonicalMermaidCode(code);
  const bytes = new TextEncoder().encode(canonical);
  if (!globalThis.crypto?.subtle) {
    throw new Error("WebCrypto subtle.digest is unavailable");
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

const DIAGRAM_TYPES: ReadonlyArray<{
  pattern: RegExp;
  kind: string;
  labelZh: string;
  labelEn: string;
  coreSupported: boolean;
}> = [
  {
    pattern: /^(?:flowchart|graph)(?:-[a-z]+)?\b/i,
    kind: "flowchart",
    labelZh: "流程图",
    labelEn: "Flowchart",
    coreSupported: true,
  },
  {
    pattern: /^sequenceDiagram\b/i,
    kind: "sequence",
    labelZh: "时序图",
    labelEn: "Sequence Diagram",
    coreSupported: true,
  },
  {
    pattern: /^classDiagram(?:-v2)?\b/i,
    kind: "class",
    labelZh: "类图",
    labelEn: "Class Diagram",
    coreSupported: true,
  },
  {
    pattern: /^stateDiagram(?:-v2)?\b/i,
    kind: "state",
    labelZh: "状态图",
    labelEn: "State Diagram",
    coreSupported: true,
  },
  {
    pattern: /^erDiagram\b/i,
    kind: "er",
    labelZh: "ER 图",
    labelEn: "ER Diagram",
    coreSupported: true,
  },
  {
    pattern: /^xychart(?:-beta)?\b/i,
    kind: "xychart",
    labelZh: "XY 图表",
    labelEn: "XY Chart",
    coreSupported: true,
  },
  {
    pattern: /^gantt\b/i,
    kind: "gantt",
    labelZh: "甘特图",
    labelEn: "Gantt Chart",
    coreSupported: false,
  },
  {
    pattern: /^pie\b/i,
    kind: "pie",
    labelZh: "饼图",
    labelEn: "Pie Chart",
    coreSupported: false,
  },
  {
    pattern: /^mindmap\b/i,
    kind: "mindmap",
    labelZh: "思维导图",
    labelEn: "Mindmap",
    coreSupported: false,
  },
  {
    pattern: /^gitGraph\b/i,
    kind: "gitGraph",
    labelZh: "Git 分支图",
    labelEn: "Git Graph",
    coreSupported: false,
  },
  {
    pattern: /^timeline\b/i,
    kind: "timeline",
    labelZh: "时间线",
    labelEn: "Timeline",
    coreSupported: false,
  },
  {
    pattern: /^journey\b/i,
    kind: "journey",
    labelZh: "用户旅程图",
    labelEn: "User Journey",
    coreSupported: false,
  },
  {
    pattern: /^quadrantChart\b/i,
    kind: "quadrant",
    labelZh: "象限图",
    labelEn: "Quadrant Chart",
    coreSupported: false,
  },
  {
    pattern: /^requirementDiagram\b/i,
    kind: "requirement",
    labelZh: "需求图",
    labelEn: "Requirement Diagram",
    coreSupported: false,
  },
  {
    pattern: /^sankey(?:-beta)?\b/i,
    kind: "sankey",
    labelZh: "桑基图",
    labelEn: "Sankey Diagram",
    coreSupported: false,
  },
  {
    pattern: /^C4(?:Context|Container|Component|Dynamic|Deployment)\b/i,
    kind: "c4",
    labelZh: "C4 架构图",
    labelEn: "C4 Diagram",
    coreSupported: false,
  },
  {
    pattern: /^(?:block-beta|packet-beta|kanban|architecture-beta)\b/i,
    kind: "diagram",
    labelZh: "Mermaid 图表",
    labelEn: "Mermaid Diagram",
    coreSupported: false,
  },
];

function stripMermaidHeaderNoise(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  if (lines[0]?.trim() === "---") {
    i = 1;
    while (i < lines.length && lines[i].trim() !== "---") i += 1;
    if (i < lines.length) i += 1;
  }
  let inInitDirective = false;
  for (; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (inInitDirective) {
      if (trimmed.includes("}%%")) inInitDirective = false;
      continue;
    }
    if (trimmed.startsWith("%%{")) {
      if (!trimmed.includes("}%%")) inInitDirective = true;
      continue;
    }
    if (trimmed.startsWith("%%")) continue;
    return trimmed;
  }
  return "";
}

export function detectMermaidDiagramType(code: string): MermaidDiagramTypeInfo {
  const firstLine = stripMermaidHeaderNoise(
    typeof code === "string" ? code : "",
  );
  for (const entry of DIAGRAM_TYPES) {
    if (entry.pattern.test(firstLine)) {
      return {
        kind: entry.kind,
        labelZh: entry.labelZh,
        labelEn: entry.labelEn,
        coreSupported: entry.coreSupported,
      };
    }
  }
  return {
    kind: "mermaid",
    labelZh: "Mermaid 图表",
    labelEn: "Mermaid Diagram",
    coreSupported: false,
  };
}

function shortCodeHash(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

let svgCounter = 0;

/**
 * Strip remote font `@import`s (offline/air-gap guarantee) and scope SVG `<defs>`
 * marker IDs per diagram instance so multiple charts on one page never collide.
 */
function sanitizeAndScopeSvg(rawSvg: string, scopePrefix: string): string {
  let svg = rawSvg
    .replace(/^\s*@import[^;\n]*;\r?\n?/gim, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "");
  const ids: string[] = [];
  svg = svg.replace(/\bid="([^"]+)"/g, (_match, id: string) => {
    ids.push(id);
    return `id="${scopePrefix}-${id}"`;
  });
  for (const id of ids) {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    svg = svg.replace(
      new RegExp(`url\\(#${escaped}\\)`, "g"),
      `url(#${scopePrefix}-${id})`,
    );
  }
  return svg;
}

/**
 * Synchronous, zero-DOM Mermaid → SVG renderer for core diagram types.
 * Extended diagram types return `pendingBrowser: true` so client hydration or
 * `renderMermaidInBrowser` can upgrade them with official `mermaid`.
 */
export function renderMermaidToHtml(code: string): MermaidRenderResult {
  const source = typeof code === "string" ? code : "";
  const diagramType = detectMermaidDiagramType(source);
  if (!source.trim()) {
    return { ok: true, svg: "", diagramType };
  }
  if (source.length > MAX_MERMAID_LENGTH) {
    return {
      ok: false,
      svg: "",
      diagramType,
      error: `Mermaid 图表源码超出上限（${MAX_MERMAID_LENGTH} 字符）`,
    };
  }
  if (!diagramType.coreSupported && diagramType.kind !== "mermaid") {
    return {
      ok: true,
      svg: "",
      diagramType,
      pendingBrowser: true,
    };
  }
  try {
    const rawSvg = renderMermaidSVG(source, {
      bg: "var(--kdoc-page, #ffffff)",
      fg: "var(--kdoc-text, #263044)",
      line: "var(--kdoc-muted, #64748b)",
      accent: "var(--kdoc-brand, #5540d9)",
      muted: "var(--kdoc-muted, #64748b)",
      surface: "var(--kdoc-container, #f8fafc)",
      border: "var(--kdoc-border, #cbd5e1)",
      font: "var(--kdoc-font, system-ui, -apple-system, sans-serif)",
      transparent: true,
    });
    svgCounter += 1;
    const scope = `km-${shortCodeHash(source)}-${svgCounter}`;
    return {
      ok: true,
      svg: sanitizeAndScopeSvg(rawSvg, scope),
      diagramType,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      svg: "",
      diagramType,
      pendingBrowser: true,
      error: message,
    };
  }
}

let mermaidInitTheme: string | null = null;

async function getBrowserMermaid(dark: boolean) {
  const mod = await import("mermaid");
  const api = mod.default;
  const theme = dark ? "dark" : "default";
  if (mermaidInitTheme !== theme) {
    api.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme,
      fontFamily: "var(--kdoc-font, system-ui, -apple-system, sans-serif)",
    });
    mermaidInitTheme = theme;
  }
  return api;
}

/**
 * Browser-capable Mermaid renderer: uses synchronous `beautiful-mermaid` first,
 * and falls back to official `mermaid.render()` in real browser DOMs for
 * extended diagram types (pie/gantt/mindmap/gitGraph) or complex syntax.
 */
export async function renderMermaidInBrowser(
  code: string,
  options: { dark?: boolean } = {},
): Promise<MermaidRenderResult> {
  const sync = renderMermaidToHtml(code);
  if (sync.ok && sync.svg) {
    return sync;
  }
  const source = typeof code === "string" ? code : "";
  if (!source.trim() || source.length > MAX_MERMAID_LENGTH) {
    return sync;
  }
  if (typeof document === "undefined") {
    return sync;
  }
  try {
    const api = await getBrowserMermaid(Boolean(options.dark));
    svgCounter += 1;
    const renderId = `kdoc-mermaid-svg-${shortCodeHash(source)}-${svgCounter}`;
    const result = await api.render(renderId, source);
    return {
      ok: true,
      svg: result.svg,
      diagramType: sync.diagramType,
      pendingBrowser: false,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      svg: "",
      diagramType: sync.diagramType,
      pendingBrowser: false,
      error: message || sync.error,
    };
  }
}

function isElementDark(el: Element): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement.getAttribute("data-mode") === "dark") {
    return true;
  }
  return Boolean(el.closest('[data-mode="dark"], .dark'));
}

const LIGHT_PRINT_PALETTE = {
  bg: "#ffffff",
  fg: "#1e293b",
  line: "#475569",
  accent: "#1d4ed8",
  muted: "#64748b",
  surface: "#f8fafc",
  border: "#cbd5e1",
  font: "Noto Sans SC, PingFang SC, Microsoft YaHei, system-ui, -apple-system, sans-serif",
  transparent: false,
} as const;

function parsePositiveLength(raw: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith("%")) return null;
  const n = Number.parseFloat(trimmed);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function normalizeSvgForRaster(rawSvg: string): {
  svg: string;
  width: number;
  height: number;
} {
  const doc = new DOMParser().parseFromString(rawSvg, "image/svg+xml");
  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() !== "svg") {
    return { svg: rawSvg, width: 640, height: 360 };
  }
  const vbRaw = (root.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  let width =
    vbRaw.length === 4 && Number.isFinite(vbRaw[2]) && vbRaw[2] > 0
      ? vbRaw[2]
      : (parsePositiveLength(root.getAttribute("width")) ?? 640);
  let height =
    vbRaw.length === 4 && Number.isFinite(vbRaw[3]) && vbRaw[3] > 0
      ? vbRaw[3]
      : (parsePositiveLength(root.getAttribute("height")) ?? 360);
  width = Math.max(1, Math.ceil(width));
  height = Math.max(1, Math.ceil(height));
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));
  const serialized = new XMLSerializer().serializeToString(root);
  return { svg: serialized, width, height };
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function svgToPngBase64(
  rawSvg: string,
  scale: number,
  maxWidthPx: number,
): Promise<{ pngBase64: string; widthPx: number; heightPx: number }> {
  const { svg, width, height } = normalizeSvgForRaster(rawSvg);
  const effectiveScale = Math.max(
    1,
    Math.min(scale, maxWidthPx / Math.max(1, width)),
  );
  const targetW = Math.max(1, Math.round(width * effectiveScale));
  const targetH = Math.max(1, Math.round(height * effectiveScale));
  const img = new Image();
  const dataUrl = `data:image/svg+xml;base64,${encodeUtf8Base64(svg)}`;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () =>
      reject(new Error("Failed to decode Mermaid SVG into image"));
    img.src = dataUrl;
  });
  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D context is unavailable");
  }
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);
  const pngUrl = canvas.toDataURL("image/png");
  const prefix = "data:image/png;base64,";
  if (!pngUrl.startsWith(prefix)) {
    throw new Error("Canvas failed to encode PNG");
  }
  return {
    pngBase64: pngUrl.slice(prefix.length),
    widthPx: targetW,
    heightPx: targetH,
  };
}

/**
 * Browser-only Mermaid → light-theme high-DPI PNG renderer for PDF/Word export.
 */
export async function renderMermaidToPng(
  code: string,
  options: { scale?: number; maxWidthPx?: number } = {},
): Promise<MermaidPngResult> {
  const source = canonicalMermaidCode(code);
  const diagramType = detectMermaidDiagramType(source);
  if (!source) {
    return {
      ok: false,
      pngBase64: "",
      widthPx: 0,
      heightPx: 0,
      diagramType,
      error: "Mermaid diagram source is empty",
    };
  }
  if (source.length > MAX_MERMAID_LENGTH) {
    return {
      ok: false,
      pngBase64: "",
      widthPx: 0,
      heightPx: 0,
      diagramType,
      error: `Mermaid 图表源码超出上限（${MAX_MERMAID_LENGTH} 字符）`,
    };
  }
  if (typeof document === "undefined") {
    return {
      ok: false,
      pngBase64: "",
      widthPx: 0,
      heightPx: 0,
      diagramType,
      error: "Browser DOM is required to rasterize Mermaid PNG",
    };
  }

  let svg = "";
  let syncError: string | undefined;
  if (diagramType.coreSupported || diagramType.kind === "mermaid") {
    try {
      const rawSvg = renderMermaidSVG(source, LIGHT_PRINT_PALETTE);
      svgCounter += 1;
      svg = sanitizeAndScopeSvg(
        rawSvg,
        `km-exp-${shortCodeHash(source)}-${svgCounter}`,
      );
    } catch (err) {
      syncError = err instanceof Error ? err.message : String(err);
    }
  }

  if (!svg) {
    try {
      const api = await getBrowserMermaid(false);
      svgCounter += 1;
      const renderId = `kdoc-mermaid-export-${shortCodeHash(source)}-${svgCounter}`;
      const rendered = await api.render(renderId, source);
      svg = rendered.svg;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        pngBase64: "",
        widthPx: 0,
        heightPx: 0,
        diagramType,
        error: message || syncError || "Mermaid render failed",
      };
    }
  }

  try {
    const scale = options.scale ?? 2;
    const maxWidthPx = options.maxWidthPx ?? 2400;
    const png = await svgToPngBase64(svg, scale, maxWidthPx);
    return {
      ok: true,
      pngBase64: png.pngBase64,
      widthPx: png.widthPx,
      heightPx: png.heightPx,
      diagramType,
    };
  } catch (err) {
    return {
      ok: false,
      pngBase64: "",
      widthPx: 0,
      heightPx: 0,
      diagramType,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Progressively hydrate pending Mermaid blocks (`data-mermaid-pending="true"`)
 * inside a rendered container (reader page, site preview, diff view, full text).
 */
export function attachKdocMermaid(
  root: ParentNode | null | undefined,
  options: { includeEditorNodes?: boolean } = {},
): () => void {
  if (!root || typeof document === "undefined") return () => {};
  const candidates = Array.from(
    root.querySelectorAll<HTMLElement>(
      ".kdoc-mermaid-block[data-mermaid-pending='true']",
    ),
  ).filter(
    (el) =>
      options.includeEditorNodes ||
      !el.classList.contains("kdoc-mermaid-block-editor"),
  );
  if (candidates.length === 0) return () => {};

  let cancelled = false;
  void (async () => {
    for (const el of candidates) {
      if (cancelled || !el.isConnected) return;
      const code = el.getAttribute("data-mermaid-code") ?? "";
      if (!code.trim()) continue;
      const res = await renderMermaidInBrowser(code, {
        dark: isElementDark(el),
      });
      if (cancelled || !el.isConnected) return;
      const renderHost = el.querySelector<HTMLElement>(".kdoc-mermaid-render");
      if (!renderHost) continue;
      if (res.ok && res.svg) {
        renderHost.innerHTML = res.svg;
        el.removeAttribute("data-mermaid-pending");
        el.removeAttribute("data-mermaid-error");
      } else {
        el.removeAttribute("data-mermaid-pending");
        el.setAttribute("data-mermaid-error", "true");
        const errorNode = el.querySelector<HTMLElement>(
          ".kdoc-mermaid-error-msg",
        );
        if (errorNode && res.error) {
          errorNode.textContent = res.error;
          errorNode.hidden = false;
        }
      }
    }
  })();

  return () => {
    cancelled = true;
  };
}
