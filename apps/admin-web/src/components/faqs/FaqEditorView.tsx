import { EditorProperties } from "../editor/EditorProperties.tsx";
import {
  ContentEditorActionBar,
  ContentEditorPreviewBanner,
} from "../editor/ContentEditorActionBar.tsx";
import { ContentEditorHeader } from "../editor/ContentEditorHeader.tsx";
import {
  ContentReviewWorkbench,
  type ContentReviewRevisionItem,
} from "../editor/ContentReviewWorkbench.tsx";
import { RevisionHistoryModal } from "../editor/RevisionHistoryModal.tsx";
import { RestoreRevisionDialog } from "../editor/RestoreRevisionDialog.tsx";
import { ContentConflictDialog } from "../editor/ContentConflictDialog.tsx";
import { getEditorPageWidthClass } from "../layout/layoutPreferences.tsx";
import {
  importEditorExternalImage,
  uploadEditorImage,
} from "../../services/adminAssetUpload.ts";
import type { JSONContent } from "@tiptap/core";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { ConfirmAction } from "../patterns/ConfirmAction.tsx";
import { copyTextToClipboard } from "../patterns/CopyableId.tsx";
import { ModalDialog } from "../patterns/ModalDialog.tsx";
import { StatusBadge } from "../patterns/StatusBadge.tsx";
import { Alert, AlertDescription } from "@docfabric/ui/components/alert";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  toast,
} from "@docfabric/ui";
import { Input } from "@docfabric/ui/components/input";
import { ConsoleIcon } from "@docfabric/ui/components/icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@docfabric/ui/components/select";
import { type TrashService } from "../../services/trashService.ts";
import { DeleteFaqModal } from "../trash/DeleteDocumentModal.tsx";
import { DeleteVariantModal } from "../trash/DeleteVariantModal.tsx";
import { PurgeConfirmDialog } from "../trash/TrashConfirmDialogs.tsx";
import {
  formatTrashDateTime,
  pickFallbackLocaleAfterDelete,
} from "../trash/trashFormatters.ts";

import {
  tiptapToKdoc,
  kdocToTiptap,
  type TiptapDocument,
} from "@docfabric/kdoc-tiptap";
import {
  analyzeSnippetSchemaCompatibility,
  FAQ_ANSWER_RESTRICTION,
} from "@docfabric/kdoc-editor/core";
import { KdocEditor } from "@docfabric/kdoc-editor";
import { AssetPickerModal } from "../assets/AssetPickerModal.tsx";
import { SnippetPickerModal } from "../snippets/SnippetPickerModal.tsx";
import { formatDegradedKinds } from "../snippets/snippetPickerModel.ts";
import type {
  CoreFaqWorkingCopy,
  FaqAnswer,
  FaqService,
} from "../../services/faqService.ts";
import {
  FAQ_STATE_LABELS,
  faqConflictOf,
  faqVariantOf,
} from "../../services/faqService.ts";
import { CategoryManagerDialog, FaqStateChip } from "./FaqManagementView.tsx";
import { AUDIENCE_LABELS } from "../sites/siteAccess.ts";
import { AddLocaleDialog } from "./faq-parts/AddLocaleDialog.tsx";
import { useFaqEditorData } from "./faq-parts/useFaqEditorData.tsx";
import { type AiService } from "../../services/aiService.ts";
import type { Project } from "../../types.ts";
import "@docfabric/kdoc-editor/styles.css";

const AUDIENCES = [
  "Customer",
  "Partner",
  "Internal",
  "Public",
  "Private",
] as const;

/**
 * FAQ 答案插入项：由 FAQ_ANSWER_RESTRICTION 推导，不放宽允许块集合。
 * 2026-11-27 P2-T097：新增「复用内容 (Snippet)」入口，但仅开放可编辑副本模式；
 * 文档摘录（documentRef 只承接既有内容）与 API 引用仍不入目录。
 */
const FAQ_INSERT_KINDS = [
  ["paragraph", "正文文本"],
  ["heading-1", "标题 1"],
  ["heading-2", "标题 2"],
  ["heading-3", "标题 3"],
  ["heading-4", "标题 4"],
  ["bulletList", "无序列表"],
  ["orderedList", "有序列表"],
  ["taskList", "任务列表"],
  ["blockquote", "引用"],
  ["callout", "提示 Callout"],
  ["codeBlock", "代码块"],
  ["table", "表格"],
  ["inlineMath", "行内公式 (LaTeX)"],
  ["mathBlock", "块级公式 (LaTeX)"],
  ["mermaidBlock", "Mermaid 图表"],
  ["drawingBlock", "画板"],
  ["steps", "步骤条 Steps"],
  ["tabs", "标签页 Tabs"],
  ["image", "图片引用 (Asset)"],
  ["image-upload", "上传图片…"],
  ["attachment", "附件 (Asset)"],
  ["snippetRef", "复用内容 (Snippet)"],
  ["horizontalRule", "分隔线"],
] as const;

type ParsedFaqAnswer =
  { ok: true; value: TiptapDocument } | { ok: false; message: string };

/** 语言变体 chip 内的状态圆点（与 FaqStateChip 同色系）。 */
const FAQ_STATE_DOTS: Record<string, string> = {
  draft: "bg-warning",
  in_review: "bg-info",
  approved: "bg-success",
  archived: "bg-muted-foreground",
};
const faqStateDot = (state: string) =>
  FAQ_STATE_DOTS[state] ?? "bg-muted-foreground";

/** 关联文档状态：面向作者的短标签，不显示契约枚举值。 */
const RELATED_DOC_STATE_LABELS: Record<string, string> = {
  available: "可用",
  archived: "已归档",
  unavailable: "不可用",
  missing: "缺失",
};

/** Adapter boundary: fail closed on unknown/invalid KDoc instead of rendering guesses. */
function faqAnswerToTiptap(answer: FaqAnswer): TiptapDocument {
  const r = kdocToTiptap(answer);
  if (!r.ok)
    throw new Error(
      "答案不符合 KDoc：" +
        r.issues.map((i) => i.path + " " + i.message).join("; "),
    );
  return r.value;
}

