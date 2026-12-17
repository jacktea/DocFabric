// 编辑器统一取色器的纯逻辑与色板（2026-11-05 用户提供的设计规范）。
//
// 合同边界（P2-T033 起）：
// - textStyle.color 与 tableCell.backgroundColor/borderColor 是 6 位 HEX；
// - highlight 可选 attrs.color（6 位 HEX）与 attrs.opacity（1..100）；
// - tableCell/tableHeader 有 backgroundOpacity，表格/单元格有 borderOpacity；
// - 文字颜色本身仍不透明（文字 alpha 会损害可读性，见 Issue 定案）。
// 透明度在持久化层是整数百分比，渲染层统一转 rgba()。
//
// 色板取自用户截图：文字颜色用字母 A 展示，填充/背景用双行圆角色块
// （浅色行 + 深色行），首个"无"用斜杠表示。
//
// P2-T034：合同判定与 CSS 生成已收敛到 @docfabric/kdoc-renderer，
// 这里 re-export 保持既有调用方（编辑器/预览/修订/测试）不变。

import {
  colorWithOpacity,
  cssRgba,
  highlightBackgroundStyle,
  highlightColor,
  isContractColor,
  isContractFontSize,
  isContractOpacity,
} from "@docfabric/kdoc-renderer";

export {
  colorWithOpacity,
  cssRgba,
  highlightBackgroundStyle,
  highlightColor,
  isContractColor,
  isContractFontSize,
  isContractOpacity,
};

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface Hsv {
  h: number;
  s: number;
  v: number;
}

export interface ColorPreset {
  value: string;
  label: string;
}

const byte = (value: number) => Math.max(0, Math.min(255, Math.round(value)));

/** 接受 #rgb / #rrggbb（可省略 #）；非法返回 null。输出总是小写 6 位。 */
export function normalizeHex(input: string): string | null {
  const raw = input.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(raw))
    return `#${raw
      .split("")
      .map((char) => char + char)
      .join("")
      .toLowerCase()}`;
  if (/^[0-9a-fA-F]{6}$/.test(raw)) return `#${raw.toLowerCase()}`;
  return null;
}

export function hexToRgb(input: string): Rgb | null {
  const hex = normalizeHex(input);
  if (!hex) return null;
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

export function rgbToHex({ r, g, b }: Rgb): string {
  return `#${[r, g, b]
    .map((value) => byte(value).toString(16).padStart(2, "0"))
    .join("")}`;
}

/** RGB → HSV（h 0..360，s/v 0..100），供自定义取色面板的渐变坐标使用。 */
export function rgbToHsv({ r, g, b }: Rgb): Hsv {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  let h = 0;
  if (delta !== 0) {
    if (max === rn) h = ((gn - bn) / delta) % 6;
    else if (max === gn) h = (bn - rn) / delta + 2;
    else h = (rn - gn) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  // 保留浮点（组件内只在显示时取整）：取整会造成 HEX → HSV → HEX 的
  // 往返漂移（例如 #1f2937 变 #1f2a38），打开取色面板时颜色就不该自己变。
  return {
    h,
    s: max === 0 ? 0 : (delta / max) * 100,
    v: max * 100,
  };
}

export function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.max(0, Math.min(100, s)) / 100;
  const vn = Math.max(0, Math.min(100, v)) / 100;
  const c = vn * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = vn - c;
  const [r1, g1, b1] =
    hn < 60
      ? [c, x, 0]
      : hn < 120
        ? [x, c, 0]
        : hn < 180
          ? [0, c, x]
          : hn < 240
            ? [0, x, c]
            : hn < 300
              ? [x, 0, c]
              : [c, 0, x];
  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  };
}

export const hexToHsv = (hex: string): Hsv => {
  const rgb = hexToRgb(hex);
  return rgb ? rgbToHsv(rgb) : { h: 0, s: 0, v: 0 };
};

export const hsvToHex = (hsv: Hsv): string => rgbToHex(hsvToRgb(hsv));

/** 文字颜色预设（截图 1 的字母色板）。 */
export const textColorPresets: readonly ColorPreset[] = [
  { value: "#1f2937", label: "深灰" },
  { value: "#9ca3af", label: "浅灰" },
  { value: "#d1d5db", label: "更浅灰" },
  { value: "#7c3aed", label: "紫" },
  { value: "#2563eb", label: "蓝" },
  { value: "#059669", label: "绿" },
  { value: "#d97706", label: "橙" },
  { value: "#b91c1c", label: "红" },
  { value: "#dc2626", label: "深红" },
];

/** 背景/填充浅色行（截图 1 下排与截图 2 上排合并为同一套受控色板）。 */
export const fillLightPresets: readonly ColorPreset[] = [
  { value: "#ffffff", label: "白" },
  { value: "#f3f4f6", label: "浅灰" },
  { value: "#ede9fe", label: "浅紫" },
  { value: "#dbeafe", label: "浅蓝" },
  { value: "#d1fae5", label: "浅绿" },
  { value: "#fef3c7", label: "浅黄" },
  { value: "#ffedd5", label: "浅橙" },
  { value: "#fce7f3", label: "浅粉" },
];

