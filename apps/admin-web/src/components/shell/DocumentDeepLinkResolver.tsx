import React, { useEffect, useMemo, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  ConsoleIcon,
  toast,
} from "@docfabric/ui";
import type { Project, SpaceItem } from "../../types.ts";
import { AsyncState, StatusBadge } from "../patterns/index.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import {
  HttpEditorService,
  MissingLocaleVariantError,
  type EditorService,
} from "../../services/editorService.ts";

import {
  HttpSpaceService,
  type SpaceService,
} from "../../services/spaceService.ts";
import {
  HttpTrashService,
  type TrashService,
  type TrashedDocumentItem,
} from "../../services/trashService.ts";
import {
  buildSpaceDocHash,
  buildSpaceWorkspaceHash,
} from "../../utils/projectRoutes.ts";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";
const DocumentEditor = React.lazy(() =>
  import("../editor/DocumentEditor.tsx").then((module) => ({
    default: module.DocumentEditor,
  })),
);
import {
  formatTrashDateTime,
  restoreDocumentFeedbackMessage,
} from "../trash/trashFormatters.ts";
import { demoServices } from "../../services/demoServices.ts";

interface DocumentDeepLinkResolverProps {
  currentProject: Project;
  documentId: string;
  query: URLSearchParams;
  demo: boolean;
  writableSpaces?: SpaceItem[];
  editorService?: EditorService;
  spaceService?: SpaceService;
  trashService?: TrashService;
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
  editorService: injectedEditorService,
  spaceService: injectedSpaceService,
  trashService: injectedTrashService,
  onResolvedToSpace,
  onNavigateSpaceDoc,
  onBackToDocuments,
}) => {
  const demoParam = query.get("demo");
  const editorDemo = demo || demoParam === "editor" || demoParam === "fixture";
  const scenario = query.get("scenario") ?? "";
  const queryKey = query.toString();
  const requestedLocale =
    query.get("locale") || currentProject.defaultLocale || "zh-CN";

  const editorService = useMemo<EditorService>(
    () =>
      injectedEditorService ??
      (editorDemo
        ? demoServices().editor(scenario)
        : new HttpEditorService(DEFAULT_API_BASE_URL, "")),
    [injectedEditorService, editorDemo, scenario],
  );
  const spaceService = useMemo<SpaceService>(
    () =>
      injectedSpaceService ??
      (editorDemo
        ? demoServices().space()
        : new HttpSpaceService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedSpaceService, editorDemo],
  );
  const trashService = useMemo<TrashService>(
    () =>
      injectedTrashService ??
      (editorDemo
        ? demoServices().trash()
        : new HttpTrashService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedTrashService, editorDemo],
  );

  const [fallbackDirectEditor, setFallbackDirectEditor] = useState(false);
  const [trashedMatch, setTrashedMatch] = useState<{
    item: TrashedDocumentItem;
    space: SpaceItem;
  } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setFallbackDirectEditor(false);
    setTrashedMatch(null);
    setRestoreError(null);

    const probeTrashedDocument = async () => {
      try {
        const spacesRes = await spaceService.listSpaces(
          currentProject.id,
          undefined,
          undefined,
          controller.signal,
        );
        // Sequential and abortable: never fan out one trash read per Space at
        // once (P8-T017), and stop at the first match.
        for (const space of spacesRes.spaces) {
          controller.signal.throwIfAborted();
          try {
            const list = await trashService.listSpaceTrash(
              space.id,
              controller.signal,
            );
            const hit = list.documents.find(
              (doc) => doc.documentId === documentId,
            );
            if (hit) return { item: hit, space };
          } catch {
            if (controller.signal.aborted) return null;
          }
        }
        return null;
      } catch {
        return null;
      }
    };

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
      } catch (docErr) {
        const errStatus = (docErr as { status?: number } | null)?.status;
        if (errStatus === 404) {
          const hit = await probeTrashedDocument();
          if (!active) return;
          if (hit) {
            setTrashedMatch(hit);
            return;
          }
        }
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
      controller.abort();
    };
  }, [
    currentProject.id,
    currentProject.defaultLocale,
    documentId,
    requestedLocale,
    editorService,
    spaceService,
    trashService,
    editorDemo,
    demoParam,
    queryKey,
    onResolvedToSpace,
  ]);

  if (trashedMatch) {
    const { item, space } = trashedMatch;
    const canRestore =
      currentProject.status === "active" &&
      space.lifecycle === "active" &&
      item.authorization.role !== "viewer";
    const spaceTrashHash = buildSpaceWorkspaceHash(
      currentProject.id,
      space.id,
      {
        tab: "trash",
        demo: editorDemo,
      },
    );

    const handleRestore = async () => {
      if (!canRestore || restoring) return;
      setRestoring(true);
      setRestoreError(null);
      try {
        const restored = await trashService.restoreDocument(
          item.documentId,
          item.etag,
        );
        const msg = restoreDocumentFeedbackMessage(restored.value, item);
        toast.success(msg);
        notifyNavCountsChanged("documents");
        const targetLocale =
          restored.value.variants.find((v) => v.locale === requestedLocale)
            ?.locale ??
          restored.value.variants[0]?.locale ??
          requestedLocale;
        if (onNavigateSpaceDoc) {
          onNavigateSpaceDoc(space.id, restored.value.documentId, targetLocale);
        } else {
          window.location.hash = buildSpaceDocHash({
            projectId: currentProject.id,
            spaceId: space.id,
            documentId: restored.value.documentId,
            locale: targetLocale,
            demo: editorDemo ? "fixture" : false,
          });
        }
      } catch (err) {
        setRestoreError(err instanceof Error ? err.message : "还原文档失败");
      } finally {
        setRestoring(false);
      }
    };

    return (
      <div
        className="flex flex-1 items-center justify-center bg-background p-6"
        data-testid="deeplink-trashed-doc-card"
      >
        <Card className="w-full max-w-xl shadow-xs">
          <CardContent className="space-y-4 p-6">
            <div className="flex items-start gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-warning-border bg-warning-surface text-warning-surface-foreground">
                <ConsoleIcon name="delete" size={20} />
              </div>
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-base font-semibold text-foreground">
                    该文档已移入回收站
                  </h1>
                  <StatusBadge tone="warning">回收站中</StatusBadge>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  文档「{item.title}」当前位于知识空间「{space.name}
                  」的回收站中。已激活的线上站点与历史版本回滚不受影响。
                </p>
              </div>
            </div>

            <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs space-y-1 text-muted-foreground">
              <div>原所属空间：{space.name}</div>
              <div>删除时间：{formatTrashDateTime(item.deletedAt)}</div>
              <div>删除人：{item.deletedByName || item.deletedBy}</div>
            </div>

            {!canRestore && (
              <Alert>
                <ConsoleIcon name="info" size={16} />
                <AlertDescription className="text-xs">
                  {currentProject.status === "archived" ||
                  space.lifecycle === "archived"
                    ? "所属项目或知识空间已归档冻结，暂不支持还原。"
                    : "当前账号仅有只读权限，请联系有编辑权限的成员前往空间回收站还原。"}
                </AlertDescription>
              </Alert>
            )}

            {restoreError && (
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription className="text-xs">
                  {restoreError}
                </AlertDescription>
              </Alert>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              {canRestore && (
                <Button
                  type="button"
                  size="sm"
                  loading={restoring}
                  disabled={restoring}
                  data-testid="deeplink-restore-btn"
                  onClick={() => void handleRestore()}
                >
                  <ConsoleIcon name="restore" size={14} />
                  {restoring ? "正在还原…" : "立即还原"}
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="deeplink-open-space-trash-btn"
                onClick={() => {
                  window.location.hash = spaceTrashHash;
                }}
              >
                <ConsoleIcon name="folder_open" size={14} />
                前往空间回收站
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onBackToDocuments}
              >
                返回全部文档
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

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
        <React.Suspense
          fallback={
            <AsyncState
              state="loading"
              variant="page"
              loadingLabel="正在加载文档编辑器…"
            />
          }
        >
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
            trashService={trashService}
            writableSpaces={writableSpaces}
            onSelectLocale={(nextLoc, locate) => {
              const nextQuery = new URLSearchParams(query);
              nextQuery.set("locale", nextLoc);
              nextQuery.delete("annotationThreadId");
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
        </React.Suspense>
      </div>
    </div>
  );
};