/** 编辑器与预览共用：解析失败时不渲染猜测内容。 */
function parseFaqAnswer(answer: FaqAnswer): ParsedFaqAnswer {
  try {
    return { ok: true, value: faqAnswerToTiptap(answer) };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

interface FaqEditorViewProps {
  projectId: string;
  faqId: string;
  initialLocale?: string;
  defaultLocale?: string;
  faqService?: FaqService;
  trashService?: TrashService;
  aiService?: AiService;
  projectRole?: Project["role"];
  projectArchived?: boolean;
  demo?: boolean;
  onBack: () => void;
  onOpenDocument?: (documentId: string) => void;
}

/**
 * P5-T003 FAQ 编辑器（对应选定原型 40155919caa34f0285b7c49a3212501d + 冻结修正）：
 * 问题为纯文本字段；答案只用受限块集合（同一扩展工厂 + 白名单）；右侧
 * FAQ 属性面板承载基础状态（编校状态/工作副本基准/语言变体，与文档属性同
 * 布局）、分类、适用范围、站点使用（未接入）。
 * 保存走 saveFaqWorkingCopy（If-Match + expectedApprovedRevision），普通保存
 * 零 Revision；提交审核冻结精确修订；批准/退回绑定 reviewRevision；归档终态。
 * 无内部 ID、无“Reviewed”、无“已索引/站点使用=已发布”（冻结修正）。
 */
export const FaqEditorView: React.FC<FaqEditorViewProps> = ({
  projectId,
  faqId,
  initialLocale = "zh-CN",
  defaultLocale = "zh-CN",
  faqService,
  trashService: injectedTrashService,
  aiService: injectedAiService,
  projectRole,
  projectArchived = false,
  demo = false,
  onBack,
  onOpenDocument,
}) => {
  const {
    addLocale,
    addLocaleOpen,
    addLocaleTarget,
    aiSettingsError,
    answer,
    answerRef,
    approvedRevision,
    archiveFaq,
    archiveOpen,
    assetPickerRequest,
    assetService,
    assignments,
    attachmentDisplay,
    audience,
    busy,
    canRestoreHistory,
    categoriesNotAssigned,
    categoryManagerOpen,
    conflict,
    conflictOpen,
    currentVariant,
    deleteFaqOpen,
    deleteVariantLocale,
    deletedVariantsExpanded,
    demoMode,
    dirty,
    discardConfirmMode,
    draft,
    drawingHost,
    editorVariant,
    editorWidthMode,
    editorial,
    editorialState,
    effectiveTrashService,
    error,
    faq,
    faqEtag,
    faqMoreTriggerRef,
    faqSchema,
    faqSubmitState,
    handleAnswerChange,
    handleConfirmRestore,
    handleReviewApprove,
    handleReviewReturn,
    handleSelectReviewBase,
    handleSelectReviewTarget,
    historyOpen,
    imageDisplay,
    inlineLinks,
    invalidContent,
    kdocAiAssistant,
    kdocRef,
    loadErrorStatus,
    loading,
    locale,
    notice,
    openFaqReview,
    orderedVariants,
    overwriteConfirmOpen,
    pendingNavConfirm,
    previewHost,
    previewMode,
    properties,
    purgeVariantBusy,
    purgeVariantError,
    purgeVariantLocale,
    question,
    questionRef,
    refreshCategories,
    relatedDocs,
    reload,
    reloadToken,
    requestLocaleSwitch,
    restoreBusy,
    restoreDisabledReason,
    restoreError,
    restoreTarget,
    restoreVariantBusyLocale,
    reviewActionError,
    reviewActionSuccess,
    reviewBaseRev,
    reviewComment,
    reviewInitialView,
    reviewMutatedRef,
    reviewRevision,
    reviewSwitchError,
    reviewTargetKind,
    reviewTargetRev,
    revisions,
    save,
    saveState,
    savedSignatureRef,
    service,
    setAddLocaleOpen,
    setAddLocaleTarget,
    setArchiveOpen,
    setAssetPickerRequest,
    setBusy,
    setCategoryManagerOpen,
    setConflict,
    setConflictOpen,
    setDeleteFaqOpen,
    setDeleteVariantLocale,
    setDeletedVariantsExpanded,
    setDirty,
    setDiscardConfirmMode,
    setDraft,
    setDraftEtag,
    setEditorVariant,
    setEditorWidthMode,
    setFaq,
    setFaqEtag,
    setHistoryOpen,
    setLocale,
    setNotice,
    setOverwriteConfirmOpen,
    setPendingNavConfirm,
    setPreviewMode,
    setPurgeVariantBusy,
    setPurgeVariantError,
    setPurgeVariantLocale,
    setRestoreError,
    setRestoreTarget,
    setRestoreVariantBusyLocale,
    setReviewComment,
    setSaveState,
    setSnippetPickerOpen,
    setSubmitOpen,
    setViewMode,
    setZenMode,
    snippetPickerOpen,
    snippetService,
    submitForReview,
    submitOpen,
    toggleCategory,
    updateAudience,
    updateQuestion,
    viewMode,
    workspaceRef,
    writable,
    zenMode,
  } = useFaqEditorData({
    projectId,
    faqId,
    initialLocale,
    projectRole,
    projectArchived,
    demo,
    faqService,
    injectedTrashService,
    injectedAiService,
  });

  const restoreDialog = (
    <RestoreRevisionDialog
      open={restoreTarget !== null}
      revision={restoreTarget?.revision ?? null}
      revisionTitle={restoreTarget?.question ?? null}
      dirty={dirty}
      busy={restoreBusy}
      error={restoreError}
      extraNote="仅恢复问题、受众与答案内容，不影响分类关联。"
      onConfirm={handleConfirmRestore}
      onClose={() => {
        if (!restoreBusy) {
          setRestoreTarget(null);
          setRestoreError("");
        }
      }}
    />
  );

  if (loading)
    return (
      <AsyncState
        state="loading"
        variant="compact"
        loadingLabel="正在加载 FAQ 编辑器…"
      />
    );
  if (!draft)
    return (
      <div className="flex-1 flex flex-col bg-background text-foreground">
        <AsyncState
          variant="page"
          error={{
            message: error || "FAQ 不存在或不可见",
            err:
              loadErrorStatus !== undefined
                ? { status: loadErrorStatus }
                : undefined,
          }}
          title="无法打开 FAQ 编辑器"
          primaryAction={{ label: "重试", onClick: () => void reload() }}
          secondaryAction={{
            label:
              loadErrorStatus === 401 || loadErrorStatus === 403
                ? "重新登录"
                : "← 返回 FAQ 列表",
            onClick: () => {
              if (loadErrorStatus === 401 || loadErrorStatus === 403) {
                window.location.hash = "#/login";
              } else {
                onBack();
              }
            },
          }}
        />
      </div>
    );

  if (viewMode === "review") {
    const isDraftTarget = reviewTargetKind === "draft";
    const isPendingReview = editorialState === "in_review";
    const isApproved = editorialState === "approved";
    const isArchived = projectArchived || editorialState === "archived";
    const viewingPendingTarget =
      !isDraftTarget &&
      isPendingReview &&
      reviewTargetRev?.revision === reviewRevision;
    const canApproveReview =
      !isDraftTarget &&
      !isArchived &&
      projectRole !== "viewer" &&
      projectRole !== "editor" &&
      viewingPendingTarget &&
      !busy;

    const mappedRevisions: ContentReviewRevisionItem[] = revisions.map((r) => {
      const tags = [
        r.revision === reviewRevision ? "待审" : null,
        r.revision === approvedRevision ? "已批准" : null,
      ]
        .filter(Boolean)
        .join("·");
      return {
        revision: r.revision,
        title: r.question,
        audience: r.audience,
        body: r.answer,
        tag: tags || null,
      };
    });

    const mappedTargetRev = reviewTargetRev
      ? (mappedRevisions.find((r) => r.revision === reviewTargetRev.revision) ??
        null)
      : null;
    const mappedBaseRev = reviewBaseRev
      ? (mappedRevisions.find((r) => r.revision === reviewBaseRev.revision) ??
        null)
      : null;

    const editorialStatusBadge = isDraftTarget ? (
      <StatusBadge tone={dirty ? "warning" : "accent"} dot={dirty}>
        当前编辑 FAQ{dirty ? " (未保存)" : " (草稿)"}
      </StatusBadge>
    ) : isPendingReview ? (
      <StatusBadge tone="warning" dot>
        审核中 (待审修订 #{reviewRevision ?? reviewTargetRev?.revision ?? "?"})
      </StatusBadge>
    ) : isApproved ? (
      <StatusBadge tone="success" icon="check_circle">
        已批准 (修订 #{approvedRevision ?? reviewTargetRev?.revision ?? "?"})
      </StatusBadge>
    ) : isArchived ? (
      <StatusBadge tone="neutral">已归档</StatusBadge>
    ) : (
      <StatusBadge tone="neutral">
        草稿 (修订 #{reviewTargetRev?.revision ?? "?"})
      </StatusBadge>
    );

    const submitDecision =
      !isDraftTarget && reviewTargetRev && editorial
        ? ([...editorial.value.decisions]
            .reverse()
            .find(
              (d) =>
                d.action === "submit" &&
                d.revision === reviewTargetRev.revision,
            ) ?? null)
        : null;

    const assignedCategories = assignments?.value.categories ?? [];

    const metadataRows = [
      {
        label: isDraftTarget ? "对比目标" : "审校修订",
        value: (
          <span className="font-mono font-semibold text-primary">
            {isDraftTarget
              ? `当前编辑 FAQ (基于 #${reviewBaseRev?.revision ?? "初始"})`
              : `修订 #${reviewTargetRev?.revision ?? "?"} (基于 #${reviewBaseRev?.revision ?? "初始"})`}
          </span>
        ),
      },
      {
        label: isDraftTarget ? "当前工作副本" : "来源工作副本",
        value: (
          <span className="break-all font-mono text-xs leading-relaxed">
            {isDraftTarget
              ? draft.workingCopyVersion
              : (reviewTargetRev?.sourceWorkingCopyVersion ?? "未知")}
          </span>
        ),
      },
      ...(isDraftTarget
        ? [
            {
              label: "当前批准指针",
              value: (
                <span className="font-mono">
                  {approvedRevision !== null
                    ? `修订 #${approvedRevision}`
                    : "无 (尚未批准)"}
                </span>
              ),
            },
          ]
        : []),
      ...(submitDecision
        ? [
            {
              label: "提交人",
              value: submitDecision.actorDisplayName ?? "已移除成员",
            },
            {
              label: "提交时间",
              value: new Date(submitDecision.createdAt).toLocaleString("zh-CN"),
            },
          ]
        : []),
      {
        label: "FAQ 分类",
        value: assignedCategories.length
          ? assignedCategories.map((c) => c.name).join(" · ")
          : "未分类",
      },
    ];

    const mappedDecisions = (editorial?.value.decisions ?? []).map((d) => ({
      key: d.sequence,
      headline: `#${d.sequence} · ${
        d.action === "approve"
          ? "批准"
          : d.action === "return"
            ? "退回"
            : d.action === "submit"
              ? "提审"
              : "归档"
      }${d.revision !== null ? ` (r${d.revision})` : ""}`,
      actor: d.actorDisplayName ?? "已移除成员",
      reason: d.reason,
      timestamp: new Date(d.createdAt).toLocaleString("zh-CN"),
    }));

    const disabledExplanation =
      projectRole === "viewer" || projectRole === "editor"
        ? "当前账号无审校批准权限 (仅支持查看)。"
        : isPendingReview && !viewingPendingTarget
          ? `当前查看修订 #${reviewTargetRev?.revision ?? "?"} 非待审目标修订 #${reviewRevision ?? "?"}，切换回待审修订后才可裁定。`
          : !isPendingReview
            ? "当前修订非待审状态，无法提交审校决定。"
            : "只读模式。";

    return (
      <>
        <ContentReviewWorkbench
          entityKind="faq"
          entityLabel="FAQ"
          backLabel="返回 FAQ"
          locale={locale}
          onBack={() => {
            setViewMode("editor");
            if (reviewMutatedRef.current) {
              reviewMutatedRef.current = false;
              void reload();
            }
          }}
          targetMode={reviewTargetKind}
          draftTarget={{
            title: question || draft.question,
            audience,
            body: answer ?? draft.answer,
            workingCopyVersion: draft.workingCopyVersion,
            dirty,
          }}
          revisions={mappedRevisions}
          targetRev={mappedTargetRev}
          baseRev={mappedBaseRev}
          approvedRevisionNumber={approvedRevision}
          onSelectTarget={handleSelectReviewTarget}
          onSelectBase={handleSelectReviewBase}
          switchError={reviewSwitchError}
          editorialStatusBadge={editorialStatusBadge}
          titleFallback={question || draft.question || "未命名 FAQ"}
          subtitleLine={
            assignedCategories.length
              ? `FAQ 分类：${assignedCategories.map((c) => c.name).join(" · ")}`
              : "FAQ 条目"
          }
          audienceDiff={{
            baseAudience: reviewBaseRev?.audience ?? null,
            targetAudience: isDraftTarget
              ? audience
              : (reviewTargetRev?.audience ?? null),
          }}
          isArchived={isArchived}
          isPendingReviewBadge={isPendingReview}
          isolationBanner={{
            draftContent: (
              <>
                <span className="font-semibold">草稿对比提示：</span>
                当前正在将<span className="font-medium">「当前编辑 FAQ」</span>
                与
                {reviewBaseRev
                  ? `不可变修订 #${reviewBaseRev.revision}${reviewBaseRev.revision === approvedRevision ? "（当前已批准）" : ""}`
                  : "初始空白基线"}
                进行差异对比。此对比仅用于核对当前修改，不会生成
                Revision，也不影响线上已激活版本；如需提审，请返回编辑器点击「提交审核」。
              </>
            ),
            revisionContent: (
              <>
                <span className="font-semibold">隔离保护提示：</span>
                当前正在查看不可变修订 #
                {reviewTargetRev?.revision ?? reviewRevision ?? "?"}。
                当前线上已激活的发布版本继续固定其自身快照中的已批准修订
                {reviewBaseRev
                  ? `（对比基准修订 #${reviewBaseRev.revision}）`
                  : ""}
                ；修订 #{reviewTargetRev?.revision ?? reviewRevision ?? "?"}{" "}
                获得批准后，只成为后续快照与构建可选取的候选，绝不直接改动线上激活版本。
              </>
            ),
          }}
          isolationSectionNote="本次审核只操作该 FAQ 语言变体的精确修订与审核指针。线上站点继续使用各自 Publication 快照内固定的已批准修订；只有重新生成快照、构建并显式激活后，新的批准才会进入线上内容。"
          decisionPanel={{
            mode: "approve_and_return",
            statusBadge: {
              label: isPendingReview
                ? "待裁定"
                : isApproved
                  ? "已批准"
                  : isArchived
                    ? "已冻结"
                    : "草稿",
              tone: isPendingReview
                ? "warning"
                : isApproved
                  ? "success"
                  : "neutral",
            },
            canApprove: canApproveReview,
            disabledExplanation,
            busy,
            comment: reviewComment,
            onCommentChange: setReviewComment,
            actionError: reviewActionError,
            actionSuccess: reviewActionSuccess,
            onApprove: handleReviewApprove,
            onReturn: handleReviewReturn,
            policyNote:
              "批准只让本修订成为后续快照与构建可选取的候选，不直接发布。退回必须填写理由并保留最后批准的基准修订。",
          }}
          metadataRows={metadataRows}
          metadataFootnote="受众分类只用于内容筛选，不构成站点鉴权；公开站点包含非 Public 分类时仍由发布前的风险确认拦截。"
          decisions={mappedDecisions}
          previewHost={previewHost}
          initialView={reviewInitialView}
          emptyDiffCopy={
            isDraftTarget
              ? "当前编辑 FAQ 答案与所选基准修订完全一致，无内容块差异。"
              : "两版本 FAQ 答案完全一致，无内容块差异。"
          }
          fullTextEmptyCopy={
            isDraftTarget ? "当前 FAQ 答案没有内容块。" : "该修订没有内容块。"
          }
          restoreAction={
            !isDraftTarget && reviewTargetRev
              ? {
                  canRestore: canRestoreHistory,
                  disabledReason: restoreDisabledReason,
                  busy: restoreBusy,
                  onRestore: (revNum) => {
                    const found =
                      revisions.find((r) => r.revision === revNum) ??
                      reviewTargetRev;
                    if (!found) return;
                    setRestoreError("");
                    setRestoreTarget(found);
                  },
                }
              : undefined
          }
        />
        {restoreDialog}
      </>
    );
  }

  const parsedAnswer = parseFaqAnswer(draft.answer);
  const hasOpenZenOverlay =
    historyOpen ||
    categoryManagerOpen ||
    archiveOpen ||
    submitOpen ||
    addLocaleOpen ||
    assetPickerRequest !== null ||
    conflictOpen ||
    deleteFaqOpen ||
    deleteVariantLocale !== null ||
    purgeVariantLocale !== null ||
    pendingNavConfirm !== null ||
    discardConfirmMode !== null ||
    overwriteConfirmOpen ||
    restoreTarget !== null;

  return (
    <div
      ref={workspaceRef}
      className="editor-workspace console-palette flex min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      data-zen-mode={zenMode ? "true" : undefined}
    >
      {aiSettingsError && (
        <div
          role="status"
          className="mx-4 mt-2 rounded-lg border border-warning-border bg-warning-surface px-3 py-2 text-xs text-warning-surface-foreground"
        >
          {aiSettingsError}
        </div>
      )}
      <ContentEditorActionBar
        leftSlot={
          <Button
            variant="ghost"
            size="xs"
            type="button"
            onClick={() => {
              if (dirty) {
                setPendingNavConfirm({ type: "back" });
                return;
              }
              onBack();
            }}
          >
            <ConsoleIcon name="arrow_back" size={16} />
            返回 FAQ 列表
          </Button>
        }
        zenMode={zenMode}
        onZenModeChange={setZenMode}
        editorWidthMode={editorWidthMode}
        onEditorWidthModeChange={setEditorWidthMode}
        editorVariant={editorVariant}
        onEditorVariantChange={setEditorVariant}
        previewMode={previewMode}
        onTogglePreview={() => setPreviewMode((prev) => !prev)}
        hasOpenOverlay={hasOpenZenOverlay}
        undoDisabled={!writable || !kdocRef.current?.canUndo()}
        onUndo={() => kdocRef.current?.undo()}
        redoDisabled={!writable || !kdocRef.current?.canRedo()}
        onRedo={() => kdocRef.current?.redo()}
        zenSaveStatusTestId="faq-save-status"
        zenSaveStatusText={
          saveState === "saving"
            ? "自动保存中…"
            : saveState === "conflict"
              ? "并发冲突；本地输入已保留"
              : saveState === "error"
                ? "保存失败；本地输入已保留"
                : dirty
                  ? "有未保存修改"
                  : `✓ 工作副本已自动保存${approvedRevision !== null ? ` (基于修订 #${approvedRevision})` : ""}`
        }
        saveDisabled={!writable || !dirty || busy}
        onSave={() => void save()}
        submitReady={faqSubmitState.submitReady}
        submitDisabled={!faqSubmitState.submitReady}
        submitTitle={
          editorialState === "in_review"
            ? "当前处于审核中，请先完成当前修订的批准或退回"
            : !faqSubmitState.canSubmit
              ? "当前状态不可提交审核"
              : !faqSubmitState.submitReady && approvedRevision !== null
                ? `当前内容与已批准修订 #${approvedRevision} 一致，修改后可再次提交审核`
                : "把已保存草稿冻结为不可变修订并提交审核"
        }
        onSubmit={() => setSubmitOpen(true)}
        reviewAction={
          editorialState === "in_review" && reviewRevision !== null
            ? {
                label: "审阅修订",
                onClick: () =>
                  openFaqReview({
                    targetKind: "revision",
                    revisionNumber: reviewRevision,
                    initialView: "diff",
                  }),
              }
            : null
        }
        onOpenHistory={() => setHistoryOpen(true)}
        moreTriggerRef={faqMoreTriggerRef}
        moreTestId="faq-editor-more-btn"
        moreAriaLabel="更多操作"
        moreMenuItems={
          <>
            <DropdownMenuItem
              disabled={editorial?.value.editorialState === "archived" || busy}
              onSelect={() => setArchiveOpen(true)}
            >
              <ConsoleIcon name="archive" size={14} />
              归档此语言变体
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={
                projectArchived ||
                projectRole === "viewer" ||
                projectRole === "reviewer" ||
                busy
              }
              className="text-destructive focus:text-destructive"
              data-testid="faq-editor-delete-menu-item"
              onSelect={() => setDeleteFaqOpen(true)}
            >
              <ConsoleIcon name="delete" size={14} />
              删除 FAQ
            </DropdownMenuItem>
          </>
        }
        propertiesPanel={properties}
      />
      {previewMode && (
        <ContentEditorPreviewBanner
          description="只读预览 · 当前 FAQ 草稿内容（最新工作副本），非发布快照；发布预览由站点构建提供"
          onExitPreview={() => setPreviewMode(false)}
        />
      )}

      {saveState === "conflict" && (
        <Alert
          variant="destructive"
          role="alert"
          className="rounded-none border-x-0 border-t-0"
        >
          <ConsoleIcon name="warning" size={16} />
          <AlertDescription className="w-full flex flex-wrap items-center gap-2">
            <span>
              并发冲突：服务器草稿或批准基线已更新；自动保存已暂停，本地输入已保留。
            </span>
            {conflict && (
              <Button
                variant="outline"
                size="xs"
                type="button"
                onClick={() => setConflictOpen(true)}
              >
                比较服务器草稿
              </Button>
            )}
            <Button
              variant="outline"
              size="xs"
              type="button"
              className="text-destructive-surface-foreground border-destructive-border hover:bg-destructive-surface"
              disabled={busy}
              onClick={() => setDiscardConfirmMode("reload")}
            >
              放弃本地并重新加载
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {notice && (
        <Alert
          role="status"
          className="mx-4 mt-2 border-border bg-accent/40 text-foreground"
        >
          <ConsoleIcon name="info" size={16} />
          <AlertDescription className="w-full flex items-start justify-between gap-3 text-xs">
            <span>{notice}</span>
            <Button
              variant="ghost"
              size="icon-sm"
              type="button"
              onClick={() => setNotice("")}
              aria-label="关闭提示"
            >
              <ConsoleIcon name="close" size={15} />
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {invalidContent && (
        <Alert variant="destructive" role="alert" className="mx-4 mt-2">
          <ConsoleIcon name="error" size={16} />
          <AlertDescription className="text-xs">
            {invalidContent}
          </AlertDescription>
        </Alert>
      )}

      <div className="editor-columns flex min-h-0 flex-1 overflow-hidden">
        {/* Editor canvas */}
        <div className="editor-canvas flex-1 overflow-y-auto min-w-0">
          <div
            data-width={editorWidthMode}
            className={`editor-page mx-auto ${getEditorPageWidthClass(editorWidthMode)} py-8`}
          >
            <ContentEditorHeader
              barTestId="faq-locale-bar"
              localeSlot={(() => {
                const activeVariant = orderedVariants.find(
                  (v) => v.locale === locale,
                );
                const activeState =
                  activeVariant?.editorialState ?? editorialState;
                const activeApprovedRev =
                  activeVariant?.approvedRevision ?? approvedRevision;
                const activePending =
                  activeState === "approved" &&
                  faqSubmitState.hasUnapprovedChanges;
                const localeSummaryLabel = `${locale} · ${FAQ_STATE_LABELS[activeState]}${
                  activeApprovedRev !== null ? ` #${activeApprovedRev}` : ""
                }`;
                const canMutateVariants =
                  !projectArchived &&
                  projectRole !== "viewer" &&
                  projectRole !== "reviewer" &&
                  !busy;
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
                            ? `切换 FAQ 语言（当前 ${locale} 草稿有未提审修改）`
                            : `切换 FAQ 语言（当前 ${locale}）`
                        }
                        aria-label={`${localeSummaryLabel}${activePending ? " · 有新修改" : ""} · 切换 FAQ 语言`}
                        data-testid="faq-locale-dropdown-trigger"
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
                        FAQ 语言变体（{orderedVariants.length}）
                      </DropdownMenuLabel>
                      <TooltipProvider delayDuration={150}>
                        {orderedVariants.map((v) => {
                          const active = v.locale === locale;
                          const canDeleteLocale =
                            canMutateVariants &&
                            !previewMode &&
                            orderedVariants.length > 1;
                          const deleteLocaleReason =
                            orderedVariants.length <= 1
                              ? "至少保留 1 个活跃语种，如需移除整条请使用「删除 FAQ」"
                              : !canMutateVariants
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
                                data-testid={`faq-locale-tab-${v.locale}`}
                                onSelect={() => {
                                  if (!active) requestLocaleSwitch(v.locale);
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
                                  {FAQ_STATE_LABELS[v.editorialState]}
                                  {v.approvedRevision !== null
                                    ? ` #${v.approvedRevision}`
                                    : ""}
                                  {active &&
                                  v.editorialState === "approved" &&
                                  faqSubmitState.hasUnapprovedChanges
                                    ? " · 有新修改"
                                    : ""}
                                </span>
                              </DropdownMenuItem>
                              {projectRole !== "viewer" &&
                                projectRole !== "reviewer" &&
                                !previewMode && (
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <span className="inline-flex shrink-0">
                                        <DropdownMenuItem
                                          disabled={!canDeleteLocale}
                                          aria-label={`删除语言 ${v.locale}`}
                                          title={deleteLocaleReason}
                                          data-testid={`faq-bar-delete-locale-${v.locale}`}
                                          className="px-1.5 text-muted-foreground focus:bg-destructive-surface focus:text-destructive-surface-foreground"
                                          onSelect={() =>
                                            setDeleteVariantLocale(v.locale)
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
                        projectRole !== "viewer" &&
                        projectRole !== "reviewer" &&
                        !previewMode && (
                          <p
                            className="px-2 py-1 text-xs text-muted-foreground"
                            data-testid="faq-locale-last-variant-hint"
                          >
                            至少保留 1 个活跃语种，如需移除整条请使用「删除
                            FAQ」
                          </p>
                        )}
                      {writable && !previewMode && (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className="text-primary focus:text-primary"
                            onSelect={() => {
                              setAddLocaleTarget(null);
                              setAddLocaleOpen(true);
                            }}
                            data-testid="faq-header-add-locale-btn"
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
              editorialBadge={{
                label: FAQ_STATE_LABELS[editorialState],
                tone:
                  editorialState === "approved"
                    ? "success"
                    : editorialState === "in_review"
                      ? "info"
                      : editorialState === "draft"
                        ? "warning"
                        : "neutral",
              }}
              syncBadge={
                editorialState === "approved" && approvedRevision !== null
                  ? faqSubmitState.hasUnapprovedChanges
                    ? {
                        label: "有未提审修改",
                        tone: "warning",
                        title: `当前已批准修订 #${approvedRevision}，需重新提审并批准后生效`,
                        testId: "faq-unapproved-changes-badge",
                      }
                    : {
                        label: "已同步",
                        tone: "neutral",
                        variant: "outline",
                        testId: "faq-approved-synced-badge",
                      }
                  : null
              }
              previewMode={previewMode}
              saveStatusTestId="faq-header-save-status"
              saveStatusText={
                busy
                  ? "处理中…"
                  : saveState === "saving"
                    ? "正在保存…"
                    : saveState === "conflict"
                      ? "保存冲突"
                      : saveState === "error"
                        ? "保存失败"
                        : dirty
                          ? "未保存"
                          : "已保存"
              }
              revisionBaselineTitle={
                !previewMode &&
                approvedRevision !== null &&
                faqSubmitState.hasUnapprovedChanges
                  ? `当前已批准修订 #${approvedRevision}，需重新提审批准后生效`
                  : undefined
              }
              revisionBaselineText={
                previewMode
                  ? "预览为当前草稿内容"
                  : approvedRevision !== null
                    ? faqSubmitState.hasUnapprovedChanges
                      ? `已批准修订 #${approvedRevision}`
                      : `最新批准修订 #${approvedRevision}`
                    : "暂无已批准修订"
              }
              compareDraftAction={
                approvedRevision !== null && faqSubmitState.hasUnapprovedChanges
                  ? {
                      label: "对比差异",
                      onClick: () =>
                        openFaqReview({
                          targetKind: "draft",
                          baseRevisionNumber: approvedRevision,
                          initialView: "diff",
                        }),
                    }
                  : null
              }
              pendingReviewAction={
                editorialState === "in_review" && reviewRevision !== null
                  ? {
                      label: `待审修订 #${reviewRevision} (审阅差异)`,
                      onClick: () =>
                        openFaqReview({
                          targetKind: "revision",
                          revisionNumber: reviewRevision,
                          initialView: "diff",
                        }),
                    }
                  : null
              }
            >
              <Input
                type="text"
                aria-label="FAQ 问题"
                value={question}
                maxLength={200}
                disabled={!writable || previewMode}
                onChange={(e) => updateQuestion(e.target.value)}
                className={`editor-title h-auto w-full border-0 bg-transparent px-0 text-3xl font-bold tracking-tight text-foreground shadow-none outline-none${previewMode ? " disabled:opacity-100 disabled:cursor-default" : ""}`}
                placeholder="输入常见问题（建议使用简洁明了的疑问句式）"
              />
              <p className="mt-2 text-xs text-muted-foreground">
                支持文档同款内容块与插入复用内容（可编辑副本）；暂不支持关联引用、文档摘录与
                API 引用。
              </p>
            </ContentEditorHeader>

            {parsedAnswer.ok ? (
              <KdocEditor
                {...(!demoMode && inlineLinks.editorProps)}
                ref={kdocRef}
                value={parsedAnswer.value}
                onChange={(value) => {
                  const result = tiptapToKdoc(value);
                  if (!result.ok) {
                    handleAnswerChange(
                      null,
                      "答案不符合 KDoc：" +
                        result.issues
                          .map((i) => i.path + " " + i.message)
                          .join("; "),
                    );
                    return;
                  }
                  handleAnswerChange(result.value as FaqAnswer, "");
                }}
                editable={writable}
                mode={previewMode ? "preview" : "edit"}
                variant={editorVariant}
                preset="classic-full"
                imageSourceMode="asset-only"
                chrome={{ toc: false }}
                restriction={FAQ_ANSWER_RESTRICTION}
                insertKinds={FAQ_INSERT_KINDS}
                aiAssistant={kdocAiAssistant}
                ariaLabel="FAQ 答案"
                locale={locale}
                resetKey={reloadToken}
                imageDisplay={imageDisplay}
                attachmentDisplay={attachmentDisplay}
                previewHost={previewHost}
                uploadImage={(file) =>
                  uploadEditorImage(assetService, projectId, file)
                }
                importExternalImage={(input) =>
                  importEditorExternalImage(assetService, projectId, input)
                }
                onRequestAsset={(request) => setAssetPickerRequest(request)}
                onRequestSnippetRef={() => {
                  if (writable && !previewMode) setSnippetPickerOpen(true);
                }}
              />
            ) : (
              <div
                role="alert"
                className="text-xs text-destructive-surface-foreground bg-destructive-surface border border-destructive-border rounded-md p-2"
              >
                {parsedAnswer.message}
              </div>
            )}
          </div>
        </div>

        {/* FAQ Properties Panel */}
        <EditorProperties panel={properties} title="FAQ 属性">
          {/* 基础状态：与文档属性同一布局（编校状态 / 工作副本基准 / 语言变体） */}
          <section>
            <h3 className="editor-properties-label mb-2">基础状态</h3>
            <dl className="space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <dt className="text-muted-foreground">编校状态</dt>
                <dd>
                  <FaqStateChip
                    state={editorial?.value.editorialState ?? "draft"}
                    revision={approvedRevision}
                    reviewRevision={reviewRevision}
                  />
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-muted-foreground">工作副本基准</dt>
                <dd>
                  <span className="font-mono text-muted-foreground bg-muted px-1.5 py-0.5 rounded border border-border text-xs">
                    {approvedRevision !== null
                      ? `修订 #${approvedRevision}`
                      : "无（尚未批准）"}
                  </span>
                </dd>
              </div>
              {approvedRevision !== null &&
                faqSubmitState.hasUnapprovedChanges && (
                  <div className="flex items-center justify-between gap-2 rounded-md border border-warning-border bg-warning-surface px-2 py-1 text-xs text-warning-surface-foreground">
                    <span>草稿相对修订 #{approvedRevision} 有未提审修改</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="h-auto shrink-0 px-1 py-0 text-xs font-semibold underline hover:opacity-80"
                      onClick={() =>
                        openFaqReview({
                          targetKind: "draft",
                          baseRevisionNumber: approvedRevision,
                          initialView: "diff",
                        })
                      }
                    >
                      对比
                    </Button>
                  </div>
                )}
              {reviewRevision !== null && (
                <div className="flex items-center justify-between">
                  <dt className="text-muted-foreground">审核目标</dt>
                  <dd className="text-info-surface-foreground font-medium">
                    #{reviewRevision}
                  </dd>
                </div>
              )}
            </dl>
            <div className="space-y-1.5 mt-3">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">语言变体</span>
                <span className="text-xs font-semibold text-foreground">
                  {locale}
                </span>
              </div>
              <div className="space-y-1">
                <TooltipProvider delayDuration={200}>
                  {(faq?.variants ?? []).map((v) => {
                    const isCurrent = v.locale === locale;
                    const activeCount =
                      faq?.variants?.length ?? faq?.locales.length ?? 0;
                    const canMutateVariants =
                      !projectArchived &&
                      projectRole !== "viewer" &&
                      projectRole !== "reviewer" &&
                      !busy;
                    const isLastActive = activeCount <= 1;
                    const canDeleteVariant = canMutateVariants && !isLastActive;
                    const deleteReason = projectArchived
                      ? "项目已归档，语言变体不可删除"
                      : projectRole === "viewer" || projectRole === "reviewer"
                        ? "当前角色无权删除语言变体"
                        : isLastActive
                          ? "最后一个语言版本不可删除，请使用「删除 FAQ」"
                          : `删除语言变体 ${v.locale}`;
                    return (
                      <div key={v.locale} className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant={isCurrent ? "secondary" : "outline"}
                          size="xs"
                          disabled={isCurrent || busy}
                          className={
                            isCurrent
                              ? "flex-1 justify-start bg-accent text-accent-foreground border-primary/40 font-medium cursor-default"
                              : "flex-1 justify-start text-xs"
                          }
                          title={`${FAQ_STATE_LABELS[v.editorialState] ?? "草稿"}${
                            v.approvedRevision !== null
                              ? ` · 已批准修订 #${v.approvedRevision}`
                              : ""
                          }`}
                          onClick={() => requestLocaleSwitch(v.locale)}
                        >
                          {v.locale}
                          {isCurrent && " (当前编辑)"}
                          <span
                            className={`ml-1 inline-block h-1.5 w-1.5 rounded-full ${faqStateDot(v.editorialState)}`}
                            aria-hidden="true"
                          />
                        </Button>
                        {projectRole !== "viewer" &&
                          projectRole !== "reviewer" && (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span className="inline-flex shrink-0">
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    disabled={!canDeleteVariant}
                                    aria-label={`删除语言 ${v.locale}`}
                                    data-testid={`faq-prop-delete-locale-${v.locale}`}
                                    className="text-muted-foreground hover:text-destructive"
                                    onClick={() =>
                                      setDeleteVariantLocale(v.locale)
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
              {writable && (
                <Button
                  variant="outline"
                  size="xs"
                  type="button"
                  className="w-full mt-2 border-dashed text-primary hover:bg-accent"
                  onClick={() => {
                    setAddLocaleTarget(null);
                    setAddLocaleOpen(true);
                  }}
                >
                  + 添加语言变体
                </Button>
              )}
              {(faq?.deletedVariants?.length ?? 0) > 0 && (
                <div
                  className="mt-3 rounded-lg border border-border bg-muted/40 p-2"
                  data-testid="faq-deleted-variants-section"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-expanded={deletedVariantsExpanded}
                    onClick={() => setDeletedVariantsExpanded((prev) => !prev)}
                    className="w-full justify-between px-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                    data-testid="faq-toggle-deleted-variants-btn"
                  >
                    <span>
                      已删除语言（{faq?.deletedVariants?.length ?? 0}）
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
                      {(faq?.deletedVariants ?? []).map((dv) => {
                        const restoring =
                          restoreVariantBusyLocale === dv.locale;
                        const canRestorePurge =
                          !projectArchived &&
                          projectRole !== "viewer" &&
                          projectRole !== "reviewer" &&
                          !busy;
                        return (
                          <li
                            key={dv.locale}
                            className="rounded-md border border-border bg-background p-2 space-y-1.5"
                            data-testid={`faq-deleted-variant-item-${dv.locale}`}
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
                              {dv.question}
                            </div>
                            {canRestorePurge && (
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
                                  data-testid={`faq-restore-deleted-variant-${dv.locale}`}
                                  onClick={() => {
                                    setRestoreVariantBusyLocale(dv.locale);
                                    void (async () => {
                                      try {
                                        const etagToUse =
                                          faqEtag ||
                                          (await service.getFaq(faqId)).etag;
                                        const restored =
                                          await effectiveTrashService.restoreFaqVariant(
                                            faqId,
                                            dv.locale,
                                            etagToUse,
                                          );
                                        setFaq(restored.value);
                                        setFaqEtag(restored.etag);
                                        toast.success(
                                          `已恢复语言变体 ${dv.locale}`,
                                        );
                                      } catch (err) {
                                        const msg =
                                          err instanceof Error
                                            ? err.message
                                            : "恢复语言变体失败";
                                        toast.error(msg);
                                        setNotice(msg);
                                      } finally {
                                        setRestoreVariantBusyLocale(null);
                                      }
                                    })();
                                  }}
                                >
                                  <ConsoleIcon name="restore" size={12} />
                                  {restoring ? "恢复中…" : "恢复"}
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  className="text-destructive hover:text-destructive"
                                  disabled={
                                    Boolean(restoreVariantBusyLocale) ||
                                    purgeVariantBusy
                                  }
                                  data-testid={`faq-purge-deleted-variant-${dv.locale}`}
                                  onClick={() => {
                                    setPurgeVariantError(null);
                                    setPurgeVariantLocale(dv.locale);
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
            {reviewRevision !== null && (
              <div className="mt-3">
                <Button
                  variant="outline"
                  size="xs"
                  type="button"
                  onClick={() =>
                    openFaqReview({
                      targetKind: "revision",
                      revisionNumber: reviewRevision,
                      initialView: "diff",
                    })
                  }
                  className="w-full"
                >
                  <ConsoleIcon name="fact_check" size={14} />
                  <span>审阅待审修订 #{reviewRevision} →</span>
                </Button>
              </div>
            )}
          </section>

          {/* 组织：分类（关联入口 + 分类管理） */}
          <section>
            <div className="flex items-center justify-between gap-2 mb-2">
              <h3 className="editor-properties-label">FAQ 分类</h3>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                className="h-auto shrink-0 p-0 text-xs text-primary hover:underline"
                onClick={() => setCategoryManagerOpen(true)}
              >
                分类管理
              </Button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(assignments?.value.categories ?? []).map((c) => (
                <span
                  key={c.categoryId}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-surface border border-border text-xs text-foreground"
                >
                  {c.name}
                  {writable && (
                    <Button
                      variant="ghost"
                      size="xs"
                      type="button"
                      aria-label={`移除分类 ${c.name}`}
                      disabled={busy}
                      onClick={() => void toggleCategory(c.categoryId)}
                      className="h-auto p-0.5 text-muted-foreground hover:text-destructive-surface-foreground"
                    >
                      ×
                    </Button>
                  )}
                </span>
              ))}
              {(assignments?.value.categories ?? []).length === 0 && (
                <span className="text-xs text-muted-foreground">未分类</span>
              )}
            </div>
            {writable && categoriesNotAssigned.length > 0 && (
              <Select
                value="__add"
                disabled={busy}
                onValueChange={(value) => {
                  if (value !== "__add") void toggleCategory(value);
                }}
              >
                <SelectTrigger
                  aria-label="添加分类"
                  size="sm"
                  className="mt-2 w-full text-xs bg-surface"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__add">+ 添加分类…</SelectItem>
                  {categoriesNotAssigned.map((c) => (
                    <SelectItem key={c.categoryId} value={c.categoryId}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </section>

          {/* 适用范围 */}
          <section>
            <h3 className="editor-properties-label mb-2">适用范围与受众</h3>
            <label className="block text-xs text-muted-foreground mb-1">
              目标受众
            </label>
            <Select
              value={audience}
              disabled={!writable || previewMode}
              onValueChange={updateAudience}
            >
              <SelectTrigger
                aria-label="目标受众"
                size="sm"
                className="w-full text-xs bg-surface"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {AUDIENCES.map((a) => (
                  <SelectItem key={a} value={a}>
                    {AUDIENCE_LABELS[a] ?? a}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </section>

          {/* 站点使用（P5-T004 前显式未接入） */}
          <section>
            <h3 className="editor-properties-label mb-2">站点使用</h3>
            <div className="rounded-md border border-border bg-surface px-3 py-2 text-xs text-muted-foreground flex items-center gap-2">
              <ConsoleIcon
                name="link_off"
                size={15}
                className="text-muted-foreground"
              />
              未接入（站点引用读取暂未开放）
            </div>
          </section>

          {/* 关联文档解析状态 */}
          <section>
            <h3 className="editor-properties-label mb-2">
              关联文档（{relatedDocs.items.length}）
            </h3>
            {relatedDocs.loading ? (
              <div className="text-xs text-muted-foreground">解析中…</div>
            ) : relatedDocs.items.length === 0 ? (
              <div className="text-xs text-muted-foreground">
                答案中引用的文档会显示在这里。
              </div>
            ) : (
              <ul className="space-y-1.5">
                {relatedDocs.items.map((item) => (
                  <li
                    key={`${item.referenceId}-${item.documentId}`}
                    className="rounded-md border border-border bg-surface px-2 py-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground truncate">
                        {item.state === "available" || item.state === "archived"
                          ? (item.title ?? item.documentId)
                          : "不可见引用"}
                      </span>
                      <span
                        className={`text-[11px] px-1 py-0.5 rounded flex-shrink-0 border ${
                          item.state === "available"
                            ? "bg-success-surface text-success-surface-foreground border-success-border"
                            : item.state === "archived"
                              ? "bg-muted text-muted-foreground border-border"
                              : "bg-destructive-surface text-destructive-surface-foreground border-destructive-border"
                        }`}
                      >
                        {RELATED_DOC_STATE_LABELS[item.state] ?? item.state}
                      </span>
                    </div>
                    {(item.state === "available" ||
                      item.state === "archived") &&
                      item.summary && (
                        <div className="text-xs text-muted-foreground mt-0.5 line-clamp-2">
                          {item.summary}
                        </div>
                      )}
                    {(item.state === "unavailable" ||
                      item.state === "missing") && (
                      <div className="text-xs text-muted-foreground mt-0.5">
                        目标不可见（无权限或已删除）
                      </div>
                    )}
                    {item.state === "available" && (
                      <Button
                        variant="ghost"
                        size="xs"
                        type="button"
                        className="text-xs text-primary hover:underline mt-1"
                        onClick={() => onOpenDocument?.(item.documentId)}
                      >
                        打开文档
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div className="pt-2 border-t border-border">
            <Button
              variant="ghost"
              size="xs"
              type="button"
              className="text-xs text-primary hover:underline"
              onClick={() => setHistoryOpen(true)}
            >
              查看修订历史 →
            </Button>
          </div>
        </EditorProperties>
      </div>

      {/* 修订历史（统一入口，跳转全页审阅工作台） */}
      <RevisionHistoryModal
        open={historyOpen}
        title={`修订历史（${locale}）`}
        items={revisions.map((rev) => ({
          revision: rev.revision,
          title: rev.question,
          subtitle: `来源草稿: ${rev.sourceWorkingCopyVersion}`,
          badges: [
            ...(approvedRevision === rev.revision
              ? [{ label: "当前批准指针", tone: "success" as const }]
              : []),
            ...(reviewRevision === rev.revision
              ? [{ label: "审核中", tone: "info" as const, dot: true }]
              : []),
            ...(FAQ_STATE_LABELS[currentVariant?.editorialState ?? "draft"] ===
            "已归档"
              ? [{ label: "变体已归档", tone: "neutral" as const }]
              : []),
          ],
        }))}
        emptyTitle="尚无任何修订"
        emptyDescription="编辑草稿后点击「提交审核」冻结第一个不可变修订。"
        footerNote="批准/退回只作用于送审的那次修订；历史修订与已发布内容保持不变。"
        onSelectDiff={(revision) => {
          setHistoryOpen(false);
          openFaqReview({
            targetKind: "revision",
            revisionNumber: revision,
            initialView: "diff",
          });
        }}
        onSelectFull={(revision) => {
          setHistoryOpen(false);
          openFaqReview({
            targetKind: "revision",
            revisionNumber: revision,
            initialView: "full",
          });
        }}
        canRestore={canRestoreHistory}
        restoreDisabledReason={restoreDisabledReason}
        restoringRevision={
          restoreBusy ? (restoreTarget?.revision ?? null) : null
        }
        onRestoreRevision={(revNum) => {
          const found = revisions.find((r) => r.revision === revNum) ?? null;
          if (!found) return;
          setRestoreError("");
          setRestoreTarget(found);
        }}
        onClose={() => setHistoryOpen(false)}
      />
      {restoreDialog}

      {/* 提交审核确认 */}
      {submitOpen && (
        <ModalDialog
          label="提交审核确认"
          title="提交审核：冻结不可变修订"
          layout="panel"
          size="md"
          onClose={() => setSubmitOpen(false)}
          footer={
            <>
              <Button
                variant="outline"
                type="button"
                onClick={() => setSubmitOpen(false)}
              >
                取消
              </Button>
              <Button
                variant="default"
                type="button"
                onClick={() => void submitForReview()}
                disabled={busy}
              >
                冻结并提交
              </Button>
            </>
          }
        >
          <p className="text-[13px] text-foreground leading-relaxed">
            将把 {locale} 的当前草稿冻结为不可变修订并进入审核；冻结不等于批准。
          </p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            审核期间仍可继续编辑草稿；批准只作用于送审的那次修订。
          </p>
        </ModalDialog>
      )}

      {/* 归档确认 */}
      {archiveOpen && (
        <ModalDialog
          label="归档确认"
          title={`归档语言变体（${locale}）`}
          layout="panel"
          size="md"
          onClose={() => setArchiveOpen(false)}
          footer={
            <>
              <Button
                variant="outline"
                type="button"
                onClick={() => setArchiveOpen(false)}
              >
                取消
              </Button>
              <Button
                variant="destructive"
                type="button"
                disabled={busy}
                onClick={() => void archiveFaq()}
              >
                确认归档
              </Button>
            </>
          }
        >
          <p className="text-[13px] text-foreground leading-relaxed">
            归档后 {locale} 将变为只读且不可恢复；其他语言版本不受影响。
          </p>
        </ModalDialog>
      )}

      {/* 添加语言变体（与文档语言变体共用同一语言目录） */}
      {addLocaleOpen && (
        <AddLocaleDialog
          existingLocales={faq?.locales ?? []}
          deletedLocales={(faq?.deletedVariants ?? []).map((v) => v.locale)}
          initialTargetLocale={addLocaleTarget}
          defaultAudience={audience}
          busy={busy}
          onConfirm={(newLocale, q, p) => void addLocale(newLocale, q, p)}
          onClose={() => setAddLocaleOpen(false)}
        />
      )}

      {/* 删除整条 FAQ -> 移入项目 FAQ 回收站 */}
      {faq && (
        <DeleteFaqModal
          open={deleteFaqOpen}
          faq={faq}
          question={question || draft.question}
          etag={faqEtag}
          loadLatestEtag={() =>
            service.getFaq(faqId).then((res) => {
              setFaq(res.value);
              setFaqEtag(res.etag);
              return res.etag;
            })
          }
          trashService={effectiveTrashService}
          fallbackFocusElement={faqMoreTriggerRef.current}
          onClose={() => setDeleteFaqOpen(false)}
          onDeleted={() => {
            setDeleteFaqOpen(false);
            toast.success("已移入 FAQ 回收站");
            onBack();
          }}
        />
      )}

      {/* 删除当前/指定语言变体 */}
      {faq &&
        deleteVariantLocale &&
        (() => {
          const targetVariant = faqVariantOf(faq, deleteVariantLocale);
          return (
            <DeleteVariantModal
              open
              entityKind="faq"
              entityTitle={question || draft.question}
              locale={deleteVariantLocale}
              editorialState={targetVariant?.editorialState ?? "draft"}
              approvedRevision={targetVariant?.approvedRevision ?? null}
              reviewRevision={targetVariant?.reviewRevision ?? null}
              isDefaultLocale={deleteVariantLocale === defaultLocale}
              fallbackFocusElement={faqMoreTriggerRef.current}
              onClose={() => setDeleteVariantLocale(null)}
              onConfirm={async () => {
                const etagToUse = faqEtag || (await service.getFaq(faqId)).etag;
                const updated = await effectiveTrashService.deleteFaqVariant(
                  faqId,
                  deleteVariantLocale,
                  etagToUse,
                );
                const removedLocale = deleteVariantLocale;
                setFaq(updated.value);
                setFaqEtag(updated.etag);
                setDeleteVariantLocale(null);
                toast.success(`已删除语言变体 ${removedLocale}`);
                if (removedLocale === locale) {
                  const fallback = pickFallbackLocaleAfterDelete(
                    updated.value.locales,
                    defaultLocale,
                  );
                  if (fallback) {
                    setDirty(false);
                    setLocale(fallback);
                  } else {
                    onBack();
                  }
                }
              }}
            />
          );
        })()}

      {/* 彻底删除已删除语言变体 */}
      <PurgeConfirmDialog
        open={purgeVariantLocale !== null}
        itemName={
          purgeVariantLocale
            ? `${question || draft.question} (${purgeVariantLocale})`
            : ""
        }
        itemTypeLabel="FAQ 语言变体"
        busy={purgeVariantBusy}
        error={purgeVariantError}
        returnFocusTarget={faqMoreTriggerRef.current}
        onCancel={() => {
          if (!purgeVariantBusy) setPurgeVariantLocale(null);
        }}
        onConfirm={() => {
          if (!purgeVariantLocale || purgeVariantBusy) return;
          setPurgeVariantBusy(true);
          setPurgeVariantError(null);
          void (async () => {
            try {
              const etagToUse = faqEtag || (await service.getFaq(faqId)).etag;
              await effectiveTrashService.purgeFaqVariant(
                faqId,
                purgeVariantLocale,
                etagToUse,
              );
              const fresh = await service.getFaq(faqId);
              setFaq(fresh.value);
              setFaqEtag(fresh.etag);
              toast.success(`已彻底删除语言变体 ${purgeVariantLocale}`);
              setPurgeVariantLocale(null);
            } catch (err) {
              setPurgeVariantError(
                err instanceof Error ? err.message : "彻底删除语言变体失败",
              );
            } finally {
              setPurgeVariantBusy(false);
            }
          })();
        }}
      />

      {/* 分类管理（与 FAQ 列表共用同一对话框）：归档会解除关联，必须重读 */}
      {categoryManagerOpen && (
        <CategoryManagerDialog
          projectId={projectId}
          service={service}
          writable={writable}
          onClose={() => setCategoryManagerOpen(false)}
          onChanged={() => void refreshCategories()}
        />
      )}

      {/* 并发冲突面板：保留本地输入 + 同批准基准比较 + 确认重载/覆盖 */}
      {conflict &&
        conflictOpen &&
        (() => {
          const sameBasis =
            conflict.comparable &&
            conflict.expectedApprovedRevision ===
              conflict.latestWorkingCopy.approvedRevision;
          const localAnswer = answer ? parseFaqAnswer(answer) : null;
          const serverAnswer = parseFaqAnswer(
            conflict.latestWorkingCopy.answer,
          );
          const localJSON = JSON.stringify(
            {
              question,
              audience,
              answer,
            },
            null,
            2,
          );
          return (
            <ContentConflictDialog
              open
              title={`当前草稿已更新，本地输入已保留（${conflict.locale}）`}
              description="自动保存已暂停。仅比较同一 FAQ、同一语言、同一批准基准的本地输入与服务器最新 WorkingCopy。"
              basisBadgeText={
                <>
                  同一 FAQ · 语言 {conflict.locale} · 本地批准基准：
                  {conflict.expectedApprovedRevision ?? "无"} · 服务器批准基准：
                  {conflict.latestWorkingCopy.approvedRevision ?? "无"}
                </>
              }
              sameBasis={sameBasis}
              hasServerData
              localCard={{
                title: question,
                subtitle: `本地批准基线：${conflict.expectedApprovedRevision ?? "无"}`,
                badge: "当前编辑",
              }}
              serverCard={{
                title: conflict.latestWorkingCopy.question,
                subtitle: `ETag ${conflict.latestETag.slice(0, 18)}… · 批准基线：${conflict.latestWorkingCopy.approvedRevision ?? "无"}`,
                badge: "已持久化",
              }}
              localBlocks={
                localAnswer?.ok
                  ? ((localAnswer.value.content ?? []) as JSONContent[])
                  : null
              }
              serverBlocks={
                serverAnswer.ok
                  ? ((serverAnswer.value.content ?? []) as JSONContent[])
                  : null
              }
              diffEmptyCopy="答案正文相同（差异位于问题或属性字段）。"
              unconvertibleCopy="答案结构无法转换为编辑视图，请复制本地完整草稿人工核对。"
              warningNote="重新加载服务器草稿会丢弃本地未保存修改，需再次确认；保存工作副本不会生成 Revision。"
              localCopyPayload={localJSON}
              previewHost={previewHost}
              busy={busy}
              canOverwrite={sameBasis && !busy}
              onClose={() => setConflictOpen(false)}
              onReloadServer={() => setDiscardConfirmMode("reload")}
              onOverwriteServer={() => setOverwriteConfirmOpen(true)}
            />
          );
        })()}

      {/* 图片选择（复用素材库选择器）；插入/更换结果经统一 handle 回填 */}
      {assetPickerRequest && (
        <AssetPickerModal
          projectId={projectId}
          assetService={assetService}
          demo={demoMode}
          mode={assetPickerRequest.kind === "image" ? "image" : "attachment"}
          initialAssetId={
            assetPickerRequest.mode === "replace"
              ? assetPickerRequest.assetId
              : undefined
          }
          initialAltText={
            assetPickerRequest.mode === "replace"
              ? assetPickerRequest.altText
              : undefined
          }
          onSelect={(result) => {
            const request = assetPickerRequest;
            setAssetPickerRequest(null);
            const handle = kdocRef.current;
            const sizeHint = {
              mediaType: result.mediaType,
              width: result.width,
              height: result.height,
            };
            if (request.mode === "insert") {
              if (request.kind === "image")
                handle?.insertImage(
                  result.assetId,
                  result.altText,
                  result.assetVersion,
                  sizeHint,
                );
              else handle?.insertAttachment(result.assetId);
              return;
            }
            if (!request.blockId) return;
            if (request.kind === "image")
              handle?.replaceAsset(
                request.blockId,
                result.assetId,
                result.altText,
                result.assetVersion,
                sizeHint,
              );
            else handle?.replaceAsset(request.blockId, result.assetId);
          }}
          onClose={() => setAssetPickerRequest(null)}
        />
      )}

      {snippetPickerOpen && writable && !previewMode && (
        <SnippetPickerModal
          projectId={projectId}
          locale={locale}
          snippetService={snippetService}
          assetService={assetService}
          allowLinkedRef={false}
          schemaCompatibilityCheck={(body) =>
            analyzeSnippetSchemaCompatibility(faqSchema, body)
          }
          onInsertCopy={(body, meta) => {
            const res = kdocRef.current?.insertSnippetCopy(body);
            setSnippetPickerOpen(false);
            if (res?.inserted) {
              if (res.degradedKinds.length > 0) {
                setNotice(
                  `已将「${meta.snippetName}」作为可编辑内容插入；以下受限块已自动转换/降级以符合 FAQ 格式：${formatDegradedKinds(res.degradedKinds)}。`,
                );
              } else {
                setNotice(`已将「${meta.snippetName}」作为可编辑内容插入。`);
              }
            } else if (res?.error) {
              setNotice(res.error);
            }
          }}
          onClose={() => setSnippetPickerOpen(false)}
        />
      )}

      {/* 相关文档选择（同 Project 文档）；插入锚点由引擎 handle 保留 */}
      {inlineLinks.picker}
      <ConfirmAction
        open={pendingNavConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setPendingNavConfirm(null);
        }}
        title={
          pendingNavConfirm?.type === "locale"
            ? "切换语言并放弃未保存更改？"
            : "离开 FAQ 编辑器并放弃未保存更改？"
        }
        description="当前存在未保存修改，继续操作将丢失本地输入。建议先保存或复制需要保留的内容。"
        confirmLabel={
          pendingNavConfirm?.type === "locale" ? "继续切换语言" : "确认离开"
        }
        cancelLabel="取消"
        confirmVariant="destructive"
        onConfirm={() => {
          const next = pendingNavConfirm;
          setPendingNavConfirm(null);
          if (!next) return;
          if (next.type === "locale") {
            setLocale(next.locale);
          } else {
            onBack();
          }
        }}
      />
      <ConfirmAction
        open={discardConfirmMode !== null}
        onOpenChange={(open) => {
          if (!open) setDiscardConfirmMode(null);
        }}
        title="丢弃本地修改并重新加载？"
        description="本地未保存的 FAQ 修改将被丢弃并从服务器重新载入。此操作不可撤销。"
        confirmLabel="丢弃并重新加载"
        cancelLabel="取消"
        confirmVariant="destructive"
        onConfirm={() => {
          const mode = discardConfirmMode;
          setDiscardConfirmMode(null);
          if (mode === "copy-and-reload") {
            void copyTextToClipboard(questionRef.current);
            setNotice("本地问题已复制到剪贴板；已载入服务器最新草稿。");
          }
          setConflict(null);
          setConflictOpen(false);
          void reload();
        }}
      />
      <ConfirmAction
        open={overwriteConfirmOpen}
        onOpenChange={setOverwriteConfirmOpen}
        title="用本地内容覆盖服务器草稿？"
        description="已核对差异，确认以服务器最新 ETag 提交本地 FAQ 内容？保存草稿不会生成修订。"
        confirmLabel="确认覆盖服务器草稿"
        cancelLabel="取消"
        confirmVariant="default"
        onConfirm={() => {
          setOverwriteConfirmOpen(false);
          if (!conflict || !answerRef.current) return;
          setBusy(true);
          void (async () => {
            try {
              const saved = await service.saveFaqWorkingCopy(
                faqId,
                locale,
                {
                  expectedApprovedRevision:
                    conflict.latestWorkingCopy.approvedRevision,
                  question: questionRef.current.trim(),
                  audience: audience as CoreFaqWorkingCopy["audience"],
                  answer: structuredClone(answerRef.current!),
                },
                conflict.latestETag,
              );
              setDraft(saved.value);
              setDraftEtag(saved.etag);
              savedSignatureRef.current = JSON.stringify([
                saved.value.question,
                saved.value.audience,
                saved.value.answer,
              ]);
              setSaveState("saved");
              setDirty(false);
              setConflict(null);
              setConflictOpen(false);
              setNotice("已保留本地输入并覆盖服务器草稿。");
              await reload();
            } catch (e) {
              const again = faqConflictOf(e);
              if (again) {
                setConflict(again);
                setConflictOpen(true);
              } else {
                setNotice(e instanceof Error ? e.message : "覆盖保存失败");
              }
            } finally {
              setBusy(false);
            }
          })();
        }}
      />
      {drawingHost.drawingModal}
    </div>
  );
};

/**
 * FAQ 答案保留已有 documentRef 的只读渲染；P3-T034 隐藏了整篇文档插入入口，
 * 段落摘录入口按 ADR-055 第一版不在 FAQ 开放。
 */
