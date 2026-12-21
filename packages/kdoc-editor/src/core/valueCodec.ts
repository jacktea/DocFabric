// 编辑器多格式输入输出编解码器（valueFormat="kdoc" | "tiptap" | "html"）。
// 复用 @docfabric/kdoc-renderer 的封闭 Schema htmlToKdoc / kdocToHtml，
// 保持 KDoc V1 为长期领域格式，同时兼容外部集成的双轨图片（external-allowed）。

import type { JSONContent } from "@tiptap/core";
import {
  KDOC_ZH_LABELS,
  htmlToKdoc,
  kdocToHtml,
  kdocToHtmlAsync,
  kdocUiLabels,
  type KDocDocument as RendererKDocDocument,
  type KDocNode,
  type KdocHtmlImportWarning,
  type KdocImageSourceMode,
  type KdocImageSrcPolicy,
  type KdocResourceAdapter,
} from "@docfabric/kdoc-renderer";
import {
  kdocToTiptap,
  tiptapToKdoc,
  type KDocDocument,
} from "@docfabric/kdoc-tiptap";
import { newBlockId, toKdocInput } from "./extensions.ts";

export type KdocEditorValueFormat = "kdoc" | "tiptap" | "html";
export type KdocEditorTheme = "light" | "dark" | "auto";
export type KdocEditorInput = JSONContent | KDocDocument | string;

export interface KdocEditorValue {
  kdoc: KDocDocument;
  tiptap: JSONContent;
  html: string;
}

export interface NormalizeEditorInputOptions extends KdocImageSrcPolicy {
  format?: KdocEditorValueFormat;
  imageSourceMode?: KdocImageSourceMode;
  resourceAdapter?: KdocResourceAdapter | null;
}

export interface NormalizedEditorInputResult {
  format: KdocEditorValueFormat;
  tiptap: JSONContent;
  warnings: readonly KdocHtmlImportWarning[];
}

function emptyTiptapDoc(): JSONContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", attrs: { id: newBlockId() } }],
  };
}

function isKdocDocumentLike(
  value: unknown,
): value is { schema?: string; type?: string; content: readonly KDocNode[] } {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { content?: unknown }).content) &&
    ((value as { schema?: unknown }).schema === "kdoc" ||
      (value as { type?: unknown }).type === "document")
  );
}

function isTiptapDocumentLike(value: unknown): value is JSONContent {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "doc"
  );
}

export function kdocNodesToTiptapDoc(nodes: readonly KDocNode[]): JSONContent {
  const convert = (node: KDocNode): JSONContent => {
    const { id, attrs, content, ...rest } = node;
    const out: JSONContent = {
      ...(rest as Record<string, unknown>),
      type: node.type === "divider" ? "horizontalRule" : node.type,
    };
    if (id !== undefined || attrs !== undefined) {
      out.attrs = {
        ...((attrs ?? {}) as Record<string, unknown>),
        ...(id !== undefined ? { id } : {}),
      };
    }
    if (Array.isArray(content)) {
      out.content = content.map(convert);
    }
    return out;
  };
  const converted = nodes.map(convert);
  return converted.length > 0
    ? { type: "doc", content: converted }
    : emptyTiptapDoc();
}

export function detectEditorValueFormat(
  value: unknown,
  explicitFormat?: KdocEditorValueFormat,
): KdocEditorValueFormat {
  if (explicitFormat) return explicitFormat;
  if (typeof value === "string") return "html";
  if (isKdocDocumentLike(value)) return "kdoc";
  return "tiptap";
}

export function normalizeEditorInputToTiptap(
  input: unknown,
  options: NormalizeEditorInputOptions = {},
): NormalizedEditorInputResult {
  const format = detectEditorValueFormat(input, options.format);
  const imageSourceMode: KdocImageSourceMode =
    options.imageSourceMode ??
    options.resourceAdapter?.imageSourceMode ??
    "asset-only";

  if (format === "html") {
    const htmlStr = typeof input === "string" ? input : "";
    const imported = htmlToKdoc(htmlStr, {
      imageSourceMode,
      resourceAdapter: options.resourceAdapter,
      allowLoopbackHttp: options.allowLoopbackHttp,
      allowedImageSchemes: options.allowedImageSchemes,
      allocateId: newBlockId,
    });
    const converted = kdocToTiptap(imported.document);
    const tiptap = converted.ok
      ? (converted.value as JSONContent)
      : kdocNodesToTiptapDoc(imported.document.content);
    return {
      format,
      tiptap:
        Array.isArray(tiptap.content) && tiptap.content.length > 0
          ? tiptap
          : emptyTiptapDoc(),
      warnings: imported.warnings,
    };
  }

  if (format === "kdoc") {
    const converted = kdocToTiptap(input);
    if (converted.ok) {
      const val = converted.value as JSONContent;
      return {
        format,
        tiptap:
          Array.isArray(val.content) && val.content.length > 0
            ? val
            : emptyTiptapDoc(),
        warnings: [],
      };
    }
    if (imageSourceMode === "external-allowed" && isKdocDocumentLike(input)) {
      return {
        format,
        tiptap: kdocNodesToTiptapDoc(input.content),
        warnings: [],
      };
    }
    return { format, tiptap: emptyTiptapDoc(), warnings: [] };
  }

  if (isTiptapDocumentLike(input)) {
    return {
      format: "tiptap",
      tiptap:
        Array.isArray(input.content) && input.content.length > 0
          ? input
          : emptyTiptapDoc(),
      warnings: [],
    };
  }

  return { format: "tiptap", tiptap: emptyTiptapDoc(), warnings: [] };
}

