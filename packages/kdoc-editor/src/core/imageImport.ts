// 外部图片后台下载与定位占位管理：
// 1. 粘贴外部 HTML/Markdown 中的图片时，先剥离哨兵，只在 ProseMirror state 中
//    挂载 view-layer Widget Decoration（不污染 KDoc JSON，自动保存始终合法）。
// 2. 槽位坐标通过 tr.mapping.map(pos, 1) 追踪（不使用会被 setNodeMarkup 误删的
//    WidgetType.mapResult 销毁策略），因此 appendTransaction 补齐块 ID、用户继续
//    输入或并发图片乱序完成时，每张图片仍能精确插回原始位置，直到显式 remove/clear。

import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { MAX_UPLOAD_BYTES } from "./imageUpload.ts";

export const MAX_PASTE_EXTERNAL_IMAGES = 20;
export const EXTERNAL_IMAGE_IMPORT_CONCURRENCY = 3;

export interface PastedExternalImage {
  slotId: string;
  src: string;
  alt: string;
  label: string;
}

export interface ImageImportSlot {
  slotId: string;
  pos: number;
  label: string;
}

export type ImageImportMeta =
  | { type: "add"; items: ImageImportSlot[] }
  | { type: "remove"; slotId: string }
  | { type: "clear" };

export interface ImageImportPluginState {
  slots: ImageImportSlot[];
  decorations: DecorationSet;
}

export const imageImportPluginKey = new PluginKey<ImageImportPluginState>(
  "kdoc-image-import",
);

function createImportPlaceholderDom(
  slotId: string,
  label: string,
): HTMLElement {
  const dom = document.createElement("div");
  dom.className = "kdoc-image-import-placeholder";
  dom.setAttribute("data-image-import-slot", slotId);
  dom.setAttribute("role", "status");
  dom.contentEditable = "false";

  const dot = document.createElement("span");
  dot.className = "kdoc-image-import-dot";
  dot.setAttribute("aria-hidden", "true");

  const text = document.createElement("span");
  text.textContent = label ? `正在后台下载图片… ${label}` : "正在后台下载图片…";

  dom.append(dot, text);
  return dom;
}

function buildDecorations(
  doc: ProseMirrorNode,
  slots: ImageImportSlot[],
): DecorationSet {
  if (slots.length === 0) return DecorationSet.empty;
  const maxPos = doc.content.size;
  const decos = slots.map((item) =>
    Decoration.widget(
      Math.max(0, Math.min(item.pos, maxPos)),
      () => createImportPlaceholderDom(item.slotId, item.label),
      {
        slotId: item.slotId,
        key: item.slotId,
        side: 1,
      },
    ),
  );
  return DecorationSet.create(doc, decos);
}

export function imageImportPlugin() {
  return new Plugin<ImageImportPluginState>({
    key: imageImportPluginKey,
    state: {
      init: (): ImageImportPluginState => ({
        slots: [],
        decorations: DecorationSet.empty,
      }),
      apply(tr, value): ImageImportPluginState {
        const meta = tr.getMeta(imageImportPluginKey) as
          ImageImportMeta | undefined;
        if (meta?.type === "clear") {
          return { slots: [], decorations: DecorationSet.empty };
        }
        let nextSlots = value.slots;
        let changed = Boolean(meta);
        if (tr.docChanged && nextSlots.length > 0) {
          const maxPos = tr.doc.content.size;
          nextSlots = nextSlots.map((slot) => ({
            ...slot,
            pos: Math.max(0, Math.min(tr.mapping.map(slot.pos, -1), maxPos)),
          }));
          changed = true;
        }
        if (meta?.type === "remove") {
          nextSlots = nextSlots.filter((slot) => slot.slotId !== meta.slotId);
          changed = true;
        } else if (meta?.type === "add" && meta.items.length > 0) {
          const maxPos = tr.doc.content.size;
          const added = meta.items.map((item) => ({
            ...item,
            pos: Math.max(0, Math.min(item.pos, maxPos)),
          }));
          nextSlots = [...nextSlots, ...added];
          changed = true;
        }
        if (!changed) return value;
        return {
          slots: nextSlots,
          decorations: buildDecorations(tr.doc, nextSlots),
        };
      },
    },
    props: {
      decorations(state) {
        return (
          imageImportPluginKey.getState(state)?.decorations ??
          DecorationSet.empty
        );
      },
    },
  });
}

