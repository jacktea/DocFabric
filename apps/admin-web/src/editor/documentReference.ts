import type { KDocMark, KDocNode } from "@docfabric/kdoc-renderer";
import {
  EditorError,
  type EditorService,
  type ReferenceDocument,
  type Revision,
  type WorkingCopy,
} from "../services/editorService.ts";

export const referenceUnavailable = "目标不可用或不可见";
export const referenceRefreshMs = 15_000;

export interface ReferenceBlock {
  id: string;
  type: string;
  label: string;
  preview: string;
  depth: number;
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
  liveBlocks: ReferenceBlock[] | null;
  draft: WorkingCopy | null;
  draftBlocks: ReferenceBlock[];
  approved: Revision | null;
  approvedBlocks: ReferenceBlock[];
  hasVariant: boolean;
  variantArchived: boolean;
  defaultSource: ReferenceSectionSource | null;
}

/** Text-bearing blocks ADR-055 §5 allows as an excerpt root. */
const excerptRootTypes = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
  "divider",
  "horizontalRule",
  "bulletList",
  "orderedList",
  "taskList",
  "table",
  "callout",
  "steps",
  "tabs",
  "details",
  "mathBlock",
  "mermaidBlock",
]);

/** Blocks that can never be frozen, no matter where they appear. */
const excerptBindingTypes = new Set([
  "image",
  "attachment",
  "snippetRef",
  "documentRef",
  "apiRef",
  "embed",
]);

const blockLabels: Record<string, string> = {
  paragraph: "段落",
  blockquote: "引用块",
  codeBlock: "代码块",
  divider: "分隔线",
  horizontalRule: "分隔线",
  bulletList: "无序列表",
  orderedList: "有序列表",
  taskList: "任务列表",
  table: "表格",
  callout: "提示框",
  steps: "步骤",
  tabs: "标签页",
  details: "折叠块",
  mathBlock: "数学公式",
  mermaidBlock: "Mermaid 图表",
};

/**
 * Document link switches default to enabled because every consumer supports
 * V1 inline links. Setting the Vite build flag to "false" or "0" disables the
 * console entry for stop-write rollback.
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
  if (node.type === "inlineMath" || node.type === "mathBlock") {
    const latex = node.attrs?.latex;
    return typeof latex === "string" ? latex : "";
  }
  if (node.type === "mermaidBlock") {
    const code = node.attrs?.code;
    return typeof code === "string" ? code : "";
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

function blockLabel(type: string, node: UnknownNode): string {
  if (type === "heading") {
    const level = Number(node.attrs?.level ?? 1);
    return Number.isFinite(level) && level >= 1 && level <= 6
      ? `标题 ${level}`
      : "标题";
  }
  if (type === "codeBlock") {
    const language = node.attrs?.language;
    return typeof language === "string" && language
      ? `代码块 · ${language}`
      : "代码块";
  }
  return blockLabels[type] ?? type;
}

/**
 * Extract every selectable text-bearing block from either KDoc or Tiptap JSON.
 *
 * The traversal mirrors extractBodyHeadings' boundary: it never descends into
 * a listed block or a codeBlock, keeps the stable block ID, and de-duplicates
 * by ID within one document. Binding leaves and snippet/document references
 * are not offered because they cannot be frozen as a paragraph excerpt.
 */
export function extractBodyBlocks(body: unknown): ReferenceBlock[] {
  const blocks: ReferenceBlock[] = [];
  const seen = new Set<string>();
  const walk = (value: unknown, depth: number) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth);
      return;
    }
    if (!value || typeof value !== "object") return;
    const node = value as UnknownNode;
    if (node.type === "text") return;
    const type = typeof node.type === "string" ? node.type : "";
    if (type === "codeBlock") {
      const id = nodeBlockId(node);
      if (id && !seen.has(id)) {
        seen.add(id);
        blocks.push({
          id,
          type,
          label: blockLabel(type, node),
          preview: extractPlainText(node).trim() || "（空代码块）",
          depth,
        });
      }
      return;
    }
    if (excerptRootTypes.has(type)) {
      const id = nodeBlockId(node);
      if (id && !seen.has(id)) {
        seen.add(id);
        blocks.push({
          id,
          type,
          label: blockLabel(type, node),
          preview:
            type === "divider" || type === "horizontalRule"
              ? "分隔线"
              : extractPlainText(node).trim() || "（无文字内容）",
          depth,
        });
      }
      // A listed block is an excerpt root; its descendants are not separate
      // choices, which keeps one reference per rendered block.
      return;
    }
    if (Array.isArray(node.content)) walk(node.content, depth);
  };
  if (Array.isArray(body)) walk(body, 0);
  else if (body && typeof body === "object")
    walk((body as { content?: unknown }).content, 0);
  return blocks;
}

export function blocksEqual(
  a: readonly ReferenceBlock[],
  b: readonly ReferenceBlock[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].id !== b[i].id ||
      a[i].type !== b[i].type ||
      a[i].preview !== b[i].preview
    ) {
      return false;
    }
  }
  return true;
}

