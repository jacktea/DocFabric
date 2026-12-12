import type {
  Dispatch,
  MutableRefObject,
  RefObject,
  SetStateAction,
} from "react";
import type { JSONContent } from "@tiptap/core";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  toast,
} from "@docfabric/ui";
import type { DocumentAnnotationThread } from "../../../services/annotationService.ts";
import type {
  AnnotationClickHit,
  AnnotationSelectContext,
  KdocAiAction,
  KdocEditorHandle,
} from "@docfabric/kdoc-editor";
import type { KdocPreviewHostRef } from "@docfabric/kdoc-editor/core";
import type { Revision } from "../../../services/editorService.ts";
import type { EditorSession } from "../../../editor/editorSession.ts";
import type {
  AiJob,
  AiService,
  OrganizationAiSettings,
  ProjectAiSettings,
} from "../../../services/aiService.ts";
import type { AiCrossEntityService } from "../../../services/aiCrossEntityService.ts";
import type { AssetService } from "../../../services/assetService.ts";
import type { AssetPickerResult } from "../../assets/AssetPickerModal.tsx";
import type { SnippetService } from "../../../services/snippetService.ts";
import type { DocumentService } from "../../../services/documentService.ts";
import type { FaqService } from "../../../services/faqService.ts";
import type { SpaceService } from "../../../services/spaceService.ts";
import type {
  ChildrenDeletionStrategy,
  DeleteDocumentResult,
  DeletedDocumentVariantSummary,
  TrashService,
} from "../../../services/trashService.ts";
import type { SpaceItem } from "../../../types.ts";
import type { useDrawingEditorHost } from "../useDrawingEditorHost.tsx";
import type { useInlineDocumentLinks } from "../useInlineDocumentLinks.tsx";
import { AddLocaleVariantModal } from "../AddLocaleVariantModal.tsx";
import { AssetPickerModal } from "../../assets/AssetPickerModal.tsx";
import { DeleteDocumentModal } from "../../trash/DeleteDocumentModal.tsx";
import { DeleteVariantModal } from "../../trash/DeleteVariantModal.tsx";
import { DocumentAiModal } from "../DocumentAiModal.tsx";
import { DocumentExportMenu } from "../../transfer/DocumentExportMenu.tsx";
import { DocumentReferencePicker } from "../DocumentReferencePicker.tsx";
import { DraftComparison } from "../DraftComparison.tsx";
import { DuplicateDocumentModal } from "../DuplicateDocumentModal.tsx";
import { EditReferenceForm } from "./EditReferenceForm.tsx";
import { GenerateFaqDraftsModal } from "../../ai/GenerateFaqDraftsModal.tsx";
import { ImportOverwriteModal } from "../../transfer/ImportOverwriteModal.tsx";
import { PurgeConfirmDialog } from "../../trash/TrashConfirmDialogs.tsx";
import { RestoreRevisionDialog } from "../RestoreRevisionDialog.tsx";
import { RevisionHistoryModal } from "../RevisionHistoryModal.tsx";
import { SnippetPickerModal } from "../../snippets/SnippetPickerModal.tsx";
import { VariantTranslationModal } from "../VariantTranslationModal.tsx";
import { AnnotationOverlapPicker } from "../../annotations/index.ts";
import { ConfirmAction, ModalDialog } from "../../patterns/index.ts";
import { buildSpaceDocHash } from "../../../utils/projectRoutes.ts";
import { canImportFromEditorActions } from "../../transfer/importWizardModel.ts";
import { formatRestoreRevisionError } from "../../../editor/restoreRevision.ts";
import { pickFallbackLocaleAfterDelete } from "../../trash/trashFormatters.ts";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import type {
  DeleteVariantTarget,
  EditorModalKind,
  SelectedReference,
} from "./DocumentPropertiesPanel.tsx";

