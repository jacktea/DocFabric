import type { PublicationSnapshotDetail } from "../../services/siteService.ts";

/** Compare each document in its target locale, including same-count revisions. */
export function rollbackDocumentChanges(
  current: PublicationSnapshotDetail,
  target: PublicationSnapshotDetail,
): string[] {
  type Pinned = {
    documentId: string;
    title: string;
    revision: number;
    route: string;
    audience: string;
    locale: { target: string; actual: string; fallback: boolean };
  };
  const documents = (snapshot: PublicationSnapshotDetail) =>
    new Map(
      (snapshot.manifest.documents as Pinned[]).map((d) => [
        `${d.documentId}/${d.locale.target}`,
        d,
      ]),
    );
  const before = documents(current),
    after = documents(target),
    changes: string[] = [];
  for (const [key, doc] of before) {
    const next = after.get(key);
    if (!next)
      changes.push(`移除：${doc.title}（${doc.locale.target}，${doc.route}）`);
    else if (
      doc.revision !== next.revision ||
      doc.locale.actual !== next.locale.actual ||
      doc.locale.fallback !== next.locale.fallback ||
      doc.route !== next.route ||
      doc.audience !== next.audience ||
      doc.title !== next.title
    )
      changes.push(
        `变更：${doc.title}（${doc.locale.target}）修订 ${doc.revision} → ${next.revision}；${doc.route} → ${next.route}；${doc.audience} → ${next.audience}`,
      );
  }
  for (const [key, doc] of after)
    if (!before.has(key))
      changes.push(
        `恢复：${doc.title}（${doc.locale.target}，修订 ${doc.revision}，${doc.route}）`,
      );
  return changes;
}
