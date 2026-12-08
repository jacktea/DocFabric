// KaTeX 字体注入：Shadow DOM 规范忽略 shadow tree 内的 @font-face，
// 因此 <kdoc-editor> / <kdoc-diff> 在连接到文档时把内嵌 woff2 的 @font-face
// 规则注入宿主 document.head（同一文档只注入一次），shadow tree 内的 KaTeX
// HTML 即可直接使用这些字体。
import { KDOC_KATEX_FONT_FACES_CSS } from "./katexAssets.ts";

export const KDOC_KATEX_FONT_STYLE_ID = "kdoc-katex-font-faces";
export const KDOC_KATEX_FONT_STYLE_ATTR = "data-kdoc-katex-fonts";

/**
 * Inject the embedded KaTeX @font-face rules into `doc` once. Safe to call on
 * every Web Component connect and in environments without a DOM.
 */
export function ensureKdocKatexFonts(doc?: Document | null): void {
  const target = doc ?? (typeof document === "undefined" ? null : document);
  if (!target?.head) return;
  if (target.head.querySelector(`style[${KDOC_KATEX_FONT_STYLE_ATTR}]`)) {
    return;
  }
  const style = target.createElement("style");
  style.id = KDOC_KATEX_FONT_STYLE_ID;
  style.setAttribute(KDOC_KATEX_FONT_STYLE_ATTR, "");
  style.textContent = KDOC_KATEX_FONT_FACES_CSS;
  target.head.append(style);
}