export type EditorOverlaysProps = {
  s: EditorSession;
  d: EditorSession["snapshot"]["draft"]["value"];
  projectId: string;
  previewMode: boolean;
  disabled: boolean;
  reviewIntent: boolean;
  writableSpaces?: SpaceItem[];
  modal: EditorModalKind | null;
  setModal: Dispatch<SetStateAction<EditorModalKind | null>>;
  overlapSelection: {
    hits: readonly AnnotationClickHit[];
    context: AnnotationSelectContext;
  } | null;
  setOverlapSelection: Dispatch<
    SetStateAction<{
      hits: readonly AnnotationClickHit[];
      context: AnnotationSelectContext;
    } | null>
  >;
  annotationThreads: DocumentAnnotationThread[];
  focusAnnotationThread: (
    threadId: string,
    status?: "open" | "resolved",
  ) => void;
  restoreTarget: Revision | null;
  setRestoreTarget: Dispatch<SetStateAction<Revision | null>>;
  restoreBusy: boolean;
  setRestoreBusy: Dispatch<SetStateAction<boolean>>;
  restoreError: string;
  setRestoreError: Dispatch<SetStateAction<string>>;
  revisions: Revision[];
  historyError: string;
  historyOpen: () => Promise<void>;
  comparison: string;
  setSelectedReviewKind: Dispatch<SetStateAction<"revision" | "draft">>;
  setSelectedReviewRev: Dispatch<SetStateAction<number | undefined>>;
  setSelectedBaseRev: Dispatch<SetStateAction<number | undefined>>;
  setSelectedReviewView: Dispatch<SetStateAction<"full" | "diff">>;
  setViewMode: Dispatch<SetStateAction<"editor" | "review">>;
  deleteVariantTarget: DeleteVariantTarget | null;
  setDeleteVariantTarget: Dispatch<SetStateAction<DeleteVariantTarget | null>>;
  purgeDeletedVariantTarget: DeletedDocumentVariantSummary | null;
  setPurgeDeletedVariantTarget: Dispatch<
    SetStateAction<DeletedDocumentVariantSummary | null>
  >;
  purgeVariantBusy: boolean;
  setPurgeVariantBusy: Dispatch<SetStateAction<boolean>>;
  purgeVariantError: string | null;
  setPurgeVariantError: Dispatch<SetStateAction<string | null>>;
  refresh: () => void;
  onForceSwitchLocale?: (locale: string) => void;
  onSwitchLocale?: (locale: string) => void;
  onDocumentMutated?: () => void;
  onDocumentDeleted?: (
    documentId: string,
    result: DeleteDocumentResult,
    strategy: ChildrenDeletionStrategy,
  ) => void;
  onDuplicated?: (created: EditorSession["snapshot"]["document"]) => void;
  onReload: () => void;
  trashService: TrashService;
  snippetService: SnippetService;
  spaceService: SpaceService;
  faqService: FaqService;
  documentService: DocumentService;
  assetService: AssetService;
  aiService: AiService;
  aiCrossEntityService: AiCrossEntityService;
  projectAiSettings: ProjectAiSettings | null;
  orgAiSettings?: OrganizationAiSettings | null;
  aiAuthoringEnabled: boolean;
  canDocumentAi: boolean;
  documentAiAction: KdocAiAction;
  setTranslationJob: Dispatch<SetStateAction<AiJob | null>>;
  translationJob: AiJob | null;
  dismissedFailedJobId: string | null;
  setDismissedFailedJobId: Dispatch<SetStateAction<string | null>>;
  faqModalOrigin: "ai_menu" | "more_menu";
  setSnippetPickerOpen: Dispatch<SetStateAction<boolean>>;
  snippetPickerOpen: boolean;
  snippetNotice: string;
  setSnippetPickernotice?: never;
  setReferencePicker: Dispatch<SetStateAction<{ referenceId?: string } | null>>;
  referencePicker: { referenceId?: string } | null;
  setReferenceLocales: Dispatch<
    SetStateAction<{
      documentId: string;
      requestedLocale: string;
      locales: string[];
    } | null>
  >;
  referenceLocales: {
    documentId: string;
    requestedLocale: string;
    locales: string[];
  } | null;
  assetPickerMode:
    "insert" | "replace" | "insert-attachment" | "replace-attachment" | null;
  setAssetPickerMode: Dispatch<
    SetStateAction<
      "insert" | "replace" | "insert-attachment" | "replace-attachment" | null
    >
  >;
  selectedRef: SelectedReference | null;
  setSelectedRef: Dispatch<SetStateAction<SelectedReference | null>>;
  snippetApproved: Record<string, number[] | null>;
  handleAssetPicked: (result: AssetPickerResult) => void;
  openReference: (
    documentId: string,
    blockId?: string,
    locale?: string,
  ) => Promise<void>;
  inlineLinks: ReturnType<typeof useInlineDocumentLinks>;
  drawingHost: ReturnType<typeof useDrawingEditorHost>;
  kdocRef: RefObject<KdocEditorHandle | null>;
  latestValueRef: MutableRefObject<JSONContent>;
  allowLeaveRef: MutableRefObject<boolean>;
  aiMenuTriggerRef: MutableRefObject<HTMLButtonElement | null>;
  moreMenuTriggerRef: MutableRefObject<HTMLButtonElement | null>;
  previewHost: KdocPreviewHostRef;
  setResetGeneration: Dispatch<SetStateAction<number>>;
  setSnippetNotice: Dispatch<SetStateAction<string>>;
  discardConfirmOpen: boolean;
  setDiscardConfirmOpen: Dispatch<SetStateAction<boolean>>;
  replaceServerConfirmOpen: boolean;
  setReplaceServerConfirmOpen: Dispatch<SetStateAction<boolean>>;
  pendingLeaveHash: string | null;
  setPendingLeaveHash: Dispatch<SetStateAction<string | null>>;
  discard: () => void;
  confirmDiscard: () => void;
  run: (operation: () => Promise<unknown>) => Promise<void>;
};

