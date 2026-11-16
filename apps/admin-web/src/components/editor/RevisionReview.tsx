import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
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
import {
  compareRevisions,
  lineDiff,
  type BlockDifference,
} from "../../editor/draftRecovery.ts";
import { Icon } from "../common/Icon.tsx";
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
  const [snapshot, setSnapshot] = useState<EditorSnapshot | null>(null);
  const [targetRev, setTargetRev] = useState<Revision | null>(null);
  const [baseRev, setBaseRev] = useState<Revision | null>(null);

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
    try {
      const snap = await service.load(documentId, locale, projectId);
      setSnapshot(snap);

      const revList = await service.history(documentId, locale);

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
    return () => target.classList.remove("block-highlight");
  }, [fullPreview, highlightBlockId, viewMode]);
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

  const contextCollectionName = useMemo(() => {
    if (!snapshot) return null;
    const primaryId = snapshot.document?.membership?.primaryCollectionId;
    if (primaryId) {
      const found = snapshot.collections?.find(
        (c) => c.collectionId === primaryId,
      );
      if (found) return found.name;
    }
    return snapshot.collections?.[0]?.name ?? null;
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
        `✓ 已批准不可变修订 #${targetRev.revision}。批准只让该修订成为后续快照与构建可选取的候选，不直接发布；线上 Publication 继续使用其原快照。`,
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
        `↩ 已退回修订 #${targetRev.revision} 至草稿状态，历史已批准基准保持不变。`,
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

  if (loading) {
    return (
      <main
        role="status"
        aria-live="polite"
        className="console-palette flex-1 flex items-center justify-center bg-[var(--console-canvas)] p-10 text-sm text-slate-500"
      >
        <span className="flex items-center gap-2">
          <span className="h-2 w-2 animate-ping rounded-full bg-brand-600" />
          正在加载修订审阅与差异…
        </span>
      </main>
    );
  }

  if (error || !snapshot) {
    return (
      <main
        role="alert"
        className="console-palette flex-1 flex flex-col items-center justify-center gap-4 bg-[var(--console-canvas)] p-10"
      >
        <div className="max-w-lg rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <p className="font-semibold">加载审阅失败</p>
          <p className="mt-1 text-xs">{error ?? "未找到文档上下文"}</p>
        </div>
        {onBack && (
          <button type="button" onClick={onBack} className="console-button">
            ← 返回文档
          </button>
        )}
      </main>
    );
  }

  const doc = snapshot.document;
  const isPendingReview = editorial?.editorialState === "in_review";
  const isApproved = editorial?.editorialState === "approved";
  const isArchived =
    snapshot.frozen || editorial?.editorialState === "archived";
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
    <div className="editor-workspace console-palette flex-1 flex flex-col min-w-0 overflow-hidden bg-[var(--console-canvas)] font-sans">
      {/* 1. Subheader / Revision Context Bar */}
      <header className="z-20 flex flex-shrink-0 flex-col gap-3 border-b border-[var(--console-line)] bg-white px-4 py-3 sm:px-6">
        {/* Top Breadcrumb */}
        <nav
          aria-label="审阅面包屑导航"
          className="flex items-center gap-1.5 truncate text-xs font-medium text-slate-500"
        >
          <span className="text-slate-400">内容</span>
          <span className="text-slate-300">/</span>
          <button
            type="button"
            onClick={onBack}
            className="transition-colors hover:text-brand-700"
          >
            文档
          </button>
          <span className="text-slate-300">/</span>
          <span className="max-w-sm truncate font-semibold text-slate-800">
            《
            {targetRev?.title ||
              doc.variants.find((v) => v.locale === locale)?.title ||
              "未命名文档"}
            》
          </span>
          <span className="text-slate-300">/</span>
          <span className="flex-shrink-0 rounded-md bg-brand-50 px-1.5 py-0.5 text-[11px] font-semibold text-brand-700">
            修订审校 (#{targetRev?.revision ?? editorial?.reviewRevision ?? "?"}
            )
          </span>
        </nav>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <button type="button" onClick={onBack} className="console-button">
              <Icon name="arrow_back" size={14} />
              <span>返回文档</span>
            </button>

            <div className="hidden h-5 w-px bg-[var(--console-line)] sm:block" />

            <h1 className="max-w-md truncate text-base font-semibold tracking-tight text-slate-900">
              《
              {targetRev?.title ||
                doc.variants.find((v) => v.locale === locale)?.title ||
                "未命名文档"}
              》
            </h1>

            <div className="flex flex-shrink-0 flex-wrap items-center gap-2">
              {isPendingReview ? (
                <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                  审核中 (待审修订 #
                  {targetRev?.revision ?? editorial?.reviewRevision ?? "?"})
                </span>
              ) : isApproved ? (
                <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800">
                  <Icon name="check_circle" size={14} />
                  已批准 (修订 #
                  {targetRev?.revision ?? editorial?.approvedRevision ?? "?"})
                </span>
              ) : isArchived ? (
                <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--console-line)] bg-[var(--console-hover)] px-2 py-0.5 text-xs font-medium text-slate-600">
                  已归档
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--console-line)] bg-[var(--console-hover)] px-2 py-0.5 text-xs font-medium text-slate-700">
                  草稿 (修订 #{targetRev?.revision ?? "?"})
                </span>
              )}

              <span className="inline-flex items-center gap-1 rounded-md border border-[var(--console-line)] bg-[var(--console-hover)] px-2 py-0.5 text-xs font-medium text-slate-700">
                <Icon name="lock" size={12} />
                基准对比：
                {baseRev
                  ? `已批准修订 #${baseRev.revision}`
                  : "无上一修订 (初始版本)"}
              </span>
            </div>
          </div>
        </div>

        {/* Isolation Notice Banner */}
        <div
          role="region"
          aria-label="隔离保护提示"
          className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/90 px-3.5 py-2 text-xs leading-relaxed text-amber-950"
        >
          <Icon
            name="shield"
            size={16}
            className="mt-0.5 flex-shrink-0 text-amber-700"
          />
          <div>
            <span className="font-semibold text-amber-900">隔离保护提示：</span>
            当前正在审校已提交的不可变修订 #
            {targetRev?.revision ?? editorial?.reviewRevision ?? "?"}。
            当前线上已激活的 Publication 继续固定其自身快照中的已批准修订
            {baseRev ? `（基准修订 #${baseRev.revision}）` : ""}；修订 #
            {targetRev?.revision ?? editorial?.reviewRevision ?? "?"}{" "}
            获得批准后，只成为后续快照与构建可选取的候选，绝不直接改动线上激活版本。
          </div>
        </div>
      </header>

      {/* 2. Main Content Layout (Diff Reader + Right Inspector) */}
      <div className="flex-1 flex flex-col xl:flex-row overflow-y-auto xl:overflow-hidden">
        {/* Left Diff Reader */}
        <section
          aria-label="只读对比审校画布"
          className="w-full shrink-0 xl:shrink xl:flex-1 xl:overflow-y-auto flex flex-col bg-white border-b xl:border-b-0 xl:border-r border-slate-200"
        >
          {/* View Mode Toggle & Stats Bar (P2-T022: 全文 / 差异, shared bar) */}
          <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--console-line)] bg-white/95 px-4 py-2 backdrop-blur-sm sm:px-6">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1 rounded-md border border-brand-200 bg-brand-50 px-2 py-1 text-xs font-medium text-brand-700">
                <Icon name="visibility" size={14} />
                只读对比审校模式 (不可行内编辑)
              </span>
              <div className="hidden h-3 w-px bg-[var(--console-line)] sm:block" />
              {viewMode === "diff" ? (
                <div className="text-xs font-medium text-slate-600">
                  共 {stats.total} 处变更（{stats.added} 新增, {stats.modified}{" "}
                  修改, {stats.deleted} 删除）
                </div>
              ) : (
                <div className="text-xs font-medium text-slate-600">
                  修订 #{targetRev?.revision ?? "?"} 完整正文 · 共{" "}
                  {fullBlocks.length} 个内容块（全部直接可见）
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {viewMode === "diff" ? (
                <>
                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                    +{stats.added} 新增
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                    ~{stats.modified} 修改
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-800">
                    -{stats.deleted} 删除
                  </span>
                </>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-md border border-[var(--console-line)] bg-[var(--console-hover)] px-2 py-0.5 text-[11px] font-medium text-slate-700">
                  <Icon name="description" size={12} />
                  只读全文
                </span>
              )}
              <div className="hidden h-3 w-px bg-[var(--console-line)] sm:block" />
              <div
                role="group"
                aria-label="审阅视图切换"
                className="flex items-center gap-1 rounded-lg border border-[var(--console-line)] bg-[var(--console-hover)] p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={viewMode === "full"}
                  onClick={() => setViewMode("full")}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    viewMode === "full"
                      ? "bg-white text-brand-700 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  全文
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === "diff"}
                  onClick={() => setViewMode("diff")}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    viewMode === "diff"
                      ? "bg-white text-brand-700 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  差异
                </button>
              </div>
            </div>
          </div>

          {/* Clean Readable Document Canvas */}
          <div className="mx-auto w-full max-w-4xl space-y-6 px-4 py-5 sm:px-8 sm:py-6">
            {viewMode === "diff" ? (
              <>
                {/* Document Header Info */}
                <div className="space-y-2 pb-4 border-b border-slate-200">
                  <h2 className="text-xl font-bold text-slate-900 tracking-tight">
                    {targetRev?.title || "未命名文档"}
                  </h2>
                  <p className="text-sm text-slate-500 leading-relaxed">
                    不可变快照 · 来源 WorkingCopy:{" "}
                    {targetRev?.sourceWorkingCopyVersion ?? "未知"} · 语言:{" "}
                    {locale}
                  </p>
                </div>
                {/* Unchanged Content Summary Block if any */}
                {unchangedBlocks.length > 0 && (
                  <div className="p-3.5 rounded border border-slate-200/80 bg-slate-50/70 text-slate-700">
                    <div className="text-[11px] font-semibold text-slate-400 mb-1">
                      未变更内容（共 {unchangedBlocks.length} 个结构块）
                    </div>
                    <div className="text-xs text-slate-600 leading-relaxed line-clamp-3">
                      {unchangedBlocks
                        .map((b) => renderBlockContent(b))
                        .join(" ")}
                    </div>
                  </div>
                )}

                {/* Change Blocks */}
                {diffItems.length === 0 ? (
                  <div className="p-6 text-center text-slate-400 text-xs bg-slate-50 rounded border border-dashed border-slate-200">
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
                        className={`rounded border p-4 space-y-3 ${
                          isModified
                            ? "border-amber-300 bg-amber-50/20"
                            : isAdded
                              ? "border-emerald-300 bg-emerald-50/20"
                              : "border-rose-300 bg-rose-50/20"
                        }`}
                      >
                        {/* Header */}
                        <div className="flex flex-col gap-1 border-b border-[var(--console-line)] pb-2 sm:flex-row sm:items-center sm:justify-between">
                          <span
                            className={`inline-flex max-w-full flex-wrap items-center gap-1.5 rounded px-2 py-0.5 text-xs font-semibold ${
                              isModified
                                ? "bg-amber-100 text-amber-900 border border-amber-300"
                                : isAdded
                                  ? "bg-emerald-100 text-emerald-900 border border-emerald-300"
                                  : "bg-rose-100 text-rose-900 border border-rose-300"
                            }`}
                          >
                            <Icon
                              name={
                                isModified
                                  ? "edit_note"
                                  : isAdded
                                    ? "add_circle"
                                    : "delete"
                              }
                              size={14}
                            />
                            {isModified
                              ? `[修改] ${getBlockTitle(diff, baseRev, targetRev)}`
                              : isAdded
                                ? `[新增内容] ${getBlockTitle(diff, baseRev, targetRev)}`
                                : `[删除] ${getBlockTitle(diff, baseRev, targetRev)}`}
                          </span>
                          <span className="text-[11px] text-slate-400 font-mono">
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
                            <div className="bg-rose-50/80 border border-rose-200 rounded p-3 text-rose-800">
                              <div className="text-[11px] text-rose-600 font-semibold mb-1 flex items-center gap-1">
                                <Icon name="remove" size={12} />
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
                            <div className="bg-emerald-50/80 border border-emerald-300 rounded p-3 text-emerald-950 font-medium">
                              <div className="text-[11px] text-emerald-700 font-semibold mb-1 flex items-center gap-1">
                                <Icon name="add" size={12} />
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
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedLines((prev) => ({
                                    ...prev,
                                    [blockKey]: !prev[blockKey],
                                  }))
                                }
                                className="text-[11px] text-slate-500 hover:text-brand-600 underline flex items-center gap-1"
                              >
                                <Icon
                                  name={
                                    showLineDiff ? "expand_less" : "expand_more"
                                  }
                                  size={12}
                                />
                                {showLineDiff
                                  ? "收起行级差异"
                                  : "查看行级差异 (Line Diff)"}
                              </button>

                              {showLineDiff && (
                                <div className="mt-2 bg-slate-900 text-slate-100 rounded p-2.5 font-mono text-[11px] overflow-x-auto">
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
                <div className="text-xs text-slate-500 pb-3 border-b border-slate-200">
                  不可变快照 · 来源 WorkingCopy:{" "}
                  <span className="font-mono">
                    {targetRev?.sourceWorkingCopyVersion ?? "未知"}
                  </span>{" "}
                  · 语言: {locale}
                </div>

                {fullBlocks.length === 0 ? (
                  <div className="p-6 text-center text-slate-400 text-xs bg-slate-50 rounded border border-dashed border-slate-200">
                    该修订没有内容块。
                  </div>
                ) : (
                  <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-8 sm:p-12">
                    {/* Document Header matching normal editor appearance (Screenshot 4) */}
                    <div className="space-y-3">
                      <h1 className="text-3xl font-bold text-slate-900 tracking-tight">
                        {targetRev?.title || "未命名文档"}
                      </h1>
                      <p className="text-xs text-slate-400 font-normal">
                        {snapshot?.spaceName ?? "知识空间"}
                        {contextCollectionName
                          ? ` / ${contextCollectionName}`
                          : ""}
                      </p>
                      <div className="border-b border-slate-200 mt-4" />
                    </div>

                    {/* Continuous readable canvas: same shared renderer as the
                        editor, site preview and published reader. The gap
                        lives on the wrapper so `.kdoc-body` itself has the
                        same zero margin as the editor's ProseMirror root. */}
                    <div className="mt-8">
                      {fullPreviewError ? (
                        <p
                          role="alert"
                          className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-md p-3"
                        >
                          全文预览准备失败：{fullPreviewError}
                        </p>
                      ) : fullPreview ? (
                        <div
                          ref={fullBody}
                          className="kdoc-body select-text"
                          dangerouslySetInnerHTML={{ __html: fullPreview.html }}
                        />
                      ) : (
                        <p role="status" className="text-sm text-slate-500">
                          正在准备全文…
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </section>

        {/* Right Inspector */}
        <aside
          aria-label="审校处置与属性检查器"
          className="flex w-full flex-shrink-0 flex-col border-t border-[var(--console-line)] bg-[var(--console-canvas)] xl:w-96 xl:overflow-y-auto xl:border-l xl:border-t-0"
        >
          <div className="space-y-4 p-4 sm:p-5">
            {/* Top Section: 审校处置决定 (Review Actions) */}
            <section className="console-panel p-4">
              <div className="flex items-center justify-between border-b border-[var(--console-line)] pb-2.5">
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
                  <Icon
                    name="fact_check"
                    size={18}
                    className="text-brand-700"
                  />
                  审校处置决定
                </h3>
                <span
                  className={`rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
                    isPendingReview
                      ? "border-amber-200 bg-amber-50 text-amber-700"
                      : isApproved
                        ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                        : "border-[var(--console-line)] bg-[var(--console-hover)] text-slate-600"
                  }`}
                >
                  {isPendingReview
                    ? "待裁定"
                    : isApproved
                      ? "已批准"
                      : isArchived
                        ? "已冻结"
                        : "草稿"}
                </span>
              </div>

              {actionSuccess && (
                <div
                  role="status"
                  className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-xs leading-relaxed text-emerald-800"
                >
                  {actionSuccess}
                </div>
              )}
              {actionError && (
                <div
                  role="alert"
                  className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs leading-relaxed text-rose-800"
                >
                  {actionError}
                </div>
              )}

              <div className="mt-3 space-y-1">
                <label
                  htmlFor="review-reason-input"
                  className="text-xs font-medium text-slate-700"
                >
                  审校批注与处置说明
                </label>
                <textarea
                  id="review-reason-input"
                  rows={4}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  disabled={busy || isArchived}
                  placeholder="在此输入给提交人的审核意见；退回修改必须填写退回理由..."
                  className="console-input w-full resize-none p-2.5 text-xs leading-relaxed"
                />
              </div>

              <div className="mt-3 space-y-2">
                <button
                  type="button"
                  onClick={handleApprove}
                  disabled={!canApprove || busy}
                  className="console-button console-button-primary w-full gap-1.5 text-xs font-semibold"
                >
                  <Icon name="check_circle" size={16} />
                  批准此修订
                </button>

                <button
                  type="button"
                  onClick={handleReturn}
                  disabled={!canApprove || busy}
                  className="console-button w-full gap-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                >
                  <Icon name="keyboard_return" size={16} />
                  退回修改
                </button>
              </div>

              {!canApprove && (
                <p className="mt-2 text-[11px] leading-snug text-slate-500">
                  {!snapshot.actions.includes("approve")
                    ? "当前账号无审校批准权限 (仅支持查看)。"
                    : !isPendingReview
                      ? "当前修订非待审状态，无法提交审校决定。"
                      : "只读模式。"}
                </p>
              )}

              <p className="mt-2 rounded-lg border border-[var(--console-line)] bg-[var(--console-hover)] p-2 text-[11px] leading-relaxed text-slate-600">
                批准只让本修订成为后续快照与构建可选取的候选，不直接发布。退回必须填写理由并保留最后批准的基准修订。
              </p>
            </section>

            {/* Middle Section: 修订属性与上下文 (Metadata) */}
            <section className="console-panel p-4">
              <div className="flex items-center justify-between border-b border-[var(--console-line)] pb-2.5">
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
                  <Icon
                    name="assignment"
                    size={18}
                    className="text-brand-700"
                  />
                  修订属性与上下文
                </h3>
              </div>

              <dl className="mt-3 space-y-2 text-xs">
                <div className="flex items-start justify-between gap-3 border-b border-[var(--console-line)] pb-1.5">
                  <dt className="text-slate-500">审校修订</dt>
                  <dd className="text-right font-mono font-semibold text-brand-700">
                    修订 #{targetRev?.revision ?? "?"} (基于 #
                    {baseRev?.revision ?? "初始"})
                  </dd>
                </div>
                <div className="flex items-start justify-between gap-3 border-b border-[var(--console-line)] pb-1.5">
                  <dt className="text-slate-500">来源工作副本</dt>
                  <dd className="break-all text-right font-mono text-slate-700">
                    {targetRev?.sourceWorkingCopyVersion ?? "未知"}
                  </dd>
                </div>
                {submitDecision && (
                  <>
                    <div className="flex items-start justify-between gap-3 border-b border-[var(--console-line)] pb-1.5">
                      <dt className="text-slate-500">提交人</dt>
                      <dd className="break-all text-right font-medium text-slate-800">
                        {submitDecision.actorId}
                      </dd>
                    </div>
                    <div className="flex items-start justify-between gap-3 border-b border-[var(--console-line)] pb-1.5">
                      <dt className="text-slate-500">提交时间</dt>
                      <dd className="text-right text-slate-700">
                        {new Date(submitDecision.createdAt).toLocaleString(
                          "zh-CN",
                        )}
                      </dd>
                    </div>
                  </>
                )}
                <div className="flex items-start justify-between gap-3 border-b border-[var(--console-line)] pb-1.5">
                  <dt className="text-slate-500">归属空间 (Space)</dt>
                  <dd className="text-right font-medium text-slate-800">
                    {snapshot.spaceName}
                  </dd>
                </div>
                <div className="flex items-start justify-between gap-3 border-b border-[var(--console-line)] pb-1.5">
                  <dt className="text-slate-500">归属集合 (Collections)</dt>
                  <dd className="text-right text-slate-800">
                    {snapshot.collections.length > 0
                      ? snapshot.collections.map((c) => (
                          <span key={c.collectionId} className="block">
                            {c.name}
                            {c.collectionId ===
                              doc.membership.primaryCollectionId && " ★"}
                          </span>
                        ))
                      : "未加入集合 (空间根级)"}
                  </dd>
                </div>
                <div className="flex items-start justify-between gap-3 border-b border-[var(--console-line)] pb-1.5">
                  <dt className="text-slate-500">受众分类</dt>
                  <dd className="rounded-md border border-[var(--console-line)] bg-[var(--console-hover)] px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                    {targetRev?.audience ?? "Customer"}
                  </dd>
                </div>
                <div className="flex items-start justify-between gap-3">
                  <dt className="text-slate-500">适用版本</dt>
                  <dd className="text-right font-medium text-slate-800">
                    {targetRev?.applicableProductVersionIds?.length
                      ? targetRev.applicableProductVersionIds.join(", ")
                      : "通用 (全部适用)"}
                  </dd>
                </div>
              </dl>
              <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
                受众分类只用于内容筛选，不构成站点鉴权；公开站点包含非 Public
                分类时仍由发布前的风险确认拦截。
              </p>
            </section>

            {/* Decision History */}
            {editorial && editorial.decisions.length > 0 && (
              <section className="console-panel p-4">
                <div className="flex items-center justify-between border-b border-[var(--console-line)] pb-2">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                    <Icon name="history" size={16} className="text-brand-700" />
                    历史审核记录 ({editorial.decisions.length})
                  </h3>
                </div>
                <ol className="mt-2 max-h-52 space-y-1.5 overflow-y-auto">
                  {editorial.decisions.map((d) => (
                    <li
                      key={d.sequence}
                      className="rounded-lg border border-[var(--console-line)] bg-[var(--console-hover)] p-2 text-[11px]"
                    >
                      <div className="flex justify-between gap-2 font-medium text-slate-700">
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
                        <span className="truncate text-slate-500">
                          {d.actorId}
                        </span>
                      </div>
                      {d.reason && (
                        <p className="mt-0.5 text-slate-600 italic">
                          “{d.reason}”
                        </p>
                      )}
                      <div className="mt-0.5 text-[10px] text-slate-500">
                        {new Date(d.createdAt).toLocaleString("zh-CN")}
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            {/* Isolation note: no fabricated site names or revision numbers. */}
            <section className="console-panel p-4">
              <div className="flex items-center justify-between border-b border-[var(--console-line)] pb-2">
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
                  <Icon
                    name="share_location"
                    size={18}
                    className="text-brand-700"
                  />
                  审阅与发布隔离
                </h3>
                <span className="text-[11px] font-medium text-slate-500">
                  状态锁定
                </span>
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-slate-600">
                本次审核只操作文档的精确修订与审核指针。线上站点继续使用各自
                Publication
                快照内固定的已批准修订；只有重新生成快照、构建并显式激活后，新的批准才会进入线上内容。
              </p>
            </section>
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
  if (!rawJson) return <span className="text-slate-400 italic">(空)</span>;
  try {
    const parsed = JSON.parse(rawJson);
    if (typeof parsed === "string") {
      return (
        <div
          className={`font-sans leading-relaxed ${isDeleted ? "line-through text-rose-800" : "text-emerald-950 font-medium"}`}
        >
          {parsed}
        </div>
      );
    }
    if (Array.isArray(parsed)) {
      return (
        <div
          className={`font-sans leading-relaxed ${isDeleted ? "line-through text-rose-800" : "text-emerald-950 font-medium"}`}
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
          <div className="bg-[#0B0F19] text-slate-100 rounded p-3 font-mono text-xs overflow-x-auto border border-slate-700">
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
          <div className="rounded bg-sky-50/70 border border-sky-200 p-3 text-sky-950 text-xs leading-relaxed">
            <div className="text-[11px] font-semibold text-sky-700 mb-1 flex items-center gap-1">
              <Icon name="info" size={14} />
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
          className={`font-sans leading-relaxed whitespace-pre-wrap ${isDeleted ? "line-through text-rose-800" : "text-emerald-950 font-medium"}`}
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