interface ResolvedBodyBlock {
  type: string;
  content: import("@docfabric/kdoc-renderer").KDocNode[];
}

interface RawNode {
  type?: unknown;
  id?: unknown;
  attrs?: Record<string, unknown>;
  content?: unknown[];
  text?: unknown;
  marks?: unknown[];
}

/** Deep-normalize a Tiptap/KDoc subtree into the KDoc block shape. */
function normalizeKdocNode(node: RawNode, keepLinks = false): KDocNode {
  const attrs = { ...(node.attrs ?? {}) };
  const id =
    typeof node.id === "string"
      ? node.id
      : typeof attrs.id === "string"
        ? (attrs.id as string)
        : undefined;
  delete attrs.id;
  const type = node.type === "horizontalRule" ? "divider" : String(node.type);
  const out: KDocNode = { type };
  if (id) out.id = id;
  if (
    type !== "text" &&
    (Object.keys(attrs).length > 0 || type !== "paragraph")
  )
    out.attrs = attrs as KDocNode["attrs"];
  if (typeof node.text === "string") out.text = node.text;
  if (Array.isArray(node.marks)) {
    const marks = (node.marks as KDocMark[]).filter(
      (mark) =>
        mark &&
        typeof mark === "object" &&
        (keepLinks || (mark.type !== "link" && mark.type !== "documentLink")),
    );
    if (marks.length > 0) out.marks = marks;
  }
  if (Array.isArray(node.content))
    out.content = node.content.map((child) =>
      normalizeKdocNode(child as RawNode, keepLinks),
    );
  return out;
}

/**
 * Normalize either KDoc or Tiptap body JSON into the node list the shared
 * renderer expects. The editor keeps block ids inside `attrs.id` and writes
 * `horizontalRule`, so a raw editor body would otherwise lose every block
 * anchor. Links stay intact here: the picker preview is read-only, not a
 * frozen excerpt.
 */
export function toKdocPreviewNodes(body: unknown): KDocNode[] {
  const container = Array.isArray(body)
    ? body
    : body &&
        typeof body === "object" &&
        Array.isArray((body as RawNode).content)
      ? ((body as RawNode).content ?? [])
      : [];
  return container.map((child) => normalizeKdocNode(child as RawNode, true));
}

/**
 * Resolve a click inside rendered document HTML to the selectable excerpt
 * root. `blockIdChain` starts at the deepest block and walks towards the body;
 * inner blocks (list items, table cells, paragraphs inside a callout) are not
 * excerpt roots, so the nearest ancestor in the selectable set wins.
 */
export function resolveSelectableBlockId(
  blockIdChain: readonly string[],
  selectable: ReadonlySet<string>,
): string | null {
  for (const id of blockIdChain) {
    if (selectable.has(id)) return id;
  }
  return null;
}

/** A documentRef may target any block, but the frozen excerpt cannot contain
 * images, attachments, snippets, refs, API leaves or embeds (ADR-055 §5). */
function blockCanBeExcerpt(node: RawNode): boolean {
  const type = String(node.type ?? "");
  if (excerptBindingTypes.has(type)) return false;
  if (!Array.isArray(node.content)) return true;
  return node.content.every((child) => blockCanBeExcerpt(child as RawNode));
}

/**
 * Locate one block by its stable ID in a KDoc or Tiptap body and return its
 * normalized, link-degraded subtree. Returns null when the block is missing or
 * its subtree contains a binding block.
 */
export function findBodyBlock(
  body: unknown,
  blockId: string,
): ResolvedBodyBlock | null {
  if (!blockId) return null;
  let found: RawNode | null = null;
  const walk = (value: unknown) => {
    if (found) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    const node = value as RawNode;
    if (nodeBlockId(node) === blockId && node.type !== "text") {
      found = node;
      return;
    }
    if (Array.isArray(node.content)) walk(node.content);
  };
  if (Array.isArray(body)) walk(body);
  else if (body && typeof body === "object")
    walk((body as { content?: unknown }).content);
  const node = found as RawNode | null;
  if (!node || !blockCanBeExcerpt(node)) return null;
  return {
    type: String(node.type ?? ""),
    content: [normalizeKdocNode(node)],
  };
}

const PREVIEW_MAX_BLOCKS = 3;
const PREVIEW_MAX_CHARS = 220;
const PREVIEW_SOFT_STOP_CHARS = 140;

function sanitizePreviewNode(node: KDocNode): KDocNode | null {
  if (excerptBindingTypes.has(node.type)) return null;
  if (node.type === "text") {
    return node.text ? node : null;
  }
  if (!Array.isArray(node.content)) {
    return node.type === "divider" ? null : node;
  }
  const children = node.content
    .map((child) => sanitizePreviewNode(child))
    .filter((child): child is KDocNode => child !== null);
  if (children.length === 0 && !["hardBreak", "mention"].includes(node.type)) {
    return null;
  }
  if (node.type === "table") {
    const rows = children.slice(0, 3);
    return rows.length > 0 ? { ...node, content: rows } : null;
  }
  if (node.type === "tabs") {
    const firstTab = children[0];
    if (!firstTab?.content?.length) return null;
    return firstTab.content[0] ?? null;
  }
  return { ...node, content: children };
}

