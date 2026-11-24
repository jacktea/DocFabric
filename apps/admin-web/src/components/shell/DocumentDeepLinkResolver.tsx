import React, { useEffect, useMemo, useState } from "react";
import { Button, ConsoleIcon } from "@docfabric/ui";
import type { Project, SpaceItem } from "../../types.ts";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import {
  HttpEditorService,
  MissingLocaleVariantError,
  type EditorService,
} from "../../services/editorService.ts";
import { FixtureEditorService } from "../../fixtures/editorFixture.ts";
import {
  DefaultSpaceService,
  HttpSpaceService,
  type SpaceService,
} from "../../services/spaceService.ts";
import { buildSpaceDocHash } from "../../utils/projectRoutes.ts";
import { DocumentEditor } from "../editor/DocumentEditor.tsx";

interface DocumentDeepLinkResolverProps {
  currentProject: Project;
  documentId: string;
  query: URLSearchParams;
  demo: boolean;
  writableSpaces?: SpaceItem[];
  onResolvedToSpace: (canonicalHash: string) => void;
  onNavigateSpaceDoc?: (
    targetSpaceId: string,
    documentId: string,
    locale?: string,
  ) => void;
  onBackToDocuments: () => void;
}

export const DocumentDeepLinkResolver: React.FC<
  DocumentDeepLinkResolverProps
> = ({
  currentProject,
  documentId,
  query,
  demo,
  writableSpaces,
  onResolvedToSpace,
  onNavigateSpaceDoc,
  onBackToDocuments,
}) => {
  const demoParam = query.get("demo");
  const editorDemo = demo || demoParam === "editor" || demoParam === "fixture";
  const scenario = query.get("scenario") ?? "";
  const requestedLocale =
    query.get("locale") || currentProject.defaultLocale || "zh-CN";

  const editorService = useMemo<EditorService>(
    () =>
      editorDemo
        ? new FixtureEditorService(scenario)
        : new HttpEditorService(DEFAULT_API_BASE_URL, ""),
    [editorDemo, scenario],
  );
  const spaceService = useMemo<SpaceService>(
    () =>
      editorDemo
        ? new DefaultSpaceService()
        : new HttpSpaceService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [editorDemo],
  );

  const [fallbackDirectEditor, setFallbackDirectEditor] = useState(false);

  useEffect(() => {
    let active = true;
    setFallbackDirectEditor(false);

    const resolve = async () => {
      let spaceId = "";
      let resolvedLocale = requestedLocale;

      try {
        const doc = await editorService.getDocument(documentId, {
          projectId: currentProject.id,
        });
        spaceId = doc.value.spaceId;
        if (!query.get("locale") && doc.value.variants.length > 0) {
          resolvedLocale =
            doc.value.variants.find(
              (v) => v.locale === currentProject.defaultLocale,
            )?.locale ??
            doc.value.variants[0]?.locale ??
            resolvedLocale;
        }
      } catch {
        // 离线 fixture 或特定 scenario 下先尝试一次 load 以探测 spaceId；若依然受限/报错，直接降级渲染 DocumentEditor
        try {
          const snap = await editorService.load(
            documentId,
            requestedLocale,
            currentProject.id,
          );
          spaceId = snap.document.spaceId;
          resolvedLocale = snap.draft.value.locale || resolvedLocale;
        } catch (loadErr) {
          if (loadErr instanceof MissingLocaleVariantError) {
            spaceId = loadErr.document.spaceId;
          } else {
            if (active) setFallbackDirectEditor(true);
            return;
          }
        }
      }

      if (!spaceId) {
        if (active) setFallbackDirectEditor(true);
        return;
      }

      try {
        const space = await spaceService.getSpace(spaceId);
        if (!space) {
          if (active) setFallbackDirectEditor(true);
          return;
        }
      } catch {
        // Document-only 直接授权用户无所属空间读权限，降级直呈编辑器
        if (active) setFallbackDirectEditor(true);
        return;
      }

      if (!active) return;

      const canonicalHash = buildSpaceDocHash({
        projectId: currentProject.id,
        spaceId,
        documentId,
        locale: resolvedLocale,
        review: query.get("mode") === "review",
        preview: query.get("mode") === "preview",
        demo:
          demoParam === "editor" ? "editor" : editorDemo ? "fixture" : false,
        extraQuery: query,
      });

      window.history.replaceState(
        window.history.state,
        "",
        `#${canonicalHash}`,
      );
      onResolvedToSpace(canonicalHash);
    };

    void resolve();
    return () => {
      active = false;
    };
  }, [
    currentProject.id,
    currentProject.defaultLocale,
    documentId,
    requestedLocale,
    editorService,
    spaceService,
    editorDemo,
    demoParam,
    query,
    onResolvedToSpace,
  ]);

  if (!fallbackDirectEditor) {
    return (
      <AsyncState
        state="loading"
        variant="compact"
        loadingLabel="正在定位文档所属知识空间…"
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="border-b border-border bg-muted/40 px-4 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <ConsoleIcon name="article" size={14} className="text-primary" />
          <span>已通过文档深链直达编辑器</span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={onBackToDocuments}
        >
          <ConsoleIcon name="arrow_back" size={13} />
          返回全部文档
        </Button>
      </div>
      <div className="min-h-0 flex-1 flex flex-col overflow-hidden">
        <DocumentEditor
          key={`${currentProject.id}/${documentId}/${requestedLocale}/${demoParam ?? ""}/${scenario}/${query.get("mode") ?? ""}/${query.get("intent") ?? ""}`}
          projectId={currentProject.id}
          documentId={documentId}
          locale={requestedLocale}
          context={query.get("context")}
          demo={editorDemo}
          scenario={scenario}
          reviewIntent={query.get("intent") === "governance_review"}
          embeddedInWorkspace
          initialReviewMode={query.get("mode") === "review"}
          spaceService={spaceService}
          writableSpaces={writableSpaces}
          onSelectLocale={(nextLoc, locate) => {
            const nextQuery = new URLSearchParams(query);
            nextQuery.set("locale", nextLoc);
            if (locate?.blockId) nextQuery.set("blockId", locate.blockId);
            else nextQuery.delete("blockId");
            if (locate?.referenceType)
              nextQuery.set("referenceType", locate.referenceType);
            else nextQuery.delete("referenceType");
            if (locate?.targetId) nextQuery.set("targetId", locate.targetId);
            else nextQuery.delete("targetId");
            if (locate?.anchor) nextQuery.set("anchor", locate.anchor);
            else nextQuery.delete("anchor");
            if (locate?.reviewMode) nextQuery.set("mode", "review");
            if (locate?.revision !== undefined)
              nextQuery.set("revision", String(locate.revision));
            if (locate?.view) nextQuery.set("view", locate.view);
            const nextHash = `/projects/${encodeURIComponent(currentProject.id)}/documents/${encodeURIComponent(documentId)}?${nextQuery.toString()}`;
            window.location.hash = nextHash;
          }}
          onDuplicated={(created) => {
            if (onNavigateSpaceDoc) {
              onNavigateSpaceDoc(
                created.spaceId,
                created.documentId,
                created.variants[0]?.locale,
              );
            }
          }}
        />
      </div>
    </div>
  );
};
