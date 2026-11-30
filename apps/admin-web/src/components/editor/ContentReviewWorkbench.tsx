import React, { useEffect, useMemo, useRef, useState } from "react";
import type { JSONContent } from "@tiptap/core";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import {
  inlineTextDiff,
  prepareKdocPreview,
  type InlineHighlightTarget,
  type KdocPreviewHost,
  type KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
import { KdocDiffView } from "@docfabric/kdoc-editor/react";
import {
  attachKdocMermaid,
  renderKdocHtml,
  type KDocNode,
} from "@docfabric/kdoc-renderer";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  ConsoleIcon,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetTitle,
  Textarea,
} from "@docfabric/ui";
import {
  AsyncState,
  FormField,
  Section,
  StatusBadge,
  type StatusTone,
} from "../patterns/index.ts";
import {
  isZenModeShortcut,
  useLayoutPreferencesOptional,
} from "../layout/layoutPreferences.tsx";
import {
  fullTextBlockVMs,
  parseReviewViewParam,
  type ReviewViewMode,
} from "./revisionFullText.ts";
import type { Revision } from "../../services/editorService.ts";

export interface ContentReviewRevisionItem {
  revision: number;
  title?: string;
  audience?: string | null;
  body: {
    schema: "kdoc";
    version: 1;
    type: "document";
    content: unknown[];
  };
  tag?: string | null;
}

export interface ContentReviewDecisionEntry {
  key: string | number;
  headline: string;
  actor?: string | null;
  reason?: string | null;
  timestamp?: string | null;
}

export interface ContentReviewDraftTarget {
  title: string;
  audience?: string | null;
  body: ContentReviewRevisionItem["body"];
  workingCopyVersion?: string;
  dirty?: boolean;
}

export interface ContentReviewWorkbenchProps {
  entityKind: "document" | "faq" | "snippet";
  entityLabel: string;
  backLabel: string;
  locale: string;
  leftHeaderSlot?: React.ReactNode;
  onBack?: () => void;
  targetMode: "revision" | "draft";
  draftTarget: ContentReviewDraftTarget | null;
  revisions: ContentReviewRevisionItem[];
  targetRev: ContentReviewRevisionItem | null;
  baseRev: ContentReviewRevisionItem | null;
  approvedRevisionNumber: number | null;
  onSelectTarget: (value: string) => void | Promise<void>;
  onSelectBase: (value: string) => void | Promise<void>;
  switchError?: string;
  editorialStatusBadge: React.ReactNode;
  titleFallback: string;
  subtitleLine?: string | null;
  audienceDiff?: {
    baseAudience?: string | null;
    targetAudience?: string | null;
  };
  isArchived: boolean;
  isPendingReviewBadge?: boolean;
  isolationBanner: {
    draftContent: React.ReactNode;
    revisionContent: React.ReactNode;
  };
  isolationSectionNote: string;
  decisionPanel: {
    mode: "approve_and_return" | "approve_only";
    statusBadge: { label: string; tone: StatusTone };
    canApprove: boolean;
    disabledExplanation?: string;
    busy: boolean;
    comment?: string;
    onCommentChange?: (value: string) => void;
    actionError?: string;
    actionSuccess?: string;
    onApprove: () => void | Promise<void>;
    onReturn?: () => void | Promise<void>;
    approveLabel?: string;
    policyNote: string;
  };
  metadataRows: Array<{ label: string; value: React.ReactNode }>;
  metadataFootnote?: string;
  decisions?: ContentReviewDecisionEntry[];
  decisionsTitle?: string;
  previewHost?: KdocPreviewHost | KdocPreviewHostRef | null;
  initialView?: ReviewViewMode;
  highlightBlockId?: string | null;
  highlightInlineTarget?: InlineHighlightTarget | null;
  emptyDiffCopy?: string;
  fullTextEmptyCopy?: string;
}

