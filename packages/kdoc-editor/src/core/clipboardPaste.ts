// 外部富文本粘贴的安全入口（2026-11-10 用户反馈修复）。
//
// 历史规则（P2-T005/P2-T021/P2-T025）把外部富 HTML 一律降级为纯文本。用户
// 要求复制 HTML/Markdown 内容时保留格式；这里改为"经封闭 schema 解析"：
// 1. 先移除脚本/样式/表单/媒体等不可映射元素，以及 on* 事件属性；
// 2. 链接只允许 http(s)、mailto 与块锚点；
// 3. 再交给 ProseMirror schema 的 DOMParser，只有 KDoc 已注册的节点与
//    mark 才会进入文档（未知标签、任意 HTML、外部图片均被丢弃）。
// 因此支持的格式严格等于 KDoc 合同，不引入通用 HTML 存储。
import { DOMParser as PMDOMParser } from "@tiptap/pm/model";
import type { Slice } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { KdocStructureConstraint } from "@docfabric/kdoc-tiptap/permissions";
import { parseContractFontSize, parseContractTextColor } from "./color.ts";
import { newBlockId, type EditorBlockRestriction } from "./extensions.ts";
import {
  deriveImageLabel,
  imageImportPluginKey,
  MAX_PASTE_EXTERNAL_IMAGES,
  resolveImageInsertPos,
  type ImageImportSlot,
  type PastedExternalImage,
} from "./imageImport.ts";
import { sanitizeSliceForPos } from "./nestingPolicy.ts";
import { shortId } from "./shortId.ts";

const DROP_BASE = [
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "link",
  "meta",
  "base",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "svg",
  "math",
  "video",
  "audio",
  "canvas",
  "noscript",
  "template",
];

const DROP_SELECTOR = [...DROP_BASE, "img"].join(",");
const DROP_SELECTOR_KEEP_IMG = DROP_BASE.join(",");

const SENTINEL_PREFIX = "\uE000KDOC_IMG:";
const SENTINEL_SUFFIX = "\uE001";
const SENTINEL_REGEX = /\uE000KDOC_IMG:([A-Za-z0-9_-]+)\uE001/g;

const STRONG_STYLES = new Set(["font-weight", "font-style", "text-decoration"]);

// 与 KDoc link.href 合同保持一致：仅接受小写 http(s)/mailto 与合法块锚点，且不含空白。
const KDOC_HREF =
  /^(?:https?:\/\/[^\s<>"\\]+|mailto:[^\s<>"\\]+|#[A-Za-z0-9][A-Za-z0-9_-]{0,127})$/;

/**
 * 校验并归一化安全链接：裁剪前后空白、将 http(s)/mailto 协议转为小写，
 * 不满足 KDoc link.href 合同时返回 null。
 */
export function normalizeSafeHref(value: string): string | null {
  const normalized = value
    .trim()
    .replace(/^(https?:\/\/|mailto:)/i, (prefix) => prefix.toLowerCase());
  return KDOC_HREF.test(normalized) ? normalized : null;
}

export function isSafeHref(value: string): boolean {
  return normalizeSafeHref(value) !== null;
}

function isTinySpacerDataUri(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  return (
    trimmed.length < 256 &&
    (trimmed.startsWith("data:image/gif") ||
      trimmed.startsWith("data:image/svg+xml"))
  );
}

function firstSrcsetUrl(srcset: string): string {
  const firstEntry = srcset.split(",")[0]?.trim() ?? "";
  return firstEntry.split(/\s+/)[0]?.trim() ?? "";
}

export function normalizeExternalImageSrc(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("//")) {
    return normalizeSafeHref(`https:${trimmed}`);
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return normalizeSafeHref(trimmed);
  }
  if (/^data:image\//i.test(trimmed)) {
    const comma = trimmed.indexOf(",");
    return comma > 11 && trimmed.length > comma + 1 ? trimmed : null;
  }
  if (/^blob:https?:\/\//i.test(trimmed) || /^blob:/i.test(trimmed)) {
    return !/\s/.test(trimmed) ? trimmed : null;
  }
  return null;
}

function isTrackingPixel(el: Element): boolean {
  const wRaw = el.getAttribute("width");
  const hRaw = el.getAttribute("height");
  if (!wRaw || !hRaw) return false;
  const w = Number.parseInt(wRaw, 10);
  const h = Number.parseInt(hRaw, 10);
  return (
    Number.isFinite(w) &&
    Number.isFinite(h) &&
    w >= 0 &&
    h >= 0 &&
    w <= 1 &&
    h <= 1
  );
}

