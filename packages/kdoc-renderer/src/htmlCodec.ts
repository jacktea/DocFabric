// Bidirectional HTML <-> KDoc V1 closed-schema codec (ADR-066 §D3).
// Zero React, zero Tiptap runtime dependencies; runs in Node, happy-dom, and browsers.

import {
  isContractBorderStyle,
  isContractBorderWidth,
  isContractColor,
  isContractFontSize,
  isContractOpacity,
  isContractWidth,
  tableSpan,
} from "./contract.ts";
import {
  collectBlockRefs,
  type KdocRenderContext,
  type KdocRenderOptions,
} from "./context.ts";
import {
  parseHtmlDocument,
  type HtmlAstNode,
  type HtmlElementNode,
} from "./htmlParser.ts";
import {
  normalizeKdocNesting,
  type NestingFlattenEvent,
} from "./nestingNormalize.ts";
import { renderKdocHtml } from "./render.ts";
import {
  isSafeExternalImageSrc,
  isSafeRenderImageSrc,
  resolveImageSrcPolicy,
  type KdocImageSourceMode,
  type KdocImageSrcPolicy,
  type KdocResourceAdapter,
} from "./resourceAdapter.ts";
import type { Json, KDocDocument, KDocMark, KDocNode } from "./types.ts";

export type KdocHtmlImportWarningCode =
  | "unsafe_element_stripped"
  | "unsupported_element_unwrapped"
  | "unsupported_style_dropped"
  | "unsafe_href_stripped"
  | "nested_table_flattened"
  | "nested_tabs_flattened"
  | "nested_columns_flattened"
  | "columns_in_table_flattened"
  | "max_nesting_depth_flattened"
  | "image_dropped_asset_only"
  | "image_src_rejected";

export interface KdocHtmlImportWarning {
  code: KdocHtmlImportWarningCode;
  tag?: string;
  detail?: string;
  count: number;
}

export interface HtmlToKdocOptions extends KdocImageSrcPolicy {
  /** 默认 "asset-only"；传入 resourceAdapter 时默认取 resourceAdapter.imageSourceMode ?? "asset-only"。 */
  imageSourceMode?: KdocImageSourceMode;
  resourceAdapter?: KdocResourceAdapter | null;
  /** 确定性块 ID 生成器；缺省使用文档内顺序生成 `b_1`、`b_2`... */
  allocateId?: () => string;
  /** `asset-only` 模式下遇到无 `data-asset-id` 的安全外链图片时通知宿主排队导入。 */
  onExternalImageCandidate?: (candidate: {
    src: string;
    altText?: string;
    blockId: string;
  }) => void;
  allowHttpImages?: boolean;
  allowRelativeImages?: boolean;
  allowSvgImages?: boolean;
  maxInlineImageBytes?: number;
}

export interface HtmlToKdocResult {
  document: KDocDocument;
  warnings: KdocHtmlImportWarning[];
}

export interface KdocToHtmlOptions extends Omit<
  KdocRenderOptions,
  "context" | "imageSourceMode"
> {
  context?: KdocRenderContext;
  resourceAdapter?: KdocResourceAdapter | null;
  imageSourceMode?: KdocImageSourceMode;
  signal?: AbortSignal;
  onRelease?: (release: () => void) => void;
}

export interface KdocToHtmlDetailedResult {
  html: string;
  release: () => void;
}

const KDOC_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const KDOC_HREF_RE =
  /^(?:https?:\/\/[^\s<>"\\]+|mailto:[^\s<>"\\]+|#[A-Za-z0-9][A-Za-z0-9_-]{0,127})$/;
const CODE_LANG_RE = /^[A-Za-z0-9_+.#-]{1,64}$/;

const UNSAFE_STRIPPED_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "optgroup",
  "svg",
  "math",
  "video",
  "audio",
  "canvas",
  "meta",
  "link",
  "base",
  "noscript",
  "template",
  "applet",
  "frame",
  "frameset",
]);

const DOCUMENT_ENVELOPE_TAGS = new Set(["#root", "html", "body"]);

const BLOCK_TAGS = new Set([
  "p",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "aside",
  "details",
  "summary",
  "figure",
  "figcaption",
  "hr",
  "section",
  "article",
  "main",
  "header",
  "footer",
  "nav",
  "address",
  "fieldset",
  "dl",
  "dt",
  "dd",
]);

const INLINE_ONLY_TAGS = new Set([
  "strong",
  "b",
  "em",
  "i",
  "u",
  "ins",
  "s",
  "strike",
  "del",
  "code",
  "mark",
  "a",
  "span",
  "font",
  "br",
  "small",
  "sub",
  "sup",
  "abbr",
  "cite",
  "q",
  "kbd",
  "var",
  "samp",
  "label",
]);

class WarningCollector {
  private entries = new Map<string, KdocHtmlImportWarning>();

  add(code: KdocHtmlImportWarningCode, tag?: string, detail?: string): void {
    const key = `${code}::${tag ?? ""}`;
    const existing = this.entries.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      this.entries.set(key, {
        code,
        ...(tag ? { tag } : {}),
        ...(detail ? { detail } : {}),
        count: 1,
      });
    }
  }

  list(): KdocHtmlImportWarning[] {
    return Array.from(this.entries.values());
  }
}

function classListOf(el: HtmlElementNode): Set<string> {
  const raw = el.attrs.class ?? "";
  return new Set(
    raw
      .split(/\s+/)
      .map((item) => item.trim())
      .filter(Boolean),
  );
}

function hasClass(el: HtmlElementNode, cls: string): boolean {
  return classListOf(el).has(cls);
}

function normalizeSafeHrefLocal(value: string): string | null {
  const normalized = value
    .trim()
    .replace(/^(https?:\/\/|mailto:)/i, (prefix) => prefix.toLowerCase());
  return KDOC_HREF_RE.test(normalized) ? normalized : null;
}

