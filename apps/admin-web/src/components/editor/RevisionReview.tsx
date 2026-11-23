import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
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
  Textarea,
} from "@docfabric/ui";
import type {
  EditorService,
  EditorSnapshot,
  Revision,
} from "../../services/editorService.ts";
import {
  HttpEditorService,
  EditorError,
} from "../../services/editorService.ts";
import { FixtureEditorService } from "../../fixtures/editorFixture.ts";
import type { InlineHighlightTarget } from "@docfabric/kdoc-editor/core";
import {
  compareRevisions,
  lineDiff,
  type BlockDifference,
} from "../../editor/draftRecovery.ts";
import {
  AsyncState,
  CopyableId,
  FormField,
  Section,
  StatusBadge,
  formatTruncatedId,
} from "../patterns/index.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import {
  fullTextBlockVMs,
  parseReviewViewParam,
  type ReviewViewMode,
} from "./revisionFullText.ts";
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
import type { KDocNode } from "@docfabric/kdoc-renderer";
import { prepareKdocPreview } from "@docfabric/kdoc-editor/core";
import { createPreviewHost } from "../../editor/previewHost.ts";
import "@docfabric/kdoc-editor/styles.css";

export interface RevisionReviewProps {
  projectId: string;
  documentId: string;
  locale?: string;
  targetRevisionNumber?: number;
  baseRevisionNumber?: number | null;
  service?: EditorService;
  assetService?: AssetService;
  demo?: boolean;
  scenario?: string;
  initialView?: ReviewViewMode;
  highlightBlockId?: string | null;
  /** P8-T008: inline target context; block_link marks are matchable in the
   * rendered preview (`a[href="#targetId"]`), documentRef cards are not
   * (the card DOM carries only the node's own id) and fall back to block. */
  highlightInlineTarget?: InlineHighlightTarget | null;
  leftHeaderSlot?: React.ReactNode;
  onBack?: () => void;
}

function renderBlockContent(block: unknown): string {
  if (!block || typeof block !== "object") return "";
  const b = block as {
    text?: string;
    type?: string;
    content?: unknown[];
    attrs?: Record<string, unknown>;
  };
  if (typeof b.text === "string") return b.text;
  if (Array.isArray(b.content)) {
    return b.content.map(renderBlockContent).join("");
  }
  if (b.attrs) {
    if (typeof b.attrs.text === "string") return b.attrs.text;
    if (typeof b.attrs.altText === "string")
      return `[图片: ${b.attrs.altText}]`;
    if (typeof b.attrs.snippetId === "string")
      return `[片段引用: ${b.attrs.snippetId} #r${b.attrs.revision ?? ""}]`;
    return JSON.stringify(b.attrs);
  }
  return "";
}

