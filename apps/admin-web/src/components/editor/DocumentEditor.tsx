import { EditorProperties, useEditorProperties } from "./EditorProperties.tsx";
import {
  DocumentPropertiesPanel,
  type OpenReviewNavigation,
} from "./document-editor-parts/DocumentPropertiesPanel.tsx";
import { EditorOverlays } from "./document-editor-parts/EditorOverlays.tsx";
import { EditorLocaleMenu } from "./document-editor-parts/EditorLocaleMenu.tsx";
import { useDocumentMembers } from "./document-editor-parts/useDocumentMembers.ts";
import { useDocumentGovernance } from "./document-editor-parts/useDocumentGovernance.ts";
import { useDocumentHealth } from "./document-editor-parts/useDocumentHealth.ts";
import { DocumentAiMenu } from "./document-editor-parts/DocumentAiMenu.tsx";
import { stateNames } from "./document-editor-parts/documentEditorConstants.ts";
import {
  ContentEditorActionBar,
  ContentEditorPreviewBanner,
} from "./ContentEditorActionBar.tsx";
import { ContentEditorHeader } from "./ContentEditorHeader.tsx";

import { startAdaptivePoll } from "../../utils/adaptivePoll.ts";
import { DocumentExportMenu } from "../transfer/DocumentExportMenu.tsx";

import { canImportFromEditorActions } from "../transfer/importWizardModel.ts";
import {
  getEditorPageWidthClass,
  loadEditorVariantPreference,
  saveEditorVariantPreference,
  useLayoutPreferencesOptional,
  type EditorWidthMode,
} from "../layout/layoutPreferences.tsx";
import {
  importEditorExternalImage,
  uploadEditorImage,
} from "../../services/adminAssetUpload.ts";
import {
  Alert,
  AlertDescription,
  Badge,
  Card,
  ConsoleIcon,
  DropdownMenuItem,
  DropdownMenuSeparator,
  toast,
} from "@docfabric/ui";
import { Button } from "@docfabric/ui/components/button";
import { Input } from "@docfabric/ui/components/input";
import { ConfirmAction, copyTextToClipboard } from "../patterns/index.ts";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { JSONContent } from "@tiptap/core";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import {
  buildBlockLink,
  createAttachmentDisplayRef,
  createImageDisplayRef,
  downloadAssetContent,
  insertKinds,
  parseBlockId,
  parseInlineHighlightTarget,
  type AttachmentActions,
  type InlineHighlightTarget,
  type KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
import {
  KdocEditor,
  type AnnotationClickHit,
  type AnnotationCreateRequest,
  type AnnotationSelectContext,
  type KdocAiAction,
  type KdocAssetRequest,
  type KdocEditorHandle,
  type KdocEditorVariant,
  type ResolvedAnnotationAnchor,
} from "@docfabric/kdoc-editor";
import {
  ANNOTATION_DEEP_LINK_EVENT,
  emitAnnotationInboxChanged,
  type AnnotationDeepLinkDetail,
  type AnnotationService,
  type DocumentAnnotationAnchor,
  type DocumentAnnotationAnchorContext,
  type DocumentAnnotationThread,
  type DocumentAnnotationThreadStatusFilter,
} from "../../services/annotationService.ts";
import {
  DocumentAnnotationSidebar,
  parseAnnotationThreadIdFromHash,
  type AnnotationDraftRequest,
} from "../annotations/index.ts";
import { EditorSession } from "../../editor/editorSession.ts";
import {
  DOCUMENT_AUTOSAVE_DEBOUNCE_MS,
  DOCUMENT_AUTOSAVE_JITTER_RATIO,
  DOCUMENT_AUTOSAVE_MAX_WAIT_MS,
  emitDocumentMutation,
} from "../../editor/contentSessionPrimitives.ts";
import {
  DocumentAutosaveController,
  canSilentSwitchSave,
} from "../../editor/documentAutosave.ts";
import {
  createPreviewHost,
  openSnippetInNewTab,
} from "../../editor/previewHost.ts";
import { useDrawingEditorHost } from "./useDrawingEditorHost.tsx";
import {
  extractBodyBlockIds,
  extractDocumentPreviewExcerpt,
  findBodyBlock,
  readApprovedReference,
  readReferenceDraft,
  readReferenceTarget,
  referenceRefreshMs,
  referenceUnavailable,
  referenceVariant,
  type ReferenceSectionSource,
} from "../../editor/documentReference.ts";
import {
  buildCurrentDraftPanelData,
  buildTargetResourceHash,
  extractDraftReferences,
  type CurrentDraftPanelEntry,
} from "../../editor/documentReferencesPanel.ts";

import {
  EditorError,
  MissingLocaleVariantError,
  type DocumentHealth,
  type EditorService,
  type ReferenceDocument,
  type Revision,
} from "../../services/editorService.ts";
import { type SpaceService } from "../../services/spaceService.ts";
import type { SpaceItem } from "../../types.ts";
import { buildSpaceDocHash } from "../../utils/projectRoutes.ts";
import {
  NAVIGATION_REQUEST_EVENT,
  normalizeHash,
  type NavigationRequestDetail,
} from "../../utils/navigationGuard.ts";
import { templateScopeOptions } from "../templates/templateModels.ts";
import { AddLocaleVariantModal } from "./AddLocaleVariantModal.tsx";

import {
  isAiVariantTranslationPreview,
  type AiJob,
  type AiService,
  type AiVariantTranslationBasis,
  type OrganizationAiSettings,
  type ProjectAiSettings,
} from "../../services/aiService.ts";
import { type AiCrossEntityService } from "../../services/aiCrossEntityService.ts";
import { type DocumentService } from "../../services/documentService.ts";
import { type FaqService } from "../../services/faqService.ts";

import { buildKdocAiAssistant } from "./createKdocAiAssistant.ts";

import {
  consumePendingLiveTranslation,
  type PendingLiveVariantTranslation,
} from "./pendingVariantTranslation.ts";

import { useInlineDocumentLinks } from "./useInlineDocumentLinks.tsx";

import { RevisionReview } from "./RevisionReview.tsx";
import { ReviewerAssignmentBar } from "./ReviewerAssignmentBar.tsx";
import { reviewViewFromHash, type ReviewViewMode } from "./revisionFullText.ts";
import type { AssetPickerResult } from "../assets/AssetPickerModal.tsx";
import { type AssetService } from "../../services/assetService.ts";
import { type SnippetService } from "../../services/snippetService.ts";

import { type ApiDefinitionService } from "../../services/apiDefinitionService.ts";
import { type TeamService } from "../../services/teamService.ts";
import {
  DraftRecoveryStore,
  recoveryScope,
} from "../../editor/draftRecovery.ts";
import {
  createConcurrencyQueue,
  REFERENCE_LOOKUP_RETRY_MS,
} from "../../editor/referenceLookups.ts";
import { exitPreviewHash, parsePreviewMode } from "../../editor/previewMode.ts";
import {
  type ChildrenDeletionStrategy,
  type DeleteDocumentResult,
  type DeletedDocumentVariantSummary,
  type TrashService,
} from "../../services/trashService.ts";

import "@docfabric/kdoc-editor/styles.css";
import { useConsoleServices } from "../../services/consoleServices.ts";

const documentInsertKinds = [
  ...insertKinds,
  ["documentRef", "文档引用"],
] as const;
/** Stable identity: inline `{{ toc: true }}` churned KdocEditor props. */
const documentEditorChrome = { toc: true };

export interface LocaleSwitchLocate {
  blockId?: string;
  referenceType?: string;
  targetId?: string;
  anchor?: string | null;
  reviewMode?: boolean;
  revision?: number;
  view?: string;
}

export interface EditorDirtyBridge {
  isDirty: () => boolean;
  canSilentSave?: () => boolean;
  silentSaveNow?: () => Promise<boolean>;
  saveNow: () => Promise<boolean>;
  discardNow: () => void;
  getBlockReason?: () => string;
}

export function DocumentEditor({
  documentId,
  locale = "zh-CN",
  context: _context,
  projectId,
  demo = false,
  scenario = "",
  reviewIntent = false,
  embeddedInWorkspace = false,
  initialReviewMode = false,
  suspendAutoSave = false,
  spaceService: injectedSpaceService,
  trashService: injectedTrashService,
  writableSpaces,
  projectRole,
  projectArchived = false,
  aiService: injectedAiService,
  aiCrossEntityService: injectedAiCrossEntityService,
  annotationService: injectedAnnotationService,
  dirtyBridgeRef,
  leftToolbarSlot,
  onSelectLocale,
  onOpenMoveModal,
  onDocumentMutated,
  onDocumentDeleted,
  onDuplicated,
}: {
  documentId: string;
  locale?: string;
  context?: string | null;
  projectId: string;
  demo?: boolean;
  scenario?: string;
  /**
   * P8-T003: entered from the governance list's 发起复核 action. Opens the
   * existing exact-Revision submit confirmation; it never submits without the
   * user's confirmation and never creates a ticket or workflow.
   */
  reviewIntent?: boolean;
  embeddedInWorkspace?: boolean;
  initialReviewMode?: boolean;
  suspendAutoSave?: boolean;
  spaceService?: SpaceService;
  trashService?: TrashService;
  writableSpaces?: SpaceItem[];
  projectRole?: string;
  projectArchived?: boolean;
  aiService?: AiService;
  aiCrossEntityService?: AiCrossEntityService;
  annotationService?: AnnotationService;
  dirtyBridgeRef?: React.MutableRefObject<EditorDirtyBridge | null>;
  leftToolbarSlot?: React.ReactNode;
  onSelectLocale?: (locale: string, locate?: LocaleSwitchLocate) => void;
  onOpenMoveModal?: () => void;
  onDocumentMutated?: () => void;
  onDocumentDeleted?: (
    documentId: string,
    result: DeleteDocumentResult,
    strategy: ChildrenDeletionStrategy,
  ) => void;
  onDuplicated?: (created: ReferenceDocument) => void;
}) {
  // The URL demo journey only applies until a real Core connection exists;
  // connecting is app-wide, so the editor follows the shared credential.
  const consoleServices = useConsoleServices(demo);
  const effectiveAiService = useMemo<AiService>(
    () => injectedAiService ?? consoleServices.ai,
    [injectedAiService, consoleServices],
  );
  const effectiveAiCrossEntityService = useMemo<AiCrossEntityService>(
    () => injectedAiCrossEntityService ?? consoleServices.aiCrossEntity,
    [injectedAiCrossEntityService, consoleServices],
  );
  const faqService: FaqService = consoleServices.faq;
  const documentService: DocumentService = consoleServices.document;
  const annotationService = useMemo<AnnotationService>(
    () => injectedAnnotationService ?? consoleServices.annotation,
    [injectedAnnotationService, consoleServices],
  );
  const service = useMemo<EditorService>(
    () => consoleServices.createEditor(scenario),
    [consoleServices, scenario],
  );
  const spaceService = useMemo<SpaceService>(
    () => injectedSpaceService ?? consoleServices.space,
    [injectedSpaceService, consoleServices],
  );
  const trashService = useMemo<TrashService>(
    () => injectedTrashService ?? consoleServices.trash,
    [injectedTrashService, consoleServices],
  );
  // S3: the picker must use the SAME connection as the editor in real mode,
  // otherwise a fixture assetId could be written into a real KDoc.
  const assetService: AssetService = consoleServices.asset;
  const snippetService: SnippetService = consoleServices.snippet;
  const teamService: TeamService = consoleServices.team;
  const apiDefinitionService: ApiDefinitionService =
    consoleServices.apiDefinition;
  const [session, setSession] = useState<EditorSession | null>(null);
  const [error, setError] = useState("");
  const [missingLocale, setMissingLocale] =
    useState<MissingLocaleVariantError | null>(null);
  const [addMissingVariantOpen, setAddMissingVariantOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [currentLocale, setCurrentLocale] = useState(locale);
  const [pendingLocaleSwitch, setPendingLocaleSwitch] = useState<{
    locale: string;
    locate?: LocaleSwitchLocate;
  } | null>(null);
  const [standaloneLocate, setStandaloneLocate] =
    useState<LocaleSwitchLocate | null>(null);
  const [projectAiSettings, setProjectAiSettings] =
    useState<ProjectAiSettings | null>(null);
  const [orgAiSettings, setOrgAiSettings] =
    useState<OrganizationAiSettings | null>(null);

  useEffect(() => {
    let live = true;
    effectiveAiService
      .getProjectAiSettings(projectId)
      .then(async (settings) => {
        if (!live) return;
        setProjectAiSettings(settings.value);
        try {
          const orgRes = await effectiveAiService.getOrganizationAiSettings(
            settings.value.organizationId,
          );
          if (live) setOrgAiSettings(orgRes.value);
        } catch {
          if (live) setOrgAiSettings(null);
        }
      })
      .catch(() => {
        if (live) {
          setProjectAiSettings(null);
          setOrgAiSettings(null);
        }
      });
    return () => {
      live = false;
    };
  }, [effectiveAiService, projectId, attempt]);

  const aiAuthoringEnabled = Boolean(
    projectAiSettings?.organizationAiEnabled &&
    projectAiSettings?.authoringEnabled,
  );

  const localeSwitchSeqRef = useRef(0);

  useEffect(() => {
    localeSwitchSeqRef.current += 1;
    setCurrentLocale(locale);
    setPendingLocaleSwitch(null);
  }, [locale, documentId]);

  useEffect(() => {
    return () => {
      localeSwitchSeqRef.current += 1;
    };
  }, [session]);

  const commitLocaleSwitch = useCallback(
    (newLocale: string, locate?: LocaleSwitchLocate) => {
      localeSwitchSeqRef.current += 1;
      setStandaloneLocate(locate ?? null);
      setCurrentLocale(newLocale);
      onSelectLocale?.(newLocale, locate);
    },
    [onSelectLocale],
  );

  const switchLocale = useCallback(
    (newLocale: string, locate?: LocaleSwitchLocate) => {
      if (newLocale === currentLocale && !locate?.reviewMode) {
        localeSwitchSeqRef.current += 1;
        return;
      }
      if (embeddedInWorkspace && onSelectLocale) {
        localeSwitchSeqRef.current += 1;
        onSelectLocale(newLocale, locate);
        return;
      }
      if (
        session &&
        (session.dirty ||
          session.savingDraft ||
          session.busy ||
          session.pendingOperation)
      ) {
        if (canSilentSwitchSave(session)) {
          const seq = ++localeSwitchSeqRef.current;
          void session
            .flushSave()
            .then(() => {
              if (seq !== localeSwitchSeqRef.current) return;
              if (
                !session.dirty &&
                !session.savingDraft &&
                !session.blocked &&
                !session.conflict &&
                !session.error
              ) {
                commitLocaleSwitch(newLocale, locate);
              } else {
                setPendingLocaleSwitch({ locale: newLocale, locate });
              }
            })
            .catch(() => {
              if (seq !== localeSwitchSeqRef.current) return;
              setPendingLocaleSwitch({ locale: newLocale, locate });
            });
          return;
        }
        setPendingLocaleSwitch({ locale: newLocale, locate });
        return;
      }
      commitLocaleSwitch(newLocale, locate);
    },
    [
      commitLocaleSwitch,
      currentLocale,
      embeddedInWorkspace,
      onSelectLocale,
      session,
    ],
  );

  useEffect(() => {
    const onAnnotationDeepLink = (event: Event) => {
      const detail = (event as CustomEvent<AnnotationDeepLinkDetail>).detail;
      if (!detail || detail.documentId !== documentId) return;
      if (detail.locale && detail.locale !== currentLocale) {
        switchLocale(detail.locale);
      }
    };
    window.addEventListener(ANNOTATION_DEEP_LINK_EVENT, onAnnotationDeepLink);
    return () =>
      window.removeEventListener(
        ANNOTATION_DEEP_LINK_EVENT,
        onAnnotationDeepLink,
      );
  }, [documentId, currentLocale, switchLocale]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setSession(null);
    setError("");
    setMissingLocale(null);
    service
      .load(documentId, currentLocale, demo ? undefined : projectId)
      .then((snapshot) => {
        if (live) {
          const recovery = new DraftRecoveryStore(
            recoveryScope(
              service.demo
                ? "demo:" + scenario
                : (service.cacheNamespace ?? "core"),
              snapshot,
            ),
          );
          const next = new EditorSession(
            service,
            snapshot,
            undefined,
            recovery,
          );
          next.setOffline(!navigator.onLine);
          setSession(next);
        }
      })
      .catch((e) => {
        if (!live) return;
        if (e instanceof MissingLocaleVariantError) {
          setMissingLocale(e);
        } else {
          setError(e.message);
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [service, documentId, currentLocale, projectId, attempt, demo, scenario]);
  const RootTag = embeddedInWorkspace ? "div" : "main";
  return (
    <RootTag className="document-editor flex-1 min-w-0 flex flex-col overflow-hidden bg-background text-foreground">
      {!session && leftToolbarSlot && (
        <div className="editor-actionbar">{leftToolbarSlot}</div>
      )}
      {service.demo && (
        <div className="px-4 py-1 bg-warning-surface text-warning-surface-foreground text-xs border-b border-warning-border">
          演示模式 · 服务器数据仅在页面内存，本地未保存草稿使用浏览器缓存
        </div>
      )}
      {loading ? (
        <div
          role="status"
          aria-label="正在加载编辑器"
          className="animate-pulse p-12 space-y-6"
        >
          <div className="h-7 w-2/3 bg-muted rounded" />
          <div className="h-4 bg-muted rounded" />
          <div className="h-32 bg-muted rounded" />
        </div>
      ) : missingLocale ? (
        <div
          className="flex flex-1 items-center justify-center p-8"
          data-testid="missing-locale-card"
        >
          <Card className="w-full max-w-lg p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
                <ConsoleIcon name="translate" size={20} />
              </div>
              <div className="space-y-1">
                <h1 className="text-lg font-semibold text-foreground">
                  当前文档暂无 {missingLocale.requestedLocale} 译文
                </h1>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  所属空间：{missingLocale.spaceName} · 已有语言：
                  {missingLocale.document.variants
                    .map((v) => v.locale)
                    .join("、") || "无"}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-2">
              {!missingLocale.frozen &&
                missingLocale.actions.includes("edit") && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setAddMissingVariantOpen(true)}
                    data-testid="create-missing-locale-btn"
                  >
                    <ConsoleIcon name="add" size={14} />
                    基于 {missingLocale.defaultLocale} 创建{" "}
                    {missingLocale.requestedLocale} 译文
                  </Button>
                )}
              {missingLocale.document.variants.map((v) => (
                <Button
                  key={v.locale}
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => commitLocaleSwitch(v.locale)}
                >
                  切换到 {v.locale} 查看
                </Button>
              ))}
            </div>
          </Card>
          {addMissingVariantOpen && (
            <AddLocaleVariantModal
              document={missingLocale.document}
              currentLocale={missingLocale.defaultLocale}
              initialTargetLocale={missingLocale.requestedLocale}
              editorService={service}
              aiAuthoringEnabled={aiAuthoringEnabled}
              frozen={missingLocale.frozen}
              onClose={() => setAddMissingVariantOpen(false)}
              onCreated={(newLocale) => {
                setAddMissingVariantOpen(false);
                setMissingLocale(null);
                emitDocumentMutation({
                  projectId: missingLocale.document.projectId,
                  spaceId: missingLocale.document.spaceId,
                  documentId: missingLocale.document.documentId,
                  locale: newLocale,
                  kind: "variant_changed",
                });
                onDocumentMutated?.();
                commitLocaleSwitch(newLocale);
                setAttempt((x) => x + 1);
              }}
            />
          )}
        </div>
      ) : error ? (
        <div role="alert" className="p-12 space-y-5">
          <h1 className="text-xl font-semibold">无法打开文档</h1>
          <p>{error}</p>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setAttempt((x) => x + 1)}
            >
              重试加载
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => (window.location.hash = "#/login")}
            >
              重新登录
            </Button>
          </div>
        </div>
      ) : (
        session && (
          <EditorWorkspace
            key={`${documentId}/${currentLocale}/${attempt}`}
            documentId={documentId}
            session={session}
            spaceService={spaceService}
            trashService={trashService}
            writableSpaces={writableSpaces}
            projectRole={projectRole}
            projectArchived={projectArchived}
            aiService={effectiveAiService}
            aiCrossEntityService={effectiveAiCrossEntityService}
            faqService={faqService}
            documentService={documentService}
            projectAiSettings={projectAiSettings}
            orgAiSettings={orgAiSettings}
            snippetService={snippetService}
            assetService={assetService}
            teamService={teamService}
            apiDefinitionService={apiDefinitionService}
            annotationService={annotationService}
            reviewIntent={reviewIntent}
            embeddedInWorkspace={embeddedInWorkspace}
            initialReviewMode={
              initialReviewMode || Boolean(standaloneLocate?.reviewMode)
            }
            initialLocate={standaloneLocate}
            suspendAutoSave={suspendAutoSave}
            dirtyBridgeRef={dirtyBridgeRef}
            leftToolbarSlot={leftToolbarSlot}
            onReload={() => setAttempt((x) => x + 1)}
            onSwitchLocale={switchLocale}
            onForceSwitchLocale={commitLocaleSwitch}
            onOpenMoveModal={onOpenMoveModal}
            onDocumentMutated={onDocumentMutated}
            onDocumentDeleted={onDocumentDeleted}
            onDuplicated={onDuplicated}
          />
        )
      )}
      <ConfirmAction
        open={pendingLocaleSwitch !== null}
        onOpenChange={(open) => {
          if (!open) setPendingLocaleSwitch(null);
        }}
        title="切换语言并放弃未保存更改？"
        description={
          session?.error
            ? `${session.error} 继续切换语言将放弃当前未保存更改；建议先保存、核对冲突或复制需要保留的内容。`
            : "切换语言将离开当前未保存草稿，本地未保存更改将丢失。建议先保存或复制需要保留的内容。"
        }
        confirmLabel="继续切换语言"
        cancelLabel="取消"
        confirmVariant="destructive"
        onConfirm={() => {
          if (pendingLocaleSwitch) {
            session?.discardWorkingChanges();
            commitLocaleSwitch(
              pendingLocaleSwitch.locale,
              pendingLocaleSwitch.locate,
            );
          }
          setPendingLocaleSwitch(null);
        }}
      />
    </RootTag>
  );
}

