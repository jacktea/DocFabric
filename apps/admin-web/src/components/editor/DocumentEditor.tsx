import {
  contentSlugHint,
  isContentSlug,
  maxContentSlugLength,
} from "../../services/contentSlug.ts";
import { EditorProperties, useEditorProperties } from "./EditorProperties.tsx";
import {
  ContentEditorActionBar,
  ContentEditorPreviewBanner,
} from "./ContentEditorActionBar.tsx";
import { ContentEditorHeader } from "./ContentEditorHeader.tsx";
import { RevisionHistoryModal } from "./RevisionHistoryModal.tsx";
import { RestoreRevisionDialog } from "./RestoreRevisionDialog.tsx";
import { formatRestoreRevisionError } from "../../editor/restoreRevision.ts";
import { startAdaptivePoll } from "../../utils/adaptivePoll.ts";
import { DocumentExportMenu } from "../transfer/DocumentExportMenu.tsx";
import { ImportOverwriteModal } from "../transfer/ImportOverwriteModal.tsx";
import { canImportFromEditorActions } from "../transfer/importWizardModel.ts";
import { createTransferService } from "../../services/transferService.ts";
import { syncMermaidCacheForKdocBody } from "../../services/mermaidExportCache.ts";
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
  DialogBody,
  DialogFooter,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  toast,
} from "@docfabric/ui";
import { DatePicker } from "@docfabric/ui/components/date-picker";
import { Button } from "@docfabric/ui/components/button";
import { Input } from "@docfabric/ui/components/input";
import {
  RadioGroup,
  RadioGroupItem,
} from "@docfabric/ui/components/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui/components/select";
import {
  ConfirmAction,
  CopyableId,
  copyTextToClipboard,
  ModalDialog,
  StatusBadge,
} from "../patterns/index.ts";
import { buildDisambiguatedLabels } from "../patterns/patternHelpers.ts";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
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
  createAnnotationService,
  emitAnnotationInboxChanged,
  type AnnotationDeepLinkDetail,
  type AnnotationService,
  type DocumentAnnotationAnchor,
  type DocumentAnnotationAnchorContext,
  type DocumentAnnotationThread,
  type DocumentAnnotationThreadStatusFilter,
} from "../../services/annotationService.ts";
import {
  AnnotationOverlapPicker,
  DocumentAnnotationSidebar,
  parseAnnotationThreadIdFromHash,
  type AnnotationDraftRequest,
} from "../annotations/index.ts";
import { EditorIcon, type EditorIconName } from "@docfabric/kdoc-editor/react";
import { EditorSession } from "../../editor/editorSession.ts";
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
  healthContextLabel,
  healthReasonLabel,
  healthReferenceLabel,
  safeExternalHref,
  type CurrentDraftPanelEntry,
} from "../../editor/documentReferencesPanel.ts";

import {
  HttpEditorService,
  EditorError,
  MissingLocaleVariantError,
  type DocumentHealth,
  type EditorService,
  type ReferenceDocument,
  type Revision,
  type SaveDraft,
} from "../../services/editorService.ts";
import {
  DefaultSpaceService,
  HttpSpaceService,
  type SpaceService,
} from "../../services/spaceService.ts";
import type { SpaceItem } from "../../types.ts";
import { buildSpaceDocHash } from "../../utils/projectRoutes.ts";
import { AddLocaleVariantModal } from "./AddLocaleVariantModal.tsx";
import { DuplicateDocumentModal } from "./DuplicateDocumentModal.tsx";
import { FixtureEditorService } from "../../fixtures/editorFixture.ts";
import { DraftComparison } from "./DraftComparison.tsx";
import {
  aiService as defaultAiService,
  FixtureAiService,
  isAiVariantTranslationPreview,
  type AiJob,
  type AiService,
  type AiVariantTranslationBasis,
  type OrganizationAiSettings,
  type ProjectAiSettings,
} from "../../services/aiService.ts";
import {
  createAiCrossEntityService,
  type AiCrossEntityService,
} from "../../services/aiCrossEntityService.ts";
import {
  defaultDocumentService,
  HttpDocumentService,
  type DocumentService,
} from "../../services/documentService.ts";
import {
  FixtureFaqService,
  HttpFaqService,
  type FaqService,
} from "../../services/faqService.ts";
import { GenerateFaqDraftsModal } from "../ai/GenerateFaqDraftsModal.tsx";
import { buildKdocAiAssistant } from "./createKdocAiAssistant.ts";
import { DocumentAiModal, DOCUMENT_AI_ACTIONS } from "./DocumentAiModal.tsx";
import {
  consumePendingLiveTranslation,
  type PendingLiveVariantTranslation,
} from "./pendingVariantTranslation.ts";
import { VariantTranslationModal } from "./VariantTranslationModal.tsx";
import { useInlineDocumentLinks } from "./useInlineDocumentLinks.tsx";
import { DocumentReferencePicker } from "./DocumentReferencePicker.tsx";
import { RevisionReview } from "./RevisionReview.tsx";
import { reviewViewFromHash, type ReviewViewMode } from "./revisionFullText.ts";
import {
  AssetPickerModal,
  type AssetPickerResult,
} from "../assets/AssetPickerModal.tsx";
import {
  FixtureAssetService,
  HttpAssetService,
  type AssetService,
} from "../../services/assetService.ts";
import {
  FixtureSnippetService,
  HttpSnippetService,
  type SnippetService,
} from "../../services/snippetService.ts";
import { SnippetPickerModal } from "../snippets/SnippetPickerModal.tsx";
import {
  FixtureApiDefinitionService,
  HttpApiDefinitionService,
  type ApiDefinitionService,
} from "../../services/apiDefinitionService.ts";
import {
  FixtureTeamService,
  HttpTeamService,
  type CoreProjectMember,
  type TeamService,
} from "../../services/teamService.ts";
import {
  DraftRecoveryStore,
  recoveryScope,
} from "../../editor/draftRecovery.ts";
import {
  createConcurrencyQueue,
  REFERENCE_LOOKUP_RETRY_MS,
} from "../../editor/referenceLookups.ts";
import { exitPreviewHash, parsePreviewMode } from "../../editor/previewMode.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import {
  FixtureTrashService,
  HttpTrashService,
  type ChildrenDeletionStrategy,
  type DeleteDocumentResult,
  type DeletedDocumentVariantSummary,
  type TrashService,
} from "../../services/trashService.ts";
import { DeleteDocumentModal } from "../trash/DeleteDocumentModal.tsx";
import { DeleteVariantModal } from "../trash/DeleteVariantModal.tsx";
import { PurgeConfirmDialog } from "../trash/TrashConfirmDialogs.tsx";
import {
  formatTrashDateTime,
  pickFallbackLocaleAfterDelete,
} from "../trash/trashFormatters.ts";
import "@docfabric/kdoc-editor/styles.css";

const stateNames = {
  draft: "草稿",
  in_review: "审核中",
  approved: "已批准",
  archived: "已归档",
};
const documentInsertKinds = [
  ...insertKinds,
  ["documentRef", "文档引用"],
] as const;
/** Stable identity: inline `{{ toc: true }}` churned KdocEditor props. */
const documentEditorChrome = { toc: true };

