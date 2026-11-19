import type { KDocNode } from "@docfabric/kdoc-renderer";
import {
  EditorError,
  type EditorService,
  type ReferenceDocument,
  type Revision,
  type WorkingCopy,
} from "../services/editorService.ts";

export const referenceUnavailable = "目标不可用或不可见";
export const referenceRefreshMs = 15_000;

export interface ReferenceHeading {
  id: string;
  title: string;
  level: number;
}

export interface CurrentDocumentContext {
  documentId: string;
  title: string;
  locale: string;
  spaceName?: string;
  body: unknown;
}

export type ReferenceSectionSource = "live" | "draft" | "approved";

export interface ReferenceSections {
  liveHeadings: ReferenceHeading[] | null;
  draft: WorkingCopy | null;
  draftHeadings: ReferenceHeading[];
  approved: Revision | null;
  approvedHeadings: ReferenceHeading[];
  hasVariant: boolean;
  variantArchived: boolean;
  defaultSource: ReferenceSectionSource | null;
}

/**
 * Document link switches default to enabled once all consumers support V1
 * inline links and V2 cross-site links. Setting the Vite build flag to
 * "false" or "0" disables the console entry for stop-write rollback.
 */
export function isDocumentLinkFlagEnabled(raw: unknown): boolean {
  if (typeof raw !== "string") return true;
  const normalized = raw.trim().toLowerCase();
  return normalized !== "false" && normalized !== "0";
}

export function referenceVariant(document: ReferenceDocument, locale: string) {
  return document.variants.find((variant) => variant.locale === locale);
}

export async function readReferenceTarget(
  service: EditorService,
  projectId: string,
  documentId: string,
  signal?: AbortSignal,
) {
  const { value } = await service.getDocument(documentId, {
    projectId,
    signal,
  });
  if (value.projectId !== projectId || value.documentId !== documentId)
    throw new EditorError(404, null);
  return value;
}

export async function readApprovedReference(
  service: EditorService,
  document: ReferenceDocument,
  locale: string,
  signal?: AbortSignal,
) {
  const variant = referenceVariant(document, locale);
  const revisionNo = variant?.approvedRevision;
  if (!revisionNo || variant.editorialState === "archived") return null;
  const revision = await service.getRevision(
    document.documentId,
    locale,
    revisionNo,
    signal,
  );
  if (
    !revision ||
    revision.documentId !== document.documentId ||
    revision.locale !== locale ||
    revision.revision !== revisionNo
  )
    throw new Error("已批准修订暂不可用");
  return revision;
}

export function* referenceBlocks(
  nodes: readonly KDocNode[],
): Generator<KDocNode> {
  for (const node of nodes) {
    yield node;
    if (node.content) yield* referenceBlocks(node.content);
  }
}

interface UnknownNode {
  type?: unknown;
  id?: unknown;
  text?: unknown;
  attrs?: Record<string, unknown>;
  content?: unknown[];
}

function nodeBlockId(node: UnknownNode): string {
  if (typeof node.id === "string" && node.id) return node.id;
  const attrId = node.attrs?.id;
  return typeof attrId === "string" && attrId ? attrId : "";
}

function extractPlainText(node: UnknownNode): string {
  if (node.type === "text" && typeof node.text === "string") return node.text;
  if (node.type === "hardBreak") return " ";
  if (node.type === "mention") {
    const userId = node.attrs?.userId;
    return typeof userId === "string" && userId ? `@${userId}` : "";
  }
  if (!Array.isArray(node.content)) return "";
  return node.content
    .map((child) =>
      child && typeof child === "object"
        ? extractPlainText(child as UnknownNode)
        : "",
    )
    .join("");
}

/** Collect every block ID from either KDoc or Tiptap JSON body content. */
export function extractBodyBlockIds(body: unknown): Set<string> {
  const ids = new Set<string>();
  const walk = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    const node = value as UnknownNode;
    if (node.type !== "text") {
      const id = nodeBlockId(node);
      if (id) ids.add(id);
    }
    if (Array.isArray(node.content)) walk(node.content);
  };
  if (Array.isArray(body)) walk(body);
  else if (body && typeof body === "object")
    walk((body as { content?: unknown }).content);
  return ids;
}