export function EditorOverlays(props: EditorOverlaysProps) {
  const {
    s,
    d,
    projectId,
    previewMode,
    disabled,
    reviewIntent,
    writableSpaces,
    modal,
    setModal,
    overlapSelection,
    setOverlapSelection,
    annotationThreads,
    focusAnnotationThread,
    restoreTarget,
    setRestoreTarget,
    restoreBusy,
    setRestoreBusy,
    restoreError,
    setRestoreError,
    revisions,
    historyError,
    historyOpen,
    comparison,
    setSelectedReviewKind,
    setSelectedReviewRev,
    setSelectedBaseRev,
    setSelectedReviewView,
    setViewMode,
    deleteVariantTarget,
    setDeleteVariantTarget,
    purgeDeletedVariantTarget,
    setPurgeDeletedVariantTarget,
    purgeVariantBusy,
    setPurgeVariantBusy,
    purgeVariantError,
    setPurgeVariantError,
    refresh,
    onForceSwitchLocale,
    onSwitchLocale,
    onDocumentMutated,
    onDocumentDeleted,
    onDuplicated,
    onReload,
    trashService,
    snippetService,
    spaceService,
    faqService,
    documentService,
    assetService,
    aiService,
    aiCrossEntityService,
    projectAiSettings,
    orgAiSettings,
    aiAuthoringEnabled,
    canDocumentAi,
    documentAiAction,
    setTranslationJob,
    translationJob,
    dismissedFailedJobId,
    setDismissedFailedJobId,
    faqModalOrigin,
    setSnippetPickerOpen,
    snippetPickerOpen,
    setReferencePicker,
    referencePicker,
    setReferenceLocales,
    referenceLocales,
    assetPickerMode,
    setAssetPickerMode,
    selectedRef,
    setSelectedRef,
    snippetApproved,
    handleAssetPicked,
    openReference,
    inlineLinks,
    drawingHost,
    kdocRef,
    latestValueRef,
    allowLeaveRef,
    aiMenuTriggerRef,
    moreMenuTriggerRef,
    previewHost,
    setResetGeneration,
    setSnippetNotice,
    discardConfirmOpen,
    setDiscardConfirmOpen,
    replaceServerConfirmOpen,
    setReplaceServerConfirmOpen,
    pendingLeaveHash,
    setPendingLeaveHash,
    discard,
    confirmDiscard,
    run,
  } = props;
  return (
    <>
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
    </>
  );
}