function pickImageCandidateSrc(el: Element): string | null {
  const rawSrc = (el.getAttribute("src") ?? "").trim();
  const lazyAttrs = [
    "data-src",
    "data-original",
    "data-actualsrc",
    "data-lazy-src",
  ];
  const lazyCandidate = lazyAttrs
    .map((attr) => (el.getAttribute(attr) ?? "").trim())
    .find(Boolean);
  const candidate =
    !rawSrc || (isTinySpacerDataUri(rawSrc) && lazyCandidate)
      ? (lazyCandidate ?? rawSrc)
      : rawSrc;
  const direct = normalizeExternalImageSrc(candidate);
  if (direct) return direct;
  const srcset = (el.getAttribute("srcset") ?? "").trim();
  if (srcset) return normalizeExternalImageSrc(firstSrcsetUrl(srcset));
  return null;
}

function sanitizeAttributes(root: ParentNode): void {
  root.querySelectorAll("*").forEach((element) => {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name === "id" || name.startsWith("on")) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (name === "href" || name === "src" || name === "action") {
        const safe = normalizeSafeHref(attribute.value);
        if (safe) {
          if (safe !== attribute.value)
            element.setAttribute(attribute.name, safe);
        } else {
          element.removeAttribute(attribute.name);
        }
        continue;
      }
      if (name === "style") {
        const kept: string[] = [];
        for (const rawDecl of attribute.value.split(";")) {
          const declaration = rawDecl.trim();
          if (!declaration) continue;
          const colon = declaration.indexOf(":");
          if (colon <= 0) continue;
          const property = declaration.slice(0, colon).trim().toLowerCase();
          const value = declaration.slice(colon + 1).trim();
          if (STRONG_STYLES.has(property)) {
            kept.push(declaration);
          } else if (property === "color") {
            const normalized = parseContractTextColor(value);
            if (normalized) kept.push(`color: ${normalized}`);
          } else if (property === "font-size") {
            const px = parseContractFontSize(value);
            if (px !== null) kept.push(`font-size: ${px}px`);
          }
        }
        if (kept.length > 0) element.setAttribute("style", kept.join("; "));
        else element.removeAttribute("style");
      }
    }
  });
}

/** 过滤外部 HTML 中不可映射、可执行或越权的部分，返回 body 片段。 */
export function sanitizeClipboardHtml(html: string): HTMLElement | null {
  if (!html.trim()) return null;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  parsed.querySelectorAll(DROP_SELECTOR).forEach((element) => element.remove());
  sanitizeAttributes(parsed);
  return parsed.body;
}

/**
 * 过滤外部 HTML 并提取合法 `<img>` 外部资源为有序槽位标记（供粘贴后后台下载）。
 * 哨兵在提交到 ProseMirror 文档前会被剥离并转为非持久化 Widget Decoration。
 */
export function sanitizeClipboardHtmlWithImages(
  html: string,
  options?: { allowImages?: boolean },
): { body: HTMLElement; images: PastedExternalImage[] } | null {
  if (!options?.allowImages) {
    const body = sanitizeClipboardHtml(html);
    return body ? { body, images: [] } : null;
  }
  if (!html.trim()) return null;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  parsed
    .querySelectorAll(DROP_SELECTOR_KEEP_IMG)
    .forEach((element) => element.remove());

  const images: PastedExternalImage[] = [];
  const imgElements = Array.from(parsed.querySelectorAll("img"));
  for (const img of imgElements) {
    if (images.length >= MAX_PASTE_EXTERNAL_IMAGES || isTrackingPixel(img)) {
      img.remove();
      continue;
    }
    const src = pickImageCandidateSrc(img);
    if (!src) {
      img.remove();
      continue;
    }
    const slotId = `imp_${shortId()}`;
    const alt = (img.getAttribute("alt") ?? "").trim().slice(0, 2000);
    const label = deriveImageLabel(src, alt);
    images.push({ slotId, src, alt, label });

    const markerText = `${SENTINEL_PREFIX}${slotId}${SENTINEL_SUFFIX}`;
    const doc = img.ownerDocument ?? parsed;
    const parentTag = img.parentElement?.tagName?.toLowerCase() ?? "";
    const inlineContainer = ["p", "h1", "h2", "h3", "h4", "h5", "h6"].includes(
      parentTag,
    );
    if (
      typeof doc.createTextNode === "function" &&
      typeof (img as ChildNode).replaceWith === "function"
    ) {
      if (
        inlineContainer ||
        parentTag === "li" ||
        parentTag === "td" ||
        parentTag === "th"
      ) {
        img.replaceWith(doc.createTextNode(markerText));
      } else {
        const p = doc.createElement("p");
        p.textContent = markerText;
        img.replaceWith(p);
      }
    } else {
      img.remove();
    }
  }

  sanitizeAttributes(parsed);
  return { body: parsed.body, images };
}

/**
 * 纯逻辑：在给定 `EditorState` 选区位置把 `Slice` 经嵌套防线净化后生成替换事务。
 * 供 `pasteHtmlIntoView` 与无 DOM 单元测试共用。
 */