/** Extract heading sections from either KDoc or Tiptap JSON body content. */
export function extractBodyHeadings(body: unknown): ReferenceHeading[] {
  const headings: ReferenceHeading[] = [];
  const walk = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    const node = value as UnknownNode;
    if (node.type === "codeBlock") return;
    if (node.type === "heading") {
      const id = nodeBlockId(node);
      if (id) {
        const level = Number(node.attrs?.level ?? 1);
        headings.push({
          id,
          title: extractPlainText(node).trim() || "无标题章节",
          level: Number.isFinite(level) && level >= 1 && level <= 6 ? level : 1,
        });
      }
      return;
    }
    if (Array.isArray(node.content)) walk(node.content);
  };
  if (Array.isArray(body)) walk(body);
  else if (body && typeof body === "object")
    walk((body as { content?: unknown }).content);
  return headings;
}

export function headingsEqual(
  a: readonly ReferenceHeading[],
  b: readonly ReferenceHeading[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].id !== b[i].id ||
      a[i].title !== b[i].title ||
      a[i].level !== b[i].level
    ) {
      return false;
    }
  }
  return true;
}

export function referenceHeadings(nodes: readonly KDocNode[]) {
  return extractBodyHeadings(nodes);
}

export async function readReferenceDraft(
  service: EditorService,
  document: ReferenceDocument,
  locale: string,
  signal?: AbortSignal,
): Promise<WorkingCopy | null> {
  const variant = referenceVariant(document, locale);
  if (
    !variant ||
    variant.editorialState === "archived" ||
    !service.getWorkingCopy
  )
    return null;
  const draft = await service.getWorkingCopy(
    document.documentId,
    locale,
    signal,
  );
  if (
    !draft ||
    draft.documentId !== document.documentId ||
    draft.locale !== locale
  ) {
    throw new Error("草稿暂不可用");
  }
  return draft;
}

export async function readReferenceSections(
  service: EditorService,
  document: ReferenceDocument,
  locale: string,
  signal?: AbortSignal,
  currentDocument?: CurrentDocumentContext,
): Promise<ReferenceSections> {
  const isLiveCurrent = Boolean(
    currentDocument &&
    currentDocument.documentId === document.documentId &&
    currentDocument.locale === locale,
  );
  const variant = referenceVariant(document, locale);
  if (!isLiveCurrent && !variant) {
    return {
      liveHeadings: null,
      draft: null,
      draftHeadings: [],
      approved: null,
      approvedHeadings: [],
      hasVariant: false,
      variantArchived: false,
      defaultSource: null,
    };
  }
  if (!isLiveCurrent && variant?.editorialState === "archived") {
    return {
      liveHeadings: null,
      draft: null,
      draftHeadings: [],
      approved: null,
      approvedHeadings: [],
      hasVariant: true,
      variantArchived: true,
      defaultSource: null,
    };
  }
  if (isLiveCurrent && currentDocument) {
    const liveHeadings = extractBodyHeadings(currentDocument.body);
    const approved = await readApprovedReference(
      service,
      document,
      locale,
      signal,
    );
    const approvedHeadings = approved ? extractBodyHeadings(approved.body) : [];
    return {
      liveHeadings,
      draft: null,
      draftHeadings: liveHeadings,
      approved,
      approvedHeadings,
      hasVariant: true,
      variantArchived: variant?.editorialState === "archived",
      defaultSource: "live",
    };
  }
  const [approved, draft] = await Promise.all([
    readApprovedReference(service, document, locale, signal),
    readReferenceDraft(service, document, locale, signal),
  ]);
  const approvedHeadings = approved ? extractBodyHeadings(approved.body) : [];
  const draftHeadings = draft ? extractBodyHeadings(draft.body) : [];
  let defaultSource: ReferenceSectionSource | null = null;
  if (draftHeadings.length > 0) {
    defaultSource =
      approved && headingsEqual(draftHeadings, approvedHeadings)
        ? "approved"
        : "draft";
  } else if (approvedHeadings.length > 0) {
    defaultSource = "approved";
  } else if (draft) {
    defaultSource = "draft";
  } else if (approved) {
    defaultSource = "approved";
  }
  return {
    liveHeadings: null,
    draft,
    draftHeadings,
    approved,
    approvedHeadings,
    hasVariant: true,
    variantArchived: false,
    defaultSource,
  };
}
