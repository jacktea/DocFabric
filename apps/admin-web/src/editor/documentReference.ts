import type { KDocNode } from "@docfabric/kdoc-renderer";
import {
  EditorError,
  type EditorService,
  type ReferenceDocument,
} from "../services/editorService.ts";

export const referenceUnavailable = "目标不可用或不可见";
export const referenceRefreshMs = 15_000;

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

export function referenceHeadings(nodes: readonly KDocNode[]) {
  return [...referenceBlocks(nodes)].flatMap((node) => {
    if (node.type !== "heading" || !node.id) return [];
    return [
      {
        id: node.id,
        title:
          (node.content ?? [])
            .map((part) => part.text ?? (part.type === "hardBreak" ? " " : ""))
            .join("")
            .trim() || "无标题章节",
        level: Number(node.attrs?.level ?? 1),
      },
    ];
  });
}
