const MAX_DIMENSION_PX = 16384;
const DEFAULT_WIDTH_PX = 800;
const DEFAULT_HEIGHT_PX = 600;

/** 根据画板最大边动态夹取 PNG 导出缩放倍率，避免超大画布 OOM 或超 8 MiB。 */
export function computePngExportScale(
  widthPx: number,
  heightPx: number,
): number {
  const maxDim = Math.max(widthPx, heightPx, 1);
  return Math.min(2, 2400 / maxDim);
}

/** 从 SVG viewBox 或 width/height 解析像素尺寸，并夹取至服务端契约范围 [1, 16384]。 */
export function parseSvgDimensions(svgText: string): {
  widthPx: number;
  heightPx: number;
} {
  const clampDim = (val: number, fallback: number): number => {
    if (!Number.isFinite(val) || val <= 0) return fallback;
    return Math.min(MAX_DIMENSION_PX, Math.max(1, Math.round(val)));
  };

  const viewBoxMatch =
    /<svg\b[^>]*\bviewBox\s*=\s*["']\s*([-\d.]+)[,\s]+([-\d.]+)[,\s]+([-\d.]+)[,\s]+([-\d.]+)\s*["']/i.exec(
      svgText,
    );
  if (viewBoxMatch) {
    const w = Number.parseFloat(viewBoxMatch[3]);
    const h = Number.parseFloat(viewBoxMatch[4]);
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
      return {
        widthPx: clampDim(w, DEFAULT_WIDTH_PX),
        heightPx: clampDim(h, DEFAULT_HEIGHT_PX),
      };
    }
  }

  const widthMatch = /<svg\b[^>]*\bwidth\s*=\s*["']\s*([\d.]+)/i.exec(svgText);
  const heightMatch = /<svg\b[^>]*\bheight\s*=\s*["']\s*([\d.]+)/i.exec(
    svgText,
  );
  const w = widthMatch ? Number.parseFloat(widthMatch[1]) : NaN;
  const h = heightMatch ? Number.parseFloat(heightMatch[1]) : NaN;

  return {
    widthPx: clampDim(w, DEFAULT_WIDTH_PX),
    heightPx: clampDim(h, DEFAULT_HEIGHT_PX),
  };
}

/** 构建受控画板工作台初始化配置：全屏自定义顶部工具栏，禁用内置下载与模式切换，保留画布与底部撤销重做，跟随主题模式。 */
export function buildDesignerConfig(appearanceMode: "light" | "dark") {
  return {
    initialViewport: "fit-content" as const,
    theme: { mode: appearanceMode },
    features: {
      saveCommand: false,
      modeSwitch: false,
      themeToggle: false,
      decorationPalette: true,
      inspector: true,
      contextualToolbar: true,
      undoRedo: true,
      svgExport: false,
      pngExport: false,
      schemaExport: false,
      sourceEditor: true,
      svgImport: true,
      minimap: true,
    },
  };
}

/** 注入到 @drawing-board/designer Shadow DOM 内的顶部工具栏定制样式。 */
export const DESIGNER_CUSTOM_CHROME_CSS = `
  .shell {
    border: 0 !important;
    border-radius: 0 !important;
  }
  .command-bar {
    gap: 8px;
    padding: 8px 14px;
    background: var(--drawing-board-designer-toolbar-background, var(--db-surface));
  }
  .command-bar [aria-label="History commands"],
  .command-bar .command-title,
  .command-bar [data-command="save-template"],
  .command-bar [data-role="command-download"] {
    display: none !important;
  }
  .docfabric-command-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .docfabric-command-sep {
    display: inline-block;
    width: 1px;
    height: 18px;
    margin: 0 2px;
    background: var(--db-border);
  }
  .command-bar button.docfabric-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: auto;
    height: 30px;
    padding: 0 11px;
    border-radius: 7px;
    font-size: 13px;
    font-weight: 500;
    line-height: 1;
  }
  .command-bar button.docfabric-btn-close {
    border-color: transparent;
    background: transparent;
    color: var(--db-text);
  }
  .command-bar button.docfabric-btn-close:hover:not(:disabled) {
    background: var(--db-surface-secondary, rgba(15, 23, 42, 0.06));
  }
  .command-bar button.docfabric-btn-save {
    border-color: var(--db-accent, #2563eb);
    background: var(--db-accent, #2563eb);
    color: #ffffff;
  }
  .command-bar button.docfabric-btn-save:hover:not(:disabled) {
    border-color: var(--db-accent-strong, #1d4ed8);
    background: var(--db-accent-strong, #1d4ed8);
  }
  .command-bar button.docfabric-btn-save:disabled {
    opacity: 0.55;
    cursor: default;
  }
  .docfabric-dirty-dot {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 500;
    color: var(--db-muted);
    background: var(--db-surface-secondary, rgba(15, 23, 42, 0.05));
  }
`;

export function createDesignerChromeIcon(
  kind: "close" | "save",
): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  if (kind === "close") {
    for (const [x1, y1, x2, y2] of [
      ["18", "6", "6", "18"],
      ["6", "6", "18", "18"],
    ]) {
      const line = document.createElementNS(ns, "line");
      line.setAttribute("x1", x1);
      line.setAttribute("y1", y1);
      line.setAttribute("x2", x2);
      line.setAttribute("y2", y2);
      svg.appendChild(line);
    }
    return svg;
  }

  const path = document.createElementNS(ns, "path");
  path.setAttribute(
    "d",
    "M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z",
  );
  svg.appendChild(path);
  for (const points of ["17 21 17 13 7 13 7 21", "7 3 7 8 15 8"]) {
    const poly = document.createElementNS(ns, "polyline");
    poly.setAttribute("points", points);
    svg.appendChild(poly);
  }
  return svg;
}