function normalizeCssColor(raw: string): {
  color: string;
  opacity?: number;
} | null {
  const val = raw.trim().toLowerCase();
  if (isContractColor(val)) {
    return { color: val };
  }
  const shortHex = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(val);
  if (shortHex) {
    return {
      color: `#${shortHex[1]}${shortHex[1]}${shortHex[2]}${shortHex[2]}${shortHex[3]}${shortHex[3]}`,
    };
  }
  const rgbMatch =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9.]+%?))?\s*\)$/i.exec(
      val,
    );
  if (rgbMatch) {
    const r = Number.parseInt(rgbMatch[1], 10);
    const g = Number.parseInt(rgbMatch[2], 10);
    const b = Number.parseInt(rgbMatch[3], 10);
    if (r > 255 || g > 255 || b > 255) return null;
    const hex = `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
    if (rgbMatch[4] === undefined) return { color: hex };
    const alphaRaw = rgbMatch[4];
    const alphaNum = alphaRaw.endsWith("%")
      ? Number.parseFloat(alphaRaw.slice(0, -1)) / 100
      : Number.parseFloat(alphaRaw);
    if (!Number.isFinite(alphaNum) || alphaNum < 0 || alphaNum > 1) return null;
    const opacity = Math.round(alphaNum * 100);
    if (opacity === 0) return null;
    return opacity < 100 ? { color: hex, opacity } : { color: hex };
  }
  return null;
}

function parseStyleDeclarations(
  styleAttr: string | undefined,
): Array<[string, string]> {
  if (!styleAttr) return [];
  const pairs: Array<[string, string]> = [];
  for (const rawDecl of styleAttr.split(";")) {
    const trimmed = rawDecl.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const prop = trimmed.slice(0, colon).trim().toLowerCase();
    const value = trimmed.slice(colon + 1).trim();
    if (prop) pairs.push([prop, value]);
  }
  return pairs;
}

function hasDangerousCssValue(value: string): boolean {
  return /(?:url\s*\(|expression\s*\(|javascript:|vbscript:|-moz-binding|@import)/i.test(
    value,
  );
}

function parsePxNumber(raw: string): number | null {
  const m = /^([0-9]+(?:\.[0-9]+)?)\s*(px|pt)?$/i.exec(raw.trim());
  if (!m) return null;
  const num = Number.parseFloat(m[1]);
  if (!Number.isFinite(num)) return null;
  const px =
    m[2]?.toLowerCase() === "pt" ? Math.round((num * 4) / 3) : Math.round(num);
  return px;
}

function parseIndentFromMarginLeft(raw: string): number | null {
  const emMatch = /^([0-9]+(?:\.[0-9]+)?)\s*em$/i.exec(raw.trim());
  if (emMatch) {
    const em = Number.parseFloat(emMatch[1]);
    if (!Number.isFinite(em) || em <= 0) return null;
    const level = Math.round(em / 2);
    return level >= 1 && level <= 6 ? level : null;
  }
  const pxMatch = /^([0-9]+(?:\.[0-9]+)?)\s*px$/i.exec(raw.trim());
  if (pxMatch) {
    const px = Number.parseFloat(pxMatch[1]);
    if (!Number.isFinite(px) || px <= 0) return null;
    const level = Math.round(px / 24);
    return level >= 1 && level <= 6 ? level : null;
  }
  return null;
}

function parseBorderCssValue(raw: string): {
  borderStyle: "none" | "solid" | "dashed" | "dotted";
  borderWidth?: number;
  borderColor?: string;
  borderOpacity?: number;
} | null {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "none" || trimmed === "0") {
    return { borderStyle: "none" };
  }
  const match = /^([0-9]+)\s*px\s+(solid|dashed|dotted)\s+(.+)$/i.exec(
    raw.trim(),
  );
  if (!match) return null;
  const width = Number.parseInt(match[1], 10);
  const style = match[2].toLowerCase();
  const parsedColor = normalizeCssColor(match[3]);
  if (
    !isContractBorderWidth(width) ||
    !isContractBorderStyle(style) ||
    style === "none" ||
    !parsedColor
  ) {
    return null;
  }
  return {
    borderStyle: style,
    borderWidth: width,
    borderColor: parsedColor.color,
    ...(parsedColor.opacity !== undefined &&
    isContractOpacity(parsedColor.opacity)
      ? { borderOpacity: parsedColor.opacity }
      : {}),
  };
}

function checkUnsafeAttributes(
  el: HtmlElementNode,
  warnings: WarningCollector,
): void {
  for (const key of Object.keys(el.attrs)) {
    const lower = key.toLowerCase();
    if (/^on[a-z]/.test(lower) || lower === "srcdoc") {
      warnings.add(
        "unsafe_element_stripped",
        el.tag,
        `Stripped unsafe attribute '${lower}'`,
      );
    }
  }
}

function extractBlockFormatAttrs(
  el: HtmlElementNode,
  warnings: WarningCollector,
): { align?: "left" | "center" | "right" | "justify"; indent?: number } {
  const out: {
    align?: "left" | "center" | "right" | "justify";
    indent?: number;
  } = {};
  const attrAlign = el.attrs.align?.trim().toLowerCase();
  if (
    attrAlign === "left" ||
    attrAlign === "center" ||
    attrAlign === "right" ||
    attrAlign === "justify"
  ) {
    out.align = attrAlign;
  }
  for (const [prop, value] of parseStyleDeclarations(el.attrs.style)) {
    if (hasDangerousCssValue(value)) {
      warnings.add(
        "unsupported_style_dropped",
        el.tag,
        `Dropped unsafe CSS '${prop}'`,
      );
      continue;
    }
    if (prop === "text-align") {
      const aligned = value.trim().toLowerCase();
      if (
        aligned === "left" ||
        aligned === "center" ||
        aligned === "right" ||
        aligned === "justify"
      ) {
        out.align = aligned;
      } else {
        warnings.add(
          "unsupported_style_dropped",
          el.tag,
          `Unsupported text-align '${value}'`,
        );
      }
    } else if (prop === "margin-left" || prop === "padding-left") {
      const indent = parseIndentFromMarginLeft(value);
      if (indent !== null) {
        out.indent = indent;
      } else {
        warnings.add(
          "unsupported_style_dropped",
          el.tag,
          `Unsupported '${prop}'`,
        );
      }
    } else {
      warnings.add(
        "unsupported_style_dropped",
        el.tag,
        `Dropped unsupported style '${prop}'`,
      );
    }
  }
  return out;
}

function extractInlineMarks(
  el: HtmlElementNode,
  warnings: WarningCollector,
): KDocMark[] {
  const marks: KDocMark[] = [];
  const tag = el.tag;
  if (tag === "strong" || tag === "b") marks.push({ type: "bold" });
  else if (tag === "em" || tag === "i") marks.push({ type: "italic" });
  else if (tag === "u" || tag === "ins") marks.push({ type: "underline" });
  else if (tag === "s" || tag === "strike" || tag === "del")
    marks.push({ type: "strike" });
  else if (tag === "code") marks.push({ type: "code" });
  else if (tag === "mark") {
    let highlightAttrs: { color?: string; opacity?: number } | undefined;
    for (const [prop, value] of parseStyleDeclarations(el.attrs.style)) {
      if (hasDangerousCssValue(value)) {
        warnings.add(
          "unsupported_style_dropped",
          tag,
          `Dropped unsafe CSS '${prop}'`,
        );
        continue;
      }
      if (prop === "background-color" || prop === "background") {
        const parsed = normalizeCssColor(value);
        if (parsed) {
          const isDefault =
            parsed.color === "#fef08a" && parsed.opacity === undefined;
          if (!isDefault) {
            highlightAttrs = {
              color: parsed.color,
              ...(parsed.opacity !== undefined
                ? { opacity: parsed.opacity }
                : {}),
            };
          }
        } else {
          warnings.add(
            "unsupported_style_dropped",
            tag,
            `Unsupported mark color '${value}'`,
          );
        }
      } else {
        warnings.add(
          "unsupported_style_dropped",
          tag,
          `Dropped unsupported style '${prop}'`,
        );
      }
    }
    marks.push(
      highlightAttrs
        ? { type: "highlight", attrs: highlightAttrs }
        : { type: "highlight" },
    );
    return marks;
  } else if (tag === "a") {
    const rawHref = el.attrs.href;
    if (rawHref !== undefined) {
      const safe = normalizeSafeHrefLocal(rawHref);
      if (safe) {
        marks.push({ type: "link", attrs: { href: safe } });
      } else {
        warnings.add(
          "unsafe_href_stripped",
          "a",
          `Stripped unsafe href protocol`,
        );
      }
    }
  }

  let textStyleColor: string | undefined;
  let textStyleFontSize: number | undefined;
  let extraHighlight: { color?: string; opacity?: number } | undefined;

  if (tag === "font" && el.attrs.color) {
    const parsed = normalizeCssColor(el.attrs.color);
    if (parsed) textStyleColor = parsed.color;
    else
      warnings.add("unsupported_style_dropped", tag, "Unsupported font color");
  }

  for (const [prop, value] of parseStyleDeclarations(el.attrs.style)) {
    if (hasDangerousCssValue(value)) {
      warnings.add(
        "unsupported_style_dropped",
        tag,
        `Dropped unsafe CSS '${prop}'`,
      );
      continue;
    }
    const lowerVal = value.trim().toLowerCase();
    if (prop === "font-weight") {
      if (/^(?:bold|bolder|[6-9]00)$/.test(lowerVal)) {
        marks.push({ type: "bold" });
      } else if (!/^(?:normal|lighter|[1-5]00|inherit)$/.test(lowerVal)) {
        warnings.add(
          "unsupported_style_dropped",
          tag,
          `Unsupported font-weight '${value}'`,
        );
      }
    } else if (prop === "font-style") {
      if (lowerVal === "italic" || lowerVal === "oblique") {
        marks.push({ type: "italic" });
      } else if (lowerVal !== "normal" && lowerVal !== "inherit") {
        warnings.add(
          "unsupported_style_dropped",
          tag,
          `Unsupported font-style '${value}'`,
        );
      }
    } else if (prop === "text-decoration" || prop === "text-decoration-line") {
      let recognized = false;
      if (lowerVal.includes("underline")) {
        marks.push({ type: "underline" });
        recognized = true;
      }
      if (lowerVal.includes("line-through")) {
        marks.push({ type: "strike" });
        recognized = true;
      }
      if (!recognized && lowerVal !== "none" && lowerVal !== "inherit") {
        warnings.add(
          "unsupported_style_dropped",
          tag,
          `Unsupported text-decoration '${value}'`,
        );
      }
    } else if (prop === "color") {
      const parsed = normalizeCssColor(value);
      if (parsed) {
        textStyleColor = parsed.color;
      } else {
        warnings.add(
          "unsupported_style_dropped",
          tag,
          `Unsupported color '${value}'`,
        );
      }
    } else if (prop === "font-size") {
      const px = parsePxNumber(value);
      if (px !== null && isContractFontSize(px)) {
        textStyleFontSize = px;
      } else {
        warnings.add(
          "unsupported_style_dropped",
          tag,
          `Out-of-range or unsupported font-size '${value}'`,
        );
      }
    } else if (prop === "background-color") {
      const parsed = normalizeCssColor(value);
      if (parsed) {
        extraHighlight = {
          color: parsed.color,
          ...(parsed.opacity !== undefined ? { opacity: parsed.opacity } : {}),
        };
      } else {
        warnings.add(
          "unsupported_style_dropped",
          tag,
          `Unsupported background-color '${value}'`,
        );
      }
    } else {
      warnings.add(
        "unsupported_style_dropped",
        tag,
        `Dropped unsupported style '${prop}'`,
      );
    }
  }

  if (textStyleColor !== undefined || textStyleFontSize !== undefined) {
    marks.push({
      type: "textStyle",
      attrs: {
        ...(textStyleColor !== undefined ? { color: textStyleColor } : {}),
        ...(textStyleFontSize !== undefined
          ? { fontSize: textStyleFontSize }
          : {}),
      },
    });
  }
  if (extraHighlight) {
    marks.push({ type: "highlight", attrs: extraHighlight });
  }
  return marks;
}

function mergeMarks(
  existing: readonly KDocMark[],
  added: readonly KDocMark[],
): KDocMark[] {
  const out = [...existing];
  for (const mark of added) {
    const idx = out.findIndex((item) => item.type === mark.type);
    if (idx === -1) {
      out.push(mark);
    } else if (mark.type === "textStyle") {
      out[idx] = {
        type: "textStyle",
        attrs: {
          ...(out[idx].attrs ?? {}),
          ...(mark.attrs ?? {}),
        },
      };
    } else {
      out[idx] = mark;
    }
  }
  return out;
}

function marksEqual(
  a: readonly KDocMark[] | undefined,
  b: readonly KDocMark[] | undefined,
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

function normalizeInlineNodes(nodes: KDocNode[]): KDocNode[] {
  const merged: KDocNode[] = [];
  for (const node of nodes) {
    if (node.type === "text") {
      if (!node.text) continue;
      const last = merged[merged.length - 1];
      if (last && last.type === "text" && marksEqual(last.marks, node.marks)) {
        last.text = `${last.text ?? ""}${node.text}`;
      } else {
        merged.push(
          node.marks?.length
            ? { type: "text", text: node.text, marks: node.marks }
            : { type: "text", text: node.text },
        );
      }
    } else {
      merged.push(node);
    }
  }
  // Trim leading/trailing collapsible spaces on first/last text nodes of a block
  if (merged.length > 0 && merged[0].type === "text" && merged[0].text) {
    const trimmed = merged[0].text.replace(/^[ \t\r\n]+/, "");
    if (!trimmed) merged.shift();
    else merged[0] = { ...merged[0], text: trimmed };
  }
  if (
    merged.length > 0 &&
    merged[merged.length - 1].type === "text" &&
    merged[merged.length - 1].text
  ) {
    const last = merged[merged.length - 1];
    const trimmed = (last.text ?? "").replace(/[ \t\r\n]+$/, "");
    if (!trimmed) merged.pop();
    else merged[merged.length - 1] = { ...last, text: trimmed };
  }
  return merged;
}

function collapseHtmlWhitespace(raw: string): string {
  return raw.replace(/[ \t\r\n]+/g, " ");
}

function plainTextOfAst(node: HtmlAstNode): string {
  if (node.kind === "text") return node.text;
  if (node.tag === "br") return "\n";
  return node.children.map(plainTextOfAst).join("");
}

function hasBlockElementChild(el: HtmlElementNode): boolean {
  return el.children.some(
    (child) =>
      child.kind === "element" &&
      (BLOCK_TAGS.has(child.tag) ||
        child.tag === "img" ||
        hasBlockElementChild(child)),
  );
}

function firstSrcsetUrl(srcset: string): string {
  const first = srcset.split(",")[0]?.trim() ?? "";
  return first.split(/\s+/)[0]?.trim() ?? "";
}

function pickRawImageCandidate(el: HtmlElementNode): string | null {
  const rawSrc = (el.attrs.src ?? "").trim();
  const lazy =
    (el.attrs["data-src"] ?? "").trim() ||
    (el.attrs["data-original"] ?? "").trim() ||
    (el.attrs["data-actualsrc"] ?? "").trim() ||
    (el.attrs["data-lazy-src"] ?? "").trim();
  const isSpacer =
    rawSrc.length > 0 &&
    rawSrc.length < 256 &&
    (rawSrc.toLowerCase().startsWith("data:image/gif") ||
      rawSrc.toLowerCase().startsWith("data:image/svg+xml"));
  const candidate = !rawSrc || (isSpacer && lazy) ? lazy || rawSrc : rawSrc;
  if (candidate) return candidate;
  const srcset = (el.attrs.srcset ?? "").trim();
  if (srcset) return firstSrcsetUrl(srcset) || null;
  return null;
}

function parseImageSizeValue(
  attrVal: string | undefined,
  styleVal: string | undefined,
): number | undefined {
  if (styleVal) {
    const px = parsePxNumber(styleVal);
    if (px !== null && isContractWidth(px)) return px;
  }
  if (attrVal) {
    const num = Number.parseInt(attrVal.trim(), 10);
    if (Number.isInteger(num) && isContractWidth(num)) return num;
  }
  return undefined;
}

function isCheckboxInput(el: HtmlElementNode): boolean {
  return (
    el.tag === "input" &&
    (el.attrs.type ?? "").trim().toLowerCase() === "checkbox"
  );
}

function isTaskListElement(el: HtmlElementNode): boolean {
  if (el.tag !== "ul") return false;
  if (hasClass(el, "kdoc-tasklist") || el.attrs["data-type"] === "taskList") {
    return true;
  }
  const listItems = el.children.filter(
    (child): child is HtmlElementNode =>
      child.kind === "element" && child.tag === "li",
  );
  if (listItems.length === 0) return false;
  return listItems.every(
    (li) =>
      li.attrs["data-type"] === "taskItem" ||
      hasClass(li, "kdoc-task") ||
      findLeadingCheckbox(li) !== null,
  );
}

function findLeadingCheckbox(el: HtmlElementNode): HtmlElementNode | null {
  for (const child of el.children) {
    if (child.kind === "text") {
      if (child.text.trim() === "") continue;
      return null;
    }
    if (isCheckboxInput(child)) return child;
    if (child.tag === "p" || child.tag === "div" || child.tag === "label") {
      const nested = findLeadingCheckbox(child);
      if (nested) return nested;
    }
    return null;
  }
  return null;
}

function stripLeadingCheckbox(nodes: HtmlAstNode[]): {
  nodes: HtmlAstNode[];
  checked: boolean;
} {
  let checked = false;
  let removed = false;
  const filterChildren = (list: HtmlAstNode[]): HtmlAstNode[] => {
    const out: HtmlAstNode[] = [];
    for (const item of list) {
      if (!removed && item.kind === "element") {
        if (isCheckboxInput(item)) {
          removed = true;
          checked = "checked" in item.attrs;
          continue;
        }
        if (item.tag === "p" || item.tag === "div" || item.tag === "label") {
          const inner = filterChildren(item.children);
          if (removed) {
            if (inner.length > 0) {
              out.push({ ...item, children: inner });
            }
            continue;
          }
        }
      }
      out.push(item);
    }
    return out;
  };
  return { nodes: filterChildren(nodes), checked };
}

/**
 * 将整篇 HTML 文档解析为封闭 Schema 的合法 KDoc V1 文档，并产出结构化降级告警。
 * 任意输入均不抛出未捕获异常；非法/危险标签与协议自动剥离并记录 `KdocHtmlImportWarning`。
 */
export function htmlToKdoc(
  rawHtml: string,
  options: HtmlToKdocOptions = {},
): HtmlToKdocResult {
  const warnings = new WarningCollector();
  const imageSourceMode: KdocImageSourceMode =
    options.imageSourceMode ??
    options.resourceAdapter?.imageSourceMode ??
    "asset-only";
  const usedIds = new Set<string>();
  let seq = 0;
  const allocNextId = (): string => {
    if (options.allocateId) {
      for (let attempt = 0; attempt < 32; attempt += 1) {
        const candidate = options.allocateId();
        if (KDOC_ID_RE.test(candidate) && !usedIds.has(candidate)) {
          usedIds.add(candidate);
          return candidate;
        }
      }
    }
    do {
      seq += 1;
    } while (usedIds.has(`b_${seq}`));
    const id = `b_${seq}`;
    usedIds.add(id);
    return id;
  };

  const claimId = (el?: HtmlElementNode): string => {
    const dataBlockId = el?.attrs["data-block-id"]?.trim();
    if (
      dataBlockId &&
      KDOC_ID_RE.test(dataBlockId) &&
      !usedIds.has(dataBlockId)
    ) {
      usedIds.add(dataBlockId);
      return dataBlockId;
    }
    const rawId = el?.attrs.id?.trim();
    if (rawId && KDOC_ID_RE.test(rawId) && !usedIds.has(rawId)) {
      usedIds.add(rawId);
      return rawId;
    }
    return allocNextId();
  };

  const parseImageElement = (
    imgEl: HtmlElementNode,
    wrapperFigure?: HtmlElementNode,
    fallbackCaption?: string,
  ): KDocNode | null => {
    checkUnsafeAttributes(imgEl, warnings);
    const assetIdAttr = imgEl.attrs["data-asset-id"]?.trim();
    const hasValidAssetId = Boolean(
      assetIdAttr && KDOC_ID_RE.test(assetIdAttr),
    );
    const rawSrc = pickRawImageCandidate(imgEl);
    const hasAltAttr = "alt" in imgEl.attrs;
    const altText = hasAltAttr
      ? imgEl.attrs.alt
      : fallbackCaption !== undefined
        ? fallbackCaption
        : undefined;

    let styleWidth: string | undefined;
    let styleHeight: string | undefined;
    for (const [prop, val] of parseStyleDeclarations(imgEl.attrs.style)) {
      if (hasDangerousCssValue(val)) {
        warnings.add(
          "unsupported_style_dropped",
          "img",
          `Dropped unsafe CSS '${prop}'`,
        );
        continue;
      }
      if (prop === "width") styleWidth = val;
      else if (prop === "height") styleHeight = val;
      else if (prop === "aspect-ratio") {
        // 编辑器 ImageNodeView 内联兼容属性，忽略即可
      } else {
        warnings.add(
          "unsupported_style_dropped",
          "img",
          `Dropped unsupported style '${prop}'`,
        );
      }
    }
    const width = parseImageSizeValue(imgEl.attrs.width, styleWidth);
    const height = parseImageSizeValue(imgEl.attrs.height, styleHeight);

    let align: "left" | "center" | "right" | undefined;
    const rawAlign = (imgEl.attrs["data-align"] ?? imgEl.attrs.align ?? "")
      .trim()
      .toLowerCase();
    if (rawAlign === "center" || rawAlign === "right") align = rawAlign;
    if (wrapperFigure) {
      for (const [prop, val] of parseStyleDeclarations(
        wrapperFigure.attrs.style,
      )) {
        if (hasDangerousCssValue(val)) {
          warnings.add(
            "unsupported_style_dropped",
            "figure",
            `Dropped unsafe CSS '${prop}'`,
          );
          continue;
        }
        if (prop === "text-align") {
          const a = val.trim().toLowerCase();
          if (a === "center" || a === "right") align = a;
        } else {
          warnings.add(
            "unsupported_style_dropped",
            "figure",
            `Dropped unsupported style '${prop}'`,
          );
        }
      }
    }

    const blockId = claimId(wrapperFigure ?? imgEl);

    if (imageSourceMode === "asset-only") {
      if (hasValidAssetId && assetIdAttr) {
        return {
          type: "image",
          id: blockId,
          attrs: {
            assetId: assetIdAttr,
            ...(altText !== undefined ? { altText } : {}),
            ...(width !== undefined ? { width } : {}),
            ...(height !== undefined ? { height } : {}),
            ...(align !== undefined ? { align } : {}),
          },
        };
      }
      const safeCandidate = rawSrc
        ? isSafeExternalImageSrc(rawSrc, {
            allowHttp: options.allowHttpImages,
            allowRelative: options.allowRelativeImages,
            allowDataUrl: true,
            allowSvg: options.allowSvgImages,
            maxDataBytes: options.maxInlineImageBytes,
            ...resolveImageSrcPolicy(options, options.resourceAdapter),
          })
        : null;
      if (rawSrc && !safeCandidate) {
        warnings.add(
          "image_src_rejected",
          "img",
          "Rejected unsafe or disallowed image src",
        );
      } else {
        if (safeCandidate && options.onExternalImageCandidate) {
          options.onExternalImageCandidate({
            src: safeCandidate,
            ...(altText !== undefined ? { altText } : {}),
            blockId,
          });
        }
        warnings.add(
          "image_dropped_asset_only",
          "img",
          "Image without data-asset-id was dropped in asset-only mode",
        );
      }
      return null;
    }

    // external-allowed mode
    if (hasValidAssetId && assetIdAttr) {
      const safeSrc = rawSrc
        ? isSafeExternalImageSrc(rawSrc, {
            allowHttp: options.allowHttpImages,
            allowRelative: options.allowRelativeImages,
            allowDataUrl: true,
            allowSvg: options.allowSvgImages,
            maxDataBytes: options.maxInlineImageBytes,
            ...resolveImageSrcPolicy(options, options.resourceAdapter),
          })
        : null;
      return {
        type: "image",
        id: blockId,
        attrs: {
          assetId: assetIdAttr,
          ...(safeSrc ? { src: safeSrc } : {}),
          ...(altText !== undefined ? { altText } : {}),
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
          ...(align !== undefined ? { align } : {}),
        },
      };
    }

    if (!rawSrc) {
      warnings.add("image_src_rejected", "img", "Missing image src");
      return null;
    }
    const safeSrc = isSafeExternalImageSrc(rawSrc, {
      allowHttp: options.allowHttpImages,
      allowRelative: options.allowRelativeImages,
      allowDataUrl: true,
      allowSvg: options.allowSvgImages,
      maxDataBytes: options.maxInlineImageBytes,
      ...resolveImageSrcPolicy(options, options.resourceAdapter),
    });
    if (!safeSrc) {
      warnings.add(
        "image_src_rejected",
        "img",
        "Rejected unsafe or disallowed external image src",
      );
      return null;
    }

    return {
      type: "image",
      id: blockId,
      attrs: {
        src: safeSrc,
        ...(altText !== undefined ? { altText } : {}),
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        ...(align !== undefined ? { align } : {}),
      },
    };
  };

  type Segment =
    { kind: "inline"; nodes: KDocNode[] } | { kind: "block"; node: KDocNode };

  const collectInlineOrBlocks = (
    nodes: readonly HtmlAstNode[],
    activeMarks: readonly KDocMark[],
  ): Segment[] => {
    const segments: Segment[] = [];
    const pushInline = (inlines: KDocNode[]) => {
      if (inlines.length === 0) return;
      const last = segments[segments.length - 1];
      if (last && last.kind === "inline") {
        last.nodes.push(...inlines);
      } else {
        segments.push({ kind: "inline", nodes: [...inlines] });
      }
    };
    const pushBlock = (block: KDocNode) => {
      segments.push({ kind: "block", node: block });
    };

    for (const child of nodes) {
      if (child.kind === "text") {
        const text = collapseHtmlWhitespace(child.text);
        if (text) {
          pushInline([
            activeMarks.length
              ? { type: "text", text, marks: [...activeMarks] }
              : { type: "text", text },
          ]);
        }
        continue;
      }

      const tag = child.tag;
      if (tag === "head") {
        // Drop document <head>, but still report unsafe <script>/<style> if present?
        // Actually strip <head> quietly unless <script> is inside? Spec says <style>/<script>/<meta>/<link>/<base> are stripped.
        for (const headChild of child.children) {
          if (
            headChild.kind === "element" &&
            UNSAFE_STRIPPED_TAGS.has(headChild.tag)
          ) {
            if (
              headChild.tag === "meta" ||
              headChild.tag === "link" ||
              headChild.tag === "base" ||
              headChild.tag === "style"
            ) {
              // Inside <head>, <title>/<meta>/<link> are normal document metadata; only report <script> inside <head> as unsafe!
              continue;
            }
            warnings.add(
              "unsafe_element_stripped",
              headChild.tag,
              `Stripped unsafe element <${headChild.tag}>`,
            );
          }
        }
        continue;
      }

      if (tag === "img") {
        const imgNode = parseImageElement(child);
        if (imgNode) pushBlock(imgNode);
        continue;
      }

      if (tag === "br") {
        pushInline([{ type: "hardBreak" }]);
        continue;
      }

      // Decorative heading numbering span emitted by kdoc-renderer
      if (tag === "span" && hasClass(child, "kdoc-heading-number")) {
        continue;
      }

      // Inline KaTeX math emitted by kdoc-renderer
      if (tag === "span" && hasClass(child, "kdoc-math-inline")) {
        const latex = child.attrs["data-latex"] ?? "";
        if (latex.length >= 1) {
          pushInline([{ type: "inlineMath", attrs: { latex } }]);
        }
        continue;
      }

      if (tag === "span" && hasClass(child, "kdoc-mention")) {
        const userId = child.attrs["data-user-id"]?.trim();
        if (userId && KDOC_ID_RE.test(userId)) {
          pushInline([{ type: "mention", attrs: { userId } }]);
        } else {
          pushInline([{ type: "text", text: "@" }]);
        }
        continue;
      }

      if (UNSAFE_STRIPPED_TAGS.has(tag)) {
        warnings.add(
          "unsafe_element_stripped",
          tag,
          `Stripped unsafe element <${tag}>`,
        );
        continue;
      }

      if (DOCUMENT_ENVELOPE_TAGS.has(tag)) {
        const inner = collectInlineOrBlocks(child.children, activeMarks);
        for (const seg of inner) {
          if (seg.kind === "inline") pushInline(seg.nodes);
          else pushBlock(seg.node);
        }
        continue;
      }

      if (INLINE_ONLY_TAGS.has(tag)) {
        checkUnsafeAttributes(child, warnings);
        const addedMarks = extractInlineMarks(child, warnings);
        const nextMarks = mergeMarks(activeMarks, addedMarks);
        const inner = collectInlineOrBlocks(child.children, nextMarks);
        for (const seg of inner) {
          if (seg.kind === "inline") pushInline(seg.nodes);
          else pushBlock(seg.node);
        }
        continue;
      }

      if (BLOCK_TAGS.has(tag)) {
        for (const block of parseBlockElement(child)) {
          pushBlock(block);
        }
        continue;
      }

      // Unknown / custom / deprecated HTML tag: unwrap content & emit warning
      checkUnsafeAttributes(child, warnings);
      warnings.add(
        "unsupported_element_unwrapped",
        tag,
        `Unwrapped unsupported element <${tag}>`,
      );
      const inner = collectInlineOrBlocks(child.children, activeMarks);
      for (const seg of inner) {
        if (seg.kind === "inline") pushInline(seg.nodes);
        else pushBlock(seg.node);
      }
    }

    return segments;
  };

  const segmentsToBlocks = (
    segments: Segment[],
    defaultFormat?: {
      align?: "left" | "center" | "right" | "justify";
      indent?: number;
    },
  ): KDocNode[] => {
    const blocks: KDocNode[] = [];
    for (const seg of segments) {
      if (seg.kind === "block") {
        blocks.push(seg.node);
      } else {
        const inlines = normalizeInlineNodes(seg.nodes);
        if (inlines.length === 0) continue;
        const p: KDocNode = {
          type: "paragraph",
          id: allocNextId(),
          ...(defaultFormat && (defaultFormat.align || defaultFormat.indent)
            ? {
                attrs: {
                  ...(defaultFormat.align
                    ? { align: defaultFormat.align }
                    : {}),
                  ...(defaultFormat.indent
                    ? { indent: defaultFormat.indent }
                    : {}),
                },
              }
            : {}),
          content: inlines,
        };
        blocks.push(p);
      }
    }
    return blocks;
  };

  const parseChildBlocks = (
    nodes: readonly HtmlAstNode[],
    defaultFormat?: {
      align?: "left" | "center" | "right" | "justify";
      indent?: number;
    },
  ): KDocNode[] => {
    return segmentsToBlocks(collectInlineOrBlocks(nodes, []), defaultFormat);
  };

  const parseListItemElement = (
    li: HtmlElementNode,
    isTask: boolean,
  ): KDocNode => {
    checkUnsafeAttributes(li, warnings);
    let checked = li.attrs["data-checked"] === "true";
    let bodyNodes: HtmlAstNode[] = li.children;
    if (isTask) {
      const stripped = stripLeadingCheckbox(li.children);
      if (stripped.checked) checked = true;
      // Unwrap .kdoc-task-body if present
      bodyNodes = stripped.nodes.flatMap((child) => {
        if (
          child.kind === "element" &&
          child.tag === "div" &&
          hasClass(child, "kdoc-task-body")
        ) {
          return child.children;
        }
        return [child];
      });
    }
    const content = parseChildBlocks(bodyNodes);
    const safeContent =
      content.length > 0
        ? content
        : [{ type: "paragraph", id: allocNextId(), content: [] }];
    return isTask
      ? {
          type: "taskItem",
          id: claimId(li),
          attrs: { checked },
          content: safeContent,
        }
      : {
          type: "listItem",
          id: claimId(li),
          content: safeContent,
        };
  };

  const parseTableElement = (tableEl: HtmlElementNode): KDocNode | null => {
    checkUnsafeAttributes(tableEl, warnings);
    const tableAttrs: Record<string, Json> = {};
    for (const [prop, val] of parseStyleDeclarations(tableEl.attrs.style)) {
      if (hasDangerousCssValue(val)) {
        warnings.add(
          "unsupported_style_dropped",
          "table",
          `Dropped unsafe CSS '${prop}'`,
        );
        continue;
      }
      if (prop === "width") {
        // tableWidthStyle emitted by render.ts; column widths come from colgroup/cells
      } else if (prop === "border") {
        const parsedBorder = parseBorderCssValue(val);
        if (parsedBorder) {
          Object.assign(tableAttrs, parsedBorder);
        } else {
          warnings.add(
            "unsupported_style_dropped",
            "table",
            `Unsupported table border '${val}'`,
          );
        }
      } else {
        warnings.add(
          "unsupported_style_dropped",
          "table",
          `Dropped unsupported style '${prop}'`,
        );
      }
    }

    const colWidths: Array<number | null> = [];
    const trElements: HtmlElementNode[] = [];
    for (const child of tableEl.children) {
      if (child.kind !== "element") continue;
      if (child.tag === "colgroup") {
        for (const col of child.children) {
          if (col.kind === "element" && col.tag === "col") {
            let colW: number | null = null;
            for (const [prop, val] of parseStyleDeclarations(col.attrs.style)) {
              if (prop === "width") {
                const px = parsePxNumber(val);
                if (px !== null && isContractWidth(px)) colW = px;
              }
            }
            colWidths.push(colW);
          }
        }
      } else if (
        child.tag === "thead" ||
        child.tag === "tbody" ||
        child.tag === "tfoot"
      ) {
        checkUnsafeAttributes(child, warnings);
        for (const row of child.children) {
          if (row.kind === "element" && row.tag === "tr") {
            trElements.push(row);
          }
        }
      } else if (child.tag === "tr") {
        trElements.push(child);
      }
    }

    const occupied = new Set<string>();
    const rows: KDocNode[] = [];
    for (let rowIndex = 0; rowIndex < trElements.length; rowIndex += 1) {
      const tr = trElements[rowIndex];
      checkUnsafeAttributes(tr, warnings);
      let colCursor = 0;
      const cells: KDocNode[] = [];

      for (const cellChild of tr.children) {
        if (
          cellChild.kind !== "element" ||
          (cellChild.tag !== "td" && cellChild.tag !== "th")
        ) {
          continue;
        }
        checkUnsafeAttributes(cellChild, warnings);
        while (occupied.has(`${rowIndex}:${colCursor}`)) {
          colCursor += 1;
        }
        const colspanRaw = Number.parseInt(cellChild.attrs.colspan ?? "", 10);
        const rowspanRaw = Number.parseInt(cellChild.attrs.rowspan ?? "", 10);
        const colspan = tableSpan(colspanRaw) ?? 1;
        const rowspan = tableSpan(rowspanRaw) ?? 1;
        for (let dr = 0; dr < rowspan; dr += 1) {
          for (let dc = 0; dc < colspan; dc += 1) {
            occupied.add(`${rowIndex + dr}:${colCursor + dc}`);
          }
        }

        const cellAttrs: Record<string, Json> = {};
        if (colspan > 1) cellAttrs.colspan = colspan;
        if (rowspan > 1) cellAttrs.rowspan = rowspan;

        let cellAlign: "left" | "center" | "right" | "justify" | undefined;
        const attrAlign = cellChild.attrs.align?.trim().toLowerCase();
        if (
          attrAlign === "left" ||
          attrAlign === "center" ||
          attrAlign === "right" ||
          attrAlign === "justify"
        ) {
          cellAlign = attrAlign;
        }

        let explicitCellWidth: number | undefined;
        for (const [prop, val] of parseStyleDeclarations(
          cellChild.attrs.style,
        )) {
          if (hasDangerousCssValue(val)) {
            warnings.add(
              "unsupported_style_dropped",
              cellChild.tag,
              `Dropped unsafe CSS '${prop}'`,
            );
            continue;
          }
          if (prop === "background-color") {
            const parsedBg = normalizeCssColor(val);
            if (parsedBg) {
              cellAttrs.backgroundColor = parsedBg.color;
              if (
                parsedBg.opacity !== undefined &&
                isContractOpacity(parsedBg.opacity)
              ) {
                cellAttrs.backgroundOpacity = parsedBg.opacity;
              }
            } else {
              warnings.add(
                "unsupported_style_dropped",
                cellChild.tag,
                `Unsupported background-color '${val}'`,
              );
            }
          } else if (prop === "border") {
            const parsedBorder = parseBorderCssValue(val);
            if (parsedBorder) {
              Object.assign(cellAttrs, parsedBorder);
            } else {
              warnings.add(
                "unsupported_style_dropped",
                cellChild.tag,
                `Unsupported cell border '${val}'`,
              );
            }
          } else if (prop === "width") {
            const px = parsePxNumber(val);
            if (px !== null && isContractWidth(px)) explicitCellWidth = px;
          } else if (prop === "text-align") {
            const aligned = val.trim().toLowerCase();
            if (
              aligned === "left" ||
              aligned === "center" ||
              aligned === "right" ||
              aligned === "justify"
            ) {
              cellAlign = aligned;
            }
          } else {
            warnings.add(
              "unsupported_style_dropped",
              cellChild.tag,
              `Dropped unsupported style '${prop}'`,
            );
          }
        }

        if (colWidths.length > 0) {
          const spannedWidths = Array.from(
            { length: colspan },
            (_, dc) => colWidths[colCursor + dc] ?? null,
          );
          if (spannedWidths.every((w): w is number => w !== null)) {
            cellAttrs.colwidth = spannedWidths;
          }
        } else if (explicitCellWidth !== undefined && colspan === 1) {
          cellAttrs.colwidth = [explicitCellWidth];
        }

        const cellBlocks = parseChildBlocks(
          cellChild.children,
          cellAlign ? { align: cellAlign } : undefined,
        );
        cells.push({
          type: cellChild.tag === "th" ? "tableHeader" : "tableCell",
          id: claimId(cellChild),
          ...(Object.keys(cellAttrs).length > 0 ? { attrs: cellAttrs } : {}),
          content:
            cellBlocks.length > 0
              ? cellBlocks
              : [{ type: "paragraph", id: allocNextId(), content: [] }],
        });
        colCursor += colspan;
      }

      if (cells.length > 0) {
        rows.push({
          type: "tableRow",
          id: claimId(tr),
          content: cells,
        });
      }
    }

    if (rows.length === 0) return null;
    return {
      type: "table",
      id: claimId(tableEl),
      ...(Object.keys(tableAttrs).length > 0 ? { attrs: tableAttrs } : {}),
      content: rows,
    };
  };

  function parseBlockElement(el: HtmlElementNode): KDocNode[] {
    checkUnsafeAttributes(el, warnings);
    const tag = el.tag;

    if (UNSAFE_STRIPPED_TAGS.has(tag)) {
      warnings.add(
        "unsafe_element_stripped",
        tag,
        `Stripped unsafe element <${tag}>`,
      );
      return [];
    }

    // Heading h1..h6
    if (/^h[1-6]$/.test(tag)) {
      const level = Number.parseInt(tag.slice(1), 10);
      const format = extractBlockFormatAttrs(el, warnings);
      const isNumbered = el.attrs["data-heading-numbering"] === "true";
      const rawStart = Number.parseInt(
        el.attrs["data-heading-numbering-start"] ?? "",
        10,
      );
      const numberingStart =
        isNumbered &&
        Number.isSafeInteger(rawStart) &&
        rawStart >= 1 &&
        rawStart <= Number.MAX_SAFE_INTEGER
          ? rawStart
          : undefined;
      const segments = collectInlineOrBlocks(el.children, []);
      const inlines: KDocNode[] = [];
      const trailingBlocks: KDocNode[] = [];
      for (const seg of segments) {
        if (seg.kind === "inline") {
          inlines.push(...seg.nodes);
        } else {
          trailingBlocks.push(seg.node);
        }
      }
      const headingNode: KDocNode = {
        type: "heading",
        id: claimId(el),
        attrs: {
          level,
          ...(format.align ? { align: format.align } : {}),
          ...(format.indent ? { indent: format.indent } : {}),
          ...(isNumbered ? { numbering: true } : {}),
          ...(numberingStart !== undefined ? { numberingStart } : {}),
        },
        content: normalizeInlineNodes(inlines),
      };
      return [headingNode, ...trailingBlocks];
    }

    // Paragraph <p>
    if (tag === "p") {
      const format = extractBlockFormatAttrs(el, warnings);
      const segments = collectInlineOrBlocks(el.children, []);
      if (segments.length === 0) {
        return [
          {
            type: "paragraph",
            id: claimId(el),
            ...(format.align || format.indent
              ? {
                  attrs: {
                    ...(format.align ? { align: format.align } : {}),
                    ...(format.indent ? { indent: format.indent } : {}),
                  },
                }
              : {}),
            content: [],
          },
        ];
      }
      // Preserve blockId on the first paragraph if purely inline
      if (segments.length === 1 && segments[0].kind === "inline") {
        const inlines = normalizeInlineNodes(segments[0].nodes);
        return [
          {
            type: "paragraph",
            id: claimId(el),
            ...(format.align || format.indent
              ? {
                  attrs: {
                    ...(format.align ? { align: format.align } : {}),
                    ...(format.indent ? { indent: format.indent } : {}),
                  },
                }
              : {}),
            content: inlines,
          },
        ];
      }
      return segmentsToBlocks(segments, format);
    }

    // kdoc-renderer table scroll wrapper
    if (tag === "div" && hasClass(el, "kdoc-table-scroll")) {
      const tableChild = el.children.find(
        (child): child is HtmlElementNode =>
          child.kind === "element" && child.tag === "table",
      );
      if (tableChild) {
        const table = parseTableElement(tableChild);
        return table ? [table] : [];
      }
    }

    // kdoc-renderer mathBlock
    if (
      tag === "div" &&
      (hasClass(el, "kdoc-math-block") || el.attrs["data-type"] === "mathBlock")
    ) {
      const latex = el.attrs["data-latex"] ?? "";
      const rawAlign = el.attrs["data-math-align"];
      const align =
        rawAlign === "left" || rawAlign === "center" || rawAlign === "right"
          ? rawAlign
          : undefined;
      return [
        {
          type: "mathBlock",
          id: claimId(el),
          attrs: {
            latex,
            ...(align && align !== "center" ? { align } : {}),
          },
        },
      ];
    }

    // kdoc-renderer mermaidBlock
    if (
      tag === "div" &&
      (hasClass(el, "kdoc-mermaid-block") ||
        el.attrs["data-type"] === "mermaidBlock")
    ) {
      const code = el.attrs["data-mermaid-code"] ?? "";
      const rawAlign = el.attrs["data-mermaid-align"];
      const align =
        rawAlign === "left" || rawAlign === "center" || rawAlign === "right"
          ? rawAlign
          : undefined;
      return [
        {
          type: "mermaidBlock",
          id: claimId(el),
          attrs: {
            code,
            ...(align && align !== "center" ? { align } : {}),
          },
        },
      ];
    }

    // kdoc-renderer columns container
    if (
      tag === "div" &&
      (hasClass(el, "kdoc-columns") || el.attrs["data-type"] === "columns")
    ) {
      let gap: number | undefined;
      const rawDataGap = el.attrs["data-gap"];
      if (rawDataGap !== undefined) {
        const parsed = Number.parseInt(rawDataGap.trim(), 10);
        if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 64) {
          gap = parsed;
        }
      }
      for (const [prop, val] of parseStyleDeclarations(el.attrs.style)) {
        if (hasDangerousCssValue(val)) {
          warnings.add(
            "unsupported_style_dropped",
            "div",
            `Dropped unsafe CSS '${prop}'`,
          );
          continue;
        }
        if (prop === "grid-template-columns") {
          // Emitted by render.ts / ColumnsNodeView; column widths come from data-column-width
        } else if (prop === "gap" || prop === "column-gap") {
          if (gap === undefined) {
            const px = parsePxNumber(val);
            if (px !== null && px >= 0 && px <= 64 && px !== 16) {
              gap = px;
            }
          }
        } else {
          warnings.add(
            "unsupported_style_dropped",
            "div",
            `Dropped unsupported style '${prop}'`,
          );
        }
      }

      const colElements = el.children.filter(
        (c): c is HtmlElementNode =>
          c.kind === "element" &&
          (hasClass(c, "kdoc-column") || c.attrs["data-type"] === "column"),
      );
      if (colElements.length === 0) {
        return parseChildBlocks(el.children);
      }

      const columns: KDocNode[] = [];
      for (const colEl of colElements) {
        checkUnsafeAttributes(colEl, warnings);
        let width: number | undefined;
        const rawWidth = (
          colEl.attrs["data-column-width"] ??
          colEl.attrs["data-width"] ??
          ""
        ).trim();
        if (rawWidth) {
          const parsed = Number.parseInt(rawWidth, 10);
          if (Number.isInteger(parsed) && parsed >= 10 && parsed <= 90) {
            width = parsed;
          }
        }
        for (const [prop, val] of parseStyleDeclarations(colEl.attrs.style)) {
          if (hasDangerousCssValue(val)) {
            warnings.add(
              "unsupported_style_dropped",
              "div",
              `Dropped unsafe CSS '${prop}'`,
            );
            continue;
          }
          if (
            prop !== "min-width" &&
            prop !== "max-width" &&
            prop !== "overflow-wrap" &&
            prop !== "box-sizing"
          ) {
            warnings.add(
              "unsupported_style_dropped",
              "div",
              `Dropped unsupported style '${prop}'`,
            );
          }
        }
        const blocks = parseChildBlocks(colEl.children);
        columns.push({
          type: "column",
          id: claimId(colEl),
          ...(width !== undefined ? { attrs: { width } } : {}),
          content:
            blocks.length > 0
              ? blocks
              : [{ type: "paragraph", id: allocNextId(), content: [] }],
        });
      }

      if (columns.length === 1) {
        return columns[0].content ?? [];
      }
      const capped = columns.slice(0, 6);
      for (const extraCol of columns.slice(6)) {
        capped[5].content = [
          ...(capped[5].content ?? []),
          ...(extraCol.content ?? []),
        ];
      }
      return [
        {
          type: "columns",
          id: claimId(el),
          ...(gap !== undefined ? { attrs: { gap } } : {}),
          content: capped,
        },
      ];
    }

    // Orphan kdoc-column outside kdoc-columns (flattened by normalizeKdocNesting)
    if (
      tag === "div" &&
      (hasClass(el, "kdoc-column") || el.attrs["data-type"] === "column")
    ) {
      const blocks = parseChildBlocks(el.children);
      return [
        {
          type: "column",
          id: claimId(el),
          content:
            blocks.length > 0
              ? blocks
              : [{ type: "paragraph", id: allocNextId(), content: [] }],
        },
      ];
    }

    // kdoc-renderer tabs container
    if (
      tag === "div" &&
      (hasClass(el, "kdoc-tabs") || el.attrs["data-type"] === "tabs")
    ) {
      const panelsContainer = el.children.find(
        (c): c is HtmlElementNode =>
          c.kind === "element" && hasClass(c, "kdoc-tabs-panels"),
      );
      const tabCandidates = (panelsContainer ?? el).children.filter(
        (c): c is HtmlElementNode =>
          c.kind === "element" &&
          (hasClass(c, "kdoc-tab") ||
            c.attrs["data-type"] === "tab" ||
            c.tag === "section"),
      );
      const tabs: KDocNode[] = [];
      for (const tabEl of tabCandidates) {
        checkUnsafeAttributes(tabEl, warnings);
        const labelHeading = tabEl.children.find(
          (c): c is HtmlElementNode =>
            c.kind === "element" && hasClass(c, "kdoc-tab-label"),
        );
        const label =
          (
            tabEl.attrs["aria-label"] ??
            tabEl.attrs["data-label"] ??
            (labelHeading ? plainTextOfAst(labelHeading) : "")
          ).trim() || "标签";
        const tabBodyAst = tabEl.children
          .filter(
            (c) =>
              !(
                c.kind === "element" &&
                (hasClass(c, "kdoc-tab-label") || hasClass(c, "kdoc-tabs-bar"))
              ),
          )
          .flatMap((c) =>
            c.kind === "element" && hasClass(c, "kdoc-tab-body")
              ? c.children
              : [c],
          );
        const blocks = parseChildBlocks(tabBodyAst);
        tabs.push({
          type: "tab",
          id: claimId(tabEl),
          attrs: { label },
          content:
            blocks.length > 0
              ? blocks
              : [{ type: "paragraph", id: allocNextId(), content: [] }],
        });
      }
      if (tabs.length === 0) return [];
      return [
        {
          type: "tabs",
          id: claimId(el),
          content: tabs,
        },
      ];
    }

    // kdoc-renderer callout
    if (
      (tag === "aside" &&
        (hasClass(el, "kdoc-callout") || "data-kind" in el.attrs)) ||
      (tag === "div" && el.attrs["data-type"] === "callout")
    ) {
      const rawKind = (el.attrs["data-kind"] ?? "").trim().toLowerCase();
      const kind =
        rawKind === "info" ||
        rawKind === "tip" ||
        rawKind === "warning" ||
        rawKind === "danger"
          ? rawKind
          : "info";
      const bodyNodes = el.children
        .filter(
          (c) => !(c.kind === "element" && hasClass(c, "kdoc-callout-title")),
        )
        .flatMap((c) =>
          c.kind === "element" && hasClass(c, "kdoc-callout-body")
            ? c.children
            : [c],
        );
      const blocks = parseChildBlocks(bodyNodes);
      return [
        {
          type: "callout",
          id: claimId(el),
          attrs: { kind },
          content:
            blocks.length > 0
              ? blocks
              : [{ type: "paragraph", id: allocNextId(), content: [] }],
        },
      ];
    }

    // Plain <div>
    if (tag === "div") {
      if (hasBlockElementChild(el)) {
        // Container div wrapping blocks: unwrap cleanly (still check any unsafe styles on div)
        for (const [prop, val] of parseStyleDeclarations(el.attrs.style)) {
          if (
            hasDangerousCssValue(val) ||
            (prop !== "text-align" && prop !== "margin-left")
          ) {
            warnings.add(
              "unsupported_style_dropped",
              "div",
              `Dropped unsupported style '${prop}'`,
            );
          }
        }
        return parseChildBlocks(el.children);
      }
      // Inline-only / plain text container <div> -> paragraph
      const format = extractBlockFormatAttrs(el, warnings);
      const segments = collectInlineOrBlocks(el.children, []);
      if (segments.length === 0) return [];
      if (segments.length === 1 && segments[0].kind === "inline") {
        const inlines = normalizeInlineNodes(segments[0].nodes);
        if (inlines.length === 0) return [];
        return [
          {
            type: "paragraph",
            id: claimId(el),
            ...(format.align || format.indent
              ? {
                  attrs: {
                    ...(format.align ? { align: format.align } : {}),
                    ...(format.indent ? { indent: format.indent } : {}),
                  },
                }
              : {}),
            content: inlines,
          },
        ];
      }
      return segmentsToBlocks(segments, format);
    }

    // <blockquote>
    if (tag === "blockquote") {
      const blocks = parseChildBlocks(el.children);
      return [
        {
          type: "blockquote",
          id: claimId(el),
          content:
            blocks.length > 0
              ? blocks
              : [{ type: "paragraph", id: allocNextId(), content: [] }],
        },
      ];
    }

    // <figure> (codeBlock or image)
    if (tag === "figure") {
      if (hasClass(el, "kdoc-code")) {
        const preEl = el.children.find(
          (c): c is HtmlElementNode => c.kind === "element" && c.tag === "pre",
        );
        const codeEl = preEl?.children.find(
          (c): c is HtmlElementNode => c.kind === "element" && c.tag === "code",
        );
        const langAttr = el.attrs["data-language"] ?? "";
        const langClass =
          /(?:^|\s)language-([A-Za-z0-9_+.#-]{1,64})/.exec(
            codeEl?.attrs.class ?? "",
          )?.[1] ?? "";
        const rawLang = langAttr || langClass;
        const language = CODE_LANG_RE.test(rawLang) ? rawLang : undefined;
        const wrap = el.attrs["data-wrap"] === "true";
        const collapsed = el.attrs["data-collapsed"] === "true";
        const rawTitle = el.attrs["data-title"] ?? "";
        const captionEl = el.children.find(
          (c): c is HtmlElementNode =>
            c.kind === "element" && c.tag === "figcaption",
        );
        const titleEl = captionEl?.children
          .flatMap((c) => (c.kind === "element" ? [c, ...c.children] : []))
          .find(
            (c): c is HtmlElementNode =>
              c.kind === "element" && hasClass(c, "kdoc-code-title"),
          );
        const titleText = (rawTitle || (titleEl ? plainTextOfAst(titleEl) : ""))
          .trim()
          .slice(0, 200);
        const rawHeight = Number.parseInt(el.attrs["data-height"] ?? "", 10);
        const styleHeightMatch = /(?:^|;)\s*height\s*:\s*(\d+)\s*px/i.exec(
          preEl?.attrs.style ?? "",
        );
        const styleHeight = styleHeightMatch
          ? Number.parseInt(styleHeightMatch[1], 10)
          : Number.NaN;
        const parsedHeight = Number.isInteger(rawHeight)
          ? rawHeight
          : styleHeight;
        const height =
          Number.isInteger(parsedHeight) &&
          parsedHeight >= 80 &&
          parsedHeight <= 2000
            ? parsedHeight
            : undefined;
        const codeText = plainTextOfAst(codeEl ?? preEl ?? el).replace(
          /\r\n/g,
          "\n",
        );
        return [
          {
            type: "codeBlock",
            id: claimId(el),
            attrs: {
              ...(language ? { language } : {}),
              ...(wrap ? { wrap: true } : {}),
              ...(titleText ? { title: titleText } : {}),
              ...(collapsed ? { collapsed: true } : {}),
              ...(height !== undefined ? { height } : {}),
            },
            content: codeText ? [{ type: "text", text: codeText }] : [],
          },
        ];
      }
      if (hasClass(el, "kdoc-image")) {
        const imgEl = el.children.find(
          (c): c is HtmlElementNode => c.kind === "element" && c.tag === "img",
        );
        const captionEl = el.children.find(
          (c): c is HtmlElementNode =>
            c.kind === "element" &&
            (c.tag === "figcaption" || hasClass(c, "kdoc-image-caption")),
        );
        const captionText = captionEl
          ? plainTextOfAst(captionEl).trim()
          : undefined;
        if (imgEl) {
          const parsedImg = parseImageElement(imgEl, el, captionText);
          return parsedImg ? [parsedImg] : [];
        }
        return [];
      }
      // Generic <figure>: unwrap with unsupported_element_unwrapped
      warnings.add(
        "unsupported_element_unwrapped",
        "figure",
        "Unwrapped non-KDoc <figure>",
      );
      return parseChildBlocks(el.children);
    }

    // <pre>
    if (tag === "pre") {
      const codeEl = el.children.find(
        (c): c is HtmlElementNode => c.kind === "element" && c.tag === "code",
      );
      const langClass =
        /(?:^|\s)language-([A-Za-z0-9_+.#-]{1,64})/.exec(
          codeEl?.attrs.class ?? el.attrs.class ?? "",
        )?.[1] ?? "";
      const language = CODE_LANG_RE.test(langClass) ? langClass : undefined;
      const wrap = el.attrs["data-wrap"] === "true";
      const codeText = plainTextOfAst(codeEl ?? el).replace(/\r\n/g, "\n");
      return [
        {
          type: "codeBlock",
          id: claimId(el),
          attrs: {
            ...(language ? { language } : {}),
            ...(wrap ? { wrap: true } : {}),
          },
          content: codeText ? [{ type: "text", text: codeText }] : [],
        },
      ];
    }

    // <hr>
    if (tag === "hr") {
      return [{ type: "divider", id: claimId(el) }];
    }

    // <ul> (taskList or bulletList)
    if (tag === "ul") {
      const isTask = isTaskListElement(el);
      const items: KDocNode[] = [];
      for (const child of el.children) {
        if (child.kind === "element" && child.tag === "li") {
          items.push(parseListItemElement(child, isTask));
        } else if (
          child.kind === "element" &&
          (child.tag === "ul" || child.tag === "ol")
        ) {
          // Malformed nested list directly under <ul> without <li>: wrap in listItem
          const sub = parseBlockElement(child);
          if (sub.length > 0) {
            items.push({
              type: isTask ? "taskItem" : "listItem",
              id: allocNextId(),
              ...(isTask ? { attrs: { checked: false } } : {}),
              content: sub,
            });
          }
        }
      }
      if (items.length === 0) return [];
      return [
        {
          type: isTask ? "taskList" : "bulletList",
          id: claimId(el),
          content: items,
        },
      ];
    }

    // <ol> (steps or orderedList)
    if (tag === "ol") {
      if (hasClass(el, "kdoc-steps") || el.attrs["data-type"] === "steps") {
        const steps: KDocNode[] = [];
        for (const child of el.children) {
          if (child.kind === "element" && child.tag === "li") {
            const blocks = parseChildBlocks(child.children);
            steps.push({
              type: "step",
              id: claimId(child),
              content:
                blocks.length > 0
                  ? blocks
                  : [{ type: "paragraph", id: allocNextId(), content: [] }],
            });
          }
        }
        if (steps.length === 0) return [];
        return [{ type: "steps", id: claimId(el), content: steps }];
      }

      const rawStart = Number.parseInt(el.attrs.start ?? "", 10);
      const start = Number.isInteger(rawStart) && rawStart >= 1 ? rawStart : 1;
      const items: KDocNode[] = [];
      for (const child of el.children) {
        if (child.kind === "element" && child.tag === "li") {
          items.push(parseListItemElement(child, false));
        }
      }
      if (items.length === 0) return [];
      return [
        {
          type: "orderedList",
          id: claimId(el),
          attrs: { start },
          content: items,
        },
      ];
    }

    // <details>
    if (tag === "details") {
      const summaryEl = el.children.find(
        (c): c is HtmlElementNode =>
          c.kind === "element" && c.tag === "summary",
      );
      const summaryText = summaryEl ? plainTextOfAst(summaryEl).trim() : "";
      const summary = summaryText || "详情";
      const bodyNodes = el.children
        .filter((c) => c !== summaryEl)
        .flatMap((c) =>
          c.kind === "element" && hasClass(c, "kdoc-details-body")
            ? c.children
            : [c],
        );
      const blocks = parseChildBlocks(bodyNodes);
      return [
        {
          type: "details",
          id: claimId(el),
          attrs: { summary },
          content:
            blocks.length > 0
              ? blocks
              : [{ type: "paragraph", id: allocNextId(), content: [] }],
        },
      ];
    }

    // <table>
    if (tag === "table") {
      const table = parseTableElement(el);
      return table ? [table] : [];
    }

    // Any other block tag (aside without callout, section, article, header, footer, nav, dl, etc.): unwrap + warn
    warnings.add(
      "unsupported_element_unwrapped",
      tag,
      `Unwrapped unsupported element <${tag}>`,
    );
    return parseChildBlocks(el.children);
  }

  let parsedAst: HtmlElementNode;
  try {
    parsedAst = parseHtmlDocument(rawHtml ?? "");
  } catch {
    parsedAst = { kind: "element", tag: "#root", attrs: {}, children: [] };
  }

  const rawBlocks = parseChildBlocks(parsedAst.children);
  const { nodes: normalizedNodes, events } = normalizeKdocNesting(
    rawBlocks,
    allocNextId,
  );
  for (const event of events as NestingFlattenEvent[]) {
    warnings.add(event.code, event.tag, event.detail);
  }

  const finalContent: KDocNode[] =
    normalizedNodes.length > 0
      ? normalizedNodes
      : [{ type: "paragraph", id: allocNextId(), content: [] }];

  return {
    document: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: finalContent,
    },
    warnings: warnings.list(),
  };
}

function normalizeInputToNodes(
  input: KDocDocument | { content?: KDocNode[] } | readonly KDocNode[],
): KDocNode[] {
  const rawList: KDocNode[] = Array.isArray(input)
    ? (input as KDocNode[])
    : Array.isArray((input as { content?: unknown }).content)
      ? ((input as { content: KDocNode[] }).content ?? [])
      : [];

  const convert = (node: KDocNode): KDocNode => {
    const attrsObj = (node.attrs ?? {}) as Record<string, Json>;
    const rawId =
      typeof node.id === "string"
        ? node.id
        : typeof attrsObj.id === "string"
          ? attrsObj.id
          : undefined;
    const nextAttrs = { ...attrsObj };
    if ("id" in nextAttrs && typeof node.id !== "string") {
      delete nextAttrs.id;
    }
    const nextType = node.type === "horizontalRule" ? "divider" : node.type;
    return {
      ...node,
      type: nextType,
      ...(rawId ? { id: rawId } : {}),
      ...(Object.keys(nextAttrs).length > 0 ? { attrs: nextAttrs } : {}),
      ...(node.content ? { content: node.content.map(convert) } : {}),
    };
  };

  return rawList.map(convert);
}

function isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof (value as Promise<T>).then === "function"
  );
}

/**
 * 同步将 KDoc 文档（或 Tiptap JSON / 块数组）序列化为安全 HTML。
 * 若传入同步 `resourceAdapter`（如外部 URL / Base64 适配器），直接调用同步解析；
 * 若 `imageSourceMode === "external-allowed"`，安全外链/内联 `src` 无需异步解析即可直出。
 */
export function kdocToHtml(
  doc: KDocDocument | { content?: KDocNode[] } | readonly KDocNode[],
  options: KdocToHtmlOptions = {},
): string {
  const nodes = normalizeInputToNodes(doc);
  const imageSourceMode: KdocImageSourceMode =
    options.imageSourceMode ??
    options.resourceAdapter?.imageSourceMode ??
    "asset-only";
  const adapter = options.resourceAdapter ?? null;
  const userCtx = options.context ?? {};

  const context: KdocRenderContext = {
    ...userCtx,
    resolveImage: (blockId, attrs) => {
      const fromUser = userCtx.resolveImage?.(blockId, attrs);
      if (fromUser) return fromUser;
      const assetId =
        typeof attrs.assetId === "string" ? attrs.assetId : undefined;
      const src = typeof attrs.src === "string" ? attrs.src : undefined;
      const altText =
        typeof attrs.altText === "string" ? attrs.altText : undefined;

      if (imageSourceMode === "asset-only" && !assetId) {
        return null;
      }

      if (adapter) {
        const res = adapter.resolveImage({
          ...(assetId ? { assetId } : {}),
          ...(src && imageSourceMode === "external-allowed" ? { src } : {}),
          ...(altText !== undefined ? { altText } : {}),
        });
        if (!isPromiseLike(res) && res.status === "ready" && res.src) {
          const safe = isSafeRenderImageSrc(res.src, {
            allowRelative: true,
            ...resolveImageSrcPolicy(options, adapter),
          });
          if (safe) {
            return { src: safe, alt: res.altText ?? altText ?? "" };
          }
        }
        return null;
      }

      if (imageSourceMode === "external-allowed" && src) {
        const safe = isSafeRenderImageSrc(src, resolveImageSrcPolicy(options));
        if (safe) {
          return { src: safe, alt: altText ?? "" };
        }
      }
      return null;
    },
  };

  return renderKdocHtml(nodes, {
    ...options,
    // When an explicit resourceAdapter is supplied, its resolveImage verdict is
    // authoritative; disable raw fallback in renderKdocHtml so denied images stay denied.
    imageSourceMode: adapter ? "asset-only" : imageSourceMode,
    context,
  });
}

async function preResolveNodesContext(
  nodes: KDocNode[],
  adapter: KdocResourceAdapter,
  imageSourceMode: KdocImageSourceMode,
  imageSrcPolicy: KdocImageSrcPolicy,
  signal: AbortSignal | undefined,
  cleanups: Array<() => void>,
  depth = 0,
): Promise<KdocRenderContext> {
  const refs = collectBlockRefs(nodes);
  const images = new Map<string, { src: string; alt: string }>();
  const drawings = new Map<string, { src: string; title?: string }>();
  const attachments = new Map<
    string,
    { href: string; name?: string; mediaType?: string; byteSize?: number }
  >();
  const snippets = new Map<
    string,
    { content: KDocNode[]; context: KdocRenderContext }
  >();
  const documents = new Map<string, { href: string; title: string }>();
  const apiRefs = new Map<
    string,
    NonNullable<ReturnType<NonNullable<KdocRenderContext["resolveApiRef"]>>>
  >();

  const apiRefNodes: KDocNode[] = [];
  const collectApiRefs = (list: KDocNode[]) => {
    for (const item of list) {
      if (item.type === "apiRef") apiRefNodes.push(item);
      if (item.content?.length) collectApiRefs(item.content);
    }
  };
  collectApiRefs(nodes);

  await Promise.all([
    ...refs.images.map(async (node) => {
      const blockId = node.id ?? "";
      const attrs = node.attrs ?? {};
      const assetId =
        typeof attrs.assetId === "string" ? attrs.assetId : undefined;
      const src = typeof attrs.src === "string" ? attrs.src : undefined;
      const altText =
        typeof attrs.altText === "string" ? attrs.altText : undefined;
      if (!blockId) return;
      if (imageSourceMode === "asset-only" && !assetId) return;
      try {
        const resolved = await adapter.resolveImage(
          {
            ...(assetId ? { assetId } : {}),
            ...(src && imageSourceMode === "external-allowed" ? { src } : {}),
            ...(altText !== undefined ? { altText } : {}),
          },
          signal,
        );
        if (resolved.release) cleanups.push(resolved.release);
        if (resolved.status === "ready" && resolved.src) {
          const safe = isSafeRenderImageSrc(resolved.src, {
            allowRelative: true,
            ...imageSrcPolicy,
          });
          if (safe) {
            images.set(blockId, {
              src: safe,
              alt: altText ?? resolved.altText ?? "",
            });
          }
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }),
    ...refs.drawings.map(async (node) => {
      const blockId = node.id ?? "";
      const attrs = node.attrs ?? {};
      const drawingId =
        typeof attrs.drawingId === "string" ? attrs.drawingId : "";
      const version = typeof attrs.version === "number" ? attrs.version : null;
      if (!blockId || !drawingId || version === null || !adapter.resolveDrawing)
        return;
      try {
        const resolved = await adapter.resolveDrawing(
          drawingId,
          version,
          signal,
        );
        if (resolved?.release) cleanups.push(resolved.release);
        if (resolved?.src) {
          drawings.set(blockId, {
            src: resolved.src,
            ...(resolved.title ? { title: resolved.title } : {}),
          });
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }),
    ...refs.attachments.map(async (node) => {
      const blockId = node.id ?? "";
      const assetId =
        typeof node.attrs?.assetId === "string" ? node.attrs.assetId : "";
      if (!blockId || !assetId || !adapter.resolveAttachment) return;
      try {
        const resolved = await adapter.resolveAttachment({ assetId }, signal);
        if (resolved?.release) cleanups.push(resolved.release);
        if (resolved?.href) {
          attachments.set(blockId, {
            href: resolved.href,
            ...(resolved.name ? { name: resolved.name } : {}),
            ...(resolved.mediaType ? { mediaType: resolved.mediaType } : {}),
            ...(resolved.byteSize !== undefined
              ? { byteSize: resolved.byteSize }
              : {}),
          });
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }),
    ...refs.snippets.map(async (node) => {
      const blockId = node.id ?? "";
      const snippetId =
        typeof node.attrs?.snippetId === "string" ? node.attrs.snippetId : "";
      const revision =
        typeof node.attrs?.revision === "number" ? node.attrs.revision : null;
      if (
        !blockId ||
        !snippetId ||
        revision === null ||
        depth >= 32 ||
        !adapter.resolveSnippet
      ) {
        return;
      }
      try {
        const resolved = await adapter.resolveSnippet(snippetId, "", revision);
        if (!resolved?.body?.content) return;
        const snippetNodes = resolved.body.content as KDocNode[];
        const childContext = await preResolveNodesContext(
          snippetNodes,
          adapter,
          imageSourceMode,
          imageSrcPolicy,
          signal,
          cleanups,
          depth + 1,
        );
        snippets.set(blockId, { content: snippetNodes, context: childContext });
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }),
    ...refs.documents.map(async (node) => {
      const blockId = node.id ?? "";
      const documentId =
        typeof node.attrs?.documentId === "string" ? node.attrs.documentId : "";
      if (!blockId || !documentId || !adapter.resolveDocumentTitle) return;
      try {
        const resolved = await adapter.resolveDocumentTitle(documentId, "");
        if (resolved?.title) {
          documents.set(blockId, { href: "#", title: resolved.title });
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }),
    ...apiRefNodes.map(async (node) => {
      const blockId = node.id ?? "";
      const apiDefinitionId =
        typeof node.attrs?.apiDefinitionId === "string"
          ? node.attrs.apiDefinitionId
          : "";
      const operationId =
        typeof node.attrs?.operationId === "string"
          ? node.attrs.operationId
          : "";
      if (
        !blockId ||
        !apiDefinitionId ||
        !operationId ||
        !adapter.resolveApiRef
      )
        return;
      try {
        const resolved = await adapter.resolveApiRef(
          apiDefinitionId,
          operationId,
        );
        if (resolved) apiRefs.set(blockId, resolved);
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }),
  ]);

  return {
    resolveImage: (blockId) => images.get(blockId) ?? null,
    resolveDrawing: (blockId) => drawings.get(blockId) ?? null,
    resolveAttachment: (blockId) => attachments.get(blockId) ?? null,
    resolveSnippet: (blockId) => snippets.get(blockId) ?? null,
    resolveDocument: (blockId) => documents.get(blockId) ?? null,
    resolveApiRef: (blockId) => apiRefs.get(blockId) ?? null,
  };
}

/**
 * 异步批量预解析全部 `assetId` / 外部资源后渲染安全 HTML，并返回可释放生命周期句柄。
 */
export async function kdocToHtmlDetailedAsync(
  doc: KDocDocument | { content?: KDocNode[] } | readonly KDocNode[],
  options: KdocToHtmlOptions = {},
): Promise<KdocToHtmlDetailedResult> {
  const nodes = normalizeInputToNodes(doc);
  const imageSourceMode: KdocImageSourceMode =
    options.imageSourceMode ??
    options.resourceAdapter?.imageSourceMode ??
    "asset-only";
  const cleanups: Array<() => void> = [];
  const release = () => {
    for (const fn of cleanups) {
      try {
        fn();
      } catch {
        // ignore cleanup error
      }
    }
    cleanups.length = 0;
  };

  try {
    const adapter = options.resourceAdapter ?? null;
    const imageSrcPolicy = resolveImageSrcPolicy(options, adapter);
    const preResolved = adapter
      ? await preResolveNodesContext(
          nodes,
          adapter,
          imageSourceMode,
          imageSrcPolicy,
          options.signal,
          cleanups,
        )
      : {};
    const userCtx = options.context ?? {};
    const mergedContext: KdocRenderContext = {
      ...preResolved,
      ...userCtx,
      resolveImage: (blockId, attrs) =>
        userCtx.resolveImage?.(blockId, attrs) ??
        preResolved.resolveImage?.(blockId, attrs) ??
        null,
      resolveDrawing: (blockId, attrs) =>
        userCtx.resolveDrawing?.(blockId, attrs) ??
        preResolved.resolveDrawing?.(blockId, attrs) ??
        null,
      resolveAttachment: (blockId, attrs) =>
        userCtx.resolveAttachment?.(blockId, attrs) ??
        preResolved.resolveAttachment?.(blockId, attrs) ??
        null,
      resolveSnippet: (blockId, attrs) =>
        userCtx.resolveSnippet?.(blockId, attrs) ??
        preResolved.resolveSnippet?.(blockId, attrs) ??
        null,
      resolveDocument: (blockId, attrs, occ) =>
        userCtx.resolveDocument?.(blockId, attrs, occ) ??
        preResolved.resolveDocument?.(blockId, attrs, occ) ??
        null,
      resolveInclude: (blockId, attrs) =>
        userCtx.resolveInclude?.(blockId, attrs) ??
        preResolved.resolveInclude?.(blockId, attrs) ??
        null,
      resolveApiRef: (blockId, attrs) =>
        userCtx.resolveApiRef?.(blockId, attrs) ??
        preResolved.resolveApiRef?.(blockId, attrs) ??
        null,
    };

    const html = renderKdocHtml(nodes, {
      ...options,
      ...imageSrcPolicy,
      imageSourceMode: adapter ? "asset-only" : imageSourceMode,
      context: mergedContext,
    });
    options.onRelease?.(release);
    return { html, release };
  } catch (err) {
    release();
    throw err;
  }
}

/**
 * 异步批量预解析全部 `assetId` / 外部资源后渲染安全 HTML 字符串。
 */
export async function kdocToHtmlAsync(
  doc: KDocDocument | { content?: KDocNode[] } | readonly KDocNode[],
  options: KdocToHtmlOptions = {},
): Promise<string> {
  const { html } = await kdocToHtmlDetailedAsync(doc, options);
  return html;
}