export function getImageImportSlotPos(
  state: EditorState,
  slotId: string,
): number | null {
  const pluginState = imageImportPluginKey.getState(state);
  const slot = pluginState?.slots.find((item) => item.slotId === slotId);
  return slot ? slot.pos : null;
}

/**
 * 将映射后的文档偏移规范化为可合法插入 `image` 块的精确位置。
 */
export function resolveImageInsertPos(
  doc: ProseMirrorNode,
  schema: Schema,
  rawPos: number,
): number | null {
  const imageType = schema.nodes.image;
  if (!imageType) return null;
  const clamped = Math.max(0, Math.min(rawPos, doc.content.size));
  const $pos = doc.resolve(clamped);
  if ($pos.parent.canReplaceWith($pos.index(), $pos.index(), imageType)) {
    return clamped;
  }
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const parent = $pos.node(depth - 1);
    const parentIndex = $pos.index(depth - 1);
    if (parent.canReplaceWith(parentIndex, parentIndex, imageType)) {
      return $pos.after(depth);
    }
  }
  return doc.content.size;
}

export function deriveImageLabel(src: string, alt?: string): string {
  const trimmedAlt = (alt ?? "").trim();
  if (src.startsWith("data:") || src.startsWith("blob:")) {
    return trimmedAlt || "粘贴图片";
  }
  try {
    const parsed = new URL(src);
    const segment = parsed.pathname.split("/").filter(Boolean).at(-1) ?? "";
    if (segment) {
      const decoded = decodeURIComponent(segment);
      if (decoded && decoded.length <= 64) return decoded;
      if (decoded) return `${decoded.slice(0, 61)}…`;
    }
  } catch {
    // ignore malformed URL
  }
  return trimmedAlt || "外部图片";
}

function extensionForMime(mediaType: string): string {
  switch (mediaType) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "image/svg+xml":
      return "svg";
    case "image/gif":
      return "gif";
    default:
      return "png";
  }
}

/**
 * 将 `data:image/...` URI 解码为可上传的 `File` 对象；不支持的格式或超限返回 null。
 */
export function extractDataUriImageFile(
  dataUri: string,
  label?: string,
): File | null {
  const comma = dataUri.indexOf(",");
  if (comma === -1 || !dataUri.startsWith("data:image/")) return null;
  const meta = dataUri.slice(5, comma);
  const payload = dataUri.slice(comma + 1);
  const parts = meta.split(";");
  let mediaType = parts[0]?.toLowerCase() ?? "";
  if (mediaType === "image/jpg") mediaType = "image/jpeg";
  if (
    ![
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/svg+xml",
      "image/gif",
    ].includes(mediaType)
  ) {
    return null;
  }
  const isBase64 = parts.slice(1).some((p) => p.toLowerCase() === "base64");
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    if (isBase64) {
      const binary = atob(payload.replace(/\s+/g, ""));
      const buffer = new ArrayBuffer(binary.length);
      bytes = new Uint8Array(buffer);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
    } else if (mediaType === "image/svg+xml") {
      const encoded = new TextEncoder().encode(decodeURIComponent(payload));
      const buffer = new ArrayBuffer(encoded.byteLength);
      bytes = new Uint8Array(buffer);
      bytes.set(encoded);
    } else {
      return null;
    }
  } catch {
    return null;
  }
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_UPLOAD_BYTES) {
    return null;
  }
  const ext = extensionForMime(mediaType);
  const baseName = (label ?? "")
    .trim()
    .replace(/[\\/\x00-\x1f]/g, "")
    .replace(/\.[^.]+$/, "");
  const fileName = `${baseName || "pasted-image"}.${ext}`;
  return new File([bytes], fileName, { type: mediaType });
}
