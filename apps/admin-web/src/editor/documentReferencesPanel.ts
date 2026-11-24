import type { DocumentHealth, HealthIssue } from "../services/editorService.ts";

export type DraftReferenceKind =
  | "image"
  | "attachment"
  | "snippetRef"
  | "documentRef"
  | "documentLink"
  | "apiRef"
  | "embed";

export interface DraftReferenceItem {
  key: string;
  kind: DraftReferenceKind;
  blockId: string;
  targetId: string;
  anchor: string | null;
  operationId: string | null;
  snippetRevision?: number;
  altText?: string;
  provider?: string;
  resourceId?: string;
  linkText: string;
  blockExcerpt: string;
  rawNode: {
    type: string;
    id?: string;
    assetId?: string;
    altText?: string;
    snippetId?: string;
    revision?: number;
    documentId?: string;
    apiDefinitionId?: string;
    operationId?: string;
    provider?: string;
    resourceId?: string;
  };
}

export interface CurrentDraftPanelEntry {
  key: string;
  kind: DraftReferenceKind | HealthIssue["referenceType"];
  blockId: string;
  targetId: string;
  anchor: string | null;
  operationId: string | null;
  draftRef: DraftReferenceItem | null;
  issue: HealthIssue | null;
  status: "broken" | "unverified" | "healthy";
}

export interface CurrentDraftPanelData {
  entries: CurrentDraftPanelEntry[];
  externalLinks: CurrentDraftPanelEntry[];
  brokenCount: number;
  unverifiedCount: number;
}

const BLOCK_REF_TYPES = new Set([
  "image",
  "attachment",
  "snippetRef",
  "documentRef",
  "apiRef",
  "embed",
]);

function nodeIdOf(node: Record<string, unknown>): string {
  if (typeof node.id === "string" && node.id) return node.id;
  const attrs = node.attrs as Record<string, unknown> | undefined;
  if (attrs && typeof attrs.id === "string" && attrs.id) return attrs.id;
  return "";
}

function collectPlainText(node: unknown, chunks: string[], limit = 160): void {
  if (!node || typeof node !== "object") return;
  if (chunks.join("").length >= limit) return;
  const obj = node as Record<string, unknown>;
  if (obj.type === "text" && typeof obj.text === "string") {
    chunks.push(obj.text);
    return;
  }
  if (obj.type === "hardBreak") {
    chunks.push(" ");
    return;
  }
  if (Array.isArray(obj.content)) {
    for (const child of obj.content) {
      collectPlainText(child, chunks, limit);
      if (chunks.join("").length >= limit) break;
    }
  }
}

function excerptOfNode(node: unknown, maxLen = 110): string {
  const chunks: string[] = [];
  collectPlainText(node, chunks, maxLen + 20);
  const normalized = chunks.join("").replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  return normalized.length > maxLen
    ? `${normalized.slice(0, maxLen).trimEnd()}…`
    : normalized;
}

/**
 * Extracts all structured references (block-level resources and inline
 * `documentLink` marks) from a KDoc or Tiptap document body.
 */