export function planPasteSliceTransaction(
  state: EditorState,
  rawSlice: Slice,
  allocateId: () => string = newBlockId,
  restriction?: EditorBlockRestriction,
  structureConstraint?: KdocStructureConstraint,
): { tr: Transaction; flattenedKinds: string[]; slice: Slice } {
  const { slice, flattenedKinds } = sanitizeSliceForPos(
    rawSlice,
    state,
    state.selection.from,
    allocateId,
    restriction,
    structureConstraint,
    { source: "paste" },
  );
  const tr = state.tr.replaceSelection(slice);
  return { tr, flattenedKinds, slice };
}

/**
 * HTML → 当前编辑器 schema 的 Slice 并替换选区。无法解析出任何内容时返回
 * false，调用方回退纯文本粘贴。支持在粘贴同时提取外部图片并在原始位置挂载
 * 后台下载占位，并在进入文档前通过 nestingPolicy 自动展平非法嵌套。
 */
export function pasteHtmlIntoView(
  view: EditorView,
  html: string,
  options?: {
    onExternalImages?: (items: PastedExternalImage[]) => void;
    restriction?: EditorBlockRestriction;
    structureConstraint?: KdocStructureConstraint;
  },
): boolean {
  const allowImages =
    Boolean(options?.onExternalImages) &&
    Boolean(view.state.schema.nodes.image);
  const sanitized = sanitizeClipboardHtmlWithImages(html, { allowImages });
  if (!sanitized) return false;

  let slice: Slice;
  try {
    slice = PMDOMParser.fromSchema(view.state.schema).parseSlice(
      sanitized.body,
      {
        preserveWhitespace: "full",
      },
    );
  } catch {
    return false;
  }
  const planned = planPasteSliceTransaction(
    view.state,
    slice,
    newBlockId,
    options?.restriction,
    options?.structureConstraint,
  );
  if (planned.slice.content.size === 0 && sanitized.images.length === 0) {
    return false;
  }

  const tr = planned.tr;
  if (sanitized.images.length === 0) {
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  const bySlotId = new Map(
    sanitized.images.map((item) => [item.slotId, item] as const),
  );
  interface SentinelMatch {
    slotId: string;
    textFrom: number;
    textTo: number;
    blockPos: number;
    blockEnd: number;
    soleParagraph: boolean;
  }
  const matches: SentinelMatch[] = [];
  tr.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const blockPos = pos;
    const blockEnd = pos + node.nodeSize;
    node.forEach((child, offset) => {
      if (!child.isText || !child.text) return;
      SENTINEL_REGEX.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = SENTINEL_REGEX.exec(child.text)) !== null) {
        const slotId = m[1];
        if (!bySlotId.has(slotId)) continue;
        const textFrom = pos + 1 + offset + m.index;
        const textTo = textFrom + m[0].length;
        const soleParagraph =
          node.type.name === "paragraph" && node.textContent.trim() === m[0];
        matches.push({
          slotId,
          textFrom,
          textTo,
          blockPos,
          blockEnd,
          soleParagraph,
        });
      }
    });
    return false;
  });

  if (matches.length === 0) {
    if (slice.content.size === 0) return false;
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  // 按文档偏移逆序剥离哨兵，并通过 tr.mapping.slice 计算最终文档中的精确位置。
  const sortedDesc = [...matches].sort((a, b) => b.textFrom - a.textFrom);
  const pendingSlots: Array<{
    slotId: string;
    label: string;
    rawPos: number;
    stepIdx: number;
  }> = [];

  for (const match of sortedDesc) {
    const item = bySlotId.get(match.slotId);
    if (!item) continue;
    if (match.soleParagraph) {
      tr.delete(match.blockPos, match.blockEnd);
      pendingSlots.push({
        slotId: match.slotId,
        label: item.label,
        rawPos: match.blockPos,
        stepIdx: tr.steps.length,
      });
    } else {
      const stepBefore = tr.steps.length;
      tr.delete(match.textFrom, match.textTo);
      const afterBlockEnd = tr.mapping.slice(stepBefore).map(match.blockEnd);
      pendingSlots.push({
        slotId: match.slotId,
        label: item.label,
        rawPos: afterBlockEnd,
        stepIdx: tr.steps.length,
      });
    }
  }

  const resolvedSlots: ImageImportSlot[] = [];
  const extractedImages: PastedExternalImage[] = [];
  // 恢复原始文档从上到下的顺序。
  for (const entry of pendingSlots.reverse()) {
    const mapped = tr.mapping.slice(entry.stepIdx).map(entry.rawPos);
    const insertPos =
      resolveImageInsertPos(tr.doc, view.state.schema, mapped) ?? mapped;
    resolvedSlots.push({
      slotId: entry.slotId,
      pos: insertPos,
      label: entry.label,
    });
    const img = bySlotId.get(entry.slotId);
    if (img) extractedImages.push(img);
  }

  if (resolvedSlots.length > 0) {
    tr.setMeta(imageImportPluginKey, { type: "add", items: resolvedSlots });
  }
  view.dispatch(tr.scrollIntoView());
  if (extractedImages.length > 0) {
    options?.onExternalImages?.(extractedImages);
  }
  return true;
}
