import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import type { EditorService, Revision } from "../../services/editorService.ts";
import { EditorError } from "../../services/editorService.ts";
import type { RejectionTemplate } from "../../services/projectAdminService.ts";
import { EditorSession } from "../../editor/editorSession.ts";
import {
  computeInitialReviewSelection,
  selectReviewBase,
  selectReviewTarget,
  type ReviewSelectionState,
} from "../../editor/contentSessionPrimitives.ts";

import type { InlineHighlightTarget } from "@docfabric/kdoc-editor/core";
import { toast } from "@docfabric/ui";
import { AsyncState, CopyableId, StatusBadge } from "../patterns/index.ts";
import { RestoreRevisionDialog } from "./RestoreRevisionDialog.tsx";
import { formatRestoreRevisionError } from "../../editor/restoreRevision.ts";
import type { ReviewViewMode } from "./revisionFullText.ts";
import { type AssetService } from "../../services/assetService.ts";
import { type SnippetService } from "../../services/snippetService.ts";
import {
  emitAnnotationInboxChanged,
  type AnnotationService,
  type DocumentAnnotationThread,
} from "../../services/annotationService.ts";
import { createPreviewHost } from "../../editor/previewHost.ts";
import { ReviewerAssignmentBar } from "./ReviewerAssignmentBar.tsx";
import {
  ContentReviewWorkbench,
  type ContentReviewRevisionItem,
} from "./ContentReviewWorkbench.tsx";
import "@docfabric/kdoc-editor/styles.css";
import { useConsoleServices } from "../../services/consoleServices.ts";

export interface DraftComparisonTarget {
  title: string;
  audience: Revision["audience"];
  body: Revision["body"];
  workingCopyVersion?: string;
  dirty?: boolean;
}

export interface RevisionReviewProps {
  projectId: string;
  documentId: string;
  locale?: string;
  targetMode?: "revision" | "draft";
  targetRevisionNumber?: number;
  baseRevisionNumber?: number | null;
  session?: EditorSession;
  currentDraft?: DraftComparisonTarget;
  service?: EditorService;
  assetService?: AssetService;
  snippetService?: SnippetService;
  annotationService?: AnnotationService;
  demo?: boolean;
  scenario?: string;
  initialView?: ReviewViewMode;
  highlightBlockId?: string | null;
  /** P8-T008: inline target context; block_link marks are matchable in the
   * rendered preview (`a[href="#targetId"]`), documentRef cards are not
   * (the card DOM carries only the node's own id) and fall back to block. */
  highlightInlineTarget?: InlineHighlightTarget | null;
  leftHeaderSlot?: React.ReactNode;
  onDocumentMutated?: () => void;
  onBack?: (info?: {
    editorialMutated?: boolean;
    draftMutated?: boolean;
  }) => void;
}

