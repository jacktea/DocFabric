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

/** 构建受控画板工作台初始化配置：启用适应内容视口，禁用引擎内置保存按钮，跟随主题模式。 */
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
      svgExport: true,
      pngExport: true,
      schemaExport: true,
      sourceEditor: true,
      svgImport: true,
      minimap: true,
    },
  };
}