/** 将 KDoc 正文转换为 KdocDiffView 所需的 Tiptap JSONContent 块列表。 */
function kdocBodyToTiptapBlocks(
  body: ContentReviewRevisionItem["body"] | null | undefined,
): JSONContent[] {
  if (!body) return [];
  const converted = kdocToTiptap(body as Revision["body"]);
  if (converted.ok) {
    return (converted.value.content ?? []) as JSONContent[];
  }
  return Array.isArray(body.content)
    ? (body.content as unknown as JSONContent[])
    : [];
}

/** 在 H1 区域渲染带色觉双通道标记（删除线 + 下划线）的标题内联 Diff。 */
function renderInlineTitleContent(
  baseTitle: string | null,
  targetTitle: string,
): React.ReactNode {
  if (baseTitle === null || baseTitle === targetTitle) {
    return <>《{targetTitle}》</>;
  }
  const spans = inlineTextDiff(baseTitle, targetTitle);
  if (!spans) {
    return (
      <>
        《<del className="kdoc-diff-del">{baseTitle}</del>{" "}
        <ins className="kdoc-diff-ins">{targetTitle}</ins>》
      </>
    );
  }
  return (
    <>
      《
      {spans.map((span, idx) => {
        if (span.kind === "removed") {
          return (
            <del key={idx} className="kdoc-diff-del">
              {span.text}
            </del>
          );
        }
        if (span.kind === "added") {
          return (
            <ins key={idx} className="kdoc-diff-ins">
              {span.text}
            </ins>
          );
        }
        return <React.Fragment key={idx}>{span.text}</React.Fragment>;
      })}
      》
    </>
  );
}

/**
 * Shared full-page diff, read-only preview, and revision approval workbench
 * unified across Document, FAQ, and Snippet.
 */
