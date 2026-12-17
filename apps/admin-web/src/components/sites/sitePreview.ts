import type { KDocDocument } from "@docfabric/kdoc-tiptap";
import type { SitePreview } from "../../services/siteService.ts";

// View adapter over the formal Publication Manifest; no independent persisted
// body format or latest resolver. KDoc comes from the existing domain adapter.
export interface PreviewBindings {
  assets: {
    blockId: string;
    assetId: string;
    version: number;
    altText?: string;
  }[];
  drawings?: {
    blockId: string;
    drawingId: string;
    version: number;
    title?: string;
  }[];
  snippets: {
    blockId: string;
    snippetId: string;
    revision: number;
    locale: string;
  }[];
  documents: {
    blockId: string;
    occurrenceId?: string;
    documentId: string;
    targetLocale: string;
  }[];
}
export interface PreviewDocument {
  documentId: string;
  title: string;
  audience: string;
  route: string;
  revision: number;
  locale: { target: string; actual: string; fallback: boolean };
  body: KDocDocument;
  bindings: PreviewBindings;
}
export interface PreviewNavigation {
  kind: "group" | "page";
  label: string;
  target?: { kind: "document"; documentId: string };
  children?: PreviewNavigation[];
}
export interface PreviewExcerptTarget {
  documentId: string;
  revision: number;
  locale: PreviewDocument["locale"];
  title: string;
  blockId: string;
  content: KDocDocument["content"];
}
export interface PreviewExcerpt {
  sourceBlockId: string;
  sourceLocale?: string;
  available: boolean;
  target?: PreviewExcerptTarget;
}
export interface PreviewManifest {
  site: { name: string };
  schema: "publication";
  version: 1 | 2 | 3;
  locales: { targets: string[]; default: string };
  /** 仅历史 V1/V2 Publication 可能携带；V3 不含该字段。 */
  productVersion?: {
    name?: string;
    label?: string;
    productVersionId?: string;
  } | null;
  documents: PreviewDocument[];
  excerpts?: PreviewExcerpt[];
  faqs?: {
    faqId: string;
    route: string;
    revision: number;
    locale: PreviewDocument["locale"];
  }[];
  snippets: {
    snippetId: string;
    revision: number;
    locale: string;
    body: KDocDocument;
    bindings: PreviewBindings;
  }[];
  assets: {
    assetId: string;
    version: number;
    resource: { mediaType: string; sha256: string };
    defaultAltText: string;
    name?: string;
    byteSize?: number;
  }[];
  drawings?: {
    drawingId: string;
    version: number;
    resource: { path?: string; mediaType: string; sha256: string };
  }[];
  navigation: { targetLocale: string; items: PreviewNavigation[] }[];
}
export const previewManifest = (preview: SitePreview) =>
  preview.snapshot.manifest as unknown as PreviewManifest;
export const staleReasonLabels: Record<string, string> = {
  site_changed: "站点配置已变化",
  content_changed: "项目内容已变化，请重新核对来源",
  authorization_changed: "权限上下文已变化",
  archived: "项目或站点已归档",
};
/** Explicit allowlist: relative in-preview routes are resolved separately. */
export function previewSafeHref(href: string): string | undefined {
  return /^(https?:\/\/|mailto:)/i.test(href) ? href : undefined;
}

// Rich media that a browser can decode inside an `<img>` element. SVG stays
// inert in the image context (no scripts, external loads or plugins), so it
// renders exactly like the public reader instead of falling into the download
// fallback. PDF and every other media type stay downloadable resources.
const PREVIEW_IMAGE_TYPES = /^image\/(png|jpeg|gif|webp|svg\+xml|avif)$/;

/** Data URL for the exact verified preview resource bytes. */
export function previewResourceDataUrl(
  mediaType: string,
  content: string,
): string {
  const type = PREVIEW_IMAGE_TYPES.test(mediaType)
    ? mediaType
    : "application/octet-stream";
  return `data:${type};base64,${content}`;
}

/** 将净化后的 UTF-8 SVG 文本转为 data URL，供 PreviewReader 在惰性 `<img>` 中安全渲染。 */
export function svgTextToDataUrl(svgText: string): string {
  const bytes = new TextEncoder().encode(svgText);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

type FrozenFaqPayload = {
  faqId: string;
  revision: number;
  locale: PreviewDocument["locale"];
  question: string;
  audience: string;
  answer: KDocDocument;
  bindings: PreviewBindings;
};

export function previewFaqs(
  preview: SitePreview,
  manifest: PreviewManifest,
): PreviewDocument[] {
  const payloads = (preview.faqPayloads ?? []) as unknown as FrozenFaqPayload[];
  return (manifest.faqs ?? []).flatMap((entry) => {
    const payload = payloads.find(
      (p) =>
        p.faqId === entry.faqId &&
        p.revision === entry.revision &&
        p.locale.target === entry.locale.target,
    );
    if (!payload) return [];
    return [
      {
        documentId: entry.faqId,
        route: entry.route,
        revision: entry.revision,
        locale: entry.locale,
        title: payload.question,
        audience: payload.audience,
        body: payload.answer,
        bindings: payload.bindings,
      },
    ];
  });
}
