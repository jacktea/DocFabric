import type { PreviewDocument, PreviewNavigation } from "./sitePreview.ts";

export interface PreviewNavTreeItem {
  key: string;
  kind: "group" | "page";
  label: string;
  doc?: PreviewDocument;
  children: PreviewNavTreeItem[];
}

export function buildPreviewNavTree(
  items: PreviewNavigation[],
  documents: PreviewDocument[],
  locale: string,
  prefix = "preview-nav",
): PreviewNavTreeItem[] {
  return items.map((item, index) => {
    const key = `${prefix}-${index}`;
    const doc =
      item.target?.kind === "document"
        ? documents.find(
            (d) =>
              d.documentId === item.target?.documentId &&
              d.locale.target === locale,
          )
        : undefined;
    return {
      key,
      kind: item.kind,
      label: item.label,
      doc,
      children: item.children?.length
        ? buildPreviewNavTree(item.children, documents, locale, key)
        : [],
    };
  });
}

/** Collect ancestor node keys along the path to `activeRoute` so entering any
 * child document automatically expands its Folder and parent-document ancestors. */
export function collectPreviewAncestorKeys(
  tree: PreviewNavTreeItem[],
  activeRoute: string | undefined,
): string[] {
  if (!activeRoute) return [];
  const keys: string[] = [];
  const contains = (node: PreviewNavTreeItem): boolean => {
    let hit = node.doc?.route === activeRoute;
    for (const child of node.children) {
      if (contains(child)) hit = true;
    }
    if (hit && node.children.length > 0) keys.push(node.key);
    return hit;
  };
  for (const node of tree) {
    contains(node);
  }
  return keys;
}
