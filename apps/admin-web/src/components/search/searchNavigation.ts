import type { ProjectSearchHit } from "../../services/searchService.ts";
import { buildSpaceDocHash } from "../../utils/projectRoutes.ts";
import {
  resolveFileIconName,
  resolveFileTypeLabel,
} from "../spaces/fileDocumentModel.ts";
import { buildEditorHash } from "../spaces/structureActions.ts";

export const searchKindCopy = {
  document: { label: "文档", icon: "description" },
  faq: { label: "FAQ", icon: "quiz" },
  api_contract: { label: "API 契约", icon: "api" },
  snippet: { label: "复用内容", icon: "token" },
};

export function searchHitDisplayKind(hit: ProjectSearchHit): {
  label: string;
  icon: string;
} {
  if (hit.kind === "document") {
    if (hit.documentKind === "board") {
      return { label: "画板", icon: "drawing" };
    }
    if (hit.documentKind === "file") {
      return {
        label: resolveFileTypeLabel(hit.fileExtension ?? ""),
        icon: resolveFileIconName(hit.fileExtension ?? ""),
      };
    }
  }
  return searchKindCopy[hit.kind] || { label: hit.kind, icon: "article" };
}

export function projectSearchHitHref(
  projectId: string,
  hit: ProjectSearchHit,
  demo: boolean,
): string | undefined {
  if (hit.projectId !== projectId) return;
  if (
    hit.kind === "document" &&
    (hit.documentKind === "file" || hit.documentKind === "board") &&
    hit.documentId
  ) {
    const route = buildSpaceDocHash({
      projectId,
      spaceId: hit.spaceId ?? undefined,
      documentId: hit.documentId,
      demo: demo ? "fixture" : false,
    });
    return `#${route}`;
  }
  if (hit.kind === "document" && hit.documentId && hit.locale) {
    const route = buildEditorHash({
      projectId,
      spaceId: hit.spaceId ?? undefined,
      documentId: hit.documentId,
      locale: hit.locale,
      blockId: hit.blockId ?? undefined,
      demo,
    });
    return `#${route}`;
  }

  const params = new URLSearchParams();
  const projectPath = `#/projects/${encodeURIComponent(projectId)}`;
  if (hit.kind === "faq" && hit.faqId) {
    params.set("faqId", hit.faqId);
    if (hit.locale && hit.locale !== "zh-CN") params.set("locale", hit.locale);
    if (demo) params.set("demo", "fixture");
    return `${projectPath}/faq?${params}`;
  }
  if (hit.kind === "api_contract" && hit.apiDefinitionId) {
    params.set("apiDefinitionId", hit.apiDefinitionId);
    if (demo) params.set("demo", "fixture");
    return `${projectPath}/api?${params}`;
  }
}

export function projectSearchHref(
  projectId: string,
  query: string,
  demo: boolean,
) {
  const params = new URLSearchParams({ q: query });
  if (demo) params.set("demo", "fixture");
  return `#/projects/${encodeURIComponent(projectId)}/search?${params}`;
}