function EditorWorkspace({
  session: s,
  spaceService,
  trashService,
  writableSpaces,
  projectRole,
  projectArchived = false,
  aiService,
  aiCrossEntityService,
  faqService,
  documentService,
  projectAiSettings,
  orgAiSettings,
  snippetService,
  assetService,
  teamService,
  apiDefinitionService,
  annotationService,
  reviewIntent = false,
  embeddedInWorkspace = false,
  initialReviewMode = false,
  initialLocate = null,
  suspendAutoSave = false,
  dirtyBridgeRef,
  leftToolbarSlot,
  onReload,
  onSwitchLocale,
  onForceSwitchLocale,
  onOpenMoveModal,
  onDocumentMutated,
  onDocumentDeleted,
  onDuplicated,
}: {
  documentId: string;
  session: EditorSession;
  spaceService: SpaceService;
  trashService: TrashService;
  writableSpaces?: SpaceItem[];
  projectRole?: string;
  projectArchived?: boolean;
  aiService: AiService;
  aiCrossEntityService: AiCrossEntityService;
  faqService: FaqService;
  documentService: DocumentService;
  projectAiSettings: ProjectAiSettings | null;
  orgAiSettings?: OrganizationAiSettings | null;
  snippetService: SnippetService;
  assetService: AssetService;
  teamService: TeamService;
  apiDefinitionService: ApiDefinitionService;
  annotationService: AnnotationService;
  reviewIntent?: boolean;
  embeddedInWorkspace?: boolean;
  initialReviewMode?: boolean;
  initialLocate?: LocaleSwitchLocate | null;
  suspendAutoSave?: boolean;
  dirtyBridgeRef?: React.MutableRefObject<EditorDirtyBridge | null>;
  leftToolbarSlot?: React.ReactNode;
  onReload: () => void;
  onSwitchLocale?: (locale: string, locate?: LocaleSwitchLocate) => void;
  onForceSwitchLocale?: (locale: string, locate?: LocaleSwitchLocate) => void;
  onOpenMoveModal?: () => void;
  onDocumentMutated?: () => void;
  onDocumentDeleted?: (
    documentId: string,
    result: DeleteDocumentResult,
    strategy: ChildrenDeletionStrategy,
  ) => void;
  onDuplicated?: (created: ReferenceDocument) => void;
}) {
  const [, render] = useState(0);
  // Body keystrokes only drive visual indicators (dirty badge, counters), so a
  // trailing 300ms refresh keeps the 6.7k-line tree from re-rendering per key.
  // Direct refresh() cancels any pending trailing timer so saves/flushes never
  // cause a redundant extra render.
  const refreshTimerRef = useRef<number>(0);
  const refresh = useCallback(() => {
    if (refreshTimerRef.current) {
      window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = 0;
    }
    render((x) => x + 1);
  }, []);
  const refreshSoon = useCallback(() => {
    if (refreshTimerRef.current) window.clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = 0;
      render((x) => x + 1);
    }, 300);
  }, []);
  useEffect(
    () => () => {
      if (refreshTimerRef.current) window.clearTimeout(refreshTimerRef.current);
    },
    [],
  );
  // P8-T001 / P8-T002 panel state lives in dedicated hooks so the editor
  // shell does not own governance/health/member lifecycle details.
  const membersController = useDocumentMembers({
    s,
    teamService,
  });
  const governanceController = useDocumentGovernance({ s, refresh });
  const { health, healthState, healthRefreshing, setHealthAttempt } =
    useDocumentHealth({ s });
  useEffect(() => {
    return s.subscribeMutation(() => {
      onDocumentMutated?.();
    });
  }, [s, onDocumentMutated]);

  // P2-T017 显示期解析上下文：record 随本工作区会话存活（EditorWorkspace
  // 按文档/语言重挂即重置，保存→重开回到"最新版本"口径），assetService
  // 槽位随后续连接保持最新；显示口径绝不写入文档 JSON。
  const imageDisplay = useMemo(() => createImageDisplayRef(assetService), []);
  imageDisplay.current.assetService = assetService;
  // P2-T026 附件卡片上下文：元数据会话缓存 + 下载/更换动作（稳定引用转发
  // 到 NodeView，service 随连接保持最新）。
  const attachmentDisplay = useMemo(
    () => createAttachmentDisplayRef(assetService),
    [],
  );
  attachmentDisplay.current.assetService = assetService;
  const drawingHost = useDrawingEditorHost({
    projectId: s.snapshot.document.projectId,
    demo: s.service.demo,
  });
  // P2-T034：snippetRef/documentRef 的显示期解析上下文（与 imageDisplay
  // 同款稳定 ref：扩展工厂闭包始终读最新连接，不随渲染重建）。
  const previewHost = useMemo<KdocPreviewHostRef>(
    () => ({ current: null }),
    [],
  );
  const downloadAttachment = useCallback(
    async (assetId: string) => {
      try {
        await downloadAssetContent(assetService, assetId);
      } catch (err) {
        setNotice(
          err instanceof Error && err.message ? err.message : "附件下载失败",
        );
      }
    },
    [assetService],
  );
  const attachmentActionsRef = useRef<AttachmentActions | null>(null);
  attachmentActionsRef.current = {
    download: (assetId: string) => void downloadAttachment(assetId),
    replace: (blockId: string, assetId: string) => {
      setSelectedRef({ type: "attachment", id: blockId, assetId });
      setAssetPickerMode("replace-attachment");
    },
  };
  const layoutPrefs = useLayoutPreferencesOptional();
  const [fallbackFocus, setFallbackFocus] = useState(false);
  const [fallbackWidthMode, setFallbackWidthMode] =
    useState<EditorWidthMode>("standard");
  const [fallbackEditorVariant, setFallbackEditorVariant] =
    useState<KdocEditorVariant>(() => loadEditorVariantPreference());
  const focus = layoutPrefs ? layoutPrefs.zenMode : fallbackFocus;
  const setFocus = layoutPrefs ? layoutPrefs.setZenMode : setFallbackFocus;
  const editorWidthMode = layoutPrefs
    ? layoutPrefs.editorWidthMode
    : fallbackWidthMode;
  const setEditorWidthMode = layoutPrefs
    ? layoutPrefs.setEditorWidthMode
    : setFallbackWidthMode;
  const editorVariant = layoutPrefs
    ? layoutPrefs.editorVariant
    : fallbackEditorVariant;
  const setEditorVariant = useCallback(
    (next: KdocEditorVariant) => {
      if (layoutPrefs) {
        layoutPrefs.setEditorVariant(next);
      } else {
        setFallbackEditorVariant(next);
        saveEditorVariantPreference(next);
      }
    },
    [layoutPrefs],
  );
  const workspaceRef = useRef<HTMLDivElement>(null);
  const properties = useEditorProperties(!focus, false, workspaceRef);
  const [modal, setModal] = useState<
    | "submit"
    | "archive"
    | "history"
    | "compare"
    | "add_variant"
    | "translate_variant"
    | "document_ai"
    | "generate_faq"
    | "duplicate"
    | "delete_document"
    | "edit_reference"
    | "import_overwrite"
    | "save_template"
    | null
  >(null);
  const moreMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const aiMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [faqModalOrigin, setFaqModalOrigin] = useState<"ai_menu" | "more_menu">(
    "ai_menu",
  );
  const [deleteVariantTarget, setDeleteVariantTarget] = useState<{
    locale: string;
    title: string;
    editorialState: string;
    approvedRevision: number | null;
    reviewRevision: number | null;
  } | null>(null);
  const [purgeDeletedVariantTarget, setPurgeDeletedVariantTarget] =
    useState<DeletedDocumentVariantSummary | null>(null);
  const [purgeVariantBusy, setPurgeVariantBusy] = useState(false);
  const [purgeVariantError, setPurgeVariantError] = useState<string | null>(
    null,
  );
  const [restoreVariantBusyLocale, setRestoreVariantBusyLocale] = useState<
    string | null
  >(null);
  const [deletedVariantsExpanded, setDeletedVariantsExpanded] = useState(false);
  const [documentAiAction, setDocumentAiAction] =
    useState<KdocAiAction>("rewrite");
  const [translationJob, setTranslationJob] = useState<AiJob | null>(null);
  const [dismissedFailedJobId, setDismissedFailedJobId] = useState<
    string | null
  >(null);
  const [pendingLiveTranslation, setPendingLiveTranslation] =
    useState<PendingLiveVariantTranslation | null>(() =>
      consumePendingLiveTranslation(
        s.snapshot.draft.value.documentId,
        s.snapshot.draft.value.locale,
      ),
    );
  const [liveTranslation, setLiveTranslation] = useState<{
    sourceLocale: string;
    basis: AiVariantTranslationBasis;
    status: "streaming" | "error";
    progressCurrent: number;
    progressTotal: number;
    liveTitle?: string;
    errorMessage?: string;
  } | null>(null);
  const [liveTranslationNotice, setLiveTranslationNotice] = useState("");
  const [assetPickerMode, setAssetPickerMode] = useState<
    "insert" | "replace" | "insert-attachment" | "replace-attachment" | null
  >(null);
  const [snippetPickerOpen, setSnippetPickerOpen] = useState(false);
  const [snippetNotice, setSnippetNotice] = useState("");
  const [detachingBlockId, setDetachingBlockId] = useState<string | null>(null);
  // P8-T003 governance review intent: open the existing submit confirmation
  // once, or state exactly why this context cannot start a review. No service
  // call happens before the user confirms in the dialog.
  const [reviewIntentHandled, setReviewIntentHandled] = useState(false);
  const [reviewIntentNotice, setReviewIntentNotice] = useState("");
  useEffect(() => {
    if (!reviewIntent || reviewIntentHandled) return;
    setReviewIntentHandled(true);
    if (s.canSubmit && !s.blocked && !s.offline) {
      setModal("submit");
      return;
    }
    setReviewIntentNotice(
      s.snapshot.frozen
        ? "当前文档、空间或项目已归档，不能发起复核。"
        : !s.writable
          ? "当前账号对这篇文档只有只读权限，不能发起复核。"
          : s.offline
            ? "当前处于离线状态，联网后才能发起复核。"
            : "当前编校状态或账号权限不允许提审，不能发起复核。",
    );
  }, [
    reviewIntent,
    reviewIntentHandled,
    s.canSubmit,
    s.blocked,
    s.offline,
    s.writable,
    s.snapshot.frozen,
  ]);
  const [selectedRef, setSelectedRef] = useState<{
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
  } | null>(null);
  const hashParams = new URLSearchParams(
    window.location.hash.split("?")[1] ?? "",
  );
  // P2-T018 read-only draft preview: the latest WorkingCopy rendered with
  // editable=false. Editor-only actions are hidden, the read-only context
  // toolbar stays, and Esc/the exit button drops mode=preview from the hash
  // or clears the interactive preview toggle without discarding unsaved edits.
  const [hashPreviewMode, setHashPreviewMode] = useState(() =>
    parsePreviewMode(window.location.hash),
  );
  const [localPreviewMode, setLocalPreviewMode] = useState(false);
  useEffect(() => {
    const onHashChange = () =>
      setHashPreviewMode(parsePreviewMode(window.location.hash));
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);
  const previewMode = localPreviewMode || hashPreviewMode;
  // P2-T021 block link target: independent of mode — a block link opened on
  // the working editor scrolls and highlights, and on a preview it does the
  // same read-only. The highlight is a temporary DOM class, never persisted.
  const [localHighlight, setLocalHighlight] = useState<{
    blockId: string;
    inline: InlineHighlightTarget | null;
  } | null>(() =>
    initialLocate?.blockId
      ? {
          blockId: initialLocate.blockId,
          inline:
            initialLocate.targetId &&
            (initialLocate.referenceType === "block_link" ||
              initialLocate.referenceType === "document_reference")
              ? {
                  referenceType: initialLocate.referenceType,
                  targetId: initialLocate.targetId,
                  anchor: initialLocate.anchor ?? null,
                }
              : null,
        }
      : null,
  );
  const highlightBlockId =
    parseBlockId(window.location.hash) ?? localHighlight?.blockId ?? null;
  // P8-T008 governance locate: inline target context (referenceType/targetId/
  // anchor) parsed next to blockId; the editor highlights the exact link text
  // or documentRef node inside the flashing block, falling back to the plain
  // block highlight when nothing matches. Memoized on the hash so unrelated
  // re-renders keep a stable object identity — the editor's flash effect
  // depends on it and must not restart on every keystroke-driven render.
  const parsedHashInline = useMemo(
    () => parseInlineHighlightTarget(window.location.hash),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the hash is the reactive input; WorkspaceSlot re-renders this tree on hashchange
    [window.location.hash],
  );
  const highlightInlineTarget =
    parsedHashInline ?? localHighlight?.inline ?? null;
  const enterPreview = useCallback(() => {
    setLocalPreviewMode(true);
  }, []);
  const exitPreview = useCallback(() => {
    setLocalPreviewMode(false);
    setHashPreviewMode(false);
    if (parsePreviewMode(window.location.hash)) {
      allowLeaveRef.current = true;
      window.location.hash = exitPreviewHash(window.location.hash);
    }
  }, []);
  const togglePreview = useCallback(() => {
    if (previewMode) exitPreview();
    else enterPreview();
  }, [previewMode, exitPreview, enterPreview]);
  const [viewMode, setViewMode] = useState<"editor" | "review">(
    initialReviewMode || hashParams.get("mode") === "review"
      ? "review"
      : "editor",
  );
  const hashRevision =
    hashParams.get("revision") ?? hashParams.get("targetRevision");
  const parsedRevision =
    hashRevision && Number.isInteger(Number(hashRevision))
      ? Number(hashRevision)
      : initialLocate?.revision;
  const hashBaseRev = hashParams.get("baseRevision");
  const parsedBaseRev =
    hashBaseRev && Number.isInteger(Number(hashBaseRev))
      ? Number(hashBaseRev)
      : undefined;
  const [selectedReviewKind, setSelectedReviewKind] = useState<
    "revision" | "draft"
  >("revision");
  const [selectedReviewRev, setSelectedReviewRev] = useState<
    number | undefined
  >(parsedRevision);
  const [selectedBaseRev, setSelectedBaseRev] = useState<number | undefined>(
    parsedBaseRev,
  );
  // P2-T022: the initial review view (全文 / 差异) — seeded once from the
  // deep link (mode=review&view=full) and set by the history dialog entries.
  const [selectedReviewView, setSelectedReviewView] = useState<ReviewViewMode>(
    reviewViewFromHash(window.location.hash),
  );
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [restoreTarget, setRestoreTarget] = useState<Revision | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  const [comparison, setComparison] = useState("");
  const [notice, setNotice] = useState("");
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const [replaceServerConfirmOpen, setReplaceServerConfirmOpen] =
    useState(false);
  const [pendingLeaveHash, setPendingLeaveHash] = useState<string | null>(null);
  const allowLeaveRef = useRef(false);
  const [referencePicker, setReferencePicker] = useState<{
    referenceId?: string;
  } | null>(null);
  const [referenceLocales, setReferenceLocales] = useState<{
    documentId: string;
    requestedLocale: string;
    locales: string[];
  } | null>(null);
  const openingReference = useRef<AbortController | null>(null);
  useEffect(() => () => openingReference.current?.abort(), []);
  const titleRef = useRef<HTMLInputElement>(null);
  const kdocRef = useRef<KdocEditorHandle>(null);
  const latestValueRef = useRef<JSONContent>(s.content());
  const [resetGeneration, setResetGeneration] = useState(0);
  const deferredBody = useDeferredValue(s.draft.body);
  const documentReferences = useMemo(
    () => extractDraftReferences(deferredBody),
    [deferredBody],
  );
  // P2-T010 explicit upgrade: resolve per-Snippet approved revisions for every
  // snippetRef in this draft. Only approved revisions are ever offered; there
  // is no floating "latest" reference.
  const [snippetApproved, setSnippetApproved] = useState<
    Record<string, number[] | null>
  >({});
  // One in-flight/settled lookup per Locale+Snippet; the editor's own initial
  // content update re-runs this effect, so the cache must not live in state
  // nor be cancelled by effect cleanup. Failures release the key for retry.
  const snippetLookups = useRef(new Map<string, Promise<number[]>>());
  const snippetLookupQueue = useMemo(() => createConcurrencyQueue(4), []);
  useEffect(() => {
    const locale = s.snapshot.draft.value.locale;
    const snippetIds = [
      ...new Set(
        documentReferences
          .filter((r) => r.kind === "snippetRef" && r.targetId)
          .map((r) => r.targetId),
      ),
    ];
    for (const id of snippetIds) {
      const key = `${locale}|${id}`;
      if (snippetLookups.current.has(key)) continue;
      // Each Locale owns an independent approved pointer (ADR-018).
      const lookup = snippetLookupQueue.enqueue(() =>
        snippetService.listSnippetRevisions(id, locale).then(
          (revisions) =>
            revisions
              .filter((rev) => rev.approvedAt !== null)
              .map((rev) => rev.revision)
              .sort((a, b) => a - b),
          (error) => {
            snippetLookups.current.delete(key);
            throw error;
          },
        ),
      );
      const tracked = lookup.catch(() => [] as number[]);
      snippetLookups.current.set(key, tracked);
      void tracked.then((approved) =>
        setSnippetApproved((prev) => ({ ...prev, [id]: approved })),
      );
    }
  }, [
    documentReferences,
    s.snapshot.draft.value.locale,
    snippetLookupQueue,
    snippetService,
  ]);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [refTargetNames, setRefTargetNames] = useState<Record<string, string>>(
    {},
  );
  const [refTargetStatus, setRefTargetStatus] = useState<
    Record<string, "loading" | "ready" | "unavailable">
  >({});
  const refNameLookups = useRef(new Set<string>());
  const refNameRetries = useRef(new Map<string, number>());
  const referenceLookupQueue = useMemo(() => createConcurrencyQueue(4), []);
  const [lookupRetryTick, setLookupRetryTick] = useState(0);
  useEffect(() => {
    const locale = s.snapshot.draft.value.locale;
    const projectId = s.snapshot.document.projectId;
    const markLoading = (key: string) => {
      setRefTargetStatus((prev) =>
        prev[key] ? prev : { ...prev, [key]: "loading" },
      );
    };
    const markReady = (key: string, name: string) => {
      if (!mountedRef.current) return;
      setRefTargetNames((prev) => ({ ...prev, [key]: name }));
      setRefTargetStatus((prev) => ({ ...prev, [key]: "ready" }));
    };
    const markUnavailable = (key: string) => {
      if (!mountedRef.current) return;
      setRefTargetStatus((prev) => ({ ...prev, [key]: "unavailable" }));
    };
    /**
     * Bounded-concurrency lookup with a released key + delayed effect re-run
     * on failure, so transient 5xx/network errors are retried instead of
     * permanently rendering "不可用".
     */
    const scheduleLookup = (
      key: string,
      load: () => Promise<string | null>,
    ) => {
      if (refNameLookups.current.has(key)) return;
      refNameLookups.current.add(key);
      markLoading(key);
      void referenceLookupQueue
        .enqueue(load)
        .then((name) => {
          refNameRetries.current.delete(key);
          if (name) markReady(key, name);
          else markUnavailable(key);
        })
        .catch(() => {
          markUnavailable(key);
          refNameLookups.current.delete(key);
          const attempts = refNameRetries.current.get(key) ?? 0;
          if (attempts >= 2) return;
          refNameRetries.current.set(key, attempts + 1);
          setTimeout(() => {
            if (mountedRef.current) setLookupRetryTick((tick) => tick + 1);
          }, REFERENCE_LOOKUP_RETRY_MS);
        });
    };

    for (const ref of documentReferences) {
      if ((ref.kind === "image" || ref.kind === "attachment") && ref.targetId) {
        const key = `asset:${ref.targetId}`;
        scheduleLookup(key, async () => {
          const res = await assetService.getAsset(ref.targetId!);
          return res.value.name || null;
        });
      } else if (ref.kind === "snippetRef" && ref.targetId) {
        const key = `snippet:${ref.targetId}`;
        scheduleLookup(key, async () => {
          const res = await snippetService.getSnippet(ref.targetId!);
          return res.value.name || null;
        });
      } else if (
        (ref.kind === "documentRef" || ref.kind === "documentLink") &&
        ref.targetId
      ) {
        const key = `doc:${locale}:${ref.targetId}`;
        scheduleLookup(key, async () => {
          const res = await s.service.getDocument(ref.targetId!, { projectId });
          return (
            res.value.variants.find((variant) => variant.locale === locale)
              ?.title ||
            res.value.variants[0]?.title ||
            null
          );
        });
      } else if (ref.kind === "apiRef" && ref.targetId) {
        const key = `api:${ref.targetId}`;
        scheduleLookup(key, async () => {
          const res = await apiDefinitionService.getApiDefinition(
            ref.targetId!,
          );
          return res.value.name || null;
        });
      }
    }
  }, [
    documentReferences,
    assetService,
    snippetService,
    apiDefinitionService,
    referenceLookupQueue,
    lookupRetryTick,
    s,
  ]);
  const run = useCallback(
    async (operation: () => Promise<unknown>) => {
      try {
        const result = operation();
        refresh();
        await result;
      } catch (e) {
        setNotice(e instanceof Error ? e.message : "操作失败");
      } finally {
        refresh();
      }
    },
    [refresh],
  );
  useEffect(() => {
    if (!dirtyBridgeRef) return;
    const runBridgeSave = async (retryBlocked: boolean): Promise<boolean> => {
      try {
        if (
          retryBlocked &&
          s.blocked &&
          !s.conflict &&
          !s.offline &&
          !s.recoveryPending &&
          !s.busy &&
          !s.pendingOperation &&
          s.writable
        ) {
          await s.retrySave();
        }
        await s.flushSave();
        if (
          !s.dirty &&
          !s.savingDraft &&
          !s.blocked &&
          !s.conflict &&
          !s.error
        ) {
          refresh();
          return true;
        }
        refresh();
        return false;
      } catch (e) {
        setNotice(e instanceof Error ? e.message : "保存失败");
        refresh();
        return false;
      }
    };
    dirtyBridgeRef.current = {
      isDirty: () => s.dirty || s.savingDraft || s.busy || s.pendingOperation,
      canSilentSave: () =>
        !previewMode &&
        liveTranslation?.status !== "streaming" &&
        canSilentSwitchSave(s),
      silentSaveNow: () => runBridgeSave(false),
      saveNow: () => runBridgeSave(true),
      discardNow: () => {
        allowLeaveRef.current = true;
        s.discardWorkingChanges();
      },
      getBlockReason: () => s.error,
    };
    return () => {
      dirtyBridgeRef.current = null;
    };
  }, [dirtyBridgeRef, liveTranslation?.status, previewMode, s, refresh]);
  useEffect(() => {
    return () => {
      // Locale/document switch or unmount must not lose the debounced cache.
      s.flushRecovery();
    };
  }, [s]);
  useEffect(() => {
    // Structural/save-state changes re-render once; body keystrokes only
    // schedule the 300ms indicator refresh (P8-T019).
    const unsubscribe = s.subscribe(refresh);
    const unsubscribeContent = s.subscribeContent(refreshSoon);
    return () => {
      unsubscribe();
      unsubscribeContent();
    };
  }, [s, refresh, refreshSoon]);
  useEffect(() => {
    const online = () => {
      s.setOffline(false);
      refresh();
    };
    const offline = () => {
      s.setOffline(true);
      refresh();
    };
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
    };
  }, [s, refresh]);
  const autosaveControllerRef = useRef<DocumentAutosaveController | null>(null);
  useEffect(() => {
    const controller = new DocumentAutosaveController(
      s,
      () => run(() => s.save()),
      {
        delayMs: DOCUMENT_AUTOSAVE_DEBOUNCE_MS,
        maxWaitMs: DOCUMENT_AUTOSAVE_MAX_WAIT_MS,
        jitterRatio: DOCUMENT_AUTOSAVE_JITTER_RATIO,
      },
    );
    autosaveControllerRef.current = controller;
    const onWindowBlur = () => controller.flushIfEligible();
    const onVisibilityChange = () => {
      if (document.hidden) controller.flushIfEligible();
    };
    window.addEventListener("blur", onWindowBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      controller.dispose();
      if (autosaveControllerRef.current === controller) {
        autosaveControllerRef.current = null;
      }
    };
  }, [s, run]);
  useEffect(() => {
    autosaveControllerRef.current?.setSuspended(
      Boolean(
        suspendAutoSave ||
        liveTranslation?.status === "streaming" ||
        previewMode,
      ),
    );
  }, [liveTranslation?.status, previewMode, suspendAutoSave]);
  useEffect(() => {
    let acceptedHash = window.location.hash;
    const pending = () =>
      s.dirty || s.savingDraft || s.busy || s.pendingOperation;
    const unload = (event: BeforeUnloadEvent) => {
      if (pending()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    const navigate = (event: HashChangeEvent) => {
      if (allowLeaveRef.current) {
        allowLeaveRef.current = false;
        acceptedHash = window.location.hash;
        return;
      }
      if (window.location.hash !== acceptedHash && pending()) {
        const targetHash = window.location.hash;
        history.replaceState(null, "", acceptedHash);
        event.stopImmediatePropagation();
        setPendingLeaveHash(targetHash);
        return;
      }
      acceptedHash = window.location.hash;
    };
    const requestNavigation = (event: Event) => {
      const target = normalizeHash(
        (event as CustomEvent<NavigationRequestDetail>).detail?.hash ?? "",
      );
      if (!target || target === window.location.hash) return;
      if (!pending()) return;
      event.preventDefault();
      setPendingLeaveHash(target);
    };
    const keyboard = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        // Read-only preview never saves; the browser's own dialog is fine.
        if (previewMode) return;
        event.preventDefault();
        void run(() => s.save());
        return;
      }
      // Esc is the keyboard exit of the read-only preview; an open dialog
      // keeps its own Escape handling and must not be closed twice.
      if (
        previewMode &&
        event.key === "Escape" &&
        !document.querySelector('[role="dialog"], [role="alertdialog"], dialog')
      ) {
        event.preventDefault();
        exitPreview();
      }
    };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("hashchange", navigate, true);
    window.addEventListener("keydown", keyboard);
    window.addEventListener(NAVIGATION_REQUEST_EVENT, requestNavigation);
    return () => {
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("hashchange", navigate, true);
      window.removeEventListener("keydown", keyboard);
      window.removeEventListener(NAVIGATION_REQUEST_EVENT, requestNavigation);
    };
  }, [s, run, previewMode, exitPreview]);
  // Preview disables every editing affordance: title input and the engine's
  // editing chrome all key off this single flag.
  const disabled =
    previewMode ||
    !s.writable ||
    s.busy ||
    s.pendingOperation ||
    s.recoveryPending;
  const d = s.snapshot.draft.value;
  const projectId = s.snapshot.document.projectId;
  const saveTemplateScopes = useMemo(
    () =>
      templateScopeOptions({
        projectArchived: Boolean(projectArchived || s.snapshot.frozen),
        projectRole,
        spaces: writableSpaces ?? [],
        demo: s.service.demo,
      }),
    [
      projectArchived,
      s.snapshot.frozen,
      projectRole,
      writableSpaces,
      s.service.demo,
    ],
  );
  const saveTemplateAllowed =
    projectRole !== undefined
      ? saveTemplateScopes.length > 0
      : !projectArchived &&
        !s.snapshot.frozen &&
        (s.writable || (writableSpaces?.length ?? 0) > 0);
  const saveTemplateDisabled = s.offline || !saveTemplateAllowed;
  const saveTemplateTitle = s.offline
    ? "当前离线，无法保存为模板"
    : projectArchived || s.snapshot.frozen
      ? "项目或知识空间已归档，无法保存为模板"
      : !saveTemplateAllowed
        ? "当前账号没有可写入的模板作用域"
        : "将当前语言草稿另存为文档模板";
  const isAnnotationReadOnly = Boolean(s.snapshot.frozen || s.offline);
  const annotationTriggerRef = useRef<HTMLButtonElement>(null);
  const [annotationThreads, setAnnotationThreads] = useState<
    DocumentAnnotationThread[]
  >([]);
  const [annotationsLoading, setAnnotationsLoading] = useState(true);
  const [annotationsLoadedKey, setAnnotationsLoadedKey] = useState("");
  const [annotationsError, setAnnotationsError] = useState("");
  const [annotationsAttempt, setAnnotationsAttempt] = useState(0);
  const [annotationFilter, setAnnotationFilter] =
    useState<DocumentAnnotationThreadStatusFilter>("open");
  const [annotationSidebarOpen, setAnnotationSidebarOpen] = useState(false);
  const [activeAnnotationThreadId, setActiveAnnotationThreadId] = useState<
    string | null
  >(null);
  const [
    focusedResolvedAnnotationThreadId,
    setFocusedResolvedAnnotationThreadId,
  ] = useState<string | null>(null);
  const [resolvedAnchors, setResolvedAnchors] = useState<
    readonly ResolvedAnnotationAnchor[]
  >([]);
  const [draftAnnotationRequest, setDraftAnnotationRequest] =
    useState<AnnotationDraftRequest | null>(null);
  const resolvedFocusTimerRef = useRef<number>(0);
  const deletingByTextRemovalRef = useRef<Set<string>>(new Set());
  const annotationThreadsRef =
    useRef<DocumentAnnotationThread[]>(annotationThreads);
  annotationThreadsRef.current = annotationThreads;
  const [overlapSelection, setOverlapSelection] = useState<{
    hits: readonly AnnotationClickHit[];
    context: AnnotationSelectContext;
  } | null>(null);
  const deepLinkSeqRef = useRef(1);
  const lastDeepLinkRef = useRef<{ threadId: string; hash: string }>({
    threadId: "",
    hash: "",
  });
  const [pendingDeepLink, setPendingDeepLink] = useState<{
    threadId: string;
    seq: number;
  } | null>(() => {
    const threadId = parseAnnotationThreadIdFromHash(window.location.hash);
    if (!threadId) return null;
    lastDeepLinkRef.current = { threadId, hash: window.location.hash };
    return { threadId, seq: 1 };
  });
  const [sidebarDeepLinkFocus, setSidebarDeepLinkFocus] = useState<{
    threadId: string;
    seq: number;
  } | null>(null);

  const expectedAnnotationsKey = `${d.documentId}:${d.locale}:${annotationsAttempt}`;
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    setAnnotationsLoading(true);
    setAnnotationsError("");
    annotationService
      .listThreads(d.documentId, d.locale, "all", controller.signal)
      .then((res) => {
        if (!live || controller.signal.aborted) return;
        setAnnotationThreads(res.items);
        setAnnotationsLoadedKey(expectedAnnotationsKey);
      })
      .catch((err: unknown) => {
        if (!live || controller.signal.aborted) return;
        setAnnotationsError(
          err instanceof Error ? err.message : "加载文档批注失败",
        );
        setAnnotationsLoadedKey(expectedAnnotationsKey);
      })
      .finally(() => {
        if (live && !controller.signal.aborted) {
          setAnnotationsLoading(false);
        }
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [annotationService, d.documentId, d.locale, expectedAnnotationsKey]);

  useEffect(() => {
    if (properties.open) {
      setAnnotationSidebarOpen(false);
    }
  }, [properties.open]);

  const openAnnotationSidebar = useCallback(() => {
    properties.dismiss();
    setAnnotationSidebarOpen(true);
  }, [properties]);

  const openAnnotationCount = useMemo(
    () => annotationThreads.filter((t) => t.status === "open").length,
    [annotationThreads],
  );

  const editorAnnotationsInput = useMemo(
    () =>
      annotationThreads.map((t) => ({
        threadId: t.threadId,
        status: t.status,
        anchor: t.anchor,
      })),
    [annotationThreads],
  );

  useEffect(() => {
    return () => {
      if (resolvedFocusTimerRef.current) {
        window.clearTimeout(resolvedFocusTimerRef.current);
        resolvedFocusTimerRef.current = 0;
      }
    };
  }, []);

  const clearResolvedFocusTimer = useCallback(() => {
    if (resolvedFocusTimerRef.current) {
      window.clearTimeout(resolvedFocusTimerRef.current);
      resolvedFocusTimerRef.current = 0;
    }
  }, []);

  const focusAnnotationThread = useCallback(
    (
      threadId: string,
      status?: "open" | "resolved",
      options?: { fromDeepLink?: boolean },
    ) => {
      clearResolvedFocusTimer();
      setActiveAnnotationThreadId(threadId);
      if (status === "resolved") {
        setFocusedResolvedAnnotationThreadId(threadId);
        resolvedFocusTimerRef.current = window.setTimeout(() => {
          setFocusedResolvedAnnotationThreadId((curr) =>
            curr === threadId ? null : curr,
          );
          resolvedFocusTimerRef.current = 0;
        }, 2600);
      } else {
        setFocusedResolvedAnnotationThreadId(null);
      }
      openAnnotationSidebar();
      if (options?.fromDeepLink && status) {
        setAnnotationFilter(status);
      } else if (status === "resolved") {
        setAnnotationFilter((prev) => (prev === "open" ? "resolved" : prev));
      } else if (status === "open") {
        setAnnotationFilter((prev) => (prev === "resolved" ? "open" : prev));
      }
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          kdocRef.current?.scrollToAnnotation(threadId);
        });
      } else {
        kdocRef.current?.scrollToAnnotation(threadId);
      }
    },
    [clearResolvedFocusTimer, openAnnotationSidebar],
  );

  const handleFocusDraftAnnotation = useCallback(() => {
    kdocRef.current?.scrollToDraftAnnotation();
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const nextHash = window.location.hash;
      const nextThreadId = parseAnnotationThreadIdFromHash(nextHash);
      if (
        nextThreadId &&
        (nextThreadId !== lastDeepLinkRef.current.threadId ||
          nextHash !== lastDeepLinkRef.current.hash)
      ) {
        const nextParams = new URLSearchParams(nextHash.split("?")[1] ?? "");
        if (nextParams.get("mode") !== "review") {
          setViewMode("editor");
        }
        const seq = ++deepLinkSeqRef.current;
        lastDeepLinkRef.current = { threadId: nextThreadId, hash: nextHash };
        setPendingDeepLink({ threadId: nextThreadId, seq });
      }
    };
    const onAnnotationDeepLink = (event: Event) => {
      const detail = (event as CustomEvent<AnnotationDeepLinkDetail>).detail;
      if (
        !detail ||
        detail.documentId !== d.documentId ||
        (detail.locale && detail.locale !== d.locale) ||
        !detail.threadId
      ) {
        return;
      }
      setViewMode("editor");
      const seq = ++deepLinkSeqRef.current;
      lastDeepLinkRef.current = {
        threadId: detail.threadId,
        hash: window.location.hash,
      };
      setPendingDeepLink({ threadId: detail.threadId, seq });
    };
    window.addEventListener("hashchange", onHashChange);
    window.addEventListener(ANNOTATION_DEEP_LINK_EVENT, onAnnotationDeepLink);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      window.removeEventListener(
        ANNOTATION_DEEP_LINK_EVENT,
        onAnnotationDeepLink,
      );
    };
  }, [d.documentId, d.locale]);

  useEffect(() => {
    if (
      !pendingDeepLink ||
      annotationsLoading ||
      annotationsLoadedKey !== expectedAnnotationsKey
    ) {
      return;
    }
    if (annotationsError) {
      openAnnotationSidebar();
      setPendingDeepLink(null);
      return;
    }
    const target = annotationThreads.find(
      (t) => t.threadId === pendingDeepLink.threadId,
    );
    if (!target) {
      openAnnotationSidebar();
      toast.info("未在当前语言找到目标批注线程，可能已被删除。");
      setPendingDeepLink(null);
      return;
    }
    focusAnnotationThread(target.threadId, target.status, {
      fromDeepLink: true,
    });
    setSidebarDeepLinkFocus({
      threadId: target.threadId,
      seq: pendingDeepLink.seq,
    });
    setPendingDeepLink(null);
  }, [
    pendingDeepLink,
    annotationsLoading,
    annotationsLoadedKey,
    expectedAnnotationsKey,
    annotationsError,
    annotationThreads,
    focusAnnotationThread,
    openAnnotationSidebar,
  ]);

  const handleRequestCreateAnnotation = useCallback(
    (request: AnnotationCreateRequest) => {
      if (isAnnotationReadOnly) return;
      setOverlapSelection(null);
      setDraftAnnotationRequest({
        anchor: request.anchor as DocumentAnnotationAnchor,
        anchorContext: { source: "working_copy" },
      });
      openAnnotationSidebar();
    },
    [isAnnotationReadOnly, openAnnotationSidebar],
  );

  const handleSelectAnnotationThreads = useCallback(
    (hits: readonly AnnotationClickHit[], context: AnnotationSelectContext) => {
      if (hits.length === 0) return;
      if (hits.length === 1) {
        setOverlapSelection(null);
        focusAnnotationThread(hits[0].threadId, hits[0].status);
        return;
      }
      setOverlapSelection({ hits, context });
    },
    [focusAnnotationThread],
  );

  const fetchAnnotationMentionCandidates = useCallback(
    async (query: string, signal?: AbortSignal) => {
      const res = await annotationService.listMentionCandidates(d.documentId, {
        q: query,
        limit: 10,
        signal,
      });
      return res.items;
    },
    [annotationService, d.documentId],
  );

  const replaceAnnotationThread = useCallback(
    (nextThread: DocumentAnnotationThread) => {
      setAnnotationThreads((prev) => {
        const exists = prev.some((t) => t.threadId === nextThread.threadId);
        if (!exists) return [nextThread, ...prev];
        return prev.map((t) =>
          t.threadId === nextThread.threadId ? nextThread : t,
        );
      });
    },
    [],
  );

  const handleCreateAnnotationThread = useCallback(
    async (input: {
      anchor: DocumentAnnotationAnchor;
      anchorContext?: DocumentAnnotationAnchorContext | null;
      body: string;
      mentionedUserIds: string[];
    }) => {
      const created = await annotationService.createThread(d.documentId, {
        locale: d.locale,
        anchor: input.anchor,
        anchorContext: input.anchorContext ?? { source: "working_copy" },
        body: input.body,
        mentionedUserIds: input.mentionedUserIds,
      });
      replaceAnnotationThread(created.value);
      setDraftAnnotationRequest(null);
      setAnnotationFilter("open");
      setActiveAnnotationThreadId(created.value.threadId);
      setFocusedResolvedAnnotationThreadId(null);
      emitAnnotationInboxChanged({ projectId });
    },
    [
      annotationService,
      d.documentId,
      d.locale,
      projectId,
      replaceAnnotationThread,
    ],
  );

  const handleCreateAnnotationComment = useCallback(
    async (input: {
      threadId: string;
      body: string;
      mentionedUserIds: string[];
    }) => {
      await annotationService.createComment(d.documentId, input.threadId, {
        body: input.body,
        mentionedUserIds: input.mentionedUserIds,
      });
      const updated = await annotationService.getThread(
        d.documentId,
        input.threadId,
      );
      replaceAnnotationThread(updated.value);
      emitAnnotationInboxChanged({ projectId });
    },
    [annotationService, d.documentId, projectId, replaceAnnotationThread],
  );

  const handleUpdateAnnotationComment = useCallback(
    async (input: {
      threadId: string;
      commentId: string;
      body: string;
      mentionedUserIds: string[];
      etag: string;
    }) => {
      await annotationService.updateComment(
        d.documentId,
        input.threadId,
        input.commentId,
        {
          body: input.body,
          mentionedUserIds: input.mentionedUserIds,
        },
        input.etag,
      );
      const updated = await annotationService.getThread(
        d.documentId,
        input.threadId,
      );
      replaceAnnotationThread(updated.value);
      emitAnnotationInboxChanged({ projectId });
    },
    [annotationService, d.documentId, projectId, replaceAnnotationThread],
  );

  const handleDeleteAnnotationComment = useCallback(
    async (input: { threadId: string; commentId: string; etag?: string }) => {
      await annotationService.deleteComment(
        d.documentId,
        input.threadId,
        input.commentId,
        input.etag,
      );
      const updated = await annotationService.getThread(
        d.documentId,
        input.threadId,
      );
      replaceAnnotationThread(updated.value);
      emitAnnotationInboxChanged({ projectId });
    },
    [annotationService, d.documentId, projectId, replaceAnnotationThread],
  );

  const handleResolveAnnotationThread = useCallback(
    async (thread: DocumentAnnotationThread) => {
      const updated = await annotationService.resolveThread(
        d.documentId,
        thread.threadId,
        thread.etag,
      );
      replaceAnnotationThread(updated.value);
      if (focusedResolvedAnnotationThreadId === thread.threadId) {
        clearResolvedFocusTimer();
        setFocusedResolvedAnnotationThreadId(null);
      }
      emitAnnotationInboxChanged({ projectId });
    },
    [
      annotationService,
      clearResolvedFocusTimer,
      d.documentId,
      focusedResolvedAnnotationThreadId,
      projectId,
      replaceAnnotationThread,
    ],
  );

  const handleReopenAnnotationThread = useCallback(
    async (thread: DocumentAnnotationThread) => {
      const updated = await annotationService.reopenThread(
        d.documentId,
        thread.threadId,
        thread.etag,
      );
      replaceAnnotationThread(updated.value);
      if (focusedResolvedAnnotationThreadId === thread.threadId) {
        clearResolvedFocusTimer();
        setFocusedResolvedAnnotationThreadId(null);
      }
      setAnnotationFilter("open");
      emitAnnotationInboxChanged({ projectId });
    },
    [
      annotationService,
      clearResolvedFocusTimer,
      d.documentId,
      focusedResolvedAnnotationThreadId,
      projectId,
      replaceAnnotationThread,
    ],
  );

  const handleDeleteAnnotationThread = useCallback(
    async (thread: DocumentAnnotationThread) => {
      await annotationService.deleteThread(
        d.documentId,
        thread.threadId,
        thread.etag,
      );
      setAnnotationThreads((prev) =>
        prev.filter((t) => t.threadId !== thread.threadId),
      );
      if (activeAnnotationThreadId === thread.threadId) {
        setActiveAnnotationThreadId(null);
      }
      if (focusedResolvedAnnotationThreadId === thread.threadId) {
        clearResolvedFocusTimer();
        setFocusedResolvedAnnotationThreadId(null);
      }
      emitAnnotationInboxChanged({ projectId });
    },
    [
      activeAnnotationThreadId,
      annotationService,
      clearResolvedFocusTimer,
      d.documentId,
      focusedResolvedAnnotationThreadId,
      projectId,
    ],
  );

  const handleAnnotationsTextDeleted = useCallback(
    (threadIds: readonly string[]) => {
      if (isAnnotationReadOnly || threadIds.length === 0) return;
      const targets = threadIds
        .map((id) =>
          annotationThreadsRef.current.find((t) => t.threadId === id),
        )
        .filter(
          (t): t is DocumentAnnotationThread =>
            Boolean(t) &&
            t!.status === "open" &&
            t!.canDelete &&
            t!.anchor.kind === "text_range" &&
            !deletingByTextRemovalRef.current.has(t!.threadId),
        );
      if (targets.length === 0) return;

      const targetIds = new Set(targets.map((t) => t.threadId));
      for (const id of targetIds) {
        deletingByTextRemovalRef.current.add(id);
      }
      setAnnotationThreads((prev) =>
        prev.filter((t) => !targetIds.has(t.threadId)),
      );
      setActiveAnnotationThreadId((curr) =>
        curr && targetIds.has(curr) ? null : curr,
      );

      for (const thread of targets) {
        void annotationService
          .deleteThread(d.documentId, thread.threadId, thread.etag)
          .then(() => {
            emitAnnotationInboxChanged({ projectId });
          })
          .catch((err: unknown) => {
            setAnnotationThreads((prev) =>
              prev.some((t) => t.threadId === thread.threadId)
                ? prev
                : [thread, ...prev],
            );
            toast.error(
              err instanceof Error
                ? err.message
                : "划词内容已清空，但同步删除批注失败。",
            );
          })
          .finally(() => {
            deletingByTextRemovalRef.current.delete(thread.threadId);
          });
      }
    },
    [annotationService, d.documentId, isAnnotationReadOnly, projectId],
  );

  const handleDraftAnnotationTextDeleted = useCallback(() => {
    setDraftAnnotationRequest(null);
  }, []);
  const aiAuthoringEnabled = Boolean(
    projectAiSettings?.organizationAiEnabled &&
    projectAiSettings?.authoringEnabled,
  );
  const canDocumentAi =
    aiAuthoringEnabled && s.writable && !s.snapshot.frozen && !previewMode;
  const canTranslateVariant =
    canDocumentAi &&
    s.snapshot.document.variants.some((v) => v.locale !== d.locale);
  const orderedVariants = useMemo(
    () =>
      [...s.snapshot.document.variants].sort((a, b) => {
        const aCurr = a.locale === d.locale ? 0 : 1;
        const bCurr = b.locale === d.locale ? 0 : 1;
        return aCurr - bCurr;
      }),
    [s.snapshot.document.variants, d.locale],
  );
  const kdocAiAssistant = useMemo(
    () =>
      buildKdocAiAssistant({
        projectId,
        targetType: "document",
        entityId: d.documentId,
        locale: d.locale,
        aiService,
        projectAiSettings,
        orgAiSettings,
        writable: s.writable && !disabled,
        previewMode,
        disabled: s.offline || s.blocked,
        disabledReason: s.offline
          ? "离线状态下不可使用 AI 写作"
          : s.blocked
            ? "当前草稿处于冲突或阻塞状态，暂不可使用 AI 写作"
            : undefined,
      }),
    [
      projectId,
      d.documentId,
      d.locale,
      aiService,
      projectAiSettings,
      orgAiSettings,
      s.writable,
      disabled,
      previewMode,
      s.offline,
      s.blocked,
    ],
  );
  useEffect(() => {
    setTranslationJob(null);
    setDismissedFailedJobId(null);
    if (!aiAuthoringEnabled || !s.writable || s.snapshot.frozen) return;
    let live = true;
    const controller = new AbortController();
    void (async () => {
      try {
        // Cursor-complete job scan: an old queued translation must not vanish
        // because 50 newer jobs filled the first page (P8-T017).
        const items = [];
        let cursor: string | undefined;
        do {
          controller.signal.throwIfAborted();
          const list = await aiService.listProjectAiJobs(
            projectId,
            { jobType: "translate_variant", limit: 100, cursor },
            controller.signal,
          );
          items.push(...list.items);
          if (!list.nextCursor || list.nextCursor === cursor) break;
          cursor = list.nextCursor;
        } while (cursor);
        if (!live) return;
        const forTarget = items
          .filter((job) => {
            if (job.targetId !== d.documentId) return false;
            const target =
              typeof job.inputPayload?.targetLocale === "string"
                ? job.inputPayload.targetLocale
                : isAiVariantTranslationPreview(job.resultPayload)
                  ? job.resultPayload.targetLocale
                  : null;
            return target ? target === d.locale : true;
          })
          .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
        const activeJob =
          forTarget.find(
            (job) => job.status === "queued" || job.status === "running",
          ) ?? null;
        if (activeJob) {
          setTranslationJob(activeJob);
          return;
        }
        const newest = forTarget[0] ?? null;
        if (
          newest &&
          newest.status === "succeeded" &&
          !newest.appliedAt &&
          isAiVariantTranslationPreview(newest.resultPayload)
        ) {
          setTranslationJob(newest);
          return;
        }
        if (newest && newest.status === "failed") {
          const updatedMs = Date.parse(newest.updatedAt || newest.createdAt);
          if (
            Number.isFinite(updatedMs) &&
            Date.now() - updatedMs <= 30 * 60 * 1000
          ) {
            setTranslationJob(newest);
            return;
          }
        }
        setTranslationJob(null);
      } catch {
        /* 后台翻译任务列表读取失败不阻断文档编辑 */
      }
    })();
    return () => {
      live = false;
      controller.abort();
    };
  }, [
    aiAuthoringEnabled,
    aiService,
    d.documentId,
    d.locale,
    projectId,
    s.snapshot.frozen,
    s.writable,
  ]);
  const activeTranslationJobId =
    translationJob &&
    (translationJob.status === "queued" || translationJob.status === "running")
      ? translationJob.jobId
      : null;
  useEffect(() => {
    // VariantTranslationModal 已自带轮询并在更新时回调 onJobUpdated，避免重复请求。
    if (!activeTranslationJobId || modal === "translate_variant") return;
    let live = true;
    const controller = new AbortController();
    const stop = startAdaptivePoll({
      signal: controller.signal,
      initialDelayMs: 800,
      maxDelayMs: 5000,
      poll: async () => {
        const latest = await aiService.getAiJob(
          activeTranslationJobId,
          controller.signal,
        );
        if (!live) return false;
        setTranslationJob(latest);
        return latest.status === "queued" || latest.status === "running";
      },
    });
    return () => {
      live = false;
      stop();
      controller.abort();
    };
  }, [activeTranslationJobId, aiService, modal]);

  const liveTransRawRef = useRef("");
  const liveTransTitleBufRef = useRef("");
  const liveTransShownLenRef = useRef(0);
  const liveTransRafRef = useRef(0);
  const stopLiveTransTypewriter = useCallback((clearWidget = true) => {
    if (liveTransRafRef.current) {
      window.cancelAnimationFrame(liveTransRafRef.current);
      liveTransRafRef.current = 0;
    }
    liveTransRawRef.current = "";
    liveTransTitleBufRef.current = "";
    liveTransShownLenRef.current = 0;
    if (clearWidget) {
      kdocRef.current?.setLiveStream(null);
    }
  }, []);

  const scheduleLiveTransTick = useCallback(() => {
    if (liveTransRafRef.current) return;
    const step = () => {
      liveTransRafRef.current = 0;
      const target = liveTransRawRef.current;
      const cur = liveTransShownLenRef.current;
      if (cur >= target.length) return;
      const remaining = target.length - cur;
      const delta =
        remaining <= 3 ? remaining : Math.max(2, Math.ceil(remaining / 5));
      const nextLen = Math.min(target.length, cur + delta);
      liveTransShownLenRef.current = nextLen;
      kdocRef.current?.setLiveStream({
        text: target.slice(0, nextLen),
        streaming: true,
      });
      if (nextLen < target.length) {
        liveTransRafRef.current = window.requestAnimationFrame(step);
      }
    };
    liveTransRafRef.current = window.requestAnimationFrame(step);
  }, []);

  const stopLiveTranslation = useCallback(() => {
    setPendingLiveTranslation(null);
    stopLiveTransTypewriter(true);
    setLiveTranslation(null);
    setLiveTranslationNotice(
      "已停止实时翻译，可继续手动编辑当前草稿或从「AI 文档助手」重新翻译。",
    );
  }, [stopLiveTransTypewriter]);

  const retryLiveTranslation = useCallback(
    (sourceLocale: string, basis: AiVariantTranslationBasis) => {
      setPendingLiveTranslation({
        documentId: d.documentId,
        sourceLocale,
        targetLocale: d.locale,
        basis,
        createdAtMs: Date.now(),
      });
    },
    [d.documentId, d.locale],
  );

  const renderDocumentAiMenu = (placement: "bar" | "properties") => (
    <DocumentAiMenu
      placement={placement}
      canDocumentAi={canDocumentAi}
      canTranslateVariant={canTranslateVariant}
      locale={d.locale}
      offline={s.offline}
      aiMenuTriggerRef={aiMenuTriggerRef}
      setDocumentAiAction={setDocumentAiAction}
      setModal={setModal}
      setFaqModalOrigin={setFaqModalOrigin}
    />
  );
  const liveTransDepsRef = useRef({
    aiService,
    refresh,
    run,
    s,
  });
  liveTransDepsRef.current = {
    aiService,
    refresh,
    run,
    s,
  };

  useEffect(() => {
    if (!canDocumentAi || !pendingLiveTranslation) return;
    const { sourceLocale, basis } = pendingLiveTranslation;
    const { aiService: currentAiService } = liveTransDepsRef.current;
    const controller = new AbortController();
    stopLiveTransTypewriter(false);
    liveTransTitleBufRef.current = "";
    liveTransRawRef.current = "";
    setLiveTranslationNotice("");
    setLiveTranslation({
      sourceLocale,
      basis,
      status: "streaming",
      progressCurrent: 0,
      progressTotal: 1,
    });
    kdocRef.current?.setLiveStream({ text: "", streaming: true });

    void currentAiService
      .streamTranslateDocumentVariant(
        d.documentId,
        { sourceLocale, targetLocale: d.locale, basis },
        {
          onDelta: (delta) => {
            if (controller.signal.aborted) return;
            let nextLiveTitle: string | undefined;
            if (delta.title) {
              liveTransTitleBufRef.current = delta.title;
              nextLiveTitle = delta.title;
            } else if (delta.titleDelta) {
              liveTransTitleBufRef.current += delta.titleDelta;
              nextLiveTitle = liveTransTitleBufRef.current;
            }
            if (delta.text) {
              liveTransRawRef.current += delta.text;
              scheduleLiveTransTick();
            }
            if (
              nextLiveTitle !== undefined ||
              delta.progressCurrent !== undefined ||
              delta.progressTotal !== undefined
            ) {
              setLiveTranslation((prev) =>
                prev
                  ? {
                      ...prev,
                      ...(nextLiveTitle !== undefined
                        ? { liveTitle: nextLiveTitle }
                        : {}),
                      progressCurrent:
                        delta.progressCurrent ?? prev.progressCurrent,
                      progressTotal: Math.max(
                        1,
                        delta.progressTotal ?? prev.progressTotal,
                      ),
                    }
                  : prev,
              );
            }
          },
          onDone: (result) => {
            if (controller.signal.aborted) return;
            stopLiveTransTypewriter(true);
            setPendingLiveTranslation(null);
            const {
              refresh: refreshEditor,
              run: runTask,
              s: currentSession,
            } = liveTransDepsRef.current;
            const nextTitle = result.title.trim() || currentSession.draft.title;
            const converted = kdocToTiptap(result.body);
            if (!converted.ok) {
              setLiveTranslation({
                sourceLocale,
                basis,
                status: "error",
                progressCurrent: 0,
                progressTotal: 1,
                errorMessage: "翻译结果未通过 KDoc V1 结构校验，请重试。",
              });
              return;
            }
            const replaced =
              kdocRef.current?.replaceKdocDocument(result.body) ?? false;
            if (!replaced) {
              latestValueRef.current = converted.value;
              setResetGeneration((g) => g + 1);
            }
            try {
              currentSession.change(nextTitle, latestValueRef.current);
            } catch {
              /* ignore */
            }
            setLiveTranslation(null);
            setLiveTranslationNotice(
              `已完成「${sourceLocale} → ${d.locale}」实时结构化翻译并写入当前草稿（支持 Ctrl+Z 撤销）。`,
            );
            refreshEditor();
            void runTask(() => currentSession.save());
          },
          onError: (err) => {
            if (controller.signal.aborted) return;
            stopLiveTransTypewriter(true);
            setPendingLiveTranslation(null);
            setLiveTranslation({
              sourceLocale,
              basis,
              status: "error",
              progressCurrent: 0,
              progressTotal: 1,
              errorMessage: err.message,
            });
          },
        },
        controller.signal,
      )
      .catch((err) => {
        if (controller.signal.aborted) return;
        stopLiveTransTypewriter(true);
        setPendingLiveTranslation(null);
        setLiveTranslation({
          sourceLocale,
          basis,
          status: "error",
          progressCurrent: 0,
          progressTotal: 1,
          errorMessage:
            err instanceof Error && err.message
              ? err.message
              : "实时翻译请求失败，请重试。",
        });
      });

    return () => {
      controller.abort();
      stopLiveTransTypewriter(true);
    };
  }, [
    canDocumentAi,
    d.documentId,
    d.locale,
    pendingLiveTranslation,
    scheduleLiveTransTick,
    stopLiveTransTypewriter,
  ]);
  const inlineLinks = useInlineDocumentLinks(
    s.service,
    projectId,
    s.snapshot.draft.value.locale,
    !disabled && !previewMode,
    () => ({
      documentId: s.snapshot.document.documentId,
      title: s.draft.title,
      locale: s.snapshot.draft.value.locale,
      spaceName: s.snapshot.spaceName,
      body: latestValueRef.current,
    }),
    previewHost,
  );
  const resolveReference = async (
    documentId: string,
    blockId: string | undefined,
    locale: string,
    signal: AbortSignal,
  ) => {
    const document = await readReferenceTarget(
      s.service,
      projectId,
      documentId,
      signal,
    );
    const variant = referenceVariant(document, locale);
    const translatedTitle = document.variants[0];
    const baseTitle =
      variant?.title ??
      (translatedTitle
        ? `${translatedTitle.title} (${translatedTitle.locale})`
        : documentId);
    const bodyHasBlock = (body: unknown) =>
      Boolean(blockId && extractBodyBlockIds(body).has(blockId));
    const excerptFrom = (body: unknown, source: ReferenceSectionSource) => {
      const block = blockId ? findBodyBlock(body, blockId) : null;
      return block
        ? { content: block.content, source, locale }
        : (null as null | {
            content: import("@docfabric/kdoc-renderer").KDocNode[];
            source: ReferenceSectionSource;
            locale: string;
          });
    };
    const documentPreviewFrom = (
      body: unknown,
      source: ReferenceSectionSource,
    ) => {
      const content = extractDocumentPreviewExcerpt(body);
      return content
        ? { content, source, locale }
        : (null as null | {
            content: import("@docfabric/kdoc-renderer").KDocNode[];
            source: ReferenceSectionSource;
            locale: string;
          });
    };
    const bindingIssue = "该块包含素材、片段或其他引用，不能作为段落摘录。";
    const isSelf =
      documentId === s.snapshot.document.documentId && locale === d.locale;
    if (isSelf) {
      const title = s.draft.title || baseTitle;
      if (!blockId) {
        const liveSummary = documentPreviewFrom(latestValueRef.current, "live");
        const approved = liveSummary
          ? null
          : await readApprovedReference(s.service, document, locale, signal);
        const excerpt =
          liveSummary ??
          (approved ? documentPreviewFrom(approved.body, "approved") : null);
        return {
          title,
          issue: undefined,
          excerpt,
          warning: undefined,
          revision: null as Revision | null,
          document,
          variant,
          inLiveSelf: true,
        };
      }
      const liveExcerpt = excerptFrom(latestValueRef.current, "live");
      if (liveExcerpt) {
        return {
          title,
          issue: undefined,
          excerpt: liveExcerpt,
          warning: undefined,
          revision: null as Revision | null,
          document,
          variant,
          inLiveSelf: true,
        };
      }
      const approved = await readApprovedReference(
        s.service,
        document,
        locale,
        signal,
      );
      const approvedExcerpt = approved
        ? excerptFrom(approved.body, "approved")
        : null;
      if (approvedExcerpt) {
        return {
          title,
          issue: undefined,
          excerpt: approvedExcerpt,
          warning: "当前草稿中不存在该块，预览显示已批准修订内容。",
          revision: approved,
          document,
          variant,
          inLiveSelf: false,
        };
      }
      if (
        bodyHasBlock(latestValueRef.current) ||
        (approved && bodyHasBlock(approved.body))
      ) {
        return {
          title,
          issue: bindingIssue,
          excerpt: null,
          warning: undefined,
          revision: null as Revision | null,
          document,
          variant,
          inLiveSelf: false,
        };
      }
      return {
        title,
        issue: "当前草稿中找不到目标块",
        excerpt: null,
        warning: undefined,
        revision: null as Revision | null,
        document,
        variant,
        inLiveSelf: false,
      };
    }
    if (!blockId) {
      const approved = await readApprovedReference(
        s.service,
        document,
        locale,
        signal,
      );
      const approvedSummary = approved
        ? documentPreviewFrom(approved.body, "approved")
        : null;
      if (approvedSummary) {
        return {
          title: baseTitle,
          issue: undefined,
          excerpt: approvedSummary,
          warning: undefined,
          // 整篇文档链接打开目标时进入文档编辑页，不锁定审核修订视图。
          revision: null as Revision | null,
          document,
          variant,
          inLiveSelf: false,
        };
      }
      const draft = await readReferenceDraft(
        s.service,
        document,
        locale,
        signal,
      );
      const draftSummary = draft
        ? documentPreviewFrom(draft.body, "draft")
        : null;
      return {
        title: baseTitle,
        issue: undefined,
        excerpt: draftSummary,
        warning:
          draftSummary && !approved
            ? "目标文档尚未批准；站点发布时该链接仅按已发布版本解析。"
            : undefined,
        revision: null as Revision | null,
        document,
        variant,
        inLiveSelf: false,
      };
    }
    const approved = await readApprovedReference(
      s.service,
      document,
      locale,
      signal,
    );
    const approvedExcerpt = approved
      ? excerptFrom(approved.body, "approved")
      : null;
    if (approvedExcerpt) {
      return {
        title: baseTitle,
        issue: undefined,
        excerpt: approvedExcerpt,
        warning: undefined,
        revision: approved,
        document,
        variant,
        inLiveSelf: false,
      };
    }
    if (approved && bodyHasBlock(approved.body)) {
      return {
        title: baseTitle,
        issue: bindingIssue,
        excerpt: null,
        warning: undefined,
        revision: null as Revision | null,
        document,
        variant,
        inLiveSelf: false,
      };
    }
    const draft = await readReferenceDraft(s.service, document, locale, signal);
    const draftExcerpt = draft ? excerptFrom(draft.body, "draft") : null;
    if (draftExcerpt) {
      return {
        title: `${baseTitle}（草稿块）`,
        issue: undefined,
        excerpt: draftExcerpt,
        warning: approved
          ? "该块只在最新草稿中；批准前站点发布时摘录不可用。"
          : "目标文档尚未批准；站点发布时该摘录不可用，批准后可发布。",
        revision: null as Revision | null,
        document,
        variant,
        inLiveSelf: false,
      };
    }
    if (draft && bodyHasBlock(draft.body)) {
      return {
        title: baseTitle,
        issue: bindingIssue,
        excerpt: null,
        warning: undefined,
        revision: null as Revision | null,
        document,
        variant,
        inLiveSelf: false,
      };
    }
    return {
      title: baseTitle,
      issue: !variant ? `${locale} 语言变体不可用` : "目标文档中找不到目标块",
      excerpt: null,
      warning: undefined,
      revision: null as Revision | null,
      document,
      variant,
      inLiveSelf: false,
    };
  };
  const openReference = async (
    documentId: string,
    blockId?: string,
    locale = d.locale,
  ) => {
    if (
      documentId === s.snapshot.document.documentId &&
      locale === d.locale &&
      blockId &&
      extractBodyBlockIds(latestValueRef.current).has(blockId) &&
      kdocRef.current?.scrollToBlock(blockId)
    ) {
      return;
    }
    openingReference.current?.abort();
    const { signal } = (openingReference.current = new AbortController());
    setNotice("");
    try {
      if (s.offline || !navigator.onLine)
        throw new Error("网络离线，当前草稿已保留。");
      if (s.dirty && s.blocked)
        throw new Error(s.error || "请先处理当前草稿的保存问题。");
      if (s.busy || s.pendingOperation || s.recoveryPending)
        throw new Error("请先完成当前草稿的操作。");
      let target = await resolveReference(documentId, blockId, locale, signal);
      if (signal.aborted) return;
      if (target.issue) throw new Error(target.issue);
      if (!target.variant) {
        setReferenceLocales({
          documentId,
          requestedLocale: locale,
          locales: target.document.variants.map((variant) => variant.locale),
        });
        return;
      }
      if (s.dirty) {
        await s.save();
        if (signal.aborted) return;
        if (s.dirty)
          throw new Error("草稿仍有未保存的修改，请保存后再打开目标。");
        target = await resolveReference(documentId, blockId, locale, signal);
      }
      if (signal.aborted) return;
      if (target.issue || !target.variant)
        throw new Error(target.issue ?? referenceUnavailable);
      if (
        s.dirty ||
        s.busy ||
        s.pendingOperation ||
        s.recoveryPending ||
        s.offline
      )
        throw new Error("当前草稿尚未同步，请保存后再打开目标。");
      const route = buildBlockLink({
        projectId,
        documentId,
        locale,
        blockId,
        demo: s.service.demo,
      });
      window.location.hash = target.revision
        ? `${route}&mode=review&revision=${target.revision.revision}&view=full`
        : route;
    } catch (error) {
      if (signal.aborted) return;
      setNotice(
        error instanceof EditorError &&
          [401, 403, 404].includes(error.status) &&
          !s.blocked
          ? referenceUnavailable
          : error instanceof Error
            ? error.message
            : "无法打开目标。",
      );
    } finally {
      if (!signal.aborted) refresh();
    }
  };
  const [refPanelTab, setRefPanelTab] = useState<"current" | "other">(
    "current",
  );
  const [expandedRefIds, setExpandedRefIds] = useState<Record<string, boolean>>(
    {},
  );
  const [externalLinksExpanded, setExternalLinksExpanded] = useState(false);
  const currentWorkingCopyContext = useMemo(
    () =>
      health?.contexts.find(
        (context) =>
          context.kind === "working_copy" && context.locale === d.locale,
      ) ?? null,
    [health, d.locale],
  );
  const otherHealthContexts = useMemo(
    () =>
      health?.contexts.filter(
        (context) =>
          !(context.kind === "working_copy" && context.locale === d.locale),
      ) ?? [],
    [health, d.locale],
  );
  const currentDraftPanel = useMemo(
    () =>
      buildCurrentDraftPanelData(
        documentReferences,
        currentWorkingCopyContext?.issues ?? [],
      ),
    [documentReferences, currentWorkingCopyContext],
  );
  const otherBrokenCount = useMemo(
    () =>
      otherHealthContexts.reduce(
        (sum, context) => sum + context.summary.broken,
        0,
      ),
    [otherHealthContexts],
  );
  const toggleRefIdDetails = (key: string) => {
    setExpandedRefIds((prev) => ({ ...prev, [key]: !prev[key] }));
  };
  const locateInCurrentDraft = (blockId: string) => {
    const ok = blockId ? kdocRef.current?.scrollToBlock(blockId) : false;
    if (ok) {
      if (properties.drawer) properties.close();
    } else {
      setNotice("当前草稿中未找到对应段落，可能已被修改或删除。");
    }
  };
  const locateInOtherContext = (
    context: DocumentHealth["contexts"][number],
    issue: DocumentHealth["contexts"][number]["issues"][number],
  ) => {
    const inlineType =
      issue.referenceType === "block_link" ||
      issue.referenceType === "document_reference"
        ? issue.referenceType
        : undefined;
    if (context.kind === "revision" && context.revision !== null) {
      if (context.locale === d.locale) {
        openReview({
          kind: "revision",
          revision: context.revision,
          view: "full",
        });
        setLocalHighlight(
          issue.blockId
            ? {
                blockId: issue.blockId,
                inline: inlineType
                  ? {
                      referenceType: inlineType,
                      targetId: issue.targetId,
                      anchor: issue.anchor ?? null,
                    }
                  : null,
              }
            : null,
        );
        if (properties.drawer) properties.close();
        return;
      }
      onSwitchLocale?.(context.locale, {
        blockId: issue.blockId || undefined,
        referenceType: inlineType,
        targetId: inlineType ? issue.targetId : undefined,
        anchor: inlineType ? issue.anchor : undefined,
        reviewMode: true,
        revision: context.revision,
        view: "full",
      });
      return;
    }
    onSwitchLocale?.(context.locale, {
      blockId: issue.blockId || undefined,
      referenceType: inlineType,
      targetId: inlineType ? issue.targetId : undefined,
      anchor: inlineType ? issue.anchor : undefined,
    });
  };
  const resolveEntryTitle = (entry: CurrentDraftPanelEntry): string => {
    if (entry.issue?.reason === "target_unavailable") {
      return "不可用或无权访问的目标";
    }
    if (entry.issue?.targetTitle?.trim()) {
      return entry.issue.targetTitle.trim();
    }
    if (entry.kind === "external_link") {
      return entry.targetId;
    }
    if (entry.kind === "block_link") {
      return entry.targetId ? `页内锚点 #${entry.targetId}` : "页内锚点";
    }
    if (entry.kind === "embed") {
      return entry.draftRef?.provider
        ? `${entry.draftRef.provider}: ${entry.draftRef.resourceId ?? entry.targetId}`
        : entry.targetId || "外部嵌入";
    }
    const lookupKey =
      entry.kind === "image" ||
      entry.kind === "attachment" ||
      entry.kind === "asset_reference"
        ? `asset:${entry.targetId}`
        : entry.kind === "snippetRef" || entry.kind === "snippet_reference"
          ? `snippet:${entry.targetId}`
          : entry.kind === "documentRef" ||
              entry.kind === "documentLink" ||
              entry.kind === "document_reference"
            ? `doc:${d.locale}:${entry.targetId}`
            : entry.kind === "apiRef" || entry.kind === "api_reference"
              ? `api:${entry.targetId}`
              : "";
    const resolved = lookupKey ? refTargetNames[lookupKey] : undefined;
    if (resolved) {
      return (entry.kind === "apiRef" || entry.kind === "api_reference") &&
        entry.operationId
        ? `${resolved} / ${entry.operationId}`
        : resolved;
    }
    const status = lookupKey ? refTargetStatus[lookupKey] : undefined;
    if (status === "loading") return "正在读取目标名称…";
    if (status === "unavailable") return "未找到或无权访问的目标";
    if (entry.draftRef?.linkText?.trim()) return entry.draftRef.linkText.trim();
    return "未命名目标";
  };
  const openTargetResource = (
    referenceType: string,
    targetId: string,
    anchor: string | null,
    targetLocale: string,
  ) => {
    if (!targetId) return;
    if (
      referenceType === "documentRef" ||
      referenceType === "documentLink" ||
      referenceType === "document_reference"
    ) {
      void openReference(targetId, anchor ?? undefined, targetLocale);
      return;
    }
    const targetHash = buildTargetResourceHash({
      projectId,
      referenceType,
      targetId,
      locale: targetLocale,
      demo: s.service.demo,
    });
    if (targetHash) {
      window.location.hash = targetHash;
    }
  };
  previewHost.current = {
    ...createPreviewHost({
      locale: d.locale,
      projectId,
      assetService,
      drawings: drawingHost.kdocDrawingService,
      editorService: s.service,
      snippetService,
      onOpenSnippet: (snippetId, targetLocale) => {
        openSnippetInNewTab({
          projectId,
          snippetId,
          locale: targetLocale,
          demo: s.service.demo,
        });
      },
      onDetachSnippetRef:
        !disabled && !previewMode
          ? (blockId, _snippetId, _revision, body) => {
              const res = kdocRef.current?.detachSnippetRef(blockId, body);
              if (res?.inserted) {
                setSnippetNotice(
                  "已将关联引用转为可编辑内容，可按 Cmd/Ctrl+Z 撤销。",
                );
                toast.success("已将关联引用转为可编辑内容");
              } else if (res?.error) {
                setSnippetNotice(res.error);
              }
            }
          : undefined,
    }),
    documentReferences: {
      refreshMs: referenceRefreshMs,
      resolve: (documentId, blockId, signal) =>
        resolveReference(documentId, blockId, d.locale, signal),
      open: openReference,
      replace(referenceId) {
        if (!disabled) setReferencePicker({ referenceId });
      },
      remove(referenceId) {
        if (!disabled) kdocRef.current?.changeDocumentRef(referenceId);
      },
    },
  };
  const copyBlockLink = (blockId: string) => {
    const link = new URL(
      buildBlockLink({
        projectId: s.snapshot.document.projectId,
        documentId: s.snapshot.document.documentId,
        locale: s.snapshot.draft.value.locale,
        blockId,
        demo: s.service.demo,
      }),
      window.location.href,
    ).toString();
    void copyTextToClipboard(link);
  };
  const handleAssetPicked = ({
    assetId,
    altText,
    assetVersion,
    mediaType,
    width,
    height,
  }: AssetPickerResult) => {
    const handle = kdocRef.current;
    const sizeHint = { mediaType, width, height };
    if (assetPickerMode === "insert") {
      handle?.insertImage(assetId, altText, assetVersion, sizeHint);
    } else if (assetPickerMode === "insert-attachment") {
      handle?.insertAttachment(assetId);
    } else if (
      assetPickerMode === "replace-attachment" &&
      selectedRef &&
      typeof selectedRef.id === "string"
    ) {
      handle?.replaceAsset(selectedRef.id, assetId);
    } else if (
      assetPickerMode === "replace" &&
      selectedRef &&
      typeof selectedRef.id === "string"
    ) {
      handle?.replaceAsset(
        selectedRef.id,
        assetId,
        altText,
        assetVersion,
        sizeHint,
      );
    }
    setAssetPickerMode(null);
  };
  /** 显式升级：只改本 WorkingCopy 内该 snippetRef 的修订号。 */
  const updateSnippetRefRevision = (blockId: unknown, revision: number) => {
    kdocRef.current?.updateSnippetRevision(blockId, revision);
  };
  /** 右侧引用面板原地解绑：按精确修订号读取源片段正文并单步展开为普通块。 */
  const handleDetachSnippetRefFromPanel = (
    blockId: string,
    snippetId: string,
    revision: number,
  ) => {
    if (disabled || previewMode || !blockId || !snippetId) return;
    setDetachingBlockId(blockId);
    void (async () => {
      try {
        const rev = await snippetService.getSnippetRevision(
          snippetId,
          d.locale,
          revision,
        );
        if (!rev || !Array.isArray(rev.body?.content)) {
          setSnippetNotice("无法读取该固定修订的正文，暂无法转为可编辑内容。");
          return;
        }
        const res = kdocRef.current?.detachSnippetRef(blockId, rev.body);
        if (res?.inserted) {
          setSnippetNotice(
            "已将关联引用转为可编辑内容，可按 Cmd/Ctrl+Z 撤销。",
          );
          toast.success("已将关联引用转为可编辑内容");
        } else if (res?.error) {
          setSnippetNotice(res.error);
        }
      } catch (err) {
        setSnippetNotice(
          err instanceof Error && err.message
            ? err.message
            : "读取源片段修订失败，无法转为可编辑内容。",
        );
      } finally {
        setDetachingBlockId((prev) => (prev === blockId ? null : prev));
      }
    })();
  };
  const requestAsset = (request: KdocAssetRequest) => {
    if (request.mode === "insert") {
      setAssetPickerMode(
        request.kind === "image" ? "insert" : "insert-attachment",
      );
      return;
    }
    setSelectedRef({
      type: request.kind,
      id: request.blockId ?? undefined,
      assetId: request.assetId,
      altText: request.altText,
    });
    setAssetPickerMode(
      request.kind === "image" ? "replace" : "replace-attachment",
    );
  };
  const historyOpen = async () => {
    setModal("history");
    setHistoryError("");
    try {
      setRevisions(await s.service.history(d.documentId, d.locale));
    } catch (e) {
      setHistoryError(e instanceof Error ? e.message : "历史读取失败");
    }
  };
  const compare = async () => {
    setModal("compare");
    setComparison("正在读取服务器草稿…");
    try {
      await s.readComparison();
      setComparison("");
    } catch (e) {
      setComparison(e instanceof Error ? e.message : "服务器版本读取失败");
    }
    refresh();
  };
  const discard = () => {
    if (s.savingDraft || s.busy || s.pendingOperation) return;
    setDiscardConfirmOpen(true);
  };
  const openReview = useCallback((nav: OpenReviewNavigation) => {
    setSelectedReviewKind(nav.kind);
    setSelectedReviewRev(nav.revision);
    setSelectedBaseRev(nav.baseRevision);
    setSelectedReviewView(nav.view ?? "diff");
    setViewMode("review");
  }, []);
  const confirmDiscard = () => {
    setDiscardConfirmOpen(false);
    setModal(null);
    s.discardLocalCache();
    onReload();
  };
  if (viewMode === "review") {
    return (
      <RevisionReview
        projectId={s.snapshot.document.projectId}
        documentId={s.snapshot.document.documentId}
        locale={s.snapshot.draft.value.locale}
        targetMode={selectedReviewKind}
        targetRevisionNumber={selectedReviewRev}
        baseRevisionNumber={selectedBaseRev}
        session={s}
        assetService={assetService}
        snippetService={snippetService}
        annotationService={annotationService}
        demo={s.service.demo}
        initialView={selectedReviewView}
        highlightBlockId={highlightBlockId}
        highlightInlineTarget={highlightInlineTarget}
        leftHeaderSlot={leftToolbarSlot}
        onBack={(info) => {
          setViewMode("editor");
          setSelectedReviewKind("revision");
          setSelectedReviewRev(undefined);
          setSelectedBaseRev(undefined);
          setSelectedReviewView("diff");
          setLocalHighlight(null);
          setAnnotationsAttempt((n) => n + 1);
          if (
            window.location.hash.includes("/review") ||
            window.location.hash.includes("mode=review")
          ) {
            window.location.hash = window.location.hash
              .replace(/\/review(?=[?#]|$)/, "")
              .replace(
                /[?&]mode=review(&revision=\d+)?(&baseRevision=\d+)?(&view=(full|diff))?/,
                "",
              );
          }
          if (info?.draftMutated) {
            latestValueRef.current = s.content();
            setResetGeneration((g) => g + 1);
          }
          refresh();
        }}
      />
    );
  }
  const hasOpenZenOverlay =
    modal !== null ||
    restoreTarget !== null ||
    assetPickerMode !== null ||
    referencePicker !== null ||
    deleteVariantTarget !== null ||
    purgeDeletedVariantTarget !== null ||
    discardConfirmOpen ||
    replaceServerConfirmOpen ||
    pendingLeaveHash !== null ||
    overlapSelection !== null;

  return (
    <div
      ref={workspaceRef}
      className="editor-workspace console-palette flex min-h-0 flex-1 flex-col"
      data-zen-mode={focus ? "true" : undefined}
    >
      {reviewIntentNotice && (
        <div
          role="status"
          data-testid="governance-review-blocked"
          className="border-b border-warning-border bg-warning-surface px-3 py-2 text-xs text-warning-surface-foreground"
        >
          {reviewIntentNotice}
        </div>
      )}
      <ContentEditorActionBar
        leftSlot={leftToolbarSlot}
        zenMode={focus}
        onZenModeChange={setFocus}
        editorWidthMode={editorWidthMode}
        onEditorWidthModeChange={setEditorWidthMode}
        editorVariant={editorVariant}
        onEditorVariantChange={setEditorVariant}
        previewMode={previewMode}
        onTogglePreview={togglePreview}
        hasOpenOverlay={hasOpenZenOverlay}
        undoDisabled={disabled || !kdocRef.current?.canUndo()}
        onUndo={() => kdocRef.current?.undo()}
        redoDisabled={disabled || !kdocRef.current?.canRedo()}
        onRedo={() => kdocRef.current?.redo()}
        zenSaveStatusTestId="zen-save-status"
        zenSaveStatusText={
          s.busy
            ? "处理中…"
            : s.savingDraft
              ? "正在保存…"
              : s.blocked
                ? "保存已暂停"
                : s.dirty
                  ? "有未保存修改"
                  : "✓ 已保存"
        }
        saveDisabled={disabled || s.blocked || s.offline || !s.dirty}
        onSave={() => void run(() => s.save())}
        submitReady={s.submitReady}
        submitDisabled={disabled || !s.submitReady || s.blocked || s.offline}
        submitTitle={
          !s.canSubmit
            ? "当前状态不可提交审核"
            : !s.submitReady && s.approvedRevision
              ? `当前内容与已批准修订 #${s.approvedRevision} 一致，修改后可再次提交审核`
              : "冻结当前草稿并提交审核"
        }
        onSubmit={() => setModal("submit")}
        reviewAction={
          s.isInReview
            ? {
                label: "审阅修订",
                onClick: () =>
                  openReview({
                    kind: "revision",
                    revision: s.reviewRevision ?? undefined,
                    view: "diff",
                  }),
              }
            : null
        }
        onOpenHistory={() => void historyOpen()}
        exportSlot={
          <DocumentExportMenu
            projectId={s.snapshot.document.projectId}
            documentId={d.documentId}
            documentTitle={s.draft.title || d.title}
            locale={d.locale}
            availableLocales={s.snapshot.document.variants.map((v) => v.locale)}
            source="working_copy"
            disabled={s.offline}
            demo={s.service.demo}
            testId="document-export-menu"
          />
        }
        annotationSlot={
          <Button
            ref={annotationTriggerRef}
            type="button"
            variant={annotationSidebarOpen ? "secondary" : "ghost"}
            size="xs"
            aria-expanded={annotationSidebarOpen}
            // Keep the accessible name aligned with the visible
            // "批注 {count}" content: axe NFKD-normalizes full-width
            // parentheses to ASCII and then strips the parenthetical, which
            // used to leave "批注" against visible text "批注1"
            // (label-content-name-mismatch).
            aria-label={
              openAnnotationCount > 0
                ? `批注 ${openAnnotationCount} 条未解决`
                : "批注"
            }
            title="文档批注"
            data-testid="editor-annotations-toggle"
            onClick={() => {
              if (annotationSidebarOpen) {
                setAnnotationSidebarOpen(false);
              } else {
                openAnnotationSidebar();
              }
            }}
          >
            <ConsoleIcon name="comment" size={14} />
            <span>批注</span>
            {openAnnotationCount > 0 && (
              <Badge
                variant="warning"
                data-testid="editor-annotations-badge"
                className="ml-0.5 px-1 py-0 text-[10px]"
              >
                {openAnnotationCount}
              </Badge>
            )}
          </Button>
        }
        moreTriggerRef={moreMenuTriggerRef}
        moreTestId="editor-more-menu"
        moreAriaLabel="更多文档操作"
        moreMenuItems={
          <>
            {canDocumentAi && (
              <DropdownMenuItem
                disabled={s.offline}
                data-testid="editor-more-generate-faq-item"
                onSelect={() => {
                  setFaqModalOrigin("more_menu");
                  setModal("generate_faq");
                }}
              >
                <ConsoleIcon name="quiz" size={14} />
                AI 生成 FAQ 草稿
              </DropdownMenuItem>
            )}
            {canImportFromEditorActions(s.snapshot.actions) &&
              !s.snapshot.frozen &&
              !previewMode && (
                <DropdownMenuItem
                  disabled={s.offline}
                  data-testid="editor-import-overwrite-item"
                  onSelect={() => setModal("import_overwrite")}
                >
                  <ConsoleIcon name="file_upload" size={14} />
                  导入覆盖草稿
                </DropdownMenuItem>
              )}
            <DropdownMenuItem
              disabled={s.offline}
              onSelect={() => setModal("duplicate")}
            >
              <ConsoleIcon name="content_copy" size={14} />
              复制文档
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={saveTemplateDisabled}
              data-testid="editor-more-save-template-item"
              title={saveTemplateTitle}
              onSelect={() => setModal("save_template")}
            >
              <ConsoleIcon name="auto_stories" size={14} />
              另存为模板
            </DropdownMenuItem>
            {onOpenMoveModal && s.writable && (
              <DropdownMenuItem
                disabled={previewMode}
                onSelect={onOpenMoveModal}
              >
                <ConsoleIcon name="drive_file_move" size={14} />
                移动位置
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                const hash = buildSpaceDocHash({
                  projectId: s.snapshot.document.projectId,
                  spaceId: s.snapshot.document.spaceId,
                  documentId: s.snapshot.document.documentId,
                  locale: d.locale,
                  demo: s.service.demo ? "editor" : false,
                });
                const url = `${window.location.origin}${window.location.pathname}#${hash}`;
                void copyTextToClipboard(url);
                setNotice("已复制文档链接");
              }}
            >
              <ConsoleIcon name="link" size={14} />
              复制文档链接
            </DropdownMenuItem>
            {!previewMode && (
              <DropdownMenuItem
                disabled={disabled || s.blocked || s.offline}
                onSelect={() => setModal("archive")}
              >
                <ConsoleIcon name="archive" size={14} />
                归档当前语言
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              disabled={!s.writable || s.offline || previewMode}
              data-testid="editor-delete-document-item"
              onSelect={() => setModal("delete_document")}
            >
              <ConsoleIcon name="delete" size={14} />
              删除文档
            </DropdownMenuItem>
          </>
        }
        propertiesPanel={properties}
      />
      <ReviewerAssignmentBar session={s} disabled={disabled} />
      {previewMode && (
        <ContentEditorPreviewBanner
          description="只读预览 · 当前草稿内容（最新工作副本），非发布快照；发布预览由站点构建提供"
          onExitPreview={exitPreview}
        />
      )}
      {!previewMode && s.cacheWarning && (
        <Alert
          variant="warning"
          role="alert"
          className="rounded-none border-x-0 border-t-0"
        >
          <ConsoleIcon name="warning" size={16} />
          <AlertDescription>{s.cacheWarning}</AlertDescription>
        </Alert>
      )}
      {s.offline && (
        <Alert
          variant="warning"
          role="status"
          className="rounded-none border-x-0 border-t-0"
        >
          <ConsoleIcon name="warning" size={16} />
          <AlertDescription>
            离线 · 自动保存暂停，联网后需核对服务器草稿
          </AlertDescription>
        </Alert>
      )}
      {!previewMode && s.recoveryPending && (
        <Alert
          role="alert"
          className="rounded-none border-x-0 border-t-0 bg-accent/40 text-foreground"
        >
          <ConsoleIcon name="restore" size={16} />
          <AlertDescription className="w-full space-y-2">
            <p className="font-medium">
              发现本地未保存草稿。请明确选择恢复或丢弃；未自动覆盖服务器内容。
            </p>
            <div className="space-y-1.5">
              {s.recoveries.map((r) => (
                <div
                  key={r.writer}
                  className="flex flex-wrap items-center gap-2 text-xs"
                >
                  <span>
                    {new Date(r.savedAt).toLocaleString()} · 第 {r.generation}{" "}
                    代 · {r.draft.title}
                  </span>
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={!s.writable}
                    onClick={() => {
                      s.restore(r);
                      latestValueRef.current = s.content();
                      setResetGeneration((value) => value + 1);
                      refresh();
                      void compare();
                    }}
                  >
                    恢复并比较
                  </Button>
                </div>
              ))}
            </div>
            <Button
              variant="outline"
              size="xs"
              className="text-destructive-surface-foreground border-destructive-border hover:bg-destructive-surface"
              onClick={discard}
            >
              丢弃缓存并重新加载
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {(s.error || notice || s.blocked) && (
        <Alert
          variant="destructive"
          role="alert"
          className="rounded-none border-x-0 border-t-0"
        >
          <ConsoleIcon name="error" size={16} />
          <AlertDescription className="w-full flex flex-wrap items-center gap-2">
            <span>{s.error || notice || "保存已暂停，请比较服务器草稿"}</span>
            <Button
              variant="outline"
              size="xs"
              disabled={s.savingDraft || s.busy || s.pendingOperation}
              onClick={() => void compare()}
            >
              比较服务器草稿
            </Button>
            {s.pendingArchive ? (
              <Button
                variant="outline"
                size="xs"
                disabled={s.conflict || s.offline || s.recoveryPending}
                onClick={() => {
                  setNotice("");
                  void run(() => s.retryArchive());
                }}
              >
                重试同一归档
              </Button>
            ) : s.pendingSubmission ? (
              <Button
                variant="outline"
                size="xs"
                disabled={s.conflict || s.offline || s.recoveryPending}
                onClick={() => {
                  setNotice("");
                  void run(() => s.retrySubmit());
                }}
              >
                重试同一提审
              </Button>
            ) : (
              <Button
                variant="outline"
                size="xs"
                disabled={s.conflict || s.offline || s.recoveryPending}
                onClick={() => {
                  setNotice("");
                  void run(() => s.retrySave());
                }}
              >
                用原基准重试保存
              </Button>
            )}
            <Button
              variant="outline"
              size="xs"
              className="text-destructive-surface-foreground border-destructive-border hover:bg-destructive-surface"
              disabled={s.savingDraft || s.busy || s.pendingOperation}
              onClick={discard}
            >
              放弃本地并重新加载
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {!s.writable && (
        <Alert
          role="status"
          className="rounded-none border-x-0 border-t-0 bg-muted text-muted-foreground"
        >
          <ConsoleIcon name="lock" size={16} />
          <AlertDescription>
            {s.snapshot.frozen
              ? "已归档 · 文档、空间或项目已冻结，只读查看"
              : "只读 · 当前没有编辑权限"}
          </AlertDescription>
        </Alert>
      )}
      {aiAuthoringEnabled &&
        s.writable &&
        !s.snapshot.frozen &&
        !previewMode &&
        translationJob &&
        (translationJob.status === "queued" ||
          translationJob.status === "running") && (
          <Alert
            role="status"
            data-testid="variant-translation-running-banner"
            className="rounded-none border-x-0 border-t-0 bg-info-surface text-info-surface-foreground"
          >
            <ConsoleIcon name="refresh" size={16} className="animate-spin" />
            <AlertDescription className="flex flex-wrap items-center gap-2 text-xs">
              <span>
                {typeof translationJob.inputPayload?.sourceLocale === "string"
                  ? `正在从「${translationJob.inputPayload.sourceLocale}」AI 译入「${d.locale}」（进度 ${translationJob.progressCurrent}/${translationJob.progressTotal || 1}），点击可查看实时进度或取消。`
                  : `正在从其他语言 AI 译入「${d.locale}」（进度 ${translationJob.progressCurrent}/${translationJob.progressTotal || 1}），点击可查看实时进度或取消。`}
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setModal("translate_variant")}
                data-testid="open-translation-progress-btn"
              >
                查看进度 / 取消
              </Button>
            </AlertDescription>
          </Alert>
        )}
      {aiAuthoringEnabled &&
        s.writable &&
        !s.snapshot.frozen &&
        !previewMode &&
        translationJob &&
        translationJob.status === "failed" &&
        dismissedFailedJobId !== translationJob.jobId && (
          <Alert
            variant="destructive"
            role="alert"
            data-testid="variant-translation-failed-banner"
            className="rounded-none border-x-0 border-t-0"
          >
            <ConsoleIcon name="warning" size={16} />
            <AlertDescription className="flex flex-wrap items-center gap-2 text-xs">
              <span>
                AI 翻译任务失败（
                {translationJob.errorMessage ?? "后台任务未完成"}
                ）。当前「{d.locale}」草稿未被修改。
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setModal("translate_variant")}
                data-testid="retry-failed-translation-btn"
              >
                查看原因并重试
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setDismissedFailedJobId(translationJob.jobId)}
                data-testid="dismiss-failed-translation-btn"
              >
                忽略
              </Button>
            </AlertDescription>
          </Alert>
        )}
      {aiAuthoringEnabled &&
        s.writable &&
        !s.snapshot.frozen &&
        !previewMode &&
        translationJob &&
        translationJob.status === "succeeded" &&
        !translationJob.appliedAt &&
        isAiVariantTranslationPreview(translationJob.resultPayload) && (
          <Alert
            role="status"
            data-testid="variant-translation-ready-banner"
            className="rounded-none border-x-0 border-t-0 bg-success-surface text-success-surface-foreground"
          >
            <ConsoleIcon name="snippet" size={16} />
            <AlertDescription className="flex flex-wrap items-center gap-2 text-xs">
              <span>
                AI 结构化翻译已完成（{translationJob.resultPayload.sourceLocale}{" "}
                → {d.locale}），不会自动覆盖草稿或提审。请预览差异后确认应用。
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setModal("translate_variant")}
                data-testid="review-staged-translation-btn"
              >
                预览差异并确认应用
              </Button>
            </AlertDescription>
          </Alert>
        )}
      {liveTranslation?.status === "streaming" && (
        <Alert
          role="status"
          data-testid="live-variant-translation-banner"
          className="rounded-none border-x-0 border-t-0 bg-info-surface text-info-surface-foreground"
        >
          <ConsoleIcon name="refresh" size={16} className="animate-spin" />
          <AlertDescription className="flex flex-wrap items-center gap-2 text-xs">
            <span>
              正在从「{liveTranslation.sourceLocale}」实时翻译至「{d.locale}
              」（进度 {liveTranslation.progressCurrent}/
              {liveTranslation.progressTotal || 1}），译文正实时输出到当前草稿…
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={stopLiveTranslation}
              data-testid="stop-live-translation-btn"
            >
              停止翻译
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {liveTranslation?.status === "error" && (
        <Alert
          variant="destructive"
          role="alert"
          data-testid="live-variant-translation-error-banner"
          className="rounded-none border-x-0 border-t-0"
        >
          <ConsoleIcon name="warning" size={16} />
          <AlertDescription className="flex flex-wrap items-center gap-2 text-xs">
            <span>
              实时翻译失败（
              {liveTranslation.errorMessage ?? "模型服务暂不可用"}）。
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() =>
                retryLiveTranslation(
                  liveTranslation.sourceLocale,
                  liveTranslation.basis,
                )
              }
              data-testid="retry-live-translation-btn"
            >
              重试实时翻译
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => setLiveTranslation(null)}
            >
              关闭
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {liveTranslationNotice && (
        <Alert
          role="status"
          data-testid="live-variant-translation-done-banner"
          className="rounded-none border-x-0 border-t-0 bg-success-surface text-success-surface-foreground"
        >
          <ConsoleIcon name="snippet" size={16} />
          <AlertDescription className="flex flex-wrap items-center gap-2 text-xs">
            <span>{liveTranslationNotice}</span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => setLiveTranslationNotice("")}
            >
              关闭
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {snippetNotice && (
        <Alert
          role="status"
          data-testid="snippet-action-notice"
          className="rounded-none border-x-0 border-t-0 bg-accent/40 text-foreground"
        >
          <ConsoleIcon name="info" size={16} />
          <AlertDescription className="flex w-full items-start justify-between gap-3 text-xs">
            <span>{snippetNotice}</span>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="关闭提示"
              onClick={() => setSnippetNotice("")}
            >
              <ConsoleIcon name="close" size={15} />
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <div className="editor-columns flex-1 flex min-h-0 overflow-hidden">
        <section
          className="editor-canvas flex-1 min-w-0 overflow-y-auto"
          aria-label="文档编辑区域"
        >
          <div
            data-width={editorWidthMode}
            className={`editor-page mx-auto ${getEditorPageWidthClass(editorWidthMode)} py-8`}
          >
            {(() => {
              const editorialState = s.snapshot.editorial.value.editorialState;
              const editorialTone =
                editorialState === "approved"
                  ? "success"
                  : editorialState === "in_review"
                    ? "info"
                    : editorialState === "draft"
                      ? "warning"
                      : "neutral";
              return (
                <ContentEditorHeader
                  barTestId="editor-locale-bar"
                  localeSlot={
                    <EditorLocaleMenu
                      s={s}
                      d={d}
                      orderedVariants={orderedVariants}
                      editorialState={s.snapshot.editorial.value.editorialState}
                      previewMode={previewMode}
                      onSwitchLocale={onSwitchLocale}
                      setDeleteVariantTarget={setDeleteVariantTarget}
                      setModal={setModal}
                    />
                  }
                  rightSlot={renderDocumentAiMenu("bar")}
                  editorialBadge={{
                    label: stateNames[editorialState],
                    tone: editorialTone,
                  }}
                  syncBadge={
                    editorialState === "approved" && s.approvedRevision !== null
                      ? s.hasUnapprovedChanges
                        ? {
                            label: "有未提审修改",
                            tone: "warning",
                            title: `当前线上/站点仍使用已批准修订 #${s.approvedRevision}，需重新提审并批准后生效`,
                            testId: "unapproved-changes-badge",
                          }
                        : {
                            label: "已同步",
                            tone: "neutral",
                            variant: "outline",
                            testId: "approved-synced-badge",
                          }
                      : null
                  }
                  previewMode={previewMode}
                  saveStatusTestId="save-status"
                  saveStatusText={
                    s.busy
                      ? "处理中…"
                      : s.savingDraft
                        ? "正在保存…"
                        : s.blocked
                          ? "保存已暂停"
                          : s.dirty
                            ? "未保存"
                            : "已保存"
                  }
                  revisionBaselineTitle={
                    !previewMode && s.approvedRevision && s.hasUnapprovedChanges
                      ? `当前线上/站点使用修订 #${s.approvedRevision}，需重新提审批准后生效`
                      : undefined
                  }
                  revisionBaselineText={
                    previewMode
                      ? "预览为当前草稿内容"
                      : s.approvedRevision
                        ? s.hasUnapprovedChanges
                          ? `线上修订 #${s.approvedRevision}`
                          : `最新批准修订 #${s.approvedRevision}`
                        : "暂无已批准修订"
                  }
                  compareDraftAction={
                    s.approvedRevision !== null && s.hasUnapprovedChanges
                      ? {
                          label: "对比差异",
                          onClick: () =>
                            openReview({
                              kind: "draft",
                              baseRevision: s.approvedRevision ?? undefined,
                              view: "diff",
                            }),
                        }
                      : null
                  }
                  pendingReviewAction={
                    s.isInReview
                      ? {
                          label: `待审修订 #${s.reviewRevision} (审阅差异)`,
                          onClick: () =>
                            openReview({
                              kind: "revision",
                              revision: s.reviewRevision ?? undefined,
                              view: "diff",
                            }),
                        }
                      : null
                  }
                >
                  <Input
                    ref={titleRef}
                    aria-label="文档标题"
                    className={`editor-title h-auto w-full border-0 bg-transparent px-0 text-3xl font-bold tracking-tight text-foreground shadow-none outline-none${previewMode ? " disabled:opacity-100 disabled:cursor-default" : ""}`}
                    value={
                      liveTranslation?.status === "streaming" &&
                      liveTranslation.liveTitle !== undefined
                        ? liveTranslation.liveTitle
                        : s.draft.title
                    }
                    disabled={
                      disabled || liveTranslation?.status === "streaming"
                    }
                    onChange={(e) => {
                      try {
                        s.change(e.target.value, latestValueRef.current);
                      } catch {
                        /* report inline */
                      }
                      refresh();
                    }}
                  />
                  {!embeddedInWorkspace && (
                    <p
                      className="mt-3 text-xs text-muted-foreground"
                      data-testid="editor-header-breadcrumb"
                    >
                      {s.snapshot.spaceName} /{" "}
                      {s.snapshot.document.ancestorPath?.length
                        ? s.snapshot.document.ancestorPath
                            .map((ancestor) => ancestor.title)
                            .join(" / ")
                        : "空间根目录"}
                    </p>
                  )}
                </ContentEditorHeader>
              );
            })()}
            <KdocEditor
              {...inlineLinks.editorProps}
              ref={kdocRef}
              value={s.content()}
              onChange={(value) => {
                latestValueRef.current = value;
                const prevDirty = s.dirty;
                const prevBlocked = s.blocked;
                const prevError = s.error;
                let threw = false;
                try {
                  s.change(s.draft.title, value);
                } catch {
                  threw = true;
                  /* report inline */
                }
                if (
                  threw ||
                  prevDirty !== s.dirty ||
                  prevBlocked !== s.blocked ||
                  prevError !== s.error
                ) {
                  refresh();
                } else {
                  refreshSoon();
                }
              }}
              editable={!disabled}
              mode={previewMode ? "preview" : "edit"}
              variant={editorVariant}
              preset="classic-full"
              imageSourceMode="asset-only"
              chrome={documentEditorChrome}
              resetKey={resetGeneration}
              imageDisplay={imageDisplay}
              attachmentDisplay={attachmentDisplay}
              attachmentActions={attachmentActionsRef}
              previewHost={previewHost}
              insertKinds={documentInsertKinds}
              snippetApproved={snippetApproved}
              aiAssistant={kdocAiAssistant}
              ariaLabel="文档正文"
              locale={s.snapshot.draft.value.locale}
              uploadImage={(file) =>
                uploadEditorImage(
                  assetService,
                  s.snapshot.document.projectId,
                  file,
                )
              }
              importExternalImage={(input) =>
                importEditorExternalImage(
                  assetService,
                  s.snapshot.document.projectId,
                  input,
                )
              }
              onRequestAsset={requestAsset}
              onRequestDocumentRef={() => setReferencePicker({})}
              onRequestSnippetRef={() => {
                if (!disabled && !previewMode) setSnippetPickerOpen(true);
              }}
              onCopyBlockLink={copyBlockLink}
              onDownloadAttachment={downloadAttachment}
              highlightBlockId={highlightBlockId}
              highlightInlineTarget={highlightInlineTarget}
              annotations={editorAnnotationsInput}
              draftAnnotationAnchor={draftAnnotationRequest?.anchor ?? null}
              activeAnnotationThreadId={activeAnnotationThreadId}
              focusedResolvedAnnotationThreadId={
                focusedResolvedAnnotationThreadId
              }
              onRequestCreateAnnotation={
                isAnnotationReadOnly ? undefined : handleRequestCreateAnnotation
              }
              onSelectAnnotationThreads={handleSelectAnnotationThreads}
              onAnnotationAnchorsResolved={setResolvedAnchors}
              onAnnotationsTextDeleted={
                isAnnotationReadOnly ? undefined : handleAnnotationsTextDeleted
              }
              onDraftAnnotationTextDeleted={handleDraftAnnotationTextDeleted}
              emptyHint="从这里开始。输入内容，或输入 “/” 插入内容…"
            />
          </div>
        </section>
        <EditorProperties panel={properties} title="文档属性">
          <DocumentPropertiesPanel
            s={s}
            d={d}
            projectId={projectId}
            previewMode={previewMode}
            orderedVariants={orderedVariants}
            variantTrash={{
              deletedVariantsExpanded,
              setDeletedVariantsExpanded,
              restoreVariantBusyLocale,
              setRestoreVariantBusyLocale,
              deleteVariantTarget,
              setDeleteVariantTarget,
              purgeDeletedVariantTarget,
              setPurgeDeletedVariantTarget,
              purgeVariantBusy,
              setPurgeVariantBusy,
              purgeVariantError,
              setPurgeVariantError,
            }}
            members={membersController}
            governance={governanceController}
            references={{
              health,
              healthState,
              healthRefreshing,
              setHealthAttempt,
              refPanelTab,
              setRefPanelTab,
              currentDraftPanel,
              otherHealthContexts,
              otherBrokenCount,
              expandedRefIds,
              externalLinksExpanded,
              setExternalLinksExpanded,
              refTargetNames,
              snippetApproved,
              detachingBlockId,
              toggleRefIdDetails,
              locateInCurrentDraft,
              locateInOtherContext,
              resolveEntryTitle,
              openTargetResource,
              updateSnippetRefRevision,
              handleDetachSnippetRefFromPanel,
            }}
            historyOpen={historyOpen}
            refresh={refresh}
            renderDocumentAiMenu={renderDocumentAiMenu}
            trashService={trashService}
            setModal={setModal}
            setNotice={setNotice}
            setAssetPickerMode={setAssetPickerMode}
            setSelectedRef={setSelectedRef}
            onOpenReview={openReview}
            onSwitchLocale={onSwitchLocale}
            onOpenMoveModal={onOpenMoveModal}
          />
        </EditorProperties>
        <DocumentAnnotationSidebar
          open={!focus && annotationSidebarOpen}
          onClose={() => setAnnotationSidebarOpen(false)}
          triggerRef={annotationTriggerRef}
          containerRef={workspaceRef}
          threads={annotationThreads}
          resolvedAnchors={resolvedAnchors}
          loading={annotationsLoading}
          loadError={annotationsError}
          onRetryLoad={() => setAnnotationsAttempt((n) => n + 1)}
          filter={annotationFilter}
          onFilterChange={setAnnotationFilter}
          activeThreadId={activeAnnotationThreadId}
          deepLinkFocus={sidebarDeepLinkFocus}
          onSelectThread={(thread) =>
            focusAnnotationThread(thread.threadId, thread.status)
          }
          draftRequest={draftAnnotationRequest}
          onFocusDraft={handleFocusDraftAnnotation}
          onCancelDraft={() => setDraftAnnotationRequest(null)}
          editorDirty={s.dirty}
          archived={s.snapshot.frozen}
          offline={s.offline}
          fetchMentionCandidates={fetchAnnotationMentionCandidates}
          onCreateThread={handleCreateAnnotationThread}
          onCreateComment={handleCreateAnnotationComment}
          onUpdateComment={handleUpdateAnnotationComment}
          onDeleteComment={handleDeleteAnnotationComment}
          onResolveThread={handleResolveAnnotationThread}
          onReopenThread={handleReopenAnnotationThread}
          onDeleteThread={handleDeleteAnnotationThread}
        />
      </div>
      <EditorOverlays
        s={s}
        d={d}
        projectId={projectId}
        previewMode={previewMode}
        disabled={disabled}
        reviewIntent={reviewIntent}
        writableSpaces={writableSpaces}
        projectRole={projectRole}
        projectArchived={projectArchived}
        modal={modal}
        setModal={setModal}
        annotations={{
          overlapSelection,
          setOverlapSelection,
          threads: annotationThreads,
          focusThread: focusAnnotationThread,
        }}
        history={{
          revisions,
          historyError,
          historyOpen,
          restoreTarget,
          setRestoreTarget,
          restoreBusy,
          setRestoreBusy,
          restoreError,
          setRestoreError,
        }}
        conflict={{
          comparison,
          discard,
          confirmDiscard,
          discardConfirmOpen,
          setDiscardConfirmOpen,
          replaceServerConfirmOpen,
          setReplaceServerConfirmOpen,
          pendingLeaveHash,
          setPendingLeaveHash,
        }}
        variantTrash={{
          deletedVariantsExpanded,
          setDeletedVariantsExpanded,
          restoreVariantBusyLocale,
          setRestoreVariantBusyLocale,
          deleteVariantTarget,
          setDeleteVariantTarget,
          purgeDeletedVariantTarget,
          setPurgeDeletedVariantTarget,
          purgeVariantBusy,
          setPurgeVariantBusy,
          purgeVariantError,
          setPurgeVariantError,
        }}
        ai={{
          aiAuthoringEnabled,
          canDocumentAi,
          projectAiSettings,
          orgAiSettings,
          documentAiAction,
          translationJob,
          setTranslationJob,
          dismissedFailedJobId,
          setDismissedFailedJobId,
          faqModalOrigin,
        }}
        pickers={{
          snippetPickerOpen,
          setSnippetPickerOpen,
          setSnippetNotice,
          referencePicker,
          setReferencePicker,
          referenceLocales,
          setReferenceLocales,
          assetPickerMode,
          setAssetPickerMode,
          selectedRef,
          setSelectedRef,
          snippetApproved,
          handleAssetPicked,
          openReference,
        }}
        services={{
          trashService,
          snippetService,
          spaceService,
          faqService,
          documentService,
          assetService,
          aiService,
          aiCrossEntityService,
        }}
        editorRefs={{
          inlineLinks,
          drawingHost,
          kdocRef,
          latestValueRef,
          allowLeaveRef,
          aiMenuTriggerRef,
          moreMenuTriggerRef,
          previewHost,
          setResetGeneration,
        }}
        onOpenReview={openReview}
        navigation={{
          onForceSwitchLocale,
          onSwitchLocale,
          onDocumentDeleted,
          onDuplicated,
          onReload,
        }}
        refresh={refresh}
        run={run}
      />
    </div>
  );
}