/** 背景/填充深色行。 */
export const fillDarkPresets: readonly ColorPreset[] = [
  { value: "#000000", label: "黑" },
  { value: "#374151", label: "深灰" },
  { value: "#9ca3af", label: "中灰" },
  { value: "#7c3aed", label: "紫" },
  { value: "#2563eb", label: "蓝" },
  { value: "#1d4ed8", label: "深蓝" },
  { value: "#059669", label: "绿" },
  { value: "#d97706", label: "橙" },
  { value: "#dc2626", label: "红" },
];

/** 文字背景预设（浅色行 + 深色行，与单元格底色共用同一套受控色板）。 */
export const highlightPresets: readonly ColorPreset[] = [
  { value: highlightColor, label: "黄色高亮" },
  ...fillLightPresets,
  ...fillDarkPresets,
];

const DANGEROUS_CSS_VALUE =
  /(?:url\s*\(|expression\s*\(|javascript:|vbscript:|-moz-binding|@import)/i;

/**
 * 将粘贴/DOM 中的 CSS 颜色归一化为 KDoc 合同的 6 位小写 HEX（支持 #rgb / #rrggbb / rgb() / rgba()）；
 * 命名颜色（如 red）、CSS 函数与非法值返回 null。
 */
export function parseContractTextColor(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || DANGEROUS_CSS_VALUE.test(trimmed)) return null;
  const hex = normalizeHex(trimmed);
  if (hex) return hex;
  const rgbMatch =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9.]+%?))?\s*\)$/i.exec(
      trimmed,
    );
  if (!rgbMatch) return null;
  const r = Number.parseInt(rgbMatch[1], 10);
  const g = Number.parseInt(rgbMatch[2], 10);
  const b = Number.parseInt(rgbMatch[3], 10);
  if (r > 255 || g > 255 || b > 255) return null;
  if (rgbMatch[4] !== undefined) {
    const alphaRaw = rgbMatch[4];
    const alphaNum = alphaRaw.endsWith("%")
      ? Number.parseFloat(alphaRaw.slice(0, -1)) / 100
      : Number.parseFloat(alphaRaw);
    if (!Number.isFinite(alphaNum) || alphaNum <= 0 || alphaNum > 1) {
      return null;
    }
  }
  return rgbToHex({ r, g, b });
}

/**
 * 将 CSS font-size 归一化为 KDoc 合同允许的整数 px（10..72）；支持 px 与 pt，
 * 超出范围或使用 em/rem/% 等相对单位时返回 null。
 */
export function parseContractFontSize(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || DANGEROUS_CSS_VALUE.test(trimmed)) return null;
  const match = /^([0-9]+(?:\.[0-9]+)?)\s*(px|pt)$/i.exec(trimmed);
  if (!match) return null;
  const num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num)) return null;
  const px =
    match[2].toLowerCase() === "pt"
      ? Math.round((num * 4) / 3)
      : Math.round(num);
  return isContractFontSize(px) ? px : null;
}

/** 从内联 style 字符串提取合法的 KDoc textStyle 属性。 */
export function parseTextStyleCss(cssText: string): {
  color: string | null;
  fontSize: number | null;
} | null {
  let color: string | null = null;
  let fontSize: number | null = null;
  for (const decl of cssText.split(";")) {
    const colon = decl.indexOf(":");
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (prop === "color") {
      const parsed = parseContractTextColor(val);
      if (parsed) color = parsed;
    } else if (prop === "font-size") {
      const parsed = parseContractFontSize(val);
      if (parsed !== null) fontSize = parsed;
    }
  }
  return color !== null || fontSize !== null ? { color, fontSize } : null;
}

/** 从 DOM 元素（兼容真实 HTMLElement.style 与无 DOM 单测 MockElement）解析 textStyle attrs。 */
export function parseTextStyleFromElement(
  element: unknown,
): { color: string | null; fontSize: number | null } | false {
  if (!element || typeof element !== "object") return false;
  const el = element as {
    style?: { color?: string; fontSize?: string };
    getAttribute?: (name: string) => string | null;
  };
  const cssAttr =
    typeof el.getAttribute === "function"
      ? (el.getAttribute("style") ?? "")
      : "";
  const fromCss = cssAttr ? parseTextStyleCss(cssAttr) : null;
  const color =
    (el.style?.color ? parseContractTextColor(el.style.color) : null) ??
    fromCss?.color ??
    null;
  const fontSize =
    (el.style?.fontSize ? parseContractFontSize(el.style.fontSize) : null) ??
    fromCss?.fontSize ??
    null;
  return color !== null || fontSize !== null ? { color, fontSize } : false;
}
