import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  Fragment,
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
import {
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
} from "../common/CoreConnection.tsx";
import {
  fullTextBlockVMs,
  parseReviewViewParam,
  type ReviewViewMode,
} from "./revisionFullText.ts";
import { assetPreviews } from "../assets/assetPreview.ts";
import { borderCss } from "../../editor/border.ts";
import {
  cssRgba,
  highlightColor,
  isContractColor,
  isContractOpacity,
} from "../../editor/color.ts";
import { isResolvedColwidth } from "../../editor/tableDisplay.ts";
import {
  resolveImageDisplay,
  createImageDisplayRecord,
  type ImageDisplayState,
  type ImageDisplayContext,
} from "../../editor/imageDisplay.ts";
import {
  FixtureAssetService,
  HttpAssetService,
  type AssetService,
} from "../../services/assetService.ts";
import "./editor.css";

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
  onBack,
}) => {
  const { connection } = useCoreConnection();
  const service = useMemo(() => {
    if (customService) return customService;
    if (demo && connection === null) return new FixtureEditorService(scenario);
    return new HttpEditorService(
      coreBaseUrl(connection),
      connection?.token ?? "",
    );
  }, [customService, demo, scenario, connection]);

  const assetService = useMemo<AssetService>(() => {
    if (customAssetService) return customAssetService;
    if (demo && connection === null) return new FixtureAssetService();
    return new HttpAssetService(
      coreBaseUrl(connection),
      coreHeaders(connection),
    );
  }, [customAssetService, demo, connection]);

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
        `✓ 已批准不可变修订 #${targetRev.revision}。此批准为后续发布准入候选，线上环境保持锁定，绝不直接发布。`,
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
        className="flex-1 flex items-center justify-center bg-slate-50 p-10 text-slate-500 text-sm"
      >
        <span className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-primary animate-ping" />
          正在加载修订审阅与差异…
        </span>
      </main>
    );
  }

  if (error || !snapshot) {
    return (
      <main
        role="alert"
        className="flex-1 flex flex-col items-center justify-center bg-slate-50 p-10 space-y-4"
      >
        <div className="p-4 bg-rose-50 border border-rose-200 rounded text-rose-800 text-sm max-w-lg">
          <p className="font-semibold">加载审阅失败</p>
          <p className="mt-1 text-xs">{error ?? "未找到文档上下文"}</p>
        </div>
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="px-4 py-2 bg-white border border-slate-200 rounded text-sm text-slate-700 hover:bg-slate-100 transition-colors"
          >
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

  return (
    <div className="flex-1 flex flex-col min-w-0 bg-slate-50 overflow-hidden font-sans">
      {/* 1. Subheader / Revision Context Bar */}
      <header className="bg-white border-b border-slate-200 px-6 py-3 flex flex-col gap-2 flex-shrink-0 shadow-sm z-20">
        {/* Top Breadcrumb */}
        <nav
          aria-label="审阅面包屑导航"
          className="flex items-center gap-1.5 text-xs text-slate-500 font-medium truncate"
        >
          <span className="text-slate-400">内容</span>
          <span className="text-slate-300">/</span>
          <button
            type="button"
            onClick={onBack}
            className="hover:text-indigo-600 transition-colors cursor-pointer"
          >
            文档
          </button>
          <span className="text-slate-300">/</span>
          <span className="text-slate-700 font-semibold truncate max-w-sm">
            《
            {targetRev?.title ||
              doc.variants.find((v) => v.locale === locale)?.title ||
              "未命名文档"}
            》
          </span>
          <span className="text-slate-300">/</span>
          <span className="bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded text-[11px] font-semibold flex-shrink-0">
            修订审校 (#{targetRev?.revision ?? editorial?.reviewRevision ?? "?"}
            )
          </span>
        </nav>

        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-3 overflow-hidden">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1 text-slate-600 hover:text-indigo-600 transition-colors text-xs font-medium py-1 px-2.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 flex-shrink-0"
            >
              <Icon name="arrow_back" size={14} />
              <span>返回文档</span>
            </button>

            <div className="h-4 w-px bg-slate-200" />

            <h1 className="text-base font-semibold text-slate-900 tracking-tight truncate max-w-md">
              《
              {targetRev?.title ||
                doc.variants.find((v) => v.locale === locale)?.title ||
                "未命名文档"}
              》
            </h1>

            <div className="flex items-center gap-2 ml-2 flex-shrink-0">
              {isPendingReview ? (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-medium bg-amber-50 text-amber-800 border border-amber-200">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                  审核中 (待审修订 #
                  {targetRev?.revision ?? editorial?.reviewRevision ?? "?"})
                </span>
              ) : isApproved ? (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-medium bg-emerald-50 text-emerald-800 border border-emerald-200">
                  <Icon name="check_circle" size={14} />
                  已批准 (修订 #
                  {targetRev?.revision ?? editorial?.approvedRevision ?? "?"})
                </span>
              ) : isArchived ? (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-medium bg-slate-100 text-slate-600 border border-slate-200">
                  已归档
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200">
                  草稿 (修订 #{targetRev?.revision ?? "?"})
                </span>
              )}

              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200">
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
          className="bg-amber-50/90 border border-amber-200 rounded px-3.5 py-2 flex items-start gap-2.5 text-xs text-amber-950 leading-relaxed"
        >
          <span className="material-symbols-outlined text-amber-700 text-base flex-shrink-0 mt-0.5">
            shield
          </span>
          <div>
            <span className="font-semibold text-amber-900">隔离保护提示：</span>
            当前正在审校已提交的不可变修订 #
            {targetRev?.revision ?? editorial?.reviewRevision ?? "?"}。
            线上帮助中心当前激活的发布仍然固化使用已批准修订 #
            {baseRev?.revision ?? editorial?.approvedRevision ?? "基准"}； 修订
            #{targetRev?.revision ?? editorial?.reviewRevision ?? "?"}{" "}
            获得批准后，可供后续预览/发布选取，绝不直接改动线上激活版本。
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
          <div className="sticky top-0 bg-white/95 backdrop-blur-sm border-b border-slate-200 px-6 py-2 flex items-center justify-between z-10">
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1 px-2 py-1 bg-indigo-50 text-indigo-700 rounded text-xs font-medium border border-indigo-100">
                <Icon name="visibility" size={14} />
                只读对比审校模式 (不可行内编辑)
              </span>
              <div className="h-3 w-px bg-slate-200" />
              {viewMode === "diff" ? (
                <div className="text-xs text-slate-600 font-medium">
                  共 {stats.total} 处变更（{stats.added} 新增, {stats.modified}{" "}
                  修改, {stats.deleted} 删除）
                </div>
              ) : (
                <div className="text-xs text-slate-600 font-medium">
                  修订 #{targetRev?.revision ?? "?"} 完整正文 · 共{" "}
                  {fullBlocks.length} 个内容块（全部直接可见）
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              {viewMode === "diff" ? (
                <>
                  <span className="inline-flex items-center gap-1 text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200 text-[11px] font-medium">
                    +{stats.added} 新增
                  </span>
                  <span className="inline-flex items-center gap-1 text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200 text-[11px] font-medium">
                    ~{stats.modified} 修改
                  </span>
                  <span className="inline-flex items-center gap-1 text-rose-800 bg-rose-50 px-2 py-0.5 rounded border border-rose-200 text-[11px] font-medium">
                    -{stats.deleted} 删除
                  </span>
                </>
              ) : (
                <span className="inline-flex items-center gap-1 text-slate-700 bg-slate-100 px-2 py-0.5 rounded border border-slate-200 text-[11px] font-medium">
                  <Icon name="description" size={12} />
                  只读全文
                </span>
              )}
              <div className="h-3 w-px bg-slate-200" />
              <div
                role="group"
                aria-label="审阅视图切换"
                className="flex items-center gap-1"
              >
                <button
                  type="button"
                  aria-pressed={viewMode === "full"}
                  onClick={() => setViewMode("full")}
                  className={`px-2.5 py-1 rounded text-xs font-medium border transition-colors ${
                    viewMode === "full"
                      ? "bg-indigo-600 text-white border-indigo-600"
                      : "bg-white text-slate-600 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  全文
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === "diff"}
                  onClick={() => setViewMode("diff")}
                  className={`px-2.5 py-1 rounded text-xs font-medium border transition-colors ${
                    viewMode === "diff"
                      ? "bg-indigo-600 text-white border-indigo-600"
                      : "bg-white text-slate-600 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  差异
                </button>
              </div>
            </div>
          </div>

          {/* Clean Readable Document Canvas */}
          <div className="px-8 py-6 max-w-4xl mx-auto w-full space-y-6">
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
                        <div className="flex items-center justify-between pb-2 border-b border-slate-200/60">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded font-semibold text-xs ${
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
                                （已废弃移除）：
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
                                className="text-[11px] text-slate-500 hover:text-indigo-600 underline flex items-center gap-1"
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

                {/* Bottom Inset Alternative Example (from prototype) */}
                <div className="p-4 rounded bg-slate-50 border border-slate-200/90 space-y-1.5 text-xs text-slate-600">
                  <div className="flex items-center gap-2 font-semibold text-slate-800">
                    <Icon name="alt_route" size={16} />
                    <span>
                      [互斥场景示例] 独立 FAQ 修订审校 (无 Space 空间归属)
                    </span>
                  </div>
                  <p className="leading-relaxed text-slate-500">
                    以独立 FAQ 条目《如何配置企业 SSO？》为例：待审修订 #7
                    对比已批准修订 #6。说明 FAQ 作为项目专属一等公民资产，无
                    Space
                    归属，支持单独对比与审校批注，同样遵循不可变快照隔离原则。
                  </p>
                </div>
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
                  <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-8 sm:p-12 space-y-6">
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

                    {/* Continuous readable rich-text canvas without card borders or tags */}
                    <div className="tiptap select-text">
                      {fullBlocks.map((vm) => (
                        <div
                          key={vm.key}
                          data-testid={`full-block-${vm.key}`}
                          data-block-id={vm.key}
                          className="my-3"
                        >
                          {renderFullBlockRichNode(vm.block, assetService)}
                        </div>
                      ))}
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
          className="w-full xl:w-80 flex-shrink-0 bg-white flex flex-col justify-between xl:overflow-y-auto border-t xl:border-t-0 xl:border-l border-slate-200"
        >
          <div className="p-5 space-y-5">
            {/* Top Section: 审校处置决定 (Review Actions) */}
            <div className="space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                  <Icon name="fact_check" size={18} />
                  审校处置决定
                </h3>
                <span
                  className={`text-[11px] px-1.5 py-0.5 rounded border font-medium ${
                    isPendingReview
                      ? "text-amber-700 bg-amber-50 border-amber-200"
                      : isApproved
                        ? "text-emerald-700 bg-emerald-50 border-emerald-200"
                        : "text-slate-600 bg-slate-100 border-slate-200"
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

              {/* Status Alert Messages */}
              {actionSuccess && (
                <div
                  role="status"
                  className="p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded leading-relaxed"
                >
                  {actionSuccess}
                </div>
              )}
              {actionError && (
                <div
                  role="alert"
                  className="p-2.5 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded leading-relaxed"
                >
                  {actionError}
                </div>
              )}

              {/* Review Note Input (always preserved!) */}
              <div className="space-y-1">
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
                  className="w-full text-xs p-2.5 rounded border border-slate-200 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 bg-white placeholder:text-slate-400 text-slate-800 resize-none disabled:bg-slate-50 disabled:text-slate-400"
                />
              </div>

              {/* Action Buttons */}
              <div className="pt-1 space-y-2">
                <button
                  type="button"
                  onClick={handleApprove}
                  disabled={!canApprove || busy}
                  className="bg-indigo-600 text-white w-full py-2 rounded text-xs font-semibold flex items-center justify-center gap-1.5 hover:bg-indigo-700 active:scale-[0.99] transition-all shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Icon name="check_circle" size={16} />✓ 批准此修订 (Approve
                  Revision)
                </button>

                <button
                  type="button"
                  onClick={handleReturn}
                  disabled={!canApprove || busy}
                  className="border border-slate-300 text-rose-600 hover:bg-rose-50 w-full py-1.5 rounded text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Icon name="keyboard_return" size={16} />↩ 退回修改 (Request
                  Changes)
                </button>
              </div>

              {!canApprove && (
                <p className="text-[11px] text-slate-400 leading-tight">
                  {!snapshot.actions.includes("approve")
                    ? "当前账号无审校批准权限 (仅支持查看)。"
                    : !isPendingReview
                      ? "当前修订非待审状态，无法提交审校决定。"
                      : "只读模式。"}
                </p>
              )}

              <p className="text-[11px] text-slate-500 leading-relaxed bg-slate-50 p-2 rounded border border-slate-200">
                💡
                点击批准后，本修订将作为后续解析候选，不直接发布。草稿与审核绝不改动线上激活版本。
              </p>
            </div>

            {/* Middle Section: 修订属性与上下文 (Metadata) */}
            <div className="space-y-3 pt-2">
              <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                  <Icon name="assignment" size={18} />
                  修订属性与上下文
                </h3>
              </div>

              <div className="space-y-2 text-xs">
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-400">待审修订</span>
                  <span className="font-mono text-indigo-700 font-semibold">
                    修订 #{targetRev?.revision ?? "?"} (基于 #
                    {baseRev?.revision ?? "初始"})
                  </span>
                </div>

                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-400">归属空间 (Space)</span>
                  <span className="text-slate-800 font-medium">
                    {snapshot.spaceName}
                  </span>
                </div>

                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-400">归属集合 (Collections)</span>
                  <span className="text-slate-800 text-right">
                    {snapshot.collections.length > 0
                      ? snapshot.collections.map((c) => (
                          <span key={c.collectionId} className="block">
                            {c.name}
                            {c.collectionId ===
                              doc.membership.primaryCollectionId && " ★"}
                          </span>
                        ))
                      : "未加入集合 (空间根级)"}
                  </span>
                </div>

                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-400">受众分类</span>
                  <span className="bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded text-[11px] font-medium">
                    {targetRev?.audience ?? "Customer"}
                  </span>
                </div>

                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-400">适用版本</span>
                  <span className="text-slate-800 font-medium">
                    {targetRev?.applicableProductVersionIds?.length
                      ? targetRev.applicableProductVersionIds.join(", ")
                      : "通用 (全部适用)"}
                  </span>
                </div>
              </div>
            </div>

            {/* Decision History */}
            {editorial &&
              editorial.decisions &&
              editorial.decisions.length > 0 && (
                <div className="space-y-2 pt-2">
                  <div className="flex items-center justify-between pb-1.5 border-b border-slate-200">
                    <h3 className="text-xs font-semibold text-slate-700 flex items-center gap-1">
                      <Icon name="history" size={16} />
                      历史审核记录 ({editorial.decisions.length})
                    </h3>
                  </div>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {editorial.decisions.map((d) => (
                      <div
                        key={d.sequence}
                        className="p-2 bg-slate-50 border border-slate-200/80 rounded text-[11px] space-y-0.5"
                      >
                        <div className="flex justify-between font-medium text-slate-700">
                          <span>
                            #{d.sequence} ·{" "}
                            {d.action === "approve"
                              ? "批准"
                              : d.action === "return"
                                ? "退回"
                                : d.action === "submit"
                                  ? "提审"
                                  : "归档"}{" "}
                            (r{d.revision ?? ""})
                          </span>
                          <span className="text-slate-400">{d.actorId}</span>
                        </div>
                        {d.reason && (
                          <p className="text-slate-500 italic">“{d.reason}”</p>
                        )}
                        <div className="text-[10px] text-slate-400">
                          {new Date(d.createdAt).toLocaleString()}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

            {/* Bottom Section: 线上关联发布目标 (不受本次审校影响) */}
            <div className="space-y-3 pt-2">
              <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                  <Icon name="share_location" size={18} />
                  线上关联发布目标
                </h3>
                <span className="text-[11px] text-slate-500 font-medium">
                  状态锁定
                </span>
              </div>

              <div className="bg-slate-50 rounded p-3 border border-slate-200 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-slate-800 font-medium">
                    <Icon name="help_center" size={16} />
                    客户帮助中心
                  </div>
                  <span className="text-[11px] font-medium text-emerald-800 bg-emerald-100 px-1.5 py-0.2 rounded">
                    锁定已批准修订 #
                    {baseRev?.revision ?? editorial?.approvedRevision ?? 1}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-slate-800 font-medium">
                    <Icon name="code" size={16} />
                    开发者 API 门户
                  </div>
                  <span className="text-[11px] font-medium text-emerald-800 bg-emerald-100 px-1.5 py-0.2 rounded">
                    锁定已批准修订 #
                    {baseRev?.revision ?? editorial?.approvedRevision ?? 1}
                  </span>
                </div>

                <p className="text-[11px] text-slate-400 pt-1 leading-relaxed border-t border-slate-200">
                  本修订审核通过后不受线上影响，需经下一阶段显式发布流水线部署生效。
                </p>
              </div>
            </div>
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

function renderInlineContent(node: unknown, idx?: number): React.ReactNode {
  if (!node || typeof node !== "object") return null;
  const n = node as {
    type?: string;
    text?: string;
    marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
    attrs?: Record<string, unknown>;
  };

  if (n.type === "hardBreak") {
    return <br key={idx} />;
  }

  if (n.type === "mention") {
    return (
      <span key={idx} className="mention font-medium text-indigo-600">
        @{String(n.attrs?.userId ?? "")}
      </span>
    );
  }

  let text: React.ReactNode = n.text ?? "";
  if (n.marks && Array.isArray(n.marks)) {
    for (const mark of n.marks) {
      if (mark.type === "bold") {
        text = <strong>{text}</strong>;
      } else if (mark.type === "italic") {
        text = <em>{text}</em>;
      } else if (mark.type === "underline") {
        text = <u>{text}</u>;
      } else if (mark.type === "strike") {
        text = <s>{text}</s>;
      } else if (mark.type === "code") {
        text = (
          <code className="rounded bg-slate-100 text-slate-800 px-1 py-0.5 text-[13px] font-mono border border-slate-200/60">
            {text}
          </code>
        );
      } else if (mark.type === "highlight") {
        // P2-T033：文字背景颜色/透明度；无 attrs 走默认黄色。
        const attrs = mark.attrs ?? {};
        const color = isContractColor(attrs.color)
          ? attrs.color
          : highlightColor;
        const opacity = isContractOpacity(attrs.opacity) ? attrs.opacity : 100;
        text = (
          <mark
            className="px-0.5 rounded"
            style={{
              backgroundColor: cssRgba(color, opacity),
            }}
          >
            {text}
          </mark>
        );
      } else if (mark.type === "textStyle") {
        const attrs = mark.attrs ?? {};
        const style: { color?: string; fontSize?: string } = {};
        if (isContractColor(attrs.color)) style.color = attrs.color;
        if (
          typeof attrs.fontSize === "number" &&
          Number.isInteger(attrs.fontSize) &&
          attrs.fontSize >= 10 &&
          attrs.fontSize <= 72
        )
          style.fontSize = `${attrs.fontSize}px`;
        if (Object.keys(style).length) text = <span style={style}>{text}</span>;
      } else if (mark.type === "link" && typeof mark.attrs?.href === "string") {
        text = (
          <a
            href={mark.attrs.href}
            target="_blank"
            rel="noreferrer"
            className="text-indigo-600 underline hover:text-indigo-800"
          >
            {text}
          </a>
        );
      }
    }
  }
  return <Fragment key={idx}>{text}</Fragment>;
}

const reasonCopy: Record<string, string> = {
  unavailable: "素材不存在或不可见（可能已归档或删除）",
  denied: "图片需要登录或当前账号无访问权限（401/403）",
  failed: "图片加载失败",
  "non-image": "该素材不是可显示的图片类型",
};

interface ReviewImageBlockProps {
  assetService: AssetService;
  assetId: string;
  altText?: string;
  blockId?: string;
}

const ReviewImageBlock: React.FC<ReviewImageBlockProps> = ({
  assetService,
  assetId,
  altText,
  blockId,
}) => {
  const [displayState, setDisplayState] = useState<ImageDisplayState>({
    kind: "loading",
  });
  const dummyRecord = useMemo(() => createImageDisplayRecord(), []);
  const acquiredKeyRef = useRef<string | null>(null);

  useEffect(() => {
    let canceled = false;
    setDisplayState({ kind: "loading" });

    if (acquiredKeyRef.current) {
      assetPreviews.release(acquiredKeyRef.current);
      acquiredKeyRef.current = null;
    }

    const context: ImageDisplayContext = {
      assetService,
      record: dummyRecord,
    };

    resolveImageDisplay(context, assetId, altText, blockId || null).then(
      (state) => {
        if (canceled) {
          if (state.kind === "image") {
            assetPreviews.release(`${assetId}:${state.version}`);
          }
          return;
        }
        if (state.kind === "image") {
          acquiredKeyRef.current = `${assetId}:${state.version}`;
        }
        setDisplayState(state);
      },
    );

    return () => {
      canceled = true;
      if (acquiredKeyRef.current) {
        assetPreviews.release(acquiredKeyRef.current);
        acquiredKeyRef.current = null;
      }
    };
  }, [assetService, assetId, altText, blockId, dummyRecord]);

  return (
    <div
      data-block-id={blockId}
      className="reference-block image-block my-4 p-3 bg-slate-50/50 rounded-lg border border-slate-200/80"
    >
      <div className="image-block-meta flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 mb-2">
        <span className="font-semibold text-slate-700">
          图片素材 · {assetId}
        </span>
        {displayState.kind === "image" && (
          <span className="text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded text-[11px] font-medium border border-indigo-100">
            v{displayState.version}
          </span>
        )}
        <span className="text-slate-400">|</span>
        <span className="text-slate-500 text-[11px]">
          {altText !== undefined
            ? altText === ""
              ? "AltText 显式空（装饰图片）"
              : `Alt: "${altText}"`
            : "AltText 继承素材默认"}
        </span>
      </div>

      <div className="image-block-body">
        {displayState.kind === "loading" && (
          <div
            role="status"
            className="flex items-center gap-2 p-3 bg-white rounded border border-slate-200 text-xs text-slate-500"
          >
            <span className="w-2 h-2 rounded-full bg-indigo-600 animate-ping" />
            正在读取图片素材…
          </div>
        )}

        {displayState.kind === "image" && (
          <div className="overflow-hidden rounded-md border border-slate-200 bg-white">
            <img
              src={displayState.url}
              alt={displayState.alt}
              draggable={false}
              className="image-block-img max-w-full max-h-[480px] object-contain block mx-auto"
              onError={() => {
                setDisplayState({
                  kind: "placeholder",
                  reason: "failed",
                  pinned: false,
                });
              }}
            />
          </div>
        )}

        {displayState.kind === "placeholder" && (
          <div
            role="img"
            aria-label={`图片无法显示：${reasonCopy[displayState.reason] || displayState.reason}`}
            className="image-block-placeholder inline-flex items-center gap-2 px-3 py-2 bg-white border border-dashed border-slate-300 rounded text-xs text-slate-500"
          >
            <Icon
              name="image_not_supported"
              size={16}
              className="text-slate-400"
            />
            <span>
              图片无法显示：{reasonCopy[displayState.reason] || "素材不可用"}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};

function renderNodeChildren(
  content: unknown,
  assetService?: AssetService,
): React.ReactNode {
  if (!Array.isArray(content)) return null;
  return content.map((child, i) => {
    if (!child || typeof child !== "object") return null;
    const c = child as { type?: string; content?: unknown[] };
    if (c.type === "text" || c.type === "hardBreak" || c.type === "mention") {
      return renderInlineContent(child, i);
    }
    return renderFullBlockRichNode(child, assetService, i);
  });
}

function renderFullBlockRichNode(
  block: unknown,
  assetService?: AssetService,
  keyIndex?: number,
): React.ReactNode {
  if (!block || typeof block !== "object") return null;
  const b = block as {
    type?: string;
    attrs?: Record<string, unknown>;
    content?: unknown[];
    text?: string;
  };
  const type = b.type || "paragraph";
  const attrs = b.attrs || {};

  switch (type) {
    case "heading": {
      const level = Number(attrs.level) || 2;
      const Tag =
        level === 1 ? "h1" : level === 2 ? "h2" : level === 3 ? "h3" : "h4";
      const classes =
        level === 1
          ? "text-2xl font-bold text-slate-900 mt-6 mb-3"
          : level === 2
            ? "text-xl font-bold text-slate-900 mt-5 mb-2.5"
            : level === 3
              ? "text-lg font-bold text-slate-900 mt-4 mb-2"
              : "text-base font-bold text-slate-900 mt-3 mb-1.5";
      return (
        <Tag key={keyIndex} className={classes}>
          {renderNodeChildren(b.content, assetService)}
        </Tag>
      );
    }
    case "paragraph": {
      if (
        typeof b.text === "string" &&
        (!b.content || b.content.length === 0)
      ) {
        return (
          <p
            key={keyIndex}
            className="my-2.5 leading-relaxed text-slate-800 text-[15px]"
          >
            {b.text}
          </p>
        );
      }
      return (
        <p
          key={keyIndex}
          className="my-2.5 leading-relaxed text-slate-800 text-[15px]"
        >
          {renderNodeChildren(b.content, assetService)}
        </p>
      );
    }
    case "callout": {
      const kind = (attrs.kind as string) || "info";
      return (
        <aside key={keyIndex} data-kind={kind} className="my-4 rounded-r-md">
          {renderNodeChildren(b.content, assetService)}
        </aside>
      );
    }
    case "taskList": {
      return (
        <ul
          key={keyIndex}
          data-node="taskList"
          className="my-3 space-y-1.5 pl-0 list-none"
        >
          {b.content?.map((item, idx) => {
            const itm = item as {
              attrs?: { checked?: boolean };
              content?: unknown[];
            };
            const checked = Boolean(itm?.attrs?.checked);
            return (
              <li
                key={idx}
                data-node="taskItem"
                data-checked={checked ? "true" : undefined}
                className="flex items-center gap-2.5 py-0.5"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled
                  className="h-4 w-4 rounded accent-indigo-600 cursor-default shrink-0"
                />
                <div className="task-item-body flex-1 text-slate-800 [&_p]:my-0 [&_p]:leading-normal text-[15px]">
                  {renderNodeChildren(itm?.content, assetService)}
                </div>
              </li>
            );
          })}
        </ul>
      );
    }
    case "taskItem": {
      const checked = Boolean(attrs.checked);
      return (
        <li
          key={keyIndex}
          data-node="taskItem"
          data-checked={checked ? "true" : undefined}
          className="flex items-center gap-2.5 py-0.5 list-none"
        >
          <input
            type="checkbox"
            checked={checked}
            disabled
            className="h-4 w-4 rounded accent-indigo-600 cursor-default shrink-0"
          />
          <div className="task-item-body flex-1 text-slate-800 [&_p]:my-0 [&_p]:leading-normal text-[15px]">
            {renderNodeChildren(b.content, assetService)}
          </div>
        </li>
      );
    }
    case "bulletList": {
      return (
        <ul
          key={keyIndex}
          className="list-disc pl-6 my-3 space-y-1.5 text-slate-800"
        >
          {renderNodeChildren(b.content, assetService)}
        </ul>
      );
    }
    case "orderedList": {
      const start = Number(attrs.start) || 1;
      return (
        <ol
          key={keyIndex}
          start={start}
          className="list-decimal pl-6 my-3 space-y-1.5 text-slate-800"
        >
          {renderNodeChildren(b.content, assetService)}
        </ol>
      );
    }
    case "listItem":
    case "step": {
      return (
        <li key={keyIndex} className="leading-relaxed">
          {renderNodeChildren(b.content, assetService)}
        </li>
      );
    }
    case "divider": {
      return <hr key={keyIndex} className="my-6 border-t border-slate-200" />;
    }
    case "codeBlock": {
      const lang = (attrs.language as string) || "代码";
      const codeText = renderBlockContent(block);
      return (
        <div
          key={keyIndex}
          className="my-4 rounded-lg bg-[#0B0F19] text-slate-100 p-4 font-mono text-xs overflow-x-auto border border-slate-700"
        >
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
    case "blockquote": {
      return (
        <blockquote
          key={keyIndex}
          className="border-l-4 border-indigo-300 bg-indigo-50/40 pl-4 py-2.5 my-4 text-slate-700 italic rounded-r"
        >
          {renderNodeChildren(b.content, assetService)}
        </blockquote>
      );
    }
    case "table": {
      // P2-T033：表格外框与单元格 attrs 与编辑器/读者同语义呈现。
      const tableBorder = borderCss(attrs);
      return (
        <div key={keyIndex} className="overflow-x-auto my-4">
          <table
            className="w-full border-collapse border border-slate-200 text-sm"
            style={tableBorder ? { border: tableBorder } : undefined}
          >
            <tbody>
              {b.content?.map((row, rIdx) => {
                const r = row as { content?: unknown[] };
                return (
                  <tr key={rIdx} className="border-b border-slate-200">
                    {r.content?.map((cell, cIdx) => {
                      const c = cell as {
                        type?: string;
                        content?: unknown[];
                        attrs?: Record<string, unknown>;
                      };
                      const Tag = c.type === "tableHeader" ? "th" : "td";
                      const cellAttrs = c.attrs ?? {};
                      const style: React.CSSProperties = {};
                      const colspan = Number(cellAttrs.colspan);
                      const rowspan = Number(cellAttrs.rowspan);
                      const widths = isResolvedColwidth(cellAttrs.colwidth)
                        ? cellAttrs.colwidth
                        : null;
                      if (widths)
                        style.width = `${widths.reduce((sum, entry) => sum + entry, 0)}px`;
                      if (
                        isContractColor(cellAttrs.backgroundColor) &&
                        cellAttrs.backgroundColor
                      )
                        style.backgroundColor = cssRgba(
                          cellAttrs.backgroundColor,
                          isContractOpacity(cellAttrs.backgroundOpacity)
                            ? cellAttrs.backgroundOpacity
                            : 100,
                        );
                      const cellBorder = borderCss(cellAttrs);
                      if (cellBorder) style.border = cellBorder;
                      return (
                        <Tag
                          key={cIdx}
                          {...(Number.isInteger(colspan) && colspan > 1
                            ? { colSpan: colspan }
                            : {})}
                          {...(Number.isInteger(rowspan) && rowspan > 1
                            ? { rowSpan: rowspan }
                            : {})}
                          className={`border border-slate-200 p-2.5 ${
                            c.type === "tableHeader"
                              ? "bg-slate-50 font-semibold text-slate-700 text-left"
                              : "text-slate-800"
                          }`}
                          style={Object.keys(style).length ? style : undefined}
                        >
                          {renderNodeChildren(c.content, assetService)}
                        </Tag>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );
    }
    case "image": {
      const assetId = String(attrs.assetId || "");
      const altText =
        attrs.altText !== undefined ? String(attrs.altText) : undefined;
      const bId = (block as { id?: string }).id || undefined;
      if (assetService && assetId) {
        return (
          <ReviewImageBlock
            key={keyIndex}
            assetService={assetService}
            assetId={assetId}
            altText={altText}
            blockId={bId}
          />
        );
      }
      return (
        <div key={keyIndex} className="my-4">
          <div className="image-block border border-dashed border-slate-300 rounded-md p-3 text-xs text-slate-500 flex items-center gap-2 bg-slate-50">
            <Icon name="image" size={16} />
            <span>
              图片素材: {String(attrs.altText || attrs.assetId || "未命名素材")}
            </span>
          </div>
        </div>
      );
    }
    case "snippetRef": {
      return (
        <div
          key={keyIndex}
          className="my-3 p-3 bg-indigo-50/50 border border-indigo-200 rounded-md text-xs text-indigo-900 flex items-center gap-2"
        >
          <Icon name="widgets" size={16} className="text-indigo-600" />
          <span>
            复用内容: {String(attrs.snippetId)} (修订 #
            {String(attrs.revision ?? "最新")})
          </span>
        </div>
      );
    }
    default: {
      return (
        <div
          key={keyIndex}
          className="my-2 text-sm text-slate-800 leading-relaxed"
        >
          {renderBlockContent(block)}
        </div>
      );
    }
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