export const ContentReviewWorkbench: React.FC<ContentReviewWorkbenchProps> = ({
  entityKind,
  entityLabel,
  backLabel,
  locale,
  leftHeaderSlot,
  onBack,
  targetMode,
  draftTarget,
  revisions,
  targetRev,
  baseRev,
  approvedRevisionNumber,
  onSelectTarget,
  onSelectBase,
  switchError,
  editorialStatusBadge,
  titleFallback,
  subtitleLine,
  audienceDiff,
  isArchived,
  isPendingReviewBadge = false,
  isolationBanner,
  isolationSectionNote,
  decisionPanel,
  metadataRows,
  metadataFootnote,
  decisions = [],
  decisionsTitle,
  previewHost,
  initialView,
  highlightBlockId,
  highlightInlineTarget,
  emptyDiffCopy,
  fullTextEmptyCopy,
}) => {
  const layoutPrefs = useLayoutPreferencesOptional();
  const [fallbackZen, setFallbackZen] = useState(false);
  const zenMode = layoutPrefs ? layoutPrefs.zenMode : fallbackZen;
  const setZenMode = layoutPrefs ? layoutPrefs.setZenMode : setFallbackZen;

  const zenModeRef = useRef(zenMode);
  zenModeRef.current = zenMode;
  const setZenModeRef = useRef(setZenMode);
  setZenModeRef.current = setZenMode;

  const [reviewDrawerOpen, setReviewDrawerOpen] = useState(false);
  const reviewDrawerTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!zenMode) {
      setReviewDrawerOpen(false);
    }
  }, [zenMode]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isZenModeShortcut(event)) return;
      if (
        typeof document !== "undefined" &&
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], dialog[open]',
        )
      ) {
        return;
      }
      event.preventDefault();
      setZenModeRef.current(!zenModeRef.current);
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    return () => {
      setZenModeRef.current(false);
    };
  }, []);

  const [diffViewMode, setDiffViewMode] = useState<string>(() =>
    parseReviewViewParam(initialView) === "full" ? "full" : "unified",
  );

  useEffect(() => {
    if (!initialView) return;
    setDiffViewMode((prev) => {
      const next = parseReviewViewParam(initialView);
      if (next === "full") return "full";
      return prev === "full" ? "unified" : prev;
    });
  }, [initialView]);

  const isDraftTarget = targetMode === "draft" && draftTarget !== null;
  const activeTargetBody = isDraftTarget ? draftTarget.body : targetRev?.body;

  const baseBlocks = useMemo(
    () => kdocBodyToTiptapBlocks(baseRev?.body),
    [baseRev],
  );
  const targetBlocks = useMemo(
    () => kdocBodyToTiptapBlocks(activeTargetBody),
    [activeTargetBody],
  );

  const fullBlocks = useMemo(
    () =>
      fullTextBlockVMs(
        activeTargetBody
          ? ({ body: activeTargetBody } as Pick<Revision, "body"> as Revision)
          : null,
      ),
    [activeTargetBody],
  );

  const [fullPreview, setFullPreview] = useState<{
    html: string;
    release: () => void;
  } | null>(null);
  const [fullPreviewError, setFullPreviewError] = useState("");
  const fullBody = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!fullPreview || diffViewMode !== "full" || !fullBody.current) return;
    return attachKdocMermaid(fullBody.current);
  }, [fullPreview, diffViewMode]);

  useEffect(() => {
    if (!highlightBlockId || !fullPreview || diffViewMode !== "full") return;
    const target = fullBody.current?.querySelector<HTMLElement>(
      `[data-block-id="${CSS.escape(highlightBlockId)}"]`,
    );
    if (!target) return;
    for (
      let node = target.parentElement;
      node && node !== fullBody.current;
      node = node.parentElement
    ) {
      if (node instanceof HTMLDetailsElement) node.open = true;
    }
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center" });
    target.classList.add("block-highlight");
    let inlined: Element[] = [];
    if (highlightInlineTarget?.referenceType === "block_link") {
      inlined = [
        ...target.querySelectorAll(
          `a[href="#${CSS.escape(highlightInlineTarget.targetId)}"]`,
        ),
      ];
      for (const el of inlined) el.classList.add("block-inline-highlight");
    }
    return () => {
      target.classList.remove("block-highlight");
      for (const el of inlined) el.classList.remove("block-inline-highlight");
    };
  }, [fullPreview, highlightBlockId, highlightInlineTarget, diffViewMode]);

  const resolvedPreviewHost = useMemo<KdocPreviewHost | null>(() => {
    if (!previewHost) return null;
    return "current" in previewHost ? previewHost.current : previewHost;
  }, [previewHost]);

  useEffect(() => {
    if (!activeTargetBody) {
      setFullPreview(null);
      setFullPreviewError("");
      return;
    }
    if (!resolvedPreviewHost) {
      setFullPreview({
        html: renderKdocHtml(activeTargetBody.content as KDocNode[]),
        release: () => undefined,
      });
      setFullPreviewError("");
      return;
    }
    let canceled = false;
    let release: (() => void) | null = null;
    setFullPreview(null);
    setFullPreviewError("");
    prepareKdocPreview(
      activeTargetBody.content as KDocNode[],
      resolvedPreviewHost,
    )
      .then((prepared) => {
        if (canceled) {
          prepared.release();
          return;
        }
        release = prepared.release;
        setFullPreview(prepared);
      })
      .catch((err: unknown) => {
        if (!canceled) {
          setFullPreviewError(
            err instanceof Error ? err.message : "全文预览准备失败",
          );
        }
      });
    return () => {
      canceled = true;
      release?.();
    };
  }, [activeTargetBody, resolvedPreviewHost]);

  const targetTitle =
    (isDraftTarget ? draftTarget.title : targetRev?.title) || titleFallback;
  const baseTitle =
    baseRev && baseRev.title !== undefined ? baseRev.title : null;
  const titleChanged =
    baseRev !== null && baseTitle !== null && baseTitle !== targetTitle;

  const baseAudience = audienceDiff?.baseAudience ?? null;
  const targetAudience = audienceDiff?.targetAudience ?? null;
  const audienceChanged =
    baseRev !== null &&
    baseAudience !== null &&
    targetAudience !== null &&
    baseAudience !== targetAudience;

  const baseCandidates = revisions.filter(
    (r) => isDraftTarget || !targetRev || r.revision !== targetRev.revision,
  );

  const audienceBadge = audienceChanged ? (
    <Badge variant="warning" data-testid="revision-audience-diff">
      受众：{baseAudience} → {targetAudience}
    </Badge>
  ) : targetAudience ? (
    <Badge variant="outline" data-testid="revision-audience-badge">
      受众：{targetAudience}
    </Badge>
  ) : null;

  const renderFullTextContent = () => (
    <div className="space-y-4">
      <div className="text-xs text-muted-foreground pb-3 border-b border-border break-all">
        {isDraftTarget ? (
          <>
            当前编辑草稿 · 工作副本:{" "}
            <span className="font-mono">
              {draftTarget?.workingCopyVersion ?? "本地未保存"}
            </span>{" "}
            · 语言: {locale} · 共 {fullBlocks.length} 个内容块
          </>
        ) : (
          <>
            不可变快照 · 修订 #{targetRev?.revision ?? "?"} · 语言: {locale} ·
            共 {fullBlocks.length} 个内容块
          </>
        )}
      </div>

      {fullBlocks.length === 0 ? (
        <div className="p-6 text-center text-muted-foreground text-xs bg-muted/30 rounded-lg border border-dashed border-border">
          {fullTextEmptyCopy ??
            (isDraftTarget ? "当前编辑内容没有内容块。" : "该修订没有内容块。")}
        </div>
      ) : (
        <Card className="p-6 sm:p-10 shadow-xs">
          <CardContent className="p-0">
            <div className="space-y-3">
              <h2 className="text-3xl font-bold text-foreground tracking-tight break-words">
                {targetTitle}
              </h2>
              {subtitleLine && (
                <p className="text-xs text-muted-foreground font-normal">
                  {subtitleLine}
                </p>
              )}
              <div className="border-b border-border mt-4" />
            </div>

            <div className="mt-8">
              {fullPreviewError ? (
                <Alert variant="destructive">
                  <ConsoleIcon name="error" size={16} />
                  <AlertDescription>
                    全文预览准备失败：{fullPreviewError}
                  </AlertDescription>
                </Alert>
              ) : fullPreview ? (
                <div
                  ref={fullBody}
                  tabIndex={0}
                  aria-label="只读全文内容预览"
                  className="kdoc-body select-text focus-visible:outline-2 focus-visible:outline-ring rounded-md"
                  dangerouslySetInnerHTML={{
                    __html: fullPreview.html,
                  }}
                />
              ) : (
                <AsyncState
                  state="loading"
                  variant="compact"
                  loadingLabel="正在准备全文…"
                />
              )}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );

  const renderInspectorContent = () => (
    <div className="space-y-4 p-4 sm:p-5">
      {isDraftTarget ? (
        <Section
          headingLevel="h3"
          title={
            <span className="flex items-center gap-1.5 text-sm">
              <ConsoleIcon
                name="compare_arrows"
                size={18}
                className="text-primary"
              />
              草稿对比与提审说明
            </span>
          }
          actions={
            <StatusBadge tone={draftTarget?.dirty ? "warning" : "accent"}>
              {draftTarget?.dirty ? "未保存修改" : "工作副本"}
            </StatusBadge>
          }
        >
          <div className="space-y-3">
            <p className="rounded-lg border border-border bg-muted/50 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
              当前对比目标为正在编辑的可变工作副本，而非已冻结的不可变修订，因此不能在此直接批准或处置。如需将这些修改提交审核，请返回编辑器点击「提交审核」。
            </p>
            {onBack && (
              <Button
                type="button"
                variant="default"
                size="sm"
                onClick={onBack}
                className="w-full"
              >
                <ConsoleIcon name="edit" size={16} />
                <span>返回继续编辑</span>
              </Button>
            )}
          </div>
        </Section>
      ) : (
        <Section
          headingLevel="h3"
          title={
            <span className="flex items-center gap-1.5 text-sm">
              <ConsoleIcon
                name="fact_check"
                size={18}
                className="text-primary"
              />
              审校处置决定
            </span>
          }
          actions={
            <StatusBadge tone={decisionPanel.statusBadge.tone}>
              {decisionPanel.statusBadge.label}
            </StatusBadge>
          }
        >
          <div className="space-y-3">
            {decisionPanel.actionSuccess && (
              <Alert variant="success" role="status">
                <ConsoleIcon name="check_circle" size={16} />
                <AlertDescription className="text-xs leading-relaxed">
                  {decisionPanel.actionSuccess}
                </AlertDescription>
              </Alert>
            )}
            {decisionPanel.actionError && (
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription className="text-xs leading-relaxed">
                  {decisionPanel.actionError}
                </AlertDescription>
              </Alert>
            )}

            {decisionPanel.mode === "approve_and_return" && (
              <FormField
                id="review-reason-input"
                label="审校批注与处置说明"
                disabled={decisionPanel.busy || isArchived}
              >
                <Textarea
                  id="review-reason-input"
                  rows={4}
                  value={decisionPanel.comment ?? ""}
                  onChange={(e) =>
                    decisionPanel.onCommentChange?.(e.target.value)
                  }
                  disabled={decisionPanel.busy || isArchived}
                  placeholder="在此输入给提交人的审核意见；退回修改必须填写退回理由..."
                  className="resize-none text-xs leading-relaxed"
                />
              </FormField>
            )}

            <div className="space-y-2">
              <Button
                type="button"
                variant="default"
                size="sm"
                onClick={() => void decisionPanel.onApprove()}
                disabled={!decisionPanel.canApprove || decisionPanel.busy}
                className="w-full"
              >
                <ConsoleIcon name="check_circle" size={16} />
                <span>{decisionPanel.approveLabel ?? "批准此修订"}</span>
              </Button>

              {decisionPanel.mode === "approve_and_return" &&
                decisionPanel.onReturn && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void decisionPanel.onReturn?.()}
                    disabled={!decisionPanel.canApprove || decisionPanel.busy}
                    className="w-full text-destructive-surface-foreground border-destructive-border hover:bg-destructive-surface"
                  >
                    <ConsoleIcon name="keyboard_return" size={16} />
                    <span>退回修改</span>
                  </Button>
                )}
            </div>

            {!decisionPanel.canApprove && decisionPanel.disabledExplanation && (
              <p className="text-[11px] leading-snug text-muted-foreground">
                {decisionPanel.disabledExplanation}
              </p>
            )}

            <p className="rounded-lg border border-border bg-muted/50 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
              {decisionPanel.policyNote}
            </p>
          </div>
        </Section>
      )}

      <Section
        headingLevel="h3"
        title={
          <span className="flex items-center gap-1.5 text-sm">
            <ConsoleIcon name="assignment" size={18} className="text-primary" />
            {isDraftTarget ? "对比上下文与属性" : "修订属性与上下文"}
          </span>
        }
      >
        <dl className="space-y-2 text-xs">
          {metadataRows.map((row, idx) => (
            <div
              key={`${row.label}-${idx}`}
              className={`flex items-start justify-between gap-3 ${
                idx < metadataRows.length - 1
                  ? "border-b border-border pb-1.5"
                  : ""
              }`}
            >
              <dt className="text-muted-foreground shrink-0">{row.label}</dt>
              <dd className="text-right min-w-0 text-foreground">
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
        {metadataFootnote && (
          <p className="mt-2.5 text-[11px] leading-relaxed text-muted-foreground">
            {metadataFootnote}
          </p>
        )}
      </Section>

      {decisions.length > 0 && (
        <Section
          headingLevel="h3"
          title={
            <span className="flex items-center gap-1.5 text-sm">
              <ConsoleIcon name="history" size={18} className="text-primary" />
              {decisionsTitle ?? `历史审核记录 (${decisions.length})`}
            </span>
          }
        >
          <ol
            tabIndex={0}
            aria-label="历史审核记录列表"
            className="max-h-52 space-y-1.5 overflow-y-auto focus-visible:outline-2 focus-visible:outline-ring rounded-md"
          >
            {decisions.map((d) => (
              <li
                key={d.key}
                className="rounded-lg border border-border bg-muted/40 p-2 text-[11px]"
              >
                <div className="flex justify-between gap-2 font-medium text-foreground">
                  <span>{d.headline}</span>
                  {d.actor && (
                    <span className="truncate text-muted-foreground">
                      {d.actor}
                    </span>
                  )}
                </div>
                {d.reason && (
                  <p className="mt-0.5 text-muted-foreground">“{d.reason}”</p>
                )}
                {d.timestamp && (
                  <div className="mt-0.5 text-[10px] text-muted-foreground">
                    {d.timestamp}
                  </div>
                )}
              </li>
            ))}
          </ol>
        </Section>
      )}

      <Section
        headingLevel="h3"
        title={
          <span className="flex items-center gap-1.5 text-sm">
            <ConsoleIcon
              name="share_location"
              size={18}
              className="text-primary"
            />
            审阅与发布隔离
          </span>
        }
        actions={
          <span className="text-[11px] font-medium text-muted-foreground">
            状态锁定
          </span>
        }
      >
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          {isolationSectionNote}
        </p>
      </Section>
    </div>
  );

  const diffElement = (
    <KdocDiffView
      left={{
        label: baseRev
          ? `基准：修订 #${baseRev.revision}`
          : "初始基线（无上一修订）",
        blocks: baseBlocks,
      }}
      right={{
        label: isDraftTarget
          ? `当前编辑草稿${draftTarget?.dirty ? " (未保存)" : ""}`
          : `当前审校：修订 #${targetRev?.revision ?? "?"}`,
        blocks: targetBlocks,
      }}
      defaultViewMode="unified"
      viewMode={diffViewMode}
      onViewModeChange={setDiffViewMode}
      enableSimilarityMatch
      collapseUnchanged
      fullscreenMode="controlled"
      isFullscreen={zenMode}
      onFullscreenChange={setZenMode}
      previewHost={previewHost}
      highlightedBlockId={highlightBlockId}
      emptyCopy={
        emptyDiffCopy ??
        (isDraftTarget
          ? "当前编辑内容与所选基准修订正文完全一致，无内容块差异。"
          : "两版本正文完全一致，无内容块差异。")
      }
      headerExtraViews={[
        {
          id: "full",
          label: "只读全文",
          render: renderFullTextContent,
        },
      ]}
      className={zenMode ? "flex-1 min-h-0" : undefined}
    />
  );

  return (
    <div
      className="editor-workspace console-palette flex-1 flex flex-col min-w-0 overflow-hidden bg-background text-foreground font-sans"
      data-entity-kind={entityKind}
      data-zen-mode={zenMode ? "true" : undefined}
    >
      {zenMode ? (
        <>
          <header
            data-testid="revision-zen-bar"
            className="editor-actionbar z-20 justify-between gap-2 px-4"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <StatusBadge tone="accent" icon="visibility">
                {isDraftTarget ? "当前草稿对比" : "只读对比审校"}
              </StatusBadge>
              <h1
                data-testid={titleChanged ? "revision-title-diff" : undefined}
                aria-label={
                  titleChanged && baseTitle !== null
                    ? `标题从「${baseTitle}」变更为「${targetTitle}」`
                    : undefined
                }
                className="min-w-0 max-w-md truncate text-sm font-semibold tracking-tight text-foreground"
              >
                {renderInlineTitleContent(baseTitle, targetTitle)}
              </h1>
              {editorialStatusBadge}
              {audienceBadge}
              <Badge variant="outline" className="font-mono text-[11px]">
                #{baseRev?.revision ?? "初始"} →{" "}
                {isDraftTarget ? "当前草稿" : `#${targetRev?.revision ?? "?"}`}
              </Badge>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <Button
                ref={reviewDrawerTriggerRef}
                type="button"
                variant={reviewDrawerOpen ? "secondary" : "default"}
                size="xs"
                data-testid="revision-review-drawer-toggle"
                aria-expanded={reviewDrawerOpen}
                aria-controls="revision-review-drawer-content"
                onClick={() => setReviewDrawerOpen(true)}
              >
                <ConsoleIcon name="fact_check" size={14} />
                <span>审校处置</span>
                {isPendingReviewBadge && (
                  <Badge
                    variant="warning"
                    className="ml-0.5 px-1 py-0 text-[10px]"
                  >
                    待裁定
                  </Badge>
                )}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="revision-zen-exit-btn"
                onClick={() => setZenMode(false)}
              >
                <ConsoleIcon name="close" size={14} />
                <span>退出全屏 (Esc)</span>
              </Button>
            </div>
          </header>

          <section
            aria-label="只读对比审校画布"
            className="flex-1 min-h-0 flex flex-col overflow-hidden bg-background p-3 sm:p-4"
          >
            {diffElement}
          </section>

          <Sheet open={reviewDrawerOpen} onOpenChange={setReviewDrawerOpen}>
            <SheetContent
              id="revision-review-drawer-content"
              side="right"
              showCloseButton={false}
              data-testid="revision-review-drawer"
              aria-describedby={undefined}
              className="console-palette w-[min(420px,100vw)] sm:max-w-[420px] overflow-y-auto p-0 gap-0"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                reviewDrawerTriggerRef.current?.focus({ preventScroll: true });
              }}
            >
              <header className="sticky top-0 z-10 flex min-h-12 items-center justify-between gap-3 border-b border-border bg-card px-4 py-2">
                <SheetTitle className="text-sm font-semibold">
                  审校处置与属性检查器
                </SheetTitle>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭审校处置抽屉"
                  data-testid="revision-review-drawer-close"
                  onClick={() => setReviewDrawerOpen(false)}
                >
                  <ConsoleIcon name="close" size={16} />
                </Button>
              </header>
              {renderInspectorContent()}
            </SheetContent>
          </Sheet>
        </>
      ) : (
        <>
          <header className="z-20 flex flex-shrink-0 flex-col gap-3 border-b border-border bg-card px-4 py-3 text-card-foreground sm:px-6">
            <div className="flex items-center gap-2 min-w-0">
              {leftHeaderSlot && (
                <>
                  {leftHeaderSlot}
                  <span
                    className="h-4 w-px shrink-0 bg-border"
                    aria-hidden="true"
                  />
                </>
              )}
              <nav
                aria-label="审阅面包屑导航"
                className="flex items-center gap-1.5 min-w-0 text-xs font-medium text-muted-foreground"
              >
                <span className="shrink-0">内容</span>
                <span aria-hidden="true" className="shrink-0 text-border">
                  /
                </span>
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  onClick={onBack}
                  className="h-auto shrink-0 p-0 text-xs font-medium text-muted-foreground hover:text-primary hover:no-underline"
                >
                  {entityLabel}
                </Button>
                <span aria-hidden="true" className="shrink-0 text-border">
                  /
                </span>
                <span className="max-w-sm truncate font-semibold text-foreground">
                  《{targetTitle}》
                </span>
                <span aria-hidden="true" className="shrink-0 text-border">
                  /
                </span>
                <Badge variant="secondary" className="shrink-0">
                  {isDraftTarget
                    ? "草稿差异对比"
                    : `修订审校 (#${targetRev?.revision ?? "?"})`}
                </Badge>
              </nav>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                {onBack && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onBack}
                  >
                    <ConsoleIcon name="arrow_back" size={14} />
                    <span>{backLabel}</span>
                  </Button>
                )}

                <div className="hidden h-5 w-px bg-border sm:block" />

                <h1
                  data-testid={titleChanged ? "revision-title-diff" : undefined}
                  aria-label={
                    titleChanged && baseTitle !== null
                      ? `标题从「${baseTitle}」变更为「${targetTitle}」`
                      : undefined
                  }
                  className="max-w-lg break-words text-base font-semibold tracking-tight text-foreground"
                >
                  {renderInlineTitleContent(baseTitle, targetTitle)}
                </h1>

                <div className="flex flex-shrink-0 flex-wrap items-center gap-2">
                  {editorialStatusBadge}

                  <StatusBadge tone="neutral" variant="outline" icon="lock">
                    基准对比：
                    {baseRev
                      ? `修订 #${baseRev.revision}`
                      : "无上一修订 (初始版本)"}
                  </StatusBadge>

                  {audienceBadge}
                </div>
              </div>

              {(revisions.length > 0 || isDraftTarget) && (
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={
                      isDraftTarget
                        ? "__draft__"
                        : targetRev
                          ? String(targetRev.revision)
                          : ""
                    }
                    onValueChange={(value) => void onSelectTarget(value)}
                  >
                    <SelectTrigger
                      aria-label="切换对比目标或修订"
                      size="sm"
                      className="w-[200px]"
                    >
                      <SelectValue placeholder="选择对比目标" />
                    </SelectTrigger>
                    <SelectContent>
                      {draftTarget && (
                        <SelectItem value="__draft__">
                          当前编辑草稿
                          {draftTarget.dirty ? " (未保存)" : ""}
                        </SelectItem>
                      )}
                      {[...revisions]
                        .sort((a, b) => b.revision - a.revision)
                        .map((rev) => (
                          <SelectItem
                            key={rev.revision}
                            value={String(rev.revision)}
                          >
                            修订 #{rev.revision}
                            {rev.tag ? ` (${rev.tag})` : ""}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>

                  <Select
                    value={baseRev ? String(baseRev.revision) : "__initial__"}
                    onValueChange={(value) => void onSelectBase(value)}
                  >
                    <SelectTrigger
                      aria-label="切换对比基准修订"
                      size="sm"
                      className="w-[190px]"
                    >
                      <SelectValue placeholder="对比基准" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__initial__">
                        基准：无上一修订 (初始)
                      </SelectItem>
                      {[...baseCandidates]
                        .sort((a, b) => b.revision - a.revision)
                        .map((rev) => (
                          <SelectItem
                            key={rev.revision}
                            value={String(rev.revision)}
                          >
                            基准：修订 #{rev.revision}
                            {rev.revision === approvedRevisionNumber
                              ? " (已批准)"
                              : ""}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>

            {switchError && (
              <Alert variant="destructive">
                <ConsoleIcon name="error" size={16} />
                <AlertDescription>{switchError}</AlertDescription>
              </Alert>
            )}

            {isDraftTarget ? (
              <Alert
                variant="info"
                role="region"
                aria-label="草稿对比提示"
                className="py-2"
              >
                <ConsoleIcon name="compare_arrows" size={16} />
                <AlertDescription className="text-xs leading-relaxed">
                  {isolationBanner.draftContent}
                </AlertDescription>
              </Alert>
            ) : (
              <Alert
                variant="warning"
                role="region"
                aria-label="隔离保护提示"
                className="py-2"
              >
                <ConsoleIcon name="shield" size={16} />
                <AlertDescription className="text-xs leading-relaxed">
                  {isolationBanner.revisionContent}
                </AlertDescription>
              </Alert>
            )}
          </header>

          <div className="flex-1 flex flex-col xl:flex-row min-h-0 overflow-y-auto xl:overflow-hidden">
            <section
              aria-label="只读对比审校画布"
              className="w-full min-w-0 shrink-0 xl:shrink xl:flex-1 xl:overflow-y-auto flex flex-col bg-card text-card-foreground border-b xl:border-b-0 xl:border-r border-border"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-2 sm:px-6">
                <StatusBadge tone="accent" icon="visibility">
                  {isDraftTarget
                    ? "当前草稿只读对比 (不可行内编辑)"
                    : "只读对比审校模式 (不可行内编辑)"}
                </StatusBadge>
                <span className="text-xs text-muted-foreground break-all">
                  {isDraftTarget ? (
                    <>
                      当前工作副本 · WorkingCopy:{" "}
                      <span className="font-mono">
                        {draftTarget?.workingCopyVersion ?? "本地未保存"}
                      </span>{" "}
                      · 语言: {locale}
                    </>
                  ) : (
                    <>
                      不可变快照 · 修订 #{targetRev?.revision ?? "?"} · 语言:{" "}
                      {locale}
                    </>
                  )}
                </span>
              </div>

              <div className="mx-auto w-full max-w-6xl min-w-0 px-4 py-4 sm:px-6 sm:py-5">
                {diffElement}
              </div>
            </section>

            <aside
              aria-label="审校处置与属性检查器"
              className="flex w-full min-w-0 flex-shrink-0 flex-col border-t border-border bg-background xl:w-96 xl:overflow-y-auto xl:border-l xl:border-t-0"
            >
              {renderInspectorContent()}
            </aside>
          </div>
        </>
      )}
    </div>
  );
};