export const RevisionReview: React.FC<RevisionReviewProps> = ({
  projectId,
  documentId,
  locale = "zh-CN",
  targetRevisionNumber,
  baseRevisionNumber,
  service: customService,
  assetService: customAssetService,
  demo = false,
  scenario = "",
  initialView,
  highlightBlockId,
  highlightInlineTarget,
  leftHeaderSlot,
  onBack,
}) => {
  const service = useMemo(() => {
    if (customService) return customService;
    if (demo) return new FixtureEditorService(scenario);
    return new HttpEditorService(DEFAULT_API_BASE_URL, "");
  }, [customService, demo, scenario]);

  const assetService = useMemo<AssetService>(() => {
    if (customAssetService) return customAssetService;
    if (demo) return new FixtureAssetService();
    return new HttpAssetService(DEFAULT_API_BASE_URL, NO_HEADERS);
  }, [customAssetService, demo]);
  // P2-T034：全文中的 snippetRef 需要按精确修订展开；与编辑器的片段
  // 预览共用同一解析上下文。
  const snippetService = useMemo<SnippetService>(() => {
    if (demo) return new FixtureSnippetService();
    return new HttpSnippetService(DEFAULT_API_BASE_URL, NO_HEADERS);
  }, [demo]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorCause, setErrorCause] = useState<unknown>(null);
  const [snapshot, setSnapshot] = useState<EditorSnapshot | null>(null);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [targetRev, setTargetRev] = useState<Revision | null>(null);
  const [baseRev, setBaseRev] = useState<Revision | null>(null);
  const [switchError, setSwitchError] = useState("");

  // Inspector actions
  const [comment, setComment] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const [expandedLines, setExpandedLines] = useState<Record<string, boolean>>(
    {},
  );
  // P2-T022: 全文 / 差异 view toggle. The initial view is seeded once from
  // the deep link (mode=review&view=full); toggling is plain local state —
  // it never re-runs loadData and never resets the current target revision.
  const [viewMode, setViewMode] = useState<"diff" | "full">(
    parseReviewViewParam(initialView),
  );

  useEffect(() => {
    if (initialView) {
      setViewMode(parseReviewViewParam(initialView));
    }
  }, [initialView]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    setErrorCause(null);
    try {
      const snap = await service.load(documentId, locale, projectId);
      setSnapshot(snap);

      const revList = await service.history(documentId, locale);
      setRevisions(revList);
      setSwitchError("");

      // Determine target revision
      let targetNum = targetRevisionNumber;
      if (targetNum === undefined) {
        if (snap.editorial.value.reviewRevision !== null) {
          targetNum = snap.editorial.value.reviewRevision;
        } else if (snap.editorial.value.approvedRevision !== null) {
          targetNum = snap.editorial.value.approvedRevision;
        } else if (revList.length > 0) {
          targetNum = revList[revList.length - 1].revision;
        }
      }

      let target = targetNum
        ? (revList.find((r) => r.revision === targetNum) ?? null)
        : null;
      if (!target && targetNum) {
        target = await service.getRevision(documentId, locale, targetNum);
      }
      setTargetRev(target);

      // Determine base revision
      let baseNum = baseRevisionNumber;
      if (baseNum === undefined) {
        if (
          snap.editorial.value.approvedRevision !== null &&
          snap.editorial.value.approvedRevision !== targetNum
        ) {
          baseNum = snap.editorial.value.approvedRevision;
        } else if (target) {
          // Preceding revision in ascending list
          const idx = revList.findIndex((r) => r.revision === target!.revision);
          if (idx > 0) {
            baseNum = revList[idx - 1].revision;
          } else {
            baseNum = null;
          }
        } else {
          baseNum = null;
        }
      }

      let base: Revision | null = null;
      if (baseNum !== null && baseNum !== undefined) {
        base = revList.find((r) => r.revision === baseNum) ?? null;
        if (!base) {
          base = await service.getRevision(documentId, locale, baseNum);
        }
      }
      setBaseRev(base);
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
    service,
    documentId,
    locale,
    projectId,
    targetRevisionNumber,
    baseRevisionNumber,
  ]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Diff calculation
  const diffItems = useMemo<BlockDifference[]>(() => {
    if (!targetRev) return [];
    return compareRevisions(baseRev, targetRev);
  }, [baseRev, targetRev]);

  const stats = useMemo(() => {
    let added = 0;
    let modified = 0;
    let deleted = 0;
    for (const d of diffItems) {
      if (d.kind === "added") added++;
      else if (d.kind === "removed") deleted++;
      else if (d.kind === "changed" || d.kind === "moved") modified++;
    }
    return {
      total: added + modified + deleted,
      added,
      modified,
      deleted,
    };
  }, [diffItems]);

  // Unchanged blocks in target
  const unchangedBlocks = useMemo(() => {
    if (!targetRev || !baseRev) return [];
    const changedIds = new Set(diffItems.map((d) => d.id));
    return (targetRev.body?.content ?? []).filter(
      (b) => !changedIds.has(String(b?.id)),
    );
  }, [targetRev, baseRev, diffItems]);

  // P2-T022: the full-text canvas maps over exactly the immutable target
  // revision's own KDoc body blocks through the shared read-only pipeline.
  const fullBlocks = useMemo(() => fullTextBlockVMs(targetRev), [targetRev]);

  // P2-T034: the full-text view renders through the shared KDoc presentation
  // layer. All references are resolved up front (Blob URLs, pinned snippet
  // revisions, target document titles); the effect releases them on change.
  const [fullPreview, setFullPreview] = useState<{
    html: string;
    release: () => void;
  } | null>(null);
  const [fullPreviewError, setFullPreviewError] = useState("");
  const fullBody = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!highlightBlockId || !fullPreview || viewMode !== "full") return;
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
    // P8-T008: flash the exact link text inside the block when the deep link
    // carries a block_link inline target. Rendered documentRef cards carry no
    // documentId in their DOM, so document_reference falls back to the block.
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
  }, [fullPreview, highlightBlockId, highlightInlineTarget, viewMode]);
  useEffect(() => {
    if (!targetRev) {
      setFullPreview(null);
      setFullPreviewError("");
      return;
    }
    let canceled = false;
    let release: (() => void) | null = null;
    // 切换修订时先清空旧正文，避免异步解析期间继续显示上一修订的全文。
    setFullPreview(null);
    setFullPreviewError("");
    prepareKdocPreview(
      targetRev.body.content as KDocNode[],
      createPreviewHost({
        locale,
        projectId,
        assetService,
        editorService: service,
        snippetService,
      }),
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
        if (!canceled)
          setFullPreviewError(
            err instanceof Error ? err.message : "全文预览准备失败",
          );
      });
    return () => {
      canceled = true;
      release?.();
    };
  }, [targetRev, locale, projectId, assetService, service, snippetService]);

  const ancestorBreadcrumb = useMemo(() => {
    const ancestors = snapshot?.document?.ancestorPath ?? [];
    if (ancestors.length === 0) return null;
    return ancestors.map((a) => a.title).join(" / ");
  }, [snapshot]);

  // Action permissions and status
  const editorial = snapshot?.editorial.value;
  const canApprove =
    !snapshot?.frozen &&
    snapshot?.actions.includes("approve") &&
    editorial?.editorialState === "in_review" &&
    targetRev?.revision === editorial?.reviewRevision;

  const handleApprove = async () => {
    if (!snapshot || !targetRev || busy) return;
    setBusy(true);
    setActionError("");
    setActionSuccess("");
    try {
      const ed = snapshot.editorial.value;
      const key = crypto.randomUUID();
      const updated = await service.decide(
        documentId,
        locale,
        {
          action: "approve",
          revision: targetRev.revision,
          expectedApprovedRevision: ed.approvedRevision,
          ...(comment.trim() ? { reason: comment.trim() } : {}),
        },
        snapshot.editorial.etag,
        key,
      );
      setSnapshot({
        ...snapshot,
        editorial: updated,
      });
      setActionSuccess(
        `已批准不可变修订 #${targetRev.revision}。批准只让该修订成为后续快照与构建可选取的候选，不直接发布；线上 Publication 继续使用其原快照。`,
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
          "无权执行批准操作（403 禁止访问）；您的审校批注已保留。",
        );
      } else if (err instanceof Error) {
        setActionError(`${err.message}；您的审校批注已保留。`);
      } else {
        setActionError("批准失败，本地输入已保留。");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleReturn = async () => {
    if (!snapshot || !targetRev || busy) return;
    if (!comment || !comment.trim()) {
      setActionError("退回修改必须填写退回理由 / 审校批注。");
      return;
    }
    setBusy(true);
    setActionError("");
    setActionSuccess("");
    try {
      const ed = snapshot.editorial.value;
      const key = crypto.randomUUID();
      const updated = await service.decide(
        documentId,
        locale,
        {
          action: "return",
          revision: targetRev.revision,
          expectedApprovedRevision: ed.approvedRevision,
          reason: comment.trim(),
        },
        snapshot.editorial.etag,
        key,
      );
      setSnapshot({
        ...snapshot,
        editorial: updated,
      });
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
    } finally {
      setBusy(false);
    }
  };

  const resolveRevisionByNumber = useCallback(
    async (revNum: number): Promise<Revision | null> => {
      const cached = revisions.find((r) => r.revision === revNum) ?? null;
      if (cached) return cached;
      return service.getRevision(documentId, locale, revNum);
    },
    [documentId, locale, revisions, service],
  );

  const handleSelectTargetRevision = useCallback(
    async (nextValue: string) => {
      const nextNum = Number(nextValue);
      if (!Number.isInteger(nextNum) || nextNum <= 0) return;
      setSwitchError("");
      setActionError("");
      setActionSuccess("");
      try {
        const nextTarget = await resolveRevisionByNumber(nextNum);
        if (!nextTarget) return;
        setTargetRev(nextTarget);
        const approvedNum = snapshot?.editorial.value.approvedRevision ?? null;
        let nextBaseNum: number | null = null;
        if (approvedNum !== null && approvedNum !== nextNum) {
          nextBaseNum = approvedNum;
        } else {
          const idx = revisions.findIndex((r) => r.revision === nextNum);
          if (idx > 0) nextBaseNum = revisions[idx - 1].revision;
        }
        const nextBase =
          nextBaseNum !== null
            ? await resolveRevisionByNumber(nextBaseNum)
            : null;
        setBaseRev(nextBase);
      } catch (err: unknown) {
        setSwitchError(err instanceof Error ? err.message : "切换修订失败");
      }
    },
    [resolveRevisionByNumber, revisions, snapshot],
  );

  const handleSelectBaseRevision = useCallback(
    async (nextValue: string) => {
      setSwitchError("");
      if (nextValue === "__initial__") {
        setBaseRev(null);
        return;
      }
      const nextNum = Number(nextValue);
      if (!Number.isInteger(nextNum) || nextNum <= 0) return;
      try {
        const nextBase = await resolveRevisionByNumber(nextNum);
        setBaseRev(nextBase);
      } catch (err: unknown) {
        setSwitchError(err instanceof Error ? err.message : "切换对比基准失败");
      }
    },
    [resolveRevisionByNumber],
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
            onBack ? { label: "← 返回文档", onClick: onBack } : undefined
          }
        />
      </main>
    );
  }

  const doc = snapshot.document;
  const isPendingReview = editorial?.editorialState === "in_review";
  const isApproved = editorial?.editorialState === "approved";
  const isArchived =
    snapshot.frozen || editorial?.editorialState === "archived";
  const viewingPendingTarget =
    isPendingReview && targetRev?.revision === editorial?.reviewRevision;
  const baseCandidates = revisions.filter(
    (r) => !targetRev || r.revision !== targetRev.revision,
  );
  // The submit decision is the only record of who froze this exact revision
  // and when. Revisions themselves carry no actor or timestamp.
  const submitDecision =
    targetRev && editorial
      ? ([...editorial.decisions]
          .reverse()
          .find(
            (d) => d.action === "submit" && d.revision === targetRev.revision,
          ) ?? null)
      : null;

  return (
    <div className="editor-workspace console-palette flex-1 flex flex-col min-w-0 overflow-hidden bg-background text-foreground font-sans">
      {/* 1. Subheader / Revision Context Bar */}
      <header className="z-20 flex flex-shrink-0 flex-col gap-3 border-b border-border bg-card px-4 py-3 text-card-foreground sm:px-6">
        {/* Top Breadcrumb */}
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
            <button
              type="button"
              onClick={onBack}
              className="shrink-0 transition-colors hover:text-primary"
            >
              文档
            </button>
            <span aria-hidden="true" className="shrink-0 text-border">
              /
            </span>
            <span className="max-w-sm truncate font-semibold text-foreground">
              《
              {targetRev?.title ||
                doc.variants.find((v) => v.locale === locale)?.title ||
                "未命名文档"}
              》
            </span>
            <span aria-hidden="true" className="shrink-0 text-border">
              /
            </span>
            <Badge variant="secondary" className="shrink-0">
              修订审校 (#
              {targetRev?.revision ?? editorial?.reviewRevision ?? "?"})
            </Badge>
          </nav>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <Button type="button" variant="outline" size="sm" onClick={onBack}>
              <ConsoleIcon name="arrow_back" size={14} />
              <span>返回文档</span>
            </Button>

            <div className="hidden h-5 w-px bg-border sm:block" />

            <h1 className="max-w-md truncate text-base font-semibold tracking-tight text-foreground">
              《
              {targetRev?.title ||
                doc.variants.find((v) => v.locale === locale)?.title ||
                "未命名文档"}
              》
            </h1>

            <div className="flex flex-shrink-0 flex-wrap items-center gap-2">
              {isPendingReview ? (
                <StatusBadge tone="warning" dot>
                  审核中 (待审修订 #
                  {editorial?.reviewRevision ?? targetRev?.revision ?? "?"})
                </StatusBadge>
              ) : isApproved ? (
                <StatusBadge tone="success" icon="check_circle">
                  已批准 (修订 #
                  {editorial?.approvedRevision ?? targetRev?.revision ?? "?"})
                </StatusBadge>
              ) : isArchived ? (
                <StatusBadge tone="neutral">已归档</StatusBadge>
              ) : (
                <StatusBadge tone="neutral">
                  草稿 (修订 #{targetRev?.revision ?? "?"})
                </StatusBadge>
              )}

              <StatusBadge tone="neutral" variant="outline" icon="lock">
                基准对比：
                {baseRev
                  ? `修订 #${baseRev.revision}`
                  : "无上一修订 (初始版本)"}
              </StatusBadge>
            </div>
          </div>

          {revisions.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={targetRev ? String(targetRev.revision) : ""}
                onValueChange={(value) =>
                  void handleSelectTargetRevision(value)
                }
              >
                <SelectTrigger
                  aria-label="切换查看修订"
                  size="sm"
                  className="w-[180px]"
                >
                  <SelectValue placeholder="选择修订" />
                </SelectTrigger>
                <SelectContent>
                  {[...revisions]
                    .sort((a, b) => b.revision - a.revision)
                    .map((rev) => {
                      const tags = [
                        rev.revision === editorial?.reviewRevision
                          ? "待审"
                          : null,
                        rev.revision === editorial?.approvedRevision
                          ? "已批准"
                          : null,
                      ]
                        .filter(Boolean)
                        .join("·");
                      return (
                        <SelectItem
                          key={rev.revision}
                          value={String(rev.revision)}
                        >
                          修订 #{rev.revision}
                          {tags ? ` (${tags})` : ""}
                        </SelectItem>
                      );
                    })}
                </SelectContent>
              </Select>

              <Select
                value={baseRev ? String(baseRev.revision) : "__initial__"}
                onValueChange={(value) => void handleSelectBaseRevision(value)}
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
                        {rev.revision === editorial?.approvedRevision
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

        {/* Isolation Notice Banner */}
        <Alert
          variant="warning"
          role="region"
          aria-label="隔离保护提示"
          className="py-2"
        >
          <ConsoleIcon name="shield" size={16} />
          <AlertDescription className="text-xs leading-relaxed">
            <span className="font-semibold">隔离保护提示：</span>
            当前正在查看不可变修订 #
            {targetRev?.revision ?? editorial?.reviewRevision ?? "?"}。
            当前线上已激活的 Publication 继续固定其自身快照中的已批准修订
            {baseRev ? `（对比基准修订 #${baseRev.revision}）` : ""}；修订 #
            {targetRev?.revision ?? editorial?.reviewRevision ?? "?"}{" "}
            获得批准后，只成为后续快照与构建可选取的候选，绝不直接改动线上激活版本。
          </AlertDescription>
        </Alert>
      </header>

      {/* 2. Main Content Layout (Diff Reader + Right Inspector) */}
      <div className="flex-1 flex flex-col xl:flex-row min-h-0 overflow-y-auto xl:overflow-hidden">
        {/* Left Diff Reader */}
        <section
          aria-label="只读对比审校画布"
          className="w-full min-w-0 shrink-0 xl:shrink xl:flex-1 xl:overflow-y-auto flex flex-col bg-card text-card-foreground border-b xl:border-b-0 xl:border-r border-border"
        >
          {/* View Mode Toggle & Stats Bar (P2-T022: 全文 / 差异, shared bar) */}
          <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card/95 px-4 py-2 backdrop-blur-sm sm:px-6">
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <StatusBadge tone="accent" icon="visibility">
                只读对比审校模式 (不可行内编辑)
              </StatusBadge>
              <div className="hidden h-3 w-px bg-border sm:block" />
              {viewMode === "diff" ? (
                <div className="text-xs font-medium text-muted-foreground">
                  共 {stats.total} 处变更（{stats.added} 新增, {stats.modified}{" "}
                  修改, {stats.deleted} 删除）
                </div>
              ) : (
                <div className="text-xs font-medium text-muted-foreground">
                  修订 #{targetRev?.revision ?? "?"} 完整正文 · 共{" "}
                  {fullBlocks.length} 个内容块（全部直接可见）
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {viewMode === "diff" ? (
                <>
                  <StatusBadge tone="success">+{stats.added} 新增</StatusBadge>
                  <StatusBadge tone="warning">
                    ~{stats.modified} 修改
                  </StatusBadge>
                  <StatusBadge tone="danger">-{stats.deleted} 删除</StatusBadge>
                </>
              ) : (
                <StatusBadge tone="neutral" icon="description">
                  只读全文
                </StatusBadge>
              )}
              <div className="hidden h-3 w-px bg-border sm:block" />
              <div
                role="group"
                aria-label="审阅视图切换"
                className="flex items-center gap-1 rounded-lg border border-border bg-muted p-0.5"
              >
                <Button
                  type="button"
                  variant={viewMode === "full" ? "secondary" : "ghost"}
                  size="xs"
                  aria-pressed={viewMode === "full"}
                  onClick={() => setViewMode("full")}
                  className={
                    viewMode === "full"
                      ? "bg-card text-primary shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }
                >
                  全文
                </Button>
                <Button
                  type="button"
                  variant={viewMode === "diff" ? "secondary" : "ghost"}
                  size="xs"
                  aria-pressed={viewMode === "diff"}
                  onClick={() => setViewMode("diff")}
                  className={
                    viewMode === "diff"
                      ? "bg-card text-primary shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }
                >
                  差异
                </Button>
              </div>
            </div>
          </div>

          {/* Clean Readable Document Canvas */}
          <div className="mx-auto w-full max-w-4xl min-w-0 space-y-6 px-4 py-5 sm:px-8 sm:py-6">
            {viewMode === "diff" ? (
              <>
                {/* Document Header Info */}
                <div className="space-y-2 pb-4 border-b border-border">
                  <h2 className="text-xl font-bold text-foreground tracking-tight break-words">
                    {targetRev?.title || "未命名文档"}
                  </h2>
                  <p className="text-sm text-muted-foreground leading-relaxed break-all">
                    不可变快照 · 来源 WorkingCopy:{" "}
                    {targetRev?.sourceWorkingCopyVersion ?? "未知"} · 语言:{" "}
                    {locale}
                  </p>
                </div>
                {/* Unchanged Content Summary Block if any */}
                {unchangedBlocks.length > 0 && (
                  <div className="p-3.5 rounded-lg border border-border bg-muted/50 text-foreground">
                    <div className="text-[11px] font-semibold text-muted-foreground mb-1">
                      未变更内容（共 {unchangedBlocks.length} 个结构块）
                    </div>
                    <div className="text-xs text-muted-foreground leading-relaxed line-clamp-3">
                      {unchangedBlocks
                        .map((b) => renderBlockContent(b))
                        .join(" ")}
                    </div>
                  </div>
                )}

                {/* Change Blocks */}
                {diffItems.length === 0 ? (
                  <div className="p-6 text-center text-muted-foreground text-xs bg-muted/30 rounded-lg border border-dashed border-border">
                    两版本内容完全一致，无任何块级或元数据差异。
                  </div>
                ) : (
                  diffItems.map((diff) => {
                    const isModified =
                      diff.kind === "changed" || diff.kind === "moved";
                    const isAdded = diff.kind === "added";
                    const isDeleted = diff.kind === "removed";
                    const blockKey = diff.id;
                    const showLineDiff = !!expandedLines[blockKey];

                    return (
                      <div
                        key={blockKey}
                        data-testid={`diff-block-${blockKey}`}
                        className={`rounded-lg border p-4 space-y-3 min-w-0 ${
                          isModified
                            ? "border-warning-border bg-warning-surface/35"
                            : isAdded
                              ? "border-success-border bg-success-surface/35"
                              : "border-destructive-border bg-destructive-surface/35"
                        }`}
                      >
                        {/* Header */}
                        <div className="flex flex-col gap-1.5 border-b border-border pb-2 sm:flex-row sm:items-center sm:justify-between">
                          <StatusBadge
                            tone={
                              isModified
                                ? "warning"
                                : isAdded
                                  ? "success"
                                  : "danger"
                            }
                            icon={
                              isModified
                                ? "edit_document"
                                : isAdded
                                  ? "add"
                                  : "delete"
                            }
                            className="max-w-full whitespace-normal text-left"
                          >
                            {isModified
                              ? `[修改] ${getBlockTitle(diff, baseRev, targetRev)}`
                              : isAdded
                                ? `[新增内容] ${getBlockTitle(diff, baseRev, targetRev)}`
                                : `[删除] ${getBlockTitle(diff, baseRev, targetRev)}`}
                          </StatusBadge>
                          <span className="text-[11px] text-muted-foreground font-mono">
                            {isModified
                              ? `对比基准：修订 #${baseRev?.revision ?? "无"} ➔ 修订 #${targetRev?.revision}`
                              : isAdded
                                ? `当前审校修订 #${targetRev?.revision} 全新引入`
                                : `修订 #${targetRev?.revision} 中彻底移除`}
                          </span>
                        </div>

                        {/* Diff body */}
                        <div className="space-y-2 text-xs leading-relaxed">
                          {/* Old base version if modified or deleted */}
                          {(isModified || isDeleted) && (
                            <div className="bg-destructive-surface border border-destructive-border rounded-md p-3 text-destructive-surface-foreground">
                              <div className="text-[11px] font-semibold mb-1 flex items-center gap-1">
                                <ConsoleIcon name="remove" size={12} />
                                原基准修订 #{baseRev?.revision ?? "基准"}
                                内容：
                              </div>
                              <div>
                                {renderDiffBlockContent(diff.local, true)}
                              </div>
                            </div>
                          )}

                          {/* New target version if modified or added */}
                          {(isModified || isAdded) && (
                            <div className="bg-success-surface border border-success-border rounded-md p-3 text-success-surface-foreground font-medium">
                              <div className="text-[11px] font-semibold mb-1 flex items-center gap-1">
                                <ConsoleIcon name="add" size={12} />
                                当前审校修订 #{targetRev?.revision}
                                （新增内容）：
                              </div>
                              <div>
                                {renderDiffBlockContent(diff.server, false)}
                              </div>
                            </div>
                          )}

                          {/* Optional Line-level diff for modified blocks */}
                          {isModified && (
                            <div className="pt-1">
                              <Button
                                type="button"
                                variant="link"
                                size="xs"
                                onClick={() =>
                                  setExpandedLines((prev) => ({
                                    ...prev,
                                    [blockKey]: !prev[blockKey],
                                  }))
                                }
                                className="h-auto p-0 text-[11px] text-muted-foreground hover:text-primary flex items-center gap-1"
                              >
                                <ConsoleIcon
                                  name={
                                    showLineDiff ? "expand_less" : "expand_more"
                                  }
                                  size={12}
                                />
                                {showLineDiff
                                  ? "收起行级差异"
                                  : "查看行级差异 (Line Diff)"}
                              </Button>

                              {showLineDiff && (
                                <div
                                  tabIndex={0}
                                  aria-label="行级差异明细"
                                  className="mt-2 bg-slate-950 text-slate-100 rounded-md p-2.5 font-mono text-[11px] overflow-x-auto focus-visible:outline-2 focus-visible:outline-ring"
                                >
                                  {renderLineDiffSnippet(
                                    diff.local,
                                    diff.server,
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}

                {/* 差异仅展示真实存在的基线/目标内容，不包含原型示意数据。 */}
              </>
            ) : (
              <>
                {/* Immutable snapshot notice */}
                <div className="text-xs text-muted-foreground pb-3 border-b border-border break-all">
                  不可变快照 · 来源 WorkingCopy:{" "}
                  <span className="font-mono">
                    {targetRev?.sourceWorkingCopyVersion ?? "未知"}
                  </span>{" "}
                  · 语言: {locale}
                </div>

                {fullBlocks.length === 0 ? (
                  <div className="p-6 text-center text-muted-foreground text-xs bg-muted/30 rounded-lg border border-dashed border-border">
                    该修订没有内容块。
                  </div>
                ) : (
                  <Card className="p-6 sm:p-10 shadow-xs">
                    <CardContent className="p-0">
                      {/* Document Header matching normal editor appearance (Screenshot 4) */}
                      <div className="space-y-3">
                        <h2 className="text-3xl font-bold text-foreground tracking-tight break-words">
                          {targetRev?.title || "未命名文档"}
                        </h2>
                        <p className="text-xs text-muted-foreground font-normal">
                          {snapshot?.spaceName ?? "知识空间"}
                          {ancestorBreadcrumb ? ` / ${ancestorBreadcrumb}` : ""}
                        </p>
                        <div className="border-b border-border mt-4" />
                      </div>

                      {/* Continuous readable canvas: same shared renderer as the
                          editor, site preview and published reader. The gap
                          lives on the wrapper so `.kdoc-body` itself has the
                          same zero margin as the editor's ProseMirror root. */}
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
                            className="kdoc-body select-text"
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
              </>
            )}
          </div>
        </section>

        {/* Right Inspector */}
        <aside
          aria-label="审校处置与属性检查器"
          className="flex w-full min-w-0 flex-shrink-0 flex-col border-t border-border bg-background xl:w-96 xl:overflow-y-auto xl:border-l xl:border-t-0"
        >
          <div className="space-y-4 p-4 sm:p-5">
            {/* Top Section: 审校处置决定 (Review Actions) */}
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
                <StatusBadge
                  tone={
                    isPendingReview
                      ? "warning"
                      : isApproved
                        ? "success"
                        : "neutral"
                  }
                >
                  {isPendingReview
                    ? "待裁定"
                    : isApproved
                      ? "已批准"
                      : isArchived
                        ? "已冻结"
                        : "草稿"}
                </StatusBadge>
              }
            >
              <div className="space-y-3">
                {actionSuccess && (
                  <Alert variant="success" role="status">
                    <ConsoleIcon name="check_circle" size={16} />
                    <AlertDescription className="text-xs leading-relaxed">
                      {actionSuccess}
                    </AlertDescription>
                  </Alert>
                )}
                {actionError && (
                  <Alert variant="destructive" role="alert">
                    <ConsoleIcon name="error" size={16} />
                    <AlertDescription className="text-xs leading-relaxed">
                      {actionError}
                    </AlertDescription>
                  </Alert>
                )}

                <FormField
                  id="review-reason-input"
                  label="审校批注与处置说明"
                  disabled={busy || isArchived}
                >
                  <Textarea
                    id="review-reason-input"
                    rows={4}
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    disabled={busy || isArchived}
                    placeholder="在此输入给提交人的审核意见；退回修改必须填写退回理由..."
                    className="resize-none text-xs leading-relaxed"
                  />
                </FormField>

                <div className="space-y-2">
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    onClick={handleApprove}
                    disabled={!canApprove || busy}
                    className="w-full"
                  >
                    <ConsoleIcon name="check_circle" size={16} />
                    批准此修订
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleReturn}
                    disabled={!canApprove || busy}
                    className="w-full text-destructive-surface-foreground border-destructive-border hover:bg-destructive-surface"
                  >
                    <ConsoleIcon name="keyboard_return" size={16} />
                    退回修改
                  </Button>
                </div>

                {!canApprove && (
                  <p className="text-[11px] leading-snug text-muted-foreground">
                    {!snapshot.actions.includes("approve")
                      ? "当前账号无审校批准权限 (仅支持查看)。"
                      : isPendingReview && !viewingPendingTarget
                        ? `当前查看修订 #${targetRev?.revision ?? "?"} 非待审目标修订 #${editorial?.reviewRevision ?? "?"}，切换回待审修订后才可裁定。`
                        : !isPendingReview
                          ? "当前修订非待审状态，无法提交审校决定。"
                          : "只读模式。"}
                  </p>
                )}

                <p className="rounded-lg border border-border bg-muted/50 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
                  批准只让本修订成为后续快照与构建可选取的候选，不直接发布。退回必须填写理由并保留最后批准的基准修订。
                </p>
              </div>
            </Section>

            {/* Middle Section: 修订属性与上下文 (Metadata) */}
            <Section
              headingLevel="h3"
              title={
                <span className="flex items-center gap-1.5 text-sm">
                  <ConsoleIcon
                    name="assignment"
                    size={18}
                    className="text-primary"
                  />
                  修订属性与上下文
                </span>
              }
            >
              <dl className="space-y-2 text-xs">
                <div className="flex items-start justify-between gap-3 border-b border-border pb-1.5">
                  <dt className="text-muted-foreground shrink-0">审校修订</dt>
                  <dd className="text-right font-mono font-semibold text-primary">
                    修订 #{targetRev?.revision ?? "?"} (基于 #
                    {baseRev?.revision ?? "初始"})
                  </dd>
                </div>
                <div className="flex items-start justify-between gap-3 border-b border-border pb-1.5">
                  <dt className="text-muted-foreground shrink-0">
                    来源工作副本
                  </dt>
                  <dd className="break-all text-right font-mono text-[11px] leading-relaxed text-foreground">
                    {targetRev?.sourceWorkingCopyVersion ?? "未知"}
                  </dd>
                </div>
                {submitDecision && (
                  <>
                    <div className="flex items-start justify-between gap-3 border-b border-border pb-1.5">
                      <dt className="text-muted-foreground shrink-0">提交人</dt>
                      <dd className="text-right font-medium text-foreground">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <span>
                            {submitDecision.actorDisplayName ?? "已移除成员"}
                          </span>
                          <CopyableId
                            value={submitDecision.actorId}
                            label="提交人 ID"
                            truncate={{ head: 8, tail: 4 }}
                          />
                        </div>
                      </dd>
                    </div>
                    <div className="flex items-start justify-between gap-3 border-b border-border pb-1.5">
                      <dt className="text-muted-foreground shrink-0">
                        提交时间
                      </dt>
                      <dd className="text-right text-foreground">
                        {new Date(submitDecision.createdAt).toLocaleString(
                          "zh-CN",
                        )}
                      </dd>
                    </div>
                  </>
                )}
                <div className="flex items-start justify-between gap-3 border-b border-border pb-1.5">
                  <dt className="text-muted-foreground shrink-0">
                    归属空间 (Space)
                  </dt>
                  <dd className="text-right font-medium text-foreground">
                    {snapshot.spaceName}
                  </dd>
                </div>
                <div className="flex items-start justify-between gap-3 border-b border-border pb-1.5">
                  <dt className="text-muted-foreground shrink-0">所在位置</dt>
                  <dd className="text-right text-foreground">
                    {doc.ancestorPath?.length
                      ? doc.ancestorPath.map((a) => a.title).join(" / ")
                      : "空间根目录"}
                  </dd>
                </div>
                <div className="flex items-start justify-between gap-3 border-b border-border pb-1.5">
                  <dt className="text-muted-foreground shrink-0">受众分类</dt>
                  <dd>
                    <Badge variant="outline">
                      {targetRev?.audience ?? "Customer"}
                    </Badge>
                  </dd>
                </div>
                <div className="flex items-start justify-between gap-3">
                  <dt className="text-muted-foreground shrink-0">适用版本</dt>
                  <dd className="text-right font-medium text-foreground">
                    {targetRev?.applicableProductVersionIds?.length
                      ? targetRev.applicableProductVersionIds
                          .map((vid) => {
                            const matched = snapshot.availableVersions?.find(
                              (v) => v.versionId === vid,
                            );
                            return matched
                              ? `${matched.key} · ${matched.name}`
                              : formatTruncatedId(vid);
                          })
                          .join("、")
                      : "通用 (全部适用)"}
                  </dd>
                </div>
              </dl>
              <p className="mt-2.5 text-[11px] leading-relaxed text-muted-foreground">
                受众分类只用于内容筛选，不构成站点鉴权；公开站点包含非 Public
                分类时仍由发布前的风险确认拦截。
              </p>
            </Section>

            {/* Decision History */}
            {editorial && editorial.decisions.length > 0 && (
              <Section
                headingLevel="h3"
                title={
                  <span className="flex items-center gap-1.5 text-sm">
                    <ConsoleIcon
                      name="history"
                      size={18}
                      className="text-primary"
                    />
                    历史审核记录 ({editorial.decisions.length})
                  </span>
                }
              >
                <ol
                  tabIndex={0}
                  aria-label="历史审核记录列表"
                  className="max-h-52 space-y-1.5 overflow-y-auto focus-visible:outline-2 focus-visible:outline-ring rounded-md"
                >
                  {editorial.decisions.map((d) => (
                    <li
                      key={d.sequence}
                      className="rounded-lg border border-border bg-muted/40 p-2 text-[11px]"
                    >
                      <div className="flex justify-between gap-2 font-medium text-foreground">
                        <span>
                          #{d.sequence} ·{" "}
                          {d.action === "approve"
                            ? "批准"
                            : d.action === "return"
                              ? "退回"
                              : d.action === "submit"
                                ? "提审"
                                : "归档"}{" "}
                          {d.revision !== null ? `(r${d.revision})` : ""}
                        </span>
                        <span className="truncate text-muted-foreground">
                          {d.actorDisplayName ?? "已移除成员"}
                        </span>
                      </div>
                      {d.reason && (
                        <p className="mt-0.5 text-muted-foreground">
                          “{d.reason}”
                        </p>
                      )}
                      <div className="mt-0.5 text-[10px] text-muted-foreground">
                        {new Date(d.createdAt).toLocaleString("zh-CN")}
                      </div>
                    </li>
                  ))}
                </ol>
              </Section>
            )}

            {/* Isolation note: no fabricated site names or revision numbers. */}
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
                本次审核只操作文档的精确修订与审核指针。线上站点继续使用各自
                Publication
                快照内固定的已批准修订；只有重新生成快照、构建并显式激活后，新的批准才会进入线上内容。
              </p>
            </Section>
          </div>
        </aside>
      </div>
    </div>
  );
};

function getBlockTitle(
  diff: BlockDifference,
  baseRev: Revision | null,
  targetRev: Revision | null,
): string {
  if (diff.id === "title") return "文档标题";
  if (diff.id === "audience") return "受众分类";
  if (diff.id === "applicableProductVersionIds") return "适用产品版本";

  const block =
    (targetRev?.body?.content ?? []).find((b) => String(b?.id) === diff.id) ??
    (baseRev?.body?.content ?? []).find((b) => String(b?.id) === diff.id);

  if (!block) return "内容块";

  if (block.type === "heading") {
    const text = renderBlockContent(block);
    return text ? `标题: ${text}` : "标题";
  }
  if (block.type === "codeBlock") {
    const lang = (block.attrs?.language as string) || "代码";
    return `代码示例 (${lang})`;
  }
  if (block.type === "table") {
    return "数据表格";
  }
  if (block.type === "callout") {
    return "提示标注";
  }
  if (block.type === "image") {
    const alt =
      (block.attrs?.altText as string) ||
      (block.attrs?.assetId as string) ||
      "";
    return alt ? `图片素材: ${alt}` : "图片素材";
  }
  if (block.type === "snippetRef") {
    return `复用片段引用 (#${block.attrs?.snippetId || ""})`;
  }
  if (block.type === "paragraph") {
    const text = renderBlockContent(block);
    if (!text) return "正文段落";
    const match = text.match(
      /^(章节\s*[\d.]+|[\d.]+\s*[^：:]{1,20}[：:]|[\d.]+\s*)/,
    );
    if (match) {
      const summary = text.slice(0, 32).trim();
      return `章节段落: ${summary}${text.length > 32 ? "…" : ""}`;
    }
    const snippet = text.slice(0, 24).trim();
    return `段落: ${snippet}${text.length > 24 ? "…" : ""}`;
  }
  return `${block.type}`;
}

function renderDiffBlockContent(
  rawJson: string,
  isDeleted = false,
): React.ReactNode {
  if (!rawJson)
    return <span className="text-muted-foreground italic">(空)</span>;
  try {
    const parsed = JSON.parse(rawJson);
    if (typeof parsed === "string") {
      return (
        <div
          className={`font-sans leading-relaxed ${isDeleted ? "line-through text-destructive-surface-foreground" : "text-success-surface-foreground font-medium"}`}
        >
          {parsed}
        </div>
      );
    }
    if (Array.isArray(parsed)) {
      return (
        <div
          className={`font-sans leading-relaxed ${isDeleted ? "line-through text-destructive-surface-foreground" : "text-success-surface-foreground font-medium"}`}
        >
          {parsed.join(", ") || "(空)"}
        </div>
      );
    }
    if (parsed && typeof parsed === "object") {
      const p = parsed as {
        type?: string;
        attrs?: Record<string, unknown>;
        content?: unknown[];
      };
      if (p.type === "codeBlock") {
        const lang = (p.attrs?.language as string) || "代码";
        const codeText = renderBlockContent(p);
        return (
          <div className="bg-slate-950 text-slate-100 rounded-md p-3 font-mono text-xs overflow-x-auto border border-slate-700">
            <div className="flex justify-between items-center pb-2 mb-2 border-b border-slate-800 text-[11px] text-slate-400">
              <span>代码示例</span>
              <span className="text-emerald-400 font-medium uppercase">
                {lang}
              </span>
            </div>
            <pre className="leading-relaxed whitespace-pre font-mono">
              <code>{codeText}</code>
            </pre>
          </div>
        );
      }
      if (p.type === "callout") {
        return (
          <div className="rounded-md bg-info-surface border border-info-border p-3 text-info-surface-foreground text-xs leading-relaxed">
            <div className="text-[11px] font-semibold mb-1 flex items-center gap-1">
              <ConsoleIcon name="info" size={14} />
              <span>提示标注：</span>
            </div>
            <div className="font-sans whitespace-pre-wrap">
              {renderBlockContent(p)}
            </div>
          </div>
        );
      }
      const text = renderBlockContent(p);
      return (
        <div
          className={`font-sans leading-relaxed whitespace-pre-wrap ${isDeleted ? "line-through text-destructive-surface-foreground" : "text-success-surface-foreground font-medium"}`}
        >
          {text || rawJson}
        </div>
      );
    }
    return <div className="font-sans whitespace-pre-wrap">{rawJson}</div>;
  } catch {
    return <div className="font-sans whitespace-pre-wrap">{rawJson}</div>;
  }
}

function previewBlockText(rawJson: string): string {
  if (!rawJson) return "(空)";
  try {
    const parsed = JSON.parse(rawJson);
    if (typeof parsed === "string") return parsed;
    return renderBlockContent(parsed) || rawJson;
  } catch {
    return rawJson;
  }
}

function renderLineDiffSnippet(local: string, server: string): React.ReactNode {
  const localText = previewBlockText(local);
  const serverText = previewBlockText(server);
  const useRaw =
    (!localText && !serverText) ||
    (localText === serverText && local !== server);
  const localContent = useRaw ? local : localText;
  const serverContent = useRaw ? server : serverText;

  const lines = lineDiff(localContent, serverContent);
  if (!lines || lines.length === 0) {
    return (
      <div className="text-slate-400 text-xs py-1">
        (未检测到行级文本差异，请参考上方结构化对比)
      </div>
    );
  }
  return lines.map((l, i) => (
    <div
      key={i}
      className={`py-0.5 px-2 rounded-sm font-mono text-xs ${
        l.kind === "local"
          ? "bg-rose-950/70 text-rose-300"
          : l.kind === "server"
            ? "bg-emerald-950/70 text-emerald-300 font-medium"
            : "text-slate-400"
      }`}
    >
      <span className="select-none mr-2 font-mono opacity-50 font-bold">
        {l.kind === "local" ? "-" : l.kind === "server" ? "+" : " "}
      </span>
      <span className="whitespace-pre-wrap">{l.text}</span>
    </div>
  ));
}