function tiptapNodeToEmbedKdocNode(node: JSONContent): KDocNode {
  const type = (
    node.type === "horizontalRule" ? "divider" : (node.type ?? "paragraph")
  ) as KDocNode["type"];
  const out: KDocNode = { type };
  if (node.attrs && typeof node.attrs === "object") {
    const attrsCopy = { ...(node.attrs as Record<string, unknown>) };
    if (typeof attrsCopy.id === "string" && attrsCopy.id) {
      out.id = attrsCopy.id;
    }
    delete attrsCopy.id;
    const cleaned = Object.fromEntries(
      Object.entries(attrsCopy).filter(
        ([, val]) => val !== null && val !== undefined,
      ),
    );
    if (Object.keys(cleaned).length > 0) {
      out.attrs = cleaned as KDocNode["attrs"];
    }
  }
  if (Array.isArray(node.content)) {
    out.content = node.content.map(tiptapNodeToEmbedKdocNode);
  }
  if (typeof node.text === "string") {
    out.text = node.text;
  }
  if (Array.isArray(node.marks) && node.marks.length > 0) {
    out.marks = node.marks as KDocNode["marks"];
  }
  return out;
}

export function tiptapJsonToKdocDocument(
  tiptap: JSONContent,
  options: {
    imageSourceMode?: KdocImageSourceMode;
    /** Caller already ran toKdocInput (for example `editorJSON`). */
    normalized?: boolean;
  } = {},
): KDocDocument {
  const normalized = options.normalized ? tiptap : toKdocInput(tiptap);
  const converted = tiptapToKdoc(normalized);
  if (converted.ok) {
    return converted.value;
  }
  if (
    options.imageSourceMode === "external-allowed" &&
    Array.isArray(normalized.content)
  ) {
    return {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: normalized.content.map(tiptapNodeToEmbedKdocNode),
    } as unknown as KDocDocument;
  }
  const content = Array.isArray(normalized.content)
    ? normalized.content.map(tiptapNodeToEmbedKdocNode)
    : [];
  return {
    schema: "kdoc",
    version: 1,
    type: "document",
    content,
  } as unknown as KDocDocument;
}

export function tiptapJsonToHtml(
  tiptap: JSONContent,
  options: {
    resourceAdapter?: KdocResourceAdapter | null;
    imageSourceMode?: KdocImageSourceMode;
    allowLoopbackHttp?: boolean;
    allowedImageSchemes?: readonly string[];
    locale?: string;
    normalized?: boolean;
  } = {},
): string {
  const kdoc = tiptapJsonToKdocDocument(tiptap, options);
  return kdocDocumentToHtml(kdoc, options);
}

/** Render an already-converted KDoc document without re-normalizing Tiptap. */
export function kdocDocumentToHtml(
  kdoc: KDocDocument,
  options: {
    resourceAdapter?: KdocResourceAdapter | null;
    imageSourceMode?: KdocImageSourceMode;
    allowLoopbackHttp?: boolean;
    allowedImageSchemes?: readonly string[];
    locale?: string;
  } = {},
): string {
  const labels = options.locale ? kdocUiLabels(options.locale) : KDOC_ZH_LABELS;
  return kdocToHtml(kdoc as unknown as RendererKDocDocument, {
    resourceAdapter: options.resourceAdapter,
    imageSourceMode: options.imageSourceMode,
    allowLoopbackHttp: options.allowLoopbackHttp,
    allowedImageSchemes: options.allowedImageSchemes,
    labels,
  });
}

export async function tiptapJsonToHtmlAsync(
  tiptap: JSONContent,
  options: {
    resourceAdapter?: KdocResourceAdapter | null;
    imageSourceMode?: KdocImageSourceMode;
    allowLoopbackHttp?: boolean;
    allowedImageSchemes?: readonly string[];
    locale?: string;
    signal?: AbortSignal;
  } = {},
): Promise<string> {
  const kdoc = tiptapJsonToKdocDocument(tiptap, options);
  const labels = options.locale ? kdocUiLabels(options.locale) : KDOC_ZH_LABELS;
  return kdocToHtmlAsync(kdoc as unknown as RendererKDocDocument, {
    resourceAdapter: options.resourceAdapter,
    imageSourceMode: options.imageSourceMode,
    allowLoopbackHttp: options.allowLoopbackHttp,
    allowedImageSchemes: options.allowedImageSchemes,
    labels,
    signal: options.signal,
  });
}