/** 文档引用面板的类型图标映射（图标来自编辑器图标库，标签来自 documentReferencesPanel）。 */
const referenceKindIcon: Record<string, EditorIconName> = {
  image: "image",
  attachment: "paperclip",
  asset_reference: "image",
  snippetRef: "snippet",
  snippet_reference: "snippet",
  documentRef: "file-text",
  documentLink: "file-text",
  document_reference: "file-text",
  apiRef: "code",
  api_reference: "code",
  block_link: "link",
  external_link: "external-link",
  embed: "external-link",
};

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
  saveNow: () => Promise<boolean>;
  discardNow: () => void;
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
  const demoMode = demo;
  const effectiveAiService = useMemo<AiService>(
    () =>
      injectedAiService ??
      (demoMode ? new FixtureAiService() : defaultAiService),
    [injectedAiService, demoMode],
  );
  const effectiveAiCrossEntityService = useMemo<AiCrossEntityService>(
    () => injectedAiCrossEntityService ?? createAiCrossEntityService(demoMode),
    [injectedAiCrossEntityService, demoMode],
  );
  const faqService = useMemo<FaqService>(
    () =>
      demoMode
        ? new FixtureFaqService()
        : new HttpFaqService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
  const documentService = useMemo<DocumentService>(
    () =>
      demoMode
        ? defaultDocumentService
        : new HttpDocumentService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
  const annotationService = useMemo<AnnotationService>(
    () => injectedAnnotationService ?? createAnnotationService(demoMode),
    [injectedAnnotationService, demoMode],
  );
  const service = useMemo<EditorService>(
    () =>
      demoMode
        ? new FixtureEditorService(scenario)
        : new HttpEditorService(DEFAULT_API_BASE_URL, ""),
    [demoMode, scenario],
  );
  const spaceService = useMemo<SpaceService>(
    () =>
      injectedSpaceService ??
      (demoMode
        ? new DefaultSpaceService()
        : new HttpSpaceService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedSpaceService, demoMode],
  );
  const trashService = useMemo<TrashService>(
    () =>
      injectedTrashService ??
      (demoMode
        ? new FixtureTrashService()
        : new HttpTrashService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedTrashService, demoMode],
  );
  // S3: the picker must use the SAME connection as the editor in real mode,
  // otherwise a fixture assetId could be written into a real KDoc.
  const assetService = useMemo<AssetService>(
    () =>
      demoMode
        ? new FixtureAssetService()
        : new HttpAssetService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
  const snippetService = useMemo<SnippetService>(
    () =>
      demoMode
        ? new FixtureSnippetService()
        : new HttpSnippetService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );
  const teamService = useMemo<TeamService>(
    () =>
      demoMode
        ? new FixtureTeamService()
        : new HttpTeamService(DEFAULT_API_BASE_URL),
    [demoMode],
  );
  const apiDefinitionService = useMemo<ApiDefinitionService>(
    () =>
      demoMode
        ? new FixtureApiDefinitionService()
        : new HttpApiDefinitionService(DEFAULT_API_BASE_URL),
    [demoMode],
  );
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

  useEffect(() => {
    setCurrentLocale(locale);
  }, [locale]);

  const commitLocaleSwitch = useCallback(
    (newLocale: string, locate?: LocaleSwitchLocate) => {
      setStandaloneLocate(locate ?? null);
      setCurrentLocale(newLocale);
      onSelectLocale?.(newLocale, locate);
    },
    [onSelectLocale],
  );

  const switchLocale = useCallback(
    (newLocale: string, locate?: LocaleSwitchLocate) => {
      if (newLocale === currentLocale && !locate?.reviewMode) return;
      if (
        session &&
        (session.dirty || session.busy || session.pendingOperation)
      ) {
        setPendingLocaleSwitch({ locale: newLocale, locate });
        return;
      }
      commitLocaleSwitch(newLocale, locate);
    },
    [commitLocaleSwitch, currentLocale, session],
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
        description="切换语言将离开当前未保存草稿，本地未保存更改将丢失。建议先保存或复制需要保留的内容。"
        confirmLabel="继续切换语言"
        cancelLabel="取消"
        confirmVariant="destructive"
        onConfirm={() => {
          if (pendingLocaleSwitch) {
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
  // P8-T001: Document-level governance. The roster powers the owner picker;
  // every control writes only this metadata and never the editorial state,
  // a Revision or the active Publication.
  const [members, setMembers] = useState<CoreProjectMember[]>([]);
  const [membersState, setMembersState] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [membersAttempt, setMembersAttempt] = useState(0);
  const [govOwner, setGovOwner] = useState<string | null>(null);
  const [govReviewDate, setGovReviewDate] = useState("");
  const [govExpirationDate, setGovExpirationDate] = useState("");
  const [govSlug, setGovSlug] = useState("");
  const [govBusy, setGovBusy] = useState(false);
  const [govError, setGovError] = useState("");
  const [govSaved, setGovSaved] = useState("");
  // P8-T002: dependency health is a separate read. Its failure must not block
  // editing or saving, so it has an independent loading/error/retry state.
  const [health, setHealth] = useState<DocumentHealth | null>(null);
  const healthRef = useRef<DocumentHealth | null>(null);
  const [healthState, setHealthState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [healthRefreshing, setHealthRefreshing] = useState(false);
  const [healthAttempt, setHealthAttempt] = useState(0);
  const healthSnapshotVersion = s.snapshot.draft.value.workingCopyVersion;
  const healthEditorialState = s.snapshot.editorial.value.editorialState;
  const editorTransferService = useMemo(
    () => createTransferService(s.service.demo),
    [s.service.demo],
  );
  useEffect(() => {
    if (s.service.demo || !s.writable || s.offline) return;
    const controller = new AbortController();
    void syncMermaidCacheForKdocBody(
      editorTransferService,
      s.snapshot.document.projectId,
      s.snapshot.draft.value.body,
      controller.signal,
    );
    return () => {
      controller.abort();
    };
  }, [
    editorTransferService,
    s.service.demo,
    s.writable,
    s.offline,
    s.snapshot.document.projectId,
    healthSnapshotVersion,
    s.snapshot.draft.value.body,
  ]);
  useEffect(() => {
    let live = true;
    if (healthRef.current) {
      setHealthRefreshing(true);
    } else {
      setHealthState("loading");
    }
    s.service
      .getHealth(s.snapshot.document.documentId)
      .then((result) => {
        if (!live) return;
        healthRef.current = result;
        setHealth(result);
        setHealthState("ready");
        setHealthRefreshing(false);
      })
      .catch(() => {
        if (!live) return;
        healthRef.current = null;
        setHealth(null);
        setHealthState("error");
        setHealthRefreshing(false);
      });
    return () => {
      live = false;
    };
  }, [s, healthAttempt, healthSnapshotVersion, healthEditorialState]);
  useEffect(() => {
    let live = true;
    setMembersState("loading");
    void (async () => {
      try {
        const items = [];
        let cursor: string | undefined;
        do {
          const result = await teamService.listProjectMembers(
            s.snapshot.document.projectId,
            { limit: 100, cursor },
          );
          items.push(...result.items);
          if (!result.nextCursor || result.nextCursor === cursor) break;
          cursor = result.nextCursor;
        } while (cursor);
        if (!live) return;
        setMembers(items);
        setMembersState("ready");
      } catch {
        if (live) setMembersState("error");
      }
    })();
    return () => {
      live = false;
    };
  }, [teamService, s, membersAttempt]);
  useEffect(() => {
    const governance = s.governance.value;
    setGovOwner(governance.ownerUserId);
    setGovReviewDate(governance.reviewDate ?? "");
    setGovExpirationDate(governance.expirationDate ?? "");
    setGovSlug(governance.slug ?? "");
    setGovError("");
    setGovSaved("");
  }, [s]);
  const governance = s.governance.value;
  const governanceFieldsId = useId();
  const governanceDirty =
    govSlug !== (governance.slug ?? "") ||
    govOwner !== governance.ownerUserId ||
    govReviewDate !== (governance.reviewDate ?? "") ||
    govExpirationDate !== (governance.expirationDate ?? "");
  const saveGovernance = async () => {
    if (govSlug !== (governance.slug ?? "") && !isContentSlug(govSlug)) {
      setGovError(contentSlugHint);
      return;
    }
    setGovBusy(true);
    setGovError("");
    setGovSaved("");
    try {
      await s.updateGovernance({
        ownerUserId: govOwner,
        reviewDate: govReviewDate || null,
        expirationDate: govExpirationDate || null,
        slug: govSlug !== (governance.slug ?? "") ? govSlug : undefined,
      });
      setGovSaved("治理设置已保存");
      onDocumentMutated?.();
      refresh();
    } catch (error) {
      setGovError((error as Error).message);
      refresh();
    } finally {
      setGovBusy(false);
    }
  };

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
    dirtyBridgeRef.current = {
      isDirty: () => s.dirty || s.busy || s.pendingOperation,
      saveNow: async () => {
        try {
          await s.save();
          if (!s.dirty && !s.blocked && !s.error) {
            onDocumentMutated?.();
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
      },
      discardNow: () => {
        allowLeaveRef.current = true;
        if (!s.savingDraft && !s.busy && !s.pendingOperation) {
          s.discardLocalCache();
        }
        s.dirty = false;
      },
    };
    return () => {
      dirtyBridgeRef.current = null;
    };
  }, [dirtyBridgeRef, s, refresh, onDocumentMutated]);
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
  useEffect(() => {
    if (
      suspendAutoSave ||
      liveTranslation?.status === "streaming" ||
      previewMode ||
      !s.dirty ||
      s.blocked ||
      s.busy ||
      !s.writable ||
      s.offline ||
      s.recoveryPending ||
      s.savingDraft
    )
      return;
    const timer = setTimeout(() => {
      void run(async () => {
        await s.save();
        if (!s.dirty) onDocumentMutated?.();
      });
    }, 1200);
    return () => clearTimeout(timer);
  }, [
    liveTranslation?.status,
    onDocumentMutated,
    previewMode,
    run,
    s,
    s.blocked,
    s.busy,
    s.dirty,
    s.offline,
    s.recoveryPending,
    s.savingDraft,
    s.writable,
    suspendAutoSave,
  ]);
  useEffect(() => {
    let acceptedHash = window.location.hash;
    const pending = () => s.dirty || s.busy || s.pendingOperation;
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
    return () => {
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("hashchange", navigate, true);
      window.removeEventListener("keydown", keyboard);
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

  const renderDocumentAiMenu = (placement: "bar" | "properties") => {
    if (!canDocumentAi) return null;
    const inProperties = placement === "properties";
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={inProperties ? undefined : aiMenuTriggerRef}
            type="button"
            size="xs"
            variant={inProperties ? "outline" : "ghost"}
            className={
              inProperties
                ? "w-full text-primary hover:bg-accent"
                : "border border-border text-primary hover:bg-accent"
            }
            title="对整篇文档执行 AI 重写、改写、润色、扩写或翻译"
            data-testid={
              inProperties
                ? "properties-ai-translate-btn"
                : "ai-doc-actions-btn"
            }
          >
            <ConsoleIcon name="snippet" size={13} />
            AI 文档助手
            <ConsoleIcon name="expand_more" size={13} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            整篇文档 AI 操作
          </DropdownMenuLabel>
          {DOCUMENT_AI_ACTIONS.map((item) => (
            <DropdownMenuItem
              key={item.action}
              data-testid={
                inProperties ? undefined : `ai-doc-menu-${item.action}`
              }
              onSelect={() => {
                setDocumentAiAction(item.action);
                setModal("document_ai");
              }}
            >
              <ConsoleIcon name="snippet" size={13} />
              <span>全文{item.label}</span>
            </DropdownMenuItem>
          ))}
          {canTranslateVariant && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                多语言对照翻译
              </DropdownMenuLabel>
              <DropdownMenuItem
                data-testid={
                  inProperties ? undefined : "ai-translate-variant-btn"
                }
                onSelect={() => setModal("translate_variant")}
              >
                <ConsoleIcon name="translate" size={13} />
                <span>从其他语言 AI 译入 {d.locale}</span>
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            跨实体知识生成
          </DropdownMenuLabel>
          <DropdownMenuItem
            disabled={s.offline}
            data-testid={
              inProperties
                ? "properties-ai-generate-faq-btn"
                : "ai-generate-faq-btn"
            }
            onSelect={() => {
              setFaqModalOrigin("ai_menu");
              setModal("generate_faq");
            }}
          >
            <ConsoleIcon name="quiz" size={13} />
            <span>从本文档 AI 生成 FAQ 草稿</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  const liveTransDepsRef = useRef({
    aiService,
    onDocumentMutated,
    refresh,
    run,
    s,
  });
  liveTransDepsRef.current = {
    aiService,
    onDocumentMutated,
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
              onDocumentMutated: notifyMutated,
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
            void runTask(async () => {
              await currentSession.save();
              if (!currentSession.dirty) notifyMutated?.();
            });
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
        setSelectedReviewKind("revision");
        setSelectedReviewRev(context.revision);
        setSelectedReviewView("full");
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
        setViewMode("review");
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
        currentDraft={{
          title: s.draft.title,
          audience: s.draft.audience,
          body: s.draft.body,
          workingCopyVersion: s.snapshot.draft.value.workingCopyVersion,
          dirty: s.dirty,
        }}
        service={s.service}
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
            s.dirty = false;
            try {
              s.discardLocalCache();
            } catch {
              /* ignore */
            }
            onDocumentMutated?.();
          }
          if (info?.editorialMutated || !s.dirty) {
            onReload();
          }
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
        onSave={() =>
          void run(async () => {
            await s.save();
            if (!s.dirty) onDocumentMutated?.();
          })
        }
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
                onClick: () => {
                  setSelectedReviewKind("revision");
                  setSelectedReviewRev(s.reviewRevision ?? undefined);
                  setSelectedBaseRev(undefined);
                  setSelectedReviewView("diff");
                  setViewMode("review");
                },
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
                  localeSlot={(() => {
                    const activeVariant = orderedVariants.find(
                      (v) => v.locale === d.locale,
                    );
                    const activeState =
                      activeVariant?.editorialState ?? editorialState;
                    const activePending =
                      activeState === "approved" && s.hasUnapprovedChanges;
                    const localeSummaryLabel = `${d.locale} · ${stateNames[activeState]}${
                      activeVariant?.approvedRevision
                        ? ` #${activeVariant.approvedRevision}`
                        : ""
                    }`;
                    return (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            className="h-7 shrink-0 gap-1.5 font-medium text-foreground"
                            title={
                              activePending
                                ? `切换文档语言（当前 ${d.locale} 草稿有未提审修改）`
                                : `切换文档语言（当前 ${d.locale}）`
                            }
                            aria-label={`${localeSummaryLabel}${activePending ? " · 有新修改" : ""} · 切换文档语言`}
                            data-testid="locale-dropdown-trigger"
                          >
                            <ConsoleIcon name="translate" size={13} />
                            <span>{localeSummaryLabel}</span>
                            {activePending && (
                              <span
                                aria-hidden="true"
                                className="size-1.5 shrink-0 rounded-full bg-warning"
                              />
                            )}
                            <ConsoleIcon name="expand_more" size={13} />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="w-72">
                          <DropdownMenuLabel className="text-xs text-muted-foreground">
                            文档语言变体（{orderedVariants.length}）
                          </DropdownMenuLabel>
                          <TooltipProvider delayDuration={150}>
                            {orderedVariants.map((v) => {
                              const active = v.locale === d.locale;
                              const canDeleteLocale =
                                s.writable &&
                                !previewMode &&
                                !s.offline &&
                                orderedVariants.length > 1;
                              const deleteLocaleReason =
                                orderedVariants.length <= 1
                                  ? "至少保留 1 个活跃语种，如需移除整篇请使用「删除文档」"
                                  : !s.writable
                                    ? "只读或已归档状态不可删除语种"
                                    : `删除语言 ${v.locale}`;
                              return (
                                <div
                                  key={v.locale}
                                  className="flex items-center gap-1"
                                >
                                  <DropdownMenuItem
                                    className={
                                      active
                                        ? "min-w-0 flex-1 font-semibold text-foreground"
                                        : "min-w-0 flex-1"
                                    }
                                    aria-current={active ? "page" : undefined}
                                    data-testid={`locale-tab-${v.locale}`}
                                    onSelect={() => {
                                      if (!active) onSwitchLocale?.(v.locale);
                                    }}
                                  >
                                    <ConsoleIcon
                                      name="check"
                                      size={13}
                                      className={
                                        active
                                          ? "text-primary opacity-100"
                                          : "opacity-0"
                                      }
                                    />
                                    <span className="truncate">
                                      {v.locale} ·{" "}
                                      {stateNames[v.editorialState]}
                                      {v.approvedRevision
                                        ? ` #${v.approvedRevision}`
                                        : ""}
                                      {v.editorialState === "approved" &&
                                      (active
                                        ? s.hasUnapprovedChanges
                                        : v.hasUnapprovedChanges)
                                        ? " · 有新修改"
                                        : ""}
                                    </span>
                                  </DropdownMenuItem>
                                  {s.snapshot.actions.includes("edit") &&
                                    !previewMode && (
                                      <Tooltip>
                                        <TooltipTrigger asChild>
                                          <span className="inline-flex shrink-0">
                                            <DropdownMenuItem
                                              disabled={!canDeleteLocale}
                                              aria-label={`删除语言 ${v.locale}`}
                                              title={deleteLocaleReason}
                                              data-testid={`bar-delete-locale-${v.locale}`}
                                              className="px-1.5 text-muted-foreground focus:bg-destructive-surface focus:text-destructive-surface-foreground"
                                              onSelect={() =>
                                                setDeleteVariantTarget({
                                                  locale: v.locale,
                                                  title: v.title,
                                                  editorialState:
                                                    v.editorialState,
                                                  approvedRevision:
                                                    v.approvedRevision,
                                                  reviewRevision:
                                                    v.reviewRevision,
                                                })
                                              }
                                            >
                                              <ConsoleIcon
                                                name="delete"
                                                size={13}
                                              />
                                            </DropdownMenuItem>
                                          </span>
                                        </TooltipTrigger>
                                        <TooltipContent>
                                          {deleteLocaleReason}
                                        </TooltipContent>
                                      </Tooltip>
                                    )}
                                </div>
                              );
                            })}
                          </TooltipProvider>
                          {orderedVariants.length <= 1 &&
                            s.snapshot.actions.includes("edit") &&
                            !previewMode && (
                              <p
                                className="px-2 py-1 text-xs text-muted-foreground"
                                data-testid="locale-last-variant-hint"
                              >
                                至少保留 1
                                个活跃语种，如需移除整篇请使用「删除文档」
                              </p>
                            )}
                          {s.writable && !previewMode && (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                className="text-primary focus:text-primary"
                                onSelect={() => setModal("add_variant")}
                                data-testid="header-add-locale-btn"
                              >
                                <ConsoleIcon name="add" size={13} />
                                <span>添加语言</span>
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    );
                  })()}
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
                          onClick: () => {
                            setSelectedReviewKind("draft");
                            setSelectedReviewRev(undefined);
                            setSelectedBaseRev(s.approvedRevision ?? undefined);
                            setSelectedReviewView("diff");
                            setViewMode("review");
                          },
                        }
                      : null
                  }
                  pendingReviewAction={
                    s.isInReview
                      ? {
                          label: `待审修订 #${s.reviewRevision} (审阅差异)`,
                          onClick: () => {
                            setSelectedReviewKind("revision");
                            setSelectedReviewRev(s.reviewRevision ?? undefined);
                            setSelectedBaseRev(undefined);
                            // Keep the historical diff default for this entry.
                            setSelectedReviewView("diff");
                            setViewMode("review");
                          },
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
          {/* SECTION 1: 基础状态 */}
          <div className="space-y-4 mb-6">
            <div className="editor-properties-label">基础状态</div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">编校状态</span>
              <span
                data-testid="editorial-badge"
                className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${
                  s.snapshot.frozen ||
                  s.snapshot.editorial.value.editorialState === "archived"
                    ? "bg-muted text-muted-foreground border-border"
                    : s.snapshot.editorial.value.editorialState === "in_review"
                      ? "bg-info-surface text-info-surface-foreground border-info-border"
                      : s.snapshot.editorial.value.editorialState === "approved"
                        ? "bg-success-surface text-success-surface-foreground border-success-border"
                        : "bg-warning-surface text-warning-surface-foreground border-warning-border"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full mr-1.5 ${
                    s.snapshot.frozen ||
                    s.snapshot.editorial.value.editorialState === "archived"
                      ? "bg-muted-foreground"
                      : s.snapshot.editorial.value.editorialState ===
                          "in_review"
                        ? "bg-info"
                        : s.snapshot.editorial.value.editorialState ===
                            "approved"
                          ? "bg-success"
                          : "bg-warning"
                  }`}
                />
                {stateNames[s.snapshot.editorial.value.editorialState] ??
                  "草稿"}
              </span>
            </div>
            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">当前生效修订</span>
                <span className="font-mono text-muted-foreground bg-muted px-1.5 py-0.5 rounded border border-border text-xs">
                  {s.snapshot.draft.value.approvedRevision
                    ? `修订 #${s.snapshot.draft.value.approvedRevision}`
                    : "无 (尚未批准)"}
                </span>
              </div>
              {s.approvedRevision !== null && s.hasUnapprovedChanges && (
                <div className="flex items-center justify-between gap-2 rounded-md border border-warning-border bg-warning-surface px-2 py-1 text-xs text-warning-surface-foreground">
                  <span>草稿相对修订 #{s.approvedRevision} 有未提审修改</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-auto shrink-0 px-1 py-0 text-xs font-semibold underline hover:opacity-80"
                    onClick={() => {
                      setSelectedReviewKind("draft");
                      setSelectedReviewRev(undefined);
                      setSelectedBaseRev(s.approvedRevision ?? undefined);
                      setSelectedReviewView("diff");
                      setViewMode("review");
                    }}
                  >
                    对比
                  </Button>
                </div>
              )}
            </div>
            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">语言变体</span>
                <span className="font-semibold text-foreground">
                  {d.locale}
                </span>
              </div>
              <div
                className="space-y-1.5 mt-1"
                data-testid="properties-locale-list"
              >
                <TooltipProvider delayDuration={150}>
                  {orderedVariants.map((v) => {
                    const active = v.locale === d.locale;
                    const canDeleteVariant =
                      s.writable &&
                      !previewMode &&
                      !s.offline &&
                      orderedVariants.length > 1;
                    const deleteReason =
                      orderedVariants.length <= 1
                        ? "至少保留 1 个活跃语种，如需移除整篇请使用「删除文档」"
                        : !s.writable
                          ? "只读或已归档状态不可删除语种"
                          : `删除该语言 (${v.locale})`;
                    return (
                      <div
                        key={v.locale}
                        className="flex items-center justify-between gap-1"
                      >
                        <Button
                          variant={active ? "default" : "outline"}
                          size="xs"
                          type="button"
                          aria-current={active ? "page" : undefined}
                          className={
                            active
                              ? "min-w-0 flex-1 justify-start text-xs font-semibold cursor-default shadow-xs hover:bg-primary"
                              : "min-w-0 flex-1 justify-start text-xs"
                          }
                          onClick={() => {
                            if (!active) onSwitchLocale?.(v.locale);
                          }}
                        >
                          <span className="truncate">
                            {v.locale}
                            {active && " (当前)"}
                          </span>
                        </Button>
                        {s.snapshot.actions.includes("edit") &&
                          !previewMode && (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span className="inline-flex shrink-0">
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    disabled={!canDeleteVariant}
                                    aria-label={`删除该语言 ${v.locale}`}
                                    data-testid={`prop-delete-locale-${v.locale}`}
                                    className="text-muted-foreground hover:text-destructive"
                                    onClick={() =>
                                      setDeleteVariantTarget({
                                        locale: v.locale,
                                        title: v.title,
                                        editorialState: v.editorialState,
                                        approvedRevision: v.approvedRevision,
                                        reviewRevision: v.reviewRevision,
                                      })
                                    }
                                  >
                                    <ConsoleIcon name="delete" size={12} />
                                  </Button>
                                </span>
                              </TooltipTrigger>
                              <TooltipContent>{deleteReason}</TooltipContent>
                            </Tooltip>
                          )}
                      </div>
                    );
                  })}
                </TooltipProvider>
              </div>
              {s.writable && (
                <div className="mt-2 space-y-1.5">
                  <Button
                    variant="outline"
                    size="xs"
                    type="button"
                    className="w-full border-dashed text-primary hover:bg-accent"
                    onClick={() => setModal("add_variant")}
                  >
                    + 添加语言变体
                  </Button>
                  {renderDocumentAiMenu("properties")}
                </div>
              )}
              {(s.snapshot.document.deletedVariants?.length ?? 0) > 0 && (
                <div
                  className="mt-3 rounded-lg border border-border bg-muted/40 p-2"
                  data-testid="deleted-variants-section"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-expanded={deletedVariantsExpanded}
                    onClick={() => setDeletedVariantsExpanded((prev) => !prev)}
                    className="w-full justify-between px-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                    data-testid="toggle-deleted-variants-btn"
                  >
                    <span>
                      已删除语言（
                      {s.snapshot.document.deletedVariants?.length ?? 0}）
                    </span>
                    <ConsoleIcon
                      name={
                        deletedVariantsExpanded ? "expand_less" : "expand_more"
                      }
                      size={14}
                    />
                  </Button>
                  {deletedVariantsExpanded && (
                    <ul className="mt-2 space-y-2">
                      {(s.snapshot.document.deletedVariants ?? []).map((dv) => {
                        const restoring =
                          restoreVariantBusyLocale === dv.locale;
                        return (
                          <li
                            key={dv.locale}
                            className="rounded-md border border-border bg-background p-2 space-y-1.5"
                            data-testid={`deleted-variant-item-${dv.locale}`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <StatusBadge tone="neutral">
                                {dv.locale}
                              </StatusBadge>
                              <span className="text-xs text-muted-foreground">
                                {formatTrashDateTime(dv.deletedAt)}
                              </span>
                            </div>
                            <div className="truncate text-xs font-medium text-foreground">
                              {dv.title}
                            </div>
                            {s.writable && !previewMode && (
                              <div className="flex items-center gap-1.5 pt-0.5">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  loading={restoring}
                                  disabled={
                                    Boolean(restoreVariantBusyLocale) ||
                                    purgeVariantBusy
                                  }
                                  data-testid={`restore-deleted-variant-${dv.locale}`}
                                  onClick={() => {
                                    setRestoreVariantBusyLocale(dv.locale);
                                    void (async () => {
                                      try {
                                        const restored =
                                          await trashService.restoreDocumentVariant(
                                            d.documentId,
                                            dv.locale,
                                            s.snapshot.documentEtag,
                                          );
                                        s.snapshot.document = restored.value;
                                        if (restored.etag) {
                                          s.snapshot.documentEtag =
                                            restored.etag;
                                        }
                                        refresh();
                                        onDocumentMutated?.();
                                        const msg = `已恢复语言变体 ${dv.locale}（状态已回落为草稿）`;
                                        setNotice(msg);
                                        toast.success(msg);
                                      } catch (err) {
                                        setNotice(
                                          err instanceof Error
                                            ? err.message
                                            : "恢复语言变体失败",
                                        );
                                      } finally {
                                        setRestoreVariantBusyLocale(null);
                                      }
                                    })();
                                  }}
                                >
                                  恢复
                                </Button>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  disabled={
                                    Boolean(restoreVariantBusyLocale) ||
                                    purgeVariantBusy
                                  }
                                  data-testid={`purge-deleted-variant-${dv.locale}`}
                                  className="border-destructive-border/60 text-destructive-surface-foreground hover:bg-destructive-surface"
                                  onClick={() => {
                                    setPurgeVariantError(null);
                                    setPurgeDeletedVariantTarget(dv);
                                  }}
                                >
                                  彻底删除
                                </Button>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* SECTION 2: 空间与位置 */}
          <div className="h-px bg-border mb-6" />
          <div
            className="space-y-3 mb-6"
            data-testid="editor-properties-location"
          >
            <div className="flex items-center justify-between">
              <span className="editor-properties-label">空间与位置</span>
            </div>
            <div className="p-2.5 rounded-lg bg-muted/50 border border-border space-y-2 text-xs">
              <div className="space-y-0.5">
                <div className="text-xs text-muted-foreground">
                  所属知识空间
                </div>
                <div className="font-semibold text-foreground flex items-center gap-1.5">
                  <ConsoleIcon
                    name="folder_shared"
                    size={14}
                    className="text-primary"
                  />
                  <span>{s.snapshot.spaceName}</span>
                </div>
              </div>
              <div className="space-y-0.5 pt-1 border-t border-border/60">
                <div className="text-xs text-muted-foreground">目录树路径</div>
                <div className="text-foreground leading-relaxed">
                  {s.snapshot.document.ancestorPath?.length
                    ? s.snapshot.document.ancestorPath
                        .map((a) => a.title)
                        .join(" / ")
                    : "空间根目录"}
                </div>
              </div>
            </div>
            {onOpenMoveModal && s.writable && !previewMode && (
              <Button
                variant="outline"
                size="xs"
                type="button"
                disabled={s.busy}
                className="w-full"
                onClick={onOpenMoveModal}
              >
                <ConsoleIcon name="drive_file_move" size={14} />
                移动位置
              </Button>
            )}
            <p className="text-xs text-muted-foreground leading-tight">
              每篇文档唯一归属于一个知识空间及单一树节点位置；结构不形成独立
              ACL。
            </p>
          </div>

          {/* SECTION 3: 元数据与分类 */}
          <div className="h-px bg-border mb-6" />
          <div className="space-y-4 mb-6 text-xs">
            <div className="editor-properties-label">元数据与分类</div>
            <div className="space-y-1">
              <label className="text-muted-foreground block font-medium">
                目标受众
              </label>
              <Select
                value={s.draft.audience}
                disabled={!s.writable || s.busy || previewMode}
                onValueChange={(value) => {
                  s.setAudience(value as SaveDraft["audience"]);
                  refresh();
                }}
              >
                <SelectTrigger
                  aria-label="目标受众"
                  className="w-full bg-surface text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Customer">Customer (产品客户)</SelectItem>
                  <SelectItem value="Public">Public (对外公开)</SelectItem>
                  <SelectItem value="Partner">Partner (合作伙伴)</SelectItem>
                  <SelectItem value="Internal">Internal (内部全员)</SelectItem>
                  <SelectItem value="Private">Private (仅限私密)</SelectItem>
                </SelectContent>
              </Select>
              <div className="text-xs text-muted-foreground">
                受众为内容分类，非 RBAC 访问权限
              </div>
            </div>
          </div>

          {/* SECTION 4: 治理与复审（P8-T001） */}
          <div className="h-px bg-border mb-6" />
          <div className="space-y-3 mb-6 text-xs" aria-label="治理与复审">
            <div className="flex items-start justify-between gap-2">
              <span className="editor-properties-label">治理与复审</span>
              <div className="flex flex-wrap justify-end gap-1">
                {governance.needsReview && (
                  <span className="inline-flex items-center rounded-full border border-warning-border bg-warning-surface px-2 py-0.5 text-[11px] font-medium text-warning-surface-foreground">
                    需复核
                  </span>
                )}
                {governance.expired && (
                  <span className="inline-flex items-center rounded-full border border-destructive-border bg-destructive-surface px-2 py-0.5 text-[11px] font-medium text-destructive-surface-foreground">
                    已过期
                  </span>
                )}
                {governance.ownerUserId === null && (
                  <span className="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                    未指派负责人
                  </span>
                )}
                {!governance.needsReview &&
                  !governance.expired &&
                  governance.ownerUserId !== null && (
                    <span className="inline-flex items-center rounded-full border border-success-border bg-success-surface px-2 py-0.5 text-[11px] font-medium text-success-surface-foreground">
                      无需复审
                    </span>
                  )}
              </div>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              健康标记只描述潜在风险，不改变编校状态、Revision 或当前线上
              Publication，也不会自动下线。判定使用服务端 UTC 日历日
              {governance.evaluatedOn}。
            </p>
            <div className="space-y-1">
              <label
                className="block font-medium text-muted-foreground"
                htmlFor={`${governanceFieldsId}-owner`}
              >
                文档负责人
              </label>
              <Select
                value={govOwner ?? "__none"}
                disabled={!s.writable || govBusy || previewMode}
                onValueChange={(value) => {
                  setGovOwner(value === "__none" ? null : value);
                  setGovSaved("");
                }}
              >
                <SelectTrigger
                  id={`${governanceFieldsId}-owner`}
                  aria-label="文档负责人"
                  className="w-full bg-surface text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none">未指派负责人</SelectItem>
                  {(() => {
                    const labels = buildDisambiguatedLabels(
                      members.map((m) => ({
                        id: m.userId,
                        label: m.displayName,
                      })),
                    );
                    return members.map((member) => (
                      <SelectItem key={member.userId} value={member.userId}>
                        {labels.get(member.userId) ?? member.displayName}
                      </SelectItem>
                    ));
                  })()}
                  {govOwner !== null &&
                    !members.some((member) => member.userId === govOwner) && (
                      <SelectItem value={govOwner}>
                        已移除成员（不在当前成员名册）
                      </SelectItem>
                    )}
                </SelectContent>
              </Select>
              {membersState === "loading" && (
                <div role="status" className="text-xs text-muted-foreground">
                  正在加载成员名册…
                </div>
              )}
              {membersState === "error" && (
                <div
                  role="alert"
                  className="flex items-center gap-2 text-xs text-destructive-surface-foreground"
                >
                  成员名册加载失败，负责人选择不可用。
                  <Button
                    variant="ghost"
                    size="xs"
                    type="button"
                    className="text-primary underline"
                    onClick={() => setMembersAttempt((value) => value + 1)}
                  >
                    重试
                  </Button>
                </div>
              )}
              {membersState === "ready" && members.length === 0 && (
                <div className="text-xs text-muted-foreground">
                  当前项目暂无成员名册，仅可设为未指派。
                </div>
              )}
              <div className="text-xs text-muted-foreground">
                负责人元数据不授予任何权限
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label
                  htmlFor={`${governanceFieldsId}-review-date`}
                  className="block font-medium text-muted-foreground"
                >
                  复审日期
                </label>
                <DatePicker
                  id={`${governanceFieldsId}-review-date`}
                  aria-label="复审日期"
                  size="sm"
                  allowClear
                  useUtcToday
                  disabled={!s.writable || govBusy || previewMode}
                  value={govReviewDate}
                  placeholder="选择日期"
                  onChange={(value) => {
                    setGovReviewDate(value);
                    setGovSaved("");
                  }}
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor={`${governanceFieldsId}-expiration-date`}
                  className="block font-medium text-muted-foreground"
                >
                  过期日期
                </label>
                <DatePicker
                  id={`${governanceFieldsId}-expiration-date`}
                  aria-label="过期日期"
                  size="sm"
                  allowClear
                  useUtcToday
                  disabled={!s.writable || govBusy || previewMode}
                  value={govExpirationDate}
                  placeholder="选择日期"
                  onChange={(value) => {
                    setGovExpirationDate(value);
                    setGovSaved("");
                  }}
                />
              </div>
            </div>
            <div className="text-xs text-muted-foreground">
              复审日当天起标记为需复核；过期日当天仍有效，次日起标记为已过期。
            </div>
            <div className="space-y-1">
              <label
                htmlFor={`${governanceFieldsId}-slug`}
                className="block font-medium text-muted-foreground"
              >
                文档 Slug
              </label>
              <Input
                id={`${governanceFieldsId}-slug`}
                aria-describedby={`${governanceFieldsId}-slug-hint`}
                value={govSlug}
                onChange={(event) => {
                  setGovSlug(event.target.value);
                  setGovSaved("");
                }}
                maxLength={maxContentSlugLength}
                disabled={!s.writable || govBusy || previewMode}
                placeholder="尚未设置"
                className="h-8"
              />
              <p
                id={`${governanceFieldsId}-slug-hint`}
                className="text-xs text-muted-foreground"
              >
                {contentSlugHint} 修改后用于新生成的站点路由。
              </p>
            </div>
            {govError && (
              <div
                role="alert"
                className="text-xs text-destructive-surface-foreground"
              >
                {govError}
              </div>
            )}
            {govSaved && (
              <div
                role="status"
                className="text-xs text-success-surface-foreground"
              >
                {govSaved}
              </div>
            )}
            {!s.writable && (
              <div className="text-xs text-muted-foreground">
                {s.snapshot.frozen
                  ? "归档上下文下治理设置只读"
                  : "当前账号没有编辑权限，治理设置只读"}
              </div>
            )}
            <div className="flex items-center gap-2">
              <Button
                variant="default"
                size="xs"
                type="button"
                disabled={
                  !s.writable || !governanceDirty || govBusy || previewMode
                }
                onClick={() => void saveGovernance()}
              >
                {govBusy ? "保存中…" : "保存治理设置"}
              </Button>
              <Button
                variant="outline"
                size="xs"
                type="button"
                disabled={
                  !s.writable || !governanceDirty || govBusy || previewMode
                }
                onClick={() => {
                  setGovOwner(governance.ownerUserId);
                  setGovReviewDate(governance.reviewDate ?? "");
                  setGovExpirationDate(governance.expirationDate ?? "");
                  setGovSlug(governance.slug ?? "");
                  setGovError("");
                  setGovSaved("");
                }}
              >
                撤销更改
              </Button>
            </div>
          </div>

          {/* SECTION 4: 正文引用与健康（合并依赖健康与当前草稿引用清单） */}
          <div className="h-px bg-border mb-6" />
          <div
            className="space-y-3 mb-6 text-xs min-w-0"
            aria-label="正文引用与健康"
            data-testid="editor-references-health"
          >
            <div className="flex items-start justify-between gap-2 min-w-0">
              <div className="flex items-center gap-1 min-w-0">
                <span className="editor-properties-label">正文引用与健康</span>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label="引用与依赖检测说明"
                      title="引用与依赖检测说明"
                      className="size-5 text-muted-foreground hover:text-foreground"
                    >
                      <ConsoleIcon name="help_outline" size={13} />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="end"
                    className="w-72 space-y-2 p-3 text-xs leading-relaxed text-muted-foreground"
                  >
                    <p className="font-medium text-foreground">
                      检测范围与产品规则
                    </p>
                    <p>
                      仅只读检测当前各语言草稿与当前审核中/已批准
                      Revision；不改变编校状态，也不会自动修复引用。
                    </p>
                    <p>
                      线上站点（Publication）使用发布时固定的不可变快照，当前引用变化不会影响已发布站点。外链不做联网探测。
                    </p>
                    <p>
                      复用片段（Snippet）固定在精确已批准修订；显式升级只修改当前草稿并需重新提审。
                    </p>
                  </PopoverContent>
                </Popover>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
                {healthState === "ready" && health && (
                  <>
                    {health.summary.broken > 0 ? (
                      <span className="inline-flex items-center rounded-full border border-destructive-border bg-destructive-surface px-2 py-0.5 text-[11px] font-medium text-destructive-surface-foreground">
                        {health.summary.broken} 处坏链
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full border border-success-border bg-success-surface px-2 py-0.5 text-[11px] font-medium text-success-surface-foreground">
                        引用健康
                      </span>
                    )}
                    {health.summary.unverified > 0 && (
                      <span className="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                        {health.summary.unverified} 条外链未校验
                      </span>
                    )}
                  </>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="重新检测依赖健康"
                  title="重新检测"
                  disabled={healthState === "loading" || healthRefreshing}
                  className="size-5 text-muted-foreground hover:text-foreground"
                  onClick={() => setHealthAttempt((value) => value + 1)}
                >
                  <ConsoleIcon name="refresh" size={13} />
                </Button>
              </div>
            </div>

            {healthState === "loading" && (
              <div role="status" className="text-xs text-muted-foreground">
                正在检测依赖健康…
              </div>
            )}
            {healthState === "error" && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive-border bg-destructive-surface/40 px-2.5 py-2 text-xs text-destructive-surface-foreground"
              >
                <span>依赖健康检测暂不可用。</span>
                <Button
                  variant="ghost"
                  size="xs"
                  type="button"
                  className="text-primary underline"
                  onClick={() => setHealthAttempt((value) => value + 1)}
                >
                  重试检测
                </Button>
              </div>
            )}

            {healthState === "ready" &&
              otherBrokenCount > 0 &&
              refPanelTab === "current" && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive-border bg-destructive-surface/40 px-2.5 py-1.5 text-xs text-destructive-surface-foreground">
                  <span className="min-w-0 break-words">
                    其他语言或修订有 {otherBrokenCount} 处坏链
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="shrink-0 text-primary underline"
                    onClick={() => setRefPanelTab("other")}
                  >
                    查看详情 →
                  </Button>
                </div>
              )}

            <Tabs
              value={refPanelTab}
              onValueChange={(value) =>
                setRefPanelTab(value === "other" ? "other" : "current")
              }
              className="gap-2.5 min-w-0"
            >
              <TabsList
                aria-label="引用查看范围"
                className="grid h-auto w-full grid-cols-2 p-0.5"
              >
                <TabsTrigger
                  value="current"
                  className="h-auto px-2 py-1 text-xs min-w-0"
                >
                  <span className="truncate">草稿 · {d.locale}</span>
                  {currentDraftPanel.brokenCount > 0 ? (
                    <span className="shrink-0 rounded-full bg-destructive-surface px-1.5 text-[10px] text-destructive-surface-foreground">
                      {currentDraftPanel.brokenCount}
                    </span>
                  ) : (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      ({currentDraftPanel.entries.length})
                    </span>
                  )}
                </TabsTrigger>
                <TabsTrigger
                  value="other"
                  className="h-auto px-2 py-1 text-xs min-w-0"
                >
                  <span className="truncate">其他版本</span>
                  {otherBrokenCount > 0 ? (
                    <span className="shrink-0 rounded-full bg-destructive-surface px-1.5 text-[10px] text-destructive-surface-foreground">
                      {otherBrokenCount} 异常
                    </span>
                  ) : (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      ({otherHealthContexts.length})
                    </span>
                  )}
                </TabsTrigger>
              </TabsList>

              <TabsContent value="current" className="space-y-2 min-w-0 mt-0">
                {currentDraftPanel.entries.length === 0 &&
                currentDraftPanel.externalLinks.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border p-3 text-center text-xs text-muted-foreground">
                    当前草稿中暂无引用，也未发现异常引用
                  </div>
                ) : (
                  <>
                    {currentDraftPanel.entries.map((entry) => {
                      const issue = entry.issue;
                      const ref = entry.draftRef;
                      const masked = issue?.reason === "target_unavailable";
                      const broken = entry.status === "broken";
                      const title = resolveEntryTitle(entry);
                      const excerpt = !masked
                        ? issue?.blockExcerpt?.trim() ||
                          ref?.blockExcerpt?.trim() ||
                          ""
                        : "";
                      const iconName =
                        referenceKindIcon[entry.kind] ?? "file-text";
                      const typeLabel = healthReferenceLabel(entry.kind);
                      const targetHref =
                        !masked && entry.targetId
                          ? buildTargetResourceHash({
                              projectId,
                              referenceType: entry.kind,
                              targetId: entry.targetId,
                              locale: d.locale,
                              demo: s.service.demo,
                            })
                          : null;
                      const canOpenDocument =
                        !masked &&
                        Boolean(entry.targetId) &&
                        (entry.kind === "documentRef" ||
                          entry.kind === "documentLink" ||
                          entry.kind === "document_reference");
                      const externalHref =
                        entry.kind === "external_link"
                          ? safeExternalHref(entry.targetId)
                          : null;
                      const showIdToggle =
                        !masked &&
                        (Boolean(entry.targetId) || Boolean(entry.blockId));
                      const idExpanded = Boolean(expandedRefIds[entry.key]);

                      const snippetApprovedRevs =
                        ref?.kind === "snippetRef" && ref.targetId
                          ? snippetApproved[ref.targetId]
                          : undefined;
                      const snippetPinned = ref?.snippetRevision ?? 1;
                      const snippetLatest =
                        snippetApprovedRevs && snippetApprovedRevs.length > 0
                          ? Math.max(...snippetApprovedRevs)
                          : null;
                      const snippetUpgradeable =
                        snippetLatest !== null && snippetLatest > snippetPinned;

                      return (
                        <div
                          key={entry.key}
                          data-block-id={entry.blockId || undefined}
                          className={`min-w-0 rounded-lg border p-2.5 space-y-1.5 text-xs ${
                            broken
                              ? "border-destructive-border bg-destructive-surface/30"
                              : "border-border bg-muted/40"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2 min-w-0">
                            <span className="inline-flex items-center gap-1 font-medium text-muted-foreground min-w-0">
                              <EditorIcon
                                name={iconName}
                                size={13}
                                className="shrink-0"
                              />
                              <span className="truncate">{typeLabel}</span>
                            </span>
                            {broken && issue ? (
                              <span className="shrink-0 rounded-full bg-destructive-surface px-1.5 py-0.5 text-[10px] font-medium text-destructive-surface-foreground border border-destructive-border">
                                {healthReasonLabel(issue.reason, d.locale)}
                              </span>
                            ) : snippetUpgradeable ? (
                              <span className="shrink-0 rounded-full bg-warning-surface px-1.5 py-0.5 text-[10px] font-medium text-warning-surface-foreground border border-warning-border">
                                有新修订 #{snippetLatest}
                              </span>
                            ) : healthState === "ready" ? (
                              <span className="shrink-0 rounded-full bg-success-surface px-1.5 py-0.5 text-[10px] font-medium text-success-surface-foreground border border-success-border">
                                正常
                              </span>
                            ) : null}
                          </div>

                          <div className="font-medium text-foreground break-words line-clamp-2">
                            {title}
                          </div>

                          {ref?.kind === "image" && (
                            <div className="text-xs text-muted-foreground break-words">
                              AltText：
                              {ref.altText === undefined
                                ? "继承素材默认"
                                : ref.altText === ""
                                  ? "装饰图片 (留空)"
                                  : `「${ref.altText}」`}
                            </div>
                          )}

                          {ref?.kind === "snippetRef" && (
                            <div className="text-xs text-muted-foreground">
                              固定已批准修订 #{snippetPinned}
                              {snippetLatest !== null &&
                                !snippetUpgradeable &&
                                "（已是最新）"}
                            </div>
                          )}

                          {excerpt && (
                            <div className="text-xs text-muted-foreground break-words line-clamp-2">
                              位于：「{excerpt}」
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5">
                            {entry.blockId && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                className="h-auto px-1 py-0.5 text-xs text-primary hover:underline"
                                onClick={() =>
                                  locateInCurrentDraft(entry.blockId)
                                }
                              >
                                <ConsoleIcon name="search" size={12} />
                                定位正文
                              </Button>
                            )}
                            {canOpenDocument && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                className="h-auto px-1 py-0.5 text-xs text-primary hover:underline"
                                onClick={() =>
                                  openTargetResource(
                                    entry.kind,
                                    entry.targetId,
                                    entry.anchor,
                                    d.locale,
                                  )
                                }
                              >
                                <ConsoleIcon name="open_in_new" size={12} />
                                打开目标
                              </Button>
                            )}
                            {!masked &&
                              ref?.kind === "snippetRef" &&
                              ref.targetId && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  data-testid={`snippet-open-${ref.blockId}`}
                                  className="h-auto px-1 py-0.5 text-xs text-primary hover:underline"
                                  onClick={() =>
                                    openSnippetInNewTab({
                                      projectId,
                                      snippetId: ref.targetId,
                                      locale: d.locale,
                                      demo: s.service.demo,
                                    })
                                  }
                                >
                                  <ConsoleIcon name="open_in_new" size={12} />
                                  查看源片段
                                </Button>
                              )}
                            {targetHref && ref?.kind !== "snippetRef" && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                className="h-auto px-1 py-0.5 text-xs text-primary hover:underline"
                                onClick={() =>
                                  openTargetResource(
                                    entry.kind,
                                    entry.targetId,
                                    entry.anchor,
                                    d.locale,
                                  )
                                }
                              >
                                <ConsoleIcon name="open_in_new" size={12} />
                                {entry.kind === "snippet_reference"
                                  ? "查看片段"
                                  : entry.kind === "apiRef" ||
                                      entry.kind === "api_reference"
                                    ? "查看接口"
                                    : "打开素材库"}
                              </Button>
                            )}
                            {externalHref && (
                              <a
                                href={externalHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-1 py-0.5 text-xs text-primary hover:underline"
                              >
                                <ConsoleIcon name="open_in_new" size={12} />
                                访问外链
                              </a>
                            )}
                            {s.writable &&
                              !previewMode &&
                              ref?.kind === "image" && (
                                <>
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    type="button"
                                    disabled={s.busy}
                                    className="h-auto px-1 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:underline disabled:opacity-40"
                                    onClick={() => {
                                      setSelectedRef(ref.rawNode);
                                      setAssetPickerMode("replace");
                                    }}
                                  >
                                    更换素材
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    type="button"
                                    disabled={s.busy}
                                    className="h-auto px-1 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:underline disabled:opacity-40"
                                    onClick={() => {
                                      setSelectedRef(ref.rawNode);
                                      setModal("edit_reference");
                                    }}
                                  >
                                    编辑 AltText
                                  </Button>
                                </>
                              )}
                            {s.writable &&
                              !previewMode &&
                              ref?.kind === "snippetRef" && (
                                <>
                                  {snippetUpgradeable &&
                                    snippetLatest !== null && (
                                      <Button
                                        variant="ghost"
                                        size="xs"
                                        type="button"
                                        disabled={s.busy}
                                        data-testid={`snippet-upgrade-${ref.blockId}`}
                                        className="h-auto px-1 py-0.5 text-xs text-primary hover:underline disabled:opacity-40"
                                        onClick={() =>
                                          updateSnippetRefRevision(
                                            ref.blockId,
                                            snippetLatest,
                                          )
                                        }
                                      >
                                        升级到 #{snippetLatest}
                                      </Button>
                                    )}
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    type="button"
                                    disabled={s.busy}
                                    className="h-auto px-1 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:underline disabled:opacity-40"
                                    onClick={() => {
                                      setSelectedRef(ref.rawNode);
                                      setModal("edit_reference");
                                    }}
                                  >
                                    切换修订
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    type="button"
                                    disabled={
                                      s.busy ||
                                      detachingBlockId === ref.blockId ||
                                      !ref.targetId
                                    }
                                    data-testid={`snippet-detach-${ref.blockId}`}
                                    className="h-auto px-1 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:underline disabled:opacity-40"
                                    onClick={() =>
                                      handleDetachSnippetRefFromPanel(
                                        ref.blockId,
                                        ref.targetId,
                                        snippetPinned,
                                      )
                                    }
                                  >
                                    {detachingBlockId === ref.blockId
                                      ? "正在转换…"
                                      : "转为可编辑内容"}
                                  </Button>
                                </>
                              )}
                            {showIdToggle && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                aria-expanded={idExpanded}
                                onClick={() => toggleRefIdDetails(entry.key)}
                                className="ml-auto h-auto px-1 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:underline"
                              >
                                {idExpanded ? "收起 ID" : "ID"}
                              </Button>
                            )}
                          </div>

                          {showIdToggle && idExpanded && (
                            <div className="space-y-1 border-t border-border/60 pt-1.5 text-xs text-muted-foreground">
                              {entry.targetId &&
                                entry.kind !== "external_link" && (
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="shrink-0">目标 ID</span>
                                    <CopyableId
                                      value={entry.targetId}
                                      label="目标 ID"
                                      truncate={{ head: 6, tail: 4 }}
                                    />
                                  </div>
                                )}
                              {entry.blockId && (
                                <div className="flex items-center justify-between gap-2">
                                  <span className="shrink-0">所在块 ID</span>
                                  <CopyableId
                                    value={entry.blockId}
                                    label="块 ID"
                                    truncate={{ head: 6, tail: 4 }}
                                  />
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {currentDraftPanel.externalLinks.length > 0 && (
                      <div className="rounded-lg border border-border bg-muted/20 p-2 text-xs">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          aria-expanded={externalLinksExpanded}
                          onClick={() =>
                            setExternalLinksExpanded((prev) => !prev)
                          }
                          className="flex h-auto w-full items-center justify-between gap-2 px-0 py-0.5 text-left text-xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground"
                        >
                          <span>
                            外部链接（未联网校验 ·{" "}
                            {currentDraftPanel.externalLinks.length} 条）
                          </span>
                          <ConsoleIcon
                            name={
                              externalLinksExpanded
                                ? "expand_less"
                                : "expand_more"
                            }
                            size={14}
                          />
                        </Button>
                        {externalLinksExpanded && (
                          <ul className="mt-2 space-y-1.5">
                            {currentDraftPanel.externalLinks.map((ext) => {
                              const href = safeExternalHref(ext.targetId);
                              return (
                                <li
                                  key={ext.key}
                                  className="min-w-0 rounded border border-border/60 bg-background p-2 space-y-1"
                                >
                                  <div className="break-all line-clamp-2 font-medium text-foreground">
                                    {ext.targetId}
                                  </div>
                                  {ext.issue?.blockExcerpt && (
                                    <div className="break-words line-clamp-2 text-xs text-muted-foreground">
                                      位于：「{ext.issue.blockExcerpt}」
                                    </div>
                                  )}
                                  <div className="flex flex-wrap items-center gap-2">
                                    {ext.blockId && (
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="xs"
                                        className="h-auto px-1 py-0.5 text-xs text-primary hover:underline"
                                        onClick={() =>
                                          locateInCurrentDraft(ext.blockId)
                                        }
                                      >
                                        定位正文
                                      </Button>
                                    )}
                                    {href && (
                                      <a
                                        href={href}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 px-1 py-0.5 text-xs text-primary hover:underline"
                                      >
                                        <ConsoleIcon
                                          name="open_in_new"
                                          size={11}
                                        />
                                        访问外链
                                      </a>
                                    )}
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    )}
                  </>
                )}
              </TabsContent>
              <TabsContent value="other" className="space-y-2.5 min-w-0 mt-0">
                {healthState !== "ready" ? (
                  <div className="text-xs text-muted-foreground">
                    {healthState === "loading"
                      ? "正在加载其他语言及修订的检测结果…"
                      : "依赖健康检测失败，请重试后查看其他版本。"}
                  </div>
                ) : otherHealthContexts.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border p-3 text-center text-xs text-muted-foreground">
                    暂无其他语言变体或已提交修订
                  </div>
                ) : (
                  otherHealthContexts.map((context) => {
                    const contextKey = `${context.kind}-${context.locale}-${context.revision ?? ""}`;
                    return (
                      <div key={contextKey} className="space-y-1.5 min-w-0">
                        <div className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
                          <span className="truncate">
                            {healthContextLabel(context)}
                          </span>
                          <span
                            className={
                              context.summary.broken > 0
                                ? "shrink-0 text-destructive-surface-foreground"
                                : "shrink-0 text-muted-foreground"
                            }
                          >
                            {context.summary.broken > 0
                              ? `${context.summary.broken} 处坏链`
                              : `共 ${context.summary.references} 处 · 正常`}
                            {context.summary.unverified > 0
                              ? ` · ${context.summary.unverified} 未校验`
                              : ""}
                          </span>
                        </div>
                        {context.issues.length === 0 ? (
                          <div className="rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5 text-xs text-muted-foreground">
                            该版本引用均可解析
                          </div>
                        ) : (
                          <ul className="space-y-1.5">
                            {context.issues.map((issue) => {
                              const masked =
                                issue.reason === "target_unavailable";
                              const targetLabel = masked
                                ? "不可用或无权访问的目标"
                                : issue.targetTitle?.trim() ||
                                  refTargetNames[
                                    `doc:${context.locale}:${issue.targetId}`
                                  ] ||
                                  refTargetNames[
                                    `doc:${d.locale}:${issue.targetId}`
                                  ] ||
                                  (issue.referenceType === "external_link"
                                    ? issue.targetId
                                    : "未命名目标");
                              const excerpt = !masked
                                ? issue.blockExcerpt?.trim() || ""
                                : "";
                              const issueKey = `${contextKey}:${issue.pointer}`;
                              const idExpanded = Boolean(
                                expandedRefIds[issueKey],
                              );
                              const canOpenTarget =
                                !masked &&
                                Boolean(issue.targetId) &&
                                (issue.referenceType === "document_reference" ||
                                  buildTargetResourceHash({
                                    projectId,
                                    referenceType: issue.referenceType,
                                    targetId: issue.targetId,
                                    locale: context.locale,
                                    demo: s.service.demo,
                                  }) !== null);
                              const showIdToggle =
                                !masked &&
                                (Boolean(issue.targetId) ||
                                  Boolean(issue.blockId));

                              return (
                                <li
                                  key={issue.pointer}
                                  data-block-id={issue.blockId}
                                  className={`min-w-0 rounded-lg border p-2.5 space-y-1.5 text-xs ${
                                    issue.status === "broken"
                                      ? "border-destructive-border bg-destructive-surface/30"
                                      : "border-border bg-muted/40"
                                  }`}
                                >
                                  <div className="flex items-start justify-between gap-2 min-w-0">
                                    <span className="inline-flex items-center gap-1 text-muted-foreground min-w-0">
                                      <EditorIcon
                                        name={
                                          referenceKindIcon[
                                            issue.referenceType
                                          ] ?? "file-text"
                                        }
                                        size={12}
                                        className="shrink-0"
                                      />
                                      <span className="truncate">
                                        {healthReferenceLabel(
                                          issue.referenceType,
                                        )}
                                      </span>
                                    </span>
                                    <span
                                      className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium border ${
                                        issue.status === "broken"
                                          ? "border-destructive-border bg-destructive-surface text-destructive-surface-foreground"
                                          : "border-border bg-muted text-muted-foreground"
                                      }`}
                                    >
                                      {healthReasonLabel(
                                        issue.reason,
                                        context.locale,
                                      )}
                                    </span>
                                  </div>

                                  <div className="font-medium text-foreground break-words line-clamp-2">
                                    {targetLabel}
                                  </div>

                                  {excerpt && (
                                    <div className="text-xs text-muted-foreground break-words line-clamp-2">
                                      位于：「{excerpt}」
                                    </div>
                                  )}

                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5">
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="xs"
                                      className="h-auto px-1 py-0.5 text-xs text-primary hover:underline"
                                      onClick={() =>
                                        locateInOtherContext(context, issue)
                                      }
                                    >
                                      <ConsoleIcon name="search" size={12} />
                                      {context.kind === "revision"
                                        ? `查看修订 #${context.revision}`
                                        : issue.blockId
                                          ? `切到 ${context.locale} 并定位`
                                          : `切到 ${context.locale}`}
                                    </Button>
                                    {canOpenTarget && (
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="xs"
                                        className="h-auto px-1 py-0.5 text-xs text-primary hover:underline"
                                        onClick={() =>
                                          openTargetResource(
                                            issue.referenceType,
                                            issue.targetId,
                                            issue.anchor,
                                            context.locale,
                                          )
                                        }
                                      >
                                        <ConsoleIcon
                                          name="open_in_new"
                                          size={12}
                                        />
                                        打开目标
                                      </Button>
                                    )}
                                    {showIdToggle && (
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="xs"
                                        aria-expanded={idExpanded}
                                        onClick={() =>
                                          toggleRefIdDetails(issueKey)
                                        }
                                        className="ml-auto h-auto px-1 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:underline"
                                      >
                                        {idExpanded ? "收起 ID" : "ID"}
                                      </Button>
                                    )}
                                  </div>

                                  {showIdToggle && idExpanded && (
                                    <div className="space-y-1 border-t border-border/60 pt-1.5 text-xs text-muted-foreground">
                                      {issue.targetId &&
                                        issue.referenceType !==
                                          "external_link" && (
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="shrink-0">
                                              目标 ID
                                            </span>
                                            <CopyableId
                                              value={issue.targetId}
                                              label="目标 ID"
                                              truncate={{ head: 6, tail: 4 }}
                                            />
                                          </div>
                                        )}
                                      {issue.blockId && (
                                        <div className="flex items-center justify-between gap-2">
                                          <span className="shrink-0">
                                            所在块 ID
                                          </span>
                                          <CopyableId
                                            value={issue.blockId}
                                            label="块 ID"
                                            truncate={{ head: 6, tail: 4 }}
                                          />
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                        {context.issuesTruncated && (
                          <div className="text-xs text-warning-surface-foreground">
                            仅显示前 200 条，计数仍为完整结果。
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </TabsContent>
            </Tabs>

            <div className="pt-2 border-t border-border">
              <Button
                variant="ghost"
                size="xs"
                type="button"
                className="text-xs text-primary hover:underline"
                onClick={() => void historyOpen()}
              >
                查看修订历史 →
              </Button>
            </div>
          </div>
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
      {overlapSelection && (
        <AnnotationOverlapPicker
          hits={overlapSelection.hits}
          context={overlapSelection.context}
          threads={annotationThreads}
          onSelectThread={(threadId) => {
            const found = annotationThreads.find(
              (t) => t.threadId === threadId,
            );
            focusAnnotationThread(threadId, found?.status);
          }}
          onClose={() => setOverlapSelection(null)}
        />
      )}
      {modal === "submit" && (
        <ModalDialog
          label="提交精确修订审核"
          title="提交精确修订审核"
          layout="panel"
          size="md"
          onClose={() => setModal(null)}
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => setModal(null)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="default"
                onClick={() => {
                  setModal(null);
                  void run(async () => {
                    await s.submit();
                    onDocumentMutated?.();
                  });
                }}
              >
                确认提交审核
              </Button>
            </>
          }
        >
          <p className="text-[13px] leading-relaxed text-foreground">
            确认后保存当前草稿，创建不可变修订，并以该精确修订作为审核目标。批准后由站点单独发布。
          </p>
          {reviewIntent && (
            <Alert variant="warning">
              <ConsoleIcon name="warning" size={16} />
              <AlertDescription data-testid="governance-review-intent">
                本次复核发起自内容治理清单：确认后会保存当前草稿、冻结精确修订并提交审核；不创建工单，也不会自动下线或改变当前线上
                Publication。
              </AlertDescription>
            </Alert>
          )}
          <div className="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-sm font-semibold text-foreground">
            {s.draft.title} · {d.locale}
          </div>
        </ModalDialog>
      )}
      {modal === "archive" && (
        <ModalDialog
          label="归档当前语言文档"
          title="归档当前语言文档"
          layout="panel"
          size="md"
          onClose={() => setModal(null)}
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => setModal(null)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={() => {
                  setModal(null);
                  void run(async () => {
                    await s.archive();
                    onDocumentMutated?.();
                  });
                }}
              >
                确认归档
              </Button>
            </>
          }
        >
          <p className="text-[13px] leading-relaxed text-foreground">
            归档 {d.locale}{" "}
            后冻结编辑与提审，历史修订保留。文档在空间树中的节点结构保持不变。
          </p>
        </ModalDialog>
      )}
      <RevisionHistoryModal
        open={modal === "history"}
        title={`修订历史（${d.locale}）`}
        error={historyError}
        onRetry={() => void historyOpen()}
        items={revisions.map((r) => ({
          revision: r.revision,
          title: r.title,
          subtitle: `来源草稿: ${r.sourceWorkingCopyVersion}`,
          badges: [
            ...(s.approvedRevision === r.revision
              ? [{ label: "当前批准指针", tone: "success" as const }]
              : []),
            ...(s.reviewRevision === r.revision
              ? [{ label: "待审目标", tone: "warning" as const, dot: true }]
              : []),
          ],
        }))}
        emptyDescription="暂无加载的不可变修订。保存草稿不会生成修订。"
        onSelectDiff={(revision) => {
          setSelectedReviewKind("revision");
          setSelectedReviewRev(revision);
          setSelectedBaseRev(undefined);
          // Explicit diff: the 审阅差异 entry always opens the
          // diff view, even right after a 查看全文 click.
          setSelectedReviewView("diff");
          setModal(null);
          setViewMode("review");
        }}
        onSelectFull={(revision) => {
          setSelectedReviewKind("revision");
          setSelectedReviewRev(revision);
          setSelectedBaseRev(undefined);
          setSelectedReviewView("full");
          setModal(null);
          setViewMode("review");
        }}
        renderItemActions={(item) => (
          <DocumentExportMenu
            projectId={s.snapshot.document.projectId}
            documentId={d.documentId}
            documentTitle={item.title || s.draft.title || d.title}
            locale={d.locale}
            source="revision"
            revision={item.revision}
            disabled={s.offline}
            demo={s.service.demo}
            variant="outline"
            size="xs"
            label="导出"
            testId={`revision-export-menu-${item.revision}`}
            ariaLabel={`导出修订 #${item.revision}`}
          />
        )}
        canRestore={s.canRestoreRevision}
        restoreDisabledReason={
          s.snapshot.frozen
            ? "当前文档、空间或项目已归档冻结，无法还原草稿。"
            : !s.snapshot.actions.includes("edit")
              ? "当前账号只有只读权限，无法修改草稿。"
              : s.offline
                ? "当前处于离线状态，联网后才可还原草稿。"
                : s.recoveryPending
                  ? "请先处理本地未保存缓存，再还原历史修订。"
                  : s.conflict || s.blocked
                    ? "请先比较并解决当前草稿冲突，再还原历史修订。"
                    : s.busy || s.pendingOperation
                      ? "当前有操作正在进行，请稍候。"
                      : undefined
        }
        restoringRevision={
          restoreBusy ? (restoreTarget?.revision ?? null) : null
        }
        onRestoreRevision={(revNum) => {
          const found = revisions.find((r) => r.revision === revNum) ?? null;
          if (!found) return;
          setRestoreError("");
          setRestoreTarget(found);
        }}
        onClose={() => setModal(null)}
      />
      <RestoreRevisionDialog
        open={restoreTarget !== null}
        revision={restoreTarget?.revision ?? null}
        revisionTitle={restoreTarget?.title ?? null}
        dirty={s.dirty}
        busy={restoreBusy}
        error={restoreError}
        extraNote="仅恢复标题、受众与正文内容，不影响 Slug、负责人或目录位置。"
        onConfirm={async () => {
          if (!restoreTarget || restoreBusy) return;
          const target = restoreTarget;
          setRestoreBusy(true);
          setRestoreError("");
          try {
            await s.restoreFromRevision(target);
            latestValueRef.current = s.content();
            setResetGeneration((g) => g + 1);
            setRestoreTarget(null);
            setModal(null);
            onDocumentMutated?.();
            refresh();
            toast.success(
              `已将修订 #${target.revision} 还原为当前草稿（未生成新修订）。`,
            );
          } catch (err) {
            setRestoreError(formatRestoreRevisionError(err));
            refresh();
          } finally {
            setRestoreBusy(false);
          }
        }}
        onClose={() => {
          if (!restoreBusy) {
            setRestoreTarget(null);
            setRestoreError("");
          }
        }}
      />
      {modal === "compare" && (
        <DraftComparison
          session={s}
          status={comparison}
          previewHost={previewHost}
          onClose={() => setModal(null)}
          onDiscard={discard}
          onSave={() => setReplaceServerConfirmOpen(true)}
        />
      )}
      {modal === "add_variant" && (
        <AddLocaleVariantModal
          document={s.snapshot.document}
          currentLocale={d.locale}
          editorService={s.service}
          aiAuthoringEnabled={aiAuthoringEnabled}
          frozen={s.snapshot.frozen}
          onClose={() => setModal(null)}
          onCreated={(newLocale) => {
            setModal(null);
            onDocumentMutated?.();
            onSwitchLocale?.(newLocale);
          }}
        />
      )}
      {modal === "document_ai" && (
        <DocumentAiModal
          projectId={projectId}
          documentId={d.documentId}
          locale={d.locale}
          title={s.draft.title}
          currentContent={kdocRef.current?.getJSON() ?? s.content()}
          initialAction={documentAiAction}
          frozen={s.snapshot.frozen}
          offline={s.offline}
          blocked={s.blocked}
          aiService={aiService}
          projectAiSettings={projectAiSettings}
          orgAiSettings={orgAiSettings}
          assetService={assetService}
          previewHost={previewHost}
          onApply={(kdocPreview, mode) => {
            const applied =
              mode === "replace"
                ? (kdocRef.current?.replaceKdocDocument(kdocPreview) ?? false)
                : (kdocRef.current?.appendKdocDocument(kdocPreview) ?? false);
            if (!applied) {
              const converted = kdocToTiptap(kdocPreview);
              if (converted.ok) {
                const nextContent =
                  mode === "append"
                    ? {
                        type: "doc",
                        content: [
                          ...(latestValueRef.current.content ?? []),
                          ...(converted.value.content ?? []),
                        ],
                      }
                    : converted.value;
                latestValueRef.current = nextContent;
                try {
                  s.change(s.draft.title, nextContent);
                } catch {
                  /* report inline */
                }
                setResetGeneration((g) => g + 1);
              }
            }
            setModal(null);
            refresh();
          }}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "generate_faq" && canDocumentAi && (
        <GenerateFaqDraftsModal
          projectId={projectId}
          defaultLocale={d.locale}
          initialSourceDocuments={[
            {
              id: d.documentId,
              title: s.draft.title || d.title || d.documentId,
              locales: s.snapshot.document.variants
                .filter((v) => v.editorialState !== "archived")
                .map((v) => v.locale),
              hasApprovedRevision: s.approvedRevision !== null,
            },
          ]}
          allowDocumentPicker={false}
          aiCrossEntityService={aiCrossEntityService}
          faqService={faqService}
          documentService={documentService}
          fallbackFocusElement={
            faqModalOrigin === "more_menu"
              ? moreMenuTriggerRef.current
              : aiMenuTriggerRef.current
          }
          onClose={() => setModal(null)}
          onNavigateFaqList={() => {
            window.location.hash = `/projects/${encodeURIComponent(projectId)}/faq${s.service.demo ? "?demo=fixture" : ""}`;
          }}
          onNavigateFaqEditor={(faqId, faqLocale) => {
            window.location.hash = `/projects/${encodeURIComponent(projectId)}/faq?faqId=${encodeURIComponent(faqId)}&locale=${encodeURIComponent(faqLocale)}${s.service.demo ? "&demo=fixture" : ""}`;
          }}
        />
      )}
      {modal === "translate_variant" && (
        <VariantTranslationModal
          document={s.snapshot.document}
          currentLocale={d.locale}
          currentDraft={{
            title: s.draft.title,
            audience: s.draft.audience,
            body: s.draft.body,
            expectedApprovedRevision: s.draft.expectedApprovedRevision ?? null,
          }}
          currentDraftEtag={s.snapshot.draft.etag}
          dirty={s.dirty}
          frozen={s.snapshot.frozen}
          aiService={aiService}
          assetService={assetService}
          previewHost={previewHost}
          initialJob={translationJob}
          onClose={() => setModal(null)}
          onJobUpdated={(nextJob) => {
            if (nextJob && nextJob.jobId !== dismissedFailedJobId) {
              setDismissedFailedJobId(null);
            }
            setTranslationJob(nextJob);
          }}
          onRefreshDraftBasis={async () => {
            const fresh = await s.service.load(
              d.documentId,
              d.locale,
              projectId,
            );
            return {
              draft: {
                title: fresh.draft.value.title,
                audience: fresh.draft.value.audience,
                body: fresh.draft.value.body,
                expectedApprovedRevision:
                  fresh.draft.value.approvedRevision ?? null,
              },
              etag: fresh.draft.etag,
              frozen: fresh.frozen,
            };
          }}
          onApplied={() => {
            setModal(null);
            setTranslationJob(null);
            s.discardLocalCache();
            onDocumentMutated?.();
            onReload();
          }}
        />
      )}
      {modal === "import_overwrite" &&
        canImportFromEditorActions(s.snapshot.actions) &&
        !s.snapshot.frozen && (
          <ImportOverwriteModal
            projectId={s.snapshot.document.projectId}
            documentId={d.documentId}
            documentTitle={s.draft.title || d.title || d.locale}
            locale={d.locale}
            currentDraft={s.draft}
            dirty={s.dirty}
            demo={s.service.demo}
            assetService={assetService}
            previewHost={previewHost}
            fallbackFocusElement={moreMenuTriggerRef.current}
            onClose={() => setModal(null)}
            onApplied={() => {
              setModal(null);
              s.dirty = false;
              try {
                s.discardLocalCache();
              } catch {
                /* ignore */
              }
              onDocumentMutated?.();
              onReload();
            }}
            onReloadServerDraft={() => {
              setModal(null);
              s.dirty = false;
              try {
                s.discardLocalCache();
              } catch {
                /* ignore */
              }
              onReload();
            }}
          />
        )}
      {modal === "duplicate" && (
        <DuplicateDocumentModal
          projectId={s.snapshot.document.projectId}
          documentId={s.snapshot.document.documentId}
          sourceTitle={s.draft.title || d.locale}
          sourceSpaceId={s.snapshot.document.spaceId}
          sourceParentNodeId={s.snapshot.document.parentNodeId}
          currentLocale={d.locale}
          variantLocales={s.snapshot.document.variants.map((v) => v.locale)}
          editorService={s.service}
          spaceService={spaceService}
          writableSpaces={writableSpaces}
          onClose={() => setModal(null)}
          onDuplicated={(created) => {
            setModal(null);
            onDocumentMutated?.();
            if (onDuplicated) {
              onDuplicated(created);
              return;
            }
            const nextLocale =
              created.variants.find((v) => v.locale === d.locale)?.locale ??
              created.variants[0]?.locale ??
              d.locale;
            window.location.hash = buildSpaceDocHash({
              projectId: created.projectId,
              spaceId: created.spaceId,
              documentId: created.documentId,
              locale: nextLocale,
              demo: s.service.demo ? "editor" : false,
            });
          }}
        />
      )}
      {modal === "delete_document" && (
        <DeleteDocumentModal
          open
          documentId={d.documentId}
          documentTitle={s.draft.title || d.locale}
          slug={s.snapshot.document.slug}
          locales={s.snapshot.document.variants.map((v) => v.locale)}
          hasHistory={s.snapshot.document.variants.some(
            (v) => v.approvedRevision !== null || v.reviewRevision !== null,
          )}
          etag={s.snapshot.documentEtag}
          loadLatestEtag={async () => {
            const latest = await s.service.getDocument(d.documentId);
            s.snapshot.document = latest.value;
            s.snapshot.documentEtag = latest.etag;
            return latest.etag;
          }}
          trashService={trashService}
          fallbackFocusElement={moreMenuTriggerRef.current}
          onClose={() => setModal(null)}
          onDeleted={(result, strategy) => {
            setModal(null);
            s.dirty = false;
            try {
              s.discardLocalCache();
            } catch {
              /* ignore */
            }
            toast.success(`已将文档「${s.draft.title || d.locale}」移入回收站`);
            onDocumentMutated?.();
            if (onDocumentDeleted) {
              onDocumentDeleted(d.documentId, result, strategy);
            } else {
              window.location.hash = `/projects/${encodeURIComponent(s.snapshot.document.projectId)}/spaces/${encodeURIComponent(s.snapshot.document.spaceId)}`;
            }
          }}
        />
      )}
      {deleteVariantTarget && (
        <DeleteVariantModal
          open
          entityKind="document"
          entityTitle={deleteVariantTarget.title || s.draft.title}
          locale={deleteVariantTarget.locale}
          editorialState={deleteVariantTarget.editorialState}
          approvedRevision={deleteVariantTarget.approvedRevision}
          reviewRevision={deleteVariantTarget.reviewRevision}
          isDefaultLocale={
            Boolean(s.snapshot.projectDefaultLocale) &&
            deleteVariantTarget.locale === s.snapshot.projectDefaultLocale
          }
          onClose={() => setDeleteVariantTarget(null)}
          onConfirm={async () => {
            const targetLoc = deleteVariantTarget.locale;
            const updated = await trashService.deleteDocumentVariant(
              d.documentId,
              targetLoc,
              s.snapshot.documentEtag,
            );
            s.snapshot.document = updated.value;
            if (updated.etag) {
              s.snapshot.documentEtag = updated.etag;
            }
            setDeleteVariantTarget(null);
            onDocumentMutated?.();
            toast.success(`已将语言变体 ${targetLoc} 移入回收站`);
            if (targetLoc === d.locale) {
              const fallback = pickFallbackLocaleAfterDelete(
                updated.value.variants.map((v) => v.locale),
                s.snapshot.projectDefaultLocale,
              );
              if (fallback) {
                s.dirty = false;
                try {
                  s.discardLocalCache();
                } catch {
                  /* ignore */
                }
                onForceSwitchLocale?.(fallback);
              }
            } else {
              refresh();
            }
          }}
        />
      )}
      <PurgeConfirmDialog
        open={purgeDeletedVariantTarget !== null}
        itemName={
          purgeDeletedVariantTarget
            ? `${purgeDeletedVariantTarget.title} (${purgeDeletedVariantTarget.locale})`
            : ""
        }
        itemTypeLabel="语言变体"
        busy={purgeVariantBusy}
        error={purgeVariantError}
        onCancel={() => {
          if (!purgeVariantBusy) setPurgeDeletedVariantTarget(null);
        }}
        onConfirm={async () => {
          if (!purgeDeletedVariantTarget || purgeVariantBusy) return;
          setPurgeVariantBusy(true);
          setPurgeVariantError(null);
          try {
            await trashService.purgeDocumentVariant(
              d.documentId,
              purgeDeletedVariantTarget.locale,
              s.snapshot.documentEtag,
            );
            const refreshed = await s.service.getDocument(d.documentId);
            s.snapshot.document = refreshed.value;
            s.snapshot.documentEtag = refreshed.etag;
            const loc = purgeDeletedVariantTarget.locale;
            setPurgeDeletedVariantTarget(null);
            refresh();
            onDocumentMutated?.();
            toast.success(`已彻底删除语言变体 ${loc}`);
          } catch (err) {
            setPurgeVariantError(
              err instanceof Error ? err.message : "彻底删除语言变体失败",
            );
          } finally {
            setPurgeVariantBusy(false);
          }
        }}
      />
      {modal === "edit_reference" &&
        selectedRef &&
        (() => {
          const title = `编辑引用 · ${
            selectedRef.type === "image"
              ? "图片 Asset"
              : selectedRef.type === "snippetRef"
                ? "复用片段"
                : selectedRef.type
          }`;
          return (
            <ModalDialog
              label={title}
              title={title}
              layout="panel"
              size="md"
              flushBody
              onClose={() => {
                setModal(null);
                setSelectedRef(null);
              }}
            >
              <EditReferenceForm
                key={
                  selectedRef.id ??
                  selectedRef.assetId ??
                  selectedRef.snippetId ??
                  "ref"
                }
                selectedRef={selectedRef}
                snippetApproved={snippetApproved}
                onReplaceAsset={() => {
                  setModal(null);
                  setAssetPickerMode("replace");
                }}
                onCancel={() => {
                  setModal(null);
                  setSelectedRef(null);
                }}
                onSubmitImage={(altText) => {
                  if (typeof selectedRef.id === "string") {
                    kdocRef.current?.replaceAsset(
                      selectedRef.id,
                      selectedRef.assetId ?? "",
                      altText,
                    );
                  }
                  setModal(null);
                  setSelectedRef(null);
                }}
                onSubmitSnippet={(revision) => {
                  kdocRef.current?.updateSnippetRevision(
                    selectedRef.id,
                    revision,
                  );
                  setModal(null);
                  setSelectedRef(null);
                }}
              />
            </ModalDialog>
          );
        })()}
      {inlineLinks.picker}
      {referencePicker && !disabled && (
        <DocumentReferencePicker
          service={s.service}
          projectId={projectId}
          locale={d.locale}
          source={s.snapshot.document}
          sourceSpaceName={s.snapshot.spaceName}
          currentDocument={{
            documentId: s.snapshot.document.documentId,
            title: s.draft.title,
            locale: d.locale,
            spaceName: s.snapshot.spaceName,
            body: latestValueRef.current,
          }}
          previewHost={previewHost}
          replacing={Boolean(referencePicker.referenceId)}
          onClose={() => setReferencePicker(null)}
          onPick={(documentId, blockId) => {
            // Block references always name an excerpt block; only inline links
            // accept the whole-document target and never reach this picker.
            if (!blockId) return;
            if (referencePicker.referenceId)
              kdocRef.current?.changeDocumentRef(referencePicker.referenceId, {
                documentId,
                blockId,
              });
            else kdocRef.current?.insertDocumentRef(documentId, blockId);
            setReferencePicker(null);
          }}
        />
      )}
      {snippetPickerOpen && !disabled && !previewMode && (
        <SnippetPickerModal
          projectId={s.snapshot.document.projectId}
          locale={d.locale}
          snippetService={snippetService}
          assetService={assetService}
          allowLinkedRef
          onInsertCopy={(body, meta) => {
            const res = kdocRef.current?.insertSnippetCopy(body);
            setSnippetPickerOpen(false);
            if (res?.inserted) {
              setSnippetNotice(
                `已将「${meta.snippetName}」作为可编辑内容插入，可按 Cmd/Ctrl+Z 撤销。`,
              );
              toast.success(`已插入可编辑内容「${meta.snippetName}」`);
            } else if (res?.error) {
              setSnippetNotice(res.error);
            }
          }}
          onInsertRef={(snippetId, revision, meta) => {
            kdocRef.current?.insertSnippetRef(snippetId, revision);
            setSnippetPickerOpen(false);
            toast.success(`已关联引用「${meta.snippetName}」修订 #${revision}`);
          }}
          onClose={() => setSnippetPickerOpen(false)}
        />
      )}
      {referenceLocales && (
        <ModalDialog
          label="选择目标文档语言"
          title="选择目标文档语言"
          layout="panel"
          size="md"
          onClose={() => setReferenceLocales(null)}
          footer={
            <Button
              variant="outline"
              type="button"
              onClick={() => setReferenceLocales(null)}
            >
              取消
            </Button>
          }
        >
          <p className="text-[13px] leading-relaxed text-foreground">
            目标文档缺少 {referenceLocales.requestedLocale}{" "}
            语言版本。请选择要打开的已有语言版本：
          </p>
          <div className="flex flex-wrap gap-2">
            {referenceLocales.locales.map((locale) => (
              <Button
                variant="outline"
                size="sm"
                key={locale}
                type="button"
                onClick={() => {
                  setReferenceLocales(null);
                  void openReference(
                    referenceLocales.documentId,
                    undefined,
                    locale,
                  );
                }}
              >
                {locale}
              </Button>
            ))}
          </div>
        </ModalDialog>
      )}
      {assetPickerMode && (
        <AssetPickerModal
          projectId={s.snapshot.document.projectId}
          assetService={assetService}
          mode={assetPickerMode.includes("attachment") ? "attachment" : "image"}
          initialAssetId={
            assetPickerMode === "replace" ||
            assetPickerMode === "replace-attachment"
              ? selectedRef?.assetId
              : undefined
          }
          initialAltText={
            assetPickerMode === "replace" ? selectedRef?.altText : undefined
          }
          onSelect={handleAssetPicked}
          onClose={() => setAssetPickerMode(null)}
        />
      )}
      <ConfirmAction
        open={discardConfirmOpen}
        onOpenChange={setDiscardConfirmOpen}
        title="丢弃本地修改并重新加载？"
        description="确认丢弃本地未保存输入和所选恢复缓存？此操作不可撤销。建议先复制需要保留的内容。"
        confirmLabel="丢弃并重新加载"
        cancelLabel="取消"
        confirmVariant="destructive"
        onConfirm={confirmDiscard}
      />
      <ConfirmAction
        open={replaceServerConfirmOpen}
        onOpenChange={setReplaceServerConfirmOpen}
        title="用本地内容替换服务器草稿？"
        description="已核对差异，确认使用本地完整内容替换所比较的服务器草稿？保存 WorkingCopy 不会生成修订（Revision）。"
        confirmLabel="确认替换服务器草稿"
        cancelLabel="取消"
        confirmVariant="default"
        onConfirm={() => {
          setReplaceServerConfirmOpen(false);
          void run(async () => {
            await s.saveCompared();
            setModal(null);
          });
        }}
      />
      <ConfirmAction
        open={pendingLeaveHash !== null}
        onOpenChange={(open) => {
          if (!open) setPendingLeaveHash(null);
        }}
        title="离开当前编辑页面？"
        description="草稿尚未保存或操作结果待确认，离开后未保存更改可能丢失。建议先保存或复制本地内容。"
        confirmLabel="确定离开"
        cancelLabel="留在当前页"
        confirmVariant="destructive"
        onConfirm={() => {
          const target = pendingLeaveHash;
          setPendingLeaveHash(null);
          if (target) {
            allowLeaveRef.current = true;
            window.location.hash = target;
          }
        }}
      />
      {drawingHost.drawingModal}
    </div>
  );
}

function EditReferenceForm({
  selectedRef,
  snippetApproved,
  onReplaceAsset,
  onCancel,
  onSubmitImage,
  onSubmitSnippet,
}: {
  selectedRef: {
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
  snippetApproved: Record<string, number[] | null>;
  onReplaceAsset: () => void;
  onCancel: () => void;
  onSubmitImage: (altText: string | undefined) => void;
  onSubmitSnippet: (revision: number) => void;
}) {
  const [altChoice, setAltChoice] = useState<"omit" | "empty" | "custom">(() =>
    selectedRef.altText === undefined
      ? "omit"
      : selectedRef.altText === ""
        ? "empty"
        : "custom",
  );
  const [altCustom, setAltCustom] = useState(selectedRef.altText ?? "");
  const approved = selectedRef.snippetId
    ? snippetApproved[selectedRef.snippetId]
    : undefined;
  const pinned = selectedRef.revision ?? 1;
  const [revisionValue, setRevisionValue] = useState<string>(() =>
    approved && approved.length > 0
      ? approved.includes(pinned)
        ? String(pinned)
        : "__unapproved"
      : String(pinned),
  );

  return (
    <form
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      onSubmit={(e) => {
        e.preventDefault();
        if (selectedRef.type === "image") {
          const altText =
            altChoice === "omit"
              ? undefined
              : altChoice === "empty"
                ? ""
                : altCustom;
          onSubmitImage(altText);
        } else if (selectedRef.type === "snippetRef") {
          const parsed = parseInt(revisionValue, 10);
          const rev = Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : 1;
          onSubmitSnippet(rev);
        }
      }}
    >
      <DialogBody className="text-[13px]">
        <div className="font-mono text-xs p-2.5 bg-muted rounded-lg border border-border text-foreground">
          ID:{" "}
          {selectedRef.assetId ??
            selectedRef.snippetId ??
            selectedRef.documentId ??
            (selectedRef.apiDefinitionId
              ? `${selectedRef.apiDefinitionId}/${selectedRef.operationId}`
              : selectedRef.provider
                ? `${selectedRef.provider}:${selectedRef.resourceId}`
                : selectedRef.id)}
        </div>
        {selectedRef.type === "image" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="font-medium block text-foreground">
                AltText 语义
              </label>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                onClick={onReplaceAsset}
                className="text-xs text-primary hover:underline"
              >
                从素材库更换图片…
              </Button>
            </div>
            <RadioGroup
              value={altChoice}
              onValueChange={(value) =>
                setAltChoice(value as "omit" | "empty" | "custom")
              }
              className="gap-1.5"
            >
              <label className="flex items-center space-x-2 text-foreground">
                <RadioGroupItem value="omit" id="edit-ref-alt-omit" />
                <span>继承素材默认值 (省略 altText)</span>
              </label>
              <label className="flex items-center space-x-2 text-foreground">
                <RadioGroupItem value="empty" id="edit-ref-alt-empty" />
                <span>显式空字符串 (装饰性图片，屏幕阅读器忽略)</span>
              </label>
              <label className="flex items-center space-x-2 text-foreground">
                <RadioGroupItem value="custom" id="edit-ref-alt-custom" />
                <span>当前上下文覆写</span>
              </label>
            </RadioGroup>
            <Input
              value={altCustom}
              onChange={(e) => setAltCustom(e.target.value)}
              placeholder="输入覆写的 AltText"
              className="mt-1"
            />
          </div>
        )}
        {selectedRef.type === "snippetRef" && (
          <div className="space-y-2">
            <label className="font-medium block text-foreground">
              固定已批准修订（仅允许精确已批准修订）
            </label>
            {approved && approved.length > 0 ? (
              <Select value={revisionValue} onValueChange={setRevisionValue}>
                <SelectTrigger
                  aria-label="固定已批准修订号"
                  className="w-full bg-surface text-[13px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {!approved.includes(pinned) && (
                    <SelectItem value="__unapproved" disabled>
                      #{pinned} (未批准或不存在，须重新选择)
                    </SelectItem>
                  )}
                  {approved.map((rev) => (
                    <SelectItem key={rev} value={String(rev)}>
                      修订 #{rev}
                      {rev === Math.max(...approved) ? " (最新已批准)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                type="number"
                min="1"
                step="1"
                required
                value={revisionValue}
                onChange={(e) => setRevisionValue(e.target.value)}
                aria-label="固定已批准修订号"
              />
            )}
            <p className="text-xs text-muted-foreground">
              显式升级只改消费者草稿并重新提审，不改写源 Snippet；无 latest
              浮动引用。
            </p>
          </div>
        )}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" variant="default">
          保存引用
        </Button>
      </DialogFooter>
    </form>
  );
}