export function extractDraftReferences(body: unknown): DraftReferenceItem[] {
  const refs: DraftReferenceItem[] = [];

  const walk = (
    node: unknown,
    enclosingBlock: { id: string; excerpt: string },
  ) => {
    if (!node || typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    const type = typeof obj.type === "string" ? obj.type : "";
    const attrs = (obj.attrs as Record<string, unknown> | undefined) ?? {};
    const ownId = nodeIdOf(obj);

    if (BLOCK_REF_TYPES.has(type)) {
      const blockId = ownId || enclosingBlock.id;
      const assetId =
        typeof attrs.assetId === "string" ? attrs.assetId : undefined;
      const altText =
        typeof attrs.altText === "string" ? attrs.altText : undefined;
      const snippetId =
        typeof attrs.snippetId === "string" ? attrs.snippetId : undefined;
      const revision =
        typeof attrs.revision === "number" ? attrs.revision : undefined;
      const documentId =
        typeof attrs.documentId === "string" ? attrs.documentId : undefined;
      const targetBlockId =
        typeof attrs.blockId === "string" && attrs.blockId
          ? attrs.blockId
          : null;
      const apiDefinitionId =
        typeof attrs.apiDefinitionId === "string"
          ? attrs.apiDefinitionId
          : undefined;
      const operationId =
        typeof attrs.operationId === "string" && attrs.operationId
          ? attrs.operationId
          : null;
      const provider =
        typeof attrs.provider === "string" ? attrs.provider : undefined;
      const resourceId =
        typeof attrs.resourceId === "string" ? attrs.resourceId : undefined;
      const targetId =
        assetId ??
        snippetId ??
        documentId ??
        apiDefinitionId ??
        (provider && resourceId ? `${provider}:${resourceId}` : resourceId) ??
        blockId;

      refs.push({
        key: `${type}:${blockId || refs.length}:${targetId}:${refs.length}`,
        kind: type as DraftReferenceKind,
        blockId,
        targetId,
        anchor: targetBlockId,
        operationId,
        snippetRevision: revision,
        altText,
        provider,
        resourceId,
        linkText: "",
        blockExcerpt: "",
        rawNode: {
          type,
          id: blockId || undefined,
          assetId,
          altText,
          snippetId,
          revision,
          documentId,
          apiDefinitionId,
          operationId: operationId ?? undefined,
          provider,
          resourceId,
        },
      });
      return;
    }

    const nextEnclosing =
      ownId && type !== "document" && type !== "doc"
        ? { id: ownId, excerpt: excerptOfNode(obj) }
        : enclosingBlock;

    if (type === "text" && Array.isArray(obj.marks)) {
      const linkText = typeof obj.text === "string" ? obj.text : "";
      for (const rawMark of obj.marks) {
        if (!rawMark || typeof rawMark !== "object") continue;
        const mark = rawMark as Record<string, unknown>;
        if (mark.type !== "documentLink") continue;
        const markAttrs =
          (mark.attrs as Record<string, unknown> | undefined) ?? {};
        const documentId =
          typeof markAttrs.documentId === "string" ? markAttrs.documentId : "";
        if (!documentId) continue;
        const anchor =
          typeof markAttrs.blockId === "string" && markAttrs.blockId
            ? markAttrs.blockId
            : null;
        refs.push({
          key: `documentLink:${nextEnclosing.id || refs.length}:${documentId}:${anchor ?? ""}:${refs.length}`,
          kind: "documentLink",
          blockId: nextEnclosing.id,
          targetId: documentId,
          anchor,
          operationId: null,
          linkText,
          blockExcerpt: nextEnclosing.excerpt,
          rawNode: {
            type: "documentLink",
            id: nextEnclosing.id || undefined,
            documentId,
          },
        });
      }
      return;
    }

    if (Array.isArray(obj.content)) {
      for (const child of obj.content) {
        walk(child, nextEnclosing);
      }
    }
  };

  walk(body, { id: "", excerpt: "" });
  return refs;
}

export function matchIssueToDraftRef(
  ref: DraftReferenceItem,
  issue: HealthIssue,
): boolean {
  if (ref.blockId && issue.blockId && ref.blockId !== issue.blockId) {
    return false;
  }
  switch (issue.referenceType) {
    case "asset_reference":
      return (
        (ref.kind === "image" || ref.kind === "attachment") &&
        ref.targetId === issue.targetId
      );
    case "snippet_reference":
      return ref.kind === "snippetRef" && ref.targetId === issue.targetId;
    case "document_reference":
      return (
        (ref.kind === "documentRef" || ref.kind === "documentLink") &&
        ref.targetId === issue.targetId &&
        (!issue.anchor || !ref.anchor || ref.anchor === issue.anchor)
      );
    case "api_reference":
      return (
        ref.kind === "apiRef" &&
        ref.targetId === issue.targetId &&
        (!issue.operationId ||
          !ref.operationId ||
          ref.operationId === issue.operationId)
      );
    default:
      return false;
  }
}

/**
 * Merges live draft references with backend health issues for the active
 * working-copy locale so broken references appear first on the same card as
 * their management controls, while external links stay grouped cleanly.
 */
export function buildCurrentDraftPanelData(
  refs: DraftReferenceItem[],
  workingCopyIssues: HealthIssue[],
): CurrentDraftPanelData {
  const consumedIssueIndexes = new Set<number>();
  const entries: CurrentDraftPanelEntry[] = [];
  const externalLinks: CurrentDraftPanelEntry[] = [];

  for (const ref of refs) {
    let matchedIndex = -1;
    for (let i = 0; i < workingCopyIssues.length; i++) {
      if (consumedIssueIndexes.has(i)) continue;
      if (matchIssueToDraftRef(ref, workingCopyIssues[i])) {
        matchedIndex = i;
        break;
      }
    }
    const issue = matchedIndex >= 0 ? workingCopyIssues[matchedIndex] : null;
    if (matchedIndex >= 0) consumedIssueIndexes.add(matchedIndex);

    entries.push({
      key: ref.key,
      kind: ref.kind,
      blockId: ref.blockId || issue?.blockId || "",
      targetId: ref.targetId,
      anchor: ref.anchor ?? issue?.anchor ?? null,
      operationId: ref.operationId ?? issue?.operationId ?? null,
      draftRef: ref,
      issue,
      status: issue ? issue.status : "healthy",
    });
  }

  for (let i = 0; i < workingCopyIssues.length; i++) {
    if (consumedIssueIndexes.has(i)) continue;
    const issue = workingCopyIssues[i];
    const entry: CurrentDraftPanelEntry = {
      key: `issue:${issue.pointer}:${i}`,
      kind: issue.referenceType,
      blockId: issue.blockId,
      targetId: issue.targetId,
      anchor: issue.anchor,
      operationId: issue.operationId,
      draftRef: null,
      issue,
      status: issue.status,
    };
    if (
      issue.referenceType === "external_link" &&
      issue.status === "unverified"
    ) {
      externalLinks.push(entry);
    } else {
      entries.push(entry);
    }
  }

  // Broken items always surface at the top of the current draft list.
  const rank = (status: CurrentDraftPanelEntry["status"]) =>
    status === "broken" ? 0 : status === "unverified" ? 1 : 2;
  entries.sort((a, b) => rank(a.status) - rank(b.status));

  const brokenCount = workingCopyIssues.filter(
    (item) => item.status === "broken",
  ).length;
  const unverifiedCount = workingCopyIssues.filter(
    (item) => item.status === "unverified",
  ).length;

  return {
    entries,
    externalLinks,
    brokenCount,
    unverifiedCount,
  };
}

export function healthReasonLabel(
  reason: string,
  contextLocale?: string,
): string {
  switch (reason) {
    case "target_unavailable":
      return "目标不可用或不可见";
    case "target_archived":
      return "目标已归档";
    case "target_locale_missing":
      return contextLocale
        ? `目标缺少 ${contextLocale} 版本`
        : "目标缺少该语言版本";
    case "target_unapproved":
      return "目标尚未批准";
    case "anchor_missing":
      return "目标锚点不存在";
    case "revision_missing":
      return "引用修订不存在";
    case "revision_unapproved":
      return "引用修订未批准";
    case "revision_invalid":
      return "引用修订无效";
    case "asset_missing":
      return "素材不存在";
    case "operation_missing":
      return "接口操作不存在";
    case "external_not_checked":
      return "外链未校验";
    default:
      return reason;
  }
}

export function healthReferenceLabel(type: string): string {
  switch (type) {
    case "document_reference":
    case "documentRef":
      return "文档引用";
    case "documentLink":
      return "正文链接";
    case "snippet_reference":
    case "snippetRef":
      return "复用片段";
    case "asset_reference":
      return "素材引用";
    case "image":
      return "图片";
    case "attachment":
      return "附件";
    case "api_reference":
    case "apiRef":
      return "接口引用";
    case "block_link":
      return "页内锚点";
    case "external_link":
      return "外部链接";
    case "embed":
      return "外部嵌入";
    default:
      return type;
  }
}

export function healthContextLabel(
  context: DocumentHealth["contexts"][number],
): string {
  return context.kind === "working_copy"
    ? `当前草稿 · ${context.locale}`
    : `Revision #${context.revision ?? "?"} · ${context.locale}`;
}

export function safeExternalHref(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function buildTargetResourceHash(input: {
  projectId: string;
  referenceType: string;
  targetId: string;
  locale?: string;
  demo?: boolean;
}): string | null {
  const projectSeg = encodeURIComponent(input.projectId);
  const demoSuffix = input.demo ? "demo=fixture" : "";
  switch (input.referenceType) {
    case "snippetRef":
    case "snippet_reference": {
      if (!input.targetId) return null;
      const params = new URLSearchParams({ snippetId: input.targetId });
      if (input.locale) params.set("locale", input.locale);
      if (input.demo) params.set("demo", "fixture");
      return `#/projects/${projectSeg}/snippets?${params.toString()}`;
    }
    case "image":
    case "attachment":
    case "asset_reference": {
      return `#/projects/${projectSeg}/assets${demoSuffix ? `?${demoSuffix}` : ""}`;
    }
    case "apiRef":
    case "api_reference": {
      if (!input.targetId) return null;
      const params = new URLSearchParams({
        apiDefinitionId: input.targetId,
        apiTab: "interfaces",
      });
      if (input.demo) params.set("demo", "fixture");
      return `#/projects/${projectSeg}/api?${params.toString()}`;
    }
    default:
      return null;
  }
}
