// 宿主适配器：把 admin-web 的具体服务收窄为引擎的 KdocPreviewHost 契约。
// 引擎不认识 EditorService / SnippetService / AssetService 类型。
import type { KdocPreviewHost } from "@docfabric/kdoc-editor/core";
import type { AssetService } from "../services/assetService.ts";
import type { EditorService } from "../services/editorService.ts";
import type { SnippetService } from "../services/snippetService.ts";
import { buildTargetResourceHash } from "./documentReferencesPanel.ts";

/** 构建新标签页打开源片段编辑器的完整 URL，同时兼容真实 Core 与 demo=fixture。 */
export function buildSnippetEditorUrl(input: {
  projectId: string;
  snippetId: string;
  locale?: string;
  demo?: boolean;
}): string | null {
  const hash = buildTargetResourceHash({
    projectId: input.projectId,
    referenceType: "snippetRef",
    targetId: input.snippetId,
    locale: input.locale,
    demo: input.demo,
  });
  if (!hash) return null;
  if (typeof window !== "undefined" && window.location?.href) {
    try {
      return new URL(hash, window.location.href).toString();
    } catch {
      return hash;
    }
  }
  return hash;
}

/** 在新标签页打开对应源片段编辑页，避免打断当前编辑上下文。 */
export function openSnippetInNewTab(input: {
  projectId: string;
  snippetId: string;
  locale?: string;
  demo?: boolean;
}): boolean {
  const targetUrl = buildSnippetEditorUrl(input);
  if (!targetUrl || typeof window === "undefined") return false;
  window.open(targetUrl, "_blank", "noopener,noreferrer");
  return true;
}

export function createPreviewHost(input: {
  locale: string;
  projectId?: string;
  assetService: AssetService;
  editorService?: EditorService;
  snippetService: SnippetService;
  onDetachSnippetRef?: KdocPreviewHost["onDetachSnippetRef"];
  onOpenSnippet?: KdocPreviewHost["onOpenSnippet"];
}): KdocPreviewHost {
  const {
    locale,
    assetService,
    editorService,
    snippetService,
    onDetachSnippetRef,
    onOpenSnippet,
  } = input;
  const snippetNameCache = new Map<string, Promise<string | null>>();
  return {
    locale,
    assetService,
    documentTitles: {
      async getDocumentTitle(documentId, targetLocale) {
        if (!editorService) return null;
        try {
          const { value } = await editorService.getDocument(documentId, {
            projectId: input.projectId,
          });
          if (input.projectId && value.projectId !== input.projectId)
            return null;
          const variant =
            value.variants.find((entry) => entry.locale === targetLocale) ??
            value.variants[0];
          return variant ? { title: variant.title } : null;
        } catch {
          return null;
        }
      },
    },
    snippets: {
      getSnippetRevision: (snippetId, targetLocale, revision) =>
        snippetService.getSnippetRevision(snippetId, targetLocale, revision),
      getSnippetName(snippetId) {
        let pending = snippetNameCache.get(snippetId);
        if (!pending) {
          pending = snippetService
            .getSnippet(snippetId)
            .then((res) => res.value.name || null)
            .catch(() => null);
          snippetNameCache.set(snippetId, pending);
        }
        return pending;
      },
    },
    ...(onDetachSnippetRef ? { onDetachSnippetRef } : {}),
    ...(onOpenSnippet ? { onOpenSnippet } : {}),
  };
}