function truncatePreviewNode(
  node: KDocNode,
  budget: { remaining: number; truncated: boolean },
): KDocNode | null {
  if (budget.remaining <= 0) {
    budget.truncated = true;
    return null;
  }
  if (node.type === "text") {
    const text = node.text ?? "";
    if (!text) return null;
    if (text.length <= budget.remaining) {
      budget.remaining -= text.length;
      return node;
    }
    const slice = text.slice(0, budget.remaining).trimEnd();
    budget.remaining = 0;
    budget.truncated = true;
    return { ...node, text: `${slice}…` };
  }
  if (node.type === "hardBreak" || node.type === "mention") {
    return node;
  }
  if (!Array.isArray(node.content)) {
    return node;
  }
  if (node.type === "table") {
    const rows = node.content.slice(0, 3);
    const chars = extractPlainText({ content: rows } as UnknownNode).length;
    budget.remaining = Math.max(0, budget.remaining - Math.max(chars, 60));
    if (node.content.length > 3) budget.truncated = true;
    return { ...node, content: rows };
  }
  const nextChildren: KDocNode[] = [];
  for (const child of node.content) {
    if (budget.remaining <= 0) {
      budget.truncated = true;
      break;
    }
    const trimmed = truncatePreviewNode(child, budget);
    if (trimmed) nextChildren.push(trimmed);
  }
  if (nextChildren.length === 0) return null;
  return { ...node, content: nextChildren };
}

/**
 * 为整篇文档文字链接生成简要预览摘要（无需完整内容）：跳过空白与不可独立
 * 渲染的媒体/引用叶子，保留最多 3 个非空块并限制总字符数在 ~220 字以内。
 */
export function extractDocumentPreviewExcerpt(
  body: unknown,
): KDocNode[] | null {
  const rawBlocks = Array.isArray(body)
    ? body
    : body &&
        typeof body === "object" &&
        Array.isArray((body as RawNode).content)
      ? ((body as RawNode).content ?? [])
      : [];
  if (rawBlocks.length === 0) return null;

  const previewNodes: KDocNode[] = [];
  const budget = { remaining: PREVIEW_MAX_CHARS, truncated: false };

  for (const raw of rawBlocks) {
    if (!raw || typeof raw !== "object") continue;
    const normalized = sanitizePreviewNode(normalizeKdocNode(raw as RawNode));
    if (!normalized) continue;
    const trimmed = truncatePreviewNode(normalized, budget);
    if (!trimmed) break;
    previewNodes.push(trimmed);
    const used = PREVIEW_MAX_CHARS - budget.remaining;
    if (
      previewNodes.length >= PREVIEW_MAX_BLOCKS ||
      used >= PREVIEW_SOFT_STOP_CHARS ||
      budget.truncated
    ) {
      break;
    }
  }

  return previewNodes.length > 0 ? previewNodes : null;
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
      liveBlocks: null,
      draft: null,
      draftBlocks: [],
      approved: null,
      approvedBlocks: [],
      hasVariant: false,
      variantArchived: false,
      defaultSource: null,
    };
  }
  if (!isLiveCurrent && variant?.editorialState === "archived") {
    return {
      liveBlocks: null,
      draft: null,
      draftBlocks: [],
      approved: null,
      approvedBlocks: [],
      hasVariant: true,
      variantArchived: true,
      defaultSource: null,
    };
  }
  if (isLiveCurrent && currentDocument) {
    const liveBlocks = extractBodyBlocks(currentDocument.body);
    const approved = await readApprovedReference(
      service,
      document,
      locale,
      signal,
    );
    const approvedBlocks = approved ? extractBodyBlocks(approved.body) : [];
    return {
      liveBlocks,
      draft: null,
      draftBlocks: liveBlocks,
      approved,
      approvedBlocks,
      hasVariant: true,
      variantArchived: variant?.editorialState === "archived",
      defaultSource: "live",
    };
  }
  const [approved, draft] = await Promise.all([
    readApprovedReference(service, document, locale, signal),
    readReferenceDraft(service, document, locale, signal),
  ]);
  const approvedBlocks = approved ? extractBodyBlocks(approved.body) : [];
  const draftBlocks = draft ? extractBodyBlocks(draft.body) : [];
  let defaultSource: ReferenceSectionSource | null = null;
  if (draftBlocks.length > 0) {
    defaultSource =
      approved && blocksEqual(draftBlocks, approvedBlocks)
        ? "approved"
        : "draft";
  } else if (approvedBlocks.length > 0) {
    defaultSource = "approved";
  } else if (draft) {
    defaultSource = "draft";
  } else if (approved) {
    defaultSource = "approved";
  }
  return {
    liveBlocks: null,
    draft,
    draftBlocks,
    approved,
    approvedBlocks,
    hasVariant: true,
    variantArchived: false,
    defaultSource,
  };
}
