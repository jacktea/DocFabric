// 宿主适配器：把 admin-web 的具体服务收窄为引擎的 KdocPreviewHost 契约。
// 引擎不认识 EditorService / SnippetService / AssetService 类型。
import type { KdocPreviewHost } from "@docfabric/kdoc-editor/core";
import type { AssetService } from "../services/assetService.ts";
import type { EditorService } from "../services/editorService.ts";
import type { SnippetService } from "../services/snippetService.ts";

export function createPreviewHost(input: {
  locale: string;
  projectId?: string;
  assetService: AssetService;
  editorService: EditorService;
  snippetService: SnippetService;
}): KdocPreviewHost {
  const { locale, assetService, editorService, snippetService } = input;
  return {
    locale,
    assetService,
    documentTitles: {
      async getDocumentTitle(documentId, targetLocale) {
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
    },
  };
}