export const RevisionReview: React.FC<RevisionReviewProps> = ({
  projectId,
  documentId,
  locale = "zh-CN",
  targetMode = "revision",
  targetRevisionNumber,
  baseRevisionNumber,
  session: externalSession,
  currentDraft,
  service: customService,
  assetService: customAssetService,
  snippetService: customSnippetService,
  annotationService: customAnnotationService,
  demo = false,
  scenario = "",
  initialView,
  highlightBlockId,
  highlightInlineTarget,
  leftHeaderSlot,
  onDocumentMutated,
  onBack,
}) => {
  const consoleServices = useConsoleServices(demo);
  const service = useMemo(
    () => customService ?? consoleServices.createEditor(scenario),
    [customService, consoleServices, scenario],
  );

  const assetService = useMemo<AssetService>(
    () => customAssetService ?? consoleServices.asset,
    [customAssetService, consoleServices],
  );

  // P2-T034 / P2-T101：修订差异与全文视图共用同一资源解析上下文，展开图片、附件、片段与文档标题。
  const snippetService = useMemo<SnippetService>(
    () => customSnippetService ?? consoleServices.snippet,
    [customSnippetService, consoleServices],
  );

  const annotationService = useMemo<AnnotationService>(
    () => customAnnotationService ?? consoleServices.annotation,
    [customAnnotationService, consoleServices],
  );

  const previewHost = useMemo(
    () =>
      createPreviewHost({
        locale,
        projectId,
        assetService,
        editorService: service,
        snippetService,
      }),
    [assetService, locale, projectId, service, snippetService],
  );

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorCause, setErrorCause] = useState<unknown>(null);
  const [ownedSession, setOwnedSession] = useState<EditorSession | null>(null);
  const activeSession = externalSession ?? ownedSession;
  const [, renderSession] = useState(0);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [selection, setSelection] = useState<ReviewSelectionState<Revision>>(
    () => ({
      targetKind: targetMode === "draft" ? "draft" : "revision",
      targetRev: null,
      baseRev: null,
      switchError: "",
    }),
  );
  const activeTargetMode = selection.targetKind;
  const targetRev = selection.targetRev;
  const baseRev = selection.baseRev;
  const switchError = selection.switchError;
  const editorialMutatedRef = useRef(false);
  const draftMutatedRef = useRef(false);
  const [restoredDraftOverride, setRestoredDraftOverride] =
    useState<DraftComparisonTarget | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<Revision | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState("");

  const [comment, setComment] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");
  const [rejectionTemplates, setRejectionTemplates] = useState<
    RejectionTemplate[]
  >([]);
  const [openAnnotationsSignal, setOpenAnnotationsSignal] = useState(0);
  const returnReasonOverrideRef = useRef<string | null>(null);
  const projectAdminService = consoleServices.projectAdmin;
  useEffect(() => {
    let live = true;
    projectAdminService
      .getProjectEditorialSettings(projectId)
      .then((res) => {
        if (live) setRejectionTemplates(res.value.rejectionTemplates);
      })
      .catch(() => {
        if (live) setRejectionTemplates([]);
      });
    return () => {
      live = false;
    };
  }, [projectAdminService, projectId]);
  const snapshot = activeSession?.snapshot ?? null;

  useEffect(() => {
    if (!activeSession) return;
    return activeSession.subscribe(() => renderSession((n) => n + 1));
  }, [activeSession]);

  const [annotationThreads, setAnnotationThreads] = useState<
    DocumentAnnotationThread[]
  >([]);
  const [annotationsLoading, setAnnotationsLoading] = useState(false);
  const [annotationsError, setAnnotationsError] = useState("");
  const [annotationsAttempt, setAnnotationsAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    setAnnotationThreads([]);
    setAnnotationsLoading(true);
    setAnnotationsError("");
    annotationService
      .listThreads(documentId, locale, "all", controller.signal)
      .then((res) => {
        if (!live || controller.signal.aborted) return;
        setAnnotationThreads(res.items);
      })
      .catch((err: unknown) => {
        if (!live || controller.signal.aborted) return;
        setAnnotationsError(
          err instanceof Error ? err.message : "加载文档批注失败",
        );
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
  }, [annotationService, documentId, locale, annotationsAttempt]);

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

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    setErrorCause(null);
    try {
      const targetSession =
        externalSession ??
        new EditorSession(
          service,
          await service.load(documentId, locale, projectId),
        );
      if (!externalSession) {
        setOwnedSession(targetSession);
      }

      const revList = await service.history(documentId, locale);
      const initial = computeInitialReviewSelection(revList, {
        targetKind: targetMode === "draft" ? "draft" : "revision",
        revisionNumber: targetRevisionNumber,
        baseRevisionNumber,
        approvedRevision: targetSession.approvedRevision,
        preferredTargetRevision: targetSession.reviewRevision,
      });
      const fetched: Revision[] = [...revList];
      if (initial.missingTargetNum !== null) {
        const extra = await service.getRevision(
          documentId,
          locale,
          initial.missingTargetNum,
        );
        if (extra) fetched.push(extra);
      }
      if (initial.missingBaseNum !== null) {
        const extra = await service.getRevision(
          documentId,
          locale,
          initial.missingBaseNum,
        );
        if (extra) fetched.push(extra);
      }
      const finalSelection =
        fetched.length !== revList.length
          ? computeInitialReviewSelection(fetched, {
              targetKind: targetMode === "draft" ? "draft" : "revision",
              revisionNumber: targetRevisionNumber,
              baseRevisionNumber,
              approvedRevision: targetSession.approvedRevision,
              preferredTargetRevision: targetSession.reviewRevision,
            }).state
          : initial.state;
      setRevisions(fetched);
      setSelection(finalSelection);
    } catch (err: unknown) {
      setErrorCause(err);
      if (err instanceof EditorError) {
        setError(err.message);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError("加载修订审阅数据失败");
      }
    } finally {
      setLoading(false);
    }
  }, [
    externalSession,
    service,
    documentId,
    locale,
    projectId,
    targetMode,
    targetRevisionNumber,
    baseRevisionNumber,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const effectiveDraft = useMemo<DraftComparisonTarget | null>(() => {
    if (restoredDraftOverride) return restoredDraftOverride;
    if (externalSession) {
      return {
        title: externalSession.draft.title,
        audience: externalSession.draft.audience,
        body: externalSession.draft.body,
        workingCopyVersion:
          externalSession.snapshot.draft.value.workingCopyVersion,
        dirty: externalSession.dirty,
      };
    }
    if (currentDraft) return currentDraft;
    const d = snapshot?.draft.value;
    if (!d) return null;
    return {
      title: d.title,
      audience: d.audience,
      body: d.body,
      workingCopyVersion: d.workingCopyVersion,
      dirty: false,
    };
  }, [
    restoredDraftOverride,
    externalSession,
    currentDraft,
    snapshot,
    activeSession?.draft,
    activeSession?.dirty,
  ]);

  const isDraftTarget = activeTargetMode === "draft" && effectiveDraft !== null;

  const ancestorBreadcrumb = useMemo(() => {
    const ancestors = snapshot?.document?.ancestorPath ?? [];
    if (ancestors.length === 0) return null;
    return ancestors.map((a) => a.title).join(" / ");
  }, [snapshot]);

  const busy = Boolean(activeSession?.busy);
  const editorial = snapshot?.editorial.value;
  const canApprove =
    !isDraftTarget &&
    !snapshot?.frozen &&
    Boolean(snapshot?.actions.includes("approve")) &&
    editorial?.editorialState === "in_review" &&
    targetRev?.revision === editorial?.reviewRevision &&
    Boolean(activeSession?.canApprove) &&
    !activeSession?.busy &&
    !activeSession?.pendingOperation &&
    !activeSession?.blocked &&
    !activeSession?.offline &&
    !activeSession?.recoveryPending;

  const handleApprove = async () => {
    if (isDraftTarget || !activeSession || !targetRev || !canApprove) return;
    setActionError("");
    setActionSuccess("");
    try {
      await activeSession.approve(comment.trim() || undefined);
      editorialMutatedRef.current = true;
      if (!externalSession) {
        onDocumentMutated?.();
      }
      setActionSuccess(
        `已批准不可变修订 #${targetRev.revision}。批准只让该修订成为后续快照与构建可选取的候选，不直接发布；线上发布版本继续使用其原快照。`,
      );
    } catch (err: unknown) {
      if (
        err instanceof EditorError &&
        err.code === "UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL"
      ) {
        setActionError(err.message);
        setOpenAnnotationsSignal((value) => value + 1);
      } else if (
        err instanceof EditorError &&
        (err.status === 409 || err.status === 412)
      ) {
        setActionError(
          "审核上下文已变化（409/412 并发冲突），请核对最新状态；您的审校批注已保留。",
        );
      } else if (err instanceof EditorError && err.status === 403) {
        setActionError(
          "无权执行批准操作（403 禁止访问）；您的审校批注已保留。",
        );
      } else if (err instanceof Error) {
        setActionError(`${err.message}；您的审校批注已保留。`);
      } else {
        setActionError("批准失败，本地输入已保留。");
      }
    }
  };

  const handleReturn = async () => {
    const reasonOverride = returnReasonOverrideRef.current;
    returnReasonOverrideRef.current = null;
    if (isDraftTarget || !activeSession || !targetRev || !canApprove) return;
    const reason = (reasonOverride ?? comment).trim();
    if (!reason) {
      const message = "退回修改必须填写退回理由 / 审校批注。";
      setActionError(message);
      throw new Error(message);
    }
    setActionError("");
    setActionSuccess("");
    try {
      await activeSession.returnReview(reason);
      editorialMutatedRef.current = true;
      if (!externalSession) {
        onDocumentMutated?.();
      }
      setActionSuccess(
        `已退回修订 #${targetRev.revision} 至草稿状态，历史已批准基准保持不变。`,
      );
    } catch (err: unknown) {
      if (
        err instanceof EditorError &&
        (err.status === 409 || err.status === 412)
      ) {
        setActionError(
          "审核上下文已变化（409/412 并发冲突），请核对最新状态；您的审校批注已保留。",
        );
      } else if (err instanceof EditorError && err.status === 403) {
        setActionError(
          "无权执行退回操作（403 禁止访问）；您的审校批注已保留。",
        );
      } else if (err instanceof Error) {
        setActionError(`${err.message}；您的审校批注已保留。`);
      } else {
        setActionError("退回失败，本地输入已保留。");
      }
    }
  };

  const ensureRevisionInList = useCallback(
    async (revNum: number, currentList: Revision[]): Promise<Revision[]> => {
      if (currentList.some((r) => r.revision === revNum)) return currentList;
      const fetched = await service.getRevision(documentId, locale, revNum);
      if (!fetched) return currentList;
      const nextList = [...currentList, fetched];
      setRevisions(nextList);
      return nextList;
    },
    [documentId, locale, service],
  );

  const handleSelectTargetRevision = useCallback(
    async (nextValue: string) => {
      setActionError("");
      setActionSuccess("");
      try {
        let list = revisions;
        if (nextValue !== "__draft__") {
          const nextNum = Number(nextValue);
          if (Number.isInteger(nextNum) && nextNum > 0) {
            list = await ensureRevisionInList(nextNum, revisions);
          }
        }
        setSelection((prev) =>
          selectReviewTarget(
            prev,
            list,
            nextValue,
            snapshot?.editorial.value.approvedRevision ?? null,
          ),
        );
      } catch (err: unknown) {
        setSelection((prev) => ({
          ...prev,
          switchError: err instanceof Error ? err.message : "切换修订失败",
        }));
      }
    },
    [ensureRevisionInList, revisions, snapshot],
  );

  const handleSelectBaseRevision = useCallback(
    async (nextValue: string) => {
      try {
        let list = revisions;
        if (nextValue !== "__initial__") {
          const nextNum = Number(nextValue);
          if (Number.isInteger(nextNum) && nextNum > 0) {
            list = await ensureRevisionInList(nextNum, revisions);
          }
        }
        setSelection((prev) => selectReviewBase(prev, list, nextValue));
      } catch (err: unknown) {
        setSelection((prev) => ({
          ...prev,
          switchError: err instanceof Error ? err.message : "切换对比基准失败",
        }));
      }
    },
    [ensureRevisionInList, revisions],
  );

  if (loading) {
    return (
      <main className="editor-workspace console-palette flex-1 flex flex-col min-w-0 bg-background">
        {leftHeaderSlot && (
          <div className="editor-actionbar">{leftHeaderSlot}</div>
        )}
        <AsyncState
          state="loading"
          variant="page"
          loadingLabel="正在加载修订审阅与差异…"
        />
      </main>
    );
  }

  if (error || !snapshot) {
    return (
      <main className="editor-workspace console-palette flex-1 flex flex-col min-w-0 bg-background">
        {leftHeaderSlot && (
          <div className="editor-actionbar">{leftHeaderSlot}</div>
        )}
        <AsyncState
          variant="page"
          error={{ message: error ?? "未找到文档上下文", err: errorCause }}
          title="加载审阅失败"
          primaryAction={{ label: "重试", onClick: () => void loadData() }}
          secondaryAction={
            onBack
              ? {
                  label: "← 返回文档",
                  onClick: () =>
                    onBack({ editorialMutated: editorialMutatedRef.current }),
                }
              : undefined
          }
        />
      </main>
    );
  }

  const doc = snapshot.document;
  const targetTitleFallback =
    doc.variants.find((v) => v.locale === locale)?.title || "未命名文档";
  const isPendingReview = editorial?.editorialState === "in_review";
  const isApproved = editorial?.editorialState === "approved";
  const isArchived =
    snapshot.frozen || editorial?.editorialState === "archived";
  const viewingPendingTarget =
    !isDraftTarget &&
    isPendingReview &&
    targetRev?.revision === editorial?.reviewRevision;

  const submitDecision =
    !isDraftTarget && targetRev && editorial
      ? ([...editorial.decisions]
          .reverse()
          .find(
            (d) => d.action === "submit" && d.revision === targetRev.revision,
          ) ?? null)
      : null;

  const editorialStatusBadge = isDraftTarget ? (
    <StatusBadge
      tone={effectiveDraft.dirty ? "warning" : "accent"}
      dot={Boolean(effectiveDraft.dirty)}
    >
      当前编辑文档{effectiveDraft.dirty ? " (未保存)" : " (草稿)"}
    </StatusBadge>
  ) : isPendingReview ? (
    <StatusBadge tone="warning" dot>
      审核中 (待审修订 #
      {editorial?.reviewRevision ?? targetRev?.revision ?? "?"})
    </StatusBadge>
  ) : isApproved ? (
    <StatusBadge tone="success" icon="check_circle">
      已批准 (修订 #{editorial?.approvedRevision ?? targetRev?.revision ?? "?"})
    </StatusBadge>
  ) : isArchived ? (
    <StatusBadge tone="neutral">已归档</StatusBadge>
  ) : (
    <StatusBadge tone="neutral">
      草稿 (修订 #{targetRev?.revision ?? "?"})
    </StatusBadge>
  );

  const mappedRevisions: ContentReviewRevisionItem[] = revisions.map((rev) => {
    const tags = [
      rev.revision === editorial?.reviewRevision ? "待审" : null,
      rev.revision === editorial?.approvedRevision ? "已批准" : null,
    ]
      .filter(Boolean)
      .join("·");
    return {
      revision: rev.revision,
      title: rev.title,
      audience: rev.audience,
      body: rev.body,
      tag: tags || null,
    };
  });

  const mappedTargetRev = targetRev
    ? (mappedRevisions.find((r) => r.revision === targetRev.revision) ?? {
        revision: targetRev.revision,
        title: targetRev.title,
        audience: targetRev.audience,
        body: targetRev.body,
      })
    : null;
  const mappedBaseRev = baseRev
    ? (mappedRevisions.find((r) => r.revision === baseRev.revision) ?? {
        revision: baseRev.revision,
        title: baseRev.title,
        audience: baseRev.audience,
        body: baseRev.body,
      })
    : null;

  const metadataRows = [
    {
      label: isDraftTarget ? "对比目标" : "审校修订",
      value: (
        <span className="font-mono font-semibold text-primary">
          {isDraftTarget
            ? `当前编辑文档 (基于 #${baseRev?.revision ?? "初始"})`
            : `修订 #${targetRev?.revision ?? "?"} (基于 #${baseRev?.revision ?? "初始"})`}
        </span>
      ),
    },
    {
      label: isDraftTarget ? "当前工作副本" : "来源工作副本",
      value: (
        <span className="break-all font-mono text-xs leading-relaxed">
          {isDraftTarget
            ? (effectiveDraft?.workingCopyVersion ?? "本地未保存")
            : (targetRev?.sourceWorkingCopyVersion ?? "未知")}
        </span>
      ),
    },
    ...(isDraftTarget
      ? [
          {
            label: "当前批准指针",
            value: (
              <span className="font-mono">
                {editorial?.approvedRevision !== null &&
                editorial?.approvedRevision !== undefined
                  ? `修订 #${editorial.approvedRevision}`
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
            value: (
              <div className="flex flex-wrap items-center justify-end gap-1.5 font-medium">
                <span>{submitDecision.actorDisplayName ?? "已移除成员"}</span>
                <CopyableId
                  value={submitDecision.actorId}
                  label="提交人 ID"
                  truncate={{ head: 8, tail: 4 }}
                />
              </div>
            ),
          },
          {
            label: "提交时间",
            value: new Date(submitDecision.createdAt).toLocaleString("zh-CN"),
          },
        ]
      : []),
    ...(editorial
      ? [
          {
            label: "指派审阅人",
            value: (
              <span className="font-medium">
                {editorial.assignedReviewerDisplayName ??
                  (editorial.assignedReviewerUserId ? "已移除成员" : "未指派")}
              </span>
            ),
          },
        ]
      : []),
    {
      label: "归属空间 (Space)",
      value: <span className="font-medium">{snapshot.spaceName}</span>,
    },
    {
      label: "所在位置",
      value: doc.ancestorPath?.length
        ? doc.ancestorPath.map((a) => a.title).join(" / ")
        : "空间根目录",
    },
  ];

  const mappedDecisions = (editorial?.decisions ?? []).map((d) => ({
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

  const canRestoreDraft =
    !isDraftTarget &&
    !isArchived &&
    Boolean(activeSession?.canRestoreRevision) &&
    !busy &&
    !restoreBusy;
  const restoreDisabledReason = isArchived
    ? "当前文档、空间或项目已归档冻结，无法还原草稿。"
    : !snapshot?.actions.includes("edit")
      ? "当前账号只有只读权限，无法修改草稿。"
      : activeSession?.offline
        ? "当前处于离线状态，联网后才可还原草稿。"
        : activeSession?.recoveryPending
          ? "请先处理本地未保存缓存，再还原历史修订。"
          : activeSession?.conflict || activeSession?.blocked
            ? "请先比较并解决当前草稿冲突，再还原历史修订。"
            : busy || restoreBusy
              ? "当前有操作正在进行，请稍候。"
              : undefined;

  const handleConfirmRestore = async () => {
    if (!activeSession || !snapshot || !restoreTarget || restoreBusy) return;
    const target = restoreTarget;
    setRestoreBusy(true);
    setRestoreError("");
    try {
      await activeSession.restoreFromRevision(target);
      setRestoredDraftOverride({
        title: activeSession.draft.title,
        audience: activeSession.draft.audience,
        body: structuredClone(activeSession.draft.body),
        workingCopyVersion:
          activeSession.snapshot.draft.value.workingCopyVersion,
        dirty: false,
      });
      draftMutatedRef.current = true;
      setRestoreTarget(null);
      toast.success(
        `已将修订 #${target.revision} 还原为当前草稿（未生成新修订）。`,
      );
      if (onBack) {
        onBack({
          editorialMutated: editorialMutatedRef.current,
          draftMutated: true,
        });
      } else {
        if (!externalSession) {
          onDocumentMutated?.();
        }
        setActionSuccess(
          `已将修订 #${target.revision} 还原为当前可编辑草稿（未生成新修订）。`,
        );
      }
    } catch (err: unknown) {
      setRestoreError(formatRestoreRevisionError(err));
    } finally {
      setRestoreBusy(false);
    }
  };

  const disabledExplanation = !snapshot.actions.includes("approve")
    ? "当前账号无审校批准权限 (仅支持查看)。"
    : activeSession?.offline
      ? "当前处于离线状态，联网后才可提交审校决定。"
      : activeSession?.recoveryPending
        ? "当前草稿有待处理的本地恢复缓存，请返回编辑器处理后再提交审校决定。"
        : activeSession?.blocked
          ? "当前编辑会话存在未解决的保存或并发冲突，请返回编辑器处理后再操作。"
          : isPendingReview && !viewingPendingTarget
            ? `当前查看修订 #${targetRev?.revision ?? "?"} 非待审目标修订 #${editorial?.reviewRevision ?? "?"}，切换回待审修订后才可裁定。`
            : !isPendingReview
              ? "当前修订非待审状态，无法提交审校决定。"
              : "只读模式。";

  return (
    <>
      {activeSession && (
        <ReviewerAssignmentBar
          session={activeSession}
          disabled={isArchived}
          compact
        />
      )}
      <ContentReviewWorkbench
        entityKind="document"
        entityLabel="文档"
        backLabel="返回文档"
        locale={locale}
        leftHeaderSlot={leftHeaderSlot}
        onBack={
          onBack
            ? () =>
                onBack({
                  editorialMutated: editorialMutatedRef.current,
                  draftMutated: draftMutatedRef.current,
                })
            : undefined
        }
        targetMode={activeTargetMode}
        draftTarget={
          effectiveDraft
            ? {
                title: effectiveDraft.title,
                audience: effectiveDraft.audience,
                body: effectiveDraft.body,
                workingCopyVersion: effectiveDraft.workingCopyVersion,
                dirty: effectiveDraft.dirty,
              }
            : null
        }
        revisions={mappedRevisions}
        targetRev={mappedTargetRev}
        baseRev={mappedBaseRev}
        approvedRevisionNumber={editorial?.approvedRevision ?? null}
        onSelectTarget={handleSelectTargetRevision}
        onSelectBase={handleSelectBaseRevision}
        switchError={switchError}
        editorialStatusBadge={editorialStatusBadge}
        titleFallback={targetTitleFallback}
        subtitleLine={`${snapshot.spaceName}${ancestorBreadcrumb ? ` / ${ancestorBreadcrumb}` : ""}`}
        audienceDiff={{
          baseAudience: baseRev?.audience ?? null,
          targetAudience: isDraftTarget
            ? (effectiveDraft?.audience ?? null)
            : (targetRev?.audience ?? null),
        }}
        isArchived={isArchived}
        isPendingReviewBadge={isPendingReview}
        isolationBanner={{
          draftContent: (
            <>
              <span className="font-semibold">草稿对比提示：</span>
              当前正在将<span className="font-medium">「当前编辑文档」</span>与
              {baseRev
                ? `不可变修订 #${baseRev.revision}${baseRev.revision === editorial?.approvedRevision ? "（当前已批准）" : ""}`
                : "初始空白基线"}
              进行差异对比。此对比仅用于核对当前修改，不会生成
              Revision，也不影响线上已激活版本；如需提审，请返回编辑器点击「提交审核」。
            </>
          ),
          revisionContent: (
            <>
              <span className="font-semibold">隔离保护提示：</span>
              当前正在查看不可变修订 #
              {targetRev?.revision ?? editorial?.reviewRevision ?? "?"}。
              当前线上已激活的发布版本继续固定其自身快照中的已批准修订
              {baseRev ? `（对比基准修订 #${baseRev.revision}）` : ""}
              ；修订 #{targetRev?.revision ??
                editorial?.reviewRevision ??
                "?"}{" "}
              获得批准后，只成为后续快照与构建可选取的候选，绝不直接改动线上激活版本。
            </>
          ),
        }}
        isolationSectionNote="本次审核只操作文档的精确修订与审核指针。线上站点继续使用各自 Publication 快照内固定的已批准修订；只有重新生成快照、构建并显式激活后，新的批准才会进入线上内容。"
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
          canApprove,
          disabledExplanation,
          busy,
          comment,
          onCommentChange: setComment,
          actionError,
          actionSuccess,
          onApprove: handleApprove,
          onReturn: (reasonOverride?: string) => {
            if (reasonOverride !== undefined) {
              returnReasonOverrideRef.current = reasonOverride;
            }
            return handleReturn();
          },
          rejectionTemplates,
          policyNote:
            "批准只让本修订成为后续快照与构建可选取的候选，不直接发布。退回必须填写理由并保留最后批准的基准修订。",
        }}
        unresolvedAnnotationPolicy={
          editorial?.unresolvedAnnotationPolicy ?? "warn"
        }
        openAnnotationsSignal={openAnnotationsSignal}
        metadataRows={metadataRows}
        metadataFootnote="受众分类只用于内容筛选，不构成站点鉴权；公开站点包含非 Public 分类时仍由发布前的风险确认拦截。"
        decisions={mappedDecisions}
        previewHost={previewHost}
        initialView={initialView}
        highlightBlockId={highlightBlockId}
        highlightInlineTarget={highlightInlineTarget}
        emptyDiffCopy={
          isDraftTarget
            ? "当前编辑文档与所选基准修订正文完全一致，无内容块差异。"
            : "两版本正文完全一致，无内容块差异。"
        }
        fullTextEmptyCopy={
          isDraftTarget ? "当前编辑文档没有内容块。" : "该修订没有内容块。"
        }
        restoreAction={
          !isDraftTarget && targetRev
            ? {
                canRestore: canRestoreDraft,
                disabledReason: restoreDisabledReason,
                busy: restoreBusy,
                onRestore: () => {
                  setRestoreError("");
                  setRestoreTarget(targetRev);
                },
              }
            : undefined
        }
        annotations={{
          threads: annotationThreads,
          loading: annotationsLoading,
          loadError: annotationsError,
          onRetryLoad: () => setAnnotationsAttempt((n) => n + 1),
          archived: isArchived,
          canAnnotate: !isArchived,
          fetchMentionCandidates: async (query, signal) => {
            const res = await annotationService.listMentionCandidates(
              documentId,
              {
                q: query,
                limit: 10,
                signal,
              },
            );
            return res.items;
          },
          onCreateThread: async (input) => {
            const created = await annotationService.createThread(documentId, {
              locale,
              anchor: input.anchor,
              anchorContext:
                input.anchorContext ??
                (isDraftTarget
                  ? { source: "working_copy" }
                  : {
                      source: "revision",
                      revisionNumber: targetRev?.revision ?? null,
                    }),
              body: input.body,
              mentionedUserIds: input.mentionedUserIds,
            });
            replaceAnnotationThread(created.value);
            emitAnnotationInboxChanged({ projectId });
          },
          onCreateComment: async (input) => {
            await annotationService.createComment(documentId, input.threadId, {
              body: input.body,
              mentionedUserIds: input.mentionedUserIds,
            });
            const updated = await annotationService.getThread(
              documentId,
              input.threadId,
            );
            replaceAnnotationThread(updated.value);
            emitAnnotationInboxChanged({ projectId });
          },
          onUpdateComment: async (input) => {
            await annotationService.updateComment(
              documentId,
              input.threadId,
              input.commentId,
              {
                body: input.body,
                mentionedUserIds: input.mentionedUserIds,
              },
              input.etag,
            );
            const updated = await annotationService.getThread(
              documentId,
              input.threadId,
            );
            replaceAnnotationThread(updated.value);
            emitAnnotationInboxChanged({ projectId });
          },
          onDeleteComment: async (input) => {
            await annotationService.deleteComment(
              documentId,
              input.threadId,
              input.commentId,
              input.etag,
            );
            const updated = await annotationService.getThread(
              documentId,
              input.threadId,
            );
            replaceAnnotationThread(updated.value);
            emitAnnotationInboxChanged({ projectId });
          },
          onResolveThread: async (thread) => {
            const updated = await annotationService.resolveThread(
              documentId,
              thread.threadId,
              thread.etag,
            );
            replaceAnnotationThread(updated.value);
            emitAnnotationInboxChanged({ projectId });
          },
          onReopenThread: async (thread) => {
            const updated = await annotationService.reopenThread(
              documentId,
              thread.threadId,
              thread.etag,
            );
            replaceAnnotationThread(updated.value);
            emitAnnotationInboxChanged({ projectId });
          },
          onDeleteThread: async (thread) => {
            await annotationService.deleteThread(
              documentId,
              thread.threadId,
              thread.etag,
            );
            setAnnotationThreads((prev) =>
              prev.filter((t) => t.threadId !== thread.threadId),
            );
            emitAnnotationInboxChanged({ projectId });
          },
        }}
      />
      <RestoreRevisionDialog
        open={restoreTarget !== null}
        revision={restoreTarget?.revision ?? null}
        revisionTitle={restoreTarget?.title ?? null}
        dirty={Boolean(effectiveDraft?.dirty)}
        busy={restoreBusy}
        error={restoreError}
        extraNote="仅恢复标题、受众与正文内容，不影响 Slug、负责人或目录位置。"
        onConfirm={handleConfirmRestore}
        onClose={() => {
          if (!restoreBusy) {
            setRestoreTarget(null);
            setRestoreError("");
          }
        }}
      />
    </>
  );
};
